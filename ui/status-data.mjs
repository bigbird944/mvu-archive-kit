// MVU 变量库管理插件 · 变量面板数据层（v0.4）
// 只读：把「当前变量的一份副本」整理成面板要画的内容。不读写酒馆、不读写 MVU，也不会修改传进来的对象。
// 和查看页的分工：查看页看的是仓库（存档、图鉴、备份），不接收变量；这里看的是此刻的变量，由外壳传一份副本进来。
// 排版（先画哪块、角色卡片上露出哪几项）由预设各版块的「面板.json」拼出来；没有布局时（卡自己的结构、旧预设）按变量的形状自动排。

import { describeValue, keyMark } from './viewer-data.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** 按「a.b.c」取值；路径不存在返回 undefined */
export function getPath(data, path) {
  let cur = data;
  for (const seg of String(path || '').split('.').filter(Boolean)) {
    if (!isObj(cur) || !has(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

const isBlank = v => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
/** 整块都是空的（空字符串、空列表、空对象，一层层往下都算） */
export function isDeepBlank(v) {
  if (isBlank(v)) return true;
  if (Array.isArray(v)) return v.every(isDeepBlank);
  if (isObj(v)) return Object.values(v).every(isDeepBlank);
  return false;
}

const short = v => {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (Array.isArray(v)) return v.filter(x => typeof x === 'string' || typeof x === 'number').join('、');
  return '';
};

/** 一组东西是不是「名字 → 对象」的集合（角色、任务、物品这类） */
function looksLikeCollection(v) {
  if (!isObj(v)) return false;
  const vals = Object.values(v);
  if (!vals.length || !vals.every(isObj)) return false;
  // 形如 { 当前, 上限 } 的一组数值不算集合，那是一排进度条
  return !vals.every(x => Object.values(x).every(n => typeof n === 'number'));
}

/** 没有布局时：每个顶层键一块，按形状决定是集合还是普通字段（$、_ 开头的也显示，只做标记） */
export function autoLayout(stat) {
  const sections = Object.keys(isObj(stat) ? stat : {}).map(k => ({
    id: k, label: k, path: k, kind: looksLikeCollection(stat[k]) ? 'collection' : 'fields',
  }));
  return { title: '变量', header: [], sections };
}

const segs = p => String(p || '').split('.').filter(Boolean);
const isPrefix = (a, b) => a.length <= b.length && a.every((x, i) => x === b[i]);

/** 排版里每一块实际画出了哪些路径（只列了 fields 的，只算列出来的那几项） */
function coveredPaths(data, sections) {
  const out = [];
  for (const sec of sections) {
    const base = segs(sec.path);
    if (sec.kind === 'collection') { out.push(base); continue; }
    const raw = getPath(data, sec.path);
    if (Array.isArray(sec.fields) && sec.fields.length) for (const f of sec.fields) out.push([...base, f]);
    else if (Array.isArray(sec.omit) && sec.omit.length && isObj(raw)) for (const k of Object.keys(raw)) { if (!sec.omit.includes(k)) out.push([...base, k]); }
    else out.push(base);
  }
  return out;
}

/** 变量里排版没画到的部分（保持原来的嵌套），用来「全量显示」 */
function remainder(obj, prefix, covered) {
  const out = {};
  for (const k of Object.keys(obj)) {
    const p = [...prefix, k];
    if (covered.some(c => isPrefix(c, p))) continue;
    if (isObj(obj[k]) && covered.some(c => isPrefix(p, c))) {
      const r = remainder(obj[k], p, covered);
      if (Object.keys(r).length) out[k] = r;
    } else out[k] = obj[k];
  }
  return out;
}

function pick(obj, fields, omit) {
  if (!isObj(obj)) return obj;
  if (Array.isArray(fields) && fields.length) return Object.fromEntries(fields.filter(f => has(obj, f)).map(f => [f, obj[f]]));
  if (Array.isArray(omit) && omit.length) return Object.fromEntries(Object.entries(obj).filter(([k]) => !omit.includes(k)));
  return obj;
}

/**
 * 编号 → 名字：变量里各集合（含 记事.未了结 这类第二层）里带「名称」的对象；变量里找不到的再问 nameOf（外壳从存档里查）。
 * 面板里指向别的对象的栏目（归属、所在地、当前地点……）显示成「名字（编号）」，玩家看得出是谁。
 */
const ID_LIKE = /^[a-z]+\d{3,}$/;
function nameIndex(data, nameOf) {
  const map = new Map();
  const scan = obj => {
    for (const [k, v] of Object.entries(obj)) {
      if (!isObj(v)) continue;
      if (typeof v.名称 === 'string' && v.名称 && ID_LIKE.test(k)) map.set(k, v.名称);
      else if (!ID_LIKE.test(k)) for (const [k2, v2] of Object.entries(v)) if (isObj(v2) && typeof v2.名称 === 'string' && v2.名称 && ID_LIKE.test(k2)) map.set(k2, v2.名称);
    }
  };
  scan(data);
  if (isObj(data.记事)) scan(data.记事);
  return s => {
    if (typeof s !== 'string' || !ID_LIKE.test(s)) return s;
    let n = map.get(s);
    if (n === undefined && typeof nameOf === 'function') {
      try { n = nameOf(s) || null; } catch { n = null; }
      map.set(s, n);
    }
    return n ? `${n}（${s}）` : s;
  };
}
/** 值里（不动键）是编号的字符串换成「名字（编号）」 */
function withNames(v, label) {
  if (typeof v === 'string') return label(v);
  if (Array.isArray(v)) return v.map(x => withNames(x, label));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withNames(x, label)]));
  return v;
}

function buildItem(key, value, sec, label) {
  if (!isObj(value)) return { key, name: key, showKey: false, mark: keyMark(key), badge: '', sub: '', dim: false, dimLabel: '', node: describeValue(withNames(value, label)) };
  const name = (sec.nameField && short(value[sec.nameField])) || key;
  const badge = sec.badgeField ? short(value[sec.badgeField]) : '';
  const sub = (sec.subFields || []).map(f => short(withNames(value[f], label))).filter(Boolean).join(' · ');
  const dw = sec.dimWhen;
  const dim = !!(dw && has(value, dw.field) && (dw.values || []).includes(value[dw.field]));
  return {
    key, name, showKey: name !== key, mark: keyMark(key),
    badge: badge ? `${sec.badgePrefix || ''}${badge}` : '',
    sub, dim, dimLabel: dim ? (dw.label || '') : '',
    node: describeValue(withNames(pick(value, null, sec.omit), label)),
  };
}

/**
 * @param stat    当前变量的副本（stat_data）
 * @param layout  预设的面板布局；不给就自动排
 * @param opts.nameOf  编号 → 名字（变量里没有的，外壳从存档里查）；不给就只认变量里的
 * @returns {{ title, header: {label,text}[], sections: object[], empty: boolean }}
 */
export function buildStatusModel(stat, layout, { nameOf = null, label: given = null } = {}) {
  const data = isObj(stat) ? stat : {};
  const label = given || nameIndex(data, nameOf);
  const lay = isObj(layout) && Array.isArray(layout.sections) ? layout : autoLayout(data);
  const header = (lay.header || []).map(h => ({ label: h.label || '', text: short(withNames(getPath(data, h.path), label)) })).filter(h => h.text);
  const used = new Set();
  const sections = lay.sections.map(sec => {
    used.add(String(sec.path).split('.')[0]);
    const raw = getPath(data, sec.path);
    const base = { id: sec.id || sec.path, label: sec.label || sec.path, note: sec.note || '', kind: sec.kind === 'collection' ? 'collection' : 'fields', mark: keyMark(segs(sec.path).at(-1) || '') };
    if (base.kind === 'collection') {
      // 集合里不是对象的条目也照样列出来（全量显示）
      const entries = isObj(raw) ? Object.entries(raw) : [];
      const items = entries.map(([k, v]) => buildItem(k, v, sec, label));
      // 不在场、已冻结的排到后面，其余保持变量里的先后
      items.sort((a, b) => Number(a.dim) - Number(b.dim));
      return { ...base, items, count: items.length, empty: !items.length };
    }
    const picked = pick(raw, sec.fields, sec.omit);
    return { ...base, node: describeValue(withNames(picked, label)), count: null, empty: isDeepBlank(picked) };
  });
  // 排版没画到的变量（卡自己加的、小手机后来补的、排版只列了几项的那一块里剩下的）也要看得到，归到最后
  if (lay !== layout) return { title: lay.title || '变量', header, sections, empty: sections.every(s => s.empty) };
  const rest = remainder(data, [], coveredPaths(data, lay.sections));
  if (!Object.keys(rest).length) return { title: lay.title || '变量', header, sections, empty: sections.every(s => s.empty) };
  const others = Object.keys(rest).map(k => ({
    id: `\u0000其余:${k}`, label: used.has(k) ? `${k}（其余）` : k, path: k, kind: looksLikeCollection(rest[k]) ? 'collection' : 'fields',
  }));
  const extra = buildStatusModel(rest, { sections: others }, { label }).sections
    .map(s => ({ ...s, note: s.note || '这一块不在预设的排版里，按原样显示。' }));
  const all = [...sections, ...extra];
  return { title: lay.title || '变量', header, sections: all, empty: all.every(s => s.empty) };
}

/** 检查一份面板布局写得对不对；返回问题清单（空 = 没问题） */
export function checkLayout(layout) {
  const errs = [];
  if (!isObj(layout)) return ['布局必须是一个对象'];
  if (!Array.isArray(layout.sections) || !layout.sections.length) errs.push('sections 不能为空');
  const ids = new Set();
  for (const s of layout.sections || []) {
    if (!isObj(s) || typeof s.path !== 'string' || !s.path) { errs.push('每一块都要写 path'); continue; }
    const id = s.id || s.path;
    if (ids.has(id)) errs.push(`重复的块：${id}`);
    ids.add(id);
    if (s.kind && !['fields', 'collection'].includes(s.kind)) errs.push(`「${id}」的 kind 只能是 fields 或 collection`);
    if (s.dimWhen && (typeof s.dimWhen.field !== 'string' || !Array.isArray(s.dimWhen.values))) errs.push(`「${id}」的 dimWhen 要写 field 和 values`);
  }
  for (const h of layout.header || []) if (!isObj(h) || typeof h.path !== 'string') errs.push('header 的每一项都要写 path');
  return errs;
}
