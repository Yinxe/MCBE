# API 探针实测记录

> **路径变更说明（2026-12-06）**：仓库已改为 `mods/<mod>/{src,BP,RP}` 布局。本文记录的探针源码与产物路径是实测当时的位置（`probes/ProbeBP/`、`FakePlayerBP/scripts/`），现分别位于 `mods/probe/BP/` 与 `mods/fakeplayer/BP/scripts/`；源码在 `mods/fakeplayer/src/`。实测结论不受影响。


查证时间：2026-12-05（主体实测）；**最后更新 2026-12-09**（仅更新结论指向，未改动任何探针原始输出）。来源：探针行为包 `probes/ProbeBP/`（独立包，依赖与正式模组逐项一致），真机实测。

复现环境：

```
Android + LeviLauncher 1.6.0
游戏 1.26.52.3
世界 f-SvwjhrCIE=
探针包 c12ecf3c-b162-4de1-ab01-ef78fb3d5ef7 v0.1.0
@minecraft/server 2.11.0-beta（引擎实际提升后）
```

探针输出前缀 `FP_PROBE|`，可用 `grep '^FP_PROBE|'` 提取。日志来源为 `RealtimeGameLog-*`（运行期可读）。

## 本文档的范围

**只记探针跑了什么、输出是什么。** 由此得出的设计结论、决策理由、踩坑教训属于另一类内容，放在对应的主题文档里（见下方「结论速查」的指向）。

这样分工的理由：探针输出是**证据**，需要原样保留、便于复核；结论是**判断**，会随设计演进修订。混在一起会导致「改结论时改动了证据」。

## 结论指向的变更（2026-12-09）

**本节只登记「哪条结论现在指向哪里」的变更，不改动任何探针原始输出。** 原始输出行保持实测当时的样子，包括当时用的命令通道。

`openspec/changes/unify-position-events-and-chunk-follow` 落地后，本文有两类结论的指向发生了变化：

| 结论主题 | 实测当时（原文保留） | 现在的指向 | 证据级别 / 查证时间 |
| --- | --- | --- | --- |
| 本项目用什么通道建常加载区 | 命令 `tickingarea add circle`（`inherit57` 播种）、manager 只给测试平台用 | **一律由 `world.tickingAreaManager` 创建**；项目 MUST NOT 再用 `tickingarea` 命令建区 | 设计决策，查证时间 2026-12-09；依据是本文 CL3（残留不可枚举）与 CL6（命名要求）的实测事实 + `design.md` D6 |
| 位移用什么事件表达 | 本项目曾并行派发「位置改变」与「所在区块改变」两个事件 | **位置改变是唯一的位移事件**；载荷 `from` / `to` 各自携带维度标识，并自带「是否跨区块」判定字段 | 设计决策，查证时间 2026-12-09；规格见 `openspec/changes/unify-position-events-and-chunk-follow/specs/fakeplayer-position-tracking/spec.md` |

**为什么这两条会变**：都不是探针数据变了，而是**我们不再走那条路**。

- **命令通道**：命令区对脚本完全不可见（本文 CL3/CL6 实测），而 `removeTickingArea(identifier)` 的签名**没有维度参数**（`index.d.ts:20427`）——跨维度后旧维度的命令区根本删不到。改用可枚举的管理器后，「写前日志 + 按身份盲删」这套补偿机制整体失去存在理由，`core/chunk-journal.js` 随之删除。
- **位置事件**：原先两个事件的载荷都是 `{x,y,z}`、**不带维度**，跨维度同坐标时 `from` 与 `to` 完全相同，订阅者读不出差异；而加载跟随又要在两条订阅上各写一遍判断。合并为单一事件、把「是否跨区块」作为载荷字段后，订阅者只需订阅一次。

> **本文后续各节凡出现「命令区」「盲删」「写前日志」，都指实测当时的做法。** 这些**实测事实本身仍然有效**（命令区确实不可枚举、确实 10 个配额、`successCount` 确实无法判定成败），失效的只是「因此正式实现必须这么写」那一层推论。

## 实测速查

| 问题 | 答案 | 实测方式 |
| --- | --- | --- |
| `/reload` 后旧定时器是否残留 | **不残留**，旧计数器停在 2060 后彻底停止 | `reload:interval-alive` |
| `/reload` 是否触发 `worldLoad` | **会触发**（推翻项目既有结论，受控实验复核） | 两包各自的「世界已加载」均二次输出；独立世界中 boot 计数 +1 |
| `/reload` 是否触发 `system.beforeEvents.shutdown` | **会触发**（受控实验：不退出世界，shutdown +1） | `reload:subscription event=shutdown` |
| `/reload` 后旧事件订阅是否残留 | **不残留** | 旧订阅计数停在 1，未重复累加 |
| 退出世界是否触发 `shutdown` | 会触发 | 第二次 shutdown 后日志终止 |
| 能否凭 `shutdown` 区分重载与退出 | **不能**，需看其后是否紧跟 `boot` | 受控实验 + 退出世界对比 |
| `/reload` 能否指定单个模组 | **不能**，命令不接受参数 | `reload API 探针` 报语法错误 |
| `getAllPlayers()` 返回的对象能否调 `respawn()` | **能**，`typeof` 为 `function` | `identity:respawn-member` |
| `instanceof SimulatedPlayer` 是否成立 | **成立** | `identity:instanceof` |
| 设备信息能否区分假人与真人 | **能**，假人 Desktop/0，真人 Mobile/4 | `identity:client-info` |
| 三个玩家查询口径是否一致 | **一致**，`sameSet=true` | `identity:player-lists` |
| 双标签能否共存 | **能**，两个标签同时存在 | `tag:dual` |
| 重复 `addTag` 返回 `false` 的含义 | **已存在**，非失败 | `tag:duplicate` |
| 标签长度上限 | **255 字符**（含），超出抛 `ArgumentOutOfBoundsError` | `tag:limits` |
| spawn 后第 0 刻 `isValid` | **`true`**，无需等待 | `lifecycle:tick-zero` |
| 同名重复 spawn 的行为 | **静默改写名称，加 `(2)` 后缀** | `lifecycle:duplicate-name` |
| `kill()` 是否移除实体 | **否**，连接仍在、名字仍占用、可被 `respawn()` | `cooldown` 组 + 命令实测 |
| `remove()` 后多久能安全重建同名 | **至少 5 刻**；0 刻会得到 `(2)` | `cooldown:respawn-interval-remove` |
| `kill()` 后等多久能重建同名 | **等多久都不行**，恒得 `(2)`——名字从未释放 | `cooldown:respawn-interval-kill` |
| 名称长度是否有 32 上限 | **没有**，33 字符仍成功；空格/中文/特殊字符均可 | `lifecycle:name-limits` |
| `kill()` 后 `isValid` 是否变 false | **不会**，恒为 true；血量归零但实体仍在 | `lifecycle:kill-state` |
| `respawn()` 是否复用原名 | **是**，名称不变，无 `(2)` | `lifecycle:respawn-name` |
| `respawn()` 后标签是否保留 | **完整保留**，立即与延迟 20 刻均未丢 | `lifecycle:respawn-tags` |
| 各事件是否对假人触发 | **全部触发且恰好一次** | `events` 组 |
| `doImmediateRespawn` 是否作用于假人 | **不作用**，开与关行为完全相同 | `rule:immediate-respawn` |
| `/reload` 后标签是否保留 | **完整保留**，按名称可找回 | `tag-persist-check` |
| `/reload` 是否清除模拟玩家 | **不清除**，实体仍在 | 受控实验 |
| 退出重进后模拟玩家是否存活 | **不存活**，实体消失 | 退出重进观察 |
| 假人能否被脚本驱动使用物品 | **能**，`useItem`/`useItemInSlot`/两个 `OnBlock` 都可调用 | `simitem` 组 |
| 假人使用物品时 `itemUse` 是否派发 | **派发**，before 与 after 同刻各一条，`cancel` 可写且真能拦住 | `simitem:event-itemuse` |
| 假人的真实游戏模式 | **Survival**（`getGameMode()` 回读确认，可切创造） | `simitem:recheck-gamemode` |
| `useItem` 是否消耗物品 | **不消耗**（四档传参一致，与 JSDoc 相符） | `simitem:passby-useitem` |
| `useItemOnBlock` 放置方块扣几个 | **扣 1**（生存）；创造不扣。**传参数量必须与槽内一致**，否则整叠被覆盖 | `simitem:passby-onblock` |
| 物品方法该传什么 | 传 `container.getItem(slot)` 或其 `clone()`；`getSlot()` 返回的 `ContainerSlot` **不被接受** | `simitem:passby-onblock` |
| `useItemOnBlock` 的消耗语义 | **按传入 `amount` 写回槽位**（特性，非 bug）；数量不匹配会表现为复制/丢失 | `simitem:passby-dup` |
| 假人放方块该用哪个入口 | **`useItemInSlotOnBlock(slot,...)`**——只传槽号，无写回问题 | `simitem:passby-dup-scope` |
| 能否用箱子里那叠物品的引用 | **能，但与 `new` 等价**（`getItem` 是快照）；箱子数量不受影响 | `simitem:chest-stack-use` |
| `useItemInSlot` 能操作哪些槽 | 只支持快捷栏 0–8；槽 9 返回 `false`；且会自动切 `selectedSlotIndex` | `simitem:slot-*` |
| 弓无箭时能否使用 | 不能：`itemStartUse` 不派发，`stopUsingItem()` 返回 `undefined` | `simitem:bow-without-arrows` |
| 药水三种投递方式的 typeId | 三个不同 id：`potion` / `splash_potion` / `lingering_potion` | `simitem:potion-typeid` |
| 药水喝完变成什么 | `minecraft:glass_bottle`（不是消失）；中断则不消耗 | `simitem:potion-drink` |
| 弓/三叉戟是否需要「松手」 | **需要**：不调 `stopUsingItem` 就永远不发射 | `simitem:twostage-*-no-release` |
| 弓的最短蓄力 | **3 刻**（2 刻不出、3 刻出）；三叉戟 **10 刻** | `simitem:twostage-*-hold-sweep` |
| 药水是否需要松手 | **不需要**：引擎 33 刻后自动完成，`itemCompleteUse` 派发 | `simitem:twostage-potion-no-release` |
| 鱼竿抛/收怎么触发 | **两次独立 `useItem`**：第一次出钩，第二次收钩 | `simitem:twostage-fishing-rod-timeline` |

## 组 reload

### R1：`/reload` 后旧定时器不残留

**实测数据**：模块顶层用 `system.runInterval` 起计数器，每 20 刻输出一次。`/reload` 前后：

```
13:18:59  FP_PROBE|reload|interval-alive|ticks=2040|sessionTick=621346
13:19:00  FP_PROBE|reload|interval-alive|ticks=2060|sessionTick=621366   <- 旧会话最后一次
13:19:00  FP_PROBE|boot|start|reason=module-top|tick=621374             <- 新会话开始
13:19:00  FP_PROBE|reload|counter-started|handle=2|interval=20
13:19:01  FP_PROBE|reload|interval-alive|ticks=20|sessionTick=621394    <- 新计数器从 20 开始
13:19:02  FP_PROBE|reload|interval-alive|ticks=40|sessionTick=621414
```

**结论**：`/reload` 后旧定时器**不再执行**。判定依据是 ticks 序列从 2060 断崖式回到 20，且此后全部 > 2060 的判定为空——若旧定时器残留，会出现两组 ticks 交错（一组继续累加、一组从 20 开始）。

**意义**：`add-fakeplayer-manager` 的 D9「重载不留下残留的旧执行」风险**不存在**，不需要主动 `clearRun` 旧句柄。心跳不会出现两份并行。

### R2：旧句柄能否被新会话清除

**未测出**。探针把句柄写入 `world` 动态属性并尝试在新会话 `clearRun`，但 R1 已证明旧定时器本身就会停止，该探针失去必要性。日志中未见 `clear-old-handle` 输出——因为探针走的是 `module-top` 分支，而该探针定义在 `reload` 组内需要显式触发。

**结论**：标记为未知，但**不影响设计**——旧定时器不残留，清除与否无意义。

### R3：`/reload` 会触发 `worldLoad`（推翻既有结论）

**这是本次最重要的发现**，因为它与项目既有记录直接冲突。

实测证据——两个包各自的 `worldLoad` 回调都输出了第二次：

```
13:17:17  FakePlayer 世界已加载 v0.1.0-骨架     <- 首次进世界
13:19:00  FakePlayer 世界已加载 v0.1.0-骨架     <- /reload 之后
```

探针包同源印证：`boot|start|reason=module-top` 在 13:17:17 与 13:19:00 各出现一次，说明模块顶层代码执行了两次。

**与既有结论的冲突**：`src/testing/game/run.js:27` 的注释写着「脚本重载后模块状态被重置，但 `worldLoad` 事件不会再次触发」。本次实测显示 `worldLoad` **确实会再次触发**。

**差异可能来自**：该注释是更早版本或更早游戏版本（1.26.52.3 之前）的观察。当前版本行为已变。

**影响**：

- `run.js` 的 `worldReady` 初值必须为 `true` 的理由不再成立，但保留无害
- `add-fakeplayer-manager` 的 D9 双入口设计**仍然正确且更安全**：`worldLoad` 与模块顶层 `system.run` 都会触发，靠幂等去重。若只挂 `worldLoad` 也能工作，但双入口对版本差异更鲁棒

**待复核**：建议在 `script-loading.md` 中更正该结论，并注明实测版本。

### R4：`/reload` 会触发 `system.beforeEvents.shutdown`

**首轮观察（不足以归因）**：

```
13:19:00  FP_PROBE|reload|subscription|event=shutdown|tag=module-top|count=1|detail=before
13:19:00  Plugin Discovered [API 探针] ...
13:19:00  FP_PROBE|boot|start|reason=module-top|tick=621374
```

首轮里 `shutdown` 出现在新会话加载之前。但**该次会话中途有过退出世界**（13:19:33 的第二次 shutdown 后日志终止，13:20:05 新世界从 tick=0 启动），因此不能确定这次 shutdown 是 reload 造成的还是退出世界造成的。

**受控实验（决定性证据）**：在独立探针世界 `qETyt-RjkaY=` 中，**全程不退出世界**，只执行一次 `/reload`：

```
基线（reload 前）: shutdown 出现 2 次，boot 出现 3 次
执行 /reload   ->  ok=true「函数和脚本文件已重新加载」
结果（reload 后）: shutdown 出现 3 次，boot 出现 4 次     <- 各 +1
```

时序：

```
13:22:53  FP_PROBE|reload|interval-alive|ticks=3080        <- 旧会话最后一条
13:22:54  FP_PROBE|reload|subscription|event=shutdown      <- shutdown 触发
13:22:54  Plugin Discovered [API 探针] ...                 <- 新会话加载
13:22:54  FP_PROBE|boot|start|reason=module-top|tick=3095
13:22:55  FP_PROBE|reload|interval-alive|ticks=20          <- 新计数器
```

**结论**：`/reload` **确实触发** `system.beforeEvents.shutdown`，与是否退出世界无关。

**意义**：这是可用的清理钩子。`add-fakeplayer-manager` 若需要在重载前保存状态或释放资源，可以挂在 `shutdown` 上。但结合 R1（定时器本就不残留），当前不需要用它做清理。

**局限**：退出世界也触发同一事件，因此**单凭该事件无法区分「重载」与「退出世界」**。判别方法是看 shutdown 之后是否紧跟 `boot`（重载会立即加载新会话；退出世界后要等下次进入才有）。

### R5：`/reload` 后旧事件订阅不残留

**实测数据**：`playerSpawn` 订阅在 13:17:18 触发一次（`count=1`，玩家「凯」进入）。`/reload` 后该订阅未再输出任何累加记录。

**结论**：旧订阅随旧会话一起失效，不会出现「同一事件被处理两次」。

**意义**：`add-fakeplayer-manager` 不必为「事件重复处理」设计防御，但保留幂等仍是对的（防的是我们自己重复订阅）。

### R6：`/reload` 命令不接受模组参数

**实测**：

```
reload                 -> ok=true，函数和脚本文件已重新加载
reload API 探针         -> ok=false，语法错误：意外的「API」
reload @s              -> ok=false，语法错误：意外的「@s」
```

**结论**：`/reload` 是全量重载，无法只重载某一个模组。

**意义**：探针包与正式包**无法通过 reload 隔离**。要做单包实验，只能在世界设置里禁用另一个包。这印证了 `add-api-probe-pack` 设计 D5「互斥启用」的必要性。

## 组 identity

在独立探针世界 `qETyt-RjkaY=`（只启用探针包，无正式包干扰）中执行 `/scriptevent fp:probe identity`。

**完整实测输出**：

```
FP_PROBE|identity|spawn|ok=true|name=fp_probe_id
FP_PROBE|identity|respawn-member|simulated=function|players=fp_probe_id:function,凯:undefined
FP_PROBE|identity|instanceof|simulated=true|note=native class，instanceof 行为未文档化
FP_PROBE|identity|client-info|rows=fp_probe_id:Desktop/0,凯:Mobile/4
FP_PROBE|identity|player-lists|all=2|queried=2|dimension=2|sameSet=true
FP_PROBE|identity|cleanup|removed=1|remaining=0|names=-
```

### I1：`getAllPlayers()` 返回的模拟玩家可以调 `respawn()`

**实测**：`typeof fp_probe_id.respawn === "function"`，而真人玩家 `凯` 为 `undefined`。

**结论**：`getAllPlayers()` 返回的对象在运行时**保留** `SimulatedPlayer` 的方法，即使类型声明是 `Player[]`。这意味着**运行期可以按 `respawn` 成员是否存在来区分模拟玩家**。

**重要限制**：这条只说明「对象上有没有这个方法」，不说明「脚本重载后还能不能拿到这个对象」。重载后旧引用必然丢失（R1 已证明旧会话的定时器与订阅都停止），只能通过 `getAllPlayers()` 重新取——而重新取到的对象**同样带 `respawn`**，因此重载后仍可调 `respawn()`。这解除了 `add-fakeplayer-manager` 原设计中的一条高风险项。

### I2：`instanceof SimulatedPlayer` 成立

**实测**：`fp_probe_id instanceof SimulatedPlayer === true`。

**结论**：native class 的 `instanceof` 判定**可用**，这是比成员探测更干净的判据。

### I3：设备信息判据成立，且假人与真人差异极大

**实测**：

```
假人 fp_probe_id : platformType=Desktop  memoryTier=0 (SuperLow, ≤1.5GB)
真人 凯           : platformType=Mobile   memoryTier=4 (SuperHigh, >8GB)
```

**结论**：`Desktop && memoryTier === SuperLow` 的组合**可作为确定性判据**——现实中不存在内存 ≤1.5GB 的桌面电脑。这验证了 `add-fakeplayer-manager` D4 的核心假设。

**注意**：`clientSystemInfo` 未抛异常（本次实测），但类型声明标注 `@throws`，实现仍需 try/catch 兜底。

### I4：三个玩家查询口径完全一致

**实测**：`getAllPlayers()` / `getPlayers()` / `dimension.getPlayers()` 均返回 2 个玩家，`sameSet=true`。

**结论**：三者可互换用于在线判定，无需担心口径差异。`add-fakeplayer-manager` 的 D5 在线判据可以直接用 `getAllPlayers()`。

### I5：组级清理有效

**实测**：`removed=1|remaining=0`，探针假人被正确移除且在线列表无残留。

**结论**：探针的副作用控制机制工作正常，可安全用于后续生成类探针。

## 组 tag

在独立探针世界执行 `/scriptevent fp:probe tag`。

**完整实测输出**：

```
FP_PROBE|tag|dual|firstResult=true|secondResult=true|tags=fp_probe,fp_probe_id
FP_PROBE|tag|duplicate|returned=false|before=2|after=2
FP_PROBE|tag|query|byMarker=1|byId=1|byEntities=1
FP_PROBE|tag|limits|rows=255:ok=true,256:throws=ArgumentOutOfBoundsError...,300:throws=ArgumentOutOfBoundsError...
FP_PROBE|tag|cleanup|removed=1|remaining=0|names=-
```

### T1：双标签可共存

**实测**：连续 `addTag("fp_probe")` 与 `addTag("fp_probe_id")`，两次均返回 `true`，`getTags()` 读回 `["fp_probe","fp_probe_id"]`。

**结论**：`add-fakeplayer-manager` 的 D2 双标签方案**可行**。标识标签与身份标签可以同时挂在同一实体上。

### T2：重复写入返回 `false`，代表「已存在」而非失败

**实测**：对已带 `fp_probe` 的实体再次 `addTag("fp_probe")`，返回 `false`，`getTags()` 数量前后都是 2（未变化）。

**结论**：文档所说 *"can fail if the tag already exists"* 得到证实。**实现必须把 `false` 视为「已达成目标」**，不能据此判定创建失败——否则会留下「实体已存在但被误判为创建失败」的无标签残留。

### T3：按标签检索三条路径都可用

**实测**：`byMarker=1`（`world.getPlayers({tags:["fp_probe"]})`）、`byId=1`（按身份标签）、`byEntities=1`（`dimension.getEntities({tags})`）全部命中。

**结论**：`add-fakeplayer-manager` 的 D3 三层查找可以依赖标签检索。批量用标识标签、单点用身份标签，两条路径均有效。

### T4：标签长度上限是 255 字符（含）

**实测**：

```
255 字符 -> ok=true
256 字符 -> ArgumentOutOfBoundsError: tag length, Value: 256, Argument max: 255
300 字符 -> ArgumentOutOfBoundsError: tag length, Value: 300, Argument max: 255
```

**结论**：上限 **255**，超出抛 `ArgumentOutOfBoundsError`，错误信息里明确给出 `Argument max: 255`。文档说的「必须少于 256 字符」与实测一致。

**影响**：`fp:fakeplayer_` 前缀约 13 字符，`fakePlayerId` 约 9 字符，总计远低于 255，无风险。但校验仍应保留，防止将来自定义身份超限。


## 组 cooldown

在独立探针世界执行 `/scriptevent fp:probe cooldown`。

### C0（关键）：`kill()` 不是移除，假人连接仍在、名字仍被占用

**这是本组最重要的发现，也是我最初误解的地方。**

实测证据一——命令层面：

```
kill @a[name="fp_probe_cd"]      ->  "已清除 fp_probe_cd"      （看起来成功了）
testfor @a[name="fp_probe_cd"]   ->  "发现 fp_probe_cd"        （实际仍在）
```

实测证据二——玩家列表层面，执行过 `kill` 之后：

```
testfor @a -> 发现 凯, fp_probe_cd, fp_probe_cd(2), fp_probe_cd(3), fp_probe_cd(4), fp_probe_cd(5)
```

6 个假人**全部仍在在线列表**，一个都没消失。

**结论**：`kill()` 只让玩家进入死亡状态，**模拟玩家的连接没有断开，名字继续被占用，可以被 `respawn()` 复活**。这与真人玩家一致，但对假人管理有决定性影响：

| 操作 | 实体是否移除 | 名字是否释放 | 能否复活 |
| --- | --- | --- | --- |
| `kill()` | **否**，进入死亡态 | **否** | 能，`respawn()` |
| `remove()` | **是** | **是** | 否 |

**设计影响**：

1. **删除假人必须用 `remove()`，绝不能用 `kill()`**。用 `kill()` 会让假人变成"死亡但未删除"，既不在线存活、又占着名字与名额，正是 `add-fakeplayer-manager` D6 归因里最难处理的状态。
2. **`kill()` 的正确用途只有两个**：触发自动重生流程（`autoRespawn=true` 时）、模拟死亡场景测试。
3. 探针自身的清理也踩了这个坑：早期用 `kill` 清理导致 6 个残留假人占名，干扰了 cooldown 的后续轮次。已改为 `remove()` 并新增 `cleanup` 组。

### C1：`remove()` 后的安全重建间隔是 5 刻

**实测数据**（`remove()` 结束假人后按不同间隔重建同名）：

```
gap=0  -> name = fp_probe_cd(2)     <- 被改写，冷却不足
gap=5  -> name = fp_probe_cd        <- 干净
gap=10 -> name = fp_probe_cd        <- 干净
gap=20 -> name = fp_probe_cd        <- 干净
gap=40 -> name = fp_probe_cd        <- 干净
```

**结论**：`remove()` 后需要**至少 5 刻**才能安全重建同名。0 刻会撞上引擎尚未完成的清理，导致名称被改写为 `(2)`。

**对 D10b 的影响**：原设计取 20 刻，实测显示 **5 刻已足够**。但考虑到：

- 这是单次实验，样本有限
- 不同设备、不同实体数量下清理耗时可能不同
- 冷却多等几刻几乎无代价（只是上线延迟）

**建议保留 20 刻作为保守值**，但在 design 中注明「实测下限为 5 刻，取 20 是安全余量」而非「20 刻是必需的」。

### C2：`kill()` 后无论等多久，重建同名都得到 `(2)`

**首次测量（有污染）**：

```
gap=0 -> (2)   gap=5 -> (3)   gap=10 -> (4)   gap=20 -> (5)   gap=40 -> (6)
```

名称持续累积。原因是探针自身的缺陷：`first` 实体未登记清理，每轮都留下一个占名者，导致累积。

**修正后重测（干净环境）**：

```
remove() : gap=0 -> (2)   gap=5/10/20/40 -> fp_probe_cd（干净）
kill()   : gap=0 -> (2)   gap=5 -> (2)   gap=10 -> (2)   gap=20 -> (2)   gap=40 -> (2)
```

**结论**：`kill()` 之后**无论等 0 刻还是 40 刻，重建同名都会得到 `(2)`**。

这不是「冷却不够长」，而是**冷却对 `kill()` 根本不适用**——因为 `kill()` 从未释放名字（见 C0）。原主一直占着 `fp_probe_cd`，任何时刻重建都只能拿到 `(2)`。

**对设计的决定性影响**：

| 结束方式 | 等 0 刻 | 等 5 刻 | 等 40 刻 |
| --- | --- | --- | --- |
| `remove()` | `(2)` 被改写 | 干净 | 干净 |
| `kill()` | `(2)` | `(2)` | `(2)` |

**因此「下线冷却」这个机制只对 `remove()` 有意义。** 若误用 `kill()` 做删除，冷却再长也无法避免重名——这从反面证明了「删除必须用 remove」这条约束的必要性。

**遗留问题**：`kill()` 后调用 `respawn()` 是否复用原连接与原名（而非产生 `(2)`）？这决定了自动重生流程能否保住名称。需单独探针验证，归入 lifecycle 组。


## 组 lifecycle

在独立探针世界执行 `/scriptevent fp:probe lifecycle`。

### L1：spawn 后第 0 刻 `isValid` 即为 `true`

**实测**：`spawned=true|error=-|isValid=true`，不等待任何刻。

**结论**：生成后立即可用，不需要 `waitTicks` 来确认成功。

### L2：同名重复 spawn 被引擎自动加 `(2)` 后缀

**实测**：

```
第一次 spawn "fp_probe_dup" -> "fp_probe_dup"
第二次 spawn "fp_probe_dup" -> "fp_probe_dup(2)"
```

**结论**：引擎不抛错、不拒绝，而是静默改写名称，后缀 `(2)` 无空格。这证实了 D7 的判断。

### L3：名称长度与字符几乎没有限制

**实测**：

```
1 字符     -> ok, name=a
16 字符    -> ok
32 字符    -> ok
33 字符    -> ok（超出 32 仍成功）
含空格     -> ok, name="with space"
中文       -> ok, name="假人测试"
特殊字符   -> ok, name="a@b#c"
```

**结论**：**名称没有 32 字符上限**，33 字符也能创建。空格、中文、`@#` 等特殊字符均可。这推翻了此前「按 32 截断」的保守做法——截断不仅无必要，还会破坏用户设定的名称。

**影响**：`add-fakeplayer-manager` 的名称校验只需防重复与空白，不必强制 32 截断。长度上限应另测（本次未测出真实上限）。

### L4：`kill()` 后实体一直存在，`isValid` 恒为 `true`

**实测**（kill 后逐刻观测 6 刻）：

```
t0: valid=true | hp=0 | online=true
t1: valid=true | hp=0 | online=true
t2: valid=true | hp=0 | online=true
t3: valid=true | hp=0 | online=true
t4: valid=true | hp=0 | online=true
t5: valid=true | hp=0 | online=true
```

**结论**：`kill()` 后血量归零，但**实体仍然存在、仍在在线列表、`isValid` 始终为 true**。这从脚本侧独立印证了 C0 的结论。

**关键**：不能靠 `isValid` 判断假人是否「活着」，它只表示「实体是否加载」。存活判定必须读血量。

### L5：`respawn()` 复用原连接与原名

**实测**：

```
respawnResult=true
nameAfterRespawn=fp_probe_respawn
sameAsBefore=true
online=true
```

**结论**：`respawn()` 后名称**完全不变**，没有产生 `(2)`。重生复用同一个玩家连接。

**印证**：重生后立即用同名 spawn，得到 `fp_probe_respawn(2)`——说明原名仍被那个连接占用，这从反面证明复用成立。

### L6：`respawn()` 后标签完整保留

**实测**（重生前先打两个标签）：

```
before        = fp_probe_marker,fp_probe_id
afterImmediate= fp_probe_marker,fp_probe_id
afterDelay    = fp_probe_marker,fp_probe_id
keptMarker=true  keptId=true
```

**结论**：重生后双标签**完整保留**，立即与延迟（20 刻）各测一次都未丢失。

**影响**：`add-fakeplayer-manager` **不需要**在重生后补写标签。原设计中的「重生后校验并补写标签」是防御性冗余，可降级为「可选的自检项」而非必需流程。

## 组 events

在独立探针世界执行 `/scriptevent fp:probe events`。每组阶段前后各报告一次事件计数并清零。

**完整实测输出**：

```
FP_PROBE|events|baseline|counts=-
FP_PROBE|events|after-spawn|counts=playerSpawn=1
FP_PROBE|events|after-kill|counts=entityHealthChanged=1,entityDie=1
FP_PROBE|events|after-respawn|counts=playerSpawn=1
FP_PROBE|events|after-remove|counts=entityRemove=1,playerLeave=1
```

### E1：每个生命周期事件都对模拟玩家触发，且恰好一次

| 动作 | 触发事件 | 次数 |
| --- | --- | --- |
| spawn | `playerSpawn` | 1 |
| kill | `entityHealthChanged` + `entityDie` | 各 1 |
| respawn | `playerSpawn` | 1 |
| remove | `entityRemove` + `playerLeave` | 各 1 |

**结论**：`add-fakeplayer-manager` 的 **D9b 事件驱动方案完全可行**。四类状态变化都有对应的可靠事件，且不会重复触发。

**这大幅降低了心跳的必要性**：原设计认为「`playerLeave` 是否对假人触发未验证」（P35）是心跳存在的主要理由之一，现已证实会触发。心跳可以降为纯兜底（防静默消失），周期可放宽。

### E2：`entityHealthChanged` 不是逐刻轮询

**实测**：kill 阶段只触发 1 次（血量 20→0），死亡后 6 刻内未再触发。

**结论**：该事件按变化触发，不产生持续开销。可安全用于存活状态维护。

### E3：`playerLeave` 对假人触发

**实测**：`remove()` 阶段 `playerLeave=1`。

**结论**：假人被移除时会触发玩家离开事件。因此「离线」可由事件驱动，不必依赖扫描。


## 组 rule

在独立探针世界执行 `/scriptevent fp:probe rule`。

### R1：`doImmediateRespawn` **不作用于**模拟玩家

**实测**（分别在规则关闭与开启时 kill 假人，等 10 刻后观测）：

```
rule=false: online=true, valid=true
rule=true : online=true, valid=true      <- 完全相同
```

**结论**：无论 `doImmediateRespawn` 开启还是关闭，假人被 kill 后**都停在「在线但血量 0」状态**，不会被引擎自动重生。

**这是好消息**，它消除了 `add-fakeplayer-manager` 原设计中的一个高风险：

| 原担忧 | 实测结论 |
| --- | --- |
| 规则开启时引擎会先于本系统重生，导致 `autoRespawn=false` 失效 | **不会**，规则对假人无效 |
| 死亡事件与生成事件可能乱序 | **不会**，假人只会在本系统调 `respawn()` 时重生 |

**设计影响**：

1. **本系统是模拟玩家重生的唯一发起者**。不存在「引擎抢先重生」的情况，死亡处理流程可以简化。
2. `autoRespawn` 开关的语义**就是字面意思**——关闭时假人绝不会自己复活，不必担心外部因素绕过。
3. 「死亡与生成事件乱序」的幂等防御**优先级降低**（仍保留，但不再是必需的高风险项）。

**局限**：本次只测了 `doImmediateRespawn` 一条规则。其他规则（`keepInventory`、`doMobLoot`、`doEntityDrops`）对假人死亡掉落的影响未测。


## 组 tag-persist（跨重载标签保留）

分两步执行：第一步生成假人并打标签，第二步在重载后按名称找回并读标签。

**第一步实测**：

```
FP_PROBE|tag-persist|step1|ok=true|name=fp_probe_persist|tags=fp_probe_marker,fp_probe_id
FP_PROBE|tag-persist|keep-alive|name=fp_probe_persist
```

**第二步实测**（`/reload` 后）：

```
FP_PROBE|tag-persist-check|read|storedName=fp_probe_persist
FP_PROBE|tag-persist-check|scan|onlineCount=2|onlineNames=fp_probe_persist,凯|targetFound=true
FP_PROBE|tag-persist-check|verdict|verdict=checked|tags=fp_probe_marker,fp_probe_id|keptMarker=true|keptId=true
```

### TP1：`/reload` 后标签完整保留

**结论**：`/reload` 之后，模拟玩家仍然在线、两个标签都还在、按名称能找回。

**影响**：`add-fakeplayer-manager` 的恢复流程**可以依赖身份标签**定位重载前的假人，不必退化为名称匹配。这解除了设计中最担心的退化路径。

### TP2：`/reload` 不会清除模拟玩家（受控实验）

**实测**：

```
reload 前: 发现 凯, fp_probe_persist
执行 /reload
reload 后: 发现 凯, fp_probe_persist      <- 仍在
```

**结论**：脚本重载只重置脚本内存，**不动世界中的实体**。这与 `add-fakeplayer-manager` D9 的假设一致。

### TP3：退出世界重进后模拟玩家消失（重要）

**观察**：13:47:23 生成的 `fp_probe_persist`，在 13:48 那次**退出重进**后不再存在于在线列表（`testfor` 找不到）。

**结论**：模拟玩家**不能跨越「退出世界→重进」存活**，但能跨越 `/reload` 存活。

| 场景 | 模拟玩家是否存活 | 标签是否保留 |
| --- | --- | --- |
| `/reload` | **是** | **是** |
| 退出世界重进 | **否** | 无从验证（实体已不存在） |

**这对设计的影响很大**：

1. **重载恢复**（`/reload`）：走「按标签绑定已有实体」路径，实体还在，直接复用
2. **重进恢复**（退出重进）：实体已不存在，只能**全部重建**，注册表是唯一依据
3. 因此 D9 的双入口设计**两条路径的处理方式不同**，不能共用一套逻辑

**局限**：本次未在「退出重进」场景下成功验证标签保留，因为实体本身已消失。若将来需要确认标签是否随存档保留，需用非玩家实体（如盔甲架）测试。


## 组 edge（边界行为）

在独立探针世界执行 `/scriptevent fp:probe edge`。

### EG1：未加载区块处可正常 spawn

**实测**：

```
距离 1000  : ok, isValid=true, name=fp_probe_far1000
距离 10000 : ok, isValid=true, name=fp_probe_far10000
距离 30000 : ok, isValid=true, name=fp_probe_far30000
```

**结论**：**不需要预先建 ticking area**。`spawnSimulatedPlayer` 在远离玩家的未加载区块处也能成功创建假人，且返回的实体 `isValid` 立即为 true。

**影响**：`add-fakeplayer-manager` 的创建流程可以去掉「先建 ticking area」这一步，简化实现。

### EG2：间隔 20 刻可连续生成 8 个，无异常

**实测**：`created=8|gap=20`，8 个全部成功，无抛错、无崩溃。

**结论**：20 刻间隔是安全的。这与 C1 的 5 刻下限不矛盾——5 刻是「移除后重建同名」的下限，20 刻是「连续新建不同名」的保守值。

### EG3：在线名额上限至少 32

**实测**：`created=20|online=32|failReason=-`

在已有 12 个在线玩家的基础上又成功创建 20 个，总计 32 个在线，**未触发任何上限错误**。

**结论**：名额上限 ≥32。真实上限未测出（未继续加压）。

**影响**：菜单不需要显示「名额已满」的硬限制提示，除非实测出确切上限。

### EG4：`getGameMode()` / `setGameMode()` 对假人可用

**实测**：

```
before=Survival
setGameMode(Creative) -> ok
after=Creative
```

**结论**：游戏模式可读可改，返回值是 `GameMode` 枚举的字符串形式（`"Survival"` / `"Creative"`）。

**影响**：详情界面可以显示并切换游戏模式。

### EG5（关键）：Creative 免疫 kill，因此永远无法重生

**初测**（未测 kill 后血量）：

```
setGameMode(Creative) -> ok
kill() -> respawn() -> false        <- 失败
```

初测据此误判为「Creative 模式下 respawn 失败」。**四模式对照实测后修正**：

### EG5b：四种游戏模式的 kill 免疫性

**实测**（每种模式独立创建假人，设模式 → 读血量 → kill → 读血量 → respawn → 读血量）：

| 模式 | kill 前 | kill 后 | respawn 返回 | 重生后 |
| --- | --- | --- | --- | --- |
| Survival | 20 | **0** | `true` | 20 |
| **Creative** | 20 | **20** | **`false`** | 20 |
| Adventure | 20 | **0** | `true` | 20 |
| Spectator | 20 | **0** | `true` | 20 |

**结论一：`kill()` 只有 Creative 免疫**。Survival、Adventure、Spectator 三种模式下 kill 都成功（血量归零）。

**结论二：`respawn()` 返回 `true` 当且仅当玩家当时是死的**，与游戏模式无关。证据链：

| 场景 | 调用前是否死亡 | respawn 返回 |
| --- | --- | --- |
| Survival kill 后 | 是（hp=0） | `true` |
| Adventure kill 后 | 是（hp=0） | `true` |
| Spectator kill 后 | 是（hp=0） | `true` |
| Creative kill 后 | **否**（hp=20，免疫） | `false` |
| Spectator 存活时 | **否**（hp=20） | `false` |

五个数据点全部一致：**`respawn()` 的成功条件是「玩家已死亡」，不是「游戏模式是 Survival」**。

**修正原判断**：初测把「Creative 下 respawn 失败」归因为游戏模式限制，实际归因是**Creative 免疫 kill 导致玩家从未死亡**。

**对实现的影响**：

1. **不能靠「切回 Survival」来解决 respawn 失败**——真正的条件是玩家已死亡。若玩家活着，切模式也没用。
2. **`respawn()` 前应先确认玩家确实处于死亡态**（血量 ≤0），否则调用必然返回 `false`。
3. **Creative 假人永远不会死**，因此「死亡处理」流程对它根本不会触发——`autoRespawn` 开关对 Creative 假人无实际作用。
4. **Spectator 假人与普通假人无异**：可被 kill、可被 respawn、血量正常。不需要为它写特殊逻辑。

**未测**：先 kill（hp=0）再切 Creative，此时 respawn 是否成功。理论上「已死亡」条件满足，应该成功，但未验证。


### EG5c：`respawn()` 不改变游戏模式

**实测**（三种可被 kill 的模式，设模式 → kill → respawn → 读模式 → 等 20 刻再读）：

| 设定模式 | kill 前 | kill 后 | 重生后 | 20 刻后 | 变化 |
| --- | --- | --- | --- | --- | --- |
| Survival | Survival | Survival | Survival | Survival | **否** |
| Adventure | Adventure | Adventure | Adventure | Adventure | **否** |
| Spectator | Spectator | Spectator | Spectator | Spectator | **否** |

**结论**：游戏模式是玩家的持久属性，**跨越死亡与重生保持不变**，且不会延迟变化。

**对实现的影响**：

1. **不需要在重生后恢复游戏模式**——省一步操作，也避免多余的状态写入
2. **注册表的游戏模式字段只需在创建与用户主动修改时更新**，重生流程不必同步
3. **Creative 假人的「免疫 kill」无法靠重生规避**——它永远活着，重生也改变不了这一点；若要让它可被杀，只能主动切模式

### EG6：假人不会自然死亡

**实测**：在 y=120 生成后观测 8 秒（80 刻），血量恒为 20，始终在线：

```
t0~t70: hp=20 | online=true
```

**结论**：模拟玩家**不会因摔落等环境因素死亡**（至少在此场景下不会）。

**可能原因**（未验证）：模拟玩家不受摔落伤害、或生成后停在原处未下落。

**影响**：`add-fakeplayer-manager` **不需要防御自然死亡**，死亡只来自 `kill()` 或本系统的主动操作。这简化了 D6 的归因逻辑——「死亡待重生」状态只会在明确的 kill 之后出现。


## 组 enum（原生枚举的运行时可用性）

在双包共存的世界执行 `/scriptevent fp:probe enum`。

**完整实测输出**：

```
FP_PROBE|enum|gamemode|values=Survival,Creative,Adventure,Spectator
FP_PROBE|enum|vanilla-data|values=throws=ReferenceError:Module [@minecraft/vanilla-data] is unrecognized. If this is a Native module, did you remember to add it to your manifest.json?
FP_PROBE|enum|dimension-typeid|rows=overworld.typeId=undefined,overworld.id=minecraft:overworld
```

### EN1：`GameMode` 枚举运行时可用

**结论**：`import { GameMode } from "@minecraft/server"` 在游戏内正常工作，取值 `Survival` / `Creative` / `Adventure` / `Spectator`。

**限制**：core 层**不能**用它。core 层必须零游戏依赖才能在 Node 侧跑测试，一旦 import 游戏模块，`node --test` 立即报 `Cannot find package '@minecraft/server'`。

因此正确分层是：

| 层 | 游戏模式表示 | 能否 Node 测试 |
| --- | --- | --- |
| `core/record.js` | 手写字符串列表 | **能** |
| `adapter/gamemode.js` | 原生 `GameMode` | 否，需真机 |

`adapter` 层负责在启动时比对两者，不一致立即报错，把版本漂移从「某模式假人创建失败」这种隐蔽问题变成启动期可发现的问题。

### EN2：`@minecraft/vanilla-data` 运行时不可用

**实测**：import 该模块抛 `ReferenceError: Module [@minecraft/vanilla-data] is unrecognized`。

**结论**：`@minecraft/vanilla-data` 只是**类型定义包**，游戏引擎不提供这个运行时模块，也不在官方模块清单（`bedrock-samples/metadata/script_modules/` 里没有它）。

**影响**：

1. 它只能出现在 `devDependencies` 供类型提示，**绝不能在运行时 import**
2. `MinecraftDimensionTypes` 等常量不可用，维度标识只能手写字符串
3. 若在 adapter 里 import，模组会直接崩溃

### EN3：`Dimension` 没有 `typeId`

**实测**：`dimension.typeId` 为 `undefined`，`dimension.id` 为 `"minecraft:overworld"`。

**结论**：取维度标识必须用 `dimension.id`，`typeId` 在 `Dimension` 上不存在（类型声明里也没有）。

### EN4：维度标识的正确写法

| 做法 | 可用性 |
| --- | --- |
| `import { MinecraftDimensionTypes }` | **不可用**，运行时无该模块 |
| `dimension.id` | **可用**，返回 `"minecraft:overworld"` |
| 手写 `"minecraft:overworld"` | 可用，但需自行维护 |

因此维度标识必须手写常量或从 `dimension.id` 读取。


## 组 dp（世界动态属性容量）

在探针世界执行 `/scriptevent fp:probe dp`。这组结论是单条持久化方案（D12）的容量依据。

### DP1：键数量上限宽松，200 条未触顶

**实测**：

```
FP_PROBE|dp|key-count|created=200|limit=200|failReason=-|hitLimit=true
```

连续写入 200 条动态属性全部成功，未触任何上限。

**结论**：键数量不是单条持久化方案的瓶颈。项目维护者的经验判断（「几乎不限」）得到实测支持。

**局限**：只测到 200 条。真实上限可能更高，但 200 已远超合理假人数量。

### DP2：单值上限 32767 字节

**实测**：

```
1024 : ok
4096 : ok
8192 : ok
16384: ok
32768: throws ArgumentOutOfBoundsError: String length for dynamic property ..., Argument max: 32767
65536: throws（同上）
```

**结论**：单条动态属性值上限为 **32767 字节**（约 32 KB），32768 即抛错，错误信息明确给出 `Argument max: 32767`。

**影响**：单条假人记录的序列化长度必须小于该值。实现取 32000 作为保守上限，留 767 字节余量。

### DP3：`getDynamicPropertyIds()` 可靠

**实测**：

```
totalKeys=205 | foundKnown=3 | knownCount=3
stableOrder=true | hasForeignKeys=true
sample=fp_probe_dp_enumC,fp_probe_dp_enumA,fp_probe_dp_199,...
```

| 属性 | 结果 |
| --- | --- |
| 是否返回全部已知键 | **是**，3/3 命中 |
| 顺序是否稳定 | **是**，连续两次读取完全一致 |
| 是否含其他来源的键 | **是**，`hasForeignKeys=true` |

**结论**：该接口可用于索引损坏时重建身份列表，但**必须按前缀过滤**——它会返回世界上所有动态属性键，包括其他模组的。

**注意顺序**：虽然两次读取稳定，但**顺序不是插入序**（样本中 `enumC` 排在 `enumA` 前，`199` 排在 `198` 前）。因此不能依赖顺序表达任何语义。

### DP4：删除动态属性可完全回收空间

**实测**：

```
before=4051 | afterWrite=8167 | afterDelete=4051
grew=4116 | reclaimed=4116
```

写入 4096 字节的值使总量增加 4116 字节（含键名开销），删除后**精确回到写入前的 4051**。

**结论**：把动态属性设为 `undefined` 能完全释放空间，删除假人不会造成容量泄漏。

**影响**：单条持久化方案下，假人数量与总字节数成正比关系成立且可逆——删除假人后容量真正归还。


## 组 menu（自定义命令与菜单）

### MN1：`/reload` 时重复注册同名命令会抛错

**实测**：

```
15:13:50 [error] CustomCommandError: Custom Command reload failed,
         cannot change parameters for 'fp:menu' during reload.
```

**结论**：命令注册表在 `/reload` 后**仍然保留**。再次注册同名命令会因「参数无法更改」而抛错。

**处理**：捕获该特定错误并视为成功——命令已经存在，这正是期望状态。

### MN2：`system.beforeEvents.startup` 在 `/reload` 后不触发

**实测**：连续多次 `/reload` 后，日志中 `startup` 相关记录数为 **0**。

**结论**：`startup` 事件只在**进入世界**时触发，`/reload` 不触发它。

**影响**：自定义命令的注册代码放在 `startup` 回调里，因此 `/reload` 后**不会重新注册**。这带来两个后果：

1. 开发期改了命令定义（参数、权限），`/reload` 不会生效，必须退出重进世界
2. 但命令本身在重载后仍然可用——因为注册表保留了它

**这也是 MN1 报错的根源**：重载后脚本重新执行、订阅了 `startup`，但该事件不会再触发，所以报错实际来自进入世界时的重复注册尝试。


## 组 closing（世界关闭标记与生命周期对齐）

在探针世界执行 `/scriptevent fp:probe closing` / `closearm` / `closeread`。这组结论决定「假人能否跨世界重启恢复」这个功能怎么做。

背景问题：假人实体在退出世界后全部消失，而注册表记录仍在。系统需要区分三种情况——脚本重载（实体还在，不该动）、正常退出（该按开关恢复）、强制退出（无法确认，该保守处理）。

### P60：`shutdown` 里能写动态属性，且跨会话持久化

**实测**：

```
16:30:07 FP_PROBE|closing|shutdown|count=1|tick=214881
         rows=setDynamicProperty=ok,readBack=closing@214881,
              getAllPlayers=ok,count=9,firstPlayerName=fp_fgjxhr

16:30:23 FP_PROBE|closing|worldload-entities|count=9
         closingValue=closing@214881        <- 新会话读到了旧会话写的值
```

**结论**：`system.beforeEvents.shutdown` 属于 before 事件，官方声明「before 事件中任何修改游戏状态的 API 都不会工作」，但 **`setDynamicProperty` 是例外**——它可用，且写入内容跨会话持久化。

**影响**：可以在关闭时记录「世界正在正常关闭」这个事实，作为下次启动的判断依据。

### P61：`/reload` 后实体仍在

**实测**（管理器初始化日志，两次连续的 reload）：

```
16:29:06 [假人框架] 初始化完成（module-top）：9 个假人，已绑定 8 个，待重建 0 个
16:30:07 [假人框架] 初始化完成（module-top）：9 个假人，已绑定 8 个，待重建 0 个
```

**结论**：`/reload` 不会移除实体。重载后启动时，假人实体全部仍可绑定。

**影响**：**实体是否存在**是区分「脚本重载」与「世界真退出」的可靠判据，不需要额外区分 shutdown 的触发原因。

### P62：强制退出时 `shutdown` 不触发

**实测**：

```
（强制退出前）FP_PROBE|closearm|arm|ok=true|value=armed@217976
（杀进程重进后）
16:34:07 FP_PROBE|closeread|read|value=armed@217976|shutdownCount=0
         强制退出前的 closing|shutdown 记录：空
```

标记保持 `armed@217976`，**没有被改成 `closing@` 前缀**，说明 shutdown 回调没有执行。

**结论**：强制退出（从后台杀进程）时 `shutdown` 事件**不触发**。

**影响**：关闭标记缺失即可判定为「上次异常退出」，这是崩溃检测的直接依据。

### P63：正常退出后实体全部消失

**实测**（同一日志中三次初始化的对比）：

```
16:29:06 /reload   → 已绑定 8，待重建 0     <- 实体在
16:30:07 /reload   → 已绑定 8，待重建 0     <- 实体在
16:30:57 正常退出重进 → 已绑定 0，待重建 8   <- 实体全没了
```

**结论**：正常退出世界后，全部模拟玩家实体消失，而注册表记录保留。

**影响**：重启后必须按记录重建实体，否则假人永远回不来。

### P64：动态属性跨强制退出保留

**实测**：强制退出前写入 `armed@217976`，杀进程重进后读回仍是 `armed@217976`。

**结论**：世界动态属性在强制退出时**不会丢失**，最后成功写入的值会保留。

**影响**：关闭标记可作为跨会话判据——它不会因为崩溃而变成「未写入」状态，只会停留在上次正常关闭时写的值。因此判断依据是**标记的格式**（是否以 `closing@` 开头）而不是「有没有标记」。

### 汇总：判定矩阵

| 关闭标记 | `worldLoad` 时实体 | 判定 | 正确处理 |
| --- | --- | --- | --- |
| `closing@<tick>` | 存在 | 脚本重载 | 保持在线，不重建 |
| `closing@<tick>` | 不存在 | 正常退出 | `autoOnline && online` 同时为真才重建 |
| 非 `closing@` 或不存在 | 不存在 | 强制退出 | 修复为离线，一律不重建 |
| 任意 | 存在 | 记录与实体不一致 | 以实体为准，置为在线 |

> **修订（2026-12-06）**：第三行原写作「按自动上线开关决定是否重建」，只看 `autoOnline` 会把玩家的手动下线静默撤销（真机日志见 `docs/pitfalls/fakeplayer-auto-online-revives-manual-offline.md`）。现要求 `autoOnline`（许可）与 `online`（上次是否在线）同时为真。

### 一个被推翻的假设

**原假设**：「before 事件里什么都不能改，所以 shutdown 时无法记录任何东西」。

**实测推翻**：`setDynamicProperty` 在 before 事件中可用。官方文档的措辞是「修改**游戏状态**的 API」，动态属性属于脚本自有数据而非游戏状态，因此不受限制。

这条差异很重要——它让「关闭时记录状态」这个方案从不可行变为可行。


## 组 simname（失效实体的属性读取）

在探针世界执行 `/scriptevent fp:probe simname`。这组结论解释了一类很难定位的现象：日志里反复出现 `Failed to get property 'name'`，但代码看起来处处有 `?.` 保护。

### P65：`remove()` 之后读 `name` 必抛错，`isValid` 仍可读

**实测**：

```
FP_PROBE|simname|alive|ok=true|name=fp_probe_nm_alive|isValid=true
FP_PROBE|simname|after-kill|ok=true|name=fp_probe_nm_alive|isValid=true
FP_PROBE|simname|after-remove|immediateOk=false|immediateError=Error:Failed to get property 'name'.|delayedOk=false|isValid=false
FP_PROBE|simname|stale-in-list|count=3|rows=fp_probe_nm_alive:valid=true,自动上线开:valid=true,凯:valid=true
```

| 场景 | 读 `name` | 读 `isValid` |
| --- | --- | --- |
| 存活 | ✅ | ✅ `true` |
| `kill()` 后 | ✅ 仍可读 | ✅ `true` |
| **`remove()` 后** | ❌ **必抛错** | ✅ **可读 `false`** |

立即读与延迟 5 刻后读都抛错，说明不是时序问题，是实体已失效后的稳定行为。

**关键结论**：`?.` 防不住这个错误。可选链只处理 `null` / `undefined`，而这里是**对象还在、属性访问器抛异常**。

### 正确写法：先查 `isValid` 再读属性

```js
function safeNameOf(entity) {
  if (!entity) return undefined;
  try {
    if (!entity.isValid) return undefined;   // ← 关键：先查有效性
    return entity.name;
  } catch {
    return undefined;
  }
}
```

只靠 `try/catch` 也能不崩，但每次失效都产生一条 warning 日志，长期运行会淹没真正的错误。

### 更隐蔽的坑：`try` 包在循环外会误判全部

```js
// 错：一个失效实体让整次查找返回「找不到」
function findByName(name) {
  try {
    for (const player of world.getAllPlayers()) {
      if (player.name === name) return player;
    }
  } catch { /* 忽略 */ }
  return undefined;
}

// 对：逐项保护，失效的跳过，其余继续比对
function findByName(name) {
  let players;
  try { players = world.getAllPlayers(); } catch { return undefined; }
  for (const player of players) {
    try {
      if (player.name === name) return player;
    } catch { continue; }
  }
  return undefined;
}
```

`world.getAllPlayers()` 可能返回正在失效的实体。`try` 包在整个循环外时，**第一个失效实体就让整次查找返回「找不到」**，结果把所有在线假人都误判成离线。这类 bug 表现为「偶发状态错乱」，极难定位。

### 为什么这在本项目里特别容易踩

假人的生命周期里，`remove()` 是常规操作（删除假人、自动重生关闭转离线、收敛多重实体都会调用）。而事件回调（`entityDie`、`entityHealthChanged`、`entityRemove`）到达时，实体很可能已经被引擎清理。两者叠加，失效实体是常态而非例外。

### 复现方式

```
/scriptevent fp:probe simname
```

探针依次测存活、`kill()` 后、`remove()` 后、以及在 `getAllPlayers()` 结果里读名字，四种场景各自的成功与失败。

## 组 pose / spawnpoint / interact / dimtype（姿态、重生点、交互、维度枚举）

> 实测日期：2026-12-05 20:50–20:57。探针跑在 `fp:test` 维度的常加载测试平台上（标识 `fp:test_platform`，中心 `(0,64,0)`，32×32，地面方块在 `y=63`）。

### 前提：姿态测试必须站在被 tick 的区块里

这是本轮最重要的一条方法论结论。同一段代码在主世界未加载区块与常加载平台上**结果完全不同**：

| 操作 | 主世界未加载区块 | 常加载平台 |
| --- | --- | --- |
| `lookAtLocation` 俯仰 | **恒为 0** | 79.3 / -78.5 |
| `setRotation({x})` | 0 | 0 |

未加载区块里实体存在、`isValid` 为 true，但**不被 tick**，姿态写入后立刻被引擎归零。任何涉及姿态、重力、AI 的探针都必须先确保目标区块在常加载区。

**注意**：正式模组当前**不创建任何常加载区**（`tickingArea` 只出现在 `src/testing/game/arena.js`）。因此姿态与重力在假人离开加载区后都会失效，这是既有设计边界，不是本次变更要解决的问题。

> **现状标注（2026-12-09）**：上句「不创建任何常加载区」是 2026-12-06 的状态，**已不成立**——
> `add-fakeplayer-chunk-loading` 之后正式模组按档位建常加载区，`inherit57` 档会建 9×9 辅助区。
> 通道已收敛到 `world.tickingAreaManager`（见本文「结论指向的变更」一节），MUST NOT 用
> `tickingarea` 命令。姿态探针本身的结论（未加载区块里俯仰被归零）不受影响。

### P66：`setRotation` 与 `teleport({rotation})` 的俯仰对模拟玩家无效

| 调用 | 参数 | `getRotation().x` 结果 | `getRotation().y` 结果 |
| --- | --- | --- | --- |
| `teleport(loc, { rotation: { x: 30, y: 45 } })` | x=30, y=45 | **0**（未生效） | 45（生效） |
| `setRotation({ x: 20, y: 60 })` | x=20, y=60 | **0**（未生效） | 60（生效） |
| `setRotation({ x: -50, y: 30 })` | x=-50, y=30 | 立刻读到 -50，**1 刻后 -40，5 刻后 0** | 30 |

**结论**：模拟玩家的俯仰角无法通过这两个通用接口设定。`setRotation` 的 x 值只在调用瞬间可读，随后被引擎逐步拉回 0。yaw（y 轴）则完全正常。

**影响**：姿态模型的「头部朝向」不能靠 `setRotation`/`teleport({rotation})` 写入，必须走 `lookAt*` 系列。

### P67：`lookAtLocation` 的 duration 参数决定俯仰能否保持

`lookAtLocation(location, duration?: LookDuration)` 的 `duration` 是 `LookDuration` 枚举，**不是刻数**。类型声明里 `@param duration Defaults to: 2` 容易被误读成「2 刻」，实际是枚举默认行为。

同一目标点（正下方 30 格），四种调用的俯仰轨迹（每 10 刻采样一次，单位度）：

| duration | 轨迹（`getRotation().x`） | 结论 |
| --- | --- | --- |
| 不传（默认） | 79.3, 79.3, 79.3, 79.3, 79.3, 79.3 | **稳定保持** |
| `LookDuration.Instant` | 79.3, 79.3, **0, 0, 0, 0** | 约 20 刻后回落 |
| `LookDuration.Continuous` | 79.3, 79.3, 79.3, 79.3, 79.3, 79.3, 79.3, 79.3 | **稳定保持** |
| `LookDuration.UntilMove` | 79.3, 79.3, 79.3, 79.3, 79.3, 79.3 | **稳定保持** |

**结论**：只有 `Instant` 会回落。默认、`Continuous`、`UntilMove` 都能稳定保持俯仰，**不需要周期性重申姿态**。

**踩坑记录**：早期探针传了字符串 `"Instant"` 而非 `LookDuration.Instant` 枚举，导致结果与预期不符并一度误判为「俯仰必然回落、需要心跳维护」。类型声明写的是枚举类型，传字符串不报错但行为不可依赖。

### P68：`stopInteracting` 不解除注视姿态

| 步骤 | `getRotation().x` |
| --- | --- |
| `lookAtLocation(下方, Continuous)` 后等 20 刻 | 79.3 |
| 调 `stopInteracting()` 后等 30 刻 | **79.3**（未变） |

**结论**：`stopInteracting` 作用于「使用物品/持续交互」，不影响由 `lookAt*` 设定的注视姿态。想清除俯仰只能再 `lookAt` 一个水平方向的目标。

### P69：`lookAtEntity` 持续追踪目标

用 `LookDuration.Continuous` 看向一个比自己低 4 格的实体，俯仰随目标移动持续调整：`82.6, 85.4, 86.9, 87.7, 88.2, 88.5`。

**结论**：`lookAtEntity(Continuous)` 是真正的持续跟踪，适合「让假人一直看着某物」的场景。

### P70：小数坐标在 `teleport` 后精确保留

| 目标 | 实际读回 |
| --- | --- |
| `x=2.75, y=65.5, z=1.25` | `x=2.7500, y=65.0000, z=1.2500` |

x/z 精确到小数点后 4 位无误差。**y 被修正为 65.0000 是重力落地的结果**，不是取整——目标 65.5 在平台上方半格，落地后停在平台顶面 65。

**踩坑记录**：早期测到 y 变成 `64.7315` 并误判为「y 坐标被引擎取整」。真实原因是探针把平台方块误铺在 `y=64`（原版平台在 `y=63`），假人从错误高度坠落。

### P71：`setSpawnPoint` 对模拟玩家完全生效

| 项目 | 结果 |
| --- | --- |
| `setSpawnPoint({ x: 20.5, y: 66, z: 20.5, dimension })` | 不抛错 |
| `getSpawnPoint()` 读回 | `20,66,20,minecraft:overworld`（坐标被取整，维度正确） |
| `kill()` 后 `respawn()` | 返回 `true` |
| 重生落点 | `24.50, 65.00, 24.50`，与设定点 `24.5, 65, 24.5` **完全一致** |

**结论**：`setSpawnPoint` 可用于模拟玩家，重生精确落在设定点，小数坐标保留。`getSpawnPoint()` 的读回值会取整，但不影响实际重生落点。

**重建后设定丢失（实测确认）**：

| 阶段 | `getSpawnPoint()` 读回 |
| --- | --- |
| 设定为 `18.5, 65, 18.5` 后 | `18,65,18`（坐标取整，值正确） |
| `remove()` 后等 25 刻、以同名重建 | **`14,65,14`**（回到生成点，设定丢失） |

**结论**：`setSpawnPoint` 的设定绑定在实体连接上，重建后是全新连接，设定**不会保留**。因此重生点必须持久化在记录里，重生后由脚本自行校正；`setSpawnPoint` 只能作为让原版死亡界面也正确的补充手段。

### P72：`DimensionTypes.getAll()` 包含自定义维度

| 项目 | 结果 |
| --- | --- |
| 返回数量 | 4 |
| 返回内容 | `minecraft:overworld`, `minecraft:nether`, `minecraft:the_end`, **`fp:test`** |
| 是否含自定义维度 | **是** |

**结论**：可以用 `DimensionTypes.getAll()` 动态枚举全部维度（含自定义维度）作为下拉选项，**不需要硬编码原版三维度列表**。这与 `custom-dimension.md` 记录的「白名单 bug」教训一致：任何硬编码列表都只能作兜底，不能作合法性门禁。

### P73：`SimulatedPlayer.interactWithEntity` 无法真正触发交互

| 目标类型 | `interactWithEntity` 返回 | 事件回调参数 |
| --- | --- | --- |
| 模拟玩家（带本模组标签） | **false** | `undefined` |
| 原版生物（牛、猪） | **false** | `undefined` |
| 先 `lookAtEntity` 再交互 | **false** | `undefined` |

`world.beforeEvents.playerInteractWithEntity` 与 `world.afterEvents.playerInteractWithEntity` **两个版本都收到 `undefined` 作为回调参数**，且订阅本身是成功的（回调被调用了）。

**结论**：
1. `interactWithEntity` 对模拟玩家不可用，无法用脚本模拟「玩家右键实体」。因此**交互链路的验证只能靠真人玩家手动操作**。
2. 两个版本的事件回调都收到 `undefined`，但这**可能是「交互未真正发生」的伴随现象**，不能据此断定事件本身有问题。

### P73b：真人交互事件完整可用（已实测）

由探针召唤假人并把真人玩家传送到它旁边，真人手动右键后，`world.beforeEvents.playerInteractWithEntity` 的回调收到**完整事件对象**：

```
src=凯;target=fp_probe_live;isSim=yes;tags=yes(fp:fakeplayer,fp:fakeplayer_live);item=empty-hand;cancel=yes
```

| 验证项 | 结果 |
| --- | --- |
| 交互前事件对模拟玩家目标触发 | **是** |
| 只读模式下 `event.target.getTags()` | **可读**，返回完整标签列表 |
| 只读模式下读 `name` / `typeId` | **可读** |
| 区分模拟玩家（`typeof target.respawn === "function"`） | **可区分**，返回 `yes` |
| 空手时 `event.itemStack` | `undefined`（与类型声明一致） |
| `event.cancel = true` | **可写**，无异常 |

**结论**：实例菜单的交互入口方案成立——可以在 before 事件里用标签判定身份、`cancel` 消费交互、再 `system.run` 延后开菜单。

**踩坑记录**：验证时发现假人名字变成了 `fp_probe_live(2)`，因为上一轮的旧实体未被清理、名字仍被占用，引擎静默改写了重名。这再次印证冷却机制的必要性（`cooldown.js` 的设计理由）。

**用例级约束**：该验证的订阅与日志定时器**必须限定在用例期间**，用例结束立即释放（`interact-live-cleanup` 会同时移除实体、退订事件、清除定时器），不得留下常驻订阅影响后续开发。

### P74：`DimensionTypes.getAll()` 可在模块作用域（early-execution）调用

在探针脚本模块顶层直接调用 `DimensionTypes.getAll()`：

| 项目 | 结果 |
| --- | --- |
| 是否成功 | **成功**，无异常 |
| 返回数量 | 4 |
| 返回内容 | `minecraft:overworld`, `minecraft:nether`, `minecraft:the_end`, **`fp:test`** |

**结论**：维度列表可以在脚本加载阶段一次性取好并缓存，不需要等 `worldLoad`。

## 被推翻或修正的原假设

这一节记录**实测推翻的既有认知**，是最需要留意的部分——它们说明「读文档/看类型声明」不足以得出结论。

| 原假设 | 实测结论 | 影响 |
| --- | --- | --- |
| `/reload` 不触发 `worldLoad` | **会触发** | 项目里 `run.js` 的注释与 `script-loading.md` 的表述都已更正；双入口设计保留但理由变了 |
| 重载后旧定时器可能残留，需主动清理 | **不残留**，且句柄会复用 | 无需 `clearRun` 旧句柄；盲目清除可能误伤新实例 |
| 旧事件订阅可能残留导致重复处理 | **不残留** | 无需针对性防御 |
| `isValid` 可用来判断存活 | **不可**，死亡后仍为 `true` | 存活必须读生命值 |
| 名称上限 32 字符，应截断 | **无 32 上限**，33 字符仍成功 | 截断会破坏玩家设定的名称 |
| 重生后可能丢失标签，需补写 | **完整保留** | 「重生后补写标签」降为可选自检 |
| Creative 模式限制重生 | **Creative 免疫 kill**，因此从未死亡 | 重生条件是「已死亡」，与模式无关 |
| 未加载区块处无法创建假人 | **可以**，远至 30000 格仍成功 | 不需要预先建 ticking area |
| 假人像玩家一样维持所在区块加载 | **不维持**：生成/传送/死亡都不加载；唯一触发者是 `setSpawnPoint`，且设置加载中心**坐标点**、不随实体移动扩张 | 结论见 [simulated-player-chunk-loading.md](./simulated-player-chunk-loading.md) |
| 跨维度迁移能否释放旧维度加载（曾标注「未测」） | **规格已按成立事实写入**，同维度链路有三组实测支撑；跨维度本身仍无直接读数 | 见本文「结论指向的变更」与 `simulated-player-chunk-loading.md` 的「换维度释放旧维度加载」一节；真机用例在本轮执行 |
| `kill()` 可用于删除假人 | **不可以**，连接仍在、名字仍占 | 删除必须用 `remove()` |
| 假人可能自然死亡（饥饿/摔落） | **不会**，坠落 8 秒血量恒 20 | 无需防御自然死亡路径 |
| `shutdown` 可用于判断重载 | **不能**，退出世界也触发 | 需看其后是否紧跟启动 |
| `setRotation`/`teleport({rotation})` 可设定完整朝向 | **俯仰无效**，只有 yaw 生效；x 值 5 刻内被拉回 0 | 头部朝向必须走 `lookAt*` |
| `lookAt` 设的姿态会自行回落，需周期性重申 | **只有 `Instant` 回落**；默认/`Continuous`/`UntilMove` 都稳定保持 | 不需要心跳维护姿态 |
| 小数 y 坐标被引擎取整 | **不是取整**，是重力落地 | 需区分「请求落点」与「站立后实际位置」 |
| 维度列表需硬编码原版三个 | **`DimensionTypes.getAll()` 含自定义维度** | 下拉动态枚举，硬编码列表只作兜底 |
| `interactWithEntity` 可用于模拟玩家交互 | **恒返回 false**，事件参数为 undefined | 交互验证只能靠真人手动操作 |
| 只读模式不能读实体标签 | **可以**，`getTags()` 在 before 事件里完整可用 | 交互入口可用标签判定身份 |
| 潜行是否可写、会被复位吗 | **可写且不复位**，1/20/100 刻后仍保持 | 组 sneak 的 SK1–SK2；设计决策见 `fakeplayer-pose-and-gesture.md` |
| 手持物品与实体交互触发几个事件 | **三个**：实体交互 1 + 物品使用 2（含 +4 刻重复） | 组 sneak 的 SK10；优先级规则见 `fakeplayer-pose-and-gesture.md` |

**共同教训**：这些行为在类型声明与官方文档里**都没有明确记载**。读文档只能确认「有这个接口」，无法确认「它在模拟玩家上是什么行为」。唯一可靠的方式是在真机上用探针实测。

## 复现方式

```bash
# 1. 部署探针包
cd /root/workspace/FakePlayer && pnpm run sync:probe

# 2. 在世界设置里启用「API 探针」（与「假人框架」互斥）

# 3. 进世界，探针自动在模块顶层启动
# 4. 执行 /reload，观察日志
grep '^FP_PROBE|' "$LOGS_DIR"/RealtimeGameLog-* | tail -40

# 5. 触发其余组（需要生成实体，会污染世界，慎用）
# /scriptevent fp:probe identity
# /scriptevent fp:probe tag
# /scriptevent fp:probe lifecycle
```

## 探针组状态

| 组 | 状态 | 覆盖内容 |
| --- | --- | --- |
| `reload` | 已测 | 重载后定时器、订阅、事件触发 |
| `identity` | 已测 | 模拟玩家识别、三口径一致性 |
| `tag` | 已测 | 双标签、重复写入、检索、长度上限 |
| `lifecycle` | 已测 | 生成、死亡、重生、名称、标签保留 |
| `cooldown` | 已测 | 移除与杀死后的重建间隔 |
| `events` | 已测 | 各生命周期事件是否触发 |
| `rule` | 已测 | 立即重生规则是否作用于假人 |
| `tag-persist` | 已测 | 标签跨重载保留 |
| `edge` | 已测 | 未加载区块、生成速率、名额、游戏模式、自然死亡 |
| `chunkload` | 已测 | 区块常加载机制：五种触发源、形状、持续性、Y 轴敏感性（`fp:test` y=200，间距 ≥512） |
| `chunkprobe` | 已测 | 判定实验：时间 vs 重生、三因素分离、同/异区块对照（约 60 秒） |
| `chunk2bot` | 已测 | 生效时点、逐环分布（r0~r6）、多点稳定性、移除后卸载 |
| `chunkfollow` | 已测 | 设置加载中心的坐标点验证：传送不加载、改加载中心迁移、旧区释放 |
| `chunkcircle` | 已测 | circle 半径 0~4 范围、管理器盲区、卸载继承、区内移动扩张、逐步远离上限、ticking 判定（熔炉法 / 红石法）、三模式×两高度矩阵、**`tick_world` 实体半径 2~6 与多实体覆盖下降** |
| `cleanup` | 已测 | 探针残留清理 |
| `pose` | 已测 | 传送、旋转、注视、俯仰保持、小数坐标 |
| `spawnpoint` | 已测 | `setSpawnPoint` 生效性与重生落点 |
| `dimtype` | 已测 | `DimensionTypes.getAll()` 与自定义维度 |
| `interact` | 部分 | `interactWithEntity` 不可用；事件机制待真人验证 |
| `interact-live` | 已测 | 真人交互事件完整可用（用例级，用后释放） |

## 实现对照表

把结论按「实现时必须怎么做」重新组织，供写代码时直接查阅。

### 身份与绑定

| 实现动作 | 依据 |
| --- | --- |
| 逻辑身份用 `fp_` 前缀 + 短哈希，与实体标识解耦 | 实体标识会在重新生成后变化 |
| 双标签绑定：标识标签 + 身份标签 | T1：两标签可共存 |
| `addTag` 返回失败时视为「已存在」继续 | T2：重复写入返回 false |
| 按标签检索优先于按名称检索 | T3 可用；L2 名称会被改写 |
| 标签长度校验上限 255 | T4：256 抛 `ArgumentOutOfBoundsError` |

### 模拟玩家识别

| 实现动作 | 依据 |
| --- | --- |
| 主判据：平台为桌面 且 内存层级最低档 | I3：假人 Desktop/0，真人 Mobile/4 |
| 兜底一：`typeof p.respawn === "function"` | I1：假人 function，真人 undefined |
| 兜底二：`p instanceof SimulatedPlayer` | I2：成立 |
| 设备信息读取包 try/catch | 类型声明标注 `@throws` |

### 创建与命名

| 实现动作 | 依据 |
| --- | --- |
| 创建前检查名称唯一，不依赖引擎报错 | L2：引擎静默改写为 `原名(2)` |
| 不按 32 字符截断名称 | L3：33 字符仍成功 |
| 允许中文、空格、符号 | L3：均成功 |
| 创建后立即写标签再返回 | L1：第 0 刻 `isValid` 即为 true |
| 不需要预先建 ticking area | EG1：远至 30000 格仍成功 |
| 相邻创建间隔 20 刻 | EG2：连续 8 个无异常 |

### 删除与冷却

| 实现动作 | 依据 |
| --- | --- |
| **删除必须用 `remove()`，禁止用 `kill()`** | C0：kill 后连接仍在、名字仍占、可被重生 |
| 移除后冷却 ≥5 刻再重建同名（实现取 20） | C1：0 刻得 `(2)`，5 刻干净 |
| 冷却按身份独立记账 | 设计约束 |
| 不要对已杀死的假人等冷却，走重生路径 | C2：kill 后等多久都得 `(2)` |

### 死亡与重生

| 实现动作 | 依据 |
| --- | --- |
| 重生前确认玩家已死亡（血量 ≤0） | EG5b：存活时 `respawn()` 必返回 false |
| 检查 `respawn()` 返回值 | EG5b：失败返回 false 而非抛错 |
| 不靠「切回生存模式」解决重生失败 | EG5b：条件是死亡态，与模式无关 |
| 重生后不恢复游戏模式 | EG5c：模式跨死亡重生不变 |
| 重生后不补写标签 | L6：标签完整保留 |
| 重生后不重新绑定名称 | L5：复用原连接与原名 |
| 不为旁观模式写特殊分支 | EG5b：行为与生存模式一致 |
| 创造模式假人视为不可杀死 | EG5b：免疫 kill，永不死亡 |
| 不防御自然死亡 | EG6：y=120 坠落 8 秒血量恒 20 |

### 状态维护

| 实现动作 | 依据 |
| --- | --- |
| 用事件驱动常规状态变化 | E1：四类事件各触发一次 |
| 在线判据用 `getAllPlayers()` | I4：三口径一致 |
| 存活判据用生命值，不用 `isValid` | L4：死亡后 `isValid` 恒为 true |
| 心跳只防「静默消失」，周期可放宽 | E1–E3 已排除其他盲区 |
| 事件订阅带 `entityTypes` 过滤 | 类型声明支持，降低开销 |

### 重载与恢复

| 实现动作 | 依据 |
| --- | --- |
| 双入口（`worldLoad` + 模块顶层）都调幂等初始化 | R3：`/reload` 会触发 `worldLoad` |
| 恢复方式由「能否按标签检索到实体」决定 | TP1/TP3：重载后实体在，重进后不在 |
| 不手动 `clearRun` 旧定时器 | R1：重载自动停止；句柄会复用 |
| 定时器回调每次重新解析实体 | R1：模块引用重载后失效 |
| 不需要清理旧事件订阅 | R5：重载后旧订阅不触发 |

### 限速参数

| 参数 | 实测值 | 实现取值 |
| --- | --- | --- |
| 连续新建间隔 | 20 刻连续 8 个无异常 | 20 刻 |
| 移除后重建同名 | ≥5 刻 | 20 刻（保守） |
| 单批上限 | 8 已验证安全 | 8 |
| 在线名额上限 | ≥32 未触顶 | 不硬编码小于 32 |

## 与实现文档的关系

| 文档 | 职责 |
| --- | --- |
| 本文 | **API 是什么行为**——实测数据与依据 |
| [reload-and-timer-safety.md](./reload-and-timer-safety.md) | **重载下怎么安全用定时器**——陷阱与模板 |
| `openspec/changes/add-fakeplayer-manager/design.md` | **为什么这样设计**——决策与取舍 |
| `openspec/changes/add-fakeplayer-manager/specs/` | **必须满足什么**——可验证的行为要求 |

## 组 deadremove（死亡待重生状态下的移除）

回答「模拟玩家死亡后未重生、仍占连接时能否移除」。这决定下线与删除在待重生状态下是否可用。

实测（`/scriptevent fp:probe deadremove`，2026-12-05）：

```
deadremove|alive-remove-baseline|removeError=-|stillListed=false
deadremove|dead-remove|killError=-|isValidBefore=true|listedBefore=true|removeError=-|isValidAfter=false|listedAfter=false
deadremove|dead-disconnect|disconnectError=-|isValidAfter=false|listedAfter=false
deadremove|name-released-after-remove|baselineName=fp_probe_dr_reuse|secondName=fp_probe_dr_reuse|rewritten=false
```

### DR1：待重生状态下 `remove()` 有效

死亡后未重生的模拟玩家**仍可被 `remove()`**：

| 阶段 | `isValid` | 在 `getAllPlayers()` |
| --- | --- | --- |
| 死亡后、移除前 | `true` | `true` |
| `remove()` 之后 | `false` | `false` |

**结论**：待重生状态不构成移除障碍。连接与在线名额都会被释放。

### DR2：`disconnect()` 与 `remove()` 效果相同

两者都是 `isValid=false`、离开在线列表。既然效果一致，**选 `remove()`**——`disconnect()` 有全局副作用（会连带影响真实玩家会话，见 `gametest-and-simulated-player.md`）。

### DR3：`remove()` 后同名可立即重建，不被改写

移除后用同名再次生成，得到仍是原名（`rewritten=false`），未出现 `原名(2)`。

**结论**：名字在 `remove()` 后立即释放。**但 `kill()` 不释放名字**（见 P66），这是「杀死」与「删除」的关键区别。

### DR4：读取实体名字必须在失效前

`kill()` 或 `remove()` 之后读 `name` 会抛 `Failed to get property 'name'`。探针首版在 kill 之后才取基准名，直接报错。

**结论**：任何需要名字的后续处理，都必须在移除动作**之前**取好。

### DR5：`remove()` 与 `disconnect()` 的副作用完全相同

`gametest-and-simulated-player.md` 曾记录「`disconnect()` 有全局副作用，会连带影响真实玩家会话」，但该说法没有比对证据。2026-12-05 用 `deadremove` 组的 `side-effect-comparison` 逐项实测：

```
deadremove|via-remove|isValid=false|listed=false|entityDie=0|entityRemove=1|playerLeave=1|playerSpawn=1
deadremove|via-disconnect|isValid=false|listed=false|entityDie=0|entityRemove=1|playerLeave=1|playerSpawn=1
deadremove|side-effect-diff|same=true|diffs=-
```

| 观测项 | `remove()` | `disconnect()` |
| --- | --- | --- |
| `isValid` | `false` | `false` |
| 在 `getAllPlayers()` | 否 | 否 |
| `entityRemove` | 1 | 1 |
| `playerLeave` | 1 | 1 |
| `playerSpawn` | 1 | 1 |

**结论**：两者副作用逐项相同，**都可以用作下线**。原「disconnect 有全局副作用」的说法已被推翻。

本项目选 `remove()` 的唯一理由是官方 remarks 推荐它，而非副作用差异。

### DR6：remove 是移除实体，不是删除记录

三个概念必须分清：

| 操作 | 实体 | 记录 | 索引项 | 名称占用 |
| --- | --- | --- | --- | --- |
| `entity.remove()` | 移除 | 保留 | 保留 | 保留 |
| 下线（`bringOffline`） | `entity.remove()` | 保留 | 保留 | 保留 |
| 删除（`manager.remove`） | `entity.remove()` | **删除** | **删除** | 释放并冷却 |

**下线与删除都调用实体的 `remove()`**，区别只在记录侧：下线不碰记录，删除会 `registry.remove` + `deleteRecord`。

把 `remove()` 当成删除是危险的误解——它只是让实体离开世界，持久化数据完全不动。

### DR7：`getAllPlayers()` 是存活列表，不是在线列表

**在线与存活是两个概念**：

| 概念 | 含义 | 死亡假人 |
| --- | --- | --- |
| 在线 | 有连接、占在线名额、名称被占用 | 是（仍在） |
| 存活 | 生命值 > 0 | 否（已死） |

`world.getAllPlayers()` 的 API 文档写作「Returns an array of all **active** players」，返回的是**存活**玩家，反映生命值而非连接状态。

**踩坑记录**：`adapter/query.js` 的 `stateOf` 曾用 `isOnlineByName()`（内部走 `getAllPlayers()`）判定在线，导致：

```
死亡 → 生命值归零 → 不在存活列表 → online=false → 状态=offline
     → intentOf 走不到 ONLINE_DEAD 分支 → 自动重生永远不触发
```

**结论**：用存活状态判断在线是**类别错误**。在线判定 MUST 以记录的在线标记为准——它由创建、上线、下线、销毁显式维护，与生命值无关。

**推论**：枚举本模组全部实体时 MUST 用 `getPlayers()`（走实体查询，包含死亡实体），MUST NOT 只用 `getAllPlayers()`。`cleanup` 探针曾因此漏扫死亡实体（`removed=0`，残留 `fp_probe_dr_reuse(2)`）。

### DR8：区块卸载不影响实体查询

**问题**：`ONLINE_MISSING_ENTITY`（记录说在线、查不到实体）该不该按「区块是否加载」区分归因？

原实现有 `CHUNK_UNLOADED` 归因类别，假设「区块卸载导致实体查不到，等加载就好」。实测推翻了该假设。

**探针**（`/scriptevent fp:probe chunkquery`，2026-12-05）：把假人生成在 `2000, 70, 2000`（远离玩家、无 ticking area），确认区块已卸载后查询：

```
chunkquery|immediate-after-spawn|chunkLoaded=false|byNameImmediate=true|byTagImmediate=1
chunkquery|after-wait|chunkLoaded=false|byName=true|byTag=1|isValid=true
```

| 观测项 | 区块加载时 | 区块卸载后 |
| --- | --- | --- |
| `getBlock` 可读 | 是 | **否**（`chunkLoaded=false`） |
| 按名称查到 | 是 | **是** |
| 按标签查到 | 是 | **是**（`byTag=1`） |
| `isValid` | `true` | **`true`** |

**结论**：`world.getPlayers({ tags })` 走全局实体表，**与区块加载无关**。区块卸载后实体仍完全可查、句柄仍有效。

**影响**：

- `CHUNK_UNLOADED` 归因类别**不成立**，已删除
- 「在线但实体缺失」不存在「等区块加载就好」的情况——查不到就是真的没了
- 这类状态全部归入 `UNKNOWN`，判为外部删除，转离线释放名额

**探针踩坑**：首版忘了给模拟玩家打身份标签，`byTag=0` 被误读成「区块卸载导致标签查询失效」。实际上那个标签从未存在过。探针必须自己 `addTag`——`spawnSimulatedPlayer` 不会带本模组的标签。

### DR9：`entityRemove` 在同一 tick 内派发，但不在调用栈里

**问题**：移除实体与改在线标记这两步之间，是否存在竞态窗口？`entityRemove` 事件是同步派发还是延后？

**探针**（`/scriptevent fp:probe removetiming`，2026-12-05）：订阅 `entityRemove`，记录 `remove()` 前后的 tick 与毫秒：

```
removetiming|when-does-event-fire|removedAtTick=603153|firedImmediately=false
  |firedAtTickAfter1=603153|firedAtTickAfter6=603153|sameTick=true|deltaTicks=0|msDelta=1
```

| 观测点 | 结果 |
| --- | --- |
| `remove()` 返回时事件是否已派发 | **否**（`firedImmediately=false`） |
| 事件所在 tick | 与移除**同一 tick**（`deltaTicks=0`） |
| 毫秒差 | 1ms |

**多轮采样**（5 轮，每轮错开不同刻数触发）：

```
sample-0|removedAtTick=604998|firedImmediately=false|firedAtTick=604998|deltaTicks=0
sample-1|removedAtTick=605022|firedImmediately=false|firedAtTick=605022|deltaTicks=0
sample-2|removedAtTick=605047|firedImmediately=false|firedAtTick=605047|deltaTicks=0
sample-3|removedAtTick=605073|firedImmediately=false|firedAtTick=605073|deltaTicks=0
sample-4|removedAtTick=605100|firedImmediately=false|firedAtTick=605100|deltaTicks=0
```

| 观测项 | 结果 | 可靠性 |
| --- | --- | --- |
| `remove()` 返回时事件已派发 | **6/6 均为否** | **可靠**（直接观测，多轮一致） |
| 事件与移除同 tick | 6/6 `deltaTicks=0` | 一致，但**仍不能排除 tick 边界情况**——若 `remove()` 恰在 tick 末尾调用，事件可能落到下一 tick |

**因此设计 MUST NOT 依赖「必定同 tick」**，只依赖可确定的事实：**事件不在 `remove()` 的调用栈里派发，同步代码块内的修改一定早于它**。

这个依据对时序细节不敏感——无论事件落在同 tick 还是下一 tick，结论都成立。

**这决定了安全的操作顺序**：

```js
// 同一 tick 内：
entity.remove();         // ① 返回，事件未派发
record.online = false;   // ② 同步执行，事件仍未派发
persist(record);         // ③ 同步执行
// ④ 同步代码块结束
// ⑤ 引擎派发 entityRemove ← 此时标记已改好
```

因此**先移除 → 再改标记 → 空等 1 tick** 是正确顺序：

- 先移除：失败就返回，标记未动，**无需回滚**
- 再改标记：一定早于事件派发，无竞态
- 空等 1 tick：让引擎完成清理与事件派发，调用方返回后读到的状态已稳定

**反例**：先改标记再移除，若移除失败则「记录说离线、实体还在世界里」，状态与事实不符，必须回滚——多一层复杂度且容易漏。

### DR10：同 tick 可并行生成不同名，同身份 5 刻才安全

**问题**：队列节流的真实约束是「全局」还是「同一身份」？

原实现用全局 20 刻串行所有实体操作，等于把「同名冲突」的约束强加给了不相干的操作。本组实测拆开这两种约束。

**探针**（`/scriptevent fp:probe queuegap`，2026-12-05）：

```
queuegap|same-tick-spawn-2|requested=2|returned=2|alive=2|errors=-
queuegap|same-tick-spawn-4|requested=4|returned=4|alive=4|errors=-
queuegap|same-tick-spawn-8|requested=8|returned=8|alive=8|errors=-
queuegap|rapid-recycle-same-name|rounds=5|observed=r0:fp_probe_recycle / r1:fp_probe_recycle / r2:fp_probe_recycle / r3:fp_probe_recycle / r4:fp_probe_recycle|rewrittenCount=0|safe=true
queuegap|zero-gap-recycle|rounds=3|observed=r0:fp_probe_zero / r1:fp_probe_zero(2) / r2:fp_probe_zero(3)|rewrittenCount=2|safe=false
```

| 场景 | 结果 |
| --- | --- |
| 同 tick 生成 2 / 4 / 8 个**不同名**假人 | 全部成功，无异常、无抛错 |
| 同一身份 **5 刻**间隔反复重建 | 名称始终干净（`rewrittenCount=0`） |
| 同一身份 **0 刻**间隔反复重建 | 必然改写（`fp_probe_zero(2)`、`fp_probe_zero(3)`） |

**结论**：

- **不同身份可并行**——同 tick 生成 8 个无任何问题
- **同一身份必须间隔**——0 刻必撞名，5 刻安全
- 因此真实约束是「同一身份」，不是「全局」

**注意**：`zero-gap-recycle` 的 `safe=false` 是**预期结果**，它是故意制造重名的对照组，用于证明 5 刻才是下限。若它也显示 `safe=true`，反而说明探针有问题。

**影响**：队列从「全局 20 刻串行」改为「按身份 5 刻隔离」。全量用例耗时从 150.8 秒降到 106.3 秒。

**探针踩坑**：首版忘了给模拟玩家打身份标签，`byTag=0` 被误读成「区块卸载导致标签查询失效」——实际那个标签从未存在。探针必须自己 `addTag`。

## 组 chunkload / chunkprobe（模拟玩家的区块常加载机制）

**查证时间**：2026-12-06 15:00–17:05。**证据级别**：真机实测（`fp:test` 维度 y=200，坐标间距 ≥512 格）。

> **结论见 [simulated-player-chunk-loading.md](./simulated-player-chunk-loading.md)**。
> 本节只保留探针原始输出，供复核；结论、判据与设计含义不在本文维护。

### 两组的分工

| 组 | 用途 | 耗时 |
| --- | --- | --- |
| `chunkload` | 全量：阳性对照、Y 轴扫描、五种触发源、形状、持续性、卸载 | 约 100 秒 |
| `chunkprobe` | 判定实验：时间 vs 重生、三因素分离、同/异区块对照 | 约 60 秒 |

`chunkprobe` 单独成组的原因：`chunkload` 整组过长，实测两次在跑到判定探针前被会话中断。

### Y 轴敏感性（决定所有查询的合法高度）

同一区块（ticking area 覆盖 y=62..78）、同一 XZ，逐层查询：

```
loadedSweep=y-64=T,y-63=T,y0=T,y62=T,y63=T,y70=T,y78=T,y79=T,y100=T,y200=T,y319=T,y320=T,
            y321=F,y500=F,y1000=F,y5000=F
emptySweep=全部 F
```

**y=321 起恒为 false**，与 `fp:test` 声明的 `-64..320` 完全吻合。这是所有查询必须用边界内 Y 的依据。

### 触发源逐项输出（坐标间距 ≥512 格）

```
chunkprobe|factor-separation|results=
  F1:spawnOnly  spawnBefore=false|spawnAfterSpawn=false|targetBefore=false|targetAfterSpawn=false
      |set=n|respawn=n|t0:spawn=false/target=false,t5=false,t25=false,t85=false,t245=false
  F2:setOnly    spawnBefore=false|afterSpawn=false|targetBefore=false|targetAfterSpawn=false
      |set=y|respawn=n|t0=false/target=false,t5=false,t25=false,t85=false,t245=false
  F3:setRespawn spawnBefore=false|afterSpawn=false|targetBefore=false|targetAfterSpawn=false
      |set=y|respawn=y|t0:target=false,t5:target=true/y=199.23,t25:target=true/y=179.72,
      t85:target=true/y=27.61,t245:target=true/y=-104.00/hp=0
```

```
chunkprobe|respawn-without-spawnpoint|point=36152,36152
  |baseline=false|afterSpawn=false|afterKill=false|respawned=true
  |timeline=t0=false,t1=false/y=200.00,t5=false,t25=false,t85=false,t245=false
```

```
chunkprobe|same-vs-diff-chunk|results=
  S1(offset=0) : spawnBase=false|respawnBase=false|afterSet:spawn=false/respawn=false
                 |afterKill=true|respawned=true|t0:spawn=true/respawn=true,
                 t5=y=199.23,t30=y=171.49,t115=y=-74.00
  S2(offset=32): spawnBase=false|respawnBase=false|afterSet:spawn=false/respawn=false
                 |afterKill=false|respawned=true|t0:spawn=false/respawn=false,
                 t5:respawn=true/y=199.23,t30:respawn=true/y=171.49,t115:respawn=true/y=-74.00
```

### 决定性对照：`setSpawnPoint` 指向自身 vs 别处

```
chunkprobe|spawnpoint-same-chunk|point=40008,40008
  |baseline=false|afterSpawn=false|afterSet=false|setError=-
  |timeline=t0=false,t5=true/y=199.23,t15=true/y=192.44,t35=true/y=162.16,
    t75=true/y=58.93,t155=true/y=-104.00/hp=6,t315=true/y=-104.00/hp=0,t635=true/y=-104.00/hp=0

chunkprobe|spawnpoint-other-chunk|point=41032,41032|otherPoint=41544,41544
  |baseline=false|otherBaseline=false|afterSpawn=false|setError=-
  |timeline=t0:self=false/other=false,t20=self=false/other=false/y=200.00,
    t80=false/false/y=200.00,t240=false/false/y=200.00,t560=false/false/y=200.00
```

**两者唯一差别是 `setSpawnPoint` 参数指向哪里**：指向自身区块 → 5 刻内加载；指向别处 → 560 刻仍不加载。

### 决定性实验：双假人（零 respawn 调用）

```
chunk2bot|two-bots-spawnpoint-chunk|pointX=42008,42008|pointY=42520,42520|distance=724
  |baselineX=false|baselineY=false|afterSetX=false|afterSetY=false|setError=-
  |timeline=t0:Y=false/X=false/bot2=y=200.00/hp=20/bot1=y=200.00/hp=20,
    t2:Y=true/X=false/bot2=y=199.92/bot1=y=200.00,
    t7:Y=true/X=false/bot2=y=198.41/bot1=y=200.00,
    t17:Y=true/X=false/bot2=y=190.33/bot1=y=200.00,
    t37:Y=true/X=false/bot2=y=158.14/bot1=y=200.00,
    t77:Y=true/X=false/bot2=y=52.79/bot1=y=200.00,
    t157:Y=true/X=false/bot2=y=-104.00/hp=6/bot1=y=200.00/hp=20,
    t317:Y=true/X=false/bot2=y=-104.00/hp=0/bot1=y=200.00/hp=20
  |bot2Fell=304.00
chunk2bot|cleanup|removed=2|remaining=0|names=-
chunk2bot|dispatch|done|group=chunk2bot|ms=17053
```

**这组数据的原始观测**：设重生点后区块 Y 仍 `false`，假人 2 一出现（t2）立刻 `true` 并开始下落；假人 1 所在区块 X 全程 `false` 且悬空不动。

**当时的结论「实体出现即加载」已被推翻**：后续 `chunk2bot/ring-sweep` 显示**单独** spawn 到陌生区块时，`spawnOnly` 与 `afterSet` 阶段均为 `0/1`（不加载），直到生效才变 `1/1`。真正触发者是假人 1 的 `setSpawnPoint`，假人 2 只是恰好落在同一区块。

### 组 chunk2bot：生效时点与逐环分布

```
chunk2bot|ring-sweep|point=44008,44008|chunk=2750,2750|baseline=false|setError=-
  |snapshots=spawnOnly:r0:0/1,r1:0/8,r2:0/16,r3:0/24,r4:0/32,r5:0/40,r6:0/48/y=200.00/hp=20
    ;; afterSet:r0:0/1,r1:0/8,.../y=200.00
    ;; t2:r0:1/1,r1:8/8,r2:6/16,r3:0/24,r4:0/32,r5:0/40,r6:0/48/y=199.92
    ;; t317:r0:1/1,r1:8/8,r2:6/16,r3:0/24,.../y=-104.00/hp=0
  |grid=dz-3:0000000 ;; dz-2:0011100 ;; dz-1:0011100 ;; dz+0:0011100
        ;; dz+1:0011100 ;; dz+2:0011100 ;; dz+3:0000000
chunk2bot|ring-sweep-after-remove|whileAlive=r0:1/1,r1:8/8,r2:6/16,r3:0/24,r4:0/32
  |after20=r0:0/1,r1:0/8,r2:0/16,r3:0/24,r4:0/32
  |after120=同上
```

**两个要点**：`spawnOnly` 与 `afterSet` 阶段全是 `0`，直到下一 tick（`t2`）才出现加载——**加载中心不是同步生效**；移除后 20 刻内整片卸载。

### 组 chunk2bot：多点稳定性（6 个坐标）

```
A1@46008,46008(off 8,8):base=false/count=19/0001000/0001000/0111110/0111110/0111110/0001000/0001000
A2@48008,48008(off 8,8):base=false/count=15/0000000/0011100/0011100/0011100/0011100/0011100/0000000
A3@50008,50008(off 8,8):base=false/count=19/0001000/0001000/0111110/0111110/0111110/0001000/0001000
B1@52000,52000(off 0,0):base=false/count=15/0000000/0011100/0011100/0011100/0011100/0011100/0000000
B2@53008,53008(off 8,8):base=false/count=19/...（同上十字）
B3@54015,54015(off 15,15):base=false/count=19/...（同上十字）
```

**结论：形状不稳定。** 同为区块中心偏移（8,8）的 A1/A2/A3 分别是 19/15/19 格。**坐标与偏移都解释不了这个差异。**

**探针缺陷**：B 组原意是「不同落点偏移」，但 B2 的 `off` 标注有误（`53008 % 16 = 8`，实为中心），该组只能当额外采样点看，不能用于「是否按区块对齐」的判定。

### 组 chunkfollow：设置加载中心的坐标点，不随实体扩张

```
chunkfollow|follow-entity|origin=60008,60008|far=60008,60168
  |originBaseline=0|farBaseline=0|originLoaded=15
  |frames=t0:origin=15/far=0/y=200.00
         ;; t2:origin=0/far=0/y=200.00
         ;; t317:origin=0/far=0/y=200.00
  |finalOrigin=0:全 0|finalFar=0:全 0|botFinal=y=200.00/hp=20

chunkfollow|reanchor-to-new|origin=62008,62008|far=62008,62168
  |readBack=62008,200,62168,fp:test
  |steps=s1_afterSetOrigin:origin=19/far=0/y=188.00
        ;; s2_afterTeleport:origin=0/far=0/y=200.00
        ;; s3_afterReanchor:origin=0/far=0/y=200.00
        ;; t2:origin=0/far=27/y=200.00
        ;; t637:origin=0/far=27/y=-104.00/hp=0
  |finalOrigin=0:全 0
  |finalFar=27:0111110/0111110/0111110/0111110/0111110/0001000/0001000
```

**三件事同时成立**：传送本身不加载（`s2` 两处皆 0）；改加载中心后新区加载（`far=0→27`）；旧区不回来（`origin` 全程 0，说明是重新设置加载中心而非累积）。

**注意 `far` 这次是 27 格**，与前两轮的 15/19 格又不同——形状不稳定性在跨轮之间也存在。

### 组 chunkcircle：circle 型常加载区（命令创建，遍历半径 0~4）

> **通道说明（2026-12-09）**：本节全部读数由**命令** `tickingarea add circle` 产生，
> 这是探针当时唯一能指定形状的通道，与现在的实现无关——项目已改为
> `world.tickingAreaManager` 建区（见本文「结论指向的变更」一节）。
> **形状与格数结论（半径 0~4 = `(2r+1)²`）是引擎几何事实，不随通道变化**。

**半径上限**：试 `tickingarea add circle ... 9` 时命令报「半径不能大于 4，常加载区域过大，无法创建」。

**证据边界**：仅试过 9，5~8 未测。「上限为 4」来自报错文本而非逐档实测。

```
chunkcircle|radius-sweep|results=
  r0@chunk4375,4375:base=0|create=ok=1|err=-|loaded=1
    |rings=r0:1/1,r1:0/8,r2:0/16,r3:0/24,r4:0/32,r5:0/40,r6:0/48
    |remove=ok=1|afterRemove=0
  r1@chunk4407,4407:base=0|create=ok=1|loaded=9
    |rings=r0:1/1,r1:8/8,r2:0/16,r3:0/24,...
    |remove=ok=1|afterRemove=0
  r2@chunk4439,4439:base=0|create=ok=1|loaded=25
    |rings=r0:1/1,r1:8/8,r2:16/16,r3:0/24,...
    |grid=0000000000000/0000000000000/0000000000000/0000000000000/
          0000111110000/0000111110000/0000111110000/0000111110000/0000111110000/
          0000000000000/0000000000000/0000000000000/0000000000000
    |remove=ok=1|afterRemove=0
  r3@chunk4471,4471:base=0|create=ok=1|loaded=49
    |rings=r0:1/1,r1:8/8,r2:16/16,r3:24/24,r4:0/32,...
    |remove=ok=1|afterRemove=0
  r4@chunk4503,4503:base=0|create=ok=1|loaded=81
    |rings=r0:1/1,r1:8/8,r2:16/16,r3:24/24,r4:32/32,r5:0/40,...
    |remove=ok=1|afterRemove=0

chunkcircle|manager-visibility|center=71000,71000|createError=-
  |loaded=true|managerChunkCount=0|managerHas=false|managerAll=0|afterRemove=false
```

**规律精确**：加载数 = `(2r+1)²`，r=0~4 全部匹配（1/9/25/49/81），每环填满无缺格。**是正方形，不是圆形。**

**管理器盲区**：命令创建的区块 `isChunkLoaded=true` 但 `tickingAreaManager` 三项全 0，与类型声明「Cannot modify or query ticking areas added by other packs or commands」一致。

### 组 chunkcircle：继承归属（有/无重生点、绑定坐标还是实体）

```
chunkcircle|inherit-vs-spawnpoint|results=
  N(mode=none)@chunk4812,4812:-|withArea=81|createErr=-|remove=ok=1
    |frames=t0=81,t2=0,...,t317=0|afterRemove=0|afterBotRemove=0
  B0(mode=noSpawn)@chunk4875,4875:beforeArea=0|withArea=81|remove=ok=1
    |frames=t0=81,t2=0,...,t317=0|afterRemove=0|afterBotRemove=0
  B1(mode=withSpawn)@chunk4937,4937:beforeArea=19|withArea=81|remove=ok=1
    |frames=t0=81,t2=57,...,t317=57|afterRemove=57|afterBotRemove=0
    |rings=r0:1/1,r1:8/8,r2:16/16,r3:20/24,r4:12/32,r5:0/40,r6:0/48

chunkcircle|repeat-accumulate|center=75000,75000|anchorOnly=19
  |R0:withArea=81/afterRemove=57|R1:同|R2:同
  |afterBotRemove=0

chunkcircle|inheritance-owner|origin=81000,81000|far=81000,81320
  |removeOk=ok=1|farGround=undefined|tpError=-|reSetError=-
  |steps=s1_anchored:origin=15/far=0/y=171.49
        ;; s2_withArea:origin=81/far=0/y=43.46
        ;; s3_inherited:origin=57/far=0/y=-104.00
        ;; s4_afterTeleport:origin=57/far=0/y=200.00
        ;; t2:origin=0/far=0/y=200.00
        ;; t317:origin=0/far=0/y=200.00
        ;; s5_reanchored:origin=0/far=15/y=131.09
  |finalOrigin=0:全 0|finalFar=15:3×5 矩形|botFinal=y=-104.00/hp=6
```

**三组对照结论**：无假人（N）与有假人但**不设重生点**（B0）卸载后都归 0；有假人**且设了重生点**（B1）残留 57 格。**继承依赖重生点。**

**归属结论**：传送假人到远处后，残留 57 格在 `t2` 消失、远处始终 `far=0`；只有改重生点（`s5`）才让远区加载（`far=15`）。**继承绑定重生点坐标，不绑定实体。**

**探针缺陷**：`farGround=undefined`——远处区块未加载时 `getBlock` 返回 undefined，铺方块失败，假人实际悬空。不影响结论（反而更干净地证明远处未加载），但不是原设计的「站在方块上」。

### 组 chunkcircle：区内移动导致加载区扩张（更正关键证据）

```
chunkcircle|move-inside-area|origin=83000,83000|setError=-|createError=-
  |steps=s0_withArea:origin=81/y=46.59
        ;; M1_sameChunk:origin=81/y=200.00/ground=ok/tpErr=-/targetChunk=true
        ;; M2_twoChunks:origin=97/y=200.00/ground=ok/tpErr=-/targetChunk=true
        ;; M3_edgeInside:origin=103/y=200.00/ground=ok/tpErr=-/targetChunk=true
        ;; M4_edgeOutside:origin=101/y=200.00/ground=ok/tpErr=-/targetChunk=true
        ;; s_after80:origin=101/y=200.00
        ;; s_after240:origin=101/y=200.00
  |finalOrigin=101:0000000000000/0000000000000/0011111111100/0011111111100/
        0011111111100/0011111111100/0011111111100/0011111111111/
        0011111111111/0011111111111/0011111111111/0000000111111/0000000111111
```

**落点按区块对齐**：M1=+0 区块、M2=+2、M3=+4（半径 4 边界内侧）、M4=+5（边界外侧）。

**形状逐行宽度**：

| dz | dx 范围 | 宽度 |
| --- | --- | --- |
| -4 ~ 0 | -4 ~ +4 | 9 |
| +1 ~ +4 | -4 ~ +6 | 11 |
| +5 ~ +6 | +1 ~ +6 | 6 |

**结论：加载区向移动方向（+X/+Z）单向扩张，形状不对称。**

**这推翻了此前 `inheritance-owner` 得出的「继承只绑坐标、不绑实体」**——那次只测了「传送到区外 320 格」，缺少区内移动对照。

### 组 chunkcircle：逐步远离（0~256 格）时的扩张与回缩

```
chunkcircle|move-away-expansion|origin=85000,85000|setError=-|createError=-
  |steps=
    d0  :ground=ok|frames=t0:o=81/tgt=true/frt=true/y=200.0,...,t20:同
    d16 :ground=ok|t0:o=81 → t1:o=84/tgt=true/frt=true/y=200.0（此后稳定）
    d32 :ground=ok|t0:o=84 → t1:o=89/tgt=true/frt=true
    d64 :ground=ok|t0:o=89 → t1:o=97/tgt=true/frt=true
    d96 :ground=ok|t0:o=97 → t1:o=99/tgt=true/frt=false
    d128:ground=undefined|t0:o=99/tgt=false/frt=false → t2:o=93
    d160:ground=undefined|t0:o=93/tgt=false → t2:o=84
    d192:ground=undefined|t0:o=84/tgt=false → t2:o=81
    d224:ground=undefined|o=81/tgt=false/frt=false
    d256:ground=undefined|o=81/tgt=false/frt=false
  |finalOrigin=81|farChunkAt256=false|afterRemove=0|botFinal=y=200.00/hp=20
```

**逐刻帧显示**：每级传送后，加载数在 **t1 刻**（1 tick）就完成变化，不是渐进扩散。

**临界点**：96 格仍 `tgt=true`，128 格起 `tgt=false`。精确边界在 96~128 之间，步长 32 太粗未定位。

**回缩过程**：99 → 93 → 84 → 81，逐级退回半径 4 命令区块的原始范围。

**旁证**：`ground=undefined` 从 128 格开始——该处未加载，`getBlock` 返回 undefined，与 `tgt=false` 互相印证。

### 组 chunkcircle：ticking 判定（村民 + 抗性）

**方法**：在目标点生成命名村民并加 `minecraft:resistance` 255，看 y 是否下降。
**为什么换村民**：羊在远处被引擎自动清理，会被误判成「超出 ticking 范围」。

```
chunkcircle|ticking-range-map|origin=94008,120,94008
  |spawnLog=h8:ok/load=true,...,h64:ok/load=true,v8:ok/load=true,...,v64:ok/load=true
  |verdicts=h8:TICK(d=13.3),h16:TICK,h24:TICK,h32:TICK,h40:TICK,h44:TICK,h48:TICK,
            h52:TICK,h56:TICK,h64:TICK,
            v8:TICK(d=8.0),v16:TICK,...,v64:TICK
  |removed=20

chunkcircle|height-ceiling|origin=96008,120,96008
  |spawnLog=y320:ok,y312:ok,y304:ok,y288:ok,y272:ok,y256:ok,
            y240:ok,y224:ok,y208:ok,y192:ok,y176:ok,y160:ok
  |frames=t0[y160@160/hp20,...,y320@320/hp20]
        ;; t5[y160@159,...,y320@319]
        ;; t20[y160@147,...,y320@307]
        ;; t40[y160@120/hp20,y176@128,...,y320@272]
  |verdicts=y320:TICK(d=48.2),y312:TICK,...,y176:TICK,y160:TICK(d=40.0)
  |removed=12
```

**关键对比（同一探针，只差抗性）**：

| 轮次 | y160 村民 | 含义 |
| --- | --- | --- |
| 无抗性 | **gone** | 从 160 掉到 120 摔死，**不是「未被 tick」** |
| 有抗性 | **TICK(d=40.0) hp20** | 落到 120 停住、满血 |

**y=320（维度上限）仍正常下坠**，与「半径 48 球形」假说矛盾。

### 组 chunkcircle：熔炉法测 ticking（9×9 全网格）

**为什么用熔炉**：实体法有摔死/被清理/掉进虚空三重干扰，熔炉只有「方块类型 lit」与「燃料数量」两个确定信号。
**槽位语义**：0 = 原料（铁矿），1 = 燃料（煤），2 = 产物。

```
chunkcircle|furnace-single（近距离 3/5/7 格，修正槽位后）
  |variants=
    A_setItem : t0[unlit/in=iron_orex8,fuel=coalx64] → t5[LIT/fuel=coalx63]
    B_litFurn : t0[LIT/fuel=coalx64]                → t5[LIT/fuel=coalx63]
    C_setblock: t0[unlit/fuel=coalx64]              → t5[LIT/fuel=coalx63]

chunkcircle|furnace-far|topY=310|offsets=0,64,112,160
  |placed=d0:ok,d64:ok,d112:block-undefined,d160:block-undefined
  |frames=t0[d0:LIT/fuel=coalx63 / d64:LIT/fuel=coalx63 / d112:block-undefined]
        ;; t70[同上]
  （d64 位于 y=310、水平 64 格，3D 距离约 200 格，仍燃烧）

chunkcircle|furnace-grid-9x9
  |totalCells=81|burningCount=81|idleCount=0|unloadedCount=0|removed=81
  |burning=-4_-4LF,-3_-4LF,...,4_4LF（81 格全部 LIT+燃料扣减）
  |idle=
  |unloaded=
```

**决定性结果**：9×9 全网格 **81/81 全部燃烧**，`idleCount=0`。

**注意适用范围**：这一条是**命令区块（半径 4）**模式下的结果。纯重生点模式完全不同——见下方 `matrix-3mode-2height`，那里 19 格加载只有 3 格燃烧。

**探针踩坑**：首版把煤放槽位 0、铁矿放槽位 1，等于「无燃料」，三变体全部 `unlit`，被误读为「区块未 tick」。修正为 0=原料、1=燃料 后立即正常燃烧。

### 组 chunkcircle：红石法测 ticking（独立证据链）

**结构**：`redstone_torch` → `redstone_wire` → `redstone_lamp`（用 `setblock` 命令搭，可带朝向）
**判据**：红石灯 `redstone_lamp` → `lit_redstone_lamp`，说明方块更新在该区块执行。

```
chunkcircle|redstone-clock|origin=103000,120,103000|createError=-|standGround=ok|setError=-
  |results=
    near(build=ok):t0[lamp=LIT,wire=15,torch=redstone_torch]
                  ;; t62[同上]
    far(build=ok) :t0[lamp=LIT,wire=15,torch=redstone_torch]
                  ;; t62[同上]
```

`far` 位于 **y=310（世界顶层）、水平 64 格，3D 距离约 200 格**，红石灯仍点亮、信号满值 15。

**探针踩坑**：首版想搭观察者时钟，但 `setType` **无法控制方块朝向**，观察者朝向不对导致红石线信号恒 0、回路未形成。改用 `setblock` 命令后成功。

### 组 chunkcircle：三模式 × 两高度对照矩阵（决定性证据）

**设计**：3 种加载模式 × 2 个高度，每个组合在 9×9 各区块中心放熔炉，读「是否 lit + 燃料是否扣减」。

| 模式 | 操作 | 加载 | 近处 y=124 | 顶部 y=310 |
| --- | --- | --- | --- | --- |
| **A 纯重生点** | 只 `setSpawnPoint`，从不建命令区块 | **19/81** | burn=**3** / idle=16 | burn=**3** / idle=16 |
| **B 继承** | 建半径 4 → 卸载 | **57/81** | burn=**57** / idle=0 | burn=**57** / idle=0 |
| **C 完整** | 建半径 4 → 保持 | **81/81** | burn=**81** / idle=0 | burn=**81** / idle=0 |

```
chunkcircle|matrix-3mode-2height|nearY=124|topY=310|results=
  A(mode=pure,area=none,loaded=19/81,stand=ok,y=120.00->120.00,valid=true,setErr=-):
    near[placed=19/burn=3/idle=16/unload=62/burnCells=-1_0,0_0,1_0]
    top [placed=19/burn=3/idle=16/unload=62/burnCells=-1_0,0_0,1_0]
  B(mode=inherit,area=created+removed,loaded=57/81,stand=ok,y=120.00->120.00,valid=true):
    near[placed=57/burn=57/idle=0/unload=24]
    top [placed=57/burn=57/idle=0/unload=24]
  C(mode=full,area=created,loaded=81/81,stand=ok,y=120.00->120.00,valid=true):
    near[placed=81/burn=81/idle=0/unload=0]
    top [placed=81/burn=81/idle=0/unload=0]
```

**三条结论**：

1. **纯重生点只有中心 3 格被 tick**（`-1_0, 0_0, 1_0`），其余 16 格「加载但不 tick」→ **加载 ≠ ticking**
2. **继承与完整模式 100% 被 tick**，零例外
3. **高度不影响结果**：近处与顶部数值完全相同 → tick 按区块列判定，与 Y 无关

**复现性**：A 模式连跑两轮均为 `loaded=19/burn=3/idle=16`，结果稳定。

**曾出现的错误数据**：更早一轮 `own-anchor-ticking` 的 A 组测出「15 格全燃烧」。原因是该轮测前未确认命令区块已移除，残留污染了结果。**测前 MUST 用 `tickingarea list` 确认环境干净。**

### 组 chunkcircle：`tick_world` 实体（半径 2~6）

**实体定义**：`probes/ProbeBP/entities/ticker.json`，单实体 + 5 个组件组 + 5 个生成事件。
**生成方式**：`spawnEntity("fp:ticker", loc, { spawnEvent: "fp:set_rN" })`。
**辅助区块**：`tickingAreaManager.createTickingArea` 只建 1 个区块引导生成，随后 `removeTickingArea` 卸载。

```
chunkcircle|tick-world-radius|furnaceDy=4|results=
  r2(expect=25) :aux=created[chunks=1,full=true]/removed/entY=120.00->120.00
                |loaded=25|burn=25|idle=0|unload=200
  r3(expect=49) :loaded=49|burn=49|idle=0|unload=176
  r4(expect=81) :loaded=81|burn=81|idle=0|unload=144
  r5(expect=121):loaded=121|burn=121|idle=0|unload=104
  r6(expect=169):loaded=165|burn=165|idle=0|unload=60
                |grid=.............../..11111111111../.1111111111111./
                      ...(11 行宽 13).../..11111111111../...............

chunkcircle|multi-r6（三个 r6 同时）
  |timeline=t0[M0=143,M1=144,M2=143] ;; t20[同] ;; t60[同]
           ;; t140[同] ;; t300[同] ;; t620[同]
  |removed=3
```

**关键结果**：

| 半径 | 预期 | 实测加载 | 实测 burn |
| --- | --- | --- | --- |
| 2 | 25 | **25** | 25 |
| 3 | 49 | **49** | 49 |
| 4 | 81 | **81** | 81 |
| 5 | 121 | **121** | 121 |
| **6** | 169 | **165** | 165 |

**r6 缺的是四角 `(±6, ±6)`**，两轮独立运行均为 165，稳定。

**三个 r6 同时**：每个降到 143~147 格（另一轮 145/147/145）。**620 刻内数值完全不变**，排除「加载未完成」。

**探针踩坑**：
1. 尖括号注入 `"fp:ticker<fp:set_rN>"` 已废弃 → 改用 `SpawnEntityOptions.spawnEvent`
2. 直接生成会报 `LocationInUnloadedChunkError` → 必须先用辅助区块引导
3. `TickingArea` 的标识字段是 `identifier`（不是 `id`），另有 `isFullyLoaded` 可判加载完成

### 形状与持续性

```
chunkload|respawn|afterGrid=19/81:
  000000000/000010000/000010000/001111100/001111100/001111100/000010000/000010000/000000000
  rings=r0:1/1,r1:8/8,r2:8/16,r3:2/24,r4:0/32

chunkload|persistence|at30=9|at230=9|at630=9
chunkload|unload-after-remove|whileAlive=9|after20=0|after120=0|unloaded=true
```

另一次扫描（半径 3）得到纯 3×3 共 9 格（`r2:0/16`）。**两次形状不同，未查明原因**，只采信核心 3×3。

### 探针踩坑（五条，都会重复踩）

1. **Y 越界查询**：首版在 y=1000 查询，阳性对照失败才发现 `isChunkLoaded` 对 Y 敏感。
2. **主世界地形**：假人卡在实心方块窒息（`hp` 20→15、Y 不变），被误读成「摔死」。
3. **坐标过近**：测试点仅隔 128~200 格时，邻点与残留污染导致 `s1_aBefore=true`；拉开到 512 格后变为 `false`。
4. **`setSpawnPoint` 越界**：y=1000 设重生点抛 `LocationOutOfWorldBoundariesError`。
5. **同坐标混淆**：`fresh-spawn` 首版把生成点与重生点设为同一坐标，60 刻后两处都 `true`，被误读成「生成+设重生点会加载」。分离后证明那是混淆产物。


## 组 itemuse（物品使用事件）

**查证时间**：2026-12-06。**证据级别**：真机实测（游戏 1.26.52.3，探针包 `itemuse` 组）。
**探针**：`probes/ProbeBP/scripts/main.js` 的 `itemuse` / `itemuse-report` / `itemuse-cleanup`。

### IU1：`itemUse` 对「无任何 use 行为的自定义物品」确实派发

**实测**（13:11:32 批次，`tick=761066`）：

```
FP_PROBE|itemuse-report|event-4|channel=before-itemUse|tick=761066|typeId=fp:probe_menu_item|sourceType=minecraft:player|canCancel=yes
FP_PROBE|itemuse-report|event-5|channel=after-itemUse |tick=761066|typeId=fp:probe_menu_item|sourceType=minecraft:player
```

被测物品只有 `icon` + `display_name` + `max_stack_size`，**没有任何 use 行为**（无 food、无 use_modifiers、无 custom component）。

**结论**：

- 空中右键自定义物品时，`beforeEvents.itemUse` 与 `afterEvents.itemUse` **都派发**，且**同刻**
- `event.cancel` 在 before 侧**可写**（`canCancel=yes`）
- `typeId` 是**带命名空间的完整标识**（`fp:probe_menu_item`），与物品 JSON 的 `identifier` 完全一致

**意义**：这证实了「用全局 `itemUse` 事件做物品入口」的路线成立，不需要给物品加 `use_modifiers` 或自定义组件。

### IU2：对着方块右键**不派发** `itemUse`，只派发 `playerInteractWithBlock`

**实测**（同批次，`tick=761085` / `tick=761089`）：

```
FP_PROBE|itemuse-report|event-12|channel=before-interactWithBlock|tick=761085|typeId=fp:probe_menu_item|isFirstEvent=yes|block=minecraft:stone|canCancel=yes
FP_PROBE|itemuse-report|event-13|channel=before-interactWithBlock|tick=761089|typeId=fp:probe_menu_item|isFirstEvent=yes|block=minecraft:stone|canCancel=yes
```

这两个 tick **没有任何 `itemUse` 记录**——同一次右键只走了方块交互通道。

**结论**：

- 方块场景与空中场景是**两条互斥的派发路径**，不存在「两个事件都派发」的情况
- 因此 `add-fakeplayer-menu-item` 变更**不需要**「同刻去重守卫」——初稿设想的重复派发不会发生
- 两条路径必须**分别订阅**才能覆盖玩家的两种自然操作

**踩坑记录**：设计初稿曾假设「对着方块右键时可能两个事件都派发，需要用冷却账本兜住」，并据此加了 10 刻节流。实测证明该假设不成立，节流已移除。

### IU3：`itemUse` 记录的 `sourceType` 为 `minecraft:player`

**实测**：所有 `itemUse` 记录的 `sourceType` 都是 `minecraft:player`，模拟玩家与真人在此字段上**无法区分**。

**影响**：判断「仅对真人玩家生效」不能靠 `sourceType`，必须走 `isSimulatedPlayer()` 的设备信息判据（与交互入口同一套）。

### IU4：探针包与正式包同时启用会导致配方重复警告

**实测**（12:29:12 起反复出现）：

```
[Recipes][warning]-recipes/probe_menu_item.json | fp:probe_menu_item |
Recipe "fp:probe_menu_item" has the same ingredients as fp:fakeplayer_menu's recipe
but outputs fp:probe_menu_item instead. Adding duplicate crafting_table recipe.
```

**原因**：探针包与正式包各有一条「1 个 `minecraft:book` → 菜单物品」的 shapeless 配方，材料完全相同而产物不同。

**处理**：探针配方材料改为 `minecraft:paper`，与正式包错开。这是**探针包的约定**——探针物品的配方不得与正式包用同一材料，否则日志会被警告刷屏。

### 未验证项

> **2026-12-08 更新**：本条原列的三项之一「模拟玩家使用物品时 `itemUse` 是否派发」
> **已被 `simitem` 组推翻**——`useItem` 可被脚本驱动，且 `itemUse`（before/after）
> 确实派发。原文把 P73 对 `interactWithEntity` 的结论外推到了整个物品链路，属推断
> 而非实测。实测记录见下方「组 simitem」。原文保留以留痕，不要再引用为结论。

以下三项**没有探针数据**，不要当成已验证结论引用：

- ~~**模拟玩家使用物品时 `itemUse` 是否派发**：`SimulatedPlayer` 无法被脚本驱动「右键使用物品」，与交互链路同因（P73）。该场景只能靠代码防御（`isSimulatedPlayer` 判定），无法实测。~~ **已被 `simitem` 组推翻，见下方。**
- **`playerBreakBlock` 的 `cancel` 效果与创造模式派发**：探针组 `breakblock` 已装载并确认订阅成功（`ok=yes`），但执行 `breakblock-report` 时 `total=0`——真人操作走的是正式包而非探针包，该通道未采集到数据。
- **副手持有物品时 `itemStack` 取哪个槽**：同上，未采集。

**当前实现依据**：`PlayerBreakBlockBeforeEvent` 的类型声明提供可写 `cancel`、可选 `itemStack`、`player`（`index.d.ts:16691–:16712`），实现按「前事件可取消、主副手都会出现在 `itemStack`」编写。功能已由使用者确认「手持物品时无法破坏方块」，但**上述两个细分场景仍属未验证**。

若日后要补齐：启用探针包后执行 `/scriptevent fp:probe breakblock`，手持 `fp:probe_menu_item` 在生存与创造模式各挖一次，再执行 `/scriptevent fp:probe breakblock-report` 读取。


## 组 sneak（潜行状态的可读性、可写性与保持性）

**查证时间**：2026-12-06。**证据级别**：真机实测（`fp:test` 维度常加载平台，游戏内 `scriptevent fp:probe sneak`）。

**测什么**：`isSneaking` 的可读性、可写性、保持性、与校准/重生的交互。此前本项目未实测过该属性。

**本节只记原始输出**（跑了什么命令、读回什么值）。结论、设计决策与踩坑见 [fakeplayer-pose-and-gesture.md](./fakeplayer-pose-and-gesture.md)。

**验证进度**：SK1–SK6 已测；`sneak-live` 需真人配合，已完成。

### SK1：对模拟玩家写 `isSneaking` 立即生效

```
FP_PROBE|sneak|write|initial=false|setThrows=no|afterSet=true|feetBefore=2.000,64.922,2.000|feetAfter=2.000,64.922,2.000
```

| 观测项 | 输出 |
| --- | --- |
| 生成时默认值 | `false` |
| 赋值是否抛错 | 否 |
| 赋值后立即读回 | `true` |
| 脚部坐标 | 前后均为 `2.000,64.922,2.000` |

### SK2：潜行状态不会被引擎复位

```
FP_PROBE|sneak|persist|marks=1t=true || 20t=true || 100t=true|feet=2.000,64.000,2.000
```

写入后第 1、20、100 刻读回，全部 `true`。

### SK3：校准不会冲掉潜行，两种顺序都成立

```
FP_PROBE|sneak|calibrate-after|before=true|calThrows=no|after=true|feet=2.000,65.000,2.000
FP_PROBE|sneak|calibrate-before|calThrows=no|setThrows=no|sneak=true|rotation=-0.3,0.0|feet=2.000,65.000,2.000
```

| 顺序 | 潜行读回 | 朝向读回 |
| --- | --- | --- |
| 先写潜行 → `teleport` + `lookAtLocation` | `true` | — |
| 先 `teleport` + `lookAtLocation` → 写潜行 | `true` | `-0.3, 0.0` |

### SK4：重生后潜行自动保持

```
FP_PROBE|sneak|respawn|beforeKill=true|respawnResult=true|afterRespawn=true|feet=2.500,64.232,2.500
```

| 观测项 | 输出 |
| --- | --- |
| 死亡前潜行 | `true` |
| `respawn()` 返回值 | `true` |
| 重生后潜行 | `true` |

### SK5：脚部坐标在潜行前后一致

SK1 的 `feetBefore` / `feetAfter` 完全相同；SK2 与 SK3 的脚部坐标均等于校准目标值。

### SK6：只读模式下可读真人潜行状态

```
FP_PROBE|sneak-live-report|rows|count=4|rows=
  sneak=true/loc=11.23,64.00,-10.29/valid=true/item=minecraft:trident //
  sneak=true/loc=11.18,64.00,-10.24/valid=true/item=minecraft:target //
  sneak=true/loc=11.18,64.00,-10.24/valid=true/item=minecraft:target //
  sneak=false/loc=11.18,64.00,-10.24/valid=true/item=minecraft:target
```

由真人蹲下右键两次、站起右键一次产生。在 `world.beforeEvents.playerInteractWithEntity` 的只读回调内读取四个字段：

| 读取项 | 观测结果 |
| --- | --- |
| `player.isSneaking` | 可读，随蹲/站变化（前三条 `true`，最后一条 `false`） |
| `player.location` | 可读 |
| `target.isValid` | 可读 |
| `event.itemStack.typeId` | 可读，空手时为 `undefined` |

### SK7：配置菜单相关真机用例的实测结果

`add-fakeplayer-config-menu` 落码后新增 6 条真机用例，输出如下：

| 用例 | 断言数 | 结果 |
| --- | --- | --- |
| `config-writes-switches` | 7 | pass |
| `config-sneak-applies-to-entity` | 10 | pass |
| `config-sneak-survives-online-cycle` | 6 | pass |
| `config-sneak-survives-respawn` | 5 | pass |
| `create-inherits-creator-sneak` | 7 | pass（首跑 fail，修 `manager.create` 未透传 `sneak` 后 pass） |
| `config-unknown-key-rejected` | 5 | pass |

全组回归：`/fp:test fakeplayer` → `total=70|pass=70|fail=0`。

成因分析与设计决策见 [fakeplayer-pose-and-gesture.md](./fakeplayer-pose-and-gesture.md)。

### SK8：手势入口的真人手动验证记录

自动化用例无法覆盖交互链路（`SimulatedPlayer.interactWithEntity` 恒返回 false，见 P73），以下由真人操作确认。截至 2026-12-06（`v0.2.9`）：

| 场景 | 操作 | 观测结果 | 状态 |
| --- | --- | --- | --- |
| 非潜行交互 | 站着右键假人 | 打开实例菜单 | 通过 |
| 潜行交互 | 按住 Shift 右键假人 | 打开配置菜单 | 通过 |
| 配置按钮 | 实例菜单点「配置」 | 打开配置菜单 | 通过 |
| 手持物品与假人交互 | 手持菜单物品右键假人 | 只开实体菜单，关掉后无第二个 | 通过 |
| 菜单物品 | 手持 `fakeplayer_menu` 右键空气 | 打开假人列表 | 通过 |
| 手持物品挖方块 | 手持该物品挖方块 | 方块不被破坏 | 通过 |

### 探针组状态（本轮新增）

| 组 | 状态 | 覆盖内容 |
| --- | --- | --- |
| `pose` | 已测 | 传送、旋转、注视、俯仰保持、小数坐标 |
| `spawnpoint` | 已测 | `setSpawnPoint` 生效性与重生落点 |
| `dimtype` | 已测 | `DimensionTypes.getAll()` 内容与自定义维度 |
| `interact` | **部分** | 订阅成功；只读读标签待补测 |

### 复现方式

```bash
# 姿态探针必须在常加载区跑，组内会自行创建 fp:test_platform
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe pose"}'
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe spawnpoint"}'
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe dimtype"}'

grep 'FP_PROBE|pose' "$LOGS_DIR"/RealtimeGameLog-* | tail -10
```


### SK9：`UserBusy` 与表单重试的实测记录

**查证时间**：2026-12-06。**证据级别**：真机日志。

双菜单现象出现时，日志中 `FP_FORM|retry` 共 24 条，全部 `reason=UserBusy`：

```
15:24:21 FP_FORM|retry|form=action|player=persona.kai_name|attempt=3|reason=UserBusy
15:24:22 FP_FORM|retry|form=action|player=persona.kai_name|attempt=4|reason=UserBusy
15:24:26 FP_FORM|retry|form=action|player=persona.kai_name|attempt=1|reason=UserBusy
15:24:26 FP_FORM|retry|form=action|player=persona.kai_name|attempt=2|reason=UserBusy
```

每次重试间隔 10 刻，单次手势最多 4 次尝试（首次 + 3 次重试）。

**移除重试后**（`v0.2.7`）日志变为：

```
FP_FORM|busy|form=action|player=persona.kai_name|reason=UserBusy
```

`FP_FORM|retry` 计数归零。

**注**：移除重试后双菜单现象**未完全消失**，只是形态改变（见 SK10）。成因分析与设计决策见 [fakeplayer-pose-and-gesture.md](./fakeplayer-pose-and-gesture.md) 的 2.5、2.6 节。

### SK10：手持物品与假人交互时的事件派发时序

**查证时间**：2026-12-06。**证据级别**：真机日志（临时加 `FP_GESTURE` 诊断行逐条记录通道与 tick）。

```
ch=entity-interact|kind=open-instance|tick=858163
ch=item-use       |kind=open-list    |tick=858163
ch=item-use       |kind=open-list    |tick=858167
ch=entity-interact|kind=open-instance|tick=858255
ch=item-use       |kind=open-list    |tick=858255
ch=item-use       |kind=open-list    |tick=858259
```

**观测结论**：一次手势派发**三个**事件。

| 事件 | 时机 | 通道 |
| --- | --- | --- |
| `playerInteractWithEntity`（before） | tick N | 实体 |
| `itemUse`（after） | tick N | 物品 |
| `itemUse`（after） | tick N+4 | 物品（重复） |

连续三次交互的 tick 差一致（N / N+4），说明重复是稳定行为而非偶发。

**判定原则与抑制窗口取值的依据**见 [fakeplayer-pose-and-gesture.md](./fakeplayer-pose-and-gesture.md) 的 2.4 节。

## 组 reload-entry（入口在重载后的存活情况）

**查证时间**：2026-12-06。**证据级别**：真机实测 + 日志证据。

### RE1：模块顶层订阅的入口在 `/reload` 后存活

**实测**：把物品入口的订阅放在模块顶层（而非 `startup` 回调内）后，`/reload` 触发重载，日志出现：

```
13:16:59[Scripting][inform]-FakePlayer 世界已加载 v0.3.0-菜单物品
```

且**没有任何「订阅失败」记录**，说明 `itemUse`、`playerInteractWithBlock`、`playerBreakBlock` 三个订阅都重建成功。

**结论**：由 MN2（`startup` 在 `/reload` 后不触发）+ R5（旧订阅不残留）推出的设计意图得到证实——**模块顶层是全局订阅在重载后唯一可靠的落点**。

### RE2（待确认）：交互入口的订阅位于 `startup` 回调内

`src/fakeplayer/menu/command.js:85` / `:101` 在 `startup` 回调体内调用 `registerInteractHandler`。按 MN2 + R5 推理，`/reload` 之后这个订阅应当**消失**，表现为「右键假人开不了菜单」，但命令入口仍可用（命令注册表保留，MN1）。

**状态**：**已修复**（2026-12-06，`add-fakeplayer-config-menu`）。

**修复方式**：交互订阅已随手势模块重构移到模块顶层。原 `src/fakeplayer/menu/interact.js` 与 `src/fakeplayer/menu/item.js` 两个模块的订阅职责合并为 `src/fakeplayer/menu/gesture.js` 的 `registerGestureHandlers`，在 `src/main.js:113` 的**模块顶层**调用；`src/fakeplayer/menu/command.js` 不再负责交互订阅，只保留命令注册（它必须在 `startup` 内）。

**四条通道统一注册**：使用物品、对方块使用物品、破坏方块、与实体交互。判定逻辑抽到零游戏依赖的 `src/fakeplayer/core/gesture.js`，可 Node 侧穷举验证「任意手势组合只命中一个结果」。

**为什么这样修比单点打补丁好**：RE2 的成因是「两处注册时机不同导致重载行为不一致」。把全部手势收敛到一个模块顶层注册点后，这个不一致从结构上消失了，新增手势通道也不会再踩同一个坑。

## 组 heartbeatcost（心跳持续负载压测）

回答「把假人管理器的状态心跳从 200 刻提到 20 刻（每秒一次）会不会造成可见负担」。测的是**模拟负载**——用与业务等价的 API 调用形状（按标签查玩家、逐人读标签/生命值/有效性/位置），不调用业务管理器本身。

**压测方法**：20 个假人，每刻跑一轮完整心跳，连续 1200 刻（60 秒），并先测 200 刻（10 秒）空载基线作对照。每刻一次是上界——真实心跳 200 刻一次、巡检 20 刻一次，等于把真实负载放大 10~200 倍。

### HB1：单刻纯 API 工作耗时 1 毫秒，占一刻预算的 2%

```
bots=20|queryable=20|spawnMs=20497
baselineMedianMs=50|baselineMaxMs=56
loadMedianMs=50|loadMaxMs=81|deltaMs=0.00
apiWorkMedianMs=1|apiWorkMaxMs=2
earlyMedianMs=50|lateMedianMs=50|driftMs=0.00
loadTicks=1200|loadSeconds=60.0|totalQueries=1200|totalChecks=48000
objectsBefore=15646|objectsAfter=15675|objectsDelta=29
memoryBefore=5535834|memoryAfter=5581846|memoryDelta=46012
failures=-
```

| 指标 | 实测值 | 判读 |
| --- | --- | --- |
| 纯 API 工作耗时（中位 / 峰值） | **1 ms / 2 ms** | 一刻预算 50ms，占 **2%** |
| 空载 vs 满载刻长 | 50ms / 50ms，`delta=0` | 心跳没让刻变慢 |
| 前 1/4 vs 后 1/4 刻长 | 50ms / 50ms，`drift=0` | 60 秒内**无耗时爬升** |
| 内存增量 | **45 KB** | 无累积增长 |
| 对象增量 | **29 个** | 24000 次实体读取，**无泄漏** |

**结论**：心跳 20 刻的单刻成本约 0.05ms（0.1% 预算），200 刻是 0.005ms。**把心跳从 200 刻改到 20 刻在开销上完全安全**，此前的「查询数涨 10 倍」担忧在绝对值上不成立。

### HB2（探针指标错误，已修正）：`overBudgetTicks` 不能按整刻耗时算

首版把「整刻耗时」定义为含 `await ctx.wait(1)` 的时间，报出 `overBudgetTicks=396`，看似 396 刻超预算。**这是定义错误**：

- `wait(1)` 本身就等一整刻 ≈ 50ms，因此整刻耗时必然接近 50ms
- 396 个「超预算」实为调度抖动到 51~81ms，与心跳无关
- 空载基线同样是 50ms，正好证明整刻耗时被 wait 主导

**修正**：`overBudgetTicks` 改为只统计**纯 API 工作耗时**超过 50ms 的刻，并新增 `apiWorkPercent` 直接给出占预算比例。

**教训**：压测里凡是「耗时」字段，必须明确它是**含等待的墙钟时间**还是**不含等待的工作时间**。两者相差一到两个数量级，混用会得出完全相反的结论。

### HB3：探针必须在单条用例内完成全部压测

首版把压测拆成 5 条用例（prepare / query-cost / full-scan-cost / position-cost / cleanup），结果只有第一条拿到假人，其余全部 `skipped`。

**原因**：`ctx.spawnFakePlayer` 把每个假人登记到**当前用例**的 cleanup 列表，用例一结束就销毁。跨用例共享假人会变成隐式状态依赖。

**修正**：改为一条用例内完成「生成 → 空载基线 → 满载压测 → 汇总」，假人由框架在用例结束时统一清理。

**另一条相关规范**：该用例必须显式申请超时。框架默认单条用例 5000ms（`schedule.js` 的 `DEFAULT_TIMEOUT`），而生成 20 个假人就要 20 秒、压测 60 秒。用例的 `observe` 选项里写 `timeout: 180000`，分组级 `describe` 也同步放宽。

### HB4：压测期间的真实事件未影响结果

压测进行时玩家手动击杀了两个假人，心跳照常跑满 1200 刻且 `failures=-`。这构成一次非计划内的健壮性验证：**持续负载下处理死亡事件无异常**。

## 组 chunklife（常加载的六个阻塞项）

**查证时间**：2026-12-07。**探针源**：`mods/probe/src/groups/chunklife/`（多文件目录：`shared.js` + `anchor` / `respawn` / `remove` / `quota`）。
**触发**：`/scriptevent fp:probe chunklife` 或 `chunklife:<用例名>`。

**为什么单独一组**：`chunkload` 系列测的是「引擎能加载多少区块」，本组测的是
**加载的生命周期**——加载中心能不能清、命令区能建几个、重生会不会保留继承层、
移除后多久释放。前者决定「用哪个原语」，后者决定「档位怎么实现」。

**结论与设计含义见** `simulated-player-chunk-loading.md` 的「`chunklife` 组」一节。
本节只留原始输出。

### CL1（关键）：`setSpawnPoint(undefined)` 只清读数，不释放加载

```
chunklife|clear-anchor|anchor=100008,120,100008|placement=tp=-|set=-|ground=ok
  |baseline=0|before=15
  |beforeGrid=0000000000000/0000000000000/0000000000000/0000000000000/0000011100000/
    0000011100000/0000011100000/0000011100000/0000011100000/0000000000000/
    0000000000000/0000000000000/0000000000000
  |readBefore=100008,120,100008,fp:test|botBefore=valid=true|hp=20|pos=100008.0,120.0,100008.0
  |clearResult=returned|readAfterClear=undefined
  |botAfterClear=valid=true|hp=20|pos=100008.0,120.0,100008.0
  |frames=t0=15,t1=15,t2=15,t4=15,t9=15,t19=15,t39=15,t79=15,t159=15,t319=15
  |after=15
  |afterGrid=（与 beforeGrid 逐行相同）
  |nearPoint=100072,100008|nearTpResult=returned
  |afterNearTpFrames=t0=15,t1=15,t6=8,t26=8,t66=8|nearLoaded=8
  |nearLoadedGrid=0000000000000/0000000000000/0000000000000/0000000000000/0001000000000/
    0011000000000/0011000000000/0011000000000/0001000000000/0000000000000/
    0000000000000/0000000000000/0000000000000
  |farTpResult=returned|afterFarTpFrames=t0=8,t1=8,t6=0,t26=0,t66=0,t146=0|afterFarTp=0
  |removeResult=returned|afterRemoveFrames=t0=0,t1=0,t6=0,t26=0,t66=0,t146=0
  |anchorClearedByRead=true|loadStoppedAfterClear=false
  |loadFollowsBotAfterClear=true|loadStoppedAfterFarTp=true|loadStoppedAfterRemove=true
```

**两件事同时成立**：`getSpawnPoint()` 读到 `undefined`（API 层清了），但已加载
区块在 **319 刻内一个都没释放**（`frames` 恒为 15，网格逐行相同）。

**对照证明加载区不是「本来就不变」**：传送到附近后 `nearLoaded=8`，网格变成
新位置的形状。加载区只在加载中心被改到**新位置**时迁移，改成 `undefined` 不属于
「改到新位置」。

**移除实体才是真正的释放**：`afterRemoveFrames=t0=0`，1 刻内归零。

**三轮一致性**：22:21、22:23、22:26 三次独立执行，`frames` 全部恒为 15，
`loadStoppedAfterClear=false` 三次一致。

### CL2：移除实体后加载区在 1 刻内归零

见 CL1 的 `afterRemoveFrames=t0=0,t1=0`。与既有强结论
（`chunkload:unload-after-remove` 的「20 刻内」）一致且更精确。

### CL3：`pre-clean` 暴露的残留污染

```
chunklife|pre-clean|areaIds=74|removed=74|throws=0|swept=0|sweptNames=-
  |baseline=0|baselineGrid=（全 0）
```

**上一轮残留了 74 个命令常加载区**，全部可移除、零抛错。

**这条对 `area-quota` 的可信度有直接影响**：命令区无法枚举，残留会占掉配额，
测出的「上限」会偏低。**复测 `area-quota` 前必须先跑 `pre-clean`。**

### CL4：`teleport-no-anchor` —— 传送本身不产生加载

```
chunklife|teleport-no-anchor|spot=105768,105768|nearPoint=105832,105768|baseline=0
  |tp1=returned|originFrames=t0=0,t1=0,t6=0,t26=0,t66=0|originLoaded=0
  |tp2=returned|nearFrames=t0=0,t1=0,t6=0,t26=0,t66=0|nearLoaded=0
  |afterRemoveFrames=t0=0,t1=0,t21=0,t61=0
  |teleportLoadsWithoutAnchor=false
```

与既有结论（`chunkload` 组的「`teleport` 不触发加载」）一致，在**没有加载中心**的
前提下再次确认：`teleport` 本身永不产生加载，加载只来自加载中心。

### CL5：`spawnpoint-other-chunk` 的补充——加载中心必须落在假人自身区块

（既有结论，本组复述以便实现时查阅）

```
chunkprobe|spawnpoint-other-chunk|point=41032,41032|otherPoint=41544,41544
  |baseline=false|otherBaseline=false|afterSpawn=false
  |timeline=t0:self=false/other=false,t20=self=false/other=false/y=200.00,
    t80=false/false/y=200.00,t240=false/false/y=200.00,t560=false/false/y=200.00
```

`setSpawnPoint` 指向**假人自身之外**的区块时，**560 刻后仍然完全不加载**。
因此「加载中心指向假人当前位置」不是设计偏好，而是这个原语能生效的**前提**。

**对实现的约束**：加载中心 MUST 由**实体实际位置**派生，MUST NOT 用记录里
可能滞后的坐标。

### CL6：命令区标识的命名要求

CL3 能清掉 74 个残留，前提是它们都用了可识别前缀。正式实现因此 MUST：
区名由 `areaIdOf(id)` 单点派生，禁止在别处拼字符串；释放走「清日志 + 盲删」
两步。

> **现状标注（2026-12-09）**：上面这条**已被取代**。项目不再用命令建区，
> 「清日志 + 盲删」两步随写前日志模块（`core/chunk-journal.js`）一并删除。
> 现在的对应要求是：**区名仍由单点函数派生**（可枚举后前缀过滤靠它），
> 但释放改为 `tickingAreaManager.removeTickingArea(identifier)`，对账靠
> `listSeedAreas()` 枚举 + 前缀过滤，不再需要盲删。
> **本段保留原样**：它记录的是「命令区不可枚举」这个实测事实对当时实现的约束。

## 组 chunklife/migrate（移走重生点后，假人所在区块还 load 吗）

**查证时间**：2026-12-08 19:40–19:44（`fp:test`，build `1206-145657`）。
**探针源**：`mods/probe/src/groups/chunklife/migrate.js`（`chunklife` 组的新分段）。
**触发**：`/scriptevent fp:probe chunklife:<用例名>`。

**为什么单独一段**：既有数据都隔着别的东西——`anchor-migrate` 中间有命令区，
`park-then-clear` 测的是「迁 → 清」两步串联、且只用 640 格一个距离。
本段按最朴素的步骤重做一遍：**生成假人 → 设重生点到脚下 → 数周围 → 移走
重生点 → 再数一次**。

**场地（与既有各段不同，是本节结论可信的前提）**：

| 项 | 取值 | 为什么 |
| --- | --- | --- |
| 高度 | `fp:test` 的 `y=250` | 远离地面平台与任何地形；离上界 320 留 70 格余量（`isChunkLoaded` 越界恒 false） |
| 游戏模式 | **创造** | 免疫摔落、窒息、虚空伤害 |
| 飞行 | **`fly()`** | 只切创造**仍会下坠**；`fly()` 才把 y 钉住。实测 `flight=creative=ok\|fly=ok\|isFlying=true` |
| 铺地 | **不铺** | 不用「借加载 → 铺 → 还」那一套，基线天然为 0 |
| 生成 | **不借加载** | `spawnSimulatedPlayer` 在未加载区块高空**不报错**（`spawn=ok\|baseline=0`）；借加载反而会引入自己的加载源，先垫高读数、归还时又产生卸载，正好落在观测窗口里 |

### MG1：逐档移走重生点——同区块内偏移**不**释放，+10 区块释放

```
origin=112008,250,112008
placement=spawn=ok|baseline=0
flight=creative=ok|fly=ok|isFlying=true
botBeforeAnchor=valid=true|x=112008.0,y=250.0,z=112008.0|mode=Creative|flying=true
baselineCount=0|baselineBotChunk=false
anchorSelf=returned|anchorPoint=112008,250,112008
anchoredCount=15|anchoredBotChunk=true
anchoredGrid=0000000000000/0000000000000/0000000000000/0000000000000/0000011100000/
             0000011100000/0000011100000/0000011100000/0000011100000/0000000000000/
             0000000000000/0000000000000/0000000000000
steps=
  sameChunk[同区块内偏移 +4 方块（区块坐标不变）]:set=returned|botChunk=true|count=15
    |frames=t0=15,t1=15,t3=15,t8=15,t18=15,t38=15,t78=15|bot=valid=true
  ;; plus1Chunk[+1 区块（16 格）]:set=returned|botChunk=true|count=25
    |frames=t0=15,t1=25,t3=25,t8=25,t18=25,t38=25,t78=25|bot=valid=true
  ;; plus10Chunk[+10 区块（160 格）]:set=returned|botChunk=false|count=8
    |frames=t0=5,t1=5,t3=8,t8=8,t18=8,t38=8,t78=8|bot=valid=true
  ;; plus40Chunk[+40 区块（640 格）]:set=returned|botChunk=false|count=0
    |frames=t0=0,t1=0,t3=0,t8=0,t18=0,t38=0,t78=0|bot=valid=true
clearResult=returned|readAfterClear=undefined
afterClearFrames=t0=0,t1=0,t6=0,t26=0,t66=0|afterClearCount=0|afterClearBotChunk=false
removeResult=returned|afterRemoveFrames=t0=0,t1=0,t6=0,t26=0|afterRemoveCount=0
anchorLoadsBotChunk=true|moveUnloadsBotChunk=true
botAliveAfterMigrate=valid=false|mode=throws|flying=throws
```

**四条读数各自的含义**：

| 迁移目标 | 假人所在区块 | 13×13 窗口 | 结论 |
| --- | --- | ---: | --- |
| （基线，未设加载中心） | `false` | 0 | 假人实体本身**不加载**任何区块 |
| 加载中心设到脚下 | `true` | 15 | 加载中心生效，形状是 5×3 矩形 |
| 同区块内 +4 方块 | **`true`** | **15**（78 刻不变） | **区块坐标不变 → 完全不释放** |
| +1 区块（16 格） | `true` | 25 | 不释放，且窗口反而变大（加载中心挪到隔壁区块，两片加载区部分重叠到扫描窗里） |
| +10 区块（160 格） | `false` | 8 | **假人脚下那一格已释放**，残留 8 格在窗口边缘 |
| +40 区块（640 格） | `false` | 0 | 完全归零 |

**三个此前没有的数据点**：

1. **同区块内偏移不释放**（`sameChunk` 15→15、`botChunk` 全程 true）。这是本次
   最重要的新事实：释放判据是**区块坐标变了没有**，不是「坐标值变了没有」。
2. **+1 区块也不释放假人脚下那一格**（`botChunk=true`）。所以「移走重生点」若
   只挪一格，等于没移。
3. **+10 区块已释放环 0**（`botChunk=false`），但窗口里还有 8 格残留——说明
   释放是**按加载范围整体搬走**，不是瞬时全清。

**旁证**：`botAliveAfterMigrate=valid=false` 是 `remove()` 之后才读的，属预期；
迁移全程 `bot=valid=true` 且坐标恒为 `112008.0,250.0,112008.0`——假人一动没动，
因此「移走重生点」与「假人自己走开」这两种解释被彻底分开。

### MG2：距离扫描——释放阈值在 96~128 格之间

**每档独立坐标带 + 独立假人**（复用同一带会累积「移动扩张」：实测同带连扫时
复位后基线从 15 涨到 25、28，后面的读数分不清是哪一档造成的）。

```
distances=4,16,32,64,96,128,160,320,640
d=4   :before=15/1|after=15/1|frames=t0=15,t1=15,t3=15,t8=15,t28=15,t68=15
d=16  :before=15/1|after=25/1|frames=t0=15,t1=25,t3=25,t8=25,t28=25,t68=25
d=32  :before=15/1|after=25/1|frames=t0=15,t1=25,t3=25,t8=25,t28=25,t68=25
d=64  :before=15/1|after=28/1|frames=t0=15,t1=28,t3=28,t8=28,t28=28,t68=28
d=96  :before=15/1|after=28/1|frames=t0=15,t1=28,t3=28,t8=28,t28=28,t68=28
d=128 :before=15/1|after=18/0|frames=t0=5,t1=18,t3=18,t8=18,t28=18,t68=18
d=160 :before=15/1|after=0/0 |frames=t0=0,t1=0,t3=0,t8=0,t28=0,t68=0
d=320 :before=15/1|after=0/0 |frames=t0=0,t1=0,t3=0,t8=0,t28=0,t68=0
d=640 :before=15/1|after=0/0 |frames=t0=0,t1=0,t3=0,t8=0,t28=0,t68=0
notReleased=4,16,32,64,96
notAnchored=none
shortestReleasingDistance=128
```

| 迁移距离 | 假人所在区块（环 0） | 窗口格数 | 判定 |
| ---: | --- | ---: | --- |
| 4 | 加载 | 15 | 不释放（同区块内） |
| 16 / 32 | 加载 | 25 | 不释放 |
| 64 / 96 | 加载 | 28 | 不释放 |
| **128** | **已释放** | 18 | **阈值所在档**（8 区块） |
| 160 / 320 / 640 | 已释放 | 0 | 完全释放 |

**`notAnchored=none` 是本表可信的前提**：九档各自设完加载中心后 `before` 全部
是 `15/1`，说明每档起点都干净、都真的加载了。若某档 `before` 为 0，那一档的
`after=0` 就分不清是「释放了」还是「从没加载」。

**阈值落在 96~128 格（6~8 区块）之间**，与「命令区内移动扩张约 96~128 格」
（`chunkcircle:move-away-expansion`）的边界同量级，但**两者不是同一件事**——
那条测的是实体在命令区内走动，这条测的是迁加载中心。**是否同一机理未查明**。

### MG3：清加载中心与移除实体（与既有结论一致）

```
clearResult=returned|readAfterClear=undefined
afterClearFrames=t0=0,t1=0,t6=0,t26=0,t66=0|afterClearCount=0|afterClearBotChunk=false
removeResult=returned|afterRemoveFrames=t0=0,t1=0,t6=0,t26=0|afterRemoveCount=0
```

在上一步（+40 区块）已归零的前提下，清加载中心与移除实体都保持 0，无回升——
与 `park-then-clear` 的 `clearReloads=false` 同向。

### 本段未覆盖

| 问题 | 状态 |
| --- | --- |
| 迁到**另一个维度**能否释放（实现 `PARK_POINT` 是主世界 `(0,0,0)`） | **本段未测**。本段只做同维度。**现状（2026-12-09）**：规格已按「换维度同样释放旧维度加载」作为已成立事实写入（`openspec/changes/unify-position-events-and-chunk-follow` 的 `fakeplayer-chunk-loading` 规格「换维度释放旧维度」场景），理由与证据级别见 `simulated-player-chunk-loading.md` 的「换维度释放旧维度加载」一节；**真机用例尚待本轮执行**，本行仍保留「无直接读数」这一事实 |
| 迁到主世界 `(0,0,0)` 这一具体取址 | **未测** |
| 释放阈值 96~128 格之间的精确边界 | **未细化**。只知 96 不释放、128 释放，未在中间插点 |
| 阈值与「移动扩张 96~128 格」是否同一机理 | **未查明** |
| 创造+飞行下测得的阈值，生存模式是否相同 | **未测**（本段全部在创造模式） |

### MG5（关键）：直接清重生点**不**卸载，且 24 格一字不动 637 刻

**查证时间**：2026-12-08 20:11（`fp:test` 高空 `y=250`，build `1206-145657`）。
**探针**：`chunklife:clear-to-undefined`。

**这条在全新场地上复核了旧结论**（`chunklife:clear-anchor` 说「只清读数不释放
加载，319 刻不掉」），并把它推得更强：**637 刻（约 32 秒）仍一字不动**。

```
origin=119048,250,119048
placement=spawn=ok|baseline=0
flight=creative=ok|fly=ok|isFlying=true

# 基线：未设重生点
baselineCount=0 | baselineBotChunk=false

# 阳性对照：设重生点到脚下
anchorSelf=returned | anchorPoint=119048,250,119048
anchoredCount=24 | anchoredBotChunk=true
anchoredGrid=0000000000000/0000000000000/0000010000000/0000110000000/
             0001111100000/0011111100000/0000111100000/0000011100000/
             0000011100000/0000000000000/.../0000000000000

# ★ 直接清（不迁移）
clearResult=returned | readAfterClear=undefined
frames=t0=24,t1=24,t3=24,t8=24,t18=24,t38=24,t78=24,t158=24,t318=24,t637=24
afterClearCount=24 | afterClearBotChunk=true
afterClearGrid 与 anchoredGrid **逐行相同**
botAfterClear=valid=true

# 移除实体
removeResult=returned | afterRemoveFrames=t0=24,t1=0,t6=0,t26=0
afterRemoveCount=0

controlLoaded=true | anchorReadCleared=true
clearUnloads=false | residualHeldByEntity=true
```

| 阶段 | 周围格数 | 假人所在区块 | 说明 |
| --- | ---: | --- | --- |
| 未设重生点（基线） | 0 | 不加载 | 实体本身不加载 |
| 设重生点到脚下 | **24** | 加载 | 阳性对照成立 |
| **直接 `setSpawnPoint(undefined)`** | **24**（637 刻不变） | **加载** | **读数变 undefined，加载一格没动** |
| 移除实体 | **0**（1 刻内） | — | 加载由实体撑着 |

**四条结论**：

1. **`clearUnloads=false`**：清重生点**不能**卸载。`readAfterClear=undefined`
   只说明 API 层读数被清了，引擎侧的加载中心状态没动——**「清掉了」与
   「释放了」是两件不同的事**。
2. **637 刻一字不动，网格与清之前逐行相同**：这不是「还在卸载」的中间态，
   是冻结态。旧结论的 319 刻窗口在这里延长到 637 刻（约 32 秒），仍未释放。
3. **加载由实体撑着**：移除实体后 `t1=0` 归零（1 刻内）。所以「清」之后那 24 格
   的维持者既不是加载中心读数（已 undefined），也不是命令区（本用例不建区），
   只能是**实体本身**。
4. **这次是 24 格而非旧结论的 15 格**：本用例的加载中心设在
   `119048,250,119048`，形状见 `anchoredGrid`——**不规则、偏左上**，不是旧场地
   那种居中的 5×3。说明加载格数与形状**随场地与坐标变化**，不是一个固定值。
   「15 格」不该被当作常量引用。

**对实现的落点**：`releaseChunkLoad` 的「先迁原点 → 再清」两步**必要性成立**。
只清不迁会让加载永久冻结在原位置（637 刻证据），且实体下线前一直占着。
若将来有人想「用清代替迁移」简化释放路径，这条就是反证。

### MG4（关键）：**别的假人**的重生点指向我，我的区块会被加载

**查证时间**：2026-12-08 19:55 / 20:00（两轮）。**探针**：`chunklife:other-bot-anchor`。

**这条推翻了从 `chunkprobe:spawnpoint-other-chunk` 外推的结论**。那条测的是
「同一个假人把自己的重生点指向别处」→ 自己那片不加载；本条测的是
「**别人的**重生点落到我身上」→ **我这片被加载了**。两者不是同一件事。

**场地**：A 在 `118408,250,118408`，B 在 `121608,250,121608`，相距 **3200 格**
（200 区块）；两只都创造 + `fly()` 悬停；生成不借加载（两边 `baseline=0`）。

```
originA=118408,250,118408 | originB=121608,250,121608 | distanceAB=3200
flightA=creative=ok|fly=ok|isFlying=true | flightB=同上
baselineCount=0 | baselineBotChunk=false

# 阳性对照一：A 自己的加载中心
anchorSelfA=returned | anchoredCount=15 | anchoredBotChunk=true
anchoredGrid=0000000000000/.../0000011100000/0000011100000/0000011100000/
             0000011100000/0000011100000/.../0000000000000

# 阳性对照二：A 自己的加载中心迁到 160 格外 → A 归零
aMovedAway=returned | afterAMovedFrames=t0=0,t1=0,t3=0,t8=0,t28=0,t68=0
afterAMovedCount=0 | afterAMovedBotChunk=false

# ★ 核心：B 的重生点设到 A 的坐标
bToA=returned | afterBToAFrames=t0=0,t1=28,t3=28,t8=28,t28=28,t68=28
afterBToACount=28 | afterBToABotChunk=true
afterBToAGrid=0000000000000/.../0000011111000/0000011111100/0000011111100/
              0000011111100/0000011111000/.../0000000000000

# B 移到 160 格外
bToFar=returned | afterBToFarFrames=t0=8,t1=8,...,t68=8,t148=8,t308=8
afterBToFarCount=8 | afterBToFarBotChunk=false
afterBToFarGrid=0000000000000/.../0000000001000/0000000001100/0000000001100/
                0000000001100/0000000001000/.../0000000000000

# B 移回 A
bBackToA=returned | afterBBackFrames=t0=8,t1=8,t3=28,t8=28,t28=28,t68=28
afterBBackCount=28 | afterBBackBotChunk=true

# B 下线
removeB=returned | afterBRemoveFrames=t0=28,t1=8,t3=8,...,t68=8,t148=8,t308=8
afterBRemoveCount=8 | afterBRemoveBotChunk=false
afterBRemoveGrid 与 afterBToFarGrid 逐格相同

# 收尾：移除 A 实体
afterARemoveFrames=t0=8,t1=0,t21=0 | afterARemoveCount=0

controlLoaded=true | controlReleased=true
otherBotLoadsA=true | bMovingAwayUnloadsA=true
bBackReloadsA=true | bOfflineUnloadsA=true
```

**四个数据点**：

| 状态 | A 周围格数 | A 所在区块 | 说明 |
| --- | ---: | --- | --- |
| A 无加载中心（基线） | 0 | 不加载 | 实体本身不加载 |
| A 自己的加载中心在脚下 | **15** | 加载 | 形状**居中**（中心 3 列） |
| A 的加载中心迁到 160 格外 | 0 | 不加载 | 释放 |
| **B 的重生点指向 A 的坐标** | **28** | **加载** | 形状**偏右下**，中心不在 A 的区块上 |
| B 移到 160 格外 | **8**（308 刻不变） | 不加载 | 稳定残留，非中间态 |
| B 移回 A | 28 | 加载 | **可重复** |
| B 下线 | **8**（308 刻不变） | 不加载 | 与上一步的 8 格逐格相同 |
| 移除 A 实体 | **0** | — | 8 格由 A 自己的实体撑着 |

**两条结论，一条推翻一条新发现**：

1. **推翻**：「别人的重生点指向我的坐标，不会加载我的区块」。实测**会**，
   一刻内出现 28 格。因此「给 B 设重生点」这个动作会顺手把 A 那片拉起来。
2. **新发现**：**28 格与 15 格的形状不同**。A 自己设时形状居中（加载范围以 A 的
   区块为中心），B 设时形状偏右下（加载范围以 **B 的重生点坐标所指区块**为中心，
   A 只是被覆盖）。这说明两种加载的**中心不同**，不是同一机理的强弱差异。
3. **新暴露的未决问题**：B 移走后留下的 8 格**不随 B 消失**（308 刻不变），
   直到移除 **A 自己的实体**才归零。即这 8 格由 A 的实体撑着。这与既有结论
   「假人实体本身不加载区块」冲突——差别在于既有结论测的是「从没设过加载中心」
   的全新实体，而这里是「**曾设过、之后被迁走**」的实体。**机理未查明**。

## 组 chatlen（脚本多行消息的长度边界）

**查证时间**：2026-12-08 13:40。**探针源**：`mods/probe/src/groups/chatlen.js`。
**触发**：`/scriptevent fp:probe chatlen`。

**为什么单独一组**：2026-12-08 13:35 实测 `tellraw` 命令在 1402 字节 / 26 行时
**导致游戏进程退出**（发送与 shutdown 同一秒）。但正式功能走的是脚本
`player.sendMessage`，两条路径不同。本组回答「脚本路径到底能发多长」。

**结论与设计含义见** `chat-text-rendering.md` 第二节。本节只留原始输出。

### CH1：1→512 行逐档翻倍，10 档全部成功

探针设计：每档发送**前**先写 `chatlen|try|`，发送**后**写 `chatlen|ok|`。
若某档崩溃，只有 `try` 没有 `ok` 的那档就是凶手——这是崩溃时唯一可用的证据。

```
chatlen|env|player=凯|online=1
chatlen|try|label=n1|lines=1|chars=20
chatlen|ok|label=n1|lines=1|chars=20
chatlen|try|label=n2|lines=2|chars=41
chatlen|ok|label=n2|lines=2|chars=41
chatlen|try|label=n4|lines=4|chars=83
chatlen|ok|label=n4|lines=4|chars=83
chatlen|try|label=n8|lines=8|chars=167
chatlen|ok|label=n8|lines=8|chars=167
chatlen|try|label=n16|lines=16|chars=342
chatlen|ok|label=n16|lines=16|chars=342
chatlen|try|label=n32|lines=32|chars=694
chatlen|ok|label=n32|lines=32|chars=694
chatlen|try|label=n64|lines=64|chars=1398
chatlen|ok|label=n64|lines=64|chars=1398
chatlen|try|label=n128|lines=128|chars=2864
chatlen|ok|label=n128|lines=128|chars=2864
chatlen|try|label=n256|lines=256|chars=5936
chatlen|ok|label=n256|lines=256|chars=5936
chatlen|try|label=n512|lines=512|chars=12080
chatlen|ok|label=n512|lines=512|chars=12080
chatlen|try|label=single26|lines=26|chars=562
chatlen|ok|label=single26|lines=26|chars=562
```

| 档位 | 行数 | 字符 | 结果 |
| --- | ---: | ---: | --- |
| n1 | 1 | 20 | ok |
| n2 | 2 | 41 | ok |
| n4 | 4 | 83 | ok |
| n8 | 8 | 167 | ok |
| n16 | 16 | 342 | ok |
| n32 | 32 | 694 | ok |
| n64 | 64 | 1398 | ok |
| n128 | 128 | 2864 | ok |
| n256 | 256 | 5936 | ok |
| **n512** | **512** | **12080** | **ok** |
| single26 | 26 | 562 | ok |

**抛错 0 次，游戏未退出。** 关键对照：`n64` 的 1398 字符与崩溃的 `tellraw`
（1402 字节）几乎同量级，脚本路径完全正常——说明之前的退出是**命令路径
特有的问题**，与「多行」或「长文本」本身无关。

### CH2：`filter` 未生效，`single` 用例跑了整条 ladder

```
13:40:35[Scripting][warning]-FP_PROBE|chatlen|begin|filter=single
13:40:35 ... 之后依次输出 n1 → n512 → single26
```

`probeFilter()` 返回 `"single"`，但 `single` 用例用 `/(\d+)/` 从筛选词里取行数，
`"single"` 不含数字故回退默认 26。同时 `ladder` 用例没有按 filter 跳过自己。
**副作用是一次执行测完全部档位**，比逐档跑更高效；但单条筛选能力实际不可用，
要单独跑某档需修筛选逻辑。

### 命令路径的崩溃记录（非本组，作对照）

```
13:34:54  基线 latestSeq=126
13:35:00  tellraw @s（26 行 / 1402 字节正文 / 1465 字节命令）→ ok:true
13:35:00  FP_PROBE|reload|subscription|event=shutdown      ← 同一秒
13:35:16  [假人框架] 初始化完成（world-load）              ← 自动重载恢复
```

`crash_logs/` 无对应时段 dump（最新一份 12:24），是进程重启/重进世界，
不是原生崩溃。**触发阈值未精确到字节**：只知 52 字节安全、1402 字节崩。

## 组 inheritunload（继承层的卸载：等待时长、迁移加载中心）

**查证时间**：2026-12-08。**探针源**：`mods/probe/src/groups/inheritunload.js`。
**触发**：`/scriptevent fp:probe inheritunload:<用例名>`。

**为什么单独一组**：既有记录里「建后卸载收敛为 57 个被 tick 区块」这句话
从未在「确认 81 格加载完毕」的前提下复测过，且与「移除实体后 1 刻内归零」
的关系不清楚。本组用**逐刻轮询到满格**代替固定等待时长，并首次把
「设置加载中心 → 建区 → 等满 → 删区 → 确认稳定 → 迁移加载中心」全流程串起来。

**结论与实现落点见** `simulated-player-chunk-loading.md` 的「卸载继承 57 区」一节。

### IU1：等满 81 格再删区 → 完全释放

```
baseline=0 | addResult=successCount=1
loadFrames=0,81 | scanCounts=81,81,81,81,30 | loadTicks=4 | loadedFull=true | loadedCount=81
loadedShape=█████████/█████████/█████████/█████████/█████████/█████████/█████████/█████████/█████████
removeResult=successCount=1
afterFrames=t1=0 | finalCount=0 | released=true | residual=0
```

**加载只需 4 刻**。卸载后 `t1` 归零。

`scanCounts` 是「增量扫描优化」的证据：已确认加载的格子不再重扫，
最后一轮只查了 30 个点（已确认 51 格跳过）。

### IU2：建区后立即删区 → 残留 0（无假人参与）

```
baseline=0 | addResult=successCount=1 | removeResult=successCount=1
frames=t0=0,t1=0,t3=0,t8=0,t18=0,t38=0,t78=0,t158=0
finalCount=0 | residual=0
```

### IU3：等待时长扫描（0/1/2/4/8/16/32/50 刻）→ 全部残留 0

```
w0:base=0,before=0,residual=0 || w1:base=0,before=0,residual=0
|| w2:base=0,before=0,residual=0 || w4:base=0,before=81,residual=0
|| w8:base=0,before=81,residual=0 || w16:base=0,before=81,residual=0
|| w32:base=0,before=81,residual=0 || w50:base=0,before=81,residual=0
```

**两处关键读数**：

- `w0/w1/w2` 时 `before=0`，`w4` 起 `before=81` → **加载在第 4 刻才全部可见**
- **所有档位 `residual` 都是 0** → 没有假人参与时，删区后一格不留

这条否证了「建后删区就能留下 57」的简化理解：**57 必须有假人加载中心参与**。
IU3 的 0 与 IU4 的 57 是同一操作在不同前提下的两个结果，前提就是加载中心。

### IU4：完整流程（设置加载中心 → 建区 → 等满 → 删区 → 迁移加载中心）→ 57 释放

```
paveAdd=successCount=1 | paveRemove=successCount=1 | pavedCount=16
paveCleanFrames=t0=1,t1=0,t3=0,t8=0,t18=0,t38=0,t78=0 | baseline=0
spawnResult=ok | anchorResult=returned | botStable=ok | botPos=134008,120,134008
anchorOnly=19
addResult=successCount=1 | loadTicks=3 | loadedFull=true | loadedCount=81
removeResult=successCount=1
residualFrames=t0=81,t1=81,t3=57,t8=57,t18=57,t38=57,t78=57 | residualCount=57
inheritShape=▒▒▒███▒▒▒/▒▒█████▒▒/▒███████▒/█████████/█████████/█████████/▒███████▒/▒▒█████▒▒/▒▒▒███▒▒▒
stableFrames=t0=57,t20=57,t60=57,t120=57 | stableCount=57
migrateResult=returned
afterMigrateFrames=t0=0,t2=0,t7=0,t17=0,t37=0,t77=0,t157=0 | afterMigrate=0
clearResult=returned | afterClear=0
afterRemoveEntityFrames=t0=0,t1=0,t6=0,t26=0 | afterRemoveEntity=0
anchorMigrationUnloads=true | migrateDelta=57
```

**这是「卸载继承 57 区」的决定性记录**：迁移重生加载中心后 57 格在 `t0` 全部释放。

**三处方法论陷阱**（每条都曾让结论反转，详见 research 文档）：

1. 跳过「设置加载中心」→ 测成纯命令区残留，恒为 0
2. 假人不在测量点（`spawnFakePlayer` 原本只接受名字，生成在分区原点）→ `anchorOnly=0` 是位置错配
3. 铺地跳过「借加载」→ `setblock` 静默失败，假人坠落

## 组 tickprobe（零方块占用 ticking 判定的候选路径）

**查证时间**：2026-12-08。**探针源**：`mods/probe/src/groups/tickprobe.js`。
**触发**：`/scriptevent fp:probe tickprobe:<用例名>`。

**为什么单独一组**：熔炉法占 1 个方块、红石法占 3 个。若要在玩家正在玩的世界里
测量，「放方块」本身就是污染源。本组逐条实测三条「不占方块」的候选路径。

**结论见** `simulated-player-chunk-loading.md` 的「有没有零方块占用的判定法」一节。

### TP1：`Effect.duration` 恒定，不递减

```
pavedCount=16 | addResult=returned
readings=t0=600,+1=600,+5=600,+20=600,+40=600
firstDuration=600 | lastDuration=600
durationDecreases=false | usableForTickDetection=false
```

600 刻的 `speed` 效果在 40 刻内读数完全不变。**返回的是初始总时长，不是剩余刻数。**

### TP2：加强验证——效果到期后仍在，排除「区块没 tick」的混淆

```
addResult=returned
immediateDuration=40 | at20Duration=40 | at60Duration=40
effectExpiredAt60=false | durationConstant=true
```

**这条比 TP1 更关键**：40 刻（2 秒）的效果在 60 刻后**依然存在**，说明时间没有在该实体上推进。
两种解释（duration 是总时长 / 区块没 tick）都指向不可用，但读数必须分开记，否则下次会重复踩。

### TP3：实体重力下落不可用

```
startY=140.0 | endY=140.0
ys=t0=140.0,+2=140.0,+5=140.0,+10=140.0,+20=140.0
fell=false
```

模拟玩家在虚空维度**不受重力**，y 恒定。实体法不能靠模拟玩家实现。

### TP4：`tickingAreaManager` 可用，但不能查任意坐标

```
hasManager=yes(chunkCount=4,maxChunkCount=300)
existingAreas=1 | create=resolved | isFullyLoaded=true,chunks=1
managerAvailable=true | canQueryArbitraryPoint=no
```

`maxChunkCount=300`。`createTickingArea` 返回时区已就绪。

**注意 `chunkCount=4` 的来源**：那是测试平台自己的 `fp:test_platform` 区，不是泄漏
（见 TP5）。

### TP5：manager 状态诊断，确认辅助区无泄漏

```
chunkCount=4 || maxChunkCount=300 || usage=4/300
areaCount=1 || areas=fp:test_platform(4ch,ready) || helperAreas=0 || leaked=false
```

`helperAreas=0` 证明 `paveGroundViaHelperArea` 的「借—还」成对执行，没有留下孤儿区。
这条诊断的价值在于：**manager 的区可枚举**，泄漏能被直接看见，不必靠猜。

## 组 inheritunload 补充：manager 建区也留下 57 格

**探针**：`inheritunload:manager-inherit`。对照 `chunkcircle:inherit` 的命令版。

```
pavedCount=16 | paveCleanFrames=t0=1,t1=0,t3=0,t8=0,t18=0,t38=0,t78=0 | baseline=0
spawnResult=ok | anchorResult=returned | botStable=ok | anchorOnly=19
acquireOk=true | acquireReason= | loadTicks=0 | loadedFull=true | loadedCount=81
loadedShape=█████████/█████████/█████████/█████████/█████████/█████████/█████████/█████████/█████████
releaseOk=true
residualFrames=t0=81,t1=81,t3=57,t8=57,t18=57,t38=57,t78=57,t158=57
residualCount=57
residualShape=▒▒▒███▒▒▒/▒▒█████▒▒/▒███████▒/█████████/█████████/█████████/▒███████▒/▒▒█████▒▒/▒▒▒███▒▒▒
stableFrames=t0=57,t20=57,t60=57,t120=57 | stableCount=57
managerLeavesInherit=true | managerResidual=57 | commandBaseline=57
```

**两条关键读数**：

- `residualCount=57`、`residualShape` 与命令版**逐行相同** → 继承层与建区方式无关
- `loadTicks=0` → manager 的 `createTickingArea` 返回时 81 格**已全部加载**，
  而命令版需要 `loadTicks=3`

## 组 simitem（假人怎么使用物品：药水、鱼竿、三叉戟、雪球、风弹等）

**查证时间**：2026-12-08 21:50–23:53（含复核）。**证据级别**：真机实测（`fp:test` 维度常加载平台，游戏内 `/scriptevent fp:probe simitem`）。

**测什么**：`SimulatedPlayer`（假人）到底能不能被脚本驱动「使用物品」，以及各类可使用的道具用起来会发生什么。覆盖 **57 条用例**、11 类物品（雪球/鸡蛋/风弹/末影珍珠/喷溅药水/饮用型药水/弓/三叉戟/鱼竿/打火石/普通方块），其中 **6 条专测「两阶段」行为**（SI17–SI19）、**9 条复核传参与消耗语义**（SI20）。

**场地与约束**（每条都对应一个会让结论反转的干扰）：

| 约束 | 取值 | 不这么做会怎样 |
| --- | --- | --- |
| 假人数量 | **整组只生成 1 个**（`beforeAll` 生成，用例间复位） | 连续生成/销毁模拟玩家在真机上会崩游戏（已复现两次） |
| 投掷朝向 | 朝平台中心 | 平台常加载区只有 32×32，朝区外投掷物在未加载区块消失 → 误判「没生成」 |
| 「是否生成」主判据 | `entitySpawn` 事件 | 事件在生成那一刻派发，不依赖区块是否仍加载；`getEntities` 只作辅助 |
| 采样方式 | 阶梯曲线 `t0/t1/t3/t7/t15/t31` | 单点读数分不清「没生成」与「已清理」 |
| 假人模式 | 夹具硬编码 `Survival` | 末影珍珠落地扣血 + 传送会污染后续位置读数，故每条都记 `pos`/`health` |

### SI1：P73 的外推不成立——`useItem` 可被脚本驱动，且 `itemUse` 确实派发

这是本组最重要的结论，直接推翻既有「未验证项」。

```
interactRet=false | interactEventCount=0 | give=ok | useRet=ret=true | useEvents=1
conclusion=interactWithEntity 不可用但 useItem 可调用——P73 的外推不成立
```

```
ret=ret=true | itemUseBefore=1 | itemUseAfter=1 | itemStartUse=0 | entitySpawn=1
spawnTypes=minecraft:snowball | snowballs=1
eventsSample=2586731|itemUseBefore|item=minecraft:snowball;src=fp_test_simitem;cancelWritable=yes
           ~ 2586731|entitySpawn|type=minecraft:snowball;cause=Spawned
           ~ 2586731|itemUseAfter|item=minecraft:snowball;src=fp_test_simitem
conclusion=模拟玩家 useItem 会派发 itemUse——既有「无法实测」的未验证项已被推翻
```

**结论**：

1. `interactWithEntity` 恒 `false`（复现 P73），但**同一假人**调 `useItem` 返回 `true` 并真的投出雪球。两者不可互相外推。
2. 模拟玩家触发时，`itemUse` 的 **before 与 after 都派发**，且**同刻**（同一 tick 2586731），与真人触发（IU1）行为一致。
3. `before` 回调里 `event.cancel` **可写**（`cancelWritable=yes`）。
4. `source` 的 `name` 是 `fp_test_simitem`——**模拟玩家与真人在事件里可区分**（虽然 `sourceType` 都是 `minecraft:player`，见 IU3）。

**意义**：`isSimulatedPlayer` 不再是唯一防线；「假人使用物品」这条链路可以用脚本完整驱动与测试。

> ## ⚠️ SI2 / SI3 / SI5 三条结论已作废（2026-12-08 23:19 实测推翻）
>
> **根因：传参数量与槽内数量不一致。** 三条读数全部用 `new ItemStack(typeId, n)`
> 传参，而槽里放的是另一个数量的同一物品（典型：槽里 8 个、传入 1 个）。
>
> 实测（`simitem:passby-onblock`，槽内固定 8 个石头、目标实心、只放 1 个方块，
> 只改传参方式）：
>
> | 档 | 传的东西 | 数量 | 放之前 | 放之后 | 结论 |
> | --- | --- | --- | --- | --- | --- |
> | A | `new ItemStack(stone, 1)` | 1 | x8 | **empty** | 数量不匹配 → 整叠被覆盖（先前的错误写法） |
> | B | `new ItemStack(stone, 8)` | 8 | x8 | **x7** | 数量对齐 → 正常扣 1 |
> | C | `container.getItem(0)` | 8 | x8 | **x7** | 快照 → 正常扣 1 |
> | D | `container.getSlot(0)` | 8 | x8 | x8 | **抛错**：`InvalidArgumentError`，不接受 `ContainerSlot` |
> | E | `getItem(0).clone()` | 8 | x8 | **x7** | 克隆 → 正常扣 1 |
>
> **机制**：引擎用传入的那份物品堆回写玩家手持槽位。传 1 个而槽里 8 个时，
> 槽位被覆盖成 1 个再被消耗，于是读成 `empty`——**物品不是被吞了，是被我的传参覆盖了**。
>
> **正确用法**：传 `container.getItem(slot)`（或它的 `clone()`），**且数量必须与
> 槽内一致**；`container.getSlot(slot)` 返回的 `ContainerSlot` 不被接受。
>
> **游戏模式已复核**（`recheck-gamemode`）：`modeBefore=Survival`、
> `modeAfterCreative=Creative`、`modeRestored=Survival`——假人确实是**生存模式**。
> 且 `consume-creative-vs-survival` 实测：**生存扣 1（x8→x7）、创造不扣（x8→x8）**，
> 完全符合游戏逻辑。
>
> `useItem` 的同类复核（`passby-useitem`）：A/B/C 三档都**不消耗、都投出雪球**，
> 与 JSDoc「Does not consume the item」一致；D 档同样抛错。
>
> 下方三条保留原文以留痕，**不要再引用为结论**。

### SI2：（部分作废）四个物品方法对同一物品行为不同，且消耗语义不一致

同一件雪球依次跑四个方法（`method-matrix-snowball`）：

```
method=useItem;ret=true;amount=snowballx4->snowballx4;entities=0->1;events=3;verdict=D-consistent
method=useItemInSlot;ret=true;amount=snowballx4->snowballx3;entities=0->1;events=3;verdict=D-consistent
method=useItemOnBlock;ret=true;amount=snowballx4->snowballx4;entities=0->0;events=0;verdict=B-no-world-change
method=useItemInSlotOnBlock;ret=true;amount=snowballx4->snowballx4;entities=0->0;events=0;verdict=B-no-world-change
```

**结论**：

| 方法 | 投出实体 | 扣物品 | 事件 | 对投掷物的适用性 |
| --- | --- | --- | --- | --- |
| `useItem(stack)` | 是 | **否** | 3 条 | 可用，且**不消耗**（与 JSDoc 一致） |
| `useItemInSlot(0)` | 是 | **是**（-1） | 3 条 | 可用，**会消耗** |
| `useItemOnBlock(...)` | 否 | 否 | 0 | 对投掷物**空转**（返回 true 但无任何变化） |
| `useItemInSlotOnBlock(...)` | 否 | 否 | 0 | 同上 |

**「返回 true」不等于「使用成功」**：两个 `OnBlock` 版本对投掷物返回 `true` 却什么都不做。类型声明没有定义 `true` 的充要条件（`useItem` 连 `@returns` 段都没有），只能靠实测。

### SI3：（已作废）`useItemOnBlock` 放置方块会**整叠吞掉物品**，`useItemInSlotOnBlock` 只扣 1

这是本组发现的最危险契约。同一件石头（8 个）经两个入口各放一次：

```
# useItemOnBlock
amountBefore=minecraft:stonex8 | amountAfter=absent | diff=0,1,0:minecraft:air->minecraft:stone
itemStartUseOn=1 | itemStopUseOn=1 | itemUseAfter=0

# useItemInSlotOnBlock
amountBefore=minecraft:stonex8 | amountAfter=minecraft:stonex7 | diff=0,1,0:minecraft:air->minecraft:stone
itemStartUseOn=1 | itemStopUseOn=1 | itemUseAfter=0
```

**结论**：

- `useItemOnBlock` 传的是**新建的 `ItemStack` 副本**，引擎放置方块后把**整个槽位的物品清空**（`amountAfter=absent`），而不是扣 1。**8 个石头放 1 个方块，剩下 7 个凭空消失。**
- `useItemInSlotOnBlock` 传槽位号，只扣 1（8→7），行为符合预期。
- 两者都**不派发 `itemUse`**，但派发 `itemStartUseOn` / `itemStopUseOn`（各 1 条），`blockFace=Up` 正确。
- `itemStopUseOn` 的 `itemStack` 在 `useItemOnBlock` 那次是 `empty`（因为整叠已被清空），在 `useItemInSlotOnBlock` 那次是 `minecraft:stone`。

**实现含义**：假人放置方块**必须用 `useItemInSlotOnBlock`**，用 `useItemOnBlock` 会丢物品。

### SI4：`useItemInSlot` 只对快捷栏 0–8 生效，且会自动切换选中槽

| 用例 | 槽位 | 选中前→后 | 返回 | 实体 | 扣物品 |
| --- | --- | --- | --- | --- | --- |
| `slot-selected` | 0（快捷栏内已选中） | 0→0 | `true` | 1 | -1 |
| `slot-hotbar-not-selected` | 3（快捷栏内未选中） | **0→3** | `true` | 1 | -1 |
| `slot-inventory-not-selected` | 9（背包区） | 0→0 | **`false`** | 0 | 不变 |

**结论**：

1. `useItemInSlot` **会自己把 `selectedSlotIndex` 切到目标槽**（槽 3 那次选中态从 0 变成 3）。因此「未选中也能用」成立，但**用完选中态被改了**——后续依赖选中槽的逻辑会受影响。
2. **槽 9（快捷栏外）返回 `false`，不投出、不扣物品**。玩家容器 36 槽中只有前 9 个（快捷栏）能被 `useItemInSlot` 使用。
3. 空槽与越界槽位都**返回 `false`，不抛错**：`emptySlot=ret=false`、`slot99=ret=false`、`slotMinus1=ret=false`。该入口不做参数校验，也不报错。

### SI5：（部分作废）`useItem` 不要求物品在背包里，也不区分传的是哪一份副本

```
# 背包清空后直接传新建的 ItemStack
amountBefore=absent | amountAfter=absent | ret=ret=true | snowballsAfter=1 | itemUseEvents=1
meaning=useItem 可凭空使用：不要求物品在背包里
```

```
# 三种传法（新建副本 / 背包里那一件 / clone）
newStack=ret=true;entities=0->1;amount=snowballx8
bagStack=ret=true;entities=1->1;amount=snowballx8
clone=ret=true;entities=1->1;amount=snowballx8
```

**结论**：`useItem` **只看 `typeId`**，不要求物品真的在背包里，也不要求传的是背包里那一件。配合 SI2 的「不消耗」，它的语义是「按这个物品类型执行一次使用动作」，与背包无关。

> ⚠️ **2026-12-08 复核补充**：`passby-useitem` 实测四档（`new(1)` / `new(8)` / `getItem`）都**不消耗且都能投出**，因此「不消耗」这条成立。但 `getSlot()` 返回的 `ContainerSlot` 会**抛 `InvalidArgumentError`**，不能当 `ItemStack` 传。对 `useItemOnBlock` 这类会改动世界的入口，**传参数量必须与槽内数量一致**，否则整叠会被覆盖（见上方作废说明）。

### SI6：单次触发类物品全部可用（雪球/鸡蛋/风弹/末影珍珠）

四条投掷用例读数一致，只有投掷物类型与存活时长不同：

```
# 雪球
ret=true | amountAfter=snowballx8（未扣） | curve=t0=1,t1=1,t3=1,t7=1,t15=1,t31=0
entitySpawn=1 | spawnTypes=minecraft:snowball | itemUseBefore=1 | itemUseAfter=1

# 风弹
curve=t0=1,t1=1,t3=1,t7=1,t15=0,t31=0 | spawnTypes=minecraft:wind_charge_projectile

# 末影珍珠
curve=t0=1,t1=1,t3=1,t7=1,t15=1,t31=0 | healthBefore=20 | healthAfter=20
posBefore=-11.50,64.00,-11.50 | posAfter=-11.50,64.00,-11.50

# 鸡蛋（唯一 cause 不是 Spawned 的）
curve=t0=1,t1=1,t3=1,t7=1,t15=1,t31=0 | spawnTypes=minecraft:egg | cause=Event
```

**结论**：

1. 四类投掷物**全部能投出**，`useItem` 返回 `true`、`entitySpawn` 各 1 条、`itemUse` 前后各 1 条。
2. **投掷物都在约 31 刻内消失**（`t31=0`），风弹最快（`t15=0`）。这是判读陷阱的来源：只在 t31 之后采样的用例会误判「没生成」。
3. **末影珍珠没有传送假人**：`posBefore` 与 `posAfter` 完全相同，生命值也没掉（20→20）。观察窗口 31 刻内珍珠还在飞（`t15=1`），尚未命中。**「珍珠能投出」成立，但「投出后会传送」本次未观测到**——需要更长窗口或更近的落点。
4. **鸡蛋的 `cause` 是 `Event`**，其余是 `Spawned`。`cause` 不能一律当 `Spawned` 用。

### SI7：冷却生效，且第二次调用返回 `false` 是设计行为

```
item=minecraft:ender_pearl;first=ret=true;second=ret=false;cooldownRead=0
item=minecraft:wind_charge;first=ret=true;second=ret=false;cooldownRead=0
```

**结论**：间隔 1 刻连调两次，第二次恒返回 `false`。`useItem` 的 remarks 明写「Returns false if the item is on cooldown」，因此**`false` 是正确行为，不是失败**。

**注意**：`getItemCooldown(typeId)` 两次都读到 **0**——用物品 id 当冷却类别查不到（原版的冷却类别名与物品 id 未必相同，如风弹是 `wind_charge` 类别）。**不能用 `getItemCooldown(物品id)` 判断是否在冷却**。

### SI8：`useItemOnBlock` 的 `direction` 真的决定落点

```
dir=Up;ret=true;diff=0,1,0:minecraft:air->minecraft:stone
dir=North;ret=true;diff=0,0,-1:minecraft:air->minecraft:stone
```

**结论**：`direction` 不是装饰参数，`Up` 落在目标上方 `+1y`，`North` 落在 `-1z`。类型声明只说「Direction to place the specified item within」，没给坐标系，靠实测确定。

**附带**：`block-place-into-occupied` 把目标上方堵成基岩后再放，`amountAfter` 不变、`diff=none`、返回 `true`——**没有观测到「扣物品但无变化」的危险契约**（这条是干净的空转）。

### SI9：弓需要箭；无箭时 `stopUsingItem()` 返回 `undefined`（从未进入使用状态）

| 用例 | 有箭 | `itemStartUse` | `stopUsingItem()` | 箭实体 | `itemReleaseUse` |
| --- | --- | --- | --- | --- | --- |
| `bow-with-arrows` | 是 | 1（`useDuration=72000`） | 返回 ItemStack | **1** | 1（`useDuration=71978`） |
| `bow-without-arrows` | 否 | **0** | **`undefined`** | 0 | 0 |
| `bow-charge-too-short`（等 2 刻） | 是 | 1 | 返回 ItemStack | **1** | 1（`useDuration=71996`） |

**结论**：

1. **「弓能用」与「弓能射」是两件事**：有箭才进入使用状态；无箭时 `itemStartUse` 不派发、`stopUsingItem()` 返回 `undefined`。
2. `useItem` 对弓的返回值在两种情况下**都是 `true`**——返回值不反映「能否射」。
3. **只等 2 刻也射出箭**：蓄力时长不影响是否发射（至少 2 刻已够）。这与原版「蓄力越久伤害越高」不冲突——本探针只测「发不发」，没测伤害。
4. `itemStartUse` 的 `useDuration` 是 **72000**（= 3600 秒），远大于弓的实际蓄力上限。这个值不是「蓄力所需刻数」，**不要拿它当蓄力时长**。
5. 弓本身**不消耗**（`amountAfter=bowx1`）。

### SI10：三叉戟可掷出并消耗自身；鱼竿可抛可收

```
# 三叉戟
started=ret=true | itemStartUse=1(useDuration=72000) | stopRet=返回 ItemStack
amountBefore=tridentx1 | amountAfter=absent | spawnTypes=minecraft:thrown_trident
itemReleaseUse=1(useDuration=71978) | itemStopUse=1(item=empty,useDuration=0)

# 鱼竿（两次 useItem：抛 + 收）
started=ret=true | curve=t0=1,t1=1,t3=1,t7=1,t15=1,t31=1
secondUse=ret=true | hookAfterSecond=0 | durability=0/384
itemUseEvents=2 | itemStartUse=2 | itemStopUse=2 | spawnTypes=minecraft:fishing_hook
```

**结论**：

1. **三叉戟**：`useItem` 后等 20 刻再 `stopUsingItem()`，**掷出 `thrown_trident` 实体且三叉戟从背包消失**（`absent`）。事件链完整：`itemStartUse` → `entitySpawn` → `itemReleaseUse` → `itemStopUse`。
2. **鱼竿**：第一次 `useItem` 抛出 `fishing_hook`（存活 ≥31 刻，比投掷物久）；**第二次 `useItem` 收回钩子**（`hookAfterSecond=0`）。`useDuration=0`（鱼竿无蓄力）。耐久 `0/384` 未损耗。
3. 三叉戟的 `useDuration` 也是 **72000**，与弓同值——再次说明这个字段不是蓄力时长。

### SI11：饮用型药水可用，中断则不消耗

```
# 喝完（等 40 刻）
itemTypeId=minecraft:potion | started=ret=true | stopRet=ret=undefined
amountBefore=potionx1 | amountAfter=glass_bottlex1
itemStartUse=1(useDuration=32) | itemCompleteUse=1(useDuration=0) | effectAdd=1
effectAdd|effect=minecraft:speed;dur=3599;amp=0;entity=fp_test_simitem
effectsMid=minecraft:speedx0 | effectsAfter=minecraft:speedx0

# 等 5 刻就打断
started=ret=true | stopRet=返回 ItemStack | amountBefore=potionx1 | amountAfter=potionx1
effectsAfter=none | effectAdd=0 | itemStopUse=1 | itemCompleteUse=0
```

**结论**：

1. **饮用可用**：`useDuration=32`（32 刻 = 1.6 秒），完成后 `itemCompleteUse` 派发、`effectAdd` 派发（`minecraft:speed`，`dur=3599`、`amp=0`）。
2. **喝完变玻璃瓶**：`amountAfter=glass_bottlex1`，不是 `absent`。这是原版 `using_converts_to` 行为。
3. **中断不消耗**：等 5 刻就 `stopUsingItem()`，物品数量不变（`potionx1`）、无效果、`itemCompleteUse=0`。**「中断仍消耗」这条危险契约没有出现**。
4. **`getEffects()` 读到 `speedx0`**：效果在，但 `amplifier` 是 0（迅捷 I）。同时 `duration` 在 `effectAdd` 里是 3599，说明效果确实生效。**瞬间效果（治疗/伤害）才会读不到**，这条用例选迅捷是对的。

### SI12：药水的三种投递方式产出三个不同物品 id

```
Consume=minecraft:potion
ThrownSplash=minecraft:splash_potion
ThrownLingering=minecraft:lingering_potion
```

**结论**：**不需要靠组件区分**——三种投递方式就是三个不同的 `typeId`。药水用例可以按 `typeId` 过滤。

### SI13：喷溅药水能投出，但假人自己没拿到效果

```
itemTypeId=minecraft:splash_potion | ret=ret=true | amountAfter=splash_potionx1（未扣）
entitySpawn=1 | spawnTypes=minecraft:splash_potion | itemUse=1
effectsBefore=none | effectsAfter=none | effectAddEvents=0
```

**结论**：

1. **喷溅药水能投出**（`entitySpawn` 1 条，类型 `minecraft:splash_potion`）。
2. **假人自己没拿到效果**（`effectsAfter=none`、`effectAdd=0`）——符合「作用于落点范围」的语义，假人朝前投，落点不在自己脚下。
3. 与 SI6 一致：`useItem` **不扣物品**（`amountAfter` 仍是 x1）。

**未观测到「范围内的实体获得效果」**：本次没放对照实体，`effectAdd=0` 只能证明「假人自己没吃到」，不能证明「喷溅效果本身不生效」。

### SI14：`effectAdd` 事件本身可用，但 `addEffect` 的传参有坑

```
addEffectRet=throws=InvalidArgumentError:Invalid type passed to argument [0]. Expected type: effectType
effectAddAfterAddEffect=0
```

**结论**：`bot.addEffect("minecraft:swiftness", 200, ...)` **抛错**——第一个参数不接受字符串 id，要传 `EffectType` 对象。这条是**探针自身的 API 用法错误**，不是 `effectAdd` 通道不可用（SI11 已证明药水路径的 `effectAdd` 能派发 1 条）。

**教训**：`Entity.addEffect` 的 `effectType: EffectType | string` 类型声明允许字符串，但实测不接受。**类型声明允许 ≠ 运行期接受**。

### SI15：`cancel` 能真的拦住行为

```
ret=ret=true | cancelWrites=wrote=yes | snowballsBefore=0 | snowballsAfter=0
afterEvents=0 | entitySpawn=0
conclusion=cancel 生效：写了 true 之后世界没有变化
```

**结论**：在 `beforeEvents.itemUse` 里写 `event.cancel = true` 后，**雪球没有生成、`after` 事件也没有派发**。模拟玩家触发时 cancel 与真人触发（IU1）一样有效。

**注意**：`useItem` 仍返回 `true`——**cancel 拦截不影响返回值**，不能靠返回值判断是否被拦。

### SI16：`projectileHitBlock` 在本次窗口内未观测到

```
ret=ret=true | entitySpawn=0 | projectileHitBlock=0 | sample=none
```

**结论**：朝脚下平台投雪球，20 刻内既没有 `entitySpawn` 也没有命中事件。**这条读数不可用**：`entitySpawn=0` 说明雪球根本没生成（不是「生成了但没命中」），与 SI6 同条件却不同结果，怀疑是「朝脚下投」时 `lookAtBlock` 的朝向导致投掷方向异常，或投掷物生成在方块内部被立即移除。**需要重测**，不要引用为结论。

### SI17：两阶段物品必须分「谁触发了阶段二」——弓/三叉戟要脚本松手，药水是引擎自动完成

先前 `sustained.js` 的读数有一处**无法判读**：弓的 `itemStartUse` 与 `entitySpawn` 都记在
同一 tick，而 `stopUsingItem()` 在 2 刻后才调。事件只记了总数、没记相对时刻，因此
「箭是我松手触发的」与「箭是引擎自己发射的」两种解释分不开。

补了「**完全不松手**」对照后，三类物品的差异被直接测出来：

| 用例 | 物品 | 松手 | `itemStartUse` | 产物出现刻 | 判读 |
| --- | --- | --- | --- | --- | --- |
| `twostage-bow-no-release` | 弓（有箭） | **不松手** | 1（@2601221） | **未出现**（等 40 刻） | 阶段二**必须由脚本触发** |
| `twostage-trident-no-release` | 三叉戟 | **不松手** | 1（@2601963） | **未出现**（等 40 刻） | 阶段二**必须由脚本触发** |
| `twostage-potion-no-release` | 饮用型药水 | **不松手** | 1（@2602365） | `itemCompleteUse` @2602398（**33 刻后自动**） | 阶段二是**引擎自动完成**，脚本不需要松手 |

**结论**：

1. **弓与三叉戟是真正的两阶段**：`useItem` 只完成阶段一（进入蓄力），阶段二（发射）必须由
   `stopUsingItem()` 触发。不松手就永远不发射——这是**假人用弓/三叉戟必须显式松手**的依据。
2. **药水是单阶段（对脚本而言）**：`useItem` 之后引擎在 33 刻自动完成，`itemCompleteUse`
   派发、物品变玻璃瓶。此时再调 `stopUsingItem()` 返回 `undefined`（因为早已不在使用中）。
3. **`stopUsingItem()` 的 `undefined` 有两种含义**，不能一律读成「从没进入使用状态」：
   - 弓无箭时返回 `undefined` → 确实从未开始（`itemStartUse` 计数 0）
   - 药水喝完后再调返回 `undefined` → **已经结束了**（`itemStartUse` 与 `itemCompleteUse` 都有）

### SI18：弓与三叉戟的最短蓄力时长不同（弓 3 刻，三叉戟 10 刻）

`useItem` 后按 0/1/2/3/5/10/20 刻分别等再松手，逐档记「产物出现刻 vs 松手刻」：

**弓（有箭）**：

```
hold=0  spawn@-1   stop@2602974  → 未产生产物
hold=1  spawn@-1   stop@2602991  → 未产生产物
hold=2  spawn@-1   stop@2603009  → 未产生产物
hold=3  spawn@2603029 stop@2603028 → 松手后 1 刻出现
hold=5  spawn@2603041 stop@2603040 → 松手后 1 刻出现
hold=10 spawn@2603058 stop@2603057 → 松手后 1 刻出现
hold=20 spawn@2603085 stop@2603084 → 松手后 1 刻出现
```

**三叉戟**：

```
hold=0  spawn@-1   stop@2604740  → 未产生产物
hold=2  spawn@-1   stop@2604758  → 未产生产物
hold=5  spawn@-1   stop@2604779  → 未产生产物
hold=10 spawn@2604806 stop@2604805 → 松手后 1 刻出现
hold=20 spawn@2604833 stop@2604832 → 松手后 1 刻出现
```

**结论**：

1. **弓的最短蓄力是 3 刻**（hold=2 不出、hold=3 出）。低于此值松手不发射。
2. **三叉戟的最短蓄力是 10 刻**（hold=5 不出、hold=10 出），比弓长。
3. 达标后**产物在松手后 1 刻出现**（不是同刻），因此「松手刻」与「产物刻」必须分开记，
   用 `spawnTick === stopTick` 判「由松手触发」会漏掉这一拍的延迟。
4. `useDuration` 在每档都是 1 条 `itemStartUse`，但**值恒为 72000**——与「蓄力多久能发射」
   完全无关。**不要拿 `useDuration` 当蓄力时长**。

### SI19：鱼竿的抛/收是两次独立 `useItem`，各有自己的事件

```
cast=ret=true | hookSpawnTick=2606029 | hookAfterCast=1
reel=ret=true | hookGoneTick=2606040 | hookAfterReel=0
castEvents=startUse=2,entitySpawn=1,stopUse=1
reelEvents=startUse=1,entitySpawn=0,stopUse=0
durability=0/384
timeline=2606028|call:useItem|cast ~ 2606028|entitySpawn ~ 2606028|itemStartUse
       ~ 2606029|itemStopUse ~ 2606039|call:useItem|reel ~ 2606039|itemStartUse
```

**结论**：

1. **抛竿**：`useItem` 后**同刻**（2606028）出 `entitySpawn`，钩子实体随即出现；抛竿阶段
   `itemStartUse` 记到 **2 条**（抛竿本身 + 钩子入水），`itemStopUse` 1 条。
2. **收杆**：再调一次 `useItem`，钩子在 1 刻后（2606040）消失；收杆阶段只有 1 条
   `itemStartUse`，**没有 `entitySpawn`**。
3. **鱼竿是「两次独立调用」而不是「一次调用内分两阶段」**：这与弓/三叉戟（一次调用 +
   松手）不同，与药水（一次调用自动完成）也不同。三种两阶段形态互不相同。
4. 耐久 `0/384` 未损耗。

### 两阶段物品的三种形态（汇总）

| 形态 | 代表 | 阶段一 | 阶段二 | 假人侧要做的事 |
| --- | --- | --- | --- | --- |
| **松手触发** | 弓、三叉戟 | `useItem` 进入蓄力 | `stopUsingItem()` 发射 | 调两次：`useItem` → 等够最短蓄力 → `stopUsingItem` |
| **自动完成** | 饮用型药水 | `useItem` 开始饮用 | 引擎 33 刻后自动完成 | 只调一次 `useItem`，等 33 刻即可 |
| **两次独立调用** | 鱼竿 | `useItem` 抛竿 | **再调一次 `useItem`** 收杆 | 调两次 `useItem`，中间不用等 |

### SI20：`useItemOnBlock` 把传入 `amount` 写回槽位（**特性，非 bug**）

> **定性更正**：本条最初被我写成「刷物缺陷」，是**错误定性**。`new ItemStack(...)`
> 本身就能凭空造物品，脚本侧没有守恒约束；`useItemOnBlock` 只是把传入的那份物品堆
> 当作权威来源写回玩家手持槽位。**这不是漏洞，是方法语义。**

**交叉矩阵**（`simitem:passby-dup`，生存模式，槽内与传入数量交叉）：

| 槽内 | 传入 | 放之后 | 净变化 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | 1 | `empty` | −1 | 数量匹配 → 表现为扣 1 |
| 1 | 8 | x7 | +6 | 传入 > 槽内 → 槽位被写成更大值 |
| 1 | 64 | x63 | +62 | 同上 |
| 8 | 1 | `empty` | −8 | 传入 < 槽内 → 槽位被写成更小值 |
| 64 | 1 | `empty` | −64 | 同上 |
| 8 | 8 | x7 | −1 | 数量匹配 → 扣 1 |

**机制**：引擎用传入 `ItemStack` 的 `amount` **直接写回**玩家手持槽位，而不是
「在原有数量上扣 1」。因此只有传入数量 == 槽内数量时，读数才恰好是「扣 1」。

**边界**（`simitem:passby-dup-scope`）：

| 入口 | 档 | 净变化 | 是否写回 |
| --- | --- | --- | --- |
| `useItem` | 槽1/传64 | **0**（仍 x1） | ❌ 不写回 |
| `useItem` | 槽64/传1 | **0**（仍 x64） | ❌ 不写回 |
| `useItemInSlot` | 槽8 | −1（x7） | ❌ 不写回，正常扣 1 |
| `useItemOnBlock`（创造） | 槽1/传64 | +63 | ✅ 写回，且与模式无关 |

**箱子里的 stack 与 `new` 等价**（`simitem:chest-stack-use`，箱子距假人 7.52 格）：

```
chestBefore=minecraft:stonex64
useChestStack=ret=true
chestAfter=minecraft:stonex64   ← 箱子里的数量不变
botAfter=0=minecraft:stonex63   ← 写回的是假人手持槽位
control-new64 → botAfter=0=minecraft:stonex63   ← 与传箱子 stack 结果完全一致
```

- `Container.getItem()` 返回的是**快照**，不是引用（`index.d.ts:6774–6782` 明写）。
- 因此「用箱子里的引用」与「`new` 一个」在引擎眼里**完全等价**，且箱子本身不受影响。
- `Container.getSlot()` 返回的 `ContainerSlot` **不被这些方法接受**，会抛
  `InvalidArgumentError: Expected type: ItemStack`。

**这些方法只有假人能用**：`useItem` 系列在 `@minecraft/server` 里 0 处，
全部在 `server-gametest` 的 `SimulatedPlayer extends Player` 上（`GT:521`）。
普通 `Player` 没有，所以真人玩家无法触发。

**对业务代码的结论**：

1. 假人放方块**优先用 `useItemInSlotOnBlock(slot, ...)`**——只传槽号，没有写回问题。
2. 若必须用 `useItemOnBlock`，**传入 `ItemStack` 的 `amount` 要与目标槽位实际数量一致**，
   否则槽位数量会被改写。
3. 记录任何「消耗」结论时必须标明**游戏模式**（生存扣、创造不扣）。

### 未观测到的项（不要当结论用）

- **末影珍珠的传送效果**：投出后 31 刻内珍珠仍在飞，假人位置与生命值都没变。传送需要珍珠落地，本次窗口不够。
- **喷溅/滞留药水的作用范围**：没放对照实体，只证明了「假人自己没吃到」，没证明「范围内的生物能吃到」。
- ~~**弓的蓄力时长与伤害的关系**~~ **已补测「发不发」**（见 SI18：弓最短 3 刻、三叉戟最短 10 刻）；
  **伤害随蓄力的变化仍未测**——本探针只读「有没有箭实体」，不读伤害。
- **`projectileHitBlock` / `projectileHitEntity` 是否派发**：前者本次读数不可用（见 SI16），后者完全没测。
- **创造模式下的消耗差异**：夹具硬编码生存模式，未对照。

**复现方式**：

```bash
pnpm run sync:probe
curl -X POST http://127.0.0.1:19133/command -d '{"command":"reload"}'
curl -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe simitem"}'
# 单条：/scriptevent fp:probe simitem:method-matrix-snowball
```

```bash
export FP_LOG=$(pnpm run -s logpath)
# **不要用 grep "ok=1"**：observe 用例的 kind 是 observed，探针行恒为 ok=0
grep "case=simitem:" "$FP_LOG" | grep "kind=observe"
```

