import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A deterministic OpenAI-compatible streaming provider for behavior tests.
 *
 * Each pi invocation gets its own URL prefix (`/r/<runId>/v1`) and its own
 * capture files. The raw request body is written before any response is
 * produced, so assertions compare exactly what pi sent to a real provider.
 */
export function startStubServer(captureDir) {
	const runs = new Map();
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const match = url.pathname.match(
				/^\/r\/([^/]+)\/v1\/(chat\/completions|responses)$/,
			);
			if (!match) {
				return new Response("not found", { status: 404 });
			}
			const protocol = match[2];
			const runId = decodeURIComponent(match[1]);
			const run = runs.get(runId);
			if (!run) {
				return new Response(`unknown run ${runId}`, { status: 404 });
			}

			const raw = await request.text();
			const index = run.requests.length;
			const capturePath = join(captureDir, `${runId}-request-${index + 1}.json`);
			writeFileSync(capturePath, raw, "utf8");
			run.requests.push({ raw, capturePath });

			const planned = run.plan[index] ?? { type: "text", text: "STUB_DONE" };
			return protocol === "responses"
				? streamResponsesResponse(planned)
				: streamResponse(planned);
		},
	});

	return {
		port: server.port,
		registerRun(runId, plan) {
			const run = { plan, requests: [] };
			runs.set(runId, run);
			return run;
		},
		stop() {
			server.stop(true);
		},
	};
}

function streamResponse(planned) {
	const base = {
		id: "chatcmpl-stub",
		object: "chat.completion.chunk",
		created: 1,
		model: "stub-model",
	};
	const chunks = [];

	if (planned.type === "tool") {
		chunks.push({
			...base,
			choices: [
				{
					index: 0,
					delta: {
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: planned.id ?? "call_stub_1",
								type: "function",
								function: {
									name: planned.name,
									arguments: JSON.stringify(planned.args ?? {}),
								},
							},
						],
					},
					finish_reason: null,
				},
			],
		});
		chunks.push({
			...base,
			choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
		});
	} else {
		chunks.push({
			...base,
			choices: [
				{
					index: 0,
					delta: { role: "assistant", content: planned.text ?? "STUB_DONE" },
					finish_reason: null,
				},
			],
		});
		chunks.push({
			...base,
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
		});
	}

	const body =
		chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") +
		"data: [DONE]\n\n";

	return new Response(body, {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache",
		},
	});
}

function sseFrame(type, payload) {
	return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

function responsesUsage() {
	return {
		input_tokens: 10,
		input_tokens_details: { cached_tokens: 0 },
		output_tokens: 5,
		output_tokens_details: { reasoning_tokens: 0 },
		total_tokens: 15,
	};
}

function streamResponsesResponse(planned) {
	const model = "stub-model";
	const created = {
		id: "resp_stub_1",
		object: "response",
		created_at: 1,
		status: "in_progress",
		model,
		output: [],
	};
	const usage = responsesUsage();
	const frames = [];

	if (planned.type === "tool") {
		const callId = planned.id ?? "call_stub_1";
		const args = JSON.stringify(planned.args ?? {});
		const addedItem = {
			id: "fc_stub_1",
			type: "function_call",
			call_id: callId,
			name: planned.name,
			arguments: "",
			status: "in_progress",
		};
		const doneItem = {
			id: "fc_stub_1",
			type: "function_call",
			call_id: callId,
			name: planned.name,
			arguments: args,
			status: "completed",
		};
		frames.push(sseFrame("response.created", { response: created }));
		frames.push(
			sseFrame("response.output_item.added", { output_index: 0, item: addedItem }),
		);
		frames.push(
			sseFrame("response.function_call_arguments.delta", {
				output_index: 0,
				item_id: "fc_stub_1",
				delta: args,
			}),
		);
		frames.push(
			sseFrame("response.output_item.done", { output_index: 0, item: doneItem }),
		);
		frames.push(
			sseFrame("response.completed", {
				response: {
					...created,
					status: "completed",
					output: [doneItem],
					usage,
				},
			}),
		);
	} else {
		const text = planned.text ?? "STUB_DONE";
		const addedItem = {
			id: "msg_stub_1",
			type: "message",
			role: "assistant",
			status: "in_progress",
			content: [],
		};
		const doneItem = {
			id: "msg_stub_1",
			type: "message",
			role: "assistant",
			status: "completed",
			content: [{ type: "output_text", text, annotations: [] }],
		};
		frames.push(sseFrame("response.created", { response: created }));
		frames.push(
			sseFrame("response.output_item.added", { output_index: 0, item: addedItem }),
		);
		frames.push(
			sseFrame("response.output_text.delta", {
				output_index: 0,
				item_id: "msg_stub_1",
				content_index: 0,
				delta: text,
			}),
		);
		frames.push(
			sseFrame("response.output_item.done", { output_index: 0, item: doneItem }),
		);
		frames.push(
			sseFrame("response.completed", {
				response: {
					...created,
					status: "completed",
					output: [doneItem],
					usage,
				},
			}),
		);
	}

	return new Response(frames.join(""), {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache",
		},
	});
}
