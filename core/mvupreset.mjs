// MVU 变量库管理插件 · 给非 MVU 角色卡注入预设的 MVU 结构（v0.4，可选功能）
// 纯逻辑：把一套预设（变量结构、初始变量、更新规则、适配配置）组装成可以注入卡里的组件。
// 读文件由调用方负责（扩展在运行时读自己目录下的预设文件；测试用 Node 读），这里只接收文字。
// 组装结果交给 cardkit.planInjection 注入：编号都以 mvk- 开头，撤回时和插件其他组件一起去掉。
//
// 依据：参考卡（轮回空间）里 MVU 的组成方式；TavernWeave 制卡工具链的 MVU 基础组件约定
// （[InitVar] 默认停用、变量列表 @D2、[mvu_update]更新规则 @D1、[mvu_update]输出格式 @D0）。
// 加载脚本、正则，以及「简易」「重型」的规则文字均为本插件自写；只沿用 TavernWeave 选定的 MVU 版本。
// 「UniPhone」「联动」两套用到了 ST-UniPhone 的变量结构、更新规则和输出格式原文（原作者 MTTT.Sir，已获许可加入并署名，见 UNIPHONE_CREDIT；修改按原作者的声明办理，见 LICENSE 第六条）。
// 均未在真实酒馆中运行验证。

export const MVU_PRESET_VERSION = '0.4.0';

// MVU 本体与结构适配器，版本固定到某次提交（避免上游更新后行为突然改变）
export const PINNED = Object.freeze({
  mvuBundle: 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@571f5d6439fc66415effb6fc45547cec88ab4062/artifact/bundle.js',
  mvuZod: 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js',
});
// 方案二、方案四用到的 ST-UniPhone 的署名信息；控制台要原样显示
export const UNIPHONE_CREDIT = Object.freeze({
  name: 'ST-UniPhone（通用小手机）',
  author: 'MTTT.Sir',
  post: 'https://discord.com/channels/1134557553011998840/1579025355908579479',
  repo: 'https://github.com/LiarMTTT/ST-UniPhone',
  version: 'v1.2.1（提交 54bf570）',
});
// 取得的许可是「把变量结构加入本插件」；原作者声明 UniPhone 完全开源、可随意魔改，LICENSE 第六条写明了适用范围
const creditLine = c => `变量结构与规则来自 ${c.name}，原作者 ${c.author}，已获许可加入本插件；对它的修改、换皮、删减按原作者的声明办理（本插件禁止商业使用）。原帖：${c.post}`;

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
 * 可选的预设。files 是这套预设需要的文件（相对插件目录）；genericRules 是可选的通用规则文字；outputFormat 是这套预设自带的输出格式
 * （自写的几套都指向 预设/共用/输出格式.md；每套预设都必须有）；extract 表示从 Markdown 里取某一节的代码块。
 * credit 是要署名的来源；installNotes 是装好后要告诉用户的话。
 * panel 是变量面板（ui/status.mjs）的排版：先画哪块、卡片上露出哪几项；只影响显示，不进卡。
 * requires 列出这套预设依赖、但插件还没实现的功能：有未满足的依赖时，默认不允许注入。
 * pending 不为空表示这套预设的内容还没有（例如在等原作者授权），只占位，任何情况下都不能装。
 * shelved 不为空表示这套预设是「备选」：文件留在仓库里，但不出现在安装列表里、不能装（写的是原因）。
 * files.recordRules 是三套预设共用的「记事」规则（摘要、总结、未了结；大总结由插件单独写），组装时填进更新规则里 {{记事规则}} 的位置。
 */
const RECORD_RULES = '预设/共用/记事规则.md';
// 变量输出格式（世界书条目「[mvu_update][存档插件]变量输出格式」的内容）。自写的几套预设共用这一份；小手机系两套用它们自己的
export const OUTPUT_FORMAT_FILE = '预设/共用/输出格式.md';
const RECORD_MARK = '{{记事规则}}';
const UNIPHONE_SHELVED = '备选，暂不提供安装：小手机的变量结构和更新规则有问题，已联系原作者修复；等它阶段性更新完成后再接回来并调整';
export const MVU_PRESETS = Object.freeze({
  // 方案一：基础。编号仍叫「简易」（文件夹和卡里的安装记录都用这个名字）
  简易: Object.freeze({
    label: '基础',
    note: '世界、主角、角色、物品、任务、记事六块。角色、物品、任务用编号区分（新对象由插件自动编号），同名的也不会混；记事里有摘要、总结、大总结。适合大多数原本没有变量的卡。',
    files: Object.freeze({
      schema: '预设/简易/结构.zod.js',
      initVar: '预设/简易/初始变量.json',
      updateRules: '预设/简易/更新规则.md',
      outputFormat: OUTPUT_FORMAT_FILE,
      adapter: '预设/简易/适配配置.json',
      panel: '预设/简易/面板布局.json',
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
  }),
  // 仅记录：只有摘要、总结、大总结
  仅记录: Object.freeze({
    label: '仅记录',
    note: '只记剧情，不记状态。只有 记事 一块：摘要（每轮一条，记细节）、总结（摘要攒到 20 条时合并成一段，记走向）、大总结（一条未了结了结后，插件单独调用一次模型，写清起因、经过、结果、影响）、未了结（开了头还没结果的事）。每轮多输出的内容最少。摘要、总结、大总结写完就由插件收进存档，数量不限；插件每轮挑一部分放进提示词，提到旧事时再把对应的记录调出来。适合只想要长期记忆、不需要数值和状态的卡。',
    files: Object.freeze({
      schema: '预设/仅记录/结构.zod.js',
      initVar: '预设/仅记录/初始变量.json',
      updateRules: '预设/仅记录/更新规则.md',
      outputFormat: OUTPUT_FORMAT_FILE,
      adapter: '预设/仅记录/适配配置.json',
      panel: '预设/仅记录/面板布局.json',
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
  }),
  // 方案二：小手机的变量结构里不靠小手机也成立的部分（原文照搬，已授权）。12-10 起列为备选，见 UNIPHONE_SHELVED
  UniPhone: Object.freeze({
    shelved: UNIPHONE_SHELVED,
    label: 'UniPhone 结构',
    note: '沿用小手机（ST-UniPhone，原作者 MTTT.Sir）的变量结构和更新规则，只留不靠小手机也成立的十二个数据区：环境、雷达、主角、角色档案、资产库、居所、载具、编队、近期事件、舆论新闻、世界演化、规则变化。偏现代日常，内容较多。建议同时安装小手机：各个 APP 的界面，以及商店、任务、锻造等功能要装了它才有。角色档案、居所、载具改用编号做键，和小手机原本按名字做键不同，小手机里按名字找角色的界面可能显示不对。',
    files: Object.freeze({
      schema: '预设/UniPhone/结构.zod.js',
      initVar: '预设/UniPhone/初始变量.json',
      updateRules: '预设/UniPhone/更新规则.md',
      outputFormat: '预设/UniPhone/输出格式.md',
      adapter: '预设/UniPhone/适配配置.json',
      panel: '预设/UniPhone/面板布局.json',
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
    credit: UNIPHONE_CREDIT,
    installNotes: Object.freeze([
      '建议同时安装小手机（ST-UniPhone）：这套预设只有变量结构和规则，没有界面；商店、任务、锻造等要靠小手机 APP 的数据区没有包含在内，装上小手机后由它补齐。',
    ]),
  }),
  // 方案三：全面重型
  重型: Object.freeze({
    label: '重型（全面）',
    note: '不挑世界观的全面结构：世界、主角、角色、群体、势力、地点、据点、载具、任务、情报、记事（摘要、总结、大总结）十一块；角色、群体、势力、地点、据点、载具、任务、情报用编号区分（新对象由插件自动编号）。属性、资源（生命、法力等）、货币叫什么由卡自己定；强弱只用「等级」一个刻度；不含任何需要脚本计算的数值。可以另外附上一份通用规则（检定、熟练度、升级）。内容多，每轮输出的变量更新也更长，适合长篇、跑团类的卡。',
    files: Object.freeze({
      schema: '预设/重型/结构.zod.js',
      initVar: '预设/重型/初始变量.json',
      updateRules: '预设/重型/更新规则.md',
      outputFormat: OUTPUT_FORMAT_FILE,
      adapter: '预设/重型/适配配置.json',
      panel: '预设/重型/面板布局.json',
      genericRules: '预设/重型/通用规则.md',
      recordRules: RECORD_RULES,
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
  }),
  // 方案四：小手机的结构原样保留，再加上重型的成长字段和六个数据区；检定用小手机的骰子模块
  联动: Object.freeze({
    shelved: UNIPHONE_SHELVED,
    label: '重型 + UniPhone 联动',
    note: '小手机（ST-UniPhone，原作者 MTTT.Sir）的变量结构原样保留；角色档案、居所、载具改用编号做键（这一点和小手机原本按名字做键不同，小手机里按名字找角色的界面可能显示不对）；再加上重型的等级、资源、技能、能力，以及世界、群体、势力、地点、任务、情报六个数据区。是四套里最重的，每轮输出最长。要安装小手机才能使用完整功能：检定用的是小手机骰子模块的掷骰规则，没装小手机时不做检定。',
    files: Object.freeze({
      schema: '预设/联动/结构.zod.js',
      initVar: '预设/联动/初始变量.json',
      updateRules: '预设/联动/更新规则.md',
      outputFormat: '预设/UniPhone/输出格式.md',
      adapter: '预设/联动/适配配置.json',
      panel: '预设/联动/面板布局.json',
      genericRules: '预设/联动/成长与计算规则.md',
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
    credit: UNIPHONE_CREDIT,
    installNotes: Object.freeze([
      '要安装小手机（ST-UniPhone）才能使用完整功能：各个 APP 的界面、商店、任务、锻造，以及检定用的骰子模块都由小手机提供。没装小手机时变量照常记录，但不做检定。',
    ]),
  }),
  通用骨架: Object.freeze({
    label: '通用骨架（参考规范，带编号）',
    note: '项目参考规范的完整结构：所有对象用编号区分，同名的人和物也不会混；正文先输出变化块，再由额外模型更新变量。新对象由模型先写临时键「新#1」，插件在执行前换成正式编号。需要在 MVU 设置里打开「额外模型更新变量」。',
    files: Object.freeze({
      schema: '参考规范/MVU骨架.zod.js',
      initVar: null, // 由结构的默认值生成，见 buildMvuComponents
      updateRules: { path: '参考规范/提示词模板.md', extract: '二、`[mvu_update]变量更新规则`' },
      changeBlockRules: { path: '参考规范/提示词模板.md', extract: '一、`[mvu_plot]变化块输出规则`' },
      outputFormat: OUTPUT_FORMAT_FILE,
      adapter: '适配配置示例/通用骨架.json',
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: true,
  }),
});

/** 控制台用的清单：每套预设现在能不能装、不能装的原因 */
export function listMvuPresets() {
  return Object.entries(MVU_PRESETS).map(([id, p]) => {
    const blocked = p.pending || p.shelved || (p.requires.length ? `需要的功能还没实现：${p.requires.join('、')}` : '');
    return { id, label: p.label, note: p.note, available: !blocked, blocked, shelved: !!p.shelved, credit: p.credit ? creditLine(p.credit) : '' };
  });
}

/**
 * 把一套预设需要的文件都读出来。files 里的值有三种：路径（整份读）、{ path, extract }（读出来以后取某个标题下的代码块）、null（没有这个文件）。
 * @param readFile  (插件里的相对路径) → 文件文字；可以是异步的
 */
export async function readPresetFiles(presetId, readFile) {
  const preset = MVU_PRESETS[presetId];
  if (!preset) throw new Error(`不认识的预设：${presetId}`);
  const out = {};
  for (const [k, v] of Object.entries(preset.files || {})) {
    if (v === null || v === undefined) out[k] = null;
    else if (typeof v === 'string') out[k] = await readFile(v);
    else out[k] = extractCodeBlock(await readFile(v.path), v.extract);
  }
  return out;
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');

/** 从 Markdown 里取出某个标题下面的第一个代码块 */
export function extractCodeBlock(markdown, heading) {
  const text = str(markdown);
  const at = text.indexOf(heading);
  if (at < 0) throw new Error(`找不到标题：${heading}`);
  const m = /```[^\n]*\n([\s\S]*?)\n```/.exec(text.slice(at));
  if (!m) throw new Error(`标题「${heading}」下面没有代码块`);
  return m[1];
}

// 世界书条目（字段齐全，按参考卡的格式；position 4 = 按深度插入）
function entry({ comment, content, depth, order, enabled = true, constant = true }) {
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

export const VARIABLE_LIST = `<status_current_variables>
{{format_message_variable::stat_data}}
</status_current_variables>`;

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
 * @param files     { schema, initVar, updateRules, changeBlockRules?, adapter } 对应文件的文字内容
 *                  initVar 可以是对象或 JSON 文字；通用骨架没有 initVar 文件时传 null，会写入空对象（由结构的默认值补全）
 * @param withRules 预设带有通用规则（检定、熟练度、升级）时是否一起装；默认装，可以关
 * @param allowShelved 列为备选的预设（shelved）默认不让组装；测试里要核对它们的文件时传 true
 * @returns {{ components: { scripts, regexes, entries }, adapterConfig: object, panelLayout: object|null, notes: string[], hasRules: boolean }}
 */
export function buildMvuComponents(presetId, files, { withRules = true, allowShelved = false } = {}) {
  const preset = MVU_PRESETS[presetId];
  if (!preset) throw new Error(`不认识的预设：${presetId}`);
  if (preset.pending) throw new Error(`预设「${presetId}」暂时不能装：${preset.pending}`);
  if (preset.shelved && !allowShelved) throw new Error(`预设「${presetId}」${preset.shelved}`);
  if (!isObj(files)) throw new Error('缺少预设文件内容');
  const need = (key, label) => {
    const v = files[key];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`预设「${presetId}」缺少${label}`);
    return v;
  };
  const schema = need('schema', '变量结构').replace(UNPINNED_ZOD, PINNED.mvuZod)
    .replace(ZOD_IMPORT, () => `const { registerMvuSchema } = ${importWithFallback(PINNED.mvuZod, 'MVU 结构适配器')};`);
  if (!/registerMvuSchema\s*\(/.test(schema)) throw new Error(`预设「${presetId}」的变量结构里没有 registerMvuSchema`);
  let rules = need('updateRules', '更新规则').trim();
  if (rules.includes(RECORD_MARK)) rules = rules.split(RECORD_MARK).join(need('recordRules', '记事规则（摘要、总结、大总结）').trim());
  let init = files.initVar;
  if (init === null || init === undefined) init = {};
  if (typeof init === 'string') {
    try { init = JSON.parse(init); } catch (e) { throw new Error(`预设「${presetId}」的初始变量不是合法的 JSON：${e.message}`); }
  }
  if (!isObj(init)) throw new Error(`预设「${presetId}」的初始变量必须是一个对象`);
  let adapter = files.adapter;
  if (typeof adapter === 'string') adapter = JSON.parse(adapter);
  if (!isObj(adapter)) throw new Error(`预设「${presetId}」缺少适配配置`);

  // 每套预设都要有输出格式：没有它，模型不知道变量更新该写成什么样，MVU 就读不到任何更新
  const outputFormat = need('outputFormat', '变量输出格式').trim();
  if (!outputFormat.includes('<UpdateVariable>')) throw new Error(`预设「${presetId}」的变量输出格式里没有 <UpdateVariable>`);

  let panelLayout = files.panel === undefined || files.panel === null ? null : files.panel;
  if (typeof panelLayout === 'string') {
    try { panelLayout = JSON.parse(panelLayout); } catch (e) { throw new Error(`预设「${presetId}」的面板布局不是合法的 JSON：${e.message}`); }
  }

  const entries = [
    entry({ comment: '[InitVar][存档插件]初始变量', content: JSON.stringify(init, null, 2), depth: 0, order: 9999, enabled: false }),
    entry({ comment: '[存档插件]当前变量', content: `${VARIABLE_LIST}\n${CONSISTENCY_NOTE}`, depth: 2, order: 9996 }),
    entry({ comment: '[mvu_update][存档插件]变量更新规则', content: rules, depth: 1, order: 9997 }),
    entry({ comment: '[mvu_update][存档插件]变量输出格式', content: outputFormat, depth: 0, order: 9998 }),
  ];
  if (preset.needsExtraModel) {
    const plot = need('changeBlockRules', '变化块规则').trim();
    entries.push(entry({ comment: '[mvu_plot][存档插件]变化块输出规则', content: plot, depth: 1, order: 9995 }));
  }

  const hasRules = withRules && !!(preset.files && preset.files.genericRules);
  let rulesText = '';
  if (hasRules) {
    // 重型的规则自带骰池（20 个 {{roll:1d20}}，酒馆每次生成前换成真随机数）；联动的规则不带骰池，用小手机骰子模块的
    rulesText = need('genericRules', '通用规则').trim();
    entries.push(entry({ comment: '[存档插件]通用规则', content: rulesText, depth: 1, order: 9994 }));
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
  ];

  const scripts = [
    script('mvk-mvu-schema', '[存档插件]MVU 变量结构', schema, `预设「${presetId}」的变量结构（预设版本 ${MVU_PRESET_VERSION}）`),
    script('mvk-mvu-runtime', '[存档插件]MVU 运行', runtimeScriptContent(), 'MVU 本体，版本固定'),
  ];

  const mark = list => list.map(c => ({ ...c, role: 'mvu' }));
  const notes = [
    '注入后要开一个新聊天，第一条消息才会带上初始变量；已有的聊天没有变量。',
    'MVU 是从网上（jsDelivr）加载的，第一次打开需要联网。',
    '装上的只是变量结构，卡里不会多出状态栏；要看当前变量，用本插件控制台里的「变量面板」（只读）。',
  ];
  if (hasRules && rulesText.includes('{{roll:')) notes.push('通用规则里的骰子用的是酒馆的 {{roll:1d20}} 宏，每次生成前自动换成随机数；不想要这套规则，可以在世界书里停用「[存档插件]通用规则」这一条。');
  else if (hasRules) notes.push('附带的规则只管算式和成长，掷骰用小手机骰子模块的；不想要这套规则，可以在世界书里停用「[存档插件]通用规则」这一条。');
  if (preset.installNotes) notes.push(...preset.installNotes);
  if (preset.credit) notes.push(creditLine(preset.credit));
  if (preset.needsExtraModel) notes.push('这套预设需要在 MVU 设置里打开「额外模型更新变量」，并填好额外模型的接口。');
  return {
    components: { scripts: mark(scripts), regexes: mark(regexes), entries: mark(entries) },
    adapterConfig: adapter,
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
  if (preset && preset.shelved && !acceptMissing) reasons.push(`预设「${presetId}」${preset.shelved}`);
  if (preset && preset.requires.length) {
    const msg = `预设「${presetId}」需要的功能还没实现：${preset.requires.join('、')}`;
    if (acceptMissing) warnings.push(msg); else reasons.push(msg);
  }
  if (inspection && inspection.installed && inspection.installed.mvuPreset) {
    warnings.push(`这张卡已经装过预设「${inspection.installed.mvuPreset}」，这次会替换掉它。`);
  }
  return { ok: reasons.length === 0, reasons, warnings };
}
