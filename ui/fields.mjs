// MVU 变量库管理插件 · 控制台「卡设置」里的「字段分层」一块（v0.8 第 11 条，规格书 §9.25.4「字段层级怎么设」、§9.25.26）
// 给这张卡的每组对象（角色、物品……）的每个字段选一层：
//   简要      —— 存档资料的「简要」一档带它（关联出来的对象、向量化找回的对象都按简要放）
//   完整      —— 只在「完整」一档带（点了名的对象）
//   只写不读  —— 模型照常写，插件照常存档、读回，只是不放进 <存档资料>、具名图鉴、读取口
// 名称、别名这几个认对象用的字段（锚点）一直带，不能改；`$` 开头的字段模型本来就看不到（酒馆助手的变量宏会去掉），固定只写不读；
// `_` 开头的字段模型看得到、改不了（MVU 跳过），层级照常选，标一句。
// 层级存在扩展设置里这张卡的设置（profile.fieldLayers），只影响存档和图鉴，不改 MVU 变量、不改字段名。
// 这里不碰酒馆：数据和保存都经 deps（index.js）走。所有内容用 textContent 写。
import { briefFieldsOf, getPath, latestOf } from '../core/core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
export const LAYERS = Object.freeze({ brief: '简要', full: '完整', hidden: '只写不读' });
export const FIELD_MAX = 80;

/** 能设层级的集合：投递口、记事三栏不算 */
export function layerCollections(config) {
  const notesPath = config && config.notes ? config.notes.path : '';
  return (config && Array.isArray(config.collections) ? config.collections : [])
    .filter(c => !c.inbox && !(notesPath && String(c.path).startsWith(`${notesPath}.`)));
}

/**
 * 一组对象有哪些字段：现在变量里的、存档里最新一份的，合在一起（按先出现的顺序，最多 FIELD_MAX 个）。
 * @returns {{ anchors: string[], fields: { name, layer: 'brief'|'full'|'hidden', locked: boolean, note: string }[], sample: object }}
 */
export function fieldRows(col, { stat = null, store = null } = {}) {
  const seen = [];
  const add = o => { if (isObj(o)) for (const k of Object.keys(o)) if (!seen.includes(k)) seen.push(k); };
  const items = stat ? getPath(stat, col.path) : null;
  let sample = null;
  if (isObj(items)) for (const v of Object.values(items)) { if (isObj(v)) { add(v); sample ||= v; } }
  const objs = store && isObj(store.objects) && isObj(store.objects[col.id]) ? store.objects[col.id] : {};
  for (const e of Object.values(objs)) {
    const snap = latestOf(e);
    if (snap && isObj(snap.data)) { add(snap.data); sample ||= snap.data; }
  }
  const anchors = [col.nameField, ...(Array.isArray(col.aliasFields) ? col.aliasFields : [])].filter(Boolean);
  const hidden = new Set(Array.isArray(col.hiddenFields) ? col.hiddenFields : []);
  const merged = {};
  for (const k of seen) merged[k] = true;
  const brief = new Set(briefFieldsOf(col, merged));
  const fields = seen.filter(k => !anchors.includes(k)).slice(0, FIELD_MAX).map(name => {
    if (name.startsWith('$')) return { name, layer: 'hidden', locked: true, note: '$ 开头：模型本来就看不到（酒馆助手的变量宏会去掉），固定只写不读' };
    return { name, layer: hidden.has(name) ? 'hidden' : brief.has(name) ? 'brief' : 'full', locked: false, note: name.startsWith('_') ? '_ 开头：模型看得到、改不了（MVU 跳过对它的更新）' : '' };
  });
  return { anchors, fields, sample, more: Math.max(0, seen.filter(k => !anchors.includes(k)).length - FIELD_MAX) };
}

/** 选了某个字段的层以后，这组对象的简要、只写不读两张表 */
export function nextLayer(rows, name, layer) {
  const brief = [];
  const hidden = [];
  for (const f of rows.fields) {
    const l = f.name === name ? layer : f.layer;
    if (f.locked) continue;
    if (l === 'brief') brief.push(f.name);
    else if (l === 'hidden') hidden.push(f.name);
  }
  return { brief, hidden };
}

/**
 * @param deps { el, button, help, save(path, layer|null): {ok, errors} }
 * @returns {{ node, render(v) }}  v = { cardId, config（补全后的）, stat, store, layers（这张卡存的 fieldLayers）, current }
 */
export function createFieldLayerBlock(deps) {
  const { el, button, help } = deps;
  const node = el('div', 'mvk-con-sec mvk-con-fields');
  node.append(el('div', 'mvk-con-h', '字段分层（存档、图鉴里给模型看哪些）'));
  const warn = el('div', 'mvk-con-warn', '「只写不读」只对写正文的模型有效：不改字段名，不影响 EJS，也不影响 MVU 变量（在场的对象照旧整份发给模型）；层级只管存档资料和图鉴。不清楚这个字段做什么用，就不要动它的层级。');
  const pickLine = el('label', 'mvk-con-num mvk-con-pick');
  const pick = el('select', 'text_pole mvk-con-select');
  pick.setAttribute('aria-label', '看哪一组对象的字段');
  pickLine.append(el('span', '', '哪一组'), pick);
  const info = el('div', 'mvk-con-note');
  const list = el('div', 'mvk-con-list');
  const row = el('div', 'mvk-con-row');
  const resetBtn = button('这一组改回卡作者的', () => { if (v && cur) { deps.save(cur.path, null); } });
  row.append(resetBtn);
  node.append(warn, pickLine, info, list, row, help([
    '简要：存档资料里「简要」一档带的字段——关联出来的对象、向量化找回来的对象都按简要放，所以挑「影响模型怎么描述它、字数又不多」的（身份、现状、公开名号这类）。',
    '完整：只有被点了名的对象才带。没设过的字段都算完整，宁可多读不漏。',
    '只写不读：模型照常写、插件照常存档和读回（对象移出再回来时原样回来），只是不放进存档资料、具名图鉴和读取口。卡作者控制 EJS 开关这类字段适合这一档。',
    '名称、别名用来认出对象，一直带。字段列表来自这段聊天现在的变量和存档；没出现过的字段这里看不到。设置存在这张卡自己的设置里，卡作者参数更新了也不会被冲掉。',
  ]));
  let v = null;
  let cur = null;
  pick.addEventListener('change', () => { render(v, pick.value); });

  function render(next, path) {
    v = next;
    node.hidden = !v || !v.config;
    if (node.hidden) return;
    const cols = layerCollections(v.config);
    const want = path || (cur && cols.some(c => c.path === cur.path) ? cur.path : (cols[0] && cols[0].path));
    cur = cols.find(c => c.path === want) || null;
    pick.replaceChildren(...cols.map(c => { const o = el('option', '', `${c.label || c.id}（${c.path}）`); o.value = c.path; return o; }));
    pick.value = cur ? cur.path : '';
    list.replaceChildren();
    if (!cur) { info.textContent = '这张卡的适配配置里没有能设层级的对象。'; resetBtn.hidden = true; return; }
    const rows = fieldRows(cur, { stat: v.stat, store: v.store });
    const set = v.layers && v.layers[cur.path];
    resetBtn.hidden = !set;
    info.textContent = [
      rows.anchors.length ? `一直带（认对象用）：${rows.anchors.join('、')}。` : '这组对象的键就是名字，一直带。',
      set ? '这一组你单独设过。' : '这一组照卡作者的（没写的按字段名猜简要）。',
      !rows.fields.length ? (v.current ? '这段聊天的变量和存档里还没有这组对象，没有字段可设。' : '这张卡不是当前聊天的卡，看不到它的字段：先切到用它的聊天。') : '',
      rows.more ? `字段太多，只列了前 ${FIELD_MAX} 个（还有 ${rows.more} 个，都算完整）。` : '',
    ].filter(Boolean).join(' ');
    for (const f of rows.fields) {
      const line = el('label', 'mvk-con-num mvk-con-pick');
      const sel = el('select', 'text_pole mvk-con-select');
      sel.setAttribute('aria-label', `字段「${f.name}」的层级`);
      for (const [k, t] of Object.entries(LAYERS)) { const o = el('option', '', t); o.value = k; sel.append(o); }
      sel.value = f.layer;
      sel.disabled = f.locked;
      sel.addEventListener('change', () => {
        const r = deps.save(cur.path, nextLayer(rows, f.name, sel.value));
        if (r && r.ok === false) sel.value = f.layer;
      });
      const name = el('span', '', f.name);
      line.append(name, sel);
      list.append(line);
      if (f.note) list.append(el('div', 'mvk-con-note', f.note));
    }
  }
  return { node, render };
}
