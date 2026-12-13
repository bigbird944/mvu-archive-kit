// MVU 变量库管理插件 · 智能助手改结构（v0.8 第 14 条 = 原生 MVU 卡③，规格书 §9.25.25）
// 原生卡的 Zod 结构默认（z.object）会丢掉它不认识的字段，直接往变量里加「记事」会被丢掉，所以要改卡的变量结构脚本。
// 驾驶员 12-12 定的做法：复制一份副本；副本里原来的结构脚本留着、停用（撤回时恢复启用）；模型照原脚本改一份新的（原样保留、
// 只加「记事」这一块，可选给几个集合加「活跃」开关），插件核对后给用户看，用户确认才写。
// 纯逻辑：找脚本、拼请求、解析回复、核对、合并适配配置、组出要装的组件。读写卡在 shell/cardio.mjs 的 installNativeRework。

import { bookEntry } from './mvupreset.mjs';
import { ID_PREFIX } from './cardkit.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');
const nl = t => String(t).replace(/\r\n/g, '\n');

export const REWORK_VERSION = '0.1.0';
export const REWORK_DIR = '预设/原生附加';
export const REWORK_SCRIPT_ID = `${ID_PREFIX}native-schema`;
export const REWORK_SCRIPT_NAME = '[存档插件]变量结构（智能助手改）';
export const REWORK_RULES_NAME = '[mvu_update][存档插件]变量更新规则·原生附加';
export const REWORK_INIT_NAME = '[InitVar][存档插件]核心记事';
const RECORD_RULES = '预设/共用/记事规则.md';
const CORE_SCHEMA = '预设/版块/核心/结构.js';
const NOTES_BEGIN = '// @记事:begin';
const NOTES_END = '// @记事:end';

/** 卡里注册变量结构的脚本（开着的、写了 registerMvuSchema 的）。只看脚本库最外层，文件夹里的认不出 */
export function findSchemaScripts(card) {
  const th = card && card.data && card.data.extensions && card.data.extensions.tavern_helper;
  const list = isObj(th) && Array.isArray(th.scripts) ? th.scripts : [];
  return list.filter(s => isObj(s) && s.enabled !== false && !str(s.id).startsWith(ID_PREFIX) && /registerMvuSchema\s*\(/.test(str(s.content)));
}

/** 从「核心」版块的结构文件里取出记事那一段（插件三套结构里一字不差的那段），给模型原样放进去 */
export function extractNotesBlock(coreSchema) {
  const t = nl(str(coreSchema));
  const a = t.indexOf(NOTES_BEGIN);
  const b = t.indexOf(NOTES_END);
  if (a < 0 || b < a) throw new Error('「核心」版块的结构文件里找不到记事那一段');
  return t.slice(t.indexOf('\n', a) + 1, b).trimEnd();
}

/** 读③要用的文件 */
export async function readReworkFiles(readFile) {
  return {
    coreSchema: await readFile(CORE_SCHEMA),
    recordRules: await readFile(RECORD_RULES),
    kit: await readFile(`${REWORK_DIR}/适配.yaml`),
    rules: await readFile(`${REWORK_DIR}/规则.md`),
    initVar: await readFile(`${REWORK_DIR}/初始变量.json`),
  };
}

/**
 * 适配配置里哪些集合没有离场字段（presence），可以让模型给它们加「活跃」。
 * @returns {{ path: string, label: string }[]}
 */
export function activeCandidates(config) {
  return (isObj(config) && Array.isArray(config.collections) ? config.collections : [])
    .filter(c => isObj(c) && str(c.path) && !str(c.path).startsWith('记事') && !(isObj(c.presence) && str(c.presence.field)))
    .map(c => ({ path: c.path, label: str(c.label) || str(c.id) || c.path }));
}

/**
 * 给模型的请求（不发聊天记录：只发卡名、原来的结构脚本、要加的那段）。
 * @param addActive 要加「活跃」的集合路径（[]= 不加）
 */
export function buildReworkAsk({ cardName = '', script = '', notesBlock = '', addActive = [] }) {
  const system = [
    '你是 SillyTavern 角色卡的 MVU 变量结构脚本（Zod 4，酒馆助手环境里 z 是全局的）修改助手。',
    '你要做的是在不改变原有行为的前提下，给结构加东西。规则：',
    '1. 原脚本的每一行都要保留（import、函数、字段、默认值、transform、注释都不动），不重排、不改名、不删。',
    '2. 在根结构（传给 registerMvuSchema 的那个对象）里加一个顶层字段「记事」，它的定义用下面给的那段代码，一字不改地放在脚本里（放在根结构定义之前），根结构里写 记事: 记事。',
    '   根结构如果不是直接的 z.object({...})（比如套了 .prefault、.transform），就把「记事: 记事」加进最里面的那个 z.object({...})。',
    ...(addActive.length ? [
      `3. 给这几组对象的「单个对象」结构各加一个字段 活跃: z.preprocess(v => (v === false || v === 'false' || v === '否' ? false : true), z.boolean()).prefault(true)：${addActive.join('、')}。`,
      '   这几组是「名字/键 → 对象」的表，加在表里每个对象的 z.object({...}) 里；找不到对应结构的就不加，在最后用注释写明。',
    ] : []),
    `${addActive.length ? 4 : 3}. 只输出改好的完整脚本，放在一个 \`\`\`js 代码块里，代码块外面不要写别的。`,
  ].join('\n');
  const prompt = [
    `角色卡：${cardName || '（没有名字）'}`,
    '【要加的记事定义（原样放进去）】',
    '```js',
    notesBlock,
    '```',
    '【原来的结构脚本】',
    '```js',
    nl(script),
    '```',
  ].join('\n');
  return { system, prompt };
}

/** 从模型的回复里取出脚本：最长的那个代码块；没有代码块时当整段都是脚本 */
export function parseReworkReply(reply) {
  const t = nl(str(reply));
  const blocks = [...t.matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)].map(m => m[1]);
  const code = (blocks.length ? blocks.sort((a, b) => b.length - a.length)[0] : t).trim();
  return code;
}

/** 两段脚本按行比：原来有、新的没有的行（去掉首尾空白，空行不算） */
function missingLines(original, code) {
  const count = new Map();
  for (const l of nl(code).split('\n').map(x => x.trim()).filter(Boolean)) count.set(l, (count.get(l) || 0) + 1);
  const out = [];
  for (const l of nl(original).split('\n').map(x => x.trim()).filter(Boolean)) {
    const n = count.get(l) || 0;
    if (n > 0) count.set(l, n - 1); else out.push(l);
  }
  return out;
}

/** 只看语法、不执行：import、export 换掉后交给 Function 解析（浏览器禁止 eval 时说没法查） */
export function syntaxProblem(code) {
  const body = nl(code)
    .replace(/^\s*import\s+[\s\S]*?from\s*['"][^'"]+['"]\s*;?/gm, m => m.replace(/[^\n]/g, ' '))
    .replace(/^\s*import\s*['"][^'"]+['"]\s*;?/gm, m => m.replace(/[^\n]/g, ' '))
    .replace(/^\s*export\s+(default\s+)?/gm, m => ' '.repeat(m.length));
  try {
    // eslint-disable-next-line no-new-func
    new Function(`return async () => {\n${body}\n};`);
    return '';
  } catch (e) {
    if (e && e.name === 'EvalError') return 'unchecked';
    return e && e.message ? e.message : String(e);
  }
}

/**
 * 核对模型改出来的脚本。
 * @returns {{ ok: boolean, errors: string[], warnings: string[], missing: string[], added: number }}
 */
export function checkRework({ original = '', code = '', notesBlock = '', addActive = [] }) {
  const errors = [];
  const warnings = [];
  const c = nl(code);
  if (!c.trim()) return { ok: false, errors: ['没有拿到脚本'], warnings, missing: [], added: 0 };
  const syn = syntaxProblem(c);
  if (syn === 'unchecked') warnings.push('这个浏览器不让插件检查语法，请自己看一下');
  else if (syn) errors.push(`脚本有语法错误：${syn}`);
  if (!/registerMvuSchema\s*\(/.test(c)) errors.push('改好的脚本里没有 registerMvuSchema（没有注册结构）');
  const lostNotes = missingLines(notesBlock, c).filter(l => !l.startsWith('//'));
  if (lostNotes.length) errors.push(`记事那段没有原样放进去（缺 ${lostNotes.length} 行，比如：${lostNotes[0]}）`);
  if (!/记事\s*:\s*记事/.test(c)) errors.push('根结构里没有「记事: 记事」');
  const missing = missingLines(original, c).filter(l => !l.startsWith('//'));
  const lostImports = missing.filter(l => /^import\b/.test(l));
  if (lostImports.length) errors.push(`原脚本的 import 不见了：${lostImports.join('；')}`);
  if (missing.length) warnings.push(`原脚本里有 ${missing.length} 行在新脚本里找不到（可能是改写了那一行，也可能是删了），下面列出来了，请看一眼`);
  for (const p of addActive) {
    const last = String(p).split('.').pop();
    if (!c.includes(last)) warnings.push(`「${p}」在新脚本里找不到，活跃可能没加上`);
  }
  if (addActive.length && (c.match(/活跃\s*:/g) || []).length < addActive.length + 1) warnings.push('「活跃」字段的数量比要加的集合少，可能有的没加上');
  const added = Math.max(0, nl(c).split('\n').filter(l => l.trim()).length - (nl(original).split('\n').filter(l => l.trim()).length - missing.length));
  return { ok: errors.length === 0, errors, warnings, missing, added };
}

/**
 * 装到副本上的适配配置：原生卡写好的那份 + 记事（原生附加的作者参数解析出来的）。
 * 加了活跃的集合改成按「活跃 = false」离场、玩家发消息时移出。
 */
export function mergeReworkConfig(nativeConfig, kitConfig, addActive = []) {
  if (!isObj(nativeConfig) || !Array.isArray(nativeConfig.collections)) throw new Error('这张卡还没有适配配置：先在上面写一份并保存');
  if (!isObj(kitConfig) || !isObj(kitConfig.notes)) throw new Error('原生附加的作者参数里没有记事');
  const out = JSON.parse(JSON.stringify(nativeConfig));
  const act = new Set(addActive);
  out.collections = out.collections.filter(c => !(isObj(c) && str(c.path).startsWith(`${kitConfig.notes.path || '记事'}.`)))
    .map(c => (act.has(c.path) ? { ...c, presence: { field: '活跃', absentValues: [false] } } : c));
  const used = new Set(out.collections.map(c => c.id).filter(Boolean));
  for (const c of kitConfig.collections || []) if (!used.has(c.id)) out.collections.push(JSON.parse(JSON.stringify(c)));
  out.notes = JSON.parse(JSON.stringify(kitConfig.notes));
  if (act.size) out.sweep = 'user';
  return out;
}

/** 规则里「活跃」那一段：只在加了活跃时出现 */
export function activeRules(addActive) {
  if (!addActive.length) return '';
  return [
    `- ${addActive.join('、')} 里的每个对象有一个「活跃」开关（默认 true）。对象离场、死亡、结束、用完时把它改成 false，不要删除这个对象；`,
    '  玩家发下一条消息时插件把它存档、移出变量。它回来时照常写更新，插件会把存档里的资料放回来。',
  ].join('\n');
}

/**
 * 组出要装进副本的东西：新的结构脚本（照原脚本的样子，换编号和名字）+ 世界书条目（初始变量、更新规则）。
 * @returns {{ components: { scripts, entries }, disable: string[] }}  disable = 要停用的原结构脚本（id 或名字）
 */
export function buildReworkComponents({ files, code, originals, addActive = [] }) {
  if (!Array.isArray(originals) || !originals.length) throw new Error('这张卡里没找到注册变量结构的脚本');
  let initVar;
  try { initVar = JSON.parse(files.initVar); } catch (e) { throw new Error(`原生附加的初始变量不是合法的 JSON：${e.message}`); }
  const record = nl(str(files.recordRules)).trimEnd();
  if (!record) throw new Error('缺少记事规则');
  const rules = nl(str(files.rules)).trimEnd().split('{{活跃规则}}').join(activeRules(addActive)).split('{{记事规则}}').join(record);
  const base = originals[0];
  const script = {
    ...JSON.parse(JSON.stringify(base)),
    id: REWORK_SCRIPT_ID, name: REWORK_SCRIPT_NAME, enabled: true, content: nl(code),
    info: `存档插件的智能助手照「${str(base.name) || '原来的结构脚本'}」改的（加了核心记事${addActive.length ? `，给 ${addActive.join('、')} 加了活跃` : ''}）。原来的脚本停用着，撤回时恢复。`,
  };
  return {
    components: {
      scripts: [script],
      entries: [
        bookEntry({ comment: REWORK_INIT_NAME, content: JSON.stringify(initVar, null, 2), depth: 0, order: 9999, enabled: false }),
        bookEntry({ comment: REWORK_RULES_NAME, content: rules, depth: 1, order: 9980 }),
      ],
    },
    disable: originals.map(s => str(s.id) || str(s.name)),
  };
}
