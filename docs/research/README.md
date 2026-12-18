# 研究记录

本目录记录 `mc-toolchain` 项目在设计与实施过程中**实际做过的调研与实测**,每条结论都尽量附上可复现的验证方式,以便日后升级工具链时能快速重新确认。

记录只写「查到了什么、怎么查的、结论是什么」,不复述最终代码;设计取舍的理由在 `openspec/changes/<change>/design.md` 里。

## 目录

### mc-toolchain

| 文档 | 内容 |
| --- | --- |
| [minecraft-creator-tools.md](./minecraft-creator-tools.md) | `mct`(Minecraft Creator Tools)0.21.0 的命令面、模板、项目结构、`mct add` 的落点与命名派生规则、`out/` 报告结构,以及它对模板文件的所有权边界 |
| [core-build-tasks.md](./core-build-tasks.md) | `@minecraft/core-build-tasks` 5.5.0 的导出与各任务实现细节,含 `zipTask` / `mcaddonTask` 的真实行为 |
| [minecraft-server-api-versions.md](./minecraft-server-api-versions.md) | `@minecraft/server` 模块版本 ↔ Minecraft 游戏版本的对应关系,以及关键 API 的首次可用版本 |
| [version-semantics-and-backward-compatibility.md](./version-semantics-and-backward-compatibility.md) | 四个版本号(`min_engine_version` / `header.version` / `dependencies[].version` / `package.json`)各自的作用、高版本游戏跑低声明包的语义化版本承诺与实测验证、方向不对称的失败表现、声明与代码自洽的三条要求、优雅降级的写法 |
| [achievements-and-sideloading.md](./achievements-and-sideloading.md) | 侧载行为包与成就的关系:平台 bug MCPE-242529 的边界与实测观察 |
| [packaging-naming-and-modes.md](./packaging-naming-and-modes.md) | 打包产物命名、`mode` 语义、包类型判定与只认官方全名目录的约定,以及 `mcaddon` 与 `mcaddon:production` 的实测结论 |
| [lint-and-prettier.md](./lint-and-prettier.md) | 官方模板 lint 链路的结构与它自带的一个缺陷(缺 `@typescript-eslint/eslint-plugin`) |
| [read-only-context.md](./read-only-context.md) | 只读上下文与安全上下文的区别、`@minecraft/server@2.1.0` 中 341 个受限成员的完整清单、判据(以声明标注为准而非「是否写操作」)、实践规则与逐个成员提取的脚本 |
| [bedrock-camera-api.md](./bedrock-camera-api.md) | 自由相机预设与位姿参数、相机成员全部属于受限上下文的证据、`easeOptions` 插值、跨维度时相机不存续、`fade` 三段时长语义、输入权限冻结的覆盖范围、ticking area 预加载,以及「没有传送完成事件」与「没有相机接管查询」这两个缺失 |
| [bedrock-item-data-values.md](./bedrock-item-data-values.md) | 配方的 `identifier` 与 `result.item` 是两套独立 ID 体系(附原版 50.7% 不一致的实测)、`data` 辅助值的可证明等价改写规则、30 条映射表、`format_version` 与 `unlock` 的关系、本次无法静态证明的部分 |
| [github-actions-local-act.md](./github-actions-local-act.md) | 用 `nektos/act` 在本地跑 `Release Mod` workflow:runner 镜像拉不动时的自建方案、`--pull=false` 与 `--bind` 的必要性、三个代表模组的实测耗时与产物核对 |

### 迁移自 FakePlayer 的研究文档

| 文档 | 回答什么问题 |
| --- | --- |
| [script-api-versions.md](./script-api-versions.md) | 某游戏版本对应哪个 `@minecraft/*` 版本；哪个包有/没有 stable；类型检查该锁定哪版 |
| [script-loading.md](./script-loading.md) | 脚本怎么被加载；要不要打包；`worldLoad` 与 `playerSpawn` 的时机差异 |
| [cross-pack-module-isolation.md](./cross-pack-module-isolation.md) | **两个行为包能否共享模块实例**；模块级注册表的作用域；跨包事件订阅为什么不成立；跨包观测该走什么通道 |
| [reload-and-timer-safety.md](./reload-and-timer-safety.md) | `/reload` 触发哪些事件；旧定时器与订阅是否残留；定时器在热重载下怎么用才安全；重载与重进的行为差异 |
| [api-probe-results.md](./api-probe-results.md) | **探针原始记录**：每组探针跑了什么命令、输出是什么。90+ 条 API 实测：reload 语义、模拟玩家识别、标签、冷却、事件、游戏规则、动态属性、世界关闭判定、失效实体属性读取、姿态与俯仰、重生点、维度枚举、**remove/disconnect 等价性、死亡态移除、在线与存活的区别、区块卸载不影响实体查询、事件派发时机、区块常加载机制的原始输出** |
| [manifest-and-localization.md](./manifest-and-localization.md) | `format_version` 选几；UUID 规则；依赖怎么写；`languages.json` 为什么必需 |
| [custom-item.md](./custom-item.md) | 自定义物品怎么定义：`format_version` 选几、复用原版贴图（无需 png）、名称与颜色、配方与 `unlock`、命名空间；**物品使用事件该订阅哪个**（含 `itemUseOn` 已被移除） |
| [device-environment.md](./device-environment.md) | 游戏数据目录在哪；日志格式与规模；`level.dat` 实验开关怎么读 |
| [toolchain.md](./toolchain.md) | Biome / tsc / archiver 的选型与版本约束；两套类型环境为何必须分离 |
| [gametest-and-simulated-player.md](./gametest-and-simulated-player.md) | `server-gametest` 该用哪条路线；假人怎么生成与移除；`.mcstructure` 在手机上从哪来 |
| [simulated-player-chunk-loading.md](./simulated-player-chunk-loading.md) | 假人会不会加载区块；**三种加载模式（纯重生点 19 加载仅 3 tick / 继承 57 / 完整 81）**；`tick_world` 实体组件（半径 2~6）；ticking 的三种判定方法；**加载中心 vs 重生点**；**重生窗口内改加载中心决定复活落点**；**如何卸载已加载区块（迁移重生加载中心，继承 57 区 `t0` 即释放，无需移除实体）**；**移走重生点的释放判据：区块坐标变了没有、阈值 128 格、同区块内偏移不释放**；**跨维度跟随（加载中心按实体实际维度重建）与换维度释放旧维度加载**；证据强度分级；承载结论的探针组清单 |
| [simulated-player-item-use.md](./simulated-player-item-use.md) | **假人怎么用物品**：四个入口（`useItem`/`useItemInSlot`/两个 `OnBlock`）的消耗语义；**`useItemOnBlock` 按传入 `amount` 写回槽位**（数量不匹配会表现为复制/丢失，属特性非漏洞）；`getItem` 是快照、`getSlot` 不被接受；槽位只支持快捷栏 0–8；**物品分单次/松手/自动完成/两次调用四类**；弓最短蓄力 3 刻、三叉戟 10 刻；`useDuration=72000` 不是蓄力时长；事件面与游戏模式 |
| [custom-dimension.md](./custom-dimension.md) | 行为包怎么声明自定义维度；该用哪套 schema；虚空维度怎么放方块；**测试场地设计五坑**（白名单、区块对齐、常量一致、共享常加载、平台外场地） |
| [debug-utilities.md](./debug-utilities.md) | `debugDrawer` 怎么画线框/文字；统计与看门狗 API；哪些导出在 1.21.130 上不存在 |
| [mcwiki-api.md](./mcwiki-api.md) | 中文维基怎么查：两条 API 通道、为什么 `extracts` 会丢表格、Bucket 结构化数据、图片直链、11 个坑 |
| [server-ui-forms.md](./server-ui-forms.md) | 表单布局项是否占 `formValues` 索引；提交按钮默认存在；`dropdown` 返回索引；`UserBusy` 何时出现；`2.0.0` 与 `2.1.0` 的差异与依赖坑 |
| [form-preview.md](./form-preview.md) | 表单界面怎么离线渲染成 ASCII；`@minecraft/*` 打桩为什么可行；宽字符与 `§` 色码的宽度陷阱；场景表怎么造数据 |
| [form-preview-review.md](./form-preview-review.md) | 全量界面复核记录：12 个场景的逐屏核对结论、判定为「现状合理」的三处观察、为什么不改 |
| [chat-text-rendering.md](./chat-text-rendering.md) | **聊天栏能画字符网格吗**：字体不是等宽（`i`=2px / `█`=9px / `░`=8px）、块字符混用会错位、该选哪三个同宽字符；**一条消息能有多长**（脚本 512 行不崩、命令 `tellraw` 1402 字节让游戏退出） |
| [testing-framework-guide.md](./testing-framework-guide.md) | 测试框架**怎么写用例**：正式包与探针包的分工、`it()` 与 `observe()` 的取舍、归属判据 |
| [test-arena-scenarios.md](./test-arena-scenarios.md) | 测试场地的两级结构与场景槽位：槽位几何、常加载策略、实测区块配额 |
| [item-storage.md](./item-storage.md) | 世界物品仓库的实测结论：木桶容器行为、`setType("air")` 不立即销毁容器数据、方块操作的主线程开销、维度不能由脚本创建、索引落盘与启动恢复（真值划分、分页最坏体积、清单同步、自愈边界）、**NBT 保真**（Script API 无 NBT 接口、哪些物品有 `minecraft:inventory` 组件、摧毁方块取真 NBT 物品、假人放回读容器、`clone()` 深拷贝判据） |
| [fakeplayer-inventory.md](./fakeplayer-inventory.md) | **假人的背包与装备槽**：容器 36 格（越界槽 36 抛错）、`minecraft:equippable` 可取到、7 个装备槽三类行为（Body 写入返回 false 不抛错）、`ContainerSlot` 与 `getEquipment` 同源且无 `clearItem`、**Mainhand 等同当前选中快捷栏格**（排除它是正确性要求）、**`playerInventoryItemChange` 对假人触发且载荷完整**（slot / inventoryType / before / after）、**死亡时物品全部掉地（仅默认规则；`keepInventory=true` 时保留）**、**`Container.addItem` 返回剩余部分而非成功失败**、物品八字段全部可读、装备快照耗时低于 1ms、**`shutdown` 里能读实体容器但 `Container::setItem` 与 `Block::setType` 都在 restricted execution 下抛错**、重建实体后是空背包、41 格映射 769 字节且 20 假人写入 1ms |
| [fakeplayer-pose-and-gesture.md](./fakeplayer-pose-and-gesture.md) | 假人姿态与手势的**结论与设计决策**：潜行可写性、创建时继承、写入收敛到单一汇聚点、判定与执行分层、实体交互优先、为什么不该替用户重试界面 |
| [devtool-connection-limits.md](./devtool-connection-limits.md) | **devtool 的连接约束该取多少**：单次请求耗时分布（P95 1.09ms）、当前无读超时的实测证据（空闲连接 >120s 存活、慢速滴灌 48s 存活）、可建并发连接数（400/599 条仍正常）、`readTimeoutMs` 与 `maxConnections` 默认值的取值依据 |
| [devtool-feedback-capture.md](./devtool-feedback-capture.md) | **devtool 命令反馈为什么会丢**：丢失发生在捕获点而非等待窗（含否证实验）、空反馈误报成功的三态修复、`readRecentMessages` 兜底路径与「必须主线程」约束、两个 hook 重复捕获与解码形态差异、修复前后实测指标、`sendCommandFeedback` 环境陷阱 |
| [levilauncher-native-mod.md](./levilauncher-native-mod.md) | 原生模组怎么做：只有 `preload-native`；怎么用 RTTI+vtable 定位游戏函数；怎么以玩家身份发命令并读回结果；arm64 TBI 指针坑 |
| [openspec-spec-sizing.md](./openspec-spec-sizing.md) | **spec 边界怎么划、何时该拆**：拆不拆只看边界不看行数、四条边界判据与 Purpose 一句话检验、53 个 spec 的实测分布（仅作体检）、按「一种行为」拆分的判据、架构图放哪 |
| [esm-module-splitting.md](./esm-module-splitting.md) | 模块拆文件后为什么报错：`export let` 谁能赋值、跨模块后 TS 为何推成 `never`、守卫测试为何空转 |
| [openspec-docs-workflow.md](./openspec-docs-workflow.md) | **docs/ 怎么纳入 OpenSpec 维护**：为什么 docs 不做 artifact（实测否定）、官方推荐的 `lifecycle` 机制、归档时自动并入 docs 的链路、`docs:check` 校验三条 |

## 使用约定

- 文档里的结论都带**查证时间**，超过半年应重新核实（尤其版本映射与 npm 版本）
- 本目录**不放踩坑过程**，那些在 `../pitfalls/`；这里只留结论与指向
- 数据来源分三类：官方文档（`~/gitRepos/bedrock-wiki`、`~/gitRepos/bedrock-samples`）、npm registry 实测、本机运行日志
- 新增结论时写清**怎么复现**，便于日后核对

## 与 AGENTS.md 的分工

| 文件 | 定位 |
| --- | --- |
| `AGENTS.md` | 规范与约定：**该做什么、不该做什么** |
| `docs/research/` | 事实与依据：**为什么是这样、怎么验证的** |

例如「脚本不打包」是 AGENTS.md 里的规则；「为什么不打包、有什么证据」在本目录的 `script-loading.md`。

## 不属于本目录的内容

- 一次性调试过程 → 不留存
- 未验证的猜测 → 不要写
- 可被官方文档原文覆盖的 API 说明 → 引用链接即可，不复制

## 环境基线

记录中的实测均在该环境下完成:

| 项 | 值 |
| --- | --- |
| 操作系统 | Linux |
| Node.js | v24.21.0 |
| npm | 11.19.0 |
| `mct` | 0.21.0 |
| `@minecraft/core-build-tasks` | 5.5.0 |
| `@minecraft/server`(实测安装) | 2.0.0 |
| 系统日期 | 2026-11-08 |

## 迁移文档的复现环境

所有实测基于：

```
Android + LeviLauncher 1.6.0
游戏 1.26.52.3
Ubuntu 24.04 proot (aarch64)
Node 24.22.1 / pnpm 11.28.5
```

换设备后，设备相关结论（路径、日志）需重新核实。
