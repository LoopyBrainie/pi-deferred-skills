import type { RenderMode, SkillInfo } from "./types.ts";

/** Mirrors pi's `skillFileReadTool` derivation in `buildSystemPromptSections`. */
export type FileReadTool = "read" | "bash" | "indirect";

const OPEN_TAG = "<available_skills>";
const CLOSE_TAG = "</available_skills>";
const UPDATE_OPEN_TAG = "<system-availability-update>";
const UPDATE_CLOSE_TAG = "</system-availability-update>";

const LOAD_HINT = {
	read: "use the read tool to load a skill's file when the task matches its description",
	bash: "use bash to load a skill's file when the task matches its description",
	indirect: "load a skill's file when the task matches its description",
} satisfies Record<FileReadTool, string>;

/**
 * Decide how pi will tell the model to load a skill file.
 *
 * pi derives this from the active tools: a declared `read` wins, then a
 * declared `bash`, then `indirect` when the reader exists but is hidden, and
 * `undefined` when no reader is available at all (in which case pi renders no
 * skills section whatsoever).
 */
export function resolveFileReadTool(
	selectedTools: string[],
	hiddenTools: string[],
): FileReadTool | undefined {
	const declared = selectedTools.filter((name) => !hiddenTools.includes(name));
	const readers = ["read", "bash"];
	const reader = readers.find((tool) => declared.includes(tool));
	if (reader) return reader as FileReadTool;
	if (readers.some((tool) => selectedTools.includes(tool))) return "indirect";
	return undefined;
}

/** Escape the five XML metacharacters, exactly like pi's own skill renderer. */
export function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function skillsSearchHint(reader: FileReadTool): string {
	return `Use the skills_search tool to see what a skill does, then ${LOAD_HINT[reader]}.`;
}

/**
 * The explanation shown next to name-only skills.
 *
 * The scope sentence and the loading sentence mirror pi's own system prompt;
 * the reading hint names the reader pi will actually use, so the model is not
 * told to reach for a tool that is not available.
 */
export function buildNotice(mode: RenderMode, reader: FileReadTool): string {
	const cause =
		mode === "takeover"
			? "Some skills in this list are shown by name only"
			: "The following skills are listed by name only";
	return `${cause}: their descriptions are withheld until the task looks relevant. ${skillsSearchHint(reader)}`;
}

/** Render one `<skill>` entry, matching pi's native indentation and tags. */
export function renderSkillEntry(
	entry: { name: string; description?: string; location: string },
	includeDescription: boolean,
): string {
	const lines = [
		"  <skill>",
		`    <name>${escapeXml(entry.name)}</name>`,
	];
	if (includeDescription) {
		lines.push(`    <description>${escapeXml(entry.description ?? "")}</description>`);
	}
	lines.push(
		`    <location>${escapeXml(entry.location)}</location>`,
		"  </skill>",
	);
	return lines.join("\n");
}

/**
 * Render the deferred skills as a standalone block.
 *
 * The block keeps pi's `<available_skills>` / `<skill>` vocabulary so the model
 * reads it as a continuation of the native catalog, but every entry omits
 * `<description>`.
 */
export function renderDeferredSection(deferred: SkillInfo[], notice: string): string {
	const lines: string[] = [OPEN_TAG, notice];
	for (const skill of deferred) {
		lines.push(renderSkillEntry({ name: skill.name, location: skill.filePath }, false));
	}
	lines.push(CLOSE_TAG);
	return lines.join("\n");
}

/**
 * Render an automatic availability-update message.
 *
 * The notice is the block's first line as bare text (no `<notice>` wrapper and
 * no blank line after it), mirroring pi's own prompt style. Full entries come
 * first, then name-only entries, each group preserving hit order. The caller
 * only invokes this with at least one entry.
 */
export function renderAvailabilityUpdate(
	full: readonly { name: string; description?: string; location: string }[],
	nameOnly: readonly { name: string; location: string }[],
	reader: FileReadTool,
): string {
	const notice =
		nameOnly.length > 0
			? `Some skills matching the current message are listed by name only: their descriptions are withheld. ${skillsSearchHint(reader)}`
			: `The following skills match the current message; ${LOAD_HINT[reader]}.`;
	const lines: string[] = [UPDATE_OPEN_TAG, notice];
	for (const entry of full) {
		lines.push(renderSkillEntry(entry, true));
	}
	for (const entry of nameOnly) {
		lines.push(renderSkillEntry(entry, false));
	}
	lines.push(UPDATE_CLOSE_TAG);
	return lines.join("\n");
}