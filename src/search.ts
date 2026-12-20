/**
 * A deferred skill as the search engine sees it.
 */
export interface SkillSearchEntry {
	name: string;
	description: string;
	location: string;
	/** Extra phrases from the skill's `triggers` / `aliases` frontmatter. */
	triggers: string[];
}

export interface SearchHit {
	name: string;
	description: string;
	location: string;
	score: number;
}

/** Which path produced a search hit. */
export type SearchSource = "l1" | "l2";

/** A search hit that remembers whether L1 or L2 admitted it. */
export interface DetailedSearchHit extends SearchHit {
	source: SearchSource;
}

export interface SearchIndex {
	entries: Map<string, SkillSearchEntry>;
	/** Tokenised document per skill name. */
	documents: Map<string, string[]>;
	/** Document frequency per token. */
	documentFrequency: Map<string, number>;
	/** Mean document length in tokens. */
	averageLength: number;
	/** Normalised trigger phrases mapped to the skills that declared them. */
	triggerPhrases: Map<string, string[]>;
}

const ASCII_STOPWORDS = new Set([
	"a", "about", "all", "also", "an", "and", "any", "are", "as", "at", "be", "been", "but", "by",
	"can", "do", "does", "for", "from", "has", "have", "how", "if", "in", "into", "is", "it", "its",
	"me", "more", "my", "not", "of", "on", "or", "our", "out", "should", "so", "such", "than",
	"that", "the", "their", "then", "there", "these", "they", "this", "to", "up", "use", "used",
	"using", "was", "we", "were", "what", "when", "where", "which", "while", "who", "will", "with",
	"would", "you", "your",
]);

const CJK_STOPWORDS = new Set([
	"的", "了", "和", "是", "在", "有", "我", "你", "他", "它", "这", "那", "就", "都", "也", "而",
	"及", "与", "等", "被", "把", "给", "对", "从", "到", "为", "以", "其", "之", "或", "但", "因",
	"所", "能", "可", "要", "会", "做", "用", "个", "上", "下", "中", "不", "很", "并", "此",
]);

const CJK_PATTERN = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/;

const TERM_SATURATION_K = 1.2;
const TERM_LENGTH_B = 0.75;

/** Convert full-width characters to their ASCII equivalents. */
function normalizeWidth(text: string): string {
	return text
		.replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
		.replace(/　/g, " ");
}

/** Lower-case, strip punctuation, and collapse whitespace. */
export function normalizePhrase(text: string): string {
	return normalizeWidth(text)
		.toLowerCase()
		.replace(/[^a-z0-9぀-ヿ㐀-䶿一-鿿가-힯]+/g, " ")
		.trim()
		.replace(/\s+/g, " ");
}

/** Drop a trailing plural `s` so `tables` and `table` match. */
function stem(token: string): string {
	if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
		return token.slice(0, -1);
	}
	return token;
}

function pushAsciiTokens(run: string, tokens: string[]): void {
	for (const word of run.split(/[^A-Za-z0-9]+/)) {
		if (!word) continue;
		const lower = word.toLowerCase();
		if (lower.length === 1) {
			// A single letter only survives when it was written in upper case, so
			// acronyms such as `R` or `C` stay searchable while `a` or `i` do not.
			const isUpperCaseLetter = word === word.toUpperCase() && word !== word.toLowerCase();
			if (!isUpperCaseLetter) continue;
		}
		if (ASCII_STOPWORDS.has(lower)) continue;
		tokens.push(stem(lower));
	}
}

function pushCjkTokens(run: string, tokens: string[]): void {
	if (run.length === 1) {
		if (!CJK_STOPWORDS.has(run)) tokens.push(run);
		return;
	}
	for (let index = 0; index < run.length - 1; index += 1) {
		tokens.push(run.slice(index, index + 2));
	}
}

/**
 * Split text into search tokens.
 *
 * ASCII words are lower-cased and stemmed; CJK runs are split into character
 * bigrams, which works for Chinese and Japanese without a dictionary
 * segmenter.
 */
export function tokenize(text: string): string[] {
	const source = normalizeWidth(text);
	const tokens: string[] = [];
	let buffer = "";
	let bufferIsCjk = false;

	const flush = () => {
		if (!buffer) return;
		if (bufferIsCjk) {
			pushCjkTokens(buffer, tokens);
		} else {
			pushAsciiTokens(buffer, tokens);
		}
		buffer = "";
	};

	for (const char of source) {
		const isCjk = CJK_PATTERN.test(char);
		if (buffer && isCjk !== bufferIsCjk) flush();
		bufferIsCjk = isCjk;
		buffer += char;
	}
	flush();

	return tokens;
}

/** Build the in-memory index used by `skills_search`. */
export function buildSearchIndex(entries: SkillSearchEntry[]): SearchIndex {
	const documents = new Map<string, string[]>();
	const documentFrequency = new Map<string, number>();
	const triggerPhrases = new Map<string, string[]>();
	let totalLength = 0;

	for (const entry of entries) {
		const tokens = tokenize(`${entry.name} ${entry.description} ${entry.triggers.join(" ")}`);
		documents.set(entry.name, tokens);
		totalLength += tokens.length;
		for (const token of new Set(tokens)) {
			documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
		}
		for (const trigger of entry.triggers) {
			const phrase = normalizePhrase(trigger);
			if (!phrase) continue;
			const owners = triggerPhrases.get(phrase) ?? [];
			if (!owners.includes(entry.name)) owners.push(entry.name);
			triggerPhrases.set(phrase, owners);
		}
	}

	return {
		entries: new Map(entries.map((entry) => [entry.name, entry])),
		documents,
		documentFrequency,
		averageLength: entries.length === 0 ? 0 : totalLength / entries.length,
		triggerPhrases,
	};
}

function inverseDocumentFrequency(index: SearchIndex, token: string): number {
	const documentCount = index.documents.size;
	const frequency = index.documentFrequency.get(token) ?? 0;
	return Math.log(1 + (documentCount - frequency + 0.5) / (frequency + 0.5));
}

/**
 * Does `haystack` contain `phrase` as a whole phrase?
 *
 * ASCII phrases must land on token boundaries, so the trigger `go` does not
 * match the word `goal`. CJK phrases have no word boundaries and match as a
 * plain substring.
 */
export function containsPhrase(haystack: string, phrase: string): boolean {
	if (!phrase || !haystack) return false;
	if (CJK_PATTERN.test(phrase)) {
		return haystack.includes(phrase);
	}

	let from = 0;
	for (;;) {
		const index = haystack.indexOf(phrase, from);
		if (index === -1) return false;
		const before = index > 0 ? (haystack[index - 1] ?? "") : "";
		const after = haystack[index + phrase.length] ?? "";
		const startsClean = before === "" || !/[a-z0-9]/.test(before);
		const endsClean = after === "" || !/[a-z0-9]/.test(after);
		if (startsClean && endsClean) return true;
		from = index + 1;
	}
}

interface ScoredEntry {
	name: string;
	entry: SkillSearchEntry;
	l1Score: number;
	l2Score: number;
}

interface QueryContext {
	normalizedQuery: string;
	queryTokens: string[];
	totalIdf: number;
}

function buildQueryContext(index: SearchIndex, query: string): QueryContext | undefined {
	const trimmedQuery = query.trim();
	if (!trimmedQuery || index.documents.size === 0) return undefined;
	const queryTokens = [...new Set(tokenize(trimmedQuery))].filter(
		(token) => (index.documentFrequency.get(token) ?? 0) > 0,
	);
	const totalIdf = queryTokens.reduce((sum, token) => sum + inverseDocumentFrequency(index, token), 0);
	return { normalizedQuery: normalizePhrase(trimmedQuery), queryTokens, totalIdf };
}

function scoreEntry(index: SearchIndex, context: QueryContext, name: string, tokens: string[]): ScoredEntry | undefined {
	const entry = index.entries.get(name);
	if (!entry) return undefined;

	// L1 is evaluated before token gating: a short or stopword-only query still
	// matches an exact trigger or the skill's own name.
	let l1Score = 0;
	if (context.normalizedQuery) {
		const normalizedName = normalizePhrase(name);
		if (normalizedName && containsPhrase(context.normalizedQuery, normalizedName)) {
			l1Score = 0.9;
		}
		for (const [phrase, owners] of index.triggerPhrases) {
			if (owners.includes(name) && containsPhrase(context.normalizedQuery, phrase)) {
				l1Score = 1;
				break;
			}
		}
	}

	let l2Score = 0;
	if (context.queryTokens.length > 0 && context.totalIdf > 0) {
		const frequencies = new Map<string, number>();
		for (const token of tokens) {
			frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
		}

		let matchedIdf = 0;
		let saturationSum = 0;
		let matchedCount = 0;
		const lengthNorm =
			index.averageLength > 0
				? 1 - TERM_LENGTH_B + (TERM_LENGTH_B * tokens.length) / index.averageLength
				: 1;
		for (const token of context.queryTokens) {
			const frequency = frequencies.get(token);
			if (!frequency) continue;
			const idf = inverseDocumentFrequency(index, token);
			matchedIdf += idf;
			saturationSum += frequency / (frequency + TERM_SATURATION_K * lengthNorm);
			matchedCount += 1;
		}
		if (matchedCount > 0) {
			const coverage = matchedIdf / context.totalIdf;
			const saturation = saturationSum / matchedCount;
			l2Score = coverage * (0.5 + 0.5 * saturation);
		}
	}

	return { name, entry, l1Score, l2Score };
}

function scoreIndex(index: SearchIndex, query: string): ScoredEntry[] {
	const context = buildQueryContext(index, query);
	if (!context) return [];
	const scored: ScoredEntry[] = [];
	for (const [name, tokens] of index.documents) {
		const result = scoreEntry(index, context, name, tokens);
		if (result) scored.push(result);
	}
	return scored;
}

function compareNames(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/**
 * Search the deferred skills for the ones that best match a query.
 *
 * The score combines how much of the query's information mass the document
 * covers with how saturated the matched terms are, so a document that mentions
 * every query term outranks one that mentions a single term. An exact trigger
 * phrase or the skill's own name is treated as a strong, explicit match.
 */
export function searchSkills(
	index: SearchIndex,
	query: string,
	limit: number,
	threshold: number,
): SearchHit[] {
	const hits: SearchHit[] = [];
	for (const scored of scoreIndex(index, query)) {
		// Exact trigger/name hits bypass the relevance threshold; the threshold
		// only filters L2-only matches.
		if (scored.l1Score === 0 && scored.l2Score < threshold) continue;
		const score = Math.max(scored.l2Score, scored.l1Score);
		hits.push({
			name: scored.name,
			description: scored.entry.description,
			location: scored.entry.location,
			score,
		});
	}

	hits.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return compareNames(a.name, b.name);
	});
	return hits.slice(0, Math.max(0, limit));
}

/**
 * Like `searchSkills`, but each hit records whether L1 or L2 admitted it.
 *
 * L1 hits keep their explicit score (trigger 1.0, name 0.9) and bypass the
 * threshold; L2-only hits must reach `threshold`. Hits are ordered by source
 * tier first, then score and name.
 */
export function searchSkillsDetailed(
	index: SearchIndex,
	query: string,
	limit: number,
	threshold: number,
): DetailedSearchHit[] {
	const sourceRank = (source: SearchSource): number => (source === "l1" ? 0 : 1);
	const hits: DetailedSearchHit[] = [];
	for (const scored of scoreIndex(index, query)) {
		if (scored.l1Score > 0) {
			hits.push({
				name: scored.name,
				description: scored.entry.description,
				location: scored.entry.location,
				score: scored.l1Score,
				source: "l1",
			});
		} else if (scored.l2Score >= threshold) {
			hits.push({
				name: scored.name,
				description: scored.entry.description,
				location: scored.entry.location,
				score: scored.l2Score,
				source: "l2",
			});
		}
	}

	hits.sort((a, b) => {
		const rankDiff = sourceRank(a.source) - sourceRank(b.source);
		if (rankDiff !== 0) return rankDiff;
		if (b.score !== a.score) return b.score - a.score;
		return compareNames(a.name, b.name);
	});
	return hits.slice(0, Math.max(0, limit));
}
