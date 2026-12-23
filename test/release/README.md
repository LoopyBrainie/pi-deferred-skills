# 发布验证与干预审计流水线（`test/release/`）

本目录是**仅限显式运行的发布级验证实验流水线**，用于评估插件“干预得好不好”以及“语义通道值不值”。

> **与开发期测试的边界**：
> - 本目录**不纳入** `bun run test`（vitest 仅匹配 `test/**/*.test.ts`）、`bun run typecheck`、`bun pm pack` 或 `Containerfile` 默认 `CMD`。
> - 日常开发与 PR CI 继续使用 `vitest` 和 `test/behavior/run-behavior.mjs`；本流水线仅在发版前或专项验证时显式运行。

## 一键运行

```bash
# 发布流水线（构建镜像需网络；随后 4 个阶段均在 --network=none 离线容器内执行：核心行为测试 → 语义评测 → 三组 A/B + 管理命令探针 → 生成审计账单）
chmod +x test/release/run-release-pipeline.sh
test/release/run-release-pipeline.sh

# 复用已有镜像与前两阶段产物，仅重跑 A/B 实验、管理命令探针与审计
test/release/run-release-pipeline.sh --no-build --skip-behavior --skip-semantic-eval

# 仅对现有 captures/ 与评测报告重新生成审计账单
test/release/run-release-pipeline.sh --audit-only
```

也可以在宿主机直接用 `bun --no-install` 或 `node` 运行零依赖后处理审计脚本：

```bash
bun --no-install test/release/audit-intervention.mjs \
  --behavior-captures test/behavior/artifacts/captures \
  --behavior-report test/behavior/artifacts/report.json \
  --semantic-eval test/behavior/artifacts/semantic-eval.json \
  --ab-captures test/behavior/artifacts/release-audit/captures \
  --ab-report test/behavior/artifacts/release-audit/ab-experiment.json \
  --out-dir test/behavior/artifacts/release-audit
```

## 产出文件

写入 `test/behavior/artifacts/release-audit/`（已在 `.gitignore` 中忽略）：

| 文件 | 内容 |
|---|---|
| `ab-experiment.json` | 全量 ECC 技能（当前镜像 332，此前基线 331）三组 A/B（completions & responses 8 轮真实 `pi` RPC）、`enabled:false` 字节一致校验、`takeover` 快照、降级/超时探针、Stage F 管理命令探针（`/skills setting` & `/skills reset`）、57 样本对照及完整轨迹 |
| `captures/*.json` | 每次 `pi` CLI / RPC 请求发往 stub provider 的原始 JSON 请求体 |
| `intervention-audit.json` | 机器可读的干预账单 |
| `intervention-audit.md` | 面向人工评审的中文审计报告 |

## 审计维度

1. **上下文瘦身量化**：对比 Control（`enabled: false`）与 Treatment A / B（两者 `renderMode` 均为 `separate`；配置差异为 `semanticEnabled`、`modelDir` 与 `label`；`takeover` 只是 Stage B 对 Treatment A 配置的快照）的首轮 `system` 与整包（含 `skills_search` schema）字节数、估算 token 数及 8 轮累计账单。
   - Token 估算公式：`Math.ceil(cjkChars / 1.5 + nonCjkUtf8Bytes / 4)`（启发式估算；精确 UTF-8 字节数始终并列展示）。
2. **KV-Cache 前缀稳定性校验**：对 `release-ab` 和 `behavior` 所有多轮会话相邻请求做 SHA-256 校验（`system`、`skills catalog`、`tools`、历史消息前缀、`<system-availability-update>` 仅尾部追加），显式区分 `compaction` / `session-switch` / `model-switch` 预期边界，意外破坏必须为 `0`。
3. **逐轮干预轨迹（Trace）**：
   - 真实 `pi` 8 轮 RPC 会话轨迹，并与捕获的线缆 `<system-availability-update>` 逐轮比对（`wireMatch`）。
   - 降级与超时探针轨迹（`invalid-model-dir` 与 `synthetic-load-timeout`）。
   - 管理命令发布探针轨迹（Stage F，全量 ECC 规模）：`/skills setting` 在 `enabled: false` 下放行并保留未知键、跨字段钳制与线缆生效；损坏 `config.json` fail-fast 且不覆盖原文件；`/skills reset` 批量重置保留历史 pin 与 usage、溢出告警与线缆生效。
   - 57 样本（6 replay + 51 CI）完整轨迹：清洗子句 → L1/L2 命中 → 语义 top-1/top-2/margin 及拒绝原因 → 去重过滤 → 最终注入 `full / nameOnly` → 降级原因。
4. **无副作用证明（8 项）**：`enabled: false` 逐字节一致、default `<skills>` 逐字节保留、负样本零误触发、前缀与工具 SHA-256 不变、非交互输出通道隔离（含 `setting` CLI 与 Stage F stdout 为空）、fail-soft 降级、核心套件与严格 probe 全过、`/skills setting` 与 `/skills reset` 契约/fail-fast/全量 ECC 安全性（Stage F 探针 + 行为测试 6 项管理/宿主场景）。
5. **横向三组 A/B 对照与 `Treatment B − Treatment A` 归因**：
   - **Control**：`enabled: false`（基线字节/token、延迟、RSS）
   - **Treatment A**：`enabled: true`, `semanticEnabled: false`（纯词法压缩率、召回率、零模型开销）
   - **Treatment B**：`enabled: true`, 挂载 `/opt/pi-skills-defer-model`（语义净增益 `NET_GAIN` / `EXTRA_RECALL`、新增误触发 `NEW_FALSE_POSITIVE`、额外 RSS 与 `loadMs`）
