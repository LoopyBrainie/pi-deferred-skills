import { readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic.ts";
import { isPinValue, type Config, type PinValue, type RenderMode } from "./types.ts";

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
	newSkillDefaultPin: null,
	updateFullSkillCount: 3,
	semanticEnabled: true,
	modelDir: null,
	semanticThreshold: 0.6,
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

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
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
		newSkillDefaultPin: isPinValue(record.newSkillDefaultPin)
			? record.newSkillDefaultPin
			: DEFAULT_CONFIG.newSkillDefaultPin,
		updateFullSkillCount: readNonNegativeInt(
			record.updateFullSkillCount,
			DEFAULT_CONFIG.updateFullSkillCount,
		),
		semanticEnabled: readBoolean(record.semanticEnabled, DEFAULT_CONFIG.semanticEnabled),
		modelDir:
			typeof record.modelDir === "string" && record.modelDir.trim().length > 0
				? record.modelDir.trim()
				: null,
		semanticThreshold: Math.min(
			1,
			Math.max(0, readNumber(record.semanticThreshold, DEFAULT_CONFIG.semanticThreshold)),
		),
	};
}

/**
 * Write `newSkillDefaultPin` to `config.json` atomically.
 *
 * The raw JSON object is preserved (including unknown keys and a missing
 * `version`), and a corrupt or foreign-versioned file is never overwritten.
 */
export function writeNewSkillDefaultPin(path: string, value: PinValue): void {
	if (!isPinValue(value)) {
		throw new Error(`Internal error: Invalid newSkillDefaultPin value: ${String(value)}.`);
	}

	let raw: string | undefined;
	try {
		raw = readFileSync(path, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
			raw = undefined;
		} else {
			throw new Error(`Could not read config.json: ${errorMessage(error)}`);
		}
	}

	let next: Record<string, unknown>;
	if (raw === undefined) {
		next = { version: 1, newSkillDefaultPin: value };
	} else {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			throw new Error(`config.json is not valid JSON: ${errorMessage(error)}`);
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			throw new Error("config.json must contain a JSON object.");
		}
		const record = parsed as Record<string, unknown>;
		if (Object.prototype.hasOwnProperty.call(record, "version") && record.version !== 1) {
			throw new Error(`Unsupported config.json version: ${String(record.version)}. Expected version 1.`);
		}
		next = { ...record, newSkillDefaultPin: value };
	}

	try {
		writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
	} catch (error) {
		throw new Error(`Could not write config.json: ${errorMessage(error)}`);
	}
}

/** True when a config write failed because the file is corrupt or foreign-versioned. */
export function isConfigRepairError(error: unknown): boolean {
	const message = errorMessage(error);
	return (
		message.startsWith("config.json is not valid JSON:") ||
		message === "config.json must contain a JSON object." ||
		message.startsWith("Unsupported config.json version:")
	);
}