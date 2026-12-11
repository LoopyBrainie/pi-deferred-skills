import type { SkillInfo } from "./types.ts";

/**
 * Work out which skills a tool call touched.
 *
 * Only `read` counts: pi loads a skill by reading its `SKILL.md`, and a file
 * bundled next to it counts as the same skill.
 */
export function detectSkillUsage(skills: SkillInfo[], toolName: string, args: unknown): string[] {
	if (toolName !== "read") return [];
	if (typeof args !== "object" || args === null) return [];
	const path = (args as Record<string, unknown>).path;
	if (typeof path !== "string" || path.length === 0) return [];

	const matches: string[] = [];
	for (const skill of skills) {
		if (path === skill.filePath) {
			matches.push(skill.name);
			continue;
		}
		if (skill.baseDir && path.startsWith(`${skill.baseDir}/`)) {
			matches.push(skill.name);
		}
	}
	return matches;
}
