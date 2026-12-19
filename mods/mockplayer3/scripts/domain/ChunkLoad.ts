// ─── 常加载档位（domain 纯逻辑） ──────────────────────────────────
// 档位取值、层展开、档位变化的动作、播种矩形与自检、生效时机、停泊点与窗口判据。
// 零游戏依赖，Node 可测；真正碰引擎的部分（setSpawnPoint / tickingAreaManager /
// isChunkLoaded）全在 engine/ChunkLoad.ts。这条分界让「档位算错了」与「引擎调用
// 写错了」各有对应的验证手段。
//
// 移植自参考实现 core/chunk-load.js，判据与其注释里的实测依据一并保留：
// 那份实测是不可复现的代价换来的，删掉注释等于把结论重新变回猜测。
//
// 对应规格：mockplayer3-chunk-loading 全篇、mockplayer3-chunk-load-view。

import type { Point } from "./Location";
import { crossesChunk } from "./Location";

/**
 * 档位模式取值（7 档，三类通道）。
 *
 * - `none`：不加载。MUST NOT 设置加载中心，只做释放
 * - `weak`：弱加载（引擎重生点作加载中心）
 * - `inherit57`：弱加载 + 继承层（管理器建区后卸载）。叠加而非互斥
 * - `ticking-2_3` / `ticking-4` / `ticking-5` / `ticking-6`：弱加载 + 伴生实体层
 *
 * **档位名承载半径**：不另立 `radius` 键。同时存在 `mode` 与 `radius` 会造出
 * 「`ticking-4` + `radius: 6`」这种无法解释的组合，而任何校验都只能事后拒绝它，
 * 不如从结构上不允许。
 *
 * **继承层与 ticking 层互斥**：`ticking-N` MUST NOT 建常加载区；`inherit57`
 * MUST NOT 生成 ticking。
 */
export const CHUNK_LOAD_MODE = {
  /** 不加载任何区块 */
  NONE: "none",
  /** 弱加载：只有加载中心那一小片 */
  WEAK: "weak",
  /** 弱加载 + 继承 57 区块的辅助常加载区层 */
  INHERIT57: "inherit57",
  /**
   * 弱加载 + 半径 3 的 ticking 实体层。
   *
   * **这是半径 2 与 3 的合并档位**：实测两者被引擎按同一下限处理——独立使用时
   * 分别覆盖方形 25 与 49 格，但假人位于加载中心时都被提升到 57 格，提供不了
   * 差异化价值。合并后实际半径取较大者 3。
   *
   * 名字保留 `2_3` 是给玩家看的「这一档原本有 2 和 3」，**MUST NOT 据此解析半径**。
   */
  TICKING2_3: "ticking-2_3",
  /** 弱加载 + 半径 4 的 ticking 实体层 */
  TICKING4: "ticking-4",
  /** 弱加载 + 半径 5 的 ticking 实体层 */
  TICKING5: "ticking-5",
  /** 弱加载 + 半径 6 的 ticking 实体层 */
  TICKING6: "ticking-6",
} as const;

/**
 * 合法档位取值集合，顺序即界面呈现顺序。
 *
 * 用数组而非对象：需要确定的顺序（配置下拉按此排列）与穷举能力。
 * **顺序即玩家心智顺序**：先三个既有档位，再按半径升序排 ticking，
 * 让玩家能把「数字越大覆盖越大」直接对上。
 */
export const CHUNK_LOAD_MODES = [
  CHUNK_LOAD_MODE.NONE,
  CHUNK_LOAD_MODE.WEAK,
  CHUNK_LOAD_MODE.INHERIT57,
  CHUNK_LOAD_MODE.TICKING2_3,
  CHUNK_LOAD_MODE.TICKING4,
  CHUNK_LOAD_MODE.TICKING5,
  CHUNK_LOAD_MODE.TICKING6,
] as const;

/** 档位取值类型 */
export type ChunkLoadMode = (typeof CHUNK_LOAD_MODES)[number];

/** 档位在记录里的持久化形状（对象而非裸字符串，为后续带参数的模式留扩展位） */
export interface ChunkLoadConfig {
  mode: string;
}

/**
 * ticking 档位的半径取值范围。
 *
 * 来自 `minecraft:tick_world` 的 schema 约束：`radius` 为 integer、min 2、max 6、
 * default 2。超出范围引擎不接受，因此档位枚举 MUST NOT 出现范围外的后缀。
 */
export const TICKING_RADIUS_MIN = 2;
export const TICKING_RADIUS_MAX = 6;

/**
 * 档位 → 实际半径的**显式映射表**。
 *
 * **为什么不从档位名解析**：`ticking-2_3` 的后缀 `2_3` 不是整数。合并档位让
 * 「名字里的数字」不再等价于「半径等于那个数字」，半径必须由这张表给出。
 */
export const TICKING_RADIUS_OF_MODE: Readonly<Record<string, number>> =
  Object.freeze({
    [CHUNK_LOAD_MODE.TICKING2_3]: 3,
    [CHUNK_LOAD_MODE.TICKING4]: 4,
    [CHUNK_LOAD_MODE.TICKING5]: 5,
    [CHUNK_LOAD_MODE.TICKING6]: 6,
  });

/**
 * 判定档位是否合法（类型谓词形式，供 `isValidMode(x) ? x : 默认值` 收窄）。
 *
 * @param mode 待判定值
 */
export function isValidMode(mode: unknown): mode is ChunkLoadMode {
  return (
    typeof mode === "string" &&
    (CHUNK_LOAD_MODES as readonly string[]).includes(mode)
  );
}

/**
 * 取 ticking 档位的半径。
 *
 * 非 ticking 档位返回 `undefined`——不用 `0` 或 `-1` 作哨兵：半径 `0` 在
 * `tick_world` 里非法，用它会诱导调用方把「不适用」与「非法值」混淆。
 *
 * @param mode 档位
 * @returns 半径（2~6）；非 ticking 档位为 `undefined`
 */
export function tickingRadiusOf(mode: string | undefined): number | undefined {
  if (typeof mode !== "string") return undefined;
  // 必须查表：`ticking-2_3` 的后缀不是整数，解析法会把它判成非法
  return TICKING_RADIUS_OF_MODE[mode];
}

/**
 * 由半径反查 ticking 档位名。
 *
 * 与 {@link tickingRadiusOf} 互逆。写入路径 MUST 用它而不是手拼字符串——拼错一个
 * 字符会让档位既不合法、又不会在校验处立刻暴露（表现为「档位保存失败」这种
 * 远离原因的报错）。
 *
 * @param radius 半径（2~6）
 * @returns 档位名；半径越界时为 `undefined`
 */
export function tickingModeOf(radius: number): ChunkLoadMode | undefined {
  if (!Number.isInteger(radius)) return undefined;
  if (radius < TICKING_RADIUS_MIN || radius > TICKING_RADIUS_MAX)
    return undefined;

  // 从映射表反查，不能拼字符串：半径 2 已不是独立档位（并入 ticking-2_3）
  for (const [mode, modeRadius] of Object.entries(TICKING_RADIUS_OF_MODE)) {
    if (modeRadius === radius) return mode as ChunkLoadMode;
  }
  return undefined;
}

/**
 * 判定一个档位是否需要 ticking 实体层。
 *
 * 三层的判定各有一个同族函数（弱加载 / 继承 / ticking）：它们的动作完全不同
 * （设加载中心 / 建区 / 生成实体），混成一个函数会让调用点难以只做自己那一层。
 */
export function needsTickingLayer(mode: string | undefined): boolean {
  return tickingRadiusOf(mode) !== undefined;
}

/** 判定一个档位是否需要继承层（常加载区）；只有 `inherit57` 需要 */
export function needsInheritLayer(mode: string | undefined): boolean {
  return mode === CHUNK_LOAD_MODE.INHERIT57;
}

/** 判定一个档位是否需要设置加载中心；`none` 之外都需要（弱加载是常开底座） */
export function needsLoadAnchor(mode: string | undefined): boolean {
  return isValidMode(mode) && mode !== CHUNK_LOAD_MODE.NONE;
}

/** 档位的层描述 */
export interface ChunkLoadLayers {
  weak: boolean;
  inherit: boolean;
  tickingRadius: number | undefined;
}

/**
 * 把一个档位展开为**层描述**。
 *
 * | 档位 | 弱加载 | 继承层 | ticking 半径 |
 * | --- | --- | --- | --- |
 * | `none` | 否 | 否 | — |
 * | `weak` | 是 | 否 | — |
 * | `inherit57` | 是 | 是 | — |
 * | `ticking-N` | 是 | 否 | N |
 *
 * **弱加载是常开底座**：除 `none` 外所有档位都带它。这不是特例判断，而是这张表
 * 的直接结果——`weak` 只是「只有底座」的那一档。
 *
 * @param mode 档位
 */
export function chunkLoadLayersOf(mode: string | undefined): ChunkLoadLayers {
  if (!isValidMode(mode)) {
    // 非法档位按 `weak` 口径展开（与 chunkLoadOf 的兜底一致）：非法值写不进记录，
    // 能走到这里说明调用方传错了，按最小副作用处理
    return { weak: true, inherit: false, tickingRadius: undefined };
  }
  if (mode === CHUNK_LOAD_MODE.NONE)
    return { weak: false, inherit: false, tickingRadius: undefined };

  return {
    weak: true,
    inherit: mode === CHUNK_LOAD_MODE.INHERIT57,
    tickingRadius: tickingRadiusOf(mode),
  };
}

/** 单次档位变化要执行的具体动作 */
export const CHUNK_LOAD_ACTION = {
  /** 建立加载中心（弱加载层生效） */
  ENGAGE: "engage",
  /** 释放加载中心（弱加载层停止） */
  RELEASE: "release",
  /** 建立或重建继承层 */
  ADD_INHERIT: "addInherit",
  /** 只释放继承层，弱加载层保留 */
  DROP_INHERIT: "dropInherit",
  /** 生成 ticking 实体层（半径取 plan.tickingRadius） */
  ADD_TICKING: "addTicking",
  /** 移除 ticking 实体层 */
  DROP_TICKING: "dropTicking",
} as const;

export type ChunkLoadAction =
  (typeof CHUNK_LOAD_ACTION)[keyof typeof CHUNK_LOAD_ACTION];

/** 档位变化的粗分类（供提示文案与「是否延后」判定用） */
export const CHUNK_TRANSITION = {
  NONE: "none",
  ENGAGE: "engage",
  RELEASE: "release",
  ADD_INHERIT: "addInherit",
  DROP_INHERIT: "dropInherit",
} as const;

export type ChunkTransition =
  (typeof CHUNK_TRANSITION)[keyof typeof CHUNK_TRANSITION];

/** 档位变化的动作计划 */
export interface TransitionPlan {
  actions: ChunkLoadAction[];
  from: ChunkLoadLayers;
  to: ChunkLoadLayers;
}

/**
 * 判定一次档位变化要做哪些动作（**层集合差**）。
 *
 * 判定方式是比较两端的层描述，而不是枚举「哪些档位能转到哪些档位」：7 档两两
 * 组合是 49 种，硬编码分支既写不完也测不完；层只有三个字段，比较一次覆盖全部组合。
 *
 * **判据是半径数值，不是档位字符串**：
 *
 * | 变化 | 动作 |
 * | --- | --- |
 * | 旧有新无（弱加载） | `RELEASE` |
 * | 旧无新有（弱加载） | `ENGAGE` |
 * | 旧无新有（继承层） | `ADD_INHERIT` |
 * | 旧有新无（继承层） | `DROP_INHERIT` |
 * | 半径从「无」变为「有」 | `ADD_TICKING` |
 * | 半径从「有」变为「无」 | `DROP_TICKING` |
 * | 半径从「有」变为「有且不同」 | `DROP_TICKING` + `ADD_TICKING`（换实体，不是改参数） |
 * | 半径相同 | 不产生任何 ticking 动作（**保留，不重建**） |
 *
 * @param previousMode 变化前档位
 * @param nextMode 变化后档位
 */
export function transitionPlanOf(
  previousMode: string | undefined,
  nextMode: string | undefined,
): TransitionPlan {
  const from = chunkLoadLayersOf(previousMode);
  const to = chunkLoadLayersOf(nextMode);

  const actions: ChunkLoadAction[] = [];

  // 弱加载层：常开底座，只有 none 与其它档位之间才会变化
  if (from.weak && !to.weak) actions.push(CHUNK_LOAD_ACTION.RELEASE);
  else if (!from.weak && to.weak) actions.push(CHUNK_LOAD_ACTION.ENGAGE);

  // 继承层：与 ticking 层互斥，两者不会同时存在
  if (to.inherit && !from.inherit) actions.push(CHUNK_LOAD_ACTION.ADD_INHERIT);
  else if (from.inherit && !to.inherit)
    actions.push(CHUNK_LOAD_ACTION.DROP_INHERIT);

  // ticking 层：判据是半径数值
  const hadTicking = from.tickingRadius !== undefined;
  const wantsTicking = to.tickingRadius !== undefined;

  if (!hadTicking && wantsTicking) {
    actions.push(CHUNK_LOAD_ACTION.ADD_TICKING);
  } else if (hadTicking && !wantsTicking) {
    actions.push(CHUNK_LOAD_ACTION.DROP_TICKING);
  } else if (
    hadTicking &&
    wantsTicking &&
    from.tickingRadius !== to.tickingRadius
  ) {
    // 半径变了 = 层的替换，不是同层的参数调整。顺序固定「先删后加」，
    // 使中途不会出现两只同时存在
    actions.push(CHUNK_LOAD_ACTION.DROP_TICKING, CHUNK_LOAD_ACTION.ADD_TICKING);
  }

  return { actions, from, to };
}

/**
 * 判定一次档位变化属于哪种**粗分类**转换。
 *
 * 供提示文案与「是否延后」判定使用；需要知道具体动作时用 {@link transitionPlanOf}。
 *
 * **`inherit57` → `weak` 不是「释放」**：弱加载层是常开底座，必须继续生效。
 * 这是叠加模型的直接后果，不是特例。
 *
 * @param previousMode 变化前档位
 * @param nextMode 变化后档位
 */
export function transitionOf(
  previousMode: string | undefined,
  nextMode: string | undefined,
): ChunkTransition {
  const { actions } = transitionPlanOf(previousMode, nextMode);

  if (actions.length === 0) return CHUNK_TRANSITION.NONE;
  if (actions.includes(CHUNK_LOAD_ACTION.RELEASE))
    return CHUNK_TRANSITION.RELEASE;
  if (actions.includes(CHUNK_LOAD_ACTION.ADD_INHERIT))
    return CHUNK_TRANSITION.ADD_INHERIT;
  if (actions.includes(CHUNK_LOAD_ACTION.DROP_INHERIT))
    return CHUNK_TRANSITION.DROP_INHERIT;

  // 剩下的都是「弱加载层已在，只是叠加层变化」
  return CHUNK_TRANSITION.ENGAGE;
}

/**
 * 各档位对应的**被 tick** 区块数。
 *
 * 数值来自真机实测（`docs/research/simulated-player-chunk-loading.md`）：
 * - `weak`：纯重生点作加载中心，15~19 个区块**加载**但只有中心 **3** 个被 tick
 * - `inherit57`：半径 4 辅助区播种后 57 个区块加载且全部被 tick
 * - `none`：0
 * - `ticking-N`：`(2N+1)²`，加载即 ticking（实测 idle=0）。半径 2~5 精确；
 *   半径 6 实测 **165**（缺四角 ±6,±6，两轮独立复跑一致），不是 169
 * - `ticking-2_3` 按实际半径 3 的方形算：`(2×3+1)² = 49`
 *
 * **按 ticked 区块数而非加载区块数计**：预算约束的是引擎的 ticking 开销，
 * 「加载了却不 tick」的区块不消耗这份开销。
 */
export const TICKED_CHUNKS: Readonly<Record<string, number>> = Object.freeze({
  [CHUNK_LOAD_MODE.NONE]: 0,
  [CHUNK_LOAD_MODE.WEAK]: 3,
  [CHUNK_LOAD_MODE.INHERIT57]: 57,
  [CHUNK_LOAD_MODE.TICKING2_3]: 49,
  [CHUNK_LOAD_MODE.TICKING4]: 81,
  [CHUNK_LOAD_MODE.TICKING5]: 121,
  [CHUNK_LOAD_MODE.TICKING6]: 165,
});

/**
 * 继承层的辅助常加载区半径。
 *
 * 实测上限为 4（引擎建区接口对更大半径报错），且半径 4 的 `(2r+1)² = 81`
 * 区块在「建后卸载」时收敛为 57 个被 tick 区块。
 */
export const INHERIT_AREA_RADIUS = 4;

/** 本模组创建的常加载区标识前缀（区名一律由身份派生，前缀只在此处定义） */
export const AREA_ID_PREFIX = "mp_tc_";
/** 采集作业保活区的标识前缀（与继承层区分：保活区是临时矩形区，按作业申请/释放） */
export const WORK_AREA_ID_PREFIX = "mp_work_";

/**
 * 由身份派生继承层区标识。
 *
 * **单点派生**：区名在多处拼接时，任何一处写错都会让「建出来的区」与「待删除的区」
 * 对不上，表现为区永久残留、占住管理器额度。
 *
 * @param botId 假人身份
 */
export function areaIdOf(botId: number): string {
  return `${AREA_ID_PREFIX}${botId}`;
}

/**
 * 由身份派生采集保活区标识。
 *
 * @param botId 假人身份
 */
export function workAreaIdOf(botId: number): string {
  return `${WORK_AREA_ID_PREFIX}${botId}`;
}

/**
 * 播种辅助区的就绪等待上限（刻）。
 *
 * **100 刻 = 5 秒**。正常路径由 `createTickingArea` 的 Promise 自己 resolve
 * （实测约 4 刻），根本走不到超时。
 *
 * **为什么必须有上限**：播种走串行队列（并发度 1）。若某次建区因引擎内部问题
 * 永不 resolve，没有上限的话整个队列会被永久占住，后面所有假人的播种永远排不到
 * ——一个卡死拖垮全部。
 */
export const SEED_TIMEOUT_TICKS = 100;

/**
 * 判定播种是否已超过等待上限。
 *
 * **保守口径**：当前刻小于起始刻时视为已超时。跨会话时 `currentTick` 会重置，
 * 若沿用旧会话的起始刻，差值恒为负——此时按「已超时」处理可避免一个永不结束的
 * 等待，代价只是多放弃一次本就该清理的播种。
 *
 * @param startedAtTick 播种起始刻
 * @param currentTick 当前刻
 */
export function isSeedTimedOut(
  startedAtTick: number,
  currentTick: number,
): boolean {
  if (!Number.isFinite(startedAtTick) || !Number.isFinite(currentTick))
    return true;
  if (currentTick < startedAtTick) return true;
  return currentTick - startedAtTick >= SEED_TIMEOUT_TICKS;
}

/** 矩形区角点 */
export interface SeedRect {
  from: { x: number; y: number; z: number };
  to: { x: number; y: number; z: number };
}

/**
 * 由精确坐标与半径算出矩形常加载区的两个角点。
 *
 * **入参是方块坐标而不是区块坐标，且内部自己归一化**：若让调用方先算好区块坐标
 * 再传进来，任何一处算错（四舍五入、忘了 floor、负数除错方向）都会让矩形边界
 * 偏移一个区块，结果是多注册一圈或少注册一条边，而症状是「残留格数不对」这种
 * 极难定位的表现。
 *
 * 归一化：先把精确坐标向下取整到所在区块，再以该区块为中心外扩 `radius` 个区块，
 * 最后还原成「该区块第一格」与「该区块最后一格」（`+15`，不是 `+16`）。
 *
 * **实测依据**：引擎按方块坐标精确框定，起点落在区块内部时不会向上取整多覆盖一圈。
 *
 * @param x 精确 X 坐标
 * @param z 精确 Z 坐标
 * @param radius 半径（区块）
 * @param y 垂直坐标
 */
export function seedRectOf(
  x: number,
  z: number,
  radius: number,
  y: number,
): SeedRect | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return undefined;

  const r = Math.max(0, Math.floor(Number.isFinite(radius) ? radius : 0));
  const centerChunkX = Math.floor(x / 16);
  const centerChunkZ = Math.floor(z / 16);

  return {
    from: { x: (centerChunkX - r) * 16, y, z: (centerChunkZ - r) * 16 },
    to: { x: (centerChunkX + r) * 16 + 15, y, z: (centerChunkZ + r) * 16 + 15 },
  };
}

/**
 * 校验一组矩形区角点是否精确覆盖 `(2r+1)²` 个区块。
 *
 * **为什么需要自检**：边界算错时不会抛错，只会让覆盖偏一圈，而症状是
 * 「残留格数 55 而不是 57」这种极难定位的表现。与其等真机读数不对再回头查，
 * 不如在播种前断言一次。
 *
 * @param rect 角点（接受任意值：坏输入必须返回错误文本而不是抛错）
 * @param radius 半径（区块）
 * @returns 错误文本；合法时为空串
 */
export function checkSeedRect(rect: unknown, radius: number): string {
  const box = rect as
    { from?: Record<string, number>; to?: Record<string, number> } | undefined;
  if (!box?.from || !box.to) return "矩形角点缺失";

  const r = Math.max(0, Math.floor(Number.isFinite(radius) ? radius : 0));
  const expectedSpan = (2 * r + 1) * 16;

  for (const axis of ["x", "z"] as const) {
    const lo = box.from[axis];
    const hi = box.to[axis];

    if (
      typeof lo !== "number" ||
      typeof hi !== "number" ||
      !Number.isFinite(lo) ||
      !Number.isFinite(hi)
    ) {
      return `${axis} 角点不是有限数`;
    }
    if (lo > hi) return `${axis} 起点大于终点`;

    // 必须落在区块边界：from 是某区块第一格，to 是某区块最后一格
    if (((lo % 16) + 16) % 16 !== 0) return `${axis} 起点未对齐区块边界：${lo}`;
    if ((((hi + 1) % 16) + 16) % 16 !== 0)
      return `${axis} 终点未对齐区块边界：${hi}`;

    const span = hi - lo + 1;
    if (span !== expectedSpan) {
      return `${axis} 跨度 ${span} 应为 ${expectedSpan}（半径 ${r} 应覆盖 ${2 * r + 1} 个区块）`;
    }
  }

  return "";
}

/**
 * 档位的中文短标签，供菜单与日志使用。
 *
 * ticking 档位的标签带半径（`实体 2~3 格` 而不是 `ticking-2_3`）：玩家不关心
 * 内部标识符，关心的是「能加载多大一片」。
 */
export const CHUNK_LOAD_LABEL: Readonly<Record<string, string>> = Object.freeze(
  {
    [CHUNK_LOAD_MODE.NONE]: "不加载",
    [CHUNK_LOAD_MODE.WEAK]: "弱加载",
    [CHUNK_LOAD_MODE.INHERIT57]: "继承 57 区块",
    [CHUNK_LOAD_MODE.TICKING2_3]: "实体 2~3 格",
    [CHUNK_LOAD_MODE.TICKING4]: "实体 4 格",
    [CHUNK_LOAD_MODE.TICKING5]: "实体 5 格",
    [CHUNK_LOAD_MODE.TICKING6]: "实体 6 格",
  },
);

/**
 * 档位的可读说明，供配置下拉选项展示。
 *
 * **每个档位都必须有一句说明**：只给一个无说明的七选一，玩家无法知道选了会发生
 * 什么。`none` 的说明必须点出不加载的后果——那是唯一会让假人「看起来正常但什么都
 * 不做」的档位。ticking 档位的说明必须点出「随实体跟随、加载即 ticking」，
 * 使玩家能看出它与继承 57 的区别；文案 MUST NOT 表述为「与继承 57 叠加」——两者互斥。
 */
export const CHUNK_LOAD_HINT: Readonly<Record<string, string>> = Object.freeze({
  [CHUNK_LOAD_MODE.NONE]: "区块不 ticking，姿态重力不生效",
  [CHUNK_LOAD_MODE.WEAK]: "只覆盖假人所在的一小片区块",
  [CHUNK_LOAD_MODE.INHERIT57]: "覆盖更大范围，随假人移动",
  [CHUNK_LOAD_MODE.TICKING2_3]: "随身实体，加载即 ticking",
  [CHUNK_LOAD_MODE.TICKING4]: "随身实体，加载即 ticking",
  [CHUNK_LOAD_MODE.TICKING5]: "随身实体，加载即 ticking",
  [CHUNK_LOAD_MODE.TICKING6]: "随身实体，加载即 ticking",
});

/**
 * 档位下拉项标签的长度上限（**列**，非字符数）。
 *
 * 来自一条真机约束：原生 `ModalFormData.dropdown` 的每个选项是一行纯文本，
 * 没有二级说明位；文字过长时游戏端直接截断（不是换行），关键结论会被切掉。
 *
 * 必须连方括号一起算：预览摘要行是 `[ 下拉: <item> · 共 7 项 ]`，只量 item
 * 本身会漏掉 4 列。
 */
export const CHUNK_LOAD_ITEM_MAX_WIDTH = 38;

/**
 * 创建表单入口的默认档位。
 *
 * **默认值只有两个**（规格「档位默认值只有两个且按入口区分」），判据只有一条：
 * 有没有玩家在场做选择。
 *
 * | 入口 | 默认档位 |
 * | --- | --- |
 * | 创建表单（玩家） | `inherit57` |
 * | 其余一切：管理器创建、命令创建、迁移补值、缺字段兜底、非法值归一 | `none` |
 *
 * 这里只放表单入口的默认值；`none` 是记录层的默认值，定义在 `chunkLoadOf` 的兜底，
 * 两边刻意分开：本常量服务「玩家点开表单时预选什么」，兜底服务「没有值的时候是什么」。
 */
export const FORM_DEFAULT_CHUNK_LOAD: ChunkLoadMode = CHUNK_LOAD_MODE.INHERIT57;

/** 把一个未知取值描述成简短文本，供错误信息使用 */
function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "数组";
  return typeof value;
}

/**
 * 校验一个 `chunkLoad` 字段取值。
 *
 * **拒绝裸字符串**：存成裸字符串到引入带参数的模式时必须做形状迁移。
 * **拒绝缺 `mode` 键**：那是一个无法解释取值的对象。
 * **非法取值的错误串 MUST 列出全部合法取值**，否则玩家看到「档位非法」却不知道能填什么。
 *
 * @param value 待校验值
 * @returns 错误文本；合法时为空串
 */
export function checkChunkLoad(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return `chunkLoad 必须是对象（形如 { mode: "weak" }），收到 ${describeValue(value)}`;
  }

  const config = value as Record<string, unknown>;

  if (!("mode" in config)) {
    return `chunkLoad 缺少 mode 键（合法取值：${CHUNK_LOAD_MODES.join(" / ")}）`;
  }
  if (!isValidMode(config.mode)) {
    return `chunkLoad.mode 非法：${String(config.mode)}（合法取值：${CHUNK_LOAD_MODES.join(" / ")}）`;
  }

  return "";
}

/**
 * 从记录读取档位。
 *
 * **缺字段、非对象、缺 `mode`、非法取值一律回退 `none` 且不抛错**：档位来自持久化
 * 记录，记录损坏时这里必须退到最保守的「不加载」，MUST NOT 回退成任何会加载的档位
 * ——那会让一条坏记录开始悄悄占资源。
 *
 * @param record 记录（可为任意形状）
 */
export function chunkLoadOf(record: unknown): ChunkLoadMode {
  if (typeof record !== "object" || record === null)
    return CHUNK_LOAD_MODE.NONE;

  const raw = (record as { chunkLoad?: unknown }).chunkLoad;
  // **兼容尚未迁移的裸字符串写法**（参考 record.js:401）：旧记录可能直接存 "weak"
  if (typeof raw === "string")
    return isValidMode(raw) ? raw : CHUNK_LOAD_MODE.NONE;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return CHUNK_LOAD_MODE.NONE;

  const mode = (raw as Record<string, unknown>).mode;
  return isValidMode(mode) ? mode : CHUNK_LOAD_MODE.NONE;
}

/** 档位调整的生效方式 */
export const APPLY_TIMING = {
  /** 立即执行：在线且有一个可用的实体位置 */
  IMMEDIATE: "immediate",
  /** 只执行释放：在线但没有可用实体位置（待重生 / 实体缺失） */
  RELEASE_ONLY: "releaseOnly",
  /** 延后到下次上线：离线 */
  DEFERRED: "deferred",
} as const;

export type ApplyTiming = (typeof APPLY_TIMING)[keyof typeof APPLY_TIMING];

/**
 * 判定一次档位调整该按哪种方式生效。
 *
 * **为什么释放可以立即、建立必须延后**：释放不需要实体——删管理器区、改加载中心
 * 两条路径都能在没有活体时完成；而建立加载中心必须有一个已存在且已加载的实体
 * （实测无实体时建区，卸载后归 0）。
 *
 * 入参刻意用布尔而不是状态枚举：本模块零依赖，状态枚举属于 `domain/State`。
 *
 * @param input `{ online, usable }`；`usable` 表示「在线且实体已加载且存活」
 */
export function planChunkLoadApply(
  input: { online?: unknown; usable?: unknown } | undefined,
): ApplyTiming {
  if (typeof input !== "object" || input === null) return APPLY_TIMING.DEFERRED;
  if (input.online !== true) return APPLY_TIMING.DEFERRED;
  return input.usable === true
    ? APPLY_TIMING.IMMEDIATE
    : APPLY_TIMING.RELEASE_ONLY;
}

/**
 * 判定一次档位调整是否真的会延后生效。
 *
 * **不能只看假人状态**：纯释放（变为 `none`）不需要实体——删区、改加载中心两条
 * 路径都能在没有活体时完成。因此待重生状态下降档是**立即生效**的，把它报成
 * 「延后」会让玩家以为设置没生效。
 *
 * @param timing 生效方式
 * @param transition 转换种类
 */
export function defersChunkLoad(
  timing: ApplyTiming,
  transition: ChunkTransition,
): boolean {
  if (timing === APPLY_TIMING.IMMEDIATE) return false;
  // 纯释放不依赖实体，任何状态下都立即生效
  if (transition === CHUNK_TRANSITION.RELEASE) return false;
  // 无变化也谈不上延后
  if (transition === CHUNK_TRANSITION.NONE) return false;

  return true;
}

/**
 * 取「档位延后生效」时给玩家的提示文案。立即生效时返回空串，调用方据此不提示。
 *
 * @param timing 生效方式
 */
export function chunkLoadDeferNotice(timing: ApplyTiming): string {
  if (timing === APPLY_TIMING.DEFERRED)
    return "假人离线，档位将在下次上线时生效";
  if (timing === APPLY_TIMING.RELEASE_ONLY)
    return "假人当前不可用，档位将在复活或上线时生效";
  return "";
}

/**
 * 停泊坐标：卸载加载资源时先把加载中心迁到这里的落点。
 *
 * **为什么需要它**：实测 `setSpawnPoint(undefined)` 只把读数清成 `undefined`，
 * **已加载的区块在数百刻内一个都不释放**——引擎侧的加载中心状态没动。因此 `none`
 * 档若只是「不设置加载中心」，那 15 格会一直挂着。
 *
 * 而把加载中心改到远处**另一个具体坐标**能释放原位置（同刻归零），且新坐标自身
 * **不产生加载**（加载中心只在指向假人自身所在区块时才生效）。因此停泊的实际代价
 * 是 0 个被 tick 区块。
 *
 * **取值是主世界原点**：恒在维度边界内、不依赖自定义维度、语义可核对
 * （「卸载 = 加载中心归主世界原点」）。
 *
 * **已知适用范围**：迁移实测都在同一维度内；跨维度停泊属推断，因此释放路径不为此
 * 分叉，若确认有残留只需改这一处常量。
 */
export const PARK_POINT: Readonly<Point> = Object.freeze({
  x: 0,
  y: 0,
  z: 0,
  dimensionId: "minecraft:overworld",
});

/**
 * 取停泊点（返回新对象：调用方可能原地修改，共享常量会让改动泄漏）。
 */
export function parkPoint(): Point {
  return { ...PARK_POINT };
}

/**
 * 判定重生窗口是否需要把加载中心切到记录重生点。
 *
 * **重生窗口是本模组唯一允许加载中心偏离「假人当前位置」的时机之一**：在调用
 * 重生之前一刻把加载中心改成记录重生点，复活直接落在真实重生点，之后的显式
 * 传送退化为幂等校正。
 *
 * **判据是区块而非精确坐标**：同一区块内的偏移本来就只有一片加载范围，切换是
 * 多余动作。判据直接复用 `crossesChunk`，与位置事件同源。
 *
 * **`none` 档一律不切换**：`setSpawnPoint` 本身就是弱加载原语，对 `none` 档设置
 * 等于把它变成 `weak`。
 *
 * @param mode 档位
 * @param deathPoint 死亡点
 * @param respawnPoint 记录重生点
 */
export function needsWindowAnchor(
  mode: string | undefined,
  deathPoint: Partial<Point> | undefined,
  respawnPoint: Partial<Point> | undefined,
): boolean {
  if (!isValidMode(mode) || mode === CHUNK_LOAD_MODE.NONE) return false;
  return crossesChunk(deathPoint, respawnPoint);
}

/**
 * 统计一组假人的常加载总占用（ticked 区块数）。
 *
 * **按区块数累加，不按假人数**：三档的区块数差 19 倍，按人数算会让「10 个继承假人」
 * 与「10 个不加载假人」得到同一个数字。
 *
 * **这是纯统计，不做超限判定**：引擎没有可查询的区块上限，凭一个拍出来的数字拒绝
 * 玩家操作只会让玩家收到一条无法解释的理由。调用方 MUST NOT 拿返回值去拒绝操作。
 *
 * @param entries 各假人的档位（对象或裸字符串）
 */
export function tallyChunks(
  entries: ReadonlyArray<{ mode?: unknown } | unknown>,
): {
  total: number;
  byMode: Record<string, number>;
  count: number;
} {
  const byMode: Record<string, number> = {};
  let total = 0;
  let count = 0;

  for (const entry of entries ?? []) {
    // 参考接受两种输入：档位配置对象 `{ mode }` 或裸字符串；
    // 我方还多一种「记录对象」（档位在 `chunkLoad.mode`）——三种都要能统计，
    // 否则列表统计会恒为 0（差分测试抓到过）
    const shaped = entry as {
      mode?: unknown;
      chunkLoad?: { mode?: unknown };
    };
    const mode =
      typeof entry === "string"
        ? entry
        : (shaped?.mode ?? shaped?.chunkLoad?.mode);

    // 非法档位不计入：它本来就写不进记录，计入会让统计虚高
    if (!isValidMode(mode)) continue;

    byMode[mode] = (byMode[mode] ?? 0) + TICKED_CHUNKS[mode]!;
    total += TICKED_CHUNKS[mode]!;
    count += 1;
  }

  return { total, byMode, count };
}

/**
 * 采集作业保活区的重划阈值（区块）。
 *
 * 脚位区块距中心切比雪夫距离达此值即换心。这个阈值原先住在随命令通道一起退役的
 * 区域服务里，现在归本模块——它约束的是「保活区覆盖是否仍然罩住扫描盒」，
 * 属于档位与覆盖的几何判据，而不是引擎调用细节。
 */
export const WORK_RECENTER_CHUNKS = 2;

// ═══════════════════════════════════════════════════════════════════
// 加载范围观测：环判定、格分类与分布图渲染
//
// 这一组纯函数服务于「查看加载范围」。它们只处理布尔网格与数字，不碰引擎——
// 真正调 isChunkLoaded 的扫描在 engine/ChunkLoad.ts。
// ═══════════════════════════════════════════════════════════════════

/**
 * 扫描窗口的环数。
 *
 * 取 8 → 17×17 = 289 个区块。依据：`inherit57` 覆盖到环 4，`weak` 到环 2~3，8 环覆盖
 * 全部档位并留有余量；实测 289 点扫描耗时 1~2 ms，远低于一刻预算。
 */
export const VIEW_RINGS = 8;

/** 弱加载档位下被 tick 的 X 方向半宽（中心区块及其正负各一格，同一 Z 行） */
export const WEAK_TICK_HALF_WIDTH = 1;

/**
 * 判定某区块在给定档位下是否被 tick。
 *
 * **这是纯推导，不是查询**：引擎没有「某区块是否正在被 tick」的接口，只有「是否加载」。
 * 因此 tick 状态只能按档位的已知实测形状推导，可信度低于加载状态——报告 MUST 说明这一点。
 *
 * | 档位 | 判据 |
 * | --- | --- |
 * | `weak` | 同一 Z 行且 X 偏移 ≤ 1（实测只有中心 3 格在烧） |
 * | `inherit57` / `ticking-N` | 已加载即被 tick（实测 `burn=57/idle=0`、`idle=0`） |
 * | `none` | 恒为否 |
 *
 * **`inherit57` 与 `ticking-N` 都不做距离判定**：继承范围是「建区后卸载」收敛出的形状，
 * 半径 6 实测缺四角，都不是脚本能精确重建的形状；既然实测「加载即 tick」，用「已加载」
 * 作判据既简单又与事实一致。
 *
 * 非法档位返回 false 而不是抛错：档位来自持久化记录，记录损坏时这里必须退到最保守的
 * 「未 tick」，抛错会让一次观测整体失败。
 */
export function isTickedChunk(
  mode: string | undefined,
  center: { chunkX: number; chunkZ: number } | undefined,
  target: { chunkX: number; chunkZ: number } | undefined,
): boolean {
  if (!center || !target) return false;
  if (mode === CHUNK_LOAD_MODE.NONE) return false;
  if (mode === CHUNK_LOAD_MODE.INHERIT57) return true;
  if (needsTickingLayer(mode)) return true;
  if (mode !== CHUNK_LOAD_MODE.WEAK) return false;

  // 弱加载：必须同一 Z 行，X 偏移不超过半宽
  if (target.chunkZ !== center.chunkZ) return false;
  return Math.abs(target.chunkX - center.chunkX) <= WEAK_TICK_HALF_WIDTH;
}

/**
 * 分布图格子的类别。
 *
 * **四态而非布尔**：布尔只能表达「加载了没有」，而本功能要回答的核心问题是「加载了在不在跑」
 * ——这两件事在引擎里是分开的（实测纯重生点让 19 格加载但只有 3 格被 tick）。
 */
export const VIEW_CELL = {
  /** 未加载 */
  UNLOADED: "unloaded",
  /** 已加载但未被 tick。**只在弱加载档位产生** */
  LOADED_IDLE: "loadedIdle",
  /** 已加载且被 tick */
  LOADED_TICKING: "loadedTicking",
  /** 真人玩家所在区块 */
  UNDER_PLAYER: "underPlayer",
} as const;

export type ViewCell = (typeof VIEW_CELL)[keyof typeof VIEW_CELL];

/** 分布图五类格子的色码 */
export const VIEW_COLOR = {
  /** 已加载且被 tick */
  loaded: "§a",
  /** 未加载 */
  unloaded: "§8",
  /**
   * 已加载但未被 tick。**红色**：这是本功能最需要警示的一类——加载了却没在跑。
   * **只在弱加载档位出现**，否则玩家会误以为那些档位也有同样问题。
   */
  loadedIdle: "§c",
  /** 假人所在区块。紫色，仅用于本功能 */
  center: "§d",
  /** 真人玩家所在区块。黄色：与绿/红/紫/灰区分度都高 */
  underPlayer: "§e",
} as const;

/**
 * 分布图唯一使用的格子字符。
 *
 * **五类格子共用这一个字符，区分完全由颜色承担**：字符网格靠显示宽度对齐，可选字符越少
 * 错位风险越低。主字体不是等宽字体（实测 `i`=2、`A`=6、空格=4、`■`=7、`░`=8、`█`=9），
 * 必须用 9px 宽的字符。
 *
 * **已知代价**：只用颜色区分对色觉差异玩家不可用，这是明确接受的取舍。
 */
export const VIEW_SYMBOL = { CELL: "█" } as const;

/**
 * 分布图的轴方向说明。
 *
 * **用文字而不是箭头符号**：`→`/`↓` 不在主字体字形表内，使用它们会让整行回退到 fallback
 * 字体，使该行与相邻行字符宽度不一致，网格会错位。
 */
export const VIEW_AXIS_HINT = "右为 X+，下为 Z+";

/** 报告五段的标题文案（集中定义，使测试能断言段存在与顺序） */
export const VIEW_SECTION = {
  TITLE: "加载范围",
  GRID: "分布图",
  LEGEND: "加载",
} as const;

/**
 * 由区块坐标偏移求所属环。
 *
 * 环是**方形环**：第 n 环是 `max(|dx|, |dz|) = n` 的集合，口径与研究文档的逐环读数一致。
 * **不用欧氏距离**：欧氏圆环的每环区块数不规律，截断与汇总都会失真。
 */
export function ringOf(dx: number, dz: number): number {
  return Math.max(Math.abs(dx), Math.abs(dz));
}

/**
 * 取第 n 环的区块总数。
 *
 * 第 0 环只有 1 格；第 n 环是边长 `2n+1` 的方框减去内框，即 `(2n+1)² - (2n-1)² = 8n`。
 */
export function ringSizeOf(ring: number): number {
  if (!Number.isInteger(ring) || ring < 0) return 0;
  return ring === 0 ? 1 : 8 * ring;
}

/** 逐环统计 */
export interface RingStat {
  ring: number;
  loaded: number;
  total: number;
}

/** 把布尔网格统计成逐环数据（`grid[dz + R][dx + R]` 对应偏移 `(dx, dz)`） */
export function ringStatsOf(
  grid: readonly (readonly boolean[])[],
  rings?: number,
): RingStat[] {
  const size = Array.isArray(grid) ? grid.length : 0;
  if (size === 0) return [];

  const center = Math.floor(size / 2);
  // **`rings` 是「返回到第几环」的上界（含）**，不是网格半径：
  // 缺省时才退回按网格边长推导。参考实现如此，曾按网格输出导致多/少一行。
  const limit = typeof rings === "number" && rings >= 0 ? rings : center;
  const stats: RingStat[] = [];

  for (let ring = 0; ring <= limit; ring += 1) {
    let loaded = 0;
    for (let zi = 0; zi < size; zi += 1) {
      const row = grid[zi];
      if (!Array.isArray(row)) continue;
      for (let xi = 0; xi < row.length; xi += 1) {
        if (row[xi] !== true) continue;
        if (ringOf(xi - center, zi - center) === ring) loaded += 1;
      }
    }
    stats.push({ ring, loaded, total: ringSizeOf(ring) });
  }

  return stats;
}

/**
 * 求最外层存在已加载区块的环。
 *
 * **只用于汇总文案，MUST NOT 影响分布图尺寸**——分布图固定画满窗口。
 */
export function outermostLoadedRing(
  grid: readonly (readonly boolean[])[],
): number {
  let outer = 0;
  for (const item of ringStatsOf(grid)) {
    if (item.loaded > 0) outer = item.ring;
  }
  return outer;
}

/**
 * 判定加载范围是否可能超出扫描窗口（最外环仍有已加载区块）。
 *
 * 成立时报告 MUST 追加提示，MUST NOT 假装「窗口外一定没加载」。
 */
export function overflowsWindow(
  grid: readonly (readonly boolean[])[],
): boolean {
  const size = Array.isArray(grid) ? grid.length : 0;
  if (size === 0) return false;

  const center = Math.floor(size / 2);
  for (let zi = 0; zi < size; zi += 1) {
    const row = grid[zi];
    if (!Array.isArray(row)) continue;
    for (let xi = 0; xi < row.length; xi += 1) {
      if (row[xi] !== true) continue;
      if (ringOf(xi - center, zi - center) === center) return true;
    }
  }
  return false;
}

/**
 * 判断某区块是否就是真人玩家所在区块。
 *
 * **精确匹配一格，不扩散**：系统不建模玩家模拟距离覆盖范围——引擎不提供该值，任何固定
 * 范围都是猜的。曾按 9×9 推断导致整片 81 格被误标，图上一大片青，完全看不出玩家位置。
 */
export function isPlayerChunk(
  playerChunks: ReadonlyArray<{ chunkX: number; chunkZ: number }> | undefined,
  target: { chunkX: number; chunkZ: number } | undefined,
): boolean {
  if (!Array.isArray(playerChunks) || !target) return false;
  return playerChunks.some(
    (one) =>
      one && one.chunkX === target.chunkX && one.chunkZ === target.chunkZ,
  );
}

/**
 * 把布尔加载网格转成四态网格。
 *
 * **优先级固定**：假人所在区块 > 真人玩家所在区块 > 已加载且被 tick > 已加载未 tick > 未加载。
 *
 * **红色只在弱加载档位产生**：其他档位的加载全部在跑（实测），把它们标成「未 tick」是误报。
 */
export function toViewCells(
  grid: readonly (readonly boolean[])[],
  mode: string | undefined,
  center: { chunkX: number; chunkZ: number },
  playerChunks?: ReadonlyArray<{ chunkX: number; chunkZ: number }>,
): ViewCell[][] {
  const size = Array.isArray(grid) ? grid.length : 0;
  if (size === 0) return [];

  const mid = Math.floor(size / 2);
  const canBeIdle = mode === CHUNK_LOAD_MODE.WEAK;
  const cells: ViewCell[][] = [];

  for (let zi = 0; zi < size; zi += 1) {
    const row = grid[zi];
    const line: ViewCell[] = [];
    for (let xi = 0; xi < size; xi += 1) {
      if (!Array.isArray(row) || row[xi] !== true) {
        line.push(VIEW_CELL.UNLOADED);
        continue;
      }

      const target = {
        chunkX: center.chunkX + (xi - mid),
        chunkZ: center.chunkZ + (zi - mid),
      };
      if (isPlayerChunk(playerChunks, target)) {
        line.push(VIEW_CELL.UNDER_PLAYER);
        continue;
      }

      if (isTickedChunk(mode, center, target))
        line.push(VIEW_CELL.LOADED_TICKING);
      else if (canBeIdle) line.push(VIEW_CELL.LOADED_IDLE);
      else line.push(VIEW_CELL.LOADED_TICKING);
    }
    cells.push(line);
  }

  return cells;
}

/**
 * 把四态网格渲染成带色码的行数组。
 *
 * **固定画满整个网格，不按最外层截断**：固定尺寸让不同档位、不同位置的报告逐行可比。
 * **每格单独带色码并复位**：四类交替出现，只在行首设一次颜色会串色。
 * **中心格按坐标覆盖**：玩家最需要立刻定位的是「假人在哪」，它不该被任何状态覆盖。
 */
export function buildViewGrid(
  cells: readonly (readonly ViewCell[])[],
  symbols: typeof VIEW_SYMBOL = VIEW_SYMBOL,
  colors: typeof VIEW_COLOR = VIEW_COLOR,
): string[] {
  const size = Array.isArray(cells) ? cells.length : 0;
  if (size === 0) return [];

  const center = Math.floor(size / 2);
  const lines: string[] = [];

  for (let zi = 0; zi < size; zi += 1) {
    const row = cells[zi];
    const painted: string[] = [];
    for (let xi = 0; xi < size; xi += 1) {
      if (xi === center && zi === center) {
        painted.push(`${colors.center}${symbols.CELL}§r`);
        continue;
      }

      const cell = Array.isArray(row) ? row[xi] : undefined;
      if (cell === VIEW_CELL.UNDER_PLAYER)
        painted.push(`${colors.underPlayer}${symbols.CELL}§r`);
      else if (cell === VIEW_CELL.LOADED_TICKING)
        painted.push(`${colors.loaded}${symbols.CELL}§r`);
      else if (cell === VIEW_CELL.LOADED_IDLE)
        painted.push(`${colors.loadedIdle}${symbols.CELL}§r`);
      else painted.push(`${colors.unloaded}${symbols.CELL}§r`);
    }
    lines.push(painted.join(""));
  }

  return lines;
}

/** 报告输入 */
export interface ViewReportInput {
  name: string;
  botId: number;
  dimensionId: string;
  position: { x: number; y: number; z: number };
  chunkX: number;
  chunkZ: number;
  grid: readonly (readonly boolean[])[];
  mode: string | undefined;
  modeLabel: string;
  ticked: number;
  /** 中心是否取自记录（无实体时为真），使玩家能判断「真没加载」还是「取错中心」 */
  centerFromRecord?: boolean;
  playerChunks?: ReadonlyArray<{ chunkX: number; chunkZ: number }>;
}

/**
 * 构造加载范围报告的多行文本。
 *
 * 五段固定顺序（规格「报告由五段构成且顺序固定」）：
 * 标题（名称 + 身份）→ 定位（坐标 / 区块 / 维度）→ 汇总（总数 / 最远环 / 档位）→
 * 分布图 → 图例（符号含义 + tick 为推导 + 优先级）。
 *
 * **纯函数**：输入全是数据，不碰引擎，因此报告内容能在 Node 侧断言。
 */
export function buildViewReport(input: ViewReportInput): string[] {
  const {
    name,
    botId,
    dimensionId,
    position,
    chunkX,
    chunkZ,
    grid,
    mode,
    modeLabel,
    ticked,
    centerFromRecord = false,
    playerChunks,
  } = input ?? ({} as ViewReportInput);

  const stats = ringStatsOf(grid);
  const total = stats.reduce((sum, item) => sum + item.loaded, 0);
  const outer = outermostLoadedRing(grid);
  const overflow = overflowsWindow(grid);

  const lines: string[] = [];

  // 第 1 段：标题（名称供人辨认，身份供跨会话定位）
  lines.push(`§l§6${VIEW_SECTION.TITLE}§r  §f${name}§r §7(Bot #${botId})§r`);

  // 第 2 段：定位
  const fmt = (value: number): string =>
    Number.isFinite(value) ? value.toFixed(1) : "?";
  lines.push(
    `§7坐标§r §f${fmt(position.x)} ${fmt(position.y)} ${fmt(position.z)}§r  §7区块§r §f${chunkX}, ${chunkZ}§r`,
  );
  lines.push(`§7维度§r §f${dimensionId}§r`);
  if (centerFromRecord) lines.push(`§e来源§r §7记录位置（无实体）§r`);
  lines.push("");

  // 第 3 段：汇总
  lines.push(
    `§f共 ${total} 个区块已加载§r§7，最远到环 ${outer}§r  §7档位§r §f${modeLabel}§r`,
  );
  lines.push("");

  // 第 4 段：分布图（固定画满窗口）
  lines.push(`§l§6${VIEW_SECTION.GRID}§r §7(${VIEW_AXIS_HINT})§r`);
  lines.push(
    ...buildViewGrid(toViewCells(grid, mode, { chunkX, chunkZ }, playerChunks)),
  );

  // 第 5 段：图例 + 被 tick 数
  lines.push(
    `${VIEW_COLOR.loaded}${VIEW_SYMBOL.CELL}§r§7${VIEW_SECTION.LEGEND} ` +
      `${VIEW_COLOR.loadedIdle}${VIEW_SYMBOL.CELL}§r§7未tick ` +
      `${VIEW_COLOR.unloaded}${VIEW_SYMBOL.CELL}§r§7未加载 ` +
      `${VIEW_COLOR.center}${VIEW_SYMBOL.CELL}§r§7假人 ` +
      `${VIEW_COLOR.underPlayer}${VIEW_SYMBOL.CELL}§r§7真人玩家§r`,
  );
  lines.push(
    `§7tick 状态由档位推导（引擎无查询接口）；` +
      `§c红色§r§7 只在弱加载档位出现，该档位共 §f${ticked}§r§7 个区块§r`,
  );
  lines.push(
    `§7假人与真人玩家所在区块优先着色（假人 > 真人玩家 > 已加载 > 未加载）§r`,
  );

  if (overflow) lines.push(`§e⚠ 最外环仍有加载，范围可能超出本图§r`);

  return lines;
}

// ═══ 与参考 core/chunk-load.js 对齐的补充导出 ═══

/** v4 记录的合法档位集合（历史版本冻结，不随当前全集扩张） */
export const CHUNK_LOAD_MODES_V4: ReadonlyArray<string> = Object.freeze([
  CHUNK_LOAD_MODE.NONE,
  CHUNK_LOAD_MODE.WEAK,
  CHUNK_LOAD_MODE.INHERIT57,
]);

/** 取档位配置里的模式专属参数（本版本恒为空对象，保留扩展位） */
export function modeParamsOf(config?: unknown): Record<string, unknown> {
  if (typeof config !== "object" || config === null) return {};
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(
    config as Record<string, unknown>,
  )) {
    if (key === "mode") continue;
    params[key] = value;
  }
  return params;
}

/** 重生结果分类（参考同源） */
export const RESPAWN_OUTCOME = {
  FAILED: "failed",
  NOT_HOMED: "notHomed",
  POSE_MISSING: "poseMissing",
  OK: "ok",
} as const;

export type RespawnOutcome =
  (typeof RESPAWN_OUTCOME)[keyof typeof RESPAWN_OUTCOME];

/**
 * 由三步结果归类重生结果。未复活时后续两步没有意义，直接 FAILED。
 */
export function classifyRespawn(input?: {
  respawned?: boolean;
  homed?: boolean;
  poseApplied?: boolean;
}): RespawnOutcome {
  if (input?.respawned !== true) return RESPAWN_OUTCOME.FAILED;
  if (input.homed !== true) return RESPAWN_OUTCOME.NOT_HOMED;
  if (input.poseApplied !== true) return RESPAWN_OUTCOME.POSE_MISSING;
  return RESPAWN_OUTCOME.OK;
}

/**
 * 该分类是否意味着「实体已经活了」。**只有 FAILED 才允许把结果标成失败**：
 * 其余三类实体已复活、名额已占，报失败会引发反复重生。
 * 用白名单而非黑名单：未知值一律不算已复活。
 */
export function isRespawnAlive(outcome: unknown): boolean {
  return (
    outcome === RESPAWN_OUTCOME.OK ||
    outcome === RESPAWN_OUTCOME.NOT_HOMED ||
    outcome === RESPAWN_OUTCOME.POSE_MISSING
  );
}

/** 默认档位配置对象（每次新建，避免共享可变对象） */
export function defaultChunkLoad(): { mode: string } {
  return { mode: CHUNK_LOAD_MODE.NONE };
}

/** 把任意历史写法归一成 `{ mode }` 对象；非法值回退默认 */
export function normalizeChunkLoad(value: unknown): { mode: string } {
  if (typeof value === "string") {
    return isValidMode(value) ? { mode: value } : defaultChunkLoad();
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const mode = (value as { mode?: unknown }).mode;
    if (isValidMode(mode))
      return { ...(value as object), mode } as { mode: string };
  }
  return defaultChunkLoad();
}

/** 取记录的档位配置对象（保留扩展键，mode 用归一后的值） */
export function chunkLoadConfigOf(record: unknown): { mode: string } {
  const config = (record as { chunkLoad?: unknown } | null | undefined)
    ?.chunkLoad;
  if (typeof config === "object" && config !== null && !Array.isArray(config)) {
    return { ...(config as object), mode: chunkLoadOf(record as never) } as {
      mode: string;
    };
  }
  return { mode: chunkLoadOf(record as never) };
}
