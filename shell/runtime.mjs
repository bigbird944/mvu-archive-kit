// MVU 变量库管理插件 · 外壳的运行部分（v0.4，第三步）
// 指令解析完 → 读回。变量更新结束 → 等楼层写回并核对 → 存档、移出。生成前 → 按需召回。
// 删楼、换 swipe → 回退。这里不直接碰酒馆：取配置、读写仓库、取楼层号、放提示词都由外面传进来（host），所以可以离线测试。
//
// 为什么放在扩展里运行，而不是打包成脚本注入到卡里（规格书 §9.8 原来的设想）：
//   MVU 的事件是通过酒馆自己的事件通道发的（酒馆助手 4.13.0 的 eventEmit 就是调酒馆的 eventSource.emit），
//   扩展直接就能收到，处理函数拿到的变量和 MVU 手里的是同一个对象，改它就是改结果。
//   这样卡里不用多一段脚本，逻辑跟着插件更新，也少一个没验证过的环节。代价：别人拿到卡但没装插件时不会存档（本来也看不了存档）。
//
// 任何一步出错都只记日志、不往外抛：存档功能坏了不能连累 MVU 更新变量。
//
// 依据（只读了源码和类型声明，未在真实酒馆里验证）：
//   - 酒馆助手 4.13.0 @types/iframe/exported.mvu.d.ts：COMMAND_PARSED(variables, commands, message_content)、
//     VARIABLE_UPDATE_ENDED(variables, variables_before_update)；variables 是 { stat_data, ... }；commands[i].args[0] 是路径。
//   - SillyTavern 1.18.0：eventSource.emit 按注册顺序逐个等处理函数做完。

import { createKnowledge } from './knowledge.mjs';
import { knowledgePrompt, replaceKnowledgeBlocks } from '../core/knowledge-prompt.mjs';
import {stringHash} from '../core/vector.mjs';
import {floorTarget, commitGate, policy} from './confirmed.mjs';
import {same,stateAt} from '../core/history.mjs';
import {replayStats} from '../core/replay.mjs';
import * as core from '../core/core.mjs';
import { commandTarget } from '../core/uid.mjs';
import { prepareUpdate, UPDATE_CONTRACT } from '../core/update.mjs';
import { repairNotes, collectNotes, insertSummaries, buildNotesBlock, notesStatus, trackClosures, nextPendingEvent, buildEventRequest, parseEventReply, recordEvent, failEvent } from '../core/notes.mjs';
import { inspectUpdate } from '../core/repair.mjs';
import { repairCardDex, dexOnUpdate, pickDex, templatesInText, formatDex, estimateTokens, DEX_HEAD } from '../core/dex.mjs';
import { buildRecall, createReadApi, readContext, view } from '../core/read.mjs';
import { pageRows, retrievalOptions } from '../core/retrieval.mjs';
import { buildMirror } from '../core/mirror.mjs';
import { experiences, collectExperiences } from '../core/experience.mjs';
import { traceObject } from '../core/trace.mjs';
import { onDemandPass, onDemandCols, formatRemind } from '../core/ondemand.mjs';
import { findDupes, listDupes, dupeCount, resolveDupe } from '../core/dupes.mjs';
import { evolutionForMessage } from '../core/evolve.mjs';
import { inspectEmptyFields } from '../core/empty-fields.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** 删楼事件安静多久算删完（毫秒）。酒馆的 /del N 一条接一条删，中间几乎不停；留够余量 */
export const DELETE_SETTLE_MS = 600;

/**
 * 从 MVU 的更新指令里取出它们涉及的路径（相对于 stat_data，拆成一段一段）。
 * 点号、斜杠、MVU 的方括号写法都认；insert 指令把键拼上；move 的来源也算。认不出的指令跳过。
 */
export function commandPaths(commands) {
  const out = [];
  const seen = new Set();
  const add = segs => {
    if (!Array.isArray(segs) || !segs.length) return;
    const clean = segs[0] === 'stat_data' ? segs.slice(1) : segs;
    const id = JSON.stringify(clean);
    if (clean.length && !seen.has(id)) { seen.add(id); out.push(clean); }
  };
  for (const c of (Array.isArray(commands) ? commands : [])) {
    if (!isObj(c)) continue;
    if (Array.isArray(c.args) && typeof c.args[0] === 'string') add(commandTarget(c));
    if (c.type === 'move' && Array.isArray(c.args) && typeof c.args[1] === 'string') add(core.splitPath(c.args[1]));
    if (typeof c.path === 'string') add(core.splitPath(c.path));
    if (typeof c.from === 'string') add(core.splitPath(c.from));
  }
  return out;
}

/**
 * 这一轮 move 指令里，同一个集合里整个对象换了键的（第 28 条：UP 的角色档案用名字当键，改名写 move）。
 * @returns {{ collection, from, to }[]}
 */
export function moveRenames(config, commands) {
  const out = [];
  if (!config || !Array.isArray(config.collections)) return out;
  for (const c of (Array.isArray(commands) ? commands : [])) {
    if (!isObj(c) || c.type !== 'move' || !Array.isArray(c.args) || typeof c.args[0] !== 'string' || typeof c.args[1] !== 'string') continue;
    const strip = segs => (segs[0] === 'stat_data' ? segs.slice(1) : segs);
    const a = strip(core.splitPath(c.args[0]));
    const b = strip(core.splitPath(c.args[1]));
    const ha = core.locate(config, a);
    const hb = core.locate(config, b);
    // 只认整个对象搬家：两边路径都正好是「集合 + 键」
    if (!ha || !hb || ha.col.id !== hb.col.id || ha.key === hb.key) continue;
    const depth = core.splitPath(ha.col.path).length + 1;
    if (a.length !== depth || b.length !== depth) continue;
    out.push({ collection: ha.col.id, from: ha.key, to: hb.key });
  }
  return out;
}

/** 放进提示词的那段文字：告诉模型这些对象存档时是什么样；remind = 按需型的存在提醒（formatRemind 排好的，没有就空） */
export function recallBlock(body, mode, remind = '', { uidHint = false } = {}) {
  if (!body && !remind) return '';
  const head0 = mode === 'index'
    ? '下面这些对象目前不在变量里，但有存档。剧情需要它们时照常写更新指令，存档的数据会自动回来：'
    : '下面这些对象目前不在变量里，这是它们存档时的状态。剧情需要它们时照常写更新指令，存档的数据会自动回来，不要从头新建：';
  // 正文格式约束（第 18 条，可选；§9.10 方案 A 只用在重名上）：重名的对象在正文里带编号，玩家点名字能直接看到对的那个
  const head = uidHint ? `${head0}\n（正文里写到和别的对象同名的人或物时，在名字后面加〔编号〕，比如「守卫〔char00057〕」；不重名的照常只写名字。）` : head0;
  return `<存档资料>\n${[body ? `${head}\n${body}` : '', remind].filter(Boolean).join('\n\n')}\n</存档资料>`;
}

/** 把请求消息里插件放进去的那段 <记事>…</记事> 换成 text（text 为空就去掉）；消息内容是字符串或「文本块」数组都认。返回换了几处 */
export function swapNotesBlock(messages, text) {
  // 只认插件自己生成的那一段（开头有固定的一句）：预设的「前后一致」说明、更新规则里也会写到字面的 <记事>，不能从那里开始换
  const re = /<记事>\n下面是插件整理的剧情记录[\s\S]*?\n<\/记事>/;
  const next = String(text || '');
  let n = 0;
  const swap = s => { if (typeof s !== 'string' || !re.test(s)) return s; n++; return s.replace(re, () => next); }; // 用函数当替换值：记事里有 $ 时不被当成特殊写法
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.content === 'string') m.content = swap(m.content);
    else if (Array.isArray(m.content)) for (const part of m.content) if (part && typeof part.text === 'string') part.text = swap(part.text);
  }
  return n;
}

/** 插件那段 <图鉴>…</图鉴>（开头是固定的一句） */
const DEX_BLOCK = new RegExp(`<图鉴>\\n${DEX_HEAD}[\\s\\S]*?\\n</图鉴>`);
/** 插件的 <记事> 或 <存档资料> 段：请求里还没有 <图鉴> 时接在它们后面 */
const DEX_ANCHOR = /<记事>\n下面是插件整理的剧情记录[\s\S]*?\n<\/记事>|<存档资料>\n[\s\S]*?\n<\/存档资料>/;

/**
 * 把请求消息里插件放进去的那段 <图鉴> 换成 text（text 为空就去掉）。请求里还没有这一段时：接在插件的 <记事> 或 <存档资料> 后面；
 * 都没有就插一条系统消息到最后一条之前。消息内容是字符串或「文本块」数组都认。返回动了几处。
 */
export function swapDexBlock(messages, text) {
  const next = String(text || '');
  const each = fn => {
    for (const m of messages) {
      if (!m || typeof m !== 'object') continue;
      if (typeof m.content === 'string') { const r = fn(m.content); if (r !== null) { m.content = r; return true; } }
      else if (Array.isArray(m.content)) {
        for (const part of m.content) if (part && typeof part.text === 'string') { const r = fn(part.text); if (r !== null) { part.text = r; return true; } }
      }
    }
    return false;
  };
  if (each(c => (DEX_BLOCK.test(c) ? c.replace(DEX_BLOCK, () => next) : null))) return 1;
  if (!next) return 0;
  if (each(c => { const m = DEX_ANCHOR.exec(c); return m ? `${c.slice(0, m.index + m[0].length)}\n\n${next}${c.slice(m.index + m[0].length)}` : null; })) return 1;
  messages.splice(Math.max(0, messages.length - 1), 0, { role: 'system', content: next });
  return 1;
}

/**
 * @param host {
 *   getConfig(): object|null   这张卡生效的适配配置（补全过默认值的）；返回 null 表示自动存档关着
 *   readStore(): object        从聊天变量读仓库
 *   writeStore(store): void    把仓库存回聊天变量
 *   getFloor(): number         最后一层的楼层号；MVU 没说在处理哪段文字、或者那段文字在聊天里找不到时，就当是在处理它
 *   findFloorByText(text): number 可选。从后往前找原文和 text 完全一样的楼层，找不到返回 -1；用来认出 MVU 在处理哪一层
 *   isUserFloor(floor?): boolean 那一层（不给就是最后一层）是不是用户发出的消息（不提供就当不是）
 *   getFloorSig(floor): string 可选。某一层消息的标识（发送时间）；记下来，删了中间楼层时靠它认出删的是哪几层
 *   getChatSigs(): string[]    可选。现在每一层消息的标识（下标就是楼层号）；不提供就照旧按剩下的楼层数回退
 *   getStat(): object|null     此刻的变量（生成前扫描用）
 *   getReadStat(): { floor, data }|null 可选。只供补漏和当前镜像使用。
 *   getLatestStat(): { floor, data }|null 可选。最新一层有变量的楼层和它的变量；比对补记（玩家手动改了变量，§9.28.7）用，不提供就不比
 *   readCardDex(): object      可选。这张卡通用的图鉴 { templates, named }（存在扩展设置里）；不提供就只有随聊天的图鉴
 *   writeCardDex(card): void   可选。把这张卡通用的图鉴存回去
 *   getMessages(): string[]    最近几条消息的文字，旧的在前
 *   getFloorText(floor): string 可选。某一层消息的原文；用来认出「回复里写了变量更新，但变量没变」
 *   getVisibleFloors(): number[] 可选。聊天里没被隐藏（is_system）的楼层号，旧的在前；推算这次会发哪些楼层用，额外模型那次请求也靠它算它带了哪几层
 *   setPrompt(text): void      放进提示词；空字符串表示撤掉
 *   setTimer(fn, ms)/clearTimer(id) 可选。计时用（测试里换成手动的）；不提供就用 setTimeout/clearTimeout
 *   log(level, message, error?): void
 * }
 */
export function createRuntime(host) {
  let store = null;
  let prompted = false;
  // 只有实际请求里仍有完整记事段，才允许本次总结推进覆盖范围。
  let proposal = null, delivered = null;
  function offerBatch(notes,block) {
    proposal = notes.batch && block.includes(notes.text) ? notes : null;
    delivered = host.context ? null : proposal?.batch;
  }
  let touched = []; // 这一轮的更新指令动过的对象编号（给摘要贴标签用）
  let renames = []; // 这一轮用 move 换了键的对象（第 28 条：UP 改名就是 move）
  let readBack = []; // 这一轮「指令解析完」时整份读回的对象：更新结束时不再迟到补齐（不然同一轮删掉的栏会被补回来）
  let staleFloor = -1; // 哪一层的回复里写了变量更新、变量却没变（没有就是 -1）；之后有一层正常更新了、或者这一层被重来，就清掉
  let aligned = null; // 打开这段聊天时回退掉的那一段 { from, to }（已知问题 11）；没有就是 null
  let pendingDelete = null; // 攒着还没对齐的删楼：删完以后的楼层数（已知问题 12）；没有就是 null
  let deleteTimer = null;
  // MVU 这一次是不是在重跑旧楼层：「指令解析完」时按它带来的那段文字认出来，「变量更新结束」时用掉。两个事件在 MVU 的同一次更新里先后发出
  // （MagVarUpdate@571f5d6 bundle.js：同一个函数里先 COMMAND_PARSED 后 VARIABLE_UPDATE_ENDED）。{ floor, old }；没有就是 null
  let processing = null;
  let interrupted = new WeakMap();
  // 补写中间楼层（v0.9 第 13 条，§9.31）：外壳让 MVU 执行补好的第 N 层时设 { floor: N, touched }；这一次照常换编号、读回，但不按最后一层存档
  let replay = null;
  let eventsBusy = false; // 单独写大总结的请求正在跑（writeEvents）
  let card = null; // 这张卡通用的图鉴（换卡、换聊天时重新读）
  let semantic = null; // 向量化在这次生成前找回来的（§9.30；外壳在拦截器里设），没开就是 null
  const getCard = () => {
    if (!card) card = repairCardDex(typeof host.readCardDex === 'function' ? host.readCardDex() : {});
    return card;
  };
  const saveCard = () => { if (card && typeof host.writeCardDex === 'function') host.writeCardDex(card); };
  const setTimer = typeof host.setTimer === 'function' ? host.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof host.clearTimer === 'function' ? host.clearTimer : id => clearTimeout(id);
  const blank = () => ({ floor: -1, assigned: 0, restored: 0, archived: 0, evicted: 0, merged: 0, mirrored: 0, notes: 0, backedUp: false, recalled: 0, semantic: 0, sent: null, retrieval: null, error: '', rejected: false, updateDiagnostics: null });
  const last = blank();
  let diagnosticsTarget = null;
  function emitDiagnostics(diagnostics) {
    last.updateDiagnostics = diagnostics;
    try { host.updateDiagnostics?.(structuredClone(diagnostics)); }
    catch (error) { host.log('warn', '更新诊断通知失败：' + error.message); }
  }


  const unavailable = () => ({status:'unavailable', code:'personal-mode', reason:'逐人资料使用独立提交接口。'});
  const confirmedOnly = () => ({status:'unavailable', code:'confirmed-only', reason:'本卡由卡端确认变量，资料库跳过普通发号，请检查卡端提交脚本。'});
  const missingConfig = () => ({status:'unconfigured', ...(host.configIssue?.() ||
    {code:'config-missing', reason:'没有加载适配配置，请检查自动存档开关和主世界书的 [mvu_kit] 条目。'})});
  const missingStat = () => ({status:'not-ready', code:'variables-not-ready', reason:'楼层变量尚未就绪，请等 MVU 初始化后再检查。'});
  const missingTarget = () => ({status:'not-ready', code:'floor-not-ready', reason:'无法确认当前聊天或楼层，请等聊天和当前回复加载完毕。'});
  const readError = () => ({status:'error', code:'store-read-failed', reason:'读取聊天存档失败，请检查存档格式、插件版本和聊天备份，勿重复提交。'});
  const storePending = () => ({status:'not-ready', code:'store-not-ready', reason:'聊天存档尚未加载，请等聊天加载完毕再检查。'});

  // 调用前探测和只读预检共用检查顺序。不触发存档对齐、写入或编号。
  const readSnapshot = () => host.readSnapshotStore ? host.readSnapshotStore() : host.readStore();
  function probe(path) {
    if (scoped()) return unavailable();
    const c = host.context?.();
    if (policy(c || {}).confirmed === true) return confirmedOnly();
    const config = host.getConfig();
    if (!config) return missingConfig();
    if (path !== undefined) {
      const col = config.collections.find(col => col.path === path);
      if (!col) return {status:'unconfigured',code:'collection-missing',reason:'未登记这个集合路径，请核对写入路径和适配配置。'};
      if (!col.uid?.prefix) return {status:'unconfigured',code:'prefix-missing',reason:'该集合没有编号前缀。按名字存储时请用原键，需要发号时请配置编号前缀。'};
    }
    if (c && !floorTarget(host.context)) return missingTarget();
    const stat = host.getStat?.();
    if (!isObj(stat)) return missingStat();
    let source;
    try { source = readSnapshot(); }
    catch { return readError(); }
    if (!source) return storePending();
    const warning = host.configWarning?.();
    return {status:'ready', config, stat, source, ...(warning && {warning})};
  }

  function skipped(issue, floor, stage='prepare') {
    // 不传原始指令、配置或异常文本。缺少可核对的目标时只发事件，不跨聊天缓存。
    diagnosticsTarget = host.context ? floorTarget(host.context, floor) : null;
    last.assigned = last.restored = last.droppedRefs = 0;
    emitDiagnostics({version:UPDATE_CONTRACT.version, floor, stage, ...issue,
      skipped:true, executed:false, persisted:'unknown', assigned:[], items:[], rejected:[],
      conflicts:[], dangling:[], references:{dropped:[], pruned:[]}});
    if (host.context && !diagnosticsTarget) last.updateDiagnostics = null;
    return null;
  }

  const getStore = () => {
    if (!store) {
      store = host.readStore();
      core.repairStore(store);
      // 刚打开这段聊天（或换聊天后第一次用）：仓库记到的楼层比聊天还多（从别的聊天分出来的分支、检查点），多出来的那段回退掉
      const sigs = typeof host.getChatSigs === 'function' ? host.getChatSigs() : null;
      const cut = Array.isArray(sigs) ? core.alignToChat(store, sigs, sigs.length, host.getConfig()) : null;
      if (cut) {
        host.writeStore(store);
        aligned = cut;
        host.log('info', `这段聊天的存档记到了第 ${cut.to} 层，聊天只有 ${cut.from} 层（多半是从别的聊天分出来的），已把第 ${cut.from}–${cut.to} 层的存档回退掉`);
      }
    }
    return store;
  };
  const guard = (what, fn) => {
    try { return fn(); } catch (e) {
      last.error = `${what}：${e && e.message ? e.message : e}`;
      try { host.log('error', last.error, e); } catch { /* 记日志也失败就算了 */ }
      return null;
    }
  };
  let scopedRange = null;
  const clearPrompt = () => { scopedRange = null; proposal = delivered = null; if (prompted) { prompted = false; host.setPrompt(''); } };
  const knowledge = createKnowledge(host, () => {
    if (knowledge.active()) clearPrompt();
    host.invalidateView?.();
  });
  const scoped = knowledge.active;
  let proposals = new WeakMap();
  function scopedPrompt(extra = false, sent) {
    try {
      const snap = knowledge.snapshot();
      const result = knowledgePrompt(snap,host.getMessages(),sent ?? predictSent(snap.config),extra);
      if (!extra && Array.isArray(sent)) scopedRange = {sent:sent.slice(),valid:snap.valid};
      last.error = '';
      return result;
    } catch (e) {
      const reason = '当前视角资料暂不可用，未注入资料。'+e.message;
      if (last.error !== reason) host.notify?.('warning',reason);
      last.error = reason;
      return {text:'',recalled:0};
    }
  }
  function filterRequest(messages, extra, n) {
    const sent = extra
      ? (Number.isInteger(n) && n > 0 ? host.getVisibleFloors?.()?.slice(-n) : null)
      : (scopedRange?.valid() ? scopedRange.sent : null);
    const result = scopedPrompt(extra,sent);
    replaceKnowledgeBlocks(messages,result.text,extra);
    return result;
  }
  const dropPendingDelete = () => {
    if (deleteTimer !== null) clearTimer(deleteTimer);
    deleteTimer = null;
    pendingDelete = null;
  };
  let api = null;
  /** 有攒着的删楼就马上按最后一次的楼层数对齐 */
  const flushDeleted = () => {
    if (pendingDelete === null) return null;
    const len = pendingDelete;
    return api.onDeleted(len); // onDeleted 自己会清掉攒着的
  };
  /** 推算这次会发哪些楼层：聊天里没被隐藏的（host.getVisibleFloors），再按隐藏楼层设置截。外壳不提供就返回 null（按条数跳摘要） */
  const predictSent = config => {
    if (typeof host.getVisibleFloors !== 'function') return null;
    const floors = host.getVisibleFloors();
    if (!Array.isArray(floors)) return null;
    return core.hideKeep(floors, config.hide).map(i => floors[i]);
  };

  /** 按需型（§9.25.16）扫描的文字：上一条回复 + 玩家这条消息 */
  const onDemandText = messages => ({ text: core.buildScanText(messages, 2), latest: core.buildScanText(messages, 1) });
  /** 生成前重算存在提醒：只算不存（变量已经是玩家发消息那一层做完按需进出的样子） */
  const remindText = (config, variables, messages) => {
    if (!onDemandCols(config).length) return '';
    const od = onDemandPass({ store: getStore(), config, stat: variables, floor: 0, ...onDemandText(messages), dry: true });
    return formatRemind(od.remind);
  };

  /**
   * 看最近几条消息提到了谁，拼出要放进提示词的存档资料和记事。stat 不给就取此刻的变量。
   * sent = 这次发给模型的楼层号；不给就按聊天里没被隐藏的楼层、再按本插件的隐藏楼层设置推算（拦截器里会按实际的再算一次）
   */
  const buildPrompt = (stat, sent) => {
    if (scoped()) {
      clearPrompt();
      const result = scopedPrompt(false,sent);
      last.recalled = result.recalled;
      prompted = !!result.text;
      host.setPrompt(result.text);
      return result;
    }
    const config = host.getConfig();
    if (!config) { clearPrompt(); return { recalled: 0 }; }
    const messages = host.getMessages();
    const text = core.buildScanText(messages, config.recall.scanDepth);
    const latest = core.buildScanText(messages, 1); // 最后一条消息（通常是用户刚发的）：调旧摘要时，这里面提到的对象先挑
    const off = config.recall.mode === 'off' || config.recall.limit === 0;
    const variables = isObj(stat) ? stat : (host.getStat() || {});
    const limited = Object.hasOwn(config,'retrieval');
    const options = limited && retrievalOptions(config.retrieval);
    last.retrieval = null;
    if (limited) clearPrompt();
    if (limited && !options) {
      last.retrieval = {status:'invalid'};
      last.recalled = 0;
      host.log('warn','资料库检索配置无效，本轮未注入资料。');
      return {recalled:0,text:'',retrieval:last.retrieval};
    }
    const recalled = text && !off && !config.views ? buildRecall({ store: getStore(), config, variables, card: getCard(), text, latest,
      semantic: semantic && semantic.objects, filter:options?.matches }) : { items: [], omitted: {}, total: 0, semantic: 0 };
    const items = recalled.items;
    const notes = buildNotesBlock({ store: getStore(), config, text, latest, semantic, sent: Array.isArray(sent) ? sent : predictSent(config) });
    last.semantic = (recalled.semantic || 0) + notes.semantic.summaries + notes.semantic.digests + notes.semantic.events;
    const dex = !config.views && config.dex && config.dex.enabled
      ? formatDex(pickDex({ store: getStore(), config, card: getCard(), variables, text }), config)
      : { text: '', tokens: 0, over: false };
    if (dex.over) host.log('warn', `这一轮放进提示词的图鉴估算有 ${dex.tokens} token，超过了 ${config.dex.warnTokens}（只提醒，没有截断）`);
    // 演变史（§9.28.4）：只认玩家这一轮刚发的那条消息（最后一层是玩家发的）里的「【演变史：编号 名称】」
    const userText = typeof host.isUserFloor === 'function' && host.isUserFloor() ? String(messages[messages.length - 1] || '') : '';
    const evo = userText ? evolutionForMessage({ store: getStore(), config, text: userText }) : { text: '', keys: [], missing: [] };
    if (evo.keys.length) host.log('info', `玩家要了演变史：${evo.keys.join('、')}（估算 ${evo.tokens} token）`);
    if (evo.missing.length) host.log('warn', `演变史：存档里没有 ${evo.missing.join('、')}，没放`);
    if (evo.over) host.log('warn', `这一轮的演变史估算有 ${evo.tokens} token，超过了 ${config.dex.warnTokens}（只提醒，没有截断）`);
    const hint = { uidHint: typeof host.uidHint === 'function' && !!host.uidHint() };
    let recallText;
    if (options) {
      const c = readContext({store:getStore(),config,variables});
      const tiers = ['anchor','brief','full'];
      const rows = items.map(it => view(c,it,tiers[Math.min(tiers.indexOf(it.tier),tiers.indexOf(options.tier))]));
      const overhead = recallBlock('x',config.recall.mode,'',hint).length - 1;
      const page = pageRows(rows,{...options,maxChars:Math.max(0,options.maxChars-overhead)});
      recallText = recallBlock(page.text,config.recall.mode,'',hint);
      last.retrieval = {status:page.status, chars:0, matched:recalled.total, shown:page.items.length,
        tierOmitted:recalled.total-items.length, omitted:page.omitted, skipped:[]};
      if (page.omitted.tooLarge) last.retrieval.skipped.push('过长对象');
    } else {
      recallText = config.views ? '' : recallBlock(core.formatRecall(recalled, config), config.recall.mode, remindText(config, variables, messages), hint);
    }
    const recallTokens = recallText ? estimateTokens(recallText) : 0;
    if (recallTokens > config.recall.warnTokens) host.log('warn', `这一轮放进提示词的存档资料估算有 ${recallTokens} token，超过了 ${config.recall.warnTokens}（只提醒，没有截断）`);
    let block = recallText;
    for (const [label,part] of [['记事',notes.text],['图鉴',dex.text],['演变史',evo.text]]) {
      if (!part) continue;
      const next = block ? block + '\n\n' + part : part;
      if (options && next.length > options.maxChars) last.retrieval.skipped.push(label);
      else block = next;
    }
    if (options) {
      const info = last.retrieval;
      info.chars = block.length;
      if (info.shown < info.matched || info.omitted.clipped.length || info.skipped.length)
        host.log('info', '本轮资料按预算取舍 ' + JSON.stringify(info));
    }
    last.recalled = last.retrieval?.shown ?? items.length;
    if (block) { prompted = true; host.setPrompt(block); } else clearPrompt();
    offerBatch(notes,block);
    return { recalled: last.recalled, text: block, notes, dex, evo, retrieval:last.retrieval };
  };

  /**
   * 认出 MVU 在处理哪一层。text 是 MVU「指令解析完」事件带的那段文字：
   * 在聊天里找得到、就是最后一层 → 照常；找得到、但比最后一层早 → old（MVU 的「重演」、恢复旧楼层变量这类在重跑旧楼层）；
   * 找不到（额外模型的输出不在聊天里）或没带文字 → 当成最后一层，和以前一样。
   */
  const locateFloor = text => {
    const lastFloor = host.getFloor();
    if (typeof text !== 'string' || !text || typeof host.findFloorByText !== 'function') return { floor: lastFloor, old: false };
    const f = host.findFloorByText(text);
    if (!Number.isInteger(f) || f < 0 || f >= lastFloor) return { floor: lastFloor, old: false };
    return { floor: f, old: true };
  };
  const skipOld = floor => host.log('warn', `MVU 在重新处理第 ${floor} 层（不是最新一层，多半是 MVU 的「重演」或恢复旧楼层变量），插件这次不存档、不读回、不换编号，免得把之后的存档回退掉`);
  /**
   * 跳过旧楼层时清空投递口（摘要列表、标了 inbox 的集合，比如总结、大总结），不写仓库。
   * MVU「重演」在同一份变量上逐层重跑：旧楼层写进投递口的东西第一次处理时已经收进仓库了，不清掉就会一路带到最后一层，
   * 在那里被当成新写的再收一次（12-11 实机：第 100、102 层的摘要在第 104 层又存了一遍）。
   */
  const clearInbox = stat => {
    const config = host.getConfig();
    if (!config || !isObj(stat)) return;
    const nc = config.notes;
    if (nc) {
      const box = core.getPath(stat, nc.path);
      if (isObj(box) && Array.isArray(box[nc.summary])) box[nc.summary] = [];
    }
    for (const col of config.collections || []) {
      if (!col.inbox) continue;
      const items = core.getPath(stat, col.path);
      if (isObj(items)) for (const k of Object.keys(items)) delete items[k];
    }
  };

  function inboxAt(s,config,floor) {
    const rows = [];
    const nc = config.notes;
    if (!nc) return rows;
    for (const collection of [nc.digest,nc.event,nc.experience].filter(Boolean)) {
      if (!config.collections.some(c=>c.inbox && c.id===collection)) continue;
      for (const [key,entry] of Object.entries(s.objects[collection]||{})) {
        const snap = core.latestOf(entry);
        if (snap?.floor===floor) rows.push({collection,key,data:structuredClone(snap.data)});
      }
    }
    return rows;
  }
  function restoreInbox(s,config,floor,copy) {
    const nc = config.notes;
    if (!nc || !copy?.inbox?.length) return false;
    const notes = repairNotes(s);
    let changed = false;
    for (const {collection,key,data} of copy.inbox) {
      if (![nc.digest,nc.event,nc.experience].includes(collection) || !config.collections.some(c=>c.id===collection && c.inbox) ||
          !isObj(data) || typeof key!=='string' || key in Object.prototype || s.objects[collection]?.[key]) continue;
      if (data._reply && data._reply!==host.getFloorSig(floor)) continue;
      core.recordObject(s,config,collection,key,data,floor);
      changed = true;
      const mark = copy.mark;
      if (collection===nc.digest && mark?.key===key && Array.isArray(mark.ids) &&
          same(notes.summaries.slice(mark.count-mark.ids.length,mark.count).map(x=>x.id),mark.ids))
        notes.marks.push({...mark,floor});
    }
    return changed;
  }
  function savedNotes(receipt) {
    const items = receipt?.summaries;
    if (receipt?.version !== 1 || !Array.isArray(items) || !items.length ||
        !items.every(x => typeof x?.text === 'string' && typeof x.id === 'string' && !x.gone &&
          Array.isArray(x.uids) && x.uids.every(id => typeof id === 'string')) ||
        new Set(items.map(x => x.id)).size !== items.length) return null;
    return items;
  }

  function matchesNotes(receipt, active) {
    const items = savedNotes(receipt);
    // 中间删楼会改变楼层号，摘要编号不变。
    return items?.length === active.length && items.every((x,i) =>
      x.id === active[i].id && x.text === active[i].text && same(x.uids, active[i].uids));
  }

  function restoreNotes(s, target) {
    const copy = target.receipt();
    if (copy?.pending != null) return false;
    const items = savedNotes(copy);
    const floor = target.floor;
    const restored = restoreInbox(s,host.getConfig(),floor,copy);
    if (restored) s.floorSigs[floor] = host.getFloorSig(floor);
    if (!items) return restored;
    const notes = repairNotes(s);
    if (notes.summaries.some(n => (!n.gone && n.floor === floor) || items.some(x => x.id === n.id))) return restored;
    notes.summaries.push(...structuredClone(items).map(item => ({...item, floor})));
    s.floorSigs[floor] = host.getFloorSig(floor);
    return true;
  }

  // 只认紧邻的上一楼和原始变量。积压必须同时出现在输入和输出的开头，
  // 一并保存成功后才清空两个投递口，避免把本轮的同文新摘要误删。
  function carryNotes(s, config, floor, before, stat) {
    const nc = config.notes;
    if (!nc || floor < 1) return null;
    const origin = floorTarget(host.context, floor - 1);
    const receipt = origin?.receipt();
    if (receipt?.version !== 1 || receipt.pending == null) return null;
    const previous = origin.read();
    const box = core.getPath(previous, nc.path), current = core.getPath(stat, nc.path);
    const texts = box?.[nc.summary] ?? [];
    const waiting = [nc.experience,nc.digest,nc.event].filter(Boolean).flatMap(field=>
      Object.entries(box?.[field]||{}).map(([key,data])=>({field,key,data})));
    const input = core.getPath(before,nc.path);
    if (!Array.isArray(texts) || (!texts.length && !waiting.length) || !Array.isArray(receipt.touched) ||
        waiting.some(({field,key,data})=>!same(data,input?.[field]?.[key]) || !same(data,current?.[field]?.[key])) ||
        receipt.pending !== stringHash(JSON.stringify(previous)) ||
        receipt.config !== stringHash(JSON.stringify(config)) ||
        !same(input?.[nc.summary] ?? [],texts) ||
        !same(current?.[nc.summary]?.slice(0,texts.length) ?? [],texts)) {
      throw Error('上一楼待交摘要的来源无法核对，已保留原文');
    }
    const previousFloor = origin.floor;
    core.syncManual({store:s,config,stat:previous,floor:previousFloor});
    s.floorSigs[previousFloor] = host.getFloorSig(previousFloor);
    const result = {archived:[],evict:[]};
    collectExperiences({store:s,config,stat:previous,floor:previousFloor,sig:s.floorSigs[previousFloor],result});
    for (const {field,key,data} of waiting) {
      if (field===nc.experience || !config.collections.some(c=>c.id===field && c.inbox)) continue;
      if (s.objects[field]?.[key]) throw Error('上一楼待交编号冲突');
      core.recordObject(s,config,field,key,data,previousFloor);
      result.archived.push({collection:field,key,reason:'inbox'});
      result.evict.push({collection:field,key,path:[nc.path,field].filter(Boolean).join('.')});
    }
    const source = structuredClone(previous);
    core.applyEvictions(previous,result.evict);
    core.applyEvictions(stat,result.evict);
    collectNotes({store:s,config,stat:previous,floor:previousFloor,touched:receipt.touched,source,
      archived:result.archived,delivered:receipt.mergeBatch});
    if (texts.length) current[nc.summary].splice(0,texts.length);
    const summaries = repairNotes(s).summaries.filter(n => n.floor === previousFloor && !n.gone);
    const batches = Array.isArray(receipt.batches) ? [...receipt.batches] : [];
    if (receipt.batch) batches.push(receipt.batch);
    return {origin, previous, saved:{version:1,summaries:structuredClone(summaries),batches,
      inbox:inboxAt(s,config,previousFloor),mark:s.notes.marks.find(m=>m.floor===previousFloor)}};
  }

  function publish({target, expected, before, rb, rn, touched, variables, mergeBatch, diagnostics}) {
    const res = guard('存档时出错', () => {
      const config = host.getConfig();
      const stat = structuredClone(expected);
      if (!config || !isObj(stat)) return null;
      const floor = target ? target.floor : host.getFloor();
      if (!Number.isInteger(floor) || floor < 0) return null;
      target?.identify();
      const prev = before;
      const s = target ? core.repairStore(host.readStore()) : getStore();
      const draftCard = target ? repairCardDex(structuredClone(host.readCardDex?.() || {})) : getCard();
      const isUser = typeof host.isUserFloor === 'function' ? !!host.isUserFloor(floor) : false;
      // 回复里有 <UpdateVariable>，变量却和更新前一模一样：多半是更新块的格式坏了（比如漏了结束标签），MVU 没有执行，
      // 这一轮的摘要也就没存下。要在插件自己动变量之前比。只看得出「随正文输出」的情形；用额外模型更新变量时回复里没有这个块。
      // 思维链里写到的 <UpdateVariable> 不算（§9.24 第一条，标签见 core/repair.mjs）。
      const reply = !isUser && typeof host.getFloorText === 'function' ? String(host.getFloorText(floor) || '') : '';
      const stale = inspectUpdate(reply, config.repair && config.repair.thinkTags).armed && JSON.stringify(prev) === JSON.stringify(stat);

      const sig = typeof host.getFloorSig === 'function' ? String(host.getFloorSig(floor) || '') : '';
      const carry = target && carryNotes(s, config, floor, prev, stat);
      const receipt = target?.receipt();
      const batch = target && config.notes ? stringHash(JSON.stringify([prev,expected])) : null;
      // 同一回复可能先有正文更新、再有额外解析。保留前一次已收的摘要及玩家编辑。
      const prior = target ? s.notes?.summaries?.filter(n => n.floor === floor) || [] : [];
      const active = prior.filter(n => !n.gone);
      if (active.length && (!sig || s.floorSigs[floor] !== sig || !matchesNotes(receipt, active))) {
        throw Error('本楼原摘要与当前回复无法核对，已保留原档');
      }
      const retained = target && sig && s.floorSigs[floor]===sig ? {inbox:inboxAt(s,config,floor),mark:s.notes?.marks?.find(m=>m.floor===floor)} : null;
      const repeated = (active.length || retained?.inbox.length) && Array.isArray(receipt?.batches) && receipt.batches.includes(batch);
      if (repeated) {
        const box = core.getPath(stat, config.notes.path);
        if (Array.isArray(box?.[config.notes.summary])) box[config.notes.summary] = [];
      }
      const res = core.onUpdateEnded({ store: s, config, before: prev, after: stat, floor, isUser, sig, readBack: rb, renames: rn,
        retain: draft=>restoreInbox(draft,config,floor,retained) });
      for (const issue of res.invalid || []) host.log('warn','经历 '+issue.key+' 留在投递口，'+issue.error);
      if (prior?.length) repairNotes(s).summaries.push(...prior);
      // 首楼也要有签名，才能识别只保留开场白的分支。
      if (target && floor && host.getFloorSig?.(0)) s.floorSigs[0] ||= host.getFloorSig(0);
      // 这一层第一次出现的对象建具名图鉴（在移出之前看：变量里还是完整的样子）
      const dx = dexOnUpdate({ store: s, config, stat, floor, card: draftCard });

      if (dx.created.length) host.log('info', `第 ${floor} 层：新建具名图鉴 ${dx.created.map(c => `${c.collection}/${c.key}${c.template ? `（参考 ${c.template}）` : ''}`).join('，')}`);
      if (dx.restored && dx.restored.length) host.log('info', `第 ${floor} 层重新处理：接回玩家改过的具名图鉴 ${dx.restored.map(c => `${c.collection}/${c.key}`).join('，')}`);
      core.applyMerges(stat, res.merge);
      core.applyEvictions(stat, res.evict);
      // 按需型（§9.25.16）：玩家发消息那一层，用不着的移出变量，上一条回复和这条消息提到的调回
      const od = isUser && onDemandCols(config).length
        ? onDemandPass({ store: s, config, stat, floor, ...onDemandText(host.getMessages()) })
        : null;
      if (od) {
        core.applyRestores(stat, od.restore);
        core.applyEvictions(stat, od.evict);
        if (od.restored.length || od.evicted.length) host.log('info', `第 ${floor} 层按需型：调回 ${od.restored.join('、') || '无'}；移出 ${od.evicted.join('、') || '无'}`);
        if (od.skipped.length) host.log('info', `第 ${floor} 层按需型：提到了但没调回 ${od.skipped.join('、')}（同名分不清或超过每轮上限）`);
      }
      // 同名检查（第 22c 条）：每轮回复结束、变量更新完后查；撞上的进资料库「待处理」，悬浮球亮红点
      if (!isUser) {
        const dp = findDupes({ store: s, config, stat, floor });
        // 不弹提示（驾驶员 12-12 定：固定入口 + 红点），外壳刷新时亮悬浮球红点、资料库页签和扩展面板写条数
        if (dp.added.length) host.log('info', `第 ${floor} 层同名检查：${dp.added.map(g => `「${g.name}」${g.members.map(m => m.key).join('、')}`).join('；')}，放进资料库「待处理」`);
      }
      const noted = collectNotes({ store: s, config, stat, floor, archived: res.archived, touched, source:expected, delivered:mergeBatch });
      // 未了结这一层了结了：等这一层处理完，单独调用一次模型写大总结（§9.28.10）
      const closed = trackClosures({ store: s, config, before: prev, floor });
      if (closed.added.length) host.log('info', `第 ${floor} 层：未了结 ${closed.added.map(p => `${p.name}（${p.open}）`).join('、')} 了结了，接下来单独调用一次模型写大总结`);
      // 直到再次比对成功才替换本候选。写库失败时恢复原引用，摘要继续留在楼层。
      if (target) {
        const slot = target.slot();
        if (!slot || !same(slot.stat_data, expected)) return null;
        const original = slot.stat_data;
        const summaries = s.notes?.summaries?.filter(n => n.floor === floor && !n.gone) || [];
        const batches = Array.isArray(receipt?.batches) ? [...receipt.batches] : [];
        const inbox = inboxAt(s,config,floor);
        if ((noted.added || inbox.length) && !batches.includes(batch)) batches.push(batch);
        const saved = summaries.length || inbox.length ? {version:1, summaries:structuredClone(summaries), batches,
          inbox,mark:s.notes?.marks?.find(m=>m.floor===floor)} : null;
        const previousSlot = carry?.origin.slot();
        const previousStat = previousSlot?.stat_data;
        if (carry && !previousSlot) return null;
        let undoCurrent, undoPrevious;
        try {
          if (saved) undoCurrent = target.remember(saved);
          if (carry) undoPrevious = carry.origin.remember(carry.saved);
          if (carry) previousSlot.stat_data = carry.previous;
          slot.stat_data = stat;
          host.writeStore(s);
        } catch (error) {
          undoPrevious?.();
          undoCurrent?.();
          slot.stat_data = original;
          if (carry) previousSlot.stat_data = previousStat;
          throw error;
        }
        store = s;
        card = draftCard;
        last.commitState = 'local';
        last.commit = '本页已更新，保存待核实。';
      } else {
        variables.stat_data = stat;
        host.writeStore(s);
      }

      if (diagnostics) {
        const d = diagnostics;
        delete d.code; delete d.reason;
        d.stage = 'archive'; d.archiveStatus = 'local'; d.executed = 'observed-writeback'; d.persisted = 'unknown';
        if (last.updateDiagnostics === d) emitDiagnostics(d);
      }
      if (stale) staleFloor = floor; else if (!isUser) staleFloor = -1;
      Object.assign(last, { floor, archived: res.archived.length, evicted: res.evict.length, merged: res.merge.length, mirrored: res.mirrored, notes: noted.added, backedUp: !!res.backedUp, error: '' });

      if (dx.cardChanged) guard('保存卡图鉴时出错', saveCard);
      if (res.archived.length || res.evict.length) host.log('info', `第 ${floor} 层：存档 ${res.archived.length} 个，移出 ${res.evict.length} 个`);
      if (stale) host.log('warn', `第 ${floor} 层的回复里写了变量更新，但变量没有变化`);
      return { stale, floor, archived: res.archived.length, evicted: res.evict.length, merged: res.merge.length, mirrored: res.mirrored, notes: noted.added, backedUp: !!res.backedUp, user: isUser };
    });
    if (res && res.user) guard('准备存档资料时出错', () => buildPrompt(target ? target.read() : variables.stat_data));
    if (res && !res.stale) api.writeEvents();
    return res;
  }

  function reviewAt(reviewId, floor, before, expected, historical=false, writes=[]) {
    const stored={};
    const source=host.readSnapshotStore?host.readSnapshotStore():host.readStore();
    const sigs=host.getChatSigs?.();
    if(!source||sigs&&Object.entries(source.floorSigs??{}).some(([k,s])=>Number(k)<=floor&&s&&sigs[k]!==s))
      throw Error('当前分支存档尚未对齐');
    for(const col of host.getConfig().collections){
      if(col.inbox)continue;
      for(const [key,entry] of Object.entries(source.objects?.[col.id]??{})){
        const last=historical?stateAt(entry,floor):core.latestOf(entry);
        if(last&&last.floor<=floor&&['absent','overflow','ondemand'].includes(last.reason))
          (stored[col.id]??={})[key]=structuredClone(last.data);
      }
    }
    // 只在本轮确实有经历投递时预检，在副本上跑同一套归档判断。
    const config=host.getConfig(), box=config.collections.find(c=>c.id===config.notes?.experience);
    const archiveReady=[];
    if(box&&Object.keys(core.getPath(expected,box.path)??{}).length){
      const result={archived:[],evict:[]},sig=String(host.getFloorSig?.(floor)||'');
      collectExperiences({store:structuredClone(source),config,stat:structuredClone(expected),before,floor,sig,result});
      // 酒馆会对同一条回复再次解析。只复认同楼同一回复且通过内容比对的原记录。
      const added=new Set(result.archived.map(x=>x.key));
      for(const {key} of result.evict){
        const old=core.latestOf(source.objects?.[box.id]?.[key]);
        if(added.has(key)||sig&&old?.floor===floor&&old.data._reply===sig)archiveReady.push(key);
      }
    }
    host.reviewUpdate({id:reviewId,floor,before:structuredClone(before),after:structuredClone(expected),stored,archiveReady,writes,historical});
  }

  function report(kind, job, actual) {
    const nc = host.getConfig()?.notes;
    const box = nc && core.getPath(actual,nc.path);
    const pending = (box?.[nc?.summary]?.length || 0) + Object.keys(box?.[nc?.experience] || {}).length + Object.keys(box?.[nc?.digest] || {}).length;
    // 读取仓库、准备副本或提交失败都可能早于 writeStore。只给已核对的楼层留凭据。
    if (kind === 'failed' && pending && job.target.valid() && same(actual, job.expected)) {
      guard('保留待交摘要来源时出错', () => job.target.remember({
        ...job.target.receipt(), version:1, pending:stringHash(JSON.stringify(actual)),
        config:stringHash(JSON.stringify(job.config)), touched:job.touched, mergeBatch:job.mergeBatch,
        before:stringHash(JSON.stringify(job.before)), batch:stringHash(JSON.stringify([job.before,job.expected]))
      }));
    }
    last.commitState = kind;
    last.commit = kind === 'failed'
      ? pending ? '变量已更新，仍有摘要待归档（' + pending + ' 条）。请勿重复行动。' : '变量已更新，归档失败。请核对当前楼。'
      : same(actual, job.initial) ? '未确认变量写回，未归档。' : '楼层变量与预期不符，未归档。请核对本次行动，勿重复提交。';
    if (job.diagnostics && last.updateDiagnostics === job.diagnostics) {
      Object.assign(job.diagnostics, {stage:'archive', archiveStatus:kind, persisted:'unknown',
        code:kind === 'failed' ? 'archive-failed' : 'writeback-timeout', reason:last.commit});
      emitDiagnostics(job.diagnostics);
    }
    if (kind === 'failed' || !same(actual, job.initial)) host.notify?.('warning',last.commit);
    host.log('warn',last.commit);
  }
  // 只有独立的纯逻辑调用不带聊天上下文，插件入口始终走核对。
  const gate = host.context ? commitGate(host, publish, report, setTimer, clearTimer) : null;
  // 预览、索引和镜像只能读取已核对的当前分支。不能为了预览而触发回退或写入。
  function currentReadSource(mode='vector') {
    if (scoped() || gate?.active() || last.commitState==='unverified') return null;
    const config=host.getConfig();
    if (!config) return null;
    if (mode!=='vector' && (!config.views || replay || !host.readSnapshotStore ||
        host.checkingCurrentFloor?.() === false)) return null;
    const snapshot=host.readSnapshotStore ? host.readSnapshotStore() : getStore();
    if (!snapshot) return null;
    const sigs=host.getChatSigs?.();
    const recorded = Object.entries(snapshot.floorSigs || {});
    if ((mode!=='vector' || sigs) && recorded.some(([f,s])=>s && sigs?.[f]!==s)) return null;
    const source = {store:snapshot,config};
    if (mode==='history') return source;
    if (mode==='vector') return {...source,variables:host.getStat?.() || {}};

    // 当前镜像和补漏共用一次选楼规则。旧宿主若只提供变量，不猜测其所在楼层。
    const latest = host.getReadStat ? host.getReadStat() : {data:host.getStat?.()};
    if (!isObj(latest?.data) || !Object.keys(latest.data).length) return null;
    if (host.getReadStat) {
      const {floor} = latest;
      if (!Number.isSafeInteger(floor) || floor<0 || recorded.some(([f,s])=>s && Number(f)>floor)) return null;
      // 手动补记等旧档可能没有楼层标识，也不能把后来的档案拼到前一楼。
      for (const col of config.collections) {
        if (!col.inbox && Object.values(snapshot.objects?.[col.id] || {}).some(e=>core.latestOf(e)?.floor>floor)) return null;
      }
    }
    return {...source,variables:latest.data};
  }

  // 逐人模式使用独立的确认账本。MVU 解析、手改、重演都不能隐式发布资料。
  function reviewVariables(variables,before) {
    const job = proposals.get(variables);
    proposals.delete(variables);
    const stat = variables?.stat_data;
    if (!isObj(stat)) return null;
    try {
      if (!job?.target?.valid() || !isObj(before?.stat_data)) throw Error('无法确认更新对应的回复');
      knowledge.review(job.old ? 'replay' : policy(host.context()).confirmed ? 'confirmed' : 'variables',
        {floor:job.floor,before:before.stat_data,after:stat,commands:job.commands,historical:job.old});
      if (!job.target.valid()) throw Error('核对期间回复已切换');
      last.rejected = false;
      return {reviewed:true};
    } catch (e) {
      if (isObj(before?.stat_data)) {
        const original = structuredClone(before.stat_data);
        for (const k of Object.keys(stat)) delete stat[k];
        Object.assign(stat,original);
      }
      last.rejected = true;
      host.reviewFailed?.(e.message,job?.floor ?? host.getFloor());
      return {rejected:true};
    }
  }
  return (api = {
    knowledge,
    filterPrompt(prompt, {extra = false, history, negative = false} = {}) {
      if (!scoped()) return prompt;
      const messages = [{content:prompt}];
      if (negative) replaceKnowledgeBlocks(messages,'');
      else filterRequest(messages,extra,history);
      return messages.map(m => m.content).join('\n');
    },
    /**
     * 指令解析完成、还没执行：指令提到了已经存档的对象，就先把它放回变量。
     * text 是 MVU 这次在处理的那段文字，用来认出是哪一层；MVU 在重跑旧楼层时整个跳过。
     */
    onCommandParsed(variables, commands, text) {
      if (scoped()) {
        const at = locateFloor(text);
        if (isObj(variables)) guard('记录更新指令时出错', () => {
          proposals.set(variables,{...at,target:floorTarget(host.context,at.floor),commands:structuredClone(commands)});
        });
        return;
      }
      gate?.check();
      // 新一轮解析开始时清掉上一轮审核拒绝的标记，避免补写外壳误认旧拒绝。
      last.rejected = false;
      last.updateDiagnostics = null;
      diagnosticsTarget = null;
      flushDeleted();
      if (gate && processing?.target) {
        interrupted.set(processing.variables, {at:processing, readBack, renames, touched});
      }
      touched = [];
      readBack = [];
      renames = [];
      processing = replay ? { floor: replay.floor, old: false, replay: true } : guard('认楼层时出错', () => locateFloor(text));
      if (processing && gate) processing.variables = variables;
      const floor = processing?.floor ?? -1;
      if (policy(host.context?.() || {}).confirmed === true) {
        processing = null;
        return skipped(confirmedOnly(), floor);
      }
      if (processing?.old) {
        skipOld(floor);
        skipped({status:'skipped', code:'old-floor', reason:'正在重演旧楼层，为保护后续存档，本次不换号、不读回、不存档。'}, floor);
        return { skipped:true, floor };
      }
      const stop = (issue, stage) => {
        if (replay && !replay.error) replay.error = Error(issue.reason);
        processing = null;
        return skipped(issue, floor, stage);
      };
      let stage = 'prepare';
      try {
        if (!processing) return stop(missingTarget());
        const config = host.getConfig();
        const stat = isObj(variables) ? variables.stat_data : null;
        if (!config) return stop(missingConfig());
        if (!isObj(stat)) return stop(missingStat());
        if (gate && !replay) {
          const target = floorTarget(host.context, undefined, text);
          if (!target) return stop(missingTarget());
          Object.assign(processing, {target, variables, config:structuredClone(config), initial:target.read()});
          if (target.slot()?.stat_data === stat) return stop({status:'skipped',code:'live-variables',
            reason:'传入的变量就是当前楼原件，为避免直接改档已跳过。请用独立副本解析。'});
        }
        stage = 'read';
        const raw = gate ? readSnapshot() : getStore();
        if (!raw) return stop(storePending(), stage);
        const source = gate ? core.repairStore(raw) : raw;
        stage = 'preflight';
        // 先把临时键换成编号，再找要读回的（换完的新编号在变量和仓库里都没有，不会被误当成读回）
        const ctx = host.context?.();
        const meta = ctx?.characters?.[ctx.characterId]?.data?.extensions?.mvk_archive || {};
        const preflight = prepareUpdate({config, stat, store:source, commands,
          floor:processing?.floor ?? host.getFloor(),
          meta:{...meta,upFull:!!stat.手机补充}, atomic:policy(ctx || {}).atomicPreflight === true});
        const diagnostics = preflight.diagnostics;
        const warning = host.configWarning?.();
        if (warning) diagnostics.warning = warning;
        diagnosticsTarget = gate ? processing?.target : null;
        processing.diagnostics = diagnostics;
        processing.preflightRejected = diagnostics.atomic && diagnostics.status === 'rejected';
        // 已有卡内审核继续取得裁剪前的指令，避免悄悄丢失内容。
        if (host.reviewId?.()) processing.writes = preflight.proposed.flatMap(c => {
          const path = commandPaths([c])[0];
          if (!path) return [];
          const raw = c.args?.at(-1) ?? c.value;
          let value = raw;
          if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { /* 纯文字 */ } }
          return [{type:c.type ?? c.op, path, value:structuredClone(value)}];
        });
        last.assigned = diagnostics.assigned.filter(a=>a.valid).length;
        last.droppedRefs = diagnostics.references.dropped.length + diagnostics.references.pruned.length;
        if (last.assigned) host.log('info', `新对象编号：${diagnostics.assigned.filter(a=>a.valid).map(a => `${a.temp} → ${a.uid}`).join('，')}`);
        for (const item of diagnostics.items) for (const issue of item.issues)
          host.log('warn', `第 ${item.index + 1} 条更新 ${item.path?.join('.') || ''}：${issue.reason}`);
        for (const temp of diagnostics.dangling) host.log('warn', `临时键 ${temp} 未声明，请先新建对象`);
        const ids = { assigned: diagnostics.assigned.filter(a=>a.valid) };
        renames = moveRenames(config, preflight.commands);
        const paths = commandPaths(preflight.commands);
        touched = Array.from(new Set(paths.map(p => core.locate(config, p)).filter(Boolean).map(h => h.key)));
        if (replay) replay.touched = touched;
        stage = 'restore';
        const restore = paths.length ? core.resolveReferences({ store:source, config, variables:stat, paths }).restore : [];
        core.applyRestores(stat, restore);
        commands.splice(0, commands.length, ...preflight.commands);
        const counter = core.getPath(stat, '元信息.序号');
        if (isObj(counter) && preflight.counter) Object.assign(counter, preflight.counter);
        readBack = restore.map(r => ({ collection:r.collection, key:r.key }));
        last.restored = restore.length;
        if (restore.length) host.log('info', `读回了 ${restore.length} 个存档对象`);
        emitDiagnostics(diagnostics);
        return { restored:restore.length, assigned:ids.assigned.length };
      } catch (error) {
        last.error = '读回存档时出错：' + (error?.message || String(error));
        try { host.log('error', last.error, error); } catch { /* 日志失败不影响 MVU */ }
        if (stage === 'read') return stop(readError(), stage);
        return stop({status:'error',code:stage+'-failed',reason:stage === 'restore'
          ? '读回存档对象失败，请核对楼层变量与备份，勿重复提交。' : '更新准备失败，请检查适配配置和 MVU 解析后的指令。'}, stage);
      }
    },

    /**
     * 变量更新结束：存档被删的和离场满期的，把满期的移出变量，到间隔就按编号做一次备份。
     * 用户楼层（用户刚发出消息）再顺手把提示词重算一遍：酒馆是先发「生成前」事件、后把用户这条消息加进聊天的，
     * 生成前算的那一次看不到这条消息；到这里消息已经在聊天里，变量也是移出以后的样子，提示词还没组装。
     */
    onUpdateEnded(variables, before) {
      if (scoped()) return reviewVariables(variables,before);
      return guard('核对变量时出错', () => {
        flushDeleted();
        // 前面「指令解析完」认出 MVU 在重跑旧楼层：不存档，只清空投递口。其余情形认出来的都是最后一层，这里照旧取最后一层
        const previous = interrupted.get(variables);
        interrupted.delete(variables);
        const at = previous?.at || processing;
        if (gate && (!at || (at.variables && at.variables !== variables))) return null;
        const rb = previous?.readBack || readBack, rn = previous?.renames || renames;
        const ids = previous?.touched || touched;
        if (!previous) {
          processing = null;
          readBack = []; renames = []; touched = [];
        }
        if (at && at.old) {
          guard('清空投递口时出错', () => clearInbox(isObj(variables) ? variables.stat_data : null));
          return { skipped: true, floor: at.floor };
        }
        const stat = variables?.stat_data;
        if (!isObj(stat) || !host.getConfig()) {
          if (at?.diagnostics && last.updateDiagnostics === at.diagnostics && at.target?.valid()) {
            const issue = isObj(stat) ? missingConfig() : missingStat();
            Object.assign(at.diagnostics, {stage:'writeback', archiveStatus:'skipped', code:issue.code, reason:issue.reason});
            emitDiagnostics(at.diagnostics);
          }
          return null;
        }
        if (at?.preflightRejected) {
          for (const key of Object.keys(stat)) delete stat[key];
          Object.assign(stat, structuredClone(before?.stat_data || {}));
          last.rejected = true;
          last.commitState = 'rejected';
          last.commit = '插件整批预检未通过，本轮未执行。请查看逐条诊断。';
          host.reviewFailed?.(last.commit, at.floor);
          return {rejected:true, diagnostics:structuredClone(at.diagnostics)};
        }
        const expected = structuredClone(stat);
        delete expected.$internal; // MVU 本轮显示用的临时数据，写回前会移除
        const job = {expected, before: structuredClone(before?.stat_data || {}), rb, rn, touched:ids,mergeBatch:delivered,diagnostics:at?.diagnostics};
        if (!at?.replay) delivered = null;
        const reviewId=host.reviewId?.();
        if(typeof reviewId==='string'&&reviewId&&(at?.replay||!gate||at?.target?.valid())){
          try{
            reviewAt(reviewId,at?.floor??host.getFloor(),job.before,expected,at?.replay,at?.writes);
            if(at?.replay)replay.checked={before:job.before,expected};
          }catch(error){
            for(const k of Object.keys(stat))delete stat[k];
            Object.assign(stat,structuredClone(job.before));
            last.rejected = true;
            last.commitState = 'rejected';
            last.commit = '审核拒绝，变量未写入。';
            if(at?.diagnostics){
              at.diagnostics.stage='review';at.diagnostics.reviewStatus='rejected';
              at.diagnostics.reason=error.message;at.diagnostics.executed='rolled-back';
              if(last.updateDiagnostics===at.diagnostics)emitDiagnostics(at.diagnostics);
            }
            if(at?.replay)replay.error=error;
            else host.reviewFailed?.(error.message,at?.floor??host.getFloor());
            return {rejected:true};
          }
        }
        if (at?.replay) return { skipped: true, replay: true, floor: at.floor };
        if (!gate) return publish({...job, variables});
        if (!at?.target?.valid() || at.variables !== variables) return null;
        const floor = at.floor;
        const stale = !host.isUserFloor?.(floor) && same(job.before, expected) &&
          inspectUpdate(host.getFloorText?.(floor) || '', host.getConfig().repair?.thinkTags).armed;
        if (stale) staleFloor = floor;
        if (same(at.initial, expected)) {
          if (at.diagnostics && last.updateDiagnostics === at.diagnostics) {
            Object.assign(at.diagnostics, {stage:'writeback', archiveStatus:'skipped', code:'unchanged',
              reason:'本层变量与解析前相同，未重复归档。请核对实际变量。'});
            emitDiagnostics(at.diagnostics);
          }
          return {floor, stale, skippedWrite:true};
        }
        last.commitState = 'pending';
        last.commit = '正在核对楼层变量。';
        if (at.diagnostics && last.updateDiagnostics === at.diagnostics) { at.diagnostics.stage='writeback'; at.diagnostics.archiveStatus='pending'; emitDiagnostics(at.diagnostics); }
        gate.wait({...job, config:at.config, target:at.target, initial:at.initial});
        return {floor, stale, pending:true};
      });
    },

    cancelUpdate() {
      proposals = new WeakMap();
      knowledge.reset();
      delivered = proposal = null;
      gate?.reset();
      interrupted = new WeakMap();
      processing = null;
      readBack = []; renames = []; touched = [];
      last.commitState = '';
      last.commit = '';
      last.rejected = false;
      last.updateDiagnostics = null;
      diagnosticsTarget = null;
    },
    checkUpdate() { return gate?.check(); },
    // 卡端已回读的独立确认楼。不能再跑一次同楼回退，回退会删除已经收过的摘要。
    committedFloor() {
      if (scoped()) return null;
      if (!gate || processing || !host.getConfig()) return null;
      if (gate.active()) return gate.check();
      const target = floorTarget(host.context);
      if (!target || target.floor < 1) return null;
      const floor = target.floor, expected = target.read(), before = host.context().chat[floor-1];
      const prev = before?.variables?.[before.swipe_id ?? 0]?.stat_data;
      if (!expected || !prev) return null;
      const s = guard('核对确认楼时出错', () => host.readStore());
      if (!s || s.floorSigs?.[floor] || target.receipt() || s.notes?.summaries?.some(n=>n.floor===floor)) return null;
      if (!target.identify() || !host.getFloorSig?.(floor)) return null;
      const job = {target,expected,before:prev,rb:[],rn:[],touched:[],config:host.getConfig()};
      gate.wait(job);
      return gate.check();
    },


    /**
     * 单独写大总结（§9.28.10）：有等着写的就一件一件发请求，写好的记进仓库。在后台跑、不挡变量更新；同时只跑一份。
     * 失败的记一次，下一次变量更新结束时再试，试满 eventAsk 次放弃。外壳没给 host.generateRaw 时什么都不做。
     * 请求回来时聊天换了（仓库不是同一份）就不记；这件事被撤销了（换 swipe 等）recordEvent 自己会认出来。
     * @returns {Promise<{ written: { key, name, open }[], failed: { open, dropped }[] }>}
     */
    async writeEvents() {
      if (scoped()) return null;
      const done = { written: [], failed: [] };
      if (eventsBusy || typeof host.generateRaw !== 'function') return done;
      eventsBusy = true;
      try {
        for (;;) {
          const config = host.getConfig();
          if (!config || !config.notes || config.summary?.mode === 'keep-original' || !(config.notes.eventAsk > 0)) break;
          const s = getStore();
          const p = nextPendingEvent(s);
          if (!p) break;
          const ask = buildEventRequest({ store: s, config, pending: p, stat: host.getStat?.(), floorText: host.getStoryText?.(p.to) ?? host.getFloorText?.(p.to) ?? '' });
          host.log('info', `单独写大总结：${p.name}（${p.open}，第 ${p.from}–${p.to} 层）`);
          let reply = '';
          let error = '';
          try { reply = String(await host.generateRaw(ask) || ''); } catch (e) { error = e && e.message ? e.message : String(e); }
          if (store !== s) break; // 换了聊天
          // 请求期间可能切换候选、关闭自动存档或改用原卡摘要。迟到的回包不能写入新状态。
          const active = host.getConfig();
          if (scoped() || !active?.notes || active.summary?.mode === 'keep-original' ||
              !(active.notes.eventAsk > 0) || active.notes.event !== config.notes.event ||
              active.notes.open !== config.notes.open || active.notes.path !== config.notes.path) break;
          if (!s.notes?.pending?.includes(p)) {
            host.log('info', `${p.name}（${p.open}）的大总结回来时，这件事已经撤销了，不记`);
            break;
          }
          const data = error ? null : parseEventReply(reply);
          const r = data ? recordEvent({ store: s, config, pending: p, data, stat: host.getStat ? host.getStat() : null }) : null;
          if (r && r.ok) {
            const origin = gate && floorTarget(host.context,p.to);
            const receipt = origin?.receipt();
            const undo = origin && origin.remember({...receipt,version:1,inbox:inboxAt(s,config,p.to)});
            try { host.writeStore(s); }
            catch (err) {
              undo?.();
              delete s.objects[config.notes.event][r.key];
              s.notes.pending.unshift(p);
              throw err;
            }
            done.written.push({ key: r.key, name: r.name, open: p.open });
            host.log('info', `大总结写好了：${r.name}（${r.key}，来自 ${p.open}）`);
            continue;
          }
          if (r && !r.ok && !s.notes.pending.includes(p)) { host.log('info', `${p.name}（${p.open}）的大总结回来时，这件事已经撤销了，不记`); continue; }
          if (r && !r.ok) error = r.reason;
          const f = failEvent({ store: s, config, pending: p });
          host.writeStore(s);
          done.failed.push({ open: p.open, dropped: f.dropped });
          host.log('warn', `${p.name}（${p.open}）的大总结没写成（${error || '回的不是大总结的 JSON'}），${f.dropped ? `试了 ${f.tries} 次，不再写` : '下一次变量更新后再试'}`);
          break;
        }
      } catch (e) {
        try { host.log('error', `单独写大总结时出错：${e && e.message ? e.message : e}`, e); } catch { /* 记日志也失败就算了 */ }
      } finally { eventsBusy = false; }
      return done;
    },

    /**
     * 生成前、用户消息加进聊天后：最近几条消息里提到了已存档的对象，就把它们的存档放进提示词。
     * 外壳在两个时机都调：酒馆的「生成前」（重新生成、换 swipe、继续写时用户消息早就在聊天里）和「用户消息已发出」。
     */
    onGenerate(stat) {
      flushDeleted();
      api.syncManual();
      return guard('准备存档资料时出错', () => buildPrompt(stat));
    },

    /**
     * 酒馆的生成拦截器（manifest 的 generate_interceptor）：组装提示词之前，酒馆把这次要发的聊天记录（副本数组）交过来。
     * 隐藏楼层开着时，从数组前面去掉旧楼层，只留最近 keep 层（开场白按设置另留）；只删数组里的项，不改消息对象，聊天文件不动。
     * 不管开没开，都按最后剩下的楼层把记事重算一遍：别的脚本隐藏了的楼层本来就不在数组里，摘要会补上那一段。
     * 酒馆在拦截器之后才扫世界书、才读扩展提示词，所以这里改的都来得及（1.19.1 public/script.js 的 Generate）。
     * @param chat     酒馆给的数组（会被修改）
     * @param type     生成类型；quiet（别的扩展、斜杠命令在后台发的请求）不动。插件自己补写更新块的那次后台请求，外壳传 'repair'，照常截
     * @param floorOf  item → 这条消息在真聊天里的楼层号（认不出时 -1）
     * @param upTo     补写中间楼层（v0.9 第 13 条，§9.31）：聊天只发到第几层，之后的去掉；这一次插件不放 <记事>、<存档资料>（里面有之后的剧情）
     */
    onIntercept(chat, type, floorOf, upTo) {
      flushDeleted();
      return guard('隐藏楼层时出错', () => {
        const config = host.getConfig();
        if (!config || !Array.isArray(chat) || type === 'quiet') {
          if (scoped()) clearPrompt();
          return null;
        }
        const mid = Number.isInteger(upTo) && upTo >= 0;
        if (mid) {
          const keep = chat.filter(m => { const n = floorOf(m); return !(Number.isInteger(n) && n > upTo); });
          chat.splice(0, chat.length, ...keep);
        }
        const floors = chat.map(m => { const n = floorOf(m); return Number.isInteger(n) ? n : -1; });
        const keepIdx = core.hideKeep(floors, config.hide);
        const dropped = floors.filter((_, i) => !keepIdx.includes(i));
        if (dropped.length) chat.splice(0, chat.length, ...keepIdx.map(i => chat[i]));
        const sent = keepIdx.map(i => floors[i]).filter(n => n >= 0);
        if (mid) { clearPrompt(); last.sent = { floors: sent, dropped: dropped.length, hide: !!config.hide.enabled, upTo }; return { sent, dropped: dropped.length, upTo }; }
        buildPrompt(undefined, sent);
        last.sent = { floors: sent, dropped: dropped.length, hide: !!config.hide.enabled };
        return { sent, dropped: dropped.length };
      });
    },

    /**
     * 额外模型那次请求（MVU 的「额外模型解析」）：它只带最近 n 层聊天（MVU 设置里的 max_chat_history），
     * 而放进提示词的 <记事> 是按主模型的发送范围算的——主模型看得到的楼层，摘要就不再放，结果额外模型两头都看不到（已知问题 6）。
     * 这里按「它实际带的最近 n 层」重算一遍 <记事>，换掉请求里原来的那一段；主请求不动。
     * messages = 这次请求的消息数组（会被修改）；n = 额外模型带的聊天层数。没有 <记事>、n 不对、外壳没给可见楼层时什么都不做。
     */
    confirmPrompt(messages) {
      if (scoped()) {
        if (Array.isArray(messages)) filterRequest(messages,false);
        return;
      }
      // 同一条消息的连续文本分块可以拼回，不能跨消息或图片拼出一份“已送达”的材料。
      const contains = content => {
        if (typeof content === 'string') return content.includes(proposal.text);
        if (!Array.isArray(content)) return false;
        let run = '';
        for (const part of content) {
          if (typeof part?.text === 'string') run += part.text;
          else {
            if (run.includes(proposal.text)) return true;
            run = '';
          }
        }
        return run.includes(proposal.text);
      };
      const sent = proposal && (Array.isArray(messages)
        ? messages.some(m => contains(m?.content)) : contains(messages));
      delivered = sent ? proposal.batch : null;
    },
    onExtraRequest(messages, n) {
      if (scoped() && Array.isArray(messages)) return filterRequest(messages,true,n);
      return guard('给额外模型重算记事时出错', () => {
        const config = host.getConfig();
        if (!config || !Array.isArray(messages) || !Number.isInteger(n) || n < 1 || typeof host.getVisibleFloors !== 'function') return null;
        // 限量模式沿用已经计量的整段，避免额外解析临时扩充图鉴或摘要超出预算。
        if (Object.hasOwn(config,'retrieval')) return null;
        const floors = host.getVisibleFloors();
        if (!Array.isArray(floors)) return null;
        const sent = floors.slice(-n);
        const msgs = host.getMessages();
        const notes = buildNotesBlock({
          store: getStore(), config, sent, semantic,
          text: core.buildScanText(msgs, config.recall.scanDepth),
          latest: core.buildScanText(msgs, 1),
        });
        const replaced = swapNotesBlock(messages, notes.text);
        if (replaced) offerBatch(notes,notes.text);
        if (replaced) host.log('info', `额外模型那次请求：<记事> 按它实际带的最近 ${n} 层重算（第 ${sent[0]}–${sent[sent.length - 1]} 层），换了 ${replaced} 处`);
        // 图鉴：生成前挑的那些 + 这轮回复里写到名字的模板（§9.28.3 模板的第二个时机：额外模型写变量时能照着模板）
        let dexSwapped = 0;
        if (!config.views && config.dex && config.dex.enabled) {
          const picked = pickDex({ store: getStore(), config, card: getCard(), variables: host.getStat() || {}, text: core.buildScanText(msgs, config.recall.scanDepth) });
          const found = templatesInText({ store: getStore(), config, card: getCard(), text: core.buildScanText(msgs, 1) });
          const have = new Set(picked.templates.map(t => t.id));
          const more = found.templates.filter(t => !have.has(t.id));
          picked.templates.push(...more);
          picked.templatesTotal += more.length;
          dexSwapped = swapDexBlock(messages, formatDex(picked, config).text);
          if (more.length) host.log('info', `额外模型那次请求：按这轮回复的文字多放了 ${more.length} 个模板：${more.map(t => t.name).join('、')}`);
        }
        return { replaced, sent, dexSwapped };
      });
    },

    /**
     * 删楼事件先攒着，等酒馆删完再对齐（已知问题 12）：酒馆的 /del N、/cut 是一条一条从前往后删的，每删一条发一次「消息已删除」。
     * 删到一半那一刻，后面还没删的楼层看上去像是「中间少了一层」，马上对齐就会误记成删了中间楼层、编号也会错开。
     * 所以每来一次只重新计时，安静 wait 毫秒后才按最后一次的楼层数对齐一次；在那之前插件要用仓库（生成、变量更新、换 swipe、
     * 打开面板）就先 flushDeleted() 立刻对齐。换聊天时还没对齐的直接丢掉（那时聊天已经换了，对齐会写进别的聊天；
     * 再打开原来那段聊天时，打开时的对齐会把末尾多出来的那段回退掉）。
     */
    onDeletedLater(chatLength, wait = DELETE_SETTLE_MS) {
      api.cancelUpdate();
      if (scoped()) return null;
      pendingDelete = chatLength;
      if (deleteTimer !== null) clearTimer(deleteTimer);
      deleteTimer = setTimer(() => { deleteTimer = null; flushDeleted(); }, wait);
      return { pending: true };
    },
    /** 有攒着的删楼就马上对齐（没有就什么都不做，返回 null） */
    flushDeleted() { return flushDeleted(); },

    /** 删楼之后：chatLength 是删完以后的楼层数。只删了末尾就丢掉那之后的记录；删了中间的就对齐楼层号并记下哪一段没了 */
    onDeleted(chatLength) {
      api.cancelUpdate();
      if (scoped()) return null;
      dropPendingDelete();
      return guard('回退存档时出错', () => {
        const config = host.getConfig();
        if (!config || !Number.isInteger(chatLength) || chatLength < 0) return null;
        const s = gate ? core.repairStore(host.readStore()) : getStore();
        const sigs = typeof host.getChatSigs === 'function' ? host.getChatSigs() : null;
        const r = core.reconcileFloors(s, sigs, chatLength, config);
        host.writeStore(s);
        store = s;
        // 末尾撤回可能删掉唯一的补记节点。只在最后一层确有变量时补回。
        if (chatLength && host.getLatestStat?.()?.floor === chatLength - 1) api.syncManual();
        if (staleFloor >= chatLength) staleFloor = -1;
        if (r.mode === 'middle' && r.deleted.length) {
          host.log('warn', `中间楼层被删除：原来的第 ${r.deleted.join('、')} 层${r.summaries.length ? `，对应摘要 ${r.summaries.join('、')} 已标记` : ''}；之后的楼层号已对齐`);
          // 删的那一刻也弹一条提示（控制台里的状态说明要打开页面才看得到）；宿主没给 notify 就只记日志
          if (typeof host.notify === 'function') {
            host.notify('warning', `检测到删除了中间楼层（原来的第 ${r.deleted.join('、')} 层）。${r.summaries.length ? `对应的摘要 ${r.summaries.join('、')} 标为「楼层已删除」，` : ''}之后的楼层号已自动对齐，存档没有丢。可以在存档查看页的「摘要」里看到。`);
          }
        }
        return { from: chatLength, mode: r.mode, deleted: r.deleted, summaries: r.summaries };
      });
    },

    /** 换 swipe：这一层要重来，丢掉这一层及之后的记录 */
    onSwiped(floor) {
      api.cancelUpdate();
      if (scoped()) return null;
      flushDeleted();
      return guard('回退存档时出错', () => {
        if (!host.getConfig() || !Number.isInteger(floor) || floor < 0) return null;
        const s = gate ? core.repairStore(host.readStore()) : getStore();
        const target = gate && floorTarget(host.context);
        const atFloor = s.notes?.summaries?.filter(n => n.floor === floor) || [];
        const active = atFloor.filter(n => !n.gone);
        const copies = host.context?.().chat[floor]?.mvk_archive_notes;
        if (gate && (target?.floor !== floor || (active.length &&
            !Object.values(copies || {}).some(copy => matchesNotes(copy, active))))) {
          last.commitState = 'unverified';
          last.commit = '切换的不是末楼或原摘要缺少匹配副本。已保留原档，摘要归属待核对，请先备份再检查原回复。';
          host.notify?.('warning',last.commit);
          return null;
        }
        core.rollback(s, floor, host.getConfig());
        if (gate && atFloor.length) repairNotes(s).summaries.push(...atFloor.filter(n => n.gone));
        if (target?.floor === floor && target.read() && host.getConfig().notes) restoreNotes(s, target);
        host.writeStore(s);
        store = s;
        if (staleFloor >= floor) staleFloor = -1;
        return { from: floor };
      });
    },

    /** 换了聊天或换了卡：手里的仓库作废，下次用时重新读；提示词里的存档资料撤掉 */
    reload() {
      api.cancelUpdate();
      replay = null;
      store = null;
      card = null;
      semantic = null;
      Object.assign(last, blank());
      touched = [];
      readBack = [];
      renames = [];
      staleFloor = -1;
      aligned = null;
      dropPendingDelete();
      guard('撤掉存档资料时出错', clearPrompt);
    },

    /** 向量化（§9.30）：外壳在生成前找回来的结果交进来，接着拼提示词时和关键词命中的一起用；null = 这一轮不用 */
    setSemantic(picks) { semantic = picks && typeof picks === 'object' ? picks : null; },
    /** 向量化要的材料：这段聊天的仓库和配置。自动存档关着（没有配置）时给 null */
    vectorSource() { return guard('读取存档时出错', () => currentReadSource()); },
    mirror(floor) {
      return guard('生成只读镜像时出错', () => {
        const source=currentReadSource(floor === undefined ? 'current' : 'history');
        if (!source) return null;
        const text = floor === undefined ? core.buildScanText(host.getMessages(),source.config.recall.scanDepth) : '';
        return buildMirror({...source,text,semantic,floor});
      }) ?? null;
    },

    /** 最近一次干了什么（给控制台显示） */
    status() {
      const diagnostics=api.inspectUpdate();
      return { ...last, updateDiagnostics:diagnostics.items?diagnostics:null, staleFloor, aligned };
    },
    inspectUpdate({chatId, floor, swipeId} = {}) {
      if (scoped()) return unavailable();
      const c=host.context?.(), target=diagnosticsTarget;
      if (!last.updateDiagnostics) {
        if (c && !target && !floorTarget(host.context)) return missingTarget();
        return {status:'empty',code:'no-update',reason:'本页尚无本轮诊断，请核对 MVU 解析事件是否已触发。'};
      }
      if (c && (!target || !target.valid() ||
          chatId !== undefined && chatId !== c.getCurrentChatId?.() ||
          floor !== undefined && floor !== target.floor ||
          swipeId !== undefined && swipeId !== (c.chat[target.floor]?.swipe_id ?? 0)))
        return {status:'stale',code:'target-changed',reason:'聊天、楼层或候选与诊断不符，请核对当前回复。'};
      return structuredClone(last.updateDiagnostics);
    },
    updateReadiness({path} = {}) {
      try {
        const result = probe(path);
        if (result.status !== 'ready') return result;
        return {status:'ready', ...(result.warning && {warning:result.warning})};
      } catch { return {status:'error',code:'prepare-failed',reason:'检查失败，请核对当前聊天和适配配置。'}; }
    },
    preflightUpdate({commands, atomic=false} = {}) {
      try {
        const ready = probe();
        if (ready.status !== 'ready') return ready;
        const {config, stat, source, warning} = ready;
        const c=host.context?.(), meta=c?.characters?.[c.characterId]?.data?.extensions?.mvk_archive || {};
        const result=prepareUpdate({config,stat,store:source,commands,floor:host.getFloor(),atomic,
          meta:{...meta,upFull:!!stat.手机补充}});
        if (warning) result.diagnostics.warning = warning;
        return {status:result.diagnostics.status,commands:result.commands,diagnostics:result.diagnostics};
      } catch(error) {return {status:'error',code:'preflight-failed',reason:error.message};}
    },

    /**
     * 打开了一段聊天（换聊天之后，在 reload 之后调）：马上读一次仓库，仓库比聊天多出来的那段（分支、检查点抄过来的）当场回退掉。
     * 不等到下一次生成才读，这样查看页、控制台一打开看到的就是对齐以后的。自动存档关着时不碰仓库。
     */
    open() {
      if (scoped()) return null;
      return guard('读取存档时出错', () => {
        const config = host.getConfig();
        if (!config) return null;
        const s = getStore();
        const target = gate && floorTarget(host.context);
        if (target && config.notes && policy(host.context()).confirmed !== true) {
          const actual = target.read(), receipt = target.receipt();
          if (actual && receipt?.version === 1 && receipt.pending != null) {
            const before = host.context().chat[target.floor-1];
            const prev = before?.variables?.[before.swipe_id ?? 0]?.stat_data || {};
            if (receipt.before === stringHash(JSON.stringify(prev)) &&
                receipt.pending === stringHash(JSON.stringify(actual)) && Array.isArray(receipt.touched) &&
                receipt.config === stringHash(JSON.stringify(config))) {
              const job = {target, expected:actual, before:prev, rb:[], rn:[], touched:receipt.touched, config,mergeBatch:receipt.mergeBatch};
              gate.wait(job);
              gate.check();
              return aligned;
            }
            last.commit = '变量已变更，待交摘要的来源待核对。';
            last.commitState = 'unverified';
            return aligned;
          } else if (actual && restoreNotes(s, target)) host.writeStore(s);
          const box = core.getPath(actual,config.notes.path);
          const count = (box?.[config.notes.summary]?.length || 0) + Object.keys(box?.[config.notes.experience]||{}).length;
          if (count) {
            last.commitState = 'unverified';
            last.commit = '变量已更新，仍有摘要待归档（' + count + ' 条），来源待核对。';
            return aligned;
          }
        }
        api.syncManual();
        return aligned;
      });
    },

    /**
     * 比对补记（规格书 §9.28.7）：玩家手动改了变量（不经过 MVU 的更新，没有事件），拿最新一层变量和存档比，不一样的记一个「手动」节点。
     * 外壳在生成前、打开聊天、外部通知时调。MVU 正在处理一轮更新（指令解析完、还没结束）时不比。
     */
    syncManual({swipedFloor} = {}) {
      if (scoped()) return null;
      if (gate?.active()) return gate.check();
      if (last.commitState === 'unverified') return null;
      return guard('比对补记时出错', () => {
        const config = host.getConfig();
        if (!config || processing || typeof host.getLatestStat !== 'function') return null;
        const now = host.getLatestStat();
        if (!now || !isObj(now.data) || !Number.isInteger(now.floor) || now.floor < 0) return null;
        // 空根尚未就绪，不能在生成前把上一楼的在场对象全部补记成删除。
        if (!Object.keys(now.data).length || host.context?.().chat?.[now.floor]?.is_system) return null;
        const s = gate ? core.repairStore(host.readStore()) : getStore();
        const r = core.syncManual({ store: s, config, stat: now.data, floor: now.floor });
        // 切候选会回退本楼备份。仅在原回复核对通过、快照已更新后重建。
        const backedUp = swipedFloor === now.floor && s.floorSigs?.[now.floor] &&
          s.floorSigs[now.floor] === host.getFloorSig?.(now.floor) && core.periodicBackup(s, config, now.floor);
        if (!r.changed.length) {
          if (backedUp) { host.writeStore(s); store = s; }
          return { changed: [], floor: now.floor };
        }
        const draft = gate ? repairCardDex(structuredClone(host.readCardDex?.() || {})) : getCard();
        const dx = dexOnUpdate({ store: s, config, stat: now.data, floor: now.floor, card: draft });
        host.writeStore(s);
        store = s;
        card = draft;
        if (dx.cardChanged) saveCard();
        host.log('info', `比对补记：第 ${now.floor} 层有 ${r.changed.length} 个对象与存档不同，来源未确认。已记录 ${r.changed.map(c => `${c.collection}/${c.key}`).join('、')}`);
        return { changed: r.changed, floor: now.floor };
      });
    },

    /**
     * 补写中间楼层（v0.9 第 13 条，§9.31）。beginReplay(N) 之后外壳让 MVU 执行补好的第 N 层（事件照常进来，按第 N 层换编号、读回，不存档）；
     * 外壳把之后各层的变化叠好、写进最后一层以后调 endReplay：第 N 层补出来的摘要按楼层插进仓库，最后一层和存档不一样的对象记「补写重演」节点。
     * 中途失败调 endReplay() 不带参数，只退出重演模式。
     */
    beginReplay(floor) { if (scoped()) throw Error('请由卡端核对重演'); replay = Number.isInteger(floor) ? { floor, touched: [] } : null; },
    // 补写和后续每一层都在副本上按原楼核对。任何一层拒绝，调用方不可写回末楼。
    replayChecked(floor, before, statN, start, steps) {
      if (replay?.floor !== floor) throw Error('补写目标已切换');
      if (replay.error) throw replay.error;
      const id=host.reviewId?.();
      if (typeof id!=='string'||!id) return replayStats(start,steps);
      // 兼容没有发出更新结束事件的解析器，核对最终实际返回的变量。
      if (!same(replay.checked?.before,before)||!same(replay.checked?.expected,statN))
        reviewAt(id,floor,before,statN,true);
      return replayStats(start,steps,(n,prev,cur)=>reviewAt(id,n,prev,cur,true));
    },
    endReplay(args) {
      const r = replay;
      replay = null;
      processing = null;
      if (!r || r.error || !args) return null;
      return guard('记补写重演时出错', () => {
        const config = host.getConfig();
        const { statN, lastFloor, lastStat } = args;
        if (!config || !isObj(lastStat) || !Number.isInteger(lastFloor)) return null;
        const s = gate ? core.repairStore(host.readStore()) : getStore();
        const summaries = isObj(statN) ? insertSummaries({ store: s, config, stat: statN, floor: r.floor, touched: r.touched }) : 0;
        if (config.notes?.experience && isObj(statN)) {
          const result = {archived:[],evict:[]};
          const sig = host.getFloorSig?.(r.floor) || '';
          collectExperiences({store:s,config,stat:statN,floor:r.floor,sig,result});
          if (sig) s.floorSigs[r.floor] = sig;
          for (const issue of result.invalid || []) host.log('warn','补写经历 '+issue.key+' 失败，'+issue.error);
        }
        const m = core.syncManual({ store: s, config, stat: lastStat, floor: lastFloor, reason: 'repair' });
        const draft = gate ? repairCardDex(structuredClone(host.readCardDex?.() || {})) : getCard();
        const dx = m.changed.length && dexOnUpdate({ store: s, config, stat: lastStat, floor: lastFloor, card:draft });
        host.writeStore(s);
        store = s;
        card = draft;
        if (dx.cardChanged) guard('保存卡图鉴时出错',saveCard);
        host.log('info', `补写第 ${r.floor} 层后重演到第 ${lastFloor} 层：补进 ${summaries} 条摘要，${m.changed.length} 个对象记了「补写重演」节点${m.changed.length ? `（${m.changed.map(c => `${c.collection}/${c.key}`).join('、')}）` : ''}`);
        return { summaries, changed: m.changed };
      });
    },
    replaying: () => !!replay,

    /**
     * 校正写进了最新一层的变量（§9.28.2c）：外壳已经用 MVU 写好变量（那次执行的事件外壳自己挡掉了，不会走 onUpdateEnded），
     * 这里给改到的对象在那一层记「校正写入」节点，再存仓库。stat = 写进去的 stat_data；floor = 写到哪一层。
     */
    correct({ stat, floor, targets }) {
      if (scoped()) return null;
      return guard('记校正时出错', () => {
        const config = host.getConfig();
        if (!config || !isObj(stat) || !Number.isInteger(floor) || floor < 0) return null;
        const s = getStore();
        const r = core.recordCorrect({ store: s, config, stat, floor, targets });
        host.writeStore(s);
        if (r.changed.length) host.log('info', `第 ${floor} 层：校正写入 ${r.changed.map(c => `${c.collection}/${c.key}`).join('、')}`);
        return r;
      });
    },

    /** 这张卡通用的图鉴（给控制台、图鉴页面用；改了以后调 saveCardDex） */
    cardDex() { if (scoped()) return null; return guard('读取图鉴时出错', getCard); },
    /** 同名检查（第 22c 条）：资料库「待处理」用的列表 */
    dupes() {
      if (scoped()) return null;
      return guard('读取待处理时出错', () => { const config = host.getConfig(); return config ? listDupes({ store: getStore(), config, stat: host.getStat() || {} }) : []; }) || [];
    },
    /** 待处理条数（「以后再说」的不算）：悬浮球红点、扩展面板入口用 */
    dupeCount() { if (scoped()) return 0; return guard('读取待处理时出错', () => (host.getConfig() ? dupeCount(getStore()) : 0)) || 0; },
    /**
     * 处理一组待处理（core/dupes.mjs 的 resolveDupe）。要改变量的：用 host.writeLatestStat(floor, stat) 写进最新一层（不新建楼层），
     * 被删的在存档里记「被删除」，改到的记「同名处理」。写变量失败时待处理、忽略都不变。
     * @returns {Promise<{ ok, reason? }>}
     */
    async resolveDupe(args) {
      if (scoped()) return null;
      const config = host.getConfig();
      if (!config) return { ok: false, reason: '这张卡没开自动存档' };
      const s = getStore();
      const latest = typeof host.getLatestStat === 'function' ? host.getLatestStat() : null;
      const floor = latest && Number.isInteger(latest.floor) ? latest.floor : -1;
      const stat = latest && isObj(latest.data) ? JSON.parse(JSON.stringify(latest.data)) : {};
      const saved = JSON.stringify(s.dupes || {});
      const r = resolveDupe({ ...args, store: s, config, stat });
      if (!r.ok) return r;
      try {
        if (r.statChanged) {
          if (floor < 0 || typeof host.writeLatestStat !== 'function') throw new Error('这段聊天里还没有变量，或者写不了变量（没有 MVU）');
          await host.writeLatestStat(floor, stat);
        }
      } catch (e) {
        s.dupes = JSON.parse(saved);
        return { ok: false, reason: e && e.message ? e.message : String(e) };
      }
      // 写变量要等一会儿（MVU 写入、存聊天）：这期间换了聊天的，不能把这段聊天的仓库写进新聊天（12-13 自检）
      if (store !== s) return { ok: false, reason: '处理中途换了聊天，没有记进存档；回到那段聊天再看一次待处理' };
      const at = floor >= 0 ? floor : 0;
      for (const x of r.removed) {
        core.recordObject(s, config, x.collection, x.key, x.data, at, 'removed');
        if (s.tracking[x.collection]) delete s.tracking[x.collection][x.key];
      }
      for (const w of r.archiveWrites) core.recordObject(s, config, w.collection, w.key, w.data, at, 'dupe');
      const targets = r.changed.filter(c => c.collection);
      if (targets.length) core.recordCorrect({ store: s, config, stat, floor: at, targets, reason: 'dupe' });
      host.writeStore(s);
      host.log('info', `同名处理（${args.action}）：删 ${r.removed.map(x => x.key).join('、') || '无'}；改 ${[...targets, ...r.archiveWrites].map(x => x.key).join('、') || '无'}`);
      return r;
    },
    /** 读取口（第 22 条）：给 EJS、世界书用的只读接口，每次调用现取此刻的存档、配置、变量 */
    readApi() {
      const read = createReadApi(() => {
        if (scoped()) return knowledge.snapshot();
        const config = host.getConfig();
        if (!config) return {config:null};
        const store = host.readSnapshotStore ? host.readSnapshotStore() : host.readStore();
        return store ? { store, config, variables: host.getStat() || {}, card: host.readCardDex?.() || {} } : null;
      }, () => {
        if (scoped()) return knowledge.snapshot();
        // 初次 getStore 可能执行分支对齐并回写。诊断只看当前聊天的副本。
        const snapshot = host.readSnapshotStore ? host.readSnapshotStore() : host.readStore();
        return snapshot ? { store: snapshot, config: host.getConfig() } : null;
      });
      function activeSnapshot() {
        if (scoped()) return knowledge.snapshot();
        const store = host.readSnapshotStore ? host.readSnapshotStore() : host.readStore();
        const sigs = host.getChatSigs?.();
        if (!store || (sigs && Object.entries(store.floorSigs||{}).some(([f,s])=>s && sigs[f]!==s))) return null;
        return {store,config:host.getConfig(),variables:host.getStat()||{},card:host.readCardDex?.()||{}};
      }
      // 只给出当前分支可补读的编号，正文仍由 browse 按调用方视角裁剪。
      return Object.freeze({...read, knowledge:knowledge.api,
        capabilities: () => structuredClone(UPDATE_CONTRACT),
        updateReadiness: options => api.updateReadiness(options),
        inspectUpdate: options => api.inspectUpdate(options),
        preflightUpdate: options => api.preflightUpdate(options),
        checkEmptyFields(options) {
          try {
            const source = currentReadSource('current');
            return source ? inspectEmptyFields(source, options) : {status:'unavailable', blocked:false};
          } catch { return {status:'error', blocked:false}; }
        },
        format(list,tier) {
          if (!scoped()) return read.format(list,tier);
          // 上一视角留下的 via 文案不能由调用方带回。
          const rows = [list].flat().map(x=>typeof x === 'string' ? x : {key:x?.key,tier:x?.tier});
          return read.format(rows,tier);
        },
        offstage({collections,floor}={}) {
        try {
          if(!Array.isArray(collections)||!Number.isInteger(floor)||floor<0)return {status:'invalid'};
          const snap=activeSnapshot();
          if(!snap?.config)return {status:'unavailable'};
          const rows=[];
          for(const col of snap.config.collections){
            if(col.inbox||!collections.includes(col.id))continue;
            for(const [id,entry] of Object.entries(snap.store.objects?.[col.id]||{})){
              const last=core.latestOf(entry);
              if(last&&last.floor<=floor&&['absent','overflow','ondemand'].includes(last.reason))
                rows.push({id,collection:col.id,floor:last.floor});
            }
          }
          return {status:'ok',rows};
        }catch{return {status:'error'};}
      }, experiences(id,options) {
        try {
          const snapshot = activeSnapshot();
          return snapshot ? experiences(snapshot,id,options) : {status:'unavailable'};
        } catch {return {status:'error'};}
      }, trace(id,edges,limit){
        try {
          const snapshot = activeSnapshot();
          return snapshot ? traceObject(snapshot,id,edges,limit) : {status:'unavailable'};
        } catch { return {status:'error'}; }
      }});
    },
    saveCardDex() { if (scoped()) return null; return guard('保存图鉴时出错', saveCard); },

    /**
     * 资料库的图鉴页面改图鉴（§9.28.2b、§9.28.12）：fn(仓库, 配置, 这张卡通用) 在这里面改，改完存仓库；
     * fn 返回 { ok: false } 时什么都不存；返回 { cardChanged: true } 时也存「这张卡通用」。
     * 自动存档关着（没有配置）时只能改「这张卡通用」，仓库给一个空的、不存。返回 fn 的结果；出错返回 null。
     */
    editDex(fn) {
      if (scoped()) return null;
      return guard('改图鉴时出错', () => {
        const config = host.getConfig();
        const s = config ? getStore() : core.createStore();
        const r = fn(s, config, getCard()) || {};
        if (r.ok === false) return r;
        if (config) host.writeStore(s);
        if (r.cardChanged) saveCard();
        return r;
      });
    },

    /** 记事现在各有多少条（没有记事的卡返回 null） */
    notes() { if (scoped()) return null; flushDeleted(); return guard('读取记事数量时出错', () => { const c = host.getConfig(); return c ? notesStatus(getStore(), c) : null; }); },

    /** 这段聊天里删掉过的中间楼层（最近的在后） */
    gaps() { if (scoped()) return []; flushDeleted(); return guard('读取删楼记录时出错', () => (host.getConfig() ? getStore().gaps.map(g => ({ ...g })) : [])) || []; },
  });
}
