import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface BuildVocabOptions {
	unkToken?: string;
	maxInputChars?: number;
	addedTokens?: string[];
}

export interface BuiltVocab {
	buffer: Buffer;
	tokens: string[];
	numTokens: number;
	unkId: number;
}

function align4(value: number): number {
	return (value + 3) & ~3;
}

function hashUnits(units: ArrayLike<number>, start: number, end: number, continuation: boolean): number {
	let hash = 0x811c9dc5;
	if (continuation) {
		hash = Math.imul(hash ^ 0x23, 0x01000193) >>> 0;
		hash = Math.imul(hash ^ 0x23, 0x01000193) >>> 0;
	}
	for (let index = start; index < end; index += 1) {
		hash = Math.imul(hash ^ (units[index] ?? 0), 0x01000193) >>> 0;
	}
	return hash;
}

/**
 * Compile a tiny token list into the same `vocab.bin` v1 layout the model
 * package uses. The ids follow array order.
 */
export function buildVocabBin(tokens: string[], options: BuildVocabOptions = {}): BuiltVocab {
	const list = [...tokens];
	const unkToken = options.unkToken ?? "[UNK]";
	let unkId = list.indexOf(unkToken);
	if (unkId === -1) {
		unkId = list.length;
		list.push(unkToken);
	}
	const addedIds = new Set<number>();
	for (const added of options.addedTokens ?? []) {
		let id = list.indexOf(added);
		if (id === -1) {
			id = list.length;
			list.push(added);
		}
		addedIds.add(id);
	}
	if (new Set(list).size !== list.length) throw new Error("fixture tokens must be unique");
	const numTokens = list.length;
	const maxInputChars = options.maxInputChars ?? 100;

	const bitsLen = Math.ceil(numTokens / 8);
	const addedBits = new Uint8Array(bitsLen);
	const firstMask = new Uint8Array(65536);
	let maxAddedUnits = 0;
	for (const id of addedIds) {
		const token = list[id] ?? "";
		addedBits[id >> 3] = (addedBits[id >> 3] ?? 0) | (1 << (id & 7));
		maxAddedUnits = Math.max(maxAddedUnits, token.length);
		firstMask[token.charCodeAt(0)] = 1;
	}

	let totalUnits = 0;
	for (const token of list) totalUnits += token.length;
	const offsets = new Uint32Array(numTokens + 1);
	const chars = new Uint16Array(totalUnits);
	let cursor = 0;
	for (let id = 0; id < numTokens; id += 1) {
		offsets[id] = cursor;
		const token = list[id] ?? "";
		for (let index = 0; index < token.length; index += 1) {
			chars[cursor] = token.charCodeAt(index);
			cursor += 1;
		}
	}
	offsets[numTokens] = cursor;

	const tableSize = 1 << Math.ceil(Math.log2(Math.max(2, numTokens * 2)));
	const table = new Uint32Array(tableSize);
	for (let id = 0; id < numTokens; id += 1) {
		const start = offsets[id] ?? 0;
		const end = offsets[id + 1] ?? 0;
		let slot = hashUnits(chars, start, end, false) & (tableSize - 1);
		while (table[slot] !== 0) slot = (slot + 1) & (tableSize - 1);
		table[slot] = id + 1;
	}

	const headerSize = 96;
	const offsetsPos = headerSize;
	const bitsPos = align4(offsetsPos + offsets.byteLength);
	const maskPos = align4(bitsPos + addedBits.byteLength);
	const tablePos = align4(maskPos + firstMask.byteLength);
	const charsPos = align4(tablePos + table.byteLength);
	const totalSize = charsPos + chars.byteLength;
	const out = Buffer.alloc(totalSize);
	out.write("BVOC", 0, "ascii");
	out.writeUInt32LE(1, 4);
	out.writeUInt32LE(numTokens, 8);
	out.writeUInt32LE(unkId, 12);
	out.writeUInt32LE(maxInputChars, 16);
	out.writeUInt32LE(maxAddedUnits, 20);
	out.writeUInt32LE(tableSize, 24);
	out.writeUInt32LE(offsetsPos, 28);
	out.writeUInt32LE(bitsPos, 32);
	out.writeUInt32LE(maskPos, 36);
	out.writeUInt32LE(tablePos, 40);
	out.writeUInt32LE(charsPos, 44);
	out.writeUInt32LE(totalUnits, 48);
	out.writeUInt32LE(bitsLen, 52);
	Buffer.from(offsets.buffer, offsets.byteOffset, offsets.byteLength).copy(out, offsetsPos);
	Buffer.from(addedBits.buffer, addedBits.byteOffset, addedBits.byteLength).copy(out, bitsPos);
	Buffer.from(firstMask.buffer, firstMask.byteOffset, firstMask.byteLength).copy(out, maskPos);
	Buffer.from(table.buffer, table.byteOffset, table.byteLength).copy(out, tablePos);
	Buffer.from(chars.buffer, chars.byteOffset, chars.byteLength).copy(out, charsPos);
	return { buffer: out, tokens: list, numTokens, unkId };
}

export interface BuiltSafetensors {
	buffer: Buffer;
	rows: number;
	dim: number;
}

export function buildSafetensors(
	rows: number,
	dim: number,
	data: Int8Array,
	options: { dtype?: string; shape?: number[]; key?: string; offsets?: number[] } = {},
): BuiltSafetensors {
	const key = options.key ?? "embeddings";
	const header = JSON.stringify({
		[key]: {
			dtype: options.dtype ?? "I8",
			shape: options.shape ?? [rows, dim],
			data_offsets: options.offsets ?? [0, data.byteLength],
		},
	});
	const headerBuffer = Buffer.from(header, "utf8");
	const out = Buffer.alloc(8 + headerBuffer.byteLength + data.byteLength);
	out.writeBigUInt64LE(BigInt(headerBuffer.byteLength), 0);
	headerBuffer.copy(out, 8);
	Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8 + headerBuffer.byteLength);
	return { buffer: out, rows, dim };
}

export const DEFAULT_SEMANTIC_TOKENS = [
	"[PAD]",
	"[UNK]",
	"[CLS]",
	"[SEP]",
	"zephyr",
	"forecast",
	"atmospheric",
	"meteorology",
	"analysis",
	"atlas",
	"weather",
	"prediction",
	"hello",
	"world",
	"play",
	"##ing",
];

/** Tokens that share one weight direction; a skill and query using only these tokens match semantically. */
export const DEFAULT_SEMANTIC_VECTORS: Record<string, number[]> = {
	zephyr: [1, 0, 0, 0],
	forecast: [1, 0, 0, 0],
	atmospheric: [1, 0, 0, 0],
	meteorology: [1, 0, 0, 0],
	analysis: [1, 0, 0, 0],
	atlas: [1, 0, 0, 0],
	weather: [1, 0, 0, 0],
	prediction: [1, 0, 0, 0],
};

export interface SemanticFixtureOptions {
	dir?: string;
	tokens?: string[];
	addedTokens?: string[];
	vectors?: Record<string, number[]>;
	dim?: number;
	maxLength?: number;
	maxInputChars?: number;
	unkToken?: string;
	modelId?: string;
	revision?: string;
	dtype?: string;
	shape?: number[];
	manifestOverrides?: Record<string, unknown>;
}

export interface SemanticFixture {
	dir: string;
	manifest: {
		schemaVersion: number;
		modelId: string;
		revision: string;
		rows: number;
		dim: number;
		maxLength: number;
		tokenizer: string;
		files: Record<string, { bytes: number; sha256: string }>;
	};
	tokens: string[];
	tokenCount: number;
	dim: number;
	rows: number;
}

export function sha256Hex(buffer: Buffer | string): string {
	return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Write a valid miniature model directory: manifest.json, vocab.bin and
 * model.safetensors. The tensor shape is `tokenCount × dim`, so the same
 * runtime validation accepts it without a 64 MB asset.
 */
export function createSemanticModelFixture(options: SemanticFixtureOptions = {}): SemanticFixture {
	const dir = options.dir ?? mkdtempSync(join(tmpdir(), "pi-skills-defer-model-"));
	const dim = options.dim ?? 4;
	const tokens = options.tokens ?? DEFAULT_SEMANTIC_TOKENS;
	const vectors = options.vectors ?? DEFAULT_SEMANTIC_VECTORS;
	const vocab = buildVocabBin(tokens, {
		unkToken: options.unkToken,
		maxInputChars: options.maxInputChars,
		addedTokens: options.addedTokens,
	});
	const rows = vocab.numTokens;
	const data = new Int8Array(rows * dim);
	for (let id = 0; id < rows; id += 1) {
		const token = vocab.tokens[id] ?? "";
		const vector = vectors[token];
		if (!vector) continue;
		for (let d = 0; d < dim; d += 1) {
			const value = Math.max(-127, Math.min(127, Math.round(vector[d] ?? 0)));
			data[id * dim + d] = value;
		}
	}
	const safetensors = buildSafetensors(rows, dim, data, {
		dtype: options.dtype,
		shape: options.shape,
	});
	const manifest = {
		schemaVersion: 1,
		modelId: options.modelId ?? "test/tiny-semantic-model",
		revision: options.revision ?? "test-revision",
		rows,
		dim,
		maxLength: options.maxLength ?? 8192,
		tokenizer: "wordpiece-compact-v1",
		files: {
			"model.safetensors": {
				bytes: safetensors.buffer.byteLength,
				sha256: sha256Hex(safetensors.buffer),
			},
			"vocab.bin": {
				bytes: vocab.buffer.byteLength,
				sha256: sha256Hex(vocab.buffer),
			},
		},
		...(options.manifestOverrides ?? {}),
	};
	writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
	writeFileSync(join(dir, "vocab.bin"), vocab.buffer);
	writeFileSync(join(dir, "model.safetensors"), safetensors.buffer);
	return {
		dir,
		manifest,
		tokens: vocab.tokens,
		tokenCount: vocab.numTokens,
		dim,
		rows,
	};
}