// MVU 已解析指令的无副作用预检。业务结算和 MVU 执行结果仍由调用方核对。
import { assignUids, commandTarget, guardFullCommands, survivingCreated, checkReferences } from './uid.mjs';
import { CORE_VERSION, getPath, splitPath } from './core.mjs';

export const UPDATE_CONTRACT = Object.freeze({
  version: 1,
  pluginVersion: CORE_VERSION,
  input: 'mvu-commands',
  diagnosticsEvent: 'mvu-archive:update-diagnostics',
  capabilities: Object.freeze(['preflightUpdate', 'inspectUpdate', 'fieldRules', 'referenceKeys', 'fullwidthTempKeys', 'creationChecks', 'updateReadiness', 'playerObject', 'views']),
  atomicScope: 'plugin-preflight-only',
});
const copy = value => value === undefined ? undefined : structuredClone(value);
const valueOf = command => {
  const value = command?.args?.at(-1);
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
};

export function prepareUpdate(options) {
  const excluded = new Set(), previous = new Map(), rejected = new Map();
  // 每次只排除新发现的失效声明，再从原指令和原序号重算，避免删去的档案占号或引用串档。
  for (;;) {
    const result = preparePass(options, excluded);
    const { diagnostics:d, lost } = result;
    delete result.lost;
    if (!lost.length) {
      for (const [index,item] of previous) if (d.items[index].status==='rejected')
        d.items[index].issues.unshift(...item.issues);
      for (const entry of rejected.values()) d.assigned.push(entry);
      return result;
    }
    for (const entry of lost) {
      excluded.add(entry.temp);
      rejected.set(entry.temp,{...entry,uid:null,valid:false});
    }
    for (const item of d.items) if (item.issues.some(x=>x.stage!=='uid') && !previous.has(item.index))
      previous.set(item.index,item);
  }
}

function preparePass({ config, stat, store, commands, floor, meta = {}, atomic = false }, excluded) {
  if (!Array.isArray(commands) || commands.some(c => !c || !Array.isArray(c.args)))
    throw Error('commands 必须是 MVU 已解析的指令列表，每条包含 args');
  const draft = copy(stat || {}), pending = copy(commands);
  const items = pending.map((command, index) => ({
    index, operation: command.type || command.op || '',
    originalCommand: copy(commands[index]),
    originalPath: copy(command.args[0]), path: commandTarget(command),
    status: 'accepted', issues: [],
  }));
  const originals = pending.slice();
  const markRemoved = (stage, reason) => originals.forEach((command, index) => {
    const item = items[index];
    if (!pending.includes(command) && item.status !== 'rejected') {
      item.status = 'rejected';
      if (!item.issues.some(issue => issue.stage === stage))
        item.issues.push({ stage, reason, actual: valueOf(command), expected: null });
    }
  });
  const ids = assignUids({ config, stat: draft, store, commands: pending, floor, excluded,
    onIssue({command,issue}) {
      const item=items[originals.indexOf(command)];
      item.issues.push({stage:'uid',actual:valueOf(command),...issue});
    },
  });
  const roots = new Map();
  const byUid = new Map(ids.assigned.map(a=>[a.uid,a]));
  for (const c of pending) {
    const path=commandTarget(c),entry=byUid.get(path?.at(-1));
    if(!entry)continue;
    const base=splitPath(config.collections.find(col=>col.id===entry.collection).path);
    if(path.length===base.length+1 && base.every((p,i)=>p===path[i])) roots.set(entry.uid,c);
  }
  markRemoved('uid', '临时编号重复或跨集合冲突，请为每个新对象使用本轮唯一的临时编号');
  // 对所有卡生效的玩家身份保护独立于全面向字段校验。禁止通过父路径或 move 绕过。
  if (config?.player) {
    const {collection,key}=config.player;
    const col=config.collections.find(c=>c.id===collection);
    const root=[...splitPath(col.path),key];
    const protectedPath=p=>p?.length && p.length<=root.length && p.every((x,i)=>x===root[i]);
    for(let i=pending.length-1;i>=0;i--){
      const c=pending[i];
      if(protectedPath(commandTarget(c)) || ((c.type||c.op)==='move' && protectedPath(splitPath(c.args[1]))))
        pending.splice(i,1);
    }
    markRemoved('player','玩家对象由开局创建，禁止整体覆盖、删除或移号。请逐字段更新');
  }
  for (const [i, command] of originals.entries()) items[i].path = commandTarget(command);
  // 保留插件裁剪前的原意，供已有卡内审核继续核对丢失内容。
  const proposed = copy(pending);
  const beforeFields = new Map(pending.map(c => [c, JSON.stringify(c.args)]));
  const failed = meta.fieldVersion === 1 || draft.手机补充?.角色档案版 === 2
    ? guardFullCommands({ stat: draft, store, commands: pending, created: ids.assigned.map(a => a.uid), meta, config }) : [];
  for (const failure of failed) {
    const at = originals.indexOf(failure.command);
    if (at >= 0) items[at].issues.push({ stage: 'field-check', reason: failure.reason,
      path: failure.path || commandTarget(failure.command), code: failure.code || 'field-check',
      expected: failure.expected ?? null, actual: copy(failure.actual ?? valueOf(failure.command)) });
  }
  markRemoved('field-check', '字段检查未通过，原值保留');
  for (const command of pending) if (beforeFields.get(command) !== JSON.stringify(command.args)) {
    const item = items[originals.indexOf(command)];
    item.status = 'pruned';
    item.issues.push(...(failed.diagnostics || []).filter(d => {
      const root = commandTarget(command)?.join('.');
      return root && d.path.startsWith(root + '.');
    }).map(d => ({ stage: 'field-check', ...d })));
  }
  const created = survivingCreated({ config, commands: pending, assigned: ids.assigned });
  const beforeRefs = new Map(pending.map(c => [c, JSON.stringify(c.args)]));
  const references = checkReferences({ config, stat: draft, store, commands: pending, created,
    onIssue({command,kind,path,value}) {
      const item=items[originals.indexOf(command)];
      item.issues.push({stage:'reference-check',code:'unknown-reference',path,actual:value,
        expected:'已存在或本轮有效新建的编号',reason:kind==='pruned'?'无效引用已裁剪':'引用的对象不存在'});
    },
  });
  markRemoved('reference-check', '引用的对象不存在，请先新建对象或沿用当前变量、存档中的有效编号');
  for (const command of pending) if (beforeRefs.get(command) !== JSON.stringify(command.args)) {
    const item = items[originals.indexOf(command)];
    item.status = 'pruned';
  }
  for (const [i,command] of originals.entries()) items[i].command=copy(command);
  const finalCreated = survivingCreated({ config, commands: pending, assigned: ids.assigned });
  const lost = ids.assigned.filter(a=>!finalCreated.includes(a.uid) ||
    roots.has(a.uid) && !pending.includes(roots.get(a.uid)));
  const issues = items.some(item => item.status !== 'accepted') || ids.dangling.length > 0;
  const blocked = atomic && issues;
  if (blocked) for (const item of items) if (item.status === 'accepted') item.status = 'batch-rejected';
  const diagnostics = {
    version: UPDATE_CONTRACT.version, floor: Number.isInteger(floor) ? floor : null,
    stage: 'preflight', status: blocked ? 'rejected' : issues ? 'partial' : 'accepted',
    atomic, executed: false, persisted: 'unknown',
    assigned: ids.assigned.map(a => ({ ...a, valid: !blocked && finalCreated.includes(a.uid) })),
    conflicts: ids.conflicts, dangling: ids.dangling, references, items,
    rejected: items.filter(i => i.status === 'rejected' || i.status === 'batch-rejected'),
  };
  return { lost, commands: blocked ? [] : pending, stat: blocked ? copy(stat || {}) : draft,
    proposed, diagnostics, counter: copy(getPath(blocked ? stat : draft, '元信息.序号')) };
}
