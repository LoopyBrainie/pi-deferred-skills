/** Tier a skill occupies in the catalog. */
export type Tier = "default" | "deferred";

/** User-facing pin value. `auto` competes for the automatic default slots. */
export type PinValue = "default" | "auto" | "deferred";

export const PIN_VALUES: readonly PinValue[] = ["auto", "default", "deferred"];

/** Shared type guard for pin values, used by store, config and guide. */
export function isPinValue(value: unknown): value is PinValue {
	return value === "default" || value === "auto" || value === "deferred";
}

/** How the deferred list is delivered to the model. */
export type RenderMode = "separate" | "takeover";

/** The subset of pi's `Skill` shape this extension needs. */
export interface SkillInfo {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation: boolean;
}

/** Per-skill usage record. Also acts as the "seen" record for never-used skills. */
export interface UsageEntry {
	useCount: number;
	lastUsedAtMs: number;
	firstSeenAtMs: number;
}

/**
 * A pin, with the time it was set.
 *
 * Every skill in a ready catalog carries one of the three pin values. There is
 * no tombstone: an entry whose tier is missing or invalid is dropped when the
 * store is read, so the skill counts as never processed.
 */
export interface PinEntry {
	tier: PinValue;
	updatedAtMs: number;
}

/** Cross-session state, persisted as `data.json`. */
export interface StoreData {
	version: 1;
	usage: Record<string, UsageEntry>;
	pins: Record<string, PinEntry>;
}

/** User configuration, persisted as `config.json`. Every field is optional on disk. */
export interface Config {
	version: 1;
	/** Master switch. When false the extension changes nothing. */
	enabled: boolean;
	/** `separate` keeps pi's native skills block and adds a namespaced section. */
	renderMode: RenderMode;
	/** How many skills keep their full description. `0` defers every unpinned skill; pinned default skills remain default. */
	defaultSkillCount: number;
	/** Days a never-used skill is protected from being buried. */
	protectionDays: number;
	/** Half-life of the usage decay, in days. */
	halfLifeDays: number;
	/** Minimum relevance score for a search hit. */
	triggerThreshold: number;
	/** Default number of search hits. */
	maxSearchResults: number;
	/** Hard cap for the number of search hits. */
	maxSearchResultsHardLimit: number;
	/** Maximum number of characters taken from a search query. */
	queryMaxChars: number;
	/** Default pin for newly discovered skills; `null` means not configured yet. */
	newSkillDefaultPin: PinValue | null;
	/** Maximum full descriptions per `<system-availability-update>`; `0` sends name-only entries only. */
	updateFullSkillCount: number;
	/** Enable the optional semantic supplement. When false, no model is loaded or queried. */
	semanticEnabled: boolean;
	/** Explicit model directory (absolute or relative to the session cwd); `null` uses the optional model package. */
	modelDir: string | null;
	/** Minimum semantic top-1 similarity for a semantic supplement. */
	semanticThreshold: number;
}