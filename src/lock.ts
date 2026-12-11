import { closeSync, mkdirSync, openSync, statSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

/** A lock older than this is assumed to belong to a crashed process. */
const LOCK_STALE_MS = 10_000;
/** How long to wait for the lock before giving up. */
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_POLL_MS = 25;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run `fn` while holding an exclusive lock on `lockPath`.
 *
 * The lock is an exclusively created file: `open(..., "wx")` either creates
 * the file or fails with `EEXIST`, and that check is atomic on POSIX and
 * Windows. The whole read-modify-write has to happen inside the lock, so the
 * lock is acquired *before* anything is read.
 */
export async function withFileLock<T>(lockPath: string, fn: () => T | Promise<T>): Promise<T> {
	mkdirSync(dirname(lockPath), { recursive: true });
	const deadline = Date.now() + LOCK_TIMEOUT_MS;

	for (;;) {
		try {
			const handle = openSync(lockPath, "wx");
			closeSync(handle);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				const age = Date.now() - statSync(lockPath).mtimeMs;
				if (age > LOCK_STALE_MS) {
					// The holder died without releasing the lock.
					unlinkSync(lockPath);
					continue;
				}
			} catch {
				// The lock disappeared between the failed open and the stat.
			}
			if (Date.now() > deadline) {
				throw new Error(`timed out waiting for the lock at ${lockPath}`);
			}
			await sleep(LOCK_POLL_MS);
		}
	}

	try {
		return await fn();
	} finally {
		try {
			unlinkSync(lockPath);
		} catch {
			// already released
		}
	}
}
