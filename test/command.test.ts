import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { completeSkillsCommand, handleSkillsCommand, type SkillsCommandState } from "../src/command.ts";
import type { Classification } from "../src/catalog.ts";
import { DEFAULT_CONFIG, type ConfigFileView, type ConfigWriteResult } from "../src/config.ts";
import type { ConfigPatch, SettingKey } from "../src/config-schema.ts";
import { SETTING_DEFINITIONS } from "../src/config-schema.ts";
import { formatAllSettings, formatSettingQuery } from "../src/settings.ts";
import { emptyStore, setPins } from "../src/store.ts";
import type { Config, PinValue, SkillInfo, StoreData } from "../src/types.ts";

const visible: SkillInfo[] = [
	{
		name: "alpha",
		description: "Extract text and tables from PDF files.",
		filePath: "/skills/alpha/SKILL.md",
		baseDir: "/skills/alpha",
		disableModelInvocation: false,
	},
	{
		name: "beta",
		description: "Convert spreadsheets between CSV and other formats.",
		filePath: "/skills/beta/SKILL.md",
		baseDir: "/skills/beta",
		disableModelInvocation: false,
	},
];

const classification: Classification = {
	defaultNames: ["alpha"],
	deferredNames: ["beta"],
	tierByName: new Map([
		["alpha", "default"],
		["beta", "deferred"],
	]),
	scores: new Map([
		["alpha", 1.5],
		["beta", 0.25],
	]),
};

function pinnedStore(): StoreData {
	return setPins(
		emptyStore(),
		[
			{ name: "alpha", pin: "auto" },
			{ name: "beta", pin: "default" },
		],
		1,
	);
}

function baseConfig(extra: Partial<Config> = {}): Config {
	return { ...DEFAULT_CONFIG, newSkillDefaultPin: "auto", ...extra };
}

function makeState(overrides: Partial<SkillsCommandState> = {}) {
	const state: SkillsCommandState = {
		visible,
		getStore: vi.fn(() => pinnedStore()),
		getConfig: vi.fn(() => baseConfig()),
		getSavedConfigView: vi.fn<() => ConfigFileView>(() => ({
			status: "ok",
			config: baseConfig(),
		})),
		getRunningConfig: vi.fn(() => baseConfig()),
		enabled: true,
		isPassthrough: vi.fn(() => false),
		isReady: vi.fn(() => true),
		getClassification: vi.fn(() => classification),
		getRows: vi.fn(() => []),
		setPins: vi.fn(async () => {}),
		updateConfig: vi.fn(
			(key: SettingKey, value: Config[SettingKey]): ConfigWriteResult => ({
				config: { ...baseConfig(), [key]: value } as Config,
				updates: { [key]: value } as ConfigPatch,
				changedKeys: [key],
			}),
		),
		latchPassthrough: vi.fn(),
		markIncompleteNotified: vi.fn(),
		...overrides,
	};
	return state;
}

function createContext(
	options: {
		hasUI?: boolean;
		mode?: "tui" | "rpc" | "print" | "json";
		selects?: Array<string | undefined>;
		inputs?: Array<string | undefined>;
		confirms?: boolean[];
		customResult?: unknown;
	} = {},
) {
	const notify = vi.fn();
	const selectCalls: Array<{ title: string; options: string[] }> = [];
	const inputCalls: Array<{ title: string; placeholder: string | undefined }> = [];
	const confirmCalls: Array<{ title: string; message: string }> = [];
	const selectQueue = [...(options.selects ?? [])];
	const inputQueue = [...(options.inputs ?? [])];
	const confirmQueue = [...(options.confirms ?? [])];
	const select = vi.fn(async (title: string, opts: string[]) => {
		selectCalls.push({ title, options: opts });
		return selectQueue.shift();
	});
	const input = vi.fn(async (title: string, placeholder?: string) => {
		inputCalls.push({ title, placeholder });
		return inputQueue.shift();
	});
	const confirm = vi.fn(async (title: string, message: string) => {
		confirmCalls.push({ title, message });
		return confirmQueue.length > 0 ? (confirmQueue.shift() ?? true) : true;
	});
	const custom = vi.fn(async () => options.customResult);
	const hasUI = options.hasUI ?? false;
	const ctx = {
		hasUI,
		mode: options.mode ?? (hasUI ? "rpc" : "print"),
		ui: { notify, select, input, confirm, custom },
	} as unknown as ExtensionCommandContext;
	return {
		ctx,
		notify,
		selectCalls,
		inputCalls,
		confirmCalls,
		confirm,
		select,
		input,
		custom,
	};
}

/** Record what reaches the two output streams without hiding it from the reporter. */
function captureStreams() {
	const stderrWrite = process.stderr.write.bind(process.stderr);
	const stdoutWrite = process.stdout.write.bind(process.stdout);
	const stderr: string[] = [];
	const stdout: string[] = [];
	const stderrSpy = vi
		.spyOn(process.stderr, "write")
		.mockImplementation(((chunk: string | Uint8Array) => {
			stderr.push(String(chunk));
			return stderrWrite(chunk);
		}) as typeof process.stderr.write);
	const stdoutSpy = vi
		.spyOn(process.stdout, "write")
		.mockImplementation(((chunk: string | Uint8Array) => {
			stdout.push(String(chunk));
			return stdoutWrite(chunk);
		}) as typeof process.stdout.write);
	return { stderr, stdout, restore: () => void (stderrSpy.mockRestore(), stdoutSpy.mockRestore()) };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("command: output channel", () => {
	it("uses the UI notification when pi provides one", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const streams = captureStreams();

		await handleSkillsCommand("list", ctx, makeState());

		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify.mock.calls[0]?.[1]).toBe("info");
		expect(String(notify.mock.calls[0]?.[0])).toContain("alpha — default · score 1.50 · pin auto");
		expect(streams.stderr).toEqual([]);
		expect(streams.stdout).toEqual([]);
		streams.restore();
	});

	it("writes to stderr when pi provides no UI, and never to stdout", async () => {
		const { ctx, notify } = createContext({ hasUI: false });
		const streams = captureStreams();

		await handleSkillsCommand("list", ctx, makeState());

		expect(notify).not.toHaveBeenCalled();
		expect(streams.stderr.join("")).toContain("alpha — default");
		expect(streams.stdout).toEqual([]);
		streams.restore();
	});

	it("reports failures on stderr when pi provides no UI", async () => {
		const { ctx, notify } = createContext({ hasUI: false });
		const streams = captureStreams();

		await handleSkillsCommand("pin missing-skill", ctx, makeState());

		expect(notify).not.toHaveBeenCalled();
		expect(streams.stderr.join("")).toContain('No skill named "missing-skill".');
		expect(streams.stdout).toEqual([]);
		streams.restore();
	});
});

describe("command: disabled and unknown subcommands", () => {
	it("returns the disabled warning before any other routing or validation", async () => {
		for (const args of [
			"",
			"list",
			"pin alpha",
			"auto alpha",
			"defer alpha",
			"show alpha",
			"reset",
			"reset auto",
			"bogus",
		]) {
			const { ctx, notify, select, custom, confirm } = createContext({ hasUI: true });
			const state = makeState({ enabled: false });

			await handleSkillsCommand(args, ctx, state);

			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify).toHaveBeenCalledWith("pi-skills-defer is disabled in its configuration.", "warning");
			expect(state.setPins).not.toHaveBeenCalled();
			expect(state.updateConfig).not.toHaveBeenCalled();
			expect(state.getClassification).not.toHaveBeenCalled();
			expect(select).not.toHaveBeenCalled();
			expect(confirm).not.toHaveBeenCalled();
			expect(custom).not.toHaveBeenCalled();
		}
	});

	it("still allows /skills setting while disabled", async () => {
		const streams = captureStreams();
		const { ctx, notify } = createContext({ hasUI: false });
		const state = makeState({ enabled: false });
		await handleSkillsCommand("setting defaultSkillCount 5", ctx, state);
		streams.restore();
		expect(state.updateConfig).toHaveBeenCalledWith("defaultSkillCount", 5);
		expect(notify).not.toHaveBeenCalled();
		expect(streams.stderr.join("")).toContain(
			"defaultSkillCount set to 5. Run /reload to apply the changes.",
		);
		expect(streams.stdout).toEqual([]);
	});

	it("reports an unknown subcommand", async () => {
		for (const overrides of [
			{},
			{ isReady: vi.fn(() => false) },
			{ isPassthrough: vi.fn(() => true) },
		]) {
			const { ctx, notify } = createContext({ hasUI: true });
			await handleSkillsCommand("bogus", ctx, makeState(overrides));
			expect(notify).toHaveBeenCalledWith('Unknown subcommand "bogus".', "error");
		}
	});
});

describe("command: pin, auto and defer", () => {
	it("requires a skill name", async () => {
		for (const subcommand of ["pin", "auto", "defer"]) {
			const { ctx, notify } = createContext({ hasUI: true });
			await handleSkillsCommand(subcommand, ctx, makeState());
			expect(notify).toHaveBeenCalledWith(`Usage: /skills ${subcommand} <skill-name>.`, "error");
		}
	});

	it("rejects an unknown skill", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState();
		await handleSkillsCommand("pin missing", ctx, state);
		expect(notify).toHaveBeenCalledWith('No skill named "missing".', "error");
		expect(state.setPins).not.toHaveBeenCalled();
	});

	it("writes the matching pin value and reports success", async () => {
		const cases: Array<[string, PinValue]> = [
			["pin alpha", "default"],
			["auto alpha", "auto"],
			["defer alpha", "deferred"],
		];
		for (const [args, pin] of cases) {
			const { ctx, notify } = createContext({ hasUI: true });
			const state = makeState();
			await handleSkillsCommand(args, ctx, state);
			expect(state.setPins).toHaveBeenCalledWith([{ name: "alpha", pin }]);
			expect(notify).toHaveBeenCalledWith(`alpha pinned to ${pin}.`, "info");
		}
	});

	it("joins multi-word skill names", async () => {
		const multi: SkillInfo[] = [
			{ ...visible[0]!, name: "my skill" },
		];
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({ visible: multi });
		await handleSkillsCommand("auto my skill", ctx, state);
		expect(state.setPins).toHaveBeenCalledWith([{ name: "my skill", pin: "auto" }]);
		expect(notify).toHaveBeenCalledWith("my skill pinned to auto.", "info");
	});

	it("appends the reload hint when the write makes the catalog ready in a passthrough instance", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			isPassthrough: vi.fn(() => true),
			isReady: vi.fn(() => true),
		});
		await handleSkillsCommand("auto alpha", ctx, state);
		expect(notify).toHaveBeenCalledWith(
			"alpha pinned to auto. Run /reload to apply the changes.",
			"info",
		);
		expect(state.markIncompleteNotified).toHaveBeenCalled();
	});

	it("does not append the reload hint while the catalog is still not ready", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			isPassthrough: vi.fn(() => true),
			isReady: vi.fn(() => false),
		});
		await handleSkillsCommand("auto alpha", ctx, state);
		expect(notify).toHaveBeenCalledWith("alpha pinned to auto.", "info");
		expect(state.markIncompleteNotified).not.toHaveBeenCalled();
	});

	it("reports a pin that could not be saved and does not claim success", async () => {
		const { ctx, notify } = createContext({ hasUI: false });
		const streams = captureStreams();
		const state = makeState({
			setPins: vi.fn(async () => {
				throw new Error("disk full");
			}),
		});

		await handleSkillsCommand("pin alpha", ctx, state);

		expect(notify).not.toHaveBeenCalled();
		const output = streams.stderr.join("");
		expect(output).toContain("The pin was not saved: disk full");
		expect(output).not.toContain("alpha pinned to default");
		expect(state.markIncompleteNotified).not.toHaveBeenCalled();
		streams.restore();
	});
});

describe("command: show", () => {
	it("requires a skill name", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		await handleSkillsCommand("show", ctx, makeState());
		expect(notify).toHaveBeenCalledWith("Usage: /skills show <skill-name>.", "error");
	});

	it("rejects an unknown skill", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		await handleSkillsCommand("show missing", ctx, makeState());
		expect(notify).toHaveBeenCalledWith('No skill named "missing".', "error");
	});

	it("works in ready-active, not-ready and passthrough states", async () => {
		for (const overrides of [
			{},
			{ isReady: vi.fn(() => false) },
			{ isPassthrough: vi.fn(() => true) },
		]) {
			const { ctx, notify } = createContext({ hasUI: true });
			const state = makeState(overrides);
			await handleSkillsCommand("show alpha", ctx, state);
			expect(notify).toHaveBeenCalledWith(
				"alpha\nExtract text and tables from PDF files.\n/skills/alpha/SKILL.md",
				"info",
			);
			expect(state.getClassification).not.toHaveBeenCalled();
			expect(state.setPins).not.toHaveBeenCalled();
		}
	});
});

describe("command: setting", () => {
	const validKeys = SETTING_DEFINITIONS.map((definition) => definition.key).join(", ");
	const invalidMessage = (value: string) =>
		`Invalid setting "${value}". Valid settings: ${validKeys}.`;

	it("prints all 14 saved values with pending annotations in non-UI mode", async () => {
		const saved = baseConfig({ defaultSkillCount: 5 });
		const running = baseConfig();
		const { ctx, notify } = createContext({ hasUI: false });
		const streams = captureStreams();
		const state = makeState({
			getSavedConfigView: vi.fn(() => ({ status: "ok" as const, config: saved })),
			getRunningConfig: vi.fn(() => running),
		});
		await handleSkillsCommand("setting", ctx, state);
		expect(streams.stderr.join("")).toBe(`${formatAllSettings(saved, running)}\n`);
		expect(streams.stderr.join("")).toContain(
			"defaultSkillCount = 5 (active 8, reload pending.)",
		);
		expect(streams.stdout).toEqual([]);
		expect(notify).not.toHaveBeenCalled();
	});

	it("routes zero-argument setting to the TUI and RPC menus", async () => {
		const tui = createContext({ hasUI: true, mode: "tui" });
		const tuiState = makeState();
		await handleSkillsCommand("setting", tui.ctx, tuiState);
		expect(tui.custom).toHaveBeenCalledTimes(1);
		expect(tui.select).not.toHaveBeenCalled();

		const rpc = createContext({ hasUI: true, mode: "rpc" });
		const rpcState = makeState();
		await handleSkillsCommand("setting", rpc.ctx, rpcState);
		expect(rpc.selectCalls[0]?.title).toBe("Settings (14)");
		expect(rpc.selectCalls[0]?.options).toHaveLength(14);
		expect(rpc.selectCalls[0]?.options[0]).toBe("enabled: true");
	});

	it("shows pending fields in the RPC field list", async () => {
		const saved = baseConfig({ defaultSkillCount: 5 });
		const running = baseConfig();
		const { ctx, selectCalls } = createContext({ hasUI: true, mode: "rpc" });
		const state = makeState({
			getSavedConfigView: vi.fn(() => ({ status: "ok" as const, config: saved })),
			getRunningConfig: vi.fn(() => running),
		});
		await handleSkillsCommand("setting", ctx, state);
		expect(selectCalls[0]?.options).toContain(
			"defaultSkillCount: 5 (active 8, reload pending.)",
		);
	});

	it("keeps the legacy one-argument policy syntax", async () => {
		for (const value of ["auto", "default", "deferred"] as const) {
			const { ctx, notify } = createContext({ hasUI: true });
			const state = makeState();
			await handleSkillsCommand(`setting ${value}`, ctx, state);
			expect(state.updateConfig).toHaveBeenCalledWith("newSkillDefaultPin", value);
			expect(notify).toHaveBeenCalledWith(
				`newSkillDefaultPin set to ${value}. Run /reload to apply the changes.`,
				"info",
			);
		}
	});

	it("queries one valid setting key with its range and pending value", async () => {
		const saved = baseConfig({ defaultSkillCount: 5 });
		const running = baseConfig();
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			getSavedConfigView: vi.fn(() => ({ status: "ok" as const, config: saved })),
			getRunningConfig: vi.fn(() => running),
		});
		await handleSkillsCommand("setting defaultSkillCount", ctx, state);
		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(
			formatSettingQuery("defaultSkillCount", saved, running),
			"info",
		);
	});

	it("rejects an unknown single setting name", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState();
		await handleSkillsCommand("setting bogus", ctx, state);
		expect(notify).toHaveBeenCalledWith(invalidMessage("bogus"), "error");
		expect(state.updateConfig).not.toHaveBeenCalled();
	});

	it("writes arbitrary fields including paths with spaces and null", async () => {
		const cases: Array<[string, SettingKey, Config[SettingKey], string]> = [
			["setting defaultSkillCount 5", "defaultSkillCount", 5, "defaultSkillCount set to 5."],
			[
				"setting modelDir /models/my models",
				"modelDir",
				"/models/my models",
				"modelDir set to /models/my models.",
			],
			["setting modelDir null", "modelDir", null, "modelDir set to (default)."],
		];
		for (const [args, key, value, setMessage] of cases) {
			const { ctx, notify } = createContext({ hasUI: true });
			const state = makeState();
			await handleSkillsCommand(args, ctx, state);
			expect(state.updateConfig).toHaveBeenCalledWith(key, value);
			expect(notify).toHaveBeenCalledWith(
				`${setMessage} Run /reload to apply the changes.`,
				"info",
			);
		}
	});

	it("rejects invalid keys and values without writing", async () => {
		const keyCase = createContext({ hasUI: true });
		const keyState = makeState();
		await handleSkillsCommand("setting bogus 5", keyCase.ctx, keyState);
		expect(keyCase.notify).toHaveBeenCalledWith(invalidMessage("bogus"), "error");
		expect(keyState.updateConfig).not.toHaveBeenCalled();

		const nullPin = createContext({ hasUI: true });
		const pinState = makeState();
		await handleSkillsCommand("setting newSkillDefaultPin null", nullPin.ctx, pinState);
		expect(nullPin.notify).toHaveBeenCalledWith(
			'The setting was not saved: Invalid value "null" for newSkillDefaultPin. Expected one of: auto, default, deferred.',
			"error",
		);
		expect(pinState.updateConfig).not.toHaveBeenCalled();

		const threshold = createContext({ hasUI: true });
		const thresholdState = makeState();
		await handleSkillsCommand("setting triggerThreshold 1.5", threshold.ctx, thresholdState);
		expect(threshold.notify).toHaveBeenCalledWith(
			'The setting was not saved: Invalid value "1.5" for triggerThreshold. Expected a number in [0, 1].',
			"error",
		);
		expect(thresholdState.updateConfig).not.toHaveBeenCalled();
	});

	it("reports the clamped maxSearchResults when the hard limit is lowered", async () => {
		const saved = baseConfig({ maxSearchResults: 8, maxSearchResultsHardLimit: 8 });
		const next = baseConfig({ maxSearchResults: 4, maxSearchResultsHardLimit: 4 });
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			getSavedConfigView: vi.fn(() => ({ status: "ok" as const, config: saved })),
			getRunningConfig: vi.fn(() => saved),
			updateConfig: vi.fn(() => ({
				config: next,
				updates: { maxSearchResultsHardLimit: 4, maxSearchResults: 4 },
				changedKeys: ["maxSearchResultsHardLimit", "maxSearchResults"] as SettingKey[],
			})),
		});
		await handleSkillsCommand("setting maxSearchResultsHardLimit 4", ctx, state);
		expect(state.updateConfig).toHaveBeenCalledWith("maxSearchResultsHardLimit", 4);
		expect(notify).toHaveBeenCalledWith(
			"maxSearchResultsHardLimit set to 4; maxSearchResults clamped to 4. Run /reload to apply the changes.",
			"info",
		);
	});

	it("reports a config failure without claiming success", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			updateConfig: vi.fn(() => {
				throw new Error("disk full");
			}),
		});
		await handleSkillsCommand("setting auto", ctx, state);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith("The setting was not saved: disk full", "error");
		expect(state.markIncompleteNotified).not.toHaveBeenCalled();
	});

	it("adds the repair guidance for a corrupt or foreign config on write", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			updateConfig: vi.fn(() => {
				throw new Error("config.json is not valid JSON: Unexpected token");
			}),
		});
		await handleSkillsCommand("setting auto", ctx, state);
		expect(notify.mock.calls).toEqual([
			[
				"The setting was not saved: config.json is not valid JSON: Unexpected token",
				"error",
			],
			["Fix or remove config.json, run /reload, and retry /skills.", "warning"],
		]);
	});

	it("fails fast on a corrupt saved config instead of showing defaults", async () => {
		const corrupt: ConfigFileView = {
			status: "error",
			error: "config.json is not valid JSON: Unexpected token",
			repair: true,
		};
		const nonUi = createContext({ hasUI: false });
		const streams = captureStreams();
		const nonUiState = makeState({
			getSavedConfigView: vi.fn(() => corrupt),
		});
		await handleSkillsCommand("setting", nonUi.ctx, nonUiState);
		const output = streams.stderr.join("");
		expect(output).toContain("config.json is not valid JSON: Unexpected token");
		expect(output).toContain("Fix or remove config.json, run /reload, and retry /skills.");
		expect(output).not.toContain("enabled =");
		expect(streams.stdout).toEqual([]);
		streams.restore();

		const ui = createContext({ hasUI: true, mode: "tui" });
		const uiState = makeState({ getSavedConfigView: vi.fn(() => corrupt) });
		await handleSkillsCommand("setting", ui.ctx, uiState);
		expect(ui.custom).not.toHaveBeenCalled();
		expect(ui.notify.mock.calls).toEqual([
			["config.json is not valid JSON: Unexpected token", "error"],
			["Fix or remove config.json, run /reload, and retry /skills.", "warning"],
		]);

		const io = createContext({ hasUI: false });
		const streamsIo = captureStreams();
		await handleSkillsCommand(
			"setting auto",
			io.ctx,
			makeState({
				getSavedConfigView: vi.fn(() => ({
					status: "error" as const,
					error: "Could not read config.json: EACCES",
					repair: false,
				})),
			}),
		);
		expect(streamsIo.stderr.join("")).toBe("Could not read config.json: EACCES\n");
		streamsIo.restore();
	});

	it("surfaces read warnings once before the non-UI listing", async () => {
		const { ctx } = createContext({ hasUI: false });
		const streams = captureStreams();
		await handleSkillsCommand(
			"setting",
			ctx,
			makeState({
				getSavedConfigView: vi.fn(() => ({
					status: "ok" as const,
					config: baseConfig(),
					warnings: ["Unknown config.json keys are ignored: somethingElse."],
				})),
			}),
		);
		const lines = streams.stderr.join("").split("\n");
		expect(lines[0]).toBe("Unknown config.json keys are ignored: somethingElse.");
		expect(lines).toHaveLength(16);
		streams.restore();
	});
});

describe("command: reset", () => {
	it("requires an explicit pin in non-UI mode and rejects invalid or extra arguments", async () => {
		for (const args of ["reset", "reset bogus", "reset auto extra"]) {
			const { ctx, notify } = createContext({ hasUI: false });
			const streams = captureStreams();
			const state = makeState();
			await handleSkillsCommand(args, ctx, state);
			expect(streams.stderr.join("")).toBe("Usage: /skills reset <auto|default|deferred>.\n");
			expect(streams.stdout).toEqual([]);
			expect(notify).not.toHaveBeenCalled();
			expect(state.setPins).not.toHaveBeenCalled();
			streams.restore();
		}
	});

	it("reports no visible skills before opening dialogs or writing", async () => {
		const empty = createContext({ hasUI: true });
		const emptyState = makeState({ visible: [] });
		await handleSkillsCommand("reset", empty.ctx, emptyState);
		expect(empty.notify).toHaveBeenCalledWith("No visible skills to reset.", "info");
		expect(empty.select).not.toHaveBeenCalled();
		expect(empty.confirm).not.toHaveBeenCalled();
		expect(emptyState.setPins).not.toHaveBeenCalled();

		const explicit = createContext({ hasUI: false });
		const streams = captureStreams();
		const explicitState = makeState({ visible: [] });
		await handleSkillsCommand("reset auto", explicit.ctx, explicitState);
		expect(streams.stderr.join("")).toBe("No visible skills to reset.\n");
		expect(explicitState.setPins).not.toHaveBeenCalled();
		streams.restore();
	});

	it("treats an explicit pin as confirmation and batches only visible skills", async () => {
		const { ctx, notify, select, confirm } = createContext({ hasUI: true });
		const state = makeState();
		await handleSkillsCommand("reset deferred", ctx, state);
		expect(select).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();
		expect(state.setPins).toHaveBeenCalledWith([
			{ name: "alpha", pin: "deferred" },
			{ name: "beta", pin: "deferred" },
		]);
		expect(notify).toHaveBeenCalledWith("All 2 visible skills pinned to deferred.", "info");
	});

	it("asks for a pin and confirms before resetting without arguments", async () => {
		const { ctx, notify, selectCalls, confirmCalls } = createContext({
			hasUI: true,
			selects: ["deferred"],
			confirms: [true],
		});
		const state = makeState();
		await handleSkillsCommand("reset", ctx, state);
		expect(selectCalls).toEqual([
			{
				title: "Choose a pin for all 2 visible skills:",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(confirmCalls).toEqual([
			{ title: "Reset skills", message: 'Reset all 2 visible skills to "deferred"?' },
		]);
		expect(state.setPins).toHaveBeenCalledWith([
			{ name: "alpha", pin: "deferred" },
			{ name: "beta", pin: "deferred" },
		]);
		expect(notify).toHaveBeenCalledWith("All 2 visible skills pinned to deferred.", "info");
	});

	it("does not write when the pin dialog is cancelled", async () => {
		const { ctx, select, confirm } = createContext({
			hasUI: true,
			selects: [undefined],
		});
		const state = makeState();
		await handleSkillsCommand("reset", ctx, state);
		expect(select).toHaveBeenCalledTimes(1);
		expect(confirm).not.toHaveBeenCalled();
		expect(state.setPins).not.toHaveBeenCalled();
	});

	it("rejects an invalid pin returned by the host dialog", async () => {
		const { ctx, confirm } = createContext({
			hasUI: true,
			selects: ["bogus"],
		});
		const state = makeState();
		await handleSkillsCommand("reset", ctx, state);
		expect(confirm).not.toHaveBeenCalled();
		expect(state.setPins).not.toHaveBeenCalled();
	});

	it("does not write when the confirmation is declined or cancelled", async () => {
		const { ctx } = createContext({
			hasUI: true,
			selects: ["default"],
			confirms: [false],
		});
		const state = makeState();
		await handleSkillsCommand("reset", ctx, state);
		expect(state.setPins).not.toHaveBeenCalled();
	});

	it("reports a batch write failure without claiming success", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			setPins: vi.fn(async () => {
				throw new Error("disk full");
			}),
		});
		await handleSkillsCommand("reset auto", ctx, state);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith("The pin was not saved: disk full", "error");
		expect(state.markIncompleteNotified).not.toHaveBeenCalled();
	});

	it("warns when default pins exhaust the budget", async () => {
		const warning = createContext({ hasUI: true });
		await handleSkillsCommand(
			"reset default",
			warning.ctx,
			makeState({ getConfig: vi.fn(() => baseConfig({ defaultSkillCount: 2 })) }),
		);
		expect(warning.notify.mock.calls).toEqual([
			[
				"With 2 default-pinned skills, defaultSkillCount (2) leaves no slots for auto skills; all explicit default pins are kept.",
				"warning",
			],
			["All 2 visible skills pinned to default.", "info"],
		]);

		const noWarning = createContext({ hasUI: true });
		await handleSkillsCommand(
			"reset default",
			noWarning.ctx,
			makeState({ getConfig: vi.fn(() => baseConfig({ defaultSkillCount: 3 })) }),
		);
		expect(noWarning.notify).toHaveBeenCalledTimes(1);
		expect(noWarning.notify).toHaveBeenCalledWith(
			"All 2 visible skills pinned to default.",
			"info",
		);
	});

	it("appends the reload hint for a passthrough instance that becomes ready", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			isPassthrough: vi.fn(() => true),
			isReady: vi.fn(() => true),
		});
		await handleSkillsCommand("reset auto", ctx, state);
		expect(notify).toHaveBeenCalledWith(
			"All 2 visible skills pinned to auto. Run /reload to apply the changes.",
			"info",
		);
		expect(state.markIncompleteNotified).toHaveBeenCalled();
	});

	it("prompts for the default policy when it is still unset", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			isPassthrough: vi.fn(() => true),
			isReady: vi.fn(() => false),
			getConfig: vi.fn(() => baseConfig({ newSkillDefaultPin: null })),
		});
		await handleSkillsCommand("reset auto", ctx, state);
		expect(notify).toHaveBeenCalledWith(
			"All 2 visible skills pinned to auto. Set the default pin for new skills with /skills setting <auto|default|deferred> before /reload.",
			"info",
		);
		expect(state.markIncompleteNotified).not.toHaveBeenCalled();
	});

	it("runs in S1, S2, S3 and ready states without extra suffixes when not passthrough", async () => {
		for (const overrides of [
			{ isReady: vi.fn(() => false) },
			{ isReady: vi.fn(() => true) },
		]) {
			const { ctx, notify } = createContext({ hasUI: true });
			const state = makeState(overrides);
			await handleSkillsCommand("reset auto", ctx, state);
			expect(notify).toHaveBeenCalledWith("All 2 visible skills pinned to auto.", "info");
			expect(state.markIncompleteNotified).not.toHaveBeenCalled();
		}
	});
});

describe("command: list", () => {
	it("shows the not ready diagnostic without classifying", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const store = setPins(emptyStore(), [{ name: "alpha", pin: "auto" }], 1);
		const state = makeState({
			getStore: vi.fn(() => store),
			isReady: vi.fn(() => false),
		});

		await handleSkillsCommand("list", ctx, state);

		expect(notify).toHaveBeenCalledWith(
			"2 skills · not ready\nalpha — pin auto\nbeta — pin unset",
			"info",
		);
		expect(state.getClassification).not.toHaveBeenCalled();
	});

	it("shows only the header when there are no visible skills", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			visible: [],
			isReady: vi.fn(() => false),
		});
		await handleSkillsCommand("list", ctx, state);
		expect(notify).toHaveBeenCalledWith("0 skills · not ready", "info");
	});

	it("shows the reload pending diagnostic without classifying", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({ isPassthrough: vi.fn(() => true) });

		await handleSkillsCommand("list", ctx, state);

		expect(notify).toHaveBeenCalledWith(
			"2 skills · reload pending\nalpha — pin auto\nbeta — pin default",
			"info",
		);
		expect(state.getClassification).not.toHaveBeenCalled();
	});

	it("shows the full classification when ready and active", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState();

		await handleSkillsCommand("list", ctx, state);

		expect(notify).toHaveBeenCalledWith(
			"1 default / 1 deferred\nalpha — default · score 1.50 · pin auto\nbeta — deferred · score 0.25 · pin default",
			"info",
		);
		expect(state.getClassification).toHaveBeenCalled();
	});
});

describe("command: no-argument routing", () => {
	it("prints the non-UI guidance for each not-ready reason and latches passthrough", async () => {
		const cases: Array<{
			store: StoreData;
			config: Config;
			expected: string;
		}> = [
			{
				store: pinnedStore(),
				config: baseConfig({ newSkillDefaultPin: null }),
				expected:
					"pi-skills-defer is not ready: the default pin for new skills is not set. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
			},
			{
				store: emptyStore(),
				config: baseConfig(),
				expected:
					"pi-skills-defer is not ready: 2 visible skills have no pin. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
			},
			{
				store: emptyStore(),
				config: baseConfig({ newSkillDefaultPin: null }),
				expected:
					"pi-skills-defer is not ready: the default pin for new skills is not set and 2 visible skills have no pin. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
			},
		];

		for (const testCase of cases) {
			const { ctx, notify } = createContext({ hasUI: false });
			const streams = captureStreams();
			const state = makeState({
				getStore: vi.fn(() => testCase.store),
				getConfig: vi.fn(() => testCase.config),
				isReady: vi.fn(() => false),
			});

			await handleSkillsCommand("", ctx, state);

			expect(streams.stderr.join("")).toBe(`${testCase.expected}\n`);
			expect(streams.stdout).toEqual([]);
			expect(notify).not.toHaveBeenCalled();
			expect(state.latchPassthrough).toHaveBeenCalled();
			expect(state.getClassification).not.toHaveBeenCalled();
			streams.restore();
		}
	});

	it("runs the interactive setup flow in UI mode", async () => {
		const { ctx, notify, selectCalls } = createContext({
			hasUI: true,
			selects: ["auto", "default"],
		});
		const state = makeState({
			getStore: vi.fn(() => emptyStore()),
			getConfig: vi.fn(() => baseConfig({ newSkillDefaultPin: null })),
			isReady: vi.fn(() => false),
		});

		await handleSkillsCommand("", ctx, state);

		expect(selectCalls).toEqual([
			{
				title: "Choose the default pin for newly discovered skills:",
				options: ["auto", "default", "deferred"],
			},
			{
				title: "Choose a pin for all 2 existing skills:",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(state.updateConfig).toHaveBeenCalledWith("newSkillDefaultPin", "auto");
		expect(state.setPins).toHaveBeenCalledWith([
			{ name: "alpha", pin: "default" },
			{ name: "beta", pin: "default" },
		]);
		expect(state.markIncompleteNotified).toHaveBeenCalled();
		expect(state.latchPassthrough).toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(
			"Setup saved. Run /reload to apply the changes.",
			"info",
		);
	});

	it("runs the S3 apply flow in UI mode", async () => {
		const { ctx, notify } = createContext({ hasUI: true, selects: ["Apply"] });
		const state = makeState({
			getStore: vi.fn(() => emptyStore()),
			getConfig: vi.fn(() => baseConfig({ newSkillDefaultPin: "auto" })),
			isReady: vi.fn(() => false),
		});

		await handleSkillsCommand("", ctx, state);

		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(state.setPins).toHaveBeenCalledWith([
			{ name: "alpha", pin: "auto" },
			{ name: "beta", pin: "auto" },
		]);
		expect(notify).toHaveBeenCalledWith(
			"Setup saved. Run /reload to apply the changes.",
			"info",
		);
	});

	it("reports cancellation and writes nothing", async () => {
		const { ctx, notify } = createContext({ hasUI: true, selects: ["Cancel"] });
		const state = makeState({
			getStore: vi.fn(() => emptyStore()),
			getConfig: vi.fn(() => baseConfig({ newSkillDefaultPin: "auto" })),
			isReady: vi.fn(() => false),
		});

		await handleSkillsCommand("", ctx, state);

		expect(state.setPins).not.toHaveBeenCalled();
		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith("Setup canceled. No changes were saved.", "warning");
		expect(state.latchPassthrough).toHaveBeenCalled();
	});

	it("reports a ready passthrough instance without classifying or listing", async () => {
		const { ctx, notify, select, custom } = createContext({ hasUI: true });
		const state = makeState({ isPassthrough: vi.fn(() => true) });

		await handleSkillsCommand("", ctx, state);

		expect(notify).toHaveBeenCalledWith(
			"Setup saved. Run /reload to apply the changes.",
			"info",
		);
		expect(state.markIncompleteNotified).toHaveBeenCalled();
		expect(state.getClassification).not.toHaveBeenCalled();
		expect(state.getRows).not.toHaveBeenCalled();
		expect(select).not.toHaveBeenCalled();
		expect(custom).not.toHaveBeenCalled();
	});

	it("prints the tier counts in non-UI mode when ready", async () => {
		const { ctx, notify } = createContext({ hasUI: false });
		const streams = captureStreams();
		const state = makeState();

		await handleSkillsCommand("", ctx, state);

		expect(streams.stderr.join("")).toBe("1 default / 1 deferred\n");
		expect(streams.stdout).toEqual([]);
		expect(notify).not.toHaveBeenCalled();
		expect(state.getClassification).toHaveBeenCalled();
		streams.restore();
	});

	it("opens the RPC menu in rpc mode", async () => {
		const { ctx, selectCalls } = createContext({ hasUI: true, mode: "rpc" });
		const rows = [
			{
				name: "alpha",
				description: visible[0]!.description,
				filePath: visible[0]!.filePath,
				pin: "auto" as PinValue,
				tier: "default" as const,
				score: 1.5,
			},
		];
		const state = makeState({ getRows: vi.fn(() => rows) });

		await handleSkillsCommand("", ctx, state);

		expect(state.getRows).toHaveBeenCalled();
		expect(selectCalls[0]?.title).toBe("Skills (1/1)");
		expect(selectCalls[0]?.options).toEqual([
			"Filter: all",
			"Search: (none)",
			"1. alpha — default · score 1.50 · pin auto",
		]);
	});

	it("opens the custom TUI list in tui mode", async () => {
		const { ctx, custom } = createContext({
			hasUI: true,
			mode: "tui",
			customResult: { type: "exit", filter: "all", query: "" },
		});
		const state = makeState();

		await handleSkillsCommand("", ctx, state);

		expect(custom).toHaveBeenCalledTimes(1);
		expect(state.getRows).toHaveBeenCalled();
	});
});

describe("command: completions", () => {
	it("lists every subcommand in order and filters by prefix", () => {
		expect(completeSkillsCommand("")?.map((entry) => entry.value)).toEqual([
			"list",
			"pin",
			"auto",
			"defer",
			"show",
			"setting",
			"reset",
		]);
		expect(completeSkillsCommand("p")?.map((entry) => entry.value)).toEqual(["pin"]);
		expect(completeSkillsCommand("s")?.map((entry) => entry.value)).toEqual(["show", "setting"]);
		expect(completeSkillsCommand("r")?.map((entry) => entry.value)).toEqual(["reset"]);
		expect(completeSkillsCommand("un")).toBeNull();
	});
});