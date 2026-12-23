import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (!token.startsWith("--")) continue;
		const key = token.slice(2);
		const value = argv[i + 1];
		if (value !== undefined && !value.startsWith("--")) {
			args[key] = value;
			i += 1;
		} else {
			args[key] = "true";
		}
	}
	return args;
}

const cli = parseArgs(process.argv.slice(2));
const DEFAULT_ARTIFACTS = resolve("test/behavior/artifacts");

const BEHAVIOR_CAPTURE_DIR =
	cli["behavior-captures"] ??
	process.env.BEHAVIOR_CAPTURE_DIR ??
	join(DEFAULT_ARTIFACTS, "captures");
const BEHAVIOR_REPORT_PATH =
	cli["behavior-report"] ??
	process.env.BEHAVIOR_REPORT_PATH ??
	join(DEFAULT_ARTIFACTS, "report.json");
const SEMANTIC_EVAL_PATH =
	cli["semantic-eval"] ??
	process.env.SEMANTIC_EVAL_PATH ??
	join(DEFAULT_ARTIFACTS, "semantic-eval.json");
const AB_CAPTURE_DIR =
	cli["ab-captures"] ??
	process.env.AB_CAPTURE_DIR ??
	join(DEFAULT_ARTIFACTS, "release-audit", "captures");
const AB_REPORT_PATH =
	cli["ab-report"] ??
	process.env.AB_REPORT_PATH ??
	join(DEFAULT_ARTIFACTS, "release-audit", "ab-experiment.json");
const OUT_DIR =
	cli["out-dir"] ??
	process.env.AUDIT_OUT_DIR ??
	join(DEFAULT_ARTIFACTS, "release-audit");

const CJK_CHAR_RE = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g;

function sha256(text) {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

function shortHash(text) {
	return sha256(text).slice(0, 12);
}

function round(value, digits = 2) {
	return Number(value.toFixed(digits));
}

function pct(saved, baseline) {
	if (!(baseline > 0)) return 0;
	return round((saved / baseline) * 100, 2);
}

/**
 * Heuristic UTF-8 token estimator:
 *   cjkChars / 1.5 + nonCjkUtf8Bytes / 4
 * Always reported alongside exact UTF-8 byte counts.
 */
function estimateTokens(text) {
	if (!text) return 0;
	const utf8Bytes = Buffer.byteLength(text, "utf8");
	const matches = text.match(CJK_CHAR_RE);
	const cjkChars = matches ? matches.length : 0;
	const cjkBytes = matches
		? matches.reduce((sum, ch) => sum + Buffer.byteLength(ch, "utf8"), 0)
		: 0;
	const nonCjkBytes = Math.max(0, utf8Bytes - cjkBytes);
	return Math.ceil(cjkChars / 1.5 + nonCjkBytes / 4);
}

function readJsonIfExists(path) {
	if (!existsSync(path)) return null;
	return JSON.parse(readFileSync(path, "utf8"));
}

function readRawIfExists(path) {
	if (!existsSync(path)) return null;
	return readFileSync(path, "utf8");
}

function findCaptureBySuffix(dir, suffix) {
	if (!existsSync(dir)) return null;
	const match = readdirSync(dir)
		.filter((name) => name.endsWith(suffix))
		.sort()[0];
	return match ? readRawIfExists(join(dir, match)) : null;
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

function getMessages(body) {
	if (Array.isArray(body.input)) return body.input;
	if (Array.isArray(body.messages)) return body.messages;
	return [];
}

function getSystemText(body) {
	if (typeof body.instructions === "string" && body.instructions.length > 0) {
		return body.instructions;
	}
	const messages = getMessages(body);
	const firstSystem = messages.find(
		(entry) => entry?.role === "system" || entry?.role === "developer",
	);
	return firstSystem ? messageText(firstSystem) : "";
}

function extractTagBlock(text, tag) {
	const open = `<${tag}>`;
	const close = `</${tag}>`;
	const start = text.indexOf(open);
	if (start === -1) return null;
	const end = text.indexOf(close, start + open.length);
	if (end === -1) return null;
	return text.slice(start, end + close.length);
}

function extractSkillEntries(block) {
	if (!block) return [];
	return block.match(/<skill>[\s\S]*?<\/skill>/g) ?? [];
}

function extractSkillCatalogSlice(systemText) {
	const skillsBlock = extractTagBlock(systemText, "skills") ?? "";
	const deferredBlock = extractTagBlock(systemText, "pi_skills_deferred") ?? "";
	return deferredBlock ? `${skillsBlock}\n\n${deferredBlock}` : skillsBlock;
}

function extractUpdateRecords(body) {
	const records = [];
	const messages = getMessages(body);
	for (let index = 0; index < messages.length; index += 1) {
		const msg = messages[index];
		const text = messageText(msg);
		const matches =
			text.match(/<system-availability-update>[\s\S]*?<\/system-availability-update>/g) ?? [];
		for (const block of matches) {
			records.push({
				index,
				role: msg?.role ?? "unknown",
				bytes: Buffer.byteLength(block, "utf8"),
				hash: sha256(block),
			});
		}
	}
	return records;
}

function measurePayload(rawText) {
	const body = JSON.parse(rawText);
	const systemText = getSystemText(body);
	const catalogSlice = extractSkillCatalogSlice(systemText);
	const toolsText = JSON.stringify(body.tools ?? []);
	return {
		requestBytes: Buffer.byteLength(rawText, "utf8"),
		requestEstTokens: estimateTokens(rawText),
		systemBytes: Buffer.byteLength(systemText, "utf8"),
		systemEstTokens: estimateTokens(systemText),
		catalogBytes: Buffer.byteLength(catalogSlice, "utf8"),
		catalogEstTokens: estimateTokens(catalogSlice),
		toolsBytes: Buffer.byteLength(toolsText, "utf8"),
		toolsEstTokens: estimateTokens(toolsText),
		rawSha256: sha256(rawText),
		systemSha256: sha256(systemText),
		catalogSha256: sha256(catalogSlice),
		toolsSha256: sha256(toolsText),
		systemText,
		body,
	};
}

function buildComparisonRow(label, baselineMeasure, armMeasure) {
	const sysSavedBytes = baselineMeasure.systemBytes - armMeasure.systemBytes;
	const sysSavedTokens = baselineMeasure.systemEstTokens - armMeasure.systemEstTokens;
	const reqSavedBytes = baselineMeasure.requestBytes - armMeasure.requestBytes;
	const reqSavedTokens = baselineMeasure.requestEstTokens - armMeasure.requestEstTokens;
	const catSavedBytes = baselineMeasure.catalogBytes - armMeasure.catalogBytes;
	const toolsOverheadBytes = armMeasure.toolsBytes - baselineMeasure.toolsBytes;
	return {
		label,
		baselineSystemBytes: baselineMeasure.systemBytes,
		armSystemBytes: armMeasure.systemBytes,
		systemSavedBytes: sysSavedBytes,
		systemSavedPct: pct(sysSavedBytes, baselineMeasure.systemBytes),
		baselineSystemEstTokens: baselineMeasure.systemEstTokens,
		armSystemEstTokens: armMeasure.systemEstTokens,
		systemSavedEstTokens: sysSavedTokens,
		baselineCatalogBytes: baselineMeasure.catalogBytes,
		armCatalogBytes: armMeasure.catalogBytes,
		catalogSavedBytes: catSavedBytes,
		catalogSavedPct: pct(catSavedBytes, baselineMeasure.catalogBytes),
		toolsOverheadBytes,
		baselineRequestBytes: baselineMeasure.requestBytes,
		armRequestBytes: armMeasure.requestBytes,
		requestSavedBytes: reqSavedBytes,
		requestSavedPct: pct(reqSavedBytes, baselineMeasure.requestBytes),
		baselineRequestEstTokens: baselineMeasure.requestEstTokens,
		armRequestEstTokens: armMeasure.requestEstTokens,
		requestSavedEstTokens: reqSavedTokens,
	};
}

function groupCapturesByRun(dir) {
	if (!existsSync(dir)) return new Map();
	const groups = new Map();
	for (const file of readdirSync(dir)) {
		const match = file.match(/^(.+)-request-(\d+)\.json$/);
		if (!match) continue;
		const runId = match[1];
		const reqNum = Number(match[2]);
		if (!groups.has(runId)) groups.set(runId, []);
		groups.get(runId).push({ reqNum, file, path: join(dir, file) });
	}
	for (const list of groups.values()) {
		list.sort((a, b) => a.reqNum - b.reqNum);
	}
	return groups;
}

function classifyExpectedBoundary(runId, prevLen, currLen, sysMatch, catalogMatch) {
	if (runId.includes("compaction")) {
		if (currLen < prevLen) return "compaction-reset";
		if (!sysMatch) return "compaction-epoch-refresh";
		if (currLen === prevLen) return "compaction-summary-call";
	}
	if (runId.includes("session-switch") && currLen < prevLen) {
		return "session-switch-reset";
	}
	if (runId.includes("model-switch") && !sysMatch && catalogMatch) {
		return "model-switch-system-header";
	}
	return null;
}

function auditPrefixStability(dir, sourceName) {
	const groups = groupCapturesByRun(dir);
	const transitions = [];
	let unexpectedBreaks = 0;
	let expectedBoundaries = 0;
	let multiTurnRuns = 0;

	for (const [runId, files] of [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
		if (files.length < 2) continue;
		multiTurnRuns += 1;
		const parsed = files.map((entry) => {
			const raw = readFileSync(entry.path, "utf8");
			const body = JSON.parse(raw);
			const msgs = getMessages(body);
			const sys = getSystemText(body);
			const catalog = extractSkillCatalogSlice(sys);
			const tools = JSON.stringify(body.tools ?? []);
			const updates = extractUpdateRecords(body);
			return { ...entry, body, msgs, sys, catalog, tools, updates };
		});

		for (let i = 1; i < parsed.length; i += 1) {
			const prev = parsed[i - 1];
			const curr = parsed[i];
			const sysMatch = sha256(prev.sys) === sha256(curr.sys);
			const catalogMatch = sha256(prev.catalog) === sha256(curr.catalog);
			const toolsMatch = sha256(prev.tools) === sha256(curr.tools);
			const historyPrefixMatch =
				curr.msgs.length >= prev.msgs.length &&
				sha256(JSON.stringify(prev.msgs)) ===
					sha256(JSON.stringify(curr.msgs.slice(0, prev.msgs.length)));

			const priorUpdatesStable = prev.updates.every((oldUpd, idx) => {
				const curUpd = curr.updates[idx];
				return (
					curUpd !== undefined &&
					curUpd.index === oldUpd.index &&
					curUpd.role === oldUpd.role &&
					curUpd.hash === oldUpd.hash
				);
			});
			const newUpdatesAppendOnly = curr.updates
				.slice(prev.updates.length)
				.every((newUpd) => newUpd.index >= prev.msgs.length);
			const updatePlacementOk = priorUpdatesStable && newUpdatesAppendOnly;

			const allClean = sysMatch && catalogMatch && toolsMatch && historyPrefixMatch && updatePlacementOk;
			const boundary = allClean
				? null
				: classifyExpectedBoundary(runId, prev.msgs.length, curr.msgs.length, sysMatch, catalogMatch);

			let status = "PASS";
			if (!allClean) {
				if (boundary) {
					status = `EXPECTED:${boundary}`;
					expectedBoundaries += 1;
				} else {
					status = "FAIL";
					unexpectedBreaks += 1;
				}
			}

			transitions.push({
				source: sourceName,
				runId,
				pair: `${prev.reqNum}->${curr.reqNum}`,
				prevLen: prev.msgs.length,
				currLen: curr.msgs.length,
				sysMatch,
				sysShaPrefix: shortHash(curr.sys),
				catalogMatch,
				toolsMatch,
				historyPrefixMatch,
				priorUpdatesStable,
				newUpdatesAppendOnly,
				prevUpdateCount: prev.updates.length,
				currUpdateCount: curr.updates.length,
				status,
			});
		}
	}

	return {
		source: sourceName,
		multiTurnRuns,
		totalTransitions: transitions.length,
		expectedBoundaries,
		unexpectedBreaks,
		ok: unexpectedBreaks === 0,
		transitions,
	};
}

function escapeCell(value) {
	return String(value ?? "")
		.replace(/\|/g, "\\|")
		.replace(/\r?\n/g, " ⏎ ");
}

function formatList(items) {
	return items && items.length > 0 ? items.join(", ") : "-";
}

function formatShortPrompt(text, maxLen = 48) {
	const clean = String(text ?? "").replace(/\r?\n/g, " ⏎ ");
	return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function formatSemanticSummary(perClause) {
	if (!perClause || perClause.length === 0) return "-";
	const interesting = perClause.filter(
		(c) =>
			c.admitted ||
			c.rejectReason === "margin-too-small" ||
			c.rejectReason === "already-in-lexical",
	);
	const list = interesting.length > 0 ? interesting : perClause.slice(0, 1);
	return list
		.map((c) => {
			if (!c.top1) return `${c.rejectReason}`;
			const marginText = c.margin !== null ? ` Δ=${c.margin}` : "";
			return `${c.top1.name}(${c.top1.score}${marginText},${c.rejectReason})`;
		})
		.join("; ");
}

function main() {
	mkdirSync(OUT_DIR, { recursive: true });

	const behaviorReport = readJsonIfExists(BEHAVIOR_REPORT_PATH);
	const semanticEval = readJsonIfExists(SEMANTIC_EVAL_PATH);
	const abReport = readJsonIfExists(AB_REPORT_PATH);

	// ------------------------------------------------------------------
	// 1. Context Slimming Quantification
	// ------------------------------------------------------------------
	const eccComparisons = [];
	const fixtureComparisons = [];
	const multiTurnBill = [];
	const eccTotal = abReport?.catalog?.totalSkills ?? 0;

	if (abReport) {
		for (const proto of ["completions", "responses"]) {
			const controlRun = abReport.rpcSessions?.[proto]?.control;
			const armARun = abReport.rpcSessions?.[proto]?.["treatment-a"];
			const armBRun = abReport.rpcSessions?.[proto]?.["treatment-b"];
			if (controlRun && armARun) {
				const baseRaw = readRawIfExists(join(AB_CAPTURE_DIR, controlRun.turns[0].captureFile));
				const aRaw = readRawIfExists(join(AB_CAPTURE_DIR, armARun.turns[0].captureFile));
				if (baseRaw && aRaw) {
					const mBase = measurePayload(baseRaw);
					const mA = measurePayload(aRaw);
					eccComparisons.push(
						buildComparisonRow(`${eccTotal} ECC / ${proto} / Treatment A (separate)`, mBase, mA),
					);
				}
			}
			if (controlRun && armBRun) {
				const baseRaw = readRawIfExists(join(AB_CAPTURE_DIR, controlRun.turns[0].captureFile));
				const bRaw = readRawIfExists(join(AB_CAPTURE_DIR, armBRun.turns[0].captureFile));
				if (baseRaw && bRaw) {
					const mBase = measurePayload(baseRaw);
					const mB = measurePayload(bRaw);
					eccComparisons.push(
						buildComparisonRow(`${eccTotal} ECC / ${proto} / Treatment B (separate)`, mBase, mB),
					);
				}
			}
			if (proto === "completions" && controlRun && abReport.takeoverSnapshot?.captureFile) {
				const baseRaw = readRawIfExists(join(AB_CAPTURE_DIR, controlRun.turns[0].captureFile));
				const tkRaw = readRawIfExists(
					join(AB_CAPTURE_DIR, abReport.takeoverSnapshot.captureFile),
				);
				if (baseRaw && tkRaw) {
					eccComparisons.push(
						buildComparisonRow(
							`${eccTotal} ECC / completions / Treatment A (takeover)`,
							measurePayload(baseRaw),
							measurePayload(tkRaw),
						),
					);
				}
			}

			for (const armId of ["control", "treatment-a", "treatment-b"]) {
				const session = abReport.rpcSessions?.[proto]?.[armId];
				if (!session) continue;
				let cumulativeRequestBytes = 0;
				let cumulativeRequestEstTokens = 0;
				let totalInjectedUpdateBytes = 0;
				let totalInjectedBlocks = 0;
				for (const turn of session.turns) {
					const raw = readRawIfExists(join(AB_CAPTURE_DIR, turn.captureFile));
					if (raw) {
						cumulativeRequestBytes += Buffer.byteLength(raw, "utf8");
						cumulativeRequestEstTokens += estimateTokens(raw);
					}
					totalInjectedUpdateBytes += turn.wireInjected?.bytes ?? 0;
					totalInjectedBlocks += turn.wireInjected?.blockCount ?? 0;
				}
				multiTurnBill.push({
					protocol: proto,
					arm: armId,
					turns: session.turnCount,
					cumulativeRequestBytes,
					cumulativeRequestEstTokens,
					totalInjectedUpdateBytes,
					totalInjectedBlocks,
				});
			}
		}
	}

	// Also quantify 5-skill behavior fixture captures if present.
	const fixBase = findCaptureBySuffix(BEHAVIOR_CAPTURE_DIR, "-disabled-baseline-request-1.json");
	const fixDisabled = findCaptureBySuffix(BEHAVIOR_CAPTURE_DIR, "-disabled-plugin-request-1.json");
	const fixSeparate = findCaptureBySuffix(BEHAVIOR_CAPTURE_DIR, "-separate-plugin-request-1.json");
	const fixTakeover = findCaptureBySuffix(BEHAVIOR_CAPTURE_DIR, "-takeover-plugin-request-1.json");
	if (fixBase && fixDisabled) {
		fixtureComparisons.push(
			buildComparisonRow(
				"5-skill fixture / completions / disabled",
				measurePayload(fixBase),
				measurePayload(fixDisabled),
			),
		);
	}
	if (fixBase && fixSeparate) {
		fixtureComparisons.push(
			buildComparisonRow(
				"5-skill fixture / completions / separate",
				measurePayload(fixBase),
				measurePayload(fixSeparate),
			),
		);
	}
	if (fixBase && fixTakeover) {
		fixtureComparisons.push(
			buildComparisonRow(
				"5-skill fixture / completions / takeover",
				measurePayload(fixBase),
				measurePayload(fixTakeover),
			),
		);
	}

	// ------------------------------------------------------------------
	// 2. Prefix Cache Stability Audit (SHA-256)
	// ------------------------------------------------------------------
	const abPrefix = auditPrefixStability(AB_CAPTURE_DIR, "release-ab");
	const behaviorPrefix = auditPrefixStability(BEHAVIOR_CAPTURE_DIR, "behavior");
	const prefixStability = {
		ok: abPrefix.ok && behaviorPrefix.ok,
		unexpectedBreaks: abPrefix.unexpectedBreaks + behaviorPrefix.unexpectedBreaks,
		expectedBoundaries: abPrefix.expectedBoundaries + behaviorPrefix.expectedBoundaries,
		totalTransitions: abPrefix.totalTransitions + behaviorPrefix.totalTransitions,
		ab: abPrefix,
		behavior: behaviorPrefix,
	};

	// ------------------------------------------------------------------
	// 3. Zero Side-Effects Proof (8 checks)
	// ------------------------------------------------------------------
	const check1FixtureMatch =
		fixBase !== null && fixDisabled !== null && fixBase === fixDisabled;
	const check1AbMatch = abReport ? abReport.checks.allByteIdentical : false;

	let defaultEntriesVerbatimOk = false;
	let defaultEntriesChecked = 0;
	if (abReport) {
		const ctrlRaw = readRawIfExists(
			join(AB_CAPTURE_DIR, abReport.rpcSessions.completions.control.turns[0].captureFile),
		);
		const aRaw = readRawIfExists(
			join(AB_CAPTURE_DIR, abReport.rpcSessions.completions["treatment-a"].turns[0].captureFile),
		);
		const bRaw = readRawIfExists(
			join(AB_CAPTURE_DIR, abReport.rpcSessions.completions["treatment-b"].turns[0].captureFile),
		);
		if (ctrlRaw && aRaw && bRaw) {
			const ctrlEntries = new Set(
				extractSkillEntries(extractTagBlock(getSystemText(JSON.parse(ctrlRaw)), "skills")),
			);
			const aEntries = extractSkillEntries(
				extractTagBlock(getSystemText(JSON.parse(aRaw)), "skills"),
			);
			const bEntries = extractSkillEntries(
				extractTagBlock(getSystemText(JSON.parse(bRaw)), "skills"),
			);
			defaultEntriesChecked = aEntries.length;
			defaultEntriesVerbatimOk =
				aEntries.length > 0 &&
				aEntries.length === bEntries.length &&
				aEntries.every((entry) => ctrlEntries.has(entry)) &&
				bEntries.every((entry) => ctrlEntries.has(entry));
		}
	}

	const negRpcClean = abReport
		? ["completions", "responses"].every((proto) =>
				["treatment-a", "treatment-b"].every((armId) =>
					abReport.rpcSessions[proto][armId].turns
						.filter((t) => t.expectedKind === "negative")
						.every((t) => t.wireInjected.full.length === 0 && t.wireInjected.nameOnly.length === 0),
				),
			)
		: false;
	const corpusNegFpA = abReport?.corpus.summaryA.falsePositiveCount ?? null;
	const corpusNegFpB = abReport?.corpus.summaryB.falsePositiveCount ?? null;
	const corpusNegTotal = abReport?.corpus.summaryB.negativeCount ?? null;

	const nonBoundaryStable =
		abPrefix.transitions.length > 0 &&
		abPrefix.unexpectedBreaks === 0 &&
		behaviorPrefix.unexpectedBreaks === 0;

	const outputChannelScenario = behaviorReport?.scenarios?.find((s) =>
		String(s.name).includes("non-interactive output uses stderr"),
	);
	const settingCliScenario = behaviorReport?.scenarios?.find((s) =>
		String(s.name).includes("setting CLI forms validate, write and keep stdout clean"),
	);
	const mgmtProbes = abReport?.managementProbes ?? null;
	const mgmtStdoutEmpty = mgmtProbes
		? mgmtProbes.settingDisabledEscapeAndWire?.cliStdoutEmpty === true &&
			mgmtProbes.settingCorruptConfigFailFast?.cliStdoutEmpty === true &&
			mgmtProbes.resetFullEccBatchAndWire?.cliStdoutEmpty === true
		: true;
	const outputChannelOk =
		outputChannelScenario?.status === "pass" &&
		(settingCliScenario === undefined || settingCliScenario.status === "pass") &&
		mgmtStdoutEmpty &&
		(abReport ? abReport.byteIdentity.completions.controlStderrBytes === 0 : true);

	const degradeOk = abReport ? abReport.checks.degradePassed : false;

	const behaviorOk = behaviorReport ? behaviorReport.ok === true : false;
	const semanticEvalOk = semanticEval ? semanticEval.ok === true : null;

	const managementScenarioNeedles = [
		"setting CLI forms validate, write and keep stdout clean",
		"disabled state blocks list/reset but allows setting",
		"setting fail-fast on corrupt config",
		"setting RPC menu covers fields, cancels and two-step modelDir",
		"reset visible skills from CLI and RPC",
		"host: pi 1.10.0 exports the settings UI primitives",
	];
	const managementBehaviorResults = managementScenarioNeedles.map((needle) =>
		behaviorReport?.scenarios?.find((s) => String(s.name).includes(needle)),
	);
	const managementBehaviorPassed = managementBehaviorResults.filter((s) => s?.status === "pass").length;
	const managementBehaviorOk = behaviorReport
		? managementBehaviorPassed === managementScenarioNeedles.length
		: true;
	const managementProbesOk = abReport ? abReport.checks?.managementPassed === true : false;
	const managementProbesPassed = mgmtProbes
		? [
				mgmtProbes.settingDisabledEscapeAndWire,
				mgmtProbes.settingCorruptConfigFailFast,
				mgmtProbes.resetFullEccBatchAndWire,
			].filter((p) => p?.pass === true).length
		: 0;

	const zeroSideEffectsChecks = [
		{
			id: "enabled-false-byte-identical",
			title: "`enabled: false` 与纯 baseline 原始请求体逐字节一致",
			pass: check1FixtureMatch && check1AbMatch,
			evidence: `5-skill fixture: ${check1FixtureMatch}; ${eccTotal} ECC completions & responses: ${check1AbMatch}`,
		},
		{
			id: "default-skills-verbatim",
			title: "Default `<skills>` 条目与 baseline 逐字节一致",
			pass: defaultEntriesVerbatimOk,
			evidence: `${defaultEntriesChecked} default entries checked verbatim against Control <skills>`,
		},
		{
			id: "negative-zero-false-triggers",
			title: "负样本 / 闲聊轮次零误触发",
			pass: negRpcClean && corpusNegFpA === 0 && corpusNegFpB === 0,
			evidence: `8-turn RPC #10/#12/#20 clean: ${negRpcClean}; corpus negatives FP: A=${corpusNegFpA}/${corpusNegTotal}, B=${corpusNegFpB}/${corpusNegTotal}`,
		},
		{
			id: "prefix-and-tools-invariant",
			title: "非边界多轮会话 system / skills catalog / tools SHA-256 不变",
			pass: nonBoundaryStable,
			evidence: `${prefixStability.totalTransitions} transitions checked, ${prefixStability.unexpectedBreaks} unexpected breaks (${prefixStability.expectedBoundaries} expected boundaries)`,
		},
		{
			id: "output-channel-isolation",
			title: "非交互模式 stdout 隔离（诊断仅走 stderr）",
			pass: outputChannelOk,
			evidence: `behavior output=${outputChannelScenario?.status ?? "missing"}, setting-cli=${settingCliScenario?.status ?? "missing"}; mgmt stdout empty=${mgmtStdoutEmpty}; control stderr=${abReport?.byteIdentity.completions.controlStderrBytes ?? "n/a"}B`,
		},
		{
			id: "fail-soft-degradation",
			title: "无效 modelDir / load-timeout 优雅降级至词法且仅告警一次",
			pass: degradeOk,
			evidence: `invalidModelDir pass=${abReport?.degradeProbes.invalidModelDir.pass ?? "n/a"} (warnings=${abReport?.degradeProbes.invalidModelDir.warningCount ?? "n/a"}); loadTimeout pass=${abReport?.degradeProbes.syntheticLoadTimeout.pass ?? "n/a"} (reason=${abReport?.degradeProbes.syntheticLoadTimeout.degradeReason ?? "n/a"})`,
		},
		{
			id: "core-suites-pass",
			title: "核心行为套件与严格 probe 全过（含语义门禁）",
			pass: behaviorOk && (semanticEvalOk === null || semanticEvalOk === true),
			evidence: `behavior report ok=${behaviorOk} (${behaviorReport?.scenarios?.filter((s) => s.status === "pass").length ?? 0}/${behaviorReport?.scenarios?.length ?? 0}, probes ${behaviorReport?.probes?.filter((p) => p.status === "pass").length ?? 0}/${behaviorReport?.probes?.length ?? 0}); semantic-eval ok=${semanticEvalOk ?? "skipped"}`,
		},
		{
			id: "management-commands-safe",
			title: "`/skills setting` 与 `/skills reset` 契约、fail-fast 与全量 ECC 安全性",
			pass: managementProbesOk && managementBehaviorOk,
			evidence: `stage-f probes=${managementProbesPassed}/3 (pass=${managementProbesOk}); behavior mgmt/host=${managementBehaviorPassed}/${managementScenarioNeedles.length}`,
		},
	];

	const zeroSideEffects = {
		ok: zeroSideEffectsChecks.every((c) => c.pass),
		passedCount: zeroSideEffectsChecks.filter((c) => c.pass).length,
		totalCount: zeroSideEffectsChecks.length,
		checks: zeroSideEffectsChecks,
	};

	// ------------------------------------------------------------------
	// 4. Overall Verdict
	// ------------------------------------------------------------------
	const wireMatchAll = abReport ? abReport.checks.allWireMatch : false;
	const overallOk =
		prefixStability.ok &&
		zeroSideEffects.ok &&
		(abReport ? abReport.ok && wireMatchAll : true);

	const audit = {
		ok: overallOk,
		generatedAt: new Date().toISOString(),
		tokenEstimator: "Math.ceil(cjkChars / 1.5 + nonCjkUtf8Bytes / 4) (heuristic; exact UTF-8 bytes always shown)",
		sources: {
			behaviorCaptureDir: BEHAVIOR_CAPTURE_DIR,
			behaviorReportPath: BEHAVIOR_REPORT_PATH,
			semanticEvalPath: SEMANTIC_EVAL_PATH,
			abCaptureDir: AB_CAPTURE_DIR,
			abReportPath: AB_REPORT_PATH,
		},
		catalog: abReport?.catalog ?? null,
		model: abReport?.model ?? null,
		contextBudget: {
			eccComparisons,
			fixtureComparisons,
			multiTurnBill,
		},
		prefixStability,
		zeroSideEffects,
		abComparison: abReport
			? {
					inProcessMetrics: abReport.inProcessMetrics,
					rpcSummary: Object.fromEntries(
						["completions", "responses"].map((proto) => [
							proto,
							Object.fromEntries(
								["control", "treatment-a", "treatment-b"].map((armId) => {
									const s = abReport.rpcSessions[proto][armId];
									return [
										armId,
										{
											turn1Ms: s.turn1Ms,
											steadyMeanMs: s.steadyMeanMs,
											totalMs: s.totalMs,
											vmRssMB: s.vmRssMB,
											vmHwmMB: s.vmHwmMB,
											allWireMatch: s.allWireMatch,
										},
									];
								}),
							),
						]),
					),
					corpusSummaryA: abReport.corpus.summaryA,
					corpusSummaryB: abReport.corpus.summaryB,
					bMinusA: abReport.corpus.bMinusA,
				}
			: null,
		traces: abReport
			? {
					rpcSessions: abReport.rpcSessions,
					degradeProbes: abReport.degradeProbes,
					managementProbes: abReport.managementProbes ?? null,
					corpusDeltaRows: abReport.corpus.deltaRows,
				}
			: null,
	};

	// ------------------------------------------------------------------
	// 5. Render Markdown Audit Bill
	// ------------------------------------------------------------------
	const md = [];
	md.push("# pi-skills-defer 发布验证与干预审计账单");
	md.push("");
	md.push(`- **生成时间**：\`${audit.generatedAt}\``);
	md.push(`- **总判定**：**${audit.ok ? "PASS" : "FAIL"}**`);
	if (abReport) {
		md.push(
			`- **环境**：pi \`${abReport.piVersion}\` | 技能数 \`${abReport.catalog.totalSkills}\`（visible \`${abReport.catalog.visibleSkills}\`, default \`${abReport.catalog.defaultCount}\`, deferred \`${abReport.catalog.deferredCount}\`） | 模型 \`${abReport.model ? `rows=${abReport.model.rows}, dim=${abReport.model.dim}` : "none"}\``,
		);
	}
	md.push(`- **Token 估算口径**：\`${audit.tokenEstimator}\``);
	md.push("- **定位**：仅限显式运行的发布验证实验，**不纳入开发期 CI / `bun run test`**。");
	md.push("");

	// Section 1: Context Slimming
	md.push("## 1. 上下文瘦身量化（Context Budget）");
	md.push("");
	md.push("### 1.1 首轮 System / Request 字节与估算 Token 对比");
	md.push("");
	md.push(
		"| 场景 / 对照组 | Control System (B / tok) | Arm System (B / tok) | System 节省 (B / tok / %) | Tools 增量 (B) | 整包净节省 (B / tok / %) |",
	);
	md.push("|---|---:|---:|---:|---:|---:|");
	for (const row of [...eccComparisons, ...fixtureComparisons]) {
		md.push(
			`| ${row.label} | ${row.baselineSystemBytes} / ${row.baselineSystemEstTokens} | ${row.armSystemBytes} / ${row.armSystemEstTokens} | ${row.systemSavedBytes} / ${row.systemSavedEstTokens} (${row.systemSavedPct}%) | ${row.toolsOverheadBytes} | ${row.requestSavedBytes} / ${row.requestSavedEstTokens} (${row.requestSavedPct}%) |`,
		);
	}
	md.push("");

	if (multiTurnBill.length > 0) {
		md.push(`### 1.2 8 轮会话累计上下文账单（${eccTotal} ECC 技能）`);
		md.push("");
		md.push("| 协议 | 对照组 | 轮次 | 累计请求 (B / est. tok) | 累计注入 `<system-availability-update>` (B / 块) |");
		md.push("|---|---|---:|---:|---:|");
		for (const row of multiTurnBill) {
			md.push(
				`| ${row.protocol} | ${row.arm} | ${row.turns} | ${row.cumulativeRequestBytes} / ${row.cumulativeRequestEstTokens} | ${row.totalInjectedUpdateBytes} / ${row.totalInjectedBlocks} |`,
			);
		}
		md.push("");
	}

	// Section 2: Prefix Cache Stability
	md.push("## 2. KV-Cache 前缀稳定性校验（SHA-256）");
	md.push("");
	md.push(
		`- **总览**：检查 \`${prefixStability.totalTransitions}\` 次相邻请求跳转，意外破坏 **\`${prefixStability.unexpectedBreaks}\`**，预期边界跳转 \`${prefixStability.expectedBoundaries}\`（compaction / session-switch / model-switch）。`,
	);
	md.push(
		`- **release-ab（${eccTotal} 技能）**：\`${abPrefix.multiTurnRuns}\` 个多轮会话 / \`${abPrefix.totalTransitions}\` 次跳转 / 意外破坏 \`${abPrefix.unexpectedBreaks}\``,
	);
	md.push(
		`- **behavior（核心套件）**：\`${behaviorPrefix.multiTurnRuns}\` 个多轮会话 / \`${behaviorPrefix.totalTransitions}\` 次跳转 / 意外破坏 \`${behaviorPrefix.unexpectedBreaks}\``,
	);
	md.push("");
	md.push("| 来源 | runId | 跳转 | 消息数 | System | Catalog | Tools | 历史前缀 | Update 追加 | 状态 |");
	md.push("|---|---|---|---:|:---:|:---:|:---:|:---:|:---:|---|");
	for (const t of [...abPrefix.transitions, ...behaviorPrefix.transitions]) {
		const b = (v) => (v ? "✓" : "✗");
		md.push(
			`| ${t.source} | \`${t.runId}\` | ${t.pair} | ${t.prevLen}→${t.currLen} | ${b(t.sysMatch)} | ${b(t.catalogMatch)} | ${b(t.toolsMatch)} | ${b(t.historyPrefixMatch)} | ${b(t.priorUpdatesStable && t.newUpdatesAppendOnly)} | \`${t.status}\` |`,
		);
	}
	md.push("");

	// Section 3: Zero Side-Effects Proof
	md.push("## 3. 无副作用证明（Zero Side-Effects Proof）");
	md.push("");
	md.push(`**${zeroSideEffects.passedCount}/${zeroSideEffects.totalCount} 项通过**`);
	md.push("");
	md.push("| # | 证明项 | 状态 | 证据 |");
	md.push("|---:|---|:---:|---|");
	zeroSideEffects.checks.forEach((c, idx) => {
		md.push(`| ${idx + 1} | ${c.title} | ${c.pass ? "PASS" : "FAIL"} | ${escapeCell(c.evidence)} |`);
	});
	md.push("");

	// Section 4: 3-Arm Horizontal A/B Comparison
	if (abReport) {
		const compC = abReport.rpcSessions.completions.control;
		const compA = abReport.rpcSessions.completions["treatment-a"];
		const compB = abReport.rpcSessions.completions["treatment-b"];
		const respC = abReport.rpcSessions.responses.control;
		const respA = abReport.rpcSessions.responses["treatment-a"];
		const respB = abReport.rpcSessions.responses["treatment-b"];
		const rowA = eccComparisons.find((r) => r.label.includes("completions / Treatment A (separate)"));
		const rowB = eccComparisons.find((r) => r.label.includes("completions / Treatment B (separate)"));
		const sA = abReport.corpus.summaryA;
		const sB = abReport.corpus.summaryB;
		const mA = abReport.inProcessMetrics.treatmentA;
		const mB = abReport.inProcessMetrics.treatmentB;
		const bMinusA = abReport.corpus.bMinusA;

		md.push("## 4. 横向三组 A/B 对照（Control vs Treatment A vs Treatment B）");
		md.push("");
		md.push("| 观测指标 | Control (`enabled: false`) | Treatment A（纯词法） | Treatment B（词法 + 语义） |");
		md.push("|---|---:|---:|---:|");
		if (rowA && rowB) {
			md.push(
				`| 首轮 System 字节 / est. tok (completions) | ${rowA.baselineSystemBytes} / ${rowA.baselineSystemEstTokens} | ${rowA.armSystemBytes} / ${rowA.armSystemEstTokens} | ${rowB.armSystemBytes} / ${rowB.armSystemEstTokens} |`,
			);
			md.push(
				`| System 压缩率 (vs Control) | 0% | ${rowA.systemSavedPct}% | ${rowB.systemSavedPct}% |`,
			);
			md.push(
				`| 整包净压缩率 (含 skills_search) | 0% | ${rowA.requestSavedPct}% | ${rowB.requestSavedPct}% |`,
			);
		}
		md.push(
			`| 真实 pi RPC 首轮 / 稳态延迟 (completions, ms) | ${compC.turn1Ms} / ${compC.steadyMeanMs} | ${compA.turn1Ms} / ${compA.steadyMeanMs} | ${compB.turn1Ms} / ${compB.steadyMeanMs} |`,
		);
		md.push(
			`| 真实 pi RPC 首轮 / 稳态延迟 (responses, ms) | ${respC.turn1Ms} / ${respC.steadyMeanMs} | ${respA.turn1Ms} / ${respA.steadyMeanMs} | ${respB.turn1Ms} / ${respB.steadyMeanMs} |`,
		);
		md.push(
			`| 真实 pi 进程 VmRSS / VmHWM (completions, MB) | ${compC.vmRssMB} / ${compC.vmHwmMB} | ${compA.vmRssMB} / ${compA.vmHwmMB} | ${compB.vmRssMB} / ${compB.vmHwmMB} |`,
		);
		md.push(
			`| 真实 pi 进程 VmRSS / VmHWM (responses, MB) | ${respC.vmRssMB} / ${respC.vmHwmMB} | ${respA.vmRssMB} / ${respA.vmHwmMB} | ${respB.vmRssMB} / ${respB.vmHwmMB} |`,
		);
		md.push(
			`| 进程内模型 loadMs / indexMs / RSS 增量 | 0 / 0 / 0 MB | ${mA.loadMs} / ${mA.indexMs} / ${mA.rssDeltaMB} MB | ${mB.loadMs} / ${mB.indexMs} / ${mB.rssDeltaMB} MB |`,
		);
		md.push(
			`| 单样本流水线查询 p50 / p95 / p99 (ms) | - | ${mA.queryLatencyMs.p50} / ${mA.queryLatencyMs.p95} / ${mA.queryLatencyMs.p99} | ${mB.queryLatencyMs.p50} / ${mB.queryLatencyMs.p95} / ${mB.queryLatencyMs.p99} |`,
		);
		md.push(
			`| 57 样本总通过率 | - | ${sA.totalPassed}/${sA.totalCount} (${pct(sA.totalPassed, sA.totalCount)}%) | ${sB.totalPassed}/${sB.totalCount} (${pct(sB.totalPassed, sB.totalCount)}%) |`,
		);
		md.push(
			`| Replay / CI 通过 | - | ${sA.replayPassed}/${sA.replayCount} / ${sA.ciPassed}/${sA.ciCount} | ${sB.replayPassed}/${sB.replayCount} / ${sB.ciPassed}/${sB.ciCount} |`,
		);
		md.push(
			`| 正例召回通过 / 负例误触发 | - | ${sA.positivePassed}/${sA.positiveCount} / ${sA.falsePositiveCount} | ${sB.positivePassed}/${sB.positiveCount} / ${sB.falsePositiveCount} |`,
		);
		md.push("");

		md.push("### 4.1 语义通道净增益归因（Treatment B − Treatment A）");
		md.push("");
		md.push(
			`- **NET_GAIN（A 失败 → B 通过）**：\`${bMinusA.netGainCount}\` | **EXTRA_RECALL（两者皆过但 B 额外召回）**：\`${bMinusA.extraRecallCount}\` | **NEW_FALSE_POSITIVE（新增误触发）**：\`${bMinusA.newFalsePositiveCount}\` | **REGRESSION（B 回退）**：\`${bMinusA.regressionCount}\``,
		);
		md.push(
			`- **额外代价**：RSS 增量 \`+${mB.rssDeltaMB} MB\`（真实 pi 进程 completions \`+${round(compB.vmRssMB - compA.vmRssMB)} MB\` / responses \`+${round(respB.vmRssMB - respA.vmRssMB)} MB\`），进程内 \`loadMs=${mB.loadMs} ms\`、\`indexMs=${mB.indexMs} ms\`。`,
		);
		md.push("");
		if (bMinusA.diffSamples.length > 0) {
			md.push("| 样本 ID | 分类 | 归因 | Treatment A (full / nameOnly) | Treatment B (full / nameOnly) | B 新增技能 | 语义 top-1 (分数/margin) |");
			md.push("|---|---|---|---|---|---|---|");
			for (const row of bMinusA.diffSamples) {
				md.push(
					`| \`${row.id}\` | ${row.category} | **${row.deltaTag}** | ${formatList(row.aInjected.full)} / ${formatList(row.aInjected.nameOnly)} | ${formatList(row.bInjected.full)} / ${formatList(row.bInjected.nameOnly)} | ${formatList(row.addedByB)} | ${escapeCell(formatSemanticSummary(row.semanticPerClause))} |`,
				);
			}
			md.push("");
		}

		// Section 5: Traces
		md.push("## 5. 逐轮干预轨迹（Trace）");
		md.push("");
		md.push("### 5.1 真实 pi 8 轮 RPC 会话轨迹（Treatment A vs B，completions）");
		md.push("");
		md.push("| 轮次 | ID | 清洗子句 | L1/L2 (B) | 语义准入 (B) | 去重过滤 (B) | A 线缆注入 | B 线缆注入 | Wire 一致 |");
		md.push("|---:|---|---|---|---|---|---|---|:---:|");
		for (let i = 0; i < compB.turns.length; i += 1) {
			const tA = compA.turns[i];
			const tB = compB.turns[i];
			const trB = tB.trace;
			const l1l2 = trB
				? `L1:[${formatList(trB.l1Hits.map((h) => h.name))}] L2:[${formatList(trB.l2Hits.map((h) => h.name))}]`
				: "-";
			const sem = trB
				? formatList(trB.semanticAdmitted.map((h) => `${h.name}(${h.score})`))
				: "-";
			const dedupe = trB
				? `full:[${formatList(trB.dedupe.filteredAsSentFull)}] no:[${formatList(trB.dedupe.filteredAsSentNameOnly)}] upg:[${formatList(trB.dedupe.upgradedFromNameOnly)}]`
				: "-";
			const injA = `${formatList(tA.wireInjected.full)} / ${formatList(tA.wireInjected.nameOnly)}`;
			const injB = `${formatList(tB.wireInjected.full)} / ${formatList(tB.wireInjected.nameOnly)}`;
			md.push(
				`| ${tB.turn} | \`${tB.id}\` | ${escapeCell(formatList(trB?.clauses))} | ${escapeCell(l1l2)} | ${escapeCell(sem)} | ${escapeCell(dedupe)} | ${escapeCell(injA)} | ${escapeCell(injB)} | ${tA.wireMatch && tB.wireMatch ? "✓" : "✗"} |`,
			);
		}
		md.push("");

		md.push("### 5.2 降级与超时探针轨迹");
		md.push("");
		md.push("| 探针 | 状态 | 告警数 | 词法注入 / 降级结果 |");
		md.push("|---|:---:|---:|---|");
		const inv = abReport.degradeProbes.invalidModelDir;
		const tmo = abReport.degradeProbes.syntheticLoadTimeout;
		md.push(
			`| \`${inv.id}\` | ${inv.pass ? "PASS" : "FAIL"} | ${inv.warningCount} | T1(${inv.turn1Prompt})→[${formatList(inv.turn1WireInjected.full)}]; T2(${inv.turn2Prompt})→[${formatList(inv.turn2WireInjected.full)}]; deferred=${inv.hasDeferredSection} |`,
		);
		md.push(
			`| \`${tmo.id}\` | ${tmo.pass ? "PASS" : "FAIL"} | ${tmo.warningCount} | state=${tmo.semanticState}, reason=${tmo.degradeReason}, injected=[${formatList(tmo.injected.full)}] |`,
		);
		md.push("");

		md.push("### 5.3 管理命令发布探针（`/skills setting` & `/skills reset`，全量 ECC）");
		md.push("");
		if (abReport.managementProbes) {
			const p1 = abReport.managementProbes.settingDisabledEscapeAndWire;
			const p2 = abReport.managementProbes.settingCorruptConfigFailFast;
			const p3 = abReport.managementProbes.resetFullEccBatchAndWire;
			md.push("| 探针 | 状态 | 关键证据 |");
			md.push("|---|:---:|---|");
			md.push(
				`| \`${p1.id}\` | ${p1.pass ? "PASS" : "FAIL"} | lines=${p1.listLines}/14, unknownKeyPreserved=${p1.unknownKeyPreserved}, blockedReset=${p1.blockedResetClean}, clampedMax=${p1.clampedMaxSearchResults}, wire=${p1.wireDefaultCount}/${p1.wireDeferredCount} (expected ${p1.expectedDeferredCount} deferred), stdoutEmpty=${p1.cliStdoutEmpty} |`,
			);
			md.push(
				`| \`${p2.id}\` | ${p2.pass ? "PASS" : "FAIL"} | jsonError=${p2.hasJsonError}, repairGuidance=${p2.hasRepairGuidance}, suppressedDefaults=${p2.suppressedDefaults}, fileUnchanged=${p2.fileUnchanged}, stdoutEmpty=${p2.cliStdoutEmpty} |`,
			);
			md.push(
				`| \`${p3.id}\` | ${p3.pass ? "PASS" : "FAIL"} | visible=${p3.visibleCount}, defer=${p3.resetDeferredMs}ms, default=${p3.resetDefaultMs}ms, allDeferredSys=${p3.allDeferredSystemBytes}B, wireDefer=${p3.wireDeferredCount}, wireDefault=${p3.wireDefaultCount}, histPreserved=${p3.historicalPinPreserved}, usagePreserved=${p3.usagePreserved}, overflowWarn=${p3.overflowWarningEmitted}, stdoutEmpty=${p3.cliStdoutEmpty} |`,
			);
			md.push("");
		}

		md.push("### 5.4 全量 57 样本 A/B 轨迹表");
		md.push("");
		md.push("| ID | 分类 | 输入摘要 | L1/L2 | 语义 top-1/margin | A 注入 (F / N) | B 注入 (F / N) | A/B | B−A | 降级 |");
		md.push("|---|---|---|---|---|---|---|:---:|---|---|");
		for (const row of abReport.corpus.deltaRows) {
			const l1l2 = `L1:${formatList(row.l1Hits.map((h) => h.name))} L2:${formatList(row.l2Hits.map((h) => h.name))}`;
			const aInj = `${formatList(row.aInjected.full)} / ${formatList(row.aInjected.nameOnly)}`;
			const bInj = `${formatList(row.bInjected.full)} / ${formatList(row.bInjected.nameOnly)}`;
			md.push(
				`| \`${row.id}\` | ${row.category} | ${escapeCell(formatShortPrompt(row.prompt, 40))} | ${escapeCell(l1l2)} | ${escapeCell(formatSemanticSummary(row.semanticPerClause))} | ${escapeCell(aInj)} | ${escapeCell(bInj)} | ${row.passA ? "✓" : "✗"}/${row.passB ? "✓" : "✗"} | ${row.deltaTag} | ${row.degradeReason} |`,
			);
		}
		md.push("");
	}

	const jsonPath = join(OUT_DIR, "intervention-audit.json");
	const mdPath = join(OUT_DIR, "intervention-audit.md");
	writeFileSync(jsonPath, JSON.stringify(audit, null, 2), "utf8");
	writeFileSync(mdPath, `${md.join("\n")}\n`, "utf8");

	const headlineRow = eccComparisons.find((r) => r.label.includes("completions / Treatment B (separate)"));
	console.log("=== Intervention Audit Summary ===");
	console.log(`Verdict          : ${audit.ok ? "PASS" : "FAIL"}`);
	if (headlineRow) {
		console.log(
			`Context slimming : ${eccTotal} ECC system ${headlineRow.baselineSystemBytes}B -> ${headlineRow.armSystemBytes}B (-${headlineRow.systemSavedPct}%, -${headlineRow.systemSavedEstTokens} est. tok); net request -${headlineRow.requestSavedPct}%`,
		);
	}
	console.log(
		`Prefix stability : ${prefixStability.totalTransitions} transitions, ${prefixStability.unexpectedBreaks} unexpected breaks (${prefixStability.expectedBoundaries} expected boundaries)`,
	);
	console.log(`Zero side-effects: ${zeroSideEffects.passedCount}/${zeroSideEffects.totalCount} passed`);
	if (abReport) {
		const sA = abReport.corpus.summaryA;
		const sB = abReport.corpus.summaryB;
		const bm = abReport.corpus.bMinusA;
		console.log(
			`Management probes: ${managementProbesPassed}/3 passed (behavior mgmt/host=${managementBehaviorPassed}/${managementScenarioNeedles.length})`,
		);
		console.log(
			`A/B (57 samples) : A=${sA.totalPassed}/${sA.totalCount} (FP=${sA.falsePositiveCount}) vs B=${sB.totalPassed}/${sB.totalCount} (FP=${sB.falsePositiveCount}) | NET_GAIN=${bm.netGainCount}, EXTRA_RECALL=${bm.extraRecallCount}, NEW_FP=${bm.newFalsePositiveCount}`,
		);
		console.log(
			`Semantic cost    : loadMs=${abReport.inProcessMetrics.treatmentB.loadMs}ms, indexMs=${abReport.inProcessMetrics.treatmentB.indexMs}ms, rssDelta=+${abReport.inProcessMetrics.treatmentB.rssDeltaMB}MB`,
		);
	}
	console.log(`JSON report      : ${jsonPath}`);
	console.log(`Markdown report  : ${mdPath}`);
	console.log(`Sources scanned  : behavior=${basename(BEHAVIOR_CAPTURE_DIR)}, ab=${basename(AB_CAPTURE_DIR)}`);

	if (!audit.ok) process.exitCode = 1;
}

main();
