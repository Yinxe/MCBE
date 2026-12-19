// ─── 传送门判定与安全停靠点 ────────────────────────────────────────
// 安全点规则（按参考行为）：在假人当前 x/z 上垂直向上，取第一个「本格与上方一格
// 都是空气」的位置。传送门不是空气，因此「不要停在门里」无需单独判 id。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import { safeSpotAbove, setPortalPorts } from "../scripts/engine/Portal";

test("安全点：跳过传送门所在层，向上取两格净空", () => {
  // 第 100/101 层是传送门（不是空气），第 102/103 层是空气 → 应返回 102
  const blocks = new Map<string, string>();
  const key = (y: number): string => `0,${y},0`;
  blocks.set(key(99), "minecraft:stone");
  blocks.set(key(100), "minecraft:portal");
  blocks.set(key(101), "minecraft:portal");
  blocks.set(key(102), "minecraft:air");
  blocks.set(key(103), "minecraft:air");

  setPortalPorts({
    getDimension: () => ({
      getBlock: ({ y }: { x: number; y: number; z: number }) =>
        blocks.has(key(y)) ? { typeId: blocks.get(key(y))! } : undefined,
    }),
  });

  const spot = safeSpotAbove("minecraft:overworld", {
    x: 0.5,
    y: 99.9,
    z: 0.5,
  });
  assert.deepEqual(spot, { x: 0, y: 102, z: 0 }, "必须停在门上方，而不是门里");
  setPortalPorts(undefined);
});

test("安全点：全程实心时返回 undefined（保持原地）", () => {
  setPortalPorts({
    getDimension: () => ({ getBlock: () => ({ typeId: "minecraft:stone" }) }),
  });
  assert.equal(
    safeSpotAbove("minecraft:overworld", { x: 0, y: 64, z: 0 }),
    undefined,
  );
  setPortalPorts(undefined);
});

test("安全点：碰撞体积触到门方块时必须继续向上（不只看脚下方块）", () => {
  // 101 是空气，但 102 是门方块：碰撞箱（0.1 高）落在 101 中心时只覆盖 101，
  // 因此应返回 101；把碰撞箱抬高到 101.45 才会覆盖 101 与 102。
  const blocks = new Map<string, string>();
  const key = (y: number): string => `0,${y},0`;
  blocks.set(key(100), "minecraft:portal");
  blocks.set(key(101), "minecraft:air");
  blocks.set(key(102), "minecraft:portal");

  setPortalPorts({
    getDimension: () => ({
      getBlock: ({ y }: { x: number; y: number; z: number }) =>
        blocks.has(key(y)) ? { typeId: blocks.get(key(y))! } : undefined,
    }),
  });

  // 从 100 起：100 是门 → 跳过；101 是空气且碰撞箱只占 101 → 返回 101
  assert.deepEqual(
    safeSpotAbove("minecraft:overworld", { x: 0.5, y: 100, z: 0.5 }),
    {
      x: 0,
      y: 101,
      z: 0,
    },
  );
  setPortalPorts(undefined);
});

test("安全点：跳过门方块与门框实心块，停在框顶之上", () => {
  // y=69..71 门方块；y=72 黑曜石框顶；y=73/74 空气
  const solid = new Set([69, 70, 71, 72]);
  setPortalPorts({
    getDimension: () => ({
      getBlock: ({ y }: { x: number; y: number; z: number }) => {
        if (solid.has(y))
          return {
            typeId: y >= 72 ? "minecraft:obsidian" : "minecraft:portal",
          };
        return { typeId: "minecraft:air" };
      },
    }),
  });

  const spot = safeSpotAbove("mockplayer:test", { x: 0.5, y: 69, z: 0.5 });
  assert.deepEqual(
    spot,
    { x: 0, y: 73, z: 0 },
    "必须越过门与框顶，落在全空气层",
  );
  setPortalPorts(undefined);
});

test("安全点：框顶再高一格实心时继续上移", () => {
  const solid = new Set([69, 70, 71, 72, 73]);
  setPortalPorts({
    getDimension: () => ({
      getBlock: ({ y }: { x: number; y: number; z: number }) =>
        solid.has(y)
          ? { typeId: y >= 72 ? "minecraft:obsidian" : "minecraft:portal" }
          : { typeId: "minecraft:air" },
    }),
  });

  const spot = safeSpotAbove("mockplayer:test", { x: 0.5, y: 69, z: 0.5 });
  assert.deepEqual(spot, { x: 0, y: 74, z: 0 });
  setPortalPorts(undefined);
});
