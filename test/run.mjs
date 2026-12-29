// 离线测试：node test/run.mjs
// 不依赖 SillyTavern、不联网。模拟「一层楼一次变量更新」的过程，检查核心与 AI 助手模块。
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as core from '../core/core.mjs';
import * as ai from '../core/assistant.mjs';
import * as view from '../ui/viewer-data.mjs';
import * as kit from '../core/cardkit.mjs';
import * as set from '../core/settings.mjs';
import * as mvu from '../core/mvupreset.mjs';
import * as upd from '../core/updater.mjs';
import * as status from '../ui/status-data.mjs';
import * as host from '../shell/host.mjs';
import * as cardio from '../shell/cardio.mjs';
import * as rt from '../shell/runtime.mjs';
import * as inline from '../ui/inline.mjs';
import * as uid from '../core/uid.mjs';
import * as notesMod from '../core/notes.mjs';
import * as repairCore from '../core/repair.mjs';
import * as repairShell from '../shell/repair.mjs';
import * as dex from '../core/dex.mjs';
import * as evolve from '../core/evolve.mjs';
import * as dexPage from '../ui/dexpage.mjs';
import * as ask from '../core/modelask.mjs';
import * as modelShell from '../shell/model.mjs';
import * as native from '../ui/native.mjs';
import * as readMod from '../core/read.mjs';
import * as kitMod from '../core/kitentry.mjs';
import * as odMod from '../core/ondemand.mjs';
import * as duMod from '../core/dupes.mjs';
import * as vecMod from '../core/vector.mjs';
import * as vecShell from '../shell/vectors.mjs';
import * as rwMod from '../core/rework.mjs';
import * as fieldsMod from '../ui/fields.mjs';
import * as namesMod from '../ui/chatnames.mjs';
import * as uidMod from '../core/uid.mjs';
import * as replayMod from '../core/replay.mjs';
import * as pickMod from '../core/pick.mjs';
import * as schemaMod from '../core/schema.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const loadJson = p => JSON.parse(readFileSync(join(here, '..', p), 'utf8'));
const clone = v => JSON.parse(JSON.stringify(v));

let passed = 0;
const failures = [];
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; }, e => { failures.push(`${name}：${e.message}`); });
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}\n      期望 ${b}\n      实际 ${a}`);
}
function ok(cond, label) { if (!cond) throw new Error(label); }

/** 模拟外壳：执行一层楼的更新，返回这一层结束后的变量 */
function runFloor(ctx, floor, mutate, paths = []) {
  // 取这一层之前最近一次更新后的变量；中间没有更新的楼层沿用上一份
  let prev = ctx.initial;
  for (let f = floor - 1; f >= 0; f--) if (ctx.floors[f] !== undefined) { prev = ctx.floors[f]; break; }
  const before = clone(prev);
  const working = clone(before);
  const ref = core.resolveReferences({ store: ctx.store, config: ctx.config, variables: working, paths });
  core.applyRestores(working, ref.restore);
  mutate(working);
  const res = core.onUpdateEnded({ store: ctx.store, config: ctx.config, before, after: working, floor, readBack: ref.restore.map(r => ({ collection: r.collection, key: r.key })) });
  core.applyMerges(working, res.merge);
  core.applyEvictions(working, res.evict);
  ctx.floors[floor] = working;
  ctx.floors.length = floor + 1;
  return { ref, res, vars: working };
}

const skeleton = core.normalizeConfig(loadJson('test/样本/通用骨架.json'));
const uniphone = core.normalizeConfig(loadJson('test/样本/UniPhone.json'));

const initial = () => ({
  实体: {
    char00001: { 类型: '角色', 名称: '主角', 在场: true, 所在: 'loc00001' },
    char00057: { 类型: '角色', 名称: '守卫', 别称: [], 在场: true, 所在: 'loc00001',
      资源: { 生命: { 当前: 60, 上限: 60 } }, 态度: { char00001: { 好感: 42, 信任: 30 } } },
    item00031: { 类型: '物品', 名称: '铁钥匙', 在场: true, 所在: 'char00057' },
    item00032: { 类型: '物品', 名称: '钥匙扣', 在场: true, 所在: 'item00031' },
    loc00001: { 类型: '地点', 名称: '酒馆大厅', 在场: true, 所在: '' },
  },
  进程: { proc00001: { 名称: '寻找商队', 状态: '进行中', 进度: { 当前: 2, 目标: 5 } } },
});
// 下面这一批是「只在被删除、移出时才存」的旧做法（mirror 关掉）；每轮全量存档的测试在后面单独写
const legacy = c => ({ ...c, mirror: false });
const newCtx = () => ({ store: core.createStore(), config: legacy(skeleton.config), initial: initial(), floors: [] });

await test('示例配置都能通过检查', () => {
  eq(skeleton.errors, [], '通用骨架');
  eq(uniphone.errors, [], 'UniPhone');
});

await test('配置错误会被报出', () => {
  const r = core.normalizeConfig({ collections: [{ path: '' }, { path: '实体', keepRounds: -1 }, { path: '实体.子' }] });
  ok(r.config === null, '应判为不合格');
  ok(r.errors.some(e => e.includes('path 不能为空')), '应报空路径');
  ok(r.errors.some(e => e.includes('keepRounds')), '应报非法 keepRounds');
  ok(r.errors.some(e => e.includes('互相包含')), '应报路径互相包含');
});

await test('离场满 3 层后连同持有物一起存档并移出', () => {
  const ctx = newCtx();
  runFloor(ctx, 1, v => { v.实体.char00057.在场 = false; });
  let r = runFloor(ctx, 2, () => {});
  eq(r.res.evict, [], '第 2 层不应移出');
  r = runFloor(ctx, 3, () => {});
  eq(r.res.evict, [], '第 3 层不应移出');
  r = runFloor(ctx, 4, () => {});
  eq(r.res.evict.map(e => e.key).sort(), ['char00057', 'item00031', 'item00032'], '第 4 层移出守卫和他身上的东西');
  ok(!('char00057' in r.vars.实体) && !('item00032' in r.vars.实体), '变量里应已移除');
  ok('char00001' in r.vars.实体 && 'loc00001' in r.vars.实体, '主角和地点不应被移出');
  eq(core.getArchived(ctx.store, '实体', 'char00057').data.态度.char00001.好感, 42, '存档保留好感');
});

await test('离场后很快回来：不存档、不移出', () => {
  const ctx = newCtx();
  runFloor(ctx, 1, v => { v.实体.char00057.在场 = false; });
  runFloor(ctx, 2, v => { v.实体.char00057.在场 = true; });
  const r = runFloor(ctx, 5, () => {});
  eq(r.res.evict, [], '不应移出');
  eq(core.listArchived(ctx.store, ctx.config, r.vars), [], '仓库应为空');
});

await test('30 层后再登场：状态完整读回，持有物一并回来', () => {
  const ctx = newCtx();
  runFloor(ctx, 1, v => { v.实体.char00057.在场 = false; v.实体.char00057.态度.char00001.好感 = 55; });
  for (let f = 2; f <= 30; f++) runFloor(ctx, f, () => {});
  ok(!('char00057' in ctx.floors[30].实体), '第 30 层时守卫不在变量里');
  const r = runFloor(ctx, 31, v => { v.实体.char00057.在场 = true; }, ['实体.char00057.在场']);
  eq(r.ref.restore.map(x => x.key).sort(), ['char00057', 'item00031', 'item00032'], '读回三件');
  eq(r.vars.实体.char00057.态度.char00001.好感, 55, '好感恢复为离场时的值');
  eq(r.vars.实体.char00057.在场, true, '已在场');
  eq(r.vars.实体.item00032.所在, 'item00031', '归属链保持');
  ok(core.listArchived(ctx.store, ctx.config, r.vars).every(x => x.borrowed), '仓库里的这几份都标记为已借出');
});

await test('路径写成 /实体/xxx 也能识别；新对象列为 unknown', () => {
  const ctx = newCtx();
  const ref = core.resolveReferences({ store: ctx.store, config: ctx.config, variables: initial(),
    paths: ['/实体/新#1/名称', '实体.char00001.在场', '时空.时间'] });
  eq(ref.restore, [], '无读回');
  eq(ref.unknown.map(u => u.key), ['新#1'], '新对象');
});

await test('对象被别的脚本直接删掉：自动接住删除前的数据', () => {
  const ctx = newCtx();
  const r = runFloor(ctx, 1, v => { delete v.实体.char00057; });
  eq(r.res.archived, [{ collection: '实体', key: 'char00057', reason: 'removed' }], '存档原因是 removed');
  eq(core.getArchived(ctx.store, '实体', 'char00057').data.资源.生命.当前, 60, '保留删除前的数据');
});

await test('任务完成后按同样规则归档', () => {
  const ctx = newCtx();
  runFloor(ctx, 1, v => { v.进程.proc00001.状态 = '已完成'; });
  const r = runFloor(ctx, 4, () => {});
  eq(r.res.evict.map(e => e.key), ['proc00001'], '任务被移出');
});

await test('swipe：重新生成同一层会撤销那一层的存档', () => {
  const ctx = newCtx();
  runFloor(ctx, 1, v => { v.实体.char00057.在场 = false; });
  runFloor(ctx, 2, () => {});
  runFloor(ctx, 3, () => {});
  runFloor(ctx, 4, () => {});
  ok(core.getArchived(ctx.store, '实体', 'char00057'), '第 4 层已存档');
  const r = runFloor(ctx, 4, v => { v.实体.char00057.在场 = true; });
  eq(r.res.evict, [], '重新生成后没有移出');
  eq(core.getArchived(ctx.store, '实体', 'char00057'), null, '旧存档已撤销');
  ok('char00057' in r.vars.实体, '守卫仍在变量里');
});

await test('删楼：rollback 丢弃该层及之后的记录', () => {
  const ctx = newCtx();
  runFloor(ctx, 1, v => { delete v.实体.item00032; });
  runFloor(ctx, 2, v => { delete v.实体.item00031; });
  core.rollback(ctx.store, 2);
  eq(core.listArchived(ctx.store, ctx.config, {}).map(x => x.key), ['item00032'], '只剩第 1 层的存档');
});

await test('存档是完整的轨迹：每次都留，不再只留最近 3 份', () => {
  const ctx = newCtx();
  for (let f = 1; f <= 5; f++) {
    runFloor(ctx, f, v => {
      if (f % 2) delete v.实体.item00032;
      else v.实体.item00032 = { 类型: '物品', 名称: '钥匙扣', 在场: true, 所在: '', 备注: f };
    });
  }
  runFloor(ctx, 6, v => { v.实体.item00032 = { 类型: '物品', 名称: '钥匙扣', 在场: true, 所在: '' }; });
  runFloor(ctx, 7, v => { delete v.实体.item00032; });
  runFloor(ctx, 8, v => { v.实体.item00032 = { 类型: '物品', 名称: '钥匙扣', 在场: true, 所在: '' }; });
  runFloor(ctx, 9, v => { delete v.实体.item00032; });
  eq(core.getTimeline(ctx.store, '实体', 'item00032').map(s => s.floor), [1, 3, 5, 7, 9], '五次删除都留着');
  eq(core.getArchived(ctx.store, '实体', 'item00032', 5).data.备注, 4, '能取到第 5 层时的样子');
  ok(!('snapshotKeep' in ctx.config) && core.normalizeConfig({ collections: [], snapshotKeep: 3 }).errors.length === 0, '旧配置里的 snapshotKeep 不再生效，写了也不报错');
});

await test('存档轨迹：只记改了哪几项，按需拼出任意一层的样子；回退后从整份存底重算', () => {
  const config = core.normalizeConfig({ checkpointEvery: 3, collections: [{ id: '人', path: '人', nameField: '名称' }] }).config;
  const store = core.createStore();
  let prev = { 人: {} };
  const step = (floor, fn) => { const next = clone(prev); fn(next); core.onUpdateEnded({ store, config, before: prev, after: next, floor }); prev = next; };
  step(1, v => { v.人.a1 = { 名称: '艾莉娅', 好感: 10, 位置: '码头', 标签: ['船长'], 资源: { 金: 5, 银: 1 } }; });
  step(2, v => { v.人.a1.好感 = 12; });
  step(3, v => { v.人.a1.位置 = '酒馆'; v.人.a1.标签.push('老友'); });
  step(4, () => {});
  step(5, v => { delete v.人.a1.资源.银; v.人.a1.秘密 = '欠债'; });
  step(6, v => { v.人.a1.好感 = 20; });
  step(7, v => { v.人.a1.好感 = 21; });
  const tl = core.getTimeline(store, '人', 'a1');
  eq(tl.map(n => [n.floor, n.full]), [[1, true], [2, false], [3, false], [5, true], [6, false], [7, false]], '没变化的第 4 层不记；只记改动的节点攒满 3 个就存一份整份');
  eq(tl[2].changed, [{ path: '位置', removed: false }, { path: '标签', removed: false }], '时间线写明这一层改了哪几项；列表整份替换');
  const entry = store.objects.人.a1;
  ok(!('full' in entry.nodes[1]) && JSON.stringify(entry.nodes[1]).length < JSON.stringify(entry.nodes[0]).length, '改动节点比整份小');
  eq(core.getArchived(store, '人', 'a1', 3).data, { 名称: '艾莉娅', 好感: 12, 位置: '酒馆', 标签: ['船长', '老友'], 资源: { 金: 5, 银: 1 } }, '第 3 层：从第 1 层的整份叠两步');
  eq(core.getArchived(store, '人', 'a1', 4).floor, 3, '第 4 层没变化：就是第 3 层的样子');
  eq(core.getArchived(store, '人', 'a1').data, prev.人.a1, '最新一份和变量里一模一样');
  eq(core.stateAt(entry).data, entry.head, '从节点重算的结果和直接存着的最新一份一致');
  core.rollback(store, 6);
  eq([core.getTimeline(store, '人', 'a1').map(n => n.floor), core.getArchived(store, '人', 'a1').data.好感, core.getArchived(store, '人', 'a1').data.秘密], [[1, 2, 3, 5], 12, '欠债'], '删到第 6 层：后面的节点丢掉，最新一份重算回第 5 层的样子');
  core.rollback(store, 1);
  eq(store.objects.人, undefined, '删到第 1 层：整个对象没了');
});

await test('存档轨迹：旧仓库（每个对象几份整份快照）自动迁移，数据不丢', () => {
  const old = { version: 1, objects: { 人: { a1: { name: '老周', aliases: [], snapshots: [{ floor: 3, reason: 'absent', data: { 好感: 1 } }, { floor: 9, reason: 'removed', data: { 好感: 2 } }] } } }, backups: [], log: [] };
  eq(core.getArchived(old, '人', 'a1').data.好感, 2, '迁移前也读得到');
  core.repairStore(old);
  eq([old.version, 'snapshots' in old.objects.人.a1, core.getTimeline(old, '人', 'a1').map(n => [n.floor, n.reason, n.full]), old.objects.人.a1.head], [2, false, [[3, 'absent', true], [9, 'removed', true]], { 好感: 2 }], '每份快照变成一个整份节点，最新一份就是最后那份');
  eq(core.getArchived(old, '人', 'a1', 3).data.好感, 1, '旧的那份还在');
});

await test('备份：只备份存档对象，按编号合并，只留 3 份；没有适配的卡不存任何东西（第 0 档已取消）', () => {
  ok(core.DEFAULTS.backupKeep === 3, '默认只留 3 份');
  const config = core.normalizeConfig({ backupInterval: 2, collections: [{ id: '人', path: '人' }] }).config;
  const ctx = { store: core.createStore(), config, initial: { 人: { a: { v: 0 } }, 别的: { 结构: 1 } }, floors: [] };
  runFloor(ctx, 1, () => {});
  runFloor(ctx, 2, v => { v.人.a.v = 2; v.别的.结构 = 2; });
  eq(core.getBackup(ctx.store, 2), { 人: { a: { v: 2 } } }, '只有存档对象，不带变量库里别的东西');
  runFloor(ctx, 3, v => { v.人.b = { v: 3 }; });
  runFloor(ctx, 4, v => { v.人.a.v = 4; });
  eq(core.getBackup(ctx.store, 4), { 人: { a: { v: 4 }, b: { v: 3 } } }, '已有的编号换成最新，新的直接写进去');
  ctx.store.objects.人 = {}; // 假设仓库坏了，对象丢了；b 也已经不在变量里
  delete ctx.floors[4].人.b;
  for (let f = 5; f <= 8; f++) runFloor(ctx, f, () => {});
  eq(core.listBackups(ctx.store).map(b => b.floor), [4, 6, 8], '只留最近 3 份');
  eq([core.getBackup(ctx.store, 6).人.b, core.getArchived(ctx.store, '人', 'b')], [{ v: 3 }, null], '合并是从上一份备份出发的：仓库里丢了的对象，备份里还在');
  const none = { store: core.createStore(), config: core.defaultConfig(), initial: { 任意: { 结构: 1 } }, floors: [] };
  for (let f = 1; f <= 40; f++) runFloor(none, f, v => { v.任意.结构 = f; });
  eq([Object.keys(none.store.objects).length, core.listBackups(none.store)], [0, []], '没有对象集合：什么都不存，也不做空备份');
});

/** 删楼测试用：第 1~last 层每层改一次 人.a.v，并写一条摘要；每层的消息标识是 s+楼层号 */
function floorsWithSigs(last, extra = {}) {
  const config = core.normalizeConfig({ collections: [{ id: '人', path: '人' }], notes: {}, ...extra }).config;
  const store = core.createStore();
  let prev = { 人: { a: { v: 0 } }, 记事: { 摘要: [] } };
  for (let f = 1; f <= last; f++) {
    const next = clone(prev);
    next.人.a.v = f;
    next.记事.摘要 = [`第${f}层的事`];
    core.onUpdateEnded({ store, config, before: prev, after: next, floor: f, sig: `s${f}` });
    notesMod.collectNotes({ store, config, stat: next, floor: f });
    prev = next;
  }
  return { store, config };
}

await test('摘要按楼层编号：f+楼层号；同一层两条接 -2；旧仓库的摘要补上编号；备份里带摘要', () => {
  const { store } = floorsWithSigs(4, { backupInterval: 4 });
  eq(store.notes.summaries.map(s => s.id), ['f00001', 'f00002', 'f00003', 'f00004'], '编号就是楼层号');
  eq(Object.keys(core.getBackup(store, 4)[core.SUMMARY_BACKUP_KEY]), ['f00001', 'f00002', 'f00003'], '备份里有摘要，按编号合并（这一层的摘要在备份之后才收进来，下一次备份带上）');
  const taken = new Set(['f00007']);
  eq(notesMod.summaryId(7, taken), 'f00007-2', '同一层第二条');
  const old = core.createStore();
  old.notes = { summaries: [{ floor: 6, text: '甲', uids: [] }, { floor: 6, text: '乙', uids: [] }, { floor: 8, text: '丙', uids: [] }], marks: [] };
  notesMod.repairNotes(old);
  eq(old.notes.summaries.map(s => s.id), ['f00006', 'f00006-2', 'f00008'], '旧仓库的摘要按所在楼层补编号');
});

await test('删了中间楼层：认出删的是哪几层，存档变化不丢，摘要标记，之后的楼层号对齐，新摘要编号接着原来的往下排', () => {
  const { store, config } = floorsWithSigs(8);
  // 删掉第 4、5 层：酒馆把后面的往前挪，第 6 层变成第 4 层……
  const r = core.reconcileFloors(store, ['x0', 's1', 's2', 's3', 's6', 's7', 's8'], 7, config);
  eq([r.mode, r.deleted, r.summaries, r.at], ['middle', [4, 5], ['f00004', 'f00005'], 3], '认出删的是第 4、5 层，对应两条摘要');
  eq(core.getTimeline(store, '人', 'a').map(n => n.floor), [1, 2, 3, 4, 5, 6], '楼层号换成新的');
  eq([core.getArchived(store, '人', 'a', 3).data.v, core.getArchived(store, '人', 'a').data.v], [5, 8], '被删两层里的变化挪到前面最近一层（第 3 层），不丢；最新一份不变');
  eq(store.notes.summaries.map(s => [s.id, s.floor, !!s.gone]), [['f00001', 1, false], ['f00002', 2, false], ['f00003', 3, false], ['f00004', 3, true], ['f00005', 3, true], ['f00006', 4, false], ['f00007', 5, false], ['f00008', 6, false]], '摘要编号不变；删掉的两层的摘要标为已删除');
  eq([store.gaps.length, store.gaps[0].floors, store.floorSigs], [1, [4, 5], { 1: 's1', 2: 's2', 3: 's3', 4: 's6', 5: 's7', 6: 's8' }], '记下哪一段没了；楼层标识换成新的楼层号');
  notesMod.collectNotes({ store, config, stat: { 记事: { 摘要: ['新的一层'] } }, floor: 7 });
  eq(store.notes.summaries.at(-1).id, 'f00009', '之后的新摘要按原来的楼层顺序编号：编号断开的地方就是删掉的那一段');
  core.rollback(store, 6);
  eq(core.getArchived(store, '人', 'a').data.v, 7, '之后换 swipe、删末尾，按新的楼层号回退，不会删错');
  const vm = view.buildViewModel({ store, config });
  const g = vm.archive.groups.find(x => x.id === view.SUMMARY_GROUP);
  ok(g && g.items.some(i => i.key === 'f00004' && i.gone && i.name.startsWith('（楼层已删除）')), '查看页的「摘要」组里看得到，删掉的那几条标出来');
  ok(view.getSnapshot(store, view.SUMMARY_GROUP, 'f00004').data.说明.includes('被删除'), '点开能看到说明');
});

await test('删楼：只删末尾照旧回退；没有楼层标识的旧仓库也照旧', () => {
  const { store, config } = floorsWithSigs(8);
  const r = core.reconcileFloors(store, ['x0', 's1', 's2', 's3', 's4'], 5, config);
  eq([r.mode, core.getTimeline(store, '人', 'a').map(n => n.floor), store.notes.summaries.length, store.gaps.length], ['tail', [1, 2, 3, 4], 4, 0], '末尾 4 层删掉：那几层的记录撤销，不算缺口');
  const old = floorsWithSigs(6).store;
  old.floorSigs = {};
  eq([core.reconcileFloors(old, ['a', 'b', 'c'], 3, config).mode, core.getTimeline(old, '人', 'a').map(n => n.floor)], ['tail', [1, 2]], '旧仓库没有标识：按剩下的楼层数回退');
});

await test('自动存档：外壳给了消息标识时，删中间楼层会对齐，控制台能查到', () => {
  const h = fakeHost(core.normalizeConfig({ collections: [{ id: '角色', path: '角色' }] }).config, { 角色: { 艾莉娅: { 好感: 30 } } });
  h.host.getFloorSig = f => `m${f}`;
  for (let f = 1; f <= 6; f++) h.turn(f, [], s => { s.角色.艾莉娅.好感 = 30 + f; });
  eq(Object.keys(h.saved.floorSigs).length, 6, '每一层的标识都记下了');
  h.host.getChatSigs = () => ['m0', 'm1', 'm2', 'm5', 'm6'];
  const toasts = [];
  h.host.notify = (level, msg) => toasts.push([level, msg]);
  const r = h.rt.onDeleted(5);
  eq([r.mode, r.deleted, h.rt.gaps().map(g => g.floors), core.getArchived(h.saved, '角色', '艾莉娅').data.好感], ['middle', [3, 4], [[3, 4]], 36], '删了第 3、4 层：对齐，记下缺口，存档不丢');
  ok(toasts.length === 1 && toasts[0][0] === 'warning' && toasts[0][1].includes('第 3、4 层'), '删中间楼层时弹一条提示，说清是哪几层');
});

await test('删楼：/del N 一条一条删，等删完再对齐，不误记成删了中间楼层（已知问题 12）', () => {
  const h = fakeHost(core.normalizeConfig({ collections: [{ id: '角色', path: '角色' }] }).config, { 角色: { 艾莉娅: { 好感: 30 } } });
  const timers = new Map();
  let nextId = 1;
  h.host.setTimer = (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; };
  h.host.clearTimer = id => { timers.delete(id); };
  h.rt = rt.createRuntime(h.host);
  const fire = () => { const all = [...timers.values()]; timers.clear(); all.forEach(t => t.fn()); };
  h.host.getFloorSig = f => `m${f}`;
  for (let f = 1; f <= 6; f++) h.turn(f, [], s => { s.角色.艾莉娅.好感 = 30 + f; });
  const sigsUpTo = n => Array.from({ length: n + 1 }, (_, i) => `m${i}`);
  // 酒馆删第 5 层（从前往后）：这一刻第 6 层还在，看上去像中间少了一层
  const mid = clone(h.saved);
  eq(core.reconcileFloors(mid, [...sigsUpTo(4), 'm6'], 6, h.config).mode, 'middle', '（对照）删到一半那一刻马上对齐，就会当成删了中间楼层');
  h.host.getChatSigs = () => [...sigsUpTo(4), 'm6'];
  const writes = h.writes;
  eq(h.rt.onDeletedLater(6), { pending: true }, '第一条删除：先攒着');
  h.host.getChatSigs = () => sigsUpTo(4);
  h.rt.onDeletedLater(5);
  eq([h.writes - writes, timers.size, [...timers.values()][0].ms], [0, 1, rt.DELETE_SETTLE_MS], '第二条删除：只重新计时，仓库还没动');
  fire();
  eq([h.writes - writes, h.saved.gaps.length, (h.saved.notes && h.saved.notes.offset) || 0, core.getArchived(h.saved, '角色', '艾莉娅').data.好感, Math.max(...Object.keys(h.saved.floorSigs).map(Number))],
    [1, 0, 0, 34, 4], '删完再对齐：当成只删了末尾，第 5、6 层撤销，没有假缺口、编号不错开');
  ok(!h.logs.some(l => l.includes('中间楼层被删除')), '不提示「中间楼层被删除」');

  // 还没到时间就要用仓库（生成、换 swipe、看控制台）：先对齐
  for (let f = 5; f <= 6; f++) h.turn(f, [], s => { s.角色.艾莉娅.好感 = 40 + f; });
  h.host.getChatSigs = () => sigsUpTo(5);
  h.rt.onDeletedLater(6);
  h.rt.onGenerate();
  eq([timers.size, core.getArchived(h.saved, '角色', '艾莉娅').data.好感, h.rt.flushDeleted()], [0, 45, null], '生成前先把攒着的删楼对齐，计时取消；再 flush 没事可做');
  h.host.getChatSigs = () => sigsUpTo(4);
  h.rt.onDeletedLater(5);
  const w2 = h.writes;
  h.rt.reload();
  eq([timers.size, h.writes - w2, h.rt.flushDeleted()], [0, 0, null], '换聊天：攒着的丢掉，不往新聊天里写');
});

await test('打开聊天时：仓库比聊天多出来的那一段回退掉（从别的聊天分出来的分支、检查点；已知问题 11）', () => {
  const { store, config } = floorsWithSigs(8);
  const branch = clone(store);
  eq(core.alignToChat(branch, ['s0', 's1', 's2', 's3', 's4', 's5'], 6), { from: 6, to: 8 }, '分支只有第 0–5 层：回退第 6–8 层');
  eq([core.getTimeline(branch, '人', 'a').map(n => n.floor), branch.notes.summaries.every(s => s.floor < 6), Math.max(...Object.keys(branch.floorSigs).map(Number))], [[1, 2, 3, 4, 5], true, 5], '存档轨迹、摘要、楼层标识都只剩第 5 层以前的');
  eq(core.alignToChat(branch, ['s0', 's1', 's2', 's3', 's4', 's5'], 6), null, '对齐过了再打开：不动');
  const same = clone(store);
  eq(core.alignToChat(same, ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'], 9), null, '聊天和仓库一样长：不动');
  eq(core.alignToChat(same, ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'], 10), null, '聊天比仓库长（刚生成了一层、还没更新）：不动');
  eq([core.alignToChat(same, ['s0', 's1', 's4', 's5'], 4), core.getTimeline(same, '人', 'a').length], [null, 8], '标识对不上（删了中间楼层、换了聊天）：不在这里动，留给删楼那条路');
  const old = clone(store);
  old.floorSigs = {};
  eq(core.alignToChat(old, ['a', 'b'], 2), null, '旧仓库没有标识：不动');

  // 外壳：换聊天后第一次用仓库时对齐，存回去，控制台能看到
  const h = fakeHost(core.normalizeConfig({ collections: [{ id: '角色', path: '角色' }] }).config, { 角色: { 艾莉娅: { 好感: 30 } } });
  h.host.getFloorSig = f => `m${f}`;
  for (let f = 1; f <= 6; f++) h.turn(f, [], s => { s.角色.艾莉娅.好感 = 30 + f; });
  h.host.getChatSigs = () => ['m0', 'm1', 'm2', 'm3'];
  h.rt.reload();
  const writes = h.writes;
  eq(h.rt.open(), { from: 4, to: 6 }, '换聊天后马上读一次仓库就对齐（不等下一次生成，查看页一打开就是对齐以后的）');
  h.rt.notes();
  eq([h.rt.status().aligned, h.writes - writes, core.getArchived(h.saved, '角色', '艾莉娅').data.好感], [{ from: 4, to: 6 }, 1, 33], '分支开在第 3 层：回退第 4–6 层并存回去，存档里是第 3 层的样子');
  ok(h.logs.some(l => l.startsWith('info:这段聊天的存档记到了第 6 层，聊天只有 4 层')), '记一条日志');
  h.rt.reload();
  h.rt.notes();
  eq([h.rt.status().aligned, h.writes - writes], [null, 1], '再打开：不再动');
});

await test('召回：提到名字或别名时找出存档；在场的不召回', () => {
  const ctx = newCtx();
  ctx.initial.实体.char00057.别称 = ['约翰'];
  runFloor(ctx, 1, v => { delete v.实体.char00057; });
  const vars = ctx.floors[1];
  eq(core.recall({ store: ctx.store, config: ctx.config, variables: vars, text: '我想去找约翰问问' }).map(h => h.key), ['char00057'], '别名命中');
  eq(core.recall({ store: ctx.store, config: ctx.config, variables: vars, text: '今天天气不错' }), [], '没提到不召回');
  eq(core.recall({ store: ctx.store, config: ctx.config, variables: vars, text: '主角推开门' }), [], '在场对象不召回');
  const text = core.formatRecall(core.recall({ store: ctx.store, config: ctx.config, variables: vars, text: '守卫在哪' }), ctx.config);
  ok(text.startsWith('守卫（char00057）｜第 1 层存档：'), '格式带名称与编号');
  ok(text.includes('"态度"') && text.includes('"所在"'), '完整一档带全部字段（recallFields 改成简要一档用，第 22 条）');
});

// ───────── 第 22 条：读取口、三层读取 ─────────
const readFixture = (recall = {}) => {
  const config = core.normalizeConfig({
    collections: [
      { id: '地点', path: '地点', nameField: '名称', uidPrefix: 'loc' },
      { id: '角色', path: '角色', nameField: '名称', aliasField: '公开名号', uidPrefix: 'char', briefFields: ['身份'] },
      { id: '物品', path: '物品', nameField: '名称', uidPrefix: 'item' },
    ],
    recall,
  }).config;
  const store = core.createStore();
  const put = (col, key, data) => core.recordObject(store, config, col, key, data, 1, 'absent');
  put('地点', 'loc00001', { 名称: '苍穹界', 类型: '世界', 归属: [] });
  put('地点', 'loc00002', { 名称: '东洲', 类型: '洲际', 归属: ['loc00001'] });
  put('地点', 'loc00003', { 名称: '青州', 类型: '疆域', 归属: ['loc00002'], $meta: { 备注: '给脚本看的' } });
  put('地点', 'loc00004', { 名称: '临江城', 现状: '繁华', 归属: ['loc00003'] });
  put('角色', 'char00002', { 名称: '柳青', 公开名号: ['青衣客'], 身份: '剑客', 好感: 30, $私: 1 });
  put('物品', 'item00001', { 名称: '青锋剑', 归属: ['char00002'], 来历: 'loc00003' });
  const variables = { 角色: { char00001: { 名称: '主角', 所在地: 'loc00004' } }, 地点: {}, 物品: {} };
  return { config, store, variables };
};

await test('快照诊断区分空库、缺号、上下文异常，旧读取口维持原行为', () => {
  const f = readFixture();
  let current = null;
  const api = readMod.createReadApi(() => current);
  const status = () => api.diagnose('char00002').status;
  eq(status(), 'not-ready');
  current = { config: null };
  eq(status(), 'unconfigured');
  current = { ...f, store: core.createStore() };
  eq(status(), 'empty');
  eq(api.get('char00001').source, 'variables');
  current = f;
  eq(api.diagnose('char00001').status, 'miss');
  eq(api.diagnose('char00002'), { status: 'hit', collection: '角色', floor: 1 });
  eq(api.diagnose(' ').status, 'invalid');
  const broken = readMod.createReadApi(() => { throw Error('模拟异常'); });
  eq(broken.get('char00002'), null);
  eq(broken.diagnose('char00002'), { status: 'error' });
});

await test('快照诊断直接读当前聊天，不触发分支整理或写入', () => {
  const f = readFixture();
  let raw = JSON.stringify(f.store), writes = 0;
  const runtime = rt.createRuntime({
    getConfig: () => f.config,
    readSnapshotStore: () => host.readStore({ variables: { [host.STORE_KEY]: raw } }, { strict: true }),
    readStore: () => { throw Error('不应打开写入流程'); },
    writeStore: () => { writes++; },
  });
  const api = runtime.readApi();
  eq(api.diagnose('char00002').status, 'hit');
  raw = '{';
  eq(api.diagnose('char00002').status, 'error');
  eq(host.readStore({ variables: { [host.STORE_KEY]: raw } }).objects, {});
  raw = core.createStore();
  eq(api.diagnose('char00002').status, 'empty');
  eq(writes, 0);
});

await test('读取口：按编号取最新状态，三个档位，去掉 $ 字段', () => {
  const f = readFixture();
  const api = readMod.createReadApi(() => f);
  const q = api.get('loc00003');
  eq([q.name, q.source, q.floor, q.tier, q.data], ['青州', 'archive', 1, 'full', { 名称: '青州', 类型: '疆域', 归属: ['loc00002'] }], '存档里的：完整一档，没有 $meta');
  eq([api.get('char00001').source, api.get('char00001').floor], ['variables', null], '变量里的先看变量');
  eq(api.get('char00002', 'brief').data, { 身份: '剑客' }, '简要：集合写的 briefFields');
  eq(api.get('loc00004', 'brief').data, { 现状: '繁华' }, '简要：没写就按命名约定找（类型、现状……对象里有的）');
  const a = api.get('char00002', 'anchor');
  eq([a.data, a.aliases], [undefined, ['青衣客']], '锚点：不带内容，带公开名号');
  eq(api.get('nope00001'), null, '查不到给 null');
});

await test('读取口：顺着归属拼链、列下级、按名字查', () => {
  const f = readFixture();
  const api = readMod.createReadApi(() => f);
  eq(api.chain('loc00004').map(o => o.name), ['苍穹界', '东洲', '青州', '临江城'], '世界 → 洲际 → 疆域 → 城市');
  eq(api.chain('loc00004').map(o => o.tier), ['brief', 'brief', 'brief', 'brief'], '链默认简要');
  eq(api.children('loc00003').map(o => o.key), ['loc00004'], '下级');
  eq(api.find('青衣客').map(o => o.key), ['char00002'], '按公开名号查');
  core.recordObject(f.store, f.config, '地点', 'loc00009', { 名称: '甲', 归属: ['loc00010'] }, 1, 'absent');
  core.recordObject(f.store, f.config, '地点', 'loc00010', { 名称: '乙', 归属: ['甲'] }, 1, 'absent');
  eq(api.chain('loc00009').map(o => o.name), ['乙', '甲'], '归属绕回来就停；归属写名字也认');
  const text = api.format(api.chain('loc00004'));
  ok(text.split('\n')[3] === '临江城（loc00004）｜第 1 层存档（简要）：{"现状":"繁华"}', `排成文字：${text}`);
  ok(api.format('loc00003', 'anchor') === '青州（loc00003）｜已存档', '编号也能直接排，档位可以指定');
  const none = readMod.createReadApi(() => null);
  eq([none.get('loc00001'), none.chain('loc00001'), none.format('loc00001')], [null, [], ''], '没打开聊天、没有配置：给空的，不报错');
});

await test('三层读取：点名的给完整，往外按层给简要、锚点，按条数限制、不截断', () => {
  const f = readFixture({ depthFull: 1, depthBrief: 1 });
  const r = readMod.buildRecall({ ...f, text: '柳青来了' });
  eq(r.items.map(it => [it.name, it.tier, it.layer]), [['柳青', 'full', 1], ['青锋剑', 'brief', 2], ['青州', 'anchor', 3], ['东洲', 'anchor', 4], ['临江城', 'anchor', 4], ['苍穹界', 'anchor', 5]], '柳青 → 她的剑（下级）→ 剑的来历 → 青州的上级和下级 → 再往上');
  ok(!r.items.some(it => it.key === 'char00001'), '在变量里的主角不放');
  const text = core.formatRecall(r, f.config);
  ok(text.includes('柳青（char00002）｜第 1 层存档：{"名称":"柳青","公开名号":["青衣客"],"身份":"剑客","好感":30}'), `完整一档不带 $ 字段：${text}`);
  ok(text.includes('青锋剑（item00001）｜和 柳青 有关｜第 1 层存档（简要）\n'), '简要一档没有简要字段时不写空的 {}；写明从谁关联过来');
  ok(text.includes('青州（loc00003）｜和 青锋剑 有关｜已存档'), '锚点一档只给名称和编号');
});

await test('三层读取：每档限个数，多的写「等，共 M 个」；玩家刚发的消息里点名的排前面', () => {
  const f = readFixture({ full: 1, brief: 0, anchor: 2 });
  const r = readMod.buildRecall({ ...f, text: '柳青说临江城很远', latest: '临江城很远' });
  eq(r.items.filter(it => it.tier === 'full').map(it => it.name), ['临江城'], '完整只放 1 个：玩家刚提到的临江城排前面');
  eq([r.omitted.full, r.omitted.brief, r.omitted.anchor, r.items.map(it => it.name)], [3, 1, 0, ['临江城', '苍穹界']], '没放的记总数（柳青、青州、青锋剑放不下完整，东洲放不下简要），往外走照常');
  const text = core.formatRecall(r, f.config);
  ok(text.includes('……完整资料这一档还有 3 个没放（等，共 4 个）') && text.includes('……简要资料这一档还有 1 个没放（等，共 1 个）') && !text.includes('名称这一档'), `结尾写明没放的：${text}`);
  eq(readMod.buildRecall({ ...f, text: '今天天气不错' }).items, [], '没点名就不放');
  const legacy = core.normalizeConfig({ collections: [], recall: { limit: 3, maxChars: 600 } });
  eq([legacy.errors, legacy.config.recall.full, 'maxChars' in legacy.config.recall], [[], 3, false], '旧配置：limit 当完整的个数；maxChars 不再起作用，写了也不报错');
  const idx = readFixture({ mode: 'index' });
  eq(core.formatRecall(readMod.buildRecall({ ...idx, text: '柳青' }), idx.config), '柳青（char00002）｜已存档', '只放名称和编号：只列点名的，不往外走');
});

await test('<图鉴> 也去掉 $ 开头的字段', () => {
  const cfg = core.normalizeConfig({ collections: [], dex: { enabled: true } }).config;
  const out = dex.formatDex({ templates: [{ id: 'dex00001', name: '守卫', data: { 身份: '守卫', $meta: 1, 装备: { 武器: '长枪', $x: 2 } } }], named: [{ name: '老王', collection: '角色', data: { 身份: '茶摊老板', $私: 1 } }] }, cfg);
  ok(!out.text.includes('$') && out.text.includes('"武器":"长枪"') && out.text.includes('茶摊老板'), out.text);
});

// ───────── 第 22d 条：作者参数写在世界书 [mvu_kit] 条目里 ─────────
let yamlParse = null;
try { const y = await import('yaml'); yamlParse = t => (y.parse || y.default.parse)(t); } catch { /* 找不到 yaml 包时下面用 JSON（JSON 也是 YAML） */ }
const kitParse = yamlParse || (t => JSON.parse(t));
const kitE = (comment, content, disable = true) => ({ comment, content, disable });
const KIT_MAIN = yamlParse ? `# 卡作者参数
角色:                 # 和变量里的「角色」完全一样
  名称字段: 名称
  公开名号字段: 公开名号
  活跃字段: 活跃
  编号前缀: char
  简要字段: [身份, 状态]
记事.总结:
  名称字段: 名称
  投递口: 是
  编号前缀: sum
插件设置:
  读取: { 完整: 3, 简要: 6, 锚点: 9, 方式: 只放名称和编号 }
  隐藏楼层: { 打开: true, 保留层数: 8 }
  存档: { 迟到读回: 被删除的也补, 移出时机: 玩家发消息时 }
` : JSON.stringify({ 角色: { 名称字段: '名称', 公开名号字段: '公开名号', 活跃字段: '活跃', 编号前缀: 'char', 简要字段: ['身份', '状态'] }, '记事.总结': { 名称字段: '名称', 投递口: '是', 编号前缀: 'sum' }, 插件设置: { 读取: { 完整: 3, 简要: 6, 锚点: 9, 方式: '只放名称和编号' }, 隐藏楼层: { 打开: true, 保留层数: 8 }, 存档: { 迟到读回: '被删除的也补', 移出时机: '玩家发消息时' } } });

await test('[mvu_kit] 条目：中文参数名换成适配配置，按版块名对应变量', () => {
  const r = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit] 配置', KIT_MAIN), kitE('别的条目', '角色: 乱写')], parse: kitParse, variables: { 角色: {}, 记事: { 总结: [] } } });
  eq([r.found, r.errors, r.warnings], [1, [], []], '只认带标记的那条；没有错、没有提醒');
  eq(r.config.collections, [
    { id: '角色', path: '角色', nameField: '名称', aliasField: '公开名号', presence: { field: '活跃' }, uidPrefix: 'char', briefFields: ['身份', '状态'] },
    { id: '总结', path: '记事.总结', nameField: '名称', inbox: true, uidPrefix: 'sum' },
  ], '版块名就是路径；编号用最后一段（「记事.总结」→「总结」，旧存档接得上）；是／否认得');
  const c = core.normalizeConfig(r.config).config;
  eq([c.recall.full, c.recall.brief, c.recall.anchor, c.recall.mode, c.hide.enabled, c.hide.keep, c.lateRestore, c.sweep], [3, 6, 9, 'index', true, 8, 'all', 'user'], '插件设置下的几组、选项的中文值都换对了');
  ok(!!yamlParse, '（本机找得到 yaml 包，上面用的是真 YAML 写法，带注释）');
});

await test('[mvu_kit] 条目：标记全角半角都认；可以拆成几条；同一版块写两次算冲突', () => {
  const parts = [kitE('［mvu_kit］角色', JSON.stringify({ 角色: { 名称字段: '名称' } })), kitE('[mvu_kit] 设置', JSON.stringify({ 插件设置: { 读取: { 完整: 2 } } }))];
  const r = kitMod.parseKitEntries({ entries: [...parts, kitE('mvu_kit 没有方括号', '{}')], parse: kitParse });
  eq([r.found, r.errors, r.config.collections.length, r.config.recall.full], [2, [], 1, 2], '全角的认，没有方括号的不认；两条合在一起');
  const dup = kitMod.parseKitEntries({ entries: [...parts, kitE('[mvu_kit] 又一份', JSON.stringify({ 角色: { 名称字段: '名字' }, 插件设置: { 读取: { 简要: 3 } } }))], parse: kitParse });
  eq(dup.config, null, '冲突时这几条都不用');
  ok(dup.errors.some(m => m.includes('版块「角色」在条目「［mvu_kit］角色」和「[mvu_kit] 又一份」里都写了')) && dup.errors.some(m => m.includes('「插件设置.读取」')), dup.errors.join('；'));
});

await test('[mvu_kit] 条目：写错的地方说清楚，不猜', () => {
  const bad = (doc, label) => kitMod.parseKitEntries({ entries: [kitE('[mvu_kit]', typeof doc === 'string' ? doc : JSON.stringify(doc))], parse: kitParse });
  const r1 = bad({ 角色: { 名字字段: '名称' } });
  ok(r1.config === null && r1.errors[0].includes('「名字字段」不是认得的参数（可以写：显示名、名称字段'), r1.errors.join('；'));
  const r2 = bad({ 插件设置: { 读取: { 方式: '全放' } } });
  ok(r2.errors[0].includes('「方式」只能写：放存档内容／只放名称和编号／不放'), r2.errors.join('；'));
  const r3 = bad({ 插件设置: { 声音: {} } });
  ok(r3.errors[0].includes('「声音」不是认得的组'), r3.errors.join('；'));
  const r4 = bad('{ 角色: ');
  ok(r4.errors[0].startsWith('条目「[mvu_kit]」的内容不是正确的 YAML'), r4.errors.join('；'));
  const r5 = bad({ 角色: { 编号前缀: 'c' } });
  ok(r5.errors.some(m => m.startsWith('检查没通过：') && m.includes('uidPrefix')), `最后还过一遍配置检查：${r5.errors.join('；')}`);
  const r6 = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit]', JSON.stringify({ 人物: { 名称字段: '名称' } }), false)], parse: kitParse, variables: { 角色: {} } });
  ok(r6.config && r6.warnings.some(m => m.includes('开着，会发给模型')) && r6.warnings.some(m => m.includes('版块「人物」在现在的变量里找不到')), `只提醒、照用：${r6.warnings.join('；')}`);
  const r7 = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit]', JSON.stringify({ '主角.背包': {}, '仓库.背包': {} }))], parse: kitParse });
  eq(r7.config.collections.map(c => c.id), ['主角.背包', '仓库.背包'], '最后一段撞了就用整个路径当编号');
  const r8 = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit]', JSON.stringify({ 角色: {}, 插件设置: { 图鉴: { 模板: { dex00001: { 名字: '守卫', 版块: '角色', 典型值: { 身份: '守卫' } } } } } }))], parse: kitParse });
  eq(core.normalizeConfig(r8.config).config.dex.templates.dex00001.collection, '角色', '图鉴模板的「版块」写版块名');
});

await test('[mvu_kit] 条目：先读卡绑定的世界书，没导入就读卡里自带的', async () => {
  const card = { data: { extensions: { world: '我的书' }, character_book: { entries: [{ name: '[mvu_kit] 卡里的', content: '{}', enabled: false }] } } };
  const w = await kitMod.kitEntriesOf(card, async n => (n === '我的书' ? { entries: { 0: { comment: '[mvu_kit] 书里的', content: '{}', disable: true } } } : null));
  eq([w.source, w.entries.map(e => e.comment)], ['world', ['[mvu_kit] 书里的']], '世界书在：读世界书');
  const c = await kitMod.kitEntriesOf(card, async () => null);
  eq([c.source, c.entries], ['card', [{ comment: '[mvu_kit] 卡里的', content: '{}', disable: true }]], '世界书文件不在：读卡里的 character_book（名称在 name 里也认）');
  eq((await kitMod.kitEntriesOf({ data: {} }, async () => null)).source, 'none', '都没有');
});

await test('[mvu_kit] 条目：记在本地当作者参数；作者更新了就换，玩家改过的保留', () => {
  const p = set.createProfiles();
  const card = { data: { extensions: {} } };
  const v1 = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit]', KIT_MAIN)], parse: kitParse });
  const r1 = set.recordAuthorEntry(p, 'k.png', card, { config: v1.config, hash: v1.hash, world: '书', source: 'world', names: v1.names });
  eq([r1.changed, r1.first], [true, true], '第一次读到');
  const got = set.resolveProfile(p, 'k.png', card);
  eq([got.source, got.profile.config.collections.length, got.profile.author.map(a => a.key).sort()], ['card', 2, ['hide.enabled', 'hide.keep']], '没存过设置：直接用条目里的；卡作者设的几项列出来');
  eq(set.recordAuthorEntry(p, 'k.png', card, { config: v1.config, hash: v1.hash }).changed, false, '条目没变：什么都不做');
  set.saveProfile(p, 'k.png', { config: got.profile.baseConfig });
  set.setSetting(p, 'k.png', 'hide.keep', 4);
  set.setSetting(p, 'k.png', 'archive', false);
  const v2cfg = clone(v1.config);
  v2cfg.collections[0].briefFields = ['身份'];
  v2cfg.hide.keep = 12;
  const r2 = set.recordAuthorEntry(p, 'k.png', card, { config: v2cfg, hash: 'h2' });
  eq([r2.changed, r2.first, r2.items], [true, false, ['版块「角色」', '隐藏楼层']], '作者更新了：说出哪几处变了');
  const after = set.getProfile(p, 'k.png').config;
  eq([after.collections[0].briefFields, after.hide.keep, after.archive], [['身份'], 4, false], '版块换成新的；玩家改过的保留数（4，不是作者新给的 12）、关掉的自动存档');
  eq(set.clearAuthorEntry(p, 'k.png'), true, '条目没了：去掉本地记的');
  eq([set.authorRecord(p, 'k.png'), set.getProfile(p, 'k.png').config.hide.keep], [null, 4], '存过的设置不动');
});

await test('UniPhone 默认示例：冻结不移出，只在被删除时存档', () => {
  const ctx = { store: core.createStore(), config: legacy(uniphone.config), floors: [],
    initial: { 角色档案: { 艾莉娅: { 姓名: '艾莉娅', 好感度: 650, 变量冻结: false } } } };
  runFloor(ctx, 1, v => { v.角色档案.艾莉娅.变量冻结 = true; });
  const r = runFloor(ctx, 6, () => {});
  eq(r.res.evict, [], '冻结多久都不移出');
  ok('艾莉娅' in r.vars.角色档案, '角色仍在变量里，小手机照常能读到');
  const d = runFloor(ctx, 7, v => { delete v.角色档案.艾莉娅; });
  eq(d.res.archived.map(x => [x.key, x.reason]), [['艾莉娅', 'removed']], '被删除时自动存档');
  eq(core.getArchived(ctx.store, '角色档案', '艾莉娅').data.好感度, 650, '存的是删除前的数据');
});

await test('UniPhone 式结构（改成冻结即离场的变体）：按名字做键', () => {
  const raw = loadJson('test/样本/UniPhone.json');
  raw.collections[0].presence = { field: '变量冻结', absentValues: [true] };
  const variant = core.normalizeConfig(raw);
  eq(variant.errors, [], '变体配置合格');
  const ctx = { store: core.createStore(), config: legacy(variant.config), floors: [],
    initial: { 角色档案: { 艾莉娅: { 好感: 65, 变量冻结: false }, 布兰: { 好感: 10, 变量冻结: false } } } };
  runFloor(ctx, 1, v => { v.角色档案.艾莉娅.变量冻结 = true; });
  const r = runFloor(ctx, 4, () => {});
  eq(r.res.evict.map(e => e.key), ['艾莉娅'], '冻结满 3 层后移出');
  eq(core.listArchived(ctx.store, ctx.config, r.vars).map(x => [x.name, x.borrowed]), [['艾莉娅', false]], '前端可列出已归档角色');
  eq(core.recall({ store: ctx.store, config: ctx.config, variables: r.vars, text: '艾莉娅还好吗' })[0].data.好感, 65, '按名字召回');
  const back = runFloor(ctx, 5, v => { v.角色档案.艾莉娅.变量冻结 = false; }, ['角色档案.艾莉娅.变量冻结']);
  eq(back.vars.角色档案.艾莉娅, { 好感: 65, 变量冻结: false }, '读回后解冻');
});

await test('AI 助手：结构轮廓会截短文字、折叠同类对象', () => {
  const shape = ai.describeShape({ 角色档案: {
    艾莉娅: { 好感: 65, 背景: '很长很长的一段背景故事，超过十二个字' },
    布兰: { 好感: 10, 背景: '短' } }, 时间: '清晨' });
  const s = JSON.stringify(shape);
  ok(s.includes('一组对象，共2个'), '折叠同类对象');
  ok(!s.includes('超过十二个字'), '长文字被截短');
  ok(!s.includes('布兰":{'), '只展开第一个对象');
});

await test('AI 助手：解析模型回复并用真实变量核对', () => {
  const stat = { 角色档案: { 艾莉娅: { 好感: 65, 变量冻结: false } } };
  const good = '我的判断如下：\n```json\n' + JSON.stringify({ name: 'x', collections: [
    { id: '角色', path: '角色档案', nameField: '', presence: { field: '变量冻结', absentValues: [true] }, matchKey: true }] }) + '\n```';
  const r1 = ai.parseAdapterReply(good, stat);
  ok(r1.ok && r1.config.collections[0].keepRounds === 3, '合格并补全默认值');
  const bad = JSON.stringify({ collections: [{ path: '角色档案', nameField: '姓名', presence: { field: '在场' } }, { path: '不存在' }] });
  const r2 = ai.parseAdapterReply(bad, stat);
  ok(!r2.ok, '编造的字段应判为不合格');
  ok(r2.errors.some(e => e.includes('姓名')) && r2.errors.some(e => e.includes('在场')), '指出编造的字段');
  ok(r2.warnings.some(e => e.includes('不存在')), '不存在的路径给出提醒');
  ok(!ai.parseAdapterReply('抱歉我不会', stat).ok, '没有 JSON 时报错');
});

await test('AI 助手：调用接口的地址、请求头正确，报错不泄露密钥', async () => {
  const calls = [];
  const fake = body => async (url, init) => { calls.push({ url, init }); return body; };
  const api = { baseUrl: 'https://example.test/v1/', apiKey: 'sk-SECRET', model: 'm' };
  const reply = await ai.callChatCompletion({ ...api, messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: fake({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '好' } }] }) }) });
  eq(reply, '好', '返回内容');
  eq(calls[0].url, 'https://example.test/v1/chat/completions', '地址拼接');
  eq(calls[0].init.headers.Authorization, 'Bearer sk-SECRET', '请求头');
  let msg = '';
  try {
    await ai.callChatCompletion({ ...api, messages: [],
      fetchImpl: fake({ ok: false, status: 401, text: async () => 'invalid key sk-SECRET' }) });
  } catch (e) { msg = e.message; }
  ok(msg.includes('401') && !msg.includes('sk-SECRET'), '错误信息里不应出现密钥');
});

await test('AI 助手：一步生成配置（模拟模型回复）', async () => {
  const stat = initial();
  const answer = '```json\n' + JSON.stringify(loadJson('test/样本/通用骨架.json')) + '\n```';
  const r = await ai.generateAdapterConfig({ cardName: '测试卡', statData: stat,
    api: { baseUrl: 'https://example.test/v1', apiKey: 'k', model: 'm',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: answer } }] }) }) } });
  ok(r.ok, `应合格：${r.errors.join('；')}`);
  eq(r.config.collections.map(c => c.id), ['实体', '进程'], '两个集合');
});

const deepFreeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };

await test('查看页：只读——冻结的仓库和配置也能整理，且不被改动', () => {
  const ctx = { store: core.createStore(), config: legacy(skeleton.config), floors: [], initial: initial() };
  const keys = Object.keys(ctx.initial.实体);
  runFloor(ctx, 1, v => { delete v.实体[keys[0]]; });
  const before = JSON.stringify(ctx.store);
  deepFreeze(ctx.store); deepFreeze(ctx.config);
  const vm = view.buildViewModel({ store: ctx.store, config: ctx.config, activeKeys: { 实体: [] } });
  eq(vm.archive.total, 1, '列出 1 个存档');
  eq(vm.archive.groups[0].items[0].active, false, '外壳告知不在变量里');
  const snap = view.getSnapshot(ctx.store, '实体', keys[0]);
  snap.data.被改 = true;
  eq(JSON.stringify(ctx.store), before, '仓库没有被改动（拿到的是副本）');
  eq(view.buildViewModel({ store: ctx.store, config: ctx.config }).archive.groups[0].items[0].active, null, '外壳没告知时不猜');
});

await test('读取口：当前名优先，旧名可查，同名不误认，多人编号保留', () => {
  const config = core.normalizeConfig({ collections: [{ id: '人', path: '人', nameField: '名称' }] }).config;
  const store = core.createStore();
  const variables = { 人: {
    char00001: { 名称: '林夏' }, char00002: { 名称: '林夏' },
    char00003: { 名称: '丙', 归属: ['林夏'] }, char00004: { 名称: '丁', 归属: ['char00001', 'char00002'] },
  } };
  core.syncManual({ store, config, stat: variables, floor: 0 });
  const api = readMod.createReadApi(() => ({ store, config, variables }));
  variables.人.char00001.名称 = '夏遥';
  eq(api.get('char00001').name, '夏遥', '当前名');
  eq(api.find('夏遥').map(o => o.key), ['char00001'], '新名可查');
  eq(api.find('林夏').length, 2, '旧名可查');
  for (const id of ['char00001', 'char00002']) eq(api.children(id).map(o => o.key), ['char00004'], '只有明确列出编号的下级');
  variables.人.char00003.归属 = ['夏遥'];
  eq(api.children('char00001').length, 2, '唯一名称仍可用');
  eq(core.getArchived(store, '人', 'char00001').data.名称, '林夏', '未改历史');
});

await test('查看页：同名列表带编号，首次比对不推断操作者', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', nameField: '名称' }] }).config;
  const store = core.createStore();
  const stat = { 角色: { char00001: { 名称: '林夏' }, char00002: { 名称: '林夏' }, char00003: { 名称: '周明' } } };
  core.syncManual({ store, config, stat, floor: 0 });
  ok(store.log.at(-1).message.includes('来源未确认'), '未确认来源');
  ok(view.REASON_LABELS.manual.includes('来源未确认'), '旧原因码兼容');
  const vm = view.buildViewModel({ store: deepFreeze(store), config, activeKeys: { 角色: Object.keys(stat.角色) } });
  const items = vm.archive.groups[0].items;
  eq(items.map(it => it.listName).sort(), ['周明', '林夏 · char00001', '林夏 · char00002'], '仅重名的加编号');
  eq(view.filterItems(items, 'char00001').map(it => [it.name, it.active]), [['林夏', true]], '仍按原编号查找');
});

await test('查看页：坏数据、空数据不报错', () => {
  for (const bad of [undefined, null, {}, { store: null }, { store: { objects: { 实体: { a: null, b: { snapshots: 'x' } } }, backups: 'x', dex: [] } }]) {
    const vm = view.buildViewModel(bad);
    eq([vm.archive.total, vm.dex.total, vm.backups.length], [0, 0, 0], '空清单');
  }
  eq(view.getSnapshot(null, 'a', 'b'), null, '没有就返回空');
  eq(view.getBackupData({}, 3), null, '没有备份');
});

await test('查看页：多份快照、筛选、图鉴合并、备份清单', () => {
  const store = { objects: { 实体: {
    c1: { name: '守卫', aliases: ['老周'], snapshots: [{ floor: 3, reason: 'absent', data: { n: 1 } }, { floor: 9, reason: 'removed', data: { n: 2 } }] },
    c2: { name: '商人', aliases: [], snapshots: [{ floor: 5, reason: 'absent', data: {} }] } },
    没配置的集合: { x: { name: 'x', aliases: [], snapshots: [{ floor: 1, reason: 'removed', data: 1 }] } } },
    backups: [{ floor: 20, data: { a: 1, b: 2 } }, { floor: 40, data: { a: 1 } }],
    dex: { d1: { name: '游玩版', keywords: ['甲'], collection: '实体', floor: 7, data: { v: 2 } } } };
  const presetDex = { d1: { name: '预置版', data: { v: 1 } }, d2: { name: '药', keywords: ['药水'], data: {} } };
  const vm = view.buildViewModel({ store, config: skeleton.config, presetDex });
  eq(vm.archive.groups.map(g => [g.id, g.known]), [['实体', true], ['没配置的集合', false]], '配置外的集合也列出');
  const guard = vm.archive.groups[0].items[0];
  eq([guard.key, guard.floor, guard.snapshots.map(s => s.floor)], ['c1', 9, [9, 3]], '最新在前');
  eq(view.getSnapshot(store, '实体', 'c1', 3).data, { n: 1 }, '按楼层取旧快照');
  eq(view.filterItems(vm.archive.groups[0].items, '老周').map(i => i.key), ['c1'], '按别称筛选');
  eq(vm.dex.items.map(d => [d.id, d.name, d.source]).sort(), [['d1', '游玩版', 'store'], ['d2', '药', 'preset']], '同编号以游玩记录为准');
  eq(view.getDexEntry(store, presetDex, 'd1').data, { v: 2 }, '图鉴内容同样以游玩记录为准');
  eq(view.filterItems(vm.dex.items, '药水').map(d => d.id), ['d2'], '按关键词筛选图鉴');
  eq(vm.backups, [{ floor: 40, sections: 1 }, { floor: 20, sections: 2 }], '备份新的在前');
});

await test('查看页：按形状认出进度条、短词列表、分组', () => {
  eq(view.describeValue({ 当前: 3, 下限: 0, 上限: 10 }), { kind: 'meter', current: 3, max: 10, rest: [{ label: '下限', value: 0 }] }, '进度条');
  eq(view.describeValue({ 当前: 3, 上限: 0 }).kind, 'group', '上限为 0 不画进度条');
  eq(view.describeValue({ 当前: 3, 上限: 10, 说明: '字' }).kind, 'group', '混有文字不当进度条');
  eq(view.describeValue(['疲惫', '旧伤']), { kind: 'tags', items: ['疲惫', '旧伤'] }, '短词列表');
  eq(view.describeValue([{ a: 1 }]).kind, 'list', '对象列表');
  eq([view.describeValue('').kind, view.describeValue([]).kind, view.describeValue({}).kind, view.describeValue(null).kind], ['empty', 'empty', 'empty', 'empty'], '空值');
  eq(view.describeValue(false), { kind: 'bool', value: false }, '是否');
});

await test('回退：图鉴记录跟着楼层一起回退', () => {
  const store = core.createStore();
  store.dex.d1 = { name: '甲', floor: 5, data: {} };
  store.dex.d2 = { name: '乙', floor: 9, data: {} };
  core.rollback(store, 9);
  eq(Object.keys(store.dex), ['d1'], '第 9 层及之后的图鉴记录被丢弃');
});

// ───────── v0.4：迟到读回、留桩、关键词触发、卡片侧工具 ─────────
const people = extra => core.normalizeConfig({ collections: [{ id: '人', path: '人', nameField: '名', aliasField: ['别名', '代号'],
  presence: { field: '在', absentValues: [false] }, keepRounds: 2, ...extra }], ...(extra && extra._top) });
const peopleInit = () => ({ 人: { a1: { 名: '阿一', 别名: ['小一'], 代号: '夜枭', 在: true, 好感: 50, 资源: { 生命: { 当前: 5, 上限: 10 } } } } });
const evictA1 = ctx => { runFloor(ctx, 1, v => { v.人.a1.在 = false; }); return runFloor(ctx, 3, () => {}); };

await test('迟到读回：没走读回就被重新造出来的残缺对象，会被补齐', () => {
  const ctx = { store: core.createStore(), config: people().config, floors: [], initial: peopleInit() };
  eq(evictA1(ctx).res.evict.map(e => e.key), ['a1'], '先移出');
  const r = runFloor(ctx, 4, v => { v.人.a1 = { 在: true, 好感: 60 }; }); // 没给 paths = 插件没来得及读回
  eq(r.res.merge.map(m => m.key), ['a1'], '发现并补齐');
  eq(r.vars.人.a1, { 在: true, 好感: 60, 名: '阿一', 别名: ['小一'], 代号: '夜枭', 资源: { 生命: { 当前: 5, 上限: 10 } } }, '新值保留，缺的补回');
});

await test('迟到读回：正常读回的不重复处理；可以关闭', () => {
  const ctx = { store: core.createStore(), config: people().config, floors: [], initial: peopleInit() };
  evictA1(ctx);
  const r = runFloor(ctx, 4, v => { v.人.a1.在 = true; }, ['人.a1.在']);
  eq(r.res.merge, [], '已经完整，不需要补');
  const off = { store: core.createStore(), config: people({ _top: { lateRestore: 'off' } }).config, floors: [], initial: peopleInit() };
  evictA1(off);
  const r2 = runFloor(off, 4, v => { v.人.a1 = { 在: true }; });
  eq([r2.res.merge, r2.vars.人.a1], [[], { 在: true }], '关闭后不补');
});

await test('迟到读回：同一轮先读回、再删掉一栏的，更新结束时不把删掉的栏补回来（第 26 条实机发现）', () => {
  const ctx = { store: core.createStore(), config: people().config, floors: [], initial: peopleInit() };
  evictA1(ctx);
  const r = runFloor(ctx, 4, v => { v.人.a1.在 = true; delete v.人.a1.代号; }, ['人.a1.代号', '人.a1.在']);
  eq(r.ref.restore.map(x => x.key), ['a1'], '指令解析时读回了');
  eq([r.res.merge, '代号' in r.vars.人.a1, r.vars.人.a1.好感], [[], false, 50], '删掉的代号没被补回，别的栏还在');
  const old = core.onUpdateEnded({ store: core.createStore(), config: people().config, before: {}, after: { 人: {} }, floor: 0 });
  eq(old.merge, [], '不给 readBack 也照常（旧的调用方式）');
});

await test('迟到读回：被删除的对象默认不补（免得把已经删掉的人复活），设成 all 才补', () => {
  const mk = top => ({ store: core.createStore(), config: people({ _top: top }).config, floors: [], initial: peopleInit() });
  const a = mk({});
  runFloor(a, 1, v => { delete v.人.a1; });
  eq(runFloor(a, 2, v => { v.人.a1 = { 名: '另一个阿一', 在: true }; }).res.merge, [], '默认不补');
  const b = mk({ lateRestore: 'all' });
  runFloor(b, 1, v => { delete v.人.a1; });
  eq(runFloor(b, 2, v => { v.人.a1 = { 在: true }; }).vars.人.a1.好感, 50, 'all 时补回');
});

await test('留桩：移出后变量里只留指定字段，仓库里是完整数据，之后不重复存档', () => {
  const cfg = people({ stubFields: ['名'] });
  eq(cfg.errors, [], '配置合格');
  eq(cfg.config.collections[0].stubFields, ['在', '名'], '在场字段自动算进桩里');
  const ctx = { store: core.createStore(), config: cfg.config, floors: [], initial: peopleInit() };
  const r = evictA1(ctx);
  eq(r.vars.人.a1, { 在: false, 名: '阿一' }, '只留桩');
  const later = runFloor(ctx, 6, () => {});
  eq([later.res.archived, later.res.evict, later.res.merge], [[], [], []], '桩不计层数、不重复存档');
  eq(core.getArchived(ctx.store, '人', 'a1').data.好感, 50, '仓库里仍是完整数据');
  eq(core.listArchived(ctx.store, ctx.config, later.vars).map(x => [x.borrowed, x.stub]), [[false, true]], '算作已存档（桩）');
  eq(core.scanTriggers({ store: ctx.store, config: ctx.config, variables: later.vars, text: '夜枭回来了' }).map(h => h.key), ['a1'], '桩可以被关键词触发');
  eq(people({ stubFields: ['名'], presence: null }).errors.length, 1, '没有离场判断时不允许设桩');
});

await test('留桩：读回时盖在桩上；桩被直接改动也会补齐；桩被删不会覆盖存档', () => {
  const mk = () => { const c = { store: core.createStore(), config: people({ stubFields: ['名'] }).config, floors: [], initial: peopleInit() }; evictA1(c); return c; };
  const a = mk();
  const ra = runFloor(a, 4, v => { v.人.a1.在 = true; v.人.a1.好感 += 5; }, ['人.a1.在']);
  eq([ra.ref.restore[0].overStub, ra.vars.人.a1.好感, ra.vars.人.a1.在, a.store.stubs], [true, 55, true, {}], '走读回：先恢复成完整对象再更新');
  const b = mk();
  const rb = runFloor(b, 4, v => { v.人.a1.在 = true; }); // 例如小手机直接改了变量，没经过读回
  eq([rb.res.merge.length, rb.vars.人.a1.好感, b.store.stubs], [1, 50, {}], '没走读回：更新结束时补齐');
  const c = mk();
  const rc = runFloor(c, 4, v => { delete v.人.a1; });
  eq([rc.res.archived, core.getArchived(c.store, '人', 'a1').data.好感, c.store.stubs], [[], 50, {}], '删桩不产生新存档');
  const d = mk();
  core.rollback(d.store, 3);
  eq(d.store.stubs, {}, '回退到移出那一层之前，桩记录一并撤销');
});

await test('关键词触发：按名字、别名、代号、编号命中，只返回编号和名字', () => {
  const cfg = core.normalizeConfig({ collections: [{ id: '实体', path: '实体', nameField: '名', aliasField: ['别名', '代号'] }] }).config;
  const store = core.createStore();
  const before = { 实体: {
    char00057: { 名: '守卫', 别名: ['老周', '北门守卫'], 代号: 'Owl' },
    char00058: { 名: '守卫', 别名: ['南门守卫'] },
    item00001: { 名: 'cat' } } };
  core.onUpdateEnded({ store, config: cfg, before, after: { 实体: {} }, floor: 1 });
  const scan = text => core.scanTriggers({ store, config: cfg, variables: { 实体: {} }, text,
    presetDex: { dex00001: { name: '城门守卫', keywords: ['卫兵'], collection: '实体' } } });
  eq(scan('老周今天不在'), [{ kind: 'archive', collection: '实体', key: 'char00057', name: '守卫', matched: '老周' }], '按别名，只带编号和名字');
  eq(scan('见到了 owl。').map(h => h.key), ['char00057'], '代号，不分大小写');
  eq(scan('查一下 char00058 的情况').map(h => h.key), ['char00058'], '编号总能命中（即使没开 matchKey）');
  eq(scan('守卫').map(h => h.key).sort(), ['char00057', 'char00058'], '重名的都命中，由编号区分');
  eq(scan('a category of things'), [], '英文词要整词匹配，cat 不命中 category');
  eq(scan('a cat sat').map(h => h.key), ['item00001'], '整词命中');
  eq(scan('卫兵来了'), [{ kind: 'dex', collection: '实体', key: 'dex00001', name: '城门守卫', matched: '卫兵' }], '图鉴按关键词命中');
  eq(core.scanTriggers({ store, config: cfg, variables: before, text: '老周' }), [], '已经在变量里的不触发');
  eq(core.formatIndex(scan('老周和卫兵')), '守卫（char00057）｜已存档\n城门守卫（dex00001）｜图鉴', '清单格式');
  eq(core.buildScanText(['一', '二', '三'], 2), '二\n三', '扫描深度');
});

await test('关键词扫描只读正文：去掉变量更新块和思维链（§9.24 第二条）', () => {
  const UPD = '<UpdateVariable>\n<JSONPatch>\n[{"op":"replace","path":"/地点","value":"巡检司"}]\n</JSONPatch>\n</UpdateVariable>';
  eq(core.stripNonStory(`二人进了二堂。\n${UPD}`), '二人进了二堂。', '更新块整块去掉（12-10 实机第 3 轮：「巡检司」只在更新块里，却调出了两条旧摘要）');
  eq(core.stripNonStory(`二人进了二堂。\n<UpdateVariable>\n<JSONPatch>\n[{"path":"/地点","value":"巡检司"}]\n</UpdateVariable>`), '二人进了二堂。', '里面漏了 </JSONPatch> 也整块去掉');
  eq(core.stripNonStory('二人进了二堂。\n<UpdateVariable>\n<JSONPatch>\n[{"path":"/地点","value":"巡检司"}]'), '二人进了二堂。', '更新块没闭合：从标签头去到结尾');
  eq(core.stripNonStory(`开头。\n<updatevariable type="x">巡检司</UpdateVariable>\n结尾。`), '开头。\n\n结尾。', '标签大小写不同、带属性也认；更新块后面的正文留着');
  eq(core.stripNonStory('<think>先想想要不要写 <UpdateVariable> 去巡检司</think>\n二人进了二堂。\n' + UPD), '二人进了二堂。', '思维链去掉；思维链里写到的标签不会被当成更新块开头、把正文一起去掉');
  eq(core.stripNonStory('<thinking>巡检司</thinking>二人进了二堂。'), '二人进了二堂。', '<thinking> 也去掉');
  eq(core.stripNonStory('<think>还没想完，二人进了二堂。'), '<think>还没想完，二人进了二堂。', '思维链没闭合：不动，免得把整条正文去掉');
  eq(core.stripNonStory('他说「UpdateVariable」这个词。'), '他说「UpdateVariable」这个词。', '只是长得像的词不去');
  eq(core.buildScanText(['甲', `乙\n${UPD}`, '丙'], 2), '乙\n丙', '扫描深度照旧按消息条数算，每条只取正文');
  eq(core.buildScanText(['甲', UPD], 2), '甲', '整条都是更新块的消息去掉后不留空行');
});

await test('关键词触发：三种注入方式（带内容 / 只给清单 / 关闭）', () => {
  const mk = mode => core.normalizeConfig({ collections: [{ id: '人', path: '人', nameField: '名' }], recall: { mode } }).config;
  const store = core.createStore();
  core.onUpdateEnded({ store, config: mk('full'), before: { 人: { a1: { 名: '阿一', 好感: 50 } } }, after: { 人: {} }, floor: 1 });
  const run = mode => { const c = mk(mode); return core.formatRecall(core.recall({ store, config: c, variables: { 人: {} }, text: '阿一' }), c); };
  ok(run('full').includes('"好感":50'), '带内容');
  eq(run('index'), '阿一（a1）｜已存档', '只给清单');
  eq(run('off'), '', '关闭');
  eq(core.scanTriggers({ store, config: mk('off'), variables: { 人: {} }, text: '阿一' }).length, 1, '关闭注入后，扫描本身仍可用（给读回用）');
  eq(core.normalizeConfig({ collections: [], recall: { mode: 'x' } }).errors.length, 1, '不认识的方式会报错');
});

const sampleCard = () => ({ name: '测试卡', data: { name: '测试卡',
  character_book: { name: '书', entries: [
    { id: 0, comment: '世界观', content: '这是一个城邦。', enabled: true, keys: ['城邦'] },
    { id: 1, comment: '[mvu_update]剧情摘要规则', content: '每轮更新 摘要。', enabled: true, keys: [] },
    { id: 2, comment: '杂项', content: '回复末尾输出 <summary> 小结。', enabled: true, keys: [] },
    { id: 3, comment: '旧总结（已停用）', content: 'x', enabled: false, keys: [] } ] },
  extensions: {
    regex_scripts: [{ id: 'r1', scriptName: '隐藏总结块', findRegex: '/<summary>[\\s\\S]*?<\\/summary>/g', disabled: false },
      { id: 'r2', scriptName: '美化', findRegex: '/x/g', disabled: false }],
    tavern_helper: { scripts: [{ type: 'script', id: 's1', name: '自动总结', enabled: true, content: '// 每 20 层总结一次' },
      { type: 'script', id: 's2', name: 'MVU', enabled: true, content: 'registerMvuSchema(Schema)' }], variables: { keep: 1 } },
    world: '' } } });
const sampleParts = () => ({
  scripts: [{ type: 'script', id: 'mvk-core', name: '[存档] 核心', enabled: true, content: '// core' },
    { type: 'script', id: 'mvk-summary', name: '[存档] 摘要', enabled: true, content: '// summary', role: 'summary' }],
  regexes: [{ id: 'mvk-hide', scriptName: '[存档] 收起变化块', findRegex: '/<change_\\w+>[\\s\\S]*?<\\/change_\\w+>/g', disabled: false }],
  entries: [{ comment: '[mvu_plot]变化块输出规则', content: '…', enabled: true, keys: [] }] });

await test('卡片检查：认出原卡的摘要/总结功能和 MVU', () => {
  const info = kit.inspectCard(deepFreeze(sampleCard()), { statData: { 记事: { 摘要: {} }, 角色: {} } });
  ok(info.hasMvu && info.summary.found && info.summary.maybe, '有 MVU、有摘要功能');
  eq(info.summary.findings.map(f => [f.where, f.ref, f.confidence, f.enabled]), [
    ['worldbook', 'id:1', 'high', true], ['worldbook', 'id:2', 'low', true], ['worldbook', 'id:3', 'high', false],
    ['regex', 'r1', 'high', true], ['script', 's1', 'high', true], ['variables', '记事', 'high', true]], '逐项列出，名字像的算很可能，只在内容里提到的算可能');
  eq(info.summary.choices, ['replace-original', 'keep-original', 'merge'], '给出三种处理方式');
  const plain = kit.inspectCard({ data: { name: 'x', extensions: {} } });
  eq([plain.hasMvu, plain.summary.found, plain.summary.choices, plain.installed], [false, false, [], null], '普通卡：没有摘要功能就不用选');
});

await test('组件注入：不改原卡；停用原卡摘要；撤回后和原卡一模一样', () => {
  const original = deepFreeze(sampleCard());
  const inspection = kit.inspectCard(original);
  let msg = '';
  try { kit.planInjection(original, { components: sampleParts(), inspection }); } catch (e) { msg = e.message; }
  ok(msg.includes('需要先选择'), '原卡有摘要功能时，必须先选处理方式');
  const r = kit.planInjection(original, { components: sampleParts(), inspection, summaryMode: 'replace-original', now: 't1' });
  eq(r.changes.added, { scripts: 2, regexes: 1, entries: 1 }, '加了 4 个组件');
  eq(r.changes.disabled, { entries: ['id:1'], regexes: ['r1'], scripts: ['s1'] }, '只停用「很可能是」且原本启用着的');
  const e = r.card.data.character_book.entries;
  eq([e[1].enabled, e[2].enabled, e[3].enabled, e[4].id, !!e[4].extensions.mvk_module], [false, true, false, 4, true], '「可能是」的不动；新条目接着编号并带标记');
  eq(r.card.data.extensions.tavern_helper.variables, { keep: 1 }, '脚本区的其他内容原样保留');
  ok(!('role' in r.card.data.extensions.tavern_helper.scripts[3]), '内部标记不写进卡里');
  eq(kit.inspectCard(r.card).installed.summaryMode, 'replace-original', '能认出已安装');
  eq(kit.removeInjection(r.card), sampleCard(), '撤回后与原卡完全一致（被停用的也恢复启用，原本就停用的不动）');
  const again = kit.planInjection(r.card, { components: sampleParts(), inspection, summaryMode: 'replace-original' });
  eq(again.card.data.extensions.tavern_helper.scripts.length, 4, '重复安装不会越装越多');
  eq(again.changes.disabled, r.changes.disabled, '重复安装后，停用记录不丢');
});

await test('组件注入：保留原卡摘要 / 两边都保留；备份与还原', () => {
  const original = sampleCard();
  const inspection = kit.inspectCard(original);
  const keep = kit.planInjection(original, { components: sampleParts(), inspection, summaryMode: 'keep-original' });
  eq([keep.changes.added.scripts, keep.changes.skippedSummaryParts, keep.changes.disabled.scripts], [1, true, []], '不装本插件的摘要部分，原卡的不动');
  const merge = kit.planInjection(original, { components: sampleParts(), inspection, summaryMode: 'merge' });
  eq([merge.changes.added.scripts, merge.changes.disabled.entries], [2, []], '两边都保留');
  let msg = '';
  try { kit.planInjection(original, { components: { scripts: [{ id: 'bad', name: 'x' }] }, summaryMode: 'merge' }); } catch (e) { msg = e.message; }
  ok(msg.includes('mvk-'), '组件编号不带前缀会被拒绝（否则撤回时认不出来）');
  const backup = kit.makeBackup(original, { avatar: 'a.png', now: 't0' });
  eq([backup.schema, backup.cardName], ['mvk/card-backup/v1', '测试卡'], '备份格式');
  eq(kit.restoreBackup(merge.card, backup), original, '用备份还原后与原卡一致');
  msg = '';
  try { kit.restoreBackup(original, { schema: 'other' }); } catch (e) { msg = e.message; }
  ok(msg.includes('格式不对'), '不认识的备份会被拒绝');
});

await test('补字段建议：只列出缺什么，不改任何东西', () => {
  const cfg = core.normalizeConfig({ collections: [{ id: '人', path: '人', nameField: '名' },
    { id: '物', path: '物', nameField: '名', aliasField: '别名', ownerField: '归属', presence: { field: '在' } }] }).config;
  const tips = kit.suggestFieldFill(cfg);
  eq(tips.map(t => [t.collection, t.missing.map(m => m.role)]), [['人', ['aliasField', 'ownerField', 'presence']]], '齐全的集合不出现');
  eq([cfg.fillFields, cfg.summary.mode], [false, ''], '补字段默认关闭；摘要处理方式默认未决定');
});

await test('查看页：旧档、改名补丁和现名同名时仅按编号直接跳转', () => {
  const store = { objects: { 人: {
    char00001: { name: '林夏', snapshots: [{ floor: 1, data: { 名: '林夏' } }] },
    char00002: { name: '夏遥', nodes: [
      { floor: 1, full: { 名: '林夏' } },
      { floor: 2, patch: [{ p: ['名'], v: '小夏' }] },
      { floor: 3, patch: [{ p: ['名'], v: '夏遥' }] },
    ] },
    char00003: { name: '小周', snapshots: [{ floor: 0, data: { 名: '小夏' } }, { floor: 2, data: { 名: '小周' } }] },
  } } };
  const config = { collections: [{ id: '人', nameField: '名' }] };
  const vm = view.buildViewModel({ store: deepFreeze(store), config });
  for (const word of ['林夏', '小夏']) {
    ok(!(word in vm.links), '冲突旧名不可直跳');
    eq(vm.names.get(word).length, 2, '正文候选保留双方');
  }
  eq(vm.links['夏遥'].id, vm.links.char00002.id, '现名仍能跳转');
  eq(vm.links.char00001.name, '林夏', '原编号指向学徒');
});

await test('查看页：跳转表——编号能跳，重名的名字不能跳', () => {
  const store = { objects: { 实体: {
    char00057: { name: '守卫', aliases: ['老周'], snapshots: [{ floor: 3, reason: 'absent', data: { 图鉴: 'dex00001' } }] },
    char00058: { name: '守卫', aliases: [], snapshots: [{ floor: 3, reason: 'absent', data: {} }] },
    item00012: { name: '钥匙', aliases: [], snapshots: [{ floor: 3, reason: 'absent', data: {} }] } } } };
  const vm = view.buildViewModel({ store, config: skeleton.config, presetDex: { dex00001: { name: '城门守卫', data: {} } } });
  eq(vm.links.char00057.tab, 'archive', '编号可跳');
  eq(vm.links['老周'].id, vm.links.char00057.id, '不重名的别名可跳');
  ok(!('守卫' in vm.links), '两个都叫「守卫」：不按名字跳，避免跳错');
  eq([vm.links['钥匙'].tab, vm.links.dex00001.tab, vm.links['城门守卫'].id], ['archive', 'dex', 'dex00001'], '物品名、图鉴编号、图鉴名可跳');
  eq(vm.archive.groups[0].items.find(i => i.key === 'char00057').dex, 'dex00001', '认出对象用的图鉴');
  ok(!('toString' in vm.links), '跳转表里没有多余的东西');
});

// ───────── v0.4：设置说明、自动换档、按角色卡保存 ─────────
const rawCfg = () => ({ collections: [{ id: '人', path: '人', nameField: '名' }] });

await test('设置：按角色卡保存，互不影响；不合格的配置不保存', () => {
  const p = set.createProfiles();
  ok(set.saveProfile(p, 'a.png', { config: rawCfg(), cardName: '甲', now: 't1' }).ok, '保存甲');
  ok(set.saveProfile(p, 'b.png', { config: { collections: [] }, cardName: '乙', integration: 'database' }).ok, '保存乙');
  eq([set.getProfile(p, 'a.png').config.recall.mode, set.getProfile(p, 'b.png').config.recall.mode], ['full', 'index'], '新建时按工作方式套用建议档位');
  eq(set.getProfile(p, 'c.png'), null, '没保存过的卡没有设置');
  const bad = set.saveProfile(p, 'a.png', { config: { collections: 'x' } });
  eq([bad.ok, set.getProfile(p, 'a.png').cardName], [false, '甲'], '不合格时保留原来的');
  const got = set.getProfile(p, 'a.png'); got.config.recall.mode = 'off';
  eq(set.getProfile(p, 'a.png').config.recall.mode, 'full', '读出来的是副本，改它不影响已保存的');
  ok(set.copyProfile(p, 'a.png', 'a2.png', { cardName: '甲 副本' }) && !set.copyProfile(p, 'b.png', 'a2.png'), '可复制给副本；默认不覆盖已有的');
  eq([set.getProfile(p, 'a2.png').cardName, set.removeProfile(p, 'a2.png'), set.getProfile(p, 'a2.png')], ['甲 副本', true, null], '可删除');
  eq(set.saveProfile(p, 'x.png', { config: rawCfg(), integration: 'nope' }).ok, false, '不认识的工作方式');
});

await test('设置：两层（5b）——这张卡单独设的 > 所有卡的默认 > 卡里自带的 > 插件默认；卡作者设的单独列、能还原；可以改回跟着默认', () => {
  const p = set.createProfiles();
  const eff = id => set.effectiveConfig(set.resolveProfile(p, id, null).profile);
  set.saveProfile(p, 'a.png', { config: { collections: [], notes: {} } });
  set.saveProfile(p, 'b.png', { config: { collections: [], notes: { mergeAt: 8 }, hide: { enabled: true, keep: 10 } } }); // 卡作者特意改了 mergeAt
  set.saveProfile(p, 'c.png', { config: { collections: [] } }); // 没有记事
  eq(set.setGlobalSetting(p, 'archive', true).ok, false, '自动存档只能按卡设');
  eq(set.setGlobalSetting(p, 'notes.mergeAt', -1).ok, false, '不合格的值不进全局');
  ok(set.setGlobalSetting(p, 'notes.mergeAt', 30).ok && set.setGlobalSetting(p, 'hide.keep', 6).ok, '设全局');
  eq(set.globalView(p).notes.mergeAt, 30, '全局那一页显示全局值');
  eq(set.globalView(p).notes.showDigests, set.effectiveConfig({ config: { collections: [], notes: {} } }).notes.showDigests, '全局没设的项显示插件默认值');
  eq([eff('a.png').notes.mergeAt, eff('a.png').hide.keep], [30, 6], '没单独设的卡跟着全局');
  const rb = set.resolveProfile(p, 'b.png', null).profile;
  eq([eff('b.png').notes.mergeAt, eff('b.png').hide.keep, rb.overrides, rb.author], [8, 6, ['notes.mergeAt', 'hide.enabled'], []], '卡里没带配置：存着和默认值不一样的值按玩家改的算（旧版本没记谁改的），全局不盖；和默认一样的跟全局');
  // 卡作者设的：看卡里自带的那份配置
  const authorCard = { data: { extensions: { [kit.META_KEY]: { adapterConfig: { collections: [], notes: { mergeAt: 8 }, hide: { keep: 10 } } } } } };
  const effB = () => set.effectiveConfig(set.resolveProfile(p, 'b.png', authorCard).profile);
  const rbA = set.resolveProfile(p, 'b.png', authorCard).profile;
  eq([rbA.overrides, rbA.author.map(a => [a.key, a.current, a.author, a.changed])], [['hide.enabled'], [['notes.mergeAt', 8, 8, false]]],
    '卡里自带配置写了和默认不一样的值：算卡作者设的，单独列出；hide.enabled 卡里没写、是玩家开的，不算卡作者的');
  set.setGlobalSetting(p, 'notes.mergeAt', 31);
  eq(effB().notes.mergeAt, 8, '卡作者设的只随这张卡：全局改了也不盖');
  set.setSetting(p, 'b.png', 'notes.mergeAt', 12);
  const rb2 = set.resolveProfile(p, 'b.png', authorCard).profile;
  eq([effB().notes.mergeAt, rb2.overrides, rb2.author[0]],
    [12, ['hide.enabled'], { key: 'notes.mergeAt', label: '摘要攒到几条时合并成一条总结', current: 12, author: 8, changed: true }], '改了卡作者设的：写明卡作者的值，仍算卡作者那一组（不进「改回跟着默认」）');
  eq(set.clearOverrides(p, 'b.png', ['notes.mergeAt'], { authorCfg: rb2.authorConfig }), 0, '「改回跟着默认」不删卡作者设的');
  eq([set.restoreAuthor(p, 'b.png', rb2.authorConfig), effB().notes.mergeAt, set.resolveProfile(p, 'b.png', authorCard).profile.author[0].changed], [1, 8, false], '一键恢复：回到卡里的值');
  set.setSetting(p, 'b.png', 'notes.mergeAt', 9);
  set.setSetting(p, 'b.png', 'notes.mergeAt', 8);
  eq(set.resolveProfile(p, 'b.png', authorCard).profile.author[0].changed, false, '改回和卡作者一样：就当没改过');
  eq(set.resolveProfile(p, 'c.png', null).profile.config.notes, undefined, '卡里没有记事：全局的记事数量不凭空加进去');
  set.setSetting(p, 'a.png', 'notes.mergeAt', 20);
  eq([eff('a.png').notes.mergeAt, set.getProfile(p, 'a.png').userKeys], [20, ['notes.mergeAt']], '玩家在这张卡上改过（哪怕等于默认值）：照这张卡的');
  eq(set.resolveProfile(p, 'a.png', null).profile.baseConfig.notes.mergeAt, 20, 'baseConfig 是叠全局之前的原样');
  eq(set.clearOverrides(p, 'a.png', ['notes.mergeAt', 'archive']), 1, '改回跟着默认：只删能设全局的项');
  eq([eff('a.png').notes.mergeAt, set.getProfile(p, 'a.png').userKeys], [31, []], '改回以后又跟着全局');
  set.saveProfile(p, 'a.png', { config: { collections: [], notes: { mergeAt: 20 } } });
  set.setSetting(p, 'a.png', 'hide.keep', 3);
  eq(set.getProfile(p, 'a.png').userKeys, ['hide.keep'], '重新保存整份配置时，记下的「单独设过」不丢');
  const old = { version: 1, cards: {} };
  eq(set.repairProfiles(old).global, { config: {}, updatedAt: '' }, '旧版本存的设置没有全局那一份：补上空的');
});

await test('设置：切换对接数据库时自动换档，并说明改了什么；之后可以手动改', () => {
  const p = set.createProfiles();
  set.saveProfile(p, 'a.png', { config: rawCfg() });
  const r = set.switchIntegration(p, 'a.png', 'database', { now: 't2' });
  eq(r.changes, [{ key: 'recall.mode', label: '提到已存档对象时', from: 'full', to: 'index', toLabel: '只放名称和编号' }], '自动换档');
  ok(r.message.includes('对接数据库') && r.message.includes('手动改'), '提示里说明了改动和怎么调整');
  eq(set.effectiveConfig(set.getProfile(p, 'a.png')).recall.mode, 'index', '生效');
  const m = set.setSetting(p, 'a.png', 'recall.mode', 'full');
  ok(m.ok && m.warning.includes('不建议'), '手动改成不建议的档位：允许，但给出提醒');
  eq(set.setSetting(p, 'a.png', 'recall.mode', 'off').warning, '', '手动改成「不放」不提醒');
  eq(set.setSetting(p, 'a.png', 'recall.mode', 'bogus').ok, false, '乱填的档位不保存');
  const back = set.switchIntegration(p, 'a.png', 'standalone');
  eq([back.changes[0].from, back.changes[0].to, set.getProfile(p, 'a.png').integration], ['off', 'full', 'standalone'], '切回独立使用时同样自动换档');
  eq(set.switchIntegration(p, 'a.png', 'standalone').changes, [], '已经是建议档位时不改，并如实说明');
  eq(set.switchIntegration(p, 'none.png', 'database').ok, false, '没保存过设置的卡不能切');
});

await test('设置：控制台说明文字齐全，建议档位跟着工作方式走', () => {
  for (const [key, meta] of Object.entries(set.SETTING_NOTES)) {
    ok(meta.label && meta.note && meta.note.length >= 10, `「${key}」要有标题和备注`);
    for (const o of meta.options || []) ok(o.label && o.note, `「${key}」的选项「${o.value}」要有备注`);
  }
  const rec = integration => set.describeSetting('recall.mode', { integration, config: rawCfg() }).options.filter(o => o.recommended).map(o => o.value);
  eq([rec('standalone'), rec('database')], [['full'], ['index']], '建议档位');
  eq(set.describeSetting('recall.mode', { integration: 'database', config: { collections: [], recall: { mode: 'full' } } }).warning.includes('各放一遍'), true, '当前选择不合适时带警告');
  eq(set.describeSetting('integration', { integration: 'database', config: rawCfg() }).current, 'database', '工作方式本身也有说明');
  eq(set.describeSetting('nope', null), null, '不认识的设置');
});

await test('设置：没保存过时，采用卡里自带的那份（换设备、导入分享卡）', () => {
  const card = kit.planInjection(sampleCard(), { components: sampleParts(), summaryMode: 'merge',
    inspection: kit.inspectCard(sampleCard()), adapterConfig: rawCfg(), integration: 'database' }).card;
  const p = set.createProfiles();
  const r = set.resolveProfile(p, 'new.png', card);
  eq([r.source, r.profile.integration, r.profile.config.collections[0].id], ['card', 'database', '人'], '从卡里取');
  set.saveProfile(p, 'new.png', { config: { collections: [] } });
  eq(set.resolveProfile(p, 'new.png', card).source, 'saved', '保存过的优先');
  eq(set.resolveProfile(p, 'other.png', sampleCard()).source, 'none', '都没有');
});

// ───────── v0.4：给非 MVU 卡注入预设的 MVU 结构 ─────────
const plugin = p => join(here, '..', p);
const readSections = id => mvu.readPresetFiles(id, p => readFileSync(plugin(p), 'utf8'));
/** 装一套预设会往世界书里加几条（随版块文件变，测试里不写死） */
const presetEntryCount = async (id, withRules = true) => mvu.buildMvuComponents(id, await readSections(id), { parseYaml: kitParse, withRules }).components.entries.length;
// 第 27 条：旧预设「简易」（基础）、「仅记录」拿掉了，只留几份数据当测试样本（test/样本/旧预设<名字>/）——已经装了它的卡还在用这套结构（按名字做键的角色、带适配配置），
// 自动存档、面板这些测试拿它当一张「旧卡」的数据
const oldPreset = id => Object.fromEntries([['initVar', '初始变量.json'], ['adapter', '适配配置.json'], ['panel', '面板布局.json']]
  .filter(([, f]) => existsSync(plugin(`test/样本/旧预设${id}/${f}`)))
  .map(([k, f]) => [k, readFileSync(plugin(`test/样本/旧预设${id}/${f}`), 'utf8')]));
const OUTPUT_FORMAT = readFileSync(plugin(mvu.OUTPUT_FORMAT_FILE), 'utf8').trim();
const plainCard = () => ({ name: '无变量卡', data: { name: '无变量卡',
  character_book: { name: '书', extensions: {}, entries: [{ id: 0, comment: '世界观', content: '小镇。', enabled: true, keys: ['小镇'] }] },
  extensions: { regex_scripts: [{ id: 'r1', scriptName: '美化', findRegex: '/x/g', disabled: false }] } } });

/**
 * 假的酒馆服务器：只有本插件用到的几个接口。合并规则照 SillyTavern 1.18.0 的源码抄
 * （src/util.js 的 deepMerge、src/endpoints/characters.js 的 processUnsetSentinels），连它的坑也照抄。
 */
function fakeTavern({ cards = {}, worlds = {} } = {}) {
  const isO = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const UN = '__@@UNSET@@__';
  const deepMerge = (target, source) => {
    const output = Object.assign({}, target);
    if (isO(target) && isO(source)) {
      for (const key of Object.keys(source)) {
        if (isO(source[key])) {
          if (!(key in target)) Object.assign(output, { [key]: source[key] });
          else output[key] = deepMerge(target[key], source[key]);
        } else Object.assign(output, { [key]: source[key] });
      }
    }
    return output;
  };
  const unset = (target, source) => {
    for (const key of Object.keys(source)) {
      if (source[key] === UN) delete target[key];
      else if (isO(source[key]) && isO(target[key])) unset(target[key], source[key]);
    }
  };
  const merge = (card, update) => { const u = clone(update); const out = deepMerge(card, u); unset(out, u); return clone(out); };
  const t = { cards, worlds, calls: [], failOn: '', merge };
  t.post = async (url, body) => {
    t.calls.push({ url, body: clone(body) });
    if (t.failOn && url === t.failOn) throw new Error('服务器出错（测试故意的）');
    if (url === '/api/characters/get') { if (!cards[body.avatar_url]) throw new Error('404'); return clone(cards[body.avatar_url]); }
    if (url === '/api/characters/duplicate') {
      if (!cards[body.avatar_url]) throw new Error('404');
      const base = body.avatar_url.replace(/\.png$/, '');
      let n = 1;
      while (cards[`${base}_${n}.png`]) n++;
      cards[`${base}_${n}.png`] = clone(cards[body.avatar_url]);
      return { path: `${base}_${n}.png` };
    }
    if (url === '/api/characters/merge-attributes') {
      const { avatar, ...update } = body;
      if (!cards[avatar]) throw new Error('404');
      const next = merge(cards[avatar], update);
      // 酒馆写卡前的校验（src/validator/TavernCardValidator.js）：内嵌世界书必须有 extensions 和 entries
      const book = next.data && next.data.character_book;
      if (book && !(Object.hasOwn(book, 'extensions') && Object.hasOwn(book, 'entries'))) throw new Error('400 Validation failed: data.character_book');
      cards[avatar] = next;
      return 'OK';
    }
    if (url === '/api/worldinfo/get') return worlds[body.name] ? clone(worlds[body.name]) : { entries: {} };
    if (url === '/api/worldinfo/edit') { if (!body.data || !('entries' in body.data)) throw new Error('400'); worlds[body.name] = clone(body.data); return { ok: true }; }
    if (url === '/api/worldinfo/delete') { if (!worlds[body.name]) throw new Error('500'); delete worlds[body.name]; return 'OK'; }
    throw new Error(`假服务器不认识的接口：${url}`);
  };
  t.io = { post: t.post, readFile: async p => readFileSync(plugin(p), 'utf8') };
  return t;
}

await test('MVU 预设：组装出的组件带记号、条目位置正确、正则行为正确', async () => {
  const built = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse, withRules: false });
  const { scripts, regexes, entries } = built.components;
  ok([...scripts, ...regexes].every(c => c.id.startsWith('mvk-') && c.role === 'mvu'), '编号带 mvk- 前缀，标为 MVU 预设');
  eq(scripts.map(s => s.id), ['mvk-mvu-schema', 'mvk-mvu-runtime'], '先注册结构，再加载 MVU');
  ok(scripts[1].content.includes(mvu.PINNED.mvuBundle), 'MVU 本体用固定版本');
  eq(entries.map(e => [e.comment, e.enabled, e.extensions.depth]), [
    ['[InitVar][存档插件]初始变量', false, 0], ['[存档插件]当前变量', true, 2],
    ['[mvu_update][存档插件]变量更新规则·核心', true, 1], ['[mvu_update][存档插件]变量更新规则·基础字段', true, 1],
    ['[mvu_update][存档插件]变量输出格式', true, 0], ['[mvu_kit][存档插件]核心', false, 0], ['[mvu_kit][存档插件]基础字段', false, 0]], '初始变量、作者参数条目停用；其余按深度插入');
  ok(JSON.parse(entries[0].content).记事 && JSON.parse(entries[0].content).主角, '初始变量原样写入');
  ok(built.authorEntries && built.adapterConfig && built.adapterConfig.collections.some(c => c.id === '角色'), '作者参数解析出配套的适配配置');
  const ruleText = entries.find(e => e.comment === '[mvu_update][存档插件]变量更新规则·核心').content;
  ok(!ruleText.includes('{{') && ruleText.includes('/记事/总结/'), '共用的记事规则填进了核心规则，没有留下占位符');
  const re = id => { const r = regexes.find(x => x.id === id); const m = /^\/([\s\S]*)\/([a-z]*)$/.exec(r.findRegex); return [new RegExp(m[1], m[2]), r]; };
  const done = '正文。\n<UpdateVariable>\n<Analysis>好感+5</Analysis>\n<JSONPatch>[{"op":"delta","path":"/角色/艾莉娅/好感","value":5}]</JSONPatch>\n</UpdateVariable>';
  const half = '正文。\n<UpdateVariable>\n<Analysis>还在写';
  const [fold, foldR] = re('mvk-mvu-fold');
  ok(foldR.markdownOnly && !foldR.promptOnly && done.replace(fold, foldR.replaceString).includes('<details><summary>变量更新</summary>'), '显示时折叠完整的更新块');
  eq(half.replace(fold, foldR.replaceString), half, '没写完的不归折叠管');
  const [pend, pendR] = re('mvk-mvu-pending');
  eq(half.replace(pend, pendR.replaceString), '正文。\n<details><summary>变量更新中…</summary></details>', '没写完的显示「更新中」');
  eq(done.replace(pend, pendR.replaceString), done, '写完的不归「更新中」管');
  const [strip, stripR] = re('mvk-mvu-strip');
  ok(stripR.promptOnly && !stripR.markdownOnly, '这条只作用于发给模型的内容');
  eq([done.replace(strip, ''), half.replace(strip, '')], ['正文。\n', '正文。\n'], '发给模型时去掉更新块（含没写完的）');
  const [echo, echoR] = re('mvk-var-echo');
  ok(echoR.markdownOnly && echoR.promptOnly && echoR.placement.join() === '2', '照抄的变量块：显示和发给模型时都去掉，只管模型回复，不改聊天记录原文（世界书里的「当前变量」不受影响）');
  const copied = '<status_current_variables>\n角色:\n  钱掌柜: {}\n</status_current_variables>\n\n钱掌柜笑眯眯地接过铜钱。';
  eq(copied.replace(echo, echoR.replaceString), '钱掌柜笑眯眯地接过铜钱。', '回复开头照抄的变量块去掉');
  const open = '<status_current_variables>\n角色:';
  eq(open.replace(echo, echoR.replaceString), open, '没写完整的不动（免得把整条回复吃掉）');
  const cur = entries.find(e => e.comment === '[存档插件]当前变量').content;
  ok(cur.includes('不要复述、不要照抄') && cur.includes('不要自己另写一份变量清单') && !cur.includes('变量更新规则写'), '「当前变量」后面写明只供参考、不要照抄、不要另写变量清单（不提「按规则改变量」：额外模型方式下正文模型会因此自己编一个更新块）');
});

await test('MVU 预设：MVU 本体和结构适配器主源失败时换备用镜像', async () => {
  const built = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse });
  const [schema, runtime] = built.components.scripts.map(s => s.content);
  eq(mvu.mirrorsOf(mvu.PINNED.mvuBundle).map(u => new URL(u).host), ['testingcf.jsdelivr.net', 'cdn.jsdelivr.net', 'gcore.jsdelivr.net'], '先 testingcf，再 cdn，最后 gcore');
  for (const [code, url, what] of [[runtime, mvu.PINNED.mvuBundle, 'MVU 本体'], [schema, mvu.PINNED.mvuZod, '结构适配器']]) {
    ok(!/^\s*import\s/m.test(code), `${what}：没有静态 import（静态 import 失败就没法换源）`);
    for (const u of mvu.mirrorsOf(url)) ok(code.includes(JSON.stringify(u)), `${what}：带着 ${new URL(u).host} 的固定版本地址`);
    const tmp = join(tmpdir(), `mvk-loader-${process.pid}.mjs`);
    writeFileSync(tmp, code);
    try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); } finally { unlinkSync(tmp); }
  }
  // 把 import(url) 换成假的加载函数，在异步函数里跑加载那一段
  const loader = runtime.replace(/^\/\/[^\n]*\n/, '').replace('import(url)', '__imp(url)');
  const AsyncFn = Object.getPrototypeOf(async () => {}).constructor;
  const run = async failHosts => {
    const tried = []; const toasts = [];
    const imp = async u => { tried.push(new URL(u).host); if (failHosts.includes(new URL(u).host)) throw new Error('网络错误'); return { ok: true }; };
    const quiet = { warn() {} };
    let err = null;
    try { await new AsyncFn('__imp', 'toastr', 'console', loader)(imp, { error: m => toasts.push(m) }, quiet); } catch (e) { err = e; }
    return { tried, toasts, err };
  };
  eq((await run([])).tried, ['testingcf.jsdelivr.net'], '主源能用：只加载一次');
  eq((await run(['testingcf.jsdelivr.net'])).tried, ['testingcf.jsdelivr.net', 'cdn.jsdelivr.net'], '主源失败：换备用镜像');
  eq((await run(['testingcf.jsdelivr.net', 'cdn.jsdelivr.net'])).tried, ['testingcf.jsdelivr.net', 'cdn.jsdelivr.net', 'gcore.jsdelivr.net'], '前两个都失败：换第三个');
  const all = await run(['testingcf.jsdelivr.net', 'cdn.jsdelivr.net', 'gcore.jsdelivr.net']);
  ok(all.err && all.toasts.length === 1 && all.toasts[0].includes('所有地址都加载失败'), '都失败：弹一次提示并报错');
});

await test('MVU 预设：只给没有 MVU 的卡装；装上、撤回都不伤原卡', async () => {
  const original = deepFreeze(plainCard());
  const inspection = kit.inspectCard(original);
  eq(inspection.hasMvu, false, '原卡没有 MVU');
  eq(mvu.checkMvuInjection(inspection, '必装'), { ok: true, reasons: [], warnings: [] }, '可以装');
  const built = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse });
  const parts = { scripts: [...sampleParts().scripts, ...built.components.scripts], regexes: built.components.regexes, entries: built.components.entries };
  const r = kit.planInjection(original, { components: parts, inspection, mvuPreset: '必装', adapterConfig: built.adapterConfig });
  eq(r.changes.added, { scripts: 4, regexes: 4, entries: built.components.entries.length }, '插件组件和 MVU 预设一起装上');
  eq(r.card.data.character_book.entries[0], plainCard().data.character_book.entries[0], '原有条目不动');
  eq(kit.inspectCard(r.card).installed.mvuPreset, '必装', '安装记录里写明预设');
  eq(kit.removeInjection(r.card), plainCard(), '撤回后与原卡完全一致');
  const bare = () => ({ name: '空白卡', data: { name: '空白卡' } });
  const bareInfo = kit.inspectCard(bare());
  const rb = kit.planInjection(bare(), { components: parts, inspection: bareInfo, mvuPreset: '必装' });
  ok(rb.card.data.character_book.entries.length === built.components.entries.length && rb.card.data.extensions.tavern_helper.scripts.length === 4, '空白卡也能装');
  eq(kit.removeInjection(rb.card), bare(), '空白卡撤回后不留空壳（世界书、脚本区、正则区、扩展区都是插件新建的）');
  const again = kit.planInjection(rb.card, { components: parts, inspection: bareInfo, mvuPreset: '必装' });
  eq(kit.removeInjection(again.card), bare(), '重复安装后撤回，同样不留空壳');
  let msg = '';
  try { kit.planInjection(original, { components: parts, inspection }); } catch (e) { msg = e.message; }
  ok(msg.includes('mvuPreset'), '带了预设内容却没写是哪一套：拒绝');
  const mvuCard = sampleCard();
  const mvuInfo = kit.inspectCard(mvuCard);
  const no = mvu.checkMvuInjection(mvuInfo, '必装');
  ok(!no.ok && no.reasons[0].includes('已经在用 MVU'), '已有 MVU 的卡：检查不通过');
  msg = '';
  try { kit.planInjection(mvuCard, { components: parts, inspection: mvuInfo, mvuPreset: '必装', summaryMode: 'merge' }); } catch (e) { msg = e.message; }
  ok(msg.includes('已经在用 MVU'), '已有 MVU 的卡：注入时也拒绝');
});

await test('MVU 预设：清单里只有四类版块预设（第 27 条拿掉旧预设）；旧预设不能装、名字带「（旧）」；结构不对、不认识的预设都拒绝', async () => {
  const list = mvu.listMvuPresets();
  eq(list.map(p => [p.id, p.label, p.available]), [['必装', '必装（测试中）', true], ['战斗向', '战斗向（测试中）', true], ['生活向', '生活向（测试中）', true], ['全面向', '全面向（测试中）', true]], '清单');
  const d = set.describeSetting('mvuPreset', null);
  eq(d.options.map(o => [o.value, o.disabled]), [['', false], ['必装', false], ['战斗向', false], ['生活向', false], ['全面向', false]], '控制台选项跟着清单走');
  ok(Object.values(mvu.MVU_PRESETS).every(p => p.sections && !('shelved' in p) && !('credit' in p) && !('needsExtraModel' in p)), '都是按版块组装的，没有备选、署名、额外模型这些旧字段');
  ok(!set.describeSetting('mvuRules', null).note.includes('联动') && !set.describeSetting('mvuRules', null).note.includes('重型'), '通用规则的说明不再提旧预设');
  const info = kit.inspectCard(plainCard());
  for (const [old, label] of [['简易', '基础（旧）'], ['仅记录', '仅记录（旧）'], ['重型', '重型（旧）'], ['UniPhone', 'UniPhone 结构（旧）'], ['联动', '重型 + UniPhone 联动（旧）'], ['通用骨架', '通用骨架（旧）']]) {
    ok(!mvu.MVU_PRESETS[old] && !mvu.checkMvuInjection(info, old).ok, `「${old}」不在清单里、不能装`);
    eq(host.presetLabel(old), label, `装过「${old}」的旧卡显示旧名字`);
  }
  eq(host.presetLabel('必装'), '必装（测试中）', '新预设照清单的名字');
  const files = await readSections('必装');
  let msg = '';
  try { mvu.buildMvuComponents('必装', { ...files, tail: files.tail.split('registerMvuSchema(').join('register(') }); } catch (e) { msg = e.message; }
  ok(msg.includes('registerMvuSchema'), '结构文件不对时拒绝组装');
  msg = '';
  try { mvu.buildMvuComponents('不存在', {}); } catch (e) { msg = e.message; }
  ok(msg.includes('不认识'), '不认识的预设');
  ok(!existsSync(plugin('适配配置示例')) && !existsSync(plugin('预设/简易')) && !existsSync(plugin('参考规范/MVU骨架.zod.js')), '旧文件不在插件目录里了（v0.9.0 起只在开发者本地的归档）');
  ok(readFileSync(plugin('.gitignore'), 'utf8').split(/\r?\n/).includes('归档/'), '开发归档、备份不进仓库（.gitignore 里有 归档/）');
  ok(/class="mvk-phone-app is-camp-studio"/.test(readFileSync(plugin('index.js'), 'utf8')), '手机资料库 APP 带 is-camp-studio（躲开 UniPhone 清零 margin、padding 的规则）');
  // v0.9 发布：扩展页抽屉里下载的两份给卡作者的文档在插件目录里
  for (const f of ['文档/接口列表.md', '文档/用存档插件制卡.md']) ok(existsSync(plugin(f)) && readFileSync(plugin(f), 'utf8').includes('v0.9.0'), `${f} 在、写着 v0.9.0`);
});

// 小手机系两套结构里照搬的那一段，以及在本机有 Zod 时把结构真跑起来
const checkSyntax = (code, tag) => {
  const tmp = join(tmpdir(), `mvk-schema-${tag}-${process.pid}.mjs`);
  writeFileSync(tmp, code);
  try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); } finally { unlinkSync(tmp); }
};
let zodLib = null;
try { zodLib = createRequire(import.meta.url)('zod'); } catch { /* 本机没有 Zod：只做语法检查和字段对照 */ }
// ───────── 变量面板（只读展示当前变量） ─────────
await test('设置：变量面板的开关——用自带预设默认开，卡自己有 MVU 默认关，都可以手动改', async () => {
  const plain = kit.inspectCard(plainCard());
  eq(set.resolveStatusPanel(null, plain), { enabled: false, source: 'default', defaultValue: false, reason: '这张卡没有 MVU 变量，没有内容可以显示。' }, '没有变量的卡：关');
  const picking = set.resolveStatusPanel(null, plain, { pendingPreset: '重型' });
  ok(picking.enabled && picking.source === 'default' && picking.reason.includes('重型'), '安装向导里选了自带预设：默认勾上');
  const built = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse });
  const injected = kit.planInjection(plainCard(), { components: built.components, inspection: plain, mvuPreset: '必装', adapterConfig: built.adapterConfig }).card;
  const mine = kit.inspectCard(injected);
  ok(mine.hasMvu && mine.installed.mvuPreset === '必装', '装了自带预设的卡，检查结果里既有 MVU 也记着是哪套预设');
  ok(set.resolveStatusPanel(null, mine).enabled, '装了自带预设的卡：默认开（不会因为「有 MVU」被当成原生卡）');
  const native = kit.inspectCard(sampleCard());
  const off = set.resolveStatusPanel(null, native);
  ok(native.hasMvu && !off.enabled && off.reason.includes('冲突'), '卡自己带 MVU：默认关，并说明原因');
  const profiles = set.createProfiles();
  ok(set.saveProfile(profiles, 'a.png', { config: built.adapterConfig }).ok, '先保存一份设置');
  ok(set.setSetting(profiles, 'a.png', 'statusPanel', false).ok, '用自带预设的卡可以手动关掉');
  eq([set.resolveStatusPanel(set.getProfile(profiles, 'a.png'), mine).enabled, set.resolveStatusPanel(set.getProfile(profiles, 'a.png'), mine).source], [false, 'user'], '手动关掉后以用户的选择为准');
  set.setSetting(profiles, 'a.png', 'statusPanel', true);
  const forced = set.resolveStatusPanel(set.getProfile(profiles, 'a.png'), native);
  ok(forced.enabled && forced.source === 'user' && forced.reason.includes('手动打开'), '原生 MVU 卡也可以手动打开');
  ok(core.normalizeConfig(set.getProfile(profiles, 'a.png').config).errors.length === 0, '多这一项不影响配置检查');
  const d = set.describeSetting('statusPanel', set.getProfile(profiles, 'a.png'));
  eq([d.current, d.options.map(o => o.value)], [true, [true, false]], '控制台能读到当前选择和两个选项');
  ok(d.note.includes('默认打开') && d.note.includes('默认关闭'), '说明里写了两种默认');
});
await test('变量面板：按预设的排版整理当前变量；只读；排版里没有的变量也全部看得到，$ 和 _ 开头的做标记', () => {
  const stat = deepFreeze({
    世界: { 时间: '第三天 傍晚', 地点: '王国·港口', 天气: '' },
    主角: { 状态: '疲惫', 生命: { 当前: 40, 上限: 100 }, 金钱: 12, _出身: '港口', $开关: true },
    角色: { 艾莉娅: { 身份: '船长', 好感: 15, 活跃: true, 位置: '码头' }, 老周: { 身份: '守卫', 好感: -3, 活跃: false } },
    物品: {}, 任务: { 送信: { 状态: '已完成', 进度: '送到了', 活跃: false }, 找船: { 状态: '进行中', 进度: '问了两家', 活跃: true } },
    记事: { 摘要: [], 总结: {}, 大总结: {}, 未了结: { open00001: { 名称: '账本的下落', 进度: '还没找到', 活跃: true } }, 卡自己记的: '一句话' }, 卡自己加的: { 声望: 5 }, _内部: 1, $隐藏: { a: 1 },
  });
  const layout = deepFreeze(JSON.parse(oldPreset('简易').panel));
  eq(status.checkLayout(layout), [], '布局合格');
  const m = status.buildStatusModel(stat, layout);
  eq(m.header.map(h => h.text), ['第三天 傍晚', '王国·港口'], '页头只放有内容的项');
  eq(m.sections.map(s => [s.label, s.kind, s.empty]), [['主角', 'fields', false], ['世界', 'fields', false], ['角色', 'collection', false],
    ['物品', 'collection', true], ['任务', 'collection', false], ['未了结', 'collection', false], ['记事', 'fields', true],
    ['记事（其余）', 'fields', false], ['卡自己加的', 'fields', false], ['_内部', 'fields', false], ['$隐藏', 'fields', false]],
  '各区；空的标出来；排版外的变量全部排在最后（只排了一部分的那一块，剩下的另成一块）；$ 和 _ 开头的也显示');
  eq(m.sections.slice(-2).map(s => s.mark), ['readonly', 'hidden'], '顶层的 _、$ 开头的块带标记');
  eq(m.sections[0].node.entries.filter(e => e.mark).map(e => [e.label, e.mark]), [['_出身', 'readonly'], ['$开关', 'hidden']], '嵌套在里面的 _、$ 开头的字段也带标记');
  ok(m.sections[6].note.includes('收进存档'), '记事那一块说明为什么是空的');
  const chars = m.sections[2].items;
  eq(chars.map(i => [i.name, i.badge, i.sub, i.dim, i.dimLabel]), [['艾莉娅', '好感 15', '船长 · 码头', false, ''], ['老周', '好感 -3', '守卫', true, '已离场']], '角色卡片：名字、好感、身份位置；不在场的变淡并排后');
  eq(m.sections[4].items.map(i => [i.name, i.dim]), [['找船', false], ['送信', true]], '结束的任务排到后面');
  eq(m.sections[0].node.entries.find(e => e.label === '生命').node.kind, 'meter', '当前 / 上限 画成进度条');
  const auto = status.buildStatusModel(stat, null);
  eq(auto.sections.map(s => [s.label, s.kind]), [['世界', 'fields'], ['主角', 'fields'], ['角色', 'collection'], ['物品', 'fields'], ['任务', 'collection'], ['记事', 'fields'], ['卡自己加的', 'fields'], ['_内部', 'fields'], ['$隐藏', 'fields']], '没有布局时按形状自动排，$、_ 开头的也排进来');
  eq([status.buildStatusModel(null, layout).empty, status.buildStatusModel({}, null).sections.length], [true, 0], '没有变量时不报错');
  ok(status.checkLayout({ sections: [{ path: 'a' }, { path: 'a' }, { kind: 'x', path: 'b' }, {}] }).length === 3, '布局写错会被指出来');
});

await test('变量面板：界面代码能画出来（用假的页面环境跑），没有任何按钮会改数据', async () => {
  // 最小的假页面：只记下标签、类名、文字和子节点，够检查画了什么
  const mk = tag => {
    const n = { tag, className: '', textContent: '', children: [], attrs: {}, style: {}, listeners: {},
      append(...c) { n.children.push(...c.filter(x => x !== undefined && x !== null)); },
      replaceChildren(...c) { n.children = c; },
      setAttribute(k, v) { n.attrs[k] = String(v); },
      addEventListener(t, f) { n.listeners[t] = f; },
      remove() { n.removed = true; }, focus() {} };
    return n;
  };
  const prev = globalThis.document;
  globalThis.document = { createElement: mk, body: mk('body') };
  try {
    const ui = await import('../ui/status.mjs');
    const host = mk('div');
    const stat = deepFreeze({ 世界: { 时间: '傍晚', 地点: '港口' }, 主角: { 生命: { 当前: 40, 上限: 100 } },
      角色: { 艾莉娅: { 身份: '船长', 好感: 15, 在场: true, 描述: '<img src=x onerror=alert(1)>' } }, 物品: {}, 任务: {}, 记事: { 摘要: [], 总结: {}, 大总结: {} }, _内部: { $开关: true } });
    const panel = ui.mountStatusPanel(host, { data: stat, layout: JSON.parse(oldPreset('简易').panel) });
    const all = n => [n, ...n.children.flatMap(all)];
    const texts = () => all(host).map(n => String(n.textContent)).filter(Boolean);
    ok(texts().includes('变量面板 · 基础') && texts().includes('只读') && texts().includes('傍晚'), '画出标题、只读标记和页头');
    const tabs = all(host).filter(n => n.className.startsWith('mvk-st-tab'));
    eq(tabs.map(t => t.children[0].textContent), ['主角', '世界', '角色', '物品', '任务', '未了结', '记事', '_内部'], '左边是各个分区（排版外的也在）');
    ok(all(tabs[7]).some(n => n.className.includes('mvk-mark-readonly') && n.textContent === '模型只读'), '_ 开头的分区带「模型只读」标记');
    eq(all(host).filter(n => n.tag === 'button').length, tabs.length, '页面上的按钮只有切换分区这一种');
    tabs[7].listeners.click();
    ok(all(host).some(n => n.className.includes('mvk-mark-hidden') && n.textContent === '不发给模型' && n.title.includes('$ 开头')), '$ 开头的字段带「不发给模型」标记和说明');
    all(host).filter(n => n.className.startsWith('mvk-st-tab'))[2].listeners.click();
    ok(texts().includes('艾莉娅') && texts().includes('好感 15') && texts().includes('<img src=x onerror=alert(1)>'), '切到角色：卡片画出来；变量里的内容当纯文字，不当网页代码');
    all(host).filter(n => n.className.startsWith('mvk-st-tab'))[3].listeners.click();
    ok(texts().includes('「物品」现在是空的'), '空的分区有说明');
    panel.update({ data: {} });
    ok(texts().includes('变量面板 · 基础'), '换成空变量不报错');
    panel.destroy();
    ok(host.children[0].removed, '可以卸掉');
  } finally { globalThis.document = prev; }
});

// ───────── 外壳（第一步）：取数函数 + 入口脚本在假酒馆里跑一遍 ─────────
await test('控制台核对当前卡（第 27a 条）：跟着当前聊天时，控制台的卡和酒馆此刻的卡对不上就不动手；另选了卡时不核对；确认框带头像文件名', () => {
  eq(host.currentCardDrift({ following: true, viewId: '测试用_1.png', liveId: '测试用_1.png' }), '', '对得上');
  const m = host.currentCardDrift({ following: true, viewId: '测试用_1.png', liveId: '测试用_2.png' });
  ok(m.includes('「测试用_1.png」') && m.includes('「测试用_2.png」') && m.includes('没有动手'), m);
  ok(host.currentCardDrift({ following: true, viewId: '测试用_1.png', liveId: '' }).includes('没有选卡'), '酒馆那边没选卡也算对不上');
  eq(host.currentCardDrift({ following: false, viewId: '测试用_1.png', liveId: '测试用_2.png' }), '', '在「看哪张卡」里另选了卡：本来就不是当前聊天的卡，不核对');
  eq([host.cardTitle('测试用', '测试用_2.png'), host.cardTitle('测试用', '')], ['「测试用」（测试用_2.png）', '「测试用」'], '同名卡分得出');
});

await test('外壳：从聊天记录取此刻的变量、读仓库、把角色变成卡片形状，都不改动原数据', () => {
  const chat = deepFreeze([
    { mes: '开场', swipe_id: 0, variables: [{ stat_data: { 主角: { 金钱: 1 } } }] },
    { mes: '玩家', is_user: true },
    { mes: '回复', swipe_id: 1, variables: [{ stat_data: { 主角: { 金钱: 5 } } }, { stat_data: { 主角: { 金钱: 9 } }, 别的: 1 }] },
    { mes: '没有变量的一层', swipe_id: 0, variables: [{}] },
  ]);
  eq(host.latestStatData(chat), { floor: 2, data: { 主角: { 金钱: 9 } } }, '从后往前找第一层带 stat_data 的，取当前 swipe 的那份');
  eq([host.latestStatData([]), host.latestStatData(null), host.latestStatData([{ mes: 'x' }])], [null, null, null], '没有变量时返回空');
  const empty = host.readStore({});
  eq([Object.keys(empty.objects).length, empty.backups.length], [0, 0], '没有仓库时给一个空仓库');
  const meta = deepFreeze({ variables: { [host.STORE_KEY]: { version: 1, objects: { 角色: { a: { name: 'a', aliases: [], snapshots: [] } } }, backups: [], dex: {} } } });
  eq(Object.keys(host.readStore(meta).objects.角色), ['a'], '读到聊天变量里的仓库');
  eq(Object.keys(host.readStore({ variables: { [host.STORE_KEY]: JSON.stringify(meta.variables[host.STORE_KEY]) } }).objects), ['角色'], '存成文字的也认');
  const chars = deepFreeze([{ name: '甲', avatar: '甲.png', data: { name: '甲', extensions: {} } }, { name: '乙', avatar: '乙.png' }]);
  eq(host.cardOf(chars, '0'), { id: '甲.png', card: { name: '甲', data: { name: '甲', extensions: {} } } }, '角色 → 卡片，标识用头像文件名');
  eq([host.cardOf(chars, undefined), host.cardOf(chars, 1), host.cardOf(chars, 9)], [null, null, null], '没选角色、数据没加载全、序号不对：都返回空');
  eq(host.activeKeysOf({ 角色: { 艾莉娅: {} }, 系统: { 任务: { T1: {} } } }, { collections: [{ id: '角色', path: '角色' }, { id: '任务', path: '系统.任务' }, { id: '物品', path: '物品' }] }),
    { 角色: ['艾莉娅'], 任务: ['T1'], 物品: [] }, '告诉查看页哪些对象还在变量里（只给键名）');
  const plain = kit.inspectCard(plainCard());
  ok(host.describeInspection(plain)[0].includes('没有 MVU'), '没有变量的卡');
  ok(host.describeInspection(kit.inspectCard(sampleCard()))[0].includes('自己带有 MVU'), '卡自己带 MVU');
  ok(host.describeInspection(null)[0].includes('还没有选中'), '没选卡');
});

await test('悬浮球：松手贴到近的一边，离顶部按比例存；存坏的位置换成默认', async () => {
  const b = await import('../ui/ball.mjs');
  eq(b.snapBall({ x: 100, y: 22, size: 44, vw: 1000, vh: 800 }), { side: 'left', top: 0 }, '左半边贴左；拖到最上面是 0');
  eq(b.snapBall({ x: 900, y: 422, size: 44, vw: 1000, vh: 800 }), { side: 'right', top: 0.529 }, '右半边贴右；离顶部按（窗口高 − 球高）的比例');
  eq(b.snapBall({ x: 500, y: 5000, size: 44, vw: 1000, vh: 800 }), { side: 'right', top: 1 }, '拖出屏幕外：夹回屏幕里；正中间算右边');
  eq([b.normalizeBallPos(null), b.normalizeBallPos({ side: 'left', top: '0.2' }), b.normalizeBallPos({ side: 'up', top: 'x' }), b.normalizeBallPos({ top: 7 })],
    [{ side: 'right', top: 0.66 }, { side: 'left', top: 0.2 }, { side: 'right', top: 0.66 }, { side: 'right', top: 1 }], '没存过、存坏了：右边靠下；超出范围的夹住');
});

await test('外壳：入口脚本在假的酒馆页面里能跑起来——控制台、菜单入口、面板开关、更新提示', async () => {
  const mk = tag => {
    const n = { tag, className: '', textContent: '', children: [], attrs: {}, style: {}, listeners: {}, hidden: false,
      // 挂到别处的节点先从原来的地方拿走（控制台、资料库切页签时会把共用的一块挪过去）
      adopt(c) { const list = c.filter(x => x !== undefined && x !== null); for (const x of list) { if (x.parent) x.parent.children = x.parent.children.filter(y => y !== x); x.parent = n; } return list; },
      append(...c) { const l = n.adopt(c); n.children.push(...l); },
      prepend(...c) { const l = n.adopt(c); n.children.unshift(...l); },
      replaceChildren(...c) { for (const x of n.children) x.parent = null; n.children = n.adopt(c); },
      setAttribute(k, v) { n.attrs[k] = String(v); },
      addEventListener(t, f) { n.listeners[t] = f; },
      contains(x) { return all(n).includes(x); },
      remove() { n.removed = true; }, focus() {}, click() { n.clicked = true; }, getAttribute(k) { return n.attrs[k]; },
      classList: { toggle(c, on) { const set = new Set(n.className.split(' ').filter(Boolean)); if (on ?? !set.has(c)) set.add(c); else set.delete(c); n.className = [...set].join(' '); }, add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); }, contains(c) { return n.className.split(' ').includes(c); } },
      get lastChild() { return n.children[n.children.length - 1] || null; }, get firstChild() { return n.children[0] || null; },
      querySelector(sel) { return all(n).slice(1).find(x => !x.removed && ` ${x.className} `.includes(` ${sel.slice(1)} `)) || null; }, showModal() { n.open = true; }, close() { n.open = false; if (n.listeners.close) n.listeners.close(); } };
    return n;
  };
  const all = n => [n, ...n.children.flatMap(all)];
  const hosts = { extensions_settings2: mk('div'), extensionsMenu: mk('div') };
  for (const [id, n] of Object.entries(hosts)) n.id = id;
  const body = mk('body');
  const find = id => [...Object.values(hosts), body].flatMap(all).find(n => n.id === id && !n.removed) || null;
  const built = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse });
  const info = kit.inspectCard(plainCard());
  const withPreset = kit.planInjection(plainCard(), { components: built.components, inspection: info, mvuPreset: '必装', adapterConfig: built.adapterConfig }).card;
  const mustInit = () => JSON.parse(built.components.entries.find(e => e.comment === '[InitVar][存档插件]初始变量').content);
  const handlers = {};
  const context = {
    extensionSettings: {}, saved: 0, saveSettingsDebounced() { context.saved++; },
    eventSource: { on(n, f) { (handlers[n] = handlers[n] || []).push(f); }, removeListener(n, f) { handlers[n] = (handlers[n] || []).filter(x => x !== f); } },
    eventTypes: { CHAT_COMPLETION_PROMPT_READY:'prompt_ready', GENERATE_AFTER_COMBINE_PROMPTS:'combined', GENERATE_AFTER_DATA:'after_data', GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', MESSAGE_SENT: 'message_sent', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered', MESSAGE_UPDATED: 'message_updated', MORE_MESSAGES_LOADED: 'more_messages_loaded', CHAT_CHANGED: 'chat_id_changed', MESSAGE_RECEIVED: 'message_received', MESSAGE_SWIPED: 'message_swiped', MESSAGE_DELETED: 'message_deleted', MESSAGE_EDITED: 'message_edited', CHARACTER_EDITED: 'character_edited' },
    characters: [{ name: '无变量卡', avatar: '无变量卡.png', data: withPreset.data }, { name: '原卡', avatar: '原卡.png', data: plainCard().data }], characterId: '0',
    POPUP_TYPE: { CONFIRM: 2 }, POPUP_RESULT: { AFFIRMATIVE: 1 }, asked: [], answer: 1,
    SlashCommandParser: { commands: {}, addCommandObject(o) { this.commands[o.name] = o; } }, SlashCommand: { fromProps: p => p },
    async callGenericPopup(box, type) { context.asked.push(all(box).map(n => n.textContent).filter(Boolean)); if (context.onAsk) context.onAsk(); return type === 2 ? context.answer : 0; },
    async getCharacters() { context.characters = Object.entries(tavern.cards).map(([avatar, c]) => ({ name: c.data.name, avatar, data: c.data })); context.reloaded = (context.reloaded || 0) + 1; },
    async updateWorldInfoList() { context.worldsReloaded = true; },
    chat: [{ mes: '开场', swipe_id: 0, variables: [{ stat_data: mustInit() }] }],
    getCurrentChatId: () => 'offline', chatMetadata: {}, getRequestHeaders: () => ({}), async unshallowCharacter() {},
    metaSaved: 0, saveMetadataDebounced() { context.metaSaved++; }, prompts: {}, setExtensionPrompt(key, text, position, depth) { context.prompts[key] = { text, position, depth }; },
  };
  const tavern = fakeTavern({ cards: { '无变量卡.png': { name: '无变量卡', data: withPreset.data }, '原卡.png': plainCard() } });
  const chatNodes = [];
  const addMes = floor => { const m = mk('div'); m.className = 'mes'; m.attrs.mesid = String(floor); const b = mk('div'); b.className = 'mes_block'; const t = mk('div'); t.className = 'mes_text'; b.append(t); m.append(b); chatNodes.push(m); return m; };
  addMes(0);
  const toasts = [];
  const saved = { document: globalThis.document, SillyTavern: globalThis.SillyTavern, fetch: globalThis.fetch, toastr: globalThis.toastr };
  globalThis.document = { readyState: 'complete', createElement: mk, body, getElementById: find, addEventListener() {}, removeEventListener() {},
    querySelectorAll: sel => (sel === '#chat .mes' ? chatNodes.filter(n => !n.removed) : []),
    querySelector: sel => (sel.includes('mvk-dialog') ? all(body).find(n => n.tag === 'dialog' && n.open && !n.removed) || null : null) };
  // 真实酒馆在 SillyTavern.libs.yaml 给 yaml 库；按版块的预设装之前要用它解析作者参数（本机没有 yaml 包时用 JSON 顶替）
  globalThis.SillyTavern = { getContext: () => context, libs: { yaml: { parse: kitParse } } };
  globalThis.toastr = { info: m => toasts.push(m), error: m => toasts.push(`错误：${m}`), success: m => toasts.push(m), warning: m => toasts.push(`注意：${m}`) };
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('/api/characters/') || String(url).startsWith('/api/worldinfo/')) {
      try { const r = await tavern.post(String(url), JSON.parse(init.body)); return { ok: true, status: 200, text: async () => (typeof r === 'string' ? r : JSON.stringify(r)) }; }
      catch (e) { return { ok: false, status: 500, text: async () => e.message }; }
    }
    const full = decodeURIComponent(String(url));
    const file = full.startsWith('file:') ? fileURLToPath(String(url)) : '';
    if (!file || !existsSync(file) || full.startsWith('/api/')) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    return { ok: true, status: 200, json: async () => JSON.parse(readFileSync(file, 'utf8')), text: async () => readFileSync(file, 'utf8') };
  };
  const settle = () => new Promise(r => setTimeout(r, 30));
  try {
    const entry = await import('../index.js');
    await settle();
    const con = find(`${host.EXTENSION_ID}-console`);
    ok(con && con.className.includes('inline-drawer'), '抽屉放进了酒馆的扩展设置区');
    eq(all(con).filter(n => n.attrs.role === 'button').map(n => n.textContent), ['重新检查', '更新', '刷新页面', '打开控制台', '打开资料库', '下载：用存档插件制卡', '下载：接口列表'], '抽屉只做入口：版本与更新、打开控制台、打开资料库；外加两份给卡作者的文档下载');
    ok(all(con).some(n => String(n.textContent).startsWith('当前角色卡「无变量卡」：变量面板开，自动存档开')), '抽屉里一行状态');
    eq(all(body).filter(n => n.tag === 'dialog').length, 0, '控制台页面要点了才建');
    all(con).find(n => n.attrs.role === 'button' && n.textContent === '打开控制台').listeners.click();
    await settle();
    const pg = all(body).find(n => n.tag === 'dialog' && n.className === 'mvk-con-dialog');
    ok(pg && pg.open, '点「打开控制台」：弹出控制台页面');
    const tabsOf = (d = pg) => all(d).filter(n => n.attrs.role === 'tab');
    const selTab = (d = pg) => tabsOf(d).find(n => n.attrs['aria-selected'] === 'true').textContent;
    const tab = (label, d = pg) => tabsOf(d).find(n => n.textContent === label);
    const groupBtn = label => all(pg).find(n => n.className === 'mvk-con-group' && n.textContent === label);
    eq(tabsOf().map(n => [n.textContent, n.attrs['aria-selected'], n.hidden]), [['角色卡', 'true', false], ['卡设置', 'false', false], ['默认设置', 'false', true], ['模型接口', 'false', true], ['向量化', 'false', true]], '两组五个页签：先显示「这张卡 · 角色卡」，「通用」那组的页签收着');
    eq(all(pg).filter(n => n.className === 'mvk-con-group').map(n => [n.textContent, n.attrs['aria-pressed']]), [['这张卡', 'true'], ['通用', 'false']], '最上面二选一「这张卡 | 通用」');
    ok(all(pg).some(n => n.tag === 'select' && n.attrs['aria-label'] === '看哪张角色卡') && !all(pg).some(n => n.tag === 'select' && n.attrs['aria-label'] === '改哪一层'), '上面有选卡；「改哪一层」下拉框去掉了（两层各一个页签）');
    tab('卡设置').listeners.click();
    await settle();
    ok(all(pg).some(n => n.tag === 'select' && n.attrs['aria-label'] === '看哪张角色卡' && all(all(pg).find(x => x.attrs['aria-label'] === '卡设置' && x.attrs.role === 'tabpanel')).includes(n)), '切到「卡设置」：选卡那一块跟着挪到这一页上面');
    const texts = () => [...all(con), ...all(pg)].map(n => String(n.textContent)).filter(Boolean);
    const checkOf = text => all(pg).find(n => n.tag === 'label' && n.children.some(c => String(c.textContent).startsWith(text))).children[0];
    ok(texts().includes('「无变量卡」') && texts().some(t => t.includes('自带的预设「必装（测试中）」')), '显示当前角色卡和检查结果（预设用给人看的名字，和安装下拉框一致）');
    // 假页面没有扩展版本服务。认得目录时会发起查询并收到 404，普通目录则不会查询。
    const inExtensions = /\/scripts\/extensions\/third-party\/[^/]+\/test\/run\.mjs$/.test(import.meta.url);
    const updateHint = inExtensions ? '检查更新失败' : '没法检查更新';
    ok(texts().some(t => t.includes('当前版本 0.9.0') && t.includes(updateHint)), `模拟页面应显示版本号和「${updateHint}」`);
    ok(texts().some(t => t.includes('当前变量取自第 0 层')), '认出了这段聊天里的变量');
    const toggle = checkOf('在回复楼层下面显示变量面板');
    let wand = find(`${host.EXTENSION_ID}-wand`);
    eq(wand.children.map(n => n.children[1].textContent), ['MVU 控制台', 'MVU 资料库'], '魔法棒菜单：两项，控制台和资料库（一个开关管）');
    eq(find(`${host.EXTENSION_ID}-menu`), null, '原来的「变量面板」菜单项去掉了');
    const isBall = n => n.className.split(' ')[0] === 'mvk-ball';
    let ballNode = all(body).find(isBall);
    ok(ballNode && ballNode.className.includes('mvk-ball-right') && ballNode.style.top.includes('0.66'), `悬浮球默认在右边、靠下：${ballNode && ballNode.className} ${ballNode && ballNode.style.top}`);
    ok(typeof context.SlashCommandParser.commands.mvk.callback === 'function', '注册了 /mvk 命令');
    eq(toggle.checked, true, '用自带预设的卡：面板默认开');
    ok(texts().some(t => t.startsWith('默认：') && t.includes('必装')), '说明为什么默认开');
    toggle.checked = false;
    toggle.listeners.change();
    await settle();
    eq([toggle.checked, context.saved > 0], [false, true], '手动关掉：保存');
    eq(context.extensionSettings[host.EXTENSION_ID].profiles.cards['无变量卡.png'].config.statusPanel, false, '按角色卡记住，放在扩展设置里');
    toggle.checked = true;
    toggle.listeners.change();
    await settle();
    all(pg).find(n => n.attrs.role === 'button' && n.textContent === '打开变量面板').listeners.click();
    await settle();
    const libOf = () => all(body).find(n => n.tag === 'dialog' && n.className === 'mvk-con-dialog' && n !== pg && !n.removed);
    const dlg = libOf();
    ok(dlg && dlg.open && selTab(dlg) === '变量面板' && all(dlg).some(n => n.textContent === '变量面板 · 必装'), '点「打开变量面板」：打开资料库的「变量面板」页签，用的是这套预设的排版（各版块面板拼出来的）');
    eq(tabsOf(dlg).map(n => n.textContent), ['待处理', '变量面板', '存档', '图鉴', '备份'], '资料库五个页签（第 22c 条起多了「待处理」，放在最前面）');
    context.chat.push({ mes: '回复', swipe_id: 0, variables: [{ stat_data: { ...mustInit(), 角色: { 艾莉娅: { 身份: '船长', 好感: 5, 在场: true } } } }] });
    for (const f of handlers.message_received) f();
    await new Promise(r => setTimeout(r, 420));
    ok(all(dlg).some(n => n.className === 'mvk-count' && String(n.textContent) === '1'), '来了新消息：开着的面板跟着刷新');
    ok(texts().some(t => t.includes('当前变量取自第 1 层')), '控制台也跟着刷新');
    ok(Object.keys(handlers).includes(host.MVU_UPDATE_ENDED), '也监听了 MVU 的「变量更新结束」');
    dlg.close();
    const nativeBox = all(pg).find(n => String(n.className).includes('mvk-con-native'));
    ok(nativeBox && nativeBox.hidden, '不是原生 MVU 卡：「原生 MVU 卡：适配」那一块藏着');
    const inNative = new Set(all(nativeBox));
    const buttons = all(pg).filter(n => n.attrs.role === 'button' && !inNative.has(n)).map(n => n.textContent);
    eq(buttons, ['装上 UP 附加', '撤回 UP 附加', '在这张副本上重装', '撤回', '导出备份', '用备份还原', '这几项改回跟着默认', '恢复卡作者的设置', '打开变量面板', '补写最后一层', '这一组改回卡作者的', '存密钥', '清掉密钥', '试一下', '存密钥', '清掉密钥', '试一下向量模型', '存密钥', '清掉密钥', '试一下重排序模型', '重建这段聊天的向量'], '控制台页面上的按钮（存档、图鉴挪去资料库了；模型接口页签有存密钥、清掉密钥、试一下；向量化页签向量、重排序各有密钥按钮和各自的试一下，最后是重建）');
    const btn = label => all(pg).find(n => n.attrs.role === 'button' && n.textContent === label);

    // 楼层里的入口条：这时聊天有两层（开场、回复），都带变量；面板开着、自动存档默认开
    const mes1 = addMes(1);
    for (const f of handlers.character_message_rendered) f();
    await new Promise(r => setTimeout(r, 420));
    const barOf = m => all(m).find(n => n.className === 'mvk-bar' && !n.removed);
    const labels = m => all(barOf(m)).filter(n => n.tag === 'button' && n.className === 'mvk-bar-btn').map(n => n.textContent);
    eq([labels(chatNodes[0]), labels(mes1)], [['变量面板', '存档'], ['变量面板', '存档']], '带变量的回复楼层下面都有两个入口');
    const inlineOf = m => all(barOf(m)).find(n => n.tag === 'details' && n.className === 'mvk-bar-panel');
    ok(!inlineOf(chatNodes[0]) && inlineOf(mes1) && inlineOf(mes1).open, '只有最新一层直接展开变量面板');
    ok(all(inlineOf(mes1)).some(n => n.textContent === '变量面板 · 必装') && all(inlineOf(mes1)).some(n => n.className === 'mvk-count' && String(n.textContent) === '1'), '展开的就是这套预设的面板，显示这一层的变量');
    all(barOf(chatNodes[0])).find(n => n.textContent === '变量面板').listeners.click({});
    await settle();
    const old = libOf();
    ok(old.open && selTab(old) === '变量面板' && !all(old).some(n => n.className === 'mvk-count') && all(old).some(n => String(n.textContent).startsWith('这是第 0 层的变量')), '点旧楼层的「变量面板」：资料库里是那一层的变量（开场时还没有角色），写明不跟着刷新');
    all(old).find(n => n.attrs.role === 'button' && n.textContent === '回到最新一层').listeners.click();
    await settle();
    ok(all(old).some(n => n.className === 'mvk-count' && String(n.textContent) === '1'), '点「回到最新一层」：又是最新的变量');
    old.close();
    all(barOf(mes1)).find(n => n.textContent === '存档').listeners.click({});
    await settle();
    const arch = libOf();
    ok(arch.open && selTab(arch) === '存档' && all(arch).some(n => n.className === 'mvk-root'), '点「存档」：直接打开资料库的「存档」页签，不用去扩展页');
    arch.close();
    inlineOf(mes1).open = false;
    inlineOf(mes1).listeners.toggle();
    eq(context.extensionSettings[host.EXTENSION_ID].inlineCollapsed, true, '收起以后记住，下次不自动展开');
    inlineOf(mes1).open = true;
    inlineOf(mes1).listeners.toggle();

    // 第三步：自动存档。这张卡装了「简易」预设，卡里带着适配配置，所以默认开
    const archiveToggle = checkOf('自动存档');
    eq(archiveToggle.checked, true, '有适配配置的卡：自动存档默认开');
    const emit = (name, ...args) => { for (const f of handlers[name] || []) f(...args); };
    const stat0 = { ...JSON.parse(oldPreset('简易').initVar), 角色: { 老周: { 身份: '守卫', 好感: 5, 在场: true } } };
    const gone = { stat_data: { ...clone(stat0), 角色: {} } };
    emit(host.MVU_COMMAND_PARSED, gone, [], '回复');
    emit(host.MVU_UPDATE_ENDED, gone, { stat_data: clone(stat0) });
    ok(!context.chatMetadata.variables?.[host.STORE_KEY], '预览时没有写入仓库');
    context.chat.at(-1).variables[0] = clone(gone);
    await settle();
    const saved0 = context.chatMetadata.variables[host.STORE_KEY];
    ok(saved0 && core.getArchived(saved0, '角色', '老周').data.好感 === 5 && context.metaSaved > 0, '收到「变量更新结束」：被删掉的角色存进了聊天变量里的仓库，并让酒馆保存');
    context.chat.push({ mes: '北门又见到了老周。', is_user: true });
    emit('GENERATION_AFTER_COMMANDS', 'normal', {}, true);
    ok(!context.prompts[host.EXTENSION_ID], '试算提示词（dryRun）时不动');
    emit('GENERATION_AFTER_COMMANDS', 'normal', {}, false);
    const p = context.prompts[host.EXTENSION_ID];
    ok(p && p.text.includes('老周') && p.text.includes('守卫') && p.position === 1, '生成前：消息里提到了她，存档内容放进提示词');
    delete context.prompts[host.EXTENSION_ID];
    emit('message_sent', context.chat.length - 1);
    const p2 = context.prompts[host.EXTENSION_ID];
    ok(p2 && p2.text.includes('老周'), '用户消息加进聊天以后（message_sent）再算一次：同样放进提示词');
    const back = { stat_data: { ...clone(stat0), 角色: {} } };
    emit(host.MVU_COMMAND_PARSED, back, [{ type: 'set', args: ['角色.老周.好感', '9'] }]);
    eq(back.stat_data.角色.老周.身份, '守卫', '收到「指令解析完成」：指令提到她，先把存档放回变量');
    context.chat.pop();
    // 回复里写了变量更新、变量却没变：弹一条提醒，控制台也写着
    context.chat.push({ mes: '正文。\n<UpdateVariable>\n<JSONPatch>\n[]\n</JSONPatch>\n</UpdateVariable>', is_user: false });
    const staleAt = context.chat.length - 1;
    {
      const vars = {stat_data: clone(stat0)};
      emit(host.MVU_COMMAND_PARSED, vars, [], context.chat.at(-1).mes);
      emit(host.MVU_UPDATE_ENDED, vars, { stat_data: clone(stat0) });
      context.chat.at(-1).variables = [clone(vars)];
      await settle();
    }
    ok(toasts.some(t => t.startsWith(`注意：第 ${staleAt} 层的回复里写了变量更新，但变量没有变化`)), '回复里写了变量更新、变量却没变：弹出提醒');
    toasts.splice(toasts.findIndex(t => t.startsWith('注意：') && t.includes('但变量没有变化')), 1);
    context.chat.pop();
    await new Promise(r => setTimeout(r, 420));
    ok(texts().some(t => t.startsWith('最近一次（第') && t.includes('移出 0 个') && t.includes('记事：摘要 0 条') && t.includes(`注意：第 ${staleAt} 层的回复里写了变量更新`)), '控制台显示最近一次干了什么、记事各有多少条，以及那条提醒');
    // 更新块没写完（漏了 </JSONPatch>）：不弹上面那条，回复写完后由补写那边提醒（自动补写默认关，不调模型）
    context.chat.push({ mes: '正文。\n<UpdateVariable>\n<JSONPatch>\n[]\n</UpdateVariable>', is_user: false, swipe_id: 0 });
    {
      const vars = {stat_data: clone(stat0)};
      emit(host.MVU_COMMAND_PARSED, vars, [], context.chat.at(-1).mes);
      emit(host.MVU_UPDATE_ENDED, vars, { stat_data: clone(stat0) });
      context.chat.at(-1).variables = [clone(vars)];
      await settle();
    }
    ok(!toasts.some(t => t.includes('但变量没有变化')), '更新块没写完：不弹「变量没有变化」');
    for (const f of handlers.message_received) f(context.chat.length - 1, 'normal');
    await new Promise(r => setTimeout(r, 2100));
    const remind = toasts.findIndex(t => t.startsWith(`注意：第 ${staleAt} 层的变量更新块没写完（缺 </JSONPatch>）`));
    ok(remind >= 0 && toasts[remind].includes('补写最后一层'), '回复写完 2 秒后：提醒缺哪个结尾、可以点「补写最后一层」');
    toasts.splice(remind, 1);
    ok(texts().some(t => t.startsWith(`最近一次（第 ${staleAt} 层）：第 ${staleAt} 层的变量更新块没写完`)), '补写那一块的状态行也写着');
    context.chat.pop();
    // 记事的数量：这张卡有记事，所以出现；改一个数立刻按卡保存
    const numInputs = all(pg).filter(n => n.tag === 'input' && n.type === 'number' && n.min !== '16' && !String(n.className).includes('mvk-vec-num')); // 向量化页签的几个数也不算 // 模型接口页签的「最多回复多少 token」（至少 16）不算
    eq([numInputs.length, numInputs[0].value, numInputs[0].min], [9, '10', '1'], '隐藏楼层的层数排在记事前面：默认 10 层，至少 1 层');
    ok(set.SETTING_NOTES.hide.note.includes('不会再触发世界书的绿灯条目') && texts().some(t => t.includes('不会再触发世界书的绿灯条目')), '隐藏楼层的说明里写着：旧楼层里的关键词不再触发世界书');
    ok(typeof globalThis.mvuArchiveKit_interceptGeneration === 'function', '生成拦截器挂在 manifest 写的那个名字上');
    const sentChat = context.chat.map(m => ({ ...m }));
    await globalThis.mvuArchiveKit_interceptGeneration(sentChat, 0, () => {}, 'normal');
    eq(sentChat.length, context.chat.length, '隐藏楼层默认关：拦截器一条不删');
    const nums = numInputs.slice(1);
    eq([nums.length, nums[0].value, nums[1].value], [8, '20', '10'], '记事的八个数量都能调，默认是 20 条合并、跳过最近 10 条');
    nums[0].value = '15';
    nums[0].listeners.change();
    await settle();
    eq(context.extensionSettings[host.EXTENSION_ID].profiles.cards['无变量卡.png'].config.notes.mergeAt, 15, '改成 15 条合并：按角色卡保存');
    nums[0].value = '-3';
    nums[0].listeners.change();
    await settle();
    eq([context.extensionSettings[host.EXTENSION_ID].profiles.cards['无变量卡.png'].config.notes.mergeAt, nums[0].value], [15, '15'], '填了负数：不保存，改回原来的数');
    ok(toasts.includes('错误：请填 0 或正整数。'), '并提示该怎么填');
    toasts.splice(toasts.indexOf('错误：请填 0 或正整数。'), 1);
    // 5b 两层设置：改「所有卡的默认」，这张卡单独设过的照这张卡的；一键改回跟着默认
    ok(texts().includes('你在这张卡上单独设了：摘要攒到几条时合并成一条总结。') && btn('这几项改回跟着默认').hidden === false, '改过的项列出来，能一键改回');
    groupBtn('通用').listeners.click();
    await settle();
    eq(selTab(), '默认设置', '点「通用」：到「默认设置」页签（改所有卡的默认）');
    const cardOnly = all(pg).find(n => n.className === 'mvk-con-cardonly');
    eq([nums[0].value, cardOnly.hidden], ['20', true], '切到所有卡的默认：显示默认值，只能按卡设的（面板、自动存档）收起来');
    eq(btn('这几项改回跟着默认').hidden, true, '所有卡的默认那一层没有「改回」');
    nums[0].value = '30';
    nums[0].listeners.change();
    await settle();
    const stored = () => context.extensionSettings[host.EXTENSION_ID].profiles;
    eq([stored().global.config.notes.mergeAt, stored().cards['无变量卡.png'].config.notes.mergeAt], [30, 15], '改的是全局那一份，卡上单独设的不动');
    groupBtn('这张卡').listeners.click();
    await settle();
    eq([selTab(), nums[0].value], ['卡设置', '15'], '点「这张卡」：回到上次看的「卡设置」，单独设过的照这张卡的');
    btn('这几项改回跟着默认').listeners.click();
    await settle();
    eq([stored().cards['无变量卡.png'].config.notes.mergeAt, nums[0].value], [undefined, '30'], '改回跟着默认：卡上删掉这一项，用全局的 30');
    ok(texts().includes('这张卡没有单独设过，都跟着所有卡的默认。'), '并写明都跟着默认');
    tab('默认设置').listeners.click(); await settle();
    nums[0].value = '20'; nums[0].listeners.change(); await settle();
    tab('卡设置').listeners.click(); await settle();
    // 卡作者设的项（卡里自带的配置写了、和默认不一样）：单独列出来；改之前再问一次；能一键恢复
    const cardCfg = () => stored().cards['无变量卡.png'];
    const repaint = async () => { for (const v of [false, true]) { toggle.checked = v; toggle.listeners.change(); await settle(); } };
    // 必装的卡作者参数写在 [mvu_kit] 条目里（第 27 条起只有这种预设）：往「核心」那条的插件设置里加「隐藏楼层 保留层数 4」
    const kitEntry = context.characters[0].data.character_book.entries.find(e => e.comment === '[mvu_kit][存档插件]核心');
    const authorBefore = kitEntry.content;
    kitEntry.content = authorBefore.replace('插件设置:', '插件设置:\n  隐藏楼层: { 保留层数: 4 }');
    if (cardCfg().config.hide) delete cardCfg().config.hide.keep;
    await repaint();
    ok(texts().includes('· 发送最近几层：4') && btn('恢复卡作者的设置').hidden === true && numInputs[0].value === '4', '卡作者设的项单独列出来，没改过时没有「恢复」');
    const askedBefore = context.asked.length;
    context.answer = 0;
    numInputs[0].value = '7';
    numInputs[0].listeners.change();
    await settle();
    eq([context.asked.length - askedBefore, (cardCfg().config.hide || {}).keep === 7, numInputs[0].value], [1, false, '4'], '改卡作者设的项：先再问一次；点取消就不改（本地记的作者参数照旧是 4）');
    ok(context.asked[askedBefore].some(t => t.includes('卡作者特意设的')), '确认框里写明是卡作者设的');
    context.answer = 1;
    numInputs[0].value = '7';
    numInputs[0].listeners.change();
    await settle();
    eq(cardCfg().config.hide.keep, 7, '点确定：改了');
    ok(texts().includes('· 发送最近几层：7（你改过，卡作者设的是 4）') && btn('恢复卡作者的设置').hidden === false && btn('这几项改回跟着默认').hidden === true, '写明改过；「恢复卡作者的设置」出现，玩家那一组没有它');
    btn('恢复卡作者的设置').listeners.click();
    await settle();
    eq([cardCfg().config.hide.keep, numInputs[0].value], [4, '4'], '一键恢复成卡作者的');
    context.asked.splice(askedBefore);
    delete cardCfg().config.hide.keep;
    kitEntry.content = authorBefore;
    await repaint();
    // 刷新页面后还没进聊天（没选中卡）：只能改全局；进了聊天自动回到「只改这张卡」
    const keepChar = context.characterId;
    context.characterId = undefined;
    for (const f of handlers.chat_id_changed) f();
    await new Promise(r => setTimeout(r, 420));
    const noCardNote = all(pg).find(n => String(n.textContent).startsWith('还没有选中角色卡：先在上面选一张卡'));
    const showSec = all(pg).find(n => n.className === 'mvk-con-sec' && n.children[0] && n.children[0].textContent === '显示与存档');
    eq([noCardNote.hidden, showSec.hidden, all(pg).find(n => n.className === 'mvk-con-sec mvk-con-layer').hidden], [false, true, true], '没选中卡时的「卡设置」：只写一句，指到「默认设置」');
    tab('默认设置').listeners.click(); await settle();
    eq([noCardNote.hidden, nums[0].value], [true, '20'], '「默认设置」没选中卡也能改');
    tab('卡设置').listeners.click(); await settle();
    context.characterId = keepChar;
    for (const f of handlers.chat_id_changed) f();
    await new Promise(r => setTimeout(r, 420));
    eq([noCardNote.hidden, showSec.hidden], [true, false], '有了卡：「卡设置」照常');
    archiveToggle.checked = false;
    archiveToggle.listeners.change();
    await settle();
    eq([context.prompts[host.EXTENSION_ID].text, context.extensionSettings[host.EXTENSION_ID].profiles.cards['无变量卡.png'].config.archive], ['', false], '手动关掉：撤掉提示词里的存档资料，按卡记住');
    const untouched = { stat_data: { ...clone(stat0), 角色: {} } };
    const savedCount = context.metaSaved;
    emit(host.MVU_UPDATE_ENDED, untouched, { stat_data: clone(stat0) });
    emit(host.MVU_COMMAND_PARSED, untouched, [{ type: 'set', args: ['角色.老周.好感', '9'] }]);
    eq([untouched.stat_data.角色, context.metaSaved], [{}, savedCount], '关着的时候：不改变量，不写仓库');
    eq(labels(mes1), ['变量面板'], '自动存档关掉以后：楼层里的「存档」入口也收走');
    eq([btn('撤回').hidden, btn('用备份还原').hidden], [false, false], '当前是本插件的副本：撤回、还原可用');

    // 换到一张没装过的原卡，点安装
    context.characterId = '1';
    context.chat = [];
    for (const f of handlers.chat_id_changed) f();
    await new Promise(r => setTimeout(r, 420));
    eq([btn('复制一份并安装').hidden, btn('撤回').hidden, btn('用备份还原').hidden, btn('导出备份').hidden], [false, true, true, false], '没装过的卡：只能安装和导出备份，没有撤回和还原');
    ok(texts().some(t => t.includes('原卡不动')), '说明会复制一份');
    const before = JSON.stringify(tavern.cards['原卡.png']);
    context.answer = 0;
    btn('复制一份并安装').listeners.click();
    await settle(); await settle();
    eq([Object.keys(tavern.cards).length, tavern.calls.some(c => c.url.includes('duplicate'))], [2, false], '确认框里点了取消：什么都没发生');
    ok(context.asked[0].some(t => t.includes('原卡不会被改动')), '确认框里写明原卡不会被改');
    context.answer = 1;
    btn('复制一份并安装').listeners.click();
    await new Promise(r => setTimeout(r, 120));
    eq(JSON.stringify(tavern.cards['原卡.png']), before, '点了确认：原卡一个字没变');
    const copy = tavern.cards['原卡_1.png'];
    ok(copy && copy.data.extensions[kit.META_KEY].mvuPreset === '必装' && copy.data.character_version === cardio.COPY_LABEL, '副本装上了预设，并带版本标记');
    ok(context.extensionSettings.character_allowed_regex.includes('原卡_1.png') && !context.extensionSettings.character_allowed_regex.includes('原卡.png'), '只给副本放行卡自带的正则');
    ok(context.reloaded > 0 && context.worldsReloaded, '让酒馆重新读角色列表和世界书列表');
    ok(texts().some(t => t.startsWith('装好了')) && texts().some(t => t.includes('原卡没有被改动')) && texts().some(t => t.includes('酒馆助手')), '结果里说清楚改了哪张、还要手动做什么');
    ok(all(body).some(n => n.tag === 'a' && n.clicked && String(n.download).startsWith('存档插件备份-原卡_1-')), '备份文件交给浏览器下载');
    eq([...all(con), ...all(pg)].filter(n => n.tag === 'details').map(n => [n.children[0].textContent, !!n.open]), [['说明', false], ['说明', false], ['说明', false], ['检查结果', false], ['说明', false], ['说明', false], ['说明', false], ['说明', false], ['说明', false], ['记事的数量', false], ['说明', false], ['说明', false], ['说明', false], ['说明', false]], '说明文字都收起来，点开才看（前三个在抽屉里：更新、入口、给卡作者的文档；第五个是原生卡适配那块的，第六个是 UP 附加那块的；隐藏楼层、自动补写的说明在记事的数量前面；后面是字段分层、模型接口、向量化的）；第 27 条起没有暂时不能装的预设，不再单独列一块');
    ok(all(pg).find(n => n.tag === 'select' && n.attrs['aria-label'] === '选一套预设').children.map(n => n.textContent).join('|') === '必装（测试中）|战斗向（测试中）|生活向（测试中）|全面向（测试中）', '安装列表里只有四类预设，必装排第一（第 27 条拿掉了旧预设）');
    ok(!toasts.some(t => t.startsWith('错误')), `过程中没有报错：${toasts.join(' / ')}`);

    // 第 5 步 5a：控制台里选别的卡（这时当前聊天用的是「原卡.png」；假酒馆里几张卡的名字都叫「无变量卡」，按头像文件名认）
    const pick = all(pg).find(n => n.tag === 'select' && n.attrs['aria-label'] === '看哪张角色卡');
    const optTexts = () => pick.children.map(n => n.textContent);
    ok(optTexts()[0].startsWith('当前聊天的卡（「') && optTexts().some(t => t.includes('（无变量卡.png）')) && optTexts().some(t => t.includes('（原卡_1.png）')) && !optTexts().some(t => t.includes('（原卡.png）')), `选卡列表：第一项跟着当前聊天，后面是所有卡：${optTexts().join(' / ')}`);
    pick.value = '无变量卡.png';
    pick.listeners.change();
    await settle();
    eq(pick.value, '无变量卡.png', '换成别的卡：下拉框停在那张卡');
    ok(texts().some(t => t.startsWith('正在看「无变量卡」的设置（不是当前聊天用的卡）')) && texts().some(t => t.startsWith('这张卡不是当前聊天用的卡')), '角色卡、设置页签上都写明不是当前聊天的卡');
    eq([btn('撤回').hidden, btn('补写最后一层').hidden], [false, true], '那张是本插件的副本：可以撤回；补写只对当前聊天，收起来');
    ok(all(con).some(n => String(n.textContent).startsWith('当前角色卡「')) && !context.extensionSettings[host.EXTENSION_ID].profiles.cards['原卡.png'], '抽屉的状态行还是当前聊天的卡');
    const promptsBefore = JSON.stringify(context.prompts);
    const at = checkOf('自动存档');
    at.checked = true;
    at.listeners.change();
    await settle();
    eq([context.extensionSettings[host.EXTENSION_ID].profiles.cards['无变量卡.png'].config.archive, JSON.stringify(context.prompts)], [true, promptsBefore], '改的设置记在选中的那张卡上，不动当前聊天的提示词');
    pick.value = '';
    pick.listeners.change();
    await settle();
    eq([pick.value, texts().some(t => t.startsWith('正在看「'))], ['', false], '选回第一项：跟着当前聊天，提示收起');
    // 第 27a 条：酒馆已经换了卡、插件还没收到「聊天已切换」（切卡时酒馆有弹窗没关），这时点会改卡的按钮不动手
    const otherIdx = String(context.characters.findIndex(ch => ch.avatar === '无变量卡.png'));
    const callsBefore = tavern.calls.length;
    const askedN = context.asked.length;
    context.characterId = otherIdx;
    btn('复制一份并安装').listeners.click();
    await settle(); await settle();
    eq([tavern.calls.length - callsBefore, context.asked.length - askedN], [0, 0], '控制台还停在原卡、酒馆已换卡：点安装不发请求、不弹确认框');
    ok(texts().includes('没有动手') && toasts.some(t => t.includes('酒馆现在打开的是「无变量卡.png」')), `说明控制台显示的和酒馆打开的不是一张卡：${toasts.slice(-1)}`);
    ok(!optTexts().some(t => t.includes('（无变量卡.png）')), '收尾时重新读了一遍：控制台跟上了酒馆现在的卡');
    context.characterId = '1';
    for (const f of handlers.chat_id_changed) f();
    await new Promise(r => setTimeout(r, 420));
    // 确认框开着时切了卡：点确定后也不动手；确认框里写着头像文件名
    context.answer = 1;
    context.onAsk = () => { context.characterId = otherIdx; };
    const callsBefore2 = tavern.calls.filter(c => c.url !== '/api/characters/get' && c.url !== '/api/worldinfo/get').length;
    btn('复制一份并安装').listeners.click();
    await settle(); await settle();
    context.onAsk = null;
    ok(context.asked[context.asked.length - 1].some(t => t.includes('（原卡.png）')), `确认框写着头像文件名：${context.asked[context.asked.length - 1][0]}`);
    eq(tavern.calls.filter(c => c.url !== '/api/characters/get' && c.url !== '/api/worldinfo/get').length - callsBefore2, 0, '确认框关掉时卡已经换了：不复制、不写卡');
    context.characterId = '1';
    for (const f of handlers.chat_id_changed) f();
    await new Promise(r => setTimeout(r, 420));
    toasts.length = 0;
    tab('向量化').listeners.click();
    ok(texts().some(t => t === '现在：关着（只用关键词）。'), '「向量化」页签：默认关着');
    ok(!all(pg).some(n => n.tag === 'input' && n.type === 'password' && n.value), '密钥框是空的');
    tab('模型接口').listeners.click();
    eq(all(pg).filter(n => n.className.startsWith('mvk-con-panel')).map(n => !n.hidden), [false, false, false, true, false], '只显示选中的页签');
    eq(tabsOf().map(n => n.hidden), [true, true, false, false, false], '只露出这一组的页签');
    ok(texts().some(t => t.includes('自己填的密钥只存在这个浏览器里')), '「模型接口」还是占位，写着定下来的做法');
    pg.close();
    eq(pg.open, false, '关掉控制台');
    // 三个新入口
    find(`${host.EXTENSION_ID}-wand`).children[0].listeners.click();
    await settle();
    eq([pg.open, selTab()], [true, '模型接口'], '魔法棒「MVU 控制台」：打开控制台，回到上次看的页签');
    pg.close();
    find(`${host.EXTENSION_ID}-wand`).children[1].listeners.click();
    await settle();
    const lib = libOf();
    eq([lib.open, pg.open, selTab(lib)], [true, false, '存档'], '魔法棒「MVU 资料库」：打开资料库，回到上次看的页签');
    lib.close();
    context.SlashCommandParser.commands.mvk.callback({}, '存档');
    await settle();
    eq([lib.open, pg.open, selTab(lib)], [true, false, '存档'], '「/mvk 存档」：打开资料库的「存档」页签');
    ok(texts().length && all(lib).some(n => String(n.textContent).startsWith('当前聊天（「') && String(n.textContent).includes('的存档，只能看')), '写明是当前聊天的存档、只能看');
    eq(all(lib).find(n => n.className === 'mvk-tabs').hidden, true, '查看页自己的页签行收起来（存档、备份是资料库的页签）');
    tab('备份', lib).listeners.click();
    await settle();
    const paneOf = label => all(lib).find(n => n.attrs.role === 'tabpanel' && n.attrs['aria-label'] === label);
    ok(all(paneOf('备份')).some(n => n.className === 'mvk-root') && !all(paneOf('存档')).some(n => n.className === 'mvk-root'), '切到「备份」：查看页挪过去，显示备份');
    lib.close();
    context.SlashCommandParser.commands.mvk.callback({}, '默认设置');
    await settle();
    eq([pg.open, selTab()], [true, '默认设置'], '「/mvk 默认设置」：打开控制台的「默认设置」');
    pg.close();
    context.SlashCommandParser.commands.mvk.callback({}, '乱写');
    ok(!pg.open && !lib.open && toasts.some(t => t.startsWith('错误：「/mvk 乱写」认不出')), '写错了：不打开，提示可以写什么');
    toasts.splice(toasts.findIndex(t => t.startsWith('错误：「/mvk 乱写」')), 1);
    emit('mvu_archive_kit_open', '设置');
    await settle();
    eq([pg.open, selTab()], [true, '卡设置'], '酒馆助手脚本发 mvu_archive_kit_open 事件：打开指定页签（「设置」= 卡设置）');
    pg.close();
    const tapBall = () => { ballNode.listeners.pointerdown({ button: 0, pointerId: 1, clientX: 100, clientY: 100 }); ballNode.listeners.pointerup({ pointerId: 1, clientX: 102, clientY: 101 }); };
    const ballMenu = () => all(body).find(n => n.className.split(' ')[0] === 'mvk-ball-menu' && !n.removed);
    tapBall();
    await settle();
    ok(!pg.open && !lib.open && ballMenu() && !ballMenu().hidden && ballNode.attrs['aria-expanded'] === 'true', '点悬浮球（几乎没动）：在旁边弹出子入口，不直接打开');
    eq(ballMenu().children.map(n => n.children[n.children.length - 1].textContent), ['控制台', '资料库'], '子入口：控制台、资料库');
    tapBall();
    eq(ballMenu().hidden, true, '再点一下球：收起');
    tapBall();
    ballMenu().children[1].listeners.click();
    await settle();
    eq([lib.open, pg.open, ballMenu().hidden], [true, false, true], '点「资料库」：打开资料库，菜单收起');
    lib.close();
    tapBall();
    ballMenu().children[0].listeners.click();
    await settle();
    eq([pg.open, lib.open], [true, false], '点「控制台」：打开控制台');
    pg.close();
    const entryToggle = text => all(con).find(n => n.tag === 'label' && n.children.some(c => String(c.textContent).startsWith(text))).children[0];
    const wandToggle = entryToggle('魔法棒菜单');
    const ballToggle = entryToggle('悬浮球');
    eq([wandToggle.checked, ballToggle.checked], [true, true], '抽屉里两个入口开关默认都开（抽屉本身一直在）');
    wandToggle.checked = false;
    wandToggle.listeners.change();
    eq([wand.removed, find(`${host.EXTENSION_ID}-wand`), context.extensionSettings[host.EXTENSION_ID].wand.enabled], [true, null, false], '关掉魔法棒入口：菜单里那一项收走，记进扩展设置');
    wandToggle.checked = true;
    wandToggle.listeners.change();
    wand = find(`${host.EXTENSION_ID}-wand`);
    ok(wand && wand.children[0].children[1].textContent === 'MVU 控制台', '再打开：菜单里那一项回来');
    ballToggle.checked = false;
    ballToggle.listeners.change();
    eq([ballNode.removed, context.extensionSettings[host.EXTENSION_ID].ball.enabled], [true, false], '关掉悬浮球：收走，记进扩展设置');
    ballToggle.checked = true;
    ballToggle.listeners.change();
    ballNode = all(body).find(n => isBall(n) && !n.removed);
    ok(ballNode, '再打开：悬浮球回来');
    // 真实入口模块的公共预检和浏览器诊断事件，在独立合成楼层上核对。
    {
      const previous={characterId:context.characterId,chat:context.chat,chatMetadata:context.chatMetadata};
      const previousDispatch=globalThis.dispatchEvent,previousCustom=globalThis.CustomEvent;
      try{
        const notices=[];
        globalThis.CustomEvent ??= class{constructor(type,{detail}){Object.assign(this,{type,detail});}};
        globalThis.dispatchEvent=event=>{if(event.type==='mvu-archive:update-diagnostics')notices.push(event.detail);};
        context.characterId=otherIdx;context.chatMetadata={};
        context.chat=[{mes:'初始',send_date:1,swipe_id:0,variables:[{stat_data:mustInit()}]},
          {mes:'合成更新',send_date:2,swipe_id:0,variables:[{stat_data:mustInit()}]}];
        emit('chat_id_changed');await settle();
        const api=globalThis.MvuArchive;
        eq(api.capabilities().atomicScope,'plugin-preflight-only','入口暴露准确的插件预检能力边界');
        const commands=[{type:'insert',args:['角色','新#1',JSON.stringify({名称:'合成客人'})]}];
        const stat=mustInit(),preview=api.preflightUpdate({commands});
        eq(preview.diagnostics.assigned[0].temp,'新#1','公共预检发出编号映射');
        eq(commands[0].args[1],'新#1','公共预检不修改调用方指令');
        emit(host.MVU_COMMAND_PARSED,{stat_data:stat},commands,'合成更新');
        eq([notices.at(-1)?.chatId,notices.at(-1)?.floor,notices.at(-1)?.swipeId,notices.at(-1)?.stage],
          ['offline',1,0,'preflight'],'真实入口诊断事件包含当前聊天、楼层、候选及步骤');
        eq(api.inspectUpdate({chatId:'offline',floor:1,swipeId:0}).items.length,1,'入口可读当前楼层逐条诊断');
        context.chat[1].swipe_id=1;
        eq(api.inspectUpdate().status,'stale','换候选后入口不返回旧诊断');
      }finally{
        Object.assign(context,previous);emit('chat_id_changed');await settle();
        if(previousDispatch)globalThis.dispatchEvent=previousDispatch;else delete globalThis.dispatchEvent;
        if(previousCustom)globalThis.CustomEvent=previousCustom;else delete globalThis.CustomEvent;
      }
    }
    // 在同一个模拟页面切入随卡史料，走真正的入口事件、窗口审核、浏览和候选撤销。
    const previousDispatch = globalThis.dispatchEvent, previousCustom = globalThis.CustomEvent;
    try {
      const rawText = '前文<status_current_variables>秘密变量</status_current_variables>后文';
      const oldPrompt = {prompt:rawText,negative_prompt:rawText};
      emit('combined',oldPrompt);
      emit('after_data',oldPrompt,false);
      eq(oldPrompt,{prompt:rawText,negative_prompt:rawText},'旧卡的文本补全不改写');
      context.characterId = otherIdx;
      const ext = context.characters[otherIdx].data.extensions;
      ext.mvk_history = {schema:1,work:'test',current:'1',editions:[{version:'1',entries:[{id:'doc',title:'秘密原题'}]}]};
      ext.mvk_review = 'test';
      context.chatMetadata = {};
      context.chat = [{send_date:10,mes:'查阅书页',swipe_id:0,variables:[{stat_data:{原文:'秘密变量'}}]}];
      context.saveChat = async () => {};
      emit('chat_id_changed');
      const stages = [];
      globalThis.CustomEvent ??= class { constructor(type,{detail}) { Object.assign(this,{type,detail}); } };
      globalThis.dispatchEvent = ({type,detail}) => {
        if (type === 'mvk:review-update') { stages.push(detail.stage); detail.accept(true,detail.stage); }
      };
      const api = globalThis.MvuArchive;
      const tx = api.knowledge.begin();
      await tx.commit({id:'one',time:1,observer:'actor',discoveries:[
        {id:'d',key:'char00001',kind:'entry',entry:'doc',collection:'角色',who:'actor',
          learned:1,recorded:1,asOf:1,source:'现场',data:{名称:'书页',描述:'浅色墨迹'}}]});
      eq(stages,['access','commit'],'入口核对访问和正式写入');
      const row = api.browse({chat:'offline',floor:0,allow:['char00001'],project:(_t,_k,v)=>v,format:String})[0];
      eq(row.title,'书页','浏览收到已发现的标题');
      globalThis.document.createElement = tag => Object.assign(mk(tag),{
        ownerDocument:globalThis.document,hasAttribute(){return false},isConnected:true,
        before(n){this.parent.prepend(n)},remove(){this.parent?.children.splice(this.parent.children.indexOf(this),1);}
      });
      all(con).find(n=>n.attrs.role==='button' && n.textContent==='打开资料库').listeners.click();
      await settle();
      const personal = all(body).find(n=>n.tag==='dialog' && n.open);
      const titles = () => all(personal).map(n=>n.textContent).join(' ');
      ok(titles().includes('书页') && !titles().includes('秘密'),'模拟页面只列已公开的标题');
      all(personal).find(n=>n.tag==='button' && n.textContent==='图鉴').onclick();
      ok(titles().includes('书页') && !titles().includes('秘密'),'本局图鉴标题不取作者原稿');
      emit('GENERATION_AFTER_COMMANDS','normal',{},false);
      const request = {chat:[{content:'<status_current_variables>\n秘密变量\n</status_current_variables>'}]};
      emit('prompt_ready',request);
      const direct = {prompt:rawText};
      emit('combined',direct);
      ok(direct.prompt.includes('浅色墨迹') && !direct.prompt.includes('秘密'),'直调文本补全只发合并事件也能过滤变量');
      const filtered = direct.prompt;
      direct.negative_prompt = rawText;
      emit('after_data',direct,false);
      eq(direct,{prompt:filtered,negative_prompt:'前文后文'},'标准文本补全双重检查不重复，负向提示不带资料');
      const prompt = {prompt:request.chat[0].content};
      emit('after_data',prompt,false);
      ok(prompt.prompt.includes('浅色墨迹') && !prompt.prompt.includes('秘密'),'两个出口均不含原始变量或作者标题');
      context.chat[0].swipe_id = 1;
      emit('message_swiped',0);
      emit('combined',direct);
      eq(direct.prompt,'前文后文','未确认候选的直调文本补全清除旧视角');
      eq(row.title,'','旧页面撤销');
      ok(!personal.open && !titles().includes('书页'),'旧页关闭并清除资料');
      emit('prompt_ready',request);
      ok(!JSON.stringify(request).includes('浅色墨迹'),'未确认候选清除旧请求的资料');
    } finally {
      if (previousDispatch) globalThis.dispatchEvent = previousDispatch; else delete globalThis.dispatchEvent;
      if (previousCustom) globalThis.CustomEvent = previousCustom; else delete globalThis.CustomEvent;
    }
    entry.dispose();
    ok(pg.removed && lib.removed && ballMenu() === undefined, '卸载时把控制台、资料库页面和悬浮球的子入口也收走');
    ok(con.removed && wand.removed && ballNode.removed && !context.SlashCommandParser.commands.mvk && Object.values(handlers).every(l => l.length === 0) && !chatNodes.some(barOf), '卸载时把界面、魔法棒入口、悬浮球、/mvk 命令、楼层里的入口条和事件监听都收走');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});

await test('楼层里的入口条：哪些楼层放、哪一层直接展开', () => {
  const v = { variables: [{ stat_data: { a: 1 } }], swipe_id: 0 };
  const chat = [
    { mes: '开场', ...v },
    { mes: '玩家说话', is_user: true, ...v },
    { mes: `回复${inline.PLACEHOLDER}` },
    { mes: '回复', ...v },
    { mes: '没有变量也没有占位符的回复' },
    { mes: '系统提示', is_system: true, ...v },
  ];
  eq(inline.planBars(chat, { panel: true, archive: true }), [{ floor: 0, hasVars: true, inline: false }, { floor: 2, hasVars: false, inline: false }, { floor: 3, hasVars: true, inline: true }],
    '带变量的、带占位符的回复才放；玩家和系统的楼层不放；最新一层带变量的直接展开');
  eq(inline.planBars(chat, { panel: true, archive: false }).map(b => b.floor), [0, 3], '只开变量面板：只有占位符、没有变量的楼层没东西可放');
  eq(inline.planBars(chat, { panel: false, archive: true }).map(b => [b.floor, b.inline]), [[0, false], [2, false], [3, false]], '只开自动存档：只放「存档」入口，不展开面板');
  eq([inline.planBars(chat, {}), inline.planBars(null, { panel: true })], [[], []], '两个都关着：什么都不放');
  eq(host.statAt(chat, 3), { a: 1 }, '取某一层的变量');
  eq([host.statAt(chat, 4), host.statAt(chat, 99)], [null, null], '那一层没有变量');
});

// ───────── 外壳（第三步）：自动存档 ─────────
/** 假的宿主：一段聊天、一份仓库，模拟 MVU 每层楼发两次事件 */
function fakeHost(config, initial) {
  const h = { config, saved: null, writes: 0, prompt: null, floor: 0, user: false, messages: [], logs: [], stat: clone(initial) };
  h.host = {
    getConfig: () => h.config, readStore: () => (h.saved ? clone(h.saved) : core.createStore()),
    writeStore(s) { h.saved = clone(s); h.writes++; }, getFloor: () => h.floor, isUserFloor: () => h.user, getStat: () => clone(h.stat),
    getMessages: () => h.messages, setPrompt(t) { h.prompt = t; }, log(level, msg) { h.logs.push(`${level}:${msg}`); },
  };
  h.rt = rt.createRuntime(h.host);
  /** 走一层楼：commands 是模型写的指令，mutate 模拟 MVU 执行指令；user = 这一层是用户发出的消息 */
  h.send = floor => h.turn(floor, [], () => {}, true);
  h.turn = (floor, commands, mutate, user = false) => {
    h.floor = floor;
    h.user = user;
    const before = { stat_data: clone(h.stat) };
    const vars = { stat_data: clone(h.stat) };
    const parsed = h.rt.onCommandParsed(vars, commands);
    mutate(vars.stat_data);
    const ended = h.rt.onUpdateEnded(vars, before);
    h.stat = vars.stat_data;
    return { parsed, ended };
  };
  return h;
}
const simpleConfig = () => core.normalizeConfig(JSON.parse(oldPreset('简易').adapter)).config;
const simpleStat = () => ({ ...JSON.parse(oldPreset('简易').initVar),
  角色: { 艾莉娅: { 别名: ['小艾'], 身份: '船长', 好感: 32, 位置: '码头', 在场: true }, 老周: { 身份: '守卫', 好感: -3, 在场: true } },
  物品: { 怀表: { 数量: 1, 归属: '艾莉娅', 描述: '走得不准' }, 干粮: { 数量: 3, 归属: '主角', 描述: '' } } });

await test('自动存档：从指令里取路径，各种写法都认', () => {
  eq(rt.commandPaths([{ type: 'set', args: ['角色.艾莉娅.好感', '5'] }, { type: 'x', args: ['stat_data.角色.老周.在场', false] },
    { op: 'replace', path: '/角色/艾莉娅/位置' }, { op: 'move', from: '/stat_data/物品/怀表', path: '/物品/旧怀表' }, { type: 'bad' }, null, { args: [42] },
    { type: 'set', args: ['角色.艾莉娅.好感', '6'] }]),
    [['角色', '艾莉娅', '好感'], ['角色', '老周', '在场'], ['角色', '艾莉娅', '位置'], ['物品', '旧怀表'], ['物品', '怀表']], '点号和斜杠两种写法都收，去掉开头的 stat_data，不重复，认不出的跳过');
  eq(rt.commandPaths([
    { type: 'set', args: ['["角色"]["艾莉娅"]["好感"]', '5'], reason: 'json_patch' },
    { type: 'insert', args: ['["物品"]', '"怀表"', '{"数量":1}'], reason: 'json_patch' },
    { type: 'move', args: ['["物品"]["干粮"]', '["物品"]["口粮"]'], reason: 'json_patch' },
    { type: 'set', args: ["'角色.老周.在场'", 'false'] }]),
    [['角色', '艾莉娅', '好感'], ['物品', '怀表'], ['物品', '干粮'], ['物品', '口粮'], ['角色', '老周', '在场']], 'MVU 补丁格式交出来的方括号路径、insert 的键、move 的两头、带引号的路径都认');
  eq(rt.commandPaths(undefined), [], '没有指令');
});

await test('认楼层：按 MVU 带来的文字找是哪一层；重跑旧楼层时不存档、不回退；找不到就当最后一层', () => {
  const h = fakeHost(core.normalizeConfig({ collections: [{ id: '角色', path: '角色' }] }).config, { 角色: { 艾莉娅: { 好感: 30 } } });
  const texts = ['开场', '第1层', '第2层', '第3层', '第4层'];
  h.host.findFloorByText = t => texts.lastIndexOf(t);
  h.host.getFloorText = f => texts[f] || '';
  const userAsked = [];
  h.host.isUserFloor = f => { userAsked.push(f); return false; };
  const step = (text, mutate) => {
    const before = { stat_data: clone(h.stat) };
    const vars = { stat_data: clone(h.stat) };
    const parsed = h.rt.onCommandParsed(vars, [], text);
    mutate(vars.stat_data);
    const ended = h.rt.onUpdateEnded(vars, before);
    h.stat = vars.stat_data;
    return { parsed, ended };
  };
  for (let f = 1; f <= 4; f++) { h.floor = f; step(`第${f}层`, s => { s.角色.艾莉娅.好感 = 30 + f; }); }
  const tl = () => core.getTimeline(h.saved, '角色', '艾莉娅').map(x => x.floor);
  eq([tl(), userAsked], [[1, 2, 3, 4], [1, 2, 3, 4]], '最新一层的文字：照常存，问「是不是用户楼层」时问的就是这一层');
  // MVU「重演」：最后一层是 4，MVU 在重跑第 2 层
  const logsBefore = h.logs.length;
  const replay = step('第2层', s => { s.角色.艾莉娅.好感 = 99; });
  eq([replay.parsed, replay.ended, tl(), core.getArchived(h.saved, '角色', '艾莉娅').data.好感], [{ skipped: true, floor: 2 }, { skipped: true, floor: 2 }, [1, 2, 3, 4], 34], '重跑旧楼层：两个事件都跳过，第 3、4 层的存档没被回退');
  ok(h.logs.slice(logsBefore).some(l => l.startsWith('warn:') && l.includes('第 2 层')), '日志里说明跳过了哪一层');
  h.floor = 4;
  eq(step('额外模型的输出，不在聊天里', s => { s.角色.艾莉娅.好感 = 50; }).ended.floor, 4, '文字在聊天里找不到：当成最后一层');
  eq(step(undefined, s => { s.角色.艾莉娅.好感 = 51; }).ended.floor, 4, '没带文字：当成最后一层');
  // 只发了「变量更新结束」、没有「指令解析完」：照旧当最后一层，不会用上一次认出来的旧楼层
  h.rt.onCommandParsed({ stat_data: clone(h.stat) }, [], '第1层');
  h.rt.onUpdateEnded({ stat_data: clone(h.stat) }, { stat_data: clone(h.stat) });
  eq(h.rt.onUpdateEnded({ stat_data: clone(h.stat) }, { stat_data: clone(h.stat) }).floor, 4, '认出来的楼层只用一次');
});

await test('认楼层：MVU「重演」时旧楼层写的摘要、总结不会被带到最后一层再存一遍（12-11 实机发现）', () => {
  const h = fakeHost(simpleConfig(), simpleStat());
  const texts = ['开场', '第1层', '第2层', '第3层', '第4层'];
  h.host.findFloorByText = t => texts.lastIndexOf(t);
  const step = (text, base, mutate) => {
    const before = { stat_data: clone(base) };
    const vars = { stat_data: clone(base) };
    h.rt.onCommandParsed(vars, [], text);
    mutate(vars.stat_data);
    h.rt.onUpdateEnded(vars, before);
    return vars.stat_data;
  };
  const say = (s, text) => { s.记事.摘要 = [...(s.记事.摘要 || []), text]; }; // 模型的更新指令是往摘要列表里追加
  const after = [h.stat];
  for (let f = 1; f <= 4; f++) { h.floor = f; after[f] = step(`第${f}层`, after[f - 1], s => say(s, `第${f}层的摘要`)); }
  const sums = () => h.saved.notes.summaries.map(s => `${s.floor}:${s.text}`);
  const first = sums();
  eq(first, ['1:第1层的摘要', '2:第2层的摘要', '3:第3层的摘要', '4:第4层的摘要'], '第一次处理：每层一条');
  // MVU「重演」：从第 1 层的变量开始，在同一份变量上逐层重跑第 2～4 层；最后一层是 4
  h.floor = 4;
  let work = clone(after[1]);
  for (let f = 2; f <= 4; f++) work = step(`第${f}层`, work, s => { say(s, `第${f}层的摘要`); s.记事.总结 = { ...s.记事.总结, [`新#${f}`]: { 名称: `第${f}层的总结` } }; });
  eq(sums(), first, '第 2、3 层跳过；第 4 层照常重存，只有它自己的那条，没有第 2、3 层的');
  eq([work.记事.摘要, Object.keys(work.记事.总结)], [[], []], '最后一层的变量里投递口是空的（第 2、3 层写的总结也没带过来）');
  ok(!Object.keys(h.saved.objects.总结 || {}).some(k => /第[23]层/.test(JSON.stringify(h.saved.objects.总结[k]))), '第 2、3 层的总结没有在第 4 层再存一遍');
});

await test('自动存档：每轮全量存；离场的在用户发出消息时移出；剧情提到 → 放进提示词；指令一写 → 数据原样回来', () => {
  const h = fakeHost(simpleConfig(), simpleStat());
  const r1 = h.turn(1, [], () => {});
  eq([r1.ended.mirrored, Object.keys(h.saved.objects.角色), Object.keys(h.saved.objects.物品)], [4, ['艾莉娅', '老周'], ['怀表', '干粮']], '第一轮：变量里的每个对象都整份存下，不用等它离场或被删');
  eq(h.turn(2, [], () => {}).ended.mirrored, 0, '没变化的不重复存');
  const r3 = h.turn(3, [], s => { s.角色.艾莉娅.活跃 = false; s.角色.艾莉娅.好感 = 40; });
  const tl = () => core.getTimeline(h.saved, '角色', '艾莉娅').map(x => [x.floor, x.reason]);
  eq([r3.ended.mirrored, r3.ended.evicted, tl(), core.getArchived(h.saved, '角色', '艾莉娅').data.好感], [1, 0, [[1, 'live'], [3, 'live']], 40], '离场那一轮：轨迹上多一个节点，最新一份是离场时的样子，人还留在变量里，玩家能看到');
  const r4 = h.send(4);
  eq([Object.keys(h.stat.角色), Object.keys(h.stat.物品), r4.ended.evicted], [['老周'], ['干粮'], 2], '玩家发出下一条消息：她和她的怀表一起移出变量，别的不动');
  eq([tl(), core.getArchived(h.saved, '角色', '艾莉娅').data.好感, core.getArchived(h.saved, '物品', '怀表').reason, core.getArchived(h.saved, '物品', '怀表').data.描述], [[[1, 'live'], [3, 'live'], [4, 'absent']], 40, 'absent', '走得不准'], '仓库里存着移出时的样子；跟着主人走的怀表记成离场，不会又被记成「还在变量里」');
  eq(h.rt.status().floor, 4, '记下最近一次是哪一层');

  h.messages = ['今天风很大。', '你在码头远远看见了小艾。'];
  const g = h.rt.onGenerate();
  ok(g.recalled === 2 && h.prompt.includes('怀表｜和 艾莉娅 有关｜第 4 层存档') && h.prompt.startsWith('<存档资料>') && h.prompt.includes('艾莉娅') && h.prompt.includes('船长') && h.prompt.includes('不要从头新建'), `按别名命中，存档内容放进提示词：${h.prompt}`);
  h.messages = ['今天风很大。'];
  h.rt.onGenerate();
  eq(h.prompt, '', '没人提到：把上次放的撤掉');

  const r5 = h.turn(5, [{ type: 'set', args: ['角色.艾莉娅.活跃', true] }], s => { s.角色.艾莉娅.活跃 = true; });
  eq([r5.parsed.restored > 0, h.stat.角色.艾莉娅.好感, h.stat.角色.艾莉娅.身份, h.stat.物品.怀表.归属], [true, 40, '船长', '艾莉娅'], '指令提到她：执行前先读回，好感、身份都在，怀表也跟着回来');
  h.send(6);
  ok('艾莉娅' in h.stat.角色, '回来以后是活跃的：玩家再发消息也不会被移走');
  h.messages = ['小艾笑了。'];
  eq(h.rt.onGenerate().recalled, 0, '已经回到变量里的不再放进提示词');

  // 只是被提到、改了一个数，但没有把开关改回来：改动存下，下次玩家发消息时照样移走
  h.turn(7, [], s => { s.角色.老周.活跃 = false; });
  h.send(8);
  const r9 = h.turn(9, [{ type: 'add', args: ['角色.老周.好感', '2'] }], s => { s.角色.老周.好感 += 2; });
  eq([r9.parsed.restored, h.stat.角色.老周.好感, h.stat.角色.老周.活跃], [1, -1, false], '不在场的人被改了数值：先读回再改');
  h.send(10);
  eq(['老周' in h.stat.角色, core.getArchived(h.saved, '角色', '老周').data.好感], [false, -1], '随后又移走，存档里是改过以后的数');
  // 重新生成、换 swipe 不是「用户发出」：不移出
  h.turn(11, [], s => { s.角色.艾莉娅.活跃 = false; });
  h.turn(11, [], s => { s.角色.艾莉娅.活跃 = false; });
  ok('艾莉娅' in h.stat.角色, '同一层重来（不是用户发出）：离场的人还留着');
});

await test('自动存档：用户刚发的这条消息里提到的，当轮就放进提示词（酒馆先发「生成前」、后加用户消息）', () => {
  const h = fakeHost(simpleConfig(), simpleStat());
  h.turn(1, [], () => {});
  h.turn(2, [], s => { s.角色.艾莉娅.活跃 = false; });
  h.send(3);
  ok(!('艾莉娅' in h.stat.角色) && core.getArchived(h.saved, '角色', '艾莉娅'), '准备：艾莉娅已离场、移出、存档');
  h.turn(4, [], () => {});
  // 第 5 层：「生成前」时用户消息还不在聊天里
  h.messages = ['（第 3 层）她走了。', '（第 4 层）码头恢复了平静。'];
  eq(h.rt.onGenerate().recalled, 0, '生成前：最近两条没提到她，什么都不放');
  // 用户消息加进聊天，MVU 处理用户楼层 → 变量更新结束
  h.messages = [...h.messages, '（第 5 层，用户）去找小艾问问怀表的事。'];
  h.send(5);
  ok(h.prompt && h.prompt.includes('<存档资料>') && h.prompt.includes('艾莉娅') && h.prompt.includes('船长'), `用户楼层更新结束后重算：按别名命中，当轮就放进提示词：${h.prompt}`);
  // 模型回复那一层的更新结束不动提示词（要等下一次生成前再算）
  const kept = h.prompt;
  h.messages = [...h.messages, '（第 6 层）小艾不在码头。'];
  h.turn(6, [], () => {});
  eq(h.prompt, kept, '不是用户楼层：不重算');

  // 同一轮里刚离场、刚被移出的，用户这条消息又提到：用移出以后的变量算，所以也放进去
  h.turn(7, [], s => { s.角色.老周.活跃 = false; });
  h.messages = ['（第 7 层）老周回了岗亭。', '（第 8 层，用户）再去问问老周。'];
  h.send(8);
  ok(!('老周' in h.stat.角色) && h.prompt.includes('老周') && h.prompt.includes('守卫'), '用户楼层刚移出的老周被提到：放进提示词');

  // 外壳没传变量时照旧取此刻的变量（「用户消息已发出」那一次走这条）
  h.messages = ['小艾回来了吗？'];
  ok(h.rt.onGenerate().recalled >= 1, '不传变量：用 host.getStat()');
});

await test('自动存档：被删掉的先存一份；删楼、换 swipe 回退；换聊天重新读仓库', () => {
  const h = fakeHost(simpleConfig(), simpleStat());
  h.turn(1, [], s => { delete s.角色.老周; });
  eq(core.getArchived(h.saved, '角色', '老周').reason, 'removed', '模型把角色删了：删除前的数据存进仓库');
  h.turn(2, [], s => { delete s.物品.干粮; });
  eq(core.getArchived(h.saved, '物品', '干粮').reason, 'removed', '第 2 层删了干粮');
  h.rt.onDeleted(2);
  eq([core.getTimeline(h.saved, '物品', '干粮').map(n => [n.floor, n.reason]), !!core.getArchived(h.saved, '角色', '老周')], [[[1, 'live']], true], '删掉第 2 层：删除那一条撤销，干粮回到第 1 层时的样子；之前的存档还在');
  h.rt.onSwiped(1);
  ok(!(h.saved.objects.角色 && h.saved.objects.角色.老周) && !(h.saved.objects.物品 && h.saved.objects.物品.干粮), '第 1 层换 swipe：那一层的存档也撤销');
  const other = core.createStore();
  other.objects.角色 = { 别人: { name: '别人', aliases: [], snapshots: [{ floor: 0, reason: 'removed', data: { 身份: '路人' } }] } };
  h.saved = other;
  h.messages = ['别人来了。'];
  eq(h.rt.onGenerate().recalled, 0, '（对照）没通知换聊天时，用的还是手里那份仓库');
  h.rt.reload();
  eq([h.rt.onGenerate().recalled, h.rt.status().floor], [1, -1], '通知换聊天后：重新读仓库，状态清零');
  h.rt.reload();
  eq(h.prompt, '', '再换聊天：上一段聊天放的存档资料撤掉');
});

await test('自动存档：关着时什么都不做；出错不往外抛、不连累变量更新', () => {
  const h = fakeHost(null, simpleStat());
  const vars = { stat_data: simpleStat() };
  delete vars.stat_data.角色.老周;
  eq([h.rt.onUpdateEnded(vars, { stat_data: simpleStat() }), h.rt.onCommandParsed(vars, [{ args: ['角色.老周.好感'] }]), h.rt.onDeleted(0), h.rt.onSwiped(0)], [null, null, null, null], '没有配置：四个入口都直接返回');
  eq([h.writes, h.prompt, '老周' in vars.stat_data.角色], [0, null, false], '不写仓库、不动提示词、不改变量');
  eq(h.rt.onGenerate().recalled, 0, '生成前也不放东西');

  const h2 = fakeHost(simpleConfig(), simpleStat());
  eq([h2.rt.onUpdateEnded(null, null), h2.rt.onUpdateEnded({ stat_data: 'x' }, {}), h2.rt.onCommandParsed({}, [])], [null, null, null], '变量形状不对：跳过');
  h2.floor = -1;
  eq(h2.rt.onUpdateEnded({ stat_data: simpleStat() }, {}), null, '楼层号不对：跳过');
  h2.floor = 1;
  h2.host.writeStore = () => { throw new Error('存不进去'); };
  const v2 = { stat_data: simpleStat() };
  delete v2.stat_data.角色.老周;
  eq(h2.rt.onUpdateEnded(v2, { stat_data: simpleStat() }), null, '保存仓库失败：不抛错');
  ok(h2.rt.status().error.includes('存不进去') && h2.logs.some(l => l.startsWith('error:')), '错误记下来，控制台能看到');
  const first = fakeHost(simpleConfig(), {});
  const r = first.turn(0, [], s => Object.assign(s, simpleStat()));
  eq([r.ended.archived, r.ended.evicted], [0, 0], '第一层、之前没有变量：不误存');
});

await test('自动编号：临时键换成正式编号，路径、值、整段对象里的引用一起换', () => {
  const cfg = core.normalizeConfig({ collections: [
    { id: '角色', path: '角色', nameField: '名称', uidPrefix: 'char' },
    { id: '物品', path: '物品', nameField: '名称', ownerField: '归属', uidPrefix: 'item' },
    { id: '实体', path: '实体', nameField: '名称', uidPrefix: 'obj', uidPrefixBy: { field: '类型', map: { 角色: 'char', 地点: 'loc' } } },
    { id: '杂项', path: '杂项' } ] });
  eq(cfg.errors, [], '配置合格');
  const config = cfg.config;
  const store = core.createStore();
  store.objects.角色 = { char00007: { name: '老周', aliases: [], snapshots: [{ floor: 1, reason: 'absent', data: {} }] } };
  const stat = { 角色: { char00002: { 名称: '艾莉娅' } }, 物品: { item00009: { 名称: '干粮' } }, 实体: {}, 元信息: { 序号: { loc: 4 } } };
  const commands = [
    { type: 'insert', args: ['["角色"]', '"新#2"', '{"名称":"船医","在场":true}'], full_match: '{"op":"add","path":"/角色/新#2"}', reason: 'json_patch' },
    { type: 'insert', args: ['["物品"]', '"新#1"', '{"名称":"药箱","归属":"新#2"}'], reason: 'json_patch' },
    { type: 'set', args: ['["角色"]["char00002"]["同伴"]', '"新#2"'], reason: 'json_patch' },
    { type: 'set', args: ["'实体.新#3.类型'", "'地点'"] },
    { type: 'set', args: ["'实体.新#3.名称'", "'灯塔'"] },
    { type: 'set', args: ["'实体.新#12.名称'", "'无名'"] },
    { type: 'set', args: ["'杂项.新#4'", "'x'"] },
  ];
  const r = uid.assignUids({ config, stat, store, commands });
  eq(r.assigned, [{ temp: '新#1', uid: 'item00010', collection: '物品' }, { temp: '新#2', uid: 'char00008', collection: '角色' }, { temp: '新#3', uid: 'loc00005', collection: '实体' }, { temp: '新#12', uid: 'obj00001', collection: '实体' }],
    '按临时键的数字顺序分配；序号接着变量、仓库、元信息里用过的最大号往后排；同一个集合按「类型」换前缀，没写类型用默认前缀');
  eq(r.dangling, ['新#4'], '不是编号集合里新建的临时键：不动，报出来');
  eq([commands[0].args[1], commands[0].full_match.includes('char00008'), commands[1].args[2], commands[2].args[1], commands[3].args[0], commands[6].args[0]],
    ['"char00008"', true, '{"名称":"药箱","归属":"char00008"}', '"char00008"', "'实体.loc00005.类型'", "'杂项.新#4'"], '路径、键、值、整段对象里的归属、原文都换了');
  eq(stat.元信息.序号, { loc: 5, item: 10, char: 8, obj: 1 }, '有 元信息.序号 时顺带推进');
  const none = [{ type: 'set', args: ['角色.char00002.好感', '3'] }];
  eq([uid.assignUids({ config, stat, store, commands: none }).assigned, none[0].args], [[], ['角色.char00002.好感', '3']], '没有临时键：什么都不动');
  const plain = core.normalizeConfig({ collections: [{ id: '角色', path: '角色' }] }).config;
  const c2 = [{ type: 'set', args: ['角色.新#1.名称', '"甲"'] }];
  eq([uid.assignUids({ config: plain, stat: {}, store, commands: c2 }).assigned, c2[0].args[0]], [[], '角色.新#1.名称'], '配置里没有编号集合：不动');
  eq(core.normalizeConfig({ collections: [{ path: 'a', uidPrefix: 'c1' }, { path: 'b', uidPrefix: 'x', uidPrefixBy: { field: '类型', map: { 甲: '中文' } } }] }).errors.length, 3, '前缀不合格会报错');
});

await test('自动编号接进自动存档：新对象拿到编号；指令引用已存档的编号就读回；方括号路径也认', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', nameField: '名称', aliasField: '别名', uidPrefix: 'char', presence: { field: '在场', absentValues: [false] }, keepRounds: 1 }] }).config;
  const h = fakeHost(config, { 角色: { char00001: { 名称: '艾莉娅', 别名: ['小艾'], 好感: 30, 在场: true } } });
  const add = [{ type: 'insert', args: ['["角色"]', '"新#1"', '{"名称":"船医","好感":0,"在场":true}'], reason: 'json_patch' }];
  const r1 = h.turn(1, add, s => { s.角色[JSON.parse(add[0].args[1])] = JSON.parse(add[0].args[2]); });
  eq([r1.parsed.assigned, Object.keys(h.stat.角色)], [1, ['char00001', 'char00002']], '新角色拿到 char00002');
  h.turn(2, [], s => { s.角色.char00001.在场 = false; });
  h.turn(3, [], () => {});
  ok(!('char00001' in h.stat.角色) && h.saved.objects.角色.char00001, '艾莉娅离场满期，按编号存档并移出');
  h.messages = ['远处是小艾。'];
  ok(h.rt.onGenerate().text.includes('艾莉娅（char00001）'), '提示词里给出「名字（编号）」，模型照着编号写就行');
  const back = [{ type: 'set', args: ['["角色"]["char00001"]["在场"]', 'true'], reason: 'json_patch' }];
  const r4 = h.turn(4, back, s => { s.角色.char00001.在场 = true; });
  eq([r4.parsed.restored, h.stat.角色.char00001.好感, h.stat.角色.char00001.名称], [1, 30, '艾莉娅'], '补丁格式的方括号路径也能触发读回，数值原样回来');
  const more = [{ type: 'insert', args: ['["角色"]', '"新#1"', '{"名称":"水手"}'], reason: 'json_patch' }];
  h.turn(5, more, s => { s.角色[JSON.parse(more[0].args[1])] = { 名称: '水手' }; });
  eq(JSON.parse(more[0].args[1]), 'char00003', '编号不和已存档、已在变量里的撞');
});

// ───────── 外壳（第二步）：写卡 ─────────
await test('写卡补丁：按酒馆的合并规则应用后正好得到目标卡；删键、换数组、空值变对象都对', async () => {
  const t = fakeTavern();
  const apply = (before, after) => {
    let cur = clone(before);
    const { steps } = cardio.buildCardPatch(before, after);
    for (const st of steps) cur = t.merge(cur, st);
    return { cur, steps };
  };
  const before = deepFreeze({ name: 'x', data: { name: 'x', description: '不动', character_book: null,
    extensions: { fav: false, world: '旧书', regex_scripts: [{ id: 'a' }, { id: 'b' }], tavern_helper: [['scripts', []]], depth_prompt: { prompt: 'p', depth: 4 } } } });
  const after = { name: 'x', data: { name: 'x', description: '不动', character_book: { name: '', entries: [{ id: 0, comment: 'c' }] }, character_version: 'v',
    extensions: { fav: false, regex_scripts: [{ id: 'a' }], tavern_helper: { scripts: [{ id: 'mvk-1' }] }, depth_prompt: { prompt: 'p', depth: 4 }, mvk_archive: { installed: true, list: [] } } } };
  const r = apply(before, after);
  const sorted = v => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v);
  eq(sorted(r.cur.data), sorted(after.data), '应用补丁后和目标一致（键的先后不算）');
  eq(r.steps.length, 2, '原来是空值 / 数组、要换成对象的键：先删再写，分两步');
  eq(r.steps[0], { data: { character_book: cardio.UNSET, extensions: { tavern_helper: cardio.UNSET } } }, '第一步只删那两个键');
  ok(r.steps[1].data.extensions.world === cardio.UNSET && !('fav' in r.steps[1].data.extensions) && !('depth_prompt' in r.steps[1].data.extensions) && !('description' in r.steps[1].data), '没变的不发，去掉的键用删除标记');
  eq(cardio.buildCardPatch(before, before).steps, [], '没有改动就不发请求');
  const naive = t.merge(clone(before), { data: { character_book: after.data.character_book } });
  ok(JSON.stringify(naive.data.character_book) !== JSON.stringify(after.data.character_book), '（对照）不分两步的话，酒馆会把空值合并成空对象——这正是要绕开的坑');
});

await test('世界书条目转换：卡内嵌的条目 → 酒馆独立世界书的格式', async () => {
  const built = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse });
  const e = cardio.toWorldEntry({ ...built.components.entries[0], extensions: { ...built.components.entries[0].extensions, [kit.ENTRY_MARK]: 'x' } }, 7);
  eq([e.uid, e.displayIndex, e.comment, e.disable, e.constant, e.position, e.depth, e.order, e.key, e.excludeRecursion],
    [7, 7, '[InitVar][存档插件]初始变量', true, true, 4, 0, 9999, [], true], '停用的条目仍是停用，位置、深度、顺序照搬');
  ok(e.extensions[kit.ENTRY_MARK] === 'x', '插件的标记带过去，之后还认得出是插件加的');
  const o = cardio.toWorldEntry({ keys: ['小镇'], comment: '', content: '小镇。', enabled: true, position: 'before_char' }, 0);
  eq([o.key, o.disable, o.position, o.addMemo, o.probability, o.depth], [['小镇'], false, 0, false, 100, 4], '字段不全的旧条目补默认值');
});

await test('安装：复制副本、只改副本、另建世界书；重装不重复；撤回后副本与原卡一模一样', async () => {
  const orig = plainCard();
  orig.data.extensions.world = '原书';
  orig.data.character_version = '1.2';
  const t = fakeTavern({ cards: { '原卡.png': orig }, worlds: { 原书: { entries: {
    0: { uid: 0, key: ['小镇'], comment: '世界观', content: '小镇。', disable: false, displayIndex: 1, extensions: {} },
    1: { uid: 1, key: [], comment: '人物', content: '甲。', disable: false, displayIndex: 0, extensions: {} } } } } });
  const snapshot = JSON.stringify([t.cards['原卡.png'], t.worlds.原书]);
  const r = await cardio.installPreset(t.io, { avatar: '原卡.png', presetId: '战斗向', now: '2026-12-09T00:00:00Z' });
  const nRules = await presetEntryCount('战斗向', true);
  eq([r.target, r.duplicatedFrom, r.reinstall, r.worldName], ['原卡_1.png', '原卡.png', false, `${cardio.WORLD_PREFIX}原卡_1`], '改的是副本');
  eq(JSON.stringify([t.cards['原卡.png'], t.worlds.原书]), snapshot, '原卡和原卡绑的世界书一个字没变');
  const copy = t.cards['原卡_1.png'];
  const meta = copy.data.extensions[kit.META_KEY];
  eq([meta.mvuPreset, meta.duplicatedFrom, meta.shell], ['战斗向', '原卡.png', { world: r.worldName, previousWorld: '原书', hadWorldKey: true, versionBefore: '1.2', hadBook: true, bookName: '书' }], '安装记录里记着怎么撤回');
  eq([copy.data.extensions.world, copy.data.character_version, copy.data.name], [r.worldName, `1.2 · ${cardio.COPY_LABEL}`, '无变量卡'], '副本绑新世界书、版本栏加标记、卡名不动');
  const w = Object.values(t.worlds[r.worldName].entries);
  eq(w.slice(0, 2).map(e => e.comment), ['人物', '世界观'], '原条目按原来的显示顺序搬过来');
  eq([w.length, w.filter(e => e.extensions[kit.ENTRY_MARK]).length, w.map(e => e.uid).join()], [2 + nRules, nRules, Array.from({ length: 2 + nRules }, (_, i) => i).join()], `后面接插件的条目（战斗向带通用规则，共 ${nRules} 条），编号重排`);
  ok(copy.data.extensions.tavern_helper.scripts.some(x => x.id === 'mvk-mvu-schema') && copy.data.extensions.regex_scripts.length === 5, '脚本和正则写进了副本');
  ok(r.notes[0].includes('原卡没有被改动') && r.notes.some(n => n.includes(`原来的 2 条 + 插件的 ${nRules} 条`)), '结果说明');
  eq(r.backup.data.extensions.world, '原书', '顺带给出副本改动前的备份');

  const again = await cardio.installPreset(t.io, { avatar: '原卡_1.png', presetId: '必装', withRules: false, now: 'n2' });
  eq([again.target, again.duplicatedFrom, again.reinstall, Object.keys(t.cards).length, Object.keys(t.worlds).length], ['原卡_1.png', '', true, 2, 2], '在副本上重装：不再复制，世界书还是那一本');
  const c2 = t.cards['原卡_1.png'];
  eq([c2.data.extensions[kit.META_KEY].mvuPreset, c2.data.extensions[kit.META_KEY].duplicatedFrom, c2.data.character_version, c2.data.extensions[kit.META_KEY].shell.previousWorld],
    ['必装', '原卡.png', `1.2 · ${cardio.COPY_LABEL}`, '原书'], '换成了新预设，标记不叠加，仍记得原来的世界书');
  const nPlain = await presetEntryCount('必装', false);
  eq(Object.values(t.worlds[again.worldName].entries).length, 2 + nPlain, `世界书换成新预设的条目（2 + ${nPlain}），没有越装越多`);

  const un = await cardio.uninstallPreset(t.io, { avatar: '原卡_1.png' });
  eq(t.cards['原卡_1.png'].data, JSON.parse(snapshot)[0].data, '撤回后副本和原卡一模一样');
  eq([un.worldDeleted, Object.keys(t.worlds)], [true, ['原书']], '插件建的世界书删掉了，原来那本还在');
  eq(JSON.stringify([t.cards['原卡.png'], t.worlds.原书]), snapshot, '全程原卡没变');
});

await test('安装：原卡没有绑世界书时用内嵌的那份；撤回后连绑定这个键也不留', async () => {
  const t = fakeTavern({ cards: { '甲.png': plainCard() } });
  const r = await cardio.installPreset(t.io, { avatar: '甲.png', presetId: '必装', now: 'n' });
  const w = Object.values(t.worlds[r.worldName].entries);
  const n = await presetEntryCount('必装', true);
  eq([w.length, w[0].comment, w[0].key], [1 + n, '世界观', ['小镇']], `内嵌的 1 条 + 插件的 ${n} 条`);
  ok(r.notes.some(n => n.includes('内嵌')), '提醒：内嵌条目在副本里会开始生效');
  eq(t.cards['甲_1.png'].data.character_version, cardio.COPY_LABEL, '原来没有版本号：只写标记');
  await cardio.uninstallPreset(t.io, { avatar: '甲_1.png' });
  eq(t.cards['甲_1.png'].data, plainCard().data, '撤回后一模一样（没有 world 键，没有版本号）');
  eq(Object.keys(t.worlds), [], '世界书删干净');

  // 什么都没有的卡：没有内嵌世界书、没有脚本和正则
  const bare = () => ({ name: '白卡', data: { name: '白卡', extensions: { fav: false } } });
  const t2 = fakeTavern({ cards: { '白.png': bare() } });
  const r2 = await cardio.installPreset(t2.io, { avatar: '白.png', presetId: '必装', now: 'n' });
  const book = t2.cards['白_1.png'].data.character_book;
  ok(book && 'extensions' in book && book.entries.length === n, '新建的内嵌世界书带齐酒馆校验要的两个字段（否则真实酒馆会拒绝写入）');
  eq(Object.values(t2.worlds[r2.worldName].entries).length, n, `世界书里只有插件的 ${n} 条`);
  await cardio.uninstallPreset(t2.io, { avatar: '白_1.png' });
  eq(t2.cards['白_1.png'].data, bare().data, '撤回后一模一样：新建的世界书、脚本区、正则区都不留空壳');

  const broken = plainCard();
  delete broken.data.character_book.extensions;
  const t3 = fakeTavern({ cards: { '坏.png': broken } });
  await cardio.installPreset(t3.io, { avatar: '坏.png', presetId: '必装' });
  ok('extensions' in t3.cards['坏_1.png'].data.character_book, '内嵌世界书缺 extensions 的卡：在副本里补上再写，不会被酒馆的校验拒绝');
});

await test('撤回：酒馆把绑定的世界书抄进卡里以后，也能恢复原样，不留下一本叫插件名字的内嵌世界书', async () => {
  // 真实酒馆里出过的问题（12-09 驾驶员报告）：撤回后酒馆弹窗要导入内嵌世界书，点了就又建出一本同名的空世界书。
  // 原因：酒馆保存角色时会把绑定的世界书整本抄进卡内嵌的世界书，名字也改成那本的（src/endpoints/characters.js 的 charaFormatData）。
  const resave = (t, avatar) => { // 照酒馆的做法抄一遍：只有 name 和 entries，没有 extensions
    const c = t.cards[avatar];
    const name = c.data.extensions.world;
    c.data.character_book = { name, entries: Object.values(t.worlds[name].entries).map(e => ({
      id: e.uid, keys: e.key, secondary_keys: e.keysecondary, comment: e.comment, content: e.content, constant: e.constant, selective: e.selective,
      insertion_order: e.order, enabled: !e.disable, position: 'after_char', use_regex: true, extensions: { ...e.extensions, position: e.position, depth: e.depth } })) };
  };
  const hasOurBook = c => JSON.stringify(c.data.character_book || null).includes(cardio.WORLD_PREFIX);

  // 一、原卡什么世界书都没有
  const bare = () => ({ name: '白卡', data: { name: '白卡', extensions: { fav: false } } });
  const t = fakeTavern({ cards: { '白.png': bare() } });
  const r = await cardio.installPreset(t.io, { avatar: '白.png', presetId: '必装', now: 'n' });
  resave(t, r.target);
  ok(hasOurBook(t.cards[r.target]), '（前提）酒馆保存后，内嵌世界书的名字变成了插件那本');
  const again = await cardio.installPreset(t.io, { avatar: r.target, presetId: '战斗向', now: 'n2' });
  eq([again.reinstall, t.cards[r.target].data.extensions[kit.META_KEY].shell.hadBook, again.backup.data.character_book], [true, false, null], '被酒馆抄过以后还能重装，仍记得原卡没有内嵌世界书；备份里也没有');
  resave(t, r.target);
  eq((await cardio.exportBackup(t.io, { avatar: r.target })).data.character_book, null, '导出的备份里也没有这本');
  await cardio.uninstallPreset(t.io, { avatar: r.target });
  eq(t.cards[r.target].data, bare().data, '撤回后和原卡一模一样：内嵌世界书整本去掉，酒馆没有东西可问');

  // 二、原卡有内嵌世界书（叫「书」），没有绑定
  const t2 = fakeTavern({ cards: { '甲.png': plainCard() } });
  const r2 = await cardio.installPreset(t2.io, { avatar: '甲.png', presetId: '必装', now: 'n' });
  resave(t2, r2.target);
  await cardio.uninstallPreset(t2.io, { avatar: r2.target });
  const book = t2.cards[r2.target].data.character_book;
  eq([book.name, book.entries.length, book.entries[0].comment, book.entries[0].keys, hasOurBook(t2.cards[r2.target])], ['书', 1, '世界观', ['小镇'], false], '名字改回原来的，只剩原来那一条');

  // 三、老版本装的副本（安装记录里没记原卡有没有内嵌世界书）
  const t3 = fakeTavern({ cards: { '白.png': bare() } });
  const r3 = await cardio.installPreset(t3.io, { avatar: '白.png', presetId: '必装', now: 'n' });
  delete t3.cards[r3.target].data.extensions[kit.META_KEY].shell.hadBook;
  delete t3.cards[r3.target].data.extensions[kit.META_KEY].shell.bookName;
  resave(t3, r3.target);
  await cardio.uninstallPreset(t3.io, { avatar: r3.target });
  ok(!('character_book' in t3.cards[r3.target].data), '名字是插件起的、里面又是空的：去掉');
});

await test('安装：该拒绝的都在动手之前拒绝，不留下半成品', async () => {
  const withSummary = plainCard();
  withSummary.data.extensions.world = '原书';
  const t = fakeTavern({ cards: { 'mvu.png': sampleCard(), '摘要.png': withSummary },
    worlds: { 原书: { entries: { 0: { uid: 0, key: [], comment: '剧情总结', content: '每十层总结。', disable: false, extensions: {} }, 1: { uid: 1, key: [], comment: '世界观', content: '。', disable: false, extensions: {} } } } } });
  const fails = async fn => { try { await fn(); return ''; } catch (e) { return e.message; } };
  const writes = () => t.calls.filter(c => !/\/get$/.test(c.url)).length;
  ok((await fails(() => cardio.installPreset(t.io, { avatar: 'mvu.png', presetId: '必装' }))).includes('已经在用 MVU'), '卡自己有 MVU：不装');
  ok((await fails(() => cardio.installPreset(t.io, { avatar: '摘要.png', presetId: '不存在' }))).includes('不认识的预设'), '预设名不对：不装');
  ok((await fails(() => cardio.installPreset(t.io, { avatar: '摘要.png', presetId: '必装' }))).includes('需要先选择处理方式'), '原卡（绑定的世界书里）有摘要功能、还没选怎么处理：不装');
  ok((await fails(() => cardio.installPreset(t.io, { avatar: '没有.png', presetId: '必装' }))).length > 0, '卡不存在：不装');
  eq([writes(), Object.keys(t.cards).length], [0, 2], '以上都没有发出任何写请求，也没有复制出副本');
  const pre = await cardio.previewInstall(t.io, { avatar: '摘要.png', presetId: '必装' });
  eq([pre.needSummaryMode, pre.summaryFindings.map(f => f.name), pre.reinstall, writes()], [true, ['剧情总结'], false, 0], '安装前先看一眼：只读');

  const r = await cardio.installPreset(t.io, { avatar: '摘要.png', presetId: '必装', summaryMode: 'replace-original' });
  const w = Object.values(t.worlds[r.worldName].entries);
  eq([w[0].comment, w[0].disable, w[1].disable, t.worlds.原书.entries[0].disable], ['剧情总结', true, false, false], '选「停用原卡的」：只在副本的世界书里停用，原来那本不动');

  t.failOn = '/api/characters/merge-attributes';
  const before = JSON.stringify(t.cards['摘要.png']);
  const msg = await fails(() => cardio.installPreset(t.io, { avatar: '摘要.png', presetId: '必装', summaryMode: 'merge' }));
  ok(msg.includes('写入失败') && msg.includes('摘要_2.png') && msg.includes('原卡没有被改动'), `写到一半失败：说清楚留下了哪张副本（${msg}）`);
  eq([JSON.stringify(t.cards['摘要.png']), `${cardio.WORLD_PREFIX}摘要_2` in t.worlds, t.cards['摘要_2.png'].data.extensions[kit.META_KEY]], [before, false, undefined], '原卡没变，刚建的世界书收走，副本保持原样');
});

await test('撤回、导出备份、用备份还原：只对本插件的副本开放，绝不删不是自己建的世界书', async () => {
  const orig = plainCard();
  orig.data.extensions.world = '原书';
  const t = fakeTavern({ cards: { '原卡.png': orig }, worlds: { 原书: { entries: { 0: { uid: 0, key: [], comment: '世界观', content: '。', extensions: {} } } } } });
  const fails = async fn => { try { await fn(); return { message: '' }; } catch (e) { return e; } };
  const snapshot = JSON.stringify(t.cards['原卡.png']);
  ok((await fails(() => cardio.uninstallPreset(t.io, { avatar: '原卡.png' }))).message.includes('不是装过本插件的卡'), '没装过的卡不能撤回');
  ok((await fails(() => cardio.restoreFromBackup(t.io, { avatar: '原卡.png', backup: kit.makeBackup(orig) }))).message.includes('不是装过本插件的卡'), '没装过的卡不能还原');
  const plainBackup = await cardio.exportBackup(t.io, { avatar: '原卡.png', now: 'n' });
  eq([plainBackup.schema, plainBackup.avatar, plainBackup.data.extensions.world, t.calls.every(c => /\/get$/.test(c.url))], [kit.BACKUP_SCHEMA, '原卡.png', '原书', true], '导出备份只读，任何卡都可以');

  const r = await cardio.installPreset(t.io, { avatar: '原卡.png', presetId: '必装', now: 'n' });
  const clean = await cardio.exportBackup(t.io, { avatar: r.target, now: 'n' });
  eq([clean.data.extensions.world, JSON.stringify(clean.data).includes('mvk-'), JSON.stringify(clean.data).includes(kit.ENTRY_MARK)], ['原书', false, false], '从副本导出的备份不含插件内容，记的是原来的世界书');
  const other = await fails(() => cardio.restoreFromBackup(t.io, { avatar: r.target, backup: plainBackup }));
  eq(other.code, 'other-card', '备份不是这张卡导出的：先拦下，要用户明确确认');
  const dirty = kit.makeBackup(t.cards[r.target], { avatar: r.target });
  ok((await fails(() => cardio.restoreFromBackup(t.io, { avatar: r.target, backup: dirty }))).message.includes('带着本插件的内容'), '带插件内容的备份不能用来还原');
  ok((await fails(() => cardio.restoreFromBackup(t.io, { avatar: r.target, backup: { schema: 'x' } }))).message.includes('格式不对'), '不是备份文件');
  ok(t.cards[r.target].data.extensions[kit.META_KEY].installed, '以上都没有改动副本');

  const back = await cardio.restoreFromBackup(t.io, { avatar: r.target, backup: r.backup });
  eq(t.cards[r.target].data, orig.data, '用安装时的备份还原：副本和原卡一模一样');
  eq([back.worldDeleted, Object.keys(t.worlds)], [true, ['原书']], '插件建的世界书删掉，原来那本还在');

  // 安装记录被人改过、世界书名字指向别人的书：撤回时也不删
  const r2 = await cardio.installPreset(t.io, { avatar: '原卡.png', presetId: '必装', now: 'n' });
  t.cards[r2.target].data.extensions[kit.META_KEY].shell.world = '原书';
  const un = await cardio.uninstallPreset(t.io, { avatar: r2.target });
  ok(!un.worldDeleted && '原书' in t.worlds && un.notes.some(n => n.includes('手动删除')), '名字不是本插件前缀的世界书绝不删');
  eq(JSON.stringify(t.cards['原卡.png']), snapshot, '全程原卡没变');
});

// ───────── 更新检查 ─────────
const fakeFetch = routes => {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} });
    const r = routes[url];
    if (r === undefined) throw new Error('网络不通');
    const v = typeof r === 'function' ? r() : r;
    return { ok: !v.status || v.status < 400, status: v.status || 200, json: async () => v.json, text: async () => v.text || '' };
  };
  fn.calls = calls;
  return fn;
};
const RAW = 'https://raw.githubusercontent.com/bigbird944/mvu-archive-kit/main/manifest.json';
const verData = over => ({ json: { currentBranchName: 'main', currentCommitHash: 'abcdef1234567890', isUpToDate: true, remoteUrl: 'https://github.com/bigbird944/mvu-archive-kit.git', ...over } });

await test('更新检查：版本号比较、认扩展文件夹名、拼 GitHub 地址', () => {
  eq([upd.compareVersions('0.10.0', '0.9.9'), upd.compareVersions('v0.4', '0.4.0'), upd.compareVersions('0.4.0', '0.4.1')], [1, 0, -1], '按数字比，不按文字比');
  eq(upd.extensionNameFromUrl('http://127.0.0.1:8000/scripts/extensions/third-party/mvu-archive-kit/index.js'), '/mvu-archive-kit', '从脚本地址认出文件夹名');
  eq(upd.extensionNameFromUrl('http://x/other.js'), '', '认不出就给空');
  eq([upd.rawFileUrl('https://github.com/bigbird944/mvu-archive-kit.git', 'main'), upd.rawFileUrl('git@github.com:bigbird944/mvu-archive-kit', 'main'), upd.rawFileUrl('https://gitee.com/a/b', 'main')], [RAW, RAW, ''], '只认 GitHub');
});

await test('更新检查：已是最新、有新版本、没法判断三种结果；打开页面只查一次', async () => {
  const mk = (routes, extra) => { const f = fakeFetch(routes); return [f, upd.createUpdater({ fetchFn: f, getHeaders: () => ({ 'X-CSRF-Token': 't' }), extensionName: '/mvu-archive-kit', currentVersion: '0.4.0', ...extra })]; };
  const [f1, u1] = mk({ '/api/extensions/version': verData() });
  const a = await u1.checkOnce();
  eq([a.status, a.commit, a.currentVersion], ['latest', 'abcdef1', '0.4.0'], '已是最新，带版本号和提交号');
  await u1.checkOnce();
  eq(f1.calls.length, 1, '同一次页面加载只查一次');
  eq([f1.calls[0].body, f1.calls[0].headers['X-CSRF-Token']], [{ extensionName: '/mvu-archive-kit', global: false }, 't'], '请求内容与酒馆自己的写法一致，带上令牌');
  await u1.recheck();
  eq(f1.calls.length, 2, '手动重新检查会再查');
  const [, u2] = mk({ '/api/extensions/version': verData({ isUpToDate: false }), [RAW]: { json: { version: '0.5.0' } } });
  const b = await u2.check();
  eq([b.status, b.latestVersion], ['available', '0.5.0'], '有新版本，读到最新版本号');
  ok(b.message.includes('0.5.0') && b.message.includes('0.4.0') && b.message.includes('扩展管理器'), '提示里有新旧版本号和两种更新办法');
  const [, u3] = mk({ '/api/extensions/version': verData({ isUpToDate: false }) });
  const c = await u3.check();
  eq([c.status, c.latestVersion], ['available', ''], '读不到最新版本号（比如仓库是私有的）也照样提示有更新');
  const [f4, u4] = mk({ '/api/extensions/version': verData({ isUpToDate: false }) }, { fetchLatestVersion: false });
  await u4.check();
  eq(f4.calls.length, 1, '关掉以后不去访问 GitHub');
  const [, u5] = mk({ '/api/extensions/version': { json: { currentBranchName: '', currentCommitHash: '', isUpToDate: true, remoteUrl: '' } } });
  const d = await u5.check();
  ok(d.status === 'unknown' && d.ok && d.message.includes('手动'), '不是用 git 装的：说明没法自动更新');
  const [, u6] = mk({});
  const e = await u6.check();
  ok(!e.ok && e.status === 'unknown' && e.message.includes('0.4.0'), '网络不通：报失败，仍显示当前版本号');
});

await test('更新检查：直接更新、已是最新、没有权限', async () => {
  const mk = routes => upd.createUpdater({ fetchFn: fakeFetch(routes), extensionName: '/mvu-archive-kit', currentVersion: '0.4.0' });
  const a = await mk({ '/api/extensions/update': { json: { shortCommitHash: '1234567', isUpToDate: false } } }).update();
  ok(a.ok && a.updated && a.message.includes('1234567') && a.message.includes('刷新'), '更新成功，提示刷新');
  const b = await mk({ '/api/extensions/update': { json: { shortCommitHash: 'abcdef1', isUpToDate: true } } }).update();
  ok(b.ok && !b.updated, '本来就是最新');
  const c = await mk({ '/api/extensions/update': { status: 403, text: 'Forbidden' } }).update();
  ok(!c.ok && c.message.includes('管理员') && c.message.includes('扩展管理器'), '没有权限时说明原因和另一条路');
  let msg = '';
  try { upd.createUpdater({ fetchFn: async () => ({}) }); } catch (e) { msg = e.message; }
  ok(msg.includes('文件夹名'), '缺少扩展文件夹名时拒绝');
});

await test('更新检查：不知道装给了谁时两边都问；问通了才记住，联网失败一次不会一直走错路', async () => {
  // 假的酒馆：当前用户目录不存在（404）；所有用户那边按 plan 依次给结果（'fail' = 联网失败 500）
  const mkFetch = plan => {
    const calls = [];
    const fn = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : {};
      calls.push({ url, global: body.global });
      const reply = (status, json, text = '') => ({ ok: status < 400, status, json: async () => json, text: async () => text });
      if (!body.global) return reply(404, null, 'Directory does not exist at data\\default-user\\extensions\\mvu-archive-kit');
      if (url === '/api/extensions/update') return reply(200, { shortCommitHash: 'd12e248', isUpToDate: false });
      const step = plan.length > 1 ? plan.shift() : plan[0];
      return step === 'fail' ? reply(500, null, 'git fetch failed') : reply(200, verData({ isUpToDate: step === 'latest' }).json);
    };
    fn.calls = calls;
    return fn;
  };
  const f = mkFetch(['fail', 'available']);
  const u = upd.createAutoUpdater({ fetchFn: f, extensionName: '/mvu-archive-kit', currentVersion: '0.4.0', fetchLatestVersion: false });
  const a = await u.checkOnce();
  ok(!a.ok && a.message.includes('git fetch failed') && !a.message.includes('Directory does not exist') && u.resolved() === null,
    `第一次：当前用户 404、所有用户联网失败 → 报所有用户那边的错，不记住：${a.message}`);
  eq((await u.checkOnce()).message, a.message, '同一次页面加载里不重复问');
  const up0 = await u.update();
  ok(!up0.ok && up0.message.includes('重新检查'), '还没确定装在哪：不让更新，提示先重新检查');
  const b = await u.recheck();
  eq([b.status, u.resolved(), f.calls.filter(c => c.url === '/api/extensions/version').map(c => c.global)], ['available', true, [false, true, false, true]], '重新检查：两边重新问，这次所有用户那边问通了，记住，显示有新版本');
  const before = f.calls.length;
  await u.recheck();
  eq(f.calls.slice(before).map(c => c.global), [true], '记住以后：重新检查只问所有用户那边');
  const up = await u.update();
  ok(up.ok && up.updated && f.calls.at(-1).url === '/api/extensions/update' && f.calls.at(-1).global === true, '更新也走所有用户那边');

  // 装给当前用户的：第一问就通，不再问所有用户
  const f2 = fakeFetch({ '/api/extensions/version': verData() });
  const u2 = upd.createAutoUpdater({ fetchFn: f2, extensionName: '/mvu-archive-kit', currentVersion: '0.4.0' });
  eq([(await u2.checkOnce()).status, u2.resolved(), f2.calls.length], ['latest', false, 1], '当前用户那边问通：记住，只问一次');
  // 两边都联网失败（不是 404）：报当前用户那边的错
  const u3 = upd.createAutoUpdater({ fetchFn: fakeFetch({}), extensionName: '/mvu-archive-kit', currentVersion: '0.4.0' });
  const c = await u3.checkOnce();
  ok(!c.ok && c.message.includes('网络不通') && u3.resolved() === null, '两边都不通：报错、不记住');
  let msg = '';
  try { upd.createAutoUpdater({ fetchFn: async () => ({}) }); } catch (e) { msg = e.message; }
  ok(msg.includes('文件夹名'), '缺少扩展文件夹名时同样拒绝');
});

// ───────── 记事（摘要、总结、大总结）与「仅记录」预设 ─────────
await test('删掉的重复条目不会被当成「已存档的那个人」提出来', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', nameField: '名称', uidPrefix: 'char' }] }).config;
  const store = core.createStore();
  const before = { 角色: { char00001: { 名称: '老周', 好感: 5 }, char00002: { 名称: '老周', 好感: 0 }, char00003: { 名称: '过客' } } };
  const after = { 角色: { char00001: { 名称: '老周', 好感: 5 } } };
  core.onUpdateEnded({ store, config: legacy(config), before, after, floor: 1 });
  eq(Object.keys(store.objects.角色), ['char00002', 'char00003'], '被删的两条都先存了一份');
  eq(core.scanTriggers({ store, config, variables: after, text: '老周和过客' }).map(h => h.key), ['char00003'], '同名的正主还在变量里：删掉的那份重复条目不提；别的照常');
  eq(core.scanTriggers({ store, config, variables: { 角色: {} }, text: '老周' }).map(h => h.key), ['char00002'], '变量里没有同名的了，才会提');
});

await test('只留最新几条（keepLatest，给手写配置用）：超出的存档后移出，编号不重用', () => {
  const config = core.normalizeConfig({ mirror: false, collections: [{ id: '事件', path: '记录.事件', nameField: '名称', aliasField: '关键词', uidPrefix: 'evt', keepLatest: 2 }] }).config;
  eq(config.collections[0].keepLatest, 2, '配置里认 keepLatest');
  ok(core.normalizeConfig({ collections: [{ path: 'a', keepLatest: -1 }] }).errors.length === 1, '写成负数会被指出来');
  const h = fakeHost(config, { 记录: { 事件: {} } });
  const write = (floor, value) => {
    const cmd = [{ type: 'insert', args: ['["记录"]["事件"]', '"新#1"', JSON.stringify(value)], reason: 'json_patch' }];
    const r = h.turn(floor, cmd, s => { s.记录.事件[JSON.parse(cmd[0].args[1])] = JSON.parse(cmd[0].args[2]); });
    return [JSON.parse(cmd[0].args[1]), r];
  };
  eq(write(1, { 名称: '码头风波', 关键词: ['走私账本'], 结果: '和解' })[0], 'evt00001', '嵌在里层的集合也能自动编号');
  write(2, { 名称: '夜探商会', 关键词: ['密室'] });
  const [third, r3] = write(3, { 名称: '海上追击', 关键词: ['黑帆'] });
  eq([third, Object.keys(h.stat.记录.事件), r3.ended.evicted], ['evt00003', ['evt00002', 'evt00003'], 1], '第三条写进来，最早的一条移出变量');
  eq([core.getTimeline(h.saved, '事件', 'evt00001').map(s => s.reason), core.getArchived(h.saved, '事件', 'evt00001').data.结果], [['overflow'], '和解'], '移出前完整存档，原因记为超出保留数量');
  h.messages = ['账房里翻出了那本走私账本。'];
  ok(h.rt.onGenerate().text.includes('码头风波（evt00001）') && h.prompt.includes('和解'), '剧情提到关键词：存档的那条放回提示词');
  eq(write(4, { 名称: '归航' })[0], 'evt00004', '新编号接着排，不和存档里的撞');
  h.rt.onSwiped(3);
  ok(!h.saved.objects.事件 || !h.saved.objects.事件.evt00001, '换 swipe 回到第 3 层之前：那之后的存档记录一并丢掉');
});

await test('记事四件套：摘要、总结、大总结写完即收走，存档不限；按规则放进提示词；满 20 条要求合并', () => {
  const config = core.normalizeConfig(JSON.parse(oldPreset('仅记录').adapter)).config;
  eq([config.notes.mergeAt, config.notes.skipRecent, config.notes.showSummaries, config.notes.showDigests, config.notes.showEvents, config.notes.recallSummaries, config.notes.recallDigests], [20, 10, 10, 5, 5, 20, 10], '数量都是配置里的数字，可以改');
  ok(core.normalizeConfig({ collections: [], notes: { mergeAt: -1 } }).errors.length === 1 && core.normalizeConfig({ collections: [] }).config.notes === null, '写错会被指出来；没写 notes 的卡没有记事');
  const h = fakeHost(config, JSON.parse(oldPreset('仅记录').initVar));
  let floor = 0;
  /** 一轮：玩家发一条，模型回一条并写一条摘要 */
  const round = (text, extra) => {
    h.send(++floor);
    const cmds = [{ type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' }, ...((extra && extra.cmds) || [])];
    return h.turn(++floor, cmds, s => { s.记事.摘要.push(text); if (extra) extra.apply(s, cmds); });
  };
  const r1 = round('清晨，主角在码头遇见艾莉娅；她说“别相信穿灰衣的人”');
  eq([h.stat.记事.摘要, h.saved.notes.summaries.map(x => [x.floor, x.text.slice(0, 2)]), r1.ended.floor], [[], [[2, '清晨']], 2], '摘要写进来就被收进仓库，变量里的清空');
  for (let i = 2; i <= 10; i++) round(`第${i}轮的事`);
  eq(h.rt.onGenerate().notes.fixed.summaries, 0, '只有 10 条时：都还在聊天记录里，不放进提示词');
  for (let i = 11; i <= 19; i++) round(`第${i}轮的事`);
  let g = h.rt.onGenerate();
  eq([g.notes.fixed.summaries, g.notes.merge, g.notes.unmerged], [9, false, 19], '19 条：放第 1~9 条（跳过最近 10 条）；还不用合并');
  ok(g.text.startsWith('<记事>') && g.text.includes('别相信穿灰衣的人') && !g.text.includes('第10轮的事'), '放的是较早的那几条，原话照样带着');
  round('第20轮的事');
  g = h.rt.onGenerate();
  ok(g.text.includes('【本轮请写一条总结】') && g.text.includes('仅在更新变量时') && g.text.includes('不要在正文输出'), '合并提示只要求更新变量，正文不额外写总结');
  eq([g.notes.merge, g.notes.unmerged, (g.text.match(/未合并｜/g) || []).length, (g.text.match(/已合并｜/g) || []).length], [true, 20, 20, 0], '满 20 条：提示词里要求写总结，并把 20 条都标成未合并交给模型');

  // 模型这一轮写了总结（同时照常写一条摘要）
  const digest = { 名称: '初到港口', 时间范围: '第一天', 内容: '主角在港口站稳脚跟，和艾莉娅结成同盟。', 关键词: ['港口', '灰衣人'] };
  const r21 = round('第21轮的事', { cmds: [{ type: 'insert', args: ['["记事"]["总结"]', '"新#1"', JSON.stringify(digest)], reason: 'json_patch' }],
    apply: (s, cmds) => { s.记事.总结[JSON.parse(cmds[1].args[1])] = JSON.parse(cmds[1].args[2]); } });
  eq([Object.keys(h.stat.记事.总结), Object.keys(h.saved.objects.总结), core.getArchived(h.saved, '总结', 'sum00001').reason, r21.ended.evicted], [[], ['sum00001'], 'inbox', 1], '总结拿到编号，存进仓库，随即从变量里收走');
  g = h.rt.onGenerate();
  eq([g.notes.merge, g.notes.unmerged, g.notes.fixed.digests], [false, 1, 1], '合并过了：前 20 条算已合并，只剩这一轮新写的 1 条；总结固定放出来');
  ok(g.text.includes('初到港口（sum00001）｜第一天：主角在港口站稳脚跟'), '总结的样子');
  for (let i = 22; i <= 40; i++) round(`第${i}轮的事`);
  g = h.rt.onGenerate();
  eq([g.notes.merge, (g.text.match(/未合并｜/g) || []).length, (g.text.match(/已合并｜/g) || []).length, g.text.includes('上一条总结｜初到港口')], [true, 20, 10, true], '再满 20 条：材料是最新 30 条摘要（20 条未合并 + 10 条已合并的当衔接）+ 上一条总结');
  eq(h.saved.notes.summaries.length, 40, '存档里的摘要一条不少');

  // 回退：把最后几层删掉，摘要和「合并到哪」的记号跟着回去
  h.rt.onDeleted(43);
  eq([h.saved.notes.summaries.length, h.saved.notes.marks.length, Object.keys(h.saved.objects.总结)], [21, 1, ['sum00001']], '删到第 42 层（第 21 轮）：后面的摘要丢掉，总结还在');
  h.rt.onDeleted(41);
  eq([h.saved.notes.summaries.length, h.saved.notes.marks.length, !!(h.saved.objects.总结)], [20, 0, false], '再删一轮：那条总结和它的合并记号一起撤销');
  ok(h.rt.onGenerate().notes.merge, '于是又回到「该合并了」');
});

await test('记事四件套：未了结留在变量里靠开关离场；大总结固定放简版、提到名字放全文，起止点和关联对象由插件填', () => {
  const config = core.normalizeConfig(JSON.parse(oldPreset('简易').adapter)).config;
  const init = JSON.parse(oldPreset('简易').initVar);
  init.角色 = { char00001: { 名称: '艾莉娅', 别名: ['小艾'], 活跃: true }, char00002: { 名称: '灰衣人', 活跃: true } };
  const h = fakeHost(config, init);
  let floor = 0;
  const round = (cmds, apply) => { h.send(++floor); return h.turn(++floor, cmds, apply); };
  let said = '';
  const push = text => { said = text; return { type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' }; };
  // 第 1 轮：埋下一条未了结
  const open = { 名称: '账本的下落', 起因: '商会的走私账本失踪', 进度: '艾莉娅说在灰衣人手里', 关键点: '主角还没见过账本', 关键对象: ['char00002'], 活跃: true };
  const c1 = [{ type: 'insert', args: ['["记事"]["未了结"]', '"新#1"', JSON.stringify(open)], reason: 'json_patch' }, push('艾莉娅提到账本在灰衣人手里')];
  round(c1, s => { s.记事.未了结[JSON.parse(c1[0].args[1])] = JSON.parse(c1[0].args[2]); s.记事.摘要.push(said); });
  eq([Object.keys(h.stat.记事.未了结), h.saved.seen.未了结.open00001], [['open00001'], 2], '未了结拿到编号，留在变量里；记下它是第 2 层出现的');
  // 第 2、3 轮：事情在推进，更新指令动过灰衣人和艾莉娅
  const c2 = [{ type: 'set', args: ['["角色"]["char00002"]["位置"]', '"仓库"'], reason: 'json_patch' }, push('主角跟踪灰衣人到仓库')];
  round(c2, s => { s.角色.char00002.位置 = '仓库'; s.记事.摘要.push(said); });
  const c3 = [{ type: 'add', args: ['["角色"]["char00001"]["好感"]', '5'], reason: 'json_patch' }, push('艾莉娅帮主角引开守卫')];
  round(c3, s => { s.角色.char00001.好感 = 5; s.记事.摘要.push(said); });
  eq(h.saved.notes.summaries.map(x => x.uids), [['open00001'], ['char00002'], ['char00001']], '每条摘要自动贴上这一轮指令动过的对象的编号，不用模型写');
  // 第 4 轮：事情了结——未了结关掉，写大总结
  const ev = { 名称: '仓库夺账', 别称: ['账本案'], 时间范围: '第一天夜', 关键对象: ['char00002'], 来自: 'open00001', 起因: '走私账本失踪', 经过: '主角跟踪灰衣人，艾莉娅引开守卫', 结果: '账本到手，灰衣人逃走', 影响: '商会开始追查主角' };
  const c4 = [{ type: 'set', args: ['["记事"]["未了结"]["open00001"]["活跃"]', 'false'], reason: 'json_patch' },
    { type: 'insert', args: ['["记事"]["大总结"]', '"新#1"', JSON.stringify(ev)], reason: 'json_patch' }, push('账本到手')];
  round(c4, s => { s.记事.未了结.open00001.活跃 = false; s.记事.大总结[JSON.parse(c4[1].args[1])] = JSON.parse(c4[1].args[2]); s.记事.摘要.push(said); });
  const saved = core.getArchived(h.saved, '大总结', 'evt00001').data;
  eq([Object.keys(h.stat.记事.大总结), saved.起止, saved.关联对象], [[], [2, 8], []], '大总结收走存档；起点取自那条未了结出现的楼层；同期动过对象不构成关联');
  eq([core.getTimeline(h.saved, '大总结', 'evt00001').length, core.stateAt(h.saved.objects.大总结.evt00001).data.关联对象], [1, []], '插件补的字段写进了轨迹上的节点，不只是改了最新一份');
  ok('open00001' in h.stat.记事.未了结, '了结的未了结这一轮还看得到');
  h.send(++floor);
  eq([Object.keys(h.stat.记事.未了结), core.getArchived(h.saved, '未了结', 'open00001').reason], [[], 'absent'], '玩家发出下一条消息：它被移出变量，存档里留着');

  h.messages = ['今天风很大。'];
  let g = h.rt.onGenerate();
  ok(g.notes.fixed.events === 1 && g.text.includes('仓库夺账（evt00001）｜关键对象：灰衣人（char00002）｜起因：走私账本失踪｜结果：账本到手，灰衣人逃走｜影响：商会开始追查主角'), `固定放的是简版，编号带上名字：${g.text}`);
  ok(!g.text.includes('经过：') && !g.text.includes('关联对象'), '简版里没有经过和关联对象');
  h.messages = ['还记得那桩账本案吗？'];
  g = h.rt.onGenerate();
  ok(g.text.includes('又叫：账本案') && g.text.includes('经过：主角跟踪灰衣人') && !g.text.includes('关联对象：艾莉娅（char00001）'), '提到事件的别称：放出全文');

  // 固定只放最新 5 条；更早的按需：提到名字放全文，只提到关键对象放简版
  for (let i = 2; i <= 7; i++) {
    const e = { 名称: `第${i}件事`, 关键对象: [], 起因: '起', 结果: '果', 影响: '' };
    const c = [{ type: 'insert', args: ['["记事"]["大总结"]', '"新#1"', JSON.stringify(e)], reason: 'json_patch' }];
    round(c, s => { s.记事.大总结[JSON.parse(c[0].args[1])] = JSON.parse(c[0].args[2]); });
  }
  h.messages = ['今天风很大。'];
  g = h.rt.onGenerate();
  eq([g.notes.fixed.events, g.notes.recalled.events, g.text.includes('仓库夺账')], [5, 0, false], '有 7 条时固定放最新 5 条；没提到的旧事不放');
  h.messages = ['灰衣人又出现了。'];
  g = h.rt.onGenerate();
  ok(g.notes.recalled.events === 1 && g.text.includes('【和眼下有关的旧记录】') && g.text.includes('仓库夺账（evt00001）｜关键对象') && !g.text.includes('经过：主角跟踪'), '提到旧事的关键对象：调出它的简版');
  ok(!g.text.includes('主角跟踪灰衣人到仓库'), '相关的摘要还在最近 10 条以内（聊天记录里看得到）：不重复调出');
  h.config = { ...config, notes: { ...config.notes, skipRecent: 1, showSummaries: 0 } };
  g = h.rt.onGenerate();
  ok(g.notes.recalled.summaries === 1 && g.text.includes('主角跟踪灰衣人到仓库') && !g.text.includes('第 2 层｜艾莉娅提到账本在灰衣人手里') && !g.text.includes('艾莉娅帮主角引开守卫'), '摘要已经排到固定部分之前时：调出和这个对象有关的——只取贴着它编号的那条，其他编号优先于文字匹配');
  h.config = config;
  h.messages = ['说起仓库夺账那一晚。'];
  ok(h.rt.onGenerate().text.includes('经过：主角跟踪灰衣人'), '提到旧事的名字：调出全文');
  eq(h.rt.notes(), { summaries: 4, unmerged: 4, digests: 0, events: 7, open: 0 }, '控制台用的数量');
});

await test('隐藏楼层：拦截器只留最近几层；记事按实际发送的楼层跳摘要，别的脚本隐藏的那一段也补上（§9.21、§9.22 问题一）', () => {
  // 留哪几条
  const f = n => Array.from({ length: n }, (_, i) => i);
  eq(core.hideKeep(f(15), { enabled: true, keep: 10, keepGreeting: false }), f(15).slice(5), '留最后 10 条');
  eq(core.hideKeep(f(15), { enabled: true, keep: 10, keepGreeting: true }), [0, ...f(15).slice(5)], '开场白另外留着，不占名额');
  eq([core.hideKeep(f(15), { enabled: false, keep: 10 }), core.hideKeep(f(8), { enabled: true, keep: 10 })], [f(15), f(8)], '没开、或者本来就不到 10 条：全留');
  eq(core.normalizeConfig({ collections: [] }).config.hide, { enabled: false, keep: 10, keepGreeting: false }, '默认关、10 层、不另留开场白');
  eq([core.normalizeConfig({ collections: [], hide: { keep: 0 } }).errors.length, core.normalizeConfig({ collections: [], hide: 'x' }).errors.length], [1, 1], '至少发 1 层；写错会被指出来');

  // 聊 40 轮：第 2、4、……、80 层各有一条摘要
  const adapter = JSON.parse(oldPreset('仅记录').adapter);
  const on = core.normalizeConfig({ ...adapter, hide: { enabled: true, keep: 10 } }).config;
  const h = fakeHost(on, JSON.parse(oldPreset('仅记录').initVar));
  let floor = 0;
  for (let i = 1; i <= 40; i++) {
    h.send(++floor);
    const text = `第${i}轮的事`;
    h.turn(++floor, [{ type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' }], s => { s.记事.摘要.push(text); });
  }
  const early = t => { const m = /【较早的摘要】[^\n]*\n((?:第 \d+ 层｜[^\n]*\n?)*)/.exec(t || ''); return m ? [...m[1].matchAll(/第 (\d+) 层/g)].map(x => Number(x[1])) : []; };
  const evens = (a, b) => Array.from({ length: (b - a) / 2 + 1 }, (_, i) => a + i * 2);
  const msg = n => ({ floor: n, mes: `消息${n}` });
  const at = m => m.floor;

  // 本插件的隐藏楼层：81 条只留最后 10 条（第 71~80 层）
  let chat = f(81).map(msg);
  const first = chat[80];
  let r = h.rt.onIntercept(chat, 'normal', at);
  eq([chat.length, chat[0].floor, chat[9] === first, r.dropped, r.sent], [10, 71, true, 71, f(81).slice(71)], '数组里只剩第 71~80 层，消息对象还是原来那个，只删了数组的项');
  eq(early(h.prompt), evens(52, 70), '固定放的摘要紧接着发送范围：第 52~70 层（原来按「跳过最近 10 条」会放第 42~60 层，第 62~70 层哪儿都不在）');
  eq(h.rt.status().sent, { floors: f(81).slice(71), dropped: 71, hide: true }, '控制台能看到这次发了哪些楼层、截掉几层');

  // 生成前那几次计算：按「没被隐藏的楼层 + 隐藏设置」推算，结果和拦截器一致
  h.host.getVisibleFloors = () => f(81);
  eq(early(h.rt.onGenerate().text), evens(52, 70), '生成前推算的发送范围和拦截器截完的一样');

  // 开场白一直保留
  h.config = core.normalizeConfig({ ...adapter, hide: { enabled: true, keep: 10, keepGreeting: true } }).config;
  chat = f(81).map(msg);
  h.rt.onIntercept(chat, 'normal', at);
  eq(chat.map(at), [0, ...f(81).slice(71)], '开场白留着，再加最近 10 层');

  // 插件的隐藏楼层关着，用户另装的脚本把第 61~70 层标成了隐藏（酒馆给的数组里本来就没有它们）
  h.config = core.normalizeConfig(adapter).config;
  chat = f(81).filter(n => n <= 60 || n > 70).map(msg);
  r = h.rt.onIntercept(chat, 'normal', at);
  eq([r.dropped, chat.length], [0, 71], '关着时一层不删');
  eq(early(h.prompt), evens(62, 70), '被别的脚本隐藏的第 62~70 层的摘要补进来；还在发送范围里的第 2~60 层不重复放');

  // 后台请求不动；认不出的消息按位置算，不进发送范围
  h.config = on;
  chat = f(81).map(msg);
  eq([h.rt.onIntercept(chat, 'quiet', at), chat.length], [null, 81], '别的扩展在后台发的请求（quiet）不截');
  chat = f(12).map(msg);
  r = h.rt.onIntercept(chat, 'normal', m => (m.floor < 11 ? m.floor : 'x'));
  eq([chat.length, r.sent], [10, f(11).slice(2)], '认不出楼层号的那条照样按位置留，只是不算进发送范围');
  h.config = null;
  chat = f(81).map(msg);
  eq([h.rt.onIntercept(chat, 'normal', at), chat.length], [null, 81], '自动存档关着时完全不碰');

  // 额外模型那次请求（已知问题 6）：只带最近 2 层，<记事> 要按这 2 层重算
  h.config = on;
  h.host.getVisibleFloors = () => f(81);
  h.host.getMessages = () => ['继续。'];
  h.rt.onIntercept(f(81).map(msg), 'normal', at); // 主请求：隐藏楼层开着，发第 71~80 层，<记事> 里的摘要止于第 70 层
  const mainNotes = h.prompt;
  eq(early(mainNotes), evens(52, 70), '（对照）主请求的 <记事> 止于第 70 层');
  const req = [{ role: 'system', content: `规则\n${mainNotes}\n其他` }, { role: 'user', content: [{ type: 'text', text: `前\n${mainNotes}\n后` }] }, { role: 'user', content: '没有记事的一条' }];
  const x = h.rt.onExtraRequest(req, 2);
  eq([x.replaced, x.sent], [2, [79, 80]], '额外模型带最近 2 层（第 79、80 层）：请求里两处 <记事> 都换了');
  eq(early(req[0].content), evens(60, 78), '换完之后固定放的摘要止于第 78 层：第 72~78 层这段额外模型原来两头看不到的摘要补上了');
  ok(req[0].content.startsWith('规则\n') && req[0].content.endsWith('\n其他') && req[1].content[0].text.startsWith('前\n') && req[2].content === '没有记事的一条', '只换 <记事> 那一段，前后文字和别的消息不动');
  eq(h.prompt, mainNotes, '主请求用的提示词（扩展提示词）不被改');
  eq([h.rt.onExtraRequest(req, 0), h.rt.onExtraRequest(req, 'x'), h.rt.onExtraRequest(null, 2)], [null, null, null], '层数不对、请求不对：什么都不做');
  h.config = null;
  eq(h.rt.onExtraRequest([{ role: 'system', content: '<记事>\nx\n</记事>' }], 2), null, '自动存档关着时不碰');
  const own = x => `<记事>\n下面是插件整理的剧情记录，只用来保持前后一致，不要复述。\n${x}\n</记事>`;
  const dollar = [{ role: 'system', content: own('旧') }];
  rt.swapNotesBlock(dollar, own('价钱 $& 和 $1'));
  eq(dollar[0].content, own('价钱 $& 和 $1'), '记事里有 $ 也原样放进去');
  const rule = '以 <记事>、<存档资料> 为准。\n中间的规则\n';
  const mixed = [{ role: 'system', content: `${rule}${own('旧')}\n后面的规则 </记事> 字样` }];
  rt.swapNotesBlock(mixed, own('新'));
  eq(mixed[0].content, `${rule}${own('新')}\n后面的规则 </记事> 字样`, '预设规则里字面写到 <记事>、</记事> 的地方不动，只换插件自己放的那一段');
  eq([rt.swapNotesBlock([{ role: 'system', content: `a${own('b')}c` }], '')], [1], '新记事是空的就把旧的去掉');
});

await test('记事：删了中间楼层的摘要在提示词里标「楼层已删除」', () => {
  const store = core.createStore();
  store.notes = { summaries: [{ id: 'f00001', floor: 1, text: '第一条', uids: [] }, { id: 'f00002', floor: 1, text: '被删楼层的摘要', uids: [], gone: true }, { id: 'f00003', floor: 2, text: '第三条', uids: [] }], marks: [], offset: 1 };
  const config = core.normalizeConfig(JSON.parse(oldPreset('仅记录').adapter)).config;
  const out = notesMod.buildNotesBlock({ store, config, text: '', sent: [] });
  ok(out.text.includes('第 1 层附近（楼层已删除）｜被删楼层的摘要'), '被删楼层的摘要标明，不和真正的第 1 层混在一起');
  ok(out.text.includes('第 1 层｜第一条') && out.text.includes('第 2 层｜第三条'), '没被删的照旧');

});

await test('记事：旧摘要按来源轮流挑——对象、大总结、总结各成一队，先挑涉及更多被提到对象的（贴着编号或文字里写到名字都算）；常驻对象不单独成队（§9.22 问题二）', () => {
  const config = core.normalizeConfig(JSON.parse(oldPreset('简易').adapter)).config;
  const init = JSON.parse(oldPreset('简易').initVar);
  init.角色 = { char00001: { 名称: '艾莉娅', 活跃: true }, char00002: { 名称: '灰衣人', 活跃: true }, char00003: { 名称: '老周', 活跃: true } };
  const h = fakeHost(config, init);
  let floor = 0;
  const touch = uid => ({ type: 'set', args: [`["角色"]["${uid}"]["位置"]`, '"别处"'], reason: 'json_patch' });
  const moved = (s, ...uids) => { for (const u of uids) if (s.角色[u]) s.角色[u].位置 = `别处${floor}`; };
  /** 一轮：玩家发一条，模型回一条（第 2i 层），执行 cmds 并写一条摘要 */
  const round = (text, cmds, apply) => {
    h.send(++floor);
    const all = [...cmds, { type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' }];
    return h.turn(++floor, all, s => { apply(s, all); s.记事.摘要.push(text); });
  };
  const open = { 名称: '账本的下落', 起因: '走私账本失踪', 进度: '在灰衣人手里', 关键点: '没人见过账本', 关键对象: ['char00002'], 活跃: true };
  round('灰衣人在码头对了一句暗语：潮落三更', [touch('char00002'), { type: 'insert', args: ['["记事"]["未了结"]', '"新#1"', JSON.stringify(open)], reason: 'json_patch' }],
    (s, c) => { moved(s, 'char00002'); s.记事.未了结[JSON.parse(c[1].args[1])] = JSON.parse(c[1].args[2]); });
  round('老周收了主角两文钱的过路费', [touch('char00003')], s => moved(s, 'char00003'));
  round('艾莉娅在巷口撞见灰衣人', [touch('char00002'), touch('char00001')], s => moved(s, 'char00002', 'char00001'));
  round('灰衣人离开码头，不知去向', [{ type: 'set', args: ['["角色"]["char00002"]["活跃"]', 'false'], reason: 'json_patch' }], s => { s.角色.char00002.活跃 = false; });
  round('账房先生说封皮被人换过', [{ type: 'set', args: ['["记事"]["未了结"]["open00001"]["进度"]', '"有眉目了"'], reason: 'json_patch' }, touch('char00001')],
    s => { s.记事.未了结.open00001.进度 = '有眉目了'; moved(s, 'char00001'); });
  const ev = { 名称: '码头账本案', 关键对象: ['char00001'], 来自: 'open00001', 起因: '账本失踪', 经过: '一路追查', 结果: '在灯塔下找到', 影响: '' };
  round('账本在灯塔下找到', [{ type: 'set', args: ['["记事"]["未了结"]["open00001"]["活跃"]', 'false'], reason: 'json_patch' }, { type: 'insert', args: ['["记事"]["大总结"]', '"新#1"', JSON.stringify(ev)], reason: 'json_patch' }],
    (s, c) => { s.记事.未了结.open00001.活跃 = false; s.记事.大总结[JSON.parse(c[1].args[1])] = JSON.parse(c[1].args[2]); });
  const digest = { 名称: '码头风云', 时间范围: '第一月', 内容: '主角在码头站稳脚跟。', 关键词: ['黑帆', '账本'] };
  for (let i = 7; i <= 45; i++) {
    if (i === 8 || i === 9) round(`老周第${i}轮来送信`, [touch('char00003'), touch('char00001')], s => moved(s, 'char00003', 'char00001'));
    else if (i === 10 || i === 24) round(`艾莉娅第${i}轮：远处有一艘黑帆船`, [touch('char00001')], s => moved(s, 'char00001'));
    else if (i === 20) round('艾莉娅说那个灰衣人左手少一根指头', [touch('char00001')], s => moved(s, 'char00001')); // 只是说起他，变量没动他：编号不会贴上
    else if (i === 21) round('艾莉娅第21轮的事', [touch('char00001'), { type: 'insert', args: ['["记事"]["总结"]', '"新#1"', JSON.stringify(digest)], reason: 'json_patch' }],
      (s, c) => { moved(s, 'char00001'); s.记事.总结[JSON.parse(c[1].args[1])] = JSON.parse(c[1].args[2]); });
    else round(`艾莉娅第${i}轮的事`, [touch('char00001')], s => moved(s, 'char00001'));
  }
  const sums = h.saved.notes.summaries;
  const tags = uid => sums.filter(s => s.uids.includes(uid)).map(s => s.floor);
  eq([sums.length, tags('char00002'), tags('char00003'), tags('open00001'), tags('char00001').length, h.saved.notes.marks, core.getArchived(h.saved, '角色', 'char00002').reason],
    [45, [2, 6, 8], [4, 16, 18], [2, 10, 12], 41, [{ floor: 42, count: 20, key:"sum00001", ids:sums.slice(0,20).map(s=>s.id) }], 'absent'],
    '45 条摘要：贴着灰衣人编号的 3 条（他早就离场存档）、老周 3 条、那条未了结 3 条；常驻的艾莉娅贴在 41 条上；总结由前 20 条合并');
  eq(sums.find(s => s.floor === 40).uids, ['char00001'], '第 40 层那条写到了灰衣人，但这一轮没动他的变量，编号只贴了艾莉娅');
  const old = t => (/【和眼下有关的旧记录】\n([\s\S]*?)(?:\n【|\n<\/记事>)/.exec(t || '') || ['', ''])[1].split('\n').filter(l => /^第 \d+ 层｜/.test(l));
  const ask = (messages, n) => { h.config = n !== undefined ? { ...config, notes: { ...config.notes, recallSummaries: n } } : config; h.messages = messages; return old(h.rt.onGenerate().text); };
  eq(config.notes.recallSummaries, 20, '上限默认 20 条');

  // 常驻对象不单独成队
  eq(ask(['艾莉娅今天心情不错。']), [], '只提到常驻的艾莉娅：不额外调旧摘要（原来每轮固定带出她最新的 10 条）');
  // 配角的摘要不再被挤掉；同时贴着更多被提到编号的先挑
  eq(ask(['艾莉娅忽然问起当年码头上那个灰衣人。']), ['第 2 层｜灰衣人在码头对了一句暗语：潮落三更', '第 6 层｜艾莉娅在巷口撞见灰衣人', '第 8 层｜灰衣人离开码头，不知去向'],
    '同时提到艾莉娅和灰衣人：灰衣人的都调出来（按楼层从早到晚放），第 40 层只贴了其他编号，不认领；艾莉娅自己的那几十条不进来');
  eq(ask(['艾莉娅忽然问起当年码头上那个灰衣人。'], 2), ['第 6 层｜艾莉娅在巷口撞见灰衣人', '第 8 层｜灰衣人离开码头，不知去向'], '名额只有 2 个：不因正文提及串档');
  // 几个对象轮流挑，谁先挑
  eq(ask(['老周说起那个灰衣人。'], 2), ['第 8 层｜灰衣人离开码头，不知去向', '第 18 层｜老周第9轮来送信'], '两个对象两个名额：一人一条，各拿自己最新的');
  eq(ask(['老周说起那个灰衣人。'], 1), ['第 8 层｜灰衣人离开码头，不知去向'], '同在最后一条消息里：已经存档的灰衣人先挑');
  eq(ask(['那个灰衣人后来怎样了？', '老周笑了笑，没有回答。'], 1), ['第 18 层｜老周第9轮来送信'], '最后一条消息里提到的老周先挑（灰衣人是前一条消息提到的）');
  // 提到大总结的名字：这件事一步步推进的那几轮
  eq(ask(['还记得码头账本案吗？']), ['第 2 层｜灰衣人在码头对了一句暗语：潮落三更', '第 10 层｜账房先生说封皮被人换过', '第 12 层｜账本在灯塔下找到'],
    '提到大总结的名字：调出贴着它「来自」的那条未了结编号的摘要，文字里没写「账本」的两条也在');
  // 关键词命中总结：合并成它的那批摘要里含这个词的
  eq(ask(['那艘黑帆船后来去了哪里？']), ['第 20 层｜艾莉娅第10轮：远处有一艘黑帆船'], '关键词「黑帆」命中总结：只调它那 20 条里写到黑帆的；第 48 层那条也写了黑帆，但不是合并成这条总结的，不调');
  eq(ask(['今天风很大。']), [], '什么都没提到：不调');
  eq(ask(['今天风很大。\n<UpdateVariable>\n<JSONPatch>\n[{"op":"replace","path":"/记事/摘要/-","value":"灰衣人和老周都没来，远处有黑帆"}]\n</JSONPatch>\n</UpdateVariable>']), [],
    '名字和关键词只写在变量更新块里：不算提到，不调（§9.24 第二条）');
  eq(ask(['艾莉娅忽然问起当年码头上那个灰衣人。'], 0), [], '上限填 0：不调旧摘要');
  // 大总结简版也跟着「常驻对象不单独触发」：码头账本案的关键对象是常驻的艾莉娅，只提到她时不调简版；提到事件名字照样放全文
  h.config = { ...config, notes: { ...config.notes, showEvents: 0 } };
  h.messages = ['艾莉娅今天心情不错。'];
  ok(!h.rt.onGenerate().text.includes('码头账本案'), '只提到常驻的艾莉娅：不调以她为关键对象的大总结简版');
  h.messages = ['还记得码头账本案吗？'];
  ok(h.rt.onGenerate().text.includes('码头账本案（evt00001）｜'), '提到事件名字：照样调出');
  h.config = config;

  // 演变史（§9.28.4）：用这段聊天拼灰衣人、艾莉娅的经历
  const ev2 = evolve.buildEvolution({ store: h.saved, config, key: 'char00002' });
  eq([ev2.collection, ev2.name, ev2.summaries.map(s => s.floor), ev2.events.map(e => e.key), ev2.digests.length, ev2.latest.reason],
    ['角色', '灰衣人', [2, 6, 8], ['evt00001'], 1, 'absent'],
    '灰衣人：贴着编号的 3 条，排除第 40 层；他在码头账本案的关联对象里；那条总结合并的摘要里有他；最新存档是离场');
  ok(ev2.changes.some(c => /位置 .+→别处/.test(c.text)) && ev2.changes[ev2.changes.length - 1].text.includes('离场'), '变量变化每个节点一句话：「位置 甲→乙」，最后一条是离场');
  const ev2s = evolve.buildEvolution({ store: h.saved, config, key: 'char00002', limit: 2 });
  eq([ev2s.summaries.map(s => s.floor), ev2s.summariesTotal, ev2s.summariesCovered], [[2, 6], 3, 1], '超过上限：都已被总结合并，名额给登场那几层（最早的），没放的记着已由总结代替');
  const ev1 = evolve.buildEvolution({ store: h.saved, config, key: 'char00001' });
  const sumFloors = ev1.summaries.map(s => s.floor);
  eq([ev1.summaries.length, sumFloors[sumFloors.length - 1], ev1.summariesTotal > 30], [30, 90, true], '常驻的艾莉娅超过 30 条：放满 30 条，没合并的（最新到第 90 层）全在');
  ok(sumFloors.every((f, i) => !i || f > sumFloors[i - 1]) && sumFloors[0] < 42, '剩下的名额给登场那几层；按楼层从早到晚');
  eq(evolve.buildEvolution({ store: h.saved, config, key: 'char09999' }), null, '仓库里没有：null');
  eq(evolve.evolveKeysIn('【演变史:char00002】和【演变史：char00001 艾莉娅】还有【演变史：char00002 灰衣人】'), ['char00002', 'char00001'], '半角冒号也认，去重');
  eq(evolve.evolveTrigger('char00002', '灰衣人'), '【演变史：char00002 灰衣人】', '按钮写进输入框的样子');
  h.user = true;
  h.messages = ['老周笑了笑。', '【演变史：char00002 灰衣人】他后来去了哪？'];
  const withEvo = h.rt.onGenerate().text;
  ok(withEvo.includes('<演变史>') && withEvo.includes('【灰衣人（char00002）】') && !withEvo.split('<演变史>')[1].includes('第 40 层｜艾莉娅说那个灰衣人左手少一根指头') && withEvo.indexOf('<演变史>') > withEvo.indexOf('</记事>'),
    '玩家刚发的消息里有触发词：这一轮放进 <演变史>，接在记事后面');
  h.messages = ['【演变史：char00002 灰衣人】他后来去了哪？', '模型的回复。'];
  h.user = false;
  ok(!String(h.rt.onGenerate().text).includes('<演变史>'), '触发词只在前一条消息里、最后一层是模型的回复：不放（只认玩家这一轮刚发的）');
  h.user = true;
  h.messages = ['【演变史：char09999 没这个人】'];
  h.rt.onGenerate();
  ok(h.logs.some(l => l.startsWith('warn:演变史：存档里没有 char09999')), '存档里没有的编号：提醒');
  h.user = false;
});

await test('认出原生卡的记事字段：按名字猜是摘要、总结、大总结还是未了结，列出世界书里提到它的条目（§9.28.5 第 4 步）', () => {
  const stat = {
    世界: { 时间: '第一天', 大事记: { e1: { 名称: '开战' } }, 近期事件: ['昨天下雨'] },
    剧情: { 剧情总结: '一段文字', 伏笔: ['钥匙的来历'] },
    主角: { 名字: '甲', 状态: '健康' },
    角色: { char00001: { 名字: '乙', 记录: '不该被当成记事' } },
    记事: { 摘要: [], 未了结: {} },
    event_log: [], $meta: { 摘要: [] }, catalog: {},
  };
  const entries = [
    { id: 1, comment: '变量更新规则', content: '每轮在 世界.近期事件 末尾追加一条；结束时更新大事记。', enabled: true },
    { id: 2, comment: '总结规则', content: '剧情总结 写一段。', enabled: false },
    { id: 3, comment: '插件自己的', content: '摘要', extensions: { [kit.ENTRY_MARK]: 'x' } },
  ];
  const got = kit.guessNoteFields(stat, entries);
  eq(got.map(f => [f.path, f.kind, f.shape]), [
    ['世界.大事记', 'event', 'records'], ['世界.近期事件', 'summary', 'list'],
    ['剧情.剧情总结', 'digest', 'text'], ['剧情.伏笔', 'open', 'list'],
    ['记事.摘要', 'summary', 'list'], ['记事.未了结', 'open', 'object'], ['event_log', 'summary', 'list'],
  ], '顶层下面一层都找；「记事」这类容器往里找；某个对象自己的字段（角色.char00001.记录）不算；$ 开头的不看；catalog 里的 log 不算；「近期事件」「event_log」算摘要');
  eq(got.find(f => f.path === '世界.近期事件').mentionedIn, [{ ref: 'id:1', name: '变量更新规则', enabled: true }], '列出提到这个字段名的世界书条目');
  eq(got.find(f => f.path === '剧情.剧情总结').mentionedIn.map(e => [e.name, e.enabled]), [['总结规则', false]], '停用的条目也列，标出来');
  eq(got.find(f => f.path === '记事.摘要').mentionedIn, [], '本插件自己加的条目不算');
  eq(kit.guessNoteFields(null), [], '没有变量：空');
});

await test('记事：大总结单独一轮——未了结了结后插件单独调用一次模型写、记在了结那一层；失败重试、试满放弃；撤销了不记；并入的、同轮写了的不要（§9.28.10）', async () => {
  const config = core.normalizeConfig(JSON.parse(oldPreset('简易').adapter)).config;
  const init = JSON.parse(oldPreset('简易').initVar);
  init.角色 = { char00001: { 名称: '艾莉娅', 活跃: true } };
  const h = fakeHost(config, init);
  const texts = [];
  h.host.getFloorText = f => texts[f] || '';
  let floor = 0;
  const say = text => ({ type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' });
  const set = (path, v) => ({ type: 'set', args: [path, JSON.stringify(v)], reason: 'json_patch' });
  const round = (text, cmds = [], apply = () => {}) => {
    h.send(++floor);
    texts[++floor] = `${text}。<UpdateVariable>指令</UpdateVariable>`;
    return h.turn(floor, [...cmds, say(text)], s => { apply(s); s.记事.摘要.push(text); });
  };
  const open = (key, name, keys = []) => s => { s.记事.未了结[key] = { 名称: name, 起因: '起因', 进度: '刚开头', 关键点: '没人知道', 关键对象: keys, 活跃: true }; };
  const close = (key, progress) => s => { s.记事.未了结[key].活跃 = false; s.记事.未了结[key].进度 = progress; };
  const prompt = () => { h.user = true; h.messages = ['继续']; const t = String(h.rt.onGenerate().text || ''); h.user = false; return t; };
  const flush = () => new Promise(r => setTimeout(r, 0));
  const reply = { 名称: '码头账本案', 别称: ['账本风波'], 时间范围: '三天里', 关键对象: ['char00001', 'xyz00009'], 起因: 'a', 经过: 'b', 结果: 'c', 影响: 'd', 多余: 'x' };
  const asks = [];

  // 外壳没给发请求的办法：只记下等着写
  round('灰衣人带走了账本', [{ type: 'insert', args: ['["记事"]["未了结"]', '"open00001"', '{}'], reason: 'json_patch' }], open('open00001', '账本的下落', ['char00001']));
  round('艾莉娅在码头打听灰衣人');
  round('账本在灯塔下找到了', [set('["记事"]["未了结"]["open00001"]["活跃"]', false)], close('open00001', '在灯塔下找到'));
  eq(h.saved.notes.pending, [{ open: 'open00001', name: '账本的下落', from: 2, to: 6, tries: 0 }], '第 6 层把未了结改成了结：记下要写大总结，范围从它第一次出现的第 2 层到第 6 层');
  ok(h.logs.some(l => l.includes('未了结 账本的下落（open00001） 了结了，接下来单独调用一次模型写大总结')), '日志写明');
  ok(!prompt().includes('大总结】未了结'), '<记事> 里不再要正文模型写大总结');

  h.host.generateRaw = async ask => { asks.push(ask); return `好的：\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\``; };
  const w1 = await h.rt.writeEvents();
  eq(w1, { written: [{ key: 'evt00001', name: '码头账本案', open: 'open00001' }], failed: [] }, '单独发一次请求，写好了：编号 evt00001');
  const a = asks[0];
  ok(a.system.includes('只输出一个 JSON 对象') && a.system.includes('不要写楼层号') && a.system.includes('"关键对象"') && !a.system.includes('"来自"'), '请求的要求：只回 JSON；时间范围写剧情时间、不写楼层；来自不让模型写');
  ok(a.prompt.includes('【这件事】未了结「账本的下落」（open00001）从第 2 层开始，在第 6 层了结。') && a.prompt.includes('在灯塔下找到')
    && /【材料·摘要】（第 2–6 层，共 2 条）\n第 2 层｜灰衣人带走了账本\n第 6 层｜账本在灯塔下找到了/.test(a.prompt), '材料：这件事、未了结最后的样子、只给明确关联的摘要');
  ok(a.prompt.includes('【了结那一层的正文】\n账本在灯塔下找到了。') && !a.prompt.includes('UpdateVariable'), '带上了结那一层的正文，去掉变量更新块');
  ok(a.prompt.includes('【对象表】') && a.prompt.includes('艾莉娅（char00001）'), '对象表：编号带名字');
  const snap = core.getTimeline(h.saved, '大总结', 'evt00001');
  eq(snap.map(x => [x.floor, x.reason]), [[6, 'inbox']], '记在了结的那一层（第 6 层），不在变量里');
  const got = core.getArchived(h.saved, '大总结', 'evt00001').data;
  eq([got.来自, got.起止, got.关键对象, got.别称, got.多余], ['open00001', [2, 6], ['char00001'], ['账本风波'], undefined], '来自由插件填；起止到了结那一层；关键对象只留存档里有的编号；模板外的字段不要');
  eq(h.saved.notes.pending, [], '写好了：不用再等');
  ok(h.logs.some(l => l.includes('大总结写好了：码头账本案（evt00001，来自 open00001）')), '日志写明');
  eq(h.stat.记事.大总结, {}, '变量里的大总结一栏没动');
  ok(prompt().includes('码头账本案（evt00001）'), '下一轮 <记事> 的【大总结】里有它');

  // 老规则的卡：模型照旧当轮写大总结——编号接着往后排；同一轮写了就不单独写
  round('又冒出一条重复的', [], s => { open('open00002', '账本下落之二')(s); open('open00003', '灯塔守夜人')(s); });
  round('两条说的是一件事', [], close('open00002', '并入 open00001'));
  eq(h.saved.notes.pending, [], '进度写「并入 open00001」的：不要大总结');
  const ev3 = { 名称: '守夜人之谜', 别称: [], 时间范围: '', 关键对象: [], 来自: 'open00003', 起因: 'a', 经过: 'b', 结果: 'c', 影响: '' };
  const r3 = round('守夜人的秘密揭开了', [{ type: 'insert', args: ['["记事"]["大总结"]', '"新#1"', JSON.stringify(ev3)], reason: 'json_patch' }], s => { close('open00003', '揭开了')(s); s.记事.大总结.evt00002 = clone(ev3); });
  eq(h.saved.notes.pending, [], '同一轮已经写了「来自」它的大总结：不要');
  ok(h.logs.some(l => l.includes('新#1 → evt00002')), '模型自己写的大总结，编号接在插件写的 evt00001 后面');
  ok(r3.ended, '这一轮照常处理');

  // 失败：回的不是 JSON、请求出错，各记一次；试满 eventAsk（3）次放弃
  delete h.host.generateRaw;
  round('新的谜团', [], open('open00004', '沉船'));
  round('沉船的事有了结果', [], close('open00004', '找到了沉船'));
  let n = 0;
  h.host.generateRaw = async () => { n++; if (n === 2) throw new Error('连接断了'); return '我觉得这件事很重要。'; };
  eq((await h.rt.writeEvents()).failed, [{ open: 'open00004', dropped: false }], '回的不是 JSON：没写成');
  eq(h.saved.notes.pending.map(p => p.tries), [1], '记一次');
  ok(h.logs.some(l => l.startsWith('warn:') && l.includes('沉船（open00004）的大总结没写成（回的不是大总结的 JSON），下一次变量更新后再试')), '日志写明');
  await h.rt.writeEvents();
  ok(h.logs.some(l => l.includes('没写成（连接断了）')), '请求出错也算一次');
  round('闲聊');
  await flush();
  eq(h.saved.notes.pending, [], '变量更新结束时自动再试；第三次还没写成：不再写');
  ok(h.logs.some(l => l.includes('试了 3 次，不再写')), '日志写明');
  eq(n, 3, '一共发了 3 次');

  // 变量更新结束时自动发；同时只跑一份
  round('又一个谜', [], open('open00005', '信鸽'));
  let release;
  const gate = new Promise(r => { release = r; });
  asks.length = 0;
  h.host.generateRaw = async ask => { asks.push(ask); await gate; return JSON.stringify({ ...reply, 名称: '信鸽送信' }); };
  round('信鸽的事了结', [], close('open00005', '信送到了'));
  await flush();
  eq(asks.length, 1, '这一层处理完就发了请求');
  eq(await h.rt.writeEvents(), { written: [], failed: [] }, '还在跑：不再发第二份');
  release();
  await flush(); await flush();
  ok(core.getArchived(h.saved, '大总结', 'evt00003') && core.getArchived(h.saved, '大总结', 'evt00003').data.名称 === '信鸽送信', '自动发的写好了');

  // 请求期间这件事被撤销了（换 swipe 重来了结那一层）：不记
  round('第三个谜', [], open('open00006', '暗号'));
  delete h.host.generateRaw;
  round('暗号解开了', [], close('open00006', '解开了'));
  const at = floor;
  h.host.generateRaw = async () => { h.rt.onSwiped(at); return JSON.stringify({ ...reply, 名称: '暗号' }); };
  eq(await h.rt.writeEvents(), { written: [], failed: [] }, '撤销了：不记，也不算失败');
  ok(!Object.values(h.saved.objects.大总结 || {}).some(e => e.name === '暗号'), '仓库里没有它');
  ok(h.logs.some(l => l.includes('这件事已经撤销了，不记')), '日志写明');

  // eventAsk 填 0：不单独写
  h.config = { ...config, notes: { ...config.notes, eventAsk: 0 } };
  round('最后一个谜', [], open('open00007', '钥匙'));
  round('钥匙找到了', [], close('open00007', '找到了'));
  eq(h.saved.notes.pending, [], 'eventAsk 为 0：不记、不写');
});

await test('记事：单独写大总结的几个零件——读回复、发编号、试满放弃', () => {
  eq(notesMod.parseEventReply('没有'), null, '没有 JSON：null');
  eq(notesMod.parseEventReply('{"名称": ""}'), null, '没有名称：null');
  eq(notesMod.parseEventReply('{"名称": "x"'), null, '不完整：null');
  eq(notesMod.parseEventReply('前言 {"名称":" 甲 ","别称":"不是列表","关键对象":["a",1,""],"经过":5} 后记'),
    { 名称: '甲', 时间范围: '', 起因: '', 经过: '', 结果: '', 影响: '', 别称: [], 关键对象: ['a'] }, '前后有字也认；只留模板字段，类型不对的当空');
  const config = core.normalizeConfig(JSON.parse(oldPreset('简易').adapter)).config;
  const store = core.createStore();
  eq(uid.nextUid({ config, stat: { 记事: { 大总结: { evt00004: {} } } }, store, collection: '大总结' }), 'evt00005', '发编号看变量里用过的');
  eq(uid.nextUid({ config, stat: null, store, collection: '世界' }), '', '没有自动编号的集合：空');
  // 对象表只列普通对象：摘要贴的编号里有总结、未了结的，不列（12-11 实机 sum00002 混进对象表）
  core.recordObject(store, config, '角色', 'char00001', { 名称: '艾莉娅', 活跃: true }, 1, 'live');
  core.recordObject(store, config, '总结', 'sum00001', { 名称: '前情', 内容: 'x' }, 2);
  core.recordObject(store, config, '未了结', 'open00002', { 名称: '另一件', 活跃: true }, 2, 'live');
  core.recordObject(store, config, '未了结', 'open00001', { 名称: '账本', 关键对象: ['char00001', 'sum00001'], 活跃: false }, 3, 'live');
  store.notes = { summaries: [{ id: 'f00003', floor: 3, text: '找到账本', uids: ['char00001', 'sum00001', 'open00002', 'open00001'] }], marks: [], offset: 0, pending: [] };
  const req = notesMod.buildEventRequest({ store, config, pending: { open: 'open00001', name: '账本', from: 1, to: 3 } });
  eq(/【对象表】.*\n(.*)/.exec(req.prompt)[1], '艾莉娅（char00001）', '对象表只有角色；总结、未了结的编号不列');
  const p2 = { open: 'open00001', name: '账本', from: 1, to: 3 };
  store.notes.pending = [p2];
  notesMod.recordEvent({ store, config, pending: p2, data: { 名称: '账本案', 关键对象: ['char00001', 'sum00001', 'open00002'] } });
  eq(core.getArchived(store, '大总结', 'evt00001').data.关键对象, ['char00001'], '关键对象也只留普通对象');
  eq(core.getArchived(store, '大总结', 'evt00001').data.关联对象, [], '同轮写入的总结和另一条未了结不能被自动补回关联对象');
});

await test('自动存档：回复里写了变量更新、变量却没变时认得出来（更新块格式坏了，MVU 没执行）', () => {
  const config = core.normalizeConfig(JSON.parse(oldPreset('仅记录').adapter)).config;
  const h = fakeHost(config, JSON.parse(oldPreset('仅记录').initVar));
  const GOOD = '正文。\n<UpdateVariable>\n<JSONPatch>\n[{"op":"insert","path":"/记事/摘要/-","value":"x"}]\n</JSONPatch>\n</UpdateVariable>';
  const BROKEN = GOOD.replace('</JSONPatch>\n', ''); // 漏了 </JSONPatch>，12-10 实机第 88 层就是这样
  let reply = GOOD;
  h.host.getFloorText = () => reply;
  const write = (floor, text) => h.turn(floor, [{ type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' }], s => { s.记事.摘要.push(text); });
  h.send(1);
  eq([write(2, '第一轮').ended.stale, h.rt.status().staleFloor], [false, -1], '正常的一轮：不报');
  h.send(3);
  reply = BROKEN;
  let r = h.turn(4, [], () => {}); // MVU 没认这个块：没有指令，变量原样
  eq([r.ended.stale, h.rt.status().staleFloor, h.saved.notes.summaries.length], [true, 4, 1], '回复里有更新块、变量没变：认出来，记下是第 4 层；这一轮的摘要确实没存下');
  ok(h.logs.includes('warn:第 4 层的回复里写了变量更新，但变量没有变化'), '记一条日志');
  eq([h.send(5).ended.stale, h.rt.status().staleFloor], [false, 4], '玩家发出下一条消息：不算新的一次，提醒留着');
  reply = GOOD;
  eq([write(6, '第三轮').ended.stale, h.rt.status().staleFloor], [false, -1], '之后有一层正常更新了：提醒收走');
  h.send(7);
  reply = BROKEN;
  h.turn(8, [], () => {});
  h.rt.onSwiped(8);
  eq(h.rt.status().staleFloor, -1, '那一层被重新生成：提醒收走');
  reply = '只有正文，没有更新块。';
  eq(h.turn(8, [], () => {}).ended.stale, false, '回复里没有更新块（比如交给额外模型更新变量）：变量没变也不报');
  reply = BROKEN.replace('<UpdateVariable>', '<UpdateVariable type="json">');
  eq(h.turn(8, [], () => {}).ended.stale, true, '更新块的开头带属性也认');
  reply = '正文里提到了 <UpdateVariables 这个词。';
  eq(h.turn(8, [], () => {}).ended.stale, false, '只是长得像的词不算');
  reply = '<think>先写个 <UpdateVariable> 试试</think>正文，这一轮什么都没变。';
  eq(h.turn(8, [], () => {}).ended.stale, false, '思维链里写到的更新块不算（§9.24 第一条）');
  delete h.host.getFloorText;
  reply = BROKEN;
  eq(h.turn(8, [], () => {}).ended.stale, false, '外壳没提供消息原文：不报');
});

await test('补写（核心）：思维链以外有更新块只是准备，<Analysis>/<JSONPatch> 有头没尾才算写坏；补写取完整的块、从 <UpdateVariable> 起整段替换（§9.24 第一条）', () => {
  const UPD = '<UpdateVariable>\n<Analysis>林小婉到了衙署</Analysis>\n<JSONPatch>\n[{"op":"replace","path":"/地点","value":"衙署"}]\n</JSONPatch>\n</UpdateVariable>';
  const BROKEN = UPD.replace('</JSONPatch>\n', ''); // 12-10 实机第 88 层
  eq(repairCore.inspectUpdate(`正文。\n${UPD}`), { armed: true, start: 4, closed: true, broken: false, missing: [] }, '写全的：准备好了、没坏');
  eq(repairCore.inspectUpdate(`正文。\n${BROKEN}`).missing, ['JSONPatch'], '漏了 </JSONPatch>：坏了');
  eq(repairCore.inspectUpdate('正文。\n<UpdateVariable>\n<Analysis>想到一半').missing, ['Analysis'], '写到一半断了：<Analysis> 没结尾');
  eq(repairCore.inspectUpdate('正文。\n<UpdateVariable>\n<Analysis>a</Analysis>\n<JSONPatch>\n[').missing, ['JSONPatch'], '<JSONPatch> 写了开头就断了');
  eq(repairCore.inspectUpdate('正文。\n<UpdateVariable>\n').broken, false, '只有 <UpdateVariable>：只是准备，不补（里面两个版块都还没出现）');
  eq(repairCore.inspectUpdate('正文。').armed, false, '没有更新块');
  eq(repairCore.inspectUpdate('<think>先写 <UpdateVariable><JSONPatch>[ 试试</think>正文。').armed, false, '思维链里的更新块不算');
  eq(repairCore.inspectUpdate('<thinking>还没想完 <UpdateVariable><JSONPatch>[').armed, false, '思维链没闭合：后面都算思维链（不会把思维链当成正文去换）');
  for (const tag of ['think', 'thinking', 'thought', 'COT', 'chain_of_thought']) eq(repairCore.inspectUpdate(`<${tag}><UpdateVariable><JSONPatch>[</${tag}>正文。`).armed, false, `默认排除 <${tag}>`);
  eq(repairCore.inspectUpdate('<reasoning><UpdateVariable><JSONPatch>[</reasoning>正文。').broken, true, '没加进去的标签照样当正文');
  eq(repairCore.inspectUpdate('<reasoning><UpdateVariable><JSONPatch>[</reasoning>正文。', ['reasoning']).armed, false, '用户加的思维链标签也排除');
  const both = `<think>草稿 <UpdateVariable><JSONPatch>[</think>正文。\n${BROKEN}`;
  const info = repairCore.inspectUpdate(both);
  eq([info.broken, both.slice(0, info.start)], [true, '<think>草稿 <UpdateVariable><JSONPatch>[</think>正文。\n'], '思维链和正文里都有：只认正文里的那个，替换从它开始，思维链原样留着');
  eq(repairCore.inspectUpdate(`正文。\n${UPD}\n再来一段。\n<UpdateVariable>\n<JSONPatch>\n[`).missing, ['JSONPatch'], '有好几块时看最后一块');

  eq(repairCore.extractBlock(`好的。\n${UPD}\n以上。`), UPD, '取出完整的块（前后的话不要）');
  eq(repairCore.extractBlock(`<think>先想想 ${UPD}</think>`), null, '思维链里的块不算');
  eq(repairCore.extractBlock(`<think>先想想</think>\n${UPD}`), UPD, '思维链后面的块照取');
  eq(repairCore.extractBlock(BROKEN), null, '补写的块本身又写坏了：不要');
  eq(repairCore.extractBlock('<UpdateVariable>\n<Analysis>x</Analysis>\n</UpdateVariable>'), null, '没有 <JSONPatch> 的：不要');
  eq(repairCore.extractBlock('```\n' + UPD + '\n```'), UPD, '放进代码框也能取出来');
  eq(repairCore.extractBlock(''), null, '空回复');

  const text = `正文。\n${BROKEN}\n\n<StatusPlaceHolderImpl/>`;
  const at = repairCore.inspectUpdate(text).start;
  eq(repairCore.replaceBlock(text, at, UPD), `正文。\n${UPD}`, '默认替换 <UpdateVariable> 之后的全部内容');
  eq(repairShell.patchText(text, at, UPD), `正文。\n${UPD}\n\n<StatusPlaceHolderImpl/>`, 'MVU 补的状态栏占位一起被换掉了：补回到最后');
  ok(repairCore.repairPrompt(['JSONPatch']).includes('</JSONPatch>'), '补写说明里写明缺哪个结尾');

  eq(core.normalizeConfig({ collections: [] }).config.repair, { enabled: false, thinkTags: [] }, '默认关、不另加标签');
  eq(core.normalizeConfig({ collections: [], repair: { enabled: true, thinkTags: ['<reasoning>', 'reasoning', ' 思考 '] } }).errors.length, 1, '认不出的标签名会被指出来');
  eq(core.normalizeConfig({ collections: [], repair: { enabled: true, thinkTags: ['<reasoning>', 'reasoning'] } }).config.repair, { enabled: true, thinkTags: ['reasoning'] }, '尖括号去掉、重复的去掉');
  eq(repairCore.parseTagInput('reasoning, <analysis_draft>，think 思考'), { tags: ['reasoning', 'analysis_draft', 'think'], bad: ['思考'] }, '控制台那一行字：逗号空格都能分，带尖括号也行');
  eq(core.stripNonStory('<thought>巡检司</thought>二人进了二堂。<COT>黑虎帮</COT>'), '二人进了二堂。', '读正文时也去掉 <thought> <COT>');
});

await test('补写（外壳）：关着只提醒一次；开着补写、替换、让 MVU 重新解析；额外模型、聊天变了、模型没写好都不动原文', async () => {
  const UPD = '<UpdateVariable>\n<Analysis>a</Analysis>\n<JSONPatch>\n[{"op":"replace","path":"/地点","value":"衙署"}]\n</JSONPatch>\n</UpdateVariable>';
  const BROKEN = `正文。\n${UPD.replace('</JSONPatch>\n', '')}\n\n<StatusPlaceHolderImpl/>`;
  const make = (over = {}) => {
    const s = {
      config: core.normalizeConfig({ collections: [] }).config, chat: [{ is_user: true, mes: '去衙署' }, { mes: BROKEN, swipe_id: 0 }],
      chatId: 'c1', mode: '随AI输出', mvu: true, reply: `好的\n${UPD}`, notes: [], prompts: [], applied: [], written: [], apply: true,
    };
    Object.assign(s, over);
    s.r = repairShell.createRepairer({
      getConfig: () => s.config, getChat: () => s.chat, getChatId: () => s.chatId, hasMvu: () => s.mvu, updateMode: () => s.mode,
      async generate(p) { s.prompts.push(p); if (s.during) await s.during(); return s.reply; },
      async applyVariables(id, text) { s.applied.push([id, text]); return s.apply; },
      async writeMessage(id, text) { s.written.push([id, text]); s.chat[id].mes = text; },
      notify: (level, m) => s.notes.push(`${level}:${m}`), log() {},
    });
    return s;
  };
  let s = make();
  eq((await s.r.check()).result, 'reminded', '默认关：只提醒');
  eq([s.prompts.length, s.notes.length], [0, 1], '没调模型，弹一条');
  ok(s.notes[0].includes('缺 </JSONPatch>') && s.notes[0].includes('补写最后一层'), '提醒里说缺什么、怎么补');
  eq(await s.r.check(), null, '同一层同样的文字不重复提醒');
  eq((await s.r.check({ manual: true })).result, 'repaired', '点「补写最后一层」：关着也补这一次');
  eq(s.applied, [[1, `正文。\n${UPD}\n\n<StatusPlaceHolderImpl/>`]], '先让 MVU 按补好的文字重新解析这一层');
  eq(s.written, s.applied, '再把这一层的文字换掉（状态栏占位补回去）');
  eq((await s.r.check({ manual: true })).result, 'fine', '补完以后再点：说不用补');

  s = make({ config: core.normalizeConfig({ collections: [], repair: { enabled: true } }).config });
  eq([(await s.r.check()).result, s.prompts.length], ['repaired', 1], '打开自动补写：写完回复自动补');
  ok(s.notes.some(n => n.startsWith('success:')), '补好了告诉用户');

  s = make({ config: core.normalizeConfig({ collections: [], repair: { enabled: true } }).config, mode: '额外模型解析' });
  eq([(await s.r.check()).result, s.prompts.length], ['extra-model', 0], '额外模型更新变量的卡：提醒去点 MVU 的「重试额外模型解析」，不自己补');
  s = make({ config: core.normalizeConfig({ collections: [], repair: { enabled: true } }).config, mvu: false });
  eq((await s.r.check()).result, 'no-mvu', '页面里没有 MVU：不补');

  s = make({ reply: '我写不出来' });
  eq([(await s.r.check({ manual: true })).result, s.written.length, s.chat[1].mes], ['bad-reply', 0, BROKEN], '模型没给出完整的块：原文不动');
  s = make();
  s.during = () => { s.chat.push({ is_user: true, mes: '又说了一句' }); };
  eq([(await s.r.check({ manual: true })).result, s.applied.length], ['changed', 0], '补写期间聊天变了：结果不用');
  s = make();
  s.during = () => { s.chat[1].mes = '用户自己改过了'; };
  eq((await s.r.check({ manual: true })).result, 'changed', '补写期间这一层被改了：结果不用');
  s = make({ apply: false });
  eq([(await s.r.check({ manual: true })).result, s.written.length], ['apply-failed', 0], 'MVU 没能更新变量：原文不动');
  s = make({ apply: { pending: true } });
  eq([(await s.r.check({ manual: true })).result, s.written.length], ['pending', 1], '变量已写，归档待核，不重复补写');
  ok(s.notes.at(-1).startsWith('warning:'), '归档未核实不报成功');
  s = make({ apply: { unverified: true } });
  eq([(await s.r.check({ manual: true })).result, s.written.length], ['changed', 0], '不能核实原楼时不覆盖正文');

  s = make({ chat: [{ is_user: true, mes: BROKEN }] });
  eq([(await s.r.check()), (await s.r.check({ manual: true })).result], [null, 'not-reply'], '最后一层是用户消息：不管');
  s = make({ chat: [{ is_user: true, mes: 'x' }, { mes: `<think><UpdateVariable><JSONPatch>[</think>正文。`, swipe_id: 0 }] });
  eq(await s.r.check(), null, '只有思维链里写坏了：不管');
  s = make({ config: null });
  eq(await s.r.check(), null, '自动存档关着：不管');
  s = make({ config: core.normalizeConfig({ collections: [], repair: { enabled: true } }).config });
  let release;
  s.during = () => new Promise(r => { release = r; });
  const first = s.r.check();
  await Promise.resolve();
  eq((await s.r.check({ manual: true })).result, 'busy', '正在补写时再点：等这一次做完');
  release();
  eq((await first).result, 'repaired', '那一次照常做完');
});

// ───────── v0.5：图鉴核心（规格书 §9.28） ─────────
const dexRaw = () => ({
  collections: [
    { id: '人', path: '人', nameField: '名', aliasField: '别名', uidPrefix: 'char', dexMatch: ['名', '身份'], presence: { field: '在场', absentValues: [false] } },
    { id: '地', path: '地', nameField: '名', uidPrefix: 'loc', commonField: '常见' },
    { id: '总结', path: '记事.总结', inbox: true, uidPrefix: 'dig' },
  ],
  dex: {
    herePaths: ['主角.所在'],
    templates: {
      dex00003: { name: '守卫', collection: '人', data: { 名: '无名', 身份: '守卫', 等级: 3, 技能: ['巡逻'] }, hints: { 名: '西式名，名＋姓' } },
      dex00004: { name: '城门守卫', keywords: ['门卫'], collection: '人', data: { 名: '无名', 身份: '城门守卫', 等级: 4, 技能: ['盘查'] } },
      dex00005: { name: '商贩', collection: '人', data: { 名: '无名', 身份: '商贩', 等级: 1, 技能: [] } },
    },
  },
});
const dexCfg = () => core.normalizeConfig(dexRaw()).config;

await test('图鉴：配置默认值；有编号、不是投递口的集合建具名；预置模板的写法要对', () => {
  const c = dexCfg();
  eq([c.dex.enabled, c.dex.scope, c.dex.limit, c.dex.warnTokens], [true, 'chat', 5, 30000], '默认：开、随聊天、各 5 条、3 万 token 提醒');
  eq(c.collections.map(x => x.dexNamed), [true, true, false], '投递口（总结）不建具名');
  eq([c.collections[0].dexMatch, c.collections[1].dexMatch, c.collections[1].commonField], [['名', '身份'], ['名', '身份', '类型', '类别'], '常见'], '比模板用的字段：写了用写的，没写用名称字段 + 身份、类型、类别');
  const plain = core.normalizeConfig({ collections: [{ id: '人', path: '人', nameField: '名', uidPrefix: 'char' }], dex: { templates: { dex00001: { name: '守卫', data: {} } } } }).config;
  eq(dex.matchTemplate({ col: plain.collections[0], item: { 名: '周武', 身份: '北门守卫' }, templates: plain.dex.templates }), 'dex00001', '默认也看身份：名字里没有「守卫」也比得中');
  eq(dex.matchTemplate({ col: plain.collections[0], item: { 名: '周武' }, templates: plain.dex.templates }), '', '对象里没有身份这些字段：不管');
  eq(core.normalizeConfig({ collections: [{ id: '人', path: '人' }] }).config.collections[0].dexNamed, false, '没有自动编号的集合默认不建');
  eq(core.normalizeConfig({ collections: [{ id: '人', path: '人', matchKey: true }] }).config.collections[0].dexNamed, true, '名字当键（按键名触发）的集合默认也建（原生卡、UP 卡）');
  const bad = core.normalizeConfig({ collections: [{ id: '人', path: '人' }], dex: { scope: 'all', templates: { t1: { name: 'x' }, dex00001: { collection: '人' }, dex00002: { name: '甲', collection: '鬼', hints: { a: 1 } } } } }).errors;
  ok(bad.some(e => e.includes('dex.scope')) && bad.some(e => e.includes('dex 加 5 位数字')) && bad.some(e => e.includes('要有 name')) && bad.some(e => e.includes('不是已有的集合')) && bad.some(e => e.includes('hints')), '范围写错、编号格式、缺名字、集合不存在、建议不是文字都报出来');
});

await test('图鉴：对象第一次出现时建具名，记参考的模板（最具体的）；内容就是存档的第一个节点', () => {
  const config = dexCfg();
  const store = core.createStore();
  const stat1 = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查', '剑术'], 在场: true } }, 地: {} };
  core.onUpdateEnded({ store, config, before: { 人: {}, 地: {} }, after: stat1, floor: 2 });
  const r1 = dex.dexOnUpdate({ store, config, stat: stat1, floor: 2 });
  eq(r1.created, [{ collection: '人', key: 'char00001', template: 'dex00004' }], '「城门守卫」比「守卫」具体，用它');
  const col = config.collections[0];
  const item = { 名: '约翰', 身份: '城门守卫' };
  eq(dex.matchTemplate({ col, item, templates: { dex00001: { name: '城门守卫' }, dex00002: { name: '守卫' } } }), 'dex00001', '具体的排在前面也选它（不看先后）');
  eq(dex.matchTemplate({ col, item, templates: { dex00001: { name: '守卫', collection: '地' } } }), '', '别的集合的模板不比');
  const stat2 = clone(stat1);
  stat2.人.char00001.等级 = 9;
  stat2.人.char00002 = { 名: '老王', 身份: '卖菜的', 等级: 1, 技能: [], 在场: true };
  core.onUpdateEnded({ store, config, before: stat1, after: stat2, floor: 3 });
  const r2 = dex.dexOnUpdate({ store, config, stat: stat2, floor: 3 });
  eq(r2.created, [{ collection: '人', key: 'char00002', template: '' }], '已经有具名的不重建；比不中模板就空着');
  const n = dex.getNamed(store, config, '人', 'char00001');
  eq([n.name, n.data.等级, n.source, n.floor, n.template], ['约翰', 5, 'first', 2, 'dex00004'], '具名是第一次登场时的样子（等级 5，不是后来的 9）');
  eq(dex.listNamed(store, config).map(x => x.key), ['char00001', 'char00002'], '列出这段聊天的全部具名');
  core.rollback(store, 3);
  eq(dex.listNamed(store, config).map(x => x.key), ['char00001'], '第 3 层被撤销：在那一层第一次出现的具名跟着没了');
});

await test('图鉴：改具名、刷新都不限次数；原样有备份，机械比出和原样不一样的字段，能还原；存档不动；删中间楼层时楼层号跟着对齐', () => {
  const config = dexCfg();
  const store = core.createStore();
  const s1 = { 人: { char00001: { 名: '约翰', 身份: '守卫', 等级: 1, 技能: [], 在场: true } } };
  core.onUpdateEnded({ store, config, before: { 人: {} }, after: s1, floor: 1 });
  dex.dexOnUpdate({ store, config, stat: s1, floor: 1 });
  eq(store.named.人.char00001.original, s1.人.char00001, '建具名时把原样备份一份');
  eq([dex.getNamed(store, config, '人', 'char00001').source, dex.getNamed(store, config, '人', 'char00001').changed], ['first', []], '没改过：没有标记');
  const fresh = { 名: '约翰', 身份: '守卫', 等级: 2, 技能: ['巡逻'], 在场: true };
  eq(dex.refreshNamed({ store, config, collection: '人', key: 'char00001', data: fresh }).ok, true, '刷新');
  eq(dex.refreshNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 等级: 3 } }).ok, true, '再刷新也行（不限次数）');
  let n = dex.getNamed(store, config, '人', 'char00001');
  eq([n.source, n.data.等级, n.changed, n.original.等级], ['edited', 3, ['等级', '技能'], 1], '用最后一次的样子；标出和原样不一样的字段；原样还在');
  const bad = dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 等级: '很高' } });
  eq([bad.ok, bad.issues[0].path], [false, '等级'], '数字字段填文字：不让存');
  const good = dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 技能: ['巡逻', '格斗'] } });
  eq([good.ok, dex.getNamed(store, config, '人', 'char00001').changed, core.getArchived(store, '人', 'char00001').data.技能], [true, ['等级', '技能'], []], '改过的另存一份，存档原样');
  dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 等级: 1, 技能: [] } });
  eq([store.named.人.char00001.edited, dex.getNamed(store, config, '人', 'char00001').source], [null, 'first'], '改回和原样一样：不算改过（只比现在和原样，不记改过几次）');
  dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 等级: 9 } });
  eq(dex.restoreNamed({ store, collection: '人', key: 'char00001' }).ok, true, '还原');
  n = dex.getNamed(store, config, '人', 'char00001');
  eq([n.data.等级, n.changed, store.named.人.char00001.edited], [1, [], null], '还原成原样');
  dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 等级: 9 } });
  store.floorSigs = { 1: 'm1', 2: 'm2', 3: 'm3', 4: 'm4' };
  core.reconcileFloors(store, ['m0', 'm1', 'm3', 'm4'], 4, config);
  eq(store.named.人.char00001.floor, 1, '删了第 2 层：登场的楼层号不变（在被删的前面）');
  core.rollback(store, 3);
  eq(store.named.人.char00001.edited.等级, 9, '撤销后面的楼层：玩家改的内容不跟楼层走，留着');
  // 旧版的数据：没有原样的备份，只有「刷新一次」存的 refreshed
  store.named.人.char00001 = { floor: 1, template: '', refreshed: { floor: 1, data: fresh }, edited: null };
  n = dex.getNamed(store, config, '人', 'char00001');
  eq([n.data.等级, n.changed], [2, ['等级', '技能']], '旧数据：refreshed 当现在的内容，原样用存档的第一个节点');
  dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...fresh, 等级: 5 } });
  eq([store.named.人.char00001.original.等级, store.named.人.char00001.refreshed, store.named.人.char00001.edited.等级], [1, null, 5], '旧数据第一次改：补上原样的备份，refreshed 并进现在的内容');
});

await test('图鉴：这张卡通用的具名第一次改时备份原样、标出不一样的字段、能还原；旧版改过没留原样的标不出；提示词、演变史写明改过哪几项', () => {
  const config = dexCfg();
  const card = { templates: {}, named: { 人: {
    老王: { name: '老王', data: { 名: '老王', 身份: '商贩', 等级: 1, 技能: [], 在场: true }, template: '' },
    老李: { name: '老李', data: { 名: '老李', 身份: '铁匠', 等级: 2, 技能: [], 在场: true }, template: '', edited: true },
  } } };
  eq(dex.cardNamedChanges(card.named.人.老王), { changed: [], known: false, edited: false }, '没改过、没备份');
  eq(dex.editCardNamed({ card, collection: '人', name: '老王', data: { ...card.named.人.老王.data, 等级: 3 } }).ok, true, '改');
  eq([card.named.人.老王.original.等级, dex.cardNamedChanges(card.named.人.老王)], [1, { changed: ['等级'], known: true, edited: true }], '第一次改时把改之前的样子备份成原样；标出改过的字段');
  dex.editCardNamed({ card, collection: '人', name: '老王', data: { ...card.named.人.老王.data, 身份: '菜贩' } });
  eq(dex.cardNamedChanges(card.named.人.老王).changed, ['身份', '等级'], '再改（不限次数）：原样不变，照样比');
  eq(dex.restoreCardNamed({ card, config, collection: '人', name: '老王' }).ok, true, '还原');
  eq([card.named.人.老王.data.等级, card.named.人.老王.data.身份, dex.cardNamedChanges(card.named.人.老王).edited], [1, '商贩', false], '还原成原样');
  dex.editCardNamed({ card, collection: '人', name: '老李', data: { ...card.named.人.老李.data, 等级: 4 } });
  eq([card.named.人.老李.original, dex.cardNamedChanges(card.named.人.老李)], [undefined, { changed: [], known: false, edited: true }], '旧版改过的：没有原样可备份，标不出，只记改过');
  eq(dex.restoreCardNamed({ card, config, collection: '人', name: '老李' }).ok, false, '旧版改过的不能还原');
  dex.editCardNamed({ card, collection: '人', name: '老王', data: { ...card.named.人.老王.data, 等级: 6 } });
  const picked = dex.pickDex({ store: core.createStore(), config, card, variables: { 人: {} }, text: '老王来了' });
  eq(picked.named.map(x => x.changed), [['等级']], '挑进提示词时带上改过的字段');
  ok(dex.formatDex(picked, config).text.includes('【具名】老王｜集合：人｜第一次登场时（玩家改过：等级）：'), '提示词里写明玩家改过哪几项');
  ok(dex.exportWorldEntries({ named: [{ name: '老王', data: {}, changed: ['等级'] }, { name: '老张', data: {}, changed: [] }] }).map(e => e.content.split('：')[0]).join('|') === '【具名】老王｜第一次登场时（玩家改过|【具名】老张｜第一次登场时', '导出：改过的写明，没改过的照旧');
  const store = core.createStore();
  const s = { 人: { char00001: { 名: '约翰', 身份: '守卫', 等级: 1, 技能: [], 在场: true } } };
  core.onUpdateEnded({ store, config, before: { 人: {} }, after: s, floor: 1 });
  dex.dexOnUpdate({ store, config, stat: s, floor: 1 });
  dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...s.人.char00001, 等级: 4, 在场: false } });
  const evo = evolve.buildEvolution({ store, config, key: 'char00001' });
  ok(evolve.formatEvolution(evo, config).text.includes('起点（第 1 层第一次登场，玩家改过：等级、在场）'), '演变史的起点写明改过哪几项');
});

await test('图鉴：同一层重新处理（重新生成、换 swipe）时，玩家改过的具名接回去；没改过的照常重建；对象没再出现就丢掉', () => {
  const config = dexCfg();
  const store = core.createStore();
  const before = { 人: {} };
  const s = { 人: { char00001: { 名: '周武', 身份: '城门守卫', 等级: 3, 技能: [], 在场: true }, char00002: { 名: '钱六', 身份: '商贩', 等级: 1, 技能: [], 在场: true } } };
  core.onUpdateEnded({ store, config, before, after: s, floor: 4 });
  dex.dexOnUpdate({ store, config, stat: s, floor: 4 });
  eq(dex.editNamed({ store, config, collection: '人', key: 'char00001', data: { ...s.人.char00001, 等级: 8 } }).ok, true, '玩家改了周武');
  core.rollback(store, 4);
  eq([Object.keys(store.named), Object.keys(store.namedStash.人)], [[], ['char00001']], '撤到第 4 层：具名撤掉，改过的周武暂存（钱六没改过，不暂存）');
  core.onUpdateEnded({ store, config, before, after: s, floor: 4 });
  const r = dex.dexOnUpdate({ store, config, stat: s, floor: 4 });
  eq([r.restored, r.created.map(c => c.key)], [[{ collection: '人', key: 'char00001' }], ['char00002']], '重新处理：周武接回，钱六重建');
  eq([dex.getNamed(store, config, '人', 'char00001').source, dex.getNamed(store, config, '人', 'char00001').data.等级, store.namedStash], ['edited', 8, {}], '改过的内容还在；暂存清空');
  core.rollback(store, 4);
  const other = { 人: { char00001: { 名: '孙七', 身份: '城门守卫', 等级: 3, 技能: [], 在场: true } } };
  core.onUpdateEnded({ store, config, before, after: other, floor: 4 });
  const r2 = dex.dexOnUpdate({ store, config, stat: other, floor: 4 });
  eq([r2.restored, r2.created.map(c => c.key), dex.getNamed(store, config, '人', 'char00001').source, store.namedStash], [undefined, ['char00001'], 'first', {}], '这次登场的换了人（同编号不同名）：不接，照常新建；没接回的暂存丢掉');
});

await test('自动编号：同一层再处理一次变量时，新对象拿回同一个编号（不跳号）；之前楼层的对象照常算', () => {
  const config = dexCfg();
  const h = fakeHost(config, { 人: { char00003: { 名: '老王', 身份: '商贩', 等级: 1, 技能: [], 在场: true } } });
  const add = name => [{ type: 'insert', args: ['["人"]', '"新#1"', JSON.stringify({ 名: name, 身份: '城门守卫', 等级: 3, 技能: [], 在场: true })], reason: 'json_patch' }];
  const run = (floor, name) => {
    const before = clone(h.stat);
    h.floor = floor;
    h.user = false;
    const vars = { stat_data: clone(before) };
    const cmds = add(name);
    h.rt.onCommandParsed(vars, cmds);
    const [, key, value] = cmds[0].args;
    vars.stat_data.人[JSON.parse(key)] = JSON.parse(value);
    h.rt.onUpdateEnded(vars, { stat_data: before });
    return { key: JSON.parse(key), stat: vars.stat_data };
  };
  const first = run(2, '周武');
  eq(first.key, 'char00004', '第一次：接着用过的最大号');
  eq(run(2, '周武').key, 'char00004', '同一层再处理一次：还是 char00004（原来会跳到 char00005）');
  eq(run(2, '钱六').key, 'char00004', '同一层换了一个人（换 swipe）：也用这个号，上一次的记录处理完会被撤掉');
  eq(Object.keys(h.saved.objects.人).sort(), ['char00003', 'char00004'], '仓库里只有一个 char00004');
  h.stat = first.stat;
  eq(run(4, '孙七').key, 'char00005', '下一层：char00004 是更早楼层的，照常算进去');
});

await test('图鉴：变量结构是一段文字（MVU 的「随便写」标记）时当没有结构', () => {
  const config = dexCfg();
  eq(dex.schemaFor('没有用别管这个', config, '人', 'char00001'), null, '文字：没有结构');
  eq(dex.schemaFor({ type: 'object', properties: { 人: { type: 'object', properties: { char00001: { type: 'object', properties: {} } } } } }, config, '人', 'char00001'), { type: 'object', properties: {} }, '对象：照常找');
});

await test('图鉴：能改什么、不能改什么（§9.28.2b）', () => {
  const o = { 名: '约翰', 等级: 3, 在场: true, 技能: ['巡逻'], 关系: { char00002: '朋友' }, 属性: { 力量: 5 }, 备注: null };
  const paths = e => dex.checkDexEdit({ original: o, edited: e }).filter(i => i.level === 'error').map(i => i.path);
  eq(paths({ ...o, 名: '杰克', 等级: 4, 技能: ['巡逻', '格斗'], 关系: { char00002: '朋友', char00003: '仇人' }, 备注: '随便写' }), [], '改值、列表加项、对象加键（同类型）、原来是空的填什么都行');
  eq(paths({ ...o, 等级: '三' }), ['等级'], '类型不能改');
  eq(paths({ ...o, 等级: Number.NaN }), ['等级'], '不是有限的数也不行');
  const { 在场, ...noField } = o;
  eq(paths(noField), ['在场'], '集合规定的字段不能删');
  eq(paths({ ...o, 新字段: 1 }), ['新字段'], '也不能加');
  eq(paths({ ...o, 技能: ['巡逻', 3] }), ['技能.1'], '列表新加的项要和原有的同一类型');
  eq(paths({ ...o, 关系: { char00002: '朋友', char00003: 7 } }), ['关系.char00003'], '对象新加的键也是');
  const schema = { type: 'object', properties: {
    技能: { type: 'array', extensible: false, elementType: { type: 'string' } },
    属性: { type: 'object', extensible: false, properties: { 力量: { type: 'number', required: true } } },
    关系: { type: 'object', extensible: true, properties: {} } } };
  const withSchema = e => dex.checkDexEdit({ original: o, edited: e, schema }).filter(i => i.level === 'error').map(i => i.path);
  eq(withSchema({ ...o, 技能: ['巡逻', '格斗'], 属性: { 力量: 5, 敏捷: 1 } }), ['技能', '属性.敏捷'], '卡的变量结构标了不能扩展：列表不能加项、对象不能加键');
  eq(withSchema({ ...o, 属性: {} }), ['属性.力量'], '必需的键不能删');
  eq(withSchema({ ...o, 关系: {} }), [], '可以扩展的对象里删掉加多的键可以');
  const warns = dex.checkDexEdit({ original: o, edited: { ...o, 名: '', 技能: [] }, mode: 'template' }).filter(i => i.level === 'warn').map(i => i.path);
  eq(warns, ['名', '技能'], '模板留空只提醒');
  eq(dex.checkDexEdit({ original: o, edited: 'x' })[0].level, 'error', '不是对象');
});

await test('图鉴：模板化（手动草稿、几条一起、保存、建议没写只提醒、发编号接着预置的往下排）', () => {
  const config = dexCfg();
  const store = core.createStore();
  const s = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查'], 在场: true }, char00002: { 名: '杰克', 身份: '城门守卫', 等级: 3, 技能: [], 在场: true } }, 地: { loc00001: { 名: '北门' } } };
  core.onUpdateEnded({ store, config, before: { 人: {}, 地: {} }, after: s, floor: 1 });
  dex.dexOnUpdate({ store, config, stat: s, floor: 1 });
  const d = dex.templatizeDraft({ store, config, items: [{ collection: '人', key: 'char00001' }, { collection: '人', key: 'char00002' }], name: '北门守卫' });
  eq([d.ok, d.draft.data.名, Object.keys(d.draft.hints), d.others.map(x => x.name), d.draft.from], [true, '约翰', ['名', '身份', '等级', '技能', '在场'], ['杰克'], ['char00001', 'char00002']], '拿第一条当草稿，其余并排对照，每个字段一栏建议');
  eq(dex.templatizeDraft({ store, config, items: [{ collection: '人', key: 'char00001' }, { collection: '地', key: 'loc00001' }] }).ok, false, '不同集合不能一起');
  const draft = { ...d.draft, data: { ...d.draft.data, 名: '无名' }, hints: { 名: '西式名' } };
  const { 在场, ...short } = draft.data;
  eq(dex.saveTemplate({ store, config, draft: { ...draft, data: short }, original: d.draft.data }).ok, false, '少了字段：不让存');
  const saved = dex.saveTemplate({ store, config, draft, original: d.draft.data });
  eq([saved.ok, saved.id, saved.issues.filter(i => i.level === 'warn').length], [true, 'dex00006', 4], '预置用到 dex00005，新的是 dex00006；四个字段没写建议只提醒');
  eq([store.dex.dex00006.name, store.dex.dex00006.hints, store.named.人.char00001.template, store.named.人.char00002.template], ['北门守卫', { 名: '西式名' }, 'dex00006', 'dex00006'], '存进这段聊天；参与的具名改成参考新模板');
  const card = dex.repairCardDex(null);
  const toCard = dex.saveTemplate({ store, config, card, draft: { ...draft, name: '守门人', from: [] }, original: d.draft.data, scope: 'card' });
  eq([toCard.id, Object.keys(card.templates)], ['dex00007', ['dex00007']], '存进「这张卡通用」');
  eq(Object.keys(dex.allTemplates({ store, config, card })).sort(), ['dex00003', 'dex00004', 'dex00005', 'dex00006', 'dex00007'], '合在一起看');
});

await test('图鉴：放进提示词（跨聊天的具名按名字、模板跟着「常见对象」栏）', () => {
  const config = core.normalizeConfig({ ...dexRaw(), dex: { ...dexRaw().dex, scope: 'card', limit: 1 } }).config;
  const card = dex.repairCardDex({});
  const a = core.createStore();
  const sa = { 人: { char00009: { 名: '约翰', 别名: ['老约'], 身份: '城门守卫', 等级: 5, 技能: [], 在场: true } } };
  core.onUpdateEnded({ store: a, config, before: { 人: {} }, after: sa, floor: 1 });
  eq(dex.dexOnUpdate({ store: a, config, stat: sa, floor: 1, card }).cardChanged, true, '「这张卡通用」：复制一份到卡里');
  eq(Object.keys(card.named.人), ['约翰'], '按名字存');
  const b = core.createStore();
  const sb = { 人: { char00001: { 名: '约翰', 身份: '铁匠', 等级: 1, 技能: [], 在场: true } } };
  core.onUpdateEnded({ store: b, config, before: { 人: {} }, after: sb, floor: 1 });
  eq(dex.dexOnUpdate({ store: b, config, stat: sb, floor: 1, card }).cardChanged, false, '别的聊天里同名的不覆盖（卡里存的是更早登场时的样子）');
  const fresh = core.createStore();
  const p1 = dex.pickDex({ store: fresh, config, card, variables: { 人: {} }, text: '老约朝你走来' });
  eq([p1.named.map(n => n.name), p1.named[0].data.身份], [['约翰'], '城门守卫'], '新聊天里提到别名：放具名');
  eq(dex.pickDex({ store: b, config, card, variables: sb, text: '约翰在打铁' }).named, [], '这段聊天里已经有叫约翰的：不放（用存档）');
  const vars = { 主角: { 所在: 'loc00001' }, 地: { loc00001: { 名: '北门', 常见: ['dex00003', '城门守卫'] }, loc00002: { 名: '集市', 常见: '商贩' } } };
  const p2 = dex.pickDex({ store: fresh, config, card, variables: vars, text: '走着' });
  eq([p2.templates.map(t => t.id), p2.templatesTotal], [['dex00003'], 2], '当前所在的地点：它列的模板（编号、名字都认）；只放 1 条，记总数');
  const p3 = dex.pickDex({ store: fresh, config: dexCfg(), card, variables: vars, text: '我们去集市吧' });
  eq(p3.templates.map(t => t.id), ['dex00003', 'dex00004', 'dex00005'], '提到的地点也带出它的模板');
  const f = dex.formatDex({ ...p2, named: p1.named, namedTotal: 1 }, config);
  ok(f.text.startsWith('<图鉴>\n' + dex.DEX_HEAD) && f.text.includes('【模板】守卫（dex00003）') && f.text.includes('- 名：西式名，名＋姓') && f.text.includes('模板还有 1 个没放，共 2 个') && f.text.includes('【具名】约翰') && f.text.includes('参考模板：城门守卫（dex00004）'), '排成 <图鉴> 段：典型值、填写建议、没放的数量、具名（参考模板写名字带编号）');
  eq(dex.formatDex({ named: [], templates: [] }, config).text, '', '没东西就是空的');
  const huge = dex.formatDex({ templates: [{ id: 'dex00001', name: '大', data: { 说明: '字'.repeat(40000) } }] }, config);
  eq([huge.over, huge.text.includes('字'.repeat(40000))], [true, true], '超过 3 万 token 只标出来，内容不截断');
  eq(dex.pickDex({ store: fresh, config: core.normalizeConfig({ ...dexRaw(), dex: { enabled: false } }).config, card, variables: vars, text: '老约' }), { named: [], templates: [], namedTotal: 0, templatesTotal: 0 }, '关掉就什么都不放');
});

await test('图鉴：额外模型那次请求按回复找模板名；<图鉴> 段换掉或接上', () => {
  const config = dexCfg();
  const t = dex.templatesInText({ store: core.createStore(), config, text: '一个门卫拦住了你，旁边还有个守卫' });
  eq(t.templates.map(x => x.id), ['dex00003', 'dex00004'], '名字、关键词都找（会误中，只当参考）');
  const block = dex.formatDex({ templates: [{ id: 'dex00003', name: '守卫', data: {} }] }, config).text;
  const m1 = [{ role: 'system', content: '<记事>\n下面是插件整理的剧情记录\n…\n</记事>' }, { role: 'user', content: '你好' }];
  eq(rt.swapDexBlock(m1, block), 1, '没有 <图鉴> 时接在 <记事> 后面');
  ok(m1[0].content.endsWith(block) && m1.length === 2, '接上了');
  eq(rt.swapDexBlock(m1, block.replace('守卫', '城门守卫')), 1, '有了就换');
  ok(m1[0].content.includes('城门守卫') && (m1[0].content.match(/<图鉴>/g) || []).length === 1, '只有一段');
  const m2 = [{ role: 'system', content: '设定' }, { role: 'user', content: '你好' }];
  rt.swapDexBlock(m2, block);
  eq([m2.length, m2[1].content], [3, block], '都没有：插一条系统消息到最后一条之前');
  eq(rt.swapDexBlock([{ role: 'user', content: 'x' }], ''), 0, '没有要放的也没有旧的：不动');
});

await test('比对补记：手动改、手动加、手动删都记下；MVU 刚处理完的不算；桩不比；关了全量存档不比（§9.28.7）', () => {
  const config = core.normalizeConfig({ collections: [{ id: '人', path: '人', presence: { field: '在场', absentValues: [false] }, stubFields: ['名'] }, { id: '总结', path: '总结', inbox: true }] }).config;
  const store = core.createStore();
  const s1 = { 人: { a: { 名: '甲', 好感: 1, 在场: true }, b: { 名: '乙', 好感: 2, 在场: true } }, 总结: {} };
  core.onUpdateEnded({ store, config, before: { 人: {}, 总结: {} }, after: s1, floor: 1 });
  eq(core.syncManual({ store, config, stat: s1, floor: 1 }).changed, [], 'MVU 刚处理完：两边一样，没有要补的');
  const s2 = clone(s1);
  s2.人.a.好感 = 99;
  delete s2.人.b;
  s2.人.c = { 名: '丙', 在场: true };
  s2.总结.x = { 内容: '手写的总结' };
  const r = core.syncManual({ store, config, stat: s2, floor: 1 });
  eq(r.changed.map(c => `${c.key}:${c.reason}`).sort(), ['a:manual', 'b:removed', 'c:manual'], '改、加、删各记一个；投递口不碰');
  eq([core.getArchived(store, '人', 'a').data.好感, core.getArchived(store, '人', 'b').reason, core.getTimeline(store, '人', 'a').map(n => n.reason)], [99, 'removed', ['manual']], '同一层的节点换成手动改的样子');
  eq(core.syncManual({ store, config, stat: s2, floor: 1 }).changed, [], '再比一次没有新的');
  store.stubs = { 人: { a: 1 } };
  eq(core.syncManual({ store, config, stat: { ...s2, 人: { ...s2.人, a: { 名: '甲' } } }, floor: 1 }).changed, [], '桩和存档本来就不一样：不比');
  const off = core.normalizeConfig({ collections: [{ id: '人', path: '人' }], mirror: false }).config;
  eq(core.syncManual({ store: core.createStore(), config: off, stat: s2, floor: 1 }).changed, [], '关了全量存档：不比');
});

await test('自动存档 + 图鉴：新对象建具名；手动改变量在生成前补记；MVU 处理到一半不比；<图鉴> 放进提示词', () => {
  const config = core.normalizeConfig({ ...dexRaw(), dex: { ...dexRaw().dex, scope: 'card' } }).config;
  const h = fakeHost(config, { 人: {}, 地: {}, 记事: { 总结: {} } });
  let cardSaved = 0;
  const cardStore = {};
  h.host.readCardDex = () => cardStore;
  h.host.writeCardDex = () => { cardSaved++; };
  h.host.getLatestStat = () => ({ floor: h.floor, data: clone(h.stat) });
  h.rt = rt.createRuntime(h.host);
  h.turn(1, [], s => { s.人.char00001 = { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: [], 在场: true }; });
  eq([h.saved.named.人.char00001.template, cardSaved, Object.keys(cardStore.named.人)], ['dex00004', 1, ['约翰']], '建了具名，复制进卡里并保存');
  ok(h.logs.some(l => l.includes('新建具名图鉴 人/char00001（参考 dex00004）')), '日志里写了');
  h.stat.人.char00001.等级 = 50; // 玩家在变量管理器里改了
  h.messages = ['随便聊聊'];
  h.rt.onGenerate();
  eq([core.getArchived(h.saved, '人', 'char00001').data.等级, core.getArchived(h.saved, '人', 'char00001').reason], [50, 'manual'], '生成前补记成「手动」');
  h.stat.人.char00001.等级 = 60;
  h.rt.onCommandParsed({ stat_data: clone(h.stat) }, [], '');
  eq(h.rt.syncManual(), null, 'MVU 指令解析完、还没结束：不比');
  h.rt.onUpdateEnded({ stat_data: clone(h.stat) }, { stat_data: clone(h.stat) });
  h.rt.reload();
  const other = fakeHost(config, { 人: {}, 地: {}, 记事: { 总结: {} } });
  other.host.readCardDex = () => cardStore;
  other.rt = rt.createRuntime(other.host);
  other.messages = ['城门口站着约翰'];
  other.rt.onGenerate();
  ok(other.prompt && other.prompt.includes('<图鉴>') && other.prompt.includes('【具名】约翰') && other.prompt.includes('"等级":5'), '另一段聊天提到约翰：放进他第一次登场时的样子');
});

await test('图鉴：导出成世界书条目，能转成独立世界书的格式', () => {
  const config = dexCfg();
  const entries = dex.exportWorldEntries({ templates: config.dex.templates, named: [{ collection: '人', name: '约翰', aliases: ['老约'], data: { 等级: 5 }, template: 'dex00004' }] });
  eq(entries.map(e => e.keys), [['守卫'], ['城门守卫', '门卫'], ['商贩'], ['约翰', '老约']], '关键词 = 名字 + 关键词／别名');
  ok(entries[0].content.includes('填写建议') && entries[3].content.includes('参考模板：城门守卫（dex00004）') && entries.every(e => !e.constant), '内容带建议、模板；按关键词触发，不常驻');
  const w = cardio.toWorldEntry(entries[3], 7);
  eq([w.uid, w.key, w.comment, w.disable, w.constant], [7, ['约翰', '老约'], '图鉴·具名：约翰', false, false], '转成独立世界书的条目');
});

await test('图鉴 5c：卡作者预置的模板备份成 backup 编号；改的是镜像，能还原；老副本拿卡里配置当原样', () => {
  const raw = dexRaw();
  const config = dexCfg();
  const backup = dex.presetBackup(raw);
  eq(Object.keys(backup), ['backup00003', 'backup00004', 'backup00005'], '编号换成 backup 前缀');
  eq([backup.backup00003.of, backup.backup00003.data.等级], ['dex00003', 3], '记着原来的编号，内容完整');
  eq(dex.presetBackup({ collections: [] }), {}, '没有预置模板：空');
  const card = dex.repairCardDex({});
  eq([dex.isPresetTemplate({ backup, config, id: 'dex00003' }), dex.isPresetTemplate({ backup: null, config, id: 'dex00003' }), dex.isPresetTemplate({ backup, config, id: 'dex00009' })], [true, true, false], '有备份、或卡里配置写了，都算预置的');
  eq(dex.presetChanged({ backup, config, card, id: 'dex00003' }), false, '没有镜像：没改过');
  const store = core.createStore();
  const t3 = dex.allTemplates({ store, config, card }).dex00003;
  const saved = dex.saveTemplate({ store, config, card, draft: { ...t3, data: { ...t3.data, 等级: 6 } }, original: t3.data, id: 'dex00003', scope: 'card', source: 'preset' });
  eq([saved.ok, card.templates.dex00003.data.等级, config.dex.templates.dex00003.data.等级], [true, 6, 3], '改预置的：存成这张卡通用里同编号的镜像，卡里配置不动');
  eq([dex.allTemplates({ store, config, card }).dex00003.data.等级, dex.presetChanged({ backup, config, card, id: 'dex00003' })], [6, true], '用的时候先用镜像；标出改过');
  const changedBackup = clone(backup);
  changedBackup.backup00003.data.等级 = 2; // 备份和卡里配置不一样时，以备份为准
  eq(dex.restorePresetTemplate({ backup: changedBackup, config, card, id: 'dex00003' }).ok, true, '还原');
  eq(card.templates.dex00003.data.等级, 2, '用备份的内容盖回镜像');
  dex.restorePresetTemplate({ backup: null, config, card, id: 'dex00003' });
  eq([card.templates.dex00003.data.等级, dex.presetChanged({ backup: null, config, card, id: 'dex00003' })], [3, false], '老副本没有备份：拿卡里配置的那份');
  eq(dex.restorePresetTemplate({ backup, config, card, id: 'dex00099' }).ok, false, '不是预置的：没法还原');
  ok(!('backup00003' in dex.allTemplates({ store, config, card })), '备份本身不出现在模板里（只读，只在还原时读）');
});

await test('图鉴 5c：具名重选、清空参考模板；和模板比出不一样的字段', () => {
  const config = dexCfg();
  const store = core.createStore();
  const s = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查'], 在场: true } } };
  core.onUpdateEnded({ store, config, before: { 人: {} }, after: s, floor: 1 });
  dex.dexOnUpdate({ store, config, stat: s, floor: 1 });
  eq(dex.setNamedTemplate({ store, scope: 'chat', collection: '人', key: 'char00001', template: 'dex00003' }).ok, true, '重选');
  eq(store.named.人.char00001.template, 'dex00003', '记下');
  dex.setNamedTemplate({ store, scope: 'chat', collection: '人', key: 'char00001', template: '' });
  eq(dex.getNamed(store, config, '人', 'char00001').template, '', '清空：不参考模板');
  const card = { templates: {}, named: { 人: { 老王: { name: '老王', data: { 名: '老王' }, template: '' } } } };
  eq([dex.setNamedTemplate({ card, scope: 'card', collection: '人', key: '老王', template: 'dex00005' }).cardChanged, card.named.人.老王.template], [true, 'dex00005'], '这张卡通用的具名按名字认');
  eq(dex.setNamedTemplate({ store, scope: 'chat', collection: '人', key: 'char00099', template: '' }).ok, false, '没有的具名');
  eq(dex.diffFromTemplate({ 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查'], 在场: true }, config.dex.templates.dex00004.data), ['名', '等级', '在场'], '值不一样、模板里没有的字段都标出来');
  eq(dex.diffFromTemplate({ 名: '约翰', 技能: ['盘查'], 身份: '守卫', 备注: { a: 1 }, 等级: 2 }, { 名: '', 技能: [], 身份: '  ', 备注: {}, 等级: null }), [], '模板里空着的项不算不一样（模板没给参考值）');
  eq(dex.diffFromTemplate({ 名: '约翰', 在场: false, 等级: 0 }, { 名: '', 在场: true, 等级: 3 }), ['在场', '等级'], '模板写了值（是／否、数字）照样比');
});

await test('图鉴 5c：资料库的图鉴页签——列表、改具名（核对不过不存）、改预置模板存成镜像并能还原、勾选做成模板、写进输入框、导出', async () => {
  const all = n => [n, ...n.children.flatMap(all)];
  const mk = tag => {
    const n = { tag, className: '', textContent: '', children: [], attrs: {}, listeners: {}, hidden: false, value: '', style: {}, disabled: false,
      append(...c) { n.children.push(...c.filter(x => x !== undefined && x !== null)); },
      replaceChildren(...c) { n.children = c.filter(x => x !== undefined && x !== null); },
      remove() { n.removed = true; }, focus() {},
      setAttribute(k, v) { n.attrs[k] = String(v); }, getAttribute(k) { return n.attrs[k]; },
      addEventListener(type, fn) { (n.listeners[type] ||= []).push(fn); },
      fire(type) { for (const fn of n.listeners[type] || []) fn({}); },
      classList: { toggle(c, on) { const s = new Set(n.className.split(' ').filter(Boolean)); if (on ?? !s.has(c)) s.add(c); else s.delete(c); n.className = [...s].join(' '); }, add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); }, contains(c) { return n.className.split(' ').includes(c); } } };
    return n;
  };
  const savedDoc = globalThis.document;
  globalThis.document = { createElement: mk };
  try {
    const config = dexCfg();
    const store = core.createStore();
    const s = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查'], 在场: true }, char00002: { 名: '杰克', 身份: '城门守卫', 等级: 3, 技能: [], 在场: true } }, 地: {} };
    core.onUpdateEnded({ store, config, before: { 人: {}, 地: {} }, after: s, floor: 2 });
    dex.dexOnUpdate({ store, config, stat: s, floor: 2 });
    const card = { templates: {}, named: { 人: { 老王: { name: '老王', aliases: ['王叔'], data: { 名: '老王', 身份: '商贩', 等级: 1, 技能: [], 在场: true }, template: '' } } } };
    const backup = dex.presetBackup(dexRaw());
    const calls = { edit: 0, input: [], exported: null, notes: [] };
    const hostApi = {
      load: () => ({ store, config, card, backup, schema: null, stat: s, active: true }),
      edit(fn) { calls.edit++; return fn(store, config, card) || {}; },
      toInput(text) { calls.input.push(text); },
      exportEntries(entries) { calls.exported = entries; },
      confirm: async () => true,
      notify: (level, text) => calls.notes.push(level + '：' + text),
      openArchive(key) { calls.archive = key; },
    };
    const box = mk('div');
    const page = dexPage.mountDexPage(box, hostApi);
    const texts = () => all(box).map(n => String(n.textContent)).filter(Boolean);
    eq(all(box).filter(n => n.className === 'mvk-group-title').map(n => n.textContent), ['模板 · 3', '具名 · 这段聊天 · 2', '具名 · 这张卡通用 · 1'], '列表分三组：模板、这段聊天的具名、这张卡通用的具名');
    ok(texts().some(t => t.startsWith('dex00003 · 卡作者预置')), '预置的模板写明来源');
    const btnOf = label => all(box).find(n => n.tag === 'button' && n.textContent === label && !n.hidden);
    const row = name => all(box).find(n => n.className === 'mvk-dex-top' && n.children[0].children[0].textContent === name);
    const inputOf = name => all(row(name)).find(n => n.tag === 'input' || n.tag === 'select' || n.tag === 'textarea');

    eq(page.open('char00001'), true, '从外面按编号打开具名');
    ok(texts().includes('约翰') && texts().some(t => t.includes('第 2 层登场')), '详情：名字、第几层登场');
    ok(all(row('等级')).some(n => String(n.textContent).startsWith('和模板不同（模板：4）')), '和参考的模板（城门守卫）不一样的字段标出来');
    inputOf('等级').value = '7'; inputOf('等级').fire('input');
    btnOf('保存修改').fire('click');
    eq([store.named.人.char00001.edited.等级, core.getArchived(store, '人', 'char00001').data.等级], [7, 5], '保存：另存一份，存档不动');
    ok(all(row('等级')).some(n => n.className === 'mvk-badge mvk-dex-changed' && n.textContent === '改过') && !all(row('身份')).some(n => n.className === 'mvk-badge mvk-dex-changed'), '改过的字段标「改过」，没改的不标');
    ok(btnOf('还原成原样') && btnOf('用现在的样子刷新'), '有「还原成原样」；刷新按钮不限次数');
    inputOf('等级').value = ''; inputOf('等级').fire('input');
    btnOf('保存修改').fire('click');
    eq(store.named.人.char00001.edited.等级, 7, '数字填空：不存');
    ok(texts().some(t => t.startsWith('等级：数字不对')) && texts().includes('没有保存，下面这些要改：'), '列出要改的地方，表单里改到一半的不丢');
    eq(inputOf('等级').value, '', '表单原样留着');
    const skill = row('技能');
    all(skill).find(n => n.tag === 'button' && n.textContent === '加一项').fire('click');
    const skillRows = all(skill).filter(n => n.className === 'mvk-dex-row');
    eq([skillRows.length, skillRows[1].children[0].className.includes('mvk-dex-blank')], [2, true], '列表能加一项；新加的空着、标黄');
    inputOf('等级').value = '8'; inputOf('等级').fire('input');
    all(skillRows[1]).find(n => n.tag === 'input').value = '剑术';
    btnOf('保存修改').fire('click');
    eq(store.named.人.char00001.edited.技能, ['盘查', '剑术'], '加的项存上了');
    const pick = all(box).find(n => n.tag === 'select' && n.attrs['aria-label'] === '参考哪个模板');
    eq(pick.value, 'dex00004', '参考模板的下拉框停在现在参考的那个');
    pick.value = ''; pick.fire('change');
    eq(store.named.人.char00001.template, '', '清空参考模板');
    btnOf('写进输入框').fire('click');
    eq(calls.input, ['【演变史：char00001 约翰】'], '写进输入框：演变史的触发词');
    btnOf('看演变史').fire('click');
    ok(all(box).some(n => n.tag === 'pre' && String(n.textContent).includes('<演变史>') && String(n.textContent).includes('约翰（char00001）')), '看演变史：就是放进提示词的那一段');
    btnOf('去存档里看').fire('click');
    eq(calls.archive, 'char00001', '去存档里看：交给资料库切到「存档」');
    btnOf('用现在的样子刷新').fire('click');
    await new Promise(r => setTimeout(r, 0));
    btnOf('用现在的样子刷新').fire('click');
    await new Promise(r => setTimeout(r, 0));
    eq([store.named.人.char00001.edited, !!btnOf('还原成原样')], [null, false], '刷新两次都行：变量里的样子和原样一样，就不算改过、没有还原按钮');
    inputOf('等级').value = '8'; inputOf('等级').fire('input');
    btnOf('保存修改').fire('click');
    btnOf('还原成原样').fire('click');
    await new Promise(r => setTimeout(r, 0));
    eq([store.named.人.char00001.edited, inputOf('等级').value], [null, '5'], '还原成原样');

    // 卡作者预置的模板：改了存成镜像，能还原
    page.open('dex00003');
    ok(texts().some(t => t.startsWith('这是卡作者预置的模板。改了会存成这张卡通用里的一份镜像')), '写明改的是镜像');
    inputOf('等级').value = '6'; inputOf('等级').fire('input');
    btnOf('保存').fire('click');
    eq([card.templates.dex00003.data.等级, config.dex.templates.dex00003.data.等级], [6, 3], '存成这张卡通用里的镜像，卡里配置不动');
    ok(all(box).some(n => n.className === 'mvk-badge' && n.textContent === '改过') && btnOf('还原成卡作者的'), '列表标「改过」，出现「还原成卡作者的」');
    btnOf('还原成卡作者的').fire('click');
    await new Promise(r => setTimeout(r, 0));
    eq([card.templates.dex00003.data.等级, !!btnOf('还原成卡作者的')], [3, false], '还原：用备份盖回');

    // 勾选做成模板
    const picks = all(box).filter(n => n.className === 'mvk-dex-pick');
    eq(picks.length, 2, '这段聊天的具名前面有勾选框');
    for (const p of picks) { p.checked = true; p.fire('change'); }
    btnOf('把勾选的 2 条做成模板').fire('click');
    ok(texts().includes('做成模板') && texts().some(t => t.includes('杰克（char00002）')), '草稿：第一条做底，别的放下面对照');
    all(box).find(n => n.attrs['aria-label'] === '模板名字').value = '北门守卫';
    btnOf('存成模板').fire('click');
    eq([store.dex.dex00006 && store.dex.dex00006.name, store.named.人.char00002.template], ['北门守卫', 'dex00006'], '存成模板，编号接着预置的往下排；勾选的具名改成参考它');
    ok(calls.notes.some(t => t.startsWith('success：模板已保存')), '提示保存好了');

    // 这张卡通用的具名
    page.open('card:人/老王');
    inputOf('等级').value = '2'; inputOf('等级').fire('input');
    btnOf('保存修改').fire('click');
    eq([card.named.人.老王.data.等级, card.named.人.老王.edited, card.named.人.老王.original.等级], [2, true, 1], '这张卡通用的具名也能改；第一次改时备份原样');
    ok(all(row('等级')).some(n => n.className === 'mvk-badge mvk-dex-changed') && btnOf('还原成原样'), '标「改过」，能还原');

    btnOf('导出成世界书条目').fire('click');
    eq([calls.exported.length, calls.exported.filter(e => e.comment.startsWith('图鉴·模板')).length], [7, 4], '导出：4 个模板 + 3 条具名');
    const searchBox = all(box).find(n => n.className === 'mvk-search');
    searchBox.value = '王叔'; searchBox.fire('input');
    eq(all(box).filter(n => n.className === 'mvk-group-title').map(n => n.textContent), ['具名 · 这张卡通用 · 1'], '按别名找');
    eq(calls.notes.filter(t => t.startsWith('error')), [], '过程中没有报错');
    page.destroy();
    eq(box.children.length, 0, '收走');

    // 自动存档关着（有配置、没打开）：这段聊天的只能看，这张卡通用的照常能改（12-12 实机发现：原来看着能改，点保存说「没有具名图鉴」）
    const box2 = mk('div');
    const lockedHost = { ...hostApi, load: () => ({ store, config, card, backup, schema: null, stat: s, active: false }), edit(fn) { calls.edit++; return fn(core.createStore(), null, card) || {}; } };
    const page2 = dexPage.mountDexPage(box2, lockedHost);
    const all2 = () => all(box2);
    ok(all2().some(n => n.className === 'mvk-note mvk-dex-state' && String(n.textContent).startsWith('这张卡没开自动存档：这段聊天的图鉴') && !n.hidden), '上面写明这段聊天的只能看');
    eq(all2().filter(n => n.className === 'mvk-dex-pick').length, 0, '不给勾选做模板');
    page2.open('char00002');
    const btn2 = label => all2().find(n => n.tag === 'button' && n.textContent === label && !n.hidden);
    ok(!btn2('保存修改') && !btn2('用现在的样子刷新') && !btn2('让模型校正') && btn2('看演变史') && btn2('去存档里看'), '这段聊天的具名：没有保存、刷新、校正，能看演变史、去存档');
    ok(all2().filter(n => n.tag === 'input' || n.tag === 'textarea').every(n => n.disabled || n.className === 'mvk-search'), '表单锁住');
    page2.open('card:人/老王');
    const edits = calls.edit;
    btn2('保存修改').fire('click');
    eq(calls.edit, edits + 1, '这张卡通用的照常能保存');
    page2.destroy();
  } finally {
    globalThis.document = savedDoc;
  }
});

await test('5d 模型接口：三种来源（酒馆当前的、连接配置、自己填写）；密钥只在浏览器存储里，存设置时去掉，报错里换成 ***', async () => {
  const calls = [];
  let saved = {};
  const store = new Map();
  const storage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const fakeCtx = {
    generateRaw: async o => { calls.push(['raw', o]); return '当前的回复'; },
    ConnectionManagerRequestService: {
      getSupportedProfiles: () => [{ id: 'p1', name: '便宜的', api: 'openai', model: 'm-small' }],
      sendRequest: async (id, messages, max, opts) => { calls.push(['profile', id, messages, max, opts.stream]); return { content: '配置的回复', reasoning: '' }; },
    },
  };
  const fetchImpl = async (url, init) => {
    calls.push(['fetch', url, init.headers.Authorization, JSON.parse(init.body).model]);
    return { ok: false, status: 401, text: async () => 'bad key sk-SECRET-123 rejected' };
  };
  const mc = modelShell.createModelCaller({ ctx: () => fakeCtx, getSettings: () => saved, storage, fetchImpl });
  eq(modelShell.normalizeModelSettings({}).mode, 'profile', '默认是酒馆里保存的连接配置');
  eq(mc.describe(), '酒馆当前连着的模型（连接配置还没选，选好之前先用它）', '还没选配置时写明先用当前的');
  eq(await mc.call({ system: '系统', prompt: '问' }), '当前的回复', '还没选连接配置时：先用酒馆当前连着的模型');
  eq(calls[0], ['raw', { systemPrompt: '系统', prompt: '问' }], '用 generateRaw，系统提示词和问题分开传');
  saved = { mode: 'current' };
  eq(await mc.call({ prompt: 'x' }), '当前的回复', '选了「酒馆当前连着的模型」');
  calls.splice(1);
  saved = { mode: 'profile', profileId: 'gone' };
  eq(mc.describe(), '连接配置（选的那个找不到了，请重新选）', '选的配置被删了时说清楚');
  calls.splice(1);
  saved = { mode: 'profile', profileId: 'p1', maxTokens: 900 };
  eq(await mc.call({ system: 's', prompt: 'q' }), '配置的回复', '连接配置：取回复的 content');
  eq(calls[1], ['profile', 'p1', [{ role: 'system', content: 's' }, { role: 'user', content: 'q' }], 900, false], '按选的配置、带系统消息、不用流式、用设的最大长度');
  eq(mc.describe(), '连接配置「便宜的」（m-small）', '界面上写用的是哪个');
  saved = { mode: 'custom', url: 'https://x.example/v1', model: 'm1' };
  eq(mc.setKey('sk-SECRET-123'), true, '密钥存进浏览器存储');
  let err = '';
  try { await mc.call({ prompt: 'q' }); } catch (e) { err = e.message; }
  eq(calls[2], ['fetch', 'https://x.example/v1/chat/completions', 'Bearer sk-SECRET-123', 'm1'], '自己填写：密钥只用在请求头里');
  ok(err.includes('401') && !err.includes('sk-SECRET-123') && err.includes('***'), '报错里的密钥换成 ***');
  const stored = modelShell.storableModelSettings({ ...saved, apiKey: 'sk-SECRET-123', key: 'x' });
  ok(!JSON.stringify(stored).includes('sk-SECRET'), '要存进扩展设置的那份不带密钥');
  eq(Object.keys(stored), ['mode', 'profileId', 'url', 'model', 'maxTokens'], '只存这几项');
  eq(modelShell.normalizeModelSettings({ mode: '乱写', maxTokens: 3 }).mode, 'profile', '坏的设置换成默认');
  mc.setKey('');
  eq(mc.hasKey(), false, '清掉密钥');
  const broken = modelShell.createModelCaller({ ctx: () => ({ ConnectionManagerRequestService: { getSupportedProfiles() { throw new Error('Connection Manager is not available'); } } }), getSettings: () => ({ mode: 'profile' }), storage });
  eq(broken.profiles(), { ok: false, reason: 'Connection Manager is not available', list: [] }, '连接配置扩展停用时不报错、说明原因');
});

await test('5d 校正：认 MVU 指令（单引号、三个参数、列表、删、加）；在副本上执行；核对标出路径不对、没效果、类型不对', () => {
  const text = [
    '我改了两处。',
    '<UpdateVariable>',
    "_.set('人.char00001.等级', 6);//等级偏低",
    '_.set("人.char00001.身份", "城门守卫", "守卫队长");//升职',
    "_.set('人.char00001.技能', ['盘查', '剑术']);",
    "_.add('人.char00001.等级', 1);",
    "_.set('人.char00002.等级', 9);//别人",
    "_.set('人.char00001.名', '约翰');",
    "_.set('人.char00001.在场', '是');",
    "_.set('人.char00001.等级', ",
    '</UpdateVariable>',
  ].join('\n');
  const block = ask.extractCommandBlock(text);
  ok(block.startsWith("_.set('人.char00001.等级'") && !block.includes('我改了'), '只取指令块里面的');
  const cmds = ask.parseCommands(block);
  eq(cmds.map(c => c.op), ['set', 'set', 'set', 'add', 'set', 'set', 'set', 'set'], '认出 8 条（最后一条没写完）');
  eq([cmds[0].path, cmds[0].args, cmds[0].reason], [['人', 'char00001', '等级'], [6], '等级偏低'], '路径、值、原因');
  eq(cmds[1].args, ['城门守卫', '守卫队长'], '三个参数的写法');
  eq(cmds[2].args[0], ['盘查', '剑术'], '单引号的列表也认');
  ok(cmds[7].error, '没写完的标出错');
  const objPath = ['人', 'char00001'];
  const root = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查'], 在场: true } } };
  const run = ask.commandsUnder(cmds, objPath);
  eq(run.length, 6, '不在这个对象下面的、出错的不执行');
  const r = ask.applyCommands(root, run);
  eq(root.人.char00001.等级, 5, '原来那份不动（在副本上执行）');
  eq(r.result.人.char00001, { 名: '约翰', 身份: '守卫队长', 等级: 7, 技能: ['盘查', '剑术'], 在场: '是' }, '执行结果');
  const c = ask.checkCorrection({ objPath, cmds, rootBefore: root, rootAfter: r.result, errors: r.errors });
  eq(c.changed, ['身份', '等级', '技能', '在场'], '改了哪几项');
  const msg = c.issues.map(i => `${i.level}|${i.message}`);
  ok(msg.some(m => m.startsWith('error|路径不在这个对象')), '别的对象的指令标出来');
  ok(msg.some(m => m === 'warn|没有效果：新值和原来一样'), '没效果的标出来');
  ok(msg.some(m => m.startsWith('error|类型不能改')), '类型不对的标出来（是／否写成了文字）');
  ok(c.issues.some(i => i.level === 'error' && i.message === '括号没有闭合') === false && cmds[7].error === '括号没有闭合', '没闭合的那条单独标');
  const empty = ask.checkCorrection({ objPath, cmds: [], rootBefore: root, rootAfter: root });
  eq([empty.changed, empty.issues[0].message], [[], '没有认出任何指令（模型可能觉得不用改，或者格式不对）'], '什么都没认出也给玩家看');
  const bad = ask.applyCommands(root, ask.parseCommands("_.set('人.char00009.等级', 1); _.add('人.char00001.名', 1); _.delete('人.char00001.技能', '剑术');"));
  eq(bad.errors.map(e => e.message), ['路径不对：人.char00009 不存在', '_.add 只能给数字加减', '列表里没有要删的这一项'], '执行时的错误');
  eq(ask.joinPath(['人', 'a.b', 'x']), '人["a.b"].x', '路径段里有点时用方括号拼回去');
});

await test('5d 调用模型的模板化、校正：请求里只有选中的对象和字段类型；回的草稿按第一条的字段整理，问题列出来不偷偷改', () => {
  const entries = [{ key: 'char00001', name: '约翰', data: { 名: '约翰', 等级: 5, 技能: ['盘查'], 在场: true } }, { key: 'char00002', name: '杰克', data: { 名: '杰克', 等级: 3, 技能: [], 在场: true } }];
  const req = ask.buildTemplateAsk({ collection: '人', label: '人物', entries });
  ok(req.prompt.includes('- 等级：数字') && req.prompt.includes('共 2 条') && req.prompt.includes('杰克（char00002）'), '请求里有字段类型和每一条');
  ok(req.system.includes('归纳共通的部分') && req.system.includes('填写建议') && req.system.includes('不要留空'), '要求：去个人化、写建议、归纳、别留空');
  eq(req.over, false, '不长不提醒');
  eq(ask.buildTemplateAsk({ collection: '人', entries: [{ key: 'a', name: 'a', data: { 文: 'x'.repeat(130000) } }] }).over, true, '超过 3 万 token 提醒（不截断）');
  const reply = '好的\n```json\n{"name":"守卫","keywords":["守卫","卫兵"],"data":{"名":"","等级":"3-6","技能":["盘查"],"外号":"x"},"hints":{"名":"西式名","等级":"3–6"}}\n```';
  const p = ask.parseTemplateReply(reply, entries[0].data);
  eq(p.draft.data, { 名: '', 等级: '3-6', 技能: ['盘查'], 在场: true }, '按第一条的字段整理：漏了的用第一条补，多的丢掉，类型不对的照原样放');
  eq([p.draft.name, p.draft.keywords, p.draft.hints.技能], ['守卫', ['守卫', '卫兵'], ''], '名字、关键词、建议');
  ok(p.notes.some(t => t.includes('漏了字段「在场」')) && p.notes.some(t => t.includes('多写了字段「外号」')) && p.notes.some(t => t.startsWith('「等级」的类型不对')) && p.notes.some(t => t.includes('没有填写建议：技能、在场')), '问题都列出来');
  eq(ask.parseTemplateReply('我不知道', entries[0].data).ok, false, '回的不是 JSON：不能用，原话交给页面显示');
  const c = ask.buildCorrectAsk({ path: ['人', 'char00001'], name: '约翰', data: entries[0].data, template: { name: '守卫', data: { 等级: 4 }, hints: { 等级: '3–6' } }, note: '等级太低', mode: 'regen' });
  ok(c.system.includes("_.set('人.char00001.某个字段'") && c.system.includes('重新生成') && c.prompt.includes('- 等级：3–6') && c.prompt.includes('玩家说哪里不对：等级太低'), '校正请求：路径、力度、模板建议、玩家的话');
  ok(ask.buildCorrectAsk({ path: ['人', 'x'], data: {}, mode: 'fix' }).system.includes('只改明显不合理'), '「校正」只改不合理的');
});

await test('5d 校正写进最新一层后记「校正写入」节点；没变的不记', () => {
  const config = dexCfg();
  const store = core.createStore();
  const s = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: [], 在场: true } }, 地: {} };
  core.onUpdateEnded({ store, config, before: { 人: {}, 地: {} }, after: s, floor: 4 });
  const fixed = clone(s);
  fixed.人.char00001.等级 = 6;
  const r = core.recordCorrect({ store, config, stat: fixed, floor: 4, targets: [{ collection: '人', key: 'char00001' }, { collection: '人', key: 'char00009' }] });
  eq(r.changed, [{ collection: '人', key: 'char00001' }], '只记变了的、在变量里的');
  const now = core.getArchived(store, '人', 'char00001');
  eq([now.reason, now.data.等级, now.floor], ['correct', 6, 4], '原因是校正、记在那一层');
  eq(core.recordCorrect({ store, config, stat: fixed, floor: 4, targets: [{ collection: '人', key: 'char00001' }] }).changed, [], '再记一次：没变不记');
  eq(view.REASON_LABELS ? view.REASON_LABELS.correct : '校正写入', '校正写入', '查看页上写「校正写入」');
});

await test('5d 图鉴页：让模型做成模板（草稿进编辑框、原话给看、确认才存）；让模型校正（预览改前改后、确认才存进图鉴）', async () => {
  const all = n => [n, ...n.children.flatMap(all)];
  const mk = tag => {
    const n = { tag, className: '', textContent: '', children: [], attrs: {}, listeners: {}, hidden: false, value: '', style: {}, disabled: false, checked: false,
      append(...c) { n.children.push(...c.filter(x => x !== undefined && x !== null)); },
      replaceChildren(...c) { n.children = c.filter(x => x !== undefined && x !== null); },
      remove() { n.removed = true; }, focus() {},
      setAttribute(k, v) { n.attrs[k] = String(v); }, getAttribute(k) { return n.attrs[k]; },
      addEventListener(type, fn) { (n.listeners[type] ||= []).push(fn); },
      fire(type) { for (const fn of n.listeners[type] || []) fn({}); },
      classList: { toggle(c, on) { const s = new Set(n.className.split(' ').filter(Boolean)); if (on ?? !s.has(c)) s.add(c); else s.delete(c); n.className = [...s].join(' '); }, add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); }, contains(c) { return n.className.split(' ').includes(c); } } };
    return n;
  };
  const tick = () => new Promise(r => setTimeout(r, 0));
  const savedDoc = globalThis.document;
  globalThis.document = { createElement: mk };
  try {
    const config = dexCfg();
    const store = core.createStore();
    const s = { 人: { char00001: { 名: '约翰', 身份: '城门守卫', 等级: 5, 技能: ['盘查'], 在场: true }, char00002: { 名: '杰克', 身份: '城门守卫', 等级: 3, 技能: [], 在场: true } }, 地: {} };
    core.onUpdateEnded({ store, config, before: { 人: {}, 地: {} }, after: s, floor: 2 });
    dex.dexOnUpdate({ store, config, stat: s, floor: 2 });
    const card = { templates: {}, named: {} };
    const asked = [];
    const replies = [
      '```json\n{"name":"巡夜人","keywords":["巡夜"],"data":{"名":"","身份":"巡夜人","等级":4,"技能":["巡逻"],"在场":true},"hints":{"名":"西式名","身份":"写职务","等级":"3–6","技能":"1–2 个","在场":"新登场写 true"}}\n```',
      "等级偏低。\n<UpdateVariable>\n_.set('人.char00001.等级', 6);//守卫队长该高一点\n_.set('人.char00002.等级', 9);\n</UpdateVariable>",
    ];
    const notes = [];
    const hostApi = {
      load: () => ({ store, config, card, backup: null, schema: null, stat: s, active: true }),
      edit(fn) { return fn(store, config, card) || {}; },
      toInput() {}, exportEntries() {}, openArchive() {},
      confirm: async () => true,
      notify: (level, text) => notes.push(level + '：' + text),
      askModel: async a => { asked.push(a); return replies.shift(); },
      modelLabel: () => '测试模型',
    };
    const box = mk('div');
    const page = dexPage.mountDexPage(box, hostApi);
    const texts = () => all(box).map(n => String(n.textContent)).filter(Boolean);
    const btnOf = label => all(box).find(n => n.tag === 'button' && n.textContent === label && !n.hidden);
    for (const cb of all(box).filter(n => n.className === 'mvk-dex-pick')) { cb.checked = true; cb.fire('change'); }
    btnOf('让模型把这 2 条做成模板').fire('click');
    await tick(); await tick();
    eq(asked.length, 1, '问了一次模型');
    ok(asked[0].prompt.includes('约翰（char00001）') && asked[0].prompt.includes('杰克（char00002）') && !asked[0].prompt.includes('聊天'), '发的是勾选的两条');
    ok(texts().includes('做成模板（模型写的草稿）') && all(box).some(n => n.tag === 'pre' && String(n.textContent).includes('"巡夜人"')), '草稿进编辑框，模型的原话放在下面');
    eq(all(box).find(n => n.attrs['aria-label'] === '模板名字').value, '巡夜人', '模型起的名字填好了');
    eq(Object.keys(store.dex).length, 0, '没确认之前不存');
    btnOf('存成模板').fire('click');
    const tid = Object.keys(store.dex)[0];
    eq([store.dex[tid].name, store.dex[tid].data.等级, store.dex[tid].hints.等级, store.named.人.char00001.template], ['巡夜人', 4, '3–6', tid], '确认后存成模板，两条具名改成参考它');

    page.open('char00001');
    btnOf('让模型校正').fire('click');
    ok(texts().some(t => t.startsWith('让模型校正「约翰」')) && !texts().some(t => t.startsWith('最新一层变量里的它')), '外壳没给「写进变量」时只能改图鉴里这条');
    all(box).find(n => n.attrs['aria-label'] === '哪里不对').value = '等级太低';
    all(box).find(n => n.attrs['aria-label'] === '哪里不对').fire('input');
    btnOf('发给模型').fire('click');
    await tick(); await tick();
    ok(asked[1].prompt.includes('玩家说哪里不对：等级太低') && asked[1].prompt.includes(`参考模板「巡夜人」`), '校正请求带上玩家的话和参考模板');
    const cmdBox = all(box).find(n => n.attrs['aria-label'] === '更新指令（可以改）');
    ok(cmdBox.value.startsWith("_.set('人.char00001.等级', 6)"), '指令放进可以改的框里');
    btnOf('预览').fire('click');
    await tick();
    ok(texts().includes('会改这几项：等级') && texts().some(t => t.includes('路径不在这个对象')), '预览：会改哪几项；别的对象的指令标出来');
    ok(!store.named.人.char00001.edited, '预览不存');
    btnOf('存进图鉴').fire('click');
    eq([store.named.人.char00001.edited.等级, core.getArchived(store, '人', 'char00001').data.等级], [6, 5], '确认后存进图鉴；存档、变量不动');
    ok(notes.some(t => t.startsWith('success：校正存进图鉴了')), '提示存好了');
    page.destroy();
  } finally {
    globalThis.document = savedDoc;
  }
});

await test('5e 原生 MVU 卡：三选一（第 14 条起③能选）；让模型写适配配置（只发结构轮廓、原话给看、核对过才存，选②时去掉记事）；①列出像记事的字段和写到它的世界书条目', async () => {
  const all = n => [n, ...n.children.flatMap(all)];
  const mk = tag => {
    const n = { tag, className: '', textContent: '', children: [], attrs: {}, listeners: {}, hidden: false, value: '', disabled: false, checked: false,
      append(...c) { n.children.push(...c.filter(x => x !== undefined && x !== null)); },
      prepend(...c) { n.children.unshift(...c.filter(x => x !== undefined && x !== null)); },
      replaceChildren(...c) { n.children = c.filter(x => x !== undefined && x !== null); },
      setAttribute(k, v) { n.attrs[k] = String(v); },
      addEventListener(type, fn) { (n.listeners[type] ||= []).push(fn); },
      fire(type) { for (const fn of n.listeners[type] || []) fn({}); } };
    return n;
  };
  const el = (tag, cls, txt) => { const n = mk(tag); if (cls) n.className = cls; if (txt !== undefined && txt !== null) n.textContent = String(txt); return n; };
  const button = (label, fn) => { const b = el('div', 'menu_button', label); b.setAttribute('role', 'button'); b.addEventListener('click', fn); return b; };
  const help = parts => { const d = el('details'); d.append(el('summary', '', '说明'), ...parts.map(p => (typeof p === 'string' ? el('div', '', p) : p))); return d; };
  const tick = () => new Promise(r => setTimeout(r, 0));
  const choices = {};
  const saved = [];
  const asked = [];
  const stat = { 角色: { 艾莉娅: { 身份: '船长', 好感: 5, 在场: true }, 卡尔: { 身份: '水手', 好感: 1, 在场: false } }, 剧情: { 近期事件: ['开船'], 伏笔: {} } };
  const reply = '我觉得角色是集合。\n```json\n{"name":"原生卡","collections":[{"id":"角色","path":"角色","label":"角色","nameField":"","presence":{"field":"在场","absentValues":[false]},"matchKey":true}],"notes":{"path":"记事"}}\n```';
  const block = native.createNativeBlock({
    el, button, help, toast: () => {}, confirm: async () => true,
    askModel: async a => { asked.push(a); return reply; }, modelLabel: () => '测试模型',
    getChoice: id => choices[id] || '', setChoice: (id, c) => { choices[id] = c; },
    saveConfig: (id, config) => { saved.push({ id, config }); return { ok: true, errors: [] }; },
  });
  const texts = () => all(block.node).map(n => String(n.textContent)).filter(Boolean);
  const btnOf = label => all(block.node).find(n => n.attrs.role === 'button' && n.textContent === label);
  const entries = [{ comment: '更新规则', content: '每轮往 近期事件 里加一条', enabled: true }, { comment: '无关', content: '天气', enabled: true }];
  const v = { cardId: '原生.png', card: { name: '原生卡' }, native: true, current: true, stat, config: null, entries };
  block.render({ ...v, native: false });
  eq(block.node.hidden, true, '不是原生卡时藏着');
  block.render(v);
  ok(!block.node.hidden && texts().includes('还没有适配配置：插件不会给这张卡存档。'), '原生卡：写明还没适配');
  const radios = all(block.node).filter(n => n.tag === 'input' && n.type === 'radio');
  eq(radios.map(r => [r.value, r.disabled]), [['disable', false], ['structure', false], ['assistant', false]], '三选一，③能选了（第 14 条）');
  radios[0].checked = true; radios[0].fire('change');
  eq(choices['原生.png'], 'disable', '选择存下来');
  ok(texts().some(t => t.startsWith('· 剧情.近期事件：像「摘要」，世界书里写到它的条目：更新规则')) && texts().some(t => t.startsWith('· 剧情.伏笔：像「未了结」，世界书里没有条目写到它')), '①：列出像记事的字段和写到它的条目');
  const radios2 = all(block.node).filter(n => n.tag === 'input' && n.type === 'radio');
  radios2[1].checked = true; radios2[1].fire('change');
  btnOf('让模型写适配配置').fire('click');
  await tick(); await tick();
  ok(asked[0].prompt.includes('变量库结构轮廓') && !asked[0].prompt.includes('开船") && false'), '发的是结构轮廓');
  ok(texts().includes('模型写好了，核对通过（还没保存）') && all(block.node).some(n => n.className === 'mvk-con-pre' && n.textContent.includes('我觉得角色是集合')), '核对结果和模型的原话都给看');
  const editor = all(block.node).find(n => n.attrs['aria-label'] === '适配配置（JSON）');
  ok(!JSON.parse(editor.value).notes, '选②：编辑框里的配置去掉了记事');
  eq(saved.length, 0, '没点保存之前不存');
  editor.value = '{坏的'; btnOf('核对').fire('click');
  ok(texts().some(t => t.startsWith('· 错误：不是合法的 JSON')), '手改坏了：核对指出来');
  btnOf('保存').fire('click');
  await tick();
  eq(saved.length, 0, '有错误不存');
  editor.value = reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
  btnOf('保存').fire('click');
  await tick(); await tick();
  eq([saved.length, saved[0].config.collections[0].path, 'notes' in saved[0].config], [1, '角色', false], '核对通过才存；选②存的时候也去掉记事');
  eq(native.describeConfig({ collections: [{ id: 'a', label: '角色', path: '角色' }], notes: { path: '记事' } }), '适配配置里有 1 个对象集合：角色（角色）；记事在「记事」。', '给人看的配置摘要');
  const many = Array.from({ length: 9 }, (_, i) => ({ name: `条目${i}`, enabled: i % 3 !== 0 }));
  eq(native.mentionText(many), '，世界书里写到它的条目：条目1、条目2、条目4、条目5、条目7、条目8 等，共 9 条（3 条停用中）', '写到字段的条目多了只列 6 条（开着的在前），说总数');
  eq([native.mentionText([]), native.mentionText([{ name: 'A', enabled: false }])], ['，世界书里没有条目写到它', '，世界书里写到它的条目：A（停用中）'], '没有、少的时候照常列');
});


// ───────── 第 23 条：必装（核心 + 基础字段），按版块组装（readSections 在 v0.4 那一段开头定义） ─────────
// 结构签名：规则里第一个代码块，每行「名字（类型）：record<编号,{ 字段; 字段:… }>」或「名字：{ … }」
const signatureOf = rules => {
  const block = /```\n([\s\S]*?)\n```/.exec(rules.replace(/\r/g, ''))[1];
  const out = {};
  for (const line of block.split('\n')) {
    const m = /^([^（：]+)(?:（[^）]*）)?：(.*)$/.exec(line.trim());
    if (!m) continue;
    const body = /\{(.*)\}/.exec(m[2]);
    if (!body) { out[m[1]] = null; continue; }
    // 顶层按「;」分；字段名是冒号、括号之前那一段
    let depth = 0, cur = '';
    const parts = [];
    for (const ch of body[1]) {
      if (ch === '{' || ch === '(' || ch === '（') depth++;
      if (ch === '}' || ch === ')' || ch === '）') depth--;
      if (ch === ';' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    parts.push(cur);
    out[m[1]] = parts.map(p => p.trim().split(/[:(（]/)[0].trim()).filter(Boolean);
  }
  return out;
};

// 版块结构真跑（Zod 3 没有 prefault，用 default 顶替）
const runSections = code => {
  const proto = zodLib.ZodType.prototype;
  if (!Object.prototype.hasOwnProperty.call(proto, 'prefault')) proto.prefault = proto.default;
  let registered = null;
  const body = code.replace(/^const \{ registerMvuSchema \} = await \(async \(\) => \{[\s\S]*?\n\}\)\(\);\n/m, '').replace(/^import [^\n]+\n/m, '');
  new Function('z', 'registerMvuSchema', '$', body)(zodLib, s => { registered = s; }, fn => fn());
  ok(registered, '结构注册了');
  return registered;
};

await test('必装：按版块拼出结构、初始变量、面板；每个版块一条规则、一条关着的 [mvu_kit] 条目', async () => {
  const files = await readSections('必装');
  eq(files.sections.map(s => s.id), ['核心', '基础', '通用规则'], '清单里的两个版块，加上可选的通用规则');
  const parts = mvu.assembleSections('必装', files, { withRules: false });
  checkSyntax(parts.schema, 'core23');
  eq(Object.keys(parts.initVar), ['当前场景', '世界', '世界法则', '主角', '角色', '技能', '物品', '事项', '地点', '势力', '据点', '群组', '载具', '特定名词', '记事'], '初始变量：基础在前、记事在最后');
  eq(status.checkLayout(parts.panel), [], '拼出来的面板合格');
  eq(parts.panel.sections.slice(-2).map(s => s.path), ['记事.未了结', '记事'], '核心的面板放最后');
  for (const s of parts.panel.sections) ok(status.getPath(parts.initVar, s.path) !== undefined, `面板里的「${s.path}」在初始变量里`);
  const built = mvu.buildMvuComponents('必装', files, { parseYaml: kitParse, withRules: false });
  const names = built.components.entries.map(e => e.comment);
  eq(names, ['[InitVar][存档插件]初始变量', '[存档插件]当前变量', '[mvu_update][存档插件]变量更新规则·核心', '[mvu_update][存档插件]变量更新规则·基础字段', '[mvu_update][存档插件]变量输出格式', '[mvu_kit][存档插件]核心', '[mvu_kit][存档插件]基础字段'], '世界书条目');
  const byName = n => built.components.entries.find(e => e.comment === n);
  ok(byName('[mvu_kit][存档插件]核心').enabled === false && byName('[mvu_kit][存档插件]基础字段').enabled === false && byName('[mvu_kit][存档插件]核心').constant === false, '作者参数条目关着（不发给模型）');
  const coreRules = byName('[mvu_update][存档插件]变量更新规则·核心').content;
  ok(coreRules.includes(files.recordRules.trim()) && !coreRules.includes('{{'), '核心规则里填进了共用的记事规则');
  ok(!byName('[mvu_update][存档插件]变量更新规则·基础字段').content.includes('{{'), '基础规则没有占位符');
  eq([built.authorEntries, built.components.scripts.length, built.components.regexes.length], [true, 2, 4], '作者参数走条目；脚本、正则照旧');
  ok(built.components.scripts[0].content.includes('await (async () =>') && !/^import /m.test(built.components.scripts[0].content), '结构适配器换成按镜像加载');
  // 同一个版块在几套预设里一字不差：现在只有必装用；记事一段和旧三套一字不差
  const block = text => /\/\/ @记事:begin[\s\S]*?\/\/ @记事:end/.exec(text.replace(/\r/g, ''))[0];
  eq(parts.initVar.记事, {...JSON.parse(oldPreset('仅记录').initVar).记事, 经历:{}}, '原四项不变，新增空经历');
  let bad = '';
  try { mvu.buildMvuComponents('必装', { ...files, sections: files.sections.map(s => (s.id === '基础' ? { ...s, kit: '角色:\n  名字字段: 名称\n' } : s)) }, { parseYaml: kitParse }); } catch (e) { bad = e.message; }
  ok(bad.includes('作者参数有问题') && bad.includes('名字字段'), `作者参数写错就不装：${bad}`);
  let miss = '';
  try { mvu.assembleSections('必装', { ...files, sections: files.sections.slice(0, 1) }); } catch (e) { miss = e.message; }
  ok(miss.includes('版块文件不全'), '少了版块不组装');
});

await test('必装：作者参数（[mvu_kit]）解析出的配置——编号前缀、地点按层级、只有物品技能载具跟着持有者走', async () => {
  const files = await readSections('必装');
  const built = mvu.buildMvuComponents('必装', files, { parseYaml: kitParse, withRules: false });
  const c = core.normalizeConfig(built.adapterConfig);
  eq(c.errors, [], '配置检查通过');
  const cols = Object.fromEntries(c.config.collections.map(x => [x.id, x]));
  eq(Object.keys(cols), ['总结', '大总结', '未了结', '经历', '世界', '世界法则', '角色', '技能', '物品', '事项', '地点', '势力', '据点', '群组', '载具', '特定名词'], '集合');
  eq(Object.fromEntries(Object.entries(cols).map(([k, x]) => [k, x.uid.prefix])), { 总结: 'sum', 大总结: 'evt', 未了结: 'open', 经历: 'exp', 世界: 'world', 世界法则: 'law', 角色: 'char', 技能: 'skill', 物品: 'item', 事项: 'task', 地点: 'loc', 势力: 'fac', 据点: 'base', 群组: 'grp', 载具: 'veh', 特定名词: 'term' }, '编号前缀照 §9.25.9');
  eq(cols.地点.uid.by, { field: '层级', map: { 洲际: 'cont', 疆域: 'terr', 省际: 'prov', 城市: 'city', 乡镇: 'town', 城区: 'area', 街道: 'street', 场所: 'loc', 位置: 'zone' } }, '地点按层级换前缀');
  eq(Object.entries(cols).filter(([, x]) => x.ownerField).map(([k]) => k), ['技能', '物品', '载具'], '跟着持有者走的只有技能、物品、载具（角色、地点的归属只用来读关系）');
  eq(Object.entries(cols).filter(([, x]) => x.presence).map(([k]) => k), ['未了结', '角色', '技能', '物品', '事项', '载具'], '常驻型才有活跃开关；按需型、引用型这一版留在变量里');
  eq(Object.entries(cols).filter(([, x]) => x.onDemand).map(([k]) => k), ['地点', '势力', '据点', '群组'], '按需型：地点、势力、据点、群组（§9.25.16）');
  eq(c.config.onDemand, { keepPaths: ['当前场景.当前地点', '主角.归属', '当前场景.我方', '当前场景.敌方'], keepOwner: '主角', herePath: '当前场景.当前地点', locationField: '所在地', limit: 10, remind: 10 }, '按需型的插件设置（写在核心的 [mvu_kit] 里）');
  eq(cols.角色.aliasFields, ['公开名号', '私人称呼'], '角色用公开名号和私人称呼认人');
  eq([c.config.sweep, c.config.mirror, c.config.notes.path, c.config.backupInterval], ['user', true, '记事', 20], '插件设置照旧预设');
  if (!zodLib) return;
  const S = runSections(built.components.scripts[0].content);
  const obj = path => S.parse({ [path]: { x00001: {} } })[path].x00001;
  for (const x of c.config.collections) {
    const fields = x.path.startsWith('记事.') ? Object.keys(S.parse({ 记事: { [x.path.slice(3)]: { k: {} } } }).记事[x.path.slice(3)].k) : Object.keys(obj(x.path));
    for (const f of [x.nameField, ...x.aliasFields, x.ownerField, x.presence && x.presence.field, ...(x.briefFields || []), x.uid.by && x.uid.by.field].filter(Boolean)) ok(fields.includes(f), `「${x.id}」用到的字段「${f}」在结构里`);
  }
});

await test('必装：结构真跑一遍；结构签名、规则里的模板都和结构一字不差（本机有 Zod 时）', async () => {
  if (!zodLib) return;
  const files = await readSections('必装');
  const parts = mvu.assembleSections('必装', files, { withRules: false });
  const S = runSections(parts.schema);
  eq(S.parse(parts.initVar), parts.initVar, '初始变量通过校验且原样不变');
  eq(Object.keys(S.parse({})), Object.keys(parts.initVar), '空变量会被补出每一块，记事在最后');
  // 签名 ↔ 结构
  const keysOf = name => {
    if (name === '当前场景' || name === '主角') return Object.keys(S.parse({})[name]);
    if (['总结', '大总结', '未了结', '经历'].includes(name)) return Object.keys(S.parse({ 记事: { [name]: { k: {} } } }).记事[name].k);
    return Object.keys(S.parse({ [name]: { x00001: {} } })[name].x00001);
  };
  for (const s of files.sections.filter(x => x.id !== '通用规则')) {
    const sig = signatureOf(s.rules);
    ok(Object.keys(sig).length > 0, `「${s.id}」规则开头有结构签名`);
    for (const [name, fields] of Object.entries(sig)) {
      if (fields === null) continue; // 摘要是列表，没有字段
      eq(fields, keysOf(name), `「${s.id}」签名里的「${name}」和结构一字不差（顺序也一样）`);
    }
  }
  eq(Object.keys(signatureOf(files.sections[1].rules)), ['当前场景', '世界', '世界法则', '主角', '角色', '技能', '物品', '事项', '地点', '势力', '据点', '群组', '载具', '特定名词'], '基础版块每一块都有签名');
  // 规则里的 insert 模板：照模板写出来的对象一项不多一项不少
  const tpls = [...files.sections[1].rules.replace(/\r/g, '').matchAll(/^\{"op": "insert", "path": "\/([^/]+)\/新#1", "value": (\{.*\})\}$/gm)].map(m => [m[1], JSON.parse(m[2])]);
  eq(tpls.map(t => t[0]), ['角色', '技能', '物品', '事项', '地点', '载具'], '有模板的几类');
  for (const [name, value] of tpls) eq(Object.keys(S.parse({ [name]: { x00001: value } })[name].x00001), Object.keys(value), `「${name}」的模板和结构一一对应（顺序也一样）`);
  // 写歪的值
  const v = S.parse({ 角色: { char00001: { 名称: '老周', 活跃: '否', 好感: 500, 归属: 'fac00001', 装扮: '布衣' } }, 物品: { item00001: { 名称: '铜钱', 数量: 0, 归属: '主角' }, item00002: { 名称: '剑', 状况: '还行' } }, 地点: { loc00001: { 层级: '村子' } }, 群组: { grp00001: { 人数: '30' } } });
  eq([v.角色.char00001.活跃, v.角色.char00001.好感, v.角色.char00001.归属, v.角色.char00001.装扮], [false, 100, ['fac00001'], { 整体: '' }], '角色：是／否认得、好感夹到 100、归属写成一个也收成列表、装扮写成一句话时回到默认');
  eq([v.物品.item00001.活跃, v.物品.item00001.归属, v.物品.item00002.状况, v.物品.item00002.活跃], [false, ['主角'], '完好', true], '物品：数量归零当离场（活跃变 false，不删）；状况写歪回到完好');
  eq([v.地点.loc00001.层级, v.群组.grp00001.人数], ['场所', 30], '地点层级写歪回到场所；人数写成文字也收');
  ok(S.parse({ 角色: { c: { 外貌: '长'.repeat(400), 状态: '短'.repeat(100) } } }).角色.c.外貌.length === 300, '描述类最多 300 字');
});

await test('全面向手机联动：只改副本，重装关闭后撤掉专属字段和规则', async () => {
  const t = fakeTavern({ cards: { '白.png': plainCard() } });
  const io = { ...t.io, readFile: async p => readFileSync(plugin(p), 'utf8'), parseYaml: kitParse };
  const first = await cardio.installPreset(io, { avatar:'白.png', presetId:'全面向', upFull:true });
  ok(first.target !== '白.png' && !kit.inspectCard(t.cards['白.png']).installed, '原卡不变');
  ok(kit.inspectCard(t.cards[first.target]).installed.upFull, '副本记录手机联动');
  const entries = () => Object.values(t.worlds[first.worldName].entries);
  const rules = () => entries().filter(e => e.comment.includes('手机联动'));
  const init = () => JSON.parse(entries().find(e => e.comment.startsWith('[InitVar]')).content);
  ok(rules().length === 1 && !rules()[0].disable && init().手机补充, '同时生成手机规则和字段');
  await cardio.installPreset(io, { avatar:first.target, presetId:'全面向', upFull:false });
  ok(!kit.inspectCard(t.cards[first.target]).installed.upFull && !rules().length && !init().手机补充, '关闭时配套撤掉');
});

await test('必装：装到副本上——卡里不另存适配配置，世界书里有关着的 [mvu_kit] 条目，插件读得回来', async () => {
  const t = fakeTavern({ cards: { '白.png': plainCard() } });
  const io = { ...t.io, readFile: async p => readFileSync(plugin(p), 'utf8'), parseYaml: kitParse };
  const r = await cardio.installPreset(io, { avatar: '白.png', presetId: '必装', withRules: false, now: 'n' });
  const card = t.cards[r.target];
  const meta = card.data.extensions[kit.META_KEY];
  eq([meta.mvuPreset, meta.adapterConfig], ['必装', null], '装上了；适配配置不写进卡（作者参数在条目里）');
  const entries = Object.values(t.worlds[r.worldName].entries);
  const kits = entries.filter(e => kitMod.isKitEntry(e.comment));
  eq(kits.map(e => [e.comment, e.disable]), [['[mvu_kit][存档插件]核心', true], ['[mvu_kit][存档插件]基础字段', true]], '两条作者参数条目，关着');
  const src = await kitMod.kitEntriesOf(card, async n => t.worlds[n] || null);
  const got = kitMod.parseKitEntries({ entries: src.entries, parse: kitParse, variables: JSON.parse(entries.find(e => e.comment === '[InitVar][存档插件]初始变量').content) });
  eq([src.source, got.found, got.errors, got.warnings, got.config.collections.length], ['world', 2, [], [], 16], '插件从副本世界书读回作者参数：没有错、没有提醒');
  const p = set.createProfiles();
  set.recordAuthorEntry(p, r.target, card, { config: got.config, hash: got.hash, world: r.worldName, source: 'world', names: got.names });
  const prof = set.resolveProfile(p, r.target, card);
  eq([prof.source, prof.profile.config.collections.find(x => x.id === '地点').uidPrefix], ['card', 'loc'], '记下来以后按卡作者的参数用');
  ok(entries.filter(e => /变量更新规则·/.test(e.comment)).every(e => !e.disable) && entries.filter(e => /变量更新规则·/.test(e.comment)).length === 2, '两条版块规则开着');
});

await test('必装：角色离场时，归属（列表）是他的物品、技能、容器里的东西一起存档；势力离场不带走成员', async () => {
  const files = await readSections('必装');
  const cfg = core.normalizeConfig(mvu.buildMvuComponents('必装', files, { parseYaml: kitParse, withRules: false }).adapterConfig).config;
  const init = mvu.assembleSections('必装', files, { withRules: false }).initVar;
  init.角色 = { char00001: { 名称: '老周', 归属: ['fac00001'], 活跃: true } };
  init.物品 = { item00001: { 名称: '钱袋', 归属: ['char00001'], 活跃: true, 数量: 1 }, item00002: { 名称: '铜钱', 归属: ['item00001'], 活跃: true, 数量: 30 }, item00003: { 名称: '玉佩', 归属: ['主角'], 活跃: true, 数量: 1 } };
  init.技能 = { skill00001: { 名称: '擒拿', 归属: ['char00001'], 活跃: true } };
  init.势力 = { fac00001: { 名称: '漕帮', 归属: [] } };
  const ctx = { store: core.createStore(), config: { ...cfg, sweep: 'rounds' }, initial: init, floors: [] };
  let r = runFloor(ctx, 1, v => { v.角色.char00001.活跃 = false; });
  for (let f = 2; f <= 4 && !(r && r.res.evict.length); f++) r = runFloor(ctx, f, () => {});
  eq(r.res.evict.map(e => e.key).sort(), ['char00001', 'item00001', 'item00002', 'skill00001'], '老周连同钱袋、钱袋里的铜钱、他的技能一起移出');
  ok('item00003' in r.vars.物品 && 'fac00001' in r.vars.势力, '主角的玉佩、势力留着');
  const ctx2 = { store: core.createStore(), config: { ...cfg, sweep: 'rounds' }, initial: clone(init), floors: [] };
  runFloor(ctx2, 1, v => { delete v.势力.fac00001; });
  const r2 = runFloor(ctx2, 2, () => {});
  ok('char00001' in r2.vars.角色, '势力被删了，所属的角色不跟着走（角色的归属不是持有者）');
});

await test('参考模板（参考规范/参考模板/）和必装一致；不在安装列表里', async () => {
  const { referenceTemplateFiles } = await import('../参考规范/生成参考模板.mjs');
  const out = await referenceTemplateFiles();
  for (const [name, text] of Object.entries(out)) eq(readFileSync(plugin(`参考规范/参考模板/${name}`), 'utf8').replace(/\r\n/g, '\n'), text, `「${name}」和必装一致（改了版块文件要运行 node 参考规范/生成参考模板.mjs）`);
  ok(!Object.keys(mvu.MVU_PRESETS).some(k => k.includes('参考')), '参考模板不在安装列表里');
  const kits = kitParse(out['作者参数.yaml']);
  ok(kits && kits.角色 && kits.地点, '作者参数整份能解析');
});

await test('变量面板：指向别的对象的编号显示成「名字（编号）」；变量里没有的问存档；键和普通文字不动', () => {
  const data = {
    当前场景: { 当前地点: 'base00001', 天气: '晴' },
    角色: { char00001: { 名称: '钱掌柜', 所在地: 'loc00001', 归属: ['fac00009'] } },
    物品: { item00001: { 名称: '钱袋', 归属: ['主角'] }, item00002: { 名称: '铜钱', 归属: ['item00001'] } },
    地点: { loc00001: { 名称: '悦来客栈', 归属: ['city00001'] } },
    据点: { base00001: { 名称: '码头货栈' } },
    记事: { 未了结: { open00001: { 名称: '押货', 关联对象: ['char00001'] } } },
  };
  const layout = { header: [{ label: '地点', path: '当前场景.当前地点' }], sections: [{ path: '角色', kind: 'collection', nameField: '名称', subFields: ['所在地'] }, { path: '物品', kind: 'collection', nameField: '名称', subFields: ['归属'] }, { path: '当前场景' }] };
  const asked = [];
  const m = status.buildStatusModel(data, layout, { nameOf: k => { asked.push(k); return k === 'fac00009' ? '漕帮' : null; } });
  eq(m.header.map(h => h.text), ['码头货栈（base00001）'], '顶上的当前地点带名字');
  const items = Object.fromEntries(m.sections.flatMap(s => s.items || []).map(i => [i.key, i]));
  eq([items.char00001.sub, items.item00002.sub, items.item00001.sub], ['悦来客栈（loc00001）', '钱袋（item00001）', '主角'], '卡片副标题里的编号带名字，「主角」不动');
  const text = JSON.stringify(m.sections);
  ok(text.includes('漕帮（fac00009）'), '变量里没有的问存档：查到的带名字');
  ok(text.includes('city00001') && !text.includes('（city00001）'), '查不到的照原样显示编号');
  ok(asked.includes('fac00009') && asked.includes('city00001') && !asked.includes('char00001'), `变量里有的不去问存档：${asked}`);
  eq(status.buildStatusModel(data, layout).header[0].text, '码头货栈（base00001）', '不给 nameOf 也认变量里的');
  ok(data.当前场景.当前地点 === 'base00001', '不改传进来的变量');
});

// ───────── 第 22b 条：按需型对象（§9.25.16） ─────────
const mustConfig = async (patch = {}) => {
  const files = await readSections('必装');
  const raw = mvu.buildMvuComponents('必装', files, { parseYaml: kitParse, withRules: false }).adapterConfig;
  const c = core.normalizeConfig({ ...raw, ...patch, onDemand: { ...(raw.onDemand || {}), ...(patch.onDemand || {}) } });
  if (c.errors.length) throw new Error(c.errors.join('；'));
  return c.config;
};
const odStat = () => ({
  当前场景: { 当前地点: 'loc00001', 时间: '', 天气: '', 环境: '', 当前世界: '' },
  主角: { 名称: '陆远', 公开名号: [], 归属: ['fac00001'], 身份: '', 状态: '' },
  角色: { char00001: { 名称: '周铁山', 公开名号: ['铁臂周'], 归属: ['fac00002'], 活跃: true, 所在地: 'loc00001' } },
  物品: {}, 技能: {}, 事项: {}, 载具: {}, 世界: {}, 世界法则: {}, 特定名词: {},
  地点: {
    city00001: { 名称: '临江城', 公开名号: [], 归属: [], 层级: '城市' },
    loc00001: { 名称: '悦来客栈', 公开名号: [], 归属: ['city00001'], 层级: '场所' },
    loc00002: { 名称: '东市', 公开名号: [], 归属: ['city00001'], 层级: '场所' },
    town00001: { 名称: '白石镇', 公开名号: [], 归属: ['city00001'], 层级: '乡镇' },
    loc00009: { 名称: '东市', 公开名号: [], 归属: ['town00001'], 层级: '场所' },
    zone00001: { 名称: '天字号房', 公开名号: [], 归属: ['loc00001'], 层级: '位置' },
  },
  势力: { fac00001: { 名称: '青云门', 公开名号: [], 归属: [] }, fac00002: { 名称: '漕帮', 公开名号: ['漕运帮'], 归属: [] } },
  据点: {
    base00001: { 名称: '码头货栈', 公开名号: [], 归属: ['fac00002'], 所在地: 'loc00001' },
    base00002: { 名称: '陆家小屋', 公开名号: [], 归属: ['主角'], 所在地: 'town00001' },
  },
  群组: { grp00001: { 名称: '巡夜队', 公开名号: [], 归属: [], 人数: 12 } },
  记事: { 摘要: [], 总结: {}, 大总结: {}, 未了结: {} },
});

await test('按需型：玩家发消息时只留当前地点、主角所属的、主角的据点和这两条提到的，其余存档后移出；提示词里有存在提醒', async () => {
  const h = fakeHost(await mustConfig(), odStat());
  h.messages = ['陆远在悦来客栈住下。', '周铁山坐在柜台边喝酒。'];
  const { ended } = h.turn(2, [], () => {}, true);
  ok(ended && ended.user, '是玩家发消息那一层');
  eq(Object.keys(h.stat.地点), ['loc00001'], '地点只留当前地点');
  eq([Object.keys(h.stat.势力), Object.keys(h.stat.据点), Object.keys(h.stat.群组)], [['fac00001'], ['base00002'], []], '主角所属的势力、归属主角的据点常留；没提到的群组移出');
  eq(Object.keys(h.stat.角色), ['char00001'], '常驻型不受影响');
  for (const k of ['city00001', 'loc00002', 'town00001', 'loc00009', 'zone00001']) {
    const a = core.getArchived(h.saved, '地点', k);
    ok(a && a.reason === 'ondemand' && a.data.名称, `${k} 移出前完整存档（原因 ondemand）`);
  }
  ok(core.getArchived(h.saved, '势力', 'fac00002').data.公开名号.includes('漕运帮'), '势力存档带公开名号');
  const p = h.prompt || '';
  ok(p.includes('<存档资料>') && p.includes('只列名字和编号'), `提示词里有存在提醒：${p}`);
  ok(p.includes('当前地点的上级：临江城（city00001）'), '上级链');
  ok(p.includes('当前地点的下级：天字号房（zone00001）'), '当前地点的下级');
  ok(p.includes('在当前地点的：码头货栈（base00001）'), '所在地在当前地点的据点');
  ok(p.includes('变量里的人和物所属：漕帮（fac00002）'), '在场角色所属的势力');
  ok(!/青云门|陆家小屋|悦来客栈（/.test(p.split('只列名字和编号')[1] || ''), '还在变量里的不列');
  ok(h.logs.some(l => l.includes('按需型：调回 无；移出')), '记了日志');
});

await test('按需型：提到名字的从存档调回；同名的只调当前地点上级链上的或下面的，分不清就都只列名字', async () => {
  const h = fakeHost(await mustConfig(), odStat());
  h.messages = ['陆远在悦来客栈住下。', '周铁山坐在柜台边喝酒。'];
  h.turn(2, [], () => {}, false);
  h.turn(3, [], () => {}, true); // 先把用不着的移出
  eq(Object.keys(h.stat.地点), ['loc00001'], '准备：只剩当前地点');
  h.messages = ['周铁山说漕运帮的人在白石镇。', '那就去东市看看。'];
  h.turn(5, [], () => {}, true);
  eq(Object.keys(h.stat.势力).sort(), ['fac00001', 'fac00002'], '公开名号「漕运帮」认出漕帮，调回');
  ok('town00001' in h.stat.地点, '上一条回复里提到的白石镇也调回');
  eq(h.stat.地点.town00001.名称, '白石镇', '调回的是完整资料');
  ok(!('loc00002' in h.stat.地点) && !('loc00009' in h.stat.地点), '两个「东市」都不在当前地点上级链上、也不在它下面：都不调');
  ok((h.prompt || '').includes('「东市」有好几个同名的') && h.prompt.includes('东市（loc00002）') && h.prompt.includes('东市（loc00009）'), `同名的都列出来：${h.prompt}`);
  // 主角去了白石镇：白石镇的东市在当前地点下面，调它
  h.stat.当前场景.当前地点 = 'town00001';
  h.messages = ['陆远到了白石镇。', '去东市。'];
  h.turn(7, [], () => {}, true);
  ok('loc00009' in h.stat.地点 && !('loc00002' in h.stat.地点), '同名时调当前地点下面那个');
  ok('base00002' in h.stat.据点, '主角的据点一直留着');
  ok(!('loc00001' in h.stat.地点), '离开的悦来客栈移出');
});

await test('按需型：每轮调回有上限，玩家这条里提到的先调，多出来的列名字；常留的不算在上限里', async () => {
  const h = fakeHost(await mustConfig({ onDemand: { limit: 1 } }), odStat());
  h.messages = ['……', '……'];
  h.turn(2, [], () => {}, true);
  eq(Object.keys(h.stat.地点), ['loc00001'], '准备');
  h.messages = ['巡夜队刚从临江城北门出去。', '陆远想去白石镇。'];
  h.turn(4, [], () => {}, true);
  ok('town00001' in h.stat.地点, '玩家这条提到的白石镇先调');
  ok(!('city00001' in h.stat.地点) && !('grp00001' in h.stat.群组), '超过上限的不调');
  ok(/提到了、这轮没调回变量的（超过每轮上限）：(巡夜队（grp00001）、临江城（city00001）|临江城（city00001）、巡夜队（grp00001）)/.test(h.prompt || ''), `多出来的列名字：${h.prompt}`);
  // 模型把当前地点改成存档里的地点：常留的照样调回（不占上限）
  h.turn(5, [], s => { s.当前场景.当前地点 = 'loc00002'; }, false);
  h.messages = ['陆远走到街上。', '继续走。'];
  h.turn(6, [], () => {}, true);
  ok('loc00002' in h.stat.地点 && h.stat.地点.loc00002.名称 === '东市', '当前地点在存档里：调回');
});

await test('按需型：模型改存档里的对象照旧读回；重新创建同一个编号时补回缺的字段；没开按需的卡不受影响', async () => {
  const h = fakeHost(await mustConfig(), odStat());
  h.messages = ['……', '……'];
  h.turn(2, [], () => {}, true);
  ok(!('city00001' in h.stat.地点), '准备：临江城已移出');
  const { parsed } = h.turn(3, [{ type: 'set', args: ['地点.city00001.现状', '戒严'] }], s => { s.地点.city00001.现状 = '戒严'; });
  eq([parsed.restored, h.stat.地点.city00001.名称, h.stat.地点.city00001.现状], [1, '临江城', '戒严'], '指令写到存档里的地点：先读回再改');
  h.turn(4, [], () => {}, true);
  ok(!('city00001' in h.stat.地点), '下一条玩家消息没提到，又移出');
  eq(core.getArchived(h.saved, '地点', 'city00001').data.现状, '戒严', '存档是改过的样子');
  h.turn(5, [], s => { s.地点.city00001 = { 现状: '解严' }; });
  eq([h.stat.地点.city00001.名称, h.stat.地点.city00001.现状], ['临江城', '解严'], '重新写同一个编号：缺的字段从存档补回');
  // 没开按需的配置
  const plain = await mustConfig();
  const off = core.normalizeConfig({ ...plain, collections: plain.collections.map(c => ({ ...c, onDemand: false })) }).config;
  const h2 = fakeHost(off, odStat());
  h2.messages = ['……', '……'];
  h2.turn(2, [], () => {}, true);
  eq(Object.keys(h2.stat.地点).length, 6, '没开按需：地点都留在变量里');
  ok(!(h2.prompt || '').includes('只列名字和编号'), '也没有存在提醒');
});

await test('按需型：长名字里含着的短名字不算提到；短名字单独出现照样算', async () => {
  const st = odStat();
  st.地点.loc00003 = { 名称: '临江城东码头', 公开名号: [], 归属: ['city00001'], 层级: '场所' };
  st.当前场景.当前地点 = 'loc00003';
  const h = fakeHost(await mustConfig(), st);
  h.messages = ['……', '陆远站在临江城东码头。'];
  h.turn(2, [], () => {}, true);
  ok(!('city00001' in h.stat.地点), '只写了「临江城东码头」：临江城移出');
  ok((h.prompt || '').includes('当前地点的上级：临江城（city00001）'), '上级照样提醒');
  h.messages = ['……', '临江城东码头离临江城北门不远。'];
  h.turn(4, [], () => {}, true);
  ok('city00001' in h.stat.地点, '「临江城」单独出现：调回');
});

await test('按需型：配置检查和作者参数', async () => {
  const base = await mustConfig();
  const bad = core.normalizeConfig({ collections: [{ id: 'x', path: 'x', onDemand: true }, { id: 'y', path: 'y', nameField: '名称', onDemand: true, presence: { field: '活跃', absentValue: false } }, { id: 'z', path: 'z', onDemand: '是' }], onDemand: { limit: -1, keepPaths: '当前场景' } });
  const msg = bad.errors.join('\n');
  for (const k of ['x.onDemand 需要同时设置 nameField', 'onDemand 不能和 presence 一起用', 'onDemand 应为 true 或 false', 'limit', 'keepPaths']) ok(msg.includes(k) || msg.includes(k.replace('x.', '')), `报错里有「${k}」：${msg}`);
  const r = kitMod.parseKitEntries({ entries: [{ comment: '[mvu_kit]测试', disable: true, content: '地点:\n  名称字段: 名称\n  按需: 是\n插件设置:\n  按需: { 调回条数: 3, 常留归属: 我, 常留路径: [当前场景.当前地点] }\n' }], parse: kitParse });
  eq(r.errors, [], '作者参数读得懂');
  const n = core.normalizeConfig(r.config).config;
  eq([n.collections[0].onDemand, n.onDemand.limit, n.onDemand.keepOwner, n.onDemand.keepPaths, n.onDemand.remind], [true, 3, '我', ['当前场景.当前地点'], 10], '按需开关和插件设置；没写的用默认');
  eq(odMod.onDemandCols(base).map(c => c.id), ['地点', '势力', '据点', '群组'], '必装的按需型集合');
  eq(odMod.formatRemind([]), '', '没有提醒时是空的');
  eq(rt.recallBlock('', 'full', 'X'), '<存档资料>\nX\n</存档资料>', '只有存在提醒时也放 <存档资料>');
});

// ───────── 第 22c 条：同名检查 ─────────
/** fakeHost 加上「最新一层的变量」读写（同名处理写回用） */
const dupeHost = async (st = odStat(), patch) => {
  const h = fakeHost(await mustConfig(patch), st);
  h.host.getLatestStat = () => ({ floor: h.floor, data: clone(h.stat) });
  h.statWrites = 0;
  h.host.writeLatestStat = async (floor, s) => { if (h.failWrite) throw new Error('写不进去'); h.stat = clone(s); h.statWrites++; };
  h.notes = [];
  h.host.notify = (level, text) => h.notes.push(text);
  h.messages = ['……', '……'];
  return h;
};
const pend = h => (h.saved && h.saved.dupes ? h.saved.dupes.pending : []);

await test('同名检查：回复结束后查；名称一样、或名字是对方的公开名号就算撞上；地点同名但归属不同不算；玩家发消息那层不查', async () => {
  const h = await dupeHost();
  h.turn(2, [], s => { s.角色.char00002 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true, 身份: '铁匠', 所在地: 'loc00001' }; });
  eq(pend(h).map(p => [p.name, p.members.map(m => m.key)]), [['周铁山', ['char00001', 'char00002']]], '两个周铁山连成一组，先出现的在前');
  ok(h.logs.some(l => l.includes('同名检查：「周铁山」char00001、char00002')), '记了日志');
  eq(h.notes, [], '不弹提示（驾驶员定：固定入口 + 红点）');
  eq(h.rt.dupeCount(), 1, '条数 1');
  ok(!pend(h).some(p => p.name === '东市'), '两个「东市」归属不同（临江城、白石镇）：不算');
  h.turn(3, [], s => { s.角色.char00003 = { 名称: '铁臂周', 公开名号: [], 归属: [], 活跃: true }; });
  eq(pend(h).map(p => p.members.map(m => m.key)), [['char00001', 'char00002', 'char00003']], '「铁臂周」是周铁山的公开名号：并进同一组');
  const before = JSON.stringify(pend(h));
  h.turn(4, [], s => { s.角色.char00004 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true }; }, true);
  eq(JSON.stringify(pend(h)), before, '玩家发消息那层不查');
  const list = h.rt.dupes();
  eq(list[0].members.map(m => m.label), ['在变量里', '在变量里', '在变量里'], '列表带「在变量里」');
  eq(list[0].members[1].data.身份, '铁匠', '列表带资料');
});

await test('同名检查：这一层新建的和存档里的比（把离场的人又建了一个）；被删的存档不算', async () => {
  const h = await dupeHost();
  h.turn(2, [], s => { s.角色.char00001.活跃 = false; });
  h.turn(3, [], () => {}, true);
  ok(!('char00001' in h.stat.角色), '准备：周铁山离场后存档、移出');
  eq(pend(h), [], '还没有撞上的');
  h.turn(4, [], s => { s.角色.char00007 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true }; });
  eq(pend(h).map(p => p.members.map(m => m.key)), [['char00001', 'char00007']], '新建的周铁山撞上存档里的那个');
  eq(h.rt.dupes()[0].members.map(m => m.label), ['在存档里', '在变量里'], '标出谁在存档里');
  // 同一个对象之后几层不再和存档比（只在新出现那一层比），但已经在待处理里的照样留着
  h.turn(5, [], () => {});
  eq(pend(h).length, 1, '待处理还在');
  // 被删的存档
  const h2 = await dupeHost();
  h2.turn(2, [], s => { delete s.角色.char00001; });
  h2.turn(3, [], s => { s.角色.char00008 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true }; });
  eq(pend(h2), [], '被删掉的周铁山不算');
});

await test('同名检查：忽略记住这一组，多出一个同名的照样提醒；以后再说不算条数、下一轮又算；回退撤掉那几层查出来的', async () => {
  const h = await dupeHost();
  h.turn(2, [], s => { s.角色.char00002 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true }; });
  const id = pend(h)[0].id;
  eq((await h.rt.resolveDupe({ id, action: 'later' })).ok, true, '以后再说');
  eq([h.rt.dupeCount(), pend(h).length], [0, 1], '不算条数，但还在');
  h.turn(3, [], () => {});
  eq(h.rt.dupeCount(), 1, '下一轮查完又算进来');
  ok((await h.rt.resolveDupe({ id, action: 'ignore' })).ok, '忽略');
  eq([pend(h).length, h.saved.dupes.ignored.length, h.statWrites], [0, 1, 0], '待处理清掉、记下忽略、不碰变量');
  h.turn(4, [], () => {});
  eq(pend(h), [], '忽略过的这一组不再提醒');
  h.turn(5, [], s => { s.角色.char00003 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true }; });
  eq(pend(h).map(p => p.members.length), [3], '多出第三个：整组再提醒');
  const s = clone(h.saved);
  core.rollback(s, 5);
  eq([s.dupes.pending.length, s.dupes.ignored.length], [0, 1], '回退到第 5 层之前：第 5 层查出来的撤掉，忽略保留');
  ok((await h.rt.resolveDupe({ id: 'nope', action: 'ignore' })).reason.includes('不在待处理'), '处理不存在的组：说清楚');
});

await test('同名处理：合并（默认以老版本为准）——留老编号，两边不一样的照老的，没写的补上，名号取并集，别处写着新编号的改成老编号，并掉的存档记「被删除」', async () => {
  const st = odStat();
  st.角色.char00001.身份 = '镖师';
  const h = await dupeHost(st);
  h.turn(2, [], s => {
    s.角色.char00002 = { 名称: '周铁山', 公开名号: ['老周'], 归属: [], 活跃: true, 身份: '铁匠', 性格: '爽快', 所在地: 'loc00001' };
    s.物品.item00001 = { 名称: '铁锤', 公开名号: [], 归属: ['char00002'], 活跃: true, 数量: 1 };
  });
  const g = h.rt.dupes()[0];
  eq(duMod.mergeConflicts(g.members[0].data, g.members[1].data), [{ field: '身份', keep: '镖师', drop: '铁匠' }], '合并前能看到两边不一样的字段');
  const r = await h.rt.resolveDupe({ id: g.id, action: 'merge', keep: { collection: '角色', key: 'char00001' }, drop: { collection: '角色', key: 'char00002' } });
  ok(r.ok, `合并成功 ${r.reason || ''}`);
  ok(!('char00002' in h.stat.角色), '并掉的从变量里删掉');
  const c = h.stat.角色.char00001;
  eq([c.身份, c.性格, c.公开名号], ['镖师', '爽快', ['铁臂周', '老周']], '以老版本为准；老的没写的从新的补；名号取并集');
  eq(h.stat.物品.item00001.归属, ['char00001'], '物品的归属改成老编号');
  eq([core.getArchived(h.saved, '角色', 'char00002').reason, core.getArchived(h.saved, '角色', 'char00002').data.身份], ['removed', '铁匠'], '并掉的在存档里记「被删除」，资料留着');
  eq(core.getTimeline(h.saved, '角色', 'char00001').slice(-1)[0].reason, 'dupe', '留下的记「同名处理」');
  eq(core.getTimeline(h.saved, '物品', 'item00001').slice(-1)[0].reason, 'dupe', '改了归属的物品也记');
  eq([pend(h).length, h.statWrites], [0, 1], '待处理清掉；写了一次变量（最新一层）');
  ok(h.saved.log.some(l => String(l.message || l.text || l).includes('同名处理')), '仓库日志写「同名处理」');
  h.turn(3, [], () => {});
  eq(pend(h), [], '下一轮不再撞上');
});

await test('同名处理：合并以新版本为准、手写；老的在存档里先调回；不同版块不能合并；写变量失败什么都不变', async () => {
  const mk = async () => {
    const h = await dupeHost();
    h.turn(2, [], s => { s.角色.char00002 = { 名称: '周铁山', 公开名号: [], 归属: ['fac00001'], 活跃: true, 所在地: 'loc00002' }; });
    return [h, pend(h)[0].id];
  };
  const K = { collection: '角色', key: 'char00001' };
  const D = { collection: '角色', key: 'char00002' };
  let [h, id] = await mk();
  ok((await h.rt.resolveDupe({ id, action: 'merge', keep: K, drop: D, mode: 'new' })).ok, '以新版本为准');
  eq([h.stat.角色.char00001.归属, h.stat.角色.char00001.所在地], [['fac00001', 'fac00002'], 'loc00002'], '两边都写了的照新的；字符串列表照样取并集（新的在前）');
  [h, id] = await mk();
  ok((await h.rt.resolveDupe({ id, action: 'merge', keep: K, drop: D, mode: 'manual', data: null })).reason.includes('手写'), '手写的不是一份资料：报错');
  ok((await h.rt.resolveDupe({ id, action: 'merge', keep: K, drop: D, mode: 'manual', data: { 名称: '周铁山', 身份: '手写的' } })).ok, '手写');
  eq(h.stat.角色.char00001.身份, '手写的', '用手写的那份');
  [h, id] = await mk();
  h.failWrite = true;
  const bad = await h.rt.resolveDupe({ id, action: 'merge', keep: K, drop: D });
  ok(!bad.ok && bad.reason.includes('写不进去'), '写变量失败：报出来');
  eq([pend(h).length, 'char00002' in h.stat.角色], [1, true], '待处理、变量都没变');
  // 老的在存档里
  const h2 = await dupeHost();
  h2.turn(2, [], s => { s.角色.char00001.活跃 = false; });
  h2.turn(3, [], () => {}, true);
  h2.turn(4, [], s => { s.角色.char00009 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true, 身份: '回来了' }; });
  ok((await h2.rt.resolveDupe({ id: pend(h2)[0].id, action: 'merge', keep: K, drop: { collection: '角色', key: 'char00009' } })).ok, '老的在存档里也能合并');
  ok('char00001' in h2.stat.角色 && !('char00009' in h2.stat.角色), '老的调回变量，新的删掉');
  eq(h2.stat.角色.char00001.身份, '回来了', '老的没写的从新的补');
  eq(h2.stat.角色.char00001.活跃, true, '老的在存档里是「不活跃」：在不在场照变量里那个（不然下一轮又被移出去）');
  h2.messages = ['……', '……'];
  h2.turn(6, [], () => {}, true);
  ok('char00001' in h2.stat.角色, '玩家再发消息：还在变量里');
  // 不同版块
  const h3 = await dupeHost();
  h3.turn(2, [], s => { s.特定名词.term00001 = { 名称: '周铁山', 公开名号: [], 概要: '写错版块了' }; });
  const r3 = await h3.rt.resolveDupe({ id: pend(h3)[0].id, action: 'merge', keep: K, drop: { collection: '特定名词', key: 'term00001' } });
  ok(!r3.ok && r3.reason.includes('同一个版块'), '不同版块：不能合并，提示删掉写错的');
  ok((await h3.rt.resolveDupe({ id: pend(h3)[0].id, action: 'delete', target: { collection: '特定名词', key: 'term00001' } })).ok, '删除写错的那个');
  eq([Object.keys(h3.stat.特定名词), core.getArchived(h3.saved, '特定名词', 'term00001').reason, pend(h3).length], [[], 'removed', 0], '删掉、存档记「被删除」、组里只剩一个就清掉');
});

await test('同名处理：改名区分（旧名进公开名号、这一组不再提醒）；加序号（守卫1、守卫2）', async () => {
  const h = await dupeHost();
  h.turn(2, [], s => { s.角色.char00002 = { 名称: '周铁山', 公开名号: [], 归属: [], 活跃: true }; });
  const id = pend(h)[0].id;
  ok((await h.rt.resolveDupe({ id, action: 'rename', target: { collection: '角色', key: 'char00002' }, name: '' })).reason.includes('新名字'), '没写新名字：报错');
  ok((await h.rt.resolveDupe({ id, action: 'rename', target: { collection: '角色', key: 'char00002' }, name: '周小山' })).ok, '改名');
  eq([h.stat.角色.char00002.名称, h.stat.角色.char00002.公开名号], ['周小山', ['周铁山']], '新名字；旧名进公开名号');
  h.turn(3, [], () => {});
  eq(pend(h), [], '旧名还在公开名号里，但这一组记成忽略了，不再提醒');
  const g = await dupeHost();
  g.turn(2, [], s => { s.角色.char00002 = { 名称: '守卫', 公开名号: [], 归属: [], 活跃: true }; s.角色.char00003 = { 名称: '守卫', 公开名号: [], 归属: [], 活跃: true }; });
  ok((await g.rt.resolveDupe({ id: pend(g)[0].id, action: 'number' })).ok, '加序号');
  eq([g.stat.角色.char00002.名称, g.stat.角色.char00003.名称], ['守卫1', '守卫2'], '按先后加序号');
  g.turn(3, [], () => {});
  eq(pend(g), [], '不再撞上');
});

await test('同名检查：配置「同名看归属」、必装的设置、合并资料的规则', async () => {
  const c = await mustConfig();
  eq(c.collections.filter(x => x.dupByOwner).map(x => x.id).sort(), ['地点', '技能', '物品', '载具'].sort(), '必装：地点、技能、物品、载具同名看归属');
  ok(core.normalizeConfig({ collections: [{ id: 'x', path: 'x', dupByOwner: '是' }] }).errors.join('').includes('dupByOwner 应为 true 或 false'), '写错报出来');
  const r = kitMod.parseKitEntries({ entries: [{ comment: '[mvu_kit]', disable: true, content: '地点:\n  名称字段: 名称\n  同名看归属: 是\n' }], parse: kitParse });
  eq(core.normalizeConfig(r.config).config.collections[0].dupByOwner, true, '作者参数「同名看归属」');
  eq(duMod.mergeData({ a: '老', b: '', c: ['x'], d: { e: 1 } }, { a: '新', b: '补', c: ['y', 'x'], d: { f: 2 }, g: 3 }), { a: '老', b: '补', c: ['x', 'y'], d: { e: 1, f: 2 }, g: 3 }, '以老为准：空的从新的补，列表取并集，小表逐项');
  eq(duMod.mergeData({ a: '老' }, { a: '新' }, 'new'), { a: '新' }, '以新为准');
  eq(duMod.mergeConflicts({ 装扮: { 整体: '布衫', 鞋: '草鞋' }, 名号: ['甲'], 好感: 5 }, { 装扮: { 整体: '', 鞋: '布鞋' }, 名号: ['乙'], 好感: 0 }),
    [{ field: '装扮.鞋', keep: '草鞋', drop: '布鞋' }, { field: '好感', keep: 5, drop: 0 }], '不一样的字段：小表逐项比、空的不算、名号列表不算');
  // 物品同名、同一个人的才算
  const h = await dupeHost();
  h.turn(2, [], s => { s.物品.item00001 = { 名称: '长剑', 公开名号: [], 归属: ['char00001'], 活跃: true }; s.物品.item00002 = { 名称: '长剑', 公开名号: [], 归属: ['主角'], 活跃: true }; });
  eq(pend(h), [], '两个人各有一把长剑：不算');
  h.turn(3, [], s => { s.物品.item00003 = { 名称: '长剑', 公开名号: [], 归属: ['主角'], 活跃: true }; });
  eq(pend(h).map(p => p.members.map(m => m.key)), [['item00002', 'item00003']], '主角有两把长剑：提醒');
});

// ───────── 第 24 条：战斗向（必装 + 战斗）、可选的通用规则版块；版块能往已有的块上加字段 ─────────
// 结构脚本里登记的块（名字 → 字段名，按位置）：只拼前几个版块，看每个版块加了什么
const registryOf = (files, ids) => {
  const proto = zodLib.ZodType.prototype;
  if (!Object.prototype.hasOwnProperty.call(proto, 'prefault')) proto.prefault = proto.default;
  const code = [files.head, ...files.sections.filter(s => ids.includes(s.id)).map(s => s.schema), files.tail].join('\n\n').replace(/^import [^\n]+\n/m, '');
  const reg = new Function('z', 'registerMvuSchema', '$', `${code}\nreturn 块;`)(zodLib, () => {}, fn => fn());
  return Object.fromEntries(Object.entries(reg).map(([k, b]) => [k, Object.keys(b.字段)]));
};
// 每个版块的签名：新的一类和结构一字不差；「X加」的一行只列这个版块写的字段，顺序和结构里一样，这个版块新加的一个不漏
const checkSignatures = (files, ids) => {
  ids.forEach((id, i) => {
    const s = files.sections.find(x => x.id === id);
    const before = registryOf(files, ids.slice(0, i));
    const after = registryOf(files, ids.slice(0, i + 1));
    const sig = signatureOf(s.rules);
    for (const [name, fields] of Object.entries(sig)) {
      if (fields === null || !(name in after)) continue; // 记事那几栏另有检查
      if (name in before) {
        eq(fields, after[name].filter(k => fields.includes(k)), `「${id}」签名里加给「${name}」的字段都在结构里，顺序一样`);
        eq(fields.length, new Set(fields).size, `「${id}」签名里「${name}」没有重复的字段`);
      } else eq(fields, after[name], `「${id}」签名里的「${name}」和结构一字不差（顺序也一样）`);
    }
    for (const [name, keys] of Object.entries(after)) {
      const added = keys.filter(k => !(before[name] || []).includes(k));
      if (added.length) ok(sig[name] && added.every(k => sig[name].includes(k)), `「${id}」加给「${name}」的字段（${added.join('、')}）都写进了签名`);
    }
  });
};

await test('战斗向：按版块拼出结构、初始变量、面板；战斗往已有的块上加字段；通用规则勾不勾决定带哪些条目', async () => {
  const files = await readSections('战斗向');
  eq(files.sections.map(s => s.id), ['核心', '基础', '特质', '战斗', '通用规则'], '核心、基础、特质、战斗，加上可选的通用规则');
  const parts = mvu.assembleSections('战斗向', files, { withRules: false });
  checkSyntax(parts.schema, 'combat24');
  eq(Object.keys(parts.initVar), ['当前场景', '世界', '世界法则', '主角', '角色', '技能', '物品', '事项', '地点', '势力', '据点', '群组', '载具', '特定名词', '特质', '状态效果', '效果', '形态', '记事'], '初始变量：特质、战斗新加的三类接在基础后面，记事在最后');
  eq(Object.keys(parts.initVar.当前场景), ['当前世界', '时间', '当前地点', '天气', '环境', '战斗中', '回合', '战况', '我方', '敌方'], '当前场景：战斗的几栏合进同一块');
  eq(status.checkLayout(parts.panel), [], '拼出来的面板合格');
  eq(parts.panel.sections.map(s => s.path).filter((p, i, a) => a.indexOf(p) !== i), [], '面板里同一块不出现两次');
  const sec = p => parts.panel.sections.find(s => s.path === p);
  eq([sec('角色').subFields, sec('角色').badgeField], [['身份', '所在地', '等级', '立场'], '好感'], '战斗给角色卡片补等级、立场，好感角标照旧');
  ok(sec('群组').subFields.includes('状况') && sec('群组').subFields.includes('士气'), '群组卡片补状况、士气');
  eq(parts.panel.sections.slice(-2).map(s => s.path), ['记事.未了结', '记事'], '核心的面板仍在最后');
  for (const s of parts.panel.sections) ok(status.getPath(parts.initVar, s.path) !== undefined, `面板里的「${s.path}」在初始变量里`);
  const names = withRules => mvu.buildMvuComponents('战斗向', files, { parseYaml: kitParse, withRules }).components.entries.map(e => e.comment);
  eq(names(false), ['[InitVar][存档插件]初始变量', '[存档插件]当前变量', '[mvu_update][存档插件]变量更新规则·核心', '[mvu_update][存档插件]变量更新规则·基础字段', '[mvu_update][存档插件]变量更新规则·特质', '[mvu_update][存档插件]变量更新规则·战斗', '[mvu_update][存档插件]变量输出格式', '[mvu_kit][存档插件]核心', '[mvu_kit][存档插件]基础字段', '[mvu_kit][存档插件]特质', '[mvu_kit][存档插件]战斗'], '不勾通用规则：四个版块各一条规则、一条作者参数');
  eq(names(true).filter(n => !names(false).includes(n)), ['[mvu_update][存档插件]变量更新规则·通用规则', '[mvu_plot][存档插件]通用规则·检定', '[mvu_plot][存档插件]通用规则·技能成长', '[mvu_plot][存档插件]通用规则·升级', '[mvu_plot][存档插件]通用规则·战斗回合', '[mvu_plot][存档插件]通用规则·受伤与消耗'], '勾上：多一条通用规则的变量规则（没有作者参数条目）和五条玩法规则（带 [mvu_plot]，只发给写正文的模型）');
  const mustNames = mvu.buildMvuComponents('必装', await readSections('必装'), { parseYaml: kitParse, withRules: true }).components.entries.map(e => e.comment).filter(n => n.includes('通用规则·'));
  eq(mustNames, ['[mvu_plot][存档插件]通用规则·检定', '[mvu_plot][存档插件]通用规则·技能成长', '[mvu_plot][存档插件]通用规则·升级'], '必装勾上通用规则：没有战斗版块，不带战斗回合、受伤与消耗');
  const built = mvu.buildMvuComponents('战斗向', files, { parseYaml: kitParse, withRules: true });
  const check = built.components.entries.find(e => e.comment === '[mvu_plot][存档插件]通用规则·检定');
  eq([(check.content.match(/\{\{roll:1d20\}\}/g) || []).length, check.disable, check.enabled], [20, undefined, true], '检定带 20 个骰子，开着');
  ok(built.hasRules && built.notes.some(n => n.includes('检定、技能成长、升级、战斗回合、受伤与消耗')), '装好后的说明列出带了哪几条');
  eq(mvu.buildMvuComponents('战斗向', files, { parseYaml: kitParse, withRules: true }).components.entries.find(e => e.comment === '[InitVar][存档插件]初始变量').content.includes('"升级所需": 100'), true, '勾上时主角的初始变量带等级、经验');
  ok(mvu.presetHasRules(mvu.MVU_PRESETS.战斗向) && mvu.presetHasRules(mvu.MVU_PRESETS.必装) && Object.values(mvu.MVU_PRESETS).every(mvu.presetHasRules) && !mvu.presetHasRules(null), '安装界面的「附带通用规则」：四类预设都有');
});

await test('战斗向：作者参数——战斗只写新加的四类；状态效果跟着中了它的人走', async () => {
  const files = await readSections('战斗向');
  const c = core.normalizeConfig(mvu.buildMvuComponents('战斗向', files, { parseYaml: kitParse, withRules: true }).adapterConfig);
  eq(c.errors, [], '配置检查通过');
  const cols = Object.fromEntries(c.config.collections.map(x => [x.id, x]));
  eq(['状态效果', '效果', '形态', '特质'].map(k => cols[k] && cols[k].uid.prefix), ['buff', 'eff', 'form', 'trait'], '编号前缀照 §9.25.10');
  eq(Object.entries(cols).filter(([, x]) => x.ownerField).map(([k]) => k), ['技能', '物品', '载具', '状态效果'], '跟着持有者走的：技能、物品、载具、状态效果');
  ok(cols.状态效果.presence && !cols.效果.presence && !cols.形态.onDemand, '状态效果是常驻型；效果、形态、特质是引用型，留在变量里');
  eq(c.config.onDemand.keepPaths, ['当前场景.当前地点', '主角.归属', '当前场景.我方', '当前场景.敌方'], '常留路径加了我方、敌方');
});

await test('战斗向：结构真跑一遍；每个版块的签名、模板都和结构对上；战斗的字段空着不出现（本机有 Zod 时）', async () => {
  if (!zodLib) return;
  const sortKeys = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v);
  for (const [id, withRules] of [['必装', true], ['战斗向', false], ['战斗向', true], ['生活向', false], ['生活向', true]]) {
    const files = await readSections(id);
    const ids = mvu.sectionsInUse(mvu.MVU_PRESETS[id], withRules);
    checkSignatures(files, ids);
    const parts = mvu.assembleSections(id, files, { withRules });
    const S = runSections(parts.schema);
    // 顺序不论：战斗的初始变量带主角的属性、资源，通用规则带等级，拼起来的先后和结构里的不一样（MVU 读初始变量时照结构排）
    eq(sortKeys(S.parse(parts.initVar)), sortKeys(parts.initVar), `${id}${withRules ? '（带通用规则）' : ''}：初始变量通过校验且原样不变`);
  }
  const files = await readSections('战斗向');
  const reg = registryOf(files, ['核心', '基础', '战斗', '通用规则']);
  eq(reg.主角.filter(k => ['等级', '属性', '经验', '属性点'].includes(k)), ['等级', '属性', '经验', '属性点'], '战斗、通用规则都写了等级、属性：只有一份，位置照战斗的');
  const S = runSections(mvu.assembleSections('战斗向', files, { withRules: true }).schema);
  const blankRole = S.parse({ 角色: { c: {} } }).角色.c;
  eq(Object.keys(blankRole), ['名称', '公开名号', '归属', '私人称呼', '活跃', '身份', '与主角关系', '好感', '外貌', '性格', '状态', '所在地', '装扮', '属性', '资源'], '战斗字段空着时角色只多出常驻的属性、资源，别的空栏不出现');
  eq([blankRole.属性, blankRole.资源], [{ 力量: 10, 敏捷: 10, 体质: 10, 精神: 10, 魅力: 10 }, { 生命: { 当前: 100, 上限: 100 }, 能量: { 当前: 50, 上限: 50 } }], '新角色没写属性、资源时带默认值（第 26 条驾驶员定）');
  const p = S.parse({ 主角: { 属性: {}, 资源: { 生命: { 当前: 80, 上限: 100 }, 灵力: { 当前: 60, 上限: 60 } } } }).主角;
  eq([p.属性.力量, Object.keys(p.资源)], [10, ['生命', '灵力']], '写成空的回到默认；照卡改名整栏换掉的就照卡的');
  const lifeOnly = runSections(mvu.assembleSections('生活向', await readSections('生活向'), { withRules: true }).schema).parse({}).主角;
  ok(!('属性' in lifeOnly) && !('资源' in lifeOnly), '没装战斗时（生活向 + 通用规则）属性仍是可选、空着不出现，也没有资源');
  const tpls = [...files.sections.find(s => s.id === '战斗').rules.replace(/\r/g, '').matchAll(/^\{"op": "insert", "path": "\/([^/]+)\/新#1", "value": (\{.*\})\}$/gm)].map(m => [m[1], JSON.parse(m[2])]);
  eq(tpls.map(t => t[0]), ['状态效果'], '战斗规则里的模板');
  for (const [name, value] of tpls) eq(Object.keys(S.parse({ [name]: { x00001: value } })[name].x00001), Object.keys(value), `「${name}」的模板照写出来一项不多一项不少`);
  const v = S.parse({
    角色: { c: { 名称: '狼王', 士气: '狂暴', 立场: '敌对', 资源: { 生命: { 当前: '30', 上限: 50 } }, 属性: { 力量: '14' }, 特质: 'trait00001', 附属: { 行动: '乱跑' } } },
    物品: { i: { 名称: '手枪', 数量: 0, 已装备: '是', 载量: { 当前: 6, 上限: 6, 单位: '发' } } },
    状态效果: { b: { 名称: '中毒', 归属: ['char00001'], 层数: 0, 倾向: '很坏' } },
    群组: { g: { 名称: '史莱姆', 人数: 3, 状况: '还行', 构成: { 大史莱姆: '1 只' } } },
    技能: { s: { 名称: '火球', 熟练度: '入门', 经验: '7' } },
    势力: { f: { 名称: '漕帮', 声望: 300 } },
  });
  const c = v.角色.c;
  eq([c.士气, c.立场, c.资源.生命, c.属性.力量, c.特质, c.附属.行动], ['平静', '敌对', { 当前: 30, 上限: 50 }, 14, ['trait00001'], '依附'], '角色：士气写歪回到平静、数字写成文字也收、特质写成一个也收成列表');
  eq([v.物品.i.活跃, v.物品.i.已装备, v.物品.i.载量], [false, true, { 当前: 6, 上限: 6, 单位: '发' }], '物品：基础的「数量归零当离场」还在，战斗加的栏照收');
  eq([v.状态效果.b.活跃, v.状态效果.b.倾向, v.状态效果.b.类型], [false, '中性', '临时'], '状态效果：层数归零当结束（活跃变 false，不删）');
  eq([v.群组.g.状况, v.群组.g.构成], ['完好', { 大史莱姆: '1 只' }], '群组：状况写歪回到完好');
  eq([v.技能.s.熟练度, v.技能.s.经验, v.势力.f.声望], ['新手', 7, 100], '通用规则加的：熟练度写歪回到新手、经验收数字、声望夹到 100');
  // 实机：模型照签名把空栏也写上（附属:{}、构成:{}、当前形态:""）——当没写，整栏去掉；单独的 0、false 照留
  const e = S.parse({
    角色: { c: { 名称: '狼', 附属: {}, 当前形态: '', 特质: [], 资源: { 生命: { 当前: 0, 上限: 0 } }, 属性: { 力量: 12 } } },
    群组: { g: { 名称: '狼群', 构成: {}, 附属: { 到期: '', 行动: '' } } },
    物品: { i: { 名称: '剑', 已装备: false, 载量: { 当前: 0, 上限: 0, 单位: '' }, 防御加成: {} } },
    主角: { 名称: '陆远', 属性点: 0, 资源: { 生命: { 当前: 0, 上限: 30 } } },
  });
  eq(Object.keys(e.角色.c).filter(k => ['附属', '当前形态', '特质', '资源', '属性'].includes(k)), ['属性', '资源'], '角色：空的附属、当前形态、特质去掉；属性、资源常驻');
  eq([e.角色.c.属性, e.角色.c.资源.生命], [{ 力量: 12 }, { 当前: 100, 上限: 100 }], '有数的属性照留；全零占位的资源回到默认值');
  ok(!('构成' in e.群组.g) && !('附属' in e.群组.g), '群组：空的构成、全空的附属去掉');
  eq([e.物品.i.已装备, '载量' in e.物品.i, '防御加成' in e.物品.i], [false, false, false], '物品：已装备 false 留着，全零的载量、空的防御加成去掉');
  eq([e.主角.属性点, e.主角.资源], [0, { 生命: { 当前: 0, 上限: 30 } }], '主角：属性点 0 留着（以后要 delta），生命打到 0 但上限还在的照留');
  ok(!Object.values(e.角色.c).includes(undefined), '去掉的栏连键也不留');
});

await test('版块拼装：初始变量同一个值两个版块都写算重复；面板同一块往上补、不另起', async () => {
  const files = await readSections('战斗向');
  const bad = { ...files, sections: files.sections.map(s => (s.id === '战斗' ? { ...s, initVar: JSON.stringify({ ...JSON.parse(s.initVar), 当前场景: { 时间: '1' } }) } : s)) };
  let msg = '';
  try { mvu.assembleSections('战斗向', bad); } catch (e) { msg = e.message; }
  ok(msg.includes('「战斗」') && msg.includes('当前场景.时间') && msg.includes('重复'), `报出是哪个版块、哪一项：${msg}`);
  const p1 = mvu.assembleSections('战斗向', files, { withRules: true }).panel;
  const p2 = mvu.assembleSections('战斗向', files, { withRules: true }).panel;
  eq(p1, p2, '拼两次结果一样（补面板时不改动版块文件读出来的对象）');
  eq(p1.sections.find(s => s.path === '技能').subFields, ['归属', '熟练度'], '通用规则给技能卡片补熟练度');
  ok(!JSON.parse(files.sections.find(s => s.id === '战斗').panel).sections.find(s => s.path === '角色').label, '版块文件本身没被改');
});

await test('战斗向：打仗时我方、敌方里的按需型对象一直留在变量里，打完清空就按规则移出', async () => {
  const st = odStat();
  st.当前场景 = { ...st.当前场景, 战斗中: true, 回合: 2, 战况: '', 我方: [], 敌方: ['grp00001'] };
  const h = fakeHost(await mustConfig(), st);
  h.messages = ['陆远拔刀。', '刀光一闪。'];
  h.turn(2, [], () => {}, true);
  ok('grp00001' in h.stat.群组, '敌方的巡夜队没被提到也留着');
  h.messages = ['陆远收刀。', '打完了。'];
  h.turn(3, [], s => { s.当前场景.敌方 = []; s.当前场景.战斗中 = false; });
  h.turn(4, [], () => {}, true);
  ok(!('grp00001' in h.stat.群组) && core.getArchived(h.saved, '群组', 'grp00001'), '清空后没被提到：存档、移出');
});

// ───────── 第 25 条：生活向（必装 + 特质 + 生活）；特质拆成单独的版块，战斗向、生活向共用 ─────────
const lifeConfig = async () => {
  const raw = mvu.buildMvuComponents('生活向', await readSections('生活向'), { parseYaml: kitParse, withRules: false }).adapterConfig;
  const c = core.normalizeConfig(raw);
  if (c.errors.length) throw new Error(c.errors.join('；'));
  return c.config;
};

await test('生活向：按版块拼出结构、初始变量、面板；生活往已有的块上加字段；通用规则勾上带生理变化、不带战斗的两条', async () => {
  const files = await readSections('生活向');
  eq(files.sections.map(s => s.id), ['核心', '基础', '特质', '生活', '通用规则'], '核心、基础、特质、生活，加上可选的通用规则');
  const parts = mvu.assembleSections('生活向', files, { withRules: false });
  checkSyntax(parts.schema, 'life25');
  eq(Object.keys(parts.initVar), ['当前场景', '世界', '世界法则', '主角', '角色', '技能', '物品', '事项', '地点', '势力', '据点', '群组', '载具', '特定名词', '特质', '传闻', '记事'], '初始变量：特质、传闻接在基础后面，记事在最后');
  eq(Object.keys(parts.initVar.当前场景), ['当前世界', '时间', '当前地点', '天气', '环境', '温度', '经过天数', '世界现状'], '当前场景：生活的几栏合进同一块');
  eq([Object.keys(parts.initVar.主角.装扮), Object.keys(parts.initVar.主角.生理)], [['上装', '下装', '内衣', '内裤', '袜子', '鞋子', '配饰'], ['饱腹', '水分', '精力', '清洁']], '主角开局带七个部位的装扮和四项生理（水分，不叫口渴）');
  eq(status.checkLayout(parts.panel), [], '拼出来的面板合格');
  eq(parts.panel.sections.map(s => s.path).filter((p, i, a) => a.indexOf(p) !== i), [], '面板里同一块不出现两次');
  const sec = p => parts.panel.sections.find(s => s.path === p);
  eq([sec('角色').subFields, sec('角色').badgeField], [['身份', '所在地', '同行状态', '心情'], '好感'], '生活给角色卡片补同行状态、心情，好感角标照旧');
  eq([sec('传闻').badgeField, sec('事项').subFields], ['可信度', ['类型', '触发时间', '重复']], '传闻卡片、事项补重复');
  ok(parts.panel.header.some(h => h.path === '当前场景.温度'), '顶上显示温度');
  for (const s of parts.panel.sections) ok(status.getPath(parts.initVar, s.path) !== undefined, `面板里的「${s.path}」在初始变量里`);
  const names = withRules => mvu.buildMvuComponents('生活向', files, { parseYaml: kitParse, withRules }).components.entries.map(e => e.comment);
  eq(names(false).filter(n => /mvu_update|mvu_kit/.test(n) && !n.includes('输出格式')), ['[mvu_update][存档插件]变量更新规则·核心', '[mvu_update][存档插件]变量更新规则·基础字段', '[mvu_update][存档插件]变量更新规则·特质', '[mvu_update][存档插件]变量更新规则·生活', '[mvu_kit][存档插件]核心', '[mvu_kit][存档插件]基础字段', '[mvu_kit][存档插件]特质', '[mvu_kit][存档插件]生活'], '四个版块各一条规则、一条作者参数');
  eq(names(true).filter(n => n.includes('通用规则·')), ['[mvu_plot][存档插件]通用规则·检定', '[mvu_plot][存档插件]通用规则·技能成长', '[mvu_plot][存档插件]通用规则·升级', '[mvu_plot][存档插件]通用规则·生理变化'], '勾上通用规则：带生理变化，不带战斗回合、受伤与消耗');
  const combat = mvu.buildMvuComponents('战斗向', await readSections('战斗向'), { parseYaml: kitParse, withRules: true }).components.entries.map(e => e.comment);
  ok(!combat.some(n => n.includes('生理变化')), '战斗向不带生理变化');
  ok(mvu.presetHasRules(mvu.MVU_PRESETS.生活向), '安装界面有「附带通用规则」');
});

await test('生活向：作者参数——生活只写传闻（按需型）；特质单独一条，战斗向、生活向都有、不冲突', async () => {
  const c = core.normalizeConfig(mvu.buildMvuComponents('生活向', await readSections('生活向'), { parseYaml: kitParse, withRules: true }).adapterConfig);
  eq(c.errors, [], '配置检查通过');
  const cols = Object.fromEntries(c.config.collections.map(x => [x.id, x]));
  eq([cols.传闻 && cols.传闻.uid.prefix, cols.特质 && cols.特质.uid.prefix], ['rumor', 'trait'], '编号前缀');
  ok(cols.传闻.onDemand && !cols.传闻.presence && !cols.特质.onDemand, '传闻是按需型；特质是引用型');
  const cc = core.normalizeConfig(mvu.buildMvuComponents('战斗向', await readSections('战斗向'), { parseYaml: kitParse, withRules: true }).adapterConfig);
  eq([cc.errors, cc.config.collections.filter(x => x.id === '特质').length], [[], 1], '战斗向也有特质，只有一份');
});

await test('生活向：结构真跑一遍——装扮默认七个部位、生理夹在 0~100、空栏去掉、传闻的模板照写（本机有 Zod 时）', async () => {
  if (!zodLib) return;
  const files = await readSections('生活向');
  const S = runSections(mvu.assembleSections('生活向', files, { withRules: true }).schema);
  const tpls = [...files.sections.find(s => s.id === '生活').rules.replace(/\r/g, '').matchAll(/^\{"op": "insert", "path": "\/([^/]+)\/新#1", "value": (\{.*\})\}$/gm)].map(m => [m[1], JSON.parse(m[2])]);
  eq(tpls.map(t => t[0]), ['传闻'], '生活规则里的模板');
  for (const [name, value] of tpls) eq(Object.keys(S.parse({ [name]: { x00001: value } })[name].x00001), Object.keys(value), `「${name}」的模板照写出来一项不多一项不少`);
  const blank = S.parse({ 角色: { c: {} } }).角色.c;
  eq(Object.keys(blank), ['名称', '公开名号', '归属', '私人称呼', '活跃', '身份', '与主角关系', '好感', '外貌', '性格', '状态', '所在地', '装扮'], '生活字段空着时角色只比必装多装扮的部位，不多出空栏');
  eq(Object.keys(blank.装扮), ['上装', '下装', '内衣', '内裤', '袜子', '鞋子', '配饰'], '新角色的装扮默认七个部位');
  const v = S.parse({
    角色: { c: { 名称: '小婉', 生理: { 饱腹: 130, 精力: '-5', 清洁: '60' }, 喜好: { 喜欢: '甜食' }, 关系: { char00005: '姐姐' }, 特质: 'trait00001', 心声: '', 同行状态: '同行' } },
    传闻: { r: { 名称: '河神娶亲', 类型: '八卦', 可信度: '可信', 热度: '爆' } },
    据点: { b: { 名称: '出租屋', 房间: { 主卧: '小婉住，双人床' }, 公共设施: [] } },
    载具: { v: { 名称: '旧轿车', 座位: '5', 能源: { 当前: 30, 上限: 50 }, 性能: {} } },
    事项: { t: { 名称: '交房租', 重复: '每月 1 号', 地点: '' } },
  });
  const c = v.角色.c;
  eq([c.生理, c.喜好, c.关系, c.特质, '心声' in c, c.同行状态], [{ 饱腹: 100, 精力: 0, 清洁: 60 }, { 喜欢: '甜食', 讨厌: '', 习惯: '' }, { char00005: '姐姐' }, ['trait00001'], false, '同行'], '角色：生理夹到 0~100、文字的数字也收；喜好补齐三栏；空的心声去掉');
  eq([v.传闻.r.类型, v.传闻.r.可信度, v.传闻.r.热度, v.传闻.r.渠道], ['传闻', '可信', '中', '民间'], '传闻：类型、热度写歪回到默认');
  ok(!('公共设施' in v.据点.b) && v.据点.b.房间.主卧 === '小婉住，双人床', '据点：空的公共设施去掉，房间照收');
  eq([v.载具.v.座位, v.载具.v.能源, '性能' in v.载具.v], [5, { 当前: 30, 上限: 50 }, false], '载具：座位收数字、能源照收、空的性能去掉');
  eq([v.事项.t.重复, '地点' in v.事项.t], ['每月 1 号', false], '事项：重复照收、空的地点去掉');
  const 主 = S.parse({ 主角: { 名称: '林舟', 喜好: { 喜欢: '', 讨厌: '' } } }).主角;
  ok(!('喜好' in 主) && !('同行状态' in 主) && Object.keys(主.装扮).length === 7, '主角：全空的喜好去掉；没有同行状态这类角色才有的栏；装扮照样七个部位');
  const reg = registryOf(files, ['核心', '基础', '特质', '生活']);
  eq(reg.角色.indexOf('装扮'), reg.角色.indexOf('所在地') + 1, '生活改了装扮的默认部位，位置还照基础的');
});

await test('生活向：传闻是按需型——被提到的留着，没人提了存档、移出', async () => {
  const st = odStat();
  st.当前场景 = { ...st.当前场景, 温度: '', 经过天数: 0, 世界现状: { 秩序: '', 风气: '', 民意: '' } };
  st.传闻 = { rumor00001: { 名称: '河神娶亲', 公开名号: [], 归属: ['loc00002'], 类型: '怪谈', 渠道: '民间', 褒贬: '负面', 来源: '', 内容: '', 可信度: '传闻', 传播范围: '', 热度: '中' } };
  const h = fakeHost(await lifeConfig(), st);
  h.messages = ['掌柜压低声音说起河神娶亲的事。', '陆远问后来呢。'];
  h.turn(2, [], () => {}, true);
  ok('rumor00001' in h.stat.传闻, '刚被说起：留着');
  h.messages = ['陆远回房睡下。', '第二天一早。'];
  h.turn(3, [], () => {});
  h.turn(4, [], () => {}, true);
  ok(!('rumor00001' in h.stat.传闻) && core.getArchived(h.saved, '传闻', 'rumor00001'), '没人提了：存档、移出');
});

// ───────── 第 26 条：全面向（必装 + 特质 + 战斗 + 生活，默认带通用规则） ─────────
await test('全面向：战斗、生活一起拼——各块字段都在、能源只有一份、特质只有一份、玩法规则六条都带', async () => {
  const files = await readSections('全面向');
  eq(files.sections.map(s => s.id), ['核心', '基础', '特质', '战斗', '生活', '通用规则'], '核心、基础、特质、战斗、生活，加上可选的通用规则');
  const parts = mvu.assembleSections('全面向', files, { withRules: true });
  checkSyntax(parts.schema, 'full26');
  eq(Object.keys(parts.initVar), ['当前场景', '世界', '世界法则', '主角', '角色', '技能', '物品', '事项', '地点', '势力', '据点', '群组', '载具', '特定名词', '特质', '状态效果', '效果', '形态', '传闻', '记事'], '初始变量：特质、战斗的三类、传闻依次接在后面，记事在最后');
  eq(Object.keys(parts.initVar.当前场景), ['当前世界', '时间', '当前地点', '天气', '环境', '战斗中', '回合', '战况', '我方', '敌方', '温度', '经过天数', '世界现状'], '当前场景：战斗、生活的几栏都合进来');
  eq(status.checkLayout(parts.panel), [], '拼出来的面板合格');
  eq(parts.panel.sections.map(s => s.path).filter((p, i, a) => a.indexOf(p) !== i), [], '面板里同一块不出现两次');
  eq(parts.panel.sections.find(s => s.path === '角色').subFields, ['身份', '所在地', '等级', '立场', '同行状态', '心情'], '角色卡片：战斗、生活补的副字段都在');
  for (const s of parts.panel.sections) ok(status.getPath(parts.initVar, s.path) !== undefined, `面板里的「${s.path}」在初始变量里`);
  const built = mvu.buildMvuComponents('全面向', files, { parseYaml: kitParse, withRules: true });
  eq(built.components.entries.map(e => e.comment).filter(n => n.includes('通用规则·')).map(n => n.split('·')[1]), ['检定', '技能成长', '升级', '战斗回合', '受伤与消耗', '生理变化'], '勾上通用规则：六条玩法规则都带');
  const c = core.normalizeConfig(built.adapterConfig);
  eq(c.errors, [], '作者参数配置检查通过（特质、能源两个版块都用，不冲突）');
  eq(['状态效果', '特质', '传闻'].map(k => c.config.collections.filter(x => x.id === k).length), [1, 1, 1], '状态效果、特质、传闻各一份');
  ok(mvu.presetHasRules(mvu.MVU_PRESETS.全面向) && built.notes.some(n => n.includes('生理变化')), '有「附带通用规则」，说明里列出带了哪几条');
  ok(mvu.MVU_PRESETS.全面向.note.includes('额外模型'), '说明里写明代价、建议额外模型');
  if (!zodLib) return;
  // 键的先后不比：主角的等级在结构里跟着战斗的栏目，初始变量里是通用规则后加的；MVU 按结构的顺序存，结果一样
  const sorted = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v);
  for (const withRules of [false, true]) {
    const ids = mvu.sectionsInUse(mvu.MVU_PRESETS.全面向, withRules);
    checkSignatures(files, ids);
    const p = mvu.assembleSections('全面向', files, { withRules });
    eq(sorted(runSections(p.schema).parse(p.initVar)), sorted(p.initVar), `全面向${withRules ? '（带通用规则）' : ''}：初始变量通过校验且内容不变`);
  }
  const reg = registryOf(files, ['核心', '基础', '特质', '战斗', '生活', '通用规则']);
  eq(reg.载具.filter(k => k === '能源').length, 1, '载具的能源战斗、生活都写，只有一份');
  const S = runSections(parts.schema);
  const v = S.parse({
    角色: { char00001: { 名称: '老兵', 资源: { 生命: { 当前: 20, 上限: 40 } }, 生理: { 饱腹: 15 }, 士气: '动摇', 心情: '烦躁', 装扮: { 上装: '破夹克' } } },
    载具: { v: { 名称: '皮卡', 能源: { 当前: '12', 上限: 60 }, 完整度: { 当前: 70, 上限: 100 }, 座位: 4 } },
    状态效果: { b: { 名称: '饥饿', 归属: ['c'], 层数: 1, 倾向: '减益' } },
  });
  eq([v.角色.char00001.资源.生命.当前, v.角色.char00001.生理.饱腹, v.角色.char00001.士气, v.角色.char00001.心情], [20, 15, '动摇', '烦躁'], '角色：战斗的资源、士气和生活的生理、心情同时在');
  eq([v.载具.v.能源, v.载具.v.完整度.当前, v.载具.v.座位], [{ 当前: 12, 上限: 60 }, 70, 4], '载具：能源、完整度、座位都收');
  eq(v.状态效果.b.活跃, true, '饥饿记成状态效果');
});

await test('12-13 自检：共有物品（归属写了几个主人）要等主人都离场才跟着走', () => {
  const config = core.normalizeConfig({ collections: [
    { id: '角色', path: '角色', nameField: '名称', presence: { field: '活跃', absentValues: [false] }, keepRounds: 0 },
    { id: '物品', path: '物品', nameField: '名称', ownerField: '归属' }] }).config;
  const store = core.createStore();
  const before = { 角色: { a: { 名称: '甲', 活跃: true }, b: { 名称: '乙', 活跃: true } },
    物品: { i1: { 名称: '船', 归属: ['a', 'b'] }, i2: { 名称: '刀', 归属: ['a'] }, i3: { 名称: '伞', 归属: ['主角', 'a'] } } };
  const after = clone(before);
  after.角色.a.活跃 = false;
  const r1 = core.onUpdateEnded({ store, config, before, after, floor: 1 });
  eq(r1.evict.map(e => e.key).sort(), ['a', 'i2'], '甲离场：只带走只归他的刀；和乙共有的船、和主角共有的伞留下');
  const next = clone(after);
  delete next.角色.a; delete next.物品.i2;
  const then = clone(next);
  then.角色.b.活跃 = false;
  const r2 = core.onUpdateEnded({ store, config, before: next, after: then, floor: 2 });
  eq(r2.evict.map(e => e.key).sort(), ['b', 'i1'], '乙也离场：甲早已存档移出，船跟着乙走；伞还归主角，留下');
});

await test('12-13 自检：_.insert 只写两个参数时，也按「类型」字段换编号前缀', () => {
  const config = core.normalizeConfig({ collections: [{ id: '地点', path: '地点', nameField: '名称', uidPrefix: 'loc', uidPrefixBy: { field: '层级', map: { 城市: 'city' } } }] }).config;
  const commands = [{ type: 'insert', args: ["'地点.新#1'", '{"名称":"临安","层级":"城市"}'] }];
  const r = uid.assignUids({ config, stat: { 地点: {} }, store: core.createStore(), commands });
  eq(r.assigned.map(a => a.uid), ['city00001'], '两个参数的 insert 读得到层级');
});

await test('12-13 自检：删了中间楼层，同名检查的待处理组楼层号也跟着对齐', () => {
  const { store, config } = floorsWithSigs(8);
  store.dupes = { pending: [{ id: 'g1', name: '老王', floor: 7, members: [] }] };
  core.reconcileFloors(store, ['x0', 's1', 's2', 's3', 's6', 's7', 's8'], 7, config);
  eq(store.dupes.pending[0].floor, 5, '原第 7 层 → 新第 5 层');
});

await test('12-13 自检：存设置时写进去的建议档位不算玩家选的，卡作者改了读取方式照样跟着换', () => {
  const p = set.createProfiles();
  const card = { data: { extensions: {} } };
  const v1 = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit]', KIT_MAIN)], parse: kitParse });
  const c1 = clone(v1.config);
  delete c1.recall.mode; // 卡作者没写读取方式
  set.recordAuthorEntry(p, 'k.png', card, { config: c1, hash: 'h1' });
  const base = set.resolveProfile(p, 'k.png', card).profile.baseConfig;
  set.saveProfile(p, 'k.png', { config: base });
  set.setSetting(p, 'k.png', 'hide.keep', 4);
  eq(set.getProfile(p, 'k.png').config.recall.mode, 'full', '存设置时写进了建议档位 full');
  const v2 = clone(c1);
  v2.recall.mode = 'index';
  set.recordAuthorEntry(p, 'k.png', card, { config: v2, hash: 'h2' });
  eq([set.getProfile(p, 'k.png').config.recall.mode, set.getProfile(p, 'k.png').config.hide.keep], ['index', 4], '读取方式跟着作者换成 index；玩家改过的隐藏层数还是 4');
  set.setSetting(p, 'k.png', 'recall.mode', 'full');
  const v3 = clone(v2);
  v3.hide.keep = 9;
  set.recordAuthorEntry(p, 'k.png', card, { config: v3, hash: 'h3' });
  eq(set.getProfile(p, 'k.png').config.recall.mode, 'full', '玩家自己改回 full 的：作者再更新也保留');
});

await test('12-13 自检：自己填写的接口带上「最多回复多少 token」', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '好' } }] }) }; };
  const api = { baseUrl: 'https://example.test/v1', apiKey: 'k', model: 'm', messages: [], fetchImpl };
  await ai.callChatCompletion({ ...api, maxTokens: 512 });
  await ai.callChatCompletion(api);
  eq([bodies[0].max_tokens, 'max_tokens' in bodies[1]], [512, false], '给了就带上，没给不带');
  ok(/maxTokens: s\.maxTokens/.test(readFileSync(plugin('shell/model.mjs'), 'utf8')), '外壳按「自己填写」调用时把设置里的上限传进去');
});

await test('12-13 自检：数值小表里的 0 是真数值，不整栏去掉；空的照样去掉（本机有 Zod 时）', async () => {
  if (!zodLib) return;
  const files = await readSections('全面向');
  const S = runSections(mvu.assembleSections('全面向', files, { withRules: true }).schema);
  const v = S.parse({
    角色: { char00001: { 名称: '史莱姆', 防御: { 物理: 0, 魔法: 0 }, 生理: { 精力: 0 } } },
    物品: { i: { 名称: '布衣', 防御加成: { 物理: 0 } } },
    载具: { v: { 名称: '木筏', 防御: {} } },
  });
  eq([v.角色.char00001.防御, v.角色.char00001.生理.精力, v.物品.i.防御加成], [{ 物理: 0, 魔法: 0 }, 0, { 物理: 0 }], '全是 0 的防御、精力 0、防御加成 0 都留着（下一轮 delta 有路径）');
  ok(v.载具.v.防御 === undefined, '空的 {} 照样去掉');
});

await test('12-13 自检：共用输出格式里的示例路径在四类预设里都真有', async () => {
  const fmt = readFileSync(plugin('预设/共用/输出格式.md'), 'utf8');
  const paths = [...fmt.matchAll(/"path": "\/([^"]+)"/g)].map(m => m[1].split('/'));
  ok(paths.length >= 4, '找到示例路径');
  for (const id of ['必装', '战斗向', '生活向', '全面向']) {
    const p = mvu.assembleSections(id, await readSections(id), { withRules: false });
    for (const segs of paths) {
      ok(segs[0] in p.initVar, id + '：示例里的「' + segs[0] + '」在初始变量里');
      if (segs.length >= 3 && segs[2] !== '-' && zodLib) {
        const S = runSections(p.schema);
        const obj = S.parse({ [segs[0]]: { [segs[1]]: {} } })[segs[0]][segs[1]];
        ok(obj && segs[2] in obj, id + '：示例里的「' + segs.join('/') + '」字段在结构里');
      }
    }
  }
});

// ───────── 第 28 条：UP 附加 ─────────
const upmod = await import('../core/upaddon.mjs');
const upCard = (sm = {}) => ({
  name: '小周', data: {
    name: '小周', character_version: '', character_book: { name: '小周 · UniPhone世界书', entries: [], extensions: {} },
    extensions: {
      world: '小周 · UniPhone世界书',
      tavern_helper: { scripts: [{ type: 'script', id: 'up-schema', name: '[UniPhone]变量结构注册', enabled: true, content: 'registerMvuSchema(x)' }] },
      tw_uniphone_suite: { duplicatedFrom: '小周.png', modules: { memory: false, dice: false }, worldbookMode: 'linked', linkedWorldbook: '小周 · UniPhone世界书', ...sm },
    },
  },
});
const upBook = () => ({ name: '小周 · UniPhone世界书', entries: {
  0: { uid: 0, displayIndex: 0, comment: '[mvu_update]变量更新规则', content: 'UP 规则', disable: false, extensions: {} },
  1: { uid: 1, displayIndex: 1, comment: '[initvar]变量初始化', content: '{"角色档案":{}}', disable: true, extensions: {} },
  5: { uid: 5, displayIndex: 2, comment: '角色设定', content: '小周是……', disable: false, extensions: {} },
} });
const upFiles = (o = {}) => upmod.readUpAddonFiles(async p => readFileSync(plugin(p), 'utf8'), o);

await test('第 28 条：认 UP 做的卡——原卡、写在卡里的方式、绑定不对都不装；近期事件模块开着时提醒', () => {
  ok(!upmod.inspectUp(plainCard()).isUp, '普通卡不是 UP 卡');
  ok(upmod.inspectUp(upCard()).ok, 'UP 做的副本可以装');
  ok(!upmod.inspectUp(upCard({ duplicatedFrom: '' })).ok, 'UP 原卡不装');
  ok(!upmod.inspectUp(upCard({ worldbookMode: 'embedded' })).ok, '写在卡里的方式暂不支持');
  const wrong = upCard(); wrong.data.extensions.world = '别的书';
  ok(!upmod.inspectUp(wrong).ok, '绑的书和 UP 记下的不一样不装');
  const mem = upmod.inspectUp(upCard({ modules: { memory: true } }));
  ok(mem.ok && mem.warnings.some(w => w.includes('近期事件')), '近期事件模块开着：能装，但提醒关掉');
});

await test('第 28 条：UP 附加的条目——作者参数读得通，规则用 add、不带结构脚本；扩展、通用规则可选', async () => {
  const base = upmod.buildUpAddon(await upFiles(), { parseYaml: kitParse });
  eq(base.entries.map(e => e.comment), [upmod.UP_INIT_NAME, upmod.upRulesName('base'), upmod.upKitName('base')], '只有初始变量、规则、作者参数三条');
  const cfg = core.normalizeConfig(base.adapter);
  eq(cfg.errors, [], '作者参数检查通过');
  const ch = cfg.config.collections.find(c => c.id === '角色档案');
  eq([ch.matchKey, ch.presence.field, ch.presence.absentValues, ch.uid], [true, '变量冻结', [true], null], '角色档案：名字当键、变量冻结=true 算离场、不发编号');
  ok(ch.stubFields.includes('冻结原因') && ch.stubFields.includes('姓名'), '留桩带冻结信息和姓名');
  ok(cfg.config.notes && cfg.config.notes.path === '记事', '记事装上了');
  const rules = base.entries[1].content;
  ok(rules.includes('【记事】') && !rules.includes('{{记事规则}}'), '记事规则填进去了');
  ok(!/"op":\s*"insert"/.test(rules) && !/(^|[^a-zA-Z])insert \//.test(rules) && /"op": "add"/.test(rules), 'UP 用 JSONPatch：新建写 add，不写 insert');
  ok(!JSON.stringify(base.entries).includes('registerMvuSchema'), '不带注册结构的脚本（不然 UP 升级会停用它自己的结构）');
  eq(JSON.parse(base.entries[0].content), { 记事: { 摘要: [], 总结: {}, 大总结: {}, 未了结: {}, 经历: {} } }, '初始变量只有记事');
  const full = upmod.buildUpAddon(await upFiles({ extras: true, withRules: true }), { extras: true, withRules: true, parseYaml: kitParse });
  eq(Object.keys(full.initVar), ['记事', '技能', '状态效果', '地点', '势力'], '扩展加了四类');
  eq(full.entries.filter(e => e.comment.startsWith('[mvu_plot]')).map(e => e.comment), upmod.UP_PLAY.map(upmod.upPlayName), '通用规则四条');
  ok(core.normalizeConfig(full.adapter).errors.length === 0, '扩展的作者参数也通过');
  eq(core.normalizeConfig(full.adapter).config.collections.filter(c => c.dexNamed).map(c => c.id).sort(), ['角色档案', '物品', '居所', '载具', '未了结', '技能', '状态效果', '地点', '势力'].sort(), '名字当键的集合也建具名图鉴（默认只给自动编号的集合建，12-13 实机图鉴是空的）');
});

await test('第 28 条：装在 UP 副本上——不复制卡、不换绑，只往 UP 的书里加带标记的条目；重装不重复；撤回后书和卡回到原样', async () => {
  const t = fakeTavern({ cards: { '小周_1.png': upCard() }, worlds: { '小周 · UniPhone世界书': upBook() } });
  const io = { ...t.io, readFile: async p => readFileSync(plugin(p), 'utf8'), parseYaml: kitParse };
  const before = clone(t.worlds['小周 · UniPhone世界书']);
  const cardBefore = clone(t.cards['小周_1.png']);
  const r = await cardio.installUpAddon(io, { avatar: '小周_1.png', extras: true, now: 'n' });
  eq(Object.keys(t.cards), ['小周_1.png'], '没有复制卡');
  const card = t.cards['小周_1.png'];
  eq(card.data.extensions.world, '小周 · UniPhone世界书', '绑定没换');
  eq(card.data.extensions.tw_uniphone_suite, cardBefore.data.extensions.tw_uniphone_suite, 'UP 的记录没动');
  ok(card.data.extensions[upmod.ADDON_KEY].installed && card.data.extensions[upmod.ADDON_KEY].extras, '卡里记了 UP 附加');
  const list = Object.values(t.worlds['小周 · UniPhone世界书'].entries);
  eq(list.filter(e => !e.extensions[kit.ENTRY_MARK]), Object.values(before.entries), 'UP 原有的条目原样留着');
  eq(list.filter(e => e.extensions[kit.ENTRY_MARK]).length, r.added, '插件的条目都带标记');
  ok(new Set(list.map(e => e.uid)).size === list.length && list.every(e => !Object.values(before.entries).some(b => b.uid === e.uid) || !e.extensions[kit.ENTRY_MARK]), '编号不和 UP 的撞');
  const st = await kitMod.kitEntriesOf(card, async n => t.worlds[n]);
  ok(kitMod.parseKitEntries({ entries: st.entries, parse: kitParse }).config, '插件从 UP 的书里读得到作者参数');
  await cardio.installUpAddon(io, { avatar: '小周_1.png', extras: false, now: 'n2' });
  eq(Object.values(t.worlds['小周 · UniPhone世界书'].entries).filter(e => e.extensions[kit.ENTRY_MARK]).length, 3, '重装：先去掉上次的再加，不重复');
  const u = await cardio.uninstallUpAddon(io, { avatar: '小周_1.png' });
  eq(u.removed, 3, '撤回去掉了 3 条');
  eq(Object.values(t.worlds['小周 · UniPhone世界书'].entries), Object.values(before.entries), '书回到原样');
  eq(t.cards['小周_1.png'].data.extensions, cardBefore.data.extensions, '卡的扩展数据回到原样');
});

await test('第 28 条：UP 原卡不能装，什么都不改', async () => {
  const t = fakeTavern({ cards: { '小周.png': upCard({ duplicatedFrom: '' }) }, worlds: { '小周 · UniPhone世界书': upBook() } });
  const io = { ...t.io, readFile: async p => readFileSync(plugin(p), 'utf8'), parseYaml: kitParse };
  let err = '';
  try { await cardio.installUpAddon(io, { avatar: '小周.png' }); } catch (e) { err = e.message; }
  ok(err.includes('原卡'), '报原卡：' + err);
  ok(!t.calls.some(c => c.url === '/api/worldinfo/edit' || c.url === '/api/characters/merge-attributes'), '没有写任何东西');
});

await test('第 28 条：UP 的角色离场（变量冻结）——玩家发消息时存档、留桩；名字当键的技能跟着走；回来时读回', async () => {
  const base = upmod.buildUpAddon(await upFiles({ extras: true }), { extras: true, parseYaml: kitParse });
  const config = core.normalizeConfig(base.adapter).config;
  const store = core.createStore();
  const s1 = { 角色档案: { 林雪: { 姓名: '林雪', 身份: '学生', 与user的关系: '同学', 位置: '教室', 心声: '好困', 变量冻结: false } }, 技能: { 剑术: { 名称: '剑术', 归属: ['林雪'], 活跃: true }, 厨艺: { 名称: '厨艺', 归属: ['user'], 活跃: true } }, 记事: { 摘要: [], 总结: {}, 大总结: {}, 未了结: {} } };
  core.onUpdateEnded({ store, config, before: {}, after: s1, floor: 1 });
  const s2 = clone(s1);
  Object.assign(s2.角色档案.林雪, { 变量冻结: true, 冻结原因: '回家了', 最后已知位置: '校门口' });
  core.onUpdateEnded({ store, config, before: s1, after: s2, floor: 2 });
  const r = core.onUpdateEnded({ store, config, before: s2, after: s2, floor: 3, isUser: true });
  const ev = r.evict.map(e => `${e.collection}/${e.key}`).sort();
  eq(ev, ['技能/剑术', '角色档案/林雪'], '林雪和她的剑术一起移出；主角（user）的厨艺留着');
  const stub = r.evict.find(e => e.key === '林雪').stub;
  eq(Object.keys(stub).sort(), ['与user的关系', '冻结原因', '变量冻结', '姓名', '最后已知位置', '身份'].sort(), '变量里留一个桩（姓名、冻结信息、身份、关系）');
  const hits = core.scanTriggers({ store, config, variables: { 角色档案: { 林雪: stub } }, text: '路上遇到了林雪' });
  ok(hits.some(h => h.key === '林雪'), '提到名字能认出来（桩在变量里也算存档对象）');
  const ref = core.resolveReferences({ store, config, variables: { 角色档案: { 林雪: stub } }, paths: [['角色档案', '林雪', '变量冻结']] });
  ok(ref.restore.some(x => x.key === '林雪' && x.data.心声 === '好困'), '写到她时整份读回');
});

await test('第 28 条：UP 用 move 改名——旧键记「改名」不记「被删除」，不再按旧名字调回；撤回这一层时改名记录跟着撤', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色档案', path: '角色档案', nameField: '姓名', matchKey: true }] }).config;
  const cmds = [{ type: 'move', args: ['/角色档案/神秘少女', '/角色档案/林雪'] }, { type: 'move', args: ['/角色档案/林雪/位置', '/角色档案/林雪/旧位置'] }];
  eq(rt.moveRenames(config, cmds), [{ collection: '角色档案', from: '神秘少女', to: '林雪' }], '只认整个对象换键');
  const store = core.createStore();
  const a = { 角色档案: { 神秘少女: { 姓名: '神秘少女', 位置: '天台' } } };
  const b = { 角色档案: { 林雪: { 姓名: '林雪', 位置: '天台' } } };
  core.onUpdateEnded({ store, config, before: {}, after: a, floor: 1 });
  const r = core.onUpdateEnded({ store, config, before: a, after: b, floor: 3, renames: rt.moveRenames(config, cmds) });
  eq(r.archived.find(x => x.key === '神秘少女').reason, 'renamed', '记成改名');
  eq(store.objects.角色档案.神秘少女.renamedTo, '林雪', '记下新键');
  eq(core.scanTriggers({ store, config, variables: b, text: '神秘少女又出现了' }).filter(h => h.kind === 'archive'), [], '提到旧名字不再把旧的那份调出来');
  core.rollback(store, 3);
  ok(!store.objects.角色档案.神秘少女.renamedTo, '撤回第 3 层：改名记录去掉');
  const r2 = core.onUpdateEnded({ store, config, before: a, after: b, floor: 3 });
  eq(r2.archived.find(x => x.key === '神秘少女').reason, 'removed', '没有 move 指令时照旧记被删除');
});

// ───────── v0.8 第 12 条：向量化（§9.30） ─────────
const vecConfig = () => core.normalizeConfig({ collections: [{ id: '角色', path: '角色', nameField: '名称', aliasField: '外号', briefFields: ['身份'] }], notes: {} }).config;
const vecStore = config => {
  const store = core.createStore();
  core.recordObject(store, config, '角色', 'char00001', { 名称: '南门守卫', 外号: ['老刘'], 身份: '守城门的兵', 心声: '想回家' }, 3, 'absent');
  core.recordObject(store, config, '角色', 'char00002', { 名称: '艾莉娅', 身份: '同伴' }, 5, 'live');
  store.notes = { summaries: [{ id: 'f00002', floor: 2, text: '守城门的兵收了过路费才放行', uids: [] }, { id: 'f00004', floor: 4, text: '在酒馆吃了红烧肉', uids: [] }], marks: [], offset: 0 };
  return store;
};

await test('向量化：要算向量的条目——摘要、已离开变量的对象（名字、别名、简要字段），在场的不算；散列跟着文字变', () => {
  const config = vecConfig();
  const store = vecStore(config);
  const items = vecMod.vectorItems({ store, config });
  eq(items.map(i => `${i.kind}:${i.ref}`), ['summary:f00002', 'summary:f00004', 'object:char00001'], '在场的艾莉娅不算');
  ok(items[0].text === '第 2 层｜守城门的兵收了过路费才放行', '摘要写成「第 N 层｜原文」');
  ok(items[2].text.includes('南门守卫、老刘') && items[2].text.includes('身份：守城门的兵') && !items[2].text.includes('想回家'), '对象只带名字、别名、简要字段');
  const again = vecMod.vectorItems({ store, config });
  eq(again.map(i => i.hash), items.map(i => i.hash), '没变就是同一个散列');
  store.notes.summaries[1].text = '在酒馆吃了糖醋鱼';
  const changed = vecMod.vectorItems({ store, config });
  ok(changed[1].hash !== items[1].hash && changed[0].hash === items[0].hash, '改了文字的换散列，别的不变');
  const d = vecMod.diffIndex(changed, items.map(i => i.hash));
  eq([d.insert.map(i => i.ref), d.remove], [['f00004'], [items[1].hash]], '增量：只算改了的，删掉旧的');
  ok(Number.isSafeInteger(vecMod.stringHash('测试')) && vecMod.stringHash('a') !== vecMod.stringHash('b'), '散列是安全整数');
});

await test('向量化：设置默认关、坏值换默认；找回的散列分好类；查询文字最后一条消息在前', () => {
  const s = vecMod.normalizeVectorSettings({ enabled: 'yes', topK: 999, threshold: 2, source: '乱写', rerank: { enabled: true } });
  eq([s.enabled, s.topK, s.threshold, s.source, s.backend], [false, 12, 0.3, 'openai', 'custom'], '坏值换默认，默认关，默认自己填写');
  eq(vecMod.normalizeVectorSettings({ backend: 'tavern' }).backend, 'tavern', '选了酒馆的照留');
  eq(vecMod.rerankSettingsProblem(s), '重排序没填地址（要 http:// 或 https:// 开头）', '重排序没填全会说');
  eq(vecMod.rerankSettingsProblem({ ...s, rerank: { ...s.rerank, url: 'https://r.example' } }), '重排序没填模型', '重排序要模型');
  eq(vecMod.vectorSettingsProblem(vecMod.normalizeVectorSettings({ enabled: true, url: 'https://e.example/v1', model: 'm', rerank: { enabled: true } })), '', '重排序没填全不挡向量');
  eq(vecMod.vectorSettingsProblem(vecMod.normalizeVectorSettings({ enabled: true, backend: 'custom', url: 'x' })), '没填接口地址（要 http:// 或 https:// 开头）', '自己填写要地址');
  eq(vecMod.effectiveModel(vecMod.normalizeVectorSettings({ backend: 'tavern', source: 'siliconflow' })), 'BAAI/bge-m3', '没填模型用来源的默认');
  const config = vecConfig();
  const items = vecMod.vectorItems({ store: vecStore(config), config });
  const p = vecMod.semanticPicks([items[2].hash, 123, items[0].hash, items[0].hash], items);
  eq([p.objects, p.summaries, p.total], [[{ collection: '角色', key: 'char00001' }], ['f00002'], 2], '认不出的、重复的丢掉');
  eq(vecMod.vectorQueryText(['上一条回复很长很长的结尾', '玩家刚说的话'], 600), '玩家刚说的话\n上一条回复很长很长的结尾', '最后一条在前');
  eq(vecMod.vectorQueryText(['前文', '一二三四五六'], 4), '一二三四', '超长截断');
  ok(Math.abs(vecMod.cosine([1, 0], [1, 0]) - 1) < 1e-9 && vecMod.cosine([1, 0], [0, 1]) === 0, '余弦');
});

await test('向量化：找回来的旧摘要、存档对象和关键词命中的共用原来的名额', () => {
  const config = vecConfig();
  config.notes.skipRecent = 0; config.notes.showSummaries = 0; config.notes.recallSummaries = 1;
  const store = vecStore(config);
  const none = notesMod.buildNotesBlock({ store, config, text: '守门卫拦住了我', sent: [] });
  eq(none.recalled.summaries, 0, '没有向量化：「守门卫」认不出');
  const sem = { summaries: ['f00002'], digests: [], events: [], objects: [{ collection: '角色', key: 'char00001' }] };
  const out = notesMod.buildNotesBlock({ store, config, text: '守门卫拦住了我', sent: [], semantic: sem });
  ok(out.text.includes('第 2 层｜守城门的兵收了过路费') && out.semantic.summaries === 1, '向量化找回的旧摘要放进来');
  const both = notesMod.buildNotesBlock({ store, config, text: '艾莉娅说守门卫拦住了我', sent: [], semantic: { ...sem, summaries: ['f00004'] } });
  eq(both.recalled.summaries, 1, '名额还是 recallSummaries 条，不另加');
  const r = readMod.buildRecall({ store, config, variables: {}, text: '守门卫拦住了我', semantic: sem.objects });
  eq([r.items.length, r.items[0].tier, r.items[0].semantic, r.semantic], [1, 'brief', true, 1], '没点名的存档对象按简要补进来');
  ok(core.formatRecall(r, config).includes('没被点名，意思和眼下的话相近'), '提示词里写明是意思相近找来的');
  const named = readMod.buildRecall({ store, config, variables: {}, text: '老刘拦住了我', semantic: sem.objects });
  eq([named.items.length, named.semantic], [1, 0], '关键词已经点到名的不重复');
  config.recall.brief = 0;
  const capped = readMod.buildRecall({ store, config, variables: {}, text: '守门卫拦住了我', semantic: sem.objects });
  eq([capped.items.length, capped.omitted.brief], [0, 1], '简要名额满了就不放');
});

await test('向量化：酒馆接口——增量同步、查询按门槛取 metadata、重排序重新排；报错不带密钥', async () => {
  const config = vecConfig();
  const store = vecStore(config);
  const calls = [];
  const index = new Map();
  let rerankOrder = null;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const res = (j, status = 200) => ({ ok: status === 200, status, text: async () => (typeof j === 'string' ? j : JSON.stringify(j)), json: async () => j });
    if (url === '/api/vector/list') return res([...index.keys()]);
    if (url === '/api/vector/insert') { for (const it of body.items) index.set(it.hash, it); return res(''); }
    if (url === '/api/vector/delete') { for (const h of body.hashes) index.delete(h); return res(''); }
    if (url === '/api/vector/query') return res({ metadata: [...index.values()].filter(it => it.text.includes('守城门')), hashes: [...index.keys()] });
    if (url.endsWith('/rerank')) { rerankOrder = body.documents; return res({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] }); }
    if (url.endsWith('/bad/embeddings')) return res('密钥 sk-SECRET 不对', 401);
    return res({}, 404);
  };
  const storage = new Map();
  const stor = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
  let settingsObj = { enabled: true, backend: 'tavern', source: 'openai' };
  const logs = [];
  const svc = vecShell.createVectorService({ ctx: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) }), getSettings: () => settingsObj, storage: stor, fetchImpl, rows: vecShell.memoryRows(), log: (l, m) => logs.push(m) });
  const r1 = await svc.sync({ store, config, chatId: '聊天A' });
  eq([r1.inserted, r1.removed, index.size], [3, 0, 3], '第一次全部算');
  const ins = calls.find(c => c.url === '/api/vector/insert').body;
  ok(ins.collectionId === vecShell.collectionIdOf('聊天A') && ins.model === 'text-embedding-3-small', '集合按聊天分，带上模型');
  const r2 = await svc.sync({ store, config, chatId: '聊天A' });
  eq([r2.inserted, r2.removed], [0, 0], '没变就不再算');
  store.notes.summaries.pop();
  const r3 = await svc.sync({ store, config, chatId: '聊天A' });
  eq([r3.inserted, r3.removed, index.size], [0, 1, 2], '回退掉的摘要从库里删掉');
  const q = await svc.query({ store, config, chatId: '聊天A', text: '守门卫' });
  eq([q.summaries, q.objects.map(o => o.key)], [['f00002'], ['char00001']], '过了门槛的按种类分好');
  settingsObj = { ...settingsObj, rerank: { enabled: true, url: 'https://rr.example/v1', model: 'rr', topN: 1 } };
  const q2 = await svc.query({ store, config, chatId: '聊天A', text: '守门卫' });
  eq([q2.total, rerankOrder.length], [1, 2], '重排序以后只留 topN 条');
  ok(svc.status().lastQuery.reranked === true, '记下这一轮排过');
  settingsObj = { ...settingsObj, rerank: { enabled: true, url: 'https://rr.example/broken', model: 'rr', topN: 5 } };
  const realFetch = fetchImpl;
  const q2b = await vecShell.createVectorService({ ctx: () => ({ getRequestHeaders: () => ({}) }), getSettings: () => settingsObj, storage: stor, rows: vecShell.memoryRows(), log: (l, m) => logs.push(m),
    fetchImpl: async (url, init) => (url.endsWith('/rerank') ? { ok: false, status: 500, text: async () => '坏了' } : realFetch(url, init)) }).query({ store, config, chatId: '聊天A', text: '守门卫' });
  eq([q2b.total, q2b.error], [2, undefined], '重排序出错时照向量的顺序用，向量结果不丢');
  ok(logs.some(m => m.includes('重排序没成功')), '重排序出错记一句');
  settingsObj = { ...settingsObj, rerank: { enabled: true, url: 'https://rr.example/v1', model: 'rr', topN: 1 } };
  ok((await svc.testRerank()).startsWith('通了：排第一的是'), '重排序可以单独试');
  settingsObj = { ...settingsObj, rerank: { enabled: false, url: '', model: '' } };
  let rrErr = '';
  try { await svc.testRerank(); } catch (e) { rrErr = e.message; }
  eq(rrErr, '重排序没填地址（要 http:// 或 https:// 开头）', '没填就试重排序会说缺什么');
  storage.set(vecShell.KEY_STORAGE, 'sk-SECRET');
  settingsObj = { enabled: true, backend: 'custom', url: 'https://x.example/bad', model: 'm' };
  const q3 = await svc.query({ store, config, chatId: '聊天A', text: '守门卫' });
  ok(q3.total === 0 && q3.error && !q3.error.includes('sk-SECRET') && q3.error.includes('***'), '出错时返回空结果，报错里的密钥换成 ***');
  ok(logs.every(m => !m.includes('sk-SECRET')), '日志里也没有密钥');
  settingsObj = { enabled: false };
  eq(await svc.sync({ store, config, chatId: '聊天A' }), null, '关着时不发请求');
});

await test('向量化：自己填写——向量存在浏览器里，余弦找前几条，换模型分开存', async () => {
  const config = vecConfig();
  const store = vecStore(config);
  const vecOf = t => (t.includes('守') ? [1, 0.1] : t.includes('红烧肉') ? [0, 1] : [0.7, 0.3]);
  let embedCalls = 0;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    embedCalls++;
    return { ok: true, status: 200, json: async () => ({ data: body.input.map((t, i) => ({ index: i, embedding: vecOf(t) })) }) };
  };
  const rows = vecShell.memoryRows();
  let settingsObj = { enabled: true, backend: 'custom', url: 'https://e.example/v1', model: 'm1', threshold: 0.5, topK: 5 };
  const svc = vecShell.createVectorService({ ctx: () => ({}), getSettings: () => settingsObj, storage: { getItem: () => null }, fetchImpl, rows });
  await svc.sync({ store, config, chatId: 'B' });
  eq(rows.m.size, 3, '三条都存进浏览器');
  const q = await svc.query({ store, config, chatId: 'B', text: '守门卫' });
  eq(q.summaries, ['f00002'], '找回意思相近的那条，红烧肉那条低于门槛');
  settingsObj = { ...settingsObj, model: 'm2' };
  const before = embedCalls;
  await svc.sync({ store, config, chatId: 'B' });
  ok(rows.m.size === 6 && embedCalls > before, '换了模型重新算一份，旧模型的留着');
});

// ───────── v0.8 第 14 条：智能助手改结构（原生卡③，§9.25.25） ─────────
const RW_ORIG = "import { registerMvuSchema } from 'https://example.com/mvu_zod.js';\nexport const Schema = z.object({\n  角色: z.record(z.string(), z.object({ 好感: z.number().prefault(0) })),\n});\n$(() => {\n  registerMvuSchema(Schema);\n});";
const rwCard = () => ({ name: '原生卡', avatar: '原生.png', data: { name: '原生卡', extensions: { tavern_helper: { scripts: [{ type: 'script', id: 's1', name: '变量结构', enabled: true, content: RW_ORIG, info: '', button: { enabled: false, buttons: [] }, data: {} }, { type: 'script', id: 's2', name: '别的脚本', enabled: true, content: 'console.log(1)' }] } } } });
const rwNotes = () => rwMod.extractNotesBlock(readFileSync(plugin('预设/版块/核心/结构.js'), 'utf8'));
const rwGood = (extra = '') => RW_ORIG.replace('export const Schema', `${rwNotes()}\nexport const Schema`).replace('  角色: z.record(z.string(), z.object({ 好感: z.number().prefault(0) })),', `  角色: z.record(z.string(), z.object({ 好感: z.number().prefault(0)${extra} })),\n  记事: 记事,`);

await test('第 14 条：改结构的纯逻辑——找结构脚本、请求里只有脚本和记事定义、取代码块、核对（语法、import、记事原样、少了哪几行）', () => {
  eq(rwMod.findSchemaScripts(rwCard()).map(s => s.id), ['s1'], '只认注册结构的那个脚本');
  const notes = rwNotes();
  ok(notes.includes('const 未了结 = z.object({') && !notes.includes('@记事'), '记事那段从核心版块里取出来');
  const ask = rwMod.buildReworkAsk({ cardName: '原生卡', script: RW_ORIG, notesBlock: notes, addActive: ['角色'] });
  ok(ask.prompt.includes(RW_ORIG) && ask.prompt.includes('const 未了结') && ask.system.includes('角色'), '请求里有原脚本、记事定义、要加活跃的集合');
  eq(rwMod.parseReworkReply(`好的：\n\`\`\`js\n${rwGood()}\n\`\`\`\n改完了`), rwGood(), '取出代码块');
  const ok1 = rwMod.checkRework({ original: RW_ORIG, code: rwGood(), notesBlock: notes });
  eq([ok1.ok, ok1.errors, ok1.missing], [true, [], []], '原样保留、加了记事：通过');
  const lostImport = rwMod.checkRework({ original: RW_ORIG, code: rwGood().replace(/^import.*\n/, ''), notesBlock: notes });
  ok(!lostImport.ok && lostImport.errors.some(e => e.includes('import 不见了')), '丢了 import：不通过');
  const bad = rwMod.checkRework({ original: RW_ORIG, code: rwGood().replace('记事: 记事,', '记事: 记事,,,)'), notesBlock: notes });
  ok(!bad.ok && bad.errors.some(e => e.startsWith('脚本有语法错误')), '语法错：不通过');
  const noNotes = rwMod.checkRework({ original: RW_ORIG, code: RW_ORIG.replace('  角色:', '  记事: 记事,\n  角色:'), notesBlock: notes });
  ok(!noNotes.ok && noNotes.errors.some(e => e.startsWith('记事那段没有原样放进去')), '没放记事定义：不通过');
  const changed = rwMod.checkRework({ original: RW_ORIG, code: rwGood().replace('.prefault(0)', '.prefault(5)'), notesBlock: notes });
  ok(changed.ok && changed.missing.length === 1 && changed.warnings.some(w => w.includes('1 行')), '改了原来的一行：提醒并列出来');
  const act = rwMod.checkRework({ original: RW_ORIG, code: rwGood(), notesBlock: notes, addActive: ['角色'] });
  ok(act.warnings.some(w => w.includes('活跃')), '要加活跃却没加：提醒');
});

await test('第 14 条：合并适配配置——原生卡的集合 + 记事；加了活跃的集合按活跃=false 离场', () => {
  const kit = kitMod.parseKitEntries({ entries: [{ comment: '[mvu_kit][存档插件]原生附加', content: readFileSync(plugin('预设/原生附加/适配.yaml'), 'utf8'), disable: true }], parse: kitParse });
  eq(kit.errors, [], '原生附加的作者参数能读');
  const native0 = { name: '原生卡', collections: [{ id: '角色', path: '角色', nameField: '', matchKey: true }, { id: '物品', path: '物品', presence: { field: '在场', absentValues: [false] } }] };
  eq(rwMod.activeCandidates(native0), [{ path: '角色', label: '角色' }], '没有离场字段的集合可以加活跃');
  const merged = rwMod.mergeReworkConfig(native0, kit.config, ['角色']);
  const n = core.normalizeConfig(merged);
  eq(n.errors, [], '合并后的配置通过检查');
  eq(n.config.collections.map(c => c.path), ['角色', '物品', '记事.总结', '记事.大总结', '记事.未了结','记事.经历'], '原生卡的集合在前，记事四栏在后');
  eq([n.config.collections[0].presence.field, n.config.sweep, n.config.notes.path], ['活跃', 'user', '记事'], '角色按活跃离场、玩家发消息时移出；记事装上了');
  let err = '';
  try { rwMod.mergeReworkConfig(null, kit.config); } catch (e) { err = e.message; }
  ok(err.includes('还没有适配配置'), '没有适配配置时不装');
});

await test('第 14 条：装改好的结构——复制副本、原脚本停用、新脚本和记事条目装上、配置带记事；原卡不动；撤回后原脚本恢复', async () => {
  const t = fakeTavern({ cards: { '原生.png': rwCard() } });
  const io = { ...t.io, parseYaml: kitParse };
  const before = clone(t.cards['原生.png']);
  const nativeConfig = { name: '原生卡', collections: [{ id: '角色', path: '角色', nameField: '', matchKey: true }] };
  let err = '';
  try { await cardio.installNativeRework(io, { avatar: '原生.png', code: RW_ORIG, nativeConfig }); } catch (e) { err = e.message; }
  ok(err.includes('没通过核对') && Object.keys(t.cards).length === 1, '没核对过的脚本：不复制、不写');
  const r = await cardio.installNativeRework(io, { avatar: '原生.png', code: rwGood(", 活跃: z.boolean().prefault(true)"), nativeConfig, addActive: ['角色'], now: 'n' });
  eq(t.cards['原生.png'], before, '原卡一字没动');
  const copy = t.cards[r.target];
  const scripts = copy.data.extensions.tavern_helper.scripts;
  eq(scripts.map(s => [s.id, s.enabled]), [['s1', false], ['s2', true], [rwMod.REWORK_SCRIPT_ID, true]], '原结构脚本停用，别的脚本不动，新脚本开着');
  ok(scripts[2].content.includes('记事: 记事'), '新脚本是改好的那份');
  const meta = copy.data.extensions.mvk_archive;
  eq([meta.disabled.scripts, meta.nativeRework.addActive], [['s1'], ['角色']], '记下停用了哪个、加了活跃的集合');
  ok(core.normalizeConfig(meta.adapterConfig).config.notes, '卡里的适配配置带记事');
  const book = Object.values(t.worlds[r.worldName].entries).map(e => e.comment);
  eq(book, [rwMod.REWORK_INIT_NAME, rwMod.REWORK_RULES_NAME], '副本自己的世界书：初始变量、更新规则');
  const rules = Object.values(t.worlds[r.worldName].entries)[1].content;
  ok(rules.includes('【记事】') && rules.includes('角色 里的每个对象有一个「活跃」开关') && !rules.includes('{{'), '规则填好了（记事规则、活跃）');
  let again = '';
  try { await cardio.installNativeRework(io, { avatar: r.target, code: rwGood(), nativeConfig }); } catch (e) { again = e.message; }
  ok(again.includes('已经是本插件的副本'), '副本上不能再装一次');
  await cardio.uninstallPreset(io, { avatar: r.target });
  const back = t.cards[r.target];
  eq(back.data.extensions.tavern_helper.scripts.map(s => [s.id, s.enabled]), [['s1', true], ['s2', true]], '撤回：新脚本去掉，原结构脚本恢复启用');
  ok(!t.worlds[r.worldName], '插件建的世界书删掉了');
});

// ───────── v0.8 第 11 条：字段分层（简要 / 完整 / 只写不读，§9.25.4） ─────────
await test('第 11 条：只写不读的字段不进存档资料（简要、完整都不带），$ 字段照旧去掉；简要按设的来', () => {
  const col = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', hiddenFields: ['开关'], briefFields: ['身份', '开关'] }] }).config.collections[0];
  eq(col.hiddenFields, ['开关'], '配置认只写不读');
  const data = { 身份: '店主', 现状: '在柜台', 开关: true, $私: 1 };
  eq(core.briefFieldsOf(col, data), ['身份'], '简要里也不带只写不读的');
  eq(core.shapeData(col, data, 'full'), { 身份: '店主', 现状: '在柜台' }, '完整：去掉只写不读和 $');
  eq(core.shapeData(col, data, 'brief'), { 身份: '店主' }, '简要：只带简要字段');
  eq(data.开关, true, '原数据不动');
  const bad = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', hiddenFields: '开关' }] });
  ok(bad.errors.some(e => e.includes('hiddenFields')), '写错格式报错');
  const k = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit] x', JSON.stringify({ 角色: { 只写不读字段: ['开关'] } }))], parse: kitParse });
  eq(k.config.collections[0].hiddenFields, ['开关'], '作者参数「只写不读字段」能读');
});

await test('第 11 条：控制台设的字段分层盖在配置上，卡作者配置更新也不冲掉；设成全部完整就是简要一个不带；改回卡作者的', () => {
  const all = set.repairProfiles({});
  const base = { collections: [{ id: '角色', path: '角色' }] };
  eq(set.setFieldLayer(all, 'a.png', '角色', { brief: [], hidden: ['开关'] }, { base, now: 'n' }).ok, true, '没保存过的卡：以卡里的配置为底建一份');
  let cfg = set.effectiveConfig(set.getProfile(all, 'a.png'));
  const col = cfg.collections[0];
  eq([col.hiddenFields, col.briefFields], [['开关'], []], '叠上了');
  eq(core.briefFieldsOf(col, { 身份: 'x', 现状: 'y' }), [], '简要设成空：不再按字段名猜');
  set.saveProfile(all, 'a.png', { config: { collections: [{ id: '角色', path: '角色', briefFields: ['现状'] }] }, now: 'm' });
  cfg = set.effectiveConfig(set.getProfile(all, 'a.png'));
  eq(cfg.collections[0].hiddenFields, ['开关'], '重新保存配置后字段分层还在');
  set.setFieldLayer(all, 'a.png', '角色', null, { now: 'k' });
  cfg = set.effectiveConfig(set.getProfile(all, 'a.png'));
  eq([cfg.collections[0].hiddenFields, cfg.collections[0].briefFields], [[], ['现状']], '改回卡作者的');
  ok(!set.getProfile(all, 'a.png').fieldLayers, '没有设过的组就不留 fieldLayers');
});

await test('第 11 条：字段分层的控制台块——字段来自变量和存档，锚点、$ 字段不能选；选一个字段算出新的两张表', () => {
  const col = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', nameField: '姓名', aliasField: ['别名'], hiddenFields: ['开关'] }] }).config.collections[0];
  const stat = { 角色: { 甲: { 姓名: '甲', 别名: [], 身份: '店主', 开关: true, $私: 1, _锁: 2 } } };
  const store = { objects: { 角色: { 乙: { name: '乙', nodes: [{ floor: 3, reason: 'absent' }], head: { 姓名: '乙', 现状: '离开' } } } } };
  const r = fieldsMod.fieldRows(col, { stat, store });
  eq(r.anchors, ['姓名', '别名'], '名称、别名是锚点');
  eq(r.fields.map(f => [f.name, f.layer, f.locked]), [['身份', 'brief', false], ['开关', 'hidden', false], ['$私', 'hidden', true], ['_锁', 'full', false], ['现状', 'brief', false]], '变量和存档里的字段合起来；按现在的配置标层');
  ok(r.fields.find(f => f.name === '_锁').note.includes('改不了'), '_ 字段提示改不了');
  eq(fieldsMod.nextLayer(r, '身份', 'hidden'), { brief: ['现状'], hidden: ['身份', '开关'] }, '选了以后的两张表（$ 字段不写进去）');
  eq(fieldsMod.layerCollections({ notes: { path: '记事' }, collections: [{ path: '角色' }, { path: '记事.总结' }, { path: '投递', inbox: true }] }).map(c => c.path), ['角色'], '记事、投递口不列');
});

await test('第 11 条：具名图鉴不放只写不读的字段', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', hiddenFields: ['开关'] }] }).config;
  const f = dex.formatDex({ templates: [], named: [{ name: '老王', collection: '角色', data: { 身份: '店主', 开关: true } }] }, config);
  ok(f.text.includes('店主') && !f.text.includes('开关'), '具名一行没有只写不读的字段');
  eq(core.stripHidden(config.collections[0], { 身份: 'x', 开关: true, 子: { $a: 1, b: 2 } }), { 身份: 'x', 子: { b: 2 } }, 'stripHidden 去掉只写不读（第一层）和 $（各层）');
});

// ───────── v0.8 第 18 条：引用校验、正文点名字、重名带编号（§9.10、§9.17） ─────────
await test('第 18 条：引用校验——写进去的编号变量里、仓库里都没有的，丢掉那条指令；整段对象里的只去掉那一项', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', uidPrefix: 'char', ownerField: '归属' }, { id: '物品', path: '物品', uidPrefix: 'item', ownerField: '归属' }] }).config;
  const stat = { 角色: { char00001: { 名称: '甲' } }, 物品: { item00001: { 名称: '剑', 归属: 'char00001' } } };
  const store = { objects: { 角色: { char00002: { name: '乙', nodes: [{ floor: 1, reason: 'absent' }], head: { 名称: '乙' } } } } };
  const commands = [
    { type: 'set', args: ['物品.item00001.归属', '"char00099"'] }, // 编出来的：丢掉
    { type: 'set', args: ['物品.item00001.归属', '"char00002"'] }, // 存档里有：留着
    { type: 'set', args: ['物品.item00001.名称', '"char00099号剑"'] }, // 不是编号的样子：不管
    { type: 'insert', args: ['物品', 'item00002', JSON.stringify({ 名称: '盾', 归属: 'char00077', 关联: ['char00001', 'char00088'] })] },
    { type: 'set', args: ['物品.item00001.归属', '"char00003"'] }, // 这一轮新发的：留着
    { type: 'set', args: ['物品.item00009.名称', '"未建档的盾"'] }, // 未在集合根新建的路径仍须提示
  ];
  const r = uidMod.checkReferences({ config, stat, store, commands, created: ['char00003'] });
  eq(r.dropped, [{ path: '物品.item00001.归属', value: 'char00099' }], '整条值是不存在的编号：丢掉');
  eq(commands.length, 5, '数组里拿掉了那一条');
  eq(JSON.parse(commands[2].args[2]), { 名称: '盾', 关联: ['char00001'] }, '整段对象里只去掉不存在的那几项');
  eq(r.pruned.map(p => p.value), ['char00077', 'char00088'], '记下去掉了哪些');
  eq(r.unknownPaths, ['item00009'], '集合根 insert 声明的编号不误报，其他未建档路径仍提示');
  const none = uidMod.checkReferences({ config: core.normalizeConfig({ collections: [{ id: '角色', path: '角色' }] }).config, stat, store, commands: [{ type: 'set', args: ['角色.x', '"char00099"'] }] });
  eq([none.dropped, none.pruned], [[], []], '没有编号集合的卡不检查');
});

await test('第 18 条：正文点名字——名字表（重名都留着、编号认准一个）、匹配（每条消息同名只标第一次、英文要整词、带〔编号〕的认编号并藏起来）', () => {
  const config = core.normalizeConfig({ collections: [{ id: '角色', path: '角色', uidPrefix: 'char' }] }).config;
  const store = { objects: { 角色: {
    char00001: { name: '守卫', aliases: ['老兵'], nodes: [{ floor: 3, reason: 'absent' }], head: { 名称: '守卫', 所在: '南门' } },
    char00002: { name: '守卫', aliases: [], nodes: [{ floor: 5, reason: 'live' }], head: { 名称: '守卫', 所在: '北门' } },
    char00003: { name: 'Al', aliases: [], nodes: [{ floor: 2, reason: 'live' }], head: { 名称: 'Al' } },
  } }, dex: { dex00001: { name: '守卫', collection: '角色', floor: 1 }, dex00002: { name: '巡逻兵', collection: '角色', floor: 1 } } };
  const vm = view.buildViewModel({ store, config });
  eq(vm.names.get('守卫').map(t => t.key), ['char00002', 'char00001'], '重名的都在（存档里有了，同名图鉴不再列）');
  eq(vm.names.get('巡逻兵').map(t => t.tab), ['dex'], '只有图鉴的名字指到图鉴');
  eq(vm.ids.get('char00001').where, '南门', '编号认准一个，带「在哪」');
  ok(namesMod.describeTarget(vm.ids.get('char00001')).includes('在 南门') && namesMod.describeTarget(vm.ids.get('char00001')).includes('又叫 老兵'), '重名时的区分内容');
  const m = namesMod.buildMatcher(vm.names, vm.ids);
  const text = '守卫看了老兵一眼，守卫又说话。Also Al 来了。守卫〔char00001〕点头。（char00002）';
  const marks = namesMod.findMarks(text, m);
  eq(marks.map(k => [k.kind, k.word, k.id]), [['name', '守卫', ''], ['name', '老兵', ''], ['name', 'Al', ''], ['id', '守卫', 'char00001'], ['hide', '', 'char00002']], '同名只标第一次；Also 里的 Al 不标；带编号的认准；单独的编号藏起来');
  eq(text.slice(marks[3].start, marks[3].end), '守卫〔char00001〕', '带编号的一整段');
  eq(namesMod.resolveTargets(vm, '守卫', 'char00001').map(t => t.key), ['char00001'], '点带编号的：一个');
  eq(namesMod.resolveTargets(vm, '守卫', '').length, 2, '点不带编号的：两个，要选');
  eq(namesMod.buildMatcher(new Map(), new Map()), null, '没有名字时不扫');
});

await test('第 18 条：重名带编号（可选）——打开后 <存档资料> 开头多一句要求，关着时不变', () => {
  const off = rt.recallBlock('· 甲', 'full');
  const on = rt.recallBlock('· 甲', 'full', '', { uidHint: true });
  ok(!off.includes('〔编号〕') && on.includes('〔编号〕') && on.includes('守卫〔char00057〕'), '只在打开时加');
  eq(rt.recallBlock('', 'full', '', { uidHint: true }), '', '没有存档资料时不放');
});

// ───────── v0.9 第 13 条：补写第二版（规格书 §9.31） ─────────
await test('第 13 条：重演的纯逻辑——数字按差值叠、对象逐键比、其余照抄；planReplay 看起点和最后一层', () => {
  const t = { 好感: 35, 地点: '衙署', 角色: { 甲: { 血: 10 }, 乙: { 血: 5 } } };
  replayMod.applyChange(t, { 好感: 30, 地点: '码头', 角色: { 甲: { 血: 10 }, 乙: { 血: 5 } } }, { 好感: 32, 地点: '城门', 角色: { 甲: { 血: 8 }, 丙: { 血: 1 } } });
  eq(t, { 好感: 37, 地点: '城门', 角色: { 甲: { 血: 8 }, 丙: { 血: 1 } } }, '好感 +2 叠在补上的 35 上；文字照后一层；乙被删、丙新加');
  eq(replayMod.applyChange(0.1, 0, 0.2), 0.3, '小数不留浮点尾巴');
  eq(replayMod.applyChange('x', 1, 2), 2, '原来不是数字：直接用后一层的值');
  const start = { n: 1, l: [1] };
  const out = replayMod.replayStats(start, [{ floor: 6, prev: { n: 0, l: [] }, cur: { n: 3, l: [9] } }, { floor: 8, prev: { n: 3, l: [9] }, cur: { n: 4, l: [9] } }]);
  eq([out, start], [{ n: 5, l: [9] }, { n: 1, l: [1] }], '依次叠两层；列表照抄；起点不被改');
  const fl = has => has.map((h, floor) => ({ floor, has: h }));
  eq(replayMod.planReplay(fl([true, false, true, false, true, true]), 3), { ok: true, from: 2, steps: [4, 5] }, '起点 = 前面最近一层有变量的；之后有变量的楼层都要叠');
  eq([replayMod.planReplay(fl([false, false, false, true]), 2).ok, replayMod.planReplay(fl([true, true, true, false]), 1).ok, replayMod.planReplay(fl([true, true, true]), 2).ok, replayMod.planReplay(fl([true, true, true]), 0).ok], [false, false, false, false], '起点被清理了、最后一层没变量、最后一层本身、开场白：都不重演');
});

await test('第 13 条：补出来的摘要按楼层插进去，合并标记跟着挪；中间楼层的补写说明附上那一轮之前的变量', () => {
  const config = core.normalizeConfig(JSON.parse(oldPreset('仅记录').adapter)).config;
  const store = core.createStore();
  const s0 = { 记事: { 摘要: ['二'], 总结: {}, 大总结: {}, 未了结: {} } };
  notesMod.collectNotes({ store, config, stat: s0, floor: 2 });
  s0.记事.摘要 = ['六']; notesMod.collectNotes({ store, config, stat: s0, floor: 6 });
  s0.记事.摘要 = ['八']; notesMod.collectNotes({ store, config, stat: s0, floor: 8 });
  store.notes.marks = [{ floor: 7, count: 2 }, { floor: 3, count: 1 }];
  const st = { 记事: { 摘要: ['四'], 总结: {}, 大总结: {}, 未了结: {} } };
  eq(notesMod.insertSummaries({ store, config, stat: st, floor: 4, touched: ['char00001'] }), 1, '补进 1 条');
  eq([store.notes.summaries.map(s => [s.floor, s.text]), st.记事.摘要, store.notes.summaries[1].uids], [[[2, '二'], [4, '四'], [6, '六'], [8, '八']], [], ['char00001']], '按楼层插在第 2、6 层之间；变量里的清空；贴上这一轮碰过的编号');
  eq(store.notes.marks.map(m => m.count), [3, 1], '合并标记：插在已合并的那段里面的往后挪一条，插在后面的不动');
  eq(new Set(store.notes.summaries.map(s => s.id)).size, 4, '编号不重');
  const p = repairCore.repairPrompt(['JSONPatch'], { floor: 4, stat: { 好感: 30 } });
  ok(p.includes('第 4 层') && p.includes('<那一轮之前的变量>') && p.includes('"好感": 30') && p.includes('</JSONPatch>'), '说明里写第几层、附那一份变量、缺哪个结尾');
});

await test('第 13 条：补写中间楼层（外壳）——列出写坏的楼层；能重演就重演到最后一层，起点没了只修文字；额外模型的卡点按钮重试', async () => {
  const UPD = '<UpdateVariable>\n<Analysis>a</Analysis>\n<JSONPatch>\n[{"op":"replace","path":"/地点","value":"衙署"}]\n</JSONPatch>\n</UpdateVariable>';
  const BROKEN = '正文。\n' + UPD.replace('</JSONPatch>\n', '');
  const FIXED = '正文。\n' + UPD;
  const make = (over = {}) => {
    const s = {
      config: core.normalizeConfig({ collections: [] }).config,
      chat: [{ mes: '开场' }, { is_user: true, mes: '甲' }, { mes: BROKEN, swipe_id: 0 }, { is_user: true, mes: '乙' }, { mes: '好。\n' + UPD, swipe_id: 0 }],
      chatId: 'c1', mode: '随AI输出', mvu: true, reply: '好的\n' + UPD, notes: [], gens: [], written: [], replays: [],
      plan: { ok: true, from: 0, steps: [4], prevStat: { 地点: '码头' } }, replayResult: { ok: true, last: 4, summaries: 1 }, retry: { ok: true }, applyResult: true,
    };
    Object.assign(s, over);
    s.r = repairShell.createRepairer({
      getConfig: () => s.config, getChat: () => s.chat, getChatId: () => s.chatId, hasMvu: () => s.mvu, updateMode: () => s.mode,
      async generate(p, opts) { s.gens.push([p, opts]); if (s.during) await s.during(); return s.reply; },
      async applyVariables() { return s.applyResult; },
      async writeMessage(id, text) { s.written.push([id, text]); s.chat[id].mes = text; },
      planReplay: () => s.plan,
      async replayFrom(id, text, plan) { s.replays.push([id, text, plan]); const result = s.replayResult; if (s.afterReplay) s.afterReplay(); return result; },
      async retryExtra() { s.retried = (s.retried || 0) + 1; return s.retry; },
      notify: (level, m) => s.notes.push(level + ':' + m), log() {},
    });
    return s;
  };
  let s = make();
  eq(s.r.scan(), [{ floor: 2, missing: ['JSONPatch'] }], '列出写坏的楼层（开场白、用户消息不算）');
  let asked = null;
  let r = await s.r.repairFloor(2, { confirm: async info => { asked = info; return true; } });
  eq([r.result, asked], ['repaired-mid', { floor: 2, missing: ['JSONPatch'], replay: true, reason: '' }], '问过用户后补写、重演');
  eq(s.gens[0][1], { upTo: 2 }, '请求里的聊天截到第 2 层');
  ok(s.gens[0][0].includes('第 2 层') && s.gens[0][0].includes('码头'), '说明里附第 2 层之前的变量');
  eq([s.replays[0][0], s.replays[0][1], s.written], [2, FIXED, [[2, FIXED]]], '先重演、成功了再改文字');
  ok(r.message.includes('第 4 层') && r.message.includes('1 条摘要'), '告诉用户重演到了哪一层、补进几条摘要');
  eq((await s.r.repairFloor(2)).result, 'fine', '补完以后再点：说不用补');

  s = make({ plan: { ok: false, reason: '起点被清理了' } });
  asked = null;
  r = await s.r.repairFloor(2, { confirm: async info => { asked = info; return true; } });
  eq([r.result, asked.replay, s.replays.length, s.written.length], ['repaired-text', false, 0, 1], '起点没了：问的时候说明不能重演，只修文字');
  s = make({ replayResult: { ok: false, reason: 'MVU 出错' } });
  eq([(await s.r.repairFloor(2)).result, s.written.length], ['apply-failed', 0], '重演失败：原文不动');
  s = make();
  s.r = repairShell.createRepairer({ getConfig: () => s.config, getChat: () => s.chat, getChatId: () => s.chatId, hasMvu: () => true, updateMode: () => '随AI输出', generate: async () => s.reply, planReplay: () => s.plan, replayFrom: async () => s.replayResult, async writeMessage() { throw new Error('画不出来'); }, notify: (l, m) => s.notes.push(l + ':' + m), log() {} });
  r = await s.r.repairFloor(2);
  ok(r.result === 'text-failed' && r.message.includes('已经重演') && r.message.includes('不要再点补写'), '变量重演好了、文字没存上：照实说，不说「原文没动」（实机 12-13 第 86 层）');
  s = make();
  eq([(await s.r.repairFloor(2, { confirm: async () => false })).result, s.gens.length], ['cancelled', 0], '用户不同意：不调模型');
  s = make();
  s.during = () => { s.chat.push({ is_user: true, mes: '又说一句' }); };
  eq([(await s.r.repairFloor(2)).result, s.written.length], ['changed', 0], '补写期间聊天变了：结果不用');
  s = make({ reply: '写不出来' });
  eq((await s.r.repairFloor(2)).result, 'bad-reply', '模型没写好：原文不动');
  s = make({ mode: '额外模型解析' });
  eq([(await s.r.repairFloor(2)).result, s.gens.length], ['extra-model', 0], '额外模型的卡：中间楼层不补');
  eq((await s.r.repairFloor(1)).result, 'not-reply', '用户消息：不补');

  // 审核拒绝时变量已经回退，补写外壳不能把修好的正文写回并误报成功。
  s = make({ applyResult: { rejected: true, reason: '余额不足' } });
  s.chat[4].mes = BROKEN;
  r = await s.r.check({ manual: true });
  eq([r.result, s.written.length], ['review-rejected', 0], '审核拒绝：不写正文，返回明确拒绝状态');

  // 中间楼重演返回后聊天身份发生变化时，不能再写旧楼层正文。
  s = make({ afterReplay: () => { s.chatId = 'c2'; } });
  r = await s.r.repairFloor(2);
  eq([r.result, s.written.length], ['changed', 0], '重演后换聊天：不写旧楼层正文');

  // 最后一层交给 check；额外模型的卡点 MVU 的按钮重试
  s = make({ mode: '额外模型解析' });
  s.chat[4].mes = BROKEN;
  eq([(await s.r.repairFloor(4)).result, s.retried], ['extra-retry', 1], '最后一层、额外模型：触发 MVU 的「重试额外模型解析」');
  s = make({ mode: '额外模型解析', retry: { ok: false, reason: '没找到 MVU 的按钮' } });
  s.chat[4].mes = BROKEN;
  r = await s.r.check({ manual: true });
  ok(r.result === 'extra-model' && r.message.includes('没找到 MVU 的按钮') && r.message.includes('重试额外模型解析'), '触发不了：提醒用户自己去点');
  s = make({ mode: '额外模型解析' });
  s.chat[4].mes = BROKEN;
  eq([(await s.r.check({ manual: true, confirm: async () => false })).result, s.retried], ['cancelled', undefined], '用户不同意：不重试');
});

await test('第 13 条：重演模式（运行时）——第 N 层的事件不存档；结束时摘要按楼层插进去；补写请求只发到第 N 层', () => {
  const raw = JSON.parse(oldPreset('仅记录').adapter);
  const config = core.normalizeConfig({ ...raw, notes: { ...raw.notes, skipRecent: 0 } }).config;
  const h = fakeHost(config, JSON.parse(oldPreset('仅记录').initVar));
  const say = (floor, text) => h.turn(floor, text ? [{ type: 'insert', args: ['["记事"]["摘要"]', '-', JSON.stringify(text)], reason: 'json_patch' }] : [], s => { if (text) s.记事.摘要.push(text); });
  h.send(1); say(2, '二'); h.send(3); say(4, ''); h.send(5); say(6, '六');
  const writes = h.writes;
  h.rt.beginReplay(4);
  ok(h.rt.replaying(), '进了重演模式');
  const vars = { stat_data: clone(h.stat) };
  h.floor = 6;
  h.rt.onCommandParsed(vars, [{ type: 'insert', args: ['["记事"]["摘要"]', '-', '"四"'], reason: 'json_patch' }], '补好的第 4 层');
  vars.stat_data.记事.摘要.push('四');
  eq(h.rt.onUpdateEnded(vars, { stat_data: clone(h.stat) }), { skipped: true, replay: true, floor: 4 }, '第 4 层那次执行：不存档');
  eq(h.writes, writes, '仓库没动');
  const r = h.rt.endReplay({ statN: vars.stat_data, lastFloor: 6, lastStat: clone(h.stat) });
  eq([r.summaries, h.saved.notes.summaries.map(x => [x.floor, x.text]), h.rt.replaying()], [1, [[2, '二'], [4, '四'], [6, '六']], false], '补出来的摘要插在第 2、6 层之间；退出重演模式');
  h.rt.beginReplay(4);
  eq([h.rt.endReplay(), h.rt.replaying()], [null, false], '中途失败：不带参数只退出');

  const chat = Array.from({ length: 8 }, (_, i) => ({ floor: i, mes: '消息' + i }));
  h.rt.onIntercept([{ floor: 7, mes: '消息7' }], 'normal', m => m.floor);
  ok(h.prompt, '（对照）平常的请求放 <记事>');
  const x = h.rt.onIntercept(chat, 'normal', m => m.floor, 4);
  eq([chat.map(m => m.floor), x.upTo], [[0, 1, 2, 3, 4], 4], '补写请求：聊天只发到第 4 层');
  ok(!h.prompt, '这一次不放 <记事>、<存档资料>（里面有之后的剧情）');
});

// ───────── v0.9 第 15 条：原生卡手动选保存对象、指定摘要字段（规格书 §9.32） ─────────
await test('第 15 条：勾选保存对象——按样子找「一组同类对象」，猜字段；几个不同的单个对象、像记事的、对象里面带的组默认不勾', () => {
  const stat = {
    $meta: { x: 1 },
    主角: { 属性: { 力量: 3 }, 背包: { 剑: { 数量: 1, 归属: '主角' }, 盾: { 数量: 1, 归属: '主角' } } },
    世界: { 时间: { 日: 1 }, 天气: { 状态: '晴' } },
    角色: { 艾莉娅: { 名称: '艾莉娅', 别名: ['小艾'], 在场: true, 技能: { 剑术: { 等级: 2 } } }, 老周: { 名称: '老周', 在场: false, 技能: {} } },
    怪物: { mon00001: { 名字: '狼', 冻结: false } },
    记事: { 总结: { s1: { 名称: 'x' } } },
  };
  const c = pickMod.collectionCandidates(stat);
  eq(c.map(x => [x.path, x.checked]), [['主角.背包', true], ['角色', true], ['角色.*.技能', false], ['怪物', true], ['记事.总结', false]], '主角、世界是几个不同的单个对象：往里找；像记事的、每个角色身上的技能列出来不勾');
  const role = c.find(x => x.path === '角色');
  eq([role.nameField, role.aliasField, role.presence, c[0].ownerField, c[0].nameField, c[3].presence], ['名称', '别名', { field: '在场', absentValues: [false] }, '归属', '', { field: '冻结', absentValues: [true] }], '名字、别名、归属、离场字段按名字猜；「冻结」是 true 时离场');
  const cfg = pickMod.buildPickedConfig({ cardName: '卡', picked: c.filter(x => x.checked).concat(c[2]), base: { name: '旧', notes: { path: '系统', summary: '近期' }, collections: [{ id: 'x', path: 'x' }, { id: '人', path: '角色', label: '人物', nameField: '名称' }] } });
  eq(cfg.collections.map(x => [x.id, x.path, x.matchKey]), [['背包', '主角.背包', true], ['人', '角色', undefined], ['怪物', '怪物', false]], '带 * 的不生成；键是名字的 matchKey，键是编号的不是；原来就有的（角色）原样留着，没勾的（x）去掉');
  eq([cfg.name, cfg.notes], ['旧', { path: '系统', summary: '近期' }], '已有配置的名字、记事留着');
  eq(ai.validateConfig(cfg, stat).ok, true, '生成的配置按这份变量核对得过');
  eq(pickMod.collectionCandidates(null), [], '没有变量');
  eq(pickMod.collectionCandidates({ 仓库: {}, 角色: { 甲: { 名称: '甲' } }, 主角: { 背包: {} } }).map(x => [x.path, x.checked, !!x.empty]), [['角色', true, false], ['仓库', false, true], ['主角.背包', false, true]], '开场时还空着的：列在后面、不勾（看不出放的是什么）');
  // 12-13 实机轮回空间（方案对比第 2、3 条）
  const lh = pickMod.collectionCandidates({
    情报: { 黑袍人: { 类型: '人物', 情报记录: { 遗忘之墟目击: { 原文: '黑袍人在遗忘之墟出现', 可信度: '传闻' } } } },
    关系列表: { 苏晓: { 在场: true, 种族: '人类', 性别: '女', 年龄: 22, 好感度: 4, 归属: '守护者', HP: 40 } },
    附属单位: { 骨犬: { 类型: '召唤物', 归属: '苏晓', HP: 10, 外貌: '' } },
  });
  ok(lh.some(x => x.path === '情报' && x.checked) && !lh.some(x => x.path === '情报.黑袍人'), '只有一条情报：认成「情报」这一组，不把「情报.黑袍人」（有文字字段的单个对象）当成一组');
  const lhRel = lh.find(x => x.path === '关系列表');
  eq([lhRel.ownerField, lhRel.person, lhRel.note, lhRel.presence], ['', true, pickMod.PERSON_OWNER_NOTE, { field: '在场', absentValues: [false] }], '像人物（种族、性别、年龄、好感）：「归属」不当归属字段，写明原因；在场照常猜');
  eq([lh.find(x => x.path === '附属单位').ownerField, lh.find(x => x.path === '附属单位').person], ['归属', false], '召唤物没有性别、年龄这类字段：归属照常当归属字段');
  eq(pickMod.guessFields([{ 名称: '剑', 归属: '主角' }]).ownerField, '归属', '物品照常猜归属');
  const guide = ai.buildAdapterMessages({ cardName: '卡', statData: {} })[0].content;
  ok(/"briefFields"/.test(guide) && /"hiddenFields"/.test(guide) && !/"recallFields"/.test(guide), '让模型写：提示词用简要字段 briefFields、只写不读 hiddenFields（不再教旧的 recallFields）');
  ok(/上级或阵营/.test(guide) && /脚本自己维护/.test(guide) && /主角自己身上/.test(guide) && /"死亡"/.test(guide), '提示词提醒：人的归属不是归属字段；脚本管的路径、主角自己的东西不当集合；文字状态可以当离场值');
  const lhStat = { 关系列表: { 苏晓: { 在场: true, 种族: '人类', 性别: '女', 年龄: 22, 归属: '守护者' } } };
  ok(ai.validateConfig({ collections: [{ path: '关系列表', ownerField: '归属', briefFields: ['年龄', '不存在'] }] }, lhStat).warnings.some(w => w.includes('像人物')), '核对：人物填了归属字段要提醒');
  ok(ai.validateConfig({ collections: [{ path: '关系列表', briefFields: ['年龄', '不存在'] }] }, lhStat).warnings.some(w => w.includes('简要字段「不存在」')), '核对：简要字段按 briefFields 查');
});

await test('12-13 轮回空间第 10、12 条：只写不读能写各层（*.字段）、照路径（装备.*.字段）；排成提示词时不写空值，0 和 false 留着', () => {
  const col = core.normalizeConfig({ collections: [{ id: '人', path: '人', hiddenFields: ['开关', '*.真属性', '装备.*.备注'], briefFields: ['身份', '真属性'] }] }).config.collections[0];
  const data = { 身份: '佣兵', 开关: 1, 真属性: { a: 1 }, 血统: { 龙: { 名: '龙血', 真属性: { b: 1 } } }, 装备: { 剑: { 备注: '内部', 攻: 3 }, 列: [{ 真属性: 1, n: 2 }] }, 空: '', 列表: [], 零: 0, 否: false, 嵌: { a: '', b: {} } };
  const s = core.stripHidden(col, data);
  eq(s, { 身份: '佣兵', 血统: { 龙: { 名: '龙血' } }, 装备: { 剑: { 攻: 3 }, 列: [{ n: 2 }] }, 空: '', 列表: [], 零: 0, 否: false, 嵌: { a: '', b: {} } }, '各层的真属性、照路径的装备备注都去掉');
  eq(data.血统.龙.真属性, { b: 1 }, '原数据不动');
  eq(core.compactEmpty(s), { 身份: '佣兵', 血统: { 龙: { 名: '龙血' } }, 装备: { 剑: { 攻: 3 }, 列: [{ n: 2 }] }, 零: 0, 否: false }, '空字符串、空列表、空对象（去完变空的上一层也算）去掉；0、false 留着');
  eq(core.hiddenTop(col), ['开关', '真属性'], '最外层要藏的：开关、各层写法里的真属性');
  eq(core.briefFieldsOf(col, data), ['身份'], '简要字段也不带各层藏着的');
  const line = core.formatObjectLine({ name: '苏晓', key: '苏晓', source: 'archive', floor: 3, data, tier: 'full' }, col);
  ok(!line.includes('"空"') && !line.includes('真属性') && line.includes('"零":0') && line.includes('"否":false'), '<存档资料> 那一行：没有空值和真属性，0 和 false 在');
  eq(readMod.view({ config: { collections: [col] } }, { collection: '人', key: '苏晓', name: '苏晓', aliases: [], source: 'archive', floor: 3, data }, 'full').data.空, '', '读取口给的数据不去空值（卡的脚本可能要读）');
  const all = set.repairProfiles({});
  set.setFieldLayer(all, 'a.png', '人', { hidden: ['开关'] }, { base: { collections: [{ id: '人', path: '人', hiddenFields: ['*.真属性'] }] }, now: 'n' });
  eq(set.effectiveConfig(set.getProfile(all, 'a.png')).collections[0].hiddenFields, ['开关', '*.真属性'], '玩家在控制台设了只写不读：卡作者的各层写法留着（控制台改不到它）');
  const k = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit] x', JSON.stringify({ 人: { 只写不读字段: ['*.真属性'] } }))], parse: kitParse });
  eq(k.config.collections[0].hiddenFields, ['*.真属性'], '作者参数里能写各层');
  eq(ai.validateConfig({ collections: [{ path: '人', hiddenFields: ['*.真属性'] }] }, { 人: { 甲: { 身份: 'x' } } }).warnings.some(w => w.includes('只写不读')), false, '核对：各层、路径写法不按最外层字段查');
});

await test('12-13 轮回空间第 7 条：离场例外——另一个字段取某值时不算离场（不在场的队友留着）；作者参数能写；写错报错', () => {
  const r = core.normalizeConfig({ collections: [{ id: '人', path: '人', presence: { field: '在场', absentValues: [false], exceptField: '是否队友' } }] });
  const col = r.config.collections[0];
  eq([r.errors, col.presence], [[], { field: '在场', absentValues: [false], exceptField: '是否队友', exceptValues: [true] }], '例外值不写时是 [true]');
  eq([core.isAbsent(col, { 在场: false, 是否队友: true }), core.isAbsent(col, { 在场: false, 是否队友: false }), core.isAbsent(col, { 在场: false }), core.isAbsent(col, { 在场: true, 是否队友: false })], [false, true, true, false], '不在场的队友不算离场；不在场的非队友算');
  eq(core.normalizeConfig({ collections: [{ id: '人', path: '人', presence: { field: '在场', exceptField: '在场' } }] }).errors.length, 1, '例外字段和离场字段是同一个：报错');
  eq(core.normalizeConfig({ collections: [{ id: '人', path: '人', presence: { field: '在场', exceptField: '队友', exceptValues: [] } }] }).errors.length, 1, '例外值空列表：报错');
  eq(core.normalizeConfig({ collections: [{ id: '人', path: '人', presence: { field: '在场', exceptField: '' } }] }).config.collections[0].presence, { field: '在场', absentValues: [false] }, '例外字段写空字符串：当没写');
  const k = kitMod.parseKitEntries({ entries: [kitE('[mvu_kit] x', JSON.stringify({ 人: { 活跃字段: '在场', 离场例外字段: '是否队友', 离场例外值: [true] } }))], parse: kitParse });
  eq([k.errors, k.config.collections[0].presence.exceptField], [[], '是否队友'], '作者参数「离场例外字段」「离场例外值」能读');
  ok(/exceptField/.test(ai.buildAdapterMessages({ statData: {} })[0].content), '让模型写的提示词讲了离场例外');
  ok(ai.validateConfig({ collections: [{ path: '人', presence: { field: '在场', absentValues: [false], exceptField: '队友' } }] }, { 人: { 甲: { 在场: true } } }).warnings.some(w => w.includes('离场例外字段「队友」')), '核对：例外字段变量里没有要提醒');
});

await test('12-13 轮回空间第 6 条：勾选认文字状态当离场值（失败、死亡、已解散）；是／否的在场字段优先', () => {
  eq(pickMod.guessFields([{ 名称: '甲', 状态: '进行中' }, { 名称: '乙', 状态: '失败' }]).presence, { field: '状态', absentValues: ['失败'] }, '变量里见过「失败」');
  eq(pickMod.guessFields([{ 名称: '甲', 状态: '进行中' }], { 状态: ['进行中', '可交付', '可结算', '失败'] }).presence, { field: '状态', absentValues: ['失败'] }, '结构里写的选项有「失败」（可结算、可交付不算）');
  eq(pickMod.guessFields([{ 名称: '甲', 状态: '已解散' }, { 名称: '乙', 状态: '死亡' }]).presence, { field: '状态', absentValues: ['已解散', '死亡'] }, '几个都列上');
  eq(pickMod.guessFields([{ 在场: true, 状态: '死亡' }]).presence, { field: '在场', absentValues: [false] }, '有是／否的在场字段：用它');
  eq(pickMod.guessFields([{ 状态: '正常', 描述: '完成度很高' }]).presence, null, '只是文字里带这几个字的不算');
});

await test('12-13 轮回空间第 4 条：让模型写的轮廓——一组对象里当例子的那个字段全展开，别处照旧 24 个', () => {
  const wide = Object.fromEntries(Array.from({ length: 39 }, (_, i) => [`字段${i}`, i]));
  const shape = ai.describeShape({ 人: { 甲: wide, 乙: wide }, 杂: wide });
  const first = Object.values(shape.人)[0];
  eq([Object.keys(first).length, '…' in first, Object.keys(shape.杂).length, shape.杂['…']], [39, false, 25, '另有15个键'], '例子对象 39 个字段都在；不是一组的照旧截到 24 个');
});

await test('12-13 轮回空间第 1 条：新开聊天表是空的——照卡注册的变量结构取一个对象的默认样子，给勾选、让模型写、核对用', () => {
  if (!zodLib) { ok(true, '本机没有 Zod：跳过'); return; }
  const z = zodLib;
  const Person = z.object({ 在场: z.boolean().default(false), 种族: z.string().default(''), 性别: z.string().default(''), 年龄: z.number().default(0), 好感度: z.number().default(0), 归属: z.string().default('') });
  const Task = z.object({ 目标: z.string().default(''), 状态: z.enum(['进行中', '可交付', '可结算', '失败']).default('进行中') });
  const schema = z.object({ stat_data: z.object({
    关系列表: z.record(z.string(), Person).default({}),
    任务: z.object({ 列表: z.record(z.string(), Task).default({}), 数: z.number().default(0) }).default({}),
    标签: z.record(z.string(), z.string()).default({}),
    角色: z.preprocess(v => v, z.object({ 名字: z.string().default('') })),
  }) });
  const samples = schemaMod.recordSamples(schema);
  eq([...samples.keys()], ['关系列表', '任务.列表'], '只认值是对象的组（标签是文字，不算）');
  eq(samples.get('任务.列表'), { sample: { 目标: '', 状态: '进行中' }, enums: { 状态: ['进行中', '可交付', '可结算', '失败'] } }, '默认样子、固定选项');
  const stat = { 关系列表: {}, 任务: { 列表: { 送信: { 目标: '送信', 状态: '进行中' } }, 数: 1 }, 标签: {}, 角色: { 名字: '主角' } };
  const f = schemaMod.fillEmptyFromSchema(stat, samples);
  eq([f.filled, Object.keys(f.stat.关系列表), stat.关系列表], [['关系列表'], [schemaMod.SAMPLE_KEY], {}], '只填空着的，有对象的用真的；原变量不动');
  const c = pickMod.collectionCandidates(f.stat, { filled: f.filled, enums: f.enums });
  const rel = c.find(x => x.path === '关系列表');
  eq([rel.checked, rel.fromSchema, rel.count, rel.keys, rel.presence, rel.person, rel.ownerField], [false, true, 0, [], { field: '在场', absentValues: [false] }, true, ''], '空着的关系列表列出来（默认不勾，结构里的组很多）、猜得出在场；像人物，不猜归属');
  eq(c.map(x => x.path).indexOf('关系列表') > c.map(x => x.path).indexOf('任务.列表'), true, '变量里有对象的排在照结构取的前面');
  eq(pickMod.collectionCandidates({ 世界: { 后台: { 人物: { 甲: { 名称: '甲' } } } } })[0].checked, false, '路径里有「后台」：默认不勾');
  ok(/默认样子/.test(rel.note), '勾选里写明字段是照结构取的');
  eq(c.find(x => x.path === '任务.列表').presence, { field: '状态', absentValues: ['失败'] }, '任务：结构里的选项「失败」当离场值');
  const cfg = pickMod.buildPickedConfig({ picked: [rel] });
  eq(cfg.collections[0].matchKey, true, '没有键例：按名字当键');
  ok(JSON.stringify(ai.describeShape(f.stat)).includes('变量里还空着'), '让模型写：轮廓里标明是结构给的默认样子');
  eq(ai.validateConfig({ collections: [{ path: '关系列表', presence: { field: '在场', absentValues: [false] }, briefFields: ['种族'] }] }, f.stat).warnings.some(w => w.includes('目前是空的')), false, '核对：字段按默认样子查得到');
  eq(schemaMod.recordSamples(null).size, 0, '没有结构');
  eq(schemaMod.recordSamples({ 乱: 1 }).size, 0, '不认识的东西：空的，不报错');
  eq(schemaMod.fillEmptyFromSchema(stat, null).filled, [], '没有结构：原样');
  // Zod 4 的写法（酒馆里的）：_zod.def.type。拿假的对象试走法
  const v4 = (def, extra = {}) => ({ _zod: { def }, ...extra });
  const item = v4({ type: 'object', shape: { 在场: v4({ type: 'boolean' }) } }, { safeParse: () => ({ success: true, data: { 在场: false } }) });
  const root4 = v4({ type: 'object', shape: { stat_data: v4({ type: 'object', shape: { 人: v4({ type: 'prefault', innerType: v4({ type: 'record', valueType: item }) }) } }) } });
  eq([...schemaMod.recordSamples(root4).entries()], [['人', { sample: { 在场: false }, enums: {} }]], 'Zod 4 的 _zod.def 也认（prefault 外壳剥掉）');
});
await test('第 15 条：指定摘要字段——列文字列表、像摘要的排前面；记事只有摘要一栏；②存配置时留着；最外层的字段也能收', () => {
  const stat = { 标签: ['x'], 系统: { 近期事件: ['a'], 日志: [], 数: 1 }, 角色: { 甲: { 经历: ['y'] } } };
  eq(pickMod.summaryFieldCandidates(stat).map(x => [x.path, x.likely]), [['系统.近期事件', true], ['系统.日志', true], ['标签', false]], '文字列表才列；对象组里面的不列');
  const nc = pickMod.summaryNotes('系统.近期事件');
  eq(nc, { path: '系统', summary: '近期事件', mergeAt: 0, openWarn: 0, eventAsk: 0, showDigests: 0, showEvents: 0 }, '合并、提醒、单独写大总结、固定放总结和大总结都关掉');
  eq([pickMod.summaryFieldOf({ notes: nc }), pickMod.summaryFieldOf({ notes: { path: '记事', summary: '摘要', mergeAt: 20 } }), pickMod.summaryFieldOf({})], ['系统.近期事件', '', ''], '认得出是不是指定摘要字段生成的');
  const base = { collections: [], notes: { path: '记事' } };
  eq(native.applyChoice(base, 'structure').notes, undefined, '②：完整的记事去掉');
  eq(native.applyChoice(base, 'structure', '系统.近期事件').notes, nc, '②指定了摘要字段：换成只有摘要一栏');
  eq(native.applyChoice({ collections: [], notes: nc }, 'structure').notes, nc, '保存时（不传字段）：只有摘要一栏的留着');
  eq(native.applyChoice({ collections: [], notes: nc }, 'structure', '').notes, undefined, '改成不指定：去掉');
  eq(native.applyChoice(base, 'disable', '系统.近期事件').notes, { path: '记事' }, '别的选择不动');
  const top = core.normalizeConfig({ collections: [], notes: pickMod.summaryNotes('标签') });
  eq([top.errors, top.config.notes.path, top.config.notes.summary], [[], '', '标签'], '最外层的字段：记事路径可以空');
  eq(core.normalizeConfig({ collections: [], notes: { summary: '' } }).errors.length, 1, '别的文字项还是不能空');
  eq([ai.validateConfig({ collections: [], notes: pickMod.summaryNotes('系统.数') }, stat).ok, ai.validateConfig({ collections: [], notes: pickMod.summaryNotes('系统.近期事件') }, stat).ok, ai.validateConfig({ collections: [], notes: pickMod.summaryNotes('系统.还没有') }, stat).ok], [false, true, true], '核对：指定的摘要字段在变量里却不是一列文字，不让保存；还没出现的不拦');
  const store = core.createStore();
  const s = { 标签: ['到了码头'] };
  eq([notesMod.collectNotes({ store, config: top.config, stat: s, floor: 2 }).added, s.标签, store.notes.summaries.map(x => x.text)], [1, [], ['到了码头']], '最外层的字段照样收进存档、清空');
});

console.log(`离线测试：通过 ${passed} 项，失败 ${failures.length} 项`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);
