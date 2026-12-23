import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
const MODEL_DIR = process.env.MODEL_DIR ?? "/opt/pi-skills-defer-model";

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

/**
 * Has no lexical overlap with the Chinese prompt `天文学`; the real model
 * scores this description above the default semantic threshold.
 */
const SEMANTIC_SKILL = {
	name: "omega",
	description: "Guide to astronomy and telescopes.",
	body: "Use omega for astronomy questions.",
};

const SEPARATE_CONFIG = {
	version: 1,
	enabled: true,
	renderMode: "separate",
	defaultSkillCount: 2,
	newSkillDefaultPin: "auto",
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

/** Ready baseline pins for every fixture skill (all automatic). */
const AUTO_PINS = Object.fromEntries(
	[...SKILLS, ZETA].map((skill) => [skill.name, { tier: "auto", updatedAtMs: 1 }]),
);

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
		pins: { ...AUTO_PINS, ...pins },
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
		pins: { ...AUTO_PINS },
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

function modelDefinition(id, name, { reasoning = false, compat } = {}) {
	return {
		id,
		name,
		reasoning,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 4096,
		...(compat === undefined ? {} : { compat }),
	};
}

function writeModels(runId, port) {
	const baseUrl = `http://127.0.0.1:${port}/r/${runId}/v1`;
	const compatOn = { supportsMidConvoSystemMessages: true };
	const compatOff = { supportsMidConvoSystemMessages: false };
	const config = {
		providers: {
			stub: {
				name: "Stub Provider",
				baseUrl,
				api: "openai-completions",
				apiKey: "stub-key",
				models: [
					modelDefinition("stub-model", "Stub Model"),
					modelDefinition("stub-model-2", "Stub Model 2"),
					modelDefinition("stub-model-compat", "Stub Model Compat", { compat: compatOn }),
					modelDefinition("stub-model-compat-false", "Stub Model Compat False", {
						compat: compatOff,
					}),
				],
			},
			"stub-responses": {
				name: "Stub Responses Provider",
				baseUrl,
				api: "openai-responses",
				apiKey: "stub-key",
				models: [
					modelDefinition("stub-responses-model", "Stub Responses Model"),
					modelDefinition("stub-responses-compat", "Stub Responses Compat", {
						compat: compatOn,
					}),
					modelDefinition("stub-responses-compat-false", "Stub Responses Compat False", {
						compat: compatOff,
					}),
					modelDefinition("stub-responses-reasoning", "Stub Responses Reasoning", {
						reasoning: true,
						compat: compatOn,
					}),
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
	provider = "stub",
	model = "stub-model",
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
		provider,
		"--model",
		model,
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

	for (const [index, request] of run.requests.entries()) {
		requestBytes.push({
			scenario: currentScenario,
			label,
			request: index + 1,
			bytes: Buffer.byteLength(request.raw, "utf8"),
		});
	}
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
function createRpcSession({
	label,
	plan = [{ type: "text", text: "STUB_OK" }],
	tools,
	provider = "stub",
	model = "stub-model",
}) {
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
		provider,
		"--model",
		model,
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
	const recordListeners = new Set();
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
					for (const listener of [...recordListeners]) {
						try {
							listener(record);
						} catch {
							// listeners only observe; they must not break the reader
						}
					}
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
		onRecord(listener) {
			recordListeners.add(listener);
			return () => recordListeners.delete(listener);
		},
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
			for (const [index, request] of run.requests.entries()) {
				requestBytes.push({
					scenario: currentScenario,
					label,
					request: index + 1,
					bytes: Buffer.byteLength(request.raw, "utf8"),
				});
			}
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
	const body = request.json;
	if (typeof body.instructions === "string" && body.instructions.length > 0) {
		return body.instructions;
	}
	const items = Array.isArray(body.input) ? body.input : [];
	const systemItems = items.filter(
		(entry) => entry?.role === "system" || entry?.role === "developer",
	);
	if (systemItems.length > 0) {
		return systemItems.map(messageText).join("\n");
	}
	const messages = Array.isArray(body.messages) ? body.messages : [];
	const message = messages.find((entry) => entry.role === "system");
	assert.ok(message, "request has no system message");
	return messageText(message);
}

function normalizeRequestMessages(request) {
	const body = request.json;
	if (Array.isArray(body.input)) {
		const normalized = [];
		for (const item of body.input) {
			if (!item || typeof item !== "object") continue;
			if (
				item.role === "system" ||
				item.role === "developer" ||
				item.role === "user" ||
				item.role === "assistant"
			) {
				normalized.push({ role: item.role, kind: "message", text: messageText(item) });
			} else if (item.type === "function_call") {
				normalized.push({
					role: "assistant",
					kind: "toolCall",
					name: item.name,
					text: item.arguments ?? "",
				});
			} else if (
				item.type === "function_call_output" ||
				item.type === "custom_tool_call_output"
			) {
				normalized.push({
					role: "tool",
					kind: "toolResult",
					text:
						typeof item.output === "string"
							? item.output
							: messageText({ content: item.output }),
				});
			}
		}
		return normalized;
	}
	return (body.messages ?? []).map((entry) => ({
		role: entry.role,
		kind: entry.role === "tool" ? "toolResult" : "message",
		text: messageText(entry),
	}));
}

function updateEntries(request) {
	return normalizeRequestMessages(request).filter((entry) =>
		entry.text.includes("<system-availability-update>"),
	);
}

function updateBlocks(request) {
	const text = normalizeRequestMessages(request)
		.map((entry) => entry.text)
		.join("\n");
	return text.match(/<system-availability-update>[\s\S]*?<\/system-availability-update>/g) ?? [];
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
	return (request.json.tools ?? []).find(
		(tool) => tool.function?.name === name || tool.name === name,
	);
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

function readConfig() {
	return JSON.parse(readFileSync(join(AGENT, "pi-skills-defer", "config.json"), "utf8"));
}

function assertJsonStream(stdout) {
	for (const line of stdout.split("\n").filter(Boolean)) {
		assert.doesNotThrow(() => JSON.parse(line), `stdout must remain JSONL: ${line}`);
	}
}

function skillPath(name, file = "SKILL.md") {
	return join(AGENT, "skills", name, file);
}

function tailMessages(run, firstRequestIndex, secondRequestIndex) {
	const before = normalizeRequestMessages(run.requests[firstRequestIndex]).length;
	return normalizeRequestMessages(run.requests[secondRequestIndex])
		.slice(before)
		.map((entry) => entry.text)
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
const requestBytes = [];
let currentScenario = null;

async function scenario(name, fn) {
	currentScenario = name;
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
	} finally {
		currentScenario = null;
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
		config: { version: 1, enabled: true, defaultSkillCount: 99, newSkillDefaultPin: "auto" },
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
		config: { version: 1, enabled: true, renderMode: "takeover", defaultSkillCount: 2, newSkillDefaultPin: "auto" },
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
			newSkillDefaultPin: "auto",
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

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const jsonBare = await runPi({ label: "command-json-bare", prompt: "/skills", mode: "json" });
	assertSucceeded(jsonBare);
	assert.equal(jsonBare.requests.length, 0);
	assertJsonStream(jsonBare.stdout);
	assert.equal(jsonBare.stdout.includes("2 default / 3 deferred"), false);
	assert.match(jsonBare.stderr, /2 default \/ 3 deferred/);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: false },
		data: preseedStore(),
	});
	const disabledPinBefore = readData().pins.gamma;
	const disabledPin = await runPi({ label: "command-disabled-pin", prompt: "/skills pin gamma" });
	assertSucceeded(disabledPin);
	assert.equal(disabledPin.requests.length, 0);
	assert.match(disabledPin.stderr, /disabled/);
	assert.deepEqual(readData().pins.gamma, disabledPinBefore);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: false },
		data: preseedStore(),
	});
	const jsonDisabledBefore = readData().pins.gamma;
	const jsonDisabled = await runPi({
		label: "command-json-disabled-pin",
		prompt: "/skills pin gamma",
		mode: "json",
	});
	assertSucceeded(jsonDisabled);
	assert.equal(jsonDisabled.requests.length, 0);
	assertJsonStream(jsonDisabled.stdout);
	assert.equal(jsonDisabled.stdout.includes("disabled"), false);
	assert.match(jsonDisabled.stderr, /disabled/);
	assert.deepEqual(readData().pins.gamma, jsonDisabledBefore);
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

await scenario("command: setting, pin/auto/defer and show work in print and JSON modes", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });

	const settingRun = await runPi({ label: "setting-value", prompt: "/skills setting deferred" });
	assertSucceeded(settingRun);
	assert.equal(settingRun.requests.length, 0);
	assert.equal(settingRun.stdout.trim(), "");
	assert.equal(
		settingRun.stderr.trim(),
		"newSkillDefaultPin set to deferred. Run /reload to apply the changes.",
	);
	const config = readConfig();
	assert.equal(config.version, 1);
	assert.equal(config.defaultSkillCount, 2);
	assert.equal(config.newSkillDefaultPin, "deferred");

	const currentRun = await runPi({ label: "setting-current", prompt: "/skills setting" });
	assertSucceeded(currentRun);
	assert.equal(currentRun.stdout.trim(), "");
	const currentLines = currentRun.stderr.trim().split("\n");
	assert.equal(currentLines.length, 14);
	assert.equal(currentLines[0], "enabled = true");
	assert.equal(currentLines[5], "newSkillDefaultPin = deferred");
	assert.equal(currentLines[13], "modelDir = (default)");

	const showRun = await runPi({ label: "show-skill", prompt: "/skills show alpha" });
	assertSucceeded(showRun);
	assert.equal(showRun.requests.length, 0);
	assert.equal(showRun.stdout.trim(), "");
	assert.equal(
		showRun.stderr.trim(),
		`alpha\n${skillByName("alpha").description}\n${skillPath("alpha")}`,
	);

	const autoRun = await runPi({ label: "auto-gamma", prompt: "/skills auto gamma" });
	assertSucceeded(autoRun);
	assert.equal(autoRun.stdout.trim(), "");
	assert.equal(autoRun.stderr.trim(), "gamma pinned to auto.");
	assert.equal(readData().pins.gamma.tier, "auto");

	const deferRun = await runPi({ label: "defer-delta", prompt: "/skills defer delta" });
	assertSucceeded(deferRun);
	assert.equal(deferRun.stdout.trim(), "");
	assert.equal(deferRun.stderr.trim(), "delta pinned to deferred.");
	assert.equal(readData().pins.delta.tier, "deferred");

	const invalidRun = await runPi({ label: "setting-invalid", prompt: "/skills setting nope" });
	assertSucceeded(invalidRun);
	assert.equal(
		invalidRun.stderr.trim(),
		'Invalid setting "nope". Valid settings: enabled, renderMode, defaultSkillCount, protectionDays, halfLifeDays, newSkillDefaultPin, updateFullSkillCount, triggerThreshold, maxSearchResults, maxSearchResultsHardLimit, queryMaxChars, semanticEnabled, semanticThreshold, modelDir.',
	);

	const unknownRun = await runPi({ label: "unknown-subcommand", prompt: "/skills bogus" });
	assertSucceeded(unknownRun);
	assert.equal(unknownRun.stderr.trim(), 'Unknown subcommand "bogus".');

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const jsonSetting = await runPi({
		label: "json-setting",
		prompt: "/skills setting auto",
		mode: "json",
	});
	assertSucceeded(jsonSetting);
	for (const line of jsonSetting.stdout.split("\n").filter(Boolean)) {
		assert.doesNotThrow(() => JSON.parse(line), `stdout must remain JSONL: ${line}`);
	}
	assert.equal(jsonSetting.stdout.includes("newSkillDefaultPin"), false);
	assert.match(
		jsonSetting.stderr,
		/newSkillDefaultPin set to auto\. Run \/reload to apply the changes\./,
	);

	const jsonShow = await runPi({
		label: "json-show",
		prompt: "/skills show alpha",
		mode: "json",
	});
	assertSucceeded(jsonShow);
	assert.equal(jsonShow.requests.length, 0);
	assertJsonStream(jsonShow.stdout);
	assert.equal(jsonShow.stdout.includes("Alpha PDF toolkit"), false);
	assert.equal(
		jsonShow.stderr.trim(),
		`alpha\n${skillByName("alpha").description}\n${skillPath("alpha")}`,
	);

	const jsonPin = await runPi({
		label: "json-pin-gamma",
		prompt: "/skills pin gamma",
		mode: "json",
	});
	assertSucceeded(jsonPin);
	assert.equal(jsonPin.requests.length, 0);
	assertJsonStream(jsonPin.stdout);
	assert.equal(jsonPin.stdout.includes("gamma pinned to default"), false);
	assert.equal(jsonPin.stderr.trim(), "gamma pinned to default.");
	assert.equal(readData().pins.gamma.tier, "default");

	const jsonDefer = await runPi({
		label: "json-defer-beta",
		prompt: "/skills defer beta",
		mode: "json",
	});
	assertSucceeded(jsonDefer);
	assert.equal(jsonDefer.requests.length, 0);
	assertJsonStream(jsonDefer.stdout);
	assert.equal(jsonDefer.stdout.includes("beta pinned to deferred"), false);
	assert.equal(jsonDefer.stderr.trim(), "beta pinned to deferred.");
	assert.equal(readData().pins.beta.tier, "deferred");

	const jsonAuto = await runPi({
		label: "json-auto-beta",
		prompt: "/skills auto beta",
		mode: "json",
	});
	assertSucceeded(jsonAuto);
	assert.equal(jsonAuto.requests.length, 0);
	assertJsonStream(jsonAuto.stdout);
	assert.equal(jsonAuto.stdout.includes("beta pinned to auto"), false);
	assert.equal(jsonAuto.stderr.trim(), "beta pinned to auto.");
	assert.equal(readData().pins.beta.tier, "auto");
});

await scenario("command: non-interactive not-ready guidance and per-session warning", async () => {
	const unsetConfig = { ...SEPARATE_CONFIG };
	delete unsetConfig.newSkillDefaultPin;
	prepareCase({ plugin: true, config: unsetConfig, data: preseedStore() });

	const guidance = await runPi({ label: "not-ready-guidance", prompt: "/skills" });
	assertSucceeded(guidance);
	assert.equal(guidance.requests.length, 0);
	assert.equal(guidance.stdout.trim(), "");
	assert.equal(
		guidance.stderr.trim(),
		"pi-skills-defer is not ready: the default pin for new skills is not set. Run /skills in TUI or RPC mode to finish setup, or use /skills setting <auto|default|deferred> and /skills pin|auto|defer <skill-name>.",
	);

	const warning = await runPi({ label: "not-ready-warning", prompt: "hello" });
	assertSucceeded(warning);
	assert.equal(warning.requests.length, 1);
	const warningLine = "[pi-skills-defer] Skills catalog is not ready yet. Run /skills to finish setup.";
	assert.equal(warning.stderr.split(warningLine).length - 1, 1, warning.stderr);
	const warningSystem = requestSystem(warning.requests[0]);
	assert.equal(extractTagBlock(warningSystem, "pi_skills_deferred"), undefined);
	assert.ok(extractTagBlock(warningSystem, "skills")?.includes(skillByName("alpha").description));
	assert.equal(warning.stdout.includes("pi-skills-defer"), false);

	const listDiagnostic = await runPi({ label: "not-ready-list", prompt: "/skills list" });
	assertSucceeded(listDiagnostic);
	assert.equal(listDiagnostic.stdout.trim(), "");
	assert.match(listDiagnostic.stderr, /^5 skills · not ready$/m);
	assert.match(listDiagnostic.stderr, /^alpha — pin auto$/m);

	prepareCase({ plugin: true, config: unsetConfig, data: preseedStore() });
	const jsonGuidance = await runPi({ label: "json-guidance", prompt: "/skills", mode: "json" });
	assertSucceeded(jsonGuidance);
	for (const line of jsonGuidance.stdout.split("\n").filter(Boolean)) {
		assert.doesNotThrow(() => JSON.parse(line), `stdout must remain JSONL: ${line}`);
	}
	assert.equal(jsonGuidance.stdout.includes("pi-skills-defer is not ready"), false);
	assert.match(
		jsonGuidance.stderr,
		/pi-skills-defer is not ready: the default pin for new skills is not set/,
	);

	prepareCase({ plugin: true, config: unsetConfig, data: preseedStore() });
	const jsonWarning = await runPi({
		label: "json-not-ready-warning",
		prompt: "hello",
		mode: "json",
	});
	assertSucceeded(jsonWarning);
	assert.equal(jsonWarning.requests.length, 1);
	assertJsonStream(jsonWarning.stdout);
	assert.equal(
		jsonWarning.stdout.includes("Skills catalog is not ready yet. Run /skills to finish setup."),
		false,
	);
	const jsonWarningLine =
		"[pi-skills-defer] Skills catalog is not ready yet. Run /skills to finish setup.";
	assert.equal(jsonWarning.stderr.split(jsonWarningLine).length - 1, 1, jsonWarning.stderr);
	const jsonWarningSystem = requestSystem(jsonWarning.requests[0]);
	assert.equal(extractTagBlock(jsonWarningSystem, "pi_skills_deferred"), undefined);
	assert.ok(extractTagBlock(jsonWarningSystem, "skills")?.includes(skillByName("alpha").description));
});

await scenario("command: RPC setting writes config and keeps the instance in passthrough", async () => {
	const unsetConfig = { ...SEPARATE_CONFIG };
	delete unsetConfig.newSkillDefaultPin;
	prepareCase({ plugin: true, config: unsetConfig, data: preseedStore() });
	const session = createRpcSession({ label: "rpc-setting" });
	try {
		const from = session.records.length;
		await session.send({ id: "setting", type: "prompt", message: "/skills setting auto" });
		const response = await session.waitFor(
			(record) => record.type === "response" && record.id === "setting",
			from,
			"setting response",
		);
		assert.equal(response.success, true, JSON.stringify(response));
		assert.equal(response.data?.disposition, "handled");
		const notify = await session.waitFor(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				String(record.message).includes("newSkillDefaultPin set to auto"),
			from,
			"setting notify",
		);
		assert.equal(
			notify.message,
			"newSkillDefaultPin set to auto. Run /reload to apply the changes.",
		);
		assert.equal(notify.notifyType, "info");
		assert.equal(readConfig().newSkillDefaultPin, "auto");

		await session.promptAndWait("hello", "hello-after-setting");
		assert.equal(session.requests().length, 1);
		const system = requestSystem(session.requests()[0]);
		assert.equal(extractTagBlock(system, "pi_skills_deferred"), undefined);
		assert.ok(extractTagBlock(system, "skills")?.includes(skillByName("alpha").description));
		const warnings = session.records.filter(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				record.notifyType === "warning",
		);
		assert.equal(warnings.length, 0);
	} finally {
		await session.close();
	}
});

// This scenario covers the CLI setting-form contract. Disable semantic
// preloading for this scenario only so writing an invalid modelDir does not
// trigger a session_start warning on the next CLI invocation; the warning
// contract is covered by "availability: invalid modelDir warns once and
// lexical still pushes". Never mutate the shared SEPARATE_CONFIG (see the
// scenarios that rely on its default semanticEnabled: true).
await scenario("command: setting CLI forms validate, write and keep stdout clean", async () => {
	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, semanticEnabled: false },
		data: preseedStore(),
	});

	const countRun = await runPi({
		label: "setting-count",
		prompt: "/skills setting defaultSkillCount 5",
	});
	assertSucceeded(countRun);
	assert.equal(countRun.stdout.trim(), "");
	assert.equal(
		countRun.stderr.trim(),
		"defaultSkillCount set to 5. Run /reload to apply the changes.",
	);
	assert.equal(readConfig().defaultSkillCount, 5);

	const invalidValue = await runPi({
		label: "setting-threshold-invalid",
		prompt: "/skills setting triggerThreshold 1.5",
	});
	assertSucceeded(invalidValue);
	assert.equal(
		invalidValue.stderr.trim(),
		'The setting was not saved: Invalid value "1.5" for triggerThreshold. Expected a number in [0, 1].',
	);
	assert.equal(readConfig().triggerThreshold, undefined);

	const nullPin = await runPi({
		label: "setting-null-pin",
		prompt: "/skills setting newSkillDefaultPin null",
	});
	assertSucceeded(nullPin);
	assert.equal(
		nullPin.stderr.trim(),
		'The setting was not saved: Invalid value "null" for newSkillDefaultPin. Expected one of: auto, default, deferred.',
	);
	assert.equal(readConfig().newSkillDefaultPin, "auto");

	const legacy = await runPi({ label: "setting-legacy-auto", prompt: "/skills setting auto" });
	assertSucceeded(legacy);
	assert.equal(
		legacy.stderr.trim(),
		"newSkillDefaultPin set to auto. Run /reload to apply the changes.",
	);

	const spaced = await runPi({
		label: "setting-model-dir-spaces",
		prompt: "/skills setting modelDir /models/my model dir",
	});
	assertSucceeded(spaced);
	assert.equal(
		spaced.stderr.trim(),
		"modelDir set to /models/my model dir. Run /reload to apply the changes.",
	);
	assert.equal(readConfig().modelDir, "/models/my model dir");

	const cleared = await runPi({
		label: "setting-model-dir-null",
		prompt: "/skills setting modelDir null",
	});
	assertSucceeded(cleared);
	assert.equal(
		cleared.stderr.trim(),
		"modelDir set to (default). Run /reload to apply the changes.",
	);
	assert.equal(readConfig().modelDir, null);

	const jsonRun = await runPi({
		label: "json-setting-field",
		prompt: "/skills setting defaultSkillCount 4",
		mode: "json",
	});
	assertSucceeded(jsonRun);
	assertJsonStream(jsonRun.stdout);
	assert.equal(jsonRun.stdout.includes("defaultSkillCount set to"), false);
	assert.match(
		jsonRun.stderr,
		/defaultSkillCount set to 4\. Run \/reload to apply the changes\./,
	);
	assert.equal(readConfig().defaultSkillCount, 4);
});

await scenario("command: disabled state blocks list/reset but allows setting", async () => {
	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, enabled: false },
		data: preseedStore(),
	});
	const listRun = await runPi({ label: "disabled-list", prompt: "/skills list" });
	assertSucceeded(listRun);
	assert.equal(listRun.stderr.trim(), "pi-skills-defer is disabled in its configuration.");

	const resetRun = await runPi({ label: "disabled-reset", prompt: "/skills reset auto" });
	assertSucceeded(resetRun);
	assert.equal(resetRun.stderr.trim(), "pi-skills-defer is disabled in its configuration.");
	assert.equal(readData().pins.alpha.tier, "auto");

	const settingRun = await runPi({
		label: "disabled-setting",
		prompt: "/skills setting defaultSkillCount 3",
	});
	assertSucceeded(settingRun);
	assert.equal(
		settingRun.stderr.trim(),
		"defaultSkillCount set to 3. Run /reload to apply the changes.",
	);
	assert.equal(readConfig().defaultSkillCount, 3);
	assert.equal(readConfig().enabled, false);
});

await scenario("command: setting fail-fast on corrupt config", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	writeFileSync(join(AGENT, "pi-skills-defer", "config.json"), "{ not json", "utf8");

	const printRun = await runPi({ label: "corrupt-setting", prompt: "/skills setting" });
	assertSucceeded(printRun);
	assert.equal(printRun.stdout.trim(), "");
	assert.match(printRun.stderr, /config\.json is not valid JSON:/);
	assert.ok(
		printRun.stderr.includes("Fix or remove config.json, run /reload, and retry /skills."),
	);
	assert.equal(printRun.stderr.includes("enabled ="), false);

	const session = createRpcSession({ label: "corrupt-setting-rpc" });
	try {
		const from = session.records.length;
		await session.send({ id: "corrupt-setting", type: "prompt", message: "/skills setting" });
		const response = await session.waitFor(
			(record) => record.type === "response" && record.id === "corrupt-setting",
			from,
			"corrupt setting response",
		);
		assert.equal(response.success, true, JSON.stringify(response));
		const errorNotify = await session.waitFor(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				record.notifyType === "error",
			from,
			"corrupt setting error",
		);
		assert.match(errorNotify.message, /config\.json is not valid JSON:/);
		const warningNotify = await session.waitFor(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				record.notifyType === "warning",
			from,
			"corrupt setting warning",
		);
		assert.equal(
			warningNotify.message,
			"Fix or remove config.json, run /reload, and retry /skills.",
		);
		assert.equal(
			session.records
				.slice(from)
				.some(
					(record) =>
						record.type === "extension_ui_request" && record.method === "select",
				),
			false,
		);
	} finally {
		await session.close();
	}
});

await scenario("command: setting RPC menu covers fields, cancels and two-step modelDir", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const session = createRpcSession({ label: "setting-rpc-menu" });
	const notifications = [];
	let steps = 0;
	try {
		const off = session.onRecord((record) => {
			if (record.type !== "extension_ui_request") return;
			if (record.method === "notify") {
				notifications.push(record);
				return;
			}
			steps += 1;
			if (record.method === "select") {
				if (steps === 1) {
					assert.equal(record.title, "Settings (14)");
					assert.equal(record.options.length, 14);
					assert.ok(record.options.includes("defaultSkillCount: 2"));
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "defaultSkillCount: 2",
					});
				} else if (steps === 3) {
					assert.equal(record.title, "Settings (14)");
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "enabled: true",
					});
				} else if (steps === 4) {
					assert.equal(record.title, "enabled");
					assert.deepEqual(record.options, ["true", "false"]);
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "false",
					});
				} else if (steps === 5) {
					assert.equal(record.title, "Settings (14)");
					assert.ok(
						record.options.includes("enabled: false (active true, reload pending.)"),
					);
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "modelDir: (default)",
					});
				} else if (steps === 6) {
					assert.equal(record.title, "modelDir");
					assert.deepEqual(record.options, ["Set path...", "Use default (null)"]);
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "Set path...",
					});
				} else if (steps === 8) {
					assert.equal(record.title, "Settings (14)");
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "modelDir: (default)",
					});
				} else if (steps === 9) {
					assert.equal(record.title, "modelDir");
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "Use default (null)",
					});
				} else {
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						cancelled: true,
					});
				}
			} else if (record.method === "input") {
				if (steps === 2) {
					assert.match(
						record.title,
						/^defaultSkillCount \(current 2, range >= 0, default 8\)/,
					);
					assert.equal(record.placeholder, "2");
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "",
					});
				} else if (steps === 7) {
					assert.equal(record.title, "modelDir (current (default))");
					assert.equal(record.placeholder, "");
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "",
					});
				} else {
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						cancelled: true,
					});
				}
			}
		});
		await session.promptAndWait("/skills setting", "setting-menu");
		off();
		assert.equal(steps, 10);
		const messages = notifications.map((record) => record.message);
		assert.equal(
			messages.includes("enabled set to false. Run /reload to apply the changes."),
			true,
			`notifications: ${JSON.stringify(messages)}`,
		);
		assert.equal(
			messages.includes("modelDir set to (default). Run /reload to apply the changes."),
			true,
			`notifications: ${JSON.stringify(messages)}`,
		);
		assert.equal(messages.some((message) => message.includes("defaultSkillCount")), false);
		assert.equal(readConfig().enabled, false);
		assert.equal(readConfig().modelDir, null);
	} finally {
		await session.close();
	}
});

await scenario("command: reset visible skills from CLI and RPC", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });

	const resetRun = await runPi({ label: "reset-deferred", prompt: "/skills reset deferred" });
	assertSucceeded(resetRun);
	assert.equal(resetRun.stdout.trim(), "");
	assert.equal(resetRun.stderr.trim(), "All 5 visible skills pinned to deferred.");
	const afterReset = readData();
	for (const skill of SKILLS) {
		assert.equal(afterReset.pins[skill.name].tier, "deferred");
	}
	assert.equal(afterReset.pins.zeta.tier, "auto");
	assert.equal(afterReset.usage.alpha.useCount, 10);

	const missingArg = await runPi({ label: "reset-missing-arg", prompt: "/skills reset" });
	assertSucceeded(missingArg);
	assert.equal(missingArg.stderr.trim(), "Usage: /skills reset <auto|default|deferred>.");

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore(), skills: [] });
	const emptyRun = await runPi({ label: "reset-empty", prompt: "/skills reset auto" });
	assertSucceeded(emptyRun);
	assert.equal(emptyRun.stderr.trim(), "No visible skills to reset.");

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const session = createRpcSession({ label: "reset-rpc" });
	const notifications = [];
	let selectStep = 0;
	let confirmStep = 0;
	try {
		const off = session.onRecord((record) => {
			if (record.type !== "extension_ui_request") return;
			if (record.method === "notify") {
				notifications.push(record);
				return;
			}
			if (record.method === "select") {
				selectStep += 1;
				if (selectStep === 1 || selectStep === 3) {
					assert.equal(record.title, "Choose a pin for all 5 visible skills:");
					assert.deepEqual(record.options, ["auto", "default", "deferred"]);
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						value: "deferred",
					});
				} else {
					void session.send({
						type: "extension_ui_response",
						id: record.id,
						cancelled: true,
					});
				}
			} else if (record.method === "confirm") {
				confirmStep += 1;
				assert.equal(record.title, "Reset skills");
				assert.equal(record.message, 'Reset all 5 visible skills to "deferred"?');
				void session.send({
					type: "extension_ui_response",
					id: record.id,
					confirmed: confirmStep === 2,
				});
			}
		});

		await session.promptAndWait("/skills reset", "reset-decline");
		assert.equal(readData().pins.alpha.tier, "auto");
		await session.promptAndWait("/skills reset", "reset-select-cancel");
		assert.equal(readData().pins.alpha.tier, "auto");

		const from = session.records.length;
		await session.promptAndWait("/skills reset", "reset-accept");
		const notify = await session.waitFor(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				String(record.message).includes("All 5 visible skills pinned to deferred."),
			from,
			"reset notify",
		);
		assert.equal(notify.notifyType, "info");
		assert.equal(readData().pins.alpha.tier, "deferred");
		assert.equal(readData().pins.zeta.tier, "auto");

		await session.promptAndWait("/skills reset", "reset-exit");
		off();
		assert.equal(selectStep, 4);
		assert.equal(confirmStep, 2);
	} finally {
		await session.close();
	}
});

await scenario("host: pi 1.10.0 exports the settings UI primitives", async () => {
	const wrapper = existsSync(PI_BIN) ? readFileSync(PI_BIN, "utf8") : "";
	const match = wrapper.match(/"([^"]+\.js)"/);
	const base = match ? dirname(match[1]) : "/root/.bun/install/global";
	const script = `
		const mod = await import(Bun.resolveSync("@earendil-works/pi-tui", ${JSON.stringify(join(base, "x.js"))}));
		if (typeof mod.SettingsList !== "function") throw new Error("SettingsList export missing");
		if (typeof mod.Input !== "function") throw new Error("Input export missing");
		if (typeof mod.SettingsList.prototype.updateValue !== "function") throw new Error("SettingsList.updateValue missing");
		if (typeof mod.SettingsList.prototype.invalidate !== "function") throw new Error("SettingsList.invalidate missing");
		if (typeof mod.Input.prototype.setValue !== "function") throw new Error("Input.setValue missing");
		if (typeof mod.Input.prototype.render !== "function") throw new Error("Input.render missing");
		console.log("host-exports-ok");
	`;
	const output = execFileSync("bun", ["-e", script], { encoding: "utf8" });
	assert.match(output, /host-exports-ok/);
});

await scenario("command: pin completing the catalog appends the reload hint", async () => {
	const data = preseedStore();
	delete data.pins.gamma;
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data });
	const session = createRpcSession({ label: "rpc-pin-reload" });
	try {
		await session.promptAndWait("hello", "p1");
		const system1 = requestSystem(session.requests()[0]);
		assert.equal(extractTagBlock(system1, "pi_skills_deferred"), undefined);
		const warn = await session.waitFor(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				record.notifyType === "warning",
			0,
			"not-ready warning",
		);
		assert.equal(warn.message, "Skills catalog is not ready yet. Run /skills to finish setup.");

		const from = session.records.length;
		await session.send({ id: "pin-gamma", type: "prompt", message: "/skills pin gamma" });
		const response = await session.waitFor(
			(record) => record.type === "response" && record.id === "pin-gamma",
			from,
			"pin response",
		);
		assert.equal(response.success, true, JSON.stringify(response));
		const notify = await session.waitFor(
			(record) =>
				record.type === "extension_ui_request" &&
				record.method === "notify" &&
				String(record.message).includes("gamma pinned to default"),
			from,
			"pin notify",
		);
		assert.equal(notify.message, "gamma pinned to default. Run /reload to apply the changes.");
		assert.equal(notify.notifyType, "info");
		assert.equal(readData().pins.gamma.tier, "default");

		await session.promptAndWait("again", "p2");
		const system2 = requestSystem(session.requests()[1]);
		assert.equal(extractTagBlock(system2, "pi_skills_deferred"), undefined);
	} finally {
		await session.close();
	}

	const printData = preseedStore();
	delete printData.pins.gamma;
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: printData });
	const printPin = await runPi({ label: "print-pin-reload", prompt: "/skills pin gamma" });
	assertSucceeded(printPin);
	assert.equal(printPin.requests.length, 0);
	assert.equal(printPin.stdout.trim(), "");
	assert.equal(printPin.stderr.trim(), "gamma pinned to default. Run /reload to apply the changes.");
	assert.equal(readData().pins.gamma.tier, "default");
});

await scenario("command: RPC skills menu supports filter, search, clear and pinning", async () => {
	const data = preseedStore({
		alpha: { tier: "default", updatedAtMs: 1 },
		beta: { tier: "auto", updatedAtMs: 1 },
		gamma: { tier: "deferred", updatedAtMs: 1 },
		delta: { tier: "deferred", updatedAtMs: 1 },
		epsilon: { tier: "auto", updatedAtMs: 1 },
	});
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data });
	const session = createRpcSession({ label: "skills-rpc-menu" });
	const requests = [];
	const notifications = [];
	try {
		const script = [
			(req) => {
				assert.equal(req.title, "Skills (5/5)");
				assert.equal(req.options[0], "Filter: all");
				assert.equal(req.options[1], "Search: (none)");
				assert.equal(req.options.length, 7);
				return "Filter: all";
			},
			(req) => {
				assert.equal(req.title, "Filter skills:");
				assert.deepEqual(req.options, ["all", "default", "auto", "deferred"]);
				return "deferred";
			},
			(req) => {
				assert.equal(req.title, "Skills (2/5)");
				assert.equal(req.options[0], "Filter: deferred");
				assert.equal(req.options.length, 4);
				return "Search: (none)";
			},
			(req) => {
				assert.equal(req.title, "Search skills (empty clears):");
				assert.equal(req.placeholder, "");
				return "gamma";
			},
			(req) => {
				assert.equal(req.title, "Skills (1/5)");
				assert.equal(req.options[1], "Search: gamma");
				assert.equal(req.options[2], "Clear search");
				assert.ok(req.options[3].includes("gamma — deferred"));
				return "Clear search";
			},
			(req) => {
				assert.equal(req.title, "Skills (2/5)");
				assert.equal(req.options[0], "Filter: deferred");
				assert.equal(req.options[1], "Search: (none)");
				return req.options.find((option) => option.includes("gamma —"));
			},
			(req) => {
				assert.equal(req.title, "gamma");
				assert.deepEqual(req.options, [
					"Pin to default",
					"Pin to auto",
					"Pin to deferred",
					"Show description",
					"Back",
				]);
				return "Pin to default";
			},
			(req) => {
				// gamma now has pin default, so it leaves the deferred filter.
				assert.equal(req.title, "Skills (1/5)");
				assert.equal(req.options[0], "Filter: deferred");
				assert.equal(req.options.length, 3);
				return undefined;
			},
		];
		const off = session.onRecord((record) => {
			if (record.type !== "extension_ui_request") return;
			if (record.method === "notify") {
				notifications.push(record);
				return;
			}
			if (record.method !== "select" && record.method !== "input") return;
			requests.push(record);
			const handler = script.shift();
			if (!handler) return;
			const value = handler(record);
			void session.send(
				value === undefined
					? { type: "extension_ui_response", id: record.id, cancelled: true }
					: { type: "extension_ui_response", id: record.id, value },
			);
		});
		await session.promptAndWait("/skills", "skills-menu");
		off();
		assert.equal(requests.length, 8);
		assert.equal(script.length, 0);
		assert.equal(session.requests().length, 0);
		const pinnedNotice = notifications.find(
			(record) => String(record.message) === "gamma pinned to default.",
		);
		assert.ok(pinnedNotice, `expected pin notification, got ${JSON.stringify(notifications)}`);
		assert.equal(pinnedNotice.notifyType, "info");
		assert.equal(readData().pins.gamma.tier, "default");
	} finally {
		await session.close();
	}
});

await scenario("command: RPC skills menu reports a pin write failure", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const session = createRpcSession({ label: "skills-rpc-failure" });
	const notifications = [];
	try {
		let step = 0;
		const off = session.onRecord((record) => {
			if (record.type !== "extension_ui_request") return;
			if (record.method === "notify") {
				notifications.push(record);
				return;
			}
			if (record.method !== "select") return;
			step += 1;
			if (step === 1) {
				const rowOption = record.options.find((option) => option.startsWith("1. "));
				void session.send({ type: "extension_ui_response", id: record.id, value: rowOption });
			} else if (step === 2) {
				// A directory at data.json cannot be replaced by renameSync, so the write fails.
				const dataPath = join(AGENT, "pi-skills-defer", "data.json");
				rmSync(dataPath, { force: true });
				mkdirSync(dataPath);
				void session.send({
					type: "extension_ui_response",
					id: record.id,
					value: "Pin to deferred",
				});
			} else {
				void session.send({ type: "extension_ui_response", id: record.id, cancelled: true });
			}
		});
		await session.promptAndWait("/skills", "skills-rpc-failure");
		off();
		const errorNotice = notifications.find((record) => record.notifyType === "error");
		assert.ok(errorNotice, `expected an error notification, got ${JSON.stringify(notifications)}`);
		assert.ok(
			String(errorNotice.message).startsWith("The pin was not saved: "),
			errorNotice.message,
		);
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

await scenario("pin/auto: commands change tiers at the next epoch", async () => {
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

	const autoRun = await runPi({ label: "auto-command", prompt: "/skills auto gamma" });
	assertSucceeded(autoRun);
	assert.equal(autoRun.requests.length, 0);
	assert.equal(autoRun.stdout.trim(), "");
	assert.match(autoRun.stderr, /gamma pinned to auto/);
	assert.equal(readData().pins.gamma.tier, "auto");

	const autoPromptRun = await runPi({ label: "auto-prompt", prompt: "hello" });
	assertSucceeded(autoPromptRun);
	assert.equal(autoPromptRun.requests.length, 1);
	const autoSystem = requestSystem(autoPromptRun.requests[0]);
	const autoNative = extractTagBlock(autoSystem, "skills");
	const autoDeferred = extractTagBlock(autoSystem, "pi_skills_deferred");
	assert.ok(autoNative);
	assert.ok(autoDeferred);
	assert.equal(autoNative.includes(skillByName("gamma").description), false);
	assert.ok(autoDeferred.includes("<name>gamma</name>"));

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
		autoNative,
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
		pins: {
			alpha: { tier: "auto", updatedAtMs: 1 },
			gamma: { tier: "auto", updatedAtMs: 1 },
		},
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

await scenario("structural change: a newly discovered skill without a pin passes through and warns", async () => {
	const data = preseedStore();
	delete data.pins.zeta;
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data });
	const before = await runPi({ label: "new-skill-before", prompt: "hello" });
	assertSucceeded(before);
	assert.equal(before.requests.length, 1);
	assert.ok(
		extractTagBlock(requestSystem(before.requests[0]), "pi_skills_deferred")?.includes(
			"<name>gamma</name>",
		),
	);

	const zetaDir = join(AGENT, "skills", ZETA.name);
	mkdirSync(zetaDir, { recursive: true });
	writeFileSync(join(zetaDir, "SKILL.md"), skillContent(ZETA), "utf8");
	const after = await runPi({ label: "new-skill-after", prompt: "hello" });
	assertSucceeded(after);
	const system = requestSystem(after.requests[0]);
	assert.equal(extractTagBlock(system, "pi_skills_deferred"), undefined);
	const native = extractTagBlock(system, "skills");
	assert.ok(native);
	assert.ok(native.includes(skillByName("alpha").description));
	assert.ok(native.includes(ZETA.description));
	assert.match(
		after.stderr,
		/\[pi-skills-defer\] Skills catalog is not ready yet\. Run \/skills to finish setup\./,
	);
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
			data: preseedStore({ r: { tier: "auto", updatedAtMs: 1 } }),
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
			data: preseedStore({ "trigger-target": { tier: "auto", updatedAtMs: 1 } }),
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
			pins: {
				aaa: { tier: "auto", updatedAtMs: 1 },
				mmm: { tier: "auto", updatedAtMs: 1 },
				zzz: { tier: "auto", updatedAtMs: 1 },
			},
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


await scenario("availability: model-gated roles and push output for both protocols", async () => {
	const cases = [
		{ label: "completions-compat", provider: "stub", model: "stub-model-compat", role: "system" },
		{
			label: "completions-compat-false",
			provider: "stub",
			model: "stub-model-compat-false",
			role: "user",
		},
		{ label: "completions-no-compat", provider: "stub", model: "stub-model", role: "user" },
		{
			label: "responses-compat",
			provider: "stub-responses",
			model: "stub-responses-compat",
			role: "system",
		},
		{
			label: "responses-compat-false",
			provider: "stub-responses",
			model: "stub-responses-compat-false",
			role: "user",
		},
		{
			label: "responses-no-compat",
			provider: "stub-responses",
			model: "stub-responses-model",
			role: "user",
		},
		{
			label: "responses-reasoning",
			provider: "stub-responses",
			model: "stub-responses-reasoning",
			role: "developer",
		},
	];
	for (const testCase of cases) {
		prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
		const run = await runPi({
			label: `upd-role-${testCase.label}`,
			prompt: "database migration",
			provider: testCase.provider,
			model: testCase.model,
		});
		assertSucceeded(run);
		assert.equal(run.requests.length, 1, `${testCase.label} should make one request`);
		const updates = updateEntries(run.requests[0]);
		assert.equal(updates.length, 1, `${testCase.label} should push one update`);
		assert.equal(updates[0].role, testCase.role, `${testCase.label} update role`);
		assert.ok(updates[0].text.includes(skillByName("gamma").description));
		const block = extractTagBlock(updates[0].text, "system-availability-update");
		assert.ok(block, `${testCase.label} update block`);
		assert.ok(block.includes("The following skills match the current message;"));
		assert.equal(block.includes("skills_search tool"), false);
	}
});

await scenario("availability: fullLimit overflow and zero shape entries", async () => {
	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, updateFullSkillCount: 1 },
		data: preseedStore(),
	});
	const overflow = await runPi({
		label: "upd-overflow",
		prompt: "helm rollout database migration",
	});
	assertSucceeded(overflow);
	const overflowBlocks = updateBlocks(overflow.requests[0]);
	assert.equal(overflowBlocks.length, 1);
	const deltaEntry = entryNamed(overflowBlocks[0], "delta");
	assert.ok(deltaEntry.includes(skillByName("delta").description));
	const gammaEntry = entryNamed(overflowBlocks[0], "gamma");
	assert.equal(gammaEntry.includes("<description>"), false);
	assert.ok(overflowBlocks[0].includes("Some skills matching the current message are listed by name only"));

	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, updateFullSkillCount: 0 },
		data: preseedStore(),
	});
	const zero = await runPi({
		label: "upd-zero",
		prompt: "helm rollout database migration",
	});
	assertSucceeded(zero);
	const zeroBlocks = updateBlocks(zero.requests[0]);
	assert.equal(zeroBlocks.length, 1);
	assert.equal(zeroBlocks[0].includes("<description>"), false);
	assert.ok(zeroBlocks[0].includes("Some skills matching the current message are listed by name only"));
	entryNamed(zeroBlocks[0], "delta");
	entryNamed(zeroBlocks[0], "gamma");
});

await scenario("availability: /skill blocks skip pushes unless stale", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const livePrompt = `<skill name="gamma" location="${skillPath("gamma")}">
Do the thing.
</skill>

database migration`;
	const live = await runPi({ label: "upd-skill-live", prompt: livePrompt });
	assertSucceeded(live);
	assert.equal(updateEntries(live.requests[0]).length, 0);

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const stalePrompt = `<skill name="missing" location="${skillPath("missing")}">
Do the thing.
</skill>

database migration`;
	const stale = await runPi({ label: "upd-skill-stale", prompt: stalePrompt });
	assertSucceeded(stale);
	const updates = updateEntries(stale.requests[0]);
	assert.equal(updates.length, 1);
	assert.ok(updates[0].text.includes(skillByName("gamma").description));
});

await scenario("availability: no match, passthrough, forceSystemPrompt and no reader skip", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const noMatch = await runPi({ label: "upd-nomatch", prompt: "hello" });
	assertSucceeded(noMatch);
	assert.equal(updateEntries(noMatch.requests[0]).length, 0);

	const passthroughData = preseedStore();
	delete passthroughData.pins.gamma;
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: passthroughData });
	const passthrough = await runPi({ label: "upd-passthrough", prompt: "database migration" });
	assertSucceeded(passthrough);
	assert.equal(updateEntries(passthrough.requests[0]).length, 0);
	assert.equal(
		extractTagBlock(requestSystem(passthrough.requests[0]), "pi_skills_deferred"),
		undefined,
	);

	const helper = join(HELPER_DIR, "force-prompt.ts");
	prepareCase({
		plugin: true,
		useSettingsPackage: false,
		config: SEPARATE_CONFIG,
		data: preseedStore(),
	});
	const forced = await runPi({
		label: "upd-forced",
		prompt: "database migration",
		extraArgs: ["-e", helper, "-e", PLUGIN_ENTRY],
	});
	assertSucceeded(forced);
	assert.equal(updateEntries(forced.requests[0]).length, 0);
	assert.ok(requestSystem(forced.requests[0]).includes("FORCED_PROMPT_SENTINEL"));

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const noReader = await runPi({
		label: "upd-noreader",
		prompt: "database migration",
		tools: "write",
	});
	assertSucceeded(noReader);
	assert.equal(updateEntries(noReader.requests[0]).length, 0);
});

await scenario("availability: multi-turn dedupe and role stability for both protocols", async () => {
	const cases = [
		{ label: "completions-compat", provider: "stub", model: "stub-model-compat", role: "system" },
		{
			label: "responses-compat",
			provider: "stub-responses",
			model: "stub-responses-compat",
			role: "system",
		},
		{
			label: "responses-reasoning",
			provider: "stub-responses",
			model: "stub-responses-reasoning",
			role: "developer",
		},
	];
	for (const testCase of cases) {
		prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
		const session = createRpcSession({
			label: `upd-multiturn-${testCase.label}`,
			provider: testCase.provider,
			model: testCase.model,
			plan: [
				{ type: "text", text: "T1" },
				{ type: "text", text: "T2" },
			],
		});
		try {
			await session.promptAndWait("database migration", "p1");
			await session.promptAndWait("database migration", "p2");
			const requests = session.requests();
			assert.equal(requests.length, 2, `${testCase.label} should make two requests`);
			const firstUpdates = updateEntries(requests[0]);
			const secondUpdates = updateEntries(requests[1]);
			assert.equal(firstUpdates.length, 1);
			assert.equal(secondUpdates.length, 1);
			assert.equal(firstUpdates[0].role, testCase.role);
			assert.equal(secondUpdates[0].role, testCase.role);
			assert.equal(firstUpdates[0].text, secondUpdates[0].text);
			const firstNormalized = normalizeRequestMessages(requests[0]);
			const secondNormalized = normalizeRequestMessages(requests[1]);
			const firstIndex = firstNormalized.findIndex((entry) =>
				entry.text.includes("<system-availability-update>"),
			);
			const secondIndex = secondNormalized.findIndex((entry) =>
				entry.text.includes("<system-availability-update>"),
			);
			assert.equal(firstIndex, secondIndex, `${testCase.label} update index stays stable`);
			assert.ok(firstUpdates[0].text.includes(skillByName("gamma").description));
		} finally {
			await session.close();
		}
	}
});

await scenario("availability: skills_search tool results dedupe later pushes", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const session = createRpcSession({
		label: "upd-search-dedupe",
		provider: "stub",
		model: "stub-model-compat",
		plan: [
			{
				type: "tool",
				name: "skills_search",
				args: { query: "database migration" },
				id: "call_search_gamma",
			},
			{ type: "text", text: "SEARCH_DONE" },
			{ type: "text", text: "TURN2_DONE" },
		],
	});
	try {
		await session.promptAndWait("please look around", "p1");
		await session.promptAndWait("database migration", "p2");
		const requests = session.requests();
		assert.equal(requests.length, 3);
		const latestNormalized = normalizeRequestMessages(requests[2]);
		assert.ok(
			latestNormalized.some(
				(entry) => entry.kind === "toolResult" && entry.text.includes("gamma"),
			),
			"latest request should include the successful skills_search result",
		);
		assert.equal(updateBlocks(requests[2]).length, 0);
	} finally {
		await session.close();
	}
});

await scenario("availability: name-only entries dedupe and upgrade", async () => {
	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, updateFullSkillCount: 1 },
		data: preseedStore(),
	});
	const session = createRpcSession({
		label: "upd-nameonly-upgrade",
		provider: "stub",
		model: "stub-model-compat",
		plan: [
			{ type: "text", text: "T1" },
			{ type: "text", text: "T2" },
		],
	});
	try {
		await session.promptAndWait("helm rollout database migration", "p1");
		await session.promptAndWait("database migration", "p2");
		const requests = session.requests();
		assert.equal(requests.length, 2);
		const firstBlocks = updateBlocks(requests[0]);
		assert.equal(firstBlocks.length, 1);
		const firstBlock = firstBlocks[0];
		assert.ok(entryNamed(firstBlock, "delta").includes(skillByName("delta").description));
		assert.equal(entryNamed(firstBlock, "gamma").includes("<description>"), false);
		const secondBlocks = updateBlocks(requests[1]);
		assert.equal(secondBlocks.length, 2, "history keeps the old update and adds the upgraded one");
		assert.equal(secondBlocks[0], firstBlock);
		const upgraded = secondBlocks[1];
		assert.ok(entryNamed(upgraded, "gamma").includes(skillByName("gamma").description));
		assert.equal(upgraded.includes("<name>delta</name>"), false);
	} finally {
		await session.close();
	}
});

await scenario("availability: compaction drops old updates and allows resending", async () => {
	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, updateFullSkillCount: 1 },
		data: preseedStore(),
		settingsExtra: {
			compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 },
		},
	});
	const session = createRpcSession({
		label: "upd-compaction",
		provider: "stub",
		model: "stub-model-compat",
		plan: [
			{ type: "text", text: "TURN1_OK" },
			{ type: "text", text: "TURN2_OK" },
			{ type: "text", text: "COMPACTION_SUMMARY" },
			{ type: "text", text: "COMPACTION_SUMMARY" },
			{ type: "text", text: "POST_COMPACT_OK" },
		],
	});
	try {
		await session.promptAndWait("database migration", "p1");
		const firstBlocks = updateBlocks(session.requests()[0]);
		assert.equal(firstBlocks.length, 1);
		assert.ok(entryNamed(firstBlocks[0], "gamma").includes(skillByName("gamma").description));

		await session.promptAndWait("hello", "p2");
		await session.compactAndWait("compact-1");
		assert.ok(session.records.some((record) => record.type === "compaction_end"));
		await session.promptAndWait("database migration", "p3");

		const requests = session.requests();
		const last = requests[requests.length - 1];
		const lastBlocks = updateBlocks(last);
		assert.equal(lastBlocks.length, 1, "after compaction only the new update remains");
		assert.ok(entryNamed(lastBlocks[0], "gamma").includes(skillByName("gamma").description));
	} finally {
		await session.close();
	}
});

await scenario("availability: responses protocol tool loop works", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const run = await runPi({
		label: "upd-responses-tool-loop",
		prompt: "find a deferred skill",
		provider: "stub-responses",
		model: "stub-responses-compat",
		plan: [
			{
				type: "tool",
				name: "skills_search",
				args: { query: "database migration" },
				id: "call_resp_search",
			},
			{ type: "text", text: "SEARCH_DONE" },
		],
	});
	assertSucceeded(run);
	assert.equal(run.requests.length, 2);
	assert.ok(toolByName(run.requests[0], "skills_search"));
	const second = normalizeRequestMessages(run.requests[1]);
	assert.ok(second.some((entry) => entry.kind === "toolResult" && entry.text.includes("gamma")));
	assert.ok(
		second.some((entry) => entry.kind === "toolCall" && entry.name === "skills_search"),
	);
});

await scenario("availability: semantic modelDir supplement and multi-turn dedupe", async () => {
	const semanticSkills = [...SKILLS, SEMANTIC_SKILL];
	const semanticData = preseedStore({ omega: { tier: "auto", updatedAtMs: 1 } });
	const semanticConfig = { ...SEPARATE_CONFIG, modelDir: MODEL_DIR };
	const cases = [
		{ label: "completions-compat", provider: "stub", model: "stub-model-compat", role: "system" },
		{
			label: "responses-compat",
			provider: "stub-responses",
			model: "stub-responses-compat",
			role: "system",
		},
	];
	for (const testCase of cases) {
		prepareCase({
			plugin: true,
			skills: semanticSkills,
			config: semanticConfig,
			data: semanticData,
		});
		const session = createRpcSession({
			label: `upd-semantic-${testCase.label}`,
			provider: testCase.provider,
			model: testCase.model,
			plan: [
				{ type: "text", text: "T1" },
				{ type: "text", text: "T2" },
			],
		});
		try {
			await session.promptAndWait("天文学", "p1");
			await session.promptAndWait("天文学", "p2");
			const requests = session.requests();
			assert.equal(requests.length, 2, `${testCase.label} should make two requests`);
			const firstUpdates = updateEntries(requests[0]);
			const secondUpdates = updateEntries(requests[1]);
			assert.equal(firstUpdates.length, 1, `${testCase.label} first update`);
			assert.equal(secondUpdates.length, 1, `${testCase.label} deduped second update`);
			assert.equal(firstUpdates[0].role, testCase.role);
			assert.equal(secondUpdates[0].role, testCase.role);
			assert.equal(firstUpdates[0].text, secondUpdates[0].text);
			const block = extractTagBlock(firstUpdates[0].text, "system-availability-update");
			assert.ok(block, `${testCase.label} update block`);
			assert.ok(entryNamed(block, "omega").includes(SEMANTIC_SKILL.description));
		} finally {
			await session.close();
		}
	}
});

await scenario("availability: invalid modelDir warns once and lexical still pushes", async () => {
	prepareCase({
		plugin: true,
		config: { ...SEPARATE_CONFIG, modelDir: "/opt/pi-skills-defer-model-missing" },
		data: preseedStore(),
	});
	const run = await runPi({
		label: "upd-semantic-invalid-dir",
		prompt: "database migration",
		mode: "json",
	});
	assertSucceeded(run);
	assertJsonStream(run.stdout);
	const updates = updateEntries(run.requests[0]);
	assert.equal(updates.length, 1);
	assert.ok(updates[0].text.includes(skillByName("gamma").description));
	assert.ok(extractTagBlock(requestSystem(run.requests[0]), "pi_skills_deferred"));
	const warningCount = (run.stderr.match(/semantic model unavailable/g) ?? []).length;
	assert.equal(warningCount, 1, `expected one semantic warning, got stderr:\n${run.stderr}`);
	assert.equal(run.stdout.includes("semantic model unavailable"), false);
});

stub.stop();

const failures = scenarios.filter((entry) => entry.status === "fail");
const strictProbeDeviations = probes.filter(
	(entry) => entry.status === "deviation" && entry.strict,
);
const maxRequestBytes = requestBytes.reduce((max, entry) => Math.max(max, entry.bytes), 0);
const report = {
	ok: failures.length === 0 && strictProbeDeviations.length === 0,
	piVersion,
	checkedAt: new Date().toISOString(),
	packageDir: PACKAGE_DIR,
	captureDir: CAPTURE_DIR,
	scenarios,
	probes,
	requestBytes,
	maxRequestBytes,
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