# model-package scripts

## Overview

`prepare-assets.mjs` is the zero-dependency ESM asset builder for the optional
`pi-skills-defer-model` package. It downloads the pinned
`minishlab/blink-multilingual-64M-int8` revision from Hugging Face, validates
the safetensors header and digests against `model-package/manifest.json`,
compiles the compact WordPiece vocabulary (`vocab.bin`, format `BVOC` v1), and
writes the runtime assets (or a complete publishable package directory). It
only imports Node built-ins (`node:crypto`, `node:fs/promises`, `node:path`,
`node:url`).

## Interface

CLI entry: `node model-package/scripts/prepare-assets.mjs --out <dir> [options]`
(parsed by internal `parseArgs`; unknown arguments throw and `--out` is
required).

| Flag | Meaning |
|---|---|
| `--out <dir>` | Required output directory. |
| `--assets-only` | Write only `manifest.json`, `vocab.bin` and `model.safetensors` (no package metadata files). |
| `--manifest <path>` | Alternate manifest file; defaults to `DEFAULT_MANIFEST` (`../manifest.json` relative to the script). |
| `--cache <dir>` | Reuse already downloaded `tokenizer.json` and `model.safetensors` from this cache directory, saving fetched files there. |

Output files: `manifest.json` (copied from the manifest path), `vocab.bin`,
`model.safetensors`; without `--assets-only`, also copies `package.json`,
`README.md` and `LICENSE` from `PACKAGE_DIR` (the `model-package/` directory).

Internal top-level definitions (module-private; no exports):
`PACKAGE_DIR`, `DEFAULT_MANIFEST`, `HF_BASE`, `parseArgs`, `sha256`,
`align4`, `validateManifestShape`, `exists`, `fetchAsset`,
`validateSafetensorsHeader`, `compileVocab`, `main`.

## Invariants

- Manifest validation (`validateManifestShape`): object; `schemaVersion === 1`;
  `tokenizer === "wordpiece-compact-v1"`; positive integer `rows`, `dim`,
  `maxLength`; non-empty string `revision` and `modelId`; `files` declares
  both `model.safetensors` and `vocab.bin`, each with positive integer
  `bytes` and a 64-hex `sha256`.
- Downloads come from
  `${HF_BASE}/minishlab/blink-multilingual-64M-int8/resolve/${revision}/${name}`
  using global `fetch`; a missing `--cache` file is written to the cache
  directory (recursive mkdir) after a successful download.
- Safetensors validation (`validateSafetensorsHeader`): 8-byte little-endian
  header length; JSON header with an `embeddings` tensor; `dtype === "I8"`;
  rank 2 shape equal to `[manifest.rows, manifest.dim]`; `data_offsets`
  integers with `0 <= start <= end` and `8 + headerLength + end` within file.
- Byte and digest checks before writing: `model.safetensors` must match the
  manifest `bytes` and `sha256`; the compiled `vocab.bin` must match the
  manifest `bytes` and `sha256`. The cached `tokenizer.json` is not
  digest-checked, but the compiled vocabulary is verified.
- Vocabulary compilation (`compileVocab`): tokenizer JSON model must be
  WordPiece with `unk_token === "[UNK]"`; token ids are contiguous
  `0..numTokens-1`; added tokens must be BMP (no code point > `0xffff`).
  Produces the 96-byte little-endian header (`"BVOC"`, version 1, token
  count, `unkId`, `maxInputChars`, `maxAddedUnits`, power-of-two `tableSize`,
  section offsets, `totalUnits`, `bitsLen`) followed by 4-byte-aligned
  sections: uint32 token offsets, added-token bitset, 64 KiB first-char mask,
  `tableSize` FNV-1a open-addressing table (`0x811c9dc5` / `0x01000193`,
  entries `id + 1`, `0` = empty, slots sized `>= numTokens * 2`), and UTF-16LE
  token characters. This layout matches `src/semantic.ts:CompactWordPiece`.
- The script has no third-party dependencies; `model-package.test.ts`
  enforces that every `import ... from` specifier starts with `node:`.

## Side Effects

- **Network**: `fetchAsset` performs HTTPS downloads from
  `huggingface.co` when a cache entry is absent and `fetch` is available.
- **Filesystem**: creates the output directory recursively, copies the
  manifest, writes `vocab.bin` and `model.safetensors`, optionally writes
  cache files and package metadata files (`package.json`, `README.md`,
  `LICENSE`).
- **Output**: `console.log` prints a one-line preparation summary to stdout;
  `main().catch` writes the error message to stderr and sets
  `process.exitCode = 1`.
- **Import-time execution**: `main()` is invoked at module top level, so
  importing the script executes the CLI flow and processes `process.argv`.

## Verification

- Run: `bun run test test/model-package.test.ts`