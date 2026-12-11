// MVU 变量库管理插件 · 记事四件套（v0.4）
// 摘要、总结、大总结、未了结。前三样由插件接管：模型写进变量里的只是「这一轮新写的」，插件每轮收走存进仓库（数量不限，作为兜底的原始记录），
// 再按规则挑一部分拼成一段文字放进提示词。未了结留在变量里，和普通对象一样靠「活跃」开关离场。
//
//   摘要   每轮一条，记细节（选择、原话、暗语、伏笔、得失）。变量里是一个列表，只当投递口；收走时插件给它贴上这一轮动过的对象的编号。
//   总结   没合并的摘要满 mergeAt 条时，插件在提示词里要求模型合并，并给出材料。记走向和变化。
//   大总结 一件事了结时写。固定只放名称、关键对象、起因、结果、影响；提到事件名字时放全文。
//
// 放进提示词的内容：
//   固定：较早的摘要（跳过这次发给模型的那些楼层上的，再往前 showSummaries 条；不知道发了哪些楼层时跳过最近 skipRecent 条）
//         + 最新 showDigests 条总结 + 最新 showEvents 条大总结（简版）
//   按需：最近的消息里提到了某个对象或某件事 → 相关的旧摘要（最多 recallSummaries 条；被提到的对象、大总结、总结各成一队轮流挑，
//         每队先挑同时涉及更多被提到对象的；贴着编号或文字里写到名字都算涉及）、旧总结（最多 recallDigests 条）、旧大总结（不限）
//
// 纯逻辑，不碰酒馆。仓库里多一块 notes = { summaries: [{ id, floor, text, uids, gone? }], marks: [{ floor, count }], offset }；
// marks 记「第几层写了一条总结，那时已有多少条摘要」，最后一个 mark 的 count 就是已经合并到第几条。回退由 core.rollback 一起做。
// 摘要按楼层编号：id = f + 写它的那一层在「原来的楼层顺序」里的号（f00042；同一层有两条时第二条是 f00042-2）。
// 删了中间楼层以后，楼层号会变，编号不变（offset 记着已经往前挪了几层）；那几层的摘要标 gone，编号断开的地方就是删掉的那一段。

import { getPath, repairStore, makeMatcher, latestOf, amendLatest } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');
const list = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []);
const last = latestOf; // 存档里最新的一份 { floor, reason, data }

/** 摘要的编号：楼层号补到 5 位，前面加 f；已经用过就接 -2、-3 */
export function summaryId(floor, taken) {
  const base = `f${String(floor).padStart(5, '0')}`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function repairNotes(store) {
  repairStore(store);
  if (!isObj(store.notes)) store.notes = {};
  if (!Array.isArray(store.notes.summaries)) store.notes.summaries = [];
  if (!Array.isArray(store.notes.marks)) store.notes.marks = [];
  if (!Number.isInteger(store.notes.offset) || store.notes.offset < 0) store.notes.offset = 0;
  if (store.notes.summaries.some(s => isObj(s) && !s.id)) { // 旧仓库的摘要没有编号：按它所在的楼层补上
    const taken = new Set(store.notes.summaries.map(s => isObj(s) && s.id).filter(Boolean));
    for (const s of store.notes.summaries) if (isObj(s) && !s.id) { s.id = summaryId(s.floor, taken); taken.add(s.id); }
  }
  return store.notes;
}

/** 已经合并到第几条摘要 */
export function mergedCount(store) {
  const n = repairNotes(store);
  return n.marks.length ? Math.min(n.marks[n.marks.length - 1].count, n.summaries.length) : 0;
}

/**
 * 变量更新结束后调用（在 core.onUpdateEnded 之后）：把模型这一轮写的摘要收进仓库并清空投递口；
 * 这一轮有新的总结就记下合并到了哪；新的大总结补上「关联对象」。
 * @param stat      这一层的变量（会被修改：摘要列表清空）
 * @param archived  core.onUpdateEnded 返回的 archived
 * @param touched   这一轮的更新指令动过的对象编号（外壳从指令里取）
 * @returns {{ added: number, digests: number, events: number }}
 */
export function collectNotes({ store, config, stat, floor, archived = [], touched = [] }) {
  const out = { added: 0, digests: 0, events: 0 };
  const nc = config && config.notes;
  if (!nc || !isObj(stat)) return out;
  const notes = repairNotes(store);
  const before = notes.summaries.length;
  const box = getPath(stat, nc.path);
  const incoming = isObj(box) ? list(box[nc.summary]) : [];
  const uids = Array.from(new Set(list(touched)));
  const taken = new Set(notes.summaries.map(s => s && s.id).filter(Boolean));
  for (const text of incoming) {
    const id = summaryId(floor + notes.offset, taken);
    taken.add(id);
    notes.summaries.push({ id, floor, text, uids });
    out.added++;
  }
  if (isObj(box) && Array.isArray(box[nc.summary]) && box[nc.summary].length) box[nc.summary] = [];

  for (const a of archived) {
    if (a.reason !== 'inbox') continue;
    if (a.collection === nc.digest) {
      out.digests++;
      notes.marks = notes.marks.filter(m => m.floor !== floor);
      notes.marks.push({ floor, count: before }); // 这一轮新写的摘要不算在内：模型写总结时还没看到它
    } else if (a.collection === nc.event) {
      out.events++;
      const snap = last(store.objects[nc.event] && store.objects[nc.event][a.key]);
      if (snap && isObj(snap.data)) {
        // 这件事从哪一层开始：它来自某条未了结时，用那条未了结第一次出现的楼层；否则不猜
        const from = str(snap.data.来自);
        const seen = from && store.seen && store.seen[nc.open] ? store.seen[nc.open][from] : undefined;
        const start = Number.isInteger(seen) ? seen : null;
        if (start !== null) {
          const data = JSON.parse(JSON.stringify(snap.data));
          const key = new Set(list(data.关键对象));
          const related = new Set();
          for (const s of notes.summaries) if (s.floor >= start) for (const u of s.uids || []) if (!key.has(u) && u !== a.key && u !== from) related.add(u);
          data.关联对象 = Array.from(new Set([...list(data.关联对象), ...related]));
          data.起止 = [start, floor];
          amendLatest(store, nc.event, a.key, data); // 改的是存档轨迹上这一层的节点，head 跟着一起换
        }
      }
    }
  }
  return out;
}

/** 编号 → 名字（在仓库里找；找不到就原样返回编号） */
function namer(store, config) {
  const map = new Map();
  for (const col of config.collections) for (const [key, entry] of Object.entries(store.objects[col.id] || {})) if (entry && entry.name && entry.name !== key) map.set(key, entry.name);
  return uid => (map.has(uid) ? `${map.get(uid)}（${uid}）` : uid);
}

function entriesOf(store, id) {
  return Object.entries(store.objects[id] || {})
    .map(([key, entry]) => ({ key, entry, snap: last(entry) }))
    .filter(x => x.snap && isObj(x.snap.data))
    .sort((a, b) => a.snap.floor - b.snap.floor || a.key.localeCompare(b.key));
}

/**
 * 拼出放进提示词的那段记事。
 * @param text  最近几条消息的文字（用来判断提到了谁、提到了哪件事）
 * @param sent  这次实际发给模型的楼层号（不知道就不给）：这些楼层的摘要聊天记录里看得到，不重复放
 * @param latest 最后一条消息的文字（通常是用户刚发的）：这里面提到的对象，调旧摘要时排在前面
 * @returns {{ text: string, fixed: {summaries, digests, events}, recalled: {summaries, digests, events}, merge: boolean, unmerged: number }}
 */
export function buildNotesBlock({ store, config, text = '', sent = null, latest = '' }) {
  const nc = config && config.notes;
  const out = { text: '', fixed: { summaries: 0, digests: 0, events: 0 }, recalled: { summaries: 0, digests: 0, events: 0 }, merge: false, unmerged: 0 };
  if (!nc) return out;
  const notes = repairNotes(store);
  const name = namer(store, config);
  const hit = text ? makeMatcher(String(text), config) : () => false;
  const min = config.recall.minNameLength;
  const matches = words => words.some(w => typeof w === 'string' && w.length >= min && hit(w));

  // 最近的消息里提到了哪些对象。顺带记两件事，给旧摘要分名额时排先后用：
  //   latest = 最后一条消息（通常是用户刚发的那条）里就提到了；archived = 已经存档、不在变量里
  const hitLatest = latest ? makeMatcher(String(latest), config) : () => false;
  const mentioned = new Map();
  for (const col of config.collections) {
    if (col.inbox) continue;
    for (const [key, entry] of Object.entries(store.objects[col.id] || {})) {
      const words = entry ? [entry.name, ...(entry.aliases || []), key] : [];
      if (!matches(words)) continue;
      const snap = last(entry);
      const names = [entry.name, ...(entry.aliases || [])].filter(w => typeof w === 'string' && w.length >= min); // 在摘要文字里找它时用（编号不会出现在文字里）
      mentioned.set(key, { names, latest: words.some(w => typeof w === 'string' && w.length >= min && hitLatest(w)), archived: !(snap && snap.reason === 'live') });
    }
  }

  const lines = [];
  const all = notes.summaries;
  // 删了中间楼层留下的摘要（gone）：楼层号已经挪到它前面最近一个还在的楼层上，直接写「第 N 层」会和真正的第 N 层混在一起，所以标明
  const sumLine = s => (s.gone ? `第 ${s.floor} 层附近（楼层已删除）｜${s.text}` : `第 ${s.floor} 层｜${s.text}`);
  const digestLine = d => `${str(d.snap.data.名称) || d.key}（${d.key}）${str(d.snap.data.时间范围) ? `｜${d.snap.data.时间范围}` : ''}：${str(d.snap.data.内容)}`;
  const uidList = v => list(v).map(name).join('、');
  const eventBrief = e => {
    const d = e.snap.data;
    return [`${str(d.名称) || e.key}（${e.key}）`, uidList(d.关键对象) && `关键对象：${uidList(d.关键对象)}`, str(d.起因) && `起因：${d.起因}`, str(d.结果) && `结果：${d.结果}`, str(d.影响) && `影响：${d.影响}`].filter(Boolean).join('｜');
  };
  const eventFull = e => {
    const d = e.snap.data;
    return [`${str(d.名称) || e.key}（${e.key}）`, list(d.别称).length && `又叫：${list(d.别称).join('、')}`, str(d.时间范围) && `时间：${d.时间范围}`,
      uidList(d.关键对象) && `关键对象：${uidList(d.关键对象)}`, uidList(d.关联对象) && `关联对象：${uidList(d.关联对象)}`,
      str(d.起因) && `起因：${d.起因}`, str(d.经过) && `经过：${d.经过}`, str(d.结果) && `结果：${d.结果}`, str(d.影响) && `影响：${d.影响}`].filter(Boolean).join('｜');
  };

  // 一、固定部分
  // 跳过「聊天记录里还看得到」的摘要。知道这次发了哪些楼层（sent）时按楼层跳：那一层发给了模型才跳过，
  // 别的隐藏脚本、本插件的隐藏楼层截掉的那一段，摘要会接着放进来（§9.22 问题一）。不知道时照旧按条数跳 skipRecent 条。
  const sentSet = Array.isArray(sent) ? new Set(sent) : null;
  const rest = sentSet ? all.filter(s => !sentSet.has(s.floor)) : all.slice(0, Math.max(0, all.length - nc.skipRecent));
  const shown = nc.showSummaries ? rest.slice(-nc.showSummaries) : [];
  const older = rest.slice(0, rest.length - shown.length); // 固定部分之前的，按需调出时在这里找
  if (shown.length) { lines.push('【较早的摘要】（最近几轮的不在这里，看聊天记录）', ...shown.map(sumLine)); out.fixed.summaries = shown.length; }

  const digests = entriesOf(store, nc.digest);
  const fixedDigests = nc.showDigests ? digests.slice(-nc.showDigests) : [];
  if (fixedDigests.length) { lines.push('【总结】', ...fixedDigests.map(digestLine)); out.fixed.digests = fixedDigests.length; }

  const events = entriesOf(store, nc.event);
  const fixedEvents = nc.showEvents ? events.slice(-nc.showEvents) : [];
  const named = e => matches([str(e.snap.data.名称), ...list(e.snap.data.别称), e.key]);
  if (fixedEvents.length) {
    lines.push('【大总结】（已经了结的事；提到事件名字时会给出全文）', ...fixedEvents.map(e => (named(e) ? eventFull(e) : eventBrief(e))));
    out.fixed.events = fixedEvents.length;
  }

  // 二、按需部分
  const readers = new Map(); // 摘要 → 在它的文字里找词的函数（用到才建）
  const says = (s, words) => {
    if (!words.length) return false;
    let find = readers.get(s);
    if (!find) readers.set(s, find = makeMatcher(String(s.text || ''), config));
    return words.some(find);
  };
  const about = (s, key) => (s.uids || []).includes(key) || says(s, mentioned.get(key).names); // 这条摘要涉及这个对象
  // 常驻对象：一半以上的摘要都涉及它。它哪儿都在，筛不出东西，所以只提到它时不调旧摘要、也不调以它为关键对象的大总结简版
  const residents = new Map();
  const resident = key => {
    if (!residents.has(key)) residents.set(key, all.filter(s => about(s, key)).length * 2 > all.length);
    return residents.get(key);
  };
  const extra = [];
  const oldEvents = events.slice(0, events.length - fixedEvents.length);
  for (const e of oldEvents.slice().reverse()) {
    if (named(e)) { extra.push(eventFull(e)); out.recalled.events++; }
    else if (list(e.snap.data.关键对象).some(u => mentioned.has(u) && !resident(u))) { extra.push(eventBrief(e)); out.recalled.events++; }
  }
  const oldDigests = digests.slice(0, digests.length - fixedDigests.length).reverse()
    .filter(d => matches([str(d.snap.data.名称), ...list(d.snap.data.关键词)])).slice(0, nc.recallDigests);
  for (const d of oldDigests) { extra.push(digestLine(d)); out.recalled.digests++; }
  if (nc.recallSummaries && older.length) {
    // 旧摘要按「来源」轮流挑（§9.22 问题二），挑满 recallSummaries 条为止。来源有三种，每个来源一队：
    //   1. 被提到的对象：贴着它编号的摘要，加上文字里写到它名字、别名的摘要（编号是按「这一轮的更新指令动了谁」贴的，
    //      只是被说起、变量没动的那几轮不会贴上，所以文字也要看）。常驻对象（一半以上的摘要都有它）不单独成队——
    //      它哪儿都在，筛不出东西，单独成队等于每轮都固定多带一批摘要。
    //   2. 被提到名字的大总结：贴着这件事的编号、或它「来自」的那条未了结的编号的摘要（这件事一步步推进的那几轮）。
    //   3. 被关键词命中的总结：合并成它的那一批摘要里，文字含有命中的那个词的。
    // 每一队里先挑「同时涉及更多被提到对象」的，再挑新的；一条摘要在几队里都有时只算一次。
    // 原来是全部合在一起取最新几条，常驻角色几乎每条都有份，会把早期配角的摘要全挤掉。
    const pos = new Map(older.map((s, i) => [s, i]));
    const keys = [...mentioned.keys()];
    const score = s => keys.filter(key => about(s, key)).length;
    const team = keep => older.filter(keep).map(s => [s, score(s)]).sort((a, b) => b[1] - a[1] || pos.get(b[0]) - pos.get(a[0])).map(x => x[0]);
    const queues = [];
    // 对象：最后一条消息里提到的先挑，其次是已经存档的
    const rank = m => (m.latest ? 2 : 0) + (m.archived ? 1 : 0);
    for (const [key] of [...mentioned].filter(([key]) => !resident(key)).sort((a, b) => rank(b[1]) - rank(a[1]))) queues.push(team(s => about(s, key)));
    // 大总结
    for (const e of events.slice().reverse()) {
      if (!named(e)) continue;
      const ids = [e.key, str(e.snap.data.来自)].filter(Boolean);
      queues.push(team(s => (s.uids || []).some(u => ids.includes(u))));
    }
    // 总结：marks 记着每条总结写下时已有多少条摘要，上一个记号到这一个记号之间的就是合并成它的那一批
    for (const d of digests.slice().reverse()) {
      const words = [str(d.snap.data.名称), ...list(d.snap.data.关键词)].filter(w => w.length >= min && hit(w));
      const at = notes.marks.findIndex(m => m.floor === d.snap.floor);
      if (!words.length || at < 0) continue;
      const source = new Set(all.slice(at ? notes.marks[at - 1].count : 0, notes.marks[at].count));
      queues.push(team(s => source.has(s) && words.some(makeMatcher(String(s.text), config))));
    }
    const picked = new Set();
    for (let more = true; more && picked.size < nc.recallSummaries;) {
      more = false;
      for (const q of queues) {
        while (q.length && picked.has(q[0])) q.shift();
        if (!q.length || picked.size >= nc.recallSummaries) continue;
        picked.add(q.shift());
        more = true;
      }
    }
    for (const s of older) if (picked.has(s)) { extra.push(sumLine(s)); out.recalled.summaries++; } // 放出来时按楼层从早到晚
  }
  if (extra.length) lines.push('【和眼下有关的旧记录】', ...extra);

  // 三、该合并了
  const merged = mergedCount(store);
  out.unmerged = all.length - merged;
  if (nc.mergeAt > 0 && out.unmerged >= nc.mergeAt) {
    out.merge = true;
    const from = Math.max(0, all.length - nc.mergeMax);
    const prev = digests[digests.length - 1];
    lines.push(`【本轮请写一条总结】没合并的摘要已经有 ${out.unmerged} 条。把下面标「未合并」的全部并成一条总结；标「已合并」的和「上一条总结」只用来接上前情，不要重复写进去。`);
    if (prev) lines.push(`上一条总结｜${digestLine(prev)}`);
    all.slice(from).forEach((s, i) => lines.push(`${from + i < merged ? '已合并' : '未合并'}｜${sumLine(s)}`));
  }

  // 四、未了结太多时提醒（未了结本身在变量里，模型看得到）
  const open = getPathSafe(store, config, nc);
  if (nc.openWarn > 0 && open > nc.openWarn) lines.push(`【提醒】未了结已经有 ${open} 条。已经了结的把 活跃 改成 false；说的是同一件事的并成一条。`);

  if (lines.length) out.text = `<记事>\n下面是插件整理的剧情记录，只用来保持前后一致，不要复述。\n${lines.join('\n')}\n</记事>`;
  return out;
}

/** 还活跃的未了结有几条（按仓库里「还在变量里」的那一份算） */
function getPathSafe(store, config, nc) {
  const col = config.collections.find(c => c.id === nc.open);
  if (!col) return 0;
  let n = 0;
  for (const entry of Object.values(store.objects[col.id] || {})) { const s = last(entry); if (s && s.reason === 'live') n++; }
  return n;
}

/** 给查看页、控制台用：记事现在的数量 */
export function notesStatus(store, config) {
  const nc = config && config.notes;
  if (!nc) return null;
  const notes = repairNotes(store);
  return {
    summaries: notes.summaries.length, unmerged: notes.summaries.length - mergedCount(store),
    digests: Object.keys(store.objects[nc.digest] || {}).length, events: Object.keys(store.objects[nc.event] || {}).length,
    open: getPathSafe(store, config, nc),
  };
}
