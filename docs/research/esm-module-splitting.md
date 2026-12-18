# ESM 模块拆分后的两条静默失效

**查证时间**：2026-12-08（Node 22 / tsc 5.9.3 / 项目 `checkJs` + `strict` 配置）

把一个模块级的 `let` 变量与它的写入点拆到不同文件后，会出现两个**不报错或只报错在调用方**的问题。两条都在本轮探针源码拆分中实际发生。

## 1. `export let` 在定义模块内可赋值，导入方只读

**结论**：`export let x` 的导入绑定是**只读视图**。定义模块内部可以正常赋值，导入方赋值抛 `TypeError: Assignment to constant variable.`。

实测（Node 22）：

```js
// a.mjs
export let x = 1;
export function bump() { x += 1; }

// b.mjs
import { x, bump } from "./a.mjs";
bump();          // x 变成 2 —— 导入方看到的是实时值
x = 5;           // TypeError: Assignment to constant variable.
```

**判据**：拆分前先数写入点。若全部写入都在定义模块内（典型是 `describe({ beforeAll })`，而 `beforeAll` 随 `describe` 一起搬到了共享模块），`export let` 就够了，不需要写访问器。本轮 `storage-live` / `storage-api` 的写入点各只有 1–2 处且全在 `beforeAll` 内，因此访问器是多余抽象。

**复现**：把上述两个文件写成 `.mjs` 后 `node b.mjs`。

## 2. 跨模块后 TS 的控制流类型推断断裂

**结论**：`let storage = null` 在同一函数作用域链内被赋值为对象时，TS 能沿控制流推出对象类型；**赋值发生在回调里、读取发生在另一个模块时推断失效**，导入方拿到的类型是 `null`，所有 `storage.xxx()` 报 `Property 'xxx' does not exist on type 'never'`。

实测报错形态（`tsc --noEmit`，`checkJs` + `strict`）：

```
error TS2339: Property 'reserve' does not exist on type 'never'.
error TS18047: 'storage' is possibly 'null'.
```

**修复**：给声明加 JSDoc 类型标注。

```js
/**
 * @type {object | null}
 */
export let storage = null;
```

`register()` 之类返回 `Promise<object>` 的工厂没有更具体的类型，因此标注到 `object` 即可；调用方仍需先判空。

**为什么容易误判**：报错全部落在**导入方**（分段文件），而问题在**定义方**（共享模块）的声明。看到一堆「属性不存在于 never」时第一反应是检查分段文件有没有正确导入，方向就错了。判据是「这个变量声明时有没有类型标注」。

**复现**：把一个 `let x = null` + 回调内赋值 + 另一文件读取的三件套写成 `.js`，用 `tsc --noEmit --checkJs --strict` 检查。

## 3. 附带发现：`guarded(` 时代的守卫测试会静默空转

**结论**：以「源码里存在某个符号」为判据的回归测试，在载体改名后不会失败，只会变成恒真断言。

本轮实测：`tests/refactor-inventory.test.mjs` 里一条检查「注释挂在正确的子探针上」的测试按 `guarded("<组>", "<子探针>"` 解析源码，而 8.x 迁移到 `observe` 后源码与产物里 `guarded(` 各出现 **0 次**——`original` 映射恒为空，循环体一次都没执行，断言恒真。同类问题：`tools/split-probe-group.mjs` 整份工具按同一符号切块，已完全不可用，但它的测试用构造的假源码所以一直是绿的。

**判据**：给「解析源码结构」的测试加一条自检——解析结果的数量必须大于 0，且与另一个独立来源（如产物或基线快照）比对。只断言「没找到问题」的测试无法区分「真的没问题」与「什么都没检查」。

**验证方式**：临时制造一个已知缺陷（删掉一条用例 / 把注释挪到上一条），确认测试变红；恢复后变绿。本轮用这个手法验证了三条新加的形态检查。
