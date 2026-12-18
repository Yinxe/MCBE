# 探针坐标用了未归一化原点，方块写到了别处

**记录时间**：2026-12-08（1.21.130 / 真机探针 storage-live）

**症状**：真机探针用例报告「清理计数增加了、但目标坐标上根本没有木桶」。
具体表现为 `clearedBlocks=1`（说明确实清了东西）而 `typeIdAfter=minecraft:stone`
（说明石头还在原处），两者互相矛盾。

**影响范围**：任何在真机上「先手动放方块、再让 item-storage 在该位置建桶」的验证代码。
凡是调用 `register()` 之后仍拿**调用方传入的原始坐标**去读写方块的，都会踩到。

## 误判过程

| 次数 | 假设 | 做法 | 结果 |
| --- | --- | --- | --- |
| 1 | 区块没加载 | 把「先放方块」改成「先 `register` 建常加载区，再放方块」 | 部分好转（`placedStone=true`），但 `typeIdAfter` 仍是 `stone` |
| 2 | 方块实体残留导致读到旧内容 | 怀疑 `clearContainer` 没生效 | 无效，因为根本没建到木桶，谈不上清空 |

**为什么误判**：第一次修完后 `placedStone` 从 `false` 变成 `true`，现象「变了」，
于是误以为方向对了、只是还剩一个残留问题。实际上第一次修的是**另一个独立缺陷**，
真因一直没动。

## 真因

`register()` 会把三个轴的原点**向下对齐到 16 的倍数**（`core/register.js`
的 `normalizeOrigin`），而请求坐标与真实原点最多差 15 格。

探针用请求坐标放石头、用真实坐标建木桶，两者落在不同位置：

```
请求原点  (2648, 64, 1624)
归一化后  (2640, 64, 1616)   <- 木桶建在这里
石头放在  (2648, 64, 1624)   <- 差了 (8, 0, 8)
```

于是「清理了 1 个方块」是真的（建桶位置原本有地形被清掉），
「石头还在」也是真的——但那是**另一块**石头。

关键日志（第一次修复后仍是错的）：

```
FP_TEST|case=storage-live:cleanup-stone|kind=observe|placedStone=true|
  handle=000001|typeIdAfter=minecraft:stone|clearedBlocks=1|isBarrel=false
```

`clearedBlocks=1` 与 `isBarrel=false` 同时出现，就是这个坑的指纹：
**说明建桶成功、也清了东西，但查看的坐标不是桶所在的坐标。**

## 修复

改用实例暴露的归一化原点：

```js
const real = instance.origin;   // 归一化后的真实原点
placeBlock(real, "minecraft:stone");
const handle = await instance.reserve();
const block = dim().getBlock(real);   // 必须查同一个坐标
```

修复后：

```
placedStone=true|typeIdAfter=minecraft:barrel|clearedBlocks=1|isBarrel=true
```

## 教训

**`register()` 返回的 `origin` 才是真实原点，请求坐标只是输入。**
任何在注册之后读写方块的代码，MUST 用 `instance.origin`，
MUST NOT 复用调用方传进去的那个对象。

**判据：看到「A 发生了但 B 没发生」而两者在逻辑上应当同时成立时，
先怀疑「你检查的是不是同一个对象」。** 本例里 `clearedBlocks=1` 与
`isBarrel=false` 互相矛盾，第一反应应该是「这两个读数来自不同位置」，
而不是「其中一个读数错了」。

**现象「变了」不等于方向对了。** 一次修复让 `placedStone` 从 `false` 变 `true`，
只说明修掉了第一个缺陷，不说明第二个假设成立。两个独立缺陷叠在一起时，
第一个的修复会制造「进展」的假象。

---

## 变体：用未归一化原点做「清场」，残留永远清不掉

**记录时间**：2026-12-09（1.21.130 / 真机探针 storage-api）

同一个根因的另一种表现，症状与上面完全不同，容易当成两个独立问题。

**症状**：`storage-api` 组的统计类断言持续失真，且**每次运行都变差**：

| 运行次数 | `stats().slots.used` |
| --- | --- |
| 改动前基线 | 1 |
| 第 1 次 | 103 |
| 第 2 次 | 109 |
| 第 3 次 | 111 |
| 第 4 次 | 119 |
| 第 5 次 | 125 |

而按 `ORIGIN`（`3000..3015`）扫描该区域，结果是 `barrels=0, items=0`——
**区域看起来是空的**，统计却说有 125 个占用。

## 误判过程

| 次数 | 假设 | 做法 | 结果 |
| --- | --- | --- | --- |
| 1 | 方块实体残留，`setType("air")` 清不掉 | 改成「先逐格清空容器再 setType("air")」 | `cleanupRegion` 本身变可靠了（单测：清前 130 件 → 清后 0 件），但 `slotsUsed` 仍每次上涨 |
| 2 | 用例跑完没清自己的桶 | 加 `beforeAll` 清理 + 用例内前后各清一次 | 仍上涨 |
| 3 | 持久化索引里存了旧数据 | 查 `debug().persistence.lastRestore` | 拿到关键证据：`orphans=126`、`stopReason: "not-barrel"` |
| 4 | 用命令 `fill` 从外部清场 | 跑 `fill 3000 64 3000 3015 79 3015 air` | **依然上涨**，且这是错的做法——测试场地该由脚本维护 |

**为什么一直没找到**：每次都在「清理是否可靠」上打转，从没怀疑过
**清理的坐标范围与实例的真实范围不是同一个**。

## 真因

`cleanupRegion(ORIGIN)` 清的是 `ORIGIN = (3000, 64, 3000)` 起 16×16×16，
即 `3000..3015`。

但 `register()` 把原点向下对齐到 16 的倍数，实例真实原点是 `(2992, 64, 2992)`，
柱体是 `2992..3007`。

两者**只重叠 8 列**：`3000..3007`。漏掉的 `2992..2999` 那 8 列里的桶
从来没被清过，里面堆着历史残留（实测一个桶里 128 件 `stone` / `diamond` 混杂）。

于是三个读数同时成立、且互相矛盾：

- `cleanupRegion` 报告「清掉了 N 个方块」——它确实清了自己范围内能看到的；
- 扫描 `3000..3015` 报 `barrels=0`——它扫的是**漏掉真桶的那半**；
- `stats().slots.used=125`——实例从自己真实范围的桶里读到了残留。

**指纹**：`lastRestore.orphans` 很大、`stopReason: "not-barrel"`、
而按 `ORIGIN` 扫描区域却是空的。三者同时出现，就是「清场坐标与实例坐标不一致」。

## 修复

在 `shared.js` 里显式定义**实例实际占用的原点**，清理只用它：

```js
/** 实例实际占用的原点：register 会把原点向下对齐到 16 的倍数。 */
export const ACTUAL_ORIGIN = {
  x: Math.floor(ORIGIN.x / 16) * 16,
  y: Math.floor(ORIGIN.y / 16) * 16,
  z: Math.floor(ORIGIN.z / 16) * 16,
};

// beforeAll
cleanupRegion(ACTUAL_ORIGIN);
```

修复后：

```
barrelsBuilt=1   （之前 5）
slotsUsed=1      （之前 125）
usedIs1=true     （之前 false）
```

与改动前基线完全一致。

**更好的写法**：如果实例已经建好，直接用 `storage.origin`（它返回的就是归一化值），
不必自己算。

## 教训

**任何「按坐标遍历一片区域」的代码，MUST 用实例的 `origin` 或显式对齐后的常量，
MUST NOT 用传给 `register()` 的请求坐标。** 这条对「写方块」和「扫/清区域」同样成立——
后者的错误更隐蔽，因为清理本身会报告成功。

**判据：当「扫描结果是空」与「统计说有内容」同时成立时，先核对两者用的是不是同一组坐标。**
不要先怀疑统计代码或扫描代码有 bug。

**测试场地 MUST 由测试脚本自己维护**，MUST NOT 靠外部命令（`fill` / `setblock`）
临时收场。外部命令只能救一次，救不了下一次运行——而且它会把「场地不干净」
这个真问题藏起来，让你在错误的方向上多绕几轮。
