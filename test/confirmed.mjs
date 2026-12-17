import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confirmedSnapshots,storyView,policy} from '../shell/confirmed.mjs';
import {buildScanText} from '../core/core.mjs';
const card={avatar:'a',data:{extensions:{mvu_archive_policy:{confirmed:true,exclude:['draft','checknote','SimXInit','offstage']}}}};
test('T07 套嵌、并列、引用和缺尾时保留可见剧情并报告异常',()=>{
  const p=card.data.extensions.mvu_archive_policy, issues=[];
  const src='起<draft>甲<DRAFT>乙</DRAFT>丙</draft>承<checknote>丁</checknote>「<draft>」转<draft>尾声';
  assert.equal(storyView(src,p,x=>issues.push(x)),'起承「<draft>」转<draft>尾声');
  assert.equal(issues.length,1);
  assert.equal(storyView('正文 `<draft>`剧情`</draft>` 结尾',p),'正文 `<draft>`剧情`</draft>` 结尾');
});
test('按卡名单预览，单独取消、恢复、异卡及缺尾保留',()=>{
  const c={characters:[card,{avatar:'b'}],characterId:0};
  const p=policy(c);
  const text='正文<draft>甲</draft><SimXInit>乙</SimXInit><checknote>丙</checknote><offstage>丁</offstage><UpdateVariable>戊</UpdateVariable>尾句';
  assert.equal(buildScanText([storyView(text,p)],1),'正文尾句');
  assert.match(storyView(text,{exclude:p.exclude.slice(1)}),/甲/);
  assert.doesNotMatch(storyView(text,p),/甲/);
  c.characterId=1;
  assert.equal(storyView(text,policy(c)),text);
  assert.equal(storyView('句<draft>尾句',p),'句<draft>尾句');
});
function fixture(){
  const jobs=[],log=[];
  const m={variables:[{stat_data:{v:10}}]};
  const c={chat:[m],characters:[card],characterId:0,getCurrentChatId:()=>'A'};
  const gate=confirmedSnapshots(()=>c,()=>log.push(m.variables[0].stat_data.v),job=>jobs.push(job),()=>{});
  return {c,m,log,gate,drain:()=>{while(jobs.length)jobs.shift()()}};
}
test('仅解析超时不存，连续通知只核对最新一次',()=>{
  const {m,log,gate,drain}=fixture();
  gate.wait({v:9});drain();assert.deepEqual(log,[]);
  gate.wait({v:9});gate.wait({v:9});m.variables[0].stat_data={v:9};drain();
  assert.deepEqual(log,[9]);
});
test('取消、换聊天、候选、删楼或换卡后，迟到回执归零',()=>{
  for(const alter of [f=>f.gate.reset(),f=>f.c.getCurrentChatId=()=>'B',f=>f.m.swipe_id=1,f=>f.c.chat.pop(),f=>f.c.characterId=1]){
    const f=fixture();
    f.gate.wait({v:10});alter(f);f.drain();assert.deepEqual(f.log,[]);
  }
});
