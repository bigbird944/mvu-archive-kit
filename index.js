// MVU 变量库管理插件 · 扩展入口（v0.4，外壳第一步）
// 这一步做了什么：
//   1. 在酒馆「扩展」页里放一个控制台：版本与更新、当前角色卡的检查结果、变量面板开关、两个只读页面的入口、预设说明。
//   2. 打开页面时检查一次有没有新版本，有就提示。
//   3. 在聊天界面的魔法棒菜单里放「变量面板」入口（开关打开时才显示）。
// 这一步没做什么：给卡安装 / 撤回预设、运行存档读回的脚本、AI 助手界面。所以现在只能看，不能存档。
// 状态：只做过离线检查（清单校验、语法、取数函数的测试）；没有在真实酒馆里装过、跑过。
// 只用 SillyTavern.getContext() 提供的公开内容，不直接引用酒馆内部模块。

import { createUpdater, extensionNameFromUrl } from './core/updater.mjs';
import { inspectCard } from './core/cardkit.mjs';
import { normalizeConfig } from './core/core.mjs';
import * as settings from './core/settings.mjs';
import { openViewerDialog } from './ui/viewer.mjs';
import { openStatusDialog } from './ui/status.mjs';
import { EXTENSION_ID, MVU_UPDATE_ENDED, latestStatData, readStore, cardOf, activeKeysOf, describeInspection } from './shell/host.mjs';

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
const state = { cardId: '', card: null, inspection: null, stat: null, floor: -1, panel: null, manifest: null, update: null };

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
  const profile = state.cardId ? settings.resolveProfile(profiles(), state.cardId, state.card).profile : null;
  state.profile = profile;
  state.panel = settings.resolveStatusPanel(profile, state.inspection);
}

async function panelLayout() {
  const preset = state.inspection && state.inspection.installed && state.inspection.installed.mvuPreset;
  if (!preset) return null; // 卡自己的变量结构：没有排版，面板按形状自动排
  try {
    const res = await fetch(new URL(`预设/${preset}/面板布局.json`, BASE));
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// ───────── 两个只读页面 ─────────
let statusDialog = null;
async function openStatus() {
  await refreshState();
  const layout = await panelLayout();
  statusDialog = openStatusDialog({ data: state.stat || {}, layout });
}
async function refreshStatusDialog() {
  if (!statusDialog) return;
  if (!document.querySelector('dialog.mvk-dialog[open]')) { statusDialog = null; return; }
  await refreshState();
  statusDialog.update({ data: state.stat || {}, layout: await panelLayout() });
}
async function openViewer() {
  await refreshState();
  const config = settings.effectiveConfig(state.profile) || normalizeConfig({ collections: [] }).config;
  openViewerDialog({ store: readStore(ctx().chatMetadata), config, activeKeys: activeKeysOf(state.stat || {}, config) });
}

// ───────── 控制台 ─────────
const ui = {};
function section(title) {
  const box = el('div', 'mvk-con-sec');
  box.append(el('div', 'mvk-con-h', title));
  return box;
}
function buildConsole() {
  const drawer = el('div', 'inline-drawer mvk-console');
  drawer.id = `${EXTENSION_ID}-console`;
  const head = el('div', 'inline-drawer-toggle inline-drawer-header');
  ui.title = el('b', '', 'MVU 变量库管理');
  head.append(ui.title, el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const body = el('div', 'inline-drawer-content');

  const ver = section(settings.SETTING_NOTES.update.label);
  ui.version = el('div', 'mvk-con-line', '正在检查更新…');
  ui.updateRow = el('div', 'mvk-con-row');
  ui.updateBtn = button('更新', doUpdate);
  ui.updateBtn.hidden = true;
  ui.updateRow.append(button('重新检查', () => checkUpdate(true)), ui.updateBtn);
  ver.append(ui.version, ui.updateRow, el('div', 'mvk-con-note', settings.SETTING_NOTES.update.note));

  const card = section('当前角色卡');
  ui.cardName = el('div', 'mvk-con-line');
  ui.cardInfo = el('div', 'mvk-con-list');
  card.append(ui.cardName, ui.cardInfo, el('div', 'mvk-con-note', settings.SETTING_NOTES.scope.note));

  const panelMeta = settings.SETTING_NOTES.statusPanel;
  const panel = section(panelMeta.label);
  const label = el('label', 'checkbox_label mvk-con-check');
  ui.panelToggle = el('input');
  ui.panelToggle.type = 'checkbox';
  ui.panelToggle.addEventListener('change', onPanelToggle);
  label.append(ui.panelToggle, el('span', '', '在聊天界面的魔法棒菜单里显示「变量面板」入口'));
  ui.panelReason = el('div', 'mvk-con-line');
  ui.panelFloor = el('div', 'mvk-con-note');
  const row = el('div', 'mvk-con-row');
  row.append(button('打开变量面板', openStatus), button('打开存档查看页', openViewer));
  panel.append(label, ui.panelReason, row, ui.panelFloor, el('div', 'mvk-con-note', panelMeta.note));

  const presets = section('自带的变量结构预设');
  presets.append(el('div', 'mvk-con-note', '给没有 MVU 的卡安装预设、撤回、备份还原的界面还没做；下面先列出四套预设是什么。'));
  for (const o of settings.describeSetting('mvuPreset', null).options.filter(x => x.value)) {
    const item = el('details', 'mvk-con-preset');
    item.append(el('summary', '', o.disabled ? `${o.label}（暂时不能装）` : o.label), el('div', 'mvk-con-note', o.note));
    presets.append(item);
  }

  body.append(ver, card, panel, presets);
  drawer.append(head, body);
  return drawer;
}

function renderConsole() {
  if (!ui.cardName) return;
  ui.cardName.textContent = state.card ? `「${state.card.name || '未命名'}」` : '还没有选中角色卡。';
  ui.cardInfo.replaceChildren(...(state.card ? describeInspection(state.inspection) : []).map(t => el('div', 'mvk-con-line', t)));
  const p = state.panel || { enabled: false, reason: '', source: 'default' };
  ui.panelToggle.checked = !!p.enabled;
  ui.panelToggle.disabled = !state.cardId;
  ui.panelReason.textContent = state.cardId ? `${p.source === 'user' ? '' : '默认：'}${p.reason}` : '选中一张角色卡后才能设置。';
  ui.panelFloor.textContent = state.stat ? `当前变量取自第 ${state.floor} 层。` : '这段聊天里还没有 MVU 变量。';
  if (ui.menuItem) ui.menuItem.hidden = !p.enabled;
}

function onPanelToggle() {
  if (!state.cardId) return;
  const all = profiles();
  const value = !!ui.panelToggle.checked;
  let res;
  if (settings.getProfile(all, state.cardId)) res = settings.setSetting(all, state.cardId, 'statusPanel', value, { now: new Date().toISOString() });
  else {
    // 这张卡还没保存过设置：以卡里自带的配置（没有就用空配置）为底，建一份
    const base = (state.profile && state.profile.config) || { collections: [] };
    res = settings.saveProfile(all, state.cardId, { config: { ...base, statusPanel: value }, cardName: state.card ? state.card.name : '', now: new Date().toISOString() });
  }
  if (!res.ok) { toast('error', `没能保存：${(res.errors || []).join('；')}`); }
  else saveSettings();
  refreshAll();
}

// ───────── 更新检查 ─────────
let updater = null;
async function makeUpdater() {
  const extensionName = extensionNameFromUrl(import.meta.url);
  if (!extensionName) return null; // 不在第三方扩展目录里（比如直接拿文件夹调试），没法查
  const base = { fetchFn: (...a) => fetch(...a), getHeaders: () => ctx().getRequestHeaders(), extensionName, currentVersion: state.manifest ? state.manifest.version : '' };
  // 扩展可能装给当前用户，也可能装给所有用户；酒馆没有把这一点放进公开接口，所以两种各问一次，用问得到提交号的那个
  const local = createUpdater({ ...base, global: false });
  const first = await local.checkOnce();
  if (first.commit) return local;
  const global = createUpdater({ ...base, global: true });
  return (await global.checkOnce()).commit ? global : local;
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
  toast(r.ok ? 'success' : 'error', r.message);
}

// ───────── 启动 ─────────
async function refreshAll() {
  try { await refreshState(); } catch (e) { console.error(LOG, e); }
  renderConsole();
}
let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refreshAll().then(refreshStatusDialog); }, 300);
}

function mount() {
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (host && !document.getElementById(`${EXTENSION_ID}-console`)) {
    const drawer = buildConsole();
    host.append(drawer);
    cleanups.push(() => drawer.remove());
  }
  const menu = document.getElementById('extensionsMenu');
  if (menu && !document.getElementById(`${EXTENSION_ID}-menu`)) {
    ui.menuItem = el('div', 'list-group-item flex-container flexGap5 interactable');
    ui.menuItem.id = `${EXTENSION_ID}-menu`;
    ui.menuItem.tabIndex = 0;
    ui.menuItem.hidden = true;
    ui.menuItem.append(el('div', 'fa-solid fa-table-list extensionsMenuExtensionButton'), el('span', '', '变量面板'));
    ui.menuItem.addEventListener('click', () => { openStatus().catch(e => { console.error(LOG, e); toast('error', e.message || String(e)); }); });
    menu.append(ui.menuItem);
    cleanups.push(() => ui.menuItem.remove());
  }
}

/** 卸掉本扩展放进页面的东西（界面、事件监听、定时器） */
export function dispose() {
  clearTimeout(refreshTimer);
  while (cleanups.length) { try { cleanups.pop()(); } catch (e) { console.debug(LOG, e); } }
}

function start() {
  mount();
  const t = ctx().eventTypes || {};
  for (const name of [t.CHAT_CHANGED, t.MESSAGE_RECEIVED, t.MESSAGE_SWIPED, t.MESSAGE_DELETED, t.MESSAGE_EDITED, t.CHARACTER_EDITED, MVU_UPDATE_ENDED]) on(name, scheduleRefresh);
  refreshAll();
  // 更新检查会让酒馆在服务器上联网查一次，可能要等几秒，所以放在后台，不挡界面
  checkUpdate(false).then(r => { if (r && r.status === 'available') toast('info', r.message); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
