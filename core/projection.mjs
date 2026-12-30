// 映射只访问公开对象自身的字段。配置没有表达式执行能力。
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
const key = k => typeof k === 'string' && !!k.trim() && !k.startsWith('$') &&
  !['__proto__','prototype','constructor'].includes(k);
const path = k => key(k) && k.split('.').every(key);
const atom = x => ['string','boolean'].includes(typeof x) || Number.isFinite(x);

export function lookup(row, field) {
  if (!path(field)) return undefined;
  for (const name of field.split('.')) {
    if (row == null || typeof row !== 'object' || !Object.hasOwn(row,name)) return undefined;
    row = row[name];
  }
  return row;
}

function validRule(rule) {
  if (typeof rule === 'string') return path(rule);
  if (!record(rule) || !path(rule.来源) || Object.keys(rule).some(k=>
    !['来源','映射','枚举','默认','引用','除以','倍率'].includes(k))) return false;
  if ('默认' in rule && !atom(rule.默认)) return false;
  if ('引用' in rule && !key(rule.引用)) return false;
  if ('除以' in rule && !path(rule.除以)) return false;
  if ('倍率' in rule && !Number.isFinite(rule.倍率)) return false;
  if ('枚举' in rule && (!record(rule.枚举) || !Object.values(rule.枚举).every(atom))) return false;
  if ('映射' in rule && (!Array.isArray(rule.映射) || !rule.映射.every(r =>
    record(r) && Number.isFinite(r.最小值) && atom(r.显示)))) return false;
  return ['引用','枚举','映射'].filter(k=>k in rule).length <= 1;
}

export function checkViews(views,collections,errors) {
  if (views === undefined) return;
  if (!record(views) || !Object.keys(views).length) return errors.push('只读镜像需要至少一个视图');
  for (const [name,v] of Object.entries(views)) {
    const fields = v?.字段;
    if (!key(name) || name.includes('.') || !record(v) ||
      Object.keys(v).some(k=>!['集合','范围','字段','条件','编号','上限'].includes(k)) ||
      !collections.some(c=>!c.inbox && c.id===v.集合) ||
      !['全部','当前','归档','相关'].includes(v.范围) ||
      (v.上限 !== undefined && (!Number.isSafeInteger(v.上限) || v.上限<1)) ||
      (v.编号 !== undefined && (!Array.isArray(v.编号) || !v.编号.every(key))) ||
      (v.条件 !== undefined && (!record(v.条件) || !Object.entries(v.条件).every(([p,x])=>path(p)&&atom(x)))) ||
      !record(fields) || !Object.keys(fields).length ||
      !Object.entries(fields).every(([k,r])=>key(k) && validRule(r) &&
        (!r.引用 || collections.some(c=>!c.inbox && c.id===r.引用))))
      errors.push('只读镜像「'+name+'」请检查集合、范围、字段和条件，引用必须指向已声明的普通集合');
  }
}

function mapped(data,rule,reference) {
  if (typeof rule === 'string') return lookup(data,rule);
  let x = lookup(data,rule.来源);
  if (x == null) return rule.默认;
  if (rule.引用) {
    const ref = id => reference(rule.引用,id) ?? rule.默认;
    return Array.isArray(x) ? x.map(ref).filter(v=>v!==undefined) : ref(x);
  }
  if (rule.除以) {
    const divisor = lookup(data,rule.除以);
    if (!Number.isFinite(x) || !Number.isFinite(divisor) || !divisor) return rule.默认;
    x /= divisor;
  }
  if (rule.倍率 !== undefined) x = Number.isFinite(x) ? x*rule.倍率 : NaN;
  if (typeof x === 'number' && !Number.isFinite(x)) return rule.默认;
  if (rule.枚举) return atom(x) && Object.hasOwn(rule.枚举,x) ? rule.枚举[x] : rule.默认;
  if (rule.映射) {
    let best;
    for (const r of rule.映射)
      if (Number.isFinite(x) && x>=r.最小值 && (!best || best.最小值<r.最小值)) best=r;
    return best?.显示 ?? rule.默认;
  }
  return x;
}

export function project(row,spec,reference) {
  const pairs = Object.entries(spec.字段).map(([k,r])=>[k,mapped(row.data,r,reference)]);
  return Object.fromEntries(pairs.filter(([,x])=>x!==undefined));
}
