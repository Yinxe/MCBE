// ─── 加载范围图视觉模型测试 ───────────────────────────────────────
// 这一组盯住规格里那几条「看起来只是画图、其实决定玩家能否读出真相」的约束：
// 窗口固定画满、五类格子共用同一字符、红色只在弱加载档位、玩家所在格只标一格、
// 优先级固定、tick 必须声明是推导值。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  VIEW_AXIS_HINT,
  VIEW_CELL,
  VIEW_COLOR,
  VIEW_RINGS,
  VIEW_SYMBOL,
  buildViewGrid,
  buildViewReport,
  isPlayerChunk,
  isTickedChunk,
  outermostLoadedRing,
  overflowsWindow,
  ringOf,
  ringSizeOf,
  ringStatsOf,
  toViewCells,
} from "../scripts/domain/ChunkLoad";

const OVERWORLD = "minecraft:overworld";

/** 构造一个全未加载的 (2R+1)² 网格 */
function emptyGrid(rings: number): boolean[][] {
  const size = rings * 2 + 1;
  return Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );
}

/**
 * 把以窗口中心为心的 `radius` 环方形区域标为已加载。
 *
 * 中心恒是 `VIEW_RINGS`（网格正中）；把半径当中心用是这类测试最常见的错。
 */
function markCircle(grid: boolean[][], radius: number): void {
  const mid = VIEW_RINGS;
  for (let dz = -radius; dz <= radius; dz += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      grid[mid + dz]![mid + dx] = true;
    }
  }
}

test("窗口环数：17×17 = 289 格", () => {
  assert.equal(VIEW_RINGS, 8);
  const grid = emptyGrid(VIEW_RINGS);
  assert.equal(grid.length, 17);
  assert.equal(grid[0]!.length, 17);
});

test("环：切比雪夫距离，第 n 环 8n 格", () => {
  assert.equal(ringOf(3, -2), 3);
  assert.equal(ringOf(-4, 4), 4);
  assert.equal(ringSizeOf(0), 1);
  assert.equal(ringSizeOf(4), 32);
  assert.equal(ringSizeOf(-1), 0);
});

test("逐环统计：满圆时 0..4 环全部命中理论值", () => {
  const grid = emptyGrid(VIEW_RINGS);
  markCircle(grid, 4);
  const stats = ringStatsOf(grid);
  for (let ring = 0; ring <= 4; ring += 1) {
    assert.equal(stats[ring]!.loaded, ringSizeOf(ring), `第 ${ring} 环`);
  }
  assert.equal(stats[5]!.loaded, 0);
  assert.equal(outermostLoadedRing(grid), 4);
});

test("溢出判定：最外环有加载才算可能超出", () => {
  const inner = emptyGrid(VIEW_RINGS);
  markCircle(inner, 4);
  assert.equal(overflowsWindow(inner), false);

  const outer = emptyGrid(VIEW_RINGS);
  outer[0]![0] = true;
  assert.equal(overflowsWindow(outer), true);
});

test("被 tick 推导：弱加载只中心 3 格，继承与 ticking 加载即 tick", () => {
  const center = { chunkX: 0, chunkZ: 0 };
  assert.equal(isTickedChunk("none", center, center), false);
  assert.equal(isTickedChunk("weak", center, { chunkX: 1, chunkZ: 0 }), true);
  assert.equal(isTickedChunk("weak", center, { chunkX: -1, chunkZ: 0 }), true);
  assert.equal(
    isTickedChunk("weak", center, { chunkX: 2, chunkZ: 0 }),
    false,
    "X 偏移超 1 不再 tick",
  );
  assert.equal(
    isTickedChunk("weak", center, { chunkX: 0, chunkZ: 1 }),
    false,
    "不同 Z 行不 tick",
  );
  assert.equal(
    isTickedChunk("inherit57", center, { chunkX: 5, chunkZ: 5 }),
    true,
  );
  assert.equal(
    isTickedChunk("ticking-4", center, { chunkX: 5, chunkZ: 5 }),
    true,
  );
  assert.equal(
    isTickedChunk("bogus", center, center),
    false,
    "非法档位退到未 tick，不抛错",
  );
});

test("四态网格：弱加载档出现「已加载未 tick」，继承档没有", () => {
  const grid = emptyGrid(VIEW_RINGS);
  markCircle(grid, 2); // 弱加载实际覆盖远大于 tick 区
  const weak = toViewCells(grid, "weak", { chunkX: 0, chunkZ: 0 });
  const weakIdle = weak.flat().filter((cell) => cell === VIEW_CELL.LOADED_IDLE);
  assert.ok(weakIdle.length > 0, "弱加载应出现红色格");

  const inherit = toViewCells(grid, "inherit57", { chunkX: 0, chunkZ: 0 });
  assert.equal(
    inherit.flat().filter((cell) => cell === VIEW_CELL.LOADED_IDLE).length,
    0,
    "继承档加载即 tick，不得出现红色",
  );
});

test("玩家所在格只标一格，且优先于已加载", () => {
  const grid = emptyGrid(VIEW_RINGS);
  markCircle(grid, 1);
  const mid = VIEW_RINGS;
  const playerChunks = [{ chunkX: 1, chunkZ: 0 }];
  const cells = toViewCells(
    grid,
    "weak",
    { chunkX: 0, chunkZ: 0 },
    playerChunks,
  );

  const playerCells = cells
    .flat()
    .filter((cell) => cell === VIEW_CELL.UNDER_PLAYER);
  assert.equal(playerCells.length, 1, "只标玩家实际所在的一格，不扩散");
  assert.equal(cells[mid]![mid + 1], VIEW_CELL.UNDER_PLAYER);

  assert.equal(isPlayerChunk(playerChunks, { chunkX: 1, chunkZ: 0 }), true);
  assert.equal(isPlayerChunk(playerChunks, { chunkX: 1, chunkZ: 1 }), false);
  assert.equal(isPlayerChunk(undefined, { chunkX: 0, chunkZ: 0 }), false);
});

test("渲染：全图同一字符，中心格恒为紫色", () => {
  const grid = emptyGrid(VIEW_RINGS);
  markCircle(grid, 1);
  const lines = buildViewGrid(
    toViewCells(grid, "weak", { chunkX: 0, chunkZ: 0 }),
  );

  assert.equal(lines.length, 17);
  const stripped = lines.map((line) => line.replace(/§./g, ""));
  for (const row of stripped) {
    assert.equal(row.length, 17, "每行 17 个格子字符");
    assert.equal(new Set(row).size, 1, "只用同一个字符");
    assert.equal(row, VIEW_SYMBOL.CELL.repeat(17));
  }
  assert.ok(lines[VIEW_RINGS]!.includes(VIEW_COLOR.center), "中心格用紫色");
});

test("报告：五段齐全且顺序固定", () => {
  const grid = emptyGrid(VIEW_RINGS);
  markCircle(grid, 4);
  const lines = buildViewReport({
    name: "矿工",
    botId: 7,
    dimensionId: OVERWORLD,
    position: { x: 0.5, y: 64, z: -0.5 },
    chunkX: 0,
    chunkZ: -1,
    grid,
    mode: "inherit57",
    modeLabel: "继承 57 区块",
    ticked: 57,
  });

  const text = lines.join("\n");
  assert.match(lines[0]!, /加载范围/);
  assert.match(text, /坐标/);
  assert.match(text, /区块/);
  assert.match(text, /维度/);
  assert.match(text, /共 81 个区块已加载/);
  assert.match(text, /继承 57 区块/);
  assert.match(text, /分布图/);
  assert.match(text, /右为 X\+，下为 Z\+/);
  assert.match(text, /tick 状态由档位推导/);
  assert.match(text, /红色.*只在弱加载档位出现/);
  assert.match(text, /假人 > 真人玩家 > 已加载 > 未加载/);
  assert.ok(lines.includes(""), "段之间要有空行");

  // 顺序：标题在前，图例在后
  const titleIndex = lines.findIndex((line) => line.includes("加载范围"));
  const gridIndex = lines.findIndex((line) => line.includes("分布图"));
  const legendIndex = lines.findIndex((line) => line.includes("假人"));
  assert.ok(titleIndex < gridIndex && gridIndex < legendIndex);
});

test("报告：无实体时标注中心来源", () => {
  const lines = buildViewReport({
    name: "矿工",
    botId: 7,
    dimensionId: OVERWORLD,
    position: { x: 0, y: 64, z: 0 },
    chunkX: 0,
    chunkZ: 0,
    grid: emptyGrid(VIEW_RINGS),
    mode: "none",
    modeLabel: "不加载",
    ticked: 0,
    centerFromRecord: true,
  });
  assert.match(lines.join("\n"), /来源.*记录位置/);
});

test("报告：溢出时追加提示", () => {
  const grid = emptyGrid(VIEW_RINGS);
  grid[0]![0] = true;
  const lines = buildViewReport({
    name: "矿工",
    botId: 7,
    dimensionId: OVERWORLD,
    position: { x: 0, y: 64, z: 0 },
    chunkX: 0,
    chunkZ: 0,
    grid,
    mode: "weak",
    modeLabel: "弱加载",
    ticked: 3,
  });
  assert.match(lines.join("\n"), /最外环仍有加载/);
});

test("报告：轴向说明不含箭头字符（避免 fallback 字体错位）", () => {
  assert.ok(!VIEW_AXIS_HINT.includes("→"));
  assert.ok(!VIEW_AXIS_HINT.includes("↓"));
});
