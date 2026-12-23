import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { isConfigRepairError, type ConfigWriteResult } from "./config.ts";
import type { SettingKey } from "./config-schema.ts";
import type { Config, PinValue, SkillInfo, StoreData } from "./types.ts";
import { isPinValue, PIN_VALUES } from "./types.ts";

export interface SetupPlan {
	stage: "S1" | "S2" | "S3" | "S4";
	visibleCount: number;
	pinnedVisibleCount: number;
	pinnedDefaultCount: number;
	unpinnedNames: string[];
	ignoredPinNames: string[];
	policy: PinValue | null;
}

export interface SetupState {
	defaultSkillCount: number;
	setPins: (entries: Array<{ name: string; pin: PinValue }>) => Promise<void>;
	updateConfig: (key: SettingKey, value: Config[SettingKey]) => ConfigWriteResult;
	isReady: () => boolean;
	notify: (message: string, level?: "info" | "warning" | "error") => void;
	latchPassthrough: () => void;
	markSetupNotified: () => void;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Classify the setup state from the visible skills, the store and the policy.
 *
 * The branch order is fixed: a ready catalog wins, then a catalog with no
 * policy and no existing pins is a first install (S1), a missing policy with
 * some existing pins is a mixed state (S2), and a configured policy with
 * unpinned skills is S3.
 */
export function planSetup(visible: SkillInfo[], store: StoreData, config: Config): SetupPlan {
	const visibleNames = new Set(visible.map((skill) => skill.name));
	const unpinnedNames: string[] = [];
	let pinnedVisibleCount = 0;
	let pinnedDefaultCount = 0;

	for (const skill of visible) {
		const pin = store.pins[skill.name]?.tier;
		if (!isPinValue(pin)) {
			unpinnedNames.push(skill.name);
			continue;
		}
		pinnedVisibleCount += 1;
		if (pin === "default") pinnedDefaultCount += 1;
	}

	const ignoredPinNames = Object.keys(store.pins)
		.filter((name) => !visibleNames.has(name))
		.sort();
	const policy = config.newSkillDefaultPin;

	let stage: SetupPlan["stage"];
	if (policy !== null && unpinnedNames.length === 0) stage = "S4";
	else if (policy === null && pinnedVisibleCount === 0) stage = "S1";
	else if (policy === null) stage = "S2";
	else stage = "S3";

	return {
		stage,
		visibleCount: visible.length,
		pinnedVisibleCount,
		pinnedDefaultCount,
		unpinnedNames,
		ignoredPinNames,
		policy,
	};
}

/** Text guidance for non-interactive modes that cannot run the setup dialogs. */
export function renderSetupGuidance(plan: SetupPlan, _store: StoreData): string {
	const unpinned = plan.unpinnedNames.length;
	let reason: string;
	if (plan.policy === null) {
		reason =
			unpinned === 0
				? "the default pin for new skills is not set"
				: `the default pin for new skills is not set and ${unpinned} visible skills have no pin`;
	} else {
		reason = `${unpinned} visible skills have no pin`;
	}
	return `pi-skills-defer is not ready: ${reason}. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.`;
}

function cancelSetup(state: SetupState): false {
	state.latchPassthrough();
	state.notify("Setup canceled. No changes were saved.", "warning");
	return false;
}

/** Shared overflow warning for the setup flow and `/skills reset`. */
export function overflowWarning(
	finalDefaultCount: number,
	defaultSkillCount: number,
): string | undefined {
	if (finalDefaultCount > 0 && finalDefaultCount >= defaultSkillCount) {
		return `With ${finalDefaultCount} default-pinned skills, defaultSkillCount (${defaultSkillCount}) leaves no slots for auto skills; all explicit default pins are kept.`;
	}
	return undefined;
}

function notifyOverflow(state: SetupState, finalDefaultCount: number): void {
	const warning = overflowWarning(finalDefaultCount, state.defaultSkillCount);
	if (warning) state.notify(warning, "warning");
}

function finishSetup(state: SetupState, finalDefaultCount: number): true {
	notifyOverflow(state, finalDefaultCount);
	state.notify("Setup saved. Run /reload to apply the changes.", "info");
	state.markSetupNotified();
	state.latchPassthrough();
	return true;
}

async function writePins(
	entries: Array<{ name: string; pin: PinValue }>,
	state: SetupState,
): Promise<boolean> {
	try {
		await state.setPins(entries);
		return true;
	} catch (error) {
		state.latchPassthrough();
		state.notify(`The pin was not saved: ${errorMessage(error)}`, "error");
		return false;
	}
}

async function writeDefaultPolicy(value: PinValue, state: SetupState): Promise<boolean> {
	try {
		state.updateConfig("newSkillDefaultPin", value);
		return true;
	} catch (error) {
		state.latchPassthrough();
		state.notify(`The setting was not saved: ${errorMessage(error)}`, "error");
		if (isConfigRepairError(error)) {
			state.notify("Fix or remove config.json, run /reload, and retry /skills.", "warning");
		}
		return false;
	}
}

const POLICY_OPTIONS = [...PIN_VALUES];

/** Run the interactive setup dialogs for stages S1, S2 and S3. */
export async function runSetupFlow(
	ctx: ExtensionCommandContext,
	state: SetupState,
	plan: SetupPlan,
): Promise<boolean> {
	if (plan.stage === "S4") return false;

	if (plan.stage === "S1") {
		const policyChoice = await ctx.ui.select(
			"Choose the default pin for newly discovered skills:",
			POLICY_OPTIONS,
		);
		if (policyChoice === undefined) return cancelSetup(state);
		if (!isPinValue(policyChoice)) return cancelSetup(state);
		const policy = policyChoice;

		let bulk: PinValue | undefined;
		if (plan.visibleCount > 0) {
			const bulkChoice = await ctx.ui.select(
				`Choose a pin for all ${plan.visibleCount} existing skills:`,
				POLICY_OPTIONS,
			);
			if (bulkChoice === undefined) return cancelSetup(state);
			if (!isPinValue(bulkChoice)) return cancelSetup(state);
			bulk = bulkChoice;
		}

		if (!(await writeDefaultPolicy(policy, state))) return false;
		if (bulk !== undefined) {
			const entries = plan.unpinnedNames.map((name) => ({ name, pin: bulk }));
			if (!(await writePins(entries, state))) return false;
		}

		const finalDefaultCount = bulk === "default" ? plan.visibleCount : 0;
		return finishSetup(state, finalDefaultCount);
	}

	if (plan.stage === "S2") {
		const unpinned = plan.unpinnedNames.length;
		const policyChoice = await ctx.ui.select(
			`Choose the default pin for ${unpinned} unpinned skills (${plan.pinnedVisibleCount} existing pins will be kept):`,
			POLICY_OPTIONS,
		);
		if (policyChoice === undefined) return cancelSetup(state);
		if (!isPinValue(policyChoice)) return cancelSetup(state);
		const policy = policyChoice;

		if (!(await writeDefaultPolicy(policy, state))) return false;
		const entries = plan.unpinnedNames.map((name) => ({ name, pin: policy }));
		if (!(await writePins(entries, state))) return false;

		const finalDefaultCount =
			plan.pinnedDefaultCount + (policy === "default" ? unpinned : 0);
		return finishSetup(state, finalDefaultCount);
	}

	// S3: a policy is configured but some visible skills still lack a pin.
	const policy = plan.policy;
	if (policy === null) return cancelSetup(state);
	const unpinned = plan.unpinnedNames.length;
	const choice = await ctx.ui.select(
		`Default pin is "${policy}". Apply it to ${unpinned} unpinned skills?`,
		["Apply", "Cancel"],
	);
	if (choice === undefined || choice === "Cancel") return cancelSetup(state);

	const entries = plan.unpinnedNames.map((name) => ({ name, pin: policy }));
	if (!(await writePins(entries, state))) return false;

	const finalDefaultCount =
		plan.pinnedDefaultCount + (policy === "default" ? unpinned : 0);
	return finishSetup(state, finalDefaultCount);
}