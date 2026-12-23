# pi-skills-defer：Pi 延迟技能插件设计

状态：v2 已实现，并已落地 `/skills` 交互回环、三类 pin（`default`/`auto`/`deferred`）、`newSkillDefaultPin`、首次使用引导与未就绪 passthrough、按 pin 过滤与按名称/描述搜索（见 §10 第九轮）；2026-12-20 已落地自动 `<system-availability-update>` 推送、完整描述/name-only 去重、`updateFullSkillCount` 与请求期 system 角色映射（见 §4.8 与 §10 第十轮）；2026-12-20 第十一轮落地并行触发流水线、可选 `pi-skills-defer-model` 语义模型包与评测门禁（见 §4.4.1、§10 第十一轮）；2026-12-20 第十二轮按评审裁决补 `semanticEnabled` 独立开关、精确模型包版本 `0.1.0-alpha`、显式 `modelDir` 不回退、统一 margin、分块异步哈希与 `load-timeout` 晚到恢复、dead code 清理、`vocab.bin` v1 规范与 51 条 CI 评测（见 §10 第十二轮）；2026-12-23 第十三轮落地 `/skills setting` 标准设置页与 `/skills reset`（见 §10 第十三轮）；2026-12-23 第十四轮修复干净容器行为测试装置（Bun 1.4.5 锁定、容器 `--no-install`/`NODE_PATH` 离线解析、setting 场景语义预加载隔离；见 §10 第十四轮）。截至 2026-12-23：仓库 vitest **552/552** 通过（22 个测试文件，含 `test/packaging.test.ts`），`tsc --noEmit` 退出码 0；干净容器行为测试 2026-12-20 基线为 **40/40 核心场景 + 3/3 strict probes** 通过（`report.json` `ok: true`）；2026-12-23 重建镜像后以 `--network=none` 离线运行 `report.json` 记录 **46/46 核心场景 + 3/3 strict probes** 通过、`ok: true`、退出码 0（`checkedAt: 2026-12-23T11:47:38.529Z`；早先本地运行 41/46 失败的记录与 §8.1 历史摘要保留）；语义评测 2026-12-23 离线复跑记录 `ok: true`（当前镜像 332 技能/324 deferred、loadMs 130.35、indexMs 61.7、RSS 增量 57.52 MB、回放 6/6、CI 51/51；此前 331/323 记录保留为历史）；发布验证流水线 `test/release/` 2026-12-23 离线复跑（`--network=none`）判定 `Verdict: PASS`（332 ECC、8/8 无副作用、Stage F 管理命令探针 3/3、KV-Cache 75 跳转 0 意外破坏、57 样本 A 48/57 vs B 57/57）；Anthropic 本地 stub 实验 `ok: true`、`suggestion: "add-whitelist"`（生产白名单仍保持初始两项，按设计在后续变更中处理，见 §10 第十轮）。真实 provider 冒烟与 Goal 8 observation、Anthropic live opt-in 本次未运行（条件 opt-in，标注 `not run (opt-in)`）。已发布：`pi-skills-defer@0.1.0-alpha` 与 `pi-skills-defer-model@0.1.0-alpha`（2026-12-20，npm），当前准备发布 `0.1.1-alpha`；尚未完成：`/reload` 人工验证、takeover 失配的真实 CLI 运行时验证、1.9.1/1.10.0 双版本矩阵（见 §9）
对标：`MiniMax-AI/minimax-code` 的技能目录机制 + `earendil-works/pi` 扩展 API
分发形态：npm Pi package（`pi.extensions` 清单，jiti 直接加载 TypeScript，无需构建）
目标宿主：pi 1.9.1 / 1.10.0 已验证（`peerDependencies` 以 `"*"` 声明；本设计在 pi **1.9.1** 上逐条核验）

---

## 0. v2 相对 v1 的变更摘要

v1 的核心判断（pi 的 section diff 提供缓存友好原语、default/deferred 两分、反馈环晋升）**全部保留**。v2 修正了 4 处与 pi 实际 API 不符或过于乐观的表述，并按 Advisor 评审调整了 3 个机制决策。

| # | 变更 | 原因 |
|---|---|---|
| C1 | 「接管渲染」不再是唯一方案：**默认改为 `separate`（独立 section）**，`takeover` 降级为可选兼容模式 | takeover 必须解析并改写 pi 自己的提示词文本（锚点 `<available_skills>`），锚点漂移即静默丢失技能；separate 让 pi 继续拥有原生块的顺序、转义、工具相关引导语与"无读取工具则不渲染"语义 |
| C2 | 明确 v1 的 `takeover` 描述有误：separate **仍然需要**改写 `systemPromptOptions.skills`（过滤为 default 子集），否则 pi 原生块仍含全部描述 | v1 原文称 separate "零接管风险"，不准确 |
| C3（已回退） | 原决定取消「自动 availability-update 通知」机制，改为注册稳定的 **`skills_search` 工具**；后续 availability-update 修订回退 C3：**自动 `<system-availability-update>` 推送 + `skills_search` 并存**，用触发阈值、完整描述名额与完整描述/name-only 去重控制增长 | 原通知方案的四点顾虑中，撤回并无必要（推送留在历史中不撤回），多扩展 message 合并已在 pi 1.9.1 源码核验，误召回由阈值与去重控制；上下文增长由 `updateFullSkillCount` + 去重 + 压缩后重建控制。详细设计与验证见 §4.8、§6、§8.1 与 §10 第十轮 |
| C4 | 档位冻结粒度从「整个会话」改为 **cache epoch**（会话起点 / 压缩完成 / 显式 pin / 技能集结构性变更） | 会话可跨越压缩、模型切换、工具装载变化；会话级冻结会长期保留过期路径 |
| C5 | **删除负反馈降权** | "发了通知没被读"绝大多数情况说明该技能本来就不需要，不是推荐错误；且技能可经 `bash`、被覆盖的工具等旁路加载，判定不可靠 |
| C6 | 新增「先写测试」契约测试清单（§8），区分**自证式测试**（自己调用的 helper 与自己比较，无效）与**对照式测试**（与未修改的 pi 真实提示词比对） | v1 计划中的"逐字节复刻 pi 渲染"的快照测试若与自身 helper 比较则同义反复 |
| C7 | 触发词匹配改为**归一化短语 + CJK 字符 n-gram**，不使用纯词边界匹配 | 词边界匹配对中文与含标点的技能名不安全 |
| C8 | `peerDependencies` 采用 `"*"` | 扩展依赖 pi 的可变提示词选项与事件语义；当前以 pi 1.9.1 / 1.10.0 测试矩阵与实际行为测试核验兼容性，不对宿主包设置版本上界 |
| C9 | 修正 v1 对 mcode 的描述：mcode 目录格式是 `- name: description`（Markdown 列表，非 XML），预算 `min(2% 窗口, 5000)` token，单条描述上限 1024 码点，受保护技能保留完整描述，**窗口内只升不降** | v1 引用了未经核对的转述 |

---

## 1. 调研结论（事实基础）

### 1.1 pi 技能系统的真实行为（pi 1.9.1 源码核验）

- 技能即 Agent Skills 规范：目录 + `SKILL.md` + frontmatter。发现位置：`~/.pi/skills/`、项目 `.pi/skills/`、`~/.agents/skills/`、`.agents/skills/`、`resources_discover` 贡献的路径。
- `Skill` 对象（`dist/core/skills.d.ts`）只保留 6 个字段：`name`、`description`、`filePath`、`baseDir`、`sourceInfo`、`disableModelInvocation`。**frontmatter 的其余字段被 pi 丢弃**（`SkillFrontmatter` 有 `[key: string]: unknown` 索引签名，但解析结果不落到 `Skill` 上）→ 本插件必须自己读 `SKILL.md` 才能拿到 `triggers` / `aliases`。
- `formatSkillsForPrompt(skills, fileReadTool = "read")`（`dist/core/skills.js`）渲染格式：
  ```
  The following skills provide specialized instructions for specific tasks.
  Use the read tool to load a skill's file when the task matches its description.
  Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.

  <available_skills>
    <skill>
      <name>NAME</name>
      <description>DESC</description>
      <location>PATH</location>
    </skill>
  </available_skills>
  ```
  `fileReadTool` 三态：`"read"` / `"bash"` / `"indirect"`，对应三句不同的引导语。`escapeXml` 转义 `& < > " '`。`disableModelInvocation` 技能被过滤。**该函数从 `@earendil-works/pi-coding-agent` 公开导出。**
- **pi 没有 skill 工具**：模型用 `read` 工具读 `SKILL.md` 完成加载；`/skill:name` 在 input 阶段展开为内联块（`parseSkillBlock` 已导出）。

### 1.2 提示词 section 与缓存机制（`dist/core/system-prompt.js`）

- `buildSystemPromptSections(input)` 生成有序 section：`preamble`（裸文本）→ `tools` → `rules` → `docs` → `addendum` → `project_context` → `skills` → `model` → `cwd`，**最后追加自定义 section**（键名须匹配 `/^[a-z][a-z0-9_-]*$/` 且不得为 `preamble`）。
- **自定义 section 覆盖同名内建 section**：内建 `promptSections.skills` 先写入，随后 `for (const [name, content] of Object.entries(customSections)) promptSections[name] = content;` → `sections.skills = "X"` 会覆盖 pi 的原生技能块。每个非 `preamble` section 都按自身键名包成 `<名字>\n{content}\n</名字>`（例如 `<skills>…</skills>`、`<pi_skills_deferred>…</pi_skills_deferred>`）；空字符串的自定义 section 被忽略、不产生包裹块。
- **无读取工具（或没有可渲染技能）则不渲染技能块**：`skillFileReadTool` 由 `declaredTools = selectedTools.filter(n => !hiddenTools.includes(n))` 推导：`read` → `"read"`；否则 `bash` → `"bash"`；否则若 `read`/`bash` 之一在 `selectedTools` 但被 hidden → `"indirect"`；否则 `undefined` → **完全没有 `skills` section**。此外仅当 `skills.length > 0` 且 `formatSkillsForPrompt(...).trim()` 非空时才写入该 section。
- `diffSystemPromptSections(previous, current)` 只对**内容变化**的 section 产出补丁，逐字节相同则返回 `undefined`（无补丁）。**这就是缓存友好原语：只要我们写出的 `skills` section 字节不变，系统前缀完全稳定。**
- `before_agent_start` 的 `systemPromptOptions` 是 `normalizeBuildSystemPromptOptions()` 的**新拷贝**（含 `skills: input.skills.map(s => ({...s}))`），修改它不会污染 `_baseSystemPromptOptions`；本轮的修改通过 `_runSystemPromptOptions` 延续到本轮后续 turn。
- `before_agent_start` 返回的 `{ message }` → 变成 role 为 `custom` 的会话消息，**排在用户消息之后**；多个 handler 返回的 message **全部**被收集（`emitBeforeAgentStart` 里的 `messages.push`），不会互相覆盖。
- `before_agent_start` 的 `messageType` 是联合类型：`"user"` 有 `prompt`/`images`，`"custom"` 有 `message` 而**没有** `prompt`。

### 1.3 其它已核验事实

| 事实 | 来源 |
|---|---|
| `tool_execution_end` 对**每个**结束的调用都触发（含被 block / abort 的），带 `toolName`、`args`、`result`、`isError`；`tool_result` 只对真正执行的调用触发 | `docs/extensions.md`「Tool Events」 |
| `session_compact` 在压缩**成功后**触发；`session_before_compact` 在之前且可取消；`session_compact_failed` 表示失败 | `dist/core/extensions/types.d.ts` |
| `registerTool` 的 `defaultActive` 对 `exposure: "direct"` 默认 `true`；`promptSnippet` 让工具进入 `<tools>` section 的一行摘要 | 同上 |
| `ctx.model.contextWindow` 可用（mcode 式 token 预算可行，本期不做） | `@earendil-works/pi-ai` `Model` 类型 |
| `getAgentDir()`、`parseFrontmatter`、`stripFrontmatter`、`parseSkillBlock`、`formatSkillsForPrompt` 均从主包导出 | `dist/index.d.ts` |
| npm / git 包里的扩展同样由 **jiti** 加载（`dist/core/extensions/loader.js` 统一走 `jiti.import`） | 同上 |
| 扩展包可用 import：`@earendil-works/pi-coding-agent`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@earendil-works/pi-tui`、`typebox`；这些包**必须**声明为 `peerDependencies` 且不得打进 `dependencies`（五个包均声明为 `"*"`，与上游文档示例一致；dev 固定 `1.9.1`，行为测试覆盖 pi `1.10.0`；兼容性由测试矩阵与实际行为验证，不以版本区间硬限制安装） | `docs/packages.md` + `package.json` |
| `context_with_system` 在 `context` handlers 与系统恢复之后、`convertToLlm()` 与 provider 适配前运行；抛出/返回 `{messages}` 直接决定完整 transcript | pi 1.9.0 / 1.9.1 / 1.10.0 `dist/core/extensions/runner.js`、`types.d.ts` |
| `SessionManager.buildSessionProjection()` 返回 `{ sourceEntry, messages }[]`，已处理分支、最新 compaction 保留区与每个目标的最新 `context_edit`（`replacement === null` 时 `messages` 为空） | pi 1.9.0 / 1.9.1 / 1.10.0 `dist/core/session-manager.js` |
| `convertToLlm()` 把 `custom` 转为 `role: "user"` 文本块，system/user/assistant/toolResult 原样保留；`renderSystemMessageUpdate()` 对只有 `content` 的 system 消息原样返回，带 `sections` 才包装 `Updated system prompt section ...` | pi 1.9.0 / 1.9.1 / 1.10.0 `dist/core/messages.js`、`pi-ai/dist/utils/text.js` |
| 模型能力字段 `model.compat.supportsMidConvoSystemMessages` 决定适配器是否保留中段 system 消息；`openai-completions` / `openai-responses` 在该字段为真时保留，`anthropic-messages` 的本地 stub 实验已完成（见 §10 第十轮）但生产白名单仍不包含 | pi 1.9.0 / 1.9.1 / 1.10.0 `pi-ai/dist/utils/transcript.js` 与各 API 适配器 |

### 1.4 mcode 的可迁移机制（已核对的转述）

来源：`MiniMax-AI/minimax-code` 源码解读与技术报告（arXiv 2612.13801）。

| 机制 | mcode 做法 | 本插件的取舍 |
|---|---|---|
| 目录格式 | `<available_skills>` 内 `- name: description`（Markdown 列表），描述被截断时降级为 `- name` | **保留 pi 的 XML `<skill>` 格式**，不引入第二套格式；降级形态为同标签少 `<description>` |
| 预算 | `min(floor(窗口 × 2%), 5000)` token，单条描述 ≤ 1024 码点，两个受保护技能保留完整描述 | 本插件用**固定档位数量**而非 token 预算（`defaultSkillCount`），预算模式留作后续议题（`ctx.model.contextWindow` 已可用） |
| 冻结窗口 | 每个压缩窗口内 `<available_skills>` 字节冻结，窗口内变更走**追加的用户消息通知**（140–296 token），新通知取代旧通知 | pi 的 section diff 是等价且更强的机制；本插件的"变更"由 section 补丁承载，**不需要追加通知** |
| 使用评分 | `useCount × 0.5^(天数/30)` 30 天半衰期；新技能有保护期 | 直接迁移 |
| 排序 | 受保护技能最前，其余按名字排序；超预算时从字母序靠后的开始丢弃 | 评分排序（score 降序 → firstSeenAt 升序 → name 升序）**只用于自动档选取与同分决胜**；两档的渲染顺序都沿用 pi 的技能发现顺序（见 §4.1/§4.2） |
| SKILL_REQUIRED 硬门控 | 未读技能对应工具直接报错 | 不适用（pi 无技能-工具绑定） |
| 首轮预载 | Agent 声明的技能首轮全文注入 | 不需要（`/skill:name` 已覆盖显式路径） |

### 1.5 语义模型与资产事实（第十一轮）

- 模型：`minishlab/blink-multilingual-64M-int8`（Model2Vec 静态嵌入），revision `6221f95907a4522e78e9e7663ec65bf86edcffa7`，MIT。
- 资产：紧凑 `vocab.bin`（5,464,588 bytes，sha256 `093ed8f4daf34600d5d809297cb976a6407f0a8a31c2783fe67aae9f38a218a7`，`wordpiece-compact-v1`）+ `model.safetensors`（64,000,088 bytes，sha256 `728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d`，`[250000,256]` int8）；真实值由 `model-package/manifest.json` 与 `test/model-package.test.ts` 锁定。
- 运行时校验 manifest schema、文件大小与 SHA-256、safetensors header（`dtype === "I8"`、`shape[0] === vocab.tokenCount`、`shape[1] === manifest.dim`、`dim > 0`），不把 250000/256 写死在运行时代码里。
- 分发：独立可选包 `pi-skills-defer-model`（根包 `optionalDependencies` 精确锁定 `"0.1.0-alpha"`），资产不入仓库；`model-package/scripts/prepare-assets.mjs` 零第三方依赖地下载固定 revision 并编译 `vocab.bin`。解析顺序：显式 `modelDir`（绝对或相对 `ctx.cwd`，**唯一候选**，失败即告警并降级词法，不回退包模型）→ 未配置 `modelDir` 时使用已安装的 `pi-skills-defer-model` 包 → 缺失则静默降级为纯词法。语义通道有独立开关 `semanticEnabled`（默认 `true`）；为 `false` 时不加载模型、不查询语义、不产生语义告警。
- `vocab.bin` v1 布局（规范以 `src/semantic.ts` 的 `CompactWordPiece` 与 `model-package/scripts/prepare-assets.mjs` 为准）：96 字节小端头（0 magic `"BVOC"`、4 version=1、8 token 数、12 `unkId`、16 `maxInputChars`、20 `maxAddedUnits`、24 `tableSize` 2 的幂、28 offsets、32 added bits、36 first-char mask、40 hash table、44 chars、48 `totalUnits`、52 `bitsLen`），随后按 4 字节对齐依次为 `(numTokens+1)` 个 uint32 offsets、`ceil(numTokens/8)` 字节 added-token 位图、65536 字节首字符掩码、`tableSize` 个 uint32 开放寻址表（FNV-1a 32-bit，offset basis `0x811c9dc5`，prime `0x01000193`；表项为 `id+1`，0 为空）、`totalUnits` 个 UTF-16LE code unit 的词表字符；continuation piece 在哈希前先对两个 `#`（`0x23`）做两次 FNV 混合。加载器校验 magic/version/token 数、`unkId`、`tableSize` 幂与对齐、各段边界/偏移覆盖、表项范围与必填头字段。

---

## 2. 目标与非目标

### 2.1 目标

1. 把技能分为 **default** 与 **deferred** 两档：
   - **default**：pi 原生渲染（完整 name + description + location），渲染字节与 pi 未装插件时**完全一致**；
   - **deferred**：只给 name + location，不给 description，模型需要时通过 `skills_search` 工具按需检索。
2. 档位由三处决定：用户 pin（`/skills` 命令，三值为 `default` / `auto` / `deferred`）、使用反馈环自动晋升（衰减评分）、保护期（新技能不会一上来就被埋掉）。`newSkillDefaultPin` 配置新技能默认策略；缺少默认策略或存在未 pin 的可见技能时插件完全 passthrough，由 `/skills` 引导用户完成设置后通过 `/reload` 生效。
3. 提供**按需发现通道**：`skills_search` 工具对 deferred 技能的名称 + 描述做检索（frontmatter 精确触发词 + BM25 双层打分），返回 name / description / location，模型再用 `read` 加载全文。
4. 提供**自动可用性更新**：在 `before_agent_start` 的 `messageType === "user"` 轮次用 `event.prompt` 评估一次 deferred 索引，命中技能写入 `<system-availability-update>`：至多 `updateFullSkillCount` 条完整描述，其余以 name-only 列出；完整描述与 name-only 均按会话投影去重，配额与阈值控制增长；`skills_search` 继续保持为主动检索入口。
5. 不改动：pi 原生技能的加载方式（`read` 工具）、`/skill:name` 展开、slash 命令列表、`disable-model-invocation` 语义、pi 原生块的渲染字节。

### 2.2 非目标

- 不给 default 技能加描述预算（pi 现状全量渲染 default 子集，保持原样）。
- 不做技能-工具门控（pi 没有技能绑定工具的概念）。
- 不实现 mcode 式 token 预算降级（`renderMode` 只做两档切分；预算模式列为后续议题）。
- 不实现已推送描述的撤回、过期（TTL）或「新通知取代旧通知」语义；推送内容随对话历史累积。
- 不依赖 pi 原生的 `<system-availability-update>` 机制（pi 1.9.0/1.9.1/1.10.0 均无此机制），不通过 `systemPromptOptions.sections` 生成中段 system 更新来投递推送（默认不支持中段 system 的模型会把它折叠进首条 system prompt 并引入包装文案，破坏前缀缓存与去重）。
- 不设 name-only 条目总数上限，也不实现基于 `ctx.model.contextWindow` 的 token 预算截断；不提供独立于 `enabled` 的 availability-update 开关（`updateFullSkillCount: 0` 仍发送 name-only）。
- 不做负反馈降权（见 C5）。
- 不把请求期 system 角色映射扩展到未通过出站 payload 与跨轮缓存实验的 API（`anthropic-messages` 的本地 stub 实验已完成但本次仍不加入生产白名单，见 §4.8 与 §10 第十轮）。
- 不改变 `searchSkills()` 的打分公式、L1 豁免规则或 `triggerThreshold` 默认值，也不为推送新增独立阈值配置。
- 不把去重集合持久化到 `data.json`，不按 session id 维护跨进程状态。
- 不抑制模型主动重复调用 `skills_search` 时返回的完整描述，也不改变 `skills_search` 的工具返回契约；工具结果仍计入后续自动推送去重。
- 不改变 default/deferred 分类规则、pin 语义、`/skills` 命令与 TUI/RPC 交互行为；不构建通用的多扩展消息合并机制，推送只使用本扩展自己的 `customType`。
- 不响应 `messageType === "custom"` 的消息触发推送（包括本扩展自己的 `customType` 与其它扩展的 `sendMessage` 消息）；custom 消息只在请求期按模型能力映射历史自有更新消息。
- 不改 pi 本体；全部能力以扩展实现。若未来 pi 原生支持两档目录，接管逻辑应能一键退役（配置开关）。

---

## 3. 总体架构

```
┌──────────────────────────────────────────────────────────────┐
│ pi 进程 (jiti 加载本包)                                        │
│                                                              │
│  session_start ── 先刷盘再读 store；重置 epoch 状态（config 在工厂读取）│
│  若 enabled && semanticEnabled：后台预加载语义模型（fire-and-forget）│
│  session_compact ── 标记 epoch 边界（压缩后重算档位）          │
│                                                              │
│  before_agent_start                                            │
│    ├─ Catalog ── 分类(default/deferred) + 渲染                │
│    │     ├─ separate（默认）:                                  │
│    │     │    opts.skills = default 子集                        │
│    │     │    opts.sections.pi_skills_deferred = deferred 块     │
│    │     └─ takeover（可选）:                                   │
│    │          opts.sections.skills = 合并块                     │
│    └─ Availability update（仅 user 消息、整段 try/catch）      │
│         清洗/子句 → L1 逐子句 + L2 joined query → 语义 top-1   │
│         → 来源分层排序 → buildSessionProjection 去重 → 配额     │
│         → 返回 custom 消息（details.full / details.nameOnly）   │
│                                                              │
│  语义通道：idle 后台加载/懒启动 → 就绪最多等 1s → 原型索引按签名缓存 │
│            连续 3 次超时/编码异常熔断；失败不清权重/缓存         │
│                                                              │
│  context_with_system ── 按模型 compat+API 白名单把自有         │
│                         custom 更新消息原地映射为 system        │
│                                                              │
│  tool_result ── LoadTracker ── 技能文件读取 → useCount++        │
│                                                              │
│  registerTool("skills_search") ── BM25 + 触发词检索            │
│  registerCommand("skills")      ── 档位管理 UI / CLI / 引导     │
└──────────────────────────────────────────────────────────────┘
        │                                    │
  ~/.pi/agent/pi-skills-defer/      内存索引 (BM25 + 触发词 + 语义原型)
    ├─ config.json
    └─ data.json
```

包结构（主包纯 TypeScript、零运行时依赖；`model-package/` 为独立可选模型包，资产不入仓库）：

```
pi-skills-defer/
├── package.json          # pi.extensions: ["./src/index.ts"]
├── tsconfig.json
├── vitest.config.ts
├── README.md
├── CHANGELOG.md
├── src/
│   ├── index.ts          # 扩展入口：事件接线、工具注册、命令注册、passthrough/effective policy
│   ├── types.ts          # 共享类型（PinValue / PinEntry / Config）
│   ├── config-schema.ts  # DEFAULT_CONFIG + 14 项可设置字段元数据（零 I/O 单一真源）
│   ├── config.ts         # 配置解析 + 判别联合读 + writeConfigFields 原子写回
│   ├── settings.ts       # 设置值严格解析/校验/跨字段规划/显示格式化（零 I/O）
│   ├── settings-ui.ts    # TUI SettingsList 设置页 + RPC 设置菜单 + 提交/回滚
│   ├── atomic.ts         # writeFileAtomic（被 store 与 config 共用）
│   ├── store.ts          # data.json 读写 + 评分 + 三值 pin
│   ├── lock.ts           # 跨进程排他锁（原子发布 + 归属校验）
│   ├── catalog.ts        # 档位分类 + 指纹 + 就绪判定
│   ├── render.ts         # section 渲染（separate）、共享 renderSkillEntry、availability-update 与 notice 文案
│   ├── takeover.ts       # takeover 合并渲染（惰性加载 pi 渲染器）
│   ├── update.ts         # 去重收集、名额分配、请求期 system 角色映射（纯函数）
│   ├── apply.ts          # 把分类转成对 systemPromptOptions 的改动（纯函数）
│   ├── search.ts         # 分词 + BM25 + 触发词匹配（searchSkillsDetailed 暴露来源）
│   ├── pipeline.ts       # 清洗/子句、L1/L2 合并、语义准入、来源分层排序（纯函数）
│   ├── semantic.ts       # 紧凑 WordPiece、int8 原型索引、模型加载校验与超时熔断
│   ├── tracker.ts        # 工具调用 → 技能使用识别
│   ├── triggers.ts       # SKILL.md frontmatter 解析（triggers/aliases）
│   ├── guide.ts          # 引导状态机（planSetup / runSetupFlow / 未就绪指引）
│   ├── skills-ui.ts      # TUI 自定义列表 + RPC 菜单（filter / 搜索 / 操作回环）
│   └── command.ts        # /skills 命令路由与输出通道
├── model-package/        # 可选包 pi-skills-defer-model（manifest/scripts/README/LICENSE；资产不提交）
└── test/
    ├── *.test.ts         # 纯模块、引导、UI、契约、e2e、并发、锁、打包等 vitest 文件
    ├── fixtures/         # 并发屏障、语义模型夹具、trigger-eval.json 等
    ├── behavior/         # 干净容器行为测试（Containerfile / stub / runner / semantic-eval / real-proxy / run-real / run-with-openrouter.sh / extensions / README）
    └── release/          # 显式运行的发布验证与干预审计流水线（run-release-pipeline.sh / run-ab-experiment.mjs / audit-intervention.mjs / README）
```

---

## 4. 核心设计

### 4.1 档位分类（epoch 边界时重算）

输入：`systemPromptOptions.skills`（权威全量）+ `data.json` 的 usage/pins + 配置。

判定（对每个 `disableModelInvocation !== true` 的技能）：

1. **用户 pin**：`pins[name]?.tier` 为三类合法值之一：`default`（固定 default 并保留完整描述）、`auto`（参与自动档评分竞争）、`deferred`（固定 deferred）。**永远胜出**；显式 `default` 不受 `defaultSkillCount` 上限约束且每个占一个名额。
2. **自动档**：自动候选（`auto` pin、无 pin 或非法 pin 条目；无 pin/非法 pin 在就绪目录中不应出现，纯函数仍按自动候选防御性处理）按评分排序，取前 `max(0, defaultSkillCount − pinned default 数)` 个 → default，其余 → deferred。pinned default **占用名额**：若 pinned default 数大于等于 `defaultSkillCount`（含等号），自动档名额为 0，所有自动候选 deferred。
   - `score = max(decayedUsage, protectionBoost)`
   - `decayedUsage = useCount × 0.5^(距上次使用天数 / halfLifeDays)`，`useCount === 0` 时为 `0`
   - `protectionBoost = 1.0`，当 `useCount === 0` 且 `距首次发现天数 < protectionDays`；否则 `0`
   - 排序键：`score` 降序 → `firstSeenAtMs` 升序 → `name` 字典序升序（**完全确定性**）。该排序只决定自动档名额归属，**不重排渲染顺序**：两档条目都按 pi 传入的技能发现顺序输出（见 §4.2），`classify` 返回的 `defaultNames`/`deferredNames` 也按发现顺序排列，使 separate 模式的原生子集块与 pi 单独渲染同一子集逐字节一致。
   - `defaultSkillCount` 默认 8，可配；设为 `0` 时所有 `auto` 技能 deferred（显式 default 仍为 default），设为很大表示全部 default。
   - 自动分类结果只存在于 `classify()` 的内存结果中，**不回写 pin**。

**就绪判定与 passthrough**：

`isCatalogReady(config, visible, store) := config.enabled && config.newSkillDefaultPin !== null && unpinnedSkills(visible, store).length === 0`，其中 `visible` 已过滤 `disableModelInvocation` 且保持发现顺序；`unpinnedSkills` 只认合法 `PinValue`，非法或缺失的 pin 条目在读取 store 时已丢弃。`skills_search` 仅在工厂期 `enabled && newSkillDefaultPin !== null` 时注册（缺默认策略时不暴露）；已注册实例进入 passthrough 时工具保持暴露但返回空命中。扩展实例首次检测到未就绪（`before_agent_start` 或任意 `/skills` 调用）即锁存 `sessionPassthrough`：事件路径不修改 `skills`/`sections`、不调用 `markSeenSkills`、不生成 delta，也**不发起新的 availability-update 推送**。每个会话最多警告一次运行 `/skills`；`session_start` 重置提示标记、删除固定推送诊断键但不解除实例锁存。`/skills` 引导或子命令写入后更新实例级 `effectivePolicy` 并提示 `/reload`，新实例在重载后重新判定并开始正常工作。

**显式 passthrough 例外（请求期 system 角色映射）**：`context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射（见 §4.8）。这是为了避免会话中途新增未 pin 技能进入 passthrough 后，历史 `system` 消息突然降回 `user` 导致前缀缓存断裂；该 handler 不读写 store、不改 skills/sections、不依赖 epoch。

**epoch 状态机**：档位不是每轮重算，而是在以下边界重算：

| 边界 | 触发 | 说明 |
|---|---|---|
| E1 | 扩展实例启动后的首次 `before_agent_start` | `session_start` 时拿不到技能列表（`systemPromptOptions` 只在 `before_agent_start` / 命令上下文可得） |
| E2 | `session_compact` 之后的下一次 `before_agent_start` | 压缩是天然的缓存 epoch 边界，此时重算不额外破坏缓存 |
| E3 | `/skills` 命令显式 pin / auto / defer | 用户显式变更，立即重算（当前实例若已 passthrough 仍保持 passthrough 直到 `/reload`） |
| E4 | 技能集**结构性变更**（fingerprint 变化：技能名集合、`filePath` 或 `disableModelInvocation` 标记） | 防止长期保留过期路径；此时允许产生一次 section 补丁；新增无 pin 可见技能会使新实例进入 passthrough |

epoch 之外，**渲染每轮都做**（输入是活的技能列表 + 固定的档位），但因为档位不变、列表不变，渲染出的字节不变 → pi 的 diff 不产生补丁。

命令路径（`/skills`）通过 `classificationFor` 执行与 `before_agent_start` 内联实现相同的 epoch/fingerprint 判定：若 `epochDirty` 为真（例如刚经历 `session_compact`）、没有缓存或技能集指纹变化，**命令读取档位时也会立即重算并清除 `epochDirty`**，随后下一次 `before_agent_start` 复用同一结果，不会显示压缩前的陈旧档位。两条路径都用权威完整技能列表（含 `disableModelInvocation` 技能）计算 fingerprint；只读命令不会因列表口径不同而触发重算或推进档位。

### 4.2 渲染：两种模式

#### 模式 A：`separate`（默认）

- `systemPromptOptions.skills` 过滤为 **default 子集**（C2：这一步必须做，否则 pi 原生块仍含全部描述）。pi 自己渲染原生 `<skills>` section → **字节与 pi 单独渲染同一子集完全一致**（条目顺序保持 pi 的发现顺序，不插入排序）。
- 额外写 `systemPromptOptions.sections.pi_skills_deferred`：
  ```
  <pi_skills_deferred>
  <available_skills>
  The following skills are listed by name only: their descriptions are withheld until the task looks relevant. Use the skills_search tool to see what a skill does, then use the read tool to load a skill's file when the task matches its description.
    <skill>
      <name>pdf-tools</name>
      <location>/home/u/.pi/skills/pdf-tools/SKILL.md</location>
    </skill>
  </available_skills>
  </pi_skills_deferred>
  ```
- **notice 文案规范**（`render.ts` 的 `buildNotice(mode, reader)`）：文案对齐 pi 自己的 system prompt 措辞，由三段组成——
  1. 范围句：`separate` 模式下整个块只含 deferred 技能，用 `The following skills are listed by name only`（对齐 pi 的 `The following skills …`）；`takeover` 模式块内混有 default 与 deferred，必须说 `Some skills in this list are shown by name only`，否则会被读成全块 name-only。
  2. 中段固定：`their descriptions are withheld until the task looks relevant. Use the skills_search tool to see what a skill does, then `（用 `skill` 而非 `name`，与 pi 的 skill 术语一致）。**notice 不提“deferred”等内部档位名**，只说明存在 name-only 技能且 `skills_search` 工具可用（第二轮 Q1 定稿）。
  3. 加载句镜像 pi 的第二行引导语（`formatSkillsForPrompt`）：`read` → `use the read tool to load a skill's file when the task matches its description`；`bash` → `use bash to load a skill's file when the task matches its description`；`indirect` → `load a skill's file when the task matches its description`。
  - 排版与 pi 一致：notice 是 `<available_skills>` 内第一行，**后面不插空行**，直接接第一条 `<skill>`。
  - 与早期草案的差异：早期样例写作 `Some skills below … what a name does` 且插入空行。在 `separate` 模式下块内全是 name-only 技能，“Some … below” 与“全块都是”语义不符；`name` 不是行为主体；空行也不符合 pi 的块内排版——统一按本规范。`takeover` 的 `Some … in this list` 保留，因为它是唯一混排场景。
  - 已同步（2026-12-17）：`src/render.ts`、README、行为测试与 `render.test.ts` 精确文案断言均已按本规范更新。
- **availability-update 的 notice 变体**（§4.8）：同样是块内第一行裸文本（无 `<notice>` 标签、notice 后不插空行），不使用 `deferred` 内部词，按 `nameOnly.length > 0` 二选一：
  1. 含 name-only 条目：`Some skills matching the current message are listed by name only: their descriptions are withheld. Use the skills_search tool to see what a skill does, then <LOAD_HINT>.`（`updateFullSkillCount: 0` 时全部为 name-only，也用本变体）；
  2. 仅有完整条目：`The following skills match the current message; <LOAD_HINT>.`。
  `<LOAD_HINT>` 仍镜像 pi 的 read/bash/indirect 三变体；完整条目在前（保持 `hits` 顺序），name-only 在后（保持 `hits` 顺序）。
- **渲染顺序**：deferred 条目同样按 `options.skills` 的发现顺序过滤输出，不按 `classify` 排序重排（见 §4.1 / §10 第七轮 #34）。
- **约束**：
  - section 键必须命名空间化（`pi_skills_deferred`），避免与其它扩展冲突；
  - 若 pi 本身不会渲染 `skills` section（无 `read`/`bash` 读取工具），则**不写** deferred section——技能不可加载时列出它们没有意义；
  - 若 `systemPromptOptions.sections.skills` 已被其它扩展预先设置，**不碰它**（不假设那是 pi 生成的），只在旁边追加 deferred section；
  - deferred 为空时**不修改 `options.skills`**、不写新 section（no-op，见 §8 契约测试 1）；若已有本扩展留下的陈旧 `pi_skills_deferred`，则只删除该自有键（评审 #11）。

#### 模式 B：`takeover`（可选，配置 `renderMode: "takeover"`）

单块合并渲染，满足"deferred 与 default 出现在同一 `<available_skills>` 块内"的需求。

- 取 `formatSkillsForPrompt(defaultSkills, fileReadTool).trim()` 作为原生基底；
- 校验锚点（任一不符或渲染器抛异常 → **fail-open**，退回模式 A 并打一次性 warning）：
  - `<available_skills>` 与 `</available_skills>` **各恰好出现一次**，且闭合标签在开标签之后；
  - 原生文本必须**以对应 reader 模式的精确头部开头**：pi 的三行引导语 + 空行 + `<available_skills>`（三种 reader 文本见 §1.1；校验的是硬编码的预期文本，pi 改文案即失配，正好触发 fail-open）；
  - 拼接逻辑拆成纯函数（输入原生文本、notice、deferred 条目），单测用漂移样本覆盖失配分支；
- 合并：在 `</available_skills>` 之前插入 deferred 的 name-only 条目（同样的 `<skill>` 标签，少 `<description>`）；
- 引导语**只加不改**：pi 原生三行原样保留，name-only 说明（takeover 变体）作为 `<available_skills>` 内的第一行，其后不插空行；
- deferred 条目顺序同样沿用 `options.skills` 的发现顺序。
- 实现：`mergeTakeoverSection(native, deferred, fileReadTool, notice)` 是纯校验/拼接函数，`renderTakeoverSection` 负责调用 pi 渲染器；单测覆盖 read/bash/indirect 精确头部、锚点缺失/重复/顺序、渲染器异常与头部漂移样本。默认档为空（如 `defaultSkillCount: 0` 或全部 pin deferred）时 `formatSkillsForPrompt([])` 返回空串，按锚点失配 fail-open 到 separate（此时仅渲染 deferred 块）并打一次性 warning；该边界已有测试。

**取舍**：模式 B 依赖 pi 输出文本的锚点稳定性，pi 升级改了格式就会失配；失配时 fail-open 到模式 A，代价只是"两个块"而非"技能消失"。

### 4.3 `skills_search` 工具（按需发现通道）

注册 `skills_search`（`exposure: "direct"`，`defaultActive` 默认 true，`promptSnippet` 让它出现在 `<tools>` 的一行摘要里；实现依赖 pi `registerTool` 的默认值，不重复显式写这两个字段，行为测试确认真实 CLI 中可见）。

| 参数 | 类型 | 说明 |
|---|---|---|
| `query` | string | 自然语言描述的技能需求（如 "extract tables from a pdf"） |
| `limit` | number? | 返回条数，默认 `maxSearchResults`（默认 3）；钳制为 `Math.min(maxSearchResultsHardLimit, Math.max(1, Math.trunc(requested)))`，因此上限默认 8、下限 1（`0` 或负数仍返回 1 条结果） |

行为：
1. 仅检索 **deferred** 技能（default 技能的描述已在目录里，无需重复检索）。
2. 打分：BM25(查询, 名称 + 描述) 归一化后融合 frontmatter 触发词命中分（§4.4）。
3. 返回 `name` / `description` / `location`，按分降序；`description` 超过 1024 字符时截断并追加 `...`（Agent Skills 规范上限即 1024，实现保留防御性截断）。
4. 无命中时返回明确说明（不是空数组），并提示可放宽措辞。
5. 结果落在 tool result 里 → 随对话自然淘汰，不污染系统前缀。
6. 工具返回契约不变；成功结果中的 `details.hits[].name` 计入后续自动推送的完整描述去重（§4.8）。模型显式重复调用 `skills_search` 仍返回完整描述，不做抑制；结果描述超过 1024 字符的截断仅影响工具文本，不影响去重计数。

模型侧的完整链路：`skills_search` 拿到 name+location → `read` 读 `SKILL.md` → 按技能说明执行。**与 pi 原生的"用 read 加载技能"心智模型一致**。

### 4.4 触发词索引与检索

**索引内容**（内存，随会话重建）：
- 每个 deferred 技能一条文档：`name` + `description` + frontmatter `triggers`/`aliases`（`triggers.ts` 自行解析 `SKILL.md`，因为 pi 丢弃了这些字段；YAML 解析失败静默跳过）。

**分词**（`search.ts`，零依赖）：
- 归一化：小写化、全角转半角、去除标点；
- ASCII：按非字母数字切词，长度 ≥ 2 保留；长度 > 3 且以单个 `s` 结尾（非 `ss`）时去掉词尾 `s` 做简单词干化（`tables` → `table`）；单字母只有原词为大写时才保留（如 `R`、`C`；`Pi`、`PDF` 等长度 ≥ 2 的转为小写保留）；
- CJK：连续 CJK 字符 run 长度为 1 时保留该单字（停用词除外）；长度 ≥ 2 时输出相邻字符 **bigram**；
- 停用词表（英文常见词 + 中文常见虚词）小而固定。

**双层打分**：

| 层 | 规则 | 作用 |
|---|---|---|
| L1 精确触发 | 查询归一化后**以完整词边界**包含该技能的任一 trigger/alias 归一化短语（CJK 按子串，见下） | 融合分直接置 `1.0`，无条件入选（不受 threshold 过滤） |
| L1 技能名 | 查询归一化后以完整词边界包含技能名（CJK 按子串，见下） | 融合分抬到 `0.9`，同样无条件入选、不受 threshold 过滤 |
| L2 相关性 | 见下 | 提供基础相关性 |

**L2 的计算**（自实现，零依赖）：

- 文档 = 技能名 + 描述 + 触发词，分词后建倒排；
- `idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))`，**只对语料中存在的查询词求和**（语料外的词不参与，否则会无端压低覆盖率）；
- `coverage = 已命中词的 idf 之和 / 全部查询词的 idf 之和`（语料内的词）；
- 词项饱和用 BM25 的 tf 分量（含长度归一化）：`sat(t) = f / (f + k1 * (1 - b + b * |d| / avgdl))`，`k1 = 1.2`、`b = 0.75`；
- `L2 = coverage × (0.5 + 0.5 × mean(sat))`，落在 (0, 1]。

融合分 = `max(L2, L1 命中分)`。阈值 `triggerThreshold`（默认 0.6）—— **宁缺毋滥**，只约束 L2；L1 命中无条件入选。

**L1 的评估时机**：L1 在查询分词、停用词过滤与“语料中不存在词”过滤**之前**评估，因此查询全是单字符或停用词（如 `r`、`q`）时仍会走 L1；归一化为空（纯标点/空白）时 L1 不命中。L2 在无有效查询词时视为 0（只保留 L1 命中）。

**词边界**：ASCII 短语必须落在词边界上，所以触发词 `go` 不会匹配 `goal`；CJK 没有词边界，按子串匹配。

**评估时机**（按需 + 自动推送）：

- `skills_search` 工具调用时评估一次，查询文本 = 工具参数 `query`（截断到 `queryMaxChars`，默认 2000）。
- 自动推送评估（§4.8）发生在 `before_agent_start` 的 user 消息轮次，查询文本 = `event.prompt`（截断到 `queryMaxChars`）。索引按 epoch 缓存，但每个 epoch 首次推送评估会同步读取全部 deferred 技能的 `SKILL.md` 解析 `triggers`——冷启动延迟从「首次工具调用时」转移到「每个 epoch 首次推送评估」；单文件读取/解析异常被 `src/index.ts` 的 `try/catch` 捕获并降级为 `triggers = []`，不阻断整轮对话（measurement 见 §8.1 / §10 第十轮）。

> **L1 在两种形态下的作用**：`skills_search` 中 L1 影响检索排序与阈值判定；自动推送中 L1 触发词（1.0）/技能名（0.9）同样无条件入选，L2 受 `triggerThreshold` 约束。`/skill:name` 展开仍走 pi 原生路径；名字存在于当前技能目录的展开块整轮跳过自动推送。

### 4.4.1 自动推送的并行触发流水线（第十一轮）

`skills_search` 保持原有整句 `searchSkills()` 契约；自动推送改用 `src/pipeline.ts` 的纯函数组合：

1. `cleanAndSplitPrompt(prompt, queryMaxChars)`：先按 `queryMaxChars` 截断，去掉 `` `skills_search` ``/`skills_search` 提及并把连续空格/制表符（`[ \t]{2,}`）压成一个空格，再按 `\n`、`、`、`,`、`，`、`;`、`；` 拆子句，去空白并**先按未截断文本去重**，最多 8 条，每条按 Unicode code point 截断到 128。
2. `collectLexicalCandidates(index, clauses, triggerThreshold)`：**L1 逐子句**用 `searchSkillsDetailed` 取 `source === "l1"`；**L2 在 `clauses.join(" ")` 的清洗后整句上运行一次**（保留原抗稀释语义），取 `source === "l2"`。跨结果合并时 L1 胜 L2，同来源取高 score。
   - 实现决策：原草案写“L2 按子句运行”，但回放实测 `#10` 的泛化子句（“你的message具体有什么”）会以 0.84 误命中泛化技能，违反门禁“#10/#12/#20 零误触发”。因此 L2 保持整句；`test/pipeline.test.ts` 有对应的 joined-query 负例，`test/fixtures/trigger-eval.json` 有回放门禁。
3. `semanticRuntime.evaluate(clauses, deferredEntries, cwd)`：逐子句取 top-1 排名（`semantic.ts`）。
4. `selectSemanticCandidates(rankings, lexicalNames, semanticThreshold, entries?)`：只接受每个子句的 top-1；`sim >= semanticThreshold`；只要存在 top-2 就统一要求 `top1 - top2 >= 0.05`（无高置信豁免）；已在词法候选池中的技能排除且 top-1 在池中时**不**顺延到 top-2；同一技能跨子句取最高分；传入 `entries` 时从当前 deferred 目录补齐 description/location 并跳过缺失项。
5. `buildTriggerCandidates({ index, clauses, triggerThreshold, semanticThreshold, semanticRankings, entries })` 组合词法与语义候选，再经 `rankTriggerCandidates(candidates)` 防御性按 name 去重，按 `(sourceRank: l1=0, l2=1, semantic=2, score 降序, name 升序)` 排序，不修改输入。生产 `index.ts` 与评测脚本共用该函数。

语义模型细则（`src/semantic.ts`）：
- 词表：紧凑 WordPiece v1（BMP CJK 判定、BertNormalizer 子集、added-token 最长匹配、`FixedLength(100)`、FNV-1a 开放寻址词表）；`embedText` 跳过 `[UNK]`/越界 token，有效 token 数为 0 或向量范数为 0 时返回 `undefined`（跳过该子句，绝不产生 NaN）。**已知偏差（2026-12-23 记录）：** `CompactWordPiece.normalize()` 当前仅做 NUL/控制字符过滤、空白归一、CJK 加空格与 `toLowerCase()`，未实现完整 `BertNormalizer` 的 Unicode 归一化与去重音（accent stripping），与参考 tokenizer 不保证完全对齐；现有 `semantic-eval.json` 的 51 条 CI 样本与 6 条回放未覆盖重音/全角变体，门禁不能证明该对齐；后续可补实现或调整契约。
- 原型：每个技能按 name 排序，name 与 description 各一条原型，L2 归一化后按 `scale = maxAbs / 127` 量化 int8，扁平 TypedArray 存储；子句分与技能分取两原型最大余弦。
- 加载与哈希：资产 SHA-256 以 1 MiB 分块异步计算并在块间让出事件循环（`setImmediate`），使 1 秒等待定时器在哈希 64 MB 权重期间仍可触发。`session_start` 仅在 `enabled && semanticEnabled` 时后台 `start(cwd)`；`evaluate` 在 `idle` 时用传入 cwd 惰性 `start`，在 `loading` 时最多等 `READY_WAIT_TIMEOUT_MS = 1000ms`。超时保留 `loading`（晚到成功可恢复）；连续 3 次超时置 `failed`（`load-timeout`）并告警，但**之后晚到的健康加载仍会把状态恢复为 `ready`**；连续 3 次编码异常置 `failed`（`encode-error`）；失败不清除已加载权重或原型缓存。`invalidateIndex()` 只清原型缓存，不重载模型。
- 解析与告警：显式 `modelDir`（绝对/相对 cwd）是唯一候选，失败时直接告警一次（键 `semantic-model-unavailable`）并降级纯词法，**不回退到包模型**；未配置 `modelDir` 时用 `createRequire` 解析 `pi-skills-defer-model/manifest.json`，包缺失静默，包存在但校验失败告警一次（同键）。`semanticEnabled: false` 不启动加载、不调用 `evaluate`、不告警。告警走 stderr，经 `warnOnceByKey` 在扩展实例内每键一次（`availability-update-failed` 由 `session_start` 重置为每会话一次）。

### 4.5 使用统计与晋升

**识别**：`tool_result` 事件中，`toolName === "read"` 且解析后的 `input.path` 命中某技能的 `filePath`（或其 `baseDir` 下的文件）→ 该技能 `useCount++`、`lastUsedAtMs = now`。`tool_result` handler 能拿到 `ctx.cwd`，因此先按 pi `resolveToCwd` 的最小语义解析输入路径：展开 `~`、去掉前导 `@`、规范化 Unicode 空格、相对路径相对 `ctx.cwd` 解析（绝对路径保持不变）；再对解析结果与技能 `filePath`/`baseDir` 尝试 `realpathSync`（失败回退原值）后比较：与 `filePath` 相等，或位于 `baseDir` 之下（用 `path.relative` 判定，不依赖字符串前缀；符号链接解析后同样归属）。不镜像 pi 的 macOS NFD / AM-PM 文件名变体——这类路径若仍成功 read，在普通解析下可能不计入，记录为已知边界。`tool_result` 携带调用参数且只对真正执行的调用触发：被 block 的 read 不计入，**`isError` 为真的失败 read 也不计入**。

**显式点名**：`before_agent_start` 里，若 `messageType === "user"` 且 `event.prompt` 能被 pi 导出的 `parseSkillBlock` 解析，说明 pi 已把 `/skill:<name>` 展开成技能块 → 该技能 `useCount++`。用展开后的块而不是原始文本，是因为它只会在技能**真的存在**时出现（不存在的技能名 pi 不会展开，也就不会被计入）。

> `input` 事件在 pi 展开技能命令之前触发，原始文本里的 `/skill:` 名字可能不存在，所以不用它做统计。

**持久化**：在 `agent_settled`（最终边界，`agent_end` 不代表结束）刷盘，`session_start` 重读 store 前与 `session_shutdown` 兜底刷盘；文件锁内重新读盘并应用本会话增量（计数**相加**、`lastUsedAtMs` 取新、`firstSeenAtMs` 取旧、pin 按 `updatedAtMs` 后写覆盖），再临时文件 + `rename` 原子写回。完整并发规则见 §4.7。

**晋升**：下一 epoch 边界按 §4.1 重算。**同一次会话内不自动晋升**——这是刻意的：档位一变就会改 section 字节 → 破坏前缀缓存。

### 4.6 `/skills` 命令

`pi.registerCommand("skills", …)`（pi 的技能命令是 `/skill:` 单数，无冲突），命令描述为 `Inspect the skill catalog, pin or reset skills, and edit pi-skills-defer settings.`。子命令集合为 `list` / `pin` / `auto` / `defer` / `show` / `setting` / `reset`（无 `unpin`）。

**入口路由**：
- `enabled: false`：除 `setting` 外的所有子命令与无参数都只返回 `pi-skills-defer is disabled in its configuration.`（warning），不校验、不写入、不引导；`setting` 仍完全放行（可读取/修改 `config.json`，包括重新启用）。
- 未就绪（`planSetup` 判定 stage 不为 S4）：无参数在 TUI/RPC（`ctx.hasUI`）进入 S1/S2/S3 引导对话框（`runSetupFlow`），在 print/JSON 输出未就绪指引文本；同时锁存 `sessionPassthrough`。
- 就绪但当前实例 `sessionPassthrough`：无参数输出 `Setup saved. Run /reload to apply the changes.`；`list` 输出 `<N> skills · reload pending` 诊断。
- 就绪且活跃：无参数在 TUI 打开自定义列表、RPC 打开 `select`/`input` 菜单、非 UI 输出 default/deferred 计数；`list` 始终输出文本诊断（tier/score/pin 或 not ready/reload pending）。

**引导状态机**（`src/guide.ts` 的 `planSetup`）：S4 就绪；S1 缺默认策略且无可见 pin；S2 缺默认策略但已有可见 pin；S3 有策略但存在未 pin 可见技能。S1/S2 先写配置再写 pins，S3 只写 pins；任何一个对话框取消都不写入并通知 `Setup canceled. No changes were saved.`；写失败按 `The setting was not saved: ...` / `The pin was not saved: ...` 上报（配置损坏/版本不符追加恢复指引）；成功时按 `finalPinnedDefaultCount > 0 && >= defaultSkillCount` 发出溢出 warning，然后通知 `Setup saved. Run /reload to apply the changes.` 并置位 `markSetupNotified` / `latchPassthrough`。

**TUI 列表**（`src/skills-ui.ts`）：
- 使用 `ctx.ui.custom()` 渲染自定义组件；filter 为 `all` / `default` / `auto` / `deferred`，按 pin 值精确匹配且不重排发现顺序；搜索匹配 `name + description`，用 `@earendil-works/pi-tui` 的 `fuzzyFilter`（空查询恢复发现顺序），与 filter 为 AND 叠加。
- Filter 键位复用 `/tree` 的键位 ID（`app.tree.filter.all/default/noTools/userOnly/cycleForward/cycleBackward`），并在 hint 显示当前配置按键；`decodePrintableKey` 处理 Kitty 序列，普通无控制字符输入同样追加为搜索字符；`Backspace` 删除末尾字符；`Esc` 搜索词非空时先清空，空搜索词时退出命令。
- 列表窗口最多 12 行、选中项居中并夹紧；每个操作（pin/auto/defer/show description）完成后外层循环用最新 `state.rows()` 重新打开列表并保留 filter/query；只有一级列表空搜索词下的 `Esc` 才退出。行格式 `name — tier · score 1.23 · pin auto`。

**RPC 菜单**：`ctx.ui.custom()` 在 RPC 下返回 `undefined`，改用 `ctx.ui.select` / `ctx.ui.input` 循环实现等价操作：主菜单标题 `Skills (displayed/total)`，固定项 `Filter: <filter>`、`Search: <query|(none)>`、有搜索词时的 `Clear search`，随后是带序号的技能行；按固定 label 数组下标映射技能，不解析 label 字符串。顶层取消退出命令。

**非 UI 子命令**：`pin/auto/defer <name>` 写对应 pin；`show <name>` 输出名称/描述/路径。`pin/auto/defer` 与 `reset` 成功文案在实例 passthrough 且写入后 `isReady()` 为真时追加 ` Run /reload to apply the changes.` 并调用 `markIncompleteNotified()`。

**`/skills setting`（全部 14 个可设置字段）**：字段元数据唯一真源为 `src/config-schema.ts` 的 `SETTING_DEFINITIONS`（零 I/O）：`enabled`、`renderMode`、`defaultSkillCount`、`protectionDays`、`halfLifeDays`、`newSkillDefaultPin`、`updateFullSkillCount`、`triggerThreshold`、`maxSearchResults`、`maxSearchResultsHardLimit`、`queryMaxChars`、`semanticEnabled`、`semanticThreshold`、`modelDir`。每次调用先经 `getSavedConfigView()` 读 `config.json`（判别联合，见 §4.7）；`error` 状态立即 fail-fast 报告并返回（`repair:true` 时追加 `Fix or remove config.json, run /reload, and retry /skills.`），不进入任何设置界面。四种形态：
- `setting`（无参数）：TUI 用 `pi-tui` 的 `SettingsList` 平铺 14 项（`maxVisible` 10、`enableSearch:true`，搜索只匹配键名，`currentValue` 保持规范显示，pending 只写入 `description` 并原地更新）；RPC 用 `select` 字段列表 + 内层 `select`/`input` 循环；非 UI 输出 14 行 `key = value`（有 pending 时附 `(active <v>, reload pending.)`）。
- `setting <pin>`（旧语法）：等价于 `setting newSkillDefaultPin <pin>`。
- `setting <key>`：输出 `key = <display>`（有 pending 时附 active 值）+ 该字段描述。
- `setting <key> <value>`：严格解析（`parseSettingInput`）→ 规划（`planConfigUpdate`）→ 写入（`writeConfigFields`）；成功输出 `<key> set to <display>.` 或双键钳制文案 `maxSearchResultsHardLimit set to <v>; maxSearchResults clamped to <v>.`，并统一追加 ` Run /reload to apply the changes.`。失败输出 `The setting was not saved: <error>`（`repair:true` 追加恢复指引）。

值语法与跨字段规则：布尔仅精确 `true`/`false`；枚举严格匹配；整数用严格十进制正则（无符号、无前导零、安全整数）并受上下限约束；阈值接受 `0`、`1` 或 `0.xxx`/`1.xxx` 且落在 `[0,1]`；`modelDir` 空串或字面 `null` 写入 `null`，其余保留 trim 文本（命令层多词输入以空格重新连接）。`maxSearchResults` 高于当前 `maxSearchResultsHardLimit` 时拒绝（`Must be <= maxSearchResultsHardLimit (<limit>).`）；调低 `maxSearchResultsHardLimit` 到低于当前 `maxSearchResults` 时同一次写入把 `maxSearchResults` 一并钳制到新上限。`enabled:false` 仍放行。pending 对比基准是工厂期原始 `config`（`getRunningConfig()`），不是命令写入后更新的 `effectivePolicy`。
- TUI 提交失败以写入前旧显示值 `updateValue` 回滚该行并 `invalidate()` + `requestRender()`；成功更新 `currentSaved` 并原地刷新全部 14 项描述；数字/路径子菜单 `Input` 按最新 `currentSaved` 预填，语法/耦合错误保持打开并显示错误，`Esc` 取消。
- RPC 写失败通知后回到字段列表继续；`modelDir` 为两步选择（`Set path...` / `Use default (null)`），空串或取消返回字段列表。

**`/skills reset`**：批量把当前 `visible` 技能重新 pin 为同一选项。
- 校验顺序：先校验参数（多于 1 个 token 或单 token 非 pin → `Usage: /skills reset <auto|default|deferred>.`），再校验无参数且非 UI → 同一 usage；然后检查 `visible.length === 0` → `No visible skills to reset.`。
- 显式 `reset <pin>` 免确认直接写；UI 无参数先 `select("Choose a pin for all <N> visible skills:", [auto, default, deferred])`，取消退出，再 `confirm("Reset skills", 'Reset all <N> visible skills to "<pin>"?')`（Yes/No/Cancel），否则退出。
- 只写 `visible` 技能（不触碰隐藏/`disableModelInvocation` 技能的既有 pin，也不清理历史 pin 或 usage）；一次 `setPins` 批量写入（共享时间戳）。
- 写失败 `The pin was not saved: <error>`；`pin === "default"` 时按共享 `overflowWarning(finalPinnedDefaultCount, defaultSkillCount)` 发出溢出 warning。
- 成功文案 `All <N> visible skills pinned to <pin>.`；实例 passthrough 且写入后 `isReady()` 为真时追加 ` Run /reload to apply the changes.` 并 `markIncompleteNotified()`；实例 passthrough 但 `newSkillDefaultPin === null` 时追加 ` Set the default pin for new skills with /skills setting <auto|default|deferred> before /reload.`。

**输出通道**：TUI 与 RPC 模式用 `ctx.ui.notify`；pi 不注入 UI 上下文的模式（print 与 JSON）里 notify 落空，命令改为直接写 **stderr**——print 模式的 stdout 是答案通道，JSON 模式的 stdout 是事件流，两者都不能被插件占用。

> **证据状态**：print、JSON、RPC 三种模式均已在干净容器内通过真实 pi CLI 验证（`test/behavior/run-behavior.mjs`）：print/JSON 的命令输出只出现在 stderr、stdout 保持干净/合法 JSONL；RPC 通过 `extension_ui_request` 的 notify / select / input 子协议驱动，覆盖引导、reload 提示、菜单 filter/search/clear/pin 与写失败。`/skills setting` 与 `/skills reset` 新增的 6 个行为场景及宿主导出检查已写入脚本；2026-12-23 重建镜像后离线运行 `report.json` 已执行 46 项场景（46/46 通过、3/3 strict probes 通过、`ok: true`，`checkedAt: 2026-12-23T11:47:38.529Z`）；此前 2026-12-23 本地运行 41/46 失败的 5 项已由 §10 第十四轮修复（1 项 stderr 断言冲突 + 4 项 Bun 自动安装超时）。`test/command.test.ts` / `test/guide.test.ts` / `test/skills-ui.test.ts` / `test/settings.test.ts` / `test/settings-ui.test.ts` 固化各分支与全部逐字文案。

命令上下文可用 `ctx.getSystemPromptOptions()` 取到权威技能列表（`ExtensionCommandContext` 专有），无需依赖 `before_agent_start` 跑过。命令读取档位通过 `classificationFor` 执行与 `before_agent_start` 内联逻辑相同的 epoch/fingerprint 判定：`epochDirty` 为真（如刚压缩）时立即重算并清除标记，不会显示压缩前的陈旧档位；display 过滤 `disableModelInvocation`，但用于 fingerprint 的分类输入保留完整列表，只读命令不会触发重算或推进档位。未就绪或 passthrough 的 `list`/无参数路径不调用分类。

**此命令只改档位，不改 pi 自身的 `/skill:` 命令列表**（后者来自 resource loader，保持原样）。

### 4.7 持久化与配置

**数据目录**：`join(getAgentDir(), "pi-skills-defer", "data.json")` —— 放在 agent 目录而非包目录，npm 更新不会覆盖；`getAgentDir()` 尊重 `--agent-dir` / `PI_CODING_AGENT_DIR`。`config.json` 在扩展工厂初始化时读取一次（`/reload` 重新加载扩展时重读）；`session_start` 只重新读取 `data.json`。

`data.json`：
```json
{
  "version": 1,
  "usage": { "pdf-tools": { "useCount": 3, "lastUsedAtMs": 1733900000000, "firstSeenAtMs": 1733000000000 } },
  "pins": { "pdf-tools": { "tier": "default", "updatedAtMs": 1733900000000 } }
}
```

`pins` 的值带时间戳；`tier` 只有三类合法值 `default` / `auto` / `deferred`，**没有墓碑**：读取时 `tier: null`、未知值或非法时间戳条目直接丢弃，该技能视为未处理（从而参与就绪判定与引导）。两个字段都是为**并发合并**服务的（见下）。

**并发写入**：会话内只记录**待提交的增量**（使用次数 +1、`firstSeenAt` 时间戳、pin 变更），刷盘时：

1. 取得**排他文件锁**：把 `pid:token` 写入同目录唯一临时文件，再用 `linkSync(tmp, lockPath)` 原子发布（`EEXIST` 表示已被持有；临时文件在成功或失败后都清理）。锁文件从出现起就是完整内容，不存在“文件已存在但尚未写入”的空窗；
2. 重新读盘（拿到别的会话刚写的最新状态）；
3. 把增量**应用**上去：使用次数**相加**（不是取最大值——两个会话各记一次，结果必须是 +2）、`lastUsedAtMs` 取新、`firstSeenAtMs` 取旧；
4. 原子写回，释放锁。

pin 按 `updatedAtMs` **后写覆盖**；批量写入（引导/策略应用）共享同一时间戳并放在同一次 delta 中，单次刷盘完成。相同毫秒内的冲突由刷盘顺序决定（锁保证了顺序），跨机器时钟偏差未处理。`setPins` 写盘失败时回滚内存 store 并向上抛出，pending delta 仍按既有行为合回队列等待重试。

**锁归属与恢复**：锁内记录 `pid:token`，pid 必须为正整数（0/负 pid 视为无法解析的锁）。持有者存活用 `process.kill(pid, 0)` 判断（活着的慢持有者不会被当陈旧）；确认持有者已死后，必须**重读锁文件并比对原始字节仍是观察到的同一把锁**才清理。无法解析的锁（损坏/空/外来格式）视为异常残留：仅当 mtime 年龄超过短暂宽限（1 秒）且重读原始字节未变时才清理，避免误删旧版本并发创建窗口中的活锁。释放时也只删除 token 仍是自己的锁。获取锁最多等 5 秒，超时抛错。

`config.json`（全部字段可选，缺省用内置默认值）：
```json
{
  "version": 1,
  "enabled": true,
  "renderMode": "separate",
  "defaultSkillCount": 8,
  "protectionDays": 7,
  "halfLifeDays": 30,
  "triggerThreshold": 0.6,
  "maxSearchResults": 3,
  "maxSearchResultsHardLimit": 8,
  "queryMaxChars": 2000,
  "newSkillDefaultPin": null,
  "updateFullSkillCount": 3,
  "semanticEnabled": true,
  "modelDir": null,
  "semanticThreshold": 0.6
}
```

`newSkillDefaultPin` 仅接受 `auto` / `default` / `deferred`，缺失、非法、文件损坏或版本不符时解析为 `null`（未配置默认策略）。配置解析由 `resolveConfig` 统一钳制与回退：`defaultSkillCount` 经 `readNonNegativeInt`（有限负值截断为 `0`，小数截断，非数字或非有限值回退默认值 `8`）；`triggerThreshold` 裁剪到 `[0, 1]`（非数字或非有限值回退 `0.6`）；`maxSearchResults` 经 `readPositiveInt`（小数截断；截断后不大于 0、非数字或非有限值回退 `3`）后钳制到 `maxSearchResultsHardLimit`（缺省 `8`）。`updateFullSkillCount` 默认 `3`，表示一次 `<system-availability-update>` 的完整描述名额上限；`0` 表示不分配完整名额（未发送、未列出的命中全部以 name-only 列出）。解析复用 `readNonNegativeInt`：有限负数截断为 `0`，小数截断，非数字或非有限值回退 `3`；损坏或版本不符时随整体配置回退默认值。`semanticEnabled` 用 `readBoolean` 解析，默认 `true`；为 `false` 时跳过语义模型加载/查询，但保留词法触发流水线。`modelDir` 仅保留非空字符串的 trim 值，否则 `null`（默认）；显式设置后为权威路径，失败告警并降级词法，不回退包模型。`semanticThreshold` 用 `readNumber` 后裁剪到 `[0, 1]`，默认 `0.6`。

**配置读写契约（`src/config.ts` + `src/config-schema.ts` + `src/settings.ts`）**：
- `readConfigFile(path)` 返回判别联合 `ConfigFileView`：`ok` / `missing` 携带解析后的 `config`（`missing` 时等于 `DEFAULT_CONFIG`），并可带 `warnings`（未知键 `Unknown config.json keys are ignored: ...`、读取归一化 `config.json values were normalized on read: ...`）；`error` **不携带 config**（避免调用方误用回退值），带 `error` 文本与 `repair` 标志。`repair:true` 仅用于 JSON 非法、非对象、`version !== 1`（`Fix or remove config.json, run /reload, and retry /skills.`）；读权限/IO/`EISDIR` 等读错误 `repair:false`，不追加恢复指引。
- `writeConfigFields(path, key, value)`：入口白名单与值校验（未知键 `Internal error: Unknown setting: <key>.`；`newSkillDefaultPin` 非法 `Internal error: Invalid newSkillDefaultPin value: <value>.`；其余非法 `Internal error: Invalid <key> value: <value>.`）；同步读盘校验对象与版本（错误文本同 `readConfigFile`）；以盘上原始对象为 base（保留未知字段与 version 缺省，缺文件时 `{ "version": 1 }`），对最新 `resolveConfig(base)` 重新执行 `planConfigUpdate`（含跨字段钳制）后再合并写回；以 2 空格缩进 + 尾随换行经 `writeFileAtomic` 原子替换；返回 `{ config, updates, changedKeys }`（`ConfigWriteResult`）。从 `index.ts` re-export 该类型。
- `config-schema.ts`（零 I/O）：`DEFAULT_CONFIG`、`SettingKey = Exclude<keyof Config, "version">`、`ConfigPatch`、`SettingDefinition` 与 `SETTING_DEFINITIONS`（14 项顺序即 UI/列表顺序，`label = key`、`default = DEFAULT_CONFIG[key]`）、`settingDefinitionOf`、`RENDER_MODE_VALUES`。
- `settings.ts`（零 I/O）：`isSettingKey`、`parseSettingInput`（严格十进制/阈值小数语法；错误文案 `Invalid value "<raw>" for <key>. Expected <constraint>.`；`modelDir` 空串/`"null"` → `null`，否则 trim）、`validateSettingValue`、`planConfigUpdate`（`maxSearchResults` 超上限拒绝；调低 hardLimit 联动钳制）、`applyConfigUpdates`、`formatSettingValue`（`null` 显示 `(unset)` 或 `(default)`）、`pendingKeys`、`formatSettingDescription`、`formatSettingQuery`、`formatAllSettings`。

配置写回没有额外跨进程锁（低频显式操作，最后写入为准），且不修改工厂期内存 `config`：`index.ts` 的 `updateConfig(key, value)` 在写入成功且 `key === "newSkillDefaultPin"` 时同步更新实例级 `effectivePolicy` 并调用 `markIncompleteNotified()`；其余字段与运行时生效仍要求 `/reload` 新建实例。命令与 UI 通过 getter 读取最新状态：`getSavedConfigView`（每次 `readConfigFile`）、`getRunningConfig`（返回工厂期原始 `config`，作为 pending 对比基准）、`getStore` / `getConfig` / `getClassification` / `getRows`。

`writeStore` 与配置写回共用 `src/atomic.ts` 的 `writeFileAtomic`（目录递归创建、同目录临时文件、`renameSync` 原子替换、失败清理临时文件）。

会话内状态（索引、epoch 计数器、档位快照）纯内存，不持久化。

### 4.8 自动 availability-update 与请求期 system 角色映射

本节是自动 availability-update 与请求期 system 角色映射的权威设计（实现位于 `src/update.ts`、`src/render.ts` 与 `src/index.ts`）。

**模块与接口**：纯逻辑集中在 `src/update.ts`（零 I/O、不持有会话状态、不导入 pi 运行时或类型）：
- 常量：`AVAILABILITY_UPDATE_TYPE = "pi-skills-defer-availability"`；`AVAILABILITY_SYSTEM_UPGRADE_APIS: ReadonlySet<string> = {"openai-completions", "openai-responses"}`。
- `collectSentSkills(projectedEntries)`：入参 `readonly ProjectedEntryLike[]`（最小结构 `{ messages: readonly unknown[]; sourceEntry: { type; ... } }`，不依赖 pi 运行期类），返回 `{ full: Set<string>; nameOnly: Set<string> }`；规则见下文。
- `selectTieredAvailabilityUpdate(candidates, sentFull, sentNameOnly, fullLimit)`：按来源层分配 full/name-only，返回 `{ full: SearchHit[]; nameOnly: SearchHit[] }`；规则见下文。
- `upgradeAvailabilityMessages(messages, eligible)`：返回 `(T | AvailabilitySystemMessage)[] | undefined`；`AvailabilityMessageLike` 为 `{ role; customType?; content?; timestamp }`，`AvailabilitySystemMessage` 为 `{ role: "system"; content: string; timestamp: number }`。
- `supportsSystemUpgrade(model)`：结构检查，缺失字段返回 `false`。

渲染在 `src/render.ts`：`renderSkillEntry(entry, includeDescription)` 生成共享 `<skill>` 条目；`renderAvailabilityUpdate(full, nameOnly, reader)` 生成推送消息；内部 `skillsSearchHint(reader)` 返回 `Use the skills_search tool to see what a skill does, then ${LOAD_HINT[reader]}.`，由 `buildNotice()` 与推送共用；`LOAD_HINT` 保持模块私有。`renderDeferredSection` 与 `takeover.ts` 均改用 `renderSkillEntry`（`takeover.ts` 保留的私有 `renderNameOnlyEntry` 只是委托它的薄包装，不再复制模板，`escapeXml` import 已移除），输出与既有实现逐字节一致。

**触发与跳过**：只在 `before_agent_start` 且 `event.messageType === "user"` 时评估一次。`messageType === "custom"`（包括扩展 `sendMessage` 消息）不触发；`config.enabled` 为假、passthrough、`options.forceSystemPrompt !== undefined`、无读取工具（`reader === undefined`）、查询去空白后为空都跳过。`parseSkillBlock(event.prompt)` 解析出块且块名存在于当前技能目录时**整轮跳过**（不剥离块后残余文本，也不把技能正文当查询）；陈旧或畸形块名不跳过。takeover 与 separate 模式都推送，使用同一个 `reader`。

**查询与检索**：查询 = `event.prompt` 截断到 `config.queryMaxChars`；`ensureSearchIndex()` 复用 epoch 缓存；按 §4.4.1 的并行触发流水线执行 `cleanAndSplitPrompt` →（`semanticEnabled` 时）`semanticRuntime.evaluate` → `buildTriggerCandidates`（内部调用 `collectLexicalCandidates`、`selectSemanticCandidates` 与 `rankTriggerCandidates`）。词法部分沿用 L1 触发词 1.0 / 技能名 0.9 无条件入选、L2 受 `triggerThreshold` 约束与分数降序/名称升序；语义部分只补充词法未命中的技能。取得全部候选（不受 `maxSearchResults` 截断）。

**去重重建**：每轮从 `ctx.sessionManager.buildSessionProjection().entries` 调用 `collectSentSkills` 重建 `{ full, nameOnly }`：
- 跳过 `messages.length === 0` 的投影条目（`context_edit` 删除目标或 state-only 条目）。
- 自有 `customType === "pi-skills-defer-availability"` 的 `custom_message`：`details.full` 与 `details.nameOnly` 各自必须是字符串数组；字段缺失/非数组/含非字符串只忽略该字段。
- `sourceEntry.type === "message"`、`message.role === "toolResult"`、`toolName === "skills_search"`、`isError !== true`：仅当 `message.details` 为对象且 `details.hits` 为数组时遍历 `hits`，每个元素仅当为对象且 `name` 为字符串时加入 `full`；`isError` 缺失视为成功（会话文件解析不做校验）；`details`/`hits`/元素畸形或字段类型不符一律忽略且不抛错，空 `hits` 无影响。不并入 default 技能名（搜索索引只含 deferred 技能，`hits` 不可能包含 default）。
- `context_edit` 的 `replacement === null` 由投影变为空 `messages` 自动跳过；非空 replacement 保留原 `sourceEntry.details`，仍按原元数据计为已发送（**仅依据 `details`，不重新解析替换后文本**；保守取舍）。多个编辑同一目标时由 pi 的最新编辑语义处理（不手写 `targetId` 集合）。
- 压缩保留区内的条目继续计数；被压缩掉的条目不再计数。`/reload`、resume、fork 仅由当前会话投影决定，不依赖内存或持久化去重状态；`collectSentSkills` 不读取或修改任何内存 dedupe 状态，也不写盘。

**名额与 name-only**：`selectTieredAvailabilityUpdate(candidates, sentFull, sentNameOnly, fullLimit)` 直接接收带 `source` 的候选（无兼容包装）。分层规则：先排除 `sentFull`；词法命中（L1/L2）按流水线顺序填满前 `fullLimit` 个完整条目；仅当词法未填满且 `fullLimit > 0` 时，最多前 1 条语义候选补位 `full`；其余词法与语义候选仅不在 `sentNameOnly` 中的进入 `nameOnly`，不设总数上限；输出剥离 `source` 转回 `SearchHit`。已列 name-only 的技能在后续轮次进入完整名额时升级为完整描述；升级后不再出现。`full` 与 `nameOnly` 都为空时不生成消息。

**消息与渲染**：`before_agent_start` 返回 `{ message: { customType: "pi-skills-defer-availability", content, display: false, details: { full: [names], nameOnly: [names] } } }`。`content` 由 `renderAvailabilityUpdate(full, nameOnly, reader)` 生成：`<system-availability-update>` 内首行裸文本 notice（两变体见 §4.2），完整条目在前、name-only 在后（各组保持 `hits` 顺序），条目复用共享 `renderSkillEntry`（与 pi `<available_skills>` 缩进/标签一致，所有 name/description/location 经 `escapeXml` 转义，不截断 description）；name-only 条目省略 `<description>`。`updateFullSkillCount: 0` 时全为 name-only，仍用含 name-only 的 notice 变体；调用方仅在 `full.length + nameOnly.length > 0` 时调用渲染器，无 reader 不生成消息。`renderDeferredSection` 与 `takeover.ts` 也改用 `renderSkillEntry`，输出逐字节不变；`LOAD_HINT` 保持私有。

**请求期 system 角色映射**：`context_with_system` 仅在 `config.enabled` 时注册。`supportsSystemUpgrade(ctx.model)` 要求 `model !== undefined && model !== null && typeof model === "object"`、`compat?.supportsMidConvoSystemMessages === true`、`api` 为字符串且属于初始白名单 `AVAILABILITY_SYSTEM_UPGRADE_APIS = {"openai-completions", "openai-responses"}`（缺失字段返回 `false`）。eligible 时 `upgradeAvailabilityMessages(event.messages, true)` 仅把 `role === "custom"`、`customType === "pi-skills-defer-availability"`、`content` 为字符串的消息按原索引替换为 `{ role: "system", content, timestamp }`；其它 `customType` 及 system/user/assistant/toolResult 原样传递，首条 system 永不改动；无匹配或不合条件返回 `undefined`，匹配时返回新数组（重复调用幂等）。映射发生在 `convertToLlm()` 与 provider 适配前，不触碰 section 与 epoch；handler 不读写 store、不改 sections、不依赖 passthrough/epoch，模型切换时按新模型重新判断（§6.15）。**passthrough 下仍映射历史自有消息**（§4.1 例外）。`anthropic-messages` 实验见 §10 第十轮；生产白名单保持不变直到后续变更。

**fail-soft**：只把新增推送评估与消息构造包在 `try/catch` 中；异常时本轮不推送，不影响已完成的 `applyCatalog` 与 options 写回。诊断保留 `warnOnce(message)` 不变，新增 `warnOnceByKey(key, message)` 复用同一 `warned` 集合、统一加 `[pi-skills-defer] ` 前缀；固定键 `"availability-update-failed"`，`session_start` 只删除该键。

**边界与决策记录**：
- `skills_search` 返回的描述超过 1024 字符时仍按完整描述计入 `sentFull`（截断只影响工具文本，不影响去重计数）；description 不截断（pi 加载时对超过 1024 字符只打 warning，1024 不是运行时硬上界，§6.16）。
- name-only 不设总数上限，按名称去重；进入完整名额后升级为完整描述；已发送集合每轮从会话投影重建。
- 显式重复调用 `skills_search` 可再次返回完整描述（工具契约不变），其结果计入后续自动推送去重。
- 无匹配、全部已发送/已列出、空白查询或无 reader 时不返回 message、不写会话条目。
- 冷启动：`ensureSearchIndex()` 按 epoch 缓存，每个 epoch 首次推送评估同步读取全部 deferred 技能的 `SKILL.md` 解析 triggers（单文件读取/解析异常降级 `triggers = []`；实现位于 `ensureSearchIndex()` 中对 `extractTriggers` 的读取与 `try/catch`；整体推送另包 `try/catch`）；measurement 见 §8.1 与 §10 第十轮。

---

## 5. 事件接线表

| 事件 | 用途 |
|---|---|
| `session_start` | 先刷盘待提交增量，再读 `data.json`（`config.json` 已在扩展工厂初始化时读取，`/reload` 重建实例时重读）；重置 epoch 状态、索引缓存与每会话未就绪提示标记（不解除实例级 `sessionPassthrough` 与 `effectivePolicy`）；清理原型缓存并只删除 `warned` 中的固定键 `availability-update-failed`；若 `config.enabled && config.semanticEnabled`，以 `ctx?.cwd ?? process.cwd()` 后台 fire-and-forget 预加载语义模型；`reason === "reload"` 时同样重置 |
| `before_agent_start` | 未就绪时锁存 `sessionPassthrough`、每会话最多提示一次并原样返回（不改 skills/sections、不 markSeen、不推送）；已 passthrough 时直接返回；否则判定 epoch 边界 → 必要时重算档位；过滤 `opts.skills`；写 `opts.sections.pi_skills_deferred`（或 takeover 块）；识别 `/skill:` 展开的技能块（命中则整轮跳过推送）；在 `applyCatalog` 与 options 写回之后，对 `messageType === "user"` 以整段 `try/catch` 经并行触发流水线评估 availability update，有结果返回 `{ message: { customType: "pi-skills-defer-availability", content, display: false, details: { full, nameOnly } } }`；失败调用 `warnOnceByKey("availability-update-failed", ...)` 且本轮不推送 |
| `context_with_system` | 仅 `config.enabled` 时注册；读取 `ctx.model` → `supportsSystemUpgrade` → `upgradeAvailabilityMessages(event.messages, eligible)`；匹配时返回 `{ messages }` 把自有 `custom` 更新消息原地映射为 `role: "system"`，否则 `undefined`；不读写 store、不改 section/epoch；**passthrough 下仍执行**（§4.1 例外） |
| `session_compact` | 标记 epoch 边界（E2）并清理 `searchIndex` 与语义原型缓存，下一轮重算档位并重建索引/原型；去重集合每轮从 `buildSessionProjection()` 重建，自动反映压缩 |
| `tool_result` | `enabled:false` 或 `sessionPassthrough` 时直接返回；否则识别技能文件读取 → useCount++（`tool_result` 携带 `input` 与 `ctx.cwd`，且只对真正执行且未失败的调用触发） |
| `agent_settled` | 持久化 usage / pins（原子写） |
| `session_shutdown` | 兜底刷盘；清理内存索引 |

---

## 6. 边界与风险

1. **pi 渲染格式漂移**（仅影响 `takeover`）：校验 `<available_skills>` 标签唯一 + 三行引导语精确头部匹配；失配或异常一律 fail-open 到 `separate` + 一次性 warning。`separate`（默认）不受影响。
2. **`forceSystemPrompt` 冲突**：其它扩展整段替换系统提示词时 section 全部失效。检测到 `systemPromptOptions.forceSystemPrompt !== undefined` → 打一次性 warning 并跳过本轮所有渲染。
3. **多扩展同改 section**：文档顺序即 handler 顺序，后写覆盖先写。本插件只在 `sections.pi_skills_deferred` 这个命名空间键上写，不碰 `sections.skills`（separate 模式），降低踩踏面。
   > **前提（已核对 pi 1.9.1 源码）**：`before_agent_start` 拿到的是 `normalizeBuildSystemPromptOptions(this._baseSystemPromptOptions)` 的**新拷贝**，而 `_baseSystemPromptOptions` 由 `_rebuildSystemPrompt()` 重建时**不带 `sections` 字段** → `normalizeBuildSystemPromptOptions` 给出 `sections: {}`。因此 `before_agent_start` 时 `sections.skills` 只可能来自**同一批次里更早的 handler**。takeover 模式据此只写“空位”，且**永不删除**已有的 `sections.skills`（不是自己的就不碰）；`pi_skills_deferred` 则是本插件命名空间下的自有键，可写可删。
4. **`sections.skills` 被他人预置**：separate 模式不碰它；takeover 模式检测到已存在则 fail-open。
5. **压缩（compaction）**：pi 的 section diff 与压缩无关——压缩后下一轮重新 diff，字节相同则不产生补丁。`session_compact` 触发 epoch 重算，可能产生一次补丁（此时缓存本已失效，代价为零）。
6. **技能文件在会话中途变化**：需 `/reload` → 扩展实例重建 → 新 epoch → 新分类。
7. **`disable-model-invocation`**：全程排除，不出现在任一目录中，也不参与档位分配（但仍统计使用）。
8. **name 碰撞**：pi 加载时已去重（先到先得 + 诊断），插件直接用权威列表。
9. **无读取工具**：`read`/`bash` 都不在激活工具里时，pi 不渲染技能块，本插件也不写 deferred 块。
10. **BM25 误召回**：false positive 只浪费一次自动推送的上下文（完整描述至多一次；name-only 按名去重）；false negative 才是真问题 → 缓解手段：名称始终可见（模型可凭直觉点名）、`/skills show <name>` 逃生口、阈值偏保守 + L1 触发词兜底。
11. **Provider 中段 system 兼容与 API 白名单**：`convertToLlm()` 把 `custom` 转成 `user` 文本，已在 pi 1.9.0/1.9.1/1.10.0 核验；相邻同角色 `user` 的适配器行为未在全部 provider 上验证。`context_with_system` 映射只对 `supportsMidConvoSystemMessages === true` 且 API 在白名单（初始 `openai-completions`、`openai-responses`）的模型开启；未验证协议保持 `custom → user`。本地 stub 覆盖双协议角色（system/developer/user）、跨轮稳定与工具循环；`anthropic-messages` 本地 stub 实验建议 `add-whitelist`，但生产白名单本次不加入（§10 第十轮）。Provider Matrix 中其他适配器的相邻同角色 `user` 消息行为仍未全部验证（Open Question 2）；若某适配器合并或重排相邻消息，记录实际影响并评估将该 API 移出白名单。
12. **`context_edit` 替换语义**：非空 replacement 按原 `sourceEntry` 元数据计为已发送；若替换缩短或改写描述，模型可能不再看到完整描述，但本段未压缩上下文中不会再次自动推送；压缩或删除投影条目后可重新推送。这是避免重复推送的保守取舍。
13. **每轮投影扫描与冷启动索引扫描**：每次 user 轮次调用 `buildSessionProjection()`（开销与当前会话条目数线性）；每个 epoch 首次推送评估同步读取全部 deferred 技能的 `SKILL.md` 解析 triggers（单文件失败降级 `triggers = []`，不阻断会话）。measurement 记录于 §10 第十轮，不设机器相关硬阈值。
14. **推送失败隔离**：推送评估异常被 `try/catch` 捕获，本轮不推送且不影响已完成的 `applyCatalog`；诊断通过 `warnOnceByKey("availability-update-failed", ...)` 每会话最多一次，`session_start` 只清除该键。
15. **passthrough 与请求期映射**：passthrough 跳过新推送与 section/skills 修改，但 `context_with_system` 仍映射历史自有 `custom_message`；同模型下历史 role/字节稳定。会话中途切换模型时按新模型重新判断，历史 role 可能变化，这是模型切换边界的已知行为。
16. **上下文增长与最坏情况**：单条 name-only 消息最多列出全部达到阈值且未列过的 deferred 技能（不设总数上限）；完整描述按名至多一次，累计上限为全部 deferred 技能各一条；规范合规技能 description ≤ 1024 字符时 331 条约 33.9 万字符（仅估算；pi 与渲染均不截断 description）。压缩后保留区外条目不再计数并可重新推送。缓解：`updateFullSkillCount` 默认 3、阈值过滤、L1 与 name-only 按名去重；无 token 预算/上限为本设计已记录的接受风险。
17. **Prompt injection / 信任边界**：推送内容来自本地 `SKILL.md` 的 name、description、location，经 `custom → user` 或映射后的 `system` 进入上下文；`escapeXml` 只转义 XML 元字符，不中和描述中的指令式文本。缓解：只注入元数据与固定 notice，不执行或解析技能内容；技能目录本身是模型可读的本地信任来源；渲染与行为测试验证元字符被转义，指令式文本作为普通不可信内容原样保留（不承诺中和）。
18. **隐藏消息透明度**：更新消息 `display: false`，不出现在 TUI 对话显示中；内容仅含当前技能目录已有元数据与固定提示，需要时可在会话记录的 `custom_message` 条目中查看。
19. **deferred→default 档位切换**：已将完整描述推送过的技能若因 `/skills` pin 或 `/reload` 转为 default，会在新的系统提示词 `<available_skills>` 中再次出现完整描述（历史更新消息无法撤回）。这是显式档位变更的预期结果；自动推送的完整描述去重不变量仅约束推送通道。
20. **可发现性假设与回退**：模型只看到 name/location 时是否总会主动调用 `skills_search` 是待验证假设；opt-in `run-real.mjs` observation probe 记录更新字符数、是否调用 `skills_search`、是否直接读取命中技能（§9 待办 8）。若效果不佳或推送开销不可接受，可用 `enabled: false` 关闭整个插件，或用 `semanticEnabled: false` 仅关闭语义通道（保留词法流水线）；`updateFullSkillCount: 0` 仍发送 name-only。
21. **兼容性前提**：`context_with_system`、`buildSessionProjection()`、`ProjectedSessionEntry`、`context_edit`、`convertToLlm()`、`parseSkillBlock()`、`supportsMidConvoSystemMessages` 已对照 pi 1.9.0/1.9.1/1.10.0 核验；五个 peer 依赖均声明为 `"*"`（不以版本区间硬限制安装，兼容性由测试矩阵与行为测试保障）。若未来引入新的宿主 API，实现前再复核对应版本。
22. **语义模型不可用/损坏**：模型包未安装且未配 `modelDir` 时静默降级为纯词法；显式 `modelDir` 损坏或哈希不符时直接告警一次并降级纯词法，不回退包模型；包存在但不可用时告警一次，均经 stderr 输出。manifest/schema/文件大小/SHA-256 全部在运行时校验；损坏资产不会导致会话失败。`semanticEnabled: false` 不访问模型也不告警。
23. **语义通道开销与阻塞**：模型在 `session_start` 后台加载（`enabled && semanticEnabled` 时），单次 `evaluate` 最多等待 1 秒；资产 SHA-256 分块异步计算让事件循环可调度；加载超时保留 `loading`，连续 3 次超时/编码异常熔断为 `failed`，但晚到的成功加载仍可恢复为 `ready`，失败不清除已加载权重/原型缓存。332 技能、324 deferred 的当前容器实测（此前基线 331/323）见 §8.1（RSS 增量门禁 ≤100 MB、encode 门禁、loadMs 门禁 ≤3000 ms、机器相关；第十四轮结果）。
24. **L2 运行范围偏差**：设计要求“L2 按子句运行”，实测会导致 #10 泛化子句误触发（0.84），故实现保持 L2 在清洗后 joined query 上运行；L1 与语义逐子句。该偏差有 `test/pipeline.test.ts` 负例与 `trigger-eval.json` #10/#12/#20 门禁锁定；后续若修改需同时重新校准 CI 样本与回放门禁。

---

## 7. 里程碑与测试策略

**测试先行**：每个纯逻辑模块先写 vitest 用例（红），再实现（绿）。测试运行器 vitest，包管理器 **bun**（`bun install` / `bun run test`）。

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M1** | `types` / `config` / `store` / `catalog` / `render` / `tracker` / `search` 全部纯模块 + 单元测试；`index.ts` 接线（只做 separate 模式的档位切换 + `skills_search` 工具 + `/skills` 命令） | 单元测试全绿；契约测试（§8）1–4 通过 |
| **M2** | 真实 pi 内端到端验证：section 补丁行为、工具可用性、命令行为、缓存前缀不变 | §8 契约测试 5–9 通过；`/reload` 热生效 |
| **M3** | `takeover` 兼容模式、README、CHANGELOG、pi 版本适配声明、npm 发布 | §8 契约测试 10 通过 |
| **M4** | 并行触发流水线、可选模型包、语义评测与 40 项行为场景（第十一轮） | §8 测试 24–27、`test/behavior/run-semantic-eval.mjs` 门禁全过；行为测试 40/40 |

---

## 8. 契约测试清单

> 原则：**对照式**测试才算证据。禁止"自己调用的 helper 与自己比较"这种同义反复（v1 的快照测试若与 `formatSkillsForPrompt` 自比则无效——必须与**未修改的 pi 真实提示词**比对）。
>
> 注：v1 清单里的第 6–8 项曾针对原"自动 availability-update 通知"机制（C3）；C3 已回退，自动推送以 §4.8 的新去重/名额契约与下方 17–23 项契约测试重新落地，工具链路契约继续保留。

| # | 测试 | 通过标准 | 状态 | 归属 |
|---|---|---|---|---|
| 1 | **no-defer no-op** | 无 deferred 技能时，`systemPromptOptions` 的 `skills` 与 `sections` 逐字节不变 | ✅ | `apply.test.ts` |
| 2 | **separate 渲染** | default 条目的原生块与 pi 单独渲染同一子集逐字节一致；deferred 条目**不含** description | ✅ | `contract.test.ts` |
| 3 | **工具模式矩阵** | `read` / `bash` / hidden→`indirect` / 无读取工具，四种下 section 的有无与引导语形态均与 pi 原生一致 | ✅ | `contract.test.ts` / `run-behavior.mjs`（read、bash、无读取工具；hidden→indirect 仅单测层） |
| 4 | **已有 `sections.skills`** | 其它扩展已占用 `sections.skills` 时，takeover 不覆盖它，降级到 separate 并 warning | ✅ | `apply.test.ts` / `run-behavior.mjs`（外部 helper 扩展） |
| 5 | **字节稳定** | 同一输入两次运行产出的 section 逐字节相同 → pi 的 diff 无补丁 | ✅ | `contract.test.ts` / `e2e.test.ts` / `run-behavior.mjs`（独立 CLI 调用原始请求体逐字节相等） |
| 6 | **包契约** | jiti 能加载发布的 TypeScript，manifest 指向真实入口 | ✅ | `e2e.test.ts` / `run-behavior.mjs`（容器 settings 包加载） |
| 7 | **工具可用性** | `skills_search` 能命中 deferred 技能并返回 name/description/location；无命中时给出明确说明 | ✅ | `e2e.test.ts` / `run-behavior.mjs`（真实 CLI 工具轮次） |
| 8 | **使用统计** | 读取技能文件后 `data.json` 记录 useCount | ✅ | `e2e.test.ts` / `run-behavior.mjs`（成功、失败、baseDir、`/skill:`） |
| 9 | **epoch 边界** | pin 变更、压缩、会话切换各自产生预期的单次变更；模型切换不改变 skills section | ✅（pin/auto、压缩、会话切换、结构变化、模型切换已用真实 CLI 行为测试；同进程 E4、`skillSetFingerprint`、compact→命令与禁用技能下只读命令不晋升由 e2e/单元测试覆盖） | `run-behavior.mjs` / `e2e.test.ts` / `catalog.test.ts` |
| 10 | **实际请求捕获** | 抓真实 provider payload：系统前缀不变，工具结果只出现在尾部 | ✅（本地 stub provider 原始 HTTP 捕获；每次调用独立捕获文件，未使用 `before_provider_request`） | `run-behavior.mjs` |
| 11 | **takeover 失配** | 锚点缺失/重复、三行引导语头部漂移、渲染器异常时 fail-open 到 `separate` 并 warning；不丢技能 | ✅（`mergeTakeoverSection` 精确头部/锚点/漂移/异常样本单测；apply 回退 separate + warning 单测） | `render.test.ts` / `apply.test.ts`（见 §10 第六轮 #29 / 第七轮 #38） |
| 12 | **就绪与 passthrough** | 缺默认策略或存在未 pin 可见技能时事件路径不改 skills/sections、不写 delta、不 markSeen、不发起新推送；每会话最多提示一次且 `session_start` 重置提示但不解除锁存；`skills_search` 注册条件与空命中；`enabled:false` 静默；**显式例外**：passthrough 下 `context_with_system` 仍对历史自有 `custom_message` 执行请求期 system 角色映射以维持前缀缓存 | ✅ | `catalog.test.ts` / `e2e.test.ts` / `run-behavior.mjs` |
| 13 | **首次使用引导** | S1–S4 分支、对话框标题/选项、取消不写、配置写失败不写 pins、pins 失败保留已写配置、溢出谓词（含等号/零预算）、成功后 `/reload` 文案与实例保持 passthrough | ✅ | `guide.test.ts` / `command.test.ts` / `e2e.test.ts` / `run-behavior.mjs` |
| 14 | **交互列表与搜索** | TUI filter 快捷键复用 `/tree` ID、循环、搜索（name+description、`fuzzyFilter`、空查询恢复发现顺序）、Esc 两级语义、12 行窗口、操作后回环保持 filter/query；RPC 菜单等价操作与取消语义 | ✅（纯函数/组件/脚本化 UI 单测；RPC 菜单真实 CLI 行为测试；TUI 真实按键交互列于 `test/README.md` 手工验收清单） | `skills-ui.test.ts` / `run-behavior.mjs` |
| 15 | **配置写回与原子写** | 缺失文件创建、父目录递归、保留未知字段/缺省 version、损坏/非对象/异版本拒绝且不覆盖、精确错误文案、临时文件清理；`writeStore` 共用 `writeFileAtomic` | ✅ | `config.test.ts` / `store.test.ts` |
| 16 | **三类 pin 与预算** | `auto` 参与自动档、显式 default 不受预算影响并占名额、`pinnedDefault >= defaultSkillCount`（含等号）时自动名额为 0、`defaultSkillCount=0` 时 auto 全部 deferred、无 tombstone | ✅ | `catalog.test.ts` / `store.test.ts` / `run-behavior.mjs` |
| 17 | **availability 去重收集** | 从 `buildSessionProjection()` 读自有 `custom_message.details.full/nameOnly` 与成功 `skills_search` toolResult 的 `details.hits`；跳过空投影；逐字段防御校验；`context_edit` 删除不计、替换保留计数；不修改输入 | ✅ | `update.test.ts` / `e2e.test.ts` |
| 18 | **名额与 name-only** | 先过滤 `sentFull` 再分配前 `fullLimit` 个完整条目；其余不在 `sentNameOnly` 的进入 name-only；已列可升级；0/负数/非有限无完整名额；顺序稳定 | ✅ | `update.test.ts` / `e2e.test.ts` / `run-behavior.mjs` |
| 19 | **推送渲染** | 裸文本 notice 首行、两变体（含全 name-only/`updateFullSkillCount:0`）、无 `<notice>` 标签与 deferred 内部词、无空行、完整在前 name-only 在后、XML 转义、不截断 description、`renderSkillEntry`/deferred/takeover golden 与 `formatSkillsForPrompt` 对照 | ✅ | `render.test.ts` / `contract.test.ts` / `run-behavior.mjs` |
| 20 | **请求期 system 角色映射** | `compat === true` + 白名单 API 才映射自有 custom；`convertToLlm` 转换对照、`renderSystemMessageUpdate` 裸 content 不包装、`context_with_system` 在 `context` handler 之后运行且保留修改与首条 system、同索引映射、非白名单/compat false 不变、passthrough 仍映射、`enabled:false` 不注册 | ✅ | `update.test.ts` / `contract.test.ts` / `e2e.test.ts` / `run-behavior.mjs` |
| 21 | **推送触发与跨轮生命周期** | 仅 user 触发；`/skill:` 有效块整轮跳过、陈旧块不跳过；custom/passthrough/`forceSystemPrompt`/无 reader/空白跳过；多轮去重、name-only 升级、`skills_search` 结果去重、压缩保留区/压缩移除、`context_edit`、reload/resume/fork 均由投影重建 | ✅ | `e2e.test.ts` / `run-behavior.mjs` |
| 22 | **推送 fail-soft** | 投影异常时 `applyCatalog` 仍完成、不返回消息；同一会话不同异常文本只输出一次 stderr 诊断；`session_start` 后再次失败重新输出一次；不影响既有 `warnOnce` | ✅ | `e2e.test.ts` |
| 23 | **冷启动与长会话开销** | 331 真实 `SKILL.md`（第 9 个 deferred 带 trigger）+ 300 会话条目；首次推送证明索引读取成功；输出 `PI_SKILLS_DEFER_MEASUREMENTS <json>`（skillCount/deferredCount/sessionEntries/coldStartMs/warmMs/longSessionMs），不设硬阈值 | ✅ | `e2e.test.ts` |
| 24 | **清洗/子句与 L1/L2 合并** | 去 `skills_search` 提及、压缩空白、按分隔符拆 ≤8 条/≤128 码点/去重；L1 逐子句；L2 joined query；跨结果 L1 胜 L2；#10/#12/#20 类泛化子句不误触发 | ✅ | `pipeline.test.ts` / `run-semantic-eval.mjs` |
| 25 | **语义候选准入与分层配额** | 每子句 top-1、`sim>=semanticThreshold`、存在 top-2 时统一 margin≥0.05（无高置信豁免）、排除词法池且 top-1 在池中不顺延、零向量/全 `[UNK]` 跳过；排序 l1<l2<semantic；词法先占满 full；仅词法未满时语义最多补位 1 条 full，其余 name-only；保留去重与升级；`buildTriggerCandidates` 共用编排 | ✅ | `pipeline.test.ts` / `update.test.ts` / `semantic.test.ts` / `e2e.test.ts` |
| 26 | **模型加载、解析与降级** | 紧凑 WordPiece 与 `vocab.bin` v1 规范；manifest/safetensors schema、大小、分块异步 SHA-256 校验；显式 `modelDir` 唯一候选（失败告警降级词法，不回退包）；未配置时用包、缺包静默；`semanticEnabled` 开关；idle 懒启动/1s 等待/连续 3 次熔断与 `load-timeout` 晚到恢复；失败不清权重/原型缓存 | ✅ | `semantic.test.ts` / `e2e.test.ts` / `run-behavior.mjs` |
| 27 | **模型包与门禁指标** | `model-package` 仅 manifest 导出与资产、无 `index.js`/`main`、精确依赖 `0.1.0-alpha`、manifest 固定 revision/rows/dim/bytes/hash、零依赖、资产不提交；容器当前 332 技能（此前基线 331）回放 6/6、CI 51/51（含语义敏感正例与近阈值难负例）、`deferredTargetsOk`、`loadMs` ≤3000 ms、RSS 增量 ≤100 MB、encode 短子句 p95≤1 ms / p99≤2 ms、#14 p95≤5 ms、#10/#12/#20 零误触发、#14 三目标召回、#22 与 L2 一致 | ✅ | `model-package.test.ts` / `run-semantic-eval.mjs` |
| 28 | **设置 schema 与严格语法** | `SETTING_DEFINITIONS` 含全部 14 个可设置键与固定顺序，元数据/default/描述齐全；`parseSettingInput` 接受/拒绝布尔、枚举、整数（严格十进制、前导零、越界、非安全整数）、阈值（`0`/`1`/`0.x`/`1.x` 与 `[0,1]`）与 `modelDir`（trim/空串/`"null"`），错误文案固定；`validateSettingValue` 回环一致 | ✅ | `settings.test.ts` |
| 29 | **跨字段规划与显示** | `planConfigUpdate` 单字段更新、`maxSearchResults > hardLimit` 拒绝、调低 `maxSearchResultsHardLimit` 联动钳制 `maxSearchResults`、不低于时不钳制、更新本身是不动点；`formatSettingValue/Query/All/Description` 与 `pendingKeys` 的 `(unset)`/`(default)`/pending 文案 | ✅ | `settings.test.ts` / `config.test.ts` |
| 30 | **配置读写与判别联合** | `readConfigFile`：missing 用默认值、ok 附未知键/归一化 warnings、`error` 不携带 config、`repair:true` 仅 JSON/非对象/版本错误而权限/IO 错误为 `false`；`writeConfigFields`：创建文件、保留未知键/缺省 version、基于最新盘上 `resolveConfig` 重规划与钳制、白名单与值拒绝为 `Internal error`、损坏/非对象/版本拒绝且不覆盖、原子写 | ✅ | `config.test.ts` / `e2e.test.ts` |
| 31 | **设置页 TUI/RPC** | TUI `SettingsList` 平铺 14 项（顺序、`enableSearch`、`maxVisible` 10、pending 只进 `description`）、布尔与 `(unset)` 循环、子菜单 `Input` 预填/focused/合法提交/耦合与语法错误保持打开/Esc 取消、失败 `updateValue` 回滚 + `invalidate` + `requestRender` + repair 指引、同页读取最新 `currentSaved` 快照、corrupt fail-fast；RPC 字段列表/pending/数值 title-placeholder/空串取消/连续字段/modelDir 两步选择/写失败继续/corrupt fail-fast/warnings 一次 | ✅ | `settings-ui.test.ts` |
| 32 | **`/skills setting` 四形态与 `/skills reset`** | setting 无参 TUI/RPC/非 UI 三路、旧语法 `setting <pin>`、键查询、非法键名、任意字段与 modelDir 空格/`"null"`、hardLimit clamp 文案、写失败与 repair 区分、corrupt fail-fast、warnings 一次；`enabled:false` 仅放行 `setting`；reset usage 校验顺序、空 visible、显式免确认、UI select+confirm Yes/No、取消、写失败、溢出 warning、passthrough ready 与 policy null 文案、只写 visible 保留 hidden/usage；命令描述、补全列表含 reset | ✅ | `command.test.ts` / `e2e.test.ts` / `run-behavior.mjs`（新增 6 场景已写入脚本；2026-12-23 重建镜像离线运行 46/46 通过、3/3 strict probes、`ok: true`，详见 §8.1） |

### 8.1 行为测试（已实现，`test/behavior/`）

行为测试要验证的是**真实 pi 发给模型的请求体**，而不是本插件自己的返回值；因此它必须与契约测试并存。当前实现位于 `test/behavior/`：

- `Containerfile`：基于 `oven/bun:1.4.5`（构建期断言 Bun 版本为 1.4.5，并运行缺包 `--no-install` smoke check），按更新频率分层：先安装 git 并用 `bunx skills add affaan-m/ECC --global --agent pi ...` 把 ECC 技能安装到 `/root/.agents/skills`（当前重建镜像 332 个，此前基线 331 个），再固定安装 `@earendil-works/pi-coding-agent@1.10.0`（见 §10 第七轮 #40）；pi 的 bin 入口 shebang 指向 `env node`，镜像没有 node，因此用 `bun --no-install` wrapper 运行同一 CLI bundle，并设置 `ENV NODE_PATH=/root/.bun/install/global/node_modules` 以便无 `node_modules` 的容器脚本离线解析全局依赖，容器内脚本调用统一带 `--no-install`；随后用 `model-package/scripts/prepare-assets.mjs --assets-only` 生成模型资产到 `/opt/pi-skills-defer-model`（固定 revision，校验 bytes/SHA-256）；本包（含 `test/behavior/`、`test/release/` 与 `test/fixtures/trigger-eval.json`）复制到 `/opt/pi-skills-defer` 并通过 `pi install` 配置到默认 agent 目录，同时写入 OpenRouter Responses provider（`openrouter/free`，上下文 200000，密钥运行时由 `OPENROUTER_API_KEY` 注入）供交互式手动测试。行为测试仍使用隔离 `HOME`/agent 目录，不会读取镜像内置的全局技能；语义场景使用镜像内置模型目录，行为测试离线（`PI_OFFLINE=1`）。因 wrapper 使用 `--no-install`，手工 TUI / `run-real.mjs` 如需测语义模型须显式配置 `modelDir: "/opt/pi-skills-defer-model"`。
- `stub-provider.mjs` / `run-behavior.mjs`：本地 OpenAI-compatible stub 同时支持 `/r/<runId>/v1/chat/completions`（`openai-completions`）与 `/r/<runId>/v1/responses`（`openai-responses`）。Responses SSE 使用 `event: <type>\ndata: <json>\n\n`，pi-ai 按 JSON `type` 分派；stub 发出 `response.created`、`output_item.added/done`、文本/函数调用 delta 与带 `status`/`usage` 的 `response.completed`。`models.json` 为两协议配置 compat 开/关模型，并为 Responses 配置 `reasoning: true` 模型（期望 `developer` 角色）。每次 CLI 调用使用独立 `/r/<runId>/v1` 路径与独立捕获文件；请求解析 helper 对双协议归一化（`requestSystem` 支持 `instructions`/system/developer input，`normalizeRequestMessages` 映射 function_call/function_call_output，`toolByName` 匹配两种工具结构）。每个用例重建同一绝对路径的隔离 `HOME`、`XDG_*`、`TMPDIR`、agent 目录与技能 fixture，父进程 `PI_*` 不继承。
- 核心场景（脚本现含 46 项）覆盖：原 40 项（上述行为场景清单，含两个语义场景：真实模型 `modelDir` 下 `天文学` 提示词经语义补充推送 `omega` 描述并跨轮去重（completions/responses 双协议 RPC）；无效 `modelDir` 在 JSON 模式下词法仍推送 `gamma`、stderr 告警一次、stdout 保持合法 JSONL）加上本次新增 6 项：`command: setting CLI forms validate, write and keep stdout clean`、`command: disabled state blocks list/reset but allows setting`、`command: setting fail-fast on corrupt config`、`command: setting RPC menu covers fields, cancels and two-step modelDir`、`command: reset visible skills from CLI and RPC`、`host: pi 1.10.0 exports the settings UI primitives`。2026-12-23 重建镜像后离线运行 `report.json`（gitignored，`checkedAt: 2026-12-23T11:47:38.529Z`，pi 1.10.0，`--network=none`）已执行 46 项：46/46 通过、3/3 strict probes 通过、`ok: true`、退出码 0；此前 2026-12-23 本地运行 `checkedAt: 2026-12-23T08:22:07.700Z` 的 41 通过、5 失败记录保留（`command: setting CLI forms validate, write and keep stdout clean` 的 stderr 断言冲突由按场景 `semanticEnabled: false` 隔离修复，4 项 `availability:` 超时由容器 `--no-install` 修复；详见 §10 第十四轮与 `test/behavior/README.md`）。`report.json` 记录每请求 `requestBytes` 与 `maxRequestBytes`。custom 消息负例、`/reload`/resume/fork 与 `context_edit` 由 `test/e2e.test.ts` 覆盖，不进入行为测试。
- 语义评测脚本：`test/behavior/run-semantic-eval.mjs` 在容器内用当前镜像的 332 技能（此前基线 331，重建时上游 ECC 新增 1 个）与 `test/fixtures/trigger-eval.json`（6 条回放 + 51 条 CI 样本）运行（`--network=none` 下 `bun --no-install`），复用 `extractTriggers` 与 `buildTriggerCandidates` 生产编排；汇总 fixture 引用的技能并检查它们均在 `deferredNames`（`deferredTargets` 门禁），再输出 `PI_SKILLS_DEFER_SEMANTIC_EVAL <json>` 与 `REPORT_PATH`（`ok`、`state`/`stateReady`、模型元数据、`deferredTargets`、`loadMs`/`loadMsBudgetMs`、`indexMs`、RSS 基线/增量、短子句与 #14 encode p50/p95/p99、replay 明细、CI 通过数、`gates`、`warnings`）。
- 独立 Anthropic 实验：`bun --no-install test/behavior/run-anthropic-payload.mjs` 直接调用 `@earendil-works/pi-ai/compat` 的 `complete()` 打本地 Anthropic-compatible stub（不读取凭据、不联网，不修改生产白名单），检查两轮更新块索引/归一化字节一致与 tool_use→toolResult 循环，写 `REPORT_PATH` JSON 并以 0/1/2 退出；live opt-in 仅在 `ANTHROPIC_SECRET_PATH` 时通过 `real-proxy.mjs` 的 `authMode: "x-api-key"` 注入凭据。
- Provider Matrix：`openai-completions` 与 `openai-responses` 由本地 stub 行为测试覆盖（system/developer 角色、跨轮稳定、工具循环），`openai-responses` 另有 opt-in `run-real.mjs` OpenRouter Responses 冒烟；`anthropic-messages` 由独立 `run-anthropic-payload.mjs` 本地 stub 实验与可选 live opt-in 覆盖；其他适配器不在本设计白名单内，若出现相邻 `user` 消息合并/重排或结构失败，记录实际行为并评估将该 API 移出白名单（结果记录 §10）。
- `run-real.mjs`：ready 基线与 Goal 8 observation probe（记录更新字符数、是否调用 `skills_search`、是否直接读取命中技能及技能名到报告 `observations`）；不改变默认 gating。
- 发布验证：`test/release/` 提供显式运行的发布验证与干预审计流水线（构建镜像 → 核心行为测试 → 语义评测 → 三组 A/B 实验与全量 ECC `/skills setting`/`/skills reset` 管理命令探针 → 生成审计账单；4 个运行阶段均在 `--network=none` + `bun --no-install` 下离线执行，动态读取镜像 ECC 技能数，8 项无副作用证明），不纳入 `bun run test` / `tsc --noEmit` / 默认镜像 `CMD`；详见 `test/release/README.md`。
- 运行方式：`podman build -t pi-skills-defer-behavior:local -f test/behavior/Containerfile .`（构建需网络安装依赖与生成资产），再 `podman run --rm --network=none -e CAPTURE_DIR=/artifacts/captures -e REPORT_PATH=/artifacts/report.json -v "$PWD/test/behavior/artifacts:/artifacts:Z" pi-skills-defer-behavior:local`。
- 当前结果（2026-12-23，pi 1.10.0）：行为测试 `report.json`（本地 gitignored，`checkedAt: 2026-12-23T11:47:38.529Z`，离线 `--network=none`）记录 46/46 场景通过、3/3 strict probes 通过、`ok: true`、退出码 0；3 个 probe（L1 短查询、发现顺序、相对路径 usage）均以 `strict: true` 通过；此前 2026-12-23 本地运行 `checkedAt: 2026-12-23T08:22:07.700Z` 的 41 通过、5 失败记录与 2026-12-20 基线（**40/40 核心场景通过**、`report.json` `ok: true`、退出码 0）作为历史保留。语义评测 `run-semantic-eval.mjs`（2026-12-23 离线复跑，`checkedAt: 2026-12-23T11:47:44.138Z`）`ok: true`：state ready、332 技能/324 deferred（重建镜像新增 1 个上游 ECC 技能；早先 331/323 记录保留为历史）、`deferredTargets` 无缺失、loadMs 130.35（≤3000）、indexMs 61.7、RSS 增量 57.52 MB（≤100）；encode 短子句 p50 0.0057 / p95 0.0119 / p99 0.0269 ms（≤1/≤2），#14 整句 p50 0.0495 / p95 0.0805 / p99 0.1032 ms（≤5）；回放 6/6、CI 51/51，全部门禁 `gates` 为 true。发布验证流水线 `test/release/`（2026-12-23 离线 `--network=none` 复跑）`Verdict: PASS`：332 ECC System 168814 B → 58029 B（`-65.63%`，约 `-27671` est. tok，整包净节省 `-63.29%`）、KV-Cache 75 次跳转 / 0 意外破坏（8 预期边界）、8/8 无副作用证明、Stage F 管理命令探针 3/3、57 样本 A 48/57（FP=0）vs B 57/57（FP=0，NET_GAIN=9、EXTRA_RECALL=0、NEW_FP=0）。Anthropic 本地 stub 实验 `ok: true`、`suggestion: "add-whitelist"`（`update` 索引 1/1、`normalizedEqual: true`、`cacheControlMoved: true` 仅观察、`toolLoopOk: true`）；live opt-in 与 `run-real.mjs` observation 本次 `not run (opt-in)`。

以下设计要求保持有效；实现已按这些要求组织：

- **默认不得依赖真实凭据与外网**：用本地 HTTP server 冒充 provider，确定性返回普通回答、`skills_search` 工具调用与 `read` 工具调用；真实 provider 只作为显式 opt-in 的冒烟测试（已用运行时注入凭据与 OpenRouter Responses API 执行，见 §10 第八轮）。
- **隔离必须完整**：`PI_CODING_AGENT_DIR` 只覆盖 agent 目录，pi 还会发现 `~/.agents/skills`；因此 `HOME` 与 `XDG_*` 都要重定向，并且父进程的 `PI_*` 变量不得继承。
- **不得自比**：每次 CLI 调用用独立的捕获文件，否则“两次运行字节一致”的断言会拿第一次的记录与第一次比较，恒真。
- **以捕获的原始请求为真值**：字节稳定性用例直接比较原始请求体字节；其余用例从捕获的原始请求体解析出 `system` / `tools` / 消息内容后再与未修改 pi 的输出逐内容对照，不能拿本插件 helper 的返回值自比。

---

## 9. 实现状态

**已完成**：包结构、全部纯模块与单元测试、`index.ts` 接线、契约测试、经 pi 真实扩展加载器与事件生命周期的端到端测试、多进程并发测试、锁的确定性测试、干净安装的打包测试；2026-12-17 落地 `/skills` 交互回环、三类 pin、`newSkillDefaultPin`、首次使用引导与未就绪 passthrough、按 pin 过滤与按名称/描述搜索；2026-12-20 落地自动 `<system-availability-update>` 推送、完整描述/name-only 去重、`updateFullSkillCount`、共享 `renderSkillEntry`、`warnOnceByKey` 与请求期 system 角色映射（含 passthrough 例外）；2026-12-20 第十一轮落地并行触发流水线、可选 `pi-skills-defer-model` 模型包、`modelDir`/`semanticThreshold`、语义加载校验/超时熔断、`selectTieredAvailabilityUpdate`、语义评测与 40 项行为场景；第十二轮落地 `semanticEnabled`、精确 `optionalDependencies` 版本 `"0.1.0-alpha"`、显式 `modelDir` 失败不回退、统一 margin、分块异步哈希与 `load-timeout` 晚到恢复、`buildTriggerCandidates` 生产/评测共用、CI 51 条样本、`vocab.bin` 规范与 dead code 清理；2026-12-23 第十三轮按 `skills-setting-and-reset.md` 落地 `/skills setting` 标准设置页（覆盖全部 14 个可设置字段，`config-schema.ts` / `settings.ts` / `settings-ui.ts` 零 I/O 模块与 `SettingsList` TUI / RPC 双实现）、`writeConfigFields` 统一写回与 `readConfigFile` 判别联合、`enabled:false` 放行 `setting`、`/skills reset` 批量重置 visible 技能、对应单测/e2e/打包 allowlist 与行为脚本（新增 6 场景已执行）；2026-12-23 第十四轮修复干净容器行为测试装置（Bun 1.4.5 锁定、构建期版本与缺包 smoke check、容器 `--no-install`/`NODE_PATH`、setting 场景 `semanticEnabled: false` 隔离与覆盖边界说明）。本地测试共 **552 项全部通过**（22 个测试文件，含 `settings.test.ts`、`settings-ui.test.ts`、`pipeline.test.ts`、`semantic.test.ts`、`model-package.test.ts`；`tsc --noEmit` 无错误）。干净容器行为测试（`test/behavior/`）2026-12-20 基线为 **40/40 核心场景通过**、**3/3 probes 通过**（均 `strict: true`，`report.json` `ok: true`，退出码 0）；2026-12-23 重建镜像后以 `--network=none` 离线运行 `report.json`（`checkedAt: 2026-12-23T11:47:38.529Z`）记录 **46/46 核心场景通过**、**3/3 probes 通过**、`ok: true`、退出码 0；早先本地运行 41/46 失败记录保留于 §8.1/§10。语义评测 `run-semantic-eval.mjs` 2026-12-23 离线复跑（`checkedAt: 2026-12-23T11:47:44.138Z`）`ok: true`、332 技能/324 deferred（此前 331/323 记录保留为历史）、`deferredTargets` 无缺失、loadMs 130.35、indexMs 61.7、RSS 增量 57.52 MB、短子句 encode p50 0.0057 ms/p95 0.0119 ms/p99 0.0269 ms、#14 整句 p50 0.0495 ms/p95 0.0805 ms/p99 0.1032 ms、回放 6/6、CI 51/51。Anthropic 本地 stub 实验 `ok: true`、`suggestion: "add-whitelist"`（更新块索引 1/1、归一化一致、`toolLoopOk: true`；`cacheControlMoved: true` 仅观察）。measurement 用例输出 `PI_SKILLS_DEFER_MEASUREMENTS`：331 技能（323 deferred）、300 会话条目、coldStartMs ≈ 37.4 ms、warmMs ≈ 1.5 ms、longSessionMs ≈ 3.8 ms（机器相关，无硬阈值）。真实 provider 冒烟（OpenRouter Responses API）与 Goal 8 observation、Anthropic live opt-in 本次未运行（`not run (opt-in)`）；历史结果见 §10 第八轮。第七轮实现侧修复（原待办 7）已全部落地：L1 顺序与阈值、tracker 路径规范化、锁 `linkSync`/损坏锁恢复、takeover 精确头部与纯函数漂移单测、notice 文案、`classificationFor` 的 `epochDirty` 与禁用技能指纹一致性、Containerfile 固定版本、ordering probe 期望；另修复了 `mergeDeltas` 同毫秒 pin 平局方向、只读 `/skills` 在禁用技能下的会话中晋升、TUI 未知子命令与 `searchIndex` 失效等边界。

模块清单：`types` / `config-schema` / `config` / `settings` / `atomic` / `store` / `lock` / `catalog` / `render` / `takeover` / `apply` / `search` / `pipeline` / `semantic` / `tracker` / `triggers` / `update` / `guide` / `skills-ui` / `settings-ui` / `command` / `index`；独立模型包位于 `model-package/`。新增 `@earendil-works/pi-tui` peer `"*"`（dev 固定 1.9.1）与 `optionalDependencies.pi-skills-defer-model: "0.1.0-alpha"`（精确版本）；`model-package` 仅导出 `./manifest.json` 与资产，不含 `index.js`。实现细节：`src/takeover.ts` 保留私有 `renderNameOnlyEntry` 作为委托共享 `renderSkillEntry` 的薄包装（不再复制 `<skill>` 模板，`escapeXml` import 已移除）；`index.ts` 增加 `storeLoaded` 惰性读 store 以兼容跳过 `session_start` 的宿主/测试路径；`config-schema.ts` 为 `DEFAULT_CONFIG` 与 14 项设置元数据的零 I/O 单一真源（`config.ts` re-export `DEFAULT_CONFIG`），`settings-ui.ts` 承载 TUI `SettingsList`/RPC 菜单与提交/回滚；打包 allowlist 已同步加入三个新文件。

**待办**（仅剩需要外部资源或人工验证的项）：

1. npm 发布：`pi-skills-defer@0.1.0-alpha` 已于 2026-12-20 发布（`pi install npm:pi-skills-defer@alpha`），当前准备发布 `0.1.1-alpha`。
2. `/reload` 热生效的人工验证。
3. takeover 失配的真实 CLI 运行时验证：精确头部校验、纯函数漂移样本与异常回退已单测覆盖；真实 CLI 下触发降级的运行时验证尚未执行。
4. ~~真实 provider 的显式 opt-in 冒烟测试~~ 已完成（2026-12-17）：`test/behavior/run-real.mjs` 默认模型 `openrouter/free`（上下文窗口 200000），经 `test/behavior/run-with-openrouter.sh` 运行时注入 `OPENROUTER_API_KEY`（环境变量或 kdewallet），通过 OpenRouter Responses API（`https://openrouter.ai/api/v1/responses`）执行；结果见 §10 第八轮。
5. 1.9.1 / 1.10.0 双版本矩阵（§10 #40 留作后续）；当前 devDependencies 为 1.9.1、行为容器固定为 1.10.0。
6. 检索命中率指标已定不在插件实现范围（不加运行时或持久化计数器）；测试 `skills_search` 时如需度量，在 test 内做非侵入统计。
7. `anthropic-messages` 是否加入 `AVAILABILITY_SYSTEM_UPGRADE_APIS` 白名单：本地 stub 实验已给出 `suggestion: "add-whitelist"`（§10 第十轮），按设计在后续变更中评估接入并补充对应本地 stub 行为场景；当前生产白名单保持 `openai-completions`、`openai-responses`，live opt-in 与 Provider Matrix 真实适配器验证待有授权凭据/网络时记录。
8. Goal 8 可发现性观察（`run-real.mjs` observation probe）已在脚本中实现，本次未运行（opt-in），待有授权真实凭据时记录更新字符数、是否调用 `skills_search` 与直接读取技能名到 §10。
9. ~~`pi-skills-defer-model` npm 独立发布~~ 已完成（2026-12-20，`pi-skills-defer-model@0.1.0-alpha` 已发布至 npm）。

> **诊断环境的坑**：本机 pi-lens 的 TypeScript 语言服务器是 `vtsls`（全局 `~/.pi-lens/config.json` 里的 `lsp.serverOverrides.typescript.command = ["vtsls","--stdio"]`）。它是 **push-only** provider（`advertised=false`），所以：
>
> - **有问题的文件**能确认（诊断被推送出来）；
> - **干净的文件永远拿不到 “clean” 判定**，会一直报 `inconclusive / timed out`，加长等待预算也没用。
>
> 因此类型检查的权威依据是 `bunx tsc --noEmit`（退出码 0），而不是 pi-lens 的 “0 files confirmed clean”。另外默认等待预算偏短，查 LSP 结果时应显式给 `waitMs`（如 30000）。

---

## 10. 评审修正记录

一轮外部评审指出了 7 个实现缺陷与若干搜索/打包问题，逐条处理如下（均已补上回归测试）：

| # | 评审发现 | 处理 |
|---|---|---|
| 1 | `flushStore()` 在 `storeDirty` 为假时直接返回，导致**已记录的使用次数不落盘**（首次刷盘后失效） | 刷盘条件改为“有待提交的增量”；新增“预置 store + 连续两次使用”的端到端回归测试 |
| 2 | `changed` 错误地同时门控**技能过滤**与 section 写入 | 两者解耦：技能过滤永远按 `deferredNames` 执行，section 写入才按字节差异判定；新增 `sectionsChanged` 与 `wroteSkillsSection`；新增“section 字节不变但仍需过滤”的测试 |
| 3 | 引导语固定写“use the read tool”，与 `bash` / `indirect` 模式矛盾 | `buildNotice(mode, reader)` 按实际读取工具生成措辞；新增三种模式的断言 |
| 4 | 失败的 read 也会计入使用；`/skill:不存在` 会写入虚假条目 | `tool_result` 先判 `isError`（并断言 `lastUsedAtMs` 未动）；显式点名改用 pi 导出的 `parseSkillBlock`，不存在的技能不会产生块 |
| 5 | `enabled: false` 时工具与命令仍然生效 | 配置在工厂函数里提前读取；关闭时**不注册** `skills_search` 工具，命令的写操作被拒绝，且不再产生“首次见到”的副作用 |
| 6 | takeover 渲染未捕获 pi 渲染器的异常 | `renderTakeoverSection` 捕获异常返回 `undefined`；`import()` 本身也在 `try` 内；整个 takeover 模块**惰性加载**，使 pi 渲染器导出的变化不会影响 separate 模式 |
| 7 | 并发会话会互相覆盖 store | 改为**增量合并**：刷盘前重读最新状态并应用本会话的增量，使用次数相加、时间戳取极值、pin 按时间戳后写覆盖（取消写墓碑）；新增“两会话交错”单元测试 |
| 8 | 触发词子串匹配：`go` 会命中 `goal` | ASCII 短语按词边界匹配，CJK 按子串；新增回归测试 |
| 9 | 评分不是 BM25（缺长度归一化，`averageLength` 闲置） | 词项饱和改用 BM25 的 tf 分量（含长度归一化 `b=0.75`、`k1=1.2`），`averageLength` 投入使用；文档改为“IDF 覆盖 × BM25 词项饱和” |
| 10 | `sections.skills` 被别的扩展占用时，takeover 会误认自己的产物 | 用**字符串溯源**代替布尔标记：只认“当前内容与本扩展上次写出的内容逐字节相同”的 section；别人的 `sections.skills` 一律不碰；新增“本扩展写过 → 别人覆盖 → 下一轮不得碰”的测试 |
| 11 | 旧的 deferred section 可能残留 | 无 deferred 技能时主动删除自己写的 section；删除 `sections.skills` 同样受字符串溯源约束 |
| 12 | 打包内容未验证 | 新增打包测试：`bun pm pack` → **精确文件清单** → 解包 → 以解包目录为 cwd 经 pi 真实加载器加载 |

第二轮评审提出的测试质量问题也已修正：takeover 测试原本断言了一个 fixture 里并不存在的描述（恒真），现改为断言三个技能的真实描述；搜索工具测试补上了描述断言；打包测试改为精确 allowlist（并补了 `LICENSE`）。

### 第三轮：并发与归属的收尾

| # | 评审发现 | 处理 |
|---|---|---|
| 13 | 增量合并本身正确，但 `read → apply → write` **跨进程没有串行化** | 新增 `src/lock.ts`：以 `open(path, "wx")` 原子创建锁文件，把整个读—改—写包在锁内（锁必须在读之前拿）；残留锁 10 秒后清理，最多等 5 秒。新增**真实多进程测试**：4 个子进程在屏障后同时刷盘，最终计数 5+4=9 |
| 14 | pin 墓碑（`tier: null`）**不进 `automatic` 组**，取消 pin 后技能会从所有分组里消失 | `classify()` 改为 `pin === undefined \|\| pin.tier === null` 即视为无 pin；新增“墓碑与从未 pin 产生相同分类”的测试 |
| 15 | 旧版字符串 pin 格式（`"pins": {"x": "deferred"}`）会被丢弃 | `readStore()` 迁移旧格式为 `{tier, updatedAtMs: 0}`；新增迁移测试 |
| 16 | 内容相等 ≠ 内容归属：别的扩展可能写出与我们上次**逐字节相同**的 section | 彻底去掉跨 run 的字符串溯源。由于 pi 每轮重建 prompt options，`sections.skills` 在 `before_agent_start` 时只会是**同一批次里别的扩展**写的；因此 takeover **只在 `sections.skills` 不存在时写入**，且**永不删除**已有的 `sections.skills` |
| 17 | 相同毫秒的 pin 冲突与时钟偏差未定义 | 相同毫秒由刷盘顺序决定（锁保证顺序）；跨机器时钟偏差未处理，已在文档中注明 |

### 第四轮：锁的归属安全与进程内串行化

| # | 评审发现 | 处理 |
|---|---|---|
| 18 | 锁没有**归属**：两个竞争者同时判定陈旧锁，A 重建后 B 的延迟清理会删掉 A 的新锁；持有者暂停超过阈值后恢复，其 `finally` 会删掉别人的锁 | 锁文件写入**持有者 pid + 唯一 token**；清理前**重读**并比对 token，只删“仍然是观察到的那把锁”；释放时也只删**仍是自己 token** 的锁。持有者是否存活用 `process.kill(pid, 0)` 判断（活着的慢持有者不会被当成陈旧），不再依赖固定超时 |
| 19 | 异步刷盘引入**进程内竞态**：两个 handler 重叠时可能重复计入或丢失增量，`store = merged` 会覆盖更新的本地状态 | 刷盘前先把待提交增量**摘走**（detach），写盘期间产生的新增量留在队列里；刷盘后用 `applyDelta(merged, delta)` 把新增量重新叠回本地视图；失败时把摘走的增量**合回**队列等待重试；同进程内的刷盘用**串行队列**保证不重叠 |
| 20 | 持久化失败被吞掉，`/skills pin` 会报告成功 | `flushStore()` 失败会抛出；`setPin()` 把错误抛给命令层，命令层提示“The pin was not saved” |
| 21 | `session_start` 直接清空待提交状态，会丢使用记录 | `session_start` 先 `await flushStoreOrWarn()` 再重新读盘；待提交增量不再被清空 |
| 22 | 锁的测试不确定（屏障在取锁之前，坏实现也可能通过） | 新增 `test/lock.test.ts`：持锁时另一个进程进不去；锁在回调期间存在；**持有者活着时不会被当成陈旧**；已死进程留下的锁可被接管；**释放时不会删掉别人的锁**（持有期间被替换成他人的锁，退出后仍在）；超时抛错 |
| 23 | 打包测试只做“解包”，不等于干净的消费者 | 打包测试改为 `bun init` + `bun add <tarball>` 到一个**空项目**，再从其 `node_modules` 里经 pi 真实加载器加载（工作目录也是那个空项目，不会借用仓库的依赖解析） |

### 第五轮：真实 provider 行为测试（已撤回，保留结论）

契约测试与单元测试验证的是**本插件的逻辑**；它们无法发现“pi 在这个模式下根本不调用 notify”这类**宿主行为**假设错误。第五轮曾引入“真实 pi CLI + 真实 provider”的行为测试，它暴露了两个此前无法发现的缺陷；**但该套件本身已被撤回**（依赖真实凭据与外网，且“字节稳定”用例因捕获文件跨调用追加而变成自比），重建方案见 §8.1。

| # | 缺陷 | 处理 |
|---|---|---|
| 24 | `/skills` 命令在 **print / JSON 模式下完全静默**。设计假设“无 UI 时退化为命令行输出”，但 pi 在非交互模式下根本不注入 UI 上下文（`bindings.uiContext` 为 `undefined`），`ctx.ui.notify` 落到空实现；`ctx.hasUI` 只在 TUI 与 RPC 模式为真 | 新增 `emit()`：`ctx.hasUI` 为真时用 `ctx.ui.notify`，否则直接写 **stderr**（print 模式的 stdout 是答案通道，JSON 模式的 stdout 是事件流，两者都不能污染）。**此修正保留**，它是产品行为修复，不属于被撤回的测试脚手架；并补 `test/command.test.ts` 固化“有 UI → notify / 无 UI → stderr / 不写 stdout”。print 模式已有真实运行证据；JSON 模式在第六轮行为测试中由 `command-json` 场景实际覆盖 |
| 25 | 行为测试的**隔离并不完整**：`PI_CODING_AGENT_DIR` 只覆盖 agent 目录，pi 仍会从 `~/.agents/skills` 发现技能（用户的真实技能混进了被测目录） | 已写入 §8.1 作为重建时的硬要求：`HOME` 与 `XDG_*` 一并重定向，父进程的 `PI_*` 变量不得继承 |

> **方法论**：第 24 条属于“**假设宿主行为**”而非“实现写错”。凡是结论依赖 pi 具体运行模式的断言，都必须放到真实 CLI 里跑一次——单测里的 mock 会把错误假设一起固化下来。
>
> 另一条教训：第 25 条与撤回理由指向同一个问题——**测试装置自身必须先被审视**。一个会自比的断言比没有断言更危险，它会让绿色的测试报告掩盖未覆盖的行为。

### 第六轮：干净容器内的真实 CLI 行为验证（2026-12-17，pi 1.10.0）

在基于 `oven/bun:1` 的 Podman 镜像中安装 pi 1.10.0（仓库 `devDependencies` 仍为 1.9.1；已核对 §1 涉及的 `system-prompt.js` / `skills.js` / `runner.js` 在 1.9.1 与 1.10.0 间无行为差异），把本包配置进独立 agent 目录，用本地 OpenAI-compatible SSE stub 捕获真实 CLI 发出的原始请求体。第六轮当时 **21/21 核心场景通过**（清单见 §8.1）；以下 probe / 审查发现在第七轮决策后已按测试先行修复并验证（状态见各行）；第六轮当时行为测试为 29/29 场景 + 3/3 probes，经第八轮、第十轮至第十四轮扩展与修复后当前为 **46/46 场景 + 3/3 probes（strict）通过**（见 §8.1）：

| # | 发现 | 证据与影响 | 状态 |
|---|---|---|---|
| 26 | **L1 短查询被提前返回绕过**：`search.ts` 在 `queryTokens.length === 0` 时直接返回 `[]`，没有执行 L1 技能名/触发词检查 | 真实 CLI probe：单品名 `r` 的查询 `r`、单字符触发词 `q` 的查询 `q` 均返回 `No deferred skill matched`；违反 §4.4 “L1 无条件入选” | ✅ 已实现（第七轮 #39）：L1 在分词门控前评估，trigger 1.0 / 技能名 0.9 均绕过 threshold；单测与 strict probe 通过 |
| 27 | **deferred 渲染顺序不等于 `classify` 顺序**：渲染按 pi 传入的技能发现顺序过滤，而非 score 降序 → firstSeenAt → name | probe 期望 `zzz, mmm, aaa`，实际 `mmm, zzz, aaa`；§1.4/§4.1 的“档位内按评分排序”与 §4.2 原生字节一致存在解释冲突，需先定契约 | ✅ 已实现（第七轮 #34）：两档都按 pi 发现顺序渲染，评分排序仅用于选档；ordering probe 改为对照 baseline 发现顺序并通过；`classify` 的名单数组亦按发现顺序输出 |
| 28 | **相对路径读取不计 usage**：pi `read` 工具支持相对路径并按 `ctx.cwd` 解析，但 `tracker.ts` 用原始 `input.path` 字符串匹配 `filePath`/`baseDir` | 真实 CLI probe 读取 `../agent/skills/gamma/SKILL.md` 成功，`useCount` 仍为 0；与 §4.5 的“命中 filePath/baseDir”语义不符 | ✅ 已实现（第七轮 #36）：`tool_result` 用 `ctx.cwd` 解析 + `realpathSync` + `path.relative`；单测与 relative probe 通过 |
| 29 | **takeover 锚点校验不完整**：`takeover.ts` 只检查 `<available_skills>`/`</available_skills>` 各出现一次，未校验 §4.2/§6.1 要求的原生三行引导语形态 | 当前 pi 1.10.0 输出仍匹配，但 pi 升级改文案时会静默拼接而非 fail-open；渲染层单测未覆盖该分支 | ✅ 已实现（第七轮 #38）：`mergeTakeoverSection` 按 reader 精确校验头部与锚点，漂移/异常样本单测覆盖，失配 fail-open |
| 30 | **损坏/空锁文件不可恢复**：`readLockInfo` 解析失败返回 `undefined`，清理逻辑只在解析到死亡 pid 时触发 | 残留空/坏 `data.json.lock` 会让后续刷盘持续等 5 秒后超时且永不自动清理；§4.7 的“残留锁可清除”只对合法格式成立 | ✅ 已实现（第七轮 #37）：临时文件写好后 `linkSync` 原子发布；损坏/空锁按 mtime 1 秒宽限重读字节确认后清理；pid ≤ 0 视为无效 |
| 31 | **pin 名额语义**：`defaultSkillCount=2` 且 `pin gamma default` 时，default 总数仍为 2（alpha、gamma），beta 被挤出；`defaultSkillCount=0` + pin default 仍保留 pinned 技能 | 设计 §4.1 未明说 pinned default 是否占用名额；行为测试已按当前实现固定该语义，需产品确认并写入契约 | ✅ 已定（第七轮 #35）：pinned default 占用 `defaultSkillCount` 名额；已补 `defaultSkillCount=0` 与超额 pin 单测 |
| 32 | **文档 notice 样例与实现不一致**：§4.2 样例为 “Some skills below … what a name does” 且带空行；`src/render.ts`/README 为 “The skills below … what a skill does” 且无空行 | 第六轮当时行为测试按旧实现文案断言，已在 §4.2 加注；后续统一 | ✅ 已同步（第七轮 #41/#44）：render.ts、README、行为/单测断言均按 §4.2 规范更新 |
| 33 | **测试宿主版本**：容器 CLI 通过未固定版本的 `bun install -g` 得到 pi 1.10.0，仓库单测/契约测试加载 1.9.1 | §1 涉及的核心文件一致；后续若改契约测试或严格锁定行为，建议固定版本或做 1.9.1/1.10.0 双版本矩阵 | ✅ 已固定（第七轮 #40）：Containerfile 固定 `@earendil-works/pi-coding-agent@1.10.0`；devDependencies 保持 1.9.1 作为下界；镜像已重建验证 |

### 第七轮：第六轮遗留决策收口（2026-12-17，grilling）

| # | 议题 | 决定与理由 |
|---|---|---|
| 34 | 渲染顺序（#27） | 两档都按 pi 发现顺序渲染；`classify` 的 score→firstSeenAt→name 排序只用于选档与同分决胜。这样 separate 原生子集与 pi 单独渲染同一子集逐字节一致，字节稳定来自“同一发现顺序 + 同一档位”，不靠重排。 |
| 35 | pin 名额语义（#31） | pinned default **占用** `defaultSkillCount` 名额（维持现行实现与行为测试）；pins 超过名额时全部 pin 保留、自动档名额为 0；`defaultSkillCount: 0` 时未 pin 技能全 deferred，pinned default 仍保留。 |
| 36 | 相对路径 usage（#28） | `tool_result` handler 用 `ctx.cwd` 按 pi `resolveToCwd` 最小语义解析输入路径（`~`、前导 `@`、Unicode 空格、绝对/相对），两侧 `realpathSync`（失败回退原值）规范化，`filePath` 相等或 `path.relative` 判定位于 `baseDir` 内才计数；不镜像 macOS NFD/AM-PM 变体。 |
| 37 | 锁创建与损坏锁恢复（#30） | 锁改为同目录唯一临时文件写入 `pid:token` 后 `linkSync` 原子发布（`EEXIST` 即被占用），锁文件不再出现空内容窗口；无法解析的锁在 mtime 超过 1 秒宽限且重读原始字节未变时清理；持有者存活判断、token 归属校验、最多等 5 秒不变。 |
| 38 | takeover 锚点校验（#29） | 校验标签唯一且闭合顺序正确，并硬编码比对对应 reader 模式（read/bash/indirect）的三行引导语精确头部（含空行与 `<available_skills>`）；任一不符或异常 fail-open 到 separate 并打一次性 warning。拼接拆为纯函数，单测用漂移样本覆盖。 |
| 39 | L1 契约（#26） | L1 在查询分词与语料词过滤之前评估；trigger 置 1.0、技能名抬到 0.9，二者无条件入选且不受 `triggerThreshold` 过滤；threshold 只约束 L2。归一化为空的查询不命中 L1。 |
| 40 | 宿主版本（#33） | Containerfile 固定 `@earendil-works/pi-coding-agent@1.10.0` 保证行为测试可复现；仓库 devDependencies 保持 1.9.1 作为声明区间 `>=1.9.0 <2.0.0` 的下界；双版本矩阵留作后续。 |
| 41 | notice 文案（#32） | 对齐 pi 自身 system prompt 措辞：范围句 separate 用 `The following skills are listed by name only`、takeover 用 `Some skills in this list are shown by name only`（仅混排场景才用 Some）；中段固定 `… what a skill does …`；加载句逐字镜像 pi 第二行引导语（read/bash/indirect 三变体）；notice 后不插空行。规范见 §4.2。 |
| 42 | 命令陈旧性（§9 待办 5） | `classificationFor` 同时检查 `epochDirty`；命令读取档位时立即重算并清除标记，下一次 `before_agent_start` 复用同一结果；补同进程 E4 与 compact→命令测试。 |
| 43 | 文档同步（Q10） | 按已定契约修正 §4.5 重复段落的并发合并语义（计数相加、pin 按 `updatedAtMs`）、§4.7 的“10 秒残留锁”旧规则（改归属 + 存活判断）、§3 包结构树、§1.2 自定义 section 包装说明、§1.3 peerDependencies 表述。 |
| 44 | notice 定稿（第二轮 Q1） | 文案不提 “deferred” 等内部档位名，只说明有 name-only 技能且 `skills_search` 工具可用；同意采用 pi 的 `The following skills …` 句式与第二行加载句（§4.2 规范）。 |
| 45 | 原生提示词修改（第二轮 Q2） | 确认不修改 pi 原生技能块/提示词文本；说明只放在自有 deferred section（takeover 是可选合并模式）。 |
| 46 | 检索命中率指标（第二轮 Q3） | 不在插件实现范围（不新增运行时或持久化计数器）；测试需要时在 test 内做非侵入统计。 |
| 47 | 实施时机（第二轮 Q4） | 原决定：先更新设计文档，实现修复留给后续按 §9 待办 7 执行；2026-12-17 已按该待办完成全部实现与验证（见 §9）。 |

### 第八轮：真实 provider 冒烟（2026-12-17，OpenRouter Responses API）

按 `test/README.md` 执行第一轮完整测试：仓库 vitest 当时共 202 项，其中 201 通过、1 项 `test/packaging.test.ts` 消费者安装用例因离线环境无法访问 registry 而失败，`tsc --noEmit` 退出码 0（该用例在后续可联网环境通过，第八轮时全量 328/328，第十一轮 473/473，第十二轮见 §9）；干净容器核心行为 22/22 场景 + 3/3 strict probes 通过。真实 provider 冒烟改用 OpenRouter Responses API（端点 `https://openrouter.ai/api/v1/responses`，模型 `openrouter/free`，上下文窗口 200000，`api: "openai-responses"`）：`run-real.mjs` 3/3 场景通过、live model 工具链 probe 通过，`report-real.json` `ok: true`。

| # | 发现 | 证据与处理 |
|---|---|---|
| 48 | **Responses API 的 `prompt_cache_key` 每次进程随机**：首轮真实冒烟中 disabled 逐字节一致与独立 CLI 稳定两个场景失败；捕获 diff 确认唯一差异是 `prompt_cache_key`（pi 把随机 per-process session id 写入该字段），插件行为本身无偏差 | 测试模型配置 `compat.promptCacheKeyMode = "disabled"`（`run-real.mjs`）后 3/3 通过；同步将真实 provider 夹具从 DashScope Chat Completions 切到 OpenRouter Responses API（`run-with-openrouter.sh` 读取 `OPENROUTER_API_KEY`，容器内仅挂载临时 Podman secret）。 |
| 49 | **真实模型工具链验证**：`openrouter/free` 经 `skills_search("blue-green cutover")` 命中 deferred `gamma`（返回 description/location），再 `read` 加载 `SKILL.md`，`data.json` 记录 usage；工具轮次的 system 前缀保持不变 | `report-real.json` probe pass；原始捕获见 `test/behavior/artifacts/real-captures/real-07-*`；与 §4.3/§4.5 预期一致，未发现插件偏差。 |

### 第九轮：`/skills` 交互回环、默认 pin 与首次使用引导落地（2026-12-17）

按设计草案落地以下能力并完成验证：TUI `/skills` 自定义列表回环（filter 快捷键、`fuzzyFilter` 搜索、操作后返回列表并保留 filter/query）、RPC `select`/`input` 等价菜单、三类 pin（`default`/`auto`/`deferred`，取消 `unpin` 与 `tier: null` 墓碑）、`newSkillDefaultPin` 配置与 `/skills setting`、未就绪 passthrough + S1–S4 首次使用引导 + `/reload` 生效模型、按 pin 值精确过滤与全量 UI 文案固化。验证结果：`bun run typecheck` 通过；vitest **328/328** 通过；干净容器行为测试 **29/29 场景 + 3/3 strict probes** 通过（pi 1.10.0）。

| # | 发现 / 决策 | 证据与处理 |
|---|---|---|
| 50 | **`decodePrintableKey` 只解码 Kitty CSI-u / modifyOtherKeys 序列**：实测普通单字符输入（如 `a`）返回 `undefined`；pi 自己的 `tree-selector.js` 在它之后另有“无控制字符则直接追加”的回退 | TUI 组件按同一模式实现（`decodePrintableKey` 优先，随后追加无控制字符输入），并补 Kitty 序列与普通字符两条测试；纯按设计字面只判 `decodePrintableKey` 会导致普通终端无法输入搜索词 |
| 51 | **`/skills` 无参数与 `list` 子命令的展示路径不同**：`list` 在任何模式都输出文本诊断，只有无参数才在 TUI/RPC 打开交互列表 | 拆为 `handleList` / `handleInteractiveList` 两条路径；真实 CLI 行为测试确认 print/JSON 的 `list` 走 stderr 文本、RPC 无参数走菜单 |
| 52 | **`resolved plan` 需要额外字段**：原草案 `SetupPlan`/`SetupState` 未携带 `pinnedDefaultCount` 与 `defaultSkillCount`，无法计算溢出谓词 | 在 `SetupPlan` 增加 `pinnedDefaultCount`、在 `SetupState` 增加 `defaultSkillCount`；单测覆盖 S1/S2/S3 的等号/超限/零预算边界 |
| 53 | **配置写回保留原始 JSON**：不用 `resolveConfig()` 归一化结果重写，避免丢弃未知键与缺省 `version`；损坏/版本不符绝不覆盖 | 原由 `writeNewSkillDefaultPin` 实现；第十三轮起由 `writeConfigFields` 承接（同样基于原始对象经 `writeFileAtomic` 写入，并增加白名单/值校验与基于最新磁盘重规划）；`isConfigRepairError` 驱动命令/引导的恢复指引 |

### 第十轮：自动 availability-update 恢复与请求期 system 角色映射实现（2026-12-20）

完成实现与验证：回退 C3，恢复 `<system-availability-update>` 自动推送并与 `skills_search` 并存；推送只在 `before_agent_start` 的 user 消息轮次评估，复用 `searchSkills()`，完整描述与 name-only 均从 `ctx.sessionManager.buildSessionProjection().entries` 逐轮重建去重，覆盖压缩、`context_edit`、`/reload`、resume 与 fork；`updateFullSkillCount` 默认 3、`0` 只发 name-only；`context_with_system` 对 compat flag + 初始白名单 API 做请求期 system 角色映射，passthrough 下仍映射历史自有更新消息；`render.ts` 共享 `renderSkillEntry` 与 `renderAvailabilityUpdate`；推送失败以 `warnOnceByKey("availability-update-failed", ...)` 每会话隔离诊断一次。

| # | 发现 / 决策 | 证据与处理 |
|---|---|---|
| 54 | **C3 回退与边界** | 自动推送与 `skills_search` 并存；仅 `messageType === "user"` 触发（custom 不触发）；`forceSystemPrompt`、无 reader、空白查询、位于当前技能目录的 `/skill:` 展开块整轮跳过；陈旧/畸形块名不跳过；查询取 `event.prompt` 截断 `queryMaxChars`。 |
| 55 | **去重重建与 `context_edit`** | 每轮从 `buildSessionProjection().entries` 重建 `{ full, nameOnly }`，跳过 `messages.length === 0`；自有 `details.full`/`details.nameOnly` 逐字段防御校验；成功 `skills_search` 的 `details.hits` 计入 `full`；非空 `context_edit` 替换保留原元数据继续计数（仅依据 details，不重新解析替换文本）；多个编辑同一目标由 pi 最新语义处理。 |
| 56 | **名额与 name-only** | `selectTieredAvailabilityUpdate`（第十二轮移除兼容包装）先过滤 `sentFull` 再取前 `updateFullSkillCount` 个完整条目；其余不在 `sentNameOnly` 的进入 name-only，不设总数上限；已列 name-only 可升级为完整描述；`fullLimit <= 0` 按 0；`updateFullSkillCount` 有限负数截断为 0、非数字/非有限回退 3。 |
| 57 | **消息与渲染契约** | 更新消息 `customType: "pi-skills-defer-availability"`、`display: false`、`details: { full, nameOnly }`；notice 为块内首行裸文本（无 `<notice>` 标签、无空行、不含 deferred），按 `nameOnly.length > 0` 两变体；完整条目在前、name-only 在后；不截断 description；`renderDeferredSection`/`takeover.ts` 改用共享 `renderSkillEntry` 且既有 golden 字节不变。 |
| 58 | **请求期 system 角色映射** | 仅 `config.enabled` 时注册 `context_with_system`；`supportsSystemUpgrade` 要求 `compat.supportsMidConvoSystemMessages === true` 且 `api ∈ {openai-completions, openai-responses}`；按原索引替换自有字符串 content 的 custom 消息为 system，其它消息与首条 system 不动，无匹配返回 `undefined`；**passthrough 下仍映射历史自有消息**并写入契约 #12；`anthropic-messages` 生产白名单保持不变。 |
| 59 | **fail-soft** | 推送评估与消息构造整段 `try/catch`，异常不影响已完成 `applyCatalog` 与 options 写回；`warnOnce(message)` 不变，新增 `warnOnceByKey(key, message)` 复用 `warned`，固定键 `"availability-update-failed"`，`session_start` 只删该键。 |
| 60 | **宿主兼容与实验/验证结果** | `context_with_system`、`buildSessionProjection`、`context_edit`、`convertToLlm`、`parseSkillBlock`、`supportsMidConvoSystemMessages` 已对照 pi 1.9.0 / 1.9.1 / 1.10.0 源码核验，peer 保持 `>=1.9.0 <2.0.0`。仓库 vitest **390/390**、`tsc --noEmit` 0；干净容器行为测试（pi 1.10.0）**38/38 场景 + 3/3 strict probes**、`report.json` `ok: true`、`maxRequestBytes: 8971`。`run-anthropic-payload.mjs` 本地 stub 实验：`ok: true`、`requests: 4`、`update: {request1Index: 1, request2Index: 1, normalizedEqual: true, cacheControlMoved: true}`、`toolLoopOk: true`、`suggestion: "add-whitelist"`、退出码 0；`cacheControlMoved` 仅观察，按设计在后续变更中决定是否加入白名单。measurement：`{"skillCount":331,"deferredCount":323,"sessionEntries":300,"coldStartMs":20.69,"warmMs":1.57,"longSessionMs":1.68}`（单次机器相关观测，无硬阈值）。Anthropic live opt-in、`run-real.mjs` Goal 8 observation 本次 `not run (opt-in)`。 |

**第十轮补充：未闭合问题与备选方案**

- **Open Question 1（`anthropic-messages` 是否加入 `AVAILABILITY_SYSTEM_UPGRADE_APIS`）**：本地 stub 实验已完成（`ok: true`、`suggestion: "add-whitelist"`，§10 #60）；本次保持生产白名单为 `openai-completions`、`openai-responses`，加入 `anthropic-messages` 留待后续变更；live opt-in 未运行（`not run (opt-in)`）。
- **Open Question 2（各 provider 对相邻同角色 `user` 消息的处理）**：本地 stub 行为测试已覆盖 `openai-completions` 与 `openai-responses`（含 `system`/`developer`/`user` 角色与跨轮稳定）；其余适配器（含真实 `anthropic-messages` 适配器）按 Provider Matrix 继续记录；若某适配器重排或合并相邻消息，记录实际影响并评估将该 API 从白名单排除。

| 已否决备选方案 | 否决理由 |
|---|---|
| A 维持现行 C3 的纯拉取模式 | 漏召回会导致技能不被发现；上下文增长可通过阈值与去重控制，撤回已推送描述并非必要。 |
| B 纯自动推送并移除 `skills_search` 工具 | 阈值误判或 `triggerThreshold` 偏保守时模型失去主动检索逃生口；选择让自动推送与工具并存。 |
| C 通过 `systemPromptOptions.sections` 借道 pi 的 system update 文本 | section 是持久补丁，推送后需下轮清理；默认不支持中段 system 的模型会通过 `collapseSystemMessages()` 折叠进首条 system prompt，每次推送与清理都改写系统前缀；包装文案为 request-time 可变，且折叠后旧内容被覆盖、无法从上下文重建去重集合。 |
| D 只使用 `custom` 角色消息、不升级为 `system` | 模型看到的是 user 角色消息，指令层级低于 system prompt；在兼容模型上通过 `context_with_system` 原地映射获得 system 角色，同时保持消息位置、顺序与字节稳定；未通过白名单的模型回退 `custom → user`。 |
| E 仅按 compat flag 放行所有 API（不设白名单） | 误放行与保守回退代价高度不对称；自定义模型配置或未测试适配器可能错误声明 flag，后端对中段/尾部 system 消息重排、折叠或返回 400；采用 compat flag + 已验证 API 白名单。 |
| F 仅内存 Set 跟踪已发送集合，或持久化到 `data.json` | 内存 Set 在 `/reload`、resume、fork 后重置而历史更新仍在，会重复发送；`data.json` 需按 session id 管理、处理分支/fork 继承、并发合并与过期清理且仍可能与当前上下文不一致；改为每轮从 `buildSessionProjection()` 重建。 |
| G 改变 `skills_search` 工具行为抑制重复，或不把工具结果计入推送去重 | 在工具内过滤需访问会话投影、改变工具契约与模型预期；不计入则主动搜索后自动推送会再次给出完整描述；保持工具契约并让工具结果计入后续自动推送去重。 |
| H 完全不发送 name-only、限制 name-only 总数，或使用 token 预算 | 取消 name-only 会让达到阈值但超出完整名额的命中失去排序信号；总数上限会丢弃达到阈值的命中；token 预算实现与测试复杂且仍需配置；保留 name-only 并按名称去重，不设总数上限。 |
| I 增加 custom 消息或其它额外触发时机 | `messageType === "custom"` 不代表用户意图，支持它需内容块提取、自 `customType` 跳过与专门测试扩展；压缩/pin/搜索后等额外时机增加消息数量、上下文占用与测试分支；仅在 user 消息时触发。 |
| J 推送使用独立阈值，或取消 L1 豁免让所有命中受 `triggerThreshold` 约束 | 独立阈值增加配置、文档与测试维度且与搜索资格分叉；取消 L1 豁免改变现行搜索契约（精确触发词/技能名本应无条件入选）；推送完全复用 `searchSkills()` 的资格与排序。 |

### 第十一轮：并行触发流水线、语义补充与模型包（2026-12-20）

| # | 发现 / 决策 | 证据与处理 |
|---|---|---|
| 61 | **流水线形态** | 清洗/子句切分（≤8 条、≤128 code points；空白压缩、去重在截断前）→ L1 逐子句、L2 joined query → 语义逐子句 top-1 → `buildTriggerCandidates` 组合排序（l1<l2<semantic）→ 去重/配额。纯函数在 `pipeline.ts`，零 I/O；`search.ts` 新增 `searchSkillsDetailed` 保持 `searchSkills` 原输出不变。 |
| 62 | **L2 运行范围偏差** | 草案要求 L2 按子句，但回放实测 #10 泛化子句误命中 0.84，违反硬门禁；改为 L2 在清洗后 joined query 上运行，L1 与语义按子句。`pipeline.test.ts` 增加 joined-query 负例，`trigger-eval.json` 锁定 #10/#12/#20 空结果、#14 三目标、#5 L1、#22 与 L2 一致。 |
| 63 | **语义准入与配额** | 每子句仅 top-1；`sim>=semanticThreshold`（默认 0.6，clamp [0,1]）；有 top-2 时统一要求 margin≥0.05（无高置信豁免）；排除词法池且 top-1 在池中不顺延；零向量/全 `[UNK]` 跳过。词法先占满 `updateFullSkillCount`，仅未满时语义最多补位 1 条 full，其余 name-only；保留 sentFull/sentNameOnly 去重与升级；`selectTieredAvailabilityUpdate` 直接接收带 `source` 候选（wrapper 已移除）。 |
| 64 | **模型解析与校验** | 显式 `modelDir` 为唯一候选（失败告警并降级词法，不回退包）；未配置时解析 `pi-skills-defer-model/manifest.json`，缺包静默；`semanticEnabled` 默认 true、false 时完全不加载。运行时校验 manifest schema、bytes/SHA-256（分块异步哈希）、safetensors `dtype === "I8"`、`shape[0] === vocab.tokenCount`、`shape[1] === manifest.dim`、`dim > 0`；真实 250000×256 与固定哈希由 `model-package/manifest.json` 和 `model-package.test.ts` 锁定；`vocab.bin` v1 规范见 §1.5。 |
| 65 | **生命周期与降级** | `session_start`（`enabled && semanticEnabled`）后台 `start`；`evaluate` 在 idle 用 cwd 惰性 `start`，等待上限 1000 ms；超时保留 loading，连续 3 次超时/编码异常熔断，晚到成功加载可从 `load-timeout` 恢复 `ready`，失败不清权重/原型缓存；`invalidateIndex` 只清原型。告警统一 `semantic-model-unavailable`（显式 `modelDir` 失败或包失败各一次）；缺包且无 `modelDir` 静默；`semanticEnabled: false` 不加载且不告警。 |
| 66 | **模型包与资产** | `model-package/` 为 `pi-skills-defer-model` 0.1.0（仅导出 `./manifest.json` 与资产，无 `index.js`/`main`，无依赖，MIT）；`scripts/prepare-assets.mjs` 零第三方依赖下载固定 revision 并编译 `vocab.bin`，宿主机缓存与容器构建均验证大小/哈希精确匹配；资产不入仓库（`.gitignore`/`.containerignore` 忽略 `model-package/dist/`）。根包 `optionalDependencies` 精确锁定 `"0.1.0"`。 |
| 67 | **验证结果** | 本地 **478/478**（20 文件）、`tsc --noEmit` 0；干净容器 **40/40 场景 + 3/3 strict probes**；容器语义评测 `ok: true`：331/323、回放 6/6、CI 51/51（含语义敏感正例与近阈值难负例）、`deferredTargetsOk`、`loadMsOk`（≤3000 ms）、RSS/encode 门禁、#10/#12/#20 零误触发、#14 召回 api-design/kotlin-patterns/continuous-learning、#22 与 L2 一致。最终数值见 §8.1。 |

| 已否决备选方案 | 否决理由 |
|---|---|
| A 语义分直接与词法分混排 | 模糊余弦可能把无关技能顶进 full；采用来源分层与语义 full 补位上限 1。 |
| B L2 按子句运行 | 实测 #10 泛化子句误触发，违反零误触发门禁；改为 L1/语义按子句、L2 joined query。 |
| C 每轮同步加载模型 | 首轮阻塞不可控；改为 session_start 后台预加载 + 首次 evaluate 最长 1 秒等待 + 连续 3 次熔断。 |
| D 超时/失败时清空模型状态 | 短暂超时后晚到加载无法恢复且反复重载；失败只标记状态，不清权重/原型缓存。 |
| E 把模型资产打进主包 | 主包体积膨胀且更新耦合；拆为独立可选包，`modelDir` 支持离线/自定义覆盖。 |

---

### 第十二轮：评审裁决与语义/文档收口（2026-12-20）

依据 `goldfish_review_report.md` 全部 PROPOSE FIX/Nits 与用户裁决：

| # | 主题 | 落地 |
|---|---|---|
| 68 | **语义默认安装与独立开关** | 保留 `optionalDependencies` 默认安装并精确锁定 `pi-skills-defer-model@0.1.0`；新增 `semanticEnabled`（默认 `true`）独立开关；README 说明默认磁盘/RSS/加载开销与关闭方式；显式 `modelDir` 失败直接告警并降级词法，不回退包模型（移除 `semantic-model-dir-fallback`）。 |
| 69 | **加载超时与哈希** | 资产 SHA-256 改为 1 MiB 分块异步哈希并让出事件循环；`load-timeout` 熔断后晚到成功恢复 `ready`；评测新增 `loadMs <= 3000 ms` 门禁与 `stateReady`/`deferredTargets`/`gates` 报告字段。 |
| 70 | **语义准入与清理** | 移除 `SEMANTIC_HIGH_CONFIDENCE=0.75` 豁免，统一 margin 门槛；删除 `model-package/index.js`、`main`、`exports["."]` 与 `selectAvailabilityUpdate` 兼容包装，测试迁移到 `selectTieredAvailabilityUpdate`。 |
| 71 | **评测与 fixture** | 评测脚本复用 `extractTriggers` 与 `buildTriggerCandidates`；显式断言 fixture 目标均在 `deferredNames`；CI 增至 51 条（新增语义敏感正例与近阈值难负例，含单英文词中文长句）；文档记录实际 schema、6 条回放与容器挂载命令。 |
| 72 | **契约与文档** | 补全 `vocab.bin` v1 二进制规范；1326 条分词对齐降级为一次性可行性证据（不强制落盘大夹具）；Goal 6 收窄为已知 aborted 限制并补 abort 回归测试；`design_draft.md` 对齐实现并精简为状态/验证摘要，权威文档为 `pi-skills-defer-设计.md`。 |

### 第十三轮：`/skills setting` 标准设置页与 `/skills reset`（2026-12-23）

按 `skills-setting-and-reset.md`（经 `consolidated_review_report.md` 评审并 `goldfish_review_report.md` 裁决）落地：

| # | 主题 | 落地 |
|---|---|---|
| 73 | **设置 schema 与严格解析** | 新增零 I/O `config-schema.ts`（`DEFAULT_CONFIG`、14 项 `SETTING_DEFINITIONS`、`SettingKey`/`ConfigPatch`）与 `settings.ts`（`parseSettingInput` 严格十进制/阈值语法、`validateSettingValue`、`planConfigUpdate` 跨字段钳制、pending/显示格式化）；`config.ts` re-export `DEFAULT_CONFIG`。 |
| 74 | **统一配置写回与判别联合读** | `writeConfigFields` 替代 `writeNewSkillDefaultPin`：白名单/值校验、同步读盘、基于最新 `resolveConfig` 重规划、保留未知键/缺省 version、原子写并返回 `ConfigWriteResult`；`readConfigFile` 返回 `ok/missing/error` 判别联合，`error` 不带 config，`repair` 仅 JSON/非对象/版本错误为真；`index.ts` 新增 `getSavedConfigView`/`getRunningConfig`/`updateConfig`（写 `newSkillDefaultPin` 时更新 `effectivePolicy` 并统一 `markIncompleteNotified`）。 |
| 75 | **设置页 TUI/RPC 与非 UI 输出** | 新增 `settings-ui.ts`：TUI `SettingsList` 平铺 14 项（`enableSearch`、pending 只进 description、失败 `updateValue` 回滚 + invalidate/requestRender、子菜单 `Input` 按最新磁盘快照预填）；RPC `select`/`input` 循环与 `modelDir` 两步选择；非 UI 输出 14 行；`/skills setting` 支持四种形态并 fail-fast 于损坏配置；`enabled:false` 仅放行 `setting`。 |
| 76 | **`/skills reset`** | 批量把当前 `visible` 技能 pin 为 `auto`/`default`/`deferred`；usage 校验先于空 visible；显式参数免确认，UI 无参 `select` + `confirm`（Yes/No/Cancel）；共享 `overflowWarning`；passthrough 下 ready 追加 `/reload` 并 `markIncompleteNotified`，缺默认策略给出 `/skills setting` 指引；保留 hidden 技能 pin 与 usage。 |
| 77 | **测试与打包** | 新增 `settings.test.ts`（20）与 `settings-ui.test.ts`（23）；重写 `config.test.ts`、`command.test.ts`（54）相关用例；`guide.test.ts`、`e2e.test.ts`（65）、`packaging.test.ts` allowlist 同步；`run-behavior.mjs` 新增 6 场景与宿主导出检查（未容器复验）。全量 22 文件 552 项通过，`tsc --noEmit` 无错误；文档同步 `CLAUDE.md`、`src/README.md`、`test/README.md`、`test/behavior/README.md`、`README.md`、`CHANGELOG.md` 与本设计文档 §3/§4.6/§4.7/§8/§9。 |

### 第十四轮：干净容器行为测试装置离线化与 setting stderr 断言修复（2026-12-23）

按 `design_draft.md`（经 `consolidated_review_report.md` 审查与 `goldfish_review_report.md` 裁决）落地；生产源码保持不变，修复限于行为测试容器、单个行为场景配置与文档：

| # | 主题 | 落地 |
|---|---|---|
| 78 | **F1：setting 场景 stderr 断言冲突** | 现象：`command: setting CLI forms validate, write and keep stdout clean` 先在 `config.json` 写入无效 `modelDir`，下一次 CLI 启动按设计在 `session_start` 后台预加载模型并输出 `semantic model unavailable (model-dir-invalid)` 告警，导致严格单行 stderr 断言失败。核查确认插件行为符合设计（§4.4.1、§6 #22、`CLAUDE.md` 不变量 11），问题在测试断言。修复：该场景使用全新对象 `{ ...SEPARATE_CONFIG, semanticEnabled: false }`，不修改共享 `SEPARATE_CONFIG`；加注释说明覆盖边界（本场景专注 CLI 表单契约，不再覆盖默认 `semanticEnabled: true` 下 setting 写无效 `modelDir` → 下一会话告警的组合，该告警契约由 `availability: invalid modelDir warns once and lexical still pushes` 场景覆盖）。 |
| 79 | **F2：Bun 自动安装导致超时与外网依赖** | 现象：`oven/bun:1` 镜像中 pi wrapper 直接 `bun <bundle>`，Bun 1.4.5 默认 `--install=auto` 在无 `node_modules` 且解析缺失可选依赖 `pi-skills-defer-model` 时从 npm 下载并解压约 70 MB 资产；每场景 `prepareCase` 清空缓存，导致 4 项 `availability:` 超时与离线约束破坏。核查确认一次性容器给 wrapper 加 `--no-install` 后通过 45/46（仅剩 F1）。修复：Containerfile 固定 `FROM oven/bun:1.4.5`，加构建期 `bun --version` 断言与缺包 `--no-install` smoke check，设置 `ENV NODE_PATH=/root/.bun/install/global/node_modules`，wrapper、默认 `CMD` 与 `test/release/run-release-pipeline.sh` 等容器内 Bun 调用统一带 `--no-install`；`test/README.md` / `test/behavior/README.md` 的默认运行命令加 `--network=none`（`podman build` 仍需网络），并注明手工 TUI / `run-real.mjs` 语义测试需显式配置 `modelDir: "/opt/pi-skills-defer-model"`。 |
| 80 | **复跑验证与文档同步** | 重建镜像后 `podman run --rm --network=none ...` 行为测试 46/46 核心场景通过、3/3 strict probes 通过、`report.json` `ok: true`、退出码 0（`checkedAt: 2026-12-23T11:47:38.529Z`）；语义评测离线运行 `bun --no-install run-semantic-eval.mjs` `ok: true`（`checkedAt: 2026-12-23T11:47:44.138Z`，当前重建镜像 332 技能/324 deferred，较此前 331/323 增加 1 个上游 ECC 技能）、loadMs 130.35、indexMs 61.7、RSS 增量 57.52 MB、短子句 p50 0.0057/p95 0.0119/p99 0.0269 ms、#14 p50 0.0495/p95 0.0805/p99 0.1032 ms、回放 6/6、CI 51/51、全部门禁 true；本地 `bun run typecheck` 退出码 0、`bun run test` 22 文件 552/552 通过。文档同步 `test/README.md`（轮次更新至第十四轮）、`test/behavior/README.md`、`CLAUDE.md`（轮次与容器离线约束）、`CHANGELOG.md` 与本设计文档顶部状态、§4.6、§8 #32、§8.1、§9；历史记录保留：2026-12-20 40/40 基线、2026-12-23 早先 41/46 失败记录、第十三轮 #77 原文（含“未容器复验”）与旧版本号表述。 |

## 11. 原始构想对照（输入参考 vs 现行设计）

最初的构想作为方向参考保留；以下按 pi 1.9.1/1.10.0 的实际行为核验后，说明现行设计的对应与调整：

| 原始构想 | 现行设计 | 调整原因 |
|---|---|---|
| 维护 BM25/关键词索引，上下文相近时用 `<system-availability-update>` 推送 deferred 技能描述 | **已实现并结合去重与阈值控制**：每次 user 消息经并行触发流水线（清洗/子句、L1 逐子句 + L2 joined query、可选语义 top-1、`buildTriggerCandidates` 分层排序）评估，命中写入 `<system-availability-update>`（至多 `updateFullSkillCount` 条完整描述，其余 name-only），与 `skills_search` 工具并存；完整描述与 name-only 均从 `buildSessionProjection()` 去重，压缩/`context_edit`/reload/resume/fork 自动覆盖；不实现撤回/TTL；支持模型经 `context_with_system` 映射为 system 角色 | 回退 C3：漏召回是拉取模式的主要问题，撤回已推送描述并非必要；上下文增长由触发阈值、完整名额与按名去重约束（详见 §4.8 与 §10 第十轮） |
| default/deferred 两档 + slash 命令列表 + pin | `/skills` 命令（TUI 交互列表 + RPC 菜单 + 非 UI 子命令）、三类 pin（`default`/`auto`/`deferred`）持久化、`newSkillDefaultPin` 与首次使用引导 | 与原始构想一致，补了跨进程持久化、默认 pin 策略、交互回环与输出通道处理；`auto` 取代早期 `unpin` 语义 |
| 使用频率评分 `useCount × 0.5^(天数/30)` + 7 天新技能保护 | §4.1 评分公式与保护期；epoch 边界重算档位 | 与原始构想一致；增加 epoch 冻结以保护前缀缓存 |
| default 技能按 pi 原设计渲染进 `<available_skills>`，不做任何改动 | separate 模式原样调用 pi 渲染器（过滤为 default 子集），字节与 pi 单独渲染该子集一致 | 保留原意；pi 在 1.9.1 没有“预算不足截断/降级”机制，`formatSkillsForPrompt` 全量渲染所有技能、无预算提示语，因此原构想中“修改 pi 默认预算提示语”没有对应实现对象 |
| deferred 技能在 `<available_skills>` 内只写名字 | deferred 技能渲染到独立 section `pi_skills_deferred`（内含 `<available_skills>` 的 name-only 条目）；takeover 可选模式才合并进同一块 | 改写 pi 原生 `<available_skills>` 需解析文本锚点，升级易漂移；独立 section 让 pi 继续拥有原生块，且 deferred 块有自有 notice（文案见 §4.2） |
| 不改变 pi 加载 skills 的方式与 slash 目录，只改 `<preloaded-skill>` 块 | pi 实际没有 skill 工具、没有 `<preloaded-skill>` 块；技能通过 `read` 读取 `SKILL.md`，`/skill:name` 展开为技能块（`parseSkillBlock`）。插件保持 `read` 加载路径与 `/skill:` 行为不变 | 按 pi 实际 API 修正；“原样保留加载路径”的原意不变 |
| 用 FTS5/BM25 过描述文本 | 自实现轻量 BM25（IDF 覆盖 × 词项饱和）与 CJK bigram，零运行时依赖 | 避免 SQLite 依赖与持久索引；技能语料很小，内存重建成本可忽略，且便于单测确定性 |
