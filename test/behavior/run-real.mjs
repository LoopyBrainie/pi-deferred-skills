import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingProxy } from "./real-proxy.mjs";

const ROOT = "/tmp/pi-skills-defer-real";
const AGENT = join(ROOT, "agent");
const PROJECT = join(ROOT, "project");
const PACKAGE_DIR = process.env.PACKAGE_DIR ?? "/opt/pi-skills-defer";
const PI_BIN = process.env.PI_BIN ?? "/usr/local/bin/pi";
const CAPTURE_DIR = process.env.CAPTURE_DIR ?? "/tmp/pi-skills-defer-real-captures";
const REPORT_PATH = process.env.REPORT_PATH ?? "/tmp/pi-skills-defer-real-report.json";
const SECRET_PATH = process.env.OPENROUTER_SECRET_PATH ?? "/run/secrets/OPENROUTER_API_KEY";
// pi's openai-responses provider appends /responses, so the upstream endpoint is
// https://openrouter.ai/api/v1/responses.
const REAL_BASE_URL = process.env.REAL_BASE_URL ?? "https://openrouter.ai/api/v1";
const REAL_MODEL = process.env.REAL_MODEL ?? "openrouter/free";
const REFERENCE_NOW = Date.now();
const DAY_MS = 86_400_000;
const RUN_TIMEOUT_MS = 180_000;

const MODEL_CONFIG = {
	id: REAL_MODEL,
	name: REAL_MODEL,
	reasoning: false,
	input: ["text", "image"],
	contextWindow: 200_000,
	maxTokens: 16_384,
	// pi derives prompt_cache_key from a random per-process session id; disable
	// it so independent CLI runs compare raw request bytes deterministically.
	compat: {
		promptCacheKeyMode: "disabled",
	},
};

const SKILLS = [
	{
		name: "alpha",
		description: "Alpha PDF toolkit for extracting text and tables from PDF documents.",
		body: "Use alpha to extract tables from PDF files.",
	},
	{
		name: "beta",
		description: "Beta spreadsheet toolkit for converting workbooks to CSV files.",
		body: "Use beta to convert spreadsheets to CSV.",
	},
	{
		name: "gamma",
		description: "Gamma database toolkit for running schema migrations safely.",
		aliases: ["blue-green cutover"],
		body: "Use gamma to run database migrations.",
	},
	{
		name: "delta",
		description: "Delta Kubernetes toolkit for rolling out Helm charts.",
		body: "Use delta to roll out Helm charts.",
	},
	{
		name: "epsilon",
		description: "Epsilon image toolkit for resizing screenshots.",
		body: "Use epsilon to resize images.",
	},
];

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

function skillContent(skill) {
	const lines = ["---", `name: ${skill.name}`, `description: ${skill.description}`];
	if (skill.aliases?.length) {
		lines.push("aliases:");
		for (const alias of skill.aliases) lines.push(`  - ${alias}`);
	}
	lines.push("---", "", `# ${skill.name}`, "", skill.body, "");
	return lines.join("\n");
}

function preseedStore() {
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
		},
		pins: Object.fromEntries(
			SKILLS.map((skill) => [skill.name, { tier: "auto", updatedAtMs: 1 }]),
		),
	};
}

function prepareCase({ plugin, skills = SKILLS, config, data }) {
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
			JSON.stringify({ packages: [PACKAGE_DIR] }, null, 2),
			"utf8",
		);
	} else {
		writeFileSync(join(AGENT, "settings.json"), "{}\n", "utf8");
	}
}

function writeModels(runId, port) {
	const config = {
		providers: {
			real: {
				name: "Real Provider",
				baseUrl: `http://127.0.0.1:${port}/r/${runId}/v1`,
				api: "openai-responses",
				apiKey: "proxy-placeholder",
				models: [MODEL_CONFIG],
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

const proxy = startRecordingProxy({
	upstreamBaseUrl: REAL_BASE_URL,
	secretPath: SECRET_PATH,
	captureDir: CAPTURE_DIR,
});

async function runPi({ label, prompt, timeoutMs = RUN_TIMEOUT_MS }) {
	runSequence += 1;
	const runId = `real-${String(runSequence).padStart(2, "0")}-${slug(label)}`;
	writeModels(runId, proxy.port);
	const run = proxy.registerRun(runId);

	const args = [
		"--print",
		"--no-session",
		"--no-context-files",
		"--no-prompt-templates",
		"--no-themes",
		"--no-mcp",
		"--agent-dir",
		AGENT,
		"--provider",
		"real",
		"--model",
		REAL_MODEL,
		"--thinking",
		"off",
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
	}, timeoutMs);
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
		requests: run.requests.map(({ raw, capturePath, status }) => ({
			raw,
			capturePath,
			status,
			json: JSON.parse(raw),
		})),
	};
}

function assertProviderOk(run) {
	assert.equal(run.timedOut, false, `${run.label} timed out`);
	const statuses = run.requests.map((request) => request.status).filter(Boolean);
	const bad = statuses.find((status) => status < 200 || status >= 300);
	if (bad !== undefined) {
		if (bad === 401 || bad === 403) {
			throw new Error(`real provider auth failed: HTTP ${bad} (exit ${run.exitCode})`);
		}
		throw new Error(`real provider failed: HTTP ${bad} (exit ${run.exitCode})`);
	}
	assert.equal(
		run.exitCode,
		0,
		`${run.label} exited ${run.exitCode} (provider status ${statuses.join(",") || "none"})`,
	);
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
	const message = Array.isArray(body.messages)
		? body.messages.find((entry) => entry.role === "system")
		: undefined;
	assert.ok(message, "request has no system message");
	return messageText(message);
}

function requestToolOutputs(request) {
	const body = request.json;
	const outputs = [];
	const collect = (entry) => {
		if (!entry || typeof entry !== "object") return;
		if (entry.type === "function_call_output" || entry.type === "custom_tool_call_output") {
			outputs.push(messageText({ content: entry.output }));
		} else if (entry.role === "tool") {
			outputs.push(messageText(entry));
		}
	};
	if (Array.isArray(body.input)) body.input.forEach(collect);
	if (Array.isArray(body.messages)) body.messages.forEach(collect);
	return outputs;
}

function requestToolCallNames(request) {
	const body = request.json;
	const names = [];
	const collect = (entry) => {
		if (!entry || typeof entry !== "object") return;
		if (entry.type === "function_call" || entry.type === "custom_tool_call") {
			if (typeof entry.name === "string") names.push(entry.name);
		} else if (Array.isArray(entry.tool_calls)) {
			for (const call of entry.tool_calls) {
				if (typeof call?.function?.name === "string") names.push(call.function.name);
			}
		}
	};
	if (Array.isArray(body.input)) body.input.forEach(collect);
	if (Array.isArray(body.messages)) body.messages.forEach(collect);
	return names;
}

function collectStrings(value, out = []) {
	if (typeof value === "string") {
		out.push(value);
	} else if (Array.isArray(value)) {
		for (const entry of value) collectStrings(entry, out);
	} else if (value && typeof value === "object") {
		for (const entry of Object.values(value)) collectStrings(entry, out);
	}
	return out;
}

function extractUpdateBlockFromRequest(request) {
	const text = collectStrings(request.json).join("\n");
	return extractTagBlock(text, "system-availability-update");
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

const scenarios = [];
const probes = [];
const observations = [];

async function scenario(name, fn) {
	try {
		await fn();
		scenarios.push({ name, status: "pass" });
		console.log(`PASS  ${name}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		scenarios.push({ name, status: "fail", error: message });
		console.log(`FAIL  ${name}\n      ${message}`);
	}
}

async function probe(name, fn) {
	try {
		const detail = await fn();
		probes.push({ name, status: "pass", detail: detail ?? undefined });
		console.log(`PROBE PASS  ${name}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		probes.push({ name, status: "deviation", detail: message });
		console.log(`PROBE DEVIATION  ${name}\n      ${message}`);
	}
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

await scenario("real: separate default block matches baseline subset byte-for-byte", async () => {
	prepareCase({ plugin: false, skills: SKILLS.filter((skill) => DEFAULT_NAMES.includes(skill.name)) });
	const baseline = await runPi({ label: "real-baseline-subset", prompt: "Reply with exactly: OK" });
	assertProviderOk(baseline);
	assert.equal(baseline.requests.length, 1);
	const baselineBlock = extractTagBlock(requestSystem(baseline.requests[0]), "skills");
	assert.ok(baselineBlock, "baseline has no native skills block");

	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const plugin = await runPi({ label: "real-plugin-separate", prompt: "Reply with exactly: OK" });
	assertProviderOk(plugin);
	assert.equal(plugin.requests.length, 1);
	const pluginSystem = requestSystem(plugin.requests[0]);
	const pluginBlock = extractTagBlock(pluginSystem, "skills");
	assert.ok(pluginBlock, "plugin has no native skills block");
	assert.equal(pluginBlock, baselineBlock);
	const deferred = extractTagBlock(pluginSystem, "pi_skills_deferred");
	assert.ok(deferred, "deferred section missing");
	for (const name of DEFERRED_NAMES) {
		const skill = SKILLS.find((candidate) => candidate.name === name);
		assert.ok(deferred.includes(`<name>${name}</name>`));
		assert.equal(deferred.includes(skill.description), false);
		assert.equal(pluginSystem.includes(skill.description), false);
	}
});

await scenario("real: disabled config is byte-identical to baseline", async () => {
	prepareCase({ plugin: false });
	const baseline = await runPi({ label: "real-disabled-baseline", prompt: "Reply with exactly: OK" });
	assertProviderOk(baseline);

	prepareCase({
		plugin: true,
		config: { version: 1, enabled: false },
		data: preseedStore(),
	});
	const plugin = await runPi({ label: "real-disabled-plugin", prompt: "Reply with exactly: OK" });
	assertProviderOk(plugin);
	assert.equal(plugin.requests[0].raw, baseline.requests[0].raw);
});

await scenario("real: separate CLI runs send byte-identical requests", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const runA = await runPi({ label: "real-stability-a", prompt: "Reply with exactly: OK" });
	assertProviderOk(runA);
	const runB = await runPi({ label: "real-stability-b", prompt: "Reply with exactly: OK" });
	assertProviderOk(runB);
	assert.ok(
		Buffer.from(runA.requests[0].raw, "utf8").equals(
			Buffer.from(runB.requests[0].raw, "utf8"),
		),
		"two independent real-provider runs must send identical request bytes",
	);
});

await probe("real: live model can search and read a deferred skill through the plugin", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const run = await runPi({
		label: "real-tool-loop",
		prompt:
			"You must use tools. First call skills_search with query \"blue-green cutover\". Then read the SKILL.md path it returns. Then reply exactly DONE.",
	});
	assertProviderOk(run);
	assert.ok(run.requests.length >= 2, `expected a tool-result request, got ${run.requests.length}`);
	const toolText = run.requests
		.slice(1)
		.flatMap(requestToolOutputs)
		.join("\n");
	assert.ok(toolText.includes("gamma"), "tool results never mentioned gamma");
	assert.ok(toolText.includes("Use gamma to run database migrations"), "gamma file was not read");
	const data = JSON.parse(readFileSync(join(AGENT, "pi-skills-defer", "data.json"), "utf8"));
	assert.ok(data.usage.gamma.useCount >= 1, "gamma usage was not recorded");
});


await probe("real: goal 8 availability observation", async () => {
	prepareCase({ plugin: true, config: SEPARATE_CONFIG, data: preseedStore() });
	const prompt =
		"We are planning a blue-green cutover for our database. Use the matching skill directly if one is available; reply DONE when finished.";
	const run = await runPi({ label: "real-goal8-observation", prompt });
	assertProviderOk(run);
	const updateBlock = run.requests
		.map(extractUpdateBlockFromRequest)
		.find((block) => block !== undefined);
	const outputs = run.requests.flatMap(requestToolOutputs);
	const calledSkillsSearch =
		run.requests.some((request) => requestToolCallNames(request).includes("skills_search")) ||
		outputs.some((text) => text.includes("Matching deferred skills"));
	const readSkills = SKILLS.filter((skill) =>
		outputs.some((text) => text.includes(skill.body)),
	).map((skill) => skill.name);
	const observation = {
		label: run.label,
		prompt,
		updateChars: updateBlock?.length ?? 0,
		calledSkillsSearch,
		directRead: readSkills.length > 0,
		readSkills,
	};
	observations.push(observation);
	return observation;
});

proxy.stop();

const failures = scenarios.filter((entry) => entry.status === "fail");
const report = {
	ok: failures.length === 0,
	piVersion,
	model: REAL_MODEL,
	baseUrl: REAL_BASE_URL,
	checkedAt: new Date().toISOString(),
	captureDir: CAPTURE_DIR,
	scenarios,
	probes,
	observations,
};
writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
console.log(
	`\n${scenarios.length - failures.length}/${scenarios.length} real scenarios passed; report: ${REPORT_PATH}`,
);
if (failures.length > 0) process.exitCode = 1;