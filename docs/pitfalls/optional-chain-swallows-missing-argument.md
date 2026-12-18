# 可选链把参数缺失吞成「静默无事发生」

**症状**：回收站点「取出」后，物品从回收站条目里消失了，但**既没进玩家背包，也没掉在地上**——凭空消失。界面上没有任何报错，日志里也没有错误行，只有一行「取出成功」的提示。

**记录时间**：2026-12-09（`add-fakeplayer-inventory-persistence` 归档时）

**影响范围**：任何「参数缺失时用 `?.` 一路可选链」的函数。本项目里是回收站取出，同类形态也存在于「按玩家操作」「按实体操作」这类以对象为入参的接口。

## 误判过程

第一反应是查存储层：物品是不是被 `freeAll` 释放了却没读出来？于是顺着 `commitTake` 的「先写键、后释放槽位」顺序查了一轮，怀疑释放发生在读取之前。核对了 `planTake`、`loaded` 的构造、`commitTake` 的调用顺序——都对。

第二个怀疑是引擎：`container.addItem` 是不是对某些物品静默失败？写了个小验证，`addItem` 本身工作正常。

真正的线索是**「两条路径同时失效」**这个反常之处：如果只是背包满了，物品该掉在地上；如果只是掉落失败，物品该在背包里。两条都失败，说明**它们共用的那个东西**是坏的——而它们共用的是 `player` 参数。

## 真因

菜单调用时漏传了第二个参数：

```js
// menu/recycle.js
const result = manager.takeFromRecycle(clamp.items);   // 漏了 player
```

而被调函数这样用这个参数：

```js
// manager.js
takeFromRecycle(units, player) {
  const container = player?.getComponent("minecraft:inventory")?.container;
  const spot = player?.location;
  // ...
  (item) => {
    if (!container) return false;      // player 是 undefined → 永远返回 false
    container.addItem(item);
    return true;
  },
  (item) => {
    if (!player || !spot) return;      // player 是 undefined → 直接 return
    player.dimension.spawnItem(item, spot);
  },
}
```

`player?.` 让参数缺失看起来「能跑」：函数不抛错、正常返回、`taken` 计数也正常递增。但两个分支都在第一行就返回了。而**移除回收站条目的逻辑在更早的 `commitTake` 里已经执行完毕**——物品从条目消失，然后无处可去。

同一个函数里还藏着第二个缺陷：`container.addItem(item)` 的返回值被忽略。它的签名是
`addItem(itemStack): ItemStack | undefined`，返回的是**放不进去的剩余部分**，不是成功/失败。忽略它等于「背包满时把剩余物品扔掉」。

## 修复

1. **入口处显式校验参数**，缺失就失败，不走进流程：

```js
if (!player) {
  return { taken: 0, overflow: 0, failed: units.length, reason: "缺少操作者，未做任何改动" };
}
```

2. **调用点补传** `player`。

3. **检查 `addItem` 返回值**，剩余部分交溢出路径掉落；`planOverflow` 的 `tryAdd` 契约从「返回布尔」改成「返回剩余物品」，才能表达「部分放入」。

## 教训

1. **`?.` 只该用在「这个值确实可能为空且空着也有意义」的地方。** 当参数是**必须的**，就该在入口 `if (!x) return` 显式挡掉——`?.` 会把「调用方写错了」变成「运行时静默什么都不做」，而后者极难定位。

2. **判断一个参数是不是必需，看它的缺失是否让函数变成 no-op。** `takeFromRecycle` 少了 `player` 就什么都不做，那它就是必需的，不该用 `?.`。

3. **「两条独立路径同时失效」是共用依赖出问题的强信号。** 背包和掉落是两条互不相干的分支，同时坏说明问题不在分支里，而在它们共同读取的那个东西上。

4. **凡是「返回剩余量」的引擎 API，返回值 MUST 被检查。** `addItem` 是典型：它不抛错、不返回布尔，只是把放不进去的那部分还给你。忽略返回值不报错，只是悄悄丢东西。

5. **「物品凭空消失」比「物品多出来」严重得多。** 设计失败方向时，宁可让它掉在地上（玩家能看见、能捡回），也不要让它进入「不知道去哪了」的状态。
