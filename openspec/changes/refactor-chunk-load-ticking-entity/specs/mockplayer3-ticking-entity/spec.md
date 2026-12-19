# mockplayer3-ticking-entity Specification

## Purpose

定义 ticking 的**存在性与归属**：它何时必须存在、何时必须不存在、属于谁、一个假人最多几只，以及一个假人状态对应什么 ticking 状态（唯一真值表）。还定义它在世界关闭与加载时的去留、孤儿判定、未加载区块中的生成限制与生命周期动作的原子性。

本能力**不**描述这只实体怎么表现（合体/解体/传送/背包/交互）——那些由 `mockplayer3-ticking-body` 定义；也**不**描述档位如何叠加——那些由 `mockplayer3-chunk-loading` 定义。

## ADDED Requirements

### Requirement: ticking 只能存在于假人在线期间

ticking MUST 只为**在线**的假人存在。假人离线、销毁或世界关闭后，其 ticking MUST 被移除，MUST NOT 残留在世界中继续加载区块。

生成顺序 MUST 是「先有假人在线，再有 ticking」，MUST NOT 反过来。系统 MUST NOT 为一条离线记录预先创建 ticking。

**「在线」按记录的在线标记判定，不按存活判定**：假人死亡后、待重生期间仍属在线，其 ticking MUST NOT 因此被移除——这正是 `mockplayer3-ticking-body` 的「死亡留在死亡点」成立的前提。

**完整的状态映射见「假人状态到 ticking 状态的映射唯一」**，那张表是本能力的唯一真值表，本条只约束「离线/销毁/关闭不允许有 ticking」。

#### Scenario: 上线后才生成

- **WHEN** 一个档位需要 ticking 的假人上线成功
- **THEN** 系统为其生成一只 ticking，MUST NOT 在假人上线之前生成

#### Scenario: 离线假人没有 ticking

- **WHEN** 一个档位需要 ticking 的假人处于离线状态
- **THEN** 世界中 MUST NOT 存在属于它的 ticking

#### Scenario: 下线即移除

- **WHEN** 一个持有 ticking 的假人下线
- **THEN** 其 ticking MUST 被移除，该位置 MUST NOT 继续因它而加载

#### Scenario: 销毁即移除

- **WHEN** 一个持有 ticking 的假人被销毁（删除身份）
- **THEN** 其 ticking MUST 被移除，MUST NOT 留下无主实体

#### Scenario: 创建即生成

- **WHEN** 一个档位需要 ticking 的假人被创建并成功落地
- **THEN** 系统 MUST 为其生成 ticking 并合体，MUST NOT 等到下一次心跳

#### Scenario: 外部删除转离线即移除

- **WHEN** 假人实体被外部原因删除，系统据此把它转为离线
- **THEN** 其 ticking MUST 被移除——离线状态不允许存在 ticking

#### Scenario: 自动重生关闭死亡转离线即移除

- **WHEN** 假人死亡且自动重生关闭，系统把它转为离线
- **THEN** 其 ticking MUST 被移除

### Requirement: 假人状态到 ticking 状态的映射唯一

每一个假人状态 MUST 有**唯一确定**的 ticking 状态，不得存在两种解释。这张映射是本能力唯一的真值表，其他要求 MUST NOT 与它冲突：

| 假人状态 | 档位要 ticking | ticking 应存在 | 合体 | 位置 |
| --- | --- | --- | --- | --- |
| 离线 | 任意 | 否 | — | — |
| 在线存活 | 是 | 是 | 是 | 假人身上（座位） |
| 在线存活 | 否 | 否 | — | — |
| 在线待重生 | 是 | 是 | **否** | 死亡点 |
| 在线待重生 | 否 | 否 | — | — |
| 在线实体缺失 | 是 | 是（若可生成） | 是（一旦实体回来） | 假人位置 |
| 任意状态 + 传送窗口 | 是 | 是 | **否** | 传送前后的位置 |

**「在线实体缺失」不是终态**：它要么被归因后重建（实体回来），要么被判为外部删除转离线（ticking 随之移除）。因此该状态下的 ticking MUST 保留——按记录在线标记，它属于「在线假人」。

#### Scenario: 每个状态都有确定答案

- **WHEN** 查询一个处于任意状态的假人应当有几个 ticking、是否合体
- **THEN** 答案 MUST 能由上表唯一确定，MUST NOT 依赖额外上下文

#### Scenario: 映射只有一个判定来源

- **WHEN** 心跳对账、生命周期出口与传送封装需要判定 ticking 应否存在或合体
- **THEN** 三者 MUST 取自同一个判定来源，MUST NOT 各自实现一套判断

#### Scenario: 实体缺失期间保留 ticking

- **WHEN** 一个假人处于在线实体缺失状态且档位需要 ticking
- **THEN** 其 ticking MUST 被保留，MUST NOT 因主人实体暂时查不到而被判为孤儿

#### Scenario: 实体回来后重新合体

- **WHEN** 一个在线实体缺失的假人实体被重建
- **THEN** 其 ticking MUST 与新实体重新合体

### Requirement: 生命周期操作必须原子完成

每个生命周期动作对 ticking 的处理 MUST 与它对该假人实体的处理**在同一次处理内完成**，MUST NOT 把「移除 ticking」或「生成 ticking」留给下一次心跳。

理由是两者分处不同处理会产生可观测的不一致窗口：下线时先删假人、后删 ticking，中间那一刻 ticking 仍在加载一片没有主人的区块；创建时先落地假人、等心跳再生成 ticking，中间那一刻档位说 `ticking-4` 而实际只有弱加载。

「同一次处理内」对同步动作意味着同一函数调用内完成；对经队列异步执行的动作用同一个队列任务内完成。

#### Scenario: 下线与移除 ticking 同时完成

- **WHEN** 一个持有 ticking 的假人下线
- **THEN** 移除假人与移除 ticking MUST 在同一个处理内完成，MUST NOT 分处两次心跳之间

#### Scenario: 创建与生成 ticking 同时完成

- **WHEN** 一个档位需要 ticking 的假人创建成功
- **THEN** 生成 ticking MUST 在创建处理内发起，MUST NOT 留给下一次心跳

#### Scenario: 动作失败时两者一致

- **WHEN** 某个生命周期动作对假人实体的操作失败
- **THEN** 对 ticking 的处理 MUST 与该失败结果一致，MUST NOT 出现「假人没下线但 ticking 被删」这类错配

### Requirement: ticking 与假人一对一

每只 ticking MUST 恰好属于一个假人，每个在线假人 MUST 至多拥有一只 ticking。

ticking MUST 在自身携带可读出的主人身份，使「这只 ticking 属于谁」能从实体本身判定，MUST NOT 只能靠内存映射回答——重启后内存映射必然为空。

主人身份 MUST 与它的加载半径一起可从实体本身读出：脚本没有任何接口能读回 ticking 的加载半径，因此半径 MUST 随主人身份一并编码在实体上，使「这只 ticking 是不是该假人当前档位要求的半径」可被判定。

#### Scenario: 主人身份可从实体读出

- **WHEN** 检查任意一只 ticking 的实体
- **THEN** MUST 能从它读出所属假人的逻辑身份

#### Scenario: 半径可从实体读出

- **WHEN** 检查任意一只 ticking 的实体
- **THEN** MUST 能从它读出它的加载半径，且该读数与生成时指定的半径一致

#### Scenario: 不同假人的 ticking 互不混淆

- **WHEN** 两个假人同时在线且档位都需要 ticking
- **THEN** 两只 ticking 各自携带自己的主人身份，MUST NOT 出现归属错配

#### Scenario: 不存在无主 ticking

- **WHEN** 世界中存在一只 ticking 而它携带的主人身份不对应任何在线假人
- **THEN** 该 ticking MUST 被判定为孤儿并按清理要求移除

### Requirement: 心跳修复缺失、多余、半径不符与未合体

系统 MUST 在每个心跳周期对在线假人做一次 ticking 对账：

- 档位需要 ticking 但**没有**属于自己的 ticking 时，MUST 分配一只；
- 发现**多于一只**属于自己的 ticking 时，MUST 最多保留一只并移除其余；
- 发现唯一那只 ticking 的半径与档位要求的半径**不一致**时，MUST 移除它并按正确半径重建；
- 发现半径一致、假人**在线存活且不在传送窗口**、而其 ticking **未合体**时，MUST 重新合体，MUST NOT 重建实体。

**死亡状态不在补合体的范围内**：待重生的假人其 ticking MUST 保持解体（停在死亡点），心跳 MUST NOT 把它合到尸体上。

对账 MUST 以实际观测到的实体为准，MUST NOT 只信任内存记录。半径一致性 MUST 从实体自身可读的信息判定，MUST NOT 依赖内存映射。

#### Scenario: 接触传送门仍要补建

- **WHEN** 某假人的碰撞箱正与传送门方块相交，且其 ticking 缺失
- **THEN** 心跳 MUST 补建 ticking，只是 MUST NOT 合体
- **AND** MUST NOT 整轮跳过：假人卡在无效门里时，跳过会让它永远没有 ticking 且无报错
- **AND** 传送窗口内仍 MUST 整只跳过（那是系统三步传送正在操作座位）

#### Scenario: 缺失时补建

- **WHEN** 心跳发现一个档位需要 ticking 的在线假人没有任何属于自己的 ticking
- **THEN** 系统 MUST 为它生成一只 ticking

#### Scenario: 传送窗口内心跳不生成

- **WHEN** 某假人处于传送窗口内，且其 ticking 已被解体或移除
- **THEN** 心跳 MUST NOT 为它生成 ticking，MUST NOT 合体，直到窗口关闭
- **AND** 只约束「不补合体」是不够的：生成分支照旧执行会重建 ticking 并重新占座，使等待座位清空的传送永远无法完成

#### Scenario: 接触传送门期间心跳不介入

- **WHEN** 某假人的碰撞箱与传送门方块相交，且其 ticking 已被解体
- **THEN** 心跳 MUST NOT 重新合体，MUST NOT 因「未合体」而判定为需要修复
- **AND** 这条与「传送窗口内整只跳过」同源：若心跳把 ticking 合回去，假人会被传送门永久拒绝，形成反复解体的循环

#### Scenario: 多余时收敛

- **WHEN** 心跳发现一个假人有两只以上属于自己的 ticking
- **THEN** 系统 MUST 只保留一只，其余 MUST 被移除

#### Scenario: 收敛后仍有主

- **WHEN** 多余 ticking 被移除
- **THEN** 保留下来的那一只 MUST 仍携带正确的假人身份，且 MUST NOT 出现该假人失去全部 ticking 的中间结果

#### Scenario: 档位不需要时不保留

- **WHEN** 一个假人的档位不需要 ticking（例如 `none`、`weak`、`inherit57`）
- **THEN** 心跳 MUST NOT 为它分配 ticking，且其名下若存在 ticking MUST 被移除

#### Scenario: 半径不一致时重建

- **WHEN** 心跳发现一个 `ticking-5` 假人名下的 ticking 是按半径 3 生成的
- **THEN** 系统 MUST 移除它并按半径 5 重新生成一只，MUST NOT 保留半径不符的那只

#### Scenario: 半径一致时不重建

- **WHEN** 心跳发现唯一那只 ticking 的半径与档位一致
- **THEN** 系统 MUST NOT 重建它，MUST NOT 打断它与假人的合体状态

#### Scenario: 对账是幂等的

- **WHEN** 连续两轮心跳之间假人状态与档位都没有变化
- **THEN** 第二轮 MUST NOT 产生任何实体变更（不生成、不移除、不重建、不重复合体）

#### Scenario: 合体丢失时只重新合体

- **WHEN** 心跳发现一个在线存活、不在传送窗口内的假人其 ticking 半径正确但未处于合体状态
- **THEN** 系统 MUST 重新执行合体，MUST NOT 移除或重建该实体

#### Scenario: 传送窗口内不抢着合体

- **WHEN** 假人正处于传送窗口（已解体、尚未完成传送）
- **THEN** 心跳 MUST NOT 在该窗口内重新合体，MUST 等传送完成后由传送路径合体

### Requirement: 半径在生成时确定，变更半径即重建实体

ticking 的加载半径 MUST 只在其生成时确定，MUST NOT 在存活期间被改变。档位所要求的半径发生变化时，系统 MUST 移除旧 ticking 并生成一只新半径的 ticking，MUST NOT 尝试在原实体上修改半径。

理由是脚本无法确认「原地改半径」是否真的生效：引擎不提供任何读取 ticking 加载半径的接口，实体组件也没有运行期写入口。一个改了却无法验证的路径会把「档位说 5、实际按 3 加载」变成静默错误，而重建的结果是可观测的。

**重建判据是半径是否变化，不是档位字符串是否变化**：半径相同时已存在的 ticking MUST 被原样保留。重建有可见代价（打断合体、该位置出现加载空窗、可能因区块状态失败），半径没变时重建不带来任何收益。

半径变化 MUST 被视为层的替换（移除旧层 + 建立新层），MUST NOT 被视为同一层的参数调整，因此与 `weak` 到 `ticking-5` 走同一条判定路径。

#### Scenario: 同半径档位切换不重建

- **WHEN** 一个 `ticking-3` 假人的档位被再次提交为 `ticking-3`
- **THEN** 已存在的 ticking MUST 被保留，MUST NOT 被移除或重建

#### Scenario: 重建判据是半径而非档位字符串

- **WHEN** 系统判定一次档位变化是否需要重建 ticking
- **THEN** 判据 MUST 是「新档位要求的半径」与「现有 ticking 的半径」是否相同，MUST NOT 只比档位字符串

#### Scenario: 换半径即换实体

- **WHEN** 玩家把一个 `ticking-3` 假人的档位改为 `ticking-5`
- **THEN** 系统 MUST 移除原 ticking 并生成一只半径 5 的 ticking，MUST NOT 在原实体上改半径

#### Scenario: 新实体接管加载

- **WHEN** 换半径的实体重建完成
- **THEN** 被加载的范围 MUST 按新半径生效，旧半径的范围 MUST NOT 继续被这只假人维持

#### Scenario: 重建后仍与假人合体

- **WHEN** 换半径重建发生在假人在线存活期间
- **THEN** 新 ticking MUST 与假人合体，MUST NOT 停留在未合体的独立状态

#### Scenario: 离开 ticking 档位即移除

- **WHEN** 玩家把一个 `ticking-4` 假人的档位改为任意非 ticking 档位（`none`、`weak`、`inherit57`）
- **THEN** 其 ticking MUST 被移除，MUST NOT 被保留到新档位下继续加载

#### Scenario: 非 ticking 档位之间切换不涉及 ticking

- **WHEN** 玩家把一个假人的档位从 `weak` 改为 `inherit57`
- **THEN** 系统 MUST NOT 生成、移除或重建任何 ticking

#### Scenario: 半径不因其他操作而改变

- **WHEN** 一个 ticking 因传送、死亡或重生被解体、传送、再合体
- **THEN** 它的半径 MUST 保持不变，MUST NOT 因此被重建

### Requirement: 未加载区块中不能生成 ticking

ticking MUST NOT 在未加载的区块中生成。当假人位于未加载区块时，系统 MUST 等到弱加载层使假人所在区块加载完成之后再生成 ticking，MUST NOT 在区块未加载时反复尝试。

生成失败 MUST NOT 使该假人被判定为异常状态，MUST NOT 使该假人被下线或销毁。

#### Scenario: 未加载区块不生成

- **WHEN** 一个档位需要 ticking 的假人位于未加载区块
- **THEN** 系统 MUST NOT 在该位置生成 ticking

#### Scenario: 区块加载后补建

- **WHEN** 该假人所在区块因弱加载层生效而完成加载
- **THEN** 系统 MUST 随后为它生成 ticking

#### Scenario: 生成失败不降级假人

- **WHEN** 一次 ticking 生成因区块未加载而失败
- **THEN** 该假人的状态、在线标记与档位 MUST 保持不变

### Requirement: 世界关闭移除、世界加载清理孤儿

世界关闭（含退出世界与脚本重载）时，系统 MUST 尝试移除全部 ticking，但 MUST 是尽力而为：引擎在关闭阶段禁止实体操作，失败 MUST NOT 阻断关闭流程、MUST NOT 被表述为「已清理」。清理责任 MUST 由下次世界加载的孤儿清理独立兜住。

世界加载后，系统 MUST 清理不属于任何在线假人的 ticking——包括上一会话未正常移除而残留的。

**「在线」MUST 按假人记录的在线标记判定，MUST NOT 按「主人实体此刻是否存在」判定**：假人实体的重建是排队异步的，ticking 因自带加载能力往往先进入世界，此时主人实体还不存在但本来就该存在。按实体存在判定会把这类 ticking 全误删，随后心跳再补建一遍，形成每次启动一轮无谓重建。

#### Scenario: 关闭即尝试移除

- **WHEN** 世界关闭
- **THEN** 系统 MUST 尝试移除全部 ticking

#### Scenario: 关闭阶段移除失败不阻断关闭

- **WHEN** 关闭阶段的 ticking 移除因引擎受限而抛错
- **THEN** 系统 MUST 捕获该错误并继续其余关闭动作，MUST NOT 让关闭流程中断

#### Scenario: 关闭清理不是唯一保障

- **WHEN** 关闭阶段未能移除某些 ticking
- **THEN** 这些 ticking MUST 在下次世界加载时由孤儿清理移除，MUST NOT 被长期保留

#### Scenario: 主人实体尚未重建不算孤儿

- **WHEN** 世界加载后一只 ticking 已进入世界，而其主人假人的记录标记为在线但实体尚未重建完成
- **THEN** 该 ticking MUST NOT 被清理

#### Scenario: 主人标记为离线即孤儿

- **WHEN** 世界加载后一只 ticking 的主人记录标记为离线
- **THEN** 该 ticking MUST 被清理，MUST NOT 等待主人可能的上线

#### Scenario: 判定不看实体存在性

- **WHEN** 系统判定某只 ticking 是否为孤儿
- **THEN** 判据 MUST 只取主人记录的在线标记，MUST NOT 取「主人实体是否存在」

### Requirement: 孤儿清理不得早于初始化完成

孤儿清理 MUST NOT 在管理器初始化完成之前执行。

**这是必须显式约束的时序，不是实现细节**：初始化会先从持久化读出记录、再修正在线标记，在这两步完成之前，注册表可能为空或不完整。此时若按「主人不在注册表里」判定，**全部 ticking 都会被误判为孤儿并删除**——一次世界加载就能清空所有 ticking。

因此：

- 初始化完成之前的 `entityLoad` 命中 MUST NOT 触发清理判定，MUST 被忽略或只记录；
- 初始化完成后的枚举清理 MUST 在**在线标记修正之后**执行，使判据读到的是本次会话的最终标记；
- 初始化完成后，`entityLoad` 命中才按孤儿规则判定。

#### Scenario: 初始化前的实体加载不触发清理

- **WHEN** 世界加载过程中一只 ticking 因区块加载而进入世界，而管理器尚未完成初始化
- **THEN** 系统 MUST NOT 在此时判定或清理它

#### Scenario: 初始化后的枚举清理

- **WHEN** 管理器初始化完成
- **THEN** 系统 MUST 执行一次枚举清理，判据取修正后的在线标记

#### Scenario: 初始化完成后的实体加载按规则判定

- **WHEN** 管理器已初始化完成，一只 ticking 因区块加载而进入世界
- **THEN** 系统 MUST 按孤儿规则判定它，主人离线则清理

#### Scenario: 重启后无残留

- **WHEN** 上次会话未正常关闭、ticking 残留到下一次世界加载
- **THEN** 世界加载后该残留 ticking MUST 被移除

#### Scenario: 孤儿在加载时被发现即清理

- **WHEN** 世界加载过程中一只 ticking 因所在区块加载而进入世界，而它没有对应的在线假人
- **THEN** 该 ticking MUST 被移除，MUST NOT 继续加载区块

#### Scenario: 不误删有主的 ticking

- **WHEN** 世界加载后某只 ticking 的主人正是一个在线假人
- **THEN** 该 ticking MUST NOT 被清理，且 MUST 与该假人合体

