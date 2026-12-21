// 只在开发时运行，扩展不依赖 Node 或额外下载 Zod。
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {readPresetFiles,assembleSections,buildMvuComponents} from '../core/mvupreset.mjs';
const require=createRequire(import.meta.url);
const z=require(process.env.MVK_TEST_ZOD||'zod');
const parseYaml=require('yaml').parse;
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
function describe(t) {
  const d=t._def;
  switch(d.type){
    case 'default': case 'prefault': case 'optional': return describe(d.innerType);
    case 'pipe': return describe(d.in._def.type==='transform'?d.out:d.in);
    case 'object': return Object.fromEntries(Object.entries(t.shape).map(([k,v])=>[k,describe(v)]));
    case 'record': return {'*':describe(d.valueType)};
    case 'array': return [describe(d.element)];
    case 'literal': return {enum:d.values};
    case 'enum': return {enum:t.options};
    case 'union': {
      const opts=d.options.filter(o=>o._def.type!=='undefined').map(describe);
      return opts.length===1?opts[0]:{oneOf:opts};
    }
    case 'number':case 'boolean':case 'string':case 'unknown':return d.type;
    default:throw Error('未处理 '+d.type);
  }
}
async function schema(upFull,withRules){
  const files=await readPresetFiles('全面向',read,{upFull});
  const assembled=assembleSections('全面向',files,{withRules});
  const body=assembled.schema.replace(/^import .+$/m,'');
  const shape=new Function('z','$',body+'\nreturn Schema;')(z,()=>{});
  const {adapterConfig}=buildMvuComponents('全面向',files,{withRules,parseYaml});
  const prefixes=Object.fromEntries(adapterConfig.collections.map(c=>[c.path,[...new Set([c.uidPrefix,...Object.values(c.uidPrefixBy?.map||{})])]]));
  return {fields:describe(shape),prefixes};
}
const {fields,prefixes}=await schema(true,true);
const withoutPhone=(await schema(false,true)).fields;
const withoutRules=(await schema(true,false)).fields;
function extra(a,b,p=''){
  if(!a||typeof a!=='object'||a.enum||a.oneOf||Array.isArray(a))return [];
  return Object.keys(a).flatMap(k=>Object.hasOwn(b,k)?extra(a[k],b[k],p+k+'.'):[p+k]);
}
const data={fields,prefixes,phone:extra(fields,withoutPhone),rules:extra(fields,withoutRules)};
const source='// 由参考规范/生成字段表.mjs 从全面向生成。* 表示动态键。'+'\nexport const fullFields = '+JSON.stringify(data,null,2)+';\n';
if(process.argv.includes('--check')){
  if(source!==read('core/full-fields.mjs').replaceAll('\r\n','\n'))throw Error('字段表需要重建');
}else writeFileSync(new URL('../core/full-fields.mjs',import.meta.url),source);
console.log('全面向',Object.keys(fields).length,'个根，联动与通用规则专用字段',data.phone,data.rules);
