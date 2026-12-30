// MVU 变量库管理插件 · 演变史（v0.5 第 3 步，插件规格书 §9.28.4）
// 把一个对象从第一次登场到现在的变化拼出来：起点（具名图鉴）、大总结、总结、摘要、变量变化（每个存档节点一句话）、最新存档。
// 只读仓库，不新建数据、不重跑 MVU 指令、不调用模型。纯逻辑，不碰酒馆。
//
// 两个用处：
//   给玩家看   buildEvolution 的结构化结果（图鉴页面在第 5 步控制台）。
//   放进剧情   玩家这一轮刚发的消息里写了「【演变史：编号 名称】」（图鉴页面的按钮往输入框里写），这一轮额外放进 <演变史> 段。
//             只认刚发的那一条，不按平常「最近几条消息」扫，免得后面几轮接着放。
//
// 限制（专门为一个对象准备，量大但不能缺）：大总结、总结、变量变化不限条数；摘要最多 30 条——超过时，已经被总结合并的那一段由总结代替，
// 先给最后一条总结之后还没合并的，剩下的名额给登场那几层的（最早的）；超过 dex.warnTokens 只提醒，不截断。

import { experiences } from './experience.mjs';
import { makeMatcher, latestOf, visibleNames, stripHidden } from './core.mjs';
import { nodesOf, applyPatch, diff } from './history.mjs';
import { getNamed, estimateTokens } from './dex.mjs';
import { repairNotes, mergedCount } from './notes.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');
const list = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []);
const hasFull = n => isObj(n) && 'full' in n;

/** 摘要最多放几条（§9.28.4） */
export const EVOLVE_SUMMARIES = 30;

/** 触发词：【演变史：char00004 张大人】（冒号全角半角都认，名称可以不写） */
export const EVOLVE_TRIGGER = /【演变史[:：]\s*([^\s】]+)(?:\s+[^】]*)?】/g;

/** 图鉴页面的按钮往输入框里写的那段 */
export function evolveTrigger(key, name) {
  const token = /[\s】%]/.test(key) ? encodeURIComponent(key) : key;
  return `【演变史：${token}${name && name !== key ? ' '+String(name).replaceAll('】','') : ''}】`;
}

/** 从玩家刚发的那条消息里找触发词，按出现的先后、去重 */
export function evolveKeysIn(text) {
  const out = [];
  for (const m of String(text || '').matchAll(EVOLVE_TRIGGER)) {
    let key = m[1];
    try { key = decodeURIComponent(key); } catch { /* 保留手写的百分号 */ }
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** 这个编号在哪个集合（投递口不算：摘要、总结、大总结本身不做演变史） */
function findCollection(store, config, key) {
  for (const col of config.collections) {
    if (col.inbox) continue;
    if (store.objects[col.id] && isObj(store.objects[col.id][key])) return col.id;
  }
  return null;
}

const REASON_WORDS = { absent: '离场', removed: '被删除', renamed: '改名', manual: '更新后又被改过（玩家或卡的脚本）', correct: '校正', repair: '补写中间楼层后重演', overflow: '超出保留数量，移出变量', ondemand: '用不着，移出变量', dupe: '同名处理' };
const show = v => (typeof v === 'string' ? v : JSON.stringify(v));

/** 存档节点 → 一句话：「第 12 层：好感 5→8，位置 码头→酒馆」 */
function changeLines(entry,col,key) {
  const out = [];
  let data;
  for (const [i, n] of nodesOf(entry).entries()) {
    const before = stripHidden(col,data,key);
    data = hasFull(n) ? JSON.parse(JSON.stringify(n.full)) : applyPatch(data, n.patch);
    const why = REASON_WORDS[n.reason] || '';
    if (i === 0) { out.push({ floor: n.floor, reason: n.reason, text: `第 ${n.floor} 层：第一次登场${why ? `（${why}）` : ''}` }); continue; }
    const parts = diff(isObj(before) ? before : {}, isObj(data) ? stripHidden(col,data,key) : {}).map(op => {
      const path = op.p.join('.');
      if (op.d) return `删掉 ${path}`;
      const old = op.p.reduce((v, k) => (v !== null && typeof v === 'object' ? v[k] : undefined), before);
      return old === undefined ? `${path}：${show(op.v)}` : `${path} ${show(old)}→${show(op.v)}`;
    });
    if (!parts.length && !why) continue; // 同样的内容又记了一次（比如读回），没东西可说
    out.push({ floor: n.floor, reason: n.reason, text: `第 ${n.floor} 层${why ? `（${why}）` : ''}：${parts.length ? parts.join('，') : '内容没变'}` });
  }
  return out;
}

/**
 * 拼出一个对象的演变史。
 * @param key        对象编号
 * @param collection 不给就按编号在仓库里找
 * @returns {null | { collection, key, name, aliases, start: { floor, source, template, data } | null,
 *   events: object[], digests: object[], summaries: object[], summariesTotal: number, summariesCovered: number,
 *   changes: { floor, reason, text }[], latest: { floor, reason, data } | null }}
 *   null = 仓库里没有这个对象
 */
export function buildEvolution({ store, config, key, collection, limit = EVOLVE_SUMMARIES }) {
  if (!store || !config || typeof key !== 'string') return null;
  const colId = collection || findCollection(store, config, key);
  const entry = colId && store.objects[colId] && store.objects[colId][key];
  if (!isObj(entry)) return null;
  const col = config.collections.find(c => c.id === colId) || null;
  const named = getNamed(store, config, colId, key);
  const latest = latestOf(entry);
  const {name,aliases:visibleAliases} = visibleNames(col,key,named?.name || entry.name || key,
    [...new Set([...(named?.aliases || []), ...list(entry.aliases)])]);
  const aliases = visibleAliases.filter(a => a !== name);
  const out = {
    collection: colId, key, name, aliases,
    start: named ? { floor: named.floor, source: named.source, template: named.template, data: named.data, changed: named.changed || [] } : null,
    events: [], digests: [], summaries: [], summariesTotal: 0, summariesCovered: 0,
    changes: changeLines(entry,col,key), latest: latest ? { floor: latest.floor, reason: latest.reason, data: stripHidden(col,latest.data,key) } : null,
  };
  if (!out.start) { // 没有具名（图鉴关着、对象在图鉴之前就有了）：起点用存档的第一个节点
    const first = nodesOf(entry)[0];
    if (first) out.start = { floor: first.floor, source: 'first', template: '', data: hasFull(first) ? JSON.parse(JSON.stringify(first.full)) : applyPatch(undefined, first.patch) };
  }

  if (out.start) out.start.data = stripHidden(col,out.start.data,key);
  const nc = config.notes;
  if (!nc) return out;
  if (nc.experience) out.experiences = experiences({store,config},key);
  const notes = repairNotes({notes:structuredClone(store.notes)});
  const min = config.recall.minNameLength;
  const words = [name, ...aliases].filter(w => typeof w === 'string' && w.length >= min);
  const about = s => !s.gone && (s.uids || []).includes(key);
  const unique = words.filter(w=>!config.collections.some(c=>!c.inbox &&
    Object.entries(store.objects[c.id]||{}).some(([k,e])=>k!==key && [e.name,...list(e.aliases)].includes(w))));
  out.candidates = notes.summaries.filter(s=>!s.gone && !s.uids?.length && unique.length &&
    unique.some(makeMatcher(String(s.text||''),config))).slice(-limit).map(s=>({floor:s.floor,id:s.id,text:s.text}));
  const all = notes.summaries;
  const relevant = all.map((s, i) => [s, i]).filter(([s]) => isObj(s) && about(s));

  // 大总结：关键对象、关联对象里有它
  for (const [k, e] of Object.entries(store.objects[nc.event] || {})) {
    const snap = latestOf(e);
    if (!snap || !isObj(snap.data)) continue;
    const data = stripHidden(config.collections.find(c=>c.id===nc.event),snap.data,k);
    if ([...list(data.关键对象), ...list(data.关联对象)].includes(key)) out.events.push({ key:k, floor:snap.floor, data });
  }
  out.events.sort((a, b) => a.floor - b.floor || a.key.localeCompare(b.key));

  // 总结：它合并的那一批摘要里有涉及它的（总结本身不记编号）
  const covered = new Set(); // 被收进来的总结合并过的摘要
  for (const [k, d] of Object.entries(store.objects[nc.digest] || {})) {
    const snap = latestOf(d);
    if (!snap || !isObj(snap.data)) continue;
    const at = notes.marks.findIndex(m => m.floor === snap.floor);
    if (at < 0) continue;
    const from = at ? notes.marks[at - 1].count : 0;
    const to = notes.marks[at].count;
    const mark = notes.marks[at];
    if (mark.key && mark.key!==k) continue;
    const matches = relevant.filter(([s,i])=>mark.ids ? mark.ids.includes(s.id) : i>=from && i<to);
    if (!matches.length) continue;
    out.digests.push({ key: k, floor: snap.floor, data: stripHidden(config.collections.find(c=>c.id===nc.digest),snap.data,k) });
    for (const [,i] of matches) covered.add(i);
  }
  out.digests.sort((a, b) => a.floor - b.floor || a.key.localeCompare(b.key));

  // 摘要：不超过 limit 条全放；超过时被总结合并的那一段由总结代替，先给没合并的（新的优先），剩下的名额给最早的
  out.summariesTotal = relevant.length;
  let picked;
  if (relevant.length <= limit) picked = relevant;
  else {
    const merged = mergedCount(store);
    const fresh = relevant.filter(([, i]) => i >= merged || !covered.has(i));
    const freshPick = fresh.slice(-limit);
    const early = relevant.filter(x => !freshPick.includes(x)).slice(0, Math.max(0, limit - freshPick.length));
    picked = [...early, ...freshPick].sort((a, b) => a[1] - b[1]);
    out.summariesCovered = relevant.filter(([, i]) => covered.has(i) && !picked.some(([, j]) => j === i)).length;
  }
  out.summaries = picked.map(([s]) => ({ id: s.id, floor: s.floor, gone: !!s.gone, text: s.text }));
  return out;
}

/**
 * 排成放进提示词的 <演变史> 段（一个或几个对象）。没有东西返回空字符串。
 * @returns {{ text: string, tokens: number, over: boolean }}
 */
export function formatEvolution(evos, config) {
  const items = (Array.isArray(evos) ? evos : [evos]).filter(isObj);
  if (!items.length) return { text: '', tokens: 0, over: false };
  const lines = ['<演变史>', '下面是玩家要求调出的对象演变史：从第一次登场到现在的经过，按楼层排。只用来保持前后一致，不要复述；没写到的旧细节不要编。'];
  const sumLine = s => (s.gone ? `第 ${s.floor} 层附近（楼层已删除）｜${s.text}` : `第 ${s.floor} 层｜${s.text}`);
  for (const e of items) {
    lines.push(`【${e.name}（${e.key}）】${e.aliases.length ? `又叫：${e.aliases.join('、')}｜` : ''}集合：${e.collection}`);
    if (e.start) lines.push(`起点（第 ${e.start.floor} 层第一次登场${e.start.source === 'edited' ? `，玩家改过${Array.isArray(e.start.changed) && e.start.changed.length ? `：${e.start.changed.join('、')}` : ''}` : ''}）：${JSON.stringify(e.start.data)}`);
    if (e.experiences) {
      const {rows,omitted,deleted,unresolved} = e.experiences;
      lines.push('经历（按确认顺序，时间未知时不推测，不重复结算）：');
      for (const {floor,key,data:d} of rows) lines.push([
        '- '+d.名称+'（'+key+'，'+(d.来源||'来源未知')+'，第 '+floor+' 层确认）',d.世界,d.时间,
        d.起因 && '起因 '+d.起因,d.经过,d.结果,list(d.关联事件).join('、')
      ].filter(Boolean).join('｜'));
      if (!rows.length) lines.push('暂无可核对的经历');
      if (omitted || deleted || unresolved) lines.push('省略 '+omitted+' 条，已删 '+deleted+' 条，无法核对 '+unresolved+' 处');
    }
    if (e.candidates?.length) lines.push('旧摘要候选（仅名称相符，未经编号确认）：',...e.candidates.map(sumLine));
    if (e.events.length) {
      lines.push('大总结：');
      for (const v of e.events) {
        const d = v.data;
        lines.push([`- ${str(d.名称) || v.key}（${v.key}）`, str(d.时间范围) && `时间：${d.时间范围}`, str(d.起因) && `起因：${d.起因}`, str(d.经过) && `经过：${d.经过}`, str(d.结果) && `结果：${d.结果}`, str(d.影响) && `影响：${d.影响}`].filter(Boolean).join('｜'));
      }
    }
    if (e.digests.length) {
      lines.push('总结：');
      for (const v of e.digests) lines.push(`- ${str(v.data.名称) || v.key}（${v.key}）${str(v.data.时间范围) ? `｜${v.data.时间范围}` : ''}：${str(v.data.内容)}`);
    }
    if (e.summaries.length) {
      lines.push(`摘要（涉及它的共 ${e.summariesTotal} 条，放了 ${e.summaries.length} 条${e.summariesTotal > e.summaries.length ? `；没放的${e.summariesCovered ? `里有 ${e.summariesCovered} 条已经合并进上面的总结` : ''}` : ''}）：`);
      for (const s of e.summaries) lines.push(`- ${sumLine(s)}`);
    }
    if (e.changes.length) { lines.push('变量变化：'); for (const c of e.changes) lines.push(`- ${c.text}`); }
    if (e.latest) lines.push(`现在（第 ${e.latest.floor} 层的存档）：${JSON.stringify(e.latest.data)}`);
  }
  lines.push('</演变史>');
  const text = lines.join('\n');
  const tokens = estimateTokens(text);
  return { text, tokens, over: !!(config && config.dex && tokens > config.dex.warnTokens) };
}

/**
 * 玩家刚发的那条消息 → 要放进提示词的 <演变史> 段。认不出的编号记在 missing。
 * @returns {{ text, tokens, over, keys: string[], missing: string[] }}
 */
export function evolutionForMessage({ store, config, text }) {
  const keys = evolveKeysIn(text);
  const evos = [];
  const missing = [];
  for (const k of keys) { const e = buildEvolution({ store, config, key: k }); if (e) evos.push(e); else missing.push(k); }
  return { ...formatEvolution(evos, config), keys: evos.map(e => e.key), missing };
}
