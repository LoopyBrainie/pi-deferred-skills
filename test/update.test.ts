import { describe, expect, it } from "vitest";
import type { SearchHit } from "../src/search.ts";
import type { ProjectedEntryLike } from "../src/update.ts";
import {
	AVAILABILITY_SYSTEM_UPGRADE_APIS,
	AVAILABILITY_UPDATE_TYPE,
	collectSentSkills,
	selectAvailabilityUpdate,
	supportsSystemUpgrade,
	upgradeAvailabilityMessages,
} from "../src/update.ts";

function hit(name: string, score = 1): SearchHit {
	return {
		name,
		description: `Description of ${name}`,
		location: `/skills/${name}/SKILL.md`,
		score,
	};
}

function customEntry(details: unknown, customType = AVAILABILITY_UPDATE_TYPE) {
	return {
		messages: [{ role: "custom", customType, content: "update" }],
		sourceEntry: { type: "custom_message", customType, details },
	};
}

function toolEntry(
	details: unknown,
	overrides: Record<string, unknown> = {},
): ProjectedEntryLike {
	return {
		messages: [{ role: "toolResult" }],
		sourceEntry: {
			type: "message",
			message: {
				role: "toolResult",
				toolName: "skills_search",
				isError: false,
				details,
				...overrides,
			},
		} as ProjectedEntryLike["sourceEntry"],
	};
}

describe("collectSentSkills", () => {
	it("collects full and name-only names from own custom messages", () => {
		const sent = collectSentSkills([
			customEntry({ full: ["alpha", "beta"], nameOnly: ["gamma"] }),
			customEntry({ full: ["delta"], nameOnly: ["epsilon", "zeta"] }),
		]);
		expect(sent.full).toEqual(new Set(["alpha", "beta", "delta"]));
		expect(sent.nameOnly).toEqual(new Set(["gamma", "epsilon", "zeta"]));
	});

	it("ignores custom messages from other extensions", () => {
		const sent = collectSentSkills([
			customEntry({ full: ["alpha"], nameOnly: ["beta"] }, "other-extension"),
		]);
		expect(sent.full.size).toBe(0);
		expect(sent.nameOnly.size).toBe(0);
	});

	it("validates full and nameOnly independently", () => {
		const sent = collectSentSkills([
			customEntry({ full: "alpha", nameOnly: ["beta"] }),
			customEntry({ full: ["gamma", 1], nameOnly: ["delta"] }),
			customEntry({ full: ["epsilon"], nameOnly: {} }),
			customEntry({ full: null }),
			customEntry(null),
			customEntry("not an object"),
		]);
		expect(sent.full).toEqual(new Set(["epsilon"]));
		expect(sent.nameOnly).toEqual(new Set(["beta", "delta"]));
	});

	it("skips projected entries with no model-visible messages", () => {
		const deleted = customEntry({ full: ["alpha"] });
		deleted.messages = [];
		const stateOnly = {
			messages: [],
			sourceEntry: { type: "custom", customType: AVAILABILITY_UPDATE_TYPE, data: {} },
		};
		const replaced = customEntry({ full: ["beta"] });
		const sent = collectSentSkills([
			deleted,
			stateOnly,
			replaced,
			{
				messages: [{ role: "user" }],
				sourceEntry: { type: "message", message: { role: "user" } },
			},
		]);
		expect(sent.full).toEqual(new Set(["beta"]));
	});

	it("collects skills_search tool results whether isError is false or missing", () => {
		const missing = toolEntry({ hits: [{ name: "gamma" }] }, { isError: undefined });
		const sent = collectSentSkills([
			toolEntry({ hits: [{ name: "alpha" }, { name: "beta" }] }),
			missing,
		]);
		expect(sent.full).toEqual(new Set(["alpha", "beta", "gamma"]));
	});

	it("ignores failed or malformed search results without throwing", () => {
		const sent = collectSentSkills([
			toolEntry({ hits: [{ name: "alpha" }] }, { isError: true }),
			toolEntry({ hits: [{ name: "beta" }] }, { toolName: "read" }),
			toolEntry({ hits: [{ name: "gamma" }] }, { role: "assistant" }),
			toolEntry(null),
			toolEntry("details"),
			toolEntry({ hits: "nope" }),
			toolEntry({ hits: [null, "x", 4, { name: 2 }, { name: "delta" }] }),
		]);
		expect(sent.full).toEqual(new Set(["delta"]));
	});

	it("merges multiple tool results and does not mutate the input", () => {
		const entries = [
			toolEntry({ hits: [{ name: "alpha" }] }),
			toolEntry({ hits: [{ name: "beta" }, { name: "alpha" }] }),
		];
		const snapshot = JSON.stringify(entries);
		const sent = collectSentSkills(entries);
		expect(sent.full).toEqual(new Set(["alpha", "beta"]));
		expect(JSON.stringify(entries)).toBe(snapshot);
	});

	it("ignores a malformed projection container", () => {
		expect(collectSentSkills(null as never)).toEqual({
			full: new Set(),
			nameOnly: new Set(),
		});
	});
});

describe("selectAvailabilityUpdate", () => {
	it("filters sent full skills before filling the full slots", () => {
		const hits = [hit("alpha"), hit("beta"), hit("gamma"), hit("delta")];
		const result = selectAvailabilityUpdate(hits, new Set(["alpha", "gamma"]), new Set(), 2);
		expect(result.full.map((entry) => entry.name)).toEqual(["beta", "delta"]);
		expect(result.nameOnly).toEqual([]);
	});

	it("does not repeat name-only entries but promotes them to full when slotted", () => {
		const hits = [hit("alpha"), hit("beta"), hit("gamma")];
		const result = selectAvailabilityUpdate(hits, new Set(["alpha"]), new Set(["beta"]), 1);
		expect(result.full.map((entry) => entry.name)).toEqual(["beta"]);
		expect(result.nameOnly.map((entry) => entry.name)).toEqual(["gamma"]);

		const promotion = selectAvailabilityUpdate(
			[hit("beta"), hit("gamma")],
			new Set(["alpha"]),
			new Set(["beta"]),
			1,
		);
		expect(promotion.full.map((entry) => entry.name)).toEqual(["beta"]);
		expect(promotion.nameOnly.map((entry) => entry.name)).toEqual(["gamma"]);
	});

	it("keeps hit order for both groups", () => {
		const hits = [hit("a"), hit("b"), hit("c"), hit("d"), hit("e")];
		const result = selectAvailabilityUpdate(hits, new Set(), new Set(["c"]), 2);
		expect(result.full.map((entry) => entry.name)).toEqual(["a", "b"]);
		expect(result.nameOnly.map((entry) => entry.name)).toEqual(["d", "e"]);
	});

	it("treats zero, negative and non-finite limits as no full slots", () => {
		const hits = [hit("alpha"), hit("beta")];
		for (const limit of [0, -1, -99, Number.NaN, Number.NEGATIVE_INFINITY]) {
			const result = selectAvailabilityUpdate(hits, new Set(), new Set(), limit);
			expect(result.full).toEqual([]);
			expect(result.nameOnly.map((entry) => entry.name)).toEqual(["alpha", "beta"]);
		}
	});

	it("allows a limit larger than the hit count", () => {
		const result = selectAvailabilityUpdate([hit("alpha")], new Set(), new Set(), 10);
		expect(result.full.map((entry) => entry.name)).toEqual(["alpha"]);
		expect(result.nameOnly).toEqual([]);
	});

	it("returns empty groups when everything was sent or already listed", () => {
		const hits = [hit("alpha"), hit("beta")];
		expect(
			selectAvailabilityUpdate(hits, new Set(["alpha", "beta"]), new Set(["beta"]), 3),
		).toEqual({ full: [], nameOnly: [] });
		expect(
			selectAvailabilityUpdate(hits, new Set(["alpha"]), new Set(["beta"]), 0),
		).toEqual({ full: [], nameOnly: [] });
	});
});

describe("upgradeAvailabilityMessages", () => {
	const update = {
		role: "custom",
		customType: AVAILABILITY_UPDATE_TYPE,
		content: "<system-availability-update>x</system-availability-update>",
		timestamp: 123,
	};

	it("maps own custom messages to system while keeping other messages unchanged", () => {
		const lead = { role: "system", content: "base", timestamp: 1 };
		const user = { role: "user", content: "hi", timestamp: 2 };
		const other = { role: "custom", customType: "other", content: "x", timestamp: 3 };
		const binary = { role: "custom", customType: AVAILABILITY_UPDATE_TYPE, content: [], timestamp: 4 };
		const messages = [lead, user, update, other, binary];
		const result = upgradeAvailabilityMessages(messages, true);
		expect(result).toBeDefined();
		expect(result).toEqual([
			lead,
			user,
			{ role: "system", content: update.content, timestamp: 123 },
			other,
			binary,
		]);
		expect(result![0]).toBe(lead);
		expect(result![1]).toBe(user);
		expect(result![3]).toBe(other);
		expect(result![4]).toBe(binary);
	});

	it("copies the timestamp from the original message", () => {
		const result = upgradeAvailabilityMessages([{ ...update, timestamp: 777 }], true);
		expect(result?.[0]).toEqual({ role: "system", content: update.content, timestamp: 777 });
	});

	it("returns undefined when ineligible, unmatched or already upgraded", () => {
		expect(upgradeAvailabilityMessages([update], false)).toBeUndefined();
		expect(upgradeAvailabilityMessages([{ role: "user", content: "x", timestamp: 1 }], true)).toBeUndefined();
		const upgraded = upgradeAvailabilityMessages([update], true);
		expect(upgraded).toBeDefined();
		expect(upgradeAvailabilityMessages(upgraded as never, true)).toBeUndefined();
	});

	it("is idempotent after a repeated pass does not match", () => {
		const first = upgradeAvailabilityMessages([update], true);
		const second = upgradeAvailabilityMessages([update], true);
		expect(second).toEqual(first);
	});
});

describe("supportsSystemUpgrade", () => {
	it("accepts whitelisted APIs with the compat flag", () => {
		expect(AVAILABILITY_SYSTEM_UPGRADE_APIS.has("openai-completions")).toBe(true);
		expect(AVAILABILITY_SYSTEM_UPGRADE_APIS.has("openai-responses")).toBe(true);
		expect(
			supportsSystemUpgrade({
				api: "openai-completions",
				compat: { supportsMidConvoSystemMessages: true },
			}),
		).toBe(true);
		expect(
			supportsSystemUpgrade({
				api: "openai-responses",
				compat: { supportsMidConvoSystemMessages: true },
			}),
		).toBe(true);
	});

	it("rejects missing models, missing flags, false flags and non-whitelisted APIs", () => {
		expect(supportsSystemUpgrade(undefined)).toBe(false);
		expect(supportsSystemUpgrade(null)).toBe(false);
		expect(supportsSystemUpgrade("model")).toBe(false);
		expect(supportsSystemUpgrade({ api: "openai-completions" })).toBe(false);
		expect(supportsSystemUpgrade({ api: "openai-completions", compat: null })).toBe(false);
		expect(
			supportsSystemUpgrade({
				api: "openai-completions",
				compat: { supportsMidConvoSystemMessages: false },
			}),
		).toBe(false);
		expect(
			supportsSystemUpgrade({
				api: "anthropic-messages",
				compat: { supportsMidConvoSystemMessages: true },
			}),
		).toBe(false);
		expect(
			supportsSystemUpgrade({
				api: 42,
				compat: { supportsMidConvoSystemMessages: true },
			}),
		).toBe(false);
	});
});