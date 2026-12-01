/**
 * 临帖比对评分（纯函数，不依赖 GL）：
 * - position：练习脊线到字帖笔画的平均最近距离
 * - width：沿脊线采样的宽度与参考宽度分布差异
 * - coverage：二值覆盖图 IoU
 * - strokeCount：笔数匹配度
 * 参考字形来自字帖 paths 光栅化；练习字形用同一路径风格的 CPU 光栅化。
 */
import type { CopybookEntry, ScoreBreakdown, StrokeRecord, WritingParams } from './types';
import { SIM_GRID } from './types';
import { buildStrokeGeometry } from './brush';

/** 把 SVG path（1024 网格）光栅化到 N×N 的 Uint8 覆盖图（0/1） */
export function rasterizePathsToMask(paths: string[], size: number): Uint8Array {
  const polys = paths.map(flattenPath);
  const mask = new Uint8Array(size * size);
  const scale = size / 1024;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const y = (py + 0.5) / scale;
      let inside = false;
      for (const poly of polys) {
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const [xi, yi] = poly[i];
          const [xj, yj] = poly[j];
          if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
      }
      mask[py * size + px] = inside ? 1 : 0;
    }
  }
  return mask;
}

/** 把 ribbon 几何光栅化为覆盖图（圆-胶囊近似，与 GL 端 deposit 形态对应） */
export function rasterizeStrokesToMask(
  strokes: StrokeRecord[],
  size: number,
): { mask: Uint8Array; widthSum: number; widthCount: number } {
  const mask = new Uint8Array(size * size);
  let widthSum = 0;
  let widthCount = 0;
  for (const stroke of strokes) {
    const geom = buildStrokeGeometry(stroke.samples, stroke.params);
    const scale = size / SIM_GRID;
    const v = geom.vertices;
    for (let i = 1; i < v.length; i++) {
      const a = v[i - 1];
      const b = v[i];
      const steps = Math.max(2, Math.ceil((Math.hypot(b.x - a.x, b.y - a.y) * scale) / 2));
      const r0 = (a.width / 2) * scale;
      const r1 = (b.width / 2) * scale;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const cx = (a.x + (b.x - a.x) * t) * scale;
        const cy = (a.y + (b.y - a.y) * t) * scale;
        const rad = r0 + (r1 - r0) * t;
        widthSum += a.width + (b.width - a.width) * t;
        widthCount++;
        stampDisk(mask, size, cx, cy, rad);
      }
    }
    if (v.length === 1) {
      stampDisk(mask, size, v[0].x * scale, v[0].y * scale, (v[0].width / 2) * scale);
      widthSum += v[0].width;
      widthCount++;
    }
  }
  return { mask, widthSum, widthCount };
}

function stampDisk(mask: Uint8Array, size: number, cx: number, cy: number, rad: number): void {
  const r = Math.max(0.8, rad);
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(size - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(size - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) mask[y * size + x] = 1;
    }
  }
}

function flattenPath(d: string): Array<[number, number]> {
  const tokens = d.match(/[MLQCZ]|-?\d+(?:\.\d+)?/g) ?? [];
  const poly: Array<[number, number]> = [];
  let prev: [number, number] | null = null;
  let start: [number, number] | null = null;
  for (let i = 0; i < tokens.length; ) {
    const c = tokens[i];
    if (c === 'M' || c === 'L') {
      const p: [number, number] = [Number(tokens[i + 1]), Number(tokens[i + 2])];
      poly.push(p);
      prev = p;
      if (c === 'M') start = p;
      i += 3;
    } else if (c === 'Q') {
      const cp: [number, number] = [Number(tokens[i + 1]), Number(tokens[i + 2])];
      const p2: [number, number] = [Number(tokens[i + 3]), Number(tokens[i + 4])];
      if (prev) {
        for (let s = 1; s <= 8; s++) {
          const t = s / 8;
          poly.push([
            (1 - t) ** 2 * prev[0] + 2 * (1 - t) * t * cp[0] + t ** 2 * p2[0],
            (1 - t) ** 2 * prev[1] + 2 * (1 - t) * t * cp[1] + t ** 2 * p2[1],
          ]);
        }
      }
      prev = p2;
      i += 5;
    } else if (c === 'C') {
      const p1: [number, number] = [Number(tokens[i + 1]), Number(tokens[i + 2])];
      const p2: [number, number] = [Number(tokens[i + 3]), Number(tokens[i + 4])];
      const p3: [number, number] = [Number(tokens[i + 5]), Number(tokens[i + 6])];
      if (prev) {
        for (let s = 1; s <= 10; s++) {
          const t = s / 10;
          poly.push([
            (1 - t) ** 3 * prev[0] + 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t ** 2 * p2[0] + t ** 3 * p3[0],
            (1 - t) ** 3 * prev[1] + 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t ** 2 * p2[1] + t ** 3 * p3[1],
          ]);
        }
      }
      prev = p3;
      i += 7;
    } else if (c === 'Z') {
      prev = start;
      i += 1;
    } else {
      i += 1;
    }
  }
  return poly;
}

/** 距离场：每个像素到 mask 内最近点的距离（两遍倒角距离，O(n)，整数确定） */
export function edt(mask: Uint8Array, size: number): Float32Array {
  const INF = 1e9;
  const d = new Float32Array(size * size);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : INF;
  // 两遍 3-4 倒角距离（确定整数运算）
  const f = (a: number, b: number) => (b === INF ? INF : a + b);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (x > 0) d[i] = Math.min(d[i], f(1, d[i - 1]));
      if (y > 0) {
        d[i] = Math.min(d[i], f(1, d[i - size]));
        if (x > 0) d[i] = Math.min(d[i], f(1.4142, d[i - size - 1]));
        if (x < size - 1) d[i] = Math.min(d[i], f(1.4142, d[i - size + 1]));
      }
    }
  }
  for (let y = size - 1; y >= 0; y--) {
    for (let x = size - 1; x >= 0; x--) {
      const i = y * size + x;
      if (x < size - 1) d[i] = Math.min(d[i], f(1, d[i + 1]));
      if (y < size - 1) {
        d[i] = Math.min(d[i], f(1, d[i + size]));
        if (x < size - 1) d[i] = Math.min(d[i], f(1.4142, d[i + size + 1]));
        if (x > 0) d[i] = Math.min(d[i], f(1.4142, d[i + size - 1]));
      }
    }
  }
  return d;
}

function iou(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] && b[i]) inter++;
    if (a[i] || b[i]) union++;
  }
  return union === 0 ? 0 : inter / union;
}

/** 参考笔画平均宽度：由覆盖面积 / 骨架长度近似 */
function referenceWidth(entry: CopybookEntry, size: number): number {
  const mask = rasterizePathsToMask(entry.paths, size);
  const area = mask.reduce((a, b) => a + b, 0);
  let skeletonLen = 0;
  const scale = size / 1024;
  for (const med of entry.medians) {
    for (let i = 1; i < med.length; i++) {
      skeletonLen += Math.hypot(med[i][0] - med[i - 1][0], med[i][1] - med[i - 1][1]) * scale;
    }
  }
  return skeletonLen > 0 ? area / skeletonLen : size * 0.04;
}

export interface ScoringResult {
  breakdown: ScoreBreakdown;
  /** 差异热力图 RGBA，与网格同尺寸，可直接 putImageData */
  heatmap: Uint8ClampedArray;
  size: number;
}

export function scoreWork(
  strokes: StrokeRecord[],
  entry: CopybookEntry,
  size = SIM_GRID,
): ScoringResult {
  const refMask = rasterizePathsToMask(entry.paths, size);
  const { mask: practiceMask } = rasterizeStrokesToMask(strokes, size);
  const refDist = edt(refMask, size);
  const pracDist = edt(practiceMask, size);

  // 位置分：练习覆盖点到参考的平均距离 + 参考覆盖点到练习的距离（对称）
  let pSum = 0;
  let pCnt = 0;
  let rSum = 0;
  let rCnt = 0;
  for (let i = 0; i < size * size; i++) {
    if (practiceMask[i]) {
      pSum += refDist[i];
      pCnt++;
    }
    if (refMask[i]) {
      rSum += pracDist[i];
      rCnt++;
    }
  }
  const meanDist = (pSum / Math.max(1, pCnt) + rSum / Math.max(1, rCnt)) / 2;
  const positionScore = clamp100(100 - (meanDist / (size * 0.12)) * 100);

  // 覆盖分：IoU 映射到 0..100
  const coverageScore = clamp100(iou(refMask, practiceMask) * 100 * 1.25);

  // 粗细分：练习平均宽度 vs 参考平均宽度的相对偏差
  let wSum = 0;
  let wCnt = 0;
  for (const st of strokes) {
    const g = buildStrokeGeometry(st.samples, st.params);
    for (const vv of g.vertices) {
      wSum += vv.width;
      wCnt++;
    }
  }
  const pracMeanWidth = wSum / Math.max(1, wCnt);
  const refW = referenceWidth(entry, size);
  const widthScore = clamp100(100 - Math.abs(pracMeanWidth - refW) / Math.max(1, refW) * 100);

  // 笔数分
  const diff = Math.abs(strokes.length - entry.strokeCount);
  const strokeCountScore = clamp100(100 - (diff / entry.strokeCount) * 100);

  const total = Math.round(
    positionScore * 0.4 + widthScore * 0.2 + coverageScore * 0.25 + strokeCountScore * 0.15,
  );

  const heatmap = buildHeatmap(refMask, practiceMask, refDist, pracDist, size);
  return {
    breakdown: {
      total,
      position: Math.round(positionScore),
      width: Math.round(widthScore),
      coverage: Math.round(coverageScore),
      strokeCount: Math.round(strokeCountScore),
    },
    heatmap,
    size,
  };
}

function clamp100(v: number): number {
  return Math.max(0, Math.min(100, v));
}

/** 热力图：绿=重合，红=练习多出/错位，蓝=字帖有而练习缺 */
function buildHeatmap(
  ref: Uint8Array,
  prac: Uint8Array,
  refDist: Float32Array,
  pracDist: Float32Array,
  size: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    if (ref[i] && prac[i]) {
      out[o] = 46;
      out[o + 1] = 160;
      out[o + 2] = 67;
      out[o + 3] = 200;
    } else if (prac[i]) {
      const a = Math.min(1, refDist[i] / (size * 0.08));
      out[o] = 220;
      out[o + 1] = 70 + (1 - a) * 90;
      out[o + 2] = 60;
      out[o + 3] = 180;
    } else if (ref[i]) {
      const a = Math.min(1, pracDist[i] / (size * 0.08));
      out[o] = 60;
      out[o + 1] = 110;
      out[o + 2] = 220 - (1 - a) * 60;
      out[o + 3] = 150 + (1 - a) * 60;
    } else {
      out[o + 3] = 0;
    }
  }
  return out;
}

/** 把 RGBA 字节转 dataURL（heatmap 存储用） */
export function rgbaToDataURL(rgba: Uint8ClampedArray, size: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(rgba, size, size), 0, 0);
  return canvas.toDataURL('image/png');
}

export function progressSeries(scores: Array<{ createdAt: number; score: ScoreBreakdown }>): Array<{
  at: number;
  total: number;
  position: number;
  width: number;
  coverage: number;
}> {
  return scores.map((s) => ({
    at: s.createdAt,
    total: s.score.total,
    position: s.score.position,
    width: s.score.width,
    coverage: s.score.coverage,
  }));
}

export type { WritingParams };
