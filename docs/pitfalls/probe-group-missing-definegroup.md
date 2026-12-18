# 探针组「模块求值成功但组未注册」

**记录时间**：2026-12-08（1.21.130 / 探针包 0.4.0）

**症状**：新增的探针组 `/scriptevent fp:probe <组名>` 报 `not-found`，组名不在
`boot|ready|groups=...` 的列表里。但源码已写、`pnpm run check` 通过、
`sync:probe` 显示同步成功、游戏侧产物文件里也确实有该组的代码。

**影响范围**：任何新增探针组。症状看起来像「同步没生效」或「打包漏了文件」，
实际两者都正常。

## 误判过程

按「文件是否到位」的方向排查了三轮，每轮都证明文件是对的：

1. **怀疑打包漏文件** → `grep` 产物，组的常量与 `describe`/`observe` 调用都在
2. **怀疑同步没生效** → 对比游戏侧与产物文件，字节数完全相同（1019528）
3. **怀疑游戏没重载** → 日志有 `Plugin Discovered`，`reload` 也确实执行了
4. **怀疑目录结构导致求值顺序问题** → 把 `groups/<组>/` 目录结构改成单文件
   `groups/<组>.js`，仍然未注册
5. **怀疑 `describe` 抛错被吞** → 在 `describe` 前插 `console.info`，
   **日志出现了这一行**，证明模块求值到了，但组仍不在列表

第 5 步是转折点：模块执行到了 `describe` 那一步，组却查不到。这说明
`describe` 与「组可被执行」是**两套注册表**。

## 真因

探针框架有两套独立注册：

| API | 注册什么 | 决定什么 |
| --- | --- | --- |
| `describe(name, opts)` | 用例分组（tags / needs / timeout） | 用例的属性继承 |
| `defineGroup(name, desc, run)` | 可执行组（`RUNNERS`） | `/scriptevent` 能否找到该组 |

`boot|ready|groups=` 打印的是 `groupNames()`，它读 `RUNNERS` —— **只由
`defineGroup` 填充**。只调 `describe` 不调 `defineGroup` 时，模块正常求值、
`describe` 正常注册分组、用例也正常注册，但组永远不出现在可执行列表里。

```js
// 只有 describe：模块求值成功、用例注册成功、但 /scriptevent 找不到组
describe(GROUP, { tags: ["probe"], needs: ["arena"] });
observe(`${GROUP}:case`, {...}, async (ctx) => { ... });

// 必须再加 defineGroup 与一个 run 函数
async function run() {
  const cases = select(GROUP);
  const scheduler = createPreparedScheduler(cases);
  const result = await scheduler(cases, {});
  for (const item of result.cases) { /* 输出结论 */ }
}
defineGroup(GROUP, "组说明", run);
```

## 修复

补上 `run()` 与 `defineGroup(GROUP, desc, run)`。`run()` 的写法照抄任一既有
单文件组（如 `groups/chunkview.js`）：取筛选 → 建调度器 → 逐条输出
`FP_TEST|...` 与 `formatCaseLine`。

## 教训

**「模块求值了」不等于「注册成功」，必须验证到可执行列表这一层。**

定位这类问题时，最快的判别手段是**在注册调用前插一行日志**：日志出现而列表
里没有，就把问题锁定在「注册 API 用错或漏调」，不必再查文件、同步、重载。
反过来，日志不出现才是文件或加载问题。

三条可迁移的规则：

1. **新增可执行组后，验证判据是 `boot|ready|groups=` 里出现组名**，不是
   「代码写完了」也不是「同步成功了」。`grep` 产物只能证明文件到了。
2. **一个框架有多套注册表时，先确认每个 API 各填哪一套**。`describe` 与
   `defineGroup` 名字都像「注册」，职责完全不同。
3. **日志要插在可疑调用的紧邻位置**，不要插在文件开头。插开头只能证明「模块
   被加载」，无法区分「求值到一半抛错」与「求值完成但注册无效」。
