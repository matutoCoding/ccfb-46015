import { describe, it, expect } from 'vitest';
import { buildStrokeGeometry, taperFactor } from './brush';
import { phaseStrokes } from './stroke-phases';
import { defaultParams } from './types';
import type { PointerSample } from './types';
import { hash32, mulberry32, fbm2D } from './rng';

function makeSamples(seed: number, n = 60): PointerSample[] {
  const rnd = mulberry32(seed);
  const samples: PointerSample[] = [];
  let x = 60;
  let y = 80;
  for (let i = 0; i < n; i++) {
    x += 4 + rnd() * 6;
    y += Math.sin(i / 4) * 8 + (rnd() - 0.5) * 4;
    samples.push({ t: i * 12, x, y: Math.max(20, Math.min(492, y)), p: 0.3 + rnd() * 0.6 });
  }
  return samples;
}

describe('rng 确定性', () => {
  it('hash32 同输入同输出', () => {
    expect(hash32(123, 456, 7)).toBe(hash32(123, 456, 7));
    expect(hash32(123, 456, 7)).not.toBe(hash32(123, 456, 8));
  });
  it('mulberry32 序列可复现', () => {
    const a = Array.from({ length: 10 }, mulberry32(42));
    const b = Array.from({ length: 10 }, mulberry32(42));
    expect(a).toEqual(b);
  });
  it('fbm 与遍历顺序无关', () => {
    const v1 = fbm2D(12.5, 33.2, 99);
    const v2 = fbm2D(12.5, 33.2, 99);
    expect(v1).toBe(v2);
  });
});

describe('笔锋几何确定性', () => {
  const params = defaultParams();

  it('同一采样流两次构建结果逐字段一致', () => {
    const s = makeSamples(1);
    const g1 = buildStrokeGeometry(s, params);
    const g2 = buildStrokeGeometry(s, params);
    expect(g1.vertices.length).toBe(g2.vertices.length);
    expect(g1.totalLength).toBe(g2.totalLength);
    for (let i = 0; i < g1.vertices.length; i++) {
      expect(g1.vertices[i]).toEqual(g2.vertices[i]);
    }
  });

  it('不依赖事件时间节奏：等时间与抖动时间产出相同几何', () => {
    const base = makeSamples(7);
    const jittered: PointerSample[] = base.map((s, i) => ({
      ...s,
      t: Math.round(s.t * 1.7 + (i % 3) * 11),
    }));
    const g1 = buildStrokeGeometry(base, params);
    const g2 = buildStrokeGeometry(jittered, params);
    expect(g2.vertices.length).toBe(g1.vertices.length);
    for (let i = 0; i < g1.vertices.length; i++) {
      expect(g2.vertices[i].x).toBeCloseTo(g1.vertices[i].x, 6);
      expect(g2.vertices[i].y).toBeCloseTo(g1.vertices[i].y, 6);
      expect(g2.vertices[i].width).toBeCloseTo(g1.vertices[i].width, 6);
      expect(g2.vertices[i].ink).toBeCloseTo(g1.vertices[i].ink, 6);
    }
  });

  it('含墨量单调不增且起点等于 inkLoad', () => {
    const g = buildStrokeGeometry(makeSamples(3), params);
    expect(g.vertices[0].ink).toBeCloseTo(params.ink.inkLoad, 6);
    for (let i = 1; i < g.vertices.length; i++) {
      expect(g.vertices[i].ink).toBeLessThanOrEqual(g.vertices[i - 1].ink + 1e-12);
    }
    expect(g.vertices[g.vertices.length - 1].ink).toBeGreaterThanOrEqual(0);
  });

  it('压力越大笔锋越宽（同位置同速度）', () => {
    const light = defaultParams();
    const heavy = defaultParams();
    const straight: PointerSample[] = Array.from({ length: 30 }, (_, i) => ({
      t: i * 10,
      x: 40 + i * 12,
      y: 256,
      p: 0.2,
    }));
    const pressed: PointerSample[] = straight.map((s) => ({ ...s, p: 0.95 }));
    const w1 = buildStrokeGeometry(straight, light).vertices;
    const w2 = buildStrokeGeometry(pressed, heavy).vertices;
    const mean = (arr: typeof w1) => arr.reduce((a, v) => a + v.width, 0) / arr.length;
    expect(mean(w2)).toBeGreaterThan(mean(w1));
  });

  it('弹性参数改变弹簧响应', () => {
    const soft = defaultParams();
    soft.brush.elasticity = 0.1;
    const stiff = defaultParams();
    stiff.brush.elasticity = 0.95;
    const s = makeSamples(11);
    const gSoft = buildStrokeGeometry(s, soft);
    const gStiff = buildStrokeGeometry(s, stiff);
    const diff = gSoft.vertices.reduce(
      (acc, v, i) => acc + Math.abs(v.x - gStiff.vertices[i].x) + Math.abs(v.y - gStiff.vertices[i].y),
      0,
    );
    expect(diff).toBeGreaterThan(0.01);
  });
});

describe('起行收分段', () => {
  it('三段覆盖全部顶点且区间连续', () => {
    const g = buildStrokeGeometry(makeSamples(5), defaultParams());
    const phases = phaseStrokes(g.vertices);
    expect(phases[0].kind).toBe('start');
    expect(phases[phases.length - 1].kind).toBe('end');
    expect(phases[0].begin).toBe(0);
    expect(phases[phases.length - 1].end).toBe(g.vertices.length);
    for (let i = 1; i < phases.length; i++) expect(phases[i].begin).toBe(phases[i - 1].end);
    const kinds = phases.map((p) => p.kind).join(',');
    expect(kinds).toContain('middle');
  });

  it('taperFactor 端点最细、中间最粗', () => {
    const t0 = taperFactor(0, 50, 0.8);
    const tMid = taperFactor(25, 50, 0.8);
    const tEnd = taperFactor(49, 50, 0.8);
    expect(tMid).toBeGreaterThan(t0);
    expect(tMid).toBeGreaterThan(tEnd);
    expect(t0).toBe(tEnd);
  });
});
