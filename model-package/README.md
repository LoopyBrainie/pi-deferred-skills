# pi-skills-defer-model

## Overview

Optional offline model assets for `pi-skills-defer`'s semantic trigger
supplement.

The package carries the fixed revision
`minishlab/blink-multilingual-64M-int8@6221f95907a4522e78e9e7663ec65bf86edcffa7`
(MIT) as two runtime files:

- `vocab.bin` — precompiled compact WordPiece vocabulary
  (`wordpiece-compact-v1`, 5,464,588 bytes).
- `model.safetensors` — int8 embedding table `[250000, 256]`
  (64,000,088 bytes).

`manifest.json` is the single source of truth for the model revision, shape,
file sizes and SHA-256 hashes. `pi-skills-defer` validates it at load time and
falls back to lexical search when the package is absent or any asset fails
validation. There is no network access at runtime.

## Subdirectories & Boundaries

- [scripts](https://github.com/LoopyBrainie/pi-deferred-skills/blob/main/model-package/scripts/README.md) — `prepare-assets.mjs`: zero-dependency asset
  builder that downloads the pinned revision, validates assets against
  `manifest.json`, compiles `vocab.bin`, and writes the model package.

## Install

The main package declares this package in `optionalDependencies` pinned to the
exact version `0.1.0-alpha`, so a normal install of `pi-skills-defer` fetches it when
registry installation of optional dependencies is enabled. If you prefer
lexical-only operation, set `semanticEnabled: false` in `pi-skills-defer`'s
`config.json` (or omit optional dependencies during install). Install it
explicitly with:

```bash
npm install pi-skills-defer-model
```

## Offline or custom location

Mount or copy a directory containing `manifest.json`, `vocab.bin` and
`model.safetensors`, then point `config.json` at it:

```json
{
  "version": 1,
  "modelDir": "/opt/pi-skills-defer-model"
}
```

`modelDir` may be absolute or relative to the session working directory. An
explicit `modelDir` is authoritative: if it fails validation, `pi-skills-defer`
warns once and falls back to lexical search instead of trying the installed
package. `semanticEnabled: false` disables semantic loading entirely while
keeping the lexical trigger pipeline.

## Building the assets

The assets are generated offline on demand with the repository script:

```bash
node model-package/scripts/prepare-assets.mjs --assets-only --out /tmp/model
# or build the complete publishable directory:
node model-package/scripts/prepare-assets.mjs --out model-package/dist
```

The script downloads the fixed revision from Hugging Face, verifies the
safetensors header and SHA-256 digests against `manifest.json`, compiles
`vocab.bin`, verifies its digest, and writes the package files. Use
`--manifest <path>` to use an alternate manifest file (defaults to
`model-package/manifest.json`), and `--cache <dir>` to reuse already downloaded
`tokenizer.json` and `model.safetensors` files.

## License

The model weights and vocabulary derive from
`minishlab/blink-multilingual-64M-int8`, distributed under the MIT license.
See `LICENSE` and the upstream model card for attribution.