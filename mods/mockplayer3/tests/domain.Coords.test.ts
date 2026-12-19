// ─── 坐标校验补口 domain 测试 ─────────────────────────────────────
// 覆盖参考实现 menu/coords.js 里本仓原先缺失的两道闸门（世界边界、高度范围）与
// 维度标识可用性校验。它们的共同点是「提前给出可读原因」：没有它们，超界坐标与坏维度
// 会在串行队列回调里失败，玩家侧完全不可见。
import test from "node:test";
import assert from "node:assert/strict";

import {
  WORLD_BORDER_LIMIT,
  WORLD_MAX_Y,
  WORLD_MIN_Y,
  checkHorizontalRange,
  formatCoordinates,
  isWithinWorldHeight,
  parseCoordString,
} from "../scripts/domain/Coords";
import { checkDimensionId } from "../scripts/domain/Location";

const ORIGIN = { x: 10, y: 64, z: -20 };

test("世界边界常量取实测值，不凑整", () => {
  assert.equal(WORLD_BORDER_LIMIT, 29999984, "凑整到 3000 万会多算 16 格");
  assert.equal(WORLD_MIN_Y, -64);
  assert.equal(WORLD_MAX_Y, 320);
});

test("水平边界：恰好在界内通过，超一格拒绝", () => {
  assert.equal(checkHorizontalRange({ x: WORLD_BORDER_LIMIT, z: 0 }).ok, true);
  assert.equal(checkHorizontalRange({ x: -WORLD_BORDER_LIMIT, z: 0 }).ok, true);
  assert.equal(
    checkHorizontalRange({ x: WORLD_BORDER_LIMIT + 1, z: 0 }).ok,
    false,
  );
  assert.equal(
    checkHorizontalRange({ x: 0, z: -WORLD_BORDER_LIMIT - 1 }).ok,
    false,
  );
  assert.match(
    checkHorizontalRange({ x: 0, z: WORLD_BORDER_LIMIT + 1 }).reason,
    /世界边界/,
  );
});

test("高度范围：-64..320 闭区间", () => {
  assert.equal(isWithinWorldHeight({ y: WORLD_MIN_Y }), true);
  assert.equal(isWithinWorldHeight({ y: WORLD_MAX_Y }), true);
  assert.equal(isWithinWorldHeight({ y: WORLD_MIN_Y - 0.5 }), false);
  assert.equal(isWithinWorldHeight({ y: WORLD_MAX_Y + 0.5 }), false);
});

test("parseCoordString：越界 X / 越界 Y 都给可读原因而不是抛错", () => {
  const far = parseCoordString(`${WORLD_BORDER_LIMIT + 5} 64 0`, ORIGIN);
  assert.equal(far.value, undefined);
  assert.match(far.error!, /世界边界/);

  const high = parseCoordString("0 1000 0", ORIGIN);
  assert.equal(high.value, undefined);
  assert.match(high.error!, /高度 1000 超出世界范围/);

  const low = parseCoordString("0 -100 0", ORIGIN);
  assert.match(low.error!, /超出世界范围/);
});

test("parseCoordString：相对写法与负小数仍在范围内时照常解析", () => {
  assert.deepEqual(parseCoordString("~ ~1 ~", ORIGIN).value, {
    x: 10,
    y: 65,
    z: -20,
  });
  assert.deepEqual(parseCoordString("-0.5 63.25 -16.1", ORIGIN).value, {
    x: -0.5,
    y: 63.25,
    z: -16.1,
  });
});

test("formatCoordinates：小数至多两位、整数不带小数点", () => {
  assert.equal(formatCoordinates({ x: 100, y: 64, z: -20 }), "100 64 -20");
  assert.equal(
    formatCoordinates({ x: 100.5, y: 64.25, z: -20.125 }),
    "100.5 64.25 -20.13",
  );
  assert.equal(formatCoordinates({ x: 0, y: 0, z: 0 }), "0 0 0");
});

test("checkDimensionId：能解析即通过，不能解析给可读原因", () => {
  const known = new Set(["minecraft:overworld", "mockplayer3:test"]);
  const canResolve = (id: string): boolean => known.has(id);

  assert.equal(checkDimensionId("minecraft:overworld", canResolve), "");
  assert.equal(
    checkDimensionId("mockplayer3:test", canResolve),
    "",
    "自定义维度同样合法",
  );
  assert.match(checkDimensionId("mockplayer3:nope", canResolve), /维度不可用/);
  assert.match(checkDimensionId("", canResolve), /非空字符串/);
  assert.match(checkDimensionId(undefined, canResolve), /非空字符串/);
  // 探测器抛错按不可用处理，不得抛穿到写入路径
  assert.match(
    checkDimensionId("minecraft:overworld", () => {
      throw new Error("boom");
    }),
    /维度不可用/,
  );
});
