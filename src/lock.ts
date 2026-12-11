import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** How long to wait for the lock before giving up. */
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_POLL_MS = 25;

interface LockInfo {
	/** The process that holds the lock. */
	pid: number;
	/** A unique id, so a release never removes somebody else's lock. */
	token: string;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Is the process that took the lock still around? */
function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM means the process exists but belongs to another user.
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** The lock marker is plain text (`pid:token`), not a JSON store. */
function formatLockInfo(info: LockInfo): string {
	return `${info.pid}:${info.token}`;
}

function readLockInfo(lockPath: string): LockInfo | undefined {
	try {
		const raw = readFileSync(lockPath, "utf-8").trim();
		const separator = raw.indexOf(":");
		if (separator === -1) return undefined;
		const pid = Number(raw.slice(0, separator));
		const token = raw.slice(separator + 1);
		if (!Number.isInteger(pid) || token.length === 0) return undefined;
		return { pid, token };
	} catch {
		return undefined;
	}
}

export interface LockOptions {
	/** How long to wait for the lock before giving up. */
	timeoutMs?: number;
}

/**
 * Run `fn` while holding an exclusive lock on `lockPath`.
 *
 * The lock is an exclusively created file: `open(..., "wx")` either creates the
 * file or fails with `EEXIST`, and that check is atomic on POSIX and Windows.
 * The whole read-modify-write has to happen inside the lock, so the lock is
 * acquired *before* anything is read.
 *
 * The lock file records the owning process and a unique token. A lock whose
 * owner no longer exists may be removed, but only after re-reading it and
 * confirming it is still the very same lock; a lock is only released when it
 * is still ours. A slow holder is never mistaken for a dead one.
 */
export async function withFileLock<T>(
	lockPath: string,
	fn: () => T | Promise<T>,
	options: LockOptions = {},
): Promise<T> {
	mkdirSync(dirname(lockPath), { recursive: true });
	const mine: LockInfo = { pid: process.pid, token: randomBytes(8).toString("hex") };
	const deadline = Date.now() + (options.timeoutMs ?? LOCK_TIMEOUT_MS);

	for (;;) {
		try {
			const handle = openSync(lockPath, "wx");
			try {
				writeFileSync(handle, formatLockInfo(mine));
			} finally {
				closeSync(handle);
			}
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

			const observed = readLockInfo(lockPath);
			if (observed && !processIsAlive(observed.pid)) {
				// The owner died. Remove the lock only if it is still the same
				// lock we observed, so a delayed cleaner cannot delete a lock
				// that a successor has already taken.
				const current = readLockInfo(lockPath);
				if (current && current.token === observed.token) {
					try {
						unlinkSync(lockPath);
					} catch {
						// somebody else got there first
					}
					continue;
				}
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
		const current = readLockInfo(lockPath);
		if (current && current.token === mine.token) {
			try {
				unlinkSync(lockPath);
			} catch {
				// already released
			}
		}
	}
}
