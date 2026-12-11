import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

/**
 * Read the `triggers` and `aliases` frontmatter fields of a skill file.
 *
 * pi parses frontmatter but keeps only `name`, `description`, `filePath`,
 * `baseDir`, `sourceInfo` and `disableModelInvocation` on the `Skill` object,
 * so the extra fields have to be read from the file again.
 *
 * Malformed frontmatter yields an empty list instead of an error.
 */
export function extractTriggers(content: string): string[] {
	let frontmatter: Record<string, unknown>;
	try {
		frontmatter = parseFrontmatter(content).frontmatter as Record<string, unknown>;
	} catch {
		return [];
	}
	if (typeof frontmatter !== "object" || frontmatter === null) return [];

	const collected: string[] = [];
	for (const key of ["triggers", "aliases"]) {
		const value = frontmatter[key];
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (trimmed) collected.push(trimmed);
			continue;
		}
		if (!Array.isArray(value)) continue;
		for (const item of value) {
			if (typeof item !== "string") continue;
			const trimmed = item.trim();
			if (trimmed) collected.push(trimmed);
		}
	}
	return [...new Set(collected)];
}
