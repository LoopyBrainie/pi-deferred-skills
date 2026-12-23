**What this proposes**

本提案针对干净容器行为测试中仍失败的 5 个项目（4 个 `availability:` 场景超时、1 个 `command: setting CLI forms...` 场景 stderr 断言失败）提出修复方案，结论是失败全部源于测试装置而非 `pi-skills-defer` 的生产行为。修复动作包括：在 `test/behavior/Containerfile` 的 pi wrapper 中给 Bun 加 `--no-install` 以禁止运行时自动安装并恢复离线执行；在 setting CLI 场景的初始配置中加入 `semanticEnabled: false` 以隔离语义预加载告警；随后同步更新测试、设计文档与 CHANGELOG。目标是在不改生产代码的前提下让干净容器行为测试达到 46/46 核心场景通过、3/3 strict probes 通过、`report.json.ok === true`。生产侧 `defaultResolvePackageManifest` 的加固被列为 Open Question 1 的可选项。

**How the existing system works, per this document**

`pi-skills-defer` 是运行在宿主 `pi` 上的插件，启用且 `semanticEnabled` 为 true（默认值）时会在 `session_start` 后台预加载语义模型；模型通过可选依赖 `pi-skills-defer-model` 的 manifest 解析，缺包且未配置 `modelDir` 时静默降级为词法，显式配置的 `modelDir` 无效时告警一次并降级词法。行为测试在 `pi-skills-defer-behavior:local` 镜像中以 `run-behavior.mjs` 运行 46 个隔离场景，每个场景通过 `prepareCase` 清空仓库根、`HOME`、`XDG_CACHE_HOME` 与 `TMPDIR`。镜像内 pi wrapper 用 Bun 1.4.5 启动 CLI bundle，Bun 默认 `--install=auto` 会在每次场景缺 `node_modules` 时从 npm 下载并解压约 70 MB 模型资产，导致超时和外网依赖。语义评测门禁由 `run-semantic-eval.mjs` 运行，其输出包含 331 技能 / 323 deferred、回放 6/6、CI 51/51 等指标。

**Findings**

1. **[Major] 宿主 `pi` 从未定义** — 范围：全文（lines 24、52、112、116、183 等）。
   文中反复出现“pi 1.10.0 容器镜像”“pi wrapper”“pi-cli-bundle”“生产 pi 在 Node 上”，但始终没有说明 `pi` 是什么（宿主 CLI？运行时？），也没有链接。新读者无法建立对执行环境的理解。

2. **[Major] `pi-skills-defer` 插件的职责与“技能/skill”概念未定义** — 范围：lines 11-18、34、106、113。
   文档提到“技能”“331 技能 / 323 deferred”“skill deferral”相关场景名，但从未说明该插件做什么、`deferred` 指什么机制。作为提案的中心系统，读者无法判断“生产行为偏离设计”究竟指什么行为。

3. **[Major] “语义模型 vs 词法降级”二元概念未定义** — 范围：lines 43、100、114-128、163。
   “降级词法”“纯词法”“语义预加载”贯穿 F1/F2 的机制解释和修复后数据流，但文档没有说明语义模式如何影响技能选择、词法模式又是什么，也没有解释为何“缺包且未配置 modelDir 时静默降级”是设计行为。读者只能猜测二者差异，无法真正理解 F2 的修复为何“不改变基线”。

4. **[Major] `SEPARATE_CONFIG` 未定义** — 范围：lines 41、132、198。
   它作为测试场景的初始配置名出现，修复步骤要求“改为 `SEPARATE_CONFIG` 加上 `semanticEnabled: false`（保持其余字段）”，但读者不知道它包含哪些字段、在哪定义、与其他配置变体有何区别。

5. **[Major] `strict probes` 未定义** — 范围：lines 27、60、71、94、164、203、232。
   “3/3 strict probes 通过”是衡量修复是否成功的核心验收指标之一，并反复出现，但文档从未说明 probe 是什么、严格性体现在哪里、与 46 个核心场景的关系。

6. **[Nit] 语义评测门禁指标未定义** — 范围：lines 34、106。
   “回放 6/6，CI 51/51，全部门禁为 true”被当作既有基线数字引用，但“回放”指回放什么、“CI”是什么缩写都不清楚；读者无法核对这些门禁的含义。若只是引用结果即可，建议加一句说明或链接。

7. **[Nit] 场景名前缀 `availability:` 与 `command:` 未说明** — 范围：lines 15-16、29-33、40、96-100。
   读者只能从示例看出这是场景命名前缀，但不知道二者代表场景类别及其范围。

8. **[Nit] `/skills setting` 命令与 `modelDir` 配置项未作为插件接口介绍** — 范围：lines 42、99、100。
   文档直接展示 `"/skills setting modelDir /models/my model dir"` 的使用方式，但未说明这是 `pi-skills-defer` 提供的命令、`modelDir` 是配置键及其默认/合法取值边界（如为何带空格路径是“无效绝对路径”）。

9. **[Nit] 其他未定义的项目专用词** — 范围：lines 43、52、57-58、62、82、182。
   包括 `session_start`（何种生命周期事件）、`PI_OFFLINE=1`（由谁设置、影响什么）、`prepareCase`（测试辅助函数）、`RPC` 协议与“print 模式”。多数可从上下文大致推断，但按自包含标准仍属缺口。

10. **[Nit] 首次引用设计文档时未给出文件名** — 范围：line 43（首次出现“设计 §4.4.1 / §11 不变量 1”），文件名 `pi-skills-defer-设计.md` 直到 line 66 才出现。
    新读者在 line 43 无法知道“设计”指哪份文档。

11. **[Nit] 验证实验产物路径在仓库外** — 范围：line 60。
    引用 `/tmp/artifacts-run2/report.json` 作为 45/46 的关键证据，但该路径是一次性临时目录，读者无法复核；建议说明复现命令或把关键结果固化到可访问位置。

**Blockers:** 无。全文可被完整转述，未发现无法理解到无法复述的章节。
