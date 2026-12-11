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
});
