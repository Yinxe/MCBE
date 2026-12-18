# 清单格式与本地化

查证时间：2026-12-04。来源：`~/gitRepos/bedrock-wiki` 的 `concepts/manifest.md`、`text/text-intro.md`，以及 `~/gitRepos/bedrock-samples` 的官方清单。

## format_version 选 2 还是 3

| 版本 | 状态 | 特点 |
| --- | --- | --- |
| `1` | 遗留 | 仅皮肤包还在用 |
| `2` | 支持 | 版本写数组 `[0, 1, 0]`，不支持 pack settings |
| `3` | 推荐 | 全部版本必须是 SemVer 字符串，新增 pack settings |

**本项目选 2**，理由：

- 官方 `bedrock-samples`（游戏 1.26.60 随包）的行为包清单仍是 `format_version: 2` + 数组版本
- v3 要求 `metadata.authors` 必填（wiki 记载这是已知的非预期行为）
- v3 对 1.21.130 的兼容性无保证

注意：**脚本模块的依赖版本永远是字符串**，与清单 format_version 无关。

## UUID 规则

- 每个包、每个模块各需一个，**全部互不相同**
- 必须是 v4（随机）
- **固定写死**，不能在构建时重新生成

最后一条很重要：UUID 是包的身份。每次构建重新生成会让游戏把每个构建当成新包，世界里的旧包不会收到更新。

**版本升级时**改 `header.version`，不改 UUID。

## 依赖声明的两种形式

| 形式 | 字段 | 用途 |
| --- | --- | --- |
| 包依赖 | `uuid` + `version` | 依赖另一个包，如 BP 依赖 RP |
| 模块依赖 | `module_name` + `version` | 依赖游戏内置脚本模块 |

**不要同时写 `uuid` 和 `module_name`**，二选一。

### 模块依赖的版本写法

自游戏 v1.21.120 起，`version` 可以写字符串 `"beta"`，表示「总是选择该模块的最新 beta 版本」。

```json
{ "module_name": "@minecraft/server", "version": "beta" }
```

本项目四个模块都写 `"beta"`。这样游戏自动解析，避免版本错配（例如 server 锁 2.4.0 而 gametest 期望 2.5.0-beta）。

代价：世界必须开启 Beta APIs 实验开关。

### 包依赖的版本必须一致

BP 依赖 RP 时，`version` 必须等于 RP 的 `header.version`。不一致会导致资源包未被正确应用。

## 本地化：必须要有 languages.json

**实测踩坑**：首版只建了 `zh_CN.lang` 与 `en_US.lang`，漏了 `languages.json`，结果包列表直接显示 `pack.name` 原始 key，不显示中文。

wiki `text/text-intro.md` 原文：

> When editing language files one must also add a `languages.json` file in the `texts` folder containing an array with each of the languages you plan to change. This lets Minecraft know that it should apply localization for these languages.

**正确结构**：

```
FakePlayerRP/texts/
├── languages.json    ["zh_CN", "en_US"]   ← 缺这个就不生效
├── zh_CN.lang
└── en_US.lang
```

`languages.json` 的内容必须与实际的 `.lang` 文件一一对应。

## 哪些字段可以用本地化 key

| 位置 | 能否用 key |
| --- | --- |
| RP 的 `header.name` / `header.description` | 能，需要 RP 自己有 `texts/` |
| BP 的 `header.name` / `header.description` | 理论上能，但 BP 通常不带 `texts/`，实际不会翻译 |
| pack settings 的 `text` 字段 | 能 |

**本项目的做法**：BP 直接写中文显示名（不依赖本地化），RP 用 `pack.name` / `pack.description` key。

## metadata.authors

format_version 2 下非必填，但建议写上。format_version 3 下必填。

## 完整清单示例（本项目实际使用）

```json
{
  "format_version": 2,
  "header": {
    "name": "假人框架",
    "description": "...",
    "uuid": "3231c489-a00c-4e15-96ef-22d08bce130d",
    "version": [0, 1, 0],
    "min_engine_version": [1, 21, 130]
  },
  "modules": [
    { "type": "data", "uuid": "...", "version": [0, 1, 0] },
    {
      "type": "script",
      "language": "javascript",
      "entry": "scripts/main.js",
      "uuid": "...",
      "version": [0, 1, 0]
    }
  ],
  "dependencies": [
    { "uuid": "<RP header uuid>", "version": [0, 1, 0] },
    { "module_name": "@minecraft/server", "version": "beta" },
    { "module_name": "@minecraft/server-ui", "version": "beta" },
    { "module_name": "@minecraft/server-gametest", "version": "beta" },
    { "module_name": "@minecraft/debug-utilities", "version": "beta" }
  ],
  "metadata": { "authors": ["Yinx"] }
}
```

## 校验 schema 的位置

官方 JSON Schema 在 `~/gitRepos/bedrock-samples/metadata/json_schemas/`：

```
client_server/packaging/3.0.0/
├── Manifest.json
├── NativeModuleDependency.json
├── VersionSelectType.json    ← 这里定义 "alpha" / "beta" / "internal" 合法值
└── ...
```

`VersionSelectType.json` 实测内容：

```json
{ "enum": ["alpha", "beta", "internal"] }
```

这证实 `"beta"` 是 schema 认可的合法值。

## 自定义物品

自定义物品的定义、贴图复用、名称与颜色、合成配方与 `unlock`、命名空间，
以及**物品使用该订阅哪个事件**，统一见 [custom-item.md](./custom-item.md)。

本文只保留与清单、本地化直接相关的一条：物品名称走 `item.<identifier>` 键，
且 `languages.json` 必须列出语言，否则翻译不生效（见上文「本地化」一节）。
