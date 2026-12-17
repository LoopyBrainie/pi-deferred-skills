import { describe, expect, it } from "vitest";
import { buildSearchIndex, normalizePhrase, searchSkills, tokenize } from "../src/search.ts";
import type { SkillSearchEntry } from "../src/search.ts";

function entry(name: string, description: string, triggers: string[] = []): SkillSearchEntry {
	return { name, description, location: `/skills/${name}/SKILL.md`, triggers };
}

describe("tokenize", () => {
	it("lowercases and splits ascii words", () => {
		expect(tokenize("Extract Text from PDF")).toEqual(["extract", "text", "pdf"]);
	});

	it("drops stop words", () => {
		expect(tokenize("use this tool when the task is a file")).toEqual(["tool", "task", "file"]);
	});

	it("keeps single letter acronyms in their original casing", () => {
		const tokens = tokenize("R and D");
		expect(tokens).toContain("r");
		expect(tokens).not.toContain("and");
	});

	it("emits CJK bigrams", () => {
		const tokens = tokenize("提取表格");
		expect(tokens).toContain("提取");
		expect(tokens).toContain("表格");
	});

	it("normalises full width characters", () => {
		expect(tokenize("ＰＤＦ")).toEqual(["pdf"]);
	});

	it("stems a simple trailing plural s", () => {
		expect(tokenize("tables table")).toEqual(["table", "table"]);
		expect(tokenize("class pass")).toEqual(["class", "pass"]);
	});

	it("returns an empty list for empty input", () => {
		expect(tokenize("")).toEqual([]);
		expect(tokenize("   ")).toEqual([]);
	});
});

describe("normalizePhrase", () => {
	it("collapses whitespace and punctuation", () => {
		expect(normalizePhrase("  PDF-Table   Extraction! ")).toBe("pdf table extraction");
	});

	it("is idempotent", () => {
		const once = normalizePhrase("PDF Table Extraction");
		expect(normalizePhrase(once)).toBe(once);
	});
});

describe("searchSkills", () => {
	it("ranks the matching skill first", () => {
		const index = buildSearchIndex([
			entry("pdf-tools", "Extract text and tables from PDF files."),
			entry("csv-tools", "Convert spreadsheets between CSV and other formats."),
		]);
		const hits = searchSkills(index, "extract tables from a pdf", 3, 0.6);
		expect(hits.length).toBeGreaterThan(0);
		expect(hits[0]?.name).toBe("pdf-tools");
	});

	it("matches a skill by its name", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Does something entirely different.")]);
		const hits = searchSkills(index, "pdf-tools", 3, 0.6);
		expect(hits[0]?.name).toBe("pdf-tools");
	});

	it("returns nothing when no candidate reaches the threshold", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Extract text and tables from PDF files.")]);
		expect(searchSkills(index, "kubernetes helm chart rollout", 3, 0.6)).toHaveLength(0);
	});

	it("honours the limit", () => {
		const index = buildSearchIndex([
			entry("a", "pdf pdf pdf pdf"),
			entry("b", "pdf pdf pdf"),
			entry("c", "pdf pdf"),
			entry("d", "pdf"),
		]);
		const hits = searchSkills(index, "pdf", 2, 0.1);
		expect(hits.length).toBeLessThanOrEqual(2);
	});

	it("treats an exact trigger phrase as a guaranteed hit", () => {
		const index = buildSearchIndex([
			entry("unrelated", "Nothing to do with the subject."),
			entry("triggered", "Something else entirely.", ["extract tables from a pdf"]),
		]);
		const hits = searchSkills(index, "extract tables from a pdf", 3, 0.6);
		expect(hits.map((hit) => hit.name)).toContain("triggered");
	});

	it("returns the location so the model can read the file", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Extract text from PDF files.")]);
		const hits = searchSkills(index, "extract text from pdf", 3, 0.6);
		expect(hits[0]?.location).toBe("/skills/pdf-tools/SKILL.md");
	});

	it("returns the description so the model can judge relevance", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Extract text from PDF files.")]);
		const hits = searchSkills(index, "extract text from pdf", 3, 0.6);
		expect(hits[0]?.description).toBe("Extract text from PDF files.");
	});

	it("handles a CJK query", () => {
		const index = buildSearchIndex([
			entry("pdf-tools", "从 PDF 文件中提取文本和表格。"),
			entry("csv-tools", "在 CSV 和其它格式之间转换电子表格。"),
		]);
		const hits = searchSkills(index, "提取表格", 3, 0.4);
		expect(hits[0]?.name).toBe("pdf-tools");
	});

	it("matches a trigger only on whole-word boundaries", () => {
		const index = buildSearchIndex([
			entry("go-linter", "Run the Go linter over the repository.", ["go"]),
			entry("goal-tracker", "Track goals and milestones.", []),
		]);
		const hits = searchSkills(index, "goal", 3, 0.6);
		expect(hits.map((hit) => hit.name)).not.toContain("go-linter");
	});

	it("returns an empty list for an empty index", () => {
		expect(searchSkills(buildSearchIndex([]), "anything", 3, 0.6)).toHaveLength(0);
	});

	it("returns an empty list for an empty query", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Extract text from PDF files.")]);
		expect(searchSkills(index, "", 3, 0.6)).toHaveLength(0);
	});

	it("matches a one-character skill name when tokenization drops it", () => {
		const index = buildSearchIndex([entry("r", "Does something unrelated.")]);
		const hits = searchSkills(index, "r", 3, 0.6);
		expect(hits.map((hit) => hit.name)).toEqual(["r"]);
	});

	it("matches a one-character trigger when tokenization drops it", () => {
		const index = buildSearchIndex([
			entry("trigger-target", "Does something unrelated.", ["q"]),
		]);
		const hits = searchSkills(index, "q", 3, 0.6);
		expect(hits.map((hit) => hit.name)).toEqual(["trigger-target"]);
	});

	it("does not let the L2 threshold filter a skill-name match", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Extract text from files.")]);
		const hits = searchSkills(index, "pdf-tools", 3, 0.99);
		expect(hits.map((hit) => hit.name)).toContain("pdf-tools");
	});

	it("does not let the L2 threshold filter a trigger match", () => {
		const index = buildSearchIndex([
			entry("triggered", "Unrelated description.", ["acrobat reader"]),
		]);
		const hits = searchSkills(index, "acrobat reader", 3, 1);
		expect(hits.map((hit) => hit.name)).toContain("triggered");
	});

	it("evaluates L1 even when another query token has no corpus match", () => {
		const index = buildSearchIndex([
			entry("r", "Does something unrelated."),
			entry("other", "Another unrelated skill."),
		]);
		const hits = searchSkills(index, "r nonexistentword", 3, 0.99);
		expect(hits.map((hit) => hit.name)).toContain("r");
	});

	it("still applies the threshold to L2-only matches", () => {
		const index = buildSearchIndex([entry("pdf-tools", "Extract text and tables from PDF files.")]);
		expect(searchSkills(index, "extract tables from pdf", 3, 0.99)).toHaveLength(0);
	});
});
