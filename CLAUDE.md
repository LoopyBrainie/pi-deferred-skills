# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

`pi-skills-defer` 是 pi（`@earendil-works/pi-coding-agent`）的扩展包：把技能目录切成两档——**default** 保留完整描述、由 pi 原生渲染（字节与 pi 单独渲染同一子集完全一致）；**deferred** 只列 name + location。每次 user 消息会在 `before_agent_start` 触发一次 `<system-availability-update>` 自动推送（最多 `updateFullSkillCount` 条完整描述，其余命中的 name-only；完整描述与 name-only 均去重），同时模型仍可用 `skills_search` 工具按需查描述，再用普通 `read` 工具加载。另提供 `/skills` 命令（无参数为交互管理器或未就绪引导，子命令 `list` / `pin` / `auto` / `defer` / `show` / `setting` / `reset`；`setting` 暴露全部 14 个可设置配置字段，`reset` 批量重置当前可见技能的 pin）。用户视角的 pin 有三类：`default` / `auto` / `deferred`；`newSkillDefaultPin` 配置新技能默认策略，缺策略或存在未 pin 可见技能时插件完全 passthrough，直到通过 `/skills` 完成设置并 `/reload`。宿主提供的 pi 相关包与 `typebox` 均在 `peerDependencies` 声明为 `"*"`（dev 固定 1.9.1）。全部宿主行为结论对照 pi 1.9.0 / 1.9.1 / 1.10.0 源码核验。

**权威设计文档：`pi-skills-defer-设计.md`**。§1 是已核验的 pi 宿主行为事实，§5 事件接线表，§8 契约测试清单，§8.1 行为测试要求（已实现），§9 实现状态与待办，§10 评审修正记录（第一至第十四轮）。实现或测试变更须同步该文档；涉及 pi 行为的断言以 §1 的源码核验为准，不凭记忆。

## 常用命令

包管理器是 **bun**（npm 只用于最终发布）。**没有构建步骤**：`main` / `exports` / `pi.extensions` 都直接指向 `./src/index.ts`，pi 用 jiti 加载 TypeScript 源码；因此 import 必须带 `.ts` 扩展名（`allowImportingTsExtensions`），也不要把 pi 相关包放进 `dependencies`（必须是 `peerDependencies`）。

```bash
bun install
bun run test                              # vitest run，全量
bun run test test/search.test.ts          # 单个文件
bun run test test/search.test.ts -t "用例名"  # 单个用例
bun run test:watch
bun run typecheck                         # tsc --noEmit
bun pm pack                               # 发布 tarball（packaging 测试也会调用）
```

类型检查的权威依据是 `tsc --noEmit` 的退出码。本机 pi-lens 的 TypeScript LSP 是 vtsls（push-only）：有问题的文件能确认，**干净的文件永远报 inconclusive / timed out**，不要把它当作失败证据。

## 架构

`src/index.ts` 是**唯一的有状态编排器**（事件接线、内存 store、待提交 delta、串行 flush 队列、epoch 标记、索引缓存）；其余模块无会话级长生命周期状态（`store.ts` / `lock.ts` 含文件 I/O，`atomic.ts` 只有进程内临时文件计数），可独立单测。

一轮的数据流（`before_agent_start`）：
`options.skills` → `catalog.classify`（档位）→ `apply.applyCatalog`（纯函数决定 sections 与过滤名单）→ index 回写 `options.skills` / `options.sections` → 推送评估（仅 user、非 `/skill:` 块；`ensureSearchIndex` + `pipeline.cleanAndSplitPrompt` + `semanticRuntime.evaluate`（`semanticEnabled` 时）+ `pipeline.buildTriggerCandidates`（内部合并词法/语义并排序）+ `buildSessionProjection()` 去重 + `selectTieredAvailabilityUpdate` + `renderAvailabilityUpdate`，整段 try/catch）→ 返回 `custom` 更新消息。请求构造期 `context_with_system` 按模型能力把自有 `customType` 消息原地映射为 `role: "system"`。

模块按关注点分组：

- **档位决策**：`catalog.ts`（`classify` 确定性分档、`skillSetFingerprint` 结构变更检测、`unpinnedSkills` / `isCatalogReady` 就绪判定）、`store.ts` 的评分（`scoreOf` = max(半衰期衰减分, 新技能保护加分)）。
- **提示词应用与渲染**：`apply.ts`（纯决策，含所有 fail-open 分支）、`render.ts`（separate 块、共享 `renderSkillEntry`、`renderAvailabilityUpdate`、`resolveFileReadTool` 镜像 pi 的 read/bash/indirect 推导、XML 转义）、`takeover.ts`（合并块，复用 pi 公开导出的 `formatSkillsForPrompt` 与共享 `renderSkillEntry`）。
- **按需发现与自动更新**：`search.ts`（IDF 覆盖率 × BM25 词项饱和，k1=1.2、b=0.75；ASCII 词干化/停用词，CJK 字符二元组；L1 精确触发词/技能名在分词与阈值门控前评估，trigger 1.0 / name 0.9 无条件入选；`searchSkillsDetailed` 暴露来源 `l1`/`l2`）、`triggers.ts`（重读 SKILL.md 拿 `triggers`/`aliases`——pi 的 Skill 对象只保留 6 个字段，其余 frontmatter 被丢弃）、`pipeline.ts`（纯函数：清洗与子句切分、逐子句 L1 + joined query L2 合并、语义 top-1 准入与 margin、来源分层排序）、`semantic.ts`（紧凑 WordPiece、manifest/safetensors 校验、int8 原型索引与 cosine 检索、分块异步哈希、异步加载/超时/熔断与晚到恢复运行时）、`update.ts`（`AVAILABILITY_UPDATE_TYPE`、`AVAILABILITY_SYSTEM_UPGRADE_APIS`、`collectSentSkills`、`selectTieredAvailabilityUpdate`、`upgradeAvailabilityMessages`、`supportsSystemUpgrade`，零 I/O 纯函数）。
- **独立模型包**：`model-package/`（`pi-skills-defer-model`，optionalDependency；`manifest.json` 锁定 blink-multilingual-64M-int8 固定 revision 与文件大小/哈希；`scripts/prepare-assets.mjs` 零第三方依赖地从 Hugging Face 下载并编译 `vocab.bin`；资产不提交仓库，容器构建时生成到 `/opt/pi-skills-defer-model`）。
- **使用反馈**：`tracker.ts`（只认 `read`：SKILL.md 本身或 baseDir 下的文件；按 `ctx.cwd` 解析相对路径、`~`/`@`/Unicode 空格，并用 `realpathSync` 与 `path.relative` 规范化归属）；`index.ts` 中显式 `/skill:name` 用 pi 导出的 `parseSkillBlock` 识别展开块。
- **持久化**：`store.ts`（增量合并、原子写、fail-soft 读）+ `lock.ts`（跨进程锁，同目录临时文件 + `linkSync` 原子发布，损坏锁按 mtime 宽限与重读字节清理）+ `atomic.ts`（`writeFileAtomic`，被 `writeStore` 与配置写回共用）。
- **交互与配置**：`config-schema.ts`（`DEFAULT_CONFIG`、14 个可设置字段的元数据与 `ConfigPatch`，零 I/O 单一真源）、`settings.ts`（严格解析/范围校验、跨字段规划 `planConfigUpdate`、不动点、pending/显示格式化，零 I/O）、`settings-ui.ts`（TUI `SettingsList` 设置页与 RPC 循环菜单、提交与回滚）、`config.ts`（fail-soft 解析 + `readConfigFile` 判别联合视图 + 基于最新磁盘重规划的 `writeConfigFields` 原子写回）、`command.ts`（`/skills` 子命令路由、`setting` 四形态与 `reset`、`emit()` 输出通道选择）、`guide.ts`（`planSetup` / `runSetupFlow` / 未就绪指引 / 共享 `overflowWarning`）、`skills-ui.ts`（TUI 自定义列表与 RPC 菜单）。工厂函数里一次性读取；`enabled:false` 时不注册 `skills_search` 与 `context_with_system`，但 `/skills setting` 仍放行。

### 必须守住的不变量

1. **缓存 epoch**：档位只在 epoch 边界重算（`session_start`、`session_compact`、pin 变更、技能集 fingerprint 变化），不逐轮重算。`classify` 完全确定（score 降序 → firstSeenAt 升序 → name 升序），保证 section 字节稳定 → pi 的 `diffSystemPromptSections` 无补丁 → 前缀缓存不失效。**技能过滤永远按 `deferredNames` 执行，与 section 字节是否变化解耦**（评审 #2 的教训）。
2. **section 归属**：separate 只写自有命名空间键 `pi_skills_deferred`（可写可删）；takeover 只在 `sections.skills` **为空位**时写入，**永不删除**别人的 skills section（内容相等 ≠ 内容归属，评审 #16）。`forceSystemPrompt` 存在 → 整体跳过；无 read/bash 读取工具 → 不渲染（镜像 pi：此时 pi 根本不渲染技能块）。takeover 对 pi 渲染器输出做严格头部与锚点校验（对应 reader 的三行引导语 + 空行 + `<available_skills>`），失配/异常一律 fail-open 到 separate + 一次性 warning；整个 takeover 模块**惰性 import**，pi 渲染器导出的变化不能影响 separate 模式。
3. **并发持久化**：内存 store + 待提交 `StoreDelta`（usage 存**增量**而非绝对值）。刷盘 = detach delta → `withFileLock`（**锁必须在读之前拿**）→ `readStore` 最新盘上状态 → `applyDelta`（计数相加、时间戳取极值、pin 按 `updatedAtMs` 后写覆盖）→ `writeStore`（temp + rename 原子写）。pin 值只有 `default` / `auto` / `deferred` 三种，**没有 tombstone**：非法或缺失条目在读取时丢弃，该技能视为未处理。配置写回是独立原子写、不加跨进程锁（最后写入为准），且保留未知字段、拒绝覆盖损坏或版本不符的 `config.json`。进程内 `flushQueue` 串行化；写盘期间的新增量写完后叠回本地视图；失败时合回队列重试。锁通过同目录临时文件 + `linkSync` 原子发布（不出现空内容窗口），记录 pid + 唯一 token，用 `kill(pid,0)` 判活（慢持有者不算陈旧；pid ≤ 0 视为无效），清理前重读并比对同一把锁的原始字节，释放前比对 token；损坏/不可解析锁仅在 mtime 超过 1 秒宽限且重读字节未变后清理。
4. **使用计数**：只统计成功的 `tool_result`（先判 `isError`；该事件携带 `input` 且只对真正执行的调用触发）。失败的 read 不计入。路径按 `ctx.cwd` 解析为绝对路径并做 `realpathSync` 规范化，再以相等或 `path.relative` 判定归属。
5. **输出通道**：诊断与非 UI 模式的命令输出一律走 **stderr**，绝不写 stdout（print 模式的 stdout 是答案通道，JSON 模式是事件流）。`ctx.hasUI` 只在 TUI 与 RPC 模式为真；print/JSON/RPC 三种模式均由 `test/behavior/run-behavior.mjs` 的真实 CLI 行为测试覆盖。
6. **fail-soft**：config / store 读取失败、格式损坏、版本不符一律回退默认值或空 store，绝不因自身簿记损坏而破坏会话；但**持久化失败必须上报**（`flushStore` 抛出，`/skills pin` 提示 "The pin was not saved"、`/skills setting` 提示 "The setting was not saved"，评审 #20）。
7. **就绪与 passthrough**：`isCatalogReady = enabled && newSkillDefaultPin !== null && 全部可见技能有合法 pin`。未就绪时实例锁存 `sessionPassthrough`，事件路径不改 skills/sections、不写 delta；`session_start` 重置每会话提示标记但不解除锁存；命令写入更新实例级 `effectivePolicy` 并提示 `/reload`，运行时激活由 `/reload` 新建实例完成。`skills_search` 仅在工厂期 `enabled && newSkillDefaultPin !== null` 时注册（缺策略时不注册）；已注册实例进入 passthrough 时工具保持暴露但返回空命中。`enabled:false` 时事件路径完全静默，`/skills` 仅放行 `setting`（其余子命令含 `reset` 与无参数入口返回 disabled warning）；`updateConfig` 在 `newSkillDefaultPin` 写成功时更新 `effectivePolicy` 并统一调用 `markIncompleteNotified()`。所有配置写入经 `config.writeConfigFields`：入口做白名单/值校验，同步读盘后基于最新 `resolveConfig` 重新 `planConfigUpdate` 再原子写回，保留未知字段、拒绝覆盖损坏或版本不符；设置页用 `readConfigFile` 的 `ok/missing/error` 判别联合，`error` 不带 config，损坏/版本错误 `repair:true` 附加修复指引，权限/IO 错误 `repair:false` 不附加。pending 对比基准是工厂期原始 `config`（`getRunningConfig`），不是 `effectivePolicy`。
8. **列表与状态读取**：`setPins` / `updateConfig` 会替换模块级 store 或 effective policy，命令与 UI 状态必须通过 getter（`getStore` / `getConfig` / `getSavedConfigView` / `getRunningConfig` / `getClassification` / `getRows`）读取最新值；`/skills setting` 的 TUI 设置页用 `SettingsList` 平铺 14 项（搜索只匹配键名、`currentValue` 保持规范显示、pending 只进 `description` 并原地更新）、子菜单 `Input` 按最新 `currentSaved` 预填，写失败以提交前的值 `updateValue` 回滚并 `invalidate` + `requestRender`；RPC 用 `select`/`input` 循环（数值项 placeholder 传当前值、空串/取消返回字段列表、`modelDir` 两步选择）；TUI 列表只在就绪且非 passthrough 时展示，filter 按 pin 值精确匹配且不重排，搜索使用 `pi-tui` 的 `fuzzyFilter`，空查询恢复发现顺序。
9. **自动 availability-update 推送**：只在 `before_agent_start` 且 `messageType === "user"` 时评估（`forceSystemPrompt`、无 reader、空白查询、名字存在于当前技能目录的 `/skill:` 块整轮跳过）；去重集合每轮从 `ctx.sessionManager.buildSessionProjection().entries` 重建（跳过 `messages.length === 0`；读取自有 `custom_message` 的 `details.full`/`details.nameOnly` 与成功 `skills_search` 的 `details.hits`；`context_edit` 非空替换仍按原元数据计数）。`selectTieredAvailabilityUpdate` 先排除 `sentFull`，词法条目优先填满 `updateFullSkillCount`（语义最多补位 1 条），其余进入 name-only（按 `sentNameOnly` 过滤）；已列 name-only 可升级为完整描述。消息 `customType` 为 `pi-skills-defer-availability`、`display: false`、`details: { full, nameOnly }`；notice 为块内首行裸文本、无 `<notice>` 标签、不提 deferred；完整条目在前、name-only 在后；不截断 description。推送评估整段 try/catch，失败调用 `warnOnceByKey("availability-update-failed", ...)` 每会话最多一次（`warnOnce` 保留不变，`session_start` 只删该键），不影响已完成的 `applyCatalog`。
10. **请求期 system 角色映射**：`context_with_system` 仅在 `config.enabled` 时注册，把 `role === "custom"`、`customType === AVAILABILITY_UPDATE_TYPE`、字符串 content 的消息按原索引替换为 `{ role: "system", content, timestamp }`；条件为 `supportsSystemUpgrade(ctx.model)`（`compat.supportsMidConvoSystemMessages === true` 且 `api` ∈ 初始白名单 `openai-completions` / `openai-responses`；`anthropic-messages` 待后续变更）。无匹配/不满足返回 `undefined`；不触碰首条 system、其它 custom、section 与 epoch；**passthrough 下仍映射历史自有 `custom_message`**（显式缓存例外）。
11. **并行触发流水线与语义补漏**：清洗后按 `\n、,，;；` 最多拆 8 个子句（各 ≤128 code points；空白压缩、去重在截断前）；L1 逐子句评估，L2 在清洗后的 joined query 上运行（保持抗稀释；实测逐子句 L2 会让 #10 的泛化子句误触发，违反门禁）；语义逐子句 top-1，`sim >= semanticThreshold`，存在 top-2 时统一要求 `top1 - top2 >= 0.05`（无高置信豁免），词法池已有技能被排除且 top-1 在池中不顺延，零向量/全 `[UNK]` 跳过；生产与评测共用 `buildTriggerCandidates`。来源排序 `l1(0) > l2(1) > semantic(2)`；词法先占满 `updateFullSkillCount`，仅词法未满时允许最多 1 条语义补位 full，其余 name-only；去重/升级规则不变。语义开关 `semanticEnabled` 默认 true，为 false 时不加载模型、不查询、不告警；`enabled:false` 仍整体静默。解析顺序：显式 `modelDir` 为唯一候选（失败告警并降级词法，不回退包模型）→ 未配置时 `pi-skills-defer-model` 包（根包 `optionalDependencies` 精确锁定 `"0.1.0-alpha"`）→ 缺失静默。`enabled && semanticEnabled` 时 `session_start` 后台预加载，`evaluate` 在 idle 时用传入 cwd 惰性 `start` 并最多等 1 秒；连续 3 次超时/编码异常熔断，失败不清已加载权重或原型缓存，但 `load-timeout` 后晚到的成功加载可恢复 `ready`；`invalidateIndex` 只清原型缓存。模型加载校验 manifest/schema（`dtype=I8`、`shape=[vocab.tokenCount, manifest.dim]`、`dim>0`）、文件大小与 SHA-256（1 MiB 分块异步哈希，块间让出事件循环）。显式 `modelDir` 失败或包失败告警一次（`semantic-model-unavailable`，stderr）；缺包且未配 `modelDir` 静默。

## 测试约定

- **测试先行**：先写 vitest 用例（红），再实现（绿）。
- **对照式契约测试**：`contract.test.ts` 按路径直接 import `node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js`（pi 不导出 `buildSystemPromptSections`，这是刻意的），并用 pi 导出的 `convertToLlm`、`pi-ai` 的 `renderSystemMessageUpdate` 与真实 `ExtensionRunner.emitContext()` 对照请求期 system 映射，与**真实 pi 的输出**逐字节比对。禁止"自己调用的 helper 与自己比较"的同义反复断言——会自比的断言比没有断言更危险。
- `e2e.test.ts` 经 pi 真实扩展加载器（`discoverAndLoadExtensions` + `ExtensionRunner`，`bindCore` 注入 `getModel`）与事件生命周期驱动，用临时 agent 目录；默认 fixture 是 ready 基线（配置 `newSkillDefaultPin` + 全部可见技能有 pin），passthrough、引导设置与 reload 激活另有专门用例；覆盖推送去重、name-only 升级、`context_edit`/压缩/reload/resume/fork、`context_with_system` 与 passthrough 例外、推送 fail-soft（spy `console.error`），以及 331 技能 + 300 会话条目的 measurement 用例（输出 `PI_SKILLS_DEFER_MEASUREMENTS <json>`）。
- `packaging.test.ts`：`bun pm pack` → **精确文件 allowlist** → 空项目 `bun init` + `bun add <tarball>` → 从消费者 `node_modules` 经 pi 加载器加载。**增删 src 文件或改 `files` 字段时必须同步更新该 allowlist**。
- `concurrency.test.ts` spawn 真实 bun 子进程 + 屏障 fixture（`test/fixtures/`）；`lock.test.ts` 确定性覆盖锁的归属安全（活持有者不被接管、释放不删他人锁等）。
- 测试临时目录用 `mkdtempSync`（系统 tmpdir）。集中式 afterAll 清理曾引入又被 revert（56e731a → 398aa39），不要盲目重新引入。
- **行为测试红线（设计文档 §8.1，来自已撤回的真实 provider 套件）**：默认不得依赖真实凭据与外网——用本地 HTTP stub provider，真实 provider 只作显式 opt-in 冒烟；隔离必须重定向 `HOME` 与 `XDG_*` 且不继承父进程 `PI_*` 变量（只设 `PI_CODING_AGENT_DIR` 不够，pi 还会发现 `~/.agents/skills`）；每次 CLI 调用用独立捕获文件（跨调用追加会让"字节稳定"断言退化成自比）；断言以捕获的原始请求体为真值——字节稳定场景直接比较原始请求体字节，其余场景从原始请求体解析 `system` / `tools` / 消息内容后与未修改 pi 逐内容对照，不能拿插件 helper 自比。
- **容器离线约束**：`test/behavior/Containerfile` 固定 Bun 1.4.5，pi wrapper 与容器内其他 `bun` 调用必须带 `--no-install`，并设置 `NODE_PATH=/root/.bun/install/global/node_modules` 解析全局依赖；默认行为测试命令使用 `--network=none`。`test/behavior/run-behavior.mjs` 的共享 `SEPARATE_CONFIG` 不得原地修改；手工 TUI / `run-real.mjs` 如需测语义模型，须显式配置 `modelDir`（容器内为 `/opt/pi-skills-defer-model`）。
- **宿主行为假设必须真实 CLI 验证**：凡结论依赖 pi 具体运行模式（print / JSON / TUI），单测 mock 会把错误假设一起固化（§10 第五轮教训：非交互模式下 `ctx.ui.notify` 落空）。
- 行为测试 stub 同时支持 `/v1/chat/completions` 与 `/v1/responses`；请求解析 helper 对双协议归一化，覆盖 compat 模型角色（completions/responses system、responses reasoning developer、无 compat user）、多轮角色/字节稳定、工具循环与 `requestBytes`。Anthropic 白名单实验是独立脚本 `test/behavior/run-anthropic-payload.mjs`（本地 stub 不依赖凭据/外网，live 仅 `ANTHROPIC_SECRET_PATH` opt-in，通过 `real-proxy.mjs` 的 `authMode: "x-api-key"` 注入凭据）；当前生产白名单不包含 `anthropic-messages`。

## 其它约束

- 源码中的控制字符一律用转义写法（如 `\u0000` 写成六个 ASCII 字符），不嵌入原始 NUL 字节（ef5198a 的教训：`catalog.ts` 的 fingerprint 分隔符）。
- 运行时数据在 `getAgentDir()/pi-skills-defer/`（`config.json` / `data.json` / `data.json.lock`），不在包目录内——更新包永不触碰用户数据。
- 实现状态与待办（npm 发布、`/reload` 人工验证、takeover 失配的真实 CLI 运行时验证、双版本矩阵等）以设计文档 §9 为准，本文档不重复维护状态清单。
