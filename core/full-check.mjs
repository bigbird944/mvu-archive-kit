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
export function fieldGuard({stat,store={},created=[],meta={},writer='model'}) {
  const known=(domain,key)=>key==='char00000' && domain==='角色' ||
    validId(key,domain) && (created.includes(key)||fullOwn(byPath(stat,domain.split('.')),key)||fullOwn(store.objects?.[domain],key));
  function inspect(path,value,{remove=false,delta=false}={}){
    const error=(parts,msg)=>{throw Error(parts.join('.')+' '+msg)};
    if(!path.length) error(path,'不能整表覆盖');
    function walk(type,parts,pattern,left,v,old){
      const name=pattern.join('.');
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
            const hint=typeof type==='object'&&Object.keys(type).find(f=>f.length===k.length&&[...f].filter((c,i)=>c!==k[i]).length===1);
            error([...parts,k],'字段不存在'+(hint?'，请核对「'+hint+'」':''));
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
