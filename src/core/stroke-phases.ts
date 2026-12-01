/**
 * 起笔 / 行笔 / 收笔自动分段。
 * 规则（基于脊线弧长与速度，纯几何）：
 * - 起笔：开头一段，直到方向稳定且速度离开启动低速区
 * - 收笔：末尾一段，从速度明显放缓或末段 12% 弧长处开始
 * - 其余为行笔
 */
import type { RibbonVertex, StrokePhase } from './types';

export const PHASE_KIND = {
  Start: 'start',
  Middle: 'middle',
  End: 'end',
} as const;

export function phaseStrokes(verts: RibbonVertex[]): StrokePhase[] {
  const n = verts.length;
  if (n === 0) return [];
  if (n <= 3) return [{ kind: 'start', begin: 0, end: n }];

  const speeds: number[] = [];
  let total = 0;
  const cum: number[] = [0];
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(verts[i].x - verts[i - 1].x, verts[i].y - verts[i - 1].y);
    total += d;
    cum.push(total);
    speeds.push(verts[i].speed);
  }
  const avgSpeed = speeds.reduce((a, b) => a + b, 0) / Math.max(1, speeds.length);

  // 起笔结束点：首个速度达到均值 55% 的位置，且至少 2 个顶点、至多 18% 弧长
  let startEnd = Math.max(2, Math.floor(n * 0.18));
  for (let i = 2; i < n; i++) {
    if (verts[i].speed >= avgSpeed * 0.55 && cum[i] >= total * 0.03) {
      startEnd = i;
      break;
    }
  }
  startEnd = Math.min(startEnd, Math.floor(n * 0.3));

  // 收笔起点：末段速度跌破均值 60% 的最早位置，兜底 88% 弧长
  let endBegin = Math.floor(n * 0.88);
  for (let i = n - 2; i > startEnd + 2; i--) {
    if (verts[i].speed < avgSpeed * 0.6) {
      endBegin = i;
    } else {
      break;
    }
  }
  endBegin = Math.max(endBegin, startEnd + 2);

  const phases: StrokePhase[] = [{ kind: 'start', begin: 0, end: startEnd }];
  if (endBegin > startEnd) {
    phases.push({ kind: 'middle', begin: startEnd, end: endBegin });
  }
  phases.push({ kind: 'end', begin: endBegin, end: n });
  return phases;
}

export function phaseAt(phases: StrokePhase[], vertexIndex: number): StrokePhase['kind'] {
  for (const ph of phases) {
    if (vertexIndex >= ph.begin && vertexIndex < ph.end) return ph.kind;
  }
  return phases[phases.length - 1]?.kind ?? 'middle';
}
