# 模运算回绕：用「新值减一」反推旧值

**记录时间**：2026-12-09（1.21.130 / `item-storage` 的 `reserve` 回滚实现）

**症状**：写「失败时回滚状态」的代码，用 `旧值 = 新值 - 1` 反推。单测全绿、静态检查通过、代码读起来毫无问题——因为绝大多数时候它确实是对的。只有在值回绕的那一次（1/15 的概率）会把状态写坏，而写坏的后果是**持有旧句柄的调用方莫名失效**，现场离事故点很远。

**影响范围**：任何「递增后回滚」的场景，只要递增是模运算（计数器、代数、世代号、版本号、环形缓冲区索引）。本项目具体位置：`packages/item-storage/src/storage.js` 的 `reserve()` 失败回滚。

## 误判过程

第一版实现写的是：

```js
// alloc 内部已 bumpGeneration，返回的 generation 是新值
// 「旧值 = 新值 - 1」，看起来天经地义
touchedGenerationBefore = generation - 1;
```

推理链看起来完整：`bumpGeneration` 每次 +1，所以新值减一就是旧值。

**没查的一件事**：`bumpGeneration` 到底是不是单纯 +1。

真实实现（`allocator.js:112`）：

```js
export function bumpGeneration(state, ordinal) {
  const current = state.generations[ordinal] ?? 0;
  const next = (current % (HANDLE_RADIX.G - 1)) + 1;   // ← 模 15 回绕
  state.generations[ordinal] = next;
  return next;
}
```

`HANDLE_RADIX.G = 16`，所以代数在 **1..15** 之间循环，15 的下一个是 1。

实测验证：

```
旧值 15 → 新值 1
若用「新值-1」反推旧值，会得到 0 （错，真实旧值是 15）
```

回滚写入 0 而不是 15，后果：该槽的代数从 15 变成 0，而任何持有代数 15 的句柄会被 `isStale()` 判为失效（因为 `actual !== projected`）——**一个本来有效的句柄被回滚动作弄坏了**。

## 真因

`bumpGeneration` 的语义是「取下一个代数」，不是「代数加一」。在模运算下：

- `next = (current % 15) + 1`
- 当 `current = 15` 时 `next = 1`，`next - 1 = 0 ≠ 15`

`next - 1` 只在 `current < 15` 时成立。这个「绝大多数时候成立」正是它危险的地方——测试用例通常从代数 1 开始跑，永远走不到回绕分支。

## 修复

改为**在递增发生之前快照**，而不是事后反推：

```js
// alloc 调用前
const preAllocGenerations = [...allocator.generations];

const result = alloc(allocator, { ... });

// alloc 返回后，从快照取旧值
touchedOrdinal = ordinal;
touchedGenerationBefore = preAllocGenerations[ordinal] ?? 0;
```

代价是一次数组浅拷贝（桶数 × 27 个数字），比整体深拷贝 `generations` 便宜，且对任何递增语义都正确——不管它是 +1、模运算还是别的。

**关键取舍**：`design.md` 的 D7 原本写「只记录 `alloc` 实际改动的那一格旧值，不整体深拷贝」，理由是「27 × 桶数 的数组每次拷贝代价过高」。实现时发现**必须在 alloc 前知道是哪个格**，而 alloc 前拿不到返回值——所以要么让 alloc 回传旧值（改签名，影响面大），要么浅拷贝一份。选了浅拷贝，并把理由补进 design。

## 教训

**看到「新值减一还原旧值」就停下来查递增的语义。** 判据：递增函数体里有没有 `%`、`&`、`Math.min`、边界判断——只要有任意一个，反推就不成立，必须改成事前快照。

更一般地：**回滚的正确实现是「存快照」，不是「逆运算」。** 逆运算要求你准确知道正向操作的全部语义（含边界与回绕），而快照不要求你理解任何东西。只有当快照代价确实不可接受时才考虑逆运算，且必须为每个边界写测试。

**测试的盲区**：如果测试只从初始状态（代数 0/1）开始跑，永远测不到回绕。写「回滚正确性」测试时，必须显式构造**边界前一刻的状态**（代数 15），否则这个分支永远不被执行。

## 与技能文档的分工

本文是可迁移的经验。具体到 item-storage 的代数语义与句柄编码，见
`openspec/specs/item-storage-api/spec.md` 与 `docs/research/item-storage.md`。
