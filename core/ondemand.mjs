// MVU 变量库管理插件 · 按需型对象（第 22b 条，规格书 §9.25.16）
// 集合标了「按需: 是」（必装里是地点、势力、据点、群组）：这类对象平时不放在变量里，玩家每发一条消息时按需进出——
// ① 常留：当前地点（config.onDemand.herePath 指的那个）、主角的归属（keepPaths）、归属里写着主角的（keepOwner，比如主角的据点）；
// ② 调回：「上一条回复 + 玩家这条消息」里提到名字或公开名号的，从存档调回变量（每轮最多 limit 个，玩家这条里提到的、离当前地点近的先调）；
//    同名的有好几个：只调当前地点的上级链上的、或直接在当前地点下面的；一个都不符合就全部只列名字，不调；
// ③ 移出：其余在变量里的按需型对象，存一份完整的进存档（原因 ondemand）后移出变量；
// ④ 存在提醒：当前地点的上级、下级，在当前地点的据点，变量里的人和物所属的按需型对象——不在变量里的只列名字和编号，放进 <存档资料>。
// 纯逻辑：只算出要调回、要移出的，存档由这里记（recordObject），改变量由外壳照 evict / restore 去做。

import { getPath, latestOf, isStub, makeMatcher, recordObject, presetPlayer } from './core.mjs';
import { readContext, resolve, chainOf } from './read.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const textsOf = v => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []);
const titleOf = o => (o.name && o.name !== o.key ? `${o.name}（${o.key}）` : o.key);

/** 按需型的集合（有名称字段的才算，配置检查已经保证） */
export const onDemandCols = config => (config && Array.isArray(config.collections) ? config.collections.filter(c => c.onDemand && !c.inbox) : []);

/** 一个对象的名称和公开名号：变量里的字段、仓库记下的名字和别名都算 */
function namesOf(col, data, entry, key) {
  const out = new Set();
  if (entry && entry.name) out.add(entry.name);
  if (col.nameField && isObj(data) && typeof data[col.nameField] === 'string' && data[col.nameField]) out.add(data[col.nameField]);
  for (const a of (entry && entry.aliases) || []) if (a) out.add(a);
  for (const f of col.aliasFields || []) for (const a of textsOf(isObj(data) ? data[f] : null)) out.add(a);
  out.delete(key);
  return [...out];
}

/** 按需型集合里的全部对象（变量里的和存档里的），每个 { col, key, inVars, data, names, name } */
function candidatesOf(store, config, vars) {
  const out = [];
  for (const col of onDemandCols(config)) {
    const items = getPath(vars, col.path);
    const seen = new Set();
    if (isObj(items)) {
      for (const [key, data] of Object.entries(items)) {
        seen.add(key);
        const stub = isStub(store, col, key);
        const entry = store.objects[col.id] && store.objects[col.id][key];
        const snap = stub ? latestOf(entry) : null;
        const full = stub && snap && isObj(snap.data) ? { ...clone(snap.data), ...clone(data) } : data;
        const names = namesOf(col, full, entry, key);
        out.push({ col, key, inVars: !stub, data: full, names, name: names[0] || key });
      }
    }
    for (const [key, entry] of Object.entries(store.objects[col.id] || {})) {
      if (seen.has(key)) continue;
      const snap = latestOf(entry);
      if (!snap || snap.reason === 'removed') continue; // 被删掉的不调回（建错了又删的）
      const names = namesOf(col, snap.data, entry, key);
      out.push({ col, key, inVars: false, data: snap.data, names, name: names[0] || key });
    }
  }
  return out;
}

/** 一个值（编号或名字）指向的对象编号 */
function idsAt(ctx, v) {
  const out = [];
  for (const t of textsOf(v)) {
    const r = resolve(ctx, t);
    if (r) { out.push(r.key); continue; }
    out.push(t); // 认不出就原样留着：可能写的是名字，下面按名字再认
  }
  return out;
}

/**
 * 玩家发消息那一层，变量更新结束、插件做完离场移出以后调用。
 * @param stat   此刻的变量（移出、读回已经做过的样子）；这里不改它
 * @param text   要扫描的文字：上一条回复 + 玩家这条消息（只取正文）
 * @param latest 玩家这条消息（这里面提到的先调回）
 * @param dry    只算不存（生成前重算存在提醒用：变量已经是做完这一步的样子，算出来的提醒和当时一样）
 * @returns {{ evict: object[], restore: object[], remind: string[], kept: string[], restored: string[], evicted: string[], skipped: string[] }}
 *   evict / restore 和 core.onUpdateEnded、resolveReferences 给的一样，外壳用 applyEvictions / applyRestores 去改变量
 */
export function onDemandPass({ store, config, stat, floor, text = '', latest = '', dry = false }) {
  const out = { evict: [], restore: [], remind: [], kept: [], restored: [], evicted: [], skipped: [] };
  const cols = onDemandCols(config);
  if (!cols.length || !isObj(stat)) return out;
  const od = config.onDemand;
  const ctx = readContext({ store, config, variables: stat });
  const all = candidatesOf(store, config, stat);
  const byKey = new Map(all.map(c => [c.key, c]));
  const byName = name => all.filter(c => c.names.includes(name));
  const pick = v => idsAt(ctx, v).flatMap(id => (byKey.has(id) ? [byKey.get(id)] : byName(id).length === 1 ? byName(id) : []));

  // 当前地点和它的上级链
  const hereVal = textsOf(getPath(stat, od.herePath))[0] || '';
  const here = hereVal ? (resolve(ctx, hereVal) || (byName(hereVal).length === 1 ? resolve(ctx, byName(hereVal)[0].key) : null)) : null;
  const chain = here ? chainOf(ctx, here) : [];
  const near = new Set(chain.map(o => o.key)); // 当前地点和它的上级
  const ownerField = c => c.col.ownerField || config.recall.ownerField || '归属';
  const under = c => !!here && [...textsOf(isObj(c.data) ? c.data[ownerField(c)] : null), ...textsOf(isObj(c.data) ? c.data[od.locationField] : null)]
    .some(v => v === here.key || v === here.name);
  const isNear = c => near.has(c.key) || under(c);

  // ① 常留
  const keep = new Set();
  const keepWhy = new Map();
  const addKeep = (c, why) => { if (c && !keep.has(c.key)) { keep.add(c.key); keepWhy.set(c.key, why); } };
  if (here && byKey.has(here.key)) addKeep(byKey.get(here.key), 'here');
  for (const p of od.keepPaths) for (const c of pick(getPath(stat, p))) addKeep(c, 'path');
  if (od.keepOwner) {
    const owners = new Set([od.keepOwner]);
    const player = presetPlayer(stat, config, store);
    if (player && od.keepOwner === '主角') owners.add(player.编号);
    for (const c of all) if (textsOf(isObj(c.data) ? c.data[ownerField(c)] : null).some(v => owners.has(v))) addKeep(c, 'owner');
  }

  // ② 提到的：按名字认，长的名字先认、认到就把它在文字里盖掉（「临江城东码头」里的「临江城」不算提到临江城，单独写的「临江城」照样算）
  const min = config.recall.minNameLength;
  const cs = config.recall.caseSensitive;
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const allNames = [...new Set(all.flatMap(c => c.names).filter(n => n.length >= min))].sort((a, b) => b.length - a.length);
  const found = (src) => {
    const hitNames = new Map();
    let rest = String(src || '');
    for (const n of allNames) {
      if (!rest || !makeMatcher(rest, config)(n)) continue;
      hitNames.set(n, true);
      rest = rest.replace(new RegExp(esc(n), cs ? 'g' : 'gi'), '\u0000');
    }
    return hitNames;
  };
  const inText = found(text);
  const inLatest = found(latest);
  const names = [...inText.keys()];
  const mentioned = new Map(); // key → { c, latest }
  const ambiguous = [];
  for (const n of names) {
    const group = byName(n);
    let chosen = group;
    if (group.length > 1) {
      chosen = group.filter(isNear);
      if (!chosen.length) { ambiguous.push({ name: n, group }); continue; }
    }
    for (const c of chosen) if (!mentioned.has(c.key)) mentioned.set(c.key, { c, latest: inLatest.has(n) });
  }
  for (const { c } of mentioned.values()) if (c.inVars) addKeep(c, 'mentioned');

  // 要调回的：常留里不在变量里的（不限条数），加上提到的（按优先次序，最多 limit 个）
  const wantKeep = all.filter(c => keep.has(c.key) && !c.inVars);
  const wantNamed = [...mentioned.values()].filter(m => !m.c.inVars && !keep.has(m.c.key))
    .sort((a, b) => (b.latest - a.latest) || (isNear(b.c) - isNear(a.c)));
  // 只算不存时，变量已经是做完这一步的样子：此刻还不在变量里的提到过的，就是当时没调回的
  const take = dry ? [] : wantNamed.slice(0, od.limit).map(m => m.c);
  const left = (dry ? wantNamed : wantNamed.slice(od.limit)).map(m => m.c);
  for (const c of [...(dry ? [] : wantKeep), ...take]) {
    const items = getPath(stat, c.col.path);
    const r = { collection: c.col.id, path: c.col.path, key: c.key, data: clone(c.data) };
    if (isStub(store, c.col, c.key) && isObj(items) && isObj(items[c.key])) r.overStub = true;
    const snap = latestOf(store.objects[c.col.id] && store.objects[c.col.id][c.key]);
    if (snap) r.floor = snap.floor;
    out.restore.push(r);
    out.restored.push(c.key);
    keep.add(c.key);
  }
  out.kept = [...keep];

  // ③ 移出：在变量里、不常留、这两条没提到的
  for (const c of all) {
    if (!c.inVars || keep.has(c.key)) continue;
    if (!dry) recordObject(store, config, c.col.id, c.key, c.data, floor, 'ondemand');
    out.evict.push({ collection: c.col.id, path: c.col.path, key: c.key });
    out.evicted.push(c.key);
  }

  // ④ 存在提醒：调回以后仍不在变量里的才列
  const inVarsAfter = new Set(all.filter(c => (c.inVars && keep.has(c.key)) || out.restored.includes(c.key)).map(c => c.key));
  const limitList = (list, n) => {
    const uniq = [];
    for (const x of list) if (!uniq.some(u => u.key === x.key)) uniq.push(x);
    const shown = uniq.slice(0, n).map(titleOf).join('、');
    return uniq.length > n ? `${shown} 等，共 ${uniq.length} 个` : shown;
  };
  const line = (label, list) => { if (list.length && od.remind > 0) out.remind.push(`${label}：${limitList(list, od.remind)}`); };
  const away = list => list.filter(o => o && !inVarsAfter.has(o.key));
  if (chain.length > 1) {
    const up = away(chain.slice(0, -1));
    if (up.length) out.remind.push(`当前地点的上级：${up.map(titleOf).join(' → ')}`);
  }
  line('当前地点的下级', away(all.filter(c => here && c.key !== here.key && textsOf(isObj(c.data) ? c.data[ownerField(c)] : null).some(v => v === here.key || v === here.name))));
  line('在当前地点的', away(all.filter(c => here && c.key !== here.key && textsOf(isObj(c.data) ? c.data[od.locationField] : null).some(v => v === here.key || v === here.name))));
  const odIds = new Set(cols.map(c => c.id));
  const belong = [];
  for (const col of config.collections) {
    if (col.inbox || odIds.has(col.id)) continue;
    const items = getPath(stat, col.path);
    if (!isObj(items)) continue;
    for (const [key, data] of Object.entries(items)) {
      if (isStub(store, col, key) || !isObj(data)) continue;
      const of = col.ownerField || config.recall.ownerField || '归属';
      for (const c of pick(data[of])) belong.push(c);
    }
  }
  line('变量里的人和物所属', away(belong));
  if (left.length) line('提到了、这轮没调回变量的（超过每轮上限）', left);
  for (const a of ambiguous) {
    out.remind.push(`「${a.name}」有好几个同名的，这轮都没调回（要用哪个就写它的编号）：${a.group.map(titleOf).join('、')}`);
    out.skipped.push(...a.group.map(c => c.key));
  }
  out.skipped.push(...left.map(c => c.key));
  return out;
}

/** <存档资料> 里存在提醒那一段（没有就是空字符串） */
export function formatRemind(lines) {
  if (!Array.isArray(lines) || !lines.length) return '';
  return `这些目前不在变量里，只列名字和编号；剧情用到时直接写它的编号，资料会自动回来，不要另建：\n${lines.join('\n')}`;
}
