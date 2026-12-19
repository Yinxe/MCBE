// ─── 差分测试：我方纯函数 vs 参考实现 ─────────────────────────────
// 目的不是再写一套期望值，而是**直接把参考模块 import 进来**，对同一批输入
// 比较输出。参考的 core/chunk-load.js 与 core/ticking.js 零游戏依赖，可在 Node
// 里直接加载；任何字段、边界、错误分支的差异都会在这里暴露。
//
// 只比对“双方同名且参数语义一致”的导出；视图渲染类函数另测。
import "./stubs/MinecraftRuntime";

import { existsSync } from "node:fs";

import test from "node:test";
import assert from "node:assert/strict";

import * as oursCL from "../scripts/domain/ChunkLoad";
import * as oursTK from "../scripts/domain/Ticking";
import * as oursLOC from "../scripts/domain/Location";

const REF =
  "/root/workspace/gitRepos/FakePlayer/mods/fakeplayer/src/fakeplayer/core";

/** 参考仓库不在本机时跳过全部差分用例（它是开发期对拍，不是仓库依赖） */
const HAS_REF = existsSync(`${REF}/chunk-load.js`);

type AnyFn = (...args: unknown[]) => unknown;
type Mod = Record<string, unknown>;

let refCL: Mod | undefined;
let refTK: Mod | undefined;
let refRecord: Mod | undefined;

async function loadRef(): Promise<{ cl: Mod; tk: Mod }> {
  if (!refCL) refCL = (await import(`${REF}/chunk-load.js`)) as Mod;
  if (!refTK) refTK = (await import(`${REF}/ticking.js`)) as Mod;
  if (!refRecord) refRecord = (await import(`${REF}/record.js`)) as Mod;
  return { cl: refCL, tk: refTK };
}

/** 把我方命名空间换成参考的（参考是 fp:，我们是 mockplayer3:） */
function toRef<T>(value: T): T {
  if (typeof value === "string")
    return value.replaceAll("mockplayer3:", "fp:") as T;
  if (Array.isArray(value)) return value.map(toRef) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = toRef(v);
    return out as T;
  }
  return value;
}

/** 把逻辑输入翻成我方命名空间（fp → mockplayer3 / fp_tc_ → mp_tc_） */
function toOurs<T>(value: T): T {
  if (typeof value === "string")
    return value
      .replaceAll("fp_tc_", "mp_tc_")
      .replaceAll("fp:", "mockplayer3:") as T;
  if (Array.isArray(value)) return value.map(toOurs) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = toOurs(v);
    return out as T;
  }
  return value;
}

/** 把参考输出归一到我方形状：fp:→mockplayer3:；fakePlayerId→botId（数字） */
function norm(value: unknown): unknown {
  if (typeof value === "string")
    return value
      .replaceAll("fp_tc_", "mp_tc_")
      .replaceAll("fp:", "mockplayer3:");
  if (Array.isArray(value)) return value.map(norm);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "fakePlayerId") {
        const n = Number(v);
        out.botId = Number.isFinite(n) ? n : v;
      } else {
        out[k] = norm(v);
      }
    }
    return out;
  }
  return value;
}

function eq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function compare(
  name: string,
  refFn: AnyFn,
  ourFn: AnyFn,
  cases: unknown[][],
): string[] {
  const bad: string[] = [];
  for (const args of cases) {
    let r: unknown;
    let o: unknown;
    let re: string | undefined;
    let oe: string | undefined;
    try {
      r = refFn(...(toRef(args) as unknown[]));
    } catch (e) {
      re = e instanceof Error ? `${e.name}:${e.message}` : String(e);
    }
    try {
      o = ourFn(...(toOurs(args) as unknown[]));
    } catch (e) {
      oe = e instanceof Error ? `${e.name}:${e.message}` : String(e);
    }
    if (re !== oe && !eq(re, oe)) {
      bad.push(
        `${name}(${JSON.stringify(args)}) 抛错不同 ref=${re} ours=${oe}`,
      );
      continue;
    }
    if (!eq(norm(r), o))
      bad.push(
        `${name}(${JSON.stringify(args)}) ref=${JSON.stringify(norm(r))} ours=${JSON.stringify(o)}`,
      );
  }
  return bad;
}

/** 所有档位 + 非法值 */
const MODES: unknown[] = [
  "none",
  "weak",
  "inherit57",
  "ticking-2_3",
  "ticking-4",
  "ticking-5",
  "ticking-6",
  "ticking-2",
  "bogus",
  "",
  null,
  undefined,
  42,
];

/** 点/维度的边界样本 */
const POINTS: unknown[] = [
  { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
  { x: -1, y: 0, z: -1, dimensionId: "minecraft:overworld" },
  { x: 15.9, y: 64.2, z: 15.9, dimensionId: "a" },
  { x: 16, y: 64, z: 16, dimensionId: "a" },
  { x: 16, y: 64, z: 16, dimensionId: "b" },
  { x: 15, y: 64, z: 15 },
  { x: 0, y: 64, z: 0, dimensionId: "" },
  undefined,
  null,
];

test("差分：常量表必须逐项一致", { skip: !HAS_REF }, async () => {
  const { cl, tk } = await loadRef();
  const names = [
    "CHUNK_LOAD_MODE",
    "CHUNK_LOAD_MODES",
    "CHUNK_LOAD_LABEL",
    "CHUNK_LOAD_HINT",
    "TICKED_CHUNKS",
    "TICKING_RADIUS_OF_MODE",
    "APPLY_TIMING",
    "CHUNK_LOAD_ACTION",
    "CHUNK_TRANSITION",
    "VIEW_CELL",
    "VIEW_COLOR",
    "VIEW_SYMBOL",
    "VIEW_RINGS",
    "VIEW_SECTION",
    "VIEW_AXIS_HINT",
    "WEAK_TICK_HALF_WIDTH",
    "INHERIT_AREA_RADIUS",
    "SEED_TIMEOUT_TICKS",
    "PARK_POINT",
    "AREA_ID_PREFIX",
    "FORM_DEFAULT_CHUNK_LOAD",
  ];
  const bad: string[] = [];
  const namespaceOwned = new Set(["AREA_ID_PREFIX"]);
  for (const n of names) {
    const r = (cl as Mod)[n];
    const o = (oursCL as unknown as Mod)[n];
    // 命名空间类常量按翻译后比较（fp_ ↔ mp_ 是刻意的包名差异，不算行为差异）
    const rr =
      namespaceOwned.has(n) && typeof r === "string"
        ? r.replace("fp_", "mp_")
        : r;
    if (!eq(rr, o))
      bad.push(`${n}: ref=${JSON.stringify(rr)} ours=${JSON.stringify(o)}`);
  }
  const tkNames = [
    "PORTAL_BLOCK_IDS",
    "TICKING_ENTITY_ID",
    "TICKING_LOCATION",
    "TICKING_OWNER_PREFIX",
    "TICKING_PLAYER_STATE",
    "TICKING_TAG",
  ];
  // ticking 的实体 id / 标签 / 前缀带包名：翻译后比较
  for (const n of tkNames) {
    const r = (tk as Mod)[n];
    const o = (oursTK as unknown as Mod)[n];
    if (!eq(norm(r), o))
      bad.push(
        `${n}: ref=${JSON.stringify(norm(r))} ours=${JSON.stringify(o)}`,
      );
  }
  assert.deepEqual(bad, [], `常量差异：\n${bad.join("\n")}`);
});

test("差分：档位/转换/延迟判定逐输入一致", { skip: !HAS_REF }, async () => {
  const { cl } = await loadRef();
  const bad: string[] = [];

  const pairs: unknown[][] = [];
  for (const a of MODES) for (const b of MODES) pairs.push([a, b]);

  bad.push(
    ...compare(
      "isValidMode",
      cl.isValidMode as AnyFn,
      oursCL.isValidMode as AnyFn,
      MODES.map((m) => [m]),
    ),
  );
  bad.push(
    ...compare(
      "tickingRadiusOf",
      cl.tickingRadiusOf as AnyFn,
      oursCL.tickingRadiusOf as AnyFn,
      MODES.map((m) => [m]),
    ),
  );
  bad.push(
    ...compare(
      "tickingModeOf",
      cl.tickingModeOf as AnyFn,
      oursCL.tickingModeOf as AnyFn,
      [[1], [2], [3], [4], [5], [6], [7], [0], [-1], [3.5], [NaN], [undefined]],
    ),
  );
  bad.push(
    ...compare(
      "needsTickingLayer",
      cl.needsTickingLayer as AnyFn,
      oursCL.needsTickingLayer as AnyFn,
      MODES.map((m) => [m]),
    ),
  );
  bad.push(
    ...compare(
      "chunkLoadLayersOf",
      cl.chunkLoadLayersOf as AnyFn,
      oursCL.chunkLoadLayersOf as AnyFn,
      MODES.map((m) => [m]),
    ),
  );
  bad.push(
    ...compare(
      "transitionPlanOf",
      cl.transitionPlanOf as AnyFn,
      oursCL.transitionPlanOf as AnyFn,
      pairs,
    ),
  );
  bad.push(
    ...compare(
      "transitionOf",
      cl.transitionOf as AnyFn,
      oursCL.transitionOf as AnyFn,
      pairs,
    ),
  );

  const timing = ["immediate", "releaseOnly", "deferred", "bogus"];
  const transitions = [
    "none",
    "engage",
    "release",
    "addInherit",
    "dropInherit",
    "bogus",
  ];
  const dcs: unknown[][] = [];
  for (const t of timing) for (const tr of transitions) dcs.push([t, tr]);
  bad.push(
    ...compare(
      "defersChunkLoad",
      cl.defersChunkLoad as AnyFn,
      oursCL.defersChunkLoad as AnyFn,
      dcs,
    ),
  );
  bad.push(
    ...compare(
      "chunkLoadDeferNotice",
      cl.chunkLoadDeferNotice as AnyFn,
      oursCL.chunkLoadDeferNotice as AnyFn,
      timing.map((t) => [t]),
    ),
  );

  const planCases: unknown[][] = [
    [undefined],
    [null],
    [{}],
    [{ online: true }],
    [{ online: true, usable: true }],
    [{ online: true, usable: false }],
    [{ online: false, usable: true }],
    [{ online: 1, usable: 1 }],
    [{ online: "true", usable: "true" }],
  ];
  bad.push(
    ...compare(
      "planChunkLoadApply",
      cl.planChunkLoadApply as AnyFn,
      oursCL.planChunkLoadApply as AnyFn,
      planCases,
    ),
  );

  assert.deepEqual(bad, [], `档位函数差异：\n${bad.join("\n")}`);
});

test("差分：区块/窗口/播种矩形逐输入一致", { skip: !HAS_REF }, async () => {
  const { cl } = await loadRef();
  const bad: string[] = [];

  bad.push(
    ...compare(
      "needsWindowAnchor",
      cl.needsWindowAnchor as AnyFn,
      oursCL.needsWindowAnchor as AnyFn,
      MODES.flatMap((m) => [
        [m, POINTS[0], POINTS[1]],
        [m, POINTS[0], POINTS[3]],
        [m, undefined, POINTS[0]],
        [m, POINTS[0], undefined],
      ]),
    ),
  );

  const seedCases: unknown[][] = [];
  for (const x of [0, -1, 15.9, 16, -16.5, 1e6, NaN, Infinity]) {
    for (const z of [0, 16, -3]) {
      seedCases.push([x, z, 4, 64]);
    }
  }
  bad.push(
    ...compare(
      "seedRectOf",
      cl.seedRectOf as AnyFn,
      oursCL.seedRectOf as AnyFn,
      seedCases,
    ),
  );

  const rects = seedCases
    .map(([x, z, r, y]) => (oursCL.seedRectOf as AnyFn)(x, z, r, y))
    .filter((v) => v !== undefined);
  const rectArgs: unknown[][] = [];
  for (const rect of rects)
    for (const r of [2, 4, 5, 0, -1]) rectArgs.push([rect, r]);
  bad.push(
    ...compare(
      "checkSeedRect",
      cl.checkSeedRect as AnyFn,
      oursCL.checkSeedRect as AnyFn,
      rectArgs,
    ),
  );

  bad.push(
    ...compare(
      "isSeedTimedOut",
      cl.isSeedTimedOut as AnyFn,
      oursCL.isSeedTimedOut as AnyFn,
      [
        [0, 0],
        [0, 99],
        [0, 100],
        [0, 101],
        [-1, 0],
        [10, 5],
        [NaN, 0],
        [0, NaN],
      ],
    ),
  );

  bad.push(
    ...compare("areaIdOf", cl.areaIdOf as AnyFn, oursCL.areaIdOf as AnyFn, [
      ["7"],
      ["abc"],
      [7],
      [0],
      [""],
    ]),
  );

  const tallyCases: unknown[][] = [
    [[]],
    [[{ mode: "none" }, { mode: "weak" }]],
    [[{ mode: "inherit57" }, { mode: "ticking-4" }, { mode: "ticking-6" }]],
    [["weak", "inherit57"]],
    [[{ mode: "bogus" }, { nope: 1 }]],
    [undefined],
  ];
  bad.push(
    ...compare(
      "tallyChunks",
      cl.tallyChunks as AnyFn,
      oursCL.tallyChunks as AnyFn,
      tallyCases,
    ),
  );

  bad.push(
    ...compare("parkPoint", cl.parkPoint as AnyFn, oursCL.parkPoint as AnyFn, [
      [],
    ]),
  );
  bad.push(
    ...compare(
      "crossesChunk",
      cl.crossesChunk as AnyFn,
      oursLOC.crossesChunk as AnyFn,
      POINTS.flatMap((a) => POINTS.map((b) => [a, b])),
    ),
  );

  assert.deepEqual(bad, [], `区块函数差异：\n${bad.join("\n")}`);
});

test(
  "差分：ticking 计划/收敛/孤儿/标签逐输入一致",
  { skip: !HAS_REF },
  async () => {
    const { tk } = await loadRef();
    const bad: string[] = [];

    const states = [
      "online-alive",
      "online-dead",
      "online-missing-entity",
      "offline",
      "bogus",
      undefined,
    ];
    const planCases: unknown[][] = [];
    for (const state of states) {
      for (const wants of [true, false, undefined]) {
        for (const win of [true, false, undefined]) {
          planCases.push([
            { state, wantsTicking: wants, inTeleportWindow: win },
          ]);
        }
      }
    }
    planCases.push([undefined], [null], [{}]);
    bad.push(
      ...compare(
        "tickingPlanOf",
        tk.tickingPlanOf as AnyFn,
        oursTK.tickingPlanOf as AnyFn,
        planCases,
      ),
    );

    const tagCases: unknown[][] = [
      ["9"],
      ["abc"],
      [9],
      [0],
      [""],
      [null],
      [undefined],
    ];
    bad.push(
      ...compare(
        "tickingTagOf",
        tk.tickingTagOf as AnyFn,
        oursTK.tickingTagOf as AnyFn,
        tagCases,
      ),
    );
    bad.push(
      ...compare(
        "parseTickingTag",
        tk.parseTickingTag as AnyFn,
        oursTK.parseTickingTag as AnyFn,
        [
          ["mockplayer3:ticking_9_r4"],
          ["fp:ticking_9_r4"],
          ["bad"],
          [""],
          [null],
          [undefined],
          [42],
        ],
      ),
    );

    const tagLists: unknown[][] = [
      [[]],
      [["fp:ticking_9_r4"]],
      [["fp:ticking_9_r4", "fp:ticking"]],
      [["fp:ticking"]],
      [["nope"]],
      [undefined],
    ];
    bad.push(
      ...compare(
        "ownerOfTags",
        tk.ownerOfTags as AnyFn,
        oursTK.ownerOfTags as AnyFn,
        tagLists,
      ),
    );
    bad.push(
      ...compare(
        "isTickingTags",
        tk.isTickingTags as AnyFn,
        oursTK.isTickingTags as AnyFn,
        tagLists,
      ),
    );

    const candidates = [
      { id: "a", tags: ["fp:ticking_9_r4"], mounted: false },
      { id: "b", tags: ["fp:ticking_9_r4"], mounted: true },
      { id: "c", tags: ["fp:ticking_9_r6"], mounted: true },
      { id: "d", tags: [], mounted: false },
    ];
    const convCases: unknown[][] = [
      [[]],
      [[candidates[1]]],
      [candidates],
      [[candidates[0], candidates[2]]],
      [[candidates[3], candidates[3]]],
    ];
    bad.push(
      ...compare(
        "convergeTicking",
        tk.convergeTicking as AnyFn,
        oursTK.convergeTicking as AnyFn,
        convCases,
      ),
    );

    const radiusArgs: unknown[][] = [
      [["fp:ticking_9_r4"], 4],
      [["fp:ticking_9_r4"], 6],
      [["fp:ticking_9_r4"], 0],
      [[], 4],
      [undefined, 4],
    ];
    bad.push(
      ...compare(
        "radiusConsistencyOf",
        tk.radiusConsistencyOf as AnyFn,
        oursTK.radiusConsistencyOf as AnyFn,
        radiusArgs,
      ),
    );

    const orphanCases: unknown[][] = [];
    for (const initialized of [true, false]) {
      for (const tags of [
        ["fp:ticking"],
        ["fp:ticking", "fp:ticking_9_r4"],
        [],
        ["nope"],
      ]) {
        for (const online of [true, false]) {
          orphanCases.push([{ tags, initialized, isOnline: () => online }]);
        }
      }
    }
    orphanCases.push([
      { tags: ["fp:ticking", "fp:ticking_9_r4"], initialized: true },
    ]);
    orphanCases.push([{}], [undefined]);
    bad.push(
      ...compare(
        "orphanCheckOf",
        tk.orphanCheckOf as AnyFn,
        oursTK.orphanCheckOf as AnyFn,
        orphanCases,
      ),
    );

    const portalIds = [
      "minecraft:portal",
      "minecraft:end_portal",
      "minecraft:end_gateway",
      "minecraft:nether_portal",
      "minecraft:stone",
      "",
      undefined,
      42,
    ];
    bad.push(
      ...compare(
        "isPortalBlock",
        tk.isPortalBlock as AnyFn,
        oursTK.isPortalBlock as AnyFn,
        portalIds.map((p) => [p]),
      ),
    );

    const aabbs = [
      {
        center: { x: 0.5, y: 64.5, z: 0.5 },
        extent: { x: 0.3, y: 0.9, z: 0.3 },
      },
      { center: { x: 0, y: 0, z: 0 }, extent: { x: 0, y: 0, z: 0 } },
      {
        center: { x: 15.9, y: 64.9, z: 15.9 },
        extent: { x: 0.3, y: 0.9, z: 0.3 },
      },
      {
        center: { x: -0.5, y: 64.5, z: -0.5 },
        extent: { x: 0.3, y: 0.9, z: 0.3 },
      },
    ];
    bad.push(
      ...compare(
        "blocksInAabb",
        tk.blocksInAabb as AnyFn,
        oursTK.blocksInAabb as AnyFn,
        aabbs.map((a) => [a]),
      ),
    );

    assert.deepEqual(bad, [], `ticking 函数差异：\n${bad.join("\n")}`);
  },
);

test(
  "差分：窗口格判定/环统计/视图格/点构造逐输入一致",
  { skip: !HAS_REF },
  async () => {
    const { cl } = await loadRef();
    const bad: string[] = [];

    const centers = [
      { chunkX: 0, chunkZ: 0 },
      { chunkX: -1, chunkZ: 2 },
      undefined,
    ];
    const targets = [
      { chunkX: 0, chunkZ: 0 },
      { chunkX: 4, chunkZ: -4 },
      { chunkX: 5, chunkZ: 0 },
      undefined,
    ];
    const tickedCases: unknown[][] = [];
    for (const mode of [
      "none",
      "weak",
      "inherit57",
      "ticking-2_3",
      "ticking-4",
      "ticking-6",
      "bogus",
    ]) {
      for (const c of centers)
        for (const tg of targets) tickedCases.push([mode, c, tg]);
    }
    bad.push(
      ...compare(
        "isTickedChunk",
        cl.isTickedChunk as AnyFn,
        oursCL.isTickedChunk as AnyFn,
        tickedCases,
      ),
    );

    const playerLists = [
      undefined,
      [],
      [{ chunkX: 0, chunkZ: 0 }],
      [
        { chunkX: 1, chunkZ: 1 },
        { chunkX: 2, chunkZ: 2 },
      ],
    ];
    const playerCases: unknown[][] = [];
    for (const list of playerLists)
      for (const tg of targets) playerCases.push([list, tg]);
    bad.push(
      ...compare(
        "isPlayerChunk",
        cl.isPlayerChunk as AnyFn,
        oursCL.isPlayerChunk as AnyFn,
        playerCases,
      ),
    );

    const grids = [
      [],
      [[true]],
      [
        [false, false, false],
        [false, true, false],
        [false, false, false],
      ],
      [
        [true, true, true, true, true],
        [true, true, true, true, true],
        [true, true, true, true, true],
        [true, true, true, true, true],
        [true, true, true, true, true],
      ],
    ];
    const ringCases: unknown[][] = [
      [0, 0],
      [1, 0],
      [0, -1],
      [-1, -1],
      [2, -3],
      [3, 3],
    ];
    bad.push(
      ...compare(
        "ringOf",
        cl.ringOf as AnyFn,
        oursCL.ringOf as AnyFn,
        ringCases,
      ),
    );
    bad.push(
      ...compare(
        "ringSizeOf",
        cl.ringSizeOf as AnyFn,
        oursCL.ringSizeOf as AnyFn,
        [[1], [2], [0], [-1], [undefined]],
      ),
    );

    const statsCases: unknown[][] = [];
    for (const g of grids)
      for (const r of [1, 2, 3, 0]) statsCases.push([g, r]);
    bad.push(
      ...compare(
        "ringStatsOf",
        cl.ringStatsOf as AnyFn,
        oursCL.ringStatsOf as AnyFn,
        statsCases,
      ),
    );
    bad.push(
      ...compare(
        "outermostLoadedRing",
        cl.outermostLoadedRing as AnyFn,
        oursCL.outermostLoadedRing as AnyFn,
        grids.map((g) => [g]),
      ),
    );
    bad.push(
      ...compare(
        "overflowsWindow",
        cl.overflowsWindow as AnyFn,
        oursCL.overflowsWindow as AnyFn,
        grids.map((g) => [g]),
      ),
    );

    const viewCases: unknown[][] = [];
    for (const mode of ["none", "weak", "inherit57", "ticking-4", "bogus"]) {
      for (const g of grids) {
        for (const c of centers)
          for (const list of playerLists) viewCases.push([g, mode, c, list]);
      }
    }
    bad.push(
      ...compare(
        "toViewCells",
        cl.toViewCells as AnyFn,
        oursCL.toViewCells as AnyFn,
        viewCases,
      ),
    );

    bad.push(
      ...compare(
        "buildPositionChangePayload",
        cl.buildPositionChangePayload as AnyFn,
        oursLOC.buildPositionChangePayload as AnyFn,
        POINTS.flatMap((a) => POINTS.map((b) => [7, a, b])),
      ),
    );
    bad.push(
      ...compare(
        "chunkOf",
        cl.chunkOf as AnyFn,
        oursLOC.chunkOf as AnyFn,
        POINTS.map((p) => [p]),
      ),
    );
    bad.push(
      ...compare(
        "chunkCoordOf",
        cl.chunkCoordOf as AnyFn,
        oursLOC.chunkCoordOf as AnyFn,
        [[0], [15.9], [16], [-0.1], [NaN], [Infinity]],
      ),
    );

    const checkCases: unknown[][] = [
      [undefined],
      [null],
      ["weak"],
      [{ mode: "weak" }],
      [{ mode: "bogus" }],
      [{}],
      [{ chunkLoad: { mode: "weak" } }],
      [{ mode: "ticking-4", extra: 1 }],
    ];
    bad.push(
      ...compare(
        "checkChunkLoad",
        cl.checkChunkLoad as AnyFn,
        oursCL.checkChunkLoad as AnyFn,
        checkCases,
      ),
    );

    const paramsCases: unknown[][] = [
      [undefined],
      [null],
      [{ mode: "weak" }],
      [{ mode: "ticking-4", radius: 6, foo: "bar" }],
      [{}],
      ["weak"],
    ];
    bad.push(
      ...compare(
        "modeParamsOf",
        cl.modeParamsOf as AnyFn,
        oursCL.modeParamsOf as AnyFn,
        paramsCases,
      ),
    );

    const outcomeCases: unknown[][] = [
      [undefined],
      [null],
      [{}],
      [{ respawned: false }],
      [{ respawned: true }],
      [{ respawned: true, homed: true }],
      [{ respawned: true, homed: true, poseApplied: true }],
      [{ respawned: true, homed: false, poseApplied: true }],
    ];
    bad.push(
      ...compare(
        "classifyRespawn",
        cl.classifyRespawn as AnyFn,
        oursCL.classifyRespawn as AnyFn,
        outcomeCases,
      ),
    );
    bad.push(
      ...compare(
        "isRespawnAlive",
        cl.isRespawnAlive as AnyFn,
        oursCL.isRespawnAlive as AnyFn,
        [
          ["failed"],
          ["notHomed"],
          ["poseMissing"],
          ["ok"],
          ["bogus"],
          [undefined],
          [null],
        ],
      ),
    );

    assert.deepEqual(bad, [], `第二波差异：\n${bad.join("\n")}`);
  },
);

test("差分：分布图渲染逐格一致（含自定义符号与颜色）", async () => {
  const { cl } = await loadRef();
  const bad: string[] = [];

  const cellValues = Object.values(oursCL.VIEW_CELL as Record<string, string>);
  const makeGrid = (size: number, pick: (i: number) => string): string[][] => {
    const out: string[][] = [];
    for (let zi = 0; zi < size; zi += 1) {
      const row: string[] = [];
      for (let xi = 0; xi < size; xi += 1) row.push(pick(xi + zi * size));
      out.push(row);
    }
    return out;
  };

  const grids = [
    [],
    [[cellValues[0]!]],
    makeGrid(3, (i) => cellValues[i % cellValues.length]!),
    makeGrid(5, (i) => cellValues[(i * 3) % cellValues.length]!),
  ];
  const symbolSets: unknown[] = [undefined, { CELL: "*" }];
  const cases: unknown[][] = [];
  for (const g of grids)
    for (const s of symbolSets) cases.push(s === undefined ? [g] : [g, s]);

  bad.push(
    ...compare(
      "buildViewGrid",
      cl.buildViewGrid as AnyFn,
      oursCL.buildViewGrid as AnyFn,
      cases,
    ),
  );
  assert.deepEqual(bad, [], `视图渲染差异：\n${bad.join("\n")}`);
});

test("差分：加载范围报告逐行一致（标题/定位/汇总/分布图/图例）", async () => {
  const { cl } = await loadRef();
  const bad: string[] = [];

  const cellValues = Object.values(oursCL.VIEW_CELL as Record<string, string>);
  const makeGrid = (
    size: number,
    pick: (i: number) => boolean,
  ): boolean[][] => {
    const out: boolean[][] = [];
    for (let zi = 0; zi < size; zi += 1) {
      const row: boolean[] = [];
      for (let xi = 0; xi < size; xi += 1) row.push(pick(xi + zi * size));
      out.push(row);
    }
    return out;
  };

  const grids = [
    makeGrid(5, (i) => i % 2 === 0),
    makeGrid(9, (i) => i % 3 !== 0),
    makeGrid(17, (i) => i % 5 !== 0),
  ];
  const modes = ["none", "weak", "inherit57", "ticking-4", "bogus"];
  const positions = [
    { x: 0, y: 64, z: 0 },
    { x: -12.34, y: 70.56, z: 78.9 },
  ];

  const cases: unknown[][] = [];
  for (const grid of grids) {
    for (const mode of modes) {
      for (const position of positions) {
        for (const centerFromRecord of [false, true]) {
          for (const playerChunks of [undefined, [{ chunkX: 1, chunkZ: 1 }]]) {
            const botId = 42;
            const base = {
              name: "sim-test",
              // 参考的标题是 `(${fakePlayerId})`；用等价字符串让它与我们的 `(Bot #42)` 对得上
              botId,
              dimensionId: "minecraft:overworld",
              position,
              chunkX: 3,
              chunkZ: -2,
              grid,
              mode,
              modeLabel: "标签",
              ticked: 57,
              centerFromRecord,
              playerChunks,
            };
            cases.push([base, { ...base, fakePlayerId: `Bot #${botId}` }]);
          }
        }
      }
    }
  }

  for (const [ourInput, refInput] of cases as Array<
    [Record<string, unknown>, Record<string, unknown>]
  >) {
    let refOut: unknown;
    let ourOut: unknown;
    try {
      refOut = (cl.buildViewReport as AnyFn)(refInput);
    } catch (e) {
      refOut = `ERR:${e instanceof Error ? e.message : String(e)}`;
    }
    try {
      ourOut = (oursCL.buildViewReport as AnyFn)(ourInput);
    } catch (e) {
      ourOut = `ERR:${e instanceof Error ? e.message : String(e)}`;
    }
    if (!eq(norm(refOut), ourOut)) {
      bad.push(
        `buildViewReport(${JSON.stringify(ourInput).slice(0, 80)}) ref!=ours`,
      );
    }
  }

  // 已知有意差异：参考对 NaN 坐标打印 "NaN"，我方打印 "?"（不把 NaN 泄漏给玩家）。
  // 该差异单独记录在 parity-checklist 的 W1，不在此用例覆盖范围内。
  assert.deepEqual(
    bad.slice(0, 5),
    [],
    `报告差异（前 5 条）：\n${bad.slice(0, 5).join("\n")}`,
  );
});

test("差分：记录里的档位读取/归一（含裸字符串旧记录）", async () => {
  await loadRef();
  const ref = refRecord!;
  const bad: string[] = [];

  const records: unknown[] = [
    undefined,
    null,
    {},
    [],
    { chunkLoad: undefined },
    { chunkLoad: null },
    { chunkLoad: "weak" },
    { chunkLoad: "inherit57" },
    { chunkLoad: "bogus" },
    { chunkLoad: { mode: "ticking-4" } },
    { chunkLoad: { mode: "bogus" } },
    { chunkLoad: { mode: "inherit57", extra: 1 } },
    { chunkLoad: [] },
  ];
  bad.push(
    ...compare(
      "chunkLoadOf",
      ref.chunkLoadOf as AnyFn,
      oursCL.chunkLoadOf as AnyFn,
      records.map((r) => [r]),
    ),
  );
  bad.push(
    ...compare(
      "chunkLoadConfigOf",
      ref.chunkLoadConfigOf as AnyFn,
      oursCL.chunkLoadConfigOf as AnyFn,
      records.map((r) => [r]),
    ),
  );

  const values: unknown[] = [
    undefined,
    null,
    [],
    "weak",
    "bogus",
    {},
    { mode: "inherit57" },
    { mode: "bogus" },
    { mode: "ticking-4", radius: 6 },
    42,
  ];
  bad.push(
    ...compare(
      "normalizeChunkLoad",
      ref.normalizeChunkLoad as AnyFn,
      oursCL.normalizeChunkLoad as AnyFn,
      values.map((v) => [v]),
    ),
  );
  bad.push(
    ...compare(
      "defaultChunkLoad",
      ref.defaultChunkLoad as AnyFn,
      oursCL.defaultChunkLoad as AnyFn,
      [[]],
    ),
  );

  assert.deepEqual(bad, [], `记录档位差异：\n${bad.join("\n")}`);
});
