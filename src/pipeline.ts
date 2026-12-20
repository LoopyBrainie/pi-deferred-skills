import { type SearchIndex, type SkillSearchEntry, searchSkillsDetailed } from "./search.ts";
import type { SemanticRanking } from "./semantic.ts";
import type { CandidateSource, TieredSearchHit } from "./update.ts";

export const MAX_CLAUSES = 8;
export const MAX_CLAUSE_CHARS = 128;
export const SEMANTIC_MARGIN = 0.05;

/** A merged trigger candidate with its source tier. */
export interface TriggerCandidate extends TieredSearchHit {
	source: CandidateSource;
}

const TOOL_NAME_PATTERN = /`?skills[_-]search`?/gi;
const CLAUSE_SEPARATOR_PATTERN = /[\n、,，;；]/;

function compareNames(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function sourceRank(source: CandidateSource): number {
	if (source === "l1") return 0;
	if (source === "l2") return 1;
	return 2;
}

function codePointTrim(text: string, maxChars: number): string {
	const points = [...text];
	if (points.length <= maxChars) return text;
	return points.slice(0, maxChars).join("");
}

/**
 * Strip tool names that leak into prompts, then split into clauses.
 *
 * Runs of spaces/tabs are collapsed to one space after removing tool names.
 * Deduplication happens before the 128-code-point clause truncation.
 * The result is deterministic and bounded: at most `MAX_CLAUSES` unique
 * non-empty clauses, each at most `MAX_CLAUSE_CHARS` Unicode code points.
 */
export function cleanAndSplitPrompt(prompt: string, queryMaxChars: number): string[] {
	if (queryMaxChars <= 0) return [];
	const bounded = prompt
		.slice(0, queryMaxChars)
		.replace(TOOL_NAME_PATTERN, " ")
		.replace(/[ \t]{2,}/g, " ");
	const seen = new Set<string>();
	const clauses: string[] = [];
	for (const segment of bounded.split(CLAUSE_SEPARATOR_PATTERN)) {
		const trimmed = segment.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		clauses.push(codePointTrim(trimmed, MAX_CLAUSE_CHARS));
		if (clauses.length >= MAX_CLAUSES) break;
	}
	return clauses;
}

/**
 * Run the lexical fast path and merge the hits per skill.
 *
 * L1 (exact skill name / trigger phrase) is evaluated on every clause so a
 * short keyword in a multi-intent message still wins. L2 keeps the existing
 * whole-query dilution semantics: running BM25 over tiny clauses turns generic
 * words such as `message` into false positives (the #10 replay prompt is the
 * canonical example), so it scores the cleaned joined query. An L1 hit always
 * wins over L2; among L1 hits the higher explicit score wins (trigger 1.0 over
 * name 0.9).
 */
export function collectLexicalCandidates(
	index: SearchIndex,
	clauses: readonly string[],
	threshold: number,
): Map<string, TriggerCandidate> {
	const merged = new Map<string, TriggerCandidate>();

	const mergeHit = (hit: TriggerCandidate): void => {
		const existing = merged.get(hit.name);
		if (!existing) {
			merged.set(hit.name, hit);
			return;
		}
		if (existing.source === "l2" && hit.source === "l1") {
			merged.set(hit.name, hit);
			return;
		}
		if (existing.source === hit.source && hit.score > existing.score) {
			merged.set(hit.name, hit);
		}
	};

	if (clauses.length > 0) {
		const joined = clauses.join(" ");
		for (const hit of searchSkillsDetailed(index, joined, index.entries.size, threshold)) {
			if (hit.source !== "l2") continue;
			mergeHit({ ...hit, source: "l2" });
		}
	}
	for (const clause of clauses) {
		for (const hit of searchSkillsDetailed(index, clause, index.entries.size, threshold)) {
			if (hit.source !== "l1") continue;
			mergeHit({ ...hit, source: "l1" });
		}
	}
	return merged;
}

/**
 * Admit at most one semantic candidate per clause.
 *
 * The top-1 candidate must reach the threshold and, when a top-2 exists, lead
 * it by at least `SEMANTIC_MARGIN`. Skills already present in the lexical pool
 * are excluded; a top-1 in that pool does not fall through to top-2. When
 * `entries` is supplied, metadata for the semantic hit is taken from the
 * current deferred catalog.
 */
export function selectSemanticCandidates(
	perClauseRankings: readonly (readonly SemanticRanking[])[],
	lexicalNames: ReadonlySet<string>,
	threshold: number,
	entries?: ReadonlyMap<string, SkillSearchEntry>,
): TriggerCandidate[] {
	const best = new Map<string, TriggerCandidate>();
	for (const ranking of perClauseRankings) {
		const top1 = ranking[0];
		if (!top1) continue;
		if (top1.score < threshold) continue;
		const top2 = ranking[1];
		if (top2 && top1.score - top2.score < SEMANTIC_MARGIN) continue;
		if (lexicalNames.has(top1.name)) continue;
		const entry = entries?.get(top1.name);
		if (entries && !entry) continue;
		const existing = best.get(top1.name);
		if (existing && existing.score >= top1.score) continue;
		best.set(top1.name, {
			name: top1.name,
			description: entry?.description ?? "",
			location: entry?.location ?? "",
			score: top1.score,
			source: "semantic",
		});
	}
	return [...best.values()].sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return compareNames(a.name, b.name);
	});
}

/**
 * Sort trigger candidates by source tier, then score and name.
 *
 * A defensive per-skill dedupe keeps the highest tier and score. The input
 * array is never mutated.
 */
export interface BuildTriggerCandidatesInput {
	index: SearchIndex;
	clauses: readonly string[];
	triggerThreshold: number;
	semanticThreshold: number;
	semanticRankings?: readonly (readonly SemanticRanking[])[];
	entries?: ReadonlyMap<string, SkillSearchEntry>;
}

/**
 * Shared production/evaluation orchestration for one cleaned prompt.
 *
 * Runs lexical matching, admits semantic supplements from precomputed
 * per-clause rankings, and returns candidates sorted by source tier. Semantic
 * evaluation stays outside so callers can await the runtime with their own
 * timeout policy.
 */
export function buildTriggerCandidates(input: BuildTriggerCandidatesInput): TriggerCandidate[] {
	const lexical = collectLexicalCandidates(input.index, input.clauses, input.triggerThreshold);
	const semantic = selectSemanticCandidates(
		input.semanticRankings ?? [],
		new Set(lexical.keys()),
		input.semanticThreshold,
		input.entries,
	);
	return rankTriggerCandidates([...lexical.values(), ...semantic]);
}

export function rankTriggerCandidates(candidates: readonly TriggerCandidate[]): TriggerCandidate[] {
	const deduped = new Map<string, TriggerCandidate>();
	for (const candidate of candidates) {
		const existing = deduped.get(candidate.name);
		if (!existing) {
			deduped.set(candidate.name, { ...candidate });
			continue;
		}
		const existingRank = sourceRank(existing.source);
		const candidateRank = sourceRank(candidate.source);
		if (candidateRank < existingRank) {
			deduped.set(candidate.name, { ...candidate });
		} else if (candidateRank === existingRank && candidate.score > existing.score) {
			deduped.set(candidate.name, { ...candidate });
		}
	}
	return [...deduped.values()].sort((a, b) => {
		const rankDiff = sourceRank(a.source) - sourceRank(b.source);
		if (rankDiff !== 0) return rankDiff;
		if (b.score !== a.score) return b.score - a.score;
		return compareNames(a.name, b.name);
	});
}