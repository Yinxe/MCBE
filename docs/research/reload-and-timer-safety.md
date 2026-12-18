# 脚本重载与定时器安全

> **路径变更说明（2026-12-06）**：仓库已改为 `mods/<mod>/{src,BP,RP}` 布局。本文记录的探针源码与产物路径是实测当时的位置（`probes/ProbeBP/`、`FakePlayerBP/scripts/`），现分别位于 `mods/probe/BP/` 与 `mods/fakeplayer/BP/scripts/`；源码在 `mods/fakeplayer/src/`。实测结论不受影响。


查证时间：2026-12-05。来源：探针行为包 `probes/ProbeBP/` 真机实测，原始数据见 [api-probe-results.md](./api-probe-results.md) 的组 reload 与组 tag-persist。

复现环境：

```
Android + LeviLauncher 1.6.0
游戏 1.26.52.3
世界 qETyt-RjkaY=（独立探针世界）
@minecraft/server 2.11.0-beta（引擎实际提升后）
```

## 结论速查

| 问题 | 答案 |
| --- | --- |
| `/reload` 是否触发 `worldLoad` | **触发** |
| `/reload` 是否触发 `system.beforeEvents.shutdown` | **触发**，早于新会话加载 |
| `shutdown` 能否区分重载与退出世界 | **不能**，两者都触发 |
| `/reload` 后旧 `runInterval` 是否残留 | **不残留**，自动停止 |
| `/reload` 后旧事件订阅是否残留 | **不残留** |
| 定时器句柄跨 reload 是否可复用 | **不可复用**，但也不需要清除 |
| `/reload` 是否清除世界中的实体 | **不清除**，模拟玩家仍在 |
| 退出世界重进后模拟玩家是否存活 | **不存活**，实体消失 |
| `/reload` 能否只重载单个模组 | **不能**，命令不接受参数 |

## 一、`/reload` 的生命周期

一次 `/reload` 的完整事件序列：

```
1. system.beforeEvents.shutdown    <- 旧会话收到关闭通知
2. （旧脚本内存全部释放，定时器与订阅停止）
3. Plugin Discovered [包名]         <- 引擎重新加载脚本模块
4. 模块顶层代码重新执行
5. world.afterEvents.worldLoad     <- 世界加载事件再次触发
```

### 实测证据

七次连续 `/reload` 全部成对出现 `shutdown` 与 `boot`，无一次例外：

```
13:30:36  shutdown      13:30:46  boot
13:38:03  shutdown      13:38:03  boot
13:41:23  shutdown      13:41:23  boot
13:42:31  shutdown      13:42:31  boot
13:47:19  shutdown      13:47:19  boot
13:48:02  shutdown      13:48:07  boot
13:48:58  shutdown      13:48:58  boot
```

`worldLoad` 的独立证据——正式包输出了两次「世界已加载」：

```
13:17:17  FakePlayer 世界已加载    <- 首次进世界
13:19:00  FakePlayer 世界已加载    <- /reload 之后
```

### 为什么 `shutdown` 不能用来判断重载

**退出世界也触发 `shutdown`**。因此收到 `shutdown` 时无法知道接下来是世界关闭还是脚本重载。

判别方法：看 `shutdown` 之后是否**紧跟** `boot`。

- 重载：`shutdown` 后立即（同一秒或几秒内）出现 `boot`
- 退出：`shutdown` 后没有 `boot`，直到下次进入世界

但更稳妥的做法是**不判断**——把初始化写成幂等的，无论哪种情况都正确。

## 二、定时器与订阅在 reload 时自动清理

### 旧定时器不残留

模块顶层用 `system.runInterval` 起一个每 20 刻自增的计数器：

```
reload 前:  ticks=1020  sessionTick=33149
reload 后:  ticks=20    sessionTick=33185     <- 从 20 重新开始
```

若旧定时器残留，日志会出现**两组 ticks 交错**（一组继续累加、一组从 20 开始）。实际只有单条序列，且全程无 `> 1020` 的残留值。

### 句柄值会复用

每次 reload 后输出的 `handle` **恒为 2**：

```
13:22:54  counter-started|handle=2
13:30:46  counter-started|handle=2
13:38:03  counter-started|handle=2
13:41:23  counter-started|handle=2
13:42:31  counter-started|handle=2
13:47:19  counter-started|handle=2
13:48:07  counter-started|handle=2
13:48:58  counter-started|handle=2
```

这说明旧定时器确实被销毁、句柄槽位被回收。若旧的不释放，句柄会递增。

**由此得出一个反直觉的结论**：把句柄存进世界动态属性、下次会话 `clearRun` 旧句柄是**多余且危险**的——句柄已复用，盲目清除可能误杀新定时器。

### 旧事件订阅不残留

订阅 `playerSpawn` 并计数，`/reload` 后旧订阅未再输出任何累加记录。

## 三、四个必须避免的陷阱

### 陷阱一：模块顶层直接执行有副作用的操作

模块顶层代码**每次 reload 都会重新执行**。

```js
// 危险：每次 reload 都清零
world.setDynamicProperty("fp:counter", 0);

// 危险：每次 reload 都多生成一个假人
spawnSimulatedPlayer(location, "bot", GameMode.Survival);
```

**正确做法**：用幂等守卫包住初始化。

```js
let initialized = false;

/**
 * 幂等初始化。
 * @param {string} reason 触发原因，仅用于日志
 */
function init(reason) {
  if (initialized) return;
  initialized = true;
  // 真正的一次性初始化
}

system.run(() => init("module-top"));
world.afterEvents.worldLoad.subscribe(() => {
  system.run(() => init("worldLoad"));
});
```

### 陷阱二：`worldLoad` 会重复触发，恢复逻辑必须幂等

`/reload` 触发 `worldLoad`，退出世界重进也触发。若恢复逻辑不幂等，会重复创建假人。

```js
// 危险：每次 reload 多一批假人
world.afterEvents.worldLoad.subscribe(() => {
  for (const record of registry) spawnSimulatedPlayer(record.location, record.name);
});

// 安全：先检索再决定绑定或重建
world.afterEvents.worldLoad.subscribe(() => {
  system.run(() => restoreAll());
});

/**
 * 恢复全部假人。
 * 每个假人先按身份标签检索，命中则绑定，未命中才重建。
 */
function restoreAll() {
  for (const record of registry.list()) {
    const existing = findByTag(record.fakePlayerId);
    if (existing) bind(record, existing);       // 实体还在，直接复用
    else rebuild(record);                        // 实体已消失，重建
  }
}
```

### 陷阱三：不要假设句柄跨会话有效

```js
// 危险
world.setDynamicProperty("fp:timer", handle);
// reload 后
system.clearRun(world.getDynamicProperty("fp:timer"));   // 多余，且可能误杀新定时器
```

**正确做法**：什么都不做。reload 时旧定时器自动停止。

`clearRun` 只在**同一次会话内主动停止**时才需要，例如关闭心跳：

```js
let heartbeatHandle;

function startHeartbeat() {
  heartbeatHandle = system.runInterval(tick, 200);
}

function stopHeartbeat() {
  if (heartbeatHandle !== undefined) {
    system.clearRun(heartbeatHandle);
    heartbeatHandle = undefined;
  }
}
```

### 陷阱四：定时器回调里不要用缓存的实体引用

reload 后模块变量全部重置。旧引用指向的实体**仍然存在于世界**，但脚本拿不到它了。

```js
// 危险
const bot = spawnedPlayer;                    // 模块级引用
system.runInterval(() => {
  bot.respawn();                              // reload 后引用失效
}, 100);

// 安全：每次重新解析
system.runInterval(() => {
  const bot = findByTag(fakePlayerId);        // 按标签重新查
  if (!bot) return;
  bot.respawn();
}, 100);
```

## 四、重载与重进的行为差异

这是两个**完全不同**的场景，恢复策略不能共用：

| 场景 | 模拟玩家是否存活 | 标签是否保留 | 恢复策略 |
| --- | --- | --- | --- |
| `/reload` | **是**，实体仍在 | **是** | 按身份标签**绑定**已有实体 |
| 退出世界重进 | **否**，实体消失 | 无从验证 | **全部重建**，注册表是唯一依据 |

### 实测证据

`/reload` 场景：

```
生成 fp_probe_persist 并打两个标签
执行 /reload
testfor @a[name="fp_probe_persist"] -> 发现 fp_probe_persist     <- 仍在
tag-persist-check -> tags=fp_probe_marker,fp_probe_id
                     keptMarker=true  keptId=true                <- 标签完整
```

退出重进场景：同一假人在重进后 `testfor` 找不到。

### 关键推论

**`worldLoad` 在两种场景下都会触发，因此不能靠「哪个入口触发」来判断场景。**

正确做法是统一走一条流程：**按身份标签检索 → 命中则绑定，未命中则重建**，靠检索结果分支，不靠入口来源。

```js
/**
 * 恢复单个假人：先探测实体是否存在，再决定绑定还是重建。
 * @param {Record} record 注册表记录
 */
function restore(record) {
  const existing = findByTag(record.fakePlayerId);
  if (existing) {
    bind(record, existing);
  } else {
    rebuild(record);
  }
}
```

## 五、`/reload` 不能只重载单个模组

实测三种写法：

```
reload              -> ok=true，函数和脚本文件已重新加载
reload API 探针      -> 语法错误：意外的「API」
reload @s           -> 语法错误：意外的「@s」
```

**结论**：`/reload` 是全量重载。世界内启用的所有行为包会一起重载，无法只重载某一个。

**影响**：做单包隔离实验时，只能通过世界的包设置禁用其他包，不能靠 `/reload` 参数区分。

## 六、推荐模板

```js
import { system, world } from "@minecraft/server";

/** 是否已初始化，防 reload 后重复执行。 */
let initialized = false;

/** 心跳定时器句柄，仅用于同会话内主动停止。 */
let heartbeatHandle;

/** 事件订阅的退订函数。 */
const unsubscribers = [];

/**
 * 幂等初始化。两个入口共用，重复调用无副作用。
 * @param {string} reason 触发原因，仅用于日志
 */
function init(reason) {
  if (initialized) return;
  initialized = true;

  console.info(`[模组] 初始化，原因=${reason}，tick=${system.currentTick}`);

  subscribeEvents();
  startHeartbeat();
  restoreAll();
}

/** 订阅事件。 */
function subscribeEvents() {
  unsubscribers.push(
    world.afterEvents.entityDie.subscribe(onEntityDie),
    world.afterEvents.playerSpawn.subscribe(onPlayerSpawn),
    world.afterEvents.playerLeave.subscribe(onPlayerLeave),
  );
}

/** 启动心跳。周期放宽，因为事件已覆盖常规状态变化。 */
function startHeartbeat() {
  heartbeatHandle = system.runInterval(() => {
    // 每次重新解析实体，不依赖缓存引用
    const bots = world.getPlayers({ tags: ["fp:fakeplayer"] });
    if (bots.length === 0) return;      // 无假人时零开销
    verifyConsistency(bots);
  }, 200);
}

// 双入口：重载与首次加载都能覆盖
world.afterEvents.worldLoad.subscribe(() => {
  system.run(() => init("worldLoad"));
});

system.run(() => init("module-top"));
```

**要点**：

1. 幂等守卫在**两个入口共用的函数**里，不在入口处
2. 定时器回调每次重新解析实体，不用模块级引用
3. 不需要 `clearRun` 旧句柄
4. 恢复逻辑靠「检索结果」分支，不靠入口来源

## 七、与其他文档的关系

| 文档 | 关系 |
| --- | --- |
| [script-loading.md](./script-loading.md) | 脚本加载时机、为什么必须打包成单文件 |
| [api-probe-results.md](./api-probe-results.md) | 本文所有结论的原始实测数据（组 reload、组 tag-persist） |
| `openspec/changes/add-fakeplayer-manager/design.md` | D9 与 D9b 应用了本文结论 |

## 未测项

| 问题 | 状态 |
| --- | --- |
| `shutdown` 回调内能否安全写世界动态属性 | 未测 |
| `shutdown` 到新会话 `boot` 之间的时间窗口有多长 | 未测（观察到 0–5 秒不等） |
| 标签能否跨「退出世界重进」保留 | 未测——模拟玩家本身不存活，需用非玩家实体测试 |
| 大量定时器（如 10 个以上）在 reload 时的清理耗时 | 未测 |
