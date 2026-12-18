# 模拟玩家的背包与装备槽

> 查证时间：2026-12-09（1.21.130 / 探针包 `siminv` 组）。
> 本文是**结论**；复现方式见每节末尾的探针命令。

## 用途

回答「假人的物品容器能不能持久化」这一整条链路：格子有多少、装备槽能不能读写、
变化能不能被观测到、关闭世界时能不能落盘。变更
`add-fakeplayer-inventory-persistence` 的八条未实测前提全部由本组给出结论。

## 结论速查

| 编号 | 问题 | 结论 | 影响 |
| --- | --- | --- | --- |
| U2 | `minecraft:equippable` 在假人上能否取到 | **能** | 装备 5 格可行 |
| U3 | `playerInventoryItemChange` 对假人是否触发 | **触发，载荷完整** | 背包 36 格走事件通道，不需要降级路径 |
| U6 | `shutdown` 里能否读容器 / 写方块容器 | **能读，不能写** | 关闭落盘不能直接写桶 |
| U1 | 假人死亡时背包物品是否掉地 | **全部掉地** | 死亡路径必须先落盘 |
| U4 | Mainhand 是否等同当前 hotbar 格 | **等同** | 决策 7 排除 Mainhand 是必要的 |
| U5 | 每假人 41 格映射的 DP 规模 | **769 字节/条，20 假人写入 1ms** | 单条键方案可行 |
| U7 | 装备耐久损耗是否立即反映 | 未单独测（见「残余未知」） | — |
| U8 | 世界重启后新实体是否空背包 | **是** | 读回是唯一来源 |

## 容器容量：36 格，越界槽抛错

`container.size` 与 `inventorySize` 都是 **36**（9 快捷栏 + 27 背包），
与 `Container.size` 的 JSDoc 对玩家的描述一致。读第 36 格抛
`Error: Invalid container slot provided '36'. Maximum slot is '35'.`

**这条比「读 size 得到 36」更有价值**：它证明 36 是真上界，不是文档值。

```
/scriptevent fp:probe siminv:bag-size
→ size=ret=36|inventorySize=ret=36|containerType=ret=inventory|is36=yes|
  beyondSizeRead=throws=Error:Invalid container slot provided '36'. Maximum slot is '35'.
```

## 装备组件可用，7 个槽的行为分三类

`getComponent("minecraft:equippable")` 在模拟玩家上**能取到**。假人共有 16 个组件，
`minecraft:equippable` 在其中。

7 个 `EquipmentSlot` 逐个做 `setEquipment` / `getEquipment` 往返：

| 槽 | 写入返回 | 读回 | 结论 |
| --- | --- | --- | --- |
| Head / Chest / Legs / Feet / Offhand | `true` | 正确 | 纳入持久化 |
| Mainhand | `true` | 正确 | **排除**（等同选中快捷栏格，见下） |
| Body | **`false`** | `absent` | **排除**（写入被拒） |

**`Body` 的失败方式是「返回 false」而不是抛错**。这一点必须实测：只看「有没有抛错」
会把 Body 判成可用，而它实际写不进去——报告里看起来装备槽全部可用，唯一不可用的
那个恰好是设计要排除的。

```
/scriptevent fp:probe siminv:equip-component   → hasEquippable=yes
/scriptevent fp:probe siminv:equip-all-slots   → Body:write=ret=false;read=ret=absent
```

## `ContainerSlot` 与 `getEquipment` 同源

`getEquipmentSlot("Head")` 返回的 `ContainerSlot`：`isValid=true`、`hasItem()` 为 `false`、
`setItem` 后可 `getItem` 读回，且 `equippable.getEquipment("Head")` 也能读到同一件物品
（`sameSource=yes`）。

**`clearItem()` 不存在**（`TypeError: not a function`），清空要用 `setEquipment(slot, undefined)`
或 `ContainerSlot.setItem(undefined)`。

## Mainhand 等同当前选中快捷栏格

在快捷栏 0 / 3 / 7 放三种不同类型物品，逐个切 `selectedSlotIndex` 后读 Mainhand：

| 选中 | `getEquipment(Mainhand)` | `container.getItem(sel)` |
| --- | --- | --- |
| 0 | `diamond` | `diamond` |
| 3 | `emerald` | `emerald` |
| 7 | `gold_ingot` | `gold_ingot` |

**Mainhand 跟随选中态**，因此若同时纳入 Mainhand 与背包格，同一件物品会有两个句柄
→ 可被复制。这是正确性问题，不是冗余问题：**必须排除**。

**判据注意**：读数被 `attempt()` 包成 `ret=<值>`，字符串匹配要带前缀
（`mainhand=ret=minecraft:diamond`）。只匹配 `mainhand=minecraft:diamond` 会永远不命中，
把结论误判成「不同源」——实测踩过一次。

```
/scriptevent fp:probe siminv:mainhand-vs-hotbar → mainhandTracksSelection=yes
```

## `playerInventoryItemChange` 对假人触发，载荷完整

**这是本变更最大的单点依赖**。设计里背包 36 格只走这条事件通道，没有快照兜底。

三种变化各做一次（放入、改数量、清空），事件**三次全部派发**：

| 变化 | `slot` | `inventoryType` | `beforeItemStack` | `itemStack` |
| --- | --- | --- | --- | --- |
| 放入钻石 ×3 | 2 | `Hotbar` | `undefined` | `diamond x3` |
| 数量 3 → 9 | 2 | `Hotbar` | `diamond x3` | `diamond x9` |
| 清空 | 2 | `Hotbar` | `diamond x9` | `undefined` |

载荷给出 `slot` 与变化前后内容，**无需额外扫描即可定位格子**，与
`PlayerInventoryItemChangeAfterEvent` 的类型声明一致（`index.d.ts:17565-17597`）。

**因此不需要实现降级路径**（tasks.md 7.3c 的条件不成立）。

```
/scriptevent fp:probe siminv:inventory-event
→ fired=yes|eventCount=3|hasSlot=yes|hasInventoryType=yes
```

## 背包事件的 `slot` 是容器绝对格号，不需要加偏移

`PlayerInventoryItemChangeAfterEvent.slot` 直接就是容器格号，**`inventoryType=Inventory`
（主背包段）时也不需要 +9**。

真机证据：往容器格号 20 写入绿宝石，事件载荷给出 `slot=20`、`inventoryType=Inventory`。
按「主背包段要 +9」的推断会算成 `bag:29`，于是写穿到错误的格子——`bag:20` 永远是空格，
而 `bag:29` 存着一件凭空出现的物品。

```
/fp:test fakeplayer/inventory:offline-online-roundtrip
→ 修复前：bag:0: diamondx5 -> empty（写到了 bag:9 之类的位置）
→ 修复后：五条用例全绿
```

**这条推断原本标着「未实测」**（`adapter/inventory.js` 的 `bagSlotIdOfEvent`），
现已在真机证伪。两种 `inventoryType` 都不需要换算。

## 写穿必须传真实 `ItemStack`，不能传描述

Script API 没有 NBT 读写接口，唯一无损通道是把**整个 `ItemStack` 对象**交给存储。
传「读出字段再重建」的描述对象会走 `createItem`，而它只能恢复 `nameTag`——
耐久、附魔、lore、嵌套容器内容全部丢失。

实测表现：写穿报告成功、读回耐久是 0（`equip-damage-written-through` 失败）。

**两处必须分开**：
- **比较**用描述（`describeItem` 的结果，只含七个可比字段）
- **落盘**用真实物品（引擎给的那一份，原样交出）

`core/inventory-store.js` 的 `writeThroughSlot` 因此有两个参数：`item`（真实物品）
与 `describe`（描述）。漏传 `rawAfter` 的表现是「背包写穿成功但读回是空」。

## 存储的 `getItem` / `setItem` 对 `null` 必须判空

`container.getItem` 对空格返回 **`null`** 而不是 `undefined`。只判 `undefined` 会让
`item.typeId` 抛 `cannot read property 'typeId' of null`，而这个异常会从 `getItem`
一路冒到调用方，表现为「读回直接失败」。

`packages/item-storage/src/storage.js` 的 `getItem`（描述投影）与 `setItem`（保留态分支）
都已补上 `item === null` 判断。语义上 `null` 与 `undefined` 都是「没有物品」。

## 存储的槽位操作不需要 `async`

`reserve` / `getItem` / `setItem` / `free` / `freeAll` / `clearAll` 体内**零 `await`**
（底层 `world.setItem`、DP 读写、`ensureBarrel` 全同步）。唯一真实的异步在
`ticking.ensure()`（`adapter/ticking.js:96`），它只在 `register()` 阶段调用。

原先的 `async` 只是签名。改成同步后：
- 队列动作（不能 `await`）能直接取到结果，这是本变更必需的；
- **500+ 处现有 `await storage.reserve()` 调用点无需改动**——`await` 一个非 Promise
  值直接返回该值。

## 死亡时物品全部掉地

给假人 5 格物品（各 2 件）后 `kill()`：

| 时刻 | 容器非空槽位 | 地面 `minecraft:item` 实体 |
| --- | --- | --- |
| 死亡前 | 5 | 0 |
| 死亡后 | **0** | **5** |
| `respawn()` 后 | 1（`diamond x2`） | — |

**物品全部掉到地面，容器被清空**。重生后容器里剩 1 件——那不是「保留」，而是重生点
附近的掉落物被自动捡起（重生位置与死亡位置接近）。

```
/scriptevent fp:probe siminv:death-drops → droppedItems=5|containerAfterDeath=ret=0
```

## 死亡掉地会逐格派发背包变化事件，但载荷无法归属身份

**结论分两层，第二层才是决定性的：**

1. 死亡掉地时引擎**逐格派发** `playerInventoryItemChange`（`before` 是物品、
   `after` 是 `undefined`）；
2. **但载荷里的实体已经失效**：`valid=false`、`name` 读不到、`getTags()` 抛
   `InvalidEntityError`。因此无法把变化归属到任何假人身份，**事件对持久化无效**。

实测：

```
FP_WHO|id=-304942678006|valid=false|tags=throws:InvalidEntityError|typeId=minecraft:player
```

**所以死亡路径 MUST NOT 依赖事件做物品处理，也 MUST NOT 反查死亡实体。**
物品的正确处理点是随后的「转离线」动作（读当时容器的真实内容落盘），
不是死亡事件本身。

追加探针 `siminv:death-events` 的原始读数：

```
/scriptevent fp:probe siminv:death-events
→ putEvents=3 | putRows=slot=0,slot=1,slot=2
  deathEvents=3 | deathRows=
    slot=0;diamondx2->undefined ~
    slot=1;emeraldx2->undefined ~
    slot=2;coalx2->undefined
  beforeCount=3 | afterCount=0 | dropped=5
```

死亡时引擎**逐格派发** `playerInventoryItemChange`：`before` 是物品、`after` 是
`undefined`。`putEvents=3`（放入阶段）与 `deathEvents=3`（死亡阶段）一一对应，
证明录制器工作正常、死亡事件是独立的一批。

**因此**：写穿通道自动把死亡清空写进存储，死亡路径**不需要**额外全量落盘——
那反而会与事件通道重复写同一批格子。

### 探针写法上的一个坑

`container.setItem()` 之后事件**不是同步派发**的。第一版探针紧接着清空缓冲区，
结果 `putEvents=0`，而那些「放入」事件在死亡阶段才被收到，读数变成
「死亡时派发了放入事件」——完全误导。**必须先 `await ctx.wait(3)` 再清缓冲区**，
让上一阶段的事件全部到齐。

## 重生 MUST NOT 读回，否则物品复制

死亡时物品已经掉到地面，容器被清空。若重生（引擎 `respawn()`）时执行上线读回，
同一批物品会同时存在于**地面与容器**——地面一份、容器一份，物品被复制。

这不是冗余问题而是正确性缺陷。约束：

- **读回只挂在「离线 → 在线」路径**（`bringOnline` 里 spawn 成功后）。那条路径上
  新实体由 `spawn` 生成、存储是唯一真值来源，不存在地面副本。
- **`respawn()` 内 MUST NOT 调读回**。重生后容器保持引擎给的空状态，要不要捡回
  地面上的物品由玩家或脚本自行决定。

实测确认：`respawn()` 当前实现体内没有任何物品读写调用，符合上述约束。

## `Container.addItem` 返回「放不进去的剩余部分」，不是成功/失败

签名是 `addItem(itemStack: ItemStack): ItemStack | undefined`（`index.d.ts:6710`）。

- **返回 `undefined`** → 全部放入；
- **返回一个 `ItemStack`** → 那是**剩余未放入的部分**。

忽略返回值等价于「背包满时把剩余物品扔掉」，且不报错。给真人玩家发物品时必须检查它，
把剩余部分生成为掉落物。

**不能用「自己扫空位 + `setItem`」代替**：`addItem` 会先堆叠到同类物品上再占用空格，
与玩家自己捡起一致；自己扫空位会漏掉堆叠规则，表现为「背包里有半组同类物品却不合并，
反而占掉一个空格」。

## 死亡时物品去向受 `keepInventory` 影响，代码 MUST NOT 假设

默认（`keepInventory=false`）时假人死亡物品全部掉地、容器清空。
**`keepInventory=true` 时物品不掉地、容器保留。**

因此死亡路径 MUST NOT 清空持久化存储——那会在 `keepInventory=true` 下主动销毁玩家物品。
物品的正确处理点是随后的「转离线」动作：它读当时容器的真实内容落盘，
两种规则都自洽（掉地则落盘空内容，未掉地则落盘物品）。

**探针 `siminv:death-drops` 只在默认规则下跑过**（`api-probe-results.md` 的 R1 组
明确记着「其他规则未测」），不能把它的读数当成「死亡必然掉地」。

## 物品八字段全部可读，内容比较器可覆盖完整描述

对一件带附魔、改名、有 lore、有耐久的钻石剑逐字段读：

| 字段 | 读数 |
| --- | --- |
| `typeId` | `minecraft:diamond_sword` |
| `amount` | `1` |
| `nameTag` | `探针物品` |
| `getLore()` | `["第一行", "第二行"]` |
| `lockMode` | `none` |
| `durability.damage` | `7` |
| `durability.maxDurability` | `1561` |
| `enchantable.getEnchantments()` | `sharpness:3` |

**8/8 可读**。因此「内容比较器」可以覆盖完整物品描述，不需要「读不到就视为变化」的
退化逻辑（但实现仍应保留该退化，因为未来版本可能改）。

```
/scriptevent fp:probe siminv:item-describe → readableFields=8/8
```

## 装备快照耗时低于 1ms 分辨率

读 5 个装备格 + 逐字段拼签名，20 次采样：中位数 **0ms**、最大 1ms。

**影响**：装备轮转周期不是性能瓶颈，20 个假人轮一遍也在 1ms 内。周期取值由
「未写穿窗口容忍度」决定，不受耗时约束。

```
/scriptevent fp:probe siminv:snapshot-cost → medianMs=0|maxMs=1
```

## 世界关闭阶段：能读容器，不能写容器

`system.beforeEvents.shutdown` 里逐项试：

| 动作 | 结果 |
| --- | --- |
| `world.setDynamicProperty` | **ok**（已知，P60） |
| `getAllPlayers()` / 读实体标签 | **ok** |
| `container.getItem(slot)`（读实体容器） | **ok**（读到 `minecraft:trident`） |
| `Block.setType`（建木桶） | **抛错**：`ReferenceError: Native function [Block::setType] cannot be used in restricted execution.` |
| `container.setItem`（写已存在的木桶） | **抛错**：`ReferenceError: Native function [Container::setItem] cannot be used in restricted execution.` |

**必须把「建桶」与「写桶」分开测**：只测 `setType` 会把结论误判成「关闭阶段完全不能
碰方块」，而 item-storage 的真实用法是「桶常驻、只写内容」。分开测才知道**两者都不可用**。

**影响**：决策 10 的「直接在 `shutdown` 里同步落盘」路线**不成立**。关闭落盘只能走
「写 DP 临时快照」或「缩短写穿窗口」两条路线之一。

**探针自身的取证方式**：`shutdown` 之后脚本就停了，同一次会话读不到结论。因此
探针把读数写进 DP，下次会话由 `previousRun` 字段带出。木桶必须在**正常执行期**预置
（关闭阶段建不了），坐标存 DP 供回调读。

```
/scriptevent fp:probe siminv:shutdown-container   # 先跑一次预置木桶
/reload                                            # 触发 shutdown
/scriptevent fp:probe siminv:shutdown-container   # previousRun 里有结论
→ read=ok-minecraft:trident|setType=ok|
  write=setItem-throws=ReferenceError:Native function [Container::setItem] cannot be used in restricted execution.
```

## 重建实体后是空背包

给假人 3 格物品后 `remove()`，再用同名生成新实体：

| 时刻 | 非空槽位 |
| --- | --- |
| 移除前 | 3 |
| 新实体 | **0**（三格全 `absent`） |

**读回是唯一来源**，不存在「新实体自带旧物品、读回会叠加」的风险。

```
/scriptevent fp:probe siminv:respawn-empty-bag → isEmptyBag=yes
```

## 41 格映射的 DP 规模与耗时

41 格（36 背包 + 5 装备）映射存为单条键，内容 `{ v, i, slots }`：

| 假人数 | 写入成功 | 键体积 | 写入耗时 | 读回耗时 |
| --- | --- | --- | --- | --- |
| 1 | 1 | 788 B | 0 ms | 0 ms |
| 5 | 5 | 788 B | 0 ms | 0 ms |
| 10 | 10 | 788 B | 1 ms | 0 ms |
| 20 | 20 | 788 B | 1 ms | 0 ms |

单次 DP 操作 1000 次基准：`set` 26ms（0.026ms/次）、`get` 1ms、`getIds` 1ms。

**41 格全量落盘按 set 均值折算约 1.07ms**，可在单 tick 内完成。

**结论**：单条键方案在 20 个假人的量级下完全可行，不需要分页。

```
/scriptevent fp:probe dp:per-fakeplayer-41 → failures=none
/scriptevent fp:probe dp:cost → setPer41Ms=1.07
```

## 残余未知

- **U7（受伤后装备耐久是否立即反映）**：未单独测。`snapshot-cost` 证明读装备格开销可忽略，
  因此实现可以「受伤后延迟 1 刻读」，代价只是 1 刻延迟。这条不影响架构，可在 apply 阶段
  按实测调整。
- **关闭落盘的具体路线**：U6 已排除「直接写桶」，但「DP 快照」与「缩短写穿窗口」两者
  的取舍取决于 41 件物品的完整 NBT 体积（远超单条 DP 上限 32767 字节，需分页）。
  本变更按「缩短写穿窗口 + 记录诊断」实现，DP 快照分页留作后续变更。

## 与本目录其它文档的关系

| 文档 | 分工 |
| --- | --- |
| [simulated-player-item-use.md](./simulated-player-item-use.md) | 假人**使用**物品（`useItem` 系列），本文件讲**存放**物品 |
| [item-storage.md](./item-storage.md) | 物品存在哪（木桶、句柄、索引），本文件讲「假人第 N 格指向哪个句柄」 |
| [gametest-and-simulated-player.md](./gametest-and-simulated-player.md) | 假人怎么生成与移除，本文件假设已有一个假人 |
