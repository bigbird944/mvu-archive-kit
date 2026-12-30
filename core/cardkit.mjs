// MVU 变量库管理插件 · 卡片侧工具（v0.4）
// 纯逻辑：只处理「角色卡数据对象」，不联网、不调用酒馆接口。所有函数都返回新对象，不改传进来的卡。
// 外壳（酒馆扩展）负责：复制角色卡 → 用这里算出的结果写回副本 → 导出备份文件。
// 卡片结构依据：ST-UniPhone 提交 54bf570 的注入代码（data.character_book.entries、
// data.extensions.regex_scripts、data.extensions.tavern_helper.scripts）。未在真实酒馆验证。

import { withoutPresetSummary } from './mvupreset.mjs';

export const KIT_VERSION = '0.9.6.1';
export const META_KEY = 'mvk_archive';      // 写在 card.data.extensions 下的安装记录
export const ID_PREFIX = 'mvk-';            // 本插件加进卡里的脚本、正则的编号前缀
export const ENTRY_MARK = 'mvk_module';     // 本插件加进卡里的世界书条目的标记（在条目的 extensions 里）
export const BACKUP_SCHEMA = 'mvk/card-backup/v1';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const str = v => (typeof v === 'string' ? v : '');

const scriptsOf = card => {
  const th = card && card.data && card.data.extensions && card.data.extensions.tavern_helper;
  return isObj(th) && Array.isArray(th.scripts) ? th.scripts : [];
};
const regexesOf = card => {
  const l = card && card.data && card.data.extensions && card.data.extensions.regex_scripts;
  return Array.isArray(l) ? l : [];
};
const entriesOf = card => {
  const l = card && card.data && card.data.character_book && card.data.character_book.entries;
  return Array.isArray(l) ? l : [];
};
const isOurScript = x => isObj(x) && str(x.id).startsWith(ID_PREFIX);
const isOurEntry = e => isObj(e) && isObj(e.extensions) && !!e.extensions[ENTRY_MARK];
const entryRef = e => (e.id !== undefined && e.id !== null ? `id:${e.id}` : `comment:${str(e.comment)}`);

// 判断「像不像摘要 / 总结功能」用的词。名字里出现算「很可能」，只在内容里出现算「可能」。
const SUMMARY_NAME = /摘要|总结|小结|纪要|前情提要|剧情回顾|回顾|记事|大事记|summar|recap|chronicle/i;
const SUMMARY_BODY = /摘要|总结|小结|前情提要|剧情回顾|<\s*summary\b|summar(?:y|ize|ise)|recap/i;
const SUMMARY_VAR = /摘要|总结|小结|纪要|记事|大事记|近期事件|历史|回顾|summary|recap|history|memor/i;
const MVU_HINT = /mvu|MagVarUpdate|UpdateVariable|JSONPatch|stat_data|registerMvuSchema/i;

/**
 * 检查一张卡：有没有用 MVU、有没有自带摘要 / 总结功能、是否已经装过本插件的组件。
 * @param card      角色卡数据对象
 * @param statData  可选，卡当前的变量（stat_data），用来找「存摘要的变量」
 * @param extraEntries 可选，卡绑定的独立世界书的条目（外壳读出来传入；不传只看内嵌世界书）
 */
export function inspectCard(card, { statData, extraEntries } = {}) {
  const findings = [];
  const add = (where, ref, name, confidence, enabled, hint) => findings.push({ where, ref, name, confidence, enabled, hint });

  const entries = [...entriesOf(card), ...(Array.isArray(extraEntries) ? extraEntries : [])];
  for (const e of entries) {
    if (!isObj(e) || isOurEntry(e)) continue;
    const name = str(e.comment) || (Array.isArray(e.keys) ? e.keys.join('、') : '');
    const body = str(e.content);
    const enabled = e.enabled !== false && e.disable !== true;
    if (SUMMARY_NAME.test(name)) add('worldbook', entryRef(e), name, 'high', enabled, '条目名字像摘要/总结');
    else if (SUMMARY_BODY.test(body.slice(0, 600))) add('worldbook', entryRef(e), name || '（无名条目）', 'low', enabled, '条目内容提到摘要/总结');
  }
  for (const r of regexesOf(card)) {
    if (!isObj(r) || isOurScript(r)) continue;
    const name = str(r.scriptName);
    const enabled = r.disabled !== true;
    if (SUMMARY_NAME.test(name)) add('regex', str(r.id) || name, name, 'high', enabled, '正则名字像摘要/总结');
    else if (SUMMARY_BODY.test(str(r.findRegex))) add('regex', str(r.id) || name, name || '（无名正则）', 'low', enabled, '正则匹配的内容像摘要/总结');
  }
  for (const s of scriptsOf(card)) {
    if (!isObj(s) || isOurScript(s)) continue;
    const name = str(s.name);
    const enabled = s.enabled !== false;
    if (SUMMARY_NAME.test(name)) add('script', str(s.id) || name, name, 'high', enabled, '脚本名字像摘要/总结');
    else if (SUMMARY_BODY.test(str(s.content).slice(0, 4000))) add('script', str(s.id) || name, name || '（无名脚本）', 'low', enabled, '脚本内容提到摘要/总结');
  }
  if (isObj(statData)) {
    const walk = (node, path, depth) => {
      if (!isObj(node) || depth > 2) return;
      for (const [k, v] of Object.entries(node)) {
        const p = path ? `${path}.${k}` : k;
        if (SUMMARY_VAR.test(k)) add('variables', p, p, 'high', true, '变量名像是存摘要/总结/事件记录的地方');
        else walk(v, p, depth + 1);
      }
    };
    walk(statData, '', 0);
  }

  const textOf = x => JSON.stringify(x || '');
  const hasMvu = scriptsOf(card).some(s => MVU_HINT.test(str(s.name) + str(s.content).slice(0, 4000)))
    || regexesOf(card).some(r => MVU_HINT.test(str(r.scriptName) + str(r.findRegex)))
    || entries.some(e => isObj(e) && /\[mvu_(?:update|plot)\]|stat_data|UpdateVariable/i.test(str(e.comment) + str(e.content).slice(0, 800)))
    || isObj(statData);
  const meta = card && card.data && card.data.extensions && card.data.extensions[META_KEY];
  return {
    name: str(card && card.data && card.data.name) || str(card && card.name),
    hasMvu,
    installed: isObj(meta) && meta.installed === true ? { version: str(meta.version), injectedAt: str(meta.injectedAt), summaryMode: str(meta.summaryMode), mvuPreset: str(meta.mvuPreset), ...(meta.upFull === true ? { upFull: true } : {}) } : null,
    summary: {
      found: findings.some(f => f.confidence === 'high'),
      maybe: findings.some(f => f.confidence === 'low'),
      findings,
      // 发现了才需要用户三选一；没发现就直接用本插件的
      choices: findings.length ? ['replace-original', 'keep-original', 'merge'] : [],
    },
    counts: { entries: entries.length, regexes: regexesOf(card).length, scripts: scriptsOf(card).length, bytes: textOf(card).length },
  };
}

// ───────── 认出原生卡的记事字段（§9.28.5 第 4 步；给「核心记事三选一」的①②用） ─────────

// 按字段名猜它像核心记事的哪一样，从上往下比，先比中的算：「大总结」要排在「总结」前面（里面也有「总结」两个字）；
// 「近期事件」「event_log」这种是一条条往后加的记录，算摘要，所以摘要排在单独的「事件」前面。
const NOTE_KINDS = [
  ['open', /未了结|伏笔|悬念|线索|待办|未解|谜团|(^|_)open(_|s?$)|pending|thread/i],
  ['event', /大总结|大事记|里程碑|chronicle|milestone/i],
  ['summary', /摘要|日志|记录|近期|history|summar|(^|_)logs?$|memor|memo/i],
  ['event', /事件|event/i],
  ['digest', /总结|小结|纪要|回顾|recap|digest/i],
];
// 记事一类的「容器」：名字像、里面又是对象时，往里面找
const NOTE_BOX = /记事|笔记|备忘|档案|notes?$|journal/i;
export const NOTE_KIND_LABELS = Object.freeze({ summary: '摘要', digest: '总结', event: '大总结', open: '未了结' });

const shapeOf = v => {
  if (Array.isArray(v)) return v.every(x => typeof x === 'string') ? 'list' : 'array';
  if (isObj(v)) return Object.values(v).length && Object.values(v).every(isObj) ? 'records' : 'object';
  return typeof v === 'string' ? 'text' : 'other';
};

/**
 * 在原生 MVU 卡的变量里找像核心记事（摘要、总结、大总结、未了结）的字段，并列出世界书里提到这个字段名的条目
 * （①「停用原卡的相关总结字段」时，更新规则要用户自己改，插件只能把条目和字段名列出来，§9.25）。只按名字猜，由用户确认。
 * @param statData  卡的变量（stat_data）
 * @param entries   卡的世界书条目（内嵌的，外壳可以再加绑定的独立世界书的）
 * @returns {{ path, key, kind: 'summary'|'digest'|'event'|'open', label, shape: 'list'|'records'|'text'|'array'|'object'|'other', mentionedIn: { ref, name, enabled }[] }[]}
 */
export function guessNoteFields(statData, entries = []) {
  const out = [];
  if (!isObj(statData)) return out;
  const walk = (node, path, depth) => {
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('$') || k.startsWith('_')) continue; // MVU 的元数据、模板
      const p = path ? `${path}.${k}` : k;
      const hit = NOTE_KINDS.find(([, re]) => re.test(k));
      if (hit) { out.push({ path: p, key: k, kind: hit[0], label: NOTE_KIND_LABELS[hit[0]], shape: shapeOf(v) }); continue; }
      if (isObj(v) && depth < 3 && (NOTE_BOX.test(k) || depth < 1)) walk(v, p, depth + 1);
    }
  };
  walk(statData, '', 0);
  const list = Array.isArray(entries) ? entries.filter(e => isObj(e) && !isOurEntry(e)) : [];
  for (const f of out) {
    f.mentionedIn = list.filter(e => str(e.content).includes(f.key) || str(e.content).includes(f.path))
      .map(e => ({ ref: entryRef(e), name: str(e.comment) || (Array.isArray(e.keys) ? e.keys.join('、') : '') || '（无名条目）', enabled: e.enabled !== false && e.disable !== true }));
  }
  return out;
}

export const SUMMARY_MODE_LABELS = Object.freeze({
  'replace-original': '停用原卡的摘要/总结，改用本插件的',
  'keep-original': '保留原卡的摘要/总结，本插件的摘要功能不装',
  merge: '两边都保留（融合）：原卡照常工作，本插件把它的结果一并存档',
});

/** 导出备份：只含会被改动的三块（世界书、正则、脚本）和安装记录，用于一键还原 */
export function makeBackup(card, { avatar = '', now = '' } = {}) {
  const ext = (card && card.data && card.data.extensions) || {};
  return {
    schema: BACKUP_SCHEMA,
    kitVersion: KIT_VERSION,
    exportedAt: now,
    avatar,
    cardName: str(card && card.data && card.data.name) || str(card && card.name),
    data: {
      character_book: clone((card && card.data && card.data.character_book) || null),
      extensions: {
        tavern_helper: clone(ext.tavern_helper || null),
        regex_scripts: clone(Array.isArray(ext.regex_scripts) ? ext.regex_scripts : []),
        world: str(ext.world),
      },
    },
  };
}

/** 用备份还原一张卡（返回新卡）。备份格式不对会抛错。 */
export function restoreBackup(card, backup) {
  if (!isObj(backup) || backup.schema !== BACKUP_SCHEMA || !isObj(backup.data) || !isObj(backup.data.extensions)) {
    throw new Error('备份文件格式不对（不是本插件导出的备份）');
  }
  const out = clone(card);
  out.data ||= {};
  out.data.extensions ||= {};
  if (backup.data.character_book) out.data.character_book = clone(backup.data.character_book);
  else delete out.data.character_book;
  if (backup.data.extensions.tavern_helper) out.data.extensions.tavern_helper = clone(backup.data.extensions.tavern_helper);
  else delete out.data.extensions.tavern_helper;
  out.data.extensions.regex_scripts = clone(backup.data.extensions.regex_scripts || []);
  delete out.data.extensions[META_KEY];
  return out;
}

/** 撤回：去掉本插件加进去的全部组件，并把当初被它停用的原卡组件重新启用（返回新卡） */
export function removeInjection(card) {
  const out = clone(card) || {};
  const ext = out.data && out.data.extensions;
  if (!isObj(ext)) return out;
  const meta = isObj(ext[META_KEY]) ? ext[META_KEY] : {};
  const dis = isObj(meta.disabled) ? meta.disabled : {};
  const offEntries = new Set(Array.isArray(dis.entries) ? dis.entries : []);
  const offRegexes = new Set(Array.isArray(dis.regexes) ? dis.regexes : []);
  const offScripts = new Set(Array.isArray(dis.scripts) ? dis.scripts : []);

  if (isObj(ext.tavern_helper) && Array.isArray(ext.tavern_helper.scripts)) {
    ext.tavern_helper.scripts = ext.tavern_helper.scripts.filter(s => !isOurScript(s));
    for (const s of ext.tavern_helper.scripts) if (isObj(s) && offScripts.has(str(s.id) || str(s.name))) s.enabled = true;
  }
  if (Array.isArray(ext.regex_scripts)) {
    ext.regex_scripts = ext.regex_scripts.filter(r => !isOurScript(r));
    for (const r of ext.regex_scripts) if (isObj(r) && offRegexes.has(str(r.id) || str(r.scriptName))) r.disabled = false;
  }
  const book = out.data.character_book;
  if (isObj(book) && Array.isArray(book.entries)) {
    book.entries = book.entries.filter(e => !isOurEntry(e));
    for (const e of book.entries) if (isObj(e) && offEntries.has(entryRef(e))) e.enabled = true;
  }
  // 原卡里本来没有、由插件新建的区域：撤回时整个删掉，免得留下空壳（撤回后要和原卡一模一样）
  const made = isObj(meta.created) ? meta.created : {};
  if (made.tavernHelper && isObj(ext.tavern_helper) && Object.keys(ext.tavern_helper).every(k => k === 'scripts')
    && !(Array.isArray(ext.tavern_helper.scripts) && ext.tavern_helper.scripts.length)) delete ext.tavern_helper;
  if (made.regexScripts && Array.isArray(ext.regex_scripts) && !ext.regex_scripts.length) delete ext.regex_scripts;
  if (made.characterBook && isObj(book) && Object.keys(book).every(k => k === 'name' || k === 'entries' || k === 'extensions')
    && !book.name && !(isObj(book.extensions) && Object.keys(book.extensions).length)
    && !(Array.isArray(book.entries) && book.entries.length)) delete out.data.character_book;
  delete ext[META_KEY];
  if (made.extensions && !Object.keys(ext).length) delete out.data.extensions;
  return out;
}

/**
 * 往卡里加本插件的组件（返回新卡和一份改动清单）。重复执行是安全的：先撤回旧的再加新的。
 * @param components { scripts: [], regexes: [], entries: [] }
 *        每个组件可带 role：'summary' 表示它属于「摘要/总结」功能（按 summaryMode 决定装不装）
 * @param summaryMode  'replace-original' | 'keep-original' | 'merge' | ''（原卡没有摘要功能时留空）
 * @param inspection   inspectCard 的结果（用来知道该停用原卡的哪些组件）
 * @param mvuPreset    组件里带了 MVU 预设（role 为 'mvu'）时，写预设名；只允许用在原本没有 MVU 的卡上
 */
export function planInjection(card, { components = {}, summaryMode = '', inspection = null, adapterConfig = null, integration = 'standalone', mvuPreset = '', duplicatedFrom = '', now = '', disableScripts = [] } = {}) {
  if (!['', 'replace-original', 'keep-original', 'merge'].includes(summaryMode)) throw new Error(`不认识的摘要处理方式：${summaryMode}`);
  const findings = inspection && inspection.summary ? inspection.summary.findings : [];
  if (findings.some(f => f.confidence === 'high') && !summaryMode) {
    throw new Error('原卡自带摘要/总结功能，需要先选择处理方式（停用原卡的 / 保留原卡的 / 两边都保留）');
  }
  const hasMvuParts = ['scripts', 'regexes', 'entries'].some(k => Array.isArray(components[k]) && components[k].some(c => isObj(c) && c.role === 'mvu'));
  if (hasMvuParts && !mvuPreset) throw new Error('组件里带了 MVU 预设，但没有写是哪一套（mvuPreset）');
  if (mvuPreset && !hasMvuParts) throw new Error(`写了预设「${mvuPreset}」，但组件里没有预设内容`);
  if (hasMvuParts) {
    if (!inspection) throw new Error('注入 MVU 预设前需要先检查这张卡');
    if (inspection.hasMvu) throw new Error('这张卡已经在用 MVU 了，不能再注入预设的 MVU 结构');
  }
  const out = removeInjection(card);
  out.data ||= {};
  const created = { // 记下哪些区域原卡里本来没有，撤回时用
    extensions: !isObj(out.data.extensions),
    tavernHelper: !isObj(out.data.extensions && out.data.extensions.tavern_helper),
    regexScripts: !Array.isArray(out.data.extensions && out.data.extensions.regex_scripts),
    characterBook: !isObj(out.data.character_book),
  };
  out.data.extensions ||= {};
  const ext = out.data.extensions;
  if (mvuPreset && summaryMode === 'keep-original') components = withoutPresetSummary(components);
  const wanted = list => (Array.isArray(list) ? list : []).filter(c => isObj(c) && !(summaryMode === 'keep-original' && c.role === 'summary'));
  const strip = c => { const { role, ...rest } = clone(c); return rest; };

  const scripts = wanted(components.scripts).map(strip);
  const regexes = wanted(components.regexes).map(strip);
  const entries = wanted(components.entries).map(strip);
  for (const s of [...scripts, ...regexes]) {
    if (!str(s.id).startsWith(ID_PREFIX)) throw new Error(`组件编号必须以 ${ID_PREFIX} 开头：${s.id || s.name || s.scriptName}`);
  }

  const disabled = { entries: [], regexes: [], scripts: [] };
  if (summaryMode === 'replace-original') { // 只停用「很可能是」且当前启用着的；记下来，撤回时原样恢复
    const hit = where => new Set(findings.filter(f => f.where === where && f.confidence === 'high' && f.enabled).map(f => f.ref));
    const e = hit('worldbook'), r = hit('regex'), s = hit('script');
    for (const x of entriesOf(out)) if (e.has(entryRef(x))) { x.enabled = false; disabled.entries.push(entryRef(x)); }
    for (const x of regexesOf(out)) if (r.has(str(x.id) || str(x.scriptName))) { x.disabled = true; disabled.regexes.push(str(x.id) || str(x.scriptName)); }
    for (const x of scriptsOf(out)) if (s.has(str(x.id) || str(x.name))) { x.enabled = false; disabled.scripts.push(str(x.id) || str(x.name)); }
  }
  // 点名要停用的脚本（智能助手改结构时停用原来的结构脚本，第 14 条）：同样记下，撤回时恢复启用
  const offs = new Set(Array.isArray(disableScripts) ? disableScripts : []);
  for (const x of scriptsOf(out)) {
    const ref = str(x.id) || str(x.name);
    if (offs.has(ref) && !disabled.scripts.includes(ref)) { x.enabled = false; disabled.scripts.push(ref); }
  }

  const th = isObj(ext.tavern_helper) ? ext.tavern_helper : {};
  ext.tavern_helper = { ...th, scripts: [...(Array.isArray(th.scripts) ? th.scripts : []), ...scripts] };
  ext.regex_scripts = [...(Array.isArray(ext.regex_scripts) ? ext.regex_scripts : []), ...regexes];
  if (entries.length) {
    // 酒馆写卡时会校验：内嵌世界书必须同时有 extensions 和 entries（src/validator/TavernCardValidator.js）
    const book = isObj(out.data.character_book) ? out.data.character_book : { name: '', extensions: {}, entries: [] };
    const old = Array.isArray(book.entries) ? book.entries : [];
    let next = old.reduce((m, e) => (Number.isFinite(e && e.id) ? Math.max(m, e.id) : m), -1) + 1;
    book.entries = [...old, ...entries.map(e => ({
      ...e, id: next++, extensions: { ...(isObj(e.extensions) ? e.extensions : {}), [ENTRY_MARK]: str(e.comment) || true },
    }))];
    out.data.character_book = book;
  }
  ext[META_KEY] = {
    installed: true, version: KIT_VERSION, injectedAt: now, duplicatedFrom, summaryMode,
    scriptIds: scripts.map(s => s.id), regexIds: regexes.map(r => r.id), entryComments: entries.map(e => str(e.comment)),
    disabled, adapterConfig: clone(adapterConfig), integration, mvuPreset, created,
  };
  return {
    card: out,
    changes: {
      added: { scripts: scripts.length, regexes: regexes.length, entries: entries.length },
      disabled,
      skippedSummaryParts: summaryMode === 'keep-original',
      // 变量里那些「像摘要」的地方脚本关不掉，只能提醒
      variableNotes: findings.filter(f => f.where === 'variables').map(f => f.ref),
    },
  };
}

// 「按预设粒度补足字段」：本插件要用到的四种字段。缺了哪种，对应的功能就用不了。
const FIELD_ROLES = [
  { role: 'nameField', label: '名称', why: '没有名称字段时，只能按键名查找和触发', suggest: '名称' },
  { role: 'aliasField', label: '别名 / 昵称 / 代号', why: '没有别名字段时，剧情里用外号提到它不会触发', suggest: '别称' },
  { role: 'ownerField', label: '归属（它在谁身上 / 在哪里）', why: '没有归属字段时，角色离场不会带走身上的物品', suggest: '所在' },
  { role: 'presence', label: '是否在场', why: '没有在场字段时，对象只有被删除才会存档，变量不会变小', suggest: '在场' },
];

/**
 * 列出按参考规范的粒度，原卡每个集合还缺哪些字段。只给建议，不改任何东西。
 * 真要补字段，得同时改卡的变量结构定义和变量更新规则，所以默认不做，由用户勾选后再处理。
 */
export function suggestFieldFill(config) {
  const out = [];
  for (const col of (config && Array.isArray(config.collections) ? config.collections : [])) {
    const missing = FIELD_ROLES.filter(r => (r.role === 'presence' ? !col.presence : !col[r.role]))
      .map(r => ({ role: r.role, label: r.label, why: r.why, suggestedField: r.suggest }));
    if (missing.length) out.push({ collection: col.id, path: col.path, missing });
  }
  return out;
}
