// 大厅场景状态保存：切到群聊/看板等页面再切回、或刷新页面后，
// 角色直接出现在离开时的位置与姿势，不重新行走、不重新坐下；
// 相机视角、选中角色、空闲活动（去哪活动/到何时）一并保存。
//
// 两层存储：模块级缓存（同一次打开内切页，精确恢复）+
// localStorage 快照（刷新后恢复）。快照带版本号与场景保存时间，
// 读取时逐字段校验（数值有限、位置在地板范围内、路径长度封顶），
// 版本不符/数据损坏直接丢弃，角色按当前状态直接落位，绝不恢复到
// 错误位置。角色增删/状态变化/槽位变化的校验在 hall2d 的角色同步
// 里做：保存的目标槽位与姿势和当前分配不一致时不恢复旧位置，
// 直接出现在新状态位置，不补演行走过场。

export interface SpriteSnapshot {
  id: number;
  x: number; z: number;          // 当前位置
  tx: number; tz: number;        // 目标槽位
  path: { x: number; z: number }[]; // 剩余行走路径（空=已到达）
  facing: number;
  targetFacing: number;
  poseKind: string;              // sitPhone/sitTea/sitWork/standParse 等
  sitBlend: number;              // 0=站 1=坐（坐下/起身过渡进度）
  walkCycle: number;
}

export interface CameraSnapshot {
  x: number; y: number; zoom: number;
  dx: number; dy: number; dzoom: number;
  mode: "overview" | "focus" | "patrol" | "free";
  followId: number | null;
  offX: number; offY: number;
  patrolT: number;
}

// 旧版茶水角轮换快照：只读兼容，迁移为空闲活动（喝茶的人续上）
export interface TeaSnapshot {
  teaRoleId: number | null;
  teaUntil: number;
  lastTeaEndAt: [number, number][];
  lastAnyTeaEndAt: number;
  firstSeenIdleAt: [number, number][];
}

// 空闲活动快照：每位空闲角色当前活动/槽位/结束时刻/连续次数。
// 切页/刷新回来按真实时刻推进：没到期的原地续上，已到期的直接
// 换新活动落位，不重演走路。
export interface IdleSnapshotEntry {
  roleId: number;
  activity: string; // phone/tea/read/rest
  slot: number;
  until: number;
  repeat: number;
}

export interface HallSnapshot {
  version: 1;
  savedAt: number;
  sceneSavedAt: number; // 角色位置/相机那部分的保存时间（判断快照新旧）
  sprites: SpriteSnapshot[];
  camera: CameraSnapshot | null;
  selectedId: number | null;
  tea: TeaSnapshot | null;
  idle: IdleSnapshotEntry[] | null;
}

const STORAGE_KEY = "aegisforge:hall-state:v1";
// 快照超过这个时长，行走中的角色视为早已到达，直接落位到槽位；
// 已就座/站定的角色位置不受影响，相机/选中/空闲活动照常恢复
// （活动到期由 idle-activity 按真实时间推进）。
export const SCENE_SNAPSHOT_FRESH_MS = 10 * 60 * 1000;

let cache: HallSnapshot | null = null;
let loaded = false;

const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
// 地板范围（FLOOR_W 23 × FLOOR_D 16）外加一点余量
const inFloor = (x: number, z: number) =>
  Math.abs(x) <= 12.5 && Math.abs(z) <= 9.5;

function sanitizeSprite(raw: unknown): SpriteSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (!isNum(s.id) || !isNum(s.x) || !isNum(s.z) || !isNum(s.tx) || !isNum(s.tz)) return null;
  if (!inFloor(s.x, s.z) || !inFloor(s.tx, s.tz)) return null;
  if (typeof s.poseKind !== "string" || !s.poseKind) return null;
  const path: { x: number; z: number }[] = [];
  if (Array.isArray(s.path)) {
    for (const p of s.path.slice(0, 64)) {
      if (!p || typeof p !== "object") return null;
      const pt = p as Record<string, unknown>;
      if (!isNum(pt.x) || !isNum(pt.z) || !inFloor(pt.x, pt.z)) return null;
      path.push({ x: pt.x, z: pt.z });
    }
  }
  return {
    id: s.id, x: s.x, z: s.z, tx: s.tx, tz: s.tz, path,
    facing: isNum(s.facing) ? s.facing : 0,
    targetFacing: isNum(s.targetFacing) ? s.targetFacing : 0,
    poseKind: s.poseKind,
    sitBlend: isNum(s.sitBlend) ? clamp(s.sitBlend, 0, 1) : 0,
    walkCycle: isNum(s.walkCycle) ? s.walkCycle : 0,
  };
}

function sanitizeCamera(raw: unknown): CameraSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  const modes = ["overview", "focus", "patrol", "free"];
  if (typeof c.mode !== "string" || !modes.includes(c.mode)) return null;
  if (!isNum(c.x) || !isNum(c.y) || !isNum(c.zoom)) return null;
  return {
    x: clamp(c.x, -17, 17), y: clamp(c.y, -13, 10),
    zoom: clamp(c.zoom, 0.8, 3.2),
    dx: isNum(c.dx) ? clamp(c.dx, -17, 17) : clamp(c.x, -17, 17),
    dy: isNum(c.dy) ? clamp(c.dy, -13, 10) : clamp(c.y, -13, 10),
    dzoom: isNum(c.dzoom) ? clamp(c.dzoom, 0.8, 3.2) : clamp(c.zoom, 0.8, 3.2),
    mode: c.mode as CameraSnapshot["mode"],
    followId: isNum(c.followId) ? c.followId : null,
    offX: isNum(c.offX) ? clamp(c.offX, -17, 17) : 0,
    offY: isNum(c.offY) ? clamp(c.offY, -13, 13) : 0,
    patrolT: isNum(c.patrolT) ? Math.max(0, c.patrolT) : 0,
  };
}

function sanitizePairs(raw: unknown): [number, number][] {
  if (!Array.isArray(raw)) return [];
  const out: [number, number][] = [];
  for (const pair of raw.slice(0, 128)) {
    if (Array.isArray(pair) && isNum(pair[0]) && isNum(pair[1])) {
      out.push([pair[0], pair[1]]);
    }
  }
  return out;
}

function sanitizeTea(raw: unknown): TeaSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  return {
    teaRoleId: isNum(t.teaRoleId) ? t.teaRoleId : null,
    teaUntil: isNum(t.teaUntil) ? t.teaUntil : 0,
    lastTeaEndAt: sanitizePairs(t.lastTeaEndAt),
    lastAnyTeaEndAt: isNum(t.lastAnyTeaEndAt) ? t.lastAnyTeaEndAt : 0,
    firstSeenIdleAt: sanitizePairs(t.firstSeenIdleAt),
  };
}

function sanitizeIdle(raw: unknown): IdleSnapshotEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: IdleSnapshotEntry[] = [];
  for (const item of raw.slice(0, 128)) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    if (!isNum(e.roleId) || typeof e.activity !== "string") continue;
    if (!["phone", "tea", "read", "rest"].includes(e.activity)) continue;
    out.push({
      roleId: e.roleId, activity: e.activity,
      slot: isNum(e.slot) ? clamp(Math.floor(e.slot), 0, 7) : 0,
      until: isNum(e.until) ? e.until : 0,
      repeat: isNum(e.repeat) ? clamp(Math.floor(e.repeat), 0, 9) : 1,
    });
  }
  return out;
}

function sanitize(raw: unknown): HallSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (s.version !== 1) return null;
  const sprites: SpriteSnapshot[] = [];
  if (Array.isArray(s.sprites)) {
    for (const item of s.sprites.slice(0, 128)) {
      const sprite = sanitizeSprite(item);
      if (sprite) sprites.push(sprite);
    }
  }
  return {
    version: 1,
    savedAt: isNum(s.savedAt) ? s.savedAt : 0,
    sceneSavedAt: isNum(s.sceneSavedAt) ? s.sceneSavedAt : 0,
    sprites,
    camera: sanitizeCamera(s.camera),
    selectedId: isNum(s.selectedId) ? s.selectedId : null,
    tea: sanitizeTea(s.tea),
    idle: sanitizeIdle(s.idle),
  };
}

export function loadHallSnapshot(): HallSnapshot | null {
  if (loaded) return cache;
  loaded = true;
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (text) cache = sanitize(JSON.parse(text) as unknown);
  } catch {
    cache = null; // 存储不可用/数据损坏：按无快照处理，直接落位
  }
  return cache;
}

function persist() {
  if (!cache) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // 存储不可用时只靠模块缓存，切页仍可恢复，刷新则直接落位
  }
}

function ensureCache(): HallSnapshot {
  if (!cache) {
    cache = loadHallSnapshot() ?? {
      version: 1, savedAt: 0, sceneSavedAt: 0,
      sprites: [], camera: null, selectedId: null, tea: null, idle: null,
    };
  }
  return cache;
}

export function saveHallScene(sprites: SpriteSnapshot[], camera: CameraSnapshot) {
  const snap = ensureCache();
  snap.sprites = sprites;
  snap.camera = camera;
  snap.sceneSavedAt = Date.now();
  snap.savedAt = snap.sceneSavedAt;
  persist();
}

export function saveHallSelected(selectedId: number | null) {
  const snap = ensureCache();
  if (snap.selectedId === selectedId) return;
  snap.selectedId = selectedId;
  snap.savedAt = Date.now();
  persist();
}

export function saveHallIdle(idle: IdleSnapshotEntry[]) {
  const snap = ensureCache();
  snap.idle = idle;
  snap.tea = null; // 已迁移到空闲活动，旧轮换快照不再保留
  snap.savedAt = Date.now();
  persist();
}
