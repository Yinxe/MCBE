# 表单运行时校验只在真机触发

**记录时间**：2026-12-09（FakePlayer v0.8.26–0.8.36，Minecraft 1.21.130）

**症状**：`pnpm run check` 全绿、`pnpm run test` 全绿、`pnpm run preview` 渲染正常，
但进游戏点开新做的表单就报 `Unhandled promise rejection`，界面上什么也没有。

本轮连续踩了三次，报错各不相同：

```
Error: 字段：键名「0」不合法。只允许字母、数字、下划线、美元符，且不能以数字开头
    at assertFields
Error: 字段「slot」的下拉：第 1 项缺少 label
    at assertDropdown
Error: 字段「slot」的下拉：default（0）不在选项内，可选值为 1 / 2 / 3 / 4 / 5 / 6
    at assertDropdown
```

**影响范围**：任何通过 `modalForm` / `actionForm` 构建的表单。三处校验分别在
`ui/core/validate.js` 的 `assertFields`、`assertDropdown` 里，都是**运行时**抛错，
类型系统与静态检查都看不见。

## 误判过程

三次都以为是别的原因：

1. 第一次看到 `键名「0」不合法`，以为是字段名写错，去翻 `USE_ITEM_FIELD` 常量——
   实际是 `fields` 传了**数组**，数组的下标 `0` 被当成字段名。
2. 第二次看到 `第 1 项缺少 label`，以为 `label` 忘了赋值——实际是 `label` 是
   `RawMessage` 对象，而校验器只认 `string`。我先放宽了 `fields.js` 的类型注解，
   却没同步改 `validate.js`，类型与校验器脱节。
3. 第三次看到 `default（0）不在选项内`，以为主手槽位号算错了——实际是默认值写死
   为 `MAINHAND_SLOT`，而主手为空时选项里根本没有槽 0。

## 真因

**`preview` 走的是渲染路径，不经过校验链**。它调用 `render()` 把表单定义转成
`emitted` 序列再画 ASCII，`modalForm()` / `assertFields()` / `assertDropdown()`
一个都不执行。所以「预览能画出来」只证明渲染没问题，**不证明表单能打开**。

而 `pnpm run check` 的 tsc 只检查类型：`fields` 传数组时类型可能是
`Record<string, any>` 而侥幸通过；`label` 放宽类型后 `validate.js` 里的
`typeof !== "string"` 不受类型约束影响。

## 修复

1. **`fields` 传对象**：`{ [FIELD.SLOT]: dropdown(...) }`，不是 `[dropdown(...)]`。
2. **校验器与类型同步放宽**：`validate.js` 新增 `isRenderableLabel()`，接受字符串与
   `RawMessage`（`text` / `translate` / `rawtext` 任一非空），`assertFields` 与
   `assertDropdown` 都用它。
3. **默认值必须落在选项内**：按优先级取「主手有物品→槽 0，否则→首项」。
4. **加测试直接调用 `modalForm`**，让校验链进入可自动化的范围：

```javascript
let built = true;
try {
  modalForm({ title: "使用物品", body: menu.renderUseItemBody(items), fields });
} catch (error) {
  built = false;
  buildError = error.message;
}
t.expect.toBe(built, true, `表单应通过 modalForm 校验，实际报错：${buildError}`);
```

这条测试覆盖了前两次报错；第三次的「主手为空」边界另加了一条用例。

## 教训

1. **新建或修改表单后，测试里必须调一次真实的 `modalForm` / `actionForm`**，
   不能只断言 `buildXxxFields()` 的返回结构。结构对不代表能通过校验。
2. **放宽某个字段的类型时，同步搜索校验器里的 `typeof ... !== "string"`**。
   类型注解和运行时校验是两份独立的真相，改一份不改另一份就是给自己埋雷。
3. **凡是「默认值」参数，都要问「这个值一定在候选集合里吗」**。写死常量在
   集合会变的情况下必然有某个输入让它失效。
4. **`preview` 能画出来 ≠ 表单能打开**——除非预览场景里显式调了 `modalForm` /
   `actionForm` 的校验。这条在 2026-12-09 晚已被部分消除：`tools/preview/scenes.mjs`
   的 `recycleForm` 现在会调 `assertFields`，非法字段名在预览阶段就会失败。
   **但这是逐场景补的，不是框架保证**——新建预览场景时仍 MUST 自己调校验，
   否则该场景的「通过」依旧是假保证。
5. **字段名只能含字母、数字、下划线、美元符，且不能以数字开头**。别用冒号、点、
   短横线做分隔符——`unit:0` 看着自然，但引擎把它当取值键，一律拒绝。
