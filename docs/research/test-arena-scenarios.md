# 测试场地与场景槽位

> 记录两级场地结构、槽位几何、常加载策略与实测的区块配额。
> 实现见 `packages/game-kit/src/{arena,zone-grid,scene-slots,scene}.js`。
> 查证时间：2026-12-07。环境：Android + LeviLauncher 1.6.0，游戏 1.26.52.3。

## 1. 为什么需要两级场地

测试用例对「场地」的需求分成两类，混在一起会互相破坏：

| 类型 | 需求 | 例子 |
| --- | --- | --- |
| **共享大平台** | 多个用例按分区各占一块，不需要独占 | 生成/移除、标签、名称、游戏模式 |
| **独立场景** | 必须独占、可复原、互不干扰 | 测挖方块、测潜行姿态、测区块加载 |

**只用一个平台的问题**：`pose` 组需要常加载的平整地面，而正式包会在自己的流程里
`removeTickingArea("fp:test_platform")` 掉共享平台的常加载区——两包同时启用时
姿态探针的场地被抽走，假人掉进虚空（D16 记录的实测冲突）。

因此分成两级：共享平台给普通用例，独立场景给需要独占的用例。

## 2. 共享平台（第一级）

实现在 `zone-grid.js`。

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `TEST_DIMENSION_ID` | `fp:test` | 专用维度，`generator_type: void` |
| `PLATFORM_SIZE` | 32 | 平台边长（格） |
| `PLATFORM_HALF` | 16 | 半边长 |
| `AREA_Y` | 64 | 平台顶面高度 |
| `PLATFORM_CENTER` | `{x:0, y:64, z:0}` | 平台中心 |
| `GROUP_RADIUS` | 3 | 每个分区半径（格） |
| `GROUP_STRIDE` | 8 | 分区间距 = `radius*2+2` |
| `ZONES_PER_ROW` | 4 | 每行分区数 = `floor(32/8)` |

分区按分组名稳定分配：同一分组每次拿到同一块地，因此用例可以假设「我的分区里
只有我的东西」。`fp:test` 是虚空维度，除平台外全空，避免主世界地形干扰。

## 3. 独立场景（第二级）

实现在 `scene-slots.js` 与 `scene.js`。

### 3.1 槽位几何

槽位铺在平台外围的环形区域，避开平台本身：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `CHUNK_SIZE` | 16 | 一个区块的边长 |
| `PLATFORM_CHUNKS` | `{minX:-1, maxX:0, minZ:-1, maxZ:0}` | 平台占用的 2×2 区块 |
| `RING_MIN` / `RING_MAX` | `-2` / `1` | 环形范围（区块坐标） |
| `SCENE_Y` | 64 | 场景地面高度 |

环形共 `4 × 4 = 16` 个区块位，扣掉平台占的 4 个，剩 **12 个槽位**。
每槽恰好 1 个区块——这样「一个槽位的常加载区」就是「一个区块」，配额好算。

### 3.2 声明方式

用例在 `describe` 里加 `scene: {}` 即申请槽位：

```js
describe("fakeplayer/mytest", {
  tags: ["fakeplayer"],
  needs: [],
  scene: {},   // 申请独立场景：自带常加载区
});
```

槽位按分组名稳定分配（`acquireScene(owner)` → `allocator.allocate(owner)`），
同一分组重复执行拿同一槽位，用例可假设「上次我改的方块还在」，但要自己复原。

### 3.3 为什么不让用例自己建常加载区

`world.tickingAreaManager` 只管**本包自己创建**的区块，类型声明明确写着
「Cannot modify or query ticking areas added by other packs or commands」。
自己 `createTickingArea` 有三个问题：

1. **与正式包争用**：正式包会 `removeTickingArea("fp:test_platform")`，手建的区
   若复用同一标识会被一起删掉
2. **卸载时机不可控**：用例中途抛错就漏卸载，区块配额持续泄漏
3. **验证方式受限**：不能用 `tickingAreaManager` 查别人的区，只能靠 `isChunkLoaded`

框架分配槽位后，常加载区的创建与复原都由 `scene.js` 负责，用例只声明需求。

## 4. 实测的区块配额

探针 `chunkquota` 组实测（`/scriptevent fp:probe chunkquota`）：

```
create32    ok=true  chunkCount=4   maxChunkCount=300
read        chunkCount=4  maxChunkCount=300  hasProbeArea=true
cleanup     ok=true  chunkCount=0
```

结论：

- **上限 300 区块**：远大于 12 个场景槽位的需求，槽位不会耗尽配额
- **32×32 的区域占 4 区块**（2×2），与 `PLATFORM_CHUNKS` 一致
- **移除后计数归 0**：`removeTickingArea` 确实释放配额，不留残留

`Y` 轴注意事项（`chunkload` 组实测）：`isChunkLoaded` 对 Y 敏感——`fp:test` 声明
`-64..320`，超出该范围查询**恒返回 false**，即使区块确实被加载。因此查询高度
必须落在边界内；本项目的探针统一用 `TEST_Y = 200`（远离平台 y=64 与上下边界）。

## 5. 复原范围

`ctx.scene` 提供三个方法：

| 方法 | 作用 |
| --- | --- |
| `ready()` | 确保常加载区就绪，返回 `{ ticking, ready }` |
| `reset()` | 清空槽位内方块与实体，返回清理计数 |
| `setBlock(dx, dy, dz, typeId)` / `block(dx, dy, dz)` | 按相对坐标读写方块 |

**用例 MUST 自己复原自己改的东西**：框架只保证「槽位分配稳定 + 常加载区在」，
不追踪用例改了哪些方块。`reset()` 是全量清空，适合粗放场景；精确复原由用例负责。

## 6. 相关文档

- 探针原始输出：`docs/research/api-probe-results.md`（`chunkquota` / `chunkload` 组）
- 设计决策：`openspec/changes/refactor-testing-module/design.md` 的 D16
- 使用流程：`.agents/skills/game-addon-dev-loop/SKILL.md` 的「需要场景的用例如何声明」
