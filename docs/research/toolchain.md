# 工具链选型

查证时间：2026-12-04。全部在本机（aarch64 / Ubuntu 24.04 proot / Node 24.22.1）实测。

## 最终选择

| 环节 | 选择 | 版本 |
| --- | --- | --- |
| 格式化 + 质量检查 | `@biomejs/biome` | `2.6.10` |
| 类型检查 | `typescript` | `5.9.3` |
| 打包 | `archiver` | `8.0.0` |
| 包管理 | `pnpm` | `11.28.5`（系统已装） |
| 任务编排 | npm scripts | — |

**没有 bundler**。游戏原生支持 ESM 多文件，见 [script-loading.md](./script-loading.md)。

## 为什么用 Biome 取代 ESLint + Prettier

**实测结论**：Biome 在本机安装成功并运行，同时覆盖格式化与 lint。

```
biome check   → 检查 + 自动修复（实测输出诊断）
biome format  → 格式化（实测改写文件）
biome lint    → 仅检查
类型检查      → 不支持，必须另配 tsc
```

收益：直接依赖从 4 个（eslint + @eslint/js + prettier + eslint-config-prettier）减到 1 个，配置文件从两份合并为一份 `biome.json`。

**但 tsc 必须保留**：Biome 只做语法与风格检查，不解析 `@minecraft/*` 的类型。类型检查是 JS 项目最大的收益来源（能在编码期发现用了目标版本没有的 API），不能丢。

### Biome 的两个坑

**坑 1：缺 `"type": "module"` 会拒绝格式化**

实测报错：

```
× Illegal use of an import declaration outside of a module
```

项目 `package.json` 必须有 `"type": "module"`。

**坑 2：`recommended` 字段已废弃**

实测警告：

```
The use of the recommended field has been deprecated.
Use preset instead.
```

正确写法：

```json
{ "linter": { "rules": { "preset": "recommended" } } }
```

**坑 3：`files.includes` 用 glob 而非路径**

空目录会报 `No files were processed in the specified paths`，这是正常现象（没有文件可检查）。

### 不选 ESLint 的原因

- `eslint-plugin-import` 的 peer 只到 ESLint 9，与 ESLint 10 冲突
- 需要至少 4 个包 + 2 份配置才能达到 Biome 一个包的效果

## TypeScript 版本必须锁 5.9.3

**硬约束**：`typescript-eslint@8.74` 要求 `typescript >=4.8.4 <6.1.0`。

npm 上 `typescript` 的 latest 已经是 `7.0.2`，**装 7 会直接 peer 冲突**。

即使不用 typescript-eslint，TS 7 与现有生态的兼容性也未经检验，故锁 `5.9.3`。

## 两套类型环境必须分离

**实测踩坑**：游戏脚本与工具脚本的全局环境完全不同，放一个 tsconfig 里会冲突。

| | 游戏脚本 | 工具脚本 |
| --- | --- | --- |
| 运行环境 | QuickJS（游戏内） | Node.js |
| 有 `console` | 有（需手动声明） | 有（`@types/node`） |
| 有 `process` / `require` | **没有** | 有 |
| 有 DOM | **没有** | 没有 |
| 配置 | `tsconfig.json` | `tsconfig.tools.json` |

如果给游戏脚本引入 `@types/node`，`process`、`require` 这类游戏中不存在的符号会通过类型检查，直到运行时才炸。

**本项目的做法**：

- `tsconfig.json`：`include` 含 `types/**/*.d.ts`、`mods/fakeplayer/src/**/*.js`、`mods/probe/BP/**/*.js` 与 `packages/**/*.js`，`types: []`（不引入任何 @types）
- `tsconfig.tools.json`：`extends` 前者，`types: ["node"]`，只含 `tools/**/*.mjs`
- `types/game-globals.d.ts`：手动声明引擎实际支持的全局对象

`check` 脚本串联两次 tsc：

```json
"check": "biome check mods packages tools tests && tsc --noEmit && tsc --noEmit -p tsconfig.tools.json && tsc --noEmit -p tsconfig.tests.json"
```

### 引擎全局声明的最小集

```ts
declare var console: {
  log(...data: unknown[]): void;
  info(...data: unknown[]): void;
  warn(...data: unknown[]): void;
  error(...data: unknown[]): void;
};
declare function print(...data: unknown[]): void;
```

依据 `scripting/api-environment.md` 的支持清单。不要引入 `dom` lib。

## tsc 在无输入文件时退出码为 2

实测：

```
$ tsc --noEmit
error TS18003: No inputs were found in config file
退出码: 2
```

这是 tsc 的正常行为，不是配置错误。有源文件时退出码为 0。

## archiver 8 的导入方式

**实测踩坑**：archiver 8 是 ESM 包，**没有 default 导出**。

错误写法：

```js
import archiver from "archiver";       // SyntaxError: no export named 'default'
archiver("zip", { ... });              // 也不是可调用函数
```

正确写法：

```js
import { ZipArchive } from "archiver";
const archive = new ZipArchive({ zlib: { level: 9 } });
```

`package.json` 的 `exports` 指向 `./index.js`，源码就是 ESM，导出 `Archiver` 基类与 `ZipArchive` / `TarArchive` / `JsonArchive` 子类。

## 为什么不用系统 zip

本机**没有** `zip` / `unzip` 命令。archiver 是纯 JS，`engines: node >=18` 满足。

备选是 `python3 -m zipfile`（系统有 python3），但会让构建链路跨语言，且需处理路径分隔符，不值得。

## 为什么不用 @minecraft/core-build-tasks

官方包 `@minecraft/core-build-tasks@5.7.1` 存在，但：

- 依赖 `just-scripts`、`vitest`、`esbuild`、`@microsoft/api-extractor`、`@rushstack/node-core-library` 等一大批
- 需要 `just` 任务运行器，而本机没装 `just`
- 面向的是 minecraft-scripting-libraries 那种多包仓库，对单模组过重

## 格式化与检查的范围

`biome.json` 的 `files.includes` 排除：

```
dist/                  构建产物
node_modules/          依赖
docs/                  资料缓存与文档
tools/wiki/samples/    维基查询示例输出（.md 是数据不是文档，Biome 会误判）
```

`tools/wiki/samples/` 必须排除：里面的 `.md` 是维基表格数据，行宽远超
`lineWidth: 100`，Biome 会逐行报格式错误。

检查覆盖 `mods/*/src`、`mods/*/{BP,RP}`（产物除外）、`packages/`、`tools`、`tests`。

## 依赖安装实测记录

```bash
# 全部可正常安装，无 peer 冲突
pnpm add -D @biomejs/biome@2.6.10 typescript@5.9.3 archiver@8.0.0
pnpm add -D @minecraft/server@2.5.0-beta.1.21.130-stable \
  @minecraft/server-ui@2.1.0-beta.1.21.130-stable \
  @minecraft/server-gametest@1.0.0-beta.1.21.130-stable \
  @minecraft/debug-utilities@1.0.0-beta.1.21.130-stable \
  @minecraft/common@1.2.0 @minecraft/vanilla-data@1.21.130
pnpm add -D @types/node@24
```

Biome 会拉入 10 个平台可选依赖（`@biomejs/cli-*`），pnpm 的供应链策略需要放行，已写入 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
