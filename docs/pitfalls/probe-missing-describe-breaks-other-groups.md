# 一个组缺 describe 声明，让**别的组**的用例静默失效

**记录时间**：2026-12-08。**触发版本**：探针包 `0.4.0`（build `1206-145657`）。

## 症状

新增探针用例 `chunklife:clear-to-undefined`，源码、构建产物、安装到游戏的包里
**三处都能 grep 到**这个字符串，但跑起来是：

```
FP_PROBE|chunklife|begin|filter=clear-to-undefined|desc=chunklife 组：常加载六个阻塞项
FP_PROBE|chunklife|no-case|filter=clear-to-undefined|registered=17
FP_PROBE|chunklife|end|ok=1
```

`registered=17` 说明组注册了、其他用例都在，只有新加的那条不在。

## 误判过程

按「改了代码但没生效」的常规清单逐项排除，每一项都过了：

| 排查 | 结果 |
| --- | --- |
| 源码有吗 | 有（`migrate.js` 3 处） |
| 构建产物有吗 | 有（`BP/scripts/main.js` 3 处） |
| 同步到游戏了吗 | 有（安装目录的 `main.js` 3 处） |
| reload 了吗 | 做了 |
| 筛选词拼对了吗 | 对，与源码里的模板字符串一致 |
| 是不是被 600 行上限拦了 | 没有，437 行 |

于是怀疑「reload 没真正重载」。这个方向是**错的**——日志里其实已经有答案：

```
20:07:15[Scripting][error]-[API 探针] Error: 用例所属分组未声明：chunkpair:other-bot-anchor -> chunkpair    at it (main.js:828)
20:07:15[Scripting][error]-Plugin [API 探针 - 0.4.0] - [main.js] ran with error: [Error: 用例所属分组未声明...]
```

## 真因

同一批改动里新建了 `chunkpair` 组，写了 `observe("chunkpair:other-bot-anchor", ...)`
但**漏了 `describe("chunkpair", {...})`**。

`observe` 在**模块求值阶段**向注册表登记用例，注册表会校验「该分组是否已声明」。
校验失败抛异常 → **整个 `main.js` 的求值中断** → 排在它后面求值的模块（包括
`chunklife/migrate.js`）根本没执行 → 那条用例从未注册。

所以 `registered=17` 是**旧的一批**，新加的这条（以及 chunkpair 自己）都缺席。
一条声明缺失，代价是**两组**都失效。

## 教训

**一、探针包的模块求值是「全有或全无」。** 任何一个组的声明错误都会让整包加载失败，
但表现是**其他组**的用例 `no-case`。看到 `no-case` 时第一反应不该是「筛选词错了」，
而是**先 grep 日志里的 `[error]`**——探针注册期的异常只有那一行，而且不在 `FP_PROBE`
前缀里，很容易被 `grep FP_PROBE` 漏掉。

**二、`no-case` 加 `registered=N` 是个有用的信号**：`registered` 大于 0 说明组本身
健康，问题在「这条用例没进注册表」，方向直接指向注册期而非筛选期。

**三、新增组时把 `describe` 写在文件顶部、所有 `observe` 之前**，并加注释说明原因。
`chunkpair.js` 现在就是这么写的。

## 复现与验证

```bash
# 错误形态：注释掉 describe，保留 observe
pnpm run sync:probe
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"reload"}'
curl -s -X POST http://127.0.0.1:19133/command -d '{"command":"scriptevent fp:probe chunklife:clear-to-undefined"}'

# 日志里两件事同时出现：
#   FP_PROBE|chunklife|no-case|...|registered=17
#   [Scripting][error]-[API 探针] Error: 用例所属分组未声明：chunkpair:... 
```

修法就是补上 `describe`。**没有静态检查能抓这个**：`describe` 是运行时注册，
漏写不违反类型、不影响 import、不触发 biome——只能靠真机日志发现。

## 相关

- [probe-group-missing-definegroup.md](./probe-group-missing-definegroup.md)：
  另一个方向的同类坑——`describe` 写了但漏 `defineGroup`，症状是组 `not-found`。
  两者合起来是「新组要注册两次」：`describe`（声明分组 + 登记用例）与
  `defineGroup`（登记执行函数），缺哪个都有对应症状，**且都不报编译错**。
