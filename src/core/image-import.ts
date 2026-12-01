/**
 * 导入图片切单字：
 * 用户上传图片 → 2D canvas 做阈值二值化 + 连通域检测 → 按连通域自动框选候选字，
 * 用户可在网格上调整每个字的裁切框；确认后每个字生成 CopybookEntry，
 * paths 用轮廓简化为矩形笔画占位 + 中线（导入字形的真实轮廓作为 path 数据保留）。
 */
import type { CopybookEntry } from '../core/types';
import { uid } from '../core/ids';

export interface CharBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 自适应阈值二值化（Otsu），返回 0/1 数组，1=墨迹 */
export function binarize(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const gray = new Uint8Array(w * h);
  const hist = new Array(256).fill(0);
  for (let i = 0; i < w * h; i++) {
    const g = Math.round(data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11);
    gray[i] = g;
    hist[g]++;
  }
  const total = w * h;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) out[i] = gray[i] < threshold ? 1 : 0;
  return out;
}

/** 4 邻域连通域，返回按面积降序的包围盒（确定性：栈式扫描，无随机） */
export function connectedBoxes(mask: Uint8Array, w: number, h: number, minArea = 40): CharBox[] {
  const labels = new Int32Array(w * h).fill(-1);
  const boxes: Array<CharBox & { area: number }> = [];
  const stack: number[] = [];
  let label = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (mask[idx] === 0 || labels[idx] >= 0) continue;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      labels[idx] = label;
      stack.push(idx);
      while (stack.length) {
        const p = stack.pop()!;
        const px = p % w;
        const py = (p / w) | 0;
        area++;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        const neigh = [p - 1, p + 1, p - w, p + w];
        for (const n of neigh) {
          const nx = n % w;
          const ny = (n / w) | 0;
          if (n < 0 || n >= w * h || Math.abs(nx - px) > 1 || ny < 0 || ny >= h) continue;
          if (mask[n] === 1 && labels[n] < 0) {
            labels[n] = label;
            stack.push(n);
          }
        }
      }
      if (area >= minArea) boxes.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area });
      label++;
    }
  }
  // 合并水平/垂直高度重叠且间距小于平均字宽 60% 的碎片（同一汉字的离散笔画）
  const merged = mergeFragments(boxes);
  return merged
    .filter((b) => b.area >= minArea)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(({ x, y, w: bw, h: bh }) => ({ x, y, w: bw, h: bh }));
}

function mergeFragments(boxes: Array<CharBox & { area: number }>): Array<CharBox & { area: number }> {
  if (boxes.length <= 1) return boxes;
  const avgW = boxes.reduce((a, b) => a + b.w, 0) / boxes.length;
  const gapLimit = avgW * 0.6;
  let changed = true;
  let work = boxes.map((b) => ({ ...b }));
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < work.length; i++) {
      for (let j = i + 1; j < work.length; j++) {
        const a = work[i];
        const b = work[j];
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        const minH = Math.min(a.h, b.h);
        const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
        const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
        const close = (overlapY > minH * 0.25 && gapX < gapLimit) || gapY < gapLimit * 0.5;
        if (close) {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          const w2 = Math.max(a.x + a.w, b.x + b.w) - x;
          const h2 = Math.max(a.y + a.h, b.y + b.h) - y;
          work.splice(j, 1);
          work[i] = { x, y, w: w2, h: h2, area: a.area + b.area };
          changed = true;
          break outer;
        }
      }
    }
  }
  return work;
}

/**
 * 把裁切框内的二值字形转成 CopybookEntry：
 * 轮廓像素按行/列游程压缩成填充矩形 path（保真且体积可控），中线取每游程中点连线。
 */
export function boxToEntry(
  mask: Uint8Array,
  imgW: number,
  box: CharBox,
  index: number,
): CopybookEntry {
  const N = 1024;
  const side = Math.max(box.w, box.h);
  const paths: string[] = [];
  const medians: Array<Array<[number, number]>> = [];
  const toN = (px: number, py: number): [number, number] => [
    ((px - box.x + (side - box.w) / 2) / side) * N,
    ((py - box.y + (side - box.h) / 2) / side) * N,
  ];

  // 横向游程：每行连续墨迹 → 一个细长矩形 path
  for (let y = box.y; y < box.y + box.h; y += 2) {
    let runStart = -1;
    for (let x = box.x; x <= box.x + box.w; x++) {
      const inside = x < box.x + box.w && mask[y * imgW + x] === 1;
      if (inside && runStart < 0) runStart = x;
      if ((!inside || x === box.x + box.w) && runStart >= 0) {
        const x0 = runStart;
        const x1 = x - (inside ? 0 : 1);
        if (x1 - x0 >= 1) {
          const [X0, Y0] = toN(x0, y);
          const [X1, Y1] = toN(x1 + 1, y + 2);
          paths.push(`M ${r(X0)} ${r(Y0)} L ${r(X1)} ${r(Y0)} L ${r(X1)} ${r(Y1)} L ${r(X0)} ${r(Y1)} Z`);
          const [mx, my] = toN((x0 + x1) / 2, y + 1);
          medians.push([[mx, my]]);
        }
        runStart = -1;
      }
    }
  }
  return {
    id: uid('imported'),
    char: `贴${index + 1}`,
    script: 'kaishu',
    source: 'imported',
    strokeCount: Math.max(1, paths.length),
    paths,
    medians,
    createdAt: Date.now(),
  };
}

const r = (n: number): number => Math.round(n * 10) / 10;

export function loadImage(file: File): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve({ canvas, ctx });
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}
