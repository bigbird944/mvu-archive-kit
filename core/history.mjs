// MVU 变量库管理插件 · 存档轨迹（v0.5，插件规格书 §9.20）
// 每个对象的存档是一条轨迹：
//   head   当前完整版：这个对象最新的完整内容。读回、召回、备份直接用它，不用现拼。
//   nodes  节点：{ floor, reason, full } 存整份，或 { floor, reason, patch } 只记这次改了哪几项。按楼层从早到晚排。
// 第一个节点、离场、删除这类关键时刻存整份；连续只记改动的节点攒满 checkpointEvery 个也存一份整份，
// 所以重算某一层的样子时，最多从最近的整份往后叠 checkpointEvery 步。
// 改动只有两种动作：{ p: [路径段], v: 值 } 设值；{ p: [路径段], d: 1 } 删除。列表整份替换，不逐项比。
// 纯逻辑，不碰酒馆。除了明确写着「会修改 entry」的函数，都不改传进来的对象（查看页也用这里的函数）。

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const hasFull = n => isObj(n) && 'full' in n;
const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);

/** 内容是否相同（不看键的先后） */
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => same(v, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  }
  return false;
}

/** 比较两份内容，得出从 a 变成 b 要做的改动 */
export function diff(a, b, base = [], out = []) {
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(a)) if (!Object.prototype.hasOwnProperty.call(b, k)) out.push({ p: [...base, k], d: 1 });
    for (const k of Object.keys(b)) {
      if (!Object.prototype.hasOwnProperty.call(a, k)) out.push({ p: [...base, k], v: clone(b[k]) });
      else if (!same(a[k], b[k])) {
        if (isObj(a[k]) && isObj(b[k])) diff(a[k], b[k], [...base, k], out);
        else out.push({ p: [...base, k], v: clone(b[k]) });
      }
    }
    return out;
  }
  if (!same(a, b)) out.push({ p: base.slice(), v: clone(b) });
  return out;
}

/** 把改动叠到一份内容上，返回新的一份（不改原来的） */
export function applyPatch(data, patch) {
  let root = clone(data);
  for (const op of Array.isArray(patch) ? patch : []) {
    if (!isObj(op) || !Array.isArray(op.p)) continue;
    if (op.p.some(k => UNSAFE.has(String(k)))) continue; // 不让奇怪的键名改到对象的原型上
    if (!op.p.length) { root = op.d ? undefined : clone(op.v); continue; }
    if (!isObj(root)) root = {};
    let cur = root;
    for (const k of op.p.slice(0, -1)) { if (!isObj(cur[k])) cur[k] = {}; cur = cur[k]; }
    const last = op.p[op.p.length - 1];
    if (op.d) delete cur[last];
    else cur[last] = clone(op.v);
  }
  return root;
}

/** 取一个对象的节点；旧仓库（snapshots，每份都是整份）也认 */
export function nodesOf(entry) {
  if (!isObj(entry)) return [];
  if (Array.isArray(entry.nodes)) return entry.nodes.filter(isObj);
  if (Array.isArray(entry.snapshots)) {
    return entry.snapshots.filter(isObj).map(s => ({ floor: s.floor, reason: s.reason, full: s.data }));
  }
  return [];
}

/**
 * 算出某一层（含）为止的样子：从那之前最近的整份往后叠。upto 省略 = 最新。
 * @returns {{ floor, reason, data } | null}  data 是新的副本
 */
export function stateAt(entry, upto) {
  const nodes = nodesOf(entry);
  let end = nodes.length;
  if (upto !== undefined && upto !== null) { end = 0; while (end < nodes.length && nodes[end].floor <= upto) end++; }
  if (!end) return null;
  let start = end - 1;
  while (start > 0 && !hasFull(nodes[start])) start--;
  let data = hasFull(nodes[start]) ? clone(nodes[start].full) : applyPatch(undefined, nodes[start].patch);
  for (let i = start + 1; i < end; i++) data = hasFull(nodes[i]) ? clone(nodes[i].full) : applyPatch(data, nodes[i].patch);
  const n = nodes[end - 1];
  return { floor: n.floor, reason: n.reason, data };
}

/**
 * 最新的一份。新仓库直接用 head（**不是副本**，要改请先复制）；旧仓库现算。
 * @returns {{ floor, reason, data } | null}
 */
export function latestOf(entry) {
  const nodes = nodesOf(entry);
  if (!nodes.length) return null;
  if (Array.isArray(entry.nodes) && 'head' in entry) {
    const n = nodes[nodes.length - 1];
    return { floor: n.floor, reason: n.reason, data: entry.head };
  }
  return stateAt(entry);
}

/** 时间线：每个节点在第几层、为什么记、改了哪几项（整份的节点 changed 为 null） */
export function timelineOf(entry) {
  return nodesOf(entry).map(n => ({
    floor: n.floor, reason: n.reason, full: hasFull(n),
    changed: hasFull(n) ? null : (Array.isArray(n.patch) ? n.patch.filter(isObj).map(op => ({ path: (op.p || []).join('.'), removed: !!op.d })) : []),
  }));
}

/** 把旧仓库的一个对象（snapshots）换成节点（会修改 entry） */
export function migrateEntry(entry) {
  if (!isObj(entry) || Array.isArray(entry.nodes)) return entry;
  entry.nodes = nodesOf(entry).map(n => ({ floor: n.floor, reason: n.reason, full: clone(n.full) }));
  entry.nodes.sort((a, b) => a.floor - b.floor);
  delete entry.snapshots;
  if (entry.nodes.length) entry.head = clone(entry.nodes[entry.nodes.length - 1].full);
  return entry;
}

/**
 * 记一个节点（会修改 entry）。
 * - 同一层已经记过：先撤掉那一个再记，同一层只留最后一次。
 * - 原因是 live（还在变量里）、上一个节点也是 live、内容没变：不记。
 * - 第一次、forceFull、只记改动的节点攒满 checkpointEvery 个：存整份。
 * - 自检：用「上一份 head + 这次的改动」算一遍，和实际内容对不上就改存整份。
 * @returns {boolean} 是否记了
 */
export function recordNode(entry, { floor, reason, data, forceFull = false, checkpointEvery = 20 }) {
  migrateEntry(entry);
  const nodes = entry.nodes;
  if (nodes.length && nodes[nodes.length - 1].floor === floor) {
    nodes.pop();
    if (nodes.length) entry.head = stateAt(entry).data;
    else delete entry.head;
  }
  const prev = nodes[nodes.length - 1];
  if (prev && reason === 'live' && prev.reason === 'live' && same(entry.head, data)) return false;
  let since = 0;
  for (let i = nodes.length - 1; i >= 0 && !hasFull(nodes[i]); i--) since++;
  let node;
  if (!prev || forceFull || since + 1 >= Math.max(1, checkpointEvery)) node = { floor, reason, full: clone(data) };
  else {
    const patch = diff(entry.head, data);
    node = same(applyPatch(entry.head, patch), data) ? { floor, reason, patch } : { floor, reason, full: clone(data) };
  }
  nodes.push(node);
  entry.head = clone(data);
  return true;
}

/**
 * 回退：丢掉第 floor 层及以后的节点，从剩下的重算 head（会修改 entry）。
 * @returns {boolean} 还有没有节点（没有了，调用方应删掉这个对象）
 */
export function truncateEntry(entry, floor) {
  migrateEntry(entry);
  const n = entry.nodes.length;
  if (n && entry.nodes[n - 1].floor < floor) return true; // 最常见：没有要丢的（每轮更新开头都会调一次）
  const keep = entry.nodes.filter(x => x.floor < floor);
  if (keep.length === entry.nodes.length) return keep.length > 0;
  entry.nodes = keep;
  if (!keep.length) { delete entry.head; return false; }
  entry.head = stateAt(entry).data;
  return true;
}

/**
 * 删了中间楼层以后，把节点换到新的楼层号上（会修改 entry）。
 * mapFloor 必须不减（楼层先后不变）。换完落在同一层的几个节点只留最后那个的样子；然后从头重记一遍，改动和整份存底都重算。
 * 返回是否动过。
 */
export function remapEntry(entry, mapFloor, checkpointEvery = 20) {
  const nodes = nodesOf(entry);
  for (const n of nodes) if (Number.isInteger(n.stubUntil)) n.stubUntil = mapFloor(n.stubUntil);
  if (nodes.every(n => mapFloor(n.floor) === n.floor)) return false;
  const states = [];
  let data;
  for (const n of nodes) {
    data = hasFull(n) ? clone(n.full) : applyPatch(data, n.patch);
    const floor = mapFloor(n.floor);
    const item = { floor, reason: n.reason, data, stubUntil:n.stubUntil };
    if (states.length && states[states.length - 1].floor === floor) states[states.length - 1] = item;
    else states.push(item);
  }
  entry.nodes = [];
  delete entry.head;
  delete entry.snapshots;
  for (const s of states) {
    recordNode(entry, { ...s, forceFull: s.reason !== 'live', checkpointEvery });
    if (Number.isInteger(s.stubUntil)) entry.nodes.at(-1).stubUntil = s.stubUntil;
  }
  return true;
}
