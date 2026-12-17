import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Classification } from "./catalog.ts";
import { isConfigRepairError } from "./config.ts";
import { planSetup, renderSetupGuidance, runSetupFlow, type SetupState } from "./guide.ts";
import {
	runRpcSkillsMenu,
	runTuiSkillsList,
	type SkillRow,
	type SkillsUiState,
} from "./skills-ui.ts";
import { isPinValue, type Config, type PinValue, type SkillInfo, type StoreData } from "./types.ts";

export interface SkillsCommandState {
	visible: SkillInfo[];
	getStore: () => StoreData;
	getConfig: () => Config;
	enabled: boolean;
	isPassthrough: () => boolean;
	isReady: () => boolean;
	getClassification: () => Classification;
	getRows: () => SkillRow[];
	setPins: (entries: ReadonlyArray<{ name: string; pin: PinValue }>) => Promise<void>;
	setNewSkillDefaultPin: (value: PinValue) => Promise<void>;
	latchPassthrough: () => void;
	markIncompleteNotified: () => void;
}

const SUBCOMMANDS = ["list", "pin", "auto", "defer", "show", "setting"];

const POLICY_OPTIONS = ["auto", "default", "deferred"];

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Report something to the user.
 *
 * In the TUI and in RPC mode `ctx.ui.notify` shows a notification. Where pi
 * injects no UI context the notification would be swallowed, so the message
 * goes to stderr instead: stdout belongs to the assistant answer in print
 * mode and to the event stream in JSON mode.
 */
function emit(
	ctx: ExtensionCommandContext,
	message: string,
	level: "info" | "warning" | "error" = "info",
): void {
	if (ctx.hasUI) {
		ctx.ui.notify(message, level);
		return;
	}
	process.stderr.write(`${message}\n`);
}

function pinLabel(store: StoreData, name: string): string | undefined {
	const tier = store.pins[name]?.tier;
	return isPinValue(tier) ? tier : undefined;
}

function describeSkill(skill: SkillInfo, current: Classification, store: StoreData): string {
	const tier = current.tierByName.get(skill.name) ?? "default";
	const score = current.scores.get(skill.name) ?? 0;
	const pin = pinLabel(store, skill.name) ?? "auto";
	return `${skill.name} — ${tier} · score ${score.toFixed(2)} · pin ${pin}`;
}

function describeCatalog(state: SkillsCommandState): string {
	const classification = state.getClassification();
	const store = state.getStore();
	const lines = state.visible.map((skill) => describeSkill(skill, classification, store));
	return `${classification.defaultNames.length} default / ${classification.deferredNames.length} deferred\n${lines.join("\n")}`;
}

function describePinList(header: string, visible: SkillInfo[], store: StoreData): string {
	if (visible.length === 0) return header;
	const lines = visible.map(
		(skill) => `${skill.name} — pin ${pinLabel(store, skill.name) ?? "unset"}`,
	);
	return `${header}\n${lines.join("\n")}`;
}

async function handleList(ctx: ExtensionCommandContext, state: SkillsCommandState): Promise<void> {
	if (!state.isReady()) {
		const store = state.getStore();
		emit(
			ctx,
			describePinList(`${state.visible.length} skills · not ready`, state.visible, store),
			"info",
		);
		return;
	}

	if (state.isPassthrough()) {
		const store = state.getStore();
		emit(
			ctx,
			describePinList(`${state.visible.length} skills · reload pending`, state.visible, store),
			"info",
		);
		return;
	}

	emit(ctx, describeCatalog(state), "info");
}

async function handleInteractiveList(
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
): Promise<void> {
	if (ctx.hasUI) {
		const uiState: SkillsUiState = {
			rows: () => state.getRows(),
			setPin: async (name, pin) => {
				await state.setPins([{ name, pin }]);
			},
			notify: (message, level) => emit(ctx, message, level ?? "info"),
		};
		if (ctx.mode === "tui") await runTuiSkillsList(ctx, uiState);
		else await runRpcSkillsMenu(ctx, uiState);
		return;
	}

	const classification = state.getClassification();
	emit(
		ctx,
		`${classification.defaultNames.length} default / ${classification.deferredNames.length} deferred`,
		"info",
	);
}

async function handleNoArgs(ctx: ExtensionCommandContext, state: SkillsCommandState): Promise<void> {
	const plan = planSetup(state.visible, state.getStore(), state.getConfig());
	if (plan.stage !== "S4") state.latchPassthrough();

	if (plan.stage !== "S4") {
		if (ctx.hasUI) {
			const setupState: SetupState = {
				defaultSkillCount: state.getConfig().defaultSkillCount,
				setPins: (entries) => state.setPins(entries),
				setNewSkillDefaultPin: (value) => state.setNewSkillDefaultPin(value),
				isReady: state.isReady,
				notify: (message, level) => emit(ctx, message, level ?? "info"),
				latchPassthrough: state.latchPassthrough,
				markSetupNotified: state.markIncompleteNotified,
			};
			await runSetupFlow(ctx, setupState, plan);
		} else {
			emit(ctx, renderSetupGuidance(plan, state.getStore()), "info");
		}
		return;
	}

	if (state.isPassthrough()) {
		state.markIncompleteNotified();
		emit(ctx, "Setup saved. Run /reload to apply the changes.", "info");
		return;
	}

	await handleInteractiveList(ctx, state);
}

async function handleSetting(
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
	argument: string,
	tokenCount: number,
): Promise<void> {
	if (tokenCount > 1) {
		emit(ctx, "Usage: /skills setting <auto|default|deferred>.", "error");
		return;
	}

	let value: PinValue;
	if (tokenCount === 0) {
		if (!ctx.hasUI) {
			const policy = state.getConfig().newSkillDefaultPin;
			emit(
				ctx,
				policy !== null
					? `Current default pin for new skills: ${policy}.`
					: "Current default pin for new skills: unset. Use /skills setting <auto|default|deferred>.",
				"info",
			);
			return;
		}
		const selected = await ctx.ui.select(
			"Choose the default pin for newly discovered skills:",
			POLICY_OPTIONS,
		);
		if (selected === undefined) return;
		value = selected as PinValue;
	} else {
		if (argument !== "auto" && argument !== "default" && argument !== "deferred") {
			emit(ctx, `Invalid default pin "${argument}". Use auto, default, or deferred.`, "error");
			return;
		}
		value = argument;
	}

	try {
		await state.setNewSkillDefaultPin(value);
	} catch (error) {
		emit(ctx, `The setting was not saved: ${errorMessage(error)}`, "error");
		if (isConfigRepairError(error)) {
			emit(ctx, "Fix or remove config.json, run /reload, and retry /skills.", "warning");
		}
		return;
	}

	state.markIncompleteNotified();
	emit(
		ctx,
		`Default pin for new skills set to ${value}. Run /reload to apply the setting.`,
		"info",
	);
}

/** Handle the `/skills` command. */
export async function handleSkillsCommand(
	args: string,
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
): Promise<void> {
	if (!state.enabled) {
		emit(ctx, "pi-skills-defer is disabled in its configuration.", "warning");
		return;
	}

	const trimmed = args.trim();
	if (trimmed === "") {
		await handleNoArgs(ctx, state);
		return;
	}

	const tokens = trimmed.split(/\s+/);
	const subcommand = tokens[0] ?? "";
	const argument = tokens.slice(1).join(" ").trim();
	const tokenCount = tokens.length - 1;

	if (!SUBCOMMANDS.includes(subcommand)) {
		emit(ctx, `Unknown subcommand "${subcommand}".`, "error");
		return;
	}

	if (subcommand === "pin" || subcommand === "auto" || subcommand === "defer") {
		if (tokenCount === 0) {
			emit(ctx, `Usage: /skills ${subcommand} <skill-name>.`, "error");
			return;
		}
		const target = state.visible.find((skill) => skill.name === argument);
		if (!target) {
			emit(ctx, `No skill named "${argument}".`, "error");
			return;
		}
		const pin: PinValue =
			subcommand === "pin" ? "default" : subcommand === "auto" ? "auto" : "deferred";
		try {
			await state.setPins([{ name: target.name, pin }]);
		} catch (error) {
			emit(ctx, `The pin was not saved: ${errorMessage(error)}`, "error");
			return;
		}
		let message = `${target.name} pinned to ${pin}.`;
		if (state.isPassthrough() && state.isReady()) {
			message += " Run /reload to apply the changes.";
			state.markIncompleteNotified();
		}
		emit(ctx, message, "info");
		return;
	}

	if (subcommand === "show") {
		if (tokenCount === 0) {
			emit(ctx, "Usage: /skills show <skill-name>.", "error");
			return;
		}
		const target = state.visible.find((skill) => skill.name === argument);
		if (!target) {
			emit(ctx, `No skill named "${argument}".`, "error");
			return;
		}
		emit(ctx, `${target.name}\n${target.description}\n${target.filePath}`, "info");
		return;
	}

	if (subcommand === "setting") {
		await handleSetting(ctx, state, argument, tokenCount);
		return;
	}

	// `list`
	await handleList(ctx, state);
}

/** Argument completions for the `/skills` command. */
export function completeSkillsCommand(prefix: string): { value: string; label: string }[] | null {
	const filtered = SUBCOMMANDS.filter((option) => option.startsWith(prefix));
	return filtered.length > 0 ? filtered.map((value) => ({ value, label: value })) : null;
}