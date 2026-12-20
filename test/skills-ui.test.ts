import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	visibleWidth,
	type KeybindingsManager,
	type TUI,
} from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import {
	SkillsListComponent,
	filterSkills,
	runRpcSkillsMenu,
	runTuiSkillsList,
	searchSkills,
	type SkillRow,
	type SkillsUiState,
	type TuiListResult,
} from "../src/skills-ui.ts";

const KEY_SETS: Record<string, string[]> = {
	"app.tree.filter.all": ["ctrl+a"],
	"app.tree.filter.default": ["ctrl+d"],
	"app.tree.filter.noTools": ["ctrl+t"],
	"app.tree.filter.userOnly": ["ctrl+u"],
	"app.tree.filter.cycleForward": ["ctrl+o"],
	"app.tree.filter.cycleBackward": ["shift+ctrl+o"],
	"tui.select.cancel": ["escape", "ctrl+c"],
	"tui.select.up": ["up"],
	"tui.select.down": ["down"],
	"tui.select.confirm": ["enter"],
	"tui.editor.deleteCharBackward": ["backspace"],
};

function fakeKeybindings(overrides: Record<string, string[]> = {}): KeybindingsManager {
	const sets = { ...KEY_SETS, ...overrides };
	return {
		matches: (data: string, id: string) => (sets[id] ?? []).includes(data),
		getKeys: (id: string) => sets[id] ?? [],
	} as unknown as KeybindingsManager;
}

function row(name: string, extra: Partial<SkillRow> = {}): SkillRow {
	return {
		name,
		description: `Description of ${name}`,
		filePath: `/skills/${name}/SKILL.md`,
		pin: "auto",
		tier: "deferred",
		score: 1.5,
		...extra,
	};
}

function createComponent(
	rows: readonly SkillRow[],
	options: {
		filter?: "all" | "default" | "auto" | "deferred";
		query?: string;
		keybindings?: KeybindingsManager;
	} = {},
) {
	const tui = { requestRender: vi.fn() } as unknown as TUI;
	const done = vi.fn<(result: TuiListResult) => void>();
	const component = new SkillsListComponent({
		rows,
		filter: options.filter ?? "all",
		query: options.query ?? "",
		keybindings: options.keybindings ?? fakeKeybindings(),
		tui,
		theme: {} as Theme,
		done,
	});
	return { component, tui, done };
}

describe("filterSkills", () => {
	const rows = [
		row("alpha", { pin: "auto" }),
		row("beta", { pin: "default" }),
		row("gamma", { pin: "deferred" }),
		row("delta", { pin: "auto" }),
	];

	it("returns every row in discovery order for all", () => {
		expect(filterSkills(rows, "all").map((entry) => entry.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
			"delta",
		]);
	});

	it("filters by exact pin value without reordering", () => {
		expect(filterSkills(rows, "default").map((entry) => entry.name)).toEqual(["beta"]);
		expect(filterSkills(rows, "auto").map((entry) => entry.name)).toEqual(["alpha", "delta"]);
		expect(filterSkills(rows, "deferred").map((entry) => entry.name)).toEqual(["gamma"]);
	});
});

describe("searchSkills", () => {
	const rows = [
		row("alpha", { description: "Extract text and tables from PDF files." }),
		row("beta", { description: "Convert spreadsheets between CSV and other formats." }),
		row("gamma", { description: "Run database migrations against a local database." }),
	];

	it("keeps discovery order for an empty or whitespace-only query", () => {
		expect(searchSkills(rows, "").map((entry) => entry.name)).toEqual(["alpha", "beta", "gamma"]);
		expect(searchSkills(rows, "   ").map((entry) => entry.name)).toEqual(["alpha", "beta", "gamma"]);
	});

	it("matches names and descriptions case-insensitively", () => {
		expect(searchSkills(rows, "SPREADSHEET").map((entry) => entry.name)).toEqual(["beta"]);
		expect(searchSkills(rows, "migrations").map((entry) => entry.name)).toEqual(["gamma"]);
	});

	it("ranks a strong name match ahead of a weaker description match", () => {
		const candidates = [
			row("helper", { description: "p...d...f scattered" }),
			row("pdf-tools", { description: "unrelated words" }),
			row("other", { description: "unrelated words" }),
		];
		expect(searchSkills(candidates, "pdf").map((entry) => entry.name)).toEqual([
			"pdf-tools",
			"helper",
		]);
	});

	it("combines with a pin filter using AND", () => {
		const filtered = filterSkills(rows, "default");
		expect(searchSkills(filtered, "pdf")).toEqual([]);
		const withPins = rows.map((entry, index) =>
			index === 0 ? { ...entry, pin: "default" as const } : entry,
		);
		expect(searchSkills(filterSkills(withPins, "default"), "pdf").map((entry) => entry.name)).toEqual([
			"alpha",
		]);
	});

	it("preserves input order for equal match scores", () => {
		const tied = [
			row("aa", { description: "pdf" }),
			row("bb", { description: "pdf" }),
		];
		expect(searchSkills(tied, "pdf").map((entry) => entry.name)).toEqual(["aa", "bb"]);
		expect(searchSkills([...tied].reverse(), "pdf").map((entry) => entry.name)).toEqual(["bb", "aa"]);
	});
});

describe("SkillsListComponent", () => {
	const rows = [
		row("alpha", { pin: "auto", tier: "default", score: 1.5 }),
		row("beta", { pin: "default", tier: "deferred", score: 2 }),
	];

	it("renders the title, hint and selected row in discovery order", () => {
		const { component } = createComponent(rows);
		const lines = component.render(200);

		expect(lines[0]).toBe("Skills — filter: all · search: (none) · 2/2");
		expect(lines[1]).toBe(
			"ctrl+a all · ctrl+d default · ctrl+t auto · ctrl+u deferred · ctrl+o next · shift+ctrl+o prev · escape/ctrl+c clear/exit · enter select",
		);
		expect(lines[2]).toBe("> alpha — default · score 1.50 · pin auto");
		expect(lines[3]).toBe("  beta — deferred · score 2.00 · pin default");
	});

	it("shows the empty message when no row matches", () => {
		const { component } = createComponent(rows, { filter: "deferred" });
		const lines = component.render(200);
		expect(lines[0]).toBe("Skills — filter: deferred · search: (none) · 0/2");
		expect(lines[2]).toBe("No skills match the current filter/search.");
	});

	it("switches filters with the direct keys and cycles forward and backward", () => {
		const { component, tui } = createComponent(rows);
		component.handleInput("ctrl+t");
		expect(component.render(200)[0]).toContain("filter: auto");
		expect(tui.requestRender).toHaveBeenCalled();

		component.handleInput("ctrl+o");
		expect(component.render(200)[0]).toContain("filter: deferred");
		component.handleInput("ctrl+o");
		expect(component.render(200)[0]).toContain("filter: all");
		component.handleInput("ctrl+o");
		expect(component.render(200)[0]).toContain("filter: default");
		component.handleInput("shift+ctrl+o");
		expect(component.render(200)[0]).toContain("filter: all");
		component.handleInput("ctrl+u");
		expect(component.render(200)[0]).toContain("filter: deferred");
		component.handleInput("ctrl+a");
		expect(component.render(200)[0]).toContain("filter: all");
	});

	it("resets the selection and re-filters when the filter changes", () => {
		const { component } = createComponent(rows);
		component.handleInput("down");
		expect(component.render(200)[3]).toContain("> beta");
		component.handleInput("ctrl+d");
		const lines = component.render(200);
		expect(lines[0]).toBe("Skills — filter: default · search: (none) · 1/2");
		expect(lines[2]).toBe("> beta — deferred · score 2.00 · pin default");
	});

	it("wraps the selection up and down", () => {
		const { component, tui } = createComponent(rows);
		component.handleInput("up");
		expect(component.render(200)[3]).toContain("> beta");
		component.handleInput("down");
		expect(component.render(200)[2]).toContain("> alpha");
		expect(tui.requestRender).toHaveBeenCalledTimes(2);
	});

	it("ignores up, down and confirm when the list is empty", () => {
		const { component, done } = createComponent(rows, { filter: "deferred" });
		component.handleInput("up");
		component.handleInput("down");
		component.handleInput("enter");
		expect(done).not.toHaveBeenCalled();
	});

	it("confirms the selected skill with the current filter and query", () => {
		const { component, done } = createComponent(rows);
		component.handleInput("d");
		component.handleInput("ctrl+t");
		component.handleInput("enter");
		expect(done).toHaveBeenCalledWith({
			type: "select",
			name: "alpha",
			filter: "auto",
			query: "d",
		});
	});

	it("clears the search first on escape and exits on the second escape", () => {
		const { component, done } = createComponent(rows);
		component.handleInput("a");
		component.handleInput("l");
		expect(component.render(200)[0]).toContain("search: al");
		component.handleInput("escape");
		expect(done).not.toHaveBeenCalled();
		expect(component.render(200)[0]).toContain("search: (none)");
		component.handleInput("ctrl+d");
		component.handleInput("escape");
		expect(done).toHaveBeenCalledWith({ type: "exit", filter: "default", query: "" });
	});

	it("maps Kitty printable sequences and plain text to search characters", () => {
		const { component } = createComponent(rows);
		component.handleInput("\u001b[97u");
		component.handleInput("l");
		expect(component.render(200)[0]).toContain("search: al");
		component.handleInput("backspace");
		expect(component.render(200)[0]).toContain("search: a");
		component.handleInput("backspace");
		component.handleInput("backspace");
		expect(component.render(200)[0]).toContain("search: (none)");
	});

	it("ignores unrecognized control input", () => {
		const { component, tui } = createComponent(rows);
		component.handleInput("\u001b[999~");
		expect(component.render(200)[0]).toContain("search: (none)");
		expect(tui.requestRender).not.toHaveBeenCalled();
	});

	it("checks filter keys before cancel and delete before printable input", () => {
		const filterVsCancel = createComponent(rows, {
			keybindings: fakeKeybindings({
				"app.tree.filter.default": ["escape"],
				"tui.select.cancel": ["escape"],
			}),
		});
		filterVsCancel.component.handleInput("escape");
		expect(filterVsCancel.done).not.toHaveBeenCalled();
		expect(filterVsCancel.component.render(200)[0]).toContain("filter: default");

		const deleteVsPrintable = createComponent(rows, {
			keybindings: fakeKeybindings({ "tui.editor.deleteCharBackward": ["x"] }),
		});
		deleteVsPrintable.component.handleInput("abc");
		deleteVsPrintable.component.handleInput("x");
		expect(deleteVsPrintable.component.render(200)[0]).toContain("search: ab ");
	});

	it("windows rows around the selection and clamps at the edges", () => {
		const many = Array.from({ length: 20 }, (_, index) =>
			row(`skill-${String(index).padStart(2, "0")}`),
		);
		const { component } = createComponent(many);
		let lines = component.render(200);
		expect(lines).toHaveLength(14);
		expect(lines[2]).toContain("skill-00");
		expect(lines[13]).toContain("skill-11");

		for (let step = 0; step < 15; step += 1) component.handleInput("down");
		lines = component.render(200);
		expect(lines).toHaveLength(14);
		expect(lines[2]).toContain("skill-08");
		expect(lines[9]).toContain("> skill-15");
		expect(lines[13]).toContain("skill-19");
	});

	it("truncates every line to the requested width", () => {
		const { component } = createComponent([
			row("alpha", { description: "A very long description ".repeat(10) }),
		]);
		const lines = component.render(24);
		for (const line of lines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(24);
		}
	});

	it("invalidates cached lines on state change", () => {
		const { component, tui } = createComponent(rows);
		expect(component.render(200)).toBe(component.render(200));
		component.handleInput("down");
		const after = component.render(200);
		expect(after[2]).toContain("  alpha");
		expect(after[3]).toContain("> beta");
		expect(tui.requestRender).toHaveBeenCalled();
	});
});

describe("runTuiSkillsList", () => {
	function createTuiContext() {
		const ctx = {
			hasUI: true,
			mode: "tui",
			ui: {
				select: vi.fn(),
				input: vi.fn(),
				notify: vi.fn(),
				custom: vi.fn(),
			},
		} as unknown as ExtensionCommandContext;
		return ctx;
	}

	it("reopens the list after an action and preserves filter and query", async () => {
		let rows = [
			row("alpha", { pin: "auto", tier: "default", score: 1.5 }),
			row("beta", { pin: "default", tier: "deferred", score: 2 }),
		];
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async (name, pin) => {
				rows = rows.map((entry) => (entry.name === name ? { ...entry, pin } : entry));
			}),
			notify: vi.fn(),
		};
		const ctx = createTuiContext();
		const results: Array<TuiListResult | undefined> = [
			{ type: "select", name: "alpha", filter: "auto", query: "al" },
			{ type: "select", name: "alpha", filter: "auto", query: "al" },
			{ type: "exit", filter: "auto", query: "al" },
		];
		const titles: string[] = [];
		(ctx.ui.custom as ReturnType<typeof vi.fn>).mockImplementation(async (factory) => {
			const component = factory({ requestRender: vi.fn() }, {} as Theme, fakeKeybindings(), vi.fn());
			titles.push(component.render(200)[0] as string);
			return results.shift();
		});
		(ctx.ui.select as ReturnType<typeof vi.fn>)
			.mockResolvedValueOnce("Pin to auto")
			.mockResolvedValueOnce("Back");

		await runTuiSkillsList(ctx, state);

		expect(titles).toEqual([
			"Skills — filter: all · search: (none) · 2/2",
			"Skills — filter: auto · search: al · 1/2",
			"Skills — filter: auto · search: al · 1/2",
		]);
		expect(state.setPin).toHaveBeenCalledWith("alpha", "auto");
		expect(state.notify).toHaveBeenCalledWith("alpha pinned to auto.", "info");
		expect(ctx.ui.select).toHaveBeenCalledWith("alpha", [
			"Pin to default",
			"Pin to auto",
			"Pin to deferred",
			"Show description",
			"Back",
		]);
	});

	it("shows the description and returns to the list", async () => {
		const state: SkillsUiState = {
			rows: () => [row("alpha")],
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};
		const ctx = createTuiContext();
		const results: Array<TuiListResult | undefined> = [
			{ type: "select", name: "alpha", filter: "all", query: "" },
			{ type: "exit", filter: "all", query: "" },
		];
		(ctx.ui.custom as ReturnType<typeof vi.fn>).mockImplementation(async () => results.shift());
		(ctx.ui.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce("Show description");

		await runTuiSkillsList(ctx, state);

		expect(state.notify).toHaveBeenCalledWith(
			"alpha\nDescription of alpha\n/skills/alpha/SKILL.md",
			"info",
		);
		expect(state.setPin).not.toHaveBeenCalled();
	});

	it("reports a pin failure and keeps the list open", async () => {
		const state: SkillsUiState = {
			rows: () => [row("alpha")],
			setPin: vi.fn(async () => {
				throw new Error("disk full");
			}),
			notify: vi.fn(),
		};
		const ctx = createTuiContext();
		const results: Array<TuiListResult | undefined> = [
			{ type: "select", name: "alpha", filter: "all", query: "" },
			{ type: "exit", filter: "all", query: "" },
		];
		(ctx.ui.custom as ReturnType<typeof vi.fn>).mockImplementation(async () => results.shift());
		(ctx.ui.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce("Pin to deferred");

		await runTuiSkillsList(ctx, state);

		expect(state.setPin).toHaveBeenCalledWith("alpha", "deferred");
		expect(state.notify).toHaveBeenCalledWith("The pin was not saved: disk full", "error");
		expect(ctx.ui.custom).toHaveBeenCalledTimes(2);
	});

	it("stops when custom returns undefined or an exit result", async () => {
		for (const value of [undefined, { type: "exit", filter: "all", query: "" } as TuiListResult]) {
			const state: SkillsUiState = {
				rows: () => [row("alpha")],
				setPin: vi.fn(async () => {}),
				notify: vi.fn(),
			};
			const ctx = createTuiContext();
			(ctx.ui.custom as ReturnType<typeof vi.fn>).mockResolvedValueOnce(value);

			await runTuiSkillsList(ctx, state);

			expect(ctx.ui.select).not.toHaveBeenCalled();
			expect(state.notify).not.toHaveBeenCalled();
		}
	});
});

describe("runRpcSkillsMenu", () => {
	const rows = [
		row("alpha", { pin: "default", tier: "default", score: 1.5 }),
		row("beta", { pin: "auto", tier: "deferred", score: 2 }),
	];

	function createRpcHarness() {
		const selectCalls: Array<{ title: string; options: string[] }> = [];
		const inputCalls: Array<{ title: string; placeholder: string | undefined }> = [];
		const selectQueue: Array<string | undefined> = [];
		const inputQueue: Array<string | undefined> = [];
		const ctx = {
			hasUI: true,
			mode: "rpc",
			ui: {
				select: vi.fn(async (title: string, options: string[]) => {
					selectCalls.push({ title, options });
					return selectQueue.shift();
				}),
				input: vi.fn(async (title: string, placeholder?: string) => {
					inputCalls.push({ title, placeholder });
					return inputQueue.shift();
				}),
				notify: vi.fn(),
			},
		} as unknown as ExtensionCommandContext;
		return { ctx, selectCalls, inputCalls, selectQueue, inputQueue };
	}

	it("exits when the top-level menu is cancelled", async () => {
		const { ctx, selectCalls, selectQueue } = createRpcHarness();
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls).toEqual([
			{
				title: "Skills (2/2)",
				options: [
					"Filter: all",
					"Search: (none)",
					"1. alpha — default · score 1.50 · pin default",
					"2. beta — deferred · score 2.00 · pin auto",
				],
			},
		]);
		expect(selectQueue).toEqual([]);
	});

	it("changes the filter and re-renders the menu", async () => {
		const { ctx, selectCalls, selectQueue } = createRpcHarness();
		selectQueue.push("Filter: all", "default", undefined);
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls[1]).toEqual({
			title: "Filter skills:",
			options: ["all", "default", "auto", "deferred"],
		});
		expect(selectCalls[2]).toEqual({
			title: "Skills (1/2)",
			options: [
				"Filter: default",
				"Search: (none)",
				"1. alpha — default · score 1.50 · pin default",
			],
		});
	});

	it("keeps the filter when the filter submenu is cancelled", async () => {
		const { ctx, selectCalls, selectQueue } = createRpcHarness();
		selectQueue.push("Filter: all", undefined, undefined);
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls[2]?.options[0]).toBe("Filter: all");
	});

	it("searches, trims the input, and clears the search", async () => {
		const { ctx, selectCalls, inputCalls, selectQueue, inputQueue } = createRpcHarness();
		selectQueue.push("Search: (none)", "Clear search", undefined);
		inputQueue.push("  beta  ");
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(inputCalls).toEqual([{ title: "Search skills (empty clears):", placeholder: "" }]);
		expect(selectCalls[1]).toEqual({
			title: "Skills (1/2)",
			options: [
				"Filter: all",
				"Search: beta",
				"Clear search",
				"1. beta — deferred · score 2.00 · pin auto",
			],
		});
		expect(selectCalls[2]).toEqual({
			title: "Skills (2/2)",
			options: [
				"Filter: all",
				"Search: (none)",
				"1. alpha — default · score 1.50 · pin default",
				"2. beta — deferred · score 2.00 · pin auto",
			],
		});
	});

	it("keeps the existing query when the input is cancelled", async () => {
		const { ctx, selectCalls, selectQueue, inputQueue } = createRpcHarness();
		selectQueue.push("Search: (none)", "Search: alpha", "Search: alpha", undefined);
		inputQueue.push("alpha", undefined);
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls[2]?.options).toContain("Search: alpha");
		expect(selectCalls[3]?.options).toContain("Search: alpha");
	});

	it("treats an empty input as clearing the search", async () => {
		const { ctx, selectCalls, selectQueue, inputQueue } = createRpcHarness();
		selectQueue.push("Search: (none)", "Search: alpha", undefined);
		inputQueue.push("alpha", "");
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls[1]?.options).toEqual([
			"Filter: all",
			"Search: alpha",
			"Clear search",
			"1. alpha — default · score 1.50 · pin default",
		]);
		expect(selectCalls[2]?.options).toEqual([
			"Filter: all",
			"Search: (none)",
			"1. alpha — default · score 1.50 · pin default",
			"2. beta — deferred · score 2.00 · pin auto",
		]);
	});

	it("pins a skill chosen by its label index", async () => {
		const { ctx, selectCalls, selectQueue } = createRpcHarness();
		selectQueue.push(
			"2. beta — deferred · score 2.00 · pin auto",
			"Pin to deferred",
			undefined,
		);
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls[1]).toEqual({
			title: "beta",
			options: [
				"Pin to default",
				"Pin to auto",
				"Pin to deferred",
				"Show description",
				"Back",
			],
		});
		expect(state.setPin).toHaveBeenCalledWith("beta", "deferred");
		expect(state.notify).toHaveBeenCalledWith("beta pinned to deferred.", "info");
	});

	it("shows the description and returns to the menu", async () => {
		const { ctx, selectQueue } = createRpcHarness();
		selectQueue.push(
			"1. alpha — default · score 1.50 · pin default",
			"Show description",
			undefined,
		);
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(state.notify).toHaveBeenCalledWith(
			"alpha\nDescription of alpha\n/skills/alpha/SKILL.md",
			"info",
		);
		expect(state.setPin).not.toHaveBeenCalled();
	});

	it("returns to the menu on Back or a dismissed action menu", async () => {
		for (const action of ["Back", undefined]) {
			const { ctx, selectQueue } = createRpcHarness();
			selectQueue.push(
				"1. alpha — default · score 1.50 · pin default",
				action as string | undefined,
				undefined,
			);
			const state: SkillsUiState = {
				rows: () => rows,
				setPin: vi.fn(async () => {}),
				notify: vi.fn(),
			};

			await runRpcSkillsMenu(ctx, state);

			expect(state.setPin).not.toHaveBeenCalled();
			expect(state.notify).not.toHaveBeenCalled();
		}
	});

	it("reports a pin failure and returns to the menu", async () => {
		const { ctx, selectCalls, selectQueue } = createRpcHarness();
		selectQueue.push(
			"1. alpha — default · score 1.50 · pin default",
			"Pin to default",
			undefined,
		);
		const state: SkillsUiState = {
			rows: () => rows,
			setPin: vi.fn(async () => {
				throw new Error("disk full");
			}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(state.notify).toHaveBeenCalledWith("The pin was not saved: disk full", "error");
		expect(selectCalls).toHaveLength(3);
	});

	it("keeps the fixed menu entries when the filter matches nothing", async () => {
		const { ctx, selectCalls, selectQueue } = createRpcHarness();
		selectQueue.push("Filter: all", "deferred", undefined);
		const state: SkillsUiState = {
			rows: () => [row("alpha", { pin: "auto" })],
			setPin: vi.fn(async () => {}),
			notify: vi.fn(),
		};

		await runRpcSkillsMenu(ctx, state);

		expect(selectCalls[2]).toEqual({
			title: "Skills (0/1)",
			options: ["Filter: deferred", "Search: (none)"],
		});
	});
});