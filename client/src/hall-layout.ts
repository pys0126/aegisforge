import type { Role } from "./ui";

// 大厅布局：CPU 2.5D 大厅（hall2d.tsx）的世界坐标、站位与
// 「状态 → 位置/动作」映射。槽位按圆胖体型留足间距（等距投影下
// 相邻座位屏幕横向间隔 > 身体宽度），角色与角色永不重叠；
// 同区域人数超过槽位时溢出者去排队站位，绝不共用座位。

export const FLOOR_W = 23;
export const FLOOR_D = 16;
export const MANAGER_SEAT = { x: -8.8, z: -6.95, facing: 0 };

export function deskPos(i: number): { x: number; z: number } {
  const col = i % 3, row = Math.floor(i / 3);
  return { x: -3.9 + col * 2.8, z: -4.85 + row * 2.7 };
}

export interface Slot { x: number; z: number; facing: number }

export const MEETING_SLOTS: Slot[] = [
  { x: 5.05, z: -5.3, facing: Math.PI / 2 },
  { x: 6.4, z: -3.62, facing: Math.PI },
  { x: 7.9, z: -3.62, facing: Math.PI },
  { x: 9.4, z: -3.62, facing: Math.PI },
  { x: 6.4, z: -6.98, facing: 0 },
  { x: 7.9, z: -6.98, facing: 0 },
  { x: 9.4, z: -6.98, facing: 0 },
  { x: 10.55, z: -5.3, facing: -Math.PI / 2 },
];
// 资料区：单列面朝书架，间距 1.55（旧双列同 z 两人屏幕上必然重叠，已改）
export const ARCHIVE_SLOTS: Slot[] = [0, 1, 2, 3].map((i) => ({
  x: 9.55, z: -1.1 + i * 1.55, facing: Math.PI / 2,
}));
// 评审区：单列面朝白板，间距 1.55
export const REVIEW_SLOTS: Slot[] = [0, 1, 2, 3].map((i) => ({
  x: -9.6, z: 2.6 + i * 1.55, facing: -Math.PI / 2,
}));
// 休息角：沙发只坐 2 人且间距 1.9（旧三人间距 1.25 在等距投影下
// 身体必然叠在一起），第 3 人坐旁边的单人扶手椅，其余站立排队位。
export const REST_SLOTS: Slot[] = [
  { x: -2.05, z: 4.78, facing: 0 },
  { x: -0.15, z: 4.78, facing: 0 },
  { x: 1.95, z: 5.75, facing: -0.5 },
  { x: -3.35, z: 6.15, facing: 0.5 },
  { x: 0.95, z: 6.95, facing: -0.3 },
  { x: 2.95, z: 6.9, facing: -0.6 },
  { x: -3.6, z: 6.9, facing: 0.4 },
];
// 茶水角凳子（圆桌中心 7.7,6.1，凳子在半径 1.05 的三个角度上）；
// 坐位略靠凳子外沿（半径 1.12），膝盖/躯干不碰圆桌。轮换只去 1 人，
// 固定坐北侧凳子面朝圆桌与镜头，端杯动作看得清。
export const TEA_CENTER = { x: 7.7, z: 6.1 };
export const TEA_STOOL_ANGLES = [0.6, 2.7, 4.6];
export const TEA_SLOTS: Slot[] = TEA_STOOL_ANGLES.map((a) => ({
  x: TEA_CENTER.x + Math.cos(a) * 1.12,
  z: TEA_CENTER.z + Math.sin(a) * 1.12,
  facing: Math.atan2(-Math.cos(a), -Math.sin(a)),
}));

// ---------- 状态 → 位置/动作 ----------
export function zoneKey(status: string): string {
  switch (status) {
    case "parsing": return "archive";
    case "meeting": case "thinking": return "meeting";
    case "reviewing":
    case "waiting_approval": return "review";
    case "done": return "rest";
    default: return "desk";
  }
}

export function assignmentFor(
  role: Role, roles: Role[], teaRoleId: number | null,
): { slot: Slot; poseKind: string } {
  // 久待命轮换喝茶：只有被轮换选中的待命角色去茶水角，其余照常工位刷手机
  if (teaRoleId === role.id && role.presenceStatus === "idle") {
    return { slot: TEA_SLOTS[2]!, poseKind: "sitTea" };
  }
  const zone = zoneKey(role.presenceStatus);
  const members = roles
    .filter((r) => zoneKey(r.presenceStatus) === zone)
    .sort((a, b) => Number(b.isManager) - Number(a.isManager) || a.id - b.id);
  const idx = Math.max(0, members.findIndex((r) => r.id === role.id));
  // 溢出排队：槽位满了去相邻空位站着，间距同样 1.55，绝不共用座位
  const overflow = (base: Slot, dx: number, dz: number, n: number): Slot => ({
    x: base.x + dx * (Math.floor(n / 4) + 1),
    z: base.z + dz * (n % 4),
    facing: base.facing,
  });
  if (zone === "meeting") {
    if (idx < MEETING_SLOTS.length) return { slot: MEETING_SLOTS[idx]!, poseKind: "sitMeeting" };
    return { slot: overflow({ x: 5.6, z: -2.15, facing: Math.PI }, 1.55, 0, idx - MEETING_SLOTS.length), poseKind: "stand" };
  }
  if (zone === "archive") {
    if (idx < ARCHIVE_SLOTS.length) return { slot: ARCHIVE_SLOTS[idx]!, poseKind: "standParse" };
    return { slot: overflow({ x: 9.55, z: -1.1, facing: Math.PI / 2 }, -1.7, 1.55, idx - ARCHIVE_SLOTS.length), poseKind: "standParse" };
  }
  if (zone === "review") {
    if (idx < REVIEW_SLOTS.length) return { slot: REVIEW_SLOTS[idx]!, poseKind: "standReview" };
    return { slot: overflow({ x: -9.6, z: 2.6, facing: -Math.PI / 2 }, 1.7, 1.55, idx - REVIEW_SLOTS.length), poseKind: "standReview" };
  }
  if (zone === "rest") {
    if (idx < REST_SLOTS.length) {
      return { slot: REST_SLOTS[idx]!, poseKind: idx < 3 ? "sitRest" : "stand" };
    }
    return { slot: overflow({ x: -3.4, z: 6.85, facing: 0.3 }, 1.55, 0, idx - REST_SLOTS.length), poseKind: "stand" };
  }
  // 工位区
  if (role.isManager) {
    if (role.presenceStatus === "error") {
      return { slot: { x: -7.15, z: -6.1, facing: -0.7 }, poseKind: "standError" };
    }
    if (role.presenceStatus === "working") {
      return { slot: MANAGER_SEAT, poseKind: "sitWork" };
    }
    // 待命：坐在经理工位刷手机（微微侧身，手机不被显示器挡住）
    return { slot: { ...MANAGER_SEAT, facing: 0.42 }, poseKind: "sitPhone" };
  }
  const deskIndex = roles.filter((r) => !r.isManager).findIndex((r) => r.id === role.id);
  const d = deskPos(Math.max(0, deskIndex));
  if (role.presenceStatus === "error") {
    return { slot: { x: d.x + 1.35, z: d.z - 0.78, facing: -0.6 }, poseKind: "standError" };
  }
  if (role.presenceStatus === "working") {
    return { slot: { x: d.x, z: d.z - 0.78, facing: 0 }, poseKind: "sitWork" };
  }
  // 待命：坐在自己工位椅子上刷手机（与执行中同一座位，微微侧身不被显示器挡住）
  return { slot: { x: d.x, z: d.z - 0.78, facing: 0.42 }, poseKind: "sitPhone" };
}
