// ─── 常加载档位 domain 测试 ───────────────────────────────────────
// 覆盖四类最容易写错的地方：合并档位的半径不是字符串解析、层集合差要能同时产出
// 多个动作、非法取值必须回退 `none`（不能回退成会加载的档位）、播种矩形必须精确
// 覆盖 (2r+1)² 个区块。
import test from "node:test";
import assert from "node:assert/strict";

import {
  AREA_ID_PREFIX,
  APPLY_TIMING,
  CHUNK_LOAD_HINT,
  CHUNK_LOAD_LABEL,
  CHUNK_LOAD_MODE,
  CHUNK_LOAD_MODES,
  CHUNK_LOAD_ACTION,
  CHUNK_TRANSITION,
  FORM_DEFAULT_CHUNK_LOAD,
  INHERIT_AREA_RADIUS,
  PARK_POINT,
  SEED_TIMEOUT_TICKS,
  TICKED_CHUNKS,
  WORK_AREA_ID_PREFIX,
  areaIdOf,
  checkChunkLoad,
  checkSeedRect,
  chunkLoadDeferNotice,
  chunkLoadLayersOf,
  chunkLoadOf,
  defersChunkLoad,
  isSeedTimedOut,
  isValidMode,
  needsInheritLayer,
  needsLoadAnchor,
  needsTickingLayer,
  needsWindowAnchor,
  parkPoint,
  planChunkLoadApply,
  seedRectOf,
  tallyChunks,
  tickingModeOf,
  tickingRadiusOf,
  transitionOf,
  transitionPlanOf,
  workAreaIdOf,
} from "../scripts/domain/ChunkLoad";

const OVERWORLD = "minecraft:overworld";

test("档位集合：7 档齐全、顺序固定、每档都有标签与说明", () => {
  assert.deepEqual(
    [...CHUNK_LOAD_MODES],
    [
      "none",
      "weak",
      "inherit57",
      "ticking-2_3",
      "ticking-4",
      "ticking-5",
      "ticking-6",
    ],
  );
  for (const mode of CHUNK_LOAD_MODES) {
    assert.ok(CHUNK_LOAD_LABEL[mode], `缺标签：${mode}`);
    assert.ok(CHUNK_LOAD_HINT[mode], `缺说明：${mode}`);
  }
});

test("isValidMode：非法取值一律 false", () => {
  assert.equal(isValidMode("ticking-4"), true);
  for (const bad of [
    "ticking-2",
    "ticking-7",
    "inherit81",
    "",
    null,
    undefined,
    4,
    {},
  ]) {
    assert.equal(isValidMode(bad), false, `应判非法：${String(bad)}`);
  }
});

test("半径映射：合并档位取 3，不从档位名解析", () => {
  assert.equal(
    tickingRadiusOf("ticking-2_3"),
    3,
    "后缀 2_3 不是整数，解析法会失败",
  );
  assert.equal(tickingRadiusOf("ticking-4"), 4);
  assert.equal(tickingRadiusOf("ticking-6"), 6);
  assert.equal(tickingRadiusOf("weak"), undefined);
  assert.equal(tickingRadiusOf("none"), undefined);

  assert.equal(
    tickingModeOf(3),
    "ticking-2_3",
    "半径 3 反查必须是合并档，不能拼成 ticking-3",
  );
  assert.equal(tickingModeOf(6), "ticking-6");
  assert.equal(
    tickingModeOf(2),
    undefined,
    "半径 2 已并入合并档，不存在独立档位",
  );
  assert.equal(tickingModeOf(7), undefined);
  assert.equal(tickingModeOf(3.5), undefined);
});

test("层判定：三层各有一个判据，弱加载是常开底座", () => {
  assert.equal(needsLoadAnchor("none"), false);
  for (const mode of CHUNK_LOAD_MODES.filter((m) => m !== "none")) {
    assert.equal(needsLoadAnchor(mode), true, `${mode} 应需要加载中心`);
  }

  assert.equal(needsInheritLayer("inherit57"), true);
  assert.equal(needsInheritLayer("ticking-4"), false);
  assert.equal(needsTickingLayer("ticking-4"), true);
  assert.equal(needsTickingLayer("inherit57"), false);
});

test("层展开表：none 无层、weak 只有底座、inherit57 叠继承、ticking 叠实体", () => {
  assert.deepEqual(chunkLoadLayersOf("none"), {
    weak: false,
    inherit: false,
    tickingRadius: undefined,
  });
  assert.deepEqual(chunkLoadLayersOf("weak"), {
    weak: true,
    inherit: false,
    tickingRadius: undefined,
  });
  assert.deepEqual(chunkLoadLayersOf("inherit57"), {
    weak: true,
    inherit: true,
    tickingRadius: undefined,
  });
  assert.deepEqual(chunkLoadLayersOf("ticking-4"), {
    weak: true,
    inherit: false,
    tickingRadius: 4,
  });
  assert.deepEqual(chunkLoadLayersOf("ticking-2_3"), {
    weak: true,
    inherit: false,
    tickingRadius: 3,
  });
});

test("转换计划：一次变化可以含多个动作", () => {
  const toTicking = transitionPlanOf("inherit57", "ticking-4");
  assert.deepEqual(
    toTicking.actions.sort(),
    [CHUNK_LOAD_ACTION.ADD_TICKING, CHUNK_LOAD_ACTION.DROP_INHERIT].sort(),
    "必须同时删继承层与加实体层；归成一类会丢动作",
  );

  const bigger = transitionPlanOf("ticking-2_3", "ticking-5");
  assert.deepEqual(
    bigger.actions,
    [CHUNK_LOAD_ACTION.DROP_TICKING, CHUNK_LOAD_ACTION.ADD_TICKING],
    "半径变化是层的替换，且先删后加",
  );

  assert.deepEqual(
    transitionPlanOf("ticking-4", "ticking-4").actions,
    [],
    "半径没变不重建",
  );
  assert.deepEqual(transitionPlanOf("none", "weak").actions, [
    CHUNK_LOAD_ACTION.ENGAGE,
  ]);
  assert.deepEqual(transitionPlanOf("weak", "none").actions, [
    CHUNK_LOAD_ACTION.RELEASE,
  ]);
  assert.deepEqual(
    transitionPlanOf("inherit57", "weak").actions,
    [CHUNK_LOAD_ACTION.DROP_INHERIT],
    "降档只拆继承层，弱加载底座保留",
  );
  assert.deepEqual(
    transitionPlanOf("ticking-4", "inherit57").actions.sort(),
    [CHUNK_LOAD_ACTION.ADD_INHERIT, CHUNK_LOAD_ACTION.DROP_TICKING].sort(),
  );
});

test("转换分类：inherit57 → weak 不是释放", () => {
  assert.equal(transitionOf("none", "none"), CHUNK_TRANSITION.NONE);
  assert.equal(transitionOf("weak", "none"), CHUNK_TRANSITION.RELEASE);
  assert.equal(
    transitionOf("inherit57", "weak"),
    CHUNK_TRANSITION.DROP_INHERIT,
  );
  assert.equal(transitionOf("weak", "inherit57"), CHUNK_TRANSITION.ADD_INHERIT);
  assert.equal(
    transitionOf("ticking-2_3", "ticking-6"),
    CHUNK_TRANSITION.ENGAGE,
  );
});

test("checkChunkLoad：拒绝裸字符串、缺 mode、非对象、数组、非法取值", () => {
  const bad = ["inherit57", {}, { mode: "ticking-7" }, null, 42, ["weak"]];
  for (const value of bad) {
    const error = checkChunkLoad(value);
    assert.ok(error.length > 0, `应报错：${JSON.stringify(value)}`);
  }
  // 非法取值的错误串必须列出全部合法取值，否则玩家不知道该填什么
  assert.match(checkChunkLoad({ mode: "ticking-7" }), /none/);
  assert.match(checkChunkLoad({ mode: "ticking-7" }), /ticking-2_3/);

  assert.equal(checkChunkLoad({ mode: "inherit57" }), "");
});

test("chunkLoadOf：坏记录一律回退 none，不得回退成会加载的档位", () => {
  assert.equal(chunkLoadOf({ chunkLoad: { mode: "ticking-6" } }), "ticking-6");
  // **裸字符串是合法的旧写法**（参考 record.js:401）：有效值直接采用，非法值回退 none
  assert.equal(
    chunkLoadOf({ chunkLoad: "weak" }),
    "weak",
    "旧记录的裸字符串必须被识别",
  );
  assert.equal(
    chunkLoadOf({ chunkLoad: "bogus" }),
    "none",
    "非法字符串回退 none",
  );
  for (const record of [
    {},
    { chunkLoad: undefined },
    { chunkLoad: {} },
    { chunkLoad: { mode: "bogus" } },
    null,
    undefined,
    5,
  ]) {
    assert.equal(
      chunkLoadOf(record),
      "none",
      `应回退 none：${JSON.stringify(record)}`,
    );
  }
});

test("TICKED_CHUNKS：数值与实测一致，半径 6 是 165 不是 169", () => {
  assert.equal(TICKED_CHUNKS["none"], 0);
  assert.equal(TICKED_CHUNKS["weak"], 3);
  assert.equal(TICKED_CHUNKS["inherit57"], 57);
  assert.equal(TICKED_CHUNKS["ticking-2_3"], 49, "按实际半径 3 的 (2r+1)² 计");
  assert.equal(TICKED_CHUNKS["ticking-4"], 81);
  assert.equal(TICKED_CHUNKS["ticking-5"], 121);
  assert.equal(TICKED_CHUNKS["ticking-6"], 165, "缺四角：169 - 4");
});

test("播种矩形：r=4 精确覆盖 9×9 区块，负坐标向下取整", () => {
  const rect = seedRectOf(0.5, -0.5, INHERIT_AREA_RADIUS, 64);
  assert.ok(rect);
  assert.equal(
    rect.to.x - rect.from.x + 1,
    (2 * 4 + 1) * 16,
    "跨度必须是 9 个区块",
  );
  assert.equal(rect.from.x, -64, "中心区块 + 半径 4");
  assert.equal(rect.from.z, -80, "-0.5 属区块 -1，再外扩 4");
  assert.equal(checkSeedRect(rect, INHERIT_AREA_RADIUS), "", "自检必须通过");
  assert.equal(seedRectOf(Number.NaN, 0, 4, 0), undefined);
});

test("checkSeedRect：未对齐、跨度过大过小、缺角点都报错", () => {
  assert.match(checkSeedRect(undefined, 4), /缺失/);
  assert.match(
    checkSeedRect(
      { from: { x: 1, y: 0, z: 0 }, to: { x: 144, y: 0, z: 143 } },
      4,
    ),
    /未对齐/,
  );
  assert.match(
    checkSeedRect(
      { from: { x: 0, y: 0, z: 0 }, to: { x: 127, y: 0, z: 143 } },
      4,
    ),
    /跨度/,
  );
});

test("播种超时：到上限即超时，刻数倒退（跨会话重置）也算超时", () => {
  assert.equal(isSeedTimedOut(100, 150), false);
  assert.equal(isSeedTimedOut(100, 100 + SEED_TIMEOUT_TICKS - 1), false);
  assert.equal(isSeedTimedOut(100, 100 + SEED_TIMEOUT_TICKS), true);
  assert.equal(
    isSeedTimedOut(500, 20),
    true,
    "currentTick 重置后差值恒负，按超时处理",
  );
  assert.equal(isSeedTimedOut(Number.NaN, 10), true);
});

test("生效时机：离线延后、待重生只释放、在线立即", () => {
  assert.equal(planChunkLoadApply(undefined), APPLY_TIMING.DEFERRED);
  assert.equal(
    planChunkLoadApply({ online: false, usable: false }),
    APPLY_TIMING.DEFERRED,
  );
  assert.equal(
    planChunkLoadApply({ online: true, usable: false }),
    APPLY_TIMING.RELEASE_ONLY,
  );
  assert.equal(
    planChunkLoadApply({ online: true, usable: true }),
    APPLY_TIMING.IMMEDIATE,
  );
});

test("是否延后：纯释放与无变化都不算延后", () => {
  assert.equal(
    defersChunkLoad(APPLY_TIMING.IMMEDIATE, CHUNK_TRANSITION.ADD_INHERIT),
    false,
  );
  assert.equal(
    defersChunkLoad(APPLY_TIMING.RELEASE_ONLY, CHUNK_TRANSITION.RELEASE),
    false,
    "待重生度降档是立即生效，报延后会骗玩家",
  );
  assert.equal(
    defersChunkLoad(APPLY_TIMING.DEFERRED, CHUNK_TRANSITION.NONE),
    false,
  );
  assert.equal(
    defersChunkLoad(APPLY_TIMING.DEFERRED, CHUNK_TRANSITION.ADD_INHERIT),
    true,
  );
  assert.match(chunkLoadDeferNotice(APPLY_TIMING.DEFERRED), /下次上线/);
  assert.equal(
    chunkLoadDeferNotice(APPLY_TIMING.IMMEDIATE),
    "",
    "立即生效不打扰玩家",
  );
});

test("重生窗口：跨区块才切、同区块不切、none 档不切", () => {
  const death = { x: 0, y: 64, z: 0, dimensionId: OVERWORLD };
  assert.equal(needsWindowAnchor("weak", death, { ...death, x: 100 }), true);
  assert.equal(
    needsWindowAnchor("weak", death, { ...death, x: 8 }),
    false,
    "同区块含偏移不切",
  );
  assert.equal(
    needsWindowAnchor("weak", death, {
      ...death,
      dimensionId: "minecraft:nether",
    }),
    true,
  );
  assert.equal(
    needsWindowAnchor("none", death, { ...death, x: 100 }),
    false,
    "none 档设置等于变 weak",
  );
  assert.equal(
    needsWindowAnchor("ticking-4", death, { ...death, z: -100 }),
    true,
  );
});

test("停泊点：主世界原点，取用返回新对象", () => {
  assert.deepEqual(
    { ...PARK_POINT },
    { x: 0, y: 0, z: 0, dimensionId: OVERWORLD },
  );
  const a = parkPoint();
  a.x = 999;
  assert.equal(PARK_POINT.x, 0, "共享常量不得被调用方改到");
});

test("区标识：前缀单点定义，继承层与作业保活区互不冲突", () => {
  assert.equal(AREA_ID_PREFIX, "mp_tc_");
  assert.equal(areaIdOf(7), "mp_tc_7");
  assert.notEqual(workAreaIdOf(7), areaIdOf(7));
  assert.ok(workAreaIdOf(7).startsWith(WORK_AREA_ID_PREFIX));
});

test("统计：按 ticked 区块数累加，非法档位不计入", () => {
  const result = tallyChunks([
    { chunkLoad: { mode: "inherit57" } },
    { chunkLoad: { mode: "weak" } },
    { chunkLoad: { mode: "bogus" } },
    { chunkLoad: undefined },
  ]);
  assert.equal(result.total, 60);
  assert.equal(result.count, 2);
  assert.equal(result.byMode["inherit57"], 57);
});

test("表单默认档位与记录兜底不同源", () => {
  assert.equal(FORM_DEFAULT_CHUNK_LOAD, CHUNK_LOAD_MODE.INHERIT57);
  assert.equal(chunkLoadOf({}), CHUNK_LOAD_MODE.NONE);
});
