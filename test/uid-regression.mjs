import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../core/core.mjs';
import { assignUids, checkReferences } from '../core/uid.mjs';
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
