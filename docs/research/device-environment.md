# 设备环境：游戏目录与日志

查证时间：2026-12-04。数据来自本机（Android + LeviLauncher）实际探查。

## 设备事实

| 项 | 值 |
| --- | --- |
| 系统 | Ubuntu 24.04 proot（免 Root），aarch64 |
| 游戏 | Minecraft Bedrock `1.26.52.3`（LeviLauncher 自带） |
| 启动器 | LeviLauncher `1.6.0`（`org.levimc.launcher`） |
| Node | 24.22.1 |
| 系统缺 | `zip` / `unzip` / `just` / `java` |

## 两个 com.mojang 根

启动器维护两份数据根，**职责不同**：

```
/storage/emulated/0/Android/media/org.levimc.launcher/minecraft/
├── _shared/external/games/com.mojang/     ← 活跃数据根
│   ├── minecraftWorlds/f-SvwjhrCIE=/      世界 fakeplayertest
│   ├── logs/                              内容日志
│   ├── behavior_packs/                    空
│   ├── resource_packs/                    空
│   ├── development_skin_packs/            存在
│   └── minecraftpe/                       仅 global_resource_packs.json
│
└── _shared/internal/games/com.mojang/     ← 设置与开发包目录
    ├── minecraftpe/options.txt            游戏设置
    ├── development_behavior_packs/        存在（空）
    ├── development_resource_packs/        存在（空）
    └── minecraftWorlds/                   空
```

**关键判断**：世界与日志都在 **external** 根，说明它是游戏实际使用的数据根。因此开发包同步目标是 external 根。

external 根下**没有** `development_behavior_packs` 与 `development_resource_packs`，只有 `development_skin_packs`。同步脚本必须创建这两个目录，不能假定存在。

两个根可写（已实测 touch 成功）。

## 内容日志

### 位置

```
_shared/external/games/com.mojang/logs/
```

本项目在 `tools/paths.mjs` 集中定义该路径（`LOGS_DIR`）。

### 文件名模式

```
ContentLog<YYYY-MM-DD>_<HH-MM-SS>_1.txt
```

例：`ContentLog2026-12-04_02-26-56_1.txt`

**文件名含时间戳，不可硬编码**。按修改时间取最新。

### 日志可能为空

实测期间多次遇到 `logs/` 目录为空，包括此前读到过的文件被删除的情况。读取前必须先确认文件存在。

### 两类日志：实时日志 vs 原生 ContentLog

同目录下有两类日志，**可见时机完全不同**。运行期读日志必须用实时日志。

| 文件 | 何时可读 | 来源 |
| --- | --- | --- |
| `RealtimeGameLog-<日期>_<时间>-<构建标识>.txt` | **游戏运行期间即可读**，逐条写入，实测延迟约 2 秒 | bedrock-devtool 模组 |
| `ContentLog<日期>_<时间>_1.txt` | 游戏**退出后**才落盘，延迟分钟级 | 游戏原生 |

**实时日志实测（2026-12-04 22:38）**：发一条 `/fp:test capability` 后 2 秒内，
实时日志从 757 字节增至 1606 字节，8 条 `FP_TEST` 记录立即可读。同一次操作，
ContentLog 直到退出才出现。

实时日志由模组保留最近 5 份，超出时删除最旧的。它同时记录了模组自身的构建标识，
便于确认「读到的是哪一版」。

**因此**：运行期判定测试结果一律走实时日志（`pnpm run test:result`）；
ContentLog 只用于事后核对，或排查模组本身未加载时的脚本问题。

### 原生 ContentLog 的落盘时机：缓冲式写入，延迟在分钟级到进程退出

查证时间：2026-12-04 20:33（第二次实测，修正了 18:16 首次观测的表述）。**这是本文件里最容易踩的坑。**

内容日志**不是实时写入**，而是先缓冲、再由某种条件触发刷盘。刷盘时机不是定时的，实测出现过三种：

| 触发条件 | 观测证据 |
| --- | --- |
| 进程退出 | 20:27 产生的结果，20:33 退出后才全部出现 |
| 缓冲累积到一定量 | 一份日志 mtime 20:22:43，而最后一条记录时间戳是 20:17:51 —— 游戏运行期间刷过一次盘 |
| 游戏状态切换（加载世界、重载脚本） | 每次 `reload` 后日志内容会增加 |

**实测数据 1（2026-12-04 18:16，退出触发）**

| 时刻 | 操作 | 日志大小 |
| --- | --- | --- |
| 18:04 | 启动进世界 | 458 字节（仅 4 行启动记录） |
| 18:11 / 18:13 / 18:15 | 三次执行测试，桥回执均确认已执行 | 458 字节（无变化） |
| 18:16 | **退出游戏** | **2612 字节**（三次记录全部出现） |

**实测数据 2（2026-12-04 20:33，静置对照）**

| 时刻 | 操作 | 日志大小 |
| --- | --- | --- |
| 20:27:11 | 跑完 21 条用例 | 458 字节 |
| 20:30:45 ~ 20:31:45 | **静置 60 秒，无任何操作** | 458 字节，`mtime` 与 `size` 零变化 |
| 20:33:20 | 退出游戏 | **3328 字节** |

**结论**：

1. **不是实时通道**。单次测试产生的日志量（约 3 KB）远不到缓冲上限，只能等退出，延迟 6 分钟量级。
2. **也不是「只在退出时写」**。缓冲满或状态切换时会提前刷盘，但时机不可预测、无法依赖。
3. 因此**不能把日志当实时结果通道**，也不该用日志判断命令是否执行了——命令有回执但日志无变化是正常现象。

**排查建议**：需要读最新日志时，先退出游戏。若游戏仍在运行且日志无新内容，不要据此推断「代码没执行」。

**对测试框架的影响**：`FP_TEST` 结果行在运行期不可见，因此框架提供 `/fp:test report` 作为同步查询入口，不依赖日志通道。这也是 `/fp:test list` 与 `report` 必须走命令回执而非日志的原因。

### 刷盘行为会变化，不能当稳定前提（2026-12-04 22:30 实测）

同一天内的多次会话显示，游戏自身的 ContentLog 刷盘时机**并不固定**：

| 时刻 | 原生日志 mtime | 相对退出 | 大小 |
| --- | --- | --- | --- |
| 20:06 | 20:22:43 | 退出前 10 秒 | 15289 B / 142 行 |
| 20:23 | 20:33:20 | 退出时 | 3328 B / 31 行 |
| 21:40 | 21:40:57 | 启动后 23 秒 | 458 B |
| 22:20 | 22:21:22 | 启动后 45 秒 | 458 B |
| 22:25 起 | 启动后数秒 | 之后不再写 | 0 B |

早期是「退出时刷全量」，近期变成「启动后写一小段、之后不再刷」。这个切换发生在几小时内，与构建切换不重合（22:20 与 22:25 用同一份模组二进制，一次 458 B 一次 0 B）。

**推论**：

1. 不能用「原生日志大小」作为任何功能的回归判据——这个基线本身会漂移
2. 判断某个改动是否影响原生日志，必须做**同时段对照**（同一时段内开/关功能各跑一次），跨时段比较无效
3. 上表中 22:32 那次已把实时日志功能关闭，原生日志仍为 0 字节，可作为「与原生日志变空无关」的直接证据


### 实时日志通道（模组侧，绕开原生缓冲）

原生 `ContentLog` 的缓冲行为无法从外部改变，但模组运行在游戏进程内，可以在日志写入缓冲**之前**截获。bedrock-devtool 采用这个办法：

```
游戏各模块打日志
       |
       v
ContentLogFileEndPoint 槽位 2      <-- 钩子在这里
       |
       +--> 模组：入队 -> 独立线程写 RealtimeGameLog-*.txt
       |
       v
游戏的阈值过滤与缓冲写入            <-- 原样放行，不受影响
```

**位置**：与原生内容日志同目录，文件名 `RealtimeGameLog-<日期>_<时间>-<构建标识>.txt`。每次启动一份，保留最近 5 份。

**两个额外收益**：

1. **运行期可读**。不依赖退出，改脚本同步后立刻能看到结果。
2. **比原生日志更全**。游戏的级别阈值判断在槽位 2 内部、写文件之前（见下节反汇编），钩子在函数入口，因此被游戏丢弃的日志这里仍有。

**依据（离线静态分析，游戏 1.26.52.3）**：

| 项 | 偏移 |
| --- | --- |
| `ContentLogFileEndPoint` typeinfo | `0x1326ce38` |
| 虚表地址点 | `0x1326c990` |
| 槽位 2（日志入口） | `0x128a82e0` |
| 级别名解码 | `0x128e5968`（表 `0x132702f0`，下标 ≤ 3） |
| 区域名解码 | `0x128e598c`（表 `0x13270390`，下标 ≤ 0x28） |

日志入口的调用约定由反汇编确认：

```asm
128a8300:  mov  x20, x3          ; 第 4 参数 = 消息
128a8314:  stp  w2, w1, [sp,#88] ; x1 = area, x2 = level
128a831c:  ldr  w8, [x19,#120]   ; 阈值
128a8320:  cmp  w8, w2
128a8324:  b.hi 128a8788         ; 阈值 > level -> 直接 return（早于拼接与写文件）
128a8614:  mov  x0, x20
128a8618:  bl   strlen           ; 消息按 C 字符串使用，不含前缀
```

即 `void log(this, int area, int level, const char* msg)`，前缀（时间戳、`[区域]`、`[级别]`、`-`）由游戏自行拼接。

**注意**：以上均为离线分析结论。虚表槽位跨版本会变，模组把条目集中到版本适配模块，定位失败时明确拒绝而不是猜测地址。

**原生日志仍然完整**：钩子在记录后无条件调用原函数，游戏自己的 `ContentLog*.txt` 行为不变。


### 规模与构成（10 份真实样本实测）

| 指标 | 数值 |
| --- | --- |
| 最大单文件 | 3.95 MB / 71,614 行 |
| 最小单文件 | 17 KB |
| 10 份合计 | 8.4 MB |
| 最大那份的空行 | 35,418 行（49%） |
| 其中 `[inform]` | 34,879 行 |
| 其中 `[warning]` | 322 行 |
| 其中 `[error]` | 128 行 |
| 其中 `[verbose]` | 89 行 |
| 仅 error 行的体积 | 23 KB |
| `grep` 扫 3.95 MB 耗时 | 6 ms |

**结论**：日志虽大但有效信号极稀疏，检索成本可忽略。不要为此封装读取工具——固定封装只能实现一种筛选策略，而实际需求各不相同（查报错按关键词、看启动看开头、看崩溃看末尾、查时序按时间窗）。

### 日志行格式

```
HH:MM:SS[类别][级别]-消息内容
```

例：

```
02:33:05[Scripting][inform]-FakePlayer 已向 凯 发送启动消息 v0.1.0
02:27:25[LevelStorage][warning]-Loading player into default spawn dimension...
```

类别常见值：`Scripting`、`LevelStorage`、`Sound`。

### 换行符是 CRLF

实测日志文件用 `\r\n` 换行，且每条记录后跟一个空行。按行处理时注意去掉 `\r`。

### 重复堆栈占比高

最大那份日志中重复最多的行：

```
45 次  at run (tests/cases/fake-player.js:2259)
38 次  at AssertionError (tests/assert.js:16)
37 次  at runOne (tests/runner.js:94)
```

统计时需去重，否则会被堆栈淹没。

### 堆栈指向源文件

脚本错误堆栈直接显示源文件名与行号，可据此定位到包内具体文件。这是不打包脚本的直接收益。

## 常用检索方式

```bash
LOGS=/storage/emulated/0/Android/media/org.levimc.launcher/minecraft/_shared/external/games/com.mojang/logs

# 取最新日志
ls -t "$LOGS" | head -1

# 只看模组输出
grep -a 'FakePlayer' "$LOGS/$(ls -t "$LOGS" | head -1)"

# 只看错误与警告
grep -aE '\[(error|warning)\]' "$LOGS/$(ls -t "$LOGS" | head -1)"

# 去掉空行与 CR
grep -av '^$' "$LOGS/$(ls -t "$LOGS" | head -1)" | tr -d '\r'

# 按时间窗切片
sed -n '/02:33:00/,/02:34:00/p' "$LOGS/$(ls -t "$LOGS" | head -1)"
```

## 世界数据

世界目录：`_shared/external/games/com.mojang/minecraftWorlds/f-SvwjhrCIE=/`

| 文件 | 内容 |
| --- | --- |
| `levelname.txt` | 世界名 `fakeplayertest` |
| `level.dat` | NBT，含实验开关与版本记录 |
| `world_behavior_packs.json` | 已应用的行为包列表 |
| `world_resource_packs.json` | 已应用的资源包列表 |

### 解析 level.dat 的实验开关

`level.dat` 是**未压缩**的小端 NBT（前 8 字节是版本与长度，之后直接是 NBT 数据，不是 zlib）。用 Python 手写 NBT 解析即可读出。

实测结果：

```python
experiments = { experiments_ever_used: 1, gametest: 1, saved_with_toggled_experiments: 1 }
lastOpenedWithVersion = [1, 26, 52, 3, 0]
MinimumCompatibleClientVersion = [1, 26, 50, 0, 0]
LevelName = "fakeplayertest"
```

`gametest: 1` 就是 **Beta APIs 实验开关已开启**。

wiki `nbt/enabling-experiments.md` 给出游戏内名称与 NBT 字段的对照：

| 游戏内名称 | NBT 字段 |
| --- | --- |
| Beta APIs | `gametest` |
| Upcoming Creator Features | `upcoming_creator_features` |
| Experimental Creator Camera Features | `experimental_creator_cameras` |

## options.txt 的相关设置

路径：`_shared/internal/games/com.mojang/minecraftpe/options.txt`

```
content_log_file:1                   日志写入文件（已开）
content_log_gui:1                    日志显示在界面（已开）
content_log_gui_level:0
content_log_gui_show_on_errors:1
script_debugger_auto_attach:0
script_debugger_port:19144
```

## 包识别缓存

`_shared/internal/PackManifestFactoryCache` 记录游戏识别过的包：

```json
{"<uuid>_<version>":{"timestamp":1796217277,"size":3704}}
```

可用于确认某个包是否被游戏认领。

## 路径配置

本项目所有设备路径集中在 `tools/paths.mjs`：

```js
export const COM_MOJANG = process.env.DSH_COM_MOJANG ?? "<默认路径>";
export const LOGS_DIR = join(COM_MOJANG, "logs");
export const DEV_BP_DIR = join(COM_MOJANG, "development_behavior_packs");
export const DEV_RP_DIR = join(COM_MOJANG, "development_resource_packs");
```

换设备只改这一处，或用 `DSH_COM_MOJANG` 环境变量覆盖。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
