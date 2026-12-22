// MVU 变量库管理插件 · 外壳的写卡部分（v0.4，第二步）
// 把「给卡装预设 / 撤回 / 导出备份 / 用备份还原」变成对酒馆的读写请求。算什么该加、什么该去掉的是 core/cardkit.mjs，
// 这里只负责：读卡、复制副本、把算好的结果变成补丁写回去、处理世界书、写完读回来核对。
// 不直接碰酒馆的全局变量：发请求和读预设文件的函数都由外面传进来（io），所以可以用假的服务器离线测试。
//
// 几条定下来的做法：
//   1. 从不改原卡。给一张没装过的卡安装时，先让酒馆复制一份，只改副本；已经是本插件副本的卡才会原地重装 / 撤回 / 还原。
//   2. 酒馆里真正生效的世界书是卡绑定的独立世界书文件，不是卡内嵌的那份；而副本和原卡绑的是同一本。
//      所以不往那本里写，而是给副本单独建一本（原条目 + 插件条目）并绑到副本上；撤回时删掉这本、把绑定改回去。
//   3. 酒馆每次保存角色（改收藏、改描述等都会触发）时，会把卡绑定的那本世界书整本抄进卡内嵌的世界书，连名字一起。
//      所以副本的内嵌世界书迟早会变成「名字是插件那本、内容是原条目 + 插件条目」。撤回时必须把它也改回去，
//      否则酒馆看到「卡里有一本没导入的内嵌世界书」，会弹窗问要不要导入，一点就又建出一本同名的空世界书。
//      做法：安装时记下原卡有没有内嵌世界书、叫什么（shell.hadBook / bookName），撤回和还原时照着恢复。
//   4. 副本和原卡同名，为了分得清，在副本的「角色版本」一栏加上标记；不改卡名（卡名会进提示词）。
//
// 依据（都只读了源码，未在真实酒馆里验证）：SillyTavern 1.18.0 的 src/endpoints/characters.js、worldinfo.js、src/util.js，
//   public/scripts/world-info.js 的 convertCharacterBook；ST-UniPhone 提交 54bf570 的 injectIntoCharacter（同样的世界书做法）。

import { inspectCard, planInjection, removeInjection, makeBackup, restoreBackup, META_KEY, ENTRY_MARK } from '../core/cardkit.mjs';
import { MVU_PRESETS, buildMvuComponents, checkMvuInjection, readPresetFiles } from '../core/mvupreset.mjs';
import { presetBackup } from '../core/dex.mjs';
import { inspectUp, readUpAddonFiles, buildUpAddon, ADDON_KEY, UP_ADDON_VERSION } from '../core/upaddon.mjs';
import { findSchemaScripts, readReworkFiles, extractNotesBlock, checkRework, mergeReworkConfig, buildReworkComponents, REWORK_VERSION, REWORK_SCRIPT_ID, REWORK_SCRIPT_NAME } from '../core/rework.mjs';
import { parseKitEntries } from '../core/kitentry.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const str = v => (typeof v === 'string' ? v : '');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 酒馆的约定：补丁里某个键的值是它，表示「把这个键删掉」 */
export const UNSET = '__@@UNSET@@__';
/** 插件给副本建的世界书，名字都以它开头；只有这样的世界书才会被本插件删除 */
export const WORLD_PREFIX = '存档插件 · ';
/** 加在副本「角色版本」一栏里的标记 */
export const COPY_LABEL = 'MVU存档版';

// ───────── 补丁 ─────────
// 酒馆的写卡接口是「合并」：对象一层层合并，数组和普通值整个替换，值为 UNSET 的键被删除。
// 它有一个坑：原来是数组、空值或普通值的键，想换成对象时会合并出错误的结果。遇到这种键，先发一个补丁把它删掉（pre），再发正式的。
function diff(before, after) {
  if (isObj(after)) {
    if (isObj(before)) {
      const patch = {}; const pre = {};
      for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (after[k] === undefined) { patch[k] = UNSET; continue; }
        const d = diff(before[k], after[k]);
        if (d.patch !== undefined) patch[k] = d.patch;
        if (d.pre !== undefined) pre[k] = d.pre;
      }
      return { patch: Object.keys(patch).length ? patch : undefined, pre: Object.keys(pre).length ? pre : undefined };
    }
    return { patch: clone(after), pre: before === undefined ? undefined : UNSET };
  }
  return { patch: same(before, after) ? undefined : clone(after), pre: undefined };
}

/**
 * 比较改动前后的两张卡，给出要发给酒馆的补丁。只看本插件会动的三处：世界书、扩展数据、角色版本。
 * @returns {{ steps: object[] }}  按顺序发；没有改动时是空数组
 */
export function buildCardPatch(before, after) {
  const pick = c => {
    const d = (c && c.data) || {};
    const out = {};
    for (const k of ['character_book', 'extensions', 'character_version']) if (d[k] !== undefined) out[k] = d[k];
    return out;
  };
  const d = diff(pick(before), pick(after));
  const steps = [];
  if (d.pre) steps.push({ data: d.pre });
  if (d.patch) steps.push({ data: d.patch });
  return { steps };
}

// ───────── 世界书 ─────────
const isOurWorldEntry = e => isObj(e) && isObj(e.extensions) && !!e.extensions[ENTRY_MARK];

/** 卡里内嵌的世界书条目 → 酒馆独立世界书的条目（照 SillyTavern 1.18.0 的 convertCharacterBook 写） */
export function toWorldEntry(e, index) {
  const x = isObj(e.extensions) ? e.extensions : {};
  return {
    uid: index,
    key: Array.isArray(e.keys) ? [...e.keys] : [],
    keysecondary: Array.isArray(e.secondary_keys) ? [...e.secondary_keys] : [],
    comment: str(e.comment),
    content: str(e.content),
    constant: !!e.constant,
    selective: !!e.selective,
    order: Number.isFinite(e.insertion_order) ? e.insertion_order : 100,
    position: typeof x.position === 'number' ? x.position : (e.position === 'before_char' ? 0 : 1),
    excludeRecursion: x.exclude_recursion ?? false,
    preventRecursion: x.prevent_recursion ?? false,
    delayUntilRecursion: x.delay_until_recursion ?? false,
    disable: e.enabled === false,
    addMemo: !!e.comment,
    displayIndex: index,
    probability: x.probability ?? 100,
    useProbability: x.useProbability ?? true,
    depth: x.depth ?? 4,
    selectiveLogic: x.selectiveLogic ?? 0,
    outletName: x.outlet_name ?? '',
    group: x.group ?? '',
    groupOverride: x.group_override ?? false,
    groupWeight: x.group_weight ?? 100,
    scanDepth: x.scan_depth ?? null,
    caseSensitive: x.case_sensitive ?? null,
    matchWholeWords: x.match_whole_words ?? null,
    useGroupScoring: x.use_group_scoring ?? null,
    automationId: x.automation_id ?? '',
    role: x.role ?? 0,
    vectorized: x.vectorized ?? false,
    sticky: x.sticky ?? null,
    cooldown: x.cooldown ?? null,
    delay: x.delay ?? null,
    matchPersonaDescription: x.match_persona_description ?? false,
    matchCharacterDescription: x.match_character_description ?? false,
    matchCharacterPersonality: x.match_character_personality ?? false,
    matchCharacterDepthPrompt: x.match_character_depth_prompt ?? false,
    matchScenario: x.match_scenario ?? false,
    matchCreatorNotes: x.match_creator_notes ?? false,
    extensions: clone(x),
    triggers: Array.isArray(x.triggers) ? [...x.triggers] : [],
    ignoreBudget: x.ignore_budget ?? false,
  };
}

/** 读一本独立世界书的条目（按显示顺序）。读不到或是空的返回 null。 */
export async function readWorld(io, name) {
  if (!name) return null;
  let res;
  try { res = await io.post('/api/worldinfo/get', { name }); } catch { return null; }
  if (!isObj(res) || !isObj(res.entries)) return null;
  const list = Object.values(res.entries).filter(isObj)
    .sort((a, b) => Number(a.displayIndex ?? a.uid ?? 0) - Number(b.displayIndex ?? b.uid ?? 0));
  return list.length ? list : null;
}

/**
 * 组出副本要用的那本世界书。
 * @param card           装好组件之后的卡
 * @param linkedEntries  原卡绑定的独立世界书的条目（没有绑定就传 null，这时用卡内嵌的那份）
 * @param disableNames   要停用的原条目的名字（「停用原卡的摘要」时用）
 */
export function buildWorldEntries(card, linkedEntries, disableNames = []) {
  const embedded = (card && card.data && card.data.character_book && Array.isArray(card.data.character_book.entries)) ? card.data.character_book.entries : [];
  const off = new Set(disableNames);
  let list;
  if (Array.isArray(linkedEntries) && linkedEntries.length) {
    const orig = linkedEntries.filter(e => !isOurWorldEntry(e)).map(e => {
      const c = clone(e);
      if (c.comment && off.has(c.comment)) c.disable = true;
      return c;
    });
    const ours = embedded.filter(e => isObj(e) && isObj(e.extensions) && e.extensions[ENTRY_MARK]).map(e => toWorldEntry(e, 0));
    list = [...orig, ...ours];
  } else {
    list = embedded.filter(isObj).map(e => toWorldEntry(e, 0));
  }
  const entries = {};
  list.forEach((e, i) => { entries[String(i)] = { ...e, uid: i, displayIndex: i }; });
  return { entries, total: list.length, ours: list.filter(isOurWorldEntry).length };
}

const worldNameFor = avatar => `${WORLD_PREFIX}${str(avatar).replace(/\.png$/i, '').replace(/[\\/:*?"<>|]/g, '_')}`;

async function deleteOurWorld(io, name) {
  if (!str(name).startsWith(WORLD_PREFIX)) return false; // 不是本插件建的，绝不删
  try { await io.post('/api/worldinfo/delete', { name }); return true; } catch { return false; }
}

// ───────── 读卡、写卡 ─────────
async function getCard(io, avatar) {
  const card = await io.post('/api/characters/get', { avatar_url: avatar });
  if (!isObj(card) || !isObj(card.data)) throw new Error(`没能读到角色卡「${avatar}」`);
  return card;
}
const metaOf = card => {
  const m = card && card.data && card.data.extensions && card.data.extensions[META_KEY];
  return isObj(m) && m.installed === true ? m : null;
};
const nameOf = card => str(card.data && card.data.name) || str(card.name);

async function writeCard(io, avatar, before, after) {
  const { steps } = buildCardPatch(before, after);
  for (const s of steps) await io.post('/api/characters/merge-attributes', { avatar, ...s });
  return steps.length;
}

/** 这张卡真正在用的原世界书条目，以及它原来绑的是哪一本 */
async function originalWorld(io, card) {
  const meta = metaOf(card);
  const ext = (card.data && card.data.extensions) || {};
  const shell = meta && isObj(meta.shell) ? meta.shell : null;
  const previousWorld = shell ? str(shell.previousWorld) : str(ext.world);
  const hadWorldKey = shell ? !!shell.hadWorldKey : 'world' in ext;
  return { previousWorld, hadWorldKey, linkedEntries: await readWorld(io, previousWorld) };
}

/**
 * 安装前先看一眼：能不能装、要不要先选摘要处理方式、会不会复制副本。只读，不改任何东西。
 */
export async function previewInstall(io, { avatar, presetId }) {
  const card = await getCard(io, avatar);
  const base = removeInjection(card);
  const world = await originalWorld(io, card);
  const inspection = inspectCard(base, { extraEntries: world.linkedEntries || undefined });
  const check = checkMvuInjection(inspection, presetId);
  const prev = metaOf(card);
  if (prev && prev.mvuPreset) check.warnings.push(`这张卡已经装过预设「${prev.mvuPreset}」，这次会替换掉它。`);
  return {
    card, base, inspection, check, world,
    reinstall: !!prev,
    needSummaryMode: inspection.summary.found,
    summaryFindings: inspection.summary.findings.filter(f => f.confidence === 'high'),
  };
}

/**
 * 给一张卡装上预设。没装过的卡：先复制一份，只改副本。已经是本插件副本的卡：原地重装。
 * @param io  { post(地址, 内容) → 酒馆的回答, readFile(插件里的相对路径) → 文件文字 }
 * @returns {{ target, targetName, duplicatedFrom, worldName, preset, changes, notes, panelLayout, backup }}
 *          backup 是副本改动前的备份（要不要存成文件由界面决定）
 */
export async function installPreset(io, { avatar, presetId, withRules = true, upFull = false, summaryMode = '', now = '' } = {}) {
  const preset = MVU_PRESETS[presetId];
  if (!preset) throw new Error(`不认识的预设：${presetId}`);
  const pre = await previewInstall(io, { avatar, presetId });
  if (!pre.check.ok) throw new Error(pre.check.reasons.join('；'));
  if (pre.needSummaryMode && !summaryMode) throw new Error('原卡自带摘要/总结功能，需要先选择处理方式（停用原卡的 / 保留原卡的 / 两边都保留）');

  const extensions = pre.card?.data?.extensions;
  if (upFull && (extensions?.tw_uniphone_suite || extensions?.sotoba_uniphone?.source === 'card' || extensions?.mvk_up_addon)) {
    throw new Error('这张卡已经带有 UP 套件或专用手机，请保留原有模式，避免重复安装。');
  }
  const files = await readPresetFiles(presetId, io.readFile, { upFull });
  // 按版块组装的预设（必装起）：作者参数写成 [mvu_kit] 条目，装之前用酒馆的 YAML 解析核对一遍
  const built = buildMvuComponents(presetId, files, { personal: Object.hasOwn(extensions || {}, 'mvk_history'), withRules, summaryMode: pre.needSummaryMode ? summaryMode : '', parseYaml: typeof io.parseYaml === 'function' ? io.parseYaml : null });

  // 到这里为止没有改过任何东西。下面开始写。
  let target = avatar;
  let duplicatedFrom = '';
  if (!pre.reinstall) {
    const dup = await io.post('/api/characters/duplicate', { avatar_url: avatar });
    if (!isObj(dup) || !dup.path) throw new Error('复制角色卡失败（酒馆没有返回副本的文件名），什么都没有改。');
    target = dup.path;
    duplicatedFrom = avatar;
  }
  const card = pre.reinstall ? pre.card : await getCard(io, target);
  const oldMeta = metaOf(card);
  const oldShell = oldMeta && isObj(oldMeta.shell) ? oldMeta.shell : null;
  const base = removeInjection(card);
  const plan = planInjection(base, {
    components: built.components, summaryMode: pre.needSummaryMode ? summaryMode : '', inspection: pre.inspection,
    adapterConfig: built.authorEntries ? null : built.adapterConfig, mvuPreset: presetId, duplicatedFrom: duplicatedFrom || str(oldMeta && oldMeta.duplicatedFrom), now,
  });
  const after = plan.card;
  const ext = after.data.extensions;
  if (presetId === '全面向') Object.assign(ext[META_KEY], { fieldVersion: 1, withRules });
  if (upFull) ext[META_KEY].upFull = true;
  const worldName = (oldShell && str(oldShell.world)) || worldNameFor(target);
  const versionBefore = oldShell ? (oldShell.versionBefore ?? null) : (typeof card.data.character_version === 'string' ? card.data.character_version : null);
  ext[META_KEY].shell = { world: worldName, previousWorld: pre.world.previousWorld, hadWorldKey: pre.world.hadWorldKey, versionBefore };
  // 卡作者预置的图鉴模板完整备份一份（编号 backup 前缀，只读，只在玩家要还原时读；§9.28.12 第 3 条）
  const dexBackup = presetBackup(built.adapterConfig);
  if (Object.keys(dexBackup).length) ext[META_KEY].dexBackup = dexBackup;
  else delete ext[META_KEY].dexBackup;
  // 原卡有没有内嵌世界书、叫什么。重装时沿用第一次记下的；老版本装的副本没记，就保持「不知道」
  if (!oldShell) Object.assign(ext[META_KEY].shell, { hadBook: isObj(card.data.character_book), bookName: str(card.data.character_book && card.data.character_book.name) });
  else if ('hadBook' in oldShell) Object.assign(ext[META_KEY].shell, { hadBook: !!oldShell.hadBook, bookName: str(oldShell.bookName) });
  fixBook(base, oldShell);
  // 酒馆写卡前会校验内嵌世界书带不带 extensions；被酒馆重新抄过的内嵌世界书没有这一项，补上
  if (isObj(after.data.character_book) && !isObj(after.data.character_book.extensions)) after.data.character_book.extensions = {};
  ext.world = worldName;
  after.data.character_version = [versionBefore, COPY_LABEL].filter(Boolean).join(' · ');

  const offNames = summaryMode === 'replace-original'
    ? pre.summaryFindings.filter(f => f.where === 'worldbook' && f.enabled).map(f => f.name) : [];
  const world = buildWorldEntries(after, pre.world.linkedEntries, offNames);
  const backup = makeBackup(base, { avatar: target, now });
  backup.data.extensions.world = pre.world.previousWorld;

  const leftover = duplicatedFrom ? `副本「${target}」已经建好但没有写成功，可以在角色列表里直接删掉它；原卡没有被改动。` : '这张副本可能只写了一半，建议用「撤回」或备份还原后再试。';
  try {
    await putBook(io, worldName, { entries: world.entries });
    await writeCard(io, target, card, after);
  } catch (e) {
    if (duplicatedFrom) await deleteOurWorld(io, worldName);
    throw new Error(`写入失败：${e.message || e}。${leftover}`);
  }

  // 读回来核对
  const check = await getCard(io, target);
  const m = metaOf(check);
  const ids = new Set(((check.data.extensions.tavern_helper || {}).scripts || []).map(s => s && s.id));
  const backWorld = await readWorld(io, worldName);
  const problems = [];
  if (!m || m.mvuPreset !== presetId) problems.push('卡里没有读到安装记录');
  if (plan.card.data.extensions[META_KEY].scriptIds.some(id => !ids.has(id))) problems.push('脚本没有写全');
  if (str(check.data.extensions.world) !== worldName) problems.push('世界书没有绑上');
  if (!backWorld || backWorld.filter(isOurWorldEntry).length !== world.ours || backWorld.length !== world.total) problems.push('世界书条目数对不上');
  if (problems.length) throw new Error(`写完读回来核对不一致：${problems.join('、')}。${leftover}`);

  const notes = [...built.notes];
  if (duplicatedFrom) notes.unshift(`原卡没有被改动。改的是复制出来的副本，在角色列表里找「角色版本」一栏带「${COPY_LABEL}」的那张。`);
  notes.push(`给副本单独建了一本世界书「${worldName}」（原来的 ${world.total - world.ours} 条 + 插件的 ${world.ours} 条）并绑到副本上；原来那本世界书没有被改动。`);
  if (!pre.world.linkedEntries && world.total > world.ours) notes.push('原卡没有绑定独立世界书，这次用的是卡里内嵌的那份条目。如果你之前没有导入过卡的内嵌世界书，这些条目在副本里会开始生效。');
  if (plan.changes.variableNotes.length) notes.push(`这些变量看起来在存摘要，脚本关不掉，请留意：${plan.changes.variableNotes.join('、')}`);
  return {
    target, targetName: nameOf(check), duplicatedFrom, reinstall: pre.reinstall, worldName, preset: presetId,
    changes: plan.changes, notes, panelLayout: built.panelLayout, backup,
  };
}

/**
 * 把卡内嵌的世界书恢复成原卡的样子（改的是传进来的卡；插件的条目应当已经去掉）。
 * 酒馆保存角色时会把绑定的世界书抄进来并改名，见文件开头第 3 条。
 */
function fixBook(card, shell) {
  const book = card && card.data && card.data.character_book;
  if (!isObj(book)) return;
  const known = isObj(shell) && 'hadBook' in shell;
  const renamed = str(book.name).startsWith(WORLD_PREFIX);
  const empty = !(Array.isArray(book.entries) && book.entries.length);
  // 原卡本来没有内嵌世界书：整本去掉。老版本装的副本没记这一点，只在「名字是插件起的、里面又是空的」时去掉
  if (known ? !shell.hadBook : (renamed && empty)) { delete card.data.character_book; return; }
  if (renamed) book.name = known ? str(shell.bookName) : '';
  if (!isObj(book.extensions)) book.extensions = {};
}

/** 把写卡之后的收尾做完：恢复原来的世界书绑定和版本标记（改的是传进来的 after） */
function restoreShell(after, shell, worldFromBackup) {
  const prev = worldFromBackup !== undefined ? worldFromBackup : (shell ? str(shell.previousWorld) : undefined);
  if (prev !== undefined) {
    const keep = prev || (shell && shell.hadWorldKey);
    if (keep) (after.data.extensions ||= {}).world = prev;
    else if (isObj(after.data.extensions)) delete after.data.extensions.world;
  }
  if (shell) {
    if (typeof shell.versionBefore === 'string') after.data.character_version = shell.versionBefore;
    else delete after.data.character_version;
  }
}

function requireOurCopy(card, avatar, what) {
  const meta = metaOf(card);
  if (!meta) throw new Error(`「${nameOf(card) || avatar}」不是装过本插件的卡，不能${what}。本插件只改它自己复制出来的副本。`);
  return meta;
}

/** 撤回：去掉插件加的全部东西，恢复成复制时的样子；插件给它建的那本世界书一并删掉。 */
export async function uninstallPreset(io, { avatar } = {}) {
  const card = await getCard(io, avatar);
  const meta = requireOurCopy(card, avatar, '撤回');
  const shell = isObj(meta.shell) ? meta.shell : null;
  const after = removeInjection(card);
  after.data ||= {};
  restoreShell(after, shell);
  fixBook(after, shell);
  await writeCard(io, avatar, card, after);
  const check = await getCard(io, avatar);
  const left = JSON.stringify([check.data.extensions || null, check.data.character_book || null]).includes(`"${META_KEY}"`)
    || ((((check.data.extensions || {}).tavern_helper) || {}).scripts || []).some(s => s && str(s.id).startsWith('mvk-'));
  if (left) throw new Error('撤回后读回来核对：卡里还留有本插件的内容。可以改用备份还原。');
  const worldDeleted = shell ? await deleteOurWorld(io, shell.world) : false;
  const notes = ['已撤回：插件加的脚本、正则、世界书条目和安装记录都去掉了，被停用的原卡组件恢复启用。'];
  if (shell) notes.push(worldDeleted ? `插件建的世界书「${shell.world}」已删除，绑定改回${shell.previousWorld ? `「${shell.previousWorld}」` : '原来的样子（没有绑定）'}。` : `世界书「${shell.world}」没删掉，可以在世界书列表里手动删除。`);
  notes.push('这张副本还在，不需要的话可以在角色列表里删掉。');
  return { target: avatar, targetName: nameOf(check), worldDeleted, notes };
}

/** 导出备份：只读。内容是世界书、正则、脚本三块，加上绑定的世界书名字。装过本插件的副本，导出的是「去掉插件内容之后」的样子。 */
export async function exportBackup(io, { avatar, now = '' } = {}) {
  const card = await getCard(io, avatar);
  const meta = metaOf(card);
  const clean = meta ? removeInjection(card) : card;
  if (meta) fixBook(clean, meta.shell);
  const backup = makeBackup(clean, { avatar, now });
  if (meta && isObj(meta.shell)) backup.data.extensions.world = str(meta.shell.previousWorld);
  return backup;
}

/**
 * 用备份还原。只允许还原装过本插件的副本。备份不是这张卡导出的时，要明确传 force 才做。
 */
export async function restoreFromBackup(io, { avatar, backup, force = false } = {}) {
  const card = await getCard(io, avatar);
  const meta = requireOurCopy(card, avatar, '用备份还原');
  const shell = isObj(meta.shell) ? meta.shell : null;
  const after = restoreBackup(card, backup); // 格式不对会在这里报错
  if (!force && str(backup.avatar) !== avatar) {
    const e = new Error(`这份备份是从「${backup.cardName || backup.avatar || '别的卡'}」导出的，不是当前这张卡。`);
    e.code = 'other-card';
    throw e;
  }
  const bw = str(backup.data.extensions.world);
  if (bw.startsWith(WORLD_PREFIX) || JSON.stringify(backup.data).includes(`"${ENTRY_MARK}"`) || /"id":"mvk-/.test(JSON.stringify(backup.data))) {
    throw new Error('这份备份里带着本插件的内容（是装好以后从别处导出的），不能用来还原。要恢复原样请用「撤回」。');
  }
  restoreShell(after, shell, bw);
  fixBook(after, shell);
  await writeCard(io, avatar, card, after);
  const worldDeleted = shell ? await deleteOurWorld(io, shell.world) : false;
  const check = await getCard(io, avatar);
  return { target: avatar, targetName: nameOf(check), worldDeleted, notes: ['已按备份还原世界书、正则、脚本三块，并去掉了本插件的安装记录。'] };
}

// ───────── UP 附加（第 28 条，规格书 §9.25.24）：装在 UniPhone 做的副本上，原地改 ─────────
// 不复制卡、不换绑世界书：往 UniPhone 绑的那本里加带插件标记的条目，卡里只多一条 mvk_up_addon 记录。撤回时只去掉这两样。

/** 把带插件标记的条目从一本世界书的条目里去掉，再把 ours（世界书条目）接在后面，编号接着往下排 */
export function mergeBookEntries(entries, ours = []) {
  const keep = Object.values(isObj(entries) ? entries : {}).filter(e => isObj(e) && !isOurWorldEntry(e))
    .sort((a, b) => Number(a.displayIndex ?? a.uid ?? 0) - Number(b.displayIndex ?? b.uid ?? 0));
  let next = keep.reduce((m, e) => Math.max(m, Number.isInteger(e.uid) ? e.uid : -1), -1) + 1;
  let order = keep.reduce((m, e) => Math.max(m, Number.isFinite(e.displayIndex) ? e.displayIndex : -1), -1) + 1;
  const out = {};
  for (const e of keep) out[String(e.uid)] = e;
  for (const e of ours) { const uid = next++; out[String(uid)] = { ...e, uid, displayIndex: order++ }; }
  return out;
}

/**
 * 写一整本世界书。外壳给了 io.saveWorld（酒馆自己的 saveWorldInfo）就用它：酒馆会顺手更新它缓存的那一份；
 * 直接发请求的话酒馆不知道，之后读到的还是缓存里改之前的（12-13 实机：装完 UP 附加，插件读 [mvu_kit] 读到的是旧书）。
 */
function putBook(io, name, data) {
  return typeof io.saveWorld === 'function' ? io.saveWorld(name, data) : io.post('/api/worldinfo/edit', { name, data });
}

async function getBook(io, name) {
  let res;
  try { res = await io.post('/api/worldinfo/get', { name }); } catch (e) { throw new Error(`读不到世界书「${name}」：${e.message || e}`); }
  if (!isObj(res) || !isObj(res.entries)) throw new Error(`读不到世界书「${name}」（可能没导入或被删了）`);
  return res;
}

/** UP 附加装之前看一眼：只读 */
export async function previewUpAddon(io, { avatar }) {
  const card = await getCard(io, avatar);
  return { card, up: inspectUp(card) };
}

/**
 * 装 UP 附加（重装也走这里：先去掉上次加的条目再加）。
 * @returns {{ target, targetName, world, added, notes, bookBackup }}  bookBackup = 改之前那本世界书的完整内容
 */
export async function installUpAddon(io, { avatar, extras = false, withRules = false, now = '' } = {}) {
  const card = await getCard(io, avatar);
  const up = inspectUp(card);
  if (!up.ok) throw new Error(up.reasons.join('；'));
  const files = await readUpAddonFiles(io.readFile, { extras, withRules });
  const built = buildUpAddon(files, { extras, withRules, parseYaml: typeof io.parseYaml === 'function' ? io.parseYaml : null });
  const book = await getBook(io, up.world);
  const bookBackup = clone(book);
  const ours = built.entries.map((e, i) => toWorldEntry({ ...e, extensions: { ...e.extensions, [ENTRY_MARK]: e.comment } }, i));
  const entries = mergeBookEntries(book.entries, ours);
  const total = Object.keys(entries).length;
  const after = clone(card);
  after.data.extensions[ADDON_KEY] = { installed: true, version: UP_ADDON_VERSION, world: up.world, extras: built.extras, withRules: built.withRules, entries: built.entries.map(e => e.comment), at: now };
  await putBook(io, up.world, { ...book, entries });
  try { await writeCard(io, avatar, card, after); } catch (e) {
    let undone = true;
    try { await putBook(io, up.world, bookBackup); } catch { undone = false; }
    throw new Error(`写卡失败：${e.message || e}。${undone ? `已经把世界书「${up.world}」改回去了。` : `世界书「${up.world}」没能改回去，请用备份文件还原，或手动删掉名字带「存档插件」的条目。`}`);
  }
  const back = await readWorld(io, up.world);
  const check = await getCard(io, avatar);
  const problems = [];
  if (!back || back.length !== total || back.filter(isOurWorldEntry).length !== ours.length) problems.push('世界书条目数对不上');
  if (!isObj(check.data.extensions && check.data.extensions[ADDON_KEY])) problems.push('卡里没有读到安装记录');
  if (problems.length) throw new Error(`写完读回来核对不一致：${problems.join('、')}。可以点「撤回 UP 附加」，或用备份文件还原世界书。`);
  const notes = [
    `往 UniPhone 的世界书「${up.world}」里加了 ${ours.length} 条插件条目（名字带「存档插件」），原有的 ${total - ours.length} 条没动；卡没有复制，世界书绑定没换。`,
    '要开一个新聊天，第一条消息才会带上「记事」等新加的变量；已有的聊天里没有，插件的摘要、总结用不了。',
    '没有加变量结构脚本（加了的话 UniPhone 升级时会停用它自己的结构），插件加的这几块没有类型校验。',
  ];
  if (built.extras) notes.push('附带了扩展：技能、状态效果、地点、势力，以及人身上的等级、核心属性、资源。');
  if (built.withRules) notes.push(`附带了通用规则（检定、技能成长、战斗回合、受伤与消耗）。${up.modules.dice ? 'UniPhone 的骰子模块开着，两套检定会打架，建议在 UniPhone 设置里关掉它。' : ''}`);
  notes.push(...up.warnings);
  notes.push('UniPhone 以后升级、重新同步时会重写它自己的条目；插件的条目应当留着，如果不见了，回到这里重装一次。');
  return { target: avatar, targetName: nameOf(check), world: up.world, added: ours.length, notes, bookBackup };
}

/** 撤回 UP 附加：去掉 UniPhone 世界书里带插件标记的条目和卡里的记录；别的都不动 */
export async function uninstallUpAddon(io, { avatar } = {}) {
  const card = await getCard(io, avatar);
  const ext = card.data.extensions || {};
  const meta = isObj(ext[ADDON_KEY]) ? ext[ADDON_KEY] : null;
  if (!meta) throw new Error(`「${nameOf(card) || avatar}」上没有装 UP 附加`);
  const world = str(meta.world) || str(ext.world);
  let removed = 0;
  let bookNote = '';
  if (world) {
    try {
      const book = await getBook(io, world);
      removed = Object.values(book.entries).filter(isOurWorldEntry).length;
      if (removed) await putBook(io, world, { ...book, entries: mergeBookEntries(book.entries, []) });
      const back = await readWorld(io, world);
      if (back && back.some(isOurWorldEntry)) throw new Error(`世界书「${world}」里还留有插件的条目`);
    } catch (e) { bookNote = `世界书没处理成：${e.message || e}。可以在世界书里手动删掉名字带「存档插件」的条目。`; }
  }
  const after = removeInjection(card); // 酒馆保存角色时会把绑定的世界书抄进卡里，插件条目可能也在卡内嵌的那份里
  delete after.data.extensions[ADDON_KEY];
  await writeCard(io, avatar, card, after);
  const check = await getCard(io, avatar);
  if (isObj(check.data.extensions && check.data.extensions[ADDON_KEY])) throw new Error('撤回后读回来核对：卡里还留有 UP 附加的记录');
  const notes = [`已撤回 UP 附加：世界书「${world}」里去掉了 ${removed} 条插件条目，卡里的记录去掉了；UniPhone 自己的条目和设置没动。`];
  if (bookNote) notes.push(bookNote);
  notes.push('聊天里已经有的「记事」等变量还在（插件不改聊天记录），不影响 UniPhone。');
  return { target: avatar, targetName: nameOf(check), world, removed, notes };
}

// ───────── 第 14 条：智能助手改结构（原生 MVU 卡③，规格书 §9.25.25） ─────────
/**
 * 给原生 MVU 卡装上模型改好的结构：复制一份副本，副本里原来的结构脚本停用（记下来，撤回时恢复），加上改好的脚本、
 * 核心记事的初始变量和更新规则（在副本自己的世界书里），适配配置（原生卡写好的那份 + 记事）写进卡里的安装记录。
 * 撤回、导出、还原都走普通副本的那一套（uninstallPreset 等）。
 * @param code          模型改好、用户确认过的脚本
 * @param nativeConfig  这张原生卡在「原生 MVU 卡：适配」里存好的适配配置（原样，不是补全后的）
 * @param addActive     要加「活跃」开关的集合路径
 */
export async function installNativeRework(io, { avatar, code, nativeConfig, addActive = [], now = '' } = {}) {
  const card = await getCard(io, avatar);
  if (metaOf(card)) throw new Error('这张卡已经是本插件的副本，不能再改结构。要换就先撤回，再到原卡上做。');
  if (isObj(card.data.extensions) && isObj(card.data.extensions[ADDON_KEY])) throw new Error('这张卡装着 UP 附加，不能再改结构。');
  const world = await originalWorld(io, card);
  const inspection = inspectCard(card, { extraEntries: world.linkedEntries || undefined });
  if (!inspection.hasMvu) throw new Error('这张卡没有 MVU 变量结构，用不着改结构：直接装一套预设。');
  const originals = findSchemaScripts(card);
  if (!originals.length) throw new Error('这张卡的脚本库最外层没找到注册变量结构（registerMvuSchema）的脚本，插件没法改。');
  const files = await readReworkFiles(io.readFile);
  const notesBlock = extractNotesBlock(files.coreSchema);
  const chk = checkRework({ original: str(originals[0].content), code, notesBlock, addActive });
  if (!chk.ok) throw new Error(`改好的脚本没通过核对：${chk.errors.join('；')}`);
  if (typeof io.parseYaml !== 'function') throw new Error('读不了作者参数（这一版酒馆没有 YAML 解析）');
  const kit = parseKitEntries({ entries: [{ comment: '[mvu_kit][存档插件]原生附加', content: files.kit, disable: true }], parse: io.parseYaml, variables: null });
  if (kit.errors.length || !kit.config) throw new Error(`原生附加的作者参数有问题：${kit.errors.join('；')}`);
  const adapterConfig = mergeReworkConfig(nativeConfig, kit.config, addActive);
  const built = buildReworkComponents({ files, code, originals, addActive });

  // 到这里为止没有改过任何东西。下面开始写：先复制
  const dup = await io.post('/api/characters/duplicate', { avatar_url: avatar });
  if (!isObj(dup) || !dup.path) throw new Error('复制角色卡失败（酒馆没有返回副本的文件名），什么都没有改。');
  const target = dup.path;
  const copy = await getCard(io, target);
  const summaryMode = inspection.summary.findings.some(f => f.confidence === 'high') ? 'merge' : '';
  const plan = planInjection(copy, { components: built.components, summaryMode, inspection, adapterConfig, duplicatedFrom: avatar, now, disableScripts: built.disable });
  const after = plan.card;
  const ext = after.data.extensions;
  const worldName = worldNameFor(target);
  const versionBefore = typeof copy.data.character_version === 'string' ? copy.data.character_version : null;
  ext[META_KEY].shell = { world: worldName, previousWorld: world.previousWorld, hadWorldKey: world.hadWorldKey, versionBefore,
    hadBook: isObj(copy.data.character_book), bookName: str(copy.data.character_book && copy.data.character_book.name) };
  ext[META_KEY].nativeRework = { version: REWORK_VERSION, addActive: addActive.slice(), originals: originals.map(s => str(s.name) || str(s.id)) };
  if (isObj(after.data.character_book) && !isObj(after.data.character_book.extensions)) after.data.character_book.extensions = {};
  ext.world = worldName;
  after.data.character_version = [versionBefore, COPY_LABEL].filter(Boolean).join(' · ');
  const book = buildWorldEntries(after, world.linkedEntries, []);
  const backup = makeBackup(copy, { avatar: target, now });
  backup.data.extensions.world = world.previousWorld;
  const leftover = `副本「${target}」已经建好但没有写成功，可以在角色列表里直接删掉它；原卡没有被改动。`;
  try {
    await putBook(io, worldName, { entries: book.entries });
    await writeCard(io, target, copy, after);
  } catch (e) {
    await deleteOurWorld(io, worldName);
    throw new Error(`写入失败：${e.message || e}。${leftover}`);
  }
  // 读回来核对
  const back = await getCard(io, target);
  const m = metaOf(back);
  const scripts = ((back.data.extensions.tavern_helper || {}).scripts || []);
  const backWorld = await readWorld(io, worldName);
  const problems = [];
  if (!m || !isObj(m.nativeRework)) problems.push('卡里没有读到安装记录');
  if (!scripts.some(s => s && s.id === REWORK_SCRIPT_ID && s.enabled !== false)) problems.push('新的结构脚本没写上');
  if (scripts.some(s => s && built.disable.includes(str(s.id) || str(s.name)) && s.enabled !== false)) problems.push('原来的结构脚本没停用');
  if (str(back.data.extensions.world) !== worldName) problems.push('世界书没有绑上');
  if (!backWorld || backWorld.filter(isOurWorldEntry).length !== book.ours || backWorld.length !== book.total) problems.push('世界书条目数对不上');
  if (problems.length) throw new Error(`写完读回来核对不一致：${problems.join('、')}。${leftover}`);
  const notes = [
    `原卡没有被改动。改的是复制出来的副本，在角色列表里找「角色版本」一栏带「${COPY_LABEL}」的那张。`,
    `副本里原来的结构脚本「${originals.map(s => str(s.name) || str(s.id)).join('、')}」停用了（没删，撤回时恢复），换成「${REWORK_SCRIPT_NAME}」。`,
    `给副本单独建了一本世界书「${worldName}」（原来的 ${book.total - book.ours} 条 + 插件的 ${book.ours} 条：核心记事的初始变量和更新规则）；原来那本没有被改动。`,
    `适配配置（${adapterConfig.collections.length} 组对象，带记事${addActive.length ? `；${addActive.join('、')} 按「活跃」离场` : ''}）写进了副本。`,
  ];
  if (!world.linkedEntries && book.total > book.ours) notes.push('原卡没有绑定独立世界书，这次用的是卡里内嵌的那份条目。');
  return { target, targetName: nameOf(back), duplicatedFrom: avatar, worldName, notes, backup, adapterConfig, check: chk };
}
