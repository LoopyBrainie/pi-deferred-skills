# 行为测试修复提案：Bun 自动安装隔离与 setting stderr 断言

- **Author:** Brra1n0
- **Status:** Draft
- **Date:** 2026-12-23

---

## Overview

2026-12-23 的文档同步提交 `37774a2` 已修正版本号与状态记录，并把干净容器行为测试结果记为“46 项场景 41 通过、5 失败”。本提案针对剩余 5 项失败做事实核查并提出修复方案。

核查结论：5 项失败全部来自测试装置本身，不是 `pi-skills-defer` 的生产行为偏离设计。

- 4 项 `availability:` 超时来自容器内 Bun 运行时对缺失可选依赖的自动安装行为。
- 1 项 `command: setting CLI forms...` 失败来自测试期望 stderr 只有命令输出，与设计规定的 `session_start` 语义模型告警行为冲突。

修复范围限定在行为测试容器、单个行为场景配置与相应文档；生产源码保持不变。生产 Bun 运行时下的依赖解析加固不在本提案范围内，见 [Non-Goals](#non-goals) 与 [Risks & Mitigations](#risks--mitigations)。

## Terminology & Environment

- **pi**：宿主 CLI `@earendil-works/pi-coding-agent`；本提案以 pi 1.10.0 的容器镜像运行行为测试。
- **default / deferred**：`pi-skills-defer` 把可见技能分为 default（完整描述、原生渲染）与 deferred（仅列 name + location，按需搜索/读取）。
- **语义 / 词法**：语义模式使用本地 int8 模型做按需发现；模型不可用时降级为词法搜索（缺包静默，显式无效 `modelDir` 告警一次）。
- **行为测试装置**：`test/behavior/run-behavior.mjs` 在 `pi-skills-defer-behavior:local` 镜像内执行隔离场景；`strict probes` 指 3 项严格探针；`SEPARATE_CONFIG` 是 `test/behavior/run-behavior.mjs:77-83` 的共享基础配置，不得原地修改。
- **`session_start`**：pi 会话启动事件；当 `enabled && semanticEnabled`（`semanticEnabled` 默认 true）时，插件在后台预加载语义模型。
- **RPC / print**：pi 的非交互运行模式；`/skills setting` 是插件设置子命令，本提案涉及 `modelDir`（显式模型目录，`null` 清除）。
- **场景前缀**：`availability:` 与 `command:` 是行为测试场景名称前缀。

## The Problem

### 事实核查基线

核查对象：当前 `dev` 工作区（基于 `37774a2`，工作区干净）、pi 1.10.0 容器镜像、gitignored 的行为测试产物 `test/behavior/artifacts/report.json`。

1. 快速套件：`bun run typecheck` 退出码 0；`bun run test` 22 个文件 552/552 通过。
2. 默认容器行为测试：`report.json` 的 `checkedAt` 为 `2026-12-23T08:22:07.700Z`，46 项核心场景中 41 通过、5 失败，`ok: false`；3/3 strict probes 通过。
3. 5 项失败：
   - `command: setting CLI forms validate, write and keep stdout clean`
   - `availability: skills_search tool results dedupe later pushes`（超时）
   - `availability: name-only entries dedupe and upgrade`（超时）
   - `availability: compaction drops old updates and allows resending`（超时）
   - `availability: responses protocol tool loop works`（超时）
4. 语义评测门禁：`run-semantic-eval.mjs` 退出码 0，`ok: true`，331 技能 / 323 deferred，回放 6/6，CI 51/51，全部门禁为 true。

### F1：精确 stderr 断言与设计告警契约冲突

证据位置：

- 场景代码：`test/behavior/run-behavior.mjs:1606` 起的 `command: setting CLI forms validate, write and keep stdout clean`。
- 该场景初始配置为 `SEPARATE_CONFIG`，其中没有设置 `semanticEnabled`，因此使用默认值 `true`（`src/config-schema.ts:17`）。
- 场景先执行 `/skills setting modelDir /models/my model dir`，将无效绝对路径写入 `config.json`；下一次独立 CLI 调用执行 `/skills setting modelDir null`。
- 下一次 CLI 启动时，插件在 `session_start` 读取到上一轮写入的无效 `modelDir`。设计规定 `enabled && semanticEnabled` 时在 `session_start` 后台预加载语义模型（`src/index.ts:348` 附近）；显式 `modelDir` 是唯一候选（`resolveModelCandidates`，`src/semantic.ts:667-692`），加载失败经 `loadWithCandidates`（`src/semantic.ts:880-913`）与 `warnUnavailable`（`src/semantic.ts:872-878`）告警一次并降级词法。
- 因此该次调用 stderr 实际有两行：命令成功文案 + `[pi-skills-defer] semantic model unavailable (model-dir-invalid); ...`。测试在 `test/behavior/run-behavior.mjs:1666` 用严格相等只接受第一行，于是失败。

事实判断：这是测试断言与设计冲突，不是插件缺陷。`pi-skills-defer-设计.md` §4.4.1（第 374 行）与 §6 第 22 项（第 574 行）、`CLAUDE.md:56` 不变量 11 明确要求显式 `modelDir` 失败时告警且 `semanticEnabled` 默认 true；另一场景 `availability: invalid modelDir warns once and lexical still pushes`（`test/behavior/run-behavior.mjs:3025` 附近）已经专门覆盖这一告警行为。

### F2：Bun 运行时自动安装导致超时与外网依赖

证据位置与链条：

1. 镜像中的 pi wrapper 在 `test/behavior/Containerfile:21` 直接执行 `bun <pi-cli-bundle> "$@"`，没有禁用 Bun 自动安装。
2. 镜像内 Bun 版本为 1.4.5，默认 `--install=auto`；`bun --help` 说明其会在缺少 `node_modules` 时自动安装缺失依赖。
3. 根包 `package.json:50-51` 声明 `optionalDependencies.pi-skills-defer-model: "0.1.0-alpha"`；镜像内 `/opt/pi-skills-defer` 没有 `node_modules`。
4. 默认模型解析路径 `defaultResolvePackageManifest`（`src/semantic.ts:658-665`）调用 `createRequire(import.meta.url).resolve("pi-skills-defer-model/manifest.json")`。在 Bun 自动安装模式下，这个解析调用触发从 npm 下载并解压 `pi-skills-defer-model@0.1.0-alpha`。
5. 该版本已经发布到 npm registry（`pi-skills-defer-model` 当前版本为 `0.0.0-stage` 与 `0.1.0-alpha`，`latest` 为 `0.1.0-alpha`），包内包含约 64 MB 的 `model.safetensors` 与约 5.4 MB 的 `vocab.bin`。
6. 每个场景开始时 `prepareCase` 执行 `rmSync(ROOT, { recursive: true, force: true })`（`test/behavior/run-behavior.mjs:173`），同时清掉 `HOME`、`XDG_CACHE_HOME` 与 `TMPDIR`。因此每个加载插件、默认 `semanticEnabled` 且未配置 `modelDir` 的 CLI 启动都会重新下载并解压这套约 70 MB 资产，行为测试不再离线，启动耗时波动；部分 RPC 或工具循环场景超过 `RUN_TIMEOUT_MS = 30_000`（`test/behavior/run-behavior.mjs:18`）而失败。
7. 4 个超时场景全部是这种首次启动等待超时：3 个在 RPC 首轮等待 `response p1` 超时（`records` 为空），1 个 print 模式工具循环超时。

验证实验：在一个未改仓库的一次性容器中，仅把 pi wrapper 的 `bun` 调用加上 `--no-install` 后重跑 46 项行为测试，结果为 45/46 通过，3/3 strict probes 通过；唯一剩余失败是 F1 的 stderr 断言。该实验记录对应 `checkedAt: 2026-12-23T08:26:20.135Z`，可按“修改 wrapper 单行后重建镜像并使用 `--network=none` 运行”的相同步骤复现。

事实判断：4 项超时与离线约束被破坏的根因是行为测试容器的 Bun 调用方式，而不是插件逻辑或新增的 `availability` 功能回归。`test/README.md` 声明“行为测试默认不依赖真实凭据或外网”，设计 §8.1 也写明行为测试离线（`PI_OFFLINE=1`）；但 Bun 自动安装不读取 `PI_OFFLINE`，仍会访问 npm registry。

## Goals

- 恢复行为测试的离线、确定性执行：不访问 npm registry，也不依赖每个场景重新解包模型资产。
- 干净容器核心行为测试达到 46/46 通过、3/3 strict probes 通过，`report.json.ok === true`，退出码 0（实现后实测确认的预期结果）。
- 不删除场景、不弱化必过断言、不修改生产插件的语义告警行为；明确记录 F1 场景的覆盖边界。
- 重建镜像后可复现验证；同步更新测试说明与设计文档中的结果记录。

## Non-Goals

- 不改变 `pi-skills-defer` 生产代码的语义加载、告警或 `session_start` 行为。
- 不加固生产代码的 `defaultResolvePackageManifest`：在 Bun 宿主且无 `node_modules` 的生产环境中，该加固需要自行处理模块解析、符号链接、pnpm/exports/workspace 边界与额外测试，属于独立后续；Bun-hosted pi 不在本次支持的生产运行时矩阵内，残余风险记录于 [Risks & Mitigations](#risks--mitigations)。
- 不把 `pi-skills-defer-model` 预装进行为测试镜像的 `node_modules`，避免所有场景默认加载模型、改变已有行为基线与资源开销。
- 不新增测试场景，不重写行为测试 runner 的超时模型。
- 不改变语义评测的判定逻辑与阈值、不改变 TUI 手工验收与真实 provider opt-in 冒烟的场景行为；只保证容器内脚本调用在无网络时可解析依赖，并在文档说明手工 TUI / `run-real.mjs` 需显式配置 `modelDir`。
- 不在本提案中处理 `pi-skills-defer-设计.md` §10 的历史评审记录（第 835、854、870 行附近仍保留旧版本号与“未容器复验”等历史表述）；这些属于历史评审记录，不重新列为待修文档漂移。

## Resolved Questions

- **Question 1（已裁决，范围外）**：不加固生产代码的 `defaultResolvePackageManifest`，不在本次修改 `src/semantic.ts`。测试容器通过 wrapper `--no-install` 与 `NODE_PATH` 保持离线；生产 Bun 环境下的自动安装作为已记录残余风险单独跟踪。Alternative D 保留为被拒绝方案。
- **Question 2（已裁决）**：修复完成后在 `pi-skills-defer-设计.md` §10 追加第十四轮记录，并更新当前结果字段；2026-12-23 的 41/46 失败记录作为历史摘要保留，不重写为 46/46。

## Critical User Journeys (CUJs)

### CUJ 1：离线重跑干净容器行为测试

- **Given**：工作区位于修复后的提交；重新构建 `pi-skills-defer-behavior:local` 镜像（镜像基于锁定的 Bun 1.4.5）。
- **When**：按 `test/README.md` 的默认 `podman run --network=none` 命令运行 `run-behavior.mjs`（OS 级断网作为离线证明）。
- **Then**（实现后预期，待实测确认）：46 项核心场景全部通过，3/3 strict probes 通过，`report.json.ok` 为 `true`，进程退出码 0；运行过程中不出现对 `pi-skills-defer-model` 的下载。

### CUJ 2：setting CLI 表单场景恢复确定性

- **Given**：运行 `command: setting CLI forms validate, write and keep stdout clean` 场景，初始配置使用按场景隔离的 `semanticEnabled: false`。
- **When**：场景设置 `modelDir` 为带空格的无效路径，随后清空为默认值。
- **Then**：该场景只断言 setting 命令自身的输出与写盘结果，stderr 精确等于单行命令文案；无效 `modelDir` 的告警仍由专门的 `availability: invalid modelDir warns once and lexical still pushes` 场景验证。

### CUJ 3：语义评测门禁不回退

- **Given**：容器内 `NODE_PATH` 指向全局安装的 pi 依赖，容器内 `bun` 脚本调用带 `--no-install`。
- **When**：在 `--network=none` 下运行 `bun --no-install /opt/pi-skills-defer/test/behavior/run-semantic-eval.mjs`。
- **Then**：`ok: true`，331 技能 / 323 deferred，回放 6/6，CI 51/51，全部门禁为 true。

## Technical Plan (Architecture)

### 修复 F1：隔离 setting CLI 场景的语义预加载副作用

在 `test/behavior/run-behavior.mjs` 的 `command: setting CLI forms validate, write and keep stdout clean` 场景中，把 `prepareCase` 的初始配置改为按场景新建的 `{ ...SEPARATE_CONFIG, semanticEnabled: false }`，不修改模块级共享的 `SEPARATE_CONFIG`（`test/behavior/run-behavior.mjs:77-83`），并在场景上方加注释说明原因。这样：

- 写入无效 `modelDir` 后再由下一次 CLI 调用清空时，不会触发 `session_start` 语义预加载告警，stderr 恢复确定性单行；
- 场景继续验证 `modelDir` 带空格写入、`null` 清空、写盘结果、stdout 干净与 JSON 模式；
- 覆盖边界明确：本场景专注 CLI 表单契约，不再覆盖“默认 `semanticEnabled: true` 下 `/skills setting` 写入无效 `modelDir` → 下一会话告警”的组合；该告警契约由 `availability: invalid modelDir warns once and lexical still pushes` 场景以预置配置覆盖。

### 修复 F2：容器全 Bun 入口离线化

在 `test/behavior/Containerfile` 中：

- 固定基础镜像 `FROM oven/bun:1.4.5`，并加入构建期断言：检查 `bun --version` 为 `1.4.5`，并做缺包 `--no-install` smoke check（在无 `node_modules` 的 `/opt/pi-skills-defer` 中解析 `pi-skills-defer-model/manifest.json` 必须立即失败而不是自动安装）。
- 增加 `ENV NODE_PATH=/root/.bun/install/global/node_modules`，让无 `node_modules` 的镜像内脚本能解析全局安装的 `@earendil-works/*` 依赖而无需网络。
- 把 pi wrapper 的执行命令改为带 `--no-install` 的 Bun 调用，并更新注释说明禁用自动安装是为了保持离线并模拟 Node 对缺失可选依赖立即失败的行为。
- 容器内脚本调用统一带 `--no-install`：包括 `test/release/run-release-pipeline.sh` 中的 Bun 调用，以及 `test/README.md`、`test/behavior/README.md` 文档化的容器内 Bun 命令。

这样：

- 缺失的可选包解析会立即失败并保持“缺包且未配置 `modelDir` 时静默降级为纯词法”的设计行为；
- 行为测试容器不访问 npm registry，恢复 `test/README.md` 与设计 §8.1 的离线约束；
- 与生产 pi 在 Node 上解析缺失模块的行为一致，不改变插件源码；
- 副作用：wrapper 的 `--no-install` 作用于整个 pi 进程的模块解析。容器内手工 TUI 与 `run-real.mjs` 默认 `semanticEnabled: true`、`modelDir: null`，因此默认走词法；如需验证语义模型，须在 `test/behavior/README.md` 明确要求显式配置 `modelDir: "/opt/pi-skills-defer-model"`。

数据流变化：

```text
修复前：pi wrapper(bun) -> plugin load -> session_start preload
        -> defaultResolvePackageManifest -> require.resolve
        -> Bun auto-install -> npm 下载/解压模型 -> 超时风险/外网依赖

修复后：pi wrapper(bun --no-install) -> plugin load -> session_start preload
        -> defaultResolvePackageManifest -> require.resolve 立即失败
        -> 缺包静默降级词法 -> 测试继续，离线且快速

容器内评测脚本：NODE_PATH=.../global/node_modules + bun --no-install
        -> 从全局 node_modules 解析 @earendil-works/* -> 不触发网络安装
```

### 验证与记录更新

1. 重建镜像，确认构建期 Bun 版本断言与缺包 smoke check 通过，镜像内源码与本地一致。
2. 以 `--network=none` 作为默认验收命令运行核心行为测试（OS 级断网证明离线）。
3. 在 `--network=none` 下运行语义评测脚本（带 `--no-install`；如复跑则更新报告 `checkedAt` 与数值，否则保持原记录并注明未复跑）。
4. 运行本地 `bun run typecheck` 与 `bun run test`（22 个文件 552/552 通过；本提案不新增单元测试，也不包含已移出范围的生产源码加固）。
5. 按实测结果更新 `test/behavior/README.md`、`test/README.md`、`pi-skills-defer-设计.md`、`CLAUDE.md` 与 `CHANGELOG.md`。

## Alternatives Considered

### Alternative A：增大 `RUN_TIMEOUT_MS` 或增加重试

- **Pros**：改动最小，可能让部分超时场景通过。
- **Cons**：仍然每个场景访问 npm、下载并解压约 70 MB 资产，违反离线测试原则；不同网络条件下耗时仍会波动，把等待网络下载当作正常基线不可接受。
- **未采用原因**：没有消除根因，无法满足“默认不依赖外网”的约束。

### Alternative B：在场景间复用 Bun 缓存或预热全局缓存

- **Pros**：后续场景不再重复下载，可能减少超时。
- **Cons**：首次运行仍依赖网络；缓存位置与镜像隔离规则需要额外设计，且会掩盖缺失可选包时的解析行为。
- **未采用原因**：离线确定性仍不成立，且改变隔离工作区的语义。

### Alternative C：在镜像构建阶段安装 `pi-skills-defer-model` 到 `/opt/pi-skills-defer/node_modules`

- **Pros**：不再需要运行时下载，所有场景都能解析到本地包。
- **Cons**：所有默认开启 `semanticEnabled` 的场景都会实际加载模型，增加启动时间与 RSS，可能改变既有词法场景的触发结果；也检测不到“缺包静默”路径；镜像已烘焙 `/opt/pi-skills-defer-model`，再安装 npm 包会重复约 70 MB 模型资产并增大镜像层。
- **未采用原因**：改变了 46 项行为测试的运行时基线，超出本次修复范围。

### Alternative D：仅改插件 `defaultResolvePackageManifest`，用 `require.resolve.paths` 加文件存在性检查避免 Bun 自动安装

- **Pros**：在任意 Bun 运行环境中都保证缺包静默，不依赖 wrapper 标志。
- **Cons**：相当于在插件内重新实现一部分模块解析，需要覆盖 `node_modules` 搜索路径、符号链接、pnpm/exports/workspace 与打包场景的新测试。
- **未采用原因**：范围和风险大于当前测试修复（本提案已裁决为范围外）；保留为被拒绝方案，并记录生产 Bun 残余风险。

### Alternative E：放宽 setting 场景的 stderr 断言，接受两行输出

- **Pros**：保留默认 `semanticEnabled: true` 配置，直接反映两行 stderr 的行为。
- **Cons**：stderr 第二行来自 `session_start` 后台异步预加载副作用，并非该场景的断言对象；该场景同时承担设置写入与告警输出两种断言，排查失败时更难定位；`session_start` 告警已有专门场景覆盖。
- **未采用原因**：隔离该场景配置更确定；不采用“行序竞争”作为理由，因为告警行与命令输出没有已证明的顺序契约。

---

## Risks & Mitigations

| 风险 / 失败模式 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 生产 Bun 宿主在无 `node_modules` 时仍触发 `pi-skills-defer-model` 自动安装 | ~70 MB 网络下载、启动延迟与供应链暴露 | 明确不在本提案范围；Bun-hosted pi 不在支持矩阵；Node 宿主与标准安装不受影响；作为独立后续跟踪 | 关闭 Open Question 1；不修改 `src/`；在风险表与 Non-Goals 记录 |
| `oven/bun:1` 浮动标签未来改变 `--install=auto` 语义 | 重建镜像后静默恢复网络安装或启动失败 | 固定 `oven/bun:1.4.5`，增加 `bun --version` 与缺包 `--no-install` 构建期断言 | 构建期断言失败即阻断；`test/behavior/README.md` 记录 Bun 版本 |
| `--no-install` 作用于整个 pi 进程，手工 TUI / `run-real.mjs` 默认不解析烘焙模型 | 语义测试看似通过但实际走词法 | 文档要求显式配置 `modelDir: "/opt/pi-skills-defer-model"`（或配置文件）后再跑语义验证 | README 说明；手工语义检查配置生效 |
| 容器内其他裸 `bun` 入口（语义评测、Anthropic payload、release 脚本）无 `node_modules` | `--no-install` 下报 `Cannot find module`，或默认 `bun` 触发网络安装 | `ENV NODE_PATH=/root/.bun/install/global/node_modules`；所有容器内 `bun` 调用带 `--no-install` | `--network=none` 运行语义评测，确认 `ok: true`（一次性实测：331/323、6/6、51/51） |
| F1 场景关闭 `semanticEnabled` 后丢失“默认配置 + setting 写无效 `modelDir` → 下一会话告警”的组合 | 该组合不再由 setting 场景直接覆盖 | 明确覆盖边界；`availability: invalid modelDir...` 场景覆盖告警契约；在场景代码加注释 | 两个场景均通过；文档记录覆盖边界 |
| `--network=none` 未成为默认验收命令，仍可能绕过离线证明 | 网络依赖在常规运行中潜伏 | CUJ 1、验收标准与两处测试文档的默认 `podman run` 直接带 `--network=none`；`podman build` 仍需网络并单独注明 | 默认命令在断网下 46/46 预期通过；任何隐式下载都会失败 |
| 46/46 在实现前只是预测，可能被误记为已实测 | 文档记录失真 | 设计文档中标注为预期值；Phase 2/3 记录实际 `checkedAt` 与报告路径后才改为实测结果 | 验收检查核对报告 `ok` 与实际运行记录 |

---

## Non-Functional Requirements

- **离线与确定性**：修复后核心行为测试不得访问 npm registry 或其他外网服务；默认验收命令带 `--network=none`；每个场景仍使用隔离的 `HOME`、`XDG_*`、`TMPDIR` 与 agent 目录。
- **兼容性**：`--no-install` 与 `NODE_PATH` 只影响镜像内的 Bun 调用方式，不改变 Node 下 pi 的模块解析，也不修改生产插件包内容；手工 TUI / `run-real.mjs` 的语义测试需显式配置 `modelDir`。
- **性能**：消除每个场景重复下载/解压模型资产的耗时，行为测试启动延迟不再受网络影响。
- **可回滚性**：改动限定在容器文件、容器脚本与一个测试场景配置和文档；回滚不会影响运行时模块与持久化数据格式。
- **安全**：不引入凭据、密钥或新的外部依赖；不改变行为测试对原始请求体捕获与断言的既有规则。
- **测试完整性**：不弱化必过断言，不删除场景，不以插件 helper 与自身比较替代真实请求体对照。

## Detailed Implementation

以下列出需要修改的文件与理由；不包含实际实现代码。

1. `test/behavior/Containerfile`
   - 将基础镜像固定为 `FROM oven/bun:1.4.5`，加入 `bun --version` 等于 `1.4.5` 与缺包 `--no-install` 立即失败的构建期断言/smoke check。
   - 增加 `ENV NODE_PATH=/root/.bun/install/global/node_modules`。
   - 修改 pi wrapper 的生成行：在 `bun` 后增加 `--no-install`；更新 wrapper 上方注释说明离线目的与模拟 Node 缺失依赖立即失败的行为。
   - 理由：修复 F2 的 4 项超时，恢复离线约束，锁定 Bun 语义并让容器内脚本可离线解析全局依赖。

2. `test/behavior/run-behavior.mjs`
   - 在 `command: setting CLI forms validate, write and keep stdout clean` 场景的 `prepareCase` 初始配置中使用全新对象 `{ ...SEPARATE_CONFIG, semanticEnabled: false }`（不得修改 `test/behavior/run-behavior.mjs:77-83` 的共享 `SEPARATE_CONFIG`，否则会破坏 `test/behavior/run-behavior.mjs:3043` 附近的告警断言）。
   - 在场景上方加注释说明：本场景专注 CLI 表单契约；禁用语义预加载避免无效 `modelDir` 在下一会话触发告警；告警契约由 `availability: invalid modelDir warns once and lexical still pushes` 场景覆盖。
   - 理由：修复 F1 的 stderr 断言冲突，保持按场景隔离与可变共享配置安全。

3. `test/release/run-release-pipeline.sh`
   - 为第 90、102、115 行的容器内 `bun` 调用增加 `--no-install`。
   - 理由：统一容器内 Bun 入口的离线调用方式，避免 release 流水线在无 `node_modules` 镜像中触发网络安装。

4. `test/behavior/README.md`
   - 更新 Build and run 部分：基础镜像 `oven/bun:1.4.5`、wrapper 与容器脚本 `--no-install`、`NODE_PATH=/root/.bun/install/global/node_modules`；默认 `podman run` 命令加上 `--network=none`（注明 `podman build` 仍需网络）；语义评测与 Anthropic payload 的容器/文档命令加 `--no-install`。
   - 更新 Recorded clean-container result：补记修复后的实际复跑结果（Phase 2 实测后填 `checkedAt`、46/46 核心场景、3/3 strict probes、`report.json.ok === true`、退出码 0）；保留 2026-12-20 通过基线（40/40、`ok: true`）与 2026-12-23 失败记录（41/46、`ok: false`）的历史摘要；将 46/46 在实测前标为预期值。
   - 在 Interactive manual test 中说明：由于 wrapper 使用 `--no-install`，手工 TUI 与 `run-real.mjs` 如需测语义模型，须显式配置 `modelDir: "/opt/pi-skills-defer-model"`（或配置文件）。
   - 更新语义评测当前结果时：如复跑则更新 `checkedAt` 与数值，否则保留原 `checkedAt: 2026-12-23T08:24:13.430Z` 记录并注明未复跑。
   - 理由：文档必须反映新的离线机制、手工测试配置要求与真实结果。

5. `test/README.md`
   - 更新第 58 行附近的评审轮次为“第十四轮”。
   - 更新“构建镜像”说明（第 70-76 行附近）：基础镜像 `oven/bun:1.4.5`、wrapper 与容器内脚本带 `--no-install`、`ENV NODE_PATH`，并注明手工 TUI / `run-real.mjs` 语义测试需配置 `modelDir`。
   - 更新“运行核心对比测试”的默认 `podman run` 命令，加上 `--network=none`（`podman build` 仍需网络）；更新第 94 行附近的“5 项失败待分流”说明为修复后的当前结果，保留 2026-12-20/2026-12-23 历史记录，并在实测前将 46/46 标为预期值。
   - 更新“语义评测门禁”命令为 `bun --no-install /opt/pi-skills-defer/test/behavior/run-semantic-eval.mjs`，并加 `--network=none`；若复跑则更新 `checkedAt`/数值，否则保留第 147 行原记录并注明未复跑。
   - 更新“probes 与已知偏差”结果记录（第 124-131 行附近），与 `test/behavior/README.md` 一致。
   - 理由：测试操作文档与实际验证结果保持一致。

6. `pi-skills-defer-设计.md`
   - 更新顶部状态行、§4.6 证据状态、§8 第 32 项、§8.1（Containerfile 描述、核心场景结果与当前结果、默认 `--network=none`、手工 TUI/`modelDir` 说明）、§9 已完成状态与结果数字。
   - 在 §10 追加第十四轮修复记录，记录 F1/F2 的事实核查、根因、修复、预期与实测结果（写入实际 `checkedAt` 与报告摘要），并保留第十三轮 #77 原文（含“未容器复验”）；不重写 §10 历史行（第 835、854、870 行附近）与旧版本号表述。
   - 理由：设计文档是测试与行为结论的权威记录，测试变更必须同步。

7. `CLAUDE.md`
   - 在 `## 测试约定 → 行为测试红线` 中强制补充：容器内运行 pi 的 wrapper 必须使用 `bun --no-install`，容器内其他 `bun` 调用带 `--no-install`，并保持 `ENV NODE_PATH=/root/.bun/install/global/node_modules`；不得原地修改共享 `SEPARATE_CONFIG`；手工 TUI/`run-real.mjs` 语义验证需配置 `modelDir`。
   - 更新 `CLAUDE.md:9` 的评审轮次为“第一至第十四轮”。
   - 理由：防止未来重建镜像或修改测试时重新引入外网依赖与共享配置污染。

8. `CHANGELOG.md`
   - 在 `[Unreleased]` 下增加英文维护者可见条目：pin the behavior container to Bun 1.4.5, disable Bun auto-install (`--no-install`) for the pi wrapper and container scripts with `NODE_PATH` pointing to globally installed packages, and isolate the setting CLI scenario's semantic preload (`semanticEnabled: false`); record the clean-container offline result after rerun.
   - 理由：记录维护者可见的测试装置修复；最终描述以实测结果为准。

### 阶段与检查点

**Phase 1：容器离线化**（修改 `test/behavior/Containerfile`、`test/release/run-release-pipeline.sh`）

1. 重新构建镜像，确认 Bun 版本断言与缺包 smoke check 通过，并核对镜像内 `src/`、`test/behavior/`、`test/release/`、`package.json` 与本地一致。
2. 以 `--network=none` 运行核心行为测试：预期 45/46 核心场景通过、3/3 strict probes 通过、`report.json.ok === false`，唯一失败为 F1 的 setting stderr 断言。
3. 以 `--network=none` 运行语义评测（`bun --no-install`）：预期 `ok: true`、331/323、回放 6/6、CI 51/51。

**Phase 2：F1 场景隔离**（修改 `test/behavior/run-behavior.mjs`）

1. 重建镜像后以 `--network=none` 运行核心行为测试：预期 46/46 核心场景通过、3/3 strict probes 通过、`report.json.ok === true`、退出码 0；`availability: invalid modelDir warns once and lexical still pushes` 仍通过。
2. 记录实际 `checkedAt` 与报告摘要，区分预期值与实测值。

**Phase 3：文档与回归确认**

1. 运行本地 `bun run typecheck`（退出码 0）与 `bun run test`（22 个文件 552/552 通过；本提案不新增单元测试）。
2. 按 Phase 1-2 实测结果更新 `test/behavior/README.md`、`test/README.md`、`pi-skills-defer-设计.md`、`CLAUDE.md`、`CHANGELOG.md`；未复跑的语义评测保留原记录并注明。
3. 复核完整验收命令与检查表。

### 验收检查

- 重建 `pi-skills-defer-behavior:local` 镜像：基础镜像为 `oven/bun:1.4.5`，构建期版本断言与缺包 `--no-install` smoke check 通过，镜像内 `src/`、`test/behavior/`、`test/release/`、`package.json` 与本地一致。
- 默认命令运行行为测试（带 `--network=none`，见 `test/README.md` / `test/behavior/README.md` 的 `podman run` 示例）：实测 46/46 核心场景通过，3/3 strict probes 通过，`report.json.ok === true`，退出码 0；在实测前此结果标为预期值。
- `bun --no-install /opt/pi-skills-defer/test/behavior/run-semantic-eval.mjs` 在 `--network=none` 下运行：`ok: true`，`gates` 全为 true，`deferredTargets.missing=[]`，回放 6/6，CI 51/51；数值门禁保持在 `test/behavior/README.md` 所述阈值内（如复跑则更新 `checkedAt` 与指标，否则保留原记录并注明）。
- 容器内手工 TUI / `run-real.mjs` 语义测试文档明确要求配置 `modelDir: "/opt/pi-skills-defer-model"`。
- `bun run typecheck` 退出码 0；`bun run test` 22 个文件 552/552 通过（本提案不新增单元测试，也不包含已移出范围的生产源码加固）。
- 文档记录区分 2026-12-20 通过基线、2026-12-23 41/46 失败记录与修复后的实测结果，且 `CLAUDE.md` 与 `test/README.md` 轮次均为第十四轮。
