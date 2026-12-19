// ─── 坐标点与区块判据 domain 测试 ─────────────────────────────────
// 覆盖点模块（校验/构造/相等/格式化）与三处最易错口径：区块坐标向下取整（含负数）、
// 跨越判据是三元组而非精确坐标、载荷自带维度使跨维度同坐标可读出差异。
import test from "node:test";
import assert from "node:assert/strict";

import {
  CHUNK_SIZE,
  DEFAULT_DIMENSION_ID,
  buildPositionChangePayload,
  chunkCoordOf,
  chunkOf,
  clonePoint,
  createPoint,
  crossesChunk,
  formatPoint,
  pointEquals,
  pointOf,
  sameDimension,
  validatePoint,
} from "../scripts/domain/Location";

const OVERWORLD = "minecraft:overworld";

test("validatePoint：非有限数与非空维度都拦下，小数合法", () => {
  assert.equal(
    validatePoint({ x: 1.5, y: 64, z: -3.25, dimensionId: OVERWORLD }).ok,
    true,
    "小数不被取整",
  );
  assert.equal(
    validatePoint({ x: Number.NaN, y: 64, z: 0, dimensionId: OVERWORLD }).ok,
    false,
  );
  assert.equal(
    validatePoint({
      x: 0,
      y: Number.POSITIVE_INFINITY,
      z: 0,
      dimensionId: OVERWORLD,
    }).ok,
    false,
  );
  assert.equal(
    validatePoint({ x: 0, y: 64, z: 0, dimensionId: "" }).ok,
    false,
    "维度必须非空",
  );
  assert.equal(validatePoint({ x: 0, y: 64, z: 0 }).ok, false);
  assert.equal(validatePoint(null).ok, false);
  assert.ok(
    validatePoint({ x: 0, y: 64, z: 0, dimensionId: "" }).reason.length > 0,
  );
});

test("createPoint：缺省主世界；非法输入抛错", () => {
  assert.deepEqual(createPoint({ x: 1, y: 2, z: 3 }), {
    x: 1,
    y: 2,
    z: 3,
    dimensionId: DEFAULT_DIMENSION_ID,
  });
  assert.equal(
    createPoint({ x: 1, y: 2, z: 3 }, "mockplayer3:test").dimensionId,
    "mockplayer3:test",
  );
  assert.throws(() => createPoint({ x: Number.NaN, y: 2, z: 3 }), /坐标非法/);
});

test("pointOf：缺 y 补 0、缺维度补空串，缺水平坐标返回 undefined", () => {
  assert.deepEqual(pointOf({ x: 1, z: 2 }), {
    x: 1,
    y: 0,
    z: 2,
    dimensionId: "",
  });
  assert.deepEqual(pointOf({ x: 1, y: 5, z: 2 }, "minecraft:nether"), {
    x: 1,
    y: 5,
    z: 2,
    dimensionId: "minecraft:nether",
  });
  assert.equal(pointOf({ y: 5, z: 2 }), undefined);
  assert.equal(pointOf({ x: 1, y: 5 }), undefined);
  assert.equal(pointOf(undefined), undefined);
});

test("clonePoint：深复制，改副本不影响原件", () => {
  const original = createPoint({ x: 1, y: 2, z: 3 });
  const copy = clonePoint(original);
  copy.x = 99;
  assert.equal(original.x, 1);
  assert.notEqual(copy, original);
});

test("pointEquals：精确相等，微小位移也算不同", () => {
  const a = { x: 0.5, y: 64, z: 0.5, dimensionId: OVERWORLD };
  assert.equal(pointEquals(a, { ...a }), true);
  assert.equal(
    pointEquals(a, { ...a, x: 0.50001 }),
    false,
    "极小位移也要写回记录",
  );
  assert.equal(pointEquals(a, { ...a, y: 63.9 }), false, "掉下去算位置变化");
  assert.equal(
    pointEquals(a, { ...a, dimensionId: "minecraft:the_end" }),
    false,
  );
  assert.equal(pointEquals(a, null), false);
});

test("sameDimension：只比维度", () => {
  const a = { x: 0, y: 0, z: 0, dimensionId: OVERWORLD };
  assert.equal(
    sameDimension(a, { x: 999, y: 100, z: -5, dimensionId: OVERWORLD }),
    true,
  );
  assert.equal(
    sameDimension(a, { ...a, dimensionId: "minecraft:nether" }),
    false,
  );
  assert.equal(sameDimension(a, undefined), false);
});

test("formatPoint：保留小数，未设定时给可读占位", () => {
  assert.equal(
    formatPoint({ x: 10.5, y: 64, z: -3.25, dimensionId: OVERWORLD }),
    "10.50, 64.00, -3.25 @ minecraft:overworld",
  );
  assert.equal(
    formatPoint({ x: 1, y: 2, z: 3, dimensionId: OVERWORLD }, 0),
    "1, 2, 3 @ minecraft:overworld",
  );
  assert.equal(formatPoint(undefined), "未设定");
});

test("区块坐标：按 16 向下取整，负数也向下", () => {
  assert.equal(CHUNK_SIZE, 16);
  assert.equal(chunkCoordOf(15.9), 0, "15.9 仍属区块 0，四舍五入会错成 1");
  assert.equal(chunkCoordOf(16), 1);
  assert.equal(chunkCoordOf(-0.5), -1, "负半轴向下，不是向零取整");
  assert.equal(chunkCoordOf(-16.1), -2);
});

test("crossesChunk：同区块不跨、跨区块跨、换维度必跨、缺坐标不跨", () => {
  const base = { x: 0, y: 64, z: 0, dimensionId: OVERWORLD };

  assert.equal(crossesChunk(base, { ...base, x: 15.9 }), false);
  assert.equal(
    crossesChunk(base, { ...base, y: 200 }),
    false,
    "同列不同高度不迁移",
  );
  assert.equal(crossesChunk(base, { ...base, x: 16 }), true);
  assert.equal(
    crossesChunk(base, { ...base, dimensionId: "minecraft:nether" }),
    true,
  );
  assert.equal(crossesChunk(base, undefined), false);
});

test("chunkOf：带维度的区块三元组", () => {
  assert.deepEqual(chunkOf({ x: 31, y: 70, z: -1, dimensionId: OVERWORLD }), {
    chunkX: 1,
    chunkZ: -1,
    dimensionId: OVERWORLD,
  });
  assert.equal(chunkOf({ y: 64 }), undefined);
});

test("载荷：跨维度同坐标可读出差异，判据随载荷给出", () => {
  const payload = buildPositionChangePayload(
    7,
    { x: 8, y: 64, z: 8, dimensionId: OVERWORLD },
    {
      x: 8,
      y: 64,
      z: 8,
      dimensionId: "minecraft:nether",
    },
  );
  assert.ok(payload);
  assert.equal(payload.botId, 7);
  assert.notEqual(payload.from.dimensionId, payload.to.dimensionId);
  assert.equal(payload.crossesChunk, true);
});

test("载荷：同区块移动标明未跨越，字段完整", () => {
  const payload = buildPositionChangePayload(
    3,
    { x: 0, y: 64, z: 0, dimensionId: OVERWORLD },
    {
      x: 10,
      y: 64,
      z: 10,
      dimensionId: OVERWORLD,
    },
  );
  assert.ok(payload);
  assert.equal(payload.crossesChunk, false);
  assert.deepEqual(Object.keys(payload).sort(), [
    "botId",
    "crossesChunk",
    "from",
    "to",
  ]);
  for (const point of [payload.from, payload.to]) {
    for (const key of ["x", "y", "z", "dimensionId"])
      assert.ok(key in point, `缺字段 ${key}`);
  }
});

test("载荷：坐标不完整时不给载荷", () => {
  assert.equal(
    buildPositionChangePayload(1, undefined, {
      x: 0,
      y: 0,
      z: 0,
      dimensionId: OVERWORLD,
    }),
    undefined,
  );
  assert.equal(
    buildPositionChangePayload(
      1,
      { x: 0, y: 0, z: 0, dimensionId: OVERWORLD },
      { x: 1 },
    ),
    undefined,
  );
});
