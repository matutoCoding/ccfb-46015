import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import type { BrushSettings, InkSettings, PaperSettings, PointerSample } from '../core/types';
import { SIM_GRID } from '../core/types';
import { InkEngine } from '../gl/InkEngine';
import { toast } from '../components/Toast';

function Slider({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number) => void;
}): JSX.Element {
  return (
    <div className="control-row">
      <label>
        <span>{label}</span>
        <b>
          {value}
          {unit ?? ''}
        </b>
      </label>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function SettingsPage(): JSX.Element {
  const params = useStore((s) => s.params);
  const patch = useStore((s) => s.patchParams);
  const reset = useStore((s) => s.resetParams);
  const savePreset = useStore((s) => s.savePreset);
  const loadPresets = useStore((s) => s.loadPresets);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const [presets, setPresets] = useState<Awaited<ReturnType<typeof loadPresets>>>([]);
  const [presetName, setPresetName] = useState('我的笔意');

  const demoStroke = useMemo<PointerSample[]>(
    () =>
      Array.from({ length: 46 }, (_, i) => {
        const t = i / 45;
        return {
          t: i * 14,
          x: 70 + t * 372,
          y: 256 + Math.sin(t * Math.PI * 1.6) * 90,
          p: 0.35 + Math.sin(t * Math.PI) * 0.55,
        };
      }),
    [],
  );

  useEffect(() => {
    if (!canvasRef.current) return;
    const engine = new InkEngine(canvasRef.current, SIM_GRID);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // 参数变化 → 重画演示笔痕（每次从零渲染，纯确定性展示）
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.clearInk();
    engine.ensurePaper(params);
    engine.depositStroke(demoStroke, params);
  }, [params, demoStroke]);

  async function refreshPresets(): Promise<void> {
    setPresets(await loadPresets());
  }
  useEffect(() => {
    void refreshPresets();
  }, []);

  const b = params.brush;
  const ink = params.ink;
  const paper = params.paper;

  return (
    <div className="layout-2col">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card">
          <h2 className="section-title">
            毛笔 <span className="tag">长度 / 含墨 / 弹性</span>
          </h2>
          <Slider label="笔毛长度" value={b.hairLength} min={10} max={60} step={1} unit=" 单位"
            onChange={(v) => patch({ brush: { hairLength: v } as Partial<BrushSettings> })} />
          <Slider label="满压笔锋宽度" value={b.maxWidth} min={16} max={90} step={1} unit=" 网格"
            onChange={(v) => patch({ brush: { maxWidth: v } as Partial<BrushSettings> })} />
          <Slider label="弹性（回弹刚度）" value={b.elasticity} min={0} max={1} step={0.01}
            onChange={(v) => patch({ brush: { elasticity: v } as Partial<BrushSettings> })} />
          <Slider label="收尖程度" value={b.tipTaper} min={0} max={1} step={0.01}
            onChange={(v) => patch({ brush: { tipTaper: v } as Partial<BrushSettings> })} />
        </div>

        <div className="card">
          <h2 className="section-title">墨</h2>
          <Slider label="含墨量" value={ink.inkLoad} min={0.1} max={1} step={0.01}
            onChange={(v) => patch({ ink: { inkLoad: v } as Partial<InkSettings> })} />
          <Slider label="黏度" value={ink.viscosity} min={0} max={1} step={0.01}
            onChange={(v) => patch({ ink: { viscosity: v } as Partial<InkSettings> })} />
          <Slider label="浓度" value={ink.density} min={0.2} max={1} step={0.01}
            onChange={(v) => patch({ ink: { density: v } as Partial<InkSettings> })} />
        </div>

        <div className="card">
          <h2 className="section-title">宣纸</h2>
          <div className="control-row">
            <label>
              <span>纸性</span>
            </label>
            <div className="btn-row">
              {(['raw', 'sized'] as const).map((t) => (
                <button
                  key={t}
                  className={`btn ${paper.type === t ? 'primary' : ''}`}
                  onClick={() => patch({ paper: { type: t } as Partial<PaperSettings> })}
                >
                  {t === 'raw' ? '生宣（洇墨）' : '熟宣（收敛）'}
                </button>
              ))}
            </div>
          </div>
          <Slider label="粗糙度" value={paper.roughness} min={0} max={1} step={0.01}
            onChange={(v) => patch({ paper: { roughness: v } as Partial<PaperSettings> })} />
          <Slider label="施胶度（矾障）" value={paper.sizing} min={0} max={1} step={0.01}
            onChange={(v) => patch({ paper: { sizing: v } as Partial<PaperSettings> })} />
          <Slider label="纤维纹理缩放" value={paper.fiberScale} min={0.4} max={2.5} step={0.05}
            onChange={(v) => patch({ paper: { fiberScale: v } as Partial<PaperSettings> })} />
          <Slider label="纹理种子" value={paper.seed} min={1} max={999999} step={1}
            onChange={(v) => patch({ paper: { seed: v } as Partial<PaperSettings> })} />
        </div>
      </div>

      <div className="card">
        <h2 className="section-title">实时效果预览（同一演示笔迹，参数即改即渲）</h2>
        <div className="canvas-stage">
          <canvas ref={canvasRef} />
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          生宣渗化范围大、边缘积色；熟宣施胶重，墨痕收敛、飞白更干净。含墨量越低，行笔后半段枯笔越明显。
        </p>
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn" onClick={reset}>
            恢复默认
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              await savePreset(presetName);
              await refreshPresets();
              toast(`预设「${presetName}」已保存`);
            }}
          >
            保存为预设
          </button>
          <input
            type="text"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            style={{ maxWidth: 160 }}
          />
        </div>
        {presets.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <h2 className="section-title">已存预设</h2>
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>纸性</th>
                  <th>笔毛长度</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {presets.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{p.params.paper.type === 'raw' ? '生宣' : '熟宣'}</td>
                    <td>{p.params.brush.hairLength}</td>
                    <td>
                      <button
                        className="btn"
                        onClick={() => {
                          useStore.setState({ params: JSON.parse(JSON.stringify(p.params)) });
                          toast(`已载入预设「${p.name}」`);
                        }}
                      >
                        载入
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
