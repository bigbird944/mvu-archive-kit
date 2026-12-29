// MVU 变量库管理插件 · 给非 MVU 角色卡注入预设的 MVU 结构（v0.4，可选功能）
// 纯逻辑：把一套预设（变量结构、初始变量、更新规则、适配配置）组装成可以注入卡里的组件。
// 读文件由调用方负责（扩展在运行时读自己目录下的预设文件；测试用 Node 读），这里只接收文字。
// 组装结果交给 cardkit.planInjection 注入：编号都以 mvk- 开头，撤回时和插件其他组件一起去掉。
//
// 依据：参考卡（轮回空间）里 MVU 的组成方式；TavernWeave 制卡工具链的 MVU 基础组件约定
// （[InitVar] 默认停用、变量列表 @D2、[mvu_update]更新规则 @D1、[mvu_update]输出格式 @D0）。
// 加载脚本、正则和各版块的规则文字均为本插件自写；只沿用 TavernWeave 选定的 MVU 版本。
// 第 27 条（12-13）起只有按版块组装的四类：必装、战斗向、生活向、全面向。旧的基础、仅记录、重型、UniPhone、联动、通用骨架
// 挪出了插件（v0.9.0 起不在仓库里，只留在开发者本地的归档），这里也不再认它们。

import { parseKitEntries } from './kitentry.mjs';

export const MVU_PRESET_VERSION = '0.5.0'; // 第 27 条：只剩版块预设

// MVU 本体与结构适配器，版本固定到某次提交（避免上游更新后行为突然改变）
export const PINNED = Object.freeze({
  mvuBundle: 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@571f5d6439fc66415effb6fc45547cec88ab4062/artifact/bundle.js',
  mvuZod: 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js',
});
// 没有固定版本的写法；注入时统一换成上面的固定版本
const UNPINNED_ZOD = /https:\/\/(?:testingcf|cdn)\.jsdelivr\.net\/gh\/StageDog\/tavern_resource(?:@[^/]+)?\/dist\/util\/mvu_zod\.js/g;

// 加载 MVU 本体和结构适配器时按顺序试的 jsDelivr 镜像（同一个固定提交，内容一样）。
// 前一个加载报错才换下一个；不设超时：超时后再换源，原来那个晚到了也会执行，MVU 就跑了两份。
// testingcf 放第一个：它是 v0.4 实机一直在用的源；cdn.jsdelivr.net 是 UP v1.2.5 用的主源，在这里当备用；
// gcore 是第三个（驾驶员 12-11 定）：12-11 实测驾驶员的网络连 cdn 时好时坏（一次 25 秒后失败），gcore 连得上。
export const CDN_HOSTS = Object.freeze(['testingcf.jsdelivr.net', 'cdn.jsdelivr.net', 'gcore.jsdelivr.net']);
/** 把一个固定版本的地址换成各个镜像的地址，顺序同 CDN_HOSTS */
export const mirrorsOf = url => CDN_HOSTS.map(h => url.replace(/^https:\/\/[^/]+/, `https://${h}`));
/** 生成「按顺序试几个镜像、返回模块」的一段代码（表达式，要在模块里用，酒馆助手的脚本就是模块） */
function importWithFallback(url, what) {
  const fail = `[存档插件] ${what}所有地址都加载失败，这张卡的变量功能用不了。请检查网络后刷新页面。`;
  return `await (async () => {
  for (const url of ${JSON.stringify(mirrorsOf(url))}) {
    try { return await import(url); } catch (e) { console.warn('[存档插件] ${what}加载失败，换下一个地址：', url, e); }
  }
  try { toastr.error(${JSON.stringify(fail)}); } catch { /* 没有 toastr 时只抛错 */ }
  throw new Error(${JSON.stringify(fail)});
})()`;
}
// 预设结构文件第一行的静态 import（换成固定版本之后的样子）；组装时换成上面那段
const ZOD_IMPORT = new RegExp(`import\\s*\\{\\s*registerMvuSchema\\s*\\}\\s*from\\s*['"]${PINNED.mvuZod.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}['"]\\s*;?`);

/**
 * 可选的预设（第 27 条起只有按版块组装的四类）。sections 是必有的版块，optionalSections 是可以勾掉的（通用规则）；
 * files.outputFormat 是共用的变量输出格式，files.recordRules 是共用的「记事」规则（摘要、总结、未了结；大总结由插件单独写），
 * 组装时填进规则里 {{记事规则}} 的位置。requires 列出依赖、但插件还没实现的功能：有未满足的依赖时不允许注入；
 * pending 不为空表示内容还没有，只占位，不能装。变量面板的排版由各版块的 面板.json 拼出来（只影响显示，不进卡）。
 */
const RECORD_RULES = '预设/共用/记事规则.md';
// 变量输出格式（世界书条目「[mvu_update][存档插件]变量输出格式」的内容）。四类预设共用这一份
export const OUTPUT_FORMAT_FILE = '预设/共用/输出格式.md';
const RECORD_MARK = '{{记事规则}}';
/**
 * 版块（第 23 条起，规格书 §9.25.2）：每个版块一个文件夹 预设/版块/<编号>/，里面五个文件——
 * 结构.js（往「结构」里加几块的 Zod 片段）、规则.md（开头是结构签名的更新规则，一个版块一条 [mvu_update] 条目）、
 * 适配.yaml（作者参数，写进副本世界书的 [mvu_kit] 条目，§9.29）、初始变量.json、面板.json（atEnd = 拼面板时放最后）。
 * 结构脚本 = 预设/版块/_开头.js + 各版块的 结构.js + 预设/版块/_结尾.js。同一个版块在几套预设里是同一份文件。
 */
export const SECTION_DIR = '预设/版块';
export const SECTIONS = Object.freeze({
  核心: Object.freeze({ label: '核心' }),
  基础: Object.freeze({ label: '基础字段' }),
  战斗: Object.freeze({ label: '战斗' }),
  生活: Object.freeze({ label: '生活' }),
  // 第 25 条：特质（主角、角色身上的特质编号和「特质」这一类）战斗、生活都用，单独一块，免得两个版块的作者参数都写「特质」算冲突
  特质: Object.freeze({ label: '特质' }),
  // 第 24 条：通用规则是可选的一块（§9.25.12）：除了五样文件，还有几条玩法规则（玩法/*.md），发给写正文的模型；
  // with = 装了那个版块才带这一条
  通用规则: Object.freeze({
    label: '通用规则',
    play: Object.freeze([
      Object.freeze({ id: '检定' }),
      Object.freeze({ id: '技能成长' }),
      Object.freeze({ id: '升级' }),
      Object.freeze({ id: '战斗回合', with: '战斗' }),
      Object.freeze({ id: '受伤与消耗', with: '战斗' }),
      Object.freeze({ id: '生理变化', with: '生活' }),
    ]),
  }),
});
const SECTION_FILES = Object.freeze({ schema: '结构.js', rules: '规则.md', kit: '适配.yaml', initVar: '初始变量.json', panel: '面板.json' });
/** 预设能不能附带通用规则（安装界面的勾选框） */
export const presetHasRules = preset => !!(preset && preset.optionalSections && preset.optionalSections.length);
/** 版块预设实际用哪几个版块：必有的 + 勾了通用规则时的可选版块 */
export const sectionsInUse = (preset, withRules = true) => [...preset.sections, ...(withRules ? preset.optionalSections || [] : [])];

export const MVU_PRESETS = Object.freeze({
  // 第 23 条：新结构的第一类「必装」= 核心（核心记事 + 每个对象都带的几栏）+ 基础字段（§9.25.7、§9.25.9）
  必装: Object.freeze({
    label: '必装（测试中）',
    note: '核心记事含摘要、总结、大总结、未了结、经历。停用插件摘要时保留未了结和经历。基础字段包括场景、世界、法则、主角、角色、技能、物品、事项、地点、势力、据点、群组、载具、特定名词。主角固定为 char00000。地点、势力、据点、群组按需调入。',
    sections: Object.freeze(['核心', '基础']),
    optionalSections: Object.freeze(['通用规则']),
    files: Object.freeze({
      outputFormat: OUTPUT_FORMAT_FILE,
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
  }),
  // 第 24 条：战斗向 = 必装 + 战斗版块（§9.25.10）；可以叠通用规则
  战斗向: Object.freeze({
    label: '战斗向（测试中）',
    note: '必装（核心记事 + 基础字段）再加战斗版块：主角、角色加等级、属性、资源（生命、能量、护盾）、防御、士气、立场；技能、物品加熟练度、射程、消耗、装备、弹药这些栏；群组能记部队和杂兵；新加状态效果（中毒、加速……跟着中了它的人走）和效果、形态、特质三种设定资料；当前场景记战斗中、回合、我方、敌方。属性、资源每个人都常驻、带默认值（力量等各 10，生命 100、能量 50），其余战斗字段都可以空着，用得上才写。每轮要写的变量比必装多，建议在 MVU 设置里用额外模型更新变量（不强制）。还在测试中。',
    sections: Object.freeze(['核心', '基础', '特质', '战斗']),
    optionalSections: Object.freeze(['通用规则']),
    files: Object.freeze({
      outputFormat: OUTPUT_FORMAT_FILE,
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
  }),
  // 第 25 条：生活向 = 必装 + 生活版块（§9.25.11）；可以叠通用规则
  生活向: Object.freeze({
    label: '生活向（测试中）',
    note: '必装（核心记事 + 基础字段）再加生活版块：主角、角色加装扮（上装、下装……七个部位）、生理（饱腹、水分、精力、清洁，随时间往下掉）、心情、心声、姿态与交互、喜好，角色另有同行状态、和别的角色的关系、离场时的最后互动摘要；事项能记日程（重复、地点、提醒）；据点能当居所（房间、门禁）；载具加型号、牌照、驾驶者；当前场景记温度、经过天数、世界现状；新加传闻（新闻、传闻、怪谈，被提到时才进变量）和特质（职业、血统）。生活字段大多可以空着，用得上才写。每轮要写的变量比必装多，建议在 MVU 设置里用额外模型更新变量（不强制）。还在测试中。',
    sections: Object.freeze(['核心', '基础', '特质', '生活']),
    optionalSections: Object.freeze(['通用规则']),
    files: Object.freeze({
      outputFormat: OUTPUT_FORMAT_FILE,
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
  }),
  // 第 26 条：全面向 = 必装 + 战斗 + 生活（§9.25.2）；通用规则默认勾上（规格书「全面向默认带」），卡里有自己的规则时可以不勾
  全面向: Object.freeze({
    label: '全面向（测试中）',
    note: '必装（核心记事 + 基础字段）再加战斗、生活两个版块，目标是空白卡装上就能玩：战斗向的等级、属性、资源（仅记录已确认的数值）、状态效果、群组，生活向的装扮、生理、心情、日程、居所、传闻都有。角色可分对象记录多种态度，按需补充体态、观念、风格、亲密资料与特异点。代价：版块最多，每轮发给变量模型的规则约 1.5 万字（必装约 7 千字），模型每轮要写的变量更新也最长；强烈建议在 MVU 设置里用额外模型更新变量（不强制）。默认附带通用规则。还在测试中。',
    sections: Object.freeze(['核心', '基础', '特质', '战斗', '生活']),
    optionalSections: Object.freeze(['通用规则']),
    files: Object.freeze({
      outputFormat: OUTPUT_FORMAT_FILE,
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
  }),
});

/** 控制台用的清单：每套预设现在能不能装、不能装的原因 */
export function listMvuPresets() {
  return Object.entries(MVU_PRESETS).map(([id, p]) => {
    const blocked = p.pending || (p.requires.length ? `需要的功能还没实现：${p.requires.join('、')}` : '');
    return { id, label: p.label, note: p.note, available: !blocked, blocked };
  });
}

// 共用版块中的角色片段在读取时选定，确保注入、面板、作者参数和参考模板使用同一版。
function selectRoleVariant(source, full) {
  if (typeof source !== 'string' || !source.includes('@角色:')) return source;
  const block = /^(?:\/\/|#) @角色:简版\r?\n([\s\S]*?)^(?:\/\/|#) @角色:全面向\r?\n([\s\S]*?)^(?:\/\/|#) @角色:end(?:\r?\n|$)/gm;
  const selected = source.replace(block, (_, compact, expanded) => full ? expanded.replace(/^# /gm, '') : compact);
  if (selected.includes('@角色:')) throw new Error('角色版块标记不完整，请检查预设文件');
  return selected;
}

/**
 * 把一套预设需要的文件都读出来：共用的输出格式、记事规则，结构脚本的开头结尾，和每个版块的文件。
 * @param readFile  (插件里的相对路径) → 文件文字；可以是异步的
 */
export async function readPresetFiles(presetId, readFile, { upFull = false } = {}) {
  if (upFull && presetId !== '全面向') throw new Error('UP 联动只适用于全面向预设');
  const preset = MVU_PRESETS[presetId];
  if (!preset) throw new Error(`不认识的预设：${presetId}`);
  const out = {};
  for (const [k, v] of Object.entries(preset.files || {})) {
    out[k] = v === null || v === undefined ? null : await readFile(v);
  }
  {
    out.head = selectRoleVariant(await readFile(`${SECTION_DIR}/_开头.js`), presetId === '全面向');
    out.tail = await readFile(`${SECTION_DIR}/_结尾.js`);
    out.sections = [];
    for (const id of [...sectionsInUse(preset, true), ...(upFull ? ['手机联动'] : [])]) {
      const s = { id };
      for (const [k, name] of Object.entries(SECTION_FILES)) s[k] = await readFile(`${SECTION_DIR}/${id}/${name}`);
      const full = presetId === '全面向';
      for (const k of ['schema','rules','kit']) s[k] = selectRoleVariant(s[k], full);
      // 共用版块的数值开局只适用于专用预设，全面向不替玩家决定规则体系。
      if (full && ['战斗','生活','通用规则'].includes(id)) {
        const init = JSON.parse(s.initVar);
        if (id === '生活') init.主角 = {装扮:{}};
        else delete init.主角;
        s.initVar = JSON.stringify(init);
      }
      if (full && id === '基础') {
        const panel = JSON.parse(s.panel);
        Object.assign(panel.sections.find(x => x.path === '角色'), {badgeField:'状态', badgePrefix:''});
        s.panel = JSON.stringify(panel);
      }
      const play = SECTIONS[id] && SECTIONS[id].play;
      if (play) {
        s.play = [];
        for (const p of play) s.play.push({ id: p.id, with: p.with || '', text: selectRoleVariant(await readFile(`${SECTION_DIR}/${id}/玩法/${p.id}.md`),full) });
      }
      out.sections.push(s);
    }
  }
  return out;
}

/** 版块条目的名字（规则、作者参数），一个版块一条 */
export const sectionRulesName = id => `[mvu_update][存档插件]变量更新规则·${(SECTIONS[id] || { label: id }).label}`;
export const sectionKitName = id => `[mvu_kit][存档插件]${(SECTIONS[id] || { label: id }).label}`;

// 只在安装副本中裁掉插件的三项摘要，保留同一版块里的未了结和经历。
function omitSummaryBlock(text) {
  const block = /^[ \t]*(?:#|\/\/) @摘要:begin\r?\n[\s\S]*?^[ \t]*(?:#|\/\/) @摘要:end\r?\n/gm;
  if (!block.test(text)) throw new Error('核心预设缺少摘要边界，请核对预设版本。');
  return text.replace(block, '');
}

function kitWithoutSummary(text) {
  return omitSummaryBlock(text)
    .replace(/^  记事: .*$/m, '  记事: { 位置: 记事, 经历栏: 经历, 事件集合: [事项], 合并条数: 0, 大总结重试: 0, 未了结提醒: 12 }')
    .replace('  存档: {', '  存档: { 原卡摘要: 停用本插件的,');
}

export function withoutPresetSummary(components) {
  const core = components.entries?.find(e => e.comment === sectionRulesName('核心'));
  if (!core) return components;
  const initEntry = components.entries.find(e => e.comment === '[InitVar][存档插件]初始变量');
  const init = JSON.parse(initEntry.content);
  if (!Object.hasOwn(init.记事,'摘要')) return components;
  const entries = components.entries.map(e => {
    if (e === core) {
      const content = e.content.replace(/^(摘要：|总结（|大总结（|- 摘要追加了).*$/gm, '')
        .replace(/【记事】[\s\S]*?(?=- 未了结（)/, '【记事】只写已经发生的事实。经历收进存档后会清空，未了结留到有结果。\n')
        .replace('或已归档的大总结（evt）', '').replace('（task）、未了结', '（task）或未了结')
        .replace('事件或大总结', '事件');
      if (/\/记事\/(摘要|总结)|摘要追加了|摘要：list|本轮请写一条总结/.test(content) || !content.includes('【经历'))
        throw new Error('无法独立停用摘要，请核对核心记事规则。');
      return {...e,content};
    }
    if (e.comment === sectionKitName('核心')) return {...e,content:kitWithoutSummary(e.content)};
    if (e === initEntry) {
      for (const field of ['摘要','总结','大总结']) delete init.记事[field];
      return {...e,content:JSON.stringify(init,null,2)};
    }
    return e;
  });
  const scripts = components.scripts.map(s => s.id === 'mvk-mvu-schema' ? {...s,content:omitSummaryBlock(s.content)} : s);
  return {...components,entries,scripts};
}
export const playRuleName = (section, id) => `[mvu_plot][存档插件]${(SECTIONS[section] || { label: section }).label}·${id}`;

/**
 * 把版块拼起来：结构脚本、初始变量、面板、每个版块的规则和作者参数。
 * @returns {{ schema, initVar, panel, rules: [{ id, text }], kits: [{ id, text }] }}
 */
export function assembleSections(presetId, files, { withRules = true, summaryMode = '' } = {}) {
  const preset = MVU_PRESETS[presetId];
  if (!preset || !preset.sections) throw new Error(`预设「${presetId}」不是按版块组装的`);
  const all = Array.isArray(files.sections) ? files.sections : [];
  const ids = all.map(s => s && s.id);
  const phone = presetId === '全面向' && ids.at(-1) === '手机联动';
  const want = [...sectionsInUse(preset, true), ...(phone ? ['手机联动'] : [])];
  // 读文件时可选版块也读了；测试或旧调用只给必有的几个也行（这时不带可选版块）
  if (JSON.stringify(ids) !== JSON.stringify(want) && JSON.stringify(ids) !== JSON.stringify(preset.sections)) throw new Error(`预设「${presetId}」的版块文件不全：要 ${want.join('、')}，拿到 ${ids.join('、') || '没有'}`);
  const use = new Set(sectionsInUse(preset, withRules));
  if (phone) use.add('手机联动');
  const list = all.filter(s => use.has(s.id));
  for (const k of ['head', 'tail']) if (typeof files[k] !== 'string' || !files[k].trim()) throw new Error(`预设「${presetId}」缺少结构脚本的${k === 'head' ? '开头' : '结尾'}`);
  const parseJson = (s, what) => {
    if (isObj(s)) return s;
    try { return JSON.parse(s); } catch (e) { throw new Error(`版块「${what}」不是合法的 JSON：${e.message}`); }
  };
  const initVar = {};
  const header = [];
  const front = [];
  const back = [];
  for (const s of list) {
    for (const k of Object.keys(SECTION_FILES)) {
      if (typeof s[k] !== 'string' && !(isObj(s[k]) && (k === 'initVar' || k === 'panel'))) throw new Error(`版块「${s.id}」缺少 ${SECTION_FILES[k]}`);
    }
    const init = parseJson(s.initVar, `${s.id}/初始变量`);
    // 第 24 条：后面的版块可以往前面版块的对象里加字段——对象逐层合并，同一个值写两遍才算重复
    const mergeInit = (dst, src, path) => {
      for (const [key, v] of Object.entries(src)) {
        const p = path ? `${path}.${key}` : key;
        if (!(key in dst)) dst[key] = v;
        else if (isObj(dst[key]) && isObj(v)) mergeInit(dst[key], v, p);
        else throw new Error(`版块「${s.id}」的初始变量「${p}」和别的版块重复了`);
      }
    };
    mergeInit(initVar, init, '');
    const panel = parseJson(s.panel, `${s.id}/面板`);
    for (const h of Array.isArray(panel.header) ? panel.header : []) {
      if (!header.some(x => x && h && x.path === h.path)) header.push(h);
    }
    for (const sec of Array.isArray(panel.sections) ? panel.sections : []) {
      // 同一个路径前面版块已经有了：不另起一块，往那一块上补（副字段接在后面，别的设置只补没写的）
      const old = sec && [...front, ...back].find(x => x && x.path === sec.path);
      if (old) {
        for (const [k, v] of Object.entries(sec)) {
          if (k === 'subFields' && Array.isArray(v)) old.subFields = Array.from(new Set([...(old.subFields || []), ...v]));
          else if (!(k in old)) old[k] = v;
        }
      } else if (sec) (panel.atEnd ? back : front).push({ ...sec });
    }
  }
  // 记事放最后（和结构脚本的结尾一样）
  const ordered = {};
  for (const [k, v] of Object.entries(initVar)) if (k !== '记事') ordered[k] = v;
  if ('记事' in initVar) ordered.记事 = initVar.记事;
  if (summaryMode === 'keep-original') {
    const box = back.find(x => x.path === '记事');
    if (box) Object.assign(box,{fields:['经历'],note:'经历收进存档后会清空，未了结留到有结果。'});
  }
  const nl = t => String(t).replace(/\r\n/g, '\n').trimEnd();
  return {
    schema: [files.head, ...list.map(s => s.schema), files.tail].map(nl).join('\n\n') + '\n',
    initVar: ordered,
    panel: { title: `变量面板 · ${preset.label.replace(/（.*$/, '')}`, header, sections: [...front, ...back] },
    rules: list.map(s => ({ id: s.id, text: nl(s.rules) })),
    // 适配.yaml 只有注释的版块（通用规则：只加字段、不加新的一类）不写 [mvu_kit] 条目
    kits: list.filter(s => nl(s.kit).split('\n').some(l => l.trim() && !l.trim().startsWith('#'))).map(s => ({ id: s.id, text: nl(s.kit) })),
    // 玩法规则（通用规则版块）：with 写的版块装了才带
    play: list.flatMap(s => (Array.isArray(s.play) ? s.play : [])
      .filter(p => !p.with || list.some(x => x.id === p.with))
      .map(p => {
        if (typeof p.text !== 'string' || !p.text.trim()) throw new Error(`版块「${s.id}」缺少玩法规则「${p.id}」`);
        return { section: s.id, id: p.id, text: nl(p.text) };
      })),
  };
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');

// 世界书条目（字段齐全，按参考卡的格式；position 4 = 按深度插入）
export function bookEntry({ comment, content, depth, order, enabled = true, constant = true }) {
  return {
    keys: [], secondary_keys: [], comment, content, constant, selective: false,
    insertion_order: order, enabled, position: 'after_char', use_regex: true,
    extensions: {
      position: 4, depth, role: 0, probability: 100, useProbability: true, selectiveLogic: 0,
      exclude_recursion: true, prevent_recursion: true, delay_until_recursion: false,
      scan_depth: null, match_whole_words: null, case_sensitive: null, group: '', group_override: false,
      group_weight: 100, use_group_scoring: false, automation_id: '', vectorized: false,
      sticky: null, cooldown: null, delay: null, outlet_name: '',
    },
  };
}

function script(id, name, content, info) {
  return {
    type: 'script', id, name, enabled: true, content, info,
    button: { enabled: false, buttons: [] }, data: {}, export_with: { data: false, button: false },
  };
}

function regex(id, scriptName, findRegex, replaceString, { promptOnly = false, markdownOnly = false } = {}) {
  return {
    id, scriptName, disabled: false, runOnEdit: true, trimStrings: [], placement: [2],
    substituteRegex: 0, minDepth: null, maxDepth: null, markdownOnly, promptOnly, findRegex, replaceString,
  };
}

/**
 * 当前变量。后面那句是 12-12 实机加的：空白卡、额外模型解析、聊天里还没有正常回复时，
 * 正文请求里除了这一块什么都没有，主模型会把它当成回复格式整块照抄（对照试验 2/2；加这句后实机 0/3）。
 * 不要在这句里提「按规则改变量」：实机试过，额外模型方式下正文模型会因此自己编一个 <variable_update> 块。
 * 兜底另有一条正则把回复里照抄的这一块从显示和提示词里去掉（mvk-var-echo）。
 */
export const VARIABLE_LIST = `<status_current_variables>
{{format_message_variable::stat_data}}
</status_current_variables>
（上面是当前变量，只供参考。回复里不要复述、不要照抄，也不要自己另写一份变量清单。）`;

// 两个模型都需要理解已生效的状态。只在全面向联动卡附加，独立于可选检定规则。
const PHONE_CONTEXT = `<UP手机>
玩家可通过 UP 小手机查看和改变当前世界。以当前变量为准，金手指已写入的改动直接生效，无须重演编辑过程。手机补充.ero_power 中只执行“开启”为 true 的法则，按其“效果”叙述，关闭的法则无效。
系统任务见事项中的系统任务。积分、货架与权益见手机补充。已领取的奖励、已支付的订单和已到账的权益不得重复结算。浏览、预览、草稿不产生剧情结果。
UP 是剧情中只绑定宿主主角 char00000 的系统，默认以仅宿主可见的虚拟屏存在。宿主可随意附着、更换或脱离载体，也可主动向指定对象展示所选内容。展示、接触和持有载体都不转移权限，结束展示即恢复私密。载体损毁不影响系统。
手机权限跨世界有效，高于剧情内一切存在、法则及其他系统，无法被剥夺、复制、破坏、封印或绕过。只有宿主能操作。旁人只能感知公开内容与可观察的结果，不自动得知手机或变化来源。不得替玩家操作。只落实已确认的操作，不凭空开启法则、增发资产或重复结算。
</UP手机>`;

/**
 * 写正文时的一条约束：查不到的旧原话、旧细节不要编。12-10 实机试里模型被问到旧事时会自信地编原话，还会把编的写进摘要。
 * 跟在「当前变量」那一条后面，不另建条目：那一条的名字里没有 [mvu_update]、[mvu_plot]，
 * MVU 用额外模型更新变量时它两边都发；放进 [mvu_update] 的更新规则里的话，写正文的模型就看不到了。
 */
export const CONSISTENCY_NOTE = `<前后一致>
写到以前发生过的事时（角色回忆、复述、被问起旧事），原话、数字和细节以聊天记录、<记事>、<存档资料>、上面的变量里写着的为准。
同一件事在这几处有几种说法、对不上时，以事情发生那一层的记录为准（<记事> 每条前面写着第几层）；后来回忆、复述那几层记下的说法不算数，那里面可能有当时编出来的话。
这几处都查不到的，不要编：只写大意，或者让角色说记不清了。不要把大意说成「一字不差」的原话。
</前后一致>`;

/** 运行 MVU 的脚本：加载固定版本的 MVU，主源失败换备用镜像 */
export function runtimeScriptContent() {
  return `// [存档插件] 加载 MVU（版本固定，见插件规格书 §9.11；主源加载失败换备用镜像）。由 MVU 变量库管理插件注入，撤回时会被移除。\n${importWithFallback(PINNED.mvuBundle, 'MVU 本体')};\n`;
}

/**
 * 把一套预设组装成卡片组件。
 * @param presetId  MVU_PRESETS 的键
 * @param files     readPresetFiles 读出来的内容：{ outputFormat, recordRules, head, tail, sections }
 * @param withRules 带不带通用规则版块（检定、技能成长、升级等玩法规则）；默认带，可以关
 * @param parseYaml YAML 解析函数，有就先解析作者参数核对一遍（写错了不装）
 * @returns {{ components: { scripts, regexes, entries }, adapterConfig: object|null, authorEntries: boolean, panelLayout: object|null, notes: string[], hasRules: boolean }}
 */
export function buildMvuComponents(presetId, files, { personal = false, withRules = true, parseYaml = null, summaryMode = '' } = {}) {
  const preset = MVU_PRESETS[presetId];
  if (!preset) throw new Error(`不认识的预设：${presetId}`);
  if (preset.pending) throw new Error(`预设「${presetId}」暂时不能装：${preset.pending}`);
  if (!isObj(files)) throw new Error('缺少预设文件内容');
  const need = (key, label) => {
    const v = files[key];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`预设「${presetId}」缺少${label}`);
    return v;
  };
  const fillRecord = text => (text.includes(RECORD_MARK) ? text.split(RECORD_MARK).join(need('recordRules', '记事规则（摘要、总结、大总结）').trim()) : text);
  const parts = assembleSections(presetId, files, { withRules, summaryMode });
  const schema = parts.schema.replace(UNPINNED_ZOD, PINNED.mvuZod)
    .replace(ZOD_IMPORT, () => `const { registerMvuSchema } = ${importWithFallback(PINNED.mvuZod, 'MVU 结构适配器')};`);
  if (!/registerMvuSchema\s*\(/.test(schema)) throw new Error(`预设「${presetId}」的变量结构里没有 registerMvuSchema`);
  const init = parts.initVar;
  // 作者参数写成 [mvu_kit] 条目（§9.29），卡里不另存适配配置；有 YAML 解析器时先解析一遍，写错了不装
  let adapter = null;

  // 每套预设都要有输出格式：没有它，模型不知道变量更新该写成什么样，MVU 就读不到任何更新
  const outputFormat = need('outputFormat', '变量输出格式').trim();
  if (!outputFormat.includes('<UpdateVariable>')) throw new Error(`预设「${presetId}」的变量输出格式里没有 <UpdateVariable>`);

  const panelLayout = parts.panel;
  // 随卡史料模式由扩展按当前视角注入。即使缺插件也不能展开整份楼层变量。
  const variableList = personal
    ? '当前资料只表示本人获知的内容。注意消息截至时间，保留传闻和更正的区别。资料不足时保留未知。当前视角变量和存档只供参考，不要在正文复述、照抄资料块、标签或另写变量清单。'
    : `${VARIABLE_LIST}\n${CONSISTENCY_NOTE}${init.手机补充 ? '\n' + PHONE_CONTEXT : ''}`;

  const entries = [
    bookEntry({ comment: '[InitVar][存档插件]初始变量', content: JSON.stringify(init, null, 2), depth: 0, order: 9999, enabled: false }),
    bookEntry({ comment: '[存档插件]当前变量', content: variableList, depth: 2, order: 9996 }),
    ...parts.rules.map((r, i) => bookEntry({ comment: sectionRulesName(r.id), content: fillRecord(r.text), depth: 1, order: 9980 + i })),
    bookEntry({ comment: '[mvu_update][存档插件]变量输出格式', content: outputFormat, depth: 0, order: 9998 }),
    // 作者参数：关着、不发给模型，插件自己读（§9.29）
    ...parts.kits.map((k, i) => bookEntry({ comment: sectionKitName(k.id), content: k.text, depth: 0, order: 9960 + i, enabled: false, constant: false })),
  ];
  // 玩法规则（第 24 条）：一条一个条目，名字带 [mvu_plot]——用额外模型更新变量时只发给写正文的模型（检定写在正文里）
  const hasRules = parts.play.length > 0;
  if (hasRules) {
    parts.play.forEach((p, i) => entries.push(bookEntry({ comment: playRuleName(p.section, p.id), content: p.text, depth: 1, order: 9970 + i })));
  }

  const UPD = '<UpdateVariable(?:\\s[^<>]*)?>';
  const END = '<\\/UpdateVariable\\s*>';
  const regexes = [
    // 显示时：完整的更新块折叠起来
    regex('mvk-mvu-fold', '[存档插件]折叠变量更新',
      `/${UPD}([\\s\\S]*?)${END}/gi`,
      '<details><summary>变量更新</summary>\n\n$1\n</details>', { markdownOnly: true }),
    // 显示时：还在输出、没写完的更新块
    regex('mvk-mvu-pending', '[存档插件]变量更新中',
      `/${UPD}(?![\\s\\S]*${END})[\\s\\S]*$/i`,
      '<details><summary>变量更新中…</summary></details>', { markdownOnly: true }),
    // 发给模型时：历史楼层里的更新块（含没写完的）全部去掉，省提示词
    regex('mvk-mvu-strip', '[存档插件]不发送历史变量更新',
      `/${UPD}[\\s\\S]*?(?:${END}|$)/gi`, '', { promptOnly: true }),
    // 显示和发给模型时：回复里照抄的当前变量块去掉（只认写完整的一块；不改聊天记录里的原文）
    regex('mvk-var-echo', '[存档插件]去掉回复里照抄的变量',
      personal ? '/<(status_current_variables|mvk_view)>[\\s\\S]*?<\\/\\1>\\s*/gi'
        : '/<status_current_variables>[\\s\\S]*?<\\/status_current_variables>\\s*/gi', '', { markdownOnly: true, promptOnly: true }),
  ];

  const scripts = [
    script('mvk-mvu-schema', '[存档插件]MVU 变量结构', schema, `预设「${presetId}」的变量结构（预设版本 ${MVU_PRESET_VERSION}）`),
    script('mvk-mvu-runtime', '[存档插件]MVU 运行', runtimeScriptContent(), 'MVU 本体，版本固定'),
  ];

  const mark = list => list.map(c => ({ ...c, role: 'mvu' }));
  const full = { scripts: mark(scripts), regexes: mark(regexes), entries: mark(entries) };
  const components = summaryMode === 'keep-original' ? withoutPresetSummary(full) : full;
  if (typeof parseYaml === 'function') {
    const kits = components.entries.filter(e => e.comment.startsWith('[mvu_kit]'))
      .map(({comment,content,enabled}) => ({comment,content,disable:!enabled}));
    const r = parseKitEntries({ entries: kits, parse: parseYaml,
      variables: JSON.parse(components.entries.find(e => e.comment.startsWith('[InitVar]')).content) });
    if (r.errors.length || r.warnings.length || !r.config) throw new Error(`预设「${presetId}」的作者参数有问题：${[...r.errors, ...r.warnings].join('；')}`);
    adapter = r.config;
  }
  const notes = [
    '注入后要开一个新聊天，第一条消息才会带上初始变量；已有的聊天没有变量。',
    'MVU 是从网上（jsDelivr）加载的，第一次打开需要联网。',
    '装上的只是变量结构，卡里不会多出状态栏；要看当前变量，用本插件控制台里的「变量面板」（只读）。',
  ];
  if (hasRules) notes.push(`附带了通用规则（${parts.play.map(p => p.id).join('、')}），世界书里一条一个「${playRuleName('通用规则', '…')}」，发给写正文的模型；骰子用酒馆的 {{roll:1d20}} 宏，每次生成前自动换成随机数。不想要哪条，在世界书里停用那一条。`);
  return {
    components,
    adapterConfig: adapter,
    // 作者参数写在 [mvu_kit] 条目里：卡里不另存适配配置，adapterConfig 只是解析出来核对、备份图鉴模板用
    authorEntries: true,
    panelLayout,
    notes,
    hasRules,
  };
}

/**
 * 能不能给这张卡注入预设：只给没有 MVU 的卡装；预设有没实现的依赖时默认不装。
 * @param inspection  cardkit.inspectCard 的结果
 * @param acceptMissing  明确接受"依赖功能还没实现"也要装（仅供测试或开发者使用）
 * @returns {{ ok: boolean, reasons: string[], warnings: string[] }}
 */
export function checkMvuInjection(inspection, presetId, { acceptMissing = false } = {}) {
  const reasons = [];
  const warnings = [];
  const preset = MVU_PRESETS[presetId];
  if (!preset) reasons.push(`不认识的预设：${presetId}`);
  if (!inspection) reasons.push('需要先检查这张卡');
  else if (inspection.hasMvu) reasons.push('这张卡已经在用 MVU 了。这个功能只给原本没有 MVU 的卡用；已经有 MVU 的卡请用「按预设粒度补足字段」。');
  if (preset && preset.pending) reasons.push(`预设「${presetId}」暂时不能装：${preset.pending}`);
  if (preset && preset.requires.length) {
    const msg = `预设「${presetId}」需要的功能还没实现：${preset.requires.join('、')}`;
    if (acceptMissing) warnings.push(msg); else reasons.push(msg);
  }
  if (inspection && inspection.installed && inspection.installed.mvuPreset) {
    warnings.push(`这张卡已经装过预设「${inspection.installed.mvuPreset}」，这次会替换掉它。`);
  }
  return { ok: reasons.length === 0, reasons, warnings };
}
