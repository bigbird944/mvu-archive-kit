// 字段类型、临时编号和引用校验共用同一套路径匹配。卡级声明优先于集合声明。
import { splitPath } from './core.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
export function collectionAt(config, path) {
  const parts = splitPath(path);
  return (config?.collections || []).filter(col => {
    const base = splitPath(col.path);
    return parts.length > base.length && base.every((part, i) => parts[i] === part);
  }).sort((a, b) => splitPath(b.path).length - splitPath(a.path).length)[0] || null;
}
function match(rules, parts) {
  let best = null, score = -1;
  for (const [pattern, value] of Object.entries(rules || {})) {
    const p = splitPath(pattern);
    if (p.length !== parts.length || p.some((part, i) => part !== '*' && part !== parts[i])) continue;
    const rank = p.filter(part => part !== '*').length;
    if (rank > score) { best = value; score = rank; }
  }
  return object(best) ? best : null;
}
export function fieldRuleAt(config, path) {
  const parts = splitPath(path), col = collectionAt(config, parts);
  const local = col && match(col.fieldRules, parts.slice(splitPath(col.path).length + 1));
  const top = match(config?.fieldRules, parts);
  return local || top ? { ...local, ...top } : null;
}
const referenceName = /(?:归属|所在地|关系|关联|引用|编号|对象|事件|来源|来自|更正|定义|法则|效果|适用|编队|成员|人员|主体|客体|影响对象)$/u;
const textName = /(?:名称|别名|公开名号|描述|内容|概要|说明|备注|现状|经过|结果|原因|起因|时间|日期|详情|状态)$/u;
const locationText = /(?:地点|位置|场景)$/u;
export function referenceAt(config, path, inherited = null, {temporary = false} = {}) {
  const parts = splitPath(path), col = collectionAt(config, parts), rule = fieldRuleAt(config, parts);
  if (typeof rule?.reference === 'boolean') return rule.reference;
  const last = parts.at(-1), rel = col ? parts.slice(splitPath(col.path).length + 1).join('.') : parts.join('.');
  const listed = fields => fields?.some(field => field === rel || field === parts.join('.') || field === last);
  if (listed(col?.textFields)) return false;
  if (listed(col?.referenceFields)) return true;
  if (last && (last === col?.ownerField || last === config?.recall?.ownerField)) return true;
  if (referenceName.test(last || '')) return true;
  if (textName.test(last || '')) return false;
  // 旧卡的地点等字段可存自然语言。完整临时键则明确指向同轮对象，除非作者已声明为文字。
  if (!temporary && locationText.test(last || '')) return false;
  return inherited;
}
