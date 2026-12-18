# OpenSpec 规格边界：现状测量与拆分判据

**查证时间**：2026-12-10（`openspec` 2.3.0，`schema: spec-driven`，53 个 spec）
**用途**：spec 边界该怎么划、什么时候该拆。`openspec/config.yaml` 里**没有**篇幅规则，
这份文档是唯一口径来源；改判据前先看这里。

## 核心：拆不拆只看边界，不看行数

一个 spec 对应一个 capability，**它必须能用一句话说清「我管什么、不管什么」**。
这句话说不出来，或者说出来是「A、B、C 三件事」的并列句，就说明边界划错了——该拆。

行数不是判据，只是症状。不相关的几件事堆进一个文件，文件自然变长；但反过来，
一个 700 行、每个需求都聚焦同一件事的 spec **不该拆**。

判断顺序因此是：**先读内容、试着说边界 → 说不清就拆 → 行数只在拆完之后被顺带影响。**

### 为什么边界比篇幅重要

spec 是给人和 agent 读的契约，边界错了会产生三个具体后果，它们都与行数无关：

1. **MODIFIED 要读整份**。agent 改一个行为时必须复制完整的 Requirement 块（archive 会校验
   场景集合，漏一个场景直接报错）。若文件里混着三件不相关的事，改其中一件也得通读另两件。
2. **新行为会挂错位置**。边界不清时，新需求倾向于「这里已经有个类似的，加在后面」，
   于是不相关的事越积越多，`Purpose` 段彻底写不出来。
3. **评审看不出改了什么**。归档整块替换，混合主题的文件里改 5 行，读者无法判断影响范围。

## 边界判据

不要凭「感觉有点乱」。用下面四条逐条过，**任一条成立就是不同 capability**：

| 检验 | 不同 capability（该拆） | 同一 capability（不该拆） |
| --- | --- | --- |
| **改动诱因不同** | ticking 的「何时该存在」随生命周期规则变，「合体后怎么摆」随引擎能力变 | 同一行为的正常路径与边界路径，总是同时改 |
| **触发入口不同** | 菜单按钮触发 vs 命令触发 vs 心跳触发 | 同一入口的不同分支 |
| **失败与恢复方式不同** | 瞬时失败重试 vs 数据损坏迁移 vs 降级 | 同一失败模式的不同表现 |
| **能否独立变更** | 改「传送要不要先解体」不必读「孤儿怎么判」 | 改一个场景必然要同步改同文件另一个场景 |

### Purpose 一句话检验（最快的一条）

给文件写一句 `Purpose`：

- 写得出「本规格定义 ticking 实体的**存在性与归属判定**」→ 边界清楚，**不拆**，哪怕 700 行
- 只能写成「本规格定义 ticking 的**存在性、合体、背包、交互**」→ 并列句就是混了不同的事，**拆**

判据的可操作形式就是这一句：**并列句 = 边界不清；单句 = 边界清楚。**
`openspec validate --strict` 会检查 `Purpose` 长度（≥50 字符），但不会检查它是不是并列句——
这一条得人判断。

### 明确不算拆分的理由

| 不算理由 | 为什么 |
| --- | --- |
| 文件行数偏大 | 行数只提示「可能混了东西」，去查内容；不查就拆等于瞎猜 |
| Requirement 数多、Scenario 数多 | 被边界自然约束。边界清楚时需求多只是这个 capability 确实复杂 |
| 「拆完好评审」 | 拆出两个都说不清边界的文件，评审更难，不是更容易 |
| 「按代码目录对应」 | spec 的维度是行为，不是代码结构。见下节反例 |

**反向规则同样成立**：行数不大但混了不相关的事，MUST 拆。200 行装三个互不相干的行为，
比 700 行主题统一的文件更难维护。

## 现状测量（53 个 spec，13710 行）

行数在这里只作**体检指标**用：它告诉我们哪些文件值得去读一遍内容，不是判定它们该拆。

| 指标 | 总计 | 均值 | 中位 | p75 | p90 | 最大 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 行数 | 13710 | 258.7 | 252 | 311 | 415.4 | 754 |
| Requirement 数 | 490 | 9.2 | 8 | 11 | 14.8 | 21 |
| Scenario 数 | 1925 | 36.3 | 33 | 44 | 55.4 | 118 |

**5 个 spec 在 500 行以上**（`fakeplayer-menu` 754、`fakeplayer-chunk-loading` 576、
`fakeplayer-chunk-load-view` 520、`fakeplayer-inventory-recycle` 513、`game-api-testing` 513）。
它们是「该去读一遍 Purpose 和需求构成」的候选，不是「该拆」的结论。
其中 `fakeplayer-menu` 从 600 涨到 754、`game-api-testing` 从 398 涨到 513，
**全程没有任何检查报警**——因为行数从来不是机器判据，也不该是。

`fakeplayer-chunk-loading` 从 681 降到 576 同样与行数无关：是位置相关需求整体迁到
`fakeplayer-position-tracking`（`02f5b69`）的副产品，迁走的原因是那批需求属于另一个边界。

### 需求块级分布（490 个 Requirement 块）

块级指标衡量的是**单个需求能否跳读**，与 spec 边界是两件事：

| 指标 | 均值 | 中位 | p75 | p90 | 最大 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 每块行数 | 26.2 | 23 | 32 | 43 | 114 |
| 每块场景数 | 3.9 | 3 | 5 | 6 | 19 |

行数分布：≤15 行 100 块 / 16–30 行 256 块 / 31–45 行 96 块 / 46–60 行 25 块 / >60 行 13 块。
场景数分布：1 个 20 块 / 2–3 个 235 块 / 4–6 个 188 块 / 7–10 个 36 块 / >10 个 11 块。

单个需求塞 17 个场景时**无法跳读**，必须从头看到尾才知道它约束了什么。这时按「一种行为
一个 Requirement」**拆需求块**，不是拆文件——13 个块超过 60 行、11 个块超过 10 个场景，
是需要处理的候选。

### 全部 spec 清单（按行数降序，仅供体检）

| spec | 行数 | Requirement | Scenario |
| --- | ---: | ---: | ---: |
| `fakeplayer-menu` | 754 | 21 | 118 |
| `fakeplayer-chunk-loading` | 576 | 19 | 82 |
| `fakeplayer-chunk-load-view` | 520 | 17 | 68 |
| `fakeplayer-inventory-recycle` | 513 | 14 | 56 |
| `game-api-testing` | 513 | 17 | 84 |
| `fakeplayer-record-schema` | 424 | 17 | 66 |
| `item-storage-api` | 381 | 12 | 46 |
| `domain-event-core` | 368 | 14 | 53 |
| `fakeplayer-domain-events` | 359 | 13 | 50 |
| `fakeplayer-config-menu` | 352 | 15 | 52 |
| `fakeplayer-inventory-persistence` | 345 | 10 | 38 |
| `fakeplayer-lifecycle-death` | 328 | 8 | 49 |
| `form-builder` | 320 | 14 | 49 |
| `item-storage-lifecycle` | 311 | 10 | 35 |
| `remote-command-bridge` | 293 | 11 | 46 |
| `fakeplayer-lifecycle-state` | 292 | 7 | 43 |
| `fakeplayer-lifecycle-sync` | 286 | 8 | 43 |
| `fakeplayer-pose` | 280 | 9 | 44 |
| `item-storage-events` | 279 | 8 | 31 |
| `devtool-http-api-endpoints` | 278 | 9 | 44 |
| `fakeplayer-identity` | 272 | 8 | 43 |
| `addon-packaging` | 268 | 9 | 40 |
| `api-probe-pack` | 268 | 9 | 39 |
| `fakeplayer-lifecycle-crud` | 265 | 8 | 40 |
| `item-storage-stats` | 258 | 8 | 27 |
| `test-harness-kit` | 256 | 8 | 40 |
| `devtool-mcp-server` | 252 | 13 | 38 |
| `fakeplayer-item-use` | 239 | 8 | 27 |
| `script-bundling` | 228 | 11 | 33 |
| `fakeplayer-location` | 225 | 9 | 34 |
| `dev-loop` | 220 | 7 | 31 |
| `fakeplayer-menu-style` | 219 | 10 | 33 |
| `fakeplayer-gesture` | 193 | 9 | 28 |
| `devtool-feedback-capture` | 188 | 6 | 25 |
| `fakeplayer-menu-item` | 173 | 9 | 26 |
| `form-preview` | 172 | 7 | 26 |
| `app-lifecycle-events` | 165 | 9 | 20 |
| `item-storage-handle` | 165 | 5 | 17 |
| `fakeplayer-persistence-keys` | 161 | 6 | 24 |
| `fakeplayer-lifecycle-test` | 151 | 5 | 16 |
| `devtool-http-api-batch` | 150 | 6 | 22 |
| `script-bootstrap` | 145 | 7 | 22 |
| `repo-package-layout` | 144 | 6 | 21 |
| `fakeplayer-position-tracking` | 141 | 5 | 19 |
| `fakeplayer-lifecycle-reload` | 137 | 3 | 20 |
| `test-scenario` | 135 | 5 | 19 |
| `addon-manifest` | 130 | 7 | 19 |
| `realtime-game-log` | 127 | 10 | 16 |
| `code-quality` | 108 | 6 | 15 |
| `item-storage-cleanup` | 101 | 3 | 11 |
| `fakeplayer-lifecycle-throttle` | 100 | 3 | 13 |
| `game-internal-access` | 96 | 6 | 13 |
| `native-mod-packaging` | 86 | 6 | 11 |

## 判据怎么演变的

**定过三版，前两版都错在拿行数当判据。**

第一版取「目标 ≤250 行 / 硬线 >300 行」，太严：当时中位数 220、p75 277，这条线会把接近一半的
现有 spec 判为超标，而它们大多边界清楚、读起来并不费力。

第二版收敛到「唯一判据是行数」，参考 500 行 / 硬线 600 行，并写进了 `config.yaml` 的
`rules.specs`。它的问题不在于阈值取多少，而在于**这个规则从头到尾没有任何机器检查**——
`openspec validate --specs --strict` 只看格式与两条长度（Requirement 描述 ≤500 字符、
Purpose ≥50 字符），不看文件行数。它实际约束的只是读到它的 agent 会不会自己主动拆分，
于是「600 行」变成了一个既没人执行、又会被 agent 当成硬门槛去凑数字的摆设。

第三版（现行）：**判据换成边界，行数降为体检指标。** 理由是行数只是边界的症状——
边界划对了，文件长短是它该有的样子；边界划错了，压到 500 行也还是混着三件事。

## 已完成的拆分（3 次，共 15 个新 capability）

这三次拆分的共同点：**理由都是边界，不是行数**。

| 原 spec | 拆分理由（边界） | 拆成 |
| --- | --- | --- |
| `fakeplayer-lifecycle` | 七种行为各自独立变更：状态判定 / 状态维护 / 操作节流 / 增删改 / 死亡重生 / 重载恢复 / 测试场地 | `-state` `-sync` `-throttle` `-crud` `-death` `-reload` `-test` |
| `item-storage` | 契约面与运行时面失败方式不同：句柄 API / 事件 / 生命周期 / 统计 / 清理 | `-api` `-events` `-lifecycle` `-stats` `-handle` `-cleanup` |
| `devtool-http-api` | 单条调用与流式批量的失败模式不同：一个同步返回，一个边执行边推、可中止 | `-endpoints` + `-batch` |

三次都保证：需求块逐字迁移、场景并集与原 spec 等价、原 capability 退休
（`retire_capabilities: true`）。

`devtool-http-api` 原本 309 行、行数完全没问题，拆是因为边界能切干净，拆完更好读——
这是「边界判据、行数无关」最直接的一例。

### 反例：按代码分层切，边界没切干净

`item-storage` 先试「按 `core/` vs `adapter/` 分层切 2 份」：实测 594 行 + 638 行，两边体量相当，
说明这条切法没切到真正的边界。根本原因是 **40 个需求里 30 个同时涉及契约与运行时**，
两层没有干净边界。

`fakeplayer-lifecycle` 也没按 `mods/fakeplayer/src/fakeplayer/` 的目录切，而是按 7 种行为切。

结论：**spec 的维度是行为，不是代码结构。** 按代码目录切出来的文件，边界只对写代码的人有意义，
对读行为契约的人没意义。

### 拆分时会遇到的三个坑

实测中归档被 OpenSpec 挡了三次，都是主 spec 里的**既有格式问题**，不是拆分引入的：

| 坑 | 现象 | 处理 |
| --- | --- | --- |
| 需求描述里用 markdown 表格 | archive 报 `content the merge cannot safely account for`，列出表格行 | 表格改写成列表。表格在描述里本身也不好读 |
| 场景之间夹 `>` 引用块说明 | 同上，列出引用块行 | 改成普通段落，或并入描述部分 |
| 场景之后夹说明文字 | 同上 | 说明若描述独立行为，拆成独立 Requirement 并自带场景 |

`retire_capabilities` 的这道闸门是有价值的：它拒绝删除「内容无法被 delta 完整覆盖」的 spec，
避免拆分时静默丢内容。遇到报错不要绕过（`--no-validate`），按提示把内容归位。

### 不拆只会更乱

`fakeplayer-lifecycle` 在对话期间从 1202 涨到 **1350 行**——`add-fakeplayer-chunk-loading`
归档时合并了 7 个 MODIFIED 与 5 个 ADDED 需求。不相关的新行为不断追加进同一个文件，
这就是边界退化的过程：**不是行数到了某条线才该拆，是新需求开始「挂在不相关的老需求后面」时就该拆。**

## 拆分怎么切

**按「一种行为」切，不按「代码文件」切。** 判据就是上面那张边界表：

| 信号 | 处理 |
| --- | --- |
| 触发入口不同（命令 / 交互 / 物品） | 不同 capability |
| 生命周期阶段不同（创建 / 运行 / 重载 / 删除） | 不同 capability |
| 失败与恢复方式不同（瞬时重试 / 降级 / 迁移） | 不同 capability |
| 外部依赖边界不同（游戏 API vs 纯逻辑） | 不同 capability |
| 同一行为的正常路径、边界、失败路径 | 留在同一 Requirement |

反例：把 `fakeplayer-lifecycle` 按「第 1 章 / 第 2 章」切，或按 `lifecycle-a`、`lifecycle-b`
命名——拆完仍然没人说得清边界，等于没拆。

拆分**必须保持行为覆盖不丢失**：拆开后所有 Scenario 的并集与原 spec 等价。
OpenSpec 归档时按场景名集合校验 MODIFIED，漏场景会直接报错，这一点由工具兜底。

## 拆分流程

拆分走独立 change，不混在功能改动里（`split-<原capability>-<维度>`）：

1. proposal 列出新 capability 的路径与**各自的边界说明**（写不出单句边界就别拆）
2. specs 阶段逐个新建 `specs/<新路径>/spec.md`，把要迁走的 Requirement 整块复制过去
3. 原 capability 的 delta 用 `## REMOVED Requirements` 移除迁走的块，并保留剩余部分的 `Purpose`
4. `openspec validate --specs --strict` 全绿
5. archive 后核对：新 spec 的 Requirement 总数 + 原 spec 剩余数 = 拆分前总数

## 架构图放哪

design.md 里画图，规则写在 `openspec/config.yaml` 的 `rules.design`：

- 涉及两个及以上模块协作、数据流、调用时序或状态机时必画；单文件小改动不画
- 图放在它解释的那一段旁边，不集中堆文末
- 一张图只表达一个维度（结构 / 时序 / 状态），节点名用代码里的真实模块名
- 实现变更导致图过时时同一次改动里更新，archive 前检查

用 ```mermaid 围栏而不是 ASCII 图：mermaid 在 diff 里是可读的文本，能渲染，
改一个节点只动一行；ASCII 图改一处要对齐全图。

## 复现测量

```bash
node - <<'EOF'
const { readdirSync, readFileSync } = require("node:fs");
const rows = [];
for (const name of readdirSync("openspec/specs")) {
  let t;
  // specs/ 下还有 .gitkeep 这类非目录条目，缺 spec.md 的一律跳过
  try { t = readFileSync(`openspec/specs/${name}/spec.md`, "utf8"); } catch { continue; }
  rows.push({
    name,
    // 与 wc -l 同口径：末尾换行不算一行
    lines: t.split("\n").length - (t.endsWith("\n") ? 1 : 0),
    req: (t.match(/^### Requirement:/gm) || []).length,
    sc: (t.match(/^#### Scenario:/gm) || []).length,
  });
}
for (const r of rows.sort((a, b) => b.lines - a.lines)) console.log(r);
EOF
```

需求块级分布需另按 `### Requirement:` 切块统计（块行数取到下一个 Requirement 前，去掉尾部空行）。
测量数字只用于「哪些文件值得读一遍内容」，**不要拿它直接判定该拆**。
