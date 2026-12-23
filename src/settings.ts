import {
	SETTING_DEFINITIONS,
	settingDefinitionOf,
	type ConfigPatch,
	type SettingDefinition,
	type SettingKey,
} from "./config-schema.ts";
import { isPinValue, type Config } from "./types.ts";

export type ParseSettingResult =
	| { ok: true; value: Config[SettingKey] }
	| { ok: false; error: string };

export type PlanConfigUpdateResult =
	| { ok: true; updates: ConfigPatch; changedKeys: SettingKey[] }
	| { ok: false; error: string };

/** True when `value` names one of the 14 settable config fields. */
export function isSettingKey(value: string): value is SettingKey {
	return SETTING_DEFINITIONS.some((definition) => definition.key === value);
}

function constraintFor(definition: SettingDefinition): string {
	if (definition.kind === "boolean") return "true or false";
	if (definition.kind === "enum") return `one of: ${(definition.values ?? []).join(", ")}`;
	if (definition.integer) return `an integer >= ${definition.min ?? 0}`;
	return `a number in [${definition.min ?? 0}, ${definition.max ?? 1}]`;
}

function invalidValue(
	key: SettingKey,
	raw: string,
	definition: SettingDefinition,
): ParseSettingResult {
	return {
		ok: false,
		error: `Invalid value "${raw}" for ${key}. Expected ${constraintFor(definition)}.`,
	};
}

/**
 * Parse a raw textual setting value into a canonical config value.
 *
 * Validation is strict: integers and thresholds use explicit decimal grammar
 * so every accepted value survives a resolveConfig round trip unchanged.
 */
export function parseSettingInput(key: SettingKey, raw: string): ParseSettingResult {
	const definition = settingDefinitionOf(key);
	if (!definition) return { ok: false, error: `Unknown setting "${key}".` };
	const trimmed = raw.trim();

	if (definition.kind === "path") {
		if (key !== "modelDir") return invalidValue(key, trimmed, definition);
		if (trimmed === "" || trimmed === "null") return { ok: true, value: null };
		return { ok: true, value: trimmed };
	}

	if (definition.kind === "boolean") {
		if (trimmed === "true" || trimmed === "false") {
			return { ok: true, value: trimmed === "true" };
		}
		return invalidValue(key, trimmed, definition);
	}

	if (definition.kind === "enum") {
		if (key === "newSkillDefaultPin") {
			if (isPinValue(trimmed)) return { ok: true, value: trimmed };
			return invalidValue(key, trimmed, definition);
		}
		if (definition.values?.includes(trimmed)) return { ok: true, value: trimmed };
		return invalidValue(key, trimmed, definition);
	}

	if (definition.integer) {
		const min = definition.min ?? 0;
		const pattern = min >= 1 ? /^[1-9][0-9]*$/ : /^(0|[1-9][0-9]*)$/;
		if (!pattern.test(trimmed)) return invalidValue(key, trimmed, definition);
		const value = Number(trimmed);
		if (!Number.isSafeInteger(value)) return invalidValue(key, trimmed, definition);
		if (value < min) return invalidValue(key, trimmed, definition);
		if (definition.max !== undefined && value > definition.max) {
			return invalidValue(key, trimmed, definition);
		}
		return { ok: true, value };
	}

	if (!/^(0|1)(\.[0-9]+)?$/.test(trimmed)) {
		return invalidValue(key, trimmed, definition);
	}
	const value = Number(trimmed);
	const min = definition.min ?? 0;
	const max = definition.max ?? 1;
	if (!Number.isFinite(value) || value < min || value > max) {
		return invalidValue(key, trimmed, definition);
	}
	return { ok: true, value };
}

/**
 * Runtime check for an already-typed config value.
 *
 * Used by the low-level config writer so a caller cannot write an unknown key
 * or a value that would not survive `resolveConfig` unchanged.
 */
export function validateSettingValue(
	key: SettingKey,
	value: unknown,
): { ok: true } | { ok: false } {
	const definition = settingDefinitionOf(key);
	if (!definition) return { ok: false };

	if (key === "newSkillDefaultPin") {
		return isPinValue(value) ? { ok: true } : { ok: false };
	}
	if (key === "modelDir") {
		if (value === null) return { ok: true };
		if (typeof value !== "string") return { ok: false };
		const parsed = parseSettingInput(key, value);
		return parsed.ok && parsed.value === value ? { ok: true } : { ok: false };
	}
	if (definition.kind === "boolean") {
		return typeof value === "boolean" ? { ok: true } : { ok: false };
	}
	if (definition.kind === "enum") {
		if (typeof value !== "string") return { ok: false };
		return parseSettingInput(key, value).ok ? { ok: true } : { ok: false };
	}
	if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false };
	const parsed = parseSettingInput(key, String(value));
	return parsed.ok && parsed.value === value ? { ok: true } : { ok: false };
}

/**
 * Plan the patch for one setting change against the config it is applied to.
 *
 * `maxSearchResults` is rejected above the current hard limit, while lowering
 * `maxSearchResultsHardLimit` below `maxSearchResults` clamps both together.
 */
export function planConfigUpdate(
	saved: Config,
	key: SettingKey,
	value: Config[SettingKey],
): PlanConfigUpdateResult {
	const definition = settingDefinitionOf(key);
	if (!definition) return { ok: false, error: `Unknown setting "${key}".` };
	if (!validateSettingValue(key, value).ok) {
		return {
			ok: false,
			error: `Invalid value "${String(value)}" for ${key}. Expected ${constraintFor(definition)}.`,
		};
	}

	if (key === "maxSearchResults") {
		const next = value as number;
		if (next > saved.maxSearchResultsHardLimit) {
			return {
				ok: false,
				error: `Invalid value "${next}" for maxSearchResults. Must be <= maxSearchResultsHardLimit (${saved.maxSearchResultsHardLimit}).`,
			};
		}
		return { ok: true, updates: { maxSearchResults: next }, changedKeys: ["maxSearchResults"] };
	}

	if (key === "maxSearchResultsHardLimit") {
		const next = value as number;
		if (next < saved.maxSearchResults) {
			return {
				ok: true,
				updates: { maxSearchResultsHardLimit: next, maxSearchResults: next },
				changedKeys: ["maxSearchResultsHardLimit", "maxSearchResults"],
			};
		}
		return {
			ok: true,
			updates: { maxSearchResultsHardLimit: next },
			changedKeys: ["maxSearchResultsHardLimit"],
		};
	}

	const updates: ConfigPatch = {};
	(updates as Record<SettingKey, Config[SettingKey]>)[key] = value;
	return { ok: true, updates, changedKeys: [key] };
}

/** Apply a planned patch to a config snapshot. */
export function applyConfigUpdates(saved: Config, updates: ConfigPatch): Config {
	return { ...saved, ...updates } as Config;
}

/** Canonical display text for a config value. */
export function formatSettingValue(key: SettingKey, value: Config[SettingKey]): string {
	if (value === null) return key === "newSkillDefaultPin" ? "(unset)" : "(default)";
	return String(value);
}

/** Keys whose saved value differs from the value the running instance loaded. */
export function pendingKeys(saved: Config, active: Config): SettingKey[] {
	return SETTING_DEFINITIONS.filter(
		(definition) => saved[definition.key] !== active[definition.key],
	).map((definition) => definition.key);
}

/** Description for a setting item, with a trailing pending note when needed. */
export function formatSettingDescription(
	definition: SettingDefinition,
	saved: Config,
	active: Config,
): string {
	const key = definition.key;
	if (saved[key] === active[key]) return definition.description;
	return `${definition.description} Saved ${formatSettingValue(key, saved[key])}, active ${formatSettingValue(key, active[key])}, reload pending.`;
}

/** Single-field query output for `/skills setting <key>`. */
export function formatSettingQuery(key: SettingKey, saved: Config, active: Config): string {
	const definition = settingDefinitionOf(key);
	if (!definition) return "";
	const pending =
		saved[key] === active[key]
			? ""
			: ` (active ${formatSettingValue(key, active[key])}, reload pending.)`;
	return `${key} = ${formatSettingValue(key, saved[key])}${pending}\n${definition.description}`;
}

/** Full 14-line listing for non-UI `/skills setting`. */
export function formatAllSettings(saved: Config, active: Config): string {
	return SETTING_DEFINITIONS.map((definition) => {
		const key = definition.key;
		const pending =
			saved[key] === active[key]
				? ""
				: ` (active ${formatSettingValue(key, active[key])}, reload pending.)`;
		return `${key} = ${formatSettingValue(key, saved[key])}${pending}`;
	}).join("\n");
}