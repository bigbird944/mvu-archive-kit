// MVU 变量库管理插件 · 给非 MVU 角色卡注入预设的 MVU 结构（v0.4，可选功能）
// 纯逻辑：把一套预设（变量结构、初始变量、更新规则、适配配置）组装成可以注入卡里的组件。
// 读文件由调用方负责（扩展在运行时读自己目录下的预设文件；测试用 Node 读），这里只接收文字。
// 组装结果交给 cardkit.planInjection 注入：编号都以 mvk- 开头，撤回时和插件其他组件一起去掉。
//
// 依据：参考卡（轮回空间）里 MVU 的组成方式；TavernWeave 制卡工具链的 MVU 基础组件约定
// （[InitVar] 默认停用、变量列表 @D2、[mvu_update]更新规则 @D1、[mvu_update]输出格式 @D0）。
// 加载脚本、规则文字、正则均为本插件自写；只沿用 TavernWeave 选定的 MVU 版本。均未在真实酒馆中运行验证。

export const MVU_PRESET_VERSION = '0.4.0';

// MVU 本体与结构适配器，版本固定到某次提交（避免上游更新后行为突然改变）
export const PINNED = Object.freeze({
  mvuBundle: 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@571f5d6439fc66415effb6fc45547cec88ab4062/artifact/bundle.js',
  mvuZod: 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js',
});
// 没有固定版本的写法；注入时统一换成上面的固定版本
const UNPINNED_ZOD = /https:\/\/(?:testingcf|cdn)\.jsdelivr\.net\/gh\/StageDog\/tavern_resource(?:@[^/]+)?\/dist\/util\/mvu_zod\.js/g;

/**
 * 可选的预设。files 是这套预设需要的文件（相对插件目录）；genericRules 是可选的通用规则文字；extract 表示从 Markdown 里取某一节的代码块。
 * requires 列出这套预设依赖、但插件还没实现的功能：有未满足的依赖时，默认不允许注入。
 * pending 不为空表示这套预设的内容还没有（例如在等原作者授权），只占位，任何情况下都不能装。
 */
export const MVU_PRESETS = Object.freeze({
  // 方案一：基础。编号仍叫「简易」（文件夹和卡里的安装记录都用这个名字）
  简易: Object.freeze({
    label: '基础（按名字记录）',
    note: '世界、主角、角色、物品、任务、近期事件六块。角色、物品、任务都按名字记录，不需要编号，装上就能用。适合大多数原本没有变量的卡。',
    files: Object.freeze({
      schema: '预设/简易/结构.zod.js',
      initVar: '预设/简易/初始变量.json',
      updateRules: '预设/简易/更新规则.md',
      adapter: '预设/简易/适配配置.json',
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
  }),
  // 方案二：等 UniPhone 原作者授权后再写，现在只占位
  UniPhone: Object.freeze({
    label: 'UniPhone 结构',
    note: '沿用小手机（ST-UniPhone）的变量结构，装了小手机的人可以直接接上。正在等原作者授权，暂时不能装。',
    files: null,
    requires: Object.freeze([]),
    pending: '等待 UniPhone 原作者授权',
    needsExtraModel: false,
  }),
  // 方案三：全面重型
  重型: Object.freeze({
    label: '重型（全面）',
    note: '不挑世界观的全面结构：世界、主角、角色、群体、势力、地点、据点、载具、任务、情报、记事十一块，都按名字记录。属性、资源（生命、法力等）、货币叫什么由卡自己定；强弱只用「等级」一个刻度；不含任何需要脚本计算的数值。可以另外附上一份通用规则（检定、熟练度、升级）。内容多，每轮输出的变量更新也更长，适合长篇、跑团类的卡。',
    files: Object.freeze({
      schema: '预设/重型/结构.zod.js',
      initVar: '预设/重型/初始变量.json',
      updateRules: '预设/重型/更新规则.md',
      adapter: '预设/重型/适配配置.json',
      genericRules: '预设/重型/通用规则.md',
    }),
    requires: Object.freeze([]),
    pending: '',
    needsExtraModel: false,
  }),
  // 方案四：重型 + UniPhone 并与小手机联动；同样等授权
  联动: Object.freeze({
    label: '重型 + UniPhone 联动',
    note: '把重型结构和小手机的结构合在一起，并和小手机联动。正在等 UniPhone 原作者授权，暂时不能装。',
    files: null,
    requires: Object.freeze([]),
    pending: '等待 UniPhone 原作者授权',
    needsExtraModel: false,
  }),
  通用骨架: Object.freeze({
    label: '通用骨架（参考规范，带编号）',
    note: '项目参考规范的完整结构：所有对象用编号区分，同名的人和物也不会混；正文先输出变化块，再由额外模型更新变量。需要「自动分配编号」功能，这个功能还没写，所以暂时不能装。',
    files: Object.freeze({
      schema: '参考规范/MVU骨架.zod.js',
      initVar: null, // 由结构的默认值生成，见 buildMvuComponents
      updateRules: { path: '参考规范/提示词模板.md', extract: '二、`[mvu_update]变量更新规则`' },
      changeBlockRules: { path: '参考规范/提示词模板.md', extract: '一、`[mvu_plot]变化块输出规则`' },
      adapter: '适配配置示例/通用骨架.json',
    }),
    requires: Object.freeze(['自动分配编号']),
    pending: '',
    needsExtraModel: true,
  }),
});

/** 控制台用的清单：每套预设现在能不能装、不能装的原因 */
export function listMvuPresets() {
  return Object.entries(MVU_PRESETS).map(([id, p]) => {
    const blocked = p.pending || (p.requires.length ? `需要的功能还没实现：${p.requires.join('、')}` : '');
    return { id, label: p.label, note: p.note, available: !blocked, blocked };
  });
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

export const OUTPUT_FORMAT = `<变量输出格式>
每轮回复的最末尾输出一次变量更新块，不要放进代码框：
<UpdateVariable>
<Analysis>
用几行简要写出：本轮哪些变量要改、依据是正文里的哪件事。这里提到的每一项变化，下面都要有对应的修改。没有要改的就写"无变化"。
</Analysis>
<JSONPatch>
[]
</JSONPatch>
</UpdateVariable>

JSONPatch 里是一个 JSON 数组，每一项是一条修改，只用下面四种：
- replace：改一个已有字段的值；路径不存在时不能用，要先 insert。{"op": "replace", "path": "/角色/艾莉娅/位置", "value": "码头"}
- delta：给已有的数字加减，value 写不带引号的数字。{"op": "delta", "path": "/主角/金钱", "value": -20}
- insert：新增一个键，或往列表末尾追加（路径末尾写 -）。{"op": "insert", "path": "/近期事件/-", "value": "在码头遇见艾莉娅"}
- remove：删除一个路径。
不要用 move、add 等其他操作。
路径从 / 开始，各段用 / 分开，必须对得上 <status_current_variables> 里现有的结构。没有变化时输出 []。
</变量输出格式>`;

export const VARIABLE_LIST = `<status_current_variables>
{{format_message_variable::stat_data}}
</status_current_variables>`;

/** 运行 MVU 的脚本：只有一行，加载固定版本的 MVU */
export function runtimeScriptContent() {
  return `// [存档插件] 加载 MVU（版本固定，见插件规格书 §9.11）。由 MVU 变量库管理插件注入，撤回时会被移除。\nimport '${PINNED.mvuBundle}';\n`;
}

/**
 * 把一套预设组装成卡片组件。
 * @param presetId  MVU_PRESETS 的键
 * @param files     { schema, initVar, updateRules, changeBlockRules?, adapter } 对应文件的文字内容
 *                  initVar 可以是对象或 JSON 文字；通用骨架没有 initVar 文件时传 null，会写入空对象（由结构的默认值补全）
 * @param withRules 预设带有通用规则（检定、熟练度、升级）时是否一起装；默认装，可以关
 * @returns {{ components: { scripts, regexes, entries }, adapterConfig: object, notes: string[], hasRules: boolean }}
 */
export function buildMvuComponents(presetId, files, { withRules = true } = {}) {
  const preset = MVU_PRESETS[presetId];
  if (!preset) throw new Error(`不认识的预设：${presetId}`);
  if (preset.pending) throw new Error(`预设「${presetId}」暂时不能装：${preset.pending}`);
  if (!isObj(files)) throw new Error('缺少预设文件内容');
  const need = (key, label) => {
    const v = files[key];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`预设「${presetId}」缺少${label}`);
    return v;
  };
  const schema = need('schema', '变量结构').replace(UNPINNED_ZOD, PINNED.mvuZod);
  if (!/registerMvuSchema\s*\(/.test(schema)) throw new Error(`预设「${presetId}」的变量结构里没有 registerMvuSchema`);
  const rules = need('updateRules', '更新规则').trim();
  let init = files.initVar;
  if (init === null || init === undefined) init = {};
  if (typeof init === 'string') {
    try { init = JSON.parse(init); } catch (e) { throw new Error(`预设「${presetId}」的初始变量不是合法的 JSON：${e.message}`); }
  }
  if (!isObj(init)) throw new Error(`预设「${presetId}」的初始变量必须是一个对象`);
  let adapter = files.adapter;
  if (typeof adapter === 'string') adapter = JSON.parse(adapter);
  if (!isObj(adapter)) throw new Error(`预设「${presetId}」缺少适配配置`);

  const entries = [
    entry({ comment: '[InitVar][存档插件]初始变量', content: JSON.stringify(init, null, 2), depth: 0, order: 9999, enabled: false }),
    entry({ comment: '[存档插件]当前变量', content: VARIABLE_LIST, depth: 2, order: 9996 }),
    entry({ comment: '[mvu_update][存档插件]变量更新规则', content: rules, depth: 1, order: 9997 }),
    entry({ comment: '[mvu_update][存档插件]变量输出格式', content: OUTPUT_FORMAT, depth: 0, order: 9998 }),
  ];
  if (preset.needsExtraModel) {
    const plot = need('changeBlockRules', '变化块规则').trim();
    entries.push(entry({ comment: '[mvu_plot][存档插件]变化块输出规则', content: plot, depth: 1, order: 9995 }));
  }

  const hasRules = withRules && !!(preset.files && preset.files.genericRules);
  if (hasRules) {
    // 规则里的骰池是 20 个 {{roll:1d20}}，由酒馆在每次生成前换成真随机数，所以不需要掷骰脚本
    entries.push(entry({ comment: '[存档插件]通用规则', content: need('genericRules', '通用规则').trim(), depth: 1, order: 9994 }));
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
  ];
  if (hasRules) notes.push('通用规则里的骰子用的是酒馆的 {{roll:1d20}} 宏，每次生成前自动换成随机数；不想要这套规则，可以在世界书里停用「[存档插件]通用规则」这一条。');
  if (preset.needsExtraModel) notes.push('这套预设需要在 MVU 设置里打开「额外模型更新变量」，并填好额外模型的接口。');
  return {
    components: { scripts: mark(scripts), regexes: mark(regexes), entries: mark(entries) },
    adapterConfig: adapter,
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
