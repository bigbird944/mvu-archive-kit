import { appendBatch, checkData, edition, emptyLedger, projectKnowledge } from '../core/knowledge.mjs';
import { same } from '../core/history.mjs';
import { messageSig } from '../core/reply.mjs';
import { stringHash } from '../core/vector.mjs';
import { floorTarget } from './confirmed.mjs';

const key = 'mvk_knowledge';
const marker = 'mvk_knowledge_id';

// 只在首次实际保存新候选时分配，旧记录沿用原来的路径，预览和失败不留标记。
function markReply(row) {
  const slot = row.swipe_id ?? 0, info = row.swipe_info?.[slot];
  if (!Array.isArray(row.swipe_info) || info?.extra?.[marker]) return;
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw Error('候选信息不完整');
  if (messageSig(info) !== messageSig(row) ||
      [info.extra,row.extra].some(x=>x != null && (typeof x !== 'object' || Array.isArray(x))))
    throw Error('候选信息无法核对');
  const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  const previous = [info,row].map(x=>[x,x.extra,has(x,'extra')]);
  for (const [x,extra] of previous) x.extra = {...extra,[marker]:token};
  return () => {
    for (const [x,extra,existed] of previous) if (x.extra?.[marker] === token) {
      if (existed) x.extra = extra;
      else delete x.extra;
    }
  };
}
const extensions = c => c.characters?.[c.characterId]?.data?.extensions;
const has = (obj,k) => Object.hasOwn(obj || {},k);
const hash = value => stringHash(JSON.stringify(value));
const changed = () => Error('聊天、候选、变量或核对版本已变化，请重新读取');

export function protectedChat(c) {
  return has(extensions(c),'mvk_history') || has(c.chatMetadata,key) || !!c.chat?.some(m => has(m,key));
}

// 只沿当前对话的有效前缀重放。相同楼号、相同文字、甚至相同日期的不同候选不共用记录。
function load(c,config,meta = c.chatMetadata?.[key],readOnly = false) {
  const chat = c.getCurrentChatId?.();
  if (!chat || c.groupId || !c.chat?.length || !c.chatMetadata || !config) throw Error('聊天或资料库尚未就绪');
  if (has(c.chatMetadata,key) && (!meta?.pin || meta.schema !== 1 || !Array.isArray(meta.run) ||
      meta.run.length !== 4 || !meta.run.every(Number.isSafeInteger))) throw Error('本局史料版本记录损坏');
  if (!meta && c.chat.some(m=>has(m,key))) throw Error('缺少本局史料版本记录');
  const {identity,entries} = edition(extensions(c)?.mvk_history,meta?.pin);
  const ledger = emptyLedger();
  let path = hash([identity,meta?.run]), parent, receipts;
  for (const [floor,row] of c.chat.entries()) {
    const sig = messageSig(row), swipe = row.swipe_id ?? 0;
    // 酒馆生成新候选时先移到末尾空槽。仅供取材，既不重放旧候选，也不允许写入。
    if (readOnly && floor > 0 && floor === c.chat.length-1 && !row.is_user && !row.is_system &&
        Array.isArray(row.swipes) && swipe > 0 && swipe === row.swipes.length) {
      path = 'pending-' + hash([path,floor,swipe,sig]);
      break;
    }
    if (!Number.isSafeInteger(swipe) || swipe < 0 || typeof row.mes !== 'string' ||
        (Array.isArray(row.swipes) && swipe >= row.swipes.length)) throw Error('候选回复尚未就绪');
    const text = String(row.mes ?? '').replace(/\n\n<StatusPlaceHolderImpl\/>$/, '');
    // 候选槽会随删除前一候选而改变。有唯一、能交叉核对的标识时跟随该回复。
    const info = row.swipe_info;
    const stable = sig && Array.isArray(info) && messageSig(info[swipe]) === sig &&
      !info.some((x,i)=>i !== swipe && messageSig(x) === sig);
    const token = info?.[swipe]?.extra?.[marker];
    if (Array.isArray(info) && has(row,key) && !info[swipe]) throw Error('候选信息不完整');
    if (token != null && (typeof token !== 'string' || !/^\d+(?:-\d+){3}$/.test(token) ||
        !Array.isArray(info) || messageSig(info[swipe]) !== sig ||
        info.some((x,i)=>i !== swipe && x?.extra?.[marker] === token)))
      throw Error('候选标记重复或损坏，无法核对逐人资料');
    const reply = hash([sig,token ?? (stable ? null : swipe),text]);
    parent = reply + '-' + hash([path,floor]);
    const all = row[key];
    if (has(row,key) && (!all || typeof all !== 'object' || Array.isArray(all) || !Object.keys(all).length ||
        Object.entries(all).some(([k,v])=>!/^\d+-\d+$/.test(k) || !Array.isArray(v) || !v.length)))
      throw Error('楼层记录损坏');
    if (all && !token && Array.isArray(info)) {
      // 旧记录没有标记，出现相同日期时不能把原先唯一的记录借给任一候选。
      const prior = value => Object.keys(all).some(k=>k.startsWith(hash([sig,value,text])+'-'));
      if ((!stable && (prior(null) || info.some((_,i)=>prior(i)))) ||
          (stable && prior(null) && info.some((_,i)=>prior(i))))
        throw Error('旧候选资料的归属不明确，请先核对原聊天');
    }
    if (all && !has(all,parent) && Object.keys(all).some(k=>k.startsWith(reply+'-')))
      throw Error('前面的楼层或候选已变化，后续记录待核对');
    receipts = has(all,parent) ? all[parent] : [];
    for (const b of receipts) {
      if (!sig || !appendBatch(ledger,b,floor,config,entries,{replay:true})) throw Error('候选记录无法核对');
    }
    path = hash([parent,receipts]);
  }
  return {chat,config,ledger,entries,identity,meta,path,parent,receipts};
}

export function createKnowledge(host, invalidate) {
  let epoch = 0, focus = null, saving = false;
  const active = () => !!host.context && protectedChat(host.context());
  function reset() {
    epoch++;
    focus = null;
    invalidate();
  }
  function current(readOnly = false) {
    if (saving) throw Error('本局资料正在保存');
    if (host.disposed?.() || !active()) throw Error('未启用随卡史料');
    // 损坏的旧仓库不能当成空档继续写入。
    if (host.readSnapshotStore && !host.readSnapshotStore()) throw Error('存档尚未就绪');
    return load(host.context(),host.getConfig(),undefined,readOnly);
  }
  function snapshot() {
    const {chat,path,config,ledger,entries} = current(true);
    if (focus && (focus.chat !== chat || focus.path !== path)) throw changed();
    const view = focus || ledger.batches.at(-1)?.batch;
    const result = projectKnowledge(config,ledger,view?.observer,view?.time,entries);
    const initial = epoch, previousConfig = structuredClone(config);
    let expired = false;
    result.valid = () => {
      try {
        if (!expired && initial === epoch) {
          const now = current(true);
          if (chat === now.chat && path === now.path && same(previousConfig,now.config)) return true;
        }
      } catch { /* 已不可读 */ }
      expired = true;
      return false;
    };
    return result;
  }

  // 审核只接收副本。普通 MVU 的 review-passed 通知不代表本局账本已经提交。
  function review(stage, details) {
    const id = host.reviewId?.();
    if (['variables','confirmed','replay'].includes(stage)) current();
    if (typeof id !== 'string' || !id || !host.reviewUpdate) throw Error('缺少卡端核对脚本');
    host.reviewUpdate(structuredClone({id,stage,...details}));
  }

  function begin({mode = 'reply'} = {}) {
    if (!['reply','manual'].includes(mode)) throw Error('未知写入方式');
    const base = current(), target = floorTarget(host.context);
    const c = host.context(), row = c.chat.at(-1);
    if (!target || !messageSig(row)) throw Error('缺少可核对的回复标识');
    const {floor} = target, initial = epoch, stat = target.read();
    const {identity,entries,config,meta,ledger,chat} = base;
    const info = {chat,floor,swipe:row.swipe_id ?? 0,identity,mode};
    const original = structuredClone({config,meta,review:host.reviewId?.()});
    function verify() {
      if (initial !== epoch || !target.valid() || !same(stat,target.read())) throw changed();
      const now = current();
      if (now.path !== base.path || !same(original,{config:now.config,meta:now.meta,review:host.reviewId?.()})) throw changed();
    }
    review('access',info);
    verify();
    function prepare(input,stage,seed) {
      verify();
      if (row.is_user || row.is_system) throw Error('只能确认当前有效回复');
      const batch = structuredClone(input), draft = structuredClone(ledger);
      if (seed !== undefined) {
        checkData(seed);
        if (meta && !same(meta.seed,seed)) throw Error('不能重写本局开局记录');
      }
      const added = appendBatch(draft,batch,floor,config,entries);
      // 先试建材料，格式异常时不落盘。
      projectKnowledge(config,draft,batch.observer,batch.time,entries);
      review(stage,{...info,batch,seed:meta?.seed ?? seed,after:stat,ledger});
      verify();
      return added ? batch : null;
    }
    return Object.freeze({
      ...structuredClone(info),
      read() { verify(); return structuredClone({seed:meta?.seed, ...ledger}); },
      source(id) {
        verify();
        return entries.has(id) ? {status:'hit',entry:structuredClone(entries.get(id))} : {status:'miss'};
      },
      inspect(observer,time) {
        verify();
        const {variables,store,pages} = projectKnowledge(config,ledger,observer,time,entries);
        return {variables,store,pages};
      },
      focus(observer,time) {
        verify();
        projectKnowledge(config,ledger,observer,time,entries);
        reset();
        focus = {chat,path:base.path,observer,time};
      },
      // 需由已核对的卡端主动结束临时查阅，之后跟随当前分支最后一次确认的视角。
      follow() {
        verify();
        reset();
      },
      preview(batch,seed) { return prepare(batch,'preview',seed) ? 'ready' : 'duplicate'; },
      async commit(input, seed) {
        const batch = prepare(input,mode === 'manual' ? 'manual' : 'commit',seed);
        if (!batch) return {status:'duplicate'};
        if (typeof c.saveChat !== 'function') throw Error('无法保存聊天');
        const old = row[key], metadata = c.chatMetadata;
        const next = meta || {schema:1,pin:identity,run:Array.from(crypto.getRandomValues(new Uint32Array(4))),seed:structuredClone(seed ?? null)};
        let copy, undo;
        saving = true;
        try {
          if (!base.receipts.length) undo = markReply(row);
          const parent = load(c,config,next).parent;
          copy = {...old,[parent]:[...base.receipts,batch]};
          reset();
          metadata[key] = next;
          row[key] = copy;
          if (await c.saveChat() === false) throw Error('宿主未保存本局资料');
        } catch (error) {
          undo?.();
          if (copy && row[key] === copy) {
            if (old === undefined) delete row[key];
            else row[key] = old;
          }
          if (!meta && metadata[key] === next) delete metadata[key];
          throw error;
        } finally {
          saving = false;
        }
        if (!target.valid() || !same(stat,target.read()) || row[key] !== copy || host.context().chatMetadata[key] !== next)
          throw Error('保存期间聊天已变化，请重开核对原回复');
        const saved = current().ledger.batches.at(-1);
        if (saved?.floor !== floor || !same(saved.batch,batch)) throw Error('写入后无法核对原记录');
        return {status:'saved',floor};
      },
    });
  }
  const api = Object.freeze({
    schema:1,
    begin,
    visible() {
      try {
        const {variables,pages} = snapshot();
        return {status:'ok',variables,pages};
      } catch (e) { return {status:'unavailable',reason:e.message}; }
    },
  });
  return {active,reset,snapshot,review,api};
}
