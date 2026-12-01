/**
 * 字帖 SVG path 渲染工具：把 1024 网格 path 画到任意 2D 上下文。
 * 也用于笔顺编号、叠加比对参考层。
 */
import type { CopybookEntry } from '../core/types';

export interface DrawOptions {
  stroke?: string;
  fill?: string;
  width?: number;
  /** 只画指定笔画索引（笔顺演示用），null 画全部 */
  onlyStrokes?: number[] | null;
  opacity?: number;
}

export function drawEntryPaths(
  ctx: CanvasRenderingContext2D,
  entry: CopybookEntry,
  size: number,
  opts: DrawOptions = {},
): void {
  const scale = size / 1024;
  const only = opts.onlyStrokes ? new Set(opts.onlyStrokes) : null;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.globalAlpha = opts.opacity ?? 1;
  entry.paths.forEach((d, i) => {
    if (only && !only.has(i)) return;
    const p = new Path2D(d);
    if (opts.fill !== undefined) {
      ctx.fillStyle = opts.fill;
      ctx.fill(p);
    }
    if (opts.stroke !== undefined) {
      ctx.strokeStyle = opts.stroke;
      ctx.lineWidth = (opts.width ?? 4) / scale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(p);
    }
  });
  ctx.restore();
}

/** 笔顺编号：标在每笔中线起点 */
export function drawStrokeOrder(
  ctx: CanvasRenderingContext2D,
  entry: CopybookEntry,
  size: number,
  color = '#9a3b2e',
): void {
  const scale = size / 1024;
  ctx.save();
  ctx.font = `600 ${44 * scale}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  entry.medians.forEach((med, i) => {
    const [x, y] = med[0];
    ctx.fillStyle = '#fbf8f1';
    ctx.beginPath();
    ctx.arc(x * scale, y * scale, 20 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.fillText(String(i + 1), x * scale, y * scale + 1);
  });
  ctx.restore();
}

/** 字帖中线（参考运笔路线） */
export function drawMedians(
  ctx: CanvasRenderingContext2D,
  entry: CopybookEntry,
  size: number,
  color = 'rgba(154,59,46,0.55)',
): void {
  const scale = size / 1024;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([8, 6]);
  ctx.lineCap = 'round';
  for (const med of entry.medians) {
    ctx.beginPath();
    med.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(x * scale, y * scale);
      else ctx.lineTo(x * scale, y * scale);
    });
    ctx.stroke();
  }
  ctx.restore();
}
