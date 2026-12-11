import { buildNotice, renderDeferredSection, resolveFileReadTool } from "./render.ts";
import type { Classification } from "./catalog.ts";
import type { Config, SkillInfo } from "./types.ts";

export const DEFERRED_SECTION = "pi_skills_deferred";

export interface ApplyInput {
	/** The authoritative skill list from `systemPromptOptions.skills`. */
	skills: SkillInfo[];
	selectedTools: string[];
	hiddenTools: string[];
	classification: Classification;
	config: Config;
	/** The sections already present on `systemPromptOptions.sections`. */
	existingSections: Record<string, string>;
	/** Set when another extension replaced the whole system prompt. */
	forceSystemPrompt?: string;
	/** The pre-rendered merged catalog, when the takeover mode is available. */
	takeoverSection?: string;
	/**
	 * The exact content this extension last wrote to `sections.skills`.
	 *
	 * Only content that still matches it may be replaced or removed: a boolean
	 * flag would not survive another extension overwriting the same key.
	 */
	lastWrittenSkillsSection?: string;
}

export interface ApplyResult {
	/** Names of the skills that must be removed from pi's native list. */
	deferredNames: string[];
	/** The desired section map: the existing sections, adjusted by this extension. */
	sections: Record<string, string>;
	/** Section keys that must be deleted from the prompt options. */
	removeSections: string[];
	/** True when the section map differs from the input. */
	sectionsChanged: boolean;
	/** True when this extension wrote pi's own `skills` section. */
	wroteSkillsSection: boolean;
	/** True when anything changed. */
	changed: boolean;
	/** Human readable problems worth surfacing once. */
	warnings: string[];
}

/** Remove the sections this extension owns, so a stale block cannot survive. */
function clearOwnSections(
	input: ApplyInput,
	sections: Record<string, string>,
	removed: string[],
): void {
	if (DEFERRED_SECTION in sections) {
		delete sections[DEFERRED_SECTION];
		removed.push(DEFERRED_SECTION);
	}
	const ours = input.lastWrittenSkillsSection;
	if (ours !== undefined && sections.skills === ours) {
		delete sections.skills;
		removed.push("skills");
	}
}

/**
 * Decide whether the merged catalog can be used.
 *
 * Returns the merged section, or `undefined` when the caller has to fall back
 * to the separate section. Every refusal explains itself.
 */
function tryTakeover(input: ApplyInput, warnings: string[]): string | undefined {
	if (input.config.renderMode !== "takeover") return undefined;

	const existing = input.existingSections.skills;
	const ours = input.lastWrittenSkillsSection;
	const mayWriteSkillsSection = existing === undefined || existing === ours;
	if (!mayWriteSkillsSection) {
		warnings.push(
			"another extension already set the skills section; the merged catalog was skipped",
		);
		return undefined;
	}
	if (input.takeoverSection === undefined) {
		warnings.push(
			"the merged catalog could not be derived from pi's own renderer; falling back to the separate section",
		);
		return undefined;
	}
	return input.takeoverSection;
}

/**
 * Turn a classification into the prompt changes pi should receive.
 *
 * The result is a pure function of its input, which is what keeps the
 * rendered section byte-identical between runs and therefore keeps the
 * provider's prefix cache warm.
 */
export function applyCatalog(input: ApplyInput): ApplyResult {
	const { config, classification, existingSections } = input;
	const warnings: string[] = [];
	const sections = { ...existingSections };
	const removed: string[] = [];

	const finish = (deferredNames: string[], wroteSkillsSection = false): ApplyResult => {
		const sectionsChanged =
			removed.length > 0 ||
			Object.entries(sections).some(([key, value]) => existingSections[key] !== value);
		return {
			deferredNames,
			sections,
			removeSections: removed,
			sectionsChanged,
			wroteSkillsSection,
			changed: deferredNames.length > 0 || sectionsChanged,
			warnings,
		};
	};

	if (!config.enabled) {
		clearOwnSections(input, sections, removed);
		return finish([]);
	}

	if (input.forceSystemPrompt !== undefined) {
		warnings.push(
			"another extension replaced the whole system prompt; the deferred skill catalog was skipped",
		);
		return finish([]);
	}

	const deferred = input.skills.filter(
		(skill) => classification.tierByName.get(skill.name) === "deferred",
	);

	// Nothing is deferred: leave pi's prompt alone and take back our own
	// section if a previous run left one behind.
	if (deferred.length === 0) {
		clearOwnSections(input, sections, removed);
		return finish([]);
	}

	// pi renders no skills section at all when no skill file can be loaded.
	// Listing deferred skills then would be noise, so stay out of the way.
	const fileReadTool = resolveFileReadTool(input.selectedTools, input.hiddenTools);
	if (!fileReadTool) {
		clearOwnSections(input, sections, removed);
		return finish([]);
	}

	const merged = tryTakeover(input, warnings);
	if (merged !== undefined) {
		sections.skills = merged;
		return finish([], true);
	}

	sections[DEFERRED_SECTION] = renderDeferredSection(
		deferred,
		buildNotice("separate", fileReadTool),
	);
	const ours = input.lastWrittenSkillsSection;
	if (ours !== undefined && sections.skills === ours) {
		delete sections.skills;
		removed.push("skills");
	}

	return finish(deferred.map((skill) => skill.name));
}
