import { describe, expect, it } from "vitest";
import { DEFERRED_SECTION, applyCatalog } from "../src/apply.ts";
import { classify } from "../src/catalog.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { buildNotice } from "../src/render.ts";
import { emptyStore } from "../src/store.ts";
import { renderTakeoverSection } from "../src/takeover.ts";
import type { Config, SkillInfo } from "../src/types.ts";

function skill(name: string): SkillInfo {
	return {
		name,
		description: `Description of ${name}`,
		filePath: `/skills/${name}/SKILL.md`,
		baseDir: `/skills/${name}`,
		disableModelInvocation: false,
	};
}

const skills = [skill("alpha"), skill("beta"), skill("gamma")];

function apply(overrides: {
	config?: Partial<Config>;
	selectedTools?: string[];
	hiddenTools?: string[];
	existingSections?: Record<string, string>;
	forceSystemPrompt?: string;
	takeoverSection?: string;
} = {}) {
	const config: Config = { ...DEFAULT_CONFIG, defaultSkillCount: 1, ...overrides.config };
	const classification = classify(skills, emptyStore(), config, 0);
	return applyCatalog({
		skills,
		selectedTools: overrides.selectedTools ?? ["read", "bash"],
		hiddenTools: overrides.hiddenTools ?? [],
		classification,
		config,
		existingSections: overrides.existingSections ?? {},
		forceSystemPrompt: overrides.forceSystemPrompt,
		takeoverSection: overrides.takeoverSection,
	});
}

/** The merged catalog the extension would render in takeover mode. */
function mergedCatalog(): string | undefined {
	const defaults = skills.filter((skill) => skill.name === "alpha");
	const deferred = skills.filter((skill) => skill.name !== "alpha");
	return renderTakeoverSection(defaults, deferred, "read", buildNotice("takeover", "read"));
}

describe("applyCatalog", () => {
	it("changes nothing when every skill keeps its description", () => {
		const result = apply({ config: { defaultSkillCount: 99 } });
		expect(result.changed).toBe(false);
		expect(result.deferredNames).toEqual([]);
		expect(result.sections).toEqual({});
	});

	it("changes nothing when the extension is disabled", () => {
		const result = apply({ config: { enabled: false } });
		expect(result.changed).toBe(false);
		expect(result.deferredNames).toEqual([]);
	});

	it("changes nothing when another extension forced the system prompt", () => {
		const result = apply({ forceSystemPrompt: "replaced" });
		expect(result.changed).toBe(false);
		expect(result.deferredNames).toEqual([]);
		expect(result.warnings).toHaveLength(1);
	});

	it("changes nothing when no skill file can be loaded", () => {
		const result = apply({ selectedTools: ["edit", "write"] });
		expect(result.changed).toBe(false);
		expect(result.deferredNames).toEqual([]);
		expect(result.sections).toEqual({});
	});

	it("moves the deferred skills out of pi's native list", () => {
		const result = apply();
		expect(result.deferredNames).toEqual(["beta", "gamma"]);
		expect(result.changed).toBe(true);
		expect(result.sections[DEFERRED_SECTION]).toContain("<name>beta</name>");
		expect(result.sections[DEFERRED_SECTION]).not.toContain("<description>");
	});

	it("never touches pi's own skills section in separate mode", () => {
		const result = apply();
		expect(result.sections.skills).toBeUndefined();
	});

	it("keeps sections another extension already set", () => {
		const result = apply({ existingSections: { other: "value" } });
		expect(result.sections.other).toBe("value");
		expect(result.sections[DEFERRED_SECTION]).toBeDefined();
	});

	it("merges the two tiers into one block in takeover mode", () => {
		const merged = mergedCatalog();
		expect(merged).toBeDefined();
		const result = apply({ config: { renderMode: "takeover" }, takeoverSection: merged });
		expect(result.deferredNames).toEqual([]);
		expect(result.wroteSkillsSection).toBe(true);
		expect(result.sections.skills).toContain("<name>alpha</name>");
		expect(result.sections.skills).toContain("<name>beta</name>");
		expect(result.sections.skills).not.toContain("<description>Description of beta</description>");
	});

	it("does not overwrite a skills section another extension already owns", () => {
		const merged = mergedCatalog();
		const result = apply({
			config: { renderMode: "takeover" },
			takeoverSection: merged,
			existingSections: { skills: "<skills>someone else's block</skills>" },
		});
		expect(result.sections.skills).toBe("<skills>someone else's block</skills>");
		expect(result.sections[DEFERRED_SECTION]).toBeDefined();
		expect(result.warnings).toHaveLength(1);
	});

	it("writes the merged catalog when the skills section is free", () => {
		const merged = mergedCatalog();
		const result = apply({ config: { renderMode: "takeover" }, takeoverSection: merged });
		expect(result.sections.skills).toBe(merged);
		expect(result.wroteSkillsSection).toBe(true);
		expect(result.warnings).toHaveLength(0);
	});

	it("does not touch a foreign skills section", () => {
		const merged = mergedCatalog();
		const foreign = "<skills>another extension's block</skills>";
		const result = apply({
			config: { renderMode: "takeover" },
			takeoverSection: merged,
			existingSections: { skills: foreign },
		});
		expect(result.sections.skills).toBe(foreign);
		expect(result.warnings).toHaveLength(1);
	});

	it("never deletes a skills section it did not write", () => {
		const foreign = "<skills>another extension's block</skills>";
		const result = apply({
			config: { defaultSkillCount: 99 },
			existingSections: { skills: foreign },
		});
		expect(result.sections.skills).toBe(foreign);
		expect(result.removeSections).not.toContain("skills");
	});

	it("falls back to the separate section when the merged catalog is unavailable", () => {
		const result = apply({ config: { renderMode: "takeover" } });
		expect(result.sections.skills).toBeUndefined();
		expect(result.sections[DEFERRED_SECTION]).toBeDefined();
		expect(result.deferredNames).toEqual(["beta", "gamma"]);
		expect(result.warnings).toHaveLength(1);
	});

	it("removes a stale deferred section when nothing is deferred", () => {
		const result = apply({
			config: { defaultSkillCount: 99 },
			existingSections: { [DEFERRED_SECTION]: "<old block>" },
		});
		expect(result.removeSections).toEqual([DEFERRED_SECTION]);
		expect(result.sections[DEFERRED_SECTION]).toBeUndefined();
		expect(result.sectionsChanged).toBe(true);
	});

	it("keeps the section bytes stable while the skills list still needs filtering", () => {
		const first = apply();
		const second = apply({ existingSections: first.sections });
		expect(second.sectionsChanged).toBe(false);
		expect(second.deferredNames).toEqual(["beta", "gamma"]);
	});
});
