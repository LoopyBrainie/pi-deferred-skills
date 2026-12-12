import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Classification } from "./catalog.ts";
import type { SkillInfo, StoreData, Tier } from "./types.ts";

export interface SkillsCommandState {
	/** Every visible skill, including the deferred ones. */
	visible: SkillInfo[];
	/** The current tier split. */
	current: Classification;
	/** The persisted store, used to show pin state. */
	store: StoreData;
	/** False when the extension is switched off in its configuration. */
	enabled: boolean;
	/** Change a skill's pin and persist it. */
	setPin: (name: string, tier: Tier | undefined) => Promise<void>;
}

const SUBCOMMANDS = ["list", "pin", "defer", "unpin", "show"];

/**
 * Report something to the user.
 *
 * In the TUI and in RPC mode `ctx.ui.notify` shows a notification. Where pi
 * injects no UI context the notification would be swallowed, so the message
 * goes to stderr instead: stdout belongs to the assistant answer in print
 * mode and to the event stream in JSON mode.
 *
 * Both non-interactive modes take this path. Print mode was observed in a
 * real run; JSON mode is the same code path but has no separate run yet.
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

function describeSkill(skill: SkillInfo, current: Classification, store: StoreData): string {
	const tier = current.tierByName.get(skill.name) ?? "default";
	const score = current.scores.get(skill.name) ?? 0;
	const pin = store.pins[skill.name]?.tier ?? "auto";
	return `${skill.name} — ${tier} · score ${score.toFixed(2)} · pin ${pin}`;
}

function describeCatalog(state: SkillsCommandState): string {
	const lines = state.visible.map((skill) => describeSkill(skill, state.current, state.store));
	return `${state.current.defaultNames.length} default / ${state.current.deferredNames.length} deferred\n${lines.join("\n")}`;
}

/** Handle the `/skills` command. */
export async function handleSkillsCommand(
	args: string,
	ctx: ExtensionCommandContext,
	state: SkillsCommandState,
): Promise<void> {
	const trimmed = args.trim();
	const subcommand = trimmed.split(/\s+/)[0] ?? "";
	const argument = trimmed.split(/\s+/).slice(1).join(" ").trim();

	if (subcommand === "pin" || subcommand === "defer" || subcommand === "unpin") {
		if (!state.enabled) {
			emit(ctx, "pi-skills-defer is disabled in its configuration.", "warning");
			return;
		}
		const target = state.visible.find((skill) => skill.name === argument);
		if (!target) {
			emit(ctx, `No skill named "${argument}".`, "error");
			return;
		}
		let message: string;
		if (subcommand === "unpin") {
			message = `${target.name} now follows the automatic tier.`;
		} else {
			const tier = subcommand === "pin" ? "default" : "deferred";
			message = `${target.name} pinned to ${tier}.`;
		}
		try {
			if (subcommand === "pin") await state.setPin(target.name, "default");
			else if (subcommand === "defer") await state.setPin(target.name, "deferred");
			else await state.setPin(target.name, undefined);
		} catch (error) {
			emit(
				ctx,
				`The pin was not saved: ${error instanceof Error ? error.message : String(error)}`,
				"error",
			);
			return;
		}
		emit(ctx, message, "info");
		return;
	}

	if (subcommand === "show") {
		const target = state.visible.find((skill) => skill.name === argument);
		if (!target) {
			emit(ctx, `No skill named "${argument}".`, "error");
			return;
		}
		emit(ctx, `${target.name}\n${target.description}\n${target.filePath}`, "info");
		return;
	}

	if (subcommand === "list" || (!ctx.hasUI && trimmed !== "")) {
		if (subcommand !== "list") {
			emit(ctx, `Unknown subcommand "${subcommand}".`, "error");
			return;
		}
		emit(ctx, describeCatalog(state), "info");
		return;
	}

	if (!ctx.hasUI) {
		emit(
			ctx,
			`${state.current.defaultNames.length} default / ${state.current.deferredNames.length} deferred`,
			"info",
		);
		return;
	}

	const items = state.visible.map((skill) => describeSkill(skill, state.current, state.store));
	const selected = await ctx.ui.select(
		`Skills (${state.current.defaultNames.length} default / ${state.current.deferredNames.length} deferred)`,
		items,
	);
	if (!selected) return;

	const name = selected.split(" — ")[0]?.trim() ?? "";
	const action = await ctx.ui.select(name, [
		"Pin to default",
		"Pin to deferred",
		"Clear pin (automatic)",
		"Show description",
	]);
	if (!action) return;

	if (!state.enabled) {
		ctx.ui.notify("pi-skills-defer is disabled in its configuration.", "warning");
		return;
	}

	if (action === "Show description") {
		const target = state.visible.find((skill) => skill.name === name);
		if (target) emit(ctx, `${target.description}\n${target.filePath}`, "info");
		return;
	}

	try {
		if (action === "Pin to default") await state.setPin(name, "default");
		else if (action === "Pin to deferred") await state.setPin(name, "deferred");
		else await state.setPin(name, undefined);
	} catch (error) {
		emit(
			ctx,
			`The pin was not saved: ${error instanceof Error ? error.message : String(error)}`,
			"error",
		);
	}
}

/** Argument completions for the `/skills` command. */
export function completeSkillsCommand(prefix: string): { value: string; label: string }[] | null {
	const filtered = SUBCOMMANDS.filter((option) => option.startsWith(prefix));
	return filtered.length > 0 ? filtered.map((value) => ({ value, label: value })) : null;
}
