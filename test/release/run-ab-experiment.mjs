import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startStubServer } from "../behavior/stub-provider.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "../..");
const ROOT = "/tmp/pi-skills-defer-release-audit";
const AGENT = join(ROOT, "agent");
const PROJECT = join(ROOT, "project");
const AB_CAPTURE_DIR = process.env.AB_CAPTURE_DIR ?? "/artifacts/release-audit/captures";
const AB_REPORT_PATH = process.env.AB_REPORT_PATH ?? "/artifacts/release-audit/ab-experiment.json";
const PI_BIN = process.env.PI_BIN ?? "/usr/local/bin/pi";
const PACKAGE_DIR = process.env.PACKAGE_DIR ?? "/opt/pi-skills-defer";
const MODEL_DIR = process.env.MODEL_DIR ?? "/opt/pi-skills-defer-model";
const EVAL_SKILLS_DIR = process.env.EVAL_SKILLS_DIR ?? "/root/.agents/skills";
const FIXTURE_PATH =
	process.env.EVAL_FIXTURE ?? join(PROJECT_ROOT, "test", "fixtures", "trigger-eval.json");
const RUN_TIMEOUT_MS = 60_000;

const source = (name) => pathToFileURL(join(PROJECT_ROOT, "src", name)).href;
const { DEFAULT_CONFIG } = await import(source("config.ts"));
const { classify } = await import(source("catalog.ts"));
const { buildSearchIndex, searchSkillsDetailed } = await import(source("search.ts"));
const {
	buildTriggerCandidates,
	cleanAndSplitPrompt,
	collectLexicalCandidates,
	selectSemanticCandidates,
	SEMANTIC_MARGIN,
} = await import(source("pipeline.ts"));
const { createSemanticRuntime, defaultSemanticLoader } = await import(source("semantic.ts"));
const { selectTieredAvailabilityUpdate } = await import(source("update.ts"));
const { extractTriggers } = await import(source("triggers.ts"));

const ARMS = {
	control: {
		id: "control",
		label: "Control (enabled: false)",
		config: { version: 1, enabled: false },
	},
	"treatment-a": {
		id: "treatment-a",
		label: "Treatment A (lexical only)",
		config: {
			version: 1,
			enabled: true,
			renderMode: "separate",
			defaultSkillCount: 8,
			newSkillDefaultPin: "auto",
			updateFullSkillCount: 3,
			semanticEnabled: false,
			modelDir: null,
		},
	},
	"treatment-b": {
		id: "treatment-b",
		label: "Treatment B (lexical + semantic)",
		config: {
			version: 1,
			enabled: true,
			renderMode: "separate",
			defaultSkillCount: 8,
			newSkillDefaultPin: "auto",
			updateFullSkillCount: 3,
			semanticEnabled: true,
			modelDir: MODEL_DIR,
		},
	},
};

const PROTOCOLS = [
	{
		id: "completions",
		provider: "stub",
		model: "stub-model-compat",
		expectedRole: "system",
	},
	{
		id: "responses",
		provider: "stub-responses",
		model: "stub-responses-compat",
		expectedRole: "system",
	},
];

let runSequence = 0;

function sha256(input) {
	return createHash("sha256").update(input, "utf8").digest("hex");
}

function hrMs() {
	return Number(process.hrtime.bigint()) / 1e6;
}

function round(value, digits = 2) {
	return Number(value.toFixed(digits));
}

function slug(value) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 64);
}

function forceGC() {
	if (globalThis.Bun && typeof globalThis.Bun.gc === "function") globalThis.Bun.gc(true);
	else if (typeof globalThis.gc === "function") globalThis.gc();
}

function readProcStatus(pid = "self") {
	try {
		const status = readFileSync(`/proc/${pid}/status`, "utf8");
		const rss = status.match(/VmRSS:\s+(\d+)\s+kB/);
		const hwm = status.match(/VmHWM:\s+(\d+)\s+kB/);
		return {
			vmRssKB: rss ? Number(rss[1]) : 0,
			vmHwmKB: hwm ? Number(hwm[1]) : 0,
		};
	} catch {
		return { vmRssKB: 0, vmHwmKB: 0 };
	}
}

function percentileStats(samples) {
	if (samples.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
	const sorted = [...samples].sort((a, b) => a - b);
	const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
	const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
	return {
		count: sorted.length,
		p50: round(pick(0.5), 4),
		p95: round(pick(0.95), 4),
		p99: round(pick(0.99), 4),
		max: round(sorted[sorted.length - 1], 4),
		mean: round(mean, 4),
	};
}

function parseSkillMetadata(text, fallbackName) {
	const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (!match) return { name: fallbackName, description: "", disableModelInvocation: false };
	const lines = match[1].split(/\r?\n/);
	const readScalar = (key) => {
		const index = lines.findIndex((line) => line.startsWith(`${key}:`));
		if (index === -1) return "";
		const raw = lines[index].slice(key.length + 1).trim();
		if (/^[>|][+-]?$/.test(raw)) {
			const block = [];
			for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
				const line = lines[cursor];
				if (/^\s+\S/.test(line) || line.trim() === "") block.push(line);
				else break;
			}
			const nonEmpty = block.filter((line) => line.trim());
			const indent = nonEmpty.length
				? Math.min(...nonEmpty.map((line) => line.match(/^\s*/)[0].length))
				: 0;
			const stripped = block.map((line) => (line.trim() ? line.slice(indent) : ""));
			return raw.startsWith(">")
				? stripped.join(" ").replace(/\s+/g, " ").trim()
				: stripped.join("\n").trim();
		}
		if (raw.startsWith('"') && raw.endsWith('"')) {
			try {
				return JSON.parse(raw);
			} catch {
				return raw.slice(1, -1);
			}
		}
		if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
		return raw;
	};
	const disableRaw = readScalar("disable-model-invocation");
	return {
		name: readScalar("name") || fallbackName,
		description: readScalar("description"),
		disableModelInvocation: disableRaw === "true",
	};
}

function loadSkills(directory) {
	const skills = [];
	const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
		a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
	);
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const srcDir = join(directory, entry.name);
		const srcFile = join(srcDir, "SKILL.md");
		if (!existsSync(srcFile)) continue;
		const content = readFileSync(srcFile, "utf8");
		const parsed = parseSkillMetadata(content, entry.name);
		skills.push({
			dirName: entry.name,
			name: parsed.name,
			description: parsed.description,
			srcFile,
			filePath: join(AGENT, "skills", entry.name, "SKILL.md"),
			baseDir: join(AGENT, "skills", entry.name),
			disableModelInvocation: parsed.disableModelInvocation,
			triggers: extractTriggers(content),
		});
	}
	return skills;
}

function copySkillsIntoAgent(skills) {
	const destRoot = join(AGENT, "skills");
	mkdirSync(destRoot, { recursive: true });
	for (const skill of skills) {
		const dir = join(destRoot, skill.dirName);
		mkdirSync(dir, { recursive: true });
		copyFileSync(skill.srcFile, join(dir, "SKILL.md"));
	}
}

function deterministicStore(skills) {
	const usage = {};
	const pins = {};
	for (const skill of skills) {
		if (skill.disableModelInvocation) continue;
		usage[skill.name] = { useCount: 0, lastUsedAtMs: 0, firstSeenAtMs: 1 };
		pins[skill.name] = { tier: "auto", updatedAtMs: 1 };
	}
	return { version: 1, usage, pins };
}

function prepareCase({ skills, plugin = false, config, data } = {}) {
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
	copySkillsIntoAgent(skills);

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

function modelDefinition(id, name, { reasoning = false, compat } = {}) {
	return {
		id,
		name,
		reasoning,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000,
		maxTokens: 4096,
		...(compat === undefined ? {} : { compat }),
	};
}

function writeModels(runId, port) {
	const baseUrl = `http://127.0.0.1:${port}/r/${runId}/v1`;
	const config = {
		providers: {
			stub: {
				name: "Stub Provider",
				baseUrl,
				api: "openai-completions",
				apiKey: "stub-key",
				models: [
					modelDefinition("stub-model-compat", "Stub Model Compat", {
						compat: { supportsMidConvoSystemMessages: true },
					}),
				],
			},
			"stub-responses": {
				name: "Stub Responses Provider",
				baseUrl,
				api: "openai-responses",
				apiKey: "stub-key",
				models: [
					modelDefinition("stub-responses-compat", "Stub Responses Compat", {
						compat: {
							supportsMidConvoSystemMessages: true,
							// Disable random per-process UUID so baseline vs enabled:false compare byte-for-byte.
							promptCacheKeyMode: "disabled",
						},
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

function messageText(message) {
	if (typeof message?.content === "string") return message.content;
	if (Array.isArray(message?.content)) {
		return message.content
			.map((part) => (typeof part?.text === "string" ? part.text : ""))
			.join("");
	}
	return "";
}

function requestMessages(body) {
	if (Array.isArray(body.input)) return body.input;
	if (Array.isArray(body.messages)) return body.messages;
	return [];
}

function requestSystem(body) {
	if (typeof body.instructions === "string" && body.instructions.length > 0) {
		return body.instructions;
	}
	const messages = requestMessages(body);
	const systemItems = messages.filter(
		(entry) => entry?.role === "system" || entry?.role === "developer",
	);
	return systemItems.length > 0 ? messageText(systemItems[0]) : "";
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

function parseSkillNames(block) {
	if (!block) return [];
	const names = [];
	for (const match of block.matchAll(/<name>([^<]+)<\/name>/g)) {
		names.push(match[1]);
	}
	return names;
}

function parseUpdateBlock(blockText) {
	const full = [];
	const nameOnly = [];
	for (const match of blockText.matchAll(/<skill>([\s\S]*?)<\/skill>/g)) {
		const entry = match[1];
		const nameMatch = entry.match(/<name>([^<]+)<\/name>/);
		if (!nameMatch) continue;
		const name = nameMatch[1];
		if (entry.includes("<description>")) full.push(name);
		else nameOnly.push(name);
	}
	return { full, nameOnly, bytes: Buffer.byteLength(blockText, "utf8") };
}

function extractNewUpdates(prevBody, currBody) {
	const prevLen = prevBody ? requestMessages(prevBody).length : 0;
	const currMsgs = requestMessages(currBody);
	const added = currMsgs.slice(prevLen);
	const blocks = [];
	for (let offset = 0; offset < added.length; offset += 1) {
		const msg = added[offset];
		const text = messageText(msg);
		const matches =
			text.match(/<system-availability-update>[\s\S]*?<\/system-availability-update>/g) ?? [];
		for (const block of matches) {
			blocks.push({
				index: prevLen + offset,
				role: msg?.role ?? "unknown",
				...parseUpdateBlock(block),
			});
		}
	}
	if (blocks.length === 0) {
		return { full: [], nameOnly: [], role: null, bytes: 0, blockCount: 0, indices: [] };
	}
	return {
		full: blocks.flatMap((b) => b.full),
		nameOnly: blocks.flatMap((b) => b.nameOnly),
		role: blocks[0].role,
		bytes: blocks.reduce((sum, b) => sum + b.bytes, 0),
		blockCount: blocks.length,
		indices: blocks.map((b) => b.index),
	};
}

function checkExpectation(actual, expect) {
	const all = new Set([...actual.full, ...actual.nameOnly]);
	const problems = [];
	if (expect.mustNotTrigger) {
		if (actual.full.length + actual.nameOnly.length > 0) {
			problems.push(
				`expected no trigger, got full=${JSON.stringify(actual.full)} nameOnly=${JSON.stringify(actual.nameOnly)}`,
			);
		}
	}
	if (Array.isArray(expect.includeAll)) {
		for (const name of expect.includeAll) {
			if (!all.has(name)) problems.push(`missing required skill ${name}`);
		}
	}
	if (Array.isArray(expect.includeAnyOf) && expect.includeAnyOf.length > 0) {
		if (!expect.includeAnyOf.some((name) => all.has(name))) {
			problems.push(`none of ${expect.includeAnyOf.join(", ")} triggered`);
		}
	}
	if (Array.isArray(expect.mustExclude)) {
		for (const name of expect.mustExclude) {
			if (all.has(name)) problems.push(`unexpected skill ${name}`);
		}
	}
	if (Array.isArray(expect.exactFull)) {
		if (JSON.stringify(actual.full) !== JSON.stringify(expect.exactFull)) {
			problems.push(
				`full expected ${JSON.stringify(expect.exactFull)} got ${JSON.stringify(actual.full)}`,
			);
		}
	}
	if (Array.isArray(expect.exactNameOnly)) {
		if (JSON.stringify(actual.nameOnly) !== JSON.stringify(expect.exactNameOnly)) {
			problems.push(
				`nameOnly expected ${JSON.stringify(expect.exactNameOnly)} got ${JSON.stringify(actual.nameOnly)}`,
			);
		}
	}
	if (Array.isArray(expect.exactSkillSet)) {
		const expected = [...expect.exactSkillSet].sort();
		const actualSet = [...all].sort();
		if (JSON.stringify(actualSet) !== JSON.stringify(expected)) {
			problems.push(
				`skill set expected ${JSON.stringify(expected)} got ${JSON.stringify(actualSet)}`,
			);
		}
	}
	return problems;
}

function classifySampleCategory(entry) {
	const id = entry.id ?? "";
	const expect = entry.expect ?? {};
	if (id.startsWith("replay-")) {
		return expect.mustNotTrigger ? "replay-neg" : "replay-pos";
	}
	if (expect.mustNotTrigger) {
		const num = Number((id.match(/ci-n(\d+)/) ?? [])[1] ?? 0);
		return num >= 21 ? "ci-hard-neg" : "ci-chitchat-neg";
	}
	const num = Number((id.match(/ci-p(\d+)/) ?? [])[1] ?? 0);
	if (num >= 1 && num <= 5) return "ci-mixed-zh-en";
	if (num >= 21 && num <= 25) return "ci-zh-semantic";
	return "ci-exact-name";
}

function arraysEqual(a, b) {
	return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

async function tracePrompt({
	prompt,
	config,
	index,
	semanticEntries,
	semanticRuntime,
	semanticEnabled,
	sentFull,
	sentNameOnly,
	cwd = process.cwd(),
}) {
	const started = hrMs();
	const rawInput = prompt;
	const truncated = rawInput.length > config.queryMaxChars;
	const query = rawInput.slice(0, config.queryMaxChars);
	const clauses = cleanAndSplitPrompt(query, config.queryMaxChars);

	const l1Hits = [];
	const l2Hits = [];
	let lexicalMerged = new Map();
	if (clauses.length > 0) {
		const joined = clauses.join(" ");
		for (const hit of searchSkillsDetailed(index, joined, index.entries.size, config.triggerThreshold)) {
			if (hit.source === "l2") l2Hits.push({ name: hit.name, score: round(hit.score, 4) });
		}
		for (const clause of clauses) {
			for (const hit of searchSkillsDetailed(index, clause, index.entries.size, config.triggerThreshold)) {
				if (hit.source === "l1") {
					l1Hits.push({ name: hit.name, score: round(hit.score, 4), clause });
				}
			}
		}
		lexicalMerged = collectLexicalCandidates(index, clauses, config.triggerThreshold);
	}
	const lexicalNames = new Set(lexicalMerged.keys());

	let semanticRankings = [];
	let semanticState = "disabled";
	let degradeReason = semanticEnabled ? "none" : "semantic-disabled";
	if (semanticEnabled && semanticRuntime && clauses.length > 0) {
		semanticRankings = await semanticRuntime.evaluate(clauses, semanticEntries, cwd);
		semanticState = semanticRuntime.getState();
		const runtimeReason = semanticRuntime.getReason();
		degradeReason = runtimeReason ?? "none";
	} else if (semanticEnabled && semanticRuntime) {
		semanticState = semanticRuntime.getState();
		degradeReason = semanticRuntime.getReason() ?? "none";
	}

	const semanticPerClause = clauses.map((clause, idx) => {
		if (!semanticEnabled) {
			return {
				clause,
				top1: null,
				top2: null,
				margin: null,
				admitted: false,
				rejectReason: "semantic-disabled",
			};
		}
		if (semanticState !== "ready") {
			return {
				clause,
				top1: null,
				top2: null,
				margin: null,
				admitted: false,
				rejectReason: `degraded:${degradeReason}`,
			};
		}
		const ranking = semanticRankings[idx] ?? [];
		const top1 = ranking[0] ?? null;
		const top2 = ranking[1] ?? null;
		if (!top1) {
			return {
				clause,
				top1: null,
				top2: null,
				margin: null,
				admitted: false,
				rejectReason: "zero-vector",
			};
		}
		const margin = top2 ? top1.score - top2.score : null;
		let rejectReason = "admitted";
		let admitted = true;
		if (top1.score < config.semanticThreshold) {
			admitted = false;
			rejectReason = "below-threshold";
		} else if (top2 && margin < SEMANTIC_MARGIN) {
			admitted = false;
			rejectReason = "margin-too-small";
		} else if (lexicalNames.has(top1.name)) {
			admitted = false;
			rejectReason = "already-in-lexical";
		}
		return {
			clause,
			top1: { name: top1.name, score: round(top1.score, 4) },
			top2: top2 ? { name: top2.name, score: round(top2.score, 4) } : null,
			margin: margin !== null ? round(margin, 4) : null,
			admitted,
			rejectReason,
		};
	});

	const semanticAdmitted = semanticEnabled
		? selectSemanticCandidates(
				semanticRankings,
				lexicalNames,
				config.semanticThreshold,
				index.entries,
			).map((hit) => ({ name: hit.name, score: round(hit.score, 4) }))
		: [];

	const candidates = buildTriggerCandidates({
		index,
		clauses,
		triggerThreshold: config.triggerThreshold,
		semanticThreshold: config.semanticThreshold,
		semanticRankings: semanticEnabled ? semanticRankings : [],
		entries: index.entries,
	});

	const sentFullBefore = [...sentFull].sort();
	const sentNameOnlyBefore = [...sentNameOnly].sort();
	const filteredAsSentFull = candidates
		.filter((c) => sentFull.has(c.name))
		.map((c) => c.name);
	const selected = selectTieredAvailabilityUpdate(
		candidates,
		sentFull,
		sentNameOnly,
		config.updateFullSkillCount,
	);
	const fullNames = selected.full.map((hit) => hit.name);
	const nameOnlyNames = selected.nameOnly.map((hit) => hit.name);
	const selectedSet = new Set([...fullNames, ...nameOnlyNames]);
	const filteredAsSentNameOnly = candidates
		.filter((c) => !sentFull.has(c.name) && sentNameOnly.has(c.name) && !selectedSet.has(c.name))
		.map((c) => c.name);
	const upgradedFromNameOnly = fullNames.filter((name) => sentNameOnly.has(name));
	const latencyMs = round(hrMs() - started, 4);

	return {
		rawInput,
		truncated,
		clauses,
		l1Hits,
		l2Hits,
		lexicalMerged: [...lexicalMerged.values()].map((c) => ({
			name: c.name,
			source: c.source,
			score: round(c.score, 4),
		})),
		semanticPerClause,
		semanticAdmitted,
		candidates: candidates.map((c) => ({
			name: c.name,
			source: c.source,
			score: round(c.score, 4),
		})),
		dedupe: {
			sentFullBefore,
			sentNameOnlyBefore,
			filteredAsSentFull,
			filteredAsSentNameOnly,
			upgradedFromNameOnly,
		},
		injected: {
			full: fullNames,
			nameOnly: nameOnlyNames,
		},
		semanticState,
		degradeReason,
		latencyMs,
	};
}

function createStubRunner(captureDir) {
	const stub = startStubServer(captureDir);

	async function runPi({ label, prompt, provider, model, expectRequest = true }) {
		runSequence += 1;
		const runId = `ab${String(runSequence).padStart(2, "0")}-${slug(label)}`;
		writeModels(runId, stub.port);
		const run = stub.registerRun(runId, [{ type: "text", text: "STUB_OK" }]);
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
			provider,
			"--model",
			model,
			"--",
			prompt,
		];
		const started = hrMs();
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
		const durationMs = round(hrMs() - started, 2);
		assert.equal(timedOut, false, `${runId} timed out`);
		assert.equal(exitCode, 0, `${runId} exited ${exitCode}\nstderr:\n${stderr}`);
		if (expectRequest) {
			assert.ok(run.requests.length >= 1, `${runId} sent no requests`);
		} else {
			assert.equal(
				run.requests.length,
				0,
				`${runId} expected 0 LLM requests, got ${run.requests.length}`,
			);
		}
		return {
			runId,
			durationMs,
			stdout,
			stderr,
			requests: run.requests.map(({ raw, capturePath }) => ({
				raw,
				capturePath,
				json: JSON.parse(raw),
			})),
		};
	}

	function createRpcSession({ label, provider, model, plan }) {
		runSequence += 1;
		const runId = `ab${String(runSequence).padStart(2, "0")}-${slug(label)}`;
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
			return new Promise((resolveWait, rejectWait) => {
				const waiter = { predicate, resolve: resolveWait, reject: rejectWait };
				waiter.timer = setTimeout(() => {
					waiters.delete(waiter);
					rejectWait(
						new Error(
							`timed out waiting for ${labelText}; last records: ${JSON.stringify(records.slice(-3))}`,
						),
					);
				}, timeoutMs);
				waiters.add(waiter);
			});
		}

		return {
			runId,
			pid: proc.pid,
			requests() {
				return run.requests.map(({ raw, capturePath }) => ({
					raw,
					capturePath,
					json: JSON.parse(raw),
				}));
			},
			async promptAndWait(message, id) {
				const started = hrMs();
				const from = records.length;
				proc.stdin.write(`${JSON.stringify({ id, type: "prompt", message })}\n`);
				await proc.stdin.flush();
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
				return round(hrMs() - started, 2);
			},
			async close() {
				const procMemory = readProcStatus(proc.pid);
				try {
					proc.kill();
				} catch {
					// already exited
				}
				const exitCode = await proc.exited;
				const stderr = await stderrPromise;
				return { exitCode, stderr, procMemory };
			},
		};
	}

	return { stub, runPi, createRpcSession };
}

async function main() {
	rmSync(AB_CAPTURE_DIR, { recursive: true, force: true });
	mkdirSync(AB_CAPTURE_DIR, { recursive: true });
	mkdirSync(dirname(AB_REPORT_PATH), { recursive: true });

	const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
	const skills = loadSkills(EVAL_SKILLS_DIR);
	if (skills.length === 0) throw new Error(`no SKILL.md found under ${EVAL_SKILLS_DIR}`);
	const visibleSkills = skills.filter((s) => !s.disableModelInvocation);
	const store = deterministicStore(skills);
	const baseConfig = {
		...DEFAULT_CONFIG,
		newSkillDefaultPin: "auto",
		defaultSkillCount: 8,
		updateFullSkillCount: 3,
		semanticEnabled: true,
		modelDir: MODEL_DIR,
	};
	const classification = classify(skills, store, baseConfig, Date.now());
	const deferredSet = new Set(classification.deferredNames);
	const deferredEntries = skills
		.filter((skill) => deferredSet.has(skill.name))
		.map((skill) => ({
			name: skill.name,
			description: skill.description,
			location: skill.filePath,
			triggers: skill.triggers,
		}));
	const semanticEntries = deferredEntries.map(({ name, description }) => ({ name, description }));
	const index = buildSearchIndex(deferredEntries);

	const piVersion = (
		await new Response(Bun.spawn([PI_BIN, "--version"], { stdout: "pipe" }).stdout).text()
	).trim();

	console.log(
		`[release-ab] pi=${piVersion}, skills=${skills.length} (visible=${visibleSkills.length}, default=${classification.defaultNames.length}, deferred=${classification.deferredNames.length})`,
	);

	// Warm up an in-process semantic runtime for trace attribution and 57-sample corpus eval.
	const semanticWarnings = [];
	let loadedModel = null;
	const semanticRuntime = createSemanticRuntime({
		modelDir: MODEL_DIR,
		warnOnceByKey: (key, message) => semanticWarnings.push({ key, message }),
		loader: {
			async load(directory) {
				const result = await defaultSemanticLoader.load(directory);
				if (result.ok) loadedModel = result.model;
				return result;
			},
		},
	});
	forceGC();
	const rssBase = readProcStatus("self");
	const loadStarted = hrMs();
	await semanticRuntime.start(process.cwd());
	const loadMs = round(hrMs() - loadStarted, 2);
	const indexStarted = hrMs();
	if (semanticRuntime.getState() === "ready") {
		await semanticRuntime.evaluate(["warmup"], semanticEntries, process.cwd());
	}
	const indexMs = round(hrMs() - indexStarted, 2);
	forceGC();
	forceGC();
	const rssAfter = readProcStatus("self");
	const rssDeltaMB = round((rssAfter.vmRssKB - rssBase.vmRssKB) / 1024, 2);

	const { stub, runPi, createRpcSession } = createStubRunner(AB_CAPTURE_DIR);

	try {
		// ------------------------------------------------------------------
		// A. Pure Baseline vs Control (enabled: false) byte-identity check
		// ------------------------------------------------------------------
		console.log("[release-ab] Stage A: baseline vs control (enabled:false) byte-identity...");
		const byteIdentity = {};
		for (const proto of PROTOCOLS) {
			prepareCase({ skills, plugin: false });
			const baseline = await runPi({
				label: `baseline-${proto.id}`,
				prompt: "hello",
				provider: proto.provider,
				model: proto.model,
			});

			prepareCase({ skills, plugin: true, config: ARMS.control.config, data: store });
			const control = await runPi({
				label: `control-${proto.id}`,
				prompt: "hello",
				provider: proto.provider,
				model: proto.model,
			});

			const baselineRaw = baseline.requests[0].raw;
			const controlRaw = control.requests[0].raw;
			const controlSystem = requestSystem(control.requests[0].json);
			const controlSkillsBlock = extractTagBlock(controlSystem, "skills");
			const controlWireSkills = parseSkillNames(controlSkillsBlock);
			const byteIdentical = baselineRaw === controlRaw;
			byteIdentity[proto.id] = {
				baselineRunId: baseline.runId,
				controlRunId: control.runId,
				baselineBytes: Buffer.byteLength(baselineRaw, "utf8"),
				controlBytes: Buffer.byteLength(controlRaw, "utf8"),
				baselineSha256: sha256(baselineRaw),
				controlSha256: sha256(controlRaw),
				byteIdentical,
				controlStderrBytes: Buffer.byteLength(control.stderr, "utf8"),
				controlWireSkillCount: controlWireSkills.length,
				visibleSkillCount: visibleSkills.length,
				wireCountMatchesDiscovered: controlWireSkills.length === visibleSkills.length,
			};
			console.log(
				`  - ${proto.id}: identical=${byteIdentical}, wireSkills=${controlWireSkills.length}/${visibleSkills.length}, bytes=${byteIdentity[proto.id].controlBytes}`,
			);
		}

		// ------------------------------------------------------------------
		// B. Render Mode Snapshot: takeover (full ECC skills, openai-completions)
		// ------------------------------------------------------------------
		console.log("[release-ab] Stage B: takeover render-mode snapshot...");
		prepareCase({
			skills,
			plugin: true,
			config: { ...ARMS["treatment-a"].config, renderMode: "takeover" },
			data: store,
		});
		const takeoverRun = await runPi({
			label: "treatment-a-takeover-completions",
			prompt: "hello",
			provider: "stub",
			model: "stub-model-compat",
		});
		const takeoverSystem = requestSystem(takeoverRun.requests[0].json);
		const takeoverSnapshot = {
			runId: takeoverRun.runId,
			captureFile: `${takeoverRun.runId}-request-1.json`,
			requestBytes: Buffer.byteLength(takeoverRun.requests[0].raw, "utf8"),
			systemBytes: Buffer.byteLength(takeoverSystem, "utf8"),
			hasDeferredSection: takeoverSystem.includes("<pi_skills_deferred>"),
			durationMs: takeoverRun.durationMs,
		};

		// ------------------------------------------------------------------
		// C. 3-Arm 8-Turn Real pi RPC Sessions (both protocols)
		// ------------------------------------------------------------------
		console.log("[release-ab] Stage C: 3-arm 8-turn real pi RPC sessions...");
		const replayById = new Map((fixture.replay ?? []).map((entry) => [entry.id, entry]));
		const sessionTurns = [
			{ turn: 1, id: "replay-5", prompt: replayById.get("replay-5").prompt, expectedKind: "positive" },
			{ turn: 2, id: "replay-10", prompt: replayById.get("replay-10").prompt, expectedKind: "negative" },
			{ turn: 3, id: "replay-12", prompt: replayById.get("replay-12").prompt, expectedKind: "negative" },
			{ turn: 4, id: "replay-14", prompt: replayById.get("replay-14").prompt, expectedKind: "positive" },
			{ turn: 5, id: "replay-20", prompt: replayById.get("replay-20").prompt, expectedKind: "negative" },
			{ turn: 6, id: "replay-22", prompt: replayById.get("replay-22").prompt, expectedKind: "positive" },
			{ turn: 7, id: "upgrade-kotlin", prompt: "kotlin-patterns", expectedKind: "positive" },
			{ turn: 8, id: "dedupe-exa", prompt: "exa-search", expectedKind: "dedupe" },
		];

		const rpcSessions = {};
		for (const proto of PROTOCOLS) {
			rpcSessions[proto.id] = {};
			for (const armId of ["control", "treatment-a", "treatment-b"]) {
				const arm = ARMS[armId];
				prepareCase({ skills, plugin: true, config: arm.config, data: store });
				const session = createRpcSession({
					label: `${armId}-${proto.id}`,
					provider: proto.provider,
					model: proto.model,
					plan: sessionTurns.map((t) => ({ type: "text", text: `TURN_${t.turn}_OK` })),
				});

				const turnLatenciesMs = [];
				const turns = [];
				const sentFull = new Set();
				const sentNameOnly = new Set();
				const semanticEnabled = armId === "treatment-b";
				const pluginEnabled = armId !== "control";

				try {
					for (const turnSpec of sessionTurns) {
						const latencyMs = await session.promptAndWait(turnSpec.prompt, `t${turnSpec.turn}`);
						turnLatenciesMs.push(latencyMs);
						const reqs = session.requests();
						const curr = reqs[turnSpec.turn - 1];
						const prev = turnSpec.turn > 1 ? reqs[turnSpec.turn - 2] : null;
						assert.ok(curr, `${session.runId} missing request for turn ${turnSpec.turn}`);
						const wireInjected = extractNewUpdates(prev?.json ?? null, curr.json);

						let trace = null;
						let wireMatch = true;
						if (pluginEnabled) {
							trace = await tracePrompt({
								prompt: turnSpec.prompt,
								config: baseConfig,
								index,
								semanticEntries,
								semanticRuntime,
								semanticEnabled,
								sentFull,
								sentNameOnly,
							});
							wireMatch =
								arraysEqual(trace.injected.full, wireInjected.full) &&
								arraysEqual(trace.injected.nameOnly, wireInjected.nameOnly);
							for (const name of trace.injected.full) {
								sentFull.add(name);
								sentNameOnly.delete(name);
							}
							for (const name of trace.injected.nameOnly) {
								if (!sentFull.has(name)) sentNameOnly.add(name);
							}
						} else {
							wireMatch = wireInjected.full.length === 0 && wireInjected.nameOnly.length === 0;
						}

						turns.push({
							turn: turnSpec.turn,
							id: turnSpec.id,
							expectedKind: turnSpec.expectedKind,
							prompt: turnSpec.prompt,
							latencyMs,
							requestBytes: Buffer.byteLength(curr.raw, "utf8"),
							captureFile: `${session.runId}-request-${turnSpec.turn}.json`,
							wireInjected,
							wireMatch,
							trace,
						});
					}
				} finally {
					const closed = await session.close();
					const steady = turnLatenciesMs.slice(1);
					const steadyMeanMs =
						steady.length > 0
							? round(steady.reduce((s, v) => s + v, 0) / steady.length, 2)
							: turnLatenciesMs[0] ?? 0;
					const totalMs = round(turnLatenciesMs.reduce((s, v) => s + v, 0), 2);
					rpcSessions[proto.id][armId] = {
						runId: session.runId,
						arm: armId,
						protocol: proto.id,
						model: proto.model,
						turnCount: turns.length,
						turn1Ms: turnLatenciesMs[0] ?? 0,
						steadyMeanMs,
						totalMs,
						vmRssKB: closed.procMemory.vmRssKB,
						vmHwmKB: closed.procMemory.vmHwmKB,
						vmRssMB: round(closed.procMemory.vmRssKB / 1024, 2),
						vmHwmMB: round(closed.procMemory.vmHwmKB / 1024, 2),
						stderr: closed.stderr,
						allWireMatch: turns.every((t) => t.wireMatch),
						turns,
					};
					console.log(
						`  - ${proto.id}/${armId}: turn1=${turnLatenciesMs[0]}ms steady=${steadyMeanMs}ms rss=${rpcSessions[proto.id][armId].vmRssMB}MB hwm=${rpcSessions[proto.id][armId].vmHwmMB}MB wireMatch=${rpcSessions[proto.id][armId].allWireMatch}`,
					);
				}
			}
		}

		// ------------------------------------------------------------------
		// D. Degrade & Timeout Probes
		// ------------------------------------------------------------------
		console.log("[release-ab] Stage D: degrade & timeout probes...");
		prepareCase({
			skills,
			plugin: true,
			config: { ...ARMS["treatment-b"].config, modelDir: "/opt/pi-skills-defer-model-missing" },
			data: store,
		});
		const degradeSession = createRpcSession({
			label: "degrade-invalid-model-dir",
			provider: "stub",
			model: "stub-model-compat",
			plan: [
				{ type: "text", text: "DEG_1" },
				{ type: "text", text: "DEG_2" },
			],
		});
		let invalidDirProbe;
		try {
			await degradeSession.promptAndWait("exa-search", "d1");
			await degradeSession.promptAndWait("api设计", "d2");
		} finally {
			const closed = await degradeSession.close();
			const reqs = degradeSession.requests();
			const t1Wire = extractNewUpdates(null, reqs[0].json);
			const t2Wire = extractNewUpdates(reqs[0].json, reqs[1].json);
			const sysText = requestSystem(reqs[0].json);
			const warningCount = (closed.stderr.match(/semantic model unavailable/g) ?? []).length;
			invalidDirProbe = {
				id: "invalid-model-dir",
				runId: degradeSession.runId,
				warningCount,
				hasDeferredSection: sysText.includes("<pi_skills_deferred>"),
				turn1Prompt: "exa-search",
				turn1WireInjected: t1Wire,
				turn2Prompt: "api设计",
				turn2WireInjected: t2Wire,
				stderr: closed.stderr.trim(),
				pass:
					warningCount === 1 &&
					sysText.includes("<pi_skills_deferred>") &&
					t1Wire.full.includes("exa-search") &&
					t2Wire.full.length === 0,
			};
		}

		const timeoutWarnings = [];
		const timeoutRuntime = createSemanticRuntime({
			modelDir: MODEL_DIR,
			timeoutMs: 10,
			maxConsecutiveFailures: 1,
			warnOnceByKey: (key, message) => timeoutWarnings.push({ key, message }),
			loader: {
				async load() {
					await new Promise((resolveDelay) => setTimeout(resolveDelay, 80));
					return { ok: false, reason: "read-error", detail: "synthetic delay" };
				},
			},
		});
		const timeoutTrace = await tracePrompt({
			prompt: "exa-search、api设计",
			config: baseConfig,
			index,
			semanticEntries,
			semanticRuntime: timeoutRuntime,
			semanticEnabled: true,
			sentFull: new Set(),
			sentNameOnly: new Set(),
		});
		const loadTimeoutProbe = {
			id: "synthetic-load-timeout",
			semanticState: timeoutTrace.semanticState,
			degradeReason: timeoutTrace.degradeReason,
			warningCount: timeoutWarnings.length,
			warnings: timeoutWarnings,
			injected: timeoutTrace.injected,
			l1Hits: timeoutTrace.l1Hits,
			pass:
				timeoutTrace.degradeReason === "load-timeout" &&
				timeoutWarnings.length === 1 &&
				timeoutTrace.injected.full.includes("exa-search"),
		};

		console.log(
			`  - invalid-model-dir: pass=${invalidDirProbe.pass} warnings=${invalidDirProbe.warningCount}`,
		);
		console.log(
			`  - synthetic-load-timeout: pass=${loadTimeoutProbe.pass} reason=${loadTimeoutProbe.degradeReason}`,
		);

		// ------------------------------------------------------------------
		// E. Full 57-Sample Controlled A/B Corpus Evaluation
		// ------------------------------------------------------------------
		console.log("[release-ab] Stage E: 57-sample controlled A/B corpus evaluation...");
		const corpusEntries = [
			...(fixture.replay ?? []).map((entry) => ({ ...entry, split: "replay" })),
			...(fixture.ci ?? []).map((entry) => ({ ...entry, split: "ci" })),
		];

		const samplesA = [];
		const samplesB = [];
		const latenciesA = [];
		const latenciesB = [];
		const deltaRows = [];

		for (const entry of corpusEntries) {
			const category = classifySampleCategory(entry);
			const traceA = await tracePrompt({
				prompt: entry.prompt,
				config: { ...baseConfig, semanticEnabled: false },
				index,
				semanticEntries,
				semanticRuntime: null,
				semanticEnabled: false,
				sentFull: new Set(),
				sentNameOnly: new Set(),
			});
			const traceB = await tracePrompt({
				prompt: entry.prompt,
				config: baseConfig,
				index,
				semanticEntries,
				semanticRuntime,
				semanticEnabled: true,
				sentFull: new Set(),
				sentNameOnly: new Set(),
			});
			const problemsA = checkExpectation(traceA.injected, entry.expect ?? {});
			const problemsB = checkExpectation(traceB.injected, entry.expect ?? {});
			const passA = problemsA.length === 0;
			const passB = problemsB.length === 0;
			latenciesA.push(traceA.latencyMs);
			latenciesB.push(traceB.latencyMs);

			samplesA.push({
				id: entry.id,
				split: entry.split,
				category,
				expect: entry.expect ?? {},
				pass: passA,
				problems: problemsA,
				trace: traceA,
			});
			samplesB.push({
				id: entry.id,
				split: entry.split,
				category,
				expect: entry.expect ?? {},
				pass: passB,
				problems: problemsB,
				trace: traceB,
			});

			const setA = new Set([...traceA.injected.full, ...traceA.injected.nameOnly]);
			const setB = new Set([...traceB.injected.full, ...traceB.injected.nameOnly]);
			const addedByB = [...setB].filter((name) => !setA.has(name)).sort();
			const removedByB = [...setA].filter((name) => !setB.has(name)).sort();

			let deltaTag = passA && passB ? "UNCHANGED_PASS" : "UNCHANGED_FAIL";
			if (!passA && passB) deltaTag = "NET_GAIN";
			else if (passA && !passB) {
				deltaTag = entry.expect?.mustNotTrigger ? "NEW_FALSE_POSITIVE" : "REGRESSION";
			} else if (passA && passB && addedByB.length > 0) {
				deltaTag = entry.expect?.mustNotTrigger ? "NEW_FALSE_POSITIVE" : "EXTRA_RECALL";
			}

			deltaRows.push({
				id: entry.id,
				split: entry.split,
				category,
				prompt: entry.prompt,
				expect: entry.expect ?? {},
				passA,
				passB,
				deltaTag,
				aInjected: traceA.injected,
				bInjected: traceB.injected,
				addedByB,
				removedByB,
				semanticAdmitted: traceB.semanticAdmitted,
				semanticPerClause: traceB.semanticPerClause,
				l1Hits: traceB.l1Hits,
				l2Hits: traceB.l2Hits,
				clauses: traceB.clauses,
				degradeReason: traceB.degradeReason,
			});
		}

		const summarizeArm = (items) => {
			const replay = items.filter((s) => s.split === "replay");
			const ci = items.filter((s) => s.split === "ci");
			const positives = items.filter((s) => !s.expect.mustNotTrigger);
			const negatives = items.filter((s) => s.expect.mustNotTrigger);
			const falsePositives = negatives.filter((s) => s.trace.injected.full.length + s.trace.injected.nameOnly.length > 0);
			const byCategory = {};
			for (const item of items) {
				if (!byCategory[item.category]) {
					byCategory[item.category] = { passed: 0, total: 0 };
				}
				byCategory[item.category].total += 1;
				if (item.pass) byCategory[item.category].passed += 1;
			}
			return {
				totalPassed: items.filter((s) => s.pass).length,
				totalCount: items.length,
				replayPassed: replay.filter((s) => s.pass).length,
				replayCount: replay.length,
				ciPassed: ci.filter((s) => s.pass).length,
				ciCount: ci.length,
				positivePassed: positives.filter((s) => s.pass).length,
				positiveCount: positives.length,
				negativePassed: negatives.filter((s) => s.pass).length,
				negativeCount: negatives.length,
				falsePositiveCount: falsePositives.length,
				byCategory,
			};
		};

		const summaryA = summarizeArm(samplesA);
		const summaryB = summarizeArm(samplesB);
		const bMinusA = {
			netGainCount: deltaRows.filter((r) => r.deltaTag === "NET_GAIN").length,
			extraRecallCount: deltaRows.filter((r) => r.deltaTag === "EXTRA_RECALL").length,
			newFalsePositiveCount: deltaRows.filter((r) => r.deltaTag === "NEW_FALSE_POSITIVE").length,
			regressionCount: deltaRows.filter((r) => r.deltaTag === "REGRESSION").length,
			unchangedPassCount: deltaRows.filter((r) => r.deltaTag === "UNCHANGED_PASS").length,
			unchangedFailCount: deltaRows.filter((r) => r.deltaTag === "UNCHANGED_FAIL").length,
			diffSamples: deltaRows.filter(
				(r) =>
					r.deltaTag !== "UNCHANGED_PASS" && r.deltaTag !== "UNCHANGED_FAIL",
			),
		};

		// ------------------------------------------------------------------
		// F. Management Commands Release Probes (Full ECC Scale)
		// ------------------------------------------------------------------
		console.log("[release-ab] Stage F: management command probes (/skills setting & /skills reset)...");
		const mgmtConfigPath = join(AGENT, "pi-skills-defer", "config.json");
		const mgmtDataPath = join(AGENT, "pi-skills-defer", "data.json");

		// F1: enabled:false escape hatch, unknown-key preservation, cross-field clamp & wire activation
		prepareCase({
			skills,
			plugin: true,
			config: {
				version: 1,
				enabled: false,
				newSkillDefaultPin: "auto",
				semanticEnabled: false,
				customNote: "keep-me",
			},
			data: store,
		});
		const f1List = await runPi({
			label: "mgmt-setting-list-disabled",
			prompt: "/skills setting",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f1SettingLines = f1List.stderr
			.split(/\r?\n/)
			.filter((line) => /^[a-zA-Z]+ = /.test(line));
		const f1ListOk =
			f1List.stdout === "" &&
			f1List.stderr.includes("Unknown config.json keys are ignored: customNote.") &&
			f1SettingLines.length === 14 &&
			f1SettingLines.includes("enabled = false") &&
			f1SettingLines.includes("newSkillDefaultPin = auto") &&
			f1SettingLines.includes("defaultSkillCount = 8") &&
			f1SettingLines.includes("maxSearchResults = 3") &&
			f1SettingLines.includes("maxSearchResultsHardLimit = 8") &&
			f1SettingLines.includes("semanticEnabled = false") &&
			f1SettingLines.includes("modelDir = (default)");

		const f1BlockedReset = await runPi({
			label: "mgmt-reset-blocked-disabled",
			prompt: "/skills reset deferred",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f1DataAfterBlockedReset = JSON.parse(readFileSync(mgmtDataPath, "utf8"));
		const f1BlockedResetOk =
			f1BlockedReset.stdout === "" &&
			f1BlockedReset.stderr.trim() === "pi-skills-defer is disabled in its configuration." &&
			visibleSkills.every((skill) => f1DataAfterBlockedReset.pins?.[skill.name]?.tier === "auto");

		const f1Enable = await runPi({
			label: "mgmt-setting-enable",
			prompt: "/skills setting enabled true",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f1Count = await runPi({
			label: "mgmt-setting-default-count",
			prompt: "/skills setting defaultSkillCount 4",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f1Clamp = await runPi({
			label: "mgmt-setting-hard-limit-clamp",
			prompt: "/skills setting maxSearchResultsHardLimit 2",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f1ConfigAfter = JSON.parse(readFileSync(mgmtConfigPath, "utf8"));
		const f1WritesOk =
			f1Enable.stdout === "" &&
			f1Enable.stderr.includes("enabled set to true. Run /reload to apply the changes.") &&
			f1Count.stdout === "" &&
			f1Count.stderr.includes("defaultSkillCount set to 4. Run /reload to apply the changes.") &&
			f1Clamp.stdout === "" &&
			f1Clamp.stderr.includes(
				"maxSearchResultsHardLimit set to 2; maxSearchResults clamped to 2. Run /reload to apply the changes.",
			) &&
			f1ConfigAfter.enabled === true &&
			f1ConfigAfter.defaultSkillCount === 4 &&
			f1ConfigAfter.maxSearchResultsHardLimit === 2 &&
			f1ConfigAfter.maxSearchResults === 2 &&
			f1ConfigAfter.customNote === "keep-me";

		const f1WireRun = await runPi({
			label: "mgmt-setting-post-reload-wire",
			prompt: "hello",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: true,
		});
		const f1WireSystem = requestSystem(f1WireRun.requests[0].json);
		const f1WireDefault = parseSkillNames(extractTagBlock(f1WireSystem, "skills")).length;
		const f1WireDeferred = parseSkillNames(
			extractTagBlock(f1WireSystem, "pi_skills_deferred"),
		).length;
		const f1WireOk = f1WireDefault === 4 && f1WireDeferred === visibleSkills.length - 4;
		const f1StdoutEmpty =
			f1List.stdout === "" &&
			f1BlockedReset.stdout === "" &&
			f1Enable.stdout === "" &&
			f1Count.stdout === "" &&
			f1Clamp.stdout === "";
		const settingDisabledEscapeAndWire = {
			id: "setting-disabled-escape-and-wire",
			listLines: f1SettingLines.length,
			unknownKeyPreserved: f1ConfigAfter.customNote === "keep-me",
			blockedResetClean: f1BlockedResetOk,
			clampedMaxSearchResults: f1ConfigAfter.maxSearchResults,
			wireDefaultCount: f1WireDefault,
			wireDeferredCount: f1WireDeferred,
			expectedDeferredCount: visibleSkills.length - 4,
			cliStdoutEmpty: f1StdoutEmpty,
			pass: f1ListOk && f1BlockedResetOk && f1WritesOk && f1WireOk,
		};

		// F2: corrupt config.json fail-fast without overwriting disk file
		prepareCase({
			skills,
			plugin: true,
			config: ARMS["treatment-a"].config,
			data: store,
		});
		writeFileSync(mgmtConfigPath, "{ not json", "utf8");
		const f2Run = await runPi({
			label: "mgmt-setting-corrupt-fail-fast",
			prompt: "/skills setting",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f2DiskRaw = readFileSync(mgmtConfigPath, "utf8");
		const settingCorruptConfigFailFast = {
			id: "setting-corrupt-config-fail-fast",
			cliStdoutEmpty: f2Run.stdout === "",
			hasJsonError: /config\.json is not valid JSON:/.test(f2Run.stderr),
			hasRepairGuidance: f2Run.stderr.includes(
				"Fix or remove config.json, run /reload, and retry /skills.",
			),
			suppressedDefaults: !f2Run.stderr.includes("enabled ="),
			fileUnchanged: f2DiskRaw === "{ not json",
			pass:
				f2Run.stdout === "" &&
				/config\.json is not valid JSON:/.test(f2Run.stderr) &&
				f2Run.stderr.includes("Fix or remove config.json, run /reload, and retry /skills.") &&
				!f2Run.stderr.includes("enabled =") &&
				f2DiskRaw === "{ not json",
		};

		// F3: full ECC batch reset preserving historical pin & usage + overflow warning + wire verification
		const historicalKey = "__historical_removed_skill__";
		const usageTarget = visibleSkills.some((s) => s.name === "exa-search")
			? "exa-search"
			: visibleSkills[0].name;
		const resetStore = deterministicStore(skills);
		resetStore.pins[historicalKey] = { tier: "default", updatedAtMs: 42 };
		resetStore.usage[usageTarget] = { useCount: 7, lastUsedAtMs: 1000, firstSeenAtMs: 1 };
		prepareCase({
			skills,
			plugin: true,
			config: ARMS["treatment-a"].config,
			data: resetStore,
		});

		const f3DeferRun = await runPi({
			label: "mgmt-reset-all-deferred",
			prompt: "/skills reset deferred",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f3DataDeferred = JSON.parse(readFileSync(mgmtDataPath, "utf8"));
		const f3DeferredOk =
			f3DeferRun.stdout === "" &&
			f3DeferRun.stderr.trim() === `All ${visibleSkills.length} visible skills pinned to deferred.` &&
			visibleSkills.every((skill) => f3DataDeferred.pins?.[skill.name]?.tier === "deferred") &&
			f3DataDeferred.pins?.[historicalKey]?.tier === "default" &&
			f3DataDeferred.pins?.[historicalKey]?.updatedAtMs === 42 &&
			f3DataDeferred.usage?.[usageTarget]?.useCount === 7;

		const f3WireDeferredRun = await runPi({
			label: "mgmt-reset-deferred-wire",
			prompt: "hello",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: true,
		});
		const f3WireDeferredSys = requestSystem(f3WireDeferredRun.requests[0].json);
		const f3WireDeferredSkillsBlock = extractTagBlock(f3WireDeferredSys, "skills");
		const f3WireDeferredCount = parseSkillNames(
			extractTagBlock(f3WireDeferredSys, "pi_skills_deferred"),
		).length;
		const allDeferredSystemBytes = Buffer.byteLength(f3WireDeferredSys, "utf8");
		const f3WireDeferredOk =
			f3WireDeferredSkillsBlock === undefined && f3WireDeferredCount === visibleSkills.length;

		const f3DefaultRun = await runPi({
			label: "mgmt-reset-all-default",
			prompt: "/skills reset default",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: false,
		});
		const f3DataDefault = JSON.parse(readFileSync(mgmtDataPath, "utf8"));
		const expectedOverflow = `With ${visibleSkills.length} default-pinned skills, defaultSkillCount (8) leaves no slots for auto skills; all explicit default pins are kept.`;
		const f3DefaultOk =
			f3DefaultRun.stdout === "" &&
			f3DefaultRun.stderr.includes(expectedOverflow) &&
			f3DefaultRun.stderr.includes(`All ${visibleSkills.length} visible skills pinned to default.`) &&
			visibleSkills.every((skill) => f3DataDefault.pins?.[skill.name]?.tier === "default") &&
			f3DataDefault.pins?.[historicalKey]?.tier === "default" &&
			f3DataDefault.pins?.[historicalKey]?.updatedAtMs === 42 &&
			f3DataDefault.usage?.[usageTarget]?.useCount === 7;

		const f3WireDefaultRun = await runPi({
			label: "mgmt-reset-default-wire",
			prompt: "hello",
			provider: "stub",
			model: "stub-model-compat",
			expectRequest: true,
		});
		const f3WireDefaultSys = requestSystem(f3WireDefaultRun.requests[0].json);
		const f3WireDefaultCount = parseSkillNames(extractTagBlock(f3WireDefaultSys, "skills")).length;
		const f3WireDefaultDeferredBlock = extractTagBlock(f3WireDefaultSys, "pi_skills_deferred");
		const f3WireDefaultOk =
			f3WireDefaultCount === visibleSkills.length && f3WireDefaultDeferredBlock === undefined;

		const resetFullEccBatchAndWire = {
			id: "reset-full-ecc-batch-and-wire",
			visibleCount: visibleSkills.length,
			usageTarget,
			resetDeferredMs: f3DeferRun.durationMs,
			resetDefaultMs: f3DefaultRun.durationMs,
			allDeferredSystemBytes,
			wireDeferredCount: f3WireDeferredCount,
			wireDefaultCount: f3WireDefaultCount,
			historicalPinPreserved:
				f3DataDeferred.pins?.[historicalKey]?.tier === "default" &&
				f3DataDeferred.pins?.[historicalKey]?.updatedAtMs === 42 &&
				f3DataDefault.pins?.[historicalKey]?.tier === "default" &&
				f3DataDefault.pins?.[historicalKey]?.updatedAtMs === 42,
			usagePreserved:
				f3DataDeferred.usage?.[usageTarget]?.useCount === 7 &&
				f3DataDefault.usage?.[usageTarget]?.useCount === 7,
			overflowWarningEmitted: f3DefaultRun.stderr.includes(expectedOverflow),
			cliStdoutEmpty: f3DeferRun.stdout === "" && f3DefaultRun.stdout === "",
			pass: f3DeferredOk && f3WireDeferredOk && f3DefaultOk && f3WireDefaultOk,
		};

		const managementProbes = {
			settingDisabledEscapeAndWire,
			settingCorruptConfigFailFast,
			resetFullEccBatchAndWire,
		};
		const managementPassed =
			settingDisabledEscapeAndWire.pass &&
			settingCorruptConfigFailFast.pass &&
			resetFullEccBatchAndWire.pass;

		console.log(
			`  - setting-disabled-escape-and-wire: pass=${settingDisabledEscapeAndWire.pass} (wire=${f1WireDefault}/${f1WireDeferred})`,
		);
		console.log(
			`  - setting-corrupt-config-fail-fast: pass=${settingCorruptConfigFailFast.pass}`,
		);
		console.log(
			`  - reset-full-ecc-batch-and-wire: pass=${resetFullEccBatchAndWire.pass} (defer=${f3DeferRun.durationMs}ms, default=${f3DefaultRun.durationMs}ms, allDeferredSys=${allDeferredSystemBytes}B)`,
		);

		const allByteIdentical = Object.values(byteIdentity).every((b) => b.byteIdentical);
		const allWireCountsMatch = Object.values(byteIdentity).every(
			(b) => b.wireCountMatchesDiscovered,
		);
		const allWireMatch = Object.values(rpcSessions).every((byArm) =>
			Object.values(byArm).every((s) => s.allWireMatch),
		);
		const treatmentBPassed = summaryB.totalPassed === summaryB.totalCount;
		const degradePassed = invalidDirProbe.pass && loadTimeoutProbe.pass;

		const report = {
			ok:
				allByteIdentical &&
				allWireCountsMatch &&
				allWireMatch &&
				treatmentBPassed &&
				degradePassed &&
				managementPassed,
			checkedAt: new Date().toISOString(),
			piVersion,
			packageDir: PACKAGE_DIR,
			skillsDir: EVAL_SKILLS_DIR,
			modelDir: MODEL_DIR,
			fixturePath: FIXTURE_PATH,
			captureDir: AB_CAPTURE_DIR,
			catalog: {
				totalSkills: skills.length,
				visibleSkills: visibleSkills.length,
				defaultCount: classification.defaultNames.length,
				deferredCount: classification.deferredNames.length,
				defaultNames: classification.defaultNames,
			},
			model: loadedModel
				? {
						rows: loadedModel.rows,
						dim: loadedModel.dim,
						maxLength: loadedModel.maxLength,
					}
				: null,
			inProcessMetrics: {
				treatmentA: {
					loadMs: 0,
					indexMs: 0,
					rssDeltaMB: 0,
					queryLatencyMs: percentileStats(latenciesA),
				},
				treatmentB: {
					state: semanticRuntime.getState(),
					loadMs,
					indexMs,
					rssBaseKB: rssBase.vmRssKB,
					rssAfterKB: rssAfter.vmRssKB,
					rssDeltaMB,
					queryLatencyMs: percentileStats(latenciesB),
					warnings: semanticWarnings,
				},
			},
			byteIdentity,
			takeoverSnapshot,
			rpcSessions,
			degradeProbes: {
				invalidModelDir: invalidDirProbe,
				syntheticLoadTimeout: loadTimeoutProbe,
			},
			managementProbes,
			corpus: {
				summaryA,
				summaryB,
				bMinusA,
				deltaRows,
			},
			checks: {
				allByteIdentical,
				allWireCountsMatch,
				allWireMatch,
				treatmentBPassed,
				degradePassed,
				managementPassed,
			},
		};

		writeFileSync(AB_REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
		console.log(
			`[release-ab] done: ok=${report.ok} | A=${summaryA.totalPassed}/${summaryA.totalCount} | B=${summaryB.totalPassed}/${summaryB.totalCount} | netGain=${bMinusA.netGainCount} extraRecall=${bMinusA.extraRecallCount} newFP=${bMinusA.newFalsePositiveCount} | report=${AB_REPORT_PATH}`,
		);
		if (!report.ok) process.exitCode = 1;
	} finally {
		stub.stop();
	}
}

main().catch((error) => {
	const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
	console.error(message);
	process.exitCode = 1;
});
