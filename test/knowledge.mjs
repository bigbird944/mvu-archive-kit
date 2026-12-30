import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {webcrypto} from 'node:crypto';
import {normalizeConfig,createStore,recordObject} from '../core/core.mjs';
import {buildMvuComponents,readPresetFiles} from '../core/mvupreset.mjs';
import {createRuntime} from '../shell/runtime.mjs';
import {statAt} from '../shell/host.mjs';
import {browseHistory} from '../ui/player-history.mjs';

globalThis.crypto ??= webcrypto;
const copy = x=>JSON.parse(JSON.stringify(x));
const raw = {人物:{char00999:{名称:'私有姓名'}},幕后:'私有变量'};
const message = n=>({send_date:n,mes:'铜扣',swipe_id:0,variables:[{stat_data:copy(raw)},{stat_data:copy(raw)}]});
const book = {schema:1,work:'demo',current:'a',editions:[{version:'a',entries:[
  {id:'doc',title:'私有署名',translations:['私有译文']},{id:'ceremony',text:'庆典'}]}]};
function fixture(visibleFloors=[]) {
  const extensions = {mvk_history:copy(book),mvu_archive_policy:{}};
  const c = {characters:[{avatar:'demo.png',data:{extensions}}],characterId:0,chat:[message(1)],
    chatMetadata:{},chatId:'A',getCurrentChatId:()=>c.chatId,
    async saveChat(){if (h.fail) throw Error('保存中断'); h.saved=copy([c.chat,c.chatMetadata]);h.writes++;}};
  const {config,errors}=normalizeConfig({collections:[
    ...['人物','物件','事件'].map(id=>({id,path:id,nameField:'名称',aliasFields:['别称'],
      commonField:'常见',hiddenFields:['幕后','*.底稿']})),
    ...['经历','总结','大总结'].map((id,i)=>({id,path:'记事.'+id,inbox:true,nameField:'名称',uidPrefix:['exp','sum','evt'][i]}))],
    notes:{experience:'经历',skipRecent:0,showSummaries:3},
    dex:{scope:'card',templates:{dex00001:{name:'私有模板',data:{幕后:'私有典型值'},hints:{名称:'私有建议'}}}}});
  assert.deepEqual(errors,[]);
  const store=createStore();
  recordObject(store,config,'人物','char00999',{名称:'私有姓名',别称:['私有别名']},0);
  store.notes={summaries:[{id:'s',text:'私有摘要',floor:0,uids:['char00999']}]};
  const h = {c,extensions,config,store,writes:0,reviews:[],logs:[]};
  const host = {context:()=>c,getConfig:()=>config,getStat:()=>statAt(c.chat,c.chat.length-1),
    getMessages:()=>c.chat.map(r=>r.mes), getVisibleFloors:()=>visibleFloors, getFloor:()=>c.chat.length-1,
    findFloorByText:text=>c.chat.findIndex(x=>x.mes===text),
    readSnapshotStore:()=>h.broken?null:copy(store),readStore:()=>copy(store),
    readCardDex:()=>({named:{人物:{铜扣:{name:'铜扣',data:{名称:'私有初见'}}}}}),
    writeStore(){assert.fail('不应改旧仓库')},writeCardDex(){assert.fail('不应改卡通用图鉴')},
    reviewId:()=>h.noReview?'':'demo',
    reviewUpdate(payload){h.reviews.push(payload);if(h.reject===payload.stage)throw Error('未采纳');},
    setPrompt:text=>{h.prompt=text},log:(_,msg)=>h.logs.push(msg)};
  h.rt=createRuntime(host);
  h.api=h.rt.readApi();
  h.begin=()=>h.api.knowledge.begin();
  h.commit=(batch,seed)=>h.begin().commit(batch,seed);
  h.generate=()=>h.rt.onGenerate().text;
  h.reopen=()=>{[c.chat,c.chatMetadata]=copy(h.saved);h.rt.reload();h.rt.open()};
  h.browse=()=>{
    const s=h.rt.knowledge.snapshot();
    return browseHistory(s.store,{floor:c.chat.length-1,allow:Object.values(s.store.objects).flatMap(Object.keys),
      valid:s.valid,project:(_t,_id,data)=>data,format:String});
  };
  return h;
}
const mat=(key,名称,more={})=>({id:key,who:'甲',learned:2,asOf:1,recorded:3,source:'笔记',kind:'archive',
  key,collection:key.startsWith('char')?'人物':'物件',data:{名称},...more});
const batch=(id,discoveries=[],time=3)=>({id,observer:'甲',time,discoveries});
const item=mat('item00001','铜扣');
test('临时视角仍锁在原路径，明确结束查阅后可以跟随新楼',async()=>{
  const h=fixture();
  await h.commit(batch('start',[item]));
  h.begin().focus('乙',3);
  const old=h.begin();
  h.c.chat.push({...message(2),is_user:true});
  assert.equal(h.api.knowledge.visible().status,'unavailable');
  assert.throws(()=>old.follow());
  h.begin().follow();
  assert.ok(h.api.get(item.key));
  h.c.chat.push(message(3));
  assert.ok(h.api.get(item.key));
});
test('生成末楼新候选只读前文，禁止借空槽提交，落定后旧快照失效',async()=>{
  const h=fixture();
  await h.commit(batch('start',[item]));
  const row={...message(2),swipes:['铜扣']};
  h.c.chat.push(row);
  await h.commit(batch('next',[owner]));
  const old=h.rt.knowledge.snapshot();
  row.swipe_id=1;
  const partial=h.rt.knowledge.snapshot();
  assert.equal(old.valid(),false);
  assert.ok(h.api.get(item.key));
  assert.equal(h.api.get(owner.key),null);
  assert.throws(()=>h.begin(),/尚未就绪/);
  row.swipes.push('新回复');
  assert.equal(partial.valid(),false);
  row.swipe_id=3;
  assert.throws(()=>h.rt.knowledge.snapshot());
  row.swipe_id=2;row.is_user=true;
  assert.throws(()=>h.rt.knowledge.snapshot());
  row.is_user=false;h.c.chat.push(message(3));
  assert.throws(()=>h.rt.knowledge.snapshot());
});
const owner=mat('char00001','裁缝');
const other=mat('char00002','画师');
const clean=value=>assert.doesNotMatch(JSON.stringify(value),/私有|char00999|幕后|底稿/);

test('先裁后查，逐步认出物主和关联人，同名实物不继承归属',async()=>{
  const h=fixture(), api=h.api;
  const first={...item,data:{名称:'铜扣',归属:'char00001',幕后:'char00999',详情:{底稿:'私有内容'}}};
  await h.commit(batch('one',[first,mat('item00002','铜扣'),{...other,who:'乙',id:'other-view'}]));
  assert.equal(api.find('铜扣').length,2);
  assert.deepEqual(api.chain('item00001').map(x=>x.name),['铜扣']);
  assert.equal(api.get('char00002'),null);
  assert.deepEqual(api.find('私有别名'),[]);
  assert.equal(api.diagnose('char00999').status,'miss');
  assert.equal(api.trace('char00999',{events:'事件',fields:['涉及']}).status,'miss');
  clean([api.query({}),api.offstage({collections:['人物'],floor:2}),h.generate(),h.browse()]);
  assert.doesNotMatch(h.prompt,/裁缝|画师|归属/);
  await h.commit(batch('known',[owner,other]));
  assert.deepEqual(api.children(owner.key),[]);
  assert.doesNotMatch(h.generate(),/裁缝|画师/);
  await h.commit(batch('two',[{...first,id:'identify',refs:[owner.key]}]));
  assert.doesNotMatch(h.generate(),/画师/);
  assert.deepEqual(api.children(owner.key).map(x=>x.key),[item.key]);
  assert.equal(api.chain('item00002').length,1);
  const pair=h.generate();
  assert.match(pair,/裁缝/);
  h.c.chat.push(message(2));
  await h.commit(batch('three',[{...owner,id:'revision',refs:[other.key],data:{名称:'裁缝',同行:other.key}}]));
  assert.match(h.generate(),/画师/);
  const page=h.browse();
  h.c.chat.pop();h.rt.onDeleted(1);
  assert.equal(page.valid(),false);
  assert.equal(page[0].title,'');
  assert.equal(h.generate(),pair);
});

test('随卡底稿按作品和版本锁定，换局不继承，变更或损坏时拒绝降级',async()=>{
  const h=fixture(), book=h.extensions.mvk_history;
  const s=h.begin();
  const row=s.source('doc').entry;
  row.title='改动';
  assert.equal(s.source('doc').entry.title,'私有署名');
  assert.equal(s.source('unknown').status,'miss');
  await s.commit(batch('one',[item]),{past:'私有过去'});
  book.current='b';book.editions.push({version:'b',entries:[{id:'doc',title:'新本'}]});
  h.reopen();
  assert.equal(h.begin().source('doc').entry.title,'私有署名');
  assert.deepEqual(h.begin().read().seed,{past:'私有过去'});
  clean(h.generate());
  book.editions[0].entries[0].title='静默篡改';
  assert.throws(h.begin,/原版/);
  assert.equal(h.generate(),'');
  assert.equal(h.api.knowledge.visible().status,'unavailable');
  assert.equal(h.api.query({}).status,'error');
  delete h.extensions.mvk_history;
  assert.equal(h.api.get('char00999'),null);
  assert.throws(h.begin,/随卡史料/);
  h.extensions.mvk_history=book;
  h.c.chatMetadata={};h.c.chat=[message(1)];h.c.chatId='B';
  assert.equal(h.begin().source('doc').entry.title,'新本');
  assert.equal(h.begin().read().seed,undefined);
  assert.equal(h.api.get(item.key),null);
  assert.equal(h.generate(),'');
  book.editions[1].entries.push({id:'doc'});
  assert.throws(h.begin,/重复/);
});

test('正文、文本补全、额外解析、摘要、经历、模板与浏览共用当前视角',async()=>{
  const h=fixture();
  const entry=mat('doc00001','看不懂的纸页',{kind:'entry',entry:'doc'});
  const exp=mat('exp00001','抄录',{collection:'经历',refs:[owner.key],data:{名称:'抄录',对象:owner.key,结果:'只见笔画',关联对象:['char00999']}});
  const summary=mat('note00001','',{kind:'summary',text:'见过纸页',refs:[owner.key]});
  const template=mat('dex00001','花车',{kind:'template',data:{名称:'花车',花色:'素白',幕后:'私有模板'}});
  const live=mat('item00002','手套',{kind:'variable',data:{名称:'手套',幕后:'私有资料',内层:{$secret:'私有'}}});
  await h.commit(batch('one',[entry,owner,exp,summary,template,live,
    {...item,refs:[template.key],data:{名称:'铜扣',常见:[template.key]}},
    mat('doc00002','私有译文',{kind:'entry',who:'乙'}),
    mat('exp00002','',{collection:'经历',who:'乙',data:{名称:'私有经历',对象:owner.key}})]));
  assert.equal(h.rt.vectorSource(),null);
  assert.equal(h.api.knowledge.visible().pages[0].data.名称,'看不懂的纸页');
  assert.equal(h.api.experiences(owner.key).rows.length,1);
  clean(h.api.experiences(owner.key));
  const p=h.generate();
  for(const word of ['素白','手套','见过纸页','铜扣']) assert.ok(p.includes(word),p);
  clean(p);
  const text='上文<status_current_variables>\n私有变量\n</status_current_variables>\n下文';
  assert.equal(h.rt.filterPrompt(text),'上文'+p+'\n下文');
  const extra=[{content:[{text},{text:'<图鉴>\n私有模板\n</图鉴>'},{text:'<记事>\n私有摘要\n</记事>'}]}];
  h.c.chat[0].mes='花车';
  // 改正文后不再沿用旧分支。重新确认同一件事，此时仅额外解析按名称找模板。
  assert.equal(h.generate(),'');
  await h.commit(batch('two',[template,entry,live]));
  assert.doesNotMatch(h.generate(),/素白/);
  const plain=h.rt.filterPrompt('额外任务',{extra:true,history:2});
  assert.match(plain,/素白/);
  assert.ok(plain.endsWith('\n额外任务'));
  assert.equal(h.rt.filterPrompt(plain,{extra:true,history:2}),plain);
  clean(plain);
  h.rt.onExtraRequest(extra,2);
  clean(extra);assert.match(JSON.stringify(extra),/素白/);
  const rows=h.browse(),page=rows.find(x=>x.id===entry.key);
  assert.equal(page.dex.名称,'看不懂的纸页');
  clean([page.title,page.at(0),page.dex]);
  h.config.retrieval={maxChars:100};
  const limited=[{content:text}];
  h.rt.onExtraRequest(limited,2);
  clean(limited);assert.doesNotMatch(JSON.stringify(limited),/素白/);
});

test('旧消息截至时间、分人勘误、历史查询与已打开页面撤销',async()=>{
  const h=fixture();
  const a=mat('doc00001','旧报',{kind:'entry',entry:'doc',data:{名称:'旧报',内容:'当时仍在招工'}});
  await h.commit(batch('one',[a,{...a,id:'second',who:'乙'}],5));
  const before=h.begin();
  assert.equal(before.inspect('甲',2).pages.length,0);
  assert.equal(before.inspect('甲',4).pages[0].asOf,1);
  assert.equal(before.inspect('丙',5).pages.length,0);
  assert.throws(()=>before.inspect('甲',6));
  const correction={...a,id:'next',corrects:a.id,asOf:5,learned:6,recorded:6,data:{名称:'勘误',内容:'招工已结束'}};
  await h.commit(batch('two',[correction],6));
  assert.equal(h.api.get(a.key).name,'勘误');
  const old=h.browse();
  h.begin().focus('乙',6);
  assert.equal(h.api.get(a.key).name,'旧报');
  assert.equal(old[0].title,'');
  h.begin().focus('甲',5);
  assert.equal(h.api.get(a.key).name,'旧报');
  assert.equal(h.writes,2);
  assert.equal(h.begin().read().discoveries.length,3);
});

test('相同文字和日期的两个候选切换、删楼、重开、复制分支与旧请求',async()=>{
  const h=fixture();
  await h.commit(batch('start',[item]));
  h.c.chat.push(message(2));
  const translation=mat('doc00001','已译笔记',{kind:'entry',entry:'doc'});
  const result=batch('read',[translation,mat('note00001','',{kind:'summary',text:'已译笔记'})]);
  await h.commit(result);
  const old=h.begin(), page=h.browse(), saved=copy(h.saved);
  const prompt=h.generate();
  assert.match(prompt,/已译笔记/);
  h.c.chat[1].swipe_id=1;h.rt.onSwiped(1);
  await assert.rejects(old.commit(batch('stale')),/变化/);
  assert.equal(page.valid(),false);assert.equal(h.api.get(translation.key),null);
  const outbound=[{content:prompt}];
  h.rt.confirmPrompt(outbound);
  assert.doesNotMatch(JSON.stringify(outbound),/已译笔记/);
  await h.commit(batch('skip'));
  h.reopen();
  assert.equal(h.api.knowledge.visible().pages.length,0);
  h.c.chat[1].swipe_id=0;h.rt.onSwiped(1);
  assert.match(h.generate(),/已译笔记/);
  assert.equal(h.begin().read().batches.length,2);
  h.c.chatId='fork';[h.c.chat,h.c.chatMetadata]=saved;
  h.c.chat.pop();h.rt.reload();
  assert.equal(h.begin().read().batches.length,1);
  assert.doesNotMatch(h.generate(),/已译笔记/);
});

test('逐段和跳时复用既成事件，重试、区间交叠、重复后果不重结算',async()=>{
  async function simulate(step) {
    const h=fixture();
    const first={...batch('start',[],1),events:[{id:'order',at:1,data:{units:3}}]};
    await h.commit(first);
    for(let from=1;from<31;from+=step) {
      const to=from+step, id=String(from);
      h.c.chat.push(message(to));
      const input={...batch(id,[],to),intervals:[{id,subject:'作坊',from,to}]};
      if(from<=8 && 8<to) {
        input.events=[{id:'outage',at:8}];
        input.consequences=['作坊','仓库'].map(subject=>({id:subject,subject,event:'outage',units:-1}));
      }
      await h.commit(input);
      assert.equal((await h.commit(input)).status,'duplicate');
    }
    const {events,consequences}=h.begin().read();
    assert.equal(h.writes,1+30/step);
    const proposal={...batch('redo',[],31),events:[{id:'outage',at:8}]};
    await assert.rejects(h.commit(proposal),/重复/);
    await assert.rejects(h.commit({...proposal,events:[],intervals:[{id:'duplicate',subject:'作坊',from:1,to:31}]}),/重叠/);
    await assert.rejects(h.commit({...proposal,events:[],consequences:[{...consequences[0],id:'new'}]}),/一次/);
    return [events.map(({floor,...r})=>r),consequences.map(({floor,...r})=>r)];
  }
  assert.deepEqual(await simulate(1),await simulate(30));
});

test('预览不写、审核拒绝、保存失败、过期变量、缺少脚本或旧库异常均停止',async()=>{
  const h=fixture(),session=h.begin(),input=batch('one',[item]);
  assert.equal(session.preview(input),'ready');
  assert.equal(h.writes,0);assert.deepEqual(h.c.chatMetadata,{});
  h.reject='commit';await assert.rejects(session.commit(input),/未采纳/);
  h.reject=null;h.fail=true;await assert.rejects(session.commit(input),/中断/);
  assert.deepEqual(h.c.chatMetadata,{});assert.equal(h.c.chat[0].mvk_knowledge,undefined);
  h.fail=false;
  const stale=h.begin();
  h.c.chat[0].variables[0].stat_data.分=5;
  await assert.rejects(stale.commit(input),/变化/);
  h.noReview=true;assert.throws(h.begin,/核对脚本/);
  h.noReview=false;h.broken=true;assert.throws(h.begin,/尚未就绪/);
  h.broken=false;
  await assert.rejects(h.commit(batch('early',[item],1)),/时间/);
  await assert.rejects(h.commit(batch('bad',[{...item,entry:'gone'}])),/引用/);
  await assert.rejects(h.commit(batch('bad',[{...item,corrects:'other'}])),/更正/);
  assert.equal(h.writes,0);
});

test('普通变量、确认模式、重演和手改都不能代替正式提交',async()=>{
  const h=fixture();
  for (const stage of ['variables','confirmed','replay']) {
    h.extensions.mvu_archive_policy.confirmed=stage==='confirmed';
    if(stage==='replay')h.c.chat.push({...message(2),mes:'新内容'});
    const vars={stat_data:{数值:2}},before={stat_data:{数值:1}};
    h.reject=stage;h.rt.onCommandParsed(vars,[],'铜扣');
    assert.equal(h.rt.onUpdateEnded(vars,before).rejected,true);
    assert.deepEqual(vars,before);
    h.reject=null;h.rt.onCommandParsed(vars,[],'铜扣');
    assert.equal(h.rt.onUpdateEnded(vars,before).reviewed,true);
    assert.equal(h.reviews.at(-1).stage,stage);
    assert.equal(h.rt.syncManual(),null);
    assert.equal(h.rt.committedFloor(),null);
  }
  assert.throws(()=>h.rt.beginReplay(0),/卡端/);
  assert.equal(h.writes,0);
});

test('同一回复的手改需独立核对，预览和错误版本不能成为正式写入',async()=>{
  const h=fixture();
  await h.commit(batch('one',[item]));
  const manual=h.api.knowledge.begin({mode:'manual'}), change=batch('manual',[owner]);
  assert.equal(manual.preview(change),'ready');
  h.reject='manual';
  await assert.rejects(manual.commit(change),/未采纳/);
  assert.equal(h.api.get(owner.key),null);
  h.reject=null;
  await manual.commit(change);
  assert.equal(h.reviews.at(-1).stage,'manual');
  assert.equal(h.api.get(owner.key).name,'裁缝');
  const before=h.begin();
  h.config.collections[0].hiddenFields.push('名称');
  await assert.rejects(before.commit(batch('later')),/变化/);
  h.extensions.mvk_history.editions=[];
  const vars={stat_data:{值:2}};
  h.rt.onCommandParsed(vars,[],'铜扣');
  assert.equal(h.rt.onUpdateEnded(vars,{stat_data:{值:1}}).rejected,true);
  assert.equal(vars.stat_data.值,1);
});

test('不显示只剩隐藏字段的条目、反向编号、缓存来源或拆开的旧提示',async()=>{
  const h=fixture();
  await h.commit(batch('hidden',[
    {...owner,kind:'entry',data:{幕后:'私有名称'}},
    {...item,refs:[owner.key],data:{名称:'铜扣',归属:owner.key,详情:{[owner.key]:'私有记录'}}}
  ]));
  assert.equal(h.api.get(owner.key),null);
  assert.equal(h.api.knowledge.visible().pages.length,0);
  assert.equal(h.browse().length,1);
  clean([h.api.format({...h.api.get(item.key),via:'私有来源'}),h.generate()]);
  assert.doesNotMatch(h.prompt,/char00001/);
  const parts=[{content:[{text:'<mvk_view>'},{text:'私有资料'},{text:'</mvk_view>'}]}];
  h.rt.confirmPrompt(parts);clean(parts);
  await assert.rejects(h.commit(batch('invalid',[{...other,refs:['char00999']}])),/尚未获知/);
});

test('删除中间楼层时拒用失去前提的后续结算，变更末楼仍可从前一楼继续',async()=>{
  const h=fixture();
  await h.commit(batch('start',[item]));
  h.c.chat.push(message(2));
  await h.commit(batch('step',[owner]));
  h.c.chat.push(message(3));
  await h.commit(batch('end',[other]));
  h.c.chat.splice(1,1);h.rt.onDeleted(2);
  assert.equal(h.generate(),'');
  assert.throws(h.begin,/待核对/);
  h.c.chat.pop();h.rt.onDeleted(1);
  assert.equal(h.begin().read().batches.length,1);
  assert.equal(h.api.get(item.key).name,'铜扣');
});

test('追溯只沿本人确认的引用展开，旧模板和旧仓库不能补回隐藏来源',async()=>{
  const h=fixture();
  const doc=mat('doc00001','收据',{kind:'entry',entry:'doc'});
  const event=mat('event00001','',{collection:'事件',refs:[owner.key,doc.key],
    data:{名称:'收货',参与:[owner.key],凭据:[doc.key,'char00999'],幕后:'私有来源'}});
  const otherEvent={...event,id:'foreign',key:'event00002',who:'乙',refs:[],data:{名称:'私有事件',参与:[owner.key]}};
  await h.commit(batch('start',[doc,event,owner,otherEvent]));
  const result=h.api.trace(owner.key,{events:'事件',fields:['参与'],refs:'凭据',sources:'物件',notes:true});
  assert.equal(result.status,'hit');
  assert.deepEqual(result.rows.map(r=>r.name),['收货']);
  assert.equal(result.sources[0].name,'收据');
  assert.equal(result.missing,0);
  clean(result);
  h.begin().focus('乙',3);
  assert.equal(h.api.trace(owner.key,{events:'事件',fields:['参与']}).status,'miss');
});

test('保存期间不给出半成品，换回复后拒绝宣告成功',async()=>{
  const h=fixture();
  let finish;
  h.c.saveChat=()=>new Promise(resolve=>{finish=resolve});
  const pending=h.commit(batch('start',[item]));
  assert.equal(h.api.knowledge.visible().status,'unavailable');
  assert.throws(h.begin,/正在保存/);
  h.c.chat[0].swipe_id=1;
  finish();
  await assert.rejects(pending,/保存期间/);
  assert.equal(h.api.get(item.key),null);
  h.c.chat[0].swipe_id=0;
  assert.equal(h.api.get(item.key).name,'铜扣');
  h.c.chat[0].mvk_knowledge={};
  assert.throws(h.begin,/损坏/);
});

test('选择个人资料的预设不生成整份变量宏，旧预设不变',async()=>{
  const parseYaml=createRequire(import.meta.url)('yaml').parse;
  const files=await readPresetFiles('记事',p=>readFileSync(new URL('../'+p,import.meta.url),'utf8'));
  for (const personal of [true,false]) {
    const {components}=buildMvuComponents('记事',files,{parseYaml,personal});
    const current=components.entries.find(e=>e.comment==='[存档插件]当前变量');
    assert.equal(current.content.includes('{{format_message_variable::stat_data}}'),!personal);
    const echo=components.regexes.find(r=>r.id==='mvk-var-echo');
    const re=new RegExp(echo.findRegex.slice(1,-3),'gi');
    const line='前<mvk_view>\n旧视角\n</mvk_view>后';
    assert.equal(line.replace(re,''),personal?'前后':line);
    assert.equal('前<mvk_view>后'.replace(re,''),'前<mvk_view>后');
    assert.equal('前<status_current_variables>旧值</status_current_variables>后'.replace(re,''),'前后');
  }
});

const skill={id:'dex00001',collection:'物件',publisher:'甲',data:{名称:'短剑术',招式:'横斩'}};
const recipe={id:'dex00002',collection:'物件',publisher:'甲',data:{名称:'铜扣配方',工序:'锤平'}};
const learn=(key,who,t)=>({id:[key,who,t].join('-'),who,key,source:'当面传授',collection:'物件',
  kind:'sharedTemplate',asOf:t,learned:t,recorded:t});
const publish=(id,time,sharedTemplates,rows=[])=>({...batch(id,rows,time),sharedTemplates});

test('自创技能只存一次，乙须本人获知，变量引用与模板可同批提交',async()=>{
  const h=fixture(), api=h.api;
  const personal=mat('item00010','铜扣',{kind:'variable',who:'乙',learned:5,recorded:5,
    refs:[skill.id],data:{名称:'铜扣',常见:skill.id,熟练度:0}});
  await h.commit(publish('create',3,[skill],[learn(skill.id,'甲',3),
    mat('item00011','甲的笔记',{kind:'variable',data:{名称:'甲的笔记',心得:'私有练习记录'}})]));
  assert.equal(api.get(skill.id).source,'dex');
  assert.deepEqual(api.get(skill.id).data,skill.data);
  assert.throws(()=>h.begin().preview(batch('only-ref',[personal],5)),/尚未获知/);
  assert.equal(h.writes,1);
  const teach={...batch('teach',[personal,{...learn(skill.id,'乙',4),recorded:5}],5),observer:'乙'};
  const tx=h.begin();
  assert.equal(tx.preview(teach),'ready');
  assert.equal(h.writes,1);
  await tx.commit(teach);
  const state=h.begin().read();
  assert.equal(state.sharedTemplates.length,1);
  assert.equal(JSON.stringify(h.saved).split('横斩').length-1,1);
  assert.ok(state.discoveries.filter(d=>d.kind==='sharedTemplate').every(d=>!Object.hasOwn(d,'data')));
  assert.deepEqual(api.get(skill.id).data,skill.data);
  assert.deepEqual(api.knowledge.visible().variables.物件[personal.key],personal.data);
  assert.equal(api.get('item00011'),null);
  assert.equal(api.find('短剑术')[0].key,skill.id);
  const prompt=h.generate();
  assert.match(prompt,/横斩/);
  clean([prompt,api.get(skill.id),api.format(skill.id),api.knowledge.visible()]);
  for (const [who,t] of [['甲',2],['乙',3],['乙',4],['丙',5]]) {
    h.begin().focus(who,t);
    assert.equal(api.get(skill.id),null);
    assert.deepEqual(api.find('短剑术'),[]);
    assert.doesNotMatch(h.rt.filterPrompt(prompt,{extra:true}),/短剑术|横斩|dex00001|熟练度/);
  }
  h.begin().focus('甲',5);
  assert.deepEqual(api.get(skill.id).data,skill.data);
  assert.equal(api.get(personal.key),null);
});

test('一版一号，同名修订不覆盖旧版，重复批次不写，改号重发同一版被拒绝',async()=>{
  const h=fixture(), v2={...skill,id:'dex00003',data:{名称:'短剑术',招式:'回斩'}};
  const first=publish('first',3,[skill],[learn(skill.id,'甲',3),learn(skill.id,'乙',3)]);
  await h.commit(first);
  assert.equal(h.begin().preview(copy(first)),'duplicate');
  assert.equal((await h.commit(copy(first))).status,'duplicate');
  await assert.rejects(h.commit({...first,sharedTemplates:[v2]}),/批次编号/);
  await assert.rejects(h.commit(publish('redefine',4,[{...skill,data:v2.data}])),/重复/);
  assert.equal(h.writes,1);
  await h.commit(publish('revise',5,[v2]));
  assert.equal(h.api.get(v2.id),null);
  assert.equal(h.api.get(skill.id).data.招式,'横斩');
  await assert.rejects(h.commit(batch('too-early',[learn(v2.id,'甲',4)],5)),/尚未发布/);
  await h.commit(batch('adopt',[learn(v2.id,'甲',6)],6));
  h.reopen();
  assert.deepEqual(h.api.find('短剑术').map(r=>r.key),[skill.id,v2.id]);
  assert.equal(h.begin().inspect('甲',5).store.dex[v2.id],undefined);
  assert.equal(h.begin().inspect('乙',6).store.dex[v2.id],undefined);
  h.api.get(skill.id).data.招式='改副本';
  h.begin().read().sharedTemplates[0].data.招式='改账本副本';
  assert.equal(h.api.get(skill.id).data.招式,'横斩');
  assert.equal(h.api.get(v2.id).data.招式,'回斩');
});

test('配方公开内容逐人裁剪，未授权、隐藏和未知材料不留关联',async()=>{
  const h=fixture();
  const data={...recipe.data,归属:owner.key,材料:[owner.key,other.key,'char00999'],
    注释:{[owner.key]:'甲可见',[other.key]:'私有批注'},常见:'私有模板'};
  const a=learn(recipe.id,'甲',3), b=learn(recipe.id,'乙',3);
  const hidden={...other,data:{幕后:'私有材料'}};
  await h.commit(publish('make',3,[{...recipe,data}],[owner,hidden,
    {...a,refs:[owner.key,other.key]},b,{...owner,id:'second',who:'乙'}]));
  assert.deepEqual(h.api.get(recipe.id).data,{...recipe.data,归属:owner.key,材料:[owner.key],注释:{[owner.key]:'甲可见'}});
  h.begin().focus('乙',3);
  assert.deepEqual(h.api.get(recipe.id).data,recipe.data);
  assert.equal(h.api.chain(recipe.id).length,1);
  const link={...learn(recipe.id,'乙',4),refs:[other.key]};
  await assert.rejects(h.commit(batch('missing',[link],4)),/尚未获知/);
  await h.commit({...batch('known',[{...link,refs:[owner.key]}],4),observer:'乙'});
  assert.equal(h.api.get(recipe.id).data.归属,owner.key);
  h.config.collections.find(c=>c.id==='物件').hiddenFields.push('工序');
  h.reopen();
  assert.equal(h.api.get(recipe.id).data.工序,undefined);
  clean([h.api.get(recipe.id),h.api.format(recipe.id),h.generate()]);
});

test('收紧可见范围后，模板名称、个人变量里的编号和旧提示一起消失',async()=>{
  const h=fixture();
  h.c.chat[0].mes='铜扣配方';
  const ref=mat('char00004','匠人',{kind:'variable',refs:[recipe.id],
    data:{名称:'匠人',常见:[recipe.id],手册:{[recipe.id]:'工序记录'}}});
  await h.commit(publish('make',3,[recipe],[learn(recipe.id,'甲',3),ref]));
  const old=h.rt.filterPrompt('请求',{extra:true,history:2});
  assert.match(old,/锤平/);
  h.config.collections.find(c=>c.id==='物件').hiddenFields.push('名称');
  h.reopen();
  assert.equal(h.api.knowledge.visible().status,'ok');
  assert.deepEqual(h.api.get(ref.key).data,{名称:'匠人'});
  assert.equal(h.api.get(recipe.id),null);
  assert.deepEqual(h.api.find('铜扣配方'),[]);
  assert.doesNotMatch(h.rt.filterPrompt(old,{extra:true,history:2}),/铜扣配方|锤平|dex00002|工序记录/);
});

test('换回复和重开按有效前缀还原发布与获知，新局、删楼和另一候选不继承',async()=>{
  const h=fixture();
  await h.commit(publish('base',3,[skill]));
  assert.equal(h.api.get(skill.id),null,'发布者也要有自己的获知记录');
  h.c.chat.push(message(2));
  await h.commit(publish('make',4,[recipe],[learn(recipe.id,'甲',4),learn(skill.id,'乙',4)]));
  const stale=h.begin();
  h.c.chat[1].swipe_id=1; h.rt.onSwiped(1);
  assert.throws(()=>stale.read(),/变化/);
  assert.equal(h.api.get(recipe.id),null);
  assert.deepEqual(h.begin().inspect('乙',3).store.dex,{});
  await assert.rejects(h.commit(batch('orphan',[learn(recipe.id,'乙',5)],5)),/尚未发布/);
  await h.commit(publish('alternate',4,[{...recipe,data:{名称:'替代配方'}}],[learn(recipe.id,'甲',4)]));
  h.reopen();
  assert.equal(h.api.get(recipe.id).name,'替代配方');
  assert.deepEqual(h.begin().inspect('乙',4).store.dex,{});
  h.c.chat[1].swipe_id=0; h.rt.onSwiped(1);
  assert.equal(h.api.get(recipe.id).name,'铜扣配方');
  assert.equal(h.begin().inspect('乙',4).store.dex[skill.id].name,'短剑术');
  h.c.chat.pop(); h.rt.onDeleted(1);
  assert.deepEqual(h.begin().read().sharedTemplates.map(t=>t.id),[skill.id]);
  h.c.chatId='new'; h.c.chatMetadata={}; h.c.chat=[message(1)]; h.rt.reload();
  await assert.rejects(h.commit(batch('new',[learn(skill.id,'甲',4)],4)),/尚未发布/);
});

test('发布拒收隐藏内容、个人覆盖与错集合，审核或保存失败整批不入账',async()=>{
  const h=fixture(), a=learn(skill.id,'甲',3);
  for(const extra of [{幕后:'私有'},{备注:[{底稿:'私有'}]},{详情:{$secret:'私有'}},{详情:{_draft:'私有'}}]){
    const bad={...skill,data:{...skill.data,...extra}};
    assert.throws(()=>h.begin().preview(publish('bad',3,[bad],[a])),/隐藏或内部/);
  }
  for(const bad of [{...skill,id:'oops'},{...skill,data:{}},{...skill,hints:{}},{...skill,collection:'经历'}])
    await assert.rejects(h.commit(publish('bad',3,[bad])));
  for(const bad of [{...a,data:{名称:'覆盖'}},{...a,collection:'人物'}])
    await assert.rejects(h.commit(publish('bad',3,[skill],[bad])),/发布集合/);
  const input=publish('publish',3,[skill],[a]);
  h.reject='commit';
  await assert.rejects(h.commit(input),/未采纳/);
  h.reject=null; h.fail=true;
  await assert.rejects(h.commit(input),/中断/);
  assert.equal(h.writes,0);
  assert.deepEqual(h.c.chatMetadata,{});
  assert.equal(h.c.chat[0].mvk_knowledge,undefined);
  assert.equal(h.api.get(skill.id),null);
});

test('旧个人模板和任意附加字段保持原义，不能借旧模板、预设、底稿或他人记录补齐',async()=>{
  const h=fixture(), a=mat(skill.id,'私有剑谱',{kind:'template',templateRef:recipe.id});
  await h.commit(batch('legacy',[a]));
  assert.equal(h.api.get(skill.id).name,'私有剑谱');
  assert.equal(Object.hasOwn(h.begin().read(),'sharedTemplates'),false);
  const b={...learn(skill.id,'乙',4),entry:'doc'};
  assert.throws(()=>h.begin().preview(batch('no-def',[b],4)),/尚未发布/);
  await h.commit({...publish('public',4,[skill],[b]),observer:'乙'});
  h.reopen();
  assert.deepEqual(h.api.get(skill.id).data,skill.data);
  assert.deepEqual(h.begin().inspect('甲',4).store.dex[skill.id].data,a.data);
  clean([h.api.get(skill.id),h.generate()]);
});

test('逐条准许正文型号，原话和译文同存，默认规则、隐藏字段和编号键不变',async()=>{
  const h=fixture(),quote={原文:'RX100が好き。ILCE-6000 も。',中文译文:'我喜欢 RX100，也喜欢 ILCE-6000。'};
  const allowed={...item,kind:'variable',textCodes:['RX100','ILCE-6000'],
    data:{名称:'铜扣',对话:[quote],幕后:'RX100',注释:{RX100:'私有批注',公开:'RX100'},
      混入:'RX100とchar00999',归属:['RX100'],长号:'RX10000',另一个:'RX101'}};
  const plain=mat('item00002','便签',{data:{名称:'便签',说明:'RX100'}});
  await h.commit(batch('formats',[allowed,plain]));
  for(const check of [()=>{},h.reopen]){
    check();
    assert.deepEqual(h.api.get(item.key).data,{名称:'铜扣',对话:[quote],注释:{公开:'RX100'}});
    assert.equal(h.api.get(plain.key).data.说明,undefined);
    assert.deepEqual(h.api.knowledge.visible().variables.物件[item.key].对话,[quote]);
    const prompt=h.generate();
    assert.ok(prompt.includes(quote.原文)&&prompt.includes(quote.中文译文));
    clean(prompt);
    assert.doesNotMatch(prompt,/RX101|RX10000|私有批注|textCodes/);
  }
});

test('型号与其他人实际编号、已配前缀、分级前缀及共享模板撞号时仍隐藏',async()=>{
  const h=fixture();
  h.config.collections[0].uid={prefix:'RX',by:{field:'地区',map:{甲:'NC'}}};
  const codes=['RX100','NC101','AB123','DK654','QR999','CD400'];
  const marked={...item,textCodes:codes,data:{名称:'铜扣',列表:codes}};
  const privateIds=['ab-123','DK654'].map(key=>mat(key,'私有名称',{who:'乙'}));
  await h.commit({...batch('overlap',[marked,...privateIds]),sharedTemplates:[
    {id:'QR999',publisher:'乙',collection:'物件',data:{名称:'私有模板'}}
  ]});
  assert.deepEqual(h.api.get(item.key).data.列表,['CD400']);
  assert.doesNotMatch(h.generate(),/AB123|DK654|QR999|NC101|RX100|私有/);
  h.reopen();
  assert.deepEqual(h.api.get(item.key).data.列表,['CD400']);
});

test('正文型号不能用于授权常规编号、补出无效引用或读取未获知的原文',async()=>{
  const h=fixture();
  for(const textCodes of [['char00001'],['CHAR00001'],['RX100.*'],['RX100','RX100'],'RX100'])
    assert.throws(()=>h.begin().preview(batch('invalid',[{...item,textCodes}])),/正文型号/);
  await assert.rejects(h.commit(batch('unseen',[{...item,textCodes:['RX100'],refs:['RX100']}])),/尚未获知/);
  await h.commit(batch('personal',[{...item,who:'乙',textCodes:['RX100'],data:{名称:'铜扣',原文:'RX100が好き。'}}]));
  assert.equal(h.api.get(item.key),null);
  assert.doesNotMatch(h.generate(),/RX100/);
});

test('不同题材的正文型号只属于当条发现，换人、重开和更正都不继承',async()=>{
  const h=fixture(), codes=['GT500','NH123','XR-2048','RX100'];
  const data={名称:'记录',列表:codes,原话:'见过 GT500，也见过 NH123。',混入:'RX100 与 char00999',
    归属:'GT500',常见:['NH123'],内部:{_注:'GT500',$注:'RX100',底稿:'NH123',公开:'XR-2048'}};
  const rows=['archive','variable','entry'].map((kind,i)=>mat('note0000'+i,'记录',{kind,data,textCodes:codes}));
  await h.commit(batch('first',[...rows,{...rows[1],id:'other',who:'乙',textCodes:[]}]));
  const expected={名称:'记录',列表:codes,原话:data.原话,内部:{公开:'XR-2048'}};
  for(const reopen of [()=>{},h.reopen]){
    reopen();
    for(const {key} of rows) assert.deepEqual(h.api.get(key).data,
      key===rows[2].key?{...expected,消息截至:1}:expected);
    assert.deepEqual(h.api.knowledge.visible().pages[0].data.列表,codes);
    const prior=h.rt.knowledge.snapshot();
    h.begin().focus('乙',3);
    assert.equal(prior.valid(),false);
    assert.deepEqual(h.api.get(rows[1].key).data,{名称:'记录'});
    assert.doesNotMatch(h.generate(),/GT500|NH123|XR-2048|RX100/);
    h.begin().focus('甲',3);
    assert.deepEqual(h.api.knowledge.visible().variables.物件[rows[1].key],expected);
  }
  const {textCodes,...previous}=rows[1];
  await h.commit(batch('edit',[{...previous,id:'replacement',corrects:previous.id,recorded:4}],4));
  h.reopen();
  assert.deepEqual(h.api.get(previous.key).data,{名称:'记录'});
  assert.deepEqual(h.begin().inspect('甲',3).variables.物件[previous.key],expected);
});

test('底稿未引用编号、私有模板和共享模板的连接符变体均不得借型号透出',async()=>{
  const h=fixture();
  h.extensions.mvk_history.editions[0].entries.push({id:'pg_123',text:'私有底稿'});
  const codes=['PG123','PG-123','AB-4321','CD789','EF999','GT500'];
  const marked={...item,kind:'variable',textCodes:codes,data:{名称:'便签',列表:codes}};
  await h.commit({...batch('check',[marked,mat('aB_4321','私有模板',{kind:'template',who:'乙'}),
    mat('ef-999','私有对象',{who:'乙'})]),sharedTemplates:[
    {id:'cd-789',publisher:'乙',collection:'物件',data:{名称:'私有共享'}}
  ]});
  for(const reload of [()=>{},h.reopen]){
    reload();
    assert.deepEqual(h.api.get(item.key).data.列表,['GT500']);
    assert.deepEqual(h.begin().inspect('甲',3).variables.物件[item.key].列表,['GT500']);
    assert.doesNotMatch(h.generate(),/PG-?123|AB-4321|CD789|EF999|私有/);
  }
});

test('只放行完整拼写，不能从更长的编号或其他类型的记录借用声明',async()=>{
  const h=fixture();
  const textCodes=['RX100'],data={名称:'便签',列表:['RX100','RX100。','rx100','RX-100','RX1000','RX100A','RX100-123','RX100_X']};
  for(const kind of ['template','sharedTemplate','summary'])
    assert.throws(()=>h.begin().preview(batch('bad',[{...item,kind,textCodes}])),/正文型号/);
  await h.commit(batch('ok',[{...item,data,textCodes}]));
  assert.deepEqual(h.api.get(item.key).data.列表,['RX100','RX100。']);
});

test('04 候选从一条到两条再到一条，重开、删前一条和分支分别取自己的记录',async()=>{
  const h=fixture(),r=h.c.chat[0];
  r.swipes=[r.mes];r.swipe_info=[{send_date:1}];
  await h.commit(batch('A',[item]));
  r.swipes.push(r.mes);r.swipe_info.push({send_date:1});r.swipe_id=1;
  assert.equal(h.api.get(item.key),null);
  await h.commit(batch('B'));
  h.reopen();
  const row=h.c.chat[0],ids=()=>h.begin().read().batches.map(b=>b.batch.id);
  assert.deepEqual(ids(),['B']);
  row.swipe_id=0;
  assert.deepEqual(ids(),['A']);
  row.swipes.shift();row.swipe_info.shift();row.variables.shift();
  assert.deepEqual(ids(),['B']);
  h.c.chatId='branch';h.rt.reload();
  assert.deepEqual(ids(),['B']);
  assert.equal(h.api.get(item.key),null);
});
test('04 保存失败不留下候选标记，重复标记时暂停读取',async()=>{
  const h=fixture(),r=h.c.chat[0];
  r.swipes=[r.mes];r.swipe_info=[{send_date:1,extra:{other:true}}];r.extra={other:true};
  const before=copy(r);
  h.fail=true;
  await assert.rejects(h.commit(batch('A',[item])));
  assert.deepEqual(r,before);
  h.fail=false;
  await h.commit(batch('A',[item]));
  r.swipes.push(r.mes);r.swipe_info.push(copy(r.swipe_info[0]));
  assert.equal(h.api.knowledge.visible().status,'unavailable');
});
test('16 跨连续文本块清理旧视角和图鉴，保留前后文与图片',async()=>{
  const h=fixture();await h.commit(batch('A',[item]));
  const media={type:'image_url',image_url:{url:'example'}};
  const parts=[{content:[{text:'前<mvk_'},{text:'view>旧视角内容'},{text:'</mvk_view>后'},media,
    {text:'<图鉴>'},{text:'\n旧图鉴'},{text:'</图鉴>尾'}]}];
  h.rt.confirmPrompt(parts);
  const output=parts[0].content.map(x=>x.text).join('');
  assert.doesNotMatch(output,/旧视角|旧图鉴/);
  assert.match(output,/^前.*铜扣.*后尾$/s);
  assert.equal(parts[0].content[3],media);
  const plain=[{content:['前<图鉴>','\n旧图鉴','</图鉴>后']}];
  h.rt.confirmPrompt(plain);
  assert.deepEqual(plain[0].content,['前','','后']);
});
test('17 普通请求沿用拦截后的范围，额外解析和下一轮各自计算',async()=>{
  const h=fixture([0,1]);
  await h.commit(batch('A',[mat('note00001','',{kind:'summary',text:'看见红月'})]));
  h.c.chat.push({...message(2),mes:'现在做什么？',is_user:true});
  h.rt.onIntercept([h.c.chat[1]],'normal',m=>h.c.chat.indexOf(m));
  const out=h.prompt;
  assert.match(out,/红月/);
  assert.doesNotMatch(h.rt.filterPrompt(out,{extra:true,history:2}),/红月/);
  assert.match(h.rt.filterPrompt(out),/红月/);
  h.generate();
  assert.doesNotMatch(h.rt.filterPrompt(out),/红月/);
});
test('18 只有隐藏嵌套字段的发现不留编号、关联、时点，有效零值仍展示',async()=>{
  for(const 详情 of [{底稿:'机密'},[{底稿:'机密'}],{深层:{底稿:'机密'}}]){
    const h=fixture();
    await h.commit(batch('A',[mat('char00001','',{kind:'entry',data:{详情}}),
      {...item,refs:['char00001'],data:{名称:'铜扣',归属:'char00001'}},
      mat('char00002','',{kind:'entry',data:{详情:{分数:0,公开:false}}})]));
    const pages=h.api.knowledge.visible().pages;
    assert.equal(pages.length,1);assert.equal(pages[0].data.详情.分数,0);
    assert.doesNotMatch(h.generate(),/char00001|机密/);
  }
});

test('04 未标记的旧候选保留唯一记录，出现同时间候选时不猜归属',async()=>{
  const {stringHash}=await import('../core/vector.mjs');
  const h=fixture(),row=h.c.chat[0];
  row.swipes=[row.mes];row.swipe_info=[{send_date:1}];
  await h.commit(batch('A',[item]));
  const [key]=Object.keys(row.mvk_knowledge);
  const legacy=stringHash(JSON.stringify(['1|a',null,row.mes]))+'-'+key.split('-')[1];
  row.mvk_knowledge={[legacy]:row.mvk_knowledge[key]};
  delete row.extra.mvk_knowledge_id;
  delete row.swipe_info[0].extra.mvk_knowledge_id;
  assert.equal(h.begin().read().batches[0].batch.id,'A');
  row.swipes.push(row.mes);row.swipe_info.push({send_date:1});
  for(const swipe of [0,1]){
    row.swipe_id=swipe;
    assert.throws(()=>h.begin(),/归属不明确/);
    assert.equal(h.generate(),'');
  }
});
