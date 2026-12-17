import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, resolveConfig } from "../src/config.ts";

describe("resolveConfig", () => {
	it("returns the defaults when the input is missing", () => {
		expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG);
		expect(resolveConfig(null)).toEqual(DEFAULT_CONFIG);
		expect(resolveConfig("not an object")).toEqual(DEFAULT_CONFIG);
	});

	it("keeps recognised values", () => {
		const config = resolveConfig({ enabled: false, renderMode: "takeover", defaultSkillCount: 3 });
		expect(config.enabled).toBe(false);
		expect(config.renderMode).toBe("takeover");
		expect(config.defaultSkillCount).toBe(3);
	});

	it("ignores unknown keys", () => {
		const config = resolveConfig({ enabled: true, somethingElse: 42 });
		expect(config).toEqual(DEFAULT_CONFIG);
		expect("somethingElse" in config).toBe(false);
	});

	it("falls back to the default for an invalid renderMode", () => {
		expect(resolveConfig({ renderMode: "bogus" }).renderMode).toBe(DEFAULT_CONFIG.renderMode);
	});

	it("falls back to the default for a non-numeric defaultSkillCount", () => {
		expect(resolveConfig({ defaultSkillCount: "many" }).defaultSkillCount).toBe(
			DEFAULT_CONFIG.defaultSkillCount,
		);
	});

	it("clamps defaultSkillCount to a non-negative integer", () => {
		expect(resolveConfig({ defaultSkillCount: -4 }).defaultSkillCount).toBe(0);
		expect(resolveConfig({ defaultSkillCount: 2.7 }).defaultSkillCount).toBe(2);
	});

	it("clamps thresholds into [0, 1]", () => {
		expect(resolveConfig({ triggerThreshold: -1 }).triggerThreshold).toBe(0);
		expect(resolveConfig({ triggerThreshold: 5 }).triggerThreshold).toBe(1);
	});

	it("rejects a non-positive maxSearchResults", () => {
		expect(resolveConfig({ maxSearchResults: 0 }).maxSearchResults).toBe(
			DEFAULT_CONFIG.maxSearchResults,
		);
		expect(resolveConfig({ maxSearchResults: 99 }).maxSearchResults).toBe(
			DEFAULT_CONFIG.maxSearchResultsHardLimit,
		);
	});

	it("rejects a non-positive halfLifeDays", () => {
		expect(resolveConfig({ halfLifeDays: 0 }).halfLifeDays).toBe(DEFAULT_CONFIG.halfLifeDays);
	});

	it("ignores a configuration file written by an unknown version", () => {
		expect(resolveConfig({ version: 2, enabled: false, defaultSkillCount: 1 })).toEqual(
			DEFAULT_CONFIG,
		);
	});
});
