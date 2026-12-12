# pi-skills-defer：Pi 延迟技能插件设计

状态：设计稿 v2（未实现）
对标：`MiniMax-AI/minimax-code` 的技能目录机制 + `earendil-works/pi` 扩展 API
分发形态：npm Pi package（`pi.extensions` 清单，jiti 直接加载 TypeScript，无需构建）
目标宿主：pi `>=1.9.0 <2`（本设计在 pi **1.9.1** 上逐条核验）

---

## 0. v2 相对 v1 的变更摘要

v1 的核心判断（pi 的 section diff 提供缓存友好原语、default/deferred 两分、反馈环晋升）**全部保留**。v2 修正了 4 处与 pi 实际 API 不符或过于乐观的表述，并按 Advisor 评审调整了 3 个机制决策。

| # | 变更 | 原因 |
|---|---|---|
| C1 | 「接管渲染」不再是唯一方案：**默认改为 `separate`（独立 section）**，`takeover` 降级为可选兼容模式 | takeover 必须解析并改写 pi 自己的提示词文本（锚点 `<available_skills>`），锚点漂移即静默丢失技能；separate 让 pi 继续拥有原生块的顺序、转义、工具相关引导语与"无读取工具则不渲染"语义 |
| C2 | 明确 v1 的 `takeover` 描述有误：separate **仍然需要**改写 `systemPromptOptions.skills`（过滤为 default 子集），否则 pi 原生块仍含全部描述 | v1 原文称 separate "零接管风险"，不准确 |
| C3 | 取消「自动 availability-update 通知」机制，改为注册稳定的 **`skills_search` 工具** | 通知方案有四个硬伤：上下文只增不减（TTL 无法真正移除已注入的描述）、自述"取代旧通知"只是语义而非删除、多扩展同时返回 message 的合并语义未验证、BM25 误召回会持续污染上下文。工具方案让模型自主决定何时检索，结果落在 tool result 里，天然有界 |
| C4 | 档位冻结粒度从「整个会话」改为 **cache epoch**（会话起点 / 压缩完成 / 显式 pin / 技能集结构性变更） | 会话可跨越压缩、模型切换、工具装载变化；会话级冻结会长期保留过期路径 |
| C5 | **删除负反馈降权** | "发了通知没被读"绝大多数情况说明该技能本来就不需要，不是推荐错误；且技能可经 `bash`、被覆盖的工具等旁路加载，判定不可靠 |
| C6 | 新增「先写测试」契约测试清单（§8），区分**自证式测试**（自己调用的 helper 与自己比较，无效）与**对照式测试**（与未修改的 pi 真实提示词比对） | v1 计划中的"逐字节复刻 pi 渲染"的快照测试若与自身 helper 比较则同义反复 |
| C7 | 触发词匹配改为**归一化短语 + CJK 字符 n-gram**，不使用纯词边界匹配 | 词边界匹配对中文与含标点的技能名不安全 |
| C8 | `peerDependencies` 从 `"*"` 改为有界区间 `">=1.9.0 <2"` | 扩展依赖 pi 的可变提示词选项与事件语义，无界范围无法保证兼容 |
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
- **自定义 section 覆盖同名内建 section**：内建 `promptSections.skills` 先写入，随后 `for (const [name, content] of Object.entries(customSections)) promptSections[name] = content;` → `sections.skills = "X"` 会覆盖 pi 的原生技能块。自定义 section 内容被包成 `<skills>\n{X}\n</skills>`，与内建形态一致。
- **无读取工具则不渲染技能块**：`skillFileReadTool` 由 `declaredTools = selectedTools.filter(n => !hiddenTools.includes(n))` 推导：`read` → `"read"`；否则 `bash` → `"bash"`；否则若 `read`/`bash` 之一在 `selectedTools` 但被 hidden → `"indirect"`；否则 `undefined` → **完全没有 `skills` section**。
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
| 扩展包可用 import：`@earendil-works/pi-coding-agent`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@earendil-works/pi-tui`、`typebox`；这些包**必须**声明为 `peerDependencies: "*"` 且不得打进 `dependencies` | `docs/packages.md` |

### 1.4 mcode 的可迁移机制（已核对的转述）

来源：`MiniMax-AI/minimax-code` 源码解读与技术报告（arXiv 2612.13801）。

| 机制 | mcode 做法 | 本插件的取舍 |
|---|---|---|
| 目录格式 | `<available_skills>` 内 `- name: description`（Markdown 列表），描述被截断时降级为 `- name` | **保留 pi 的 XML `<skill>` 格式**，不引入第二套格式；降级形态为同标签少 `<description>` |
| 预算 | `min(floor(窗口 × 2%), 5000)` token，单条描述 ≤ 1024 码点，两个受保护技能保留完整描述 | 本插件用**固定档位数量**而非 token 预算（`defaultSkillCount`），预算模式留作后续议题（`ctx.model.contextWindow` 已可用） |
| 冻结窗口 | 每个压缩窗口内 `<available_skills>` 字节冻结，窗口内变更走**追加的用户消息通知**（140–296 token），新通知取代旧通知 | pi 的 section diff 是等价且更强的机制；本插件的"变更"由 section 补丁承载，**不需要追加通知** |
| 使用评分 | `useCount × 0.5^(天数/30)` 30 天半衰期；新技能有保护期 | 直接迁移 |
| 排序 | 受保护技能最前，其余按名字排序；超预算时从字母序靠后的开始丢弃 | 本插件改为「档位内按评分排序，评分同分按 firstSeenAt、再按名字」，保证确定性 |
| SKILL_REQUIRED 硬门控 | 未读技能对应工具直接报错 | 不适用（pi 无技能-工具绑定） |
| 首轮预载 | Agent 声明的技能首轮全文注入 | 不需要（`/skill:name` 已覆盖显式路径） |

---

## 2. 目标与非目标

### 2.1 目标

1. 把技能分为 **default** 与 **deferred** 两档：
   - **default**：pi 原生渲染（完整 name + description + location），渲染字节与 pi 未装插件时**完全一致**；
   - **deferred**：只给 name + location，不给 description，模型需要时通过 `skills_search` 工具按需检索。
2. 档位由三处决定：用户 pin（`/skills` 命令）、使用反馈环自动晋升（衰减评分）、保护期（新技能不会一上来就被埋掉）。
3. 提供**按需发现通道**：`skills_search` 工具对 deferred 技能的名称 + 描述做检索（frontmatter 精确触发词 + BM25 双层打分），返回 name / description / location，模型再用 `read` 加载全文。
4. 触发评估**按需执行**：只在模型调用 `skills_search` 时评估一次，不在每轮重算。
5. 不改动：pi 原生技能的加载方式（`read` 工具）、`/skill:name` 展开、slash 命令列表、`disable-model-invocation` 语义、pi 原生块的渲染字节。

### 2.2 非目标

- 不给 default 技能加描述预算（pi 现状全量渲染 default 子集，保持原样）。
- 不做技能-工具门控（pi 没有技能绑定工具的概念）。
- 不实现 mcode 式 token 预算降级（`renderMode` 只做两档切分；预算模式列为后续议题）。
- 不做自动描述推送（原 v1 的 availability-update 机制，见 C3）。
- 不做负反馈降权（见 C5）。
- 不改 pi 本体；全部能力以扩展实现。若未来 pi 原生支持两档目录，接管逻辑应能一键退役（配置开关）。

---

## 3. 总体架构

```
┌──────────────────────────────────────────────────────────────┐
│ pi 进程 (jiti 加载本包)                                        │
│                                                              │
│  session_start ── 读 store + config；重置 epoch 状态          │
│  session_compact ── 标记 epoch 边界（压缩后重算档位）          │
│                                                              │
│  before_agent_start                                            │
│    └─ Catalog ── 分类(default/deferred) + 渲染                │
│         ├─ separate（默认）:                                  │
│         │    opts.skills = default 子集                        │
│         │    opts.sections.pi_skills_deferred = deferred 块     │
│         └─ takeover（可选）:                                   │
│              opts.sections.skills = 合并块                     │
│                                                              │
│  tool_execution_end ── LoadTracker ── 技能文件读取 → useCount++ │
│                                                              │
│  registerTool("skills_search") ── BM25 + 触发词检索            │
│  registerCommand("skills")      ── 档位管理 UI / CLI           │
└──────────────────────────────────────────────────────────────┘
        │                                    │
  ~/.pi/agent/pi-skills-defer/      内存索引 (BM25 + 触发词)
    ├─ config.json
    └─ data.json
```

包结构（单包，纯 TypeScript，零运行时依赖）：

```
pi-skills-defer/
├── package.json          # pi.extensions: ["./src/index.ts"]
├── tsconfig.json
├── vitest.config.ts
├── README.md
├── CHANGELOG.md
├── src/
│   ├── index.ts          # 扩展入口：事件接线、工具注册、命令注册
│   ├── types.ts          # 共享类型
│   ├── config.ts         # 配置默认值 + 校验 + 合并
│   ├── store.ts          # data.json 读写（原子写）+ 评分
│   ├── catalog.ts        # 档位分类 + 指纹
│   ├── render.ts         # section 渲染（separate / takeover）
│   ├── apply.ts          # 把分类转成对 systemPromptOptions 的改动（纯函数）
│   ├── search.ts         # 分词 + BM25 + 触发词匹配
│   ├── tracker.ts        # 工具调用 → 技能使用识别
│   └── triggers.ts       # SKILL.md frontmatter 解析（triggers/aliases）
└── test/
    ├── catalog.test.ts
    ├── render.test.ts
    ├── search.test.ts
    ├── store.test.ts
    ├── tracker.test.ts
    ├── triggers.test.ts
    ├── config.test.ts
    ├── contract.test.ts  # 与真实 pi 的 section 构建器对照
    └── e2e.test.ts       # 经 pi 真实扩展加载器 + 事件生命周期
```

---

## 4. 核心设计

### 4.1 档位分类（epoch 边界时重算）

输入：`systemPromptOptions.skills`（权威全量）+ `data.json` 的 usage/pins + 配置。

判定（对每个 `disableModelInvocation !== true` 的技能）：

1. **用户 pin**：`pins[name] === "default"` → default；`pins[name] === "deferred"` → deferred。**永远胜出**。
2. **自动档**：按评分排序取前 `defaultSkillCount` 个 → default，其余 → deferred。
   - `score = max(decayedUsage, protectionBoost)`
   - `decayedUsage = useCount × 0.5^(距上次使用天数 / halfLifeDays)`，`useCount === 0` 时为 `0`
   - `protectionBoost = 1.0`，当 `useCount === 0` 且 `距首次发现天数 < protectionDays`；否则 `0`
   - 排序键：`score` 降序 → `firstSeenAtMs` 升序 → `name` 字典序升序（**完全确定性**）
   - `defaultSkillCount` 默认 8，可配；设为 `0` 表示全部 deferred，设为很大表示全部 default

**epoch 状态机**：档位不是每轮重算，而是在以下边界重算：

| 边界 | 触发 | 说明 |
|---|---|---|
| E1 | 扩展实例启动后的首次 `before_agent_start` | `session_start` 时拿不到技能列表（`systemPromptOptions` 只在 `before_agent_start` / 命令上下文可得） |
| E2 | `session_compact` 之后的下一次 `before_agent_start` | 压缩是天然的缓存 epoch 边界，此时重算不额外破坏缓存 |
| E3 | `/skills` 命令显式 pin / unpin | 用户显式变更，立即重算 |
| E4 | 技能集**结构性变更**（技能名集合与上次不同） | 防止长期保留过期路径；此时允许产生一次 section 补丁 |

epoch 之外，**渲染每轮都做**（输入是活的技能列表 + 固定的档位），但因为档位不变、列表不变，渲染出的字节不变 → pi 的 diff 不产生补丁。

### 4.2 渲染：两种模式

#### 模式 A：`separate`（默认）

- `systemPromptOptions.skills` 过滤为 **default 子集**（C2：这一步必须做，否则 pi 原生块仍含全部描述）。pi 自己渲染原生 `<skills>` section → **字节与 pi 单独渲染同一子集完全一致**。
- 额外写 `systemPromptOptions.sections.pi_skills_deferred`：
  ```
  <pi_skills_deferred>
  <available_skills>
    Some skills below are listed by name only: their descriptions are withheld until the task looks relevant. Use the skills_search tool to see what a name does, then use the read tool to load its file.

    <skill>
      <name>pdf-tools</name>
      <location>/home/u/.pi/skills/pdf-tools/SKILL.md</location>
    </skill>
  </available_skills>
  </pi_skills_deferred>
  ```
- **约束**：
  - section 键必须命名空间化（`pi_skills_deferred`），避免与其它扩展冲突；
  - 若 pi 本身不会渲染 `skills` section（无 `read`/`bash` 读取工具），则**不写** deferred section——技能不可加载时列出它们没有意义；
  - 若 `systemPromptOptions.sections.skills` 已被其它扩展预先设置，**不碰它**（不假设那是 pi 生成的），只在旁边追加 deferred section；
  - deferred 为空时**完全不修改任何选项**（no-op，见 §8 契约测试 1）。

#### 模式 B：`takeover`（可选，配置 `renderMode: "takeover"`）

单块合并渲染，满足"deferred 与 default 出现在同一 `<available_skills>` 块内"的需求。

- 取 `formatSkillsForPrompt(defaultSkills, fileReadTool).trim()` 作为原生基底；
- 校验锚点：`<available_skills>` 与 `</available_skills>` **各恰好出现一次**，且原生三行引导语形态符合预期；任一不符 → **fail-open**，退回模式 A 并打一次性 warning；
- 合并：在 `</available_skills>` 之前插入 deferred 的 name-only 条目（同样的 `<skill>` 标签，少 `<description>`）；
- 引导语**只加不改**：pi 原生三行原样保留，name-only 说明作为 `<available_skills>` 内的第一行。

**取舍**：模式 B 依赖 pi 输出文本的锚点稳定性，pi 升级改了格式就会失配；失配时 fail-open 到模式 A，代价只是"两个块"而非"技能消失"。

### 4.3 `skills_search` 工具（按需发现通道）

注册 `skills_search`（`exposure: "direct"`，`defaultActive` 默认 true，`promptSnippet` 让它出现在 `<tools>` 的一行摘要里）。

| 参数 | 类型 | 说明 |
|---|---|---|
| `query` | string | 自然语言描述的技能需求（如 "extract tables from a pdf"） |
| `limit` | number? | 返回条数，默认 3，上限 8 |

行为：
1. 仅检索 **deferred** 技能（default 技能的描述已在目录里，无需重复检索）。
2. 打分：BM25(查询, 名称 + 描述) 归一化后融合 frontmatter 触发词命中分（§4.4）。
3. 返回 `name` / `description` / `location`，按分降序。
4. 无命中时返回明确说明（不是空数组），并提示可放宽措辞。
5. 结果落在 tool result 里 → 有界、随对话自然淘汰，不污染系统前缀。

模型侧的完整链路：`skills_search` 拿到 name+location → `read` 读 `SKILL.md` → 按技能说明执行。**与 pi 原生的"用 read 加载技能"心智模型一致**。

### 4.4 触发词索引与检索

**索引内容**（内存，随会话重建）：
- 每个 deferred 技能一条文档：`name` + `description` + frontmatter `triggers`/`aliases`（`triggers.ts` 自行解析 `SKILL.md`，因为 pi 丢弃了这些字段；YAML 解析失败静默跳过）。

**分词**（`search.ts`，零依赖）：
- 归一化：小写化、全角转半角、去除标点；
- ASCII：按非字母数字切词，长度 ≥ 2 保留；`c`/`r` 等单字母只有在原词是大写驼峰时才保留（如 `Pi`、`PDF`）；
- CJK：字符 **bigram**（相邻两字）+ 单字（长度 ≥ 2 的词）；
- 停用词表（英文常见词 + 中文常见虚词）小而固定。

**双层打分**：

| 层 | 规则 | 作用 |
|---|---|---|
| L1 精确触发 | 查询归一化后**以完整词边界**包含该技能的任一 trigger/alias 归一化短语 | 融合分直接置 `1.0`，无条件入选 |
| L1 技能名 | 查询归一化后以完整词边界包含技能名 | 融合分抬到 `0.9` |
| L2 相关性 | 见下 | 提供基础相关性 |

**L2 的计算**（自实现，零依赖）：

- 文档 = 技能名 + 描述 + 触发词，分词后建倒排；
- `idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))`，**只对语料中存在的查询词求和**（语料外的词不参与，否则会无端压低覆盖率）；
- `coverage = 已命中词的 idf 之和 / 全部查询词的 idf 之和`（语料内的词）；
- 词项饱和用 BM25 的 tf 分量（含长度归一化）：`sat(t) = f / (f + k1 * (1 - b + b * |d| / avgdl))`，`k1 = 1.2`、`b = 0.75`；
- `L2 = coverage × (0.5 + 0.5 × mean(sat))`，落在 (0, 1]。

融合分 = `max(L2, L1 命中分)`。阈值 `triggerThreshold`（默认 0.6）—— **宁缺毋滥**，但 L1 命中无条件入选。

**词边界**：ASCII 短语必须落在词边界上，所以触发词 `go` 不会匹配 `goal`；CJK 没有词边界，按子串匹配。

**评估时机**（按需，非每轮重算）：

评估只发生在 `skills_search` 被调用时，一次调用一次评估。查询文本 = 工具参数 `query`（截断到 `queryMaxChars`，默认 2000）。模型不调用工具就不产生任何检索开销，索引在会话内按 epoch 惰性构建。

> **L1 在工具形态下的作用**：原 v1 中 L1 用于"主动推送"；在工具形态下 L1 只影响检索排序与阈值判定。`/skill:name` 展开仍走 pi 原生路径，模型显式点名时不需要检索。

### 4.5 使用统计与晋升

**识别**：`tool_result` 事件中，`toolName === "read"` 且 `input.path` 命中某技能的 `filePath`（或其 `baseDir` 下的文件）→ 该技能 `useCount++`、`lastUsedAtMs = now`。`tool_result` 携带调用参数且只对真正执行的调用触发：被 block 的 read 不计入，**`isError` 为真的失败 read 也不计入**。

**显式点名**：`before_agent_start` 里，若 `messageType === "user"` 且 `event.prompt` 能被 pi 导出的 `parseSkillBlock` 解析，说明 pi 已把 `/skill:<name>` 展开成技能块 → 该技能 `useCount++`。用展开后的块而不是原始文本，是因为它只会在技能**真的存在**时出现（不存在的技能名 pi 不会展开，也就不会被计入）。

> `input` 事件在 pi 展开技能命令之前触发，原始文本里的 `/skill:` 名字可能不存在，所以不用它做统计。

**持久化**：`agent_settled`（最终边界，`agent_end` 不代表结束）+ `session_shutdown` 兜底。原子写（临时文件 + `rename`）。写之前**重新读盘并合并**，避免并发的第二个 pi 会话被整体覆盖：计数取较大值、`firstSeenAtMs` 取较小值、pin 以本地为准。

**持久化时机**：`agent_settled`（最终边界，`agent_end` 不代表结束）+ `session_shutdown` 兜底。原子写（临时文件 + `rename`）。

**晋升**：下一 epoch 边界按 §4.1 重算。**同一次会话内不自动晋升**——这是刻意的：档位一变就会改 section 字节 → 破坏前缀缓存。

### 4.6 `/skills` 命令

`pi.registerCommand("skills", …)`（pi 的技能命令是 `/skill:` 单数，无冲突）。

TUI（`ctx.hasUI`）：
- 一级选择：技能列表，每项格式 `name — [default|deferred] · 评分 1.23 · pin`；
- 二级选择：该技能的操作项 —— `Pin to default` / `Pin to deferred` / `Clear pin (auto)` / `Show description`；
- 顶部信息行：default / deferred 计数。

非 UI（`ctx.hasUI === false`，print / JSON 模式）：退化为命令行子命令 `list` / `pin <name>` / `defer <name>` / `unpin <name>` / `show <name>`，输出纯文本。

**输出通道**：TUI 与 RPC 模式用 `ctx.ui.notify`；pi 不注入 UI 上下文的模式（print 与 JSON）里 notify 落空，命令改为直接写 **stderr**——print 模式的 stdout 是答案通道，JSON 模式的 stdout 是事件流，两者都不能被插件占用。

> **证据状态**：print 模式已在真实运行中观察到（`/skills list` 无输出 → 修复后输出到 stderr），并有 `test/command.test.ts` 固化为单元测试（有 UI → notify；无 UI → stderr；两种情况都不写 stdout）；JSON 模式走的是同一条代码路径，但**尚未单独跑过真实运行**。

命令上下文可用 `ctx.getSystemPromptOptions()` 取到权威技能列表（`ExtensionCommandContext` 专有），无需依赖 `before_agent_start` 跑过。

**此命令只改档位，不改 pi 自身的 `/skill:` 命令列表**（后者来自 resource loader，保持原样）。

### 4.7 持久化与配置

**数据目录**：`join(getAgentDir(), "pi-skills-defer", "data.json")` —— 放在 agent 目录而非包目录，npm 更新不会覆盖；`getAgentDir()` 尊重 `--agent-dir` / `PI_CODING_AGENT_DIR`。

`data.json`：
```json
{
  "version": 1,
  "usage": { "pdf-tools": { "useCount": 3, "lastUsedAtMs": 1733900000000, "firstSeenAtMs": 1733000000000 } },
  "pins": { "pdf-tools": { "tier": "default", "updatedAtMs": 1733900000000 } }
}
```

`pins` 的值带时间戳；`"tier": null` 是**墓碑**（显式取消 pin）。两个字段都是为**并发合并**服务的（见下）。

**并发写入**：会话内只记录**待提交的增量**（使用次数 +1、`firstSeenAt` 时间戳、pin 变更），刷盘时：

1. 取得**排他文件锁**（`open(path, "wx")` 原子创建；`read → apply → write` 全程在锁内，否则跨进程仍会丢更新）；
2. 重新读盘（拿到别的会话刚写的最新状态）；
3. 把增量**应用**上去：使用次数**相加**（不是取最大值——两个会话各记一次，结果必须是 +2）、`lastUsedAtMs` 取新、`firstSeenAtMs` 取旧；
4. 原子写回，释放锁。

pin 按 `updatedAtMs` **后写覆盖**；取消 pin 写墓碑（`tier: null`），所以旧会话的滞后 pin 不会把新会话取消掉的 pin 复活。相同毫秒内的冲突由刷盘顺序决定（锁保证了顺序），跨机器时钟偏差未处理。

> 锁文件超过 10 秒视为残留（持有者已崩溃）并清除；获取锁最多等 5 秒。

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
  "queryMaxChars": 2000
}
```

会话内状态（索引、epoch 计数器、档位快照）纯内存，不持久化。

---

## 5. 事件接线表

| 事件 | 用途 |
|---|---|
| `session_start` | 读 `config.json` / `data.json`；重置 epoch 状态与索引缓存；`reason === "reload"` 时同样重置 |
| `before_agent_start` | 判定 epoch 边界 → 必要时重算档位；过滤 `opts.skills`；写 `opts.sections.pi_skills_deferred`（或 takeover 块）；识别 `/skill:` 展开的技能块 |
| `session_compact` | 标记 epoch 边界（E2），下一轮重算档位 |
| `tool_result` | 识别技能文件读取 → useCount++（`tool_result` 携带 `input`，且只对真正执行且未失败的调用触发） |
| `agent_settled` | 持久化 usage / pins（原子写） |
| `session_shutdown` | 兜底刷盘；清理内存索引 |

---

## 6. 边界与风险

1. **pi 渲染格式漂移**（仅影响 `takeover`）：严格锚点校验 + fail-open 到 `separate` + 一次性 warning。`separate`（默认）不受影响。
2. **`forceSystemPrompt` 冲突**：其它扩展整段替换系统提示词时 section 全部失效。检测到 `systemPromptOptions.forceSystemPrompt !== undefined` → 打一次性 warning 并跳过本轮所有渲染。
3. **多扩展同改 section**：文档顺序即 handler 顺序，后写覆盖先写。本插件只在 `sections.pi_skills_deferred` 这个命名空间键上写，不碰 `sections.skills`（separate 模式），降低踩踏面。
   > **前提（已核对 pi 1.9.1 源码）**：`before_agent_start` 拿到的是 `normalizeBuildSystemPromptOptions(this._baseSystemPromptOptions)` 的**新拷贝**，而 `_baseSystemPromptOptions` 由 `_rebuildSystemPrompt()` 重建时**不带 `sections` 字段** → `normalizeBuildSystemPromptOptions` 给出 `sections: {}`。因此 `before_agent_start` 时 `sections.skills` 只可能来自**同一批次里更早的 handler**。takeover 模式据此只写“空位”，且**永不删除**已有的 `sections.skills`（不是自己的就不碰）；`pi_skills_deferred` 则是本插件命名空间下的自有键，可写可删。
4. **`sections.skills` 被他人预置**：separate 模式不碰它；takeover 模式检测到已存在则 fail-open。
5. **压缩（compaction）**：pi 的 section diff 与压缩无关——压缩后下一轮重新 diff，字节相同则不产生补丁。`session_compact` 触发 epoch 重算，可能产生一次补丁（此时缓存本已失效，代价为零）。
6. **技能文件在会话中途变化**：需 `/reload` → 扩展实例重建 → 新 epoch → 新分类。
7. **`disable-model-invocation`**：全程排除，不出现在任一目录中，也不参与档位分配（但仍统计使用）。
8. **name 碰撞**：pi 加载时已去重（先到先得 + 诊断），插件直接用权威列表。
9. **无读取工具**：`read`/`bash` 都不在激活工具里时，pi 不渲染技能块，本插件也不写 deferred 块。
10. **BM25 误召回**：false positive 只浪费一次工具调用；false negative 才是真问题 → 缓解手段：名称始终可见（模型可凭直觉点名）、`/skills show <name>` 逃生口、阈值偏保守 + L1 触发词兜底。

---

## 7. 里程碑与测试策略

**测试先行**：每个纯逻辑模块先写 vitest 用例（红），再实现（绿）。测试运行器 vitest，包管理器 **bun**（`bun install` / `bun run test`）。

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M1** | `types` / `config` / `store` / `catalog` / `render` / `tracker` / `search` 全部纯模块 + 单元测试；`index.ts` 接线（只做 separate 模式的档位切换 + `skills_search` 工具 + `/skills` 命令） | 单元测试全绿；契约测试（§8）1–4 通过 |
| **M2** | 真实 pi 内端到端验证：section 补丁行为、工具可用性、命令行为、缓存前缀不变 | §8 契约测试 5–9 通过；`/reload` 热生效 |
| **M3** | `takeover` 兼容模式、README、CHANGELOG、pi 版本适配声明、npm 发布 | §8 契约测试 10 通过 |

---

## 8. 契约测试清单

> 原则：**对照式**测试才算证据。禁止"自己调用的 helper 与自己比较"这种同义反复（v1 的快照测试若与 `formatSkillsForPrompt` 自比则无效——必须与**未修改的 pi 真实提示词**比对）。
>
> 注：v1 清单里的第 6–8 项针对的是已废弃的"自动 availability-update 通知"机制（C3），随之作废；取而代之的是工具链路的契约。

| # | 测试 | 通过标准 | 状态 | 归属 |
|---|---|---|---|---|
| 1 | **no-defer no-op** | 无 deferred 技能时，`systemPromptOptions` 的 `skills` 与 `sections` 逐字节不变 | ✅ | `apply.test.ts` |
| 2 | **separate 渲染** | default 条目的原生块与 pi 单独渲染同一子集逐字节一致；deferred 条目**不含** description | ✅ | `contract.test.ts` |
| 3 | **工具模式矩阵** | `read` / `bash` / hidden→`indirect` / 无读取工具，四种下 section 的有无与引导语形态均与 pi 原生一致 | ✅ | `contract.test.ts` |
| 4 | **已有 `sections.skills`** | 其它扩展已占用 `sections.skills` 时，takeover 不覆盖它，降级到 separate 并 warning | ✅ | `apply.test.ts` |
| 5 | **字节稳定** | 同一输入两次运行产出的 section 逐字节相同 → pi 的 diff 无补丁 | ✅ | `contract.test.ts` / `e2e.test.ts` |
| 6 | **包契约** | jiti 能加载发布的 TypeScript，manifest 指向真实入口 | ✅ | `e2e.test.ts` |
| 7 | **工具可用性** | `skills_search` 能命中 deferred 技能并返回 name/description/location；无命中时给出明确说明 | ✅ | `e2e.test.ts` |
| 8 | **使用统计** | 读取技能文件后 `data.json` 记录 useCount | ✅ | `e2e.test.ts` |
| 9 | **epoch 边界** | pin 变更、压缩、会话切换各自产生预期的单次变更；模型切换不改变 skills section | ⏳ 待补 | — |
| 10 | **实际请求捕获** | 用 `before_provider_request` 抓真实 provider payload：系统前缀不变，工具结果只出现在尾部 | ⏳ 待补（需重建为本地 stub provider，见 §9 待办 6） | — |
| 11 | **takeover 失配** | 锚点缺失/重复时 fail-open 到 `separate` 并 warning；不丢技能 | ✅（渲染层）/ ⏳ 运行时 | `render.test.ts` |

### 8.1 行为测试的设计要求（尚未实现）

行为测试要验证的是**真实 pi 发给模型的请求体**，而不是本插件自己的返回值；因此它必须与契约测试并存。以下要求来自对第一版实现的自审与外部评审：

- **默认不得依赖真实凭据与外网**：用本地 HTTP server 冒充 `anthropic-messages` provider，确定性返回普通回答、`skills_search` 工具调用与 `read` 工具调用；真实 provider（如 `cc-switch-mini-max`）只作为显式 opt-in 的冒烟测试。
- **隔离必须完整**：`PI_CODING_AGENT_DIR` 只覆盖 agent 目录，pi 还会发现 `~/.agents/skills`；因此 `HOME` 与 `XDG_*` 都要重定向，并且父进程的 `PI_*` 变量不得继承。
- **不得自比**：每次 CLI 调用用独立的捕获文件，否则“两次运行字节一致”的断言会拿第一次的记录与第一次比较，恒真。
- **断言对象是字节**：`system` / `tools` / 消息前缀必须逐字节比对，不能先把 block 拼接成字符串再比。

---

## 9. 实现状态

**已完成**：包结构、全部纯模块与单元测试、`index.ts` 接线、契约测试、经 pi 真实扩展加载器与事件生命周期的端到端测试、多进程并发测试、锁的确定性测试、干净安装的打包测试。测试 **156 项全绿**，`tsc --noEmit` 无错误。

模块清单：`types` / `config` / `store` / `lock` / `catalog` / `render` / `takeover` / `apply` / `search` / `tracker` / `triggers` / `command` / `index`。

**待办**：

1. npm 发布（`npm publish`），确认 `pi install npm:pi-skills-defer` 可用。
2. `/reload` 热生效的人工验证。
3. takeover 模式的运行时失配路径：渲染层已有单元测试，运行时降级尚未人为触发。
4. 检索命中率指标（无计数器实现）。
5. epoch 边界矩阵（pin 变更、压缩、会话切换）的自动化测试——行为已实现，尚无覆盖。
6. **行为测试套件重建**：第一版（真实 provider + 复制本机 `models.json`）已撤回——它依赖真实凭据与外网，且“字节稳定”用例因捕获文件跨调用追加而变成自比。重建方案见 §8.1：默认用本地 stub provider，`cc-switch-mini-max` 保留为显式 opt-in 的冒烟测试。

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
| 24 | `/skills` 命令在 **print / JSON 模式下完全静默**。设计假设“无 UI 时退化为命令行输出”，但 pi 在非交互模式下根本不注入 UI 上下文（`bindings.uiContext` 为 `undefined`），`ctx.ui.notify` 落到空实现；`ctx.hasUI` 只在 TUI 与 RPC 模式为真 | 新增 `emit()`：`ctx.hasUI` 为真时用 `ctx.ui.notify`，否则直接写 **stderr**（print 模式的 stdout 是答案通道，JSON 模式的 stdout 是事件流，两者都不能污染）。**此修正保留**，它是产品行为修复，不属于被撤回的测试脚手架；并补 `test/command.test.ts` 固化“有 UI → notify / 无 UI → stderr / 不写 stdout”。print 模式已有真实运行证据，JSON 模式走同一代码路径但尚未单独实跑 |
| 25 | 行为测试的**隔离并不完整**：`PI_CODING_AGENT_DIR` 只覆盖 agent 目录，pi 仍会从 `~/.agents/skills` 发现技能（用户的真实技能混进了被测目录） | 已写入 §8.1 作为重建时的硬要求：`HOME` 与 `XDG_*` 一并重定向，父进程的 `PI_*` 变量不得继承 |

> **方法论**：第 24 条属于“**假设宿主行为**”而非“实现写错”。凡是结论依赖 pi 具体运行模式的断言，都必须放到真实 CLI 里跑一次——单测里的 mock 会把错误假设一起固化下来。
>
> 另一条教训：第 25 条与撤回理由指向同一个问题——**测试装置自身必须先被审视**。一个会自比的断言比没有断言更危险，它会让绿色的测试报告掩盖未覆盖的行为。
