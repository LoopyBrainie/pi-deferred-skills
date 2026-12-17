import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SkillInfo } from "./types.ts";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** Canonicalise a path for comparison, falling back to the input on failure. */
function canonicalize(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/**
 * Resolve a read path the way pi does, with the minimal semantics needed here:
 * normalize unicode spaces, strip a leading `@`, expand `~`, and resolve
 * relative paths against the supplied cwd.
 */
function resolveReadPath(filePath: string, cwd: string): string {
	let normalized = filePath.replace(UNICODE_SPACES, " ");
	if (normalized.startsWith("@")) normalized = normalized.slice(1);

	const home = homedir();
	if (normalized === "~") normalized = home;
	else if (normalized.startsWith("~/") || normalized.startsWith("~\\")) {
		normalized = join(home, normalized.slice(2));
	}

	return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}

/** True when `child` is strictly inside `parent`. */
function isWithin(parent: string, child: string): boolean {
	const relativePath = relative(parent, child);
	return (
		relativePath !== "" &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${sep}`) &&
		!isAbsolute(relativePath)
	);
}

/**
 * Work out which skills a tool call touched.
 *
 * Only `read` counts: pi loads a skill by reading its `SKILL.md`, and a file
 * bundled next to it counts as the same skill. Paths are resolved against the
 * caller's cwd and canonicalised with `realpathSync` so relative paths and
 * symlinks are attributed correctly.
 */
export function detectSkillUsage(
	skills: SkillInfo[],
	toolName: string,
	args: unknown,
	cwd = process.cwd(),
): string[] {
	if (toolName !== "read") return [];
	if (typeof args !== "object" || args === null) return [];
	const path = (args as Record<string, unknown>).path;
	if (typeof path !== "string" || path.length === 0) return [];

	const resolved = canonicalize(resolveReadPath(path, cwd));
	const matches: string[] = [];
	for (const skill of skills) {
		const filePath = canonicalize(skill.filePath);
		if (resolved === filePath) {
			matches.push(skill.name);
			continue;
		}
		const baseDir = canonicalize(skill.baseDir);
		if (baseDir && isWithin(baseDir, resolved)) {
			matches.push(skill.name);
		}
	}
	return matches;
}