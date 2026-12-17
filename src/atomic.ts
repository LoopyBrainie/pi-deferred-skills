import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

let tempCounter = 0;

/**
 * Write a file atomically: serialise to a sibling temp file, then rename over
 * the target. The parent directory is created if needed, and a failed write or
 * rename removes the temp file before rethrowing the original error.
 */
export function writeFileAtomic(path: string, payload: string): void {
	mkdirSync(dirname(path), { recursive: true });
	tempCounter += 1;
	const tempPath = `${path}.tmp-${process.pid}-${tempCounter}`;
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