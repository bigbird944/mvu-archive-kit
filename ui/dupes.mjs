// MVU 变量库管理插件 · 资料库「待处理」页签（第 22c 条，规格书 §9.25.17）
// 列出同名检查撞上的组；每组：名字、编号、版块、在变量里还是存档里、几项简要字段，按钮：
// 忽略、以后再说、删除（每个对象一个）、改名区分（每个对象一个，要写新名字）、合并（选留哪个、并掉哪个，以老版本为准／以新版本为准／手写）、加序号。
// 这里只画页面、收集玩家的选择，真正的处理交给 opts.onAction（runtime.resolveDupe）。

import { mergeData, mergeConflicts } from '../core/dupes.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const show = v => (typeof v === 'string' ? v : JSON.stringify(v));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * @param box  放页面的元素（每次 render 清空重画）
 * @param opts { el, button, groups, labelOf(collection), nameFieldOf(collection), onAction(args) → Promise<{ ok, reason? }> }
 */
export function renderDupes(box, opts) {
  const { el, button } = opts;
  box.replaceChildren();
  const groups = Array.isArray(opts.groups) ? opts.groups : [];
  if (!groups.length) {
    box.append(el('div', 'mvk-con-note', '没有待处理的。每轮回复结束后插件会查一次：两个对象名字一样（或一个的名字是另一个的公开名号），就放到这里让你决定怎么办。'));
    return;
  }
  box.append(el('div', 'mvk-con-note', `有 ${groups.length} 组名字撞上了：可能是模型把同一个人（地方、东西）又建了一份，也可能真是两个同名的。看一下资料再决定；处理时直接改最新一层的变量，不新建楼层，被删、被并掉的在存档里留着。`));
  for (const g of groups) box.append(groupCard(g, opts));
}

function groupCard(g, opts) {
  const { el, button } = opts;
  const card = el('div', 'mvk-dupe');
  const head = el('div', 'mvk-dupe-head');
  head.append(el('strong', '', `「${g.name}」`), el('span', 'mvk-con-note', `${g.members.length} 个对象 · 第 ${g.floor} 层发现${g.snoozed ? ' · 以后再说（不算在条数里）' : ''}`));
  card.append(head);
  const msg = el('div', 'mvk-con-note mvk-dupe-msg');
  msg.hidden = true;
  const run = async args => {
    msg.hidden = false;
    msg.textContent = '处理中…';
    let r;
    try { r = await opts.onAction({ id: g.id, ...args }); } catch (e) { r = { ok: false, reason: e && e.message ? e.message : String(e) }; }
    if (r && r.ok) return; // 成功后外面会重画整页
    msg.textContent = `没办成：${(r && r.reason) || '不知道为什么'}`;
  };

  const sameName = g.members.filter(m => m.name === g.name && opts.nameFieldOf(m.collection));
  for (const m of g.members) card.append(memberCard(m, g, opts, run));

  const tools = el('div', 'mvk-con-row mvk-dupe-tools');
  const mergeBox = el('div', 'mvk-dupe-merge');
  mergeBox.hidden = true;
  const canMerge = g.members.some((a, i) => g.members.some((b, j) => i !== j && a.collection === b.collection));
  if (canMerge) tools.append(button('合并…', () => { mergeBox.hidden = !mergeBox.hidden; if (!mergeBox.hidden && !mergeBox.childElementCount) buildMerge(mergeBox, g, opts, run); }));
  if (sameName.length >= 2) {
    const nums = sameName.map((m, i) => `${m.key} → ${g.name}${i + 1}`).join('，');
    tools.append(button('加序号', () => run({ action: 'number' })));
    tools.lastChild.title = `按先出现的顺序改名：${nums}。适合还不知道姓名的路人（守卫1、守卫2），知道正式姓名后再改。`;
  }
  tools.append(button('忽略', () => run({ action: 'ignore' })));
  tools.lastChild.title = '确实是不同的对象、名字一样也没关系：这一组不再提醒（再多出一个同名的还会提醒）';
  if (!g.snoozed) { tools.append(button('以后再说', () => run({ action: 'later' }))); tools.lastChild.title = '先放着，不算在红点的条数里；下一轮回复后查的时候还会再算进来'; }
  card.append(tools, mergeBox, msg);
  return card;
}

function memberCard(m, g, opts, run) {
  const { el, button } = opts;
  const box = el('div', 'mvk-dupe-member');
  const top = el('div', 'mvk-dupe-mhead');
  top.append(el('strong', '', m.name || m.key), el('span', 'mvk-con-note', `${m.key} · ${opts.labelOf(m.collection)} · ${m.label}`));
  box.append(top);
  if (m.aliases && m.aliases.length) box.append(el('div', 'mvk-con-note', `公开名号：${m.aliases.join('、')}`));
  const nf = opts.nameFieldOf(m.collection);
  // 简要字段：照版块的「简要字段」（去掉公开名号，上面单独列了）；没设的取前 4 项，跳过是否类的开关
  const skip = new Set([nf, ...(opts.aliasFieldsOf ? opts.aliasFieldsOf(m.collection) : [])]);
  const filled = ([k, v]) => !skip.has(k) && v !== '' && v !== null && v !== undefined && typeof v !== 'boolean' && !(Array.isArray(v) && !v.length) && !(isObj(v) && !Object.keys(v).length);
  const data = isObj(m.data) ? m.data : {};
  const want = opts.briefFieldsOf ? opts.briefFieldsOf(m.collection) : [];
  const brief = (want.length ? want.filter(k => k in data).map(k => [k, data[k]]) : Object.entries(data)).filter(filled).slice(0, 6);
  if (brief.length) {
    const ul = el('ul', 'mvk-dupe-brief');
    for (const [k, v] of brief) ul.append(el('li', '', `${k}：${cut(show(v), 60)}`));
    box.append(ul);
  }
  const all = el('details', 'mvk-dupe-all');
  all.append(el('summary', '', '全部资料'), el('pre', '', JSON.stringify(m.data, null, 2)));
  box.append(all);

  const row = el('div', 'mvk-con-row');
  let armed = false;
  const del = button('删除这个', () => {
    if (!armed) { armed = true; del.textContent = '再点一次确认删除'; setTimeout(() => { armed = false; del.textContent = '删除这个'; }, 4000); return undefined; }
    return run({ action: 'delete', target: { collection: m.collection, key: m.key } });
  });
  del.title = m.inVars ? '从变量里删掉这个对象（存档里记「被删除」，还能查到）' : '在存档里记「被删除」（它本来就不在变量里）';
  row.append(del);
  if (nf) {
    const ren = el('div', 'mvk-con-row mvk-dupe-rename');
    ren.hidden = true;
    const input = el('input', 'text_pole');
    input.placeholder = '新名字';
    input.value = m.name;
    ren.append(input, button('改名', () => run({ action: 'rename', target: { collection: m.collection, key: m.key }, name: input.value })), button('取消', () => { ren.hidden = true; }));
    row.append(button('改名区分…', () => { ren.hidden = !ren.hidden; if (!ren.hidden) input.focus(); }));
    row.lastChild.title = '给它换个名字，原来的名字放进公开名号（以后提到旧名还能认出来）';
    box.append(row, ren);
  } else box.append(row);
  return box;
}

/** 合并：选留哪个（默认先出现的）、并掉哪个，三种方式，先看两边不一样的字段和合并结果 */
function buildMerge(box, g, opts, run) {
  const { el, button } = opts;
  const idx = m => g.members.indexOf(m);
  const opt = m => `${m.name}（${m.key} · ${opts.labelOf(m.collection)} · ${m.label}）`;
  const keepSel = el('select', 'text_pole');
  const dropSel = el('select', 'text_pole');
  g.members.forEach((m, i) => keepSel.append(new Option(opt(m), String(i))));
  const modeRow = el('div', 'mvk-con-row mvk-dupe-modes');
  const modes = [['old', '以老版本为准'], ['new', '以新版本为准'], ['manual', '手写']];
  const radios = modes.map(([v, label], i) => {
    const lab = el('label', 'mvk-dupe-mode');
    const r = el('input');
    r.type = 'radio';
    r.name = `mvk-dupe-mode-${g.id}`;
    r.value = v;
    r.checked = i === 0;
    lab.append(r, document.createTextNode(label));
    modeRow.append(lab);
    return r;
  });
  const hint = el('div', 'mvk-con-note');
  const conflicts = el('div', 'mvk-dupe-conflicts');
  const out = el('textarea', 'text_pole mvk-dupe-out');
  out.rows = 10;
  const pickKeep = el('label', 'mvk-con-row mvk-con-pick');
  pickKeep.append(el('span', '', '留下：'), keepSel);
  const pickDrop = el('label', 'mvk-con-row mvk-con-pick');
  pickDrop.append(el('span', '', '并掉：'), dropSel);
  box.append(pickKeep, pickDrop, modeRow, hint, conflicts, el('div', 'mvk-con-note', '合并结果（选「手写」时可以直接改）：'), out);

  const keepM = () => g.members[Number(keepSel.value)];
  const dropM = () => g.members[Number(dropSel.value)];
  const mode = () => (radios.find(r => r.checked) || radios[0]).value;
  function fillDrop() {
    const k = keepM();
    const cur = dropSel.value;
    dropSel.replaceChildren();
    for (const m of g.members) if (m !== k && m.collection === k.collection) dropSel.append(new Option(opt(m), String(idx(m))));
    if ([...dropSel.options].some(o => o.value === cur)) dropSel.value = cur;
  }
  function refresh() {
    const k = keepM();
    const x = dropM();
    if (!x) { hint.textContent = '同一个版块里没有别的对象可以并进来（不同版块的不能合并）。'; conflicts.replaceChildren(); out.value = ''; return; }
    // 「老」「新」按谁先出现算，不按留哪个：留下的是新的那个时，以老版本为准 = 以并掉的为准
    const keepIsOld = idx(k) < idx(x);
    const m = mode();
    hint.textContent = `留下 ${k.key}（编号不变，别处写着 ${x.key} 的都改成 ${k.key}），${x.key} 删掉，存档里留着。${keepIsOld ? '' : '注意：留下的是后出现的那个。'}${!k.inVars && x.inVars ? `${k.key} 在存档里，合并后调回变量，在不在场照 ${x.key} 现在的。` : ''}`;
    const cs = mergeConflicts(k.data, x.data);
    conflicts.replaceChildren();
    if (cs.length) {
      const [oldM, newM] = keepIsOld ? [k, x] : [x, k];
      conflicts.append(el('div', 'mvk-con-note', `两边都写了、写得不一样的 ${cs.length} 项：`));
      const ul = el('ul', 'mvk-dupe-brief');
      for (const c of cs) {
        const [ov, nv] = keepIsOld ? [c.keep, c.drop] : [c.drop, c.keep];
        ul.append(el('li', '', `${c.field}：老（${oldM.key}）${cut(show(ov), 50)} ｜ 新（${newM.key}）${cut(show(nv), 50)}`));
      }
      conflicts.append(ul);
    } else conflicts.append(el('div', 'mvk-con-note', '两边没有写得不一样的字段，合并就是把没写的补上。'));
    if (m === 'manual') {
      if (!out.dataset.touched) out.value = JSON.stringify(withPresence(mergeData(k.data, x.data, keepIsOld ? 'old' : 'new'), k, x), null, 2);
      out.readOnly = false;
    } else {
      out.value = JSON.stringify(withPresence(mergeData(k.data, x.data, (m === 'old') === keepIsOld ? 'old' : 'new'), k, x), null, 2);
      out.readOnly = true;
      delete out.dataset.touched;
    }
  }
  // 和 core/dupes.mjs 一样：留下的在存档里、并掉的在变量里时，在不在场照变量里的
  function withPresence(merged, k, x) {
    const pf = opts.presenceFieldOf ? opts.presenceFieldOf(k.collection) : '';
    if (pf && !k.inVars && x.inVars && isObj(x.data) && pf in x.data) merged[pf] = x.data[pf];
    return merged;
  }
  out.addEventListener('input', () => { out.dataset.touched = '1'; });
  keepSel.addEventListener('change', () => { delete out.dataset.touched; fillDrop(); refresh(); });
  dropSel.addEventListener('change', () => { delete out.dataset.touched; refresh(); });
  for (const r of radios) r.addEventListener('change', refresh);
  fillDrop();
  refresh();
  box.append(el('div', 'mvk-con-row', ''));
  box.lastChild.append(button('确认合并', () => {
    const k = keepM();
    const x = dropM();
    if (!x) return undefined;
    const m = mode();
    const keepIsOld = idx(k) < idx(x);
    const args = { action: 'merge', keep: { collection: k.collection, key: k.key }, drop: { collection: x.collection, key: x.key } };
    if (m === 'manual') {
      let data;
      try { data = JSON.parse(out.value); } catch (e) { return run({ ...args, mode: 'manual', data: null }); }
      return run({ ...args, mode: 'manual', data });
    }
    return run({ ...args, mode: (m === 'old') === keepIsOld ? 'old' : 'new' });
  }));
}
