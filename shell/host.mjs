// MVU 变量库管理插件 · 外壳的取数部分（v0.4，第一步）
// 把酒馆里的东西（聊天记录、角色、聊天元数据）变成核心和界面要的形状。这里的函数只读传进来的对象、不改它们，
// 也不直接碰酒馆的全局变量，所以可以离线测试。真正和酒馆打交道的代码在根目录的 index.js。
//
// 依据（都只读了源码，未在真实酒馆里验证）：
//   - 酒馆助手 4.13.0（dist/index.js）：楼层变量放在 聊天记录[i].variables[当前 swipe 序号]，MVU 的变量在其中的 stat_data；
//     聊天变量放在 聊天元数据.variables。
//   - SillyTavern 1.18.0（public/scripts/st-context.js）：getContext() 提供 chat、characters、characterId、chatMetadata。

import { MVU_PRESETS } from '../core/mvupreset.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
/** 预设给人看的名字（「简易」显示成「基础」，和安装下拉框一致）；认不出的照原样 */
export const presetLabel = id => (MVU_PRESETS[id] && MVU_PRESETS[id].label) || id;

export const EXTENSION_ID = 'mvu-archive-kit';
/** 仓库（存档、图鉴、备份）在聊天变量里的名字。自动存档打开时，shell/runtime.mjs 算出的结果由 index.js 存到这里。 */
export const STORE_KEY = 'mvk_archive_store';
/** MVU 更新完变量后发出的事件名（酒馆助手 4.13.0 类型声明里的 Mvu.events.VARIABLE_UPDATE_ENDED） */
export const MVU_UPDATE_ENDED = 'mag_variable_update_ended';
/** MVU 解析完更新指令、还没执行时发出的事件名（Mvu.events.COMMAND_PARSED） */
export const MVU_COMMAND_PARSED = 'mag_command_parsed';

/**
 * 取此刻的 MVU 变量：从最后一层往前找，第一个带 stat_data 的楼层就是。
 * @returns {{ floor: number, data: object } | null}  data 是副本，改它不影响聊天记录
 */
export function latestStatData(chat) {
  if (!Array.isArray(chat)) return null;
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    const vars = isObj(m) && Array.isArray(m.variables) ? m.variables[m.swipe_id ?? 0] : null;
    if (isObj(vars) && isObj(vars.stat_data)) return { floor: i, data: clone(vars.stat_data) };
  }
  return null;
}

/** 取某一层存着的 MVU 变量（副本）；那一层没有就返回 null */
export function statAt(chat, floor) {
  const m = Array.isArray(chat) ? chat[floor] : null;
  const vars = isObj(m) && Array.isArray(m.variables) ? m.variables[m.swipe_id ?? 0] : null;
  return isObj(vars) && isObj(vars.stat_data) ? clone(vars.stat_data) : null;
}

/** 读仓库（副本）。没有就返回空仓库的样子，查看页拿到它会显示「还没有存档」。 */
export function readStore(chatMetadata) {
  const vars = isObj(chatMetadata) && isObj(chatMetadata.variables) ? chatMetadata.variables : {};
  let raw = vars[STORE_KEY];
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  return isObj(raw) ? clone(raw) : { version: 2, objects: {}, tracking: {}, backups: [], log: [], dex: {} };
}

/**
 * 酒馆的角色对象 → 核心用的卡片形状 { name, data }；同时给出这张卡的标识（头像文件名）。
 * 没有选中角色、或角色数据还没加载全时返回 null。
 */
export function cardOf(characters, characterId) {
  const idx = characterId === undefined || characterId === null || characterId === '' ? -1 : Number(characterId);
  const c = Array.isArray(characters) && Number.isInteger(idx) && idx >= 0 ? characters[idx] : null;
  if (!isObj(c) || !isObj(c.data)) return null;
  return { id: typeof c.avatar === 'string' ? c.avatar : '', card: { name: String(c.name || c.data.name || ''), data: clone(c.data) } };
}

/** 现在哪些对象还在变量里（只给键名），供查看页标「已读回」。查看页自己不读变量。 */
export function activeKeysOf(stat, config) {
  const out = {};
  for (const c of (isObj(config) && Array.isArray(config.collections) ? config.collections : [])) {
    let cur = stat;
    for (const seg of String(c.path || '').split('.').filter(Boolean)) cur = isObj(cur) ? cur[seg] : undefined;
    out[c.id || c.path] = isObj(cur) ? Object.keys(cur) : [];
  }
  return out;
}

/** 把检查结果说成几句大白话，控制台照着显示 */
export function describeInspection(inspection) {
  if (!inspection) return ['还没有选中角色卡。'];
  const lines = [];
  const preset = inspection.installed && inspection.installed.mvuPreset;
  if (preset) lines.push(`这张卡装了本插件自带的预设「${presetLabel(preset)}」。`);
  else if (inspection.hasMvu) lines.push('这张卡自己带有 MVU 变量结构。要对它做存档管理需要先适配（编号、「活跃」开关、记事这三样）；给原生卡自动适配的功能还没做，现在不会自动存档。');
  else lines.push('这张卡没有 MVU 变量。可以在下面给它的副本装一套本插件自带的预设。');
  if (inspection.installed && !preset) lines.push('这张卡已经装过本插件的组件。');
  const sum = inspection.summary;
  const likely = sum && Array.isArray(sum.findings) ? sum.findings.filter(f => f.confidence === 'high').length : 0;
  if (likely) lines.push(`检查到 ${likely} 处很可能是原卡自带的摘要 / 总结功能。`);
  return lines;
}
