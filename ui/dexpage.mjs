// MVU 变量库管理插件 · 资料库的「图鉴」页签（v0.5 第 5 步 5c，插件规格书 §9.28.2a、§9.28.2b、§9.28.12）
// 资料库里唯一能改东西的一页（驾驶员 12-11 定：存档只读、图鉴可以改）。改的规矩照 §9.28.2b：只能改值，字段、类型、编号锁住；
// 数组、对象类型的字段里面可以加、删项；改了不回写变量（图鉴只放进提示词）。
// 能做的：看、改模板和具名（不限次数）；具名重选或清空参考的模板；用现在的样子刷新（不限次数）；还原成原样；看演变史、把演变史的触发词写进输入框；
// 勾几条具名「做成模板」；把图鉴导出成世界书条目（只交给浏览器下载，不改世界书）；卡作者预置的模板改了能还原。
// 改过的字段（驾驶员 12-12 定）：不记改了什么、改了几次，只机械地和原样的备份比，不一样的字段标「改过」。
// 这里不碰酒馆：数据和写回都经 host（index.js）走，写仓库由 shell/runtime.mjs 管。所有内容用 textContent 写，不拼 HTML。

import {
  allTemplates, listNamed, getNamed, schemaFor, kindOf, editNamed, editCardNamed, refreshNamed, templatizeDraft, saveTemplate,
  exportWorldEntries, presetChanged, presetChanges, isPresetTemplate, restorePresetTemplate, setNamedTemplate, diffFromTemplate,
  restoreNamed, restoreCardNamed, cardNamedChanges,
} from '../core/dex.mjs';
import { buildEvolution, formatEvolution, evolveTrigger } from '../core/evolve.mjs';
import { getPath, latestOf, splitPath } from '../core/core.mjs';
import {
  buildTemplateAsk, parseTemplateReply, buildCorrectAsk, extractCommandBlock, parseCommands, applyCommands, checkCorrection,
  commandsUnder, commandsText, CORRECT_MODES, ASK_WARN_TOKENS,
} from '../core/modelask.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function el(tag, cls, txt) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined && txt !== null) n.textContent = String(txt);
  return n;
}
function btn(label, onClick, cls = 'mvk-dex-btn') {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** 一个值算不算「空」（标黄用）：空文字、空列表、空对象、没有值 */
export function isBlank(v) {
  return v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
}

/** 列表、对象里「加一项」时新项的样子：和样本同一类型的空值（对象保留字段、值清空） */
export function blankLike(sample) {
  switch (kindOf(sample)) {
    case 'number': return 0;
    case 'boolean': return false;
    case 'array': return [];
    case 'object': return Object.fromEntries(Object.entries(sample).map(([k, v]) => [k, blankLike(v)]));
    default: return '';
  }
}

const SCOPE_WORDS = { chat: '这段聊天', card: '这张卡通用', preset: '卡作者预置' };
const SOURCE_WORDS = { edited: '你改过', first: '第一次登场时的样子' };
const changedWord = n => (n ? `你改过 ${n} 项` : '');

/**
 * 图鉴页面的列表（纯数据，测试也用）。
 * @param input { store, config, card, backup }  backup = 副本卡里卡作者预置模板的备份（没有就不给）
 * @returns {{ groups: { id, label, items }[], total: number, templates: object }}
 *   item：{ id, kind: 'template'|'named'|'cardNamed', name, sub, collection, ... }
 */
export function buildDexList({ store, config, card, backup }, display = null) {
  const templates = allTemplates({ store, config, card });
  const tItems = Object.entries(templates).map(([id, t]) => {
    const preset = isPresetTemplate({ backup, config, id });
    const changed = preset && presetChanged({ backup, config, card, id });
    const where = preset ? (changed ? '卡作者预置 · 你改过' : '卡作者预置') : SCOPE_WORDS[t.scope];
    return { id, kind: 'template', name: t.name, collection: t.collection, scope: t.scope, preset, changed, keywords: t.keywords,
      sub: [id, where, t.collection ? `集合：${t.collection}` : ''].filter(Boolean).join(' · ') };
  });
  const named = (store && config ? listNamed(store, config) : []).map(n => ({
    id: `${n.collection}/${n.key}`, kind: 'named', name: n.name, key: n.key, collection: n.collection, aliases: n.aliases, template: n.template,
    keywords: n.aliases, sub: [display ? null : n.key, `第 ${n.floor} 层登场`, changedWord(n.changed.length), n.template ? `参考 ${n.template}` : ''].filter(Boolean).join(' · '),
  }));
  const cardNamed = [];
  if (card && isObj(card.named)) {
    for (const [col, bag] of Object.entries(card.named)) {
      if (!isObj(bag)) continue;
      for (const [name, e] of Object.entries(bag)) {
        if (!isObj(e)) continue;
        const ch = cardNamedChanges(e);
        cardNamed.push({ id: `card:${col}/${name}`, kind: 'cardNamed', name, collection: col, keywords: Array.isArray(e.aliases) ? e.aliases : [],
          template: typeof e.template === 'string' ? e.template : '', sub: [`集合：${col}`, ch.known ? changedWord(ch.changed.length) : ch.edited ? '你改过' : '', e.template ? `参考 ${e.template}` : ''].filter(Boolean).join(' · ') });
      }
    }
  }
  const groups = [
    { id: 'template', label: '模板', items: tItems },
    { id: 'named', label: '具名 · 这段聊天', items: named },
    { id: 'cardNamed', label: '具名 · 这张卡通用', items: cardNamed },
  ];
  return { groups, total: tItems.length + named.length + cardNamed.length, templates };
}

/** 按名字、编号、关键词／别名找 */
export function filterDex(items, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items;
  return items.filter(it => [it.name, it.id, it.key, ...(it.keywords || [])].some(s => typeof s === 'string' && s.toLowerCase().includes(q)));
}

// ───────── 字段表单：只能改值；数组、对象里面可以加、删项（§9.28.2b） ─────────

/**
 * 给一个值建编辑框。返回 { node, get() }。
 * opts：{ top: 是不是第一层字段（第一层不能加删键）, onChange }
 */
function editorFor(value, opts) {
  const kind = kindOf(value);
  const wrap = el('div', `mvk-dex-field mvk-dex-${kind}`);
  const mark = () => wrap.classList.toggle('mvk-dex-blank', isBlank(get()));
  const changed = () => { mark(); opts.onChange(); };
  let get;
  if (kind === 'string' || kind === 'null') {
    const long = typeof value === 'string' && (value.length > 40 || value.includes('\n'));
    const input = el(long ? 'textarea' : 'input', 'text_pole mvk-dex-input');
    if (!long) input.type = 'text';
    if (long) input.rows = Math.min(8, Math.max(2, Math.ceil(value.length / 40)));
    input.value = value === null || value === undefined ? '' : String(value);
    // 引用只换显示名，保存时不能把显示名写回原始字段。
    const label = opts.display?.clean(input.value);
    if (label != null && label !== input.value) {
      input.value = label;
      input.readOnly = true;
      input.title = '此处显示关联名称，保存时保留原引用';
    }
    if (kind === 'null') input.placeholder = '（空，填什么都行）';
    input.addEventListener('input', changed);
    wrap.append(input);
    get = () => input.readOnly ? value : (kind === 'null' && input.value === '' ? null : input.value);
  } else if (kind === 'number') {
    const input = el('input', 'text_pole mvk-dex-input mvk-dex-num');
    input.type = 'number';
    input.step = 'any';
    input.value = String(value);
    input.addEventListener('input', changed);
    wrap.append(input);
    get = () => (input.value.trim() === '' ? NaN : Number(input.value));
  } else if (kind === 'boolean') {
    const sel = el('select', 'text_pole mvk-dex-input');
    for (const [v, t] of [['true', '是'], ['false', '否']]) { const o = el('option', '', t); o.value = v; sel.append(o); }
    sel.value = String(!!value);
    sel.addEventListener('change', changed);
    wrap.append(sel);
    get = () => sel.value === 'true';
  } else if (kind === 'array') {
    const list = el('div', 'mvk-dex-list');
    const rows = [];
    const sample = value.length ? value[0] : '';
    const addRow = v => {
      const row = el('div', 'mvk-dex-row');
      const ed = editorFor(v, { display: opts.display, onChange: changed });
      const entry = { row, ed };
      row.append(ed.node, btn('删', () => { rows.splice(rows.indexOf(entry), 1); row.remove(); list.replaceChildren(...rows.map(r => r.row)); changed(); }, 'mvk-dex-btn mvk-dex-del'));
      rows.push(entry);
      list.append(row);
    };
    value.forEach(addRow);
    wrap.append(list, btn('加一项', () => { addRow(blankLike(sample)); changed(); }, 'mvk-dex-btn mvk-dex-add'));
    get = () => rows.map(r => r.ed.get());
  } else { // object
    const list = el('div', 'mvk-dex-list');
    const rows = [];
    const sample = Object.values(value)[0];
    const addRow = (k, v) => {
      const row = el('div', 'mvk-dex-row mvk-dex-kv');
      const ed = editorFor(v, { display: opts.display, onChange: changed });
      const entry = { k, row, ed };
      row.append(el('span', 'mvk-dex-key', opts.display?.clean(k) ?? k), ed.node);
      if (!opts.top) row.append(btn('删', () => { rows.splice(rows.indexOf(entry), 1); row.remove(); list.replaceChildren(...rows.map(r => r.row)); changed(); }, 'mvk-dex-btn mvk-dex-del'));
      rows.push(entry);
      list.append(row);
    };
    for (const [k, v] of Object.entries(value)) addRow(k, v);
    wrap.append(list);
    if (!opts.top) {
      const add = el('div', 'mvk-dex-addkey');
      const keyIn = el('input', 'text_pole mvk-dex-input');
      keyIn.type = 'text';
      keyIn.placeholder = '新的键名';
      keyIn.setAttribute('aria-label', '新的键名');
      add.append(keyIn, btn('加一个键', () => {
        const k = keyIn.value.trim();
        if (!k || rows.some(r => r.k === k)) { keyIn.focus(); return; }
        addRow(k, sample === undefined ? '' : blankLike(sample));
        keyIn.value = '';
        changed();
      }, 'mvk-dex-btn mvk-dex-add'));
      wrap.append(add);
    }
    get = () => Object.fromEntries(rows.map(r => [r.k, r.ed.get()]));
  }
  mark();
  return { node: wrap, get };
}

/**
 * 整条内容的表单：第一层字段一行一个（名字锁住），模板多一栏「填写建议」，具名标出和模板不一样的字段；
 * changed（字段名的集合）里的字段标「改过」（和原样的备份机械比对出来的）。
 * @returns {{ node, getData(), getHints() }}
 */
function buildForm(data, { display, hints = null, templateData = null, changed = null, onChange }) {
  const box = el('div', 'mvk-dex-form');
  const rows = [];
  const differs = templateData ? new Set(diffFromTemplate(data, templateData)) : null;
  for (const [k, v] of Object.entries(isObj(data) ? data : {})) {
    const row = el('div', 'mvk-dex-top');
    const head = el('div', 'mvk-dex-top-head');
    head.append(el('span', 'mvk-dex-key', display?.clean(k) ?? k));
    if (changed && changed.has(k)) head.append(el('span', 'mvk-badge mvk-dex-changed', '改过'));
    if (differs && differs.has(k)) {
      const tv = display ? display.clean(templateData[k]) : templateData[k];
      head.append(el('span', 'mvk-badge mvk-dex-diff', tv === undefined ? '模板里没有这一项' : `和模板不同（模板：${typeof tv === 'string' ? tv : JSON.stringify(tv)}）`));
    }
    const ed = editorFor(v, { display, top: true, onChange });
    row.append(head, ed.node);
    let hintIn = null;
    if (hints) {
      hintIn = el('input', 'text_pole mvk-dex-input mvk-dex-hint');
      hintIn.type = 'text';
      hintIn.placeholder = '填写建议：这一项怎么写、格式、取值范围';
      hintIn.setAttribute('aria-label', `「${k}」的填写建议`);
      hintIn.value = typeof hints[k] === 'string' ? hints[k] : '';
      hintIn.addEventListener('input', onChange);
      row.append(hintIn);
    }
    rows.push({ k, ed, hintIn });
    box.append(row);
  }
  return {
    node: box,
    getData: () => Object.fromEntries(rows.map(r => [r.k, r.ed.get()])),
    getHints: () => Object.fromEntries(rows.map(r => [r.k, r.hintIn ? r.hintIn.value : ''])),
  };
}

const splitWords = s => String(s || '').split(/[,，、\n]/).map(x => x.trim()).filter(Boolean);

/**
 * 把图鉴页面挂到 container 里。
 * @param host {
 *   load(): { store, config, card, backup, schema, stat } —— 当前聊天的数据（store、card 只读用；改要走 edit）
 *   edit(fn): fn(store, config, card) 在这里面改，返回 { cardChanged? }；外壳存仓库、存「这张卡通用」。返回 fn 的结果，出错返回 null
 *   restore(id)?: 卡作者预置的模板还原（外壳拿备份）—— 不给就用 edit + restorePresetTemplate
 *   toInput(text): 写进聊天输入框；exportEntries(entries): 交给浏览器下载；confirm(lines): Promise<boolean>；notify(level, text)；openArchive(key)
 * }
 * @returns {{ update(): void, open(id): boolean, destroy(): void }}
 */
export function mountDexPage(container, host, display = null) {
  const shown = value => display ? display.clean(value) : value;
  let destroyed = false;
  const state = { selected: null, query: '', picks: new Set(), draft: null, dirty: false, evo: null, issues: [], fix: null, asking: false };
  let data = host.load();
  let list = buildDexList(data, display);

  const root = el('section', 'mvk-root mvk-dex');
  root.setAttribute('aria-label', '图鉴');
  const head = el('header', 'mvk-head');
  const title = el('div', 'mvk-title');
  const badge = el('span', 'mvk-readonly mvk-dex-editable', '可以改 · 不回写变量');
  title.append(el('strong', 'mvk-title-main', '图鉴'), badge);
  const search = el('input', 'mvk-search');
  search.type = 'search';
  search.placeholder = '按名字、编号、关键词查找';
  search.setAttribute('aria-label', '按名字、编号、关键词查找');
  search.addEventListener('input', () => { state.query = search.value; renderList(); });
  const tools = el('div', 'mvk-dex-tools');
  const makeBtn = btn('把勾选的做成模板', () => startDraft());
  const modelMakeBtn = btn('让模型做成模板', () => startModelDraft());
  const exportBtn = btn('导出成世界书条目', () => doExport());
  tools.append(makeBtn, modelMakeBtn, exportBtn);
  // 专用图鉴不进入普通列表、关键词召回或世界书导出。
  if (typeof window !== 'undefined' && window.__mvkPowerDex?.()) {
    const panel = el('details','mvk-note');
    panel.append(el('summary','','Ero Power 法则图鉴'));
    panel.addEventListener('toggle', () => {
      if (!panel.open) return;
      const rules = window.__mvkPowerDex?.() || [];
      panel.replaceChildren(panel.firstChild, el('p','','在手机的 Ero Power 中编辑。只有开启的法则进入当前变量。'));
      for (const r of rules) panel.append(el('p','',(r.on ? '生效 · ' : '关闭 · ') + r.name + '　' + (r.on ? r.live : r.effect)));
    });
    head.append(panel);
  }
  head.append(title, search, tools);
  const note = el('p', 'mvk-note mvk-dex-state');
  const body = el('div', 'mvk-body');
  const listPane = el('nav', 'mvk-listpane');
  const detail = el('article', 'mvk-detail');
  detail.tabIndex = -1;
  body.append(listPane, detail);
  root.append(head, note, body);
  container.replaceChildren(root);

  const allItems = () => list.groups.flatMap(g => g.items);
  const find = id => allItems().find(it => it.id === id) || null;
  const touch = () => { state.dirty = true; };

  // 自动存档关着时（有配置但没打开）这段聊天的仓库不存（runtime.editDex 给一个空仓库），
  // 所以这段聊天的具名、模板只能看：不给保存、刷新、校正、勾选做模板，免得「保存好了」其实没存
  const chatLocked = () => !data.active;
  const LOCK_NOTE = '这张卡没开自动存档：这段聊天的图鉴（具名、存在这段聊天的模板）只能看，改了存不进去；要改先到控制台「这张卡 · 卡设置」打开自动存档。「这张卡通用」的、卡作者预置的模板照常能改。';
  const lockForm = node => {
    const walk = n => [n, ...Array.from(n.children || []).flatMap(walk)];
    const all = typeof node.querySelectorAll === 'function' ? Array.from(node.querySelectorAll('input, textarea, select, button')) : walk(node).filter(n => /^(input|textarea|select|button)$/i.test(n.tag || n.tagName || ''));
    for (const x of all) x.disabled = true;
    return node;
  };

  function stateNote() {
    const c = data.config;
    if (!c) return '这张卡没开自动存档（或还没适配），图鉴不工作；下面只能看卡作者预置的模板。';
    if (chatLocked()) return LOCK_NOTE;
    if (!c.dex || !c.dex.enabled) return '这张卡的图鉴没打开：不会自动建具名，也不往提示词里放。下面的内容还可以看、可以改。';
    return '';
  }

  function renderList() {
    note.textContent = stateNote();
    note.hidden = !note.textContent;
    badge.textContent = chatLocked() ? '这段聊天的只能看' : '可以改 · 不回写变量';
    const keep = listPane.scrollTop;
    listPane.replaceChildren();
    if (!list.total) {
      const box = el('div', 'mvk-empty');
      box.append(el('p', 'mvk-empty-head', '图鉴还是空的'), el('p', 'mvk-empty-more', '对象第一次登场时会自动建具名；卡作者预置的、你做的模板也列在这里。'));
      listPane.append(box);
    }
    for (const g of list.groups) {
      const items = filterDex(g.items, state.query);
      if (!items.length) continue;
      const sec = el('div', 'mvk-group');
      sec.append(el('h3', 'mvk-group-title', `${g.label} · ${items.length}`));
      for (const it of items) {
        const row = el('div', 'mvk-dex-item');
        if (it.kind === 'named' && !chatLocked()) {
          const cb = el('input', 'mvk-dex-pick');
          cb.type = 'checkbox';
          cb.checked = state.picks.has(it.id);
          cb.setAttribute('aria-label', `勾选「${it.name}」用来做模板`);
          cb.addEventListener('change', () => { if (cb.checked) state.picks.add(it.id); else state.picks.delete(it.id); renderTools(); });
          row.append(cb);
        }
        const b = el('button', 'mvk-item');
        b.type = 'button';
        if (state.selected === it.id && !state.draft) b.setAttribute('aria-current', 'true');
        const line = el('span', 'mvk-item-main');
        line.append(el('span', 'mvk-item-name', shown(it.name)));
        if (it.kind === 'template' && it.changed) line.append(el('span', 'mvk-badge', '改过'));
        b.append(line, el('span', 'mvk-item-sub', shown(it.sub)));
        b.addEventListener('click', () => select(it.id));
        row.append(b);
        sec.append(row);
      }
      listPane.append(sec);
    }
    if (list.total && !listPane.children.length) {
      const box = el('div', 'mvk-empty');
      box.append(el('p', 'mvk-empty-head', '没有找到'), el('p', 'mvk-empty-more', `没有名字、编号、关键词里带「${state.query}」的图鉴。`));
      listPane.append(box);
    }
    listPane.scrollTop = keep;
    renderTools();
  }
  function renderTools() {
    makeBtn.hidden = state.picks.size === 0 || chatLocked();
    makeBtn.textContent = `把勾选的 ${state.picks.size} 条做成模板`;
    modelMakeBtn.hidden = state.picks.size === 0 || chatLocked() || typeof host.askModel !== 'function';
    modelMakeBtn.disabled = state.asking;
    modelMakeBtn.textContent = state.asking ? '正在问模型…' : `让模型把这 ${state.picks.size} 条做成模板`;
    exportBtn.hidden = list.total === 0;
  }

  function select(id) {
    state.selected = id; state.draft = null; state.dirty = false; state.evo = null; state.issues = []; state.fix = null;
    renderList(); renderDetail();
    detail.focus({ preventScroll: true });
  }
  function closeDetail() { state.selected = null; state.draft = null; state.dirty = false; renderList(); renderDetail(); }

  function bar() {
    const b = el('div', 'mvk-detail-bar');
    b.append(btn('← 返回列表', closeDetail, 'mvk-back'), btn('收起', closeDetail, 'mvk-close'));
    return b;
  }
  let issueSlot = null;
  /** 核对结果放的地方：每次画详情时建一个，保存没通过时只重画这一块（表单里改到一半的不丢） */
  function issuesBox() {
    issueSlot = el('div', 'mvk-dex-issues-slot');
    const box = issuesList();
    if (box) issueSlot.append(box);
    return issueSlot;
  }
  function issuesList() {
    if (!state.issues.length) return null;
    const box = el('div', 'mvk-dex-issues');
    box.setAttribute('role', 'alert');
    const errs = state.issues.filter(i => i.level === 'error');
    box.append(el('p', 'mvk-dex-issues-h', errs.length ? '没有保存，下面这些要改：' : '已保存。提醒：'));
    for (const i of state.issues) box.append(el('div', `mvk-dex-issue mvk-dex-${i.level}`, `${i.path}：${i.message}`));
    return box;
  }
  function headBox(name, meta) {
    const h = el('header', 'mvk-detail-head');
    h.append(el('h2', 'mvk-detail-name', name), el('p', 'mvk-detail-meta', meta));
    return h;
  }
  /** 参考哪个模板：同一个集合的和没指定集合的模板，加「不参考模板」 */
  function templatePicker(item, onPick) {
    const line = el('label', 'mvk-dex-tpl');
    const sel = el('select', 'text_pole mvk-dex-input');
    sel.setAttribute('aria-label', '参考哪个模板');
    const none = el('option', '', '（不参考模板）');
    none.value = '';
    sel.append(none);
    for (const [id, t] of Object.entries(list.templates)) {
      if (t.collection && t.collection !== item.collection) continue;
      const o = el('option', '', `${t.name}（${id}）`);
      o.value = id;
      sel.append(o);
    }
    sel.value = item.template && list.templates[item.template] ? item.template : '';
    sel.addEventListener('change', () => onPick(sel.value));
    line.append(el('span', '', '参考模板'), sel);
    return line;
  }
  function schemaOf(collection, key) { return data.schema ? schemaFor(data.schema, data.config, collection, key) : null; }

  /** 改图鉴：经外壳写回，然后按新数据重画；有 error 的话保留表单、列出来 */
  function commit(fn, okText) {
    if (destroyed) return null;
    const r = host.edit(fn);
    if (!r) { host.notify('error', '没能保存（详情见浏览器控制台）。'); return null; }
    state.issues = Array.isArray(r.issues) ? r.issues : [];
    if (r.ok === false) {
      if (!state.issues.length) host.notify('error', r.reason || '没能保存。');
      renderIssuesOnly();
      return r;
    }
    state.dirty = false;
    data = host.load();
    list = buildDexList(data, display);
    if (r.id && !find(state.selected)) state.selected = r.id;
    renderList(); renderDetail();
    if (okText) host.notify('success', okText);
    return r;
  }
  function renderIssuesOnly() {
    if (!issueSlot) return;
    const box = issuesList();
    issueSlot.replaceChildren(...(box ? [box] : []));
  }

  function renderDetail() {
    detail.replaceChildren();
    root.classList.toggle('mvk-has-selection', !!(state.draft || state.selected));
    if (state.draft) { renderDraft(); return; }
    const it = state.selected ? find(state.selected) : null;
    if (!it) {
      if (state.selected) state.selected = null;
      const box = el('div', 'mvk-empty');
      box.append(el('p', 'mvk-empty-head', list.total ? '选一条查看、修改' : '还没有图鉴'), el('p', 'mvk-empty-more', '改的规矩：只能改值；字段名、类型、编号不能改；列表、对象里面可以加、删项。改了不回写变量，只影响放进提示词的图鉴。'));
      detail.append(box);
      root.classList.remove('mvk-has-selection');
      return;
    }
    detail.append(bar());
    if (it.kind === 'template') renderTemplate(it);
    else if (it.kind === 'named') renderNamed(it);
    else renderCardNamed(it);
  }

  function renderTemplate(it) {
    const t = list.templates[it.id];
    detail.append(headBox(t.name, it.sub));
    if (it.preset) detail.append(el('p', 'mvk-note', it.changed
      ? '这是卡作者预置的模板，你改过（标「改过」的是和卡作者原样不一样的地方）。改的是这张卡通用里的一份镜像；可以点「还原成卡作者的」改回来。'
      : '这是卡作者预置的模板。改了会存成这张卡通用里的一份镜像（编号不变），卡作者的原样留着，随时能还原。'));
    const nameIn = el('input', 'text_pole mvk-dex-input');
    nameIn.type = 'text'; nameIn.value = t.name; nameIn.setAttribute('aria-label', '模板名字'); nameIn.addEventListener('input', touch);
    const kwIn = el('input', 'text_pole mvk-dex-input');
    kwIn.type = 'text'; kwIn.value = t.keywords.join('、'); kwIn.placeholder = '关键词，用顿号或逗号隔开'; kwIn.setAttribute('aria-label', '关键词'); kwIn.addEventListener('input', touch);
    const pc = it.preset ? presetChanges({ backup: data.backup, config: data.config, card: data.card, id: it.id }) : null;
    const meta = el('div', 'mvk-dex-meta');
    for (const [label, input, diff] of [['名字', nameIn, pc && pc.name], ['关键词', kwIn, pc && pc.keywords]]) {
      const l = el('label', 'mvk-dex-line');
      l.append(el('span', 'mvk-dex-key', label), input);
      if (diff) l.append(el('span', 'mvk-badge mvk-dex-changed', '改过'));
      meta.append(l);
    }
    const form = buildForm(t.data, { display, hints: t.hints, changed: pc ? new Set(pc.fields) : null, onChange: touch });
    if (t.scope === 'chat' && chatLocked()) {
      detail.append(el('p', 'mvk-note', '只能看：这张卡没开自动存档（见上面）。'), lockForm(meta), lockForm(form.node));
      return;
    }
    const box = issuesBox();
    const actions = el('div', 'mvk-dex-actions');
    actions.append(btn('保存', () => {
      const draft = { name: nameIn.value, keywords: splitWords(kwIn.value), collection: t.collection, data: form.getData(), hints: form.getHints(), from: t.from };
      const scope = t.scope === 'chat' ? 'chat' : 'card'; // 卡作者预置的：存成这张卡通用里的镜像
      commit((store, config, card) => {
        const r = saveTemplate({ store, config, card, draft, original: t.data, id: it.id, scope, source: it.preset ? 'preset' : (t.source || 'manual') });
        return { ...r, cardChanged: r.ok && scope === 'card' };
      }, '模板已保存。');
    }, 'mvk-dex-btn mvk-dex-primary'));
    if (it.preset && it.changed) {
      actions.append(btn('还原成卡作者的', () => {
        host.confirm([`把模板「${t.name}」（${it.id}）还原成卡作者预置的样子？`, '你改的内容会被盖掉。']).then(yes => {
          if (!yes) return;
          commit((store, config, card) => ({ ...restorePresetTemplate({ backup: data.backup, config: config || data.config, card, id: it.id }), cardChanged: true }), '已还原成卡作者的。');
        });
      }));
    }
    detail.append(...[meta, box, form.node, actions].filter(Boolean));
  }

  function renderNamed(it) {
    const n = getNamed(data.store, data.config, it.collection, it.key);
    if (!n) { detail.append(el('p', 'mvk-note', '这条具名已经不在了（可能楼层被删、回退了）。')); return; }
    const tpl = n.template && list.templates[n.template] ? list.templates[n.template] : null;
    detail.append(headBox(shown(n.name), [`集合：${n.collection}`, ...(display ? [] : [`编号 ${n.key}`]), `第 ${n.floor} 层登场`, n.changed.length ? changedWord(n.changed.length) : SOURCE_WORDS.first].join(' · ')));
    if (n.aliases.length) detail.append(el('p', 'mvk-detail-meta', `又名 ${n.aliases.join('、')}`));
    if (n.changed.length) detail.append(el('p', 'mvk-note', '标「改过」的是和原样（第一次登场时的备份）不一样的项。改、刷新都不限次数，随时能「还原成原样」。'));
    if (chatLocked()) {
      // 只能看：表单锁住，只留看演变史、去存档里看
      detail.append(el('p', 'mvk-note', '只能看：这张卡没开自动存档（见上面）。'));
      const form = buildForm(n.data, { display, templateData: tpl ? tpl.data : null, changed: new Set(n.changed), onChange: touch });
      const actions = el('div', 'mvk-dex-actions');
      actions.append(
        btn(state.evo === n.key ? '收起演变史' : '看演变史', () => { state.evo = state.evo === n.key ? null : n.key; renderDetail(); }),
        btn('去存档里看', () => host.openArchive(n.key)));
      detail.append(lockForm(form.node), actions);
      if (state.evo === n.key) {
        const evo = buildEvolution({ store: data.store, config: data.config, key: n.key, collection: n.collection });
        detail.append(el('h3', 'mvk-group-title', '演变史'), el('pre', 'mvk-dex-evo', evo ? shown(formatEvolution(evo, data.config).text) : '存档里没有这个对象，拼不出演变史。'));
      }
      return;
    }
    detail.append(templatePicker({ collection: n.collection, template: n.template }, id => {
      commit((store, config, card) => setNamedTemplate({ store, card, scope: 'chat', collection: n.collection, key: n.key, template: id }), id ? '参考模板改好了。' : '已经不参考模板了。');
    }));
    const box = issuesBox();
    const form = buildForm(n.data, { display, templateData: tpl ? tpl.data : null, changed: new Set(n.changed), onChange: touch });
    const actions = el('div', 'mvk-dex-actions');
    actions.append(btn('保存修改', () => {
      const edited = form.getData();
      commit((store, config) => editNamed({ store, config, collection: n.collection, key: n.key, data: edited, schema: schemaOf(n.collection, n.key) }), '已保存（存档不动，变量不动）。');
    }, 'mvk-dex-btn mvk-dex-primary'));
    const refresh = btn('用现在的样子刷新', () => {
      host.confirm([`用「${n.name}」现在的样子替换这条具名的内容？`, '取现在变量里（不在变量里就取存档最新）的样子。刷新几次都行；原样有备份，随时能还原。'])
        .then(yes => {
          if (!yes) return;
          commit((store, config, card) => {
            const col = config.collections.find(c => c.id === n.collection);
            const inVars = col && isObj(getPath(data.stat || {}, col.path)) ? getPath(data.stat || {}, col.path)[n.key] : undefined;
            const entry = store.objects[n.collection] && store.objects[n.collection][n.key];
            const latest = entry ? latestOf(entry) : null;
            const now = isObj(inVars) ? clone(inVars) : latest ? latest.data : null;
            return refreshNamed({ store, config, collection: n.collection, key: n.key, data: now, card });
          }, '刷新好了。');
        });
    });
    actions.append(refresh);
    if (n.changed.length) {
      actions.append(btn('还原成原样', () => {
        host.confirm([`把「${n.name}」还原成原样（第一次登场时的备份）？`, `标「改过」的 ${n.changed.length} 项会改回去。`]).then(yes => {
          if (!yes) return;
          commit(store => restoreNamed({ store, collection: n.collection, key: n.key }), '已还原成原样。');
        });
      }));
    }
    actions.append(
      btn(state.evo === n.key ? '收起演变史' : '看演变史', () => { state.evo = state.evo === n.key ? null : n.key; renderDetail(); }),
      btn('写进输入框', () => { host.toInput(evolveTrigger(n.key, n.name)); host.notify('info', '已把演变史的触发词写进输入框：发出去时插件会把它的演变史放进提示词。'); }),
      btn('去存档里看', () => host.openArchive(n.key)));
    const fixCtx = { id: it.id, kind: 'named', collection: n.collection, key: n.key, name: n.name, data: n.data, template: n.template, schema: schemaOf(n.collection, n.key) };
    if (typeof host.askModel === 'function') actions.append(fixToggle(fixCtx));
    detail.append(...[box, form.node, actions].filter(Boolean));
    if (state.fix && state.fix.id === it.id) detail.append(fixPanel(fixCtx));
    if (state.evo === n.key) {
      const evo = buildEvolution({ store: data.store, config: data.config, key: n.key, collection: n.collection });
      const pre = el('pre', 'mvk-dex-evo', evo ? shown(formatEvolution(evo, data.config).text) : '存档里没有这个对象，拼不出演变史。');
      detail.append(el('h3', 'mvk-group-title', '演变史（发消息时带上触发词，放进提示词的就是这一段）'), pre);
    }
  }

  function renderCardNamed(it) {
    const e = data.card && data.card.named && data.card.named[it.collection] && data.card.named[it.collection][it.name];
    if (!isObj(e)) { detail.append(el('p', 'mvk-note', '这条具名已经不在了。')); return; }
    const tpl = e.template && list.templates[e.template] ? list.templates[e.template] : null;
    const ch = cardNamedChanges(e);
    detail.append(headBox(it.name, it.sub), el('p', 'mvk-note', '这张卡通用的具名：换了聊天也在，提到它而这段聊天里还没有同名对象时放进提示词。'));
    if (ch.known && ch.changed.length) detail.append(el('p', 'mvk-note', '标「改过」的是和原样（复制进来时的备份）不一样的项。改不限次数，随时能「还原成原样」。'));
    if (!ch.known && ch.edited) detail.append(el('p', 'mvk-note', '这条是旧版改过的，当时没留原样：标不出改了哪几项，也不能还原。'));
    detail.append(templatePicker({ collection: it.collection, template: e.template || '' }, id => {
      commit((store, config, card) => setNamedTemplate({ store, card, scope: 'card', collection: it.collection, key: it.name, template: id }), id ? '参考模板改好了。' : '已经不参考模板了。');
    }));
    const box = issuesBox();
    const form = buildForm(e.data, { display, templateData: tpl ? tpl.data : null, changed: new Set(ch.changed), onChange: touch });
    const actions = el('div', 'mvk-dex-actions');
    actions.append(btn('保存修改', () => {
      const edited = form.getData();
      commit((store, config, card) => ({ ...editCardNamed({ card, collection: it.collection, name: it.name, data: edited, schema: schemaOf(it.collection, '') }), cardChanged: true }), '已保存。');
    }, 'mvk-dex-btn mvk-dex-primary'));
    if (ch.known && ch.changed.length) {
      actions.append(btn('还原成原样', () => {
        host.confirm([`把「${it.name}」还原成原样（复制进来时的备份）？`, `标「改过」的 ${ch.changed.length} 项会改回去。`]).then(yes => {
          if (!yes) return;
          commit((store, config, card) => restoreCardNamed({ card, config: config || data.config, collection: it.collection, name: it.name }), '已还原成原样。');
        });
      }));
    }
    const fixCtx = { id: it.id, kind: 'cardNamed', collection: it.collection, key: it.name, name: it.name, data: e.data, template: e.template || '', schema: schemaOf(it.collection, '') };
    if (typeof host.askModel === 'function') actions.append(fixToggle(fixCtx));
    detail.append(...[box, form.node, actions].filter(Boolean));
    if (state.fix && state.fix.id === it.id) detail.append(fixPanel(fixCtx));
  }

  // ───────── 校正（§9.28.2c）：选对象 → 一句话说哪里不对 → 模型回 MVU 更新指令 → 在副本上预览 → 玩家确认才写 ─────────
  function fixToggle(fc) {
    const open = state.fix && state.fix.id === fc.id;
    return btn(open ? '收起校正' : '让模型校正', () => {
      state.fix = open ? null : { id: fc.id, target: 'dex', mode: 'fix', note: '', template: fc.template || '', reply: '', error: '', commands: '', check: null, live: null, busy: false };
      renderDetail();
    });
  }
  const colPath = collection => {
    const col = data.config && data.config.collections ? data.config.collections.find(c => c.id === collection) : null;
    return col ? splitPath(col.path) : [collection];
  };
  let fixSlot = null;
  function fixPanel(fc) {
    fixSlot = el('section', 'mvk-dex-fix');
    fixSlot.setAttribute('aria-label', '让模型校正');
    drawFix(fc);
    return fixSlot;
  }
  function drawFix(fc) {
    const f = state.fix;
    if (!fixSlot || !f) return;
    fixSlot.replaceChildren(el('h3', 'mvk-group-title', `让模型校正「${fc.name}」`));
    const live = fc.kind === 'named' && typeof host.liveTarget === 'function' ? host.liveTarget(fc.collection, fc.key) : { reason: '这张卡通用的具名只能改图鉴里这条' };
    if (f.target === 'live' && !Number.isInteger(live.floor)) f.target = 'dex';
    const line = (label, input) => { const l = el('label', 'mvk-dex-line'); l.append(el('span', 'mvk-dex-key', label), input); return l; };
    const select = (pairs, value, aria, onPick) => {
      const s = el('select', 'text_pole mvk-dex-input');
      s.setAttribute('aria-label', aria);
      for (const [v, t] of pairs) { const o = el('option', '', t); o.value = v; s.append(o); }
      s.value = value;
      s.addEventListener('change', () => onPick(s.value));
      return s;
    };
    const targets = [['dex', '图鉴里这条（不动变量）']];
    if (Number.isInteger(live.floor)) targets.push(['live', `最新一层变量里的它（第 ${live.floor} 层，不新建楼层）`]);
    const tSel = select(targets, f.target, '改哪里', v => { f.target = v; f.check = null; f.live = null; drawFix(fc); });
    const tplPairs = [['', '（不参考模板）'], ...Object.entries(list.templates).filter(([, t]) => !t.collection || t.collection === fc.collection).map(([id, t]) => [id, `${t.name}（${id}）`])];
    const tplSel = select(tplPairs, f.template && list.templates[f.template] ? f.template : '', '参考哪个模板', v => { f.template = v; });
    const mSel = select(Object.entries(CORRECT_MODES), f.mode, '校正还是重新生成', v => { f.mode = v; });
    const noteIn = el('textarea', 'text_pole mvk-dex-input');
    noteIn.rows = 2; noteIn.value = f.note; noteIn.placeholder = '哪里不对（可以不写），例如「年龄写成了 200，应该是 20 多岁」'; noteIn.setAttribute('aria-label', '哪里不对');
    noteIn.addEventListener('input', () => { f.note = noteIn.value; });
    const meta = el('div', 'mvk-dex-meta');
    meta.append(line('改哪里', tSel), line('参考模板', tplSel), line('力度', mSel), line('哪里不对', noteIn));
    fixSlot.append(meta);
    if (!Number.isInteger(live.floor) && fc.kind === 'named') fixSlot.append(el('p', 'mvk-note', `不能写进变量：${live.reason}。`));
    fixSlot.append(el('p', 'mvk-note', `「校正」只改不合理的字段；「重新生成」照模板把整条重写一遍（编号不变）。会花 ${typeof host.modelLabel === 'function' ? host.modelLabel() : '模型接口'} 的额度；模型回的东西原样给你看，确认之前什么都不写。`));
    const ask = btn(f.busy ? '正在问模型…' : '发给模型', () => askFix(fc), 'mvk-dex-btn mvk-dex-primary');
    ask.disabled = f.busy;
    const row = el('div', 'mvk-dex-actions');
    row.append(ask);
    fixSlot.append(row);
    if (f.error) { const e = el('div', 'mvk-dex-issues'); e.setAttribute('role', 'alert'); e.append(el('div', 'mvk-dex-issue mvk-dex-error', f.error)); fixSlot.append(e); }
    if (f.reply || f.asked) {
      fixSlot.append(el('h3', 'mvk-group-title', '模型的原话'), el('pre', 'mvk-dex-evo', shown(f.reply) || '（模型什么都没回）'));
    }
    if (f.asked) {
      const cmdIn = el('textarea', 'text_pole mvk-dex-input mvk-dex-cmds');
      cmdIn.rows = Math.min(12, Math.max(3, f.commands.split('\n').length + 1));
      cmdIn.value = f.commands;
      cmdIn.setAttribute('aria-label', '更新指令（可以改）');
      cmdIn.addEventListener('input', () => { f.commands = cmdIn.value; f.check = null; f.live = null; });
      const prow = el('div', 'mvk-dex-actions');
      prow.append(btn('预览', () => previewFix(fc)));
      fixSlot.append(el('h3', 'mvk-group-title', '更新指令（可以改，改完再点预览）'), cmdIn, prow);
    }
    if (f.check) {
      const c = f.check;
      const errs = c.issues.filter(i => i.level === 'error');
      const box = el('div', 'mvk-dex-issues');
      box.append(el('p', 'mvk-dex-issues-h', c.changed.length ? `会改这几项：${c.changed.join('、')}` : '执行完什么都没变。'));
      for (const i of c.issues) box.append(el('div', `mvk-dex-issue mvk-dex-${i.level}`, `${i.where}：${i.message}`));
      if (errs.length) box.append(el('p', 'mvk-dex-issues-h', '有要改的问题：改上面的指令后再预览。'));
      const cmp = el('div', 'mvk-dex-cmp');
      for (const [label, v] of [['改之前', c.before], ['改之后', c.after]]) {
        const col = el('div', 'mvk-dex-cmp-col');
        col.append(el('p', 'mvk-detail-meta', label), el('pre', 'mvk-dex-evo', shown(JSON.stringify(v, null, 2))));
        cmp.append(col);
      }
      const crow = el('div', 'mvk-dex-actions');
      const ok = btn(f.target === 'live' ? `写进第 ${f.live ? f.live.floor : ''} 层的变量` : '存进图鉴', () => commitFix(fc), 'mvk-dex-btn mvk-dex-primary');
      ok.disabled = !!errs.length || !c.changed.length || f.busy;
      crow.append(ok);
      fixSlot.append(box, cmp, crow);
    }
  }
  async function askFix(fc) {
    const f = state.fix;
    const tpl = f.template && list.templates[f.template] ? list.templates[f.template] : null;
    const req = buildCorrectAsk({ path: [...colPath(fc.collection), fc.key], name: fc.name, data: fc.data, template: tpl, note: f.note, mode: f.mode });
    if (req.over && !(await host.confirm([`这次要发的内容估算有 ${req.tokens} token，超过了 ${ASK_WARN_TOKENS}（只提醒，不截断）。`, '还要发吗？']))) return;
    f.busy = true; f.error = ''; drawFix(fc);
    try {
      f.reply = String(await host.askModel({ system: req.system, prompt: req.prompt }) || '');
      f.commands = extractCommandBlock(f.reply);
    } catch (e) { f.error = `没问成：${e && e.message ? e.message : e}`; f.reply = ''; f.commands = ''; }
    f.asked = true; f.busy = false; f.check = null; f.live = null;
    drawFix(fc);
  }
  async function previewFix(fc) {
    const f = state.fix;
    const objPath = [...colPath(fc.collection), fc.key];
    const cmds = parseCommands(f.commands);
    const run = commandsUnder(cmds, objPath);
    f.error = '';
    try {
      if (f.target === 'live') {
        const p = await host.previewLive(commandsText(run));
        f.live = p;
        f.check = checkCorrection({ objPath, cmds, rootBefore: p.rootBefore, rootAfter: p.rootAfter, schema: fc.schema });
      } else {
        const root = {};
        let cur = root;
        objPath.slice(0, -1).forEach(s => { cur = (cur[s] = {}); });
        cur[fc.key] = clone(fc.data);
        const idx = cmds.map((c, i) => (run.includes(c) ? i : -1)).filter(i => i >= 0);
        const r = applyCommands(root, run);
        f.check = checkCorrection({ objPath, cmds, rootBefore: root, rootAfter: r.result, errors: r.errors.map(e => ({ ...e, index: idx[e.index] })), schema: fc.schema });
      }
    } catch (e) { f.error = `预览没成功：${e && e.message ? e.message : e}`; f.check = null; }
    drawFix(fc);
  }
  async function commitFix(fc) {
    const f = state.fix;
    if (!f || !f.check) return;
    if (f.target === 'live') {
      const yes = await host.confirm([`把校正写进第 ${f.live.floor} 层的变量？`, `会改「${fc.name}」的 ${f.check.changed.join('、')}。不新建楼层；存档在这一层记一个「校正写入」。`]);
      if (!yes || destroyed) return;
      f.busy = true; drawFix(fc);
      try { await host.commitLive(f.live, [{ collection: fc.collection, key: fc.key }]); } catch (e) { f.busy = false; f.error = `没写进去：${e && e.message ? e.message : e}`; drawFix(fc); return; }
      state.fix = null;
      data = host.load(); list = buildDexList(data, display);
      renderList(); renderDetail();
      host.notify('success', '校正写进变量了（图鉴这条不变，存档记了「校正写入」）。');
      return;
    }
    const after = f.check.after;
    const r = commit((store, config, card) => (fc.kind === 'named'
      ? editNamed({ store, config, collection: fc.collection, key: fc.key, data: after, schema: fc.schema })
      : { ...editCardNamed({ card, collection: fc.collection, name: fc.key, data: after, schema: fc.schema }), cardChanged: true }), '校正存进图鉴了（变量不动）。');
    if (r && r.ok !== false) { state.fix = null; renderDetail(); }
  }

  // ───────── 模板化：勾几条具名 → 草稿 → 存成模板（手动；或者让模型先写一份草稿，§9.28.2a） ─────────
  async function startModelDraft() {
    if (state.asking) return;
    const items = [...state.picks].map(find).filter(x => x && x.kind === 'named').map(x => ({ collection: x.collection, key: x.key }));
    const base = templatizeDraft({ store: data.store, config: data.config, items });
    if (!base.ok) { host.notify('error', base.reason); return; }
    const col = data.config && data.config.collections ? data.config.collections.find(c => c.id === base.draft.collection) : null;
    const first = getNamed(data.store, data.config, base.draft.collection, base.draft.from[0]);
    const entries = [{ key: first.key, name: first.name, data: first.data }, ...base.others];
    const req = buildTemplateAsk({ collection: base.draft.collection, label: col && col.label ? col.label : '', entries });
    const yes = await host.confirm([
      `把勾选的 ${entries.length} 条具名发给模型（${typeof host.modelLabel === 'function' ? host.modelLabel() : '模型接口'}），让它写一份模板草稿？`,
      `只发这几条的内容和字段名、类型，不发聊天记录。估算 ${req.tokens} token${req.over ? `，超过了 ${ASK_WARN_TOKENS}（只提醒，不截断）` : ''}。`,
      '回来的草稿放进编辑框，你看过、改过再保存；不会自动保存。',
    ]);
    if (!yes) return;
    state.asking = true; renderTools();
    let reply = '';
    let error = '';
    try { reply = String(await host.askModel({ system: req.system, prompt: req.prompt }) || ''); } catch (e) { error = e && e.message ? e.message : String(e); }
    state.asking = false;
    const parsed = error ? { ok: false, reason: `没问成：${error}`, notes: [] } : parseTemplateReply(reply, first.data);
    const draft = parsed.ok
      ? { ...base.draft, name: parsed.draft.name, keywords: parsed.draft.keywords, data: parsed.draft.data, hints: parsed.draft.hints }
      : base.draft; // 模型没给能用的：先放手动的草稿（第一条做底），原话照样给玩家看
    state.draft = { ...draft, others: base.others, original: clone(first.data), model: { reply, error, notes: parsed.notes || [], reason: parsed.ok ? '' : parsed.reason } };
    state.selected = null; state.issues = []; state.dirty = false;
    renderList(); renderDetail();
    detail.focus({ preventScroll: true });
  }
  function startDraft() {
    const items = [...state.picks].map(find).filter(x => x && x.kind === 'named').map(x => ({ collection: x.collection, key: x.key }));
    const r = templatizeDraft({ store: data.store, config: data.config, items });
    if (!r.ok) { host.notify('error', r.reason); return; }
    state.draft = { ...r.draft, others: r.others, original: clone(r.draft.data) };
    state.selected = null; state.issues = []; state.dirty = false;
    renderList(); renderDetail();
    detail.focus({ preventScroll: true });
  }
  function renderDraft() {
    const d = state.draft;
    detail.append(bar(), headBox(d.model ? '做成模板（模型写的草稿）' : '做成模板', `集合：${d.collection} · 用 ${d.from.join('、')} 做底`),
      el('p', 'mvk-note', d.model
        ? '下面是模型写的草稿：典型值、填写建议都可以改。核对只标出问题，存之前你自己看一遍。模型的原话在最下面。'
        : '下面是第一条的内容，改成这一类对象的典型值（名字这类个人的内容留空或写通用的），每一项写上填写建议。别的几条放在最下面对照。'));
    if (d.model && (d.model.reason || d.model.notes.length)) {
      const warn = el('div', 'mvk-dex-issues');
      warn.setAttribute('role', 'alert');
      if (d.model.reason) warn.append(el('p', 'mvk-dex-issues-h', `${d.model.reason}。下面先放第一条的内容，可以手动改。`));
      if (d.model.notes.length) warn.append(el('p', 'mvk-dex-issues-h', '模型的草稿里这些地方要看一下：'));
      for (const t of d.model.notes) warn.append(el('div', 'mvk-dex-issue mvk-dex-warn', t));
      detail.append(warn);
    }
    const nameIn = el('input', 'text_pole mvk-dex-input');
    nameIn.type = 'text'; nameIn.value = d.name || ''; nameIn.placeholder = '如「守卫」'; nameIn.setAttribute('aria-label', '模板名字');
    const kwIn = el('input', 'text_pole mvk-dex-input');
    kwIn.type = 'text'; kwIn.value = Array.isArray(d.keywords) ? d.keywords.join('、') : ''; kwIn.placeholder = '关键词，用顿号或逗号隔开（新对象的名字、身份里有这些词时参考它）'; kwIn.setAttribute('aria-label', '关键词');
    const scopeSel = el('select', 'text_pole mvk-dex-input');
    scopeSel.setAttribute('aria-label', '存到哪');
    for (const [v, t] of [['chat', '这段聊天'], ['card', '这张卡通用（换了聊天也在）']]) { const o = el('option', '', t); o.value = v; scopeSel.append(o); }
    scopeSel.value = data.config && data.config.dex && data.config.dex.scope === 'card' ? 'card' : 'chat';
    const meta = el('div', 'mvk-dex-meta');
    for (const [label, input] of [['名字', nameIn], ['关键词', kwIn], ['存到哪', scopeSel]]) { const l = el('label', 'mvk-dex-line'); l.append(el('span', 'mvk-dex-key', label), input); meta.append(l); }
    const form = buildForm(d.data, { display, hints: d.hints, onChange: touch });
    const box = issuesBox();
    const actions = el('div', 'mvk-dex-actions');
    actions.append(btn('存成模板', () => {
      const draft = { name: nameIn.value, keywords: splitWords(kwIn.value), collection: d.collection, data: form.getData(), hints: form.getHints(), from: d.from };
      const scope = scopeSel.value;
      const r = commit((store, config, card) => {
        const res = saveTemplate({ store, config, card, draft, original: d.original, schema: schemaOf(d.collection, d.from[0]), scope });
        return { ...res, cardChanged: res.ok && scope === 'card' };
      }, '模板已保存，勾选的几条具名改成参考它。');
      if (r && r.ok) { state.draft = null; state.picks.clear(); state.selected = r.id; renderList(); renderDetail(); }
    }, 'mvk-dex-btn mvk-dex-primary'), btn('取消', closeDetail));
    detail.append(...[meta, box, form.node, actions].filter(Boolean));
    if (d.others.length) {
      detail.append(el('h3', 'mvk-group-title', `对照 · ${d.others.length} 条`));
      for (const o of d.others) detail.append(el('p', 'mvk-detail-meta', display ? shown(o.name) : `${o.name}（${o.key}）`), el('pre', 'mvk-dex-evo', shown(JSON.stringify(o.data, null, 2))));
    }
    if (d.model) detail.append(el('h3', 'mvk-group-title', '模型的原话'), el('pre', 'mvk-dex-evo', d.model.error ? `（没问成：${d.model.error}）` : shown(d.model.reply) || '（模型什么都没回）'));
  }

  // ───────── 导出成世界书条目（只下载） ─────────
  function doExport() {
    const named = [
      ...listNamed(data.store || {}, data.config || { collections: [] }).map(n => ({ collection: n.collection, name: n.name, aliases: n.aliases, data: n.data, template: n.template, changed: n.changed })),
      ...Object.entries((data.card && data.card.named) || {}).flatMap(([col, bag]) => Object.values(isObj(bag) ? bag : {}).filter(isObj)
        .map(e => ({ collection: col, name: e.name, aliases: e.aliases || [], data: e.data, template: e.template || '', changed: cardNamedChanges(e).changed }))),
    ];
    // 同名的具名只导出一条（这段聊天的优先）
    const seen = new Set();
    const uniq = named.filter(n => { const k = `${n.collection}/${n.name}`; if (seen.has(k)) return false; seen.add(k); return true; });
    const entries = exportWorldEntries({ templates: list.templates, named: uniq });
    host.exportEntries(entries);
  }

  renderList();
  renderDetail();
  return {
    /** 新消息、换聊天以后：按最新数据重画；正在改的表单不打断（只刷新列表） */
    update() {
      if (destroyed) return;
      data = host.load();
      list = buildDexList(data, display);
      for (const id of [...state.picks]) if (!find(id)) state.picks.delete(id);
      renderList();
      if (!state.dirty && !state.draft && !state.fix) renderDetail();
      else if (!detail.querySelector('[data-mvk-refresh]')) {
        const notice = el('p', 'mvk-con-note', '资料库已刷新，保留了正在编辑的内容。保存前请核对最新记录。');
        notice.dataset.mvkRefresh = '';
        notice.setAttribute('role', 'status');
        detail.prepend(notice);
      }
    },
    /** 从外面打开某一条：模板编号（dex00001）、具名「集合/编号」或只给编号 */
    open(id) {
      const it = find(id) || allItems().find(x => x.key === id) || null;
      if (!it) return false;
      search.value = ''; state.query = '';
      select(it.id);
      return true;
    },
    destroy() { destroyed = true; container.replaceChildren(); },
  };
}
