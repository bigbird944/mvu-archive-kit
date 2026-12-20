import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('..', import.meta.url));
const standardRoot = join(root, '参考规范', '墨月标准');
const presets = ['必装', '战斗向', '生活向', '全面向'];
const requiredRulePaths = {
  必装: ['世界', '世界法则', '主角.经验', '主角.属性点', '记事.大总结'],
  战斗向: ['当前场景.战斗中', '当前场景.回合', '状态效果', '效果', '形态', '特质'],
  生活向: ['当前场景.温度', '当前场景.经过天数', '主角.生理', '传闻'],
  全面向: ['当前场景.战斗中', '当前场景.经过天数', '状态效果', '传闻', '记事.大总结'],
};

function hasRulePath(value, path) {
  let current = value;
  for (const segment of path.split('.')) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, segment)) return false;
    current = current[segment];
  }
  return !!current && typeof current === 'object' && typeof current.check === 'string';
}

for (const preset of presets) {
  test('墨月标准模板 ' + preset, () => {
    const dir = join(standardRoot, preset);
    for (const name of ['schema.js', 'initvar.yaml', '变量更新规则.yaml']) {
      assert.equal(existsSync(join(dir, name)), true, preset + '/' + name + ' 存在');
    }
    const schema = readFileSync(join(dir, 'schema.js'), 'utf8');
    assert.match(schema, /export const Schema\s*=\s*z\.object/);
    assert.match(schema, /registerMvuSchema\s*\(\s*Schema\s*\)/);
    const init = parse(readFileSync(join(dir, 'initvar.yaml'), 'utf8'));
    assert.equal(Object.hasOwn(init, 'stat_data'), false);
    assert.equal(init.主角.编号, 'char00000');
    const rules = parse(readFileSync(join(dir, '变量更新规则.yaml'), 'utf8'));
    assert.equal(typeof rules.变量更新规则, 'object');
    assert.equal(typeof rules.变量更新规则.主角.状态.check, 'string');
    for (const path of requiredRulePaths[preset]) assert.equal(hasRulePath(rules.变量更新规则, path), true, preset + '/' + path + ' 规则存在');
    const ruleText = readFileSync(join(dir, '变量更新规则.yaml'), 'utf8');
    assert.doesNotMatch(ruleText, /生活状态|未知动态键|请自行填写|待填写/);
    if (preset === '战斗向' || preset === '全面向') {
      assert.match(ruleText, /资源:\r?\n\s+type: "Record<string, \{ 当前: number; 上限:/);
      assert.match(ruleText, /状态效果:/);
    }
    if (preset === '生活向' || preset === '全面向') assert.match(ruleText, /传闻:/);
  });
}
