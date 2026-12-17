import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	ExtensionRunner,
	SessionManager,
	createExtensionRuntime,
	createSyntheticSourceInfo,
	discoverAndLoadExtensions,
} from "@earendil-works/pi-coding-agent";
import type { Extension, ModelRegistry } from "@earendil-works/pi-coding-agent";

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
}

interface HarnessOptions {
	defaultSkillCount?: number;
	renderMode?: "separate" | "takeover";
	enabled?: boolean;
	store?: unknown;
	skills?: ReturnType<typeof makeSkill>[];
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
		}),
	);
	if (options.store) {
		writeFileSync(
			join(agentDir, "pi-skills-defer", "data.json"),
			JSON.stringify(options.store),
		);
	}

	const loaded = await discoverAndLoadExtensions([projectRoot], projectRoot, agentDir);
	expect(loaded.errors).toEqual([]);
	expect(loaded.extensions.length).toBe(1);

	const runner = new ExtensionRunner(
		loaded.extensions as Extension[],
		createExtensionRuntime(),
		projectRoot,
		SessionManager.inMemory(projectRoot),
		{} as unknown as ModelRegistry,
	);

	await runner.emit({ type: "session_start", reason: "startup" } as never);

	const skills =
		options.skills ?? [
			makeSkill("alpha", "Extract text and tables from PDF files."),
			makeSkill("beta", "Convert spreadsheets between CSV and other formats."),
			makeSkill("gamma", "Run database migrations against a local database."),
		];

	return { runner, skills, agentDir };
}

async function runBeforeAgentStart(
	harnessValue: Harness,
	selectedTools = ["read", "bash", "edit", "write"],
	skills = harnessValue.skills,
) {
	return harnessValue.runner.emitBeforeAgentStart(
		{ messageType: "user", prompt: "hello", images: undefined },
		{
			cwd: projectRoot,
			skills,
			selectedTools,
			hiddenTools: [],
			sections: {},
		},
	);
}

async function runSkillsCommand(harnessValue: Harness, args: string, skills = harnessValue.skills) {
	const messages: string[] = [];
	const command = harnessValue.runner.getRegisteredCommands().find((entry) => entry.name === "skills");
	expect(command).toBeDefined();
	await command?.handler(args, {
		hasUI: true,
		ui: { notify: (message: string) => messages.push(message) },
		getSystemPromptOptions: () => ({ skills }),
	} as never);
	return messages;
}

function readStore(harnessValue: Harness) {
	const dataPath = join(harnessValue.agentDir, "pi-skills-defer", "data.json");
	return JSON.parse(readFileSync(dataPath, "utf-8")) as {
		usage: Record<string, { useCount: number; lastUsedAtMs: number; firstSeenAtMs: number }>;
		pins: Record<string, { tier: string | null; updatedAtMs: number }>;
	};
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
		pins: {},
	};
}

describe("e2e: the package loads through pi's own extension loader", () => {
	it("registers the search tool and the skills command", async () => {
		const { runner } = await harness();
		expect(runner.getToolDefinition("skills_search")).toBeDefined();
		expect(runner.getRegisteredCommands().some((command) => command.name === "skills")).toBe(true);
	});

	it("does not register the search tool when the extension is disabled", async () => {
		const { runner } = await harness({ enabled: false });
		expect(runner.getToolDefinition("skills_search")).toBeUndefined();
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
				pins: {},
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
