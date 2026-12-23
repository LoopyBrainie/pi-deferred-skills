import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, resolveConfig } from "../src/config.ts";
import {
	SETTING_DEFINITIONS,
	type ConfigPatch,
	type SettingKey,
} from "../src/config-schema.ts";
import {
	applyConfigUpdates,
	formatAllSettings,
	formatSettingDescription,
	formatSettingQuery,
	formatSettingValue,
	isSettingKey,
	parseSettingInput,
	pendingKeys,
	planConfigUpdate,
	validateSettingValue,
} from "../src/settings.ts";
import { PIN_VALUES, type Config } from "../src/types.ts";

const EXPECTED_KEYS: SettingKey[] = [
	"enabled",
	"renderMode",
	"defaultSkillCount",
	"protectionDays",
	"halfLifeDays",
	"newSkillDefaultPin",
	"updateFullSkillCount",
	"triggerThreshold",
	"maxSearchResults",
	"maxSearchResultsHardLimit",
	"queryMaxChars",
	"semanticEnabled",
	"semanticThreshold",
	"modelDir",
];

function config(extra: Partial<Config> = {}): Config {
	return { ...DEFAULT_CONFIG, ...extra };
}

function parsed(key: SettingKey, raw: string) {
	const result = parseSettingInput(key, raw);
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error(result.error);
	return result.value;
}

function expectRejected(key: SettingKey, raw: string, expected: string) {
	const result = parseSettingInput(key, raw);
	expect(result.ok).toBe(false);
	if (result.ok) throw new Error(`expected ${raw} to be rejected`);
	expect(result.error).toBe(expected);
}

describe("SETTING_DEFINITIONS", () => {
	it("lists all 14 settable keys in the documented order", () => {
		expect(SETTING_DEFINITIONS.map((definition) => definition.key)).toEqual(EXPECTED_KEYS);
		expect(new Set(EXPECTED_KEYS).size).toBe(14);
	});

	it("exposes metadata, defaults and non-empty descriptions", () => {
		for (const definition of SETTING_DEFINITIONS) {
			expect(definition.label).toBe(definition.key);
			expect(definition.default).toEqual(DEFAULT_CONFIG[definition.key]);
			expect(definition.description.length).toBeGreaterThan(0);
		}
		const byKey = new Map(SETTING_DEFINITIONS.map((definition) => [definition.key, definition]));
		expect(byKey.get("enabled")?.kind).toBe("boolean");
		expect(byKey.get("renderMode")?.values).toEqual(["separate", "takeover"]);
		expect(byKey.get("newSkillDefaultPin")?.values).toEqual(PIN_VALUES);
		expect(byKey.get("defaultSkillCount")?.min).toBe(0);
		expect(byKey.get("protectionDays")?.min).toBe(1);
		expect(byKey.get("triggerThreshold")?.min).toBe(0);
		expect(byKey.get("triggerThreshold")?.max).toBe(1);
		expect(byKey.get("modelDir")?.kind).toBe("path");
		expect(byKey.get("modelDir")?.nullable).toBe(true);
	});

	it("recognises only the 14 setting keys", () => {
		for (const key of EXPECTED_KEYS) expect(isSettingKey(key)).toBe(true);
		expect(isSettingKey("version")).toBe(false);
		expect(isSettingKey("bogus")).toBe(false);
	});
});

describe("parseSettingInput", () => {
	it("parses booleans case-sensitively after trimming", () => {
		expect(parsed("enabled", "true")).toBe(true);
		expect(parsed("enabled", " false ")).toBe(false);
		expect(parsed("semanticEnabled", "true")).toBe(true);
		expectRejected("enabled", "TRUE", 'Invalid value "TRUE" for enabled. Expected true or false.');
		expectRejected("enabled", "1", 'Invalid value "1" for enabled. Expected true or false.');
		expectRejected("semanticEnabled", "", 'Invalid value "" for semanticEnabled. Expected true or false.');
	});

	it("parses enum values from the shared constants", () => {
		expect(parsed("renderMode", "separate")).toBe("separate");
		expect(parsed("renderMode", " takeover ")).toBe("takeover");
		expectRejected(
			"renderMode",
			"merged",
			'Invalid value "merged" for renderMode. Expected one of: separate, takeover.',
		);
		expect(parsed("newSkillDefaultPin", "auto")).toBe("auto");
		expect(parsed("newSkillDefaultPin", "default")).toBe("default");
		expect(parsed("newSkillDefaultPin", "deferred")).toBe("deferred");
		expectRejected(
			"newSkillDefaultPin",
			"null",
			'Invalid value "null" for newSkillDefaultPin. Expected one of: auto, default, deferred.',
		);
		expectRejected(
			"newSkillDefaultPin",
			"",
			'Invalid value "" for newSkillDefaultPin. Expected one of: auto, default, deferred.',
		);
	});

	it("accepts strict non-negative integers for zero-based fields", () => {
		for (const key of ["defaultSkillCount", "updateFullSkillCount"] as const) {
			expect(parsed(key, "0")).toBe(0);
			expect(parsed(key, " 12 ")).toBe(12);
			expectRejected(key, "-1", `Invalid value "-1" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "+1", `Invalid value "+1" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "-0", `Invalid value "-0" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "01", `Invalid value "01" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "1.0", `Invalid value "1.0" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "1e3", `Invalid value "1e3" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "abc", `Invalid value "abc" for ${key}. Expected an integer >= 0.`);
			expectRejected(key, "", `Invalid value "" for ${key}. Expected an integer >= 0.`);
		}
	});

	it("accepts strict positive integers for one-based fields", () => {
		for (const key of [
			"protectionDays",
			"halfLifeDays",
			"maxSearchResults",
			"maxSearchResultsHardLimit",
			"queryMaxChars",
		] as const) {
			expect(parsed(key, "1")).toBe(1);
			expect(parsed(key, "2000")).toBe(2000);
			expectRejected(key, "0", `Invalid value "0" for ${key}. Expected an integer >= 1.`);
			expectRejected(key, "-3", `Invalid value "-3" for ${key}. Expected an integer >= 1.`);
			expectRejected(key, "02", `Invalid value "02" for ${key}. Expected an integer >= 1.`);
		}
	});

	it("accepts strict decimals in [0, 1] for thresholds", () => {
		expect(parsed("triggerThreshold", "0")).toBe(0);
		expect(parsed("triggerThreshold", "1")).toBe(1);
		expect(parsed("triggerThreshold", " 0.75 ")).toBe(0.75);
		expect(parsed("triggerThreshold", "1.000")).toBe(1);
		expect(parsed("semanticThreshold", "0.5")).toBe(0.5);
		for (const raw of [
			"1.5",
			"-0.1",
			"-0",
			"+0.5",
			"01.5",
			"5e-1",
			"NaN",
			"Infinity",
			"",
			"0.",
		]) {
			expectRejected(
				"triggerThreshold",
				raw,
				`Invalid value "${raw}" for triggerThreshold. Expected a number in [0, 1].`,
			);
		}
	});

	it("parses modelDir with trimming and null normalization", () => {
		expect(parsed("modelDir", "  /models/blink  ")).toBe("/models/blink");
		expect(parsed("modelDir", "relative-dir")).toBe("relative-dir");
		expect(parsed("modelDir", "")).toBeNull();
		expect(parsed("modelDir", "   ")).toBeNull();
		expect(parsed("modelDir", "null")).toBeNull();
		expect(parsed("modelDir", "null")).toBeNull();
	});
});

describe("validateSettingValue", () => {
	it("accepts canonical typed values and rejects everything else", () => {
		expect(validateSettingValue("enabled", true).ok).toBe(true);
		expect(validateSettingValue("enabled", "true").ok).toBe(false);
		expect(validateSettingValue("defaultSkillCount", 3).ok).toBe(true);
		expect(validateSettingValue("defaultSkillCount", 1.5).ok).toBe(false);
		expect(validateSettingValue("defaultSkillCount", -1).ok).toBe(false);
		expect(validateSettingValue("defaultSkillCount", Number.NaN).ok).toBe(false);
		expect(validateSettingValue("triggerThreshold", 0.5).ok).toBe(true);
		expect(validateSettingValue("triggerThreshold", 1.5).ok).toBe(false);
		expect(validateSettingValue("newSkillDefaultPin", "auto").ok).toBe(true);
		expect(validateSettingValue("newSkillDefaultPin", null).ok).toBe(false);
		expect(validateSettingValue("newSkillDefaultPin", "bogus").ok).toBe(false);
		expect(validateSettingValue("renderMode", "takeover").ok).toBe(true);
		expect(validateSettingValue("renderMode", "bogus").ok).toBe(false);
		expect(validateSettingValue("modelDir", null).ok).toBe(true);
		expect(validateSettingValue("modelDir", "/models/blink").ok).toBe(true);
		expect(validateSettingValue("modelDir", " /models/blink ").ok).toBe(false);
		expect(validateSettingValue("modelDir", "").ok).toBe(false);
		expect(validateSettingValue("modelDir", 42).ok).toBe(false);
	});
});

describe("planConfigUpdate", () => {
	it("plans a single-field update and respects the fixed point", () => {
		const saved = config();
		const result = planConfigUpdate(saved, "defaultSkillCount", 5);
		expect(result).toEqual({
			ok: true,
			updates: { defaultSkillCount: 5 },
			changedKeys: ["defaultSkillCount"],
		});
		if (!result.ok) throw new Error(result.error);
		const next = applyConfigUpdates(saved, result.updates);
		expect(resolveConfig(next).defaultSkillCount).toBe(5);
	});

	it("rejects maxSearchResults above the current hard limit", () => {
		const saved = config({ maxSearchResults: 4, maxSearchResultsHardLimit: 4 });
		expect(planConfigUpdate(saved, "maxSearchResults", 5)).toEqual({
			ok: false,
			error:
				'Invalid value "5" for maxSearchResults. Must be <= maxSearchResultsHardLimit (4).',
		});
	});

	it("clamps maxSearchResults when the hard limit is lowered", () => {
		const saved = config({ maxSearchResults: 6, maxSearchResultsHardLimit: 8 });
		const result = planConfigUpdate(saved, "maxSearchResultsHardLimit", 4);
		expect(result).toEqual({
			ok: true,
			updates: { maxSearchResultsHardLimit: 4, maxSearchResults: 4 },
			changedKeys: ["maxSearchResultsHardLimit", "maxSearchResults"],
		});
		if (!result.ok) throw new Error(result.error);
		const next = resolveConfig(applyConfigUpdates(saved, result.updates));
		expect(next.maxSearchResultsHardLimit).toBe(4);
		expect(next.maxSearchResults).toBe(4);
	});

	it("does not clamp when the hard limit stays above maxSearchResults", () => {
		const saved = config({ maxSearchResults: 3, maxSearchResultsHardLimit: 8 });
		const result = planConfigUpdate(saved, "maxSearchResultsHardLimit", 5);
		expect(result).toEqual({
			ok: true,
			updates: { maxSearchResultsHardLimit: 5 },
			changedKeys: ["maxSearchResultsHardLimit"],
		});
	});

	it("keeps resolveConfig(savedAfter) equal to the written value", () => {
		const cases: Array<[SettingKey, string]> = [
			["enabled", "false"],
			["renderMode", "takeover"],
			["defaultSkillCount", "0"],
			["defaultSkillCount", "12"],
			["protectionDays", "1"],
			["halfLifeDays", "45"],
			["newSkillDefaultPin", "deferred"],
			["updateFullSkillCount", "0"],
			["triggerThreshold", "0"],
			["triggerThreshold", "1"],
			["triggerThreshold", "0.42"],
			["maxSearchResults", "8"],
			["maxSearchResultsHardLimit", "8"],
			["queryMaxChars", "1500"],
			["semanticEnabled", "false"],
			["semanticThreshold", "0.25"],
			["modelDir", "/models/blink"],
			["modelDir", "null"],
		];
		for (const [key, raw] of cases) {
			const saved = config({ maxSearchResultsHardLimit: 8, maxSearchResults: 3 });
			const value = parsed(key, raw);
			const result = planConfigUpdate(saved, key, value);
			if (!result.ok) throw new Error(`${key}=${raw}: ${result.error}`);
			const next = applyConfigUpdates(saved, result.updates);
			const resolved = resolveConfig(next);
			for (const changed of result.changedKeys) {
				expect(resolved[changed]).toBe(next[changed]);
			}
		}
	});
});

describe("formatting and pending helpers", () => {
	it("formats null values by field", () => {
		expect(formatSettingValue("newSkillDefaultPin", null)).toBe("(unset)");
		expect(formatSettingValue("modelDir", null)).toBe("(default)");
		expect(formatSettingValue("defaultSkillCount", 8)).toBe("8");
		expect(formatSettingValue("enabled", true)).toBe("true");
	});

	it("reports pending keys and appends the pending description", () => {
		const saved = config({ defaultSkillCount: 5, newSkillDefaultPin: "auto" });
		const active = config({ defaultSkillCount: 8, newSkillDefaultPin: null });
		expect(pendingKeys(saved, active)).toEqual([
			"defaultSkillCount",
			"newSkillDefaultPin",
		]);

		const countDef = SETTING_DEFINITIONS.find(
			(definition) => definition.key === "defaultSkillCount",
		)!;
		expect(formatSettingDescription(countDef, config(), config())).toBe(
			countDef.description,
		);
		expect(formatSettingDescription(countDef, saved, active)).toBe(
			`${countDef.description} Saved 5, active 8, reload pending.`,
		);
		const pinDef = SETTING_DEFINITIONS.find(
			(definition) => definition.key === "newSkillDefaultPin",
		)!;
		expect(formatSettingDescription(pinDef, saved, active)).toBe(
			`${pinDef.description} Saved auto, active (unset), reload pending.`,
		);
	});

	it("formats a single-field query with and without pending state", () => {
		const active = config({ defaultSkillCount: 8, newSkillDefaultPin: null });
		const saved = config({ defaultSkillCount: 5, newSkillDefaultPin: "auto" });
		const countDef = SETTING_DEFINITIONS.find(
			(definition) => definition.key === "defaultSkillCount",
		)!;
		const pinDef = SETTING_DEFINITIONS.find(
			(definition) => definition.key === "newSkillDefaultPin",
		)!;

		expect(formatSettingQuery("defaultSkillCount", active, active)).toBe(
			`defaultSkillCount = 8\n${countDef.description}`,
		);
		expect(formatSettingQuery("defaultSkillCount", saved, active)).toBe(
			`defaultSkillCount = 5 (active 8, reload pending.)\n${countDef.description}`,
		);
		expect(formatSettingQuery("newSkillDefaultPin", saved, active)).toBe(
			`newSkillDefaultPin = auto (active (unset), reload pending.)\n${pinDef.description}`,
		);
	});

	it("formats all 14 settings as lines with pending annotations", () => {
		const active = config({ defaultSkillCount: 8 });
		const saved = config({ defaultSkillCount: 5, modelDir: null });
		const lines = formatAllSettings(saved, active).split("\n");
		expect(lines).toHaveLength(14);
		expect(lines[0]).toBe("enabled = true");
		expect(lines[2]).toBe("defaultSkillCount = 5 (active 8, reload pending.)");
		expect(lines[13]).toBe("modelDir = (default)");
		expect(formatAllSettings(DEFAULT_CONFIG, DEFAULT_CONFIG).split("\n")[5]).toBe(
			"newSkillDefaultPin = (unset)",
		);
	});
});

describe("applyConfigUpdates", () => {
	it("merges a patch without mutating the original snapshot", () => {
		const saved = config();
		const updates: ConfigPatch = { defaultSkillCount: 4, quota: undefined } as ConfigPatch;
		const next = applyConfigUpdates(saved, updates);
		expect(next.defaultSkillCount).toBe(4);
		expect(saved.defaultSkillCount).toBe(DEFAULT_CONFIG.defaultSkillCount);
	});
});