# 测试方法

本项目的测试分两层：

1. **仓库内 vitest 套件**（`test/*.test.ts`）：快速、无需真实凭据，覆盖纯函数、契约、真实 pi 扩展加载器/事件生命周期、锁与并发、打包；打包用例在 `bun init -y` 生成的消费者项目执行 `bun add <tarball>`，需要 registry 可用（Bun 1.4.5 的模板会生成 `@types/bun: latest`）。
2. **干净容器行为测试**（`test/behavior/`）：在 Podman 里运行真实 pi CLI，用本地 stub provider 捕获原始 provider 请求体，对比 baseline pi 与加载本包后的行为。

设计文档 `pi-skills-defer-设计.md` 的 §8 是契约测试清单，§8.1 是行为测试要求，§10 记录评审和验证发现。

## 1. 快速套件

包管理器是 **bun**；没有构建步骤，pi 通过 jiti 直接加载 `src/index.ts`。

```bash
bun install
bun run test                              # 全量 vitest run
bun run test test/search.test.ts          # 单个文件
bun run test test/search.test.ts -t "用例名"  # 单个用例
bun run test:watch                        # 监听模式
bun run typecheck                         # tsc --noEmit
```

类型检查以 `tsc --noEmit` 的退出码为准。本机 pi-lens 的 vtsls 是 push-only provider，干净文件常常报 inconclusive/timed out，不能作为失败证据。

测试临时目录统一用 `mkdtempSync` 放进系统临时目录；不要在用例文件结束时统一清理（集中式 `afterAll` 清理曾引入又被 revert）。

## 2. 各测试文件职责

| 文件 | 主要验证内容 |
|---|---|
| `apply.test.ts` | `applyCatalog` 纯决策：no-op、`forceSystemPrompt`、已有 `sections.skills`、takeover 降级、工具模式下的 section 有无 |
| `catalog.test.ts` | `classify` 的确定性分档与发现顺序、三类 pin（`default`/`auto`/`deferred`）与预算公式、`unpinnedSkills` / `isCatalogReady`、技能集指纹 |
| `update.test.ts` | `collectSentSkills`（自有 custom_message、失败/畸形 `skills_search` 结果、空投影、aborted 回合不重发回归）、`selectTieredAvailabilityUpdate`（完整名额、name-only 去重与升级、0/负数、L1/L2 先占满、语义最多补位 1 条）、`upgradeAvailabilityMessages`、`supportsSystemUpgrade`（白名单与 compat 守卫） |
| `pipeline.test.ts` | 清洗与子句切分（去 `skills_search`、空白压缩、分隔符、去重、8 条/128 码点上限）、逐子句 L1 与 joined query L2 合并、语义 top-1/阈值/统一 margin/词法排除/元数据、`buildTriggerCandidates` 组合、来源分层排序与去重 |
| `semantic.test.ts` | 紧凑 WordPiece（子词、未知词、控制字符、CJK/added token、maxLength、损坏 vocab 拒绝）、manifest/safetensors 校验（dtype/shape/偏移/长度/哈希/rows）、分块异步哈希让出事件循环、解析（显式 `modelDir` 唯一候选且不回退包 / 无 `modelDir` 用包 / 缺包）、embed/原型/rank、runtime（后台加载、idle 懒启动、不可用告警、超时熔断与晚到恢复、invalidateIndex、编码异常熔断） |
| `model-package.test.ts` | 锁定 `model-package` 的 package.json（仅 `./manifest.json` 导出、无 `main`/`index.js`）/files、无依赖、manifest 固定 revision/rows/dim/bytes/hash/maxLength、prepare-assets 零第三方依赖、仓库不提交模型资产 |
| `render.test.ts` | `resolveFileReadTool`、XML 转义、`renderSkillEntry` 完整/name-only golden、`renderDeferredSection` 与 takeover 完整块 golden、`renderAvailabilityUpdate` 文案/转义/不截断/顺序、notice 精确文案 |
| `search.test.ts` | 分词、短语归一化、BM25/IDF 覆盖率、L1 触发词/技能名（含短查询与阈值绕过）、CJK、limit/阈值 |
| `triggers.test.ts` | SKILL.md frontmatter 中 `triggers` / `aliases` 的解析 |
| `tracker.test.ts` | `read` 工具调用到技能 usage 的归属判断（cwd 相对路径、`~`/`@`/Unicode 空格、realpath、`..` 防误归属） |
| `store.test.ts` | `data.json` 读写、原子写、旧字符串 pin 迁移、无墓碑（`null`/非法值丢弃）、三值往返、批量 pin 共享时间戳、评分/衰减/保护期、delta 合并、`mergeDeltas` |
| `config.test.ts` | 配置默认值与 `resolveConfig` 回退/裁剪、版本不符处理；`writeConfigFields` 的字段保留/创建父目录/损坏与版本拒绝/原子写与错误文案、运行时白名单与值校验（含 `isPinValue`）/未知键拒绝、基于最新磁盘重规划与跨字段钳制；`readConfigFile` 的 `ok`/`missing`/`error` 判别联合、`repair` 分类、warnings 与无 config 错误分支；`writeFileAtomic` |
| `settings.test.ts` | `SETTING_DEFINITIONS` 14 键顺序/元数据/default/描述、`isSettingKey`；`parseSettingInput` 布尔/枚举/严格十进制整数/`[0,1]` 阈值语法/`modelDir` 归一化与固定错误文案；`validateSettingValue`；`planConfigUpdate` 的 `maxSearchResults` 上限拒绝与 `maxSearchResultsHardLimit` 联动钳制、不动点；`applyConfigUpdates`、`formatSettingValue`、pending/查询/全量输出格式化 |
| `settings-ui.test.ts` | `settingsListThemeFrom`；`reportConfigReadError` 的 repair/IO/warnings 分类；`commitSettingChange` 成功/解析/规划/写失败；`formatSettingSetMessage`；`SettingInputSubmenu` 预填、聚焦、合法提交、非法/耦合错误保持打开、Esc 取消；`runTuiSettings` 的 14 项顺序/搜索/pending、布尔与 `(unset)` 循环、失败回滚（提交前旧值 + `invalidate` + `requestRender`）、同页快照与子菜单预填/耦合检查、`items` 描述原地更新、损坏 fail-fast 与 warnings；`runRpcSettings` 字段列表与 pending、数值 title/placeholder/空串取消、枚举取消回外层、`modelDir` 两步选择、失败继续、损坏 fail-fast |
| `guide.test.ts` | `planSetup` 的 S1–S4 分支、`renderSetupGuidance` 三种原因文案、`runSetupFlow` 的对话框顺序/取消/非法 host 值拒绝/配置或 pin 写失败/恢复指引/溢出警告/成功通知与 `latchPassthrough`、`updateConfig` 调用；`overflowWarning` 边界 |
| `command.test.ts` | `/skills` 路由矩阵（`enabled:false` 仅放行 `setting`）、`pin/auto/defer`、`show`、`setting` 四形态（0 参页面/全量、1 参旧语法与键查询、2+ 参数写入、`modelDir` 空格与 `null`、非法键/值、跨字段提示、fail-fast/warnings）、`reset` 全分支（usage、空 visible、显式/无参、select/confirm Yes-No-Cancel、非法 pin、溢出 warning、S1–S3/passthrough 文案、写失败）、`list`、无参数引导与非 UI 指引、错误文案、输出通道与补全 |
| `skills-ui.test.ts` | `filterSkills` / `searchSkills`（AND 叠加、`fuzzyFilter` 排序）、`SkillsListComponent` 输入分派/循环/搜索/普通文本回退/12 行窗口/截断/缓存失效、`runTuiSkillsList` 回环与 `runRpcSkillsMenu` 的 filter/search/clear/操作/失败 |
| `lock.test.ts` | 排他锁、原子发布与临时文件清理、锁归属、活持有者/死进程残留、损坏/空/pid 0 锁恢复与 1 秒宽限、超时 |
| `concurrency.test.ts` | spawn 4 个真实 bun 子进程，经屏障同时刷盘，验证 cross-process usage 相加 |
| `contract.test.ts` | 直接 import pi 的 `dist/core/system-prompt.js` / `skills.js`、`convertToLlm` 与 `pi-ai` 的 `renderSystemMessageUpdate`；对照 section 构建器、`custom → user`/system 转换、请求期 system 角色映射（`context` handler 修改保留、首条 system 不动、同索引映射）、`renderSystemMessageUpdate` 裸 content 不包装、`renderSkillEntry` 与 `formatSkillsForPrompt` |
| `e2e.test.ts` | 经 pi 真实 `discoverAndLoadExtensions` + `ExtensionRunner` 与事件生命周期驱动本包；ready 基线下的分档/搜索/usage/epoch，另覆盖未就绪 passthrough、每会话一次提示与 `session_start` 重置、命令先于事件锁存、`/skills setting` 与引导写入、`/skills setting defaultSkillCount` 写盘并在 `/reload` 后生效、损坏配置 fail-fast、`/skills reset` 只写 visible 并保留历史 pin/usage、reset select/confirm 交互与 reload 新实例激活、`skills_search` 注册条件与空命中/缓存清理、`setPins` 刷盘失败回滚、`enabled:false` 静默；自动推送触发/去重/name-only 升级/`context_edit`/压缩/reload/resume/fork、`context_with_system` 映射与 passthrough 例外、推送 fail-soft 与每会话诊断、331 技能 + 300 会话条目 measurement；语义流水线 10 场景（语义独有补位、词法占满时 nameOnly、多子句/阈值、去重升级、无模型静默、无效 modelDir/hash mismatch 告警一次且 section 正常、compact 后原型生效、`context_with_system`/`enabled:false`、`semanticEnabled:false` 不加载且词法仍工作、跳过 `session_start` 惰性启动） |
| `packaging.test.ts` | `bun pm pack` 精确文件 allowlist（含 `atomic.ts`、`guide.ts`、`skills-ui.ts`、`update.ts`、`pipeline.ts`、`semantic.ts`、`config-schema.ts`、`settings.ts`、`settings-ui.ts`）、manifest/peerDependencies（五个 peer 依赖均断言为 `"*"`）与精确锁定的 `optionalDependencies.pi-skills-defer-model: "0.1.0-alpha"`、干净消费者项目安装并从 `node_modules` 加载（需 registry） |

### 契约测试与自证式测试

- `contract.test.ts` 是**对照式**测试：与未修改的 pi 自己的渲染器输出比较，不是拿本插件的 helper 和它自己比。
- `e2e.test.ts` 用的是 pi 真实加载器与事件对象，但事件/技能对象是合成的；它不能发现“pi 在某个运行模式下根本不注入 UI 上下文”这类宿主行为假设。
- 真实 CLI 宿主行为（print/JSON/RPC、真实工具循环、真实请求体）必须由 `test/behavior/` 覆盖；详见 `pi-skills-defer-设计.md` §8.1 与 §10 第五至第十四轮。

## 3. 干净容器行为测试

行为测试使用 Podman，默认不依赖真实凭据或外网。

### 构建镜像

```bash
podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .
```

镜像基于 `oven/bun:1.4.5`（构建期断言 Bun 版本，并运行缺包 `--no-install` smoke check），按更新频率从低到高分层。先安装 `git` 并通过 `bunx skills add affaan-m/ECC --global --agent pi --skill "*" --yes --copy --no-telemetry --full-depth` 把 ECC 技能安装到 `/root/.agents/skills`（当前重建镜像 332 个 `SKILL.md`，此前基线 331 个），再执行：

```bash
bun install -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0
```

pi 的 CLI 入口 shebang 是 `#!/usr/bin/env node`，而 `oven/bun` 镜像没有 node，因此镜像把生成的 symlink 替换为一个小 wrapper，用 `bun --no-install` 直接运行同一 CLI bundle；同时设置 `ENV NODE_PATH=/root/.bun/install/global/node_modules`，让容器内无本地 `node_modules` 的脚本可从全局安装解析依赖，容器内脚本调用统一带 `--no-install` 以避免网络自动安装。随后复制 `model-package/scripts/prepare-assets.mjs` 与 `model-package/manifest.json`，执行 `bun --no-install /tmp/prepare-assets.mjs --manifest /tmp/model-manifest.json --assets-only --out /opt/pi-skills-defer-model`，从固定 revision 下载并编译模型资产（校验 bytes 与 SHA-256），随后删除临时脚本/manifest。本包复制到 `/opt/pi-skills-defer`（含 `test/behavior/`、`test/release/` 与 `test/fixtures/trigger-eval.json`），并通过 `pi install` 配置进 `/root/.pi/agent`；同时写入 `models.json`（`openrouter-free` provider：`api: "openai-responses"`、`baseUrl: "https://openrouter.ai/api/v1"`、模型 `openrouter/free`、`contextWindow: 200000`、`apiKey: "$OPENROUTER_API_KEY"`）并将默认模型设为 `openrouter-free/openrouter/free`。全局 ECC 技能用于交互式手动测试；行为测试使用每用例隔离的 `HOME` 与 agent 目录，不会读取它们，语义场景通过 `MODEL_DIR`（默认 `/opt/pi-skills-defer-model`）使用镜像内模型。因 wrapper 使用 `--no-install`，手工 TUI / `run-real.mjs` 如需测语义模型，须显式配置 `modelDir: "/opt/pi-skills-defer-model"`（例如 `/skills setting modelDir /opt/pi-skills-defer-model`）。

### 运行核心对比测试

```bash
mkdir -p test/behavior/artifacts
podman run --rm --network=none \
  -e CAPTURE_DIR=/artifacts/captures \
  -e REPORT_PATH=/artifacts/report.json \
  -v "$PWD/test/behavior/artifacts:/artifacts:Z" \
  pi-skills-defer-behavior:local
```

`podman build` 仍需网络访问以安装依赖与生成模型资产；默认 `podman run --network=none` 用操作系统级断网证明行为测试离线执行。

产物写入 `test/behavior/artifacts/`（已加入 `.gitignore`）：

- `report.json`：场景/probe 结果、pi 版本、捕获文件索引；
- `captures/`：每次 CLI 调用的原始 provider 请求体。

当前脚本包含 46 项核心场景；2026-12-20 记录了扩展前 40/40 基线，2026-12-23 重建镜像后离线运行 `report.json`（`checkedAt: 2026-12-23T11:47:38.529Z`）为 46/46 通过、3/3 strict probes 通过、`ok: true`、退出码 0；此前 2026-12-23 本地运行的 41 通过、5 失败、`ok: false` 记录作为历史保留，覆盖：

- settings 包加载与 `skills_search` 工具注册；
- `enabled:false` 与 baseline 原始请求体逐字节一致；
- separate 原生 `<skills>` 块与 baseline 子集逐字节一致；
- no-defer、read/bash/无读取工具模式；
- takeover 合并块；
- `forceSystemPrompt`、外部扩展预置 `sections.skills` 的交互；
- 模型切换不改变 skills section；
- `skills_search` 命中、触发词、默认技能排除、空命中、结果只追加在消息尾部；
- usage 成功/失败/baseDir/`/skill:`；
- print/JSON/RPC 命令输出通道（非 UI 提示只走 stderr：print 的 stdout 为空，JSON 的 stdout 保持合法 JSONL）；
- print/JSON 的 `setting` 四形态（14 项全量列表、`<key> <value...>` 任意字段、`modelDir` 空格路径与 `null`、旧策略语法）、非法值与 `newSkillDefaultPin null` 拒绝、`pin`/`auto`/`defer`/`show`、未就绪指引与每会话未就绪警告（仅每会话警告带 `[pi-skills-defer]` 前缀；JSON stdout 不含插件文本）；
- RPC `setting` 写配置但当前实例保持 passthrough、RPC 设置菜单（字段列表与 pending、布尔/数字/空串取消、`modelDir` 两步选择、外层/内层取消）、损坏配置 fail-fast、`enabled:false` 下仅 `setting` 可写、`/skills reset` 的 print 与 RPC select/confirm（Yes/No/Cancel、历史 pin 保留、空 visible）；RPC 与 print 的 `pin` 补齐目录后的 reload 提示、RPC 技能菜单（filter/search/clear/pin/失败）；
- pi 1.10.0 宿主导出兼容检查（`SettingsList`/`Input` 及其方法）；
- RPC `compact` 后的 epoch 重算与同会话内不自动晋升；
- pin/auto、session switch（`new_session` 触发 session_start epoch 并刷盘）、技能集结构变化（含新增无 pin 技能触发 passthrough 与警告）；
- 两次独立 CLI 调用的原始请求体逐字节一致；
- 自动 `<system-availability-update>` 推送：双协议（completions/responses）与 compat 模型角色（system/developer/user）、`fullLimit` 0/溢出、`/skill:` 跳过与陈旧块、无匹配/passthrough/`forceSystemPrompt`/无 reader、同会话多轮去重与角色/字节稳定、`skills_search` 结果去重、name-only 去重与升级、压缩后重推、Responses 工具循环、语义 `modelDir` 补充与跨轮去重（`天文学` → `omega`，双协议 RPC）、无效 `modelDir` 告警一次且词法仍推送；`report.json` 记录每请求 `requestBytes` 与 `maxRequestBytes`。

custom 消息负例、`/reload`/resume/fork 与 `context_edit` 去重由 `test/e2e.test.ts` 覆盖，不进入行为测试；`test/behavior/run-anthropic-payload.mjs` 是独立的 Anthropic 出站 payload 实验（本地 stub 不依赖凭据/外网，live 为 `ANTHROPIC_SECRET_PATH` 条件 opt-in）；`run-real.mjs` 包含 Goal 8 observation probe 并把结果写入报告 `observations`。

### 隔离与断言原则

- 每次运行重建固定绝对路径的临时工作区：隔离 `HOME`、`XDG_*`、`TMPDIR` 和 `--agent-dir`，不继承父进程 `PI_*` 变量；
- fixture 技能放在 `<agentDir>/skills`，不依赖项目信任，也不会泄漏 `~/.agents/skills`；
- 每次 CLI 调用使用独立的 `/r/<runId>/v1` URL 和独立捕获文件；
- 断言以捕获的原始请求体为真值：字节稳定场景直接比较原始请求体字节，其余场景从原始请求体解析 `system` / `tools` / 消息内容后与未修改 pi 逐内容对照，不能拿本插件 helper 的返回值自比；
- `stub-provider.mjs` 是本地 SSE 服务，同时响应 `/v1/chat/completions` 与 `/v1/responses`，支持普通文本与 `skills_search` / `read` 工具调用。

### probes 与已知偏差

`run-behavior.mjs` 除核心场景外还运行 probes，并在 `report.json` 中单列：

- `strict: true` 的 probe 若发现偏差会让 runner 以非零退出码结束；
- 非 strict probe 记录观察到的设计歧义/风险，不决定退出码。

已记录结果（2026-12-23，pi 1.10.0，`checkedAt: 2026-12-23T11:47:38.529Z`）：在 `--network=none` 下 46/46 核心场景通过、3/3 strict probes 通过、`report.json.ok === true`、退出码 0；3 个 probe（L1 短查询、deferred 渲染顺序、相对路径 usage）均以 `strict: true` 通过。此前 2026-12-23 本地运行记录为 41 通过、5 失败（4 项 harness timeout + 1 项精确 stderr 断言不匹配），该历史记录与 2026-12-20 扩展前基线（40/40 核心场景通过、`report.json.ok === true`、默认退出码 0）一并保留。

### 语义评测门禁

容器内运行当前镜像的 332 技能（此前基线 331，重建时上游 ECC 新增 1 个）与 `test/fixtures/trigger-eval.json`（6 条回放 + 51 条 CI 样本，含语义敏感正例与近阈值难负例）：

```bash
podman run --rm --network=none \
  -e MODEL_DIR=/opt/pi-skills-defer-model \
  -e EVAL_SKILLS_DIR=/root/.agents/skills \
  -e REPORT_PATH=/artifacts/semantic-eval.json \
  -v "$PWD/test/behavior/artifacts:/artifacts:Z" \
  pi-skills-defer-behavior:local \
  bun --no-install /opt/pi-skills-defer/test/behavior/run-semantic-eval.mjs
```

报告写入 `test/behavior/artifacts/semantic-eval.json`：`ok`、`state`/`stateReady`、模型元数据、`deferredTargets`（fixture 引用的技能均在 deferred 集）、`loadMs`/`loadMsBudgetMs`、`indexMs`、RSS 基线与增量、短子句与 #14 encode p50/p95/p99、`replay` 明细、`ciSamples` 通过数、`gates`、`warnings`。评测复用 `extractTriggers` 与 `buildTriggerCandidates`。当前结果（2026-12-23，容器内离线，`checkedAt: 2026-12-23T11:47:44.138Z`）：`ok: true`、332 技能 / 324 deferred（重建镜像新增 1 个上游 ECC 技能；此前记录为 331/323）、`deferredTargets.missing=[]`、loadMs 130.35（≤3000）、indexMs 61.7、RSS 增量 57.52 MB（≤100）、短子句 p50 0.0057 / p95 0.0119 / p99 0.0269 ms（≤1/≤2）、#14 整句 p50 0.0495 / p95 0.0805 / p99 0.1032 ms（≤5）、回放 6/6（#5 L1 `exa-search`、#10/#12/#20 空、#14 `api-design` full + `kotlin-patterns`/`continuous-learning` nameOnly、#22 与 L2 一致）、CI 51/51。

## 4. TUI 手工验收清单

TUI 自定义组件由 `test/skills-ui.test.ts` 以假 `tui`/`keybindings` 覆盖逻辑；真实终端交互按以下逐键清单人工确认（容器内交互式启动方式见 [`behavior/README.md`](behavior/README.md)）：

启动条件：准备一份 `config.json`（`newSkillDefaultPin: "auto"`）和覆盖全部可见技能的 `data.json`（可混合 `default`/`auto`/`deferred` pin），或先删除配置走首次引导。

1. 输入 `/skills`：出现 `Skills — filter: all · search: (none) · <显示数>/<总数>`；第二行 hint 包含 `ctrl+a all · ctrl+d default · ctrl+t auto · ctrl+u deferred · ctrl+o next · shift+ctrl+o prev · escape/ctrl+c clear/exit · enter select`；首行以 `> ` 标出选中项。
2. 按 `ctrl+d` / `ctrl+t` / `ctrl+u` / `ctrl+a`：标题 filter 依次变化，行集合按 pin 精确过滤且保持发现顺序；按 `ctrl+o` / `shift+ctrl+o` 按 `all→default→auto→deferred→all` 前后循环。
3. 直接键入字母（例如 `pdf`）：标题 `search: pdf`，行按匹配度排序；`Backspace` 删末尾字符；`Esc` 先清空搜索词，再按 `Esc` 才退出命令。
4. 在列表按 `Enter` 打开操作菜单（`Pin to default` / `Pin to auto` / `Pin to deferred` / `Show description` / `Back`）：执行任一 pin 后显示通知 `<name> pinned to <pin>.` 并重新打开列表，filter/query 保持不变；`Show description` 显示 `name`、描述与路径后返回；`Back` 或取消返回列表。
5. 写盘失败（例如把 `data.json` 替换为目录）后执行 pin：显示 `The pin was not saved: <message>` 且回到列表，不声称成功。
6. 未就绪状态下启动会话：每次会话最多提示一次 `Skills catalog is not ready yet. Run /skills to finish setup.`，pi 原生技能列表保持不变；`/skills` 进入 S1/S2/S3 引导对话框，完成后提示 `Setup saved. Run /reload to apply the changes.`，输入 `/reload` 后才生效。
7. 输入 `/skills setting`：打开 `SettingsList`，14 项按固定顺序平铺，搜索只匹配键名；`Enter` 循环布尔/枚举项，数字与 `modelDir` 打开预填当前值的子菜单；写入后描述更新为 `Saved <saved>, active <active>, reload pending.` 并提示 `/reload`；子菜单 `Esc` 只关闭子菜单，主列表 `Esc` 退出。
8. 让写入失败（例如临时把 `config.json` 设为只读或替换目录）：设置页把该项恢复到提交前显示值并保持页面可用，提示 `The setting was not saved: <message>`；若 `config.json` 是损坏 JSON 或版本不符，打开 `/skills setting` 直接 fail-fast 并显示修复指引，不展示默认值；权限/IO 错误不显示修复指引。
9. 在 RPC 模式执行 `/skills setting`：字段列表含 pending 标注；数值项 title 含当前值/范围/默认值、placeholder 为当前保存值，空串或取消回到字段列表；`modelDir` 先选 `Set path...` / `Use default (null)`，空串取消不清空；外层取消退出命令。
10. 执行 `/skills reset`：无参数时先选 pin，再确认 `Reset all N visible skills to "<pin>"?`；Yes 写盘，No/Cancel/Esc 不写盘；显式参数跳过确认；`enabled: false` 时返回 disabled warning，而 `/skills setting` 仍可重新开启。

更细的容器测试说明见 [`behavior/README.md`](behavior/README.md)。

## 5. 显式 opt-in 的真实 provider 测试

默认测试绝不使用真实凭据。真实 provider 冒烟测试通过 OpenRouter 的 Responses API 运行：

1. 明确授权并确认 `OPENROUTER_API_KEY` 的运行时注入方式；
2. 测试模型为 `openrouter/free`（`contextWindow: 200000`，`api: "openai-responses"`）；provider base URL 为 `https://openrouter.ai/api/v1`，pi 的 Responses 客户端自动追加 `/responses`，实际端点为 `https://openrouter.ai/api/v1/responses`；
3. 通过 `test/behavior/run-with-openrouter.sh` 运行：wrapper 优先读取环境变量 `OPENROUTER_API_KEY`，否则从 `kdewallet` 的 `Api Keys` 文件夹读取同名条目，写入临时 Podman secret，容器内仅通过 `/run/secrets/OPENROUTER_API_KEY` 挂载给本地录制代理，不进入镜像、fixtures、日志或命令行参数。

命令（仅在授权后执行）：

```bash
test/behavior/run-with-openrouter.sh \
  pi-skills-defer-behavior:local \
  bun --no-install /opt/pi-skills-defer/test/behavior/run-real.mjs
```

实现文件：

- `test/behavior/run-with-openrouter.sh`：读取 `OPENROUTER_API_KEY`（环境变量或 `kdewallet`），写入临时 Podman secret，运行后删除；
- `test/behavior/real-proxy.mjs`：本地录制代理，pi 只接触占位 key，代理在内存中注入真实 `Authorization` 头，只保存请求体；
- `test/behavior/run-real.mjs`：对比真实 provider 下的 baseline/plugin/disabled/稳定性，并跑真实模型工具链 probe；报告写入 `test/behavior/artifacts/report-real.json`。测试模型的 `compat.promptCacheKeyMode` 设为 `disabled`：pi 的 `openai-responses` 默认把随机 per-process session id 作为 `prompt_cache_key` 发出，禁用后独立 CLI 调用的原始请求体才能逐字节比较（曾用捕获确认两次运行只差该字段）。

如果鉴权失败，只报告 HTTP 状态码与退出码，不输出响应体或密钥，也不重试明文回退。2026-12-17 在 pi 1.10.0 + `openrouter/free` 上执行：**3/3 场景通过**，live model 工具链 probe 通过，`report-real.json` `ok: true`（见设计文档 §10 第八轮）。

## 6. 发布验证与干预审计（显式运行）

`test/release/` 提供面向发布评估的三组 A/B 对照（Control vs 纯词法 vs 词法+语义）、全量 ECC 规模 `/skills setting` 与 `/skills reset` 管理命令探针，以及后处理干预审计账单（上下文瘦身量化、KV-Cache SHA-256 前缀校验、8 项无副作用证明、`Treatment B − Treatment A` 归因与逐轮 Trace）；4 个容器运行阶段均使用 `--network=none` + `bun --no-install` 离线执行。

该流水线**仅限显式运行**，不纳入开发期 `bun run test` / `tsc --noEmit` / 默认镜像 `CMD`。说明与命令见 [`release/README.md`](release/README.md)。

## 7. 新增/修改测试的约定

1. **测试先行**：先写失败用例（红），再改实现（绿）。
2. **不改自比断言**：不要写“调用自己的 helper 与自己比较”的测试；行为断言必须对照未修改的 pi 输出或真实请求捕获。
3. **新增 `src/` 文件时**同步更新 `packaging.test.ts` 的文件 allowlist。
4. **改实现或测试时**同步 `pi-skills-defer-设计.md` 的 §8 / §8.1 / §9 / §10。
5. 测试运行后确认 `bun run typecheck` 退出码为 0；容器行为测试结果写入 `test/behavior/artifacts/report.json` 供审计。