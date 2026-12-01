/**
 * InkEngine —— WebGL2 水墨模拟引擎。
 *
 * 确定性模型（回放像素级一致的根基）：
 * 1. 几何是采样点的纯函数（core/brush），引擎不接触墙钟；
 * 2. 每段 quad 的处理序列固定：deposit(quad) → DIFF_STEPS_PER_QUAD 次扩散；
 *    一笔结束再固定 STROKE_FLUSH_STEPS 次扩散；
 * 3. 实时书写与回放走完全相同的 renderQuads 调用序列，仅“何时调用”不同；
 * 4. 所有 shader 噪声为整数哈希，纹理格式/混合状态固定，无 time/frame uniform。
 */
import type { PointerSample, WritingParams, PaperType } from '../core/types';
import { defaultParams } from '../core/types';
import { buildStrokeGeometry } from '../core/brush';
import { buildRibbonQuads, RIBBON_FLOATS } from './ribbon';
import {
  PAPER_VS,
  PAPER_FS,
  DEPOSIT_VS,
  DEPOSIT_FS,
  DIFFUSE_FS,
  COMPOSITE_FS,
  CLEAR_FS,
} from './shaders';

const DIFF_STEPS_PER_QUAD = 2;
const STROKE_FLUSH_STEPS = 8;

interface Program {
  program: WebGLProgram;
  attribs: Record<string, number>;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

export interface DeterminismReport {
  identical: boolean;
  diffBytes: number;
  totalBytes: number;
  /** 流式（实时书写路径）与整笔（回放路径）是否一致 */
  streamEqualsFull: boolean;
  textureType: 'rgba16f' | 'rgba8';
}

export class InkEngine {
  readonly gl: WebGL2RenderingContext;
  readonly gridSize: number;
  private canvas: HTMLCanvasElement | OffscreenCanvas;
  private programs: Record<string, Program> = {};
  private paperTex!: WebGLTexture;
  private inkTex: [WebGLTexture, WebGLTexture];
  private inkFbo: [WebGLFramebuffer, WebGLFramebuffer];
  private paperFbo!: WebGLFramebuffer;
  private snapTex!: WebGLTexture;
  private snapFbo!: WebGLFramebuffer;
  private ribbonVbo!: WebGLBuffer;
  private vao!: WebGLVertexArrayObject;
  private fullVao!: WebGLVertexArrayObject;
  private float16: boolean;
  private inkInternalFormat: number;
  private inkType: number;
  private currentParams: WritingParams | null = null;
  private paperKey = '';

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, gridSize: number) {
    this.canvas = canvas;
    this.gridSize = gridSize;
    canvas.width = gridSize;
    canvas.height = gridSize;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    if (gl.isContextLost()) throw new Error('WebGL2 上下文已丢失，请刷新页面重试');
    this.gl = gl;

    const ext = gl.getExtension('EXT_color_buffer_float');
    this.float16 = !!ext;
    if (this.float16) {
      this.inkInternalFormat = gl.RGBA16F;
      this.inkType = gl.HALF_FLOAT;
    } else {
      this.inkInternalFormat = gl.RGBA8;
      this.inkType = gl.UNSIGNED_BYTE;
    }

    this.programs.paper = this.createProgram(PAPER_VS, PAPER_FS, []);
    this.programs.deposit = this.createProgram(DEPOSIT_VS, DEPOSIT_FS, [
      'a_pos',
      'a_side',
      'a_along',
      'a_ink',
      'a_pressure',
    ]);
    this.programs.diffuse = this.createProgram(PAPER_VS, DIFFUSE_FS, []);
    this.programs.composite = this.createProgram(PAPER_VS, COMPOSITE_FS, []);
    this.programs.clear = this.createProgram(PAPER_VS, CLEAR_FS, []);

    this.paperTex = this.createTexture(gridSize, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    this.paperFbo = this.createFbo(this.paperTex);
    this.inkTex = [
      this.createTexture(gridSize, this.inkInternalFormat, gl.RGBA, this.inkType),
      this.createTexture(gridSize, this.inkInternalFormat, gl.RGBA, this.inkType),
    ];
    this.inkFbo = [this.createFbo(this.inkTex[0]), this.createFbo(this.inkTex[1])];
    this.snapTex = this.createTexture(gridSize, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    this.snapFbo = this.createFbo(this.snapTex);

    this.fullVao = gl.createVertexArray()!;
    this.ribbonVbo = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonVbo);
    // 缓冲布局见 ribbon.ts：pos(2), side, along, width, ink, pressure —— width 仅 CPU 侧使用
    const p = this.programs.deposit;
    const stride = RIBBON_FLOATS * 4;
    const names = ['a_pos', 'a_side', 'a_along', 'a_width', 'a_ink', 'a_pressure'];
    const sizes = [2, 1, 1, 1, 1, 1];
    let offset = 0;
    for (let i = 0; i < names.length; i++) {
      const loc = p.attribs[names[i]];
      // a_width 不进 shader，loc 为 undefined/-1：只推进偏移，绝不操作 VAO
      if (loc === undefined || loc < 0) {
        offset += sizes[i] * 4;
        continue;
      }
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, sizes[i], gl.FLOAT, false, stride, offset);
      offset += sizes[i] * 4;
    }
    gl.bindVertexArray(null);
    this.clearInk();
    this.warmup();
  }

  /**
   * GPU 预热：构造时把每个 program 都实际绘制一次，触发驱动的惰性编译与状态初始化。
   * 把首次落笔的冷启动尖峰（实测可达上百 ms）移到引擎创建阶段，保证真实书写延迟稳定。
   * 全程在离屏 FBO 上操作并清空，不留下任何可见墨迹。
   */
  private warmup(): void {
    try {
      // 构造时尚无业务参数，用默认参数建一次纸纹理以走通全部 program
      const params = this.currentParams ?? defaultParams(this.gridSize);
      this.ensurePaper(params);
      const dummy = new Float32Array(4 * RIBBON_FLOATS); // 全 0：落在角落，且随后清空
      this.depositQuad(dummy, params, 1);
      this.diffuseOnce();
      this.flush();
      this.clearInk(); // 清掉预热痕迹
    } catch {
      // 预热失败不阻断主流程
      this.clearInk();
    }
  }

  get texturePrecision(): 'rgba16f' | 'rgba8' {
    return this.float16 ? 'rgba16f' : 'rgba8';
  }

  private createShader(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader 编译失败: ${log}\n${src}`);
    }
    return sh;
  }

  private createProgram(vsSrc: string, fsSrc: string, attribNames: string[]): Program {
    const gl = this.gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, this.createShader(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, this.createShader(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Program 链接失败: ${gl.getProgramInfoLog(prog)}`);
    }
    const attribs: Record<string, number> = {};
    for (const name of attribNames) attribs[name] = gl.getAttribLocation(prog, name);
    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    const uniformCount = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < uniformCount; i++) {
      const info = gl.getActiveUniform(prog, i)!;
      uniforms[info.name] = gl.getUniformLocation(prog, info.name);
    }
    return { program: prog, attribs, uniforms };
  }

  private createTexture(size: number, internal: number, format: number, type: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, size, size, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private createFbo(tex: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('FBO 不完整');
    }
    return fbo;
  }

  /** 参数变化时按纸参数重建纸纹理（墨层不动）；纸参数未变则跳过 */
  ensurePaper(params: WritingParams): void {
    const key = JSON.stringify(params.paper);
    if (key === this.paperKey) return;
    this.paperKey = key;
    this.currentParams = params;
    const gl = this.gl;
    const p = this.programs.paper;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.paperFbo);
    gl.viewport(0, 0, this.gridSize, this.gridSize);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.fullVao);
    gl.useProgram(p.program);
    const pa = params.paper;
    gl.uniform1i(p.uniforms.u_seed, pa.seed);
    gl.uniform1f(p.uniforms.u_roughness, pa.roughness);
    gl.uniform1f(p.uniforms.u_sizing, pa.sizing);
    gl.uniform1f(p.uniforms.u_fiberScale, pa.fiberScale);
    gl.uniform1i(p.uniforms.u_paperType, pa.type === 'raw' ? 0 : 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  clearInk(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.inkFbo[0]);
    gl.viewport(0, 0, this.gridSize, this.gridSize);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.fullVao);
    gl.useProgram(this.programs.clear.program);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.inkFbo[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.composite();
  }

  private diffuseParams(type: PaperType): { migrate: number; absorbScale: number; evap: number; settle: number } {
    // 生宣：湿墨迁移强、吸收慢 → 洇边大；熟宣：迁移弱、吸收快 → 墨痕收敛定型
    return type === 'raw'
      ? { migrate: 0.18, absorbScale: 1.2, evap: 0.0015, settle: 0.4 }
      : { migrate: 0.02, absorbScale: 4.0, evap: 0.0008, settle: 0.92 };
  }

  private diffuseOnce(): void {
    const gl = this.gl;
    const p = this.programs.diffuse;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.fullVao);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.inkTex[0]);
    gl.uniform1i(p.uniforms.u_ink, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.paperTex);
    gl.uniform1i(p.uniforms.u_paper, 1);
    gl.uniform2f(p.uniforms.u_texel, 1 / this.gridSize, 1 / this.gridSize);
    const dp = this.diffuseParams(this.currentParams?.paper.type ?? 'raw');
    gl.uniform1f(p.uniforms.u_migrate, dp.migrate);
    gl.uniform1f(p.uniforms.u_absorbScale, dp.absorbScale);
    gl.uniform1f(p.uniforms.u_evap, dp.evap);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.inkFbo[1]);
    gl.viewport(0, 0, this.gridSize, this.gridSize);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // 交换：结果始终回到 slot 0
    this.swapInk();
  }

  private swapInk(): void {
    const t = this.inkTex[0];
    this.inkTex[0] = this.inkTex[1];
    this.inkTex[1] = t;
    const f = this.inkFbo[0];
    this.inkFbo[0] = this.inkFbo[1];
    this.inkFbo[1] = f;
  }

  private depositQuad(data: Float32Array, params: WritingParams, posScale: number): void {
    const gl = this.gl;
    const p = this.programs.deposit;
    gl.bindVertexArray(this.vao);
    gl.useProgram(p.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonVbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    gl.uniform1f(p.uniforms.u_grid, this.gridSize);
    gl.uniform1f(p.uniforms.u_scale, posScale);
    gl.uniform1f(p.uniforms.u_density, params.ink.density);
    gl.uniform1f(p.uniforms.u_roughness, params.paper.roughness);
    gl.uniform1f(p.uniforms.u_settle, this.diffuseParams(params.paper.type).settle);
    gl.uniform1i(p.uniforms.u_seed, params.paper.seed);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.inkFbo[0]);
    gl.viewport(0, 0, this.gridSize, this.gridSize);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * 实时与回放共用的唯一着墨路径。
   * 只处理 quads 的 [fromIndex, toIndex) 半开区间；每 quad 后固定扩散。
   * 实时书写每次只传新增的一个 quad（fromIndex=旧长度, toIndex=新长度, flush=false），
   * 整笔回传 fromIndex=0,toIndex=末尾。区间外的 quad 绝不重复着墨。
   * flush=true 时在末尾追加固定次数扩散（一笔结束时调用）。
   */
  renderQuads(
    quads: Float32Array[],
    params: WritingParams,
    opts: { fromIndex?: number; toIndex?: number; posScale?: number; flush?: boolean } = {},
  ): number {
    this.ensurePaper(params);
    const posScale = opts.posScale ?? 1;
    const from = opts.fromIndex ?? 0;
    const to = opts.toIndex ?? quads.length;
    const shouldFlush = opts.flush ?? true;
    for (let i = from; i < to; i++) {
      this.depositQuad(quads[i], params, posScale);
      for (let s = 0; s < DIFF_STEPS_PER_QUAD; s++) this.diffuseOnce();
    }
    if (shouldFlush) {
      this.flush();
    }
    this.composite();
    return to;
  }

  /** 一笔结束的固定扩散收尾；实时与回放都只在抬笔/整笔结束时调用一次 */
  flush(): void {
    for (let s = 0; s < STROKE_FLUSH_STEPS; s++) this.diffuseOnce();
  }

  /** 回放专用：公开单 quad 着墨，调用方自己保证调用序列确定 */
  depositQuadPublic(data: Float32Array, params: WritingParams, posScale = 1): void {
    this.ensurePaper(params);
    this.depositQuad(data, params, posScale);
  }

  /** 回放专用：固定次数扩散步 */
  diffusePublic(steps: number): void {
    for (let i = 0; i < steps; i++) this.diffuseOnce();
  }

  /** 调试/测试：读取当前墨层 slot0 的 RGBA（FLOAT，half-float 纹理） */
  readInkLayer(): Float32Array {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.inkFbo[0]);
    const buf = new Float32Array(this.gridSize * this.gridSize * 4);
    gl.readPixels(0, 0, this.gridSize, this.gridSize, gl.RGBA, gl.FLOAT, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return buf;
  }

  /** 整笔几何 → quad 列表（纯函数包装，便于调用方缓存） */
  static quadsOf(samples: PointerSample[], params: WritingParams): Float32Array[] {
    const geom = buildStrokeGeometry(samples, params);
    return buildRibbonQuads(geom, params).map((q) => q.data);
  }

  /** 整笔一次性渲染（回放默认路径） */
  depositStroke(samples: PointerSample[], params: WritingParams, posScale = 1): void {
    const quads = InkEngine.quadsOf(samples, params);
    this.renderQuads(quads, params, { posScale });
  }

  /** 合成到当前绑定目标（默认屏幕） */
  composite(targetFbo: WebGLFramebuffer | null = null): void {
    const gl = this.gl;
    const p = this.programs.composite;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.fullVao);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.inkTex[0]);
    gl.uniform1i(p.uniforms.u_ink, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.paperTex);
    gl.uniform1i(p.uniforms.u_paper, 1);
    gl.uniform2f(p.uniforms.u_texel, 1 / this.gridSize, 1 / this.gridSize);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.gridSize, this.gridSize);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** 捕获当前合成结果的 RGBA 字节（确定性比对/评分用） */
  snapshot(): Uint8Array {
    const gl = this.gl;
    this.composite(this.snapFbo);
    const buf = new Uint8Array(this.gridSize * this.gridSize * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.snapFbo);
    gl.readPixels(0, 0, this.gridSize, this.gridSize, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.composite();
    return buf;
  }

  /**
   * 确定性自检：
   *  A 整笔渲染两次 → 必须逐字节相同；
   *  B 流式分批渲染（模拟实时书写的 cursor 推进）→ 必须与整笔相同。
   */  verifyDeterminism(strokes: Array<{ samples: PointerSample[]; params: WritingParams }>): DeterminismReport {
    const renderAll = (streaming: boolean): Uint8Array => {
      this.clearInk();
      for (const st of strokes) {
        const quads = InkEngine.quadsOf(st.samples, st.params);
        if (!streaming) {
          this.renderQuads(quads, st.params);
        } else {
          // 模拟实时书写：quad 分批增量提交、中途不 flush，最后一批才 flush。
          // 每批只着墨 [i, end) 区间，绝不重复提交历史 quad
          let i = 0;
          let batch = 1;
          while (i < quads.length) {
            const end = Math.min(quads.length, i + batch);
            this.renderQuads(quads, st.params, { fromIndex: i, toIndex: end, flush: end === quads.length });
            i = end;
            batch = batch >= 3 ? 1 : batch + 1;
          }
        }
      }
      return this.snapshot();
    };
    const a = renderAll(false);
    const b = renderAll(false);
    const c = renderAll(true);
    let diffBytes = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffBytes++;
    let streamDiff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) streamDiff++;
    return {
      identical: diffBytes === 0,
      diffBytes,
      totalBytes: a.length,
      streamEqualsFull: streamDiff === 0,
      textureType: this.texturePrecision,
    };
  }

  get displayCanvas(): HTMLCanvasElement | OffscreenCanvas {
    return this.canvas;
  }

  /**
   * 释放本引擎创建的 GL 资源。
   * 不主动 loseContext：StrictMode 重挂载/同 canvas 重建引擎时仍需该上下文。
   */
  dispose(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    try {
      for (const tex of this.inkTex) gl.deleteTexture(tex);
      gl.deleteTexture(this.paperTex);
      gl.deleteTexture(this.snapTex);
      for (const fbo of this.inkFbo) gl.deleteFramebuffer(fbo);
      gl.deleteFramebuffer(this.paperFbo);
      gl.deleteFramebuffer(this.snapFbo);
      gl.deleteBuffer(this.ribbonVbo);
      gl.deleteVertexArray(this.vao);
      gl.deleteVertexArray(this.fullVao);
      Object.values(this.programs).forEach((pr) => gl.deleteProgram(pr.program));
    } catch {
      /* 释放期间上下文失效可忽略 */
    }
  }
}
