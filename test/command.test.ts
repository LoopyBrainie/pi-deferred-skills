import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { handleSkillsCommand } from "../src/command.ts";
import type { Classification } from "../src/catalog.ts";
import { emptyStore } from "../src/store.ts";
import type { SkillInfo } from "../src/types.ts";

const visible: SkillInfo[] = [
	{
		name: "pdf-tools",
		description: "Extract text and tables from PDF files.",
		filePath: "/skills/pdf-tools/SKILL.md",
		baseDir: "/skills/pdf-tools",
		disableModelInvocation: false,
	},
];

const current: Classification = {
	defaultNames: ["pdf-tools"],
	deferredNames: [],
	tierByName: new Map([["pdf-tools", "default"]]),
	scores: new Map([["pdf-tools", 1.5]]),
};

function createContext(hasUI: boolean) {
	const notify = vi.fn();
	const ctx = {
		hasUI,
		ui: { notify, select: vi.fn(), confirm: vi.fn(), input: vi.fn() },
	} as unknown as ExtensionCommandContext;
	return { ctx, notify };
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

describe("command: where the output goes", () => {
	it("uses the UI notification when pi provides one", async () => {
		const { ctx, notify } = createContext(true);
		const streams = captureStreams();

		await handleSkillsCommand("list", ctx, {
			visible,
			current,
			store: emptyStore(),
			enabled: true,
			setPin: async () => {},
		});

		expect(notify).toHaveBeenCalledTimes(1);
		expect(String(notify.mock.calls[0]?.[0])).toContain("pdf-tools");
		expect(streams.stderr).toEqual([]);
		expect(streams.stdout).toEqual([]);
		streams.restore();
	});

	it("writes to stderr when pi provides no UI, and never to stdout", async () => {
		const { ctx, notify } = createContext(false);
		const streams = captureStreams();

		await handleSkillsCommand("list", ctx, {
			visible,
			current,
			store: emptyStore(),
			enabled: true,
			setPin: async () => {},
		});

		expect(notify).not.toHaveBeenCalled();
		expect(streams.stderr.join("")).toContain("pdf-tools");
		expect(streams.stdout).toEqual([]);
		streams.restore();
	});

	it("reports failures on stderr when pi provides no UI", async () => {
		const { ctx, notify } = createContext(false);
		const streams = captureStreams();

		await handleSkillsCommand("pin missing-skill", ctx, {
			visible,
			current,
			store: emptyStore(),
			enabled: true,
			setPin: async () => {},
		});

		expect(notify).not.toHaveBeenCalled();
		expect(streams.stderr.join("")).toContain('No skill named "missing-skill".');
		expect(streams.stdout).toEqual([]);
		streams.restore();
	});

	it("reports an unknown subcommand in TUI mode instead of opening the picker", async () => {
		const { ctx, notify } = createContext(true);
		await handleSkillsCommand("bogus", ctx, {
			visible,
			current,
			store: emptyStore(),
			enabled: true,
			setPin: async () => {},
		});
		expect(notify).toHaveBeenCalledWith('Unknown subcommand "bogus".', "error");
		expect(ctx.ui.select).not.toHaveBeenCalled();
	});

	it("reports a pin that could not be saved and does not claim success", async () => {
		const { ctx, notify } = createContext(false);
		const streams = captureStreams();
		await handleSkillsCommand("pin pdf-tools", ctx, {
			visible,
			current,
			store: emptyStore(),
			enabled: true,
			setPin: async () => {
				throw new Error("disk full");
			},
		});
		expect(notify).not.toHaveBeenCalled();
		const output = streams.stderr.join("");
		expect(output).toContain("The pin was not saved: disk full");
		expect(output).not.toContain("pdf-tools pinned to default");
		streams.restore();
	});
});
