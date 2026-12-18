# item-storage 世界容器的实测结论

> 查证时间：2026-12-07。来源：探针组 `mods/probe/src/groups/storage/`，真机实测。
> 原始输出见 [api-probe-results.md](./api-probe-results.md) 的组 `storage`。

复现环境：

```
Android + LeviLauncher
游戏 1.26.52.3
@minecraft/server 2.5.0-beta.1.21.130-stable
探针组 storage（11 条用例）
```

复现命令：

```bash
pnpm run sync:probe
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"reload"}'
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe storage"}'
export FP_LOG=$(pnpm run -s logpath) && grep "case=storage:" "$FP_LOG"
```

## 结论速查

| 问题 | 答案 | 用例 |
| --- | --- | --- |
| 带自定义数据的物品放入木桶后是否保留 | **完整保留**（nameTag / lore / lockMode 全在） | `custom-data` |
| `ItemLockMode.slot` 能否挡住脚本写入 | **挡不住**，脚本可覆盖也可清空 | `lock-mode` |
| 结构空位能否作为物品入桶 | **可以**，`maxAmount=64`，`isStackable=true` | `structure-void` |
| 唯一 nameTag 能否阻止堆叠合并 | **能**，`isStackableWith=false` 且 `addItem` 实测未合并 | `stackable-nametag` |
| 常加载区在 `/reload` 后是否存活 | **存活**（`existedBefore=true`） | `ticking-lifecycle` |
| 就绪判据 | `isFullyLoaded` 在 Promise resolve 时即为真（`readyAtPoll=0`） | `ticking-lifecycle` |
| 重复创建常加载区 | **抛 `TickingAreaError`**，`reason=IdentifierAlreadyExists` | `ticking-duplicate` |
| 单次 `getBlock` 耗时 | 约 **0.045 ms** | `timing` |
| 单次 `getItem` 耗时 | 低于 1 ms 分辨率，测不出（200 次总计 0 ms） | `timing` |
| 四个 before 事件能否订阅 | **全部可订阅** | `protect-events` |
| `ExplosionBeforeEvent.getImpactedBlocks` | **实测不存在**（`hasGetImpacted=false`） | `protect-events` / `explosion-region` |
| 记分板参与者名长度上限 | 200 字符仍正常，**未触顶** | `scoreboard-name-length` |
| 同 tick 双写同一 key 能否检测覆盖 | **能**，后写者胜，读回可发现 | `scoreboard-overwrite` |
| `getScores()` 是否返回全部 | **是**，5 写 5 回，`displayName` 完整 | `scoreboard-full-read` |

## 一、自定义数据完整保留（硬门槛，通过）

这是整个方案的地基：物品始终以 `ItemStack` 形式躺在木桶里，脚本只维护「句柄 → 槽位」映射。

写入带 nameTag、lore、lockMode 的钻石剑，跨 2 tick 读回：

```
written=true | readBack=true | typeId=minecraft:diamond_sword | amount=1
nameTag=探针·自定义名 | nameTagPreserved=true
lore=["第一行 lore","第二行 lore"] | lorePreserved=true
lockMode=inventory | lockModePreserved=true
customDataPreserved=true
```

三项自定义数据全部保留，且 nameTag 用了中文（非 ASCII），编码未被破坏。

**结论**：物品落方块、脚本只管指针的方案成立。

## 二、`ItemLockMode.slot` 挡不住脚本（与设计假设不符）

设计 D6 原假设「`lockMode = slot` 是玩家无法设置的门槛，可防伪造」。实测：

```
placed=true | lockModeReadBack=slot | lockModeStuck=true
scriptOverwrite=true      <- 脚本 setItem 覆盖成功
scriptClear=true          <- 脚本 setItem(undefined) 清空成功
blocksScript=false
```

**锁读回正常，但对脚本完全无效。**

### 对设计的影响

占位物品的保护**不能依赖 `lockMode`**，只能靠：

1. **库自身的销毁保护**（`free` / `setItem` 遇占用态默认拒绝）——这是主路径，本来就有；
2. 玩家侧仍可依赖 `lockMode`（未实测玩家手动拿取，需人工验证）。

原设计里「伪造者只能改 nameTag，改不了 lockMode」这句话**仍然成立**（玩家确实设不了 lockMode），但它防的是**玩家伪造**，不是**脚本覆盖**。这两件事原设计混为一谈了。

**待补测**：玩家手动拿取、漏斗抽取两种途径对 `lockMode = slot` 物品的影响。探针无法自动完成，需人工配合。

## 三、结构空位可入桶，但会堆叠（影响占位设计）

```
storable=true | maxAmount=64 | isStackable=true
readBackTypeId=minecraft:structure_void | readBackAmount=1 | readBackLockMode=none
```

两个要点：

1. **可以稳定存放**，`readBackAmount=1` 说明入桶后数量正确。
2. **`isStackable=true` 且 `maxAmount=64`**——两个没有 nameTag 的结构空位**可被合并**。

### 但本库的写入路径不会触发合并

`setItem(slot, itemStack)` 是**整格替换**（`index.d.ts:6894` 注释只说替换，无合并语义），
槽位由句柄直接算出，不经过「找首个可用槽」的搜索。因此**本库自身不存在「把两个占位物品
合并成一格」的路径**，也就不会出现「两个句柄指向同一槽位」。

合并风险只存在于**外部**：第三方脚本用引擎的 `addItem` 把占位物品塞进别的容器、
或漏斗把占位物品抽走再倒入，那时才会触发堆叠判断。

**nameTag 含句柄的作用**：让每个占位物品唯一，即使被外部搬运也不会与其他占位物品合并。
这是**防御外部**的第二道防线，不是本库写入路径的必要条件。

### 唯一 nameTag 确实阻止合并（已实测，2026-12-07）

```
bareStackable=true        无 nameTag -> 可堆叠
sameTagStackable=true     相同 nameTag -> 可堆叠
diffTagStackable=false    不同 nameTag -> 不可堆叠

diffMergedAmount=1        addItem 实测：没合并，仍是 1 件
sameMergedAmount=2        addItem 实测：合并了，变成 2 件
uniqueTagPreventsMerge=true
```

**两个方向都验了**：`isStackableWith` 是判断，`addItem` 是引擎的真实合并入口，
两者结论一致才可信。只测前者会漏掉「判断说不能堆、实际还是堆了」这种情况。

**顺带确认了引擎 `addItem` 的合并行为**：`sameMergedAmount=2` 证明它确实会并入已有堆。
这正是本库不能用 `addItem` 写入的原因——会破坏「一句柄一物品」的编址不变量，
因此写入一律走 `setItem` 整格替换。

## 四、常加载区：`/reload` 后存活，且必须先查后建

### 生命周期

```
existedBefore=true | created=false | isFullyLoaded=true | chunkCount=1
firstWriteOk=true | readySignal=isFullyLoaded
```

`existedBefore=true` 证明**`/reload` 不会移除常加载区**。设计 D16 的「先查后建」策略得到实测支持。

### 重复创建会抛错

```
threw=true | errorName=TickingAreaError
errorMessage=Identifier 'fp_probe_storage' already exists.
errorReason=IdentifierAlreadyExists
mustCheckBeforeCreate=true
```

**无条件 `createTickingArea` 会失败**。正确做法：

```js
if (manager.hasTickingArea(id)) {
  const area = manager.getTickingArea(id);   // 校验 isFullyLoaded
} else {
  await manager.createTickingArea(id, opts);
}
```

### 就绪时机比预期更早

仓库既有结论（`docs/research/custom-dimension.md:337`）是「Promise resolve 后区块仍不可写，首次写方块必失败」。本次实测 **`readyAtPoll=0`、`firstWriteOk=true`**——Promise resolve 时已就绪。

**这不推翻旧结论**，而是说明就绪时机可能因设备、负载、维度而异。设计里仍应轮询 `isFullyLoaded`，不能假设 resolve 即可写。

## 五、耗时：`getItem` 快得测不出来

```
rounds=200 | blockTotalMs=9 | blockAvgMs=0.045
itemTotalMs=0 | itemAvgMs=0 | perBarrelMs=0.045
barrelsPerTickAt10ms=222
```

**`getBlock` 约 0.045 ms**，200 次 9 ms，可信。

**`getItem` 200 次总计 0 ms**——低于 `Date.now()` 的 1 ms 分辨率。说明它比 `getBlock` 更快，或者引擎有缓存。

### 对设计的影响

`perBarrelMs=0.045` 这个数字**不可信**，因为它把 `itemTotalMs=0` 代入了公式（`(9 + 0*27)/200`）。实际单桶全扫应略高于 0.045 ms。

按 10 ms 预算估算「每 tick 222 个桶」这个数字**偏高**，不能直接采用。自检的每 tick 桶数应该在实现后重新校准，用真实的「扫 N 个桶耗时」测。

**建议**：把 `timing` 用例改成直接测「连续扫 N 个真实木桶」的耗时，而不是分别测 `getBlock` 与 `getItem` 再相加。

## 六、爆炸防护：`getImpactedBlocks` 实测不存在（与设计假设不符）

设计 D15 原假设可以用 `getImpactedBlocks()` + `setImpactedBlocks()` 做区域化爆炸防护，依据是 `index.d.ts:12625` 与 `:12679` 的类型声明。

实测：

```
protect-events: hasSetImpactedBlocks=false
explosion-region: hasGetImpacted=false | setImpactedWorks=false
```

**类型声明里有，运行时不存在。** 这与仓库已记录的两处同类偏差（`createTickingArea` 返回 undefined、`runCommand` 的 `successCount` 语义）一致——`index.d.ts` 是类型层的，语义可能与实现不符。

### 对设计的影响

爆炸防护**只能整体 `cancel`**，做不到「只保护阵列、阵列外照常炸」：

```js
world.beforeEvents.explosion.subscribe((event) => {
  // 无法读受影响方块列表 -> 只能判断爆炸是否可能波及阵列
  // 保守做法：阵列附近任何爆炸都整体取消
  event.cancel = true;
});
```

代价是阵列附近的正常爆炸也被取消。需要在设计里明确这个取舍，并提供 `protectRadius` 配置让使用者决定保护范围。

**这一条必须在设计里改掉**，原 D15 的区域化方案不成立。

## 七、记分板：三项能力全部可用

### 参与者名长度

```
rows=20:ok,40:ok,60:ok,100:ok,200:ok | maxOkLength=200
```

**200 字符仍正常，未触顶。** 设计 D20 的 key 格式（`维度|x0|z0` 约 23–24 字符）远在限制内，可放心用维度全名，不需要短代号。

### 同 tick 双写能否检测覆盖（硬门槛，通过）

```
sameTickFinal=222222 | overwriteDetected=true
crossTickFinal=222222 | crossTickOverwrite=true
coordinationViable=true
```

同一 tick 内先写 111111 再写 222222，读回 222222。**后写者胜，先写者读回能发现自己被覆盖。**

设计 D20 的「写后读回校验」成立。跨 tick 行为一致。

### 全量读

```
written=5 | returned=5 | foundWritten=5 | fullReadWorks=true
displayNameAlwaysPresent=true | identityTypes={"FakePlayer":5}
```

`getScores()` 返回全部记录，`displayName` 完整，identity 类型是 `FakePlayer`（正是我们用字符串当 key 时引擎建的类型）。

## 八、待补测项

| 项 | 为什么没测 | 怎么补 |
| --- | --- | --- |
| 玩家手动拿取 `lockMode = slot` 的物品 | 需真人操作 | 进游戏手动尝试 |
| 漏斗抽取 `lockMode = slot` 的物品 | 需红石装置 | 搭漏斗实测 |
| 真实爆炸时 `cancel` 的效果 | 需引爆炸药 | 人工引爆 |
| 自检每 tick 桶数的真实上限 | `timing` 的测量方法有缺陷 | 改为「连续扫 N 个真实桶」 |

## 九、探针实现踩坑（供后人）

### `subscribe` 的返回值是回调本身，不是退订函数

`index.d.ts:12699` 把返回值写成 `(arg0: ExplosionBeforeEvent) => void`，看起来像退订函数。**实测返回的是回调本身**，直接调用它等于把 `undefined` 当事件对象传进去：

```
err=cannot read property 'getImpactedBlocks' of undefined
```

正确退订方式（与生产代码 `adapter/events.js:92` 一致）：

```js
const callback = (event) => { /* ... */ };
signal.subscribe(callback);
signal.unsubscribe(callback);
```

### 容器类用例必须自己建桶，且依赖常加载区先就绪

首轮实测四条用例全报「无法取得容器」，两个独立原因：

1. **用例注册顺序**：`custom-data` 等排在前面的用例先跑，而当时常加载区还没建（由 `ticking-lifecycle` 那条自己建）。修法是把建区移到 `beforeAll`，框架会 await 它完成。
2. **`timing` 用的是 `ORIGIN.x + 3` 坐标**，那个位置从没建过桶，是空气。`getComponent("minecraft:inventory")` 对空气返回 `undefined`。修法是改用 `freshBarrel()` 自己建。

**教训**：探针组里若有多条用例共享一片区域，区域初始化必须放 `beforeAll`，不能依赖某条用例的副作用。

## 十、实现阶段的设计补充

以下是实现过程中发现、原设计未覆盖或表述不准的点，已回改 `design.md`。

### 句柄唯一性的范围是「实例内」

句柄字段只有层/行/列/格/代，**不含实例标识**。因此两个实例的「层0行0列0格0代1」
都是 `000001`。

**这不是缺陷**：不同实例占据不同空间位置，同一句柄字符串在 A 实例里指向 `(Ax,Ay,Az)`、
在 B 实例里指向 `(Bx,By,Bz)`，是两个完全不同的物理槽位。数据天然隔离。

内嵌实例标识不可行：6 字符 = 24 位，五个字段已用 23 位，只剩 1 位。实例数 16 个就会让
容量从 442,368 降到约 110,592。

**约束**：句柄 MUST NOT 被当作跨实例的全局标识符。需要跨实例引用时必须用
`(实例名, 句柄)` 二元组。

### `rebuild` 后必然走 T2，这是刻意选择

约束：`freed` 里的序号必须严格小于 `frontier`。若允许重叠，同一槽位会既被 T1
推进游标时选中、又被 T2 从空洞集取出——**被分配两次，物品互相覆盖**。

由此推出：重建时已建范围内所有空槽都归入 `freed`，游标停在已建边界。代价是重建后的
首次分配走 T2（代数递增为 2）而非 T1（代数为 1）。

根因：无法从「空」区分「从未分配过」与「分配过又释放」——两者在方块里看起来一样。

### `check()` 必须扫逻辑容量，不能扫内存记录的已建桶数

重载后 `stats.live.built` 归零。若用它作扫描上限，会一个桶都扫不到，误报「没有桶」——
而方块里的桶其实还在。

这是崩溃恢复路径的关键：**内存统计是缓存，方块才是真值**（D1）。已改为扫描逻辑容量
范围，并用「连续 16 个空气桶」作为已建范围结束的判据。

### `withLock` 不能包装返回值

早期实现把 `body()` 的结果包成 `{ ok: true, value: ... }`，导致 `setItem` 返回
`{ ok: true, value: { ok: false, reason: "occupied" } }`——销毁保护看起来完全失效。

规格要求「正常路径直接返回值，不包 `{ ok }`」。已改为直接返回 `body()` 的结果。

### 退避索引必须从 `failureCount - 1` 起

第一次失败（`failureCount=1`）应等 1 秒，即 `BACKOFF_TICKS[0]`。若直接用
`failureCount` 做索引，第一次就等 2 秒，且最后一档 320 永远用不到——5 档退化成 4 档。

### `TextEncoder` 在游戏脚本环境不存在

core 层声称「零游戏依赖」，但反过来说也**不能依赖 Node/DOM 的全局对象**。
`persist.js` 的字节计算必须手写：tsc 在游戏脚本类型环境下报 `TS2304: Cannot find name 'TextEncoder'`。

### 体积必须按 UTF-8 字节算

`"中文字符".length = 4`，但 UTF-8 字节是 12。用 `length` 判断 32767 上限会严重低估，
导致「检查通过但写入抛错」。已加专门测试：20000 个中文字符 `length` 只有 20000，
实际 60000 字节，必须判超限。

### 进入 DEGRADED 的两条路径必须行为一致

`observeOutcome`（观察失败）与 `markDegraded`（直接标记）都能进 DEGRADED。
若前者设 `failureCount=1` 而后者不设，`scheduleRetry` 算出的退避间隔就不同——
同一种状态出现两种重试节奏。已让 `markDegraded` 也保证 `failureCount >= 1`。

## 十一、真机端到端验证（2026-12-07 20:33）

探针组 `storage-live`，在独立坐标 `(600, 64, 600)` 上自建 16×16×16 常加载区，
实例在探针包加载时创建。批次 `run=1796646812472`。

| 用例 | 关键观测 | 结论 |
|---|---|---|
| `init` | 常加载区建立成功、实例就绪 | 模块加载期初始化可行 |
| `adapter` | `readOk=true`、`typeBefore=air`、`createCreated=true`、`ensureAgainCreated=false`、`containerSize=27` | 方块读写与幂等建桶正确 |
| `placeholder` | 跨 2 tick 后 `typeId` / `nameTag` / `lockMode` **三项全部保留** | 占位物品方案成立 |
| `end-to-end` | `reserved -> occupied -> empty` 全链路正确，`contentPreserved=true`（含中文 nameTag） | 核心流程可用 |
| `notify-changed` | `occupyWorks=true`、`rejectWorks=true`、`reservedWorks=true` | 托管式三方向全部正确 |
| `persist` | `flushOk=true`、`rawType=string`、`hasRealtimeField=false`、`totalWrites=3` | 累计层持久化正确，无实时层泄漏 |
| `protect` | `insideCancelled=true`、`outsideCancelled=false` | 范围判定正确 |
| `self-check` | `verdict=ok`、`issueCount=0`、`present=1`、`missing=0` | 自检无误报 |

### 真机暴露的三个缺陷（均已修复）

**① core 产出纯描述对象，adapter 未转成真实 `ItemStack`**

`core/state.js` 的 `makePlaceholder` 返回 `{ typeId, nameTag, lockMode, amount }` 纯数据
（core 层零游戏依赖，不知道 `ItemStack` 是什么）。直接传给 `container.setItem` 会静默失败。

**表现**：`reserve()` 返回 `undefined`，所有上层功能全部失效——而 Node 单测全绿，
因为假 dimension 的 `setItem` 接受任意对象。

**修法**：`createWorldAdapter` 增加 `createItem` 工厂参数，`setItem` 内部先 materialize。

**教训**：假对象能骗过单测。core 与引擎的边界必须有显式转换点，不能指望形状碰巧兼容。

**② `check()` 把天然地形误报成「桶被拆了」**

我先把扫描范围从「已建桶数」改成「逻辑容量」（为了修崩溃恢复路径），结果扫到实例
范围内的石头、泥土，全部报成 `barrel-wrong-type`。

**实测**：`present=1` 但 `issueCount=1079`、`verdict=degraded`。

**根因**：桶是**按需惰性创建**的（D5 T3），从未建过的位置保留天然地形，这是正常状态。

**修法**：先探测已建范围（从桶序号 0 连续走，遇到第一个非木桶就停），只扫这个范围。
已建范围连续是 D5 分配器保证的性质。

**教训**：两处修正互相冲突时，说明缺少一个中间概念。「已建范围」就是那个概念——
它既不是内存统计（重载后归零），也不是逻辑容量（含未建区域）。

**③ 探针自身违规：自建常加载区、硬编码坐标、`beforeAll` 写错位置**

第一版违反了 `docs/research/testing-framework-guide.md` 三条硬规定：

| 违规 | 后果 |
|---|---|
| 自己 `createTickingArea` | 与正式包 `fp:test_platform` 争用 |
| 硬编码 `(500,64,500)` | 不可控、与 `storage` 组冲突 |
| `beforeAll` 写成独立 `export const group` | **从未执行**，常加载区没建，全部读方块报 `chunk-not-loaded` |

第三条最隐蔽：语法正确、类型正确、`pnpm run check` 全绿，但框架只从 `describe()`
的选项里取 `beforeAll`。

### 框架场地约束（本变更发现的真实限制）

`ctx.scene` 的常加载区只覆盖 **Y 方向 5 格**：

```js
// packages/game-kit/src/scene.js:167
from: { y: slot.origin.y - 2 }
to:   { y: slot.origin.y + 2 }
```

item-storage 最小高度 16，L≥3 的桶在场景槽位里永远读不到。因此本组不使用
`ctx.scene` / `ctx.area`，改为在独立坐标上自建常加载区（覆盖完整柱体）。

`ctx.area` 分区也不够：7×7 且偏移限 ±3，撑不起 16×16 的柱体。

**这是框架的场地限制，不是 item-storage 的缺陷**。若后续要让本库支持场景内测试，
需要给 `scene` 声明增加自定义 Y 范围——那是改框架，超出本变更范围。

## 十二、`lockMode = slot` 的约束范围（1.13）

任务 1.13 要求验证「玩家手动拿取」与「漏斗抽取」两条途径。脚本侧能测的部分
已由探针覆盖，玩家侧必须真人操作。

### 脚本侧（已测，批次 `run=1796646314460`）

```
case=storage:lock-mode
  placed=true
  lockModeReadBack=slot      写入后能读回
  lockModeStuck=true         物品离开容器后仍带这个锁
  scriptOverwrite=true       脚本可以覆盖（lockMode 不挡脚本）
  scriptClear=true           脚本可以清空
  blocksScript=false         **lockMode 不阻止脚本操作**
```

结论：`lockMode = slot` **只对玩家交互生效，不约束脚本**。因此本库的写保护
不能依赖它——D6 已据此修正：防伪靠占位物品的唯一 `nameTag`，防拆靠 before 事件取消。

### 关于 `structure_void` 的 `lockMode` 读回

同一份日志里另有一条看似矛盾的记录：

```
case=storage:structure-void
  readBackLockMode=none
```

**这不矛盾**：那条用例**没有设置** `lockMode` 就写入，读回自然是 `none`。
而 `storage-live:placeholder` 设置了 `lockMode = ItemLockMode.slot`，读回 `slot`：

```
case=storage-live:placeholder
  delayed={"typeId":"minecraft:structure_void","nameTag":"mctis:2BD2D1:probe/live","lockMode":"slot"}
  typeIdPreserved=true | nameTagPreserved=true | lockModePreserved=true
```

**结论**：`structure_void` 能携带 `lockMode`、`nameTag`，且跨 tick 保持。占位物品
方案的三项标记全部可靠。

### 玩家侧（未测，需真人操作）

| 途径 | 要回答的问题 | 当前依据 |
|---|---|---|
| 玩家手动拿取 | 能否把占位物品从桶里拿走 | 无实测。`lockMode=slot` 的类型声明语义是「只能在创造模式破坏」，但对容器内物品的行为未验证 |
| 漏斗抽取 | 漏斗能否把占位物品抽走 | 无实测。`structure_void` 的 `isStackable=true`、`maxAmount=64`，漏斗抽取逻辑未知 |

**当前实现按什么写的**：防护依赖 `beforeEvents.playerInteractWithBlock` 取消交互
（D15），不依赖 `lockMode` 阻止拿取。因此即使玩家能拿走占位物品，后果是「该槽位
的句柄失效」——`stateOf` 会判为「空」，不损坏其他槽位的数据。

**待补测项**：这两条已记入 `api-probe-results.md` 的未验证项，需要真人进游戏操作。

## 十三、已知限制：漏斗能抽走占位物品（不修）

### 实测现象

玩家在桶下方放漏斗，漏斗会把占位物品（结构空位）抽走，槽位变空。

### 后果

该槽位会**永久泄漏**：

```
bindings 里仍有 handle -> ordinal 的映射
allocator.freed 里没有这个 ordinal
  -> reserve 时 alloc 看不到它（不在 freed）
  -> 也不会重建它（frontier 已越过）
  -> 该槽位再也无法被分配
```

### 为什么无法阻止

漏斗抽取的是「容器槽位里的 `ItemStack`」，任何物品都会被抽，没有「不可抽取」属性。
也没有可取消的 before 事件——`beforeEvents` 里没有任何漏斗相关事件。

`lockMode` 也不行：实测 `blocksScript=false` 说明它只对玩家交互生效，漏斗照样能抽。

### 为什么不修（2026-12-07 决策）

**测试维度很安全，不会有人在那里放漏斗。** 这是使用者判断，本库的目标场景
（商店/仓库等受保护区域）里漏斗不是威胁模型的一部分。

**若日后需要修**，可行方向是「自愈」而非「阻止」：

```
检测：绑定表里的句柄，对应槽位是空的
修复：重新写回占位物品
代价：需要区分「真被抽走」与「本来就没写」，且要定期扫描
```

这属于第 11a 组的「三层同步」里「定期扫描」那条路径的扩展，当前未实现。

## 十四、代数与旧句柄检测（验证补齐）

`openspec verify` 发现实现与规格 D4 不符：代数被硬编码（T1/T3=1，T2=2），
没有「每槽位代数计数器」，导致旧句柄能读到新分配者的物品。

### 修复前实测（数据泄露）

```
填满 27 格 -> 释放第 1 格 -> 重新分配
旧句柄 000001（槽位 0/0/0/0，代数 1）
新句柄 000002（槽位 0/0/0/0，代数 2）
用旧句柄 000001 读取 -> { typeId: "minecraft:diamond", amount: 99 }
                        ^^^ 读到了新分配者存的物品
```

### 修复

`allocator` 新增 `generations: number[]`（稀疏数组，索引是全局槽位序号）：

- `alloc` 的三条路径（T1/T2/T3）都调 `bumpGeneration` 递增
- `free` **不碰**该数组（这是「释放不复位」的落地点）
- 新增 `isStale(state, handle)`：比对句柄的代数投影与 `generations[ordinal]`
- 所有按句柄定位的方法都先过 `notStale`：`stateOf` / `getItem` / `setItem` /
  `free` / `moveItem` / `swapItems` / `notifyChanged`

**迁移的特殊处理**：`migrate` 是同尺寸平移、句柄不变，目标实例原本没有该槽位的
代数记录。`writeAtHandleSync` 必须把句柄的代数投影登记进 `generations`，
否则迁移写进去的物品立刻被 `isStale` 判为失效。

### 修复后真机验证（`storage-live:stale-handle`）

```
oldHandle=000001  newHandle=000002
oldSlot=0/0/0/0   newSlot=0/0/0/0        <- 同一槽位
oldGen=1          newGen=2               <- 代数递增
oldState=invalid                          <- 旧句柄判为失效
noLeak=true                               <- 读不到新分配者的钻石
```

### 踩到的探针陷阱

**探针不能用未规范化的 origin 算坐标**：`register` 会把 origin 三轴向下对齐到
16 的倍数，探针若用传入的 origin 算坐标会差几格，清空的是别的桶。
实测表现为「清空后容器读 empty，但实例仍能读到苹果」。修法是改用 `instance.origin`。

**探针每次要用从未用过的坐标**：历史运行留下的桶会被 `rebuild` 恢复
`barrelBuilt` 与 `frontier`，「填满 27 格」就会跨桶，free 的格与随后 reserve
的格不是同一个，用例测不到目标场景。

## 十五、自检修复（验证补齐）

规格 D8 要求「悬空 MUST 可被自动删除」，但 `repairPlan()` 写好了、
单测也覆盖了，`storage.check()` **从没调用它**——只上报不修。

### 修复

`check({ repair: true })` 执行 `repairPlan()` 给出的动作：

| 问题 | 动作 | 理由 |
|---|---|---|
| 悬空 | 删索引 | 索引指向不存在的物品，删掉无损 |
| 孤儿 | 只收养 | 物品是真实资产，清了不可逆 |
| 桶被替换 | 拒绝 | 那个方块不是本实例建的 |

返回 `repaired: { dropped, adopted, refused }` 三个计数。

**内容层依赖结构层的产物**：`builtRange` 必须先由结构层探出来。只跑
`phase: "content"` 时 `builtRange` 是 0，扫不到任何桶——因此修复必须用 `phase: "all"`。

### 真机验证（`storage-live:repair`）

```
viaStorage=undefined     <- 方块已真空（确认清的是正确的桶）
beforeDangling=1         <- 检测到悬空
beforeVerdict=corrupt    <- 结论正确
dropped=1                <- 索引被删除
detectedDangling=true
droppedIndex=true
```

## 十六、`setType("air")` 不销毁方块实体数据（区域清理的必然后果）

**背景**：区域清理要求「建桶时若目标坐标原方块非空气，强制清成空气」。
这带来一个不清区域时不存在的场景：木桶会长在**别人容器**的位置上。

**实测结论**（来源：本文件第十节、探针 `storage-api:1115`）：

```
把方块 setType("air") 之后，引擎的方块实体数据不会立即销毁。
紧接着在同一位置 ensureBarrel 重建木桶，容器仍能读回旧内容。
实测：clearedDst=0（清理报告清空 0 格），但 before=occupied/diamond
```

**后果（若不处理）**：

1. 一个原本装着钻石的箱子被清成空气、再放成木桶，那些钻石会变成仓库里的
   **幽灵库存**——用户没存过却读得到；
2. `rebuild` 与统计会把它们算成已占用，`used` 从第一次建桶就偏大。

**修复**：`ensureBarrel` 在建桶成功后、返回之前，强制校验 27 格全空，
非空则逐格 `setItem(slot, undefined)`。这一步 MUST 位于调用方写占位物品之前，
放在之后会把占位物品也清掉。

实现见 `packages/item-storage/src/adapter/world.js` 的 `clearContainer`。

**为什么这不是「引擎 bug」**：方块实体数据的销毁时机没有文档保证。
把「切类型」当成「清空容器」是调用方的假设，不是引擎的承诺。

**教训**：这条风险是「强制清理区域」这个需求**自己引入**的。
不清区域时木桶不会长在别人箱子上；一旦开始强制清，这个场景就变成常态。
新增能力带来的新失败模式，需要在同一处设计里一并处理。

## 十七、七个领域事件的派发点与「锁外派发」

**背景**：七个事件在 `domain/events.js` 里声明完整、有单测，但 `storage.js`
**一处都没调用**——订阅者永远收不到任何东西。这是「规格已写、实现缺失」，
不是新需求。

**七个事件的派发点**：

| 事件 | 派发点 | 载荷关键字段 |
|---|---|---|
| `registered` | `register` 建实例后 | 实例名、维度、原点、高度、归属方 |
| `ready` | `register` 进入 READY 时 | 实例名、等待 tick 数 |
| `degraded` | `setLifecycle` 进入 DEGRADED 时 | 实例名、原因、失败次数 |
| `written` | `setItem` / `update` / `notifyChanged` 成功 | 实例名、句柄、类型、数量 |
| `taken` | `free` 成功且真的取走了真实物品 | 实例名、句柄、类型、数量 |
| `check-done` | `check` 完成 | 实例名、判定、问题数、扫描数 |
| `migrate-progress` | `migrate` 每搬完一桶 | 实例名、目标名、已搬、总数 |

**「锁外派发」是必须的，不是风格选择**：

`withLock`（`core/lock.js:61`）是**句柄级**锁，且冲突策略是「立即失败」。
若派发发生在锁内，订阅者在回调里对**同一句柄**发起写操作会得到 `busy`。
而「订阅者在 `written` 回调里更新自己的索引」是常见用法。

实现方式：把 `withLock(...)` 的结果先接住，释放后再派发。
`notifyChanged` 因为在锁内有多条提前返回路径，改用「锁内打标记、锁外统一派发」。

**踩过的坑**：事件 id 是 kebab-case（`itemstorage:check-done`），
派发器方法名是 camelCase（`checkDone`）。直接拿事件 id 当方法名会拿到
`undefined`，然后被可选链静默吞掉——表现与「只声明不派发」完全一样。
`storage.js` 里用 `KIND_TO_METHOD` 显式映射。

**`moveItem` / `swapItems` 刻意不派发事件**：它们改两个槽位，
复用 `written` 会一次调用派四个事件，语义混乱。需要细粒度通知时应新增专用事件。

## 十八、索引落盘与启动恢复（2026-12-09 实现补齐）

> 来源：变更 `2026-12-09-fix-item-storage-persistence`。全部结论由 Node 侧单测
> 与源码核验得出，**未进游戏**（改动全在 core/adapter 层，无游戏 API 语义依赖）。
> 复现：`node --test tests/item-storage.restore.test.mjs`、
> `node --test tests/item-storage.index-pages.test.mjs`。

### 18.1 真值划分：索引管归属，方块管状态

两类证据的能力不同，对账只能做「某一侧能证明的修正」：

| 字段 | 谁能证明 | 真值来源 |
| --- | --- | --- |
| 句柄 ↔ 槽位绑定 | 只有索引（真实物品无本库标记） | 绑定页 |
| 槽位代数 | 只有索引 | 代数页 |
| 槽位三态 | 方块（占位物品 nameTag 自带句柄） | 方块 |
| 已建桶数、占用数、分布 | 方块 | 方块 |

对账规则（`core/rebuild.js` 的 `reconcileIndex`）：

```
方块证明为空        -> 丢绑定，代数保留（防旧句柄复活）
占位物品可解析      -> 收养绑定 + 补齐代数（索引全丢时唯一能救回句柄的路径）
真实物品 + 有代数   -> 用代数合成句柄（代数页还在才有这条路）
真实物品 + 无代数   -> 只能是孤儿，只上报不猜
读不到（区块未加载） -> 绑定与代数原样保留
```

**「读不到」必须与「读到且为空」分开**：`scanBaseline` 用 `UNREADABLE` 常量表示前者。
把读取失败当空，会让对账误判「方块证明该格为空」从而丢掉有效绑定。

### 18.2 分页体积（实测，非估算）

动态属性单条上限 32767 字节。两个页面的**最坏情况**实测值：

| 页 | 每页容量 | 最坏体积 | 余量 |
| --- | --- | --- | --- |
| 绑定页 | 1024 条 | **18457 字节** | 44% |
| 代数页 | 8192 槽 | **8217 字节** | 75% |
| 清单 | 1 条 | 53 字节 | — |

绑定页最坏值按「页内序号取满配最大值 `64×16×16×27-1` + 句柄取 `FFFFFF`」计算。
`tests/item-storage.index-pages.test.mjs` 用最坏值断言，不按典型值估。

**注册表键没有分页**：`mctis:reg` 存全部实例，约 160 个满配长名实例会超限。

### 18.3 清单页数必须与分页同步（否则自愈路径整体失效）

**这是本轮修复的核心缺陷，也是最容易复发的**。

`persistGeneration` 立即写代数页（它决定句柄是否失效），但页数元数据若只在
`flushIndex()` 时写清单，就会出现「代数页在磁盘、清单说零页」：

```
清单 mctis:i.<name>.idx = {"bindingPages":0,"generationPages":0}
代数 mctis:i.<name>.gen.0 = {"version":1,"digits":"11"}   <- 数据其实在
restore 按清单读 0 页 -> generations 空 -> isStale 恒真 -> 全部句柄失效
```

时间窗实测（`FLUSH_INTERVAL_TICKS = 100`）：

| reload 时刻 | 清单状态 | reload 后 |
| --- | --- | --- |
| tick 0（刚写完） | 0 页 | 句柄全部 invalid |
| tick 50（未到间隔） | 0 页 | 句柄全部 invalid |
| tick 200（已过间隔） | 1 页 | 句柄全部可用，数据完好 |

即 **reload 落在最后一次写入后 100 tick（5 秒）内就丢索引**。

修法两条并用：

1. **页数增长时立即写清单**（`persistManifest()`）：页数变化是低频事件
   （每 1024 条绑定 / 8192 槽 +1 页），不是每次操作都写，不破坏「批量刷写」约束。
2. **加载时清单与键名枚举取 max**：键名形如 `mctis:i.<name>.bind.<页号>`，
   枚举一次即可，比「丢全部句柄」便宜得多。取 max 而非只信枚举，是因为清单
   可能记录比实际键更多的页（某页写失败但清单已更新）。

### 18.4 自愈能力的分层边界

| 丢失内容 | 能否自愈 | 依据 |
| --- | --- | --- |
| 绑定页 | **能**（保留态） | 占位物品 nameTag = `mctis:<句柄>:<owner>`，可解析收养 |
| 绑定页 | **能**（占用态，代数页在） | `ordinalToHandle(ordinal, generation)` 合成 |
| 绑定页 + 代数页 | **不能**（占用态） | 无任何标记可反推，只能上报孤儿 |
| 清单键 | **能** | 键名枚举反推页数 |

**局限**：占用态的真实物品没有任何本库标记，`ItemStack.setDynamicProperty` 只对
不可堆叠物品生效（`index.d.ts:14646-14650`），不能作为通用载体。因此「从方块
完整重建句柄表」原理上不成立，索引必须持久化。

## NBT 保真：脚本读不到什么、怎样验证它没丢

> 查证时间：2026-12-09（1.21.130 / `@minecraft/server` 2.5.0-beta）。
> 来源：`storage-api` 组的 `nested-*` 与 `tmp-item-components` 探针，真机实测。
> 结论用于 `openspec/changes/archive/2026-12-09-fix-item-storage-nbt-loss`。

### Script API 没有 NBT 接口

`grep -n "NBT\|nbt\|customData\|userData"` 在 `node_modules/@minecraft/server/index.d.ts`
零命中；`ItemComponentTypeMap`（`index.d.ts:3155-3178`）只暴露 9 类物品组件。
地图连组件都没有（`grep map` 只命中**方块**组件 `minecraft:map_color`）。

**推论**：凡是引擎能存进方块容器、而脚本读不出来的数据（地图内容、潜影盒内部物品、
成书页内容），**只能靠「把整个 `ItemStack` 原样交给容器」保留**。
「读出字段再重建」对这类数据原理上不可能。

### 哪些物品的 `minecraft:inventory` 组件可用

实测（探针 `storage-api:tmp-item-components`，1.21.130）：

| 物品 | 物品形态 | 掉落物形态 | `clone()` 后 |
|---|---|---|---|
| `minecraft:undyed_shulker_box` | **无** | **无** | **无** |
| `minecraft:white_shulker_box` | 无 | — | — |
| `minecraft:bundle` | **有** | — | — |
| `minecraft:written_book` | 无（但有 `minecraft:book`） | — | — |
| `minecraft:filled_map` | 无 | — | — |

**潜影盒内部物品用脚本读写不了**——注意 `ItemInventoryComponent` 的 JSDoc
只说它挂在「Storage Item」组件上，潜影盒不在其列。**收纳袋可以**。

### 怎样验证「脚本读不到的数据没丢」

**判据 MUST 建立在脚本读不出来的数据上**，否则判据恒真、抓不到回归。

`ItemStack.setDynamicProperty` / `getDynamicProperty` 是**脚本可读写**的接口，
用它当判据只能证明「脚本能读的那部分还在」，恰好绕开要保护的对象。
（它的另一条限制见上文：只对不可堆叠物品生效。）

可用的两条工序：

1. **取得带真 NBT 的物品**：放容器方块 → 用方块容器接口装内容 →
   `setblock <x> <y> <z> air destroy` → 掉落物实体上的 `ItemStack`
   就是带引擎内部数据的真物品。
2. **放回世界读容器**：物品塞进模拟玩家主手 →
   `useItemInSlotOnBlock(槽号, 目标方块, Direction.Up)` → 读新方块容器内容比对。

实测边界：

| 操作 | 结果 |
|---|---|
| `block.setType("air")` 摧毁方块 | **不产生掉落物**（`drops=0`），不走破坏逻辑 |
| `setblock ... air destroy` | 产生掉落物（`drops=1`，`typeof clone === "function"`） |
| `block.setType(潜影盒)` 放回 | 只建**空容器**（`size=27`、内容为空），不装物品数据 |
| 假人目标方块放脚下 | `used=true` 但世界无变化——假人有碰撞箱，等于往自己身上放 |
| 假人目标方块放身前 2 格 | 正常放置 |
| `useItemInSlotOnBlock` vs `useItemOnBlock` | 后者会把**整叠物品清空**（8→absent），前者只扣 1 |

**阴性对照 MUST 有**：用「只保留 `typeId` + `amount` 的重建」走同一套流程，
读回的容器必须为空。若对照也「通过」，说明判据无效。

### `clone()` 是深拷贝

`ItemStack.clone()` 带走全部自定义数据（`index.d.ts:14382`「Creates an exact copy
of the item stack, including any custom data or properties」）。

实测（`storage-api:clone-deep`）：克隆一个装 2 格的收纳袋，清空克隆的第一格后，
**原件内容不变**、克隆内容变了、两者是不同对象——三者同时成立才算深拷贝。
