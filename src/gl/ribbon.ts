/**
 * 把脊线顶点展开为左右缘 ribbon（纯函数，GL/2D 渲染与测试共用）。
 * 输出每个四边形 4 个顶点，属性布局见 ATTR。
 */
import type { RibbonVertex, StrokeGeometry, WritingParams } from '../core/types';
import { taperFactor } from '../core/brush';

export const RIBBON_FLOATS = 7; // x,y,side,along,width,ink,pressure

export interface RibbonQuad {
  /** 4 顶点 × 7 float，顺序：左-1、左-2、右-1、右-2（适配 TRIANGLE_STRIP） */
  data: Float32Array;
}

function normalAt(verts: RibbonVertex[], i: number): [number, number] {
  const a = verts[Math.max(0, i - 1)];
  const b = verts[Math.min(verts.length - 1, i + 1)];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return [0, 0];
  // 左法向
  return [-dy / len, dx / len];
}

/** 逐四边形生成，调用方每画一个 quad 可在其后插入固定次数扩散步 */
export function buildRibbonQuads(geom: StrokeGeometry, params: WritingParams): RibbonQuad[] {
  const verts = geom.vertices;
  const n = verts.length;
  if (n === 0) return [];
  const quads: RibbonQuad[] = [];
  const taper = params.brush.tipTaper;
  let along = 0;

  if (n === 1) {
    const v = verts[0];
    const w = v.width * taperFactor(0, 1, taper);
    const d = new Float32Array(4 * RIBBON_FLOATS);
    putVertex(d, 0, v.x - w / 2, v.y, -1, 0, w, v);
    putVertex(d, 1, v.x + w / 2, v.y, 1, 0, w, v);
    putVertex(d, 2, v.x - w / 2, v.y, -1, 0, w, v);
    putVertex(d, 3, v.x + w / 2, v.y, 1, 0, w, v);
    return [{ data: d }];
  }

  for (let i = 1; i < n; i++) {
    const p0 = verts[i - 1];
    const p1 = verts[i];
    along += Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const [n0x, n0y] = normalAt(verts, i - 1);
    const [n1x, n1y] = normalAt(verts, i);
    const w0 = p0.width * taperFactor(i - 1, n, taper);
    const w1 = p1.width * taperFactor(i, n, taper);
    const d = new Float32Array(4 * RIBBON_FLOATS);
    putVertex(d, 0, p0.x + n0x * w0 / 2, p0.y + n0y * w0 / 2, -1, along - Math.hypot(p1.x - p0.x, p1.y - p0.y), w0, p0);
    putVertex(d, 1, p1.x + n1x * w1 / 2, p1.y + n1y * w1 / 2, -1, along, w1, p1);
    putVertex(d, 2, p0.x - n0x * w0 / 2, p0.y - n0y * w0 / 2, 1, along - Math.hypot(p1.x - p0.x, p1.y - p0.y), w0, p0);
    putVertex(d, 3, p1.x - n1x * w1 / 2, p1.y - n1y * w1 / 2, 1, along, w1, p1);
    quads.push({ data: d });
  }
  return quads;
}

function putVertex(
  d: Float32Array,
  idx: number,
  x: number,
  y: number,
  side: number,
  along: number,
  width: number,
  v: RibbonVertex,
): void {
  const o = idx * RIBBON_FLOATS;
  d[o] = x;
  d[o + 1] = y;
  d[o + 2] = side;
  d[o + 3] = along;
  d[o + 4] = width;
  d[o + 5] = v.ink;
  d[o + 6] = v.pressure;
}
