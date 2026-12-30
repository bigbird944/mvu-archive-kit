import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRepairer } from '../shell/repair.mjs';
import { createRuntime } from '../shell/runtime.mjs';
import { floorTarget } from '../shell/confirmed.mjs';
import { latestStoredStatData } from '../shell/host.mjs';
import { same } from '../core/history.mjs';
import * as core from '../core/core.mjs';

test('额外模型完全漏回更新块时，仅允许确认后重试当前回复，完整楼层和开场不重试', async () => {
  let id='A', retries=0;
  const chat=[{mes:'开场'}];
  const r=createRepairer({
    getConfig:()=>core.normalizeConfig({collections:[],repair:{enabled:true}}).config,
    getChat:()=>chat,getChatId:()=>id,hasMvu:()=>true,updateMode:()=>'额外模型解析',
    retryExtra:async()=>{retries++;return {ok:true}},notify(){},log(){}
  });
  const retry=confirm=>r.check({manual:true,confirm});
  const yes=async()=>true;
  assert.equal((await retry(yes)).result,'fine');
  chat.push({is_user:true,mes:'查看灯具'},{mes:'灯还亮着。'});
  assert.equal(await r.check(),null);
  assert.equal((await retry(async()=>false)).result,'cancelled');
  assert.equal((await retry(async()=>{id='B';return true})).result,'changed');
  assert.equal(retries,0);
  assert.equal((await retry(yes)).result,'extra-retry');
  chat.at(-1).mes+='<UpdateVariable><JSONPatch>[]</JSONPatch></UpdateVariable>';
  assert.equal((await retry(yes)).result,'fine');
  assert.equal(retries,1);
});

function loadApplyVariables(ctx, runtime, disposed = false) {
  const source = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const start = source.indexOf('  async applyVariables(id, text,');
  const end = source.indexOf('  async writeMessage(id, text) {');
  assert.ok(start >= 0 && end > start, 'index.js 里应保留 applyVariables 方法');
  const method = source.slice(start, end);
  return Function('ctx', 'runtime', 'floorTarget', 'latestStoredStatData', 'same', 'disposed', `return ({${method}}).applyVariables`)(
    ctx, runtime, floorTarget, latestStoredStatData, same, disposed,
  );
}

test('审核拒绝时 applyVariables 返回 rejected 且不写回 MVU 变量', async () => {
  const { config } = core.normalizeConfig({ collections: [] });
  const chat = [
    { send_date: 1, is_user: true, mes: '询价', variables: [{ stat_data: { 分: 7 } }] },
    { send_date: 2, mes: '坏更新块', variables: [{ stat_data: { 分: 9 } }], swipe_id: 0 },
  ];
  const ctx = () => ({
    characters: [{ avatar: 'A' }], characterId: 0, getCurrentChatId: () => 'A', chat,
  });
  const host = {
    context: ctx, getConfig: () => config, getFloor: () => 1, readStore: () => core.createStore(),
    writeStore() {}, reviewId: () => 'repair-test', reviewUpdate() { throw Error('余额不足'); },
    reviewFailed() {}, log() {},
  };
  const runtime = createRuntime(host);
  runtime.open();
  let replaceCalls = 0;
  globalThis.Mvu = {
    getMvuData: ({ message_id: id }) => structuredClone(chat[id].variables[0]),
    async parseMessage(text, old) {
      const before = structuredClone(old);
      old.stat_data.分 = 0;
      runtime.onCommandParsed(old, [{ type: 'replace', args: ['stat_data.分', 0] }], text);
      runtime.onUpdateEnded(old, before);
      return old;
    },
    async replaceMvuData() { replaceCalls++; },
  };
  const apply = loadApplyVariables(ctx, runtime);
  const result = await apply(1, '修好的更新块');
  assert.equal(result.rejected, true);
  assert.equal(replaceCalls, 0);
  assert.equal(chat[1].variables[0].stat_data.分, 9);
});

test('补写外壳收到 rejected 时不写正文', async () => {
  const chat = [{ mes: '开场' }, { mes: '坏<UpdateVariable><JSONPatch>[' }];
  const written = [];
  const repairer = createRepairer({
    getConfig: () => ({ repair: { enabled: true, thinkTags: [] } }),
    getChat: () => chat, getChatId: () => 'A', hasMvu: () => true, updateMode: () => '随AI输出',
    generate: async () => '<UpdateVariable><JSONPatch>[]</JSONPatch></UpdateVariable>',
    applyVariables: async () => ({ rejected: true, reason: '余额不足' }),
    writeMessage: async (...args) => written.push(args), notify() {}, log() {},
  });
  const result = await repairer.check({ manual: true });
  assert.equal(result.result, 'review-rejected');
  assert.equal(written.length, 0);
});

test('中间楼重演结束后身份变化时不写旧正文', async () => {
  const chat = [
    { mes: '开场' }, { is_user: true, mes: '甲' },
    { mes: '坏<UpdateVariable><JSONPatch>[', swipe_id: 0 }, { mes: '后续' },
  ];
  let chatId = 'A';
  const written = [];
  const repairer = createRepairer({
    getConfig: () => ({ repair: { enabled: true, thinkTags: [] } }),
    getChat: () => chat, getChatId: () => chatId, hasMvu: () => true, updateMode: () => '随AI输出',
    generate: async () => '<UpdateVariable><JSONPatch>[]</JSONPatch></UpdateVariable>',
    planReplay: () => ({ ok: true, from: 0, steps: [3], prevStat: {} }),
    replayFrom: async () => { chatId = 'B'; return { ok: true, last: 3, summaries: 0 }; },
    writeMessage: async (...args) => written.push(args), notify() {}, log() {},
  });
  const result = await repairer.repairFloor(2);
  assert.equal(result.result, 'changed');
  assert.equal(written.length, 0);
});

test('确认期间切换聊天、模式、候选或重演起点时零请求',async()=>{
 for(const last of [true,false])for(const change of ['chat','mode','swipe','plan']){
   if(last&&change==='plan')continue;
   let id='A',mode='普通',calls=0;
   const chat=[{mes:'开场'},{mes:'坏<UpdateVariable><JSONPatch>[',swipe_id:0}];
   if(!last)chat.push({mes:'末楼'});
   const plan={ok:true,prevStat:{a:0}};
   const r=createRepairer({getChat:()=>chat,getChatId:()=>id,getConfig:()=>({repair:{enabled:true,thinkTags:[]}}),
    hasMvu:()=>true,updateMode:()=>mode,planReplay:()=>plan,generate:async()=>{calls++;return ''},notify(){},log(){}});
   const confirm=async()=>{if(change==='chat')id='B';if(change==='mode')mode='额外模型解析';if(change==='swipe')chat[1].swipe_id=1;if(change==='plan')plan.prevStat.a++;return true};
   const result=last?await r.check({manual:true,confirm}):await r.repairFloor(1,{confirm});
   assert.equal(result.result,'changed',last+' '+change);assert.equal(calls,0);
 }
});

test('补写生成期间保护前楼、末楼手改和同文换槽',async()=>{
 for(const action of ['prev','edit','replace','normal']){
  const chat=[{mes:'开场',variables:[{stat_data:{x:5}}]},{mes:'坏<UpdateVariable><JSONPatch>[',swipe_id:0,swipe_info:[{},{}],variables:[{stat_data:{x:5}},{stat_data:{x:100}}]}];
  let writes=0;
  const r=createRepairer({getChat:()=>chat,getChatId:()=>1,getConfig:()=>({repair:{enabled:true,thinkTags:[]}}),
   hasMvu:()=>true,updateMode:()=>'普通',notify(){},log(){},generate:async()=>{
    if(action==='prev')chat[0].variables[0].stat_data.x=42;
    if(action==='edit')chat[1].variables[0].stat_data.x=42;
    if(action==='replace'){chat[1].swipe_info.shift();chat[1].variables.shift()}
    return '<UpdateVariable><JSONPatch>[]</JSONPatch></UpdateVariable>';
   },applyVariables:async(i,t,valid)=>{assert.ok(valid());writes++;return true},writeMessage:async()=>writes++});
  const result=await r.check({manual:true,confirm:async()=>true});
  assert.equal(result.result,action==='normal'?'repaired':'changed');
  assert.equal(writes,action==='normal'?2:0);
 }
});
