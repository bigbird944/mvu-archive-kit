// MVU 变量库管理插件 · AI 助手（v0.3）
// 作用：让用户用自己的 API 调用模型，帮忙为一张卡生成「适配配置」，以及回答使用问题。
// 本模块不保存密钥、不打印密钥；密钥只在 callChatCompletion 的请求头里使用一次。
import { normalizeConfig, getPath } from './core.mjs';
import { guessFields } from './pick.mjs';
import { SAMPLE_KEY } from './schema.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 把变量库压缩成「结构轮廓」再发给模型：只保留键名、类型和很短的文字片段，
 * 避免把整段剧情数据发出去。
 */
export function describeShape(value, opts = {}) {
  const maxDepth = opts.maxDepth ?? 6;
  const maxKeys = opts.maxKeys ?? 24;
  // 12-13 第 4 条：一组对象里拿来当例子的那一个，字段放宽到 groupKeys 个（默认 80）：人物 39 个字段时，是否队友、好感度这些最该挑的排在后面，原来被截掉
  const groupKeys = opts.groupKeys ?? 80;
  const sample = opts.sampleChars ?? 12;
  const walk = (v, depth, wide = false) => {
    if (v === null) return 'null';
    if (Array.isArray(v)) return v.length ? [walk(v[0], depth + 1), `…共${v.length}项`] : [];
    if (typeof v === 'string') return v.length > sample ? `文字(${v.length}字):${v.slice(0, sample)}…` : `文字:${v}`;
    if (typeof v !== 'object') return typeof v === 'number' ? '数字' : typeof v === 'boolean' ? `布尔:${v}` : typeof v;
    const keys = Object.keys(v);
    if (depth >= maxDepth) return `对象(${keys.length}个键)`;
    const objs = keys.filter(k => isObj(v[k]));
    // 看起来像「以名字或编号做键的一组同类对象」：只展开第一个。只有一个、键是「结构里的默认样子」的：变量里还空着，照卡的结构放的例子
    const sampled = keys.length === 1 && keys[0] === SAMPLE_KEY && isObj(v[keys[0]]);
    if (sampled) return { '<一组对象，变量里还空着，下面是卡的结构给一个对象的默认样子>': walk(v[keys[0]], depth + 1, true) };
    if (keys.length >= 2 && objs.length === keys.length && looksAlike(v, keys)) {
      return { [`<一组对象，共${keys.length}个，键例：${keys.slice(0, 4).join('、')}>`]: walk(v[keys[0]], depth + 1, true) };
    }
    const limit = wide ? groupKeys : maxKeys;
    const out = {};
    for (const k of keys.slice(0, limit)) out[k] = walk(v[k], depth + 1);
    if (keys.length > limit) out['…'] = `另有${keys.length - limit}个键`;
    return out;
  };
  return walk(value, 0);
}

function looksAlike(obj, keys) {
  const first = new Set(Object.keys(obj[keys[0]]));
  if (!first.size) return false;
  let alike = 0;
  for (const k of keys.slice(1, 6)) {
    const ks = Object.keys(obj[k]);
    const shared = ks.filter(x => first.has(x)).length;
    if (shared >= Math.max(1, Math.min(first.size, ks.length) / 2)) alike++;
  }
  return alike >= Math.min(keys.length - 1, 5) / 2;
}

// 12-13 按轮回空间方案对比第 5 条更新：简要字段改用 briefFields（recallFields 还认）；补「只写不读」「按需」、文字状态当离场值、
// 人的「归属」不是归属字段、脚本管的路径和主角自己的东西不当集合
const CONFIG_GUIDE = `适配配置是一个 JSON 对象，告诉插件这张卡的变量库里「对象」放在哪里：
{
  "name": "卡名",
  "collections": [
    {
      "id": "集合的简短名字，不重复",
      "path": "这一组对象在变量库里的路径，用 . 分隔，例如 角色档案 或 系统.任务",
      "label": "给用户看的名字",
      "nameField": "对象里存放名字的字段；对象的键本身就是名字时留空字符串",
      "aliasField": "存放别名的字段；没有就留空字符串",
      "ownerField": "表示『在谁身上』的字段，值是另一个对象的键；没有就留空字符串",
      "presence": { "field": "表示是否离场的字段", "absentValues": [表示已离场的取值], "exceptField": "", "exceptValues": [true] },
      "keepRounds": 3,
      "matchKey": true,
      "briefFields": ["简要一档带的字段名"],
      "hiddenFields": ["模型照写、但不放回提示词的字段名"]
    }
  ]
}
规则：
1. 只有「以名字或编号做键、值是同类对象」的那些路径才算集合，例如角色、物品、任务、地点、组织。单个对象（如主角自己、世界状态）和纯数字不算。
2. 不要当集合的：
   - 卡的脚本自己维护、模型不该改的路径（名字像「后台」「缓存」「统计」的，或者明显是程序算出来的）；
   - 主角自己身上的技能、道具、装备（用掉、换掉就删了，不该再被读回来）。
3. ownerField 只给被持有的东西：物品、技能、装备、载具、召唤物。主人离场时它们跟着一起存档、回来时一起读回。
   人物、地点、势力里的「归属」「所属」是上级或阵营，不是「在谁身上」，不要填（填了主人离场会把下属一起收走）。
4. presence：只有对象里确实有表示在场／离场／结束的字段时才填；没有就写 null（这种集合只在对象被删除时存档）。
   absentValues 写「表示已离场」的取值：字段叫「在场」「活跃」时通常是 [false]；叫「冻结」「已离场」时通常是 [true]；
   文字状态也可以，比如「状态」字段取「死亡」「失败」「已解散」就算离场，写 ["死亡"] 这样的取值，要写结构轮廓里真的会出现的值。
   exceptField、exceptValues：另一个字段取这些值时不算离场，比如「不在场但是队友的留着」写 "exceptField": "是否队友", "exceptValues": [true]；用不着就写空字符串。
5. matchKey：对象的键就是名字（不是编号）时写 true。
6. briefFields：挑 3～8 个老对象再次出现时最需要知道的字段，比如身份、关系、好感、现状（给「简要」一档用，完整一档带全部字段）；拿不准就写 null（按字段名找身份、类型、现状、状态这类）。
7. hiddenFields：脚本每轮重算、只给脚本用的字段（比如算好的最终属性）可以列进来；嵌在里面的写 "*.字段名"（各层都去掉）或 "装备.字段名"（照路径）；没有就写 []。
8. 路径和字段名必须是结构轮廓里真实出现的，不要编造。结构轮廓里写着「另有 N 个键」的，是没展开的字段，不要猜它们的名字。`;

/** 生成「请帮我写适配配置」的对话消息 */
export function buildAdapterMessages({ cardName = '', statData, notes = '', shapeOptions } = {}) {
  const shape = describeShape(statData ?? {}, shapeOptions);
  return [
    { role: 'system', content:
      '你是 SillyTavern 角色卡的 MVU 变量库适配助手。用户会给你一张卡的变量库结构轮廓，你要输出这张卡的适配配置。\n\n' +
      CONFIG_GUIDE +
      '\n\n只输出一个 ```json 代码块，代码块外可以用一两句大白话说明你的判断和拿不准的地方。' },
    { role: 'user', content:
      `卡名：${cardName || '（未填）'}\n` + (notes ? `补充说明：${notes}\n` : '') +
      `变量库结构轮廓（文字已截短）：\n${JSON.stringify(shape, null, 1)}` },
  ];
}

/** 从模型回复里取出 JSON */
export function extractJson(text) {
  const s = String(text ?? '');
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fence) candidates.push(fence[1]);
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) candidates.push(s.slice(a, b + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch { /* 试下一个 */ }
  }
  return null;
}

/**
 * 用真实的变量库核对适配配置。
 * @returns {{ ok: boolean, config: object|null, errors: string[], warnings: string[] }}
 */
export function validateConfig(raw, statData) {
  const { config, errors } = normalizeConfig(raw);
  const warnings = [];
  if (!config) return { ok: false, config: null, errors, warnings };
  if (!config.collections.length) warnings.push('没有任何对象集合：插件不会存档任何东西（必须适配，见规格书 §9.20）');
  for (const col of config.collections) {
    const items = getPath(statData, col.path);
    if (items === undefined) { warnings.push(`「${col.path}」在当前变量库里不存在（可能还没出现过这类对象）`); continue; }
    if (!isObj(items)) { errors.push(`「${col.path}」不是一组对象，不能作为集合`); continue; }
    const values = Object.values(items);
    if (!values.length) { warnings.push(`「${col.path}」目前是空的，字段名无法核对`); continue; }
    const objs = values.filter(isObj);
    if (objs.length < values.length / 2) { errors.push(`「${col.path}」里的大多数值不是对象，不能作为集合`); continue; }
    const has = f => objs.some(o => f in o);
    if (col.nameField && !has(col.nameField)) errors.push(`「${col.path}」里没有名字字段「${col.nameField}」`);
    if (col.aliasField && !has(col.aliasField)) warnings.push(`「${col.path}」里没有别名字段「${col.aliasField}」`);
    if (col.ownerField && !has(col.ownerField)) warnings.push(`「${col.path}」里没有归属字段「${col.ownerField}」`);
    else if (col.ownerField && guessFields(objs).person) warnings.push(`「${col.path}」像人物（有性别、年龄、好感这类字段），人的「${col.ownerField}」一般是上级、阵营，不是「在谁身上」；当归属字段的话主人离场会把他一起收走，确认一下`);
    if (col.presence && !has(col.presence.field)) errors.push(`「${col.path}」里没有离场字段「${col.presence.field}」`);
    if (col.presence && col.presence.exceptField && !has(col.presence.exceptField)) warnings.push(`「${col.path}」里没有离场例外字段「${col.presence.exceptField}」`);
    for (const f of col.briefFields || col.recallFields || []) if (!has(f)) warnings.push(`「${col.path}」里没有简要字段「${f}」`);
    for (const f of col.hiddenFields || []) if (!f.includes('.') && !has(f)) warnings.push(`「${col.path}」里没有只写不读字段「${f}」`);
    if (!col.presence) warnings.push(`「${col.path}」没有离场字段：只在对象被删除时存档`);
  }
  // 记事的摘要栏（原生卡指定摘要字段时就是原卡的字段，§9.32）：在变量里有、却不是列表的，插件收不了
  if (config.notes) {
    const box = getPath(statData, config.notes.path);
    const field = config.notes.path ? `${config.notes.path}.${config.notes.summary}` : config.notes.summary;
    const v = isObj(box) ? box[config.notes.summary] : undefined;
    if (v !== undefined && !(Array.isArray(v) && v.every(x => typeof x === 'string'))) errors.push(`摘要字段「${field}」不是一列文字，插件没法把它当摘要收`);
  }
  return { ok: !errors.length, config: errors.length ? null : config, errors, warnings };
}

/** 解析模型回复并核对 */
export function parseAdapterReply(text, statData) {
  const raw = extractJson(text);
  if (!raw) return { ok: false, config: null, errors: ['模型的回复里没有找到合法的 JSON'], warnings: [] };
  return validateConfig(raw, statData);
}

/** 生成「使用答疑」的对话消息；docText 传入说明文档全文 */
export function buildHelpMessages({ question, docText = '', configSummary = '' }) {
  return [
    { role: 'system', content:
      '你是「MVU 变量库管理插件」的内置助手。只依据下面的说明文档回答，用大白话；文档里没有的就明说不知道，不要编造功能。\n\n' +
      `<说明文档>\n${docText}\n</说明文档>` + (configSummary ? `\n\n<当前适配配置>\n${configSummary}\n</当前适配配置>` : '') },
    { role: 'user', content: String(question ?? '') },
  ];
}

/**
 * 调用 OpenAI 兼容的聊天接口（多数中转与本地服务都支持这种格式）。
 * @param baseUrl 形如 https://example.com/v1
 * @param fetchImpl 外壳传入的 fetch；测试时可替换
 */
export async function callChatCompletion({ baseUrl, apiKey, model, messages, temperature = 0.2, maxTokens, fetchImpl, signal }) {
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') throw new Error('当前环境没有可用的网络请求功能');
  if (!baseUrl) throw new Error('请先填写接口地址');
  if (!model) throw new Error('请先填写模型名称');
  const url = String(baseUrl).replace(/\/+$/, '') + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  let res;
  try {
    res = await f(url, { method: 'POST', headers, body: JSON.stringify(Number.isInteger(maxTokens) && maxTokens > 0 ? { model, messages, temperature, max_tokens: maxTokens } : { model, messages, temperature }), signal });
  } catch (e) {
    throw new Error(`无法连接到接口：${e && e.message ? e.message : e}`);
  }
  const bodyText = await res.text();
  const scrub = s => (apiKey ? String(s).split(apiKey).join('***') : String(s));
  if (!res.ok) throw new Error(`接口返回错误 ${res.status}：${scrub(bodyText).slice(0, 300)}`);
  let data;
  try { data = JSON.parse(bodyText); } catch { throw new Error('接口返回的不是 JSON'); }
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof content !== 'string' || !content) throw new Error('接口没有返回内容');
  return content;
}

/**
 * 一步完成：生成消息 → 调模型 → 解析核对。不会自动保存配置，结果交给用户确认。
 */
export async function generateAdapterConfig({ api, cardName, statData, notes, shapeOptions }) {
  const messages = buildAdapterMessages({ cardName, statData, notes, shapeOptions });
  const reply = await callChatCompletion({ ...api, messages });
  return { reply, ...parseAdapterReply(reply, statData) };
}
