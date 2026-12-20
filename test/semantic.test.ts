import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	CompactWordPiece,
	HASH_CHUNK_BYTES,
	MAX_CONSECUTIVE_FAILURES,
	buildPrototypeIndex,
	createSemanticRuntime,
	defaultSemanticLoader,
	embedText,
	parseSafetensorsWeights,
	rankClause,
	resolveModelCandidates,
	sha256Hex as sha256HexAsync,
	validateManifest,
} from "../src/semantic.ts";
import type { SemanticLoadResult, SemanticModel } from "../src/semantic.ts";
import {
	buildSafetensors,
	buildVocabBin,
	createSemanticModelFixture,
	sha256Hex,
} from "./fixtures/semantic-model.ts";

async function loadFixtureModel(dir: string): Promise<SemanticModel> {
	const result = await defaultSemanticLoader.load(dir);
	if (!result.ok) throw new Error(`fixture failed to load: ${result.reason} ${result.detail ?? ""}`);
	return result.model;
}

function deferred<T>() {
	let resolveValue!: (value: T) => void;
	const promise = new Promise<T>((resolve) => {
		resolveValue = resolve;
	});
	return { promise, resolve: resolveValue };
}

describe("CompactWordPiece", () => {
	it("encodes words, subwords and unknown words", () => {
		const fixture = createSemanticModelFixture();
		const vocab = new CompactWordPiece(readFileSync(join(fixture.dir, "vocab.bin")));
		const tokenId = (token: string) => fixture.tokens.indexOf(token);
		expect(vocab.encode("HELLO")).toEqual([tokenId("hello")]);
		expect(vocab.encode("world")).toEqual([tokenId("world")]);
		expect(vocab.encode("playing")).toEqual([tokenId("play"), tokenId("##ing")]);
		expect(vocab.encode("playx")).toEqual([vocab.unkId]);
	});

	it("lowercases, removes control characters and splits punctuation", () => {
		const fixture = createSemanticModelFixture({
			tokens: ["[UNK]", "hello", "world", ",", "!"],
		});
		const vocab = new CompactWordPiece(readFileSync(join(fixture.dir, "vocab.bin")));
		expect(vocab.encode("Hello \u0000World \u0007!")).toEqual(vocab.encode("Hello World !"));
		expect(vocab.encode("hello,")).toEqual([
			vocab.encode("hello")[0],
			fixture.tokens.indexOf(","),
		]);
	});

	it("handles BMP CJK characters and added tokens with longest match", () => {
		const fixture = createSemanticModelFixture({
			tokens: ["[UNK]", "设", "计", "平方", "公里"],
			addedTokens: ["平方公里"],
		});
		const vocab = new CompactWordPiece(readFileSync(join(fixture.dir, "vocab.bin")));
		const design = vocab.encode("设计");
		expect(design).toHaveLength(2);
		expect(design.every((id) => id !== vocab.unkId)).toBe(true);
		const area = vocab.encode("平方公里");
		expect(area).toHaveLength(1);
		expect(area[0]).not.toBe(vocab.unkId);
	});

	it("caps output at maxLength", () => {
		const fixture = createSemanticModelFixture();
		const vocab = new CompactWordPiece(readFileSync(join(fixture.dir, "vocab.bin")));
		expect(vocab.encode("hello world hello world", 2)).toEqual(vocab.encode("hello world").slice(0, 2));
		expect(vocab.encode("hello", 0)).toEqual([]);
	});

	it("rejects corrupted magic, version, offsets and hash table bounds", () => {
		const built = buildVocabBin(["[UNK]", "hello"]);
		const badMagic = Buffer.from(built.buffer);
		badMagic.write("NOPE", 0, "ascii");
		expect(() => new CompactWordPiece(badMagic)).toThrow(/magic/);

		const badVersion = Buffer.from(built.buffer);
		badVersion.writeUInt32LE(2, 4);
		expect(() => new CompactWordPiece(badVersion)).toThrow(/version/);

		const badOffsetsPos = Buffer.from(built.buffer);
		badOffsetsPos.writeUInt32LE(badOffsetsPos.byteLength, 28);
		expect(() => new CompactWordPiece(badOffsetsPos)).toThrow(/bounds/);

		const badTable = Buffer.from(built.buffer);
		const tablePos = badTable.readUInt32LE(40);
		badTable.writeUInt32LE(built.numTokens + 5, tablePos);
		expect(() => new CompactWordPiece(badTable)).toThrow(/hash table/);
	});
});

describe("manifest and safetensors validation", () => {
	it("loads a tiny fixture whose shape is tokenCount × dim", async () => {
		const fixture = createSemanticModelFixture({ dim: 8 });
		expect(fixture.rows).toBe(fixture.tokenCount);
		expect(fixture.dim).toBe(8);
		expect(fixture.rows).not.toBe(250000);
		expect(fixture.dim).not.toBe(256);
		const result = await defaultSemanticLoader.load(fixture.dir);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.model.rows).toBe(fixture.tokenCount);
			expect(result.model.dim).toBe(8);
			expect(result.model.vocab.numTokens).toBe(fixture.tokenCount);
		}
	});

	it("references the weight data without copying it", () => {
		const data = new Int8Array([1, 2, 3, 4, 5, 6]);
		const built = buildSafetensors(2, 3, data);
		const parsed = parseSafetensorsWeights(built.buffer, 2, 3);
		expect(parsed.table.buffer).toBe(built.buffer.buffer);
		expect(Array.from(parsed.table)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it("rejects a wrong dtype", async () => {
		const fixture = createSemanticModelFixture({ dtype: "F32" });
		const result = await defaultSemanticLoader.load(fixture.dir);
		expect(result).toMatchObject({ ok: false, reason: "safetensors-invalid" });
	});

	it("rejects shape[0] mismatch and shape[1] mismatch", async () => {
		const rowsFixture = createSemanticModelFixture();
		writeFileSync(
			join(rowsFixture.dir, "model.safetensors"),
			buildSafetensors(rowsFixture.rows + 1, rowsFixture.dim, new Int8Array(rowsFixture.rows * rowsFixture.dim)).buffer,
		);
		const dimFixture = createSemanticModelFixture();
		writeFileSync(
			join(dimFixture.dir, "model.safetensors"),
			buildSafetensors(dimFixture.rows, dimFixture.dim + 1, new Int8Array(dimFixture.rows * dimFixture.dim)).buffer,
		);
		for (const fixture of [rowsFixture, dimFixture]) {
			const manifestPath = join(fixture.dir, "manifest.json");
			const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
				files: Record<string, { bytes: number; sha256: string }>;
			};
			const model = readFileSync(join(fixture.dir, "model.safetensors"));
			manifest.files["model.safetensors"] = { bytes: model.byteLength, sha256: sha256Hex(model) };
			writeFileSync(manifestPath, JSON.stringify(manifest));
			const result = await defaultSemanticLoader.load(fixture.dir);
			expect(result).toMatchObject({ ok: false, reason: "safetensors-invalid" });
		}
	});

	it("rejects invalid rows, dim, maxLength, schemaVersion and tokenizer", () => {
		const base = createSemanticModelFixture().manifest;
		const mutate = (patch: Record<string, unknown>) => validateManifest({ ...base, ...patch });
		expect(mutate({ rows: 0 })).toBeUndefined();
		expect(mutate({ rows: 1.5 })).toBeUndefined();
		expect(mutate({ dim: 0 })).toBeUndefined();
		expect(mutate({ dim: -1 })).toBeUndefined();
		expect(mutate({ maxLength: 0 })).toBeUndefined();
		expect(mutate({ schemaVersion: 2 })).toBeUndefined();
		expect(mutate({ tokenizer: "wordpiece-json" })).toBeUndefined();
		expect(mutate({ modelId: "" })).toBeUndefined();
		expect(mutate({ files: { "model.safetensors": base.files["model.safetensors"] } })).toBeUndefined();
		expect(
			mutate({
				files: {
					...base.files,
					"vocab.bin": { bytes: base.files["vocab.bin"]?.bytes ?? 0, sha256: "short" },
				},
			}),
		).toBeUndefined();
	});

	it("rejects a manifest whose rows disagree with the vocabulary", async () => {
		const fixture = createSemanticModelFixture();
		const manifestPath = join(fixture.dir, "manifest.json");
		const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
			rows: number;
		};
		manifest.rows += 1;
		writeFileSync(manifestPath, JSON.stringify(manifest));
		const result = await defaultSemanticLoader.load(fixture.dir);
		expect(result).toMatchObject({ ok: false, reason: "manifest-invalid" });
	});

	it("rejects out-of-range data offsets and short data", () => {
		const data = new Int8Array(4);
		const outOfBounds = buildSafetensors(2, 2, data, { offsets: [0, 999] });
		expect(() => parseSafetensorsWeights(outOfBounds.buffer, 2, 2)).toThrow(/exceed/);
		const negative = buildSafetensors(2, 2, data, { offsets: [-1, 4] });
		expect(() => parseSafetensorsWeights(negative.buffer, 2, 2)).toThrow(/invalid/);
		const short = buildSafetensors(2, 2, new Int8Array(3));
		expect(() => parseSafetensorsWeights(short.buffer, 2, 2)).toThrow(/shorter/);
		const truncated = Buffer.from(buildSafetensors(2, 2, data).buffer.subarray(0, 10));
		expect(() => parseSafetensorsWeights(truncated, 2, 2)).toThrow();
	});

	it("rejects byte-count and SHA-256 mismatches", async () => {
		const sizeFixture = createSemanticModelFixture();
		writeFileSync(join(sizeFixture.dir, "model.safetensors"), Buffer.from([1, 2, 3]));
		expect(await defaultSemanticLoader.load(sizeFixture.dir)).toMatchObject({
			ok: false,
			reason: "hash-mismatch",
		});

		const hashFixture = createSemanticModelFixture();
		const path = join(hashFixture.dir, "vocab.bin");
		const bytes = readFileSync(path);
		bytes[bytes.byteLength - 1] = (bytes[bytes.byteLength - 1] ?? 0) ^ 0xff;
		writeFileSync(path, bytes);
		expect(await defaultSemanticLoader.load(hashFixture.dir)).toMatchObject({
			ok: false,
			reason: "hash-mismatch",
		});
	});
});

describe("asset hashing", () => {
	it("computes SHA-256 in chunks without blocking event-loop timers", async () => {
		const data = Buffer.alloc(HASH_CHUNK_BYTES * 3 + 123, 0x5a);
		let timerFired = false;
		const timer = setTimeout(() => {
			timerFired = true;
		}, 0);
		const digest = await sha256HexAsync(data);
		clearTimeout(timer);
		expect(digest).toBe(createHash("sha256").update(data).digest("hex"));
		expect(timerFired).toBe(true);
	});
});

describe("model resolution", () => {
	it("uses only an explicit absolute or relative modelDir when configured", () => {
		const fixture = createSemanticModelFixture();
		const packageManifest = join(fixture.dir, "manifest.json");
		const relative = resolveModelCandidates({
			modelDir: "models/blink",
			cwd: "/work/session",
			resolvePackageManifest: () => packageManifest,
		});
		expect(relative).toEqual([{ dir: "/work/session/models/blink", source: "model-dir" }]);
		const absolute = resolveModelCandidates({
			modelDir: fixture.dir,
			cwd: "/work/session",
			resolvePackageManifest: () => packageManifest,
		});
		expect(absolute).toEqual([{ dir: fixture.dir, source: "model-dir" }]);
	});

	it("uses the package when modelDir is null and omits a missing package", () => {
		const fixture = createSemanticModelFixture();
		const packageManifest = join(fixture.dir, "manifest.json");
		expect(
			resolveModelCandidates({
				modelDir: null,
				cwd: "/work",
				resolvePackageManifest: () => packageManifest,
			}),
		).toEqual([{ dir: fixture.dir, source: "package" }]);
		expect(
			resolveModelCandidates({
				modelDir: null,
				cwd: "/work",
				resolvePackageManifest: () => undefined,
			}),
		).toEqual([]);
		expect(
			resolveModelCandidates({
				modelDir: null,
				cwd: "/work",
				resolvePackageManifest: () => {
					throw new Error("not installed");
				},
			}),
		).toEqual([]);
	});
});

describe("embedText, prototype index and ranking", () => {
	it("normalizes the mean token row and rejects empty or zero vectors", async () => {
		const fixture = createSemanticModelFixture();
		const model = await loadFixtureModel(fixture.dir);
		const vector = embedText(model, "zephyr forecast");
		expect(vector).toBeDefined();
		expect(vector?.[0]).toBeCloseTo(1, 5);
		expect(embedText(model, "")).toBeUndefined();
		expect(embedText(model, "totallyunknownword")).toBeUndefined();
		// `hello` exists in the vocabulary but has an all-zero row.
		expect(embedText(model, "hello")).toBeUndefined();
		const vectorValue = vector as Float32Array;
		const norm = Math.sqrt(Array.from(vectorValue).reduce((sum, value) => sum + value * value, 0));
		expect(norm).toBeCloseTo(1, 5);
	});

	it("takes the max of the name and description prototypes and sorts deterministically", async () => {
		const fixture = createSemanticModelFixture({
			dim: 2,
			tokens: ["[UNK]", "query", "namea", "desca", "nameb", "descb"],
			vectors: {
				query: [127, 0],
				namea: [0, 127],
				desca: [127, 0],
				nameb: [127, 127],
				descb: [127, 127],
			},
		});
		const model = await loadFixtureModel(fixture.dir);
		const index = buildPrototypeIndex(model, [
			{ name: "nameb", description: "descb" },
			{ name: "namea", description: "desca" },
		]);
		expect(index.skillNames).toEqual(["namea", "nameb"]);
		const rankings = rankClause(model, index, "query");
		expect(rankings.map((entry) => entry.name)).toEqual(["namea", "nameb"]);
		expect(rankings[0]?.score).toBeCloseTo(1, 2);
		expect(rankings[1]?.score).toBeCloseTo(Math.SQRT1_2, 2);
		expect(rankClause(model, index, "totallyunknownword")).toEqual([]);
	});

	it("does not let a zero-vector prototype pollute results", async () => {
		const fixture = createSemanticModelFixture();
		const model = await loadFixtureModel(fixture.dir);
		const index = buildPrototypeIndex(model, [
			{ name: "atlas", description: "Atmospheric meteorology analysis." },
			{ name: "hello", description: "world" },
		]);
		const rankings = rankClause(model, index, "zephyr forecast");
		expect(rankings.map((entry) => entry.name)).toEqual(["atlas"]);
	});
});

describe("semantic runtime", () => {
	const entries = [
		{ name: "atlas", description: "Atmospheric meteorology analysis." },
		{ name: "hello", description: "world" },
	];

	it("loads in the background and evaluates ready rankings", async () => {
		const fixture = createSemanticModelFixture();
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({ modelDir: fixture.dir, warnOnceByKey });
		const first = runtime.start("/work");
		expect(runtime.getState()).toBe("loading");
		const second = runtime.start("/work");
		expect(second).toBe(first);
		await first;
		expect(runtime.getState()).toBe("ready");
		expect(runtime.getReason()).toBeUndefined();
		const rankings = await runtime.evaluate(["zephyr forecast"], entries, "/work");
		expect(rankings[0]?.[0]?.name).toBe("atlas");
		expect(rankings[0]?.[0]?.score).toBeCloseTo(1, 2);
		expect(warnOnceByKey).not.toHaveBeenCalled();
	});

	it("starts lazily from idle when evaluate is called without session_start", async () => {
		const fixture = createSemanticModelFixture();
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({ modelDir: fixture.dir, warnOnceByKey });
		expect(runtime.getState()).toBe("idle");
		const rankings = await runtime.evaluate(
			["zephyr forecast", "totallyunknownword"],
			entries,
			"/work",
		);
		expect(runtime.getState()).toBe("ready");
		expect(rankings[0]?.[0]?.name).toBe("atlas");
		expect(rankings[1]).toEqual([]);
		expect(warnOnceByKey).not.toHaveBeenCalled();
	});

	it("does not fall back to the package when an explicit modelDir fails", async () => {
		const fixture = createSemanticModelFixture();
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({
			modelDir: "/definitely/missing/model",
			warnOnceByKey,
			resolvePackageManifest: () => join(fixture.dir, "manifest.json"),
		});
		await runtime.start("/work");
		expect(runtime.getState()).toBe("failed");
		expect(runtime.getReason()).toBe("model-dir-invalid");
		expect(await runtime.evaluate(["zephyr forecast"], entries, "/work")).toEqual([[]]);
		expect(warnOnceByKey).toHaveBeenCalledTimes(1);
		expect(warnOnceByKey.mock.calls[0]?.[0]).toBe("semantic-model-unavailable");
		expect(warnOnceByKey.mock.calls[0]?.[1]).toContain("model-dir-invalid");
	});

	it("stays silent when no modelDir is set and the package is absent", async () => {
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({
			modelDir: null,
			warnOnceByKey,
			resolvePackageManifest: () => undefined,
		});
		await runtime.start("/work");
		expect(runtime.getState()).toBe("failed");
		expect(runtime.getReason()).toBe("not-installed");
		expect(await runtime.evaluate(["query"], entries, "/work")).toEqual([[]]);
		expect(warnOnceByKey).not.toHaveBeenCalled();
	});

	it("fails with hash-mismatch and warns once", async () => {
		const fixture = createSemanticModelFixture();
		const vocabPath = join(fixture.dir, "vocab.bin");
		const bytes = readFileSync(vocabPath);
		bytes[0] = (bytes[0] ?? 0) ^ 0xff;
		writeFileSync(vocabPath, bytes);
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({ modelDir: fixture.dir, warnOnceByKey });
		await runtime.start("/work");
		expect(runtime.getState()).toBe("failed");
		expect(runtime.getReason()).toBe("hash-mismatch");
		expect(warnOnceByKey).toHaveBeenCalledTimes(1);
	});

	it("recovers to ready when a late load succeeds after the breaker opens", async () => {
		const fixture = createSemanticModelFixture();
		const model = await loadFixtureModel(fixture.dir);
		const load = deferred<SemanticLoadResult>();
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({
			modelDir: fixture.dir,
			warnOnceByKey,
			timeoutMs: 5,
			maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES,
			loader: { load: () => load.promise },
		});
		const started = runtime.start("/work");
		for (let attempt = 1; attempt < MAX_CONSECUTIVE_FAILURES; attempt += 1) {
			expect(await runtime.evaluate(["zephyr forecast"], entries, "/work")).toEqual([[]]);
			expect(runtime.getState()).toBe("loading");
			expect(warnOnceByKey).not.toHaveBeenCalled();
		}
		expect(await runtime.evaluate(["zephyr forecast"], entries, "/work")).toEqual([[]]);
		expect(runtime.getState()).toBe("failed");
		expect(runtime.getReason()).toBe("load-timeout");
		expect(warnOnceByKey).toHaveBeenCalledTimes(1);
		expect(warnOnceByKey.mock.calls[0]?.[0]).toBe("semantic-model-unavailable");
		load.resolve({ ok: true, model });
		await started;
		expect(runtime.getState()).toBe("ready");
		expect(runtime.getReason()).toBeUndefined();
		const rankings = await runtime.evaluate(["zephyr forecast"], entries, "/work");
		expect(rankings[0]?.[0]?.name).toBe("atlas");
	});

	it("recovers when a late load finishes before the breaker opens", async () => {
		const fixture = createSemanticModelFixture();
		const model = await loadFixtureModel(fixture.dir);
		const load = deferred<SemanticLoadResult>();
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({
			modelDir: fixture.dir,
			warnOnceByKey,
			timeoutMs: 5,
			maxConsecutiveFailures: 3,
			loader: { load: () => load.promise },
		});
		const started = runtime.start("/work");
		expect(await runtime.evaluate(["zephyr forecast"], entries, "/work")).toEqual([[]]);
		expect(runtime.getState()).toBe("loading");
		load.resolve({ ok: true, model });
		await started;
		expect(runtime.getState()).toBe("ready");
		const rankings = await runtime.evaluate(["zephyr forecast"], entries, "/work");
		expect(rankings[0]?.[0]?.name).toBe("atlas");
		expect(warnOnceByKey).not.toHaveBeenCalled();
	});

	it("invalidates only the prototype index and rebuilds on a signature change", async () => {
		const fixture = createSemanticModelFixture();
		const realLoader = defaultSemanticLoader;
		const loadCount = vi.fn(async (dir: string) => realLoader.load(dir));
		const runtime = createSemanticRuntime({
			modelDir: fixture.dir,
			warnOnceByKey: vi.fn(),
			loader: { load: loadCount },
		});
		await runtime.start("/work");
		expect(loadCount).toHaveBeenCalledTimes(1);
		expect((await runtime.evaluate(["zephyr forecast"], entries, "/work"))[0]?.[0]?.name).toBe("atlas");

		runtime.invalidateIndex();
		expect(runtime.getState()).toBe("ready");
		expect((await runtime.evaluate(["zephyr forecast"], entries, "/work"))[0]?.[0]?.name).toBe("atlas");
		expect(loadCount).toHaveBeenCalledTimes(1);

		// A changed description changes the prototype signature and rebuilds.
		const changed = [
			...entries,
			{ name: "forecast-helper", description: "zephyr prediction" },
		];
		const rankings = await runtime.evaluate(["forecast"], changed, "/work");
		expect(rankings[0]?.map((entry) => entry.name)).toContain("forecast-helper");
		expect(runtime.getState()).toBe("ready");
		expect(loadCount).toHaveBeenCalledTimes(1);
	});

	it("isolates encode errors per turn and opens the breaker after three", async () => {
		const fixture = createSemanticModelFixture();
		const model = await loadFixtureModel(fixture.dir);
		const brokenModel: SemanticModel = {
			...model,
			vocab: {
				encode() {
					throw new Error("encode boom");
				},
				unkId: model.vocab.unkId,
			} as unknown as CompactWordPiece,
		};
		const warnOnceByKey = vi.fn();
		const runtime = createSemanticRuntime({
			modelDir: fixture.dir,
			warnOnceByKey,
			loader: { load: async () => ({ ok: true, model: brokenModel }) },
		});
		await runtime.start("/work");
		expect(runtime.getState()).toBe("ready");
		for (let attempt = 1; attempt < 3; attempt += 1) {
			expect(await runtime.evaluate(["zephyr forecast"], entries, "/work")).toEqual([[]]);
			expect(runtime.getState()).toBe("ready");
			expect(warnOnceByKey).not.toHaveBeenCalled();
		}
		expect(await runtime.evaluate(["zephyr forecast"], entries, "/work")).toEqual([[]]);
		expect(runtime.getState()).toBe("failed");
		expect(runtime.getReason()).toBe("encode-error");
		expect(warnOnceByKey).toHaveBeenCalledTimes(1);
		expect(warnOnceByKey.mock.calls[0]?.[1]).toContain("encode-error");
	});
});