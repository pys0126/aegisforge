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
export const MEETING_CENTER = { x: 7.8, z: -5.3 };
// 座位序 → 实际座位：0 号经理西端主位，其余先南北两侧中段交错
// 围桌均匀分布（人少也围成一圈，不挤同一侧），内圈 8 座坐满后
// 外圈加座（南侧一排、东西两端外侧、西侧外排、南侧再外一排），
// 全部面朝会议桌、间距 >=1.3，零穿模。座位序由服务端按群成员
// 固定分配（meetingSeatIndex），有人离席干活其余人不换座。
const MEETING_SEAT_ORDER = [0, 2, 5, 1, 4, 3, 6, 7];
const MEETING_EXTRA_SEATS: { x: number; z: number }[] = [
  { x: 6.85, z: -2.0 }, { x: 5.35, z: -2.0 }, { x: 8.35, z: -2.0 }, { x: 9.85, z: -2.0 },
  { x: 10.7, z: -3.9 }, { x: 10.7, z: -6.7 },
  { x: 3.85, z: -4.15 }, { x: 3.85, z: -6.45 },
  { x: 6.85, z: -0.55 }, { x: 5.35, z: -0.55 }, { x: 8.35, z: -0.55 },
  { x: 2.45, z: -4.15 }, { x: 2.45, z: -6.45 },
  { x: 6.85, z: 0.95 }, { x: 5.35, z: 0.95 }, { x: 8.35, z: 0.95 },
];
export function meetingSeatSlot(seatIndex: number): Slot {
  const i = Math.max(0, seatIndex);
  if (i < MEETING_SEAT_ORDER.length) return MEETING_SLOTS[MEETING_SEAT_ORDER[i]!]!;
  const extra = MEETING_EXTRA_SEATS[i - MEETING_SEAT_ORDER.length] ??
    // 极端人数兜底：南侧继续成排加座，间距不变、绝不共用座位
    { x: 5.35 + ((i - 24) % 3) * 1.5, z: 2.45 + Math.floor((i - 24) / 3) * 1.5 };
  return {
    ...extra,
    facing: Math.atan2(MEETING_CENTER.x - extra.x, MEETING_CENTER.z - extra.z),
  };
}
// 需要画椅子/设障碍的会议座位：内圈 8 座常驻，参会座位序超出时
// 外圈加座的椅子才出现（加座），没人坐的外圈不占地、不挡路。
export function meetingChairSlots(roles: Role[]): Slot[] {
  const maxSeat = roles.reduce(
    (m, r) => (r.inMeeting ? Math.max(m, r.meetingSeatIndex) : m), -1);
  const count = Math.max(MEETING_SLOTS.length, maxSeat + 1);
  return Array.from({ length: count }, (_, i) => meetingSeatSlot(i));
}
// 资料区：单列面朝书架，间距 1.55（旧双列同 z 两人屏幕上必然重叠，已改）。
// 站位在资料区地毯西缘（x=8.65）：贴书架站（旧 x=9.55）时等距投影下
// 书架正好挡住下半身与手里的书，退到过道里看书/解析才完整可见。
export const ARCHIVE_SLOTS: Slot[] = [0, 1, 2, 3].map((i) => ({
  x: 8.65, z: -1.1 + i * 1.55, facing: Math.PI / 2,
}));
// 评审区：单列站在白板东侧，间距 1.55。朝向取 3/4 正面（略朝白板
// 侧身讲解）：旧朝向正对白板（-x）时等距镜头只能看到背面，青蛙的
// 肚皮/黑瞳/嘴线全被背视图藏掉、围巾还像红嘴唇；现在评审者像站在
// 白板旁向大家讲解，一手指向白板、一手拿剪贴板，正面特征完整可见。
export const REVIEW_FACING = -0.35;
export const REVIEW_SLOTS: Slot[] = [0, 1, 2, 3].map((i) => ({
  x: -9.6, z: 2.6 + i * 1.55, facing: REVIEW_FACING,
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

// ---------- 空闲活动 ----------
// 空闲角色随机去某个区域活动（纯大厅表现层，决策在 idle-activity.ts）：
// phone=工位/经理办公室刷手机，tea=茶水角端杯，read=资料书架前看书，
// rest=休息角沙发放松。slot 是该活动内的座位序号（分配时占位、结束
// 释放，不共用）；资料/休息区还有解析中/刚完成的角色占位，实际槽位
// 在 assignmentFor 里按占位人数顺延，满了回工位，零穿模。
export type IdleActivity = "phone" | "tea" | "read" | "rest";
export interface IdleAssignment { activity: IdleActivity; slot: number }
export const IDLE_ACTIVITY_LABEL: Record<IdleActivity, string> = {
  phone: "在工位刷手机",
  tea: "在茶水角喝茶",
  read: "在资料区看书",
  rest: "在休息角放松",
};
// 茶水角凳子优先序：先坐面朝镜头的北侧凳（2 号），再东侧（1 号），
// 最后南侧（0 号，背对镜头，属自然围坐）。
export const TEA_SLOT_ORDER = [2, 1, 0];
export const IDLE_CAPACITY: Record<Exclude<IdleActivity, "phone">, number> = {
  tea: TEA_SLOTS.length,
  read: ARCHIVE_SLOTS.length,
  rest: 3, // 沙发 2 人 + 单人扶手椅，站立位留给刚完成排队
};
// 实际生效的空闲活动：槽位被解析中/刚完成角色占满回退工位时，
// 文案按回退后的刷手机显示，不报「在资料区看书」却坐在工位。
export function effectiveIdleActivity(
  role: Role, roles: Role[], idle: ReadonlyMap<number, IdleAssignment>,
): IdleActivity | null {
  if (role.presenceStatus !== "idle" || !role.enabled || role.inMeeting) return null;
  const act = idle.get(role.id);
  if (!act || act.activity === "phone") return "phone";
  if (act.activity === "tea") {
    return TEA_SLOTS[TEA_SLOT_ORDER[act.slot] ?? 2] ? "tea" : "phone";
  }
  if (act.activity === "read") {
    const parsing = roles.filter((r) =>
      r.enabled && !r.inMeeting && r.presenceStatus === "parsing").length;
    return ARCHIVE_SLOTS[parsing + act.slot] ? "read" : "phone";
  }
  const doneCount = roles.filter((r) =>
    r.enabled && !r.inMeeting && !r.isManager && r.presenceStatus === "done").length;
  return doneCount + act.slot < IDLE_CAPACITY.rest ? "rest" : "phone";
}
export function idleActivityLabel(
  role: Role, roles: Role[], idle: ReadonlyMap<number, IdleAssignment>,
): string | null {
  const activity = effectiveIdleActivity(role, roles, idle);
  if (!activity) return null;
  if (activity === "phone" && role.isManager) return "在经理办公室刷手机";
  return IDLE_ACTIVITY_LABEL[activity];
}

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

// 工位/经理办公室落点：经理待命与评审收尾（done/waiting_approval）
// 都回经理办公室坐下刷手机，不去休息角/评审区久留；普通角色回自己
// 工位。空闲活动槽位被占满时的兜底也回这里。
function deskAssignment(role: Role, roles: Role[]): { slot: Slot; poseKind: string } {
  if (role.isManager) {
    if (role.presenceStatus === "error") {
      return { slot: { x: -7.15, z: -6.1, facing: -0.7 }, poseKind: "standError" };
    }
    if (role.presenceStatus === "working") {
      return { slot: MANAGER_SEAT, poseKind: "sitWork" };
    }
    // 待命/评审收尾：坐在经理办公室工位刷手机（微微侧身，手机不被显示器挡住）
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

export function assignmentFor(
  role: Role, roles: Role[], idle: ReadonlyMap<number, IdleAssignment>,
): { slot: Slot; poseKind: string } {
  // 开会全员到场：经理思考/开会分派时，服务端把该群待命成员标为
  // inMeeting（正在执行的成员不标、留在工位），参会者按固定座位序
  // 围会议桌就座，优先于空闲活动与各自待命/休息位置。经理主位
  // 讲解手势，成员听会坐姿（双手放桌上、偶尔点头）。
  if (role.inMeeting) {
    return {
      slot: meetingSeatSlot(role.meetingSeatIndex),
      poseKind: role.isManager ? "sitMeeting" : "sitListen",
    };
  }
  // 评审收尾回经理办公室：经理刚完成汇总（done）或等用户批准
  // （waiting_approval）时回办公室待命，不停留在休息角/评审区；
  // 普通角色刚完成去休息角、等审批去评审区的规则不变。
  if (role.isManager &&
      (role.presenceStatus === "done" || role.presenceStatus === "waiting_approval")) {
    return deskAssignment(role, roles);
  }
  // 空闲活动：随机去茶水角喝茶 / 资料区看书 / 休息角放松 / 工位刷
  // 手机（决策与槽位占位在 idle-activity.ts）。资料区先让解析中的
  // 角色、休息角先让刚完成的角色，空闲者按占位人数顺延槽位；
  // 顺延后没位了回工位刷手机，绝不共用座位。
  if (role.presenceStatus === "idle" && role.enabled) {
    const act = idle.get(role.id);
    if (act && act.activity !== "phone") {
      if (act.activity === "tea") {
        const slot = TEA_SLOTS[TEA_SLOT_ORDER[act.slot] ?? 2];
        if (slot) return { slot, poseKind: "sitTea" };
      } else if (act.activity === "read") {
        const parsing = roles.filter((r) =>
          r.enabled && !r.inMeeting && r.presenceStatus === "parsing").length;
        const slot = ARCHIVE_SLOTS[parsing + act.slot];
        if (slot) return { slot, poseKind: "standRead" };
      } else if (act.activity === "rest") {
        const doneCount = roles.filter((r) =>
          r.enabled && !r.inMeeting && !r.isManager &&
          r.presenceStatus === "done").length;
        const idx = doneCount + act.slot;
        if (idx < IDLE_CAPACITY.rest) {
          return { slot: REST_SLOTS[idx]!, poseKind: "sitRest" };
        }
      }
      return deskAssignment(role, roles);
    }
    return deskAssignment(role, roles);
  }
  const zone = zoneKey(role.presenceStatus);
  const members = roles
    .filter((r) => zoneKey(r.presenceStatus) === zone)
    // 经理 done/waiting_approval 已回办公室，不占休息角/评审区槽位
    .filter((r) => !(r.isManager &&
      (r.presenceStatus === "done" || r.presenceStatus === "waiting_approval")))
    .sort((a, b) => Number(b.isManager) - Number(a.isManager) || a.id - b.id);
  const idx = Math.max(0, members.findIndex((r) => r.id === role.id));
  // 溢出排队：槽位满了去相邻空位站着，间距同样 1.55，绝不共用座位
  const overflow = (base: Slot, dx: number, dz: number, n: number): Slot => ({
    x: base.x + dx * (Math.floor(n / 4) + 1),
    z: base.z + dz * (n % 4),
    facing: base.facing,
  });
  if (zone === "meeting") {
    // 自身处于思考/开会状态但不在参会名单里（防抖等待期经理先到、
    // 或经理没开会时个别角色开会）：同样围桌就座，不站着排队
    return {
      slot: meetingSeatSlot(idx),
      poseKind: role.isManager ? "sitMeeting" : "sitListen",
    };
  }
  if (zone === "archive") {
    if (idx < ARCHIVE_SLOTS.length) return { slot: ARCHIVE_SLOTS[idx]!, poseKind: "standParse" };
    return { slot: overflow({ x: 8.65, z: -1.1, facing: Math.PI / 2 }, -1.7, 1.55, idx - ARCHIVE_SLOTS.length), poseKind: "standParse" };
  }
  if (zone === "review") {
    if (idx < REVIEW_SLOTS.length) return { slot: REVIEW_SLOTS[idx]!, poseKind: "standReview" };
    return { slot: overflow({ x: -9.6, z: 2.6, facing: REVIEW_FACING }, 1.7, 1.55, idx - REVIEW_SLOTS.length), poseKind: "standReview" };
  }
  if (zone === "rest") {
    // 刚完成的角色先占休息角；空闲来放松的人顺延到他们之后，
    // 座位不够时刚完成者站立排队（空闲者已在上面回工位兜底）
    const idleResters = roles.filter((r) =>
      r.enabled && !r.inMeeting && r.presenceStatus === "idle" &&
      idle.get(r.id)?.activity === "rest").length;
    const restIdx = idx + (idx < IDLE_CAPACITY.rest ? 0 : idleResters);
    if (restIdx < REST_SLOTS.length) {
      return { slot: REST_SLOTS[restIdx]!, poseKind: restIdx < 3 ? "sitRest" : "stand" };
    }
    return { slot: overflow({ x: -3.4, z: 6.85, facing: 0.3 }, 1.55, 0, restIdx - REST_SLOTS.length), poseKind: "stand" };
  }
  return deskAssignment(role, roles);
}
