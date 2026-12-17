import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startStubServer } from "./stub-provider.mjs";

const ROOT = "/tmp/pi-skills-defer-behavior";
const AGENT = join(ROOT, "agent");
const PROJECT = join(ROOT, "project");
const CAPTURE_DIR = process.env.CAPTURE_DIR ?? "/tmp/pi-skills-defer-behavior-captures";
const REPORT_PATH = process.env.REPORT_PATH ?? "/tmp/pi-behavior-report.json";
const PI_BIN = process.env.PI_BIN ?? "/usr/local/bin/pi";
const PACKAGE_DIR = process.env.PACKAGE_DIR ?? "/opt/pi-skills-defer";
const HELPER_DIR = join(import.meta.dir, "extensions");
const PLUGIN_ENTRY = join(PACKAGE_DIR, "src", "index.ts");
const REFERENCE_NOW = Date.now();
const DAY_MS = 86_400_000;
const RUN_TIMEOUT_MS = 30_000;

const SKILLS = [
	{
		name: "alpha",
		description: "Alpha PDF toolkit for extracting text and tables from PDF documents.",
		triggers: ["pdf tables"],
		aliases: ["acrobat"],
		body: "Use alpha to extract tables from PDF files.",
	},
	{
		name: "beta",
		description: "Beta spreadsheet toolkit for converting workbooks to CSV files.",
		triggers: ["spreadsheet conversion"],
		aliases: ["xlsx to csv"],
		body: "Use beta to convert spreadsheets to CSV.",
	},
	{
		name: "gamma",
		description: "Gamma database toolkit for running schema migrations safely.",
		triggers: ["database migration"],
		aliases: ["blue-green cutover"],
		body: "Use gamma to run database migrations.",
	},
	{
		name: "delta",
		description: "Delta Kubernetes toolkit for rolling out Helm charts.",
		triggers: ["helm rollout"],
		aliases: ["k8s deploy"],
		body: "Use delta to roll out Helm charts.",
	},
	{
		name: "epsilon",
		description: "Epsilon image toolkit for resizing screenshots.",
		triggers: ["resize image"],
		aliases: ["screenshot resize"],
		body: "Use epsilon to resize images.",
	},
];

const ZETA = {
	name: "zeta",
	description: "Zeta pager toolkit for notifying on-call engineers.",
	triggers: ["on-call page"],
	aliases: ["incident page"],
	body: "Use zeta to notify on-call engineers.",
};

const SEPARATE_CONFIG = {
	version: 1,
	enabled: true,
	renderMode: "separate",
	defaultSkillCount: 2,
};

const DEFAULT_NAMES = ["alpha", "beta"];
const DEFERRED_NAMES = ["gamma", "delta", "epsilon"];

let runSequence = 0;

function slug(value) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 48);
}

function skillByName(name) {
	const skill = SKILLS.find((candidate) => candidate.name === name);
	if (!skill) throw new Error(`unknown fixture skill ${name}`);
	return skill;
}

function skillContent(skill) {
	const lines = [
		"---",
		`name: ${skill.name}`,
		`description: ${skill.description}`,
	];
	if (skill.triggers?.length) {
		lines.push("triggers:");
		for (const trigger of skill.triggers) lines.push(`  - ${trigger}`);
	}
	if (skill.aliases?.length) {
		lines.push("aliases:");
		for (const alias of skill.aliases) lines.push(`  - ${alias}`);
	}
	lines.push("---", "", `# ${skill.name}`, "", skill.body ?? `Instructions for ${skill.name}.`, "");
	return lines.join("\n");
}

/** A fixed, deterministic starting store: alpha/beta default, the rest deferred. */
function preseedStore(pins = {}) {
	const old = REFERENCE_NOW - 30 * DAY_MS;
	const stale = REFERENCE_NOW - 8 * DAY_MS;
	return {
		version: 1,
		usage: {
			alpha: { useCount: 10, lastUsedAtMs: REFERENCE_NOW, firstSeenAtMs: old },
			beta: { useCount: 5, lastUsedAtMs: REFERENCE_NOW, firstSeenAtMs: old },
			gamma: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale },
			delta: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + 1 },
			epsilon: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + 2 },
			zeta: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + 3 },
		},
		pins,
	};
}

/**
 * A store where only alpha is used and beta is the oldest never-used skill,
 * so one read of gamma is enough to promote gamma only after the next epoch.
 */
function compactionStore() {
	const stale = REFERENCE_NOW - 12 * DAY_MS;
	return {
		version: 1,
		usage: {
			alpha: { useCount: 10, lastUsedAtMs: REFERENCE_NOW, firstSeenAtMs: stale },
			beta: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale },
			gamma: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + DAY_MS },
			delta: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + 2 * DAY_MS },
			epsilon: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + 3 * DAY_MS },
			zeta: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: stale + 4 * DAY_MS },
		},
		pins: {},
	};
}

function prepareCase({
	plugin = false,
	skills = SKILLS,
	config,
	data,
	settingsExtra,
	useSettingsPackage = true,
} = {}) {
	rmSync(ROOT, { recursive: true, force: true });
	for (const dir of [
		AGENT,
		PROJECT,
		join(ROOT, "home"),
		join(ROOT, "xdg-config"),
		join(ROOT, "xdg-cache"),
		join(ROOT, "xdg-data"),
		join(ROOT, "xdg-state"),
		join(ROOT, "tmp"),
		join(AGENT, "skills"),
	]) {
		mkdirSync(dir, { recursive: true });
	}

	for (const skill of skills) {
		const dir = join(AGENT, "skills", skill.name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), skillContent(skill), "utf8");
	}

	if (plugin) {
		mkdirSync(join(AGENT, "pi-skills-defer"), { recursive: true });
		if (config !== undefined) {
			writeFileSync(
				join(AGENT, "pi-skills-defer", "config.json"),
				JSON.stringify(config, null, 2),
				"utf8",
			);
		}
		if (data !== undefined) {
			writeFileSync(
				join(AGENT, "pi-skills-defer", "data.json"),
				JSON.stringify(data, null, 2),
				"utf8",
			);
		}
		writeFileSync(
			join(AGENT, "settings.json"),
			JSON.stringify(
				{
					...(settingsExtra ?? {}),
					...(useSettingsPackage ? { packages: [PACKAGE_DIR] } : {}),
				},
				null,
				2,
			),
			"utf8",
		);
	} else {
		writeFileSync(join(AGENT, "settings.json"), "{}\n", "utf8");
	}
}

function writeModels(runId, port) {
	const config = {
		providers: {
			stub: {
				name: "Stub Provider",
				baseUrl: `http://127.0.0.1:${port}/r/${runId}/v1`,
				api: "openai-completions",
				apiKey: "stub-key",
				models: [
					{
						id: "stub-model",
						name: "Stub Model",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
					{
						id: "stub-model-2",
						name: "Stub Model 2",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
				],
			},
		},
	};
	writeFileSync(join(AGENT, "models.json"), JSON.stringify(config, null, 2), "utf8");
}

function baseEnv() {
	return {
		PATH: "/usr/local/bin:/usr/bin:/bin",
		HOME: join(ROOT, "home"),
		XDG_CONFIG_HOME: join(ROOT, "xdg-config"),
		XDG_CACHE_HOME: join(ROOT, "xdg-cache"),
		XDG_DATA_HOME: join(ROOT, "xdg-data"),
		XDG_STATE_HOME: join(ROOT, "xdg-state"),
		TMPDIR: join(ROOT, "tmp"),
		LANG: "C.UTF-8",
		LC_ALL: "C.UTF-8",
		NO_COLOR: "1",
		PI_CODING_AGENT_DIR: AGENT,
		PI_OFFLINE: "1",
		PI_SKIP_VERSION_CHECK: "1",
	};
}

const stub = startStubServer(CAPTURE_DIR);

async function runPi({
	label,
	prompt,
	plan = [{ type: "text", text: "STUB_OK" }],
	mode = "text",
	tools,
	extraArgs = [],
} = {}) {
	runSequence += 1;
	const runId = `r${String(runSequence).padStart(2, "0")}-${slug(label)}`;
	writeModels(runId, stub.port);
	const run = stub.registerRun(runId, plan);

	const args = [
		...(mode === "json" ? ["--mode", "json"] : ["--print"]),
		"--no-session",
		"--no-context-files",
		"--no-prompt-templates",
		"--no-themes",
		"--no-mcp",
		"--agent-dir",
		AGENT,
		"--provider",
		"stub",
		"--model",
		"stub-model",
		...(tools ? ["--tools", tools] : []),
		...extraArgs,
		"--",
		prompt,
	];

	const proc = Bun.spawn([PI_BIN, ...args], {
		cwd: PROJECT,
		env: baseEnv(),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		proc.kill();
	}, RUN_TIMEOUT_MS);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	clearTimeout(timer);

	return {
		label,
		runId,
		exitCode,
		timedOut,
		stdout,
		stderr,
		requests: run.requests.map(({ raw, capturePath }) => ({
			raw,
			capturePath,
			json: JSON.parse(raw),
		})),
	};
}

function assertSucceeded(run, { allowFailure = false } = {}) {
	assert.equal(run.timedOut, false, `${run.label} timed out`);
	if (!allowFailure) {
		assert.equal(
			run.exitCode,
			0,
			`${run.label} exited ${run.exitCode}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`,
		);
	}
}

/** Start pi in RPC mode and expose its JSONL stream plus captured provider requests. */
function createRpcSession({ label, plan = [{ type: "text", text: "STUB_OK" }], tools }) {
	runSequence += 1;
	const runId = `r${String(runSequence).padStart(2, "0")}-${slug(label)}`;
	writeModels(runId, stub.port);
	const run = stub.registerRun(runId, plan);

	const args = [
		"--mode",
		"rpc",
		"--no-session",
		"--no-context-files",
		"--no-prompt-templates",
		"--no-themes",
		"--no-mcp",
		"--agent-dir",
		AGENT,
		"--provider",
		"stub",
		"--model",
		"stub-model",
		...(tools ? ["--tools", tools] : []),
	];

	const proc = Bun.spawn([PI_BIN, ...args], {
		cwd: PROJECT,
		env: baseEnv(),
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});
	const records = [];
	const waiters = new Set();
	const stderrPromise = new Response(proc.stderr).text();
	let buffer = "";
	let streamError;

	(async () => {
		const reader = proc.stdout.getReader();
		const decoder = new TextDecoder();
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let newline;
				while ((newline = buffer.indexOf("\n")) !== -1) {
					let line = buffer.slice(0, newline);
					if (line.endsWith("\r")) line = line.slice(0, -1);
					buffer = buffer.slice(newline + 1);
					if (!line.trim()) continue;
					let record;
					try {
						record = JSON.parse(line);
					} catch {
						record = { type: "__unparsed__", line };
					}
					records.push(record);
					for (const waiter of [...waiters]) {
						if (waiter.predicate(record)) {
							waiters.delete(waiter);
							clearTimeout(waiter.timer);
							waiter.resolve(record);
						}
					}
				}
			}
		} catch (error) {
			streamError = error;
		} finally {
			for (const waiter of [...waiters]) {
				waiters.delete(waiter);
				clearTimeout(waiter.timer);
				waiter.reject(streamError ?? new Error("RPC stdout closed"));
			}
		}
	})();

	function waitFor(predicate, fromIndex, labelText, timeoutMs = RUN_TIMEOUT_MS) {
		for (let index = fromIndex; index < records.length; index += 1) {
			if (predicate(records[index])) return Promise.resolve(records[index]);
		}
		return new Promise((resolve, reject) => {
			const waiter = { predicate, resolve, reject };
			waiter.timer = setTimeout(() => {
				waiters.delete(waiter);
				reject(
					new Error(
						`timed out waiting for ${labelText}; last records: ${JSON.stringify(records.slice(-3))}`,
					),
				);
			}, timeoutMs);
			waiters.add(waiter);
		});
	}

	const session = {
		records,
		requests() {
			return run.requests.map(({ raw, capturePath }) => ({
				raw,
				capturePath,
				json: JSON.parse(raw),
			}));
		},
		async send(command) {
			proc.stdin.write(`${JSON.stringify(command)}\n`);
			await proc.stdin.flush();
		},
		waitFor,
		async promptAndWait(message, id) {
			const from = records.length;
			await session.send({ id, type: "prompt", message });
			const response = await waitFor(
				(record) => record.type === "response" && record.id === id,
				from,
				`response ${id}`,
			);
			assert.equal(response.success, true, JSON.stringify(response));
			if (response.data?.disposition !== "handled") {
				await waitFor(
					(record) => record.type === "agent_settled",
					from,
					`agent_settled for ${id}`,
				);
			}
			return response;
		},
		async compactAndWait(id) {
			const from = records.length;
			await session.send({ id, type: "compact" });
			const response = await waitFor(
				(record) => record.type === "response" && record.id === id,
				from,
				`response ${id}`,
			);
			assert.equal(response.success, true, JSON.stringify(response));
			return response;
		},
		async close() {
			try {
				proc.kill();
			} catch {
				// already gone
			}
			const exitCode = await proc.exited;
			const stderr = await stderrPromise;
			return { exitCode, stderr };
		},
	};
	return session;
}

function messageText(message) {
	if (typeof message?.content === "string") return message.content;
	if (Array.isArray(message?.content)) {
		return message.content
			.map((part) => (typeof part?.text === "string" ? part.text : ""))
			.join("");
	}
	return "";
}

function requestSystem(request) {
	const message = request.json.messages.find((entry) => entry.role === "system");
	assert.ok(message, "request has no system message");
	return messageText(message);
}

function extractTagBlock(text, tag) {
	const open = `<${tag}>`;
	const close = `</${tag}>`;
	const start = text.indexOf(open);
	if (start === -1) return undefined;
	const end = text.indexOf(close, start + open.length);
	if (end === -1) return undefined;
	return text.slice(start, end + close.length);
}

function toolByName(request, name) {
	return (request.json.tools ?? []).find((tool) => tool.function?.name === name);
}

function entriesIn(block) {
	return block.match(/<skill>[\s\S]*?<\/skill>/g) ?? [];
}

function entryNamed(block, name) {
	const entry = entriesIn(block).find((candidate) =>
		candidate.includes(`<name>${name}</name>`),
	);
	assert.ok(entry, `no skill entry for ${name}`);
	return entry;
}

function readData() {
	return JSON.parse(readFileSync(join(AGENT, "pi-skills-defer", "data.json"), "utf8"));
}

function skillPath(name, file = "SKILL.md") {
	return join(AGENT, "skills", name, file);
}

function tailMessages(run, firstRequestIndex, secondRequestIndex) {
	const before = run.requests[firstRequestIndex].json.messages.length;
	return run.requests[secondRequestIndex].json.messages
		.slice(before)
		.map(messageText)
		.join("\n");
}

async function searchViaPlugin(query) {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const run = await runPi({
		label: `search-${query}`,
		prompt: "find a deferred skill",
		plan: [
			{ type: "tool", name: "skills_search", args: { query }, id: "call_search" },
			{ type: "text", text: "SEARCH_DONE" },
		],
	});
	assertSucceeded(run);
	assert.equal(run.requests.length, 2, "search should cause a tool-result request");
	return { run, resultText: tailMessages(run, 0, 1) };
}

const scenarios = [];
const probes = [];

async function scenario(name, fn) {
	try {
		await fn();
		scenarios.push({ name, status: "pass" });
		console.log(`PASS  ${name}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		scenarios.push({
			name,
			status: "fail",
			error: message,
			stack: error instanceof Error ? error.stack : undefined,
		});
		console.log(`FAIL  ${name}\n      ${message.replace(/\n/g, "\n      ")}`);
	}
}

async function probe(name, fn, { strict = false } = {}) {
	try {
		const detail = await fn();
		probes.push({ name, status: "pass", strict, detail: detail ?? undefined });
		console.log(`PROBE PASS  ${name}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		probes.push({ name, status: "deviation", strict, detail: message });
		console.log(`PROBE DEVIATION  ${name}\n      ${message.replace(/\n/g, "\n      ")}`);
	}
}

async function baselineSubset(names, options = {}) {
	prepareCase({
		plugin: false,
		skills: SKILLS.filter((skill) => names.includes(skill.name)),
	});
	return await runPi({
		label: `baseline-${names.join("-")}`,
		prompt: "hello",
		...options,
	});
}

async function pluginSeparate(options = {}) {
	prepareCase({
		plugin: true,
		skills: options.skills ?? SKILLS,
		config: options.config ?? SEPARATE_CONFIG,
		data: options.data ?? preseedStore(),
	});
	return await runPi({
		label: options.label ?? "plugin-separate",
		prompt: options.prompt ?? "hello",
		...options,
	});
}

rmSync(CAPTURE_DIR, { recursive: true, force: true });
mkdirSync(CAPTURE_DIR, { recursive: true });
mkdirSync(join(REPORT_PATH, ".."), { recursive: true });

let piVersion = "unknown";
try {
	piVersion = execFileSync(PI_BIN, ["--version"], {
		encoding: "utf8",
		env: { ...baseEnv(), HOME: process.env.HOME ?? "/root" },
	}).trim();
} catch {
	piVersion = "unknown";
}

await scenario("package: settings package loads and registers skills_search", async () => {
	const run = await pluginSeparate({ label: "package-load" });
	assertSucceeded(run);
	assert.equal(run.requests.length, 1);
	const [request] = run.requests;
	assert.ok(toolByName(request, "skills_search"), "skills_search is declared to the model");
	assert.match(
		requestSystem(request),
		/Search deferred skill descriptions to find a skill worth loading/,
	);
	assert.doesNotMatch(run.stderr, /Failed to load|failed to load/);
});

await scenario("disabled: prompt payload is byte-identical to baseline", async () => {
	prepareCase({ plugin: false });
	const baseline = await runPi({ label: "disabled-baseline", prompt: "hello" });
	assertSucceeded(baseline);
	assert.equal(baseline.requests.length, 1);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: false },
		data: preseedStore(),
	});
	const plugin = await runPi({ label: "disabled-plugin", prompt: "hello" });
	assertSucceeded(plugin);
	assert.equal(plugin.requests.length, 1);
	assert.equal(toolByName(plugin.requests[0], "skills_search"), undefined);
	assert.equal(plugin.requests[0].raw, baseline.requests[0].raw);
});

await scenario("separate: native default block matches baseline subset byte-for-byte", async () => {
	const baseline = await baselineSubset(DEFAULT_NAMES);
	assertSucceeded(baseline);
	assert.equal(baseline.requests.length, 1);
	const baselineBlock = extractTagBlock(requestSystem(baseline.requests[0]), "skills");
	assert.ok(baselineBlock, "baseline has a native skills section");

	const plugin = await pluginSeparate({ label: "separate-plugin" });
	assertSucceeded(plugin);
	assert.equal(plugin.requests.length, 1);
	const pluginSystem = requestSystem(plugin.requests[0]);
	const pluginBlock = extractTagBlock(pluginSystem, "skills");
	assert.ok(pluginBlock, "plugin keeps a native skills section");
	assert.equal(pluginBlock, baselineBlock, "native default entries must be byte-identical");
	assert.equal(
		extractTagBlock(requestSystem(baseline.requests[0]), "pi_skills_deferred"),
		undefined,
	);
	assert.equal(extractTagBlock(pluginSystem, "skills")?.includes("<name>gamma</name>"), false);

	const deferred = extractTagBlock(pluginSystem, "pi_skills_deferred");
	assert.ok(deferred, "deferred section is present");
	assert.ok(
		deferred.includes(
			"The following skills are listed by name only: their descriptions are withheld until the task looks relevant. Use the skills_search tool to see what a skill does, then use the read tool to load a skill's file when the task matches its description.",
		),
		"separate notice matches the finalized wording",
	);
	assert.equal(deferred.includes("<description>"), false);
	assert.equal(deferred.includes("<name>alpha</name>"), false);
	assert.equal(deferred.includes("<name>beta</name>"), false);
	for (const name of DEFERRED_NAMES) {
		const skill = skillByName(name);
		assert.ok(deferred.includes(`<name>${name}</name>`), `deferred lists ${name}`);
		assert.ok(
			deferred.includes(skillPath(name)),
			`deferred lists the absolute location of ${name}`,
		);
		assert.equal(deferred.includes(skill.description), false);
		assert.equal(pluginBlock.includes(skill.description), false);
		assert.equal(pluginSystem.includes(skill.description), false);
	}
});

await scenario("no-defer: skill block is unchanged and no deferred section appears", async () => {
	prepareCase({ plugin: false });
	const baseline = await runPi({ label: "nodefer-baseline", prompt: "hello" });
	assertSucceeded(baseline);
	const baselineBlock = extractTagBlock(requestSystem(baseline.requests[0]), "skills");
	assert.ok(baselineBlock);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: true, defaultSkillCount: 99 },
		data: preseedStore(),
	});
	const plugin = await runPi({ label: "nodefer-plugin", prompt: "hello" });
	assertSucceeded(plugin);
	const pluginSystem = requestSystem(plugin.requests[0]);
	assert.equal(extractTagBlock(pluginSystem, "skills"), baselineBlock);
	assert.equal(extractTagBlock(pluginSystem, "pi_skills_deferred"), undefined);
	assert.ok(toolByName(plugin.requests[0], "skills_search"));
});

await scenario("reader modes: bash hint matches pi and no reader disables the catalog", async () => {
	const bashBaseline = await baselineSubset(DEFAULT_NAMES, {
		label: "bash-baseline",
		tools: "bash",
	});
	assertSucceeded(bashBaseline);
	const bashBaselineBlock = extractTagBlock(requestSystem(bashBaseline.requests[0]), "skills");
	assert.ok(bashBaselineBlock);
	assert.ok(bashBaselineBlock.includes("Use bash to load a skill's file"));
	assert.equal(toolByName(bashBaseline.requests[0], "skills_search"), undefined);

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const bashPlugin = await runPi({
		label: "bash-plugin",
		prompt: "hello",
		tools: "bash,skills_search",
	});
	assertSucceeded(bashPlugin);
	const bashPluginSystem = requestSystem(bashPlugin.requests[0]);
	assert.equal(extractTagBlock(bashPluginSystem, "skills"), bashBaselineBlock);
	assert.ok(toolByName(bashPlugin.requests[0], "skills_search"));
	const bashDeferred = extractTagBlock(bashPluginSystem, "pi_skills_deferred");
	assert.ok(bashDeferred);
	assert.ok(
		bashDeferred.includes(
			"use bash to load a skill's file when the task matches its description",
		),
	);
	assert.equal(
		bashDeferred.includes("use the read tool to load a skill's file when the task matches its description"),
		false,
	);

	prepareCase({ plugin: false });
	const noReaderBaseline = await runPi({
		label: "noreader-baseline",
		prompt: "hello",
		tools: "write",
	});
	assertSucceeded(noReaderBaseline);
	assert.equal(extractTagBlock(requestSystem(noReaderBaseline.requests[0]), "skills"), undefined);

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const noReaderPlugin = await runPi({
		label: "noreader-plugin",
		prompt: "hello",
		tools: "write",
	});
	assertSucceeded(noReaderPlugin);
	const noReaderSystem = requestSystem(noReaderPlugin.requests[0]);
	assert.equal(extractTagBlock(noReaderSystem, "skills"), undefined);
	assert.equal(extractTagBlock(noReaderSystem, "pi_skills_deferred"), undefined);
	assert.equal(noReaderPlugin.requests[0].raw, noReaderBaseline.requests[0].raw);
});

await scenario("takeover: merged block preserves native default entries byte-for-byte", async () => {
	const baseline = await baselineSubset(DEFAULT_NAMES, { label: "takeover-baseline" });
	assertSucceeded(baseline);
	const baselineBlock = extractTagBlock(requestSystem(baseline.requests[0]), "skills");
	assert.ok(baselineBlock);
	const baselineHeader = baselineBlock.slice(
		0,
		baselineBlock.indexOf("<available_skills>") + "<available_skills>\n".length,
	);
	const baselineBody = baselineBlock.slice(
		baselineHeader.length,
		baselineBlock.lastIndexOf("</available_skills>"),
	);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: true, renderMode: "takeover", defaultSkillCount: 2 },
		data: preseedStore(),
	});
	const plugin = await runPi({ label: "takeover-plugin", prompt: "hello" });
	assertSucceeded(plugin);
	const pluginSystem = requestSystem(plugin.requests[0]);
	const pluginBlock = extractTagBlock(pluginSystem, "skills");
	assert.ok(pluginBlock);
	assert.equal(extractTagBlock(pluginSystem, "pi_skills_deferred"), undefined);
	assert.equal((pluginBlock.match(/<available_skills>/g) ?? []).length, 1);
	assert.equal((pluginBlock.match(/<\/available_skills>/g) ?? []).length, 1);
	assert.ok(pluginBlock.startsWith(baselineHeader), "native header must be preserved");
	assert.ok(
		pluginBlock.includes(`\n${baselineBody.replace(/\n$/, "")}\n`),
		"default entries must be preserved",
	);
	assert.ok(
		pluginBlock.includes(
			"Some skills in this list are shown by name only: their descriptions are withheld until the task looks relevant. Use the skills_search tool to see what a skill does, then use the read tool to load a skill's file when the task matches its description.",
		),
		"takeover notice matches the finalized wording",
	);

	for (const name of DEFAULT_NAMES) {
		assert.equal(entryNamed(pluginBlock, name), entryNamed(baselineBlock, name));
	}
	for (const name of DEFERRED_NAMES) {
		const skill = skillByName(name);
		const entry = entryNamed(pluginBlock, name);
		assert.ok(entry.includes(skillPath(name)));
		assert.equal(entry.includes("<description>"), false);
		assert.equal(pluginSystem.includes(skill.description), false);
	}
});

await scenario("foreign extension: forceSystemPrompt skips rendering with one warning", async () => {
	const helper = join(HELPER_DIR, "force-prompt.ts");
	prepareCase({ plugin: false });
	const baseline = await runPi({
		label: "force-baseline",
		prompt: "hello",
		extraArgs: ["-e", helper],
	});
	assertSucceeded(baseline);
	const baselineSystem = requestSystem(baseline.requests[0]);
	assert.ok(baselineSystem.includes("FORCED_PROMPT_SENTINEL"));

	prepareCase({
		plugin: true,
		useSettingsPackage: false,
		config: SEPARATE_CONFIG,
		data: preseedStore(),
	});
	const plugin = await runPi({
		label: "force-plugin",
		prompt: "hello",
		extraArgs: ["-e", helper, "-e", PLUGIN_ENTRY],
	});
	assertSucceeded(plugin);
	const pluginSystem = requestSystem(plugin.requests[0]);
	assert.equal(pluginSystem, baselineSystem);
	assert.equal(extractTagBlock(pluginSystem, "pi_skills_deferred"), undefined);
	const warningCount =
		plugin.stderr.match(/another extension replaced the whole system prompt/g)?.length ?? 0;
	assert.equal(warningCount, 1, plugin.stderr);
});

await scenario("foreign extension: separate preserves sections.skills and takeover falls back", async () => {
	const helper = join(HELPER_DIR, "foreign-skills.ts");
	prepareCase({ plugin: false });
	const baseline = await runPi({
		label: "foreign-baseline",
		prompt: "hello",
		extraArgs: ["-e", helper],
	});
	assertSucceeded(baseline);
	const foreignBlock = extractTagBlock(requestSystem(baseline.requests[0]), "skills");
	assert.equal(foreignBlock, "<skills>\nFOREIGN_SKILLS_SECTION\n</skills>");

	prepareCase({
		plugin: true,
		useSettingsPackage: false,
		config: SEPARATE_CONFIG,
		data: preseedStore(),
	});
	const separate = await runPi({
		label: "foreign-separate",
		prompt: "hello",
		extraArgs: ["-e", helper, "-e", PLUGIN_ENTRY],
	});
	assertSucceeded(separate);
	const separateSystem = requestSystem(separate.requests[0]);
	assert.equal(extractTagBlock(separateSystem, "skills"), foreignBlock);
	const separateDeferred = extractTagBlock(separateSystem, "pi_skills_deferred");
	assert.ok(separateDeferred);
	for (const name of DEFERRED_NAMES) {
		assert.ok(separateDeferred.includes(`<name>${name}</name>`));
	}
	assert.equal(separate.stderr.includes("another extension already set the skills section"), false);

	prepareCase({
		plugin: true,
		useSettingsPackage: false,
		config: {
			version: 1,
			enabled: true,
			renderMode: "takeover",
			defaultSkillCount: 2,
		},
		data: preseedStore(),
	});
	const takeover = await runPi({
		label: "foreign-takeover",
		prompt: "hello",
		extraArgs: ["-e", helper, "-e", PLUGIN_ENTRY],
	});
	assertSucceeded(takeover);
	const takeoverSystem = requestSystem(takeover.requests[0]);
	assert.equal(extractTagBlock(takeoverSystem, "skills"), foreignBlock);
	const takeoverDeferred = extractTagBlock(takeoverSystem, "pi_skills_deferred");
	assert.ok(takeoverDeferred);
	assert.ok(takeoverDeferred.includes("<name>gamma</name>"));
	const warningCount =
		takeover.stderr.match(/another extension already set the skills section/g)?.length ?? 0;
	assert.equal(warningCount, 1, takeover.stderr);
});

await scenario("model switch: skills sections stay byte-identical", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const session = createRpcSession({
		label: "model-switch",
		plan: [
			{ type: "text", text: "FIRST" },
			{ type: "text", text: "SECOND" },
		],
	});
	try {
		await session.promptAndWait("first prompt", "m1");
		const firstRequest = session.requests()[0];
		const firstSystem = requestSystem(firstRequest);
		const firstSkills = extractTagBlock(firstSystem, "skills");
		const firstDeferred = extractTagBlock(firstSystem, "pi_skills_deferred");
		assert.ok(firstSkills);
		assert.ok(firstDeferred);

		const from = session.records.length;
		await session.send({
			id: "set-model",
			type: "set_model",
			provider: "stub",
			modelId: "stub-model-2",
		});
		const response = await session.waitFor(
			(record) => record.type === "response" && record.id === "set-model",
			from,
			"set_model response",
		);
		assert.equal(response.success, true, JSON.stringify(response));
		assert.equal(session.requests().length, 1);

		await session.promptAndWait("second prompt", "m2");
		const requests = session.requests();
		assert.equal(requests.length, 2);
		const secondSystem = requestSystem(requests[1]);
		assert.equal(extractTagBlock(secondSystem, "skills"), firstSkills);
		assert.equal(extractTagBlock(secondSystem, "pi_skills_deferred"), firstDeferred);
		assert.notEqual(secondSystem, firstSystem);
		assert.match(secondSystem, /stub-model-2/);
	} finally {
		await session.close();
	}
});

await scenario("search: hit returns deferred metadata and keeps system prefix stable", async () => {
	const { run, resultText } = await searchViaPlugin("run database migrations");
	const [first, second] = run.requests;
	assert.ok(toolByName(first, "skills_search"), "skills_search is declared");
	assert.equal(
		JSON.stringify(second.json.messages[0]),
		JSON.stringify(first.json.messages[0]),
		"system message must be byte-identical across the tool turn",
	);
	assert.equal(
		JSON.stringify(second.json.tools),
		JSON.stringify(first.json.tools),
		"tool declarations must be byte-identical across the tool turn",
	);
	assert.deepEqual(
		second.json.messages.slice(0, first.json.messages.length),
		first.json.messages,
		"earlier messages must remain an exact prefix",
	);
	const gamma = skillByName("gamma");
	assert.ok(resultText.includes("gamma"));
	assert.ok(resultText.includes(gamma.description));
	assert.ok(resultText.includes(skillPath("gamma")));
	assert.equal(resultText.includes("alpha"), false);
	assert.equal(resultText.includes("beta"), false);
	assert.equal(requestSystem(first).includes(gamma.description), false);
	assert.equal(requestSystem(second).includes(gamma.description), false);
	assert.equal(second.json.messages.some((message) => messageText(message).includes(gamma.description)), true);
	assert.equal(
		second.json.messages
			.slice(0, first.json.messages.length)
			.some((message) => messageText(message).includes(gamma.description)),
		false,
		"tool result appears only in the appended tail",
	);
});

await scenario("search: triggers work, defaults are excluded, and misses are explicit", async () => {
	const triggerHit = await searchViaPlugin("blue-green cutover");
	const gamma = skillByName("gamma");
	assert.ok(triggerHit.resultText.includes("gamma"));
	assert.ok(triggerHit.resultText.includes(gamma.description));
	assert.ok(triggerHit.resultText.includes(skillPath("gamma")));

	const defaultOnly = await searchViaPlugin("extract text and tables from pdf documents");
	assert.equal(defaultOnly.resultText.includes("alpha"), false);
	assert.equal(defaultOnly.resultText.includes(skillByName("alpha").description), false);

	const miss = await searchViaPlugin("quantum blockchain knitting");
	assert.match(miss.resultText, /No deferred skill matched/);
	for (const name of DEFERRED_NAMES) {
		assert.equal(miss.resultText.includes(name), false);
	}
});

await scenario("usage: a successful read is recorded and persisted", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const before = readData();
	const run = await runPi({
		label: "usage-read",
		prompt: "load gamma",
		plan: [
			{ type: "tool", name: "read", args: { path: skillPath("gamma") }, id: "call_read" },
			{ type: "text", text: "READ_DONE" },
		],
	});
	assertSucceeded(run);
	assert.equal(run.requests.length, 2);
	assert.match(tailMessages(run, 0, 1), /Use gamma to run database migrations/);
	const after = readData();
	assert.equal(after.usage.gamma.useCount, before.usage.gamma.useCount + 1);
	assert.ok(after.usage.gamma.lastUsedAtMs > before.usage.gamma.lastUsedAtMs);
	assert.equal(after.usage.alpha.useCount, before.usage.alpha.useCount);
	assert.equal(after.usage.beta.useCount, before.usage.beta.useCount);
});

await scenario("usage: files under the skill baseDir also count", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const extraDir = join(AGENT, "skills", "gamma", "references");
	mkdirSync(extraDir, { recursive: true });
	writeFileSync(join(extraDir, "guide.md"), "Gamma reference guide.\n", "utf8");
	const run = await runPi({
		label: "usage-basedir-read",
		prompt: "load the gamma guide",
		plan: [
			{
				type: "tool",
				name: "read",
				args: { path: join(extraDir, "guide.md") },
				id: "call_read_ref",
			},
			{ type: "text", text: "READ_DONE" },
		],
	});
	assertSucceeded(run);
	assert.equal(run.requests.length, 2);
	assert.equal(readData().usage.gamma.useCount, 1);
});

await scenario("usage: a failed read is not recorded", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const before = readData();
	const missing = join(AGENT, "skills", "gamma", "missing.md");
	const run = await runPi({
		label: "usage-failed-read",
		prompt: "load the missing gamma file",
		plan: [
			{ type: "tool", name: "read", args: { path: missing }, id: "call_read_fail" },
			{ type: "text", text: "READ_FAILED_DONE" },
		],
	});
	assertSucceeded(run);
	assert.equal(run.requests.length, 2);
	const after = readData();
	assert.equal(after.usage.gamma.useCount, 0);
	assert.equal(after.usage.gamma.lastUsedAtMs, 0);
	assert.equal(after.usage.gamma.firstSeenAtMs, before.usage.gamma.firstSeenAtMs);
});

await scenario("usage: an explicit /skill: invocation counts as a use", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const run = await runPi({
		label: "usage-skill-command",
		prompt: "/skill:gamma please run the migration",
		plan: [{ type: "text", text: "SKILL_DONE" }],
	});
	assertSucceeded(run);
	assert.equal(run.requests.length, 1);
	const userMessage = run.requests[0].json.messages.find((message) => message.role === "user");
	assert.ok(userMessage, "user message is present");
	assert.match(messageText(userMessage), /<skill name="gamma"/);
	assert.equal(readData().usage.gamma.useCount, 1);
});

await scenario("command: non-interactive output uses stderr and never stdout", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const listRun = await runPi({ label: "command-list", prompt: "/skills list" });
	assertSucceeded(listRun);
	assert.equal(listRun.requests.length, 0, "a command must not call the model");
	assert.equal(listRun.stdout.trim(), "", "print-mode stdout is reserved for the answer");
	assert.match(listRun.stderr, /2 default \/ 3 deferred/);
	for (const name of [...DEFAULT_NAMES, ...DEFERRED_NAMES]) {
		assert.ok(listRun.stderr.includes(name), `list mentions ${name}`);
	}

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const bareRun = await runPi({ label: "command-bare", prompt: "/skills" });
	assertSucceeded(bareRun);
	assert.equal(bareRun.requests.length, 0);
	assert.equal(bareRun.stdout.trim(), "");
	assert.match(bareRun.stderr, /2 default \/ 3 deferred/);

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const jsonRun = await runPi({
		label: "command-json",
		prompt: "/skills list",
		mode: "json",
	});
	assertSucceeded(jsonRun);
	assert.equal(jsonRun.requests.length, 0);
	for (const line of jsonRun.stdout.split("\n").filter(Boolean)) {
		assert.doesNotThrow(() => JSON.parse(line), `stdout must remain JSONL: ${line}`);
	}
	assert.equal(jsonRun.stdout.includes("2 default / 3 deferred"), false);
	assert.equal(jsonRun.stdout.includes("alpha —"), false);
	assert.match(jsonRun.stderr, /2 default \/ 3 deferred/);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: false },
		data: preseedStore(),
	});
	const disabledPin = await runPi({ label: "command-disabled-pin", prompt: "/skills pin gamma" });
	assertSucceeded(disabledPin);
	assert.equal(disabledPin.requests.length, 0);
	assert.match(disabledPin.stderr, /disabled/);
	assert.equal(readData().pins.gamma, undefined);
});

await scenario("command: RPC mode delivers notifications through the UI channel", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const session = createRpcSession({ label: "command-rpc" });
	try {
		const from = session.records.length;
		await session.send({ id: "rpc-list", type: "prompt", message: "/skills list" });
		const response = await session.waitFor(
			(record) => record.type === "response" && record.id === "rpc-list",
			from,
			"rpc list response",
		);
		assert.equal(response.success, true, JSON.stringify(response));
		assert.equal(response.data?.disposition, "handled");
		const notify = await session.waitFor(
			(record) => record.type === "extension_ui_request" && record.method === "notify",
			from,
			"rpc notify",
		);
		assert.match(notify.message, /2 default \/ 3 deferred/);
		assert.equal(notify.notifyType, "info");
		assert.equal(session.requests().length, 0);
	} finally {
		await session.close();
	}
});

await scenario("compaction: session_compact is an epoch boundary and no mid-session promotion happens", async () => {
	prepareCase({
		plugin: true,
		config: SEPARATE_CONFIG,
		data: compactionStore(),
		settingsExtra: {
			compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 },
		},
	});
	const session = createRpcSession({
		label: "compaction-rpc",
		plan: [
			{ type: "tool", name: "read", args: { path: skillPath("gamma") }, id: "call_read_gamma" },
			{ type: "text", text: "READ_OK" },
			{ type: "text", text: "SECOND_OK" },
			{ type: "text", text: "COMPACTION_SUMMARY" },
			{ type: "text", text: "COMPACTION_SUMMARY" },
			{ type: "text", text: "POST_COMPACT_OK" },
		],
	});
	try {
		await session.promptAndWait("read gamma", "p1");
		assert.equal(session.requests().length, 2);
		const firstSystem = requestSystem(session.requests()[0]);
		const firstNative = extractTagBlock(firstSystem, "skills");
		const firstDeferred = extractTagBlock(firstSystem, "pi_skills_deferred");
		assert.ok(firstNative);
		assert.ok(firstDeferred);
		assert.ok(firstNative.includes(skillByName("beta").description));
		assert.equal(firstNative.includes(skillByName("gamma").description), false);
		assert.ok(firstDeferred.includes("<name>gamma</name>"));

		await session.promptAndWait("another turn", "p2");
		assert.equal(session.requests().length, 3);
		const beforeCompactSystem = requestSystem(session.requests()[2]);
		const beforeNative = extractTagBlock(beforeCompactSystem, "skills");
		const beforeDeferred = extractTagBlock(beforeCompactSystem, "pi_skills_deferred");
		assert.ok(beforeNative);
		assert.ok(beforeDeferred);
		assert.ok(beforeNative.includes(skillByName("beta").description));
		assert.equal(beforeNative.includes(skillByName("gamma").description), false);
		assert.ok(beforeDeferred.includes("<name>gamma</name>"));
		assert.equal(readData().usage.gamma.useCount, 1);

		const requestsBeforeCompact = session.requests().length;
		const compactResponse = await session.compactAndWait("compact-1");
		assert.match(String(compactResponse.data?.summary ?? ""), /COMPACTION_SUMMARY/);
		const requestsAfterCompact = session.requests().length;
		assert.ok(
			requestsAfterCompact > requestsBeforeCompact,
			"compaction should summarize through the provider",
		);
		assert.ok(
			session.records.some((record) => record.type === "compaction_end"),
			"compaction_end event observed",
		);

		await session.promptAndWait("after compact", "p3");
		const allRequests = session.requests();
		assert.equal(allRequests.length, requestsAfterCompact + 1);
		const afterSystem = requestSystem(allRequests[allRequests.length - 1]);
		const afterNative = extractTagBlock(afterSystem, "skills");
		const afterDeferred = extractTagBlock(afterSystem, "pi_skills_deferred");
		assert.ok(afterNative);
		assert.ok(afterDeferred);
		assert.ok(afterNative.includes(skillByName("gamma").description));
		assert.ok(afterNative.includes(skillByName("alpha").description));
		assert.equal(afterNative.includes(skillByName("beta").description), false);
		assert.equal(afterDeferred.includes("<name>gamma</name>"), false);
		assert.ok(afterDeferred.includes("<name>beta</name>"));
	} finally {
		await session.close();
	}
});

await scenario("pin/unpin: commands change tiers at the next epoch", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });

	const pinRun = await runPi({ label: "pin-command", prompt: "/skills pin gamma" });
	assertSucceeded(pinRun);
	assert.equal(pinRun.requests.length, 0);
	assert.equal(pinRun.stdout.trim(), "");
	assert.match(pinRun.stderr, /gamma pinned to default/);
	assert.equal(readData().pins.gamma.tier, "default");

	const pinnedRun = await runPi({ label: "pinned-prompt", prompt: "hello" });
	assertSucceeded(pinnedRun);
	assert.equal(pinnedRun.requests.length, 1);
	const pinnedSystem = requestSystem(pinnedRun.requests[0]);
	const pinnedNative = extractTagBlock(pinnedSystem, "skills");
	assert.ok(pinnedNative);
	const pinnedDeferred = extractTagBlock(pinnedSystem, "pi_skills_deferred");
	assert.ok(pinnedDeferred);
	assert.ok(pinnedNative.includes(skillByName("gamma").description));
	assert.equal(pinnedDeferred.includes("<name>gamma</name>"), false);
	// A pinned default takes one of the two default slots, so beta is displaced.
	assert.equal(pinnedNative.includes(skillByName("beta").description), false);
	assert.ok(pinnedDeferred.includes("<name>beta</name>"));
	assert.ok(pinnedDeferred.includes("<name>delta</name>"));
	assert.ok(pinnedDeferred.includes("<name>epsilon</name>"));

	const unpinRun = await runPi({ label: "unpin-command", prompt: "/skills unpin gamma" });
	assertSucceeded(unpinRun);
	assert.equal(unpinRun.requests.length, 0);
	assert.match(unpinRun.stderr, /gamma now follows the automatic tier/);
	assert.equal(readData().pins.gamma.tier, null);

	const unpinnedRun = await runPi({ label: "unpinned-prompt", prompt: "hello" });
	assertSucceeded(unpinnedRun);
	assert.equal(unpinnedRun.requests.length, 1);
	const unpinnedSystem = requestSystem(unpinnedRun.requests[0]);
	const unpinnedNative = extractTagBlock(unpinnedSystem, "skills");
	const unpinnedDeferred = extractTagBlock(unpinnedSystem, "pi_skills_deferred");
	assert.ok(unpinnedNative);
	assert.ok(unpinnedDeferred);
	assert.equal(unpinnedNative.includes(skillByName("gamma").description), false);
	assert.ok(unpinnedDeferred.includes("<name>gamma</name>"));

	const baselinePinnedSubset = await baselineSubset(["alpha", "gamma"], {
		label: "pin-baseline-alpha-gamma",
	});
	assertSucceeded(baselinePinnedSubset);
	assert.equal(
		pinnedNative,
		extractTagBlock(requestSystem(baselinePinnedSubset.requests[0]), "skills"),
	);
	const baselineTwo = await baselineSubset(DEFAULT_NAMES, { label: "pin-baseline-two" });
	assertSucceeded(baselineTwo);
	assert.equal(
		unpinnedNative,
		extractTagBlock(requestSystem(baselineTwo.requests[0]), "skills"),
	);
});

await scenario("session switch: session_start is an epoch boundary and flushes pending usage", async () => {
	const old = REFERENCE_NOW - 60 * DAY_MS;
	const skills = SKILLS.filter((skill) => skill.name === "alpha" || skill.name === "gamma");
	const data = {
		version: 1,
		usage: {
			alpha: { useCount: 2, lastUsedAtMs: old, firstSeenAtMs: old },
			gamma: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: old },
		},
		pins: {},
	};
	prepareCase({
		plugin: true,
		skills,
		config: { ...SEPARATE_CONFIG, defaultSkillCount: 1 },
		data,
	});
	const session = createRpcSession({
		label: "session-switch",
		plan: [
			{ type: "tool", name: "read", args: { path: skillPath("gamma") }, id: "call_read_gamma" },
			{ type: "text", text: "READ_OK" },
			{ type: "text", text: "SECOND_OK" },
		],
	});
	try {
		await session.promptAndWait("read gamma", "s1");
		assert.equal(session.requests().length, 2);
		const firstSystem = requestSystem(session.requests()[0]);
		assert.ok(extractTagBlock(firstSystem, "skills")?.includes(skillByName("alpha").description));
		assert.ok(extractTagBlock(firstSystem, "pi_skills_deferred")?.includes("<name>gamma</name>"));

		const from = session.records.length;
		await session.send({ id: "new-session", type: "new_session" });
		const response = await session.waitFor(
			(record) => record.type === "response" && record.id === "new-session",
			from,
			"new_session response",
		);
		assert.equal(response.success, true, JSON.stringify(response));
		assert.equal(readData().usage.gamma.useCount, 1, "session_start flushes pending usage");

		await session.promptAndWait("hello", "s2");
		const last = session.requests()[session.requests().length - 1];
		const afterSystem = requestSystem(last);
		assert.ok(
			extractTagBlock(afterSystem, "skills")?.includes(skillByName("gamma").description),
			"gamma is promoted in the new session",
		);
		assert.ok(extractTagBlock(afterSystem, "pi_skills_deferred")?.includes("<name>alpha</name>"));
	} finally {
		await session.close();
	}
});

await scenario("structural change: a newly discovered skill enters the deferred catalog", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const before = await runPi({ label: "structural-before", prompt: "hello" });
	assertSucceeded(before);
	assert.equal(extractTagBlock(requestSystem(before.requests[0]), "pi_skills_deferred").includes("zeta"), false);

	const zetaDir = join(AGENT, "skills", ZETA.name);
	mkdirSync(zetaDir, { recursive: true });
	writeFileSync(join(zetaDir, "SKILL.md"), skillContent(ZETA), "utf8");
	const after = await runPi({ label: "structural-after", prompt: "hello" });
	assertSucceeded(after);
	const system = requestSystem(after.requests[0]);
	const native = extractTagBlock(system, "skills");
	const deferred = extractTagBlock(system, "pi_skills_deferred");
	assert.ok(native);
	assert.ok(deferred);
	assert.ok(deferred.includes(`<name>${ZETA.name}</name>`));
	assert.ok(deferred.includes(skillPath(ZETA.name)));
	assert.equal(deferred.includes(ZETA.description), false);
	assert.equal(system.includes(ZETA.description), false);
	assert.equal(native.includes(ZETA.description), false);
});

await scenario("stability: separate CLI runs send byte-identical requests", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const runA = await runPi({ label: "stability-a", prompt: "hello" });
	const runB = await runPi({ label: "stability-b", prompt: "hello" });
	assertSucceeded(runA);
	assertSucceeded(runB);
	assert.equal(runA.requests.length, 1);
	assert.equal(runB.requests.length, 1);
	assert.notEqual(runA.requests[0].capturePath, runB.requests[0].capturePath);
	assert.ok(existsSync(runA.requests[0].capturePath));
	assert.ok(existsSync(runB.requests[0].capturePath));
	assert.ok(
		Buffer.from(runA.requests[0].raw, "utf8").equals(
			Buffer.from(runB.requests[0].raw, "utf8"),
		),
		"two independent runs must send identical bytes",
	);
});

await probe(
	"search L1: a one-character name or trigger is still an unconditional match",
	async () => {
		const errors = [];
		const nameSkill = {
			name: "r",
			description: "Unrelated helper for edge cases.",
			triggers: [],
			aliases: [],
			body: "Edge body.",
		};
		prepareCase({
			plugin: true,
			skills: [nameSkill],
			config: { ...SEPARATE_CONFIG, defaultSkillCount: 0 },
			data: preseedStore(),
		});
		const nameRun = await runPi({
			label: "probe-l1-name",
			prompt: "find a skill",
			plan: [
				{ type: "tool", name: "skills_search", args: { query: "r" }, id: "call_search" },
				{ type: "text", text: "DONE" },
			],
		});
		assertSucceeded(nameRun);
		const nameText = tailMessages(nameRun, 0, 1);
		if (!nameText.includes(nameSkill.description) || !nameText.includes(skillPath(nameSkill.name))) {
			errors.push(`name query did not hit r: ${nameText.slice(0, 220)}`);
		}

		const triggerSkill = {
			name: "trigger-target",
			description: "A target whose trigger is a one-character phrase.",
			triggers: ["q"],
			aliases: [],
			body: "Trigger body.",
		};
		prepareCase({
			plugin: true,
			skills: [triggerSkill],
			config: { ...SEPARATE_CONFIG, defaultSkillCount: 0 },
			data: preseedStore(),
		});
		const triggerRun = await runPi({
			label: "probe-l1-trigger",
			prompt: "find a skill",
			plan: [
				{ type: "tool", name: "skills_search", args: { query: "q" }, id: "call_search" },
				{ type: "text", text: "DONE" },
			],
		});
		assertSucceeded(triggerRun);
		const triggerText = tailMessages(triggerRun, 0, 1);
		if (
			!triggerText.includes(triggerSkill.description) ||
			!triggerText.includes(skillPath(triggerSkill.name))
		) {
			errors.push(`trigger query did not hit trigger-target: ${triggerText.slice(0, 220)}`);
		}
		if (errors.length > 0) throw new Error(errors.join("\n"));
	},
	{ strict: true },
);

await probe(
	"ordering: rendered deferred entries follow pi's discovery order (§4.1/§4.2/#34)",
	async () => {
		const old = REFERENCE_NOW - 30 * DAY_MS;
		const skills = [
			{ name: "aaa", description: "Low-score skill.", triggers: [], aliases: [] },
			{ name: "mmm", description: "Mid-score skill.", triggers: [], aliases: [] },
			{ name: "zzz", description: "High-score skill.", triggers: [], aliases: [] },
		];
		const data = {
			version: 1,
			usage: {
				aaa: { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: old },
				mmm: { useCount: 5, lastUsedAtMs: REFERENCE_NOW, firstSeenAtMs: old },
				zzz: { useCount: 10, lastUsedAtMs: REFERENCE_NOW, firstSeenAtMs: old },
			},
			pins: {},
		};
		prepareCase({ plugin: false, skills });
		const baseline = await runPi({ label: "probe-order-baseline", prompt: "hello" });
		assertSucceeded(baseline);
		const baselineBlock = extractTagBlock(requestSystem(baseline.requests[0]), "skills");
		assert.ok(baselineBlock);
		const expected = [...baselineBlock.matchAll(/<name>(.*?)<\/name>/g)].map((match) => match[1]);
		assert.equal(expected.length, 3, "baseline lists every skill");

		prepareCase({
			plugin: true,
			skills,
			config: { ...SEPARATE_CONFIG, defaultSkillCount: 0 },
			data,
		});
		const run = await runPi({ label: "probe-order", prompt: "hello" });
		assertSucceeded(run);
		const deferred = extractTagBlock(requestSystem(run.requests[0]), "pi_skills_deferred");
		assert.ok(deferred);
		const actual = [...deferred.matchAll(/<name>(.*?)<\/name>/g)].map((match) => match[1]);
		if (actual.join(",") !== expected.join(",")) {
			throw new Error(`expected discovery order ${expected.join(", ")}; got ${actual.join(", ")}`);
		}
	},
	{ strict: true },
);

await probe(
	"usage: a relative path resolved by pi is attributed to the skill",
	async () => {
		prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
		const relative = "../agent/skills/gamma/SKILL.md";
		const run = await runPi({
			label: "probe-relative-read",
			prompt: "load gamma",
			plan: [
				{ type: "tool", name: "read", args: { path: relative }, id: "call_read_rel" },
				{ type: "text", text: "READ_DONE" },
			],
		});
		assertSucceeded(run);
		assert.equal(run.requests.length, 2);
		const resultText = tailMessages(run, 0, 1);
		if (!resultText.includes("Use gamma to run database migrations")) {
			throw new Error(`read tool did not resolve the relative path: ${resultText.slice(0, 220)}`);
		}
		const count = readData().usage.gamma.useCount;
		if (count !== 1) {
			throw new Error(`read succeeded but useCount stayed ${count}`);
		}
	},
	{ strict: true },
);

stub.stop();

const failures = scenarios.filter((entry) => entry.status === "fail");
const strictProbeDeviations = probes.filter(
	(entry) => entry.status === "deviation" && entry.strict,
);
const report = {
	ok: failures.length === 0 && strictProbeDeviations.length === 0,
	piVersion,
	checkedAt: new Date().toISOString(),
	packageDir: PACKAGE_DIR,
	captureDir: CAPTURE_DIR,
	scenarios,
	probes,
};
writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");

const probePassed = probes.filter((entry) => entry.status === "pass").length;
const probeDeviations = probes.filter((entry) => entry.status === "deviation").length;
console.log(
	`\n${scenarios.length - failures.length}/${scenarios.length} scenarios passed; ` +
		`probes: ${probePassed} pass, ${probeDeviations} deviation(s); report: ${REPORT_PATH}`,
);
if (failures.length > 0 || strictProbeDeviations.length > 0) {
	process.exitCode = 1;
}