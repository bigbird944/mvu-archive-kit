// MVU 变量库管理插件 · 补写中间楼层后「重演到最后一层」的纯逻辑（v0.9 第 13 条，规格书 §9.31）
// 中间第 N 层的变量更新块写坏了：MVU 当时没执行，后面各层的变量是跳过它算出来的。补好第 N 层以后，
// 驾驶员 12-13 定：修文字 + 重演到最后一层——最后一层的变量和存档把这次补上的改动算进去，中间各层的变量、存档不改写。
//
// 为什么不照原文一层层重新解析（MVU「重演楼层」的做法）：插件不改消息原文，后面楼层原文里新对象写的还是临时键（新#1），
// 重新解析会把临时键当成真的键写进变量。所以这里按变量重放：
//   第 N 层：外壳用补好的更新块在第 N 层之前的变量上让 MVU 执行一次（照常换正式编号），得到新的第 N 层变量；
//   之后每一层：取「这一层的变量比上一层改了什么」叠上去（applyChange）。插件自己做的移出、读回也都在变量里，一起重放。
// 叠的规则：
//   - 两边都是数字：按差值加减（模型一般用 delta 改数字，这样补上的增减不会被后面一层的「改成多少」盖掉）；
//   - 对象：逐个键比，新加的键整个加上，删掉的键删掉，两边都有的往里比；
//   - 其余（文字、真假、列表、类型变了）：直接改成后一层的值。
// 纯逻辑，不碰酒馆。

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 小数加减后去掉浮点尾巴（0.1 + 0.2 这类） */
const tidy = n => (Number.isInteger(n) ? n : Number(n.toFixed(10)));

/**
 * 把 prev → cur 的变化叠到 target 上，返回叠完的值（target 是对象时原地改）。
 */
export function applyChange(target, prev, cur) {
  if (same(prev, cur)) return target;
  if (isObj(prev) && isObj(cur)) {
    const t = isObj(target) ? target : {};
    for (const [k, v] of Object.entries(cur)) {
      if (!Object.hasOwn(prev, k)) t[k] = clone(v);
      else t[k] = applyChange(t[k], prev[k], v);
    }
    for (const k of Object.keys(prev)) if (!Object.hasOwn(cur, k)) delete t[k];
    return t;
  }
  if (typeof prev === 'number' && typeof cur === 'number' && Number.isFinite(prev) && Number.isFinite(cur)) {
    return typeof target === 'number' && Number.isFinite(target) ? tidy(target + (cur - prev)) : cur;
  }
  return clone(cur);
}

/**
 * 从 start 起依次叠上每一步的变化。
 * @param start  新的第 N 层变量（stat_data），不会被改
 * @param steps  [{ floor, prev, cur }]：之后每一层原来的变量和它前一层原来的变量（按楼层从小到大）
 * @returns 叠完的变量（最后一层的新变量）
 */
export function replayStats(start, steps, review) {
  let out = clone(start);
  for (const s of Array.isArray(steps) ? steps : []) {
    const before = review && clone(out);
    out = applyChange(out, s.prev, s.cur);
    if (review) review(s.floor, before, out);
  }
  return out;
}

/**
 * 要重演的楼层够不够：第 N 层之前要有一层带变量（起点），第 N 层之后带变量的楼层都要连得上。
 * MVU 的「自动清理变量」会删掉旧楼层的变量：起点被删了就没法重演。
 * @param floors  [{ floor, has }]：第 0 层到最后一层，每层有没有变量（stat_data）
 * @param n       补写的那一层
 * @returns {{ ok, from?, steps?: number[], reason? }}  from = 起点楼层；steps = 第 N 层之后要叠的楼层（有变量的）
 */
export function planReplay(floors, n) {
  const list = Array.isArray(floors) ? floors : [];
  const last = list.length - 1;
  if (!Number.isInteger(n) || n < 1 || n >= last) return { ok: false, reason: '只有中间楼层（不是最后一层、也不是开场白）才要重演' };
  let from = -1;
  for (let i = n - 1; i >= 0; i--) if (list[i] && list[i].has) { from = i; break; }
  if (from < 0) return { ok: false, reason: `第 ${n} 层之前的楼层都没有变量（可能被 MVU 的「自动清理变量」清掉了），没法从这里重演` };
  // 起点和第 N 层之间不该有带变量的楼层（有的话起点就是它）；第 N 层之后：第一个有变量的楼层之后不能再有缺口
  const after = [];
  for (let i = n; i <= last; i++) if (list[i] && list[i].has) after.push(i);
  if (!after.length || after[after.length - 1] !== last) return { ok: false, reason: '最后一层没有变量，没法重演' };
  return { ok: true, from, steps: after.filter(i => i > n) };
}
