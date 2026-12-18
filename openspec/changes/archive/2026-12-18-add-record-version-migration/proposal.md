# 提案：为模拟玩家模组引入记录版本号与安全升级迁移

## Why

`mockplayer3` 的持久化数据没有版本标识。记录键 `mp:bot:<botId>` 里没有版本字段（`scripts/domain/Record.ts:134` 的注释写作「schema v2」，但那只是注释，盘上没有可判读的值），读盘时靠 `RecordStore.sanitize()`（`scripts/engine/RecordStore.ts:48`）就地修补：把 `harvestKind` 折进 `workMode` 并摘除旧键、把目录外的 `workMode` 归零、把 `raidVictories` 归零、把非字符串的 `workChestId` 置空。

这套做法有三个问题：

1. **修补不可追溯**：读盘时不知道这条记录来自哪个版本、是否已经修补过，每次加载都重跑一遍修补逻辑；加新字段时无法区分「旧版本本来就没有这个字段」与「当前版本这个字段被写坏了」。
2. **只能宽容、不能拒绝**：修补把每个版本的必填约束永久放宽，结构真坏了的记录也照样进注册表，脏值要到渲染链或状态机才炸（注释已经记录了「目录外 workMode 直进渲染链会抛穿面板」这个风险）。
3. **升级没有退路**：没有任何一行代码在升级前保留原文。一旦迁移逻辑写错，玩家存档里的假人就是永久损失，没有可回滚的副本。

同类项目 FakePlayer 已经用一套成熟机制解决了这三个问题：记录自带 `recordVersion`、**按版本独立维护字段表**（不写宽松校验器）、**逐级迁移链**（只写相邻版本对，纯函数且不改输入）、迁移前备份原文到独立键、迁移失败或迁移后校验失败时保留原文只跳过本次加载、版本高于当前时跳过且不删不改。本 change 把这套机制按 `mockplayer3` 的键空间与模块边界落地。

## What Changes

- **记录新增 `recordVersion` 字段**（正整数，版本号本身）：新建记录写入当前版本；读取时缺该字段即判定为 v1（引入版本号之前的历史记录）。
- **当前结构定为 v1，本次引入 v2，`CURRENT_RECORD_VERSION = 2`**：v1 是既已发布的真实结构（无版本字段），作为历史事实保留；v2 是带版本字段并完成既有隐式修补后的结构。
- **按版本独立维护字段定义**：每个版本一张字段表（字段名 → 校验函数 + 可选字段集合），用该版本自己的规则精确校验。禁止写一个「允许新字段缺失」的宽松校验器兼容所有版本。
- **逐级迁移链**：从记录版本 `v` 升到当前版本必须逐级经过 `v→v+1` 的迁移函数，缺步骤即失败，不允许跳跃。迁移是纯函数，不修改输入，迁移前后都不写盘。
- **迁移前备份、迁移失败保留原文**：迁移前把原始 JSON 原样写入独立备份键 `mp:backup:<botId>:v<from>`；迁移抛错或迁移后校验失败时，不修改、不删除原记录键，只跳过本次加载并记下原因。
- **过新版本记录不覆盖**：`recordVersion` 高于当前支持的版本时跳过加载，且不删除、不改写该键（玩家可能只是降级了模组）。
- **`sanitize()` 退场**：既有就地修补全部搬进 `v1 → v2` 迁移；当前版本记录若字段非法，按「损坏记录」处理（跳过 + 告警 + 保留原文），不再静默修补后放行。
- **备份键纳入删除纪律**：删除假人时连带清理该假人命名空间下的全部备份键（`mp:backup:<botId>:*`），不留残留。
- **迁移结果可观测**：启动对账输出迁移统计（迁入 / 失败 / 过新跳过 / 备份失败），管理员命令可重跑并查看明细，重跑幂等。
- **各数据域版本独立**：物品仓绑定表 `mp:store:bind:<botId>` 自带 `bindingVersion`（缺失视为 v1），不参与记录的迁移链；全局配置沿用既有的 `workModePolicyVersion` 版本闸，也不参与记录迁移链。
- **行为变化**：当前版本但字段非法的记录，从「静默修补后仍然加载」改为「跳过并告警，原文保留在盘上」。

## Capabilities

### New Capabilities

- `mockplayer3-persistence`: 假人持久化数据的版本标识、按版本校验、逐级迁移、迁移失败保留原文与备份、过新版本保护，以及记录版本与各数据域版本互相独立的原则。

### Modified Capabilities

（无）

`mockplayer3` 现有需求描述的是假人的可观察行为（创建、上下线、工作模式、命令、面板等），本 change 不改变这些行为；唯一沾边的是「迁移等价性」，它管的是「上游存档能否继续使用」，与本 change 管的是「本模组自身的记录结构如何跨版本演进」不是同一件事，因此单列 capability。

## Impact

- **新增（纯逻辑，可 Node 直测）**：
  - `mods/mockplayer3/scripts/domain/RecordVersion.ts`：版本常量、各版本字段表、`detectVersion`、`validateByVersion`、`needsMigration`。
  - `mods/mockplayer3/scripts/domain/RecordMigrate.ts`：逐级迁移链与 `v1 → v2` 迁移函数。
- **修改**：
  - `scripts/domain/Record.ts`：`BotRecord` 增加 `recordVersion`；`createRecord` 写入当前版本；`isBotRecordShape` 与 `validateRecord` 与新校验体系接榫；`StorageBinding` 增加 `bindingVersion` 并调整 `isBindingShape`。
  - `scripts/engine/RecordStore.ts`：删除 `sanitize()`；读盘走「备份 → 迁移 → 按 v2 校验 → 回写」；新增备份键的读写删与前缀枚举；`loadRecord` / `loadAll` 返回迁移报告。
  - `scripts/engine/Dp.ts`：新增读取原始字符串的入口——迁移备份必须拿到原文，现有 `readJson` 直接把原文丢掉了。
  - `scripts/engine/SaveGate.ts`：暴露记录读取的迁移报告，保持「唯一写入口」纪律（回写经此，不由 `RecordStore` 越级写）。
  - `scripts/application/Lifecycle.ts`：启动对账消费迁移报告并输出统计；失败记录不进入 `runtime.records`。
  - `scripts/interface/Commands.Admin.ts`：`/mp:migrate` 的职责扩为「旧包键空间导入 + 记录版本迁移」，两者各自可重跑且幂等，输出分列。
- **测试**：新增 `tests/domain.RecordVersion.test.ts`、`tests/domain.RecordMigrate.test.ts`；扩充 `tests/domain.Persistence.test.ts` 覆盖迁移失败保留原文、过新版本跳过、备份键上限与删除清理。
- **文档**：`mods/mockplayer3/README.md` 补充数据版本与迁移说明；键空间注释（`RecordStore.ts` 头部）同步新增备份键。
- **兼容性**：旧存档无需人工干预，首次加载自动完成 v1 → v2 迁移并回写；迁移失败时原文保留，可在修复后重跑。
- **版本号**：本次按功能改动合入，`mods/mockplayer3` 的 `package.json` 与两份 `manifest.json` 版本仍为 `3.0.33`，版本提升留到下一次常规发版统一处理。
