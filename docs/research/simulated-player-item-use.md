# 模拟玩家使用物品（`useItem` 系列）

> 查证时间：2026-12-08。依据：探针组 `simitem` 的真机实测（`docs/research/api-probe-results.md` 的「组 simitem」）。
> 本文是**结论**，原始日志行在同文件的 SI1–SI20。

## 用途

回答「假人怎么用物品」这一整条链路：能不能用、用起来发生什么、各类物品要分几步、
事件是否派发。假人（`SimulatedPlayer`）的物品能力**全部来自 `@minecraft/server-gametest`**，
`@minecraft/server` 里一处都没有。

## 四个入口

全部在 `SimulatedPlayer extends Player` 上（`server-gametest/index.d.ts:521`）：

| 方法 | 签名 | JSDoc 关于返回值 | 消耗物品 |
| --- | --- | --- | --- |
| `useItem` | `(itemStack: ItemStack) => boolean` | 只写「Does not consume the item. Returns false if the item is on cooldown」 | **不消耗** |
| `useItemInSlot` | `(slot: number) => boolean` | 无 `@returns` | **扣 1**（生存） |
| `useItemOnBlock` | `(itemStack, blockLocation, direction?, faceLocation?) => boolean` | 「Returns true if the item was used」 | **按传入 `amount` 写回槽位**（见下） |
| `useItemInSlotOnBlock` | `(slot, blockLocation, direction?, faceLocation?) => boolean` | 同上 | **扣 1**（生存） |

两个 `OnBlock` 版本都要求目标方块**实心**（JSDoc: "The block at the specified block location must be solid"）。

**`stopUsingItem(): ItemStack | undefined`** 是唯一有明确 `@returns` 的方法：
「Returns the item that was in use. Undefined if no item was in use.」

## 最容易踩的坑：`useItemOnBlock` 把传入 `amount` 写回槽位

**这不是 bug，是特性。** 脚本 API 本来就能用 `new ItemStack(...)` 凭空造物品，
`useItemOnBlock` 只是把传入的那份物品堆当作**权威来源**写回玩家手持槽位。

实测（生存模式，槽内与传入数量交叉）：

| 槽内 | 传入 | 放之后 | 净变化 |
| --- | --- | --- | --- |
| 1 | 1 | `empty` | −1 |
| 1 | 8 | x7 | **+6** |
| 1 | 64 | x63 | **+62** |
| 8 | 1 | `empty` | **−8** |
| 64 | 1 | `empty` | **−64** |
| 8 | 8 | x7 | −1 |

- **只有传入数量 == 槽内数量时**，才恰好表现为「扣 1」。
- 传入 > 槽内 → 槽位被写成更大的数（看起来像复制）
- 传入 < 槽内 → 槽位被写成更小的数（看起来像丢失）

**为什么不算漏洞**：`new ItemStack` 本身已能凭空造物，脚本侧没有守恒约束。
把它当「刷物 bug」上报是**定性错误**——真正的结论是「该方法的语义是写回，不是扣减」。

**边界**（`passby-dup-scope` 实测）：

| 入口 | 是否写回 |
| --- | --- |
| `useItem` | **不写回**（槽 1 传 64 → 仍 x1；槽 64 传 1 → 仍 x64） |
| `useItemInSlot` | **不写回**（正常扣 1） |
| `useItemOnBlock` | **写回**（创造模式下同样） |

**结论**：假人放方块**优先用 `useItemInSlotOnBlock(slot, ...)`**，它只传槽号，没有这个坑。

## 传参怎么传

| 传法 | 类型 | 是否被接受 |
| --- | --- | --- |
| `container.getItem(slot)` | `ItemStack`（**快照**） | ✅ |
| `container.getItem(slot)?.clone()` | `ItemStack` | ✅ |
| `new ItemStack(typeId, n)` | `ItemStack`（孤立堆） | ✅ |
| `container.getSlot(slot)` | `ContainerSlot` | ❌ 抛 `InvalidArgumentError: Expected type: ItemStack` |

`Container.getItem` 的 JSDoc（`index.d.ts:6774–6782`）明写它返回**快照**：
「This method does not change or clear the contents of the specified slot. To get a
reference to a particular slot, see `Container.getSlot`.」——但 `getSlot` 返回的
`ContainerSlot` **不能**当 `ItemStack` 传给这些方法。

**因此「传引用」在这套 API 里并不存在**：`getItem` 是快照，`getSlot` 不被接受。
箱子里那叠石头（`block.getComponent("minecraft:inventory").container.getItem(0)`）
与 `new ItemStack` 在 `useItemOnBlock` 眼里**完全等价**——实测两档读数一致，
且**箱子里的数量不变**。

## 槽位语义

`useItemInSlot(slot)` 只对**快捷栏 0–8** 生效：

| 槽 | 选中态变化 | 返回 | 效果 |
| --- | --- | --- | --- |
| 0（已选中） | 0→0 | `true` | 投出，扣 1 |
| 3（未选中） | **0→3** | `true` | 投出，扣 1，**自动改选中态** |
| 9（背包区） | 0→0 | **`false`** | 无效果 |
| 空槽 / 99 / -1 | — | **`false`** | 不抛错 |

玩家容器 36 槽 = 9 快捷栏 + 27 背包（`Container.size`）。

## 物品分三类，用起来步数不同

### 单次触发（雪球 / 鸡蛋 / 风弹 / 末影珍珠 / 喷溅药水）

`useItem` 一次即出实体。判据用 `entitySpawn` 事件（生成那一刻派发，不依赖区块是否
仍加载），`getEntities` 只作辅助——**投掷物飞出 32×32 常加载区就消失**，单点采样会误判。

投掷物存活约 31 刻内消失（风弹最快约 15 刻）。

### 两阶段：松手触发（弓 / 三叉戟）

```
useItem → 等够最短蓄力 → stopUsingItem() → 产物在松手后 1 刻出现
```

- **不松手就永远不发射**（等 40 刻也不出）
- 最短蓄力：**弓 3 刻**（2 刻不出）、**三叉戟 10 刻**（5 刻不出）
- 产物在松手后 **1 刻**才出现，不是同刻

### 两阶段：自动完成（饮用型药水）

`useItem` 后引擎 **33 刻**自动完成，`itemCompleteUse` 派发，物品变
`minecraft:glass_bottle`。**脚本不需要松手**；此时再调 `stopUsingItem()` 返回 `undefined`。

中断（等 5 刻就 `stopUsingItem`）**不消耗**物品。

### 两次独立调用（鱼竿）

抛竿、收杆是**两次 `useItem`**：第一次出 `fishing_hook`，第二次让钩子消失。
中间不需要等。

### 三种两阶段形态对比

| 形态 | 代表 | 阶段二由谁触发 |
| --- | --- | --- |
| 松手触发 | 弓、三叉戟 | 脚本调 `stopUsingItem()` |
| 自动完成 | 饮用型药水 | 引擎 33 刻后自动 |
| 两次调用 | 鱼竿 | 再调一次 `useItem` |

### 对方块使用的两类：判据不同，不能合并

对方块使用的物品分两类，**执行方式相同（`useItemInSlotOnBlock`）、成功信号不同**：

| 类别 | 代表 | 数量 | 耐久 | 其它 |
| --- | --- | --- | --- | --- |
| 方块放置 | 石头、木板 | **−1** | — | 目标位置出现方块 |
| 工具对块 | 打火石、骨粉、萤石 | **不变** | **+1** | 方块或方块状态变化 |

实测打火石（探针 `simitem:flint-and-steel`）：

```
ret=true   durability 0→1   方块 air→fire   amount 不变
```

**若把工具对块并入方块放置、用「数量减少」判定，打火石每次都会误判为失败。**
因此策略表必须把两类分开（实现见 `core/item-strategy.js` 的 `PLACE` / `TOOL_ON_BLOCK`）。

### 未知物品的 fallback：先对块、后直接使用

顺序不能颠倒。对块使用有「数量减少」或「耐久变化」这种单一明确信号；直接使用常出现
返回 `true` 却无任何世界变化的情形（见下节）。先试信号强的那条，能少走一次判定。

判据取**世界变化**，不取返回值。各信号之间是「或」：方块放置只变数量、工具对块只变耐久。

## `useDuration` 不是蓄力时长

弓与三叉戟的 `itemStartUse.useDuration` 都是 **72000**，而实际最短蓄力是 3 / 10 刻。
这个字段是**上限**，不是「需要多久」。真正的已蓄刻数要用
`itemReleaseUse.useDuration` 与 72000 的差反推。

## 事件面

模拟玩家使用物品**会派发** `itemUse`，before 与 after **同刻各一条**，
`cancel` 可写且**真能拦住**（写了 `true` 后世界无变化、after 也不派发），
但 **`useItem` 的返回值不受 cancel 影响**（仍返回 `true`）。

> 这一条推翻了 `api-probe-results.md` 原先的「未验证项」——那里把 P73
> （`interactWithEntity` 恒 false）的结论外推成了「模拟玩家无法使用物品」，
> 属推断而非实测。**两者不可互相外推**：同一个假人 `interactWithEntity` 返回
> `false`，而 `useItem` 返回 `true` 并真的投出物品。

| 事件 | 模拟玩家触发时是否派发 |
| --- | --- |
| `itemUse`（before / after） | ✅ 同刻各 1 条 |
| `itemStartUse` | ✅（弓/三叉戟/药水/鱼竿） |
| `itemStopUse` / `itemReleaseUse` | ✅（松手类） |
| `itemCompleteUse` | ✅（药水自动完成） |
| `itemStartUseOn` / `itemStopUseOn` | ✅（对块使用） |
| `entitySpawn` | ✅（投掷物、鱼钩、三叉戟） |

字段名注意：`itemStopUseOn` **没有** `blockFace`；`projectileHitEntity` 的被打实体
要从 `getEntityHit()` 取（事件本身无 `entity` 字段）。

## 游戏模式

夹具生成时请求 `GameMode.Survival`（`packages/game-kit/src/simulated-player.js:73`），
回读确认**确实是 Survival**，且 `setGameMode` 可切创造。

消耗行为随模式变化：**生存扣 1、创造不扣**（`consume-creative-vs-survival` 实测）。
因此记录任何「消耗」结论时**必须标明模式**。

## 菜单呈现物品信息的 API 边界

写「让玩家选一件物品来用」的界面时，以下四条约束都实测过，绕不开。

### `dropdown` 的选项只能是一段文本

`@minecraft/server-ui` 的签名是：

```typescript
dropdown(
  label: RawMessage | string,
  items: (RawMessage | string)[],
  options?: { defaultValueIndex?: number, tooltip?: RawMessage | string }
)
```

`items` 每项**只能是文本，没有逐项描述字段**（无 `description` / `tooltip` 之类的扩展位）。
想让每个物品显示名称、耐久、附魔，只能把它们拼进 `label` 本身。

### 选项标签是单行渲染，`\n` 会显示成可见字符

真机截图确认：把 `\n` 写进选项标签，界面上会显示成一个可见的特殊符号，不会换行。
因此详情必须压在一行内，用分隔符与颜色区分。

### 全角空格 U+3000 在真机字体里渲染成方框

用它做视觉间隔会显示成乱码状的方块。段间分隔必须用普通空格（U+0020）。

### 附魔标识与语言键是两套命名，不能直接拼

| 附魔标识（`Enchantment.type.id`） | 语言键 |
| --- | --- |
| `sharpness` | `enchantment.damage.all` |
| `unbreaking` | `enchantment.durability` |
| `impaling` | `enchantment.tridentImpaling` |
| `efficiency` | `enchantment.digging` |
| `protection` | `enchantment.protect.all` |

拼 `"enchantment." + id` 会显示成未翻译的键名。原版 `zh_CN.lang` 里 `enchantment.*`
共 42 条（不含 `enchantment.level.*`），维护一份 id → 键的映射表即可
（实现见 `core/enchantment-key.js`，44 条，含 `lunge` 等新版附魔）。

### 物品名颜色读不到

游戏内物品名按稀有度着色（普通白、稀有金、史诗紫），但脚本层拿不到稀有度：
`ItemStack` 无该属性、`ItemComponentTypes` 只有 9 种且无 rarity、原版语言文件的物品名
也不带 `§` 色码。复现它要维护上千条稀有度表且随版本失效，因此名称用默认色，
只给数量、耐久、附魔着色。

## 复现

```bash
pnpm run sync:probe
curl -X POST http://127.0.0.1:19133/command -d '{"command":"reload"}'
curl -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe simitem"}'
# 单条：/scriptevent fp:probe simitem:passby-onblock
```

```bash
export FP_LOG=$(pnpm run -s logpath)
# 不要用 grep "ok=1"：observe 用例的 kind 是 observed，探针行恒为 ok=0
grep "case=simitem:" "$FP_LOG" | grep "kind=observe"
```

## 未验证

- 末影珍珠的**传送**效果（31 刻内珍珠仍在飞，假人位置与生命值未变）
- 喷溅/滞留药水**对范围内生物**的作用（没放对照实体）
- 蓄力时长与**伤害**的关系（只测了「发不发」）
- `projectileHitBlock` / `projectileHitEntity` 是否派发（前者读数不可用，后者未测）

## 来源

- 类型声明：`node_modules/@minecraft/server-gametest/index.d.ts:1018–1113`（四个物品方法 + `stopUsingItem`）
- `Container.getItem` 快照语义：`node_modules/@minecraft/server/index.d.ts:6774–6821`
- 原始实测：`docs/research/api-probe-results.md`「组 simitem」SI1–SI20
- 探针源码：`mods/probe/src/groups/simitem/`（54 条用例）
