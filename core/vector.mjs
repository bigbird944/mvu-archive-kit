// MVU 变量库管理插件 · 向量化的纯逻辑部分（v0.8 第 12 条，规格书 §9.30）
// 关键词触发只认字面（「守门卫」认不出「南门守卫」）。向量化把仓库里的东西各写成一小段文字、换成向量存起来，
// 每次生成前拿「最近的消息」去找意思相近的几条，和关键词命中的一起放进 <记事>、<存档资料>，名额照旧（不另加条数）。
//
// 哪些东西要向量化（vectorItems）：
//   摘要      「第 N 层｜原文」。原文本来就短（≤200 字），不用再处理
//   总结      名称、时间范围、关键词、内容
//   大总结    名称、别称、起因、经过、结果、影响
//   存档对象  默认只处理离开变量的对象。玩家启用扩展索引后依卡片设置纳入在场对象、指定字段并分段。
//   每段最多 ITEM_MAX 字。散列包括种类、集合、编号和这段文字，未变的分段不用重算。
//
// 纯逻辑，不碰酒馆、不发请求。发请求、存向量在 shell/vectors.mjs。

import { latestOf, briefFieldsOf, visibleNames, stripHidden, getPath, isStub } from './core.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const list = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []);
const num = (v, d, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
const int = (v, d, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
const text = (v, d = '') => (typeof v === 'string' ? v.trim() : d);

export const ITEM_MAX = 500;
/** 「在场」的几种存档理由（和 core.mjs 的 LIVE_REASONS 一致）：最新一份是这几种的对象还在变量里 */
const LIVE = new Set(['live', 'manual', 'correct', 'dupe', 'repair']);

/**
 * 酒馆自带的向量来源（1.19.1 src/endpoints/vectors.js 的 SOURCES）。fields = 这个来源除了 model 还要哪些参数。
 * 密钥不经过插件：酒馆的来源用的是酒馆自己存的密钥（在酒馆的 API 连接页里填）。
 */
export const TAVERN_SOURCES = Object.freeze({
  openai: { label: 'OpenAI', model: 'text-embedding-3-small' },
  siliconflow: { label: '硅基流动 SiliconFlow', model: 'BAAI/bge-m3', fields: ['siliconflowEndpoint'] },
  openrouter: { label: 'OpenRouter', model: 'openai/text-embedding-3-small' },
  cohere: { label: 'Cohere', model: 'embed-multilingual-v3.0' },
  togetherai: { label: 'TogetherAI', model: '' },
  mistral: { label: 'Mistral', model: 'mistral-embed', fixedModel: true },
  nomicai: { label: 'NomicAI', model: 'nomic-embed-text-v1.5', fixedModel: true },
  palm: { label: 'Google AI Studio', model: 'text-embedding-005' },
  vertexai: { label: 'Google Vertex AI', model: 'text-embedding-005' },
  ollama: { label: 'Ollama（本机）', model: '', fields: ['apiUrl'] },
  llamacpp: { label: 'llama.cpp（本机）', model: '', fields: ['apiUrl'], noModel: true },
  vllm: { label: 'vLLM', model: '', fields: ['apiUrl'] },
  transformers: { label: '酒馆本地模型（transformers）', model: '', noModel: true },
  electronhub: { label: 'Electron Hub', model: 'text-embedding-3-small' },
  chutes: { label: 'Chutes', model: '' },
  nanogpt: { label: 'NanoGPT', model: 'text-embedding-3-small' },
  workers_ai: { label: 'Cloudflare Workers AI', model: '@cf/baai/bge-m3', fields: ['workersAccountId'] },
});

/** 插件存在扩展设置里的那一份（不含密钥）。默认关；打开以后才会算向量、发请求 */
export const VECTOR_DEFAULTS = Object.freeze({
  enabled: false,
  expanded: false,
  backend: 'custom', // custom = 自己填 OpenAI 兼容的 /embeddings 地址，向量存在这个浏览器里（默认：酒馆的 API 连接通常只配了聊天模型）；tavern = 让酒馆服务器去算、去存（要在酒馆里配好向量来源和密钥）
  source: 'openai',
  model: '',
  apiUrl: '', // ollama、llamacpp、vllm 的地址
  siliconflowEndpoint: 'cn',
  workersAccountId: '',
  url: '', // custom 的接口地址（到 /v1 为止）
  topK: 12, // 每次最多找回几条
  threshold: 0.3, // 相似度低于这个的不要（0~1）
  queryChars: 600, // 拿最近的消息里多少字去找
  timeoutMs: 8000, // 生成前找一次最多等多久，超时这一轮就只用关键词
  rerank: Object.freeze({ enabled: false, url: '', model: '', topN: 6 }),
});

export function normalizeVectorSettings(raw) {
  const s = isObj(raw) ? raw : {};
  const r = isObj(s.rerank) ? s.rerank : {};
  const D = VECTOR_DEFAULTS;
  return {
    enabled: s.enabled === true,
    expanded: s.expanded === true,
    backend: s.backend === 'tavern' ? 'tavern' : 'custom',
    source: Object.hasOwn(TAVERN_SOURCES, s.source) ? s.source : D.source,
    model: text(s.model),
    apiUrl: text(s.apiUrl),
    siliconflowEndpoint: s.siliconflowEndpoint === 'intl' ? 'intl' : 'cn',
    workersAccountId: text(s.workersAccountId),
    url: text(s.url),
    topK: int(s.topK, D.topK, 1, 100),
    threshold: num(s.threshold, D.threshold, 0, 1),
    queryChars: int(s.queryChars, D.queryChars, 50, 4000),
    timeoutMs: int(s.timeoutMs, D.timeoutMs, 1000, 60000),
    rerank: { enabled: r.enabled === true, url: text(r.url), model: text(r.model), topN: int(r.topN, D.rerank.topN, 1, 50) },
  };
}

/** 酒馆来源实际用的模型名：没填就用这个来源的常用默认 */
export function effectiveModel(s) {
  const src = TAVERN_SOURCES[s.source] || {};
  if (s.backend === 'custom') return s.model;
  if (src.noModel) return '';
  if (src.fixedModel) return src.model;
  return s.model || src.model || '';
}

/** 设置齐不齐：不齐时返回一句说明，齐了返回空串 */
export function vectorSettingsProblem(s) {
  if (!s.enabled) return '没打开';
  if (s.backend === 'custom') {
    if (!/^https?:\/\//i.test(s.url)) return '没填接口地址（要 http:// 或 https:// 开头）';
    if (!s.model) return '没填模型';
    return '';
  }
  const src = TAVERN_SOURCES[s.source];
  if ((src.fields || []).includes('apiUrl') && !/^https?:\/\//i.test(s.apiUrl)) return `${src.label} 要填地址`;
  if (!src.noModel && !effectiveModel(s)) return '没填模型';
  return '';
}

/** 重排序设置齐不齐（和向量模型分开：重排序没填好时只是不排，向量照常用）。没打开也返回空串 */
export function rerankSettingsProblem(s) {
  if (!s || !s.rerank || !s.rerank.enabled) return '';
  if (!/^https?:\/\//i.test(s.rerank.url)) return '重排序没填地址（要 http:// 或 https:// 开头）';
  if (!s.rerank.model) return '重排序没填模型';
  return '';
}

/** 字符串散列（cyrb53，和酒馆 1.19.1 public/scripts/utils.js 的 getStringHash 同一种算法，53 位以内的整数），给每条文字一个数当标识 */
export function stringHash(s) {
  const t = String(s);
  let h1 = 0xdeadbeef; let h2 = 0x41c6ce57;
  for (let i = 0; i < t.length; i++) {
    const ch = t.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const clip = (s, n = ITEM_MAX) => (s.length > n ? s.slice(0, n) : s);
/** 对象的简要内容拼成一行字：「字段：值；字段：值」，嵌套的写成 JSON */
function flat(data) {
  if (!isObj(data)) return str(data);
  return Object.entries(data).map(([k, v]) => {
    const t = isObj(v) || Array.isArray(v) ? JSON.stringify(v) : str(v);
    return t ? `${k}：${t}` : '';
  }).filter(Boolean).join('；');
}

/**
 * 仓库里要向量化的条目。report 可选，接收对象覆盖计数。
 * @returns {{ hash: number, text: string, kind: 'summary'|'digest'|'event'|'object', ref: string, collection?: string }[]}
 *   ref：摘要是摘要编号（f00042），其余是对象的键
 */
export function vectorItems({ store, config, variables, expanded = false, report }) {
  const out = [];
  const counts = {objects:0, eligible:0, excluded:0, segments:0};
  const seen = new Set();
  if (!isObj(store) || !isObj(config)) return out;
  const push = (kind, ref, body, collection, meta = {}) => {
    let rest = String(body || '').replace(/\s+/g, ' ').trim();
    const prefix = expanded && meta.prefix ? clip(meta.prefix,120) + '｜' : '';
    for (let part=0; rest; part++) {
      const lead = part ? prefix : '';
      let n = ITEM_MAX - lead.length;
      if (/[\uD800-\uDBFF]/.test(rest[n-1] || '')) n--;
      const t = lead + rest.slice(0,n);
      const hash = stringHash(`${kind}|${collection || ''}|${ref}|${t}`);
      if (!seen.has(hash)) {
        seen.add(hash);
        out.push({hash,text:t,kind,ref,...(collection ? {collection}:{}),
          ...(expanded ? {part,field:meta.field,floor:meta.floor} : {})});
      }
      if (!expanded) break;
      rest = rest.slice(n);
    }
  };
  const nc = config.notes;
  // 一旦作者列出字段，普通模式也只取原有材料与这份清单的交集。
  // 按字段拆段时只在明确选中名称的情况下重复标题，索引定位仍用本地元数据。
  function selected(kind,col,key,snap,data,defaults) {
    if (!col?.vectorFields) return false;
    const title = col.vectorFields.includes(col.nameField) ? str(data[col.nameField]) : '';
    const fields=col.vectorFields.filter(f=>Object.hasOwn(data,f) && (expanded || defaults.includes(f)));
    if (!expanded) {
      push(kind,key,flat(Object.fromEntries(fields.map(f=>[f,data[f]]))),kind==='object'?col.id:undefined);
      return true;
    }
    const others=fields.filter(f=>f!==col.nameField);
    const start=out.length;
    for (const field of others) {
      const line=flat({[field]:data[field]});
      if (!line) continue;
      const lead=title ? title+'｜' : '';
      push(kind,key,lead+line,kind==='object'?col.id:undefined,{field,floor:snap.floor,prefix:lead+field});
    }
    if (out.length===start && title) push(kind,key,title,kind==='object'?col.id:undefined,{floor:snap.floor,field:col.nameField});
    return true;
  }
  const sums = isObj(store.notes) && Array.isArray(store.notes.summaries) ? store.notes.summaries : [];
  if (nc) for (const s of sums) if (isObj(s) && s.id && str(s.text))
    push('summary',s.id,`第 ${s.floor} 层｜${s.text}`+(expanded && Array.isArray(s.uids) ? '｜'+s.uids.join('、') : ''),undefined,{floor:s.floor});
  const entries = id => Object.entries((isObj(store.objects) && store.objects[id]) || {}).map(([key, e]) => ({ key, e, snap: latestOf(e) })).filter(x => x.snap && isObj(x.snap.data));
  if (nc) {
    for (const { key, snap } of entries(nc.digest)) {
      const col=config.collections.find(c=>c.id===nc.digest);
      if (col?.vectorScope==='off') continue;
      const d = stripHidden(col, snap.data, key);
      if (selected('digest',col,key,snap,d,['名称','时间范围','关键词','内容'])) continue;
      push('digest',key,[str(d.名称)||key,str(d.时间范围),list(d.关键词).join('、'),str(d.内容)].filter(Boolean).join('｜'),undefined,{floor:snap.floor,prefix:d.名称});
    }
    for (const { key, snap } of entries(nc.event)) {
      const col=config.collections.find(c=>c.id===nc.event);
      if (col?.vectorScope==='off') continue;
      const d = stripHidden(col,snap.data,key);
      if (selected('event',col,key,snap,d,['名称','别称','起因','经过','结果','影响'])) continue;
      const more=expanded ? [str(d.时间范围),list(d.关键对象).join('、'),list(d.关联对象).join('、')] : [];
      push('event',key,[str(d.名称)||key,list(d.别称).length ? `又叫：${list(d.别称).join('、')}` : '',...more,
        str(d.起因),str(d.经过),str(d.结果),str(d.影响)].filter(Boolean).join('｜'),undefined,{floor:snap.floor,prefix:d.名称});
    }
  }
  const noteIds = new Set(nc ? [nc.digest, nc.event] : []);
  for (const col of Array.isArray(config.collections) ? config.collections : []) {
    if (col.inbox || noteIds.has(col.id)) continue;
    const all = entries(col.id);
    const live = getPath(variables || {},col.path);
    const liveNames = new Set(all.filter(x=>LIVE.has(x.snap.reason)).map(x=>x.e.name));
    if (col.nameField && isObj(live)) for (const x of Object.values(live)) {
      if (x?.[col.nameField]) liveNames.add(x[col.nameField]);
    }
    for (const { key, e, snap } of all) {
      counts.objects++;
      const active = LIVE.has(snap.reason) || (isObj(live) && Object.hasOwn(live,key) && !isStub(store,col,key));
      const open = expanded && col.id===nc?.open;
      if (col.vectorScope === 'off' || (active && !(expanded && (col.vectorScope === 'all' || (open && !col.vectorScope)))) ||
          snap.reason === 'renamed' || (snap.reason === 'removed' && liveNames.has(e.name))) continue;
      const data = stripHidden(col, snap.data, key);
      const pub = str(data.公开名号);
      const brief = {};
      const fields = open ?
        ['起因','进度','关键点','关键对象','活跃'] : briefFieldsOf(col,data,key);
      const start = out.length;
      if (selected('object',col,key,snap,data,[...fields,col.nameField,...(col.aliasFields || []),'公开名号'])) {
        if (out.length > start) counts.eligible++;
        continue;
      }
      for (const f of fields) if (Object.hasOwn(data,f)) brief[f] = data[f];
      const visible = visibleNames(col,key,e.name || key,list(e.aliases));
      const head = [visible.name, ...visible.aliases].filter((x, i, a) => a.indexOf(x) === i).join('、');
      const title = [head, pub && pub !== e.name ? `公开名号：${pub}` : ''].filter(Boolean).join('｜');
      push('object',key,[title,flat(brief)].filter(Boolean).join('｜'),col.id,{floor:snap.floor,prefix:head});
      if (out.length > start) counts.eligible++;
    }
  }
  counts.excluded = counts.objects - counts.eligible;
  counts.segments = out.length;
  if (report) Object.assign(report,counts);
  return out;
}

/**
 * 拿来找相近内容的那段文字：最后一条消息（通常是玩家刚发的）放前面，剩下的名额给上一条（取它的结尾）。
 * messages = 最近几条消息的正文（已经去掉思维链、变量更新块），旧的在前
 */
export function vectorQueryText(messages, maxChars = VECTOR_DEFAULTS.queryChars) {
  const arr = (Array.isArray(messages) ? messages : []).map(m => String(m || '').trim()).filter(Boolean);
  if (!arr.length) return '';
  const lastMsg = arr[arr.length - 1];
  if (lastMsg.length >= maxChars) return lastMsg.slice(0, maxChars);
  const prev = arr.length > 1 ? arr[arr.length - 2] : '';
  const room = maxChars - lastMsg.length - 1;
  return room > 20 && prev ? `${lastMsg}\n${prev.slice(-room)}` : lastMsg;
}

/** 增量：哪些要新算（库里没有），哪些要删（库里有、仓库里已经没有了） */
export function diffIndex(items, savedHashes) {
  const saved = new Set((Array.isArray(savedHashes) ? savedHashes : []).map(Number));
  const want = new Set(items.map(i => i.hash));
  return { insert: items.filter(i => !saved.has(i.hash)), remove: [...saved].filter(h => !want.has(h)) };
}

/** 余弦相似度 */
export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na) / Math.sqrt(nb) : 0;
}

/** 在一堆 { hash, vector } 里按相似度找前 topK 条（低于 threshold 的不要），给出散列，最像的在前 */
export function rankByVector(query, rows, topK, threshold) {
  return rows.map(r => ({ hash: r.hash, score: cosine(query, r.vector) }))
    .filter(x => x.score >= threshold).sort((a, b) => b.score - a.score).slice(0, topK);
}

/**
 * 找回来的散列 → 分好类的结果（顺序保持「最像的在前」）。认不出的散列（库里有、仓库里已经没了）丢掉。
 * @returns {{ summaries: string[], digests: string[], events: string[], objects: {collection, key}[], total: number }}
 */
export function semanticPicks(hashes, items) {
  const by = new Map(items.map(i => [i.hash, i]));
  const out = { summaries: [], digests: [], events: [], objects: [], total: 0 };
  const seen = new Set();
  for (const h of Array.isArray(hashes) ? hashes : []) {
    const it = by.get(Number(h));
    if (!it) continue;
    const id = JSON.stringify([it.kind,it.collection,it.ref]);
    if (seen.has(id)) continue;
    seen.add(id);
    out.total++;
    if (it.kind === 'summary') out.summaries.push(it.ref);
    else if (it.kind === 'digest') out.digests.push(it.ref);
    else if (it.kind === 'event') out.events.push(it.ref);
    else out.objects.push({ collection: it.collection, key: it.ref });
  }
  return out;
}

export const EMPTY_SEMANTIC = Object.freeze({ summaries: [], digests: [], events: [], objects: [], total: 0 });
