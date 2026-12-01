/**
 * 输入控制器：把 Pointer Events 压成确定性采样流。
 *
 * 延迟口径（页面 HUD 显示）：
 *   事件时间戳 → 引擎完成本批 deposit 的 performance.now() 差值。
 * 采样只记录 event.timeStamp（相对时间基准），几何不读墙钟，所以测量本身不污染回放。
 *
 * 鼠标无压感时压力给 0.5；数位板/触屏取原生 pressure，离开板的悬停事件不采样。
 */
import type { PointerSample } from './types';
import { SIM_GRID } from './types';

export interface InputLatencySample {
  eventToPaintMs: number;
  at: number;
}

export interface InputControllerOptions {
  gridSize?: number;
  /** 鼠标模式的模拟压力 */
  mousePressure?: number;
  onSamples?: (stroke: PointerSample[], incremental: PointerSample[]) => void;
  /** 每批采样交引擎后的回调，参数为本批测得的端到端延迟 */
  onLatency?: (sample: InputLatencySample) => void;
  onStrokeEnd?: (stroke: PointerSample[]) => void;
}

export class InputController {
  private el: HTMLElement;
  private opts: Required<Pick<InputControllerOptions, 'gridSize' | 'mousePressure'>> & InputControllerOptions;
  private active = false;
  private stroke: PointerSample[] = [];
  private t0 = 0;
  private pointerId: number | null = null;
  private rect: DOMRect | null = null;

  constructor(el: HTMLElement, options: InputControllerOptions = {}) {
    this.el = el;
    this.opts = {
      gridSize: options.gridSize ?? SIM_GRID,
      mousePressure: options.mousePressure ?? 0.5,
      ...options,
    };
    this.onDown = this.onDown.bind(this);
    this.onMove = this.onMove.bind(this);
    this.onUp = this.onUp.bind(this);
  }

  attach(): void {
    this.el.addEventListener('pointerdown', this.onDown);
    this.el.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    this.el.addEventListener('pointercancel', this.onUp);
  }

  detach(): void {
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onUp);
  }

  private toGrid(e: PointerEvent): { x: number; y: number } {
    if (!this.rect) this.rect = this.el.getBoundingClientRect();
    const x = ((e.clientX - this.rect.left) / this.rect.width) * this.opts.gridSize;
    const y = ((e.clientY - this.rect.top) / this.rect.height) * this.opts.gridSize;
    return { x, y };
  }

  private pressureOf(e: PointerEvent): number {
    if (e.pointerType === 'mouse') return this.opts.mousePressure;
    // 数位板接触时 pressure ∈ (0,1]；部分浏览器按下首帧给 0.5
    return e.pressure > 0 ? e.pressure : this.opts.mousePressure;
  }

  private onDown(e: PointerEvent): void {
    if (this.active) return;
    this.rect = this.el.getBoundingClientRect();
    this.active = true;
    this.pointerId = e.pointerId;
    this.el.setPointerCapture?.(e.pointerId);
    this.t0 = e.timeStamp;
    const { x, y } = this.toGrid(e);
    this.stroke = [{ t: 0, x, y, p: this.pressureOf(e) }];
    this.emit(e, true);
  }

  private onMove(e: PointerEvent): void {
    if (!this.active || e.pointerId !== this.pointerId) return;
    if (e.pointerType !== 'mouse' && e.pressure === 0) return; // 悬停
    const { x, y } = this.toGrid(e);
    const last = this.stroke[this.stroke.length - 1];
    // 去重：同坐标不入库（时间戳仍不同，但几何只看弧长）
    if (last && Math.hypot(x - last.x, y - last.y) < 0.25 && e.pressure === last.p) return;
    const sample: PointerSample = { t: Math.round(e.timeStamp - this.t0), x, y, p: this.pressureOf(e) };
    this.stroke.push(sample);
    this.emit(e, false);
  }

  private onUp(e: PointerEvent): void {
    if (!this.active || (e.pointerId !== this.pointerId && e.type !== 'pointercancel')) return;
    this.active = false;
    this.pointerId = null;
    const finalStroke = this.stroke;
    this.stroke = [];
    this.opts.onStrokeEnd?.(finalStroke);
  }

  private emit(e: PointerEvent, isStart: boolean): void {
    const startPerf = performance.now();
    const batch = isStart ? this.stroke.slice() : [this.stroke[this.stroke.length - 1]];
    this.opts.onSamples?.(this.stroke, batch);
    const latency = performance.now() - startPerf;
    this.opts.onLatency?.({ eventToPaintMs: latency, at: e.timeStamp });
  }

  get isActive(): boolean {
    return this.active;
  }
}
