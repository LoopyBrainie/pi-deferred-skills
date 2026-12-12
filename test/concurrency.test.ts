import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { emptyStore, writeStore } from "../src/store.ts";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(projectRoot, "test", "fixtures", "concurrent-flush.ts");

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("timed out waiting for the children");
		await sleep(10);
	}
}

describe("concurrent sessions", () => {
	it("adds up the usage recorded by several processes at the same time", async () => {
		const directory = mkdtempSync(join(tmpdir(), "pi-skills-defer-concurrent-"));
		const dataPath = join(directory, "data.json");
		const barrierPath = join(directory, "go");

		const store = emptyStore();
		store.usage.alpha = { useCount: 5, lastUsedAtMs: 0, firstSeenAtMs: 0 };
		writeStore(dataPath, store);

		const children = [0, 1, 2, 3].map(() =>
			spawn("bun", [fixture, dataPath, "alpha", barrierPath], {
				cwd: projectRoot,
				stdio: "ignore",
			}),
		);

		await waitFor(
			() => readdirSync(directory).filter((name) => name.startsWith("go.ready.")).length === 4,
			30_000,
		);

		// Release every child at once.
		writeFileSync(barrierPath, "go");

		await Promise.all(
			children.map(
				(child) =>
					new Promise<void>((resolve, reject) => {
						child.on("error", reject);
						child.on("exit", (code) =>
							code === 0 ? resolve() : reject(new Error(`child exited with ${code}`)),
						);
					}),
			),
		);

		const merged = JSON.parse(readFileSync(dataPath, "utf-8")) as {
			usage: Record<string, { useCount: number }>;
		};
		expect(merged.usage.alpha?.useCount).toBe(9);
		expect(existsSync(`${dataPath}.lock`)).toBe(false);
	}, 60_000);
});
