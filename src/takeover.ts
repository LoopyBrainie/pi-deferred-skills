import { formatSkillsForPrompt } from "@earendil-works/pi-coding-agent";
import { escapeXml } from "./render.ts";
import type { FileReadTool } from "./render.ts";
import type { SkillInfo } from "./types.ts";

const OPEN_TAG = "<available_skills>";
const OPEN_TAG_WITH_NEWLINE = "<available_skills>\n";
const CLOSE_TAG = "</available_skills>";

function renderNameOnlyEntry(skill: SkillInfo): string {
	return [
		"  <skill>",
		`    <name>${escapeXml(skill.name)}</name>`,
		`    <location>${escapeXml(skill.filePath)}</location>`,
		"  </skill>",
	].join("\n");
}

function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	let index = haystack.indexOf(needle);
	while (index !== -1) {
		count += 1;
		index = haystack.indexOf(needle, index + needle.length);
	}
	return count;
}

/**
 * Render a single merged catalog containing both tiers.
 *
 * The default tier is produced by pi's own renderer, so its entries stay byte
 * identical to an unmodified pi. Only the name-only entries are appended.
 *
 * This module is loaded lazily so that a change to pi's renderer export cannot
 * stop the separate mode from working.
 *
 * Returns `undefined` when the native output does not have the expected shape
 * (exactly one opening and one closing tag, a non-empty default tier) or when
 * pi's renderer throws. The caller must then fall back to the separate mode
 * rather than risk dropping skills from the catalog.
 */
export function renderTakeoverSection(
	defaults: SkillInfo[],
	deferred: SkillInfo[],
	fileReadTool: FileReadTool,
	notice: string,
): string | undefined {
	let native: string;
	try {
		// SAFETY: pi's renderer only reads `name`, `description`, `filePath` and
		// `disableModelInvocation` off a skill, and every one of those is present
		// on `SkillInfo` with the same type and meaning.
		native = formatSkillsForPrompt(
			defaults as unknown as Parameters<typeof formatSkillsForPrompt>[0],
			fileReadTool,
		).trim();
	} catch {
		return undefined;
	}

	if (!native) return undefined;
	if (countOccurrences(native, OPEN_TAG) !== 1) return undefined;
	if (countOccurrences(native, CLOSE_TAG) !== 1) return undefined;

	const openIndex = native.indexOf(OPEN_TAG_WITH_NEWLINE);
	const closeIndex = native.lastIndexOf(CLOSE_TAG);
	if (openIndex === -1 || closeIndex === -1 || closeIndex <= openIndex) return undefined;

	const header = native.slice(0, openIndex + OPEN_TAG_WITH_NEWLINE.length);
	const body = native.slice(openIndex + OPEN_TAG_WITH_NEWLINE.length, closeIndex).replace(/\n$/, "");
	const deferredEntries = deferred.map(renderNameOnlyEntry).join("\n");
	const entries = deferredEntries ? `${body}\n${deferredEntries}` : body;

	return `${header}${notice}\n${entries}\n${CLOSE_TAG}`;
}
