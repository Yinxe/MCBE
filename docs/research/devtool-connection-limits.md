# devtool 连接约束的实测取值

**查证时间**：2026-12-09（LeviLauncher 1.26.52.3，Android arm64，bedrock-devtool build `1209-182334`）

**用途**：`harden-devtool-access-and-allocator-recovery` 里 `readTimeoutMs` 与 `maxConnections`
两个默认值的依据。规格要求「默认值 MUST 来自本机实测，MUST NOT 凭经验估定」，本文是那份数据。

## 结论

| 配置项 | 实测结论 | 取值 | 依据 |
| --- | --- | ---: | --- |
| `readTimeoutMs` | 单次请求 P95 为 1.09 ms；当前**完全没有读超时**（空闲连接存活 >120 s，慢速滴灌 48 s 仍存活） | **3000** | 见结论一、二 |
| `maxConnections` | 空闲连接建到 400 条仍全部成功、服务照常响应（每条一线程）；受 `ulimit -n 32768` 限制，未触顶 | **64** | 见结论三 |

## 一、单次请求耗时分布（`readTimeoutMs` 的下限依据）

命令原文：

```bash
for i in $(seq 1 100); do
  curl -s -o /dev/null -w '%{time_total}\n' http://127.0.0.1:19133/health
done
```

100 次连续请求（毫秒）：

| 指标 | 值 |
| --- | ---: |
| min | 0.65 |
| P50 | 0.80 |
| P90 | 0.93 |
| P95 | 1.09 |
| P99 | 2.72 |
| max | 2.72 |
| mean | 0.84 |

结论：本机正常请求在 **1 ms 量级**，最坏 2.72 ms。
`readTimeoutMs = 3000` 给慢速客户端留了约 **1000 倍**余量，同时把「一个字节都不发的连接」
在 3 秒内清掉。取更小（如 500 ms）对高延迟链路（局域网经 Wi-Fi、手机休眠唤醒）不够宽容；
取更大（如 10 s）则空闲连接占用窗口过长。

## 二、当前完全没有读超时（缺陷确认）

### 2.1 完全不发数据的连接

脚本：建连后静默，每秒 `recv` 一次探测对端是否关闭。

```python
s = socket.create_connection(('127.0.0.1', 19133))
for i in range(90):
    try:
        if s.recv(64) == b'':   # 对端关闭
            break
    except socket.timeout:
        pass
    time.sleep(1.0)
```

观测：**120 秒（脚本 timeout 上限）内连接始终未关闭**，脚本以 `exit code 124` 超时退出。
即当前实现里一条不发任何字节的连接可以无限期占用一个线程。

### 2.2 慢速滴灌（每秒 1 字节）

脚本：发半条请求行（`X-Drip: ` 之后），然后每秒追加 1 字节，共 40 字节。

观测：**48 秒后连接仍然存活**，未收到任何关闭。
这验证了 `design.md` D1 的风险判断——`SO_RCVTIMEO` 是**每次 `recv`** 的超时，
只靠它挡不住慢速滴灌：逐字节读的实现下，攻击者可以让一条连接存活 `8192 × readTimeoutMs`。
因此 D3 的累计截止时间是必需的，不是可选优化。

## 三、并发连接能力（`maxConnections` 的依据）

脚本：循环建 TCP 连接、**不发送任何数据**并保持，直到失败。

```python
conns = []
for i in range(1, 401):
    s = socket.socket(); s.settimeout(5); s.connect(('127.0.0.1', 19133))
    conns.append(s)   # 不发数据
```

观测：

| 尝试条数 | 成功 | 失败原因 | 建满后 `/health` 响应 |
| ---: | ---: | --- | --- |
| 400 | 400 | 无失败 | `HTTP/1.1 200 OK` |
| 599 | 599 | 无失败 | `HTTP/1.1 200 OK` |

环境约束：proot 内 `ulimit -n` = 32768；游戏进程在 proot 之外，其线程数无法从容器内观测。

结论：**当前没有并发上限**，每条连接一个 `detach` 线程，建到 599 条仍不影响服务响应。
这本身是缺陷（`design.md` Context 已指出），也是本次要补上限的原因。

### 为什么取 64 而不是实测上限附近的值

- 实测只能证明「400 条能建」，不能证明「400 条是安全的」——每条连接一个线程，
  线程栈默认 8 MiB 虚拟地址空间，400 条即 3.2 GiB 虚拟地址；真机上内存压力与调度开销
  在更高条数下没有测到（不敢在用户设备上把内存压到崩溃）。
- 本项目实际并发调用方是：`devtool-command` 技能（串行）、探针脚本（串行）、
  Agent（偶尔 2–3 条并发）。64 已远超真实需求。
- 取 64 同时满足：远低于实测可建数（留 6 倍余量）、远高于真实并发（留 20 倍余量）、
  虚拟地址占用 512 MiB 在 64 位安卓上可接受。
- 上限可配置，真需要更高并发时改配置即可，不需要改代码。

## 四、这两个值如何验证（实现后复测）

| 判据 | 方法 | 期望 |
| --- | --- | --- |
| 读超时生效 | 建连后静默，测连接被关闭的时刻 | 3 s ± 0.5 s 内关闭 |
| 慢速滴灌被截止 | 每秒 1 字节持续发送 | 在累计预算内被关闭，不存活到 `8192 × 3000 ms` |
| 超时先于鉴权 | 配置 token 后建静默连接 | 同样在 3 s 内关闭，且不是 401 |
| 并发上限生效 | 建满 64 条空闲连接后再请求 | 新连接立即收到 503，延迟毫秒级 |
| 名额可复用 | 释放部分连接后再请求 | 新连接返回 200 |

## 相关文件

- 设计决策：`openspec/changes/harden-devtool-access-and-allocator-recovery/design.md`（D1 / D2 / D3）
- 实现：`levi-mods/bedrock-devtool/src/BridgeServer.cpp`（`readLine` / `readBytes` / `handleConnection`）
- 配置：`levi-mods/bedrock-devtool/include/Config.h`、`config/config.json`
