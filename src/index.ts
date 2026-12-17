import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir, parseSkillBlock } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { applyCatalog } from "./apply.ts";
import { type Classification, classify, skillSetFingerprint, toSkillInfos } from "./catalog.ts";
import { completeSkillsCommand, handleSkillsCommand } from "./command.ts";
import { DEFAULT_CONFIG, resolveConfig } from "./config.ts";
import { buildNotice, resolveFileReadTool } from "./render.ts";
import { type SearchIndex, type SkillSearchEntry, buildSearchIndex, searchSkills } from "./search.ts";
import { emptyStore, markSeen, applyDelta, emptyDelta, mergeDeltas, readStore, recordUse, setPin as setPinEntry, writeStore } from "./store.ts";
import { withFileLock } from "./lock.ts";
import { detectSkillUsage } from "./tracker.ts";
import { extractTriggers } from "./triggers.ts";
import type { PinEntry, SkillInfo, StoreData, Tier } from "./types.ts";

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
	let classification: Classification | undefined;
	let skills: SkillInfo[] = [];
	let fingerprint = "";
	let epochDirty = true;
	let delta = emptyDelta();
	let flushQueue: Promise<void> = Promise.resolve();
	let searchIndex: SearchIndex | undefined;
	const warned = new Set<string>();

	function warnOnce(message: string): void {
		if (warned.has(message)) return;
		warned.add(message);
		// stderr on purpose: these are operator diagnostics, and stdout belongs
		// to pi's own output (including the JSON event stream).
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
		if (config.enabled) markSeenSkills(list);
		classification = classify(list, store, config, Date.now());
		fingerprint = currentFingerprint;
		epochDirty = false;
		searchIndex = undefined;
		return classification;
	}

	function ensureSearchIndex(): SearchIndex {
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

	async function setPin(name: string, tier: Tier | undefined): Promise<void> {
		const now = Date.now();
		store = setPinEntry(store, name, tier ?? null, now);
		const entry: PinEntry = { tier: tier ?? null, updatedAtMs: now };
		delta.pins.set(name, entry);
		epochDirty = true;
		classification = undefined;
		searchIndex = undefined;
		await flushStore();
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

	pi.on("session_start", async () => {
		// Persist anything still pending before the store is re-read, so a
		// session switch cannot drop the previous session's usage.
		await flushStoreOrWarn();
		store = readStore(dataPath);
		classification = undefined;
		skills = [];
		fingerprint = "";
		epochDirty = true;
		searchIndex = undefined;
	});

	pi.on("session_compact", async () => {
		// A compaction ends the current cache epoch: recompute the tiers so a
		// skill used since the session started can be promoted.
		epochDirty = true;
		searchIndex = undefined;
	});

	pi.on("before_agent_start", async (event) => {
		if (!config.enabled) return;
		const options = event.systemPromptOptions;
		const current = toSkillInfos(options.skills ?? []);
		skills = current;

		const currentFingerprint = skillSetFingerprint(current);
		const structuralChange = currentFingerprint !== fingerprint;
		if (epochDirty || structuralChange || !classification) {
			markSeenSkills(current);
			classification = classify(current, store, config, Date.now());
			fingerprint = currentFingerprint;
			epochDirty = false;
			searchIndex = undefined;
		}
		const tiers = classification;

		// A `/skill:<name>` invocation is expanded by pi into a skill block
		// before this event fires, so the block is the reliable signal that the
		// skill was used on purpose.
		if (event.messageType === "user") {
			const block = parseSkillBlock(event.prompt);
			if (block && current.some((skill) => skill.name === block.name)) {
				noteUse(block.name, Date.now());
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
	});

	pi.on("tool_result", async (event, ctx) => {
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
	});

	if (config.enabled) {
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
				const index = ensureSearchIndex();
				const requested = params.limit ?? config.maxSearchResults;
				const limit = Math.min(
					config.maxSearchResultsHardLimit,
					Math.max(1, Math.trunc(requested)),
				);
				const query = params.query.slice(0, config.queryMaxChars);
				const hits = searchSkills(index, query, limit, config.triggerThreshold);

				if (hits.length === 0) {
					return {
						content: [
							{
								type: "text" as const,
								text: `No deferred skill matched "${query}". Try different wording, or read a candidate skill file directly if its name looks relevant.`,
							},
						],
						details: { hits: [] },
					};
				}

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
		description: "Inspect the skill catalog and pin skills to the default or deferred tier",
		getArgumentCompletions: (prefix) => completeSkillsCommand(prefix),
		handler: async (args, ctx) => {
			// `ctx.getSystemPromptOptions()` reports pi's base options, which
			// still hold every skill, including the deferred ones. Keep the full
			// list for the classification fingerprint so a read-only command
			// cannot diverge from `before_agent_start` and trigger a recompute.
			const allSkills = toSkillInfos(ctx.getSystemPromptOptions().skills ?? []);
			const visible = allSkills.filter((skill) => !skill.disableModelInvocation);
			await handleSkillsCommand(args, ctx, {
				visible,
				current: classificationFor(allSkills),
				store,
				enabled: config.enabled,
				setPin,
			});
		},
	});
}
