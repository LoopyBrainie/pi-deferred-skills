# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

`pi-skills-defer` 是 pi（`@earendil-works/pi-coding-agent`）的扩展包：把技能目录切成两档——**default** 保留完整描述、由 pi 原生渲染（字节与 pi 单独渲染同一子集完全一致）；**deferred** 只列 name + location，模型用 `skills_search` 工具按需查描述，再用普通 `read` 工具加载。另提供 `/skills` 命令（pin / defer / unpin / list / show，TUI 下为交互选择器）。peer 范围 `>=1.9.0 <2.0.0`，全部宿主行为结论对照 pi 1.9.1 源码核验。

**权威设计文档：`pi-skills-defer-设计.md`**。§1 是已核验的 pi 宿主行为事实，§5 事件接线表，§8 契约测试清单，§8.1 行为测试要求（已实现），§9 实现状态与待办，§10 评审修正记录（第一至第八轮）。实现或测试变更须同步该文档；涉及 pi 行为的断言以 §1 的源码核验为准，不凭记忆。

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

`src/index.ts` 是**唯一的有状态编排器**（事件接线、内存 store、待提交 delta、串行 flush 队列、epoch 标记、索引缓存）；其余模块无长生命周期状态（`store.ts` / `lock.ts` 含文件 I/O），可独立单测。

一轮的数据流（`before_agent_start`）：
`options.skills` → `catalog.classify`（档位）→ `apply.applyCatalog`（纯函数决定 sections 与过滤名单）→ index 回写 `options.skills` / `options.sections`。

模块按关注点分组：

- **档位决策**：`catalog.ts`（`classify` 确定性分档 + `skillSetFingerprint` 结构变更检测）、`store.ts` 的评分（`scoreOf` = max(半衰期衰减分, 新技能保护加分)）。
- **提示词应用**：`apply.ts`（纯决策，含所有 fail-open 分支）、`render.ts`（separate 块 + `resolveFileReadTool` 镜像 pi 的 read/bash/indirect 推导 + XML 转义）、`takeover.ts`（合并块，复用 pi 公开导出的 `formatSkillsForPrompt`）。
- **按需发现**：`search.ts`（IDF 覆盖率 × BM25 词项饱和，k1=1.2、b=0.75；ASCII 词干化/停用词，CJK 字符二元组；L1 精确触发词/技能名在分词与阈值门控前评估，trigger 1.0 / name 0.9 无条件入选）、`triggers.ts`（重读 SKILL.md 拿 `triggers`/`aliases`——pi 的 Skill 对象只保留 6 个字段，其余 frontmatter 被丢弃）。
- **使用反馈**：`tracker.ts`（只认 `read`：SKILL.md 本身或 baseDir 下的文件；按 `ctx.cwd` 解析相对路径、`~`/`@`/Unicode 空格，并用 `realpathSync` 与 `path.relative` 规范化归属）；显式 `/skill:name` 用 pi 导出的 `parseSkillBlock` 识别展开块。
- **持久化**：`store.ts`（增量合并、原子写、fail-soft 读）+ `lock.ts`（跨进程锁，同目录临时文件 + `linkSync` 原子发布，损坏锁按 mtime 宽限与重读字节清理）。
- **交互与配置**：`command.ts`（`/skills` + `emit()` 输出通道选择）、`config.ts`（fail-soft 解析，工厂函数里一次性读取；`enabled:false` 时不注册 `skills_search`）。

### 必须守住的不变量

1. **缓存 epoch**：档位只在 epoch 边界重算（`session_start`、`session_compact`、pin 变更、技能集 fingerprint 变化），不逐轮重算。`classify` 完全确定（score 降序 → firstSeenAt 升序 → name 升序），保证 section 字节稳定 → pi 的 `diffSystemPromptSections` 无补丁 → 前缀缓存不失效。**技能过滤永远按 `deferredNames` 执行，与 section 字节是否变化解耦**（评审 #2 的教训）。
2. **section 归属**：separate 只写自有命名空间键 `pi_skills_deferred`（可写可删）；takeover 只在 `sections.skills` **为空位**时写入，**永不删除**别人的 skills section（内容相等 ≠ 内容归属，评审 #16）。`forceSystemPrompt` 存在 → 整体跳过；无 read/bash 读取工具 → 不渲染（镜像 pi：此时 pi 根本不渲染技能块）。takeover 对 pi 渲染器输出做严格头部与锚点校验（对应 reader 的三行引导语 + 空行 + `<available_skills>`），失配/异常一律 fail-open 到 separate + 一次性 warning；整个 takeover 模块**惰性 import**，pi 渲染器导出的变化不能影响 separate 模式。
3. **并发持久化**：内存 store + 待提交 `StoreDelta`（usage 存**增量**而非绝对值）。刷盘 = detach delta → `withFileLock`（**锁必须在读之前拿**）→ `readStore` 最新盘上状态 → `applyDelta`（计数相加、时间戳取极值、pin 按 `updatedAtMs` 后写覆盖，unpin 写墓碑 `tier:null` 而非删除）→ `writeStore`（temp + rename 原子写）。进程内 `flushQueue` 串行化；写盘期间的新增量写完后叠回本地视图；失败时合回队列重试。锁通过同目录临时文件 + `linkSync` 原子发布（不出现空内容窗口），记录 pid + 唯一 token，用 `kill(pid,0)` 判活（慢持有者不算陈旧；pid ≤ 0 视为无效），清理/释放前重读并比对 token；损坏/不可解析锁仅在 mtime 超过 1 秒宽限且重读字节未变后清理。
4. **使用计数**：只统计成功的 `tool_result`（先判 `isError`；该事件携带 `input` 且只对真正执行的调用触发）。失败的 read 不计入。路径按 `ctx.cwd` 解析为绝对路径并做 `realpathSync` 规范化，再以相等或 `path.relative` 判定归属。
5. **输出通道**：诊断与非 UI 模式的命令输出一律走 **stderr**，绝不写 stdout（print 模式的 stdout 是答案通道，JSON 模式是事件流）。`ctx.hasUI` 只在 TUI 与 RPC 模式为真；print/JSON/RPC 三种模式均由 `test/behavior/run-behavior.mjs` 的真实 CLI 行为测试覆盖。
6. **fail-soft**：config / store 读取失败、格式损坏、版本不符一律回退默认值或空 store，绝不因自身簿记损坏而破坏会话；但**持久化失败必须上报**（`flushStore` 抛出，`/skills pin` 提示 "The pin was not saved"，评审 #20）。

## 测试约定

- **测试先行**：先写 vitest 用例（红），再实现（绿）。
- **对照式契约测试**：`contract.test.ts` 按路径直接 import `node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js`（pi 不导出 `buildSystemPromptSections`，这是刻意的），与**真实 pi 的输出**逐字节比对。禁止"自己调用的 helper 与自己比较"的同义反复断言——会自比的断言比没有断言更危险。
- `e2e.test.ts` 经 pi 真实扩展加载器（`discoverAndLoadExtensions` + `ExtensionRunner`）与事件生命周期驱动，用临时 agent 目录。
- `packaging.test.ts`：`bun pm pack` → **精确文件 allowlist** → 空项目 `bun init` + `bun add <tarball>` → 从消费者 `node_modules` 经 pi 加载器加载。**增删 src 文件或改 `files` 字段时必须同步更新该 allowlist**。
- `concurrency.test.ts` spawn 真实 bun 子进程 + 屏障 fixture（`test/fixtures/`）；`lock.test.ts` 确定性覆盖锁的归属安全（活持有者不被接管、释放不删他人锁等）。
- 测试临时目录用 `mkdtempSync`（系统 tmpdir）。集中式 afterAll 清理曾引入又被 revert（56e731a → 398aa39），不要盲目重新引入。
- **行为测试红线（设计文档 §8.1，来自已撤回的真实 provider 套件）**：默认不得依赖真实凭据与外网——用本地 HTTP stub provider，真实 provider 只作显式 opt-in 冒烟；隔离必须重定向 `HOME` 与 `XDG_*` 且不继承父进程 `PI_*` 变量（只设 `PI_CODING_AGENT_DIR` 不够，pi 还会发现 `~/.agents/skills`）；每次 CLI 调用用独立捕获文件（跨调用追加会让"字节稳定"断言退化成自比）；断言以捕获的原始请求体为真值——字节稳定场景直接比较原始请求体字节，其余场景从原始请求体解析 `system` / `tools` / 消息内容后与未修改 pi 逐内容对照，不能拿插件 helper 自比。
- **宿主行为假设必须真实 CLI 验证**：凡结论依赖 pi 具体运行模式（print / JSON / TUI），单测 mock 会把错误假设一起固化（§10 第五轮教训：非交互模式下 `ctx.ui.notify` 落空）。

## 其它约束

- 源码中的控制字符一律用转义写法（如 `\u0000` 写成六个 ASCII 字符），不嵌入原始 NUL 字节（ef5198a 的教训：`catalog.ts` 的 fingerprint 分隔符）。
- 运行时数据在 `getAgentDir()/pi-skills-defer/`（`config.json` / `data.json` / `data.json.lock`），不在包目录内——更新包永不触碰用户数据。
- 实现状态与待办（npm 发布、`/reload` 人工验证、takeover 失配的真实 CLI 运行时验证、双版本矩阵等）以设计文档 §9 为准，本文档不重复维护状态清单。
