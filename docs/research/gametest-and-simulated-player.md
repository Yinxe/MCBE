# GameTest 与模拟玩家

查证时间：2026-12-04。数据来源：`docs/llms-full.txt` 的 `server-gametest` 各页、`node_modules/@minecraft/server-gametest/index.d.ts`（`1.0.0-beta.1.21.130-stable`）、`~/gitRepos/bedrock-wiki` 的 `scripting/game-tests.md` 与 `meta/gametest-qna.md`、官方示例仓库 `microsoft/minecraft-gametests`、本机世界 `level.dat` 实测。

## 用途

回答四个问题：

1. `@minecraft/server-gametest` 到底该怎么用
2. 做假人（模拟玩家）该走哪条路
3. 需要哪些前提条件，缺一个会怎样
4. 哪些说法是**未验证**的，不要当结论用

## 结论：这是两套用法，别混

同一个模块里有两条互不相干的路线。混淆是接入这个模块时最常见的错误。

| 维度 | 路线 A：假人 | 路线 B：测试脚手架 |
| --- | --- | --- |
| 入口 API | 模块级 `spawnSimulatedPlayer()` | `register()` / `registerAsync()` |
| 驱动方式 | 自己的事件或定时器调用 | `/gametest run <类>:<测试>` 命令 |
| 是否需要 `.mcstructure` | **不需要** | **必须**（`structureName` 指定） |
| 是否有 `Test` 上下文 | 没有，拿到的是 `SimulatedPlayer` | 有，回调参数即 `Test` |
| 生命周期 | 常驻实体，需手动移除 | 测试结束即回收，结构一并清理 |
| 适合做假人 | 是 | 否 |

**做假人不要走路线 B。** `Test` 实例由引擎在测试回调里传入，测试跑完结构和实体都会被回收，天生不适合常驻。

## 路线 A：模拟玩家（假人）

### 最小可用代码

```js
import { GameMode, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

/** 生成一个假人，返回 SimulatedPlayer 实例 */
function spawnBot(name) {
  return spawnSimulatedPlayer(
    { dimension: world.getDimension("overworld"), x: 0, y: 64, z: 0 },
    name,
    GameMode.Survival,
  );
}

// 关键：必须等世界加载完，不能在模块顶层调用（见「调用时机」）
world.afterEvents.worldLoad.subscribe(() => {
  const bot = spawnBot("假人01");
  console.info(`假人已生成：${bot.name}`);
});
```

### 签名

```ts
// 模块级函数，不挂在 Test 上
spawnSimulatedPlayer(
  location: DimensionLocation,
  name: string,
  gameMode: GameMode,
): SimulatedPlayer
```

- `location` 是 `DimensionLocation`（含 `dimension` 字段），**不是** `Test` 方法那种相对结构方块的坐标。
- `name` 与 `gameMode` 在模块级函数里**都是必填**；只有 `Test.spawnSimulatedPlayer` 才有默认值（`"Simulated Player"` 与 `0`）。

### SimulatedPlayer 是什么

`SimulatedPlayer extends Player`，构造函数私有，因此只能由引擎生成。继承来的能力包括 `isValid`、`name`、`id`、`location` 等；自己额外提供的是**行为**方法：

| 分类 | 方法 |
| --- | --- |
| 移动 | `move`、`moveRelative`、`moveToBlock`、`moveToLocation`、`navigateToBlock`、`navigateToEntity`、`navigateToLocation`、`navigateToLocations`、`stopMoving`、`jump` |
| 视角 | `lookAtBlock`、`lookAtEntity`、`lookAtLocation`（可选 `LookDuration`：`Instant` / `Continuous` / `UntilMove`）、`rotateBody`、`setBodyRotation`、`headRotation`（只读） |
| 交互 | `attack`、`attackEntity`、`breakBlock`、`stopBreakingBlock`、`interact`、`interactWithBlock`、`interactWithEntity`、`stopInteracting` |
| 物品 | `giveItem`、`setItem`、`useItem`、`useItemInSlot`、`useItemOnBlock`、`useItemInSlotOnBlock`、`stopUsingItem`、`dropSelectedItem` |
| 移动方式 | `fly`、`stopFlying`、`glide`、`stopGliding`、`swim`、`stopSwimming`、`startBuild`、`stopBuild` |
| 其他 | `chat`、`respawn`、`setSkin`、`disconnect`、`isSprinting` |

注意：`LookDuration`、`NavigationResult`、`MoveToOptions`、`PlayerSkinData` 等类型也只在这个模块里导出。

### 移除假人

有三种方式，语义不同：

| 方式 | 效果 |
| --- | --- |
| `bot.disconnect()` | 模拟断线，最贴近「假人下线」 |
| `bot.remove()` | 继承自 `Entity`，立即从世界移除 |
| `test.removeSimulatedPlayer(bot)` | 只存在于 `Test` 上，测试上下文外不可用 |

`spawnSimulatedPlayer` 的官方 remarks 写的是「You can use `SimulatedPlayer.remove` to remove the player from the world」，即推荐 `remove()`。

### 调用时机

`spawnSimulatedPlayer` 的注解是 **World Mutation + Beta**，**没有** Early Execution。因此：

- **不能**在模块顶层直接调用（那时世界尚未加载）
- 应放在 `world.afterEvents.worldLoad` 之后，或用 `system.run` / `system.runInterval` 延迟到世界就绪

作为对比，`register()`、`registerAsync()`、以及 `RegistrationBuilder` 的全部方法（`batch`、`maxTicks`、`setupTicks`、`structureName`、`structureLocation`、`tag`、`padding`、`required`、`maxAttempts`、`requiredSuccessfulAttempts`、`rotateTest`）都标了 **Early Execution**，所以注册代码**可以**写在模块顶层——这是两条路线在加载时机上的关键差异。

## 路线 B：GameTest 测试

### 注册与命令

```js
import { register } from "@minecraft/server-gametest";

function simpleMobTest(test) {
  test.spawn("minecraft:fox", { x: 5, y: 2, z: 5 });
  test.spawn("minecraft:chicken", { x: 2, y: 2, z: 2 });
  test.assertEntityPresentInArea("minecraft:chicken", true);
  test.succeedWhen(() => {
    test.assertEntityPresentInArea("minecraft:chicken", false);
  });
}

register("FakePlayer", "simpleMobTest", simpleMobTest)
  .structureName("fp:box")
  .maxTicks(410);
```

- 注册后可用 `/gametest run fakeplayer:simpleMobTest` 运行。官方教程注册的是 `register("StarterTests", "simpleMobTest", ...)`，运行时写 `startertests:simpleMobTest`——**类名转小写、测试名保留驼峰**。这是官方示例的写法，不是文档明文规则。
- `Test` 的所有坐标都是**相对结构方块**的：`(0, 0, 0)` 是结构方块本身，其上方是 `(0, 1, 0)`。
- 测试函数内的断言失败会抛 `GameTestError`；测试完成后再调用会抛 `GameTestCompletedError`。

### `/gametest` 命令

| 命令 | 作用 |
| --- | --- |
| `/gametest run <类名>:<测试名> [旋转]` | 创建并运行指定测试 |
| `/gametest runset <标签> [旋转]` | 运行带指定标签的全部测试 |
| `/gametest runthis` | 运行范围内最近的测试 |
| `/gametest runthese` | 运行范围内全部测试 |
| `/gametest pos` | 报告最近测试的相对坐标 |
| `/gametest create <名称> [宽] [高] [深]` | 创建空白测试区域 |
| `/gametest clearall [半径]` | 清除范围内全部测试 |

### 结构文件从哪来（手机端的硬限制）

`structureName("fp:box")` 只做一件事：从**行为包栈**里加载 `BP/structures/fp/box.mcstructure`。

命名规则（bedrock-wiki `nbt/mcstructure.md`）：

| 文件路径 | 结构标识 |
| --- | --- |
| `BP/structures/house.mcstructure` | `mystructure:house`（根目录默认 `mystructure` 命名空间） |
| `BP/structures/dungeon/entrance.mcstructure` | `dungeon:entrance` |
| `BP/structures/stuff/towers/diamond.mcstructure` | `stuff:towers/diamond` |

**踩坑：手机端无法导出结构文件。** 结构方块的 **Export** 按钮**仅在 Windows 可用**，其他平台没有导出能力。所以手机上没法「搭一个结构 → 导出 → 放进行为包」这条常规路径。

可行替代：

1. **从官方示例仓库下载现成结构**（推荐）。`microsoft/minecraft-gametests` 的 `js-gametests/behavior_packs/JsGameTests/structures/gametests/` 下有 `mediumglass`、`glass_cells`、`glass_pit`、`minibiomes` 等。已实测 `mediumglass.mcstructure` 可下载，9,872 字节，`format_version = 1`，尺寸 12×9×11。
2. 用 `StructureManager`（`@minecraft/server`，Beta）在脚本里 `createFromWorld` / `createEmpty` 再 `saveAs`，但它保存到**世界文件**（`StructureSaveMode.World`），不会落成行为包里的 `.mcstructure` 文件。
3. 在 Windows 或桌面端导出后把文件拷进来。

`pnpm run sync` 是整目录复制，`FakePlayerBP/structures/` 会一起同步到开发包目录，不需要额外步骤。

### 结构尺寸上限

bedrock-wiki 的 GameTest Q&A（2021 年）说上限是 **64×64×64**；当前 sapi 文档只写「Throws if the structure bounds exceed the maximum size」，**没有给出具体数字**。两者不完全一致，引用时以「存在上限、具体数值待实测」表述为宜，不要把 64³ 当定论。

## 断言工具能不能脱离 `Test` 用

**不能。** 断言全部是 `Test` 的实例方法，而 `Test` 无法在测试外获得实例。

### 证据

| 事实 | 查证方式 |
| --- | --- |
| `Test` 的构造函数是 `private` | `index.d.ts` 第 1160 行 `private constructor();` |
| `Test` **没有任何静态成员** | 类体内 `static` 匹配数为 0 |
| 模块级**没有**任何断言函数 | 模块只导出 `register`、`registerAsync`、`spawnSimulatedPlayer`、`getPlayerSkin`、两个 batch 回调设置函数 |
| `GameTestError` / `GameTestCompletedError` 构造函数也是 `private` | 无法自行 throw 一个「看起来像」断言失败的错误 |

`new Test()` 与 `new GameTestError()` 都会编译报错：

```
error TS2673: Constructor of class 'Test' is private and only accessible within the class declaration.
error TS2673: Constructor of class 'GameTestError' is private and only accessible within the class declaration.
```

所以 `test.assert(...)`、`test.assertEntityPresent(...)` 这 69 个方法（其中 56 个标注会抛 `GameTestCompletedError`），**只能在引擎传给你的回调参数上用**。

### 引擎会拒绝在测试外调用

即使绕过类型检查（`as any`），运行时也拿不到可用的 `Test`。`Test` 的方法普遍标注「This function can't be called in read-only mode」，且错误类型包含 `GameTestCompletedErrorReason`——说明这些方法依赖引擎内部的测试上下文。文档对测试函数的说明也印证这一点：wiki `scripting/game-tests.md` 写明「test function is locked when the command is registered」。

### 测试外能用的部分

模块里并非所有东西都绑定 `Test`：

| 符号 | 测试外可用 | 说明 |
| --- | --- | --- |
| `spawnSimulatedPlayer` | 是 | 模块级函数 |
| `getPlayerSkin` | 是 | 模块级函数 |
| `register` / `registerAsync` | 是 | 注册动作本身在顶层，Early Execution |
| `Tags` 静态常量 | 是 | `Tags.suiteAll` 等，纯字符串常量 |
| `SimulatedPlayer` 全部行为方法 | 是 | 由 `spawnSimulatedPlayer` 返回 |
| `GameTestError` / `GameTestCompletedError` | **只能捕获，不能构造** | `instanceof` 判断可用 |
| `Test` 及全部断言 | 否 | 无实例来源 |

### 对假人项目的实际影响

假人逻辑要自己写断言，不能借 `Test` 的。最小替代：

```js
/** 断言失败时抛普通 Error，与 GameTestError 区分开 */
function assert(condition, message) {
  if (!condition) {
    throw new Error(`[FakePlayer] 断言失败：${message}`);
  }
}

// 在假人相关逻辑里
assert(bot.isValid, `假人 ${bot.name} 已失效`);
```

如果要区分「测试断言失败」与「自己的断言失败」，用 `instanceof GameTestError` 判断即可——错误类可捕获，这点已验证通过类型检查。

## 不用 `Test` 怎么跑测试：`/scriptevent` + 自带框架

本项目**不走 `/gametest run`**。理由见上文：`Test` 拿不到实例、手机端没有结构文件。改用**自定义命令 + 脚本事件**双入口。

### 文件布局

分三层，`core/` 零游戏依赖，可在 Node 下被测试：

| 文件 | 作用 |
| --- | --- |
| `scripts/testing/core/registry.js` | 用例注册、分组、标签、筛选解析 |
| `scripts/testing/core/assert.js` | `expect` 风格断言库 |
| `scripts/testing/core/schedule.js` | 串行调度、让出、超时、LIFO 清理（ticker 由外部注入） |
| `scripts/testing/core/format.js` | 日志行与总览块格式化（不含颜色码） |
| `scripts/testing/game/entry.js` | 命令注册 + 脚本事件订阅，共用 dispatcher |
| `scripts/testing/game/run.js` | 执行编排：门禁、筛选、调度、报告 |
| `scripts/testing/game/fixtures.js` | 用例上下文装配（方块、假人、事件捕获） |
| `scripts/testing/game/observe.js` | 观测原语：事件捕获、运行时统计 |
| `scripts/testing/game/arena.js` | 维度、ticking area、平台、坐标分区 |
| `scripts/testing/game/theme.js` | 颜色常量（全项目唯一写 `§` 的地方） |
| `scripts/testing/game/report.js` | 日志逐条 + 聊天栏节流 |
| `scripts/testing/cases/index.js` | 用例清单（手写，延迟加载） |
| `scripts/testing/cases/<分组>/index.js` | 按 API 面划分的用例 |
| `scripts/main.js` | `import "./testing/game/entry.js"` 一行接入 |
| `dimensions/test.json` | 测试专用维度 `fp:test` 的声明 |
| `tests/*.test.mjs` | Node 侧测试，驱动包内 `core/` |

### 双入口：自定义命令 + 脚本事件

两个入口解析同一份参数文本，交给同一个分发器，行为完全一致。

| 入口 | 用途 | 依据 |
| --- | --- | --- |
| `/fp:test [目标]` | 人用，有原生补全与权限控制 | `system.beforeEvents.startup` 中 `customCommandRegistry.registerCommand` |
| `/scriptevent fp:test <目标>` | 程序用（远程桥），也是 beta API 变更时的退路 | `system.afterEvents.scriptEventReceive` |

**命令必须在 startup 阶段注册**：`CustomCommandErrorReason.RegistryInvalid` 写明「世界初始化事件后无法访问注册表」。

**回调是同步的**：签名为 `(...) => CustomCommandResult | undefined`，返回 Promise 不会被等待。因此命令只负责「启动 + 立即回执」，实际执行异步进行，结果靠后续消息与日志输出。

### 测试在 `fp:test` 维度中运行

测试 MUST 在专用维度里跑，不在主世界动手。维度由 `FakePlayerBP/dimensions/test.json` 声明：

- 标识 `fp:test`，void 生成器，常驻存在
- **与主世界隔离**：测试搭建不影响玩家所在区域
- **常驻语义**：JSON 维度无卸载机制，一经声明即永久存在，测试只负责清理自己搭建的内容

维度是空的，所以需要方块交互的用例必须先建 ticking area 再放方块。细节见 `docs/research/custom-dimension.md`。

**命名注意**：维度标识 `fp:test` 与触发事件 `/scriptevent fp:test` 同名，但属于不同命名体系（维度 id / 脚本事件 id），不会冲突。

### 游戏内怎么跑

```
/fp:test                      # 全部
/fp:test list                 # 列出分组、用例数与标签
/fp:test command              # 整个分组
/fp:test command:setblock     # 单条用例
/fp:test @api                 # 按标签
/fp:test !slow                # 排除标签
/fp:test command,player       # 多选分组
/fp:test command,!slow        # 分组内排除标签
```

六种筛选写法，可用逗号组合。纯排除表达式作用于全部用例。

### 输出约定

两条通道，职责不同：

| 通道 | 内容 | 读者 |
| --- | --- | --- |
| 内容日志 | 每条用例一行，通过也记，含批次标识与断言数 | 机器（`grep '^FP_TEST|run='`） |
| 聊天栏 | 启动 1 行、每 25 条一次进度、结束一次总览块，最多 8 行 | 人 |

日志用竖线分隔而非 JSON：日志文件是 `\r\n` 换行且每条记录后跟空行，JSON 里的引号与换行会被日志系统破坏。竖线格式可以 `grep '^FP_TEST|run='` 取全量、`cut -d'|' -f4` 取状态。

```
FP_TEST|run=20261204-1730|case=command:setblock|ok=1|asserts=2|ms=8
FP_TEST|run=20261204-1730|case=player:in-list|ok=0|kind=fail|asserts=1|ms=14|err=假人不在玩家列表
FP_TEST|run=20261204-1730|summary|total=27|pass=25|fail=2|skip=0|ms=550|warnings=0
```

`asserts=` 字段让「通过但零断言」在日志里直接可见。

**`manual` 标签默认排除**：带该标签的用例有强副作用（生成/销毁模拟玩家），
不参与全量执行。`/fp:test` 与 `/fp:test @api` 都会跳过它，`/fp:test list` 会单独列出。
要跑必须显式点名：`/fp:test player`、`/fp:test @manual` 或 `/scriptevent fp:test command,player`。

**颜色语义**集中定义在 `game/theme.js`，业务代码不手写 `§`：

| 语义 | 码 | 标记 |
| --- | --- | --- |
| 通过 | `§a` 绿 | `✔` |
| 断言失败 | `§c` 红 | `✘` |
| 执行异常 | `§4` 深红 | `!` |
| 跳过 | `§7` 灰 | `○` |

断言失败与执行异常用不同颜色：前者是「代码不对」，后者是「框架或环境不对」，排查方向不同。

### 重载约束

`CustomCommandErrorReason.RegistryReadOnly` 写明：「重载期间不能重新定义命令参数，只有脚本闭包本身可以更改」。

| 改动内容 | 生效方式 |
| --- | --- |
| 用例、断言、输出格式 | 脚本重载即可 |
| 命令参数结构 | 必须退出并重进世界 |

因此命令只用一个可选 String 参数，不注册 enum——参数越简单，改测试代码时越少需要重启。

### 为什么框架自身也要测

`core/` 零 `@minecraft` 依赖，`tests/*.test.mjs` 用 `node --test` 直接驱动它。这不是为了覆盖率，而是因为上一版框架出现过**假通过**：`runSuite` 是同步 for 循环，异步用例的断言失败在结果宣布「全部通过」之后才作为未捕获异常炸出来。

现在这些机制有测试兜底：

```bash
pnpm run test    # 72 条，覆盖注册、断言、调度、格式化
```

关键几条：异步失败必须计入 `fail`、零断言用例必须判失败、`pass + fail + skip = total`、LIFO 清理顺序、超时后继续执行。

### 触发为什么用 `/scriptevent`

`scriptEventReceive` 挂在 **`system.afterEvents`** 上，不是 `world.afterEvents`——写错位置会报 `Property 'scriptEventReceive' does not exist on type 'WorldAfterEvents'`。这是实际踩过的坑。

```js
import { system } from "@minecraft/server";

system.afterEvents.scriptEventReceive.subscribe((event) => {
  if (event.id !== "fp:test") return;
  // event.message 是命令后面那串文本
});
```

### 框架设计要点

| 决定 | 理由 |
| --- | --- |
| 断言抛普通 `Error`，不用 `GameTestError` | 后者构造函数私有，造不出来 |
| 单条用例失败不影响其余 | 一次跑完看到全部问题，而不是第一个错就中断 |
| 断言上下文只暴露断言方法 | 用例里不直接操作世界，减少难以复现的副作用 |
| 用例名由 runner 拼接，断言错误只带说明 | 避免输出 `失败用例：失败用例 断言失败：…` 这种重复 |

框架逻辑在 Node 下可直接单测（不依赖游戏）：

```bash
node -e "
import('/root/workspace/FakePlayer/FakePlayerBP/scripts/testing/framework.js').then(({test, runSuite}) => {
  test('demo', '失败用例', (a) => a.equal(1, 2, '故意失败'));
  console.log(runSuite('demo'));
});
"
```

### 与 `/gametest` 的取舍

| 维度 | `/scriptevent` 自建 | `/gametest run` |
| --- | --- | --- |
| 需要结构文件 | 否 | 是（手机端无法导出） |
| 断言工具 | 自己写 | 引擎提供，但绑定 `Test` |
| 能否测假人 | 能 | 难（测试结束即回收） |
| 结果回收 | 自己汇总 | 引擎自动判定 |

选前者是因为**假人是常驻实体，与 gametest 的「跑完即清理」模型冲突**。

## 前提条件（缺一个都不行）

| 条件 | 现状 | 缺失后果 |
| --- | --- | --- |
| 清单声明 `@minecraft/server-gametest` | 已声明为 `"beta"` | 脚本加载失败，报模块不可用 |
| 世界开启 Beta APIs 实验 | 已开（`level.dat` 中 `experiments.gametest = 1`） | 模块不可用 |
| 世界开启作弊 | 已开（`cheatsEnabled = 1`） | 无法执行 `/gametest` 命令 |
| 调用时机正确 | 待接入 | World Mutation 在顶层调用会失败 |

清单写法两种都对：

- 本项目：`"version": "beta"`（1.21.120 起支持，游戏自动选最新 beta）
- 官方示例：`"version": "1.0.0-beta"`（显式锁定）

## 与现有代码的冲突点

`FakePlayerBP/scripts/main.js` 目前在 `world.afterEvents.playerSpawn` 里用 `player.id` 去重后发欢迎语。假人上线后**可能**触发同样的事件，导致假人也收到启动消息。

处理方式（按可靠性排序）：

1. 用假人名字前缀过滤（如都以 `假人` 开头）
2. 维护一个 `Set` 记录本模组生成的假人 `id`
3. 用 `getTags()` 打标签后排除

**这个问题已有确定答案**（探针实测，见 `api-probe-results.md` 组 identity 与组 events）：

- 模拟玩家**会**出现在 `world.getAllPlayers()`，且三个查询口径（`getAllPlayers` / `getPlayers` / `dimension.getPlayers`）返回同一集合
- 模拟玩家**会**触发 `playerSpawn`，且重生时 `initialSpawn=false`
- 模拟玩家**能** `addTag`，且能被 `getPlayers({ tags })` 检索到

因此**推荐用标签过滤**而非名字前缀——名字可能被引擎静默改写为「原名(2)」，标签不会。

## 已转为用例的验证项

以下四条原本是「文档没写清、必须实测」的空白项。它们现在**已变成可执行用例**，不再依赖人工观察——游戏升级后跑一遍 `/fp:test player` 就有答案。

> **补充（2026-12-05）**：此后又用独立探针包实测了 40 余条行为，其中多条推翻了本节此前的描述。**以 `docs/research/api-probe-results.md` 为准**，本文保留的只是「已转成用例」这部分历史记录。主要修正有三条：`/reload` 会触发 `worldLoad`（此前记为不触发）、`kill()` 不是移除（名字仍占用）、`respawn()` 成功条件是玩家已死亡而非游戏模式。

| 原未验证项 | 对应用例 | 验证方式 |
| --- | --- | --- |
| 模拟玩家是否出现在 `world.getAllPlayers()` | `player:in-getAllPlayers` | 生成假人后查列表是否含其 id |
| 模拟玩家是否触发 `playerSpawn` | `player:fires-playerSpawn` | 事件捕获器计数并核对玩家名 |
| 模拟玩家是否跨世界重载保留 | `player:not-persisted-across-reload` | **手工项**：需退出重进世界，用例只记录提示 |

**2026-12-04 实测结论**（真机 1.26.52.3，`/fp:test player` 6/6 通过）：

- **会出现在 `world.getAllPlayers()`** —— `player:in-getAllPlayers` 通过。因此 `main.js` 的 `greeted` 去重逻辑必须能区分真人玩家与假人，否则假人也会收到启动消息（日志中已实际观察到 `已向 fp_test_basic 发送启动消息`）。
- **会触发 `playerSpawn` 事件** —— `player:fires-playerSpawn` 通过，且事件里的 `player.name` 就是本次生成的假人名。
- **`remove()` 后 `isValid` 变为 false**，且不残留：`world.getAllPlayers()` 中不再有 `fp_test_` 前缀的玩家。
- **`remove()` 与 `disconnect()` 的副作用完全相同**（2026-12-05 用 `deadremove` 组逐项比对证实，见 `api-probe-results.md` DR5）：两者都让实体离开世界、离开在线列表，触发的事件序列一致（`entityRemove=1`、`playerLeave=1`、`playerSpawn=1`）。此前本节记录的「`disconnect()` 有全局副作用」是**未经比对的推测，已被推翻**。两者都可作为下线手段；本项目选 `remove()`，因为它是官方 remarks 推荐的做法。
| 模块级 `spawnSimulatedPlayer` 稳定性 | `player:spawn-basic` + `capability:simulated-player` | 生成后断言句柄有效；探针确认函数存在 |

第 3 条无法在单次会话内验证（需要「记录 → 退出 → 重进 → 检查」跨会话），因此标为手工项而不是假装能自动测——这是框架的边界，明说比掩盖好。

其余三条的实测结论随用例执行结果给出，日志行形如：

```
FP_TEST|run=<批次>|case=player:in-getAllPlayers|ok=1|asserts=2|ms=14
```

`ok=1` 即「模拟玩家确实出现在 `getAllPlayers()` 中」，`ok=0` 则相反，失败原因会写明实际观察到的值。

## 来源

## 来源

| 内容 | 来源 |
| --- | --- |
| 模块符号与签名 | `node_modules/@minecraft/server-gametest/index.d.ts` |
| `register` / `spawnSimulatedPlayer` 说明 | `docs/llms-full.txt` 的 `/server-gametest/functions/*` |
| `Test` 断言与相对坐标 | `docs/llms-full.txt` 的 `/server-gametest/classes/Test.md` |
| `SimulatedPlayer` 方法 | `docs/llms-full.txt` 的 `/server-gametest/classes/SimulatedPlayer.md` |
| `/gametest` 命令 | `~/gitRepos/bedrock-wiki/docs/scripting/game-tests.md` |
| 结构命名规则、Windows 专属导出 | `~/gitRepos/bedrock-wiki/docs/nbt/mcstructure.md` |
| 结构尺寸上限 64³ 的说法 | `~/gitRepos/bedrock-wiki/docs/meta/gametest-qna.md`（2021 年，待复核） |
| 官方示例包结构与清单 | `github.com/microsoft/minecraft-gametests` |
| Beta APIs 开关名 | `~/gitRepos/bedrock-wiki/docs/nbt/enabling-experiments.md` |
| 世界实验开关实测 | 本机 `minecraftWorlds/<世界>/level.dat` |

## 复现

```bash
# 核对模块导出符号
grep -n "export function spawnSimulatedPlayer" -A 6 \
  node_modules/@minecraft/server-gametest/index.d.ts

# 核对早期执行注解：register 为 True，spawnSimulatedPlayer 为 False
python3 - <<'EOF'
import re
s = open("node_modules/@minecraft/server-gametest/index.d.ts", encoding="utf-8").read()
for m in re.finditer(r"export function (\w+)", s):
    start = s.rfind("/**", 0, m.start())
    doc = s[start:m.start()] if start != -1 else ""
    print(f"{m.group(1):28} early-execution={'early-execution mode' in doc}")
EOF

# 核对世界实验开关
python3 -c "
d=open('/storage/emulated/0/Android/media/org.levimc.launcher/minecraft/_shared/external/games/com.mojang/minecraftWorlds/<世界目录>/level.dat','rb').read()
i=d.find(b'experiments'); print(d[i:i+120])
"

# 下载官方示例结构
curl -sL -o mediumglass.mcstructure \
  "https://cdn.jsdelivr.net/gh/microsoft/minecraft-gametests@main/js-gametests/behavior_packs/JsGameTests/structures/gametests/mediumglass.mcstructure"
```

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
