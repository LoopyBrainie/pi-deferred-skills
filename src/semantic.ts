import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";

export const READY_WAIT_TIMEOUT_MS = 1000;
export const MAX_CONSECUTIVE_FAILURES = 3;

const VOCAB_MAGIC = "BVOC";
const VOCAB_VERSION = 1;
const EXPECTED_TOKENIZER = "wordpiece-compact-v1";
const SAFETENSORS_KEY = "embeddings";

export type SemanticStatus = "idle" | "loading" | "ready" | "failed";

export type SemanticFailureReason =
	| "not-installed"
	| "model-dir-invalid"
	| "manifest-invalid"
	| "hash-mismatch"
	| "safetensors-invalid"
	| "vocab-invalid"
	| "read-error"
	| "load-timeout"
	| "encode-error";

export interface SemanticSkillEntry {
	name: string;
	description: string;
}

export interface SemanticRanking {
	name: string;
	score: number;
}

interface FileSpec {
	bytes: number;
	sha256: string;
}

export interface SemanticManifest {
	schemaVersion: 1;
	modelId: string;
	revision: string;
	rows: number;
	dim: number;
	maxLength: number;
	tokenizer: typeof EXPECTED_TOKENIZER;
	files: {
		"model.safetensors": FileSpec;
		"vocab.bin": FileSpec;
	};
}

export interface SemanticModel {
	vocab: CompactWordPiece;
	rows: number;
	dim: number;
	maxLength: number;
	table: Int8Array;
}

export type SemanticLoadResult =
	| { ok: true; model: SemanticModel }
	| { ok: false; reason: SemanticFailureReason; detail?: string };

export interface SemanticLoader {
	load(dir: string): Promise<SemanticLoadResult>;
}

export interface PrototypeIndex {
	skillNames: string[];
	prototypeSkillIndex: Int32Array;
	prototypeQ: Int8Array;
	prototypeScale: Float32Array;
	dim: number;
	signature: string;
}

export interface SemanticRuntimeOptions {
	modelDir: string | null;
	warnOnceByKey: (key: string, message: string) => void;
	timeoutMs?: number;
	maxConsecutiveFailures?: number;
	loader?: SemanticLoader;
	resolvePackageManifest?: () => string | undefined;
}

export interface SemanticRuntime {
	start(cwd: string): Promise<void>;
	evaluate(
		clauses: readonly string[],
		deferredEntries: readonly SemanticSkillEntry[],
		cwd: string,
	): Promise<SemanticRanking[][]>;
	invalidateIndex(): void;
	getState(): SemanticStatus;
	getReason(): SemanticFailureReason | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function compareNames(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Compact WordPiece tokenizer (vocab.bin v1)
// ---------------------------------------------------------------------------

const CONTROL_RE = /^[\p{Cc}\p{Cf}\p{Co}\p{Cs}]$/u;
const WHITESPACE_RE = /^[\p{Zs}\p{Zl}\p{Zp}]$/u;
const PUNCT_RE = /^\p{P}$/u;

function isChineseCodePoint(cp: number): boolean {
	return (
		(cp >= 0x4e00 && cp <= 0x9fff) ||
		(cp >= 0x3400 && cp <= 0x4dbf) ||
		(cp >= 0xf900 && cp <= 0xfaff)
	);
}

function isWhitespace(cp: number, char: string): boolean {
	if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) return true;
	return WHITESPACE_RE.test(char);
}

function isPunctuation(cp: number, char: string): boolean {
	if (
		(cp >= 33 && cp <= 47) ||
		(cp >= 58 && cp <= 64) ||
		(cp >= 91 && cp <= 96) ||
		(cp >= 123 && cp <= 126)
	) {
		return true;
	}
	return PUNCT_RE.test(char);
}

/**
 * Minimal Bert WordPiece tokenizer backed by the precompiled `vocab.bin`.
 *
 * It mirrors the reference tokenizer used to build the compact vocabulary:
 * BertNormalizer, BertPreTokenizer, FixedLength(100), added-token longest
 * match and whole-word `[UNK]` on WordPiece failure.
 */
export class CompactWordPiece {
	readonly numTokens: number;
	readonly unkId: number;
	readonly maxInputChars: number;
	private readonly maxAddedUnits: number;
	private readonly tableSize: number;
	private readonly offsets: Uint32Array;
	private readonly addedBits: Uint8Array;
	private readonly firstMask: Uint8Array;
	private readonly table: Uint32Array;
	private readonly chars: Uint16Array;

	constructor(input: Buffer) {
		let buffer = input;
		if (buffer.byteOffset % 4 !== 0) buffer = Buffer.from(buffer);
		if (buffer.byteLength < 96) throw new Error("vocab.bin is shorter than its header");
		if (buffer.toString("ascii", 0, 4) !== VOCAB_MAGIC) {
			throw new Error("vocab.bin has a bad magic value");
		}
		const u32 = (offset: number): number => buffer.readUInt32LE(offset);
		if (u32(4) !== VOCAB_VERSION) throw new Error(`unsupported vocab.bin version ${u32(4)}`);

		const numTokens = u32(8);
		const unkId = u32(12);
		const maxInputChars = u32(16);
		const maxAddedUnits = u32(20);
		const tableSize = u32(24);
		const offsetsPos = u32(28);
		const bitsPos = u32(32);
		const maskPos = u32(36);
		const tablePos = u32(40);
		const charsPos = u32(44);
		const totalUnits = u32(48);
		const bitsLen = u32(52);

		if (numTokens <= 0 || numTokens > 4_000_000) throw new Error("invalid token count");
		if (unkId >= numTokens) throw new Error("invalid unk id");
		if (maxInputChars <= 0) throw new Error("invalid max input chars");
		if (tableSize <= 0 || (tableSize & (tableSize - 1)) !== 0) {
			throw new Error("invalid hash table size");
		}
		if (bitsLen !== Math.ceil(numTokens / 8)) throw new Error("invalid added-token bitset length");
		if (offsetsPos % 4 !== 0 || tablePos % 4 !== 0 || charsPos % 2 !== 0) {
			throw new Error("misaligned vocab.bin section");
		}
		if ((maskPos & 1) !== 0 || (bitsPos & 1) !== 0) {
			throw new Error("misaligned vocab.bin section");
		}

		const offsetsBytes = (numTokens + 1) * 4;
		const maskBytes = 65536;
		const tableBytes = tableSize * 4;
		const charsBytes = totalUnits * 2;
		const fits = (position: number, size: number): boolean =>
			position >= 56 &&
			position + size <= buffer.byteLength &&
			Number.isSafeInteger(position + size);
		if (
			!fits(offsetsPos, offsetsBytes) ||
			!fits(bitsPos, bitsLen) ||
			!fits(maskPos, maskBytes) ||
			!fits(tablePos, tableBytes) ||
			!fits(charsPos, charsBytes)
		) {
			throw new Error("vocab.bin section out of bounds");
		}

		const offsets = new Uint32Array(buffer.buffer, buffer.byteOffset + offsetsPos, numTokens + 1);
		const addedBits = new Uint8Array(buffer.buffer, buffer.byteOffset + bitsPos, bitsLen);
		const firstMask = new Uint8Array(buffer.buffer, buffer.byteOffset + maskPos, maskBytes);
		const table = new Uint32Array(buffer.buffer, buffer.byteOffset + tablePos, tableSize);
		const chars = new Uint16Array(buffer.buffer, buffer.byteOffset + charsPos, totalUnits);

		if (offsets[0] !== 0 || offsets[numTokens] !== totalUnits) {
			throw new Error("vocab.bin offsets do not cover the character region");
		}
		for (let id = 0; id < numTokens; id += 1) {
			const start = offsets[id] ?? 0;
			const end = offsets[id + 1] ?? 0;
			if (end <= start || end > totalUnits) throw new Error("vocab.bin token offset out of range");
		}
		for (let slot = 0; slot < tableSize; slot += 1) {
			const value = table[slot] ?? 0;
			if (value !== 0 && value - 1 >= numTokens) {
				throw new Error("vocab.bin hash table points out of range");
			}
		}

		this.numTokens = numTokens;
		this.unkId = unkId;
		this.maxInputChars = maxInputChars;
		this.maxAddedUnits = maxAddedUnits;
		this.tableSize = tableSize;
		this.offsets = offsets;
		this.addedBits = addedBits;
		this.firstMask = firstMask;
		this.table = table;
		this.chars = chars;
	}

	private hash(value: string, start: number, end: number, continuation: boolean): number {
		let hash = 0x811c9dc5;
		if (continuation) {
			hash = Math.imul(hash ^ 0x23, 0x01000193) >>> 0;
			hash = Math.imul(hash ^ 0x23, 0x01000193) >>> 0;
		}
		for (let index = start; index < end; index += 1) {
			hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
		}
		return hash;
	}

	private lookup(value: string, start: number, end: number, continuation: boolean): number {
		const length = end - start + (continuation ? 2 : 0);
		let probe = this.hash(value, start, end, continuation) & (this.tableSize - 1);
		for (let step = 0; step < this.tableSize; step += 1) {
			const entry = this.table[probe] ?? 0;
			if (entry === 0) return -1;
			const id = entry - 1;
			const tokenStart = this.offsets[id] ?? 0;
			const tokenEnd = this.offsets[id + 1] ?? 0;
			if (tokenEnd - tokenStart === length) {
				let ok = true;
				let cursor = tokenStart;
				if (continuation) {
					if (this.chars[cursor] !== 0x23 || this.chars[cursor + 1] !== 0x23) ok = false;
					cursor += 2;
				}
				if (ok) {
					for (let index = start; index < end; index += 1, cursor += 1) {
						if (this.chars[cursor] !== value.charCodeAt(index)) {
							ok = false;
							break;
						}
					}
					if (ok) return id;
				}
			}
			probe = (probe + 1) & (this.tableSize - 1);
		}
		return -1;
	}

	private isAdded(id: number): boolean {
		if (id < 0 || id >= this.numTokens) return false;
		return (((this.addedBits[id >> 3] ?? 0) & (1 << (id & 7))) !== 0);
	}

	private normalize(text: string): string {
		const out: string[] = [];
		for (const char of text) {
			const cp = char.codePointAt(0) ?? 0;
			if (cp === 0 || cp === 0xfffd) continue;
			if (cp !== 0x09 && cp !== 0x0a && cp !== 0x0d && CONTROL_RE.test(char)) continue;
			if (isWhitespace(cp, char)) {
				out.push(" ");
				continue;
			}
			if (isChineseCodePoint(cp)) {
				out.push(" ", char, " ");
			} else {
				out.push(char);
			}
		}
		return out.join("").toLowerCase();
	}

	private pretokenize(normalized: string): string[] {
		const tokens: string[] = [];
		let word = "";
		for (const char of normalized) {
			const cp = char.codePointAt(0) ?? 0;
			if (isWhitespace(cp, char)) {
				if (word) {
					tokens.push(word);
					word = "";
				}
			} else if (isPunctuation(cp, char)) {
				if (word) {
					tokens.push(word);
					word = "";
				}
				tokens.push(char);
			} else {
				word += char;
			}
		}
		if (word) tokens.push(word);
		return tokens;
	}

	private wordpiece(word: string, out: number[]): void {
		const chars: string[] = [];
		const bounds: number[] = [0];
		for (const char of word) {
			chars.push(char);
			bounds.push((bounds[bounds.length - 1] ?? 0) + char.length);
		}
		if (chars.length > this.maxInputChars) {
			out.push(this.unkId);
			return;
		}
		const pieces: number[] = [];
		let startChar = 0;
		while (startChar < chars.length) {
			let endChar = chars.length;
			let found = -1;
			while (endChar > startChar) {
				const id = this.lookup(
					word,
					bounds[startChar] ?? 0,
					bounds[endChar] ?? 0,
					startChar > 0,
				);
				if (id !== -1) {
					found = id;
					break;
				}
				endChar -= 1;
			}
			if (found === -1) {
				out.push(this.unkId);
				return;
			}
			pieces.push(found);
			startChar = endChar;
		}
		for (const id of pieces) out.push(id);
	}

	private processSegment(segment: string, out: number[]): void {
		if (!segment) return;
		const normalized = this.normalize(segment);
		for (const pretoken of this.pretokenize(normalized)) {
			const chars = [...pretoken];
			if (chars.length <= 100) {
				this.wordpiece(pretoken, out);
			} else {
				for (let index = 0; index < chars.length; index += 100) {
					this.wordpiece(chars.slice(index, index + 100).join(""), out);
				}
			}
		}
	}

	encode(text: string, maxLength = 8192): number[] {
		if (maxLength <= 0) return [];
		const out: number[] = [];
		let segmentStart = 0;
		let index = 0;
		const length = text.length;
		while (index < length) {
			const unit = text.charCodeAt(index);
			let matched = -1;
			let matchedLength = 0;
			if (this.maxAddedUnits > 0 && this.firstMask[unit]) {
				const maxLengthUnits = Math.min(this.maxAddedUnits, length - index);
				for (let size = maxLengthUnits; size >= 1; size -= 1) {
					const id = this.lookup(text, index, index + size, false);
					if (id !== -1 && this.isAdded(id)) {
						matched = id;
						matchedLength = size;
						break;
					}
				}
			}
			if (matched !== -1) {
				if (index > segmentStart) this.processSegment(text.slice(segmentStart, index), out);
				out.push(matched);
				index += matchedLength;
				segmentStart = index;
			} else {
				index += 1;
			}
		}
		if (segmentStart < length) this.processSegment(text.slice(segmentStart), out);
		return out.length > maxLength ? out.slice(0, maxLength) : out;
	}
}

// ---------------------------------------------------------------------------
// Manifest and asset loading
// ---------------------------------------------------------------------------

function parseFileSpec(value: unknown): FileSpec | undefined {
	const record = asRecord(value);
	if (!record) return undefined;
	if (!isPositiveInteger(record.bytes)) return undefined;
	if (typeof record.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(record.sha256)) {
		return undefined;
	}
	return { bytes: record.bytes, sha256: record.sha256.toLowerCase() };
}

export function validateManifest(raw: unknown): SemanticManifest | undefined {
	const record = asRecord(raw);
	if (!record) return undefined;
	if (record.schemaVersion !== 1) return undefined;
	if (record.tokenizer !== EXPECTED_TOKENIZER) return undefined;
	if (typeof record.modelId !== "string" || !record.modelId) return undefined;
	if (typeof record.revision !== "string" || !record.revision) return undefined;
	if (!isPositiveInteger(record.rows)) return undefined;
	if (!isPositiveInteger(record.dim) || record.dim <= 0) return undefined;
	if (!isPositiveInteger(record.maxLength)) return undefined;
	const files = asRecord(record.files);
	if (!files) return undefined;
	const modelFile = parseFileSpec(files["model.safetensors"]);
	const vocabFile = parseFileSpec(files["vocab.bin"]);
	if (!modelFile || !vocabFile) return undefined;
	return {
		schemaVersion: 1,
		modelId: record.modelId,
		revision: record.revision,
		rows: record.rows,
		dim: record.dim,
		maxLength: record.maxLength,
		tokenizer: EXPECTED_TOKENIZER,
		files: {
			"model.safetensors": modelFile,
			"vocab.bin": vocabFile,
		},
	};
}

export function parseSafetensorsWeights(
	buffer: Buffer,
	expectedRows: number,
	expectedDim: number,
): { rows: number; dim: number; table: Int8Array } {
	if (!isPositiveInteger(expectedRows) || !isPositiveInteger(expectedDim)) {
		throw new Error("invalid expected tensor shape");
	}
	if (buffer.byteLength < 8) throw new Error("safetensors file is truncated");
	const headerLengthBig = buffer.readBigUInt64LE(0);
	if (headerLengthBig > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new Error("safetensors header length is too large");
	}
	const headerLength = Number(headerLengthBig);
	const dataStart = 8 + headerLength;
	if (headerLength <= 0 || dataStart > buffer.byteLength) {
		throw new Error("safetensors header length is out of range");
	}
	let header: unknown;
	try {
		header = JSON.parse(buffer.subarray(8, dataStart).toString("utf8"));
	} catch (error) {
		throw new Error(`safetensors header is not valid JSON: ${errorMessage(error)}`);
	}
	const root = asRecord(header);
	const tensor = root ? asRecord(root[SAFETENSORS_KEY]) : undefined;
	if (!tensor) throw new Error(`safetensors tensor ${SAFETENSORS_KEY} is missing`);
	if (tensor.dtype !== "I8") throw new Error(`unsupported safetensors dtype ${String(tensor.dtype)}`);
	if (!Array.isArray(tensor.shape) || tensor.shape.length !== 2) {
		throw new Error("safetensors tensor must be rank 2");
	}
	const rows = tensor.shape[0];
	const dim = tensor.shape[1];
	if (!isPositiveInteger(rows) || !isPositiveInteger(dim)) {
		throw new Error("safetensors tensor shape must be positive integers");
	}
	if (rows !== expectedRows) throw new Error("safetensors row count does not match the vocabulary");
	if (dim !== expectedDim) throw new Error("safetensors dimension does not match the manifest");
	if (!Array.isArray(tensor.data_offsets) || tensor.data_offsets.length !== 2) {
		throw new Error("safetensors data_offsets must have two entries");
	}
	const start = tensor.data_offsets[0];
	const end = tensor.data_offsets[1];
	if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
		throw new Error("safetensors data_offsets are invalid");
	}
	const dataLength = buffer.byteLength - dataStart;
	if (end > dataLength) throw new Error("safetensors data_offsets exceed the file");
	if (end - start < rows * dim) throw new Error("safetensors data is shorter than the tensor shape");
	const table = new Int8Array(buffer.buffer, buffer.byteOffset + dataStart + start, rows * dim);
	return { rows, dim, table };
}

export const HASH_CHUNK_BYTES = 1024 * 1024;

function yieldToEventLoop(): Promise<void> {
	return new Promise((resolveYield) => setImmediate(resolveYield));
}

/**
 * Compute SHA-256 in chunks, yielding to the event loop between chunks so a
 * timeout timer can fire while large model assets are hashed.
 */
export async function sha256Hex(buffer: Buffer): Promise<string> {
	const hash = createHash("sha256");
	if (buffer.byteLength <= HASH_CHUNK_BYTES) {
		hash.update(buffer);
		return hash.digest("hex");
	}
	for (let offset = 0; offset < buffer.byteLength; offset += HASH_CHUNK_BYTES) {
		const end = Math.min(offset + HASH_CHUNK_BYTES, buffer.byteLength);
		hash.update(buffer.subarray(offset, end));
		if (end < buffer.byteLength) await yieldToEventLoop();
	}
	return hash.digest("hex");
}

async function readAsset(
	dir: string,
	name: string,
	spec: FileSpec,
): Promise<{ ok: true; data: Buffer } | { ok: false; reason: SemanticFailureReason; detail: string }> {
	let data: Buffer;
	try {
		data = await readFile(resolve(dir, name));
	} catch (error) {
		return { ok: false, reason: "read-error", detail: `${name}: ${errorMessage(error)}` };
	}
	if (data.byteLength !== spec.bytes) {
		return {
			ok: false,
			reason: "hash-mismatch",
			detail: `${name}: expected ${spec.bytes} bytes, found ${data.byteLength}`,
		};
	}
	if ((await sha256Hex(data)) !== spec.sha256) {
		return { ok: false, reason: "hash-mismatch", detail: `${name}: sha256 mismatch` };
	}
	return { ok: true, data };
}

export const defaultSemanticLoader: SemanticLoader = {
	async load(dir: string): Promise<SemanticLoadResult> {
		let rawManifest: string;
		try {
			rawManifest = await readFile(resolve(dir, "manifest.json"), "utf-8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			return {
				ok: false,
				reason: code === "ENOENT" ? "model-dir-invalid" : "read-error",
				detail: `manifest.json: ${errorMessage(error)}`,
			};
		}
		let parsedManifest: unknown;
		try {
			parsedManifest = JSON.parse(rawManifest);
		} catch (error) {
			return {
				ok: false,
				reason: "manifest-invalid",
				detail: `manifest.json is not valid JSON: ${errorMessage(error)}`,
			};
		}
		const manifest = validateManifest(parsedManifest);
		if (!manifest) {
			return { ok: false, reason: "manifest-invalid", detail: "manifest schema is invalid" };
		}

		const modelAsset = await readAsset(dir, "model.safetensors", manifest.files["model.safetensors"]);
		if (!modelAsset.ok) return modelAsset;
		const vocabAsset = await readAsset(dir, "vocab.bin", manifest.files["vocab.bin"]);
		if (!vocabAsset.ok) return vocabAsset;

		let vocab: CompactWordPiece;
		try {
			vocab = new CompactWordPiece(vocabAsset.data);
		} catch (error) {
			return { ok: false, reason: "vocab-invalid", detail: errorMessage(error) };
		}
		if (manifest.rows !== vocab.numTokens) {
			return {
				ok: false,
				reason: "manifest-invalid",
				detail: `manifest rows ${manifest.rows} do not match vocabulary token count ${vocab.numTokens}`,
			};
		}

		let weights: { rows: number; dim: number; table: Int8Array };
		try {
			weights = parseSafetensorsWeights(modelAsset.data, vocab.numTokens, manifest.dim);
		} catch (error) {
			return { ok: false, reason: "safetensors-invalid", detail: errorMessage(error) };
		}

		return {
			ok: true,
			model: {
				vocab,
				rows: weights.rows,
				dim: weights.dim,
				maxLength: manifest.maxLength,
				table: weights.table,
			},
		};
	},
};

export interface ModelCandidate {
	dir: string;
	source: "model-dir" | "package";
}

export function defaultResolvePackageManifest(): string | undefined {
	try {
		const require = createRequire(import.meta.url);
		return require.resolve("pi-skills-defer-model/manifest.json");
	} catch {
		return undefined;
	}
}

export function resolveModelCandidates(options: {
	modelDir: string | null;
	cwd: string;
	resolvePackageManifest?: () => string | undefined;
}): ModelCandidate[] {
	const modelDir = typeof options.modelDir === "string" ? options.modelDir.trim() : "";
	if (modelDir) {
		// An explicit modelDir is authoritative: if it fails, degrade to lexical
		// search instead of silently substituting the package model.
		return [
			{
				dir: isAbsolute(modelDir) ? modelDir : resolve(options.cwd, modelDir),
				source: "model-dir",
			},
		];
	}
	try {
		const manifestPath = (options.resolvePackageManifest ?? defaultResolvePackageManifest)();
		if (typeof manifestPath === "string" && manifestPath.trim().length > 0) {
			return [{ dir: dirname(manifestPath), source: "package" }];
		}
	} catch {
		// A missing optional package is an expected deployment shape.
	}
	return [];
}

// ---------------------------------------------------------------------------
// Embeddings and prototype index
// ---------------------------------------------------------------------------

export function embedText(model: SemanticModel, text: string): Float32Array | undefined {
	const ids = model.vocab.encode(text, model.maxLength);
	const vector = new Float32Array(model.dim);
	let validTokens = 0;
	for (const id of ids) {
		if (id === model.vocab.unkId || id < 0 || id >= model.rows) continue;
		const base = id * model.dim;
		for (let dim = 0; dim < model.dim; dim += 1) {
			vector[dim] = (vector[dim] ?? 0) + (model.table[base + dim] ?? 0);
		}
		validTokens += 1;
	}
	if (validTokens === 0) return undefined;
	let sumSquares = 0;
	for (let dim = 0; dim < model.dim; dim += 1) {
		const value = vector[dim] ?? 0;
		sumSquares += value * value;
	}
	const norm = Math.sqrt(sumSquares);
	if (!(norm > 0)) return undefined;
	for (let dim = 0; dim < model.dim; dim += 1) {
		vector[dim] = (vector[dim] ?? 0) / norm;
	}
	return vector;
}

function normalizedEntries(entries: readonly SemanticSkillEntry[]): SemanticSkillEntry[] {
	const byName = new Map<string, string>();
	for (const entry of entries) {
		if (!byName.has(entry.name)) byName.set(entry.name, entry.description);
	}
	return [...byName.entries()]
		.sort((a, b) => compareNames(a[0], b[0]))
		.map(([name, description]) => ({ name, description }));
}

function prototypeSignature(entries: readonly SemanticSkillEntry[]): string {
	return normalizedEntries(entries)
		.map((entry) => `${entry.name}\u0000${entry.description}`)
		.join("\u0001");
}

function quantizePrototype(vector: Float32Array): { q: Int8Array; scale: number } {
	let maxAbs = 0;
	for (let index = 0; index < vector.length; index += 1) {
		const value = Math.abs(vector[index] ?? 0);
		if (value > maxAbs) maxAbs = value;
	}
	if (maxAbs === 0) return { q: new Int8Array(vector.length), scale: 1 };
	const scale = maxAbs / 127;
	const q = new Int8Array(vector.length);
	for (let index = 0; index < vector.length; index += 1) {
		const value = Math.round((vector[index] ?? 0) / scale);
		q[index] = Math.max(-127, Math.min(127, value));
	}
	return { q, scale };
}

export function buildPrototypeIndex(
	model: SemanticModel,
	entries: readonly SemanticSkillEntry[],
): PrototypeIndex {
	const sorted = normalizedEntries(entries);
	const skillNames = sorted.map((entry) => entry.name);
	const prototypeSkillIndex: number[] = [];
	const scales: number[] = [];
	const vectors: Int8Array[] = [];

	for (let skillIndex = 0; skillIndex < sorted.length; skillIndex += 1) {
		const entry = sorted[skillIndex];
		if (!entry) continue;
		for (const text of [entry.name, entry.description]) {
			const vector = embedText(model, text);
			if (!vector) continue;
			const { q, scale } = quantizePrototype(vector);
			vectors.push(q);
			scales.push(scale);
			prototypeSkillIndex.push(skillIndex);
		}
	}

	const prototypeQ = new Int8Array(vectors.length * model.dim);
	for (let index = 0; index < vectors.length; index += 1) {
		const vector = vectors[index];
		if (vector) prototypeQ.set(vector, index * model.dim);
	}
	return {
		skillNames,
		prototypeSkillIndex: Int32Array.from(prototypeSkillIndex),
		prototypeQ,
		prototypeScale: Float32Array.from(scales),
		dim: model.dim,
		signature: prototypeSignature(entries),
	};
}

export function rankClause(
	model: SemanticModel,
	index: PrototypeIndex,
	clause: string,
): SemanticRanking[] {
	const query = embedText(model, clause);
	if (!query) return [];
	const count = index.skillNames.length;
	if (count === 0) return [];
	const best = new Float32Array(count);
	best.fill(Number.NEGATIVE_INFINITY);
	const dim = index.dim;
	for (let prototype = 0; prototype < index.prototypeSkillIndex.length; prototype += 1) {
		const skillIndex = index.prototypeSkillIndex[prototype];
		if (skillIndex === undefined) continue;
		const scale = index.prototypeScale[prototype] ?? 0;
		const base = prototype * dim;
		let dot = 0;
		for (let d = 0; d < dim; d += 1) {
			dot += (index.prototypeQ[base + d] ?? 0) * (query[d] ?? 0);
		}
		const score = dot * scale;
		if (score > (best[skillIndex] ?? Number.NEGATIVE_INFINITY)) {
			best[skillIndex] = score;
		}
	}
	const rankings: SemanticRanking[] = [];
	for (let skillIndex = 0; skillIndex < count; skillIndex += 1) {
		const score = best[skillIndex] ?? Number.NEGATIVE_INFINITY;
		const name = index.skillNames[skillIndex];
		if (!name || !Number.isFinite(score)) continue;
		rankings.push({ name, score });
	}
	rankings.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return compareNames(a.name, b.name);
	});
	return rankings;
}

// ---------------------------------------------------------------------------
// Runtime state machine
// ---------------------------------------------------------------------------

function emptyRankings(count: number): SemanticRanking[][] {
	return Array.from({ length: count }, () => []);
}

function waitForSettlement(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
	return new Promise((resolveWait) => {
		let settled = false;
		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolveWait(value);
		};
		const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
		promise.then(
			() => finish(true),
			() => finish(true),
		);
	});
}

export function createSemanticRuntime(options: SemanticRuntimeOptions): SemanticRuntime {
	const timeoutMs = options.timeoutMs ?? READY_WAIT_TIMEOUT_MS;
	const maxFailures = Math.max(1, options.maxConsecutiveFailures ?? MAX_CONSECUTIVE_FAILURES);
	const loader = options.loader ?? defaultSemanticLoader;

	let state: SemanticStatus = "idle";
	let reason: SemanticFailureReason | undefined;
	let model: SemanticModel | undefined;
	let loadPromise: Promise<void> | undefined;
	let consecutiveFailures = 0;
	let prototypeCache: { signature: string; index: PrototypeIndex } | undefined;
	const readState = (): SemanticStatus => state;

	function warnUnavailable(reasonCode: SemanticFailureReason, detail?: string): void {
		const suffix = detail ? `: ${detail}` : "";
		options.warnOnceByKey(
			"semantic-model-unavailable",
			`semantic model unavailable (${reasonCode}); falling back to lexical search${suffix}`,
		);
	}

	async function loadWithCandidates(cwd: string): Promise<{
		model?: SemanticModel;
		reason?: SemanticFailureReason;
		detail?: string;
		warnUnavailable: boolean;
	}> {
		const candidates = resolveModelCandidates({
			modelDir: options.modelDir,
			cwd,
			resolvePackageManifest: options.resolvePackageManifest,
		});
		if (candidates.length === 0) {
			return { reason: "not-installed", warnUnavailable: false };
		}

		let lastFailure: { reason: SemanticFailureReason; detail?: string } | undefined;
		for (const candidate of candidates) {
			let result: SemanticLoadResult;
			try {
				result = await loader.load(candidate.dir);
			} catch (error) {
				result = { ok: false, reason: "read-error", detail: errorMessage(error) };
			}
			if (result.ok) return { model: result.model, warnUnavailable: false };
			lastFailure = { reason: result.reason, detail: result.detail };
		}

		const finalFailure = lastFailure ?? { reason: "not-installed" as const };
		return {
			reason: finalFailure.reason,
			detail: finalFailure.detail,
			warnUnavailable: true,
		};
	}

	function start(cwd: string): Promise<void> {
		if (state !== "idle") return loadPromise ?? Promise.resolve();
		state = "loading";
		reason = undefined;
		loadPromise = (async () => {
			const result = await loadWithCandidates(cwd);
			const current = readState();
			const timedOutWhileLoading = current === "failed" && reason === "load-timeout";
			if (current !== "loading" && !timedOutWhileLoading) return;
			if (result.model) {
				model = result.model;
				state = "ready";
				reason = undefined;
				consecutiveFailures = 0;
				return;
			}
			if (current === "loading") {
				state = "failed";
				reason = result.reason ?? "read-error";
				if (result.warnUnavailable) warnUnavailable(reason, result.detail);
			}
		})().catch((error: unknown) => {
			const current = readState();
			const timedOutWhileLoading = current === "failed" && reason === "load-timeout";
			if (current !== "loading" && !timedOutWhileLoading) return;
			if (current === "loading") {
				state = "failed";
				reason = "read-error";
				warnUnavailable("read-error", errorMessage(error));
			}
		});
		return loadPromise;
	}

	function invalidateIndex(): void {
		prototypeCache = undefined;
	}

	async function evaluate(
		clauses: readonly string[],
		deferredEntries: readonly SemanticSkillEntry[],
		cwd: string,
	): Promise<SemanticRanking[][]> {
		if (clauses.length === 0) return [];
		if (state === "idle") {
			void start(cwd);
		}
		if (state === "failed") return emptyRankings(clauses.length);
		if (state === "loading") {
			const promise = loadPromise;
			if (!promise) return emptyRankings(clauses.length);
			const settled = await waitForSettlement(promise, timeoutMs);
			if (!settled) {
				if (readState() === "loading") {
					consecutiveFailures += 1;
					if (consecutiveFailures >= maxFailures) {
						state = "failed";
						reason = "load-timeout";
						warnUnavailable("load-timeout");
					}
				}
				return emptyRankings(clauses.length);
			}
			const current = readState();
			if (current === "failed") return emptyRankings(clauses.length);
			if (current !== "ready") return emptyRankings(clauses.length);
			consecutiveFailures = 0;
		}
		if (readState() !== "ready" || !model) return emptyRankings(clauses.length);

		try {
			const signature = prototypeSignature(deferredEntries);
			if (!prototypeCache || prototypeCache.signature !== signature) {
				prototypeCache = {
					signature,
					index: buildPrototypeIndex(model, deferredEntries),
				};
			}
			const rankings = clauses.map((clause) => rankClause(model as SemanticModel, prototypeCache!.index, clause));
			consecutiveFailures = 0;
			return rankings;
		} catch (error) {
			consecutiveFailures += 1;
			const message = errorMessage(error);
			if (consecutiveFailures >= maxFailures) {
				state = "failed";
				reason = "encode-error";
				warnUnavailable("encode-error", message);
			}
			return emptyRankings(clauses.length);
		}
	}

	return {
		start,
		evaluate,
		invalidateIndex,
		getState: () => state,
		getReason: () => reason,
	};
}