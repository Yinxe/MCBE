# @minecraft/debug-utilities 用法

查证时间：2026-12-04。数据来源：`docs/llms-full.txt` 的 `/debug-utilities/` 各页、npm registry 实测各版本导出差异、本机实机游戏版本（`Minecraft_1.26.52.3`，`level.dat` 记录 `1.26.52`）、`~/gitRepos/bedrock-wiki/docs/scripting/api-modules.md`、`~/gitRepos/bedrock-samples/metadata/script_modules/@minecraft/debug-utilities_1.0.0-beta.json`。

## 用途

回答四个问题：

1. 这个模块能做什么
2. 清单与依赖怎么写
3. 调试绘制的 API 怎么用
4. **为什么按项目锚定的类型写会报错、运行时又要求 `alpha`**

## 结论

模块 UUID `1796ea86-0daf-4409-99ee-fd6467cf1203`，首次出现在引擎 `1.20.70`。官方 README 明确写着仍是 pre-release：「It may change or it may be removed in future releases」。定位是**开发期调试工具，不进正式玩法关键路径**。

内部是四组互不相干的能力：

| 能力 | 入口 |
| --- | --- |
| 世界内线框调试绘制 | `debugDrawer` + 各种 `Debug*` 形状类 |
| 运行时内存统计 | `collectRuntimeStats()` / `collectPluginStats()` |
| 看门狗计时告警开关 | `disableWatchdogTimingWarnings(disable)` |
| 调试器实时诊断面板 | `diagnosticsManager` + `DiagnosticsTab/View`（1.26.50 起） |

## 清单与依赖

清单依赖（项目已配置，`version` 可写 `"alpha" | "beta" | "internal"` 或具体 semver）：

```json
{ "module_name": "@minecraft/debug-utilities", "version": "beta" }
```

前提：世界必须开启 **Beta APIs** 实验开关（`level.dat` 里 `experiments.gametest = 1`），否则模块加载失败。

## 关键坑：类型锁定版本 ≠ 运行时版本

**这是用这个模块最先撞上的问题，`alpha` 报错就出在这里。**

清单写 `"beta"` 表示「游戏自动选该模块的最新 beta」。实机是 **1.26.52**，所以运行时加载的是 `1.0.0-beta.1.26.52-stable`；而 `package.json` 的 devDependencies 锚定 `1.0.0-beta.1.21.130-stable`（按 AGENTS.md「类型锁定最低版本」规则）。两者差了一整条 API 线：

| 项 | 1.21.130 类型（devDependencies） | 1.26.52 运行时（实机） |
| --- | --- | --- |
| `DebugShape.color` | `RGB`（无 `alpha`） | **`RGBA`（`alpha` 必填）** |
| `DebugText.text` | `string`，可写 | `readonly`，改用 `setText()` |
| 新形状类 | 无 | `DebugCone` / `DebugCylinder` / `DebugEllipsoid` / `DebugPyramid` |
| `attachedTo` / `visibleTo` / `maximumRenderDistance` | 无 | 有 |
| `diagnosticsManager` | 无 | 有 |

官方运行时元数据（`server-bindings_2.12.0-beta.json`）里 `RGBA` 继承 `RGB` 并额外带 `alpha: float`，**不是可选字段**。所以：

- 只写 `{red, green, blue}` → **类型检查通过，运行时缺 alpha**
- 写 `{red, green, blue, alpha}` → **类型检查报 TS2353，运行时正确**

结论：**运行时必须给 `alpha`**，0 = 全透明，1 = 不透明。这是引擎的绑定类型要求，不是可选装饰。

### 两种解法

**解法 A（推荐）：把类型锚定抬到实机版本**

```bash
pnpm add -D @minecraft/server@2.11.0-beta.1.26.52-stable \
  @minecraft/debug-utilities@1.0.0-beta.1.26.52-stable \
  @minecraft/server-ui@2.3.0-beta.1.26.52-stable \
  @minecraft/server-gametest@1.0.0-beta.1.26.52-stable \
  @minecraft/vanilla-data@1.26.52
```

已在临时副本实测：升完 `tsc --noEmit` 与 `biome check` 全绿，`alpha`、新形状类、`setText` 都能正常写。清单 `min_engine_version` 也要跟着从 `1.21.130` 改成 `1.26.52`，否则声明的最低版本撑不住实际用的 API。

代价：放弃对 1.21.130 的兼容，且 `AGENTS.md` 里「类型锁定最低版本」这条规则要改成「锁定实机版本」。

**解法 B（不升级）：给颜色加 JSDoc 类型标注**

`declare module` 声明合并**改不动** `color` —— 试过 `export class DebugShape { color: RGBA }`，`tsc` 仍报 `TS2353`，因为 `DebugBox` 等子类继承的是原始声明里的 `RGB`，属性类型冲突不会被合并覆盖。

真正有效的是绕开「对象字面量多余属性检查」：先标注成 `RGBA` 再赋值。实测 `tsc --noEmit` 与 `biome check` 双绿：

```js
import { DebugBox } from "@minecraft/debug-utilities";

/** 形状颜色，分量 0–1，alpha 为不透明度。 */
/** @type {import("@minecraft/server").RGBA} */
const RED = { red: 1, green: 0, blue: 0, alpha: 0.5 };

const box = new DebugBox({ x: 0, y: 64, z: 0 });
box.color = RED;
```

或内联断言（注意 Biome 会要求按多行展开，否则报格式错）：

```js
box.color = /** @type {import("@minecraft/server").RGBA} */ ({
  red: 0,
  green: 1,
  blue: 0,
  alpha: 1,
});
```

它只绕过类型检查，没修事实：`DebugText.text` 在运行时已变只读（旧类型以为可写，赋值会静默失败或被拒）、新形状类仍然没有。属于「让编译过关」而非「让代码正确」，只在暂时不能升级时用。

## 调试绘制：核心模型

三个概念：

- `debugDrawer`：单例，负责把形状加进/移出世界。方法只有三个 —— `addShape(shape, dimension?)`、`removeShape(shape)`、`removeAll()`。
- 形状类：`new DebugBox(location)` 只创建对象，**不会自动出现**，必须 `addShape`。
- 形状属性改完立即生效，不需要重新 add。

`location` 参数接受两种形式：

- `Vector3` —— 只给坐标，之后靠 `addShape(shape, dimension)` 的第二个参数绑维度
- `DimensionLocation` —— 坐标里带 `dimension`，一次到位

### 形状类一览（按 1.26.52）

| 类 | 构造参数 | 专属属性 |
| --- | --- | --- |
| `DebugBox` | `(location)` | `bound: Vector3`（最终尺寸 = `bound × scale`） |
| `DebugSphere` | `(location)` | 无，靠 `scale` 当半径 |
| `DebugCircle` | `(location)` | 无，2D 圆 |
| `DebugCone` | `(location)` | `height`、`radii: Vector2`、`numSegments` |
| `DebugCylinder` | `(location)` | `height`、`radii: Vector2`、`numSegments` |
| `DebugEllipsoid` | `(location)` | `radii: Vector3`、`segmentsPerAxis`（3–128） |
| `DebugPyramid` | `(location)` | `height`、`width`、`depth?` |
| `DebugLine` | `(location, endLocation)` | `endLocation: Vector3` |
| `DebugArrow` | `(location, endLocation)` | `headLength`、`headRadius`、`headSegments`（默认 4） |
| `DebugText` | `(location, text)` | `text`（只读，用 `setText()` 改）、`depthTest`、`useRotation`、`backgroundColorOverride?` |

### 所有形状共有的属性与方法

| 成员 | 说明 |
| --- | --- |
| `color` | `RGBA`，**分量 0–1 不是 0–255，`alpha` 必填** |
| `rotation` | 欧拉角 `{x, y, z}`。最新文档写单位是「度」，1.21.130 的旧类型没标注，**未实测** |
| `scale` | 缩放。对 `DebugLine` / `DebugArrow` 无效 |
| `timeLeft?` | 剩余秒数，到期自动移除；不设则常驻 |
| `totalTimeLeft?` | 只读，初始总时长 |
| `hasDuration` | 只读，是否有限时 |
| `location` / `dimension` | 只读，改位置用 `setLocation()` |
| `attachedTo?` | 挂到实体上，位置当偏移量（1.26.44+） |
| `visibleTo` / `hiddenFrom` | 按玩家控制可见性，`hiddenFrom` 优先（`hiddenFrom` 1.26.66+） |
| `maximumRenderDistance?` | 渲染距离上限，默认跟随客户端视距（1.26.44+） |
| `setLocation(location)` | 可传 `DimensionLocation` 顺带换维度 |
| `remove()` | 从世界移除，之后可再 `addShape` |

### 最小可用示例（1.26.52）

以下代码在临时副本（类型锁定 1.26.52）实测通过 `tsc --noEmit` 与 `biome check`：

```js
import { DebugBox, DebugText, debugDrawer } from "@minecraft/debug-utilities";
import { world } from "@minecraft/server";

const dim = world.getDimension("overworld");

// 画一个 2×3×2 的红框，10 秒后自动消失
const box = new DebugBox({ x: 0, y: 64, z: 0 });
box.bound = { x: 2, y: 3, z: 2 };
box.color = { red: 1, green: 0, blue: 0, alpha: 1 }; // alpha 必填
box.timeLeft = 10;
debugDrawer.addShape(box, dim);

// 世界内文字标签
const label = new DebugText({ x: 0, y: 70, z: 0 }, "假人 #1");
label.depthTest = false; // 不被方块遮挡
debugDrawer.addShape(label, dim);

// 改文字 / 改位置 / 清理
label.setText("假人 #2");
box.setLocation({ x: 5, y: 64, z: 5 });
label.remove();
// debugDrawer.removeAll();
```

## 统计类 API

```js
import {
  collectRuntimeStats,
  collectPluginStats,
  disableWatchdogTimingWarnings,
} from "@minecraft/debug-utilities";

disableWatchdogTimingWarnings(true); // 关掉本插件的「运行缓慢/耗时突增」告警
console.info(JSON.stringify(collectRuntimeStats())); // 内存/对象/函数数量
console.info(JSON.stringify(collectPluginStats())); // 各脚本插件句柄数
```

- `collectRuntimeStats()` 返回 `RuntimeStats`：`objectCount`、`objectSize`、`functionCount`、`stringCount`、`memoryUsedSize` 等 18 个字段。
- `collectPluginStats()` 返回 `PluginStats { plugins: HandleCounts[] }`，`HandleCounts` 含 `packId`、`scriptModuleUUID`、`handleCounts`。
- `disableWatchdogTimingWarnings` 是**按插件**生效，只影响调用它的那个包。

## 版本差异全表

npm 各版本实测导出差异，升级时按这张表判断能拿到什么：

| 版本 | 发布时间 | 4 个新形状 | `diagnosticsManager` | `attachedTo` / `maximumRenderDistance` | `DebugText.setText` | `color` 类型 |
| --- | --- | --- | --- | --- | --- | --- |
| `1.0.0-beta.1.21.130-stable` | 2025-12-09 | 无 | 无 | 无 | 无 | `RGB` |
| `1.0.0-beta.1.26.0-stable` | 2026-02-10 | 无 | 无 | 仅 `attachedTo` | 无 | `RGB` |
| `1.0.0-beta.1.26.44-stable` | 2026-08-14 | 有 | 无 | 有 | 有 | `RGBA` |
| `1.0.0-beta.1.26.50-stable` | 2026-09-15 | 有 | 有 | 有 | 有 | `RGBA` |
| `1.0.0-beta.1.26.52-stable`（实机） | 2026-09-25 | 有 | 有 | 有 | 有 | `RGBA` |
| `1.0.0-beta.1.26.66-stable` | 2026-11-18 | 有 | 有 | 有，另加 `hiddenFrom` / `defaultVisibleToAll` | 有 | `RGBA` |
| `1.0.0-beta.1.27.0-preview.20`（latest beta） | — | 有 | 有，另有 `profilerManager` | 同上 | 有，支持 `RawMessage` | `RGBA` |

`color` 从 `RGB` 变 `RGBA` 的分界点在 `1.26.0` 与 `1.26.44` 之间。

## 实机验证结果（2026-12-05，1.26.52.3）

上述「未验证」项已由测试用例实测。用例在 `mods/fakeplayer/src/testing/cases/debug/index.js`，
31 条，真机全绿（`/fp:test debug`，批次 20261205-013309）。

**与文档/直觉不符的 7 条实测契约**（这几条最容易写错代码）：

| 事实 | 实测结果 | 影响 |
| --- | --- | --- |
| `addShape(shape, dimension)` 是否回填 `shape.dimension` | **不回填**，仍为 `undefined` | 不能靠 `shape.dimension` 反查形状画在哪个维度 |
| `setLocation(纯 Vector3)` | **清空**维度绑定 | 想保维度必须传 `DimensionLocation` |
| `timeLeft` 倒计时 | **未 `addShape` 的形状不走表**（设 5 秒等 1 秒仍是 5） | 断言倒计时的用例必须先加入世界 |
| `timeLeft` 到期后 | `timeLeft` 归 0，`hasDuration` 仍为 `true`，对象仍可用 | 不能用 `hasDuration` 判断「是否还在世界」 |
| `color` 分量越界（如 red=2、green=-1） | **原样保留**，不做范围校验 | 合法值由调用方自己保证 |
| `memoryAllocatedLimit` | **恒为 0**（同批 `memoryAllocatedSize`≈2 MB、`memoryUsedSize`≈1.7 MB） | 它不是字节上限，不能做 `used <= limit` 判断 |
| NaN 坐标的抛点 | 在**构造**期抛 `TypeError: Native variant type conversion failed`，不是 `addShape` | 兜错要包住 `new DebugXxx(...)` |

**已确认可用的行为**：

- `DebugText.text` 运行时**只读**，赋值抛 `TypeError: 'text' is read-only`；改文字用 `setText()`（与前述版本差异表一致）
- `setText()` 可传 `RawMessage`（如 `{ rawtext: [{ text: "…" }] }`），`text` 原样保留为对象不被转成字符串
- `DebugText` 构造也接受 `RawMessage`（旧类型只声明 `string`）
- 段数越界抛 `minecraftcommon.PropertyOutOfBoundsError`，`numSegments` 与 `segmentsPerAxis` 的界都是 `[3, 128]`；界内值正常接受
- `remove()` / `removeShape()` / `removeAll()` 全部幂等：重复调用、移除从未加入的形状都不抛错
- 移除后可再次 `addShape`（文档说法成立）
- `visibleTo` 默认是空数组（表示对所有人可见），可赋值
- `attachedTo` 默认 `undefined`，可绑定实体
- 4 个新形状类（`DebugCone`/`DebugCylinder`/`DebugEllipsoid`/`DebugPyramid`）实机存在且可构造
- `DebugArrow.headSegments` 默认 4
- `collectRuntimeStats()` 实机返回 **20** 个字段（比旧类型多 `memoryAllocatedLimit`）
- `collectPluginStats()` 的 `packId` 是行为包 header uuid，`handleCounts` 会记录 `DebugBox`/`DebugText` 等形状类型
- `disableWatchdogTimingWarnings(true/false)` 双向调用均不抛错

### 绘制的生命周期：reload 后全部失效（已双重证实）

**这是最容易误判的一条。** `debugDrawer` 不是「世界里的一张持久登记表」，而是
**脚本实例内存里的一张登记表**。脚本实例一重建，登记表就清空。

实测（2026-12-05，批次 20261205-0120 前后）：

| 时点 | `collectPluginStats()` 里的本包句柄 | 画面 |
| --- | --- | --- |
| `reload` 前（刚造 5 个 DebugBox + 1 个 DebugText） | `DebugBox=5`、`DebugText=1` | 看得到红色线框与文字 |
| `reload` 后（新脚本实例首次读取） | `DebugBox=0`、`DebugText=0` | **线框与文字都消失** |

两条证据独立且一致：脚本侧句柄归零 + 人眼确认画面清空。日志里「世界已加载」
出现 19 次，佐证 `reload` 确实重建了整个脚本实例。

推论（原理相同，未单独实测）：**退出重进世界、游戏进程重启同样不保留**。
三者共同点是脚本实例重建。

**实践含义**：

- 绘制是**易失性调试输出**，不能当「存档里的标记物」
- 想让某类绘制在 `reload` 后自动恢复，正确做法是在 `worldLoad` 订阅里**重新
  `addShape`**，而不是指望引擎保留
- 每次 `reload` 后所有绘制都要重画

### 没有「显示 / 隐藏」布尔开关

探针逐个查过 `enabled` / `visible` / `shown` / `isVisible` / `hidden` / `active` /
`paused`，**全部是 `undefined`**。控制显示只有三种手段：

| 手段 | 粒度 | 实测行为 |
| --- | --- | --- |
| `remove()` / `removeShape()` / `removeAll()` | 单个 / 全部 | 真正的「关」；对象可再 `addShape` |
| `visibleTo = []` 或 `= [玩家…]` | 按玩家 | 空数组 = 所有人可见；不能靠它彻底关闭 |
| `maximumRenderDistance = 16` | 按距离 | 超出距离不渲染；**负数抛 `PropertyOutOfBoundsError`** |

`hiddenFrom` 与 `defaultVisibleToAll` 是 **1.26.66 才有**的成员，实机 1.26.52
上不存在（npm 解包核对）。用之前必须确认运行时版本。

### 每个绘制都是独立对象，但句柄计数是累计值

- `new` 3 个 `DebugBox` → 句柄 `DebugBox` 从 0 变 3；`a !== b`，身份互不相同
- `addShape` 不增加句柄数（句柄在 `new` 时就分配了）
- 同一对象 `addShape` 两次**不抛错**，句柄数不变
- **`remove()` 后句柄数不回落**（仍为 3）——它是累计分配量，不是「当前存活数」，
  拿它判断泄漏会误判

**仍属推断、未实测**：

- `rotation` 的单位是度还是弧度——脚本只能读写数值，渲染效果无法断言

## 注意事项

- 该模块是 beta 且官方保留「随时变更或移除」的权利。**不要把它放进发布包的必由路径**，只在调试开关后面调用。
- 清单 `"beta"` 的代价就是类型与运行时可能长期错位。每次游戏升级后，应重新核对 `level.dat` 记录的版本，并同步 devDependencies 锚定。

## 复现方法

```bash
# 本机游戏实际版本
python3 -c "
import gzip,re,glob
p=glob.glob('/storage/emulated/0/Android/media/org.levimc.launcher/minecraft/_shared/external/games/com.mojang/minecraftWorlds/*/level.dat')[0]
d=open(p,'rb').read()
d=gzip.decompress(d) if d[:2]==b'\x1f\x8b' else d
print(set(m.group().decode() for m in re.finditer(rb'1\.2[0-9]\.[0-9]+',d)))
"

# 实机版本对应的模块版本
curl -s https://registry.npmmirror.com/@minecraft/debug-utilities | python3 -c "
import json,sys; d=json.load(sys.stdin)
print([v for v in d['versions'] if '1.26.52' in v])"

# 对比某版本有哪些导出 / color 类型
mkdir -p /tmp/v && cd /tmp/v && npm pack @minecraft/debug-utilities@1.0.0-beta.1.26.52-stable \
  && tar -xzf *.tgz && grep -n "    color:" package/index.d.ts

# 官方运行时元数据（最权威，含绑定类型）
python3 -c "
import json
d=json.load(open('/root/gitRepos/bedrock-samples/metadata/script_modules/@minecraft/debug-utilities_1.0.0-beta.json'))
print([p['name'] for c in d['classes'] if c['name']=='DebugShape' for p in c.get('properties',[])])"

# 类型检查验证示例（tsconfig 用 moduleResolution: bundler）
node_modules/.bin/tsc -p <你的 tsconfig>
```

本地文档页位置（`docs/llms-full.txt`）：

| 页面 | 起始行 |
| --- | --- |
| 模块总览 `/debug-utilities/index.md` | 117943 |
| `DebugShape` 基类 | 116031 |
| `DebugDrawer` | 114829 |
| `DiagnosticsManager` | 117312 |
