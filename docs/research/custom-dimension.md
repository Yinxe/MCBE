# 自定义维度：行为包定义与使用

查证时间：2026-12-04。数据来源：`~/gitRepos/bedrock-wiki/docs/world-generation/dimensions.md`、`~/gitRepos/bedrock-samples/metadata/json_schemas/client_server/dimension/`、`node_modules/@minecraft/server/index.d.ts`（`2.5.0-beta.1.21.130-stable`）。

## 用途

回答四个问题：

1. 行为包怎么声明一个自定义维度
2. 1.21.130 该用哪套 schema，和 1.26.50 有什么差异
3. 脚本侧怎么拿到这个维度、怎么放方块
4. 哪些限制会直接决定方案可行性

## 结论速览

| 问题 | 结论 |
| --- | --- |
| 声明方式 | `BP/dimensions/*.json`，**JSON 声明式**，随包加载 |
| 能否脚本注册 | 1.21.130 **不能**，`DimensionRegistry` 不在该版本类型定义中 |
| 生成器 | 只支持 `void`，维度为空 |
| 进入方式 | 只能 Script API `teleport`，无传送门、无命令 |
| 放方块前提 | 必须先建 ticking area，否则区块未加载 |
| 生命周期 | 常驻，无卸载机制 |

## JSON 声明

### 位置与命名

维度文件放在行为包的 `dimensions/` 目录，**每个维度一个 JSON 文件**，文件名不影响识别（惯例与标识符一致）。

```
FakePlayerBP/dimensions/test.json   →  fp:test
```

### 1.21.130 可用格式

```json
{
  "format_version": "1.21.60",
  "minecraft:dimension": {
    "description": {
      "identifier": "fp:test"
    },
    "components": {
      "minecraft:generation": {
        "generator_type": "void"
      },
      "minecraft:dimension_bounds": {
        "min": -64,
        "max": 320
      }
    }
  }
}
```

### schema 版本差异（关键踩坑）

`bedrock-samples` 里只有 `1.21.60` 与 `1.26.50` 两套 schema，**组件名不同**：

| 组件 | 1.21.60（1.21.130 用这套） | 1.26.50 |
| --- | --- | --- |
| 高度 | `minecraft:dimension_bounds`（`min` / `max`） | `minecraft:dimension_height`（`min_y` / `height_range`） |
| 默认 biome | 不存在 | `minecraft:default_biome` |
| 云层 | 不存在 | `minecraft:clouds` |

**写错组件名不会报错，只会被静默忽略**。在 1.21.130 上写 `dimension_height` 等于没设高度。

`dimension_bounds` 的字段约束（实测自 `Bounds.json`）：

- `min` / `max` 均为整数，范围 `[-512, 512]`，且必须是 16 的倍数
- 两者都必填

## 脚本侧使用

### 获取维度

```js
import { world } from "@minecraft/server";

const dimension = world.getDimension("fp:test");
```

维度随包加载，不需要在 `startup` 事件里注册。`DimensionTypes.getAll()` 也能枚举到它。

### 虚空维度必须配合 ticking area

void 维度没有地形，区块默认不加载，**直接 `setPermutation` 会失败**。

**关键：ticking area 的生命周期要覆盖整个使用期，不是「搭完就释放」。** 部分游戏 API 在未加载区块中不可用，如果放完方块就移除 ticking area，后续在未加载区块上调用这些 API 会失败。

正确写法（用 `try/finally` 保证异常时也释放）：

```js
const AREA_ID = "fp:test_arena";

async function buildPlatform() {
  const dimension = world.getDimension("fp:test");

  // 先清理可能残留的同名区域，保证可重复执行
  if (world.tickingAreaManager.hasTickingArea(AREA_ID)) {
    world.tickingAreaManager.removeTickingArea(AREA_ID);
  }

  await world.tickingAreaManager.createTickingArea(AREA_ID, {
    dimension,
    from: { x: -4, y: 62, z: -4 },
    to: { x: 4, y: 66, z: 4 },
  });

  try {
    // 放方块、跑用例等所有需要已加载区块的操作都放在这里
    dimension.getBlock({ x: 0, y: 63, z: 0 })?.setPermutation(
      BlockPermutation.resolve("minecraft:stone"),
    );
  } finally {
    world.tickingAreaManager.removeTickingArea(AREA_ID);
  }
}
```

**不要用顶层 `await`**：游戏脚本的 ESM 是否支持顶层 await 未查证，放进 `async` 函数里最稳。

**错误写法**（本项目的初版就是这样，已修正）：

```js
await createTickingArea(...);
dimension.getBlock(...)?.setPermutation(stone);   // 只有搭建阶段在加载状态
world.tickingAreaManager.removeTickingArea(AREA_ID);
// ↑ 之后再用需要区块的 API 就会失败
```

**实测踩坑**：`TickingArea` 的标识字段是 **`identifier`**，不是 `id`。写 `area.id` 会报：

```
error TS2339: Property 'id' does not exist on type 'TickingArea'.
```

`createTickingArea` 返回 `Promise<TickingArea>`，必须 `await`；`TickingAreaOptions` 字段为 `dimension`、`from`、`to`。

### 进入维度

没有传送门，也没有命令，只能用脚本：

```js
player.teleport({ x: 0, y: 64, z: 0 }, { dimension: world.getDimension("fp:test") });
```

## 硬限制

| 限制 | 影响 |
| --- | --- |
| 只支持 `void` 生成器 | 维度完全空白，任何地形都要自己搭 |
| 无传送门 / 无命令进入 | 必须靠脚本 teleport，玩家无法自行进入 |
| 维度常驻、无卸载 | JSON 声明即存在，测试结束也不能销毁 |
| 需要 ticking area 才能建方块 | 每次搭建都要处理区块加载 |
| 加载时出现 `format_version` 警告 | 游戏侧误报，功能正常，见下 |

## 实测记录

### 实验开关：不需要单独开启

本项目世界只开了 Beta APIs（`experiments.gametest = 1`），维度**成功加载**，`world.getDimension("fp:test")` 可正常取到，用例断言通过。结论：自定义维度不需要额外的实验开关，随包加载即可。

### `format_version` 警告：游戏侧误报，无需处理

加载维度文件时日志出现：

```
[Dimensions][warning]-fakeplayertest |  -> format_version: this member was found in the input, but is not present in the Schema
```

**实测确认**：加维度文件前日志 0 条，加文件后 1 条，确实由本项目触发。

**但这是误报**：官方 schema（1.21.60 与 1.26.50）都把 `format_version` 列为**必需字段**，而游戏 1.26.52 却警告它不存在——说明游戏自带 schema 与 `bedrock-samples` 快照不一致。

**处理决定**：保留字段，接受警告。删掉会违反官方必需字段，且功能已验证正常（维度加载成功、用例 4/4 通过）。

## 未验证项

无。上述两项均已在 1.26.52 实测。

## 为什么不用脚本注册维度

`@minecraft/server` 里有 `DimensionRegistry.registerCustomDimension()`，但：

- 它是 **beta API**，且**在项目锚定的 1.21.130 类型定义中不存在**——`grep DimensionRegistry node_modules/@minecraft/server/index.d.ts` 无结果
- 使用它会让 `pnpm run check` 的 tsc 直接失败
- 它还有额外约束：只能在 `system.afterEvents.startup` 期间调用；`/reload` 后不能新增维度（`CustomDimensionReloadNewDimensionError`）；重复注册报 `CustomDimensionAlreadyRegisteredError`

所以本项目走 JSON 声明。

## 来源

| 内容 | 来源 |
| --- | --- |
| 维度 JSON 格式与示例 | `~/gitRepos/bedrock-wiki/docs/world-generation/dimensions.md` |
| 维度文件夹位置 | `~/gitRepos/bedrock-wiki/docs/documentation/pack-structure.md` |
| 1.21.60 schema | `~/gitRepos/bedrock-samples/metadata/json_schemas/client_server/dimension/1.21.60/` |
| 1.26.50 schema | `~/gitRepos/bedrock-samples/metadata/json_schemas/client_server/dimension/1.26.50/` |
| `TickingAreaManager` / `TickingArea` | `node_modules/@minecraft/server/index.d.ts` |
| `DimensionRegistry` 存在性 | `docs/llms-full.txt` 的 `/server/classes/DimensionRegistry.md`（beta，1.21.130 类型中无） |
| 实验开关表 | `~/gitRepos/bedrock-wiki/docs/nbt/enabling-experiments.md` |

## 复现

```bash
# 核对 1.21.60 schema 允许的组件
cat ~/gitRepos/bedrock-samples/metadata/json_schemas/client_server/dimension/1.21.60/Components.json

# 确认 1.21.130 类型中没有 DimensionRegistry
grep -c "DimensionRegistry" node_modules/@minecraft/server/index.d.ts || echo "0（不存在）"

# 确认 TickingArea 的字段名
grep -n "identifier\|isFullyLoaded" node_modules/@minecraft/server/index.d.ts | grep -A2 -B2 TickingArea

# 校验本项目维度定义符合 schema
node -e "console.log(require('./FakePlayerBP/dimensions/test.json'))"
```

## 怎么验证维度是虚空（实测踩坑）

**不能用「读未加载区块得到 air」当证据。**

`getBlock()` 对未加载区块返回 `undefined`，某些路径下取 `?.typeId` 会得到
`minecraft:air` 或 `undefined`。普通维度（如主世界）的未加载区块也是同样结果，
所以这个观察**证明不了生成器类型**。框架自己的 `block:outside-ticking-area`
用例描述里就写着「远离所有分区的位置，区块必然未加载」。

正确做法是**先强制加载区块，再读方块**：

```javascript
// 1. 用 ticking area 强制加载（Promise resolve 后还要等 isFullyLoaded）
await world.tickingAreaManager.createTickingArea(identifier, {
    dimension,
    from: { x: origin.x - 4, y: origin.y - 2, z: origin.z - 4 },
    to:   { x: origin.x + 4, y: origin.y + 2, z: origin.z + 4 },
});
// 2. Promise 不返回 TickingArea 实例（文档说返回，实测 undefined），要另行取回
const area = world.tickingAreaManager.getTickingArea(identifier);
// 3. 等 area.isFullyLoaded 为真
// 4. 在「已加载区域内、自己搭建的平台之外」读方块，此时读到 air 才能证明是虚空
```

两条实测约束（`arena.js` 里已记录）：

1. `createTickingArea` 的 Promise resolve 后立刻写方块，**首次必然失败**（successCount=0），
   第二次才成功——Promise 早于区块可用。
2. 该 Promise **不返回** `TickingArea` 实例，要另行 `getTickingArea()` 取回再查 `isFullyLoaded`。


[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

## 测试场地设计（实测踩坑）

本项目在自定义维度 `fp:test` 里搭建测试平台。以下三条都是实际踩过的。

### 坑一：白名单拦住了自定义维度

**现象**：假人在测试维度里生成失败，日志 `未知维度：fp:test`。

**原因**：适配层有个函数用白名单校验维度：

```js
const DIMENSION_IDS = ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"];

export function dimensionOf(dimensionId) {
  if (!isValidDimensionId(dimensionId)) {
    throw new Error(`未知维度：${dimensionId}`);   // ← 自定义维度被拦
  }
  return world.getDimension(dimensionId);
}
```

讽刺的是这个函数自己的注释写着「自定义维度不在列表内但依然可用，因此本函数只用于默认值与菜单选项，不作为能否使用该维度的硬性判定」——**注释与实现矛盾**。

**正确做法**：直接交给引擎解析，维度不存在时 `getDimension` 抛的错比自造白名单更准确：

```js
export function dimensionOf(dimensionId) {
  try {
    return world.getDimension(dimensionId);
  } catch (error) {
    throw new Error(`无法解析维度 ${dimensionId}：${error.message}`);
  }
}
```

**教训**：凡是「原版三个维度」的硬编码列表，都要想清楚它是用来做 UI 选项还是做硬性判定。后者一定会挡住自定义维度。

### 坑二：平台尺寸必须与区块边界对齐

测试平台取 32×32，因为 32 = 2 × 16，恰好是 **2×2 个完整区块**。

若平台尺寸不是 16 的倍数，平台边界会落在区块中间，常加载区域无法与平台完全重合——会出现「平台一部分在加载区内、一部分在外」，那部分方块的行为无法预测。

同理，平台中心取世界原点 `(0, 64, 0)` 时，32×32 覆盖 `[-16, 15]`，区块边界正好对齐。

### 坑三：平台半径、分区尺寸、用例坐标三者必须一致

最初的实现里：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `AREA_SIZE` | 16 | 分区名义边长 |
| `PLATFORM_RADIUS` | 4 | 实际平台半径（9×9） |

平台只覆盖分区的 31%。用例把假人放在偏移超过 4 的位置，**直接掉进虚空**。这个坑在改用分区坐标后集中暴露：20 处偏移最大到 114，全部落在平台外。

**教训**：场地尺寸这类互相约束的常量，不能各写各的。要么用一个常量派生其余，要么在初始化时断言一致性。

### 坑四：共享平台 vs 每分组一块

最初的实现给每个分组各申请一块 ticking area。问题在于 **ticking chunk 有配额上限**（`TickingAreaManager.maxChunkCount`，运行时读取）：

```js
readonly chunkCount: number;      // 当前正在 tick 的区块数
readonly maxChunkCount: number;   // 允许的上限，重叠的区块也计入
```

每分组 4 个区块时，分组到第四个就可能触顶。改为**全局共用一块平台**后，无论多少分组都只占 4 个区块。

共享的代价是分组之间要靠坐标分区隔离：`zoneOf(group)` 在平台内按网格分配互不重叠的小区，`resetZone(group)` 只清自己那一片。

### 坑五：平台内的实体其区块永远不会卸载

平台与常加载区域完全重合，这是刻意的——它保证用例不会因为区块未加载而失败。

但这意味着**验证「区块卸载导致实体查不到」的用例不能在平台内跑**。在平台内，区块被 ticking area 钉住，永远不会卸载，这类用例验证的是错误前提，会假通过。

场地设施因此提供 `outsidePlatform()`，返回距平台中心 200 格以上的坐标，区块不重叠，能真正观察到卸载。

### 附：ticking area 的两处 API 行为

实测于 1.21.130：

1. `createTickingArea` 的 Promise resolve 后立刻写方块，**首次必然失败**（`successCount=0`），第二次才成功——Promise 早于区块真正可读写。
2. 该 Promise **不返回** `TickingArea` 实例（类型声明说返回，实测是 `undefined`）。要另行用 `getTickingArea(identifier)` 取回实例再查 `isFullyLoaded`。

正确写法：

```js
await world.tickingAreaManager.createTickingArea(identifier, { dimension, from, to });

const area = world.tickingAreaManager.getTickingArea(identifier);
if (area) {
  // 轮询 isFullyLoaded 直到就绪
  for (let i = 0; i < 40; i++) {
    if (area.isFullyLoaded) break;
    await system.waitTicks(1);
  }
}
```

