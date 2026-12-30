import {stringHash} from '../core/vector.mjs';
import {same} from '../core/history.mjs';
import {statAt} from './host.mjs';
import {replyId} from '../core/reply.mjs';
export {replyId};

export function policy(c) {
  return !c.groupId && c.characters?.[c.characterId]?.data?.extensions?.mvu_archive_policy || {};
}

// 只处理卡作者列出的成对标签。保留未闭合块的后文供人工修复。
export function storyView(text, {exclude = []} = {}, warn) {
  if (typeof text !== 'string' || !Array.isArray(exclude) || !exclude.length) return text;
  const tags = new Set(exclude.slice(0,32).filter(t => typeof t === 'string' && /^[\w-]{1,40}$/.test(t)).map(t => t.toLowerCase()));
  const quotes = {'「':'」', '“':'”', '『':'』', '"':'"', "'":"'", '`':'`'};
  const stack = [], parts = [];
  let start = 0, broken = false;
  for (const match of text.matchAll(/<(\/?)([\w-]{1,40})>/g)) {
    const tag = match[2].toLowerCase(), i = match.index, end = i + match[0].length;
    if (!tags.has(tag) || (quotes[text[i-1]] && quotes[text[i-1]] === text[end])) continue;
    if (!match[1]) stack.push({tag,i});
    else if (stack.at(-1)?.tag !== tag) { broken = true; stack.length = 0; }
    else {
      const open = stack.pop();
      if (stack.length) continue;
      parts.push(text.slice(start, open.i));
      start = end;
    }
  }
  if (broken || stack.length) warn?.('正文中的过滤标签没有正确配对，已保留异常段落，请核对正文。');
  return parts.join('') + text.slice(start);
}

// MVU 分离更新可能在本轮变量回写时删除更新块前的只读快照。
// 从解析原文单向预测结果。正文、空白和完整指令均逐字保留，不对新旧文本做双向剥离。
function cleanedReply(formatted) {
  const open = '<status_current_variable>', close = '</status_current_variable>';
  const start = formatted.indexOf(open), end = formatted.indexOf(close);
  if (start < 0 || end < start || start !== formatted.lastIndexOf(open) || end !== formatted.lastIndexOf(close)) return;
  const tail = formatted.slice(end + close.length);
  if ((start && formatted[start-1] !== '\n') || !/^\s*<UpdateVariable>/.test(tail)) return;
  const tags = formatted.match(/<\/?(?:UpdateVariable|JSONPatch)>/g);
  if (tags?.join('') !== '<UpdateVariable><JSONPatch></JSONPatch></UpdateVariable>') return;
  const data = formatted.slice(start + open.length, end).trim();
  if (!data || data.includes('<')) return;
  // 快照可以是一个缩进的 JSON 对象，也可以是按行分开的多个对象。
  const isObject = line => {
    const value = JSON.parse(line);
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  };
  try {
    if (!isObject(data)) return;
  } catch {
    try { if (!data.split(/\r?\n/).every(isObject)) return; }
    catch { return; }
  }
  return formatted.slice(0, start) + tail;
}

export function floorTarget(context, index, parsedText) {
  const c = context(), length = c.chat.length, floor = index ?? length - 1, row = c.chat[floor];
  const id = c.getCurrentChatId?.(), avatar = c.characters?.[c.characterId]?.avatar;
  if (!id || !avatar || !row || c.groupId) return null;
  const swipe = row.swipe_id ?? 0, date = row.send_date;
  const text = row.mes;
  let identity = replyId(row);
  const formatted = typeof text === 'string' && !text.includes('<StatusPlaceHolderImpl/>')
    ? text + '\n\n<StatusPlaceHolderImpl/>' : text;
  let accepted = [text, formatted];
  const sameReply = () => {
    const now = context();
    return !now.groupId && now.getCurrentChatId?.() === id &&
      now.characters?.[now.characterId]?.avatar === avatar && now.chat.length === length &&
      now.chat[floor] === row && (row.swipe_id ?? 0) === swipe && row.send_date === date && replyId(row) === identity;
  };
  const valid = () => sameReply() && accepted.includes(row.mes);
  // 只允许当前解析的助手末楼在等待写回期间前进一次。其他读档、预览、补写仍用原文。
  const canClean = floor === length - 1 && !row.is_user && !row.is_system &&
    typeof text === 'string' && parsedText === text && text.includes('<status_current_variable>');
  function alignWriteback() {
    if (valid()) return true;
    if (!canClean || row.is_user || row.is_system || !sameReply() || typeof row.mes !== 'string' ||
        row.mes !== cleanedReply(formatted)) return false;
    accepted = [row.mes];
    return true;
  }
  const read = () => valid() ? statAt(context().chat, floor) : null;
  // 仅在写回已核对、候选槽明确时分配。预览、旧档读取和身份不明的消息不动。
  function identify() {
    if (!valid()) return false;
    if (identity != null) return true;
    const info = row.swipe_info?.[swipe];
    if (!Number.isInteger(swipe) || swipe < 0 || !Array.isArray(row.swipes) || !Array.isArray(row.swipe_info) ||
        !accepted.includes(row.swipes[swipe]) || typeof text !== 'string' ||
        !row.variables?.[swipe]?.stat_data || !info || typeof info !== 'object' || Array.isArray(info) ||
        (info.extra != null && (typeof info.extra !== 'object' || Array.isArray(info.extra))) ||
        !row.extra || typeof row.extra !== 'object' || Array.isArray(row.extra) ||
        row.extra.mvk_archive_id != null || info.extra?.mvk_archive_id != null) return false;
    // 局域网 HTTP 上也能使用 getRandomValues。
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const key = 'mvk-' + Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
    info.extra = {...info.extra, mvk_archive_id:key};
    row.extra.mvk_archive_id = key;
    identity = key;
    return true;
  }
  // 删除前一候选会改变槽位。只有候选自己的标识与当前回复吻合且唯一时才跨槽查找。
  const stable = () => Array.isArray(row.swipe_info) && replyId(row.swipe_info[swipe]) === identity &&
    !row.swipe_info.some((info,i) => i !== swipe && replyId(info) === identity);
  const textHash = () => stringHash(String(row.mes).replace(/\n\n<StatusPlaceHolderImpl\/>$/, ''));
  const key = () => JSON.stringify([avatar, stable() ? null : swipe, identity, textHash()]);
  function receipt() {
    if (!valid() || identity == null) return null;
    const all = row.mvk_archive_notes;
    if (!all || all[key()] || !stable()) return all?.[key()] ?? null;
    // 兼容以前带槽位的键。多个旧副本都匹配时不猜。
    const hash = textHash(), matches = [];
    for (const [k,value] of Object.entries(all)) {
      let tuple;
      try { tuple = JSON.parse(k); } catch { continue; }
      if (Array.isArray(tuple) && tuple.length === 4 && tuple[0] === avatar && Number.isInteger(tuple[1]) &&
          tuple[2] === identity && tuple[3] === hash) matches.push(value);
    }
    return matches.length === 1 ? matches[0] : null;
  }
  function remember(value) {
    if (!valid() || identity == null) throw Error('缺少可核对的回复标识');
    const all = row.mvk_archive_notes;
    if (all != null && (typeof all !== 'object' || Array.isArray(all))) throw Error('摘要副本格式异常');
    row.mvk_archive_notes = {...all, [key()]:value};
    return () => {
      if (all === undefined) delete row.mvk_archive_notes;
      else row.mvk_archive_notes = all;
    };
  }
  return {floor, valid, alignWriteback, read, identify, remember, receipt, slot: () => valid() ? row.variables?.[swipe] : null};
}

// 正文和额外解析可能交错结束。只发布当前楼实际写回的那份，其他预览随之失效。
export function commitGate(host, publish, report, schedule, cancel) {
  const pending = new Set();
  let timer;
  function reset() {
    if (timer != null) cancel(timer);
    timer = null;
    pending.clear();
  }
  function check() {
    if (!pending.size) return null;
    const config = host.getConfig();
    for (const job of pending) {
      if (!same(job.config, config) || policy(host.context()).confirmed === true ||
          !job.target.alignWriteback()) pending.delete(job);
    }
    const actual = pending.values().next().value?.target.read();
    const job = [...pending].find(j => same(actual, j.expected));
    if (!job) return null;
    reset();
    const result = publish(job);
    if (!result) {
      job.failed = true;
      pending.add(job); // 写库失败只在下一次明确复查时重试，不忙循环
      report('failed', job, actual);
    }
    return result;
  }
  function poll() {
    timer = null;
    check();
    for (const job of pending) {
      if (job.failed || job.tries >= 40) continue;
      if (++job.tries < 40) continue;
      const actual = job.target.read();
      if (same(actual, job.initial)) pending.delete(job);
      // 部分写回继续拦住手动补记和确认楼，直到值吻合或目标失效。
      report('timeout', job, actual);
    }
    if ([...pending].some(j => !j.failed && j.tries < 40)) timer = schedule(poll, 100);
  }
  function wait(job) {
    job.tries = 0;
    pending.add(job);
    if (timer == null) timer = schedule(poll, 0);
  }
  return {reset, wait, check, active: () => pending.size > 0};
}

// 显式选择的快照模式只记录宿主已持有的状态。延迟任务不保留可写变量引用。
export function confirmedSnapshots(context, sync, schedule = setTimeout, cancel = clearTimeout) {
  let token;
  function reset() {
    if (token) cancel(token.timer);
    token = null;
  }
  function wait(stat) {
    reset();
    const target = floorTarget(context);
    if (!target || !stat) return;
    const current = token = {};
    const expected = structuredClone(stat);
    delete expected.$internal;
    let attempts=0;
    function check() {
      if (current!==token) return;
      if (!target.valid() || policy(context()).confirmed !== true) return reset();
      if (same(target.read(), expected)) {
        reset();
        sync();
      } else if (++attempts<40) current.timer=schedule(check,100);
      else reset();
    }
    current.timer=schedule(check,0);
  }
  return {wait,reset};
}
