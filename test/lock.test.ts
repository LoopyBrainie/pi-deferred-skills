import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { withFileLock } from "../src/lock.ts";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(projectRoot, "test", "fixtures", "lock-wait.ts");

function tempLockPath(): string {
	return join(mkdtempSync(join(tmpdir(), "pi-skills-defer-lock-")), "data.json.lock");
}

/** A process id that is not running. */
function deadPid(): number {
	// 2^22 is above the default pid_max on Linux, so it cannot exist.
	return 4_194_303;
}

describe("withFileLock", () => {
	it("runs the callback and removes the lock afterwards", async () => {
		const lockPath = tempLockPath();
		const result = await withFileLock(lockPath, () => "done");
		expect(result).toBe("done");
		expect(existsSync(lockPath)).toBe(false);
	});

	it("keeps the lock while the callback runs", async () => {
		const lockPath = tempLockPath();
		await withFileLock(lockPath, () => {
			expect(existsSync(lockPath)).toBe(true);
		});
	});

	it("does not let a second waiter in while the lock is held", async () => {
		const lockPath = tempLockPath();
		await withFileLock(lockPath, () => {
			const output = execFileSync("bun", [fixture, lockPath, "200"], {
				cwd: projectRoot,
				encoding: "utf-8",
			});
			expect(output.trim()).toBe("blocked");
		});
	});

	it("recovers a lock left behind by a process that no longer exists", async () => {
		const lockPath = tempLockPath();
		writeFileSync(lockPath, JSON.stringify({ pid: deadPid(), token: "stale" }));
		const result = await withFileLock(lockPath, () => "recovered");
		expect(result).toBe("recovered");
		expect(existsSync(lockPath)).toBe(false);
	});

	it("does not release a lock that somebody else took over", async () => {
		const lockPath = tempLockPath();
		await withFileLock(lockPath, () => {
			// A successor replaces the lock while we still hold it.
			writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "successor" }));
		});
		// Our release must not have removed the successor's lock.
		expect(existsSync(lockPath)).toBe(true);
		expect(JSON.parse(readFileSync(lockPath, "utf-8")).token).toBe("successor");
	});

	it("does not treat a slow but live holder as stale", async () => {
		const lockPath = tempLockPath();
		await withFileLock(lockPath, () => {
			// The holder is this very process, so it is alive: a second attempt
			// must wait instead of taking the lock over.
			const output = execFileSync("bun", [fixture, lockPath, "200"], {
				cwd: projectRoot,
				encoding: "utf-8",
			});
			expect(output.trim()).toBe("blocked");
		});
	});

	it("gives up after the timeout", async () => {
		const lockPath = tempLockPath();
		await withFileLock(lockPath, async () => {
			await expect(
				withFileLock(lockPath, () => "entered", { timeoutMs: 100 }),
			).rejects.toThrow(/timed out/);
		});
	});
});
