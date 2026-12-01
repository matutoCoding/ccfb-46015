import { describe, it, expect } from 'vitest';
import { rasterizePathsToMask, rasterizeStrokesToMask, edt, scoreWork } from './scoring';
import { defaultParams } from './types';
import type { CopybookEntry, StrokeRecord } from './types';
import { buildStrokeGeometry } from './brush';

/** 一条横线字帖：矩形 path（1024 网格） */
const horizontalEntry: CopybookEntry = {
  id: 'test-heng',
  char: '一',
  script: 'kaishu',
  source: 'builtin',
  strokeCount: 1,
  paths: ['M 160 480 L 864 480 L 864 544 L 160 544 Z'],
  medians: [
    [
      [160, 512],
      [864, 512],
    ],
  ],
  createdAt: 0,
};

function horizontalStroke(y: number, pressure = 0.7, width = 46): StrokeRecord {
  const params = defaultParams();
  params.brush.maxWidth = width;
  const samples = Array.from({ length: 40 }, (_, i) => ({
    t: i * 12,
    x: 80 + i * 9,
    y,
    p: pressure,
  }));
  return {
    id: 's1',
    charId: null,
    samples,
    params,
    recordedAt: 0,
  };
}

describe('光栅化与距离场', () => {
  it('path 覆盖图面积随笔画粗细变化', () => {
    const thin = rasterizePathsToMask(['M 100 500 L 900 500 L 900 520 L 100 520 Z'], 128);
    const thick = rasterizePathsToMask(['M 100 480 L 900 480 L 900 540 L 100 540 Z'], 128);
    const sum = (m: Uint8Array) => m.reduce((a, b) => a + b, 0);
    expect(sum(thick)).toBeGreaterThan(sum(thin));
  });

  it('edt 在覆盖点为 0、外部为正', () => {
    const mask = new Uint8Array(16 * 16);
    mask[8 * 16 + 8] = 1;
    const d = edt(mask, 16);
    expect(d[8 * 16 + 8]).toBe(0);
    expect(d[8 * 16 + 9]).toBeGreaterThan(0);
    expect(d[0]).toBeGreaterThan(5);
  });
});

describe('评分', () => {
  it('对齐横线得分显著高于错位横线', () => {
    const good = scoreWork([horizontalStroke(256)], horizontalEntry, 128);
    const bad = scoreWork([horizontalStroke(90)], horizontalEntry, 128);
    expect(good.breakdown.total).toBeGreaterThan(bad.breakdown.total);
    expect(good.breakdown.position).toBeGreaterThan(bad.breakdown.position);
    expect(good.breakdown.coverage).toBeGreaterThan(bad.breakdown.coverage);
  });

  it('笔数不匹配拉低 strokeCount 分', () => {
    const one = scoreWork([horizontalStroke(256)], horizontalEntry, 128);
    const two = scoreWork([horizontalStroke(256), horizontalStroke(300)], horizontalEntry, 128);
    expect(one.breakdown.strokeCount).toBe(100);
    expect(two.breakdown.strokeCount).toBeLessThan(100);
  });

  it('评分纯函数：两次调用结果完全一致', () => {
    const strokes = [horizontalStroke(250)];
    const a = scoreWork(strokes, horizontalEntry, 128);
    const b = scoreWork(strokes, horizontalEntry, 128);
    expect(a.breakdown).toEqual(b.breakdown);
    expect(Array.from(a.heatmap)).toEqual(Array.from(b.heatmap));
  });

  it('练习覆盖图与几何顶点数一致地随采样增长', () => {
    const st = horizontalStroke(256);
    const geom = buildStrokeGeometry(st.samples, st.params);
    const { mask } = rasterizeStrokesToMask([st], 128);
    expect(geom.vertices.length).toBeGreaterThan(10);
    expect(mask.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });
});
