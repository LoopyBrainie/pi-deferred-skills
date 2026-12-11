import { existsSync, writeFileSync } from "node:fs";
import { withFileLock } from "../../src/lock.ts";
import { applyDelta, emptyDelta, readStore, writeStore } from "../../src/store.ts";

/**
 * A child process that records one use of a skill in the shared store.
 *
 * Every process announces that it is ready, then waits for the barrier file.
 * The test releases them all at once, so they try to write at the same moment.
 * The read-modify-write happens inside the lock, so the increments must add up.
 */
const [dataPath, name, barrierPath] = process.argv.slice(2);
if (!dataPath || !name || !barrierPath) {
	throw new Error("usage: concurrent-flush <dataPath> <skillName> <barrierPath>");
}

writeFileSync(`${barrierPath}.ready.${process.pid}`, "ready");

while (!existsSync(barrierPath)) {
	await new Promise((resolve) => setTimeout(resolve, 5));
}

const delta = emptyDelta();
delta.usage.set(name, { useCount: 1, lastUsedAtMs: Date.now(), firstSeenAtMs: 0 });

await withFileLock(`${dataPath}.lock`, () => {
	const fresh = readStore(dataPath);
	const merged = applyDelta(fresh, delta);
	writeStore(dataPath, merged);
});
