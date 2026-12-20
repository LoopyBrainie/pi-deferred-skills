import type { SearchHit } from "./search.ts";

/** Trigger tier a candidate came from. */
export type CandidateSource = "l1" | "l2" | "semantic";

/** A search hit tagged with the trigger tier that produced it. */
export interface TieredSearchHit extends SearchHit {
	source: CandidateSource;
}

/** `customType` of the automatic availability-update messages. */
export const AVAILABILITY_UPDATE_TYPE = "pi-skills-defer-availability";

/**
 * APIs whose providers accept mid-conversation system messages as-is.
 *
 * `anthropic-messages` stays out until the payload experiment proves both the
 * outbound shape and cross-turn prefix stability.
 */
export const AVAILABILITY_SYSTEM_UPGRADE_APIS: ReadonlySet<string> = new Set([
	"openai-completions",
	"openai-responses",
]);

/** The slice of a projected session entry `collectSentSkills` reads. */
export type ProjectedEntryLike = {
	messages: readonly unknown[];
	sourceEntry:
		| { type: "custom_message"; customType?: unknown; details?: unknown }
		| {
				type: "message";
				message?: {
					role?: unknown;
					toolName?: unknown;
					isError?: unknown;
					details?: unknown;
				};
		  }
		| { type: string };
};

/** The slice of a custom message the request-time upgrade reads. */
export type AvailabilityMessageLike = {
	role: string;
	customType?: string;
	content?: unknown;
	timestamp: number;
};

/** Replacement produced by the request-time system role mapping. */
export type AvailabilitySystemMessage = {
	role: "system";
	content: string;
	timestamp: number;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

/** Return the array when every element is a string, otherwise `undefined`. */
function readStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	if (!value.every((item) => typeof item === "string")) return undefined;
	return value as string[];
}

/**
 * Rebuild the full-description and name-only sent sets from the model-visible
 * session projection.
 *
 * Projection entries with no messages are omitted by `context_edit` or are
 * state-only; they do not count as sent. Malformed metadata is ignored field
 * by field so one corrupt record cannot hide another.
 */
export function collectSentSkills(projectedEntries: readonly ProjectedEntryLike[]): {
	full: Set<string>;
	nameOnly: Set<string>;
} {
	const full = new Set<string>();
	const nameOnly = new Set<string>();

	if (!Array.isArray(projectedEntries)) return { full, nameOnly };

	for (const entry of projectedEntries) {
		if (!entry || typeof entry !== "object") continue;
		if (!Array.isArray(entry.messages) || entry.messages.length === 0) continue;
		const source = entry.sourceEntry;
		if (!source || typeof source !== "object") continue;

		if (source.type === "custom_message") {
			if (source.customType !== AVAILABILITY_UPDATE_TYPE) continue;
			const details = asRecord(source.details);
			if (!details) continue;
			const fullNames = readStringArray(details.full);
			if (fullNames) {
				for (const name of fullNames) full.add(name);
			}
			const nameOnlyNames = readStringArray(details.nameOnly);
			if (nameOnlyNames) {
				for (const name of nameOnlyNames) nameOnly.add(name);
			}
			continue;
		}

		if (source.type === "message") {
			const message = asRecord(source.message);
			if (!message) continue;
			if (message.role !== "toolResult") continue;
			if (message.toolName !== "skills_search") continue;
			if (message.isError === true) continue;
			const details = asRecord(message.details);
			if (!details || !Array.isArray(details.hits)) continue;
			for (const hit of details.hits) {
				const record = asRecord(hit);
				if (record && typeof record.name === "string") full.add(record.name);
			}
		}
	}

	return { full, nameOnly };
}

function toSearchHit(hit: TieredSearchHit): SearchHit {
	return {
		name: hit.name,
		description: hit.description,
		location: hit.location,
		score: hit.score,
	};
}

/**
 * Assign full-description slots by trigger tier.
 *
 * Lexical candidates (L1/L2) fill the full slots first. A semantic candidate
 * may take a full slot only when the lexical hits leave one free, and at most
 * one semantic candidate does so. The remaining candidates become name-only,
 * subject to the existing dedupe and upgrade rules.
 */
export function selectTieredAvailabilityUpdate(
	candidates: readonly TieredSearchHit[],
	sentFull: ReadonlySet<string>,
	sentNameOnly: ReadonlySet<string>,
	fullLimit: number,
): { full: SearchHit[]; nameOnly: SearchHit[] } {
	const remaining = candidates.filter((hit) => !sentFull.has(hit.name));
	const limit = Number.isFinite(fullLimit) ? Math.max(0, Math.trunc(fullLimit)) : 0;
	const lexical = remaining.filter((hit) => hit.source !== "semantic");
	const semantic = remaining.filter((hit) => hit.source === "semantic");

	const fullLexical = lexical.slice(0, limit);
	const fullSemantic =
		limit - fullLexical.length > 0 && semantic.length > 0 ? semantic.slice(0, 1) : [];
	const full = [...fullLexical, ...fullSemantic];
	const rest = [...lexical.slice(limit), ...semantic.slice(fullSemantic.length)];
	const nameOnly = rest.filter((hit) => !sentNameOnly.has(hit.name));

	return {
		full: full.map(toSearchHit),
		nameOnly: nameOnly.map(toSearchHit),
	};
}

/**
 * Map this extension's custom update messages to `role: "system"` in place.
 *
 * Returns `undefined` when the model is not eligible or nothing matches, so
 * the request path stays untouched. Every other message keeps its identity.
 */
export function upgradeAvailabilityMessages<T extends AvailabilityMessageLike>(
	messages: readonly T[],
	eligible: boolean,
): (T | AvailabilitySystemMessage)[] | undefined {
	if (!eligible) return undefined;
	let changed = false;
	const result: (T | AvailabilitySystemMessage)[] = messages.map((message) => {
		if (
			message.role === "custom" &&
			message.customType === AVAILABILITY_UPDATE_TYPE &&
			typeof message.content === "string"
		) {
			changed = true;
			return {
				role: "system",
				content: message.content,
				timestamp: message.timestamp,
			};
		}
		return message;
	});
	return changed ? result : undefined;
}

/**
 * Decide whether the current model may receive the request-time system
 * role mapping. Structural checks only: no pi runtime or type imports.
 */
export function supportsSystemUpgrade(model: unknown): boolean {
	if (model === undefined || model === null || typeof model !== "object") return false;
	const candidate = model as {
		api?: unknown;
		compat?: { supportsMidConvoSystemMessages?: unknown } | null;
	};
	return (
		candidate.compat?.supportsMidConvoSystemMessages === true &&
		typeof candidate.api === "string" &&
		AVAILABILITY_SYSTEM_UPGRADE_APIS.has(candidate.api)
	);
}