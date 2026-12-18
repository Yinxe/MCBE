# 脚本加载机制

> **路径变更说明（2026-12-06）**：仓库已改为 `mods/<mod>/{src,BP,RP}` 布局。本文记录的探针源码与产物路径是实测当时的位置（`probes/ProbeBP/`、`FakePlayerBP/scripts/`），现分别位于 `mods/probe/BP/` 与 `mods/fakeplayer/BP/scripts/`；源码在 `mods/fakeplayer/src/`。实测结论不受影响。


查证时间：2026-12-04（`reload` 与打包部分 2026-12-05 补充实测）。来源：`~/gitRepos/bedrock-wiki` 的 `scripting/api-environment.md`、`scripting/scripting-intro.md`，以及本机运行日志与两次对照实验。

## 结论速查

| 问题 | 答案 |
| --- | --- |
| 脚本引擎 | QuickJS，非 V8 |
| 模块系统 | 原生 ESM，**支持多文件与子目录 import** |
| 需要打包吗 | **需要**（`reload` 看不到新增文件，见下文实测） |
| 入口数量 | 只有一个 `entry` |
| `setTimeout` / `setInterval` | 不支持，用 `system.runTimeout` / `runInterval` |
| `console` | 支持 `log` / `warn` / `error` / `info` |
| `eval` / `Function` | 需清单声明 `capabilities: ["script_eval"]` |

## 多文件 ESM 有实证

这是本项目最关键的结论之一，早期曾误判为「可能不支持、需要打包」。

**文档依据**：

- `scripting/api-environment.md`：「It uses the ECMAScript module (ESM) system for organizing and loading code, which allows for a more modular and organized approach to writing scripts for the game.」
- `scripting/scripting-intro.md`：「The entry point file can contain scripts and/or imports to other script files. Only one entry point file can be specified.」

**可运行实例**（`blocks/precise-interaction.md`）：

```js
// BP/scripts/blocks/example.js
import FaceSelectionPlains from "../utilities/face_selection_plains";
```

配套文件 `BP/scripts/utilities/face_selection_plains.js` 提供 `export default class FaceSelectionPlains`。这证明**跨子目录的相对 import 可用**。

**运行日志证据**：旧版 FakePlayer 的错误堆栈形如

```
at AssertionError (tests/assert.js:16)
at run (tests/cases/fake-player.js:2259)
at runOne (tests/runner.js:94)
```

堆栈直接显示子目录源文件名与行号，说明游戏原生加载了多个文件，没有打包。

**本项目验证**：`main.js` 通过 `import { ... } from "./VERSION.js"` 引用同目录模块，游戏内正常运行，日志显示版本号正确。

## `reload` 看不到新增文件（实测）

这是打包的直接动因，2026-12-05 两次对照实验确认。

**约束作用于文件集合，不是目录、也不是文件内容**：

| 改动 | `reload` 是否生效 |
| --- | --- |
| 改已有文件的内容 | 生效 |
| 新增文件（包根目录或已有子目录） | **不生效**，必须重启游戏 |
| 删除文件并去掉引用 | 生效 |

两次实验的日志证据：

```
新增 scripts/probe-form.js（包根目录）
  reload -> ReferenceError: Import [probe-form.js] not found

新增 scripts/testing/probe-extra.js（已有目录内）
  reload -> ReferenceError: Import [testing/probe-extra.js] not found
```

两次都确认文件已落盘、入口已正确引用；删掉新增文件与引用后 `reload` 立刻恢复。

**机理推断**：引擎在启动时建立模块清单，`reload` 只重新执行清单内的模块，不重新扫描文件系统。这是推断，不是从文档查到的结论——官方文档没有记载这一点。

**复现方式**：在 `scripts/` 下任一位置新增一个 `.js` 文件，在 `main.js` 中 import 它，同步后执行 `/reload`，观察日志出现 `Import [...] not found`。

## 因此打包

既然文件集合必须恒定，就把全部源码合并成**一个**文件，并让它覆盖清单 `entry` 指向的同一路径。这样新增源码模块不再改变包内文件集合，`reload` 始终有效。

实现见 `openspec/changes/add-script-bundling/`：rollup 合并，`@minecraft/*` 保持 external，动态 `import()` 内联。

**实测验证**（2026-12-05）：

| 检查项 | 结果 |
| --- | --- |
| 产物是合法 ESM | 首行为 `import { world, ... } from '@minecraft/server'` |
| 动态导入已内联 | `MANIFEST` 的 `load` 变为 `Promise.resolve().then(() => index$N)` |
| 原生模块未被内联 | `@minecraft/` 只出现在 import 语句中 |
| 覆盖同名文件后 `reload` | 生效，42/42 用例通过 |
| **新增模块经打包后 `reload`** | **生效**，新模块顶层代码与导出值均正常运行 |

最后一行是这次改动要解决的核心问题：包内只有 `main.js` 一个脚本文件，新增的源码模块被合并进去，`reload` 就能看到。

### 代价：堆栈指向产物行号

打包后堆栈形如 `at describe (main.js:1234)`，不再是源文件。引擎不支持 sourcemap，所以翻译只能在游戏外做：

- `tools/stackmap.mjs` 读 `main.js.map` 反查
- `tools/testresult.mjs` 输出时把产物位置换成源文件名与行号

实测翻译准确：`main.js:1234` -> `src/testing/game/arena.js:186`、`main.js:2500` -> `src/testing/cases/capability/index.js:55`。

**局限**：只有走 `pnpm run test:result` 才有翻译。直接在游戏里看报错、或直接翻 ContentLog，看到的仍是 `main.js:<产物行号>`。

## Script API 2.0 的加载时机

自 Script API 2.0 起，脚本**默认在世界加载前执行**。凡涉及世界数据的操作都要等到 `world.afterEvents.worldLoad` 之后。

```js
import { world } from "@minecraft/server";

world.afterEvents.worldLoad.subscribe(() => {
  // 这里才能安全操作世界数据
});
```

### `/reload` 也会触发 `worldLoad`（2026-12-05 探针实测）

早期记录曾认为「脚本重载后 `worldLoad` 不会再次触发」。**探针实测推翻了这个说法**：`/reload` 之后 `worldLoad` 确实会再次触发。

证据（`docs/research/api-probe-results.md` 的 R3）：两个包各自的 `worldLoad` 回调都输出了第二次。

```
13:17:17  FakePlayer 世界已加载 v0.1.0-骨架     ← 首次进世界
13:19:00  FakePlayer 世界已加载 v0.1.0-骨架     ← /reload 之后
```

**影响**：把初始化只挂在 `worldLoad` 上是可行的，但**模块顶层 `system.run` 仍是必需的补充**——重载时模块顶层代码会重新执行，两处都挂 + 幂等去重，对版本差异最鲁棒。

**重载相关的其他结论**已整理到专文 [reload-and-timer-safety.md](./reload-and-timer-safety.md)，包含：

- `/reload` 触发哪些事件、顺序如何
- 旧定时器与事件订阅是否残留（结论：都会自动清理）
- 定时器在热重载下的四个陷阱与推荐模板
- 重载与重进的行为差异（模拟玩家在重载后存活、重进后消失）

本文只负责「加载时机」这一层；「重载后怎么安全使用定时器」看那份专文。

## 世界加载时没有玩家

**实测踩坑**：在 `worldLoad` 回调里调用 `world.sendMessage`，玩家收不到任何消息。

原因：世界加载完成时玩家还没进入地图。日志能证明这一点：

```
02:33:03  FakePlayer 世界已加载 v0.1.0      ← 世界加载
02:33:05  FakePlayer 已向 凯 发送启动消息   ← 玩家 2 秒后才进入
```

**正确做法**：按玩家发送。

```js
world.afterEvents.playerSpawn.subscribe((event) => {
  if (!event.initialSpawn) return;  // 排除重生
  event.player.sendMessage("...");
});
```

`PlayerSpawnAfterEvent.initialSpawn` 为 `true` 时表示「玩家加入游戏后的首次生成」。

## 事件速查

| 事件 | 触发时机 | 用途 |
| --- | --- | --- |
| `world.afterEvents.worldLoad` | 世界加载完成 | 无玩家的初始化 |
| `world.afterEvents.playerSpawn` | 玩家生成或重生 | 按人发消息，用 `initialSpawn` 区分 |
| `world.afterEvents.playerJoin` | 玩家加入世界 | 也可以用，但无 `initialSpawn` 标志 |

上述事件在 `@minecraft/server 2.5.0-beta.1.21.130-stable` 的 `index.d.ts` 中均存在（已用 grep 核实）。

## 引擎不支持的 ES 特性

- `setTimeout` / `setInterval` / `clearTimeout` / `clearInterval` — 用 `system.runTimeout` / `runInterval` 替代
- 无 DOM，无 Node API（`window`、`process`、`require` 都不存在）

因此类型检查时**不能引入 `dom` lib 或 `@types/node`**，否则会让游戏中不存在的符号通过检查。本项目用 `types/game-globals.d.ts` 手动声明引擎实际支持的全局对象。

## 支持但需注意的 ES 特性

| 特性 | 起始版本 |
| --- | --- |
| `BigInt` | 1.21 |
| `Object.hasOwn` | 1.21 |
| `Array.prototype.findLast` / `at` | 1.21 |
| `WeakRef` / `FinalizationRegistry` | 1.26 |

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
