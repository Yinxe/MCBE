// ─── 传送窗口登记 ─────────────────────────────────────────────────
// 「已解体但还没传送完」这个状态在实体上没有可读标记——ticking 确实不在座位上，但那与
// 「合体丢失」无法区分。若不显式登记，心跳的「未合体就补合体」分支会在传送途中把 ticking
// 抢着合回去，导致传送失败。
//
// 窗口在三步传送内闭合：登记即入、结束即出；生命周期出口（移除 ticking）兜底删除，
// 防止异常路径留下永久窗口（那会让该假人的 ticking 永远不再被对账）。
//
// 对应规格：mockplayer3-ticking-body「传送窗口内心跳不得介入」。

const windows = new Map<number, number>();

/**
 * 窗口存活上限（刻）。
 *
 * **没有超时的窗口就是整轮锁死**：窗口只在对账整轮跳过期间持有，而清窗口的
 * `finally` 依赖推迟回调真的跑到。游戏暂停、异常路径、被中断的传送都可能让它
 * 永远留着——此后该假人的 ticking 对账全部跳过，表现为「TK 莫名不补、也不报错」。
 *
 * 取 200 刻（10 秒）：三步传送的检查点合计 35 刻，留出 5 倍余量。
 */
const WINDOW_TTL_TICKS = 200;

/** 由谁推进刻数：装配期注入（引擎 `system.currentTick`），未注入时不过期 */
let clockNow: (() => number) | undefined;

/** 装配期注入时钟（Composition 唯一调用点） */
export function setTeleportWindowClock(now: () => number): void {
  clockNow = now;
}

/** 登记进入传送窗口 */
export function enterTeleportWindow(botId: number): void {
  windows.set(botId, clockNow?.() ?? 0);
}

/** 离开传送窗口（幂等） */
export function exitTeleportWindow(botId: number): void {
  windows.delete(botId);
}

/** 是否处于传送窗口（超时的窗口视为已关闭，并顺手清掉） */
export function isInTeleportWindow(botId: number): boolean {
  const since = windows.get(botId);
  if (since === undefined) return false;

  const now = clockNow?.();
  if (now === undefined) return true;

  if (now - since > WINDOW_TTL_TICKS) {
    windows.delete(botId);
    console.warn(
      `[mockplayer3] 传送窗口超过 ${WINDOW_TTL_TICKS} 刻未闭合，已强制关闭 bot=${botId}（否则对账会整轮锁死）`,
    );
    return false;
  }
  return true;
}

/** 清空（测试收尾/关闭时用） */
export function clearTeleportWindows(): void {
  windows.clear();
}
