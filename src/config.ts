import type { Config, RenderMode } from "./types.ts";

export const DEFAULT_CONFIG: Config = {
	version: 1,
	enabled: true,
	renderMode: "separate",
	defaultSkillCount: 8,
	protectionDays: 7,
	halfLifeDays: 30,
	triggerThreshold: 0.6,
	maxSearchResults: 3,
	maxSearchResultsHardLimit: 8,
	queryMaxChars: 2000,
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function readNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readPositiveInt(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const truncated = Math.trunc(value);
	return truncated > 0 ? truncated : fallback;
}

function readNonNegativeInt(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.max(0, Math.trunc(value));
}

function readRenderMode(value: unknown, fallback: RenderMode): RenderMode {
	return value === "separate" || value === "takeover" ? value : fallback;
}

/**
 * Merge a parsed `config.json` payload onto the defaults.
 *
 * Unknown keys are dropped, invalid values fall back to their default, and a
 * config file written by a newer version is ignored wholesale.
 */
export function resolveConfig(raw: unknown): Config {
	const record = asRecord(raw);
	if (!record) return { ...DEFAULT_CONFIG };
	if (record.version !== undefined && record.version !== DEFAULT_CONFIG.version) {
		return { ...DEFAULT_CONFIG };
	}

	const hardLimit = readPositiveInt(record.maxSearchResultsHardLimit, DEFAULT_CONFIG.maxSearchResultsHardLimit);

	return {
		version: DEFAULT_CONFIG.version,
		enabled: readBoolean(record.enabled, DEFAULT_CONFIG.enabled),
		renderMode: readRenderMode(record.renderMode, DEFAULT_CONFIG.renderMode),
		defaultSkillCount: readNonNegativeInt(record.defaultSkillCount, DEFAULT_CONFIG.defaultSkillCount),
		protectionDays: readPositiveInt(record.protectionDays, DEFAULT_CONFIG.protectionDays),
		halfLifeDays: readPositiveInt(record.halfLifeDays, DEFAULT_CONFIG.halfLifeDays),
		triggerThreshold: Math.min(1, Math.max(0, readNumber(record.triggerThreshold, DEFAULT_CONFIG.triggerThreshold))),
		maxSearchResults: Math.min(
			hardLimit,
			readPositiveInt(record.maxSearchResults, DEFAULT_CONFIG.maxSearchResults),
		),
		maxSearchResultsHardLimit: hardLimit,
		queryMaxChars: readPositiveInt(record.queryMaxChars, DEFAULT_CONFIG.queryMaxChars),
	};
}
