# 测试框架使用指南

> 查证时间：2026-12-07（重构后，`refactor-testing-module` 归档，版本 0.5.0）。
>
> 旧写法 `import { describe } from "../../core/registry.js"` 已不存在。
>
> 实现见 `packages/test-harness/`（零游戏依赖）、`packages/game-kit/`（游戏侧基建）。
> 设计依据见 `openspec/changes/archive/2026-12-07-refactor-testing-module/design.md`。

## 1. 两个包、两种用例

| | 正式包 `mods/fakeplayer/` | 探针包 `mods/probe/` |
| --- | --- | --- |
| 测什么 | 本模组业务逻辑 + 框架自检 | 引擎 / Script API 行为 |
| 写法 | `it()` 带断言 | `observe()` 只记录 |
| 入口 | `/fp:test` | `/scriptevent fp:probe <组>` |
| 失败含义 | 模组坏了，要修 | 引擎行为变了，更新结论文档 |

**归属判据是「验证什么」，不是「在哪跑」**（设计 D22）。要断言期望 → 正式包；只想知道事实 → 探针包。

## 2. 正式包：新增用例

用例放 `mods/fakeplayer/src/testing/cases/<分组>/index.js`，新分组在 `cases/index.js` 的 `MANIFEST` 加一行。

```js
import { describe } from "@mc-toolchain/test-harness";

import { it } from "../kit.js";

const GROUP = "mygroup";

describe(GROUP, {
  tags: ["api"],
  needs: ["arena"],   // 要方块/实体交互就申请场地
});

it("mygroup:case-name", {
  group: GROUP,
  desc: "这条用例在验证什么契约",
}, async (t) => {
  t.expect.toBe(actual, expected, "失败时给人看的说明");
});
```

**`it` 的三个参数**：唯一标识（`组:用例`）、选项对象、实现函数。实现函数可以是同步或异步，异步会被 await。

### 分组选项

| 选项 | 作用 |
| --- | --- |
| `tags` | 筛选标签，`/fp:test @api` 按它选；`manual` 默认不参与全量 |
| `needs` | `["arena"]` 申请中心平台分区；`[]` 纯读取不申请 |
| `timeout` | 整组超时毫秒 |
| `scene` | `{}` 申请独立场景槽位（见第 4 节） |
| `beforeAll` / `afterAll` | 分组级前置/后置，会被 await |

子分组（`父/子`）未声明时**继承**父组的 `tags` / `needs` / `timeout` / `scene`。父组必须先 `describe`，否则子组注册时直接抛错。

### 断言与清理

```js
t.expect.toBe(actual, expected, "说明");
t.expect.toBeDefined(value, "说明");
t.expect.toBeGreaterThan(value, 0);
t.expect.toContain(list, item, "说明");
t.expect.toThrow(() => fn(), ErrorClass);
```

- **零断言 = 失败**，不是通过。
- `t.cleanup(() => ...)` 登记清理，LIFO 执行，异常路径同样执行。
- **强副作用用例加 `manual` 标签**（如生成模拟玩家）——实测连续生成销毁会崩游戏。

## 3. 探针包：查证 API

不确定某个 API 的真实行为时，在探针组里加一条 `observe`。组的形态由规模决定：不超过 500 行的组是 `mods/probe/src/groups/<组>.js`，超过 500 行的组是 `mods/probe/src/groups/<组>/` 目录（用例按主题分在多个分段文件里，分组属性在 `shared.js`）。

```js
observe(
  `${GROUP}:<探针名>`,
  { group: GROUP, desc: "<要回答的问题>" },
  (ctx) => {
    let value = "-";
    try {
      value = String(someApi.doSomething());
    } catch (error) {
      value = `throws:${describeValue(error)}`;
    }
    ctx.record({ value });
  },
);
```

**MUST 用 `try/catch` 包住被测调用**：探针要回答「能不能用」，抛错本身就是要记录的结论。

### 闭环

```bash
pnpm run sync:probe                       # 自带构建
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"reload"}'
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe <组>"}'
export FP_LOG=$(pnpm run -s logpath) && grep "case=<组>:" "$FP_LOG"
```

输出形如：

```
FP_TEST|run=<批次>|case=command:setblock|kind=observe|successCount=1|blockType=minecraft:gold_block
```

**探针是常驻资产**：游戏升级一次就要重新怀疑一遍结论，留着能一条命令重跑。

## 4. 场地：分区与场景

两级结构，实现在 `packages/game-kit/src/{zone-grid,scene-slots,scene}.js`。

### 中心平台分区（`t.area`）

`needs: ["arena"]` 即申请。按分组名稳定分配 7×7 分区，**同分组每次拿同一块地**。

```js
const { x, y, z } = t.area;
const spot = { x: x + dx, y, z: z + dz };   // 偏移 MUST 落在 ±3 内
```

**偏移超出 ±3 会写进邻居分区**，而 `resetZone` 的清理范围也是 ±3——写进去就清不掉。重构时实测发现 16 处越界（最大 dx=15）。

### 独立场景（`t.scene`）

需要独占场地时在 `describe` 里加 `scene: {}`：

```js
describe("fakeplayer/mytest", {
  tags: ["api"],
  needs: ["arena"],
  scene: {},   // 申请独立场景槽位：自带常加载区，不与别的用例争
});
```

```js
await t.scene.ready();              // 写方块前 MUST 等它
t.scene.setBlock(dx, dy, dz, "minecraft:stone");
t.scene.block(dx, dy, dz);          // → { typeId } 或 undefined
await t.scene.reset();              // 清空槽位
```

**槽位几何**：12 个槽位，每槽恰好 1 个区块（16×16）。**写入偏移 MUST 在 0..15 内**——超出会落进相邻槽位，污染别人的场地且自己读不到。

**MUST NOT 自己 `createTickingArea`**：会与正式包的 `fp:test_platform` 争用，且卸载时机不可控。槽位分配与复原由框架负责。

### 该用哪个

| 需求 | 用什么 |
| --- | --- |
| 放几个方块、生成假人 | `t.area` 分区 |
| 要独占、要复原、不能被人干扰 | `t.scene` 场景 |

## 5. 假人

三类假人的维度按类型确定（设计 D21）：

| 类型 | 判定 | 默认维度 | 入口 |
| --- | --- | --- | --- |
| 业务假人 | `isTest: false` / 不传 | `minecraft:overworld` | `manager.create()` |
| 测试假人 | `isTest: true` | `fp:test` | `manager.create({ isTest: true })` |
| 探针假人 | 框架夹具 | `fp:test`（**拒绝其他维度**） | `t.spawnFakePlayer()` |

```js
// 框架夹具（探针与 block/infra 组用）
const spawned = t.spawnFakePlayer("mytest");
if (!spawned.player) { /* spawned.reason 是失败原因 */ }
spawned.dispose();   // 或登记 t.cleanup(spawned.dispose)

// 业务管理器（fakeplayer 组用，走完整业务链路）
const result = manager.create({ isTest: true, location: spotOf(t, 0, 0) });
```

**测试假人 MUST 带 `isTest: true`**，否则会被当作玩家真实假人，污染玩家数据。

## 6. 三条硬约定

**一、测试假人只在 `fp:test` 维度。** 坐标取自分区或场景，不硬编码绝对坐标。维度不可用时明确失败，**不要回退主世界**——回退会让测试实体污染玩家世界，比失败更糟。

**二、测试名用固定中文名，不要时间戳。**

```js
name: "测试_筛选用例";              // 对
name: `筛选用例${Date.now() % 1000}`;  // 错
```

**三、用例之间不共享状态。** 每条用例独立的清理栈与上下文。需要跨用例传递时用模块级变量，并在 `beforeAll` 重置——参考 `mods/probe/src/groups/tag.js`。

## 7. 执行与读结果

```bash
# 全量（manual 标签自动排除）
/fp:test
# 单条
/fp:test fakeplayer/create:create-default-name-is-id
# 分组
/fp:test fakeplayer
# 标签
/fp:test @api
# 排除
/fp:test !slow
```

**取结果只读日志且自己筛**：

```bash
export FP_LOG=$(pnpm run -s logpath)
grep "case=fakeplayer/create:" "$FP_LOG"
```

**MUST NOT 用整份读取类工具看日志**——单份 76 KB / 1300+ 行，`pnpm run test:result` 会逐条打印并附探针输出，整份灌入会撑爆上下文。

## 8. 常见错误

| 症状 | 真因 |
| --- | --- |
| 用例报「没有声明独立测试场景」 | 用了 `t.scene` 但 `describe` 里没加 `scene: {}` |
| 用例报「没有申请测试场地」 | 用了 `t.area` / `t.spawnFakePlayer` 但 `needs` 没写 `["arena"]` |
| `beforeAll` 里的假人从未存在 | 分组没申请场地，`spawnFakePlayer` 抛错被吞 |
| 场景里写的方块读不到 | 偏移超出 0..15，写进相邻槽位了 |
| 分区里写的方块清不掉 | 偏移超出 ±3，`resetZone` 范围外 |
| 改了源码但游戏行为没变 | `sync` 没重建（正常会自动建，检查构建日志） |

## 9. 相关文档

- 场地几何与实测配额：`docs/research/test-arena-scenarios.md`
- 开发闭环与四层验证：`.agents/skills/game-addon-dev-loop/SKILL.md`
- 探针原始结论：`docs/research/api-probe-results.md`
- 设计决策 D1–D22：`openspec/changes/archive/2026-12-07-refactor-testing-module/design.md`
