# server-ui 表单行为

查证时间：2026-12-05。来源：`node_modules/@minecraft/server-ui/index.d.ts`（锚定 `2.1.0-beta.1.21.130-stable`，同时核对了 `2.0.0` 稳定版），以及设备游戏 `1.26.52.3` 上的真机探针实测。

## 结论速查

| 问题 | 答案 |
| --- | --- |
| `label()` 是否占 `formValues` 索引 | **占 1 个**（实测） |
| `header()` 是否占位 | **占 1 个**（实测） |
| `divider()` 是否占位 | **占 1 个**（实测） |
| `submitButton()` 是否占位 | **不占**（实测） |
| 占位项在 `formValues` 里是什么 | `undefined` |
| 提交按钮是否默认存在 | 是，`submitButton()` 只覆盖文案 |
| `dropdown` 返回值 | 选项的**位置索引**，不是值 |

## 布局项占用索引（真机实测）

这是最容易踩的坑，**官方文档完全没有记载**。`docs/llms-full.txt` 对 `ModalFormData.label` 只写「Adds a label to the form」，`header` / `divider` 同样只有一句话。

### 实测方法

7 个探针表单，控件固定为 `toggle=true / slider=10 / dropdown=1 / textField="abc"`，逐个提交后读 `formValues`：

| 用例 | 表单内容 | `formValues` | 长度 |
| --- | --- | --- | --- |
| a | 4 控件（基准） | `[true,10,1,"abc"]` | 4 |
| b | `label` + 4 控件 | `[null,true,10,1,"abc"]` | 5 |
| c | `header` + 4 控件 | `[null,true,10,1,"abc"]` | 5 |
| d | `divider` + 4 控件 | `[null,true,10,1,"abc"]` | 5 |
| e | `label`+`header`+`divider` + 4 控件 | `[null,null,null,true,10,1,"abc"]` | 7 |
| f | 控件 + `label` + 控件×3 | `[true,null,10,1,"abc"]` | 5 |
| g | 4 控件 + `submitButton` | `[true,10,1,"abc"]` | 4 |

日志原文（`RealtimeGameLog-*`，前缀 `FP_PROBE`）：

```
case-a-none    |len=4|kinds=boolean,number,number,string
case-b-label   |len=5|kinds=undefined,boolean,number,number,string
case-c-header  |len=5|kinds=undefined,boolean,number,number,string
case-d-divider |len=5|kinds=undefined,boolean,number,number,string
case-e-triple  |len=7|kinds=undefined,undefined,undefined,boolean,number,number,string
case-f-middle  |len=5|kinds=boolean,undefined,number,number,string
case-g-submit  |len=4|kinds=boolean,number,number,string
```

### 结论

**每个布局项各占 1 个槽位，值为 `undefined`；`submitButton` 不占位。**

这意味着按下标解构是**错的**：

```js
// 有 body 时
form.label("说明");
form.toggle("T");
form.slider("S");

const [t, s] = r.formValues;   // t = undefined，s = true —— 全错位
```

用例 f 还说明占位发生在**声明位置**，不是集中在开头或结尾。所以「偏移固定为 N」这种假设也不成立。

### 对封装的含义

这正是 `add-form-builder` 选择「对象映射 + 索引映射表」的直接依据：调用方按名字取值，位置索引由封装层按「占用表」累加算出。依据见 `openspec/changes/add-form-builder/design.md` 的 D3–D4。

## 提交按钮默认存在

`submitButton(text)` 的返回值仍是 `ModalFormData`，参数只有一个文案——它是**覆盖文案**，不是新增按钮。

证据：官方示例 `showBasicModalForm.ts`（`docs/llms-full.txt`）与 wiki 教程 `scripting/server-forms.md` **都从不调用它**，表单照样能提交并拿到 `formValues`（wiki 全文 `submitButton` 出现 0 次）。

实测用例 g 佐证：调用 `submitButton("保存并关闭")` 后 `formValues` 长度仍是 4，不影响槽位。

## 布局项方法对照

| 方法 | `ActionFormData` | `MessageFormData` | `ModalFormData` |
| --- | --- | --- | --- |
| `title` | 有 | 有 | 有 |
| `body` | 有 | 有 | **无** |
| `header` / `label` / `divider` | 有 | **全无** | 有（均占索引） |
| `button` | 多个 | `button1`/`button2` | — |
| `submitButton` | — | — | 有（可选覆盖） |

**`ModalFormData` 没有 `body()`**：正文只能用 `label()` 顶替，代价是占掉一个索引。

## 取消与拒绝

```
resolve canceled=false  ->  selection / formValues
resolve canceled=true   ->  cancelationReason = UserBusy | UserClosed
reject                  ->  FormRejectError(reason: MalformedResponse|PlayerQuit|ServerShutdown)
```

`FormCancelationReason` 只有两个值，**「玩家忙」与「玩家主动关闭」都是 `canceled=true`**，只能靠 `cancelationReason` 区分。业务含义相反：前者该重试，后者该放弃。

### 实测踩坑：连续弹表单必然 UserBusy

批量触发多个表单时，前一个还没关，后一个就返回 `UserBusy`：

```
02:34:50 case-c-header |canceled=1|reason=UserBusy
02:34:52 case-e-triple |canceled=1|reason=UserBusy
02:34:54 case-g-submit |canceled=1|reason=UserBusy
```

这不是 bug，是引擎行为：**同一玩家同时只能有一个表单**。批量测试时必须逐个等待，或实现重试。这也是 `add-form-builder` 设计自动重试的直接动因。

## 版本差异（`2.0.0` 稳定 vs `2.1.0-beta`）

对 `server-ui` 的 `2.0.0`（stable）与 `2.1.0-beta.1.21.130-stable` 做了完整 diff，实质差异只有三处：

1. `2.1.0-beta` 顶部加了 `@beta` 标记
2. 版本注释号不同
3. `textField` 的 `defaultValue` 从 `string` 放宽为 `RawMessage | string`

`divider` / `header` / `label` / `submitButton` / `UIManager` / `FormRejectError` **在 `2.0.0` 中全部存在**。

### DDUI 系列是 `2.1.0` 才有的

`CustomForm` / `MessageBox` / `Observable*` / `DataDrivenScreenClosedReason` 均从**稳定版 `2.1.0`** 开始（`docs/llms-full.txt` 的 changelog「稳定版 `2.1.0`」段）。`DropdownItemData`（`label` + `value`）也只存在于 DDUI 的 `CustomForm.dropdown`，`2.0.0` 的 `ModalFormData.dropdown` 只有字符串数组。

### `2.0.0` 的依赖坑

`server-ui@2.0.0` 把 `@minecraft/server` 写在 `dependencies`（`^2.0.0`）而非 `peerDependencies`，会装出**第二份 server 类型**，导致：

```
Argument of type 'Player' is not assignable to parameter of type 'Player'.
Type 'Player' is missing: fogSettings, locatorBar, nameplateDepthTested, ...
```

解法：pnpm `overrides` 把 `@minecraft/server` 统一到项目锁定的版本。详见 `openspec/changes/add-form-builder/design.md` 的 D1。

## 复现方式

1. 在 `src/` 下建一个模块，导出接收 `system.afterEvents.scriptEventReceive` 的函数
2. 按上表构造 7 个 `ModalFormData`，每个都用固定默认值
3. 在 `src/main.js` 引入该模块
4. `pnpm run build && pnpm run sync`，游戏内 `reload`
5. 逐个 `/scriptevent fp:probe <字母>`，**每个表单提交后再触发下一个**（否则 UserBusy）
6. 读 `RealtimeGameLog-*` 里的 `FP_PROBE` 行

注意：新增模块后 `reload` 能生效，是因为构建把它合并进了 `main.js`——见 `script-loading.md` 的「`reload` 看不到新增文件」。

## 处理函数的执行环境（实测）

**`show()` 的 promise 续体不在受限执行环境中，可以直接改动世界。**

2026-12-05 真机验证：从命令打开动作表单，在处理函数里调用 `world.setTimeOfDay(6000)`：

```
handler|entered
handler|world-mutation=ok
FP_FORM|show|form=action|kind=handled
```

没有出现 `cannot be used in restricted execution`。

**这意味着**：处理函数里可以直接改世界、发消息、操作实体，不需要额外包一层 `system.run`。这一点与「命令回调」不同——命令回调运行在受限环境里，必须 `system.run` 脱离。

**仍然保留 `defer` 注入点**的原因：它是 Node 测试的同步化入口（注入 `(fn) => fn()` 即可同步验证分派逻辑），不是为规避受限环境而设。

## 端到端验证结果（实测）

2026-12-05 用真机验证了三种表单的完整链路：

| 表单 | 结果 | 关键断言 |
| --- | --- | --- |
| 字段表单（含 `body`） | `kind=submitted` | 四字段全部对上键名，无错位 |
| 动作表单 | `kind=handled` | 只调用被选中按钮，`action=second` |
| 消息表单 | `kind=submitted` | `confirmed=true` |

字段表单的实测输出：

```
modal-result|kind=submitted|flag=true|amount=10|level=normal|note=
modal-check|level-is-declared-value=true
```

两条关键点：

1. **含 `body` 时取值不错位**——`body` 降级为 `label()` 占了 1 个槽位，四个字段仍全部对上。
2. **`level=normal` 而非 `1`**——下拉返回的是声明的值，不是位置索引。这是双向映射生效的直接证据。

## 一个容易踩的坑：tree-shaking

表单模块是**纯导出库**，没有副作用。若入口只写 `import "./ui/index.js";` 而不实际使用任何导出，rollup 会把整个模块 tree-shake 掉——产物里搜不到任何 ui 代码（产物从 122 KB 降到 94 KB）。

**判定方法**：`grep -c "FP_FORM" mods/fakeplayer/BP/scripts/main.js`。为 0 说明被剔除了。

**正确用法**：由业务代码按需 `import { openForm } from "./ui/index.js";` 并实际调用。入口 `main.js` 不需要导入它。
