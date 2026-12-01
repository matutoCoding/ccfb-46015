/**
 * 全局领域模型。
 * 坐标系：宣纸模拟网格固定为 N×N（见 SIM_GRID），所有采样点、几何顶点均在此空间。
 * 确定性铁律：任何参与模拟的函数不得读取墙钟、Math.random() 或浮点遍历顺序不确定的结构。
 */

export const SIM_GRID = 512;
export const EXPORT_GRID = 1024;

/** 指针原始采样：录制层只存这些 + 参数快照 */
export interface PointerSample {
  /** 相对落笔的毫秒时间戳，仅用于回放节奏，不参与几何/墨色计算 */
  t: number;
  x: number;
  y: number;
  /** 归一化压力 0..1，鼠标无压感时由系统给 0.5 */
  p: number;
}

export interface BrushSettings {
  /** 笔毛长度 10..60（相对单位），越长回弹越慢、弯转幅度越大 */
  hairLength: number;
  /** 满压最大笔锋宽度（网格单位） */
  maxWidth: number;
  /** 弹性 0..1，越高笔毫回弹越快（弹簧刚度） */
  elasticity: number;
  /** 笔锋收尖程度 0..1 */
  tipTaper: number;
}

export interface InkSettings {
  /** 初始含墨量 0..1 */
  inkLoad: number;
  /** 墨汁黏度 0..1，高黏度流动慢、耗墨慢 */
  viscosity: number;
  /** 墨色浓度 0..1 */
  density: number;
}

export type PaperType = 'raw' | 'sized';

export interface PaperSettings {
  type: PaperType;
  /** 纸面粗糙度 0..1，影响纤维噪声幅度 */
  roughness: number;
  /** 矾障（熟宣施胶度）0..1，越高渗化越弱 */
  sizing: number;
  /** 纤维纹理缩放 */
  fiberScale: number;
  /** 纸纹种子（整数），同种子同纹理 */
  seed: number;
}

export interface WritingParams {
  brush: BrushSettings;
  ink: InkSettings;
  paper: PaperSettings;
  /** 模拟网格边长，写入快照，回放/导出据此重建引擎 */
  gridSize: number;
}

/** 固定子步长产出的笔锋脊线顶点 */
export interface RibbonVertex {
  x: number;
  y: number;
  /** 该点全宽（网格单位） */
  width: number;
  /** 此时笔中余墨 0..1 */
  ink: number;
  /** 瞬时速度（网格单位/毫秒） */
  speed: number;
  /** 该点压力，调试/着色用 */
  pressure: number;
}

/** 起笔/行笔/收笔在脊线顶点数组中的区间（左闭右开） */
export interface StrokePhase {
  kind: 'start' | 'middle' | 'end';
  begin: number;
  end: number;
}

export interface StrokeGeometry {
  vertices: RibbonVertex[];
  phases: StrokePhase[];
  totalLength: number;
}

export interface StrokeRecord {
  id: string;
  /** 所属单字（可选，自由练习为空） */
  charId: string | null;
  samples: PointerSample[];
  /** 落笔时的笔墨纸参数快照，保证回放不依赖全局设置 */
  params: WritingParams;
  /** 仅用于展示排序，绝不参与模拟 */
  recordedAt: number;
}

export interface ScoreBreakdown {
  /** 综合分 0..100 */
  total: number;
  /** 位置（脊线距离） */
  position: number;
  /** 粗细（宽度分布差异） */
  width: number;
  /** 覆盖（IoU） */
  coverage: number;
  /** 笔数匹配 */
  strokeCount: number;
}

export interface ScoreRecord {
  id: string;
  workId: string;
  charId: string | null;
  score: ScoreBreakdown;
  /** 差异热力图（dataURL），可空 */
  heatmap?: string;
  createdAt: number;
}

export interface WorkRecord {
  id: string;
  title: string;
  charId: string | null;
  copybookId: string | null;
  script: 'kaishu' | 'xingshu' | 'free';
  strokes: StrokeRecord[];
  scores: ScoreRecord[];
  /** 缩略图 dataURL */
  thumbnail: string;
  createdAt: number;
  updatedAt: number;
}

/** 字帖条目：paths 为 1024 网格内的 SVG path 数据 */
export interface CopybookEntry {
  id: string;
  char: string;
  script: 'kaishu' | 'xingshu';
  source: 'builtin' | 'imported';
  /** 笔画数 */
  strokeCount: number;
  /** 每笔一条 SVG path（含 M/L/C/Q/Z），坐标系 0..1024 */
  paths: string[];
  /** 每笔中线（用于笔顺编号定位），1024 网格 */
  medians: Array<Array<[number, number]>>;
  createdAt: number;
}

export const DEFAULT_BRUSH: BrushSettings = {
  hairLength: 32,
  maxWidth: 46,
  elasticity: 0.55,
  tipTaper: 0.7,
};

export const DEFAULT_INK: InkSettings = {
  inkLoad: 0.9,
  viscosity: 0.45,
  density: 0.85,
};

export const DEFAULT_PAPER: PaperSettings = {
  type: 'raw',
  roughness: 0.55,
  sizing: 0.12,
  fiberScale: 1.0,
  seed: 20261202,
};

export function defaultParams(gridSize: number = SIM_GRID): WritingParams {
  return {
    brush: { ...DEFAULT_BRUSH },
    ink: { ...DEFAULT_INK },
    paper: { ...DEFAULT_PAPER },
    gridSize,
  };
}
