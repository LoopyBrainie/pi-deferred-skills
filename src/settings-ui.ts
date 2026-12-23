import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	Input,
	SettingsList,
	truncateToWidth,
	type Component,
	type SettingItem,
	type SettingsListTheme,
} from "@earendil-works/pi-tui";
import {
	isConfigRepairError,
	type ConfigFileView,
	type ConfigWriteResult,
} from "./config.ts";
import {
	SETTING_DEFINITIONS,
	type ConfigPatch,
	type SettingDefinition,
	type SettingKey,
} from "./config-schema.ts";
import {
	formatSettingDescription,
	formatSettingValue,
	parseSettingInput,
	planConfigUpdate,
} from "./settings.ts";
import type { Config } from "./types.ts";

export type SettingsNotify = (
	message: string,
	level?: "info" | "warning" | "error",
) => void;

export interface SettingsUiState {
	getSavedConfigView: () => ConfigFileView;
	getRunningConfig: () => Config;
	updateConfig: (key: SettingKey, value: Config[SettingKey]) => ConfigWriteResult;
	markIncompleteNotified: () => void;
	notify: SettingsNotify;
}

export type CommitSettingResult =
	| {
			ok: true;
			updates: ConfigPatch;
			changedKeys: SettingKey[];
			nextSaved: Config;
	  }
	| { ok: false; error: string; repair: boolean };

const REPAIR_GUIDANCE = "Fix or remove config.json, run /reload, and retry /skills.";

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Report a config read failure (or a non-blocking warning) and tell the caller
 * whether it should stop.
 */
export function reportConfigReadError(
	view: ConfigFileView,
	notify: SettingsNotify,
): boolean {
	if (view.status === "error") {
		notify(view.error, "error");
		if (view.repair) notify(REPAIR_GUIDANCE, "warning");
		return true;
	}
	if (view.status === "ok" && view.warnings) {
		for (const warning of view.warnings) notify(warning, "warning");
	}
	return false;
}

/** Build the 5-part SettingsList theme from the theme passed to ui.custom. */
export function settingsListThemeFrom(theme: Theme): SettingsListTheme {
	return {
		label: (text, selected) => (selected ? theme.fg("accent", text) : text),
		value: (text, selected) =>
			selected ? theme.fg("accent", text) : theme.fg("muted", text),
		description: (text) => theme.fg("dim", text),
		cursor: theme.fg("accent", "→ "),
		hint: (text) => theme.fg("dim", text),
	};
}

/** Format the success message for one committed setting change. */
export function formatSettingSetMessage(
	updates: ConfigPatch,
	nextSaved: Config,
): string {
	if (
		updates.maxSearchResultsHardLimit !== undefined &&
		updates.maxSearchResults !== undefined
	) {
		return `maxSearchResultsHardLimit set to ${formatSettingValue("maxSearchResultsHardLimit", nextSaved.maxSearchResultsHardLimit)}; maxSearchResults clamped to ${formatSettingValue("maxSearchResults", nextSaved.maxSearchResults)}.`;
	}
	const key = Object.keys(updates)[0] as SettingKey | undefined;
	if (!key) return "";
	return `${key} set to ${formatSettingValue(key, nextSaved[key])}.`;
}

/**
 * Parse, plan and write one setting change.
 *
 * `state.updateConfig` performs the latest-disk replanning and returns the
 * full written config, which becomes the caller's new local snapshot.
 */
export function commitSettingChange(
	state: SettingsUiState,
	currentSaved: Config,
	key: SettingKey,
	rawInput: string,
): CommitSettingResult {
	const parsed = parseSettingInput(key, rawInput);
	if (!parsed.ok) return { ok: false, error: parsed.error, repair: false };
	const plan = planConfigUpdate(currentSaved, key, parsed.value);
	if (!plan.ok) return { ok: false, error: plan.error, repair: false };
	try {
		const result = state.updateConfig(key, parsed.value);
		return {
			ok: true,
			updates: result.updates,
			changedKeys: result.changedKeys,
			nextSaved: result.config,
		};
	} catch (error) {
		return {
			ok: false,
			error: errorMessage(error),
			repair: isConfigRepairError(error),
		};
	}
}

export interface SettingInputSubmenuOptions {
	key: SettingKey;
	definition: SettingDefinition;
	initialRaw: string;
	getCurrentSaved: () => Config;
	theme: Theme;
	onDone: (rawInput?: string) => void;
}

/** Inline text input submenu for numeric and path settings. */
export class SettingInputSubmenu implements Component {
	private readonly key: SettingKey;
	private readonly definition: SettingDefinition;
	private readonly input: Input;
	private readonly getCurrentSaved: () => Config;
	private readonly theme: Theme;
	private readonly onDone: (rawInput?: string) => void;
	private error: string | undefined;

	constructor(options: SettingInputSubmenuOptions) {
		this.key = options.key;
		this.definition = options.definition;
		this.getCurrentSaved = options.getCurrentSaved;
		this.theme = options.theme;
		this.onDone = options.onDone;
		this.input = new Input({ prompt: `${options.key}: ` });
		this.input.setValue(options.initialRaw);
		this.input.focused = true;
		this.input.onSubmit = (value) => {
			const parsed = parseSettingInput(this.key, value);
			if (!parsed.ok) {
				this.error = parsed.error;
				return;
			}
			const plan = planConfigUpdate(this.getCurrentSaved(), this.key, parsed.value);
			if (!plan.ok) {
				this.error = plan.error;
				return;
			}
			this.error = undefined;
			this.onDone(value);
		};
		this.input.onEscape = () => {
			this.onDone();
		};
	}

	handleInput(data: string): void {
		this.error = undefined;
		this.input.handleInput(data);
	}

	invalidate(): void {
		this.input.invalidate();
	}

	render(width: number): readonly string[] {
		const lines: string[] = [];
		lines.push(truncateToWidth(this.theme.fg("accent", this.key), width));
		lines.push(
			truncateToWidth(this.theme.fg("dim", this.definition.description), width),
		);
		lines.push(...this.input.render(width));
		if (this.error) {
			lines.push(truncateToWidth(this.theme.fg("error", this.error), width));
		}
		lines.push(truncateToWidth(this.theme.fg("dim", "  Enter to save · Esc to cancel"), width));
		return lines;
	}
}

function initialRawFor(value: Config[SettingKey]): string {
	return value === null ? "" : String(value);
}

function rangeLabel(definition: SettingDefinition): string {
	if (definition.integer) return `>= ${definition.min ?? 0}`;
	return `${definition.min ?? 0}–${definition.max ?? 1}`;
}

export async function runTuiSettings(
	ctx: ExtensionCommandContext,
	state: SettingsUiState,
	view: ConfigFileView,
): Promise<void> {
	if (reportConfigReadError(view, state.notify)) return;
	if (view.status === "error") return;
	let currentSaved = view.config;
	const active = state.getRunningConfig();

	await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
		const items: SettingItem[] = SETTING_DEFINITIONS.map((definition) => {
			const key = definition.key;
			const item: SettingItem = {
				id: key,
				label: definition.label,
				currentValue: formatSettingValue(key, currentSaved[key]),
				description: formatSettingDescription(definition, currentSaved, active),
			};
			if (definition.kind === "boolean" || definition.kind === "enum") {
				item.values =
					definition.kind === "boolean"
						? ["true", "false"]
						: [...(definition.values ?? [])];
			} else {
				item.submenu = (_currentValue, submenuDone) =>
					new SettingInputSubmenu({
						key,
						definition,
						initialRaw: initialRawFor(currentSaved[key]),
						getCurrentSaved: () => currentSaved,
						theme,
						onDone: (rawInput) => submenuDone(rawInput),
					});
			}
			return item;
		});
		const itemByKey = new Map(items.map((item) => [item.id, item]));
		let list: SettingsList | undefined;

		const onChange = (id: string, newValue: string) => {
			if (!list) return;
			const key = id as SettingKey;
			const oldDisplay = formatSettingValue(key, currentSaved[key]);
			const result = commitSettingChange(state, currentSaved, key, newValue);
			if (!result.ok) {
				list.updateValue(id, oldDisplay);
				list.invalidate();
				tui.requestRender();
				state.notify(`The setting was not saved: ${result.error}`, "error");
				if (result.repair) state.notify(REPAIR_GUIDANCE, "warning");
				return;
			}
			currentSaved = result.nextSaved;
			for (const changedKey of result.changedKeys) {
				list.updateValue(changedKey, formatSettingValue(changedKey, currentSaved[changedKey]));
			}
			for (const definition of SETTING_DEFINITIONS) {
				const item = itemByKey.get(definition.key);
				if (item) {
					item.description = formatSettingDescription(
						definition,
						currentSaved,
						active,
					);
				}
			}
			list.invalidate();
			tui.requestRender();
			state.notify(
				`${formatSettingSetMessage(result.updates, currentSaved)} Run /reload to apply the changes.`,
				"info",
			);
		};

		list = new SettingsList(
			items,
			10,
			settingsListThemeFrom(theme),
			onChange,
			() => done(undefined),
			{ enableSearch: true },
		);
		return list;
	});
}

export async function runRpcSettings(
	ctx: ExtensionCommandContext,
	state: SettingsUiState,
	view: ConfigFileView,
): Promise<void> {
	if (reportConfigReadError(view, state.notify)) return;
	if (view.status === "error") return;
	let currentSaved = view.config;
	const active = state.getRunningConfig();

	for (;;) {
		const labels = SETTING_DEFINITIONS.map((definition) => {
			const key = definition.key;
			const pending =
				currentSaved[key] === active[key]
					? ""
					: ` (active ${formatSettingValue(key, active[key])}, reload pending.)`;
			return `${key}: ${formatSettingValue(key, currentSaved[key])}${pending}`;
		});
		const selected = await ctx.ui.select(
			`Settings (${SETTING_DEFINITIONS.length})`,
			labels,
		);
		if (selected === undefined) return;
		const selectedIndex = labels.indexOf(selected);
		const definition = selectedIndex >= 0 ? SETTING_DEFINITIONS[selectedIndex] : undefined;
		if (!definition) continue;
		const key = definition.key;

		let rawInput: string | undefined;
		if (definition.kind === "boolean" || definition.kind === "enum") {
			const options =
				definition.kind === "boolean"
					? ["true", "false"]
					: [...(definition.values ?? [])];
			const chosen = await ctx.ui.select(key, options);
			if (chosen === undefined) continue;
			rawInput = chosen;
		} else if (key === "modelDir") {
			const mode = await ctx.ui.select("modelDir", [
				"Set path...",
				"Use default (null)",
			]);
			if (mode === undefined) continue;
			if (mode === "Use default (null)") {
				rawInput = "null";
			} else if (mode === "Set path...") {
				const current =
					currentSaved.modelDir === null ? "(default)" : currentSaved.modelDir;
				const input = await ctx.ui.input(
					`modelDir (current ${current})`,
					currentSaved.modelDir ?? "",
				);
				if (input === undefined || input.trim() === "") continue;
				rawInput = input;
			} else {
				continue;
			}
		} else {
			const title = `${key} (current ${formatSettingValue(key, currentSaved[key])}, range ${rangeLabel(definition)}, default ${formatSettingValue(key, definition.default)})`;
			const input = await ctx.ui.input(title, String(currentSaved[key]));
			if (input === undefined || input.trim() === "") continue;
			rawInput = input;
		}

		if (rawInput === undefined) continue;
		const result = commitSettingChange(state, currentSaved, key, rawInput);
		if (!result.ok) {
			state.notify(`The setting was not saved: ${result.error}`, "error");
			if (result.repair) state.notify(REPAIR_GUIDANCE, "warning");
			continue;
		}
		currentSaved = result.nextSaved;
		state.notify(
			`${formatSettingSetMessage(result.updates, currentSaved)} Run /reload to apply the changes.`,
			"info",
		);
	}
}