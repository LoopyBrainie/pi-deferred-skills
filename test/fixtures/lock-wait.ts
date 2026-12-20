import { withFileLock } from "../../src/lock.ts";

/**
 * A child process that tries to take the lock and reports whether it got in.
 *
 * Prints `entered` when the lock was acquired and `blocked` when the wait timed
 * out, so the parent can tell a held lock from a free one.
 */
const [lockPath, timeoutMs] = process.argv.slice(2);
if (!lockPath || !timeoutMs) {
	throw new Error("usage: lock-wait <lockPath> <timeoutMs>");
}

try {
	await withFileLock(
		lockPath,
		() => "entered",
		{ timeoutMs: Number(timeoutMs) },
	);
	console.log("entered");
} catch {
	console.log("blocked");
}
