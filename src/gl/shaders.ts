/**
 * 全部 GLSL 源码集中管理。
 * 确定性约定：shader 内禁止使用 time/frame  uniforms 与任何内置随机，
 * 所有噪声均来自整数坐标哈希 + 种子，同输入必同输出。
 */

export const PAPER_VS = /* glsl */ `#version 300 es
precision highp float;
const vec2 QUAD[4] = vec2[4](vec2(0,0), vec2(1,0), vec2(0,1), vec2(1,1));
void main() {
  vec2 p = QUAD[gl_VertexID];
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** 整数哈希 → [0,1)，与 TS 端 hash32 同族思路 */
const GLSL_HASH = /* glsl */ `
float hash21(ivec2 p, int seed) {
  uint h = uint(p.x) ^ (uint(p.y) * 19349663u) ^ (uint(seed) * 73856093u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return float(h) / 4294967296.0;
}
float vnoise(vec2 p, int seed) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i, seed);
  float b = hash21(i + ivec2(1,0), seed);
  float c = hash21(i + ivec2(0,1), seed);
  float d = hash21(i + ivec2(1,1), seed);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float fbm(vec2 p, int seed) {
  float sum = 0.0, amp = 0.5, norm = 0.0;
  for (int o = 0; o < 4; o++) {
    sum += vnoise(p, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2.0;
  }
  return sum / norm;
}
`;

/**
 * 纸纹理：R = 吸收率，G = 抗流动阻力（矾障），B = 底色明暗
 * 生宣：吸收强、阻力低 → 洇墨大；熟宣：施胶重、阻力高 → 墨痕收敛
 */
export const PAPER_FS = /* glsl */ `#version 300 es
precision highp float;
uniform int u_seed;
uniform float u_roughness;
uniform float u_sizing;
uniform float u_fiberScale;
uniform int u_paperType; // 0 raw 生宣, 1 sized 熟宣
${GLSL_HASH}
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy;
  float fiber = fbm(uv * 0.05 * u_fiberScale, u_seed);
  float grain = hash21(ivec2(gl_FragCoord.xy), u_seed + 7);
  // 纤维丝：沿 x 拉长的条带噪声
  float thread = fbm(vec2(uv.x * 0.012, uv.y * 0.11) * u_fiberScale, u_seed + 13);

  float baseAbsorb = u_paperType == 0 ? 0.16 : 0.09;
  float absorb = baseAbsorb * (0.7 + 0.6 * fiber) * (1.0 - u_sizing * 0.55);
  float resistance = clamp(u_sizing * 0.9 + (u_paperType == 1 ? 0.42 : 0.06) + (thread - 0.5) * 0.10 * u_roughness, 0.0, 0.92);
  float shade = 0.93 + (fiber - 0.5) * 0.07 * u_roughness + (grain - 0.5) * 0.025;
  outColor = vec4(clamp(absorb, 0.004, 0.3), resistance, clamp(shade, 0.8, 1.0), 1.0);
}
`;

export const DEPOSIT_VS = /* glsl */ `#version 300 es
precision highp float;
in vec2 a_pos;      // 网格坐标
in float a_side;    // -1 左缘 / +1 右缘
in float a_along;   // 沿脊线累计弧长
in float a_ink;     // 此时余墨 0..1
in float a_pressure;
uniform float u_grid;
uniform float u_scale;   // 几何空间→当前网格的缩放（导出高清图时为 2）
out vec2 v_grid;
out float v_side;
out float v_along;
out float v_ink;
out float v_pressure;
void main() {
  // 位置与宽度同处一个几何空间，统一缩放；ink/pressure 等无量纲量不动
  vec2 pos = a_pos * u_scale;
  v_grid = pos;
  v_side = a_side;
  v_along = a_along * u_scale;
  v_ink = a_ink;
  v_pressure = a_pressure;
  gl_Position = vec4(pos / u_grid * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
}
`;

/**
 * 着墨片元：软边 + 纤维飞白。
 * 输出（预乘 alpha 混合）：R 直接沉积墨（落笔即定），G 可渗化湿墨（只在边缘外扩），A 沉积量。
 * u_settle：直接定型比例，生宣低（更多湿墨外洇）、熟宣高（湿墨迅速定型不跑）。
 */
export const DEPOSIT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform float u_density;
uniform float u_roughness;
uniform float u_settle;
uniform int u_seed;
in vec2 v_grid;
in float v_side;
in float v_along;
in float v_ink;
in float v_pressure;
out vec4 outColor;
${GLSL_HASH}
void main() {
  float edge = 1.0 - smoothstep(0.80, 1.0, abs(v_side));
  // 飞白：墨少时沿行笔方向拉长的纤维噪声把笔痕撕开
  float dry = 1.0 - v_ink;
  float n = fbm(vec2(v_along * 0.045, v_side * 3.2 + v_grid.x * 0.01), u_seed + 29);
  float gate = mix(1.0, smoothstep(0.24 + (1.0 - dry) * 0.42, 0.78, n), smoothstep(0.45, 0.97, dry));
  // 压力过低也出现轻微枯笔
  float pressureGate = mix(0.72, 1.0, smoothstep(0.08, 0.35, v_pressure));
  float amount = edge * gate * pressureGate;
  amount *= mix(0.55, 1.0, v_ink); // 墨少时整体变淡
  amount = clamp(amount, 0.0, 1.0);
  float visual = amount * u_density;
  float settled = visual * u_settle;
  float wet = visual * (1.0 - u_settle);
  outColor = vec4(settled, wet, 0.0, amount);
}
`;

/**
 * 渗化扩散一步：R 已着墨、G 湿墨。
 * 湿墨按四邻域拉普拉斯迁移（阻力来自纸纹理），部分被纸纤维吸收转为已着墨，少量蒸发。
 * 四邻域求和顺序固定 → 结果确定。
 */
export const DIFFUSE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_ink;
uniform sampler2D u_paper;
uniform float u_migrate;
uniform float u_absorbScale;
uniform float u_evap;
uniform vec2 u_texel;
out vec4 outColor;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 cur = texelFetch(u_ink, c, 0);
  vec4 paper = texelFetch(u_paper, c, 0);
  float resistance = paper.g;
  float absorb = paper.r * u_absorbScale;
  float move = u_migrate * (1.0 - resistance);

  float wetL = texelFetch(u_ink, c + ivec2(-1, 0), 0).g;
  float wetR = texelFetch(u_ink, c + ivec2( 1, 0), 0).g;
  float wetD = texelFetch(u_ink, c + ivec2( 0,-1), 0).g;
  float wetU = texelFetch(u_ink, c + ivec2( 0, 1), 0).g;
  float lap = (wetL + wetR + wetD + wetU) - 4.0 * cur.g;

  float wet = cur.g + move * lap - absorb * cur.g - u_evap * cur.g;
  float bound = cur.r + absorb * cur.g;
  outColor = vec4(clamp(bound, 0.0, 1.0), clamp(wet, 0.0, 1.0), 0.0, 1.0);
}
`;

/** 合成到画布：纸底 + 墨色 + 洇边加深 */
export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_ink;
uniform sampler2D u_paper;
uniform vec2 u_texel;
out vec4 outColor;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 ink = texelFetch(u_ink, c, 0);
  vec4 paper = texelFetch(u_paper, c, 0);
  float boundL = texelFetch(u_ink, c + ivec2(-1,0), 0).r;
  float boundR = texelFetch(u_ink, c + ivec2( 1,0), 0).r;
  float boundD = texelFetch(u_ink, c + ivec2(0,-1), 0).r;
  float boundU = texelFetch(u_ink, c + ivec2(0, 1), 0).r;
  float edge = abs(boundL + boundR + boundD + boundU - 4.0 * ink.r);

  vec3 paperColor = vec3(0.965, 0.945, 0.905) * paper.b;
  float wet = ink.g;
  float totalInk = clamp(ink.r + wet * 0.92, 0.0, 1.0);
  vec3 inkColor = vec3(0.05, 0.045, 0.04);
  vec3 color = mix(paperColor, inkColor, totalInk);
  // 洇墨边缘积色
  color *= 1.0 - clamp(edge * 0.85, 0.0, 0.35);
  outColor = vec4(color, 1.0);
}
`;

export const CLEAR_FS = /* glsl */ `#version 300 es
precision highp float;
out vec4 outColor;
void main() { outColor = vec4(0.0); }
`;
