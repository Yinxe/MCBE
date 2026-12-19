// ─── 常加载与位置命令 ──────────────────────────────────────────────
// 处理器只做一跳翻译：守卫在 CmdKit 包装器（玩家身份 / admin / ctx.bot 管理权），
// 业务规则在 Lifecycle / ChunkView——此处零规则零持久化。
//
// 两条命令对应两块玩家侧能力：
// - `mp:chunkload <假人>`：只读观测加载范围（管理员运维命令）
// - `mp:position <假人> [坐标] [维度]`：查询位置，或把假人搬到指定坐标
//
// 对应规格：mockplayer3-chunk-load-view、mockplayer3-position-tracking。

import { world } from "@minecraft/server";
import { color } from "@mc-toolchain/mod-common";
import { services } from "../Composition";
import { CHUNK_LOAD_LABEL, chunkLoadOf } from "../domain/ChunkLoad";
import { formatDimension } from "./Kit";
import { TELEPORT_DISABLED_NOTICE, teleportEnabled } from "./Kit";
import { openChunkView } from "./Panels/ChunkView";
import type { CommandSpec } from "./CmdKit";
import { Param } from "./CmdKit";

export const CHUNK_LOAD_COMMANDS: CommandSpec[] = [
  {
    name: "mp:chunkload",
    description: "查看指定假人的加载范围（只读，输出分布图）",
    usage: "mp:chunkload <假人>",
    permission: "admin",
    args: [{ name: "name", type: Param.String }],
    execute(ctx, a) {
      const name = String(a.name ?? "").trim();
      if (!name) {
        ctx.say(`${color.error}用法: /mp:chunkload <假人>`);
        return;
      }
      const botId = services.runtime.findBotIdByName(name);
      if (botId === undefined) {
        ctx.say(
          `${color.error}假人 ${color.playerName}${name}${color.error} 不存在`,
        );
        return;
      }
      // 观测是只读动作，结果直接发聊天栏（不重开表单）
      openChunkView(ctx.player, botId);
    },
  },
  {
    name: "mp:position",
    description: "查看假人位置，或把假人搬到指定坐标（含维度）",
    usage: "mp:position <假人> [坐标] [维度]",
    args: [
      { name: "name", type: Param.String },
      { name: "location", type: Param.Location, optional: true },
      { name: "dimension", type: Param.String, optional: true },
    ],
    async execute(ctx, a) {
      const t = ctx.bot(String(a.name));
      if (!t) return;

      const record = t.record;
      const mode = chunkLoadOf(record);
      const modeLabel = CHUNK_LOAD_LABEL[mode] ?? mode;
      const pose = services.ops.readPose(t.botId);

      // 无坐标：只读查询
      if (a.location === undefined) {
        const point = pose
          ? { ...pose.position, dimensionId: pose.dimensionId }
          : record.position;
        const source = pose ? "实体" : "记录";
        const chunkX = Math.floor(point.x / 16);
        const chunkZ = Math.floor(point.z / 16);
        ctx.say(
          `${color.success}${color.playerName}${record.name}${color.muted}（来源=${source}）\n` +
            `${color.muted}坐标 ${color.info}${point.x.toFixed(1)} ${point.y.toFixed(1)} ${point.z.toFixed(1)}` +
            `${color.muted} 区块 ${color.info}${chunkX}, ${chunkZ}` +
            `${color.muted} 维度 ${color.gold}${formatDimension(point.dimensionId)}\n` +
            `${color.muted}档位 ${color.info}${modeLabel}${color.muted} 加载中心 ${color.info}${
              pose
                ? `${Math.floor(pose.position.x)}, ${Math.floor(pose.position.z)}`
                : "无实体"
            }`,
        );
        return;
      }

      // 带坐标：搬运。与 /mp:tphere 共用同一套传送开关
      if (!teleportEnabled()) {
        ctx.say(`${color.error}${TELEPORT_DISABLED_NOTICE}`);
        return;
      }

      const loc = ctx.coord(a.location, ctx.player.location);
      let dimensionId = pose?.dimensionId ?? record.position.dimensionId;
      const dimRaw =
        a.dimension === undefined ? "" : String(a.dimension).trim();
      if (dimRaw) {
        try {
          dimensionId = world.getDimension(dimRaw).id;
        } catch {
          ctx.say(`${color.error}维度无效：${color.playerName}${dimRaw}`);
          return;
        }
      }

      const target = { x: loc.x, y: loc.y, z: loc.z, dimensionId };

      // 与 /mp:tphere 共用唯一入口：三步传送 + 位置事件 + 加载迁移是同一件事
      const moved = await services.lifecycle.teleportBot(t.botId, target);
      if (!moved.ok) {
        ctx.say(`${color.error}搬运失败: ${moved.reason}`);
        return;
      }
      if (moved.deferred) {
        ctx.say(`${color.warn}${moved.notice ?? "传送已推迟到下一刻完成"}`);
        return;
      }
      ctx.say(
        `${color.success}已把 ${color.playerName}${record.name}${color.success} 搬到 ` +
          `${Math.floor(target.x)} ${Math.floor(target.y)} ${Math.floor(target.z)} ` +
          `${color.gold}${formatDimension(target.dimensionId)}`,
      );
    },
  },
];
