/**
 * 浏览器内 GL 确定性与延迟测试台（由 Playwright 驱动）。
 * 结果写入 window.__RESULT 与页面 #out。
 */
import { InkEngine } from '../src/gl/InkEngine';
import { defaultParams, SIM_GRID, type PointerSample, type WritingParams } from '../src/core/types';

function makeCurve(seed: number, n: number): PointerSample[] {
  let h = seed * 9301 + 49297;
  const rnd = () => {
    h = (h * 9301 + 49297) % 233280;
    return h / 233280;
  };
  const out: PointerSample[] = [];
  let x = 60;
  let y = 90;
  for (let i = 0; i < n; i++) {
    x += 3.5 + rnd() * 5;
    y += Math.sin(i / 3.2) * 7 + (rnd() - 0.5) * 3.5;
    out.push({ t: i * 11, x, y: Math.max(30, Math.min(SIM_GRID - 30, y)), p: 0.25 + rnd() * 0.7 });
  }
  return out;
}

function makeStrokeSet(): Array<{ samples: PointerSample[]; params: WritingParams }> {
  const p1 = defaultParams();
  const p2 = defaultParams();
  p2.paper.type = 'sized';
  p2.paper.sizing = 0.7;
  const p3 = defaultParams();
  p3.ink.inkLoad = 0.28; // 低含墨 → 飞白
  p3.brush.hairLength = 48;
  return [
    { samples: makeCurve(7, 80), params: p1 },
    { samples: makeCurve(21, 64), params: p2 },
    { samples: makeCurve(42, 96), params: p3 },
  ];
}

/** 模拟书写页的实时增量路径，测量单事件处理耗时 */
function measureLatency(strokes: Array<{ samples: PointerSample[]; params: WritingParams }>): number[] {
  const canvas = document.createElement('canvas');
  const engine = new InkEngine(canvas, SIM_GRID);
  const costs: number[] = [];
  engine.clearInk();
  for (const st of strokes) {
    let prev = 0;
    const live: PointerSample[] = [];
    for (const s of st.samples) {
      live.push(s);
      const t0 = performance.now();
      const quads = InkEngine.quadsOf(live, st.params);
      if (quads.length > prev) {
        engine.renderQuads(quads, st.params, { fromIndex: prev, flush: false });
      }
      prev = quads.length;
      costs.push(performance.now() - t0);
    }
    engine.flush();
    engine.composite();
  }
  engine.gl.getExtension('WEBGL_lose_context')?.loseContext();
  return costs;
}

function percentile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

function meanDiff(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

async function main(): Promise<void> {
  const strokes = makeStrokeSet();
  const result: Record<string, unknown> = { ok: true };

  // 1. 同引擎自检（两次整笔 + 流式 vs 整笔）
  const engine = new InkEngine(document.getElementById('c') as HTMLCanvasElement, SIM_GRID);
  const dbg = engine.gl.getExtension('WEBGL_debug_renderer_info');
  result.renderer = dbg ? engine.gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown';
  const report = engine.verifyDeterminism(strokes);
  result.selfCheck = report;
  if (!report.identical || !report.streamEqualsFull) result.ok = false;

  // 2. 跨引擎一致性：另起一个全新引擎渲染同一组数据
  const canvas2 = document.createElement('canvas');
  const engine2 = new InkEngine(canvas2, SIM_GRID);
  engine2.clearInk();
  for (const st of strokes) engine2.depositStroke(st.samples, st.params);
  const snapA = engine.snapshot();
  const snapB = engine2.snapshot();
  let crossDiff = 0;
  for (let i = 0; i < snapA.length; i++) if (snapA[i] !== snapB[i]) crossDiff++;
  result.crossEngineDiffBytes = crossDiff;
  if (crossDiff !== 0) result.ok = false;

  // 3. 生宣 vs 熟宣必须产生可感知的不同画面
  const rawParams = defaultParams();
  const sizedParams = defaultParams();
  sizedParams.paper.type = 'sized';
  sizedParams.paper.sizing = 0.75;
  engine.clearInk();
  engine.depositStroke(strokes[0].samples, rawParams);
  const rawSnap = engine.snapshot();
  engine.clearInk();
  engine.depositStroke(strokes[0].samples, sizedParams);
  const sizedSnap = engine.snapshot();
  result.rawVsSizedMeanDiff = meanDiff(rawSnap, sizedSnap);
  if (result.rawVsSizedMeanDiff < 0.2) result.ok = false;

  // 4. 高含墨 vs 低含墨不同（飞白可见）
  const lowInk = defaultParams();
  lowInk.ink.inkLoad = 0.2;
  const highInk = defaultParams();
  highInk.ink.inkLoad = 1;
  engine.clearInk();
  engine.depositStroke(strokes[2].samples, highInk);
  const hi = engine.snapshot();
  engine.clearInk();
  engine.depositStroke(strokes[2].samples, lowInk);
  const lo = engine.snapshot();
  result.inkLoadMeanDiff = meanDiff(hi, lo);
  if (result.inkLoadMeanDiff < 0.1) result.ok = false;

  // 5. 实时路径延迟
  const costs = measureLatency(strokes).sort((a, b) => a - b);
  result.latency = {
    p50: percentile(costs, 0.5),
    p95: percentile(costs, 0.95),
    max: costs[costs.length - 1],
    samples: costs.length,
  };

  // 6. 实际有墨着上（非空白）
  const finalSnap = engine.snapshot();
  let nonPaper = 0;
  for (let i = 0; i < finalSnap.length; i += 4) {
    // 纸底色约 (246,241,229)；明显偏离即视为着墨
    if (Math.abs(finalSnap[i] - 246) + Math.abs(finalSnap[i + 1] - 241) + Math.abs(finalSnap[i + 2] - 229) > 60) {
      nonPaper++;
    }
  }
  result.inkedPixels = nonPaper;
  if (nonPaper < 100) result.ok = false;

  const w = window as unknown as { __RESULT?: unknown };
  w.__RESULT = result;
  document.getElementById('out')!.textContent = JSON.stringify(result, null, 2);
}

main().catch((e) => {
  const result = { ok: false, error: String(e?.stack ?? e) };
  (window as unknown as { __RESULT?: unknown }).__RESULT = result;
  document.getElementById('out')!.textContent = JSON.stringify(result, null, 2);
});
