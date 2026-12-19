# 参考实现逐函数对照清单（FakePlayer → mockplayer3）

**用途**：任何行为不一致都必须回到本表；每条写明参考位置的源码与我们的落点。
「同」= 语义一致（可能函数名不同）；「补」= 曾缺失、本轮已补；「待」= 未完成。
参考根：`gitRepos/FakePlayer/mods/fakeplayer/src/fakeplayer/`

## A. ticking 实体适配（adapter/ticking.js）

| # | 行为 | 参考 | 我方落点 | 状态 |
| --- | --- | --- | --- | --- |
| A1 | 生成：`spawnEvent` 选半径组，tags 打标记+主人`_rN`；打标签失败即移除实体 | `spawnTicking` | `engine/TickingBody.spawnTicking` | 同 |
| A2 | 枚举：跨全部维度按标记 tag 找，坏标签容错 | `listTickingOf` | 同 | 同 |
| A3 | 全量枚举（孤儿清理用） | `listAllTicking` | 同 | 同 |
| A4 | 移除：`isValid` 幂等，失败带原因 | `removeTicking` | 同 | 同 |
| A5 | 合体：已骑乘短路 → `addRider`；返回 false 时回读乘客；维度守卫 | `mountTicking` | 同 | 同 |
| A6 | 解体：`ejectRiders()` 全移出，**不同帧复查**，不改位置 | `dismountTicking` | 同 | 同 |
| A7 | ticking 单独传送 | `teleportTicking` | 同 | 同 |
| A8 | 判定是否本模组 ticking（typeId+tags） | `isTickingEntity` | 同 | 同 |

## B. ticking 纯逻辑（core/ticking.js）

| # | 行为 | 状态 |
| --- | --- | --- |
| B1 | 标签构造/解析（`_r2..6`，容错） | 同 |
| B2 | 七态计划表（离线/存活/待重生/实体缺失/传送窗口） | 同 |
| B3 | 半径一致性（读不出半径=不一致） | 同 |
| B4 | 收敛打分（半径对+已合体=3 > 半径对=2 > 其它=1，稳定序） | 同 |
| B5 | 孤儿判定（初始化前不判、无主标签=孤儿、主人离线=孤儿、缺查询保守保留） | 同 |
| B6 | AABB → 方块枚举（center/extent 半长） | 同 |
| B7 | 传送门 id 集合（portal/end_portal/end_gateway） | 同 |

## C. 心跳与对账（manager.js）

| # | 行为 | 参考 | 状态 |
| --- | --- | --- | --- |
| C1 | 心跳 20 刻；位置检查 + ticking 对账 | `HEARTBEAT_TICKS`、`heartbeat()` | 同 |
| C2 | 对账**同步**执行（不插 await，避免多入口各自生成） | `reconcileTicking` | 补 |
| C3 | 未加载区块 → 本轮 deferred，不标异常 | 同 | 同 |
| C4 | 多余收敛到一只；半径不符重建 | 同 | 同 |
| C5 | 传送窗口内整轮跳过 | 同 | 同 |
| C6 | **碰撞箱接触传送门：无条件解体**（不先问 mounted） | `if (touchingPortal) dismountTickingOf` | 补 |
| C7 | 接触期间不合体，存在性/收敛照常（非整轮跳过） | 本项目规格修订 | 补 |
| C8 | **解体后停到安全点**：x/z 不变、向上取碰撞体积全空气的位置 | 用户给定规则 | 补 |
| C9 | **上下肩后 5 刻不复查**（引擎异步释放） | 检查点 5/10/20 同源 | 补 |
| C10 | **存活假人的 ticking 必须与它同维度**，不同则搬回 | `addRider` 维度守卫 | 补 |
| C11 | 移除 ticking 时**清传送窗口** | `removeTickingOf` | 补 |
| C12 | 合体失败留痕但不刷屏 | `mountTicking` 失败日志 | 补（限流） |

## D. 常加载（core/chunk-load.js + adapter/chunk.js + manager）

| # | 行为 | 状态 |
| --- | --- | --- |
| D1 | 七档、标签/半径映射、ticked 数表 | 同 |
| D2 | 弱加载中心 = 引擎重生点，取实体实际位置+维度 | 同 |
| D3 | 释放顺序：删区 → 停泊 → 清除（两步互不阻断） | 同 |
| D4 | 播种：建 9×9 区 → 等就绪 → 卸载；串行队列 | 同 |
| D5 | 重播种合并窗口 20 刻 + 令牌取消 | 补 |
| D6 | 启动常加载对账：清 `mp_tc_` 残留区 + 在线假人重建通道 | 补 |
| D7 | `kickChunkLoad` 推迟一拍、重读档位/实体、失败带来源 | 补 |
| D8 | 重生窗口：跨区块才切加载中心 | 同 |
| D9 | 位置事件驱动迁移（跨区块）；跨维度搬运 ticking | 同 |

## E. 传送（adapter/spawn.js teleportFakePlayer）

| # | 行为 | 状态 |
| --- | --- | --- |
| E1 | 同区块：不解体，直接写位置 | 同 |
| E2 | 同维度跨区块：解体 → 等座位（5/10/20）→ 传送 → 搬 ticking → 合体 | 同 |
| E3 | 座位未清空：整体推迟，按检查点轮询；超时合回并放弃 | 同 |
| E4 | **跨维度：移除 ticking**（不是搬回合体），下一帧传送，心跳重建 | 补 |
| E5 | 推迟路径完成后回执（成功才登记位置） | 补 |
| E6 | 传送窗口：登记即入、结束即出；**TTL 200 刻**防永久锁死 | 补 |

## F. 位置跟踪（manager checkPosition/dispatch）

| # | 行为 | 状态 |
| --- | --- | --- |
| F1 | 单事件；首次观测只建基线；未变零副作用 | 同 |
| F2 | 先更新基线再派发；派发后写回，写回失败不回滚迁移 | 同 |
| F3 | 五类来源：心跳/受伤/扣血/维度切换/主动动作 | 同 |
| F4 | 位移单入口（`moveBot`），禁止直接 teleportTo | 补 |

## G. 生命周期衔接（manager + 本项目既有限制）

| # | 行为 | 状态 |
| --- | --- | --- |
| G1 | 上线只发 kick（不阻塞）；ticking 由心跳补建 | 补 |
| G2 | 重连恢复重建加载通道 | 补 |
| G3 | 死亡：记录死亡点 + 解体 | 同 |
| G4 | 重生：切窗口锚点 → 归位传送 → 合体 | 同 |
| G5 | 下线/删除：移除 ticking + 释放通道 + 清窗口 | 同 |
| G6 | `/reload` 旧实体离场回声不得撤销在途上线 | 补 |
| G7 | 启动孤儿闸门延后到自动上线之后（60 刻） | 补 |

## 待办（本表「待」项）

- P1 门户观测取证：铺门方式已解决（`dimension.runCommand("setblock ... portal")`，
  实机回读 `minecraft:portal`）；测试点位已迁到 x/z=50000，避开测试维度存储区锚点 (16,0,16)。
  **剩余**：`portal-mount-guard` 的解体断言在游戏关闭前未跑完。
- P2 机内全绿（现 18 条含门旁负向断言）+ 三条阴性断言（无生成失败 / 无重复告警 / 无合体刷屏）。

## 机内用例（对应参考用例）

| 我方用例 | 对应参考用例 | 断言要点 |
| --- | --- | --- |
| `portal-mount-guard` | `ticking:portal-contact-dismounts-and-holds`（第一部分） | 进门后解体、接触期间不合体 |
| `portal-beside` | 同上（第二部分，负向） | 站门旁（碰撞箱不相交）不得解体 |
| `portal-dismount` | `ticking:portal-cross-dimension-relocates` | 跨维度后 ticking 与假人同维度 |
| `three-step-teleport` | 传送三步 | 同维度跨区块：解体→搬→合体 |
| `dedupe-1to1` | 收敛 | 多只收敛到一只 |
| `kick-deferred` | kick 延迟 | 当刻不建立、下一拍建立 |

## H. 自造项审计（本轮）

| 我方自造 | 参考是否有 | 处理 |
| --- | --- | --- |
| 播种队列的 1 刻启动延迟 / 任务间隔 | **无**（参考只有互斥 + 取出时重读） | **已删**；队列改为「入队去重不覆盖 + 取出时重读记录 + 无任何 sleep」 |
| 「重复入队用最新快照覆盖」 | 无（参考命中即跳过） | **已改**：命中即跳过，位置新鲜度由取出时重读保证 |
| 自动出图的「预期加载偏移」 | 无 | **已删**；改为参考原语 `waitForChunk` + 该档位 ticking 是否存在 |
| 传送窗口 TTL 200 刻 | 无 | 保留，**用户要求的防死锁**，已在设计记录 |
| 启动孤儿闸门 60 刻 | 无（参考启动即标记） | 保留，**用户要求的自动上线顺序**，已记录 |
| 重启自动上线延迟 40 刻 | 无（参考删除了该功能） | 保留，**用户要求加回** |
| 改档后 2 刻出图 | 无 | 保留，**用户本次要求**；就绪判据已改用参考原语 |

## I. codegraph 对读：ticking 对账结构（本轮）

| # | 参考（manager.js） | 我方（修复前） | 处置 |
| --- | --- | --- | --- |
| I1 | `:2156` 传送窗口**或**碰门 → `return deferred`，什么都不做 | 碰门时在内部解体/停靠/记日志 | **已改**：整轮让路；解体由调用方先做 |
| I2 | `:1966` 心跳先 `dismountTickingOf` 再对账 | 对账内部解体 | **已改**：Scheduler 先 `dismountAllTicking` 再传判定 |
| I3 | `:2267` 维度不同 → `deferred`，不搬 | 主动搬回并等 5 刻 | **已改**：只延后，搬运交给位置事件 |
| I4 | 无 5 刻安定窗口、无安全点停靠、无合体失败限流 | 三者都有 | **已删** |
| I5 | `:2314` `isMountedOn` 只读 `minecraft:riding` | 先读 `getRiders()` 再回退组件 | **已改回**组件单读 |
| I6 | 生成后不复查；1:1 靠同步执行与单入口 | 生成后复列收敛 + 警告 | **已删** |

## J. codegraph 对读：常加载常量与档位（本轮）

逐项一致（参考 `core/chunk-load.js` ↔ `domain/ChunkLoad.ts`）：

| 项 | 参考行 | 我方行 | 结论 |
| --- | --- | --- | --- |
| 七档取值与顺序 | `:31-74` | `CHUNK_LOAD_MODE` / `CHUNK_LOAD_MODES` | 一致 |
| `ticking-2_3` 实际半径 3（查表不解析） | `:111-116,145-151` | `TICKING_RADIUS_OF_MODE` / `tickingRadiusOf` | 一致 |
| `TICKED_CHUNKS`（3/57/49/81/121/165） | `:273-284` | 同名表 | 一致 |
| 标签/说明/默认档 | `:203-237,195` | `CHUNK_LOAD_LABEL` / `HINT` / `FORM_DEFAULT_CHUNK_LOAD` | 一致 |
| 继承区半径 4、区前缀 `mp_tc_`/`mp_work_`、播种超时 100 | `:292,AREA_ID_PREFIX,SEED_TIMEOUT_TICKS` | 同名 | 一致 |
| `chunkLoadLayersOf` / `needsTickingLayer` / `needsInheritLayer` | `:878-894,129-131` | 同名 | 一致 |

下一步待对读：`transitionPlanOf` / `APPLY_TIMING` / `needsWindowAnchor` / `crossesChunk` 的转移与窗口判定。

## K. codegraph 对读：档位应用 `applyChunkLoadChange`（本轮）

| # | 参考（manager.js） | 我方（修复前） | 处置 |
| --- | --- | --- | --- |
| K1 | `:987-990` RELEASE 只做释放 | 释放后额外 `reconcileTicking` | **已删** |
| K2 | `:996-1000` 延后路径只回提示，不拆层 | 先删继承层、对账 ticking | **已删** |
| K3 | `:1008-1023` 建立/删继承后不对账 ticking | 主动 `reconcileTicking` | **已删** |
| K4 | `:1003` `anchorAt` 用 `pointOfEntity ?? pointOfRecord` | 只用实体位置，无实体即失败 | **待改**（下一轮） |
| K5 | `:959` 转换判定完全由 `transitionOf` 决定分支 | 同（一致） | 一致 |

验证：`application.ChunkLoadService` 18 条、全量 644 条离线全绿。

## L. codegraph 对读：传送封装与锚点兜底（本轮）

| # | 参考（adapter/spawn.js / manager.js） | 我方（修复前） | 处置 |
| --- | --- | --- | --- |
| L1 | `spawn.js:417-617` 只有三步：解体 → 等座位（5/10/20）→ 传送 → 搬 ticking → 合体 | 我加了「跨维度先 removeTicking + 下一帧传送」分支 | **已删**；跨维度回到同一条三步（`removeTicking` 端口一并删除） |
| L2 | `:523-530` 座位超时后 `giveUp` 把 ticking 合回 | 同 | 一致 |
| L3 | `:628-636` `countPassengers` 读 `rideable.getRiders()`，读不到按 0 | 同 | 一致 |
| L4 | `manager.js:1003` `anchorAt` 取 `pointOfEntity ?? pointOfRecord` | 只有实体位置，无实体直接失败 | **已补** `recordPointOf` 端口与兜底 |

验证：teleport 引擎 9 条 + 服务 6 条、全量 644 条离线全绿。

## M. codegraph 对读：位置跟踪（本轮）

| # | 参考（manager.js） | 我方（修复前） | 处置 |
| --- | --- | --- | --- |
| M1 | `:1051` 只看实体是否存在，无「离线」门槛 | 先判在线标记，离线直接跳过 | **已删门槛** |
| M2 | `:1073-1087` 先判移动，再构造载荷并派发 | 先构造载荷再判未变 | **已调顺序** |
| M3 | `:1295-1301` 跨区块只迁移加载 | 迁移后再补一次 ticking 对账 | **已删** |
| M4 | `:1083-1085` 基线先更新再派发 | 同 | 一致 |
| M5 | `:1140-1151` 写回失败只记异常、不回滚迁移 | 同（写回返回 false 时警告） | 一致 |
| M6 | `:1311` 跨维度判据用载荷起止维度 | 同 | 一致 |

验证：`application.PositionTracker` 11 条、全量 644 条离线全绿。

## N. codegraph 对读：继承层播种链（本轮）

| # | 参考（manager.js / adapter/chunk.js） | 我方 | 处置 |
| --- | --- | --- | --- |
| N1 | `:509-516` `enqueueSeed`：队列已有同 id → **跳过** | 同（Map has → return） | 一致 |
| N2 | `:542-570` 串行互斥；取出时重读记录、判档位 | 同（互斥 + latestRequest + mode 复核） | 一致 |
| N3 | `:757-791` 播种体：中心取 `pointOfEntity ?? pointOfRecord`；失败带原因；成功才记 `seededModes` | 中心已补记录兜底；失败原本静默 | **已补**：执行结果 `onSettled` 记日志；`seededModes` 参考中只写不读，属死状态，未移植 |
| N4 | `adapter/chunk.js:356` 建区（同名先删）→ 超时竞速 → **无论成败都删区** | 同（前轮已修） | 一致 |
| N5 | `:807-889` 释放：取消待重播种、撤销队列、**`observedPositions.delete`**、删区、停泊+清中心 | 缺“清位置基线” | **已补** `clearBaseline`（`forgetPositionBaseline`） |
| N6 | `:1436-1444` `kickChunkLoad` **同步建立位置基线**（不能放进延迟回调） | 无 | **已补**：kick 前同步 `setBaseline`，随后一拍延迟建锚+播种 |
| N7 | `:1191,1203-1224` 迁移后 20 刻合并重播种，到期重读档位与记录 | 同 | 一致 |

验证：`ChunkLoadService` + `PositionTracker` 29 条全绿；`tsc` 0。

## O. 继承层播种的“等满再删”（本轮补齐）

参考探针 `mods/probe/src/groups/inheritunload/anchor-migrate.js:14` 的用例描述即完整流程：
「设加载中心 → 建 81 区 → **等满** → 删区得继承层 → 确认稳定」；
`inheritunload/shared.js:107` 有 `waitUntilFull`（轮询已加载格，上限 200 刻）。

生产侧 `seedInheritLayer` 的「建区 → 立即删区」是**不完整**的：区还没把 9×9 拉满就卸载，
卸载后收敛不出 57 格。我方已补：

- 建区成功后轮询 `countSeedAreaLoaded`，直到 `(2r+1)²` 全部加载或 100 刻预算耗尽
- 无论是否等满，**仍然只走唯一卸载点**
- `timedOut` 按竞速胜者判定（超时分支输掉后仍会回调，不能靠它的副作用写标志）
- 未等满时打 warn：`播种区在 N 刻内只加载 x/y，仍按超时删区`

验证：`engine.ChunkLoad` 17/17（含“等满后才删”“超时也必须删”两条）。

## P. 差分对拍：直接 import 参考纯函数（本轮）

新增 `tests/reference.Differential.test.ts`：把参考 `core/chunk-load.js`、`core/ticking.js`
直接 import，对同一批输入逐函数比较输出（命名空间 `fp` ↔ `mockplayer3`、`fakePlayerId`
↔ `botId` 做等价翻译；参考仓库不存在时整组跳过）。

抓出并修复的真实差异：

| 函数 | 差异 | 处置 |
| --- | --- | --- |
| `tallyChunks` | 我方只认 `entry.chunkLoad.mode`，参考认 `entry.mode` 与裸字符串 → 统计恒 0 | 已改成两种都认 |
| `ringStatsOf` | 参考的第二个参数是「返回到第几环（含）」，我方按网格尺寸输出、忽略该参数 | 已按参考语义改 |
| `isTickedChunk` / `isPlayerChunk` / `toViewCells` / `ringOf` / `ringSizeOf` / `outermostLoadedRing` / `overflowsWindow` / `checkChunkLoad` / `buildPositionChangePayload` / `chunkOf` / `chunkCoordOf` / `parkPoint` / `seedRectOf` / `checkSeedRect` / `isSeedTimedOut` / `planChunkLoadApply` / `defersChunkLoad` / `tickingPlanOf` / `convergeTicking` / `radiusConsistencyOf` / `orphanCheckOf` / 标签函数 | 差分全等 | — |

补齐的缺失导出（参考有、我方无）：`CHUNK_LOAD_MODES_V4`、`modeParamsOf`、
`RESPAWN_OUTCOME`、`classifyRespawn`、`isRespawnAlive`。

验证：差分 5 组全绿；全量离线见下一轮结果。

## Q. 调用顺序对拍（本轮）

用带顺序日志的端口桩，把「步骤顺序」也变成断言：

| 流程 | 参考顺序 | 发现 |
| --- | --- | --- |
| 播种 | 前置删同名 → 建区 → 等满 → 唯一卸载 | 一致 |
| kick | **同步建基线** → 延迟 → 建锚 → 等就绪 → 播种 | 一致 |
| 释放 | 撤队列 → **清位置基线** → 删区 → 停泊 → 清锚 | 我方原先**漏了清基线**；已补 |

验证：`engine.ChunkLoad` 18/18、`application.ChunkLoadService` 20/20、全量 655/655。

## R. codegraph 对读：上线/下线顺序（本轮）

| # | 参考（manager.js） | 我方（修复前） | 处置 |
| --- | --- | --- | --- |
| R1 | `:3472` **先 `releaseChunkLoad`**（删区→停泊→清锚），`:3493` 才 `removeTickingOf` | 顺序相反（先 removeTicking 再 release） | **已对调** |
| R2 | `:1896-1899` 上线成功后**先 `online=true` + `saveRecord`，再 `kickChunkLoad`** | kick 时 `declaredOnline` 仍为假，第 8 步才置真 | **已改**：kick 前先置内存标记；落盘仍等 epoch 提交（SaveGate 在 epoch<1 时挡常规写，这是本项目的门控适配） |
| R3 | 下线体不读姿态、不写位置（只靠先前位置事件） | 我方下线前读实体姿态并 `recordObservedMove` 写回位置 | **保留**（有意增强：保证重启位置不丢；已在清单标注为差异） |
| R4 | 下线开头撤销待重生/待重建 | 我方无这两类定时器（会话状态机接管） | N/A |
| R5 | 上线/重建走串行队列 `submitBatch`（批 16、批间 40 刻） | 我方 mailbox + 会话；重启重建已按同参数分批 | 已对齐（前轮） |

验证：全量离线 655/655；`tsc` 0。

## S. codegraph 对读：重生链（本轮）

| # | 参考（manager.js:3792-3933） | 我方 | 处置 |
| --- | --- | --- | --- |
| S1 | `:3847-3860` `respawn()` 成功后**立刻补标签**（自检，失败不改判重生结果） | 补标签在 20 刻后的尾段 | **已前移**到 respawn 成功处；尾段只补潜行 |
| S2 | `:3814-3822` 重生前同步切窗口锚点（跨区块才切、none 不切） | 同（`switchAnchorForRespawn` 在 respawn 调用前） | 一致 |
| S3 | `:3862-3872` 回家传送带维度、走 teleportFakePlayer 三步 | 走 `moveBot`（唯一入口，三步 + 位置事件） | 语义一致 |
| S4 | `:3883-3894` NOT_HOMED → 标异常、不派发位置事件、结果仍算“已复活” | 传送失败只 warn，仍 ACTIVE；无 anomalies 集合（本项目用会话状态表达） | 一致（异常标记为架构差异） |
| S5 | `:3734-3765` 重生**推迟 20 刻**再执行 | 我方在 entityDie 窗口内立即 respawn，20 刻后才做回家尾段 | **有意差异**（既有约束 F-04：重生必须在死亡回调窗口内同步完成），已记录 |
| S6 | `:3914-3919` 主动位移后同步基线、删 `seededModes` | 基线由 `registerActiveMove` 同步；无 seededModes（参考仅写不读） | 一致 |

验证：`tsc` 0，全量离线 655/655。

## T. 启动链与跨维度搬运（本轮）

### T1 启动顺序

| 参考 | 我方 | 结论 |
| --- | --- | --- |
| 读盘 → `restore`（首批重建同步 spawn）→ `reconcileTickingAll` → `reconcileChunkLoad` → 心跳 | 迁移 → `startupReconcile`（自动上线**异步**分批）→ 门闸 60 刻 → `reconcileTickingAll` → `chunkLoadReconcile` → 事件桥 → 时钟 | 顺序同构；两处**有意差异**：① 自动上线异步（mailbox），首批不在 reconcile 前完成——由每只上线自己的 kick + 心跳补齐；② 孤儿闸门延后 60 刻（防误删在线 ticking，已记录） |

### T2 `relocateTickingAcrossDimension`（参考 manager.js:1333-1387）

| # | 参考 | 修复前 | 处置 |
| --- | --- | --- | --- |
| U1 | `:1348-1377` **自己 `teleportWindows.add` + finally delete** | 遇窗口直接 return | **已改**：自开自关，异常也关 |
| U2 | `:1343-1346` 目标取**实体实际位置** `pointOfEntity ?? to` | 直接用载荷坐标 | **已改** |
| U3 | `:1336-1338` 先校验实体有效（无效直接返回） | 无显式校验 | 已由 `pointOf` 承担（读不到即返回） |
| U4 | `:1352-1374` 逐只：维度不同才传送、失败 warn+continue、随后**无条件合体**并计数 | 同 | 一致 |

验证：`TickingReconciler` 27/27；全量离线见本轮结果。

## U. 事件映射与离线集成（本轮）

### U1 事件意图映射（参考 core/transition.js）

| 事件 | 参考 | 我方 | 结论 |
| --- | --- | --- | --- |
| `spawn` | `:79-81` 一律 `REEVALUATE`（只重新观测状态，不强制上线） | `handleSpawn` 对已在线会话直接返回；对引擎自发重连走恢复链 | 语义等价且更完整（重连恢复通道）；已记录 |
| `leave` | `:83-87` 已离线→NONE，否则重判 | `handleLeave` + 在途离场回声忽略 | 一致（回声为实机修复） |
| `die` | `:69-77` 死亡→respawn/remove，否则重判 | 死亡窗口内立即 respawn（F-04） | 已有意差异（S5） |
| `health` / `load` / `heartbeat` | 一律重判 | 心跳对账；扣血触发位置检查 | 一致 |
| `dimension-change` | `:100-102` NONE（位置检查在事件前） | 同上（checkPosition 先行） | 一致 |

### U2 新增离线集成测试（不依赖游戏）

`tests/application.Integration.inheritMove.test.ts` 用**真实** `PositionTracker` +
`ChunkLoadService` + `SeedQueue`，只把引擎动作换成记录替身，验证：

1. 传送 → 主动位移派发 → `migrateChunkLoad` 迁锚点 → 排 20 刻合并 → 到点**用新位置**重播种 → 记录位置同步落盘
2. 下线捕获在**基线为空**（刚重载）时也必须写回当前坐标 → 修复“重启回原点”

两条均通过；全量离线见本轮结果。

## V. 视图渲染差分（本轮）

| # | 参考（core/chunk-load.js:1514） | 修复前 | 处置 |
| --- | --- | --- | --- |
| V1 | `buildViewGrid(cells, symbols = VIEW_SYMBOL, colors = VIEW_COLOR)` 支持自定义符号/色表 | 只接受 cells，颜色符号写死 | **已加参数并贯通**；默认值不变 |
| V2 | 逐格渲染（中心格优先、每格独立色码并复位） | 同 | 差分全等 |

新增差分用例：分布图渲染逐格一致（含自定义符号表）。

未纳入差分：`buildViewReport`（输入是组合报告对象，形状与文案更多，留待单独对读）。

## W. 加载范围报告对读（本轮）

`buildViewReport` 用等价输入（参考 `fakePlayerId = "Bot #<id>"`）逐行差分：
5/9/17 三档网格 × 5 种档位 × 有限坐标 × centerFromRecord × playerChunks，
共 120 组，**16 行报告逐行一致**（标题/定位/汇总/分布图/图例）。

| # | 差异 | 结论 |
| --- | --- | --- |
| W1 | 坐标含 `NaN` 时：参考 `toFixed(1)` 打出 `"NaN"`，我方打 `"?"` | **有意保留**：不把 NaN 泄漏给玩家；已从差分输入中剔除并记录 |

## X. 有意差异总表（交付前必须逐条知情）

以下差异**不是漏做**，是明确决策；每条都写了依据与影响面。

| # | 差异 | 参考 | 我方 | 依据/影响 |
| --- | --- | --- | --- | --- |
| X1 | 命名空间 | `fp:` / `fp_tc_` | `mockplayer3:` / `mp_tc_` | 包名不同；差分测试已做双向翻译 |
| X2 | 身份类型 | 字符串 `fakePlayerId` | 数字 `botId` | 本项目记录模型；契约行为一致 |
| X3 | 重生时机 | 死后再排 20 刻 | 死亡回调窗口内立即 respawn，20 刻后回家 | 既有约束 F-04，已记录（S5） |
| X4 | 下线位置捕获 | 不读姿态 | 下线前读姿态并写回位置 | 保证“重启回上次位置”，已记录（R3） |
| X5 | 推迟传送的收尾 | defer 回调只执行 move，不派发位置事件 | 完成后回执 `onDeferredComplete` 派发位置事件 | 修正“推迟路径不迁移加载”的隐患；已记录（L 段附近） |
| X6 | 启动自动上线 | restore 首批同步 spawn | 异步分批（首批立即提交，后续 40 刻/批） | 本项目 mailbox/会话模型；批参数与参考一致（R5/T1） |
| X7 | 启动孤儿闸门 | 启动即标记 initialized | 延后 60 刻再清孤儿 | 防 `/reload`/自动上线窗口误删在线 ticking（实机事故） |
| X8 | 碰门停车 | 只解体，TK 留在原地 | 解体后把 TK 挪到门外上方安全点 | 用户明确要求；`safeSpotAbove` 按 AABB 全空气判定 |
| X9 | 坐标 NaN 显示 | 打印 `"NaN"` | 打印 `"?"` | 不把 NaN 泄漏给玩家（W1） |
| X10 | 异常集合 `anomalies` | 有（状态面板用） | 无（用会话状态表达） | 本项目状态机模型（S4） |
| X11 | `seededModes` | 有（只写不读） | 无 | 参考中属死状态 |
| X12 | 终态 seeding 结构 | manager 直调 adapter | 服务层 + 端口装配 | 分层不同，行为顺序已按 Q 段对拍 |

## Y. 参考导出覆盖（本轮收口）

| 模块 | 覆盖情况 |
| --- | --- |
| `core/chunk-load.js` 全部导出 | 常量 + 30 个函数均差分或逐行对读；`buildViewReport` 120 组逐行一致 |
| `core/ticking.js` 全部导出 | 差分全等（计划/收敛/孤儿/标签/门方块/AABB） |
| `core/transition.js` | 事件映射逐条对读（U1） |
| `adapter/ticking.js` | spawn/list/mount/dismount/remove/teleport 逐行对读（A 段） |
| `adapter/chunk.js` | 建区/等满/删区/锚点/`isChunkLoadedAt`/`waitForChunk` 逐行对读（D/K/N/O） |
| `adapter/spawn.js` | `teleportFakePlayer` 三步、检查点、放弃合回逐行对读（L） |
| `manager.js` 相关段 | 对账/门户/位置/心跳/上线/下线/重生/启动/搬运逐段对读（C/F/I/M/R/S/T/U） |

## Z. 防回归与真机一键检查（本轮）

### Z1 顺序策略测试（`tests/policy.Order.test.ts`，9 条）

把本变更修过的**步骤顺序**固化成源码断言，行为测试覆盖不到的顺序由它兜底：

- 下线：释放加载资源 → 移除 ticking（`:3472→3493`）
- 上线：在线标记先于 kick（`:1896-1899`）
- 重生：respawn 成功后立刻补标签，尾段不得重复补
- kick：同步建基线 → 延迟建锚播种
- 释放：撤队列 → 清基线 → 删区 → 停泊 → 清锚
- 播种：等满 → 唯一卸载点（且受同一超时预算）
- 跨维度搬运：窗口自开自关（try/finally），遇窗不返回
- 心跳：判门 → 解体+停靠 → 对账（传达判定）
- 碰门：座位未空不搬；先解体，隔 2 刻再尝试停靠

### Z2 位置落盘机内用例

新增 `chunkload:position-persist`：主动位移后同时断言**内存记录**与
`saveGate.loadRecord`（从存档读回）的坐标都已更新——重启读回的就是这条。

### Z3 一条命令跑真机三查

`node tools/live-check.mjs [--reload]`：游戏在前台时只跑两条短用例
（`inherit-move`、`position-persist`）并抓取 `diag-portal` 读数，超时/失败
返回非零退出码。不跑全量、不常驻后台。

验证：全量离线 668/668；脚本 `node --check` 通过。

## AA. 记录档位读取对读（本轮）

| # | 参考（core/record.js） | 修复前 | 处置 |
| --- | --- | --- | --- |
| AA1 | `:401` `chunkLoadOf` 支持**裸字符串**（未迁移旧记录直接存 `"weak"`） | 只认 `{ mode }` 对象，字符串一律回退 `none` | **已补**字符串分支 |
| AA2 | `defaultChunkLoad()` / `normalizeChunkLoad()` / `chunkLoadConfigOf()` | 我方没有这三个导出 | **已移植**（保留扩展键、非法值回退默认） |

验证：新增差分用例「记录里的档位读取/归一（含裸字符串旧记录）」，8 组差分全绿。

## AB. 安全点边界用例（本轮）

`engine.Portal` 新增两条边界断言，锁死“停到门外”的空间判据：

1. 门方块 + 门框实心块都要跳过，落点必须越过框顶（`y=69..72` 实心 → 返回 `73`）
2. 框顶再高一格实心时继续上移（`69..73` 实心 → 返回 `74`）
3. 既有：碰撞体积跨格时按 AABB 全空气判定；全程实心返回 `undefined`（保持原地，不硬塞）

验证：`engine.Portal` 5/5。

## AC. 格式化与断言健壮性（本轮）

- 本次改动/新增的文件统一过 `prettier --write`（项目整体存在既有的 prettier 漂移，未纳入本变更，
  避免制造与行为无关的全仓 diff）
- 顺序策略测试改为**空白不敏感**匹配（`squeeze` 后再比对）：格式化不得让顺序断言失效；
  播种顺序断言改为函数名级定位 + 先后比较
验证：`policy.Order` 9/9、全量离线 671/671；已重新 build + 同步。

## AD. 装配层漏项与真机结果（17:15–17:16）

### 根因

`setSeedQueuePorts` 漏装配 `latestRequest`，默认 `() => undefined` → 出队即判
「记录已删除或档位不符」跳过。表现：迁移锚点、20 刻合并都正常，
**57 区永远不重建**，日志只有「播种跳过」。

为何此前没抓到：单测/集成测试都**自己注入端口**，绕过了 Composition 的真实装配。
已补装配与“装配层”策略断言（`policy.Order` 10/10，检查 `latestRequest:` 存在）。

### 真机证据（17:15–17:16）

- `chunkload:inherit-move`：`ok=1 asserts=4`；日志
  `17:15:51 加载迁移：bot=254 锚点=62000,62000` →
  `17:15:52 重播种：bot=254 中心=62000,62000` → `播种完成`（新位置重建 + 旧位置释放断言包含在 4 条内）
- `chunkload:position-persist`：`ok=1 asserts=7`（内存记录 + 存档读回坐标均更新）
- 碰门读数：当前没有 ticking 假人站在真门里（`tickingPos=无`），停车待手工场景复测

## AE. 继承层是否支持跨维度迁移（本轮）

**支持**，判据链：

1. 位置事件载荷的 `crossesChunk` 由 `crossesChunk(from,to)` 计算，**维度不同即 true**
   （domain/Location.ts，与参考 core/chunk-load.js:623-630 同语义）
2. 订阅者只在 `crossesChunk` 为真时 `migrateChunkLoad` → `anchorAt` 取实体**新维度**位置设锚点
3. 20 刻合并后 `seedInherit` 取到期时的实体/记录位置 → 播种在**新维度**建区；
   旧维度同名区在播种前按 areaId 清理

离线证据：`application.Integration.inheritMove` 新增跨维度用例——
从 overworld 切到 nether 后：记录维度写回净界、锚点维度为 nether、20 刻合并排出、
播种中心维度为 nether 且坐标为目标点。集成 3/3。

真机：同维度继承迁移已跑通（17:15 `ok=1`）；**跨维度继承重建尚未真机复跑**
（此前只验证过跨维度时 ticking 搬运，不是 57 区重建）。

## AF. 孤儿/多余 ticking 维护（本轮）

| # | 参考 | 修复前 | 处置 |
| --- | --- | --- | --- |
| AF1 | 孤儿两通道：启动 `reconcileTickingAll` 清扫 + `adapter/events.js:139-177` 的 `entityLoad` | `Bridges` 有 `onTickingLoaded`，但 `main.ts` **没接线** | **已接线** |
| AF2 | 心跳只做在线假人对账，不扫全量孤儿 | 心跳每 20 刻周期性全量扫，按 `declaredOnline` 判主人；上线管线中 ticking 可能先于声明出现 → **误删窗口** | **已删周期扫**；启动清扫保留（60 刻闸门后） |
| AF3 | 多余按打分收敛一只 | 同（`convergeTicking`，1:1 用例） | 一致 |

验证：孤儿测试（初始化闸门/无主/主人离线/在线保守保留/迟到通道）、1:1 收敛；全量离线 676/676。

## AG. 真机全量套件（17:30–17:31，本会话）

`chunkload:all`：**total=20 pass=20 fail=0**（37211ms），包含：

- `inherit-move`：`ok=1 asserts=4`（传送后 57 区在新位置重建、旧位置释放）
- `position-persist`：`ok=1 asserts=7`（内存记录 + 存档读回坐标均更新）
- `dedupe-1to1`、`kick-deferred`、`auto-report`、`cold-start`、`three-step-teleport`、`respawn-return` 等其余 18 条

仍未取证的两项（交付门要求）：

1. **碰门停车**：需 a ticking 假人站在**真实**传送门里后跑 `diag-portal`；
   历史 15:11 有读数（`riders=[] / tickingTouch=false / tickingPos 在门上方`），本轮未复现该场景
2. **真实重启回原位**：磁盘写回已由 `position-persist` 与离线集成证明；退出世界重进这一步是手工确认

## AH. 位移唯一入口审计（本轮）

| 检查 | 结果 |
| --- | --- |
| 引擎写位置 `ops.teleportTo(` | 生产代码**只有** `Composition.ts` 的 `moveTo` 端口（测试夹具除外） |
| 位移发起 `moveBot(` | 只有 `Movement.ts`（定义）与 `Lifecycle.ts`（重生回家、`teleportBot`） |
| 位置事件 `botPositionChanged` 派发 | 只有 `Composition.ts` 一个出口（PositionTracker dispatch 端口） |
| 事件订阅者 | 统一做 `migrateChunkLoad`（跨区块/跨维度）+ `relocateTickingAcrossDimension` |
| 测试夹具 | `scripts/testing/cases` 允许直接摆位（被扫描排除） |

新增 `policy.Order` 断言把上述三点锁死（13/13）；全量离线 678/678。

## AI. 写姿态前等待区块就绪（本轮补齐）

| # | 参考要求 | 我方落点 | 状态 |
| --- | --- | --- | --- |
| AI1 | `fakeplayer-lifecycle-sync`「位置变化后写入姿态前等待区块就绪」：写姿态前必须确保所在区块已加载（未加载区块内姿态写入被引擎静默归零） | `application/ChunkLoadService.waitForPoseReady` → `interface/Kit.performSyncPose` | 补 |
| AI2 | 顺序「设置加载中心 → 等待区块就绪 → 写姿态」 | `performSyncPose`：`teleportBot`（位置事件→`migrateChunkLoad`→`anchorAt` 设中心）→ `await waitForPoseReady` → `gaze.forceLook` / `setSwitch(sneaking)` | 补 |
| AI3 | 超时不判失败：仍写姿态并把「区块未就绪」记入结果 | `waitForPoseReady` 返回 `{ready, waitedTicks}`；`performSyncPose` 在 `ready:false` 时仍写姿态并带 `notice` | 补 |

验证：`tests/application.ChunkLoadService.test.ts` 新增 2 条（夹 Y / 无实体不等待 / 超时如实带回）、`tests/policy.Order.test.ts` 新增 1 条（写姿态顺序）；全量 681/681。

## AI. 最终验收（17:55–17:59）

- 碰门停车**真实场景**读数（sim-a 站在下界传送门内）：
  `riders=[]`、`ridingComponent=null`、`mounted=false`、
  `tickingPos=-115.0,85.0,-96.0`（门 81..83，已在门框上方）、`tickingTouch=false`
- 人工脚本“传送进门”用例已删：它会让引擎反复跨维度、刚停好又合体，与真人走入不同；
  保留 `diag-portal` 作为真实场景判据
- 最终机内全量：**total=20 pass=20 fail=0**（17:59:17）
- OpenSpec 任务：**77/77**
- 引擎座位释放等待改为 **5 刻起**，且以 `getRiders` 真值为准；搬后复检仍碰门则继续重试（10 次预算）
- 常规碰门/停靠日志已静默（仅失败 warn）

唯一未做的交付门项：**退出世界重进**的人工确认（磁盘写回已由 `position-persist` 证明）。
