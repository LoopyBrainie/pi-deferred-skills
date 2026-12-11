import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Config, StoreData, UsageEntry } from "./types.ts";

const DAY_MS = 86_400_000;

let tempCounter = 0;

export function emptyStore(): StoreData {
	return { version: 1, usage: {}, pins: {} };
}

function normalizeUsageEntry(value: unknown): UsageEntry | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	const { useCount, lastUsedAtMs, firstSeenAtMs } = record;
	if (typeof useCount !== "number" || !Number.isFinite(useCount)) return undefined;
	if (typeof lastUsedAtMs !== "number" || !Number.isFinite(lastUsedAtMs)) return undefined;
	if (typeof firstSeenAtMs !== "number" || !Number.isFinite(firstSeenAtMs)) return undefined;
	return { useCount, lastUsedAtMs, firstSeenAtMs };
}

/**
 * Read the persisted store.
 *
 * A missing, unreadable, corrupt, or foreign-versioned file yields an empty
 * store instead of an error: the extension must never break a session because
 * its own bookkeeping is damaged.
 */
export function readStore(path: string): StoreData {
	let raw: string;
	try {
		raw = readFileSync(path, "utf-8");
	} catch {
		return emptyStore();
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return emptyStore();
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return emptyStore();
	const record = parsed as Record<string, unknown>;
	if (record.version !== 1) return emptyStore();

	const store = emptyStore();

	const usage = record.usage;
	if (typeof usage === "object" && usage !== null) {
		for (const [name, value] of Object.entries(usage as Record<string, unknown>)) {
			const entry = normalizeUsageEntry(value);
			if (entry) store.usage[name] = entry;
		}
	}

	const pins = record.pins;
	if (typeof pins === "object" && pins !== null) {
		for (const [name, value] of Object.entries(pins as Record<string, unknown>)) {
			if (value === "default" || value === "deferred") store.pins[name] = value;
		}
	}

	return store;
}

/** Write the store atomically: serialise to a sibling temp file, then rename over the target. */
export function writeStore(path: string, data: StoreData): void {
	const directory = dirname(path);
	mkdirSync(directory, { recursive: true });
	tempCounter += 1;
	const tempPath = `${path}.tmp-${process.pid}-${tempCounter}`;
	const payload = `${JSON.stringify(data, null, 2)}\n`;
	try {
		writeFileSync(tempPath, payload, "utf-8");
		renameSync(tempPath, path);
	} catch (error) {
		try {
			unlinkSync(tempPath);
		} catch {
			// the temp file may never have been created
		}
		throw error;
	}
}

/** Record one use of a skill. Returns a new store; the input is left untouched. */
export function recordUse(data: StoreData, name: string, nowMs: number): StoreData {
	const previous = data.usage[name];
	return {
		version: 1,
		usage: {
			...data.usage,
			[name]: {
				useCount: (previous?.useCount ?? 0) + 1,
				lastUsedAtMs: nowMs,
				firstSeenAtMs: previous?.firstSeenAtMs ?? nowMs,
			},
		},
		pins: { ...data.pins },
	};
}

/**
 * Record that a skill was seen, without counting a use.
 *
 * The protection window is anchored on the first sighting, so a skill that is
 * never loaded still ages out of the protected window.
 */
export function markSeen(data: StoreData, name: string, nowMs: number): StoreData {
	const previous = data.usage[name];
	if (previous) return data;
	return {
		version: 1,
		usage: {
			...data.usage,
			[name]: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: nowMs },
		},
		pins: { ...data.pins },
	};
}

/**
 * Merge two stores, preferring the newer value for every field.
 *
 * Used before writing: a second pi session may have written the file while
 * this session was running, and a plain overwrite would lose its counters.
 * Counters are merged conservatively (the larger count wins), so a concurrent
 * increment can be lost, but a whole session's history is never dropped.
 */
export function mergeStores(onDisk: StoreData, local: StoreData): StoreData {
	const usage = { ...onDisk.usage };
	for (const [name, entry] of Object.entries(local.usage)) {
		const existing = usage[name];
		if (!existing) {
			usage[name] = entry;
			continue;
		}
		usage[name] = {
			useCount: Math.max(existing.useCount, entry.useCount),
			lastUsedAtMs: Math.max(existing.lastUsedAtMs, entry.lastUsedAtMs),
			firstSeenAtMs: Math.min(existing.firstSeenAtMs, entry.firstSeenAtMs),
		};
	}
	return {
		version: 1,
		usage,
		pins: { ...onDisk.pins, ...local.pins },
	};
}

/** Usage score with a half-life decay: `useCount * 0.5^(daysSinceLastUse / halfLifeDays)`. */
export function decayedScore(
	entry: UsageEntry | undefined,
	nowMs: number,
	halfLifeDays: number,
): number {
	if (!entry || entry.useCount <= 0) return 0;
	const elapsedDays = Math.max(0, nowMs - entry.lastUsedAtMs) / DAY_MS;
	return entry.useCount * 0.5 ** (elapsedDays / halfLifeDays);
}

/** Bonus for a never-used skill that was first seen inside the protection window. */
export function protectionBoost(
	entry: UsageEntry | undefined,
	nowMs: number,
	protectionDays: number,
): number {
	if (!entry || entry.useCount > 0) return 0;
	const ageDays = Math.max(0, nowMs - entry.firstSeenAtMs) / DAY_MS;
	return ageDays < protectionDays ? 1 : 0;
}

/** The score used to rank skills for the default tier. */
export function scoreOf(entry: UsageEntry | undefined, nowMs: number, config: Config): number {
	return Math.max(
		decayedScore(entry, nowMs, config.halfLifeDays),
		protectionBoost(entry, nowMs, config.protectionDays),
	);
}
