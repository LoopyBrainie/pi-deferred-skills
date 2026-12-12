import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const created: string[] = [];

/**
 * Create a temporary directory that is removed when the test file finishes.
 *
 * Without this, every test run leaves a handful of directories behind in the
 * system temporary directory.
 */
export function createTempDir(prefix: string): string {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	created.push(directory);
	return directory;
}

afterAll(() => {
	for (const directory of created) rmSync(directory, { recursive: true, force: true });
});
