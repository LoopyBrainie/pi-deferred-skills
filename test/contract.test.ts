import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	ExtensionRunner,
	SessionManager,
	convertToLlm,
	createExtensionRuntime,
	createSyntheticSourceInfo,
	discoverAndLoadExtensions,
} from "@earendil-works/pi-coding-agent";
import type { Extension, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { applyCatalog } from "../src/apply.ts";
import { classify } from "../src/catalog.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { buildNotice, renderSkillEntry } from "../src/render.ts";
import { emptyStore } from "../src/store.ts";
import { renderTakeoverSection } from "../src/takeover.ts";
import type { SkillInfo } from "../src/types.ts";
import {
	AVAILABILITY_UPDATE_TYPE,
	upgradeAvailabilityMessages,
} from "../src/update.ts";

/**
 * Contract tests against the real pi package.
 *
 * pi does not export `buildSystemPromptSections`, so we reach into the
 * installed package by path. That is deliberate: comparing our renderer
 * against pi's own builder is an independent check, whereas comparing it
 * against a helper we call ourselves would be tautological.
 */
const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const piRoot = join(projectRoot, "node_modules", "@earendil-works", "pi-coding-agent");
const piSystemPrompt = (await import(join(piRoot, "dist/core/system-prompt.js"))) as {
	buildSystemPromptSections: (input: Record<string, unknown>) => Record<string, string>;
	diffSystemPromptSections: (
		previous: Record<string, string>,
		current: Record<string, string>,
	) => Record<string, string> | undefined;
};
const piSkills = (await import(join(piRoot, "dist/core/skills.js"))) as {
	formatSkillsForPrompt: (skills: unknown[], fileReadTool?: string) => string;
};

const piAiText = (await import(
	join(projectRoot, "node_modules", "@earendil-works", "pi-ai", "dist", "utils", "text.js")
)) as {
	renderSystemMessageUpdate: (message: Record<string, unknown>) => string;
};

const { buildSystemPromptSections, diffSystemPromptSections } = piSystemPrompt;
const { formatSkillsForPrompt } = piSkills;
const { renderSystemMessageUpdate } = piAiText;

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

function nativeSections(
	skills: SkillInfo[],
	selectedTools = ["read", "bash", "edit", "write"],
	hiddenTools: string[] = [],
) {
	return buildSystemPromptSections({ cwd: "/work", selectedTools, hiddenTools, skills });
}

function apply(skills: SkillInfo[], overrides: Record<string, unknown> = {}) {
	const config = { ...DEFAULT_CONFIG, ...(overrides.config as object | undefined) };
	const classification = classify(skills, emptyStore(), config, 0);
	return applyCatalog({
		skills,
		selectedTools: (overrides.selectedTools as string[] | undefined) ?? ["read", "bash"],
		hiddenTools: (overrides.hiddenTools as string[] | undefined) ?? [],
		classification,
		config,
		existingSections: (overrides.existingSections as Record<string, string> | undefined) ?? {},
	});
}

/** What pi would render natively once the deferred skills are removed. */
function nativeSkills(applied: { deferredNames: string[] }, skills: SkillInfo[]): SkillInfo[] {
	const deferred = new Set(applied.deferredNames);
	return skills.filter((skill) => !deferred.has(skill.name));
}

describe("contract: separate mode leaves pi's native skills section untouched", () => {
	it("renders the default subset exactly as pi would render it on its own", () => {
		const skills = [skill("alpha"), skill("beta")];
		const applied = apply(skills, { config: { defaultSkillCount: 1 } });

		const expected = nativeSections(nativeSkills(applied, skills));
		const ours = buildSystemPromptSections({
			cwd: "/work",
			selectedTools: ["read", "bash"],
			skills: nativeSkills(applied, skills),
			sections: applied.sections,
		});

		expect(applied.deferredNames).toEqual(["beta"]);
		expect(ours.skills).toBe(expected.skills);
	});

	it("keeps every default entry byte identical to the unmodified pi block", () => {
		const skills = [skill("alpha"), skill("beta")];
		const applied = apply(skills, { config: { defaultSkillCount: 1 } });

		const native = nativeSections(skills).skills as string;
		const ours = buildSystemPromptSections({
			cwd: "/work",
			selectedTools: ["read", "bash"],
			skills: nativeSkills(applied, skills),
			sections: applied.sections,
		}).skills as string;

		// the native header survives verbatim
		expect(ours).toContain(
			"The following skills provide specialized instructions for specific tasks.",
		);
		// and so does the default entry, byte for byte
		const alphaEntry = native
			.split("\n")
			.filter((line) => line.includes("alpha") || line.includes("Description of alpha"))
			.join("\n");
		expect(ours).toContain(alphaEntry);
		// while the deferred skill is gone from the native block
		expect(ours).not.toContain("Description of beta");
	});
});

describe("contract: no-defer no-op", () => {
	it("does not touch skills or sections when nothing is deferred", () => {
		const skills = [skill("alpha"), skill("beta")];
		const applied = apply(skills, { config: { defaultSkillCount: 99 } });

		expect(applied.changed).toBe(false);
		expect(applied.deferredNames).toEqual([]);
		expect(applied.sections).toEqual({});
	});
});

describe("contract: section diff stays empty while the bytes are stable", () => {
	it("produces no patch across two identical runs", () => {
		const skills = [skill("alpha"), skill("beta")];
		const input = { config: { defaultSkillCount: 1 } };
		const first = apply(skills, input);
		const second = apply(skills, input);
		expect(first.sections).toEqual(second.sections);

		const build = (applied: typeof first) =>
			buildSystemPromptSections({
				cwd: "/work",
				selectedTools: ["read", "bash"],
				skills: nativeSkills(applied, skills),
				sections: applied.sections,
			});

		expect(diffSystemPromptSections(build(first), build(second))).toBeUndefined();
	});
});

describe("contract: tool mode matrix matches pi's native behaviour", () => {
	it.each([
		[["read", "bash"], [], true],
		[["bash"], [], true],
		[["read", "bash"], ["read", "bash"], true],
		[["edit", "write"], [], false],
	])("selectedTools=%o hiddenTools=%o", (selectedTools, hiddenTools, expectSkills) => {
		const skills = [skill("alpha"), skill("beta")];
		const applied = apply(skills, {
			config: { defaultSkillCount: 1 },
			selectedTools: selectedTools as string[],
			hiddenTools: hiddenTools as string[],
		});

		const native = nativeSections(
			nativeSkills(applied, skills),
			selectedTools as string[],
			hiddenTools as string[],
		);
		const ours = buildSystemPromptSections({
			cwd: "/work",
			selectedTools: selectedTools as string[],
			hiddenTools: hiddenTools as string[],
			skills: nativeSkills(applied, skills),
			sections: applied.sections,
		});

		expect(Boolean(ours.skills)).toBe(expectSkills);
		if (expectSkills) {
			expect(ours.skills).toBe(native.skills);
		}
	});
});

describe("contract: takeover mode keeps pi's default entries byte identical", () => {
	it("matches pi's own renderer for the default subset", () => {
		const skills = [skill("alpha"), skill("beta"), skill("gamma")];
		const config = { ...DEFAULT_CONFIG, renderMode: "takeover" as const, defaultSkillCount: 1 };
		const classification = classify(skills, emptyStore(), config, 0);

		const defaultSkills = skills.filter(
			(skill) => classification.tierByName.get(skill.name) === "default",
		);
		const deferredSkills = skills.filter(
			(skill) => classification.tierByName.get(skill.name) === "deferred",
		);
		const merged = renderTakeoverSection(
			defaultSkills,
			deferredSkills,
			"read",
			buildNotice("takeover", "read"),
		);
		const applied = applyCatalog({
			skills,
			selectedTools: ["read", "bash"],
			hiddenTools: [],
			classification,
			config,
			existingSections: {},
			takeoverSection: merged,
		});

		const nativeBody = formatSkillsForPrompt(defaultSkills, "read").trim();
		const ours = applied.sections.skills as string;

		expect(ours).toContain(
			"The following skills provide specialized instructions for specific tasks.",
		);
		for (const line of nativeBody.split("\n")) {
			if (line.trim() === "") continue;
			expect(ours).toContain(line);
		}
	});
});

describe("contract: the deferred block is namespaced and never shadows pi's skills section", () => {
	it("uses the pi_skills_deferred key in separate mode", () => {
		const skills = [skill("alpha"), skill("beta")];
		const applied = apply(skills, { config: { defaultSkillCount: 1 } });

		expect(Object.keys(applied.sections)).toEqual(["pi_skills_deferred"]);
		expect(applied.sections.skills).toBeUndefined();
	});
});

describe("contract: the package manifest declares the extension entry point", () => {
	it("matches the pi package manifest shape", () => {
		const packagePath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
		const pkg = JSON.parse(readFileSync(packagePath, "utf-8")) as {
			pi?: { extensions?: string[] };
			peerDependencies?: Record<string, string>;
		};
		expect(pkg.pi?.extensions).toEqual(["./src/index.ts"]);
		expect(pkg.peerDependencies?.["@earendil-works/pi-coding-agent"]).toBe(">=1.9.0 <2.0.0");
	});
});


describe("contract: availability update messages survive pi's LLM conversion", () => {
	const updateContent = "<system-availability-update>\nupdate\n</system-availability-update>";
	const update = {
		role: "custom",
		customType: AVAILABILITY_UPDATE_TYPE,
		content: updateContent,
		display: false,
		timestamp: 10,
	};

	it("convertToLlm turns a custom update into a user text block", () => {
		const converted = convertToLlm([update as never]);
		expect(converted).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: updateContent }],
				timestamp: 10,
			},
		]);
	});

	it("convertToLlm keeps an upgraded system message as system with identical content", () => {
		const upgraded = upgradeAvailabilityMessages([update], true);
		expect(upgraded).toBeDefined();
		const converted = convertToLlm(upgraded as never);
		expect(converted).toEqual([
			{ role: "system", content: updateContent, timestamp: 10 },
		]);
	});

	it("renderSystemMessageUpdate does not wrap a bare content system message", () => {
		const bare = { role: "system", content: updateContent, timestamp: 10 };
		expect(renderSystemMessageUpdate(bare)).toBe(updateContent);
		expect(renderSystemMessageUpdate(bare)).not.toContain("Updated system prompt section");

		const withSections = {
			role: "system",
			content: "BASE",
			sections: { pi_skills_deferred: "<available_skills></available_skills>" },
			timestamp: 10,
		};
		expect(renderSystemMessageUpdate(withSections)).toContain(
			'Updated system prompt section "pi_skills_deferred"',
		);
	});
});

describe("contract: context_with_system runs after context handlers and maps own updates", () => {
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

	it("preserves context edits and the leading system message while mapping at the same index", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "pi-skills-defer-contract-"));
		mkdirSync(join(agentDir, "pi-skills-defer"), { recursive: true });
		writeFileSync(
			join(agentDir, "pi-skills-defer", "config.json"),
			JSON.stringify({
				version: 1,
				enabled: true,
				renderMode: "separate",
				newSkillDefaultPin: "auto",
			}),
		);
		writeFileSync(
			join(agentDir, "pi-skills-defer", "data.json"),
			JSON.stringify({ version: 1, usage: {}, pins: {} }),
		);

		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = agentDir;
		try {
			const loaded = await discoverAndLoadExtensions([projectRoot], projectRoot, agentDir);
			expect(loaded.errors).toEqual([]);
			expect(loaded.extensions.length).toBe(1);

			const synthetic = {
				path: "/synthetic-context.ts",
				resolvedPath: "/synthetic-context.ts",
				sourceInfo: createSyntheticSourceInfo("/synthetic-context.ts", { source: "test" }),
				handlers: new Map([
					[
						"context",
						[
							async (event: { messages: Array<Record<string, unknown>> }) => ({
								messages: event.messages.map((message) =>
									message.role === "user"
										? { ...message, content: "MODIFIED_USER" }
										: message,
								),
							}),
						],
					],
				]),
				tools: new Map(),
				messageRenderers: new Map(),
				commands: new Map(),
				flags: new Map(),
				shortcuts: new Map(),
			} as unknown as Extension;

			const model = {
				api: "openai-completions",
				compat: { supportsMidConvoSystemMessages: true },
			};
			const runner = new ExtensionRunner(
				[...loaded.extensions, synthetic] as Extension[],
				createExtensionRuntime(),
				projectRoot,
				SessionManager.inMemory(projectRoot),
				{} as unknown as ModelRegistry,
			);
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
			const contextActions = {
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
			runner.bindCore(noopActions as never, contextActions as never);

			const updateContent =
				"<system-availability-update>\nupdate\n</system-availability-update>";
			const emitted = await runner.emitContext([
				{ role: "system", content: "LEADING_SYSTEM", timestamp: 1 },
				{ role: "user", content: "original user", timestamp: 2 },
				{
					role: "custom",
					customType: AVAILABILITY_UPDATE_TYPE,
					content: updateContent,
					display: false,
					timestamp: 3,
				},
			] as never);

			expect(emitted).toEqual([
				{ role: "system", content: "LEADING_SYSTEM", timestamp: 1 },
				{ role: "user", content: "MODIFIED_USER", timestamp: 2 },
				{ role: "system", content: updateContent, timestamp: 3 },
			]);
		} finally {
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		}
	});
});

describe("contract: renderSkillEntry matches pi's native entry format", () => {
	it("renders the same full entry text that pi embeds", () => {
		const s = skill("alpha");
		const entry = { name: s.name, description: s.description, location: s.filePath };
		expect(formatSkillsForPrompt([s], "read")).toContain(renderSkillEntry(entry, true));
	});
});
