import {getPath} from './core.mjs';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const name = v => typeof v === 'string' && !!v.trim();
const atom = v => name(v) || Number.isFinite(v) || typeof v === 'boolean';
const within = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const options = new Set(['where','fields','collections','ids','offset','limit','tier','maxChars','maxItemChars','select']);

// 查询条件只看已经剔除隐藏字段的公开对象。未知选项、无效路径不能放宽为全库。
export function retrievalOptions(input = {}) {
  if (!record(input) || Object.keys(input).some(k => !options.has(k))) return null;
  const o = {where:{}, fields:{}, offset:0, limit:20, tier:'full', maxChars:6000, maxItemChars:1200, ...input};
  if (!within(o.offset,0,Number.MAX_SAFE_INTEGER) || !within(o.limit,1,100) ||
      !within(o.maxChars,0,100000) || !within(o.maxItemChars,0,100000) ||
      !['anchor','brief','full'].includes(o.tier) || !record(o.fields) || !record(o.where)) return null;
  for (const key of ['collections','ids','select']) {
    if (key in o && (!Array.isArray(o[key]) || !o[key].every(name))) return null;
  }
  const tests = [];
  for (const [key,value] of Object.entries(o.where)) {
    const path = Object.hasOwn(o.fields,key) ? o.fields[key] : key;
    const allowed = Array.isArray(value) ? value : [value];
    if (!name(path) || !allowed.every(atom)) return null;
    tests.push(data => {
      const field = getPath(data,path);
      return (Array.isArray(field) ? field : [field]).some(v => allowed.includes(v));
    });
  }
  const ids = o.ids && new Set(o.ids), cols = o.collections && new Set(o.collections);
  return {...o, matches: row => (!ids || ids.has(row.key)) && (!cols || cols.has(row.collection)) &&
    tests.every(test => test(row.data))};
}

// 整字段取舍，避免把否定句、编号、JSON 或一个字截成半截。按 select 顺序保留关键依据。
function fit(row, o, cap) {
  const {data, ...base} = row;
  const fields = record(data) ? Object.keys(data) : [];
  const keys = o.select ? [...new Set(o.select)].filter(k => fields.includes(k)) : fields;
  const item = {...base};
  if (data !== undefined) item.data = record(data) ? {} : data;
  if (JSON.stringify(item).length > cap) item.aliases = [];
  if (JSON.stringify(item).length > cap) return null;
  let dropped = item.aliases.length !== base.aliases.length;
  for (const key of keys) {
    const next = {...item, data:{...item.data, [key]:data[key]}};
    if (JSON.stringify(next).length <= cap) item.data = next.data;
    else dropped = true;
  }
  return {item, line:JSON.stringify(item), dropped};
}

// 计量对象是调用方可直接使用的 JSON 行文本，包含换行，元数据不计入。
export function pageRows(rows, o) {
  const items = [], lines = [], clipped = [];
  let chars = 0, tooLarge = 0, cursor = o.offset;
  while (cursor < rows.length && items.length < o.limit) {
    const row = rows[cursor];
    const result = fit(row,o,Math.min(o.maxItemChars,o.maxChars));
    if (!result) { tooLarge++; cursor++; continue; }
    const size = result.line.length + (lines.length ? 1 : 0);
    if (chars + size > o.maxChars) break;
    if (result.dropped) clipped.push(row.key);
    items.push(result.item);
    lines.push(result.line);
    chars += size;
    cursor++;
  }
  const next = cursor < rows.length ? cursor : null;
  const reason = next == null ? null : items.length === o.limit ? 'limit' : 'budget';
  return {status:rows.length ? 'hit' : 'empty', items, text:lines.join('\n'), chars, total:rows.length, next,
    omitted:{before:Math.min(o.offset,rows.length), after:Math.max(0,rows.length-cursor), tooLarge, clipped, reason},
    incomplete:!!(tooLarge || clipped.length || next != null || (o.offset && rows.length))};
}
