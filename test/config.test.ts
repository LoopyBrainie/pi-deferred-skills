import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_CONFIG,
	isConfigRepairError,
	readConfigFile,
	resolveConfig,
	writeConfigFields,
} from "../src/config.ts";
import { writeFileAtomic } from "../src/atomic.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-skills-defer-config-"));
}

describe("resolveConfig", () => {
	it("returns the defaults when the input is missing", () => {
		expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG);
		expect(resolveConfig(null)).toEqual(DEFAULT_CONFIG);
		expect(resolveConfig("not an object")).toEqual(DEFAULT_CONFIG);
	});

	it("keeps recognised values", () => {
		const config = resolveConfig({
			enabled: false,
			renderMode: "takeover",
			defaultSkillCount: 3,
			newSkillDefaultPin: "deferred",
		});
		expect(config.enabled).toBe(false);
		expect(config.renderMode).toBe("takeover");
		expect(config.defaultSkillCount).toBe(3);
		expect(config.newSkillDefaultPin).toBe("deferred");
	});

	it("ignores unknown keys", () => {
		const config = resolveConfig({ enabled: true, somethingElse: 42 });
		expect(config).toEqual(DEFAULT_CONFIG);
		expect("somethingElse" in config).toBe(false);
	});

	it("falls back to the default for an invalid renderMode", () => {
		expect(resolveConfig({ renderMode: "bogus" }).renderMode).toBe(DEFAULT_CONFIG.renderMode);
	});

	it("falls back to null for a missing or invalid newSkillDefaultPin", () => {
		expect(DEFAULT_CONFIG.newSkillDefaultPin).toBeNull();
		expect(resolveConfig({}).newSkillDefaultPin).toBeNull();
		expect(resolveConfig({ newSkillDefaultPin: "bogus" }).newSkillDefaultPin).toBeNull();
		expect(resolveConfig({ newSkillDefaultPin: 3 }).newSkillDefaultPin).toBeNull();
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

	it("defaults updateFullSkillCount to 3 and normalizes invalid values", () => {
		expect(DEFAULT_CONFIG.updateFullSkillCount).toBe(3);
		expect(resolveConfig({}).updateFullSkillCount).toBe(3);
		expect(resolveConfig({ updateFullSkillCount: -4 }).updateFullSkillCount).toBe(0);
		expect(resolveConfig({ updateFullSkillCount: 2.7 }).updateFullSkillCount).toBe(2);
		expect(resolveConfig({ updateFullSkillCount: "3" }).updateFullSkillCount).toBe(3);
		expect(resolveConfig({ updateFullSkillCount: Number.NaN }).updateFullSkillCount).toBe(3);
		expect(resolveConfig({ updateFullSkillCount: Number.POSITIVE_INFINITY }).updateFullSkillCount).toBe(3);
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

	it("defaults semanticEnabled to true and reads explicit booleans", () => {
		expect(DEFAULT_CONFIG.semanticEnabled).toBe(true);
		expect(resolveConfig({}).semanticEnabled).toBe(true);
		expect(resolveConfig({ semanticEnabled: false }).semanticEnabled).toBe(false);
		expect(resolveConfig({ semanticEnabled: "false" }).semanticEnabled).toBe(true);
	});

	it("defaults modelDir to null and keeps a trimmed string", () => {
		expect(DEFAULT_CONFIG.modelDir).toBeNull();
		expect(resolveConfig({}).modelDir).toBeNull();
		expect(resolveConfig({ modelDir: "  /models/blink  " }).modelDir).toBe("/models/blink");
		expect(resolveConfig({ modelDir: "relative-dir" }).modelDir).toBe("relative-dir");
		expect(resolveConfig({ modelDir: "" }).modelDir).toBeNull();
		expect(resolveConfig({ modelDir: "   " }).modelDir).toBeNull();
		expect(resolveConfig({ modelDir: 42 }).modelDir).toBeNull();
	});

	it("defaults semanticThreshold to 0.6 and clamps finite values", () => {
		expect(DEFAULT_CONFIG.semanticThreshold).toBe(0.6);
		expect(resolveConfig({}).semanticThreshold).toBe(0.6);
		expect(resolveConfig({ semanticThreshold: 0.75 }).semanticThreshold).toBe(0.75);
		expect(resolveConfig({ semanticThreshold: -1 }).semanticThreshold).toBe(0);
		expect(resolveConfig({ semanticThreshold: 5 }).semanticThreshold).toBe(1);
		expect(resolveConfig({ semanticThreshold: Number.NaN }).semanticThreshold).toBe(0.6);
		expect(resolveConfig({ semanticThreshold: Number.POSITIVE_INFINITY }).semanticThreshold).toBe(0.6);
		expect(resolveConfig({ semanticThreshold: "0.7" }).semanticThreshold).toBe(0.6);
	});

	it("ignores a configuration file written by an unknown version", () => {
		expect(
			resolveConfig({
				version: 2,
				enabled: false,
				defaultSkillCount: 1,
				newSkillDefaultPin: "auto",
			}),
		).toEqual(DEFAULT_CONFIG);
	});
});

describe("writeConfigFields", () => {
	it("creates the file and parent directories when config.json is missing", () => {
		const dir = tempDir();
		const path = join(dir, "nested", "dir", "config.json");
		writeConfigFields(path, "newSkillDefaultPin", "auto");

		const raw = readFileSync(path, "utf-8");
		expect(raw).toBe(`${JSON.stringify({ version: 1, newSkillDefaultPin: "auto" }, null, 2)}\n`);
		expect(readdirSync(join(dir, "nested", "dir"))).toEqual(["config.json"]);
	});

	it("preserves existing and unknown fields and a missing version", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		writeFileSync(
			path,
			JSON.stringify({
				enabled: false,
				defaultSkillCount: 3,
				somethingElse: { nested: true },
				newSkillDefaultPin: "auto",
			}),
		);

		writeConfigFields(path, "newSkillDefaultPin", "deferred");

		const written = JSON.parse(readFileSync(path, "utf-8"));
		expect(written).toEqual({
			enabled: false,
			defaultSkillCount: 3,
			somethingElse: { nested: true },
			newSkillDefaultPin: "deferred",
		});
		expect("version" in written).toBe(false);
		expect(readFileSync(path, "utf-8").endsWith("\n")).toBe(true);
	});

	it("preserves version 1 when it is present", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				enabled: true,
				semanticEnabled: false,
				modelDir: "/models/blink",
				semanticThreshold: 0.72,
				somethingElse: { nested: true },
			}),
		);

		writeConfigFields(path, "newSkillDefaultPin", "default");

		expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({
			version: 1,
			enabled: true,
			semanticEnabled: false,
			modelDir: "/models/blink",
			semanticThreshold: 0.72,
			somethingElse: { nested: true },
			newSkillDefaultPin: "default",
		});
	});

	it("refuses to overwrite corrupt JSON", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		const corrupt = "{ not json";
		writeFileSync(path, corrupt);

		expect(() => writeConfigFields(path, "newSkillDefaultPin", "auto")).toThrow(
			/^config\.json is not valid JSON: /,
		);
		expect(readFileSync(path, "utf-8")).toBe(corrupt);
		expect(readdirSync(dir)).toEqual(["config.json"]);
	});

	it("refuses a JSON payload that is not an object", () => {
		for (const payload of ["[]", "null", '"text"', "42"]) {
			const dir = tempDir();
			const path = join(dir, "config.json");
			writeFileSync(path, payload);

			let error: unknown;
			try {
				writeConfigFields(path, "newSkillDefaultPin", "auto");
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toBe("config.json must contain a JSON object.");
			expect(isConfigRepairError(error)).toBe(true);
			expect(readFileSync(path, "utf-8")).toBe(payload);
		}
	});

	it("refuses a foreign config version and leaves the file untouched", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		const payload = JSON.stringify({ version: 2, enabled: true });
		writeFileSync(path, payload);

		let error: unknown;
		try {
			writeConfigFields(path, "newSkillDefaultPin", "auto");
		} catch (caught) {
			error = caught;
		}
		expect((error as Error).message).toBe("Unsupported config.json version: 2. Expected version 1.");
		expect(isConfigRepairError(error)).toBe(true);
		expect(readFileSync(path, "utf-8")).toBe(payload);
	});

	it("reports a read error other than ENOENT", () => {
		// Reading a directory as a file fails with EISDIR.
		const directoryPath = tempDir();
		expect(() => writeConfigFields(directoryPath, "newSkillDefaultPin", "auto")).toThrow(
			/^Could not read config\.json: /,
		);
	});

	it("wraps write errors and leaves no temporary file behind", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		writeFileSync(path, JSON.stringify({ version: 1, enabled: true }));

		chmodSync(dir, 0o500);
		try {
			let error: unknown;
			try {
				writeConfigFields(path, "newSkillDefaultPin", "auto");
			} catch (caught) {
				error = caught;
			}
			expect((error as Error).message).toMatch(/^Could not write config\.json: /);
			expect(isConfigRepairError(error)).toBe(false);
			expect(readFileSync(path, "utf-8")).toBe(JSON.stringify({ version: 1, enabled: true }));
		} finally {
			chmodSync(dir, 0o700);
		}
		expect(readdirSync(dir)).toEqual(["config.json"]);
	});

	it("throws internal errors for invalid keys and values", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		expect(() => writeConfigFields(path, "newSkillDefaultPin", "bogus" as never)).toThrow(
			"Internal error: Invalid newSkillDefaultPin value: bogus.",
		);
		expect(() => writeConfigFields(path, "version" as never, 1 as never)).toThrow(
			"Internal error: Unknown setting: version.",
		);
		expect(() => writeConfigFields(path, "bogus" as never, 1 as never)).toThrow(
			"Internal error: Unknown setting: bogus.",
		);
		expect(() => writeConfigFields(path, "defaultSkillCount", undefined as never)).toThrow(
			"Internal error: Invalid defaultSkillCount value: undefined.",
		);
		expect(() => writeConfigFields(path, "defaultSkillCount", -1)).toThrow(
			"Internal error: Invalid defaultSkillCount value: -1.",
		);
		expect(() => writeConfigFields(path, "newSkillDefaultPin", null)).toThrow(
			"Internal error: Invalid newSkillDefaultPin value: null.",
		);
		expect(existsSync(path)).toBe(false);
	});

	it("plans against the latest disk state and clamps the coupled search limit", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		writeFileSync(
			path,
			JSON.stringify({ version: 1, maxSearchResults: 6, maxSearchResultsHardLimit: 8 }),
		);

		const result = writeConfigFields(path, "maxSearchResultsHardLimit", 4);

		expect(result.changedKeys).toEqual(["maxSearchResultsHardLimit", "maxSearchResults"]);
		expect(result.updates).toEqual({ maxSearchResultsHardLimit: 4, maxSearchResults: 4 });
		expect(result.config.maxSearchResultsHardLimit).toBe(4);
		expect(result.config.maxSearchResults).toBe(4);
		expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({
			version: 1,
			maxSearchResults: 4,
			maxSearchResultsHardLimit: 4,
		});

		expect(() => writeConfigFields(path, "maxSearchResults", 5)).toThrow(
			'Invalid value "5" for maxSearchResults. Must be <= maxSearchResultsHardLimit (4).',
		);
		expect(JSON.parse(readFileSync(path, "utf-8")).maxSearchResults).toBe(4);
	});

	it("re-plans against disk state instead of trusting a stale caller snapshot", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		writeFileSync(path, JSON.stringify({ version: 1, defaultSkillCount: 3 }));

		const result = writeConfigFields(path, "defaultSkillCount", 5);

		expect(result.config.defaultSkillCount).toBe(5);
		expect(result.updates).toEqual({ defaultSkillCount: 5 });
		expect(JSON.parse(readFileSync(path, "utf-8")).defaultSkillCount).toBe(5);
	});
});

describe("readConfigFile", () => {
	it("returns defaults with status missing when the file does not exist", () => {
		const dir = tempDir();
		const view = readConfigFile(join(dir, "config.json"));
		expect(view).toEqual({ status: "missing", config: DEFAULT_CONFIG });
	});

	it("returns a resolved config and warnings for unknown or normalized fields", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				defaultSkillCount: 2.7,
				newSkillDefaultPin: "bogus",
				somethingElse: true,
			}),
		);

		const view = readConfigFile(path);
		expect(view.status).toBe("ok");
		if (view.status === "error") throw new Error("unexpected error view");
		expect(view.config.defaultSkillCount).toBe(2);
		expect(view.config.newSkillDefaultPin).toBeNull();
		expect(view.warnings?.length).toBe(2);
		expect(view.warnings?.join(" ")).toContain("somethingElse");
		expect(view.warnings?.join(" ")).toContain("defaultSkillCount");
		expect(view.warnings?.join(" ")).toContain("newSkillDefaultPin");
	});

	it("returns repair errors for corrupt JSON, non-objects and foreign versions", () => {
		for (const payload of ["{ not json", "[]", JSON.stringify({ version: 2 })]) {
			const dir = tempDir();
			const path = join(dir, "config.json");
			writeFileSync(path, payload);

			const view = readConfigFile(path);
			expect(view.status).toBe("error");
			if (view.status !== "error") throw new Error("expected error view");
			expect(view.repair).toBe(true);
			expect("config" in view).toBe(false);
		}
	});

	it("returns a non-repair error for permission or IO failures", () => {
		const directoryPath = tempDir();
		const view = readConfigFile(directoryPath);
		expect(view.status).toBe("error");
		if (view.status !== "error") throw new Error("expected error view");
		expect(view.repair).toBe(false);
		expect(view.error).toMatch(/^Could not read config\.json: /);
	});
});

describe("writeFileAtomic", () => {
	it("creates parent directories and leaves no temp file", () => {
		const dir = tempDir();
		const path = join(dir, "nested", "file.txt");
		writeFileAtomic(path, "payload\n");
		expect(readFileSync(path, "utf-8")).toBe("payload\n");
		expect(readdirSync(join(dir, "nested"))).toEqual(["file.txt"]);
	});
});