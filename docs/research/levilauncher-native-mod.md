# LeviLauncher 原生模组：远端命令桥接

查证时间：2026-12-04。全部在真机实测（Minecraft Bedrock 1.26.52.3 / LeviLauncher 1.6.0 / aarch64 / Android）。

本文记录 `levi-mods/remote-command` 的实现依据：怎么定位游戏内部函数、怎么发包、怎么读回结果，以及过程中踩过的坑。

## 结论速览

| 问题 | 答案 |
| --- | --- |
| 安卓端能做哪种模组 | 只有 `preload-native`，进程内原生 `.so` |
| 能否用 Script API | 不能，`@minecraft/server-net` 是 BDS 专属，手机行为包无网络能力 |
| 怎么以玩家身份执行命令 | 造 `CommandRequestPacket`（id 77）经 `LoopbackPacketSender` 发出 |
| 怎么拿执行结果 | 读 `GuiData` 的消息列表 |
| 定位游戏函数最稳的手段 | RTTI 类型名 + vtable 槽位；字节签名随版本失效 |
| 最大的坑 | arm64 指针带 TBI 标记，高 8 位必须掩掉 |
| 怎么做游戏内界面 | **不要自绘**。配置用 `setConfigSchemaJson`（15 种原生控件），入口用 `registerButton` |

## 一、模组形态

安卓端 LeviLauncher 只认一种 mod 类型：

```json
{"type": "preload-native", "entry": "libremote_command.so"}
```

`.levipack` 就是 zip。启动器用 `FileHandler.isValidZipModPackage()` 校验，要求包内**恰好一个**根目录，该目录下有 `manifest.json` 和**恰好一个** `.so`。

`levimod.json` 是 LeviModHub 目录站元数据，启动器从不读它。

### 打包的坑

`cmake -E tar --format=zip` 产出的包会被启动器拒绝（报「非法 ZIP 模组包」）。原因是它写入 data descriptor（通用标志位 bit3 = 1），Android 的 `ZipInputStream` 处理不了。

必须用 Python `zipfile` 显式写条目，保证 `bit3 = 0`：

```python
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    z.writestr(zipfile.ZipInfo('remote_command/'), b'')
    for root, dirs, files in os.walk(src):
        ...
```

### 构建的坑

NDK 只提供 x86_64 的预编译工具链，而本机是 aarch64，直接用会 `Exec format error`。解决办法是自己写 toolchain 文件，用系统 clang 18 交叉编译，并且：

- `CMAKE_SYSTEM_NAME` 必须写 `Linux` 而不是 `Android`。写 `Android` 时 CMake 3.28 会检查 `platforms/android-28/arch-arm64` 并把编译器改写成 NDK 里的 x86 二进制。
- 需要 `-nostdlib` + 显式链接 `libclang_rt.builtins-aarch64-android.a`，因为 `-lgcc` 在 NDK 里不存在。
- 可见性预设必须在 `FetchContent_MakeAvailable` **之前**设置，否则 fmt 会导出数百个符号。本项目最终只导出 1 个符号 `PLGetModRegistration`。

### 加载期的坑

`dlopen` 报 `cannot locate symbol "_ZN2pl3mod9NativeMod7currentEv"`。原因是 preloader 用 `RTLD_LOCAL` 加载，mod 的未定义符号解析不到。

解决办法两条并用：

1. 编译一个 soname 为 `libpreloader.so` 的 stub 库，让 mod 的 `DT_NEEDED` 指向它，运行时链接器会匹配已加载的真实 preloader。
2. `NativeMod::current()` 用 `dlopen(..., RTLD_LAZY | RTLD_NOLOAD)` + `dlsym` 运行时取。

## 二、定位游戏函数

### 手段对比

| 手段 | 稳定性 | 说明 |
| --- | --- | --- |
| RTTI 类型名 + vtable 槽位 | 高 | 只要类型名和槽位序号不变即可，不依赖机器码 |
| 字节签名 | 低 | 函数体一改就失效，跨版本几乎必然失配 |
| 字符串特征 | 低 | 本次实测 `sendChat`/`runCommand` 全是资源键名，不是函数符号 |

**教训：先查 vtable，别急着推签名。**

本次 `sendToServer` 卡了很久，就是因为 BedrockTools 的字节签名在 1.26.52.3 上 0 命中，而我一直在试图重新推导签名，没有去翻 vtable 槽位。

### RTTI 解析链

游戏库是完整剥离的（无 `.symtab`），但 `.rela.dyn` 保留了 RTTI 所需的重定位。解析步骤：

1. 在 `.rodata` 里找类型名字符串（如 `20LoopbackPacketSender`）
2. 反查 `.rela.dyn` 中 addend 指向该字符串的重定位 → 该位置 − 8 就是 typeinfo 对象
3. 再反查引用该 typeinfo 的重定位 → 得到 vtable 的 typeinfo 槽
4. vtable 起点 = 槽地址 − 8，槽位 n 的函数 = `vtable + 8 + n*8` 处的重定位 addend

只处理 `R_AARCH64_RELATIVE`（类型 1027）。

### 本版本（1.26.52.3）确认可用的目标

| 目标 | 离线偏移 | 定位方式 |
| --- | --- | --- |
| `ClientInstance::getLocalPlayer` | `0x9808050` | 字节签名 |
| `ClientInstance::getPacketSender` | `0x981fb88` | 字节签名 |
| `MinecraftPackets::createPacket` | `0xc63b148` | 字节签名 |
| `LoopbackPacketSender::sendToServer` | `0xc68fde0` | **RTTI + vtable 槽位 5** |
| `GuiData::addMessage` | `0x960d294` | 字节签名 |

`LoopbackPacketSender` 的 vtable 在 `0x12e2f8f8`，共 12 个槽位。槽位 5 是 `sendToServer`。

### 运行时基址换算

模块基址 = 任一已定位函数的运行时地址 − 其离线偏移。本项目用 `createPacket` 反推：

```
base = createPacket_runtime - 0xc63b148
```

## 三、发包

### 函数签名

`sendToServer` 反汇编确认只有两个参数：

```asm
0xc68fde0: stp x29, x30, [sp, #-0x50]!
0xc68fe00: mov x20, x0          ; x0 = this (LoopbackPacketSender)
0xc68fe04: mov x19, x1          ; x1 = packet
0xc68fe64: ldr x20, [x20, #0x20] ; 内部 sender
0xc68ff04: bl  0xc642998         ; 实际发送
```

```cpp
using SendToServerFn = void *(*)(void *sender, void *packet);
```

### 命令包构造

```cpp
constexpr int kCommandRequestPacketId = 0x4D;      // 77
constexpr std::size_t kPacketHeaderSize = 0x30;

auto packet = createPacket(77);
auto *payload = (std::byte*)packet.get() + 0x30;
*(std::string*)(payload + 0x00) = command;         // mCommand
*(uint8_t*)(payload + 24 + 0)   = 0;               // mOrigin.mType = 0（玩家）
*(bool*)(payload + 84)          = false;           // mInternalSource
```

### 关键：`mInternalSource` 必须是 `false`

这是最容易踩的坑。BedrockTools 的 Hive 模块把它设成 `true`（用于服务端内部命令），**但设成 `true` 会让游戏抑制命令反馈**——聊天栏不显示任何提示，于是结果捕获永远是空的。

改成 `false` 后，游戏把命令当作普通玩家输入处理，正常产生反馈：

```
give @s diamond 64  →  给予 凯 钻石 * 64 效果
```

### `@s` 指向谁

`mOrigin.mType = 0` 表示「玩家来源」，游戏会把 `@s` 解析为当前本地玩家。实测：

```bash
$ curl ... -d '{"command":"give @s diamond 64"}'
{"feedback":"给予 凯 钻石 * 64 效果"}   # 凯 是玩家名
```

## 四、结果捕获

### 数据源

`GuiData` 里维护一个消息列表，游戏所有发往聊天栏的文本都在里面。

| 字段 | 偏移 |
| --- | --- |
| `ClientInstance → GuiData*` | `0x648` |
| `GuiData → 消息数组 begin` | `0x138` |
| `GuiData → 消息数组 end` | `0x140` |
| 单条消息大小 | `0xD8` |
| `GuiMessage::Message` | `0x08` |
| `GuiMessage::FullString` | `0x40` |

前四项由 `GuiData::addMessage`（`0x960d294`）反汇编确认：

```asm
0x960d2a8: ldp x8, x9, [x0, #0x140]   ; 注意：这里读的是 +0x140
0x960d3c8: ldr x24, [x19, #0x138]     ; 真正的 begin
0x960d3d0: str x21, [x19, #0x140]     ; 真正的 end
0x960d394: add x21, x8, #0xd8         ; 单条 0xD8
```

后两项由 `0x960d294` 的字段复制模式推导（`x1` → `x8` 的成对 `ldr`/`str`）。

### 字符串布局：libc++ ALTERNATE

游戏用的是 libc++ 的 **alternate string layout**，与常见的标准布局不同。

反汇编证据（`handleText` @ `0x9ed1f9c`）：

```asm
0x9ed1ff4: ldrb w10, [x19, #0x68]
0x9ed1ff8: ldr x11, [x19, #0x70]
0x9ed1ffc: lsr x12, w10, #1      ; 长度 = byte0 >> 1
0x9ed2000: tst w10, #1           ; 用 bit0 判断长短，不是 bit7
0x9ed2004: csel x10, x12, x11, eq
```

| 情况 | 判断 | 长度 | 数据位置 |
| --- | --- | --- | --- |
| 短串 | `bit0 == 0` | `byte0 >> 1` | `+1` |
| 长串 | `bit0 == 1` | `+8` | `+16` 处的指针 |

标准布局用 `bit7` 判断、`byte0` 直接作长度，套在这份数据上永远解不出来。

### 最大的坑：arm64 TBI 指针标记

游戏堆指针长这样：

```
0xb400007e6804bf80
```

高字节 `0xb4` 是 arm64 的 TBI（Top Byte Ignore）标记位，真实地址是：

```
0xb400007e6804bf80 & 0x00FFFFFFFFFFFFFF = 0x007e6804bf80
```

如果直接拿整个值去做地址范围校验，会判定「越界」，于是**跳过解码**，表现就是「消息列表能读到、条数在涨，但永远拿不到文本」。

必须先掩码再校验、再解引用：

```cpp
constexpr std::uintptr_t kTbiMask = 0x00FFFFFFFFFFFFFFULL;
ptr &= kTbiMask;
```

这是整个项目卡最久的一个点。

### 读内存前必须校验

`/proc/self/maps` 在游戏进程里可读（实测 8081 个可读区间）。解码前先校验 `[addr, addr+len)` 落在某个可读区间内，避免野指针段错误。

注意 maps 要**定期刷新**（本项目 500 ms）。游戏运行中会不断分配新堆页，只读一次会导致新地址全部校验失败。

### 三种取结果的方式对比

| 方式 | 可靠性 | 说明 |
| --- | --- | --- |
| 读 `GuiData` 消息列表 | 高 | 本项目采用；需要正确的结构偏移 + TBI 掩码 |
| hook `GuiData::addMessage` | 中 | 地址定位易偏，且是高频调用，出错会崩游戏 |
| hook `ClientNetworkHandler::handleText` | 中 | 参数是 `(handler, source, packet)` **三个**，写成两个会导致指针错位 |

## 五、并发模型

游戏主线程绝对不能阻塞，否则 ANR 被杀。本项目：

1. HTTP 服务跑在独立线程（`load()` 里起，立即返回）
2. 收到命令请求后入队，返回等待
3. 游戏主线程在 `getLocalPlayer` 的 detour 里取出队列，造包 + 发包（微秒级），立即返回
4. 结果采集在服务线程轮询消息列表，主线程不参与

早期版本在 detour 里 `sleep_for(400ms)` 等反馈，直接导致游戏被杀。

## 六、游戏内 GUI：踩过的坑与最终结论

这一节记录了大量试错。**结论先行：不要自绘 UI。**

### 宿主提供的三套界面能力

| 能力 | 接口 | 说明 |
| --- | --- | --- |
| Mod Menu 模块 | `registerModule(ModuleInfo)` | 启动器菜单里的条目，可开关、可挂配置回调 |
| 原生配置表单 | `setConfigSchemaJson(moduleId, json)` | **15 种原生控件**，由启动器用 Android 原生 View 渲染 |
| 悬浮按钮 | `registerButton(ButtonInfo)` | 启动器渲染、可拖拽、记忆位置 |

### 原生配置表单（推荐）

`pl/ModMenuConfig.hpp` 提供 `ConfigSchemaBuilder`，能生成完整表单描述。启动器侧由
`RuntimeConfigView.java` 用原生 Android 控件渲染（`buildIntSlider`、`buildChoice`、
`buildText`、`buildButton` 等），**自带滚动、触摸反馈、动画**。

支持 15 种控件：

```
Toggle         开关
SliderInt      整数滑块
SliderFloat    浮点滑块
RangeSlider    范围滑块
Choice         单选（Radio / Segmented / Dropdown / Chips）
MultiChoice    多选
ToggleGroup    开关组
OrderedList    可排序列表
Color          颜色选择器
Keybind        按键绑定
Text           单行文本输入（原生 EditText）
MultilineText  多行文本
Button         按钮（点击回调 onConfigChanged）
Info           只读信息
Section        分组标题
```

还有 `visibleWhen` / `enabledWhen` 条件显示、`category` 分类页签、`advanced` 折叠、
`searchable` 搜索、`step` / `minValue` / `maxValue` / `unit` / `placeholder` 完整参数。

**按钮回调**：`Button` 类型的节点点击后，启动器调 `setValue(node.key, node.actionValue)`，
最终触发模块的 `onConfigChanged(moduleId, key, actionValue)`。所以按钮动作要在
`onConfigChanged` 里按 key 分派。

### 自绘 UI 的三次失败

按时间顺序，都试过，都不行：

**1. `submitDrawCommands` 手绘（失败）**

宿主只给 7 种图元：`Text` / `Rect` / `Line` / `RectFilled` / `CircleFilled` /
`TriangleFilled` / `Image`。没有滚动容器、没有输入控件、没有动画系统。
做出来的界面像静态看板，点击响应还要自己算坐标做命中测试。

**2. hook `eglSwapBuffers` 自己写 GL（失败）**

参考 immersive-music 的做法，用 `dlsym` 拿 GL 函数、自己编译着色器画圆角矩形。
方向本身可行（该模组就是这么做的，9000 多行代码），但代价极大且容易与游戏 GL 状态冲突。

**3. 混合方案（失败）**

自绘面板 + 原生表单跳转，结果是两套界面割裂，用户体验更差。

### 关键教训

1. **先查宿主有什么能力，再决定怎么做**。`ModMenuConfig.hpp` 就在 SDK 里，
   一开始没读，导致重复造了三轮轮子。
2. **`RectFilled` 的 `x3` 字段就是圆角半径**，宿主原生支持抗锯齿圆角。
   不知道这个字段时用「三块矩形 + 四个圆」硬拼，接缝处必然有台阶和色差。
3. **宿主会给文字加固定阴影**。深色文字叠在亮色底上会糊成一团，
   所以选中态应该用「深底 + 白字」而不是「亮底 + 深字」。
4. **按钮文字无法运行时修改**：同 ID 重复注册会被拒（`Rejected duplicate Mod Menu button`），
   改文字必须「注销 → 重新注册」。`activeIconData` 只在按下时生效，不能当业务状态用。

### 悬浮按钮无法直达模块配置页

preloader 只提供 `requestOpenMenu()`（打开通用菜单），没有「打开某个模块配置」的接口。
启动器内部的 `ModMenuOverlay.showConfigSection(UnifiedMod)` 是 private 方法且需要
`UnifiedMod` 对象，模组侧拿不到，只能打开菜单列表让用户手动点入。

### 结论

**模组不应该写任何自绘 GUI。** 配置项全部用 `setConfigSchemaJson` 交给启动器渲染，
需要入口就注册一个悬浮按钮调 `requestOpenMenu()`。这样零维护成本，且随启动器主题自动适配。

## 七、在原生模组里实现 MCP

### 为什么能做进模组

MCP 有两种标准传输：stdio 与 Streamable HTTP。模组是进程内 `.so`，没有独立 stdin/stdout，
所以只能用 HTTP。关键在于 2025-06-18 规范里这句话：

> the server **MUST** either return `Content-Type: text/event-stream`, to initiate an SSE stream,
> **or** `Content-Type: application/json`, to return one JSON object.

**直接返回单条 JSON 是合法的**，不需要实现 SSE。这样 C++ 侧只需要：

1. 解析 JSON-RPC 2.0（已有 `nlohmann/json`）
2. 分发 `initialize` / `tools/list` / `tools/call` / `ping`
3. 复用现有 HTTP 服务的 socket 与端口

省掉 SSE 分帧、`event:`/`data:` 编码、连接保持、心跳、断线重传一整套逻辑。

### 必须遵守的三条规范

| 要求 | 实现 |
| --- | --- |
| `MUST validate Origin` 防 DNS rebinding | 头存在且非 localhost/127.0.0.1 时返回 403 |
| GET 不提供 SSE 时返回 405 | `/mcp` 的非 POST 请求返回 405 |
| 不支持的 `MCP-Protocol-Version` 返回 400 | 头存在且不等于 `2025-06-18` 时拒绝 |

`Origin` 校验值得强调：浏览器访问本地服务一定会带这个头，恶意网页可借此做 DNS rebinding
控制本地 MCP 服务。curl 与 Agent 通常不带，所以不影响正常调用。

### 会话管理可以不做

规范里 `Mcp-Session-Id` 是 `MAY`。工具本身无状态，本地单 Agent 场景不需要会话，
省掉会话表与 404 重连逻辑。

### 错误要分两层

这是个容易做错的地方：

| 层 | 例子 | 返回 |
| --- | --- | --- |
| 协议层 | 请求体不是 JSON、方法不存在 | JSON-RPC `error` 对象 |
| 工具层 | 参数缺失、游戏未就绪、命令语法错误 | `result` 里 `isError: true` 或 `ok: false` |

规范明确要求：

> Any errors that originate from the tool SHOULD be reported inside the result object,
> with `isError` set to true, **not** as an MCP protocol-level error response.
> Otherwise, the LLM would not be able to see that an error occurred and self-correct.

如果把工具错误写成 JSON-RPC error，Agent 会以为「调用失败」而不是「命令执行失败」，
看不到游戏原文，也就无法自行修正命令。

### 并发：必须串行化，否则反馈会串号

这是实现时踩到的一个真实缺陷，值得单独记。

游戏把命令反馈写进 `GuiData` 的**全局**消息列表，消息本身**不携带「哪条命令产生的」信息**。
最初的反馈采集方式是「发包前记快照，之后轮询找新增消息」：

```cpp
pending->baseline = readRecentMessages(clientInstance, 8);   // 发包前快照
// 之后：任何不在 baseline 里的消息都当作本次结果
```

单命令下没问题，但两条命令并发时：

```
请求 A: give @s diamond 64   baseline = [老1, 老2]
请求 B: time set day         baseline = [老1, 老2]   ← 同一份基线
主线程执行 A → 产生「给予 凯 钻石 * 64」
主线程执行 B → 产生「将时间设为 1000」
A 先轮询到「给予 凯 钻石 * 64」✓
B 也轮询到「给予 凯 钻石 * 64」✗ 拿到了 A 的结果
```

**修法**：加一把全局锁，同一时刻只允许一个命令处于「已发出、等反馈」状态。

```cpp
std::unique_lock<std::mutex> execLock(gCommandExecMutex);
// ... 入队、等发包、采反馈 ...
```

这样基线比对退化成可靠的单命令配对。代价是并发请求排队，但命令执行本身是毫秒级，可接受。

同时把 HTTP `/command` 与 MCP `run_command` 收敛到同一个 `executeCommand()` 入口，
避免两条路径各自实现一套反馈采集（最初 MCP 那条还用了会清空全局缓冲的
`takeFirstCapturedMessage`，并发下更糟）。

### 批量执行

MCP 的 `run_command` 支持 `commands` 数组，一次请求执行多条并按序返回每条结果。
实现上就是循环调用 `executeCommand()`——因为单次调用内部已串行化，循环天然保证
「第 i 条的结果就是第 i 条的反馈」。

批量不回滚：中途某条失败时前面的已经生效，结果里逐条标明 `ok`。

### 消息历史：为什么要序号 + 异步落盘

命令响应只带「一条」主反馈，但实际使用中会遇到两类拿不到的情况：

1. **脚本产生多条输出**：框架把内容压成一条消息很别扭
2. **异步任务**：命令只返回「已启动」的回执，真正结果在 400ms 超时之后才出现

解法是给每条消息一个全局递增序号，并提供 `GET /messages?since=<seq>&limit=<n>`。
客户端记住返回的 `latestSeq`，下次带它来只取更新的。这样异步结果不靠延长超时去等，
而是「稍后再拉一次」。

存储上有两个硬约束：

**约束一：不能在主线程写文件。** `recordGameMessage` 在 `GuiData::addMessage` 与
`TextPacket::handleText` 的 hook 里被调用，都在游戏主线程。而 `/sdcard` 是 FUSE 挂载，
一次 `fopen`+`fwrite`+`fclose` 可能几十毫秒，直接掉帧甚至 ANR。所以主线程只做
`push_back` 与入队，落盘由独立的 flush 线程每 500ms 批量写。

**约束二：accept 会阻塞。** 服务线程的主循环阻塞在 `accept()` 上，不能在里面插定期任务，
所以落盘必须是独立线程，不能复用服务线程。

最终结构：

| 层 | 容量 | 生命周期 |
| --- | --- | --- |
| 内存环形缓冲 | 5000 条 | 进程内 |
| 待落盘队列 | 5000 条（上限保护） | 到被 flush 为止 |
| 文件 `bedrock-devtool-messages.log` | 仅受磁盘限制 | 每次启动清空 |

`/health` 里加了 `scriptBusy`（有命令在排队或等反馈）与 `latestMessageSeq`，
让客户端能判断「现在发命令会不会排队」以及「消息拉到哪里了」。

### 实测踩坑：试探偏移解出的"垃圾文本"会崩掉整个游戏

**症状**：启动器在 19:39 与 19:41 连续两次闪退，间隔 2 分半。tombstone 里是：

```
signal 6 (SIGABRT)
Abort message: 'terminating due to uncaught exception of type
nlohmann::json_abi_v3_11_3::detail::type_error:
[json.exception.type_error.316] invalid UTF-8 byte at index 472: 0x89'
```

崩溃线程栈里是 `rcb::handleConnection(int)`，也就是模组的 HTTP 连接线程。

**根因不是"游戏里真的来了垃圾消息"，而是解码器把内存当字符串猜错了。**

`GuiData::addMessage` 的 detour 要拿到消息文本，做法是遍历
`+0x08 / +0x20 / +0x40 / +0x58 / 0x70 / 0x88` 六个候选偏移，
「第一个能解出字符串的字段」就当文本。但探到非字符串字段时，
`readLibcxxStringAt` 会把一个 **ART 堆指针**当成 libc++ 短串解码：

```
字段实际内容: 0xb400007d89131b08
LE 字节:      08 1b 13 89 7d 00 00 b4
raw[0] = 0x08 → bit0 == 0 → 短串 → 长度 = 0x08 >> 1 = 4
数据从 raw+1 开始 → 取 4 字节 = 1b 13 89 7d   ← 指针自己的高字节
```

解出来的 `1b 13 89 7d` 正是崩溃里的那段"垃圾"。它进了消息缓冲，
之后 `/messages` 或 MCP `get_messages` 把它塞进 `json` 再 `.dump()`，
nlohmann 校验 UTF-8 时抛 `type_error.316`；`handleConnection` 没有 try/catch，
异常从 `std::thread(...).detach()` 的线程函数逃出去 → `std::terminate()` → SIGABRT。

**复现**：按模组代码重建响应体，非法字节下标 472 与 tombstone 完全一致
（另一份 tombstone 是 index 94，对应更短的消息集）。

**为什么"过滤长度"救不了**：原代码只判 `text.size() >= 2`，
4 字节的指针碎片轻松通过。

**修复（三道，缺一不可）**：

| 层 | 位置 | 做法 |
| --- | --- | --- |
| 入口 | `looksLikeGameText()` | 合法 UTF-8 + 无控制字符（除 `\n` `\t`）+ 长度 ≥ 2；探到指针碎片直接跳过该偏移 |
| 汇聚点 | `recordGameMessage()` | 再校验一次 `isValidUtf8()`，保证缓冲区里永远没有非法字节 |
| 出口 | `safeDump()` | `dump(-1,' ',false,error_handler_t::replace)`，非法字节替换成 `?` 而不是抛异常 |
| 线程 | `handleConnection()` | 整体 try/catch，任何异常只丢一个连接，不 `terminate` |

**教训**：

1. **"能解出字符串"不等于"这是字符串"**。内存探测的返回值必须做语义校验，
   不能只看结构上是否合法。
2. **控制字符是最便宜的判别依据**。指针碎片的 byte0 是长度、后 3 字节来自高位，
   几乎必然带 0x00–0x1F；真实聊天文本只有 `§` 与普通文字。
3. **detached 线程必须自带 catch**。一个线程的异常能带走整个进程，
   而用户看到的只是"启动器闪退"，根本看不出是模组的问题。
4. **序列化要设错误处理策略**。nlohmann 默认 strict 对"脏数据"零容忍，
   在这种从外部内存读文本的场景里必须显式选 `replace`。

### 实测结果（构建 1204-190333）

| 场景 | 结果 |
| --- | --- |
| 单条命令 | ✅ 6–21ms 返回正确反馈 |
| 批量 4 条（含语法错误） | ✅ 逐条对应，错误原文带回 |
| 并发 4 条不同命令 | ✅ 无串号 |
| 同一命令连发 3 次 | ✅ 三次都有反馈（序号基线修复生效） |
| 消息增量拉取 `since=3` | ✅ 只返回 seq > 3 的消息 |
| 异步落盘 | ✅ 文件含 seq / 时间戳 / 文本 |

**`scriptBusy` 很难采样到 true**：单条命令只耗时 6–21ms，而一次 `/health` 采样本身要 0.8ms
外加 curl 启动开销，采样窗口远大于命令窗口。实测单条命令 30 次采样只抓到 2 次 true，
批量 8 条 60 次采样抓到 6 次。功能正常，只是命令太快——需要可靠观测时用批量制造更长窗口，
或改成「最近 N 毫秒内执行过就算 busy」。

### 本项目的工具范围

只做了 `run_command` 与 `get_status`。玩家列表与世界信息**做不了**：

```
5Level            独立 RTTI 字符串 1 处  ✅
13MinecraftGame   1 处                  ✅
10SceneStack      1 处                  ✅
9PlayerList       0 处                  ❌
5World            0 处                  ❌
10LevelData       0 处                  ❌
```

`Level` 类在导出符号表里也没有任何 Player 相关方法。想拿玩家列表只能靠试错探测
vtable 槽位，猜错会崩溃游戏进程，代价过高。需要这类数据时改用 `list` 命令并解析文本。

### 与外部 MCP 进程方案的对比

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 模组内置（本方案） | 零额外进程、零依赖、一个 URL | 模组崩溃会连带游戏；只能用 HTTP |
| 外部 Node 进程 | 崩了不影响游戏；可用 stdio | 用户要装 Node、多配一个服务 |

游戏内的模组本来就是「玩家主动装进来用」的东西，内置方案的体验优势更大。

## 八、符号导出控制

只设 `-fvisibility=hidden` 不够：`std::function` 的模板实例化会导出大量 typeinfo/vtable（实测 21 个多余符号）。

必须加版本脚本精确控制：

```cmake
# cmake/export.map
{ global: PLGetModRegistration; local: *; };

target_link_options(${MOD_LIBRARY_NAME} PRIVATE
    -Wl,--version-script=${CMAKE_CURRENT_LIST_DIR}/cmake/export.map
    -Wl,--exclude-libs,ALL)
```

加上后导出符号从 22 个收敛到 1 个。

## 九、世界管理的可行性（未实现）

调研结论，供后续参考。

| 能力 | 可行性 | 依据 |
| --- | --- | --- |
| 查询世界列表 | ✅ 可行 | 读 `/sdcard/games/com.mojang/minecraftWorlds/`，每个目录有 `level.dat` 与 `levelname.txt`；启动器 `WorldManager.getWorlds()` 用同样方式 |
| 退出世界 | ⚠️ 需逆向 | 游戏库有 `MinecraftGame`（vtable 200 槽）、`SceneStack`（71 槽），但方法名已剥离，要逐槽分析 |
| 进入指定世界 | ⚠️ 风险高 | 需构造世界加载参数，结构未知；失败可能损坏存档 |

游戏库的 RTTI 里**没有** `World` / `LevelData` / `LevelChunk` / `PlayerList` / `StartMenuScreen` 等类，只有 `5Level`（vtable 为空）、`13MinecraftGame`、`10SceneStack`。

## 十、排查方法论

这次绕了很久，教训如下。

### 该做的

1. **先找同类实现**。BedrockTools（MIT）里 `autogg.cpp` 就完整实现了「以玩家身份发消息」，`hiveutils.cpp` 实现了发命令包。先读别人的代码，比自己逆向快得多。
2. **优先 vtable，别推签名**。字节签名跨版本必失效；RTTI + 槽位只要类型名不变就能用。
3. **先做只读观测，再动手改**。hook 一个函数只记录参数、原样放行，确认调用约定后再真正调用。
4. **用真实数据离线验证**。把运行时 dump 出来的字节拿回本地，用 Python 模拟解码逻辑，确认正确后再改代码。
5. **给每次构建唯一标识**。所有包同名同版本时，无法确认用户导入的是哪一版，会浪费大量时间在「改了没生效」上。

### 不该做的

1. **不要靠猜偏移**。`GuiMessage` 的字段偏移、`TextPacket` 的 payload 偏移，都要从反汇编的读写模式推出来。
2. **不要在没有可读性校验时解引用指针**。这会导致游戏闪退，且日志里看不出原因。
3. **不要把"能解出字符串"当成"这是字符串"**。内存探测到的值必须做语义校验
   （合法 UTF-8 + 无控制字符），否则指针碎片会被当成文本，最终在 JSON 序列化时炸掉整个进程。
4. **不要让异常逃出 detached 线程**。`std::thread(...).detach()` 里的未捕获异常直接
   `std::terminate()`，用户只看到"启动器闪退"。每个线程入口都要自带 try/catch。
5. **不要在主线程等待**。
6. **不要在用户游戏里反复试错**。能离线验证的先离线验证。

### 版本适配建议

把类型名、槽位序号、字节签名集中到一个版本适配模块，按游戏版本区间匹配，无匹配时明确拒绝，不要静默回退到错误地址。

## 十一、复现方式

```bash
# 构建
cd levi-mods/remote-command
./scripts/build.sh          # 产出 build/arm64-v8a/remote_command-<版本>.levipack

# 部署：把 .levipack 放到 /sdcard/Download/DSH-Go/，由用户在启动器里导入
# 注意：游戏运行期间不要往该目录写文件，会触发启动器导入页并关掉游戏

# 默认配置：监听 0.0.0.0（局域网可访问）、无 token
cat config/config.json
# {"listenAddress":"0.0.0.0","listenPort":19133,"token":"","commandTimeoutMs":400}

# 调用（token 为空时无需鉴权）
curl -X POST http://127.0.0.1:19133/command \
  -d '{"command":"give @s diamond 64"}'

# 局域网访问（手机 IP 换成实际的）
curl -X POST http://192.168.1.x:19133/command \
  -d '{"command":"time set day"}'

curl http://127.0.0.1:19133/health
```

模组自身日志（proot 可读）：

```
/sdcard/Android/media/org.levimc.launcher/remote-command-bridge.log
```

启动器日志是 logcat-only（TAG `MinecraftLaunchTrace`），proot 内读不到。

## 十二、参考资料

- BedrockTools（MIT）：`/tmp/bt`，`src/modules/player/autogg.cpp`（发聊天消息）、`src/modules/misc/hiveutils.cpp`（发命令包）、`include/bedrocktools/sdk/offsets/Network.hpp`（包结构偏移）
- preloader SDK：`~/gitRepos/preloader-android`
- LeviLauncher：`~/gitRepos/levilauncher-android`，`FileHandler.java` 的 `isValidZipModPackage()`
- 离线分析素材：`/tmp/mcso/libminecraftpe.so`、`/tmp/mcso/text.bin`（`.text` 段，vaddr `0x64c64e0`）、`/tmp/mcso/rodata.bin`（`.rodata` 段，vaddr `0x2311800`）
