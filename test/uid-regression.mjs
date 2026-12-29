import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../core/core.mjs';
import { assignUids, checkReferences, guardFullCommands, survivingCreated } from '../core/uid.mjs';
import { parseKitEntries } from '../core/kitentry.mjs';

const makeConfig = extra => normalizeConfig({
  collections: [
    { id: '角色', path: '角色', nameField: '名称', uidPrefix: 'char' },
    { id: '物品', path: '物品', nameField: '名称', ownerField: '归属', uidPrefix: 'item', ...extra },
    { id: '场景', path: '场景', nameField: '名称', uidPrefix: 'loc' },
  ],
}).config;

test('引用校验按字段区分编号和普通文字', () => {
  const config = makeConfig({ referenceFields: ['目标'], textFields: ['备注'] });
  const stat = {
    角色: { char00001: { 名称: '甲' } },
    物品: { item00001: { 名称: '旧物' } },
    场景: {},
  };
  const commands = [
    { type: 'set', args: ['场景.当前地点', '"char99999"'] },
    { type: 'set', args: ['物品.item00001.归属', '"char99999"'] },
    { type: 'insert', args: ['物品', 'item00002', JSON.stringify({
      名称: '新物',
      目标: 'char99999',
      备注: 'char99999',
      说明: 'char99999',
      关联: ['char00001', 'char99999'],
    })] },
  ];
  const result = checkReferences({ config, stat, store: { objects: {} }, commands });
  assert.deepEqual(result.dropped, [{ path: '物品.item00001.归属', value: 'char99999' }]);
  assert.deepEqual(result.pruned.map(x => x.value), ['char99999', 'char99999']);
  assert.equal(commands.length, 2);
  assert.equal(commands[0].args[1], '"char99999"');
  const inserted = JSON.parse(commands[1].args[2]);
  assert.deepEqual(inserted, {
    名称: '新物',
    备注: 'char99999',
    说明: 'char99999',
    关联: ['char00001'],
  });
});

test('卡端中文作者参数能声明引用字段和普通文字字段', () => {
  const parsed = parseKitEntries({
    entries: [{ comment: '[mvu_kit]', content: '角色:\n  引用字段: [目标]\n  普通文字字段: [备注]\n  编号前缀: char' }],
    parse: () => ({ 角色: { 引用字段: ['目标'], 普通文字字段: ['备注'], 编号前缀: 'char' } }),
  });
  assert.deepEqual(parsed.config.collections[0].referenceFields, ['目标']);
  assert.deepEqual(parsed.config.collections[0].textFields, ['备注']);
});

test('同一对象的多条合法更新共用一个正式编号', () => {
  const config = makeConfig();
  const stat = { 角色: { char00003: { 名称: '旧人' } }, 物品: {}, 场景: {} };
  const commands = [
    { type: 'insert', args: ['角色', '"新#1"', '{"名称":"新客"}'] },
    { type: 'set', args: ['角色.新#1.状态', '"在场"'] },
    { type: 'set', args: ['角色.char00003.同伴', '"新#1"'] },
  ];
  const result = assignUids({ config, stat, store: { objects: {} }, commands });
  assert.deepEqual(result.assigned, [{ temp: '新#1', uid: 'char00004', collection: '角色' }]);
  assert.deepEqual(result.conflicts, []);
  assert.equal(commands[0].args[1], '"char00004"');
  assert.equal(commands[1].args[0], '角色.char00004.状态');
  assert.equal(commands[2].args[1], '"char00004"');
});

test('同一临时号跨集合使用时报告冲突，不静默合并', () => {
  const config = makeConfig();
  const commands = [
    { type: 'insert', args: ['角色', '"新#1"', '{"名称":"人"}'] },
    { type: 'insert', args: ['物品', '"新#1"', '{"名称":"物"}'] },
  ];
  const result = assignUids({ config, stat: {}, store: { objects: {} }, commands });
  assert.deepEqual(result.assigned, []);
  assert.deepEqual(result.dangling, []);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].temp, '新#1');
  assert.match(result.conflicts[0].reason, /不同集合/);
  assert.deepEqual(commands, []);
});

test('同一集合重复建档也报告冲突，避免两个对象共用一个编号', () => {
  const config = makeConfig();
  const commands = [
    { type: 'insert', args: ['角色', '"新#2"', '{"名称":"甲"}'] },
    { type: 'insert', args: ['角色', '"新#2"', '{"名称":"乙"}'] },
  ];
  const result = assignUids({ config, stat: {}, store: { objects: {} }, commands });
  assert.equal(result.assigned.length, 0);
  assert.equal(result.conflicts.length, 1);
  assert.match(result.conflicts[0].reason, /多个新对象/);
  assert.deepEqual(commands, []);
});

test('字段保护拒收对象后，不再把该编号当成同轮有效引用', () => {
  const config = normalizeConfig({
    fieldRules: { '当前场景.当前地点': { type: 'string', reference: true } },
    collections: [
      { id: '地点', path: '地点', nameField: '名称', uidPrefix: 'loc' },
      { id: '角色', path: '角色', nameField: '名称', uidPrefix: 'char' },
      { id: '物品', path: '物品', nameField: '名称', uidPrefix: 'item' },
      { id: '事项', path: '事项', nameField: '名称', uidPrefix: 'task' },
    ],
  }).config;
  const stat = { 当前场景: {}, 地点: {}, 角色: {}, 物品: {}, 事项: {} };
  const commands = [
    { type: 'insert', args: ['地点', '新#1', JSON.stringify({ 名称: '钟表铺', 层级: 123 })] },
    { type: 'insert', args: ['角色', '新#2', JSON.stringify({ 名称: '顾芸', 所在地: '新#1' })] },
    { type: 'insert', args: ['物品', '新#3', JSON.stringify({ 名称: '镊子' })] },
    { type: 'insert', args: ['事项', '新#4', JSON.stringify({ 名称: '归还', 关键对象: ['新#3'] })] },
    { type: 'set', args: ['当前场景.当前地点', '"新#1"'] },
  ];
  const ids = assignUids({ config, stat, store: { objects: {} }, commands });
  const failed = guardFullCommands({ stat, store: { objects: {} }, commands, created: ids.assigned.map(x => x.uid), meta: { upFull: true }, config });
  const created = survivingCreated({ config, commands, assigned: ids.assigned });
  assert.equal(created.includes('loc00001'), false);
  assert.deepEqual(failed.map(x => x.reason).length, 1);
  const refs = checkReferences({ config, stat, store: { objects: {} }, commands, created });
  assert.ok(refs.dropped.some(x => x.path === '当前场景.当前地点'));
  assert.ok(refs.pruned.some(x => x.value === 'loc00001'));
  assert.equal(refs.pruned.some(x => x.value === 'item00001'), false);
});

test('卡可声明自定义字段的类型、引用和权限，未登记键只影响该字段', () => {
  const config = normalizeConfig({
    collections: [{ id: '角色', path: '角色', nameField: '名称', uidPrefix: 'char' }, { id: '地点', path: '地点', nameField: '名称', uidPrefix: 'loc', fieldRules: {
      面积: { type: 'string' },
      管理者: { type: 'string', reference: true },
      内部标记: { type: 'string', writable: false, readable: false },
    } }],
  }).config;
  const stat = { 角色: {}, 地点: {} };
  const commands = [{ type: 'insert', args: ['地点', '新#1', JSON.stringify({ 名称: '铺子', 面积: '30平方米', 管理者: 'char00001', 未登记: '保留不了' })] }];
  const ids = assignUids({ config, stat, store: { objects: {} }, commands });
  const failed = guardFullCommands({ stat, store: { objects: {} }, commands, created: ids.assigned.map(x => x.uid), meta: { upFull: true }, config });
  assert.equal(failed.length, 0);
  assert.ok(failed.diagnostics?.some(x => x.path.endsWith('.未登记')));
  const saved = JSON.parse(commands[0].args[2]);
  assert.deepEqual(saved, { 名称: '铺子', 面积: '30平方米', 管理者: 'char00001' });

  const readOnly = [{ type: 'set', args: ['地点.loc00001.内部标记', '"x"'] }];
  const denied = guardFullCommands({ stat: { 地点: { loc00001: {} } }, store: { objects: {} }, commands: readOnly, meta: { upFull: true }, config });
  assert.equal(denied.length, 1);
  assert.match(denied[0].reason, /只读/);

  const refs = checkReferences({ config, stat, store: { objects: {} }, commands: [{ type: 'set', args: ['地点.loc00001.管理者', '"char99999"'] }] });
  assert.equal(refs.dropped.length, 1);
});

test('作者参数接受字段规则、字段类型和字段权限', () => {
  const parsed = parseKitEntries({
    entries: [{ comment: '[mvu_kit]', content: '地点:\n  编号前缀: loc\n  字段类型:\n    面积: 文字\n  字段权限:\n    内部标记: 只读\n  字段规则:\n    管理者:\n      类型: 文字\n      引用: true' }],
    parse: () => ({ 地点: { 编号前缀: 'loc', 字段类型: { 面积: '文字' }, 字段权限: { 内部标记: '只读' }, 字段规则: { 管理者: { 类型: '文字', 引用: true } } } }),
  });
  assert.equal(parsed.errors.length, 0);
  const checked = normalizeConfig(parsed.config).config;
  assert.equal(checked.collections[0].fieldRules.面积.type, '文字');
  assert.equal(checked.collections[0].fieldRules.内部标记.writable, false);
  assert.equal(checked.collections[0].fieldRules.管理者.reference, true);
  const split = normalizeConfig({
    fieldTypes: { '当前场景.当前地点': 'string' },
    fieldPermissions: { '当前场景.当前地点': '只读' },
    collections: [],
  }).config;
  assert.equal(split.fieldRules['当前场景.当前地点'].writable, false);
});

test('同一条新对象逐个跳过多个未知键，再继续检查类型和权限', () => {
  const config = normalizeConfig({ collections: [{ id: '物品', path: '物品', nameField: '名称', uidPrefix: 'item' }] }).config;
  const stat = { 物品: {} };
  const make = value => [{ type: 'insert', args: ['物品', 'item00001', JSON.stringify(value)] }];

  const many = make({ 名称: '钱包', 活跃: true, 重量: '20克', 材质: '牛皮', 数量: 1 });
  const kept = guardFullCommands({ stat, store: { objects: {} }, commands: many, created: ['item00001'], meta: { upFull: true }, config });
  assert.equal(kept.length, 0);
  assert.deepEqual(kept.diagnostics.map(x => x.path), ['物品.item00001.重量', '物品.item00001.材质']);
  assert.deepEqual(JSON.parse(many[0].args[2]), { 名称: '钱包', 活跃: true, 数量: 1 });

  for (const value of [
    { 名称: '钱包', 重量: '20克', 材质: '牛皮', 活跃: '不是布尔值' },
    { 名称: '钱包', 活跃: '不是布尔值', 重量: '20克', 材质: '牛皮' },
  ]) {
    const commands = make(value);
    const failed = guardFullCommands({ stat, store: { objects: {} }, commands, created: ['item00001'], meta: { upFull: true }, config });
    assert.equal(failed.length, 1);
    assert.match(failed[0].reason, /活跃/);
    assert.equal(commands.length, 0);
  }
});
