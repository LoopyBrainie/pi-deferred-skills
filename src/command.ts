import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Classification } from "./catalog.ts";
import {
	isConfigRepairError,
	type ConfigFileView,
	type ConfigWriteResult,
} from "./config.ts";
import { SETTING_DEFINITIONS, type SettingKey } from "./config-schema.ts";
import {
	overflowWarning,
	planSetup,
	renderSetupGuidance,
	runSetupFlow,
	type SetupState,
} from "./guide.ts";
import { formatAllSettings, formatSettingQuery, isSettingKey } from "./settings.ts";
import {
	commitSettingChange,
	formatSettingSetMessage,
	reportConfigReadError,
	runRpcSettings,
	runTuiSettings,
	type SettingsUiState,
} from "./settings-ui.ts";
import {
	runRpcSkillsMenu,
	runTuiSkillsList,
	type SkillRow,
	type SkillsUiState,
} from "./skills-ui.ts";
import {
	isPinValue,
	PIN_VALUES,
	type Config,
	type PinValue,
	type SkillInfo,
	type StoreData,
} from "./types.ts";

export interface SkillsCommandState {
	visible: SkillInfo[];
	getStore: () => StoreData;
	getConfig: () => Config;
	getSavedConfigView: () => ConfigFileView;
	getRunningConfig: () => Config;
	enabled: boolean;
	isPassthrough: () => boolean;
	isReady: () => boolean;
	getClassification: () => Classification;
	getRows: () => SkillRow[];
	setPins: (entries: ReadonlyArray<{ name: string; pin: PinValue }>) => Promise<void>;
	updateConfig: (key: SettingKey, value: Config[SettingKey]) => ConfigWriteResult;
	latchPassthrough: () => void;
	markIncompleteNotified: () => void;
}

const SUBCOMMANDS = ["list", "pin", "auto", "defer", "show", "setting", "reset"];

const REPAIR_GUIDANCE = "Fix or remove config.json, run /reload, and retry /skills.";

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
				updateConfig: (key, value) => state.updateConfig(key, value),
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

function invalidSettingMessage(argument: string): string {
	const keys = SETTING_DEFINITIONS.map((definition) => definition.key).join(", ");
	return `Invalid setting "${argument}". Valid settings: ${keys}.`;
}

function emitSettingFailure(
	ctx: ExtensionCommandContext,
	result: { error: string; repair: boolean },
): void {
	emit(ctx, `The setting was not saved: ${result.error}`, "error");
	if (result.repair) emit(ctx, REPAIR_GUIDANCE, "warning");
}

async function handleSetting(
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
	argument: string,
	tokenCount: number,
	tokens: readonly string[],
): Promise<void> {
	const view = state.getSavedConfigView();
	const uiState: SettingsUiState = {
		getSavedConfigView: () => state.getSavedConfigView(),
		getRunningConfig: () => state.getRunningConfig(),
		updateConfig: (key, value) => state.updateConfig(key, value),
		markIncompleteNotified: () => state.markIncompleteNotified(),
		notify: (message, level) => emit(ctx, message, level ?? "info"),
	};

	if (view.status === "error") {
		reportConfigReadError(view, uiState.notify);
		return;
	}

	if (tokenCount === 0) {
		if (ctx.mode === "tui") {
			await runTuiSettings(ctx, uiState, view);
			return;
		}
		if (ctx.hasUI) {
			await runRpcSettings(ctx, uiState, view);
			return;
		}
		reportConfigReadError(view, uiState.notify);
		emit(ctx, formatAllSettings(view.config, state.getRunningConfig()), "info");
		return;
	}

	reportConfigReadError(view, uiState.notify);
	const saved = view.config;
	const active = state.getRunningConfig();

	if (tokenCount === 1) {
		if (isPinValue(argument)) {
			const result = commitSettingChange(uiState, saved, "newSkillDefaultPin", argument);
			if (!result.ok) {
				emitSettingFailure(ctx, result);
				return;
			}
			emit(
				ctx,
				`${formatSettingSetMessage(result.updates, result.nextSaved)} Run /reload to apply the changes.`,
				"info",
			);
			return;
		}
		if (isSettingKey(argument)) {
			emit(ctx, formatSettingQuery(argument, saved, active), "info");
			return;
		}
		emit(ctx, invalidSettingMessage(argument), "error");
		return;
	}

	const key = tokens[1] ?? "";
	if (!isSettingKey(key)) {
		emit(ctx, invalidSettingMessage(key), "error");
		return;
	}
	const raw = tokens.slice(2).join(" ").trim();
	const result = commitSettingChange(uiState, saved, key, raw);
	if (!result.ok) {
		emitSettingFailure(ctx, result);
		return;
	}
	emit(
		ctx,
		`${formatSettingSetMessage(result.updates, result.nextSaved)} Run /reload to apply the changes.`,
		"info",
	);
}

async function handleReset(
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
	argument: string,
	tokenCount: number,
): Promise<void> {
	const usage = "Usage: /skills reset <auto|default|deferred>.";
	if (tokenCount > 1 || (tokenCount === 1 && !isPinValue(argument))) {
		emit(ctx, usage, "error");
		return;
	}
	if (tokenCount === 0 && !ctx.hasUI) {
		emit(ctx, usage, "error");
		return;
	}
	if (state.visible.length === 0) {
		emit(ctx, "No visible skills to reset.", "info");
		return;
	}

	let pin: PinValue;
	if (tokenCount === 1) {
		if (!isPinValue(argument)) {
			emit(ctx, usage, "error");
			return;
		}
		pin = argument;
	} else {
		const count = state.visible.length;
		const selected = await ctx.ui.select(
			`Choose a pin for all ${count} visible skills:`,
			[...PIN_VALUES],
		);
		if (selected === undefined || !isPinValue(selected)) return;
		const confirmed = await ctx.ui.confirm(
			"Reset skills",
			`Reset all ${count} visible skills to "${selected}"?`,
		);
		if (!confirmed) return;
		pin = selected;
	}

	try {
		await state.setPins(state.visible.map((skill) => ({ name: skill.name, pin })));
	} catch (error) {
		emit(ctx, `The pin was not saved: ${errorMessage(error)}`, "error");
		return;
	}

	const count = state.visible.length;
	if (pin === "default") {
		const warning = overflowWarning(count, state.getConfig().defaultSkillCount);
		if (warning) emit(ctx, warning, "warning");
	}
	let message = `All ${count} visible skills pinned to ${pin}.`;
	if (state.isPassthrough() && state.isReady()) {
		message += " Run /reload to apply the changes.";
		state.markIncompleteNotified();
	} else if (
		state.isPassthrough() &&
		state.getConfig().newSkillDefaultPin === null
	) {
		message +=
			" Set the default pin for new skills with /skills setting <auto|default|deferred> before /reload.";
	}
	emit(ctx, message, "info");
}

/** Handle the `/skills` command. */
export async function handleSkillsCommand(
	args: string,
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
): Promise<void> {
	const trimmed = args.trim();
	const tokens = trimmed === "" ? [] : trimmed.split(/\s+/);
	const subcommand = tokens[0] ?? "";

	if (!state.enabled && subcommand !== "setting") {
		emit(ctx, "pi-skills-defer is disabled in its configuration.", "warning");
		return;
	}

	if (trimmed === "") {
		await handleNoArgs(ctx, state);
		return;
	}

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
		await handleSetting(ctx, state, argument, tokenCount, tokens);
		return;
	}

	if (subcommand === "reset") {
		await handleReset(ctx, state, argument, tokenCount);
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