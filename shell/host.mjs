// MVU 变量库管理插件 · 外壳的取数部分（v0.4，第一步）
// 把酒馆里的东西（聊天记录、角色、聊天元数据）变成核心和界面要的形状。这里的函数只读传进来的对象、不改它们，
// 也不直接碰酒馆的全局变量，所以可以离线测试。真正和酒馆打交道的代码在根目录的 index.js。
//
// 依据（都只读了源码，未在真实酒馆里验证）：
//   - 酒馆助手 4.13.0（dist/index.js）：楼层变量放在 聊天记录[i].variables[当前 swipe 序号]，MVU 的变量在其中的 stat_data；
//     聊天变量放在 聊天元数据.variables。
//   - SillyTavern 1.18.0（public/scripts/st-context.js）：getContext() 提供 chat、characters、characterId、chatMetadata。

import { NOTES_ID, presetById } from '../core/mvupreset.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
/** 预设给人看的名字（和安装下拉框一致）。卡里装的是第 27 条拿掉的旧预设时，显示旧名字加「（旧）」；别的认不出的照原样 */
const OLD_PRESET_LABELS = Object.freeze({ 必装: '必装', 战斗向: '战斗向', 生活向: '生活向', 全面向: '全面向', 简易: '基础', 仅记录: '仅记录', 重型: '重型', UniPhone: 'UniPhone 结构', 联动: '重型 + UniPhone 联动', 通用骨架: '通用骨架' });
export const presetLabel = id => presetById(id)?.label || (OLD_PRESET_LABELS[id] ? `${OLD_PRESET_LABELS[id]}（旧）` : id);

export const EXTENSION_ID = 'mvu-archive-kit';
/** 仓库（存档、图鉴、备份）在聊天变量里的名字。自动存档打开时，shell/runtime.mjs 算出的结果由 index.js 存到这里。 */
export const STORE_KEY = 'mvk_archive_store';
/** MVU 更新完变量后发出的事件名（酒馆助手 4.13.0 类型声明里的 Mvu.events.VARIABLE_UPDATE_ENDED） */
export const MVU_UPDATE_ENDED = 'mag_variable_update_ended';
/** MVU 解析完更新指令、还没执行时发出的事件名（Mvu.events.COMMAND_PARSED） */
export const MVU_COMMAND_PARSED = 'mag_command_parsed';

// 补漏和当前镜像只读同一份完整快照。空根是占位，非空根里的空集合则必须保留。
// 写回、比对补记和补写仍按原来的楼层取值，不能跟着只读查询退到上一层。
export const latestStatData = chat => latestStat(chat, false);
export const latestStoredStatData = chat => latestStat(chat, true);

function latestStat(chat, stored) {
  if (!Array.isArray(chat)) return null;
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    if (!isObj(m) || (!stored && m.is_system)) continue;
    const slot = m.swipe_id ?? 0;
    if (!stored && (!Number.isSafeInteger(slot) || slot < 0 ||
        (m.swipe_id == null && (m.variables?.length > 1 || m.swipes?.length > 1)))) return null;
    if (!stored && Array.isArray(m.swipes) && slot >= m.swipes.length) {
      // 生成新候选时可能先指向末尾空槽。此时只能读取前文，不能重用残留变量。
      if (i === chat.length-1 && slot === m.swipes.length && !m.is_user) continue;
      return null;
    }
    const vars = Array.isArray(m.variables) ? m.variables[slot] : null;
    if (!isObj(vars) || !Object.hasOwn(vars,'stat_data')) continue;
    if (!isObj(vars.stat_data)) {
      if (!stored) return null;
      continue;
    }
    if (stored || Object.keys(vars.stat_data).length) return { floor: i, data: clone(vars.stat_data) };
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
export function readStore(chatMetadata, { strict = false } = {}) {
  const vars = isObj(chatMetadata) && isObj(chatMetadata.variables) ? chatMetadata.variables : {};
  let raw = vars[STORE_KEY];
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  if (strict) {
    const invalid = () => { throw Error('存档格式无法识别，已停止写入，请核对聊天备份。'); };
    if (chatMetadata?.variables != null && !isObj(chatMetadata.variables)) invalid();
    if (Object.hasOwn(vars,STORE_KEY)) {
      if (!isObj(raw) || !isObj(raw.objects) || Object.values(raw.objects).some(table => !isObj(table))) invalid();
      if (Object.hasOwn(raw,'version') && ![1,2].includes(raw.version)) {
        throw Error('当前资料库版本不受支持，已停止写入。');
      }
      if (raw.notes != null && (!isObj(raw.notes) || (raw.notes.summaries != null && !Array.isArray(raw.notes.summaries)))) invalid();
    }
  }
  return isObj(raw) ? clone(raw) : { version: 2, objects: {}, tracking: {}, backups: [], log: [], dex: {} };
}

/**
 * 酒馆的角色对象 → 核心用的卡片形状 { name, data }；同时给出这张卡的标识（头像文件名）。
 * 没有选中角色、或角色数据还没加载全时返回 null。
 */
/** 角色卡给人看的写法：名字加头像文件名（同名的卡在确认框里也分得出，第 27a 条） */
export const cardTitle = (name, id) => (id ? `「${name || id}」（${id}）` : `「${name || ''}」`);

/**
 * 第 27a 条：控制台跟着「当前聊天的卡」时，会改卡的操作点下去那一刻再按酒馆此刻的当前卡核对一次。
 * 酒馆切卡时如果弹了窗（「此角色含有内置正则」等），它已经换好了卡，插件却要等窗口关掉才收到「聊天已切换」，
 * 这段时间控制台还停在上一张卡上（12-13 实机因此撤错过一次）。对不上就返回一句说明，调用方不动手、先刷新。
 * @param following 控制台是不是跟着当前聊天的卡（在「看哪张卡」里另选了卡时为 false，不核对）
 */
export function currentCardDrift({ following, viewId, liveId }) {
  if (!following) return '';
  const v = String(viewId || '');
  const l = String(liveId || '');
  if (v === l) return '';
  return `控制台刚才显示的是「${v || '没有选卡'}」，可酒馆现在打开的是「${l || '没有选卡'}」（多半是切卡时酒馆还有弹窗没关，插件还没收到切换）。这次没有动手，已经重新读了一遍，请看清上面写的是哪张卡再点。`;
}

export function cardOf(characters, characterId) {
  const idx = characterId === undefined || characterId === null || characterId === '' ? -1 : Number(characterId);
  const c = Array.isArray(characters) && Number.isInteger(idx) && idx >= 0 ? characters[idx] : null;
  if (!isObj(c) || !isObj(c.data)) return null;
  return { id: typeof c.avatar === 'string' ? c.avatar : '', card: { name: String(c.name || c.data.name || ''), data: clone(c.data) } };
}

/** 只列出当前变量里的键，不推断离场或复归。查看页自己不读变量。 */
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
  if (preset === NOTES_ID) lines.push('这张卡已安装记事四件套。');
  else if (preset) lines.push(`这张卡装了本插件自带的预设「${presetLabel(preset)}」。`);
  else if (inspection.hasMvu) lines.push('这张卡自己带有 MVU 变量结构。要让插件给它存档，先在下面「原生 MVU 卡：适配」里写一份适配配置（让模型写、勾选要保存的对象或手改），存好后自动存档默认打开；要插件的核心记事，选下面的③「用智能助手改成适配的结构」。');
  else lines.push('这张卡没有 MVU 变量。可以在下面给它的副本安装记事四件套。');
  if (inspection.installed && !preset) lines.push('这张卡已经装过本插件的组件。');
  const sum = inspection.summary;
  const likely = sum && Array.isArray(sum.findings) ? sum.findings.filter(f => f.confidence === 'high').length : 0;
  if (likely) lines.push(`检查到 ${likely} 处很可能是原卡自带的摘要 / 总结功能。`);
  return lines;
}

/**
 * 卡注册给酒馆助手的 MVU 变量结构（12-13 第 1 条：新开聊天时表是空的，勾选、让模型写要照结构取字段）。
 * MVU 用 registerVariableSchema(…, { type: 'message' }) 把结构交给酒馆助手，酒馆助手存在它自己的状态库「variable_schemas」里。
 * 酒馆助手没有读的接口，这里从它界面的 Vue 应用找到状态库，只读、不改；拿不到（版本变了、没装）就返回 null，调用方照没有结构处理。
 * 状态库里的对象被 Vue 包了一层代理，Zod 的内部属性读不了，要取原对象（__v_raw）。
 */
export function registeredMvuSchema() {
  try {
    const root = document.getElementById('tavern_helper');
    const app = root && root.__vue_app__;
    const pinia = app && app.config && app.config.globalProperties && app.config.globalProperties.$pinia;
    const store = pinia && pinia._s && typeof pinia._s.get === 'function' ? pinia._s.get('variable_schemas') : null;
    const s = store ? store.message : null;
    if (!s) return null;
    return (s && s.__v_raw) || s;
  } catch { return null; }
}
