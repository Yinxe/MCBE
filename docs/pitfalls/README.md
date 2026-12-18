# 踩坑记录

本目录存放**实际踩到过、花时间定位过**的问题：症状是什么、真因在哪、怎么修的、以后怎么避开。

与 [research/](../research/README.md) 的区别：

| 目录 | 回答什么 | 内容性质 |
| --- | --- | --- |
| `research/` | 「这个 API / 机制**是什么行为**」 | **事实**：实测结论、版本映射、清单格式。可被官方文档或探针输出印证 |
| `pitfalls/` | 「**我们踩过什么坑**、为什么会踩」 | **经验**：误判过程、错误修复、定位手法。无法从文档推导，只能靠经历积累 |

**为什么分开**：研究文档是「查得到的事实」，踩坑是「只有踩过才知道的事」。混在一起会让研究文档变成什么都往里塞的杂物间，也会让踩坑经验淹没在 API 说明里。

---

## 索引

| 文档 | 症状（找得到的关键词） |
| --- | --- |
| [fakeplayer-gesture-double-menu.md](./fakeplayer-gesture-double-menu.md) | 一次操作出两份菜单、关掉一个又冒出一个、`UserBusy`、表单重试、手持物品与实体交互 |
| [fakeplayer-auto-online-revives-manual-offline.md](./fakeplayer-auto-online-revives-manual-offline.md) | 手动下线后 reload/重启假人自己又上线、自动上线、待重建、心跳修复在线标记 |
| [probe-unormalized-origin.md](./probe-unormalized-origin.md) | 清理计数增加了但目标坐标没有木桶、clearedBlocks=1 与 isBarrel=false 同时出现、register 后方块写到别处、原点对齐 16、**清场扫不到残留**（扫描区域为空但 stats 报有内容、slotsUsed 每次运行都涨、lastRestore.orphans 很大） |
| [optional-chain-swallows-missing-argument.md](./optional-chain-swallows-missing-argument.md) | 物品取出后凭空消失、既不在背包也不在地上、`?.` 可选链、漏传参数、`addItem` 返回值被忽略、两条路径同时失效、no-op 函数 |
| [fire-and-forget-hides-failure.md](./fire-and-forget-hides-failure.md) | 改了错误处理老用例从绿变红、同步接口异步副作用、失败只 console.warn、记录与实际不一致、假通过、档位调整回滚 |
| [rm-rf-lost-uncommitted-sources.md](./rm-rf-lost-uncommitted-sources.md) | 批量重构后源文件被清空、git show HEAD 报 not in HEAD、rm -rf 删掉未跟踪文件、从混淆产物反解源码、备份了错误的状态 |
| [probe-group-missing-definegroup.md](./probe-group-missing-definegroup.md) | 新增探针组报 not-found、组名不在 boot ready 列表、文件与同步都正常、describe 了但组不存在、漏调 defineGroup |
| [probe-missing-describe-breaks-other-groups.md](./probe-missing-describe-breaks-other-groups.md) | 新增探针用例报 no-case、registered 数字正常、源码与产物都有该用例、reload 也没用、别的组连带失效、漏写 describe |
| [probe-zero-load-three-traps.md](./probe-zero-load-three-traps.md) | 探针测出加载恒为 0、anchorOnly=0、residual=0、假人不在测量点、setblock 静默失败、虚空维度坠落、继承 57 测不出来 |
| [probe-reading-exceeds-theoretical-max.md](./probe-reading-exceeds-theoretical-max.md) | 探针读数超出理论上限、45 格全烧、同组用例互相矛盾、facing 3 格与 offset 45 格、场地污染、残留熔炉 |
| [guessed-range-fills-info-gap.md](./guessed-range-fills-info-gap.md) | 整片 81 格全标成玩家色、图上满屏青色、看不出玩家在哪、用猜来的模拟距离、coversPlayer 复用错、宁可多标 |
| [self-referential-silence-heuristic.md](./self-referential-silence-heuristic.md) | 空反馈一律判成功、30 条错误命令误报 17 条、连续 N 条空反馈自证环境无提示、`everCaptured`、`isFeedbackSuppressed`、差集比对在重复文本下退化为空、5/5 逐轮变 4/5 再变 2/5 |
| [modular-counter-rollback-by-inverse.md](./modular-counter-rollback-by-inverse.md) | 用「新值减一」反推旧值、回滚把状态写坏、模运算回绕、代数/世代号/计数器、bumpGeneration、回滚后句柄莫名失效、测试永远测不到回绕分支 |
| [form-runtime-validation-only-on-device.md](./form-runtime-validation-only-on-device.md) | 预览能画但进游戏报错、Unhandled promise rejection、键名「0」不合法、第 1 项缺少 label、default 不在选项内、assertFields、assertDropdown、fields 传数组、RawMessage 标签 |
| [test-mimics-graceful-exit.md](./test-mimics-graceful-exit.md) | 单测全绿但真机 reload 后数据丢、模拟重载的测试先调了 flush、测试比真实路径多一步、固定时钟走不到刷写间隔、回退修复测试仍绿 |
| [orphan-judgment-uses-entity-existence.md](./orphan-judgment-uses-entity-existence.md) | 世界加载后伴生实体全部消失、心跳每轮都在补建、判孤儿用了「主人实体在不在」、初始化未完成就清理、一次加载清空全部 ticking |
| [chunk-count-assertion-blames-code.md](./chunk-count-assertion-blames-code.md) | 用例断言加载格数归零但读数不变、none 与 inherit57 读到同一个数字、清加载中心后仍加载、实体自身撑着残留、记账全对格数不动 |
| [assertion-assumes-bot-is-still.md](./assertion-assumes-bot-is-still.md) | 断言位置没变却派发了事件、基线 2 变 6、y 是小数且每次不同、最后一条事件属性不对、重生失败提示当前为在线存活、虚空维度下坠、创造模式 kill 不生效、**多条不相关报错同一个根因** |
| [api-method-argument-shape-guessed.md](./api-method-argument-shape-guessed.md) | 连续多轮报错各不相同、`逻辑身份格式非法：undefined`、`needs to dismount passengers`、方法名像但参数是 record 不是 id、改了三轮实现其实错在调用方 |
| [probe-reading-exceeds-theoretical-max.md](./probe-reading-exceeds-theoretical-max.md) | 探针读数超出理论上限、弱加载测出 45 格在烧、五个偏移返回逐字相同的格子、场地残留污染、完全不变不代表稳定 |

---

## 什么该写进来

**该写**：

- 一个 bug 定位了半小时以上，且**误判过方向**
- 修复后现象「变了但没消失」，说明层次找错了
- 静态检查与单元测试都通过、但真机不对的问题
- 「看起来是健壮性设计」实际制造了怪现象的地方

**不该写**：

- 一次就定位对的普通 bug（没有经验价值）
- API 行为本身（那是 research 的事）
- 未验证的猜测

## 写作模板

```markdown
# <坑的短名>

**症状**：用户/开发者看到什么现象。用他们会说的词，便于日后搜索。

**影响范围**：哪些操作会触发。

## 误判过程（如果有）

| 次数 | 假设 | 做法 | 结果 |
| --- | --- | --- | --- |
| 1 | ... | ... | 无效，因为... |

**为什么误判**：当时的思维盲区是什么。

## 真因

证据 + 链路。贴关键日志行。

## 修复

改了什么，为什么这样改而不是别的改法。

## 教训

可迁移的规则，不是「下次注意」这种空话。
```

**判断标准**：三个月后回来看，能否靠这篇文档在半小时内定位同类问题。不能就说明写得太笼统。

---

## 与技能文档的分工

| 位置 | 内容 |
| --- | --- |
| `docs/pitfalls/` | **具体某次**踩坑的完整过程与证据 |
| `.agents/skills/game-addon-dev-loop/` | 从多次踩坑**提炼出的通用规则**（如「重复界面先怀疑自己的重试」） |

踩坑文档是**案例**，技能文档是**规则**。一个坑只有提炼出可迁移的规则时，才值得写进技能；否则留在本目录作案例即可。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=dsh&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
