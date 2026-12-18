# Design

## Context

参见 `proposal.md` 的 Why。落地时要遵守的既有约束：

- **唯一写入口**：记录与配置的落盘只经 `SaveGate`（`scripts/engine/SaveGate.ts`），`RecordStore` 只做存取，其余模块持只读视图。读盘代码不得越级写键。
- **早执行限制**：`world.getDynamicProperty` 在世界加载前调用会抛 `cannot be used in early execution`，因此迁移只能发生在 `worldLoad` 之后的 `Lifecycle.startupReconcile()`（`scripts/application/Lifecycle.ts:640`）。
- **DP 单值上限**：`Dp.writeJson` 前置检查 30 KB 并抛编程错误；备份键沿用同一约束，不得绕过。
- **键空间**：`mp:nextBotId` / `mp:bot:<botId>` / `mp:name:<名>` / `mp:config` / `mp:store:bind:<botId>` / `mp:legacy:pending:<旧名>`。记录与名字票据、绑定表分属不同键域，删除纪律要求成套清理。
- **两套既有版本先例**：配置有 `workModePolicyVersion` 版本闸（`scripts/domain/Config.ts`），旧包导入有独立的 `Migrator` + `domain/Migrate.ts`。二者都不该被记录版本机制吞并。
- **Node 可测**：`tests/tsconfig.json` 只纳入 `scripts/domain/**`，因此版本判定与迁移链必须放在 domain 层且零 `@minecraft/server` 依赖。

## Goals / Non-Goals

**Goals:**

- 让「记录结构随模组版本演进」成为一条有版本号、有迁移链、有备份、有失败保留的常规路径，而不是每次靠就地修补打补丁。
- 让迁移逻辑可被 Node 单测穷举：每个历史版本的既有修补都有对应用例。
- 让失败可见、可重跑：失败记录不静默消失，原文不被破坏。

**Non-Goals:**

- 不改动任何假人的可观察行为（创建、上下线、工作模式、命令、面板的输出与副作用）。
- 不合并三套版本机制：旧包键空间导入（`Migrator`）保持独立，配置版本闸保持独立。
- 不做跨模组的通用迁移框架：本 change 只服务 `mockplayer3` 的记录与绑定表。
- 不引入新的外部依赖或新的持久化后端。

## Decisions

### 1. v1 = 现状结构（无版本字段），当前版本定为 2

把「引入版本号之前已发布的结构」定义为 v1 并作为历史事实固定下来，`CURRENT_RECORD_VERSION = 2`。v2 的实质内容是把 `sanitize()` 里的隐式修补显式化：

| v1 遗留 | v2 不变量 |
| --- | --- |
| 可能残留 `harvestKind` | 键不存在 |
| `workMode` 可能为 `harvest` 或目录外值 | 必须是目录内 id |
| `raidVictories` 可能是非法数值 | 非负整数 |
| `workChestId` 可能是空串/非字符串 | `string \| null` 且非空串 |

**为什么不把 v1 直接定义成「当前结构」而 `CURRENT = 1`**：那样迁移链是空的，机制只有骨架没有第一个真实用例，日后加 v2 时无从验证迁移路径是否真的跑通。把已有的隐式修补搬进 `v1 → v2`，第一版就有可测的真实迁移，也顺带把 `sanitize()` 这个「永久放宽约束」的漏洞堵上。

**v1 字段表只约束「迁移不负责修复」的结构字段**：v1 的 `workMode` 可能是 `harvest` 或目录外值，
`raidVictories` / `workChestId` / `switches` / `effects` 里可能带着当年由 `sanitize()` 就地修补的脏值。
这些恰好就是 `v1 → v2` 迁移要归一的对象，因此 v1 表对它们一律放行，只严格校验身份、家点、标签、
物品仓引用与时间戳。若不这样写，历史表会把迁移自己的修复对象挡在门外——将来一旦有人把
「先按来源版本校验」当成自然的加固，迁移就再也跑不到最需要修的那批记录。单元测试
（`tests/domain.RecordVersion.test.ts` 的「v1 必须放行迁移负责修复的脏值」）把这条钉住。

**为什么不猜一个更早的 v0**：`sanitize()` 处理的两类数据（旧包导入的 `harvest` 模式、手工改坏的字段）来源不同，但没有历史快照能证明它们对应某个独立的结构版本。把 v1 定义为「已发布的、无版本字段的结构」是唯一可证实的边界。

### 2. 版本体系拆成两个纯 domain 文件，`Record.ts` 只描述当前结构

- `scripts/domain/RecordVersion.ts`：`CURRENT_RECORD_VERSION`、`RECORD_VERSION_FIELD`、`RECORD_VERSION_FIELDS`（每版字段表）、`detectVersion`、`validateByVersion`、`needsMigration`。
- `scripts/domain/RecordMigrate.ts`：逐级迁移链与 `v1ToV2`。

**为什么不合并进 `Record.ts`**：`Record.ts` 描述的是「当前记录长什么样」，而版本表描述的是「历史上每一版长什么样」。混在一起后，改当前结构就难免顺手改历史项，而历史项一旦被改就失去校验意义。分成两个文件后有一条硬边界：`Record.ts` 可以随功能演进，`RecordVersion.ts` 里已发布的版本项只准追加。

**为什么迁移函数不放在 `Record.ts`**：`v1ToV2` 需要调用 `Catalog.normalizeStoredWorkMode`（旧 `harvest` 模式的折叠规则住在目录模块），而 `Record.ts` 是 `Catalog` 的依赖方——把迁移放进去会形成循环依赖。

### 3. 迁移只写相邻版本对，迁移函数是纯函数

`migrateRecord(record)` 从 `detectVersion` 得到的版本出发，逐级查 `MIGRATION_STEPS[v]`，缺步骤直接返回失败。每级迁移都返回新对象，不修改入参。

**为什么不写「vN → 当前」的直接映射**：每对版本写一个函数的组合数是版本数的平方；逐级串联只需在新增版本时补一个函数。

**迁移对「旧代码本来就不检查的字段」取归一而非失败**：`respawnPoint` 在旧代码里从不校验，
坏值会一路带到 `setSpawnPoint` 才炸；迁移把它归一为 `null`（= 用世界默认），保留整条记录。
身份、家点、标签这类结构字段仍走「校验失败即跳过」，因为编造一个位置比丢掉重生点危险得多。

**为什么坚持纯函数且不改入参**：迁移失败时必须能保留原文并让调用方继续持有原对象做诊断；同时纯函数让 `tests/domain.RecordMigrate.test.ts` 可以完全不碰游戏环境。

### 4. 读盘流水线：备份 → 迁移 → 按当前版本校验 → 由 `SaveGate` 回写

`RecordStore` 只产出结果与「待回写」标记，不在读盘时写记录键：

```mermaid
sequenceDiagram
    participant L as Lifecycle.startupReconcile
    participant S as SaveGate
    participant R as RecordStore
    participant D as Dp
    participant V as RecordVersion
    participant M as RecordMigrate
    L->>S: loadAll()
    S->>R: loadAllForBoot()
    loop 每个 mp:bot:<id>
        R->>D: readRaw(key)
        alt JSON 解析失败或版本号非法
            R-->>R: 记为失败，键不改写
        else 过新版本
            R-->>R: 记为过新跳过，键不改写
        else 版本低于当前
            R->>D: writeJson(mp:backup:<id>:v<from>, 原文)
            R->>M: migrateRecord(parsed)
            M-->>R: 新记录 / 失败原因
            R->>V: validateByVersion(新记录, 当前版本)
            alt 校验失败
                R-->>R: 记为失败，键不改写
            else 校验通过
                R-->>R: 收入 records，标记待回写
            end
        end
    end
    R-->>S: { records, report, needsWriteBack }
    S->>R: writeRecord(每条待回写记录)
    S-->>L: records + report
```

这张时序图回答「一次迁移由谁发起、谁来写盘」。读图要点：备份与改写都发生在 `RecordStore` 与 `Dp` 之间，但真正的记录键写入仍走 `SaveGate`，因此「唯一写入口」纪律没有被读盘流程打破。

**为什么不让 `RecordStore` 自己回写**：那会绕过 `SaveGate` 的代次守卫与 `validateRecord` 收口，等于为迁移开一个例外通道；一旦这个通道存在，日后所有「读时顺手修一下」的改动都会走它。

**为什么回写必须发生在同一次启动内**：不回写则每次加载都要重迁移、重备份，备份键会按启动次数增长，且迁移逻辑一旦有 bug 会在每个世界反复执行。

### 5. 备份键命名 `mp:backup:<botId>:v<from>`，保留最近 2 代

版本号放在键名末端，使「同一假人、不同来源版本」的备份互不覆盖；按前缀枚举即可在删除假人时成套清理。

**为什么不用独立前缀 `mp:backup` + 单一键**：单键只能留最后一次，多来源版本会互相覆盖。

**为什么上限是 2**：迁移是一次性的（迁移后版本即为当前，不再重复）；留两代足够覆盖「迁移后又发现问题要对比上一份」的场景，而 DP 的键总量与存储空间都有限，无限保留没有收益。

### 6. 过新版本与非法版本都「不改写、只跳过」

`detectVersion` 返回 `tooNew` 时直接跳过；版本号非正整数或 JSON 坏掉同样跳过。三种情况都不删键、不改键，只记原因。

**为什么不「降级式修复」过新记录**：玩家降级模组后，新版本写入的字段对旧代码不可见；删掉或裁剪等于替玩家永久丢弃数据。修复窗口应该由玩家决定（升回新版本即可）。

### 7. `sanitize()` 退场，当前版本脏值改走「拒绝」路径

删除 `RecordStore.sanitize()`；它的修补能力完整搬进 `v1ToV2`。v2 记录若字段非法，按损坏处理：跳过 + 告警 + 保留原文。`validateRecord()`（写入前校验）改为委托 `validateByVersion(record, CURRENT_RECORD_VERSION)`，使「能写进去的结构」与「能读出来的结构」用同一张表。

**风险取舍**：这是本 change 唯一的可观察行为变化——此前被静默修补后仍能加载的脏记录，升级后不再出现在列表里。以「原文保留 + 启动日志列出身份与原因 + 命令可查明细 + 备份键」补偿，且这类记录本就无法保证状态机安全（注释已记录过渲染链抛穿的教训）。

### 8. 绑定表加 `bindingVersion`，与记录版本解耦

`StorageBinding` 增加 `bindingVersion: number`；`isBindingShape` 对该字段宽容（缺失即 v1），不影响既有 `mp:store:bind:<botId>` 的读取。

**为什么现在加**：绑定表是唯一会被 `ItemVault` 写穿的结构，将来改槽位映射格式时若没有版本标识，就无法判断一张表该按哪套规则读。

**为什么不并入记录迁移链**：绑定表与记录是独立覆写路径（绑定表写穿、记录经 `SaveGate`），共用版本号会让「升级记录」隐含「同时改绑定表格式」的承诺，而两者演进节奏不同。

## Risks / Trade-offs

- **严格校验让「假人消失」** → 原文保留在盘上、启动日志与命令明细给出身份与原因、备份键可回取；迁移窗口内不删任何键，玩家可先备份世界再升级。
- **失败记录丢失名字票据** → 启动对账只给「已加载的记录」续占名字票据，校验失败的记录会被释放票据；若此时有人用同名建假人，修复后的旧记录再次占名会造成两个假人抢一个名字。这是既有行为（旧代码同样跳过损坏记录），本 change 只放大了触发面；后续可在「记录失败」时保留票据占位，本 change 不动这块逻辑。
- **迁移函数写错导致数据被改写** → 迁移前必然先备份原文；迁移结果必须通过当前版本校验才允许回写，否则视为失败。
- **备份键占用存储** → 上限 2 代；备份写入沿用 `Dp` 的 30 KB 前置检查，超限时记「备份失败」但不阻断迁移。
- **启动耗时增加** → 迁移只对旧版本记录发生一次；已迁移记录走「版本等于当前 → 直接按当前版本校验」的快路径，不做额外工作。
- **`recordVersion` 与 `manifest.header.version` 混淆** → 字段名与文档都强调「记录结构版本」，且两者在代码中无任何引用关系；`RecordVersion.ts` 顶部注释写明这一点。
- **旧版本模组读到 v2 记录** → 旧代码的 `isBotRecordShape` 只检查少数字段，未知的 `recordVersion` 不会导致拒读，因此降级后仍能工作；但旧代码不会做 v2 的严格校验，行为按旧版 `sanitize()` 走。

## Migration Plan

1. 合入后首次进入世界：`startupReconcile` 读盘，v1 记录备份后迁移到 v2 并回写；日志输出迁入/失败统计。
2. 运营观察期：若日志出现失败记录，原文仍在 `mp:bot:<id>`，可先导出世界备份，再人工修复或用命令重跑。
3. 回滚策略：降级到旧版本后，旧代码忽略 `recordVersion`，记录仍可读；`mp:backup:*` 键对旧版本不可见，不影响其行为，删除假人时由新版本负责清理。

## Open Questions

- 备份保留代数是否要暴露成管理员可配置项：当前固定 2，后续若出现「需要保留更多代」的真实诉求再加配置项，不影响本设计的接口形状。
