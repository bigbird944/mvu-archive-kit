// MVU 变量库管理插件 · 正文里点名字看档案（v0.8 第 18 条，规格书 §9.10 方案 B，可选的方案 A 只用在重名上）
// 不要模型配合：拿存档、图鉴里的名称和别名，在显示出来的正文里找，找到的包一层可以点的 <span>。
//   一个名字只对应一个对象：点了直接打开资料库的那一条
//   对应好几个（重名）：先弹一个小框列出来，每个带编号、分类、在哪、最后存档在第几层、别名，选了再打开
//   正文里写成「名字〔编号〕」的（控制台打开「重名带编号」后，模型被要求这样写）：认准那个编号，〔编号〕藏起来不显示
// 只改显示，不改消息原文：包的 <span> 不进聊天记录，酒馆重画这条消息时自然没了，再扫一遍。
// 每条消息里同一个名字只标第一次；名字至少 2 个字；英文名字前后不能紧挨着字母数字（「Al」不会标进「Also」）。
// 代码块、链接、按钮、输入框、iframe（小手机、前端卡的界面）里面不动。
// 纯逻辑部分（buildMatcher、findMarks）不碰页面，方便离线测试；markElement、createChatNames 用传进来的 document。

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'A', 'BUTTON', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'IFRAME', 'SVG', 'MATH', 'KBD', 'SAMP', 'Q-RENDER']);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ASCII_WORD = /^[A-Za-z0-9_]/;
const isWordChar = ch => !!ch && /[A-Za-z0-9_]/.test(ch);
export const NAME_MIN = 2;

/**
 * 从查看页的数据（buildViewModel 的 names、ids）造一个匹配器。没有可找的名字时返回 null。
 * @param names Map 名字 → 目标列表；ids Map 编号 → 目标
 */
export function buildMatcher(names, ids, { minLen = NAME_MIN } = {}) {
  const words = [...(names instanceof Map ? names.keys() : [])].filter(w => typeof w === 'string' && w.trim().length >= minLen).sort((a, b) => b.length - a.length);
  const idList = [...(ids instanceof Map ? ids.keys() : [])].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length && !idList.length) return null;
  const W = words.map(esc).join('|');
  const I = idList.map(esc).join('|');
  const parts = [];
  // 名字〔编号〕、名字（编号）、名字(编号)：第 1 组名字（可以没有），第 2 组编号
  if (I) parts.push(`(${W || '(?!)'})?[〔（(【\\[](${I})[〕）)】\\]]`);
  if (W) parts.push(`(${W})`);
  return { re: new RegExp(parts.join('|'), 'gu'), names, ids, hasIds: !!I };
}

/**
 * 一段文字里要标的地方（按出现顺序）。seen = 这条消息里已经标过的名字（会往里加）。
 * @returns {{ start, end, kind: 'name'|'id'|'hide', word: string, id: string }[]}
 *   name = 按名字找（可能重名）；id = 名字带了编号（认准编号）；hide = 只有〔编号〕没有认得的名字（藏起来）
 */
export function findMarks(text, m, seen = new Set()) {
  const out = [];
  if (!m || typeof text !== 'string' || !text) return out;
  const re = new RegExp(m.re.source, m.re.flags);
  let x;
  while ((x = re.exec(text))) {
    const start = x.index;
    const end = start + x[0].length;
    if (m.hasIds && x[2] !== undefined) {
      if (x[1] !== undefined) {
        if (ASCII_WORD.test(x[1]) && isWordChar(text[start - 1])) { re.lastIndex = start + 1; continue; }
        out.push({ start, end, kind: 'id', word: x[1], id: x[2] });
        seen.add(x[1]);
      } else out.push({ start, end, kind: 'hide', word: '', id: x[2] });
      continue;
    }
    const word = m.hasIds ? x[3] : x[1];
    if (word === undefined) continue;
    if (ASCII_WORD.test(word) && (isWordChar(text[start - 1]) || isWordChar(text[end]))) { re.lastIndex = start + 1; continue; }
    if (seen.has(word)) continue;
    seen.add(word);
    out.push({ start, end, kind: 'name', word, id: '' });
  }
  return out;
}

function skipped(node, root) {
  for (let p = node.parentNode; p && p !== root; p = p.parentNode) {
    if (p.nodeType !== 1) continue;
    if (p.hasAttribute?.("data-simx6") || SKIP_TAGS.has(String(p.tagName).toUpperCase())) return true;
    if (p.classList && (p.classList.contains('mvk-name') || p.classList.contains('mvk-uid'))) return true;
    if (p.isContentEditable) return true;
  }
  return false;
}

/** 在一个元素（一条消息的正文）里把名字包起来。返回这次新标了几处 */
export function markElement(root, m) {
  if (!root || !m) return 0;
  const doc = root.ownerDocument;
  const seen = new Set();
  for (const s of root.querySelectorAll('.mvk-name')) if (s.dataset && s.dataset.mvkWord) seen.add(s.dataset.mvkWord);
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let n = 0;
  for (const node of nodes) {
    if (!node.nodeValue || !node.nodeValue.trim() || skipped(node, root)) continue;
    const marks = findMarks(node.nodeValue, m, seen);
    if (!marks.length) continue;
    const frag = doc.createDocumentFragment();
    const t = node.nodeValue;
    let at = 0;
    for (const k of marks) {
      if (k.start > at) frag.append(doc.createTextNode(t.slice(at, k.start)));
      const raw = t.slice(k.start, k.end);
      if (k.kind === 'hide') {
        const s = doc.createElement('span');
        s.className = 'mvk-uid';
        s.hidden = true;
        s.textContent = raw;
        frag.append(s);
      } else {
        const s = doc.createElement('span');
        s.className = 'mvk-name';
        s.dataset.mvkWord = k.word;
        if (k.id) s.dataset.mvkId = k.id;
        s.setAttribute('role', 'button');
        s.tabIndex = 0;
        s.title = '点一下看它的档案';
        s.textContent = k.word;
        frag.append(s);
        if (k.kind === 'id') {
          const h = doc.createElement('span');
          h.className = 'mvk-uid';
          h.hidden = true;
          h.textContent = raw.slice(k.word.length);
          frag.append(h);
        }
      }
      at = k.end;
      n++;
    }
    if (at < t.length) frag.append(doc.createTextNode(t.slice(at)));
    node.replaceWith(frag);
  }
  return n;
}

/** 去掉包的 <span>，文字原样放回 */
export function unmarkElement(root) {
  if (!root) return;
  const doc = root.ownerDocument;
  const parents = new Set();
  for (const s of root.querySelectorAll('.mvk-name, .mvk-uid')) {
    const raw = s.classList.contains('mvk-name') ? s.textContent : s.textContent;
    parents.add(s.parentNode);
    s.replaceWith(doc.createTextNode(raw));
  }
  for (const p of parents) if (p && typeof p.normalize === 'function') p.normalize();
}

/** 点一个名字时该去哪：带编号的认编号；其余按名字（可能好几个） */
export function resolveTargets(view, word, id) {
  if (!view) return [];
  if (id && view.ids instanceof Map && view.ids.has(id)) return [view.ids.get(id)];
  return view.names instanceof Map && view.names.has(word) ? view.names.get(word) : [];
}

/** 重名时候选项上写的那一行区分内容 */
export function describeTarget(t) {
  return [
    t.key && t.key !== t.name ? `编号 ${t.key}` : '',
    t.category || '',
    t.where ? `在 ${t.where}` : '',
    Number.isInteger(t.floor) ? `第 ${t.floor} 层${t.tab === 'dex' ? '记下' : '存档'}` : '',
    Array.isArray(t.aliases) && t.aliases.length ? `又叫 ${t.aliases.slice(0, 3).join('、')}` : '',
  ].filter(Boolean).join(' · ');
}

/**
 * @param host {
 *   document, chatRoot(): Element|null（#chat）, enabled(): boolean,
 *   view(): { names, ids, version }|null（当前聊天的名字表；没开自动存档时 null）,
 *   open(target), notify(level, text)
 * }
 * @returns {{ scan(): number, clear(): void, destroy(): void }}
 */
export function createChatNames(host) {
  const doc = host.document;
  let cache = { version: null, m: null };
  let dialog = null;
  const matcher = v => {
    if (!v) return null;
    if (cache.version !== v.version || cache.view !== v) cache = { version: v.version, view: v, m: buildMatcher(v.names, v.ids) };
    return cache.m;
  };

  function scan() {
    const root = host.chatRoot();
    if (!root) return 0;
    if (!host.enabled()) { clear(); return 0; }
    const v = host.view();
    const m = matcher(v);
    if (!m) return 0;
    let n = 0;
    for (const el of root.querySelectorAll('.mes_text')) {
      // 这条消息的文字和名字表都没变就不再扫
      const sig = `${v.version}:${el.textContent.length}`;
      if (el.dataset.mvkScan === sig) continue;
      n += markElement(el, m);
      el.dataset.mvkScan = `${v.version}:${el.textContent.length}`;
    }
    return n;
  }
  function clear() {
    const root = host.chatRoot();
    if (!root) return;
    for (const el of root.querySelectorAll('.mes_text')) { unmarkElement(el); delete el.dataset.mvkScan; }
  }

  function choose(word, targets) {
    closeDialog();
    dialog = doc.createElement('dialog');
    dialog.className = 'mvk-pick-dialog';
    dialog.setAttribute('aria-label', `选一个「${word}」`);
    const h = doc.createElement('div');
    h.className = 'mvk-pick-title';
    h.textContent = `叫「${word}」的有 ${targets.length} 个，看哪一个？`;
    dialog.append(h);
    for (const t of targets) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'menu_button mvk-pick-item';
      const name = doc.createElement('div');
      name.className = 'mvk-pick-name';
      name.textContent = t.name;
      const info = doc.createElement('div');
      info.className = 'mvk-pick-info';
      info.textContent = describeTarget(t);
      b.append(name, info);
      b.addEventListener('click', () => { closeDialog(); host.open(t); });
      dialog.append(b);
    }
    const cancel = doc.createElement('button');
    cancel.type = 'button';
    cancel.className = 'menu_button mvk-pick-cancel';
    cancel.textContent = '取消';
    cancel.addEventListener('click', closeDialog);
    dialog.append(cancel);
    dialog.addEventListener('close', () => { if (dialog) { dialog.remove(); dialog = null; } });
    doc.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  }
  function closeDialog() {
    if (!dialog) return;
    const d = dialog;
    dialog = null;
    if (typeof d.close === 'function' && d.open) d.close();
    d.remove();
  }

  function activate(span) {
    const word = span.dataset.mvkWord || '';
    const targets = resolveTargets(host.view(), word, span.dataset.mvkId || '');
    if (!targets.length) { host.notify('info', `存档、图鉴里现在没有「${word}」了。`); return; }
    if (targets.length === 1) host.open(targets[0]);
    else choose(word, targets);
  }
  const onClick = ev => {
    const span = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('.mvk-name') : null;
    if (!span) return;
    ev.preventDefault();
    ev.stopPropagation();
    activate(span);
  };
  const onKey = ev => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const span = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('.mvk-name') : null;
    if (!span) return;
    ev.preventDefault();
    activate(span);
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKey, true);
  return {
    scan,
    clear,
    destroy() { doc.removeEventListener('click', onClick, true); doc.removeEventListener('keydown', onKey, true); closeDialog(); clear(); },
  };
}
