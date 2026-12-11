// MVU 变量库管理插件 · 调用模型的模板化、校正（v0.5 第 5 步 5d，插件规格书 §9.28.2a、§9.28.2c、§9.28.2d）
// 这里只拼请求、解析回复、核对，不发请求（发请求在 shell/model.mjs），也不写仓库、不写变量。
// 统一规矩（§9.28.2d）：模型回什么都原样给玩家看；核对只标出问题，不自动改；写进去之前一定要玩家确认；预览都在副本上做。
import { getPath, splitPath } from './core.mjs';
import { kindOf, checkDexEdit, changedFields, estimateTokens } from './dex.mjs';
import { extractJson } from './assistant.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const KIND_LABEL = { string: '文字', number: '数字', boolean: '是／否', array: '列表', object: '对象', null: '空（填什么类型都行）' };

/** 发出去的内容超过这么多 token 只提醒、不截断（§9.28.2a，和 §9.28.3 同一规矩） */
export const ASK_WARN_TOKENS = 30000;

// ───────── 调用模型的模板化（§9.28.2a） ─────────

/**
 * 拼「把这几条具名做成模板」的请求。只发选中的具名和它们集合的字段名、类型，不发聊天记录。
 * @param entries [{ key, name, data }]（同一个集合）
 * @returns {{ system, prompt, tokens, over }}
 */
export function buildTemplateAsk({ collection = '', label = '', entries = [] }) {
  const first = entries[0] && isObj(entries[0].data) ? entries[0].data : {};
  const fields = Object.entries(first).map(([k, v]) => `- ${k}：${KIND_LABEL[kindOf(v)] || kindOf(v)}`).join('\n');
  const system = [
    '你帮玩家把角色扮演里出现过的具体对象，提炼成同一类对象的「模板」。模板 = 每个字段的典型值 + 每个字段的填写建议。',
    '要求：',
    '1. 去掉只属于这个对象的个人化内容（名字、身世、个人经历、只属于他的关系这类），换成这一类对象共通的、或者有代表性的典型值。',
    '2. 给每一个字段写填写建议：生成这一类新对象时这个字段该怎么写、有没有格式约束、取值范围。例如「姓名：西式名，名＋姓，不加称号」「等级：3–6 之间的整数」。',
    '3. 给了好几条时，从几条里归纳共通的部分和取值范围（例如「守卫的等级在 3–6 之间」），不要只照抄第一条。',
    '4. 字段名、字段类型都不能改，一个不多一个不少；数字字段只能填数字，是／否字段只能填 true 或 false，建议写进 hints，不要塞进值里。列表、对象里面可以放一两个示例项。',
    '5. 尽量不要留空：确实没有共通值的，也填一个典型的示例值，再在建议里说明可以怎么变。',
    '6. 起一个简短的模板名字（如「守卫」），再给几个关键词（新对象的名字、身份里出现这些词时参考这个模板）。',
    '只输出一个 ```json 代码块，格式：{"name":"模板名字","keywords":["关键词"],"data":{字段:典型值},"hints":{字段:"填写建议"}}。代码块外可以用一两句大白话说明你拿不准的地方。',
  ].join('\n');
  const prompt = [
    `集合：${label || collection}${label && collection && label !== collection ? `（${collection}）` : ''}`,
    `字段和类型：\n${fields || '（没有字段）'}`,
    `具体对象（共 ${entries.length} 条）：`,
    ...entries.map((e, i) => `【${i + 1}】${e.name || e.key}（${e.key}）\n${JSON.stringify(e.data, null, 1)}`),
  ].join('\n\n');
  const tokens = estimateTokens(system) + estimateTokens(prompt);
  return { system, prompt, tokens, over: tokens > ASK_WARN_TOKENS };
}

/**
 * 解析模型回的模板草稿，整理成能放进编辑框的样子：字段以第一条具名（original）为准，
 * 模型漏了的字段用第一条的值补上，多出来的字段丢掉，都记进 notes 给玩家看；类型不对的照原样放进草稿，由保存时的核对拦下（只标出来，不偷偷改）。
 * @returns {{ ok: boolean, reason?: string, draft?: { name, keywords, data, hints }, notes: string[] }}
 */
export function parseTemplateReply(text, original) {
  const raw = extractJson(text);
  if (!isObj(raw)) return { ok: false, reason: '模型的回复里没有找到合法的 JSON（原文在下面）', notes: [] };
  const notes = [];
  const base = isObj(original) ? original : {};
  const got = isObj(raw.data) ? raw.data : null;
  if (!got) notes.push('回复里没有 data（各字段的典型值），先用第一条的内容顶上');
  const data = {};
  for (const k of Object.keys(base)) {
    if (got && Object.hasOwn(got, k)) data[k] = clone(got[k]);
    else { data[k] = clone(base[k]); if (got) notes.push(`模型漏了字段「${k}」，先用第一条的值补上`); }
  }
  if (got) for (const k of Object.keys(got)) if (!Object.hasOwn(base, k)) notes.push(`模型多写了字段「${k}」，模板不能加字段，已丢掉`);
  for (const k of Object.keys(base)) {
    const kb = kindOf(base[k]);
    const kd = kindOf(data[k]);
    if (kb !== 'null' && kd !== 'null' && kb !== kd) notes.push(`「${k}」的类型不对：原来是${KIND_LABEL[kb]}，模型给的是${KIND_LABEL[kd]}，保存前要改`);
  }
  const hintsRaw = isObj(raw.hints) ? raw.hints : {};
  const hints = Object.fromEntries(Object.keys(base).map(k => [k, typeof hintsRaw[k] === 'string' ? hintsRaw[k] : '']));
  const noHint = Object.keys(base).filter(k => !hints[k].trim());
  if (noHint.length) notes.push(`这些字段没有填写建议：${noHint.join('、')}`);
  const keywords = Array.isArray(raw.keywords) ? raw.keywords.filter(k => typeof k === 'string' && k.trim()).map(k => k.trim()) : [];
  return { ok: true, draft: { name: typeof raw.name === 'string' ? raw.name.trim() : '', keywords, data, hints }, notes };
}

// ───────── 校正（§9.28.2c） ─────────

export const CORRECT_MODES = Object.freeze({ fix: '校正', regen: '重新生成' });

/** 路径拼回 MVU 指令里的写法：段落里没有点、方括号、引号时用点连，否则用方括号 */
export function joinPath(segs) {
  return segs.map((s, i) => (/^[^.[\]'"\\]+$/.test(s) ? `${i ? '.' : ''}${s}` : `[${JSON.stringify(s)}]`)).join('');
}

/**
 * 拼校正的请求：要模型回 MVU 的更新指令（`_.set(...)`），只改这个对象。
 * @param path      这个对象在变量里的完整路径（段落数组）
 * @param template  参考的模板 { name, data, hints }，没有就 null
 * @param mode      'fix'（只改不合理的字段）| 'regen'（照模板重写整条，编号不变）
 */
export function buildCorrectAsk({ path, name = '', data, template = null, note = '', mode = 'fix' }) {
  const p = joinPath(path);
  const system = [
    '你帮玩家校正角色扮演变量里的一个对象。只能输出 MVU 的变量更新指令，放在 <UpdateVariable> 和 </UpdateVariable> 之间，一行一条：',
    `_.set('完整路径', 新值);//为什么改`,
    `- 完整路径从「${p}」开始往下写，例如 _.set('${p}.某个字段', 新值)；不能改这个对象以外的东西。`,
    '- 新值用 JSON 写：文字加双引号，数字、true／false 直接写，列表、对象写完整的 JSON。',
    '- 字段名、字段类型都不能改，不能给这个对象加新的第一层字段，也不能删它的字段。',
    mode === 'regen'
      ? '- 这次是「重新生成」：参照模板（有的话）和玩家的说明，把这个对象的每个第一层字段都重新写一遍，每个字段一条 _.set；编号不变，名字除非玩家说要改，否则保留。'
      : '- 这次是「校正」：只改明显不合理、和设定冲突、写错格式或者玩家指出的字段，合理的字段不要动；能少改就少改。确实没什么要改的，就输出一个空的 <UpdateVariable></UpdateVariable>，并在外面说明。',
    '指令块外面可以用一两句大白话说明你改了什么、拿不准什么。',
  ].join('\n');
  const parts = [`对象：${name || path[path.length - 1] || ''}（路径 ${p}）`, `现在的内容：\n${JSON.stringify(data, null, 1)}`];
  if (template && isObj(template.data)) {
    const hints = isObj(template.hints) ? Object.entries(template.hints).filter(([, v]) => typeof v === 'string' && v.trim()) : [];
    parts.push(`参考模板「${template.name || ''}」的典型值：\n${JSON.stringify(template.data, null, 1)}` + (hints.length ? `\n填写建议：\n${hints.map(([k, v]) => `- ${k}：${v}`).join('\n')}` : ''));
  }
  parts.push(note ? `玩家说哪里不对：${note}` : '玩家没有具体说明，请按设定和常理检查。');
  const prompt = parts.join('\n\n');
  const tokens = estimateTokens(system) + estimateTokens(prompt);
  return { system, prompt, tokens, over: tokens > ASK_WARN_TOKENS };
}

/** 从回复里取出指令块的正文；没有 <UpdateVariable> 块时就用整段（玩家也可能直接贴几行指令） */
export function extractCommandBlock(text) {
  const s = String(text ?? '');
  const blocks = [...s.matchAll(/<UpdateVariable>([\s\S]*?)<\/UpdateVariable>/gi)];
  if (blocks.length) return blocks[blocks.length - 1][1].trim();
  const open = s.search(/<UpdateVariable>/i);
  if (open >= 0) return s.slice(open).replace(/<UpdateVariable>/i, '').trim(); // 有头没尾：取到结尾
  return s.trim();
}

/** 读一个 JS 风格的值（单引号字符串也认）；读不出返回 { error } */
function parseValue(src) {
  const s = src.trim();
  if (!s) return { error: '少了值' };
  if (s[0] === "'") {
    const m = s.match(/^'((?:\\.|[^'\\])*)'$/);
    if (!m) return { error: `读不出这个文字：${s.slice(0, 40)}` };
    try { return { value: JSON.parse(`"${m[1].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`) }; } catch { return { value: m[1] }; }
  }
  if (s === 'undefined') return { value: null };
  try { return { value: JSON.parse(s) }; } catch { /* 下面再试 */ }
  // 单引号的 JSON（模型常写成 {'a': 1}）：在不在双引号里面的地方把单引号换成双引号再试
  if (/^[[{]/.test(s)) {
    let out = '';
    let inD = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && inD) { out += c + (s[i + 1] || ''); i++; continue; }
      if (c === '"') inD = !inD;
      out += !inD && c === "'" ? '"' : c;
    }
    try { return { value: JSON.parse(out) }; } catch { /* 读不出 */ }
  }
  return { error: `读不出这个值：${s.slice(0, 40)}` };
}

/** 一条指令括号里的内容按最外层的逗号分开（引号、括号里的逗号不算） */
function splitArgs(src) {
  const out = [];
  let depth = 0;
  let q = '';
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      cur += c;
      if (c === '\\') { cur += src[i + 1] || ''; i++; } else if (c === q) q = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; cur += c; continue; }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const OPS = { set: 'set', add: 'add', delete: 'delete', remove: 'delete', unset: 'delete', insert: 'insert', assign: 'insert' };

/**
 * 小解析器：认 MVU 的 _.set / _.add / _.delete（remove、unset）/ _.insert（assign）。
 * 不调 MVU、不发事件，给图鉴里的校正预览用，也是没有 MVU 时的后备（§9.28.2d）。
 * @returns {{ op, path: string[], args: any[], raw: string, reason: string, error?: string }[]}
 */
export function parseCommands(text) {
  const s = String(text ?? '');
  const out = [];
  const re = /_\.(set|add|delete|remove|unset|insert|assign)\s*\(/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index;
    let i = re.lastIndex;
    let depth = 1;
    let q = '';
    for (; i < s.length && depth > 0; i++) {
      const c = s[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
      if (c === '"' || c === "'" || c === '`') q = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    const inner = s.slice(re.lastIndex, i - 1);
    const rest = s.slice(i).match(/^\s*;?\s*\/\/([^\n]*)/);
    const cmd = { op: OPS[m[1]], path: [], args: [], raw: s.slice(start, i).trim(), reason: rest ? rest[1].trim() : '' };
    re.lastIndex = i;
    if (depth > 0) { cmd.error = '括号没有闭合'; out.push(cmd); continue; }
    const parts = splitArgs(inner);
    const head = parts.length ? parseValue(parts[0]) : { error: '少了路径' };
    if (head.error || typeof head.value !== 'string') { cmd.error = head.error || '路径要写成文字'; out.push(cmd); continue; }
    cmd.path = splitPath(head.value);
    for (const p of parts.slice(1)) {
      const v = parseValue(p);
      if (v.error) { cmd.error = v.error; break; }
      cmd.args.push(v.value);
    }
    out.push(cmd);
  }
  return out;
}

const parentOf = (root, segs) => {
  let cur = root;
  for (const seg of segs.slice(0, -1)) {
    if (!cur || typeof cur !== 'object' || !(seg in cur)) return null;
    cur = cur[seg];
  }
  return cur && typeof cur === 'object' ? cur : null;
};

/**
 * 在副本上执行指令（小解析器的后备执行；MVU 在时由 MVU 执行）。
 * @returns {{ result, errors: { index, message }[] }}  result 是新的副本
 */
export function applyCommands(root, cmds) {
  const result = clone(root);
  const errors = [];
  cmds.forEach((c, index) => {
    if (c.error) { errors.push({ index, message: c.error }); return; }
    const segs = c.path;
    if (!segs.length) { errors.push({ index, message: '路径是空的' }); return; }
    const parent = parentOf(result, segs);
    const last = segs[segs.length - 1];
    if (!parent) { errors.push({ index, message: `路径不对：${joinPath(segs.slice(0, -1))} 不存在` }); return; }
    if (c.op === 'set') {
      if (!c.args.length) { errors.push({ index, message: '少了新值' }); return; }
      parent[last] = clone(c.args[c.args.length - 1]);
    } else if (c.op === 'add') {
      const d = c.args[c.args.length - 1];
      if (typeof parent[last] !== 'number' || typeof d !== 'number') { errors.push({ index, message: '_.add 只能给数字加减' }); return; }
      parent[last] += d;
    } else if (c.op === 'delete') {
      const target = c.args.length ? parent[last] : parent;
      const key = c.args.length ? c.args[0] : last;
      if (!target || typeof target !== 'object') { errors.push({ index, message: '要删的地方不存在' }); return; }
      if (Array.isArray(target)) {
        const idx = typeof key === 'number' ? key : target.findIndex(x => same(x, key));
        if (idx < 0 || idx >= target.length) { errors.push({ index, message: '列表里没有要删的这一项' }); return; }
        target.splice(idx, 1);
      } else {
        if (!(key in target)) { errors.push({ index, message: `没有「${key}」可删` }); return; }
        delete target[key];
      }
    } else if (c.op === 'insert') {
      const target = parent[last];
      if (Array.isArray(target)) {
        if (c.args.length >= 2 && typeof c.args[0] === 'number') target.splice(c.args[0], 0, clone(c.args[1]));
        else target.push(clone(c.args[c.args.length - 1]));
      } else if (isObj(target) && c.args.length >= 2) target[String(c.args[0])] = clone(c.args[1]);
      else if (target === undefined && c.args.length === 1) parent[last] = clone(c.args[0]);
      else { errors.push({ index, message: '_.insert 的写法认不出' }); return; }
    }
  });
  return { result, errors };
}

const under = (segs, base) => segs.length > base.length && base.every((s, i) => s === segs[i]);

/**
 * 核对一次校正的结果：只标出问题，不改东西（§9.28.2d）。
 * @param objPath    这个对象的完整路径（段落数组）
 * @param rootBefore 执行前的整份（副本）；rootAfter 执行后的整份
 * @param errors     执行时的错误（applyCommands 的，或 MVU 执行时收集的）
 * @param schema     这个对象在卡的变量结构里的那一段（没有就 null）
 * @returns {{ before, after, changed: string[], issues: { level, where, message }[] }}
 */
export function checkCorrection({ objPath, cmds, rootBefore, rootAfter, errors = [], schema = null }) {
  const before = getPath(rootBefore, objPath);
  const after = getPath(rootAfter, objPath);
  const issues = [];
  const where = (c, i) => `第 ${i + 1} 条${c && c.raw ? `（${c.raw.length > 60 ? `${c.raw.slice(0, 60)}…` : c.raw}）` : ''}`;
  if (!cmds.length) issues.push({ level: 'warn', where: '指令', message: '没有认出任何指令（模型可能觉得不用改，或者格式不对）' });
  cmds.forEach((c, i) => {
    if (c.error) return;
    if (!under(c.path, objPath)) { issues.push({ level: 'error', where: where(c, i), message: `路径不在这个对象（${joinPath(objPath)}）下面，不会写进去` }); return; }
    const was = getPath(rootBefore, c.path);
    const now = getPath(rootAfter, c.path);
    if (same(was, now)) issues.push({ level: 'warn', where: where(c, i), message: c.op === 'set' && c.args.length && same(c.args[c.args.length - 1], was) ? '没有效果：新值和原来一样' : '没有效果：执行后这一项没变（可能被卡的变量结构拦下了）' });
  });
  for (const e of errors) issues.push({ level: 'error', where: Number.isInteger(e.index) ? where(cmds[e.index], e.index) : '执行', message: e.message });
  if (!isObj(after)) issues.push({ level: 'error', where: '整条', message: '执行后这个对象不见了或者不是对象' });
  else if (isObj(before)) for (const x of checkDexEdit({ original: before, edited: after, schema })) issues.push({ level: x.level, where: x.path, message: x.message });
  const changed = isObj(before) && isObj(after) ? changedFields(after, before) : [];
  return { before, after, changed, issues };
}

/** 只留路径在这个对象下面的指令（不在下面的不执行，核对时照样列出来） */
export function commandsUnder(cmds, objPath) {
  return cmds.filter(c => !c.error && under(c.path, objPath));
}

/** 把指令重新拼成一段文字（给 MVU 执行用） */
export function commandsText(cmds) {
  return cmds.map(c => c.raw + (/;\s*$/.test(c.raw) ? '' : ';')).join('\n');
}
