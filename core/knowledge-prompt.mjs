import { buildRecall, readContext, view } from './read.mjs';
import { buildScanText, formatRecall } from './core.mjs';
import { formatDex, pickDex, templatesInText } from './dex.mjs';
import { buildNotesBlock } from './notes.mjs';
import { pageRows, retrievalOptions } from './retrieval.mjs';

// 整段可替换，避免上一个视角的缓存随额外解析再发一次。
const open = '<mvk_view>', close = '</mvk_view>';
export function knowledgePrompt(snapshot, messages, sent, extra = false) {
  const {config,variables} = snapshot;
  const scoped = Object.hasOwn(config,'retrieval');
  const options = scoped && retrievalOptions(config.retrieval);
  if (scoped && !options) throw Error('资料库检索配置无效');
  const text = buildScanText(messages,config.recall.scanDepth), latest = buildScanText(messages,1);
  const recalled = buildRecall({...snapshot,text,latest,filter:options?.matches});
  const notes = buildNotesBlock({...snapshot,text,latest,sent});
  const picked = pickDex({...snapshot,text});
  if (extra && !scoped) {
    const ids = new Set(picked.templates.map(t => t.id));
    for (const t of templatesInText({...snapshot,text:latest}).templates) {
      if (!ids.has(t.id) && picked.templates.length < config.dex.limit) picked.templates.push(t);
    }
  }
  const dex = formatDex(picked,config);
  const limit = options ? options.maxChars : Infinity;
  const parts = [];
  let left = limit - open.length - close.length - 2;
  function add(part) {
    if (!part) return false;
    const safe = part.replaceAll('<','\\u003c');
    if (safe.length > left) return false;
    parts.push(safe);
    left -= safe.length + 1;
    return true;
  }
  if (Object.keys(variables).length) add('当前视角变量\n'+JSON.stringify(variables));
  let count = recalled.items.length;
  if (options) {
    const ctx = readContext(snapshot), tiers = ['anchor','brief','full'];
    const rows = recalled.items.map(it => view(ctx,it,tiers[Math.min(tiers.indexOf(it.tier),tiers.indexOf(options.tier))]));
    const page = pageRows(rows,{...options,maxChars:Math.max(0,left-16)});
    count = add(page.text && '当前视角存档\n'+page.text) ? page.items.length : 0;
  } else if (count) add('当前视角存档\n'+formatRecall(recalled,config));
  add(notes.text.replace(/^<记事>\n|\n<\/记事>$/g,''));
  add(dex.text.replace(/^<图鉴>\n|\n<\/图鉴>$/g,''));
  const block = parts.length ? [open,...parts,close].join('\n') : '';
  return {text:block,recalled:count};
}

// 只清理插件拥有的段落。若结束标签落到下一块，继续清理到对应结尾。
export function replaceKnowledgeBlocks(messages, block, extra = false) {
  let inserted = false, pending = '';
  // 把连续文字作为一个段落识别标签，再按原始位置写回各块，保留媒体与块上的其他属性。
  function clean(parts) {
    const s = parts.map(p=>p.text).join('');
    const edits = [];
    let at = 0;
    const tags = /<(mvk_view|status_current_variables)>|<(存档资料|图鉴|记事|演变史)>\r?\n|<\/(mvk_view|status_current_variables)>/g;
    while (at < s.length) {
      tags.lastIndex = at;
      const match = pending ? null : tags.exec(s);
      if (!pending && !match) break;
      if (match?.[3]) { edits.push([at,tags.lastIndex,'']); at=tags.lastIndex; continue; }
      const start = match?.index ?? at;
      if (match) pending = '</'+(match[1] || match[2])+'>';
      const end = s.indexOf(pending,match ? tags.lastIndex : at);
      at = end < 0 ? s.length : end + pending.length;
      const insert = match?.[1] && end >= 0 && !inserted;
      edits.push([start,at,insert ? block : '']);
      if (insert) inserted = true;
      if (end >= 0) pending = '';
    }
    let offset = 0;
    for (const part of parts) {
      const limit = offset + part.text.length;
      let pos = offset, text = '';
      for (const [start,end,replacement] of edits) {
        if (start >= limit || end <= offset) continue;
        if (start >= offset) text += s.slice(pos,start) + replacement;
        pos = Math.min(limit,end);
      }
      part.text = text + s.slice(pos,limit);
      offset = limit;
    }
  }
  for (const m of messages) {
    if (typeof m?.content === 'string') {
      const part = {text:m.content};
      clean([part]);
      m.content = part.text;
    } else if (Array.isArray(m?.content)) {
      let group = [];
      const parts = m.content.map(p=>typeof p === 'string' ? {text:p} : p);
      for (const p of parts) {
        if (typeof p?.text === 'string') group.push(p);
        else { clean(group); group = []; }
      }
      clean(group);
      for (const [i,p] of parts.entries()) if (typeof m.content[i] === 'string') m.content[i] = p.text;
    }
  }
  if (extra && block && !inserted) messages.splice(Math.max(messages.length-1,0),0,{role:'system',content:block});
}
