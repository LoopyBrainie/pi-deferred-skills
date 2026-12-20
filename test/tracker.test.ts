import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectSkillUsage } from "../src/tracker.ts";
import type { SkillInfo } from "../src/types.ts";

const skills: SkillInfo[] = [
	{
		name: "pdf-tools",
		description: "Extract text from PDFs",
		filePath: "/skills/pdf-tools/SKILL.md",
		baseDir: "/skills/pdf-tools",
		disableModelInvocation: false,
	},
	{
		name: "csv-tools",
		description: "Convert CSV files",
		filePath: "/skills/csv-tools/SKILL.md",
		baseDir: "/skills/csv-tools",
		disableModelInvocation: false,
	},
];

describe("detectSkillUsage", () => {
	it("detects a read of the SKILL.md itself", () => {
		expect(detectSkillUsage(skills, "read", { path: "/skills/pdf-tools/SKILL.md" })).toEqual([
			"pdf-tools",
		]);
	});

	it("detects a read of a bundled file inside the skill directory", () => {
		expect(
			detectSkillUsage(skills, "read", { path: "/skills/pdf-tools/references/formats.md" }),
		).toEqual(["pdf-tools"]);
	});

	it("ignores unrelated files", () => {
		expect(detectSkillUsage(skills, "read", { path: "/home/u/project/src/main.ts" })).toEqual([]);
	});

	it("ignores a sibling directory with a shared prefix", () => {
		expect(detectSkillUsage(skills, "read", { path: "/skills/pdf-tools-extra/SKILL.md" })).toEqual(
			[],
		);
	});

	it("ignores non-read tools", () => {
		expect(detectSkillUsage(skills, "bash", { command: "cat /skills/pdf-tools/SKILL.md" })).toEqual(
			[],
		);
	});

	it("ignores a read without a path argument", () => {
		expect(detectSkillUsage(skills, "read", {})).toEqual([]);
	});

	it("ignores a read whose path is not a string", () => {
		expect(detectSkillUsage(skills, "read", { path: 42 })).toEqual([]);
	});

	it("resolves a relative path against the supplied working directory", () => {
		expect(
			detectSkillUsage(skills, "read", { path: "../skills/pdf-tools/SKILL.md" }, "/work"),
		).toEqual(["pdf-tools"]);
	});

	it("expands a leading tilde", () => {
		const homeSkill: SkillInfo = {
			name: "home-skill",
			description: "Home skill",
			filePath: join(homedir(), "skills", "home-skill", "SKILL.md"),
			baseDir: join(homedir(), "skills", "home-skill"),
			disableModelInvocation: false,
		};
		expect(
			detectSkillUsage([homeSkill], "read", { path: "~/skills/home-skill/SKILL.md" }, "/work"),
		).toEqual(["home-skill"]);
	});

	it("strips a leading at-sign and normalizes unicode spaces", () => {
		const spacedSkill: SkillInfo = {
			name: "spaced",
			description: "Spaced",
			filePath: "/skills/pdf tools/SKILL.md",
			baseDir: "/skills/pdf tools",
			disableModelInvocation: false,
		};
		expect(
			detectSkillUsage([spacedSkill], "read", { path: "@/skills/pdf\u00A0tools/SKILL.md" }, "/work"),
		).toEqual(["spaced"]);
	});

	it("normalizes symlinked paths with realpathSync", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-skills-defer-tracker-"));
		const realSkillDir = join(root, "real-skill");
		const alias = join(root, "alias");
		mkdirSync(realSkillDir, { recursive: true });
		writeFileSync(join(realSkillDir, "SKILL.md"), "---\nname: linked\n---\n");
		symlinkSync(realSkillDir, alias);
		const linkedSkill: SkillInfo = {
			name: "linked",
			description: "Linked",
			filePath: join(realSkillDir, "SKILL.md"),
			baseDir: realSkillDir,
			disableModelInvocation: false,
		};
		expect(
			detectSkillUsage([linkedSkill], "read", { path: join(alias, "SKILL.md") }, root),
		).toEqual(["linked"]);
	});

	it("does not attribute a parent-traversal path to the wrong skill", () => {
		expect(
			detectSkillUsage(
				skills,
				"read",
				{ path: "/skills/pdf-tools/../csv-tools/SKILL.md" },
				"/work",
			),
		).toEqual(["csv-tools"]);
	});

	it("accepts a baseDir with a trailing separator", () => {
		const trailing: SkillInfo[] = [
			{
				name: "pdf-tools",
				description: "PDF",
				filePath: "/skills/pdf-tools/SKILL.md",
				baseDir: "/skills/pdf-tools/",
				disableModelInvocation: false,
			},
		];
		expect(
			detectSkillUsage(trailing, "read", { path: "/skills/pdf-tools/references/a.md" }, "/work"),
		).toEqual(["pdf-tools"]);
	});
});
