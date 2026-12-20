import { describe, expect, it } from "vitest";
import {
	MAX_CLAUSES,
	MAX_CLAUSE_CHARS,
	SEMANTIC_MARGIN,
	buildTriggerCandidates,
	cleanAndSplitPrompt,
	collectLexicalCandidates,
	rankTriggerCandidates,
	selectSemanticCandidates,
} from "../src/pipeline.ts";
import { buildSearchIndex, searchSkillsDetailed } from "../src/search.ts";
import type { SkillSearchEntry } from "../src/search.ts";

function entry(name: string, description: string, triggers: string[] = []): SkillSearchEntry {
	return { name, description, location: `/skills/${name}/SKILL.md`, triggers };
}

describe("cleanAndSplitPrompt", () => {
	it("strips skills_search tool names in their variants", () => {
		expect(cleanAndSplitPrompt("please use skills_search now", 100)).toEqual(["please use now"]);
		expect(cleanAndSplitPrompt("please use `skills_search` now", 100)).toEqual(["please use now"]);
		expect(cleanAndSplitPrompt("SKILLS-SEARCH and Skills_Search", 100)).toEqual(["and"]);
	});

	it("drops clauses that become empty after cleaning", () => {
		expect(cleanAndSplitPrompt("skills-search、foo、、", 100)).toEqual(["foo"]);
		expect(cleanAndSplitPrompt("`skills_search`", 100)).toEqual([]);
	});

	it("keeps ordinary English and Chinese words", () => {
		expect(cleanAndSplitPrompt("api设计、持续learning", 100)).toEqual(["api设计", "持续learning"]);
	});

	it("collapses repeated spaces and tabs", () => {
		expect(cleanAndSplitPrompt("alpha   beta\t\tgamma", 100)).toEqual(["alpha beta gamma"]);
	});

	it("truncates the outer input to queryMaxChars", () => {
		expect(cleanAndSplitPrompt("alpha,beta,gamma", 7)).toEqual(["alpha", "b"]);
		expect(cleanAndSplitPrompt("alpha", 0)).toEqual([]);
	});

	it("splits on all supported separators", () => {
		expect(cleanAndSplitPrompt("a\nb、c,d，e;f；g", 100)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
	});

	it("dedupes clauses and caps at eight", () => {
		expect(cleanAndSplitPrompt("a, a, b", 100)).toEqual(["a", "b"]);
		const many = Array.from({ length: 12 }, (_, index) => `clause-${index}`).join(",");
		const result = cleanAndSplitPrompt(many, 1000);
		expect(result).toHaveLength(MAX_CLAUSES);
		expect(result[MAX_CLAUSES - 1]).toBe(`clause-${MAX_CLAUSES - 1}`);
	});

	it("truncates a clause by Unicode code points", () => {
		const long = "😀".repeat(MAX_CLAUSE_CHARS + 5);
		const [clause] = cleanAndSplitPrompt(long, 1000);
		expect([...(clause ?? "")]).toHaveLength(MAX_CLAUSE_CHARS);
		expect(cleanAndSplitPrompt("设计".repeat(80), 1000)[0]).toHaveLength(MAX_CLAUSE_CHARS);
	});

	it("treats a prompt without separators as one clause", () => {
		expect(cleanAndSplitPrompt("database migration", 100)).toEqual(["database migration"]);
	});
});

describe("collectLexicalCandidates", () => {
	it("keeps an L1 name hit when another clause scores higher as L2", () => {
		const index = buildSearchIndex([
			entry("pdf-tools", `${"pdf ".repeat(20)}extract tables`),
		]);
		const clauses = ["pdf", "pdf-tools"];
		expect(clauses).toBeDefined();
		const candidates = collectLexicalCandidates(index, clauses, 0.6);
		const hit = candidates.get("pdf-tools");
		expect(hit?.source).toBe("l1");
		expect(hit?.score).toBe(0.9);
	});

	it("lets trigger 1.0 override name 0.9", () => {
		const index = buildSearchIndex([
			entry("reader", "Reads documents.", ["reader"]),
		]);
		const candidates = collectLexicalCandidates(index, ["reader"], 0.6);
		expect(candidates.get("reader")?.source).toBe("l1");
		expect(candidates.get("reader")?.score).toBe(1);
	});

	it("scores L2 over the cleaned joined query and keeps L1 per clause", () => {
		const index = buildSearchIndex([
			entry("pdf-tools", "Extract text and tables from PDF files."),
			entry("csv-tools", "Convert spreadsheets between CSV formats."),
			entry("named", "Unrelated."),
		]);
		const clauses = ["pdf", "csv", "named"];
		const candidates = collectLexicalCandidates(index, clauses, 0.1);
		const wholeL2 = searchSkillsDetailed(index, clauses.join(" "), 10, 0.1).filter(
			(hit) => hit.source === "l2",
		);
		for (const hit of wholeL2) {
			expect(candidates.get(hit.name)?.score).toBe(hit.score);
			expect(candidates.get(hit.name)?.source).toBe("l2");
		}
		expect(candidates.get("named")?.source).toBe("l1");
	});

	it("does not turn a generic word in a short negative clause into an L2 hit", () => {
		const index = buildSearchIndex([
			entry("messages-ops", "General notes about message routing and details."),
			entry("skill-notes", "Skill name only guidance."),
			entry("other", "Something else entirely."),
		]);
		// Whole-query dilution avoids the short-clause false positive.
		const candidates = collectLexicalCandidates(
			index,
			["你的message具体有什么", "这个skills目前是name only还是增补了详细描述"],
			0.6,
		);
		expect(candidates.size).toBe(0);
	});

	it("marks L1 and L2 hits with the right source", () => {
		const index = buildSearchIndex([
			entry("pdf-tools", "Extract text and tables from PDF files."),
			entry("csv-tools", "Convert spreadsheets to CSV."),
		]);
		const candidates = collectLexicalCandidates(index, ["pdf-tools", "convert spreadsheets to csv"], 0.3);
		expect(candidates.get("pdf-tools")?.source).toBe("l1");
		expect(candidates.get("csv-tools")?.source).toBe("l2");
	});
});

describe("selectSemanticCandidates", () => {
	it("accepts top-1 at threshold with a sufficient margin", () => {
		const result = selectSemanticCandidates(
			[
				[
					{ name: "a", score: 0.7 },
					{ name: "b", score: 0.7 - SEMANTIC_MARGIN },
				],
			],
			new Set(),
			0.6,
		);
		expect(result.map((hit) => hit.name)).toEqual(["a"]);
		expect(result[0]?.source).toBe("semantic");
	});

	it("rejects top-1 when the margin is too small", () => {
		const result = selectSemanticCandidates(
			[[{ name: "a", score: 0.7 }, { name: "b", score: 0.68 }]],
			new Set(),
			0.6,
		);
		expect(result).toEqual([]);
	});

	it("enforces the margin at high confidence", () => {
		expect(
			selectSemanticCandidates(
				[[{ name: "a", score: 0.8 }, { name: "b", score: 0.79 }]],
				new Set(),
				0.6,
			),
		).toEqual([]);
		const accepted = selectSemanticCandidates(
			[[{ name: "a", score: 0.8 }, { name: "b", score: 0.75 }]],
			new Set(),
			0.6,
		);
		expect(accepted.map((hit) => hit.name)).toEqual(["a"]);
	});

	it("rejects top-1 below threshold", () => {
		expect(selectSemanticCandidates([[{ name: "a", score: 0.59 }]], new Set(), 0.6)).toEqual([]);
	});

	it("takes only top-1, so top-2 never enters", () => {
		const result = selectSemanticCandidates(
			[
				[
					{ name: "api-design", score: 0.9556 },
					{ name: "x-api", score: 0.665 },
				],
			],
			new Set(),
			0.6,
		);
		expect(result.map((hit) => hit.name)).toEqual(["api-design"]);
	});

	it("excludes lexical names and does not fall through to top-2", () => {
		expect(
			selectSemanticCandidates(
				[
					[
						{ name: "a", score: 0.95 },
						{ name: "b", score: 0.9 },
					],
				],
				new Set(["a"]),
				0.6,
			),
		).toEqual([]);
	});

	it("keeps the highest score when the same skill wins multiple clauses", () => {
		const result = selectSemanticCandidates(
			[
				[{ name: "a", score: 0.8 }],
				[{ name: "a", score: 0.9 }],
				[{ name: "b", score: 0.7 }],
			],
			new Set(),
			0.6,
		);
		expect(result.map((hit) => [hit.name, hit.score])).toEqual([
			["a", 0.9],
			["b", 0.7],
		]);
	});

	it("skips empty rankings and fills metadata when entries are supplied", () => {
		const metadata = new Map([["a", entry("a", "Description of a")]]);
		const result = selectSemanticCandidates(
			[[], [{ name: "a", score: 0.8 }]],
			new Set(),
			0.6,
			metadata,
		);
		expect(result).toEqual([
			{
				name: "a",
				description: "Description of a",
				location: "/skills/a/SKILL.md",
				score: 0.8,
				source: "semantic",
			},
		]);
		expect(selectSemanticCandidates([[{ name: "missing", score: 0.8 }]], new Set(), 0.6, metadata)).toEqual([]);
	});

	it("does not mutate the rankings", () => {
		const rankings = [[{ name: "a", score: 0.9 }]];
		const snapshot = JSON.stringify(rankings);
		selectSemanticCandidates(rankings, new Set(), 0.6);
		expect(JSON.stringify(rankings)).toBe(snapshot);
	});
});

describe("buildTriggerCandidates", () => {
	it("merges lexical and semantic candidates with metadata and source order", () => {
		const index = buildSearchIndex([
			entry("lex-tool", "Extract text and tables from PDF files."),
			entry("atlas", "Atmospheric meteorology analysis."),
		]);
		const candidates = buildTriggerCandidates({
			index,
			clauses: ["lex-tool", "zephyr forecast"],
			triggerThreshold: 0.6,
			semanticThreshold: 0.6,
			semanticRankings: [[], [{ name: "atlas", score: 0.9 }]],
			entries: index.entries,
		});
		expect(candidates.map((hit) => [hit.name, hit.source])).toEqual([
			["lex-tool", "l1"],
			["atlas", "semantic"],
		]);
		expect(candidates[1]).toMatchObject({
			description: "Atmospheric meteorology analysis.",
			location: "/skills/atlas/SKILL.md",
		});
	});
});

describe("rankTriggerCandidates", () => {
	const hit = (name: string, score: number, source: "l1" | "l2" | "semantic") => ({
		name,
		description: name,
		location: `/skills/${name}/SKILL.md`,
		score,
		source,
	});

	it("orders l1 before l2 before semantic even when scores disagree", () => {
		const ranked = rankTriggerCandidates([
			hit("sem", 0.99, "semantic"),
			hit("lex", 0.99, "l2"),
			hit("exact", 0.9, "l1"),
		]);
		expect(ranked.map((entry) => entry.name)).toEqual(["exact", "lex", "sem"]);
	});

	it("orders within a tier by score descending and then name ascending", () => {
		const ranked = rankTriggerCandidates([
			hit("b", 0.8, "l2"),
			hit("a", 0.8, "l2"),
			hit("c", 0.9, "l2"),
		]);
		expect(ranked.map((entry) => entry.name)).toEqual(["c", "a", "b"]);
	});

	it("deduplicates by name keeping the higher tier or score", () => {
		const ranked = rankTriggerCandidates([
			hit("a", 0.95, "l2"),
			hit("a", 0.9, "l1"),
			hit("b", 0.7, "l2"),
			hit("b", 0.8, "l2"),
			hit("c", 0.7, "semantic"),
		]);
		expect(ranked.map((entry) => [entry.name, entry.source, entry.score])).toEqual([
			["a", "l1", 0.9],
			["b", "l2", 0.8],
			["c", "semantic", 0.7],
		]);
	});

	it("does not mutate the input", () => {
		const input = [hit("b", 0.7, "l2"), hit("a", 0.8, "l2")];
		const snapshot = JSON.stringify(input);
		rankTriggerCandidates(input);
		expect(JSON.stringify(input)).toBe(snapshot);
	});
});