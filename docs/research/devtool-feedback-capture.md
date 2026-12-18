# devtool 命令反馈捕获

**查证时间**：2026-12-09（LeviLauncher 1.26.52.3，Android arm64，bedrock-devtool build `1206-145657` / `1209-182334`）

**用途**：回答「为什么命令反馈会丢」「怎么判断是环境问题还是缺陷」「修好之后指标是多少」。
实现侧的设计依据见 `openspec/changes/fix-devtool-feedback-capture/design.md`。

## 结论一：反馈丢失发生在捕获点，不是等待时间不够

`/command` 的反馈采集是「发包前记消息序号基线 → 轮询消息缓冲取第一条新增」。
旧版实测丢反馈，最先怀疑的是等待窗太短（单条 400ms / 批量 60ms）。**这个假设被数据否掉了**：

| 实验 | 命令 | 间隔 | 有反馈 | 丢失率 |
| --- | --- | ---: | ---: | ---: |
| A | 30 条互不相同的语法错误命令 | 1 秒 | 13/30 | 57% |
| B | 10 条互不相同的语法错误命令 | 3 秒 | 8/10 | 20% |
| C | 20 条 `say`（会产生反馈） | 1.5 秒 | 20/20 | 0% |

关键证据：**丢失的那 17 条文本在 `bedrock-devtool-messages.log` 里从未出现**。
该文件由 `recordGameMessage()` 落盘，是所有捕获的唯一汇聚点——说明两个 hook
（`handleTextDetour`、`addMessageDetour`）都没有把它交给汇聚点，不是「记了但没匹配上」，
也不是「晚到」。把等待窗从 60ms 调到 400ms 不会改变任何一条的结果。

**可迁移的判断方法**：怀疑「等得不够久」时，先看落盘日志里有没有这条文本。
有 → 是归属/匹配问题；没有 → 是捕获点没触达，调大超时无效。

## 结论二：空反馈被当成成功，是比丢反馈更严重的问题

旧 `looksLikeGameError()` 对空字符串返回 `false`（不是错误），于是
`ok = dispatched && !looksLikeGameError(feedback)` 把所有空反馈判成成功。
实验 A 里 30 条语法错误命令有 **17 条被报成 `ok: true`**，调用方完全无从察觉。

修复后引入三态判定（`FeedbackVerdict.h`）：

| 情况 | `dispatched` | `feedbackCaptured` | `verdict` | `ok` |
| --- | --- | --- | --- | --- |
| 抓到正常文本 | true | true | `success` | true |
| 抓到错误文本 | true | true | `failure` | false |
| 没抓到，环境会产生提示 | true | false | `unconfirmed` | **false** |
| 没抓到，环境整体无提示 | true | false | `success` | true |
| 包没发出去 | false | — | `failure` | false |

「环境整体无提示」的判据是**对照观测**，MUST 同时满足：本进程从未抓到过任何反馈，
且连续未捕获达到阈值（`silentFeedbackThreshold`，默认 3）。为什么必须加「从未抓到过」
这一条——一旦抓到过任意一条，就证明环境会产生提示，此后的空反馈只能是漏抓；
少了它，捕获链路整体失效时会把大量失败命令错报成成功，正是本次要修的问题。

## 结论三：`readRecentMessages()` 是可行的兜底路径

`CommandSender.cpp` 里早有 `readRecentMessages()`（按 `GuiData` 消息数组反向读，
单条 `0xD8`，字段 `+0x40` FullString 优先、`+0x8` Message 兜底），但**修复前零调用点**。

它比 hook 路径可靠的原因：GuiData 是游戏自己的聊天栏消息列表，只要消息显示出来就一定在里面，
与 hook 是否触达无关。代价是依赖版本相关偏移（游戏升级即失效），所以只作兜底、不作主路径。

**关键约束：必须在主线程调用。** `BridgeServer.h` 的线程模型规定服务线程绝不触碰游戏内部对象，
只读原子变量。直接解引用 GuiData 会与主线程的消息数组重排并发，`isMemoryReadable`
只挡得住段错误，挡不住 TOCTOU。实现上走「服务线程置请求 → 主线程 `pumpCommands` 处理 →
服务线程等结果（500ms 超时）」。

快照比对用**文本多重集**而不是长度差或下标：GuiData 数组会滚动淘汰，
「淘汰一条 + 新增一条」时长度不变，长度差会算出 0 条新增。

## 结论四：同一条消息会被捕获两次，且有两种解码形态

| 现象 | 实测数据 | 原因 |
| --- | --- | --- |
| 同文本成对入库 | 261 条里 10 对，间隔 4–8ms | `handleTextDetour` 与 `addMessageDetour` 都调 `recordGameMessage` |
| 前导空格不一致 | 261 条里 20 条带前导空格 | 两个 hook 走不同偏移解码，形态不同 |

去重放在 `recordGameMessage()`（唯一汇聚点）：只与**缓冲中最近一条**比较，
归一化后（去首尾空白，保留 `§` 颜色码）相等且时间差小于 `dedupeWindowMs`（默认 200ms）则丢弃。

为什么只比最近一条：重复捕获只成对出现在极短时间内，全缓冲查找会把「玩家连发两次相同命令」误合并。
为什么保留 `§` 颜色码：错误判定靠 `§c`，剥掉就判不出错了。

## 修复后的实测指标

环境：build `1209-182334`，`gamerule sendCommandFeedback true`。

| 项目 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 30 条错误命令（间隔 1 秒）捕获率 | 13/30 | **30/30** |
| 同上，被误报成功 | 17 条 | **0 条** |
| 20 条 `say`（间隔 1.5 秒） | 20/20 | **20/20**（无回归） |
| 5 条相同错误命令批量 | 2–3/5 | **5/5** |
| 10 条不同 `say` 批量串号 | 无 | 无 |
| 日志中成对重复条目 | 10 对 | **0 对** |
| `/health` 统计与执行条数一致 | — | 通过 |

`unconfirmed` 路径单独验证过：关闭 `sendCommandFeedback` 后，`time set day` 返回
`ok:false, verdict:unconfirmed`（不再误报成功）；恢复后自动回到 `success`。

## 环境陷阱：`sendCommandFeedback` 关闭时所有命令都无反馈

排查「反馈全是空」时先查这条 gamerule。它关闭时 `give`/`setblock`/`tp`/`time set`
一律不产生任何文本，看起来像工具坏了。本次排查初期就踩了这个：第一轮 14 条命令
全部返回空 `feedback`，打开 gamerule 后才恢复正常。

**反直觉的一点**：`sendCommandFeedback = true` 时，几乎**没有**「本身不产生反馈」的命令。
实测 `time set day`、`weather clear`、`tp`、`tag`、`clear`、`gamerule` 查询、`scoreboard`
全都产生反馈。所以「空反馈」在正常环境下几乎总是异常，不是常态。
唯一例外是 `say` 这类纯聊天命令——它们不走命令反馈通道，关掉 gamerule 也照常显示。

这条事实直接决定了三态判定的写法：不能假设「很多命令本来就没反馈」而把空反馈当成功。

## 相关文件

- 判定与去重（纯函数，可主机自检）：`levi-mods/bedrock-devtool/include/FeedbackVerdict.h`、
  `MessageDedup.h`，自检脚本 `scripts/selftest-verdict.sh`、`scripts/selftest-dedup.sh`
- 捕获与归属：`levi-mods/bedrock-devtool/src/BridgeServer.cpp`
- 两个 hook：`levi-mods/bedrock-devtool/src/ClientInstance.cpp`
- GuiData 读取：`levi-mods/bedrock-devtool/src/CommandSender.cpp`
- 调用方判读说明：`.agents/skills/devtool-command/SKILL.md`
