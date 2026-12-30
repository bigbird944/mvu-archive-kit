// MVU 变量库管理插件 · UP 附加（第 28 条，规格书 §9.25.24）
// 给 UniPhone（下称 UP）做出来的卡加上插件的核心记事，并让插件给 UP 的对象存档。纯逻辑：读文件、写世界书由外壳做（shell/cardio.mjs）。
//
// 为什么不走普通的「复制一份并安装」：UP 自己复制卡、给副本绑一本「X · UniPhone世界书」，升级时照绑定的那本改它的规则条目；
// 普通安装会再复制一份、换绑插件自己的世界书，UP 就找不到它的书了。所以 UP 附加装在 UP 做的副本上（原地），
// 只往 UP 那本世界书里加几条带插件标记的条目，不换绑、不删书；撤回时只去掉带标记的条目和卡里的一条记录。
// 不加变量结构脚本：卡里有注册结构的脚本时，UP 升级会停用它自己的结构（UP v1.2.5 hasOrigEnabledSchemaScript）。
// UP 的结构都是 looseObject，多出来的「记事」等根照样留着，只是插件加的这几块没有类型校验。

import { parseKitEntries } from './kitentry.mjs';
import { bookEntry } from './mvupreset.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');

/** UP 写在卡里的记录（data.extensions 下） */
export const UP_META = 'tw_uniphone_suite';
/** UP 附加写在卡里的记录（data.extensions 下）；和普通安装的 mvk_archive 分开，普通安装的流程不会把它当成插件副本 */
export const ADDON_KEY = 'mvk_up_addon';
export const UP_ADDON_VERSION = '0.1.0';
export const UP_DIR = '预设/UP附加';
const RECORD_RULES = '预设/共用/记事规则.md';
const RECORD_MARK = '{{记事规则}}';
/** 附带通用规则时带哪几条玩法（升级要经验栏、生理变化 UP 有自己的一套，不带） */
export const UP_PLAY = Object.freeze(['检定', '技能成长', '战斗回合', '受伤与消耗']);

export const upRulesName = part => `[mvu_update][存档插件]变量更新规则·${part === 'ext' ? 'UP扩展' : 'UP附加'}`;
export const upKitName = part => `[mvu_kit][存档插件]${part === 'ext' ? 'UP扩展' : 'UP附加'}`;
export const upPlayName = id => `[mvu_plot][存档插件]通用规则·${id}`;
export const UP_INIT_NAME = '[InitVar][存档插件]初始变量';

/**
 * 看一张卡是不是 UP 做的、能不能装 UP 附加。
 * @returns {{ isUp, ok, reasons: string[], warnings: string[], world: string, modules: object, installed: object|null }}
 */
export function inspectUp(card) {
  const ext = (card && card.data && isObj(card.data.extensions)) ? card.data.extensions : {};
  const sm = isObj(ext[UP_META]) ? ext[UP_META] : null;
  const out = { isUp: !!sm, ok: false, reasons: [], warnings: [], world: '', modules: {}, installed: isObj(ext[ADDON_KEY]) && ext[ADDON_KEY].installed === true ? ext[ADDON_KEY] : null };
  if (!sm) { out.reasons.push('这张卡不是 UniPhone 做的（卡里没有 UniPhone 的记录）'); return out; }
  out.modules = isObj(sm.modules) ? { ...sm.modules } : {};
  out.world = str(sm.linkedWorldbook);
  if (!str(sm.duplicatedFrom)) out.reasons.push('这是 UniPhone 的原卡，不是它复制出来的副本。请先用 UniPhone 给它做一份副本，再在副本上装');
  if (sm.worldbookMode && sm.worldbookMode !== 'linked') out.reasons.push(`这张副本的 UniPhone 世界书是「${sm.worldbookMode === 'embedded' ? '写在卡里' : sm.worldbookMode}」的方式，UP 附加暂时只支持「绑定独立世界书」的方式`);
  else if (!out.world) out.reasons.push('UniPhone 没有记下这张副本绑的世界书');
  else if (str(ext.world) !== out.world) out.reasons.push(`这张卡现在绑的世界书（${str(ext.world) || '没有'}）不是 UniPhone 记下的那本（${out.world}），先在 UniPhone 里重新同步一次`);
  if (isObj(ext.mvk_archive)) out.reasons.push('这张卡上已经用普通方式装过插件的预设，不能再装 UP 附加');
  if (out.modules.memory) out.warnings.push('UniPhone 的「近期事件（记忆）」模块开着：它和插件的摘要、总结记的是同一类东西，两边都开会重复记、多花提示词。建议在 UniPhone 设置里关掉它（关掉后 UniPhone 的论坛等功能拿不到近期事件，会照常运行）');
  out.ok = out.reasons.length === 0;
  return out;
}

/** 读 UP 附加要用的文件（readFile：插件里的相对路径 → 文字，可以是异步的） */
export async function readUpAddonFiles(readFile, { extras = false, withRules = false } = {}) {
  const out = {
    recordRules: await readFile(RECORD_RULES),
    base: { kit: await readFile(`${UP_DIR}/适配.yaml`), rules: await readFile(`${UP_DIR}/规则.md`), initVar: await readFile(`${UP_DIR}/初始变量.json`) },
  };
  if (extras) out.ext = { kit: await readFile(`${UP_DIR}/扩展/适配.yaml`), rules: await readFile(`${UP_DIR}/扩展/规则.md`), initVar: await readFile(`${UP_DIR}/扩展/初始变量.json`) };
  if (extras && withRules) {
    out.play = [];
    for (const id of UP_PLAY) out.play.push({ id, text: await readFile(`${UP_DIR}/扩展/玩法/${id}.md`) });
  }
  return out;
}

const nl = t => String(t).replace(/\r\n/g, '\n').trimEnd();
// UP 的输出格式是 JSONPatch，新建写 add（不是 insert）
const toAdd = t => t.replace(/"op":\s*"insert"/g, '"op": "add"').replace(/(^|[^a-zA-Z])insert (?=\/)/g, '$1add ');

/**
 * 组出要加进 UP 世界书的条目（卡内条目的样子，外壳再换成世界书条目）。
 * @returns {{ entries: object[], adapter: object|null, initVar: object, extras: boolean, withRules: boolean }}
 */
export function buildUpAddon(files, { extras = false, withRules = false, parseYaml = null } = {}) {
  if (!isObj(files) || !isObj(files.base)) throw new Error('缺少 UP 附加的文件');
  const parts = [['base', files.base]];
  if (extras) {
    if (!isObj(files.ext)) throw new Error('缺少 UP 附加扩展的文件');
    parts.push(['ext', files.ext]);
  }
  const record = nl(str(files.recordRules));
  if (!record) throw new Error('缺少记事规则');
  const initVar = {};
  for (const [id, p] of parts) {
    for (const k of ['kit', 'rules', 'initVar']) if (typeof p[k] !== 'string' || !p[k].trim()) throw new Error(`UP 附加${id === 'ext' ? '扩展' : ''}缺少文件（${k}）`);
    let v;
    try { v = JSON.parse(p.initVar); } catch (e) { throw new Error(`UP 附加${id === 'ext' ? '扩展' : ''}的初始变量不是合法的 JSON：${e.message}`); }
    for (const [key, val] of Object.entries(v)) {
      if (key in initVar) throw new Error(`UP 附加的初始变量「${key}」重复了`);
      initVar[key] = val;
    }
  }
  let adapter = null;
  if (typeof parseYaml === 'function') {
    const r = parseKitEntries({ entries: parts.map(([id, p]) => ({ comment: upKitName(id), content: p.kit, disable: true })), parse: parseYaml, variables: null });
    if (r.errors.length || r.warnings.length || !r.config) throw new Error(`UP 附加的作者参数有问题：${[...r.errors, ...r.warnings].join('；')}`);
    adapter = r.config;
  }
  const entries = [
    bookEntry({ comment: UP_INIT_NAME, content: JSON.stringify(initVar, null, 2), depth: 0, order: 9999, enabled: false }),
    ...parts.map(([id, p], i) => bookEntry({ comment: upRulesName(id), content: toAdd(nl(p.rules).split(RECORD_MARK).join(record)), depth: 1, order: 9980 + i })),
    ...parts.map(([id, p], i) => bookEntry({ comment: upKitName(id), content: nl(p.kit), depth: 0, order: 9960 + i, enabled: false, constant: false })),
  ];
  const play = extras && withRules ? (Array.isArray(files.play) ? files.play : []) : [];
  if (extras && withRules && play.length !== UP_PLAY.length) throw new Error('缺少通用规则的玩法文件');
  play.forEach((p, i) => {
    if (typeof p.text !== 'string' || !p.text.trim()) throw new Error(`缺少通用规则「${p.id}」`);
    entries.push(bookEntry({ comment: upPlayName(p.id), content: nl(p.text), depth: 1, order: 9970 + i }));
  });
  return { entries, adapter, initVar, extras: !!extras, withRules: play.length > 0 };
}
