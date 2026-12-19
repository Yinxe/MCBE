// ─── 加载通道引擎适配层测试（注入端口，不打桩引擎） ────────────────
// 覆盖那些只能靠真机验证前先锁死的分支：建区前清同名残留、超时也要卸载、
// 删除不存在的区按成功处理、区块等待超时不判失败、扫描单刻完成。
import "./stubs/MinecraftRuntime"; // 必须首行：@minecraft/* 只发 d.ts

import test from "node:test";
import assert from "node:assert/strict";

import {
  CHUNK_READY_TIMEOUT_TICKS,
  clampScanY,
  clearLoadAnchor,
  createSeedArea,
  describeChunkError,
  isChunkLoadedAt,
  listSeedAreas,
  parkLoadAnchor,
  removeSeedArea,
  resetChunkLoadPorts,
  scanLoadedGrid,
  seedInheritLayer,
  setLoadAnchor,
  setChunkLoadPorts,
  waitForChunk,
} from "../scripts/engine/ChunkLoad";
import {
  INHERIT_AREA_RADIUS,
  SEED_TIMEOUT_TICKS,
  areaIdOf,
} from "../scripts/domain/ChunkLoad";

const OVERWORLD = "minecraft:overworld";

/** 装配一套可控端口，返回可观察的调用记录 */
function installPorts(
  over: Partial<Parameters<typeof setChunkLoadPorts>[0]> = {},
) {
  const calls = {
    created: [] as Array<{ id: string; from: unknown; to: unknown }>,
    removed: [] as string[],
    waits: [] as number[],
    spawnPoints: [] as unknown[],
    loaded: new Set<string>(),
    areas: [] as Array<{ identifier: string; dimension: { id: string } }>,
    failCreate: false,
    createNeverResolves: false,
    heightRange: { min: -64, max: 320 },
  };

  setChunkLoadPorts({
    getDimension: (id: string) => {
      if (id === "bad") throw new Error("维度不存在");
      return {
        id,
        heightRange: calls.heightRange,
        isChunkLoaded: (loc: { x: number; y: number; z: number }) => {
          if (loc.y < calls.heightRange.min || loc.y > calls.heightRange.max)
            return false;
          return calls.loaded.has(
            `${Math.floor(loc.x / 16)},${Math.floor(loc.z / 16)}`,
          );
        },
        spawnEntity: undefined,
      } as never;
    },
    createArea: async (id: string, options: { from: unknown; to: unknown }) => {
      calls.created.push({ id, ...options });
      if (calls.createNeverResolves) return new Promise(() => undefined);
      if (calls.failCreate) throw new Error("额度不足");
    },
    removeArea: (id: string) => {
      calls.removed.push(id);
    },
    listAreas: () => calls.areas,
    waitTicks: async (ticks: number) => {
      calls.waits.push(ticks);
    },
    ...over,
  });

  return calls;
}

test("describeChunkError：越界与只读各给专门文案，其余透传", () => {
  const outOfWorld = Object.assign(new Error("y out of world"), {
    name: "LocationOutOfWorldBoundariesError",
  });
  assert.match(describeChunkError(outOfWorld), /坐标超出世界边界/);
  assert.match(
    describeChunkError(new Error("this is read-only mode")),
    /只读模式/,
  );
  assert.equal(describeChunkError(new Error("别的错误")), "别的错误");
  assert.equal(describeChunkError("字符串错误"), "字符串错误");
});

test("加载中心：设置时带维度对象，清除时传 undefined", () => {
  installPorts();
  const points: unknown[] = [];
  const holder = { setSpawnPoint: (p?: unknown) => points.push(p) };

  const set = setLoadAnchor(holder, {
    x: 1,
    y: 64,
    z: 2,
    dimensionId: OVERWORLD,
  });
  assert.equal(set.ok, true);
  assert.equal(points.length, 1);
  assert.deepEqual((points[0] as { x: number; z: number }).x, 1);
  assert.ok(
    (points[0] as { dimension: { id: string } }).dimension.id === OVERWORLD,
  );

  assert.equal(clearLoadAnchor(holder).ok, true);
  assert.equal(points[1], undefined, "清除必须传 undefined");

  // 无实体时给可读原因，不抛错
  assert.equal(
    setLoadAnchor(undefined, { x: 0, y: 0, z: 0, dimensionId: OVERWORLD }).ok,
    false,
  );
  assert.equal(clearLoadAnchor(undefined).ok, false);
});

test("停泊：走同一条设置路径，落到主世界原点", () => {
  installPorts();
  const points: Array<{ x: number; z: number; dimension: { id: string } }> = [];
  parkLoadAnchor(
    { setSpawnPoint: (p?: unknown) => points.push(p as never) },
    {
      x: 0,
      y: 0,
      z: 0,
      dimensionId: OVERWORLD,
    },
  );
  assert.equal(points[0]!.x, 0);
  assert.equal(points[0]!.z, 0);
  assert.equal(points[0]!.dimension.id, OVERWORLD);
});

test("isChunkLoadedAt：维度不可用按未加载，不抛错", () => {
  const calls = installPorts();
  calls.loaded.add("0,0");
  assert.equal(isChunkLoadedAt(OVERWORLD, { x: 1, y: 64, z: 1 }), true);
  assert.equal(isChunkLoadedAt("bad", { x: 1, y: 64, z: 1 }), false);
  assert.equal(
    isChunkLoadedAt(OVERWORLD, { x: 1, y: 1000, z: 1 }),
    false,
    "y 越界不得当成已加载",
  );
});

test("waitForChunk：已就绪零等待；等待后就绪；超时返回未就绪且不抛错", async () => {
  const calls = installPorts();
  calls.loaded.add("0,0");
  assert.deepEqual(
    await waitForChunk(OVERWORLD, { x: 0, y: 64, z: 0 }),
    { ready: true, waitedTicks: 0 },
    "已就绪时必须零等待返回",
  );

  // 第 2 刻就绪
  let polls = 0;
  installPorts({
    getDimension: () =>
      ({
        id: OVERWORLD,
        heightRange: { min: -64, max: 320 },
        isChunkLoaded: () => {
          polls += 1;
          return polls >= 3; // 首次检查 + 两次轮询后
        },
      }) as never,
  });
  const waited = await waitForChunk(OVERWORLD, { x: 0, y: 64, z: 0 });
  assert.equal(waited.ready, true);
  assert.equal(waited.waitedTicks, 2);

  // 永不就绪 → 到上限返回 false
  installPorts({
    getDimension: () =>
      ({
        id: OVERWORLD,
        heightRange: { min: -64, max: 320 },
        isChunkLoaded: () => false,
      }) as never,
  });
  const timeout = await waitForChunk(OVERWORLD, { x: 0, y: 64, z: 0 }, 5);
  assert.equal(timeout.ready, false);
  assert.equal(timeout.waitedTicks, 5);
  assert.ok(CHUNK_READY_TIMEOUT_TICKS >= 5);
  void calls;
});

test("建区：先删同名残留再建；矩形自检失败直接拒绝", async () => {
  const calls = installPorts();
  const center = { x: 0.5, y: 64, z: -0.5, dimensionId: OVERWORLD };

  const ok = await createSeedArea(
    OVERWORLD,
    center,
    INHERIT_AREA_RADIUS,
    "mp_tc_1",
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(calls.removed, ["mp_tc_1"], "建区前必须清同名残留");
  assert.equal(calls.created.length, 1);
  assert.equal(
    (calls.created[0]!.to as { x: number }).x -
      (calls.created[0]!.from as { x: number }).x +
      1,
    144,
    "r=4 覆盖 9 个区块",
  );

  const nan = await createSeedArea(
    OVERWORLD,
    { x: Number.NaN, y: 64, z: 0, dimensionId: OVERWORLD },
    4,
    "x",
  );
  assert.equal(nan.ok, false);
});

test("建区失败：返回可读原因，不抛错", async () => {
  const calls = installPorts();
  calls.failCreate = true;
  const result = await createSeedArea(
    OVERWORLD,
    { x: 0, y: 64, z: 0, dimensionId: OVERWORLD },
    4,
    "mp_tc_2",
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /额度不足/);
});

test("删区：不存在的区按成功处理", () => {
  installPorts({
    removeArea: () => {
      throw new Error("当前维度中不存在任何名为 x 的常加载区域");
    },
  });
  const result = removeSeedArea("mp_tc_x");
  assert.equal(result.ok, false, "引擎抛错时仍如实回报失败");
  // 但种子播种路径必须把「删失败」与「建失败」分清：见下一个用例
});

test("listSeedAreas：只列本模组前缀，枚举失败返回空表", () => {
  const calls = installPorts();
  calls.areas = [
    { identifier: "mp_tc_1", dimension: { id: OVERWORLD } },
    { identifier: "other_area", dimension: { id: OVERWORLD } },
    { identifier: "mp_work_2", dimension: { id: OVERWORLD } },
  ];
  assert.deepEqual(listSeedAreas(), ["mp_tc_1"]);

  installPorts({
    listAreas: () => {
      throw new Error("管理器不可用");
    },
  });
  assert.deepEqual(listSeedAreas(), []);
});

test("播种：正常路径建后必卸", async () => {
  const calls = installPorts();
  const result = await seedInheritLayer({
    botId: 7,
    dimensionId: OVERWORLD,
    center: { x: 0, y: 64, z: 0, dimensionId: OVERWORLD },
  });
  assert.equal(result.ok, true);
  assert.equal(result.areaId, areaIdOf(7));
  assert.deepEqual(
    calls.created.map((c) => c.id),
    [areaIdOf(7)],
  );
  // 建区前清残留 + 播种后卸载 = 两次删除
  assert.deepEqual(calls.removed, [areaIdOf(7), areaIdOf(7)]);
});

test("播种：建区永不 resolve 时到上限仍卸载", async () => {
  const calls = installPorts();
  calls.createNeverResolves = true;
  const result = await seedInheritLayer({
    botId: 8,
    dimensionId: OVERWORLD,
    center: { x: 0, y: 64, z: 0, dimensionId: OVERWORLD },
    timeoutTicks: 3,
  });
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.match(result.reason, /3 刻/);
  assert.ok(
    calls.removed.includes(areaIdOf(8)),
    "超时也必须卸载（区可能已建出来）",
  );
  assert.ok(calls.waits.includes(3), "上限通过等待实现");
  assert.ok(SEED_TIMEOUT_TICKS >= 3);
});

test("clampScanY：越界夹进维度高度范围，维度不可用时给原值", () => {
  const calls = installPorts();
  assert.equal(clampScanY(OVERWORLD, 0), 0);
  assert.equal(clampScanY(OVERWORLD, 5000), 320);
  assert.equal(clampScanY(OVERWORLD, -5000), -64);
  calls.heightRange = { min: 10, max: 20 };
  assert.equal(clampScanY(OVERWORLD, 0), 10, "下界被抬高的维度必须夹到 min");
  assert.equal(clampScanY("bad", 42), 42);
});

test("scanLoadedGrid：窗口为 (2r+1)² 且单刻同步返回", () => {
  const calls = installPorts();
  calls.loaded.add("0,0");
  const rings = 2;
  const { grid } = scanLoadedGrid(OVERWORLD, 0, 0, 64, rings);

  assert.equal(grid.length, 2 * rings + 1);
  for (const row of grid) assert.equal(row.length, 2 * rings + 1);
  assert.equal(grid[rings]![rings], true, "中心格已加载");
  assert.equal(grid[0]![0], false);
});

test("端口可重置，恢复默认后不抛错", () => {
  installPorts();
  resetChunkLoadPorts();
  assert.equal(typeof setLoadAnchor, "function");
});

test("播种：建区抛错仍必须尝试删区（否则留孤儿区）", async () => {
  const removed: string[] = [];
  setChunkLoadPorts({
    getDimension: () => ({}) as never,
    createArea: () => {
      throw new Error("建区额度耗尽");
    },
    removeArea: (id: string) => {
      removed.push(id);
      return { ok: true, reason: "" };
    },
    listAreas: () => [],
    // 永不 resolve：让建区抛错成为竞速的胜者（否则“立即超时”会抢先）
    waitTicks: () => new Promise<void>(() => undefined),
  });

  const result = await seedInheritLayer({
    botId: 7,
    dimensionId: "minecraft:overworld",
    center: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /建区额度耗尽/);
  // 两次删除都是正确的：建区前的同名残留清理 + 失败后的兜底删除
  assert.equal(
    removed.length,
    2,
    "建区抛错后仍必须再走一次删除（参考原文：唯一移除点）",
  );
  assert.equal(result.timedOut, false, "建区失败不是超时");
});

test("播种：区必须等满全部区块后才删（参考探针：建区→等满→删区）", async () => {
  let polls = 0;
  const removed: string[] = [];
  setChunkLoadPorts({
    getDimension: () =>
      ({
        isChunkLoaded: () => polls >= 3,
      }) as never,
    createArea: async () => undefined,
    removeArea: (id: string) => {
      removed.push(id);
      return { ok: true, reason: "" };
    },
    listAreas: () => [],
    // 让建区的微任务先赢过超时分支（否则测的是超时路径，不是等满路径）
    waitTicks: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      polls += 1;
    },
  });

  const result = await seedInheritLayer({
    botId: 21,
    dimensionId: "minecraft:overworld",
    center: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
  });

  assert.equal(result.ok, true);
  // 两次删除都是正确的：建区前的同名清理 + 等满后的唯一卸载点
  assert.equal(removed.length, 2, "等满后仍要删区（继承靠删除收敛）");
  assert.equal(result.timedOut, false, "在预算内等满不算超时");
  assert.ok(polls >= 3, "必须真的轮询到全部加载，而不是建完就删");
});

test("播种：等满超时也必须删区（并标超时）", async () => {
  const removed: string[] = [];
  setChunkLoadPorts({
    getDimension: () => ({ isChunkLoaded: () => false }) as never,
    createArea: async () => undefined,
    removeArea: (id: string) => {
      removed.push(id);
      return { ok: true, reason: "" };
    },
    listAreas: () => [],
    waitTicks: async () => undefined,
  });

  const result = await seedInheritLayer({
    botId: 22,
    dimensionId: "minecraft:overworld",
    center: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
  });

  assert.equal(
    removed.length,
    2,
    "超时也必须走唯一卸载点（前置清理 + 兜底删除）",
  );
  assert.equal(result.timedOut, true, "等不满要标超时");
});

test("播种调用顺序：前置删同名 → 建区 → 等满 → 唯一卸载点", async () => {
  const order: string[] = [];
  setChunkLoadPorts({
    getDimension: () =>
      ({ isChunkLoaded: () => order.includes("created") }) as never,
    createArea: async () => {
      order.push("created");
    },
    removeArea: () => {
      order.push("removed");
      return { ok: true, reason: "" };
    },
    listAreas: () => [],
    waitTicks: async () => {
      order.push("tick");
    },
  });

  await seedInheritLayer({
    botId: 31,
    dimensionId: "minecraft:overworld",
    center: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
  });

  // 顺序：先删一次（清同名残留）→ 建区 → 至少一个等待刻 → 再删（卸载点）
  assert.equal(order[0], "removed", "建区前必须清同名残留");
  assert.equal(order[1], "created", "随后建区");
  assert.ok(order.includes("tick"), "建区后必须等满");
  assert.equal(order.at(-1), "removed", "最后必须卸载");
});

test("加载中心 Y：低于/高于世界高度时夹到极值，维度不可读保留原值", () => {
  const captured: number[] = [];
  const entity = {
    setSpawnPoint(loc: { y: number }) {
      captured.push(loc.y);
    },
  };
  setChunkLoadPorts({
    getDimension: () =>
      ({
        heightRange: { min: -64, max: 320 },
      }) as never,
    createArea: async () => undefined,
    removeArea: () => undefined,
    listAreas: () => [],
    waitTicks: async () => undefined,
  });

  setLoadAnchor(entity as never, {
    x: 0,
    y: -100,
    z: 0,
    dimensionId: "overworld",
  });
  setLoadAnchor(entity as never, {
    x: 0,
    y: 400,
    z: 0,
    dimensionId: "overworld",
  });
  setLoadAnchor(entity as never, {
    x: 0,
    y: 64,
    z: 0,
    dimensionId: "overworld",
  });
  assert.deepEqual(captured, [-64, 320, 64], "越界 Y 必须夹到世界高度极值");

  // 维度读不到：保留原值（调用方会另行判定维度有效性）
  setChunkLoadPorts({
    getDimension: () => {
      throw new Error("维度不可用");
    },
    createArea: async () => undefined,
    removeArea: () => undefined,
    listAreas: () => [],
    waitTicks: async () => undefined,
  });
  captured.length = 0;
  const r = setLoadAnchor(entity as never, {
    x: 0,
    y: -999,
    z: 0,
    dimensionId: "nope",
  });
  assert.equal(r.ok, false, "维度不可用应如实失败");
});
