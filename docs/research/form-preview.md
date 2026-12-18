# 表单界面离线 ASCII 预览

查证时间：2026-12-06。适用：`pnpm run preview`（`tools/preview.mjs`）。

## 结论速查

| 问题 | 答案 |
| --- | --- |
| 不进游戏能看界面吗 | 能，`pnpm run preview -- --form create` |
| 预览读的是哪份代码 | **真实的** `src/fakeplayer/menu/index.js`，不是复制品 |
| 怎么绕开游戏 API | `module.registerHooks` 把 `@minecraft/*` 解析到内存桩 |
| 模组源码要改吗 | **不需要**，零改动 |
| 会进游戏产物吗 | 不会，`tools/` 不在 `src/main.js` 的 import 图上 |
| 宽字符怎么对齐 | 码点区间表按双宽算，`§` 色码不计宽 |

## 为什么需要它

界面构建函数（`buildListButtons` / `buildCreateFields` / `renderDetailBody` 等）
与「打开表单、分派动作」的编排代码原本在同一个文件里，而那个文件顶部就
`import { GameMode } from "@minecraft/server"`。后果是**整个模块在 Node 下不可
导入**，于是：

- `tests/` 里对上述构建函数**零覆盖**
- `mods/fakeplayer/src/testing/cases/` 里与菜单相关的两组用例只 import 了 `menu/style.js` 与
  `menu/coords.js`，绕开了表单构建
- 改一句文案、调一次字段顺序、少一个按钮，只能靠进游戏点开发现

预览把这件事变成一条命令。

## 实现要点

### 打桩让真实模块可加载

`@minecraft/*` 三个包在仓库里**只有 `index.d.ts`，没有可执行 JS**（`package.json`
无 `main`、无 `exports`），Node 里 import 必然 `ERR_MODULE_NOT_FOUND`。因此
`tools/preview/stubs.mjs` 用 `node:module` 的 `registerHooks` 拦截这两个 specifier：

```js
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@minecraft/server") return { url: "stub:@minecraft/server", shortCircuit: true };
    if (specifier === "@minecraft/server-ui") return { url: "stub:@minecraft/server-ui", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) { /* 返回内存里的桩源码 */ },
});
```

**`registerHooks` 只对之后发生的解析生效**，所以 `installStubs()` 必须在任何模组
import 之前调用。`tools/preview.mjs` 与 `tests/preview.scenes.test.mjs` 都是
「先装桩、再动态 `await import()`」。

### 桩的边界

只提供加载期与纯函数调用所需的表面：

- `GameMode`（成员值必须与原生枚举一致，否则 `parseCreateValues` 产出的模式字符串会与记录层校验不一致）
- `DimensionTypes`（`getAll` 返回空数组，维度由场景表显式提供）
- `world` / `system`（空壳，预览不推进 tick、不读世界）
- `ActionFormData` / `MessageFormData` / `ModalFormData`（只记录方法调用，`show()` 直接抛错）

**不提供**任何会碰世界的调用（`spawn` / `getEntities` / `setBlock`）。缺失时应当
报错，而不是静默返回假数据——那样预览会渲染出游戏里不存在的形态。

### 渲染走真实路径

```
场景 build() → 表单定义 → render(form, 桩表单类) → emitted → renderAscii → 框线图
```

用 `render()` 的 `emitted` 而不是直接遍历表单定义，自动继承三件容易漂移的事：

1. `modalForm` 的 `body` 降级为 `label()` 并占一个槽位（`src/ui/core/render.js`）
2. 未声明 `submitText` 时不调用 `submitButton`（原生仍显示客户端默认文案）
3. 下拉字段的 `default` 值被反查成 `defaultValueIndex`

`emitted` 的 `kind` 与 `MODAL_SLOT_COST` 的键对应，因此未登记的种类会让渲染器
直接抛错，与槽位表保持同一份真相。

### 宽字符与颜色码

三个必须处理的宽度陷阱：

1. **`§` 色码**：`style.js` 的 `paint()` 每条都补 `§r`，标题形如 `§l§6假人管理§r（3）`。
   不剥掉每行会多算 2 列以上，框线必错位。规则：`§` 与紧随的一个字符都不计宽。
2. **中文双宽**：`身份`、`自动重生` 等标签按字符数算会逐行右移。
3. **Biome 的 100 行宽按字符数算**：含中文的源码行视觉宽度是字符数的两倍，
   ASCII 模板字符串容易视觉溢出但检查不报。渲染器只拼接、不硬编码长模板行。

区间表覆盖 `U+1100–115F`、`U+2E80–303E`、`U+3041–33FF`、`U+3400–4DBF`、
`U+4E00–9FFF`、`U+A000–A4CF`、`U+A960–A97F`、`U+AC00–D7A3`、`U+F900–FAFF`、
`U+FE10–FE19`、`U+FE30–FE6F`、`U+FF00–FF60`、`U+FFE0–FFE6`、`U+20000–3FFFD`。

**已知不精确**：emoji、组合字符、零宽连接符按 1 宽处理。图中不出现这些字符，
最坏错位一格，不影响判读。

## 用法

```bash
pnpm run preview                        # 列出全部场景
pnpm run preview -- --form create       # 创建表单
pnpm run preview -- --form detail       # 详情（在线存活）
pnpm run preview -- --form detail-offline
pnpm run preview -- --all               # 全部场景
pnpm run preview -- --form list --width 40
```

场景名见 `tools/preview/scenes.mjs` 的 `SCENES`。当前 12 个场景，覆盖五个界面
及其状态变体（四种假人状态、空列表、未加载提示、开关取值、多实体异常）。

## 图例

| 标记 | 含义 |
| --- | --- |
| `[*]` | 按钮已声明图标 |
| `[!]` + 「缺图标」 | 按钮缺图标（本项目规范要求必须有） |
| `(?)` | 字段已声明 tooltip |
| `(缺说明)` | 字段缺 tooltip（本项目规范要求可编辑字段必须有） |
| `[ 开关: 开 ]` | 控件类型 + 当前/默认取值 |
| `──── 提交（客户端默认文案） ────` | 未声明 `submitText` 时的原生默认行为 |

这些标记让**项目规范校验**在预览里可见：`assertButtonsHaveIcons` 与
`assertFieldsHaveTooltips` 原本只在游戏运行时对「玩家恰好打开的那个界面」执行，
现在全部界面在 `pnpm run test` 里一次性过。

## 场景表怎么造数据

- 假记录用 `core/record.js` 的 `createRecord(...)`，它会跑 `validateRecord`——
  字段名写错会立刻抛错，而不是渲染出一个游戏里不存在的形态
- 状态用 `core/state.js` 的 `STATE` 枚举，不写字面量
- 动作许可谓词照抄 `manager.can` 语义：`SPAWN` 单独走「仅离线可生成」，
  其余查允许表。**不能**直接用 `ALLOWED_BY_STATE` 替代——它对 `SPAWN` 与
  未知动作名与 `manager.can` 不等价

## 踩坑

**场景表会落后于菜单**。新增界面却忘了加场景，预览里就看不到它。
`tests/preview.scenes.test.mjs` 断言 `requiredSceneNames()` 全部存在，
但这只能拦住「基础界面漏了」，新增的状态变体仍需手工补。

**桩可能漂移**。`GameMode` 的成员值、`system` 的方法签名都靠手写。若原生枚举
改名，桩不会自动跟上——测试里断言了 `GameMode` 的四个成员值，但更细的签名
变化仍需留意。真正会碰世界的 API 一律不提供，缺失即报错，这是刻意的。

**预览不是像素级还原**。它只表达结构、顺序与文案长度；按钮实际高度、滚动、
tooltip 的弹出方式仍要真机确认。

## 相关文件

| 文件 | 作用 |
| --- | --- |
| `tools/preview.mjs` | 命令行入口 |
| `tools/preview/stubs.mjs` | 游戏模块桩 |
| `tools/preview/scenes.mjs` | 场景表 |
| `tools/preview/ascii.mjs` | ASCII 渲染器（纯函数） |
| `tests/preview.ascii.test.mjs` | 渲染器测试 |
| `tests/preview.scenes.test.mjs` | 场景与命令测试 |

设计决策见 `openspec/changes/add-form-ascii-preview/design.md`。
