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
import { emptyStore, markSeen, mergeStores, readStore, recordUse, writeStore } from "./store.ts";
import { detectSkillUsage } from "./tracker.ts";
import { extractTriggers } from "./triggers.ts";
import type { SkillInfo, StoreData, Tier } from "./types.ts";

const DATA_DIR_NAME = "pi-skills-defer";
const SKILLS_COMMAND = "skills";
const SEARCH_TOOL = "skills_search";

/** The Agent Skills spec caps descriptions at 1024 characters. */
const MAX_DESCRIPTION_CHARS = 1024;

export default function piSkillsDefer(pi: ExtensionAPI) {
	const directory = join(getAgentDir(), DATA_DIR_NAME);
	const configPath = join(directory, "config.json");
	const dataPath = join(directory, "data.json");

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
	let storeDirty = false;
	let pendingUses: string[] = [];
	let searchIndex: SearchIndex | undefined;
	let ownsSkillsSection = false;
	const warned = new Set<string>();

	function warnOnce(message: string): void {
		if (warned.has(message)) return;
		warned.add(message);
		// stderr on purpose: these are operator diagnostics, and stdout belongs
		// to pi's own output (including the JSON event stream).
		console.error(`[pi-skills-defer] ${message}`);
	}

	function markSeenSkills(list: SkillInfo[]): void {
		const now = Date.now();
		for (const skill of list) {
			if (skill.disableModelInvocation) continue;
			if (store.usage[skill.name]) continue;
			store = markSeen(store, skill.name, now);
			storeDirty = true;
		}
	}

	/**
	 * Persist usage and pins.
	 *
	 * The file is re-read first and merged, so a second pi session that wrote
	 * the same file while this session was running does not lose its history.
	 */
	function flushStore(): void {
		if (!storeDirty && pendingUses.length === 0) return;
		const now = Date.now();
		for (const name of pendingUses) {
			store = recordUse(store, name, now);
		}
		pendingUses = [];
		try {
			const merged = mergeStores(readStore(dataPath), store);
			store = merged;
			writeStore(dataPath, merged);
			storeDirty = false;
		} catch (error) {
			warnOnce(
				`could not persist the usage store: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	function classificationFor(list: SkillInfo[]): Classification {
		const currentFingerprint = skillSetFingerprint(list);
		if (classification && currentFingerprint === fingerprint) return classification;
		markSeenSkills(list);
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

	function setPin(name: string, tier: Tier | undefined): void {
		const pins = { ...store.pins };
		if (tier) {
			pins[name] = tier;
		} else {
			delete pins[name];
		}
		store = { version: 1, usage: store.usage, pins };
		storeDirty = true;
		epochDirty = true;
		classification = undefined;
		ownsSkillsSection = false;
		flushStore();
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
		store = readStore(dataPath);
		classification = undefined;
		skills = [];
		fingerprint = "";
		epochDirty = true;
		storeDirty = false;
		pendingUses = [];
		searchIndex = undefined;
		ownsSkillsSection = false;
	});

	pi.on("session_compact", async () => {
		// A compaction ends the current cache epoch: recompute the tiers so a
		// skill used since the session started can be promoted.
		epochDirty = true;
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
				pendingUses.push(block.name);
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
			ownsSkillsSection,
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
		if (applied.wroteSkillsSection) ownsSkillsSection = true;
	});

	pi.on("tool_result", async (event) => {
		// `tool_result` carries the arguments and only fires for calls that
		// actually ran. A read that failed did not load the skill.
		if (event.isError) return;
		for (const name of detectSkillUsage(skills, event.toolName, event.input)) {
			pendingUses.push(name);
		}
	});

	pi.on("agent_settled", async () => {
		flushStore();
	});

	pi.on("session_shutdown", async () => {
		flushStore();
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
			// still hold every skill, including the deferred ones.
			const visible = toSkillInfos(ctx.getSystemPromptOptions().skills ?? []).filter(
				(skill) => !skill.disableModelInvocation,
			);
			await handleSkillsCommand(args, ctx, {
				visible,
				current: classificationFor(visible),
				store,
				enabled: config.enabled,
				setPin,
			});
		},
	});
}
