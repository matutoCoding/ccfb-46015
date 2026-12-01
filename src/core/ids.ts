/** 确定性 ID：时间戳只用于展示排序，不用在模拟链路 */
let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 0xffffffff;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}
