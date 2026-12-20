import { scoreOf } from "./store.ts";
import { isPinValue, type Config, type SkillInfo, type StoreData, type Tier } from "./types.ts";

export { isPinValue };

export interface Classification {
	/** Skills that keep their full description, in discovery order. */
	defaultNames: string[];
	/** Skills listed by name only, in discovery order. */
	deferredNames: string[];
	/** Tier per visible skill. */
	tierByName: Map<string, Tier>;
	/** Score per visible skill. */
	scores: Map<string, number>;
}

interface Candidate {
	skill: SkillInfo;
	score: number;
}

function compareNames(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/**
 * Split the visible skills into the default and deferred tiers.
 *
 * The result is fully determined by its inputs: the same skill list, store and
 * clock always produce the same tiers in the same order. That determinism is
 * what keeps the rendered prompt section byte-stable between runs.
 */
export function classify(
	skills: SkillInfo[],
	data: StoreData,
	config: Config,
	nowMs: number,
): Classification {
	const visible = skills.filter((skill) => !skill.disableModelInvocation);

	const scores = new Map<string, number>();
	const candidates: Candidate[] = [];
	for (const skill of visible) {
		const score = scoreOf(data.usage[skill.name], nowMs, config);
		scores.set(skill.name, score);
		candidates.push({ skill, score });
	}

	const pinnedDefault = candidates.filter(
		(candidate) => data.pins[candidate.skill.name]?.tier === "default",
	);
	// `auto` pins, missing pins, and invalid pin entries all take part in the
	// automatic ranking, so the pure function stays deterministic for any input.
	const automatic = candidates.filter((candidate) => {
		const pin = data.pins[candidate.skill.name];
		if (!pin) return true;
		return !isPinValue(pin.tier) || pin.tier === "auto";
	});

	automatic.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		const aFirst = data.usage[a.skill.name]?.firstSeenAtMs ?? Number.MAX_SAFE_INTEGER;
		const bFirst = data.usage[b.skill.name]?.firstSeenAtMs ?? Number.MAX_SAFE_INTEGER;
		if (aFirst !== bFirst) return aFirst - bFirst;
		return compareNames(a.skill.name, b.skill.name);
	});

	const chosen = new Set<string>();
	for (const candidate of pinnedDefault) chosen.add(candidate.skill.name);

	let slots = Math.max(0, config.defaultSkillCount - chosen.size);
	for (const candidate of automatic) {
		if (slots <= 0) break;
		chosen.add(candidate.skill.name);
		slots -= 1;
	}

	const tierByName = new Map<string, Tier>();
	const defaultNames: string[] = [];
	const deferredNames: string[] = [];

	// The score ranking only decides which automatic skills get a slot; both
	// lists keep the discovery order pi passed in, which is the order the
	// renderer uses.
	for (const candidate of candidates) {
		const name = candidate.skill.name;
		const pin = data.pins[name];
		const tier: Tier =
			pin?.tier === "default"
				? "default"
				: pin?.tier === "deferred"
					? "deferred"
					: chosen.has(name)
						? "default"
						: "deferred";
		tierByName.set(name, tier);
		if (tier === "default") defaultNames.push(name);
		else deferredNames.push(name);
	}

	return { defaultNames, deferredNames, tierByName, scores };
}

/** Visible skills that have no valid pin, in discovery order. */
export function unpinnedSkills(
	visible: readonly SkillInfo[],
	store: StoreData,
): SkillInfo[] {
	return visible.filter((skill) => !isPinValue(store.pins[skill.name]?.tier));
}

/** True once the extension is enabled, a default policy is set, and every visible skill is pinned. */
export function isCatalogReady(
	config: Config,
	visible: readonly SkillInfo[],
	store: StoreData,
): boolean {
	return (
		config.enabled &&
		config.newSkillDefaultPin !== null &&
		unpinnedSkills(visible, store).length === 0
	);
}

/** Convert pi's skill objects into the subset this extension needs. */
export function toSkillInfos(
	skills: readonly {
		name: string;
		description: string;
		filePath: string;
		baseDir: string;
		disableModelInvocation: boolean;
	}[],
): SkillInfo[] {
	return skills.map((skill) => ({
		name: skill.name,
		description: skill.description,
		filePath: skill.filePath,
		baseDir: skill.baseDir,
		disableModelInvocation: skill.disableModelInvocation,
	}));
}

/** A fingerprint of the skill list, used to detect structural changes between runs. */
export function skillSetFingerprint(skills: SkillInfo[]): string {
	return skills
		.map((skill) => `${skill.name}\u0000${skill.filePath}\u0000${skill.disableModelInvocation ? 1 : 0}`)
		.sort(compareNames)
		.join("\u0001");
}
