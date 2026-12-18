// MVU 变量库管理插件 · 控制台「角色卡」页签里的「原生 MVU 卡」一块（v0.5 第 5 步 5e，插件规格书 §9.25.1、§9.28.1 第 4 条、§9.20 第一条）
// 原生 MVU 卡（卡自己带 MVU 变量结构，不是本插件装的）要先「适配」插件才存档：
//   1. 适配配置：告诉插件这张卡的变量里哪些是对象集合（人物、物品……）。可以让模型照变量的结构轮廓写一份（§7，发结构轮廓、不发剧情），
//      也可以手改 JSON；核对用这段聊天最新的变量，确认了才保存（只存进扩展设置里这张卡的设置，不改卡）。
//   2. 核心记事三选一：①停用原卡的总结字段（插件找出像摘要、总结的字段和写到它们的世界书条目，列给用户手动改）；
//      ②只用原卡的变量结构（不推荐：存档、图鉴能用，没有核心记事，调用不稳定）；③用智能助手改结构（第 14 条，§9.25.25）：
//      模型照原来的结构脚本改一份（加核心记事，可选给几组对象加「活跃」），插件核对、给你看，你确认后复制一份副本装上。
//      选择存在扩展设置的 native[头像文件名].choice。选②时适配配置里不带记事（notes）。
// 这里不碰酒馆：数据和保存都经 deps（index.js）走。所有内容用 textContent 写。
import { buildAdapterMessages, parseAdapterReply, validateConfig, extractJson } from '../core/assistant.mjs';
import { guessNoteFields } from '../core/cardkit.mjs';
import { collectionCandidates, buildPickedConfig, summaryFieldCandidates, summaryNotes, summaryFieldOf } from '../core/pick.mjs';
import { fillEmptyFromSchema } from '../core/schema.mjs';
import { findSchemaScripts, activeCandidates, buildReworkAsk, parseReworkReply, checkRework } from '../core/rework.mjs';

export const NATIVE_CHOICES = Object.freeze({
  disable: { label: '① 停用原卡的总结字段', note: '插件按字段名找出原卡里像摘要、总结的字段，以及世界书里写到它们的条目，列在下面，由你手动改、删（改世界书里的更新规则）。这一项不装插件的核心记事（原卡的变量结构会丢掉它不认识的字段）；要装核心记事请选③。' },
  structure: { label: '② 只用原卡的变量结构（不推荐）', note: '存档和图鉴能用，但没有核心记事（摘要、总结、大总结、未了结、经历），提到旧事时调用不稳定。原卡自己有一条条往后加的文字列表（近期事件、日志这类）的话，可以在下面把它指定成摘要字段（第 15 条）。' },
  assistant: { label: '③ 用智能助手改成适配的结构', note: '让模型照原卡的变量结构脚本改一份：原样保留，加上插件的核心记事，可选给几组对象加「活跃」开关。插件核对后给你看，你确认了才复制一份副本装上（原卡不动；副本里原来的脚本停用、留着，撤回时恢复）。会花模型接口的额度。' },
});

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** 给人看的一份适配配置摘要：几个集合、各叫什么、在哪 */
export function describeConfig(cfg) {
  if (!isObj(cfg) || !Array.isArray(cfg.collections)) return '还没有适配配置：插件不会给这张卡存档。';
  if (!cfg.collections.length) return '适配配置里没有任何对象集合：插件不会存任何东西。';
  return `适配配置里有 ${cfg.collections.length} 个对象集合：${cfg.collections.map(c => `${c.label || c.id}（${c.path}）`).join('、')}${cfg.notes ? `；记事在「${cfg.notes.path}」` : '；没有记事'}。`;
}

/** 写到某个字段的世界书条目：开着的排前面，最多列 6 条，多的只说总数（大卡一个字段能被几十条写到，全列出来没法看） */
export const MENTION_SHOW = 6;
export function mentionText(list) {
  if (!Array.isArray(list) || !list.length) return '，世界书里没有条目写到它';
  const sorted = [...list.filter(m => m.enabled), ...list.filter(m => !m.enabled)];
  const off = list.filter(m => !m.enabled).length;
  const names = sorted.slice(0, MENTION_SHOW).map(m => `${m.name}${m.enabled ? '' : '（停用中）'}`).join('、');
  const more = list.length > MENTION_SHOW ? ` 等，共 ${list.length} 条${off ? `（${off} 条停用中）` : ''}` : '';
  return `，世界书里写到它的条目：${names}${more}`;
}

/**
 * 选②时去掉适配配置里的记事；指定了摘要字段的（第 15 条，§9.32）换成只有摘要一栏的记事。别的选择原样。
 * @param summaryField  要指定的摘要字段路径；不传时，配置里本来就是「只有摘要一栏」的记事留着
 */
export function applyChoice(config, choice, summaryField) {
  if (!isObj(config)) return config;
  const out = JSON.parse(JSON.stringify(config));
  if (choice !== 'structure') return out;
  const field = summaryField === undefined ? summaryFieldOf(out) : summaryField;
  if (field) out.notes = summaryNotes(field);
  else delete out.notes;
  return out;
}

/**
 * @param deps {
 *   el, button, help, toast, confirm(lines): Promise<boolean>,
 *   askModel({ system, prompt }): Promise<string>, modelLabel(): string,
 *   getChoice(cardId): string, setChoice(cardId, choice): void,
 *   schemaSamples(): Map|null（可选：卡注册的变量结构里每组对象的默认样子，core/schema.mjs recordSamples）,
 *   saveConfig(cardId, config, cardName): { ok, errors },
 * }
 * @returns {{ node, render(v): void }}  v = { cardId, card, native: bool, current: bool, stat, config, entries }
 */
export function createNativeBlock(deps) {
  const { el, button, help } = deps;
  const node = el('div', 'mvk-con-sec mvk-con-native');
  node.append(el('div', 'mvk-con-h', '原生 MVU 卡：适配'));
  const cfgLine = el('div', 'mvk-con-line');
  const why = el('div', 'mvk-con-note');
  const row = el('div', 'mvk-con-row');
  const result = el('div', 'mvk-con-result');
  result.setAttribute('aria-live', 'polite');
  const editor = el('textarea', 'text_pole mvk-con-json');
  editor.rows = 12;
  editor.setAttribute('aria-label', '适配配置（JSON）');
  const editRow = el('div', 'mvk-con-row');
  const editBox = el('div', 'mvk-con-editbox');
  editBox.append(editor, editRow);
  const choiceBox = el('div', 'mvk-con-native-choice');
  const fieldsBox = el('div', 'mvk-con-list');
  const sumBox = el('div', 'mvk-con-sub');
  let v = null;
  let busy = false;
  // ③：改结构
  const rwBox = el('div', 'mvk-con-sub');
  const rwLine = el('div', 'mvk-con-line');
  const rwActive = el('div', 'mvk-con-list');
  const rwRow = el('div', 'mvk-con-row');
  const rwResult = el('div', 'mvk-con-result');
  rwResult.setAttribute('aria-live', 'polite');
  const rwEditor = el('textarea', 'text_pole mvk-con-json');
  rwEditor.rows = 16;
  rwEditor.setAttribute('aria-label', '改好的变量结构脚本');
  const rwEditRow = el('div', 'mvk-con-row');
  const rwEditBox = el('div', 'mvk-con-editbox');
  rwEditBox.append(rwEditor, rwEditRow);
  rwEditBox.hidden = true;
  let rwChecks = [];
  let rwNotes = '';
  const rwAdd = () => rwChecks.filter(x => x.input.checked).map(x => x.path);
  const rwOriginal = () => { const list = v && v.card ? findSchemaScripts({ data: v.card.data }) : []; return list[0] || null; };

  const show = (title, lines) => result.replaceChildren(el('div', 'mvk-con-h', title), ...lines.map(t => el('div', 'mvk-con-line', `· ${t}`)));
  // 12-13 第 1 条：新开聊天时表都是空的。卡注册给酒馆助手的变量结构拿得到时，空着的组放一个照结构取的默认样子，给勾选、让模型写、核对用
  const adaptStat = () => {
    let samples = null;
    try { samples = v && v.current && deps.schemaSamples ? deps.schemaSamples() : null; } catch { samples = null; }
    return fillEmptyFromSchema(v && v.stat ? v.stat : {}, samples);
  };
  const openEditor = (cfg, title) => {
    editor.value = JSON.stringify(cfg, null, 2);
    editBox.hidden = false;
    if (title) show(title, []);
  };
  const checkEditor = () => {
    let raw;
    try { raw = JSON.parse(editor.value); } catch (e) { return { ok: false, errors: [`不是合法的 JSON：${e.message}`], warnings: [] }; }
    return validateConfig(raw, v && v.stat ? adaptStat().stat : {});
  };
  const askBtn = button('让模型写适配配置', async () => {
    if (!v || busy) return;
    if (!v.stat) { deps.toast('error', '这段聊天里还没有变量：先用这张卡聊一层，让变量出来再写。'); return; }
    const filledStat = adaptStat();
    const yes = await deps.confirm([
      `让模型（${deps.modelLabel()}）照这张卡的变量结构写一份适配配置？`,
      '只发变量的结构轮廓（键名、类型、很短的文字片段），不发聊天记录。会花这个接口的额度。',
      ...(filledStat.filled.length ? [`变量里还空着的 ${filledStat.filled.length} 组（${filledStat.filled.slice(0, 4).join('、')}${filledStat.filled.length > 4 ? ' 等' : ''}）照卡的变量结构放了一个对象的默认样子，模型能看到字段。`] : []),
      '回来的结果放进下面的编辑框，你看过、核对过再保存。',
    ]);
    if (!yes) return;
    busy = true; askBtn.textContent = '正在问模型…';
    const msgs = buildAdapterMessages({ cardName: v.card ? v.card.name : '', statData: filledStat.stat });
    let reply = '';
    let error = '';
    try { reply = String(await deps.askModel({ system: msgs[0].content, prompt: msgs[1].content }) || ''); } catch (e) { error = e && e.message ? e.message : String(e); }
    busy = false; askBtn.textContent = '让模型写适配配置';
    const pre = el('pre', 'mvk-con-pre', error ? `（没问成：${error}）` : reply || '（模型什么都没回）');
    if (error) { result.replaceChildren(el('div', 'mvk-con-h', '没问成'), el('div', 'mvk-con-line', error)); return; }
    const parsed = parseAdapterReply(reply, filledStat.stat);
    const raw = extractJson(reply);
    if (isObj(raw)) openEditor(applyChoice(raw, deps.getChoice(v.cardId), summaryFieldOf(v.config)));
    result.replaceChildren(el('div', 'mvk-con-h', parsed.ok ? '模型写好了，核对通过（还没保存）' : '模型写的有问题（还没保存）'),
      ...parsed.errors.map(t => el('div', 'mvk-con-line', `· 错误：${t}`)), ...parsed.warnings.map(t => el('div', 'mvk-con-line', `· 提醒：${t}`)),
      el('div', 'mvk-con-note', '模型的原话：'), pre);
  });
  const editBtn = button('手动改适配配置', () => {
    if (!v) return;
    openEditor(v.config || { name: v.card ? v.card.name : '', collections: [] }, '改下面的 JSON，点「核对」再「保存」。格式见说明。');
  });
  // 第 15 条（§9.32）：不调模型，插件按变量的样子列出像「一组同类对象」的路径，勾选后生成适配配置
  const pickBox = el('div', 'mvk-con-sub');
  pickBox.hidden = true;
  let pickChecks = [];
  const pickBtn = button('勾选要保存的对象', () => {
    if (!v) return;
    if (!v.stat) { deps.toast('error', '这段聊天里还没有变量：先用这张卡聊一层，让变量出来再选。'); return; }
    const filledStat = adaptStat();
    const cands = collectionCandidates(filledStat.stat, { filled: filledStat.filled, enums: filledStat.enums });
    const had = new Set(v.config && Array.isArray(v.config.collections) ? v.config.collections.map(c => c.path) : []);
    pickChecks = cands.map(c => {
      const label = el('label', 'checkbox_label mvk-con-check');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = had.size ? had.has(c.path) : c.checked;
      input.disabled = c.path.includes('*');
      const guess = [c.nameField ? `名字「${c.nameField}」` : '键就是名字', c.aliasField && `别名「${c.aliasField}」`, c.ownerField && `归属「${c.ownerField}」`, c.presence ? `离场看「${c.presence.field}」` : '没有离场字段'].filter(Boolean).join('，');
      label.append(input, el('span', '', c.empty ? `${c.path}（现在是空的）` : c.fromSchema ? `${c.path}（变量里还空着）` : `${c.path}（${c.count} 个，例：${c.keys.join('、')}）`));
      return { c, input, nodes: c.empty ? [label] : [label, el('div', 'mvk-con-note', `猜的：${guess}${c.note ? `。${c.note}` : ''}`)] };
    });
    pickBox.replaceChildren(
      el('div', 'mvk-con-line', cands.length ? `插件按这段聊天最新的变量${filledStat.filled.length ? '（还空着的组照卡的变量结构取了一个对象的默认样子）' : ''}，找到这几处像「一组同类对象」的（只是按样子猜的，请自己确认）。勾上要存档的：` : '按变量的样子没找到像「一组同类对象」的路径：请用「手动改适配配置」自己写。'),
      ...pickChecks.filter(x => !x.c.empty).flatMap(x => x.nodes),
      ...(pickChecks.some(x => x.c.empty) ? [el('div', 'mvk-con-note', '下面这些现在是空的，看不出放的是什么（开场时角色、物品这类往往还空着）。以后会放一个个人物、物品的就勾上；名字、离场这些字段等有了对象再在 JSON 里补，或者聊几层后再来勾。')] : []),
      ...pickChecks.filter(x => x.c.empty).flatMap(x => x.nodes),
      ...(cands.length ? [pickRow] : [button('关掉', () => { pickBox.hidden = true; })]));
    pickBox.hidden = false;
  });
  const pickRow = el('div', 'mvk-con-row');
  pickRow.append(
    button('用勾选的生成适配配置', () => {
      if (!v) return;
      const picked = pickChecks.filter(x => x.input.checked && !x.input.disabled).map(x => x.c);
      if (!picked.length) { deps.toast('warning', '一个都没勾。'); return; }
      const cfg = buildPickedConfig({ cardName: v.card ? v.card.name : '', picked, base: v.config });
      pickBox.hidden = true;
      openEditor(applyChoice(cfg, deps.getChoice(v.cardId)), `按勾选的 ${picked.length} 组生成好了（还没保存）。猜的名字、别名、归属、离场字段请在 JSON 里看一眼，点「核对」再「保存」。`);
    }),
    button('取消', () => { pickBox.hidden = true; }));
  row.append(askBtn, pickBtn, editBtn);

  const showCheck = (title, r, extra = []) => {
    const lines = [...r.errors.map(t => `· 错误：${t}`), ...r.warnings.map(t => `· 提醒：${t}`)];
    const nodes = lines.map(t => el('div', 'mvk-con-line', t));
    if (r.missing && r.missing.length) nodes.push(el('div', 'mvk-con-note', '原脚本里在新脚本找不到的行：'), el('pre', 'mvk-con-pre', r.missing.slice(0, 40).join('\n') + (r.missing.length > 40 ? `\n……共 ${r.missing.length} 行` : '')));
    rwResult.replaceChildren(el('div', 'mvk-con-h', title), ...nodes, ...extra);
  };
  const recheck = () => {
    const orig = rwOriginal();
    return checkRework({ original: orig ? String(orig.content || '') : '', code: rwEditor.value, notesBlock: rwNotes, addActive: rwAdd() });
  };
  const rwAsk = button('让模型改结构', async () => {
    if (!v || busy) return;
    const orig = rwOriginal();
    if (!orig) { deps.toast('error', '这张卡的脚本库最外层没找到注册变量结构的脚本，插件没法改。'); return; }
    if (!v.config) { deps.toast('error', '先在上面写好适配配置并保存（③装好后插件靠它给副本存档）。'); return; }
    const len = String(orig.content || '').length;
    const yes = await deps.confirm([
      `让模型（${deps.modelLabel()}）改这张卡的变量结构脚本「${orig.name || orig.id}」？`,
      `发给模型的是这段脚本（约 ${len} 字）和插件要加的记事定义，不发聊天记录。模型要把整段脚本写回来，回复比发过去的还长；脚本长时请在「模型接口」里把最多回复多少 token 调大（约 ${Math.ceil(len / 1.5) + 1500} 以上）。`,
      '回来的脚本插件先核对，放进下面的编辑框给你看；你确认了才复制副本装上。会花这个接口的额度。',
    ]);
    if (!yes) return;
    busy = true; rwAsk.textContent = '正在问模型…';
    let reply = '';
    let error = '';
    try {
      rwNotes = await deps.readNotesBlock();
      const ask = buildReworkAsk({ cardName: v.card ? v.card.name : '', script: String(orig.content || ''), notesBlock: rwNotes, addActive: rwAdd() });
      reply = String(await deps.askModel(ask) || '');
    } catch (e) { error = e && e.message ? e.message : String(e); }
    busy = false; rwAsk.textContent = '让模型改结构';
    if (error) { rwResult.replaceChildren(el('div', 'mvk-con-h', '没问成'), el('div', 'mvk-con-line', error)); return; }
    rwEditor.value = parseReworkReply(reply);
    rwEditBox.hidden = false;
    const r = recheck();
    showCheck(r.ok ? '模型改好了，核对通过（还没装）' : '模型改的有问题（还没装）', r, [el('div', 'mvk-con-note', '可以在编辑框里直接改，改了点「核对」。模型的原话：'), el('pre', 'mvk-con-pre', reply || '（模型什么都没回）')]);
  });
  rwRow.append(rwAsk);
  rwEditRow.append(
    button('核对', async () => {
      if (!rwNotes) { try { rwNotes = await deps.readNotesBlock(); } catch { /* 下面会报缺 */ } }
      const r = recheck();
      showCheck(r.ok ? '核对通过（还没装）' : '有错误，不能装', r);
    }),
    button('复制一份并装上', async () => {
      if (!v) return;
      if (!rwNotes) { try { rwNotes = await deps.readNotesBlock(); } catch { /* 下面会报缺 */ } }
      const r = recheck();
      if (!r.ok) { showCheck('有错误，不能装', r); return; }
      const res = await deps.installRework({ cardId: v.cardId, cardName: v.card ? v.card.name : '', code: rwEditor.value, addActive: rwAdd(), warnings: r.warnings });
      if (res) { rwEditBox.hidden = true; rwResult.replaceChildren(); }
    }),
    button('取消', () => { rwEditBox.hidden = true; rwResult.replaceChildren(); }));
  rwBox.append(rwLine, rwActive, rwRow, rwEditBox, rwResult);
  editRow.append(
    button('核对', () => {
      const r = checkEditor();
      show(r.ok ? '核对通过（还没保存）' : '有错误，不能保存', [...r.errors.map(t => `错误：${t}`), ...r.warnings.map(t => `提醒：${t}`)]);
    }),
    button('保存', async () => {
      if (!v) return;
      const r = checkEditor();
      if (!r.ok) { show('有错误，不能保存', r.errors.map(t => `错误：${t}`)); return; }
      const choice = deps.getChoice(v.cardId);
      let raw;
      try { raw = applyChoice(JSON.parse(editor.value), choice); } catch { return; }
      if (!(await deps.confirm([`把这份适配配置存成「${v.card ? v.card.name : ''}」的设置？`, '只存进扩展设置里这张卡的设置，不改卡。之后在「卡设置」里打开自动存档。']))) return;
      const s = deps.saveConfig(v.cardId, raw, v.card ? v.card.name : '');
      if (!s.ok) { show('没能保存', s.errors); return; }
      editBox.hidden = true;
      show('保存好了', [...r.warnings.map(t => `提醒：${t}`), '到「卡设置」里打开自动存档，新的变量更新开始存档。']);
      deps.toast('success', '适配配置保存好了。');
    }),
    button('取消', () => { editBox.hidden = true; result.replaceChildren(); }));
  editBox.hidden = true;

  node.append(cfgLine, why, row, pickBox, editBox, result, el('div', 'mvk-con-h2', '核心记事：三选一'), choiceBox, fieldsBox, sumBox, rwBox, help([
    '插件要靠三样东西保证聊了上千楼也能回溯：对象的编号、「在场／活跃」开关、核心记事（摘要、总结、大总结、未了结、经历）。原生卡自己有变量结构，插件不改原卡，所以要先写适配配置，再选核心记事怎么办。',
    '适配配置可以让模型写（只发变量的结构轮廓），也可以点「勾选要保存的对象」：插件按变量的样子列出像「一组同类对象」的路径、猜好字段，勾上的生成配置（不调模型）。两种都放进编辑框，核对后才保存。',
    '适配配置是一段 JSON：collections 里每一项是一组同类对象（以名字或编号做键），写清 path（在变量里的路径）、nameField（名字字段，键就是名字时留空）、presence（表示离场的字段和取值，没有写 null）。让模型写的时候只发变量的结构轮廓。',
    '原生卡的 Zod 结构默认会丢掉它不认识的字段，直接往变量里加核心记事会被丢掉，所以核心记事要靠③改结构一起装；①只帮你找出要改的字段和世界书条目。',
    '③的结果在副本上：原卡不动；副本里原来的结构脚本停用、留着，加上改好的脚本、核心记事的初始变量和更新规则（在副本自己的世界书里），适配配置带上记事。不满意就在「给没有 MVU 的卡装上变量结构」那块撤回，原来的脚本恢复启用。装好后开新聊天。',
  ]));

  function renderChoice() {
    const cur = deps.getChoice(v.cardId);
    choiceBox.replaceChildren();
    for (const [id, c] of Object.entries(NATIVE_CHOICES)) {
      const label = el('label', 'checkbox_label mvk-con-check');
      const input = el('input');
      input.type = 'radio';
      input.name = 'mvk-native-choice';
      input.value = id;
      input.checked = cur === id;
      input.disabled = !!c.disabled;
      input.addEventListener('change', () => { if (input.checked) { deps.setChoice(v.cardId, id); render(v); } });
      label.append(input, el('span', '', c.label));
      choiceBox.append(label, el('div', 'mvk-con-note', c.note));
    }
    if (!cur) choiceBox.prepend(el('div', 'mvk-con-line', '还没选：先选一项（选②的话，存适配配置时会去掉记事）。'));
  }
  function renderFields() {
    fieldsBox.replaceChildren();
    const choice = deps.getChoice(v.cardId);
    if (choice !== 'disable') { fieldsBox.hidden = true; return; }
    fieldsBox.hidden = false;
    if (!v.stat) { fieldsBox.append(el('div', 'mvk-con-line', '这段聊天里还没有变量（或这张卡不是当前聊天的卡），找不了字段：用这张卡聊一层后再看。')); return; }
    const found = guessNoteFields(v.stat, v.entries || []);
    if (!found.length) { fieldsBox.append(el('div', 'mvk-con-line', '按字段名没找到像摘要、总结、大总结、未了结的字段。')); return; }
    fieldsBox.append(el('div', 'mvk-con-line', `按字段名找到 ${found.length} 个像核心记事的字段（只是猜的，请自己确认）：`));
    for (const f of found) fieldsBox.append(el('div', 'mvk-con-line', `· ${f.path}：像「${f.label}」${mentionText(f.mentionedIn)}`));
    fieldsBox.append(el('div', 'mvk-con-note', '要停用的话：在酒馆的世界书里改、删这些条目里写到这些字段的更新规则；变量结构里的字段要改卡的脚本。插件不替你改原卡。'));
  }
  function renderSummary() {
    const on = deps.getChoice(v.cardId) === 'structure';
    sumBox.hidden = !on;
    if (!on) return;
    const cur = summaryFieldOf(v.config);
    const cands = v.stat ? summaryFieldCandidates(v.stat) : [];
    const sel = el('select', 'text_pole mvk-con-select');
    sel.setAttribute('aria-label', '摘要字段');
    const opt = (value, text) => { const o = el('option', '', text); o.value = value; return o; };
    sel.append(opt('', '（不指定：没有核心记事）'), ...cands.map(c => opt(c.path, `${c.path}（现在 ${c.count} 条${c.likely ? '，像摘要' : ''}）`)));
    if (cur && !cands.some(c => c.path === cur)) sel.append(opt(cur, `${cur}（已保存，现在的变量里没有）`));
    sel.value = cur;
    sel.addEventListener('change', () => {
      if (!v.config) { deps.toast('error', '先在上面写好适配配置（让模型写、勾选或手动改都行），再指定摘要字段。'); sel.value = cur; return; }
      openEditor(applyChoice(v.config, 'structure', sel.value), sel.value ? `摘要字段改成「${sel.value}」（还没保存）：点「核对」再「保存」才生效。` : '不指定摘要字段（还没保存）：点「核对」再「保存」才生效。');
    });
    sumBox.replaceChildren(
      el('div', 'mvk-con-h2', '指定摘要字段（可选）'),
      el('div', 'mvk-con-line', cur ? `现在的摘要字段：${cur}` : '现在没有指定摘要字段。'),
      ...(v.stat ? [sel] : [el('div', 'mvk-con-line', '这段聊天里还没有变量（或这张卡不是当前聊天的卡），列不出字段：用这张卡聊一层后再看。')]),
      el('div', 'mvk-con-note', '指定以后，插件把这个字段当摘要的投递口：模型每轮往里写的文字，插件收进存档、按楼层整理，然后把这个字段清空；早的摘要按规则放进提示词，提到旧事时调出来。原卡要是靠这个字段自己显示「最近几条」（状态栏、世界书里的规则），清空后就看不到了，请先确认。总结、大总结、未了结原卡没有，不装。'));
  }
  function renderRework() {
    const on = deps.getChoice(v.cardId) === 'assistant';
    rwBox.hidden = !on;
    if (!on) return;
    const orig = rwOriginal();
    const cands = activeCandidates(v.config);
    const keep = new Set(rwAdd());
    rwChecks = cands.map(c => {
      const label = el('label', 'checkbox_label mvk-con-check');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = keep.has(c.path);
      label.append(input, el('span', '', `给「${c.label}」（${c.path}）加「活跃」开关`));
      return { path: c.path, input, label };
    });
    rwActive.replaceChildren(...(cands.length ? [el('div', 'mvk-con-note', '适配配置里这几组对象没有离场字段（离场时不会移出变量）。勾上的，让模型给它们加「活跃」开关：离场写 false，插件在你发下一条消息时把它存档、移出变量。'), ...rwChecks.map(x => x.label)] : []));
    if (!v.current) rwLine.textContent = '这张卡不是当前聊天用的卡：先切到用它的聊天。';
    else if (!orig) rwLine.textContent = '这张卡的脚本库最外层没找到注册变量结构（registerMvuSchema）的脚本：插件没法改（放在文件夹里的脚本暂时认不出）。';
    else if (!v.config) rwLine.textContent = `找到结构脚本「${orig.name || orig.id}」（约 ${String(orig.content || '').length} 字）。先在上面写好适配配置并保存，再让模型改结构。`;
    else rwLine.textContent = `找到结构脚本「${orig.name || orig.id}」（约 ${String(orig.content || '').length} 字）。让模型改好、核对、确认后，复制一份副本装上。`;
    rwAsk.hidden = !v.current || !orig || !v.config;
  }
  function render(next) {
    v = next;
    node.hidden = !v || !v.native;
    if (node.hidden) return;
    cfgLine.textContent = describeConfig(v.config);
    why.textContent = v.current ? '' : '这张卡不是当前聊天用的卡：让模型写配置、找字段要用这段聊天的变量，先切到用它的聊天。';
    why.hidden = !why.textContent;
    askBtn.hidden = !v.current;
    pickBtn.hidden = !v.current;
    if (!v.current) pickBox.hidden = true;
    renderChoice();
    renderFields();
    renderSummary();
    renderRework();
  }
  return { node, render };
}
