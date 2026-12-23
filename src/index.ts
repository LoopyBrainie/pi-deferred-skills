import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir, parseSkillBlock } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { applyCatalog } from "./apply.ts";
import { type Classification, classify, isCatalogReady, skillSetFingerprint, toSkillInfos } from "./catalog.ts";
import { completeSkillsCommand, handleSkillsCommand } from "./command.ts";
import {
	DEFAULT_CONFIG,
	readConfigFile,
	resolveConfig,
	writeConfigFields,
	type ConfigFileView,
	type ConfigWriteResult,
} from "./config.ts";
import type { SettingKey } from "./config-schema.ts";
import { planSetup } from "./guide.ts";
import { buildTriggerCandidates, cleanAndSplitPrompt } from "./pipeline.ts";
import { buildNotice, renderAvailabilityUpdate, resolveFileReadTool } from "./render.ts";
import { type SearchIndex, type SkillSearchEntry, buildSearchIndex, searchSkills } from "./search.ts";
import { createSemanticRuntime } from "./semantic.ts";
import { emptyStore, markSeen, applyDelta, emptyDelta, mergeDeltas, readStore, recordUse, setPins as setPinsEntry, writeStore } from "./store.ts";
import { type SkillRow } from "./skills-ui.ts";
import { withFileLock } from "./lock.ts";
import { detectSkillUsage } from "./tracker.ts";
import { extractTriggers } from "./triggers.ts";
import {
	AVAILABILITY_UPDATE_TYPE,
	collectSentSkills,
	selectTieredAvailabilityUpdate,
	supportsSystemUpgrade,
	upgradeAvailabilityMessages,
} from "./update.ts";
import { isPinValue, type Config, type PinValue, type SkillInfo, type StoreData } from "./types.ts";

export type { ConfigWriteResult };

const DATA_DIR_NAME = "pi-skills-defer";
const SKILLS_COMMAND = "skills";
const SEARCH_TOOL = "skills_search";

/** The Agent Skills spec caps descriptions at 1024 characters. */
const MAX_DESCRIPTION_CHARS = 1024;

export default function piSkillsDefer(pi: ExtensionAPI) {
	const directory = join(getAgentDir(), DATA_DIR_NAME);
	const configPath = join(directory, "config.json");
	const dataPath = join(directory, "data.json");
	const lockPath = `${dataPath}.lock`;

	// The configuration is read once, up front: it decides whether the search
	// tool is registered at all, and a `/reload` re-runs this factory.
	let config = { ...DEFAULT_CONFIG };
	try {
		config = resolveConfig(JSON.parse(readFileSync(configPath, "utf-8")));
	} catch {
		config = { ...DEFAULT_CONFIG };
	}

	let store: StoreData = emptyStore();
	let storeLoaded = false;
	let classification: Classification | undefined;
	let skills: SkillInfo[] = [];
	let fingerprint = "";
	let epochDirty = true;
	let delta = emptyDelta();
	let flushQueue: Promise<void> = Promise.resolve();
	let searchIndex: SearchIndex | undefined;
	const warned = new Set<string>();
	let effectivePolicy: PinValue | null = config.newSkillDefaultPin;
	let sessionPassthrough = false;
	let incompleteNotified = false;
	const semanticRuntime = createSemanticRuntime({
		modelDir: config.modelDir,
		warnOnceByKey,
	});

	function effectiveConfig(): Config {
		return { ...config, newSkillDefaultPin: effectivePolicy };
	}

	/**
	 * Enter the passthrough state for the rest of this extension instance.
	 *
	 * Once latched, the instance stops touching the prompt and the store until
	 * `/reload` creates a fresh instance from the updated files.
	 */
	function latchPassthrough(): void {
		if (sessionPassthrough) return;
		sessionPassthrough = true;
		classification = undefined;
		skills = [];
		searchIndex = undefined;
		semanticRuntime.invalidateIndex();
	}

	function notifyUnready(ctx: {
		hasUI: boolean;
		ui: { notify(message: string, type?: "info" | "warning" | "error"): void };
	}): void {
		const message = "Skills catalog is not ready yet. Run /skills to finish setup.";
		if (ctx.hasUI) {
			ctx.ui.notify(message, "warning");
			return;
		}
		process.stderr.write(`[pi-skills-defer] ${message}\n`);
	}

	function warnOnce(message: string): void {
		if (warned.has(message)) return;
		warned.add(message);
		// stderr on purpose: these are operator diagnostics, and stdout belongs
		// to pi's own output (including the JSON event stream).
		console.error(`[pi-skills-defer] ${message}`);
	}

	function warnOnceByKey(key: string, message: string): void {
		if (warned.has(key)) return;
		warned.add(key);
		console.error(`[pi-skills-defer] ${message}`);
	}

	/** Note that a skill was seen, without counting a use. */
	function noteSeen(name: string, nowMs: number): void {
		if (store.usage[name]) return;
		store = markSeen(store, name, nowMs);
		const existing = delta.usage.get(name);
		delta.usage.set(name, {
			useCount: existing?.useCount ?? 0,
			lastUsedAtMs: existing?.lastUsedAtMs ?? 0,
			firstSeenAtMs: existing?.firstSeenAtMs ?? nowMs,
		});
	}

	/** Note one use of a skill. */
	function noteUse(name: string, nowMs: number): void {
		store = recordUse(store, name, nowMs);
		const existing = delta.usage.get(name);
		delta.usage.set(name, {
			useCount: (existing?.useCount ?? 0) + 1,
			lastUsedAtMs: nowMs,
			firstSeenAtMs:
				existing?.firstSeenAtMs ?? store.usage[name]?.firstSeenAtMs ?? nowMs,
		});
	}

	function markSeenSkills(list: SkillInfo[]): void {
		const now = Date.now();
		for (const skill of list) {
			if (skill.disableModelInvocation) continue;
			noteSeen(skill.name, now);
		}
	}

	/**
	 * Persist usage and pins.
	 *
	 * The whole read-modify-write happens under an exclusive lock, so two pi
	 * sessions cannot interleave and lose each other's changes. Inside the
	 * lock this session's *pending changes* are applied to the freshest copy of
	 * the file, so usage counts add up instead of overwriting each other.
	 */
	async function performFlush(): Promise<void> {
		if (delta.usage.size === 0 && delta.pins.size === 0) return;
		const pending = delta;
		delta = emptyDelta();
		try {
			const merged = await withFileLock(lockPath, () => {
				const fresh = readStore(dataPath);
				const result = applyDelta(fresh, pending);
				writeStore(dataPath, result);
				return result;
			});
			// Changes made while the write was in flight are still pending.
			store = applyDelta(merged, delta);
		} catch (error) {
			// Put the changes back so the next flush retries them. The pending
			// batch is older than anything recorded while the write was in flight,
			// so it goes first and a same-millisecond pin conflict favours `delta`.
			delta = mergeDeltas(pending, delta);
			throw error;
		}
	}

	/** Serialise the flushes of this process. */
	function flushStore(): Promise<void> {
		const run = flushQueue.then(
			() => performFlush(),
			() => performFlush(),
		);
		flushQueue = run.then(
			() => {},
			() => {},
		);
		return run;
	}

	async function flushStoreOrWarn(): Promise<void> {
		try {
			await flushStore();
		} catch (error) {
			warnOnce(
				`could not persist the usage store: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	function classificationFor(list: SkillInfo[]): Classification {
		const currentFingerprint = skillSetFingerprint(list);
		if (!epochDirty && classification && currentFingerprint === fingerprint) return classification;
		if (config.enabled && !sessionPassthrough) markSeenSkills(list);
		classification = classify(list, store, config, Date.now());
		fingerprint = currentFingerprint;
		epochDirty = false;
		searchIndex = undefined;
		semanticRuntime.invalidateIndex();
		return classification;
	}

	function getRows(allSkills: SkillInfo[]): SkillRow[] {
		const visibleSkills = allSkills.filter((skill) => !skill.disableModelInvocation);
		const current = classificationFor(allSkills);
		return visibleSkills.map((skill) => {
			const tier = current.tierByName.get(skill.name) ?? "deferred";
			const score = current.scores.get(skill.name) ?? 0;
			const pin = store.pins[skill.name]?.tier;
			return {
				name: skill.name,
				description: skill.description,
				filePath: skill.filePath,
				pin: isPinValue(pin) ? pin : "auto",
				tier,
				score,
			};
		});
	}

	function ensureSearchIndex(): SearchIndex {
		if (sessionPassthrough) return buildSearchIndex([]);
		if (searchIndex) return searchIndex;
		const deferred = new Set(classification?.deferredNames ?? []);
		const entries: SkillSearchEntry[] = [];
		for (const skill of skills) {
			if (!deferred.has(skill.name)) continue;
			let triggers: string[] = [];
			try {
				triggers = extractTriggers(readFileSync(skill.filePath, "utf-8"));
			} catch {
				triggers = [];
			}
			entries.push({
				name: skill.name,
				description: skill.description,
				location: skill.filePath,
				triggers,
			});
		}
		searchIndex = buildSearchIndex(entries);
		return searchIndex;
	}

	async function setPins(entries: ReadonlyArray<{ name: string; pin: PinValue }>): Promise<void> {
		if (entries.length === 0) return;
		const now = Date.now();
		const previous = store;
		store = setPinsEntry(store, entries, now);
		for (const entry of entries) {
			delta.pins.set(entry.name, { tier: entry.pin, updatedAtMs: now });
		}
		epochDirty = true;
		classification = undefined;
		searchIndex = undefined;
		semanticRuntime.invalidateIndex();
		try {
			await flushStore();
		} catch (error) {
			store = previous;
			throw error;
		}
	}

	async function setPin(name: string, pin: PinValue): Promise<void> {
		await setPins([{ name, pin }]);
	}

	function markIncompleteNotified(): void {
		incompleteNotified = true;
	}

	function getSavedConfigView(): ConfigFileView {
		return readConfigFile(configPath);
	}

	function getRunningConfig(): Config {
		return config;
	}

	function updateConfig(
		key: SettingKey,
		value: Config[SettingKey],
	): ConfigWriteResult {
		const result = writeConfigFields(configPath, key, value);
		if (key === "newSkillDefaultPin" && isPinValue(value)) {
			effectivePolicy = value;
			markIncompleteNotified();
		}
		return result;
	}

	/**
	 * Render the merged catalog.
	 *
	 * The takeover module imports pi's renderer, so it is loaded lazily: a
	 * change to that export must not stop the separate mode from working.
	 */
	async function renderMergedCatalog(
		defaults: SkillInfo[],
		deferred: SkillInfo[],
		reader: "read" | "bash" | "indirect",
	): Promise<string | undefined> {
		try {
			const takeover = await import("./takeover.ts");
			return takeover.renderTakeoverSection(
				defaults,
				deferred,
				reader,
				buildNotice("takeover", reader),
			);
		} catch {
			return undefined;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		// Persist anything still pending before the store is re-read, so a
		// session switch cannot drop the previous session's usage.
		await flushStoreOrWarn();
		store = readStore(dataPath);
		storeLoaded = true;
		classification = undefined;
		skills = [];
		fingerprint = "";
		epochDirty = true;
		searchIndex = undefined;
		semanticRuntime.invalidateIndex();
		incompleteNotified = false;
		warned.delete("availability-update-failed");
		if (config.enabled && config.semanticEnabled) {
			// Fire and forget: pi awaits session_start, so the model loads in the
			// background and the first trigger evaluation waits with a timeout.
			void semanticRuntime.start(ctx?.cwd ?? process.cwd());
		}
	});

	pi.on("session_compact", async () => {
		// A compaction ends the current cache epoch: recompute the tiers so a
		// skill used since the session started can be promoted.
		epochDirty = true;
		searchIndex = undefined;
		semanticRuntime.invalidateIndex();
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!config.enabled) return;
		if (!storeLoaded) {
			// Hosts and test harnesses normally emit session_start first. If one
			// goes straight to a turn, read the store lazily so readiness is not
			// decided against an empty placeholder.
			store = readStore(dataPath);
			storeLoaded = true;
		}
		const options = event.systemPromptOptions;
		const current = toSkillInfos(options.skills ?? []);
		const visible = current.filter((skill) => !skill.disableModelInvocation);
		const effective = effectiveConfig();
		if (!sessionPassthrough && !isCatalogReady(effective, visible, store)) {
			latchPassthrough();
		}
		if (sessionPassthrough) {
			if (!incompleteNotified && !isCatalogReady(effective, visible, store)) {
				incompleteNotified = true;
				notifyUnready(ctx);
			}
			return;
		}
		skills = current;

		const currentFingerprint = skillSetFingerprint(current);
		const structuralChange = currentFingerprint !== fingerprint;
		if (epochDirty || structuralChange || !classification) {
			markSeenSkills(current);
			classification = classify(current, store, config, Date.now());
			fingerprint = currentFingerprint;
			epochDirty = false;
			searchIndex = undefined;
			semanticRuntime.invalidateIndex();
		}
		const tiers = classification;

		// A `/skill:<name>` invocation is expanded by pi into a skill block
		// before this event fires, so the block is the reliable signal that the
		// skill was used on purpose.
		let explicitSkillBlock = false;
		if (event.messageType === "user") {
			const block = parseSkillBlock(event.prompt);
			if (block && current.some((skill) => skill.name === block.name)) {
				noteUse(block.name, Date.now());
				explicitSkillBlock = true;
			}
		}

		const deferred = current.filter(
			(skill) => tiers.tierByName.get(skill.name) === "deferred",
		);
		const reader = resolveFileReadTool(options.selectedTools, options.hiddenTools);

		let takeoverSection: string | undefined;
		if (config.renderMode === "takeover" && deferred.length > 0 && reader) {
			const defaults = current.filter(
				(skill) => tiers.tierByName.get(skill.name) === "default",
			);
			takeoverSection = await renderMergedCatalog(defaults, deferred, reader);
		}

		const applied = applyCatalog({
			skills: current,
			selectedTools: options.selectedTools,
			hiddenTools: options.hiddenTools,
			classification: tiers,
			config,
			existingSections: options.sections,
			forceSystemPrompt: options.forceSystemPrompt,
			takeoverSection,
		});

		for (const warning of applied.warnings) warnOnce(warning);

		// The native skill list always follows the tier split, even when the
		// rendered section did not change.
		if (applied.deferredNames.length > 0) {
			const deferredSet = new Set(applied.deferredNames);
			options.skills = options.skills.filter((skill) => !deferredSet.has(skill.name));
		}
		for (const key of applied.removeSections) delete options.sections[key];
		for (const [key, value] of Object.entries(applied.sections)) {
			if (options.sections[key] !== value) options.sections[key] = value;
		}

		// Automatic availability update. This runs after the catalog has been
		// applied and is isolated in its own try/catch: a failure here must not
		// undo the tier filtering or the section write above.
		let pushMessage:
			| {
					customType: string;
					content: string;
					display: boolean;
					details: { full: string[]; nameOnly: string[] };
			  }
			| undefined;
		try {
			if (
				event.messageType === "user" &&
				!explicitSkillBlock &&
				options.forceSystemPrompt === undefined &&
				reader !== undefined
			) {
				const query = event.prompt.slice(0, config.queryMaxChars);
				const clauses = cleanAndSplitPrompt(query, config.queryMaxChars);
				if (clauses.length > 0) {
					const index = ensureSearchIndex();
					let semanticRankings: Awaited<ReturnType<typeof semanticRuntime.evaluate>> = [];
					if (config.semanticEnabled) {
						const deferredEntries = [...index.entries.values()].map((entry) => ({
							name: entry.name,
							description: entry.description,
						}));
						semanticRankings = await semanticRuntime.evaluate(
							clauses,
							deferredEntries,
							ctx.cwd ?? process.cwd(),
						);
					}
					const candidates = buildTriggerCandidates({
						index,
						clauses,
						triggerThreshold: config.triggerThreshold,
						semanticThreshold: config.semanticThreshold,
						semanticRankings,
						entries: index.entries,
					});
					const projection = ctx.sessionManager.buildSessionProjection();
					const sent = collectSentSkills(projection.entries);
					const selected = selectTieredAvailabilityUpdate(
						candidates,
						sent.full,
						sent.nameOnly,
						config.updateFullSkillCount,
					);
					if (selected.full.length + selected.nameOnly.length > 0) {
						pushMessage = {
							customType: AVAILABILITY_UPDATE_TYPE,
							content: renderAvailabilityUpdate(selected.full, selected.nameOnly, reader),
							display: false,
							details: {
								full: selected.full.map((hit) => hit.name),
								nameOnly: selected.nameOnly.map((hit) => hit.name),
							},
						};
					}
				}
			}
		} catch (error) {
			warnOnceByKey(
				"availability-update-failed",
				`availability update failed; skipping this turn: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		if (pushMessage) return { message: pushMessage };
	});

	if (config.enabled) {
		pi.on("context_with_system", (event, ctx) => {
			const eligible = supportsSystemUpgrade(ctx.model);
			const messages = upgradeAvailabilityMessages(event.messages, eligible);
			return messages ? { messages } : undefined;
		});
	}

	pi.on("tool_result", async (event, ctx) => {
		if (!config.enabled || sessionPassthrough) return;
		// `tool_result` carries the arguments and only fires for calls that
		// actually ran. A read that failed did not load the skill.
		if (event.isError) return;
		const now = Date.now();
		for (const name of detectSkillUsage(skills, event.toolName, event.input, ctx.cwd)) {
			noteUse(name, now);
		}
	});

	pi.on("agent_settled", async () => {
		await flushStoreOrWarn();
	});

	pi.on("session_shutdown", async () => {
		await flushStoreOrWarn();
		searchIndex = undefined;
		semanticRuntime.invalidateIndex();
	});

	if (config.enabled && config.newSkillDefaultPin !== null) {
		pi.registerTool({
			name: SEARCH_TOOL,
			label: "Search Deferred Skills",
			description:
				"Search the descriptions of skills that the catalog lists by name only. Use it when the task might match a skill whose name you can see but whose purpose you do not know. Returns the skill name, description and file path; load the full instructions with the read tool.",
			promptSnippet: "Search deferred skill descriptions to find a skill worth loading",
			parameters: Type.Object({
				query: Type.String({ description: "What the task needs, described in natural language." }),
				limit: Type.Optional(Type.Number({ description: "Maximum number of results to return." })),
			}),
			async execute(_toolCallId, params) {
				const query = params.query.slice(0, config.queryMaxChars);
				const noHits = () => ({
					content: [
						{
							type: "text" as const,
							text: `No deferred skill matched "${query}". Try different wording, or read a candidate skill file directly if its name looks relevant.`,
						},
					],
					details: { hits: [] },
				});
				if (sessionPassthrough) return noHits();
				const index = ensureSearchIndex();
				const requested = params.limit ?? config.maxSearchResults;
				const limit = Math.min(
					config.maxSearchResultsHardLimit,
					Math.max(1, Math.trunc(requested)),
				);
				const hits = searchSkills(index, query, limit, config.triggerThreshold);

				if (hits.length === 0) return noHits();

				const text = hits
					.map((hit) => {
						const description =
							hit.description.length > MAX_DESCRIPTION_CHARS
								? `${hit.description.slice(0, MAX_DESCRIPTION_CHARS)}...`
								: hit.description;
						return `- ${hit.name}: ${description}\n  file: ${hit.location}`;
					})
					.join("\n");
				return {
					content: [
						{
							type: "text" as const,
							text: `Matching deferred skills:\n${text}\n\nRead the file of a skill you want to use.`,
						},
					],
					details: { hits },
				};
			},
		});
	}

	pi.registerCommand(SKILLS_COMMAND, {
		description:
			"Inspect the skill catalog, pin or reset skills, and edit pi-skills-defer settings.",
		getArgumentCompletions: (prefix) => completeSkillsCommand(prefix),
		handler: async (args, ctx) => {
			// `ctx.getSystemPromptOptions()` reports pi's base options, which
			// still hold every skill, including the deferred ones. Keep the full
			// list for the classification fingerprint so a read-only command
			// cannot diverge from `before_agent_start` and trigger a recompute.
			const allSkills = toSkillInfos(ctx.getSystemPromptOptions().skills ?? []);
			const visible = allSkills.filter((skill) => !skill.disableModelInvocation);
			if (config.enabled) {
				const plan = planSetup(visible, store, effectiveConfig());
				if (plan.stage !== "S4") latchPassthrough();
			}
			await handleSkillsCommand(args, ctx, {
				visible,
				getStore: () => store,
				getConfig: () => effectiveConfig(),
				getSavedConfigView,
				getRunningConfig,
				enabled: config.enabled,
				isPassthrough: () => sessionPassthrough,
				isReady: () => isCatalogReady(effectiveConfig(), visible, store),
				getClassification: () => classificationFor(allSkills),
				getRows: () => getRows(allSkills),
				setPins,
				updateConfig,
				latchPassthrough,
				markIncompleteNotified,
			});
		},
	});
}
