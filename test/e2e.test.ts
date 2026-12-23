import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
	ExtensionRunner,
	SessionManager,
	createExtensionRuntime,
	createSyntheticSourceInfo,
	discoverAndLoadExtensions,
} from "@earendil-works/pi-coding-agent";
import type { Extension, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { AVAILABILITY_UPDATE_TYPE } from "../src/update.ts";
import { createSemanticModelFixture } from "./fixtures/semantic-model.ts";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function makeSkill(name: string, description: string, disableModelInvocation = false) {
	const filePath = `/skills/${name}/SKILL.md`;
	return {
		name,
		description,
		filePath,
		baseDir: `/skills/${name}`,
		sourceInfo: createSyntheticSourceInfo(filePath, { source: "test" }),
		disableModelInvocation,
	};
}

interface Harness {
	runner: ExtensionRunner;
	skills: ReturnType<typeof makeSkill>[];
	agentDir: string;
	sessionManager: SessionManager;
}

interface HarnessOptions {
	defaultSkillCount?: number;
	renderMode?: "separate" | "takeover";
	enabled?: boolean;
	store?: unknown;
	skills?: ReturnType<typeof makeSkill>[];
	newSkillDefaultPin?: "auto" | "default" | "deferred" | null;
	updateFullSkillCount?: number;
	model?: unknown;
	semanticEnabled?: boolean;
	modelDir?: string | null;
	semanticThreshold?: number;
	emitSessionStart?: boolean;
}

const noopActions = {
	sendMessage: () => {},
	sendUserMessage: () => {},
	appendEntry: () => {},
	appendUsage: () => {},
	setSessionName: () => {},
	getSessionName: () => undefined,
	setLabel: () => {},
	getActiveTools: () => [],
	getAllTools: () => [],
	getSettings: () => ({}),
	setActiveTools: () => {},
	refreshTools: () => {},
	getCommands: () => [],
	setModel: () => false,
	getThinkingLevel: () => "off",
	setThinkingLevel: () => {},
};

function contextActionsFor(model: unknown) {
	return {
		getModel: () => model,
		getScopedModels: () => [],
		isIdle: () => true,
		isProjectTrusted: () => true,
		getSignal: () => undefined,
		abort: () => {},
		hasPendingMessages: () => false,
		shutdown: () => {},
		getContextUsage: () => undefined,
		compact: () => {},
		getSystemPrompt: () => "",
	};
}

function readyPins(): Record<string, { tier: string; updatedAtMs: number }> {
	return {
		alpha: { tier: "auto", updatedAtMs: 1 },
		beta: { tier: "auto", updatedAtMs: 1 },
		gamma: { tier: "auto", updatedAtMs: 1 },
	};
}

function defaultStore(): unknown {
	return { version: 1, usage: {}, pins: readyPins() };
}

async function loadRunner(
	agentDir: string,
	options: {
		sessionManager?: SessionManager;
		model?: unknown;
		emitSessionStart?: boolean;
	} = {},
): Promise<ExtensionRunner> {
	const loaded = await discoverAndLoadExtensions([projectRoot], projectRoot, agentDir);
	expect(loaded.errors).toEqual([]);
	expect(loaded.extensions.length).toBe(1);

	const sessionManager = options.sessionManager ?? SessionManager.inMemory(projectRoot);
	const runner = new ExtensionRunner(
		loaded.extensions as Extension[],
		createExtensionRuntime(),
		projectRoot,
		sessionManager,
		{} as unknown as ModelRegistry,
	);
	runner.bindCore(
		noopActions as never,
		contextActionsFor(options.model) as never,
	);

	if (options.emitSessionStart !== false) {
		await runner.emit({ type: "session_start", reason: "startup" } as never);
	}
	return runner;
}

/**
 * Load the real package through pi's own extension loader and drive the
 * lifecycle events the extension listens to.
 *
 * This is the end-to-end check that jiti can load the shipped TypeScript, that
 * the manifest points at a real entry point, and that the event wiring
 * produces the expected prompt changes.
 */
async function harness(options: HarnessOptions = {}): Promise<Harness> {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-agent-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;

	mkdirSync(join(agentDir, "pi-skills-defer"), { recursive: true });
	writeFileSync(
		join(agentDir, "pi-skills-defer", "config.json"),
		JSON.stringify({
			version: 1,
			defaultSkillCount: options.defaultSkillCount ?? 8,
			renderMode: options.renderMode ?? "separate",
			enabled: options.enabled ?? true,
			newSkillDefaultPin:
				options.newSkillDefaultPin === undefined ? "auto" : options.newSkillDefaultPin,
			...(options.updateFullSkillCount === undefined
				? {}
				: { updateFullSkillCount: options.updateFullSkillCount }),
			...(options.semanticEnabled === undefined
				? {}
				: { semanticEnabled: options.semanticEnabled }),
			...(options.modelDir === undefined ? {} : { modelDir: options.modelDir }),
			...(options.semanticThreshold === undefined
				? {}
				: { semanticThreshold: options.semanticThreshold }),
		}),
	);
	writeFileSync(
		join(agentDir, "pi-skills-defer", "data.json"),
		JSON.stringify(options.store ?? defaultStore()),
	);

	const sessionManager = SessionManager.inMemory(projectRoot);
	const runner = await loadRunner(agentDir, {
		sessionManager,
		model: options.model,
		emitSessionStart: options.emitSessionStart,
	});
	const skills =
		options.skills ?? [
			makeSkill("alpha", "Extract text and tables from PDF files."),
			makeSkill("beta", "Convert spreadsheets between CSV and other formats."),
			makeSkill("gamma", "Run database migrations against a local database."),
		];

	return { runner, skills, agentDir, sessionManager };
}

async function runBeforeAgentStartWith(
	harnessValue: Harness,
	{
		messageType = "user",
		prompt = "hello",
		selectedTools = ["read", "bash", "edit", "write"],
		hiddenTools = [] as string[],
		sections = {} as Record<string, string>,
		forceSystemPrompt,
		skills = harnessValue.skills,
	}: {
		messageType?: "user" | "custom";
		prompt?: string;
		selectedTools?: string[];
		hiddenTools?: string[];
		sections?: Record<string, string>;
		forceSystemPrompt?: string;
		skills?: ReturnType<typeof makeSkill>[];
	} = {},
) {
	const trigger =
		messageType === "custom"
			? {
					messageType: "custom" as const,
					message: {
						role: "custom" as const,
						customType: "test-custom",
						content: prompt,
						display: false,
						timestamp: Date.now(),
					},
			  }
			: { messageType: "user" as const, prompt, images: undefined };
	return harnessValue.runner.emitBeforeAgentStart(trigger, {
		cwd: projectRoot,
		skills,
		selectedTools,
		hiddenTools,
		sections,
		...(forceSystemPrompt === undefined ? {} : { forceSystemPrompt }),
	});
}

async function runBeforeAgentStart(
	harnessValue: Harness,
	selectedTools = ["read", "bash", "edit", "write"],
	skills = harnessValue.skills,
) {
	return runBeforeAgentStartWith(harnessValue, { selectedTools, skills });
}

function persistBeforeAgentStartMessages(
	harnessValue: Harness,
	result: Awaited<ReturnType<typeof runBeforeAgentStartWith>>,
): string[] {
	return result.messages.map((message) =>
		harnessValue.sessionManager.appendCustomMessageEntry(
			message.customType,
			message.content,
			message.display,
			message.details,
		),
	);
}

async function runSkillsCommandDetailed(
	harnessValue: Harness,
	args: string,
	skills = harnessValue.skills,
	options: {
		selects?: Array<string | undefined>;
		inputs?: Array<string | undefined>;
		confirms?: boolean[];
		mode?: string;
	} = {},
) {
	const notifications: Array<{ message: string; level?: string }> = [];
	const selectCalls: Array<{ title: string; options: string[] }> = [];
	const inputCalls: Array<{ title: string; placeholder: string | undefined }> = [];
	const confirmCalls: Array<{ title: string; message: string }> = [];
	const selectQueue = [...(options.selects ?? [])];
	const inputQueue = [...(options.inputs ?? [])];
	const confirmQueue = [...(options.confirms ?? [])];
	let customCalls = 0;
	const command = harnessValue.runner.getRegisteredCommands().find((entry) => entry.name === "skills");
	expect(command).toBeDefined();
	await command?.handler(args, {
		hasUI: true,
		mode: options.mode ?? "rpc",
		ui: {
			notify: (message: string, level?: string) => notifications.push({ message, level }),
			select: async (title: string, opts: string[]) => {
				selectCalls.push({ title, options: opts });
				return selectQueue.shift();
			},
			input: async (title: string, placeholder?: string) => {
				inputCalls.push({ title, placeholder });
				return inputQueue.shift();
			},
			confirm: async (title: string, message: string) => {
				confirmCalls.push({ title, message });
				return confirmQueue.shift() ?? true;
			},
			custom: async () => {
				customCalls += 1;
				return undefined;
			},
		},
		getSystemPromptOptions: () => ({ skills }),
	} as never);
	return {
		notifications,
		messages: notifications.map((entry) => entry.message),
		selectCalls,
		inputCalls,
		confirmCalls,
		getCustomCalls: () => customCalls,
	};
}

async function runSkillsCommand(harnessValue: Harness, args: string, skills = harnessValue.skills) {
	const { messages } = await runSkillsCommandDetailed(harnessValue, args, skills);
	return messages;
}

function installUi(runner: ExtensionRunner, mode: "tui" | "rpc" = "rpc") {
	const notify = vi.fn();
	runner.setUIContext(
		{
			notify,
			select: async () => undefined,
			confirm: async () => false,
			input: async () => undefined,
			custom: async () => undefined,
		} as never,
		mode,
	);
	return notify;
}

function readStore(harnessValue: Harness) {
	const dataPath = join(harnessValue.agentDir, "pi-skills-defer", "data.json");
	return JSON.parse(readFileSync(dataPath, "utf-8")) as {
		usage: Record<string, { useCount: number; lastUsedAtMs: number; firstSeenAtMs: number }>;
		pins: Record<string, { tier: string | null; updatedAtMs: number }>;
	};
}

function readConfig(harnessValue: Harness) {
	return JSON.parse(
		readFileSync(join(harnessValue.agentDir, "pi-skills-defer", "config.json"), "utf-8"),
	) as Record<string, unknown>;
}

async function emitRead(harnessValue: Harness, path: string, isError = false) {
	await harnessValue.runner.emit({
		type: "tool_result",
		toolCallId: "call-1",
		toolName: "read",
		input: { path },
		content: [],
		isError,
	} as never);
}

function staleUsageStore(nowMs: number) {
	const old = nowMs - 60 * 24 * 60 * 60 * 1_000;
	return {
		version: 1,
		usage: {
			alpha: { useCount: 2, lastUsedAtMs: old, firstSeenAtMs: old },
			beta: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: old },
		},
		pins: readyPins(),
	};
}

describe("e2e: the package loads through pi's own extension loader", () => {
	it("registers the search tool and the skills command", async () => {
		const { runner } = await harness();
		expect(runner.getToolDefinition("skills_search")).toBeDefined();
		const command = runner.getRegisteredCommands().find((entry) => entry.name === "skills");
		expect(command).toBeDefined();
		expect(command?.description).toBe(
			"Inspect the skill catalog, pin or reset skills, and edit pi-skills-defer settings.",
		);
	});

	it("does not register the search tool when the extension is disabled", async () => {
		const { runner } = await harness({ enabled: false });
		expect(runner.getToolDefinition("skills_search")).toBeUndefined();
	});

	it("does not register the search tool when the default policy is missing", async () => {
		const { runner } = await harness({ newSkillDefaultPin: null });
		expect(runner.getToolDefinition("skills_search")).toBeUndefined();
		expect(runner.getRegisteredCommands().some((command) => command.name === "skills")).toBe(true);
	});
});

describe("e2e: before_agent_start splits the catalog", () => {
	it("removes the deferred skills from pi's native list and adds a namespaced section", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const result = await runBeforeAgentStart(value);

		expect(result.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha"]);
		expect(result.systemPromptOptions.sections.pi_skills_deferred).toBeDefined();
		expect(result.systemPromptOptions.sections.pi_skills_deferred).toContain("<name>beta</name>");
		expect(result.systemPromptOptions.sections.pi_skills_deferred).not.toContain("<description>");
		expect(result.systemPromptOptions.sections.skills).toBeUndefined();
	});

	it("is a no-op when every skill keeps its description", async () => {
		const value = await harness({ defaultSkillCount: 99 });
		const result = await runBeforeAgentStart(value);

		expect(result.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(result.systemPromptOptions.sections).toEqual({});
	});

	it("is a no-op when the extension is disabled", async () => {
		const value = await harness({ defaultSkillCount: 1, enabled: false });
		const result = await runBeforeAgentStart(value);

		expect(result.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(result.systemPromptOptions.sections).toEqual({});
	});

	it("produces the same bytes on a second run", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const first = await runBeforeAgentStart(value);
		const second = await runBeforeAgentStart(value);

		expect(second.systemPromptOptions.sections.pi_skills_deferred).toBe(
			first.systemPromptOptions.sections.pi_skills_deferred,
		);
		expect(second.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(
			first.systemPromptOptions.skills.map((skill) => skill.name),
		);
	});

	it("merges both tiers into one block in takeover mode", async () => {
		const value = await harness({ defaultSkillCount: 1, renderMode: "takeover" });
		const result = await runBeforeAgentStart(value);

		const skillsSection = result.systemPromptOptions.sections.skills;
		expect(skillsSection).toBeDefined();
		expect(skillsSection).toContain("<name>alpha</name>");
		expect(skillsSection).toContain("<name>beta</name>");
		expect(skillsSection).toContain("<name>gamma</name>");
		// the default entry keeps its description
		expect(skillsSection).toContain("Extract text and tables from PDF files.");
		// the deferred entries carry none
		expect(skillsSection).not.toContain("Convert spreadsheets between CSV and other formats.");
		expect(skillsSection).not.toContain("Run database migrations against a local database.");
		// and the native list is left alone: the merged block replaces it
		expect(result.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
	});
});

describe("e2e: the search tool finds a deferred skill", () => {
	it("returns the name, description and location", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);

		const tool = value.runner.getToolDefinition("skills_search");
		expect(tool).toBeDefined();
		const result = await tool?.execute?.(
			"call-1",
			{ query: "convert a spreadsheet to csv" },
			undefined,
			undefined,
			{} as never,
		);
		const text = (result?.content?.[0] as { text?: string } | undefined)?.text ?? "";
		expect(text).toContain("beta");
		expect(text).toContain("Convert spreadsheets between CSV and other formats.");
		expect(text).toContain("/skills/beta/SKILL.md");
	});

	it("says so plainly when nothing matches", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);

		const tool = value.runner.getToolDefinition("skills_search");
		const result = await tool?.execute?.(
			"call-2",
			{ query: "kubernetes helm chart rollout" },
			undefined,
			undefined,
			{} as never,
		);
		const text = (result?.content?.[0] as { text?: string } | undefined)?.text ?? "";
		expect(text).toContain("No deferred skill matched");
	});
});

describe("e2e: reading a skill file is recorded as usage", () => {
	it("writes the usage store", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);

		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);

		expect(readStore(value).usage.beta?.useCount).toBe(1);
	});

	it("keeps recording usage after the first flush", async () => {
		const value = await harness({
			defaultSkillCount: 1,
			store: {
				version: 1,
				usage: { beta: { useCount: 5, lastUsedAtMs: 0, firstSeenAtMs: 0 } },
				pins: readyPins(),
			},
		});
		await runBeforeAgentStart(value);

		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);
		expect(readStore(value).usage.beta?.useCount).toBe(6);

		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);
		expect(readStore(value).usage.beta?.useCount).toBe(7);
	});

	it("does not count a read that failed", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);

		await emitRead(value, "/skills/beta/SKILL.md", true);
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);

		// the skill was seen, but never used: neither the counter nor the
		// timestamp moved, so it is not promoted and it is still protected
		const usage = readStore(value).usage.beta;
		expect(usage?.useCount).toBe(0);
		expect(usage?.lastUsedAtMs).toBe(0);
	});

	it("counts an explicit /skill invocation as a use", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await value.runner.emitBeforeAgentStart(
			{
				messageType: "user",
				prompt:
					'<skill name="beta" location="/skills/beta/SKILL.md">\nDo the thing.\n</skill>',
				images: undefined,
			},
			{
				cwd: projectRoot,
				skills: value.skills,
				selectedTools: ["read", "bash"],
				hiddenTools: [],
				sections: {},
			},
		);
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);

		expect(readStore(value).usage.beta?.useCount).toBe(1);
	});

	it("does not count a prompt that mentions a skill without expanding it", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await value.runner.emitBeforeAgentStart(
			{ messageType: "user", prompt: "please use /skill:beta", images: undefined },
			{
				cwd: projectRoot,
				skills: value.skills,
				selectedTools: ["read", "bash"],
				hiddenTools: [],
				sections: {},
			},
		);
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);

		expect(readStore(value).usage.beta?.useCount).toBe(0);
	});
});

describe("e2e: epoch and fingerprint boundaries", () => {
	it("recomputes tiers when /skills is read after a compaction", async () => {
		const skills = [
			makeSkill("alpha", "Extract text and tables from PDF files."),
			makeSkill("beta", "Convert spreadsheets between CSV and other formats."),
		];
		const value = await harness({
			defaultSkillCount: 1,
			store: staleUsageStore(Date.now()),
			skills,
		});
		const first = await runBeforeAgentStart(value);
		expect(first.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha"]);

		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "session_compact" } as never);

		const messages = await runSkillsCommand(value, "list", skills);
		expect(messages.join("\n")).toContain("beta — default");
		expect(messages.join("\n")).toContain("alpha — deferred");

		const second = await runBeforeAgentStart(value);
		expect(second.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["beta"]);
	});

	it("does not promote skills when a read-only /skills command runs with a hidden skill present", async () => {
		const skills = [
			makeSkill("alpha", "Extract text and tables from PDF files."),
			makeSkill("beta", "Convert spreadsheets between CSV and other formats."),
			makeSkill("hidden", "Hidden from model invocation.", true),
		];
		const value = await harness({
			defaultSkillCount: 1,
			store: staleUsageStore(Date.now()),
			skills,
		});
		const first = await runBeforeAgentStart(value);
		expect(first.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha", "hidden"]);

		await emitRead(value, "/skills/beta/SKILL.md");
		const messages = await runSkillsCommand(value, "list", skills);
		expect(messages.join("\n")).toContain("alpha — default");
		expect(messages.join("\n")).toContain("beta — deferred");

		const second = await runBeforeAgentStart(value);
		expect(second.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha", "hidden"]);
	});

	it("recomputes tiers when the skill set changes within one process", async () => {
		const skills = [
			makeSkill("alpha", "Extract text and tables from PDF files."),
			makeSkill("beta", "Convert spreadsheets between CSV and other formats."),
		];
		const value = await harness({
			defaultSkillCount: 1,
			store: staleUsageStore(Date.now()),
			skills,
		});
		const first = await runBeforeAgentStart(value);
		expect(first.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha"]);

		const gamma = makeSkill("gamma", "Run database migrations against a local database.");
		const second = await runBeforeAgentStart(value, undefined, [...skills, gamma]);
		expect(second.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["gamma"]);
	});

	it("flushes pending usage on session_shutdown", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);
		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "session_shutdown" } as never);
		expect(readStore(value).usage.beta?.useCount).toBe(1);
	});

	it("flushes pending usage before re-reading the store on session_start", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);
		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "session_start", reason: "startup" } as never);
		expect(readStore(value).usage.beta?.useCount).toBe(1);
	});
});

describe("e2e: passthrough when the catalog is not ready", () => {
	it("passes through and notifies once per session when the default policy is missing", async () => {
		const value = await harness({ defaultSkillCount: 1, newSkillDefaultPin: null });
		const notify = installUi(value.runner, "rpc");

		const first = await runBeforeAgentStart(value);
		expect(first.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(first.systemPromptOptions.sections).toEqual({});
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(
			"Skills catalog is not ready yet. Run /skills to finish setup.",
			"warning",
		);

		const second = await runBeforeAgentStart(value);
		expect(second.systemPromptOptions.sections).toEqual({});
		expect(notify).toHaveBeenCalledTimes(1);

		// session_start resets the notified flag but keeps the instance latched.
		await value.runner.emit({ type: "session_start", reason: "startup" } as never);
		const third = await runBeforeAgentStart(value);
		expect(third.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(third.systemPromptOptions.sections).toEqual({});
		expect(notify).toHaveBeenCalledTimes(2);

		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);
		expect(readStore(value).usage.beta).toBeUndefined();
	});

	it("passes through when a visible skill has no pin and returns empty search hits", async () => {
		const store = {
			version: 1,
			usage: {},
			pins: { alpha: { tier: "auto", updatedAtMs: 1 } },
		};
		const value = await harness({ defaultSkillCount: 1, store });
		const notify = installUi(value.runner, "rpc");

		const result = await runBeforeAgentStart(value);
		expect(result.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(result.systemPromptOptions.sections).toEqual({});
		expect(notify).toHaveBeenCalledTimes(1);

		const tool = value.runner.getToolDefinition("skills_search");
		expect(tool).toBeDefined();
		const searchResult = await tool?.execute?.(
			"call-1",
			{ query: "convert a spreadsheet to csv" },
			undefined,
			undefined,
			{} as never,
		);
		const text = (searchResult?.content?.[0] as { text?: string } | undefined)?.text ?? "";
		expect(text).toBe(
			'No deferred skill matched "convert a spreadsheet to csv". Try different wording, or read a candidate skill file directly if its name looks relevant.',
		);
		expect(searchResult?.details).toEqual({ hits: [] });

		await emitRead(value, "/skills/beta/SKILL.md");
		await value.runner.emit({ type: "agent_settled", aborted: false } as never);
		expect(readStore(value).usage.beta).toBeUndefined();
	});

	it("clears the cached classification and search index when a new unpinned skill latches passthrough", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		await runBeforeAgentStart(value);
		const tool = value.runner.getToolDefinition("skills_search");
		expect(tool).toBeDefined();

		const before = await tool?.execute?.(
			"call-1",
			{ query: "convert a spreadsheet to csv" },
			undefined,
			undefined,
			{} as never,
		);
		const beforeText = (before?.content?.[0] as { text?: string } | undefined)?.text ?? "";
		expect(beforeText).toContain("beta");

		const delta = makeSkill("delta", "Roll out Helm charts.");
		const after = await runBeforeAgentStart(value, undefined, [...value.skills, delta]);
		expect(after.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
			"delta",
		]);
		expect(after.systemPromptOptions.sections).toEqual({});

		const cached = await tool?.execute?.(
			"call-2",
			{ query: "convert a spreadsheet to csv" },
			undefined,
			undefined,
			{} as never,
		);
		const cachedText = (cached?.content?.[0] as { text?: string } | undefined)?.text ?? "";
		expect(cachedText).toContain("No deferred skill matched");
		expect(cached?.details).toEqual({ hits: [] });
	});

	it("latches passthrough when /skills runs before the first event, and /reload activates a new instance", async () => {
		const value = await harness({ defaultSkillCount: 1, newSkillDefaultPin: null });

		const { notifications } = await runSkillsCommandDetailed(value, "setting auto");
		expect(notifications).toEqual([
			{
				message: "newSkillDefaultPin set to auto. Run /reload to apply the changes.",
				level: "info",
			},
		]);
		expect(readConfig(value).newSkillDefaultPin).toBe("auto");

		const notify = installUi(value.runner, "rpc");
		const before = await runBeforeAgentStart(value);
		expect(before.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(before.systemPromptOptions.sections).toEqual({});
		// The effective catalog is now ready, so no not-ready warning is emitted.
		expect(notify).not.toHaveBeenCalled();

		const reloadedRunner = await loadRunner(value.agentDir, {
			sessionManager: value.sessionManager,
		});
		const applied = await runBeforeAgentStart({
			runner: reloadedRunner,
			skills: value.skills,
			agentDir: value.agentDir,
			sessionManager: value.sessionManager,
		});
		expect(applied.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha"]);
		expect(applied.systemPromptOptions.sections.pi_skills_deferred).toContain(
			"<name>beta</name>",
		);
	});

	it("appends the reload hint when a pin write completes the catalog", async () => {
		const store = {
			version: 1,
			usage: {},
			pins: {
				alpha: { tier: "auto", updatedAtMs: 1 },
				beta: { tier: "auto", updatedAtMs: 1 },
			},
		};
		const value = await harness({ defaultSkillCount: 1, store });
		const notify = installUi(value.runner, "rpc");
		await runBeforeAgentStart(value);
		expect(notify).toHaveBeenCalledTimes(1);

		const { notifications } = await runSkillsCommandDetailed(value, "pin gamma");
		expect(notifications).toEqual([
			{
				message: "gamma pinned to default. Run /reload to apply the changes.",
				level: "info",
			},
		]);
		expect(readStore(value).pins.gamma?.tier).toBe("default");

		const before = await runBeforeAgentStart(value);
		expect(before.systemPromptOptions.sections).toEqual({});
		expect(before.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);

		const reloadedRunner = await loadRunner(value.agentDir, {
			sessionManager: value.sessionManager,
		});
		const applied = await runBeforeAgentStart({
			runner: reloadedRunner,
			skills: value.skills,
			agentDir: value.agentDir,
			sessionManager: value.sessionManager,
		});
		expect(applied.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["gamma"]);
	});

	it("rolls back the in-memory store when a pin flush fails", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const dataPath = join(value.agentDir, "pi-skills-defer", "data.json");
		rmSync(dataPath, { force: true });
		mkdirSync(dataPath);

		const { notifications } = await runSkillsCommandDetailed(value, "pin gamma");
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toMatch(/^The pin was not saved: /);

		const list = await runSkillsCommandDetailed(value, "list");
		const output = list.messages.join("\n");
		expect(output).toMatch(/^gamma — .* · pin auto$/m);
		expect(output).not.toContain("pin default");
	});

	it("runs the S1 setup flow from /skills and writes config and pins atomically", async () => {
		const store = { version: 1, usage: {}, pins: {} };
		const value = await harness({
			defaultSkillCount: 2,
			store,
			newSkillDefaultPin: null,
		});

		const detailed = await runSkillsCommandDetailed(value, "", value.skills, {
			selects: ["auto", "default"],
		});
		expect(detailed.selectCalls).toEqual([
			{
				title: "Choose the default pin for newly discovered skills:",
				options: ["auto", "default", "deferred"],
			},
			{
				title: "Choose a pin for all 3 existing skills:",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(detailed.notifications).toEqual([
			{
				message:
					"With 3 default-pinned skills, defaultSkillCount (2) leaves no slots for auto skills; all explicit default pins are kept.",
				level: "warning",
			},
			{ message: "Setup saved. Run /reload to apply the changes.", level: "info" },
		]);
		expect(readConfig(value).newSkillDefaultPin).toBe("auto");
		const pins = readStore(value).pins;
		expect(pins.alpha?.tier).toBe("default");
		expect(pins.beta?.tier).toBe("default");
		expect(pins.gamma?.tier).toBe("default");

		const before = await runBeforeAgentStart(value);
		expect(before.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(before.systemPromptOptions.sections).toEqual({});

		const reloadedRunner = await loadRunner(value.agentDir, {
			sessionManager: value.sessionManager,
		});
		const applied = await runBeforeAgentStart({
			runner: reloadedRunner,
			skills: value.skills,
			agentDir: value.agentDir,
			sessionManager: value.sessionManager,
		});
		expect(applied.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(applied.systemPromptOptions.sections).toEqual({});
	});

	it("stays silent when the extension is disabled", async () => {
		const value = await harness({ enabled: false, defaultSkillCount: 1 });
		const notify = installUi(value.runner, "rpc");

		const result = await runBeforeAgentStart(value);
		expect(result.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(result.systemPromptOptions.sections).toEqual({});
		expect(notify).not.toHaveBeenCalled();

		const { notifications } = await runSkillsCommandDetailed(value, "");
		expect(notifications).toEqual([
			{ message: "pi-skills-defer is disabled in its configuration.", level: "warning" },
		]);
	});
});

function autoPinsFor(skills: ReturnType<typeof makeSkill>[]) {
	return Object.fromEntries(
		skills.map((skill) => [skill.name, { tier: "auto", updatedAtMs: 1 }]),
	);
}

function appendSearchResult(
	value: Harness,
	hits: Array<{ name: string; description?: string; location?: string; score?: number }>,
	isError = false,
) {
	value.sessionManager.appendMessage({
		role: "toolResult",
		toolCallId: "call-search",
		toolName: "skills_search",
		content: [{ type: "text", text: "Matching deferred skills" }],
		isError,
		details: { hits },
		timestamp: Date.now(),
	} as never);
}

function writeMeasurementSkills(agentDir: string, count = 331) {
	const skills: ReturnType<typeof makeSkill>[] = [];
	for (let index = 1; index <= count; index += 1) {
		const suffix = String(index).padStart(3, "0");
		const name = `fixture-skill-${suffix}`;
		const dir = join(agentDir, "skills", name);
		mkdirSync(dir, { recursive: true });
		const filePath = join(dir, "SKILL.md");
		const description = `Synthetic fixture skill ${suffix} for indexing probes.`;
		const triggers = index === 9 ? ["measurement-only-trigger"] : [];
		const lines = ["---", `name: ${name}`, `description: ${description}`];
		if (triggers.length > 0) {
			lines.push("triggers:");
			for (const trigger of triggers) lines.push(`  - ${trigger}`);
		}
		lines.push("---", "", `# ${name}`, "", "Fixture body.", "");
		writeFileSync(filePath, lines.join("\n"));
		skills.push({
			name,
			description,
			filePath,
			baseDir: dir,
			sourceInfo: createSyntheticSourceInfo(filePath, { source: "measurement" }),
			disableModelInvocation: false,
		});
	}
	return skills;
}

describe("e2e: availability update push", () => {
	it("pushes matching deferred skills as a hidden custom message", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const result = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(result.messages).toHaveLength(1);
		const message = result.messages[0]!;
		expect(message.customType).toBe(AVAILABILITY_UPDATE_TYPE);
		expect(message.display).toBe(false);
		expect(message.details).toEqual({ full: ["gamma"], nameOnly: [] });
		expect(message.content).toContain("<system-availability-update>");
		expect(message.content).toContain("<name>gamma</name>");
		expect(message.content).toContain(
			"<description>Run database migrations against a local database.</description>",
		);
		expect(message.content).not.toContain("<name>alpha</name>");
		expect(message.content).not.toContain("<name>beta</name>");
	});

	it("does not repeat a full description on the next turn", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(first.messages).toHaveLength(1);
		persistBeforeAgentStartMessages(value, first);

		const second = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(second.messages).toHaveLength(0);
	});

	it("suppresses later pushes after a successful skills_search tool result", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		appendSearchResult(value, [
			{
				name: "gamma",
				description: "Run database migrations against a local database.",
				location: "/skills/gamma/SKILL.md",
				score: 1,
			},
		]);
		const result = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(result.messages).toHaveLength(0);
	});

	it("does not treat a failed skills_search tool result as sent", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		appendSearchResult(value, [{ name: "gamma" }], true);
		const result = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(result.messages).toHaveLength(1);
		expect(result.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });
	});

	it("dedupes name-only entries and upgrades them when they enter full slots", async () => {
		const skills = [
			makeSkill("first", "Covers database migration workflows."),
			makeSkill("second", "Also covers database migration workflows."),
		];
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: { version: 1, usage: {}, pins: autoPinsFor(skills) },
			updateFullSkillCount: 1,
		});

		const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(first.messages).toHaveLength(1);
		expect(first.messages[0]!.details).toEqual({
			full: ["first"],
			nameOnly: ["second"],
		});
		persistBeforeAgentStartMessages(value, first);

		const second = await runBeforeAgentStartWith(value, { prompt: "second" });
		expect(second.messages).toHaveLength(1);
		expect(second.messages[0]!.details).toEqual({ full: ["second"], nameOnly: [] });
		expect(second.messages[0]!.content).toContain(
			"<description>Also covers database migration workflows.</description>",
		);
		expect(second.messages[0]!.content).not.toContain("<name>first</name>");
	});

	it("sends only name-only entries when updateFullSkillCount is 0", async () => {
		const skills = [
			makeSkill("first", "Covers database migration workflows."),
			makeSkill("second", "Also covers database migration workflows."),
		];
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: { version: 1, usage: {}, pins: autoPinsFor(skills) },
			updateFullSkillCount: 0,
		});
		const result = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(result.messages).toHaveLength(1);
		expect(result.messages[0]!.details).toEqual({
			full: [],
			nameOnly: ["first", "second"],
		});
		expect(result.messages[0]!.content).toContain(
			"Some skills matching the current message are listed by name only",
		);
		expect(result.messages[0]!.content).not.toContain("<description>");
	});

	it("resends after a context_edit deletes the update and respects non-empty replacements", async () => {
		const replacedValue = await harness({ defaultSkillCount: 1 });
		const replacedFirst = await runBeforeAgentStartWith(replacedValue, {
			prompt: "database migration",
		});
		const [replacedId] = persistBeforeAgentStartMessages(replacedValue, replacedFirst);
		replacedValue.sessionManager.appendContextEdit(replacedId!, { content: "trimmed" });
		const afterReplace = await runBeforeAgentStartWith(replacedValue, {
			prompt: "database migration",
		});
		expect(afterReplace.messages).toHaveLength(0);

		const deletedValue = await harness({ defaultSkillCount: 1 });
		const deletedFirst = await runBeforeAgentStartWith(deletedValue, {
			prompt: "database migration",
		});
		const [deletedId] = persistBeforeAgentStartMessages(deletedValue, deletedFirst);
		deletedValue.sessionManager.appendContextEdit(deletedId!, null);
		const afterDelete = await runBeforeAgentStartWith(deletedValue, {
			prompt: "database migration",
		});
		expect(afterDelete.messages).toHaveLength(1);
		expect(afterDelete.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });

		// A later non-null edit for the same target wins over the earlier delete.
		deletedValue.sessionManager.appendContextEdit(deletedId!, { content: "restored" });
		const afterRestore = await runBeforeAgentStartWith(deletedValue, {
			prompt: "database migration",
		});
		expect(afterRestore.messages).toHaveLength(0);
	});

	it("retains dedupe for updates inside the compaction retained range", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const keepFrom = value.sessionManager.appendMessage({
			role: "user",
			content: "first",
			timestamp: Date.now(),
		} as never);
		const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		persistBeforeAgentStartMessages(value, first);
		value.sessionManager.appendCompaction("summary", keepFrom, 100);
		await value.runner.emit({ type: "session_compact" } as never);

		const second = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(second.messages).toHaveLength(0);
	});

	it("allows resending after compaction drops the old update", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		persistBeforeAgentStartMessages(value, first);
		const keepFrom = value.sessionManager.appendMessage({
			role: "user",
			content: "later",
			timestamp: Date.now(),
		} as never);
		value.sessionManager.appendCompaction("summary", keepFrom, 100);
		await value.runner.emit({ type: "session_compact" } as never);

		const second = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(second.messages).toHaveLength(1);
		expect(second.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });
	});

	it("skips the whole turn for a live /skill: block including residual text", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const prompt =
			'<skill name="gamma" location="/skills/gamma/SKILL.md">\nDo the thing.\n</skill>\n\nplease do database migration';
		const result = await runBeforeAgentStartWith(value, { prompt });
		expect(result.messages).toHaveLength(0);
	});

	it("does not skip for a stale skill block or a plain slash mention", async () => {
		const staleValue = await harness({ defaultSkillCount: 1 });
		const stale = await runBeforeAgentStartWith(staleValue, {
			prompt:
				'<skill name="missing" location="/skills/missing/SKILL.md">\nDo the thing.\n</skill>\n\ndatabase migration',
		});
		expect(stale.messages).toHaveLength(1);
		expect(stale.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });

		const mentionValue = await harness({ defaultSkillCount: 1 });
		const mention = await runBeforeAgentStartWith(mentionValue, {
			prompt: "use /skill:gamma for database migration",
		});
		expect(mention.messages).toHaveLength(1);
	});

	it("does not trigger on custom messages", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const result = await runBeforeAgentStartWith(value, {
			messageType: "custom",
			prompt: "database migration",
		});
		expect(result.messages).toHaveLength(0);
	});

	it("skips pushes while disabled, passthrough, forced or without a reader", async () => {
		const disabled = await harness({ defaultSkillCount: 1, enabled: false });
		expect(
			(await runBeforeAgentStartWith(disabled, { prompt: "database migration" })).messages,
		).toHaveLength(0);

		const passthrough = await harness({ defaultSkillCount: 1, newSkillDefaultPin: null });
		expect(
			(await runBeforeAgentStartWith(passthrough, { prompt: "database migration" })).messages,
		).toHaveLength(0);

		const forced = await harness({ defaultSkillCount: 1 });
		expect(
			(
				await runBeforeAgentStartWith(forced, {
					prompt: "database migration",
					forceSystemPrompt: "FORCED",
				})
			).messages,
		).toHaveLength(0);

		const noReader = await harness({ defaultSkillCount: 1 });
		expect(
			(
				await runBeforeAgentStartWith(noReader, {
					prompt: "database migration",
					selectedTools: ["edit", "write"],
				})
			).messages,
		).toHaveLength(0);
	});

	it("pushes in takeover mode", async () => {
		const value = await harness({ defaultSkillCount: 1, renderMode: "takeover" });
		const result = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		expect(result.messages).toHaveLength(1);
		expect(result.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });
	});
});

describe("e2e: request-time system role mapping", () => {
	const eligibleModel = {
		api: "openai-completions",
		compat: { supportsMidConvoSystemMessages: true },
	};
	const baseMessages = () => [
		{ role: "system", content: "BASE_SYSTEM", timestamp: 1 },
		{ role: "user", content: "hello", timestamp: 2 },
		{
			role: "custom",
			customType: AVAILABILITY_UPDATE_TYPE,
			content: "<system-availability-update>\nupdate\n</system-availability-update>",
			display: false,
			timestamp: 3,
		},
		{ role: "custom", customType: "other", content: "other", display: false, timestamp: 4 },
	];

	it("maps own custom messages in place on whitelisted compatible models", async () => {
		const value = await harness({ defaultSkillCount: 1, model: eligibleModel });
		const result = await value.runner.emitContext(baseMessages() as never);
		expect(result).toEqual([
			{ role: "system", content: "BASE_SYSTEM", timestamp: 1 },
			{ role: "user", content: "hello", timestamp: 2 },
			{
				role: "system",
				content: "<system-availability-update>\nupdate\n</system-availability-update>",
				timestamp: 3,
			},
			{ role: "custom", customType: "other", content: "other", display: false, timestamp: 4 },
		]);
	});

	it("leaves messages unchanged for non-whitelisted or incompatible models", async () => {
		for (const model of [
			{ api: "anthropic-messages", compat: { supportsMidConvoSystemMessages: true } },
			{ api: "openai-completions", compat: { supportsMidConvoSystemMessages: false } },
			{ api: "openai-completions" },
		]) {
			const value = await harness({ defaultSkillCount: 1, model });
			const messages = baseMessages();
			const result = await value.runner.emitContext(messages as never);
			expect(result).toEqual(messages);
		}
	});

	it("still maps historical updates after passthrough is latched", async () => {
		const value = await harness({
			defaultSkillCount: 1,
			newSkillDefaultPin: null,
			model: eligibleModel,
		});
		await runBeforeAgentStartWith(value, { prompt: "database migration" });
		const result = await value.runner.emitContext(baseMessages() as never);
		expect(result[2]).toEqual({
			role: "system",
			content: "<system-availability-update>\nupdate\n</system-availability-update>",
			timestamp: 3,
		});
	});

	it("does not register the handler when the extension is disabled", async () => {
		const value = await harness({ defaultSkillCount: 1, enabled: false, model: eligibleModel });
		const messages = baseMessages();
		const result = await value.runner.emitContext(messages as never);
		expect(result).toEqual(messages);
	});
});

describe("e2e: availability update persists across reload, resume and fork", () => {
	it("keeps dedupe across /reload using the same session projection", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
		persistBeforeAgentStartMessages(value, first);

		const reloadedRunner = await loadRunner(value.agentDir, {
			sessionManager: value.sessionManager,
		});
		const second = await runBeforeAgentStartWith(
			{ ...value, runner: reloadedRunner },
			{ prompt: "database migration" },
		);
		expect(second.messages).toHaveLength(0);
	});

	it("keeps dedupe across resume from a persisted session file", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-session-"));
		const saved = SessionManager.create(projectRoot, sessionDir);
		saved.appendMessage({ role: "user", content: "first", timestamp: Date.now() } as never);
		saved.appendCustomMessageEntry(
			AVAILABILITY_UPDATE_TYPE,
			"<system-availability-update>\nold\n</system-availability-update>",
			false,
			{ full: ["gamma"], nameOnly: [] },
		);
		const sessionFile = saved.getSessionFile();
		expect(sessionFile).toBeDefined();

		const reopenedManager = SessionManager.open(sessionFile!);
		const reopenedRunner = await loadRunner(value.agentDir, {
			sessionManager: reopenedManager,
		});
		const result = await runBeforeAgentStartWith(
			{ ...value, runner: reopenedRunner, sessionManager: reopenedManager },
			{ prompt: "database migration" },
		);
		expect(result.messages).toHaveLength(0);
	});

	it("keeps dedupe across fork by inheriting branch history", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const sessionDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-session-"));
		const saved = SessionManager.create(projectRoot, sessionDir);
		saved.appendMessage({ role: "user", content: "first", timestamp: Date.now() } as never);
		saved.appendCustomMessageEntry(
			AVAILABILITY_UPDATE_TYPE,
			"<system-availability-update>\nold\n</system-availability-update>",
			false,
			{ full: ["gamma"], nameOnly: [] },
		);
		const sessionFile = saved.getSessionFile();
		expect(sessionFile).toBeDefined();

		const forkDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-fork-"));
		const forkedManager = SessionManager.forkFrom(sessionFile!, projectRoot, forkDir);
		const forkedRunner = await loadRunner(value.agentDir, {
			sessionManager: forkedManager,
		});
		const result = await runBeforeAgentStartWith(
			{ ...value, runner: forkedRunner, sessionManager: forkedManager },
			{ prompt: "database migration" },
		);
		expect(result.messages).toHaveLength(0);
	});
});

describe("e2e: availability update fail-soft", () => {
	it("keeps the catalog applied and warns once per session", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const projectionSpy = vi
			.spyOn(value.sessionManager, "buildSessionProjection")
			.mockImplementation(() => {
				throw new Error("boom-1");
			});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
			expect(first.messages).toHaveLength(0);
			expect(first.systemPromptOptions.skills.map((skill) => skill.name)).toEqual(["alpha"]);
			expect(first.systemPromptOptions.sections.pi_skills_deferred).toBeDefined();
			expect(errorSpy).toHaveBeenCalledTimes(1);
			expect(errorSpy.mock.calls[0]?.[0]).toContain(
				"availability update failed; skipping this turn: boom-1",
			);

			projectionSpy.mockImplementation(() => {
				throw new Error("boom-2");
			});
			await runBeforeAgentStartWith(value, { prompt: "database migration" });
			expect(errorSpy).toHaveBeenCalledTimes(1);

			await value.runner.emit({ type: "session_start", reason: "startup" } as never);
			await runBeforeAgentStartWith(value, { prompt: "database migration" });
			expect(errorSpy).toHaveBeenCalledTimes(2);
			expect(errorSpy.mock.calls[1]?.[0]).toContain("boom-2");
		} finally {
			projectionSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});
});

describe("e2e: semantic trigger pipeline", () => {
	const semanticSkills = () => [
		makeSkill("lexical-tool", "Covers database migration workflows."),
		makeSkill("atlas", "Atmospheric meteorology analysis."),
	];

	function semanticStore(skills: ReturnType<typeof makeSkill>[]) {
		return { version: 1, usage: {}, pins: autoPinsFor(skills) };
	}

	it("pushes a semantic-only skill and uses the free full slot", async () => {
		const fixture = createSemanticModelFixture();
		const skills = [makeSkill("atlas", "Atmospheric meteorology analysis.")];
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
		});
		const result = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
		expect(result.messages).toHaveLength(1);
		const message = result.messages[0]!;
		expect(message.customType).toBe(AVAILABILITY_UPDATE_TYPE);
		expect(message.display).toBe(false);
		expect(message.details).toEqual({ full: ["atlas"], nameOnly: [] });
		expect(message.content).toContain("<name>atlas</name>");
		expect(message.content).toContain("<description>Atmospheric meteorology analysis.</description>");
	});

	it("sends semantic entries to name-only when lexical skills fill the full slots", async () => {
		const fixture = createSemanticModelFixture();
		const skills = semanticSkills();
		const oneSlot = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			updateFullSkillCount: 1,
		});
		const limited = await runBeforeAgentStartWith(oneSlot, {
			prompt: "database migration zephyr forecast",
		});
		expect(limited.messages).toHaveLength(1);
		expect(limited.messages[0]!.details).toEqual({
			full: ["lexical-tool"],
			nameOnly: ["atlas"],
		});

		const twoSlots = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			updateFullSkillCount: 2,
		});
		const spare = await runBeforeAgentStartWith(twoSlots, {
			prompt: "database migration zephyr forecast",
		});
		expect(spare.messages[0]!.details).toEqual({
			full: ["lexical-tool", "atlas"],
			nameOnly: [],
		});
	});

	it("merges multi-clause results by tier and honors semanticThreshold", async () => {
		const fixture = createSemanticModelFixture({
			dim: 2,
			tokens: ["[UNK]", "zephyr", "forecast", "atlas", "atmospheric", "lexical-tool"],
			vectors: {
				zephyr: [1, 0],
				forecast: [1, 0],
				atmospheric: [0.8, 0.6],
			},
		});
		const skills = [
			makeSkill("lexical-tool", "Covers database migration workflows."),
			makeSkill("atlas", "Atmospheric"),
		];
		const strict = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			semanticThreshold: 0.9,
		});
		const rejected = await runBeforeAgentStartWith(strict, {
			prompt: "lexical-tool、zephyr forecast",
		});
		expect(rejected.messages[0]?.details).toEqual({ full: ["lexical-tool"], nameOnly: [] });

		const relaxed = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			semanticThreshold: 0.7,
		});
		const accepted = await runBeforeAgentStartWith(relaxed, {
			prompt: "lexical-tool、zephyr forecast",
		});
		expect(accepted.messages[0]?.details).toEqual({
			full: ["lexical-tool", "atlas"],
			nameOnly: [],
		});
	});

	it("dedupes semantic pushes and upgrades name-only entries to full", async () => {
		const fixture = createSemanticModelFixture();
		const skills = semanticSkills();
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			updateFullSkillCount: 1,
		});
		const first = await runBeforeAgentStartWith(value, {
			prompt: "database migration zephyr forecast",
		});
		expect(first.messages[0]!.details).toEqual({
			full: ["lexical-tool"],
			nameOnly: ["atlas"],
		});
		persistBeforeAgentStartMessages(value, first);

		const second = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
		expect(second.messages).toHaveLength(1);
		expect(second.messages[0]!.details).toEqual({ full: ["atlas"], nameOnly: [] });
		expect(second.messages[0]!.content).toContain(
			"<description>Atmospheric meteorology analysis.</description>",
		);
		persistBeforeAgentStartMessages(value, second);

		const third = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
		expect(third.messages).toHaveLength(0);
	});

	it("keeps lexical behavior silently when no model is configured", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const result = await runBeforeAgentStartWith(value, { prompt: "database migration" });
			expect(result.messages).toHaveLength(1);
			expect(result.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });
			expect(errorSpy).not.toHaveBeenCalled();
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("degrades with a single warning for an invalid modelDir or hash mismatch", async () => {
		for (const mode of ["missing", "hash"] as const) {
			const fixture = mode === "hash" ? createSemanticModelFixture() : undefined;
			if (fixture) {
				const vocabPath = join(fixture.dir, "vocab.bin");
				const bytes = readFileSync(vocabPath);
				bytes[0] = (bytes[0] ?? 0) ^ 0xff;
				writeFileSync(vocabPath, bytes);
			}
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const value = await harness({
				defaultSkillCount: 1,
				modelDir: fixture?.dir ?? "/definitely/missing/model",
			});
			try {
				const first = await runBeforeAgentStartWith(value, { prompt: "database migration" });
				expect(first.messages).toHaveLength(1);
				expect(first.messages[0]!.details).toEqual({ full: ["gamma"], nameOnly: [] });
				expect(first.systemPromptOptions.sections.pi_skills_deferred).toBeDefined();
				const warnings = errorSpy.mock.calls.filter((call) =>
					String(call[0]).includes("semantic model unavailable"),
				);
				expect(warnings).toHaveLength(1);
				expect(String(warnings[0]?.[0])).toContain(
					mode === "hash" ? "hash-mismatch" : "model-dir-invalid",
				);

				await runBeforeAgentStartWith(value, { prompt: "database migration" });
				const after = errorSpy.mock.calls.filter((call) =>
					String(call[0]).includes("semantic model unavailable"),
				);
				expect(after).toHaveLength(1);
			} finally {
				errorSpy.mockRestore();
			}
		}
	});

	it("rebuilds prototypes after an epoch change while keeping the loaded model", async () => {
		const fixture = createSemanticModelFixture({
			dim: 2,
			tokens: ["[UNK]", "zephyr", "forecast", "atlas", "atmospheric", "database", "migration"],
			vectors: {
				zephyr: [1, 0],
				forecast: [1, 0],
				atmospheric: [1, 0],
				database: [0, 1],
				migration: [0, 1],
			},
		});
		const initial = [makeSkill("atlas", "database migration")];
		const value = await harness({
			defaultSkillCount: 0,
			skills: initial,
			store: semanticStore(initial),
			modelDir: fixture.dir,
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const before = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
			expect(before.messages).toHaveLength(0);

			const updated = [makeSkill("atlas", "Atmospheric")];
			await value.runner.emit({ type: "session_compact" } as never);
			const after = await runBeforeAgentStartWith(value, {
				prompt: "zephyr forecast",
				skills: updated,
			});
			expect(after.messages).toHaveLength(1);
			expect(after.messages[0]!.details).toEqual({ full: ["atlas"], nameOnly: [] });
			expect(after.messages[0]!.content).toContain("<description>Atmospheric</description>");
			expect(errorSpy).not.toHaveBeenCalled();
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("maps semantic updates through context_with_system and keeps enabled=false silent", async () => {
		const fixture = createSemanticModelFixture();
		const model = {
			api: "openai-completions",
			compat: { supportsMidConvoSystemMessages: true },
		};
		const skills = [makeSkill("atlas", "Atmospheric meteorology analysis.")];
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			model,
		});
		const result = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
		expect(result.messages).toHaveLength(1);
		const [id] = persistBeforeAgentStartMessages(value, result);
		expect(id).toBeDefined();
		const mapped = await value.runner.emitContext([
			{ role: "system", content: "BASE", timestamp: 1 },
			{ role: "user", content: "zephyr forecast", timestamp: 2 },
			{
				role: "custom",
				customType: AVAILABILITY_UPDATE_TYPE,
				content: result.messages[0]!.content,
				display: false,
				timestamp: 3,
			},
		] as never);
		expect(mapped?.[2]).toMatchObject({ role: "system" });

		const disabled = await harness({
			defaultSkillCount: 0,
			enabled: false,
			skills,
			store: semanticStore(skills),
			modelDir: "/definitely/missing/model",
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const silent = await runBeforeAgentStartWith(disabled, { prompt: "zephyr forecast" });
			expect(silent.messages).toHaveLength(0);
			expect(errorSpy).not.toHaveBeenCalled();
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("skips semantic loading and supplements when semanticEnabled is false", async () => {
		const skills = semanticSkills();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			semanticEnabled: false,
			modelDir: "/definitely/missing/model",
		});
		try {
			const semantic = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
			expect(semantic.messages).toHaveLength(0);
			const lexical = await runBeforeAgentStartWith(value, {
				prompt: "database migration",
			});
			expect(lexical.messages).toHaveLength(1);
			expect(lexical.messages[0]!.details).toEqual({
				full: ["lexical-tool"],
				nameOnly: [],
			});
			expect(errorSpy).not.toHaveBeenCalled();
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("starts the semantic runtime lazily when session_start was skipped", async () => {
		const fixture = createSemanticModelFixture();
		const skills = [makeSkill("atlas", "Atmospheric meteorology analysis.")];
		const value = await harness({
			defaultSkillCount: 0,
			skills,
			store: semanticStore(skills),
			modelDir: fixture.dir,
			emitSessionStart: false,
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const result = await runBeforeAgentStartWith(value, { prompt: "zephyr forecast" });
			expect(result.messages).toHaveLength(1);
			expect(result.messages[0]!.details).toEqual({ full: ["atlas"], nameOnly: [] });
			expect(errorSpy).not.toHaveBeenCalled();
		} finally {
			errorSpy.mockRestore();
		}
	});
});

describe("e2e: setting and reset commands", () => {
	it("writes a config field and applies it after /reload", async () => {
		const value = await harness({ defaultSkillCount: 3 });
		const before = await runBeforeAgentStart(value);
		expect(before.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(before.systemPromptOptions.sections).toEqual({});

		const { notifications } = await runSkillsCommandDetailed(
			value,
			"setting defaultSkillCount 0",
		);
		expect(notifications).toEqual([
			{
				message: "defaultSkillCount set to 0. Run /reload to apply the changes.",
				level: "info",
			},
		]);
		expect(readConfig(value).defaultSkillCount).toBe(0);

		const still = await runBeforeAgentStart(value);
		expect(still.systemPromptOptions.skills.map((skill) => skill.name)).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(still.systemPromptOptions.sections).toEqual({});

		const reloadedRunner = await loadRunner(value.agentDir, {
			sessionManager: value.sessionManager,
		});
		const applied = await runBeforeAgentStart({
			runner: reloadedRunner,
			skills: value.skills,
			agentDir: value.agentDir,
			sessionManager: value.sessionManager,
		});
		expect(applied.systemPromptOptions.skills).toEqual([]);
		expect(applied.systemPromptOptions.sections.pi_skills_deferred).toContain(
			"<name>alpha</name>",
		);
	});

	it("fails fast when config.json is corrupt", async () => {
		const value = await harness();
		writeFileSync(
			join(value.agentDir, "pi-skills-defer", "config.json"),
			"{ not json",
		);

		const result = await runSkillsCommandDetailed(value, "setting");
		expect(result.selectCalls).toEqual([]);
		expect(result.notifications).toHaveLength(2);
		expect(result.notifications[0]?.level).toBe("error");
		expect(result.notifications[0]?.message).toMatch(/^config\.json is not valid JSON: /);
		expect(result.notifications[1]).toEqual({
			message: "Fix or remove config.json, run /reload, and retry /skills.",
			level: "warning",
		});
		expect(result.messages.join("\n")).not.toContain("enabled =");
	});

	it("resets only visible skills, preserves hidden pins and usage, and applies after /reload", async () => {
		const store = {
			version: 1,
			usage: {
				alpha: { useCount: 2, lastUsedAtMs: 1, firstSeenAtMs: 1 },
			},
			pins: {
				alpha: { tier: "auto", updatedAtMs: 1 },
				beta: { tier: "auto", updatedAtMs: 1 },
				gamma: { tier: "auto", updatedAtMs: 1 },
				hidden: { tier: "default", updatedAtMs: 1 },
			},
		};
		const value = await harness({ defaultSkillCount: 1, store });

		const result = await runSkillsCommandDetailed(value, "reset deferred");
		expect(result.notifications).toEqual([
			{ message: "All 3 visible skills pinned to deferred.", level: "info" },
		]);
		const data = readStore(value);
		expect(data.pins.alpha?.tier).toBe("deferred");
		expect(data.pins.beta?.tier).toBe("deferred");
		expect(data.pins.gamma?.tier).toBe("deferred");
		expect(data.pins.hidden?.tier).toBe("default");
		expect(data.usage.alpha?.useCount).toBe(2);

		const reloadedRunner = await loadRunner(value.agentDir, {
			sessionManager: value.sessionManager,
		});
		const applied = await runBeforeAgentStart({
			runner: reloadedRunner,
			skills: value.skills,
			agentDir: value.agentDir,
			sessionManager: value.sessionManager,
		});
		expect(applied.systemPromptOptions.skills).toEqual([]);
		expect(applied.systemPromptOptions.sections.pi_skills_deferred).toContain(
			"<name>beta</name>",
		);
	});

	it("supports the interactive reset flow with select and confirm", async () => {
		const value = await harness({ defaultSkillCount: 1 });
		const declined = await runSkillsCommandDetailed(value, "reset", value.skills, {
			selects: ["deferred"],
			confirms: [false],
		});
		expect(declined.selectCalls).toEqual([
			{
				title: "Choose a pin for all 3 visible skills:",
				options: ["auto", "default", "deferred"],
			},
		]);
		expect(declined.confirmCalls).toEqual([
			{ title: "Reset skills", message: 'Reset all 3 visible skills to "deferred"?' },
		]);
		expect(declined.notifications).toEqual([]);
		expect(readStore(value).pins.alpha?.tier).toBe("auto");

		const accepted = await runSkillsCommandDetailed(value, "reset", value.skills, {
			selects: ["deferred"],
			confirms: [true],
		});
		expect(accepted.notifications).toEqual([
			{ message: "All 3 visible skills pinned to deferred.", level: "info" },
		]);
		expect(readStore(value).pins.alpha?.tier).toBe("deferred");
	});
});

describe("e2e: measurement", () => {
	it("measurement: records cold, warm and long-session timings", async () => {
		const count = 331;
		const names = Array.from(
			{ length: count },
			(_, index) => `fixture-skill-${String(index + 1).padStart(3, "0")}`,
		);
		const store = {
			version: 1,
			usage: Object.fromEntries(
				names.map((name) => [name, { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 0 }]),
			),
			pins: Object.fromEntries(
				names.map((name) => [name, { tier: "auto", updatedAtMs: 1 }]),
			),
		};
		const value = await harness({
			store,
			newSkillDefaultPin: "auto",
			defaultSkillCount: 8,
			updateFullSkillCount: 3,
		});
		const skills = writeMeasurementSkills(value.agentDir, count);
		const run = (prompt: string) =>
			runBeforeAgentStartWith(value, { prompt, skills, selectedTools: ["read", "bash"] });

		let started = performance.now();
		const cold = await run("measurement-only-trigger");
		const coldStartMs = performance.now() - started;
		expect(cold.messages).toHaveLength(1);
		expect(cold.messages[0]!.content).toContain("<system-availability-update>");
		expect(cold.messages[0]!.content).toContain("<name>fixture-skill-009</name>");
		expect(cold.messages[0]!.content).toContain(
			"<description>Synthetic fixture skill 009 for indexing probes.</description>",
		);

		started = performance.now();
		await run("measurement-only-trigger");
		const warmMs = performance.now() - started;

		for (let index = 1; index <= 300; index += 1) {
			value.sessionManager.appendCustomMessageEntry(
				AVAILABILITY_UPDATE_TYPE,
				"<system-availability-update>filler</system-availability-update>",
				false,
				{ full: [`measurement-filler-${index}`], nameOnly: [] },
			);
		}
		started = performance.now();
		await run("measurement-only-trigger");
		const longSessionMs = performance.now() - started;

		const measurements = {
			skillCount: count,
			deferredCount: count - 8,
			sessionEntries: 300,
			coldStartMs,
			warmMs,
			longSessionMs,
		};
		console.log(`PI_SKILLS_DEFER_MEASUREMENTS ${JSON.stringify(measurements)}`);
		expect(measurements.deferredCount).toBe(323);
	});
});
