# 模拟玩家III（mockplayer3）

Minecraft Bedrock 模拟玩家（假人）Addon：创建、上下线、工作模式、物品与经验回收、面板交互。

> 当前 `3.0.32` · 显示名「模拟玩家III」· `module_name = "MockPlayer"` · `min_engine_version [1,21,130]`
> 本模组由外部仓库整体迁入，行为与上游版本等价；版本号、包 UUID、模块依赖声明均未改动。

## ⚠️ 运行前必读

### 1. 必须开启 Beta APIs 实验开关

行为包清单把两个模块依赖声明为 `"beta"`：

| 依赖 | 声明版本 | 原因 |
| --- | --- | --- |
| `@minecraft/server` | `"beta"` | 上游既有声明，本模组使用其中的 beta 成员 |
| `@minecraft/server-gametest` | `"beta"` | 该包**全生态只有 beta/internal 版本**（无 stable），而本模组 15 个文件依赖 `spawnSimulatedPlayer` / `SimulatedPlayer` / `LookDuration` 等 |
| `@minecraft/server-ui` | `"2.0.0"` | 正式版本号，不受影响 |

因此**世界必须开启「Beta APIs」实验开关**，否则脚本不会加载。这不是迁移引入的限制，是上游既有事实。

### 2. 最低游戏版本与实现通道（重构后已一致）

清单声明 `min_engine_version [1,21,130]`，但代码直接调用 `world.tickingAreaManager` 且无存在性判空：

**结论（已随常加载重构更新）**：本仓已不再通过脚本注册自定义维度，也不再使用 GameTest 装置。
测试维度由行为包 JSON 声明（`behavior_packs/mockplayer3/dimensions/test.json`，标识
`mockplayer:test`），随包加载，在 `min_engine_version` 1.21.130 上即可用；常加载的继承层
一律走 `world.tickingAreaManager`（自游戏 1.21.130 存在），ticking 层由带
`minecraft:tick_world` 的自定义实体承担。因此清单里的 `[1,21,130]` 现在与实际要求一致。

> 历史记录：重构前那套「永续 GameTest 装置 + 命令建区」的实现在 1.21.130 ~ 1.26.0 上会运行时
> 失败（`dimensionRegistry` 缺失、`tickingarea` 命令通道不可枚举），本文档原先把最低版本
> 记成 1.26.10。该实现已整体删除。

## 功能概览

功能文档按四组归在 [`docs/features/`](./docs/features/) 下，共 13 篇。

### 上线 / 下线 / 常加载

假人的生命周期由单一管线驱动，覆盖命令、面板、重连、自动、恢复五类触发源。常加载改为**七档叠加模型**：

| 档位 | 含义 | 加载通道 |
| --- | --- | --- |
| `none` | 不加载 | 无（且会释放既有加载中心） |
| `weak` | 弱加载 | 引擎加载中心 |
| `inherit57` | 继承 57 区块 | 弱加载 + 管理器建区后卸载 |
| `ticking-2_3` / `ticking-4` / `ticking-5` / `ticking-6` | 随身实体 | 弱加载 + 骑在假人肩上的 `mockplayer3:ticking` 实体 |

档位随记录持久化，可在假人面板或 `/mp:position` 同组命令里随时切换；`/mp:chunkload <假人>` 输出
17×17 的加载范围分布图（绿色=加载且被 tick，红色=加载未 tick，只在弱加载档出现）。

| 主题 | 文档 |
| --- | --- |
| 全局面板入口与导航 | [UI交互菜单.md](./docs/features/UI交互菜单.md) |

### 工作模式

每个模式是一个能力相位机，由 `domain/Catalog.ts` 的 `WORK_MODES` 表登记。

| 模式 | 文档 | 一句话 |
| --- | --- | --- |
| 跟随 | [跟随.md](./docs/features/跟随.md) | 10 tick 节拍追踪指定真人，超距/跨维度自动解除 |
| 闲逛 | [闲逛.md](./docs/features/闲逛.md) | 以站立点为圆心 16 格内随机游走，走停节律永循环 |
| 劫掠 | [劫掠.md](./docs/features/劫掠.md) | 袭击事件中参战 |
| 宝库模式 | [宝库模式.md](./docs/features/宝库模式.md) | 自动感知试炼宝库、寻路开箱 |
| 定点挖掘 | [定点挖掘.md](./docs/features/定点挖掘.md) | 常驻节拍挖掘正前方方块 |
| 定点放置 | [定点放置.md](./docs/features/定点放置.md) | 常驻节拍把主手方块放到正前方 |
| 定点自动攻击 | [定点自动攻击.md](./docs/features/定点自动攻击.md) | 常驻节拍攻击范围内的目标 |
| 资源采集 | [资源采集.md](./docs/features/资源采集.md) | 采集指定资源并存入物品仓 |
| 自动钓鱼 | [自动钓鱼.md](./docs/features/自动钓鱼.md) | 自动抛竿、等待、收竿、存鱼 |
| 三叉戟绑定 | [三叉戟绑定.md](./docs/features/三叉戟绑定.md) | 绑定三叉戟后的投掷与回收 |
| 长流程模式 | [自定义动作.md](./docs/features/自定义动作.md) | `/mp:flow` 指令串执行（原「自定义动作」，3.x 起改名） |

### 物品与资源

| 主题 | 文档 |
| --- | --- |
| 物品与经验回收、离线物品仓 | [资源回收.md](./docs/features/资源回收.md) |

### 交互面板

| 主题 | 文档 |
| --- | --- |
| 全部面板式交互（ActionForm / ModalForm / 确认框） | [UI交互菜单.md](./docs/features/UI交互菜单.md) |

## 命令

前缀 `mp:`，共 37 条，按用途分组（详见 `scripts/interface/Commands*.ts`）：

| 分组 | 命令 |
| --- | --- |
| 生命周期 | `/mp:create` `/mp:online` `/mp:offline` `/mp:safeonline` `/mp:safeoffline` `/mp:reconnect` `/mp:delete` `/mp:killbot` `/mp:respawn` `/mp:setrespawn` |
| 导航 | `/mp:move` `/mp:tphere` `/mp:teleportbot` |
| 行为 | `/mp:work` `/mp:follow` `/mp:sneak` `/mp:flow` `/mp:trident` |
| 物品与存储 | `/mp:storage` `/mp:reclaim` `/mp:recover` `/mp:migrate` `/mp:container` |
| 钓鱼 | `/mp:fish` `/mp:fishstore` `/mp:fishlock` `/mp:fishspot` |
| 检查与运维 | `/mp:listbots` `/mp:data` `/mp:cmdlist` `/mp:test` `/mp:chunkload` `/mp:position` `/mp:breakblock` `/mp:notify` |
| 面板与管理 | `/mp:menu` `/mp:admin` |

## 数据版本与迁移

存档里的每条假人记录都带结构版本号 `recordVersion`，与模组包版本无关：

| 版本 | 结构 | 说明 |
| --- | --- | --- |
| v3 | 三坐标槽位 + 常加载档位 | 当前版本：`position` / `respawnPoint` / `deathPoint` 各自带维度，朝向独立为 `bodyRotation` / `headRotation`，新增 `chunkLoad` |
| v1 | 无版本字段 | 引入版本号之前的历史记录；读盘时按 v1 识别 |
| v2 | 带 `recordVersion: 2` | 当前结构；旧两级模式 `harvestKind` 已折进 `workMode` |

读盘流程（`scripts/engine/RecordStore.ts`）：

1. 版本识别（`domain/RecordVersion.ts`）——缺字段即 v1，非正整数判非法，高于当前判「过新」；
2. 低版本先备份原文到 `mp:backup:<botId>:v<来源版本>`（保留最近 2 代），再逐级迁移
   （`domain/RecordMigrate.ts`），迁移后按当前版本精确校验；
3. 迁移成功的记录在本次启动内经 `SaveGate` 回写一次，之后不再重迁移。

失败与过新都是「不改写原键、只跳过本次加载」：原文留在 `mp:bot:<id>` 里，日志给出 botId
与原因，可用 `/mp:migrate` 重跑（幂等）。删除假人时连同其备份键一并清理。

绑定表（`mp:store:bind:<id>`）自带 `bindingVersion`（缺失按 v1），全局配置沿用
`workModePolicyVersion` 版本闸——两者都不参与记录的迁移链。

## 目录结构

本模组**保留上游的四层目录**，与本仓库其他模组的 `core` / `mc` 两层不同（迁移目标是行为等价，不是形状统一）：

```
scripts/
  domain/       52 个文件  零 @minecraft 依赖的纯逻辑（模型、目录、规则、路由策略）
  application/  26 个文件  用例编排（生命周期、模式切换、配额）
  engine/       46 个文件  适配层（方块/容器/实体 IO、寻路、常加载、物品仓）
  interface/    35 个文件  命令目录、面板、事件订阅、通知
  Composition.ts           组合根（装配 domain/engine/application）
  main.ts                  入口（startup 注册命令、订阅事件）
tests/          48 个文件  离线单测（domain + 部分 engine 适配层）
docs/features/  13 篇     功能文档
behavior_packs/mockplayer3/
resource_packs/mockplayer3/
```

## 构建与测试

```bash
# 类型检查（不产生持久化副作用）
npx tsc -p tsconfig.json --noEmit

# 离线单测（399 条用例）
npm test

# 打包（产物进仓库根 release/）
npm run pack              # → release/mockplayer3-v3.0.32.mcaddon
npm run local-deploy      # watch 模式增量部署
```

离线测试不代表实机验收；世界行为以游戏内冒烟为准。

## 实机测试（devtool 热加载）

离线单测只覆盖纯逻辑；记录迁移读写真实动态属性，走一条游戏内闭环：

```bash
npm run test:game -- --check                    # 环境探测：服务在跑、目录在、日志在
npm run test:game                               # 构建 → 同步 → /reload → 跑全部用例 → 读实时日志
npm run test:game -- --case migrate:v1-upgrade  # 只跑一条
npm run test:game -- --case list                # 列出用例
npm run test:game -- --no-build                 # 复用上次构建（只改了 JS 时更快）
npm run test:game -- --sync-only                # 只构建并同步到开发包目录（游戏没开也能用）
```

前置（一次性）：

- 手机游戏运行并进入存档，LeviLauncher 的 `bedrock-devtool` 原生模组已启用
  （`curl -s 127.0.0.1:19133/health` 的 `playerReady` 为 `true`）
- 世界的行为包页面勾选过开发包 `mockplayer3`（首次同步后进世界勾一次）

脚本做的事：`npm run build` → 把 `behavior_packs/mockplayer3` 与 `dist/scripts/main.js`
同步到 `development_behavior_packs/mockplayer3`（资源包同理）→ 游戏内 `/reload` →
`/scriptevent mp:recordtest <用例>` → 从 `logs/RealtimeGameLog-*.txt` 抓 `MP3_TEST|` 行。

游戏内也可以手打：

```
/scriptevent mp:recordtest list
/scriptevent mp:recordtest all
/scriptevent mp:recordtest migrate:v1-upgrade
```

结果行形如（`err=` 只在失败时出现）：

```
MP3_TEST|run=20261218-203512|case=migrate:v1-upgrade|ok=1|asserts=10|ms=4
MP3_TEST|run=20261218-203512|summary|total=7|pass=7|fail=0|ms=31
```

| 用例 | 验证什么 |
| --- | --- |
| `migrate:v1-upgrade` | v1 → v2：备份原文逐字一致、旧修补（harvestKind/胜场/工作箱/开关）转正、经 SaveGate 回写 |
| `migrate:idempotent` | 二次启动加载不再迁移、不新增备份 |
| `migrate:too-new` | 过新版本跳过，原键一字不改 |
| `migrate:corrupt-kept` | 迁移后校验失败 → 跳过加载，原文保留 |
| `migrate:bad-json` | 不可解析的记录跳过，原文保留 |
| `migrate:delete-cleans` | 删除假人连带清理迁移备份 |
| `migrate:current-no-backup` | 当前结构记录不迁移、不备份 |

测试记录占用保留 id 段 `9_000_000+`，开跑前先确认该键不存在（避免覆盖真实假人），
每条用例结束都删掉自己的记录键与备份。整套用例**不碰测试维度**。

## 依赖

| 包 | 版本 | 说明 |
| --- | --- | --- |
| `@minecraft/server` | 2.8.0 | 运行时 |
| `@minecraft/server-gametest` | 1.0.0-beta.1.26.0-stable | 运行时（假人生成） |
| `@minecraft/server-ui` | ^2.0.0 | 运行时（面板） |
| `@minecraft/math` | 2.2.7 | 保留声明（上游遗留） |
| `@minecraft/vanilla-data` | 1.26.20 | 方块类型枚举 |
| `@mc-toolchain/mod-common` | workspace | 文本样式、表单构建器、安全上下文助手 |
| `@mc-toolchain/nbt-data-storage` | workspace | 物品仓存储 |
| `@mc-toolchain/mod-packaging` | workspace | 打包流程 |

打包配置见 `package.json` 的 `packing` 段：`mode: "auto"`（双包 → `.mcaddon`）、`output: "../../release/"`、`minimum_engine_version: [1, 21, 130]`（显式钉定，避免由 `@minecraft/server` 版本推导成 `[1,26,30]`）。

## 许可

ISC
