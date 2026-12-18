# OpenSpec 与 docs/ 的分工：官方立场与自动化链路

**查证时间**：2026-12-08（`openspec` 2.3.0，Android + LeviLauncher 1.6.0）

**用途**：说明为什么 `docs/` 不做成 OpenSpec artifact、官方推荐用什么机制维护它，
以及本项目怎么把「归档时更新文档」做成可执行链路。改 `config.yaml` 的 `lifecycle` 前先看这里。

## 结论

| 问题 | 答案 |
| --- | --- |
| 能让 OpenSpec 直接写 `docs/` 吗 | **不能**。artifact 的 `generates` 出不了 change 目录 |
| 官方推荐怎么维护项目文档 | 留在项目自己的文档文件里，用 **`lifecycle` 动作**在检查点更新 |
| 本项目怎么落地 | `change.archive.completed` 挂两个动作 + `pnpm run docs:check` 校验一致性 |

## 一、为什么 docs 不做成 artifact（实测否定）

最初的想法是 fork schema、加一个 `research` / `pitfall` artifact 直接产出到 `docs/`。实测两条路都不通：

**路一：让 `generates` 指向 change 目录外。**

```yaml
- id: research
  generates: ../../docs/research/probe.md
```

```
✗ Invalid schema: artifacts.0.generates: generates field must be a relative path inside its allowed directory
```

约束在 `dist/core/artifact-graph/types.js` 的 `relativePathSchema`：绝对路径、含 `..` 的路径、
含 `\0` 的路径一律拒绝。这是**故意的设计**——artifact 必须落在 change 目录内，
归档时才能整体搬进 `archive/`。绕不过去，也不该绕。

**路二：artifact 产出在 change 内，归档时手工合并。**

能跑通（我实际建过 change 验证），但结果更糟：docs 里会多一份**需要手工同步的副本**，
而 change 归档后又保留一份在 `archive/`。同一份结论两个来源，必然分叉。
官方 skill 也明确说 `context` / `rules` 是「给 agent 的约束，不是产物内容」。

**结论：docs 不是 OpenSpec 的产物，是项目自己的文档。** 放弃把它塞进 artifact 图。

## 二、官方立场（原文）

[Project configuration](https://openspec.dev/docs/project-config) 关于 `context` 字段：

> Use `context` for facts and constraints that should shape workflow output.
> **Keep durable project documentation in the project's documentation files**,
> and leave out anything the agent can learn by reading the code.

[Customize 总览](https://openspec.dev/docs/customize) 给出四个层次的定制手段：

| 手段 | 改什么 | 何时用 |
| --- | --- | --- |
| `context` / `rules` / `operations` | 注入 workflow 的指令 | 想让 agent **怎么写**产物 |
| **`lifecycle`** | 特定检查点的**离散动作** | 想在某个时机**做一件事** |
| fork schema | 产物种类与模板 | 想改**产出哪些文件** |

「归档时更新 docs」属于「在某个时机做一件事」，对应的是 **`lifecycle`**，
而不是 fork schema。这是官方分层里唯一正确的落点。

## 三、`lifecycle` 的契约（2.3.0）

本地 2.2.0 **没有**这个命令（`openspec lifecycle --help` → `unknown command`），2.3.0 才有。
2.2.0 读到 `lifecycle:` 块**不报错也不生效**——静默忽略，比报错更危险。

六个内置钩子（`dist/core/lifecycle.js` 的 `LIFECYCLE_HOOKS`）：

```
change.create.before / change.create.completed
change.apply.before  / change.apply.completed
change.archive.before / change.archive.completed
```

配置在 `openspec/config.yaml` 的顶层 `lifecycle:`：

```yaml
lifecycle:
  actions:
    <kebab-case-id>:
      title: 可选，展示用
      description: 可选
      instructions: |    # 必填，agent 照着做
        ...
  triggers:
    - on: change.archive.completed   # 必填，钩子名
      action: <id>                   # 必填，必须存在于 actions
      mode: auto | suggest           # 必填
```

**关键限制**：OpenSpec 只负责**解析并投递**动作，不执行任何东西。
`openspec lifecycle actions` 只列出配置；真正的执行由 agent 按 `instructions` 自己做。
所以动作要写成「给 agent 的可执行指令」，不是脚本。

校验方式：

```bash
openspec lifecycle actions                    # 列全部
openspec lifecycle actions --at <hook>        # 看某钩子的指令全文
openspec instructions archive --change <id> --json   # 看实际投递内容
```

`lifecycle:` 是**严格校验**的：未知键、非 kebab-case 的 action id、
指向不存在 action 的 trigger、非法的 hook 名，任何一条都会让整个块失效（fail closed）。
其余字段则是宽容的（单字段失败只丢该字段）。

## 四、本项目的落地

### 配置

`openspec/config.yaml` 末尾挂两个动作在 `change.archive.completed` 上，都是 `auto`：

| 动作 | 职责 | 跳过条件 |
| --- | --- | --- |
| `harvest-research` | 把可复用的事实结论并入 `docs/research/` | 本轮没产出可复用事实 |
| `harvest-pitfall` | 把踩过的坑并入 `docs/pitfalls/` | 本轮没踩到值得记的坑 |

两个动作都写明「没有就跳过」，避免为凑数产出垃圾文档。
文档格式引用各自的 `README.md`（研究结论与研究索引、踩坑模板与索引），
不在 `instructions` 里重复一遍——README 是唯一来源。

### 校验

`pnpm run docs:check`（`tools/docs-check.mjs`）检查三条：

1. 每个文档文件都在索引表里有链接
2. 索引里的每个链接都指向存在的文件
3. 每个文档前 15 行有查证时间标记（`查证时间` / `最后更新` / `复核时间` / `记录时间`）

**为什么必须有这一步**：索引靠手工维护必然漏。实测首次运行抓出 **8 处真实不一致**——
4 个文档没进索引、4 个文档缺查证时间。这些不是本轮引入的，是长期漂移积累的。
把一致性做成可执行检查，比写在规范里靠自觉可靠。

索引之间互相引用（`pitfalls/README.md` → `research/README.md`）不算文档条目，脚本会跳过。

### 完整链路

```
归档 change
  → lifecycle 投递 harvest-research / harvest-pitfall 到 agent
  → agent 判断有没有可写的内容，有则写入 docs/ 并更新索引
  → pnpm run docs:check 确认一致
```

`operations.archive.guidance` 里也写了一条，让 agent 归档后主动跑校验。

## 五、两个载体的边界

| 内容 | 去哪 | 判据 |
| --- | --- | --- |
| 系统**应该怎么行为** | `openspec/specs/` | 可测试的行为契约，归档时由 OpenSpec 自动维护 |
| 某个 API / 机制**是什么行为** | `docs/research/` | 查得到的事实，带查证时间与复现方式 |
| **我们踩过什么坑** | `docs/pitfalls/` | 只有踩过才知道的经验，含误判过程 |
| 本轮**为什么这么实现** | change 的 `design.md` | 随 change 归档，不进 docs |

分界判据：**能被「下次照着重跑」复现的进 docs，只对本次变更成立的不进**。
design.md 天然属于后者——它解释的是这一次的选择，归档后作为历史保留在 `archive/` 里。

## 复现验证

```bash
openspec --version                    # 必须是 2.3.0+，2.2.0 没有 lifecycle
openspec lifecycle actions            # 应列出两个动作在 change.archive.completed 上
openspec instructions archive --change <任一 change> --json | grep -A3 lifecycle
pnpm run docs:check                   # 退出码 0
```
