# 提案：常加载与坐标模型按 FakePlayer 重构，废弃 GameTest 装置与命令通道

## Why

`mockplayer3` 的常加载靠**注册一个永续 GameTest** 撑着：`engine/Rig.ts` 在自定义测试维度里物化结构方块与命令方块，用 `gametest runthis` 让测试常驻，测试本身提供区块加载；测试维度又只能靠脚本 API `dimensionRegistry.registerCustomDimension` 在 startup 里注册。假人真正的常加载另由 `TickingAreas` + `AuxQueue` 用 `tickingarea add circle` 命令补。

这条路已经付了三笔代价：

1. **靠调试设施实现正常功能**。GameTest 会篡改三条游戏规则，篡改值随存档落盘，于是模组必须额外维护写回补偿和 `mp:fixrule` 命令，启动/失败/抛错/回调未触发四条路径各兜一次。
2. **两条版本门禁**。自定义维度 API 自 1.26.20 起才提供，而本包 `min_engine_version` 是 1.21.130——包声明自己能跑的最低版本，反而拿不到自己依赖的 API；低版本要退化成末地兼容锚点并一直提示，测试维度注册失败还会连带把假人生成拖进装置中转。
3. **加载与假人脱钩**。装置常驻测试维度 `(0,0,0)`，与假人位置无关；命令建的区对脚本不可见——枚举不出、`removeTickingArea` 无维度参数导致跨维度删不到、配额只有 10 个且跨维度共享、超限静默失败（`successCount=0` 不抛错）。

同仓库 `gitRepos/FakePlayer` 已有成熟实现与成套规格：引擎给模拟玩家的 `setSpawnPoint` 只当**加载中心**（弱加载层），更大范围叠一个带 `minecraft:tick_world` 的**伴生实体**（骑在假人肩上、随座位跟随），继承层由 `world.tickingAreaManager` 建区后卸载。整套**不需要注册任何测试、不需要脚本注册维度**。

本 change 把 `mockplayer3` 的加载与坐标两块**按参考仓的模型整体替换**，而不是在原结构上叠加：坐标改为「当前 / 重生 / 死亡点」三个独立的自带维度点，档位取代全局半径，ticking 取代装置与命令区。同时补齐参考仓已有、本仓缺的玩家侧能力：档位切换、位置变化、加载区域图。

## What Changes

**移除（完全放弃 test.register 机制）**

- **BREAKING** 删除 `scripts/engine/Rig.ts` 全部内容：GameTest 注册、结构方块探测、草坪搭建、`gametest run` / `runthis` 物化、装置区块清理、游戏规则写回、维度注册。
- **BREAKING** 源码中不再出现 `@minecraft/server-gametest` 的 `register` / `Test`；该模块只保留 `SimulatedPlayer` 类型与 `spawnSimulatedPlayer` 生成函数。
- **BREAKING** `Spawner` 删除装置中转路径，假人一律走模块级 `spawnSimulatedPlayer` 直生。
- **BREAKING** 退役 `mp:fixrule`（它只为回收 GameTest 篡改的游戏规则而存在）。
- **BREAKING** 测试维度改为**行为包 JSON 声明**（`behavior_packs/mockplayer3/dimensions/test.json`），删除 `registerCustomDimension` 与 startup 维度注册；`domain/Compat.ts` 的成因分类收敛为「维度未载入 / 可用」，版本门禁 `1.26.20` 取消。
- **BREAKING** 退役 `mp:chunkarea`（命令建区通道被禁止）、`AuxQueue` 与 `auxCompleted` 事件、全局配置 `auxTickingRadius` 及其面板项。

**坐标模型整体替换**

- 记录坐标改为**三个彼此独立的自带维度点**：`position`（当前）、`respawnPoint`（重生）、`deathPoint`（死亡，可空）。删除既有的 `home`（位置 + 朝向混合）与记录级 `dimensionId`——每个点自带维度，不再靠记录级字段推断某个坐标属于哪个维度。
- 朝向从坐标槽位剥离：身体朝向与头部朝向独立存放，不再与家点捆绑；`home` 的「上线/离线锚点」职责由 `position` 承接。
- 加载中心 MUST NOT 成为第四个槽位：它恒等于当前位置，由运行时派生，MUST NOT 持久化。

**常加载改为三档叠加模型**

- 档位 `chunkLoad: { mode }` 取值 `none` / `weak` / `inherit57` / `ticking-2_3` / `ticking-4` / `ticking-5` / `ticking-6`，共 7 档；弱加载为常开底座，继承层与 ticking 层互斥叠加。
- 新增 `behavior_packs/mockplayer3/entities/ticking.json`（`minecraft:tick_world`，半径 2~6 五组 + 生成事件）与 `resource_packs/mockplayer3/entity/ticking.entity.json`。
- ticking **骑在假人肩上**并由座位派生位置；跨维度传送必须「解体 → 传送 → 合体」三步，使用 5/10/20 刻阶梯检查点等待座位清空；接触传送门时解体并在跨维度后搬回归位。
- 新增档位切换入口（创建表单 + 配置面板 + 命令），按状态分三态生效（在线立即 / 待重生只释放 / 离线延后）。

**位置变化与加载跟随**

- 新增唯一的「位置改变」领域事件，载荷带起止点（各自含维度）与「是否跨越区块」判定；五类来源共用同一内存比对基准。
- 加载迁移只由该事件驱动；新增显式位置入口 `mp:position`。

**加载区域图**

- 新增 `mp:chunkload <假人>` 与面板按钮，在聊天栏输出五段报告与 17×17 分布图；被 tick 状态由档位推导，失败时绝不出图。

**记录结构（升至 v3）**

- v3 = 坐标模型替换（`position` / `respawnPoint` / `deathPoint`，删除 `home` 与记录级 `dimensionId`）+ 新增 `chunkLoad`。
- 不修改已发布的 v1 / v2 字段表；迁移 `v2ToV3` 由两个纯函数组合（`migrateCoordinates` → `addChunkLoad`），便于单测分别断言。

## Capabilities

### New Capabilities

- `mockplayer3-chunk-loading`: 档位取值与叠加语义、弱加载底座、继承层播种与跟随、各档位动作范围、释放顺序、启动对账、常加载区一律由管理器创建、播种队列与串行申请。
- `mockplayer3-ticking-entity`: 伴生实体的存在性、半径不可运行期变更、与假人一对一、状态映射真值表、孤儿清理、未加载区块中不生成、生命周期原子性。
- `mockplayer3-ticking-body`: 站肩合体与解体、传送必须经过三步、接触传送门解体、死亡留在死亡点、重生归位、容器与交互边界、不参与常规实体交互。
- `mockplayer3-location`: 三个坐标槽位彼此独立、坐标自带维度与保留小数、重生点初始化与只被显式设定改变、死亡点记录、加载中心由当前位置派生。
- `mockplayer3-position-tracking`: 唯一位置事件与载荷形状、五类触发来源、内存比对基准、未变不派发、事件驱动加载迁移、跨维度视为跨越。
- `mockplayer3-chunk-load-view`: 只读观测入口、扫描窗口与单刻同步、五段报告、五类格子着色、被 tick 为推导、失败不出图。

### Modified Capabilities

- `mockplayer3`: 「常加载区块保障」改为档位模型；「管理员运维命令」移除 `mp:fixrule` / `mp:chunkarea`、加入 `mp:chunkload` / `mp:position`；「配额与全局配置」移除常加载半径项；「版本与依赖声明」明确 gametest 只用于类型与生成；「最低游戏版本声明」取消维度 API 门禁；「面板交互」加入档位与加载范围入口。
- `mockplayer3-persistence`: 当前记录版本升为 v3，新增 `v2→v3` 一级迁移；v3 引入坐标模型与 `chunkLoad` 字段。

## Impact

- **删除**：`scripts/engine/Rig.ts`、`scripts/engine/AuxQueue.ts`、`behavior_packs/mockplayer3/structures/mockplayer/void.mcstructure`。
- **新增（domain）**：`ChunkLoad.ts`（档位、层展开、转换动作、区块判据、视图渲染）、`Ticking.ts`（标签、计划真值表、收敛、孤儿判定）、`Location.ts`（坐标点归一与独立性判定）。
- **新增（engine）**：`ChunkLoad.ts`（加载中心、继承层播种队列、扫描、释放）、`TickingBody.ts`（生成/移除/合体/解体/三步传送/跨维度搬运/枚举）、`Portal.ts`（AABB 传送门检测）。
- **新增（interface）**：`Commands.ChunkLoad.ts`、`mp:position`、`Panels/Config.ts`。
- **修改**：`Record.ts`（三个坐标槽位 + 档位）、`RecordVersion.ts` / `RecordMigrate.ts`（v3）、`Lifecycle.ts`（坐标写入点全面改为 `position`、档位三态、死亡窗口、三步传送）、`EntityOps.ts`（`setSpawnPoint` 语义改为加载中心、合体相关原子）、`Spawner.ts`、`Scheduler.ts`（心跳位置检查与 ticking 对账）、`Bridges.ts`（受伤、血量变化、维度切换）、`Events.ts`、`Runtime.ts`、`Config.ts`、`Compat.ts`、`Commands.Admin.ts`、`Panels/Admin.ts` / `BotPanel.ts` / `Create.ts` / `Data.ts` / `HelpGuide.ts`、`Notify.ts`、`Capabilities/Harvest.ts`、`main.ts`。
- **测试**：新增 `domain.ChunkLoad` / `domain.Ticking` / `domain.Location` / `domain.PositionTracking` / `interface.ChunkView` 五组；更新 `domain.Compat` / `domain.Rules` / `domain.Migrate` / `domain.Persistence` / `engine.RecordStore` / `sim.MigrateV2toV3`。
- **兼容性**：`mp:fixrule`、`mp:chunkarea`、`auxTickingRadius` 三项管理员入口消失；既有记录经 v2→v3 迁移后档位为 `none`（默认不加载，需玩家按需开档），坐标从 `home` 迁到 `position`。
