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

// 只处理插件拥有的段。标签被裁到一半时丢掉该文本块，不把残余内容当作可用资料。
export function replaceKnowledgeBlocks(messages, block, extra = false) {
  let inserted = false, pending = '';
  function clean(s) {
    if (pending) {
      const end = s.indexOf(pending);
      if (end < 0) return '';
      s = s.slice(end + pending.length);
      pending = '';
    }
    if (typeof s !== 'string') return s;
    // “记事”等标签也会出现在规则说明里，只处理插件实际生成的段落。
    const own = s.replace(/<(存档资料|图鉴|记事|演变史)>\r?\n[\s\S]*?<\/\1>/g,'');
    const rest = own.replace(/<(mvk_view|status_current_variables)>[\s\S]*?<\/\1>/g,'');
    const start = rest.match(/<(mvk_view|status_current_variables)>|<(存档资料|图鉴|记事|演变史)>\r?\n/);
    if (start) pending = '</'+(start[1] || start[2])+'>';
    if (pending || /<\/(mvk_view|status_current_variables)>/.test(rest)) return '';
    return own.replace(/<(mvk_view|status_current_variables)>[\s\S]*?<\/\1>/g,() => {
      if (inserted) return '';
      inserted = true;
      return block;
    });
  }
  for (const m of messages) {
    if (typeof m?.content === 'string') m.content = clean(m.content);
    else if (Array.isArray(m?.content)) for (const p of m.content) if (typeof p?.text === 'string') p.text = clean(p.text);
  }
  if (extra && block && !inserted) messages.splice(Math.max(messages.length-1,0),0,{role:'system',content:block});
}
