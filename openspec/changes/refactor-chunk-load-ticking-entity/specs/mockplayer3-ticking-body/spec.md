# mockplayer3-ticking-body Specification

## Purpose

定义 ticking 这只伴生实体**自身**的行为：站肩合体的状态语义、解体与合体的时机、传送时必须先解体、死亡与重生的位置归属、背包与交互边界、以及它不参与常规实体交互、标签与假人体系互不误判。本能力只描述「这只实体怎么表现」，不描述「它何时该存在」——存在性与归属由 `mockplayer3-ticking-entity` 定义。

## ADDED Requirements

### Requirement: 站肩合体与解体

ticking 与假人之间存在「合体」（骑乘在假人身上、位置即假人位置）与「解体」（独立存在于世界中）两种状态。

「该不该有」与「该不该合体」由 `mockplayer3-ticking-entity` 的真值表决定，本条只定义这两种状态**怎么表现**，MUST NOT 在此重复一张状态表——两份表会漂移。

解体 MUST 只出现在该真值表标为「解体」的三种窗口内（传送、死亡、即将移除）。合体 MUST 由系统显式执行，MUST NOT 依赖 ticking 主动寻找主人；合体位置 MUST 由座位派生，MUST NOT 由脚本自行设置坐标。

合体 MUST 让 ticking 的实体家族落在假人座位的 `family_types` 白名单内，MUST NOT 靠覆盖原版玩家实体定义达成——那会牵连世界中所有玩家实体。

解体是**异步生效**的：调用返回后座位关系仍存在，引擎要若干刻才真正解除。传送 MUST 等到座位上没有任何乘客再执行。

#### Scenario: 合体后随假人移动

- **WHEN** 一只 ticking 与其主人合体，随后假人移动
- **THEN** ticking MUST 跟随到假人的新位置，MUST NOT 留在原地

#### Scenario: 位置由座位决定

- **WHEN** 检查一只已合体的 ticking 的位置
- **THEN** 它的位置 MUST 由假人身上的座位派生，MUST NOT 由脚本单独设置坐标

#### Scenario: 假人身上已有其他乘客

- **WHEN** 假人身上已经有一只原版鹦鹉之类的乘客
- **THEN** ticking MUST 仍能落座（落到可用的另一个座位），MUST NOT 因座位被占而无法合体

#### Scenario: 存活期间保持合体

- **WHEN** 一个假人在线存活、且不在任何传送窗口内
- **THEN** 其 ticking MUST 处于合体状态，MUST NOT 处于解体

#### Scenario: 死亡必须解体

- **WHEN** 一个持有 ticking 的假人死亡
- **THEN** 系统 MUST 解体其 ticking，MUST NOT 让它保持骑乘在一具尸体上

#### Scenario: 解体状态必属三种窗口之一

- **WHEN** 检查一只处于解体状态的 ticking
- **THEN** 它 MUST 正处在传送窗口、死亡窗口或即将被移除的状态之一；MUST NOT 存在第四种原因

#### Scenario: 解体本身不改变位置

- **WHEN** 系统对一只已合体的 ticking 执行解体
- **THEN** 它 MUST 停在假人当时的位置，MUST NOT 被移到别处
- **AND** 该位置 MUST 与它合体时所在位置一致

#### Scenario: 死亡窗口的两个出口

- **WHEN** 假人处于死亡窗口
- **THEN** 该窗口 MUST 以「重生归位并合体」或「转为离线并移除 ticking」之一结束
- **AND** 死亡窗口 MAY 持续较长时间（待重生期间），这 MUST NOT 被判定为「未合体异常」

#### Scenario: 传送窗口内不解体两次

- **WHEN** 系统为传送而解体一只 ticking，且假人尚未完成传送
- **THEN** 该 ticking MUST NOT 在假人完成传送之前被重新合体

#### Scenario: 传送完成即恢复合体

- **WHEN** 传送窗口的终止条件成立
- **THEN** 系统 MUST 在该轮处理内把 ticking 重新合体，MUST NOT 让它停在被解体的状态等待下一轮心跳

#### Scenario: 解体后必须等到座位真正清空

- **WHEN** 系统为跨维度传送而解体一只 ticking
- **THEN** 系统 MUST 轮询复查座位上的乘客数，仅在乘客数为 0 时执行传送；MUST NOT 以「解体调用未抛错」作为座位已空的判据
- **AND** 同帧传送 MUST NOT 被尝试——引擎会以 `needs to dismount passengers` 拒绝，且错误指向假人而非 ticking，难以归因

#### Scenario: 等待超时后合回而非停在解体

- **WHEN** 等待座位清空达到最后检查点仍未清空
- **THEN** 系统 MUST 把 ticking 重新合体并放弃本次传送，MUST NOT 让它停在解体状态

#### Scenario: 传送窗口内心跳不得介入

- **WHEN** 某假人处于传送窗口内
- **THEN** 心跳 MUST 完全跳过该假人的 ticking 对账（不生成、不收敛、不合体、不解体），MUST NOT 只把「不合体」作为唯一约束——那会放过生成分支，导致重建的 ticking 重新占座

#### Scenario: 合体意外丢失时自愈

- **WHEN** 心跳发现一个在线存活、不在传送窗口内的假人其 ticking 未处于合体状态
- **THEN** 系统 MUST 重新合体，MUST NOT 重建实体

### Requirement: 死亡只记录死亡点，ticking 随重生归位

本模组**没有可观测的死亡窗口**：自动重生开启时，重生 MUST 在 `entityDie` 回调内同步发起（既有约束 F-04），假人不经过持续若干刻的「待重生」状态；自动重生关闭时，假人 MUST 立即转为离线。

死亡时 MUST 把死亡位置写入 `deathPoint`（含维度），MUST NOT 改写 `position` 与 `respawnPoint`。

ticking MUST 在重生归位时被搬到重生落点并重新合体。本模组 MUST NOT 承诺「死亡点在其后持续加载」——那要求尸体状态持续数刻，与本模组的立即重生矛盾。

**判据 MUST 用可观测状态**（死亡点已记录、重生后落点与合体、离线后实体已移除），MUST NOT 用「死后 N 刻仍处于某状态」这类本模组不存在的中间态。

#### Scenario: 死亡记录死亡点

- **WHEN** 一个在线假人死亡
- **THEN** 记录的 `deathPoint` MUST 等于死亡位置（含维度）
- **AND** `position` 与 `respawnPoint` MUST NOT 因此被改写

#### Scenario: 自动重生开启：回到重生点并重新合体

- **WHEN** 自动重生开启的假人死亡
- **THEN** 它 MUST 在引擎死亡回调内被发起重生，落点取记录 `respawnPoint`
- **AND** 其 ticking MUST 被搬到重生落点并与假人重新合体

#### Scenario: 自动重生关闭：转离线并释放

- **WHEN** 自动重生关闭的假人死亡
- **THEN** 它 MUST 转为离线，其 ticking MUST 被移除、加载通道 MUST 被释放

#### Scenario: 死亡点与重生点同区块

- **WHEN** 重生落点与死亡点位于同一区块
- **THEN** ticking MUST 仍被重新合体，MUST NOT 因「位置没变」跳过合体

#### Scenario: 跨维度重生

- **WHEN** 重生落点与死亡点位于不同维度
- **THEN** ticking MUST 先解体、再被搬到新维度并重新合体

### Requirement: 传送必须经过解体与合体

合体状态下的 ticking MUST NOT 参与假人的传送：系统 MUST 先解体，再传送假人，再合体。

对**系统发起的传送**（创建校准、同步姿态、重生回家、传送到身边等），三步 MUST 由系统自动完成，MUST NOT 要求玩家手动操作。

对**非系统发起的传送**（假人自行走进原生传送门或折跃门），系统 MUST 在假人接触传送门方块时解体其 ticking，并在假人完成跨维度后把 ticking 单独传送到假人所在位置并重新合体。

**解体只在必要的时候发生**：传送的目标位置与 ticking 当前位置在同一区块内时，系统 MUST NOT 解体——合体状态下随假人一起移动即可。只有目标跨越区块（尤其是跨维度）时才需要三步。

传送窗口 MUST 在**同一次处理内**闭合（解体 → 传送 → 合体），MUST NOT 跨刻留下一个「已解体、等下次心跳再合体」的中间态。

#### Scenario: 系统传送自动三步

- **WHEN** 系统把一个持有 ticking 的假人传送到另一处（含跨维度）
- **THEN** 系统 MUST 依次解体、传送假人、合体，MUST NOT 在合体状态下执行传送

#### Scenario: 接触传送门即解体

- **WHEN** 假人的**碰撞箱**与任意传送门方块所占体积相交
- **THEN** 系统 MUST 解体其 ticking，使假人能够通过传送门
- **AND** 接触判定 MUST 基于实体的实际碰撞箱（`getAABB()` 的 `center` 与 `extent`），
  MUST NOT 用「脚部坐标 + 固定格子偏移」的网格近似——后者会把「站在门旁边」
  判成「站在门里」，也会漏掉身高方向上的实际相交

#### Scenario: 解体先于对账

- **WHEN** 心跳检测到某假人的碰撞箱与传送门方块所占体积相交
- **THEN** 系统 MUST 先解体其 ticking，再以「心跳不介入」状态跳过本轮对账
- **AND** MUST NOT 只跳过而不解体：合体状态不会被拆开，假人会被传送门永久拒绝
- **AND** 解体与「不介入」MUST 共用同一次接触判定结果，MUST NOT 各查一次——
  两次查询会落在不同刻，出现「解体的那轮没跳过、跳过的这轮没解体」

#### Scenario: 解体后停到门外安全点

- **WHEN** 假人的碰撞箱接触传送门，心跳已解体其 ticking
- **THEN** 系统 MUST 在**座位真正清空之后**，把 ticking 移到门外安全点：
  在与假人相同的 x/z 上垂直向上，取第一个「ticking 碰撞体积覆盖的方块全为空气」的落点
  （传送门方块不是空气，因此天然被跳过）
- **AND** 座位未清空前 MUST NOT 搬动 ticking——搬一只仍在骑乘关系的实体会被重新挂回座位
- **AND** 尝试 MUST 有界：解体后隔 2 刻再试，最多 4 次；仍找不到落点时 MUST 保持原地，
  MUST NOT 强行塞进实心或未加载位置
- **AND** 安全点 MUST 与假人同维度

#### Scenario: 接触传送门期间心跳整轮不介入

- **WHEN** 假人的碰撞箱持续接触传送门方块
- **THEN** 心跳 MUST 先解体其 ticking，再让本轮对账**整轮让路**（不生成、不收敛、不合体、不解体）
- **AND** MUST NOT 只把「不合体」作为约束而放行生成分支：参考原文即为
  「这两个状态下 MUST 完全不碰 ticking，把所有权交给传送流程」
  （`manager.js:2156`）；生成分支照旧执行会在等待座位解除的几帧里重建一只并骑上去，
  传送再次被拒

#### Scenario: 传送完成后 ticking 归位

- **WHEN** 假人经传送门抵达另一维度
- **THEN** 位置改变事件派发时 MUST 把 ticking 搬到假人所在维度与位置并重新合体
- **AND** 只有**维度变化**才需要搬 ticking；同维度跨区块移动 MUST NOT 搬——
  合体状态下 ticking 随座位自动跟随
- **AND** 搬运 MUST 读**实体的实际维度**，MUST NOT 读记录：事件是事后派发的，
  此时记录尚未写回，仍是旧维度

#### Scenario: 不同维度的两者不能合体

- **WHEN** ticking 与假人处于不同维度
- **THEN** 系统 MUST NOT 尝试合体——`addRider` 要求骑乘者与被骑乘者在同一维度
- **AND** 系统 MUST 先把 ticking 搬到假人所在维度再合体；直接合体会失败，
  且失败后 ticking 仍留在旧维度加载一片无主区块

#### Scenario: 同区块传送不解体

- **WHEN** 系统把一个持有 ticking 的假人传送到同一区块内的另一个坐标
- **THEN** 系统 MUST NOT 解体该 ticking，合体状态 MUST 保持不变

#### Scenario: 传送窗口不跨刻

- **WHEN** 系统发起一次跨区块传送
- **THEN** 解体、传送、合体三步 MUST 在同一次处理内完成，MUST NOT 留下等待下一次心跳的中间态

#### Scenario: 未接触传送门不解体

- **WHEN** 假人正常行走且未接触任何传送门方块
- **THEN** 系统 MUST NOT 解体其 ticking

### Requirement: 背包与交互边界

ticking MUST 拥有一个容器，且 MUST 允许玩家通过与它交互打开该容器。

容器 MUST NOT 持久化：ticking 被移除后其内容不保留，重建出的 ticking 容器为空。

容器内容 MUST NOT 以掉落物形式进入世界：ticking 死亡或移除时 MUST NOT 掉落任何物品。

ticking MUST NOT 能被玩家拾取（装进物品栏）、MUST NOT 拥有刷怪蛋、MUST NOT 通过漏斗被抽取。

**交互不得被本模组的假人交互入口误拦**：假人的实例菜单依赖 `playerInteractWithEntity` 的 before 事件按标签判定身份并 `cancel` 消费交互。ticking 的标签 MUST 与假人的身份标签体系可区分，使该入口对 ticking 的交互 MUST NOT 生效——否则玩家右键 ticking 会打开假人菜单而不是容器。

#### Scenario: 可打开容器

- **WHEN** 玩家与一只 ticking 交互
- **THEN** 其容器 MUST 可被打开，玩家可放入或取出物品

#### Scenario: 移除不掉落

- **WHEN** 一只装有物品的 ticking 被移除
- **THEN** MUST NOT 产生任何掉落物

#### Scenario: 死亡不掉落

- **WHEN** 一只装有物品的 ticking 死亡
- **THEN** MUST NOT 产生任何掉落物

#### Scenario: 重建后容器为空

- **WHEN** 一只 ticking 被移除后重新生成
- **THEN** 新 ticking 的容器 MUST 为空

#### Scenario: 不可拾取

- **WHEN** 玩家尝试把 ticking 装入物品栏
- **THEN** MUST NOT 存在任何可用途径完成该操作

#### Scenario: 容器操作失败不使 ticking 失效

- **WHEN** 脚本读写 ticking 的容器时因实体失效或维度不可用而抛错
- **THEN** 该错误 MUST NOT 导致 ticking 被移除、被重建或被判定为孤儿

### Requirement: 孤儿与多余 ticking 只有明确的两类维护通道

孤儿 ticking MUST 经两条通道清理：**启动对账的全量清扫**（初始化闸门之后）与 **`entityLoad` 的迟到发现**（实体进入世界那一刻）。心跳 MUST NOT 周期性轮询全量 ticking 判孤儿——在线管线中 ticking 可能先于 `declaredOnline` 落盘出现，按记录判会把刚生成的 ticking 当孤儿误删。

多余 ticking（同一主人多只）MUST 由对账收敛到一只：按「半径正确且已合体 > 半径正确 > 其余」打分保留，其余移除。

#### Scenario: 启动清扫

- **WHEN** 世界加载、初始化闸门放行
- **THEN** 全量 ticking 中主人离线或无主标签的 MUST 被移除并记日志

#### Scenario: 迟到孤儿由 entityLoad 发现

- **WHEN** 一只 ticking 在启动清扫之后才进入世界，且其主人记录已离线
- **THEN** `entityLoad` 钩子 MUST 在那一刻判定并移除它，MUST NOT 等下一次启动

#### Scenario: 心跳不轮询判孤儿

- **WHEN** 心跳运行
- **THEN** MUST NOT 对全量 ticking 做周期性孤儿扫描；心跳只做已在线假人的存在性/收敛/半径对账

#### Scenario: 多余 ticking 收敛

- **WHEN** 某主人名下同时存在多只 ticking
- **THEN** 对账 MUST 保留得分最高的一只并移除其余，MUST NOT 留两只

### Requirement: ticking 不参与常规实体交互

ticking MUST 免疫伤害、MUST NOT 被推动、MUST NOT 被击退、MUST NOT 因距离或时间自动消失、MUST NOT 成为生物 AI 的攻击或跟随目标。

理由：它是辅助加载的载体，任何一次意外死亡或被推动都会造成加载位置漂移，而玩家无从解释。

#### Scenario: 免疫伤害

- **WHEN** 玩家或其他实体攻击一只 ticking
- **THEN** 它 MUST NOT 受到伤害，MUST NOT 死亡

#### Scenario: 不被推动

- **WHEN** 活塞或实体接触一只 ticking
- **THEN** 它 MUST NOT 被推动或击退

#### Scenario: 不自动消失

- **WHEN** 附近长时间没有玩家
- **THEN** 该 ticking MUST NOT 自动消失

#### Scenario: 不作为 AI 目标

- **WHEN** 世界中存在敌对生物或会跟随的生物
- **THEN** 它们 MUST NOT 把 ticking 当作攻击或跟随目标

### Requirement: ticking 与假人的标签体系互不误判

ticking 的标签 MUST 与假人的身份标签体系可区分：假人的「按标签筛实体」查询 MUST NOT 命中 ticking，反之亦然。

这条是两条既有实现的硬前提：假人的多重实体收敛按身份标签筛候选，若 ticking 也带假人身份标签，它会被当作「多余的同名假人」删除；孤儿清理按主人标签筛 ticking，若假人也带该标签，假人会被当作孤儿。

#### Scenario: 假人查询不命中 ticking

- **WHEN** 系统按假人身份标签筛出某假人的实体
- **THEN** 结果中 MUST NOT 包含该假人的 ticking

#### Scenario: ticking 查询不命中假人

- **WHEN** 系统按 ticking 标记筛出全部 ticking
- **THEN** 结果中 MUST NOT 包含任何假人实体

#### Scenario: 收敛不误删 ticking

- **WHEN** 一个假人同时存在实体与其 ticking
- **THEN** 多重实体收敛 MUST NOT 把 ticking 计入「多余实体」
