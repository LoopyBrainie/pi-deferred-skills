import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "../..");
const MODEL_DIR = process.env.MODEL_DIR ?? "/opt/pi-skills-defer-model";
const SKILLS_DIR = process.env.EVAL_SKILLS_DIR ?? "/root/.agents/skills";
const FIXTURE_PATH =
	process.env.EVAL_FIXTURE ?? join(PROJECT_ROOT, "test", "fixtures", "trigger-eval.json");
const REPORT_PATH = process.env.REPORT_PATH ?? "/tmp/pi-semantic-eval.json";

const source = (name) => pathToFileURL(join(PROJECT_ROOT, "src", name)).href;
const { DEFAULT_CONFIG } = await import(source("config.ts"));
const { classify } = await import(source("catalog.ts"));
const { buildSearchIndex } = await import(source("search.ts"));
const { buildTriggerCandidates, cleanAndSplitPrompt } = await import(source("pipeline.ts"));
const { createSemanticRuntime, defaultSemanticLoader, embedText } = await import(
	source("semantic.ts")
);
const { selectTieredAvailabilityUpdate } = await import(source("update.ts"));
const { extractTriggers } = await import(source("triggers.ts"));

function parseSkillMetadata(text, fallbackName) {
	const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (!match) return { name: fallbackName, description: "" };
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
	return {
		name: readScalar("name") || fallbackName,
		description: readScalar("description"),
	};
}

function loadSkills(directory) {
	const skills = [];
	for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
		a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
	)) {
		if (!entry.isDirectory()) continue;
		const baseDir = join(directory, entry.name);
		const filePath = join(baseDir, "SKILL.md");
		if (!existsSync(filePath)) continue;
		const content = readFileSync(filePath, "utf8");
		const parsed = parseSkillMetadata(content, entry.name);
		skills.push({
			name: parsed.name,
			description: parsed.description,
			filePath,
			baseDir,
			disableModelInvocation: false,
			triggers: extractTriggers(content),
		});
	}
	return skills;
}

function rssKB() {
	const status = readFileSync("/proc/self/status", "utf8");
	const match = status.match(/VmRSS:\s+(\d+) kB/);
	return match ? Number(match[1]) : 0;
}

function forceGC() {
	if (globalThis.Bun && typeof globalThis.Bun.gc === "function") globalThis.Bun.gc(true);
	else if (typeof globalThis.gc === "function") globalThis.gc();
}

function hrMs() {
	return Number(process.hrtime.bigint()) / 1e6;
}

function percentileStats(samples) {
	const sorted = [...samples].sort((a, b) => a - b);
	const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
	const round = (value) => Number(value.toFixed(4));
	return {
		count: sorted.length,
		p50: round(pick(0.5)),
		p95: round(pick(0.95)),
		p99: round(pick(0.99)),
		max: round(sorted[sorted.length - 1]),
	};
}

function checkExpectation(actual, expect) {
	const all = new Set([...actual.full, ...actual.nameOnly]);
	const problems = [];
	if (expect.mustNotTrigger) {
		if (actual.full.length + actual.nameOnly.length > 0) {
			problems.push(`expected no trigger, got full=${JSON.stringify(actual.full)} nameOnly=${JSON.stringify(actual.nameOnly)}`);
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
			problems.push(`full expected ${JSON.stringify(expect.exactFull)} got ${JSON.stringify(actual.full)}`);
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
			problems.push(`skill set expected ${JSON.stringify(expected)} got ${JSON.stringify(actualSet)}`);
		}
	}
	return problems;
}

async function main() {
	const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
	const skills = loadSkills(SKILLS_DIR);
	if (skills.length === 0) throw new Error(`no SKILL.md found under ${SKILLS_DIR}`);

	const config = {
		...DEFAULT_CONFIG,
		newSkillDefaultPin: "auto",
		defaultSkillCount: 8,
		semanticEnabled: true,
		modelDir: MODEL_DIR,
	};
	const store = {
		version: 1,
		usage: {},
		pins: Object.fromEntries(skills.map((skill) => [skill.name, { tier: "auto", updatedAtMs: 1 }])),
	};
	const nowMs = Date.now();
	const classification = classify(skills, store, config, nowMs);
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

	const warnings = [];
	let loadedModel;
	const loader = {
		async load(directory) {
			const result = await defaultSemanticLoader.load(directory);
			if (result.ok) loadedModel = result.model;
			return result;
		},
	};
	const runtime = createSemanticRuntime({
		modelDir: MODEL_DIR,
		warnOnceByKey: (key, message) => warnings.push({ key, message }),
		loader,
	});

	const rssBaseKB = rssKB();
	const loadStarted = hrMs();
	await runtime.start(process.cwd());
	const loadMs = Number((hrMs() - loadStarted).toFixed(2));
	const indexStarted = hrMs();
	if (runtime.getState() === "ready") {
		await runtime.evaluate(["warmup"], semanticEntries, process.cwd());
	}
	const indexMs = Number((hrMs() - indexStarted).toFixed(2));
	forceGC();
	forceGC();
	const rssAfterKB = rssKB();
	const rssDeltaMB = Number(((rssAfterKB - rssBaseKB) / 1024).toFixed(2));

	let encodeLatency = null;
	if (loadedModel) {
		const q14Prompt =
			(fixture.replay ?? []).find((entry) => entry.id === "replay-14")?.prompt ??
			"我现在尝试一些模糊的关键词：\napi设计、kotlin、持续learning\n你不要使用skills_search工具\n告诉我触发增补机制补充了什么skills的详细信息";
		for (let index = 0; index < 100; index += 1) embedText(loadedModel, "api设计");
		const shortSamples = [];
		for (let iteration = 0; iteration < 300; iteration += 1) {
			for (const clause of ["api设计", "kotlin", "持续learning"]) {
				const started = hrMs();
				embedText(loadedModel, clause);
				shortSamples.push(hrMs() - started);
			}
		}
		for (let index = 0; index < 50; index += 1) embedText(loadedModel, q14Prompt);
		const q14Samples = [];
		for (let iteration = 0; iteration < 500; iteration += 1) {
			const started = hrMs();
			embedText(loadedModel, q14Prompt);
			q14Samples.push(hrMs() - started);
		}
		encodeLatency = {
			short: percentileStats(shortSamples),
			q14: percentileStats(q14Samples),
		};
	}

	async function evaluatePrompt(entry) {
		const rawQuery = entry.prompt.slice(0, config.queryMaxChars);
		const clauses = cleanAndSplitPrompt(rawQuery, config.queryMaxChars);
		let selected = { full: [], nameOnly: [] };
		if (clauses.length > 0) {
			const semanticRankings = await runtime.evaluate(clauses, semanticEntries, process.cwd());
			const candidates = buildTriggerCandidates({
				index,
				clauses,
				triggerThreshold: config.triggerThreshold,
				semanticThreshold: config.semanticThreshold,
				semanticRankings,
				entries: index.entries,
			});
			selected = selectTieredAvailabilityUpdate(
				candidates,
				new Set(),
				new Set(),
				config.updateFullSkillCount,
			);
		}
		const actual = {
			full: selected.full.map((hit) => hit.name),
			nameOnly: selected.nameOnly.map((hit) => hit.name),
		};
		const problems = checkExpectation(actual, entry.expect ?? {});
		return {
			id: entry.id,
			prompt: entry.prompt,
			full: actual.full,
			nameOnly: actual.nameOnly,
			pass: problems.length === 0,
			problems,
		};
	}

	const replay = [];
	for (const entry of fixture.replay ?? []) replay.push(await evaluatePrompt(entry));
	const ciItems = [];
	for (const entry of fixture.ci ?? []) ciItems.push(await evaluatePrompt(entry));
	const ciFailures = ciItems.filter((item) => !item.pass);
	const ciSamples = {
		passed: ciItems.length - ciFailures.length,
		total: ciItems.length,
		failures: ciFailures,
	};

	const expectedNames = new Set();
	for (const entry of [...(fixture.replay ?? []), ...(fixture.ci ?? [])]) {
		const expect = entry.expect ?? {};
		for (const key of [
			"includeAll",
			"includeAnyOf",
			"exactFull",
			"exactNameOnly",
			"exactSkillSet",
			"mustExclude",
		]) {
			const values = expect[key];
			if (Array.isArray(values)) for (const name of values) expectedNames.add(name);
		}
	}
	const checkedTargets = [...expectedNames].sort();
	const missingDeferredTargets = checkedTargets.filter((name) => !deferredSet.has(name));
	const deferredTargetsOk = missingDeferredTargets.length === 0;

	const stateReady = runtime.getState() === "ready";
	const replayPassed = replay.every((entry) => entry.pass);
	const ciPassed = ciFailures.length === 0;
	const rssOk = rssDeltaMB <= 100;
	const LOAD_MS_BUDGET_MS = 3000;
	const loadMsOk = loadMs <= LOAD_MS_BUDGET_MS;
	const shortLatencyOk =
		encodeLatency !== null &&
		encodeLatency.short.p95 <= 1 &&
		encodeLatency.short.p99 <= 2;
	const q14LatencyOk = encodeLatency !== null && encodeLatency.q14.p95 <= 5;
	const latencyOk = shortLatencyOk && q14LatencyOk;

	const report = {
		ok:
			stateReady &&
			deferredTargetsOk &&
			replayPassed &&
			ciPassed &&
			rssOk &&
			loadMsOk &&
			latencyOk,
		state: runtime.getState(),
		stateReady,
		reason: runtime.getReason() ?? null,
		modelDir: MODEL_DIR,
		skillsDir: SKILLS_DIR,
		fixturePath: FIXTURE_PATH,
		skillCount: skills.length,
		deferredCount: deferredEntries.length,
		deferredTargets: {
			checked: checkedTargets,
			missing: missingDeferredTargets,
		},
		model: loadedModel
			? {
					rows: loadedModel.rows,
					dim: loadedModel.dim,
					maxLength: loadedModel.maxLength,
				}
			: null,
		loadMs,
		loadMsBudgetMs: LOAD_MS_BUDGET_MS,
		indexMs,
		rssBaseKB,
		rssAfterKB,
		rssDeltaMB,
		encodeLatency,
		replay,
		ciSamples,
		gates: {
			stateReady,
			deferredTargetsOk,
			replayPassed,
			ciPassed,
			rssOk,
			loadMsOk,
			latencyOk,
			shortLatencyOk,
			q14LatencyOk,
		},
		warnings,
		checkedAt: new Date().toISOString(),
	};

	writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
	console.log(`PI_SKILLS_DEFER_SEMANTIC_EVAL ${JSON.stringify(report)}`);
	if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
	const message = error instanceof Error ? error.stack ?? error.message : String(error);
	console.error(message);
	process.exitCode = 1;
});