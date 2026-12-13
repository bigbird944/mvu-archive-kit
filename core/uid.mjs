// MVU 变量库管理插件 · 自动编号（v0.4）
// 参考规范 §4.2「模型不碰新 uid」：模型遇到新对象时，用临时键「新#1」「新#2」……写进集合；
// 插件在「指令解析完成」、指令还没执行时，把临时键换成正式编号（前缀 + 5 位序号，如 char00057），
// 同一轮里所有引用它的地方（路径、写进去的值、整段对象里的归属字段）一并替换。
//
// 序号怎么来：不单独存计数器，每次现算「变量里、仓库里已经用过的最大序号 + 1」。
// 这样删楼、换 swipe 以后不会留空洞，也不会和已存档的对象撞号。变量里有 元信息.序号{前缀}（通用骨架）时顺带更新它。
//
// 纯逻辑：只改传进来的指令和变量，不碰酒馆。指令的形状依据 MVU 提交 571f5d6 的打包代码：
//   每条指令都有 args；补丁格式转成的指令里，路径是 ["a"]["b"] 写法，insert 是 [父路径, 键, 值的 JSON]，set 是 [路径, 值的 JSON]。

import { splitPath, getPath } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** 临时键的样子：新#1、新#2…… */
export const TEMP_KEY = /新#\d+/g;
const isTemp = s => typeof s === 'string' && /^新#\d+$/.test(s);
const pad = n => String(n).padStart(5, '0');
const unquote = v => (typeof v === 'string' ? v.replace(/^\s*["'`]+|["'`]+\s*$/g, '') : v);
const parseValue = v => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return unquote(v); }
};

/** 一条指令落在哪条路径上（insert 要把键拼上） */
export function commandTarget(c) {
  if (!isObj(c) || !Array.isArray(c.args)) return null;
  const base = splitPath(c.args[0]);
  if (c.type === 'insert' && c.args.length >= 3) return [...base, String(parseValue(c.args[1]))];
  return base;
}

/**
 * 已经用过的最大序号：变量里各编号集合的键、仓库里存过的键、元信息.序号。
 * floor = 这次在处理的楼层：仓库里「第一次出现在这一层或更晚」的对象不算——处理完这一层时它们会先被撤掉再重记
 * （同一层再处理一次变量时，上一次发的号还在仓库里，算进去就会跳号；12-11 实机 char00010 → char00011）。
 */
function usedMax(config, stat, store, prefix, floor) {
  let max = 0;
  const see = key => {
    const m = typeof key === 'string' && key.startsWith(prefix) ? /^(\d+)$/.exec(key.slice(prefix.length)) : null;
    if (m) max = Math.max(max, Number(m[1]));
  };
  for (const col of config.collections) {
    if (!col.uid) continue;
    const items = getPath(stat, col.path);
    if (isObj(items)) Object.keys(items).forEach(see);
  }
  const redo = (colId, key) => Number.isInteger(floor) && store && isObj(store.seen) && isObj(store.seen[colId]) && Number.isInteger(store.seen[colId][key]) && store.seen[colId][key] >= floor;
  for (const [colId, objects] of Object.entries((store && store.objects) || {})) if (isObj(objects)) Object.keys(objects).forEach(k => { if (!redo(colId, k)) see(k); });
  const counter = getPath(stat, '元信息.序号');
  if (isObj(counter) && Number.isInteger(counter[prefix])) max = Math.max(max, counter[prefix]);
  return max;
}

/**
 * 给插件自己建的对象发一个编号（不经过更新指令；现在只有单独写的大总结用）。
 * 和指令里的临时键一样往后排：变量、仓库里用过的、元信息.序号 里最大的再加 1。集合没有自动编号时返回 ''。
 */
export function nextUid({ config, stat, store, collection }) {
  const col = config && Array.isArray(config.collections) ? config.collections.find(c => c.id === collection) : null;
  const prefix = col && col.uid ? col.uid.prefix : '';
  if (!prefix) return '';
  return `${prefix}${pad(usedMax(config, isObj(stat) ? stat : {}, store, prefix) + 1)}`;
}

/**
 * 把这一轮指令里的临时键换成正式编号（会修改 commands 里的每条指令，以及 stat 里的 元信息.序号）。
 * @returns {{ assigned: { temp, uid, collection }[], dangling: string[] }}
 *   dangling = 出现了、但没有任何一条指令在编号集合里新建它的临时键（原样留着，由外壳记日志）
 */
export function assignUids({ config, stat, store, commands, floor }) {
  const out = { assigned: [], dangling: [] };
  const cols = (config && Array.isArray(config.collections) ? config.collections : []).filter(c => c.uid);
  if (!cols.length || !Array.isArray(commands) || !commands.length) return out;
  const text = JSON.stringify(commands);
  if (!/新#\d+/.test(text)) return out;

  // 一、哪些临时键是在编号集合里新建的；顺手找它的类型（按字段换前缀时要用）
  const found = new Map(); // 临时键 → { col, type }
  for (const c of commands) {
    const segs = commandTarget(c);
    if (!segs) continue;
    for (const col of cols) {
      const cs = splitPath(col.path);
      if (segs.length <= cs.length || !cs.every((s, i) => s === segs[i]) || !isTemp(segs[cs.length])) continue;
      const temp = segs[cs.length];
      const rec = found.get(temp) || { col, type: '' };
      found.set(temp, rec);
      const by = col.uid.by;
      if (by) {
        const rest = segs.slice(cs.length + 1);
        // insert 有两种写法：[父路径, 键, 值]（补丁格式转来的）和 [路径, 值]（_.insert 只写两个参数，12-13 自检）
        const value = parseValue(c.type === 'insert' && c.args.length >= 3 ? c.args[2] : c.args[1]);
        if (rest.length === 0 && isObj(value) && typeof value[by.field] === 'string') rec.type = value[by.field];
        else if (rest.length === 1 && rest[0] === by.field && typeof value === 'string') rec.type = value;
      }
    }
  }

  // 二、分配：按临时键的数字顺序，同一前缀依次往后排
  const next = {};
  const temps = [...found.keys()].sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  const map = new Map();
  for (const temp of temps) {
    const { col, type } = found.get(temp);
    const prefix = (col.uid.by && col.uid.by.map[type]) || col.uid.prefix;
    if (!prefix) continue;
    if (next[prefix] === undefined) next[prefix] = usedMax(config, stat, store, prefix, floor);
    next[prefix] += 1;
    const uid = `${prefix}${pad(next[prefix])}`;
    map.set(temp, uid);
    out.assigned.push({ temp, uid, collection: col.id });
  }
  for (const t of new Set(text.match(TEMP_KEY))) if (!map.has(t)) out.dangling.push(t);
  if (!map.size) return out;

  // 三、替换：每条指令里所有文字（路径、键、值、原文）
  const swap = s => s.replace(TEMP_KEY, t => map.get(t) || t);
  const deep = v => (typeof v === 'string' ? swap(v) : Array.isArray(v) ? v.map(deep) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [swap(k), deep(x)])) : v);
  for (const c of commands) {
    if (!isObj(c)) continue;
    if (Array.isArray(c.args)) c.args = c.args.map(deep);
    if (typeof c.full_match === 'string') c.full_match = swap(c.full_match);
  }

  // 四、通用骨架这类结构里有 元信息.序号：推进它
  const counter = getPath(stat, '元信息.序号');
  if (isObj(counter)) for (const [prefix, n] of Object.entries(next)) if (!(counter[prefix] >= n)) counter[prefix] = n;
  return out;
}
