import { useEffect, useRef, useState } from "react";
import type { Role } from "./ui";
import {
  IDLE_CAPACITY, type IdleActivity, type IdleAssignment,
} from "./hall-layout";
import { loadHallSnapshot, saveHallIdle } from "./hall-state";

// 空闲行为系统（纯大厅表现层，不改 presence、不影响派活与统计）：
// 空闲角色随机选择活动并走过去执行一段时间，再随机换下一个——
// 工位刷手机 / 茶水角端杯喝茶 / 资料书架前看书 / 休息角沙发放松。
// 选择带权重（经理以经理办公室为主，外出频率低）、不连续重复同一
// 活动超过两次、各区域槽位有限（满了选其他活动）、不同角色错开
// 节奏（到期时刻随机 + 同一时段最多两人换活动，避免全员同步移动）。
// 一有任务/开会/评审（presence 非 idle 或 inMeeting）立刻结束活动；
// 活动最短停留 90 秒防频繁往返。计时在前端本地推进并持久化：
// 切页/刷新回来没到期的原地续上，已到期的直接换新活动落位。

export interface IdleEntry extends IdleAssignment {
  until: number;
  repeat: number; // 当前活动连续第几次
}
export type IdleState = Map<number, IdleEntry>;

const ACTIVITIES: IdleActivity[] = ["phone", "tea", "read", "rest"];
// 权重：普通角色四处走动，经理主要在办公室、偶尔外出
const WEIGHTS: Record<IdleActivity, number> = { phone: 34, tea: 20, read: 24, rest: 22 };
const MANAGER_WEIGHTS: Record<IdleActivity, number> = { phone: 72, tea: 10, read: 10, rest: 8 };
// 活动时长（秒）：1.5–5 分钟随机，经理在办公室停留更久、外出更短
const DURATIONS: Record<IdleActivity, [number, number]> = {
  phone: [90, 240], tea: [90, 210], read: [120, 300], rest: [120, 300],
};
const MANAGER_DURATIONS: Record<IdleActivity, [number, number]> = {
  phone: [180, 420], tea: [60, 150], read: [60, 150], rest: [60, 120],
};
const MAX_CHANGES_PER_WINDOW = 2; // 错峰：8 秒内最多两人换活动出发
const CHANGE_WINDOW_MS = 8000;

type IdleRole = Pick<Role, "id" | "presenceStatus" | "enabled" | "inMeeting" | "isManager">;

function durationMs(
  activity: IdleActivity, isManager: boolean, rng: () => number,
): number {
  const [lo, hi] = (isManager ? MANAGER_DURATIONS : DURATIONS)[activity];
  return (lo + rng() * (hi - lo)) * 1000;
}

// 当前各活动占用：空闲者占的槽位 + 解析中/刚完成角色的预占
function occupancy(state: IdleState, roles: IdleRole[], excludeId: number) {
  const usedSlots: Record<string, Set<number>> = { tea: new Set(), read: new Set(), rest: new Set() };
  for (const [id, entry] of state) {
    if (id === excludeId) continue;
    usedSlots[entry.activity]?.add(entry.slot);
  }
  const parsing = roles.filter((r) =>
    r.enabled && !r.inMeeting && r.presenceStatus === "parsing").length;
  const doneCount = roles.filter((r) =>
    r.enabled && !r.inMeeting && !r.isManager && r.presenceStatus === "done").length;
  const free: Record<Exclude<IdleActivity, "phone">, number> = {
    tea: IDLE_CAPACITY.tea - usedSlots.tea!.size,
    read: IDLE_CAPACITY.read - parsing - usedSlots.read!.size,
    rest: IDLE_CAPACITY.rest - doneCount - usedSlots.rest!.size,
  };
  return { usedSlots, free };
}

function pickActivity(
  state: IdleState, roles: IdleRole[], role: IdleRole,
  prev: IdleEntry | undefined, rng: () => number,
): IdleEntry {
  const { usedSlots, free } = occupancy(state, roles, role.id);
  const base = role.isManager ? MANAGER_WEIGHTS : WEIGHTS;
  const weights = ACTIVITIES.map((a) => {
    if (a !== "phone" && free[a] <= 0) return 0; // 区域满了选其他活动
    let w = base[a];
    if (prev && a === prev.activity) {
      // 不连续重复太多次：第二次权重打折，第三次直接排除
      w = prev.repeat >= 2 ? 0 : w * 0.35;
    }
    return w;
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  let activity: IdleActivity = "phone";
  if (total > 0) {
    let roll = rng() * total;
    for (let i = 0; i < ACTIVITIES.length; i++) {
      roll -= weights[i]!;
      if (roll <= 0) { activity = ACTIVITIES[i]!; break; }
    }
  }
  // 占一个空槽位（茶水角按优先序、资料/休息按序号，assignmentFor 顺延）
  let slot = 0;
  if (activity !== "phone") {
    const used = usedSlots[activity]!;
    while (used.has(slot)) slot++;
  }
  return {
    activity, slot,
    until: 0, // 由调用方按 now + 时长填
    repeat: prev && prev.activity === activity ? prev.repeat + 1 : 1,
  };
}

// 纯状态推进：给定当前角色与时刻，算出下一状态。
// recentChanges 记录最近换活动的时刻做错峰（调用方持有并传回）。
export function advanceIdle(
  state: IdleState, roles: IdleRole[], now: number,
  recentChanges: number[] = [], rng: () => number = Math.random,
  // 恢复快照时离开期间到期的活动直接换新落位，不受错峰封顶
  initial = false,
): { state: IdleState; recentChanges: number[] } {
  const next: IdleState = new Map(state);
  const changes = recentChanges.filter((t) => now - t < CHANGE_WINDOW_MS);
  const idleRoles = roles.filter((r) =>
    r.enabled && r.presenceStatus === "idle" && !r.inMeeting);
  const idleIds = new Set(idleRoles.map((r) => r.id));

  // 打断：开工/开会/评审/停用/删除立刻结束空闲活动
  for (const id of [...next.keys()]) {
    if (!idleIds.has(id)) next.delete(id);
  }

  // 新空闲者先在工位刷手机，随机错开一段时间后再第一次外出，
  // 避免全员同时起身。首次打开/恢复快照时（initial）没有保存记录
  // 的空闲者直接随机选活动落位，大厅一打开就有人在喝茶/看书。
  for (const role of idleRoles) {
    if (!next.has(role.id)) {
      if (initial) {
        const entry = pickActivity(next, roles, role, undefined, rng);
        entry.until = now + durationMs(entry.activity, role.isManager, rng);
        next.set(role.id, entry);
      } else {
        next.set(role.id, {
          activity: "phone", slot: 0, repeat: 1,
          until: now + (25 + rng() * 110) * 1000,
        });
      }
    }
  }

  // 到期换活动：按到期先后处理，同一时段出发人数封顶，其余顺延
  const expired = idleRoles
    .filter((r) => (next.get(r.id)?.until ?? Infinity) <= now)
    .sort((a, b) => (next.get(a.id)?.until ?? 0) - (next.get(b.id)?.until ?? 0));
  for (const role of expired) {
    const prev = next.get(role.id);
    if (!prev) continue;
    if (!initial && changes.length >= MAX_CHANGES_PER_WINDOW) {
      // 错峰顺延 6–20 秒再换，不与刚出发的人挤同一条路
      next.set(role.id, { ...prev, until: now + (6 + rng() * 14) * 1000 });
      continue;
    }
    const entry = pickActivity(next, roles, role, prev, rng);
    entry.until = now + durationMs(entry.activity, role.isManager, rng);
    next.set(role.id, entry);
    if (entry.activity !== prev.activity) changes.push(now);
  }
  return { state: next, recentChanges: changes };
}

function restoreIdleState(roles: IdleRole[], now: number): IdleState {
  const snap = loadHallSnapshot();
  const state: IdleState = new Map();
  for (const e of snap?.idle ?? []) {
    state.set(e.roleId, {
      activity: e.activity as IdleActivity,
      slot: e.slot, until: e.until, repeat: e.repeat,
    });
  }
  // 旧版茶水轮换迁移：正在喝茶的人续上喝茶活动到原到期时刻
  if (state.size === 0 && snap?.tea?.teaRoleId != null && snap.tea.teaUntil > now) {
    state.set(snap.tea.teaRoleId, {
      activity: "tea", slot: 0, until: snap.tea.teaUntil, repeat: 1,
    });
  }
  // 离开期间已到期的活动直接换新（advanceIdle 处理），回来落位新区域
  return advanceIdle(state, roles, now, [], Math.random, true).state;
}

function persistIdleState(state: IdleState) {
  saveHallIdle([...state.entries()].map(([roleId, e]) => ({
    roleId, activity: e.activity, slot: e.slot, until: e.until, repeat: e.repeat,
  })));
}

function sameAssignments(
  a: ReadonlyMap<number, IdleAssignment>, b: IdleState,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, entry] of b) {
    const old = a.get(id);
    if (!old || old.activity !== entry.activity || old.slot !== entry.slot) return false;
  }
  return true;
}

// React 钩子：每秒推进一次；角色数据变化（轮询）时立即推进，
// 状态变化能马上打断活动。挂载时同步恢复保存的活动并按当前时刻
// 推进：切页/刷新回来第一帧就在当前活动区域与姿势。
export function useIdleActivities(
  roles: Role[],
): ReadonlyMap<number, IdleAssignment> {
  const stateRef = useRef<IdleState | null>(null);
  const changesRef = useRef<number[]>([]);
  if (stateRef.current == null) {
    stateRef.current = restoreIdleState(roles, Date.now());
  }
  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const [assignments, setAssignments] = useState<ReadonlyMap<number, IdleAssignment>>(
    () => new Map(stateRef.current),
  );

  useEffect(() => {
    const tick = () => {
      if (!stateRef.current) return;
      const result = advanceIdle(
        stateRef.current, rolesRef.current, Date.now(), changesRef.current,
      );
      stateRef.current = result.state;
      changesRef.current = result.recentChanges;
      persistIdleState(stateRef.current);
      setAssignments((prev) =>
        sameAssignments(prev, stateRef.current!) ? prev : new Map(stateRef.current));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearInterval(timer);
      if (stateRef.current) persistIdleState(stateRef.current);
    };
  }, [roles]);

  return assignments;
}
