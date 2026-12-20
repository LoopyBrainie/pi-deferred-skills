import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = join(projectRoot, "model-package");

describe("pi-skills-defer-model package metadata", () => {
	it("declares the exact publish allowlist and manifest export", () => {
		const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as {
			name: string;
			version: string;
			type: string;
			exports: Record<string, string>;
			files: string[];
			license: string;
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
			optionalDependencies?: Record<string, string>;
		};
		expect(pkg.name).toBe("pi-skills-defer-model");
		expect(pkg.version).toBe("0.1.0-alpha");
		expect(pkg.type).toBe("module");
		expect(pkg.license).toBe("MIT");
		expect(pkg.exports).toEqual({
			"./manifest.json": "./manifest.json",
		});
		expect("main" in pkg).toBe(false);
		expect(pkg.files).toEqual([
			"manifest.json",
			"vocab.bin",
			"model.safetensors",
			"README.md",
			"LICENSE",
		]);
		expect(pkg.dependencies ?? {}).toEqual({});
		expect(pkg.devDependencies ?? {}).toEqual({});
		expect(pkg.optionalDependencies ?? {}).toEqual({});
	});

	it("locks the fixed model revision, shape and asset digests", () => {
		const manifest = JSON.parse(readFileSync(join(packageDir, "manifest.json"), "utf-8")) as {
			schemaVersion: number;
			modelId: string;
			revision: string;
			rows: number;
			dim: number;
			maxLength: number;
			tokenizer: string;
			files: Record<string, { bytes: number; sha256: string }>;
		};
		expect(manifest.schemaVersion).toBe(1);
		expect(manifest.modelId).toBe("minishlab/blink-multilingual-64M-int8");
		expect(manifest.revision).toBe("6221f95907a4522e78e9e7663ec65bf86edcffa7");
		expect(manifest.rows).toBe(250000);
		expect(manifest.dim).toBe(256);
		expect(manifest.maxLength).toBe(8192);
		expect(manifest.tokenizer).toBe("wordpiece-compact-v1");
		expect(manifest.files).toEqual({
			"model.safetensors": {
				bytes: 64000088,
				sha256: "728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d",
			},
			"vocab.bin": {
				bytes: 5464588,
				sha256: "093ed8f4daf34600d5d809297cb976a6407f0a8a31c2783fe67aae9f38a218a7",
			},
		});
		for (const spec of Object.values(manifest.files)) {
			expect(spec.sha256).toMatch(/^[0-9a-f]{64}$/);
		}
	});

	it("ships the manifest, docs, license and a zero-dependency asset script", () => {
		for (const name of ["README.md", "LICENSE", "scripts/prepare-assets.mjs"]) {
			expect(existsSync(join(packageDir, name))).toBe(true);
		}
		expect(existsSync(join(packageDir, "index.js"))).toBe(false);
		const script = readFileSync(join(packageDir, "scripts/prepare-assets.mjs"), "utf-8");
		for (const line of script.split("\n")) {
			const match = line.match(/^import\s+.*from\s+["']([^"']+)["']/);
			if (match) expect(match[1]).toMatch(/^node:/);
		}
		expect(script).toContain("--assets-only");
		expect(script).not.toContain('"index.js"');
		expect(script).not.toContain("from \"@huggingface/tokenizers\"");
	});

	it("does not commit built model assets into the repository", () => {
		expect(existsSync(join(packageDir, "vocab.bin"))).toBe(false);
		expect(existsSync(join(packageDir, "model.safetensors"))).toBe(false);
		expect(readFileSync(join(projectRoot, ".gitignore"), "utf-8")).toContain("model-package/dist/");
		expect(readFileSync(join(projectRoot, ".containerignore"), "utf-8")).toContain("model-package/dist");
	});
});