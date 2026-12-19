# Tasks

## 1. 记录模型重构（domain，纯逻辑可 Node 直测）

- [x] 1.1 新建 `domain/Location.ts`：`Point`（`{x,y,z,dimensionId}`）、点模块（`validatePoint`/`createPoint`/`pointOf`/`clonePoint`/`pointEquals`/`sameDimension`/`formatPoint`）、区块判据（`chunkOf`/`chunkCoordOf` 向下取整/`crossesChunk`）、`buildPositionChangePayload`；验证：文件不 import `@minecraft/server`，typecheck 通过；备注：任务原写的 `samePoint` 按参考实现统一命名为 `pointEquals`，不保留同义双份
- [x] 1.2 单测 `tests/domain.Location.test.ts`：-0.5→区块 -1、小数不被取整、跨维度同坐标判为跨越、任一方缺坐标返回 `undefined`、同区块内移动判未跨越；验证：用例全绿
- [x] 1.3 新建 `domain/ChunkLoad.ts`，移植参考 `core/chunk-load.js` 的档位与层部分：`CHUNK_LOAD_MODE`、`CHUNK_LOAD_MODES`、`TICKING_RADIUS_OF_MODE`、`TICKING_RADIUS_MIN/MAX`、`isValidMode`、`tickingRadiusOf`、`tickingModeOf`、`needsTickingLayer`、`needsInheritLayer`、`needsLoadAnchor`、`TICKED_CHUNKS`、`INHERIT_AREA_RADIUS`、`AREA_ID_PREFIX = "mp_tc_"`、`areaIdOf(botId)`、`seedRectOf`、`checkSeedRect`、`CHUNK_LOAD_LABEL/HINT`、`FORM_DEFAULT_CHUNK_LOAD`、`checkChunkLoad`、`chunkLoadOf`；验证：注释里的实测依据一并保留，typecheck 通过
- [x] 1.4 在 `domain/ChunkLoad.ts` 移植转换与生效时机：`CHUNK_LOAD_ACTION`、`chunkLoadLayersOf`、`transitionPlanOf`、`transitionOf`、`CHUNK_TRANSITION`、`APPLY_TIMING`、`planChunkLoadApply`、`defersChunkLoad`、`chunkLoadDeferNotice`、`needsWindowAnchor`、`PARK_POINT`/`parkPoint`；验证：单测断言 `inherit57→ticking-4` 同时产出 `dropInherit` 与 `addTicking`、`ticking-3→ticking-5` 为「删+加」、同半径为空、`none` 档不切重生窗口
- [x] 1.5 新建 `domain/Ticking.ts`，移植参考 `core/ticking.js`：`TICKING_PLAYER_STATE`、`TICKING_LOCATION`、`TICKING_ENTITY_ID`、`TICKING_TAG`、`tickingTagOf(botId, radius)`、`parseTickingTag`、`ownerOfTags`、`isTickingTags`、`tickingPlanOf`、`PORTAL_BLOCK_IDS`、`isPortalBlock`、`blocksInAabb`、`orphanCheckOf`、`radiusConsistencyOf`、`convergeTicking`；验证：标签往返、半径越界返回空串、真值表 7 行逐行单测、`blocksInAabb` 用真实 AABB 反例（站在门旁不得判相交）
- [x] 1.6 新增 `domain/TickingState.ts` 的映射函数：本仓 `LifecycleState` → `TICKING_PLAYER_STATE`（`SPAWNING`→`ONLINE_MISSING_ENTITY`、**`RESTORING`**/`ACTIVE`/`WORKING`→`ONLINE_ALIVE`、`DYING`→`ONLINE_DEAD`、`OFFLINE`/`REGISTERED`/**`DELETED`**→`OFFLINE`）；验证：七态各一条单测，`REGISTERED`/`DELETED` 不得映射成在线；备注：任务原写「六态」，实施时发现本仓多一个 `DELETED`，且 `RESTORING` 不能映射成缺失（恢复期实体已存在）
- [x] 1.6b 在 `domain/Coords.ts` 补齐参考 `menu/coords.js` 缺失的两项：世界边界拦截（X/Z 绝对值上限，取 29,999,984 而非凑整到 3000 万）、高度范围校验（-64..320），并补 `formatCoordinates`（小数保留至多两位、整数不显示小数点）；验证：单测覆盖越界 X、越界 Y、相对坐标 `~ ~1 ~`、负坐标小数，返回可读原因而非抛错
- [x] 1.6c 新增维度标识校验入口：写入任一坐标槽位前 MUST 能解析该维度（`world.getDimension` 不抛），失败给出可读原因且不落盘；验证：单测以替身维度面覆盖「合法维度」「非法维度」两条
- [x] 1.7 重构 `domain/Record.ts`：删除 `home`、`HomePoint` 与记录级 `dimensionId`；新增 `position` / `respawnPoint` / `deathPoint?` 三个 `Point` 槽位、`bodyRotation` / `headRotation` 独立朝向、`chunkLoad: { mode }`；`createRecord` 以生成位置初始化 `position` 与 `respawnPoint`、`deathPoint` 留空、档位取调用方传入（缺省 `none`）；验证：与 1.10 / 1.11 同批验收（删字段必然打断消费者，单任务无法自成闭环）；验收：typecheck 干净、测试 466 通过、`home` 仅余 v1/v2 字段表与迁移器读取 v2 输入（按定义必须提及旧字段）
- [x] 1.8 重构 `domain/RecordVersion.ts`：`CURRENT_RECORD_VERSION = 3`，追加 `RECORD_VERSION_FIELDS[3]`（v3 全部字段 + 三槽位校验 + `checkChunkLoad`），**v1/v2 两项一字不改**；验证：单测断言 v2 表不接受 `position`、v3 表缺 `position`/`chunkLoad` 均报错
- [x] 1.9 重构 `domain/RecordMigrate.ts`：追加 `v2ToV3`，内部由 `migrateCoordinates`（`home`+`dimensionId`→`position`，`respawnPoint` 转换，`deathPoint` 留空，朝向拆出）与 `addChunkLoad`（补 `none`）两个纯函数串联；`MIGRATION_STEPS[2]` 指向它；验证：单测分别断言两半、断言 v1 记录经 v1→v2→v3 后档位为 `none` 且小数不丢、断言入参未被修改
- [x] 1.10 机械迁移三槽位的全部消费者（14 个文件，41 处 `.home`、26 处 `record.dimensionId`）：`application/Lifecycle.ts`、`interface/Commands.Inspect.ts`、`interface/Notify.ts`、`interface/Panels/BotPanel.ts`、`interface/Panels/Data.ts`、`interface/Panels/Online.ts`、`scripts/testing/cases/RecordMigrationCases.ts`，以及 6 个测试文件（`domain.Migrate`/`domain.Persistence`/`sim.MigrateV2toV3`/`domain.RecordVersion`/`domain.RecordMigrate`/`engine.RecordStore`）。**本任务只做形状迁移，不改行为**：行为变化（位置单一写入口、死亡窗口、档位三态）留在 5.5 / 5.6 / 5.7；验证：`npx tsc --noEmit -p tsconfig.json` 通过，`grep -rn "\bhome\b" mods/mockplayer3/scripts` 与 `record\.dimensionId` 双零命中
- [x] 1.11 补齐三槽位与迁移的单测：v2 记录迁移后三槽位齐全、死亡点为空、朝向从家点拆出、小数不丢、入参未被修改；记录层「缺 `chunkLoad` 回退 `none`」；验证：`node --test` 全绿且用例数不少于本轮新增

## 2. 引擎层：加载通道与伴生实体

- [x] 2.1 新建 `engine/ChunkLoad.ts`，移植参考 `adapter/chunk.js`：`describeChunkError`（区分越界/只读）、`setLoadAnchor(entity, point)`、`clearLoadAnchor(entity)`、`parkLoadAnchor(entity)`、`waitForChunk(dimId, point)`、`CHUNK_READY_TIMEOUT_TICKS`、`isChunkLoadedAt`、`scanLoadedGrid`、`clampScanY`、`readTickingStats`；验证：`grep -rn "setSpawnPoint" mods/mockplayer3/scripts` 只在本文件命中
- [x] 2.2 在 `engine/ChunkLoad.ts` 实现继承层：建矩形区 → 等就绪 → 卸载，`SEED_TIMEOUT_TICKS`、`createSeedArea`、`removeSeedArea`、`listSeedAreas`（按 `mp_tc_` 前缀枚举）；超时也必须卸载；验证：单测用替身管理器断言「正常路径建后删」「超时仍删」「异常也删」
- [x] 2.3 实现播种串行队列：并发度 1、`enqueueSeed` / `dequeueSeed`、取出时复核档位仍是 `inherit57`、单任务失败不阻塞后续、身份释放时撤销；验证：单测断言三次入队串行执行、档位改掉的任务被跳过、失败后下一个仍执行
- [x] 2.4 新建 `engine/TickingBody.ts`，移植参考 `adapter/ticking.js`：`spawnEventOfRadius`、`listTickingOf(botId)`、`listAllTicking()`（`DimensionTypes.getAll()` 全量、不过滤自定义维度）、`spawnTicking`（前置查区块、打两个标签、打标签失败即移除）、`removeTicking`、`mountTicking`（同维度守卫、已合体幂等、`addRider` 返回 false 时补读乘客）、`dismountTicking`（`ejectRiders()` 全部移出、不在同帧复查）、`teleportTicking`、`isTickingEntity`；验证：`grep -n "getPlayers(" engine/TickingBody.ts` 零命中
- [x] 2.5 新建 `engine/Portal.ts`，移植 `touchesPortal` 与 `blocksInAabb` 的引擎侧：`getAABB()` → 相交方块 → `isPortalBlock`；验证：单测以替身方块验证「门旁一格不判接触」「跨两层的高度判接触」
- [x] 2.6 实现三步传送 `teleportWithTicking`（移植参考 `teleportFakePlayer`）：`PASSENGER_CLEAR_CHECKPOINTS = [5,10,20]`、`countPassengers`、`defer` 推迟、超时合回、同区块不解体、传送后搬 ticking 再合体；验证：单测断言「乘客未清空时推迟」「清空后先传送假人再搬 ticking 再合体」「超时合回且不传送」

## 3. 删除旧机制

- [x] 3.1 删除 `engine/Rig.ts`（399 行）、`engine/AuxQueue.ts`、`behavior_packs/mockplayer3/structures/mockplayer/void.mcstructure`；验证：`grep -rn "from \"@minecraft/server-gametest\"" mods/mockplayer3/scripts` 只剩 `SimulatedPlayer` 类型与 `spawnSimulatedPlayer`
- [x] 3.2 新增 `behavior_packs/mockplayer3/dimensions/test.json`（`format_version` `1.21.60`、`minecraft:generation.generator_type = void`、`minecraft:dimension_bounds` min -64 / max 320），标识 **`mockplayer:test`**（保持既有 id：物品仓区域 id 内嵌维度短名，改名会让老存档寻不到阵列）；验证：JSON 可解析，`grep dimension_height` 零命中
- [x] 3.3 `main.ts` 删除 `registerTestDimension(event)` 与 `initTestField()`，startup 只留命令注册；验证：`grep -rn "registerCustomDimension\|dimensionRegistry\|initTestField\|isTestFieldReady" mods/mockplayer3` 零命中
- [x] 3.4 收窄 `domain/Compat.ts`：删 `MIN_CUSTOM_DIMENSION_VERSION`、`api-missing` / `register-failed` 两种成因与文案；保留 `storageAnchorFor`、`isTestDimensionRegion`、`TEST_DIMENSION_ID`；`engine/Compat.ts` 的维度探测改为「`world.getDimension` 能否取到」；验证：`domain.Compat.test.ts` 断言不再出现版本号文案，锚点选择行为不变
- [x] 3.5 `engine/Spawner.ts` 删除装置中转与 `globalTest`，只留直生 + `finalize` 校正；验证：`grep -n "globalTest\|装置路径"` 零命中
- [x] 3.6 删除命令建区通道：`engine/TickingAreas.ts` 整份删除、`mp:chunkarea` 与 `mp:fixrule` 从 `Commands.Admin.ts` 删除、`HelpGuide.ts` 同步；验证：`grep -rn "tickingarea " mods/mockplayer3/scripts` 零命中（注释里的历史说明也一并清）
- [x] 3.7 删除全局半径与辅助队列：`Config.ts` 的 `auxTickingRadius` / `AUX_RADIUS_CHOICES` / `normalizeAuxTickingRadius` / `auxChunkCovered`、`Events.ts` 的 `auxCompleted`、`Composition.ts` 的监听装配、`Panels/Admin.ts` 的下拉、`Notify.ts` 的辅助失败分支、`Migrate.ts` 的旧配置迁移项；验证：`grep -rn "auxTickingRadius\|auxCompleted\|AuxQueue" mods/mockplayer3` 零命中（测试同步改）
- [x] 3.8 `Runtime.liveAreaNames` 改为按 `mp_tc_` 前缀与档位推导存活集合，供孤儿对账使用；验证：typecheck 通过

## 4. 引擎实体面与业务接线

- [x] 4.1 新增 `behavior_packs/mockplayer3/entities/ticking.json`：标识 `mockplayer3:ticking`、`is_spawnable:false`/`is_summonable:false`、`format_version` 取 `1.21.100`、半径组件组 2~6（`tick_world.radius` + `never_despawn:true`）、生成事件 `mockplayer3:set_r2..r6`、无重力无碰撞、`damage_sensor` 全免伤、`pushable` 双 false、`persistent`、`type_family` 含假人座位白名单所需家族、`minecraft:inventory`（27 格、private）；验证：组件组与事件一一对应，JSON 可解析
- [x] 4.2 新增 `resource_packs/mockplayer3/entity/ticking.entity.json`（`format_version` 取 `1.8.0`，复用原版鹦鹉几何与贴图，不新增贴图文件）；验证：标识与服务端一致
- [x] 4.3 `EntityOps.setSpawnPoint` 改为加载中心语义，新增 `parkLoadAnchor` / `clearLoadAnchor` / `mountTicking` / `dismountTicking` 包装；验证：`grep -rn "setSpawnPoint" mods/mockplayer3/scripts` 只在 `engine/ChunkLoad.ts` 命中
- [x] 4.4 `Bridges.ts` 补三个订阅并接到位置检查：`onBotHurt`（已有）与新增的 `entityHealthChanged`、`playerDimensionChange` 三者都 MUST 只调 `checkPosition(botId, source)`、MUST NOT 直接搬加载；另加 `entityLoad`（孤儿 ticking 迟到清理，按标签筛）；回调内纯数据上达、不碰记录；验证：`grep -n "playerDimensionChange\|entityHealthChanged\|entityLoad" Bridges.ts` 各命中一次，且三个位置来源的回调体内无加载调用
- [x] 4.5 `Bridges.ts` 的假人交互入口按标签排除 ticking（`mockplayer3:ticking` 标记不得打开假人菜单）；验证：单测或手测断言交互 ticking 不开面板

## 5. 生命周期重构（application）

- [x] 5.1 新建 `application/PositionTracker.ts`：内存基线 `Map<botId, Point>`、`checkPosition(botId, source)`（首个观测只建基线、未变零副作用、变更先更新基线再派发、派发后经 `SaveGate` 写回 `position`、写回失败不回滚迁移）；验证：单测断言「两次相同位置只派发一次」「首个观测不派发」「写回失败仍保留迁移」
- [x] 5.2 新建 `application/ChunkLoadService.ts`：`anchorAt(record, entity)`（取实体实际位置与实际维度）、`seedInherit` / `seedInheritLayerFor`、`releaseChunkLoad`（删区 → 迁原点 → 清除，两步互不阻断）、`switchAnchorForRespawn`、`applyChunkLoadChange`（按 `transitionPlanOf` 执行、失败回滚记录档位）、`kickChunkLoad`（`none` 档只释放）；验证：单测断言动作顺序与回滚条件
- [x] 5.3 新建 `application/TickingReconciler.ts`：`reconcileTicking`（按真值表补建/收敛/重建/合体、传送窗口与接触传送门整体跳过、未加载区块延后）——**注意：接触传送门当时只实现「跳过」，主动解体漏实现，补在 9.1**、`reconcileTickingAll`、`sweepOrphanTicking`（初始化完成前不清理）、`removeTickingOf`、`dismountTickingOf`；验证：单测覆盖真值表每个分支与两个跳过条件
- [x] 5.4 `Scheduler` 增加心跳（`HEARTBEAT_TICKS = 20`）：位置检查 + ticking 对账 + 经验回写同轮执行，逐会话异常隔离；验证：单测断言每 20 刻触发一次、单会话抛错不影响其余
- [x] 5.5 `Lifecycle` 的行为改造（形状已在 1.10 迁完）：上线以 `position` 生成并设加载中心、按档位建通道；下线的姿态捕获 MUST 经位置事件（主动来源）同步 `position`，MUST NOT 直接赋值；死亡写 `deathPoint`（取实体实际位置与实际维度）、解体 ticking、切重生窗口；重生归位并合体；删除清 `deathPoint`；验证：`grep -rn "record\.position\s*=" mods/mockplayer3/scripts` 只命中位置写回一处
- [x] 5.6 `Lifecycle.setChunkLoad(viewer, botId, mode)`：校验取值、按 `planChunkLoadApply` 三态、按 `transitionPlanOf` 执行、延后回执、失败回滚、`none→none` 幂等释放；验证：单测断言三态分派与幂等释放
- [x] 5.7 位置事件订阅者：`crossesChunk` 为真时迁移加载（`weak`/`ticking` 重设中心、`inherit57` 重播种）并派发跨维度 ticking 搬运；为假时零动作；回调内不 await；验证：单测断言未跨越时不调用任何加载动作、跨维度时先搬 ticking 再合体
- [x] 5.8 `Capabilities/Harvest.ts` 的工作保活改走管理器矩形区（作业中申请、停机释放，`WORK_RECENTER_CHUNKS` 漂移重划）；验证：`grep -rn "tickingAreas\." mods/mockplayer3/scripts` 零命中

## 6. 接口层：命令、面板与视图

- [x] 6.1 新建 `interface/Panels/ChunkView.ts`，移植参考 `menu/chunk-view.js` 的 `inspectChunkLoad` / `openChunkView`，并移植 `domain/ChunkLoad.ts` 的视图组（`VIEW_RINGS`、`VIEW_CELL`、`VIEW_COLOR`、`VIEW_SYMBOL`、`ringOf`、`ringSizeOf`、`isTickedChunk`、`isPlayerChunk`、`toViewCells`、`ringStatsOf`、`outermostLoadedRing`、`overflowsWindow`、`buildViewGrid`、`buildViewReport`）；验证：`interface.ChunkView.test.ts` 断言五段齐全有序、窗口固定 17×17、全图同一字符
- [x] 6.2 视图单测补齐：`weak` 只 tick 中心 3 格且其余为 `loadedIdle`、`inherit57`/`ticking-*` 无 `loadedIdle`、玩家所在格只标一格、优先级（假人 > 玩家 > 已加载）、溢出提示、维度不可用不出图；验证：用例全绿
- [x] 6.3 新增 `mp:chunkload <假人>`（命令）与面板「查看加载范围」按钮，共用同一编排函数；验证：两入口输出逐字一致（单测比对行数组）
- [x] 6.4 新增 `mp:position <假人> [坐标] [维度]`：无坐标显示当前位置/区块/维度/档位/加载中心；带坐标走三步传送并派发位置事件；`teleportEnabled()` 守卫与 `mp:tphere` 一致；验证：参数缺失给用法、传送开关关闭时拒绝
- [x] 6.5 新增 `interface/Panels/Config.ts` 档位下拉（7 项、文案「档位名：一句话说明」、默认回显、提交解析、延后提示），`BotPanel.ts` 挂「常加载档位」与「查看加载范围」；验证：手测或表单预览断言 7 项齐全、宽度不截断
- [x] 6.6 `Create.ts` 增档位下拉默认 `inherit57`，命令创建默认 `none`；`Data.ts` 在三槽位基础上补档位与加载中心展示；`HelpGuide.ts` 同步命令清单；验证：默认值差异单测、帮助文本不含已删命令

## 7. 收尾与验证

- [x] 7.1 `npx tsc --noEmit -p mods/mockplayer3/tsconfig.json`、`npx tsc -p mods/mockplayer3/tests/tsconfig.json`、`node --test ".test-build/tests/**/*.test.js"` 全绿，测试数不少于改动前 399 且零失败；验证：命令输出
- [x] 7.2 eslint 通过（`npx eslint .` 零输出）；**prettier 全仓既有漂移不在本改动范围**：改动前未触碰的文件（如 `application/Mailbox.ts`）本就不合格式，全仓重排会产生与本重构无关的巨型 diff；本改动触碰的文件已全部格式化并通过 `prettier --check`。另给 `eslint.config.mjs` 补了构建产物忽略项（flat config 不读 .gitignore，`lib/` 与 `.test-build/` 的编译 JS 曾让 lint 因「规则不存在」失败）
- [x] 7.3 机检断言：`server-gametest` 只剩类型与生成函数；`tickingarea ` 零命中；`setSpawnPoint` 只在 `engine/ChunkLoad.ts`；`registerCustomDimension` / `dimensionRegistry` 零命中；`getPlayers(` 不出现在 `TickingBody.ts`；`record.home` 零命中；验证：命令输出全为空
- [x] 7.4 `npm run pack` 产出 `.mcaddon` 到 `release/`，解包核对含 `dimensions/test.json` 与 `entities/ticking.json`、不含 `structures/mockplayer/void.mcstructure`；验证：文件清单
- [x] 7.5 更新 `mods/mockplayer3/README.md`、`docs/research/simulated-player-chunk-loading.md` 的实现落点小节与 `docs/pitfalls` 中受影响的条目（命令区退场、旧区需手工清理一次）；验证：文档无已删命令用法
- [x] 7.6 `openspec validate refactor-chunk-load-ticking-entity --strict` 通过；验证：返回 0

## 9. 接触传送门的主动解体（复刻补齐）

- [x] 9.1 心跳在检测到「碰撞箱接触传送门」时**先主动解体** ticking，再以**禁合体**方式继续对账（不是整轮跳过——实机证明整轮跳过在假人卡于无效门时会永远不补 TK）；接触判定只做一次，结果同时用于解体与禁合体；验证：单测断言「接触时不合体但仍补建」「未接触不解体」
- [x] 9.5 移植重播种合并窗口（`RESEED_MERGE_TICKS = 20`）：位置事件驱动的继承层重播种在窗口内合并成一次，开跑前复核档位；释放时按**令牌**取消（旧定时器必须认不出自己的令牌，否则 20 刻后仍会为已释放身份播种）；验证：单测断言「三次位移只排一次」「降档后不播种」「释放后不播种」
- [x] 9.6 ticking 1:1 硬约束加固：对账在**生成后立刻复列并收敛**（不再只依赖「上游不会并发」），清理时留 warn 痕迹；验证：单测断言「连续两次对账只生成一只」「残留多余会被清掉」
- [x] 9.7 清理自创死代码：删除 `TickingHeartbeat` 模块与 `EntityOps.touchesPortalOf`（门户判断已下沉到合体点）；验证：`tsc` 无未使用导出、全量用例通过
- [x] 9.2 门户接触真机验证：让 ticking 假人站进真实传送门后读 `diag-portal`。**17:55:57 读数**：`riders=[]`、`ridingComponent=null`、`mounted=false`、`tickingPos=-115.0,85.0,-96.0`（门在 81..83，已在门框上方）、`tickingTouch=false`——解体与停靠均成立。注：脚本“传送进门”会引发引擎反复跨维度、刚停好又合体，与真人走入不同，故不作为自动用例，改由真实站立场景取证
- [x] 9.3 移植参考的启动常加载对账（`reconcileChunkLoad`）：按 `mp_tc_` 前缀清**跨重启存活**的残留区，并为在线假人重建加载通道（`none` 与无实体的跳过）；验证：`tests/application.ChunkLoadReconcile.test.ts` 5 条
- [x] 9.4 移植参考的 `kickChunkLoad` 语义：**推迟一拍**再异步建立（重读档位与实体、失败带来源、继承层随后播种），调用方不再被区块等待阻塞；验证：单测断言「调用当刻不建立、延迟后建立」

- [x] 9.8 门户解体的三处细节（依据：manager.js 1966 / 用户给定安全点规则 / 检查点 5 刻）：① 接触门**无条件解体**，不先问是否已合体；② 解体后停到**安全点**——x/z 不变、向上取「碰撞体积覆盖的方块全为空气」的位置（门方块不是空气，天然跳过）；③ 上下肩后 **5 刻**安定窗口内不复查。配套：`isMountedOn` 以 `getRiders()` 为准（空表=未合体）
- [x] 9.9 存活假人的 ticking MUST 与其同维度（依据 `addRider` 维度守卫）：心跳发现不同维度时主动搬回并把本轮标记延后
- [x] 9.10 跨维度传送改为**移除 ticking + 下一帧传送**（依据 `adapter/spawn.js` 原理注释）：移除后由心跳在新维度按档位重建；移除 ticking 时同步清传送窗口
- [x] 9.11 `/reload` 稳定性（依据实机）：上线在途的旧实体离场回声不得撤销管线；孤儿清理闸门延后到自动上线之后（60 刻）
- [x] 9.12 建立 `parity-checklist.md`：参考 84 个函数与全部在范围行为逐条登记（A–G 段 + 待办 P1/P2），后续任何不一致先回该表
- [x] 9.13 补参考的**负向**门户用例 `chunkload:portal-beside`：站在传送门旁（AABB 不相交）时 MUST NOT 解体；同时修正测试夹具——门必须用 `dimension.runCommand("setblock ... portal")` 生成（`setType`/`setPermutation` 均静默无效），且测试点位迁到 x/z=50000 避开测试维度存储区 (16,0,16)
- [x] 9.14 播种（`seedInheritLayer`）按参考逐行对齐：① 建区**抛错也必须走到删区**（参考原文「无论成败都要走到移除那一步」）；② `timedOut` 只表示竞速超时，建区失败不得标超时；③ `waitedTicks` 按实际耗时折算（原先恒为 0）；④ `areaIdOf` 改静态导入。验证：新增「建区抛错仍删区 / 非超时」回归用例，离线 643 条全绿
## 10. 档位配置入口与自动观测（本轮新增）

- [x] 10.1 把常加载档位配置入口从假人操作面板顶层移到**行为菜单**（`BotPanel` 的「常加载档位」按钮 → `showBehaviorPanel` 内）；「查看加载范围」保持在假人操作面板；验证：面板路径可达、命令入口 `mp:chunkload`/`mp:position` 行为不变；**验证证据**：行为菜单新增「常加载档位」下拉；假人操作面板顶层按钮已移除
- [x] 10.2 档位**主动变更成功**后 **2 刻**自动输出一次加载范围报告（复用 `inspectChunkLoad`/`openChunkView` 与 `RESEED_MERGE_TICKS` 风格的定时器）；抑制条件：迁移/默认、离线或无实体、失败回滚；验证：单测覆盖「排程与抑制条件」，机内用例观察 2 刻后出现报告首行；**验证证据**：setChunkLoad 成功且非延后 → 派发事件；订阅者先等 2 刻，再用参考原语 `waitForChunk` 确认中心区块就绪、并确认该档位该有的 ticking 已建立，才出图（未就绪则每 2 刻复查，最多 20 刻，仍不就绪则出图并标注）；离线/回滚/迁移不派发
- [x] 10.3 机内用例 `chunkload:auto-report`：改档后 2 刻内出现「加载范围」首行；离线改档不出现；回滚不出现；**验证证据**：机内 chunkload:auto-report 通过：[MP3 测试] 1/1 通过，聊天栏出现「加载范围 … 档位 实体 4 格」

- [x] 10.4 按 codegraph 对读结果把 `reconcileTicking` 结构改回参考：① 传送窗口/碰门**整轮让路**（`manager.js:2156`），解体由心跳在调用前完成（`:1966`）；② 维度不同只延后、不主动搬（`:2267`）；③ 删自造的 5 刻安定窗口、安全点停靠、合体失败限流、生成后复列收敛；④ `isMountedOn` 改回只读 `minecraft:riding`（`:2314`）。验证：reconciler 单测 26/26、TickingBody 18/18
- [x] 10.5 碰门解体后停到门外安全点：等座位释放（2 刻间隔、最多 4 次）→ 按 ticking 碰撞体积找全空气落点 → 传送；座位未空不搬；失败保持原地。验证：`TickingReconciler` 27/27（含「先解体、等释放后停靠」「座位未空不搬」），真机读数 `riders=[]、tickingTouch=false、tickingPos=-925,73,-731`（15:11）

## 8. 机内用例（真机执行面）

- [x] 8.1 新增 `scripts/testing/cases/ChunkLoadCases.ts` **九条**实机用例并并入 `ALL_CASES`：`chunkload:record-v3`、`chunkload:tier-switch`、`chunkload:anchor-follows`、`chunkload:offline-release`、`chunkload:death-dismount`、`chunkload:three-step-teleport`、`chunkload:view-report`；全部在测试维度 `mockplayer:test` 建假人，按**名字**守卫槽位（botId 由计数器分配，不能预设），清理登记为「撤通道 → 断实体 → 删记录 → 还名字」；验证：`/scriptevent mp:recordtest chunkload:all` 全绿
- [x] 8.2 `EntityOps.loadAnchorOf(botId)`：读引擎加载中心（已清返回 undefined），使「加载中心是否指向当前位置」可在机内断言，也让「档位说不加载却仍在加载」有一手证据
- [x] 8.3 补「启动对账/关闭清理」的行为测试：把两段逻辑从 `main.ts` 抽成 `application/BootLifecycle.ts`（端口注入），验证「记录 → ticking → 放行清理」顺序、失败不阻断、关闭清理三块互不牵连；验证：`tests/application.BootLifecycle.test.ts` 9 条全绿
- [x] 8.4 补数据面与退役面的存在性测试：实体/维度/清单 JSON（免伤、无重力、落座家族、容器、`void` + `bounds` 组件名、`min_engine_version`）、gametest 仅三类符号、命令通道与旧命令退场、新命令与面板入口接线、全局半径退场、心跳周期与五类来源、重生窗口时序、档位回滚；
  另补档位持久化（写入 `ticking-6` 重载后仍为 `ticking-6`；缺字段按 v3 必填跳过并保留原文）；验证：`tests/assets.ChunkLoad`、`tests/policy.ChunkLoad`、`tests/engine.RecordStore` 全绿
- [x] 8.5 实机闭环（12 条全绿、0 条「生成 ticking 失败」）：修三处真缺陷——重连/重载后锚点丢失（新增 `ChannelGuard` 心跳自愈）、生成早于区块进入 tick（新增 spawn 窗口 + 下一拍重试、错误分类）、切 `none` 后 ticking 未清（释放路径补对账）；新增机内用例 `cold-start`（从未加载的远区上线一次成功）与 `heartbeat-heal`（锚点被清后 20 刻内自愈）；测试夹具在 void 维度铺站台，避免自由落体导致位置持续变化

## Workflow follow-up

- 归档本 change（`openspec archive`），把 8 份 delta 合入主规格并更新 `docs/`。
- 真机验收（不阻塞归档，但需在归档说明列出）：7 档逐档切换与分布图对照、站肩合体可见且随移动跟随、跨维度传送三步（日志应出现等待座位清空的检查点）、走进原生传送门后 ticking 归位、死亡停在死亡点、重生归位、下线后原位置释放、老存档 v2→v3 迁移后档位为 `none`。

## 11. 写姿态前等待区块就绪（本轮补齐）

- [x] 11.1 补参考 `fakeplayer-lifecycle-sync`「位置变化后写入姿态前等待区块就绪」：`application/ChunkLoadService` 新增 `waitForPoseReady(botId)`（读实体实际位置、夹取 Y 后走有界 `waitForChunk`），`interface/Kit.performSyncPose` 改异步并在 `teleportBot` 之后、`gaze.forceLook` / `setSwitch(sneaking)` 之前 await 它（超时只带 notice，不判失败；推迟传送提前返回）；BotPanel 与 Behavior 两个调用点改 await 并回显 notice；验证：`tests/application.ChunkLoadService.test.ts` +2、`tests/policy.Order.test.ts` +1，全量 681/681
