import {fieldRuleAt, referenceAt} from './field-rules.mjs';
import {splitPath, getPath, latestOf, recordObject, SUMMARY_BACKUP_KEY, UID_LIKE, presetPlayer, PLAYER_ID} from './core.mjs';
import {same} from './history.mjs';
import {stringHash} from './vector.mjs';
import {messageSig, replyId} from './reply.mjs';

const format = 'mvk-archive-snapshot';
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
const safe = k => typeof k === 'string' && !!k.trim() && !Object.hasOwn(Object.prototype,k) && k !== 'prototype';
const floorNumber = i => Number.isSafeInteger(i) && i >= 0;
const signature = row => [replyId(row) ?? row.send_date ?? null, !!row.is_user, row.swipe_id ?? 0, stringHash(String(row.mes ?? ''))];
const layout = config => config.collections.map(c => [c.id,c.path,c.uid?.prefix ?? null]);

// 只封装聊天内按楼保存的定期备份。卡安装备份是另一种文件，不能混用。
export function exportCheckpoint({store,chat,avatar,config},floor) {
  const point = store?.backups?.find(p => p.floor === floor);
  if (store?.version !== 2 || !record(point?.data) || !floorNumber(floor) || !chat?.[floor] || !avatar || !config)
    throw Error('缺少同版本备份、角色卡或原楼，无法导出。');
  const messages = chat.slice(0,floor+1);
  for (const [i,row] of messages.entries()) {
    const sig = store.floorSigs?.[i];
    if (sig && sig !== messageSig(row)) throw Error('备份楼层与当前聊天不符。');
  }
  const data = structuredClone(point.data);
  return {format,version:1,avatar,layout:layout(config),prefix:messages.map(signature),floor,data,
    checksum:stringHash(JSON.stringify(data))};
}

function check(input, target) {
  const {store,chat,config,avatar,variables = {}} = target;
  const conflicts = [], missing = [], errors = [], add = [], summaries = [];
  const report = {status:'blocked',conflicts,missing,errors,added:0,unchanged:0,
    unavailable:['楼层变量和交易','历史变化节点','图鉴编辑与摘要合并进度','各条候选的摘要副本']};
  const stop = message => { errors.push(message); return {report}; };
  if (!record(input) || !record(input.data) || !floorNumber(input.floor)) return stop('备份格式损坏或文件类型不符');
  if (!config || !avatar || !Array.isArray(chat) || !chat[input.floor]) return stop('缺少原楼或卡配置');
  if (store?.version !== 2 || !record(store.objects)) return stop('当前仓库版本不支持恢复，请保留原档');
  const {floor,data} = input;
  if (!Object.hasOwn(input,'format') && !Object.hasOwn(input,'version')) {
    // 无版本旧备份没有聊天身份，只承认还在当前仓库内的同一份。
    if (!store.backups?.some(p => p.floor === floor && same(p.data,data))) return stop('旧备份缺少可核对的原件');
  } else {
    if (input.format !== format || input.version !== 1) return stop('不支持的备份版本');
    if (input.checksum !== stringHash(JSON.stringify(data))) errors.push('备份内容与导出时不一致');
    if (input.avatar !== avatar || !same(input.layout,layout(config))) return stop('角色卡或集合配置不一致');
    if (!same(input.prefix,chat.slice(0,floor+1).map(signature))) return stop('分支、候选或楼层内容不一致');
  }
  const owners = new Map(), refs = [];
  if (variables.主角?.编号 === PLAYER_ID) {
    if (!presetPlayer(variables,config,store)) return stop('主角编号 char00000 无法唯一核对');
    register(PLAYER_ID, '主角');
  }
  function register(id,col) {
    if (owners.has(id) && owners.get(id) !== col) conflicts.push(id);
    else owners.set(id,col);
  }
  for (const col of config.collections) {
    if (store.objects[col.id] != null && !record(store.objects[col.id])) return stop('当前集合损坏 '+col.id);
    for (const id of Object.keys(store.objects[col.id] || {})) register(id,col.id);
    for (const id of Object.keys(getPath(variables,col.path) || {})) register(id,col.id);
  }
  const oldNotes = store.notes?.summaries || [];
  if (!Array.isArray(oldNotes) || oldNotes.some(n=>!record(n) || !n.id || !floorNumber(n.floor)) ||
      new Set(oldNotes.map(n=>n.id)).size !== oldNotes.length) return stop('原摘要存在缺失或重复编号，请核对原档');
  for (const [section,table] of Object.entries(data)) {
    if (!safe(section) || !record(table)) { errors.push('分区损坏 '+section); continue; }
    const col = config.collections.find(c => c.id === section);
    if (!col && section !== SUMMARY_BACKUP_KEY) { errors.push('未知集合 '+section); continue; }
    for (const [id,value] of Object.entries(table)) {
      if (!safe(id) || !record(value)) { errors.push('无效条目 '+id); continue; }
      if (section === SUMMARY_BACKUP_KEY) {
        if (!config.notes || value.id !== id || !floorNumber(value.floor) || value.floor > floor ||
            typeof value.text !== 'string' || !Array.isArray(value.uids) || !value.uids.every(safe)) {
          errors.push('摘要损坏或缺少记事配置 '+id); continue;
        }
        const old = oldNotes.find(n => n.id === id);
        if (old && !same(old,value)) conflicts.push(id);
        else if (old) report.unchanged++;
        else summaries.push(value);
        if (!value.gone) for (const ref of value.uids) refs.push([id,ref]);
        continue;
      }
      if (section===config.notes?.experience) {
        if (value._reply && chat.slice(0,floor+1).filter(m=>messageSig(m)===value._reply).length!==1)
          errors.push('经历来源楼无法唯一核对 '+id);
        for (const ref of [value.对象,...(value.关联对象||[]),...(value.关联事件||[]),value.更正].filter(Boolean)) refs.push([id,ref]);
      }
      register(id,section);
      const entry = store.objects[section]?.[id], old = latestOf(entry);
      const live = getPath(variables,col.path)?.[id];
      if ((entry && !old) || (old && !same(old.data,value)) || (live !== undefined && !same(live,value))) conflicts.push(id);
      else if (old) report.unchanged++;
      else add.push({section,id,value});
      // 旧卡未声明的编号仍需核对，明确为文本的字段不参与。
      const checkRef = (v, active) => {
        if (typeof v === 'string' && active !== false && (UID_LIKE.test(v) || (active && /^[a-z]+\d+$/i.test(v)))) refs.push([id,v]);
      };
      const walk = (v,path,parent) => {
        const active = referenceAt(config,path,parent);
        if (Array.isArray(v) || record(v)) {
          const keys = fieldRuleAt(config,path)?.referenceKeys ?? active;
          for (const [field,child] of Object.entries(v)) {
            if (keys) checkRef(field,true);
            walk(child,[...path,field],active);
          }
        } else checkRef(v,active);
      };
      walk(value,[...splitPath(col.path),id],null);
    }
  }
  for (const [from,to] of refs) if (!owners.has(to)) missing.push({from,to});
  if (errors.length || missing.length || conflicts.length) return {report};
  if (!add.length && !summaries.length && !report.unchanged && floor !== 0) return stop('非首楼备份没有可核对的记录');
  const copy = structuredClone(store);
  for (const {section,id,value} of add) {
    const at = section===config.notes?.experience && value._reply ? chat.findIndex(m=>messageSig(m)===value._reply) : floor;
    if (section===config.notes?.experience && value._reply) (copy.floorSigs ||= {})[at] = value._reply;
    if (!recordObject(copy,config,section,id,structuredClone(value),at,'restore')) return stop('无法恢复 '+id);
  }
  if (summaries.length) {
    const notes = copy.notes ||= {};
    const list = notes.summaries ||= [];
    for (const s of summaries) {
      const at = list.findIndex(n => n.floor > s.floor);
      if (at < 0) list.push(structuredClone(s));
      else {
        list.splice(at,0,structuredClone(s));
        for (const m of notes.marks || []) if (m.count > at) m.count++;
      }
    }
  }
  report.added = add.length + summaries.length;
  report.status = report.added ? 'ready' : 'unchanged';
  return {report,copy};
}

export function recoverCopy(input,target) {
  try { return check(input,target); }
  catch { return {report:{status:'blocked',errors:['备份或当前仓库损坏，无法核对'],conflicts:[],missing:[]}}; }
}
