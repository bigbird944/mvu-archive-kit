// MVU 变量库管理插件 · 设置（v0.4）
// 三件事：① 控制台上每个开关旁边要显示的说明文字；② 切换「独立 / 对接数据库」时自动换档；
// ③ 配置按「角色卡」为单位保存。纯逻辑，不碰酒馆；外壳负责把 profiles 存进扩展设置。

import { normalizeConfig } from './core.mjs';
import { META_KEY } from './cardkit.mjs';
import { listMvuPresets } from './mvupreset.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** 工作方式。切换时，下面 defaults 里的设置会自动跟着换；之后用户可以再手动改。 */
export const INTEGRATIONS = Object.freeze({
  standalone: Object.freeze({
    label: '独立使用',
    note: '只用本插件。提到已存档的对象时，插件把它的存档内容放进提示词，起到「召回」的作用。',
    defaults: Object.freeze({ 'recall.mode': 'full' }),
  }),
  database: Object.freeze({
    label: '对接数据库（shujuku）',
    note: '剧情记忆交给数据库去召回。本插件只给模型一行「谁已经存档了」的清单，避免同一个对象进提示词两遍，也防止模型把已存档的角色当成新人重新造一个。',
    defaults: Object.freeze({ 'recall.mode': 'index' }),
  }),
});

/**
 * 控制台上各项设置的说明。外壳照着这张表画界面：label 是标题，note 是标题下面的备注，
 * options[].note 是每个选项旁边的备注，recommend 说明这个选项建议在哪种工作方式下用。
 */
export const SETTING_NOTES = Object.freeze({
  integration: {
    label: '工作方式',
    note: '切换工作方式时，「提到已存档对象时」这一项会自动换到对应的建议档位，并在下方提示改了什么。有特殊需要可以在切换之后再手动调整。',
    options: Object.entries(INTEGRATIONS).map(([value, m]) => ({ value, label: m.label, note: m.note })),
  },
  'recall.mode': {
    label: '提到已存档对象时',
    note: '插件每次生成前会在最近几条消息里找已存档对象和图鉴的名称、别名、编号（和世界书的绿灯一样是字面比对，不调用模型）。这里决定找到以后往提示词里放什么。关掉不影响存档和读回。',
    options: [
      { value: 'full', label: '放存档内容', note: '模型能直接看到这个对象离开时的状态。和它有关的存档对象也一起带上：近的给完整资料，远一点的给简要，再远只给名称和编号；每一档只限个数，不截断内容。占用的提示词最多。', recommend: ['standalone'] },
      { value: 'index', label: '只放名称和编号', note: '只告诉模型「这个对象已存档」，一行一个，花费很小。', recommend: ['database'] },
      { value: 'off', label: '不放', note: '数据库里已经有同一批对象的资料、不想重复时选这个。模型可能把已存档的角色当成新人。', recommend: [] },
    ],
    warn: { database: { full: '对接数据库时选「放存档内容」，同一个对象可能被数据库和本插件各放一遍，不建议。' } },
  },
  lateRestore: {
    label: '迟到读回',
    note: '已存档的对象没经过读回就在变量里重新出现时（比如别的脚本直接改了变量），把存档里有、变量里缺的字段补回去；变量里已有的值不动。',
    options: [
      { value: 'absent', label: '只补插件自己移出的', note: '建议保持这一档。', recommend: ['standalone', 'database'] },
      { value: 'all', label: '被删除的也补', note: '同名的新对象会被套上旧对象的数据，确定需要再开。', recommend: [] },
      { value: 'off', label: '关闭', note: '完全不补。', recommend: [] },
    ],
  },
  stubFields: {
    label: '留桩',
    note: '移出时在变量里留下哪几个字段。别的功能需要一直在变量里看到这个对象时使用（例如装了小手机的卡）。不填就是整个移走，最省变量空间。',
  },
  'summary.mode': {
    label: '原卡自带摘要 / 总结时',
    note: '只在检查到原卡有摘要或总结功能时出现，必须选一项才能安装。',
    options: [
      { value: 'replace-original', label: '停用原卡的', note: '原卡里很可能是摘要功能的条目、正则、脚本会被停用，撤回时恢复。存在变量里的摘要关不掉，会另外提示。' },
      { value: 'keep-original', label: '停用本插件的', note: '保留原卡摘要。插件只装未了结和经历，停用摘要、总结和大总结。' },
      { value: 'merge', label: '融合', note: '两边都保留。目前只是并存，还不会自动把原卡的摘要收进存档。' },
    ],
  },
  mvuPreset: {
    label: '给没有 MVU 的卡装上变量结构',
    note: '可选，默认不装。只给原本没有 MVU 的卡装。安装从不改原卡：先让酒馆复制一份，只改副本，并给副本单独建一本世界书。会往副本里加入 MVU 本体、一套预设的变量结构、初始变量、更新规则和三条整理显示的正则；撤回时一起去掉。撤回、用备份还原只对本插件自己的副本开放。装好后要开新聊天才有变量，第一次打开需要联网加载 MVU。',
    options: [
      { value: '', label: '不装', note: '保持原卡的样子。原卡没有编号、「活跃」开关、记事这三样时，本插件不会自动存档。' },
      // 预设清单只在 mvupreset.mjs 里维护一份；不能装的标 disabled，并在备注里写原因
      ...listMvuPresets().map(p => ({ value: p.id, label: p.label, note: p.available ? p.note : `${p.note}（${p.blocked}）`, disabled: !p.available })),
    ],
  },
  mvuRules: {
    label: '附带通用规则（检定、熟练度、升级）',
    note: '四类预设都有。一份不挑世界观的最小规则：什么时候检定、怎么算、技能怎么涨熟练度、怎么升级；战斗向另带战斗回合、受伤与消耗两条，生活向另带生理变化一条，全面向三条都带，还会给主角加经验、属性点，技能加经验，势力加声望。骰子由酒馆每次生成前给出真随机数，不需要额外脚本。卡里或世界书里已经有自己的规则时建议关掉，免得两套规则打架。装上以后也可以随时在世界书里停用其中几条。',
    options: [
      { value: true, label: '装', note: '默认。' },
      { value: false, label: '不装', note: '只要变量结构，判定和成长全交给卡自己的规则或模型自由发挥。' },
    ],
  },
  statusPanel: {
    label: '变量面板（只读，看此刻的变量）',
    note: '本插件自带的一个展示页，按分区显示当前变量。给卡装了本插件自带的预设时默认打开，因为预设不带状态栏；检查到这张卡自己就有 MVU 变量结构时默认关闭，免得和卡原生的状态栏重复或冲突。两种情况都可以手动改。只是开关显示，不改卡、不改变量。',
    options: [
      { value: true, label: '打开', note: '在控制台和聊天界面提供「变量面板」入口。' },
      { value: false, label: '关闭', note: '不提供入口。卡自己有状态栏、或者用小手机看变量时选这个。' },
    ],
  },
  archive: {
    label: '自动存档',
    note: '打开后，插件在每次变量更新结束时工作：变量里的每个对象，一出现就整份存下，有变化就换成最新的；离场的对象（预设里是「活跃」改成否的）在你发出下一条消息时从变量里移出，不再占提示词；剧情再提到它们时，把存档放进提示词，模型一写更新指令数据就自动回来。这张卡有适配配置（写明了角色、物品这些对象放在哪）时默认打开；没有配置时默认关闭。关掉以后插件不再碰变量，已有的存档还在，查看页照常能看。',
    options: [
      { value: true, label: '打开', note: '按这张卡的适配配置存档、移出、读回。' },
      { value: false, label: '关闭', note: '插件不改变量、不往提示词里加东西。' },
    ],
  },
  notes: {
    label: '记事的数量',
    note: '摘要、总结、大总结写完就由插件收进存档，存档里数量不限。这里调的是放多少进提示词、攒多少条摘要合并一次。改了立刻生效，不用重装。数字越大，每轮发给模型的内容越多。',
    // 每一项：[配置里的键, 界面上的说法]
    fields: [
      ['mergeAt', '摘要攒到几条时合并成一条总结'],
      ['skipRecent', '最近几条摘要不放（只在插件不知道这次发了哪些楼层时用）'],
      ['showSummaries', '再往前的摘要放几条'],
      ['showDigests', '固定放最新几条总结'],
      ['showEvents', '固定放最新几条大总结（简版）'],
      ['recallSummaries', '提到旧对象、旧事时最多调出几条旧摘要'],
      ['recallDigests', '提到旧内容时最多调出几条旧总结'],
      ['eventAsk', '一条未了结了结后，插件单独调用一次模型写大总结（用酒馆当前连着的模型，不生成楼层）；没写成最多试几次，填 0 就不写大总结'],
    ],
  },
  hide: {
    label: '隐藏楼层（只发送最近几层聊天记录）',
    note: '打开后，每次生成时插件只把最近几层聊天记录发给模型，更早的靠存档和记事接上，省提示词。只影响这一次发出去的内容，不改聊天文件，聊天里照样看得到全部楼层；关掉立刻恢复。只在自动存档打开时生效。不管开没开，记事都会按这次实际发了哪些楼层来挑摘要：发出去的楼层上的摘要不重复放，没发的（包括别的隐藏脚本藏起来的）接着放进来。已经装了别的隐藏楼层脚本也不冲突：那边藏掉的本来就不发，插件只在剩下的里面再截，可以改用这里的、把那边关掉。酒馆自带的 Message Limit 扩展会在插件之后再截一次，记事会对不上，建议只留一个。要留意：酒馆的世界书只扫描发出去的楼层，所以打开后，只在旧楼层里出现过的关键词不会再触发世界书的绿灯条目；常驻（蓝灯）条目不受影响。',
  },
  repair: {
    label: '变量更新块写坏了自动补写',
    note: '模型偶尔会漏写结束标签（比如 </JSONPatch>），MVU 就不认这一轮的变量更新，这一轮的摘要也跟着丢。插件在每条回复写完时检查：思维链以外有 <UpdateVariable>，而里面的 <Analysis> 或 <JSONPatch> 有开头没结尾，就算写坏了。打开后，插件让正文模型在后台补写一个完整的更新块，把原来从 <UpdateVariable> 起到结尾的内容换掉，再让 MVU 按新的更新块更新这一层的变量、插件照常存档。默认关，因为补写要调用一次模型（用的是正文的接口，会算钱）。注意：不是每次更新变量都会调用，只有检查到更新块的标签没闭合（写坏了）时才会调用，平时不多花一次。关着时只弹提醒，也可以点「补写最后一层」手动补一次。自动补的只有最后一层；中间楼层里没写完的，下面会列出来，点「补写第 N 层」手动补：模型只看到那一层为止的聊天，补好后插件把那一层的变化重演到最后一层（最后一层的变量和存档跟着变，中间各层的变量、存档不改写，那一层补出来的摘要按楼层插进存档）；MVU 的「自动清理变量」清掉了那一层之前的变量时，只能修文字。思维链里写的标签不算：默认排除 <think> <thinking> <thought> <COT> <chain_of_thought>，模型用别的标签写思维链时，在下面的框里加上标签名（不用写尖括号，多个用逗号隔开）。用额外模型更新变量的卡：打开后（或点「重试最后一层的额外模型解析」）插件像点 MVU 面板里的「重试额外模型解析」一样让 MVU 重试，会再调用一次额外模型；中间楼层不用补（正文里的更新块不影响变量）。',
  },
  fillFields: {
    label: '按预设粒度补足原卡变量字段',
    note: '默认不勾。目前只会列出原卡每组对象还缺哪种字段、缺了会少什么功能，不会改卡。',
  },
  update: {
    label: '版本与更新',
    note: '打开酒馆页面、插件启动时会自动检查一次有没有新版本，这里显示当前版本号和检查结果。有新版本时可以直接点「更新」，也可以到酒馆自带的扩展管理器里更新，两边效果一样。更新后要刷新页面才生效。',
  },
  scope: {
    label: '保存范围',
    note: '设置分两层。「只改这张卡」只对这张角色卡生效，换一张卡是另一套。「所有卡的默认」管记事的数量、隐藏楼层、自动补写这几项：所有卡共用，某张卡单独设过的照那张卡的（可以一键改回跟着默认）。变量面板、自动存档只能按卡设。复制出来的副本是一张新卡，可以把原卡的设置复制过去。',
  },
});

/** 取某一项设置在当前工作方式下的说明：给每个选项标上「是否建议」，并带上当前选择的警告（如果有） */
export function describeSetting(key, profile) {
  const meta = SETTING_NOTES[key];
  if (!meta) return null;
  const integration = profile && INTEGRATIONS[profile.integration] ? profile.integration : 'standalone';
  const current = key === 'integration' ? integration : readSetting(profile && profile.config, key);
  const out = { key, label: meta.label, note: meta.note, current };
  if (meta.options) {
    out.options = meta.options.map(o => ({
      value: o.value, label: o.label, note: o.note, disabled: !!o.disabled,
      recommended: Array.isArray(o.recommend) && o.recommend.includes(integration),
    }));
  }
  const w = meta.warn && meta.warn[integration] && meta.warn[integration][current];
  if (w) out.warning = w;
  return out;
}

function readSetting(config, key) {
  let cur = config;
  for (const seg of key.split('.')) { if (!isObj(cur)) return undefined; cur = cur[seg]; }
  return cur;
}
function writeSetting(config, key, value) {
  const segs = key.split('.');
  let cur = config;
  for (const seg of segs.slice(0, -1)) { if (!isObj(cur[seg])) cur[seg] = {}; cur = cur[seg]; }
  cur[segs[segs.length - 1]] = value;
}

/**
 * 这张卡要不要显示变量面板。用户手动选过就听用户的；没选过按情况给默认值：
 *   用的是本插件自带的预设 → 开（预设不带状态栏）；卡自己带 MVU 变量结构 → 关（避免和卡原生的前端冲突）；没有变量 → 关。
 * @param profile     这张卡的设置（可为空）
 * @param inspection  cardkit.inspectCard 的结果（可为空）
 * @param pendingPreset  正在安装、还没写进卡里的预设名（安装向导里用）
 * @param labelOf       预设编号 → 给人看的名字（外壳传 presetLabel：旧预设写「基础（旧）」）；不给就照写编号
 * @returns {{ enabled: boolean, source: 'user'|'default', defaultValue: boolean, reason: string }}
 */
export function resolveStatusPanel(profile, inspection, { pendingPreset = '', labelOf = x => x } = {}) {
  const preset = pendingPreset || (inspection && inspection.installed && inspection.installed.mvuPreset) || '';
  let defaultValue = false;
  let reason = '这张卡没有 MVU 变量，没有内容可以显示。';
  if (preset) { defaultValue = true; reason = `这张卡用的是本插件自带的预设「${labelOf(preset)}」，预设不带状态栏，所以默认打开。`; }
  else if (inspection && inspection.hasMvu) reason = '这张卡自己带有 MVU 变量结构，通常也有自己的状态栏，所以默认关闭，免得重复或冲突。';
  const chosen = readSetting(profile && profile.config, 'statusPanel');
  if (typeof chosen === 'boolean') return { enabled: chosen, source: 'user', defaultValue, reason: chosen === defaultValue ? reason : `你手动${chosen ? '打开' : '关闭'}了它。${reason}` };
  return { enabled: defaultValue, source: 'default', defaultValue, reason };
}

/**
 * 这张卡要不要自动存档。用户手动选过就听用户的；没选过：有适配配置且配置里列了对象集合 → 开，否则关。
 * @returns {{ enabled: boolean, source: 'user'|'default', defaultValue: boolean, hasCollections: boolean, reason: string }}
 */
export function resolveArchive(profile) {
  const cfg = profile && isObj(profile.config) ? profile.config : null;
  const hasCollections = !!cfg && Array.isArray(cfg.collections) && cfg.collections.length > 0;
  const defaultValue = hasCollections;
  const reason = hasCollections
    ? `这张卡有适配配置（${cfg.collections.length} 组对象），所以默认打开。`
    : '这张卡没有适配配置，插件不知道角色、物品这些对象放在变量的哪里，所以默认关闭。没有适配时打开也不会存任何东西（必须先适配）。';
  const chosen = readSetting(cfg, 'archive');
  if (typeof chosen === 'boolean') return { enabled: chosen, source: 'user', defaultValue, hasCollections, reason: chosen === defaultValue ? reason : `你手动${chosen ? '打开' : '关闭'}了它。${reason}` };
  return { enabled: defaultValue, source: 'default', defaultValue, hasCollections, reason };
}

// ───────── 按角色卡保存 ─────────
// profiles = { version: 1, cards: { [卡的标识]: { cardName, integration, config, userKeys?, updatedAt } }, global: { config, updatedAt } }
// 卡的标识用酒馆里的头像文件名（avatar），每张卡唯一；复制出来的副本是另一个标识。
// config 存的是用户写的原样配置（不是补全后的），这样以后默认值变了，没写的项会跟着变。
//
// 两层设置（v0.5 第 5 步 5b）：GLOBAL_KEYS 里这些「玩家自己的偏好」（放多少进提示词、隐藏楼层、自动补写）
// 可以在 global 里设一份，所有卡共用；某张卡单独设过的照这张卡的。谁说了算，从高到低：
//   这张卡单独设的 > 全局 > 卡里自带的（预设、卡作者写的） > 插件默认值。
// 「这张卡单独设的」分两种：
//   · 玩家在这张卡上改过的（userKeys）：可以「改回跟着默认」；
//   · 卡作者设的（卡里自带的那份配置里写了、和插件默认值不一样的，卡作者特意调的）：只随这张卡，全局不盖；
//     控制台单独列出来，改之前要再确认一次，可以一键恢复成卡里的值（驾驶员 12-11 定）。
// 变量面板、自动存档的开关按卡的情况给默认值，不进全局。
// profile.overrides（resolveProfile 给的）只是玩家改过的那种；profile.author 是卡作者设的那几项。

/** 能设全局的项（配置里的路径） */
export const GLOBAL_KEYS = Object.freeze([
  ...SETTING_NOTES.notes.fields.map(([k]) => `notes.${k}`),
  'hide.enabled', 'hide.keep', 'hide.keepGreeting',
  'repair.enabled', 'repair.thinkTags',
]);
/** 给人看的名字（「这张卡单独设了：……」） */
export const GLOBAL_KEY_LABELS = Object.freeze({
  ...Object.fromEntries(SETTING_NOTES.notes.fields.map(([k, t]) => [`notes.${k}`, t.split(/[（；，]/)[0]])),
  'hide.enabled': '隐藏楼层', 'hide.keep': '发送最近几层', 'hide.keepGreeting': '开场白一直发送',
  'repair.enabled': '自动补写', 'repair.thinkTags': '另加的思维链标签',
});
const BUILTIN = () => normalizeConfig({ collections: [], notes: {} }).config;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createProfiles() { return { version: 1, cards: {}, global: { config: {}, updatedAt: '' } }; }

export function repairProfiles(profiles) {
  const p = isObj(profiles) ? profiles : {};
  if (!isObj(p.cards)) p.cards = {};
  if (!isObj(p.global)) p.global = { config: {}, updatedAt: '' };
  if (!isObj(p.global.config)) p.global.config = {};
  if (!isObj(p.authors)) p.authors = {};
  p.version = 1;
  return p;
}

/** 全局设的值（原样，没设过的项没有）。 */
export function getGlobal(profiles) {
  return isObj(profiles) && isObj(profiles.global) && isObj(profiles.global.config) ? clone(profiles.global.config) : {};
}
/** 全局这一层实际是多少：插件默认值上叠全局设的。给控制台「所有卡的默认」那一页显示用 */
export function globalView(profiles) {
  const g = getGlobal(profiles);
  const base = BUILTIN();
  const out = {};
  for (const k of GLOBAL_KEYS) { const v = readSetting(g, k); writeSetting(out, k, v === undefined ? readSetting(base, k) : v); }
  return out;
}
/** 改一项全局设置。只收 GLOBAL_KEYS；值不合格（比如负数）不保存。 */
export function setGlobalSetting(profiles, key, value, { now = '' } = {}) {
  repairProfiles(profiles);
  if (!GLOBAL_KEYS.includes(key)) return { ok: false, errors: [`「${key}」只能按卡设，不能设全局`] };
  const next = clone(profiles.global.config);
  writeSetting(next, key, value);
  const checked = normalizeConfig({ collections: [], notes: isObj(next.notes) ? next.notes : {}, hide: next.hide, repair: next.repair });
  if (checked.errors.length) return { ok: false, errors: checked.errors };
  profiles.global.config = next;
  profiles.global.updatedAt = now;
  return { ok: true, errors: [] };
}

/**
 * 作者参数（第 22d 条，§9.29）：世界书里 [mvu_kit] 条目读出来、记在本地的那份优先；没有再看卡里自带的（旧写法）。没有就是 null
 */
export function authorConfigOf(profiles, cardId, card) {
  const rec = isObj(profiles) && isObj(profiles.authors) ? profiles.authors[cardId] : null;
  if (isObj(rec) && isObj(rec.config) && !normalizeConfig(rec.config).errors.length) return rec.config;
  return cardAuthorConfig(card);
}
/** 本地记下的 [mvu_kit] 条目（给控制台显示来源）：{ hash, world, source, names, updatedAt } 或 null */
export function authorRecord(profiles, cardId) {
  const rec = isObj(profiles) && isObj(profiles.authors) ? profiles.authors[cardId] : null;
  return isObj(rec) ? clone(rec) : null;
}

/** 作者参数变了时，玩家这几项不跟着换（加上 userKeys 里玩家改过的） */
export const PLAYER_KEYS = Object.freeze(['archive', 'statusPanel', 'recall.mode', 'summary.mode']);
const AREA_LABELS = Object.freeze({
  recall: '读取', notes: '记事', hide: '隐藏楼层', repair: '自动补写', dex: '图鉴',
  checkpointEvery: '存底间隔', backupInterval: '备份间隔', backupKeep: '备份份数', lateRestore: '迟到读回',
  mirror: '每轮全量存', sweep: '移出时机', summary: '原卡摘要', fillFields: '补足字段',
});
/** 两份作者参数哪几处不一样（给人看的说法：版块「角色」、读取、记事……） */
export function authorChanges(before, after) {
  const a = isObj(before) ? before : {};
  const b = isObj(after) ? after : {};
  const out = [];
  const cols = x => new Map((Array.isArray(x.collections) ? x.collections : []).map(c => [c.path, c]));
  const ca = cols(a), cb = cols(b);
  for (const path of new Set([...ca.keys(), ...cb.keys()])) {
    if (!ca.has(path)) out.push(`新加版块「${path}」`);
    else if (!cb.has(path)) out.push(`去掉版块「${path}」`);
    else if (!same(ca.get(path), cb.get(path))) out.push(`版块「${path}」`);
  }
  for (const [k, label] of Object.entries(AREA_LABELS)) if (!same(a[k], b[k])) out.push(label);
  return out;
}

/**
 * 把读到的 [mvu_kit] 条目记在本地，当作这张卡的作者参数。和上次记的一样（hash 相同）就什么都不做。
 * 这张卡有存过的设置时，换成新的作者参数，玩家改过的项（userKeys、PLAYER_KEYS）保留。
 * @returns {{ changed: boolean, first: boolean, items: string[], errors: string[] }}
 *   first = 以前没有作者参数（第一次读到）；items = 哪几处变了
 */
export function recordAuthorEntry(profiles, cardId, card, { config, hash, world = '', source = '', names = [], now = '' } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  const old = profiles.authors[cardId];
  if (isObj(old) && old.hash === hash) return { changed: false, first: false, items: [], errors: [] };
  const prev = authorConfigOf(profiles, cardId, card);
  const items = authorChanges(prev, config);
  const p = profiles.cards[cardId];
  if (p && isObj(p.config)) {
    const next = clone(config);
    const user = Array.isArray(p.userKeys) ? p.userKeys : [];
    const defaults = (INTEGRATIONS[p.integration] || INTEGRATIONS.standalone).defaults;
    for (const k of [...PLAYER_KEYS, ...user]) {
      const v = readSetting(p.config, k);
      if (v === undefined) continue;
      // PLAYER_KEYS 里的项，值和「上一版作者参数（没写就是建议档位）」一样的，说明玩家没动过：跟着新作者参数走。
      // 存设置时会把建议档位写进去（saveProfile），不能因此当成玩家选的（12-13 自检）
      if (!user.includes(k)) {
        const was = prev && readSetting(prev, k) !== undefined ? readSetting(prev, k) : defaults[k];
        if (same(v, was)) continue;
      }
      writeSetting(next, k, clone(v));
    }
    const checked = normalizeConfig(next);
    if (checked.errors.length) return { changed: false, first: !prev, items, errors: checked.errors };
    p.config = next;
    p.updatedAt = now;
  }
  profiles.authors[cardId] = { config: clone(config), hash, world, source, names: names.slice(), updatedAt: now };
  return { changed: true, first: !prev, items, errors: [] };
}
/** 卡里的 [mvu_kit] 条目没了：去掉本地记的那份（这张卡存过的设置不动）。@returns 原来有没有 */
export function clearAuthorEntry(profiles, cardId) {
  repairProfiles(profiles);
  const had = cardId in profiles.authors;
  delete profiles.authors[cardId];
  return had;
}

/** 卡里自带的那份适配配置（安装时写进卡的；卡作者、预设设的值都在这里）。没有就是 null */
export function cardAuthorConfig(card) {
  const meta = card && card.data && card.data.extensions && card.data.extensions[META_KEY];
  const cfg = isObj(meta) ? meta.adapterConfig : null;
  return isObj(cfg) && !normalizeConfig(cfg).errors.length ? cfg : null;
}
/**
 * 卡作者设的项：卡里自带的配置里写了、而且和插件默认值不一样的（卡作者特意调的）。
 * 这几项只随这张卡，全局不盖；控制台单独列出来，改之前再确认一次，可以一键恢复成卡里的值。
 * 直接对照卡里那份，不靠猜：旧版本存的设置没记「谁改的」，玩家自己改过的不会被当成卡作者设的。
 */
export function authorKeys(authorCfg) {
  if (!isObj(authorCfg)) return [];
  const base = BUILTIN();
  return GLOBAL_KEYS.filter(k => { const v = readSetting(authorCfg, k); return v !== undefined && !same(v, readSetting(base, k)); });
}
/** 这张卡单独设了哪几项（GLOBAL_KEYS 里的）：卡作者设的 + 玩家改过的。这些项全局都不盖。profile.config 是原样配置。 */
export function overrideKeys(profile, authorCfg) {
  if (!profile || !isObj(profile.config)) return [];
  const base = BUILTIN();
  const user = Array.isArray(profile.userKeys) ? profile.userKeys : [];
  const author = new Set(authorKeys(authorCfg));
  return GLOBAL_KEYS.filter(k => {
    if (author.has(k)) return true;
    const v = readSetting(profile.config, k);
    // 玩家改过的（userKeys）；或者存着和默认值不一样的值（旧版本存的设置没记谁改的，按玩家改的算）
    return v !== undefined && (user.includes(k) || !same(v, readSetting(base, k)));
  });
}
/** 只是玩家在这张卡上改过的（不含卡作者设的）：「改回跟着默认」删的就是这几项 */
export function userOverrideKeys(profile, authorCfg) {
  const author = new Set(authorKeys(authorCfg));
  return overrideKeys(profile, authorCfg).filter(k => !author.has(k));
}
/** 卡作者设的项，给控制台列出来：现在是多少、卡作者设的是多少、改过没有 */
export function authorView(profile, authorCfg) {
  return authorKeys(authorCfg).map(key => {
    const author = clone(readSetting(authorCfg, key));
    const own = profile && isObj(profile.config) ? readSetting(profile.config, key) : undefined;
    const current = own === undefined ? author : clone(own);
    return { key, label: GLOBAL_KEY_LABELS[key] || key, current, author, changed: !same(current, author) };
  });
}
/** 把卡作者设的项改回卡里的值（keys 不给就是全部）。返回改回了几项。 */
export function restoreAuthor(profiles, cardId, authorCfg, keys, { now = '' } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  const p = profiles.cards[cardId];
  if (!p) return 0;
  let n = 0;
  for (const a of authorView(p, authorCfg)) {
    if (!a.changed || (Array.isArray(keys) && !keys.includes(a.key))) continue;
    writeSetting(p.config, a.key, clone(a.author));
    if (Array.isArray(p.userKeys)) p.userKeys = p.userKeys.filter(x => x !== a.key);
    n++;
  }
  p.updatedAt = now;
  return n;
}
/** 把全局设的值叠到这张卡的原样配置上（这张卡单独设过的不动；卡里没有记事的，记事那几项不加，免得凭空打开记事） */
function applyGlobal(config, profile, global, authorCfg) {
  const out = clone(config);
  // 卡作者设的、存着的设置里却没有（比如卡后来重装过、卡作者改了数）：用卡里的值
  for (const a of authorView(profile, authorCfg)) if (readSetting(out, a.key) === undefined) writeSetting(out, a.key, clone(a.author));
  const own = new Set(overrideKeys(profile, authorCfg));
  for (const k of GLOBAL_KEYS) {
    const v = readSetting(global, k);
    if (v === undefined || own.has(k)) continue;
    if (k.startsWith('notes.') && !isObj(out.notes)) continue;
    writeSetting(out, k, clone(v));
  }
  return out;
}

/** 把玩家在这张卡上单独设的几项改回跟随全局（从这张卡的设置里删掉；卡作者设的不删，那几项用 restoreAuthor）。返回删了几项。 */
export function clearOverrides(profiles, cardId, keys, { now = '', authorCfg = null } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  const p = profiles.cards[cardId];
  if (!p) return 0;
  const author = new Set(authorKeys(authorCfg));
  let n = 0;
  for (const k of keys) {
    if (!GLOBAL_KEYS.includes(k) || author.has(k)) continue;
    const segs = k.split('.');
    const parent = readSetting(p.config, segs.slice(0, -1).join('.'));
    if (isObj(parent) && segs[segs.length - 1] in parent) { delete parent[segs[segs.length - 1]]; n++; }
    if (Array.isArray(p.userKeys)) p.userKeys = p.userKeys.filter(x => x !== k);
  }
  p.updatedAt = now;
  return n;
}

const needId = cardId => { if (typeof cardId !== 'string' || !cardId) throw new Error('缺少角色卡标识'); };

/** 读一张卡的设置；没有保存过就返回 null */
export function getProfile(profiles, cardId) {
  const e = isObj(profiles) && isObj(profiles.cards) ? profiles.cards[cardId] : null;
  return isObj(e) ? clone(e) : null;
}

/**
 * 保存一张卡的设置。配置不合格时不保存，返回错误。
 * 新建时如果没有指定工作方式，按「独立使用」并套用它的建议档位（配置里已经写明的不覆盖）。
 */
export function saveProfile(profiles, cardId, { config, integration, cardName = '', now = '' } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  const old = profiles.cards[cardId];
  const mode = integration || (old && old.integration) || 'standalone';
  if (!INTEGRATIONS[mode]) return { ok: false, errors: [`不认识的工作方式：${mode}`] };
  const raw = clone(config);
  if (isObj(raw) && !old) {
    for (const [k, v] of Object.entries(INTEGRATIONS[mode].defaults)) if (readSetting(raw, k) === undefined) writeSetting(raw, k, v);
  }
  const checked = normalizeConfig(raw);
  if (checked.errors.length) return { ok: false, errors: checked.errors };
  profiles.cards[cardId] = { cardName: cardName || (old && old.cardName) || '', integration: mode, config: raw, updatedAt: now };
  if (old && Array.isArray(old.userKeys)) profiles.cards[cardId].userKeys = [...old.userKeys];
  if (old && isObj(old.fieldLayers)) profiles.cards[cardId].fieldLayers = clone(old.fieldLayers); // 字段分层不跟着配置被冲掉
  return { ok: true, errors: [], profile: clone(profiles.cards[cardId]) };
}

/**
 * 切换工作方式，并自动把相关设置换到建议档位。
 * @returns {{ ok: boolean, changes: { key, label, from, to, toLabel }[], message: string }}
 *   changes 和 message 要显示给用户看：改了什么、怎么改回去。
 */
export function switchIntegration(profiles, cardId, mode, { now = '' } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  const p = profiles.cards[cardId];
  if (!p) return { ok: false, changes: [], message: '这张卡还没有保存过设置' };
  if (!INTEGRATIONS[mode]) return { ok: false, changes: [], message: `不认识的工作方式：${mode}` };
  const changes = [];
  for (const [key, to] of Object.entries(INTEGRATIONS[mode].defaults)) {
    const from = normalizeConfig(p.config).config;
    const cur = readSetting(from, key);
    if (cur !== to) {
      const meta = SETTING_NOTES[key];
      const opt = meta && meta.options && meta.options.find(o => o.value === to);
      changes.push({ key, label: meta ? meta.label : key, from: cur, to, toLabel: opt ? opt.label : String(to) });
    }
    writeSetting(p.config, key, to); // 不管原来是什么都写明，免得以后默认值变化时悄悄变档
  }
  p.integration = mode;
  p.updatedAt = now;
  const message = changes.length
    ? `已切换为「${INTEGRATIONS[mode].label}」，并自动调整：${changes.map(c => `「${c.label}」改为「${c.toLabel}」`).join('；')}。需要别的档位可以直接在下面手动改。`
    : `已切换为「${INTEGRATIONS[mode].label}」，相关设置已经是建议档位，没有改动。`;
  return { ok: true, changes, message };
}

/** 手动改一项设置（用户自己调档走这里）。改完会重新检查整份配置，不合格就不保存。 */
export function setSetting(profiles, cardId, key, value, { now = '' } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  const p = profiles.cards[cardId];
  if (!p) return { ok: false, errors: ['这张卡还没有保存过设置'] };
  const next = clone(p.config);
  writeSetting(next, key, value);
  const checked = normalizeConfig(next);
  if (checked.errors.length) return { ok: false, errors: checked.errors };
  p.config = next;
  p.updatedAt = now;
  if (GLOBAL_KEYS.includes(key)) { // 记下「这张卡单独设了这一项」，以后全局改了也不跟
    if (!Array.isArray(p.userKeys)) p.userKeys = [];
    if (!p.userKeys.includes(key)) p.userKeys.push(key);
  }
  const d = describeSetting(key, p);
  return { ok: true, errors: [], warning: d && d.warning ? d.warning : '' };
}

export function removeProfile(profiles, cardId) {
  repairProfiles(profiles);
  const had = cardId in profiles.cards;
  delete profiles.cards[cardId];
  return had;
}

/** 把一张卡的设置复制给另一张卡（比如复制出副本以后）。目标已有设置时默认不覆盖。 */
export function copyProfile(profiles, fromId, toId, { overwrite = false, cardName = '', now = '' } = {}) {
  needId(toId);
  repairProfiles(profiles);
  const src = profiles.cards[fromId];
  if (!src) return false;
  if (profiles.cards[toId] && !overwrite) return false;
  profiles.cards[toId] = { ...clone(src), cardName: cardName || src.cardName, updatedAt: now };
  return true;
}

/**
 * 找一张卡该用哪份设置：先看已保存的；没有的话，看卡里自带的（安装时写进卡的那份，换设备、导入别人分享的卡时用得上）。
 * 返回的 profile.config 已经叠上了全局设置（这张卡单独设过的不动）；叠之前的原样在 profile.baseConfig，
 * 给「这张卡第一次保存设置」时当底子用（不能拿叠过全局的当底子，不然全局的值会被当成这张卡单独设的）。
 * profile.overrides 是这张卡单独设了的项。
 * @returns {{ profile: object|null, source: 'saved'|'card'|'none' }}
 */
export function resolveProfile(profiles, cardId, card) {
  const found = findProfile(profiles, cardId, card);
  if (!found.profile) return found;
  const p = found.profile;
  const authorCfg = authorConfigOf(profiles, cardId, card);
  p.authorConfig = authorCfg ? clone(authorCfg) : null;
  p.baseConfig = clone(p.config);
  p.overrides = userOverrideKeys(p, authorCfg);
  p.author = authorView(p, authorCfg);
  p.config = applyGlobal(p.config, p, getGlobal(profiles), authorCfg);
  return found;
}
function findProfile(profiles, cardId, card) {
  const saved = getProfile(profiles, cardId);
  if (saved) return { profile: saved, source: 'saved' };
  const meta = card && card.data && card.data.extensions && card.data.extensions[META_KEY];
  const embedded = authorConfigOf(profiles, cardId, card);
  if (embedded) {
    const integration = isObj(meta) && INTEGRATIONS[meta.integration] ? meta.integration : 'standalone';
    return { profile: { cardName: '', integration, config: clone(embedded), updatedAt: '' }, source: 'card' };
  }
  return { profile: null, source: 'none' };
}

/** 当前这张卡实际生效的配置（补全默认值之后的）；没有设置时返回 null */
export function effectiveConfig(profile) {
  if (!profile || !isObj(profile.config)) return null;
  const cfg = normalizeConfig(profile.config).config;
  // 字段分层（第 11 条）：玩家在控制台里给某个集合设的简要、只写不读，盖在配置上（卡作者参数更新时不会被冲掉）
  const layers = isObj(profile.fieldLayers) ? profile.fieldLayers : {};
  for (const c of cfg.collections) {
    const l = layers[c.path];
    if (!isObj(l)) continue;
    if (Array.isArray(l.brief)) { c.briefFields = l.brief.filter(f => typeof f === 'string' && f); c.briefSet = true; } // 玩家设过：空的就是简要一个字段都不带，不再按字段名猜
    // 控制台只能按最外层的字段设；卡作者写的各层、路径写法（`*.真属性`、`装备.真属性`）玩家改不到，留着
    if (Array.isArray(l.hidden)) c.hiddenFields = Array.from(new Set([...l.hidden.filter(f => typeof f === 'string' && f), ...(c.hiddenFields || []).filter(f => f.includes('.'))]));
  }
  return cfg;
}

/**
 * 字段分层（第 11 条）：给这张卡的某个集合设「简要」带哪些字段、哪些「只写不读」。layer = null 时去掉（回到卡作者的）。
 * 这张卡还没保存过设置时，以 base（卡里自带的配置）为底先建一份。
 */
export function setFieldLayer(profiles, cardId, path, layer, { base = null, cardName = '', now = '' } = {}) {
  needId(cardId);
  repairProfiles(profiles);
  if (!profiles.cards[cardId]) {
    const r = saveProfile(profiles, cardId, { config: base || { collections: [] }, cardName, now });
    if (!r.ok) return r;
  }
  const p = profiles.cards[cardId];
  const all = isObj(p.fieldLayers) ? p.fieldLayers : {};
  if (layer === null) delete all[path];
  else all[path] = { brief: (layer.brief || []).slice(), hidden: (layer.hidden || []).slice() };
  if (Object.keys(all).length) p.fieldLayers = all; else delete p.fieldLayers;
  p.updatedAt = now;
  return { ok: true, errors: [] };
}
