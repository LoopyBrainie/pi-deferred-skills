import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, type ConfigWriteResult } from "../src/config.ts";
import type { ConfigPatch, SettingKey } from "../src/config-schema.ts";
import {
	overflowWarning,
	planSetup,
	renderSetupGuidance,
	runSetupFlow,
	type SetupPlan,
	type SetupState,
} from "../src/guide.ts";
import { emptyStore, setPins } from "../src/store.ts";
import type { Config, PinValue, SkillInfo, StoreData } from "../src/types.ts";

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

function config(extra: Partial<Config> = {}): Config {
	return { ...DEFAULT_CONFIG, ...extra };
}

function storeWithPins(entries: Array<{ name: string; pin: PinValue }>): StoreData {
	return setPins(emptyStore(), entries, 1);
}

function createContext(responses: Array<string | undefined>) {
	const calls: Array<{ title: string; options: string[] }> = [];
	const select = vi.fn(async (title: string, options: string[]) => {
		calls.push({ title, options });
		return responses.shift();
	});
	const ctx = { hasUI: true, ui: { select, notify: vi.fn() } } as unknown as ExtensionCommandContext;
	return { ctx, calls, select };
}

function configWriteResult(
	key: SettingKey,
	value: Config[SettingKey],
): ConfigWriteResult {
	return {
		config: { ...DEFAULT_CONFIG, [key]: value } as Config,
		updates: { [key]: value } as ConfigPatch,
		changedKeys: [key],
	};
}

function createState(overrides: Partial<SetupState> = {}) {
	const events: Array<{ type: string; payload?: unknown }> = [];
	const state: SetupState = {
		defaultSkillCount: DEFAULT_CONFIG.defaultSkillCount,
		setPins: vi.fn(async (entries) => {
			events.push({ type: "setPins", payload: entries });
		}),
		updateConfig: vi.fn((key: SettingKey, value: Config[SettingKey]) => {
			events.push({ type: "setPolicy", payload: value });
			return configWriteResult(key, value);
		}),
		isReady: vi.fn(() => false),
		notify: vi.fn((message, level) => {
			events.push({ type: "notify", payload: { message, level } });
		}),
		latchPassthrough: vi.fn(() => {
			events.push({ type: "latch" });
		}),
		markSetupNotified: vi.fn(() => {
			events.push({ type: "markNotified" });
		}),
		...overrides,
	};
	return { state, events };
}

function messages(events: Array<{ type: string; payload?: unknown }>) {
	return events
		.filter((event) => event.type === "notify")
		.map((event) => event.payload as { message: string; level?: string });
}

describe("planSetup", () => {
	it("returns S4 when the policy is set and every visible skill is pinned", () => {
		const visible = [skill("alpha"), skill("beta")];
		const store = storeWithPins([
			{ name: "alpha", pin: "auto" },
			{ name: "beta", pin: "deferred" },
		]);
		const plan = planSetup(visible, store, config({ newSkillDefaultPin: "auto" }));
		expect(plan.stage).toBe("S4");
		expect(plan.visibleCount).toBe(2);
		expect(plan.pinnedVisibleCount).toBe(2);
		expect(plan.pinnedDefaultCount).toBe(0);
		expect(plan.unpinnedNames).toEqual([]);
		expect(plan.policy).toBe("auto");
	});

	it("returns S1 when the policy is missing and no visible skill is pinned", () => {
		const visible = [skill("alpha"), skill("beta")];
		const plan = planSetup(visible, emptyStore(), config());
		expect(plan.stage).toBe("S1");
		expect(plan.unpinnedNames).toEqual(["alpha", "beta"]);
	});

	it("returns S1 for an empty visible set with no policy", () => {
		const plan = planSetup([], emptyStore(), config());
		expect(plan.stage).toBe("S1");
		expect(plan.visibleCount).toBe(0);
		expect(plan.unpinnedNames).toEqual([]);
	});

	it("returns S4 for an empty visible set once the policy is set", () => {
		const plan = planSetup([], emptyStore(), config({ newSkillDefaultPin: "deferred" }));
		expect(plan.stage).toBe("S4");
	});

	it("returns S2 when the policy is missing but some visible skills are pinned", () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([{ name: "beta", pin: "default" }]);
		const plan = planSetup(visible, store, config());
		expect(plan.stage).toBe("S2");
		expect(plan.pinnedVisibleCount).toBe(1);
		expect(plan.pinnedDefaultCount).toBe(1);
		expect(plan.unpinnedNames).toEqual(["alpha", "gamma"]);
	});

	it("returns S3 when the policy is set but unpinned skills remain", () => {
		const visible = [skill("alpha"), skill("beta")];
		const store = storeWithPins([{ name: "alpha", pin: "deferred" }]);
		const plan = planSetup(visible, store, config({ newSkillDefaultPin: "auto" }));
		expect(plan.stage).toBe("S3");
		expect(plan.policy).toBe("auto");
		expect(plan.unpinnedNames).toEqual(["beta"]);
	});

	it("treats an invalid pin value as unpinned", () => {
		const store = emptyStore();
		store.pins.alpha = { tier: "bogus" as unknown as PinValue, updatedAtMs: 1 };
		const plan = planSetup([skill("alpha")], store, config({ newSkillDefaultPin: "auto" }));
		expect(plan.stage).toBe("S3");
		expect(plan.unpinnedNames).toEqual(["alpha"]);
		expect(plan.pinnedVisibleCount).toBe(0);
	});

	it("reports ignored pins for hidden or missing skills, sorted", () => {
		const visible = [skill("alpha")];
		const store = storeWithPins([
			{ name: "zeta", pin: "default" },
			{ name: "beta", pin: "auto" },
			{ name: "alpha", pin: "auto" },
		]);
		const plan = planSetup(visible, store, config({ newSkillDefaultPin: "auto" }));
		expect(plan.stage).toBe("S4");
		expect(plan.pinnedVisibleCount).toBe(1);
		expect(plan.ignoredPinNames).toEqual(["beta", "zeta"]);
	});
});

describe("renderSetupGuidance", () => {
	it("formats the three not-ready reasons verbatim", () => {
		const store = emptyStore();
		const onlyPolicy = planSetup(
			[skill("alpha")],
			storeWithPins([{ name: "alpha", pin: "auto" }]),
			config(),
		);
		expect(renderSetupGuidance(onlyPolicy, store)).toBe(
			"pi-skills-defer is not ready: the default pin for new skills is not set. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
		);

		const onlyPins = planSetup(
			[skill("alpha"), skill("beta")],
			emptyStore(),
			config({ newSkillDefaultPin: "auto" }),
		);
		expect(renderSetupGuidance(onlyPins, store)).toBe(
			"pi-skills-defer is not ready: 2 visible skills have no pin. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
		);

		const both = planSetup([skill("alpha")], emptyStore(), config());
		expect(renderSetupGuidance(both, store)).toBe(
			"pi-skills-defer is not ready: the default pin for new skills is not set and 1 visible skills have no pin. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
		);
	});
});

describe("runSetupFlow", () => {
	function s1Plan(extra: Partial<SetupPlan> = {}): SetupPlan {
		const visible = [skill("alpha"), skill("beta")];
		return {
			...planSetup(visible, emptyStore(), config()),
			...extra,
		};
	}

	it("S1 asks twice, writes the config before the pins and reports success", async () => {
		const { ctx, calls } = createContext(["auto", "default"]);
		const { state, events } = createState();
		const plan = s1Plan();

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(true);
		expect(calls).toEqual([
			{
				title: "Choose the default pin for newly discovered skills:",
				options: ["auto", "default", "deferred"],
			},
			{
				title: "Choose a pin for all 2 existing skills:",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(events).toEqual([
			{ type: "setPolicy", payload: "auto" },
			{
				type: "setPins",
				payload: [
					{ name: "alpha", pin: "default" },
					{ name: "beta", pin: "default" },
				],
			},
			{ type: "notify", payload: { message: "Setup saved. Run /reload to apply the changes.", level: "info" } },
			{ type: "markNotified" },
			{ type: "latch" },
		]);
	});

	it("S1 skips the bulk dialog when there are no visible skills", async () => {
		const { ctx, calls } = createContext(["deferred"]);
		const { state, events } = createState();
		const plan = s1Plan({ visibleCount: 0, unpinnedNames: [] });

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(true);
		expect(calls).toHaveLength(1);
		expect(events).toEqual([
			{ type: "setPolicy", payload: "deferred" },
			{ type: "notify", payload: { message: "Setup saved. Run /reload to apply the changes.", level: "info" } },
			{ type: "markNotified" },
			{ type: "latch" },
		]);
		expect((state.notify as ReturnType<typeof vi.fn>).mock.calls).toEqual([
			["Setup saved. Run /reload to apply the changes.", "info"],
		]);
	});

	it("S1 warns before success when explicit default pins exhaust the budget", async () => {
		const { ctx } = createContext(["auto", "default"]);
		const { state } = createState({ defaultSkillCount: 2 });
		const plan = s1Plan();

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(true);
		const notified = (state.notify as ReturnType<typeof vi.fn>).mock.calls;
		expect(notified).toEqual([
			[
				"With 2 default-pinned skills, defaultSkillCount (2) leaves no slots for auto skills; all explicit default pins are kept.",
				"warning",
			],
			["Setup saved. Run /reload to apply the changes.", "info"],
		]);
	});

	it("S1 does not warn when the default count is below the budget", async () => {
		const { ctx } = createContext(["auto", "default"]);
		const { state } = createState({ defaultSkillCount: 3 });
		const plan = s1Plan();

		await runSetupFlow(ctx, state, plan);
		const notified = (state.notify as ReturnType<typeof vi.fn>).mock.calls;
		expect(notified).toHaveLength(1);
	});

	it("S1 does not warn when the bulk choice is not default", async () => {
		const { ctx } = createContext(["auto", "auto"]);
		const { state } = createState({ defaultSkillCount: 0 });
		const plan = s1Plan();

		await runSetupFlow(ctx, state, plan);
		const notified = (state.notify as ReturnType<typeof vi.fn>).mock.calls;
		expect(notified).toHaveLength(1);
	});

	it("S1 warns when explicit default pins exceed a zero budget", async () => {
		const { ctx } = createContext(["auto", "default"]);
		const { state } = createState({ defaultSkillCount: 0 });

		await runSetupFlow(ctx, state, s1Plan());
		expect((state.notify as ReturnType<typeof vi.fn>).mock.calls).toEqual([
			[
				"With 2 default-pinned skills, defaultSkillCount (0) leaves no slots for auto skills; all explicit default pins are kept.",
				"warning",
			],
			["Setup saved. Run /reload to apply the changes.", "info"],
		]);
	});

	it("S1 cancels without writes when the policy dialog is dismissed", async () => {
		const { ctx } = createContext([undefined]);
		const { state, events } = createState();

		const result = await runSetupFlow(ctx, state, s1Plan());

		expect(result).toBe(false);
		expect(events).toEqual([
			{ type: "latch" },
			{ type: "notify", payload: { message: "Setup canceled. No changes were saved.", level: "warning" } },
		]);
	});

	it("S1 cancels without writes when the bulk dialog is dismissed", async () => {
		const { ctx } = createContext(["auto", undefined]);
		const { state, events } = createState();

		const result = await runSetupFlow(ctx, state, s1Plan());

		expect(result).toBe(false);
		expect(events).toEqual([
			{ type: "latch" },
			{ type: "notify", payload: { message: "Setup canceled. No changes were saved.", level: "warning" } },
		]);
	});

	it("S1 reports a config failure and writes no pins", async () => {
		const { ctx } = createContext(["auto", "auto"]);
		const { state, events } = createState({
			updateConfig: vi.fn(() => {
				throw new Error("disk full");
			}),
		});

		const result = await runSetupFlow(ctx, state, s1Plan());

		expect(result).toBe(false);
		expect(state.setPins).not.toHaveBeenCalled();
		expect(events).toEqual([
			{ type: "latch" },
			{ type: "notify", payload: { message: "The setting was not saved: disk full", level: "error" } },
		]);
	});

	it("S1 adds the repair guidance for a corrupt config", async () => {
		const { ctx } = createContext(["auto", "auto"]);
		const { state, events } = createState({
			updateConfig: vi.fn(() => {
				throw new Error("config.json is not valid JSON: Unexpected token");
			}),
		});

		const result = await runSetupFlow(ctx, state, s1Plan());

		expect(result).toBe(false);
		expect(events).toEqual([
			{ type: "latch" },
			{
				type: "notify",
				payload: { message: "The setting was not saved: config.json is not valid JSON: Unexpected token", level: "error" },
			},
			{
				type: "notify",
				payload: { message: "Fix or remove config.json, run /reload, and retry /skills.", level: "warning" },
			},
		]);
	});

	it("S1 keeps the written policy when the pin write fails", async () => {
		const { ctx } = createContext(["auto", "auto"]);
		const { state, events } = createState({
			setPins: vi.fn(async () => {
				throw new Error("read-only");
			}),
		});

		const result = await runSetupFlow(ctx, state, s1Plan());

		expect(result).toBe(false);
		expect(state.updateConfig).toHaveBeenCalledWith("newSkillDefaultPin", "auto");
		expect(events).toEqual([
			{ type: "setPolicy", payload: "auto" },
			{ type: "latch" },
			{ type: "notify", payload: { message: "The pin was not saved: read-only", level: "error" } },
		]);
	});

	it("S2 shows the mixed-state title and keeps existing pins", async () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([{ name: "beta", pin: "default" }]);
		const plan = planSetup(visible, store, config());
		expect(plan.stage).toBe("S2");
		const { ctx, calls } = createContext(["default"]);
		const { state, events } = createState({ defaultSkillCount: 3 });

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(true);
		expect(calls).toEqual([
			{
				title: "Choose the default pin for 2 unpinned skills (1 existing pins will be kept):",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(events[0]).toEqual({ type: "setPolicy", payload: "default" });
		expect(events[1]).toEqual({
			type: "setPins",
			payload: [
				{ name: "alpha", pin: "default" },
				{ name: "gamma", pin: "default" },
			],
		});
		// pinnedDefaultCount(1) + 2 unpinned = 3, which reaches defaultSkillCount(3)
		expect(messages(events)).toEqual([
			{
				message:
					"With 3 default-pinned skills, defaultSkillCount (3) leaves no slots for auto skills; all explicit default pins are kept.",
				level: "warning",
			},
			{ message: "Setup saved. Run /reload to apply the changes.", level: "info" },
		]);
	});

	it("S2 cancels without writes when the policy dialog is dismissed", async () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([{ name: "beta", pin: "default" }]);
		const plan = planSetup(visible, store, config());
		const { ctx } = createContext([undefined]);
		const { state, events } = createState();

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(false);
		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(state.setPins).not.toHaveBeenCalled();
		expect(events).toEqual([
			{ type: "latch" },
			{ type: "notify", payload: { message: "Setup canceled. No changes were saved.", level: "warning" } },
		]);
	});

	it("S2 reports a config failure and writes no pins", async () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([{ name: "beta", pin: "default" }]);
		const plan = planSetup(visible, store, config());
		const { ctx } = createContext(["auto"]);
		const { state, events } = createState({
			updateConfig: vi.fn(() => {
				throw new Error("config.json is not valid JSON: Unexpected token");
			}),
		});

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(false);
		expect(state.setPins).not.toHaveBeenCalled();
		expect(events).toEqual([
			{ type: "latch" },
			{
				type: "notify",
				payload: { message: "The setting was not saved: config.json is not valid JSON: Unexpected token", level: "error" },
			},
			{
				type: "notify",
				payload: { message: "Fix or remove config.json, run /reload, and retry /skills.", level: "warning" },
			},
		]);
	});

	it("S2 keeps the written policy when the pin write fails", async () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([{ name: "beta", pin: "default" }]);
		const plan = planSetup(visible, store, config());
		const { ctx } = createContext(["auto"]);
		const { state, events } = createState({
			setPins: vi.fn(async () => {
				throw new Error("read-only");
			}),
		});

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(false);
		expect(state.updateConfig).toHaveBeenCalledWith("newSkillDefaultPin", "auto");
		expect(events).toEqual([
			{ type: "setPolicy", payload: "auto" },
			{ type: "latch" },
			{ type: "notify", payload: { message: "The pin was not saved: read-only", level: "error" } },
		]);
	});

	it("S2 warns when the final default count exceeds a zero budget", async () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([{ name: "beta", pin: "default" }]);
		const plan = planSetup(visible, store, config());
		const { ctx } = createContext(["default"]);
		const { state } = createState({ defaultSkillCount: 0 });

		await runSetupFlow(ctx, state, plan);
		expect((state.notify as ReturnType<typeof vi.fn>).mock.calls).toEqual([
			[
				"With 3 default-pinned skills, defaultSkillCount (0) leaves no slots for auto skills; all explicit default pins are kept.",
				"warning",
			],
			["Setup saved. Run /reload to apply the changes.", "info"],
		]);
	});

	it("S3 applies the configured policy to unpinned skills only", async () => {
		const visible = [skill("alpha"), skill("beta"), skill("gamma")];
		const store = storeWithPins([
			{ name: "alpha", pin: "deferred" },
			{ name: "beta", pin: "default" },
		]);
		const plan = planSetup(visible, store, config({ newSkillDefaultPin: "default" }));
		expect(plan.stage).toBe("S3");
		const { ctx, calls } = createContext(["Apply"]);
		const { state, events } = createState({ defaultSkillCount: 8 });

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(true);
		expect(calls).toEqual([
			{
				title: 'Default pin is "default". Apply it to 1 unpinned skills?',
				options: ["Apply", "Cancel"],
			},
		]);
		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(events[0]).toEqual({
			type: "setPins",
			payload: [{ name: "gamma", pin: "default" }],
		});
		expect(messages(events)).toEqual([
			{ message: "Setup saved. Run /reload to apply the changes.", level: "info" },
		]);
	});

	it("S3 warns on overflow for the configured default policy", async () => {
		const visible = [skill("alpha"), skill("beta")];
		const store = storeWithPins([{ name: "alpha", pin: "default" }]);
		const plan = planSetup(visible, store, config({ newSkillDefaultPin: "default" }));
		const { ctx } = createContext(["Apply"]);
		const { state } = createState({ defaultSkillCount: 2 });

		await runSetupFlow(ctx, state, plan);
		const notified = (state.notify as ReturnType<typeof vi.fn>).mock.calls;
		expect(notified).toEqual([
			[
				"With 2 default-pinned skills, defaultSkillCount (2) leaves no slots for auto skills; all explicit default pins are kept.",
				"warning",
			],
			["Setup saved. Run /reload to apply the changes.", "info"],
		]);
	});

	it("S3 warns when the configured default policy exceeds a zero budget", async () => {
		const visible = [skill("alpha"), skill("beta")];
		const store = storeWithPins([{ name: "alpha", pin: "default" }]);
		const plan = planSetup(visible, store, config({ newSkillDefaultPin: "default" }));
		const { ctx } = createContext(["Apply"]);
		const { state } = createState({ defaultSkillCount: 0 });

		await runSetupFlow(ctx, state, plan);
		expect((state.notify as ReturnType<typeof vi.fn>).mock.calls).toEqual([
			[
				"With 2 default-pinned skills, defaultSkillCount (0) leaves no slots for auto skills; all explicit default pins are kept.",
				"warning",
			],
			["Setup saved. Run /reload to apply the changes.", "info"],
		]);
	});

	it("S3 treats Cancel and undefined as cancellation with no writes", async () => {
		for (const response of ["Cancel", undefined]) {
			const visible = [skill("alpha")];
			const plan = planSetup(visible, emptyStore(), config({ newSkillDefaultPin: "auto" }));
			const { ctx } = createContext([response]);
			const { state, events } = createState();

			const result = await runSetupFlow(ctx, state, plan);

			expect(result).toBe(false);
			expect(state.setPins).not.toHaveBeenCalled();
			expect(state.updateConfig).not.toHaveBeenCalled();
			expect(events).toEqual([
				{ type: "latch" },
				{ type: "notify", payload: { message: "Setup canceled. No changes were saved.", level: "warning" } },
			]);
		}
	});

	it("S3 reports a pin failure without claiming success", async () => {
		const visible = [skill("alpha")];
		const plan = planSetup(visible, emptyStore(), config({ newSkillDefaultPin: "auto" }));
		const { ctx } = createContext(["Apply"]);
		const { state, events } = createState({
			setPins: vi.fn(async () => {
				throw new Error("lock timeout");
			}),
		});

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(false);
		expect(events).toEqual([
			{ type: "latch" },
			{ type: "notify", payload: { message: "The pin was not saved: lock timeout", level: "error" } },
		]);
	});

	it("does nothing for S4", async () => {
		const { ctx, calls } = createContext([]);
		const { state, events } = createState();
		const plan = planSetup(
			[skill("alpha")],
			storeWithPins([{ name: "alpha", pin: "auto" }]),
			config({ newSkillDefaultPin: "auto" }),
		);

		const result = await runSetupFlow(ctx, state, plan);

		expect(result).toBe(false);
		expect(calls).toEqual([]);
		expect(events).toEqual([]);
	});

	it("rejects an invalid policy value returned by the host dialog", async () => {
		const { ctx } = createContext(["bogus"]);
		const { state, events } = createState();

		const result = await runSetupFlow(ctx, state, s1Plan());

		expect(result).toBe(false);
		expect(state.updateConfig).not.toHaveBeenCalled();
		expect(state.setPins).not.toHaveBeenCalled();
		expect(events).toEqual([
			{ type: "latch" },
			{
				type: "notify",
				payload: { message: "Setup canceled. No changes were saved.", level: "warning" },
			},
		]);
	});
});

describe("overflowWarning", () => {
	it("warns when the final default count is positive and reaches the budget", () => {
		expect(overflowWarning(0, 8)).toBeUndefined();
		expect(overflowWarning(2, 8)).toBeUndefined();
		expect(overflowWarning(8, 8)).toBe(
			"With 8 default-pinned skills, defaultSkillCount (8) leaves no slots for auto skills; all explicit default pins are kept.",
		);
		expect(overflowWarning(9, 8)).toBe(
			"With 9 default-pinned skills, defaultSkillCount (8) leaves no slots for auto skills; all explicit default pins are kept.",
		);
		expect(overflowWarning(1, 0)).toBe(
			"With 1 default-pinned skills, defaultSkillCount (0) leaves no slots for auto skills; all explicit default pins are kept.",
		);
	});
});