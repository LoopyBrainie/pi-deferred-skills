import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { completeSkillsCommand, handleSkillsCommand, type SkillsCommandState } from "../src/command.ts";
import type { Classification } from "../src/catalog.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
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
		enabled: true,
		isPassthrough: vi.fn(() => false),
		isReady: vi.fn(() => true),
		getClassification: vi.fn(() => classification),
		getRows: vi.fn(() => []),
		setPins: vi.fn(async () => {}),
		setNewSkillDefaultPin: vi.fn(async () => {}),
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
		customResult?: unknown;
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
	const custom = vi.fn(async () => options.customResult);
	const hasUI = options.hasUI ?? false;
	const ctx = {
		hasUI,
		mode: options.mode ?? (hasUI ? "rpc" : "print"),
		ui: { notify, select, input, confirm: vi.fn(), custom },
	} as unknown as ExtensionCommandContext;
	return { ctx, notify, selectCalls, inputCalls, select, input, custom };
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
		for (const args of ["", "list", "pin alpha", "auto alpha", "defer alpha", "show alpha", "setting auto", "bogus"]) {
			const { ctx, notify, select, custom } = createContext({ hasUI: true });
			const state = makeState({ enabled: false });

			await handleSkillsCommand(args, ctx, state);

			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify).toHaveBeenCalledWith("pi-skills-defer is disabled in its configuration.", "warning");
			expect(state.setPins).not.toHaveBeenCalled();
			expect(state.setNewSkillDefaultPin).not.toHaveBeenCalled();
			expect(state.getClassification).not.toHaveBeenCalled();
			expect(select).not.toHaveBeenCalled();
			expect(custom).not.toHaveBeenCalled();
		}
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
	it("validates the argument count and value", async () => {
		const tooMany = createContext({ hasUI: true });
		await handleSkillsCommand("setting auto extra", tooMany.ctx, makeState());
		expect(tooMany.notify).toHaveBeenCalledWith(
			"Usage: /skills setting <auto|default|deferred>.",
			"error",
		);

		const invalid = createContext({ hasUI: true });
		await handleSkillsCommand("setting bogus", invalid.ctx, makeState());
		expect(invalid.notify).toHaveBeenCalledWith(
			'Invalid default pin "bogus". Use auto, default, or deferred.',
			"error",
		);
	});

	it("prints the current effective policy in non-UI mode", async () => {
		const setUp = createContext({ hasUI: false });
		const streamsSet = captureStreams();
		await handleSkillsCommand("setting", setUp.ctx, makeState());
		expect(streamsSet.stderr.join("")).toBe("Current default pin for new skills: auto.\n");
		expect(setUp.notify).not.toHaveBeenCalled();
		streamsSet.restore();

		const unset = createContext({ hasUI: false });
		const streamsUnset = captureStreams();
		await handleSkillsCommand(
			"setting",
			unset.ctx,
			makeState({ getConfig: vi.fn(() => baseConfig({ newSkillDefaultPin: null })) }),
		);
		expect(streamsUnset.stderr.join("")).toBe(
			"Current default pin for new skills: unset. Use /skills setting <auto|default|deferred>.\n",
		);
		streamsUnset.restore();
	});

	it("writes a value and reports the reload hint", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState();
		await handleSkillsCommand("setting deferred", ctx, state);
		expect(state.setNewSkillDefaultPin).toHaveBeenCalledWith("deferred");
		expect(state.markIncompleteNotified).toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(
			"Default pin for new skills set to deferred. Run /reload to apply the setting.",
			"info",
		);
	});

	it("opens the policy selector in UI mode and writes the choice", async () => {
		const cancelled = createContext({ hasUI: true, selects: [undefined] });
		const cancelledState = makeState();
		await handleSkillsCommand("setting", cancelled.ctx, cancelledState);
		expect(cancelled.selectCalls).toEqual([
			{
				title: "Choose the default pin for newly discovered skills:",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(cancelledState.setNewSkillDefaultPin).not.toHaveBeenCalled();
		expect(cancelled.notify).not.toHaveBeenCalled();

		const chosen = createContext({ hasUI: true, selects: ["default"] });
		const chosenState = makeState();
		await handleSkillsCommand("setting", chosen.ctx, chosenState);
		expect(chosenState.setNewSkillDefaultPin).toHaveBeenCalledWith("default");
		expect(chosen.notify).toHaveBeenCalledWith(
			"Default pin for new skills set to default. Run /reload to apply the setting.",
			"info",
		);
	});

	it("reports a config failure without claiming success", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			setNewSkillDefaultPin: vi.fn(async () => {
				throw new Error("disk full");
			}),
		});
		await handleSkillsCommand("setting auto", ctx, state);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith("The setting was not saved: disk full", "error");
		expect(state.markIncompleteNotified).not.toHaveBeenCalled();
	});

	it("routes setting in not-ready and ready-passthrough states", async () => {
		for (const overrides of [
			{ isReady: vi.fn(() => false) },
			{ isPassthrough: vi.fn(() => true) },
		]) {
			const { ctx, notify } = createContext({ hasUI: true });
			const state = makeState(overrides);
			await handleSkillsCommand("setting auto", ctx, state);
			expect(state.setNewSkillDefaultPin).toHaveBeenCalledWith("auto");
			expect(notify).toHaveBeenCalledWith(
				"Default pin for new skills set to auto. Run /reload to apply the setting.",
				"info",
			);
		}
	});

	it("adds the repair guidance for a corrupt or foreign config", async () => {
		const { ctx, notify } = createContext({ hasUI: true });
		const state = makeState({
			setNewSkillDefaultPin: vi.fn(async () => {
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
		expect(state.setNewSkillDefaultPin).toHaveBeenCalledWith("auto");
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

		expect(state.setNewSkillDefaultPin).not.toHaveBeenCalled();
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
		expect(state.setNewSkillDefaultPin).not.toHaveBeenCalled();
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
		]);
		expect(completeSkillsCommand("p")?.map((entry) => entry.value)).toEqual(["pin"]);
		expect(completeSkillsCommand("s")?.map((entry) => entry.value)).toEqual(["show", "setting"]);
		expect(completeSkillsCommand("un")).toBeNull();
	});
});