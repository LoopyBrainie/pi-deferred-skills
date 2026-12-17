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
			const match = url.pathname.match(/^\/r\/([^/]+)\/v1\/chat\/completions$/);
			if (!match) {
				return new Response("not found", { status: 404 });
			}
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
			return streamResponse(planned);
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