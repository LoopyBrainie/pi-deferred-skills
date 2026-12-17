import { formatSkillsForPrompt } from "@earendil-works/pi-coding-agent";
import { escapeXml } from "./render.ts";
import type { FileReadTool } from "./render.ts";
import type { SkillInfo } from "./types.ts";

const OPEN_TAG = "<available_skills>";
const CLOSE_TAG = "</available_skills>";

const TAKEOVER_HEADER: Record<FileReadTool, string> = {
	read: [
		"The following skills provide specialized instructions for specific tasks.",
		"Use the read tool to load a skill's file when the task matches its description.",
		"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
		"",
		OPEN_TAG,
		"",
	].join("\n"),
	bash: [
		"The following skills provide specialized instructions for specific tasks.",
		"Use bash to load a skill's file when the task matches its description.",
		"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
		"",
		OPEN_TAG,
		"",
	].join("\n"),
	indirect: [
		"The following skills provide specialized instructions for specific tasks.",
		"Load a skill's file when the task matches its description.",
		"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
		"",
		OPEN_TAG,
		"",
	].join("\n"),
};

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
 * Splice a notice and the name-only entries into pi's native skills block.
 *
 * This is the pure half of the takeover renderer: it validates the exact
 * header pi emits for the reader mode, verifies that the anchor tags appear
 * exactly once in the right order, and returns `undefined` on any drift so the
 * caller can fall back to the separate section instead of silently dropping
 * skills.
 */
export function mergeTakeoverSection(
	native: string,
	deferred: SkillInfo[],
	fileReadTool: FileReadTool,
	notice: string,
): string | undefined {
	if (!native) return undefined;
	const header = TAKEOVER_HEADER[fileReadTool];
	if (!native.startsWith(header)) return undefined;
	if (countOccurrences(native, OPEN_TAG) !== 1) return undefined;
	if (countOccurrences(native, CLOSE_TAG) !== 1) return undefined;

	const closeIndex = native.lastIndexOf(CLOSE_TAG);
	if (closeIndex < header.length) return undefined;

	const body = native.slice(header.length, closeIndex).replace(/\n$/, "");
	const deferredEntries = deferred.map(renderNameOnlyEntry).join("\n");
	const entries = deferredEntries ? `${body}\n${deferredEntries}` : body;

	return `${header}${notice}\n${entries}\n${CLOSE_TAG}`;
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
 * Returns `undefined` when pi's renderer throws, produces no native block
 * (for example when every skill is deferred), or its output does not match the
 * expected header and anchors. The caller then falls back to the separate
 * section rather than risk dropping skills from the catalog.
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

	return mergeTakeoverSection(native, deferred, fileReadTool, notice);
}