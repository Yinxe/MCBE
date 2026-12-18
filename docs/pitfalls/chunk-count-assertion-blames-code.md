# 用例判据用「扫出多少格」，被实体自身的加载残留判成失败

**症状**：真机用例断言「档位改为 `none` 后原位置加载格数归零」，5 条用例同时变红，报错全是同一个数字：

```
case=fakeplayer/chunk-load:transition-matrix   err=降档后应 8~50 格，实际 57 格
case=fakeplayer/chunk-load:inherit-to-none-unloads err=inherit57 → none 后加载应基本归零，实际 57 格（改前 57 格）
case=fakeplayer/chunk-load:release-park-then-clear err=释放后原位置应归零，实际 57 格（释放前 57 格）
case=fakeplayer/chunk-load:none-online-parks-and-clears err=none 档不应加载区块，实际 57 格
case=fakeplayer/chunk-load:park-at-origin      err=迁原点后原位置应归零，实际 57 格（基线 57）
```

**记录时间**：2026-12-08（`v0.8.25`，真机 `fp:test` 维度）。

**影响范围**：任何以 `isChunkLoaded` 扫描格数作为「加载资源是否释放」判据的真机用例。这批用例当时刚被改造为「在未加载虚空里测」，本以为排除了所有第三方加载来源，判据可以收紧到「恰好 0」。

## 误判过程

**第一轮**：以为是我的释放代码没生效。因为 5 条失败都在释放路径上，而 `none` 档扫出 57 格与 `inherit57` 档的读数完全相同——看起来像「继承层根本没被删」。

但同期通过用例里包含 `release-clears-anchor`（断言加载中心已清、日志无残留、manager 区已删）与 `switch-modes`（三档切换的读数增减）。**记账全对、格数不动**，这个组合排除了「释放代码没跑」。

**第二轮**：以为要查清那 57 格是谁撑的。查研究文档时发现一条本轮刚测出的结论已经回答了它，见真因。

## 真因

**清加载中心之后，那片加载由实体本身撑着，与档位无关。**

实测依据（`docs/research/simulated-player-chunk-loading.md` 的 `chunklife:clear-to-undefined`，2026-12-08 20:11，高空 `y=250`、创造+飞行）：

| 阶段 | 周围格数 | 假人所在区块 |
| --- | ---: | --- |
| 未设重生点（基线） | 0 | 不加载 |
| 设重生点到脚下（阳性对照） | **24** | 加载 |
| 直接 `setSpawnPoint(undefined)` | **24**（637 刻不变） | **加载** |
| 移除实体 | **0**（1 刻内） | — |

所以：

- `none` 档假人**还活着**时，周围本来就有一片加载，本模组控制不了
- 三个档位的格数都可能落在同一个数字上（本轮实测都是 57），**格数分不开档位**
- 「实体活着时格数归零」这条判据，引擎做不到

## 修复

判据从「扫出多少格」改为「本模组做了什么、留了什么」——只断言能被本模组兑现的事实：

| 用例 | 新判据 |
| --- | --- |
| `transition-matrix` | `none` 加载中心已清；`weak` 加载中心指向假人自身所在区块；`inherit57` 档位写回且辅助区已卸载 |
| `inherit-to-none-unloads` | 加载中心已清**或实体已移除**（后者是最彻底的释放），辅助区已删 |
| `release-park-then-clear` | 加载中心已清，本模组的 `fp_tc_` / `fp_tg_` 区全部删除 |
| `none-online-parks-and-clears` | 只查本模组会建的区，不查框架的 `fp:test_platform` / `fp:test_scene_*` |
| `park-at-origin` | 加载中心已清 |

`weak` 档的「生效」证据用**加载中心指向自身所在区块**（按区块坐标比对），因为 `setSpawnPoint` 只在指向自身区块时才产生加载（`chunkprobe:spawnpoint-other-chunk`：指向别处 560 刻仍全 0）。

改完后 `fakeplayer/chunk-load` 27/27、全量 `fakeplayer` 106/106 通过。

## 教训

**一、判据 MUST 落在「被测代码做了什么」，不能落在「引擎世界看起来怎样」。** 加载格数是引擎世界的综合结果，混着实体自身残留、框架常加载区、卸载延迟等多个来源。用它当判据，被测代码全对时也会红。

**二、改判据前先问「这个量有几个来源」。** 本轮把用例搬进虚空时，只排除了「场景平台常加载区」一个来源，漏掉了「实体自身撑着加载」这个更基本的来源。搬到干净场地不等于只有被测代码在写那个量。

**三、同名数字出现在多个档位上时，先怀疑判据而不是代码。** `none` 与 `inherit57` 都读到 57，本身就是「这个量分不开档位」的直接证据——它不该被用来区分档位。

**四、允许「或」的判据要写清两边各自为什么成立。** `inherit-to-none-unloads` 改成接受「加载中心已清」**或**「实体已移除」，是因为实体移除后加载中心随之消失，同样满足「不残留」。不写清就会在下次维护时被当成宽松兜底而收紧回去。

## 相关

- `docs/research/simulated-player-chunk-loading.md` 的 `chunklife:clear-to-undefined` 一节（真因的原始读数）
- `docs/pitfalls/guessed-range-fills-info-gap.md`（同类：判据用了猜来的量）
- `docs/pitfalls/probe-zero-load-three-traps.md`（同类：读数恒为某个值时的三种场地陷阱）
