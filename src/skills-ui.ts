import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	decodePrintableKey,
	fuzzyFilter,
	truncateToWidth,
	type Component,
	type KeybindingsManager,
	type TUI,
} from "@earendil-works/pi-tui";
import type { PinValue, Tier } from "./types.ts";

export type FilterValue = "all" | PinValue;

export interface SkillRow {
	name: string;
	description: string;
	filePath: string;
	pin: PinValue;
	tier: Tier;
	score: number;
}

export interface SkillsUiState {
	rows: () => SkillRow[];
	setPin: (name: string, pin: PinValue) => Promise<void>;
	notify: (message: string, level?: "info" | "warning" | "error") => void;
}

export type TuiListResult =
	| { type: "select"; name: string; filter: FilterValue; query: string }
	| { type: "exit"; filter: FilterValue; query: string };

export interface SkillsListOptions {
	rows: readonly SkillRow[];
	filter: FilterValue;
	query: string;
	keybindings: KeybindingsManager;
	done: (result: TuiListResult) => void;
}

const FILTER_ORDER: readonly FilterValue[] = ["all", "default", "auto", "deferred"];

const FILTER_KEYBINDINGS: Record<FilterValue, string> = {
	all: "app.tree.filter.all",
	default: "app.tree.filter.default",
	auto: "app.tree.filter.noTools",
	deferred: "app.tree.filter.userOnly",
};

const CYCLE_FORWARD_KEYBINDING = "app.tree.filter.cycleForward";
const CYCLE_BACKWARD_KEYBINDING = "app.tree.filter.cycleBackward";

const ACTION_OPTIONS = [
	"Pin to default",
	"Pin to auto",
	"Pin to deferred",
	"Show description",
	"Back",
];

const MAX_VISIBLE_ROWS = 12;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function hasControlChars(data: string): boolean {
	for (const char of data) {
		const code = char.charCodeAt(0);
		if (code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
	}
	return false;
}

function actionToPin(action: string): PinValue | undefined {
	if (action === "Pin to default") return "default";
	if (action === "Pin to auto") return "auto";
	if (action === "Pin to deferred") return "deferred";
	return undefined;
}

export function formatSkillRow(row: SkillRow): string {
	return `${row.name} — ${row.tier} · score ${row.score.toFixed(2)} · pin ${row.pin}`;
}

export function filterSkills(rows: readonly SkillRow[], filter: FilterValue): SkillRow[] {
	if (filter === "all") return [...rows];
	return rows.filter((row) => row.pin === filter);
}

export function searchSkills(rows: readonly SkillRow[], query: string): SkillRow[] {
	const q = query.trim();
	if (q === "") return [...rows];
	return fuzzyFilter([...rows], q, (row) => `${row.name} ${row.description}`);
}

export class SkillsListComponent implements Component {
	private readonly allRows: readonly SkillRow[];
	private filter: FilterValue;
	private query: string;
	private selectedIndex = 0;
	private displayed: SkillRow[];
	private readonly keybindings: KeybindingsManager;
	private readonly tui: TUI;
	private readonly done: (result: TuiListResult) => void;
	private cachedWidth: number | undefined;
	private cachedLines: readonly string[] | undefined;

	constructor(options: {
		rows: readonly SkillRow[];
		filter: FilterValue;
		query: string;
		keybindings: KeybindingsManager;
		tui: TUI;
		theme: Theme;
		done: (result: TuiListResult) => void;
	}) {
		this.allRows = options.rows;
		this.filter = options.filter;
		this.query = options.query;
		this.keybindings = options.keybindings;
		this.tui = options.tui;
		this.done = options.done;
		this.displayed = this.computeDisplayed();
	}

	private computeDisplayed(): SkillRow[] {
		return searchSkills(filterSkills(this.allRows, this.filter), this.query);
	}

	private clampSelection(): void {
		if (this.displayed.length === 0) {
			this.selectedIndex = 0;
			return;
		}
		this.selectedIndex = Math.max(
			0,
			Math.min(this.selectedIndex, this.displayed.length - 1),
		);
	}

	private refresh(): void {
		this.displayed = this.computeDisplayed();
		this.clampSelection();
		this.invalidate();
		this.tui.requestRender();
	}

	private matches(data: string, keybinding: string): boolean {
		return this.keybindings.matches(
			data,
			keybinding as Parameters<KeybindingsManager["matches"]>[1],
		);
	}

	private keys(keybinding: string): string {
		return this.keybindings
			.getKeys(keybinding as Parameters<KeybindingsManager["getKeys"]>[0])
			.join("/");
	}

	private setFilter(filter: FilterValue): void {
		this.filter = filter;
		this.selectedIndex = 0;
		this.refresh();
	}

	private cycleFilter(delta: 1 | -1): void {
		const index = FILTER_ORDER.indexOf(this.filter);
		const nextIndex = (index + delta + FILTER_ORDER.length) % FILTER_ORDER.length;
		const next = FILTER_ORDER[nextIndex];
		if (next) this.setFilter(next);
	}

	handleInput(data: string): void {
		for (const filter of FILTER_ORDER) {
			if (this.matches(data, FILTER_KEYBINDINGS[filter])) {
				this.setFilter(filter);
				return;
			}
		}
		if (this.matches(data, CYCLE_FORWARD_KEYBINDING)) {
			this.cycleFilter(1);
			return;
		}
		if (this.matches(data, CYCLE_BACKWARD_KEYBINDING)) {
			this.cycleFilter(-1);
			return;
		}

		if (this.matches(data, "tui.select.cancel")) {
			if (this.query !== "") {
				this.query = "";
				this.selectedIndex = 0;
				this.refresh();
			} else {
				this.done({ type: "exit", filter: this.filter, query: this.query });
			}
			return;
		}

		if (this.matches(data, "tui.select.up")) {
			if (this.displayed.length === 0) return;
			this.selectedIndex =
				(this.selectedIndex - 1 + this.displayed.length) % this.displayed.length;
			this.invalidate();
			this.tui.requestRender();
			return;
		}
		if (this.matches(data, "tui.select.down")) {
			if (this.displayed.length === 0) return;
			this.selectedIndex = (this.selectedIndex + 1) % this.displayed.length;
			this.invalidate();
			this.tui.requestRender();
			return;
		}

		if (this.matches(data, "tui.select.confirm")) {
			if (this.displayed.length === 0) return;
			const row = this.displayed[this.selectedIndex];
			if (row) {
				this.done({ type: "select", name: row.name, filter: this.filter, query: this.query });
			}
			return;
		}

		if (this.matches(data, "tui.editor.deleteCharBackward")) {
			if (this.query === "") return;
			const chars = Array.from(this.query);
			chars.pop();
			this.query = chars.join("");
			this.selectedIndex = 0;
			this.refresh();
			return;
		}

		const printable = decodePrintableKey(data);
		if (printable !== undefined) {
			this.query += printable;
			this.selectedIndex = 0;
			this.refresh();
			return;
		}
		// Plain printable input (the common case) is not decoded by
		// decodePrintableKey, which only handles Kitty / modifyOtherKeys
		// sequences. Mirror pi's tree selector: append any control-free chunk.
		if (data.length > 0 && !hasControlChars(data)) {
			this.query += data;
			this.selectedIndex = 0;
			this.refresh();
		}
	}

	private hintLine(): string {
		const parts = [
			`${this.keys(FILTER_KEYBINDINGS.all)} all`,
			`${this.keys(FILTER_KEYBINDINGS.default)} default`,
			`${this.keys(FILTER_KEYBINDINGS.auto)} auto`,
			`${this.keys(FILTER_KEYBINDINGS.deferred)} deferred`,
			`${this.keys(CYCLE_FORWARD_KEYBINDING)} next`,
			`${this.keys(CYCLE_BACKWARD_KEYBINDING)} prev`,
			`${this.keys("tui.select.cancel")} clear/exit`,
			`${this.keys("tui.select.confirm")} select`,
		];
		return parts.join(" · ");
	}

	invalidate(): void {
		this.cachedLines = undefined;
		this.cachedWidth = undefined;
	}

	render(width: number): readonly string[] {
		if (this.cachedLines !== undefined && this.cachedWidth === width) {
			return this.cachedLines;
		}
		const lines: string[] = [];
		const searchLabel = this.query === "" ? "(none)" : this.query;
		lines.push(
			truncateToWidth(
				`Skills — filter: ${this.filter} · search: ${searchLabel} · ${this.displayed.length}/${this.allRows.length}`,
				width,
			),
		);
		lines.push(truncateToWidth(this.hintLine(), width));

		if (this.displayed.length === 0) {
			lines.push(truncateToWidth("No skills match the current filter/search.", width));
		} else {
			const start = Math.max(
				0,
				Math.min(
					this.selectedIndex - Math.floor(MAX_VISIBLE_ROWS / 2),
					Math.max(0, this.displayed.length - MAX_VISIBLE_ROWS),
				),
			);
			const end = Math.min(this.displayed.length, start + MAX_VISIBLE_ROWS);
			for (let index = start; index < end; index += 1) {
				const row = this.displayed[index];
				if (!row) continue;
				const prefix = index === this.selectedIndex ? "> " : "  ";
				const content = truncateToWidth(formatSkillRow(row), Math.max(0, width - 2));
				lines.push(truncateToWidth(prefix + content, width));
			}
		}

		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}
}

export async function runTuiSkillsList(
	ctx: ExtensionCommandContext,
	state: SkillsUiState,
): Promise<void> {
	let filter: FilterValue = "all";
	let query = "";

	for (;;) {
		const rows = state.rows();
		const result = await ctx.ui.custom<TuiListResult>(
			(tui, theme, keybindings, done) =>
				new SkillsListComponent({ rows, filter, query, keybindings, tui, theme, done }),
		);
		if (!result || result.type === "exit") return;
		filter = result.filter;
		query = result.query;

		const skill = state.rows().find((row) => row.name === result.name);
		if (!skill) continue;

		const action = await ctx.ui.select(skill.name, ACTION_OPTIONS);
		if (action === undefined || action === "Back") continue;

		if (action === "Show description") {
			state.notify(`${skill.name}\n${skill.description}\n${skill.filePath}`, "info");
			continue;
		}

		const pin = actionToPin(action);
		if (!pin) continue;
		try {
			await state.setPin(skill.name, pin);
			state.notify(`${skill.name} pinned to ${pin}.`, "info");
		} catch (error) {
			state.notify(`The pin was not saved: ${errorMessage(error)}`, "error");
		}
	}
}

export async function runRpcSkillsMenu(
	ctx: ExtensionCommandContext,
	state: SkillsUiState,
): Promise<void> {
	let filter: FilterValue = "all";
	let query = "";

	for (;;) {
		const rows = state.rows();
		const displayed = searchSkills(filterSkills(rows, filter), query);
		const labels: string[] = [
			`Filter: ${filter}`,
			`Search: ${query === "" ? "(none)" : query}`,
		];
		if (query !== "") labels.push("Clear search");
		const skillStart = labels.length;
		displayed.forEach((row, index) => {
			labels.push(`${index + 1}. ${formatSkillRow(row)}`);
		});

		const selected = await ctx.ui.select(
			`Skills (${displayed.length}/${rows.length})`,
			labels,
		);
		if (selected === undefined) return;

		if (selected === labels[0]) {
			const choice = await ctx.ui.select("Filter skills:", ["all", "default", "auto", "deferred"]);
			if (choice !== undefined) filter = choice as FilterValue;
			continue;
		}

		if (selected === labels[1]) {
			const input = await ctx.ui.input("Search skills (empty clears):", query);
			if (input !== undefined) query = input.trim();
			continue;
		}

		if (query !== "" && selected === "Clear search") {
			query = "";
			continue;
		}

		const selectedIndex = labels.indexOf(selected);
		if (selectedIndex < skillStart) continue;
		const skill = displayed[selectedIndex - skillStart];
		if (!skill) continue;

		const action = await ctx.ui.select(skill.name, ACTION_OPTIONS);
		if (action === undefined || action === "Back") continue;

		if (action === "Show description") {
			state.notify(`${skill.name}\n${skill.description}\n${skill.filePath}`, "info");
			continue;
		}

		const pin = actionToPin(action);
		if (!pin) continue;
		try {
			await state.setPin(skill.name, pin);
			state.notify(`${skill.name} pinned to ${pin}.`, "info");
		} catch (error) {
			state.notify(`The pin was not saved: ${errorMessage(error)}`, "error");
		}
	}
}

