// ─── 包声明测试：实体、维度、清单 ─────────────────────────────────
// 这些是「数据面」的契约：ticking 为什么免疫伤害、为什么不会掉下去、测试维度为什么在
// 1.21.130 上就存在——都写在 JSON 里，写错了单测全绿也照样在真机上出问题。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** 读模组内文件（测试 cwd 是模组根目录） */
function read(relative: string): string {
  return readFileSync(join(process.cwd(), relative), "utf8");
}

function readJson<T = Record<string, unknown>>(relative: string): T {
  return JSON.parse(read(relative)) as T;
}

const BP = "behavior_packs/mockplayer3";
const RP = "resource_packs/mockplayer3";

test("ticking 实体：标识、半径组件组与生成事件一一对应", () => {
  interface EntityJson {
    description: {
      identifier: string;
      is_spawnable: boolean;
      is_summonable: boolean;
    };
    component_groups: Record<
      string,
      {
        "minecraft:tick_world"?:
          { radius: number; never_despawn: boolean } | undefined;
      }
    >;
    events: Record<string, { add: { component_groups: string[] } }>;
  }

  const root = readJson<{
    format_version: string;
    "minecraft:entity": EntityJson;
  }>(`${BP}/entities/ticking.json`);
  const entity = root["minecraft:entity"];

  assert.equal(
    root.format_version,
    "1.21.100",
    "实体 schema 版本与 1.21.130 引擎兼容",
  );
  assert.equal(entity.description.identifier, "mockplayer3:ticking");
  assert.equal(
    entity.description.is_spawnable,
    false,
    "不得可生成（无刷怪蛋）",
  );
  // **`is_summonable` 必须为 true**：引擎的 `Dimension.spawnEntity` 走召唤路径，
  // 关掉它等于这个实体类型不存在（实测 `/summon` 报「意外的标识符」、脚本生成同样失败）。
  // 玩家仍无正常途径创建：没有刷怪蛋、也不在创造物品栏里
  assert.equal(
    entity.description.is_summonable,
    true,
    "spawnEntity 需要召唤路径",
  );

  const groupNames = Object.keys(entity.component_groups);
  assert.equal(groupNames.length, 5, "半径 2~6 各一组");

  for (const [groupName, group] of Object.entries(entity.component_groups)) {
    const tick = group["minecraft:tick_world"];
    assert.ok(tick, `${groupName} 必须带 tick_world`);
    assert.ok(
      tick.radius >= 2 && tick.radius <= 6,
      `${groupName} 的半径必须在 2~6`,
    );
    assert.equal(tick.never_despawn, true, `${groupName} 必须永不消失`);

    // 生成事件必须指向本组，且事件名里的半径与组件一致
    const eventName = `mockplayer3:set_r${tick.radius}`;
    assert.deepEqual(
      entity.events[eventName]?.add.component_groups,
      [groupName],
      `${eventName} 必须挂本组`,
    );
  }
});

test("ticking 实体：免伤、不可推、无重力、家族可落座、带容器", () => {
  const entity = readJson<{
    "minecraft:entity": {
      components: Record<string, unknown>;
    };
  }>(`${BP}/entities/ticking.json`)["minecraft:entity"];

  const components = entity.components as Record<
    string,
    Record<string, unknown>
  >;

  const sensor = components["minecraft:damage_sensor"] as {
    triggers: Array<{ cause: string; deals_damage: string }>;
  };
  assert.ok(sensor, "必须带 damage_sensor");
  assert.equal(sensor.triggers[0]!.cause, "all");
  assert.equal(sensor.triggers[0]!.deals_damage, "no", "必须免疫一切伤害");

  const pushable = components["minecraft:pushable"] as {
    is_pushable: boolean;
    is_pushable_by_piston: boolean;
  };
  assert.equal(pushable.is_pushable, false);
  assert.equal(pushable.is_pushable_by_piston, false);

  const physics = components["minecraft:physics"] as {
    has_gravity: boolean;
    has_collision: boolean;
  };
  assert.equal(physics.has_gravity, false, "必须悬空不落");
  assert.equal(physics.has_collision, false);

  const family = components["minecraft:type_family"] as { family: string[] };
  assert.ok(family.family.includes("mockplayer3_ticking"), "标记家族");
  assert.ok(
    family.family.includes("parrot_tame"),
    "落座白名单家族（否则 addRider 被拒）",
  );

  const inventory = components["minecraft:inventory"] as {
    inventory_size: number;
    private: boolean;
  };
  assert.equal(inventory.inventory_size, 27, "容器 27 格");
  assert.equal(inventory.private, true, "不得被漏斗抽取");

  assert.ok(components["minecraft:persistent"], "必须持久（不因距离消失）");
});

test("ticking 客户端实体：与服端标识一致，复用原版几何不新增贴图", () => {
  const client = readJson<{
    format_version: string;
    "minecraft:client_entity": {
      description: { identifier: string; geometry: Record<string, string> };
    };
  }>(`${RP}/entity/ticking.entity.json`)["minecraft:client_entity"];

  assert.equal(client.description.identifier, "mockplayer3:ticking");
  assert.equal(
    readJson<{ format_version: string }>(`${RP}/entity/ticking.entity.json`)
      .format_version,
    "1.8.0",
  );
  assert.equal(
    client.description.geometry.default,
    "geometry.parrot",
    "复用原版几何，不新增模型",
  );
});

test("测试维度：行为包声明、void 生成器、1.21.60 的 bounds 组件名", () => {
  const dimension = readJson<{
    format_version: string;
    "minecraft:dimension": {
      description: { identifier: string };
      components: Record<string, unknown>;
    };
  }>(`${BP}/dimensions/test.json`);

  assert.equal(
    dimension.format_version,
    "1.21.60",
    "1.26.50 那套 schema 的组件名会被静默忽略",
  );
  assert.equal(
    dimension["minecraft:dimension"].description.identifier,
    "mockplayer:test",
  );
  assert.ok(
    dimension["minecraft:dimension"].components["minecraft:generation"],
    "必须有生成器",
  );
  assert.ok(
    dimension["minecraft:dimension"].components["minecraft:dimension_bounds"],
    "必须用 dimension_bounds（不是 dimension_height）",
  );
  assert.equal(
    "minecraft:dimension_height" in dimension["minecraft:dimension"].components,
    false,
  );

  const raw = read(`${BP}/dimensions/test.json`);
  assert.equal(
    raw.includes("dimension_height"),
    false,
    "写错组件名不报错、只被静默忽略",
  );
});

test("行为包清单：最低版本 1.21.130，gametest 依赖只作类型与姿态来源", () => {
  const manifest = readJson<{
    header: { min_engine_version: number[] };
    dependencies: Array<{ module_name?: string; version?: string }>;
  }>(`${BP}/manifest.json`);

  assert.deepEqual(manifest.header.min_engine_version, [1, 21, 130]);
  const gametest = manifest.dependencies.find(
    (dep) => dep.module_name === "@minecraft/server-gametest",
  );
  assert.ok(
    gametest,
    "gametest 模块仍需要（SimulatedPlayer / spawnSimulatedPlayer）",
  );
  assert.equal(gametest.version, "beta");
});

test("旧装置结构文件已删净", () => {
  assert.equal(
    existsSync(
      join(process.cwd(), `${BP}/structures/mockplayer/void.mcstructure`),
    ),
    false,
    "装置已整体退场，结构文件不得留在包里",
  );
});
