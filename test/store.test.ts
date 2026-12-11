import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	decayedScore,
	emptyStore,
	protectionBoost,
	readStore,
	recordUse,
	scoreOf,
	writeStore,
} from "../src/store.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-skills-defer-"));
}

describe("readStore", () => {
	it("returns an empty store when the file does not exist", () => {
		const dir = tempDir();
		expect(readStore(join(dir, "missing.json"))).toEqual(emptyStore());
	});

	it("returns an empty store when the file is corrupt", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(path, "{ this is not json");
		expect(readStore(path)).toEqual(emptyStore());
	});

	it("returns an empty store when the version is unknown", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(path, JSON.stringify({ version: 99, usage: {}, pins: {} }));
		expect(readStore(path)).toEqual(emptyStore());
	});

	it("reads a well formed store", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				usage: { alpha: { useCount: 2, lastUsedAtMs: 10, firstSeenAtMs: 5 } },
				pins: { beta: "deferred" },
			}),
		);
		const store = readStore(path);
		expect(store.usage.alpha?.useCount).toBe(2);
		expect(store.pins.beta).toBe("deferred");
	});

	it("drops malformed usage entries instead of failing", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(
			path,
			JSON.stringify({ version: 1, usage: { alpha: { useCount: "x" } }, pins: { beta: "nope" } }),
		);
		const store = readStore(path);
		expect(store.usage.alpha).toBeUndefined();
		expect(store.pins.beta).toBeUndefined();
	});
});

describe("writeStore", () => {
	it("writes the store and leaves no temporary file behind", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		const store = emptyStore();
		store.usage.alpha = { useCount: 1, lastUsedAtMs: 2, firstSeenAtMs: 1 };
		writeStore(path, store);

		expect(JSON.parse(readFileSync(path, "utf-8")).usage.alpha.useCount).toBe(1);
		expect(readdirSync(dir)).toEqual(["data.json"]);
	});

	it("overwrites an existing store", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeStore(path, emptyStore());
		const next = emptyStore();
		next.pins.gamma = "default";
		writeStore(path, next);
		expect(readStore(path).pins.gamma).toBe("default");
	});
});

describe("recordUse", () => {
	it("increments the counter and stamps both timestamps", () => {
		const store = emptyStore();
		const updated = recordUse(store, "alpha", 1_000);
		expect(updated.usage.alpha).toEqual({ useCount: 1, lastUsedAtMs: 1_000, firstSeenAtMs: 1_000 });
	});

	it("keeps the original firstSeenAtMs", () => {
		const store = emptyStore();
		store.usage.alpha = { useCount: 1, lastUsedAtMs: 10, firstSeenAtMs: 5 };
		const updated = recordUse(store, "alpha", 1_000);
		expect(updated.usage.alpha).toEqual({ useCount: 2, lastUsedAtMs: 1_000, firstSeenAtMs: 5 });
	});

	it("does not mutate the input store", () => {
		const store = emptyStore();
		recordUse(store, "alpha", 1_000);
		expect(store.usage.alpha).toBeUndefined();
	});
});

describe("decayedScore", () => {
	const day = 24 * 60 * 60 * 1_000;

	it("is zero for an unknown skill", () => {
		expect(decayedScore(undefined, 0, 30)).toBe(0);
	});

	it("is the raw count for a skill used right now", () => {
		const entry = { useCount: 3, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(decayedScore(entry, 0, 30)).toBe(3);
	});

	it("halves after one half-life", () => {
		const entry = { useCount: 3, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(decayedScore(entry, 30 * day, 30)).toBeCloseTo(1.5, 10);
	});

	it("halves again after two half-lives", () => {
		const entry = { useCount: 3, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(decayedScore(entry, 60 * day, 30)).toBeCloseTo(0.75, 10);
	});
});

describe("protectionBoost", () => {
	const day = 24 * 60 * 60 * 1_000;

	it("protects a never used skill inside the window", () => {
		const entry = { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(protectionBoost(entry, 3 * day, 7)).toBeGreaterThan(0);
	});

	it("withholds protection after the window", () => {
		const entry = { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(protectionBoost(entry, 8 * day, 7)).toBe(0);
	});

	it("does not protect a skill that was already used", () => {
		const entry = { useCount: 1, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(protectionBoost(entry, 1 * day, 7)).toBe(0);
	});
});

describe("scoreOf", () => {
	const day = 24 * 60 * 60 * 1_000;

	it("takes the stronger of usage decay and protection", () => {
		const entry = { useCount: 4, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(scoreOf(entry, 0, DEFAULT_CONFIG)).toBe(4);
	});

	it("gives a fresh skill a positive score even without usage", () => {
		const entry = { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		expect(scoreOf(entry, day, DEFAULT_CONFIG)).toBeGreaterThan(0);
	});
});
