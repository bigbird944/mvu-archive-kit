import { browseHistory, mountHistory } from './ui/player-history.mjs';
// MVU 变量库管理插件 · 扩展入口（v0.4，外壳第一、二步）
// 已经做了什么：
//   1. 在酒馆「扩展」页里放一个控制台：版本与更新、当前角色卡的检查结果、变量面板开关、两个只读页面的入口。
//   2. 打开页面时检查一次有没有新版本，有就提示。
//   3. 在聊天界面的魔法棒菜单里放「变量面板」入口（开关打开时才显示）。
//   4. （第二步）给卡装记事、撤回、导出备份、用备份还原。安装从不改原卡：先复制一份，只改副本。写卡逻辑在 shell/cardio.mjs。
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
//  11. （5d）模型接口：插件自己调用模型的几处（单独写大总结、图鉴的模板化和校正、写适配配置）用控制台「模型接口」页签选的那个
//      （酒馆当前连着的、酒馆保存的连接配置、自己填写；自己填的密钥只进浏览器的 localStorage）。逻辑在 shell/model.mjs。
//      校正写进最新一层时用 MVU 执行指令，那次执行发的事件插件自己挡掉（quietParse），另记「校正写入」节点。
// 还没做什么：AI 助手界面（所以卡自己带 MVU 变量的卡还没法自动写出适配配置）、适配配置的编辑界面。
// 状态：第一步（1～3）和第二步（4）驾驶员在真实酒馆里试过（第二步的撤回修过一次，修后驾驶员反馈没问题）；
//       第三步（5）驾驶员反馈能正常运作（口头结论）；楼层里的入口条（6）只做过离线测试。
// 只用 SillyTavern.getContext() 提供的公开内容，不直接引用酒馆内部模块。

import { createAutoUpdater, extensionNameFromUrl } from './core/updater.mjs';
import { inspectCard, removeInjection, SUMMARY_MODE_LABELS, META_KEY } from './core/cardkit.mjs';
import { normalizeConfig, stripNonStory, getPath, presetPlayer } from './core/core.mjs';
import { createVectorService, collectionIdOf, KEY_STORAGE as VECTOR_KEY, RERANK_KEY_STORAGE } from './shell/vectors.mjs';
import { expandMirror, mirrorText } from './core/mirror.mjs';
import { normalizeVectorSettings, vectorQueryText, TAVERN_SOURCES, effectiveModel, stringHash } from './core/vector.mjs';
import { planReplay } from './core/replay.mjs';
import * as settings from './core/settings.mjs';
import { mountViewer } from './ui/viewer.mjs';
import { createConsoleDialog } from './ui/console.mjs';
import { createFloatBall, normalizeBallPos } from './ui/ball.mjs';
import { mountStatusPanel } from './ui/status.mjs';
import { EXTENSION_ID, STORE_KEY, MVU_UPDATE_ENDED, MVU_COMMAND_PARSED, latestStatData, latestStoredStatData, readStore, cardOf, activeKeysOf, describeInspection, presetLabel, cardTitle, currentCardDrift } from './shell/host.mjs';
import { protectedChat } from './shell/knowledge.mjs';
import { createRuntime } from './shell/runtime.mjs';
import { createRepairer } from './shell/repair.mjs';
import { inspectUpdate, parseTagInput } from './core/repair.mjs';
import { statAt, registeredMvuSchema } from './shell/host.mjs';
import { same } from './core/history.mjs';
import { confirmedSnapshots, floorTarget, policy, storyView } from './shell/confirmed.mjs';
import {messageSig} from './core/reply.mjs';
import {exportCheckpoint, recoverCopy} from './core/recovery.mjs';
import { recordSamples } from './core/schema.mjs';
import { createInlineBars } from './ui/inline.mjs';
import { installPreset, uninstallPreset, exportBackup, restoreFromBackup, previewInstall, toWorldEntry, installUpAddon, uninstallUpAddon, previewUpAddon, installNativeRework } from './shell/cardio.mjs';
import { extractNotesBlock } from './core/rework.mjs';
import { inspectUp } from './core/upaddon.mjs';
import { mountDexPage } from './ui/dexpage.mjs';
import { renderDupes } from './ui/dupes.mjs';
import { NOTES_ID, NOTES_KIT, presetById, readPresetFiles, assembleSections } from './core/mvupreset.mjs';
import { fullPhoneApps } from './ui/upfull-apps.mjs';
import { phoneDisplay, isFullPhone } from './core/upfull.mjs';
import { createModelCaller, MODES, storableModelSettings } from './shell/model.mjs';
import { createNativeBlock } from './ui/native.mjs';
import { createFieldLayerBlock } from './ui/fields.mjs';
import { createChatNames } from './ui/chatnames.mjs';
import { buildViewModel } from './ui/viewer-data.mjs';
import { parseKitEntries, kitEntriesOf } from './core/kitentry.mjs';

const BASE = new URL('.', import.meta.url);
const LOG = '[存档插件]';
const ctx = () => globalThis.SillyTavern.getContext();
const scopedChat = () => protectedChat(ctx());
const cleanups = [];
const instance = Symbol.for('mvu-archive-kit.dispose');
let disposed = false;
let queryEpoch = 0;
let vectorRequest = 0;
let storyWarnings = new WeakMap();
function scanStory(m) {
  return storyView(m?.mes || '', policy(ctx()), message => {
    if (storyWarnings.get(m) === m.mes) return;
    storyWarnings.set(m, m.mes);
    toast('warning', message);
  });
}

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

// ───────── 第 22d 条：作者参数写在卡绑定的世界书里的 [mvu_kit] 条目（规格书 §9.29） ─────────
// 每次刷新时读一遍（酒馆自己缓存世界书，不费事），和本地记下的比：变了就换成新的作者参数，玩家改过的保留。
const kitStatus = new Map(); // 头像文件名 → 这张卡的条目读得怎么样（给控制台显示）
const kitNoted = new Map();  // 头像文件名 → 上次弹过提示的条目 hash（同一份条目只弹一次）
async function syncKit(found, stat) {
  if (!found || !found.id || !found.card) return null;
  const c = ctx();
  const yaml = globalThis.SillyTavern && globalThis.SillyTavern.libs && globalThis.SillyTavern.libs.yaml;
  let st;
  try {
    // 酒馆读不存在的世界书不报错、给一本空书，所以先查世界书名单：不在名单里 = 没导入，改读卡里自带的
    const src = await kitEntriesOf(found.card, name => {
      const names = typeof c.getWorldInfoNames === 'function' ? c.getWorldInfoNames() : null;
      return Array.isArray(names) && !names.includes(name) ? null : c.loadWorldInfo(name);
    });
    const r = parseKitEntries({ entries: src.entries, parse: yaml && typeof yaml.parse === 'function' ? t => yaml.parse(t) : null, variables: stat });
    const fallback = src.fallback === 'world-kit-missing' ? '绑定世界书缺少 [mvu_kit] 条目'
      : src.fallback === 'world-read-failed' ? '读取绑定世界书时出错'
      : src.fallback === 'world-unavailable' ? '未找到绑定世界书' : '';
    if (fallback && r.found) r.warnings.unshift(fallback + '，本次读取卡内世界书。请核对两份配置。');
    if (!r.found && src.fallback === 'world-read-failed') r.errors.push('读取绑定世界书时出错，请检查世界书能否打开后刷新。');
    st = { fallback:src.fallback, source: src.source, world: src.world, found: r.found, names: r.names, errors: r.errors, warnings: r.warnings, hash: r.hash, record: null, cleared: false };
    const all = profiles();
    if (!r.found && !r.errors.length) st.cleared = settings.clearAuthorEntry(all, found.id);
    else if (r.config) {
      st.record = settings.recordAuthorEntry(all, found.id, found.card, { config: r.config, hash: r.hash, world: src.world, source: src.source, names: r.names, now: new Date().toISOString() });
      if (st.record.errors.length) st.errors = st.record.errors.map(m => `换成新的作者参数时检查没通过：${m}`);
    }
    if (st.cleared || (st.record && st.record.changed)) {
      saveSettings(); cfgCache = null;
      if (vectors.settings().enabled && !disposed) scheduleVectorSync(500);
    }
  } catch (e) {
    console.error(LOG, '读 [mvu_kit] 条目出错', e);
    st = { source: 'none', world: '', found: 0, names: [], errors: [`读 [mvu_kit] 条目时出错：${e && e.message ? e.message : e}`], warnings: [], hash: '', record: null, cleared: false };
  }
  st.saved = settings.authorRecord(profiles(), found.id);
  kitStatus.set(found.id, st);
  return st;
}
/** 当前聊天这张卡的条目有变化时弹一次提示（控制台里看别的卡时不弹） */
function noteKit(st, cardId) {
  if (!st || !cardId) return;
  const key = st.errors[0] || st.hash || (st.cleared ? 'cleared' : '');
  if (!key || kitNoted.get(cardId) === key) return;
  if (st.errors.length) { kitNoted.set(cardId, key); toast('warning', `这张卡世界书里的 [mvu_kit] 条目没读成（${st.errors[0]}${st.errors.length > 1 ? ` 等 ${st.errors.length} 处` : ''}）。${st.saved ? '先用上次读到的作者参数。' : ''}详情见控制台「卡设置」。`); return; }
  if (st.cleared) { kitNoted.set(cardId, key); toast('info', '这张卡世界书里的 [mvu_kit] 条目没有了，本地记的作者参数已去掉；你存过的设置不变。'); return; }
  const rec = st.record;
  if (!rec || !rec.changed) { kitNoted.set(cardId, key); return; }
  kitNoted.set(cardId, key);
  if (rec.first) toast('info', `读到了这张卡世界书里的 [mvu_kit] 条目（${st.found} 条），按卡作者的参数设好了。`);
  else if (rec.items.length) toast('info', `卡作者更新了参数：${rec.items.join('、')}。你自己改过的设置保留了。`);
}
/** 控制台「卡设置」里那一行：作者参数从哪来、有没有错 */
function kitLine(cardId) {
  const st = kitStatus.get(cardId);
  if (!st) return '';
  if (!st.found) return st.errors[0] || (st.world ? '绑定世界书和卡内均未找到 [mvu_kit] 条目。需要自动编号时请检查绑定或本地适配配置。' : '');
  const where = st.source === 'world' ? `世界书「${st.world}」` : st.source === 'card' ? '卡里自带的世界书' : '世界书';
  const lines = [`卡作者参数：读自${where}的 ${st.found} 条 [mvu_kit] 条目（${st.names.join('、')}）。${st.errors.length ? `没读成，${st.saved ? '先用上次读到的' : '没有用'}：` : ''}`];
  for (const m of [...st.errors, ...st.warnings]) lines.push(`· ${m}`);
  return lines.join('\n');
}

// ───────── 当前这张卡、这段聊天的情况 ─────────
const state = { cardId: '', card: null, inspection: null, bare: null, stat: null, floor: -1, panel: null, manifest: null, update: null };

async function refreshState() {
  const c0 = ctx();
  try { if (typeof c0.unshallowCharacter === 'function' && c0.characterId !== undefined) await c0.unshallowCharacter(c0.characterId); } catch (e) { console.debug(LOG, '补全角色数据失败', e); }
  const c = ctx(); // 等补全的时候可能换了卡：卡和聊天按等完以后的此刻再取一次，两边对得上（12-13 自检）
  const found = cardOf(c.characters, c.characterId);
  const latest = latestStoredStatData(c.chat);
  state.cardId = found ? found.id : '';
  state.card = found ? found.card : null;
  state.stat = latest ? latest.data : null;
  state.floor = latest ? latest.floor : -1;
  state.inspection = found ? inspectCard(found.card, { statData: latest ? latest.data : undefined }) : null;
  // 「如果要装」用的检查：先把本插件自己的东西去掉再看，也不看聊天里的变量（装好以后要开新聊天）
  state.bare = found ? inspectCard(removeInjection(found.card)) : null;
  if (found) noteKit(await syncKit(found, state.stat), found.id);
  const profile = state.cardId ? settings.resolveProfile(profiles(), state.cardId, state.card).profile : null;
  state.profile = profile;
  state.panel = settings.resolveStatusPanel(profile, state.inspection, { labelOf: presetLabel });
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
  if (found) await syncKit(found, null);
  const profile = found ? settings.resolveProfile(profiles(), found.id, found.card).profile : null;
  const inspection = found ? inspectCard(found.card) : null;
  Object.assign(view, {
    cardId: found ? found.id : '', card: found ? found.card : null, inspection, bare: found ? inspectCard(removeInjection(found.card)) : null,
    profile, panel: settings.resolveStatusPanel(profile, inspection, { labelOf: presetLabel }), archive: settings.resolveArchive(profile), current: false,
  });
}

// ───────── 楼层里的入口条（界面在 ui/inline.mjs） ─────────
const bars = createInlineBars({
  document,
  getChat: () => ctx().chat,
  getOptions: () => ({ panel: !scopedChat() && !!(state.cardId && state.panel && state.panel.enabled), archive: !!(state.cardId && state.archive && state.archive.enabled) }),
  getStat: floor => scopedChat() ? null : statAt(ctx().chat, floor),
  getLayout: () => state.layout || null,
  nameOf: key => archiveNameOf(key),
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
  const archive = settings.resolveArchive(profile);
  const config = archive.enabled ? settings.effectiveConfig(profile) : null;
  const keep = policy(c).retainOnAbsence;
  const links = policy(c).summaryLinks;
  if (config && Object.hasOwn(policy(c), 'retrieval')) config.retrieval = structuredClone(policy(c).retrieval);
  if (config && links && typeof links.collection === 'string' &&
      config.collections.some(col => !col.inbox && col.id === links.collection) &&
      Array.isArray(links.fields) && links.fields.every(k => typeof k === 'string' && k))
    config.summaryLinks = { collection: links.collection, fields: [...links.fields] };
  if (config && Array.isArray(keep)) config.retainOnAbsence = config.collections
    .filter(col => !col.inbox && keep.includes(col.id)).map(col => col.id);
  cfgCache = { id: ch.avatar, config, archive };
  return config;
}
// 只报告当前聊天的检查结论，不把整份条目、变量或存档交给调用者。
function configIssue() {
  const c = ctx(), ch = c.characters?.[c.characterId];
  if (c.groupId) return {code:'group-chat', reason:'群聊不运行普通自动存档，请切换到单人聊天。'};
  if (!ch?.avatar || !ch.data) return {code:'card-not-ready', reason:'角色卡尚未加载，请先打开这张卡的聊天。'};
  const st = kitStatus.get(ch.avatar);
  const archive = cfgCache?.id === ch.avatar && cfgCache.archive;
  if (archive?.source === 'user' && !archive.enabled)
    return {code:'archive-disabled', reason:'这张卡的自动存档已关闭，请在资料库控制台「这张卡 → 卡设置」打开自动存档。'};
  if (st?.errors.length) return {code:'config-invalid', reason:'适配配置读取失败，请在「卡设置」核对 [mvu_kit] 报错和插件版本。'};
  if (!st) return {code:'config-loading', reason:'尚未读完这张卡的适配配置，请稍后在「卡设置」确认。'};
  if (!st.found && st.world) return {code:'kit-missing', reason:'绑定世界书和卡内均未找到 [mvu_kit]，请检查绑定的主世界书和条目名称。'};
  return {code:'config-missing', reason:'没有可用的对象集合，请检查 [mvu_kit] 或本地适配配置中的集合路径。'};
}
function configWarning() {
  const c = ctx(), st = kitStatus.get(c.characters?.[c.characterId]?.avatar);
  if (st?.errors.length) return '新适配配置读取失败，正在沿用已有设置。请在「卡设置」核对错误和插件版本。';
  if (st?.fallback && st.found) return st.warnings[0];
  if (st?.world && !st.found) return '绑定世界书和卡内均未找到 [mvu_kit]，当前使用已有适配配置，请核对来源。';
}
// ───────── 5d：模型接口（shell/model.mjs）。设置存在扩展设置的 model 里（不含密钥），密钥只在 localStorage ─────────
const modelCaller = createModelCaller({
  ctx,
  getSettings: () => { profiles(); return ctx().extensionSettings[EXTENSION_ID].model; },
  storage: globalThis.localStorage,
});
function saveModelSettings(patchObj) {
  profiles();
  const own = ctx().extensionSettings[EXTENSION_ID];
  own.model = storableModelSettings({ ...modelCaller.settings(), ...patchObj });
  saveSettings();
}
// ───────── v0.8 第 12 条：向量化（shell/vectors.mjs，规格书 §9.30）。设置存在扩展设置的 vector 里（不含密钥），默认关 ─────────
const vectors = createVectorService({
  ctx,
  getSettings: () => { profiles(); return ctx().extensionSettings[EXTENSION_ID].vector; },
  storage: globalThis.localStorage,
  log: (level, message) => console.warn(LOG, message),
});
function saveVectorSettings(patchObj) {
  vectorRequest++;
  runtime.setSemantic(null);
  profiles();
  const own = ctx().extensionSettings[EXTENSION_ID];
  const cur = vectors.settings();
  const next = normalizeVectorSettings({ ...cur, ...patchObj, rerank: { ...cur.rerank, ...(patchObj.rerank || {}) } });
  own.vector = next;
  saveSettings();
  if (next.enabled) scheduleVectorSync(0);
}
const chatIdNow = () => { try { const c = ctx(); return typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() || '' : ''; } catch { return ''; } };
let vectorTimer = null;
function prepareVectorSource() {
  const cfg=archiveConfig();
  if (!cfg || scopedChat() || repairUpTo >= 0) return null;
  if (vectors.settings().expanded && cfg.mirror &&
      cfg.collections.some(c=>c.vectorScope==='all' || (c.id===cfg.notes?.open && !c.vectorScope)))
    runtime.syncManual();
  return runtime.vectorSource();
}
/** 仓库存了以后过一会儿（攒一攒）把向量库对齐；没开、没有配置时什么都不做 */
function scheduleVectorSync(ms = 4000) {
  if (!vectors.settings().enabled) return;
  clearTimeout(vectorTimer);
  vectorTimer = setTimeout(() => {
    vectorTimer = null;
    if (disposed || !vectors.settings().enabled) return;
    const src = prepareVectorSource();
    const chatId = chatIdNow();
    if (!src || !chatId) return;
    const epoch=queryEpoch, config=JSON.stringify(src.config);
    vectors.sync({ ...src, chatId, valid:()=>!disposed && epoch===queryEpoch && chatId===chatIdNow() && !scopedChat() && JSON.stringify(archiveConfig())===config })
      .then(() => { if (!disposed && ui.vecStatus) renderVector(); }).catch(e => console.debug(LOG, e));
  }, ms);
}
cleanups.push(() => clearTimeout(vectorTimer));

// ───────── 第 18 条：正文里点名字看档案（ui/chatnames.mjs，规格书 §9.10 方案 B） ─────────
let storeVersion = 0; // 仓库每写一次加 1：名字表按它重算
let namesCache = null;
/** 当前聊天能点的名字（存档、图鉴里的名称和别名 → 对象）；这张卡没开自动存档时 null */
function playerMode() {
  if (scopedChat()) return true;
  try { return !!(globalThis.__isphSimX?.dashboard?.() || globalThis.__simxPlayer?.active?.()); }
  catch { return true; } // 视角检查失败时不展示完整索引
}
function namesView() {
  if (scopedChat()) return null;
  const cfg = archiveConfig();
  if (!cfg) return null;
  const player=globalThis.__simxPlayer;
  if (playerMode()) {
    try { return player?.nameIndex?.() || null; } catch { return null; }
  }
  const key = `${chatIdNow()}|${storeVersion}`;
  if (namesCache && namesCache.key === key) return namesCache.view;
  const vm = buildViewModel({ store: readStore(ctx().chatMetadata), config: cfg });
  namesCache = { key, view: { names: vm.names, ids: vm.ids, version: key } };
  return namesCache.view;
}
const chatNames = createChatNames({
  document,
  chatRoot: () => document.getElementById('chat'),
  enabled: () => !!entrySetting('names').enabled,
  view: namesView,
  open: t => (t.tab === 'dex' ? openLibrary('dex', { dex: t.id }) : openLibrary('archive', { archive: { tab: 'archive', id: t.id } })),
  notify: (level, text) => toast(level, text),
});
cleanups.push(() => chatNames.destroy());

// 插件自己让 MVU 执行指令（校正的预览）时，MVU 照样发「指令解析完」「变量更新结束」事件；这段时间里自动存档不接这些事件（§9.28.2d）
let quietParse = 0;

function notifyReview(type,floor){
  const c=ctx(),row=c.chat[floor];
  if(row&&floor===c.chat.length-1)globalThis.dispatchEvent(new CustomEvent(type,{
    detail:{chatId:c.getCurrentChatId(),floor,swipe:row.swipe_id??0}
  }));
}

const runtime = createRuntime({
  context: ctx,
  disposed: () => disposed,
  invalidateView() {
    if (!scopedChat() && !personalPage?.isOpen()) return;
    queryEpoch++;
    checkHistories('invalidate');
    personalPage?.close();
    libraryPage?.close();
    if (phoneBox) closePhone();
    if (!disposed) scheduleRefresh();
  },
  reviewId(){
    const c=ctx();
    return !c.groupId&&c.characters?.[c.characterId]?.data?.extensions?.mvk_review;
  },
  reviewUpdate(payload){
    const chat=ctx().chat;
    const request=chat.slice(0,payload.floor+1).reverse().find(row=>row.is_user)?.mes??'';
    let accepted=false,error='';
    globalThis.dispatchEvent(new CustomEvent('mvk:review-update',{detail:{
      ...payload,request,accept:(ok,stage)=>{accepted=ok===true && (!payload.stage || stage===payload.stage)},reject:msg=>{error=String(msg||'核对失败')}
    }}));
    if(error||!accepted)throw Error(error||'卡片核对脚本未就绪');
    if(!payload.stage && !payload.historical)notifyReview('mvk:review-passed',payload.floor);
  },
  reviewFailed(message,floor){
    toast('warning','本轮变量已回退，未存档。'+message);
    notifyReview('mvk:review-failed',floor);
  },
  updateDiagnostics(payload){
    const c = ctx();
    const floor = Number.isInteger(payload?.floor) ? payload.floor : c.chat.length - 1;
    globalThis.dispatchEvent?.(new CustomEvent('mvu-archive:update-diagnostics', {
      detail: { ...structuredClone(payload || {}), chatId: c.getCurrentChatId?.() || c.chatId || '', floor,
        swipeId: c.chat[floor]?.swipe_id ?? 0 },
    }));
  },
  getConfig: archiveConfig, configIssue, configWarning,
  checkingCurrentFloor: () => !disposed && repairUpTo < 0 && !!chatIdNow(),
  readStore: () => {
    const meta = ctx().chatMetadata;
    if (!meta) throw Error('聊天存档尚未就绪');
    return readStore(meta, {strict:true});
  },
  readSnapshotStore: () => {
    const c = ctx();
    if (!(c.getCurrentChatId?.() || c.chatId) || !c.chatMetadata) return null;
    return readStore(c.chatMetadata, { strict: true });
  },
  writeStore(store) {
    const c = ctx();
    if (!c.chatMetadata.variables || typeof c.chatMetadata.variables !== 'object') c.chatMetadata.variables = {};
    const vars = c.chatMetadata.variables;
    const had = Object.hasOwn(vars, STORE_KEY), old = vars[STORE_KEY];
    vars[STORE_KEY] = store;
    try { c.saveMetadataDebounced(); }
    catch (error) {
      if (had) vars[STORE_KEY] = old;
      else delete vars[STORE_KEY];
      throw error;
    }
    storeVersion++;
    scheduleRefresh();
    scheduleVectorSync();
  },
  // 第 18 条：重名的对象让模型在正文里带〔编号〕（可选，默认关）
  uidHint: () => { const n = entrySetting('names'); return !!(n.enabled && n.uidHint); },
  getFloor: () => ctx().chat.length - 1,
  // MVU 在处理哪一层：用它「指令解析完」事件带的那段文字，从后往前在聊天里找原文一样的楼层
  findFloorByText: text => { const c = ctx().chat; for (let i = c.length - 1; i >= 0; i--) if (c[i] && c[i].mes === text) return i; return -1; },
  isUserFloor: floor => { const c = ctx().chat; const m = c[Number.isInteger(floor) ? floor : c.length - 1]; return !!(m && m.is_user); },
  // 每层消息的标识：发送时间（酒馆存的是精确到毫秒的时间）+ 是谁发的。删了中间楼层时靠它认出删的是哪几层
  getFloorSig: floor => messageSig(ctx().chat[floor]),
  getChatSigs: () => ctx().chat.map(messageSig),
  getReadStat: () => latestStatData(ctx().chat),
  getStat: () => latestStoredStatData(ctx().chat)?.data ?? null,
  // 比对补记（§9.28.7）：最新一层有变量的楼层和它的变量
  getLatestStat: () => latestStoredStatData(ctx().chat),
  // 同名处理（第 22c 条）：改好的变量写进最新一层（不新建楼层、不跑 MVU 指令），写完存聊天、刷新页面
  async writeLatestStat(floor, stat) {
    const M = globalThis.Mvu;
    if (!M || typeof M.replaceMvuData !== 'function' || typeof M.getMvuData !== 'function') throw new Error('没有 MVU（或这一版 MVU 没有需要的接口）');
    const latest = latestStoredStatData(ctx().chat);
    if (!latest || latest.floor !== floor) throw new Error('聊天变了（有了新楼层或删了楼层），请重新打开待处理');
    const target = floorTarget(ctx, floor);
    if (!target) throw Error('聊天未就绪');
    const vars = structuredClone(M.getMvuData({ type: 'message', message_id: floor }));
    if (!vars || typeof vars !== 'object') throw new Error('读不到这一层的变量');
    vars.stat_data = stat;
    await M.replaceMvuData(vars, { type: 'message', message_id: floor });
    if (disposed || !same(target.read(), stat)) throw Error('写回后未能核实原楼变量，请核对当前聊天。');
    try { await ctx().saveChat(); } catch (e) { console.debug(LOG, e); }
    scheduleRefresh();
  },
  // 这张卡通用的图鉴（§9.28.1 第 2 条）：存在扩展设置里，按头像文件名分卡（和按卡保存的设置同一个标识）
  readCardDex: () => {
    const c = ctx();
    const ch = c.characterId !== undefined && c.characterId !== null && Array.isArray(c.characters) ? c.characters[Number(c.characterId)] : null;
    if (!ch || !ch.avatar) return {};
    return c.extensionSettings[EXTENSION_ID]?.dex?.[ch.avatar] || {};
  },
  writeCardDex(data) {
    const c = ctx(), avatar = c.characters?.[c.characterId]?.avatar;
    if (!avatar) throw Error('当前角色卡不可用');
    profiles();
    (c.extensionSettings[EXTENSION_ID].dex ||= {})[avatar] = data;
    saveSettings();
  },
  getFloorText: floor => { const m = ctx().chat[floor]; return m && typeof m.mes === 'string' ? m.mes : ''; },
  // 单独写大总结（§9.28.10）：发一次请求，不带聊天记录、不生成楼层。5d 起用「模型接口」页签选的那个（默认还是酒馆当前连着的，generateRaw）
  generateRaw: ({ system, prompt }) => modelCaller.call({ system, prompt }),
  getMessages: () => ctx().chat.slice(-10).map(scanStory),
  getStoryText: floor => scanStory(ctx().chat[floor]),
  // 没被隐藏的楼层（别的隐藏脚本、/hide 会把旧楼层标成 is_system，酒馆不发它们）：推算这次会发哪些楼层用
  getVisibleFloors: () => ctx().chat.map((m, i) => (m && !m.is_system ? i : -1)).filter(i => i >= 0),
  // 1 = 插在聊天记录里（按深度）；深度 1 = 最后一条消息之前；不参与世界书扫描；0 = 系统身份
  setPrompt: text => { const c = ctx(); if (typeof c.setExtensionPrompt === 'function') c.setExtensionPrompt(EXTENSION_ID, text, 1, 1, false, 0); },
  notify: toast,
  log(level, message, error) { (level === 'error' ? console.error : console.log)(LOG, message, error || ''); },
});
function describeArchiveStatus() {
  const s = runtime.status();
  const query = s.retrieval;
  const budget = !query ? '' : query.status === 'invalid' ? ' 检索配置无效，本轮未加入资料。'
    : ` 本轮检索命中 ${query.matched} 个，放入 ${query.shown} 个，插件提示共 ${query.chars} 字符。` +
      (query.omitted.clipped.length ? ` 部分字段省略于 ${query.omitted.clipped.join('、')}。` : '') +
      (query.skipped.length ? ` 预算不足，已省略${query.skipped.join('、')}。` : '');
  if (s.updateDiagnostics?.skipped) return s.updateDiagnostics.reason;
  if (s.error) return `最近一次出错：${s.error} ${s.commit || ""}`;
  if (scopedChat()) return '本卡按人物读取，仅收录卡端确认的资料。';
  if (s.commit && (s.floor < 0 || s.commitState !== 'local')) return s.commit;
  // 打开这段聊天时回退掉的那一段（已知问题 11：分支、检查点把仓库连后面楼层的存档一起抄过来）
  const alignNote = s.aligned ? ` 打开这段聊天时，存档记到了第 ${s.aligned.to} 层、聊天只有 ${s.aligned.from} 层（多半是从别的聊天分出来的），已把多出来的第 ${s.aligned.from}–${s.aligned.to} 层回退掉。` : '';
  // 状态只记这次打开页面以后的（刷新后清零），所以写「这次打开页面后」：12-13 实机刷新后显示「还没有处理过」，可这段聊天其实更新过
  if (s.floor < 0) return `这次打开页面后，这段聊天里还没有处理过变量更新。${alignNote}${budget}`;
  const parts = [`更新存档 ${s.mirrored} 个`, `移出 ${s.evicted} 个`, `读回 ${s.restored} 个`];
  const n = runtime.notes();
  if (n) parts.push(`记事：摘要 ${n.summaries} 条（${n.unmerged} 条没合并）、总结 ${n.digests} 条、大总结 ${n.events} 条、未了结 ${n.open} 条`);
  if (s.merged) parts.push(`补回字段 ${s.merged} 个`);
  if (s.backedUp) parts.push('做了一次备份');
  const gaps = runtime.gaps();
  const gapNote = gaps.length
    ? ` 注意：这段聊天里删掉过 ${gaps.length} 处中间楼层，最近一次是原来的第 ${gaps[gaps.length - 1].floors.join('、')} 层。那几层的存档变化保留着，摘要标为「楼层已删除」，可以在存档查看页的「摘要」里看到。`
    : '';
  return `最近一次（第 ${s.floor} 层）：${parts.join('，')}。${s.commit || ""}${gapNote}${alignNote}${budget}${s.staleFloor >= 0 ? ` 注意：${staleNote(s.staleFloor)}` : ''}`;
}
/** 回复里写了变量更新，变量却没变时给用户看的话 */
function staleNote(floor) {
  return `第 ${floor} 层的回复里写了变量更新，但变量没有变化。多半是更新块的格式有问题（比如漏了结束标签），MVU 没有执行，这一轮的摘要也没有存下。重新生成这一层可以补上；如果是最后一层，也可以在控制台点「补写最后一层」。`;
}

// ───────── 变量更新块写坏了自动补写（规格书 §9.24 第一条；逻辑在 shell/repair.mjs、core/repair.mjs） ─────────
let repairing = false; // 补写的那次后台请求进行中：拦截器照常按隐藏楼层设置截
let repairUpTo = -1; // 补写中间楼层（第 13 条）：那次请求聊天只发到第几层；-1 = 不截
let repairTimer = 0;
const repairer = createRepairer({
  getConfig: () => scopedChat() ? null : archiveConfig(),
  getChat: () => ctx().chat,
  getChatId: () => { const c = ctx(); return String((typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId) ?? ''); },
  hasMvu: () => { const M = globalThis.Mvu; return !!(M && typeof M.parseMessage === 'function' && typeof M.replaceMvuData === 'function' && typeof M.getMvuData === 'function'); },
  // 只读「更新方式」这一项（MVU 的设置里还存着接口密钥，不整块读）
  updateMode: () => mvuUpdateMode(),
  async generate(prompt, opts = {}) {
    repairing = true;
    repairUpTo = Number.isInteger(opts.upTo) ? opts.upTo : -1;
    try { return String(await ctx().generateQuietPrompt({ quietPrompt: prompt, removeReasoning: true }) || ''); } finally { repairing = false; repairUpTo = -1; }
  },
  // 第 13 条（§9.31）：像点 MVU 面板的「重试额外模型解析」一样触发它。那是酒馆助手的脚本按钮：点按钮 = 发事件「脚本编号_按钮名的散列」
  // （酒馆助手 getButtonEvent；散列和酒馆的 getStringHash 同一种算法），MVU 不管按钮显不显示都在听。带这个按钮、开着的脚本就是 MVU 所在的脚本
  async retryExtra() {
    const TH = globalThis.TavernHelper;
    if (!TH || typeof TH.getScriptTrees !== 'function') return { ok: false, reason: '没有酒馆助手' };
    const name = '重试额外模型解析';
    const flat = list => (Array.isArray(list) ? list : []).flatMap(x => (x && x.type === 'folder' ? (x.enabled === false ? [] : flat(x.scripts)) : [x]));
    const ids = [];
    for (const type of ['character', 'preset', 'global']) {
      let trees = [];
      try { trees = TH.getScriptTrees({ type }); } catch { continue; }
      for (const sc of flat(trees)) if (sc && sc.id && sc.enabled && sc.button && Array.isArray(sc.button.buttons) && sc.button.buttons.some(b => b && b.name === name)) ids.push(String(sc.id));
    }
    if (!ids.length) return { ok: false, reason: '开着的脚本里没找到 MVU 的「重试额外模型解析」按钮' };
    if (new Set(ids).size !== 1) return { ok: false, reason: '有多个不同脚本提供重试按钮，请仅启用当前的 MVU 脚本' };
    const id = ids[0];
    await ctx().eventSource.emit(`${id}_${stringHash(name)}`);
    return { ok: true };
  },
  // 补中间楼层（第 13 条，§9.31）：能不能重演到最后一层；起点（第 N 层之前最近一层带变量的）的变量
  planReplay(id) {
    const chat = ctx().chat;
    const p = planReplay(chat.map((m, i) => ({ floor: i, has: !!statAt(chat, i) })), id);
    if (p.ok) p.prevStat = statAt(chat, p.from);
    else { const prev = latestStoredStatData(chat.slice(0, id)); if (prev) p.prevStat = prev.data; }
    return p;
  },
  // 补中间楼层：让 MVU 在起点的变量上执行补好的第 N 层（插件按第 N 层换编号、读回，不存档），再把之后每一层的变化叠上去，写进最后一层
  async replayFrom(id, text, plan) {
    const M = globalThis.Mvu;
    const c = ctx();
    const chat = c.chat;
    const lastFloor = chat.length - 1;
    const origin = floorTarget(ctx, id), destination = floorTarget(ctx);
    const epoch = queryEpoch;
    const valid = () => !disposed && epoch === queryEpoch && origin?.valid() && destination?.valid();
    if (!valid()) return {ok:false,reason:'原楼不可用'};
    const initial = destination.read();
    const old = M.getMvuData({ type: 'message', message_id: plan.from });
    if (!old || typeof old !== 'object' || !old.stat_data) return { ok: false, reason: `读不到第 ${plan.from} 层的变量` };
    let vars;
    runtime.beginReplay(id);
    try { vars = await M.parseMessage(text, structuredClone(old)); } catch (e) { runtime.endReplay(); throw e; }
    if (!vars || !vars.stat_data) { runtime.endReplay(); return { ok: false, reason: 'MVU 没能执行补好的更新块' }; }
    const statN = structuredClone(vars.stat_data);
    // 第 N 层补出来的摘要按楼层插进仓库：先从要往后叠的那份里拿掉，免得留在投递口里、下一轮被当成新写的再收一次
    const cfg = archiveConfig();
    const nc = cfg && cfg.notes;
    const start = structuredClone(vars.stat_data);
    if (nc) { const box = getPath(start, nc.path); if (box && typeof box === 'object' && Array.isArray(box[nc.summary])) box[nc.summary] = []; if (nc.experience && box?.[nc.experience]) box[nc.experience] = {}; }
    const anchor = statAt(chat, id) ? id : plan.from;
    const floors = [anchor, ...plan.steps];
    const steps = plan.steps.map((k, i) => ({ floor: k, prev: statAt(chat, floors[i]), cur: statAt(chat, k) }));
    let lastStat;
    try { lastStat = runtime.replayChecked(id, old.stat_data, statN, start, steps); }
    catch (error) { runtime.endReplay(); return {ok:false,reason:'补写核对未通过，'+error.message}; }
    const target = structuredClone(M.getMvuData({ type: 'message', message_id: lastFloor }));
    if (!target || typeof target !== 'object') { runtime.endReplay(); return { ok: false, reason: `读不到第 ${lastFloor} 层的变量` }; }
    if (!valid() || !same(initial,destination.read())) { runtime.endReplay(); return { ok: false, reason: '重演期间聊天或变量变了' }; }
    target.stat_data = lastStat;
    try { await M.replaceMvuData(target, { type: 'message', message_id: lastFloor }); }
    catch (error) { runtime.endReplay(); throw error; }
    if (!valid() || !same(destination.read(),lastStat)) {
      runtime.endReplay();
      throw Error('重演写回后未能核对原楼，请检查变量，勿重复补写。');
    }
    const r = runtime.endReplay({ statN, lastFloor, lastStat: structuredClone(lastStat) });
    if (!r) throw Error('末楼变量已更新，归档失败，勿重复补写。');
    scheduleRefresh();
    return { ok: true, last: lastFloor, summaries: r ? r.summaries : 0 };
  },
  // 和 MVU 自己处理一条回复时一样：取这一层之前最近一层的变量，解析这一层的文字，写回这一层
  async applyVariables(id, text, unchanged = () => true) {
    const M = globalThis.Mvu;
    const target = floorTarget(ctx);
    if (!target || target.floor !== id) return false;
    const initial = structuredClone(target.read());
    const prev = latestStoredStatData(ctx().chat.slice(0, id));
    if (!prev) return false;
    const old = M.getMvuData({ type: 'message', message_id: prev.floor });
    if (!old || typeof old !== 'object' || !old.stat_data) return false;
    const vars = await M.parseMessage(text, structuredClone(old));
    const review = runtime.status();
    if (review?.rejected) return { rejected: true, reason: review.commit || '审核拒绝，变量未写入。' };
    if (!vars?.stat_data || disposed || !unchanged() || !target.valid() || !same(target.read(), initial)) return false;
    await M.replaceMvuData(vars, { type: 'message', message_id: id });
    if (disposed || !target.valid()) return {unverified:true};
    const result = runtime.checkUpdate();
    if (!result && !same(target.read(), vars.stat_data)) return {unverified:true};
    return {pending:runtime.status().commitState === 'failed'};
  },
  async writeMessage(id, text) {
    const c = ctx();
    const m = c.chat[id];
    const receipt = floorTarget(ctx,id)?.receipt();
    m.mes = text;
    if (receipt) floorTarget(ctx,id)?.remember(receipt);
    const sw = m.swipe_id ?? 0;
    if (Array.isArray(m.swipes) && sw < m.swipes.length) m.swipes[sw] = text;
    // 酒馆只画最近的几十层：补写中间楼层时那一层多半不在页面上（实机 12-13：第 86 层 updateMessageBlock 报 getAttribute），在页面上的才重画
    if (globalThis.document.querySelector(`#chat .mes[mesid="${id}"]`)) c.updateMessageBlock(id, m);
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
/** MVU 的更新方式（只读这一项，MVU 的设置里还存着接口密钥） */
const mvuUpdateMode = () => { const s = ctx().extensionSettings.mvu_settings; return s && typeof s.更新方式 === 'string' ? s.更新方式 : ''; };
/** 补写中间楼层（第 13 条，§9.31） */
async function doRepairFloor(floor) {
  const ask = info => confirmBox(info.last ? ['让模型补写最后一层的变量更新块？', '会用正文的接口在后台多调用一次模型。'] : [
    `让模型补写第 ${info.floor} 层的变量更新块？`,
    `只发到第 ${info.floor} 层为止的聊天（模型看不到之后的剧情），附上那一层之前的变量；会用正文的接口在后台多调用一次模型。`,
    info.replay
      ? '补好后，插件把这一层补上的变化重演到最后一层：最后一层的变量和存档跟着变，中间各层的变量、存档不改写；这一层补出来的摘要按楼层插进存档。'
      : `没法重演到最后一层（${info.reason}）：只修这一层的文字，变量和存档不动。`,
  ]);
  await repairer.repairFloor(floor, { confirm: ask });
  renderConsole();
}
async function doRepair() {
  const extra = mvuUpdateMode() === '额外模型解析';
  const ask = () => confirmBox(extra
    ? ['让 MVU 重试最后一层的额外模型解析？', '和点 MVU 面板里的「重试额外模型解析」一样，会再调用一次额外模型。']
    : ['让模型补写最后一层的变量更新块？', '会用正文的接口在后台多调用一次模型（自动补写关着时也只补这一次）。']);
  await repairer.check({ manual: true, confirm: ask });
  renderConsole();
}

// ───────── 隐藏楼层（规格书 §9.21）：酒馆的生成拦截器，manifest 里的 generate_interceptor 指向这个名字 ─────────
const INTERCEPTOR = 'mvuArchiveKit_interceptGeneration';
// 读取口（第 22 条）：给 EJS、世界书条目用的只读接口，挂在这个全局名字上
const READ_API = 'MvuArchive';
let readApi = null;
// 变量面板里把编号换成「名字（编号）」时，变量里没有的从存档里查（读取口的 get，查不到给 null）
const archiveNameOf = key => { const r = readApi && readApi.get(key); return (r && r.name) || null; };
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
  // 向量化（§9.30）：拿最近两条消息去找意思相近的旧记录，交给 runtime，下面拼提示词时一起用。超时、出错都只记一笔，这一轮照旧只用关键词
  runtime.setSemantic(null);
  const request = ++vectorRequest;
  if (type !== 'quiet' && vectors.settings().enabled) {
    try {
      const c=ctx(), id=chatIdNow(), epoch=queryEpoch, row=c.chat?.at(-1), swipe=row?.swipe_id;
      const src = runtime.vectorSource();
      const msgs = (Array.isArray(chat) ? chat : []).filter(m => m && !m.is_system && typeof m.mes === 'string').slice(-2).map(m => stripNonStory(storyView(m.mes,policy(ctx()))));
      const text = vectorQueryText(msgs, vectors.settings().queryChars);
      if (src && text) {
        const picks=await vectors.query({ ...src, chatId:id, text });
        if (disposed || request!==vectorRequest || epoch!==queryEpoch || id!==chatIdNow() ||
            row!==ctx().chat?.at(-1) || swipe!==row?.swipe_id || scopedChat() ||
            JSON.stringify(archiveConfig())!==JSON.stringify(src.config)) return;
        runtime.setSemantic(picks);
      }
    } catch (e) { console.debug(LOG, e); }
  }
  // 后台请求（quiet）本来不截；插件自己补写更新块的那一次要和正常生成一样截，所以换个名字传进去
  runtime.onIntercept(chat, repairing && type === 'quiet' ? 'repair' : type, floorFinder(), repairing && repairUpTo >= 0 ? repairUpTo : undefined);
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
  // 旧副本和原生卡直接按实际变量排版。
  if (!presetById(preset)) return null;
  try {
    // 面板由各版块的 面板.json 拼出来
    const { upFull, summaryMode } = state.inspection.installed;
    return assembleSections(preset, await readPresetFiles(preset, io.readFile, { upFull }), {summaryMode}).panel;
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
  lib.dupesMount = el('div', 'mvk-lib-dupes');
  const pane = () => el('div', 'mvk-con-pane');
  lib.panes = { dupes: pane(), panel: pane(), archive: pane(), dex: pane(), backup: pane() };
  lib.panes.dupes.append(lib.dupesMount);
  lib.panes.panel.append(lib.floorLine, lib.panelMount);
  lib.panes.dex.append(lib.dexMount);
  const tools = el('div','mvk-con-row');
  tools.append(button('从文件预览恢复', () => previewRecovery()));
  lib.panes.backup.append(tools);
  return [
    { id: 'dupes', label: '待处理', panel: lib.panes.dupes },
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
let personalPage;
function personalRows() {
  const c = ctx(), snap = runtime.knowledge.snapshot();
  const allow = Object.values(snap.store.objects).flatMap(bag=>Object.keys(bag));
  return browseHistory(snap.store,{floor:c.chat.length-1,allow,valid:snap.valid,
    project:(_table,_id,data)=>data,
    format:value=>typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''),
  });
}

function openPersonalPage(tab) {
  if (!personalPage) {
    const panel = el('div','mvk-con-pane');
    personalPage = createConsoleDialog({title:'本局资料',tabs:[{id:'known',label:'当前人物所知',panel}]});
    personalPage.panel = panel;
    cleanups.push(()=>{personalPage.close();personalPage.dialog.remove();});
  }
  const root = personalPage.panel;
  root.replaceChildren();
  personalPage.open();
  try {
    showHistory(root,{model:personalRows,personal:true,state:{mode:tab === 'dex' ? '图鉴' : '存档'}});
  } catch (e) { root.textContent = '当前人物的资料暂不可用。'+e.message; }
}
function openLibrary(tab, target) {
  if (scopedChat()) return openPersonalPage(tab);
  const player=globalThis.__simxPlayer;
  if ((!tab || tab==='archive'||tab==='dex') && playerMode()) {
    try { if (player?.open?.('mvk_library',target?.archive?.id || target?.archive || target?.dex)) return; }
    catch (e) { console.debug(LOG, e); }
    toast('info','玩家资料尚未同步，请稍后重新打开。');
    return;
  }
  const first = !libraryPage;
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
  // 第一次打开、没指定页签：有待处理就先看待处理，没有就看变量面板
  libraryPage.open(tab || (first ? (runtime.dupeCount() ? 'dupes' : 'panel') : undefined));
  updateDupeBadge();
}
async function onLibraryTab(id) {
  if (!libraryPage) return;
  if (scopedChat()) return libraryPage.close();
  lib.panes[id].prepend(lib.whose);
  const name = state.card ? `「${state.card.name || '未命名'}」` : '';
  lib.whose.textContent = !state.card ? '还没有打开聊天。'
    : id === 'dex' ? (archiveConfig() ? `当前聊天（${name}）的图鉴：可以改值，改了不回写变量。` : `当前聊天（${name}）的图鉴：这张卡没开自动存档，这段聊天的只能看；「这张卡通用」的能改。`)
    : id === 'panel' ? `当前聊天（${name}）的变量，只能看。`
    : id === 'dupes' ? `当前聊天（${name}）里名字撞上的对象。`
    : `当前聊天（${name}）的${id === 'archive' ? '存档' : '备份'}，只能看，不改变量。`;
  if (id === 'dupes') {
    renderDupesPane();
  } else if (id === 'panel') {
    await refreshState();
    const chat = ctx().chat;
    if (libFloor !== null && !(libFloor >= 0 && libFloor < chat.length)) libFloor = null;
    const data = (libFloor === null ? state.stat : statAt(chat, libFloor)) || {};
    const opts = { data, layout: await panelLayout(), nameOf: archiveNameOf };
    if (scopedChat() || !libraryPage || libraryPage.tab() !== 'panel') return;
    lib.floorLine.hidden = libFloor === null;
    lib.floorText.textContent = libFloor === null ? '' : `这是第 ${libFloor} 层的变量，不跟着新消息刷新。`;
    if (libStatus) libStatus.update(opts); else libStatus = mountStatusPanel(lib.panelMount, opts);
  } else if (id === 'archive' || id === 'backup') {
    const opts = await viewerOpts();
    if (scopedChat() || !libraryPage || libraryPage.tab() !== id) return;
    lib.panes[id].append(lib.viewerBox);
    if (libViewer) libViewer.update(opts);
    else libViewer = mountViewer(lib.viewerBox, { ...opts, tabs: ['archive', 'backup'], showTabs: false, title: '存档与备份',
      backupTools: floor => {
        const tools = el('div','mvk-con-row');
        const origin = floorTarget(ctx);
        const checkpoint = () => {
          if (!origin?.valid()) throw Error('聊天已变化，请重新打开备份。');
          return exportCheckpoint(recoveryContext(),floor);
        };
        tools.append(button('导出楼层备份',()=>saveFile('资料库-第'+floor+'楼.json',JSON.stringify(checkpoint()))),
          button('预览本楼恢复',()=>previewRecovery(checkpoint())));
        return tools;
      }, onOutside: x => openLibrary('dex', { dex: x.id }) });
    if (libViewer.tab() !== id) libViewer.setTab(id);
    if (lib.pendingArchive && id === 'archive') { libViewer.open(lib.pendingArchive); lib.pendingArchive = null; }
  } else if (id === 'dex') {
    await renderDexPage();
  }
}
/** 新消息、换聊天之后：资料库开着就按最新的数据重画现在这个页签 */
async function refreshLibrary() {
  updateDupeBadge();
  checkHistories('refresh');
  if (phoneBox && (!phoneBox.isConnected || !archiveConfig() || phonePlayer !== playerMode())) closePhone();
  phoneDex?.update();
  const viewer = phoneViewer, seq = phoneSeq;
  if (viewer) {
    const opts = await viewerOpts();
    if (viewer === phoneViewer && seq === phoneSeq) viewer.update(opts);
  }
  if (libraryPage && libraryPage.isOpen()) return onLibraryTab(libraryPage.tab());
  return undefined;
}

// ───────── 同名检查（第 22c 条）：资料库「待处理」页签、悬浮球红点、扩展面板里的条数 ─────────
function renderDupesPane() {
  const cfg = archiveConfig();
  if (!cfg) { lib.dupesMount.replaceChildren(el('div', 'mvk-con-note', '这张卡没开自动存档，不做同名检查。')); return; }
  const col = id => cfg.collections.find(c => c.id === id);
  renderDupes(lib.dupesMount, {
    el, button,
    groups: runtime.dupes(),
    labelOf: id => (col(id) && col(id).label) || id,
    nameFieldOf: id => (col(id) && col(id).nameField) || '',
    aliasFieldsOf: id => (col(id) && col(id).aliasFields) || [],
    briefFieldsOf: id => (col(id) && col(id).briefFields) || [],
    presenceFieldOf: id => (col(id) && col(id).presence && col(id).presence.field) || '',
    async onAction(args) {
      const r = await runtime.resolveDupe(args);
      if (r && r.ok) {
        toast('success', { ignore: '这一组以后不再提醒', later: '先放着，下一轮回复后再提醒', delete: '删掉了，存档里还留着', merge: '合并好了', rename: '改好名字了', number: '加好序号了' }[args.action] || '处理好了');
        updateDupeBadge();
        if (libraryPage && libraryPage.isOpen() && libraryPage.tab() === 'dupes') renderDupesPane();
      }
      return r;
    },
  });
}
function updateDupeBadge() {
  const n = state.card ? runtime.dupeCount() : 0;
  if (ball && typeof ball.setBadge === 'function') ball.setBadge(n);
  if (libraryPage) libraryPage.setLabel('dupes', n ? `待处理 ${n}` : '待处理');
  if (ui.drawerDupes) { ui.drawerDupes.hidden = !n; ui.drawerDupes.textContent = `资料库有 ${n} 条待处理（名字撞上的对象）`; }
}

/** 查看页要的数据（当前这段聊天的仓库）。楼层里的「存档」入口和控制台的「存档」页签都用它 */
async function viewerOpts() {
  runtime.flushDeleted();
  await refreshState();
  if (scopedChat()) throw Error('请从本局资料重新打开');
  const config = settings.effectiveConfig(state.profile) || normalizeConfig({ collections: [] }).config;
  // 图鉴页签：这段聊天的模板在仓库里；卡作者预置的、这张卡通用的一起列出来（只读）
  const card = runtime.cardDex() || {};
  const presetDex = { ...((config.dex && config.dex.templates) || {}), ...(card.templates || {}) };
  const store = readStore(ctx().chatMetadata, {strict:true});
  const player = presetPlayer(state.stat,config,store);
  return { store, config, presetDex, activeKeys: activeKeysOf(state.stat || {}, config),
    player: player ? {编号:player.编号,名称:player.名称} : null };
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
      store: readStore(ctx().chatMetadata, {strict:true}), active: !!active,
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
  // 5d：调用模型（模板化、校正）。返回模型回复的原文；失败时抛错，页面把错误原样给玩家看
  askModel: ask => {
    if (scopedChat()) throw Error('当前卡只允许使用已确认的个人资料');
    return modelCaller.call(ask);
  },
  modelLabel: () => modelCaller.describe(),
  /** 校正能不能写进最新一层的变量：要有 MVU、开着自动存档、这个对象在最新一层的变量里。能就返回 { floor }，不能返回 { reason } */
  liveTarget(collection, key) {
    const M = globalThis.Mvu;
    if (!M || typeof M.parseMessage !== 'function' || typeof M.replaceMvuData !== 'function' || typeof M.getMvuData !== 'function') return { reason: '没有 MVU（或这一版 MVU 没有需要的接口）' };
    const cfg = archiveConfig();
    if (!cfg) return { reason: '这张卡没开自动存档' };
    const col = cfg.collections.find(c => c.id === collection);
    const latest = latestStoredStatData(ctx().chat);
    if (!col || !latest) return { reason: '这段聊天里还没有变量' };
    const items = getPathOf(latest.data, col.path);
    if (!items || typeof items !== 'object' || !(key in items)) return { reason: `它现在不在最新一层的变量里（第 ${latest.floor} 层），只能改图鉴里这条` };
    return { floor: latest.floor, path: col.path };
  },
  /** 在最新一层变量的副本上用 MVU 执行指令（不写回）。返回 { floor, chatLength, rootBefore, rootAfter, vars } */
  async previewLive(text) {
    const M = globalThis.Mvu;
    const latest = latestStoredStatData(ctx().chat);
    if (!latest) throw new Error('这段聊天里还没有变量');
    const target = floorTarget(ctx, latest.floor), epoch = queryEpoch;
    const old = M.getMvuData({ type: 'message', message_id: latest.floor });
    if (!old || !old.stat_data) throw new Error(`读不到第 ${latest.floor} 层的变量`);
    const before = JSON.parse(JSON.stringify(old));
    quietParse++;
    let vars;
    try { vars = await M.parseMessage(['<UpdateVariable>', text, '</UpdateVariable>'].join('\n'), old); } finally { quietParse--; }
    if (!vars || !vars.stat_data) throw new Error('MVU 没有返回变量');
    return { floor: latest.floor, chatLength: ctx().chat.length, rootBefore: before.stat_data, rootAfter: vars.stat_data, vars,
      valid: () => !disposed && epoch === queryEpoch && target?.valid() };
  },
  /** 把预览过的结果写进那一层（不新建楼层），再记「校正写入」节点 */
  async commitLive(preview, targets) {
    const M = globalThis.Mvu;
    const latest = latestStoredStatData(ctx().chat);
    if (!preview.valid() || latest?.floor !== preview.floor || !same(latest.data,preview.rootBefore)) throw new Error('预览之后聊天或变量变了，请重新预览');
    await M.replaceMvuData(preview.vars, { type: 'message', message_id: preview.floor });
    if (!preview.valid() || !same(statAt(ctx().chat,preview.floor),preview.rootAfter)) throw new Error('校正结果待核对，请检查原楼。');
    runtime.correct({ stat: preview.vars.stat_data, floor: preview.floor, targets });
    try { await ctx().saveChat(); } catch (e) { console.debug(LOG, e); }
    scheduleRefresh();
    return true;
  },
};
/** 按配置里的路径取值（点分隔） */
function getPathOf(root, path) {
  let cur = root;
  for (const seg of String(path || '').split(/[./]/).filter(Boolean)) { if (!cur || typeof cur !== 'object') return undefined; cur = cur[seg]; }
  return cur;
}
async function renderDexPage() {
  runtime.flushDeleted();
  await refreshState();
  if (scopedChat() || !libraryPage || libraryPage.tab() !== 'dex') return;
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
/** 扩展页抽屉里能下载的文档：[按钮文字, 文档/ 下的文件名] */
const CREATOR_DOCS = [['下载：用存档插件制卡', '用存档插件制卡.md'], ['下载：接口列表', '接口列表.md']];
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
  // 第 18 条：正文里点名字看档案；重名带编号是它下面的一个小选项（会让模型多写几个字）
  const namesCheck = check('正文里的名字可以点（点了看它的存档、图鉴；重名时先选是哪一个）', () => setEntry('names', !!ui.namesToggle.checked));
  ui.namesToggle = namesCheck.input;
  const uidCheck = check('重名的对象让模型在正文里带编号（写成「守卫〔char00057〕」，编号不显示；每次多写几个字）', () => {
    entrySetting('names').uidHint = !!ui.uidHintToggle.checked;
    saveSettings();
    runtime.reload();
  });
  ui.uidHintToggle = uidCheck.input;
  ui.uidHintLabel = uidCheck.label;
  ui.uidHintLabel.classList.add('mvk-con-sub');
  entries.append(wandCheck.label, ballCheck.label, namesCheck.label, uidCheck.label);
  ui.drawerDupes = el('a', 'mvk-con-note mvk-con-dupes');
  ui.drawerDupes.href = '#';
  ui.drawerDupes.hidden = true;
  ui.drawerDupes.addEventListener('click', ev => { ev.preventDefault(); openLibrary('dupes'); });
  entry.append(ui.drawerStatus, ui.drawerDupes, row, entries, help(['控制台管设置和卡（装预设、撤回、备份、按卡和所有卡的设置）；资料库看当前聊天的变量面板、存档、图鉴、备份。这里的两个按钮一直在。魔法棒菜单和悬浮球是另外的入口，不用的可以关掉。',
    '还可以：聊天框里输入 /mvk（也可以写进快速回复 QR 的按钮）；酒馆助手脚本里 eventEmit(\'mvu_archive_kit_open\')。/mvk 后面写「资料库」「存档」「图鉴」「面板」打开资料库的那一页，写「卡设置」「默认设置」「模型接口」这些打开控制台的那一页。']));
  // 给卡作者的两份文档（v0.9 发布前）：读插件自带的文件，交给浏览器下载
  const docs = el('div', 'mvk-con-sec');
  docs.append(el('div', 'mvk-con-h2', '给卡作者的文档'));
  const docRow = el('div', 'mvk-con-row');
  for (const [label, file] of CREATOR_DOCS) {
    docRow.append(button(label, async () => {
      saveFile(`MVU变量库管理插件-${file}`, await io.readFile(`文档/${file}`), 'text/markdown;charset=utf-8');
      toast('success', `已下载《${file.replace(/.md$/, '')}》。`);
    }));
  }
  docs.append(docRow, help(['「用存档插件制卡」讲怎么做一张配合插件用的卡（选哪条路、变量怎么设计、作者参数和更新规则怎么写、怎么测、怎么分享）；「接口列表」列读取口 MvuArchive、[mvu_kit] 作者参数、适配配置字段、提示词里的标签、命名约定。都是 Markdown 文字文件，GitHub 仓库的「文档」文件夹里也有。']));
  body.append(ver, entry, docs);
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
  ui.kitLine = el('div', 'mvk-con-note mvk-con-kit');
  ui.layerBox.append(ui.layerNote, ui.overrideLine, resetRow, ui.kitLine);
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
  ui.repairMid = el('div', 'mvk-con-list');
  ui.repairBox.append(repair.label, tagLine, repairRow, ui.repairStatus, ui.repairMid, help([notes.repair.note]));
  ui.cardOnly = el('div', 'mvk-con-cardonly'); // 只按卡设的几样：改「所有卡的默认」时收起来
  ui.cardOnly.append(panel.label, archive.label, row, ui.archiveStatus);
  show.append(ui.cardOnly, ui.hideBox, ui.repairBox, ui.notesBox, help([
    el('div', 'mvk-con-h2', notes.statusPanel.label), ui.panelReason, ui.panelFloor, notes.statusPanel.note,
    el('div', 'mvk-con-h2', notes.archive.label), ui.archiveReason, notes.archive.note,
  ]));

  // 四、给无 MVU 的卡安装记事四件套
  const presets = section(notes.mvuPreset.label);
  ui.installWhy = el('div', 'mvk-con-line');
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
  presets.append(ui.installWhy, ui.summaryBox, ui.backupLabel, cardRow, ui.result, help([notes.mvuPreset.note]));

  const pane = (...nodes) => { const box = el('div', 'mvk-con-pane'); box.append(...nodes.filter(Boolean)); return box; };
  ui.noCardNote = el('div', 'mvk-con-line', '还没有选中角色卡：先在上面选一张卡；要改所有卡共用的默认，到「通用 · 默认设置」。');
  ui.settingsBlock = pane(ui.otherNote, ui.noCardNote, ui.layerBox, show);
  // 第 11 条：字段分层（只在「这张卡 · 卡设置」里，ui/fields.mjs）
  ui.fields = createFieldLayerBlock({ el, button, help, save: (path, layer) => saveFieldLayer(path, layer) });
  // 5e：原生 MVU 卡的适配（适配配置、核心记事三选一），只在选中的是原生卡时出现（ui/native.mjs）
  ui.native = createNativeBlock({
    el, button, help, toast, confirm: lines => confirmBox(lines),
    askModel: a => {
      if (scopedChat() || view.card?.data?.extensions?.mvk_history) throw Error('当前卡不自动发送原始资料');
      return modelCaller.call(a);
    }, modelLabel: () => modelCaller.describe(),
    // ③智能助手改结构（第 14 条）
    readNotesBlock: async () => extractNotesBlock(await io.readFile('预设/版块/核心/结构.js')),
    installRework: async a => { let ok = false; await guarded(async () => { ok = await doNativeRework(a); return ok; }); return ok; },
    getChoice: id => { profiles(); const n = ctx().extensionSettings[EXTENSION_ID].native; return n && n[id] && typeof n[id].choice === 'string' ? n[id].choice : ''; },
    // 12-13 第 1 条：卡注册给酒馆助手的变量结构（拿不到时 null）
    schemaSamples: () => { const s = registeredMvuSchema(); return s ? recordSamples(s) : null; },
    setChoice: (id, choice) => { profiles(); const own = ctx().extensionSettings[EXTENSION_ID]; (own.native ||= {})[id] = { ...(own.native[id] || {}), choice }; saveSettings(); },
    saveConfig(id, config, cardName) {
      const res = settings.saveProfile(profiles(), id, { config, cardName, now: new Date().toISOString() });
      if (res.ok) { saveSettings(); cfgCache = null; refreshAll(); }
      return res;
    },
  });
  // 第 28 条：UniPhone 做的卡——UP 附加（原地装在 UP 的副本上，规格书 §9.25.24）
  ui.up = {};
  ui.up.node = section('UniPhone 卡：UP 附加');
  ui.up.why = el('div', 'mvk-con-line');
  ui.up.warn = el('div', 'mvk-con-note');
  const upExt = check('附带扩展：技能、状态效果、地点、势力，人身上的等级、核心属性、资源', () => { ui.up.touched = true; renderConsole(); });
  ui.up.extLabel = upExt.label;
  ui.up.ext = upExt.input;
  const upRules = check('再附带通用规则（检定、技能成长、战斗回合、受伤与消耗）', () => { ui.up.touched = true; });
  ui.up.rulesLabel = upRules.label;
  ui.up.rules = upRules.input;
  const upBackup = check('装之前把 UniPhone 那本世界书存一份备份文件');
  ui.up.backupLabel = upBackup.label;
  ui.up.backup = upBackup.input;
  ui.up.backup.checked = true;
  ui.up.installBtn = button('装上 UP 附加', () => doUpInstall());
  ui.up.uninstallBtn = button('撤回 UP 附加', () => doUpUninstall());
  const upRow = el('div', 'mvk-con-row');
  upRow.append(ui.up.installBtn, ui.up.uninstallBtn);
  ui.up.node.append(ui.up.why, ui.up.warn, ui.up.extLabel, ui.up.rulesLabel, ui.up.backupLabel, upRow, help([
    'UniPhone 副本已有 MVU 变量。UP 附加保留原卡与世界书绑定，加入摘要、总结、大总结、未了结、经历的规则和初始变量，以及角色档案、物品、居所、载具的存档参数。',
    '角色离场时 UniPhone 写「变量冻结」，插件在你发下一条消息时把这个角色存档，变量里留姓名、冻结信息、身份、关系，UniPhone 的通讯录照样认得；角色回来时资料自动放回。',
    'UniPhone 的「近期事件（记忆）」和插件的摘要、总结是一类东西，建议在 UniPhone 设置里关掉它。不加变量结构脚本，加的几块没有类型校验。装好后要开新聊天。',
    '手机上的「资料库」APP（UniPhone 打开时出现）能看这段聊天的存档和图鉴。',
  ]));
  ui.slots = { card: pane(card, ui.native.node, ui.up.node, presets), settings: pane(), defaults: pane() };
  const model = pane(buildModelSection());
  return [
    { id: 'card', group: 'card', label: '角色卡', panel: ui.slots.card },
    { id: 'settings', group: 'card', label: '卡设置', panel: ui.slots.settings },
    { id: 'defaults', group: 'common', label: '默认设置', panel: ui.slots.defaults },
    { id: 'model', group: 'common', label: '模型接口', panel: model },
    { id: 'vector', group: 'common', label: '向量化', panel: pane(buildVectorSection()) },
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
/** 「通用 · 向量化」页签（v0.8 第 12 条，§9.30）：默认关；接口由用户自己填。自己填的密钥只进这个浏览器 */
function buildVectorSection() {
  const sec = section('向量化（按意思找旧记录）');
  ui.vecNow = el('div', 'mvk-con-line');
  const on = check('打开向量化（会将符合条件的资料和近期消息片段发送给所选服务）', () => saveVectorSettings({ enabled: !!ui.vecOn.checked }));
  ui.vecOn = on.input;
  const extra = check('扩展索引（所有聊天）· 允许按卡片配置发送在场对象、指定字段和长文后续分段，可能增加费用', () => saveVectorSettings({expanded:!!ui.vecExpanded.checked}));
  ui.vecExpanded=extra.input;
  const preview=el('details','mvk-con-line');
  const summary=el('summary','','预览本聊天将送给向量模型的资料（本地查看）');
  ui.vecPreview=el('pre','mvk-vector-preview');
  preview.append(summary,ui.vecPreview);
  ui.refreshVectorPreview=()=>{
    const src=preview.open && runtime.vectorSource();
    ui.vecPreview.textContent=src ? vectors.inspect({...src,chatId:chatIdNow()}).map(i=>[
      i.indexed===null?'未核对':i.indexed?'已同步':'未同步',i.hit?'上次检索命中':'',i.collection || i.kind,i.ref,
      i.floor==null?'':'第'+i.floor+'层',i.field,i.text
    ].filter(Boolean).join(' · ')).join('\n') || '暂无符合条件的资料' : '';
  };
  preview.addEventListener('toggle',ui.refreshVectorPreview);
  const pick = (label, options, onChange) => {
    const line = el('label', 'mvk-con-num mvk-con-pick');
    const sel = el('select', 'text_pole mvk-con-select');
    sel.setAttribute('aria-label', label);
    for (const [v, t] of options) { const o = el('option', '', t); o.value = v; sel.append(o); }
    sel.addEventListener('change', () => onChange(sel.value));
    line.append(el('span', '', label), sel);
    return { line, sel };
  };
  const input = (label, type, placeholder, onChange) => {
    const line = el('label', 'mvk-con-num mvk-con-pick');
    const inp = el('input', 'text_pole');
    inp.type = type;
    inp.placeholder = placeholder;
    inp.setAttribute('aria-label', label);
    if (onChange) inp.addEventListener('change', () => onChange(inp.value));
    line.append(el('span', '', label), inp);
    return { line, inp };
  };
  const keyRow = (storageName, inp, note) => {
    const row = el('div', 'mvk-con-row');
    row.append(
      button('存密钥', () => {
        if (!inp.value) { toast('error', '先在上面填密钥。'); return; }
        if (!vectors.setKey(storageName, inp.value)) { toast('error', '没能存进浏览器（浏览器不让存）。'); return; }
        inp.value = '';
        toast('success', '密钥存进这个浏览器了（没写进扩展设置、角色卡和日志）。');
        renderVector();
      }),
      button('清掉密钥', () => { vectors.setKey(storageName, ''); inp.value = ''; renderVector(); }));
    return [row, note];
  };
  const backend = pick('用哪种', [['custom', '自己填写（推荐；OpenAI 兼容的 /embeddings）'], ['tavern', '酒馆自带的向量接口（要在酒馆里配好向量来源和密钥）']], v => { saveVectorSettings({ backend: v }); renderVector(); });
  ui.vecBackend = backend.sel;
  // 酒馆自带
  ui.vecTavernBox = el('div', 'mvk-con-hide');
  const source = pick('来源', Object.entries(TAVERN_SOURCES).map(([k, v]) => [k, v.label]), v => { saveVectorSettings({ source: v }); renderVector(); });
  ui.vecSource = source.sel;
  const tModel = input('模型', 'text', '', v => { saveVectorSettings({ model: v }); renderVector(); });
  ui.vecTModel = tModel.inp; ui.vecTModelLine = tModel.line;
  const apiUrl = input('地址', 'text', '形如 http://127.0.0.1:11434', v => { saveVectorSettings({ apiUrl: v }); renderVector(); });
  ui.vecApiUrl = apiUrl.inp; ui.vecApiUrlLine = apiUrl.line;
  const sf = pick('硅基流动站点', [['cn', '国内站 api.siliconflow.cn'], ['intl', '国际站']], v => saveVectorSettings({ siliconflowEndpoint: v }));
  ui.vecSf = sf.sel; ui.vecSfLine = sf.line;
  const wa = input('Cloudflare 账号 ID', 'text', '', v => saveVectorSettings({ workersAccountId: v }));
  ui.vecWa = wa.inp; ui.vecWaLine = wa.line;
  ui.vecTavernNote = el('div', 'mvk-con-note', '酒馆的「API 连接」通常只配了聊天模型；用这一项要在酒馆里给这个来源填好密钥（或在酒馆自带的「向量存储」扩展里设好），插件不碰密钥。向量存在酒馆服务器上（data 目录下的 vectors）。');
  ui.vecTavernBox.append(source.line, tModel.line, apiUrl.line, sf.line, wa.line, ui.vecTavernNote);
  // 自己填写
  ui.vecCustomBox = el('div', 'mvk-con-hide');
  const cUrl = input('接口地址', 'text', '形如 https://api.siliconflow.cn/v1（会接上 /embeddings）', v => { saveVectorSettings({ url: v }); renderVector(); });
  ui.vecUrl = cUrl.inp;
  const cModel = input('向量模型', 'text', '形如 BAAI/bge-m3', v => { saveVectorSettings({ model: v }); renderVector(); });
  ui.vecCModel = cModel.inp;
  const cKey = input('向量密钥', 'password', '', null);
  ui.vecKey = cKey.inp; ui.vecKey.autocomplete = 'off';
  ui.vecKeyNote = el('div', 'mvk-con-note');
  ui.vecCustomBox.append(cUrl.line, cModel.line, cKey.line, ...keyRow(VECTOR_KEY, ui.vecKey, ui.vecKeyNote),
    el('div', 'mvk-con-note', '浏览器直接发请求，向量存在这个浏览器里（换浏览器要重新算）。接口不允许网页直接访问（跨域）时连不上，改用酒馆自带的。'));
  // 向量模型自己的「试一下」
  ui.vecTry = el('div', 'mvk-con-result');
  ui.vecTry.setAttribute('aria-live', 'polite');
  const vecTryRow = el('div', 'mvk-con-row');
  vecTryRow.append(button('试一下向量模型', async () => {
    ui.vecTry.replaceChildren(el('div', 'mvk-con-line', '正在试…'));
    try { ui.vecTry.replaceChildren(el('div', 'mvk-con-h', '通了'), el('div', 'mvk-con-line', await vectors.test())); } catch (e) {
      ui.vecTry.replaceChildren(el('div', 'mvk-con-h', '没通'), el('div', 'mvk-con-line', e && e.message ? e.message : String(e)));
    }
  }));
  // 数量
  const nums = el('div', '');
  const numInput = (label, key, min, max, step, scale = 1) => {
    const line = el('label', 'mvk-con-num');
    const inp = el('input', 'text_pole mvk-vec-num');
    inp.type = 'number'; inp.min = String(min); inp.max = String(max); inp.step = String(step);
    inp.addEventListener('change', () => {
      const n = Number(inp.value) * scale;
      if (!Number.isFinite(n) || n < min * scale || n > max * scale) { toast('error', `请填 ${min}~${max} 之间的数。`); renderVector(); return; }
      saveVectorSettings({ [key]: step < 1 ? n : Math.round(n) });
    });
    line.append(el('span', '', label), inp);
    nums.append(line);
    return inp;
  };
  ui.vecTopK = numInput('每次最多找回几条', 'topK', 1, 100, 1);
  ui.vecThreshold = numInput('相似度门槛（0~1，越大越严）', 'threshold', 0, 1, 0.05);
  ui.vecQueryChars = numInput('拿最近的消息里多少字去找', 'queryChars', 50, 4000, 50);
  ui.vecTimeout = numInput('最多等几秒（超时这一轮只用关键词）', 'timeoutMs', 1, 60, 1, 1000);
  // 重排序模型：和向量模型分开填（自己的地址、模型、密钥），可以是另一家
  const rr = el('div', '');
  const rrOn = check('打开重排序（向量找回来以后再排一遍，只留最相关的几条；每次生成多一次请求）', () => { saveVectorSettings({ rerank: { enabled: !!ui.vecRrOn.checked } }); renderVector(); });
  ui.vecRrOn = rrOn.input;
  ui.vecRrBox = el('div', '');
  const rUrl = input('重排序地址', 'text', '形如 https://api.siliconflow.cn/v1（会接上 /rerank）', v => { saveVectorSettings({ rerank: { url: v } }); renderVector(); });
  ui.vecRrUrl = rUrl.inp;
  const rModel = input('重排序模型', 'text', '形如 BAAI/bge-reranker-v2-m3', v => { saveVectorSettings({ rerank: { model: v } }); renderVector(); });
  ui.vecRrModel = rModel.inp;
  const rTop = el('label', 'mvk-con-num');
  ui.vecRrTop = el('input', 'text_pole mvk-vec-num');
  ui.vecRrTop.type = 'number'; ui.vecRrTop.min = '1'; ui.vecRrTop.max = '50'; ui.vecRrTop.step = '1';
  ui.vecRrTop.addEventListener('change', () => {
    const n = Number(ui.vecRrTop.value);
    if (!Number.isInteger(n) || n < 1 || n > 50) { toast('error', '请填 1~50 的整数。'); renderVector(); return; }
    saveVectorSettings({ rerank: { topN: n } });
  });
  rTop.append(el('span', '', '排完留几条'), ui.vecRrTop);
  const rKey = input('重排序密钥', 'password', '', null);
  ui.vecRrKey = rKey.inp; ui.vecRrKey.autocomplete = 'off';
  ui.vecRrKeyNote = el('div', 'mvk-con-note');
  ui.vecRrTry = el('div', 'mvk-con-result');
  ui.vecRrTry.setAttribute('aria-live', 'polite');
  const rrTryRow = el('div', 'mvk-con-row');
  rrTryRow.append(button('试一下重排序模型', async () => {
    ui.vecRrTry.replaceChildren(el('div', 'mvk-con-line', '正在试…'));
    try { ui.vecRrTry.replaceChildren(el('div', 'mvk-con-h', '通了'), el('div', 'mvk-con-line', await vectors.testRerank())); } catch (e) {
      ui.vecRrTry.replaceChildren(el('div', 'mvk-con-h', '没通'), el('div', 'mvk-con-line', e && e.message ? e.message : String(e)));
    }
  }));
  ui.vecRrBox.append(rUrl.line, rModel.line, rTop, rKey.line, ...keyRow(RERANK_KEY_STORAGE, ui.vecRrKey, ui.vecRrKeyNote),
    el('div', 'mvk-con-note', '格式按 Jina、Cohere、硅基流动这一类的 /rerank（发 model、query、documents、top_n，收 results[].index）。浏览器直接发请求，密钥只存在这个浏览器里。重排序没填好或这一次出错时只是不排，向量照常用。'),
    rrTryRow, ui.vecRrTry);
  rr.append(rrOn.label, ui.vecRrBox);
  // 重建、状态
  ui.vecStatus = el('div', 'mvk-con-note');
  const row = el('div', 'mvk-con-row');
  row.append(
    button('重建这段聊天的向量', async () => {
      const src = prepareVectorSource();
      const chatId = chatIdNow();
      if (!src || !chatId) { toast('error', '要先打开一段开了自动存档的聊天。'); return; }
      if (vectors.problem()) { toast('error', `向量化还不能用：${vectors.problem()}`); return; }
      ui.vecTry.replaceChildren(el('div', 'mvk-con-line', '正在清掉这段聊天的向量、从头算…'));
      const epoch=queryEpoch, config=JSON.stringify(src.config);
      const valid=()=>!disposed && epoch===queryEpoch && chatId===chatIdNow() && !scopedChat() && JSON.stringify(archiveConfig())===config;
      const r = await vectors.rebuild({ ...src, chatId, valid });
      if (!valid()) return;
      ui.vecTry.replaceChildren(el('div', 'mvk-con-line', r ? `算好了：${r.total} 条。` : `没成功：${vectors.status().error || '设置不全'}`));
      renderVector();
    }));
  sec.append(ui.vecNow, on.label,extra.label,preview,
    el('div', 'mvk-con-h2', '一、向量模型（必填）'), backend.line, ui.vecTavernBox, ui.vecCustomBox, vecTryRow, ui.vecTry,
    el('div', 'mvk-con-h2', '二、重排序模型（可选，和向量模型分开填）'), rr,
    el('div', 'mvk-con-h2', '三、找多少'), nums, row, ui.vecStatus, help([
    '默认检索摘要、总结、大总结和已经离开变量的对象。扩展索引还会处理未了结的进度、记事关联编号等资料。开启向量化之前可先在本地查看要发送的材料。',
    '命中只表示找到候选。常规记事和存档仍受条数限制。使用只读镜像的卡由作者指定显示字段和相关对象名额。',
    '首次同步按批处理符合条件的材料。之后只算新增和改动的内容。扩展索引还可按字段分段，启用前请确认发送范围。重排序会把候选文本发给重排序服务。',
    '换了模型：向量按模型分开存，换模型以后会重新算一遍。回退、删楼以后，不存在的条目下次同步时删掉。',
    '自己填的密钥（向量、重排序各一个）只存在这个浏览器里，不写进扩展设置、角色卡、存档、导出和日志；用酒馆自带的向量接口时，向量的密钥在酒馆里，插件碰不到。',
    '重排序可以和向量模型用不同的服务商：地址、模型、密钥都分开填。只填向量不开重排序也能用。',
  ]));
  return sec;
}
function renderVector() {
  if (!ui.vecOn) return;
  const s = vectors.settings();
  const act = globalThis.document.activeElement;
  const setVal = (n, v) => { if (act !== n) n.value = v; };
  ui.vecOn.checked = s.enabled;
  ui.vecExpanded.checked = s.expanded;
  ui.refreshVectorPreview();
  setVal(ui.vecBackend, s.backend);
  ui.vecTavernBox.hidden = s.backend !== 'tavern';
  ui.vecCustomBox.hidden = s.backend !== 'custom';
  const src = TAVERN_SOURCES[s.source] || {};
  setVal(ui.vecSource, s.source);
  ui.vecTModelLine.hidden = !!src.noModel || !!src.fixedModel;
  ui.vecTModel.placeholder = src.model ? `不填就用 ${src.model}` : '模型名称';
  setVal(ui.vecTModel, s.backend === 'tavern' ? s.model : '');
  ui.vecApiUrlLine.hidden = !(src.fields || []).includes('apiUrl');
  setVal(ui.vecApiUrl, s.apiUrl);
  ui.vecSfLine.hidden = s.source !== 'siliconflow';
  setVal(ui.vecSf, s.siliconflowEndpoint);
  ui.vecWaLine.hidden = s.source !== 'workers_ai';
  setVal(ui.vecWa, s.workersAccountId);
  setVal(ui.vecUrl, s.url);
  setVal(ui.vecCModel, s.backend === 'custom' ? s.model : '');
  const has = vectors.hasKey(VECTOR_KEY);
  ui.vecKey.placeholder = has ? '已经存了一个（不显示）；要换就填新的再点「存密钥」' : '没存密钥；不需要密钥的接口可以不填';
  ui.vecKeyNote.textContent = has ? '这个浏览器里存着向量接口的密钥。' : '这个浏览器里没有存向量接口的密钥。';
  setVal(ui.vecTopK, String(s.topK));
  setVal(ui.vecThreshold, String(s.threshold));
  setVal(ui.vecQueryChars, String(s.queryChars));
  setVal(ui.vecTimeout, String(s.timeoutMs / 1000));
  ui.vecRrOn.checked = s.rerank.enabled;
  ui.vecRrBox.hidden = !s.rerank.enabled;
  setVal(ui.vecRrUrl, s.rerank.url);
  setVal(ui.vecRrModel, s.rerank.model);
  setVal(ui.vecRrTop, String(s.rerank.topN));
  const rhas = vectors.hasKey(RERANK_KEY_STORAGE);
  ui.vecRrKey.placeholder = rhas ? '已经存了一个（不显示）；要换就填新的再点「存密钥」' : '没存密钥；不需要密钥的接口可以不填';
  ui.vecRrKeyNote.textContent = rhas ? '这个浏览器里存着重排序的密钥。' : '这个浏览器里没有存重排序的密钥。';
  const problem = vectors.problem();
  const rrProblem = vectors.rerankProblem();
  const model = effectiveModel(s);
  const rrText = !s.rerank.enabled ? '' : rrProblem ? `；重排序打开了但还不能用（${rrProblem}），先不排` : `，重排序 ${s.rerank.model}`;
  ui.vecNow.textContent = !s.enabled ? '现在：关着（只用关键词）。'
    : problem ? `现在：打开了，但还不能用——${problem}。`
      : `现在：向量 ${s.backend === 'custom' ? `${s.model} @ ${s.url}` : `酒馆的「${src.label}」${model ? `（${model}）` : ''}`}${rrText}。`;
  const st = vectors.status();
  const col = collectionIdOf(chatIdNow());
  if (st.collection!==col) { st.lastSync=null; st.coverage=null; st.syncing=false; }
  if (st.lastQuery?.collection!==col) st.lastQuery=null;
  const parts = [];
  if (st.coverage && s.enabled) {
    const a=st.coverage;
    parts.push(`普通对象 ${a.objects} 个，符合条件 ${a.eligible} 个，排除 ${a.excluded} 个。含记事共 ${a.segments} 段，已同步 ${st.indexed} 段，未完成 ${Math.max(0,a.segments-st.indexed)} 段。`);
  }
  if (st.lastQuery?.rerankError) parts.push('已回退向量顺序。'+st.lastQuery.rerankError);
  if (st.syncing) parts.push('正在同步这段聊天的向量…');
  else if (st.lastSync) parts.push(`这段聊天上次同步：共 ${st.lastSync.total} 条，新算 ${st.lastSync.inserted} 条、删掉 ${st.lastSync.removed} 条。`);
  if (st.lastQuery) parts.push(st.lastQuery.error ? `上次检索失败，用时 ${st.lastQuery.ms} 毫秒。` :
    `候选 ${st.lastQuery.candidates} 段，去重后 ${st.lastQuery.found} 条，用时 ${st.lastQuery.ms} 毫秒${st.lastQuery.reranked ? '（含重排序）' : ''}。常规记事与存档提示词额外采用 ${runtime.status().semantic || 0} 条，不含镜像。`);
  if (st.error) parts.push(`最近的问题：${st.error}`);
  ui.vecStatus.textContent = parts.join(' ');
}
/** 「通用 · 模型接口」页签（5d）：选用哪个模型；自己填写的密钥只进这个浏览器 */
function buildModelSection() {
  const sec = section('模型接口');
  ui.modelNow = el('div', 'mvk-con-line');
  const modeLine = el('label', 'mvk-con-num mvk-con-pick');
  ui.modelMode = el('select', 'text_pole mvk-con-select');
  ui.modelMode.setAttribute('aria-label', '用哪个模型');
  for (const [v, t] of Object.entries(MODES)) { const o = el('option', '', t); o.value = v; ui.modelMode.append(o); }
  ui.modelMode.addEventListener('change', () => { saveModelSettings({ mode: ui.modelMode.value }); renderModel(); });
  modeLine.append(el('span', '', '用哪个'), ui.modelMode);
  // 连接配置
  ui.modelProfileBox = el('div', 'mvk-con-hide');
  const pLine = el('label', 'mvk-con-num mvk-con-pick');
  ui.modelProfile = el('select', 'text_pole mvk-con-select');
  ui.modelProfile.setAttribute('aria-label', '选一个连接配置');
  ui.modelProfile.addEventListener('change', () => { saveModelSettings({ profileId: ui.modelProfile.value }); renderModel(); });
  pLine.append(el('span', '', '连接配置'), ui.modelProfile);
  ui.modelProfileNote = el('div', 'mvk-con-note');
  ui.modelProfileBox.append(pLine, ui.modelProfileNote);
  // 自己填写
  ui.modelCustomBox = el('div', 'mvk-con-hide');
  const field = (label, type, key, placeholder) => {
    const line = el('label', 'mvk-con-num mvk-con-pick');
    const input = el('input', 'text_pole');
    input.type = type;
    input.placeholder = placeholder;
    input.setAttribute('aria-label', label);
    if (key) input.addEventListener('change', () => { saveModelSettings({ [key]: input.value }); renderModel(); });
    line.append(el('span', '', label), input);
    ui.modelCustomBox.append(line);
    return input;
  };
  ui.modelUrl = field('接口地址', 'text', 'url', '形如 https://example.com/v1');
  ui.modelName = field('模型', 'text', 'model', '模型名称');
  ui.modelKey = field('密钥', 'password', '', '');
  ui.modelKey.autocomplete = 'off';
  const keyRow = el('div', 'mvk-con-row');
  keyRow.append(
    button('存密钥', () => {
      if (!ui.modelKey.value) { toast('error', '先在上面填密钥。'); return; }
      if (!modelCaller.setKey(ui.modelKey.value)) { toast('error', '没能存进浏览器（浏览器不让存）。'); return; }
      ui.modelKey.value = '';
      toast('success', '密钥存进这个浏览器了（没写进扩展设置、角色卡和日志）。');
      renderModel();
    }),
    button('清掉密钥', () => { modelCaller.setKey(''); ui.modelKey.value = ''; renderModel(); }));
  ui.modelKeyNote = el('div', 'mvk-con-note');
  ui.modelCustomBox.append(keyRow, ui.modelKeyNote);
  // 最多回复多少
  const maxLine = el('label', 'mvk-con-num');
  ui.modelMax = el('input', 'text_pole');
  ui.modelMax.type = 'number'; ui.modelMax.min = '16'; ui.modelMax.step = '1';
  ui.modelMax.addEventListener('change', () => {
    const n = Number(ui.modelMax.value);
    if (!Number.isInteger(n) || n < 16) { toast('error', '请填不小于 16 的整数。'); renderModel(); return; }
    saveModelSettings({ maxTokens: n });
  });
  maxLine.append(el('span', '', '最多回复多少 token'), ui.modelMax);
  ui.modelMaxLine = maxLine;
  // 试一下
  ui.modelTry = el('div', 'mvk-con-result');
  ui.modelTry.setAttribute('aria-live', 'polite');
  const tryRow = el('div', 'mvk-con-row');
  tryRow.append(button('试一下', async () => {
    ui.modelTry.replaceChildren(el('div', 'mvk-con-line', `正在问 ${modelCaller.describe()}…`));
    try {
      const reply = await modelCaller.call({ system: '这是一次连接测试。只回复「通了」两个字。', prompt: '测试' });
      ui.modelTry.replaceChildren(el('div', 'mvk-con-h', '通了'), el('div', 'mvk-con-line', `模型回复：${String(reply).slice(0, 200)}`));
    } catch (e) {
      ui.modelTry.replaceChildren(el('div', 'mvk-con-h', '没通'), el('div', 'mvk-con-line', e && e.message ? e.message : String(e)));
    }
  }));
  sec.append(ui.modelNow, modeLine, ui.modelProfileBox, ui.modelCustomBox, maxLine, tryRow, ui.modelTry, help([
    '用在这几处：未了结了结后单独写大总结；图鉴里「让模型做成模板」「让模型校正」；原生 MVU 卡「让模型写适配配置」。每次都会花这个接口的额度。',
    '「酒馆当前连着的模型」就是你聊天用的那个，不用另外设置。「连接配置」用酒馆里存好的一套（在酒馆顶部的连接页里存）。「自己填写」是浏览器直接发请求，有的接口不允许网页直接访问，连不上时改用连接配置。',
    '自己填的密钥只存在这个浏览器里（换浏览器、清浏览器数据就没了），不写进扩展设置，也不写进角色卡、存档、导出和日志。',
  ]));
  return sec;
}
function renderModel() {
  if (!ui.modelMode) return;
  const s = modelCaller.settings();
  ui.modelNow.textContent = `现在用：${modelCaller.describe()}`;
  if (globalThis.document.activeElement !== ui.modelMode) ui.modelMode.value = s.mode;
  ui.modelProfileBox.hidden = s.mode !== 'profile';
  ui.modelCustomBox.hidden = s.mode !== 'custom';
  ui.modelMaxLine.hidden = s.mode === 'current';
  if (globalThis.document.activeElement !== ui.modelMax) ui.modelMax.value = String(s.maxTokens);
  if (s.mode === 'profile') {
    const av = modelCaller.profiles();
    const none = el('option', '', av.list.length ? '（选一个）' : '（没有能用的连接配置）');
    none.value = '';
    ui.modelProfile.replaceChildren(none, ...av.list.map(p => { const o = el('option', '', `${p.name}${p.model ? `（${p.model}）` : ''}`); o.value = p.id; return o; }));
    ui.modelProfile.value = av.list.some(p => p.id === s.profileId) ? s.profileId : '';
    ui.modelProfileNote.textContent = !av.ok ? `读不到连接配置：${av.reason}` : av.list.length ? '只列出能用的（对话补全、文本补全两类）。' : '酒馆里还没有存连接配置：先在酒馆顶部的连接页里存一个。';
  }
  if (s.mode === 'custom') {
    if (globalThis.document.activeElement !== ui.modelUrl) ui.modelUrl.value = s.url;
    if (globalThis.document.activeElement !== ui.modelName) ui.modelName.value = s.model;
    const has = modelCaller.hasKey();
    ui.modelKey.placeholder = has ? '已经存了一个（不显示）；要换就填新的再点「存密钥」' : '没存密钥；不需要密钥的接口可以不填';
    ui.modelKeyNote.textContent = has ? '这个浏览器里存着密钥。' : '这个浏览器里没有存密钥。';
  }
}
function onConsoleTab(id) {
  if (id === 'model') renderModel();
  if (id === 'vector') renderVector();
  if (id === 'card' || id === 'settings') ui.slots[id].prepend(ui.pickBox);
  if (id === 'settings' || id === 'defaults') ui.slots[id].append(ui.settingsBlock);
  if (id === 'settings') ui.slots.settings.append(ui.fields.node);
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
  if (ui.namesToggle) {
    const n = entrySetting('names');
    ui.namesToggle.checked = !!n.enabled;
    ui.uidHintToggle.checked = !!n.uidHint;
    ui.uidHintToggle.disabled = !n.enabled;
  }
  if (ui.drawerStatus) {
    ui.drawerStatus.textContent = state.card
      ? `当前角色卡「${state.card.name || '未命名'}」：变量面板${cur.enabled ? '开' : '关'}，自动存档${state.archive && state.archive.enabled ? '开' : '关'}。`
      : '还没有选中角色卡。';
  }
  if (!ui.cardName) return; // 控制台页面还没打开过
  renderPick();
  const v = view;
  ui.cardName.textContent = v.card ? `「${v.card.name || '未命名'}」` : '还没有选中角色卡。';
  const upView = v.card ? inspectUp(v.card) : null;
  const lines = !v.card ? [] : upView && upView.isUp
    ? [upView.installed ? '这是 UniPhone 做的卡，装了 UP 附加：插件按世界书里的 [mvu_kit] 条目给它存档（角色档案、物品、居所、载具和核心记事）。' : '这是 UniPhone 做的卡，自己带 MVU 变量。要让插件给它存档，用下面的「UP 附加」。']
    : describeInspection(v.inspection);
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
  const kl = global ? '' : kitLine(v.cardId);
  ui.kitLine.textContent = kl;
  ui.kitLine.hidden = !kl;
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
    ui.repairBtn.textContent = mvuUpdateMode() === '额外模型解析' ? '重试最后一层的额外模型解析' : '补写最后一层';
    // 第 13 条：中间楼层里更新块没写完的，列出来，每层一个按钮（最多列 10 层）
    const lastFloor = ctx().chat.length - 1;
    // 用额外模型更新变量的卡：正文里的更新块不影响变量，中间楼层不用补，不列
    const broken = live && mvuUpdateMode() !== '额外模型解析' ? repairer.scan().filter(x => x.floor !== lastFloor) : [];
    ui.repairMid.replaceChildren();
    ui.repairMid.hidden = !broken.length;
    if (broken.length) {
      ui.repairMid.append(el('div', 'mvk-con-line', `这段聊天里还有 ${broken.length} 层（不是最后一层）的变量更新块没写完：`));
      const row = el('div', 'mvk-con-row');
      for (const b of broken.slice(-10)) row.append(button(`补写第 ${b.floor} 层`, () => doRepairFloor(b.floor)));
      ui.repairMid.append(row);
      if (broken.length > 10) ui.repairMid.append(el('div', 'mvk-con-note', `只列了最近的 10 层，更早的还有 ${broken.length - 10} 层。`));
      ui.repairMid.append(el('div', 'mvk-con-note', '补写中间楼层：模型只看到那一层为止的聊天；补好后把这一层的变化重演到最后一层（中间各层的变量、存档不改写）。MVU 的「自动清理变量」清掉了那一层之前的变量时，只能修文字。'));
    }
  }
  // 字段分层：这张卡开着自动存档、有集合时才出现
  ui.fields.render(!global && v.cardId && cfg && Array.isArray(cfg.collections) && cfg.collections.length ? {
    cardId: v.cardId, config: cfg, current: v.current,
    stat: v.current && !scopedChat() ? state.stat : null, store: v.current && !scopedChat() ? readStore(ctx().chatMetadata) : null,
    layers: v.profile && v.profile.fieldLayers ? v.profile.fieldLayers : null,
  } : null);

  // 安装这一块：按这张卡的情况决定哪些按钮出现
  const ours = !!(v.inspection && v.inspection.installed);
  const bare = v.bare;
  const up = v.card ? inspectUp(v.card) : null;
  renderUp(v, up);
  ui.native.render({
    cardId: v.cardId, card: v.card, native: !!(v.cardId && bare && bare.hasMvu && !ours && !(up && up.isUp)), current: v.current,
    stat: v.current && !scopedChat() ? state.stat : null, config: v.profile ? settings.effectiveConfig(v.profile) : null,
    entries: v.card && v.card.data && v.card.data.character_book && Array.isArray(v.card.data.character_book.entries) ? v.card.data.character_book.entries : [],
  });
  const legacy = ours && v.inspection.installed.mvuPreset !== NOTES_ID;
  const canInstall = !!v.cardId && !!bare && !bare.hasMvu && !busy && !legacy && !up?.isUp;
  ui.installBtn.textContent = ours ? '在这张副本上重装' : '复制一份并安装';
  ui.installBtn.hidden = !canInstall;
  ui.uninstallBtn.hidden = !ours || busy;
  ui.restoreBtn.hidden = !ours || busy;
  ui.backupBtn.hidden = !v.cardId || busy;
  ui.backupLabel.hidden = !canInstall;
  const needSummary = !!(canInstall && bare.summary && bare.summary.found);
  ui.summaryBox.hidden = !needSummary;
  ui.summaryFound.textContent = needSummary ? `检查到：${bare.summary.findings.filter(f => f.confidence === 'high').map(f => f.name).join('、')}` : '';
  if (busy) ui.installWhy.textContent = '正在处理，请稍等…';
  else if (!v.cardId) ui.installWhy.textContent = '选中一张角色卡后才能安装。';
  else if (legacy) ui.installWhy.textContent = '这张副本保留原有结构。可继续使用、导出备份、撤回或还原。要单独安装记事四件套，请选择无 MVU 的原卡。';
  else if (ours) ui.installWhy.textContent = '这张副本已安装记事四件套。可以重装、撤回或用备份还原。';
  else if (up?.isUp) ui.installWhy.textContent = 'UniPhone 卡请使用上面的「UP 附加」。';
  else if (bare.hasMvu) ui.installWhy.textContent = '这张卡已有 MVU 变量，请在「原生 MVU 卡」中设置适配。';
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
  // 写整本世界书走酒馆自己的 saveWorldInfo：它会顺手更新缓存（直接发请求的话，之后读到的还是缓存里的旧书）
  async saveWorld(name, data) {
    const c = ctx();
    if (typeof c.saveWorldInfo === 'function') return c.saveWorldInfo(name, data, true);
    return post('/api/worldinfo/edit', { name, data });
  },
  // 按版块组装的预设：作者参数（YAML）装之前先解析核对；用酒馆自带的 yaml 库
  parseYaml(text) {
    const yaml = globalThis.SillyTavern && globalThis.SillyTavern.libs && globalThis.SillyTavern.libs.yaml;
    if (!yaml || typeof yaml.parse !== 'function') throw new Error('酒馆里没有 YAML 解析器，读不了作者参数');
    return yaml.parse(text);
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
function saveFile(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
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
/**
 * 第 27a 条：会改卡的操作点下去时（以及确认框关掉以后）按酒馆此刻的当前卡再核对一次；对不上就不动手。
 * 返回 true = 对不上，已经说明，调用方直接返回（guarded 收尾时会重新读一遍）。
 * @param avatar 点下去那一刻记下的卡（确认框关掉以后要拿它比，不能拿控制台此刻显示的卡比：中途刷新过的话两边会一样，12-13 自检）
 */
function stopIfDrift(avatar = view.cardId) {
  const c = ctx();
  const live = cardOf(c.characters, c.characterId);
  const msg = currentCardDrift({ following: view.current, viewId: avatar, liveId: live ? live.id : '' });
  if (!msg) return false;
  console.warn(LOG, msg);
  showResult('没有动手', [msg]);
  toast('warning', msg);
  return true;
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
  const presetId = NOTES_ID;
  if (!avatar || !presetId) return false;
  const cardName = view.card ? view.card.name : '';
  if (stopIfDrift(avatar)) return false;
  const pre = await previewInstall(io, { avatar, presetId });
  if (!pre.check.ok) throw new Error(pre.check.reasons.join('；'));
  const summaryMode = pre.needSummaryMode ? ui.summarySelect.value : '';
  if (pre.needSummaryMode && !summaryMode) throw new Error('这张卡自带摘要 / 总结功能，请先在上面选好怎么处理，再点安装。');
  const label = NOTES_KIT.label;
  const yes = await confirmBox([
    pre.reinstall ? `要在副本${cardTitle(cardName, avatar)}上重装「${label}」吗？` : `要给${cardTitle(cardName, avatar)}装上「${label}」吗？`,
    pre.reinstall ? '会先去掉上次装的，再装这一套。' : '原卡不会被改动：酒馆会先复制一份，所有改动都只落在副本上。',
    ...pre.check.warnings,
  ]);
  if (!yes || stopIfDrift(avatar)) return false;
  const now = new Date().toISOString();
  const r = await installPreset(io, { avatar, presetId, summaryMode, now });
  const c = ctx();
  const notes = [...r.notes];
  // 卡自带的正则要按卡放行才会生效；副本是新卡，不在名单里
  if (!Array.isArray(c.extensionSettings.character_allowed_regex)) c.extensionSettings.character_allowed_regex = [];
  if (!c.extensionSettings.character_allowed_regex.includes(r.target)) c.extensionSettings.character_allowed_regex.push(r.target);
  notes.push('已经允许副本使用卡自带的正则（否则整理变量显示的四条正则不生效）。');
  notes.push('第一次打开副本时，酒馆助手会问要不要启用这张卡自带的脚本，请选启用；没有弹窗的话，到酒馆助手的脚本库里把「角色脚本」打开。');
  if (r.duplicatedFrom) {
    const all = profiles();
    if (settings.getProfile(all, r.duplicatedFrom)) settings.copyProfile(all, r.duplicatedFrom, r.target, { cardName: r.targetName, now });
  } else notes.push('这张卡正开着的话，请刷新一下酒馆页面，新的脚本和世界书才会生效。');
  saveSettings();
  if (ui.backupToggle.checked) { saveFile(backupName(r.target, now), JSON.stringify(r.backup, null, 2)); notes.push('备份文件已交给浏览器下载。'); }
  showResult(`装好了：「${label}」`, notes);
  toast('success', r.duplicatedFrom ? '装好了。改的是复制出来的副本，原卡没动。' : '重装好了。');
  return true;
});

/** ③智能助手改结构（第 14 条，§9.25.25）：用户确认过的脚本复制一份副本装上；副本的设置 = 原卡的设置 + 带记事的适配配置 */
async function doNativeRework({ cardId, cardName, code, addActive = [], warnings = [] }) {
  if (!cardId || stopIfDrift(cardId)) return false;
  const all = profiles();
  const p = settings.getProfile(all, cardId);
  if (!p || !p.config || !Array.isArray(p.config.collections)) throw new Error('这张卡还没有存适配配置：先在「原生 MVU 卡：适配」里写一份并保存。');
  const yes = await confirmBox([
    `要给原生卡${cardTitle(cardName, cardId)}复制一份副本，装上改好的变量结构吗？`,
    '原卡不会被改动。副本里原来的结构脚本停用（留着，撤回时恢复），加上改好的脚本、核心记事的初始变量和更新规则（在副本自己的世界书里）。',
    addActive.length ? `给 ${addActive.join('、')} 加「活跃」开关：离场时按它移出变量。` : '不加「活跃」开关。',
    ...warnings.map(w => `提醒：${w}`),
  ]);
  if (!yes || stopIfDrift(cardId)) return false;
  const now = new Date().toISOString();
  const r = await installNativeRework(io, { avatar: cardId, code, nativeConfig: p.config, addActive, now });
  const c = ctx();
  const notes = [...r.notes];
  // 原卡的正则放行了的话，副本也放行（副本是新卡，不在名单里）
  if (Array.isArray(c.extensionSettings.character_allowed_regex) && c.extensionSettings.character_allowed_regex.includes(cardId) && !c.extensionSettings.character_allowed_regex.includes(r.target)) {
    c.extensionSettings.character_allowed_regex.push(r.target);
    notes.push('原卡的正则放行了，副本也一样放行。');
  }
  settings.copyProfile(all, cardId, r.target, { cardName: r.targetName, now });
  const saved = settings.saveProfile(all, r.target, { config: r.adapterConfig, cardName: r.targetName, now });
  if (!saved.ok) notes.push(`副本的设置没存上：${saved.errors.join('；')}。可以在副本的「卡设置」里看看。`);
  saveSettings();
  notes.push('第一次打开副本时，酒馆助手会问要不要启用这张卡自带的脚本，请选启用；没有弹窗的话，到酒馆助手的脚本库里把「角色脚本」打开。打开副本后开一个新聊天，记事从新聊天的第一条消息开始有。');
  if (ui.backupToggle && ui.backupToggle.checked) { saveFile(backupName(r.target, now), JSON.stringify(r.backup, null, 2)); notes.push('副本改之前的备份文件已交给浏览器下载。'); }
  showResult('装好了：智能助手改的结构', notes);
  toast('success', '装好了。改的是复制出来的副本，原卡没动。');
  return true;
}

/** UP 附加那一块：只在选中的是 UniPhone 做的卡时出现 */
function renderUp(v, up) {
  ui.up.node.hidden = !(up && up.isUp);
  if (ui.up.node.hidden) return;
  const inst = up.installed;
  const can = up.ok && !busy;
  ui.up.installBtn.textContent = inst ? '重装 UP 附加' : '装上 UP 附加';
  ui.up.installBtn.hidden = !can;
  ui.up.uninstallBtn.hidden = !inst || busy;
  ui.up.extLabel.hidden = ui.up.backupLabel.hidden = !can;
  if (inst && !ui.up.touched) { ui.up.ext.checked = !!inst.extras; ui.up.rules.checked = !!inst.withRules; }
  ui.up.rulesLabel.hidden = !can || !ui.up.ext.checked;
  if (busy) ui.up.why.textContent = '正在处理，请稍等…';
  else if (!up.ok) ui.up.why.textContent = `这张 UniPhone 卡装不了：${up.reasons.join('；')}${inst ? '。已经装着的可以撤回。' : ''}`;
  else if (inst) ui.up.why.textContent = `已经装着 UP 附加${inst.extras ? '（带扩展' + (inst.withRules ? '、通用规则' : '') + '）' : ''}，条目在世界书「${inst.world}」里。可以换选项重装，或撤回。`;
  else ui.up.why.textContent = `这是 UniPhone 做的副本，可以装 UP 附加：原地改，条目加进世界书「${up.world}」，不复制卡。`;
  ui.up.warn.textContent = up.warnings.join(' ');
}

const doUpInstall = () => guarded(async () => {
  const avatar = view.cardId;
  if (!avatar || stopIfDrift(avatar)) return false;
  const cardName = view.card ? view.card.name : '';
  const { up } = await previewUpAddon(io, { avatar });
  if (!up.ok) throw new Error(up.reasons.join('；'));
  const extras = !!ui.up.ext.checked;
  const withRules = extras && !!ui.up.rules.checked;
  const yes = await confirmBox([
    `要给 UniPhone 卡${cardTitle(cardName, avatar)}${up.installed ? '重装' : '装上'} UP 附加吗？`,
    `不复制卡：往世界书「${up.world}」里加几条名字带「存档插件」的条目，卡里记一条安装记录。UniPhone 自己的条目不动。`,
    extras ? `带扩展${withRules ? '和通用规则' : ''}。` : '只装核心记事和存档设置。',
    ...up.warnings,
  ]);
  if (!yes || stopIfDrift(avatar)) return false;
  const now = new Date().toISOString();
  const r = await installUpAddon(io, { avatar, extras, withRules, now });
  const notes = [...r.notes];
  if (ui.up.backup.checked) { saveFile(`存档插件备份-世界书-${String(r.world).replace(/[\\/:*?"<>|]/g, '_')}-${now.slice(0, 19).replace(/[:T]/g, '')}.json`, JSON.stringify(r.bookBackup, null, 2)); notes.push('改之前的世界书已经存成备份文件交给浏览器下载（要还原时在酒馆的世界书里导入它）。'); }
  ui.up.touched = false;
  showResult('装好了：UP 附加', notes);
  toast('success', 'UP 附加装好了。开一个新聊天试试。');
  return true;
});

const doUpUninstall = () => guarded(async () => {
  const avatar = view.cardId;
  if (!avatar || stopIfDrift(avatar)) return false;
  const cardName = view.card ? view.card.name : '';
  const yes = await confirmBox([`要撤回 UniPhone 卡${cardTitle(cardName, avatar)}上的 UP 附加吗？`, '只去掉世界书里名字带「存档插件」的条目和卡里的安装记录；UniPhone 的东西、聊天记录都不动。']);
  if (!yes || stopIfDrift(avatar)) return false;
  const r = await uninstallUpAddon(io, { avatar });
  ui.up.touched = false;
  showResult('撤回好了：UP 附加', r.notes);
  toast('success', 'UP 附加撤回好了。');
  return true;
});

const doUninstall = () => guarded(async () => {
  if (!view.cardId || stopIfDrift()) return false;
  const avatar = view.cardId;
  const cardName = view.card ? view.card.name : '';
  const yes = await confirmBox([`要撤回副本${cardTitle(cardName, avatar)}上的插件组件吗？`, '插件加的脚本、正则、世界书条目会去掉，插件给它建的那本世界书会删除。聊天记录不动。']);
  if (!yes || stopIfDrift(avatar)) return false;
  const r = await uninstallPreset(io, { avatar });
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
    let done = false;
    const finish = v => { if (done) return; done = true; globalThis.removeEventListener('focus', onFocus); resolve(v); };
    // 有的手机浏览器取消选文件时不发 cancel：页面重新拿到焦点后等一会儿还没选到文件，就当取消，免得控制台一直「忙」（12-13 自检）
    const onFocus = () => setTimeout(() => { if (!(input.files && input.files.length)) finish(null); }, 1500);
    input.addEventListener('change', () => finish(input.files && input.files[0] ? input.files[0] : null));
    input.addEventListener('cancel', () => finish(null));
    globalThis.addEventListener('focus', onFocus);
    input.click();
  });
}
function recoveryContext() {
  if (scopedChat()) throw Error('本卡的资料随回复保存，请使用完整聊天副本。');
  const c = ctx(), config = archiveConfig();
  if (!config || !c.chatMetadata || !c.getCurrentChatId?.()) throw Error('请先打开已配置资料库的单人聊天。');
  return {store:readStore(c.chatMetadata,{strict:true}), config, avatar:c.characters[c.characterId].avatar,
    chat:c.chat, variables:latestStoredStatData(c.chat)?.data || {}};
}

async function previewRecovery(input) {
  const target = floorTarget(ctx), epoch = queryEpoch;
  const valid = () => !disposed && epoch === queryEpoch && target?.valid();
  if (!valid()) throw Error('请先打开一份聊天副本。');
  if (!input) {
    const file = await pickFile();
    if (!file) return;
    try { input = JSON.parse(await file.text()); }
    catch { throw Error('读取失败，请选择资料库楼层备份 JSON。'); }
  }
  if (!valid()) throw Error('聊天已变化，已取消预览。');
  const {report,copy} = recoverCopy(input,recoveryContext());
  const lines = ['恢复预览 · 原聊天和楼层变量保持不变'];
  if (report.conflicts.length) lines.push('编号冲突 · '+report.conflicts.join('、'));
  if (report.missing.length) lines.push('缺失引用 · '+report.missing.map(r=>r.from+' → '+r.to).join('、'));
  lines.push(...report.errors);
  if (report.unavailable) lines.push('备份无法重建 · '+report.unavailable.join('、'));
  if (!copy) { await confirmBox([...lines,'核对未通过，无法生成副本。']); return; }
  lines.push('新增 '+report.added+' 条，已有 '+report.unchanged+' 条。');
  if (!report.added) { await confirmBox([...lines,'无需补入记录。']); return; }
  if (!await confirmBox([...lines,'下载补齐后的资料库 JSON 副本？文件含当前仓库内容，不能代替完整聊天。'])) return;
  if (!valid() || !same(recoverCopy(input,recoveryContext()).copy,copy))
    throw Error('预览后聊天或资料有变化，请重新核对。');
  saveFile('资料库-恢复副本-'+input.floor+'.json',JSON.stringify(copy));
}

const doRestore = () => guarded(async () => {
  if (!view.cardId || stopIfDrift()) return false;
  const avatar = view.cardId;
  const cardName = view.card ? view.card.name : '';
  const file = await pickFile();
  if (!file) return false;
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { throw new Error('这个文件不是合法的备份（读不出 JSON）。'); }
  const yes = await confirmBox([`要用备份「${file.name}」还原副本${cardTitle(cardName, avatar)}吗？`, '这张副本的世界书、正则、脚本三块会换成备份里的样子，本插件的安装记录会去掉。']);
  if (!yes || stopIfDrift(avatar)) return false;
  let r;
  try { r = await restoreFromBackup(io, { avatar, backup }); } catch (e) {
    if (e.code !== 'other-card') throw e;
    if (!await confirmBox([e.message, '仍然要用它还原当前这张副本吗？']) || stopIfDrift(avatar)) return false;
    r = await restoreFromBackup(io, { avatar, backup, force: true });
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

/** 字段分层（第 11 条）：存这张卡某个集合的简要、只写不读；layer = null 改回卡作者的 */
function saveFieldLayer(path, layer) {
  if (!view.cardId) return { ok: false, errors: ['没选中卡'] };
  const base = (view.profile && (view.profile.baseConfig || view.profile.config)) || { collections: [] };
  const res = settings.setFieldLayer(profiles(), view.cardId, path, layer, { base, cardName: view.card ? view.card.name : '', now: new Date().toISOString() });
  if (!res.ok) toast('error', `没能保存：${(res.errors || []).join('；')}`);
  else saveSettings();
  cfgCache = null;
  if (view.current) runtime.reload(); // 下一轮的存档资料按新的层级放
  refreshAll();
  return res;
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
  if (disposed) return;
  renderConsole();
  try { bars.refresh(); } catch (e) { console.error(LOG, e); }
}
let refreshTimer = 0;
function scheduleRefresh() {
  if (disposed) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refreshAll().then(() => !disposed && refreshLibrary()).then(() => { if (!disposed) chatNames.scan(); }).catch(fail); }, 300);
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
  if (name === 'wand') mountWand();
  else if (name === 'names') { chatNames.scan(); runtime.reload(); renderConsole(); }
  else mountBall();
}

// ───────── 别处打开控制台：斜杠命令（快速回复 QR 的按钮可以直接写它）、事件（酒馆助手脚本的按钮用） ─────────
/** 「/mvk」后面写什么 → 打开哪里 */
/** 「/mvk」后面写什么 → 打开哪个窗口的哪个页签（null：回到上次看的页签） */
const OPEN_TARGETS = {
  '': ['console', null], 控制台: ['console', null], console: ['console', null],
  角色卡: ['console', 'card'], card: ['console', 'card'], 设置: ['console', 'settings'], 卡设置: ['console', 'settings'], settings: ['console', 'settings'],
  默认设置: ['console', 'defaults'], 全局: ['console', 'defaults'], defaults: ['console', 'defaults'], 模型接口: ['console', 'model'], model: ['console', 'model'], 向量化: ['console', 'vector'], vector: ['console', 'vector'],
  资料库: ['library', null], library: ['library', null], 待处理: ['library', 'dupes'], dupes: ['library', 'dupes'], 面板: ['library', 'panel'], 变量面板: ['library', 'panel'], panel: ['library', 'panel'],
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
  updateDupeBadge();
}

/** 卸掉本扩展放进页面的东西（界面、事件监听、定时器） */
export function dispose() {
  if (disposed) return;
  disposed = true;
  checkHistories('invalidate');
  closePhone();
  if (globalThis[instance] === dispose) delete globalThis[instance];
  document.removeEventListener('DOMContentLoaded', start);
  clearTimeout(refreshTimer);
  clearTimeout(repairTimer);
  if (globalThis[INTERCEPTOR] === interceptGeneration) delete globalThis[INTERCEPTOR];
  if (readApi && globalThis[READ_API] === readApi) delete globalThis[READ_API];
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

// ───────── 第 28 条：UniPhone 手机里的「资料库」APP（规格书 §9.25.24） ─────────
// 用 UniPhone 的外部 APP 接口（window.__twUniPhoneExt.registerExternalApp；UniPhone 还没启动时放进 window.__twUniPhoneQueue）。
// 两个页签：「存档」是和资料库同一个只读查看页；「图鉴」是资料库里那个图鉴页（具名、模板，能改，改法和资料库一样）。数据只看当前聊天。
// 12-13 实机：先前「图鉴」用的是查看页自己的页签，只列卡作者预置的模板，游玩中建的具名看不到，改成这样。
const PHONE_APP_ID = 'mvk_library';
// 部分卡端会自行替换内容或换扮，不发送酒馆事件。只在查阅页存在期间核对。
const histories = new Map();
let historyTimer;
function checkHistories(action) {
  for (const [root, page] of histories) {
    if (!root.isConnected || !page.attached()) page.destroy();
    else if (action === 'invalidate' || !page.valid()) page.invalidate();
    else if (action === 'refresh') page.refresh();
    if (!page.attached()) histories.delete(root);
  }
  if (!histories.size) { clearInterval(historyTimer); historyTimer = null; }
}
function showHistory(root, opts) {
  if (disposed) throw Error('资料库已关闭');
  histories.get(root)?.destroy();
  const page = mountHistory(root, opts);
  histories.set(root, page);
  historyTimer ??= setInterval(checkHistories, 350);
  return page;
}
let phoneBox = null;
let phonePlayer = false;
let phoneHistory = null;
let phoneViewer = null;
let phoneDex = null;
let phoneSeq = 0;
function phoneDrop() {
  if (phoneHistory) { phoneHistory.destroy(); phoneHistory = null; checkHistories(); }
  if (phoneViewer) { try { phoneViewer.destroy(); } catch { /* 已经不在页面上 */ } phoneViewer = null; }
  if (phoneDex) { try { phoneDex.destroy(); } catch { /* 已经不在页面上 */ } phoneDex = null; }
}
function closePhone() {
  phoneSeq++;
  phoneDrop();
  if (phoneBox?.isConnected) phoneBox.textContent = '资料库已关闭或聊天已变化，请重新打开。';
  phoneBox = null;
}
function phoneAppDef() {
  return {
    id: PHONE_APP_ID, name: '资料库', icon: 'archive', color: '#8a6d3b', pluginId: EXTENSION_ID, order: 90, pinToHome: true,
    // 这张卡开了存档才出现（UP 附加装好、或者别的方式给它配了存档）
    shouldShow: () => !disposed && !!archiveConfig(),
    // is-camp-studio：UniPhone 给自己的创意工坊留的口子。它有一条「#is-phone-root 里所有元素 margin、padding 清零」的规则（带 ID，比插件的样式优先），
    // 只跳过带这个类的元素；不带的话手机里的资料库页签、列表全挤在一起（12-13 实机：UniPhone v1.2.5）
    view: () => '<div class="mvk-phone-app is-camp-studio" data-mvk-phone=""><div class="mvk-con-note">正在读存档…</div></div>',
    mounted: (_c, root) => {
      const box = root && root.querySelector ? root.querySelector('[data-mvk-phone]') : null;
      if (!box || disposed) return;
      closePhone();
      phoneBox = box;
      phonePlayer = playerMode();
      const player=globalThis.__simxPlayer;
      if (phonePlayer) {
        // A14 独立应用仍使用当前玩家可见范围。未就绪时不能回退为完整管理视图。
        box.style.cssText='display:flex;flex-direction:column;min-height:0;height:100%;color:#183e3b;background:#f7faf5;padding:10px;box-sizing:border-box';
        const bar=el('div'), home=el('button','','‹ 主屏'), title=el('strong','','资料库');
        bar.style.cssText='display:grid;grid-template-columns:1fr 1fr 1fr;text-align:center;align-items:center;flex:none;padding-bottom:6px';
        home.type='button';
        home.style.cssText='border:0;border-radius:10px;min-height:44px;cursor:pointer;background:#e6f0ea;color:inherit;font:inherit';
        home.onclick=()=>{
          const shell=document.getElementById('is-phone-root');
          if (typeof shell?.__simxHome==='function') shell.__simxHome(true);
          // 原版的 home 是居所应用。桌面是第 1 页。
          else if (typeof shell?.__isphGoto==='function') shell.__isphGoto('page',1);
          else toast('info','请使用手机外壳的返回键。');
        };
        bar.append(home,title);
        const body=el('div');
        body.setAttribute('data-simx-scroll','');
        body.style.cssText='min-height:0;flex:1;overflow:auto;overflow-wrap:anywhere;overscroll-behavior:contain';
        box.replaceChildren(bar,body);
        try { phoneHistory = showHistory(body,scopedChat() ? {model:personalRows,personal:true,state:{}} : {model:()=>player.archiveModel(),state:{}}); }
        catch { body.textContent='当前存档尚未同步，请回到主屏重新打开。'; }
        return;
      }
      // 页签这一条自己当一个 .mvk-root（拿颜色变量和页签样式）；外层不能带 .mvk-root，不然窄屏规则「没选中的 .mvk-root 里藏起详情」会被外层误命中
      const tabs = el('div', 'mvk-root mvk-tabs mvk-phone-tabs');
      tabs.setAttribute('role', 'tablist');
      const pane = el('div', 'mvk-phone-pane');
      const show = async (tab, target) => {
        if (box !== phoneBox || disposed || playerMode()) return;
        const seq = ++phoneSeq;
        for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
        phoneDrop();
        pane.replaceChildren(el('div', 'mvk-con-note', '正在读…'));
        try {
          if (tab === 'dex') {
            runtime.flushDeleted();
            await refreshState();
            if (seq !== phoneSeq || !box.isConnected || playerMode()) return;
            pane.replaceChildren();
            const current = latestStoredStatData(ctx().chat)?.data;
            phoneDex = mountDexPage(pane, dexHost, isFullPhone(current) ? phoneDisplay(current) : null);
            if (target) phoneDex.open(target);
          } else {
            const opts = await viewerOpts();
            if (seq !== phoneSeq || !box.isConnected || playerMode()) return;
            pane.replaceChildren();
            const current = latestStoredStatData(ctx().chat)?.data;
            const display = isFullPhone(current) ? phoneDisplay(current) : null;
            phoneViewer = mountViewer(pane, { ...opts, display, tabs: ['archive'], showTabs: false, title: '资料库', onOutside: x => show('dex', x.id) });
            if (target) phoneViewer.open(target);
          }
        } catch (e) { console.error(LOG, '手机资料库打开失败', e); pane.textContent = `没打开：${e && e.message ? e.message : e}`; }
      };
      for (const [id, label] of [['archive', '存档'], ['dex', '图鉴']]) {
        const b = el('button', 'mvk-tab', label);
        b.type = 'button';
        b.dataset.tab = id;
        b.setAttribute('role', 'tab');
        b.addEventListener('click', () => show(id));
        tabs.append(b);
      }
      box.replaceChildren(tabs, pane);
      show('archive');
    },
    leave: closePhone,
  };
}
function registerPhoneApp() {
  const enabled = () => {
    if (disposed || playerMode()) return false;
    const c = ctx();
    const ext = c?.characters?.[c.characterId]?.data?.extensions;
    return ext?.mvk_archive?.upFull === true && !ext.tw_uniphone_suite && ext.sotoba_uniphone?.source !== 'card';
  };
  const read = () => enabled() ? latestStoredStatData(ctx().chat)?.data : null;
  for (const app of [phoneAppDef(), ...fullPhoneApps(read, EXTENSION_ID, enabled)]) registerPhoneDefinition(app);
  if (typeof globalThis.dispatchEvent === 'function') globalThis.dispatchEvent(new CustomEvent('tw-uniphone:discover'));
}
function registerPhoneDefinition(app) {
  // 不同卡可以使用不同的 UP。每个宿主只注册一次，并兼容早期版的启动队列。
  const phones = new Set();
  const queue = (globalThis.__twUniPhoneQueue ||= []);
  let queued = false;
  function connect(api) {
    if (!api || typeof api.registerExternalApp !== 'function' || phones.has(api)) return;
    if (queued && !queue.includes(app) && api === globalThis.__twUniPhoneExt) {
      queued = false;
      phones.add(api);
      return;
    }
    const r = api.registerExternalApp(app);
    if (r?.ok === false) console.warn(LOG, '手机资料库 APP 没注册上', r.error);
    else phones.add(api);
  }
  const onReady = event => connect(event.detail?.api || globalThis.__twUniPhoneExt);
  globalThis.addEventListener?.('tw-uniphone:ready', onReady);
  cleanups.push(() => {
    globalThis.removeEventListener?.('tw-uniphone:ready', onReady);
    const i = queue.indexOf(app);
    if (i >= 0) queue.splice(i, 1);
    else if (queued && globalThis.__twUniPhoneExt) phones.add(globalThis.__twUniPhoneExt);
    for (const phone of phones) phone.unregisterExternalApp?.(app.id);
  });
  if (globalThis.__twUniPhoneExt?.registerExternalApp) connect(globalThis.__twUniPhoneExt);
  else { queue.push(app); queued = true; }
}
// UniPhone 的 APP 直接改变量时（走 replaceMvuData，不经过 MVU 的更新事件）发 tw-uniphone:vars-changed：照「玩家手动改」补记进存档
// 仅卡端已经回读过的新楼可投递一次。普通手动编辑继续走 syncManual。
function onCommittedFloor(event) {
  const c = ctx(), floor = c.chat.length - 1, row = c.chat[floor], d = event.detail;
  if (policy(c).committedFloor !== true || policy(c).confirmed === true || !archiveConfig() ||
      !row || !d || floor < 1 || d.chatId !== c.getCurrentChatId() || d.floor !== floor ||
      d.row !== row || row.is_user || row.is_system || (row.swipe_id ?? 0) !== 0) return;
  if (runtime.committedFloor()) {
    event.preventDefault();
    scheduleRefresh();
  }
}
let upSyncTimer;
function cancelExternal() {
  clearTimeout(upSyncTimer);
  runtime.cancelUpdate();
}
function onUpVarsChanged(event) {
  const target = floorTarget(ctx), d = event?.detail;
  if (!target || (d?.chatId && d.chatId !== ctx().getCurrentChatId()) ||
      (d?.floor != null && d.floor !== target.floor) || (d?.row && d.row !== ctx().chat[target.floor]) ||
      (d?.swipe != null && d.swipe !== (ctx().chat[target.floor]?.swipe_id ?? 0))) return;
  clearTimeout(upSyncTimer);
  const chatId = ctx().getCurrentChatId(), row = ctx().chat[target.floor], swipe = row.swipe_id ?? 0;
  const sync = () => {
    const c = ctx();
    if (chatId !== c.getCurrentChatId() || row !== c.chat[target.floor] ||
        (row.swipe_id ?? 0) !== swipe || c.chat.length !== target.floor + 1) return;
    if (target.read() && archiveConfig()?.mirror) {
      const result = runtime.syncManual();
      scheduleRefresh();
      return result;
    }
  };
  const receipt = sync();
  if(typeof d?.onArchiveSync === 'function')d.onArchiveSync(receipt?.floor === target.floor && Array.isArray(receipt.changed));
  upSyncTimer = setTimeout(sync, 800);
}

function start() {
  if (disposed || globalThis[instance] === dispose) return;
  globalThis[instance]?.();
  globalThis[instance] = dispose;
  mount();
  try { registerPhoneApp(); } catch (e) { console.error(LOG, '注册手机资料库 APP 失败', e); }
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('tw-uniphone:vars-changed', onUpVarsChanged);
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('mvu-archive:committed-floor', onCommittedFloor);
  cleanups.push(() => {
    globalThis.removeEventListener?.('tw-uniphone:vars-changed', onUpVarsChanged);
    globalThis.removeEventListener?.('mvu-archive:committed-floor', onCommittedFloor);
    cancelExternal();
  });
  try { registerCommand(); } catch (e) { console.error(LOG, '注册 /mvk 命令失败', e); }
  globalThis[INTERCEPTOR] = interceptGeneration;
  const mirror = floor => {
    if (disposed || scopedChat() || repairUpTo >= 0 || !chatIdNow() ||
        (floor!==undefined && (!Number.isSafeInteger(floor) || floor<0 || floor>=ctx().chat.length))) return null;
    return runtime.mirror(floor);
  };
  readApi = Object.freeze({...runtime.readApi(), mirror, mirrorText, mountHistory: showHistory, browse(options) {
    const c=ctx();
    if (disposed || !archiveConfig() || !options?.chat || options.chat!==c.getCurrentChatId() || options.floor!==c.chat.length-1)
      throw Error('资料库未启用或聊天已变化');
    const target = floorTarget(ctx);
    if (!target) throw Error('楼层尚未就绪');
    const epoch = queryEpoch, check = options.valid;
    let expired = false;
    const snap = scopedChat() ? runtime.knowledge.snapshot() : null;
    return browseHistory(snap ? snap.store : readStore(c.chatMetadata, {strict:true}), {...options,valid:()=>{
      if (snap && !snap.valid()) expired = true;
      expired ||= disposed || epoch !== queryEpoch || !target.valid() || !archiveConfig() || !!(check && !check());
      return !expired;
    }});
  }});
  globalThis[READ_API] = readApi;
  const t = ctx().eventTypes || {};
  // 在酒馆助手展开通用宏前提供虚拟路径，保持消息变量和聊天文件原样。
  const expand = (data,dryRun) => {
    if (dryRun || data?.dryRun || !archiveConfig()?.views) return;
    expandMirror(Array.isArray(data?.chat) ? {prompt:data.chat} : data,()=>mirror());
  };
  for (const event of [t.GENERATE_AFTER_DATA,t.GENERATE_AFTER_COMBINE_PROMPTS,t.CHAT_COMPLETION_PROMPT_READY]) {
    const source=ctx().eventSource;
    if (!event || !source) continue;
    if (typeof source.makeFirst==='function') {
      source.makeFirst(event,expand);
      cleanups.push(()=>source.removeListener(event,expand));
    } else on(event,expand);
  }
  // 提示词模板可选。只安装当前实例拥有的函数，不覆盖卡片自定义名称。
  function registerMirrorHelpers() {
    const defs=globalThis.EjsTemplate?.defines;
    if (!defs) return;
    for (const [name,fn] of Object.entries({mvkMirror:mirror,mvkJSON:mirrorText})) {
      if (name in defs) continue;
      defs[name]=fn;
      cleanups.push(()=>{ if (defs[name]===fn) delete defs[name]; });
    }
  }
  registerMirrorHelpers();
  on(t.APP_READY,registerMirrorHelpers);
  let initTimer;
  function prepareInitialIndex() {
    clearTimeout(initTimer);
    const id=chatIdNow();
    initTimer=setTimeout(()=>{
      if (disposed || !id || id!==chatIdNow() || scopedChat() || !vectors.settings().enabled) return;
      scheduleVectorSync(0);
    },500);
  }
  on('mag_variable_initialized',prepareInitialIndex);
  cleanups.push(()=>clearTimeout(initTimer));
  // 自动存档的几个处理函数先注册：它们要在控制台刷新之前把变量和仓库改好

  on(t.CHARACTER_EDITED, () => { cfgCache = null; });
  const snapshots=confirmedSnapshots(ctx,()=>runtime.syncManual());
  cleanups.push(snapshots.reset);
  for (const name of [t.CHAT_CHANGED, t.MESSAGE_SWIPED, t.MESSAGE_DELETED, t.MESSAGE_EDITED, t.CHARACTER_EDITED]) {
    on(name, () => { queryEpoch++; runtime.setSemantic(null); snapshots.reset(); cancelExternal(); checkHistories('invalidate');
      if (ui.vecPreview) ui.vecPreview.textContent=''; });
  }
  on(t.CHAT_CHANGED, () => {
    closePhone();
    dexPage?.destroy(); dexPage = null;
    lib.pendingDex = lib.pendingArchive = null;
    storyWarnings = new WeakMap();
    cfgCache = null; storeVersion++; runtime.reload(); runtime.open();
    scheduleVectorSync(1500); clearTimeout(repairTimer); repairer.reset();
  });
  on(MVU_COMMAND_PARSED, (variables, commands, text) => {
    if (quietParse) return;
    runtime.onCommandParsed(variables, commands, text);
  });
  on(MVU_UPDATE_ENDED, (variables, before) => {
    if (quietParse) return; // 插件自己让 MVU 执行校正指令（预览）：不存档
    if (!scopedChat() && policy(ctx()).confirmed===true) {
      if (archiveConfig()) snapshots.wait(variables?.stat_data);
      return;
    }
    const r = runtime.onUpdateEnded(variables, before);
    if (r && r.skipped) { if (!r.replay) noteOldFloor(); return; }
    if (!r || !r.stale) return;
    // 更新块是没写完（有头没尾）的，写完回复后补写那边会提醒或者直接补，这里不重复弹
    const cfg = archiveConfig();
    const m = ctx().chat[r.floor];
    if (cfg && m && !m.is_user && r.floor === ctx().chat.length - 1 && inspectUpdate(String(m.mes || ''), cfg.repair.thinkTags).broken) return;
    toast('warning', staleNote(r.floor));
  });
  on(t.MESSAGE_RECEIVED, onReplyReceived);
  for (const name of [t.CHARACTER_MESSAGE_RENDERED, t.USER_MESSAGE_RENDERED, t.MESSAGE_UPDATED]) {
    on(name, () => { runtime.checkUpdate(); });
  }
  on(OPEN_EVENT, name => { openByName(name); });
  on(t.GENERATION_AFTER_COMMANDS, (_type, _opts, dryRun) => { if (!dryRun) runtime.onGenerate(); });
  // 酒馆先发上面那个事件、后把用户这条消息加进聊天（1.19.1 public/script.js 的 Generate），所以消息加进来以后再算一次。
  // 装了 MVU 时它在同一个事件里处理用户楼层，runtime 会在「变量更新结束」里再算；这一条管没有 MVU 处理的情况。两次谁先谁后都一样。
  on(t.MESSAGE_SENT, () => { runtime.onGenerate(); });
  // 删楼先攒着、等酒馆删完再对齐：/del N 一条一条删，每删一条发一次这个事件（已知问题 12，1.19.1 power-user.js 的 doMesCut）
  on(t.MESSAGE_DELETED, () => { runtime.onDeletedLater(ctx().chat.length); });
  on(t.MESSAGE_SWIPED, async id => {
    const floor = Number(id), c = ctx();
    if (!runtime.onSwiped(floor) || floor !== c.chat.length - 1 || !statAt(c.chat, floor)) return;
    runtime.syncManual({swipedFloor:floor});
    try { await c.saveChat(); }
    catch (e) { console.error(LOG, '候选保存失败', e); toast('warning', '候选未能保存，请在离开前重新保存。'); }
  });
  // 额外模型那次请求：<记事> 按它实际带的最近几层重算（已知问题 6）。MVU 在额外模型分析期间会把酒馆全局变量 extra_analysis 设成 true
  on(t.CHAT_COMPLETION_PROMPT_READY, data => {
    if (!data || (data.dryRun && !scopedChat()) || !Array.isArray(data.chat)) return;
    const n = isExtraAnalysis() && extraModelHistory();
    if (scopedChat() && isExtraAnalysis()) return runtime.onExtraRequest(data.chat, n);
    if (n) runtime.onExtraRequest(data.chat, n);
    runtime.confirmPrompt(data.chat);
  });
  // 酒馆 1.19.1 的 generateRawData 直调文本补全只发合并事件。
  // 普通生成还有第二次机会，可清除后来追加的旧变量和单独构造的负向提示中的资料。
  function filterText(data) {
    if (typeof data?.prompt === 'string') {
      const extra = isExtraAnalysis();
      data.prompt = runtime.filterPrompt(data.prompt, {extra, history:extra && extraModelHistory()});
    }
    if (typeof data?.negative_prompt === 'string')
      data.negative_prompt = runtime.filterPrompt(data.negative_prompt, {negative:true});
  }
  on(t.GENERATE_AFTER_COMBINE_PROMPTS, data => {
    if (scopedChat()) filterText(data);
  });
  on(t.GENERATE_AFTER_DATA, (data,dryRun) => {
    if (scopedChat()) filterText(data);
    else if (!dryRun && typeof data?.prompt === 'string') runtime.confirmPrompt(data.prompt);
  });
  for (const name of [t.CHAT_CHANGED, t.MESSAGE_RECEIVED, t.MESSAGE_SWIPED, t.MESSAGE_DELETED, t.MESSAGE_EDITED, t.CHARACTER_EDITED, t.CHARACTER_MESSAGE_RENDERED, t.USER_MESSAGE_RENDERED, t.MESSAGE_UPDATED, t.MORE_MESSAGES_LOADED, t.WORLDINFO_UPDATED, MVU_UPDATE_ENDED]) on(name, scheduleRefresh);
  refreshAll().then(prepareInitialIndex);
  // 更新检查会让酒馆在服务器上联网查一次，可能要等几秒，所以放在后台，不挡界面
  checkUpdate(false).then(r => { if (r && r.status === 'available') toast('info', r.message); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
