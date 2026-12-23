import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { SettingsList, type TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, type ConfigFileView, type ConfigWriteResult } from "../src/config.ts";
import { SETTING_DEFINITIONS, type SettingKey } from "../src/config-schema.ts";
import { applyConfigUpdates, planConfigUpdate } from "../src/settings.ts";
import {
	SettingInputSubmenu,
	commitSettingChange,
	formatSettingSetMessage,
	reportConfigReadError,
	runRpcSettings,
	runTuiSettings,
	settingsListThemeFrom,
	type SettingsUiState,
} from "../src/settings-ui.ts";
import type { Config } from "../src/types.ts";

function config(extra: Partial<Config> = {}): Config {
	return { ...DEFAULT_CONFIG, newSkillDefaultPin: "auto", ...extra };
}

function fakeTheme() {
	const fg = vi.fn((color: string, text: string) => `<${color}>${text}`);
	return { theme: { fg } as unknown as Theme, fg };
}

function makeState(
	options: {
		saved?: Config;
		running?: Config;
		view?: ConfigFileView;
	} = {},
) {
	const saved = options.saved ?? config();
	const running = options.running ?? saved;
	let current = saved;
	const notify = vi.fn();
	const updateConfig = vi.fn(
		(key: SettingKey, value: Config[SettingKey]): ConfigWriteResult => {
			const plan = planConfigUpdate(current, key, value);
			if (!plan.ok) throw new Error(plan.error);
			const next = applyConfigUpdates(current, plan.updates);
			current = next;
			return { config: next, updates: plan.updates, changedKeys: plan.changedKeys };
		},
	);
	const markIncompleteNotified = vi.fn();
	const view: ConfigFileView = options.view ?? { status: "ok", config: saved };
	const state: SettingsUiState = {
		getSavedConfigView: vi.fn(() => view),
		getRunningConfig: vi.fn(() => running),
		updateConfig,
		markIncompleteNotified,
		notify,
	};
	return { state, notify, updateConfig, markIncompleteNotified, saved, running };
}

function createRpcContext(
	options: {
		selects?: Array<string | undefined>;
		inputs?: Array<string | undefined>;
	} = {},
) {
	const notify = vi.fn();
	const selectCalls: Array<{ title: string; options: string[] }> = [];
	const inputCalls: Array<{ title: string; placeholder: string | undefined }> = [];
	const selectQueue = [...(options.selects ?? [])];
	const inputQueue = [...(options.inputs ?? [])];
	const select = vi.fn(async (title: string, opts: string[]) => {
		selectCalls.push({ title, options: opts });
		return selectQueue.shift();
	});
	const input = vi.fn(async (title: string, placeholder?: string) => {
		inputCalls.push({ title, placeholder });
		return inputQueue.shift();
	});
	const ctx = {
		hasUI: true,
		mode: "rpc",
		ui: {
			notify,
			select,
			input,
			confirm: vi.fn(),
			custom: vi.fn(),
		},
	} as unknown as ExtensionCommandContext;
	return { ctx, notify, selectCalls, inputCalls, select, input };
}

async function openTui(state: SettingsUiState, view?: ConfigFileView) {
	let component: SettingsList | undefined;
	const tui = { requestRender: vi.fn() } as unknown as TUI;
	const { theme, fg } = fakeTheme();
	const done = vi.fn();
	const notify = vi.fn();
	const select = vi.fn();
	const custom = vi.fn(async (factory: (...args: any[]) => any) => {
		component = factory(tui, theme, {}, done);
		return undefined;
	});
	const ctx = {
		hasUI: true,
		mode: "tui",
		ui: { notify, select, input: vi.fn(), confirm: vi.fn(), custom },
	} as unknown as ExtensionCommandContext;
	const effectiveView = view ?? state.getSavedConfigView();
	await runTuiSettings(ctx, state, effectiveView);
	return { component: component ?? undefined, tui, theme, fg, done, notify, select, custom };
}

function itemOf(list: SettingsList, id: string) {
	const items = (list as unknown as { items: Array<{ id: string; currentValue: string; description?: string }> }).items;
	const item = items.find((candidate) => candidate.id === id);
	if (!item) throw new Error(`missing item ${id}`);
	return item;
}

function submenuOf(list: SettingsList): SettingInputSubmenu {
	const submenu = (list as unknown as { submenuComponent: SettingInputSubmenu | null })
		.submenuComponent;
	if (!submenu) throw new Error("no active submenu");
	return submenu;
}

describe("settingsListThemeFrom", () => {
	it("maps all five theme parts through the supplied theme", () => {
		const { theme, fg } = fakeTheme();
		const listTheme = settingsListThemeFrom(theme);
		expect(listTheme.label("enabled", true)).toBe("<accent>enabled");
		expect(listTheme.label("enabled", false)).toBe("enabled");
		expect(listTheme.value("true", true)).toBe("<accent>true");
		expect(listTheme.value("true", false)).toBe("<muted>true");
		expect(listTheme.description("desc")).toBe("<dim>desc");
		expect(listTheme.cursor).toBe("<accent>→ ");
		expect(listTheme.hint("hint")).toBe("<dim>hint");
		expect(fg).toHaveBeenCalledWith("accent", "→ ");
		expect(fg).toHaveBeenCalledWith("muted", "true");
	});
});

describe("reportConfigReadError", () => {
	it("fails fast with repair guidance only for repair errors", () => {
		const notify = vi.fn();
		expect(
			reportConfigReadError(
				{ status: "error", error: "config.json is not valid JSON: bad", repair: true },
				notify,
			),
		).toBe(true);
		expect(notify.mock.calls).toEqual([
			["config.json is not valid JSON: bad", "error"],
			["Fix or remove config.json, run /reload, and retry /skills.", "warning"],
		]);

		const ioNotify = vi.fn();
		expect(
			reportConfigReadError(
				{ status: "error", error: "Could not read config.json: EACCES", repair: false },
				ioNotify,
			),
		).toBe(true);
		expect(ioNotify.mock.calls).toEqual([
			["Could not read config.json: EACCES", "error"],
		]);
	});

	it("reports warnings once and lets ok/missing pass", () => {
		const notify = vi.fn();
		expect(
			reportConfigReadError(
				{ status: "ok", config: config(), warnings: ["Unknown key."] },
				notify,
			),
		).toBe(false);
		expect(notify.mock.calls).toEqual([["Unknown key.", "warning"]]);

		const quiet = vi.fn();
		expect(reportConfigReadError({ status: "missing", config: config() }, quiet)).toBe(false);
		expect(quiet).not.toHaveBeenCalled();
	});
});

describe("commitSettingChange", () => {
	it("parses, plans and writes a valid value", () => {
		const { state, updateConfig } = makeState();
		const result = commitSettingChange(state, config(), "defaultSkillCount", "5");
		expect(result).toEqual({
			ok: true,
			updates: { defaultSkillCount: 5 },
			changedKeys: ["defaultSkillCount"],
			nextSaved: config({ defaultSkillCount: 5 }),
		});
		expect(updateConfig).toHaveBeenCalledWith("defaultSkillCount", 5);
	});

	it("returns parse and plan errors without writing", () => {
		const { state, updateConfig } = makeState();
		const parseError = commitSettingChange(state, config(), "triggerThreshold", "1.5");
		expect(parseError).toEqual({
			ok: false,
			error:
				'Invalid value "1.5" for triggerThreshold. Expected a number in [0, 1].',
			repair: false,
		});

		const saved = config({ maxSearchResults: 4, maxSearchResultsHardLimit: 4 });
		const planError = commitSettingChange(state, saved, "maxSearchResults", "5");
		expect(planError).toEqual({
			ok: false,
			error:
				'Invalid value "5" for maxSearchResults. Must be <= maxSearchResultsHardLimit (4).',
			repair: false,
		});
		expect(updateConfig).not.toHaveBeenCalled();
	});

	it("reports write failures and the repair flag", () => {
		const { state } = makeState();
		const plain = commitSettingChange(
			{ ...state, updateConfig: vi.fn(() => { throw new Error("disk full"); }) },
			config(),
			"enabled",
			"false",
		);
		expect(plain).toEqual({ ok: false, error: "disk full", repair: false });

		const repair = commitSettingChange(
			{
				...state,
				updateConfig: vi.fn(() => {
					throw new Error("config.json is not valid JSON: Unexpected token");
				}),
			},
			config(),
			"enabled",
			"false",
		);
		expect(repair.ok).toBe(false);
		if (repair.ok) throw new Error("expected failure");
		expect(repair.repair).toBe(true);
	});
});

describe("formatSettingSetMessage", () => {
	it("formats single fields and clamped hard limits", () => {
		const next = config({ maxSearchResults: 4, maxSearchResultsHardLimit: 4 });
		expect(formatSettingSetMessage({ defaultSkillCount: 5 }, config({ defaultSkillCount: 5 }))).toBe(
			"defaultSkillCount set to 5.",
		);
		expect(
			formatSettingSetMessage(
				{ maxSearchResultsHardLimit: 4, maxSearchResults: 4 },
				next,
			),
		).toBe("maxSearchResultsHardLimit set to 4; maxSearchResults clamped to 4.");
	});
});

describe("SettingInputSubmenu", () => {
	it("prefills, focuses, submits valid input and closes on escape", () => {
		const { theme } = fakeTheme();
		const onDone = vi.fn();
		const submenu = new SettingInputSubmenu({
			key: "defaultSkillCount",
			definition: SETTING_DEFINITION("defaultSkillCount"),
			initialRaw: "8",
			getCurrentSaved: () => config(),
			theme,
			onDone,
		});
		const input = (submenu as unknown as { input: { focused: boolean; getValue: () => string } })
			.input;
		expect(input.focused).toBe(true);
		expect(input.getValue()).toBe("8");

		submenu.handleInput("\r");
		expect(onDone).toHaveBeenCalledWith("8");

		onDone.mockClear();
		submenu.handleInput("\u001b");
		expect(onDone).toHaveBeenCalledWith();
	});

	it("shows an error and stays open for invalid input or coupling conflicts", () => {
		const { theme } = fakeTheme();
		const onDone = vi.fn();
		const saved = config({ maxSearchResults: 4, maxSearchResultsHardLimit: 4 });
		const submenu = new SettingInputSubmenu({
			key: "maxSearchResults",
			definition: SETTING_DEFINITION("maxSearchResults"),
			initialRaw: "4",
			getCurrentSaved: () => saved,
			theme,
			onDone,
		});
		const input = (submenu as unknown as { input: { setValue: (value: string) => void } }).input;

		input.setValue("5");
		submenu.handleInput("\r");
		expect(onDone).not.toHaveBeenCalled();
		expect(submenu.render(200).join("\n")).toContain(
			'Invalid value "5" for maxSearchResults. Must be <= maxSearchResultsHardLimit (4).',
		);

		input.setValue("abc");
		submenu.handleInput("\r");
		expect(onDone).not.toHaveBeenCalled();
		expect(submenu.render(200).join("\n")).toContain(
			'Invalid value "abc" for maxSearchResults. Expected an integer >= 1.',
		);

		input.setValue("3");
		submenu.handleInput("\r");
		expect(onDone).toHaveBeenCalledWith("3");
	});

	it("opens modelDir as an empty input when the saved value is null", () => {
		const { theme } = fakeTheme();
		const submenu = new SettingInputSubmenu({
			key: "modelDir",
			definition: SETTING_DEFINITION("modelDir"),
			initialRaw: "",
			getCurrentSaved: () => config({ modelDir: null }),
			theme,
			onDone: vi.fn(),
		});
		expect(
			(submenu as unknown as { input: { getValue: () => string } }).input.getValue(),
		).toBe("");
		expect(submenu.render(80).join("\n")).toContain("Enter to save");
	});
});

function SETTING_DEFINITION(key: SettingKey) {
	const definition = SETTING_DEFINITIONS.find((candidate) => candidate.key === key);
	if (!definition) throw new Error(`missing definition ${key}`);
	return definition;
}


describe("runTuiSettings", () => {
	it("builds 14 ordered items with search enabled and pending descriptions", async () => {
		const saved = config({ defaultSkillCount: 5 });
		const running = config({ defaultSkillCount: 8 });
		const { state, notify } = makeState({ saved, running });
		const opened = await openTui(state);

		const list = opened.component;
		expect(list).toBeDefined();
		if (!list) return;
		const internal = list as unknown as {
			items: Array<{ id: string; label: string; currentValue: string; description?: string }>;
			maxVisible: number;
			searchEnabled: boolean;
		};
		expect(internal.items).toHaveLength(14);
		expect(internal.items[0]?.id).toBe("enabled");
		expect(internal.items[2]?.id).toBe("defaultSkillCount");
		expect(internal.items.every((item) => item.label === item.id)).toBe(true);
		expect(internal.maxVisible).toBe(10);
		expect(internal.searchEnabled).toBe(true);

		const count = internal.items.find((item) => item.id === "defaultSkillCount");
		expect(count?.currentValue).toBe("5");
		expect(count?.description).toContain("Saved 5, active 8, reload pending.");
		const modelDir = internal.items.find((item) => item.id === "modelDir");
		expect(modelDir?.currentValue).toBe("(default)");
		expect(notify).not.toHaveBeenCalled();
	});

	it("cycles boolean and unset policy values and updates pending descriptions in place", async () => {
		const saved = config({ enabled: true, newSkillDefaultPin: null });
		const running = config({ enabled: true, newSkillDefaultPin: null });
		const { state, notify, updateConfig, markIncompleteNotified } = makeState({
			saved,
			running,
		});
		const opened = await openTui(state);
		const list = opened.component!;
		const itemsRef = (list as unknown as { items: Array<{ id: string; description?: string }> })
			.items;

		list.handleInput("\r"); // enabled: true -> false
		expect(updateConfig).toHaveBeenCalledWith("enabled", false);
		expect(itemOf(list, "enabled").currentValue).toBe("false");
		expect(itemOf(list, "enabled").description).toContain(
			"Saved false, active true, reload pending.",
		);
		expect(notify).toHaveBeenCalledWith(
			"enabled set to false. Run /reload to apply the changes.",
			"info",
		);
		expect(
			(list as unknown as { items: Array<{ id: string; description?: string }> }).items,
		).toBe(itemsRef);
		expect(markIncompleteNotified).not.toHaveBeenCalled();

		updateConfig.mockClear();
		notify.mockClear();
		list.selectItem("newSkillDefaultPin");
		list.handleInput("\r"); // (unset) -> auto
		expect(updateConfig).toHaveBeenCalledWith("newSkillDefaultPin", "auto");
		expect(itemOf(list, "newSkillDefaultPin").currentValue).toBe("auto");
		expect(itemOf(list, "newSkillDefaultPin").description).toContain(
			"Saved auto, active (unset), reload pending.",
		);
		expect(notify).toHaveBeenCalledWith(
			"newSkillDefaultPin set to auto. Run /reload to apply the changes.",
			"info",
		);
	});

	it("rolls back the optimistic value when a write fails", async () => {
		const { state } = makeState({ saved: config({ enabled: true }), running: config({ enabled: true }) });
		const failing: SettingsUiState = {
			...state,
			updateConfig: vi.fn(() => {
				throw new Error("disk full");
			}),
		};
		const opened = await openTui(failing);
		const list = opened.component!;
		const invalidate = vi.spyOn(list, "invalidate");

		list.handleInput("\r");
		expect(itemOf(list, "enabled").currentValue).toBe("true");
		expect(invalidate).toHaveBeenCalled();
		expect(opened.tui.requestRender).toHaveBeenCalled();
		expect(failing.notify).toHaveBeenCalledWith(
			"The setting was not saved: disk full",
			"error",
		);

		const repairState: SettingsUiState = {
			...state,
			updateConfig: vi.fn(() => {
				throw new Error("config.json is not valid JSON: Unexpected token");
			}),
		};
		const repairOpened = await openTui(repairState);
		repairOpened.component!.handleInput("\r");
		expect(repairState.notify).toHaveBeenCalledWith(
			"Fix or remove config.json, run /reload, and retry /skills.",
			"warning",
		);
	});

	it("reuses the updated snapshot for subsequent submenu prefills and coupling checks", async () => {
		const saved = config({ maxSearchResults: 8, maxSearchResultsHardLimit: 8 });
		const { state, notify, updateConfig } = makeState({ saved, running: saved });
		const opened = await openTui(state);
		const list = opened.component!;

		list.selectItem("maxSearchResultsHardLimit");
		list.handleInput("\r");
		const submenu = submenuOf(list);
		const input = (submenu as unknown as { input: { getValue: () => string; setValue: (v: string) => void } }).input;
		expect(input.getValue()).toBe("8");
		input.setValue("4");
		submenu.handleInput("\r");

		expect(updateConfig).toHaveBeenCalledWith("maxSearchResultsHardLimit", 4);
		expect(itemOf(list, "maxSearchResultsHardLimit").currentValue).toBe("4");
		expect(itemOf(list, "maxSearchResults").currentValue).toBe("4");
		expect(notify).toHaveBeenCalledWith(
			"maxSearchResultsHardLimit set to 4; maxSearchResults clamped to 4. Run /reload to apply the changes.",
			"info",
		);

		updateConfig.mockClear();
		notify.mockClear();
		list.selectItem("maxSearchResults");
		list.handleInput("\r");
		const second = submenuOf(list);
		const secondInput = (second as unknown as { input: { getValue: () => string; setValue: (v: string) => void } }).input;
		expect(secondInput.getValue()).toBe("4");
		secondInput.setValue("5");
		second.handleInput("\r");
		expect(updateConfig).not.toHaveBeenCalled();
		expect((second as unknown as { error?: string }).error).toBe(
			'Invalid value "5" for maxSearchResults. Must be <= maxSearchResultsHardLimit (4).',
		);
		expect((list as unknown as { submenuComponent: unknown }).submenuComponent).not.toBeNull();
	});

	it("does not open on a corrupt view and reports warnings once on a valid one", async () => {
		const corrupt = makeState();
		const opened = await openTui(corrupt.state, {
			status: "error",
			error: "config.json is not valid JSON: Unexpected token",
			repair: true,
		});
		expect(opened.component).toBeUndefined();
		expect(opened.custom).not.toHaveBeenCalled();
		expect(corrupt.notify.mock.calls).toEqual([
			["config.json is not valid JSON: Unexpected token", "error"],
			["Fix or remove config.json, run /reload, and retry /skills.", "warning"],
		]);

		const io = makeState();
		const ioOpened = await openTui(io.state, {
			status: "error",
			error: "Could not read config.json: EACCES",
			repair: false,
		});
		expect(ioOpened.custom).not.toHaveBeenCalled();
		expect(io.notify.mock.calls).toEqual([
			["Could not read config.json: EACCES", "error"],
		]);

		const warned = makeState();
		await openTui(warned.state, {
			status: "ok",
			config: warned.saved,
			warnings: ["Unknown config.json keys are ignored: x."],
		});
		expect(warned.notify).toHaveBeenCalledTimes(1);
		expect(warned.notify).toHaveBeenCalledWith(
			"Unknown config.json keys are ignored: x.",
			"warning",
		);
	});

	it("opens the settings page when config.json is missing", async () => {
		const missing = makeState();
		const opened = await openTui(missing.state, {
			status: "missing",
			config: missing.saved,
		});
		expect(opened.component).toBeDefined();
		expect(missing.notify).not.toHaveBeenCalled();
	});
});

describe("runRpcSettings", () => {
	it("lists all fields with pending annotations and exits on outer cancel", async () => {
		const saved = config({ defaultSkillCount: 5 });
		const running = config({ defaultSkillCount: 8 });
		const { state } = makeState({ saved, running });
		const rpc = createRpcContext({ selects: [undefined] });
		await runRpcSettings(rpc.ctx, state, { status: "ok", config: saved });
		expect(rpc.selectCalls).toHaveLength(1);
		expect(rpc.selectCalls[0]?.title).toBe("Settings (14)");
		expect(rpc.selectCalls[0]?.options).toHaveLength(14);
		expect(rpc.selectCalls[0]?.options).toContain(
			"defaultSkillCount: 5 (active 8, reload pending.)",
		);
		expect(rpc.inputCalls).toEqual([]);
		expect(rpc.notify).not.toHaveBeenCalled();
	});

	it("asks for a number with current value, range, default and placeholder; empty cancels", async () => {
		const { state } = makeState();
		const rpc = createRpcContext({
			selects: ["defaultSkillCount: 8", undefined],
			inputs: [""],
		});
		await runRpcSettings(rpc.ctx, state, { status: "ok", config: config() });
		expect(rpc.inputCalls).toEqual([
			{
				title: "defaultSkillCount (current 8, range >= 0, default 8)",
				placeholder: "8",
			},
		]);
		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(rpc.notify).not.toHaveBeenCalled();
	});

	it("writes a number and reuses the refreshed snapshot on the next field", async () => {
		const { state, updateConfig, notify } = makeState();
		const rpc = createRpcContext({
			selects: [
				"defaultSkillCount: 8",
				"defaultSkillCount: 5 (active 8, reload pending.)",
				undefined,
			],
			inputs: ["5", "6"],
		});
		await runRpcSettings(rpc.ctx, state, { status: "ok", config: config() });
		expect(updateConfig.mock.calls).toEqual([
			["defaultSkillCount", 5],
			["defaultSkillCount", 6],
		]);
		expect(rpc.inputCalls).toEqual([
			{
				title: "defaultSkillCount (current 8, range >= 0, default 8)",
				placeholder: "8",
			},
			{
				title: "defaultSkillCount (current 5, range >= 0, default 8)",
				placeholder: "5",
			},
		]);
		expect(notify).toHaveBeenCalledWith(
			"defaultSkillCount set to 5. Run /reload to apply the changes.",
			"info",
		);
	});

	it("cycles enum choices and returns to the field list on inner cancel", async () => {
		const { state, updateConfig } = makeState();
		const rpc = createRpcContext({
			selects: ["renderMode: separate", undefined, "renderMode: separate", "takeover", undefined],
		});
		await runRpcSettings(rpc.ctx, state, { status: "ok", config: config() });
		expect(rpc.selectCalls[1]).toEqual({
			title: "renderMode",
			options: ["separate", "takeover"],
		});
		expect(updateConfig).toHaveBeenCalledTimes(1);
		expect(updateConfig).toHaveBeenCalledWith("renderMode", "takeover");
		expect(rpc.selectCalls[0]?.title).toBe("Settings (14)");
	});

	it("handles modelDir with two-step selection and treats empty input as cancel", async () => {
		const { state, updateConfig } = makeState({ saved: config({ modelDir: null }) });
		const rpc = createRpcContext({
			selects: [
				"modelDir: (default)",
				"Set path...",
				"modelDir: (default)",
				"Use default (null)",
				"modelDir: (default)",
				"Set path...",
				undefined,
			],
			inputs: ["", "/models/blink"],
		});
		await runRpcSettings(rpc.ctx, state, { status: "ok", config: config({ modelDir: null }) });
		expect(rpc.selectCalls[1]).toEqual({
			title: "modelDir",
			options: ["Set path...", "Use default (null)"],
		});
		expect(rpc.inputCalls).toEqual([
			{
				title: "modelDir (current (default))",
				placeholder: "",
			},
			{
				title: "modelDir (current (default))",
				placeholder: "",
			},
		]);
		expect(updateConfig.mock.calls).toEqual([
			["modelDir", null],
			["modelDir", "/models/blink"],
		]);
	});

	it("reports a write failure and continues with the field list", async () => {
		const base = makeState();
		const state: SettingsUiState = {
			...base.state,
			updateConfig: vi.fn(() => {
				throw new Error("disk full");
			}),
		};
		const rpc = createRpcContext({
			selects: ["enabled: true", "false", undefined],
		});
		await runRpcSettings(rpc.ctx, state, { status: "ok", config: config() });
		expect(base.notify).toHaveBeenCalledWith(
			"The setting was not saved: disk full",
			"error",
		);
		expect(rpc.selectCalls[0]?.title).toBe("Settings (14)");
		expect(rpc.selectCalls.length).toBe(3);
	});

	it("fails fast on corrupt config and reports warnings once", async () => {
		const { state, notify } = makeState();
		const rpc = createRpcContext();
		await runRpcSettings(rpc.ctx, state, {
			status: "error",
			error: "config.json is not valid JSON: Unexpected token",
			repair: true,
		});
		expect(rpc.select).not.toHaveBeenCalled();
		expect(notify.mock.calls).toEqual([
			["config.json is not valid JSON: Unexpected token", "error"],
			["Fix or remove config.json, run /reload, and retry /skills.", "warning"],
		]);

		const warned = makeState();
		const warnedRpc = createRpcContext({ selects: [undefined] });
		await runRpcSettings(warnedRpc.ctx, warned.state, {
			status: "ok",
			config: warned.saved,
			warnings: ["Unknown config.json keys are ignored: x."],
		});
		expect(warned.notify).toHaveBeenCalledTimes(1);
		expect(warned.notify).toHaveBeenCalledWith(
			"Unknown config.json keys are ignored: x.",
			"warning",
		);
	});
});