import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { complete } from "@earendil-works/pi-ai/compat";
import { startRecordingProxy } from "./real-proxy.mjs";

const REPORT_PATH = process.env.REPORT_PATH ?? "/tmp/pi-anthropic-payload-report.json";
const CAPTURE_DIR = process.env.CAPTURE_DIR ?? "/tmp/pi-anthropic-payload-captures";
const secretPath = process.env.ANTHROPIC_SECRET_PATH ?? "";
const mode = secretPath ? "live" : "stub";
const UPDATE_TEXT = [
	"<system-availability-update>",
	"  <skill>",
	"    <name>gamma</name>",
	"    <description>Run database migrations against a local database.</description>",
	"    <location>/skills/gamma/SKILL.md</location>",
	"  </skill>",
	"</system-availability-update>",
].join("\n");

mkdirSync(CAPTURE_DIR, { recursive: true });

function sseFrame(type, payload) {
	return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

function anthropicTextResponse(text) {
	return [
		sseFrame("message_start", {
			message: {
				id: "msg_stub_1",
				type: "message",
				role: "assistant",
				model: "stub-anthropic",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 10, output_tokens: 0 },
			},
		}),
		sseFrame("content_block_start", {
			index: 0,
			content_block: { type: "text", text: "" },
		}),
		sseFrame("content_block_delta", {
			index: 0,
			delta: { type: "text_delta", text },
		}),
		sseFrame("content_block_stop", { index: 0 }),
		sseFrame("message_delta", {
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 5 },
		}),
		sseFrame("message_stop", {}),
	].join("");
}

function anthropicToolResponse() {
	return [
		sseFrame("message_start", {
			message: {
				id: "msg_stub_1",
				type: "message",
				role: "assistant",
				model: "stub-anthropic",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 10, output_tokens: 0 },
			},
		}),
		sseFrame("content_block_start", {
			index: 0,
			content_block: { type: "tool_use", id: "toolu_stub_1", name: "read", input: {} },
		}),
		sseFrame("content_block_delta", {
			index: 0,
			delta: { type: "input_json_delta", partial_json: '{"path":"/tmp/x"}' },
		}),
		sseFrame("content_block_stop", { index: 0 }),
		sseFrame("message_delta", {
			delta: { stop_reason: "tool_use", stop_sequence: null },
			usage: { output_tokens: 5 },
		}),
		sseFrame("message_stop", {}),
	].join("");
}

function startAnthropicStub(plan) {
	const requests = [];
	const queue = [...plan];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			if (url.pathname !== "/v1/messages") {
				return new Response("not found", { status: 404 });
			}
			const raw = await request.text();
			const index = requests.length;
			requests.push({ raw, status: 200 });
			writeFileSync(
				join(CAPTURE_DIR, `anthropic-stub-request-${index + 1}.json`),
				raw,
				"utf8",
			);
			const next = queue.shift() ?? { type: "text", text: "STUB_ANTHROPIC_OK" };
			const body =
				next.type === "tool"
					? anthropicToolResponse()
					: anthropicTextResponse(next.text ?? "STUB_ANTHROPIC_OK");
			return new Response(body, {
				status: 200,
				headers: {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache",
				},
			});
		},
	});
	return {
		port: server.port,
		requests,
		stop() {
			server.stop(true);
		},
	};
}

function stripCacheControl(value) {
	if (Array.isArray(value)) return value.map(stripCacheControl);
	if (value && typeof value === "object") {
		const out = {};
		for (const [key, entry] of Object.entries(value)) {
			if (key === "cache_control") continue;
			out[key] = stripCacheControl(entry);
		}
		return out;
	}
	return value;
}

function collectCacheControlPaths(value, path = "$", out = []) {
	if (Array.isArray(value)) {
		value.forEach((entry, index) =>
			collectCacheControlPaths(entry, `${path}[${index}]`, out),
		);
		return out;
	}
	if (value && typeof value === "object") {
		for (const [key, entry] of Object.entries(value)) {
			if (key === "cache_control") {
				out.push(path);
				continue;
			}
			collectCacheControlPaths(entry, `${path}.${key}`, out);
		}
	}
	return out;
}

function findUpdateIndex(body) {
	const messages = Array.isArray(body.messages) ? body.messages : [];
	return messages.findIndex((message) =>
		JSON.stringify(message).includes("<system-availability-update>"),
	);
}

let stopTransport = () => {};
let getRequests = () => [];
let baseUrl = "";

try {
	if (mode === "live") {
		const proxy = startRecordingProxy({
			upstreamBaseUrl: process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com",
			secretPath,
			captureDir: CAPTURE_DIR,
			authMode: "x-api-key",
		});
		const runId = `anthropic-${Date.now()}`;
		const run = proxy.registerRun(runId);
		baseUrl = `http://127.0.0.1:${proxy.port}/r/${runId}`;
		stopTransport = () => proxy.stop();
		getRequests = () =>
			run.requests.map(({ raw, status }) => ({ raw, status }));
	} else {
		const stub = startAnthropicStub([
			{ type: "text", text: "STUB_ANTHROPIC_OK" },
			{ type: "text", text: "STUB_ANTHROPIC_OK" },
			{ type: "tool" },
			{ type: "text", text: "STUB_ANTHROPIC_OK" },
		]);
		baseUrl = `http://127.0.0.1:${stub.port}`;
		stopTransport = () => stub.stop();
		getRequests = () => stub.requests;
	}

	const model = {
		id: "stub-anthropic",
		name: "Stub Anthropic",
		provider: "stub-anthropic",
		api: "anthropic-messages",
		baseUrl,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow: 200000,
		maxTokens: 4096,
		compat: { supportsMidConvoSystemMessages: true },
	};
	const apiKey = mode === "live" ? "proxy-placeholder" : "stub-key";

	let ok = false;
	let suggestion = "keep-excluded";
	let error = null;
	let update = {
		request1Index: -1,
		request2Index: -1,
		normalizedEqual: false,
		cacheControlMoved: false,
	};
	let toolLoopOk = false;
	let exitCode = 1;

	try {
		// Scenario A: cross-turn prefix consistency.
		const firstContext = {
			systemPrompt: "BASE_SYSTEM_PROMPT",
			messages: [
				{ role: "user", content: "first question", timestamp: 1 },
				{ role: "system", content: UPDATE_TEXT, timestamp: 2 },
			],
		};
		const assistant1 = await complete(model, firstContext, { apiKey });
		if (assistant1.errorMessage) throw new Error(assistant1.errorMessage);

		const secondContext = {
			systemPrompt: "BASE_SYSTEM_PROMPT",
			messages: [
				...firstContext.messages,
				assistant1,
				{ role: "user", content: "second question", timestamp: 4 },
			],
		};
		const assistant2 = await complete(model, secondContext, { apiKey });
		if (assistant2.errorMessage) throw new Error(assistant2.errorMessage);

		// Scenario B: tool loop.
		const toolContext = {
			systemPrompt: "BASE_SYSTEM_PROMPT",
			messages: [{ role: "user", content: "read /tmp/x", timestamp: 1 }],
			tools: [
				{
					name: "read",
					description: "Read a file",
					parameters: {
						type: "object",
						properties: { path: { type: "string" } },
						required: ["path"],
					},
				},
			],
		};
		const toolAssistant1 = await complete(model, toolContext, { apiKey });
		if (toolAssistant1.errorMessage) throw new Error(toolAssistant1.errorMessage);
		const toolCall = toolAssistant1.content.find((block) => block.type === "toolCall");
		const toolCallId = toolCall?.id ?? "toolu_stub_1";
		const toolName = toolCall?.name ?? "read";
		const assistantForHistory = toolCall
			? toolAssistant1
			: {
					...toolAssistant1,
					content: [
						{
							type: "toolCall",
							id: toolCallId,
							name: toolName,
							arguments: { path: "/tmp/x" },
						},
					],
					stopReason: "toolUse",
				};
		const toolResult = {
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text: "file contents" }],
			isError: false,
			timestamp: 3,
		};
		const toolContext2 = {
			...toolContext,
			messages: [...toolContext.messages, assistantForHistory, toolResult],
		};
		const toolAssistant2 = await complete(model, toolContext2, { apiKey });
		if (toolAssistant2.errorMessage) throw new Error(toolAssistant2.errorMessage);

		const requests = getRequests();
		const httpOk =
			requests.length >= 4 &&
			requests.every((request) => request.status >= 200 && request.status < 300);
		if (!httpOk) {
			const bad = requests.find(
				(request) => !(request.status >= 200 && request.status < 300),
			);
			throw Object.assign(new Error(`HTTP ${bad?.status ?? "unknown"}`), {
				httpFailure: true,
			});
		}
		const bodies = requests.map((request) => JSON.parse(request.raw));
		const body1 = bodies[0];
		const body2 = bodies[1];
		const index1 = findUpdateIndex(body1);
		const index2 = findUpdateIndex(body2);
		const update1 =
			index1 >= 0 ? stripCacheControl(body1.messages[index1]) : undefined;
		const update2 =
			index2 >= 0 ? stripCacheControl(body2.messages[index2]) : undefined;
		const normalizedEqual =
			index1 >= 0 &&
			index2 >= 0 &&
			JSON.stringify(update1) === JSON.stringify(update2);
		const cacheControlMoved =
			JSON.stringify(collectCacheControlPaths(body1)) !==
			JSON.stringify(collectCacheControlPaths(body2));
		update = {
			request1Index: index1,
			request2Index: index2,
			normalizedEqual,
			cacheControlMoved,
		};
		toolLoopOk =
			requests[2]?.status >= 200 &&
			requests[2]?.status < 300 &&
			requests[3]?.status >= 200 &&
			requests[3]?.status < 300 &&
			!toolAssistant2.errorMessage;
		ok =
			httpOk &&
			index1 >= 0 &&
			index1 === index2 &&
			normalizedEqual &&
			toolLoopOk;
		suggestion = ok ? "add-whitelist" : "keep-excluded";
		exitCode = ok ? 0 : 1;
	} catch (caught) {
		error = caught instanceof Error ? caught.message : String(caught);
		const isHttpFailure = Boolean(caught?.httpFailure);
		const requests = getRequests();
		const badStatus = requests.find(
			(request) => !(request.status >= 200 && request.status < 300),
		)?.status;
		if (isHttpFailure || (badStatus !== undefined && (badStatus < 200 || badStatus >= 300))) {
			exitCode = 2;
		} else if (requests.length < 4) {
			exitCode = 2;
		} else {
			exitCode = 1;
		}
		suggestion = "keep-excluded";
		ok = false;
	}

	const report = {
		ok,
		mode,
		protocol: "anthropic-messages",
		requests: getRequests().length,
		update,
		toolLoopOk,
		suggestion,
		error,
	};
	writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
	console.log(JSON.stringify(report));
	process.exitCode = exitCode;
} catch (caught) {
	const error = caught instanceof Error ? caught.message : String(caught);
	const report = {
		ok: false,
		mode,
		protocol: "anthropic-messages",
		requests: getRequests().length,
		update: {
			request1Index: -1,
			request2Index: -1,
			normalizedEqual: false,
			cacheControlMoved: false,
		},
		toolLoopOk: false,
		suggestion: "keep-excluded",
		error,
	};
	try {
		writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
	} catch {
		// report path may be unwritable; stdout still carries the result
	}
	console.log(JSON.stringify(report));
	process.exitCode = 2;
} finally {
	stopTransport();
}
