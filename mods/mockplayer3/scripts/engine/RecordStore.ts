// ─── 记录存储：DP 寻址唯一实现 ────────────────────────────────────
// 键空间：mp:nextBotId / mp:bot:<id> / mp:name:<名> / mp:config / mp:store:bind:<id>
//         / mp:legacy:pending:<旧名>（待迁物品标记，值=格数）
//         / mp:backup:<id>:v<来源版本>（迁移前原文备份，保留最近若干代）。
// 键名一律含 botId 不含显示名（改名零迁移，"(2)" 幽灵无从污染键空间）。
// writeRecord/writeConfig 唯一合法调用方=SaveGate（唯一写入口纪律）；
// 绑定表与记录覆写解耦——绑定混进记录 JSON 会被整体覆写丢失。
//
// 读盘走「版本识别 → 备份 → 逐级迁移 → 按当前版本校验」：低版本记录迁移后标记待回写，
// 由 SaveGate 在本轮启动内写回一次；迁移失败或过新版本一律**不改写原键**。

import { world } from "@minecraft/server";
import type { BotRecord, StorageBinding } from "../domain/Record";
import { CURRENT_BINDING_VERSION, isBindingShape } from "../domain/Record";
import type { GlobalConfig } from "../domain/Config";
import { defaultConfig, mergeConfig, storedWorkModePolicy, WORK_MODE_POLICY_V_ALL_ON } from "../domain/Config";
import { filterBackupKeys, recordBackupKey, selectBackupsToPrune } from "../domain/RecordBackup";
import { migrateRecord } from "../domain/RecordMigrate";
import { CURRENT_RECORD_VERSION, detectVersion, validateByVersion } from "../domain/RecordVersion";
import { readJson, readRaw, removeKey, writeJson, writeRaw } from "./Dp";

/** 身份计数器键 */
export const NEXT_ID_KEY = "mp:nextBotId";
/** 记录键前缀 */
export const BOT_PREFIX = "mp:bot:";
/** 名字票据键前缀（值=botId） */
export const NAME_PREFIX = "mp:name:";
/** 全局配置键 */
export const CONFIG_KEY = "mp:config";
/** 物品仓绑定表键前缀（独立键，写穿与记录覆写解耦） */
export const BIND_PREFIX = "mp:store:bind:";
/** 旧物品待迁标记键前缀（值=待迁格数）：写不进仓的 v2 物品键，升级/就绪后再导入 */
export const LEGACY_PENDING_PREFIX = "mp:legacy:pending:";

/** 一条记录的迁移失败/备份失败明细（botId + 原因，供启动日志与命令输出）。 */
export interface RecordIssue {
  botId: number;
  reason: string;
}

/** 读盘报告：启动日志与命令面板共用的分项统计。 */
export interface RecordLoadReport {
  /** 迁入（来源版本 → 当前版本） */
  migrated: Array<{ botId: number; from: number }>;
  /** 失败（原文保留，未加载） */
  failed: RecordIssue[];
  /** 版本高于当前支持（原文保留，未加载） */
  tooNew: Array<{ botId: number; version: number }>;
  /** 备份写入失败（不阻断迁移） */
  backupFailed: RecordIssue[];
}

/** 读盘结果：记录、报告，以及需要回写当前结构的 botId。 */
export interface RecordLoadResult {
  records: BotRecord[];
  report: RecordLoadReport;
  needsWriteBack: number[];
}

/** 空报告（无迁移时也返回可渲染结构，调用方不必判空）。 */
export function emptyRecordLoadReport(): RecordLoadReport {
  return { migrated: [], failed: [], tooNew: [], backupFailed: [] };
}

/** 单条记录的读盘产物。 */
interface LoadOutcome {
  record?: BotRecord;
  /** 键根本不存在（不是损坏，也不是旧版本） */
  missing?: boolean;
  /** 未加载的原因（失败或过新） */
  reason?: string;
  /** 过新版本号：给出时说明这条记录应被跳过且不改写 */
  tooNewVersion?: number;
  /** 迁入来源版本：给出时说明需要在启动内回写 */
  migratedFrom?: number;
  /** 备份失败原因（不阻断迁移） */
  backupError?: string;
}

export class RecordStore {
  // ─── 身份 ──

  /** 分配下一个稳定 botId（读-增-写；单线程 tick 模型内无竞态） */
  allocateBotId(): number {
    const cur = world.getDynamicProperty(NEXT_ID_KEY);
    const next = (typeof cur === "number" && cur >= 0 ? Math.floor(cur) : 0) + 1;
    world.setDynamicProperty(NEXT_ID_KEY, next);
    return next;
  }

  // ─── 记录 ──

  /**
   * 读一条记录并完成版本处理。
   *
   * 缺版本字段或版本低于当前：先备份原文，再逐级迁移，最后按当前版本校验；任一步失败都
   * 只返回原因，**不动原键**。过新版本与非法版本号同样只返回原因。
   *
   * @param botId 假人身份
   * @param key 记录键
   */
  private loadKey(botId: number, key: string): LoadOutcome {
    const raw = readRaw(key);
    if (raw === undefined) return { missing: true };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { reason: `记录解析失败：${message}` };
    }

    const detected = detectVersion(parsed);
    if (!detected.ok) {
      if (detected.tooNew) return { reason: detected.reason, tooNewVersion: detected.version };
      return { reason: detected.reason };
    }

    // 已是当前版本：按当前版本的字段表精确校验，不做任何就地修补
    if (detected.version === CURRENT_RECORD_VERSION) {
      const checked = validateByVersion(parsed, CURRENT_RECORD_VERSION);
      if (!checked.ok) return { reason: `记录字段非法：${checked.errors.join("；")}` };
      return { record: parsed as BotRecord };
    }

    // 低版本：备份原文 → 逐级迁移 → 按当前版本校验
    const backupError = this.writeBackup(botId, detected.version, raw);

    const migrated = migrateRecord(parsed);
    if (!migrated.ok) {
      return { reason: `迁移失败（原始记录已保留）：${migrated.reason}`, backupError };
    }

    const checked = validateByVersion(migrated.record, CURRENT_RECORD_VERSION);
    if (!checked.ok) {
      return {
        reason: `迁移后校验失败（原始记录已保留）：${checked.errors.join("；")}`,
        backupError,
      };
    }

    return { record: migrated.record as unknown as BotRecord, migratedFrom: detected.version, backupError };
  }

  /**
   * 读单条记录（只读路径：不做回写，迁移结果由调用方使用）。
   *
   * 失败时返回 undefined 并告警；原文保留在盘上，修好后可再次读取。
   */
  loadRecord(botId: number): BotRecord | undefined {
    const key = `${BOT_PREFIX}${botId}`;
    const outcome = this.loadKey(botId, key);
    if (outcome.missing) return undefined;
    if (!outcome.record) {
      const suffix = outcome.tooNewVersion !== undefined ? `（版本 ${outcome.tooNewVersion} 过新）` : "";
      console.error(`[mockplayer3] 记录 ${key} 未加载${suffix}：${outcome.reason ?? "未知原因"}`);
      return undefined;
    }
    return outcome.record;
  }

  /**
   * 前缀枚举全部记录并完成版本处理（启动对账/迁移命令共用）。
   *
   * 与 `loadRecord` 的区别：返回分项报告与待回写清单，交给 SaveGate 回写。
   */
  loadAll(): RecordLoadResult {
    const result: RecordLoadResult = {
      records: [],
      report: emptyRecordLoadReport(),
      needsWriteBack: [],
    };

    for (const id of world.getDynamicPropertyIds()) {
      if (!id.startsWith(BOT_PREFIX)) continue;

      const botId = Number(id.slice(BOT_PREFIX.length));
      if (!Number.isInteger(botId) || botId < 1) {
        console.error(`[mockplayer3] 记录键 ${id} 的身份非法（应为正整数），已跳过`);
        continue;
      }

      const outcome = this.loadKey(botId, id);

      if (outcome.missing) continue;

      if (outcome.tooNewVersion !== undefined) {
        result.report.tooNew.push({ botId, version: outcome.tooNewVersion });
        console.warn(`[mockplayer3] 记录 ${id} 版本高于当前支持，已跳过且不改写：${outcome.reason ?? ""}`);
        continue;
      }

      if (!outcome.record) {
        result.report.failed.push({ botId, reason: outcome.reason ?? "未知原因" });
        console.error(`[mockplayer3] 记录 ${id} 未加载：${outcome.reason ?? "未知原因"}`);
        continue;
      }

      if (outcome.backupError) {
        result.report.backupFailed.push({ botId, reason: outcome.backupError });
        console.warn(`[mockplayer3] 记录 ${id} 迁移备份失败（迁移照常进行）：${outcome.backupError}`);
      }

      if (outcome.migratedFrom !== undefined) {
        result.report.migrated.push({ botId, from: outcome.migratedFrom });
        result.needsWriteBack.push(botId);
      }

      result.records.push(outcome.record);
    }

    return result;
  }

  /**
   * 记录直写（唯一合法调用方=SaveGate，越级即违反唯一写入口纪律）。
   * 超限由 Dp.writeJson 抛编程错误（记录只存纯状态，本应远小于上限，F-24）。
   */
  writeRecord(record: BotRecord): void {
    writeJson(`${BOT_PREFIX}${record.botId}`, record);
  }

  /** 删除记录键与它的全部迁移备份（删除流程由管线保证成套清理） */
  deleteRecord(botId: number): void {
    removeKey(`${BOT_PREFIX}${botId}`);
    this.deleteBackups(botId);
  }

  // ─── 迁移备份 ──

  /** 某假人的全部备份键（按前缀枚举） */
  backupKeys(botId: number): string[] {
    return filterBackupKeys(world.getDynamicPropertyIds(), botId);
  }

  /**
   * 把迁移前的原文写进备份键。
   *
   * 备份是保险而非前置条件：失败只返回原因，不阻断迁移。
   *
   * @param botId 假人身份
   * @param fromVersion 迁移来源版本
   * @param raw 原文
   * @returns 失败原因；成功时返回 undefined
   */
  private writeBackup(botId: number, fromVersion: number, raw: string): string | undefined {
    const key = recordBackupKey(botId, fromVersion);
    try {
      writeRaw(key, raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return `写入备份 ${key} 失败：${message}`;
    }

    // 清理失败不影响迁移结果——备份多留几份不算错
    try {
      this.pruneBackups(botId);
    } catch {
      // 下次迁移再试
    }

    return undefined;
  }

  /** 备份键数量收敛到上限（保留来源版本号最大的若干代） */
  private pruneBackups(botId: number): void {
    for (const key of selectBackupsToPrune(world.getDynamicPropertyIds(), botId)) {
      removeKey(key);
    }
  }

  /** 删除某假人的全部备份键 */
  deleteBackups(botId: number): void {
    for (const key of this.backupKeys(botId)) removeKey(key);
  }

  // ─── 名字票据（mp:name:<名> → botId；创建期占位即仲裁票据） ──

  /** 现名索引（规范化名 → botId）——迁移幂等比对/占用仲裁依据 */
  loadNameIndex(): Map<string, number> {
    const index = new Map<string, number>();
    for (const id of world.getDynamicPropertyIds()) {
      if (!id.startsWith(NAME_PREFIX)) continue;
      const v = world.getDynamicProperty(id);
      if (typeof v === "number") index.set(id.slice(NAME_PREFIX.length), v);
    }
    return index;
  }

  /** 查某名字的票据归属（无票 = 未被占用） */
  lookupBotId(name: string): number | undefined {
    const v = world.getDynamicProperty(`${NAME_PREFIX}${name}`);
    return typeof v === "number" ? v : undefined;
  }

  /** 占名票据（创建/改名时写） */
  claimName(name: string, botId: number): void {
    world.setDynamicProperty(`${NAME_PREFIX}${name}`, botId);
  }

  /** 释放名票据（删除/改名旧名） */
  releaseName(name: string): void {
    removeKey(`${NAME_PREFIX}${name}`);
  }

  // ─── 配置 ──

  /** 读全局配置（损坏/缺字段逐字段回退默认；合并纯函数在 domain） */
  loadConfig(): GlobalConfig {
    const raw = readJson(CONFIG_KEY);
    const config = mergeConfig(raw);
    // 旧档整表重置时只报一次性质说明；管理员此后的逐项关闭照旧生效
    if (raw !== undefined && storedWorkModePolicy(raw) < WORK_MODE_POLICY_V_ALL_ON) {
      console.warn("[mockplayer3] 工作模式启用表按新默认整表重置一次：全部模式默认启用（缺59），面板可逐项关回");
    }
    return config;
  }

  /** 配置直写（唯一合法调用方=SaveGate，同 writeRecord 纪律） */
  writeConfig(config: GlobalConfig): void {
    writeJson(CONFIG_KEY, config);
  }

  /** 配置默认值（装配期快照注入用） */
  static defaults(): GlobalConfig {
    return defaultConfig();
  }

  // ─── 绑定表（独立键域；写方=ItemVault 写穿，本类只做存取） ──

  /** 读某假人的槽位绑定表（损坏按缺失） */
  loadBinding(botId: number): StorageBinding | undefined {
    const parsed = readJson<StorageBinding>(`${BIND_PREFIX}${botId}`);
    if (parsed === undefined) return undefined;
    if (!isBindingShape(parsed)) {
      console.error(`[mockplayer3] 绑定表 ${BIND_PREFIX}${botId} 损坏已跳过`);
      return undefined;
    }
    // 旧表没有版本戳：读时补上，下一次写穿自然落成当前版本（不额外写盘）
    if (parsed.bindingVersion === undefined) parsed.bindingVersion = CURRENT_BINDING_VERSION;
    return parsed;
  }

  /** 写穿绑定表（事件驱动，不经 SaveGate——解耦即其存在理由） */
  writeBinding(botId: number, binding: StorageBinding): void {
    writeJson(`${BIND_PREFIX}${botId}`, binding);
  }

  /** 删绑定表（删除假人时随三键齐删） */
  deleteBinding(botId: number): void {
    removeKey(`${BIND_PREFIX}${botId}`);
  }

  /** 全部绑定表 botId（启动对账：与 mp:bot:* 互验，孤儿绑定回收） */
  listBindingBotIds(): number[] {
    const ids: number[] = [];
    for (const id of world.getDynamicPropertyIds()) {
      if (!id.startsWith(BIND_PREFIX)) continue;
      const botId = Number(id.slice(BIND_PREFIX.length));
      if (Number.isInteger(botId) && botId >= 1) ids.push(botId);
    }
    return ids;
  }
}
