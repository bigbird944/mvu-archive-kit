// 只读检查。用实际快照判断空缺，不从镜像的展示值反推，也不参与发号或写回。
import { currentArchive, getPath, hiddenList, splitPath } from './core.mjs';
import { fieldRuleAt } from './field-rules.mjs';
import { allObjects, publicPage, readContext, superseded } from './read.mjs';
import { lookup } from './projection.mjs';
import { retrievalOptions } from './retrieval.mjs';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const valid = path => typeof path === 'string' && path.split('.').every(k =>
  k.trim() && k === k.trim() && !k.startsWith('$') && !/[*/~[\]\r\n]/.test(k) &&
  !['__proto__','constructor','prototype'].includes(k));

// 只判断实际值。任何语言的非空白文本（包括 "null"）都不做语义推断。
const emptyKinds = ['null', 'blankString', 'emptyArray', 'emptyObject'];
function emptyKind(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' && !value.trim()) return 'blankString';
  if (Array.isArray(value) && !value.length) return 'emptyArray';
  if (record(value) && !Object.keys(value).length) return 'emptyObject';
}

export function isEmptyFieldValue(value) {
  return value === undefined || emptyKind(value) !== undefined;
}

// 父项被隐藏时不提示子项。子项被过滤后，也不能把剩余的空容器当作可覆盖的缺项。
function overlaps(pattern, parts) {
  const rule = splitPath(pattern);
  if (rule.length === 2 && rule[0] === '*') return parts.includes(rule[1]);
  return rule.slice(0, parts.length).every((p,i) => p === '*' || p === parts[i]);
}

export function inspectEmptyFields({config, store, variables}, {fields = {}, allowEmpty = {}} = {}) {
  const invalid = {status:'invalid', blocked:false};
  const filter = Object.hasOwn(config,'retrieval') ? retrievalOptions(config.retrieval) : undefined;
  if (filter === null || !record(fields) || !record(allowEmpty)) return invalid;
  const columns = new Map(config.collections.filter(c => !c.inbox && valid(c.path)).map(c => [c.id,c]));
  const paths = new Set([...columns.values()].map(c => c.path));
  const warnings = new Set();
  for (const [path,list] of Object.entries(fields)) {
    if (!valid(path) || !Array.isArray(list) || !list.every(valid)) return invalid;
    if (!paths.has(path)) warnings.add(path + ' 未配置或为投递口');
    else if (list.length && !record(getPath(variables,path))) warnings.add(path + ' 写入区缺失或格式不符，无法完整检查');
  }
  const exceptions = new Map();
  for (const [path,rules] of Object.entries(allowEmpty)) {
    if (!valid(path) || !(Array.isArray(rules) || record(rules))) return invalid;
    if (!paths.has(path)) warnings.add(path + ' 未配置或为投递口');
    // 兼容旧版字段列表，列出的字段允许全部四种空值，但缺键始终提醒。
    const entries = Array.isArray(rules) ? Array.from(rules,field => [field,emptyKinds]) : Object.entries(rules);
    for (const [field,kinds] of entries) {
      if (!valid(field) || !Array.isArray(kinds) || !kinds.length ||
          !Array.from(kinds).every(kind => emptyKinds.includes(kind))) return invalid;
    }
    exceptions.set(path,new Map(entries));
  }
  const objects = [];
  let totalObjects = 0, missingCount = 0;
  const ctx = readContext({config, store, variables});
  let rows = allObjects(ctx);
  if (filter) {
    if (filter.tier !== 'full') return {status:'unavailable', blocked:false};
    if (filter.ids || filter.collections || filter.select || Object.keys(filter.where).length)
      warnings.add('仅检查检索条件允许的对象和字段');
    // 用筛选结果限定可检查的编号。不要把出于篇幅省略的字段当成缺键。
    const page = publicPage(ctx,rows.filter(row => !superseded(ctx,row)),filter);
    const ids = new Set(page.items.map(item => JSON.stringify([item.collection,item.key])));
    rows = rows.filter(row => ids.has(JSON.stringify([row.collection,row.key])));
    if (page.items.length < page.total) warnings.add('检索限制内仅检查当前页');
  }
  for (const row of rows) {
    const {collection, key:uid, data} = row;
    const col = columns.get(collection);
    if (!col || uid.startsWith('$')) continue;
    const snap = row.source === 'archive' ? currentArchive(store,collection,uid) : null;
    if (row.source === 'archive' && !snap) continue;
    const {path} = col;
    if (!record(data)) { warnings.add(path + ' 有非对象记录'); continue; }
    // 只有作者明确列出的字段才进入提示，避免将动态字典键、私有数据当作字段名发送。
    const list = Object.hasOwn(fields,path) ? fields[path] : null;
    if (!list) { warnings.add('有集合未列补漏字段'); continue; }
    if (!list.length) continue;
    const base = [...splitPath(path), uid];
    const hasRules = col.fieldRules || config.fieldRules;
    if (hasRules && base.some((_,i) => {
      const rule = fieldRuleAt(config,base.slice(0,i+1));
      return rule?.writable === false || rule?.readable === false;
    })) continue;
    const hidden = hiddenList(col,uid);
    if (hidden.includes('*')) continue;
    const missing = [], empty = [];
    for (const field of new Set(list)) {
      const parts = field.split('.');
      if (hidden.some(pattern => overlaps(pattern,parts))) continue;
      if (filter?.select && !filter.select.includes(parts[0])) continue;
      if (hasRules && parts.some((_,i) => {
        const rule = fieldRuleAt(config,[...base,...parts.slice(0,i+1)]);
        return rule?.writable === false || rule?.readable === false;
      })) continue;
      const value = lookup(data,field);
      if (value === undefined) { missing.push(field); continue; }
      const kind = emptyKind(value);
      if (!kind || exceptions.get(path)?.get(field)?.includes(kind)) continue;
      // 只有私有子项的对象在公开副本中也会变成 {}，不能建议覆盖它。
      if (kind === 'emptyObject') {
        // 与 resolve 的浅合并一致，桩上的顶层键优先于存档。
        const current = getPath(variables,base);
        const original = record(current) && Object.hasOwn(current,parts[0]) ? current : snap?.data;
        if (!isEmptyFieldValue(lookup(original,field))) continue;
      }
      empty.push(field);
    }
    totalObjects++;
    if (missing.length || empty.length) {
      missingCount += missing.length + empty.length;
      objects.push({path, uid, missing, empty});
    }
  }
  return {status:'ok', blocked:false, totalObjects, missingCount, objects, warnings:[...warnings]};
}
