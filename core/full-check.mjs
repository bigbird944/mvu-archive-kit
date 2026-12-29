import { fullFields } from './full-fields.mjs';

// 模型和外部直写不能通过替换父对象顺带改掉这些字段。手机业务入口另有逐项检查。
const reservedFields = new Set([
  '主角.编号','手机补充.角色档案版','手机补充.序号','手机补充.ero_power','手机补充.事件批注',
  '手机补充.流转记录','手机补充.常驻','手机补充.货架','手机补充.权益','角色.*.手机联系.星探来源',
  '角色.*.手机联系.已移除','物品.*.手机短号','物品.*.在途','据点.*.手机隐藏','载具.*.手机隐藏'
]);
const referenceTables = {
  '角色.*.关系':'角色','手机补充.编队':'角色','势力.*.关系':'势力','世界.*.世界演化.恶势力':'势力'
};
const fullOwn=(v,k)=>v!=null && Object.hasOwn(v,k);
const invalidKey=k=>!k || /[./~[\]\\]|^(?:__proto__|constructor|prototype)$/.test(k);
const byPath=(value,path)=>path.reduce((o,k)=>fullOwn(o,k)?o[k]:undefined,value);
const sameValue=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const validId=(id,domain)=>fullFields.prefixes[domain]?.some(p=>id.startsWith(p)&&/^\d{5,}$/.test(id.slice(p.length)));
const split = path => String(path ?? '').split('.').filter(Boolean);
const patternMatch = (pattern, path) => {
  const a = split(pattern), b = Array.isArray(path) ? path : split(path);
  return a.length === b.length && a.every((x, i) => x === '*' || x === b[i]);
};
const findRule = (rules, path) => {
  if (!rules || typeof rules !== 'object') return null;
  let best = null, score = -1;
  for (const [pattern, rule] of Object.entries(rules)) {
    if (!patternMatch(pattern, path)) continue;
    const s = split(pattern).filter(x => x !== '*').length;
    if (s > score) { score = s; best = rule; }
  }
  return best;
};
const customRuleAt = (decl, parts) => {
  const p = Array.isArray(parts) ? parts : split(parts);
  let best = null, score = -1;
  const top = decl?.fieldRules;
  if (top && typeof top === 'object') {
    const rule = findRule(top, p);
    if (rule) { best = rule; score = split(Object.keys(top).find(k => patternMatch(k, p)) || '').filter(x => x !== '*').length; }
  }
  for (const col of (Array.isArray(decl?.collections) ? decl.collections : [])) {
    const base = split(col.path);
    if (p.length <= base.length || !base.every((x, i) => x === p[i])) continue;
    const rel = p.slice(base.length + 1);
    const rules = col.fieldRules;
    if (!rules || typeof rules !== 'object') continue;
    for (const [pattern, rule] of Object.entries(rules)) {
      if (!patternMatch(pattern, rel)) continue;
      const s = split(pattern).filter(x => x !== '*').length;
      if (s > score) { score = s; best = rule; }
    }
  }
  return best;
};
const checkCustomType = (type, value, path) => {
  const fail = msg => { const e = Error(path.join('.') + ' ' + msg); e.code = 'field-type'; throw e; };
  if (type && typeof type === 'object' && !Array.isArray(type) && Object.hasOwn(type, 'enum')) {
    if (!type.enum.includes(value)) fail('值不在允许选项中');
    return;
  }
  if (Array.isArray(type)) {
    if (!Array.isArray(value)) fail('错误类型，应为列表');
    if (type.length) value.forEach((x, i) => checkCustomType(type[0], x, [...path, String(i)]));
    return;
  }
  if (type && typeof type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('错误类型，应为对象');
    for (const [k, x] of Object.entries(value)) {
      if (!Object.hasOwn(type, k)) fail(`字段不存在「${k}」`);
      checkCustomType(type[k], x, [...path, k]);
    }
    return;
  }
  if (type === 'array' || type === '列表') { if (!Array.isArray(value)) fail('错误类型，应为列表'); return; }
  if (type === 'object' || type === '对象') { if (!value || typeof value !== 'object' || Array.isArray(value)) fail('错误类型，应为对象'); return; }
  const aliases = { 文字: 'string', 数字: 'number', 真假值: 'boolean', 布尔: 'boolean', 字符串: 'string' };
  const wanted = aliases[type] || type;
  if (wanted === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) fail('错误类型，应为数字');
  else if (wanted === 'string' && typeof value !== 'string') fail('错误类型，应为文字');
  else if (wanted === 'boolean' && typeof value !== 'boolean') fail('错误类型，应为真假值');
};

export function fieldGuard({stat,store={},created=[],meta={},writer='model',declarations=null,onUnknown=null}) {
  const known=(domain,key)=>key==='char00000' && domain==='角色' ||
    validId(key,domain) && (created.includes(key)||fullOwn(byPath(stat,domain.split('.')),key)||fullOwn(store.objects?.[domain],key));
  function inspect(path,value,{remove=false,delta=false}={}){
    const error=(parts,msg)=>{throw Error(parts.join('.')+' '+msg)};
    if(!path.length) error(path,'不能整表覆盖');
    const rootPath = path.slice();
    function walk(type,parts,pattern,left,v,old){
      const name=pattern.join('.');
      const declared = customRuleAt(declarations, parts);
      if (!left.length && declared?.writable === false && writer !== 'phone') error(parts,'只读字段不能由模型写');
      if(meta.upFull===false && fullFields.phone.includes(name) ||
         meta.withRules===false && fullFields.rules.includes(name) ||
         meta.summaryMode==='keep-original' && /^记事\.(摘要|总结|大总结)$/.test(name))error(parts,'未启用');
      if(writer!=='phone' && reservedFields.has(name))error(parts,'由程序维护');
      if(!left.length && writer!=='phone' && old && typeof old==='object'){
        for(const field of reservedFields){
          if(!field.startsWith(name+'.'))continue;
          const tail=field.slice(name.length+1).split('.');
          if(byPath(old,tail)!==undefined && (remove || !sameValue(byPath(old,tail),byPath(v,tail))))
            error(parts,'不能覆盖程序维护的 '+field);
        }
      }
      if(!left.length && remove)return;
      if(type?.oneOf){
        const branch=type.oneOf.find(x=>x.操作?.enum?.includes((left.length?old:v)?.操作));
        if(!branch)error(parts,'操作类型不明');
        return walk(branch,parts,pattern,left,v,old);
      }
      if(type==='unknown')return;
      function next(k,tail,x){
        if(typeof k!=='string'||invalidKey(k))error([...parts,k],'键名无效');
        let child,field=k;
        if(Array.isArray(type)){
          if(!/^(?:0|[1-9]\d*|-)$/.test(k))error(parts,'列表需要下标');
          child=type[0];field='*';
        } else if(fullOwn(type,'*')){
          if(fullOwn(fullFields.prefixes,name) && (!validId(k,name)||k==='char00000'))error([...parts,k],'编号格式或类型错误');
          if(!remove && fullOwn(referenceTables,name) && !known(referenceTables[name],k))error([...parts,k],'找不到引用对象');
          child=type['*'];field='*';
        } else {
          if(!type||typeof type!=='object'||!fullOwn(type,k)){
            const custom = customRuleAt(declarations, [...parts, k]);
            if (custom) {
              if (custom.writable === false && writer !== 'phone') error([...parts, k], '只读字段不能由模型写');
              if (custom.type === undefined) error([...parts, k], '字段规则缺少类型声明');
              checkCustomType(custom.type, x, [...parts, k]);
              return;
            }
            const handled = typeof onUnknown === 'function' && onUnknown({ path: [...parts, k], relative: [...parts, k].slice(rootPath.length), rootPath: rootPath.slice(), value: x });
            if (handled === true) return;
            const hint=typeof type==='object'&&Object.keys(type).find(f=>f.length===k.length&&[...f].filter((c,i)=>c!==k[i]).length===1);
            const e = Error([...parts,k].join('.')+' 字段不存在'+(hint?'，请核对「'+hint+'」':''));
            e.code = 'unknown-field'; e.path = [...parts, k]; e.relative = [...parts, k].slice(rootPath.length);
            throw e;
          }
          child=type[k];
        }
        walk(child,[...parts,k],[...pattern,field],tail,x,fullOwn(old,k)?old[k]:undefined);
      }
      if(left.length)return next(left[0],left.slice(1),v);
      if(delta && type!=='number')error(parts,'只能增减数字');
      if(type?.enum){
        if(!type.enum.includes(v))error(parts,'值不在允许选项中');
      } else if(typeof type==='string'){
        if(typeof v!==type || type==='number'&&!Number.isFinite(v))error(parts,'错误类型，应为'+({string:'文字',number:'数字',boolean:'真假值'})[type]);
        if(/^角色\.\*\.关系\.\*\.(好感|信任|依赖|敌意|亲密|恐惧)$/.test(name) && !delta && Math.abs(v)>100)error(parts,'数值超出范围');
        if(/^角色\.\*\.(风格|观念|性格特征|偏好|习惯|特异点)\.\*\.名称$/.test(name) && (!v.trim()||v.length>80))error(parts,'名称为空或过长');
      } else {
        if(!v||typeof v!=='object'||Array.isArray(type)!==Array.isArray(v))error(parts,Array.isArray(type)?'应为数组':'应为对象');
        if(!Array.isArray(type)&&fullOwn(type,'名称')&&/^角色\.\*\..+\.\*$/.test(name)&&!fullOwn(v,'名称'))error(parts,'条目缺少名称');
        for(const [key,x] of Object.entries(v))next(key,[],x);
      }
    }
    walk(fullFields.fields,[],[],path,value,stat);
  }
  return inspect;
}
