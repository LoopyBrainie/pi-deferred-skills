import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_CONFIG,
	isConfigRepairError,
	resolveConfig,
	writeNewSkillDefaultPin,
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

describe("writeNewSkillDefaultPin", () => {
	it("creates the file and parent directories when config.json is missing", () => {
		const dir = tempDir();
		const path = join(dir, "nested", "dir", "config.json");
		writeNewSkillDefaultPin(path, "auto");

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

		writeNewSkillDefaultPin(path, "deferred");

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

		writeNewSkillDefaultPin(path, "default");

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

		expect(() => writeNewSkillDefaultPin(path, "auto")).toThrow(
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
				writeNewSkillDefaultPin(path, "auto");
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
			writeNewSkillDefaultPin(path, "auto");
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
		expect(() => writeNewSkillDefaultPin(directoryPath, "auto")).toThrow(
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
				writeNewSkillDefaultPin(path, "auto");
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

	it("throws the internal error for an invalid value", () => {
		const dir = tempDir();
		const path = join(dir, "config.json");
		expect(() => writeNewSkillDefaultPin(path, "bogus" as never)).toThrow(
			"Internal error: Invalid newSkillDefaultPin value: bogus.",
		);
		expect(existsSync(path)).toBe(false);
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