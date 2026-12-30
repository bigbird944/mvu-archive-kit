// MVU 变量库管理插件 · 记事（经历由 experience.mjs 接收）
// 摘要、总结、大总结、未了结。前三样由插件接管：模型写进变量里的只是「这一轮新写的」，插件每轮收走存进仓库（数量不限，作为兜底的原始记录），
// 再按规则挑一部分拼成一段文字放进提示词。未了结留在变量里，和普通对象一样靠「活跃」开关离场。
//
//   摘要   每轮一条，记细节（选择、原话、暗语、伏笔、得失）。变量里是一个列表，只当投递口；收走时插件给它贴上这一轮动过的对象的编号。
//   总结   没合并的摘要满 mergeAt 条时，插件在提示词里要求模型合并，并给出材料。记走向和变化。
//   大总结 一件跨几轮的事了结时写。固定只放名称、关键对象、起因、结果、影响；提到事件名字时放全文。
//          由插件单独调用一次模型来写（§9.28.10）：未了结改成不活跃 = 这件事了结了，插件把那一段的摘要、总结当材料交给模型，
//          写出来的直接记进仓库（记在了结的那一层），不经过变量。正文、变量更新那两次请求不再写大总结。
//
// 放进提示词的内容：
//   固定：较早的摘要（跳过这次发给模型的那些楼层上的，再往前 showSummaries 条；不知道发了哪些楼层时跳过最近 skipRecent 条）
//         + 最新 showDigests 条总结 + 最新 showEvents 条大总结（简版）
//   按需：最近的消息里提到了某个对象或某件事 → 相关的旧摘要（最多 recallSummaries 条；被提到的对象、大总结、总结各成一队轮流挑，
//         每队先挑同时涉及更多被提到对象的；贴着编号或文字里写到名字都算涉及）、旧总结（最多 recallDigests 条）、旧大总结（不限）
//
// 纯逻辑，不碰酒馆。仓库里多一块 notes = { summaries: [{ id, floor, text, uids, gone? }], marks: [{ floor, count }], offset }；
// marks 记已核对的摘要编号、总结编号及合并进度，旧记录仍按 count 读取。回退由 core.rollback 一起做。
// 摘要按楼层编号：id = f + 写它的那一层在「原来的楼层顺序」里的号（f00042；同一层有两条时第二条是 f00042-2）。
// 删了中间楼层以后，楼层号会变，编号不变（offset 记着已经往前挪了几层）；那几层的摘要标 gone，编号断开的地方就是删掉的那一段。

import { getPath, visibleNames, stripHidden, repairStore, makeMatcher, latestOf, amendLatest, isAbsent, recordObject, stripNonStory, presetPlayer } from './core.mjs';
import { nextUid } from './uid.mjs';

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
  // 等着写大总结的事（§9.28.5 第 4 步「交材料的两步」）：{ open: 未了结编号, name, from: 开始的楼层, to: 了结的楼层 }
  if (!Array.isArray(store.notes.pending)) store.notes.pending = [];
  if (store.notes.summaries.some(s => isObj(s) && !s.id)) { // 旧仓库的摘要没有编号：按它所在的楼层补上
    const taken = new Set(store.notes.summaries.map(s => isObj(s) && s.id).filter(Boolean));
    for (const s of store.notes.summaries) if (isObj(s) && !s.id) { s.id = summaryId(s.floor, taken); taken.add(s.id); }
  }
  return store.notes;
}

// 可选关联。仅解析摘要开头的编号，按本次变量中的真实对象取引用。
function summaryLinks(config, stat, text, fallback) {
  const spec = config.summaryLinks;
  if (!spec || !Array.isArray(spec.fields)) return fallback;
  const col = config.collections.find(c => !c.inbox && c.id === spec.collection);
  const key = text.match(/^([a-z]+[0-9]+)\s/u)?.[1];
  if (!key) return []; // 已要求逐条核对时没有明确编号就不猜来源
  const row = col && getPath(stat, col.path)?.[key];
  if (!isObj(row)) return []; // 已要求逐条核对时不能把整轮对象当作这条的来源
  const ids = new Set([key]);
  for (const field of spec.fields) {
    if (!Object.hasOwn(row, field)) continue;
    for (const id of list(row[field])) {
      if (/^[a-z]+[0-9]+$/u.test(id) && config.collections.some(c =>
        !c.inbox && Object.hasOwn(getPath(stat, c.path) || {}, id))) ids.add(id);
    }
  }
  return [...ids];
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
export function collectNotes({ store, config, stat, floor, archived = [], touched = [], source = stat, delivered = null }) {
  const out = { added: 0, digests: 0, events: 0 };
  const nc = config && config.notes;
  if (!nc || config.summary?.mode === 'keep-original' || !isObj(stat)) return out;
  const notes = repairNotes(store);
  const before = notes.summaries.length;
  const box = getPath(stat, nc.path);
  const incoming = isObj(box) ? list(box[nc.summary]) : [];
  const uids = Array.from(new Set(list(touched)));
  const taken = new Set(notes.summaries.map(s => s && s.id).filter(Boolean));
  for (const text of incoming) {
    const id = summaryId(floor + notes.offset, taken);
    taken.add(id);
    notes.summaries.push({ id, floor, text, uids: summaryLinks(config, source, text, uids) });
    out.added++;
  }
  if (isObj(box) && Array.isArray(box[nc.summary]) && box[nc.summary].length) box[nc.summary] = [];

  for (const a of archived) {
    if (a.reason !== 'inbox') continue;
    if (a.collection === nc.digest) {
      out.digests++;
      const start = mergedCount(store);
      const digest = last(store.objects[nc.digest]?.[a.key]);
      const batch = notes.summaries.slice(start, Math.min(before,start+nc.mergeMax));
      if (delivered?.length && str(digest?.data?.内容).trim() && batch.length === delivered.length &&
          batch.every((s,i)=>s.id===delivered[i].id && s.text===delivered[i].text) &&
          !notes.marks.some(m=>m.floor===floor)) {
        notes.marks.push({floor,count:start+batch.length,key:a.key,ids:batch.map(s=>s.id)});
      }
    } else if (a.collection === nc.event) {
      out.events++;
      const snap = last(store.objects[nc.event] && store.objects[nc.event][a.key]);
      // 写了大总结，对应的那件事不用再等了
      const fromKey = snap && isObj(snap.data) ? str(snap.data.来自) : '';
      if (fromKey) notes.pending = notes.pending.filter(p => p.open !== fromKey);
      if (snap && isObj(snap.data)) {
        // 这件事从哪一层开始：它来自某条未了结时，用那条未了结第一次出现的楼层；否则不猜
        const from = str(snap.data.来自);
        const seen = from && store.seen && store.seen[nc.open] ? store.seen[nc.open][from] : undefined;
        if (Number.isInteger(seen)) amendLatest(store, nc.event, a.key, fillEvent(store, plainKeys(store, config, stat), a.key, snap.data, seen, floor)); // 改的是存档轨迹上这一层的节点，head 跟着一起换
      }
    }
  }
  return out;
}

/**
 * 补写中间楼层（v0.9 第 13 条，§9.31）：把第 floor 层补出来的摘要按楼层插进仓库（不是接在最后），清空投递口。
 * 插进已经合并过的那一段时，覆盖到插入位置的合并记号跟着 +1（算它已经合并过了，不再要求模型合并它）。
 * 总结、大总结（投递口集合）不在这里收：留在变量里，下一次变量更新时照常收走。
 * @returns {number} 插了几条
 */
export function insertSummaries({ store, config, stat, floor, touched = [] }) {
  const nc = config && config.notes;
  if (!nc || config.summary?.mode === 'keep-original' || !isObj(stat) || !Number.isInteger(floor)) return 0;
  const notes = repairNotes(store);
  const box = getPath(stat, nc.path);
  const incoming = isObj(box) ? list(box[nc.summary]) : [];
  if (!incoming.length) return 0;
  const taken = new Set(notes.summaries.map(s => s && s.id).filter(Boolean));
  const uids = Array.from(new Set(list(touched)));
  let at = notes.summaries.findIndex(s => isObj(s) && s.floor > floor);
  if (at < 0) at = notes.summaries.length;
  const items = incoming.map(text => { const id = summaryId(floor + notes.offset, taken); taken.add(id); return { id, floor, text, uids: summaryLinks(config, stat, text, uids) }; });
  notes.summaries.splice(at, 0, ...items);
  for (const m of notes.marks) if (m.count > at) m.count += items.length;
  box[nc.summary] = [];
  return items.length;
}

/**
 * 给大总结补上插件算的两项（返回新对象）：起止 = [开始的楼层, 了结的楼层]；
 * 关联对象只从明确指向该事项的摘要取编号（关键对象、它自己、它来自的未了结除外），和模型写的合在一起。
 */
function fillEvent(store, allowed, key, data, start, end) {
  const out = JSON.parse(JSON.stringify(data));
  const from = str(out.来自);
  const keys = new Set(list(out.关键对象));
  const related = new Set();
  for (const s of store.notes.summaries) {
    if (s.gone || s.floor<start || s.floor>end || !s.uids?.includes(from)) continue;
    for (const u of s.uids) if (!keys.has(u) && u!==key && u!==from) related.add(u);
  }
  // 自动补入的编号也要筛一遍。同层摘要可能同时标着总结、经历和其他未了结。
  out.关联对象 = Array.from(new Set([...list(out.关联对象), ...related])).filter(u=>allowed.has(u) && !keys.has(u) && u!==key && u!==from);
  out.起止 = [start, end];
  return out;
}

/** 未了结重复时，关掉的那条 进度 写「并入 open00003」（记事规则），这种不是了结，不要大总结 */
const MERGED_INTO = /并入\s*[A-Za-z]{2,8}\d{5}/;

/**
 * 认出「一件事了结了」：模型把一条未了结的 活跃 改成 false，记进 notes.pending（{ open, name, from, to, tries }），
 * 外壳接着单独调用一次模型写大总结（buildEventRequest → parseEventReply → recordEvent，§9.28.10）。
 * 同一轮已经写了「来自」它的大总结（老规则的卡，模型照旧当轮写）就不记。eventAsk 为 0 时不记。
 * 只认「处理前还活跃」的：同一轮新建又关掉的是一轮就完的小事，摘要里记着就够了（驾驶员 12-11 定）。
 * 在 core.onUpdateEnded、collectNotes 之后调用。before = 这一层处理前的变量（看哪些未了结原来还活跃）。
 * @returns {{ added: { open, name, from, to }[] }}
 */
export function trackClosures({ store, config, before, floor }) {
  const out = { added: [] };
  const nc = config && config.notes;
  if (!nc || config.summary?.mode === 'keep-original' || !Number.isInteger(floor)) return out;
  const notes = repairNotes(store);
  notes.pending = notes.pending.filter(p => isObj(p) && typeof p.open === 'string');
  if (!(nc.eventAsk > 0)) return out;
  for (const rule of nc.closures || []) {
    const c = config.collections.find(c=>c.id===rule.collection);
    for (const [key,old] of Object.entries(getPath(before,c.path)||{})) {
      const snap = last(store.objects[c.id]?.[key]);
      if (snap?.floor!==floor || getPath(old,rule.field)===rule.value || getPath(snap.data,rule.field)!==rule.value ||
          notes.pending.some(p=>p.open===key) || Object.values(store.objects[nc.event]||{}).some(e=>last(e)?.data?.来自===key)) continue;
      const p = {open:key,collection:c.id,name:str(snap.data[c.nameField])||key,from:store.seen[c.id]?.[key]??floor,to:floor,tries:0};
      notes.pending.push(p);
      out.added.push(p);
    }
  }
  const col = config.collections.find(c => c.id === nc.open);
  if (!col || !col.presence) return out;
  const items = getPath(before, col.path);
  if (!isObj(items)) return out;
  const written = new Set(); // 这一层已经写了大总结的未了结
  for (const e of Object.values(store.objects[nc.event] || {})) {
    const s = last(e);
    if (s && s.floor === floor && isObj(s.data) && str(s.data.来自)) written.add(s.data.来自);
  }
  for (const [key, item] of Object.entries(items)) {
    if (!isObj(item) || isAbsent(col, item)) continue; // 处理前就不活跃了
    const s = last(store.objects[col.id] && store.objects[col.id][key]);
    if (!s || s.floor !== floor || !isAbsent(col, s.data)) continue; // 这一层没把它改成了结
    if (MERGED_INTO.test(str(s.data.进度))) continue; // 和别的重复、并进去了，不是了结
    if (written.has(key) || notes.pending.some(p => p.open === key)) continue;
    const seen = store.seen && store.seen[col.id] ? store.seen[col.id][key] : undefined;
    const p = { open: key, name: str(s.data[col.nameField]) || key, from: Number.isInteger(seen) ? seen : floor, to: floor, tries: 0 };
    notes.pending.push(p);
    out.added.push(p);
  }
  return out;
}

/** 编号 → 名字（在仓库里找；找不到就原样返回编号） */
function namer(store, config) {
  const map = new Map();
  for (const col of config.collections) for (const [key, entry] of Object.entries(store.objects[col.id] || {})) if (entry && entry.name && entry.name !== key && visibleNames(col,key,entry.name).name !== key) map.set(key, entry.name);
  return uid => (map.has(uid) ? `${map.get(uid)}（${uid}）` : uid);
}

function entriesOf(store, config, id) {
  const col = config.collections.find(c => c.id === id);
  return Object.entries(store.objects[id] || {})
    .map(([key, entry]) => {
      const snap = last(entry);
      return { key, entry, snap: snap && {...snap, data:stripHidden(col,snap.data,key)} };
    })
    .filter(x => x.snap && isObj(x.snap.data))
    .sort((a, b) => a.snap.floor - b.snap.floor || a.key.localeCompare(b.key));
}

/**
 * 拼出放进提示词的那段记事。
 * @param text  最近几条消息的文字（用来判断提到了谁、提到了哪件事）
 * @param sent  这次实际发给模型的楼层号（不知道就不给）：这些楼层的摘要聊天记录里看得到，不重复放
 * @param latest 最后一条消息的文字（通常是用户刚发的）：这里面提到的对象，调旧摘要时排在前面
 * @param semantic 向量化找回来的（core/vector.mjs 的 semanticPicks，最像的在前）：摘要编号、总结键、大总结键。
 *                 和关键词命中的一起用原来的名额（§9.30），不另加条数；不给就和以前一样只看关键词
 * @returns {{ text: string, fixed: {summaries, digests, events}, recalled: {summaries, digests, events}, merge: boolean, unmerged: number, semantic: {summaries, digests, events} }}
 */
export function buildNotesBlock({ store, config, text = '', sent = null, latest = '', semantic = null }) {
  const nc = config && config.notes;
  const out = { text: '', fixed: { summaries: 0, digests: 0, events: 0 }, recalled: { summaries: 0, digests: 0, events: 0 }, merge: false, unmerged: 0, semantic: { summaries: 0, digests: 0, events: 0 } };
  if (!nc || config.summary?.mode === 'keep-original') return out;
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
      const visible = visibleNames(col,key,entry?.name,entry?.aliases || []);
      const words = entry ? [visible.name, ...visible.aliases, key] : [];
      if (!matches(words)) continue;
      const snap = last(entry);
      const names = [visible.name, ...visible.aliases].filter(w => typeof w === 'string' && w.length >= min); // 在摘要文字里找它时用（编号不会出现在文字里）
      mentioned.set(key, { names, latest: words.some(w => typeof w === 'string' && w.length >= min && hitLatest(w)), archived: !(snap && snap.reason === 'live') });
    }
  }

  const counts = new Map();
  for (const {names} of mentioned.values()) for (const name of new Set(names)) counts.set(name,(counts.get(name)||0)+1);
  for (const [key,row] of mentioned) {
    row.names = row.names.filter(n=>counts.get(n)===1);
    if (!hit(key) && !matches(row.names)) mentioned.delete(key);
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

  const digests = entriesOf(store, config, nc.digest);
  const fixedDigests = nc.showDigests ? digests.slice(-nc.showDigests) : [];
  if (fixedDigests.length) { lines.push('【总结】', ...fixedDigests.map(digestLine)); out.fixed.digests = fixedDigests.length; }

  const events = entriesOf(store, config, nc.event);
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
  const about = (s,key) => !s.gone && (s.uids?.length ? s.uids.includes(key) : says(s,mentioned.get(key).names)); // 这条摘要涉及这个对象
  // 常驻对象：一半以上的摘要都涉及它。它哪儿都在，筛不出东西，所以只提到它时不调旧摘要、也不调以它为关键对象的大总结简版
  const residents = new Map();
  const resident = key => {
    if (!residents.has(key)) residents.set(key, all.filter(s => about(s, key)).length * 2 > all.length);
    return residents.get(key);
  };
  const extra = [];
  const sem = {
    summaries: new Set(semantic && Array.isArray(semantic.summaries) ? semantic.summaries : []),
    digests: semantic && Array.isArray(semantic.digests) ? semantic.digests : [],
    events: new Set(semantic && Array.isArray(semantic.events) ? semantic.events : []),
  };
  const oldEvents = events.slice(0, events.length - fixedEvents.length);
  for (const e of oldEvents.slice().reverse()) {
    if (named(e)) { extra.push(eventFull(e)); out.recalled.events++; }
    else if (list(e.snap.data.关键对象).some(u => mentioned.has(u) && !resident(u))) { extra.push(eventBrief(e)); out.recalled.events++; }
    else if (sem.events.has(e.key)) { extra.push(eventBrief(e)); out.recalled.events++; out.semantic.events++; } // 向量化找回来的：放简版
  }
  // 旧总结：关键词命中的在前，向量化找回来的接着补，合起来最多 recallDigests 条
  const oldDigestList = digests.slice(0, digests.length - fixedDigests.length).reverse();
  const byWord = oldDigestList.filter(d => matches([str(d.snap.data.名称), ...list(d.snap.data.关键词)]));
  const bySem = sem.digests.map(k => oldDigestList.find(d => d.key === k)).filter(d => d && !byWord.includes(d));
  const oldDigests = [...byWord, ...bySem].slice(0, nc.recallDigests);
  for (const d of oldDigests) { extra.push(digestLine(d)); out.recalled.digests++; if (!byWord.includes(d)) out.semantic.digests++; }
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
      const mark = notes.marks[at];
      if (mark.key && mark.key!==d.key) continue;
      const source = new Set(mark.ids ? all.filter(x=>mark.ids.includes(x.id)) : all.slice(at ? notes.marks[at - 1].count : 0,mark.count));
      queues.push(team(s => source.has(s) && words.some(makeMatcher(String(s.text), config))));
    }
    // 向量化找回来的摘要单独成一队（按相似度排，最像的先挑），和上面几队轮流分名额
    const semQueue = older.filter(s => sem.summaries.has(s.id)).sort((a, b) => semantic.summaries.indexOf(a.id) - semantic.summaries.indexOf(b.id));
    if (semQueue.length) queues.splice(Math.min(1, queues.length), 0, semQueue);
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
    for (const s of older) if (picked.has(s)) { extra.push(sumLine(s)); out.recalled.summaries++; if (sem.summaries.has(s.id)) out.semantic.summaries++; } // 放出来时按楼层从早到晚
  }
  if (extra.length) lines.push('【和眼下有关的旧记录】', ...extra);

  // 三、该合并了
  const merged = mergedCount(store);
  out.unmerged = all.length - merged;
  if (nc.mergeAt > 0 && nc.mergeMax > 0 && out.unmerged >= nc.mergeAt) {
    out.merge = true;
    const end = Math.min(all.length,merged+nc.mergeMax);
    const from = Math.max(0,end-nc.mergeMax);
    out.batch = all.slice(merged,end).map(({id,text})=>({id,text}));
    const prev = digests[digests.length - 1];
    lines.push(`【本轮请写一条总结】仅在更新变量时执行，写入记事的总结栏。不要在正文输出总结或记事标签。没合并的摘要已经有 ${out.unmerged} 条。把下面标「未合并」的全部并成一条总结，标「已合并」的和「上一条总结」只用来接上前情，不要重复写进去。`);
    if (prev) lines.push(`上一条总结｜${digestLine(prev)}`);
    all.slice(from,end).forEach((s, i) => lines.push(`${from + i < merged ? '已合并' : '未合并'}｜${sumLine(s)}`));
  }

  // 大总结不在这里要：插件单独调用一次模型写（buildEventRequest，§9.28.10）

  // 四、未了结太多时提醒（未了结本身在变量里，模型看得到）
  const open = getPathSafe(store, config, nc);
  if (nc.openWarn > 0 && open > nc.openWarn) lines.push(`【提醒】未了结已经有 ${open} 条。已经了结的把 活跃 改成 false；说的是同一件事的并成一条。`);

  if (lines.length) out.text = `<记事>\n下面是插件整理的剧情记录，只用来保持前后一致，不要复述。\n${lines.join('\n')}\n</记事>`;
  return out;
}

/**
 * 写大总结的材料：第 from–to 层的摘要；超过 eventMaterials 条时，被总结合并过的那几段用总结代替（先去掉已合并的，再从早的去掉）。
 * 总结：合并的那一批摘要和这一段有重叠的都给。
 * @returns {{ summaries: object[], digests: object[], total: number }}
 */
function eventMaterials({ store, nc, from, to, digests, open }) {
  const notes = store.notes;
  const all = notes.summaries;
  const range = all.map((s,i)=>[s,i]).filter(([s])=>isObj(s) && !s.gone && s.floor>=from && s.floor<=to);
  const linked = range.filter(([s])=>s.uids?.includes(open));
  const inRange = linked.length ? linked : range;
  const eligible = new Set(inRange.map(([, i]) => i));
  const covered = new Set();
  const usedDigests = [];
  for (const d of digests) {
    const at = notes.marks.findIndex(m => m.floor === d.snap.floor);
    if (at < 0) continue;
    const lo = at ? notes.marks[at - 1].count : 0;
    const hi = notes.marks[at].count;
    const mark = notes.marks[at];
    if (mark.key && mark.key!==d.key) continue;
    const batch = all.map((s,i)=>[s,i]).filter(([s,i])=>mark.ids ? mark.ids.includes(s.id) : i>=lo && i<hi);
    // 总结按整批写成，不能截掉事发前、已删楼层或其他事件的部分。混合批次退回逐条摘要。
    if (!batch.length || batch.some(([, i]) => !eligible.has(i)) ||
        (mark.ids && batch.length !== mark.ids.length)) continue;
    usedDigests.push(d);
    for (const [,i] of batch) covered.add(i);
  }
  let picked = inRange;
  const cap = nc.eventMaterials;
  if (inRange.length > cap) {
    const fresh = inRange.filter(([, i]) => !covered.has(i));
    picked = cap ? fresh.slice(-cap) : [];
  }
  const omitted = inRange.filter(x=>!picked.includes(x));
  const merged = omitted.filter(([,i])=>covered.has(i)).length;
  return { summaries:picked.map(([s])=>s), digests:usedDigests, total:inRange.length,
    merged, missing:omitted.length-merged, background:!linked.length };
}

// ───────── 单独一轮写大总结（§9.28.10，驾驶员 12-11 定） ─────────
// 实机发现模型不肯分两轮写（关未了结的同一轮就写了大总结），所以大总结从正文、变量更新里拿出来：
// 未了结了结后，插件单独发一次请求（不生成楼层、不走 MVU），只做这一件事，写出来的直接记进仓库。
// 大总结说的是「第 N 层到第 M 层」的一件事，本来就不属于哪一层的变量，所以不写回变量（§9.20「都能追溯到某一层的变量」的例外）。

export const EVENT_SYSTEM = [
  '你是剧情记录员。用户会给你角色扮演里一件刚了结的事的材料，你照模板写一条「大总结」：这件事从开始到了结的完整经过。',
  '只输出一个 JSON 对象，不要输出别的文字，不要用代码块包起来。模板：',
  '{"名称": "事件的正式名称", "别称": ["剧情里对这件事的其他叫法、代称"], "时间范围": "剧情里的时间，从何时到何时（例如「初五午后至初十早晨」），不要写楼层号", "关键对象": ["这件事特有的对象的编号：对手、地点、物品、任务。天天在场的同伴不要写"], "起因": "100 字以内", "经过": "350 字以内，只写关键转折，不重讲过程", "结果": "150 字以内，怎么收场，各方得失", "影响": "150 字以内，只写已经定下来的变化，还悬着的后果不要写"}',
  '要求：只根据材料写，材料里没有的不要编；只写已经发生的事实，不写评价、感想、猜测和预测。关键对象只能用「对象表」里有的编号。',
].join('\n');

/** 等着写大总结的里面，下一件该写哪件（最早了结的先写）；没有返回 null */
export function nextPendingEvent(store) {
  const notes = repairNotes(store);
  return notes.pending.find(p => isObj(p) && typeof p.open === 'string') || null;
}

/**
 * 拼单独写大总结的那次请求。
 * @param p          notes.pending 里的一件
 * @param floorText  了结那一层的消息原文（外壳取；思维链、变量更新块会去掉）
 * @returns {{ system: string, prompt: string }}
 */
export function buildEventRequest({ store, config, pending: p, floorText = '', stat }) {
  const nc = config.notes;
  repairNotes(store);
  const name = namer(store, config);
  const digests = entriesOf(store, config, nc.digest);
  const sumLine = s => (s.gone ? `第 ${s.floor} 层附近（楼层已删除）｜${s.text}` : `第 ${s.floor} 层｜${s.text}`);
  const digestLine = d => `${str(d.snap.data.名称) || d.key}｜${str(d.snap.data.时间范围) ? `${d.snap.data.时间范围}：` : ''}${str(d.snap.data.内容)}`;
  const openCol = config.collections.find(c => c.id === (p.collection||nc.open));
  const openSnap = openCol ? last(store.objects[openCol.id] && store.objects[openCol.id][p.open]) : null;
  const mat = eventMaterials({ store, nc, from: p.from, to: p.to, digests, open:p.open });
  // 对象表：这条未了结的关键对象、材料里的摘要贴过的编号，写上名字，模型填关键对象时照着用。
  // 只列角色、物品、任务这类对象；摘要贴的编号里也有这一轮动过的总结、大总结、未了结，那些不是「对象」，不列（12-11 实机）
  const plain = plainKeys(store, config, stat);
  const ids = new Set(openSnap && isObj(openSnap.data) ? list(stripHidden(openCol,openSnap.data,p.open).关键对象) : []);
  if (!mat.background) for (const s of mat.summaries) for (const u of s.uids || []) ids.add(u);
  const player = presetPlayer(stat, config, store);
  const table = [...ids].filter(u => plain.has(u)).map(u => u === player?.编号 ? `主角（${u}）` : name(u));
  const lines = [`【这件事】${p.collection||"未了结"}「${visibleNames(openCol,p.open,p.name).name}」（${p.open}）从第 ${p.from} 层开始，在第 ${p.to} 层了结。`];
  if (openSnap && isObj(openSnap.data)) lines.push('', '【这条未了结最后的样子】', JSON.stringify(stripHidden(openCol,openSnap.data,p.open)));
  if (mat.background) lines.push('以下仅有同期背景，未核实与此事的关联，不据此认定参与者。');
  if (mat.digests.length) lines.push('', `【材料·总结】（合并过第 ${p.from}–${p.to} 层这一段的）`, ...mat.digests.map(digestLine));
  if (mat.total) lines.push('', `【材料·摘要】（第 ${p.from}–${p.to} 层，共 ${mat.total} 条${mat.total > mat.summaries.length ? `，这里放了 ${mat.summaries.length} 条，另有 ${mat.merged} 条由总结覆盖，${mat.missing} 条因上限省略，缺失内容不要推测` : ''}）`, ...mat.summaries.map(sumLine));
  const body = stripNonStory(String(floorText || ''));
  if (body) lines.push('正文可能包含其他事件，只参考与此事直接相关的事实。');
  if (body) lines.push('', '【了结那一层的正文】', body);
  if (table.length) lines.push('', '【对象表】（关键对象只能用这里的编号）', table.join('、'));
  lines.push('', '照模板写这件事的大总结，只输出 JSON。');
  return { system: EVENT_SYSTEM, prompt: lines.join('\n') };
}

/** 仓库里的普通对象（角色、物品、任务……）的编号：不算投递口（总结、大总结）和未了结 */
function plainKeys(store, config, stat) {
  const out = new Set();
  const player = presetPlayer(stat, config, store);
  if (player) out.add(player.编号);
  const open = config.notes ? config.notes.open : '';
  for (const col of config.collections) if (!col.inbox && col.id !== open) for (const k of Object.keys(store.objects[col.id] || {})) out.add(k);
  return out;
}

function eventParticipants(store,config,p,stat) {
  const ids = new Set(list(last(store.objects[p.collection||config.notes.open]?.[p.open])?.data?.关键对象));
  for (const s of store.notes.summaries) {
    if (!s.gone && s.floor>=p.from && s.floor<=p.to && s.uids?.includes(p.open)) for (const id of s.uids) ids.add(id);
  }
  const plain = plainKeys(store,config,stat);
  return new Set([...ids].filter(id=>plain.has(id)));
}

const EVENT_TEXT = ['名称', '时间范围', '起因', '经过', '结果', '影响'];
const EVENT_LIST = ['别称', '关键对象'];

/**
 * 读模型回的大总结：认 JSON 对象（允许包在代码块里、前后有别的字）；没有名称算失败。只留模板里的字段。
 * @returns {object|null}
 */
export function parseEventReply(text) {
  const t = String(text || '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let raw;
  try { raw = JSON.parse(t.slice(a, b + 1)); } catch { return null; }
  if (!isObj(raw) || !str(raw.名称).trim()) return null;
  const out = {};
  for (const k of EVENT_TEXT) out[k] = str(raw[k]).trim();
  for (const k of EVENT_LIST) out[k] = list(raw[k]).map(x => x.trim()).filter(Boolean);
  return out;
}

/**
 * 把写好的大总结记进仓库：发编号，来自 = 那条未了结，补起止（了结那一层为止）和关联对象，记在了结的那一层，从等着写的里去掉。
 * 发请求期间这件事被撤销了（换 swipe、重新生成、删楼撤到了结那一层之前），就不记。
 * @param stat  此刻的变量（发编号时也看变量里用过的号；不给就只看仓库）
 * @returns {{ ok: boolean, key?: string, name?: string, reason?: string }}
 */
export function recordEvent({ store, config, pending: p, data, stat }) {
  const nc = config && config.notes;
  if (!nc || !isObj(p) || !isObj(data)) return { ok: false, reason: '参数不对' };
  const notes = repairNotes(store);
  const at = notes.pending.findIndex(x => isObj(x) && x.open === p.open && x.to === p.to);
  if (at < 0) return { ok: false, reason: '这件事已经撤销或写过了' };
  const key = nextUid({ config, stat, store, collection: nc.event });
  if (!key) return { ok: false, reason: `「${nc.event}」没有自动编号` };
  const known = eventParticipants(store,config,p,stat);
  const clean = { ...data, 关联对象:list(data.关联对象).filter(u=>known.has(u)), 关键对象: list(data.关键对象).filter(u => known.has(u)), 来自: p.open };
  if (!recordObject(store, config, nc.event, key, fillEvent(store, known, key, clean, p.from, p.to), p.to)) return { ok: false, reason: `没有「${nc.event}」这个集合` };
  notes.pending.splice(at, 1);
  return { ok: true, key, name: clean.名称 };
}

/**
 * 这次没写成（请求出错、回的不是 JSON）：记一次失败；试满 eventAsk 次就不再写，从等着写的里去掉。
 * @returns {{ dropped: boolean, tries: number }}
 */
export function failEvent({ store, config, pending: p }) {
  const notes = repairNotes(store);
  const x = notes.pending.find(y => isObj(y) && y.open === p.open && y.to === p.to);
  if (!x) return { dropped: false, tries: 0 };
  x.tries = (Number.isInteger(x.tries) ? x.tries : 0) + 1;
  const limit = config && config.notes ? config.notes.eventAsk : 0;
  if (x.tries >= limit) { notes.pending = notes.pending.filter(y => y !== x); return { dropped: true, tries: x.tries }; }
  return { dropped: false, tries: x.tries };
}

/** 还活跃的未了结有几条（按仓库里「还在变量里」的那一份算） */
function getPathSafe(store, config, nc) {
  const col = config.collections.find(c => c.id === nc.open);
  if (!col) return 0;
  let n = 0;
  for (const entry of Object.values(store.objects[col.id] || {})) {
    const s = last(entry);
    if (s && s.reason === 'live' && !isAbsent(col, s.data)) n++;
  }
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
