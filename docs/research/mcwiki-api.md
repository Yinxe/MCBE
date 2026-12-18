# 中文 Minecraft Wiki 查询

查证时间：2026-12-04。数据来自本机对 `zh.minecraft.wiki` 的实际请求。

本文回答：**要查某个方块/物品/实体的游戏数据，该走哪条路、怎么查、哪里会踩坑。**

工具在 `tools/wiki/`，命令行入口 `tools/wiki_cli.py`。

## 站点事实

| 项 | 值 |
| --- | --- |
| 地址 | `https://zh.minecraft.wiki` |
| 引擎 | MediaWiki `1.45.8` |
| 搜索 | CirrusSearch（Elasticsearch） |
| 内容许可 | **CC BY-NC-SA 3.0** |
| 规模 | 条目 10,699 / 页面 193,257 / 图片 116,055（实测） |
| 中文变体 | `zh` `zh-hans` `zh-hant` `zh-cn` `zh-hk` `zh-tw` |

**许可约束**（决定我们能用它做什么）：

- 必须署名并链接到条目；给 `?action=history` 链接通常认为合格
- **不得商用**
- 衍生作品须同样以 CC BY-NC-SA 3.0 发布

站点另有《生成式AI使用方针》，明确禁止用 AI 编辑 wiki，并认为把 wiki 内容当训练数据很可能违反许可。**只读查询 + 署名引用**是安全用法。

## 两条通道

### Action API（主力）

```
https://zh.minecraft.wiki/api.php?action=...&format=json&formatversion=2
```

`formatversion=2` 必须加：`pages` 变成数组而不是以 pageid 为键的对象，便于遍历。

### REST（读 wikitext 最干净）

```
https://zh.minecraft.wiki/rest.php/v1/page/{标题}
```

返回页面对象含 `source`（wikitext 全文）、`license`、`latest`。

实测可用端点：

| 端点 | 说明 |
| --- | --- |
| `/v1/page/{标题}` | 页面对象 + wikitext 源码 |
| `/v1/page/{标题}/bare` | 元数据，不含正文 |
| `/v1/page/{标题}/html` | Parsoid HTML，**1.7 MB，不要整页拉** |
| `/v1/page/{标题}/history` | 修订列表，含字数变化 |
| `/v1/revision/{revid}` | 指定版本 + 正文 |
| `/v1/search/page`、`/v1/search/title` | 搜索 |

不可用（404 `rest-no-match`）：`/summary`、`/links`、`/property/*`。

## 查什么用什么

| 问题 | 命令 | 请求数 |
| --- | --- | --- |
| 这个条目准确叫什么 | `wiki_cli.py title 红石` | 1 |
| X 是什么 | `wiki_cli.py related 时运` | 1 |
| X 的完整数据（含表格） | `wiki_cli.py text 钻石` | 1–3 |
| X 怎么合成 | `wiki_cli.py recipe "Diamond Pickaxe"` | 1 |
| 某表格的数据 | `wiki_cli.py table 附魔 --index 0` | 1 |
| 某章节正文 | `wiki_cli.py section 钻石 2` | 1 |
| 物品图标 | `wiki_cli.py images 钻石` | 1–2 |

一般「X 是什么」1 次请求，「X 怎么合成」1–2 次。

## 关键坑

### 1. `prop=extracts` 会丢表格，导致大量空章节

`extracts` 是 TextExtracts 扩展，设计目标是**摘要**：只保留纯文本段落，
凡是渲染成 HTML 结构的都丢弃——表格、合成网格、信息框、模板生成的历史表。

实测「钻石」页：

| 方式 | 字符数 | 章节数 | 空章节 |
| --- | --- | --- | --- |
| `prop=extracts&explaintext` | 1,014 | 28 | **20** |
| `parse&prop=text` + 清洗 | 14,187 | 28 | **4** |

差的 20 个章节是：合成、烧炼、交易、成就、进度、历史、数据值、物品默认组件
——**全是实际数据**。

**结论**：要完整正文必须用 `action=parse&prop=text`。`extracts` 只用于首段摘要。

### 2. 查询与 parse 都要带 `redirects=1`

`红石` 重定向到 `红石粉`。不带 `redirects=1` 时 `parse&section=3` 会报
`nosuchsection`——因为章节号是按重定向页算的。

### 3. `extracts` 的 exlimit 很苛刻

- 带 `exintro=1`：最多 20 页
- 不带 `exintro`（整篇正文）：**一次只能 1 页**，多页会
  `"exlimit" was too large ... lowered to 1`，其余页返回空字符串
- 要批量拿多页正文 → 用 `prop=revisions&rvprop=content&rvslots=main`

### 4. 中文变体要显式指定

默认（不转换）可能简繁混杂。加 `variant=zh-cn` 或 `zh-tw` 得到统一输出。
实测 `variant=zh-tw` 会把「钻石/矿石/储物箱」正确转成「鑽石/礦/儲物箱」。

### 5. UA 必须非空

空 `User-Agent` → **403**。本项目统一用
`FakePlayer-wiki-tool/1.0 (Minecraft Bedrock addon project; read-only queries)`。

### 6. API 响应不走 CDN 缓存

`cf-cache-status: BYPASS`，每次都是 0.7–2.6 s 真实后端耗时。
实测 20 次连发未触发限流，但仍应 ≤1 req/s。

### 7. `robots.txt` 禁止爬 `api.php`

`robots.txt` 里有 `Disallow: /*api.php`、`/*rest.php/`、`?action=`。
那是给搜索引擎爬虫的；**程序化只读调用是 MediaWiki 的正常用法**。
但批量编辑需申请机器人权限（见 `Minecraft Wiki:机器人`）。

### 8. 表格里有五类"假数据"

页面 HTML 混着不是数据表的东西，`tools/wiki/markup.py` 已处理：

| 类型 | 识别 | 处理 |
| --- | --- | --- |
| 导航框 | `<table class="...navbox...">` | 跳过（`--all` 可显示） |
| 纯布局表 | 无 `<th>` 且只有 1 行 | 跳过 |
| 嵌套表格 | `<table>` 套 `<table>` | 只取顶层 |

### 9. 合成表不是表格，是图形

合成表是 `<span class="mcui">` 嵌套结构，直接提文本只能得到 `[[|]][[|]]`。
`markup.scan_mcui()` 渲染成：

```
钻石|钻石|钻石 / 钻石|钻石|钻石 / 钻石|钻石|钻石 => 钻石块
```

`|` 分隔同一行格子，`/` 分隔行，`·` 表示空格。

### 10. `<sup>` 不能整类删除

分数用 `<sup>1</sup>&#8260;<sub>7</sub>` 表示，版本标签是
`<sup class="tag nowrap">[仅基岩版]</sup>`。整类删除 `<sup>` 会同时丢掉
分数分子和版本标记。

只删脚注角标 `<sup class="reference">`，其余只去标签、保留内容。

### 11. 嵌套表格不能用非贪婪正则切分

`<table.*?</table>` 会在**内层** `</table>` 处提前结束，把外层表格截断成半个。
「钻石」页的「物品默认组件」章节就是表格套表格，正则版本只解析出内层小表，
丢掉了整个 NBT 组件树。

按标签配对计数找顶层表格（`fulltext._top_level_tables()`）。

### 12. Markdown 表格单元格里的换行要转 `<br>`

NBT / 数据组件树靠换行表达层级。直接塞进 `| ... |` 会撑破表格。
转成 `<br>` 既保持可读又不断表格结构。

### 13. 单元格有三处文本污染

| 污染 | 例子 | 处理 |
| --- | --- | --- |
| 悬浮提示 | `title="钻石斧&//&7在主手时：…"` | 按 `&/` 切断 |
| 颜色码 | `&e` `&7` `&r` | 正则清除 |
| 精灵图重复 | `要塞 要塞 走廊` | 去重，但**只对 ≥2 字的词**，否则会误删 `+` |

`sprite-text` 里可能嵌 `<a>`，不能只抓 `<a title>`，要取整个 span 的内部文本。

### 14. 部分页面正文在懒加载子页面里

「合成」页的章节正文不在主页面：

```html
<div class="load-page" data-page="合成/工具配方">
  <div class="mw-heading"><h3>工具配方</h3></div>
  <div class="load-page-content noscript"></div>   <!-- 空壳 -->
</div>
```

`data-page` 在标题**之前**。`fulltext.py` 识别后递归抓取，「合成」页从 9.5K
变成 52K 字符，工具/武器/盔甲/酿造等配方全部补齐。

## 结构化数据：Bucket

`Bucket` 是 Weird Gloop 自研扩展，把模板里的数据落成可查询的表，
通过 `api.php?action=bucket&query=<Lua>` 查询。这是本站独有的，很值。

### 现有表

| 表名（Lua 用小写下划线） | 字段 |
| --- | --- |
| `crafting_recipe` | `ingredient[]` `output[]` `type` `json` |
| `droptable` | `item` `json`（含概率分子分母与条件） |
| `trade` | `given_item` `wanted_item[]` `profession` |
| `infobox_version` | `edition` `version` `parent` |
| `music_table` | `edition` `music` `location` `mode` `probability` |
| `spritefile` | `name` `id` `file` `deprecated` |
| `listed_tags` | `type` `id` |
| `news` | `date`（unix）`featured` `json` |

另有 8 张编辑维护用表（`memorandum`、`feedback` 等），与游戏数据无关。

### 语法限制（实测）

```lua
bucket('crafting_recipe')
  .select('ingredient','output','type')
  .where('output','Diamond Pickaxe')
  .limit(3)
  .run()
```

- `where` 的值是**英文名**（底层存英文本地化键），`page_name` 才是中文
- 不支持 `select('*')` → 报「字段名称无效」
- 不支持 `.order()` → 报 Lua 错误，排序在前端做
- `page_name` 是内置列，可 select 可 where

### `droptable` 的覆盖范围有限

实测只收录 **66 个实体、92 种物品**，全是**生物掉落**。

**不含方块掉落与箱子战利品**。钻石、煤炭这类矿物查不到，
要读对应页面的战利品表（`table`/`text` 命令）。

## 图片

直链无需登录、无防盗链，直接 GET 就是原图。

实测「钻石」页 499 张图：488 PNG + 11 SVG，总 397 KB，
尺寸分布 16×16 ×293、32×32 ×188，最大 330×577。

物品图标就是 16×16 / 32×32 精灵图，**体积极小**，可直接给多模态模型看。

## 工具结构

```
tools/wiki/
├── __init__.py
├── client.py      HTTP 层：站点常量、UA、call/fetch/rest
├── markup.py      HTML → 文本 / 表格 / 合成网格
├── query.py       搜索、摘要、章节、表格、图片、Bucket
└── fulltext.py    完整正文提取（处理懒加载子页面）
tools/wiki_cli.py  命令行入口
```

只依赖标准库，不需要 pip 安装。`package.json` 里 `pnpm run wiki` 是快捷入口。

## 截断与续读

长页面用 `--max-chars` 截断时，**全文会落盘缓存**，截断提示给出缓存路径和续读行号。
模型据此可自己读缓存，不必重新联网。

### 缓存位置

`docs/research/mcwiki/<标题>.md`，已加入 `.gitignore`——可重新生成的缓存产物，
与 `docs/llms*.txt` 同类，不进版本库。

### 提示形态

```text
**已截断**：本次只输出前 3000 字符（正文 86/334 行），全文 16441 字符。

全文已缓存到 `docs/research/mcwiki/钻石.md`（共 335 行，第 1 行是元信息）。

继续读剩余内容，任选其一：
- 读缓存文件第 88 行起：`sed -n '88,$p' docs/research/mcwiki/钻石.md`
- 用本工具续读：`python3 tools/wiki_cli.py cache show 钻石 --from-line 88`
- 只取某章节：`python3 tools/wiki_cli.py text 钻石 --section <章节名>`
```

### 行号口径

缓存文件第 1 行是元信息（`<!-- wiki-cache: title:…,lines:… -->`），正文从第 2 行起。

**对外报告的行号一律是缓存文件的实际行号**，所以：

- `sed -n 'N,$p'` 直接可用
- `cache show --from-line N` 也接受同一口径，内部自动减掉元信息行

实测验证：截断停在第 86 行的表头分隔线，第 88 行正好是缺失的数据行，无缝衔接。

### 缓存管理

```bash
python3 tools/wiki_cli.py cache list                      # 列出所有缓存
python3 tools/wiki_cli.py cache show 钻石 --from-line 88  # 从第 88 行续读
python3 tools/wiki_cli.py cache show 钻石 --lines 50      # 只读 50 行
python3 tools/wiki_cli.py cache clear                     # 清空
```

只有**发生截断**时才写缓存。不截断的查询不落盘。

## 示例输出

`tools/wiki/samples/` 有 18 份实测输出，覆盖游戏机制、物品、方块、实体、配方、
历史、搜索、图片、跨语言。改动 `tools/wiki/` 后可用它做回归对照。

见 [../tools/wiki/samples/README.md](../tools/wiki/samples/README.md)。

## 复现

```bash
cd FakePlayer

# 站点信息
pnpm run wiki -- info

# 查物品
python3 tools/wiki_cli.py related 时运
python3 tools/wiki_cli.py text 钻石 --max-chars 8000

# 查配方（英文名）
python3 tools/wiki_cli.py recipe "Diamond Pickaxe"

# 查表格
python3 tools/wiki_cli.py tables 附魔
python3 tools/wiki_cli.py table 附魔 --index 0 --max-rows 10
```

## 与其他语种的关系

同一套 API，换域名即可：

| 站点 | api.php |
| --- | --- |
| 中文 | `https://zh.minecraft.wiki/api.php` |
| 英文 | `https://minecraft.wiki/api.php` |
| 德/法/西/葡/俄/日/韩 | `https://{lang}.minecraft.wiki/api.php` |
| 元维基（扩展文档） | `https://meta.weirdgloop.org/api.php` |

跨语言对照：`wiki_cli.py en 钻石` → `Diamond`。

## 引用来源

- 站点本体：`https://zh.minecraft.wiki`
- API 入口：`https://zh.minecraft.wiki/api.php?action=help&modules=main`
- 许可：`https://zh.minecraft.wiki/w/Minecraft_Wiki:著作权`
- AI 方针：`https://zh.minecraft.wiki/w/Minecraft_Wiki:生成式AI使用方针`
- Bucket 文档：`https://meta.weirdgloop.org/w/Extension:Bucket/Api`
