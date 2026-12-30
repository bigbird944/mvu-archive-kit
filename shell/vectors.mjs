// MVU 变量库管理插件 · 向量化的外壳（v0.8 第 12 条，规格书 §9.30）
// 两种做法（控制台「通用 · 向量化」里选）：
//   tavern —— 用酒馆自带的向量接口（POST /api/vector/insert、list、delete、query、purge）。向量由酒馆服务器去算、存在
//             酒馆的 data/<用户>/vectors/<来源>/<集合>/<模型> 里；接口密钥用酒馆自己存的（在酒馆的 API 连接页里填），插件碰不到。
//   custom —— 自己填一个 OpenAI 兼容的 /embeddings 地址，浏览器直接发请求；向量存在这个浏览器的 IndexedDB 里。
//             密钥只存在这个浏览器的 localStorage（KEY_STORAGE），不进扩展设置、角色卡、仓库、导出和日志。
// 重排序（可选）：找回来的几条再交给一个 /rerank 接口（Jina、Cohere、硅基流动这一类的格式）重新排一遍，只留前 topN 条。
//             密钥同样只在 localStorage（RERANK_KEY_STORAGE）。
// 每段聊天一个向量集合（集合名按聊天文件名算），分支聊天各算各的，回退掉的条目下次同步时删掉。
// 报错里出现密钥时换成 ***。
import { normalizeVectorSettings, vectorSettingsProblem, rerankSettingsProblem, effectiveModel, vectorItems, diffIndex, rankByVector, semanticPicks, stringHash, TAVERN_SOURCES, EMPTY_SEMANTIC } from '../core/vector.mjs';

export const KEY_STORAGE = 'mvk_vector_api_key';
export const RERANK_KEY_STORAGE = 'mvk_rerank_api_key';
const BATCH = 32;

const scrub = (msg, keys) => keys.filter(Boolean).reduce((s, k) => s.split(k).join('***'), String(msg));
const errText = e => (e && e.message ? e.message : String(e));
const trimSlash = u => String(u || '').replace(/\/+$/, '');

/** 聊天文件名 → 向量集合名 */
export const collectionIdOf = chatId => (chatId ? `mvk_${stringHash(String(chatId))}` : '');

/** 浏览器里存向量的地方（custom 用）。测试时换成 memoryRows() */
export function indexedDbRows(idb = globalThis.indexedDB) {
  const open = () => new Promise((resolve, reject) => {
    if (!idb) { reject(new Error('这个浏览器没有 IndexedDB，不能用「自己填写」的做法')); return; }
    const req = idb.open('mvk_vectors', 1);
    req.onupgradeneeded = () => { const os = req.result.createObjectStore('rows', { keyPath: 'id' }); os.createIndex('col', 'col'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打不开 IndexedDB'));
  });
  let dbp = null;
  const db = () => (dbp ||= open().catch(e => { dbp = null; throw e; }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('rows', mode);
      const os = t.objectStore('rows');
      let out;
      Promise.resolve(fn(os, v => { out = v; })).catch(reject);
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error || new Error('IndexedDB 出错'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 中止'));
    });
  };
  const all = col => tx('readonly', (os, done) => { const r = os.index('col').getAll(col); r.onsuccess = () => done(r.result || []); });
  return {
    all,
    async hashes(col) { return (await all(col)).map(r => r.hash); },
    put: (col, rows) => tx('readwrite', os => { for (const r of rows) os.put({ id: `${col}|${r.hash}`, col, hash: r.hash, vector: r.vector }); }),
    remove: (col, hashes) => tx('readwrite', os => { for (const h of hashes) os.delete(`${col}|${h}`); }),
    async purge(prefix) {
      return tx('readwrite', os => { const r = os.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return; if (String(c.value.col).startsWith(prefix)) c.delete(); c.continue(); }; });
    },
  };
}

/** 测试用：放在内存里的同一套接口 */
export function memoryRows() {
  const m = new Map();
  return {
    m,
    async all(col) { return [...m.values()].filter(r => r.col === col); },
    async hashes(col) { return [...m.values()].filter(r => r.col === col).map(r => r.hash); },
    async put(col, rows) { for (const r of rows) m.set(`${col}|${r.hash}`, { col, hash: r.hash, vector: r.vector }); },
    async remove(col, hashes) { for (const h of hashes) m.delete(`${col}|${h}`); },
    async purge(prefix) { for (const [k, r] of m) if (String(r.col).startsWith(prefix)) m.delete(k); },
  };
}

/**
 * @param deps {
 *   ctx(): SillyTavern.getContext()（要 getRequestHeaders、getCurrentChatId）
 *   getSettings(): 扩展设置里的 vector（normalize 之前的）
 *   storage: localStorage 一类（存密钥）
 *   fetchImpl?: 发请求用（默认 fetch）
 *   rows?: 浏览器里存向量的地方（默认 IndexedDB）
 *   log?(level, message)
 * }
 */
export function createVectorService(deps) {
  const settings = () => normalizeVectorSettings(deps.getSettings());
  const doFetch = (...a) => (deps.fetchImpl || globalThis.fetch)(...a);
  const rows = deps.rows || indexedDbRows();
  const readKey = name => { try { return String((deps.storage && deps.storage.getItem(name)) || ''); } catch { return ''; } };
  const keys = () => [readKey(KEY_STORAGE), readKey(RERANK_KEY_STORAGE)];
  const state = { indexed: 0, total: 0, lastSync: null, lastQuery: null, error: '', syncing: false };
  let lastLogged = '';
  const fail = (where, e) => {
    const msg = scrub(`${where}：${errText(e)}`, keys());
    state.error = msg;
    if (msg !== lastLogged && deps.log) deps.log('warn', `向量化 · ${msg}`);
    lastLogged = msg;
    return msg;
  };
  const log = (level, msg) => { if (deps.log) deps.log(level, `向量化 · ${msg}`); };

  const tavernBody = (s, extra) => {
    const src = TAVERN_SOURCES[s.source] || {};
    const body = { source: s.source, model: effectiveModel(s), ...extra };
    if ((src.fields || []).includes('apiUrl')) body.apiUrl = s.apiUrl;
    if (s.source === 'siliconflow') body.siliconflow_endpoint = s.siliconflowEndpoint === 'intl' ? '' : 'cn';
    if (s.source === 'workers_ai') body.workers_ai_account_id = s.workersAccountId;
    return body;
  };
  const tavern = async (path, body, signal) => {
    const c = deps.ctx();
    const headers = c && typeof c.getRequestHeaders === 'function' ? c.getRequestHeaders() : { 'Content-Type': 'application/json' };
    const r = await doFetch(`/api/vector/${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!r.ok) {
      let detail = '';
      try { detail = (await r.text()).slice(0, 200); } catch { /* 读不到就算了 */ }
      throw new Error(`酒馆的向量接口 ${path} 返回 ${r.status}${detail ? `（${detail}）` : ''}。多半是这个来源的密钥没在酒馆里填、模型名不对，或酒馆连不上它`);
    }
    const t = await r.text();
    try { return t ? JSON.parse(t) : null; } catch { return t; }
  };
  /** custom：一批文字换成向量 */
  const embed = async (s, texts, signal) => {
    const key = readKey(KEY_STORAGE);
    let r;
    try {
      r = await doFetch(`${trimSlash(s.url)}/embeddings`, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ model: s.model, input: texts }),
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error(`连不上 ${trimSlash(s.url)}/embeddings（${errText(e)}）。地址没错的话，多半是这个接口不允许网页直接访问（跨域），可以改用「酒馆自带的向量接口」`);
    }
    if (!r.ok) throw new Error(`/embeddings 返回 ${r.status}：${(await r.text().catch(() => '')).slice(0, 200)}`);
    const j = await r.json();
    const data = Array.isArray(j && j.data) ? j.data.slice().sort((a, b) => (a?.index ?? 0) - (b?.index ?? 0)) : [];
    const numbered = data.some(d => d?.index !== undefined);
    if (data.length !== texts.length || data.some((d,i) =>
      (numbered && d?.index !== i) || !Array.isArray(d?.embedding) ||
      !d.embedding.length || d.embedding.length !== data[0].embedding.length ||
      !d.embedding.every(Number.isFinite) || !d.embedding.some(x => x !== 0) ||
      !Number.isFinite(d.embedding.reduce((n,x)=>n+x*x,0)) || !d.embedding.some(x=>x*x>0)))
      throw new Error('/embeddings 返回无效向量，请检查序号、数值及维度');
    return data.map(d => d.embedding);
  };
  const customCol = (s, col) => `${col}|${stringHash(trimSlash(s.url))}|${s.model}`;

  /** 找回来的候选再按重排序接口排一遍。没开、没填好、候选不到 2 条就原样（force = 试一下时不看候选条数） */
  const rerank = async (s, query, cands, signal, force = false) => {
    if (!s.rerank.enabled || rerankSettingsProblem(s) || (!force && cands.length < 2)) return cands;
    const key = readKey(RERANK_KEY_STORAGE);
    const url = /\/rerank\/?$/i.test(s.rerank.url) ? s.rerank.url : `${trimSlash(s.rerank.url)}/rerank`;
    const r = await doFetch(url, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: s.rerank.model, query, documents: cands.map(c => c.text), top_n: s.rerank.topN }),
    });
    if (!r.ok) throw new Error(`重排序返回 ${r.status}：${(await r.text().catch(() => '')).slice(0, 200)}`);
    const j = await r.json();
    const res = Array.isArray(j && j.results) ? j.results : Array.isArray(j && j.data) ? j.data : null;
    if (!res?.length || new Set(res.map(x=>x?.index)).size !== res.length ||
        res.some(x => !Number.isInteger(x?.index) || x.index < 0 || x.index >= cands.length))
      throw new Error('重排序返回的序号无效');
    return res.slice().sort((a, b) => (b.relevance_score ?? b.score ?? 0) - (a.relevance_score ?? a.score ?? 0))
      .map(x => cands[x.index]).filter(Boolean).slice(0, s.rerank.topN);
  };

  // 每次网络操作单独计时。即便对方没有响应中止信号，也要释放同步队列。
  async function timed(run) {
    const ac = new AbortController();
    let timer;
    try {
      return await Promise.race([run(ac.signal), new Promise((_,reject) => {
        timer = setTimeout(() => {
          reject(new Error('向量同步超时，请检查接口后重试'));
          ac.abort();
        }, deps.syncTimeoutMs ?? 60000);
      })]);
    } finally { clearTimeout(timer); }
  }
  const pending = new Map();
  let running = false;
  let confirmed = new Set();
  let indexSettings = '';
  /** 把仓库里的条目和向量库对齐：新的算向量放进去，没了的删掉。同一时间只跑一个，跑的时候又要同步就跑完再来一遍 */
  function sync(job) {
    const queued = pending.get(job.chatId);
    if (queued) {
      queued.job = {...job,rebuild:!!(job.rebuild || queued.job.rebuild)};
      queued.settings = settings();
      return queued.done;
    }
    const entry = { job,settings:settings() };
    entry.done = new Promise(resolve=>{entry.finish=resolve;});
    pending.set(job.chatId,entry);
    if (!running) drain();
    return entry.done;
  }
  async function drain() {
    running = true;
    try {
      while (pending.size) {
        const [id,entry] = pending.entries().next().value;
        pending.delete(id);
        try { entry.finish(await syncOnce(entry.job,entry.settings)); }
        catch (e) { fail('向量材料准备失败',e); entry.finish(null); }
      }
    } finally { running=false; state.syncing=false; }
  }
  async function syncOnce({ store, config, chatId, variables, rebuild = false, valid },s) {
    const stamp = JSON.stringify(s);
    const current = () => (!valid || valid()) && JSON.stringify(settings())===stamp;
    if (vectorSettingsProblem(s) || !current()) return null;
    const col = collectionIdOf(chatId);
    if (!col) return null;
    state.syncing = true;
    const report = {};
    const items = vectorItems({store, config, variables, expanded:s.expanded, report});
    state.coverage = report;
    state.indexed = 0;
    indexSettings = stamp;
    confirmed = new Set();
    const request = (path,body) => timed(signal => tavern(path,body,signal));
    state.collection = col;
    state.lastSync = null;
    state.total = items.length;
    try {
      if (rebuild) {
        if (s.backend === 'custom') await rows.purge(`${col}|`);
        else await request('purge', {collectionId:col});
      }
      const local = s.backend === 'custom' ? await rows.all(customCol(s,col)) : null;
      if (!current()) return null;
      const saved = local ? local.map(r=>r.hash) : await request('list', tavernBody(s, { collectionId: col }));
      if (!Array.isArray(saved)) throw new Error('向量库未返回有效的索引列表');
      const d = diffIndex(items, saved);
      const stale = new Set(d.remove);
      let dimension = local?.find(r=>!stale.has(r.hash))?.vector?.length;
      confirmed = new Set(saved.map(Number).filter(h=>!stale.has(h)));
      state.indexed = confirmed.size;
      if (!current()) return null;
      if (d.remove.length) {
        if (s.backend === 'custom') await rows.remove(customCol(s, col), d.remove);
        else await request('delete', tavernBody(s, { collectionId: col, hashes: d.remove }));
      }
      for (let i = 0; i < d.insert.length; i += BATCH) {
        if (!current()) return null;
        const part = d.insert.slice(i, i + BATCH);
        if (s.backend === 'custom') {
          const vecs = await timed(signal=>embed(s, part.map(x => x.text),signal));
          if (!current()) return null;
          dimension ??= vecs[0].length;
          if (dimension !== vecs[0].length) throw new Error('向量维度已变化，请重建本聊天的向量');
          await rows.put(customCol(s, col), part.map((x, j) => ({ hash: x.hash, vector: vecs[j] })));
        } else {
          await request('insert', tavernBody(s, { collectionId: col, items: part.map((x, j) => ({ hash: x.hash, text: x.text, index: i + j })) }));
        }
        for (const item of part) confirmed.add(item.hash);
        state.indexed = confirmed.size;
      }
      if (!current()) return null;
      state.indexed = items.length;
      state.lastSync = { at: Date.now(), inserted: d.insert.length, removed: d.remove.length, total: items.length };
      state.error = '';
      lastLogged = '';
      return state.lastSync;
    } catch (e) {
      fail('同步向量库没成功', e);
      return null;
    }
  }

  /**
   * 生成前找一次。超时、出错都不抛，返回空的结果（这一轮就只用关键词）。
   * @returns {{ summaries, digests, events, objects, total, ms, error? }}
   */
  async function query({ store, config, chatId, text, variables }) {
    const s = settings();
    const t0 = Date.now();
    if (vectorSettingsProblem(s) || !text) return { ...EMPTY_SEMANTIC };
    const col = collectionIdOf(chatId);
    if (!col) return { ...EMPTY_SEMANTIC };
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ac && ac.abort(), s.timeoutMs);
    try {
      const items = vectorItems({ store, config, variables, expanded:s.expanded });
      if (!items.length) {
        state.lastQuery = {collection:col,at:Date.now(),ms:0,candidates:0,found:0};
        return { ...EMPTY_SEMANTIC };
      }
      const byHash = new Map(items.map(i => [i.hash, i]));
      let hashes;
      if (s.backend === 'custom') {
        const [qv] = await embed(s, [text], ac && ac.signal);
        const valid = (await rows.all(customCol(s, col))).filter(r=>byHash.has(r.hash));
        if (valid.some(r=>r.vector?.length !== qv.length)) throw new Error('向量维度不匹配，请重建本聊天的向量');
        hashes = rankByVector(qv, valid, s.topK, s.threshold).map(x => x.hash);
      } else {
        const r = await tavern('query', tavernBody(s, { collectionId: col, searchText: text, topK: s.topK, threshold: s.threshold }), ac && ac.signal);
        // metadata 是过了门槛的（按相似度从高到低）；hashes 不看门槛，不用它
        hashes = (r && Array.isArray(r.metadata) ? r.metadata : []).map(m => Number(m.hash));
      }
      let cands = hashes.map(h => byHash.get(h)).filter(Boolean);
      const candidates=cands.length;
      // 重排序出错不连累向量：照向量的顺序用，记一句（超时的话两样一起停，走下面的 catch）
      let reranked = false;
      let rerankError = '';
      if (s.rerank.enabled && !rerankSettingsProblem(s) && cands.length >= 2) {
        try { cands = await rerank(s, text, cands, ac && ac.signal); reranked = true; } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          rerankError = scrub(errText(e), keys());
          log('warn', `重排序没成功，这一轮照向量的顺序用：${rerankError}`);
          cands = cands.slice(0, s.rerank.topN);
        }
      }
      const picks = semanticPicks(cands.map(c => c.hash), items);
      state.lastQuery = { collection:col, at: Date.now(), ms: Date.now() - t0, candidates, found: picks.total,
        hits:cands.map(c=>c.hash), reranked, ...(rerankError ? { rerankError } : {}) };
      return { ...picks, ms: Date.now() - t0 };
    } catch (e) {
      const msg = e && e.name === 'AbortError' ? `等了 ${s.timeoutMs / 1000} 秒还没回来，这一轮只用关键词` : errText(e);
      fail('生成前找相近内容没成功', msg);
      state.lastQuery = { collection:col, at: Date.now(), ms: Date.now() - t0, found: 0, error: state.error };
      return { ...EMPTY_SEMANTIC, ms: Date.now() - t0, error: state.error };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 试一下向量模型：算一条测试文字的向量（custom），或让酒馆在一个临时集合里存一条、找一次、删掉（tavern） */
  async function test() {
    const s = { ...settings(), enabled: true };
    const p = vectorSettingsProblem(s);
    if (p) throw new Error(p);
    try {
      if (s.backend === 'custom') {
        const [v] = await embed(s, ['连接测试']);
        return `通了：向量有 ${v.length} 维。`;
      }
      const col = `mvk_test_${Date.now()}`;
      await tavern('insert', tavernBody(s, { collectionId: col, items: [{ hash: 1, text: '南门守卫在城门口拦住了旅人', index: 0 }] }));
      const r = await tavern('query', tavernBody(s, { collectionId: col, searchText: '守门卫', topK: 1, threshold: 0 }));
      await tavern('purge', { collectionId: col }).catch(() => null);
      const ok = r && Array.isArray(r.hashes) && r.hashes.length === 1;
      return ok ? '通了：酒馆算出了向量、也找得回来。' : '请求发出去了，但没找回测试的那一条，请看酒馆后台的输出。';
    } catch (e) {
      throw new Error(scrub(errText(e), keys()));
    }
  }

  /** 试一下重排序模型（和向量模型分开试；没打开也能试） */
  async function testRerank() {
    const base = settings();
    const s = { ...base, rerank: { ...base.rerank, enabled: true } };
    const p = rerankSettingsProblem(s);
    if (p) throw new Error(p);
    try {
      const out = await rerank(s, '守门卫', [{ text: '今天的晚饭是红烧肉' }, { text: '南门守卫在城门口拦住了旅人' }], undefined, true);
      return out.length ? `通了：排第一的是「${out[0].text}」。` : '请求通了，但没返回结果。';
    } catch (e) {
      throw new Error(scrub(errText(e), keys()));
    }
  }

  /** 清掉这段聊天的向量（换了模型、怀疑库坏了时用），再从头同步一遍 */
  async function rebuild(job) {
    if (!job.chatId) throw new Error('没有打开聊天');
    return sync({...job,rebuild:true});
  }

  return {
    settings,
    inspect(input) {
      if (!input) return [];
      const s=settings();
      const ready = collectionIdOf(input.chatId)===state.collection && indexSettings===JSON.stringify(s);
      const hits=new Set(ready && state.lastQuery?.collection===state.collection ? state.lastQuery?.hits : []);
      return vectorItems({...input,expanded:s.expanded}).map(i=>({...i,
        hit:hits.has(i.hash),
        indexed:ready ? confirmed.has(i.hash) : null}));
    },
    problem: () => vectorSettingsProblem(settings()),
    rerankProblem: () => rerankSettingsProblem(settings()),
    status: () => ({ ...state }),
    hasKey: name => !!readKey(name),
    setKey(name, key) {
      if (name !== KEY_STORAGE && name !== RERANK_KEY_STORAGE) return false;
      try { if (key) deps.storage.setItem(name, String(key)); else deps.storage.removeItem(name); return true; } catch { return false; }
    },
    sync, query, test, testRerank, rebuild,
  };
}
