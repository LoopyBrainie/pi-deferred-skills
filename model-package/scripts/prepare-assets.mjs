import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MANIFEST = join(PACKAGE_DIR, "manifest.json");
const HF_BASE = "https://huggingface.co";

function parseArgs(argv) {
	const args = { out: undefined, manifest: DEFAULT_MANIFEST, assetsOnly: false, cache: undefined };
	for (let index = 0; index < argv.length; index += 1) {
		const value = argv[index];
		if (value === "--out") {
			args.out = argv[index + 1];
			index += 1;
		} else if (value === "--manifest") {
			args.manifest = argv[index + 1];
			index += 1;
		} else if (value === "--cache") {
			args.cache = argv[index + 1];
			index += 1;
		} else if (value === "--assets-only") {
			args.assetsOnly = true;
		} else {
			throw new Error(`unknown argument: ${value}`);
		}
	}
	if (!args.out) throw new Error("--out <dir> is required");
	return args;
}

function sha256(buffer) {
	return createHash("sha256").update(buffer).digest("hex");
}

function align4(value) {
	return (value + 3) & ~3;
}

function validateManifestShape(manifest) {
	if (!manifest || typeof manifest !== "object") throw new Error("manifest is not an object");
	if (manifest.schemaVersion !== 1) throw new Error("manifest schemaVersion must be 1");
	if (manifest.tokenizer !== "wordpiece-compact-v1") {
		throw new Error(`unsupported manifest tokenizer: ${manifest.tokenizer}`);
	}
	if (!Number.isInteger(manifest.rows) || manifest.rows <= 0) throw new Error("manifest rows must be positive");
	if (!Number.isInteger(manifest.dim) || manifest.dim <= 0) throw new Error("manifest dim must be positive");
	if (!Number.isInteger(manifest.maxLength) || manifest.maxLength <= 0) {
		throw new Error("manifest maxLength must be positive");
	}
	if (typeof manifest.revision !== "string" || !manifest.revision) throw new Error("manifest revision missing");
	if (typeof manifest.modelId !== "string" || !manifest.modelId) throw new Error("manifest modelId missing");
	const files = manifest.files;
	if (!files || !files["model.safetensors"] || !files["vocab.bin"]) {
		throw new Error("manifest files must declare model.safetensors and vocab.bin");
	}
	for (const name of ["model.safetensors", "vocab.bin"]) {
		const spec = files[name];
		if (!Number.isInteger(spec.bytes) || spec.bytes <= 0) throw new Error(`invalid bytes for ${name}`);
		if (!/^[0-9a-f]{64}$/i.test(spec.sha256 ?? "")) throw new Error(`invalid sha256 for ${name}`);
	}
}

async function exists(path) {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

async function fetchAsset(name, revision, cacheDir) {
	const url = `${HF_BASE}/minishlab/blink-multilingual-64M-int8/resolve/${revision}/${name}`;
	const cachePath = cacheDir ? join(cacheDir, name) : undefined;
	if (cachePath && (await exists(cachePath))) return await readFile(cachePath);
	if (typeof fetch !== "function") throw new Error("global fetch is required to download model assets");
	const response = await fetch(url, { redirect: "follow" });
	if (!response.ok) throw new Error(`failed to download ${url}: HTTP ${response.status}`);
	const buffer = Buffer.from(await response.arrayBuffer());
	if (cachePath) {
		await mkdir(cacheDir, { recursive: true });
		await writeFile(cachePath, buffer);
	}
	return buffer;
}

function validateSafetensorsHeader(buffer, rows, dim) {
	if (buffer.byteLength < 8) throw new Error("model.safetensors is truncated");
	const headerLength = Number(buffer.readBigUInt64LE(0));
	if (!Number.isSafeInteger(headerLength) || headerLength <= 0 || 8 + headerLength > buffer.byteLength) {
		throw new Error("model.safetensors header length is invalid");
	}
	const header = JSON.parse(buffer.subarray(8, 8 + headerLength).toString("utf8"));
	const tensor = header.embeddings;
	if (!tensor) throw new Error("model.safetensors has no embeddings tensor");
	if (tensor.dtype !== "I8") throw new Error(`unexpected dtype ${tensor.dtype}`);
	if (!Array.isArray(tensor.shape) || tensor.shape.length !== 2) {
		throw new Error("embeddings tensor must be rank 2");
	}
	if (tensor.shape[0] !== rows || tensor.shape[1] !== dim) {
		throw new Error(
			`embeddings shape [${tensor.shape.join(", ")}] does not match manifest [${rows}, ${dim}]`,
		);
	}
	const [start, end] = tensor.data_offsets ?? [];
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end < start ||
		8 + headerLength + end > buffer.byteLength
	) {
		throw new Error("embeddings data_offsets are out of range");
	}
}

function compileVocab(tokenizerBuffer) {
	const json = JSON.parse(tokenizerBuffer.toString("utf8"));
	const model = json.model;
	if (model.type !== "WordPiece") throw new Error(`expected WordPiece, found ${model.type}`);
	if (model.unk_token !== "[UNK]") throw new Error(`unexpected unk token: ${model.unk_token}`);
	const idToToken = new Map();
	for (const [token, id] of Object.entries(model.vocab)) idToToken.set(id, token);
	for (const added of json.added_tokens) idToToken.set(added.id, added.content);
	const numTokens = idToToken.size;
	const maxId = Math.max(...idToToken.keys());
	if (numTokens !== maxId + 1) throw new Error(`id gaps: ${numTokens} vs ${maxId + 1}`);
	const unk = model.vocab["[UNK]"];
	if (!Number.isInteger(unk)) throw new Error("missing [UNK] id");

	const addedBits = new Uint8Array(Math.ceil(numTokens / 8));
	let maxAddedUnits = 0;
	for (const added of json.added_tokens) {
		addedBits[added.id >> 3] |= 1 << (added.id & 7);
		maxAddedUnits = Math.max(maxAddedUnits, added.content.length);
		for (const char of added.content) {
			if ((char.codePointAt(0) ?? 0) > 0xffff) throw new Error("non-BMP added tokens are unsupported");
		}
	}
	const firstMask = new Uint8Array(65536);
	for (const added of json.added_tokens) firstMask[added.content.charCodeAt(0)] = 1;

	let totalUnits = 0;
	for (let id = 0; id < numTokens; id += 1) {
		const token = idToToken.get(id);
		if (typeof token !== "string") throw new Error(`missing token id ${id}`);
		totalUnits += token.length;
	}
	const offsets = new Uint32Array(numTokens + 1);
	const chars = new Uint16Array(totalUnits);
	let pos = 0;
	for (let id = 0; id < numTokens; id += 1) {
		offsets[id] = pos;
		const token = idToToken.get(id);
		for (let index = 0; index < token.length; index += 1) chars[pos++] = token.charCodeAt(index);
	}
	offsets[numTokens] = pos;

	const tableSize = 1 << Math.ceil(Math.log2(Math.max(2, numTokens * 2)));
	const table = new Uint32Array(tableSize);
	for (let id = 0; id < numTokens; id += 1) {
		const start = offsets[id];
		const end = offsets[id + 1];
		let hash = 0x811c9dc5;
		for (let index = start; index < end; index += 1) {
			hash = Math.imul(hash ^ chars[index], 0x01000193) >>> 0;
		}
		let slot = hash & (tableSize - 1);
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
	out.writeUInt32LE(unk, 12);
	out.writeUInt32LE(model.max_input_chars_per_word ?? 100, 16);
	out.writeUInt32LE(maxAddedUnits, 20);
	out.writeUInt32LE(tableSize, 24);
	out.writeUInt32LE(offsetsPos, 28);
	out.writeUInt32LE(bitsPos, 32);
	out.writeUInt32LE(maskPos, 36);
	out.writeUInt32LE(tablePos, 40);
	out.writeUInt32LE(charsPos, 44);
	out.writeUInt32LE(totalUnits, 48);
	out.writeUInt32LE(addedBits.byteLength, 52);
	Buffer.from(offsets.buffer, offsets.byteOffset, offsets.byteLength).copy(out, offsetsPos);
	Buffer.from(addedBits.buffer, addedBits.byteOffset, addedBits.byteLength).copy(out, bitsPos);
	Buffer.from(firstMask.buffer, firstMask.byteOffset, firstMask.byteLength).copy(out, maskPos);
	Buffer.from(table.buffer, table.byteOffset, table.byteLength).copy(out, tablePos);
	Buffer.from(chars.buffer, chars.byteOffset, chars.byteLength).copy(out, charsPos);
	return out;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const manifestPath = resolve(args.manifest);
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	validateManifestShape(manifest);

	const tokenizerBuffer = await fetchAsset("tokenizer.json", manifest.revision, args.cache);
	const modelBuffer = await fetchAsset("model.safetensors", manifest.revision, args.cache);

	validateSafetensorsHeader(modelBuffer, manifest.rows, manifest.dim);
	const modelSpec = manifest.files["model.safetensors"];
	if (modelBuffer.byteLength !== modelSpec.bytes || sha256(modelBuffer) !== modelSpec.sha256.toLowerCase()) {
		throw new Error("model.safetensors does not match manifest bytes/sha256");
	}

	const vocabBuffer = compileVocab(tokenizerBuffer);
	const vocabSpec = manifest.files["vocab.bin"];
	if (vocabBuffer.byteLength !== vocabSpec.bytes || sha256(vocabBuffer) !== vocabSpec.sha256.toLowerCase()) {
		throw new Error("compiled vocab.bin does not match manifest bytes/sha256");
	}

	const outDir = resolve(args.out);
	await mkdir(outDir, { recursive: true });
	await copyFile(manifestPath, join(outDir, "manifest.json"));
	await writeFile(join(outDir, "vocab.bin"), vocabBuffer);
	await writeFile(join(outDir, "model.safetensors"), modelBuffer);

	if (!args.assetsOnly) {
		for (const name of ["package.json", "README.md", "LICENSE"]) {
			await copyFile(join(PACKAGE_DIR, name), join(outDir, name));
		}
	}
	console.log(
		`prepared ${args.assetsOnly ? "model assets" : "model package"} in ${outDir} ` +
			`(model.safetensors ${modelBuffer.byteLength} bytes, vocab.bin ${vocabBuffer.byteLength} bytes)`,
	);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});