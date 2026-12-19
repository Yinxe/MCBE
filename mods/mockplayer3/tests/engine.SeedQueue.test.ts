// ─── 播种串行队列测试 ─────────────────────────────────────────────
// 队列的四个硬约束各一条用例：并发度 1、取出时复核档位、单任务失败不阻塞、
// 身份释放即撤销。它们都是「只在特定操作序列下出现」的缺陷，必须在 Node 侧锁死。
import "./stubs/MinecraftRuntime"; // 必须首行：@minecraft/* 只发 d.ts

import test from "node:test";
import assert from "node:assert/strict";

import {
  clearSeedQueue,
  dequeueSeed,
  enqueueSeed,
  isSeedQueueBusy,
  seedQueueLength,
  setSeedQueuePorts,
} from "../scripts/engine/SeedQueue";
import type { SeedRequest } from "../scripts/engine/SeedQueue";
import { CHUNK_LOAD_MODE } from "../scripts/domain/ChunkLoad";

const OVERWORLD = "minecraft:overworld";

function request(botId: number): SeedRequest {
  return {
    botId,
    name: `sim-${botId}`,
    dimensionId: OVERWORLD,
    center: { x: botId, y: 64, z: botId, dimensionId: OVERWORLD },
  };
}

/** 等队列空闲：排队为空且没有执行中的轮次 */
async function drain(): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if (seedQueueLength() === 0 && !isSeedQueueBusy() && !running) return;
  }
}

// 队列内部 running 标志不可见；用「执行记录是否还在增长」判断是否空闲
let running = false;

function install(
  modeOf: (botId: number) => string,
  execute: (req: SeedRequest) => Promise<never> | Promise<unknown>,
  latest?: (botId: number) => SeedRequest | undefined,
) {
  const seen: number[] = [];
  const settled: Array<{ botId: number; ok: boolean; reason?: string }> = [];

  setSeedQueuePorts({
    modeOf,
    execute: (async (req: SeedRequest) => {
      running = true;
      seen.push(req.botId);
      try {
        return await execute(req);
      } finally {
        running = false;
      }
    }) as never,
    // 参考语义：取出时重读最新记录（位置的新鲜度来自这里）
    latestRequest: (botId: number) => (latest ? latest(botId) : request(botId)),
    onSettled: (req, result) => {
      settled.push({
        botId: req.botId,
        ok: ("ok" in result ? result.ok : false) as boolean,
        reason: (result as { reason?: string }).reason,
      });
    },
  });

  return { seen, settled };
}

test("串行执行：三个请求按入队顺序逐个跑完", async () => {
  clearSeedQueue();
  const { seen } = install(
    () => CHUNK_LOAD_MODE.INHERIT57,
    async () => ({
      ok: true,
      areaId: "",
      reason: "",
      waitedTicks: 0,
      timedOut: false,
    }),
  );

  enqueueSeed(request(1));
  enqueueSeed(request(2));
  enqueueSeed(request(3));
  await drain();

  assert.deepEqual(seen, [1, 2, 3], "必须按入队顺序串行，不得并发乱序");
  assert.equal(seedQueueLength(), 0);
});

test("同一身份重复入队只执行一次，取出时重读最新位置", async () => {
  clearSeedQueue();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const centers: Array<{ x: number; z: number }> = [];

  const { seen } = install(
    () => CHUNK_LOAD_MODE.INHERIT57,
    async (req) => {
      if (req.botId === 1) await gate;
      else centers.push({ x: req.center.x, z: req.center.z });
      return {
        ok: true,
        areaId: "",
        reason: "",
        waitedTicks: 0,
        timedOut: false,
      };
    },
    (botId) =>
      botId === 5
        ? {
            ...request(5),
            center: { x: 100, y: 64, z: 100, dimensionId: OVERWORLD },
          }
        : request(botId),
  );

  enqueueSeed(request(1)); // 占住执行位，后续入队停在队列里
  enqueueSeed(request(5));
  enqueueSeed({
    ...request(5),
    center: { x: 0, y: 64, z: 0, dimensionId: OVERWORLD },
  });
  release?.();
  await drain();

  assert.deepEqual(seen, [1, 5], "同一身份同时只排一个：第二次入队必须被跳过");
  assert.deepEqual(
    centers,
    [{ x: 100, z: 100 }],
    "取出时重读记录，用最新位置播种",
  );
});

test("取出时复核档位：排队期间档位改掉的任务被跳过，不建区", async () => {
  clearSeedQueue();
  const { seen, settled } = install(
    (botId) => (botId === 9 ? CHUNK_LOAD_MODE.WEAK : CHUNK_LOAD_MODE.INHERIT57),
    async () => ({
      ok: true,
      areaId: "",
      reason: "",
      waitedTicks: 0,
      timedOut: false,
    }),
  );

  enqueueSeed(request(9));
  await drain();

  assert.deepEqual(seen, [], "档位已不是继承 57，必须跳过执行");
  assert.equal(settled.length, 1);
  assert.match(settled[0]!.reason!, /记录已删除或档位已不再是继承 57/);
});

test("单任务失败不阻塞队列：后面的请求照常执行", async () => {
  clearSeedQueue();
  const { seen } = install(
    () => CHUNK_LOAD_MODE.INHERIT57,
    async (req) => {
      if (req.botId === 2) throw new Error("建区超时");
      return {
        ok: true,
        areaId: "",
        reason: "",
        waitedTicks: 0,
        timedOut: false,
      };
    },
  );

  enqueueSeed(request(1));
  enqueueSeed(request(2));
  enqueueSeed(request(3));
  await drain();

  assert.deepEqual(seen, [1, 2, 3], "失败项之后仍要继续");
});

test("身份释放即撤销：下线/销毁后不再为它建区", async () => {
  clearSeedQueue();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { seen } = install(
    () => CHUNK_LOAD_MODE.INHERIT57,
    async (req) => {
      if (req.botId === 1) await gate;
      return {
        ok: true,
        areaId: "",
        reason: "",
        waitedTicks: 0,
        timedOut: false,
      };
    },
  );

  enqueueSeed(request(1)); // 占住执行位
  enqueueSeed(request(11)); // 排在队列里
  assert.equal(dequeueSeed(11), true, "撤销必须命中在队项");
  release?.();
  await drain();

  assert.deepEqual(seen, [1], "已撤销的请求不得执行");
  assert.equal(dequeueSeed(11), false, "重复撤销返回未命中");
});

test("空队列：撤销与清空都不抛错", async () => {
  clearSeedQueue();
  assert.equal(seedQueueLength(), 0);
  assert.equal(dequeueSeed(404), false);
  clearSeedQueue();
});
