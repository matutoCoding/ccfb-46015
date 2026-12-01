/**
 * 笔锋建模：把原始采样点流转换为固定脊线 + 宽度的 ribbon 几何。
 *
 * 模型对应需求：
 * - hairLength（笔毛长度）：弹簧阻尼器的自然长度，决定笔锋滞后距离与行笔弯曲
 * - elasticity（弹性）：弹簧刚度 k，决定回弹速度
 * - inkLoad（含墨量）：随书写距离/时间单调消耗，决定飞白出现时机
 * - 压力/速度 → 宽度：压得重、走得慢则粗；提按通过弹簧挠度体现
 *
 * 确定性：以路径弧长做固定子步长重采样，弹簧用显式欧拉、步长固定，
 * 与采样事件到达的墙钟节奏完全解耦——同一条 samples 输入永远产出同一组顶点。
 */
import type {
  BrushSettings,
  InkSettings,
  PointerSample,
  RibbonVertex,
  StrokeGeometry,
  WritingParams,
} from './types';
import { phaseStrokes } from './stroke-phases';

const SUBSTEP_LENGTH = 1.6; // 每个脊线顶点之间的目标弧长（网格单位）

interface RePoint {
  x: number;
  y: number;
  p: number;
  /** 沿路径累计弧长 */
  s: number;
  t: number;
  /** 该重采样点由哪个原始采样点主导（空间速度 = 弧长步 / 原始点间距） */
  srcIndex: number;
}

/** 按固定弧长重采样，压力沿弧长线性插值；首末点强制保留 */
function resampleByArcLength(samples: PointerSample[]): RePoint[] {
  if (samples.length === 0) return [];
  if (samples.length === 1) {
    return [{ ...samples[0], s: 0, srcIndex: 0 }];
  }
  const out: RePoint[] = [{ ...samples[0], s: 0, srcIndex: 0 }];
  let acc = 0;
  let nextTarget = SUBSTEP_LENGTH;
  let prev = samples[0];

  for (let i = 1; i < samples.length; i++) {
    const cur = samples[i];
    const segDx = cur.x - prev.x;
    const segDy = cur.y - prev.y;
    const segLen = Math.hypot(segDx, segDy);
    if (segLen < 1e-9) {
      prev = cur;
      continue;
    }
    let segConsumed = 0;
    while (acc + segLen - segConsumed >= nextTarget) {
      const need = nextTarget - acc;
      const r = (segConsumed + need) / segLen;
      const x = prev.x + segDx * r;
      const y = prev.y + segDy * r;
      const p = prev.p + (cur.p - prev.p) * r;
      const t = prev.t + (cur.t - prev.t) * r;
      out.push({ x, y, p, s: nextTarget, t, srcIndex: i });
      segConsumed += need;
      acc = nextTarget;
      nextTarget += SUBSTEP_LENGTH;
    }
    acc += segLen - segConsumed;
    prev = cur;
  }
  const last = samples[samples.length - 1];
  const tail = out[out.length - 1];
  // 末点距离过近则替换，否则追加，保证精确收笔位置
  if (Math.hypot(last.x - tail.x, last.y - tail.y) < SUBSTEP_LENGTH * 0.5) {
    out[out.length - 1] = { ...last, s: tail.s, srcIndex: samples.length - 1 };
  } else {
    out.push({
      ...last,
      s: tail.s + Math.hypot(last.x - tail.x, last.y - tail.y),
      srcIndex: samples.length - 1,
    });
  }
  return out;
}

/**
 * 弹簧笔锋：笔尖真实接触点 B 被“手”的位置 H 牵引，
 * B 的运动满足 B'' = (k*(|H-B|-L0) 方向 - c*B')，用固定步长显式欧拉积分。
 * 挠度（H 与 B 的距离超过自然长度的部分）参与宽度计算，模拟按笔铺开。
 */
interface SpringState {
  bx: number;
  by: number;
  vx: number;
  vy: number;
}

export interface BrushModelConfig {
  brush: BrushSettings;
  ink: InkSettings;
}

/**
 * 核心纯函数：采样 → ribbon 顶点。
 * 注意时间只用于速度量纲展示；积分步由弧长子步驱动，回放节奏不影响结果。
 */
export function buildStrokeGeometry(samples: PointerSample[], params: WritingParams): StrokeGeometry {
  const pts = resampleByArcLength(samples);
  if (pts.length < 2) {
    const only = pts[0] ?? { x: 0, y: 0, p: 0.5, s: 0, t: 0 };
    return {
      vertices: [
        { x: only.x, y: only.y, width: widthAt(only.p, 0, params), ink: params.ink.inkLoad, speed: 0, pressure: only.p },
      ],
      phases: [{ kind: 'start', begin: 0, end: 1 }],
      totalLength: 0,
    };
  }

  const { brush, ink } = params;
  // 弹簧自然长度取笔毛长度的 35%：小幅行笔内笔锋跟手，长拖笔出现可感滞后
  const restLength = brush.hairLength * 0.35;
  const stiffness = 60 + brush.elasticity * 260; // k
  const damping = 14 + brush.elasticity * 10; // c
  const dt = 1 / 120; // 固定积分步长（秒），与真实事件间隔无关

  const state: SpringState = { bx: pts[0].x, by: pts[0].y, vx: 0, vy: 0 };
  const verts: RibbonVertex[] = [];
  let inkLeft = ink.inkLoad;
  let totalLength = 0;

  for (let i = 0; i < pts.length; i++) {
    const h = pts[i];
    // 每个重采样点固定迭代一次：弧长子步等长 → 等效固定空间步长
    const dx = h.x - state.bx;
    const dy = h.y - state.by;
    const dist = Math.hypot(dx, dy);
    const nx = dist > 1e-9 ? dx / dist : 0;
    const ny = dist > 1e-9 ? dy / dist : 0;
    const stretch = Math.max(0, dist - restLength);
    const ax = nx * stiffness * stretch - damping * state.vx;
    const ay = ny * stiffness * stretch - damping * state.vy;
    state.vx += ax * dt;
    state.vy += ay * dt;
    // 限速，避免极端采样抖动造成超调
    const v = Math.hypot(state.vx, state.vy);
    const vMax = 1400;
    if (v > vMax) {
      state.vx = (state.vx / v) * vMax;
      state.vy = (state.vy / v) * vMax;
    }
    state.bx += state.vx * dt;
    state.by += state.vy * dt;

    if (i > 0) {
      totalLength += Math.hypot(state.bx - verts[i - 1].x, state.by - verts[i - 1].y);
    }
    // 空间速度：重采样步长 / 对应原始采样段的弧长。
    // 原始点越密（慢写）该值越小、点越疏（快写）越大；只用坐标，与事件时间完全无关。
    const src = Math.min(pts[i].srcIndex, samples.length - 1);
    const srcPrev = Math.max(0, src - 1);
    const srcSegLen = Math.max(
      1e-6,
      Math.hypot(samples[src].x - samples[srcPrev].x, samples[src].y - samples[srcPrev].y),
    );
    const speed = SUBSTEP_LENGTH / srcSegLen;

    // 含墨量消耗：基础耗墨 + 压力加权，黏度越高消耗越慢
    if (i > 0) {
      const drain = (0.0009 + h.p * 0.0022) * (1.15 - ink.viscosity) * SUBSTEP_LENGTH;
      inkLeft = Math.max(0, inkLeft - drain);
    }

    const deflection = stretch / Math.max(1, brush.hairLength); // 0..~1 归一化挠度
    const w = widthAt(h.p, deflection, params, speed);
    verts.push({
      x: state.bx,
      y: state.by,
      width: w,
      ink: inkLeft,
      speed,
      pressure: h.p,
    });
  }

  return {
    vertices: verts,
    phases: phaseStrokes(verts),
    totalLength,
  };
}

/**
 * 宽度模型：
 * w = maxWidth * (0.25 + 0.75*pressure) * (1 - 速度衰减) * (1 + 挠度铺开)
 * 起笔/收笔的尖圆效果由 tipTaper 在 deposit 阶段沿脊线位置再塑形。
 */
function widthAt(pressure: number, deflection: number, params: WritingParams, speed = 0): number {
  const b = params.brush;
  // speed 为空间速度（重采样步长/原始段弧长），慢写≈0.3、快写≈2+
  const speedFactor = 1 / (1 + Math.max(0, speed - 0.55) * 0.55); // 快则细
  const spread = 1 + Math.min(0.6, deflection) * 0.5;
  const base = b.maxWidth * (0.22 + 0.78 * pressure) * speedFactor * spread;
  return Math.max(1.2, base);
}

/** 起笔收笔尖锋塑形系数：返回 0.35..1 的端点缩放（用于 deposit shader 的宽度调制） */
export function taperFactor(vertexIndex: number, total: number, tipTaper: number): number {
  if (total <= 2) return 1;
  const head = vertexIndex / Math.min(10, total - 1);
  const tail = (total - 1 - vertexIndex) / Math.min(10, total - 1);
  const edge = Math.min(1, head, tail); // 0 at endpoints → 1 in body
  const shaped = edge * edge * (3 - 2 * edge);
  return 1 - tipTaper * 0.65 * (1 - shaped);
}
