// MVU 变量库管理插件 · 扩展入口（v0.4，外壳第一、二步）
// 已经做了什么：
//   1. 在酒馆「扩展」页里放一个控制台：版本与更新、当前角色卡的检查结果、变量面板开关、两个只读页面的入口。
//   2. 打开页面时检查一次有没有新版本，有就提示。
//   3. 在聊天界面的魔法棒菜单里放「变量面板」入口（开关打开时才显示）。
//   4. （第二步）给卡装预设、撤回、导出备份、用备份还原。安装从不改原卡：先复制一份，只改副本。写卡逻辑在 shell/cardio.mjs。
//   5. （第三步）自动存档：接 MVU 的事件做存档、移出、读回，生成前把被提到的存档放进提示词，仓库存进聊天变量。逻辑在 shell/runtime.mjs。
//   6. 楼层里的入口条：回复下面直接有「变量面板」「存档」两个入口，最新一层带变量的回复下面直接展开变量面板。界面在 ui/inline.mjs。
//   7. 控制台的说明文字默认收起（「说明」「检查结果」点开才看），版面只露出状态和操作。
//   8. （第 5 步 5a）控制台搬进一个弹窗页面（ui/console.mjs）：角色卡、设置、存档、图鉴、模型接口五个页签；
//      「角色卡」里可以选任何一张卡来检查、安装、改设置；「存档」就是只读的查看页；图鉴编辑、模型接口还是占位。
//      扩展页里的抽屉只留入口：版本与更新、一行状态、「打开控制台」。
//   9. 打开控制台的入口：扩展页的抽屉是默认入口、一直在；魔法棒菜单的「MVU 控制台」和悬浮球（ui/ball.mjs，能拖、松手贴边、平时缩进去一半）
//      可选、能在抽屉里关；另有 /mvk 斜杠命令（能写进快速回复 QR 的按钮）
//      和 mvu_archive_kit_open 事件（酒馆助手脚本的按钮里 eventEmit 它）。
//  10. （5c）资料库单独一个窗口：变量面板、存档（只读）、图鉴（能改）、备份（只读），只看当前聊天。控制台只管设置和卡，
//      分「这张卡」（角色卡、卡设置）、「通用」（默认设置、模型接口）两组。抽屉两个按钮；魔法棒两项；悬浮球点开弹两个子入口。
// 还没做什么：AI 助手界面（所以卡自己带 MVU 变量的卡还没法自动写出适配配置）、适配配置的编辑界面。
// 状态：第一步（1～3）和第二步（4）驾驶员在真实酒馆里试过（第二步的撤回修过一次，修后驾驶员反馈没问题）；
//       第三步（5）驾驶员反馈能正常运作（口头结论）；楼层里的入口条（6）只做过离线测试。
// 只用 SillyTavern.getContext() 提供的公开内容，不直接引用酒馆内部模块。

import { createAutoUpdater, extensionNameFromUrl } from './core/updater.mjs';
import { inspectCard, removeInjection, SUMMARY_MODE_LABELS, META_KEY } from './core/cardkit.mjs';
import { normalizeConfig } from './core/core.mjs';
import * as settings from './core/settings.mjs';
import { mountViewer } from './ui/viewer.mjs';
import { createConsoleDialog } from './ui/console.mjs';
import { createFloatBall, normalizeBallPos } from './ui/ball.mjs';
import { mountStatusPanel } from './ui/status.mjs';
import { EXTENSION_ID, STORE_KEY, MVU_UPDATE_ENDED, MVU_COMMAND_PARSED, latestStatData, readStore, cardOf, activeKeysOf, describeInspection, presetLabel } from './shell/host.mjs';
import { createRuntime } from './shell/runtime.mjs';
import { createRepairer } from './shell/repair.mjs';
import { inspectUpdate, parseTagInput } from './core/repair.mjs';
import { statAt } from './shell/host.mjs';
import { createInlineBars } from './ui/inline.mjs';
import { installPreset, uninstallPreset, exportBackup, restoreFromBackup, previewInstall, toWorldEntry } from './shell/cardio.mjs';
import { mountDexPage } from './ui/dexpage.mjs';
import { MVU_PRESETS } from './core/mvupreset.mjs';

const BASE = new URL('.', import.meta.url);
const LOG = '[存档插件]';
const ctx = () => globalThis.SillyTavern.getContext();
const cleanups = [];

function el(tag, cls, txt) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined && txt !== null) n.textContent = String(txt);
  return n;
}
function button(label, onClick) {
  const b = el('div', 'menu_button menu_button_icon mvk-btn', label);
  b.setAttribute('role', 'button');
  b.tabIndex = 0;
  const run = () => { Promise.resolve().then(onClick).catch(e => { console.error(LOG, e); toast('error', e.message || String(e)); }); };
  b.addEventListener('click', run);
  b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(); } });
  return b;
}
function toast(level, message) {
  const t = globalThis.toastr;
  if (t && typeof t[level] === 'function') t[level](message, '存档插件');
  else console.log(LOG, message);
}
function on(eventName, handler) {
  const { eventSource } = ctx();
  if (!eventName || !eventSource) return;
  eventSource.on(eventName, handler);
  cleanups.push(() => eventSource.removeListener(eventName, handler));
}

// ───────── 设置的存取（按角色卡保存，放在酒馆的扩展设置里） ─────────
function profiles() {
  const all = ctx().extensionSettings;
  if (!all[EXTENSION_ID] || typeof all[EXTENSION_ID] !== 'object') all[EXTENSION_ID] = {};
  all[EXTENSION_ID].profiles = settings.repairProfiles(all[EXTENSION_ID].profiles);
  return all[EXTENSION_ID].profiles;
}
const saveSettings = () => ctx().saveSettingsDebounced();

// ───────── 当前这张卡、这段聊天的情况 ─────────
const state = { cardId: '', card: null, inspection: null, bare: null, stat: null, floor: -1, panel: null, manifest: null, update: null };

async function refreshState() {
  const c = ctx();
  try { if (typeof c.unshallowCharacter === 'function' && c.characterId !== undefined) await c.unshallowCharacter(c.characterId); } catch (e) { console.debug(LOG, '补全角色数据失败', e); }
  const found = cardOf(c.characters, c.characterId);
  const latest = latestStatData(c.chat);
  state.cardId = found ? found.id : '';
  state.card = found ? found.card : null;
  state.stat = latest ? latest.data : null;
  state.floor = latest ? latest.floor : -1;
  state.inspection = found ? inspectCard(found.card, { statData: latest ? latest.data : undefined }) : null;
  // 「如果要装」用的检查：先把本插件自己的东西去掉再看，也不看聊天里的变量（装好以后要开新聊天）
  state.bare = found ? inspectCard(removeInjection(found.card)) : null;
  const profile = state.cardId ? settings.resolveProfile(profiles(), state.cardId, state.card).profile : null;
  state.profile = profile;
  state.panel = settings.resolveStatusPanel(profile, state.inspection);
  state.archive = settings.resolveArchive(profile);
  cfgCache = null; // 角色数据可能刚补全，让自动存档重新取一次配置
  state.layout = state.panel.enabled ? await panelLayout() : null;
  await refreshView();
}

// ───────── 控制台看的是哪张卡（第 5 步 5a）：默认跟着当前聊天；在「角色卡」页签里可以换成别的卡 ─────────
// 换卡只影响控制台（检查、安装、撤回、备份、按卡的设置），不影响聊天、楼层里的入口条和自动存档。
let pickedId = '';
const view = { cardId: '', card: null, inspection: null, bare: null, profile: null, panel: null, archive: null, current: true };
async function refreshView() {
  const c = ctx();
  const list = Array.isArray(c.characters) ? c.characters : [];
  const idx = pickedId && pickedId !== state.cardId ? list.findIndex(ch => ch && ch.avatar === pickedId) : -1;
  if (idx < 0) {
    if (pickedId && pickedId !== state.cardId) pickedId = ''; // 那张卡不在了（删了、改名了）：回到当前聊天的卡
    Object.assign(view, { cardId: state.cardId, card: state.card, inspection: state.inspection, bare: state.bare, profile: state.profile, panel: state.panel, archive: state.archive, current: true });
    return;
  }
  try { if (typeof c.unshallowCharacter === 'function') await c.unshallowCharacter(idx); } catch (e) { console.debug(LOG, '补全角色数据失败', e); }
  const found = cardOf(c.characters, idx);
  const profile = found ? settings.resolveProfile(profiles(), found.id, found.card).profile : null;
  const inspection = found ? inspectCard(found.card) : null;
  Object.assign(view, {
    cardId: found ? found.id : '', card: found ? found.card : null, inspection, bare: found ? inspectCard(removeInjection(found.card)) : null,
    profile, panel: settings.resolveStatusPanel(profile, inspection), archive: settings.resolveArchive(profile), current: false,
  });
}

// ───────── 楼层里的入口条（界面在 ui/inline.mjs） ─────────
const bars = createInlineBars({
  document,
  getChat: () => ctx().chat,
  getOptions: () => ({ panel: !!(state.cardId && state.panel && state.panel.enabled), archive: !!(state.cardId && state.archive && state.archive.enabled) }),
  getStat: floor => statAt(ctx().chat, floor),
  getLayout: () => state.layout || null,
  openPanel(floor) { openLibrary('panel', { floor }); }, // 看指定那一层的变量；不跟着新消息刷新
  openViewer() { openLibrary('archive'); },
  isCollapsed: () => !!(ctx().extensionSettings[EXTENSION_ID] || {}).inlineCollapsed,
  setCollapsed(value) {
    profiles(); // 确保设置对象在
    const own = ctx().extensionSettings[EXTENSION_ID];
    if (!!own.inlineCollapsed === !!value) return;
    own.inlineCollapsed = !!value;
    saveSettings();
  },
});

// ───────── 第三步：自动存档（逻辑在 shell/runtime.mjs，这里只把酒馆的东西递给它） ─────────
let cfgCache = null; // { id: 头像文件名, config: 生效的配置或 null }
/** 当前这张卡生效的适配配置；自动存档关着、没选中角色、群聊时返回 null。事件里会频繁调用，所以不复制卡数据、按卡缓存。 */
function archiveConfig() {
  const c = ctx();
  const ch = !c.groupId && c.characterId !== undefined && c.characterId !== null && Array.isArray(c.characters) ? c.characters[Number(c.characterId)] : null;
  if (!ch || !ch.avatar || !ch.data) return null;
  if (cfgCache && cfgCache.id === ch.avatar) return cfgCache.config;
  const profile = settings.resolveProfile(profiles(), ch.avatar, { data: ch.data }).profile;
  const config = settings.resolveArchive(profile).enabled ? settings.effectiveConfig(profile) : null;
  cfgCache = { id: ch.avatar, config };
  return config;
}
const runtime = createRuntime({
  getConfig: archiveConfig,
  readStore: () => readStore(ctx().chatMetadata),
  writeStore(store) {
    const c = ctx();
    if (!c.chatMetadata.variables || typeof c.chatMetadata.variables !== 'object') c.chatMetadata.variables = {};
    c.chatMetadata.variables[STORE_KEY] = store;
    c.saveMetadataDebounced();
  },
  getFloor: () => ctx().chat.length - 1,
  // MVU 在处理哪一层：用它「指令解析完」事件带的那段文字，从后往前在聊天里找原文一样的楼层
  findFloorByText: text => { const c = ctx().chat; for (let i = c.length - 1; i >= 0; i--) if (c[i] && c[i].mes === text) return i; return -1; },
  isUserFloor: floor => { const c = ctx().chat; const m = c[Number.isInteger(floor) ? floor : c.length - 1]; return !!(m && m.is_user); },
  // 每层消息的标识：发送时间（酒馆存的是精确到毫秒的时间）+ 是谁发的。删了中间楼层时靠它认出删的是哪几层
  getFloorSig: floor => messageSig(ctx().chat[floor]),
  getChatSigs: () => ctx().chat.map(messageSig),
  getStat: () => { const l = latestStatData(ctx().chat); return l ? l.data : null; },
  // 比对补记（§9.28.7）：最新一层有变量的楼层和它的变量
  getLatestStat: () => latestStatData(ctx().chat),
  // 这张卡通用的图鉴（§9.28.1 第 2 条）：存在扩展设置里，按头像文件名分卡（和按卡保存的设置同一个标识）
  readCardDex: () => {
    const c = ctx();
    const ch = c.characterId !== undefined && c.characterId !== null && Array.isArray(c.characters) ? c.characters[Number(c.characterId)] : null;
    if (!ch || !ch.avatar) return {};
    profiles(); // 确保设置对象在
    const all = (c.extensionSettings[EXTENSION_ID].dex ||= {});
    return (all[ch.avatar] ||= {});
  },
  writeCardDex: () => saveSettings(),
  getFloorText: floor => { const m = ctx().chat[floor]; return m && typeof m.mes === 'string' ? m.mes : ''; },
  // 单独写大总结（§9.28.10）：用酒馆当前连着的模型发一次请求，不带聊天记录、不生成楼层（1.19.1 public/script.js 的 generateRaw）
  generateRaw: ({ system, prompt }) => ctx().generateRaw({ systemPrompt: system, prompt }),
  getMessages: () => ctx().chat.slice(-10).map(m => (m && typeof m.mes === 'string' ? m.mes : '')),
  // 没被隐藏的楼层（别的隐藏脚本、/hide 会把旧楼层标成 is_system，酒馆不发它们）：推算这次会发哪些楼层用
  getVisibleFloors: () => ctx().chat.map((m, i) => (m && !m.is_system ? i : -1)).filter(i => i >= 0),
  // 1 = 插在聊天记录里（按深度）；深度 1 = 最后一条消息之前；不参与世界书扫描；0 = 系统身份
  setPrompt: text => { const c = ctx(); if (typeof c.setExtensionPrompt === 'function') c.setExtensionPrompt(EXTENSION_ID, text, 1, 1, false, 0); },
  notify: toast,
  log(level, message, error) { (level === 'error' ? console.error : console.log)(LOG, message, error || ''); },
});
function describeArchiveStatus() {
  const s = runtime.status();
  if (s.error) return `最近一次出错：${s.error}`;
  // 打开这段聊天时回退掉的那一段（已知问题 11：分支、检查点把仓库连后面楼层的存档一起抄过来）
  const alignNote = s.aligned ? ` 打开这段聊天时，存档记到了第 ${s.aligned.to} 层、聊天只有 ${s.aligned.from} 层（多半是从别的聊天分出来的），已把多出来的第 ${s.aligned.from}–${s.aligned.to} 层回退掉。` : '';
  if (s.floor < 0) return `这段聊天里还没有处理过变量更新。${alignNote}`;
  const parts = [`更新存档 ${s.mirrored} 个`, `移出 ${s.evicted} 个`, `读回 ${s.restored} 个`];
  const n = runtime.notes();
  if (n) parts.push(`记事：摘要 ${n.summaries} 条（${n.unmerged} 条没合并）、总结 ${n.digests} 条、大总结 ${n.events} 条、未了结 ${n.open} 条`);
  if (s.merged) parts.push(`补回字段 ${s.merged} 个`);
  if (s.backedUp) parts.push('做了一次备份');
  const gaps = runtime.gaps();
  const gapNote = gaps.length
    ? ` 注意：这段聊天里删掉过 ${gaps.length} 处中间楼层，最近一次是原来的第 ${gaps[gaps.length - 1].floors.join('、')} 层。那几层的存档变化保留着，摘要标为「楼层已删除」，可以在存档查看页的「摘要」里看到。`
    : '';
  return `最近一次（第 ${s.floor} 层）：${parts.join('，')}。${gapNote}${alignNote}${s.staleFloor >= 0 ? ` 注意：${staleNote(s.staleFloor)}` : ''}`;
}
/** 回复里写了变量更新，变量却没变时给用户看的话 */
function staleNote(floor) {
  return `第 ${floor} 层的回复里写了变量更新，但变量没有变化。多半是更新块的格式有问题（比如漏了结束标签），MVU 没有执行，这一轮的摘要也没有存下。重新生成这一层可以补上；如果是最后一层，也可以在控制台点「补写最后一层」。`;
}

// ───────── 变量更新块写坏了自动补写（规格书 §9.24 第一条；逻辑在 shell/repair.mjs、core/repair.mjs） ─────────
let repairing = false; // 补写的那次后台请求进行中：拦截器照常按隐藏楼层设置截
let repairTimer = 0;
const repairer = createRepairer({
  getConfig: archiveConfig,
  getChat: () => ctx().chat,
  getChatId: () => { const c = ctx(); return String((typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId) ?? ''); },
  hasMvu: () => { const M = globalThis.Mvu; return !!(M && typeof M.parseMessage === 'function' && typeof M.replaceMvuData === 'function' && typeof M.getMvuData === 'function'); },
  // 只读「更新方式」这一项（MVU 的设置里还存着接口密钥，不整块读）
  updateMode: () => { const s = ctx().extensionSettings.mvu_settings; return s && typeof s.更新方式 === 'string' ? s.更新方式 : ''; },
  async generate(prompt) {
    repairing = true;
    try { return String(await ctx().generateQuietPrompt({ quietPrompt: prompt, removeReasoning: true }) || ''); } finally { repairing = false; }
  },
  // 和 MVU 自己处理一条回复时一样：取这一层之前最近一层的变量，解析这一层的文字，写回这一层
  async applyVariables(id, text) {
    const M = globalThis.Mvu;
    const prev = latestStatData(ctx().chat.slice(0, id));
    if (!prev) return false;
    const old = M.getMvuData({ type: 'message', message_id: prev.floor });
    if (!old || typeof old !== 'object' || !old.stat_data) return false;
    const vars = await M.parseMessage(text, old);
    if (!vars || !vars.stat_data) return false;
    await M.replaceMvuData(vars, { type: 'message', message_id: id });
    return true;
  },
  async writeMessage(id, text) {
    const c = ctx();
    const m = c.chat[id];
    m.mes = text;
    const sw = m.swipe_id ?? 0;
    if (Array.isArray(m.swipes) && sw < m.swipes.length) m.swipes[sw] = text;
    c.updateMessageBlock(id, m);
    await c.saveChat();
    scheduleRefresh();
  },
  notify: toast,
  log(level, message, error) { (level === 'error' ? console.error : console.log)(LOG, message, error || ''); },
});
/** 一条回复写完：等 MVU 处理完这一层，再看更新块写全了没有 */
function onReplyReceived(_id, type) {
  if (type === 'first_message') return;
  clearTimeout(repairTimer);
  repairTimer = setTimeout(() => { repairer.check().then(() => renderConsole()).catch(e => console.error(LOG, e)); }, 2000);
}
function describeRepairStatus() {
  const r = repairer.status();
  if (repairer.isBusy()) return '正在补写…';
  return r && r.message ? `最近一次（第 ${r.floor} 层）：${r.message}` : '这次打开页面后还没碰到写坏的更新块。';
}
async function doRepair() {
  const ask = () => confirmBox(['让模型补写最后一层的变量更新块？', '会用正文的接口在后台多调用一次模型（自动补写关着时也只补这一次）。']);
  await repairer.check({ manual: true, confirm: ask });
  renderConsole();
}
function messageSig(m) {
  if (!m || m.send_date === undefined || m.send_date === null || m.send_date === '') return '';
  return `${String(m.send_date)}|${m.is_user ? 'u' : 'a'}`;
}

// ───────── 隐藏楼层（规格书 §9.21）：酒馆的生成拦截器，manifest 里的 generate_interceptor 指向这个名字 ─────────
const INTERCEPTOR = 'mvuArchiveKit_interceptGeneration';
/**
 * 拦截器拿到的是消息的浅拷贝（{ ...原消息, mes: 处理过正则的文字 }），extra 还是原消息的那个对象，
 * 所以先按 extra 认出它是第几层；没有 extra 的再按发送时间认。
 */
function floorFinder() {
  const byExtra = new Map();
  const bySig = new Map();
  ctx().chat.forEach((m, i) => {
    if (m && m.extra && typeof m.extra === 'object') byExtra.set(m.extra, i);
    const s = messageSig(m);
    if (s && !bySig.has(s)) bySig.set(s, i);
  });
  return item => {
    if (item && item.extra && byExtra.has(item.extra)) return byExtra.get(item.extra);
    const s = messageSig(item);
    return s && bySig.has(s) ? bySig.get(s) : -1;
  };
}
/** MVU 正在做额外模型解析吗：它分析期间把酒馆全局变量 extra_analysis 设成 true（MVU 571f5d6 bundle.js；只读） */
function isExtraAnalysis() {
  try {
    const g = ctx().variables && ctx().variables.global;
    const v = g && typeof g.get === 'function' ? g.get('extra_analysis') : undefined;
    return v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';
  } catch { return false; }
}
/** 额外模型每次带几层聊天（MVU 设置「额外模型解析配置.max_chat_history」）；只读这一项，不碰接口密钥。读不到就返回 0，插件照旧不动 */
function extraModelHistory() {
  try {
    const s = ctx().extensionSettings.mvu_settings;
    const n = Number(s && s.额外模型解析配置 && s.额外模型解析配置.max_chat_history);
    return Number.isInteger(n) && n >= 1 ? n : 0;
  } catch { return 0; }
}
async function interceptGeneration(chat, _contextSize, _abort, type) {
  // 后台请求（quiet）本来不截；插件自己补写更新块的那一次要和正常生成一样截，所以换个名字传进去
  runtime.onIntercept(chat, repairing && type === 'quiet' ? 'repair' : type, floorFinder());
  try { renderConsole(); } catch (e) { console.debug(LOG, e); }
}
/** 把楼层号列表写成「0、71–80」这样 */
function floorRanges(floors) {
  const out = [];
  for (const n of floors) {
    const r = out[out.length - 1];
    if (r && n === r[1] + 1) r[1] = n; else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join('、');
}
function describeHideStatus() {
  const s = runtime.status().sent;
  const c = ctx();
  const parts = [];
  if (!s) parts.push('这次打开页面后还没在这段聊天里生成过，生成一次后这里会显示实际发给模型的楼层。');
  else if (!s.floors.length) parts.push('上一次生成没有认出发了哪些楼层。');
  else parts.push(`上一次生成发给模型的是第 ${floorRanges(s.floors)} 层（共 ${s.floors.length} 层）${s.dropped ? `，隐藏楼层截掉了 ${s.dropped} 层` : ''}。`);
  const hidden = (c.chat || []).filter(m => m && m.is_system).length;
  if (hidden) parts.push(`聊天里有 ${hidden} 层被标成了隐藏（别的隐藏脚本或 /hide 做的），这些本来就不发，插件只在剩下的里面再截。`);
  const ml = c.extensionSettings && c.extensionSettings.messageLimit;
  if (ml && ml.enabled) parts.push('注意：酒馆的 Message Limit 扩展也开着，它会在插件之后再截一次，记事会对不上。建议只留一个。');
  return parts.join(' ');
}

async function panelLayout() {
  const preset = state.inspection && state.inspection.installed && state.inspection.installed.mvuPreset;
  if (!preset) return null; // 卡自己的变量结构：没有排版，面板按形状自动排
  try {
    const res = await fetch(new URL(`预设/${preset}/面板布局.json`, BASE));
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// ───────── 资料库（5c，驾驶员 12-11、12-12 定）：只看当前聊天——变量面板、存档（只读）、图鉴（能改）、备份（只读） ─────────
const lib = {};
let libraryPage = null;
let libViewer = null; // 存档、备份两个页签共用一个查看页（不画它自己的页签行），切页签时挪过去
let libStatus = null;
let libFloor = null; // 变量面板在看哪一层；null = 最新一层，跟着新消息刷新
const fail = e => { console.error(LOG, e); toast('error', e.message || String(e)); };
function buildLibrary() {
  lib.whose = el('div', 'mvk-con-note mvk-con-whose');
  lib.floorLine = el('div', 'mvk-con-row mvk-lib-floor');
  lib.floorText = el('span', 'mvk-con-note');
  lib.floorLine.append(lib.floorText, button('回到最新一层', () => { libFloor = null; onLibraryTab('panel').catch(fail); }));
  lib.panelMount = el('div', 'mvk-lib-mount');
  lib.viewerBox = el('div', 'mvk-con-viewer');
  lib.dexMount = el('div', 'mvk-lib-mount');
  const pane = () => el('div', 'mvk-con-pane');
  lib.panes = { panel: pane(), archive: pane(), dex: pane(), backup: pane() };
  lib.panes.panel.append(lib.floorLine, lib.panelMount);
  lib.panes.dex.append(lib.dexMount);
  return [
    { id: 'panel', label: '变量面板', panel: lib.panes.panel },
    { id: 'archive', label: '存档', panel: lib.panes.archive },
    { id: 'dex', label: '图鉴', panel: lib.panes.dex },
    { id: 'backup', label: '备份', panel: lib.panes.backup },
  ];
}
/**
 * 打开资料库；tab 不给就回到上次看的页签。
 * target：{ floor }（变量面板看指定那一层）、{ archive: 编号 }（存档里打开那个对象）、{ dex: 编号 }（图鉴里打开那个条目）
 */
function openLibrary(tab, target) {
  if (!libraryPage) {
    libraryPage = createConsoleDialog({ title: 'MVU 变量库管理 · 资料库', tabs: buildLibrary(), onShow: id => { onLibraryTab(id).catch(fail); } });
    cleanups.push(() => {
      if (libViewer) libViewer.destroy();
      if (libStatus) libStatus.destroy();
      if (dexPage) dexPage.destroy();
      libViewer = libStatus = dexPage = null;
      libraryPage.close(); libraryPage.dialog.remove(); libraryPage = null;
    });
  }
  if (target && Number.isInteger(target.floor)) libFloor = target.floor;
  else if (tab === 'panel') libFloor = null;
  if (target && target.archive) lib.pendingArchive = target.archive;
  if (target && target.dex) lib.pendingDex = target.dex;
  libraryPage.open(tab);
}
async function onLibraryTab(id) {
  if (!libraryPage) return;
  lib.panes[id].prepend(lib.whose);
  const name = state.card ? `「${state.card.name || '未命名'}」` : '';
  lib.whose.textContent = !state.card ? '还没有打开聊天。'
    : id === 'dex' ? `当前聊天（${name}）的图鉴：可以改值，改了不回写变量。`
    : id === 'panel' ? `当前聊天（${name}）的变量，只能看。`
    : `当前聊天（${name}）的${id === 'archive' ? '存档' : '备份'}，只能看，不改变量。`;
  if (id === 'panel') {
    await refreshState();
    const chat = ctx().chat;
    if (libFloor !== null && !(libFloor >= 0 && libFloor < chat.length)) libFloor = null;
    const data = (libFloor === null ? state.stat : statAt(chat, libFloor)) || {};
    const opts = { data, layout: await panelLayout() };
    if (!libraryPage || libraryPage.tab() !== 'panel') return;
    lib.floorLine.hidden = libFloor === null;
    lib.floorText.textContent = libFloor === null ? '' : `这是第 ${libFloor} 层的变量，不跟着新消息刷新。`;
    if (libStatus) libStatus.update(opts); else libStatus = mountStatusPanel(lib.panelMount, opts);
  } else if (id === 'archive' || id === 'backup') {
    const opts = await viewerOpts();
    if (!libraryPage || libraryPage.tab() !== id) return;
    lib.panes[id].append(lib.viewerBox);
    if (libViewer) libViewer.update(opts);
    else libViewer = mountViewer(lib.viewerBox, { ...opts, tabs: ['archive', 'backup'], showTabs: false, title: '存档与备份', onOutside: x => openLibrary('dex', { dex: x.id }) });
    libViewer.setTab(id);
    if (lib.pendingArchive && id === 'archive') { libViewer.open(lib.pendingArchive); lib.pendingArchive = null; }
  } else if (id === 'dex') {
    await renderDexPage();
  }
}
/** 新消息、换聊天之后：资料库开着就按最新的数据重画现在这个页签 */
function refreshLibrary() {
  if (libraryPage && libraryPage.isOpen()) return onLibraryTab(libraryPage.tab());
  return undefined;
}

/** 查看页要的数据（当前这段聊天的仓库）。楼层里的「存档」入口和控制台的「存档」页签都用它 */
async function viewerOpts() {
  runtime.flushDeleted();
  runtime.syncManual(); // 玩家手动改过变量的话，先补记进存档再看（§9.28.7）
  await refreshState();
  const config = settings.effectiveConfig(state.profile) || normalizeConfig({ collections: [] }).config;
  // 图鉴页签：这段聊天的模板在仓库里；卡作者预置的、这张卡通用的一起列出来（只读）
  const card = runtime.cardDex() || {};
  const presetDex = { ...((config.dex && config.dex.templates) || {}), ...(card.templates || {}) };
  return { store: readStore(ctx().chatMetadata), config, presetDex, activeKeys: activeKeysOf(state.stat || {}, config) };
}

// 图鉴页签（ui/dexpage.mjs）：资料库里唯一能改东西的一页；改图鉴经 runtime.editDex 写回（仓库在 runtime 手里）
let dexPage = null;
/** 最新一层带变量的楼层里 MVU 存的变量结构（改图鉴时核对哪些列表、对象能扩展） */
function latestSchema() {
  const chat = ctx().chat || [];
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    const vars = m && Array.isArray(m.variables) ? m.variables[m.swipe_id ?? 0] : null;
    if (vars && vars.stat_data && typeof vars.stat_data === 'object') return vars.schema && typeof vars.schema === 'object' ? vars.schema : null;
  }
  return null;
}
const dexHost = {
  load() {
    const active = archiveConfig();
    const meta = state.card && state.card.data && state.card.data.extensions ? state.card.data.extensions[META_KEY] : null;
    return {
      store: readStore(ctx().chatMetadata), active: !!active,
      config: active || (state.profile && settings.effectiveConfig(state.profile)) || null,
      card: runtime.cardDex() || {}, backup: meta && meta.dexBackup && typeof meta.dexBackup === 'object' ? meta.dexBackup : null,
      schema: latestSchema(), stat: state.stat || null,
    };
  },
  edit(fn) { return runtime.editDex(fn); },
  toInput(text) {
    const ta = document.getElementById('send_textarea');
    if (!ta) { toast('error', '没找到聊天输入框。'); return; }
    ta.value = ta.value ? `${ta.value}\n${text}` : text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  },
  exportEntries(entries) {
    if (!entries.length) { toast('info', '没有可以导出的图鉴。'); return; }
    const world = { entries: Object.fromEntries(entries.map((e, i) => [String(i), toWorldEntry(e, i)])) };
    const name = state.card ? String(state.card.name || '未命名') : '未命名';
    saveFile(`图鉴-${name}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.json`, JSON.stringify(world, null, 2));
    toast('success', `导出了 ${entries.length} 条世界书条目（交给浏览器下载了）。要用的话在酒馆的世界书页面导入，插件没有改任何世界书。`);
  },
  confirm: lines => confirmBox(lines),
  notify: (level, text) => toast(level, text),
  openArchive(key) { openLibrary('archive', { archive: key }); },
};
async function renderDexPage() {
  runtime.flushDeleted();
  runtime.syncManual();
  await refreshState();
  if (!libraryPage || libraryPage.tab() !== 'dex') return;
  if (dexPage) dexPage.update(); else dexPage = mountDexPage(lib.dexMount, dexHost);
  if (lib.pendingDex) { dexPage.open(lib.pendingDex); lib.pendingDex = null; }
}

// ───────── 控制台 ─────────
// 版面：每一块只露出状态和操作；大段的说明都收在「说明」里，点开才看。
const ui = {};
function section(title) {
  const box = el('div', 'mvk-con-sec');
  box.append(el('div', 'mvk-con-h', title));
  return box;
}
/** 收起来的说明：点「说明」才展开。parts 里可以是文字，也可以是现成的节点（会跟着状态变的那几行） */
function help(parts, label = '说明') {
  const box = el('details', 'mvk-con-help');
  box.append(el('summary', '', label));
  for (const p of parts) if (p) box.append(typeof p === 'string' ? el('div', 'mvk-con-note', p) : p);
  return box;
}
function check(text, onChange) {
  const label = el('label', 'checkbox_label mvk-con-check');
  const input = el('input');
  input.type = 'checkbox';
  if (onChange) input.addEventListener('change', onChange);
  label.append(input, el('span', '', text));
  return { label, input };
}
/** 扩展页里的抽屉：只做入口——版本与更新、一行状态、「打开控制台」 */
function buildDrawer() {
  const drawer = el('div', 'inline-drawer mvk-console');
  drawer.id = `${EXTENSION_ID}-console`;
  const head = el('div', 'inline-drawer-toggle inline-drawer-header');
  ui.title = el('b', '', 'MVU 变量库管理');
  head.append(ui.title, el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const body = el('div', 'inline-drawer-content');
  const notes = settings.SETTING_NOTES;

  // 版本：一行字 + 两个按钮
  const ver = el('div', 'mvk-con-sec mvk-con-top');
  ui.version = el('div', 'mvk-con-line', '正在检查更新…');
  ui.updateRow = el('div', 'mvk-con-row');
  ui.updateBtn = button('更新', doUpdate);
  ui.updateBtn.hidden = true;
  // 只在这次打开页面期间真的更新过以后才出现：新版本要刷新页面才生效
  ui.reloadBtn = button('刷新页面', () => { globalThis.location.reload(); });
  ui.reloadBtn.hidden = true;
  ui.updateRow.append(button('重新检查', () => checkUpdate(true)), ui.updateBtn, ui.reloadBtn);
  ver.append(ui.version, ui.updateRow, help([notes.update.note]));

  const entry = el('div', 'mvk-con-sec');
  ui.drawerStatus = el('div', 'mvk-con-line');
  const row = el('div', 'mvk-con-row');
  row.append(button('打开控制台', () => openConsole()), button('打开资料库', () => openLibrary()));
  // 别的入口（可选，全局）：抽屉这里一直在；魔法棒、悬浮球可以关
  const entries = el('div', 'mvk-con-entries');
  entries.append(el('div', 'mvk-con-h2', '别的入口'));
  const wandCheck = check('魔法棒菜单里的「MVU 控制台」「MVU 资料库」', () => setEntry('wand', !!ui.wandToggle.checked));
  ui.wandToggle = wandCheck.input;
  const ballCheck = check('悬浮球（点一下选控制台或资料库；按住可以拖，松手贴边）', () => setEntry('ball', !!ui.ballToggle.checked));
  ui.ballToggle = ballCheck.input;
  entries.append(wandCheck.label, ballCheck.label);
  entry.append(ui.drawerStatus, row, entries, help(['控制台管设置和卡（装预设、撤回、备份、按卡和所有卡的设置）；资料库看当前聊天的变量面板、存档、图鉴、备份。这里的两个按钮一直在。魔法棒菜单和悬浮球是另外的入口，不用的可以关掉。',
    '还可以：聊天框里输入 /mvk（也可以写进快速回复 QR 的按钮）；酒馆助手脚本里 eventEmit(\'mvu_archive_kit_open\')。/mvk 后面写「资料库」「存档」「图鉴」「面板」打开资料库的那一页，写「卡设置」「默认设置」「模型接口」这些打开控制台的那一页。']));
  body.append(ver, entry);
  drawer.append(head, body);
  return drawer;
}

/** 控制台页面（弹窗）的两组四个页签。里面的节点只建一次，弹窗关掉也留着，renderConsole 照常刷新它们 */
const CONSOLE_GROUPS = [{ id: 'card', label: '这张卡' }, { id: 'common', label: '通用' }];
function buildPage() {
  const notes = settings.SETTING_NOTES;

  // 选卡：「这张卡」一组的两个页签共用，切页签时挪到那一页最上面
  ui.pickBox = el('div', 'mvk-con-sec mvk-con-pickbox');
  const pickLine = el('label', 'mvk-con-num mvk-con-pick');
  ui.cardPick = el('select', 'text_pole mvk-con-select');
  ui.cardPick.setAttribute('aria-label', '看哪张角色卡');
  ui.cardPick.addEventListener('change', () => { pickedId = ui.cardPick.value; ui.result.replaceChildren(); refreshAll(); });
  pickLine.append(el('span', '', '看哪张卡'), ui.cardPick);
  ui.pickBox.append(pickLine);
  // 角色卡：名字 + 一句话结论；逐条的检查结果收起来
  const card = section('角色卡');
  ui.cardName = el('div', 'mvk-con-line');
  ui.cardBrief = el('div', 'mvk-con-note');
  ui.cardInfo = el('div', 'mvk-con-list');
  ui.otherCard = el('div', 'mvk-con-note');
  card.append(ui.cardName, ui.cardBrief, ui.otherCard, help([ui.cardInfo, notes.scope.note], '检查结果'));
  ui.otherNote = el('div', 'mvk-note mvk-con-other');

  // 设置分两层（5b）：「这张卡」和「所有卡的默认」。记事的数量、隐藏楼层、自动补写两层都能设；变量面板、自动存档只按卡。
  // 5c 起两层各一个页签（「这张卡 · 卡设置」「通用 · 默认设置」），下面这一整块共用，切页签时挪过去
  ui.layerBox = el('div', 'mvk-con-sec mvk-con-layer');
  ui.layerNote = el('div', 'mvk-con-note');
  ui.overrideLine = el('div', 'mvk-con-line');
  ui.resetBtn = button('这几项改回跟着默认', () => doResetOverrides());
  const resetRow = el('div', 'mvk-con-row');
  resetRow.append(ui.resetBtn);
  ui.layerBox.append(ui.layerNote, ui.overrideLine, resetRow);
  // 卡作者设的项：单独列出来，只随这张卡；改之前再确认一次，可以一键还原
  ui.authorBox = el('div', 'mvk-con-author');
  ui.authorList = el('div', 'mvk-con-list');
  ui.authorRestore = button('恢复卡作者的设置', () => doRestoreAuthor());
  const authorRow = el('div', 'mvk-con-row');
  authorRow.append(ui.authorRestore);
  ui.authorBox.append(el('div', 'mvk-con-h2', '卡作者设的（只随这张卡，不跟所有卡的默认）'), ui.authorList,
    el('div', 'mvk-con-note', '这几项是卡作者特意调的。下面改它们时会再问一次；改了以后可以一键恢复成卡作者的。'), authorRow);
  ui.layerBox.append(ui.authorBox);

  // 设置：两个开关、一个入口、一行状态
  const show = section('显示与存档');
  ui.showSec = show;
  const panel = check('在回复楼层下面显示变量面板', onPanelToggle);
  ui.panelToggle = panel.input;
  const archive = check('自动存档：离场的对象存起来，提到时读回', () => saveToggle('archive', !!ui.archiveToggle.checked));
  ui.archiveToggle = archive.input;
  ui.panelReason = el('div', 'mvk-con-line');
  ui.panelFloor = el('div', 'mvk-con-note');
  ui.archiveReason = el('div', 'mvk-con-line');
  ui.archiveStatus = el('div', 'mvk-con-note');
  // 记事的数量：只在这张卡有记事时出现
  ui.notesBox = help([notes.notes.note], notes.notes.label);
  ui.notesInputs = {};
  for (const [key, text] of notes.notes.fields) {
    const line = el('label', 'mvk-con-num');
    const input = el('input', 'text_pole');
    input.type = 'number';
    input.min = '0';
    input.step = '1';
    input.addEventListener('change', () => {
      const n = Number(input.value);
      if (!Number.isInteger(n) || n < 0) { toast('error', '请填 0 或正整数。'); renderConsole(); return; }
      saveToggle(`notes.${key}`, n);
    });
    line.append(el('span', '', text), input);
    ui.notesInputs[key] = input;
    ui.notesBox.append(line);
  }
  const row = el('div', 'mvk-con-row');
  row.append(button('打开变量面板', () => openLibrary('panel')));
  // 隐藏楼层：只在自动存档打开时出现
  ui.hideBox = el('div', 'mvk-con-hide');
  const hide = check('隐藏楼层：只把最近几层聊天记录发给模型', () => saveToggle('hide.enabled', !!ui.hideToggle.checked));
  ui.hideToggle = hide.input;
  const keepLine = el('label', 'mvk-con-num');
  ui.hideKeep = el('input', 'text_pole');
  ui.hideKeep.type = 'number';
  ui.hideKeep.min = '1';
  ui.hideKeep.step = '1';
  ui.hideKeep.addEventListener('change', () => {
    const n = Number(ui.hideKeep.value);
    if (!Number.isInteger(n) || n < 1) { toast('error', '请填正整数（至少发送 1 层）。'); renderConsole(); return; }
    saveToggle('hide.keep', n);
  });
  keepLine.append(el('span', '', '发送最近几层'), ui.hideKeep);
  const greet = check('开场白一直发送（不占上面的层数）', () => saveToggle('hide.keepGreeting', !!ui.hideGreeting.checked));
  ui.hideGreeting = greet.input;
  ui.hideStatus = el('div', 'mvk-con-note');
  ui.hideBox.append(hide.label, keepLine, greet.label, ui.hideStatus, help([notes.hide.note]));
  // 别的脚本（或 /hide）隐藏、取消隐藏楼层时酒馆不发事件，状态行收不到通知：打开控制台、切到「设置」、鼠标或焦点进到这一块时现算一遍
  const freshen = () => { if (!ui.hideBox.hidden) ui.hideStatus.textContent = describeHideStatus(); };
  ui.freshenHide = freshen;
  ui.hideBox.addEventListener('pointerenter', freshen);
  ui.hideBox.addEventListener('focusin', freshen);
  // 变量更新块写坏了自动补写：只在自动存档打开时出现
  ui.repairBox = el('div', 'mvk-con-hide');
  const repair = check('变量更新块写坏了自动补写（只在发现更新块没写完时才调用一次模型）', () => saveToggle('repair.enabled', !!ui.repairToggle.checked));
  ui.repairToggle = repair.input;
  const tagLine = el('label', 'mvk-con-num');
  ui.repairTags = el('input', 'text_pole');
  ui.repairTags.type = 'text';
  ui.repairTags.placeholder = '比如 reasoning';
  ui.repairTags.addEventListener('change', () => {
    const r = parseTagInput(ui.repairTags.value);
    if (r.bad.length) { toast('error', `认不出这些标签名：${r.bad.join('、')}。只写字母、数字、下划线、连字符，多个用逗号隔开。`); renderConsole(); return; }
    saveToggle('repair.thinkTags', r.tags);
  });
  tagLine.append(el('span', '', '另加的思维链标签'), ui.repairTags);
  ui.repairStatus = el('div', 'mvk-con-note');
  const repairRow = el('div', 'mvk-con-row');
  ui.repairBtn = button('补写最后一层', doRepair);
  repairRow.append(ui.repairBtn);
  ui.repairBox.append(repair.label, tagLine, repairRow, ui.repairStatus, help([notes.repair.note]));
  ui.cardOnly = el('div', 'mvk-con-cardonly'); // 只按卡设的几样：改「所有卡的默认」时收起来
  ui.cardOnly.append(panel.label, archive.label, row, ui.archiveStatus);
  show.append(ui.cardOnly, ui.hideBox, ui.repairBox, ui.notesBox, help([
    el('div', 'mvk-con-h2', notes.statusPanel.label), ui.panelReason, ui.panelFloor, notes.statusPanel.note,
    el('div', 'mvk-con-h2', notes.archive.label), ui.archiveReason, notes.archive.note,
  ]));

  // 四、给卡装预设
  const presets = section(notes.mvuPreset.label);
  const options = settings.describeSetting('mvuPreset', null).options.filter(x => x.value);
  ui.installWhy = el('div', 'mvk-con-line');
  ui.presetSelect = el('select', 'text_pole mvk-con-select');
  ui.presetSelect.setAttribute('aria-label', '选一套预设');
  for (const o of options.filter(x => !x.disabled)) {
    const opt = el('option', '', o.label);
    opt.value = o.value;
    ui.presetSelect.append(opt);
  }
  ui.presetSelect.value = '简易';
  ui.presetSelect.addEventListener('change', renderConsole);
  ui.presetNotes = Object.fromEntries(options.map(o => [o.value, o.note]));
  ui.presetNote = el('div', 'mvk-con-note');
  const rules = check(notes.mvuRules.label);
  ui.rulesLabel = rules.label;
  ui.rulesToggle = rules.input;
  ui.rulesToggle.checked = true;
  ui.rulesNote = el('div', 'mvk-con-note', notes.mvuRules.note);
  ui.summaryBox = el('div', 'mvk-con-summary');
  ui.summarySelect = el('select', 'text_pole mvk-con-select');
  ui.summarySelect.setAttribute('aria-label', '原卡自带摘要或总结时怎么处理');
  const none = el('option', '', '原卡自带摘要 / 总结：请选怎么处理');
  none.value = '';
  ui.summarySelect.append(none);
  ui.summarySelect.value = '';
  for (const [value, text] of Object.entries(SUMMARY_MODE_LABELS)) {
    const opt = el('option', '', text);
    opt.value = value;
    ui.summarySelect.append(opt);
  }
  ui.summaryFound = el('div', 'mvk-con-note');
  ui.summaryBox.append(ui.summarySelect, ui.summaryFound);
  const backup = check('安装时存一份备份文件');
  ui.backupLabel = backup.label;
  ui.backupToggle = backup.input;
  ui.backupToggle.checked = true;
  ui.installBtn = button('复制一份并安装', () => doInstall());
  ui.uninstallBtn = button('撤回', () => doUninstall());
  ui.backupBtn = button('导出备份', () => doExportBackup());
  ui.restoreBtn = button('用备份还原', () => doRestore());
  const cardRow = el('div', 'mvk-con-row');
  cardRow.append(ui.installBtn, ui.uninstallBtn, ui.backupBtn, ui.restoreBtn);
  ui.result = el('div', 'mvk-con-result');
  ui.result.setAttribute('aria-live', 'polite');
  presets.append(ui.installWhy, ui.presetSelect, ui.rulesLabel, ui.summaryBox, ui.backupLabel, cardRow, ui.result,
    help([el('div', 'mvk-con-h2', '选中的这套'), ui.presetNote, ui.rulesNote, el('div', 'mvk-con-h2', '安装会做什么'), notes.mvuPreset.note]));
  const shelved = options.filter(o => o.disabled);
  if (shelved.length) presets.append(help(shelved.map(o => `${o.label}：${o.note}`), `备选预设（${shelved.length} 套，暂时不能装）`));

  const pane = (...nodes) => { const box = el('div', 'mvk-con-pane'); box.append(...nodes.filter(Boolean)); return box; };
  ui.noCardNote = el('div', 'mvk-con-line', '还没有选中角色卡：先在上面选一张卡；要改所有卡共用的默认，到「通用 · 默认设置」。');
  ui.settingsBlock = pane(ui.otherNote, ui.noCardNote, ui.layerBox, show);
  ui.slots = { card: pane(card, presets), settings: pane(), defaults: pane() };
  const model = pane(section('模型接口'),
    el('div', 'mvk-con-line', '还没做（第 5 步的 5d）。现在插件单独写大总结时，用的是酒馆当前连着的模型。'),
    el('div', 'mvk-con-note', '定下来的做法：默认直接用酒馆里保存的连接配置（Connection Profiles），选一个就行；也可以选「自己填写」，填接口地址、模型和密钥。自己填的密钥只存在这个浏览器里，不写进扩展设置，也不写进角色卡和日志。'));
  return [
    { id: 'card', group: 'card', label: '角色卡', panel: ui.slots.card },
    { id: 'settings', group: 'card', label: '卡设置', panel: ui.slots.settings },
    { id: 'defaults', group: 'common', label: '默认设置', panel: ui.slots.defaults },
    { id: 'model', group: 'common', label: '模型接口', panel: model },
  ];
}

let consolePage = null;
/** 打开控制台页面；tab 不给就回到上次看的页签 */
function openConsole(tab) {
  if (!consolePage) {
    consolePage = createConsoleDialog({ title: 'MVU 变量库管理 · 控制台', tabs: buildPage(), groups: CONSOLE_GROUPS, onShow: onConsoleTab });
    cleanups.push(() => { consolePage.close(); consolePage.dialog.remove(); consolePage = null; });
  }
  consolePage.open(tab);
}
function onConsoleTab(id) {
  if (id === 'card' || id === 'settings') ui.slots[id].prepend(ui.pickBox);
  if (id === 'settings' || id === 'defaults') ui.slots[id].append(ui.settingsBlock);
  renderConsole();
  if ((id === 'settings' || id === 'defaults') && ui.freshenHide) ui.freshenHide();
}
/** 设置页改的是哪一层：「通用 · 默认设置」= 所有卡的默认；别的 = 这张卡 */
const settingsLayer = () => (consolePage && consolePage.tab() === 'defaults' ? 'global' : 'card');

function renderConsole() {
  // 菜单入口和抽屉跟着当前聊天的卡走（不管控制台里在看哪张卡）
  const cur = state.panel || { enabled: false };
  if (ui.wandToggle) ui.wandToggle.checked = !!entrySetting('wand').enabled;
  if (ui.ballToggle) ui.ballToggle.checked = !!ballSettings().enabled;
  if (ui.drawerStatus) {
    ui.drawerStatus.textContent = state.card
      ? `当前角色卡「${state.card.name || '未命名'}」：变量面板${cur.enabled ? '开' : '关'}，自动存档${state.archive && state.archive.enabled ? '开' : '关'}。`
      : '还没有选中角色卡。';
  }
  if (!ui.cardName) return; // 控制台页面还没打开过
  renderPick();
  const v = view;
  ui.cardName.textContent = v.card ? `「${v.card.name || '未命名'}」` : '还没有选中角色卡。';
  const lines = v.card ? describeInspection(v.inspection) : [];
  ui.cardInfo.replaceChildren(...lines.map(t => el('div', 'mvk-con-line', t)));
  ui.cardBrief.textContent = lines.length ? lines[0] : '';
  const other = v.cardId && !v.current;
  ui.otherCard.textContent = other ? '这张卡不是当前聊天用的卡。这里装、撤回、改设置都可以，用它聊天时生效。' : '';
  ui.otherCard.hidden = !other;
  ui.otherNote.textContent = other ? `正在看「${v.card.name || '未命名'}」的设置（不是当前聊天用的卡）：改了以后用它聊天时生效；最近一次存档、隐藏楼层、补写的状态只显示当前聊天的。` : '';
  const global = settingsLayer() === 'global';
  ui.otherNote.hidden = !other || global;
  // 「卡设置」没选中卡时：只留一句话，指到「默认设置」
  const noCard = !global && !v.cardId;
  ui.noCardNote.hidden = !noCard;
  ui.layerBox.hidden = noCard;
  ui.showSec.hidden = noCard;
  ui.cardOnly.hidden = global;
  const ov = !global && v.profile && Array.isArray(v.profile.overrides) ? v.profile.overrides : [];
  ui.layerNote.textContent = global
    ? '这里改的是所有卡共用的默认：记事的数量、隐藏楼层、自动补写。某张卡单独设过的项照那张卡的。变量面板、自动存档只能按卡设（在「这张卡 · 卡设置」）。'
    : '这里改的只对这张卡。没单独设过的项跟着「通用 · 默认设置」走。';
  const hasAuthor = !global && v.profile && Array.isArray(v.profile.author) && v.profile.author.length > 0;
  ui.overrideLine.textContent = global ? '' : ov.length
    ? `你在这张卡上单独设了：${ov.map(k => settings.GLOBAL_KEY_LABELS[k] || k).join('、')}。`
    : hasAuthor ? '你没在这张卡上单独改过；卡作者设的几项见下面，别的都跟着所有卡的默认。' : '这张卡没有单独设过，都跟着所有卡的默认。';
  ui.resetBtn.hidden = global || !ov.length || busy;
  const au = !global && v.profile && Array.isArray(v.profile.author) ? v.profile.author : [];
  ui.authorBox.hidden = !au.length;
  ui.authorList.replaceChildren(...au.map(a => el('div', 'mvk-con-line',
    `· ${a.label}：${showValue(a.current)}${a.changed ? `（你改过，卡作者设的是 ${showValue(a.author)}）` : ''}`)));
  ui.authorRestore.hidden = !au.some(a => a.changed) || busy;
  const p = v.panel || { enabled: false, reason: '', source: 'default' };
  ui.panelToggle.checked = !!p.enabled;
  ui.panelToggle.disabled = !v.cardId;
  ui.panelReason.textContent = v.cardId ? `${p.source === 'user' ? '' : '默认：'}${p.reason}` : '选中一张角色卡后才能设置。';
  ui.panelFloor.textContent = !v.current ? '' : state.stat ? `当前变量取自第 ${state.floor} 层。` : '这段聊天里还没有 MVU 变量。';
  const a = v.archive || { enabled: false, reason: '', source: 'default' };
  ui.archiveToggle.checked = !!(v.cardId && a.enabled);
  ui.archiveToggle.disabled = !v.cardId;
  ui.archiveReason.textContent = v.cardId ? `${a.source === 'user' ? '' : '默认：'}${a.reason}` : '选中一张角色卡后才能设置。';
  ui.archiveStatus.textContent = v.current && v.cardId && a.enabled ? describeArchiveStatus() : '';
  const live = v.current && !global; // 运行状态只对当前聊天的这张卡显示
  const cfg = global ? settings.globalView(profiles()) : v.cardId && a.enabled ? (settings.effectiveConfig(v.profile) || {}) : null;
  const noteCfg = cfg ? cfg.notes : null;
  ui.notesBox.hidden = !noteCfg;
  if (noteCfg) for (const [key, input] of Object.entries(ui.notesInputs)) if (globalThis.document.activeElement !== input) input.value = String(noteCfg[key]);
  const hideCfg = cfg ? cfg.hide : null;
  ui.hideBox.hidden = !hideCfg;
  if (hideCfg) {
    ui.hideToggle.checked = !!hideCfg.enabled;
    ui.hideGreeting.checked = !!hideCfg.keepGreeting;
    if (globalThis.document.activeElement !== ui.hideKeep) ui.hideKeep.value = String(hideCfg.keep);
    ui.hideStatus.textContent = live ? describeHideStatus() : '';
  }
  const repairCfg = cfg ? cfg.repair : null;
  ui.repairBox.hidden = !repairCfg;
  ui.repairBtn.hidden = !live; // 补写只对当前聊天的最后一层
  if (repairCfg) {
    ui.repairToggle.checked = !!repairCfg.enabled;
    if (globalThis.document.activeElement !== ui.repairTags) ui.repairTags.value = repairCfg.thinkTags.join(', ');
    ui.repairStatus.textContent = live ? describeRepairStatus() : '';
  }

  // 安装这一块：按这张卡的情况决定哪些按钮出现
  const ours = !!(v.inspection && v.inspection.installed);
  const bare = v.bare;
  const canInstall = !!v.cardId && !!bare && !bare.hasMvu && !busy;
  const preset = MVU_PRESETS[ui.presetSelect.value];
  ui.installBtn.textContent = ours ? '在这张副本上重装' : '复制一份并安装';
  ui.installBtn.hidden = !canInstall;
  ui.uninstallBtn.hidden = !ours || busy;
  ui.restoreBtn.hidden = !ours || busy;
  ui.backupBtn.hidden = !v.cardId || busy;
  ui.presetSelect.disabled = !canInstall;
  const hasRules = !!(preset && preset.files && preset.files.genericRules);
  ui.rulesLabel.hidden = !canInstall || !hasRules;
  ui.rulesNote.hidden = !hasRules;
  ui.backupLabel.hidden = !canInstall;
  ui.presetSelect.hidden = !canInstall;
  ui.presetNote.textContent = (preset && ui.presetNotes[ui.presetSelect.value]) || '';
  const needSummary = !!(canInstall && bare.summary && bare.summary.found);
  ui.summaryBox.hidden = !needSummary;
  ui.summaryFound.textContent = needSummary ? `检查到：${bare.summary.findings.filter(f => f.confidence === 'high').map(f => f.name).join('、')}` : '';
  if (busy) ui.installWhy.textContent = '正在处理，请稍等…';
  else if (!v.cardId) ui.installWhy.textContent = '选中一张角色卡后才能安装。';
  else if (ours) ui.installWhy.textContent = `这是本插件的副本${v.inspection.installed.mvuPreset ? `，现在装的是「${presetLabel(v.inspection.installed.mvuPreset)}」` : ''}。可以换一套重装、撤回，或用备份还原。`;
  else if (bare.hasMvu) ui.installWhy.textContent = '这张卡自己带有 MVU 变量结构，不需要、也不能再装预设。';
  else ui.installWhy.textContent = '这张卡没有 MVU 变量，可以装。会先复制一份，原卡不动。';
}
/** 选卡的下拉框：第一项跟着当前聊天，后面是酒馆里所有的角色卡（按名字排） */
function renderPick() {
  if (globalThis.document.activeElement === ui.cardPick) return; // 正在选，不打断
  const list = (Array.isArray(ctx().characters) ? ctx().characters : []).filter(ch => ch && ch.avatar);
  const first = el('option', '', state.card ? `当前聊天的卡（「${state.card.name || '未命名'}」）` : '当前聊天的卡（还没有选中）');
  first.value = '';
  const rest = list.filter(ch => ch.avatar !== state.cardId).sort((x, y) => String(x.name || '').localeCompare(String(y.name || ''), 'zh'))
    .map(ch => { const o = el('option', '', `${ch.name || '未命名'}（${ch.avatar}）`); o.value = ch.avatar; return o; });
  ui.cardPick.replaceChildren(first, ...rest);
  ui.cardPick.value = view.current ? '' : view.cardId;
  ui.cardPick.disabled = busy;
}

// ───────── 第二步：安装 / 撤回 / 备份 / 还原 ─────────
let busy = false;
async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body), cache: 'no-cache' });
  if (!res.ok) throw new Error(`酒馆没有接受这次请求（${url}，状态 ${res.status}）`);
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}
const io = {
  post,
  async readFile(path) {
    const res = await fetch(new URL(path, BASE));
    if (!res.ok) throw new Error(`没能读到插件自带的文件：${path}`);
    return res.text();
  },
};
async function confirmBox(lines) {
  const c = ctx();
  if (typeof c.callGenericPopup === 'function' && c.POPUP_TYPE) {
    const box = el('div', 'mvk-confirm');
    for (const t of lines) box.append(el('p', '', t));
    const r = await c.callGenericPopup(box, c.POPUP_TYPE.CONFIRM);
    return r === true || r === (c.POPUP_RESULT ? c.POPUP_RESULT.AFFIRMATIVE : 1);
  }
  return typeof globalThis.confirm === 'function' ? !!globalThis.confirm(lines.join('\n')) : false;
}
function showResult(title, notes) {
  ui.result.replaceChildren(el('div', 'mvk-con-h', title), ...notes.map(t => el('div', 'mvk-con-line', `· ${t}`)));
}
function saveFile(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = el('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const backupName = (avatar, now) => `存档插件备份-${String(avatar).replace(/\.png$/i, '')}-${now.slice(0, 19).replace(/[:T]/g, '')}.json`;
/** 写完卡以后：让酒馆重新读角色列表和世界书列表，再刷新控制台 */
async function afterWrite() {
  const c = ctx();
  try { if (typeof c.getCharacters === 'function') await c.getCharacters(); } catch (e) { console.debug(LOG, e); }
  try { if (typeof c.updateWorldInfoList === 'function') await c.updateWorldInfoList(); } catch (e) { console.debug(LOG, e); }
}
async function guarded(work) {
  if (busy) return;
  busy = true;
  renderConsole();
  let wrote = false;
  try { wrote = (await work()) === true; } catch (e) {
    wrote = true; // 出错时不知道写到哪一步，也让酒馆重新读一遍
    console.error(LOG, e);
    showResult('没有成功', [e.message || String(e)]);
    toast('error', e.message || String(e));
  } finally {
    busy = false;
    if (wrote) await afterWrite();
    await refreshAll();
  }
}

const doInstall = () => guarded(async () => {
  const avatar = view.cardId;
  const presetId = ui.presetSelect.value;
  if (!avatar || !presetId) return false;
  const pre = await previewInstall(io, { avatar, presetId });
  if (!pre.check.ok) throw new Error(pre.check.reasons.join('；'));
  const summaryMode = pre.needSummaryMode ? ui.summarySelect.value : '';
  if (pre.needSummaryMode && !summaryMode) throw new Error('这张卡自带摘要 / 总结功能，请先在上面选好怎么处理，再点安装。');
  const label = MVU_PRESETS[presetId].label;
  const yes = await confirmBox([
    pre.reinstall ? `要在副本「${view.card.name}」上重装预设「${label}」吗？` : `要给「${view.card.name}」装上预设「${label}」吗？`,
    pre.reinstall ? '会先去掉上次装的，再装这一套。' : '原卡不会被改动：酒馆会先复制一份，所有改动都只落在副本上。',
    ...pre.check.warnings,
  ]);
  if (!yes) return false;
  const now = new Date().toISOString();
  const r = await installPreset(io, { avatar, presetId, withRules: !!ui.rulesToggle.checked, summaryMode, now });
  const c = ctx();
  const notes = [...r.notes];
  // 卡自带的正则要按卡放行才会生效；副本是新卡，不在名单里
  if (!Array.isArray(c.extensionSettings.character_allowed_regex)) c.extensionSettings.character_allowed_regex = [];
  if (!c.extensionSettings.character_allowed_regex.includes(r.target)) c.extensionSettings.character_allowed_regex.push(r.target);
  notes.push('已经允许副本使用卡自带的正则（否则折叠变量块的三条正则不生效）。');
  notes.push('第一次打开副本时，酒馆助手会问要不要启用这张卡自带的脚本，请选启用；没有弹窗的话，到酒馆助手的脚本库里把「角色脚本」打开。');
  if (r.duplicatedFrom) {
    const all = profiles();
    if (settings.getProfile(all, r.duplicatedFrom)) settings.copyProfile(all, r.duplicatedFrom, r.target, { cardName: r.targetName, now });
  } else notes.push('这张卡正开着的话，请刷新一下酒馆页面，新的脚本和世界书才会生效。');
  saveSettings();
  if (ui.backupToggle.checked) { saveFile(backupName(r.target, now), JSON.stringify(r.backup, null, 2)); notes.push('备份文件已交给浏览器下载。'); }
  showResult(`装好了：预设「${label}」`, notes);
  toast('success', r.duplicatedFrom ? '装好了。改的是复制出来的副本，原卡没动。' : '重装好了。');
  return true;
});

const doUninstall = () => guarded(async () => {
  if (!view.cardId) return false;
  const yes = await confirmBox([`要撤回副本「${view.card.name}」上的预设吗？`, '插件加的脚本、正则、世界书条目会去掉，插件给它建的那本世界书会删除。聊天记录不动。']);
  if (!yes) return false;
  const r = await uninstallPreset(io, { avatar: view.cardId });
  showResult('撤回好了', [...r.notes, '这张卡正开着的话，请刷新一下酒馆页面。']);
  toast('success', '撤回好了。');
  return true;
});

const doExportBackup = () => guarded(async () => {
  if (!view.cardId) return false;
  const now = new Date().toISOString();
  const backup = await exportBackup(io, { avatar: view.cardId, now });
  saveFile(backupName(view.cardId, now), JSON.stringify(backup, null, 2));
  showResult('备份文件已交给浏览器下载', ['里面是这张卡的世界书、正则、脚本三块（不含本插件加的内容）。导出不会改卡。']);
  return false;
});

function pickFile() {
  return new Promise(resolve => {
    const input = el('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => resolve(input.files && input.files[0] ? input.files[0] : null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
const doRestore = () => guarded(async () => {
  if (!view.cardId) return false;
  const file = await pickFile();
  if (!file) return false;
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { throw new Error('这个文件不是合法的备份（读不出 JSON）。'); }
  const yes = await confirmBox([`要用备份「${file.name}」还原副本「${view.card.name}」吗？`, '这张副本的世界书、正则、脚本三块会换成备份里的样子，本插件的安装记录会去掉。']);
  if (!yes) return false;
  let r;
  try { r = await restoreFromBackup(io, { avatar: view.cardId, backup }); } catch (e) {
    if (e.code !== 'other-card') throw e;
    if (!await confirmBox([e.message, '仍然要用它还原当前这张副本吗？'])) return false;
    r = await restoreFromBackup(io, { avatar: view.cardId, backup, force: true });
  }
  showResult('还原好了', [...r.notes, '这张卡正开着的话，请刷新一下酒馆页面。']);
  toast('success', '还原好了。');
  return true;
});

function onPanelToggle() { saveToggle('statusPanel', !!ui.panelToggle.checked); }
/** 保存一项按卡的设置（变量面板、自动存档的开关；记事的数量写成 notes.xxx）。卡作者设的项先再确认一次 */
function saveToggle(key, value) {
  const author = settingsLayer() !== 'global' && view.profile && Array.isArray(view.profile.author)
    ? view.profile.author.find(a => a.key === key) : null;
  if (!author) { commitSetting(key, value); return; }
  confirmBox([
    `「${author.label}」是卡作者特意设的（卡作者设的是 ${showValue(author.author)}），只随这张卡。`,
    `确定改成 ${showValue(value)} 吗？改了以后可以在设置页上面点「恢复卡作者的设置」改回来。`,
  ]).then(yes => { if (yes) commitSetting(key, value); else renderConsole(); });
}
/** 给人看的设置值 */
function showValue(v) {
  if (typeof v === 'boolean') return v ? '开' : '关';
  if (Array.isArray(v)) return v.length ? v.join('、') : '（没有）';
  return String(v);
}
function commitSetting(key, value) {
  const all = profiles();
  if (settingsLayer() === 'global' && settings.GLOBAL_KEYS.includes(key)) {
    // 改的是所有卡共用的默认
    const g = settings.setGlobalSetting(all, key, value, { now: new Date().toISOString() });
    if (!g.ok) toast('error', `没能保存：${(g.errors || []).join('；')}`);
    else saveSettings();
    cfgCache = null;
    refreshAll();
    return;
  }
  if (!view.cardId) return;
  let res;
  if (settings.getProfile(all, view.cardId)) res = settings.setSetting(all, view.cardId, key, value, { now: new Date().toISOString() });
  else {
    // 这张卡还没保存过设置：以卡里自带的配置（没有就用空配置）为底，建一份，再改这一项。
    // 用叠全局之前的原样（baseConfig），不然全局的值会被当成这张卡单独设的
    const base = (view.profile && (view.profile.baseConfig || view.profile.config)) || { collections: [] };
    res = settings.saveProfile(all, view.cardId, { config: base, cardName: view.card ? view.card.name : '', now: new Date().toISOString() });
    if (res.ok) res = settings.setSetting(all, view.cardId, key, value, { now: new Date().toISOString() });
  }
  if (!res.ok) { toast('error', `没能保存：${(res.errors || []).join('；')}`); }
  else saveSettings();
  cfgCache = null;
  if (key === 'archive' && !value && view.current) runtime.reload(); // 关掉时把提示词里的存档资料撤掉
  refreshAll();
}

/** 把这张卡单独设的几项（记事数量、隐藏楼层、补写）改回跟着「所有卡的默认」 */
function doResetOverrides() {
  if (!view.cardId || !view.profile) return;
  const keys = Array.isArray(view.profile.overrides) ? view.profile.overrides : [];
  if (!keys.length) return;
  const all = profiles();
  if (!settings.getProfile(all, view.cardId)) {
    // 单独设的值写在卡里自带的配置中：先存一份，再从这份里删掉
    const res = settings.saveProfile(all, view.cardId, { config: view.profile.baseConfig || view.profile.config, cardName: view.card ? view.card.name : '', now: new Date().toISOString() });
    if (!res.ok) { toast('error', `没能保存：${(res.errors || []).join('；')}`); return; }
  }
  settings.clearOverrides(all, view.cardId, keys, { now: new Date().toISOString(), authorCfg: view.profile.authorConfig });
  saveSettings();
  cfgCache = null;
  refreshAll();
}

/** 卡作者设的项，改过的一键恢复成卡作者的值 */
function doRestoreAuthor() {
  if (!view.cardId) return;
  const all = profiles();
  if (!settings.getProfile(all, view.cardId)) return; // 没保存过设置就不可能改过
  settings.restoreAuthor(all, view.cardId, view.profile && view.profile.authorConfig, null, { now: new Date().toISOString() });
  saveSettings();
  cfgCache = null;
  refreshAll();
}

// ───────── 更新检查 ─────────
let updater = null;
let updatedNow = false; // 这次打开页面期间是否已经更新过
async function makeUpdater() {
  const extensionName = extensionNameFromUrl(import.meta.url);
  if (!extensionName) return null; // 不在第三方扩展目录里（比如直接拿文件夹调试），没法查
  // 装给当前用户还是所有用户由 createAutoUpdater 判断；问不通时不记住，下次检查重新判断
  return createAutoUpdater({ fetchFn: (...a) => fetch(...a), getHeaders: () => ctx().getRequestHeaders(), extensionName, currentVersion: state.manifest ? state.manifest.version : '' });
}
async function checkUpdate(force) {
  if (ui.version) ui.version.textContent = '正在检查更新…';
  try {
    if (!state.manifest) state.manifest = await (await fetch(new URL('manifest.json', BASE))).json();
    if (!updater) updater = await makeUpdater();
    if (!updater) { state.update = { status: 'unknown', message: `当前版本 ${state.manifest.version}。没有认出扩展所在的文件夹，没法检查更新。` }; }
    else state.update = await (force ? updater.recheck() : updater.checkOnce());
  } catch (e) {
    state.update = { status: 'unknown', message: `检查更新失败：${e.message || e}` };
  }
  // 已经更新过、还没刷新：重新检查不该把「刷新后生效」这句话和刷新按钮冲掉
  if (updatedNow) return state.update;
  if (ui.version) ui.version.textContent = state.update.message;
  if (ui.updateBtn) ui.updateBtn.hidden = state.update.status !== 'available';
  if (ui.title) ui.title.textContent = state.update.status === 'available' ? 'MVU 变量库管理（有新版本）' : 'MVU 变量库管理';
  return state.update;
}
async function doUpdate() {
  if (!updater) return;
  const r = await updater.update();
  ui.version.textContent = r.message;
  ui.updateBtn.hidden = true;
  if (r.ok && r.updated) { updatedNow = true; ui.reloadBtn.hidden = false; }
  toast(r.ok ? 'success' : 'error', r.message);
}

// ───────── 启动 ─────────
async function refreshAll() {
  runtime.flushDeleted(); // 还攒着没对齐的删楼，先对齐再显示
  try { await refreshState(); } catch (e) { console.error(LOG, e); }
  renderConsole();
  try { bars.refresh(); } catch (e) { console.error(LOG, e); }
}
let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refreshAll().then(refreshLibrary).catch(fail); }, 300);
}

function mount() {
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (host && !document.getElementById(`${EXTENSION_ID}-console`)) {
    const drawer = buildDrawer();
    host.append(drawer);
    cleanups.push(() => drawer.remove());
  }
  mountWand();
  mountBall();
}

// ───────── 可选的入口（驾驶员 12-11 定）：扩展页的抽屉是默认入口、一直在；魔法棒菜单、悬浮球都能在抽屉里关掉 ─────────
// 5c 起两个窗口：控制台、资料库。魔法棒里两项（一个开关管），悬浮球点一下弹两个子入口。开关是全局的，存在扩展设置里。
function entrySetting(name) {
  profiles(); // 确保设置对象在
  const own = ctx().extensionSettings[EXTENSION_ID];
  if (!own[name] || typeof own[name] !== 'object') own[name] = name === 'ball' ? { enabled: true, ...normalizeBallPos(null) } : { enabled: true };
  return own[name];
}
let wandItem = null;
function mountWand() {
  const on = !!entrySetting('wand').enabled;
  if (!on) { if (wandItem) { wandItem.remove(); wandItem = null; } return; }
  const menu = document.getElementById('extensionsMenu');
  if (!menu || wandItem) return;
  wandItem = el('div', 'extension_container');
  wandItem.id = `${EXTENSION_ID}-wand`;
  for (const [text, tip, icon, open] of [
    ['MVU 控制台', '打开 MVU 变量库管理的控制台（设置和卡）', 'fa-sliders', () => openConsole()],
    ['MVU 资料库', '打开 MVU 变量库管理的资料库（变量面板、存档、图鉴、备份）', 'fa-box-archive', () => openLibrary()],
  ]) {
    const n = el('div', 'list-group-item flex-container flexGap5 interactable');
    n.tabIndex = 0;
    n.setAttribute('role', 'listitem');
    n.title = tip;
    n.append(el('div', `fa-fw fa-solid ${icon} extensionsMenuExtensionButton`), el('span', '', text));
    n.addEventListener('click', open);
    n.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    wandItem.append(n);
  }
  menu.append(wandItem);
}
function setEntry(name, on) {
  entrySetting(name).enabled = !!on;
  saveSettings();
  if (name === 'wand') mountWand(); else mountBall();
}

// ───────── 别处打开控制台：斜杠命令（快速回复 QR 的按钮可以直接写它）、事件（酒馆助手脚本的按钮用） ─────────
/** 「/mvk」后面写什么 → 打开哪里 */
/** 「/mvk」后面写什么 → 打开哪个窗口的哪个页签（null：回到上次看的页签） */
const OPEN_TARGETS = {
  '': ['console', null], 控制台: ['console', null], console: ['console', null],
  角色卡: ['console', 'card'], card: ['console', 'card'], 设置: ['console', 'settings'], 卡设置: ['console', 'settings'], settings: ['console', 'settings'],
  默认设置: ['console', 'defaults'], 全局: ['console', 'defaults'], defaults: ['console', 'defaults'], 模型接口: ['console', 'model'], model: ['console', 'model'],
  资料库: ['library', null], library: ['library', null], 面板: ['library', 'panel'], 变量面板: ['library', 'panel'], panel: ['library', 'panel'],
  存档: ['library', 'archive'], archive: ['library', 'archive'], 图鉴: ['library', 'dex'], dex: ['library', 'dex'], 备份: ['library', 'backup'], backup: ['library', 'backup'],
};
/** 打开事件的名字：酒馆助手脚本里 eventEmit('mvu_archive_kit_open', '存档') 就能打开（第二个参数和 /mvk 后面写的一样，可以不写） */
export const OPEN_EVENT = 'mvu_archive_kit_open';
function openByName(name) {
  const key = String(name ?? '').trim();
  const target = OPEN_TARGETS[key] ?? OPEN_TARGETS[key.toLowerCase()];
  if (!target) { toast('error', `「/mvk ${key}」认不出要打开哪里。可以写：控制台、卡设置、默认设置、模型接口、资料库、面板、存档、图鉴、备份。`); return false; }
  if (target[0] === 'library') openLibrary(target[1] || undefined); else openConsole(target[1] || undefined);
  return true;
}
function registerCommand() {
  const c = ctx();
  const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = c;
  if (!SlashCommandParser || !SlashCommand || typeof SlashCommandParser.addCommandObject !== 'function') return;
  if (SlashCommandParser.commands && SlashCommandParser.commands.mvk) return; // 已经注册过（重载扩展时）
  SlashCommandParser.addCommandObject(SlashCommand.fromProps({
    name: 'mvk',
    callback: (_args, value) => { openByName(value); return ''; },
    unnamedArgumentList: SlashCommandArgument && ARGUMENT_TYPE ? [SlashCommandArgument.fromProps({
      description: '打开哪里：控制台（不写也是）、卡设置、默认设置、模型接口、资料库、面板、存档、图鉴、备份', typeList: [ARGUMENT_TYPE.STRING], isRequired: false,
      enumList: ['控制台', '卡设置', '默认设置', '模型接口', '资料库', '面板', '存档', '图鉴', '备份'],
    })] : [],
    helpString: '打开 MVU 变量库管理的控制台或资料库。<code>/mvk</code> 打开控制台；<code>/mvk 资料库</code> 打开资料库；<code>/mvk 存档</code>、<code>/mvk 图鉴</code>、<code>/mvk 面板</code> 直接打开资料库的那一页。可以写进快速回复（QR）的按钮里。',
  }));
}

// ───────── 悬浮球（ui/ball.mjs）：开关和位置是全局的，存在扩展设置里 ─────────
let ball = null;
const ballSettings = () => entrySetting('ball');
function mountBall() {
  const s = ballSettings();
  if (!s.enabled) { if (ball) { ball.destroy(); ball = null; } return; }
  if (ball) return;
  ball = createFloatBall({
    document, window: globalThis, pos: s, title: 'MVU 变量库管理',
    items: [
      { label: '控制台', icon: 'fa-sliders', onClick: () => openConsole() },
      { label: '资料库', icon: 'fa-box-archive', onClick: () => openLibrary() },
    ],
    onMove(pos) { Object.assign(ballSettings(), pos); saveSettings(); },
  });
}

/** 卸掉本扩展放进页面的东西（界面、事件监听、定时器） */
export function dispose() {
  clearTimeout(refreshTimer);
  clearTimeout(repairTimer);
  if (globalThis[INTERCEPTOR] === interceptGeneration) delete globalThis[INTERCEPTOR];
  runtime.reload();
  bars.destroy();
  if (ball) { ball.destroy(); ball = null; }
  if (wandItem) { wandItem.remove(); wandItem = null; }
  try { const p = ctx().SlashCommandParser; if (p && p.commands && p.commands.mvk) delete p.commands.mvk; } catch (e) { console.debug(LOG, e); }
  while (cleanups.length) { try { cleanups.pop()(); } catch (e) { console.debug(LOG, e); } }
}

// MVU 在重跑旧楼层（「重演」、恢复旧楼层变量）时插件不存档；重演会一层接一层跑，提示只弹一次（10 秒内不重复）
let oldFloorNotedAt = 0;
function noteOldFloor() {
  const now = Date.now();
  if (now - oldFloorNotedAt < 10000) return;
  oldFloorNotedAt = now;
  toast('info', 'MVU 在重新处理旧楼层（比如「重演」），存档插件这次没有跟着存档，之前的存档保持不变。详情见控制台日志。');
}

function start() {
  mount();
  try { registerCommand(); } catch (e) { console.error(LOG, '注册 /mvk 命令失败', e); }
  globalThis[INTERCEPTOR] = interceptGeneration;
  const t = ctx().eventTypes || {};
  // 自动存档的几个处理函数先注册：它们要在控制台刷新之前把变量和仓库改好
  on(t.CHAT_CHANGED, () => { cfgCache = null; runtime.reload(); runtime.open(); clearTimeout(repairTimer); repairer.reset(); });
  on(t.CHARACTER_EDITED, () => { cfgCache = null; });
  on(MVU_COMMAND_PARSED, (variables, commands, text) => { runtime.onCommandParsed(variables, commands, text); });
  on(MVU_UPDATE_ENDED, (variables, before) => {
    const r = runtime.onUpdateEnded(variables, before);
    if (r && r.skipped) { noteOldFloor(); return; }
    if (!r || !r.stale) return;
    // 更新块是没写完（有头没尾）的，写完回复后补写那边会提醒或者直接补，这里不重复弹
    const cfg = archiveConfig();
    const m = ctx().chat[r.floor];
    if (cfg && m && !m.is_user && r.floor === ctx().chat.length - 1 && inspectUpdate(String(m.mes || ''), cfg.repair.thinkTags).broken) return;
    toast('warning', staleNote(r.floor));
  });
  on(t.MESSAGE_RECEIVED, onReplyReceived);
  on(OPEN_EVENT, name => { openByName(name); });
  on(t.GENERATION_AFTER_COMMANDS, (_type, _opts, dryRun) => { if (!dryRun) runtime.onGenerate(); });
  // 酒馆先发上面那个事件、后把用户这条消息加进聊天（1.19.1 public/script.js 的 Generate），所以消息加进来以后再算一次。
  // 装了 MVU 时它在同一个事件里处理用户楼层，runtime 会在「变量更新结束」里再算；这一条管没有 MVU 处理的情况。两次谁先谁后都一样。
  on(t.MESSAGE_SENT, () => { runtime.onGenerate(); });
  // 删楼先攒着、等酒馆删完再对齐：/del N 一条一条删，每删一条发一次这个事件（已知问题 12，1.19.1 power-user.js 的 doMesCut）
  on(t.MESSAGE_DELETED, () => { runtime.onDeletedLater(ctx().chat.length); });
  on(t.MESSAGE_SWIPED, id => { runtime.onSwiped(Number(id)); });
  // 额外模型那次请求：<记事> 按它实际带的最近几层重算（已知问题 6）。MVU 在额外模型分析期间会把酒馆全局变量 extra_analysis 设成 true
  on(t.CHAT_COMPLETION_PROMPT_READY, data => {
    if (!data || data.dryRun || !Array.isArray(data.chat) || !isExtraAnalysis()) return;
    const n = extraModelHistory();
    if (n) runtime.onExtraRequest(data.chat, n);
  });
  for (const name of [t.CHAT_CHANGED, t.MESSAGE_RECEIVED, t.MESSAGE_SWIPED, t.MESSAGE_DELETED, t.MESSAGE_EDITED, t.CHARACTER_EDITED, t.CHARACTER_MESSAGE_RENDERED, t.MESSAGE_UPDATED, t.MORE_MESSAGES_LOADED, MVU_UPDATE_ENDED]) on(name, scheduleRefresh);
  refreshAll();
  // 更新检查会让酒馆在服务器上联网查一次，可能要等几秒，所以放在后台，不挡界面
  checkUpdate(false).then(r => { if (r && r.status === 'available') toast('info', r.message); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
