// ─── 播种串行队列 ──────────────────────────────────────────────────
// 需要临时申请常加载区的加载方式（继承层的「建区→等就绪→卸载」）MUST 经本队列串行执行，
// 并发度 MUST 为 1：建区是异步的且消耗管理器额度，并发建区会互相挤占；而串行还让
// 「一次卡死拖垮全部」成为必须显式兜底的风险（靠建区超时上限）。
//
// **不依赖临时区的加载方式 MUST NOT 进本队列**：`weak` 的加载中心设置、`none` 的释放
// 都不申请区块，排队只会让玩家看到「档位已保存但行为延迟」。
//
// 队列本身零游戏依赖：执行体与档位查询都由装配期注入，于是「取出时复核档位」「单任务
// 失败不阻塞」这类分支能在 Node 侧直接验证。
//
// 对应规格：mockplayer3-chunk-loading「辅助区的申请与释放串行执行」「播种队列的请求生命周期」。

import type { Point } from "../domain/Location";
import { CHUNK_LOAD_MODE } from "../domain/ChunkLoad";
import type { SeedResult } from "./ChunkLoad";

/** 一次播种请求 */
export interface SeedRequest {
  botId: number;
  name: string;
  dimensionId: string;
  /** 播种中心（假人实际位置） */
  center: Point;
}

/** 队列的装配面 */
export interface SeedQueuePorts {
  /** 读记录当前档位（取出时复核用） */
  modeOf(botId: number): string;
  /**
   * 取该身份**当前**的播种请求（取出时重读）。
   *
   * 参考实现不靠入队时快照：排队期间假人可能移动，取出时重读记录才能播在最新位置。
   * 返回 undefined 表示记录已不存在（假人已被销毁）。
   */
  latestRequest(botId: number): SeedRequest | undefined;
  /** 真正执行一次播种 */
  execute(request: SeedRequest): Promise<SeedResult>;
  /** 任务结束回执（成功失败都调；用于日志与通知） */
  onSettled?(
    request: SeedRequest,
    result: SeedResult | { ok: false; reason: string; skipped: true },
  ): void;
}

/** 缺省端口：未装配时队列空转，不抛错（engine 不 import application） */
const EMPTY_RESULT: SeedResult = {
  ok: false,
  areaId: "",
  reason: "队列未装配",
  waitedTicks: 0,
  timedOut: false,
};

let ports: SeedQueuePorts = {
  modeOf: () => CHUNK_LOAD_MODE.NONE,
  latestRequest: () => undefined,
  execute: async () => EMPTY_RESULT,
};

/** 装配期注册（Composition 唯一调用点；测试注入替身） */
export function setSeedQueuePorts(next: Partial<SeedQueuePorts>): void {
  ports = { ...ports, ...next };
}

/** 待执行请求：按 botId 去重（同一身份同时只排一个，避免连续移动排出一串） */
const pending = new Map<number, SeedRequest>();

/** 是否已有执行中的轮次 */
let running = false;

/**
 * 任务间最小间隔（刻）：让卸载与下一次建区不在同一刻争额度
 */
const SEED_GAP_TICKS = 1;

/**
 * 入队一次播种。
 *
 * **同一身份已有待执行请求时不重复排**：连续跨区块移动会触发多次「安排重播种」，
 * 排一串只会让同一位置被播多次；到期的那个任务会用最新记录播种。
 */
export function enqueueSeed(request: SeedRequest): void {
  // **同一身份已在队列时不重复排**（参考原文：`seedQueue.some(...)` 命中即跳过）。
  // 位置的新鲜度由「取出时重读记录」保证，不靠入队时覆盖。
  if (pending.has(request.botId)) return;
  pending.set(request.botId, { ...request });
  if (!running) {
    running = true;
    void startSoon();
  }
}

/** 队列是否正在执行（诊断与测试用） */
export function isSeedQueueBusy(): boolean {
  return running;
}

/** 立即进入执行循环（参考实现同样无延迟：并发度由互斥保证） */
async function startSoon(): Promise<void> {
  try {
    await runLoop();
  } finally {
    running = false;
    // 竞态兜底：清理期间又入队了
    if (pending.size > 0) {
      running = true;
      void startSoon();
    }
  }
}

/**
 * 撤销某身份待执行的播种。
 *
 * 生命周期出口（下线 / 销毁 / 档位改为不需要继承层）MUST 调用本函数：身份已释放后
 * 再为它建区，会在释放之后又把继承层建回来。
 */
export function dequeueSeed(botId: number): boolean {
  return pending.delete(botId);
}

/** 当前排队数（诊断用） */
export function seedQueueLength(): number {
  return pending.size;
}

/** 清空队列（关闭 / 测试收尾用） */
export function clearSeedQueue(): void {
  pending.clear();
}

/** 串行执行直到队列空（`running` 由 startSoon 持有） */
async function runLoop(): Promise<void> {
  {
    while (pending.size > 0) {
      // 取最早入队的一项（Map 保持插入序）
      const [botId, request] = pending.entries().next().value as [
        number,
        SeedRequest,
      ];
      pending.delete(botId);

      // **取出时重读**：假人可能已移动（播在最新位置）、档位可能已改、记录可能已删
      const latest = ports.latestRequest(botId);
      if (!latest || ports.modeOf(botId) !== CHUNK_LOAD_MODE.INHERIT57) {
        ports.onSettled?.(request, {
          ok: false,
          reason: "记录已删除或档位已不再是继承 57 区块",
          skipped: true,
        });
        continue;
      }

      let result: SeedResult | { ok: false; reason: string; skipped: true };
      try {
        result = await ports.execute(latest);
      } catch (error) {
        // **单任务失败不阻塞队列**：后续请求照常执行
        result = {
          ok: false,
          reason: `播种抛错：${error instanceof Error ? error.message : String(error)}`,
          skipped: true,
        };
      }

      try {
        ports.onSettled?.(latest, result);
      } catch {
        // 回执异常不影响队列
      }

      // 卸载与下一次建区之间隔一刻，避免同刻争用管理器额度
      // 参考实现无任何间隔：并发度由互斥保证，区在单个任务内建好并释放
    }
  }
}
