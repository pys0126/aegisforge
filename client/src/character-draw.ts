// 四种动物形象的精细绘制（按用户参考图 1:1 复刻造型/比例/配色）：
// 小牛=黄圆胖身+灰褐弯角+侧耳+眉毛半睁眼+粉白大口鼻+粉白分趾手脚；
// 青蛙=梨形一体黄身+奶白大肚皮+头顶绿环大眼+橄榄灰长指手脚，休息/预览盘腿；
// 袋鼠=黄身奶黄肚皮+一竖一弯长耳+棕大椭圆鼻+小短手+大脚+粗长尾；
// 小河马=大圆头+橙大口鼻+张嘴露一颗牙+黑亮大眼+头顶小橙子+橙短裤。
// 本地坐标：原点在脚下地面中心，y 向上，单位与大厅世界单位一致（站高约 1.9）。
// 渐变与静态轮廓 Path2D 按 kind 缓存（本地坐标，变换后复用），避免每帧重算。
export type AnimalKind = "cow" | "frog" | "kangaroo" | "hippo";
export const ANIMAL_KINDS: AnimalKind[] = ["cow", "frog", "kangaroo", "hippo"];
export function animalKindOf(v: string): AnimalKind {
  return (ANIMAL_KINDS as string[]).includes(v) ? (v as AnimalKind) : "cow";
}

export interface AnimalDrawOpts {
  kind: AnimalKind;
  x: number; y: number; // 脚下地面中心（像素）
  s: number; // 每单位像素
  flip?: number; // 1 / -1
  backView?: boolean;
  pose?: string; // walk/sitPhone/sitWork/sitMeeting/sitListen/sitTea/sitRest/standParse/standReview/standRead/standError/stand/preview
  sitBlend?: number; // 0 站 1 坐
  walkCycle?: number;
  t?: number;
  phase?: number;
  reduced?: boolean;
  bob?: number;
  shakeX?: number;
  scarfColor?: string;
  isManager?: boolean;
  enabled?: boolean;
  sip?: number; // 喝茶抬杯 0..1
  lookUp?: number; // 刷手机抬头 0..1
}
export interface AnimalDrawResult { headTop: number; headRx: number; headCy: number }

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

interface Palette {
  light: string; base: string; dark: string; deep: string;
  belly: string; paw: string; pawDark: string;
}
const PALETTES: Record<AnimalKind, Palette> = {
  cow: { light: "#ffec9e", base: "#fad24a", dark: "#f2b92e", deep: "#dd941e", belly: "#fde08a", paw: "#f6e7df", pawDark: "#dfc2b6" },
  frog: { light: "#fff6b8", base: "#fbe35e", dark: "#f2c53a", deep: "#dfa626", belly: "#fff6dc", paw: "#7d7c5a", pawDark: "#5f5e44" },
  kangaroo: { light: "#ffe27a", base: "#ffc61c", dark: "#f5a50c", deep: "#e08c06", belly: "#ffedb0", paw: "#f7b733", pawDark: "#e09512" },
  hippo: { light: "#ffeaa8", base: "#ffd36e", dark: "#f5b84a", deep: "#e69c30", belly: "#ffe2a0", paw: "#ffd36e", pawDark: "#eaa63c" },
};

// 渐变缓存：键含 kind+部位，坐标为本地单位（绘制时上下文已变换）
const gradCache = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();
function radial(
  g: CanvasRenderingContext2D, key: string,
  cx: number, cy: number, r: number, stops: [number, string][],
): CanvasGradient {
  let m = gradCache.get(g);
  if (!m) { m = new Map(); gradCache.set(g, m); }
  let grad = m.get(key);
  if (!grad) {
    grad = g.createRadialGradient(cx - r * 0.35, cy + r * 0.4, r * 0.1, cx, cy, r * 1.25);
    for (const [o, c] of stops) grad.addColorStop(o, c);
    m.set(key, grad);
  }
  return grad;
}
function bodyGrad(g: CanvasRenderingContext2D, kind: AnimalKind, cx: number, cy: number, r: number) {
  const p = PALETTES[kind];
  return radial(g, `${kind}-body-${cx}-${cy}-${r}`, cx, cy, r,
    [[0, p.light], [0.45, p.base], [0.82, p.dark], [1, p.deep]]);
}
function flatGrad(
  g: CanvasRenderingContext2D, key: string, cx: number, cy: number, r: number,
  light: string, base: string, dark: string,
) {
  return radial(g, key, cx, cy, r, [[0, light], [0.55, base], [1, dark]]);
}

// 静态轮廓缓存
const pathCache = new Map<string, Path2D>();
function cachedPath(key: string, build: (p: Path2D) => void): Path2D {
  let p = pathCache.get(key);
  if (!p) { p = new Path2D(); build(p); pathCache.set(key, p); }
  return p;
}
// 圆胖梨形身体轮廓（中心 cx,cy，半宽 rx，半高 ry，上窄下宽）
function pearPath(key: string, rx: number, ry: number, topNarrow: number): Path2D {
  return cachedPath(key, (p) => {
    p.moveTo(0, ry);
    p.bezierCurveTo(rx * topNarrow, ry, rx * 0.92, ry * 0.55, rx, ry * 0.05);
    p.bezierCurveTo(rx * 1.02, -ry * 0.55, rx * 0.72, -ry, 0, -ry);
    p.bezierCurveTo(-rx * 0.72, -ry, -rx * 1.02, -ry * 0.55, -rx, ry * 0.05);
    p.bezierCurveTo(-rx * 0.92, ry * 0.55, -rx * topNarrow, ry, 0, ry);
    p.closePath();
  });
}
function roundHeadPath(key: string, rx: number, ry: number, jaw: number): Path2D {
  return cachedPath(key, (p) => {
    p.moveTo(0, ry);
    p.bezierCurveTo(rx * 0.78, ry, rx, ry * 0.45, rx, -ry * 0.1);
    p.bezierCurveTo(rx, -ry * jaw, rx * 0.6, -ry, 0, -ry);
    p.bezierCurveTo(-rx * 0.6, -ry, -rx, -ry * jaw, -rx, -ry * 0.1);
    p.bezierCurveTo(-rx, ry * 0.45, -rx * 0.78, ry, 0, ry);
    p.closePath();
  });
}

type Fill = string | CanvasGradient;
function ell(g: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, fill: Fill, rot = 0) {
  g.fillStyle = fill;
  g.beginPath();
  g.ellipse(x, y, Math.max(0.004, rx), Math.max(0.004, ry), rot, 0, Math.PI * 2);
  g.fill();
}
function capsule(g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, w: number, fill: Fill) {
  g.strokeStyle = fill;
  g.lineWidth = w;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}
// 锥形肢体：肩粗手细，带圆头
function limb(
  g: CanvasRenderingContext2D,
  x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
  w1: number, w2: number, fill: Fill,
) {
  capsule(g, x1, y1, x2, y2, w1, fill);
  capsule(g, x2, y2, x3, y3, w2, fill);
}
function line(g: CanvasRenderingContext2D, pts: [number, number][], w: number, color: string) {
  g.strokeStyle = color;
  g.lineWidth = w;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)));
  g.stroke();
}
function arcLine(g: CanvasRenderingContext2D, x: number, y: number, r: number, a0: number, a1: number, w: number, color: string) {
  g.strokeStyle = color;
  g.lineWidth = w;
  g.lineCap = "round";
  g.beginPath();
  // 本地 y 向上（上下文 y 已翻转），角度按数学方向取反绘制
  g.arc(x, y, r, -a1, -a0);
  g.stroke();
}

interface Ctx2 {
  g: CanvasRenderingContext2D;
  kind: AnimalKind;
  pal: Palette;
  pose: string;
  sit: number;
  back: boolean;
  blink: boolean;
  closed: boolean;
  t: number;
  phase: number;
  reduced: boolean;
  walkSwing: number;
  headYaw: number;
  headDy: number;
  sip: number;
}

// 手：按物种画手指（小牛粉白三指、青蛙橄榄长指、袋鼠/河马圆手）
function drawHand(c: Ctx2, x: number, y: number, side: number, drape: boolean) {
  const { g, kind, pal } = c;
  if (kind === "frog") {
    ell(g, x, y + 0.02, 0.085, 0.07, flatGrad(g, "frog-paw", 0, 0.6, 0.5, "#98966f", pal.paw, pal.pawDark));
    for (let i = 0; i < 4; i++) {
      const fx = x + (i - 1.5) * 0.045;
      const len = drape ? 0.15 - Math.abs(i - 1.5) * 0.02 : 0.1;
      capsule(g, fx, y, fx + (i - 1.5) * 0.012, y - len, 0.042, pal.paw);
    }
  } else if (kind === "cow") {
    ell(g, x, y + 0.03, 0.075, 0.085, flatGrad(g, "cow-paw", 0, 0.6, 0.5, "#fdf3ee", pal.paw, pal.pawDark));
    for (let i = 0; i < 3; i++) {
      const fx = x + (i - 1) * 0.045;
      capsule(g, fx, y - 0.02, fx, y - 0.11, 0.04, pal.paw);
    }
    line(g, [[x - 0.023, y - 0.05], [x - 0.023, y - 0.1]], 0.012, "rgba(160,120,105,0.55)");
    line(g, [[x + 0.023, y - 0.05], [x + 0.023, y - 0.1]], 0.012, "rgba(160,120,105,0.55)");
    void side;
  } else {
    ell(g, x, y, 0.075, 0.08, bodyGrad(g, kind, 0, 0.7, 0.55));
  }
}

// 脚：小牛粉白分趾、青蛙橄榄长趾、袋鼠大脚、河马小圆脚
function drawFoot(c: Ctx2, x: number, y: number, side: number, big = 1) {
  const { g, kind, pal } = c;
  if (kind === "cow") {
    ell(g, x, y, 0.14 * big, 0.065 * big, flatGrad(g, "cow-paw", 0, 0.6, 0.5, "#fdf3ee", pal.paw, pal.pawDark));
    line(g, [[x - 0.045, y + 0.045], [x - 0.045, y - 0.04]], 0.014, "rgba(160,120,105,0.6)");
    line(g, [[x + 0.045, y + 0.045], [x + 0.045, y - 0.04]], 0.014, "rgba(160,120,105,0.6)");
  } else if (kind === "frog") {
    ell(g, x, y, 0.15 * big, 0.055 * big, pal.paw);
    for (let i = 0; i < 3; i++) {
      const tx = x + side * 0.1 + (i - 1) * 0.055;
      capsule(g, tx - side * 0.05, y + 0.01, tx + side * 0.06, y - 0.015, 0.045, pal.paw);
    }
  } else if (kind === "kangaroo") {
    ell(g, x, y, 0.19 * big, 0.095 * big, bodyGrad(g, kind, 0, 0.5, 0.6));
    ell(g, x + side * 0.08, y + 0.035, 0.1 * big, 0.05 * big, "rgba(255,240,190,0.5)");
  } else {
    ell(g, x, y, 0.11 * big, 0.06 * big, bodyGrad(g, kind, 0, 0.5, 0.55));
  }
}

// 腿（站/走/坐椅/盘腿预览与休息）
function drawLegs(c: Ctx2, hipY: number, legColor: Fill, crossed: boolean) {
  const { g, kind, sit, pose, walkSwing } = c;
  const legW = kind === "frog" ? 0.24 : kind === "hippo" ? 0.19 : 0.22;
  if (crossed) {
    // 盘腿：两条大腿交叉，脚在对侧（青蛙原图姿势）
    capsule(g, -0.42, 0.3, 0.34, 0.12, 0.27, legColor);
    capsule(g, 0.42, 0.3, -0.34, 0.14, 0.27, legColor);
    ell(g, -0.44, 0.3, 0.16, 0.13, legColor);
    ell(g, 0.44, 0.3, 0.16, 0.13, legColor);
    drawFoot(c, 0.42, 0.05, 1, 1.15);
    drawFoot(c, -0.42, 0.05, -1, 1.15);
    return;
  }
  for (const side of [-1, 1]) {
    if (pose === "walk") {
      const sw = side < 0 ? walkSwing : -walkSwing;
      const fx = side * 0.18 + sw;
      const fy = 0.06 + Math.max(0, side < 0 ? -walkSwing : walkSwing) * 0.4;
      limb(g, side * 0.17, hipY, side * 0.19 + sw * 0.5, hipY * 0.55, fx, fy + 0.04, legW, legW * 0.85, legColor);
      drawFoot(c, fx + 0.02, fy, side);
    } else if (sit > 0.02) {
      const rest = pose === "sitRest" || pose === "preview";
      const kneeX = side * lerp(0.18, rest ? 0.32 : 0.28, sit);
      const kneeY = lerp(0.28, rest ? 0.2 : 0.42, sit);
      const footX = side * lerp(0.19, rest ? 0.36 : 0.29, sit);
      const footY = lerp(0.06, 0.055, sit);
      limb(g, side * 0.17, hipY, kneeX, kneeY, footX, footY + 0.05, legW, legW * 0.82, legColor);
      drawFoot(c, footX + side * 0.02, footY, side, rest && kind === "kangaroo" ? 1.25 : 1);
    } else {
      limb(g, side * 0.17, hipY, side * 0.19, hipY * 0.55, side * 0.2, 0.1, legW, legW * 0.88, legColor);
      drawFoot(c, side * 0.21, 0.055, side);
    }
  }
}

// 手臂目标（按动作），返回 [左手, 右手, 是否画在身体前]
function armTargets(c: Ctx2, shoulderY: number): [[number, number], [number, number], boolean] {
  const { pose, t, phase, reduced, sip, walkSwing, kind } = c;
  const sway = reduced ? 0 : Math.sin(t * 1.8 + phase) * 0.025;
  switch (pose) {
    case "walk": return [[-0.5, 0.64 - walkSwing * 0.8], [0.5, 0.64 + walkSwing * 0.8], false];
    case "sitPhone": return [[-0.14, 0.74], [0.16, 0.74], true];
    case "sitWork": {
      const tap = reduced ? 0 : Math.sin(t * 11 + phase) * 0.025;
      return [[-0.25, 0.82 + tap], [0.25, 0.82 - tap], true];
    }
    case "sitMeeting": {
      const wave = reduced ? 0 : Math.sin(t * 1.7 + phase) * 0.09;
      return [[-0.32, 0.68], [0.46, 0.94 + wave], true];
    }
    case "sitListen": {
      // 听会：双手放会议桌上，偶尔一手轻点桌面（看资料/记要点）
      const tapCycle = reduced ? 0 : (t * 0.13 + phase * 0.41) % 1;
      const tap = tapCycle > 0.82
        ? Math.sin(((tapCycle - 0.82) / 0.18) * Math.PI * 3) * 0.03 : 0;
      return [[-0.3, 0.8 + sway], [0.3, 0.8 + tap], true];
    }
    case "sitTea": return [[-0.32, 0.6], [lerp(0.36, 0.15, sip), lerp(0.84, 1.1, sip)], true];
    case "sitRest":
      return kind === "frog"
        ? [[-0.52, 0.42], [0.52, 0.42], true]
        : [[-0.53, 0.68], [0.53, 0.68], false];
    case "preview":
      if (kind === "frog") return [[-0.55, 0.44], [0.55, 0.44], true];
      if (kind === "hippo") return [[-0.46, 0.66], [0.4, 1.08], true]; // 一手贴脸（原图）
      if (kind === "kangaroo") return [[-0.3, 0.72], [0.3, 0.72], true];
      return [[-0.5, 0.62], [0.5, 0.62], false];
    case "standRead": {
      // 双手捧书在胸前（书本道具在 hall2d 叠加，翻页时右手轻抬）
      const flipCycle = reduced ? 0 : (t * 0.16 + phase * 0.31) % 1;
      const lift = flipCycle > 0.86
        ? Math.sin(((flipCycle - 0.86) / 0.14) * Math.PI) * 0.07 : 0;
      return [[-0.21, 0.84], [0.21 + lift * 0.4, 0.84 + lift], true];
    }
    case "standParse":
    case "standReview": {
      // 一手指向白板/书架，另一手把剪贴板/书拿在身体侧面，
      // 不遮肚皮主体（青蛙奶白大肚皮、袋鼠奶黄肚皮完整露出）
      const point = reduced ? 0 : Math.sin(t * 1.25 + phase) * 0.05;
      return [[-0.52, 0.72], [0.54, 1.44 + point], true];
    }
    case "standError": {
      const flap = reduced ? 0 : Math.sin(t * 9 + phase) * 0.08;
      return [[-0.6, 1.2 + flap], [0.6, 1.2 - flap], false];
    }
    default:
      if (kind === "kangaroo") return [[-0.31, 0.7 + sway], [0.31, 0.7 - sway], true];
      return [[-0.5, shoulderY - 0.42 + sway], [0.5, shoulderY - 0.42 - sway], false];
  }
}
function drawArms(c: Ctx2, shoulderY: number, shoulderX: number, front: boolean) {
  const { g, kind } = c;
  const [lh, rh, armsFront] = armTargets(c, shoulderY);
  if (armsFront !== front) return;
  const w = kind === "kangaroo" ? 0.15 : kind === "hippo" ? 0.17 : 0.19;
  const fill = bodyGrad(g, kind, 0, 0.8, 0.65);
  for (const [side, hand] of [[-1, lh], [1, rh]] as const) {
    const ex = side * (shoulderX + 0.1);
    const ey = (shoulderY + hand[1]) / 2 - 0.04;
    limb(g, side * shoulderX, shoulderY, ex, ey, hand[0], hand[1], w, w * 0.82, fill);
    drawHand(c, hand[0], hand[1], side, c.pose === "preview" || c.pose === "sitRest");
  }
}

function drawScarf(c: Ctx2, y: number, w: number, color: string, manager: boolean) {
  const { g, back } = c;
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(0, y, w / 2, 0.055, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "rgba(255,255,255,0.22)";
  g.beginPath();
  g.ellipse(-w * 0.16, y + 0.03, w * 0.3, 0.032, 0, 0, Math.PI * 2);
  g.fill();
  if (!back) {
    // 围巾垂尾
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(w * 0.22, y - 0.03);
    g.lineTo(w * 0.38, y - 0.03);
    g.lineTo(w * 0.34, y - 0.24);
    g.lineTo(w * 0.2, y - 0.2);
    g.closePath();
    g.fill();
  }
  if (manager && !back) {
    g.fillStyle = "#8a2f1d";
    g.beginPath();
    g.moveTo(-0.055, y - 0.05);
    g.lineTo(0.055, y - 0.05);
    g.lineTo(0.035, y - 0.3);
    g.lineTo(0, y - 0.36);
    g.lineTo(-0.035, y - 0.3);
    g.closePath();
    g.fill();
  }
}

// ---------- 小牛 ----------
function drawCow(c: Ctx2, scarf: string, manager: boolean): AnimalDrawResult {
  const { g, pal, sit, back, blink, closed, headYaw, headDy, t, phase, reduced, pose } = c;
  const bodyCy = lerp(0.72, 0.64, sit);
  const headCy = lerp(1.44, 1.32, sit) + headDy;
  drawLegs(c, 0.5, bodyGrad(g, "cow", 0, 0.45, 0.55), false);
  drawArms(c, bodyCy + 0.3, 0.36, false);
  // 身体
  g.save();
  g.translate(0, bodyCy);
  g.fillStyle = bodyGrad(g, "cow", 0, 0.72, 0.62);
  g.fill(pearPath("cow-body", 0.47, 0.42, 0.62));
  g.restore();
  ell(g, 0, bodyCy - 0.06, 0.3, 0.3, "rgba(255,236,160,0.35)");
  drawArms(c, bodyCy + 0.3, 0.36, true);
  drawScarf(c, bodyCy + 0.4, 0.58, scarf, manager);

  const hx = headYaw;
  // 耳朵（头后侧伸）
  for (const side of [-1, 1]) {
    const flap = reduced ? 0 : Math.sin(t * (pose === "walk" ? 9.5 : 2.2) + phase + side) * (pose === "walk" ? 0.06 : 0.02);
    ell(g, hx + side * 0.47, headCy + 0.1 + flap, 0.17, 0.085, bodyGrad(g, "cow", 0, 1.4, 0.5), side * -0.25);
    if (!back) ell(g, hx + side * 0.48, headCy + 0.1 + flap, 0.1, 0.045, "#f6d9c8", side * -0.25);
  }
  // 弯角（灰褐，粗根弯向外上，圆尖）
  for (const side of [-1, 1]) {
    const horn = cachedPath(`cow-horn-${side}`, (p) => {
      p.moveTo(side * 0.13, 0.3);
      p.bezierCurveTo(side * 0.3, 0.34, side * 0.44, 0.44, side * 0.43, 0.68);
      p.bezierCurveTo(side * 0.43, 0.74, side * 0.35, 0.74, side * 0.33, 0.66);
      p.bezierCurveTo(side * 0.3, 0.5, side * 0.22, 0.42, side * 0.08, 0.4);
      p.closePath();
    });
    g.save();
    g.translate(hx, headCy);
    g.fillStyle = flatGrad(g, "cow-horn", 0, 1.9, 0.45, "#a08b76", "#7d6a5c", "#55463c");
    g.fill(horn);
    g.restore();
  }
  // 头（方圆大头）
  g.save();
  g.translate(hx, headCy);
  g.fillStyle = bodyGrad(g, "cow", 0, 1.44, 0.52);
  g.fill(roundHeadPath("cow-head", 0.44, 0.38, 0.72));
  g.restore();
  ell(g, hx - 0.14, headCy + 0.18, 0.2, 0.14, "rgba(255,244,190,0.4)");
  if (!back) {
    // 眉毛（淡定微皱）
    for (const side of [-1, 1]) {
      line(g, [
        [hx + side * 0.07, headCy + 0.19],
        [hx + side * 0.17, headCy + 0.225],
        [hx + side * 0.27, headCy + 0.2],
      ], 0.032, "#6b4a1e");
    }
    // 半睁眼
    for (const side of [-1, 1]) {
      const ex = hx + side * 0.17, ey = headCy + 0.08;
      if (blink || closed) {
        line(g, [[ex - 0.055, ey], [ex + 0.055, ey]], 0.026, "#3a2a16");
      } else {
        ell(g, ex, ey, 0.058, 0.04, "#fffdf6");
        ell(g, ex, ey - 0.008, 0.032, 0.034, "#2b2118");
        line(g, [[ex - 0.06, ey + 0.032], [ex + 0.06, ey + 0.032]], 0.028, pal.deep);
      }
    }
    // 粉白大口鼻
    ell(g, hx, headCy - 0.19, 0.27, 0.185,
      flatGrad(g, "cow-muzzle", 0, 1.25, 0.32, "#fdf6f1", "#f6e7df", "#e3c6ba"));
    for (const side of [-1, 1]) {
      arcLine(g, hx + side * 0.085, headCy - 0.115, 0.045, Math.PI * 0.1, Math.PI * 0.9, 0.02, "#c9a49c");
      ell(g, hx + side * 0.085, headCy - 0.13, 0.02, 0.028, "#b98d80");
    }
    // 抿嘴线
    line(g, [[hx - 0.17, headCy - 0.235], [hx, headCy - 0.25], [hx + 0.17, headCy - 0.235]], 0.022, "#a97e70");
  }
  return { headTop: headCy + 0.74, headRx: 0.48, headCy };
}

// ---------- 青蛙 ----------
// 按参考图：梨形一体黄身（下宽上窄、头身不分）、正面奶白色大椭圆
// 肚皮、头顶两侧绿色圆环大眼（白底黑瞳带高光）、一条小嘴线、
// 橄榄灰色长指手掌与长脚趾。无腮红、无围巾横带（青蛙没脖子，
// 围巾椭圆压在脸上像红嘴唇，旧版正是这个毛病）；经理只加小领带。
// 背面（会议桌南侧等）不画眼睛/肚皮/嘴，只留梨形黄身与手脚。
function drawFrog(c: Ctx2, scarf: string, manager: boolean): AnimalDrawResult {
  const { g, pal, sit, back, blink, closed, headYaw, headDy, pose } = c;
  void scarf;
  // 盘腿只用于预览（原图姿势）；大厅休息角坐沙发，腿垂下不穿沙发
  const crossed = pose === "preview";
  const squash = lerp(1, 0.94, sit);
  const topY = 1.78 * squash + headDy;
  if (!crossed) drawLegs(c, 0.36, bodyGrad(g, "frog", 0, 0.4, 0.55), false);
  drawArms(c, 1.0 * squash, 0.42, false);
  // 梨形一体身（头身不分，下半明显更宽，底部抬到脚踝上方露脚趾）
  const body = cachedPath("frog-body", (p) => {
    p.moveTo(0, 0.84);
    p.bezierCurveTo(0.28, 0.84, 0.38, 0.6, 0.46, 0.28);
    p.bezierCurveTo(0.57, -0.08, 0.58, -0.46, 0.45, -0.68);
    p.bezierCurveTo(0.35, -0.84, 0.17, -0.88, 0, -0.88);
    p.bezierCurveTo(-0.17, -0.88, -0.35, -0.84, -0.45, -0.68);
    p.bezierCurveTo(-0.58, -0.46, -0.57, -0.08, -0.46, 0.28);
    p.bezierCurveTo(-0.38, 0.6, -0.28, 0.84, 0, 0.84);
    p.closePath();
  });
  g.save();
  g.translate(headYaw * 0.4, 0.97 * squash + headDy * 0.5);
  g.scale(1, squash);
  g.fillStyle = bodyGrad(g, "frog", 0, 0.98, 0.88);
  g.fill(body);
  g.restore();
  // 柔和高光（贴左上轮廓，不在脸中间形成色块）
  ell(g, -0.24 + headYaw * 0.4, 1.5 * squash, 0.11, 0.2, "rgba(255,248,200,0.35)", 0.35);
  if (crossed) drawLegs(c, 0.36, bodyGrad(g, "frog", 0, 0.35, 0.55), true);
  if (!back) {
    // 奶白大肚皮：正面大椭圆，占身体下半主体，道具不遮挡
    ell(g, 0, 0.6 * squash + 0.03, 0.43, 0.45 * squash,
      flatGrad(g, "frog-belly", 0, 0.66, 0.52, "#fffdf2", pal.belly, "#f0d9a4"));
    ell(g, -0.13, 0.78 * squash, 0.18, 0.2, "rgba(255,255,248,0.5)");
  }
  drawArms(c, 1.0 * squash, 0.42, true);
  if (manager && !back) {
    // 经理小领带：系在嘴线下方、肚皮上沿，只占中线一小条
    const ty = 1.24 * squash;
    g.fillStyle = "#8a2f1d";
    g.beginPath();
    g.moveTo(-0.05, ty);
    g.lineTo(0.05, ty);
    g.lineTo(0.032, ty - 0.2);
    g.lineTo(0, ty - 0.26);
    g.lineTo(-0.032, ty - 0.2);
    g.closePath();
    g.fill();
    ell(g, 0, ty + 0.01, 0.045, 0.035, "#a03a24");
  }
  // 头顶两侧绿环大眼（白底黑瞳）；背面不画，免得后脑勺长眼睛
  const eyeY = topY - 0.17;
  if (!back) {
    for (const side of [-1, 1]) {
      const ex = headYaw + side * 0.24;
      ell(g, ex, eyeY, 0.14, 0.14,
        flatGrad(g, "frog-eye", 0, 1.62, 0.3, "#93da9b", "#5fb56a", "#3c8a4c"));
      if (blink || closed) {
        ell(g, ex, eyeY, 0.075, 0.018, "#20301f");
      } else {
        ell(g, ex, eyeY, 0.098, 0.098, "#fdfef8");
        ell(g, ex, eyeY, 0.068, 0.068, "#16240f");
        ell(g, ex - 0.024, eyeY + 0.028, 0.021, 0.021, "#ffffff");
      }
    }
    // 小嘴线：一条细线，宽度约两眼间距（原图），不是红唇
    line(g, [[headYaw - 0.13, eyeY - 0.19], [headYaw, eyeY - 0.205], [headYaw + 0.13, eyeY - 0.19]],
      0.022, "#7a6a2e");
  }
  return { headTop: topY + 0.05, headRx: 0.44, headCy: eyeY };
}

// ---------- 袋鼠 ----------
function drawKangaroo(c: Ctx2, scarf: string, manager: boolean): AnimalDrawResult {
  const { g, pal, sit, back, blink, closed, headYaw, headDy, t, phase, reduced, pose } = c;
  const bodyCy = lerp(0.7, 0.62, sit);
  const headCy = lerp(1.46, 1.34, sit) + headDy;
  // 粗长尾（身后拖地，尖上翘）
  const wag = reduced ? 0 : Math.sin(t * (pose === "walk" ? 6 : 2.2) + phase) * 0.04;
  const tail = cachedPath("kang-tail", (p) => {
    p.moveTo(0.28, 0.42);
    p.bezierCurveTo(0.62, 0.3, 0.82, 0.14, 0.88, 0.34);
    p.bezierCurveTo(0.9, 0.44, 0.8, 0.46, 0.74, 0.36);
    p.bezierCurveTo(0.62, 0.18, 0.44, 0.2, 0.3, 0.24);
    p.closePath();
  });
  g.save();
  g.translate(0, wag * 0.4);
  g.fillStyle = flatGrad(g, "kang-tail-g", 0.5, 0.3, 0.5, pal.base, pal.dark, pal.deep);
  g.fill(tail);
  g.restore();
  drawLegs(c, 0.42, bodyGrad(g, "kangaroo", 0, 0.4, 0.55), false);
  // 蛋形身体
  g.save();
  g.translate(0, bodyCy);
  g.fillStyle = bodyGrad(g, "kangaroo", 0, 0.72, 0.62);
  g.fill(pearPath("kang-body", 0.43, 0.46, 0.58));
  g.restore();
  if (!back) {
    ell(g, 0, bodyCy - 0.08, 0.33, 0.4,
      flatGrad(g, "kang-belly", 0, 0.62, 0.48, "#fff8dc", pal.belly, "#f5d98a"));
  }
  drawArms(c, bodyCy + 0.26, 0.34, false);
  drawArms(c, bodyCy + 0.26, 0.34, true);
  drawScarf(c, bodyCy + 0.42, 0.54, scarf, manager);

  const hx = headYaw;
  // 长耳：一竖一弯（原图右耳外倾弯折）
  const swayL = reduced ? 0 : Math.sin(t * (pose === "walk" ? 9.5 : 2) + phase) * (pose === "walk" ? 0.05 : 0.02);
  const swayR = reduced ? 0 : Math.sin(t * (pose === "walk" ? 9.5 : 2) + phase + 0.8) * (pose === "walk" ? 0.05 : 0.02);
  // 左耳竖直微倾
  capsule(g, hx - 0.15, headCy + 0.26, hx - 0.22 + swayL, headCy + 0.72, 0.17, bodyGrad(g, "kangaroo", 0, 1.8, 0.5));
  if (!back) capsule(g, hx - 0.16, headCy + 0.34, hx - 0.21 + swayL, headCy + 0.64, 0.08, "#ffe3ae");
  // 右耳外倾、耳尖弯折
  capsule(g, hx + 0.16, headCy + 0.26, hx + 0.38 + swayR, headCy + 0.58, 0.17, bodyGrad(g, "kangaroo", 0, 1.8, 0.5));
  capsule(g, hx + 0.38 + swayR, headCy + 0.58, hx + 0.52 + swayR, headCy + 0.5, 0.14, bodyGrad(g, "kangaroo", 0, 1.8, 0.5));
  if (!back) capsule(g, hx + 0.2, headCy + 0.33, hx + 0.37 + swayR, headCy + 0.54, 0.08, "#ffe3ae");
  // 头
  g.save();
  g.translate(hx, headCy);
  g.fillStyle = bodyGrad(g, "kangaroo", 0, 1.46, 0.5);
  g.fill(roundHeadPath("kang-head", 0.37, 0.35, 0.78));
  g.restore();
  ell(g, hx - 0.12, headCy + 0.16, 0.17, 0.12, "rgba(255,244,190,0.45)");
  if (!back) {
    // 圆眼睛
    for (const side of [-1, 1]) {
      const ex = hx + side * 0.155, ey = headCy + 0.12;
      if (blink || closed) {
        arcLine(g, ex, ey + 0.02, 0.055, Math.PI * 1.1, Math.PI * 1.9, 0.024, "#6b4a1e");
      } else {
        ell(g, ex, ey, 0.068, 0.075, "#fffdf6");
        ell(g, ex, ey, 0.04, 0.047, "#3a2410");
        ell(g, ex - 0.014, ey + 0.02, 0.014, 0.014, "#ffffff");
      }
    }
    // 奶黄口鼻 + 棕大椭圆鼻
    ell(g, hx, headCy - 0.15, 0.23, 0.17,
      flatGrad(g, "kang-muzzle", 0, 1.3, 0.3, "#fff3c4", "#ffe9a8", "#f5d98a"));
    ell(g, hx, headCy - 0.06, 0.125, 0.098,
      flatGrad(g, "kang-nose", 0, 1.42, 0.2, "#b0622c", "#8a3d14", "#642a0c"));
    ell(g, hx - 0.04, headCy - 0.025, 0.04, 0.025, "rgba(255,220,190,0.65)");
    arcLine(g, hx, headCy - 0.2, 0.075, Math.PI * 1.15, Math.PI * 1.85, 0.02, "#a86a1e");
  }
  return { headTop: headCy + 0.8, headRx: 0.42, headCy };
}

// ---------- 小河马 ----------
function drawHippo(c: Ctx2, scarf: string, manager: boolean): AnimalDrawResult {
  const { g, sit, back, blink, closed, headYaw, headDy, t, phase, reduced, pose } = c;
  const bodyCy = lerp(0.68, 0.6, sit);
  const headCy = lerp(1.42, 1.3, sit) + headDy;
  drawLegs(c, 0.42, bodyGrad(g, "hippo", 0, 0.4, 0.5), false);
  drawArms(c, bodyCy + 0.28, 0.34, false);
  // 身体
  g.save();
  g.translate(0, bodyCy);
  g.fillStyle = bodyGrad(g, "hippo", 0, 0.7, 0.58);
  g.fill(pearPath("hippo-body", 0.4, 0.4, 0.66));
  g.restore();
  if (!back) ell(g, 0, bodyCy - 0.02, 0.26, 0.26, "rgba(255,240,200,0.4)");
  // 橙短裤（盖住髋部与大腿上段，两裤腿）
  const shortsY = bodyCy - 0.16;
  const shorts = cachedPath("hippo-shorts", (p) => {
    p.moveTo(-0.4, 0.16);
    p.bezierCurveTo(-0.42, -0.02, -0.4, -0.14, -0.34, -0.2);
    p.lineTo(-0.08, -0.2);
    p.bezierCurveTo(-0.04, -0.1, 0.04, -0.1, 0.08, -0.2);
    p.lineTo(0.34, -0.2);
    p.bezierCurveTo(0.4, -0.14, 0.42, -0.02, 0.4, 0.16);
    p.bezierCurveTo(0.2, 0.22, -0.2, 0.22, -0.4, 0.16);
    p.closePath();
  });
  g.save();
  g.translate(0, shortsY);
  g.fillStyle = flatGrad(g, "hippo-shorts-g", 0, 0.55, 0.5, "#f59a3c", "#e67e22", "#c85f12");
  g.fill(shorts);
  g.restore();
  line(g, [[-0.38, shortsY + 0.15], [0.38, shortsY + 0.15]], 0.03, "rgba(160,80,20,0.55)");
  drawArms(c, bodyCy + 0.28, 0.34, true);
  drawScarf(c, bodyCy + 0.38, 0.54, scarf, manager);

  const hx = headYaw;
  // 小圆耳
  for (const side of [-1, 1]) {
    ell(g, hx + side * 0.45, headCy + 0.26, 0.105, 0.12, bodyGrad(g, "hippo", 0, 1.6, 0.5));
    if (!back) ell(g, hx + side * 0.45, headCy + 0.26, 0.055, 0.07, "#f68b1f");
  }
  // 大圆头
  g.save();
  g.translate(hx, headCy);
  g.fillStyle = bodyGrad(g, "hippo", 0, 1.42, 0.58);
  g.fill(roundHeadPath("hippo-head", 0.48, 0.43, 0.66));
  g.restore();
  ell(g, hx - 0.16, headCy + 0.24, 0.2, 0.13, "rgba(255,246,210,0.5)");
  if (!back) {
    // 黑亮大眼（在橙口鼻上方）
    for (const side of [-1, 1]) {
      const ex = hx + side * 0.2, ey = headCy + 0.2;
      if (blink || closed) {
        arcLine(g, ex, ey + 0.03, 0.06, Math.PI * 1.1, Math.PI * 1.9, 0.026, "#6b4a1e");
      } else {
        ell(g, ex, ey, 0.062, 0.082, "#241a12");
        ell(g, ex - 0.02, ey + 0.032, 0.022, 0.022, "#ffffff");
        ell(g, ex + 0.018, ey - 0.03, 0.011, 0.011, "rgba(255,255,255,0.85)");
      }
    }
    // 橙色大口鼻（占脸下半，几乎满宽）
    ell(g, hx, headCy - 0.16, 0.43, 0.29,
      flatGrad(g, "hippo-muzzle", 0, 1.26, 0.5, "#ffa63d", "#f68b1f", "#dd700e"));
    ell(g, hx - 0.15, headCy - 0.02, 0.16, 0.07, "rgba(255,220,170,0.45)");
    for (const side of [-1, 1]) {
      ell(g, hx + side * 0.15, headCy - 0.05, 0.032, 0.042, "#c25e0a");
    }
    // 张嘴笑露一颗牙
    const my = headCy - 0.24;
    g.fillStyle = "#5d2410";
    g.beginPath();
    g.moveTo(hx - 0.19, my + 0.05);
    g.bezierCurveTo(hx - 0.19, my - 0.11, hx - 0.08, my - 0.15, hx, my - 0.15);
    g.bezierCurveTo(hx + 0.08, my - 0.15, hx + 0.19, my - 0.11, hx + 0.19, my + 0.05);
    g.bezierCurveTo(hx + 0.1, my + 0.09, hx - 0.1, my + 0.09, hx - 0.19, my + 0.05);
    g.closePath();
    g.fill();
    ell(g, hx, my - 0.1, 0.1, 0.045, "#c65b4a"); // 舌头
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.moveTo(hx - 0.055, my + 0.075);
    g.lineTo(hx + 0.055, my + 0.075);
    g.lineTo(hx + 0.045, my + 0.005);
    g.bezierCurveTo(hx + 0.02, my - 0.015, hx - 0.02, my - 0.015, hx - 0.045, my + 0.005);
    g.closePath();
    g.fill();
  }
  // 头顶小橙子（绿梗+叶）
  const bounce = pose === "walk" && !reduced ? Math.abs(Math.sin(c.walkSwing * 4 - 0.9)) * 0.03 : 0;
  const oy = headCy + 0.5 + bounce;
  ell(g, hx, oy, 0.17, 0.165,
    flatGrad(g, "hippo-fruit", 0, 1.95, 0.22, "#ffb84d", "#f68b1f", "#dd700e"));
  ell(g, hx - 0.05, oy + 0.05, 0.045, 0.04, "rgba(255,235,200,0.7)");
  capsule(g, hx, oy + 0.13, hx + 0.01, oy + 0.2, 0.028, "#4a7a3a");
  ell(g, hx + 0.075, oy + 0.19, 0.085, 0.038, "#58b368", -0.5);
  return { headTop: oy + 0.24, headRx: 0.5, headCy };
}

export function drawAnimal(g: CanvasRenderingContext2D, o: AnimalDrawOpts): AnimalDrawResult {
  const t = o.t ?? 0;
  const phase = o.phase ?? 0;
  const reduced = o.reduced ?? false;
  const pose = o.pose ?? "stand";
  const blink = !reduced && pose !== "preview" && ((t * 0.23 + phase) % 1) > 0.965;
  const c: Ctx2 = {
    g,
    kind: o.kind,
    pal: PALETTES[o.kind],
    pose,
    sit: clamp(o.sitBlend ?? (pose === "preview" && (o.kind === "frog" || o.kind === "kangaroo") ? 1 : 0), 0, 1),
    back: o.backView ?? false,
    blink,
    closed: pose === "sitRest",
    t,
    phase,
    reduced,
    walkSwing: pose === "walk" && !reduced ? Math.sin(o.walkCycle ?? 0) * 0.22 : 0,
    headYaw: !reduced &&
      (pose === "sitMeeting" || pose === "sitListen" || pose === "sitTea" || pose === "stand")
      ? Math.sin(t * 0.55 + phase) * 0.04 : 0,
    headDy: (pose === "sitPhone" ? -0.06 * (1 - (o.lookUp ?? 0)) : pose === "standParse" ? 0.04 : 0)
      + (o.lookUp ?? 0) * 0.04
      // 听会偶尔点头：每约 7 秒一个错开的双点头小动作，不整齐划一
      + (!reduced && pose === "sitListen" ? (() => {
          const cycle = (t * 0.14 + phase * 0.37) % 1;
          return cycle < 0.16
            ? -0.04 * ((1 - Math.cos((cycle / 0.16) * Math.PI * 4)) / 2) : 0;
        })() : 0),
    sip: o.sip ?? 0,
  };
  g.save();
  g.translate(o.x + (o.shakeX ?? 0) * o.s, o.y - (o.bob ?? 0) * o.s);
  g.scale((o.flip ?? 1) * o.s, -o.s);
  if (o.enabled === false) {
    try { g.filter = "grayscale(0.85) brightness(0.92)"; } catch { /* 旧引擎忽略 */ }
  }
  const scarf = o.scarfColor ?? "#6cb6e8";
  const manager = o.isManager ?? false;
  let result: AnimalDrawResult;
  switch (o.kind) {
    case "frog": result = drawFrog(c, scarf, manager); break;
    case "kangaroo": result = drawKangaroo(c, scarf, manager); break;
    case "hippo": result = drawHippo(c, scarf, manager); break;
    default: result = drawCow(c, scarf, manager);
  }
  g.restore();
  return result;
}

// 角色管理预览：在给定画布尺寸内居中画原图姿势（青蛙盘腿/袋鼠坐姿/小牛站立/河马贴脸站立）
export function drawAnimalPreview(
  g: CanvasRenderingContext2D, kind: AnimalKind, w: number, h: number, scarfColor = "#6cb6e8",
) {
  g.clearRect(0, 0, w, h);
  const s = Math.min(w / 1.7, h / 2.35);
  drawAnimal(g, {
    kind, x: w / 2, y: h - s * 0.12, s, pose: "preview",
    sitBlend: kind === "frog" || kind === "kangaroo" ? 1 : 0,
    scarfColor, reduced: true,
  });
}
