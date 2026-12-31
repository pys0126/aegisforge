import { useEffect, useRef, useState } from "react";
import {
  PRESENCE_LABEL, effectivePresence, presenceLabel, statusHex, type Role,
} from "./ui";
import { animalKindOf, drawAnimal } from "./character-draw";
import {
  FLOOR_D, FLOOR_W, TEA_CENTER, TEA_STOOL_ANGLES,
  assignmentFor, deskPos, effectiveIdleActivity, idleActivityLabel,
  meetingChairSlots, zoneKey,
  type IdleAssignment, type Slot,
} from "./hall-layout";
import {
  SCENE_SNAPSHOT_FRESH_MS, loadHallSnapshot, saveHallScene,
} from "./hall-state";

// CPU 2.5D 办公大厅（唯一大厅，已去掉 WebGL 3D）：Canvas 2D 等距投影
// 绘制，不依赖 WebGL，普通手机 CPU 可跑。经理玻璃办公室、工位、会议桌、
// 资料书架、评审白板、休息角、茶水角、服务器柜、绿植齐全；四种动物
// 形象程序化绘制；空闲随机活动（刷手机/喝茶/看书/休息）、执行干活、解析/开会/
// 评审/出错提示齐全。零穿模：槽位间距留足、溢出排队、移动中
// 角色间分离避让，家具与角色按深度遮挡排序，名牌碰撞避让。
// 性能：静态层（地板/地毯/墙/窗/白板）离屏缓存，动态层只画家具与角色；
// DPR 上限 1.75，非交互时约 30fps，页面不可见/滚出视口时暂停。
// 视角：固定等距角度，拖动平移、滚轮/双指缩放、全景/巡查预置，
// 点选角色聚焦跟随并展开详情大卡片，点空白或「全景」取消。

interface Pt { x: number; y: number }
interface Rect { minX: number; maxX: number; minZ: number; maxZ: number }
interface Sprite {
  id: number; x: number; z: number; tx: number; tz: number;
  path: { x: number; z: number }[]; facing: number; targetFacing: number;
  poseKind: string;
  phase: number; walkCycle: number; walking: boolean;
  sitBlend: number; speed: number;
  screen: Pt; headScreen: Pt; depth: number;
}
interface Cam {
  x: number; y: number; zoom: number;          // 当前（iso 坐标）
  dx: number; dy: number; dzoom: number;       // 目标
  mode: "overview" | "focus" | "patrol" | "free";
  followId: number | null; offX: number; offY: number;
  patrolT: number;
}

const KY = 0.5;
const iso = (x: number, z: number, y: number, kx: number): Pt => ({
  x: (x - z) * kx, y: (x + z) * KY - y,
});
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp(Math.round(((n >> 16) & 255) * (1 + f)), 0, 255);
  const g = clamp(Math.round(((n >> 8) & 255) * (1 + f)), 0, 255);
  const b = clamp(Math.round((n & 255) * (1 + f)), 0, 255);
  return `rgb(${r},${g},${b})`;
}

// ---------- 寻路（网格 A* + 视线平滑） ----------
function obstaclesFor(deskCount: number, chairSlots: Slot[]): Rect[] {
  const list: Rect[] = [];
  const add = (cx: number, cz: number, w: number, d: number) =>
    list.push({ minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2 });
  add(-8.8, -6.25, 2.4, 1.9); add(-10.95, -5.2, 0.5, 1.8); add(-10.85, -3.55, 0.55, 0.55);
  add(-9.45, -3.0, 4.1, 0.16); add(-6.0, -6.2, 0.16, 3.6);
  add(7.8, -5.3, 4.85, 2.35);
  // 会议椅（含开会人数多时外圈加座的椅子）都是障碍，行走绕开不穿椅
  for (const s of chairSlots) add(s.x, s.z, 0.62, 0.62);
  for (let i = 0; i < 3; i++) add(10.78, -0.7 + i * 2.1, 0.55, 1.95);
  add(10.7, 5.35, 0.55, 0.55);
  add(-7.3, 6.9, 1.8, 0.9);
  add(-0.65, 4.72, 4.6, 1.2); add(1.95, 5.7, 1.15, 0.95); add(-0.65, 6.25, 2.2, 1.05); add(-0.65, 7.55, 3.5, 0.6);
  add(2.75, 4.45, 0.45, 0.45); add(-3.85, 4.35, 0.6, 0.6); add(4.35, 7.35, 0.55, 0.55);
  add(3.2, -7.55, 0.95, 0.7); add(4.18, -7.55, 0.95, 0.7); add(-5.35, -7.35, 0.55, 0.55);
  add(TEA_CENTER.x, TEA_CENTER.z, 1.35, 1.35);
  for (const a of TEA_STOOL_ANGLES) {
    add(TEA_CENTER.x + Math.cos(a) * 1.05, TEA_CENTER.z + Math.sin(a) * 1.05, 0.58, 0.58);
  }
  add(10.65, 7.3, 0.6, 0.6);
  for (let i = 0; i < deskCount; i++) {
    const d = deskPos(i);
    add(d.x, d.z - 0.325, 2.0, 1.65);
  }
  return list;
}

function segHitsBox(ax: number, az: number, bx: number, bz: number, o: Rect, inflate: number): boolean {
  const minX = o.minX - inflate, maxX = o.maxX + inflate;
  const minZ = o.minZ - inflate, maxZ = o.maxZ + inflate;
  const dx = bx - ax, dz = bz - az;
  let t0 = 0, t1 = 1;
  if (Math.abs(dx) < 1e-9) { if (ax < minX || ax > maxX) return false; }
  else {
    let ta = (minX - ax) / dx, tb = (maxX - ax) / dx;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  if (Math.abs(dz) < 1e-9) { if (az < minZ || az > maxZ) return false; }
  else {
    let ta = (minZ - az) / dz, tb = (maxZ - az) / dz;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

const GRID = { minX: -11.1, maxX: 11.1, minZ: -7.6, maxZ: 7.6, cell: 0.4 };
function findPath(
  start: { x: number; z: number }, end: { x: number; z: number }, obstacles: Rect[],
): { x: number; z: number }[] {
  const contains = (o: Rect, p: { x: number; z: number }) =>
    p.x >= o.minX - 0.05 && p.x <= o.maxX + 0.05 && p.z >= o.minZ - 0.05 && p.z <= o.maxZ + 0.05;
  const active = obstacles.filter((o) => !contains(o, start) && !contains(o, end));
  const inflate = 0.24;
  const clear = (a: { x: number; z: number }, b: { x: number; z: number }) =>
    !active.some((o) => segHitsBox(a.x, a.z, b.x, b.z, o, inflate));
  if (clear(start, end)) return [end];
  const cols = Math.floor((GRID.maxX - GRID.minX) / GRID.cell) + 1;
  const rows = Math.floor((GRID.maxZ - GRID.minZ) / GRID.cell) + 1;
  const center = (cx: number, cz: number) => ({
    x: GRID.minX + cx * GRID.cell, z: GRID.minZ + cz * GRID.cell,
  });
  const toCell = (p: { x: number; z: number }) => ({
    cx: clamp(Math.round((p.x - GRID.minX) / GRID.cell), 0, cols - 1),
    cz: clamp(Math.round((p.z - GRID.minZ) / GRID.cell), 0, rows - 1),
  });
  const blocked = (cx: number, cz: number) => {
    const c = center(cx, cz);
    return active.some((o) =>
      c.x > o.minX - inflate && c.x < o.maxX + inflate &&
      c.z > o.minZ - inflate && c.z < o.maxZ + inflate);
  };
  const s = toCell(start), e = toCell(end);
  const key = (cx: number, cz: number) => cz * cols + cx;
  const gScore = new Float32Array(cols * rows).fill(Infinity);
  const came = new Int32Array(cols * rows).fill(-1);
  const open: number[] = [key(s.cx, s.cz)];
  gScore[key(s.cx, s.cz)] = 0;
  const heuristic = (cx: number, cz: number) => Math.hypot(cx - e.cx, cz - e.cz);
  let found = false;
  while (open.length) {
    let bestI = 0, bestF = Infinity;
    for (let i = 0; i < open.length; i++) {
      const k = open[i]!;
      const f = gScore[k]! + heuristic(k % cols, Math.floor(k / cols));
      if (f < bestF) { bestF = f; bestI = i; }
    }
    const cur = open.splice(bestI, 1)[0]!;
    const cx = cur % cols, cz = Math.floor(cur / cols);
    if (cx === e.cx && cz === e.cz) { found = true; break; }
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= cols || nz >= rows) continue;
        const isEnd = nx === e.cx && nz === e.cz;
        if (!isEnd && blocked(nx, nz)) continue;
        if (dx && dz && (blocked(cx + dx, cz) || blocked(cx, cz + dz))) continue;
        const nk = key(nx, nz);
        const ng = gScore[cur]! + Math.hypot(dx, dz);
        if (ng < gScore[nk]!) {
          gScore[nk] = ng;
          came[nk] = cur;
          if (!open.includes(nk)) open.push(nk);
        }
      }
    }
  }
  if (!found) return [end];
  const cells: { x: number; z: number }[] = [];
  let cur = key(e.cx, e.cz);
  while (cur !== -1) {
    cells.push(center(cur % cols, Math.floor(cur / cols)));
    cur = came[cur]!;
  }
  cells.reverse();
  cells.push(end);
  const smoothed: { x: number; z: number }[] = [];
  let anchor = start;
  let i = 0;
  while (i < cells.length) {
    let j = cells.length - 1;
    while (j > i && !clear(anchor, cells[j]!)) j--;
    smoothed.push(cells[j]!);
    anchor = cells[j]!;
    i = j + 1;
  }
  return smoothed;
}

// ---------- 绘制原语 ----------
type PFn = (x: number, z: number, y?: number) => Pt;

function poly(g: CanvasRenderingContext2D, pts: Pt[], fill: string, stroke?: string, lw = 1) {
  g.beginPath();
  pts.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
  g.closePath();
  g.fillStyle = fill;
  g.fill();
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); }
}

function box3(
  g: CanvasRenderingContext2D, P: PFn, cx: number, cz: number,
  w: number, d: number, y0: number, h: number,
  top: string, front: string, right: string,
) {
  const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2;
  // +z 前脸、+x 右脸、顶面（相机在东南上方）
  poly(g, [P(x0, z1, y0), P(x1, z1, y0), P(x1, z1, y0 + h), P(x0, z1, y0 + h)], front);
  poly(g, [P(x1, z1, y0), P(x1, z0, y0), P(x1, z0, y0 + h), P(x1, z1, y0 + h)], right);
  poly(g, [P(x0, z0, y0 + h), P(x1, z0, y0 + h), P(x1, z1, y0 + h), P(x0, z1, y0 + h)], top);
}

function floorEllipse(
  g: CanvasRenderingContext2D, P: PFn, cx: number, cz: number,
  rx: number, rz: number, y: number, fill: string,
) {
  const pts: Pt[] = [];
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    pts.push(P(cx + Math.cos(a) * rx, cz + Math.sin(a) * rz, y));
  }
  poly(g, pts, fill);
}

function cyl3(
  g: CanvasRenderingContext2D, P: PFn, s: number, cx: number, cz: number,
  r: number, y0: number, h: number, side: string, top: string,
) {
  const cTop = P(cx, cz, y0 + h);
  const cBot = P(cx, cz, y0);
  const rx = r * s * 0.98, ry = r * s * 0.5;
  g.fillStyle = side;
  g.beginPath();
  g.ellipse(cTop.x, cTop.y, rx, ry, 0, Math.PI, 0, true);
  g.lineTo(cBot.x + rx, cBot.y);
  g.ellipse(cBot.x, cBot.y, rx, ry, 0, 0, Math.PI, false);
  g.closePath();
  g.fill();
  g.fillStyle = top;
  g.beginPath();
  g.ellipse(cTop.x, cTop.y, rx, ry, 0, 0, Math.PI * 2);
  g.fill();
}

function ellipse(
  g: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number,
  fill: string, rot = 0,
) {
  g.fillStyle = fill;
  g.beginPath();
  g.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot, 0, Math.PI * 2);
  g.fill();
}

function thickLine(
  g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number,
  width: number, color: string,
) {
  g.strokeStyle = color;
  g.lineWidth = Math.max(1, width);
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}

function roundRectPath(
  g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number,
) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// ---------- 静态层（离屏缓存：地台/地板/地毯/墙/窗/白板/海报） ----------
const STATIC_MIN = { x: -20, y: -14.5 };
const STATIC_SS = 28; // 每 iso 单位像素，放大时平滑缩放

function drawStaticLayer(kx: number, siteName: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.round(40 * STATIC_SS);
  c.height = Math.round(26 * STATIC_SS);
  const g = c.getContext("2d")!;
  const P: PFn = (x, z, y = 0) => {
    const p = iso(x, z, y, kx);
    return { x: (p.x - STATIC_MIN.x) * STATIC_SS, y: (p.y - STATIC_MIN.y) * STATIC_SS };
  };
  const s = STATIC_SS;
  const W2 = FLOOR_W / 2, D2 = FLOOR_D / 2;

  // 地面光晕 + 地台
  floorEllipse(g, P, 0, 0, 17.5, 11.5, -0.46, "#101820");
  floorEllipse(g, P, 0, 0, 14.5, 9.5, -0.45, "#121d29");
  box3(g, P, 0, 0, FLOOR_W + 0.5, FLOOR_D + 0.5, -0.44, 0.42, "#1a2836", "#141f2b", "#101922");

  // 地板 + 木纹线
  poly(g, [P(-W2, -D2), P(W2, -D2), P(W2, D2), P(-W2, D2)], "#2a3644");
  g.strokeStyle = "rgba(10,16,22,0.35)";
  g.lineWidth = 1.4;
  for (let z = -D2 + 1.33; z < D2; z += 1.33) {
    const a = P(-W2, z), b = P(W2, z);
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
  }
  g.strokeStyle = "rgba(255,255,255,0.03)";
  for (let x = -W2 + 2.3; x < W2; x += 2.3) {
    const a = P(x, -D2), b = P(x, D2);
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
  }

  // 区域地毯 + 标签
  const rugs: [number, number, number, number, string, string, string][] = [
    [-1.0, -2.1, 8.6, 9.4, "#22344a", "rgba(108,182,232,0.4)", "工位区"],
    [7.85, -5.25, 6.9, 5.1, "#1f3838", "rgba(76,195,138,0.38)", "会议区"],
    [9.85, 1.45, 3.3, 6.9, "#26304a", "rgba(150,140,220,0.42)", "资料区"],
    [-8.35, 4.8, 5.9, 5.9, "#2e2f45", "rgba(227,179,78,0.38)", "评审区"],
    [-0.9, 5.65, 8.1, 4.3, "#21383a", "rgba(76,195,138,0.36)", "休息角"],
    [-8.75, -5.5, 5.3, 4.8, "#3a2f28", "rgba(232,150,90,0.45)", "经理办公室"],
    [TEA_CENTER.x, TEA_CENTER.z, 3.4, 3.2, "#26343e", "rgba(201,162,77,0.38)", "茶水角"],
  ];
  for (const [cx, cz, w, d, color, border, label] of rugs) {
    const pts = [
      P(cx - w / 2, cz - d / 2, 0.012), P(cx + w / 2, cz - d / 2, 0.012),
      P(cx + w / 2, cz + d / 2, 0.012), P(cx - w / 2, cz + d / 2, 0.012),
    ];
    poly(g, pts, color, border, 2);
    // 休息角标签放地毯前左角：后左角会被沙发、绿植和名牌压住
    const lp = label === "休息角"
      ? P(cx - w / 2 + 0.28, cz + d / 2 - 0.55, 0.02)
      : P(cx - w / 2 + 0.28, cz - d / 2 + 0.28, 0.02);
    g.fillStyle = "rgba(230,237,243,0.62)";
    g.font = `600 ${Math.round(s * 0.42)}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    g.textAlign = "left";
    g.fillText(label, lp.x, lp.y + s * 0.4);
  }

  // 后墙 + 左墙
  poly(g, [P(-W2, -D2, 0), P(W2, -D2, 0), P(W2, -D2, 3.5), P(-W2, -D2, 3.5)], "#22303f");
  poly(g, [P(-W2, -D2, 0), P(-W2, D2, 0), P(-W2, D2, 3.5), P(-W2, -D2, 3.5)], "#1d2a38");
  poly(g, [P(-W2, -D2, 0), P(W2, -D2, 0), P(W2, -D2, 0.5), P(-W2, -D2, 0.5)], "#1a2836");
  poly(g, [P(-W2, -D2, 0), P(-W2, D2, 0), P(-W2, D2, 0.5), P(-W2, -D2, 0.5)], "#16222f");
  thickLine(g, P(-W2, -D2, 3.5).x, P(-W2, -D2, 3.5).y, P(W2, -D2, 3.5).x, P(W2, -D2, 3.5).y, 3, "#2e4256");
  thickLine(g, P(-W2, -D2, 3.5).x, P(-W2, -D2, 3.5).y, P(-W2, D2, 3.5).x, P(-W2, D2, 3.5).y, 3, "#2a3b4d");

  // 后墙夜景窗（经理/工位/会议上方）
  for (const wx of [-8.75, -1.1, 7.85]) {
    const x0 = wx - 1.8, x1 = wx + 1.8, y0 = 1.1, y1 = 3.0, z = -D2 + 0.03;
    const quad = [P(x0, z, y0), P(x1, z, y0), P(x1, z, y1), P(x0, z, y1)];
    g.save();
    g.beginPath();
    quad.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
    g.closePath();
    g.clip();
    const tl = P(x0, z, y1), br = P(x1, z, y0);
    const grad = g.createLinearGradient(0, tl.y, 0, br.y);
    grad.addColorStop(0, "#16283e"); grad.addColorStop(0.65, "#1d3a55"); grad.addColorStop(1, "#2a4a66");
    g.fillStyle = grad;
    g.fillRect(Math.min(tl.x, br.x) - 4, tl.y - 4, Math.abs(br.x - tl.x) + 8, br.y - tl.y + 8);
    const moon = P(wx + 1.25, z, 2.72);
    ellipse(g, moon.x, moon.y, s * 0.2, s * 0.2, "rgba(244,227,184,0.25)");
    ellipse(g, moon.x, moon.y, s * 0.12, s * 0.12, "#f4e3b8");
    g.fillStyle = "rgba(255,255,255,0.8)";
    for (let i = 0; i < 22; i++) {
      const sp = P(x0 + ((i * 37) % 100) / 100 * 3.6, z, y0 + 1.05 + ((i * 53) % 80) / 100);
      g.fillRect(sp.x, sp.y, 2, 2);
    }
    // 楼宇剪影 + 灯火
    let bx = x0 - 0.1, seed = Math.round(wx * 10) + 40;
    while (bx < x1) {
      seed = (seed * 37 + 11) % 97;
      const bw = 0.34 + (seed % 36) / 100, bh = 0.5 + (seed % 80) / 100;
      poly(g, [P(bx, z, y0), P(bx + bw, z, y0), P(bx + bw, z, y0 + bh), P(bx, z, y0 + bh)], "#101c28");
      for (let wy = y0 + 0.12; wy < y0 + bh - 0.05; wy += 0.17) {
        for (let wxx = bx + 0.06; wxx < bx + bw - 0.05; wxx += 0.13) {
          if (((Math.round(wxx * 13) + Math.round(wy * 7)) % 5) < 2) {
            const wp = P(wxx, z, wy);
            g.fillStyle = "rgba(244,211,94,0.9)";
            g.fillRect(wp.x, wp.y, 3.4, 4.4);
          }
        }
      }
      bx += bw + 0.05;
    }
    g.restore();
    poly(g, quad, "rgba(0,0,0,0)", "#33465a", 3);
    const midV1 = P(wx, z, y0), midV2 = P(wx, z, y1);
    thickLine(g, midV1.x, midV1.y, midV2.x, midV2.y, 2.4, "#33465a");
    const midH1 = P(x0, z, 2.05), midH2 = P(x1, z, 2.05);
    thickLine(g, midH1.x, midH1.y, midH2.x, midH2.y, 2.4, "#33465a");
  }

  // 会议区大屏（后墙，窗下）
  {
    const z = -D2 + 0.08, x0 = 6.6, x1 = 9.1, y0 = 0.55, y1 = 1.0;
    poly(g, [P(x0, z, y0), P(x1, z, y0), P(x1, z, y1), P(x0, z, y1)], "#101c28", "#33465a", 2.5);
    g.strokeStyle = "#6cb6e8";
    g.lineWidth = 2.4;
    g.beginPath();
    [[6.8, 0.65], [7.4, 0.8], [8.0, 0.72], [8.9, 0.92]].forEach(([x, y], i) => {
      const p = P(x!, z, y!);
      if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y);
    });
    g.stroke();
  }

  // 左墙海报 + 时钟
  {
    const x = -W2 + 0.04;
    poly(g, [P(x, -1.78, 1.38), P(x, -0.62, 1.38), P(x, -0.62, 2.82), P(x, -1.78, 2.82)], "#1c2a38", "#33465a", 2.5);
    const c1 = P(x, -0.95, 2.35), c2 = P(x, -1.45, 2.0);
    ellipse(g, c1.x, c1.y, s * 0.3, s * 0.3, "#c96f4a");
    ellipse(g, c2.x, c2.y, s * 0.23, s * 0.23, "#4a90b8");
    const tp = P(x, -1.68, 1.62);
    g.fillStyle = "rgba(230,237,243,0.92)";
    // 海报站名跟随系统设置；名字长就缩小字号塞进海报，不溢出
    let posterPx = Math.round(s * 0.34);
    g.font = `700 ${posterPx}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    while (posterPx > 6 && g.measureText(siteName).width > s * 1.05) {
      posterPx -= 1;
      g.font = `700 ${posterPx}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    }
    g.fillText(siteName, tp.x, tp.y);
    const clock = P(x, 1.1, 2.75);
    ellipse(g, clock.x, clock.y, s * 0.3, s * 0.34, "#e6edf3");
    g.strokeStyle = "#33465a"; g.lineWidth = 3;
    g.beginPath(); g.ellipse(clock.x, clock.y, s * 0.3, s * 0.34, 0, 0, Math.PI * 2); g.stroke();
    thickLine(g, clock.x, clock.y, clock.x - s * 0.13, clock.y - s * 0.12, 3, "#22303f");
    thickLine(g, clock.x, clock.y, clock.x + s * 0.08, clock.y - s * 0.22, 2.4, "#c96f4a");
  }

  // 评审白板（左墙）
  {
    const x = -W2 + 0.14, z0 = 2.55, z1 = 7.05, y0 = 0.5, y1 = 2.62;
    poly(g, [P(x, z0, y0), P(x, z1, y0), P(x, z1, y1), P(x, z0, y1)], "#e8eef4", "#8fa5ba", 3);
    const tp = P(x, z0 + 0.25, y1 - 0.18);
    g.fillStyle = "#33465a";
    g.font = `700 ${Math.round(s * 0.44)}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    g.fillText("评审", tp.x, tp.y);
    g.strokeStyle = "rgba(51,70,90,0.25)";
    g.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const a = P(x, z0 + 0.3, 1.75 - i * 0.42), b = P(x, z0 + 2.6, 1.75 - i * 0.42);
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }
    g.strokeStyle = "#2f7fc4";
    g.lineWidth = 3.4;
    g.beginPath();
    [[z0 + 0.35, 0.85], [z0 + 1.0, 1.3], [z0 + 1.6, 1.12], [z0 + 2.25, 1.65], [z0 + 2.85, 1.88]]
      .forEach(([z, y], i) => {
        const p = P(x, z!, y!);
        if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y);
      });
    g.stroke();
    const notes = ["#f4d35e", "#8fd0b2", "#f2a49b", "#9fc7ec"];
    notes.forEach((color, i) => {
      const nz = z0 + 3.35 + (i % 2) * 0.62, ny = 2.32 - Math.floor(i / 2) * 0.72;
      poly(g, [
        P(x, nz, ny - 0.28), P(x, nz + 0.52, ny - 0.28),
        P(x, nz + 0.52, ny + 0.28), P(x, nz, ny + 0.28),
      ], color);
    });
    const bp = P(x, z0 + 0.3, 0.72);
    g.fillStyle = "rgba(51,70,90,0.75)";
    g.font = `${Math.round(s * 0.3)}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    g.fillText("方案 → 拆解 → 分派 → 验收", bp.x, bp.y);
  }
  return c;
}

// ---------- 家具（动态层，按深度与角色一起排序） ----------
function drawChair(g: CanvasRenderingContext2D, P: PFn, s: number, x: number, z: number, facing: number, color = "#2e4256") {
  const bx = x - Math.sin(facing) * 0.28, bz = z - Math.cos(facing) * 0.28;
  const alongX = Math.abs(Math.sin(facing)) > Math.abs(Math.cos(facing));
  cyl3(g, P, s, x, z, 0.2, 0.02, 0.04, "#46586a", "#46586a");
  cyl3(g, P, s, x, z, 0.045, 0.05, 0.3, "#5a6b7c", "#5a6b7c");
  box3(g, P, x, z, 0.56, 0.52, 0.34, 0.09, shade(color, 0.06), color, shade(color, -0.08));
  box3(g, P, bx, bz, alongX ? 0.09 : 0.54, alongX ? 0.54 : 0.09, 0.44, 0.58,
    shade(color, 0.1), shade(color, 0.03), shade(color, -0.05));
}

function drawMonitor(
  g: CanvasRenderingContext2D, P: PFn, s: number,
  cx: number, cz: number, baseY: number, on: boolean,
) {
  // 屏幕朝座位（-z），相机看到的是显示器背面；亮屏时边缘透光
  box3(g, P, cx, cz, 0.34, 0.2, baseY, 0.03, "#2a3b4d", "#223140", "#1c2836");
  box3(g, P, cx, cz + 0.02, 0.07, 0.05, baseY + 0.03, 0.2, "#2a3b4d", "#223140", "#1c2836");
  const y0 = baseY + 0.16, y1 = baseY + 0.68, x0 = cx - 0.41, x1 = cx + 0.41, z = cz + 0.03;
  poly(g, [P(x0, z, y0), P(x1, z, y0), P(x1, z, y1), P(x0, z, y1)], "#141e28",
    on ? "rgba(108,182,232,0.75)" : "#2a3b4d", Math.max(1.4, s * 0.035));
  const dot = P(cx, z, (y0 + y1) / 2);
  ellipse(g, dot.x, dot.y, s * 0.045, s * 0.045, on ? "#6cb6e8" : "#3b5069");
}

function drawDeskUnit(g: CanvasRenderingContext2D, P: PFn, s: number, index: number, occupied: boolean) {
  const { x, z } = deskPos(index);
  box3(g, P, x - 0.88, z, 0.06, 0.72, 0, 0.65, "#3b5069", "#33465a", "#2a3b4d");
  box3(g, P, x + 0.88, z, 0.06, 0.72, 0, 0.65, "#3b5069", "#33465a", "#2a3b4d");
  box3(g, P, x + 0.62, z, 0.5, 0.7, 0.13, 0.5, "#43576c", "#3b5069", "#31445a");
  box3(g, P, x, z, 1.95, 0.88, 0.645, 0.07, "#54687e", "#4a5d72", "#3d5066");
  drawMonitor(g, P, s, x - 0.12, z + 0.2, 0.715, occupied);
  box3(g, P, x - 0.12, z - 0.14, 0.62, 0.2, 0.715, 0.025, "#2a3b4d", "#223140", "#1c2836");
  cyl3(g, P, s, x + 0.52, z - 0.18, 0.045, 0.715, 0.1,
    ["#c96f4a", "#4a90b8", "#5aa87a"][index % 3]!, "#e6edf3");
  if (index % 2 === 0) {
    cyl3(g, P, s, x - 0.8, z + 0.24, 0.09, 0.715, 0.03, "#2a3b4d", "#33465a");
    const a = P(x - 0.8, z + 0.24, 0.74), b = P(x - 0.62, z + 0.16, 1.12);
    thickLine(g, a.x, a.y, b.x, b.y, Math.max(1.6, s * 0.04), "#5a6b7c");
    ellipse(g, b.x, b.y, s * 0.1, s * 0.07, occupied ? "#f4d35e" : "#8a7a4a");
  }
}

function drawPlant(g: CanvasRenderingContext2D, P: PFn, s: number, x: number, z: number, scale = 1, baseY = 0) {
  cyl3(g, P, s, x, z, 0.19 * scale, baseY, 0.34 * scale, "#7a4f3a", "#8a5a44");
  const c = P(x, z, baseY + 0.85 * scale);
  const greens = ["#35755a", "#2e6b50", "#3f8563"];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    ellipse(
      g, c.x + Math.cos(a) * s * 0.17 * scale, c.y + Math.sin(a) * s * 0.1 * scale - (i % 3) * s * 0.06 * scale,
      s * 0.13 * scale, s * 0.3 * scale, greens[i % 3]!, Math.cos(a) * 0.55,
    );
  }
}

function drawBookshelfEast(g: CanvasRenderingContext2D, P: PFn, cz: number) {
  // 东墙书架：正面朝西（-x），书脊排在 x=10.58 平面上
  box3(g, P, 10.78, cz, 0.36, 1.85, 0, 2.05, "#43576c", "#3a4d63", "#31445a");
  const palette = ["#b3564d", "#3d8a7a", "#c9a24d", "#5b84b8", "#8a6fa8", "#4a90b8", "#c96f4a"];
  const fx = 10.58;
  for (let r = 0; r < 3; r++) {
    const shelfY = 0.14 + r * 0.62;
    for (let i = 0; i < 16; i++) {
      const bz = cz - 0.82 + i * 0.105;
      const bh = 0.36 + ((i * 37 + r * 13) % 10) / 90;
      poly(g, [
        P(fx, bz, shelfY), P(fx, bz + 0.085, shelfY),
        P(fx, bz + 0.085, shelfY + bh), P(fx, bz, shelfY + bh),
      ], palette[(i + r * 3) % palette.length]!);
    }
    poly(g, [
      P(fx, cz - 0.9, shelfY - 0.04), P(fx, cz + 0.9, shelfY - 0.04),
      P(fx, cz + 0.9, shelfY), P(fx, cz - 0.9, shelfY),
    ], "#2a3b4d");
  }
}

function drawBookshelfWest(g: CanvasRenderingContext2D, P: PFn, cz: number) {
  // 经理办公室西墙书架：正面朝东（+x）
  box3(g, P, -10.95, cz, 0.36, 1.7, 0, 1.9, "#43576c", "#3a4d63", "#31445a");
  const palette = ["#c9a24d", "#5b84b8", "#b3564d", "#3d8a7a", "#8a6fa8"];
  const fx = -10.75;
  for (let r = 0; r < 3; r++) {
    const shelfY = 0.14 + r * 0.58;
    for (let i = 0; i < 14; i++) {
      const bz = cz - 0.74 + i * 0.105;
      const bh = 0.34 + ((i * 29 + r * 17) % 10) / 100;
      poly(g, [
        P(fx, bz, shelfY), P(fx, bz + 0.085, shelfY),
        P(fx, bz + 0.085, shelfY + bh), P(fx, bz, shelfY + bh),
      ], palette[(i + r * 2) % palette.length]!);
    }
  }
}

function drawGlassWall(g: CanvasRenderingContext2D, P: PFn, s: number, cx: number, cz: number, len: number, alongX: boolean) {
  const a = alongX ? P(cx - len / 2, cz, 0.1) : P(cx, cz - len / 2, 0.1);
  const b = alongX ? P(cx + len / 2, cz, 0.1) : P(cx, cz + len / 2, 0.1);
  const aT = alongX ? P(cx - len / 2, cz, 2.6) : P(cx, cz - len / 2, 2.6);
  const bT = alongX ? P(cx + len / 2, cz, 2.6) : P(cx, cz + len / 2, 2.6);
  poly(g, [a, b, bT, aT], "rgba(159,208,232,0.14)");
  // 玻璃反光斜纹
  g.strokeStyle = "rgba(200,230,248,0.18)";
  g.lineWidth = Math.max(2, s * 0.09);
  for (const f of [0.22, 0.55]) {
    const p1 = { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f) };
    const p2 = { x: lerp(aT.x, bT.x, f + 0.16), y: lerp(aT.y, bT.y, f + 0.16) };
    g.beginPath(); g.moveTo(p1.x, p1.y); g.lineTo(p2.x, p2.y); g.stroke();
  }
  const frame = "#2a3b4d";
  thickLine(g, aT.x, aT.y, bT.x, bT.y, Math.max(2, s * 0.07), frame);
  thickLine(g, a.x, a.y, b.x, b.y, Math.max(2, s * 0.07), frame);
  const posts = Math.max(2, Math.round(len / 1.4) + 1);
  for (let i = 0; i < posts; i++) {
    const f = i / (posts - 1);
    thickLine(g, lerp(a.x, b.x, f), lerp(a.y, b.y, f), lerp(aT.x, bT.x, f), lerp(aT.y, bT.y, f),
      Math.max(1.8, s * 0.055), frame);
  }
}

// ---------- 动物角色（精细绘制见 character-draw.ts，按参考图复刻） ----------
// 角色颜色做围巾区分同形象的人，经理另加领带；道具与状态点在此叠加。
function drawCharacter(
  g: CanvasRenderingContext2D, P: PFn, s: number,
  role: Role, sp: Sprite, t: number, reduced: boolean, selected: boolean,
) {
  const base = P(sp.x, sp.z, 0);
  sp.screen = base;
  sp.depth = sp.x + sp.z;
  const kind = animalKindOf(role.avatarKind);
  const paw = kind === "frog" ? "#7d7c5a" : kind === "cow" ? "#f6e7df" : "#f0a83e";
  // 坐下/起身过渡：sitBlend 0=站 1=坐；过渡中途先用站姿动作，坐稳才刷手机/喝茶/干活。
  const sitB = sp.walking ? 0 : clamp(sp.sitBlend, 0, 1);
  const pose = sp.walking ? "walk"
    : sp.poseKind.startsWith("sit") && sitB < 0.6 ? "stand" : sp.poseKind;
  const frontness = Math.sin(sp.facing) + Math.cos(sp.facing);
  const backView = !sp.walking && frontness < -0.25;
  const flip = (Math.sin(sp.facing) - Math.cos(sp.facing)) < 0 ? -1 : 1;

  let bob = 0;
  if (!reduced) {
    if (sp.walking) bob = Math.abs(Math.cos(sp.walkCycle)) * 0.045;
    else if (pose === "sitPhone") bob = Math.sin(t * 1.6 + sp.phase) * 0.008;
    else if (pose === "standError") bob = Math.abs(Math.sin(t * 9 + sp.phase)) * 0.02;
    else bob = Math.sin(t * 1.5 + sp.phase) * 0.01; // 呼吸起伏
  }
  const shakeX = pose === "standError" && !reduced ? Math.sin(t * 13 + sp.phase) * 0.018
    : sp.walking && !reduced ? Math.sin(sp.walkCycle) * 0.022 : 0;
  const X = (u: number) => base.x + (u * flip + shakeX) * s;
  const Y = (u: number) => base.y - (u + bob) * s;

  // 影子 + 选中/出错光圈
  const shadowScale = 1 - bob * 1.6;
  ellipse(g, base.x, base.y + s * 0.02, s * 0.46 * shadowScale, s * 0.135 * shadowScale,
    `rgba(0,0,0,${(0.35 * shadowScale).toFixed(3)})`);
  if (selected || pose === "standError") {
    const pulse = reduced ? 1 : 1 + Math.sin(t * 3.2 + sp.phase) * 0.07;
    g.strokeStyle = pose === "standError" ? "#f08a7a" : "#6cb6e8";
    g.lineWidth = Math.max(2, s * 0.045);
    g.beginPath();
    g.ellipse(base.x, base.y + s * 0.02, s * 0.56 * pulse, s * 0.165 * pulse, 0, 0, Math.PI * 2);
    g.stroke();
  }

  // 刷手机偶尔抬头；喝茶周期性抬杯
  let lookUp = 0;
  if (pose === "sitPhone" && !reduced) {
    const cycle = (t * 0.11 + sp.phase) % 1;
    if (cycle > 0.86) lookUp = Math.sin(((cycle - 0.86) / 0.14) * Math.PI);
  }
  let sip = 0;
  if (pose === "sitTea" && !reduced) {
    const cycle = (t * 0.14 + sp.phase) % 1;
    if (cycle > 0.78) sip = Math.sin(((cycle - 0.78) / 0.22) * Math.PI);
  }

  const drawn = drawAnimal(g, {
    kind, x: base.x, y: base.y, s, flip, backView, pose,
    sitBlend: sitB, walkCycle: sp.walkCycle, t, phase: sp.phase, reduced,
    bob, shakeX, scarfColor: role.color, isManager: role.isManager,
    enabled: role.enabled, sip, lookUp,
  });

  // 道具：手机 / 茶杯 / 书 / 剪贴板（位置与手部目标对齐）
  if (pose === "sitPhone" && !backView) {
    const px = X(0.01), py = Y(0.8);
    g.save();
    g.translate(px, py);
    g.rotate(-0.1 * flip);
    g.fillStyle = "#141e28";
    roundRectPath(g, -s * 0.13, -s * 0.22, s * 0.26, s * 0.44, s * 0.045);
    g.fill();
    const grad = g.createLinearGradient(0, -s * 0.19, 0, s * 0.19);
    grad.addColorStop(0, "#9fd0e8"); grad.addColorStop(1, "#4a90b8");
    g.fillStyle = grad;
    roundRectPath(g, -s * 0.105, -s * 0.19, s * 0.21, s * 0.38, s * 0.03);
    g.fill();
    g.fillStyle = "rgba(255,255,255,0.75)";
    for (let i = 0; i < 3; i++) {
      roundRectPath(g, -s * 0.08, -s * 0.13 + i * s * 0.11, s * (0.16 - i * 0.03), s * 0.045, s * 0.02);
      g.fill();
    }
    if (!reduced) {
      const burst = Math.pow(Math.max(0, Math.sin(t * 0.85 + sp.phase)), 6);
      const thumbY = s * 0.1 - Math.abs(Math.sin(t * 6.5 + sp.phase)) * s * 0.16 * burst;
      ellipse(g, s * 0.1, thumbY, s * 0.05, s * 0.065, paw);
    }
    g.restore();
  } else if (pose === "sitTea") {
    const cx = X(lerp(0.38, 0.17, sip)), cy = Y(lerp(0.88, 1.12, sip));
    g.fillStyle = "#c96f4a";
    g.beginPath();
    g.moveTo(cx - s * 0.09, cy - s * 0.06);
    g.lineTo(cx + s * 0.09, cy - s * 0.06);
    g.lineTo(cx + s * 0.065, cy + s * 0.09);
    g.lineTo(cx - s * 0.065, cy + s * 0.09);
    g.closePath();
    g.fill();
    ellipse(g, cx, cy - s * 0.06, s * 0.09, s * 0.032, "#7a4a2a");
    if (!reduced && sip < 0.4) {
      g.strokeStyle = "rgba(230,237,243,0.55)";
      g.lineWidth = Math.max(1.4, s * 0.03);
      for (const off of [-0.04, 0.04]) {
        const wob = Math.sin(t * 2.6 + sp.phase + off * 20) * s * 0.03;
        g.beginPath();
        g.moveTo(cx + off * s, cy - s * 0.12);
        g.quadraticCurveTo(cx + off * s + wob, cy - s * 0.24, cx + off * s - wob, cy - s * 0.36);
        g.stroke();
      }
    }
  } else if (pose === "standRead") {
    // 双手捧书：书脊在下、两页展开，周期性翻页（右页掀起）
    const bx = X(0), by = Y(0.92);
    g.save();
    g.translate(bx, by);
    g.rotate(-0.04 * flip);
    g.fillStyle = "#7a4a3a";
    roundRectPath(g, -s * 0.27, -s * 0.19, s * 0.54, s * 0.38, s * 0.035);
    g.fill();
    g.fillStyle = "#f4ecd8";
    roundRectPath(g, -s * 0.245, -s * 0.165, s * 0.235, s * 0.33, s * 0.025);
    g.fill();
    roundRectPath(g, s * 0.01, -s * 0.165, s * 0.235, s * 0.33, s * 0.025);
    g.fill();
    g.strokeStyle = "rgba(120,100,70,0.55)";
    g.lineWidth = Math.max(1.2, s * 0.022);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.moveTo(side * s * 0.045, -s * 0.09 + i * s * 0.09);
        g.lineTo(side * s * 0.2, -s * 0.09 + i * s * 0.09);
        g.stroke();
      }
    }
    if (!reduced) {
      const flipCycle = (t * 0.16 + sp.phase * 0.31) % 1;
      if (flipCycle > 0.86) {
        const k = (flipCycle - 0.86) / 0.14;
        const px = Math.cos(k * Math.PI) * s * 0.235;
        g.fillStyle = "rgba(244,236,216,0.92)";
        g.beginPath();
        g.moveTo(0, -s * 0.165);
        g.quadraticCurveTo(px * 0.6, -s * 0.24, px, -s * 0.15);
        g.lineTo(px, s * 0.16);
        g.quadraticCurveTo(px * 0.6, s * 0.1, 0, s * 0.165);
        g.closePath();
        g.fill();
      }
    }
    g.restore();
  } else if (pose === "standParse") {
    const bx = X(-0.54), by = Y(0.76);
    g.save();
    g.translate(bx, by);
    g.rotate(0.16 * flip);
    g.fillStyle = "#5b84b8";
    roundRectPath(g, -s * 0.16, -s * 0.2, s * 0.32, s * 0.4, s * 0.03);
    g.fill();
    g.fillStyle = "#e6edf3";
    g.fillRect(-s * 0.12, -s * 0.15, s * 0.24, s * 0.05);
    g.fillRect(-s * 0.12, -s * 0.05, s * 0.18, s * 0.05);
    g.restore();
  } else if (pose === "standReview") {
    const bx = X(-0.54), by = Y(0.74);
    g.save();
    g.translate(bx, by);
    g.rotate(-0.1 * flip);
    g.fillStyle = "#8a6a4a";
    roundRectPath(g, -s * 0.15, -s * 0.21, s * 0.3, s * 0.42, s * 0.03);
    g.fill();
    g.fillStyle = "#e8eef4";
    g.fillRect(-s * 0.12, -s * 0.16, s * 0.24, s * 0.34);
    g.strokeStyle = "#2f7fc4";
    g.lineWidth = Math.max(1.6, s * 0.035);
    g.beginPath();
    g.moveTo(-s * 0.09, s * 0.1);
    g.lineTo(-s * 0.02, -s * 0.02);
    g.lineTo(s * 0.04, s * 0.04);
    g.lineTo(s * 0.1, -s * 0.1);
    g.stroke();
    g.restore();
  }

  // 状态点 + 出错醒目提示（贴在头侧，不压脸）
  const dotR = s * (pose === "standError" && !reduced ? 0.085 + Math.sin(t * 6) * 0.02 : 0.07);
  const dotX = X(drawn.headRx + 0.05), dotY = Y(drawn.headCy + 0.3);
  ellipse(g, dotX, dotY, dotR, dotR, statusHex(effectivePresence(role)));
  g.strokeStyle = "#16202b";
  g.lineWidth = Math.max(1.6, s * 0.035);
  g.beginPath();
  g.arc(dotX, dotY, dotR, 0, Math.PI * 2);
  g.stroke();
  if (pose === "standError") {
    const ex = X(-drawn.headRx - 0.14), ey = Y(drawn.headTop + 0.05 + (reduced ? 0 : Math.abs(Math.sin(t * 4 + sp.phase)) * 0.06));
    ellipse(g, ex, ey, s * 0.14, s * 0.14, "#f08a7a");
    g.fillStyle = "#2a0f0c";
    g.font = `700 ${Math.round(s * 0.2)}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    g.textAlign = "center";
    g.fillText("!", ex, ey + s * 0.07);
  }

  sp.headScreen = { x: base.x, y: Y(drawn.headTop + 0.14) };
}

// ---------- 组件 ----------
interface Hall2DApi {
  overview: () => void;
  focus: (id: number, snap?: boolean) => void;
  togglePatrol: () => void;
}

export function HallCanvas({
  roles, selectedId, onSelect, idleAssignments, notice, siteName = "研发中心",
}: {
  roles: Role[]; selectedId: number | null;
  onSelect: (id: number | null) => void;
  idleAssignments: ReadonlyMap<number, IdleAssignment>;
  notice?: string; siteName?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bubbleRefs = useRef(new Map<number, HTMLButtonElement>());
  const spritesRef = useRef(new Map<number, Sprite>());
  const apiRef = useRef<Hall2DApi | null>(null);
  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const idleRef = useRef(idleAssignments);
  idleRef.current = idleAssignments;
  const siteNameRef = useRef(siteName);
  siteNameRef.current = siteName;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const suppressOverviewRef = useRef(false);
  // 相机从快照恢复为聚焦某人时，挂载的选中聚焦不要再 snap 一次
  // （会把用户平移出的偏移清掉）；主循环初始化时写入，聚焦 effect 消费。
  const restoredFocusRef = useRef<number | null>(null);
  const [patrol, setPatrolUi] = useState(
    () => loadHallSnapshot()?.camera?.mode === "patrol" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const busy = roles.filter((r) =>
    ["parsing", "thinking", "working", "meeting", "reviewing", "waiting_approval"].includes(r.presenceStatus)).length;
  const justDone = roles.some((r) => r.presenceStatus === "done" && !r.inMeeting);
  const idleWanderers = roles.filter((r) =>
    (effectiveIdleActivity(r, roles, idleAssignments) ?? "phone") !== "phone");
  const attendees = roles.filter((r) => r.inMeeting);
  const meetingGroupName = attendees.find((r) => r.meetingGroupName)?.meetingGroupName;

  // 主循环：相机、行走、绘制、名牌定位（只挂载一次，数据走 ref 差量同步）
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const size = { w: container.clientWidth || 960, h: container.clientHeight || 540, dpr: 1 };
    // 相机恢复：切页/刷新回来保持离开时的视角（全景/聚焦/巡查/自由
    // 平移缩放），不重置。聚焦的人已被删除则平滑回全景；减少动态时
    // 巡查降为静止的自由视角。
    const savedCam = loadHallSnapshot()?.camera ?? null;
    const cam: Cam = savedCam
      ? { ...savedCam }
      : {
          x: 0, y: -1.3, zoom: 1, dx: 0, dy: -1.3, dzoom: 1,
          mode: "overview", followId: null, offX: 0, offY: 0, patrolT: 0,
        };
    if (reduced && cam.mode === "patrol") cam.mode = "free";
    if (cam.mode === "focus" &&
        (cam.followId == null || !rolesRef.current.some((r) => r.id === cam.followId))) {
      cam.mode = "overview";
      cam.followId = null;
      cam.dx = 0; cam.dy = -1.3; cam.dzoom = 1;
      cam.offX = 0; cam.offY = 0;
    }
    restoredFocusRef.current = cam.mode === "focus" ? cam.followId : null;

    // 场景保存：角色位置/朝向/姿势/剩余路径 + 相机。切页卸载、
    // 页面隐藏、刷新（pagehide）时立即存；在大厅内每 2 秒存一次，
    // 保证刷新回来也是最新状态。
    const saveScene = () => {
      // 角色还没同步进来时不存，避免空场景覆盖掉好快照
      if (spritesRef.current.size === 0) return;
      saveHallScene(
        [...spritesRef.current.values()].map((sp) => ({
          id: sp.id, x: sp.x, z: sp.z, tx: sp.tx, tz: sp.tz,
          path: sp.path.map((p) => ({ x: p.x, z: p.z })),
          facing: sp.facing, targetFacing: sp.targetFacing,
          poseKind: sp.poseKind, sitBlend: sp.sitBlend,
          walkCycle: sp.walkCycle,
        })),
        { ...cam },
      );
    };
    const onPageHide = () => saveScene();
    const onVisibility = () => { if (document.hidden) saveScene(); };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    let staticLayer: { canvas: HTMLCanvasElement; kx: number; siteName: string } | null = null;
    let lastScale = 20;
    let dragging = false;

    const projParams = () => {
      const aspect = size.w / Math.max(1, size.h);
      const kx = aspect >= 1.55 ? 0.86 : aspect <= 0.95 ? 0.6
        : lerp(0.6, 0.86, (aspect - 0.95) / 0.6);
      const fit = Math.min(size.w / (39 * kx + 2), size.h / 25.2);
      return { kx, fit };
    };
    const focusZoom = () => clamp(115 / (1.95 * projParams().fit), 1.7, 3.1);

    const resize = () => {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      size.w = w; size.h = h;
      size.dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      canvas.width = Math.round(w * size.dpr);
      canvas.height = Math.round(h * size.dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    apiRef.current = {
      overview: () => {
        cam.mode = "overview";
        cam.followId = null;
        cam.dx = 0; cam.dy = -1.3; cam.dzoom = 1;
        setPatrolUi(false);
        if (reduced) { cam.x = cam.dx; cam.y = cam.dy; cam.zoom = 1; }
      },
      focus: (id, snap = false) => {
        cam.mode = "focus";
        cam.followId = id;
        cam.offX = 0; cam.offY = 0;
        cam.dzoom = focusZoom();
        setPatrolUi(false);
        const sp = spritesRef.current.get(id);
        if (sp && (snap || reduced)) {
          const { kx } = projParams();
          const p = iso(sp.x, sp.z, 0.85, kx);
          cam.x = p.x; cam.y = p.y; cam.zoom = cam.dzoom;
          cam.dx = p.x; cam.dy = p.y;
        }
      },
      togglePatrol: () => {
        if (cam.mode === "patrol") {
          apiRef.current?.overview();
          return;
        }
        if (reduced) {
          // 减少动态时巡查改为切到茶水角一侧的预置视角，不自动移动
          cam.mode = "free";
          cam.followId = null;
          const { kx } = projParams();
          const p = iso(4.5, 1.5, 0.4, kx);
          cam.x = cam.dx = p.x; cam.y = cam.dy = p.y;
          cam.zoom = cam.dzoom = 1.45;
          setPatrolUi(false);
          return;
        }
        cam.mode = "patrol";
        cam.followId = null;
        cam.patrolT = 0;
        setPatrolUi(true);
      },
    };

    // 指针：拖动平移、双指缩放、点选角色（与拖动区分）
    const pointers = new Map<number, Pt>();
    let downInfo: { x: number; y: number; t: number; moved: boolean; pinched: boolean } | null = null;
    let pinch: { dist: number; mid: Pt } | null = null;

    const screenPt = (e: PointerEvent): Pt => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const desiredCam = (): Pt => ({ x: cam.dx, y: cam.dy });
    const setDesiredCam = (p: Pt) => {
      const cx = clamp(p.x, -17, 17), cy = clamp(p.y, -13, 10);
      if (cam.mode === "focus" && cam.followId != null) {
        const sp = spritesRef.current.get(cam.followId);
        if (sp) {
          const { kx } = projParams();
          const c = iso(sp.x, sp.z, 0.85, kx);
          cam.offX = cx - c.x;
          cam.offY = cy - c.y;
        }
      } else {
        cam.dx = cx; cam.dy = cy;
      }
      cam.x = cx; cam.y = cy;
    };
    const zoomAround = (pt: Pt, factor: number) => {
      const { fit } = projParams();
      const sOld = fit * cam.zoom;
      const isoPt = {
        x: cam.x + (pt.x - size.w / 2) / sOld,
        y: cam.y + (pt.y - size.h / 2) / sOld,
      };
      cam.dzoom = clamp(cam.zoom * factor, 0.8, 3.2);
      cam.zoom = cam.dzoom;
      const sNew = fit * cam.zoom;
      setDesiredCam({
        x: isoPt.x - (pt.x - size.w / 2) / sNew,
        y: isoPt.y - (pt.y - size.h / 2) / sNew,
      });
    };
    const panBy = (dx: number, dy: number) => {
      if (cam.mode === "patrol" || cam.mode === "overview") {
        cam.mode = "free";
        cam.dx = cam.x; cam.dy = cam.y; cam.dzoom = cam.zoom;
        setPatrolUi(false);
      }
      const s = projParams().fit * cam.zoom;
      const cur = cam.mode === "focus" ? { x: cam.x, y: cam.y } : desiredCam();
      setDesiredCam({ x: cur.x - dx / s, y: cur.y - dy / s });
    };

    const onPointerDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, screenPt(e));
      dragging = true;
      if (pointers.size === 1) {
        downInfo = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, pinched: false };
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()] as [Pt, Pt];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
        if (downInfo) downInfo.pinched = true;
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const pt = screenPt(e);
      pointers.set(e.pointerId, pt);
      if (pointers.size === 2 && pinch) {
        const [a, b] = [...pointers.values()] as [Pt, Pt];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (pinch.dist > 0) zoomAround(mid, dist / pinch.dist);
        panBy(mid.x - pinch.mid.x, mid.y - pinch.mid.y);
        pinch = { dist, mid };
        if (downInfo) downInfo.moved = true;
      } else if (pointers.size === 1) {
        const dx = pt.x - prev.x, dy = pt.y - prev.y;
        if (downInfo && Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y) > 7) {
          downInfo.moved = true;
        }
        if (downInfo?.moved) panBy(dx, dy);
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      const wasClick = downInfo && !downInfo.moved && !downInfo.pinched &&
        performance.now() - downInfo.t < 500 && pointers.size === 1;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) {
        dragging = false;
        if (wasClick) {
          const pt = screenPt(e);
          let best: number | null = null;
          let bestDist = Math.max(30, lastScale * 0.66);
          for (const sp of spritesRef.current.values()) {
            const d = Math.hypot(sp.screen.x - pt.x, sp.screen.y - lastScale * 0.85 - pt.y);
            if (d < bestDist) { bestDist = d; best = sp.id; }
          }
          if (best != null) onSelectRef.current(best === selectedRef.current ? null : best);
          else if (selectedRef.current != null) onSelectRef.current(null);
        }
        downInfo = null;
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomAround(
        { x: e.clientX - rect.left, y: e.clientY - rect.top },
        Math.exp(-e.deltaY * 0.0016),
      );
    };
    const onDblClick = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      zoomAround({ x: e.clientX - rect.left, y: e.clientY - rect.top }, 1.45);
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDblClick);

    let intersecting = true;
    const io = new IntersectionObserver((entries) => {
      intersecting = entries[0]?.isIntersecting ?? true;
    });
    io.observe(container);

    const patrolWaypoints = [
      [-8.4, -5.2], [-1.2, -2.4], [7.6, -5.2], [8.6, 1.2],
      [7.2, 5.6], [-0.8, 5.2], [-8.2, 4.6], [-4.5, -0.5],
    ] as const;

    let raf = 0;
    let lastMs = performance.now();
    const startMs = lastMs;
    let lastRender = 0;
    let lastSaveMs = 0;

    const render = (t: number) => {
      const { kx, fit } = projParams();
      const s = fit * cam.zoom;
      lastScale = s;
      const P: PFn = (x, z, y = 0) => {
        const p = iso(x, z, y, kx);
        return {
          x: size.w / 2 + (p.x - cam.x) * s,
          y: size.h / 2 + (p.y - cam.y) * s,
        };
      };
      g.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      const bg = g.createLinearGradient(0, 0, 0, size.h);
      bg.addColorStop(0, "#16222f");
      bg.addColorStop(1, "#101922");
      g.fillStyle = bg;
      g.fillRect(0, 0, size.w, size.h);

      if (!staticLayer || Math.abs(staticLayer.kx - kx) > 0.01
        || staticLayer.siteName !== siteNameRef.current) {
        staticLayer = { canvas: drawStaticLayer(kx, siteNameRef.current), kx, siteName: siteNameRef.current };
      }
      g.imageSmoothingEnabled = true;
      g.drawImage(
        staticLayer.canvas,
        size.w / 2 + (STATIC_MIN.x - cam.x) * s,
        size.h / 2 + (STATIC_MIN.y - cam.y) * s,
        40 * s, 26 * s,
      );

      const list = rolesRef.current;
      const deskCount = Math.max(6, list.filter((r) => !r.isManager).length);
      const ents: { depth: number; draw: () => void }[] = [];
      const add = (depth: number, draw: () => void) => ents.push({ depth, draw });

      // 经理办公室
      add(-16.15, () => drawBookshelfWest(g, P, -5.2));
      add(-14.4, () => drawPlant(g, P, s, -10.85, -3.55, 1.1));
      add(-15.9, () => drawChair(g, P, s, -8.8, -6.95, 0, "#6b4a34"));
      add(-14.9, () => {
        box3(g, P, -9.82, -6.1, 0.08, 0.82, 0, 0.68, "#54422f", "#463829", "#3a2f22");
        box3(g, P, -7.78, -6.1, 0.08, 0.82, 0, 0.68, "#54422f", "#463829", "#3a2f22");
        box3(g, P, -8.8, -6.1, 2.3, 0.98, 0.66, 0.08, "#6e5844", "#5d4a38", "#4c3c2e");
        drawMonitor(g, P, s, -9.15, -5.88, 0.74, true);
        drawMonitor(g, P, s, -8.25, -5.84, 0.74, true);
        box3(g, P, -9.15, -6.26, 0.62, 0.2, 0.74, 0.025, "#2a3b4d", "#223140", "#1c2836");
        cyl3(g, P, s, -7.95, -6.3, 0.045, 0.74, 0.1, "#d9551e", "#e6edf3");
      });
      for (const cx of [-10.5, -9.1, -7.75]) {
        add(cx - 3.0, () => drawGlassWall(g, P, s, cx, -3.0, 1.45, true));
      }
      for (const cz of [-7.1, -5.6, -4.75]) {
        add(-6.0 + cz, () => drawGlassWall(g, P, s, -6.0, cz, 1.5, false));
      }

      // 工位区（工位数随角色增减，显示器亮度随占用）
      const nonManagers = list.filter((r) => !r.isManager);
      for (let i = 0; i < deskCount; i++) {
        const d = deskPos(i);
        const role = nonManagers[i];
        const occupied = !!role && !role.inMeeting &&
          zoneKey(role.presenceStatus) === "desk" && role.presenceStatus !== "error" &&
          !(role.presenceStatus === "idle" &&
            (effectiveIdleActivity(role, list, idleRef.current) ?? "phone") !== "phone");
        add(d.x + d.z - 1.13, () => drawChair(g, P, s, d.x, d.z - 0.78, 0));
        add(d.x + d.z, () => drawDeskUnit(g, P, s, i, occupied));
      }
      add(-12.7, () => drawPlant(g, P, s, -5.35, -7.35, 1.05));

      // 服务器柜（LED 闪烁）
      for (let r = 0; r < 2; r++) {
        const rx = 3.2 + r * 0.98;
        add(rx - 7.55, () => {
          box3(g, P, rx, -7.55, 0.88, 0.62, 0, 1.95, "#223140", "#1a2836", "#141f2b");
          for (let u = 0; u < 6; u++) {
            const uy = 0.28 + u * 0.29;
            poly(g, [
              P(rx - 0.37, -7.23, uy - 0.1), P(rx + 0.37, -7.23, uy - 0.1),
              P(rx + 0.37, -7.23, uy + 0.1), P(rx - 0.37, -7.23, uy + 0.1),
            ], "#223140");
            for (let led = 0; led < 3; led++) {
              const on = reduced || Math.sin(t * 2.4 + (r * 18 + u * 3 + led) * 1.37) > 0.25;
              const lp = P(rx - 0.28 + led * 0.13, -7.22, uy);
              ellipse(g, lp.x, lp.y, Math.max(1.4, s * 0.028), Math.max(1.4, s * 0.028),
                on ? (led === 2 ? "#e3b34e" : "#4cc38a") : "#1d3a2c");
            }
          }
        });
      }

      // 会议桌 + 椅子（内圈 8 座常驻，开会人数多时外圈加座）
      for (const slot of meetingChairSlots(list)) {
        add(slot.x + slot.z - 0.35, () => drawChair(g, P, s, slot.x, slot.z, slot.facing, "#2c4a4a"));
      }
      add(2.5, () => {
        box3(g, P, 6.3, -5.3, 0.14, 1.1, 0, 0.62, "#3d5066", "#33465a", "#2a3b4d");
        box3(g, P, 9.3, -5.3, 0.14, 1.1, 0, 0.62, "#3d5066", "#33465a", "#2a3b4d");
        floorEllipse(g, P, 7.8, -5.3, 2.42, 1.18, 0.62, "#33465a");
        floorEllipse(g, P, 7.8, -5.3, 2.35, 1.12, 0.7, "#54687e");
        floorEllipse(g, P, 7.8, -5.3, 2.1, 0.95, 0.705, "#4a5d72");
        box3(g, P, 7.1, -5.05, 0.42, 0.3, 0.71, 0.03, "#2a3b4d", "#223140", "#1c2836");
        box3(g, P, 7.1, -5.22, 0.42, 0.03, 0.71, 0.28, "#223140", "#141e28", "#101922");
        box3(g, P, 8.45, -5.5, 0.34, 0.46, 0.71, 0.03, "#e6edf3", "#c9d4df", "#a9bfd2");
        box3(g, P, 8.48, -5.48, 0.3, 0.42, 0.74, 0.04, "#6b96c4", "#5b84b8", "#4a6f9e");
        cyl3(g, P, s, 9.05, -4.95, 0.04, 0.71, 0.09, "#c96f4a", "#e6edf3");
        cyl3(g, P, s, 6.5, -5.6, 0.04, 0.71, 0.09, "#4a90b8", "#e6edf3");
      });

      // 资料书架 + 绿植
      for (let i = 0; i < 3; i++) {
        const cz = -0.7 + i * 2.1;
        add(10.78 + cz, () => drawBookshelfEast(g, P, cz));
      }
      add(16.05, () => drawPlant(g, P, s, 10.7, 5.35, 0.95));

      // 评审桌
      add(-0.4, () => {
        box3(g, P, -8.05, 6.9, 0.06, 0.64, 0, 0.65, "#3d5066", "#33465a", "#2a3b4d");
        box3(g, P, -6.55, 6.9, 0.06, 0.64, 0, 0.65, "#3d5066", "#33465a", "#2a3b4d");
        box3(g, P, -7.3, 6.9, 1.7, 0.8, 0.645, 0.07, "#54687e", "#4a5d72", "#3d5066");
        box3(g, P, -7.65, 6.9, 0.34, 0.46, 0.715, 0.04, "#d9b45e", "#c9a24d", "#a9873d");
        cyl3(g, P, s, -6.85, 7.02, 0.04, 0.715, 0.09, "#5aa87a", "#e6edf3");
      });

      // 休息角：沙发分段（靠背/坐垫分开排序，坐着的人不被整段沙发盖住）
      for (const cx of [-2.15, -0.65, 0.85]) {
        add(cx + 4.3, () => {
          box3(g, P, cx, 4.3, 1.5, 0.28, 0.3, 0.75, "#35707e", "#2e5a66", "#264c57");
          const pillowColor = cx < -1 ? "#c96f4a" : cx < 0.2 ? "#e3b34e" : "#5b84b8";
          box3(g, P, cx - 0.35, 4.42, 0.42, 0.14, 0.55, 0.42, pillowColor, shade(pillowColor, -0.1), shade(pillowColor, -0.2));
        });
        add(cx + 4.85, () => {
          box3(g, P, cx, 4.78, 1.5, 0.95, 0.05, 0.4, "#35707e", "#2a525e", "#22444e");
          box3(g, P, cx, 4.83, 1.38, 0.82, 0.45, 0.14, "#3d7d8c", "#32626e", "#2a525e");
        });
      }
      add(-2.77 + 4.72, () => box3(g, P, -2.77, 4.72, 0.34, 1.05, 0.3, 0.5, "#35707e", "#2e5a66", "#264c57"));
      add(1.47 + 4.72, () => box3(g, P, 1.47, 4.72, 0.34, 1.05, 0.3, 0.5, "#35707e", "#2e5a66", "#264c57"));
      add(5.6, () => {
        for (const [lx, lz] of [[-1.57, 5.89], [0.27, 5.89], [-1.57, 6.61], [0.27, 6.61]] as const) {
          box3(g, P, lx, lz, 0.06, 0.06, 0, 0.38, "#54422f", "#463829", "#3a2f22");
        }
        box3(g, P, -0.65, 6.25, 2.1, 0.95, 0.37, 0.06, "#6e5844", "#5d4a38", "#4c3c2e");
        box3(g, P, -1.15, 6.25, 0.36, 0.48, 0.43, 0.05, "#9a82b8", "#8a6fa8", "#755f92");
        cyl3(g, P, s, -0.1, 6.4, 0.04, 0.43, 0.09, "#e3b34e", "#e6edf3");
      });
      for (const cx of [-1.8, -0.65, 0.5]) {
        add(cx + 7.55, () => box3(g, P, cx, 7.55, 1.16, 0.5, 0, 0.55, "#43576c", "#3b5069", "#31445a"));
      }
      // 单人扶手椅（休息角第 3 人坐这里，不与沙发两人挤）
      add(1.95 + 5.45, () => {
        box3(g, P, 1.95, 5.45, 1.05, 0.26, 0.3, 0.72, "#35707e", "#2e5a66", "#264c57");
        box3(g, P, 1.95, 5.75, 1.05, 0.85, 0.05, 0.4, "#35707e", "#2a525e", "#22444e");
        box3(g, P, 1.95, 5.8, 0.92, 0.72, 0.45, 0.13, "#3d7d8c", "#32626e", "#2a525e");
        box3(g, P, 1.42, 5.72, 0.24, 0.85, 0.3, 0.42, "#35707e", "#2e5a66", "#264c57");
        box3(g, P, 2.48, 5.72, 0.24, 0.85, 0.3, 0.42, "#35707e", "#2e5a66", "#264c57");
      });
      add(5.55, () => drawPlant(g, P, s, -2.0, 7.55, 0.7, 0.55));
      add(7.2, () => {
        cyl3(g, P, s, 2.75, 4.45, 0.17, 0, 0.04, "#2a3b4d", "#33465a");
        const a = P(2.75, 4.45, 0.04), b = P(2.75, 4.45, 1.5);
        thickLine(g, a.x, a.y, b.x, b.y, Math.max(1.8, s * 0.04), "#5a6b7c");
        const shadeTop = P(2.75, 4.45, 1.79), shadeBot = P(2.75, 4.45, 1.45);
        ellipse(g, shadeBot.x, shadeBot.y, s * 0.3, s * 0.2, "rgba(255,207,138,0.28)");
        g.fillStyle = "#f4d9a8";
        g.beginPath();
        g.moveTo(shadeTop.x - s * 0.16, shadeTop.y);
        g.lineTo(shadeTop.x + s * 0.16, shadeTop.y);
        g.lineTo(shadeBot.x + s * 0.22, shadeBot.y);
        g.lineTo(shadeBot.x - s * 0.22, shadeBot.y);
        g.closePath();
        g.fill();
      });
      add(0.5, () => drawPlant(g, P, s, -3.85, 4.35, 1.15));
      add(11.7, () => drawPlant(g, P, s, 4.35, 7.35, 1.0));

      // 茶水角圆桌 + 凳子
      for (const a of TEA_STOOL_ANGLES) {
        const sx = TEA_CENTER.x + Math.cos(a) * 1.05;
        const sz = TEA_CENTER.z + Math.sin(a) * 1.05;
        add(sx + sz - 0.3, () => {
          cyl3(g, P, s, sx, sz, 0.21, 0.02, 0.035, "#33465a", "#3d5066");
          cyl3(g, P, s, sx, sz, 0.04, 0.05, 0.38, "#5a6b7c", "#5a6b7c");
          cyl3(g, P, s, sx, sz, 0.27, 0.42, 0.09, "#264c57", "#35707e");
        });
      }
      add(TEA_CENTER.x + TEA_CENTER.z, () => {
        cyl3(g, P, s, TEA_CENTER.x, TEA_CENTER.z, 0.32, 0.02, 0.04, "#33465a", "#3d5066");
        cyl3(g, P, s, TEA_CENTER.x, TEA_CENTER.z, 0.06, 0.05, 0.58, "#3d5066", "#46586a");
        cyl3(g, P, s, TEA_CENTER.x, TEA_CENTER.z, 0.62, 0.63, 0.06, "#4c3c2e", "#6e5844");
        cyl3(g, P, s, TEA_CENTER.x + 0.18, TEA_CENTER.z + 0.1, 0.1, 0.69, 0.15, "#7d94ab", "#a9bfd2");
        cyl3(g, P, s, TEA_CENTER.x - 0.25, TEA_CENTER.z - 0.12, 0.04, 0.69, 0.09, "#c96f4a", "#7a4a2a");
        cyl3(g, P, s, TEA_CENTER.x + 0.05, TEA_CENTER.z - 0.32, 0.04, 0.69, 0.09, "#5aa87a", "#2e5a3a");
      });
      add(17.95, () => drawPlant(g, P, s, 10.65, 7.3, 1.2));

      // 角色
      for (const role of list) {
        const sp = spritesRef.current.get(role.id);
        if (!sp) continue;
        add(sp.x + sp.z, () =>
          drawCharacter(g, P, s, role, sp, t, reduced, selectedRef.current === role.id));
      }

      ents.sort((a, b) => a.depth - b.depth);
      for (const e of ents) e.draw();

      // 吊灯（前景）
      for (const [lx, lz, color] of [
        [7.8, -5.3, "#2c4a4a"], [-1.1, -3.0, "#33465a"],
        [-0.65, 5.6, "#6b4a34"], [-8.8, -5.4, "#8a4a2c"],
      ] as const) {
        const top = P(lx, lz, 5.2), shadeP = P(lx, lz, 3.32);
        if (shadeP.x < -60 || shadeP.x > size.w + 60 || shadeP.y < -80 || shadeP.y > size.h + 40) continue;
        thickLine(g, top.x, top.y, shadeP.x, shadeP.y, Math.max(1.4, s * 0.025), "rgba(20,30,40,0.8)");
        ellipse(g, shadeP.x, shadeP.y + s * 0.16, s * 0.42, s * 0.2, "rgba(255,217,160,0.14)");
        g.fillStyle = color;
        g.beginPath();
        g.moveTo(shadeP.x - s * 0.1, shadeP.y - s * 0.16);
        g.lineTo(shadeP.x + s * 0.1, shadeP.y - s * 0.16);
        g.lineTo(shadeP.x + s * 0.34, shadeP.y + s * 0.16);
        g.lineTo(shadeP.x - s * 0.34, shadeP.y + s * 0.16);
        g.closePath();
        g.fill();
        ellipse(g, shadeP.x, shadeP.y + s * 0.16, s * 0.09, s * 0.09, "#ffe9c4");
      }

      // 名牌定位：选中者大卡片优先正对头顶，其余小名牌横向错开避让
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      const items = list
        .map((role) => ({ role, sp: spritesRef.current.get(role.id) }))
        .filter((i): i is { role: Role; sp: Sprite } => !!i.sp)
        .sort((a, b) => {
          const aSel = a.role.id === selectedRef.current ? 0 : 1;
          const bSel = b.role.id === selectedRef.current ? 0 : 1;
          return aSel - bSel || a.sp.headScreen.x - b.sp.headScreen.x;
        });
      for (const { role, sp } of items) {
        const el = bubbleRefs.current.get(role.id);
        if (!el) continue;
        const bw = el.offsetWidth, bh = el.offsetHeight;
        const sx = sp.headScreen.x, sy = sp.headScreen.y - 4;
        if (sx < -bw || sx > size.w + bw || sy < -bh || sy > size.h + 20) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
          continue;
        }
        const clampX = (v: number) => clamp(v, bw / 2 + 4, size.w - bw / 2 - 4);
        // 名牌不压他人的脸：把其他角色的头部区域也当作障碍
        const headObstacles = items
          .filter((i) => i.role.id !== role.id)
          .map((i) => ({ x: i.sp.headScreen.x, y: i.sp.headScreen.y + 30 }));
        const collides = (cx: number, cy: number) =>
          placed.some(
            (o) => Math.abs(o.x - cx) < (o.w + bw) / 2 + 4 &&
              cy - bh < o.y + 4 && cy > o.y - o.h - 4,
          ) || headObstacles.some(
            (h) => Math.abs(h.x - cx) < bw / 2 + 26 && cy - bh < h.y + 26 && cy > h.y - 30,
          );
        const isSelected = role.id === selectedRef.current;
        let x = clampX(sx), y = sy, placedOk = isSelected;
        if (!isSelected) {
          for (const [offX, offY] of [
            [0, 0], [-0.78, 0], [0.78, 0], [0, -32], [-0.78, -32], [0.78, -32],
            [-1.56, 0], [1.56, 0], [0, -64],
          ] as const) {
            const cx = clampX(sx + offX * bw);
            const cy = sy + offY;
            if (!collides(cx, cy)) { x = cx; y = cy; placedOk = true; break; }
          }
        }
        if (!placedOk) {
          const stackDown = sy < size.h * 0.45;
          for (let iter = 0; iter < 8; iter++) {
            const hit = placed.find(
              (o) => Math.abs(o.x - x) < (o.w + bw) / 2 + 4 &&
                y - bh < o.y + 4 && y > o.y - o.h - 4,
            );
            if (!hit) break;
            y = stackDown ? hit.y + bh + 6 : hit.y - hit.h - 6;
          }
        }
        y = clamp(y, bh + 58, size.h - 8);
        placed.push({ x, y, w: bw, h: bh });
        el.style.opacity = "1";
        el.style.pointerEvents = "auto";
        el.style.zIndex = isSelected ? "29" : String(clamp(28 - Math.round(sp.depth), 1, 28));
        el.style.transform = `translate(-50%,-100%) translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
      }
    };

    const animate = () => {
      raf = requestAnimationFrame(animate);
      const nowMs = performance.now();
      if (document.hidden || !intersecting) { lastMs = nowMs; return; }
      const dt = Math.min((nowMs - lastMs) / 1000, 0.05);
      lastMs = nowMs;
      // 只在页面可见且大厅在视口内时定期存（隐藏时位置冻结，
      // 不刷新快照时间，免得隔很久刷新还恢复到半路）
      if (nowMs - lastSaveMs > 2000) {
        lastSaveMs = nowMs;
        saveScene();
      }
      const t = (nowMs - startMs) / 1000;
      const { kx } = projParams();

      // 相机目标
      if (cam.mode === "patrol" && !reduced) {
        cam.patrolT += dt;
        const segDur = 4.5;
        const total = patrolWaypoints.length;
        const idx = Math.floor(cam.patrolT / segDur) % total;
        const f = (cam.patrolT % segDur) / segDur;
        const smooth = f * f * (3 - 2 * f);
        const a = patrolWaypoints[idx]!;
        const b = patrolWaypoints[(idx + 1) % total]!;
        const p = iso(lerp(a[0], b[0], smooth), lerp(a[1], b[1], smooth), 0.4, kx);
        cam.dx = p.x; cam.dy = p.y; cam.dzoom = 1.45;
      } else if (cam.mode === "focus" && cam.followId != null) {
        const sp = spritesRef.current.get(cam.followId);
        if (sp) {
          const p = iso(sp.x, sp.z, 0.85, kx);
          cam.dx = clamp(p.x + cam.offX, -17, 17);
          cam.dy = clamp(p.y + cam.offY, -13, 10);
        }
      }
      if (!dragging) {
        const k = reduced ? 1 : 1 - Math.exp(-dt * 4.5);
        cam.x = lerp(cam.x, cam.dx, k);
        cam.y = lerp(cam.y, cam.dy, k);
        cam.zoom = lerp(cam.zoom, cam.dzoom, k);
      }

      // 角色行走：坐着要先起身过渡才迈步；转弯平滑；起步加速、
      // 接近终点减速；步频随实际速度走，不滑步。到达后转身面向
      // 槽位朝向再坐下过渡（sitBlend 驱动身体/腿部混合）。
      const turnToward = (sp: Sprite, target: number, rate: number) => {
        let diff = target - sp.facing;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        const maxTurn = rate * dt;
        sp.facing += clamp(diff, -maxTurn, maxTurn);
      };
      for (const sp of spritesRef.current.values()) {
        sp.walking = false;
        const wantSit = !sp.path.length && sp.poseKind.startsWith("sit");
        const sitTarget = wantSit ? 1 : 0;
        if (sp.sitBlend !== sitTarget) {
          const dir = Math.sign(sitTarget - sp.sitBlend);
          sp.sitBlend = clamp(sp.sitBlend + dir * dt * 3.4, 0, 1);
        }
        if (!sp.path.length) {
          sp.speed = 0;
          turnToward(sp, sp.targetFacing, 5.5);
          continue;
        }
        if (sp.sitBlend > 0.12) continue; // 还没起身站稳，先不走
        const next = sp.path[0]!;
        const dx = next.x - sp.x, dz = next.z - sp.z;
        const dist = Math.hypot(dx, dz);
        const isFinal = sp.path.length === 1;
        const targetSpeed = isFinal && dist < 0.7
          ? Math.max(0.75, 2.35 * (dist / 0.7)) : 2.35;
        sp.speed += clamp(targetSpeed - sp.speed, -dt * 7, dt * 5);
        const step = sp.speed * dt;
        if (dist <= Math.max(step, 0.02)) {
          sp.x = next.x; sp.z = next.z;
          sp.path.shift();
          if (!sp.path.length) sp.speed = 0;
        } else {
          sp.x += (dx / dist) * step;
          sp.z += (dz / dist) * step;
          turnToward(sp, Math.atan2(dx, dz), 9);
          sp.walking = true;
          sp.walkCycle += step * 4.05; // 步频与位移绑定，不滑步
        }
      }
      // 角色间分离：移动者与任何人保持 >=0.95 间距，路径交叉错开，
      // 不穿身；已就座/站定的人不被推走，只推移动者。
      {
        const sprites = [...spritesRef.current.values()];
        for (let iter = 0; iter < 2; iter++) {
          for (let i = 0; i < sprites.length; i++) {
            for (let j = i + 1; j < sprites.length; j++) {
              const a = sprites[i]!, b = sprites[j]!;
              if (!a.walking && !b.walking) continue;
              const dx = b.x - a.x, dz = b.z - a.z;
              const dist = Math.hypot(dx, dz);
              const minDist = 0.95;
              if (dist >= minDist || dist < 1e-4) continue;
              const push = (minDist - dist) / dist;
              if (a.walking && b.walking) {
                a.x -= dx * push * 0.5; a.z -= dz * push * 0.5;
                b.x += dx * push * 0.5; b.z += dz * push * 0.5;
              } else if (a.walking) {
                a.x -= dx * push; a.z -= dz * push;
              } else {
                b.x += dx * push; b.z += dz * push;
              }
            }
          }
        }
      }

      // 非交互时约 30fps，拖动/缩放时每帧渲染
      if (!dragging && nowMs - lastRender < 30) return;
      lastRender = nowMs;
      render(t);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      saveScene(); // 切页卸载前保存，切回来原位恢复
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDblClick);
      apiRef.current = null;
    };
  }, []);

  // 角色同步：新角色在目标位出现，目标变化沿 A* 路径走过去，不瞬移。
  // 首次出现时先试着恢复保存的位置/朝向/姿势（切页/刷新回来原位
  // 不动）：保存的目标槽位与姿势和当前分配一致才恢复（含走一半的
  // 剩余路径，接着走完）；状态已变、槽位已变、角色新增或快照太旧
  // 时直接出现在当前槽位姿势，不补演行走过场。之后在大厅内状态
  // 变化仍走原有行走/坐下过渡。
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const deskCount = Math.max(6, roles.filter((r) => !r.isManager).length);
    const obstacles = obstaclesFor(deskCount, meetingChairSlots(roles));
    const snapshot = loadHallSnapshot();
    const sceneFresh = snapshot != null &&
      Date.now() - snapshot.sceneSavedAt <= SCENE_SNAPSHOT_FRESH_MS;
    const savedById = new Map((snapshot?.sprites ?? []).map((s) => [s.id, s]));
    const seen = new Set<number>();
    for (const role of roles) {
      seen.add(role.id);
      const { slot, poseKind } = assignmentFor(role, roles, idleAssignments);
      let sp = spritesRef.current.get(role.id);
      if (!sp) {
        const saved = savedById.get(role.id);
        const restorable = saved != null && sceneFresh &&
          Math.hypot(saved.tx - slot.x, saved.tz - slot.z) <= 0.05 &&
          saved.poseKind === poseKind;
        if (saved && restorable) {
          // 路径终点对不上槽位说明快照已失效，丢弃路径直接落位；
          // 无剩余路径时位置就该在槽位上（坐姿/站姿原样恢复）
          const last = saved.path[saved.path.length - 1];
          const pathOk = last != null &&
            Math.hypot(last.x - slot.x, last.z - slot.z) <= 0.05;
          sp = {
            id: role.id,
            x: pathOk ? saved.x : slot.x, z: pathOk ? saved.z : slot.z,
            tx: slot.x, tz: slot.z,
            path: pathOk ? saved.path.map((p) => ({ x: p.x, z: p.z })) : [],
            facing: saved.facing, targetFacing: slot.facing, poseKind,
            phase: role.id * 1.7, walkCycle: saved.walkCycle, walking: false,
            sitBlend: clamp(saved.sitBlend, 0, 1), speed: 0,
            screen: { x: 0, y: 0 }, headScreen: { x: 0, y: 0 },
            depth: saved.x + saved.z,
          };
        } else {
          sp = {
            id: role.id, x: slot.x, z: slot.z, tx: slot.x, tz: slot.z,
            path: [], facing: slot.facing, targetFacing: slot.facing, poseKind,
            phase: role.id * 1.7, walkCycle: 0, walking: false,
            sitBlend: poseKind.startsWith("sit") ? 1 : 0, speed: 0,
            screen: { x: 0, y: 0 }, headScreen: { x: 0, y: 0 }, depth: slot.x + slot.z,
          };
        }
        spritesRef.current.set(role.id, sp);
      }
      sp.poseKind = poseKind;
      sp.targetFacing = slot.facing;
      if (Math.hypot(sp.tx - slot.x, sp.tz - slot.z) > 0.05) {
        sp.tx = slot.x; sp.tz = slot.z;
        if (reduced) {
          sp.x = slot.x; sp.z = slot.z; sp.path = []; sp.facing = slot.facing;
          sp.sitBlend = poseKind.startsWith("sit") ? 1 : 0;
        } else {
          sp.path = findPath({ x: sp.x, z: sp.z }, { x: slot.x, z: slot.z }, obstacles);
        }
      }
    }
    for (const id of [...spritesRef.current.keys()]) {
      if (!seen.has(id)) spritesRef.current.delete(id);
    }
  }, [roles, idleAssignments]);

  // 选中驱动视角：选中聚焦跟随，取消回全景（巡查取消选中时跳过回全景）
  const prevSelectedRef = useRef<number | null>(null);
  const firstFocusRef = useRef(true);
  useEffect(() => {
    const prev = prevSelectedRef.current;
    prevSelectedRef.current = selectedId;
    if (selectedId != null) {
      if (selectedId !== prev) {
        if (restoredFocusRef.current === selectedId) {
          // 相机已从快照恢复到聚焦此人的视角（含平移偏移），不重定位
          restoredFocusRef.current = null;
        } else {
          // 挂载时已选中直接定位，不从全景慢慢推过去
          apiRef.current?.focus(selectedId, firstFocusRef.current);
        }
        firstFocusRef.current = false;
      }
    } else if (prev != null) {
      firstFocusRef.current = false;
      if (suppressOverviewRef.current) suppressOverviewRef.current = false;
      else apiRef.current?.overview();
    }
  }, [selectedId]);

  const handleSelect = (id: number | null) => onSelect(id);

  return (
    <div
      ref={containerRef}
      className="relative h-[425px] w-full touch-none overflow-hidden select-none sm:h-[570px]"
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`CPU 2.5D 办公大厅办公室：${roles.map((r) => `${r.name} ${presenceLabel(r)}`).join("，")}`}
        className="absolute inset-0 block h-full w-full cursor-grab active:cursor-grabbing"
      />
      {/* 头顶名牌：默认状态点+岗位小药丸，点选后展开详情大卡片 */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {roles.map((role) => {
          const isSelected = selectedId === role.id;
          return (
            <button
              key={role.id}
              type="button"
              ref={(el) => {
                if (el) bubbleRefs.current.set(role.id, el);
                else bubbleRefs.current.delete(role.id);
              }}
              onClick={() => handleSelect(isSelected ? null : role.id)}
              aria-pressed={isSelected}
              aria-label={isSelected ? `${role.name}详情，点击收起并回全景` : `查看${role.name}详情`}
              className={isSelected
                ? "absolute top-0 left-0 min-h-0 w-[132px] rounded-xl border border-[var(--accent)] bg-[#22384a]/95 px-2.5 py-1.5 text-left opacity-0 shadow-lg backdrop-blur-sm will-change-transform sm:w-[172px]"
                : "absolute top-0 left-0 flex min-h-0 max-w-[152px] items-center gap-1 rounded-full border border-white/10 bg-[#16202b]/80 px-2 py-[3px] opacity-0 shadow backdrop-blur-sm will-change-transform after:absolute after:-inset-x-1 after:-inset-y-2 after:content-[''] sm:max-w-[176px]"}
            >
              {isSelected ? (
                <>
                  <span className="flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ background: statusHex(effectivePresence(role)) }}
                    />
                    <span className="min-w-0 truncate text-[12px] leading-tight font-semibold whitespace-nowrap text-white sm:text-[13px]">{role.name}</span>
                    {role.title && (
                      <span className="hidden min-w-0 truncate text-[11px] leading-tight text-[var(--sidebar-dim)] min-[520px]:inline">{role.title}</span>
                    )}
                    <span aria-hidden className="ml-auto shrink-0 text-[13px] leading-none text-[var(--sidebar-dim)]">×</span>
                  </span>
                  <span className="mt-0.5 line-clamp-2 h-[30px] text-[11px] leading-snug text-[#c9d4df]">
                    {role.inMeeting && !role.isManager
                      ? `在会议区开会${role.meetingGroupName ? `（${role.meetingGroupName}）` : ""}`
                      : idleActivityLabel(role, roles, idleAssignments)
                        ?? (role.presenceNote || PRESENCE_LABEL[role.presenceStatus] || role.presenceStatus)}
                  </span>
                </>
              ) : (
                <>
                  <span
                    aria-hidden
                    className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: statusHex(effectivePresence(role)) }}
                  />
                  <span className="truncate text-[11px] leading-tight font-medium whitespace-nowrap text-[#e6edf3]">{role.title || role.name}</span>
                </>
              )}
            </button>
          );
        })}
      </div>
      {/* 状态小字与视角按钮（标题文案已按用户要求去掉，只留状态行） */}
      <div className="absolute top-3 left-3 z-30 max-w-[52%] rounded-lg bg-[#16202b]/85 px-3 py-1.5 backdrop-blur-sm sm:max-w-none">
        <p className="text-[11px] leading-snug text-[#c9d4df] sm:text-xs">
          {attendees.length > 1
            ? `${meetingGroupName ? `「${meetingGroupName}」` : ""}开会中 · ${attendees.length} 位角色在会议区`
            : busy ? `${busy} 位角色正在忙碌` : justDone ? "本轮已完成，角色在休息角" : idleWanderers.length ? `空闲中：${idleWanderers.slice(0, 3).map((r) => `${r.name}${idleActivityLabel(r, roles, idleAssignments) ?? ""}`).join("、")}${idleWanderers.length > 3 ? ` 等 ${idleWanderers.length} 人` : ""}` : "全员待命"}<span className="hidden sm:inline">{attendees.length > 1 || busy || justDone || idleWanderers.length ? "" : "，发一条需求就能开工"}</span>
        </p>
        {notice && (
          <p className="mt-0.5 text-[11px] leading-snug text-[var(--accent)]">{notice}</p>
        )}
      </div>
      <div className="absolute top-3 right-3 z-30 flex gap-1.5" role="group" aria-label="视角切换">
        <button
          type="button"
          onClick={() => {
            if (selectedId != null) handleSelect(null);
            else apiRef.current?.overview();
          }}
          className="rounded-lg bg-[#16202b]/85 px-3 py-1.5 text-xs font-medium text-[#c9d4df] backdrop-blur-sm hover:bg-[#22384a] hover:text-white"
        >
          全景
        </button>
        <button
          type="button"
          aria-pressed={patrol}
          onClick={() => {
            if (selectedId != null) {
              suppressOverviewRef.current = true;
              onSelect(null);
            }
            apiRef.current?.togglePatrol();
          }}
          className={`rounded-lg px-3 py-1.5 text-xs font-medium backdrop-blur-sm ${
            patrol
              ? "bg-[var(--accent)] text-[var(--on-accent)]"
              : "bg-[#16202b]/85 text-[#c9d4df] hover:bg-[#22384a] hover:text-white"
          }`}
        >
          巡查
        </button>
      </div>
      <p className="absolute bottom-3 left-3 z-30 max-w-[50%] truncate rounded-lg bg-[#16202b]/75 px-2.5 py-1 text-[11px] text-[var(--sidebar-dim)] backdrop-blur-sm sm:max-w-none">
        {selectedId != null
          ? `已聚焦 ${roles.find((r) => r.id === selectedId)?.name ?? "角色"} · 点空白处或「全景」返回`
          : "拖动平移 · 滚轮/双指缩放 · 点角色看详情"}
      </p>
    </div>
  );
}
