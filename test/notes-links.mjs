import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, normalizeConfig } from '../core/core.mjs';
import { collectNotes, insertSummaries } from '../core/notes.mjs';

const configOf = () => {
  const normalized = normalizeConfig({
    collections: [
      { id: '人', path: '人', nameField: '名' },
      { id: '物', path: '物', nameField: '名' },
    ],
    notes: { path: '记事', summary: '摘要' },
  }).config;
  return { ...normalized, summaryLinks: { collection: '人', fields: ['持有物', '关系'] } };
};

test('A10 摘要来源按逐条编号核对，缺编号时不把整轮对象硬贴上去', () => {
  const config = configOf();
  const stat = {
    人: {
      char00001: { 名: '甲', 持有物: ['item00001'], 关系: ['char00002'] },
      char00002: { 名: '乙' },
    },
    物: { item00001: { 名: '书' } },
    记事: { 摘要: ['char00001 买到书', '没有编号的摘要'] },
  };
  const store = createStore();
  const result = collectNotes({ store, config, stat, floor: 2, touched: ['char00001', 'item00001'] });
  assert.equal(result.added, 2);
  assert.deepEqual(store.notes.summaries.map(x => x.uids), [['char00001', 'item00001', 'char00002'], []]);
});

test('A10 同楼补收仍沿用逐条来源规则，来源对象离场也保留历史编号', () => {
  const config = configOf();
  const stat = {
    人: { char00001: { 名: '甲', 持有物: ['item00001'] } },
    物: { item00001: { 名: '书' } },
    记事: { 摘要: ['char00001 找回书'] },
  };
  const store = createStore();
  insertSummaries({ store, config, stat, floor: 3, touched: ['char00001'] });
  stat.人 = {};
  assert.deepEqual(store.notes.summaries[0].uids, ['char00001', 'item00001']);
});
