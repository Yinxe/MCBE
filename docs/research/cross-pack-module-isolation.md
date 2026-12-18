# 跨包模块实例与内存隔离

> 查证时间：2026-12-07。来源：探针组 `domainevent:cross-pack` 真机实测（游戏 1.26.52.3，
> `@minecraft/server` 2.5.0-beta.1.21.130-stable，FakePlayer v0.5.4 + ProbeBP 同时启用）。

## 结论速查

| 问题 | 答案 |
| --- | --- |
| 两个行为包能否共享同一个 JS 模块实例 | **不能** |
| 包 A 的模块级变量，包 B 能看到吗 | **不能** |
| 包 A 声明的「全局」注册表，包 B 能查到吗 | **不能** |
| 包 A 与包 B 声明同名「全局」事件会冲突吗 | **不会**，各存各的 |
| 包 A 派发的事件，包 B 的订阅者能收到吗 | **不能** |
| 能否用 `globalThis` 跨包共享 | **未验证**，见下 |

**一句话**：每个行为包是一个**独立的脚本运行时实例**。任何「模块级单例」的作用域
都止于本包产物内部。

## 实测方法

探针组 `mods/probe/src/groups/domainevent/`，一条用例三条观测：

```js
// 观测 1：fakeplayer 包声明过的领域事件，在 probe 的注册表里能否查到
const spawn = getEvent("fakeplayer:spawn");

// 观测 2：probe 自己声明同名事件，看是否与 fakeplayer 的冲突
//   共享注册表 → 抛「已被声明」；独立注册表 → 声明成功
try {
  defineEvent("fakeplayer:spawn", { payload: SpawnPayload });
} catch (error) {
  defineConflict = error.message;
}
```

复现：

```bash
pnpm run sync:probe      # 两个包同时启用
# 游戏内
/scriptevent fp:probe domainevent
grep 'domainevent:cross-pack' <实时日志>
```

## 实测输出

```
FP_TEST|run=1796632318520|case=domainevent:cross-pack|kind=observe|
  registrySeesFakeplayerSpawn=no|
  registrySeesFakeplayerDie=no|
  defineConflict=no|
  localEventCreated=yes
```

逐条判读：

- `registrySeesFakeplayerSpawn=no` / `registrySeesFakeplayerDie=no`
  → probe 的注册表里**没有** fakeplayer 声明的事件。若共享，这两项应为 `yes`。
- `defineConflict=no`
  → probe 再次声明 `fakeplayer:spawn` **没有**触发「已被声明」错误。
  这是最强证据：若两包共享一张 `Map`，第二次声明必然抛错。
- `localEventCreated=yes`
  → probe 拿到的是自己那份独立的事件对象。

## 为什么是这样

每个 mod 的源码被 rollup **内联**成单个 `BP/scripts/main.js`
（见 [script-loading.md](./script-loading.md) 的「必须打包」一节）。内联意味着
`packages/domain-events/src/*.js` 的代码**在两个产物里各有一份拷贝**：

```
FakePlayerBP/scripts/main.js  ── 内联了一份 domain-events（注册表 A）
ProbeBP/scripts/main.js       ── 内联了另一份 domain-events（注册表 B）
```

两份拷贝在两个独立的模块求值上下文里执行，各自产生一个模块级 `Map`。
**这不是 bug，是内联的必然结果**——也正是「重载后模块状态干净释放」这一既有结论
（见 [reload-and-timer-safety.md](./reload-and-timer-safety.md)）的前提。

## 设计影响

1. **MUST NOT 承诺跨包事件订阅**。任何「A 包派发、B 包订阅」的设计在这个引擎上
   都不成立，除非改用非模块级通道。
2. **「全局注册表」只能描述为「本产物内全局」**。写文档与注释时不能用
   「全局」二字暗示跨包可见。
3. **跨包观测的正确做法**：让生产者把结果写进**真正共享的介质**，消费者读那个介质。
   **世界动态属性不是共享介质**——它按包 UUID 隔离（2026-12-07 追加实测，见下），
   探针包读不到正式包写的键。当前可用的跨包介质是日志
   （`console.info` → 实时日志文件，两个包写同一个文件）、记分板、实体标签。
   **事件总线本身不能当跨包介质。**
4. **探针包要观测正式包的内部状态**，只能走 3 里的介质，不能 import 正式包的模块，
   也不能读它写的动态属性。

## 追加实测：动态属性按包 UUID 隔离

> 2026-12-07 追加。来源：临时探针组 `dpcheck`（用后已删除）在 ProbeBP 内调用
> `world.getDynamicPropertyIds()`。

同一世界、同一时刻，正式包（FakePlayerBP）已写入索引键 `fp:__index` 与 3 条假人记录，
探针包读到的是：

```
total=205 | hasIndex=false | recordLike=0
sample=fp:__probe_worldload_cmd,fp_probe_dp_171,fp_probe_dp_10,...
```

判读：

- `total=205` 说明探针**能**看到动态属性，但看到的全是**它自己写的**键
  （`fp_probe_dp_*` 是既有探针组的写入）。
- `hasIndex=false`：正式包的索引键不存在于探针视图。
- `recordLike=0`：正式包的 `fp:fp_<id>:record` 记录键一条也看不到。

**结论**：动态属性的作用域同样是**每包独立**，与模块实例的隔离一致。
`world.getDynamicProperty` / `getDynamicPropertyIds` 只暴露当前包自己写入的键。

**设计影响**：

- MUST NOT 把世界动态属性当作跨包通信或跨包观测的通道。
- 两个包之间的数据交换只能走**真正全局**的介质：日志文件、记分板、实体标签。
- 「探针读正式包的动态属性」这条路走不通，探针要观测正式包只能读日志。

## 未验证：`globalThis` 能否跨包共享

本次未测。理论上若两个包共享同一个 V8 上下文，`globalThis` 会是同一个对象，
届时可以用 `globalThis.__registry ??= new Map()` 实现跨包单例。

**但即使可行也不建议**，理由：

- `/reload` 时旧包的 `globalThis` 属性**不一定**被清理，会残留指向旧模块的闭包，
  产生「幽灵订阅」（新产物派发时调到旧代码）。
- 谁先加载谁初始化会产生竞态，两个包的加载顺序不受控。

若将来确有跨包通信需求，优先评估**世界动态属性 + 轮询**，而不是共享内存。

## 相关

- 打包与内联：[script-loading.md](./script-loading.md)
- 重载时模块状态的释放：[reload-and-timer-safety.md](./reload-and-timer-safety.md)
- 本次实测所属变更：`openspec/changes/add-domain-event-core/`（design 的 D13）
