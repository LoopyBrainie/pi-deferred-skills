import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	applyDelta,
	decayedScore,
	emptyDelta,
	emptyStore,
	markSeen,
	mergeDeltas,
	protectionBoost,
	readStore,
	recordUse,
	scoreOf,
	setPin,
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
				pins: { beta: { tier: "deferred", updatedAtMs: 7 } },
			}),
		);
		const store = readStore(path);
		expect(store.usage.alpha?.useCount).toBe(2);
		expect(store.pins.beta?.tier).toBe("deferred");
		expect(store.pins.beta?.updatedAtMs).toBe(7);
	});

	it("keeps a pin tombstone", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				usage: {},
				pins: { beta: { tier: null, updatedAtMs: 9 } },
			}),
		);
		const store = readStore(path);
		expect(store.pins.beta?.tier).toBeNull();
	});

	it("migrates the legacy string pin format", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(
			path,
			JSON.stringify({ version: 1, usage: {}, pins: { beta: "deferred" } }),
		);
		const store = readStore(path);
		expect(store.pins.beta?.tier).toBe("deferred");
		expect(store.pins.beta?.updatedAtMs).toBe(0);
	});

	it("drops malformed usage entries instead of failing", () => {
		const dir = tempDir();
		const path = join(dir, "data.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				usage: { alpha: { useCount: "x" } },
				pins: { beta: { tier: "nope", updatedAtMs: 1 } },
			}),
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
		next.pins.gamma = { tier: "default", updatedAtMs: 0 };
		writeStore(path, next);
		expect(readStore(path).pins.gamma?.tier).toBe("default");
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

describe("markSeen", () => {
	it("records a first sighting without counting a use", () => {
		const updated = markSeen(emptyStore(), "alpha", 1_000);
		expect(updated.usage.alpha).toEqual({ useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 1_000 });
	});

	it("keeps an existing record untouched", () => {
		const store = emptyStore();
		store.usage.alpha = { useCount: 3, lastUsedAtMs: 10, firstSeenAtMs: 5 };
		expect(markSeen(store, "alpha", 1_000)).toBe(store);
	});
});

describe("applyDelta", () => {
	it("adds concurrent increments instead of overwriting them", () => {
		// two sessions both read useCount = 5
		const onDisk = emptyStore();
		onDisk.usage.alpha = { useCount: 5, lastUsedAtMs: 100, firstSeenAtMs: 1 };

		// session A records one use and flushes
		const deltaA = emptyDelta();
		deltaA.usage.set("alpha", { useCount: 1, lastUsedAtMs: 200, firstSeenAtMs: 1 });
		const afterA = applyDelta(onDisk, deltaA);
		expect(afterA.usage.alpha?.useCount).toBe(6);

		// session B records one use and flushes against the file A just wrote
		const deltaB = emptyDelta();
		deltaB.usage.set("alpha", { useCount: 1, lastUsedAtMs: 300, firstSeenAtMs: 1 });
		const afterB = applyDelta(afterA, deltaB);
		expect(afterB.usage.alpha?.useCount).toBe(7);
	});

	it("keeps the newest timestamp and the earliest first sighting", () => {
		const onDisk = emptyStore();
		onDisk.usage.alpha = { useCount: 2, lastUsedAtMs: 900, firstSeenAtMs: 50 };

		const delta = emptyDelta();
		delta.usage.set("alpha", { useCount: 1, lastUsedAtMs: 100, firstSeenAtMs: 10 });
		const merged = applyDelta(onDisk, delta);

		expect(merged.usage.alpha?.useCount).toBe(3);
		expect(merged.usage.alpha?.lastUsedAtMs).toBe(900);
		expect(merged.usage.alpha?.firstSeenAtMs).toBe(10);
	});

	it("resolves pins by timestamp", () => {
		const onDisk = emptyStore();
		onDisk.pins.alpha = { tier: "default", updatedAtMs: 100 };

		const newer = emptyDelta();
		newer.pins.set("alpha", { tier: "deferred", updatedAtMs: 200 });
		expect(applyDelta(onDisk, newer).pins.alpha?.tier).toBe("deferred");

		const older = emptyDelta();
		older.pins.set("alpha", { tier: "default", updatedAtMs: 50 });
		expect(applyDelta(onDisk, older).pins.alpha?.tier).toBe("default");
	});

	it("does not resurrect a pin that a newer session removed", () => {
		const onDisk = emptyStore();
		onDisk.pins.alpha = { tier: null, updatedAtMs: 200 };

		const stale = emptyDelta();
		stale.pins.set("alpha", { tier: "default", updatedAtMs: 100 });
		const merged = applyDelta(onDisk, stale);

		expect(merged.pins.alpha?.tier).toBeNull();
	});

	it("writes a tombstone when a pin is cleared", () => {
		const store = setPin(emptyStore(), "alpha", "default", 100);
		expect(store.pins.alpha?.tier).toBe("default");

		const cleared = setPin(store, "alpha", null, 200);
		expect(cleared.pins.alpha?.tier).toBeNull();
		expect(cleared.pins.alpha?.updatedAtMs).toBe(200);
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

describe("mergeDeltas", () => {
	it("lets the later delta win a same-millisecond pin conflict", () => {
		const older = emptyDelta();
		older.pins.set("alpha", { tier: "default", updatedAtMs: 1_000 });
		const newer = emptyDelta();
		newer.pins.set("alpha", { tier: null, updatedAtMs: 1_000 });

		expect(mergeDeltas(older, newer).pins.get("alpha")?.tier).toBeNull();
		expect(mergeDeltas(newer, older).pins.get("alpha")?.tier).toBe("default");
	});

	it("adds usage increments and keeps the newest timestamp", () => {
		const first = emptyDelta();
		first.usage.set("alpha", { useCount: 1, lastUsedAtMs: 100, firstSeenAtMs: 50 });
		const second = emptyDelta();
		second.usage.set("alpha", { useCount: 2, lastUsedAtMs: 200, firstSeenAtMs: 10 });

		expect(mergeDeltas(first, second).usage.get("alpha")).toEqual({
			useCount: 3,
			lastUsedAtMs: 200,
			firstSeenAtMs: 10,
		});
	});
});
