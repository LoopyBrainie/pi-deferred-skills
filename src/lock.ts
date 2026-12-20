import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** How long to wait for the lock before giving up. */
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_POLL_MS = 25;
/** How old an unparseable lock must be before it can be cleared. */
const CORRUPT_LOCK_GRACE_MS = 1_000;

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

function readLockRaw(lockPath: string): Buffer | undefined {
	try {
		return readFileSync(lockPath);
	} catch {
		return undefined;
	}
}

/** A pid of zero (or a negative pid) addresses a process group, not a holder. */
function parseLockInfo(raw: Buffer): LockInfo | undefined {
	const text = raw.toString("utf-8").trim();
	const separator = text.indexOf(":");
	if (separator === -1) return undefined;
	const pid = Number(text.slice(0, separator));
	const token = text.slice(separator + 1);
	if (!Number.isInteger(pid) || pid <= 0 || token.length === 0) return undefined;
	return { pid, token };
}

export interface LockOptions {
	/** How long to wait for the lock before giving up. */
	timeoutMs?: number;
}

/**
 * Run `fn` while holding an exclusive lock on `lockPath`.
 *
 * A unique temporary file in the same directory is written completely and then
 * published with `linkSync`: the lock file appears with its final contents, so
 * another process can never observe an empty lock mid-write. The whole
 * read-modify-write happens inside the lock, so the lock is acquired *before*
 * anything is read.
 *
 * The lock file records the owning process and a unique token. A lock whose
 * owner no longer exists may be removed, but only after re-reading it and
 * confirming it is still the very same lock; a lock is only released when it
 * is still ours. A slow holder is never mistaken for a dead one. An
 * unparseable lock is treated as a stale artifact only once it is older than
 * the grace period and its bytes are unchanged on re-read.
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
		const tempPath = `${lockPath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
		try {
			writeFileSync(tempPath, formatLockInfo(mine), { flag: "wx" });
			try {
				linkSync(tempPath, lockPath);
			} finally {
				try {
					unlinkSync(tempPath);
				} catch {
					// the temporary file may already be gone
				}
			}
			break;
		} catch (error) {
			try {
				unlinkSync(tempPath);
			} catch {
				// nothing to clean up
			}
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

			const observedRaw = readLockRaw(lockPath);
			const observed = observedRaw ? parseLockInfo(observedRaw) : undefined;
			if (observedRaw && observed && !processIsAlive(observed.pid)) {
				// The owner died. Remove the lock only if it is still the same
				// lock we observed, so a delayed cleaner cannot delete a lock
				// that a successor has already taken.
				const currentRaw = readLockRaw(lockPath);
				if (currentRaw && currentRaw.equals(observedRaw)) {
					try {
						unlinkSync(lockPath);
					} catch {
						// somebody else got there first
					}
					continue;
				}
			} else if (observedRaw && !observed) {
				let mtimeMs: number | undefined;
				try {
					mtimeMs = statSync(lockPath).mtimeMs;
				} catch {
					mtimeMs = undefined;
				}
				if (
					mtimeMs !== undefined &&
					Date.now() - mtimeMs >= CORRUPT_LOCK_GRACE_MS
				) {
					const currentRaw = readLockRaw(lockPath);
					if (currentRaw && currentRaw.equals(observedRaw)) {
						try {
							unlinkSync(lockPath);
						} catch {
							// somebody else got there first
						}
						continue;
					}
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
		const currentRaw = readLockRaw(lockPath);
		const current = currentRaw ? parseLockInfo(currentRaw) : undefined;
		if (current && current.token === mine.token) {
			try {
				unlinkSync(lockPath);
			} catch {
				// already released
			}
		}
	}
}