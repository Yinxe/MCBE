// ─── 顺序策略测试：把「参考要求的步骤顺序」固化成源码断言 ─────────
// 这些顺序都是实机踩过坑后修好的（释放先于移除、基线先于延迟、等满再删、
// 窗口自开自关、碰门先解体再让路）。行为测试覆盖不到的「顺序」由这里兜底，
// 防止后续重排代码时悄悄退化。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(process.cwd());
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

/** 断言 a 在 b 之前出现（都必须在） */
/** 空白不敏感的包含判定：格式化不该让顺序断言失效 */
function squeeze(src: string): string {
  return src.replace(/\s+/g, " ").trim();
}

function contains(src: string, phrase: string): boolean {
  return squeeze(src).includes(squeeze(phrase));
}

function before(src: string, a: string, b: string, why: string): void {
  const ai = src.indexOf(a);
  const bi = src.indexOf(b);
  assert.ok(ai > -1, `缺少片段：${a}`);
  assert.ok(bi > -1, `缺少片段：${b}`);
  assert.ok(ai < bi, why);
}

test("下线：先释放加载资源，再移除 ticking（参考 manager.js:3472→3493）", () => {
  const src = read("scripts/application/Lifecycle.ts");
  const offline = src.slice(
    src.indexOf("private async doOffline("),
    src.indexOf("private finalizeDeathOffline("),
  );
  before(
    offline,
    "releaseChunkLoad(botId, chunkLoadOf(record));",
    "removeTickingOf(botId);",
    "顺序反了会留下「ticking 没了但区还在」的窗口",
  );
});

test("上线：kick 之前先把在线标记置真（参考 manager.js:1896-1899）", () => {
  const src = read("scripts/application/Lifecycle.ts");
  before(
    src,
    "record.declaredOnline = true;",
    "kickChunkLoad(botId, chunkLoadOf(record));",
    "标记滞后会让 kick 之后的一拍按离线处理",
  );
});

test("重生：respawn 成功后立刻补标签，尾段只补潜行（参考 :3847）", () => {
  const src = read("scripts/application/Lifecycle.ts");
  const death = src.slice(
    src.indexOf("handleDeath(entityId"),
    src.indexOf("private respawnTail("),
  );
  before(
    death,
    "const r = this.ops.respawn(botId, entityId);",
    "this.ops.applyTags(botId, record.tags);",
    "标签必须紧跟 respawn",
  );
  const tail = src.slice(
    src.indexOf("private respawnTail("),
    src.indexOf("private async restoreRejoined("),
  );
  assert.equal(
    tail.includes("applyTags(botId, record.tags)"),
    false,
    "尾段不得再补一次标签（重复会掩盖前移是否生效）",
  );
});

test("kick：同步建基线，再延迟建锚+播种", () => {
  const src = read("scripts/application/ChunkLoadService.ts");
  const kick = src.slice(src.indexOf("export function kickChunkLoad("));
  before(
    kick,
    "p.setBaseline(botId, baselinePoint);",
    "p.defer(() => {",
    "基线必须同步建立",
  );
});

test("释放：撤队列 → 清基线 → 删区 → 停泊 → 清锚", () => {
  const src = read("scripts/application/ChunkLoadService.ts");
  const rel = src.slice(
    src.indexOf("export function releaseChunkLoad("),
    src.indexOf("export async function applyChunkLoadChange("),
  );
  const order = [
    "p.dequeueSeed(botId)",
    "p.clearBaseline(botId)",
    "p.removeSeed(botId)",
  ];
  let last = -1;
  for (const step of order) {
    const at = rel.indexOf(step);
    assert.ok(at > last, `顺序错误：${step}`);
    last = at;
  }
  assert.ok(rel.indexOf("p.parkAnchor(botId)") > last, "删区后才停泊");
  assert.ok(
    rel.indexOf("p.clearAnchor(botId)") > rel.indexOf("p.parkAnchor(botId)"),
    "先停泊再清锚",
  );
});

test("播种：建区成功后必须等满，再走唯一卸载点", () => {
  const src = read("scripts/engine/ChunkLoad.ts");
  const body = src.slice(
    src.indexOf("export async function seedInheritLayer("),
    src.indexOf("/** 本包在管理器里的区块占用"),
  );
  const s = squeeze(body);
  const countAt = s.indexOf("countSeedAreaLoaded");
  const removeAt = s.indexOf(
    squeeze("const removed = removeSeedArea(areaId);"),
  );
  assert.ok(
    countAt > -1 && removeAt > countAt,
    "必须等满再删；建完立刻删收敛不出继承层",
  );
  assert.ok(
    s.includes(squeeze("while (filled < target && waitedTicks < timeout)")),
    "等满必须受同一份超时预算约束",
  );
});

test("跨维度搬运：窗口自开自关（try/finally），不是遇窗返回", () => {
  const src = read("scripts/application/TickingReconciler.ts");
  const body = src.slice(
    src.indexOf("export function relocateTickingAcrossDimension("),
    src.indexOf("export function touchingPortalOf("),
  );
  before(body, "ports.enterTeleportWindow(botId);", "try {", "先开窗口");
  assert.ok(body.includes("finally {"), "必须 finally 关闭窗口");
  assert.ok(body.includes("ports.exitTeleportWindow(botId);"), "退出窗口");
  assert.equal(
    body.includes("inTeleportWindow(botId)) return result"),
    false,
    "参考不是遇窗返回",
  );
  assert.ok(
    body.includes("const spot = ports.pointOf(botId) ?? to;"),
    "搬运目标取实体实际位置",
  );
});

test("心跳：碰门先解体+停靠，再把判定交给对账", () => {
  const src = read("scripts/application/Scheduler.ts");
  before(
    src,
    "const touching = touchingPortalOf(session.botId);",
    "if (touching) handlePortalContact(session.botId);",
    "先判门户",
  );
  before(
    src,
    "if (touching) handlePortalContact(session.botId);",
    "reconcileTicking(session.botId, touching);",
    "先处理再对账",
  );
});

test("碰门：解体后等座位释放再停靠，座位未空不搬", () => {
  const src = read("scripts/application/TickingReconciler.ts");
  const body = src.slice(
    src.indexOf("export function parkTickingAwayFromPortal("),
    src.indexOf("export function handlePortalContact("),
  );
  assert.ok(
    body.includes("snapshot.mounted") && body.includes("engineRiding"),
    "座位未空不得搬：以 mounted 或引擎 getRiders 任一说仍在座位上为准",
  );
  const handle = src.slice(src.indexOf("export function handlePortalContact("));
  before(
    handle,
    "dismountAllTicking(botId)",
    "ports.afterTicks(5, step);",
    "先解体，再隔 5 刻（引擎释放座位要刻）尝试停靠",
  );
});

test("播种队列装配：必须提供 latestRequest（默认 undefined 会让队列永远跳过）", () => {
  const src = read("scripts/Composition.ts");
  const block = src.slice(
    src.indexOf("setSeedQueuePorts({"),
    src.indexOf("setChunkLoadServicePorts({"),
  );
  assert.ok(
    block.includes("latestRequest:"),
    "Composition 必须装配 latestRequest；漏装配会让每次出队都判记录不存在",
  );
  assert.ok(
    block.includes("record.position"),
    "latestRequest 必须取记录当前位置",
  );
});

test("孤儿两通道：启动清扫 + entityLoad 钩子接线，心跳不轮询", () => {
  const main = read("scripts/main.ts");
  const scheduler = read("scripts/application/Scheduler.ts");

  assert.ok(
    main.includes("onTickingLoaded:") &&
      main.includes("onTickingLoaded(entityId)"),
    "entityLoad 第二通道必须接线（参考 adapter/events.js:139-177）",
  );
  assert.equal(
    scheduler.includes("sweepOrphanTicking("),
    false,
    "心跳不得周期性全量扫孤儿",
  );
  assert.ok(
    main.includes("sweepOrphanTicking()"),
    "启动清扫必须保留（60 刻闸门之后）",
  );
});

test("重生回家：显式传送到记录 respawnPoint（不依赖引擎复活落点），并恢复朝向", () => {
  const life = read("scripts/application/Lifecycle.ts");
  const tail = life.slice(
    life.indexOf("private respawnTail("),
    life.indexOf("private async restoreRejoined("),
  );
  assert.ok(
    tail.includes("const rp = record.respawnPoint;"),
    "落点 MUST 取记录重生点，不得取死亡点/实体落点",
  );
  assert.ok(
    tail.includes("moveBot(botId, rp)"),
    "MUST 通过传送入口回到重生点，而不是指望引擎在隐形重生点复活",
  );

  const comp = read("scripts/Composition.ts");
  const moveTo = comp.slice(
    comp.indexOf("moveTo: (botId, point)"),
    comp.indexOf("});", comp.indexOf("moveTo: (botId, point)")),
  );
  assert.ok(
    moveTo.includes("record?.bodyRotation.y"),
    "传送必须带记录的身体朝向",
  );
  assert.ok(
    moveTo.includes("record?.headRotation.x"),
    "传送必须带记录的头部俯仰",
  );
});

test("位置变更唯一入口：生产代码只有 Composition 写传送，发起口只有 movement.moveBot", () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (rel === "scripts/testing") continue; // 测试夹具允许直接摆位
        out.push(...walk(rel));
      } else if (entry.name.endsWith(".ts")) out.push(rel);
    }
    return out;
  };
  const files = walk("scripts");

  const teleportWriters = files.filter((f) =>
    read(f).includes("ops.teleportTo("),
  );
  assert.deepEqual(
    teleportWriters,
    ["scripts/Composition.ts"],
    "写实体位置的引擎调用 MUST 只在 Composition 的 moveTo 端口里出现",
  );

  const moveInitiators = files.filter((f) => /\bmoveBot\(/.test(read(f)));
  assert.deepEqual(
    [...moveInitiators].sort(),
    ["scripts/application/Lifecycle.ts", "scripts/application/Movement.ts"],
    "位移 MUST 经 movement.moveBot；命令/面板/能力不得直接调引擎传送",
  );

  const dispatchSites = files.filter((f) =>
    read(f).includes('emit("botPositionChanged"'),
  );
  assert.deepEqual(
    dispatchSites,
    ["scripts/Composition.ts"],
    "位置改变事件 MUST 只有一个派发点（PositionTracker 的 dispatch 端口）",
  );

  const eventConsumer = read("scripts/Composition.ts");
  const handler = eventConsumer.slice(
    eventConsumer.indexOf('events.on("botPositionChanged"'),
  );
  assert.ok(
    handler.includes("migrateChunkLoad(botId, mode)"),
    "事件订阅者 MUST 迁移加载中心（含跨维度）",
  );
  assert.ok(
    handler.includes("relocateTickingAcrossDimension(botId, payload.to)"),
    "跨维度位移 MUST 搬运 ticking",
  );
});

test("同步姿态：写姿态之前必须等所在区块就绪（等区块就绪 → 写朝向/视角）", () => {
  const src = squeeze(read("scripts/interface/Kit.ts"));
  const body = src.slice(
    src.indexOf("export async function performSyncPose"),
    src.indexOf("// ─── 列表/行渲染 ───"),
  );
  assert.ok(body.length > 0, "找不到 performSyncPose");
  const waitAt = body.indexOf(
    "await services.chunkLoad.waitForPoseReady(botId)",
  );
  assert.ok(waitAt > -1, "写姿态前必须等区块就绪（缺 waitForPoseReady）");
  assert.ok(
    body.indexOf("lifecycle.teleportBot(botId") < waitAt,
    "先位移（位置事件设加载中心），再等区块就绪",
  );
  assert.ok(
    waitAt < body.indexOf("gaze.forceLook("),
    "区块就绪后才能写朝向/视角",
  );
  assert.ok(
    waitAt < body.indexOf('lifecycle.setSwitch(botId, "sneaking"'),
    "区块就绪后才能写潜行",
  );
});
