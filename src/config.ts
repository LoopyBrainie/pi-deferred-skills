import { readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic.ts";
import {
	DEFAULT_CONFIG,
	SETTING_DEFINITIONS,
	type ConfigPatch,
	type SettingKey,
} from "./config-schema.ts";
import {
	isSettingKey,
	planConfigUpdate,
	validateSettingValue,
} from "./settings.ts";
import { isPinValue, type Config, type RenderMode } from "./types.ts";

export { DEFAULT_CONFIG };

export interface ConfigWriteResult {
	config: Config;
	updates: ConfigPatch;
	changedKeys: SettingKey[];
}

export type ConfigFileView =
	| { status: "ok" | "missing"; config: Config; warnings?: string[] }
	| { status: "error"; error: string; repair: boolean };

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

function configWarnings(record: Record<string, unknown>, resolved: Config): string[] {
	const warnings: string[] = [];
	const unknown = Object.keys(record)
		.filter((key) => key !== "version" && !isSettingKey(key))
		.sort();
	if (unknown.length > 0) {
		warnings.push(`Unknown config.json keys are ignored: ${unknown.join(", ")}.`);
	}
	const normalized = SETTING_DEFINITIONS.filter(
		(definition) =>
			Object.prototype.hasOwnProperty.call(record, definition.key) &&
			record[definition.key] !== resolved[definition.key],
	).map((definition) => definition.key);
	if (normalized.length > 0) {
		warnings.push(`config.json values were normalized on read: ${normalized.join(", ")}.`);
	}
	return warnings;
}

/**
 * Read `config.json` into a discriminated view.
 *
 * Corrupt JSON, non-object payloads and foreign versions fail with `repair:
 * true`, while permission/IO errors keep `repair: false` so the caller does
 * not tell the user to delete a file it could not read.
 */
export function readConfigFile(path: string): ConfigFileView {
	let raw: string;
	try {
		raw = readFileSync(path, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
			return { status: "missing", config: { ...DEFAULT_CONFIG } };
		}
		return {
			status: "error",
			error: `Could not read config.json: ${errorMessage(error)}`,
			repair: false,
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		return {
			status: "error",
			error: `config.json is not valid JSON: ${errorMessage(error)}`,
			repair: true,
		};
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return {
			status: "error",
			error: "config.json must contain a JSON object.",
			repair: true,
		};
	}
	const record = parsed as Record<string, unknown>;
	if (Object.prototype.hasOwnProperty.call(record, "version") && record.version !== 1) {
		return {
			status: "error",
			error: `Unsupported config.json version: ${String(record.version)}. Expected version 1.`,
			repair: true,
		};
	}

	const resolved = resolveConfig(record);
	const warnings = configWarnings(record, resolved);
	if (warnings.length > 0) {
		return { status: "ok", config: resolved, warnings };
	}
	return { status: "ok", config: resolved };
}

/**
 * Validate and write one config field atomically.
 *
 * The raw JSON object is preserved (including unknown keys and a missing
 * `version`), the write is planned against the latest parsed disk state, and
 * a corrupt or foreign-versioned file is never overwritten.
 */
export function writeConfigFields(
	path: string,
	key: SettingKey,
	value: Config[SettingKey],
): ConfigWriteResult {
	if (typeof key !== "string" || !isSettingKey(key)) {
		throw new Error(`Internal error: Unknown setting: ${String(key)}.`);
	}
	if (key === "newSkillDefaultPin" && !isPinValue(value)) {
		throw new Error(`Internal error: Invalid newSkillDefaultPin value: ${String(value)}.`);
	}
	if (!validateSettingValue(key, value).ok) {
		throw new Error(`Internal error: Invalid ${key} value: ${String(value)}.`);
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

	let record: Record<string, unknown> | undefined;
	if (raw !== undefined) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			throw new Error(`config.json is not valid JSON: ${errorMessage(error)}`);
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			throw new Error("config.json must contain a JSON object.");
		}
		record = parsed as Record<string, unknown>;
		if (Object.prototype.hasOwnProperty.call(record, "version") && record.version !== 1) {
			throw new Error(`Unsupported config.json version: ${String(record.version)}. Expected version 1.`);
		}
	}

	const base: Record<string, unknown> = record ?? { version: 1 };
	const latest = resolveConfig(base);
	const plan = planConfigUpdate(latest, key, value);
	if (!plan.ok) throw new Error(plan.error);
	const next: Record<string, unknown> = { ...base, ...plan.updates };

	try {
		writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
	} catch (error) {
		throw new Error(`Could not write config.json: ${errorMessage(error)}`);
	}

	return {
		config: resolveConfig(next),
		updates: plan.updates,
		changedKeys: plan.changedKeys,
	};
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