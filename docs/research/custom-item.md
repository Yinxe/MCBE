# 自定义物品：JSON 定义、贴图、名称与配方

查证时间：2026-12-06。来源：`~/gitRepos/bedrock-samples`（官方样本与 JSON Schema）、
`~/gitRepos/bedrock-wiki`（`docs/items/`、`docs/loot/recipes.md`）、项目真机实测。

本文是 `add-fakeplayer-menu-item` 变更期间查证结果的汇总，目的是**下次做自定义物品时不用重查**。
项目的第一个自定义物品是「假人菜单」（`fp:fakeplayer_menu`），以下结论均以它落地验证。

**相关**：清单与本地化的通用规则见 [manifest-and-localization.md](./manifest-and-localization.md)。

---

## 1. 文件位置与 format_version

物品定义放行为包 `BP/items/<name>.json`，文件名不影响功能，建议与 id 同名。
`description` 与 `components` 均**必需**（可为空对象）。

来源：`metadata/json_schemas/server/item/1.26.30/ItemDocument.json` 的 `required`。

### format_version 不要照抄样例

`bedrock-samples` 与 wiki 教程现在都写 `1.26.60`，**高于本项目锚定的引擎版本**
（实测游戏 `1.26.52.3`）。照抄会**静默降级**——不报错，但新字段可能被忽略
（`docs/guide/format-version.md:35–39`）。

原版 1.21.x 物品实际使用的值：

| 物品 | format_version | 来源 |
| --- | --- | --- |
| `minecraft:bundle` | `1.21.80` | `behavior_pack/items/bundle.json:2` |
| `minecraft:wooden_spear` | `1.21.100` | `behavior_pack/items/wooden_spear.json:2` |

**本项目取 `1.21.100`**：覆盖 `icon` 字符串简写（1.20.40+）、`rarity`（1.21.30+）、
`menu_category` 命名空间 group（1.21.60+），且远低于引擎实际版本。

---

## 2. 最小可用物品定义

```json
{
  "format_version": "1.21.100",
  "minecraft:item": {
    "description": {
      "identifier": "fp:example_item",
      "menu_category": { "category": "items" }
    },
    "components": {
      "minecraft:icon": "book_enchanted",
      "minecraft:display_name": { "value": "item.fp:example_item" },
      "minecraft:rarity": "epic",
      "minecraft:max_stack_size": 1
    }
  }
}
```

### menu_category 放 description 里，不是组件

**`minecraft:creative_category` 已于 1.20.20 移除**（`docs/items/item-format-history.md:411`），
现行写法是 `description.menu_category`。

`category` 的合法枚举只有 5 个（`server/item/1.26.30/menu_category.json:6–26`）：

| 值 | 说明 |
| --- | --- |
| `construction` | 建筑 |
| `nature` | 自然 |
| `equipment` | 装备 |
| `items` | 物品（本项目用这个） |
| `none` | **默认值，不进创造栏** |

不写 `menu_category` 时默认 `none`——物品**不进创造栏**，但仍可用 `/give` 取得
（`docs/guide/custom-item.md:108`）。

`group` 字段可选，要求带命名空间、≤256 字符（正则 `^(?:.)+:(?:.)+$`）。

---

## 3. 贴图：直接引用原版键，不需要 item_texture.json

`minecraft:icon` 的值是 `RP/textures/item_texture.json` 的 `texture_data` **键**，
**原版键全局可用**（`docs/items/item-components.md:627`）。

官方教程有直接引用的先例：`docs/entities/npc-dialogue.md:301` 的自定义物品写
`"minecraft:icon": "ender_pearl"`，既不加 png 也不建 `item_texture.json`。

### 实测踩坑：物品标识符 ≠ 贴图键

附魔书的**物品标识符**是 `minecraft:enchanted_book`，但**贴图键**是 `book_enchanted`
（`resource_pack/textures/item_texture.json:76`）。写成前者会显示紫黑格。

```json
"minecraft:icon": "book_enchanted"
```

常用原版贴图键（`resource_pack/textures/item_texture.json`）：

| 想要的外观 | 键 |
| --- | --- |
| 普通书 | `book_normal` |
| **附魔书** | `book_enchanted` |
| 成书 | `book_written` |
| 书与笔 | `book_writable` |

### icon 的两种写法

1.20.60 起 `texture` 参数被删除、改为 `textures`（`docs/items/item-format-history.md:307–318`）；
1.20.40 起支持字符串简写（同文件 `:350–351`）。

```json
"minecraft:icon": "book_enchanted"
```

等价于：

```json
"minecraft:icon": { "textures": { "default": "book_enchanted" } }
```

**只定义一个贴图时用字符串简写。**

### PBR 副作用

`book_enchanted` 带 PBR 文件 `resource_pack/textures/items/book_enchanted.texture_set.json`
（`format_version: 1.21.30`，含 `metalness_emissive_roughness_subsurface`）。
复用它的物品会一并继承该 PBR 外观。

### 什么时候才需要自建 item_texture.json

只有需要**自己的短名**时才建（例如换贴图后想让短名带自己的命名空间）：

```json
{
  "resource_pack_name": "fp",
  "texture_name": "atlas.items",
  "texture_data": {
    "fp:example_item": { "textures": "textures/items/book_enchanted" }
  }
}
```

`texture_name` 必须是 `atlas.items`。跨包解析原版纹理路径**未验证**——首选仍是直接引用原版键。

---

## 4. 名称

### 默认键是 `item.<identifier>`

不写 `minecraft:display_name` 时，引擎用 `item.<identifier>` 作默认键
（`docs/items/item-components.md:260–266`）；有翻译则显示译文，无翻译则**原样显示键名**。

### 原版风格：显式写组件 + `.name` 后缀

原版 79 个物品文件里只有 14 个写了 `display_name`，且**全部**用 `.name` 后缀：

```json
"minecraft:display_name": { "value": "item.apple.name" }
```

本项目取 `.name` 后缀以与原版一致：

```json
"minecraft:display_name": { "value": "item.fp:fakeplayer_menu" }
```

对应 `RP/texts/zh_CN.lang`：

```lang
item.fp:fakeplayer_menu=假人菜单
```

**`languages.json` 必须列出语言**，否则翻译不生效（见 `manifest-and-localization.md`）。

### 语言文件不要写注释行

原版 `en_US.lang` **零注释行**，注释是否会破坏解析无保证。本项目也不写。

---

## 5. 名称颜色

| 方案 | 结论 |
| --- | --- |
| **`minecraft:rarity`** | **推荐**。需 1.21.30（`item-components.md:832–853`） |
| `minecraft:hover_text_color` | 可用，但**会覆盖 rarity**（同文件 `:835`），二者只取其一 |
| `.lang` 里写 `§6` | 语法上可用（原版 104 行含 §），但**1481 条 `item.*` 无一条使用**，物品名经翻译后是否仍解析 § **未证实** |

`rarity` 的四个值（`item-components.md:844–847`）：

| 值 | 名称颜色 |
| --- | --- |
| `common` | 白色 |
| `uncommon` | 黄色 |
| `rare` | 青色（aqua） |
| `epic` | **浅紫色** |

注意：物品被附魔后 `rarity` 会升级为 `rare`；若基础已是 `rare` 则升为 `epic`；`epic` 不再变化。

---

## 6. 堆叠与其它常用组件

`minecraft:max_stack_size`：schema 允许 1–64。

**不写该组件时实际堆叠 64**（推断依据：原版 `apple`、`trial_key`、`wind_charge` 都没写却堆 64，
需要 1/16 的才显式声明，如 `bundle.json:16`、`honey_bottle.json:9`）。文档无明文，属推断。

`minecraft:glint`：是否显示附魔光效，需 1.20.20+（`item-components.md:566–575`）。

```json
"minecraft:glint": true
```

---

## 7. 合成配方

配方放 `BP/recipes/`，可任意层级组织。

### identifier 在同一包内必须唯一

> There are no namespacing requirements for recipe identifiers except that no two full
> recipe identifiers in a single pack may match.

（`docs/loot/recipes.md:94–104`）——同一包内两条配方的 `description.identifier` **不能重复**。

**实测踩坑**：`add-fakeplayer-menu-item` 期间，探针包与正式包各有一条
「1 个 `minecraft:book` → 菜单物品」的配方，材料相同而产物不同，引擎报：

```
[Recipes][warning] Recipe "fp:probe_menu_item" has the same ingredients as
fp:fakeplayer_menu's recipe but outputs fp:probe_menu_item instead.
Adding duplicate crafting_table recipe.
```

**不是错误但会刷屏**。多包共存时，同类配方的材料要错开。

### tags 必填

> At least one tag must be provided.

（`docs/loot/recipes.md:112`）`crafting_table` 同时适用于工作台与玩家 2×2 合成格。

### format_version 取 `1.20.10`

配方 `format_version` 实际可任意甚至省略，但建议写真实版本（`docs/loot/recipes.md:76–90`）。
原版 1315 个配方用 `1.20.10`（`docs/guide/format-version.md:114–121`），本项目沿用。
**注意**原版也有 `1.26.50` 的（`black_wool_slab.json`），高于本项目引擎版本，别抄。

### shapeless（无序）示例

```json
{
  "format_version": "1.20.10",
  "minecraft:recipe_shapeless": {
    "description": { "identifier": "fp:fakeplayer_menu" },
    "tags": ["crafting_table"],
    "ingredients": [{ "item": "minecraft:book" }],
    "unlock": [{ "item": "minecraft:book" }],
    "result": { "item": "fp:fakeplayer_menu", "count": 1 }
  }
}
```

结构对照 `behavior_pack/recipes/book.json`（同为 `1.20.10`）。

### shaped（有序）示例

```json
{
  "format_version": "1.20.10",
  "minecraft:recipe_shaped": {
    "description": { "identifier": "fp:example_item" },
    "tags": ["crafting_table"],
    "pattern": [" B ", "BGB", " B "],
    "key": {
      "B": { "item": "minecraft:book" },
      "G": { "item": "minecraft:gold_ingot" }
    },
    "unlock": [{ "item": "minecraft:book" }],
    "result": { "item": "fp:example_item", "count": 1 }
  }
}
```

`pattern` 最多 3×3；短行会自动补空格。

### unlock 是「配方书解锁」的前提，不是「能合成」的前提

不写 `unlock` **不报错**，手摆材料**仍能合成**，只是配方书里不解锁
（`docs/loot/recipes.md:156–175`）。要求清单 `min_engine_version` ≥ 1.20.11
（本项目是 1.21.130，已满足）。

原版每个 crafting 配方都写 `unlock`，格式为对象数组；也允许单个 `{"context": "PlayerInWater"}`。

---

## 8. 命名空间

物品 identifier 只要求「含命名空间、非覆盖原版时不得用 `minecraft`」，
schema **无正则、无长度限制**（`server/item/1.26.30/description.json:6–10`）。

对比：方块才有 `^\S+$` 正则（`server/block/1.26.20/Description.json:6–8`）。

规范建议（`docs/meta/style-guide.md:22`、`docs/items/troubleshooting-items.md:32`）：

- 只用小写字母、数字、下划线
- 唯一特殊字符是冒号（命名空间与 id 的分隔符）
- 不以数字开头
- `minecraft` 保留给原版

本项目用 `fp` 命名空间。

---

## 9. 事件路线：怎么让物品「被使用时做事」

**这是最容易踩坑的一节。** 详见 `api-probe-results.md` 的 `itemuse` 组（IU1–IU3）。

### 结论速查

| 场景 | 事件 | 可取消 | 执行模式 |
| --- | --- | --- | --- |
| 空中右键 | `world.afterEvents.itemUse` | 否 | 延迟 + **读写**，可直接开表单 |
| 空中右键（前事件） | `world.beforeEvents.itemUse` | 是 | 立即 + 只读 |
| 对着方块右键 | `world.beforeEvents.playerInteractWithBlock` | 是 | 立即 + 只读 |

### 事件签名对照表

全部来自 `node_modules/@minecraft/server/index.d.ts`（与 tsc 校验同一份）。
**订阅前 MUST 逐个核对这些字段名**——写错不会报编译错（尤其用了 `any` 时），
运行时只是静默 return，整条路径失效。

| 类 | 行 | 字段 |
| --- | --- | --- |
| `ItemUseAfterEvent` | 14991 | `itemStack: ItemStack`（14998，非只读）、`readonly source: Player`（15004） |
| `ItemUseBeforeEvent` | 15038 | 继承上者，新增 `cancel: boolean`（15045） |
| `ItemStartUseAfterEvent` | 14709 | `itemStack`、`source`、`useDuration: number` |
| `ItemStopUseAfterEvent` | 14835 | `itemStack?`（切维度时可能 undefined）、`source`、`useDuration` |
| `ItemStartUseOnAfterEvent` | 14770 | `block`、`blockFace`、`itemStack?`、`source` |
| `ItemStopUseOnAfterEvent` | 14900 | `block`、`itemStack?`、`source` |
| `ItemUseOnEvent` | 15079 | `block`、`blockFace`、`faceLocation`、`itemStack`——**无对应世界事件** |
| `PlayerInteractWithBlockBeforeEvent` | 17348 | `block`、`blockFace`、**`cancel`**、`faceLocation`、`isFirstEvent`、`itemStack?`、`player` |
| `PlayerInteractWithBlockAfterEvent` | 17261 | `beforeItemStack?`、`block`、`blockFace`、`faceLocation`、`isFirstEvent`、`itemStack?`、`player` |
| `PlayerBreakBlockBeforeEvent` | 16691 | **`cancel`**、`itemStack?`、`player`（继承 `BlockEvent`） |

世界侧挂载点：

| 信号 | after 行 | before 行 |
| --- | --- | --- |
| `itemUse` | 21493 | 21815 |
| `playerInteractWithBlock` | 21597 | 21837 |
| `playerBreakBlock` | 21536 | 21823 |
| `itemCompleteUse` / `itemReleaseUse` / `itemStartUse` / `itemStartUseOn` / `itemStopUse` / `itemStopUseOn` | 21437 / 21446 / 21454 / 21466 / 21474 / 21484 | —（均无 before 版本） |

### 只读 vs 读写：决定要不要 `system.run`

`world.afterEvents` 的回调是**延迟派发 + 读写模式**，可以直接开表单；
`world.beforeEvents` 的回调是**立即派发 + 只读模式**，开界面必须 `system.run` 延后。

来源：`index.d.ts:20750`（after）与 `:20760`（before）。

### 实测（2026-12-06）

**IU1**：空中右键一个**没有任何 use 行为**的自定义物品，`before` 与 `after` 的 `itemUse`
**都派发且同刻**，`typeId` 带完整命名空间。→ 不需要给物品加 `use_modifiers` 或自定义组件。

**IU2**：对着方块右键**只派发 `playerInteractWithBlock`，不派发 `itemUse`**。
两条路径**互斥**，不存在「同一次点击触发两次」。

**IU3**：`itemUse` 的 `sourceType` 对模拟玩家与真人**都是** `minecraft:player`，
不能用它区分，必须走 `isSimulatedPlayer()`。

### 不存在的 `itemUseOn`

`@minecraft/server` 2.x **已移除** `itemUseOn` 世界事件。
`grep -c "itemUseOn" index.d.ts` 只命中 `ItemComponentUseOnEvent`（:13650）与
`ItemUseOnEvent` 数据类（:15079），**没有**任何世界事件信号。

历史证据：`metadata/script_modules/@minecraft/server-bindings_1.19.0.json:34556` 有该条目，
而 `2.0.0` 起（含本项目锚定的 `2.5.0`）已无。

### 不要用 `minecraft:food`

它会让物品被吃掉，违反「物品不消耗」。`minecraft:use_animation` 单独加**只影响动画**，
不产生「可被使用」语义。

### 备选路线：自定义物品组件

```js
system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
  itemComponentRegistry.registerCustomComponent("fp:menu_use", {
    onUse({ source }) { /* ... */ },
  });
});
```

物品 JSON 的 `components` 里写 `"fp:menu_use": {}`，要求物品 `format_version` ≥ 1.21.90。

**代价**：`/reload` 后注册新组件会抛 `ItemCustomComponentReloadNewComponentError`，
而 `startup` 在 `/reload` 后**不触发**（MN2）——注册时机很别扭。**本项目不走这条路。**

---

## 10. 落地清单

| 文件 | 内容 |
| --- | --- |
| `FakePlayerBP/items/<name>.json` | 物品定义 |
| `FakePlayerBP/recipes/<name>.json` | 合成配方（可选） |
| `FakePlayerRP/texts/zh_CN.lang` + `en_US.lang` | `item.<identifier>=名称` |
| `FakePlayerRP/textures/item_texture.json` | **仅当需要自建短名时**，否则不建 |

`manifest.json` 无需改动。构建与同步按整目录归档/复制，新增子目录自动纳入。

---

## 11. 仍需真机验证的项

以下**没有实测数据**，不要当成已验证结论引用：

- 物品名经 `.lang` 翻译后是否仍解析 `§` 颜色码（原版无先例）
- `minecraft:hover_text_color` 的合法值集合（schema 无 enum）
- 跨包 `item_texture.json` 引用原版纹理路径是否可行
- `max_stack_size` 不写时的默认值（现为推断）

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
