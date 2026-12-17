import { describe, expect, it } from "vitest";
import { classify, skillSetFingerprint } from "../src/catalog.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { emptyStore, setPin } from "../src/store.ts";
import type { SkillInfo, StoreData, Tier } from "../src/types.ts";

const day = 24 * 60 * 60 * 1_000;

function skill(name: string, extra: Partial<SkillInfo> = {}): SkillInfo {
	return {
		name,
		description: `Description of ${name}`,
		filePath: `/skills/${name}/SKILL.md`,
		baseDir: `/skills/${name}`,
		disableModelInvocation: false,
		...extra,
	};
}

function storeWith(usage: StoreData["usage"], pins: Record<string, Tier> = {}): StoreData {
	const store = emptyStore();
	store.usage = usage;
	for (const [name, tier] of Object.entries(pins)) {
		store.pins[name] = { tier, updatedAtMs: 0 };
	}
	return store;
}

describe("classify", () => {
	it("places every visible skill in exactly one tier", () => {
		const skills = [skill("a"), skill("b"), skill("c")];
		const result = classify(skills, emptyStore(), DEFAULT_CONFIG, 0);
		const names = [...result.tierByName.keys()].sort();
		expect(names).toEqual(["a", "b", "c"]);
		expect(result.tierByName.get("a")).toBe("default");
		expect(result.tierByName.get("b")).toBe("default");
		expect(result.tierByName.get("c")).toBe("default");
	});

	it("excludes skills that disallow model invocation", () => {
		const skills = [skill("a"), skill("hidden", { disableModelInvocation: true })];
		const result = classify(skills, emptyStore(), DEFAULT_CONFIG, 0);
		expect(result.tierByName.has("hidden")).toBe(false);
		expect(result.deferredNames).not.toContain("hidden");
	});

	it("honours a default pin over the score ranking", () => {
		const skills = [skill("a"), skill("b")];
		const store = storeWith(
			{ a: { useCount: 10, lastUsedAtMs: 0, firstSeenAtMs: 0 } },
			{ b: "default" },
		);
		const result = classify(skills, store, { ...DEFAULT_CONFIG, defaultSkillCount: 1 }, 0);
		expect(result.tierByName.get("b")).toBe("default");
		expect(result.tierByName.get("a")).toBe("deferred");
	});

	it("honours a deferred pin even for the highest scoring skill", () => {
		const skills = [skill("a"), skill("b")];
		const store = storeWith(
			{ a: { useCount: 10, lastUsedAtMs: 0, firstSeenAtMs: 0 } },
			{ a: "deferred" },
		);
		const result = classify(skills, store, DEFAULT_CONFIG, 0);
		expect(result.tierByName.get("a")).toBe("deferred");
	});

	it("keeps at most defaultSkillCount automatically selected skills", () => {
		const skills = [skill("a"), skill("b"), skill("c"), skill("d")];
		const result = classify(skills, emptyStore(), { ...DEFAULT_CONFIG, defaultSkillCount: 2 }, 0);
		expect(result.defaultNames).toHaveLength(2);
		expect(result.deferredNames).toHaveLength(2);
	});

	it("defers everything when defaultSkillCount is zero", () => {
		const skills = [skill("a"), skill("b")];
		const result = classify(skills, emptyStore(), { ...DEFAULT_CONFIG, defaultSkillCount: 0 }, 0);
		expect(result.defaultNames).toHaveLength(0);
		expect(result.deferredNames).toHaveLength(2);
	});

	it("keeps everything default when defaultSkillCount exceeds the skill count", () => {
		const skills = [skill("a"), skill("b")];
		const result = classify(skills, emptyStore(), { ...DEFAULT_CONFIG, defaultSkillCount: 99 }, 0);
		expect(result.deferredNames).toHaveLength(0);
	});

	it("ranks a used skill above a stale unused skill", () => {
		const skills = [skill("used"), skill("stale")];
		const store = storeWith({
			used: { useCount: 3, lastUsedAtMs: 0, firstSeenAtMs: 0 },
			stale: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 0 },
		});
		const result = classify(skills, store, { ...DEFAULT_CONFIG, defaultSkillCount: 1 }, 400 * day);
		expect(result.tierByName.get("used")).toBe("default");
		expect(result.tierByName.get("stale")).toBe("deferred");
	});

	it("breaks score ties by firstSeenAt and then by name", () => {
		const skills = [skill("zeta"), skill("alpha"), skill("mid")];
		const store = storeWith({
			zeta: { useCount: 2, lastUsedAtMs: 0, firstSeenAtMs: 50 },
			alpha: { useCount: 2, lastUsedAtMs: 0, firstSeenAtMs: 10 },
			mid: { useCount: 2, lastUsedAtMs: 0, firstSeenAtMs: 10 },
		});
		const result = classify(skills, store, { ...DEFAULT_CONFIG, defaultSkillCount: 2 }, 0);
		expect(result.defaultNames).toEqual(["alpha", "mid"]);
		expect(result.deferredNames).toEqual(["zeta"]);
	});

	it("produces the same result for the same inputs", () => {
		const skills = [skill("a"), skill("b"), skill("c")];
		const store = storeWith({ a: { useCount: 3, lastUsedAtMs: 0, firstSeenAtMs: 0 } });
		const first = classify(skills, store, DEFAULT_CONFIG, 1234);
		const second = classify(skills, store, DEFAULT_CONFIG, 1234);
		expect([...first.tierByName]).toEqual([...second.tierByName]);
		expect(first.defaultNames).toEqual(second.defaultNames);
	});

	it("ignores a pin for a skill that no longer exists", () => {
		const store = storeWith({}, { ghost: "default" });
		const result = classify([skill("a")], store, DEFAULT_CONFIG, 0);
		expect(result.tierByName.has("ghost")).toBe(false);
	});

	it("treats a pin tombstone as no pin at all", () => {
		const store = storeWith({}, { alpha: "default" });
		const cleared = setPin(store, "alpha", null, 100);
		const result = classify([skill("alpha"), skill("beta")], cleared, DEFAULT_CONFIG, 0);
		expect(result.tierByName.get("alpha")).toBe("default");
		expect(result.defaultNames).toContain("alpha");
	});

	it("gives a tombstoned skill the same tier as a skill that was never pinned", () => {
		const tombstoned = setPin(storeWith({}), "alpha", null, 100);
		const withTombstone = classify([skill("alpha")], tombstoned, DEFAULT_CONFIG, 0);
		const withoutPin = classify([skill("alpha")], storeWith({}), DEFAULT_CONFIG, 0);
		expect(withTombstone.tierByName.get("alpha")).toBe(withoutPin.tierByName.get("alpha"));
		expect(withTombstone.defaultNames).toEqual(withoutPin.defaultNames);
	});

	it("keeps the input discovery order in defaultNames and deferredNames", () => {
		const result = classify(
			[skill("beta"), skill("alpha"), skill("gamma")],
			emptyStore(),
			{ ...DEFAULT_CONFIG, defaultSkillCount: 0 },
			0,
		);
		expect(result.deferredNames).toEqual(["beta", "alpha", "gamma"]);
	});

	it("keeps pinned defaults when pinned defaults exceed the slot count", () => {
		const store = storeWith({}, { beta: "default", gamma: "default" });
		const result = classify(
			[skill("alpha"), skill("beta"), skill("gamma")],
			store,
			{ ...DEFAULT_CONFIG, defaultSkillCount: 1 },
			0,
		);
		expect([...result.tierByName.entries()]).toEqual([
			["alpha", "deferred"],
			["beta", "default"],
			["gamma", "default"],
		]);
	});

	it("keeps pinned defaults when defaultSkillCount is zero", () => {
		const store = storeWith({}, { alpha: "default" });
		const result = classify(
			[skill("alpha"), skill("beta")],
			store,
			{ ...DEFAULT_CONFIG, defaultSkillCount: 0 },
			0,
		);
		expect(result.tierByName.get("alpha")).toBe("default");
		expect(result.tierByName.get("beta")).toBe("deferred");
	});
});

describe("skillSetFingerprint", () => {
	it("is independent of the input order", () => {
		const first = [skill("alpha"), skill("beta", { filePath: "/x/b/SKILL.md" })];
		const second = [...first].reverse();
		expect(skillSetFingerprint(first)).toBe(skillSetFingerprint(second));
	});

	it("changes when the skill set or its paths change", () => {
		const base = [skill("alpha"), skill("beta")];
		expect(skillSetFingerprint([...base, skill("gamma")])).not.toBe(skillSetFingerprint(base));
		expect(
			skillSetFingerprint([skill("alpha"), skill("beta", { filePath: "/moved/b/SKILL.md" })]),
		).not.toBe(skillSetFingerprint(base));
		expect(
			skillSetFingerprint([skill("alpha"), skill("beta", { disableModelInvocation: true })]),
		).not.toBe(skillSetFingerprint(base));
	});

	it("does not change for a description-only edit", () => {
		expect(
			skillSetFingerprint([skill("alpha", { description: "changed" }), skill("beta")]),
		).toBe(skillSetFingerprint([skill("alpha"), skill("beta")]));
	});
});
