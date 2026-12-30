// 变量更新块写坏了自动补写（规格书 §9.24 第一条）。纯逻辑，不碰酒馆；外壳在 shell/repair.mjs。
//
// 驾驶员 12-10 深夜定的规则：
// - 回复里（思维链以外）出现 <UpdateVariable> 只是「准备」；看到 <Analysis>、<JSONPatch> 时追它们的结束标签，
//   有开头没结尾才启动补写。
// - 思维链里的标签不算：默认排除 <think> <thinking> <thought> <COT> <chain_of_thought>，用户还能自己加。
// - 补写时默认把 <UpdateVariable> 起到结尾的内容整段换成新写的更新块。
// - 多出来的那一次模型调用默认关。

/** 默认当成思维链排除的标签（不分大小写） */
export const THINK_TAGS = Object.freeze(['think', 'thinking', 'thought', 'cot', 'chain_of_thought']);
/** 要追结束标签的两个版块 */
export const TRACKED_TAGS = Object.freeze(['Analysis', 'JSONPatch']);
export const REPAIR_DEFAULTS = Object.freeze({ enabled: false, thinkTags: Object.freeze([]) });

const TAG_NAME = /^[A-Za-z][\w-]*$/;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const openRe = tag => new RegExp(`<${esc(tag)}(?:\\s[^<>]*)?>`, 'gi');
const closeRe = tag => new RegExp(`</${esc(tag)}\\s*>`, 'i');

/** 配置里的 repair 段：{ enabled, thinkTags }；thinkTags 是用户另加的思维链标签名（不带尖括号） */
export function normalizeRepair(raw, errors = []) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (raw !== undefined && raw !== null && r !== raw) errors.push('repair 必须是对象');
  let thinkTags = [];
  if (r.thinkTags !== undefined) {
    if (!Array.isArray(r.thinkTags)) errors.push('repair.thinkTags 必须是标签名的列表');
    else {
      const bad = r.thinkTags.filter(t => typeof t !== 'string' || !TAG_NAME.test(t.trim().replace(/^<\/?|>$/g, '')));
      if (bad.length) errors.push(`repair.thinkTags 里有认不出的标签名：${bad.map(String).join('、')}（只写字母、数字、下划线、连字符，比如 reasoning）`);
      else thinkTags = [...new Set(r.thinkTags.map(t => t.trim().replace(/^<\/?|>$/g, '')))];
    }
  }
  return { enabled: r.enabled === true, thinkTags };
}

/** 把用户在控制台填的一行字（逗号、空格、顿号分隔，可以带尖括号）拆成标签名；认不出的放进 bad */
export function parseTagInput(text) {
  const parts = String(text || '').split(/[\s,，、;；]+/).map(t => t.trim().replace(/^<\/?|>$/g, '')).filter(Boolean);
  const good = [...new Set(parts.filter(t => TAG_NAME.test(t)))];
  return { tags: good, bad: parts.filter(t => !TAG_NAME.test(t)) };
}

/** 生效的思维链标签：默认的加上用户另加的，不分大小写去重 */
export function thinkTagsOf(extra) {
  const seen = new Set();
  return [...THINK_TAGS, ...(Array.isArray(extra) ? extra : [])].filter(t => {
    const k = String(t).toLowerCase();
    if (!TAG_NAME.test(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * 思维链占的区间 [起, 止)，按起点排好、合并过。
 * 成对的取到结束标签为止；只有开头没有结尾的取到全文结尾（还没想完就断了，后面都算思维链，免得把思维链里写的标签当成正文的）。
 */
export function thinkRanges(text, extra) {
  const s = typeof text === 'string' ? text : '';
  const out = [];
  for (const tag of thinkTagsOf(extra)) {
    const tags = new RegExp(openRe(tag).source + '|' + closeRe(tag).source, 'gi');
    let start = 0, depth = 0;
    for (const match of s.matchAll(tags)) {
      if (match[0].startsWith('</')) {
        if (depth && --depth === 0) out.push([start,match.index + match[0].length]);
      } else if (depth++ === 0) start = match.index;
    }
    if (depth) out.push([start,s.length]);
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

const inside = (ranges, i) => ranges.some(([a, b]) => i >= a && i < b);

/**
 * 看一条回复的变量更新块写全了没有。
 * @returns {{ armed: boolean, start?: number, closed?: boolean, broken: boolean, missing: string[] }}
 *   armed  = 思维链以外有 <UpdateVariable>（只是准备）；start = 最后一个的位置；
 *   broken = <Analysis> 或 <JSONPatch> 有开头没结尾；missing = 缺结尾的是哪几个（按出现的先后）。
 */
export function inspectUpdate(text, extra) {
  const s = typeof text === 'string' ? text : '';
  const ranges = thinkRanges(s, extra);
  const re = openRe('UpdateVariable');
  let start = -1;
  let m;
  while ((m = re.exec(s))) if (!inside(ranges, m.index)) start = m.index;
  if (start < 0) return { armed: false, broken: false, missing: [] };
  const rest = stripThinking(s.slice(start), extra);
  const end = closeRe('UpdateVariable').exec(rest);
  const seg = end ? rest.slice(0, end.index) : rest;
  const missing = [];
  for (const tag of TRACKED_TAGS) {
    const tags = new RegExp(openRe(tag).source + '|' + closeRe(tag).source, 'gi');
    let depth = 0;
    for (const [token] of seg.matchAll(tags))
      depth = token.startsWith('</') ? Math.max(0, depth-1) : depth+1;
    if (depth) missing.push(tag);
  }
  return { armed: true, start, closed: !!end, broken: missing.length > 0, missing };
}

/** 去掉思维链（按 thinkRanges 的区间） */
export function stripThinking(text, extra) {
  const s = typeof text === 'string' ? text : '';
  let out = '';
  let at = 0;
  for (const [a, b] of thinkRanges(s, extra)) { out += s.slice(at, a); at = b; }
  return out + s.slice(at);
}

/**
 * 从补写请求的回复里取出新的更新块。要求写全：<UpdateVariable> 有结尾、<JSONPatch> 有开头有结尾、写了 <Analysis> 的也要有结尾。
 * 思维链里的不算；有好几块时取最后一块。取不出来返回 null。
 */
export function extractBlock(reply, extra) {
  const s = stripThinking(reply, extra);
  const re = /<UpdateVariable(?:\s[^<>]*)?>[\s\S]*?<\/UpdateVariable\s*>/gi;
  const blocks = s.match(re);
  if (!blocks) return null;
  const block = blocks[blocks.length - 1];
  const info = inspectUpdate(block, []);
  if (!info.armed || info.broken || !info.closed || !openRe('JSONPatch').test(block)) return null;
  return block.trim();
}

/** 把原文里 start 起到结尾的内容换成新的更新块（start 之前的原样保留） */
export function replaceBlock(text, start, block) {
  const s = typeof text === 'string' ? text : '';
  if (!Number.isInteger(start) || start < 0 || start > s.length) throw new Error('补写位置不对');
  return s.slice(0, start) + block;
}

const TAG_TEXT = { Analysis: '</Analysis>', JSONPatch: '</JSONPatch>' };
/** 补写时附在最后的说明（发给正文模型，按后台请求发出） */
export function repairPrompt(missing, mid = null) {
  const lack = (Array.isArray(missing) ? missing : []).map(t => TAG_TEXT[t] || `</${t}>`).join('、') || '结束标签';
  // 补中间楼层（v0.9 第 13 条，§9.31）：请求里的聊天截到第 N 层为止；提示词里别处显示的变量是最后一层的，给模型附上第 N 层之前的那一份
  if (mid && Number.isInteger(mid.floor)) {
    return [
      '【补写变量更新】',
      `上一条回复（第 ${mid.floor} 层）末尾的 <UpdateVariable> 变量更新块没写完（缺少 ${lack}），那一轮的变量没有更新。`,
      '请根据上一条回复的正文，按变量输出格式重新写出完整的变量更新块：从 <UpdateVariable> 开始，到 </UpdateVariable> 结束，里面的 <Analysis> 和 <JSONPatch> 都要写完整。',
      '那一轮更新之前的变量是下面这份（以它为准；提示词里别处显示的变量是之后的，不要参考）。上一条回复正文里这一轮发生的变化都要写进去；规则要求每轮写的内容（比如摘要）照常写。',
      `<那一轮之前的变量>\n${JSON.stringify(mid.stat ?? {}, null, 1)}\n</那一轮之前的变量>`,
      '只输出这一个更新块：不要重复正文，不要解释，不要放进代码框。',
    ].join('\n');
  }
  return [
    '【补写变量更新】',
    `上一条回复末尾的 <UpdateVariable> 变量更新块没写完（缺少 ${lack}），这一轮的变量没有更新。`,
    '请根据上一条回复的正文，按变量输出格式重新写出完整的变量更新块：从 <UpdateVariable> 开始，到 </UpdateVariable> 结束，里面的 <Analysis> 和 <JSONPatch> 都要写完整。',
    '当前变量还是这一轮更新之前的状态，上一条回复正文里这一轮发生的变化都要写进去；规则要求每轮写的内容（比如摘要）照常写。',
    '只输出这一个更新块：不要重复正文，不要解释，不要放进代码框。',
  ].join('\n');
}
