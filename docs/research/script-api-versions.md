# Script API 版本映射

查证时间：2026-12-04。数据来源：`docs/llms-full.txt` 的 `/versions/index.md` 章节，与 npm registry `dist-tags` 实测。

## 用途

回答三个问题：

1. 目标游戏版本对应哪个 `@minecraft/*` API 版本
2. 该 API 版本有没有 beta 线
3. 类型检查该锁定哪个版本

## @minecraft/server

| API 版本 | 稳定分支 MC | 预览分支 MC | 首次发布 |
| --- | --- | --- | --- |
| `2.11.0` | — | `1.26.50.26` | 2026-07-21 |
| `2.10.0` | `1.26.44` | `1.26.50.26` | 2026-06-02 |
| `2.9.0` | `1.26.36` | `1.26.50.22` | 2026-04-21 |
| `2.8.0` | `1.26.21` | `1.26.40.24` | 2026-03-10 |
| `2.7.0` | `1.26.14` | `1.26.30.26` | 2026-01-27 |
| `2.6.0` | `1.26.3` | `1.26.20.20` | 2025-12-03 |
| `2.5.0` | `1.21.132` | `1.26.10.22` | 2025-10-14 |
| `2.4.0` | `1.21.124` | `1.26.0.24` | 2025-09-03 |
| `2.3.0` | `1.21.114` | `1.21.130.22` | 2025-07-22 |
| `2.2.0` | `1.21.102` | `1.21.120.23` | 2025-06-10 |
| `2.1.0` | `1.21.95` | `1.21.110.22` | 2025-04-22 |
| `2.0.0` | `1.21.84` | `1.21.100.20` | 2025-01-30 |

**读法**：稳定分支列是「该 API 版本进入稳定版游戏时的游戏版本」；预览分支列是「该 API 版本首次出现在预览版时的游戏版本」。

## 本项目的版本决策

最低支持游戏版本 `1.21.130`，对应关系：

```
游戏 1.21.130
├── 稳定线：@minecraft/server 2.4.0（1.21.124 起稳定，2.5.0 要 1.21.132）
└── beta 线：@minecraft/server 2.5.0-beta.1.21.130-stable
```

清单依赖写 `"beta"`（游戏自动选最新 beta），devDependencies 锚定 `2.5.0-beta.1.21.130-stable`（最低版本能用的 API）。

## @minecraft/server-ui

| API 版本 | 稳定分支 MC | 预览分支 MC |
| --- | --- | --- |
| `2.3.0` | — | `1.26.50.26` |
| `2.2.0` | `1.26.44` | `1.26.50.26` |
| `2.1.0` | `1.26.21` | `1.26.40.24` |
| `2.0.0` | `1.21.84` | `1.21.100.20` |

`1.21.130` 对应 `2.1.0-beta.1.21.130-stable`（稳定线是 `2.0.0`）。

## @minecraft/server-gametest

**这一项容易踩坑，实测数据如下。**

npm 上共 303 个版本，其中**只有一个不含预发布后缀**：

| 版本 | 发布时间 | peer 依赖 |
| --- | --- | --- |
| `0.1.0` | 2024-09-17 | 无 |

该 `0.1.0` 是早期版本，不适用于 1.21.130。1.21.130 时代**只有 beta 版本**：

```
1.0.0-beta.1.21.130-preview.20 / .22 / .24 / .25 / .26 / .27 / .28
1.0.0-beta.1.21.130-stable
```

**准确表述**：`server-gametest` 自 1.0.0 系列起没有 stable 版本，长期只有 beta。不要写成「全生态无 stable」——`0.1.0` 是个例外，但它是 2024 年的老版本。

`SimulatedPlayer` / `spawnSimulatedPlayer` 只存在于这个模块，所以做假人必须开 Beta APIs 实验开关。

## @minecraft/common

| 版本 | 说明 |
| --- | --- |
| `1.3.0` | latest |
| `1.2.0` | server 2.x 的 peer 要求 `^1.2.0` |

## @minecraft/vanilla-data

按游戏版本发布，`1.21.130` 存在对应版本。server 的 peer 要求 `>=1.20.70`。

## @minecraft/math

`2.4.1` 为 latest。这是**运行时库**不是类型包，会被打进产物，peer 要求 `@minecraft/server ^1.15.0 || ^2.0.0`。本项目暂未引入。

## @minecraft/debug-utilities

`1.0.0-beta.1.21.130-stable` 对应 1.21.130。peer 只要 `@minecraft/server ^2.0.0`，与方案 A 兼容。

官方 README 声明该模块仍为 pre-release：「It may change or it may be removed in future releases」。

## 复现方法

```bash
# 查某个包的全部版本
curl -s https://registry.npmmirror.com/@minecraft/server | python3 -c \
  'import json,sys; d=json.load(sys.stdin); print(d["dist-tags"])'

# 查某版本是否存在于 1.21.130
curl -s https://registry.npmmirror.com/@minecraft/server-gametest | python3 -c \
  'import json,sys; d=json.load(sys.stdin); print([v for v in d["versions"] if "1.21.130" in v])'

# 查本地文档的版本映射表
grep -A20 'minecraftserver' docs/llms-full.txt | head -30
```

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
