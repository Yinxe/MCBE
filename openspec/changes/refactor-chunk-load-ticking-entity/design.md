# 设计：常加载与坐标模型的机制重构

## 实施纪律

本 change 是机制重构，不是打补丁。实施期遵守两条：

1. **范围内的旧代码可以直接重构**。凡是与参考实现不一致、或本身已不适合新机制的旧结构（例如 `home` 与记录级 `dimensionId`、`EntityOps` 里混着重生语义的 `setSpawnPoint`、`TickingAreas` 的命令通道、`Config` 里的全局半径），一律**就地改写或删除**，MUST NOT 用兼容层、并列字段、双写路径把它包起来。
2. **范围外的机制一律不动**。物品仓（`ItemVault` / `nbt-data-storage`）、工作模式目录与各能力的行为、权限与配额、通知开关、打包与清单、测试框架本身，都不在本次重构范围内；改写不得改变它们的外在行为。确实发生接口耦合并需要动它们时，先记进 `tasks.md` 的收尾检查，再动最小面。

判断标准：改动若让「同一个事实有两个存放处」「同一职责有两条实现路径」「新机制被旧结构包了一层」成立，就是补丁，必须改成彻底的替换。

3. **三方对照后才动笔**。每个模块实施前 MUST 同时读三样东西：参考实现的对应文件（含注释里的实测依据）、本仓规格的对应条款、本仓现有实现里将被替换掉的那部分。只看规格写代码会漏掉参考实现里用注释承载的失败形态与边界（例如「解体是同帧无效」「半径 6 缺四角」），只看本仓代码会把旧结构当成约束。替换时 MUST 逐条回答：旧实现做的每件事，新机制里由谁承担；答不出来的就是漏项，答成「新机制不管，旧代码留着」的就是补丁。

## Context

本次不是给 `mockplayer3` 补功能，而是**换掉两套机制**：常加载由「永续 GameTest + 命令建区」换成「三通道档位模型」，坐标由「家点 + 记录级维度」换成「三个自带维度的独立点」。参考实现与成套规格在 `gitRepos/FakePlayer`，本设计说明它如何落进本仓的架构。

四条既有约束必须承接：

1. **分层纪律**：`domain/` 零游戏依赖且能在 Node 侧直测（`tests/stubs/MinecraftRuntime` 打桩 `@minecraft/*`）；`engine/` 只碰引擎；`application/` 只做编排；`interface/` 只做翻译。
2. **唯一实体入口**：`engine/EntityGateway` 是 `world.getPlayers/getEntity` 的唯一允许出现处；`engine/EntityOps` 是姿态/传送/经验的原子面。
3. **唯一写入口**：`engine/SaveGate`，其余模块只持读视图；`Session.epoch` 守卫在恢复完成前拒一切物品/状态写。
4. **每 tick 回调同步、短、无 await**：`Clock` 单例广播，`Scheduler` 逐会话隔离。

加载判据来自 `docs/research/simulated-player-chunk-loading.md` 的真机实测；本设计引用其结论，不重新验证。

## Goals / Non-Goals

**Goals**

- 常加载只依赖两条引擎原语（`setSpawnPoint` 加载中心、`tickingAreaManager` 继承层）加一只带 `minecraft:tick_world` 的伴生实体（ticking 层）。
- ticking 与假人**站肩合体**、由座位跟随；跨维度传送走「解体 → 传送 → 合体」三步。
- 坐标成为三个独立槽位，位置改变是唯一领域事件，加载跟随只由它驱动。
- 记录与引擎状态分离清楚：记录的档位是意图，引擎侧状态由启动对账与心跳收敛。

**Non-Goals**

- 不改物品仓、工作模式、权限、配额、通知的业务语义（`auxTickingRadius` 与命令建区相关部分除外）。
- 不新建引擎抽象：ticking 只是自定义实体 + 已有原语，不引入新模块依赖。
- 不追求「档位格数可精确承诺」：引擎按设备与并发分配，规格明确只承诺通道建立与移除。

## 端态形态

重构完成后，一个假人与其加载资源的关系是：

```
记录（意图）                     引擎（事实）
─────────────────────────────────────────────────────────────
position / respawnPoint /      ┌─ 弱加载层：setSpawnPoint → 加载中心（恒=当前位置）
deathPoint（三个独立点）        ├─ 继承层：tickingAreaManager 建 9×9 区 → 卸载 → 留 57 格
chunkLoad: { mode }   ────────►├─ ticking 层：mockplayer3:ticking 实体（tick_world r=2..6）
declaredOnline / session       └─ 释放：删区 → 迁原点 → 清加载中心
─────────────────────────────────────────────────────────────
位置改变事件（唯一脊柱）→ 加载迁移 + 记录写回 + ticking 归位
```

四条判定各有唯一来源，互不重复判断：

| 判定 | 唯一来源 | 消费点 |
| --- | --- | --- |
| 该档位需要哪几层 | `chunkLoadLayersOf(mode)` | 上线、改档、对账 |
| 档位变化要做哪些动作 | `transitionPlanOf(旧, 新)` | 改档 |
| 该不该有 ticking / 该不该合体 | `tickingPlanOf({state, wantsTicking, inTeleportWindow})` | 心跳、生命周期出口、传送封装 |
| 该不该迁移加载 | 位置事件载荷的 `crossesChunk` | 位置订阅者 |

## 概念映射

参考仓与 `mockplayer3` 的差异集中在「身份、状态与持久化」三处，机制本身可以照搬：

| 参考仓 | 本仓 | 说明 |
| --- | --- | --- |
| `fakePlayerId`（字符串） | `botId`（整数） | 标签派生改为 `mockplayer3:ticking_<botId>_r<半径>` |
| `STATE`（core/state.js） | `domain/State.ts` 的 `LifecycleState` | 新增一层映射到 `TICKING_PLAYER_STATE`（见 D6） |
| `registry` + 记录 | `Runtime.records` + `Session` | `onlineOf(record)` → `record.declaredOnline`；会话态权威在 `Runtime.stateOf` |
| `persist(record)` | `SaveGate.saveRecord` | 位置写回必须经 SaveGate，不能直写 DP |
| 参考仓的编辑器统计与协调器 | `Mailbox`（按 botId 串行） | 改档与位置事件必须与在途上下线不打架（见接缝 §2） |
| `fp:test` | `mockplayer3:test` | 改为行为包 JSON 声明 |
| `fp_tc_` 区名前缀 | `mp_tc_` | 与现有 `mp:` 键空间一致 |
| 参考仓的聊天通知 | `interface/Notify.ts` + `trySendMessage` | 报告仍走聊天栏，措辞走本仓风格 |

**不适用于本仓的参考条目**（本仓没有对应概念，规格里已删除）：

- 「测试假人不参与常加载」「测试假人与业务假人只差一个隔离标记」：本仓的 `scripts/testing/` 是纯 domain 自测入口，不创建假人，没有测试假人概念。

## 算法移植映射

参考仓的算法按本仓分层落位，函数语义与注释一并移植（含实测依据）：

| 参考文件 | 本仓模块 | 移植内容 |
| --- | --- | --- |
| `core/chunk-load.js` | `domain/ChunkLoad.ts` | 档位常量与顺序、半径映射表、标签/说明文案、`TICKED_CHUNKS`、`seedRectOf`、`checkSeedRect`、`areaIdOf`、`chunkCoordOf`、`chunkOf`、`crossesChunk`、`buildPositionChangePayload`、`pointOf`、`needsWindowAnchor`、`APPLY_TIMING` / `planChunkLoadApply` / `defersChunkLoad` / `chunkLoadDeferNotice`、`CHUNK_LOAD_ACTION` / `chunkLoadLayersOf` / `transitionPlanOf` / `transitionOf`、`PARK_POINT` / `parkPoint`、视图组（`VIEW_RINGS`、`VIEW_CELL`、`VIEW_COLOR`、`VIEW_SYMBOL`、`ringOf`、`ringSizeOf`、`isTickedChunk`、`isPlayerChunk`、`toViewCells`、`ringStatsOf`、`outermostLoadedRing`、`overflowsWindow`、`buildViewGrid`、`buildViewReport`） |
| `core/ticking.js` | `domain/Ticking.ts` | `TICKING_PLAYER_STATE`、`TICKING_LOCATION`、实体标识与标签常量、`tickingTagOf`、`parseTickingTag`、`ownerOfTags`、`isTickingTags`、`tickingPlanOf`、`PORTAL_BLOCK_IDS`、`isPortalBlock`、`blocksInAabb`、`orphanCheckOf`、`radiusConsistencyOf`、`convergeTicking` |
| `adapter/chunk.js` | `engine/ChunkLoad.ts` | `describeChunkError`、`setLoadAnchor`、`clearLoadAnchor`、`waitForChunk`、继承区建/删/枚举、`needsInheritLayer`、`needsLoadAnchor`、`scanLoadedGrid`、`clampScanY`、`readTickingStats` |
| `adapter/ticking.js` | `engine/TickingBody.ts` | `spawnEventOfRadius`、`listTickingOf`、`listAllTicking`（`DimensionTypes.getAll()` 全量）、`spawnTicking`、`removeTicking`、`mountTicking`、`dismountTicking`、`teleportTicking`、`isTickingEntity` |
| `adapter/spawn.js` 的 `teleportFakePlayer` | `engine/TickingBody.ts`（或独立 `engine/Teleport.ts`） | 三步传送、`PASSENGER_CLEAR_CHECKPOINTS = [5,10,20]` 阶梯轮询、`countPassengers`、超时合回、`defer` 推迟 |
| `manager.js`（心跳与加载部分） | `application/Lifecycle.ts` + `application/PositionTracker.ts` + `application/TickingReconciler.ts` | `anchorAt`、`seedInherit` / `seedInheritLayerFor`、`releaseChunkLoad`、`switchAnchorForRespawn`、`applyChunkLoadChange` / `rollbackChunkLoad`、`checkPosition` / `dispatchPositionChanged` / `writeBackPosition`、`migrateChunkLoad` / `scheduleReseed`、`relocateTickingAcrossDimension`、`kickChunkLoad`、`reconcileTicking`、`reconcileTickingAll`、`sweepOrphanTicking`、`removeTickingOf`、`dismountTickingOf`、`touchesPortal` |
| `menu/chunk-view.js` | `interface/Panels/ChunkView.ts` | `inspectChunkLoad`、`openChunkView`（只做编排：取数、拼报告、发聊天栏） |
| `menu/config.js` 的档位下拉 | `interface/Panels/Config.ts` | 选项文案、默认值回显、提交解析、延后提示 |
| `core/point.js` | `domain/Location.ts` | `validatePoint`、`createPoint`、`pointOf`、`clonePoint`、`pointEquals`、`sameDimension`、`formatPoint`（点相等与格式化是三个槽位共用的基础） |
| `menu/coords.js` | `domain/Coords.ts`（已有 `parseCoordString`） | 只补缺口：小数保留、世界边界拦截、`formatCoordinates`；已实现部分不重复造 |

移植时保留三样东西：**注释里的实测依据**、**失败形态的区分**（延后 vs 失败）、**已知不可用的替代方案**（例如为什么不能用 `Effect.duration` 判 tick）。这些是这套机制最容易被后来者「优化」掉的部分。

## 与既有设施的接缝

这是本次重构真正的风险面——机制是参考仓的，但宿主是本仓的生命周期管线。

### 1. 位置事件的派发源与心跳

本仓已有一个周期源 `Clock` + `Scheduler`，参考仓另有独立心跳定时器。重构后**不新增第二个周期源**：`Scheduler` 的每 tick 回调里按 `HEARTBEAT_TICKS = 20` 加跑一段心跳，心跳承担本次重构新增的两件事——位置检查与 ticking 对账——并继续承担既有的经验回写。参考仓心跳还包含状态自检、补标签、多重实体收敛、自动重生，那些在本仓各有既存路径（`handleSpawn` 对账、`applyTags`、`EntityGateway`、`autoOnlineAll`），本次**不搬进心跳**，避免同一职责出现两条实现。

位置检查本身零副作用（未变不派发），因此可以每轮无条件执行。`HEARTBEAT_TICKS` 取 20 的依据是实测：走出弱加载那条 48×16 的 ticked 带约需 40 刻，20 刻留一倍余量。

参考仓要求「受伤/扣血/维度切换」也立即检查：本仓的 `Bridges` 已有 `onBotHurt`，需补 `entityHealthChanged` 与 `playerDimensionChange` 两个订阅。两者都只调 `checkPosition`，不直接搬加载。

### 2. 与 Mailbox 的串行化

上下线/改档都经 `Mailbox.post(botId, ...)` 串行。位置事件与心跳**不进邮箱**（它们必须短且不能排队）。因此：

- `applyChunkLoadChange` 的建立动作是异步的（等区块就绪），MUST 用 `void` 发起、结果经日志与 `chunkLoadDeferred` 回执，MUST NOT await 在邮箱任务里把队列卡住。
- 改档的失败回滚（把记录档位写回旧值）发生在异步链路尾部，回滚前必须复核「记录档位是否仍是我提交的那个值」——期间可能被另一次改档覆盖。参考仓只判 `chunkLoadOf(record) === previousMode`，本仓需再确认没有新的在途改档。
- 传送窗口是**进程内标记集合**，与邮箱无关；心跳读到窗口内即整体跳过该假人。

### 3. 与 SaveGate 代次守卫

位置写回是「结构直写」（`position` 不是实体镜像字段），走 `saveRecord` 通道，任何状态放行。但 `SPAWNING/RESTORING` 期间记录里的 `position` 可能还是旧值，而实体已在新位置——这正是位置事件该写回的时刻，因此**不引入 epoch 守卫**。反过来，位置写回 MUST NOT 触发物品字段的脏标记，MUST NOT 让 `flushDue` 把空背包当成待写内容。

### 4. 与状态机

`LifecycleState` 有 6 态（`SPAWNING/RESTORING/ACTIVE/WORKING/DYING/OFFLINE` 与 `REGISTERED`），参考仓只要 4 态。映射层单独写一个纯函数：

| 本仓状态 | `TICKING_PLAYER_STATE` | 判据 |
| --- | --- | --- |
| `SPAWNING` | `ONLINE_MISSING_ENTITY` | 实体尚未生成，ticking 生成会被「位置不可读」自然延后 |
| `RESTORING` | `ONLINE_ALIVE` | 实体已存在且可用，只是物品尚在恢复；ticking 不碰物品，可以合体 |
| `ACTIVE` / `WORKING` | `ONLINE_ALIVE` | — |
| `DYING` | `ONLINE_DEAD` | 存在但必须解体、停在死亡点 |
| `OFFLINE` / `REGISTERED` | `OFFLINE` | `REGISTERED` 指已建档从未上线：无实体、无在线声明 |

### 5. 与 EntityGateway 的纪律

ticking 是实体但不是玩家：**MUST NOT 走 `EntityGateway` 的玩家查询面**。枚举走 `dimension.getEntities({ tags })`，跨维度枚举走 `DimensionTypes.getAll()`。这条要写进机检：`engine/TickingBody.ts` 中不得出现 `getPlayers(`。

### 6. 与命令与面板

新命令沿用 `CommandSpec` 与 `CmdKit` 的权限/用法口径；`mp:position` 的传送分支 MUST 走既有的 `teleportEnabled()` 开关，与 `mp:tphere` 同一条守卫——否则管理员关掉传送后，新命令会成为一个绕过口。

### 7. 与通知

`auxCompleted` 事件退役后，加载失败的通知只有两个来源：改档时的同步回执、以及心跳对账的降级日志（`debugLog` 门控）。MUST NOT 为每次播种失败私信玩家——播种是周期动作，刷屏比不提示更糟。

## Decisions

### D1 档位：7 档、三通道、叠加而非互斥

取值 `none` / `weak` / `inherit57` / `ticking-2_3` / `ticking-4` / `ticking-5` / `ticking-6`。弱加载是常开底座，另两层互斥叠加。

`ticking-2_3` 是半径 2 与 3 的合并档：实测两者独立使用时覆盖 25 与 49 格方形，但假人位于加载中心时都被提升到 57 格，提供不了差异化价值；半径由映射表给出 3。半径进档位名而不做独立字段，使「档位说 4、半径写 6」在结构上不可能出现。

### D2 档位变化 = 层集合差，判据是半径数值

`transitionPlanOf` 比较两端层描述产出动作列表。7 档两两组合 49 种，硬编码分支写不完也测不完；层只有三字段，比较写一次覆盖全部组合。动作列表而非单一枚举，因为 `inherit57 → ticking-4` 要同时删继承层与加实体层。判据用半径而非档位名，使 `ticking-3 → ticking-5` 产出「删+加」、同半径不产生动作。

### D3 ticking 站肩合体，由座位派生位置

合体 = 骑在假人肩上，位置由座位派生，脚本不设坐标。这是参考仓的做法，也是本仓采用的做法。

合体必须让 ticking 的家族落在假人座位的 `family_types` 白名单内（`type_family` 含 `parrot_tame` 一类已实测可行的家族），MUST NOT 靠覆盖 `player.json`——覆盖原版玩家定义会牵连所有玩家实体。

**解体的三种窗口**：传送、死亡、即将移除。其余任何时刻解体都是缺陷。

### D4 跨维度传送三步，座位清空靠阶梯轮询

`ejectRiders()` 同步调用、**异步生效**（实测 1 刻后仍读到乘客），同帧传送会被引擎以 `needs to dismount passengers` 拒绝，且错误指向假人而非 ticking，极难归因。因此：

1. 解体（下肩）
2. 按 5 / 10 / 20 刻阶梯复查 `getRiders().length`，为 0 才继续；总上限 35 刻
3. 传送假人 → 传送 ticking → 合体；三步由同一个推迟回调串起来，窗口在该回调结束时闭合

超时未清空则**把 ticking 合回去并放弃本次传送**，MUST NOT 停在解体状态——否则假人会看起来正常但永远过不了门。

只 `ejectRider(ticking)` 不够：假人有两个座位，玩家手动放上去的鹦鹉会让「ticking 已解体」但传送仍被拒。因此解体用 `ejectRiders()` 全部移出。

**同区块传送不解体**：合体状态随座位自动移动，三步是无谓开销。

### D5 接触传送门用真实碰撞箱解体

假人自行走进传送门时引擎完成维度切换、位置事件事后派发。系统必须在假人接触门方块时先解体，否则合体状态下永远过不去，并形成「解体 → 心跳合回 → 再解体」的循环。

判据 MUST 用 `getAABB()` 的 `center`/`extent` 枚举相交方块，MUST NOT 用「脚部坐标 + 固定格子偏移」的网格近似——实测两个方向都错判：外扩 3 格会把「站在门旁边」判成「站在门里」；只看 `dy ∈ {0,1}` 会漏掉玩家碰撞箱跨的层。

覆盖 `minecraft:portal` / `minecraft:end_portal` / `minecraft:end_gateway` 三种，漏一种会让假人在那类门上卡住，现象是「走到门口不动」。

**解体发生在检测点、且先于对账**：接触判定在心跳里做一次，结果同时用于「先解体」与「本轮不介入」。MUST NOT 只把 `touchingPortal` 当跳过开关——那样合体状态永远不被拆开，假人站得住却过不去；MUST NOT 在对账器内部重新检测，两次查询会落在不同刻，出现「解体的那轮没跳过、跳过的这轮没解体」。

**接触传送门不是「整轮跳过」**（实机修正）：参考实现的「整只跳过」在**假人卡在无效传送门里**时会死锁——门不传送、心跳又永不补建，表现为「档位开着但没有 ticking」，且没有报错。本仓改为「先解体，再以**禁合体**方式继续存在性对账」：补建/收敛/半径重建照常，只有合体被禁止。这样门能通过（座位是空的），卡住时也不会丢 TK。

**ticking 对账必须同步**（实机修正）：对账内部一旦插 `await`（例如等待区块进入 tick），同一假人的多个入口（心跳、位置事件、改档）会并发执行，各自都看到「没有 ticking」并各生成一只——实机出现过一只假人 4 只 TK。未加载时由 `spawnTicking` 的前置检查返回「延后」，下一轮心跳再试即可，不需要在核对阶段等待。

**重播种要合并，且释放要按令牌取消**：位置事件驱动的继承层重播种必须走 20 刻窗口（`RESEED_MERGE_TICKS`），否则连续移动会让「建区 → 等就绪 → 卸载」一直打转。取消不能只删表项：定时器已经排好，必须在回调里用令牌核对，否则释放后 20 刻它仍会为已释放的身份播种。

**ticking 1:1 不能只靠「上游不并发」**：对账在生成后再复列一次并收敛，是这条不变式的最后一道闸——它把「任何新加的 await 又把生成窗口拉开」的后果限制在一轮之内，而不是永久留 4 只。

### D5b 档位配置放在行为菜单，改档后 2 刻自动出图

**入口位置**：行为菜单里已经有工作模式、跟随、潜行等「行为类」设置，常加载档位同属这一类；放在假人操作面板顶层会让按钮数目继续膨胀，而且玩家改完档位往往紧接着要看范围，两个动作分开在两层更顺。

**2 刻后出图**：加载中心与常加载区都是异步生效的（`kickChunkLoad` 本身还刻意推迟一拍），0 刻读到的必然是旧状态。2 刻是「引擎已吃下变更、又不必让玩家等一个心跳周期」的最小值。

**但 2 刻不是「已生效」**：实机踩到过——ticking 档改完 2 刻，实体还没生出来、区块也没加载，图上是变更前的世界（档位写着 4 格，却看不到它的加载区）。因此出图前 MUST 用参考自带的两条原语判断：`waitForChunk`（中心区块就绪）与该档位该有的 ticking 是否已建立；未就绪就每 2 刻复查，最多 20 刻（一个心跳周期），仍不成就出图并标注「尚未完全生效」。

**抑制条件**（缺一条就会给出误导报告）：迁移/默认值变化不是玩家动作；离线/无实体时范围根本没变；回滚后按新档位画图等于撒谎。

### D5c 碰门解体后停到门外安全点

参考实现只解体、把 ticking 留在原地（门里）。本项目按维护者要求补一步：解体并**等座位真正
释放**后，把 ticking 垂直上移到门外安全点（按 ticking 自身碰撞体积枚举方块，要求全为空气；
门方块不是空气，因此不需单独判门 id）。

两个必须点：座位未释放前搬动会被重新挂回；尝试必须有限（2 刻间隔 × 4 次），失败保持原地，
不能把实体塞进实心或未加载位置。

### D6 没有死亡窗口：重生在死亡回调内同步发起

本模组的死亡路径是既有的 F-04 约束：`entityDie` 回调里必须**同步**调用 `respawn()`，否则窗口关闭后再重生会被引擎拒绝。因此不存在「尸体停留若干刻」的状态，也不存在「待重生期间 ticking 不解体」这类可观测行为。

由此三条推论：

1. **规格不得承诺死亡点持续加载**：那需要尸体状态持续数刻。死亡点只作为坐标槽位（记录 + 重生判据）存在。
2. **不得断言死亡窗口内的引擎骑乘关系**：状态不可观测，断言只会测到重生后的状态（我们真的这么错过一次：用例在死亡 +10 刻断言「未骑乘」，实际测到的是「已复活并重新合体」，把实现判成了错）。
3. **自动重生关闭 = 立即离线**：走 `finalizeDeathOffline`，ticking 移除、加载释放，没有中间态。

### W3 死亡回调的同步约束（`entityDie`）

`respawn()` MUST 在 `entityDie` 回调内同步完成（F-04）。推论：**死亡与复活之间没有可观测时段**，因此：

- 任何断言都 MUST NOT 假设「死亡后 N 刻仍处于待重生」；
- 参考实现记录过的「死亡窗口内 `ejectRiders()` 无效」在本模组不适用（本模组没有那个窗口），MUST NOT 照搬到本仓的规格或测试；
- 跨维度传送路径仍依赖 `ejectRiders()` 能清空座位，这一条由传送用例单独覆盖，与死亡无关。

### W4 加载通道不持久：任何「实体被引擎重建」的路径都会丢锚点

参考实测（P1）：`setSpawnPoint` 绑定在实体连接上，实体重建后是全新空连接。因此：
重连、重载、重启后自动上线——**锚点必丢**，区块不再加载，而 ticking 实体又必须在
「已加载**且**在 tick」的区块里才能生成。结果是「档位显示 ticking，实际没有 TK，且不报错」。

两条必须同时成立：

1. **心跳必须自愈**：每个周期检查「锚点是否指向实体所在区块」，不符合就重建通道再补 ticking
   （`application/ChannelGuard`）。只做 ticking 对账是不够的——这正是实机抓到的静默故障。
2. **生成必须晚于加载**：设锚点后的**当前刻区块尚未加载**，同刻生成必然抛
   `not in a chunk currently loaded and ticking`。生成前要等窗口（至少让出一刻 + 等加载），
   延后按**下一拍**重试，不能等 20 刻心跳。

另有一条配套：切到 `none` 时释放通道**不等于**移除 ticking 实体；实体是另一条通道，
必须显式让对账器清掉，否则 none 档会留下继续加载的孤儿。

### W6 播种窗口（继承层）

| 项 | 内容 |
| --- | --- |
| 常量 | `SEED_TIMEOUT_TICKS = 100`；实测建区约 4 刻 resolve |
| 三步 | 建 9×9 矩形区 → 等 resolve → **卸载该区**（卸载后仍留 57 格且全部被 tick） |
| 队列 | 串行、并发度 1；取出时复核档位仍是 `inherit57`；身份释放时撤销；单任务失败不阻塞 |
| 超时 | 也必须卸载（区可能已建出来），并把失败原因带回 |
| 关闭期 | 按 `AREA_ID_PREFIX` 枚举管理器区逐个删；**只碰管理器与持久化，不碰实体** |
| 规格 | `chunk-loading`「播种窗口等待继承范围就绪」「辅助区的申请与释放串行执行」「播种队列的请求生命周期」 |

**为什么必须有上限**：队列并发度为 1，若某次建区永不 resolve，没有上限就会把队列永久占住，后面所有假人的播种永远排不到——一个卡死拖垮全部。

### W7 重播种合并窗口

| 项 | 内容 |
| --- | --- |
| 常量 | `RESEED_MERGE_TICKS = 20` |
| 合并 | 同一身份已有待执行的重播种 → 不重复排；到期用**最新**记录与档位复核后播种 |
| 取消 | 释放加载资源时 `system.clearRun` 取消待执行项（否则释放后又把继承层建回来）；`stop()` 时全部取消 |
| 规格 | `chunk-loading`「连续移动合并重播种」「不重复排队」 |

### W8 心跳周期

| 项 | 内容 |
| --- | --- |
| 常量 | `HEARTBEAT_TICKS = 20`；系统**唯一**周期定时器 |
| 依据 | 实测走出弱加载那条 48×16 的 ticked 带约需 40 刻，20 刻留一倍余量；该余量对击退无效，故需要「受伤」这一零延迟来源 |
| 结构 | 循环内逐在线假人：位置检查 + ticking 对账；**循环外**再做一次全局孤儿扫描（`if (initialized)`），放循环里会重复扫 N 次 |
| 停止 | `stop()` 清心跳、清待重播种、清待执行收尾 |
| 规格 | `position-tracking`「心跳触发检查」、`ticking-entity`「心跳修复」 |

### W9 区块就绪等待

| 项 | 内容 |
| --- | --- |
| 常量 | `CHUNK_READY_TIMEOUT_TICKS = 20`，轮询间隔 1 刻 |
| 实测 | 加载中心生效约 2 刻（重设后立刻扫为 0，t2 才变） |
| 超时 | **不判失败**：把 `ready:false` 带回，调用方继续写姿态（姿态写不进不该让上线失败） |

### W10 ticking 生成延后

| 项 | 内容 |
| --- | --- |
| 条件 | 目标区块未加载，或生成瞬间区块被卸载 |
| 行为 | `deferred:true`，本轮跳过，下轮心跳重试；MUST NOT 抛错、MUST NOT 标记假人异常 |
| 规格 | `ticking-entity`「未加载区块中不能生成 ticking」 |

### W11 初始化完成标记（`initialized`）

参考实现的顺序（本仓须照此排序）：

```
init(): 幂等守卫 → initialized = true
        → loadAll(记录) + registry 填充 + 迁移记录回写
        → restore()          ← 修正在线标记的那一步
        → reconcileTickingAll()   ← 孤儿清理 + 在线补建（必须在 restore 之后）
        → reconcileChunkLoad()    ← 常加载对账
        → 写关闭标记 + 订阅 shutdown
        → system.runInterval(heartbeat, HEARTBEAT_TICKS)
```

| 约束 | 原因 |
| --- | --- |
| 孤儿清理 MUST 在 `restore()` 之后 | 早于它读到的在线标记是上一次会话写的，可能过时 |
| 心跳 MUST 在 init 之后启动 | 否则会在记录未读入时扫描 |
| `initialized` 同时门控心跳的全局扫描与 `entityLoad` 钩子的扫描 | 两处都会判孤儿 |
| 规格 | `ticking-entity`「孤儿清理不得早于初始化完成」 |

### W12 世界关闭（`shutdown`）

| 动作 | 约束 |
| --- | --- |
| 写关闭标记 | 用动态属性（关闭阶段可用），供启动场景判定 |
| 移除全部 ticking | **尽力而为**：关闭阶段引擎禁止多数实体操作，失败 MUST 捕获、MUST NOT 阻断其余动作、MUST NOT 表述为「已清理」 |
| 清理播种残留 | 纯管理器枚举 + 删区，不依赖实体与 tick |
| 物品落盘 | 关闭阶段无法写方块容器，只记录诊断，MUST NOT 静默假装已落盘 |
| 兜底 | 关闭清理不是唯一保障，责任由下次加载的孤儿清理独立兜住 |
| 规格 | `ticking-entity`「世界关闭移除」、`chunk-loading`「关闭时清理窗口残留」 |

### 不得遗漏的时序判据小结

1. **同区块一律不做三步**（传送、重生回家、位置命令共用同一判据）。
2. **窗口只在跨区块时登记**，且三条闭合路径（同帧 / 推迟 / 搬运）各自负责删除，另有一处兜底删除。
3. **解体与合体都必须是显式动作**，不依赖引擎自动配对；解体不改变位置。
4. **死亡不解体「引擎层面」也必须正确**：业务判据是不跟随活着的假人。
5. **所有等待都有上限**：座位 35 刻、建区 100 刻、区块就绪 20 刻、合并 20 刻；超时都有确定去向（合回 / 卸载 / 不判失败 / 放弃本次）。
6. **心跳是唯一周期源**，且它在窗口内、接触门时对单个假人整体让路。


## 范围覆盖清单

参考仓每个模块在本次重构中的去向。**「不适用」必须给出理由**，否则就是漏项：

| 参考模块 | 去向 | 说明 |
| --- | --- | --- |
| `core/chunk-load.js` | 移植 → `domain/ChunkLoad.ts` | 档位、层展开、转换、区块判据、播种矩形、视图组 |
| `core/ticking.js` | 移植 → `domain/Ticking.ts` | 标签、真值表、收敛、半径一致性、孤儿判定、AABB 方块枚举 |
| `core/point.js` | 移植 → `domain/Location.ts` | 点校验、创建、克隆、相等、同维度、格式化 |
| `adapter/chunk.js` | 移植 → `engine/ChunkLoad.ts` | 加载中心设/清/停泊、等待就绪、建区删区枚举、扫描 |
| `adapter/ticking.js` | 移植 → `engine/TickingBody.ts` | 生成、移除、合体、解体、传送、枚举 |
| `adapter/spawn.js` 的 `teleportFakePlayer` | 移植 → `engine/TickingBody.ts` | 三步传送与阶梯检查点 |
| `manager.js` 的心跳/加载/位置/ticking 编排 | 拆分移植 → `application/PositionTracker.ts`、`ChunkLoadService.ts`、`TickingReconciler.ts`、`Lifecycle.ts` | 见上文算法映射 |
| `menu/chunk-view.js` | 移植 → `interface/Panels/ChunkView.ts` | 观测编排与出报告 |
| `menu/config.js` 档位下拉 | 移植 → `interface/Panels/Config.ts` | 选项、默认回显、提交解析、延后提示 |
| `menu/coords.js` | 补缺口 → `domain/Coords.ts` | 世界边界、高度、格式化 |
| `core/record.js` 的 `chunkLoad` 与默认值 | 改造 → `domain/Record.ts` | 并入三槽位重构 |
| `core/record-versions.js` | 改造 → `domain/RecordVersion.ts` | 新增 v3 字段表，v1/v2 不改 |
| `core/migrate.js` 的 `chunkLoad` 迁移 | 改造 → `domain/RecordMigrate.ts` | 与坐标迁移合并为 `v2ToV3` 两段纯函数 |
| `core/dimension.js` 的 `isTestDimensionId` / `orderDimensionIds` | 部分移植 → 创建表单维度下拉 | 测试维度 MUST NOT 出现在玩家可选维度里 |
| `app/lifecycle.js` + `adapter/lifecycle.js` | 不适用 | 本仓已有 `main.ts` 的 `worldLoad` 订阅与兜底装配，不为生命周期再造领域事件层 |
| `core/queue.js` | 不适用 | 本仓 `Mailbox` 已承担按 botId 串行；名字仲裁的重建间隔由 `Spawner` 既有的轮询承接，不引入第二套队列 |
| `core/closing.js` | 不适用 | 本仓 `domain/State.reconcileStartup` + `declaredOnline` 已把「重启后一律归一为离线」定死，不区分崩溃与正常退出；引入关闭标记属另一件独立的可观测性工作 |
| `core/registry.js` / `persistkey.js` / `record.js` 其余 | 不适用 | 本仓以 `Runtime.records` + `SaveGate` 为唯一记录与写入口，不移植参考仓的注册表与键空间 |
| `core/state.js` | 不适用 | 本仓 `domain/State.ts` 状态更细（6 态），只补一层到 `TICKING_PLAYER_STATE` 的映射 |
| `packages/*`（domain-events、item-storage、test-harness、game-kit） | 不适用 | 本仓有对位设施（事件总线、`nbt-data-storage`、domain 测试框架、`mod-common` UI） |

### 规格条目覆盖

| 规格 | 条数 | 与参考的差异 |
| --- | --- | --- |
| `mockplayer3-chunk-loading` | 20 | 参考 21，删「测试假人不参与常加载」（本仓无测试假人） |
| `mockplayer3-ticking-entity` | 9 | 参考 10，删「测试假人与业务假人只差一个隔离标记」 |
| `mockplayer3-ticking-body` | 6 | 一致 |
| `mockplayer3-location` | 9 | 一致 |
| `mockplayer3-position-tracking` | 5 | 一致 |
| `mockplayer3-chunk-load-view` | 17 | 一致 |

两组删除都因本仓 `scripts/testing/` 只在 Node 侧跑 domain 用例、不创建假人；若将来引入测试假人，这两条 MUST 补回。

## Risks / Trade-offs

- **跨维度停泊未实测**（迁加载中心释放的实测都在同维度）→ 释放路径不为此分叉；症状可用 `mp:chunkload` 观测；确认残留只需改 `PARK_POINT` 一处常量。
- **合体与传送门检测都是新代码路径**，且失败形态隐蔽（假人走到门口不动）→ 三条守卫叠加：心跳跳过传送窗口、跳过接触传送门、窗口在同一回调内闭合。真机验收必须覆盖「走进去传送门」这一条。
- **ticking 在玩家界面可见**（复用鹦鹉几何）→ 与参考实现同一取舍；不可见实体在部分情况下不渲染且更难排查。
- **旧存档的命令常加载区无法自动清理**（管理器枚举不到）→ 启动日志与文档说明需手动 `/tickingarea list` / `remove` 清理一次。
- **移除 `mp:fixrule` 后，曾被 GameTest 篡改的规则不自动回默认** → 玩家在世界设置里改回；本模组此后没有任何代码路径改动这三条规则。
- **记录迁移期视觉突变**：升级后所有假人档位为 `none`、位置来自家点 → 迁移日志输出条数，面板位置行显示档位，避免「假人变慢」却查不到原因。

## Migration Plan

1. **记录**：v2 记录读盘期经 `v2ToV3` 迁移并回写 v3；档位补 `none`；迁移前备份原文、失败保留原文并跳过（既有纪律）。
2. **旧命令区**：`mpa:*` / `mpm:*` 前缀的命令建区对管理器不可见，本模组无法枚举删除；启动日志与文档说明需手工清理一次。
3. **旧装置残留**：`structures/mockplayer/void.mcstructure` 随包删除；已物化在测试维度里的结构方块与命令方块不会自动消失，但失去 GameTest 后不再加载任何区块，属无害残留。
4. **回滚**：回滚到旧版本时 v3 记录会被判「过新版本」并跳过加载——既有保护，不损坏数据，但假人列表会变空。回滚前应把 `chunkLoad` 与三个坐标槽位改回 `home` 形状再降级。

## Open Questions

无。参考仓的实现已把「为什么这样做」写成了实测结论，本设计不提出新的待验证假设；真机验收项列在 `tasks.md` 的 Workflow follow-up 里。

### D17 位移唯一入口与事件收口

`moveBot` 是系统发起位移的唯一入口：三步传送、位置事件、记录写回绑定成一次调用；引擎写位置只出现在 `Composition.moveTo` 端口。事件派发也只有 `PositionTracker` 的 dispatch 端口一个出口，订阅者统一做「加载迁移 + 跨维度搬 ticking」。

策略测试全仓扫描（排除测试夹具）锁死三点：`ops.teleportTo(` 只出现在 `Composition.ts`；`moveBot(` 只在 `Lifecycle.ts`/`Movement.ts`；`botPositionChanged` 只在 `Composition.ts` 派发。
