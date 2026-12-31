import { useEffect, useRef, useState } from "react";
import type { Role } from "./ui";
import { loadHallSnapshot, saveHallTea } from "./hall-state";

// 久待命轮换喝茶（纯大厅表现层，不改 presence 状态、不影响派活与统计）：
// 角色持续待命（idle）超过约 10 分钟后，轮换 1 人去茶水角坐约 2.5 分钟，
// 其余待命角色仍坐工位刷手机；喝完回工位进入 5 分钟冷却，下一位久待命者再去，
// 公平轮流不总同一个人。角色一旦进入非 idle 状态立即结束喝茶、计时清零。
// 计时依据：服务端 presenceUpdatedAt（状态最后更新时间）；缺失/无效时
// 以前端首次观测到 idle 的时间起算（刷新后重新计时）。

export const TEA_CONFIG = {
  idleThresholdMs: 10 * 60 * 1000, // 持续待命满 10 分钟才有资格
  stayMs: 150 * 1000, // 喝茶停留约 2.5 分钟
  cooldownMs: 5 * 60 * 1000, // 喝完回工位后 5 分钟内不再去
  gapMs: 30 * 1000, // 两轮喝茶之间至少间隔 30 秒，节奏克制
};

export interface TeaState {
  teaRoleId: number | null;
  teaUntil: number;
  lastTeaEndAt: Map<number, number>; // 每人上次喝茶结束时间（公平轮换+冷却）
  lastAnyTeaEndAt: number;
  firstSeenIdleAt: Map<number, number>; // presenceUpdatedAt 不可用时的兜底计时
}

export function initialTeaState(): TeaState {
  return {
    teaRoleId: null, teaUntil: 0,
    lastTeaEndAt: new Map(), lastAnyTeaEndAt: 0, firstSeenIdleAt: new Map(),
  };
}

type TeaRole = Pick<Role, "id" | "presenceStatus" | "enabled" | "presenceUpdatedAt" | "inMeeting">;

function idleSince(role: TeaRole, state: TeaState, now: number): number {
  const serverAt = Date.parse(role.presenceUpdatedAt ?? "");
  if (Number.isFinite(serverAt) && serverAt <= now) return serverAt;
  let seen = state.firstSeenIdleAt.get(role.id);
  if (seen == null) {
    seen = now;
    state.firstSeenIdleAt.set(role.id, seen);
  }
  return seen;
}

// 纯状态推进：给定当前角色与时刻，算出下一状态（同一时刻至多 1 人喝茶）。
export function advanceTea(
  state: TeaState, roles: TeaRole[], now: number,
  config = TEA_CONFIG,
): TeaState {
  const next: TeaState = {
    teaRoleId: state.teaRoleId, teaUntil: state.teaUntil,
    lastTeaEndAt: new Map(state.lastTeaEndAt),
    lastAnyTeaEndAt: state.lastAnyTeaEndAt,
    firstSeenIdleAt: new Map(state.firstSeenIdleAt),
  };
  const byId = new Map(roles.map((r) => [r.id, r]));

  // 非 idle 的角色清掉兜底计时（下次待命重新起算）
  for (const role of roles) {
    if (role.presenceStatus !== "idle" || !role.enabled) {
      next.firstSeenIdleAt.delete(role.id);
    }
  }

  // 正在喝茶：到期回工位；状态变化（开工/评审等）、被叫去开会
  // （inMeeting）或被停用/删除立即中断，起身去会议区。
  // 自然到期按 teaUntil 记结束时间：切页/刷新离开期间到期的，回来后
  // 冷却与轮间隔按真实结束时刻算，不会因为回来晚就重新计时。
  if (next.teaRoleId != null) {
    const current = byId.get(next.teaRoleId);
    const interrupted = !current || !current.enabled ||
      current.presenceStatus !== "idle" || current.inMeeting;
    if (interrupted || now >= next.teaUntil) {
      const endedAt = interrupted ? now : Math.min(now, next.teaUntil || now);
      next.lastTeaEndAt.set(next.teaRoleId, endedAt);
      next.lastAnyTeaEndAt = endedAt;
      next.teaRoleId = null;
      next.teaUntil = 0;
    } else {
      return next; // 还在喝，茶水角只去 1 人
    }
  }

  // 两轮之间留间隔，避免刚回工位又立刻换人出发
  if (next.lastAnyTeaEndAt && now - next.lastAnyTeaEndAt < config.gapMs) return next;

  const eligible = roles
    .filter((r) => r.enabled && r.presenceStatus === "idle" && !r.inMeeting)
    .filter((r) => now - idleSince(r, next, now) >= config.idleThresholdMs)
    .filter((r) => {
      const last = next.lastTeaEndAt.get(r.id);
      return last == null || now - last >= config.cooldownMs;
    })
    .sort((a, b) => {
      // 公平轮流：没喝过/最久没喝的优先，其次待命最久的优先
      const la = next.lastTeaEndAt.get(a.id) ?? 0;
      const lb = next.lastTeaEndAt.get(b.id) ?? 0;
      if (la !== lb) return la - lb;
      return idleSince(a, next, now) - idleSince(b, next, now) || a.id - b.id;
    });
  const pick = eligible[0];
  if (pick) {
    next.teaRoleId = pick.id;
    next.teaUntil = now + config.stayMs;
  }
  return next;
}

function restoreTeaState(): TeaState {
  const saved = loadHallSnapshot()?.tea;
  if (!saved) return initialTeaState();
  return {
    teaRoleId: saved.teaRoleId,
    teaUntil: saved.teaUntil,
    lastTeaEndAt: new Map(saved.lastTeaEndAt),
    lastAnyTeaEndAt: saved.lastAnyTeaEndAt,
    firstSeenIdleAt: new Map(saved.firstSeenIdleAt),
  };
}

function persistTeaState(state: TeaState) {
  saveHallTea({
    teaRoleId: state.teaRoleId,
    teaUntil: state.teaUntil,
    lastTeaEndAt: [...state.lastTeaEndAt.entries()],
    lastAnyTeaEndAt: state.lastAnyTeaEndAt,
    firstSeenIdleAt: [...state.firstSeenIdleAt.entries()],
  });
}

// React 钩子：每秒推进一次；角色数据变化（轮询）时立即推进，
// 状态变化能马上中断喝茶，不等下一秒。
// 挂载时同步恢复保存的轮换状态并按当前时刻推进：切页/刷新回来
// 喝茶的人第一帧就在茶水角（或已到期直接回工位），不从工位重走；
// 待命计时、冷却、公平轮换记录都不因切页/刷新重置。
export function useTeaRotation(roles: Role[]): number | null {
  const stateRef = useRef<TeaState | null>(null);
  if (stateRef.current == null) {
    stateRef.current = advanceTea(restoreTeaState(), roles, Date.now());
  }
  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const [teaRoleId, setTeaRoleId] = useState<number | null>(
    () => stateRef.current?.teaRoleId ?? null,
  );

  useEffect(() => {
    const tick = () => {
      if (!stateRef.current) return;
      stateRef.current = advanceTea(stateRef.current, rolesRef.current, Date.now());
      persistTeaState(stateRef.current);
      setTeaRoleId((prev) => (prev === stateRef.current?.teaRoleId ? prev : stateRef.current?.teaRoleId ?? null));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearInterval(timer);
      if (stateRef.current) persistTeaState(stateRef.current);
    };
  }, [roles]);

  return teaRoleId;
}
