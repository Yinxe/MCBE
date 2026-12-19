// ─── 启动对账与关闭清理（application 编排） ───────────────────────
// 这两件事原来直接写在 `main.ts` 里，于是它们**只能靠读源码确认接线**——复审正是这样漏掉
// 了「reconcileTickingAll 从未被调用」。抽成带端口的函数后，顺序与失败隔离都能在 Node 侧断言。
//
// 两条硬约束：
// 1. **顺序**：读记录 → 修正在线标记 → ticking 对账 → 标记初始化完成。顺序反了会在注册表
//    未就绪时判孤儿，一次世界加载就能清空全部 ticking。
// 2. **关闭清理尽力而为**：关闭阶段引擎禁止多数实体操作，失败 MUST NOT 阻断其余动作，
//    MUST NOT 被表述为「已清理」——责任由下次加载的孤儿清理独立兜住。
//
// 对应规格：mockplayer3-ticking-entity「世界关闭移除、世界加载清理孤儿」、
// mockplayer3-chunk-loading「启动时对账而非信任」「关闭时清理窗口残留」。

/** 启动对账端口 */
export interface BootReconcilePorts {
  /** 记录对账（读记录 + 修正在线标记）；返回条数仅供日志 */
  reconcileRecords(): number;
  /** ticking 对账：清孤儿 + 补建；返回计数 */
  reconcileTicking(): { removed: number; spawned: number; deferred: number };
  /** 常加载对账：清孤儿区 + 补通道；返回异常数 */
  reconcileChunkLoad?(): number;
  /** 标记初始化完成（打开孤儿清理闸门） */
  markInitialized(): void;
  log?(line: string): void;
}

/** 启动对账结果 */
export interface BootReconcileResult {
  records: number;
  tickingRemoved: number;
  tickingSpawned: number;
  tickingDeferred: number;
  chunkLoadErrors: number;
  /** 各阶段失败原因（有失败也不阻断后续阶段） */
  failures: string[];
}

/**
 * 执行启动对账。
 *
 * **每个阶段失败都不阻断后续阶段**：ticking 对账抛错时，常加载对账仍要跑；否则一次异常
 * 会让整个加载体系静默不工作。失败原因收集进返回值，由调用方写日志。
 */
export function runBootReconcile(
  ports: BootReconcilePorts,
): BootReconcileResult {
  const result: BootReconcileResult = {
    records: 0,
    tickingRemoved: 0,
    tickingSpawned: 0,
    tickingDeferred: 0,
    chunkLoadErrors: 0,
    failures: [],
  };

  try {
    result.records = ports.reconcileRecords();
  } catch (error) {
    result.failures.push(`记录对账失败：${describe(error)}`);
  }

  try {
    const ticking = ports.reconcileTicking();
    result.tickingRemoved = ticking.removed;
    result.tickingSpawned = ticking.spawned;
    result.tickingDeferred = ticking.deferred;
  } catch (error) {
    result.failures.push(`ticking 对账失败：${describe(error)}`);
  }

  // **无论前面成败都要放行**：标记不放行的话，孤儿清理永远不会执行（这是最常见的事故形态：
  // 对账抛错 → 闸门没开 → 残留永久留在世界里）
  try {
    ports.markInitialized();
  } catch (error) {
    result.failures.push(`初始化放行失败：${describe(error)}`);
  }

  if (ports.reconcileChunkLoad) {
    try {
      result.chunkLoadErrors = ports.reconcileChunkLoad();
    } catch (error) {
      result.failures.push(`常加载对账失败：${describe(error)}`);
    }
  }

  const summary =
    `ticking 对账：清理孤儿 ${result.tickingRemoved} 只，补建 ${result.tickingSpawned} 只，` +
    `延后 ${result.tickingDeferred} 只`;
  ports.log?.(summary);
  for (const failure of result.failures) ports.log?.(failure);

  return result;
}

/** 关闭清理端口 */
export interface ShutdownCleanupPorts {
  /** 枚举全部 ticking 的实体句柄 */
  listTicking(): unknown[];
  /** 移除一只 ticking */
  removeTicking(entity: unknown): { ok: boolean; reason: string };
  /** 枚举本模组的常加载区标识 */
  listAreas(): string[];
  /** 按标识删区 */
  removeArea(id: string): { ok: boolean; reason: string };
  /** 撤销排队中的播种 */
  clearQueue(): void;
  log?(line: string): void;
  warn?(line: string): void;
}

/** 关闭清理结果（**只是尝试结果，不是「已清理」的承诺**） */
export interface ShutdownCleanupResult {
  tickingAttempted: number;
  tickingRemoved: number;
  areasAttempted: number;
  areasRemoved: number;
  failures: string[];
}

/**
 * 执行关闭前的尽力清理。
 *
 * **三块各自 try/catch**：ticking 移除失败不该拦住删区，反之亦然。任何失败只记录，
 * 绝不向上抛——关闭流程被打断比残留更难收拾。
 */
export function runShutdownCleanup(
  ports: ShutdownCleanupPorts,
): ShutdownCleanupResult {
  const result: ShutdownCleanupResult = {
    tickingAttempted: 0,
    tickingRemoved: 0,
    areasAttempted: 0,
    areasRemoved: 0,
    failures: [],
  };

  try {
    for (const entity of ports.listTicking()) {
      result.tickingAttempted += 1;
      const removed = ports.removeTicking(entity);
      if (removed.ok) result.tickingRemoved += 1;
      else result.failures.push(`移除 ticking 失败：${removed.reason}`);
    }
  } catch (error) {
    result.failures.push(`枚举 ticking 失败：${describe(error)}`);
  }

  // 播种队列与区只碰管理器与内存，不碰实体——关闭阶段实体操作会抛错
  try {
    ports.clearQueue();
  } catch (error) {
    result.failures.push(`撤销播种队列失败：${describe(error)}`);
  }

  try {
    for (const id of ports.listAreas()) {
      result.areasAttempted += 1;
      const removed = ports.removeArea(id);
      if (removed.ok) result.areasRemoved += 1;
      else result.failures.push(`删除常加载区失败 ${id}：${removed.reason}`);
    }
  } catch (error) {
    result.failures.push(`枚举常加载区失败：${describe(error)}`);
  }

  if (result.tickingRemoved > 0)
    ports.log?.(`关闭清理 ticking ${result.tickingRemoved} 只`);
  if (result.areasRemoved > 0)
    ports.log?.(`关闭清理常加载区 ${result.areasRemoved} 个`);
  // **失败如实记录，不写成「已清理」**：残留由下次加载的孤儿清理兜住
  if (result.failures.length > 0 && result.failures[0] !== undefined) {
    ports.warn?.(
      `关闭清理未完成（由下次加载的孤儿清理兜住）：${result.failures.join("；")}`,
    );
  }

  return result;
}

/** 单行化异常描述 */
function describe(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return text.replace(/[\r\n|]+/g, " ");
}
