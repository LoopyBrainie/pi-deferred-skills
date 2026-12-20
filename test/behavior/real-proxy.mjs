import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Recording reverse proxy for an opt-in real-provider smoke test.
 *
 * pi talks to this local provider endpoint with a placeholder key. The proxy
 * reads the real key from a Podman secret mount and injects it into either the
 * upstream Authorization header (bearer) or x-api-key header (Anthropic).
 * Inbound auth headers are stripped first. Request bodies are captured
 * byte-for-byte; headers and the key are never written to disk or printed.
 */
export function startRecordingProxy({
	upstreamBaseUrl,
	secretPath,
	captureDir,
	authMode = "bearer",
}) {
	mkdirSync(captureDir, { recursive: true });

	function readSecret() {
		const value = readFileSync(secretPath, "utf8").trim();
		if (!value) throw new Error("secret file is empty");
		return value;
	}

	const runs = new Map();
	const upstreamRoot = upstreamBaseUrl.replace(/\/+$/, "");
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const match = url.pathname.match(/^\/r\/([^/]+)(\/.*)$/);
			if (!match) return new Response("not found", { status: 404 });
			const runId = decodeURIComponent(match[1]);
			const run = runs.get(runId);
			if (!run) return new Response(`unknown run ${runId}`, { status: 404 });

			const raw = await request.text();
			const index = run.requests.length;
			const capturePath = join(captureDir, `${runId}-request-${index + 1}.json`);
			writeFileSync(capturePath, raw, "utf8");
			run.requests.push({ raw, capturePath, status: undefined });

			let apiKey;
			try {
				apiKey = readSecret();
			} catch {
				run.requests[index].status = 500;
				return new Response("secret unavailable", { status: 500 });
			}

			let suffix = match[2];
			if (suffix.startsWith("/v1")) suffix = suffix.slice(3);
			if (!suffix.startsWith("/")) suffix = `/${suffix}`;
			const target = `${upstreamRoot}${suffix}`;

			const headers = new Headers();
			for (const [name, value] of request.headers) {
				const lower = name.toLowerCase();
				if (
					lower === "host" ||
					lower === "content-length" ||
					lower === "authorization" ||
					lower === "connection" ||
					lower === "accept-encoding"
				) {
					continue;
				}
				headers.set(name, value);
			}
			if (authMode === "x-api-key") {
				headers.set("x-api-key", apiKey);
			} else {
				headers.set("authorization", `Bearer ${apiKey}`);
			}
			headers.set("accept", "text/event-stream");
			headers.set("content-type", "application/json");

			let upstream;
			try {
				upstream = await fetch(target, {
					method: "POST",
					headers,
					body: raw,
				});
			} catch {
				run.requests[index].status = 502;
				return new Response("upstream request failed", { status: 502 });
			}
			run.requests[index].status = upstream.status;

			const responseHeaders = new Headers();
			const contentType = upstream.headers.get("content-type");
			if (contentType) responseHeaders.set("content-type", contentType);
			return new Response(upstream.body, {
				status: upstream.status,
				headers: responseHeaders,
			});
		},
	});

	return {
		port: server.port,
		registerRun(runId) {
			const run = { requests: [] };
			runs.set(runId, run);
			return run;
		},
		stop() {
			server.stop(true);
		},
	};
}