# Tasks

## 1. 版本定义与判定（domain 纯逻辑）

- [x] 1.1 新建 `mods/mockplayer3/scripts/domain/RecordVersion.ts`，导出 `CURRENT_RECORD_VERSION = 2`、`RECORD_VERSION_FIELD = "recordVersion"`、`RECORD_VERSION_FIELDS`（v1 与 v2 各一张字段表）、`detectVersion`、`validateByVersion`、`needsMigration`；验证：文件不 import `@minecraft/server`，`npx tsc --noEmit -p tests/tsconfig.json` 通过
- [x] 1.2 在 `RECORD_VERSION_FIELDS[1]` 里按现状写字段表：必填 `botId`/`name`/`ownerKey`(可空)/`dimensionId`/`home`/`workMode`/`switches`/`tags`/`inventoryRef`/`experience`/`effects`/`createdAt`/`updatedAt`，可缺 `respawnPoint`/`followTarget`/`workChestId`/`fixedFishingSpot`/`raidVictories`/`declaredOnline`/`resumeOnRestart`/`deathMark`/`harvestKind`；验证：用一条真实 v1 记录夹具 `validateByVersion(record, 1)` 返回零错误
- [x] 1.3 在 `RECORD_VERSION_FIELDS[2]` 里写 v2 字段表并加入 v2 不变量：`recordVersion === 2`、`workMode` 必须命中 `Catalog.isKnownMode`、`harvestKind` 必须不存在、`raidVictories` 为非负整数、`workChestId` 为 `null` 或非空字符串；验证：对应用例在 1.1 的测试文件中覆盖「含 harvestKind」「workMode 目录外」「raidVictories 为 -1」「workChestId 为空串」四种非法输入并各返回错误
- [x] 1.4 实现 `detectVersion`：缺字段返回 `{ ok: true, version: 1 }`；非正整数返回 `ok: false`；大于当前版本返回 `{ ok: false, tooNew: true }`；验证：单测覆盖 `undefined`/`"2"`/`0`/`1.5`/`3` 五种输入
- [x] 1.5 实现 `needsMigration`：缺字段或版本低于当前返回 `true`，等于当前返回 `false`，过新与非法返回 `false`（由调用方先判错）；验证：单测覆盖四条分支

## 2. 迁移链（domain 纯逻辑）

- [x] 2.1 新建 `mods/mockplayer3/scripts/domain/RecordMigrate.ts`，实现 `migrateRecord(record)`：逐级查表执行，缺步骤返回失败原因，每级返回新对象；验证：文件不 import `@minecraft/server`，`npx tsc --noEmit -p tests/tsconfig.json` 通过
- [x] 2.2 实现 `v1ToV2`：把 `RecordStore.sanitize()` 的既有修补整体搬入——`harvestKind` 折入 `workMode` 后删除旧键、目录外 `workMode` 归零、`raidVictories` 非法值归零、`workChestId` 非字符串置 `null`，最后写入 `recordVersion: 2`；验证：`tests/domain.RecordMigrate.test.ts` 对每种修补各一条用例，且断言入参对象未被修改
- [x] 2.3 让 `v1ToV2` 复用 `Catalog.normalizeStoredWorkMode` 而不是复制其逻辑；验证：单测中把一条 `workMode: "harvest"` + `harvestKind: "mine"` 的记录迁移后得到 `harvest_mine`，与 `normalizeStoredWorkMode("harvest","mine")` 结果一致
- [x] 2.4 单测覆盖迁移链失败分支：构造一条版本为 1 但人为移除 `MIGRATION_STEPS[1]` 可命中的场景（通过依赖注入或导出的步骤表副本），断言返回 `ok: false` 且原因含缺失的版本对；验证：该用例在 `tests/domain.RecordMigrate.test.ts` 中通过

## 3. 记录结构接榫

- [x] 3.1 在 `scripts/domain/Record.ts` 的 `BotRecord` 增加 `recordVersion: number`，在 `createRecord` 中写入 `CURRENT_RECORD_VERSION`；验证：`tests/domain.Persistence.test.ts` 断言新建记录带 `recordVersion: 2`
- [x] 3.2 把 `validateRecord` 改为委托 `validateByVersion(record, CURRENT_RECORD_VERSION)` 并保留中文错误串拼接；验证：非法记录（如 `name` 为空）仍返回可读错误，且新增的 v2 不变量错误也被报出
- [x] 3.3 删除 `isBotRecordShape` 或降级为内部实现细节，改由 `validateByVersion` 承担读盘校验；验证：`grep -rn "isBotRecordShape" mods/mockplayer3/scripts` 无残留，`npx tsc --noEmit` 通过
- [x] 3.4 给 `StorageBinding` 增加 `bindingVersion: number`，`isBindingShape` 对该字段宽容（缺失或为 1 时通过）；验证：旧形状绑定表（无该字段）仍通过校验，含 `bindingVersion: 1` 的新表同样通过

## 4. 存储层：备份键与读盘流水线

- [x] 4.1 在 `scripts/engine/Dp.ts` 新增 `readRaw(key): string | undefined`，返回未解析的原始字符串；验证：`tests/domain.Persistence.test.ts` 用 DP 替身覆盖「键缺失」「值非字符串」「正常字符串」三种情况
- [x] 4.2 在 `scripts/engine/RecordStore.ts` 定义备份键前缀 `BACKUP_PREFIX = "mp:backup:"` 与 `backupKey(botId, fromVersion)`，实现 `writeBackup`/`listBackupKeys`/`deleteBackups`，单条备份沿用 `Dp` 的 30 KB 检查；验证：键名形如 `mp:backup:7:v1`，`listBackupKeys(7)` 只返回该假人的备份键
- [x] 4.3 实现备份保留上限 2 代：写入新备份后按版本号排序删除多余项；验证：连续产生三份备份后 `listBackupKeys` 长度仍为 2，且保留的是版本号最大的两份
- [x] 4.4 删除 `RecordStore.sanitize()`，把 `loadRecord` 与 `loadAll` 改为「`readRaw` → `JSON.parse` → `detectVersion` → 过新/非法跳过 → 低版本备份+迁移+按 v2 校验 → 标记待回写」；验证：`grep -n "sanitize" scripts/engine/RecordStore.ts` 无残留
- [x] 4.5 让 `loadAll` 返回 `{ records, report, needsWriteBack }`，`report` 含 `migrated`/`failed`（各带 `botId` 与 `reason`）/`tooNew`/`backupFailed` 分项计数；验证：`tests/domain.Persistence.test.ts` 用包含「正常 v2」「待迁 v1」「过新 v3」「坏 JSON」四类记录的替身断言各分项计数
- [x] 4.6 `deleteRecord` 改为连带 `deleteBackups(botId)`；验证：单测断言删除后该假人的记录键与备份键全部消失

## 5. 写入口与启动流程

- [x] 5.1 `SaveGate` 增加 `loadAllForBoot(): { records, report }`：内部调用 `RecordStore.loadAll`，对 `needsWriteBack` 的每条记录经 `writeRecord` 回写一次；验证：单测用替身断言回写次数等于待回写条数，且回写前记录已通过 `validateRecord`
- [x] 5.2 `SaveGate` 透传迁移报告并在回写失败时把该记录从 `records` 中剔除、计入 `failed`；验证：单测注入一个必然抛错的 `writeRecord`，断言该记录不进入返回的 `records`
- [x] 5.3 修改 `Lifecycle.startupReconcile` 使用 `loadAllForBoot`，把报告分项写入启动日志；失败记录不得进入 `runtime.records`；验证：日志格式包含「迁入 N / 失败 N / 过新跳过 N / 备份失败 N」，失败项含 `botId` 与原因
- [x] 5.4 确认 `VaultRelocation` 等单条读取路径（`saveGate.loadRecord`）同样走版本识别与迁移，不返回旧结构；验证：单测构造 v1 记录后调用 `loadRecord`，返回记录 `recordVersion === 2`

## 6. 可观测性与命令

- [x] 6.1 把 `scripts/interface/Commands.Admin.ts` 的 `mp:migrate` 扩展为两段式输出：旧包键空间导入结果 + 记录版本迁移结果（复用 5.x 的报告结构）；验证：无旧键且无待迁记录时输出「无记录可迁」，不写任何备份键
- [x] 6.2 迁移命令重跑幂等：已迁移记录再次执行不产生新备份、不改写记录键；验证：单测连续执行两次，断言第二次 `migrated` 与 `backupFailed` 均为 0，且记录键内容前后一致

## 7. 集成验证

- [ ] 7.1 运行 `npx tsc --noEmit`、`npm test`、`npm run lint`、`npm run build`；验证：全部通过，无新增告警
- [x] 7.2 实机验证迁移闭环：`npm run test:game -- --case migrate:v1-upgrade` 通过——备份键内容为迁移前原文、回写后盘上为当前结构；验证：脚本退出码 0，实时日志 `MP3_TEST|...|case=migrate:v1-upgrade|ok=1`
- [x] 7.3 实机验证降级保护：`npm run test:game -- --case migrate:too-new` 通过——过新记录被跳过且原键字符串逐字不变；验证：脚本退出码 0，且用例内「原键逐字保留」断言通过
- [x] 7.4 确认版本号未被本次改动带动：`mods/mockplayer3/package.json` 与两份 `manifest.json` 的 `version` 仍为 `3.0.33`；验证：三处版本号一致

## 8. 实机验证基建（让迁移闭环可自动跑）

- [x] 8.1 新增 `scripts/testing/kit.ts`（用例注册/断言/单行结果格式，零游戏依赖）与 `scripts/testing/cases/RecordMigrationCases.ts`（7 条 DP 真读写用例），入口 `/scriptevent mp:recordtest`；验证：`tests/testing.Kit.test.ts` 覆盖格式与调度、`npx tsc --noEmit` 通过，用例不触碰测试维度
- [x] 8.2 新增 `scripts/game-test.mjs` 闭环脚本（构建 → 同步 BP/RP 到开发包目录 → `/reload` → 触发脚本事件 → 抓实时日志），并注册 `npm run test:game`；验证：`node scripts/game-test.mjs --check` 能给出环境结论，`npm run test:game -- --case list` 可用
- [x] 8.3 在游戏运行时跑通一次全量：验证：`npm run test:game` 退出码 0，`MP3_TEST|...|summary|total=7|pass=7|fail=0`

## Workflow follow-up

- 归档前运行 `openspec validate add-record-version-migration --strict` 与 `openspec validate --specs --strict`。
- 归档该 change，确认 `openspec/specs/mockplayer3-persistence/spec.md` 已由主 spec 吸收。
- 归档后按 `openspec/config.yaml` 的 lifecycle 动作把「记录版本迁移链」的可复用结论并入 `docs/research/`，如本轮无踩坑则跳过 pitfalls。
