# Spec Delta

## Purpose

模拟玩家（假人）模组：让玩家在世界里创建由脚本驱动的假人替身，赋予其挖掘、放置、攻击、跟随、钓鱼、闲逛、劫掠、开宝库、资源采集与长流程脚本等自主行为，并提供上下线生命周期、物品与经验回收、管理员配额与权限、面板交互与常加载区块保障。

## MODIFIED Requirements

### Requirement: 常加载区块保障

假人在线时 MUST 按其**档位**获得常加载保障，档位取自 `none` / `weak` / `inherit57` / `ticking-2_3` / `ticking-4` / `ticking-5` / `ticking-6` 七档。档位 MUST 采用叠加模型：弱加载层为常开底座，`inherit57` 在其上叠加继承层，`ticking-N` 在其上叠加 ticking 实体层，两层互斥。常加载区 MUST 一律由引擎的常加载区管理接口创建，MUST NOT 通过执行 `tickingarea` 命令创建。

常加载建立失败 MUST NOT 中断上下线流程，MUST 给出警告。下线、销毁与档位改为 `none` 时 MUST 释放不再需要的加载通道（移除 ticking 实体、卸载继承层、迁加载中心到主世界原点后清除），且 MUST NOT 遗留孤儿实体或孤儿区。世界启动后 MUST 对账而非信任盘上状态。

档位与各层的完整行为见 `mockplayer3-chunk-loading` 与 `mockplayer3-ticking-entity`。

#### Scenario: 上线申请常加载

- **WHEN** 一个档位非 `none` 的假人上线
- **THEN** 其所在位置按其档位获得对应的加载通道（弱加载层，加继承范围或 ticking 实体）

#### Scenario: 常加载创建失败不阻断上线

- **WHEN** 常加载建立失败（资源不足、区块未加载等）
- **THEN** 假人仍然上线，系统给出警告

#### Scenario: 下线释放常加载

- **WHEN** 假人下线
- **THEN** 其 ticking 实体被移除、继承层被卸载、加载中心被清除，世界中不残留属于它的加载通道

#### Scenario: 清理孤儿常加载区域

- **WHEN** 世界启动时存在前缀属于本模组但已无对应在线假人的常加载区或 ticking 实体
- **THEN** 这些残留被识别为孤儿并清理，且清理 MUST 在初始化完成之后执行

#### Scenario: 按档位选择加载通道

- **WHEN** 一个档位为 `ticking-4` 的假人上线
- **THEN** 它获得弱加载层与半径 4 的 ticking 实体层，MUST NOT 建立任何常加载区

### Requirement: 管理员运维命令

模组 MUST 提供面向管理员的运维命令：查看在线假人清单、查看假人内部数据、查看指定假人的加载范围、移动指定假人到指定坐标、破坏指定方块、存储诊断、测试入口与广播通知。这些命令 MUST 仅对管理员可用。

MUST NOT 再提供「手动写回默认游戏规则」与「手动增删常加载区」两条命令：前者只为回收已删除的测试装置对游戏规则的篡改，后者所依赖的命令建区通道已被禁止。

#### Scenario: 查看假人内部数据

- **WHEN** 管理员执行 `mp:data <名字>`
- **THEN** 输出该假人的记录字段、会话状态与当前模式

#### Scenario: 查看加载范围

- **WHEN** 管理员执行 `mp:chunkload <名字>`
- **THEN** 输出该假人的加载范围报告

#### Scenario: 非管理员执行运维命令

- **WHEN** 普通玩家执行任一运维命令
- **THEN** 命令被拒绝并提示需要管理员权限

#### Scenario: 已退役命令不可用

- **WHEN** 玩家执行 `mp:fixrule` 或 `mp:chunkarea`
- **THEN** 命令不存在，不产生任何世界变更

### Requirement: 配额与全局配置

管理员 MUST 能配置每玩家的创建配额与在线配额，并可对单个玩家覆盖。配置 MUST 持久化并在损坏或缺字段时回退到默认值。管理员 MUST 能配置各工作模式的默认启用状态、菜单信物、传送开关与调试日志开关。

常加载范围 MUST NOT 作为全局配置项存在：范围由每个假人自己的档位决定，MUST NOT 由一条全服半径统一施加。

#### Scenario: 修改全局创建配额

- **WHEN** 管理员把默认创建配额改为某值
- **THEN** 未单独覆盖的玩家此后按新配额受限

#### Scenario: 单玩家配额覆盖

- **WHEN** 管理员为某玩家单独设置创建配额
- **THEN** 该玩家按覆盖值受限，其他玩家不受影响

#### Scenario: 配置损坏回退默认

- **WHEN** 存储中的全局配置缺失字段或无法解析
- **THEN** 系统按默认值运行，不因配置损坏而拒绝启动

#### Scenario: 常加载半径不再是配置项

- **WHEN** 管理员打开全局配置面板
- **THEN** 其中 MUST NOT 出现常加载半径（模拟 4 / 6 / 8）一类的全局档位项

### Requirement: 面板交互

模组 MUST 提供图形面板，覆盖主菜单、假人列表、单假人操作、创建、删除、重命名、上线、回收、行为设置、脚本编辑、数据查看、通知设置、工作箱、主手物品、三叉戟、**行为菜单内的常加载档位配置**与加载范围查看。面板 MUST 与命令共享同一套权限与配额判定。面板 MUST 在玩家无权操作时给出提示而不是崩溃。

#### Scenario: 从主菜单进入假人操作

- **WHEN** 玩家打开主菜单并选择一个假人
- **THEN** 打开该假人的操作面板，显示其状态、工作模式与可用操作

#### Scenario: 面板与命令判定一致

- **WHEN** 某操作在命令中被权限拒绝
- **THEN** 同一操作在面板中也呈现为不可用或给出同样的拒绝提示

#### Scenario: 面板列表按权限过滤

- **WHEN** 普通玩家打开假人列表
- **THEN** 列表中只包含自己拥有的假人与无主假人

#### Scenario: 在行为菜单里配置常加载档位

- **WHEN** 玩家在假人操作面板进入「行为菜单」，点击「常加载档位」
- **THEN** 打开档位选择表单，提交后按当前状态即时生效或延后生效
- **AND** 该入口 MUST 位于行为菜单内，MUST NOT 再占用假人操作面板的顶层按钮位

#### Scenario: 在假人操作面板查看加载范围

- **WHEN** 玩家在假人操作面板点击「查看加载范围」
- **THEN** 直接输出该假人的加载范围报告

### Requirement: 版本与依赖声明

模组版本 MUST 由 `package.json` 派生到行为包与资源包的清单。行为包的三个模块依赖 MUST 保持上游原值：`@minecraft/server` 与 `@minecraft/server-gametest` 为 `"beta"`，`@minecraft/server-ui` 为 `"2.0.0"`。运行时 MUST NOT 依赖本仓库以外的私有包。

`@minecraft/server-gametest` MUST 只用于 `SimulatedPlayer` 类型、`spawnSimulatedPlayer` 生成函数与 `LookDuration` 姿态时长常量；其**测试注册面**（`register` / `Test`）MUST NOT 出现在源码中。

#### Scenario: 版本从包元数据派生

- **WHEN** 打包时读取 `package.json` 的版本
- **THEN** 行为包与资源包清单的版本、显示名与描述与之一致

#### Scenario: 模块依赖保持原值

- **WHEN** 打包后检查行为包清单的 `dependencies`
- **THEN** `@minecraft/server` 与 `@minecraft/server-gametest` 仍为 `"beta"`，`@minecraft/server-ui` 仍为 `"2.0.0"`

#### Scenario: 无外部私有依赖

- **WHEN** 检查模组的依赖声明与全部源文件的导入语句
- **THEN** 不存在任何 `@yinxe/*` 或其他仓库外私有包的引用

#### Scenario: 不注册测试装置

- **WHEN** 检索全部源文件中的 `@minecraft/server-gametest` 导入
- **THEN** MUST NOT 出现 `register` 或 `Test` 的运行期使用

#### Scenario: 依赖只用于生成、类型与姿态

- **WHEN** 检查该模块的实际导入项
- **THEN** MUST 只有 `SimulatedPlayer`（类型）、`spawnSimulatedPlayer`（生成）与 `LookDuration`（姿态时长）
- **AND** `LookDuration` 是 `lookAtLocation` 的语义参数（`Instant` / `Continuous`），与测试注册无关——用数字替代它等于猜引擎语义

### Requirement: 最低游戏版本声明

模组的 `minimum_engine_version` MUST 显式为 `[1,21,130]`，MUST NOT 由 `@minecraft/server` 依赖版本自动推导。模组运行时 MUST 要求世界开启 Beta APIs 实验开关。

自定义维度 MUST 由行为包 JSON 声明（`behavior_packs/<包名>/dimensions/*.json`），MUST NOT 由脚本在 startup 事件中注册。维度 MUST 在 `min_engine_version` 声明的游戏版本上即可用——判据是它随包加载，与脚本 API 的可用版本无关。因此 MUST NOT 存在「自定义维度 API 首次可用的游戏版本」这道门禁，MUST NOT 为「维度注册失败」维护成因分类。

#### Scenario: 最低版本不被依赖推导覆盖

- **WHEN** 打包后检查行为包清单的 `min_engine_version`
- **THEN** 其值为 `[1,21,130]`，与依赖版本无关

#### Scenario: 未开启实验开关时提示

- **WHEN** 世界未开启 Beta APIs 实验开关而启用本模组
- **THEN** 模组脚本无法加载，世界或玩家得到明确的实验开关要求提示

#### Scenario: 维度随包加载

- **WHEN** 世界加载本模组
- **THEN** 自定义维度 MUST 由行为包声明直接可用，MUST NOT 依赖任何脚本注册调用

#### Scenario: 最低版本上维度即可用

- **WHEN** 在 `min_engine_version` 声明的 1.21.130 上加载本模组
- **THEN** 自定义维度 MUST 可用，MUST NOT 因为缺少脚本注册 API 而降级到兼容锚点

#### Scenario: 无脚本注册残留

- **WHEN** 检索源码中的 `registerCustomDimension` 与 `dimensionRegistry`
- **THEN** MUST 零命中
