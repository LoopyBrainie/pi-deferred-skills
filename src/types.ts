/** Tier a skill occupies in the catalog. */
export type Tier = "default" | "deferred";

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
 * `tier: null` is a tombstone: the skill was explicitly unpinned at that time.
 * Keeping the timestamp lets two concurrent sessions merge pins without an
 * older session resurrecting a pin that a newer one removed.
 */
export interface PinEntry {
	tier: Tier | null;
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
}
