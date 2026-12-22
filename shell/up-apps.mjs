// 只替换 1.2.8 指定位置，版本漂移时中止构建。
function edit(source,from,to) {
  if (source.split(from).length!==2) throw new Error('UP 入口不唯一 '+from.slice(0,90));
  return source.replace(from,()=>to);
}
function epApp(source) {
  let s = edit(source,'  function rules(S) {',`  function catalog(S) {
    for (var w=window,i=0;i<4;i++,w=w.parent) {
      if (w.__mvkPowerDex) return w.__mvkPowerDex();
      if (w===w.parent) break;
    }
    return null;
  }
  function rules(S) {
    var book=catalog(S);
    if (book && S?.资料库?.手机补充) {
      const rules=book.map(r=>({...r,effect:r.on?r.live:r.effect}));
      for(const [name,r] of Object.entries(S.ero_power||{})){
        if(r?.开启===true&&!rules.some(row=>row.name===name))
          rules.push({name,effect:r.效果,on:true,historyOnly:true});
      }
      return rules;
    }`);
  s=edit(s,'      var list = rules(ctx.S);',`      var list = rules(ctx.S);
      const preview = !ctx.S?.资料库?.手机补充 && catalog(ctx.S);
      if (preview) {
        return TW.ui.head('ero power', '只读预览', [], ctx.back) +
          TW.ui.status('尚未读到本层全面向变量。请检查酒馆助手和 MVU 是否已启动，变量就绪后再打开本页。', true) +
          '<div class="ep-board">' + preview.map(r=>'<article class="ep-tile"><div class="ep-tile-main"><b>'+esc(r.name)+'</b><p>'+esc(r.effect)+'</p></div></article>').join('') + '</div>';
      }`);
  s=edit(s,'+ hero(list, n, ctx) +',`+ hero(list, n, ctx) +
        (ctx.S.资料库?.手机补充 ? TW.ui.btn('新建法则',ctx.act('edit'),'tonal','plus') : '') +`);
  s=edit(s,"      if (!st.show) return '';",`      if (st.form) {
        var f=st.form;
        return TW.ui.sheet(f.old?'编辑法则':'新建法则',[
          {html:'<div class="nr-form"><label>名称<input data-ep="name" maxlength="60" '+(f.builtin?'readonly':'')+' value="'+esc(f.name)+'"></label><label>生效效果<textarea data-ep="effect" maxlength="3000" rows="5">'+esc(f.effect)+'</textarea></label></div>'},
          {html:TW.ui.status(st.tip,st.bad)},
          {icon:'check',label:'保存到本聊天图鉴',act:ctx.act('commit')}
        ],ctx.act('close'));
      }
      if (!st.show) return '';`);
  s=edit(s,'      return TW.ui.sheet(r.name, [',`      return TW.ui.sheet(r.name, [
        ...(r.historyOnly ? [{html:"<p>历史快照，关闭后不再列出。</p>"}] : ctx.S.资料库?.手机补充 ? [
          {icon:'edit',label:'编辑法则',act:ctx.act('edit',r.name)},
          {icon:r.builtin?'history':'trash',label:r.builtin?'恢复原版效果':(st.ask===r.name?'确认删除并关闭':'删除自定义法则'),act:ctx.act('drop',r.name)}
        ] : []),`);
  s=edit(s,'    actions: {',`    mounted:function(ctx,el,layer){
      layer?.querySelectorAll('[data-ep]').forEach(function(input){
        input.oninput=function(){ if(st.form) st.form[input.dataset.ep]=input.value; };
      });
    },
    actions: {
      edit:function(ctx,name){
        var r=rules(ctx.S).find(x=>x.name===name);
        st.tip='';st.form={old:r?.name||'',name:r?.name||'',effect:r?.effect||'',builtin:!!r?.builtin};
      },
      commit:function(ctx){
        var f=st.form;
        if(!f) return;
        st.tip='';
        TW.vars.set(['法则图鉴'],{op:'edit',old:f.old,name:f.name.trim(),effect:f.effect}).then(function(){
          st.form=null;st.show='';ctx.render();
        },function(e){st.bad=true;st.tip=e.message;ctx.render();});
        return false;
      },
      drop:function(ctx,name){
        var r=rules(ctx.S).find(x=>x.name===name);
        if(!r) return;
        if(!r.builtin && st.ask!==name){st.ask=name;return;}
        st.show='';st.ask='';
        return write(ctx,['法则图鉴'],{op:r.builtin?'restore':'delete',name:name});
      },`);
  return s.replace("close: function () { st.show", "close: function () { st.ask=''; st.form=null; st.show")
    .replace("leave: function () { st.show","leave: function () { st.ask=''; st.form=null; st.show")
    .replace("desc: '改的是变量", "desc: ctx.S.资料库?.手机补充?'开启时将效果写入当前楼层，关闭后移除。':'改的是变量");
}
export const appEdits = {ep:epApp};

// 星探保留原生小传和成长日志，结构化草稿只在玩家选择加入后进入 MVU。
function scoutApp(s) {
  const jsonStart=s.indexOf('    var js = ',s.indexOf('  function parseCard('));
  const jsonEnd=s.indexOf('    if (js)',jsonStart);
  if(jsonStart<0||jsonEnd<0)throw Error('星探解析位置变化');
  s=s.slice(0,jsonStart)+'    var js = firstObject(text);\n' +s.slice(jsonEnd);
  s=edit(s,'    name = name || fallback;','    name = name || fallback;\n    if (!content && name && Object.keys(obj(p?.profile)).length) content = "<CharacterCard>\\n姓名："+name+"\\n"+Object.entries(p.profile).map(([k,v])=>k+"："+(typeof v==="string"?v:JSON.stringify(v))).join("\\n")+"\\n</CharacterCard>";');
  s=edit(s,'  function normChar(c, i) {',String.raw`  function firstObject(text) {
    const source=String(text);
    let start=-1,depth=0,quoted=false,escape=false;
    for(let i=0;i<source.length;i++){
      const ch=source[i];
      if(start<0){if(ch==='{'){start=i;depth=1;}continue;}
      if(escape){escape=false;continue;}
      if(quoted&&ch.charCodeAt(0)===92){escape=true;continue;}
      if(ch==='"'){quoted=!quoted;continue;}
      if(quoted)continue;
      if(ch==='{')depth++;
      if(ch==='}'&&!--depth){
        const raw=source.slice(start,i+1);
        try{const p=JSON.parse(raw);if(p.name||p.profile||p.content)return raw;}catch{}
        start=-1;
      }
    }
    return '';
  }
  function syncStory(c,previous){
    if(!getStat()?.资料库?.手机补充 || previous===c.content)return;
    const before=dossier(previous),current=dossier(c.content);
    const profile=Object.fromEntries(Object.entries(current).filter(([k,v])=>JSON.stringify(before[k])!==JSON.stringify(v)));
    if(Object.keys(profile).length) TW.vars.set(['星探建档'],{source:c.id,growth:true,before,profile})
      .catch(e=>{tip('小传已保存，角色同步失败。'+e.message,true);TW.redraw('nr');});
  }
  function normChar(c, i) {`);
  for(const [anchor,after] of [
    ['c.content = setField(c.content, g.field, g.before);',"tip('撤销了"],
    ['c.content = c.content0;', "tip('「' + c.name + '」恢复成初始人设'"],
    ['var changed = content !== c.content;', "tip('「' + name + '」的档案已保存'"]
  ]){
    s=edit(s,anchor,'var previousStory=c.content; '+anchor);
    s=edit(s,after,'syncStory(c,previousStory); '+after);
  }
  s=edit(s,'  function normChar(c, i) {',`  function dossier(content, seed) {
    var p=Object.assign({},obj(seed));
    var fields={身份:'身份',年龄:'年龄或存在时长',种族:'种族或类别',外貌:'外貌',职业:'职业',出身:'出身',身高:'身高'};
    var traits={性格标签:'性格特征',表达口吻:'风格',为人处世:'风格',观念分寸:'观念',习惯性动作:'习惯',日常装扮:'风格'};
    String(content||'').split(/\\r?\\n/).forEach(function(line){
      var m=/^\\s*([^:：]+)[:：]\\s*(.+)/.exec(line);
      if(!m) return;
      var key=m[1].trim(),v=m[2].trim();
      if (!v || /^(未知|不详|不适用|无)$/.test(v)) return;
      if(key==='身高' && !seed?.体态?.身高) p.体态=Object.assign({},obj(p.体态),{身高:v});
      else if(Object.hasOwn(fields,key) && key!=='身高' && !p[fields[key]]) p[fields[key]]=v;
      else if(Object.hasOwn(traits,key)){
        var k=traits[key],类别=({表达口吻:'语言',为人处世:'行事',日常装扮:'穿搭'})[key]||'';
        if(!arr(seed?.[k]).some(x=>x?.名称===key))p[k]=arr(p[k]).filter(x=>x?.名称!==key||x?.类别!==类别).concat({名称:key,类别,说明:v});
      }
    });
    return p;
  }
  function normChar(c, i) {`);
  s=edit(s,'      content: content, content0:', '      profile:obj(c.profile), content: content, content0:');
  s=edit(s,'keywords: keywords(c.keywords, name), content: content,','profile:obj(c.profile), keywords: keywords(c.keywords, name), content: content,');
  s=edit(s,'return name && content.length > 50 ?', 'return name && (content.length > 50 || Object.keys(obj(p?.profile)).length) ?');
  s=edit(s,'normCard({ name: name, gender:', 'normCard({ profile:obj(p?.profile), name: name, gender:');
  s=edit(s,'target.content = c.content;', 'target.content = c.content; target.profile=c.profile;');
  s=edit(s,"TW.ui.btn('拿去和档案员调整'",`(ctx.S?.资料库?.手机补充 ? TW.ui.btn('加入当前世界',ctx.act('joinworld',c.id),'filled','plus',{disabled:!!st.gen||c.truncated}) : '') +
      TW.ui.btn('拿去和档案员调整'`);
  s=edit(s,'    actions: {',`    actions: {
      joinworld:function(ctx,id){
        var c=find(load()?.chars,id);
        if(!c || c.truncated || st.gen) return;
        TW.vars.set(['星探建档'],{source:c.id,name:c.name,profile:dossier(c.content,c.profile)}).then(function(){
          tip('已加入当前世界，未设为在场或同行');ctx.render();
        },function(e){tip(e.message,true);ctx.render();});
        return false;
      },`);
  s=edit(s,'          commit(v, grp, to);\n          return one();','          return Promise.resolve(commit(v,grp,to)).then(one);');
  s=edit(s,'      var cap = s3.settings.cap, touched = [], got = {};','      var sync=[], cap = s3.settings.cap, touched = [], got = {};');
  s=edit(s,'if (r.applied) { c.content = r.content;',`if (r.applied) {
            if (getStat()?.资料库?.手机补充) {
              var before=dossier(c.content),after=dossier(r.content);
              var profile=Object.fromEntries(Object.entries(after).filter(([k,x])=>JSON.stringify(before[k])!==JSON.stringify(x)));
              if(Object.keys(profile).length) sync.push({growth:true,source:c.id,before:before,profile:profile});
            }
            c.content = r.content;`);
  s=edit(s,'      if (lore.length) project(lore);',`      if (lore.length) project(lore);
      return sync.reduce((prev,x)=>prev.then(()=>TW.vars.set(['星探建档'],x)),Promise.resolve());`);
  return s;
}
function summonApp(s) {
  s=s.replace('maxTokens: 2000,','maxTokens: S?.资料库?.手机补充 ? 3200 : 2000,')
    .replace("好感 ' + ch.好感度 +","好感 ' + (ch.好感度 ?? '未记录') +");
  s=edit(s,'    var outfitRaw = c.outfit || c.衣着;',`    var linked=!!S?.资料库?.手机补充;
    var outfitRaw = c.outfit || c.衣着 || (linked ? {} : null);`);
  s=edit(s,'      姓名: name,\n      性别:',`      ...(linked ? {全面档案:obj(c.profile||c)} : {}),
      姓名: name,
      性别:`);
  s=s.replace("cut(c.gender || c.性别, 12) || '未知'","cut(c.gender || c.性别, 12) || (linked?'':'未知')")
    .replace("cut(c.age || c.年龄, 16) || '不详'","cut(c.age || c.年龄, 16) || (linked?'':'不详')")
    .replace("好感度: favor,", "...(linked && c.favor==null && c.好感度==null ? {} : {好感度:favor}),")
    .replace("        体力值: 90,", "        ...(linked ? {} : {体力值: 90,")
    .replace("        洁净值: 90,", "        洁净值: 90}),");
  return s;
}
const online = s=>edit(s,'好感度: 0,','...(getStat()?.资料库?.手机补充 ? {} : {好感度:0}),');
Object.assign(appEdits,{nr:scoutApp,summon:summonApp,zb:online,dn:online});

// 两种资源（分模块外壳、完整内嵌页面）共用。
export function adaptShell(s) {
  s=edit(s,'  function seedMissingInit(onlyAppIds) {',`  function seedMissingInit(onlyAppIds) {
    if (window.__mvkFullPhoneActive?.()) return Promise.resolve({ seeded: [] });`);
  s=edit(s,'function chatProfile(name,S){','function chatProfile(name,S,participants){');
  s=edit(s,'  return {成员标识:name,姓名:',`  if (S.资料库?.手机补充) {
    var rel=Object.fromEntries(Object.entries(c.关系||{}).filter(([k])=>k===S.user?.姓名 || participants?.includes(k)));
    return {成员标识:name,姓名:contactName(name,S),身份:c.身份,存在类型:c.存在类型,种族:c.种族或类别,年龄:c.年龄,
      与玩家的关系:c.与user的关系,关系:rel,好感度:c.好感度,性格:c.性格特征,观念:c.观念,风格:c.风格,习惯:c.习惯,
      位置:c.位置,是否在场:c.是否在场,同行状态:c.同行状态,状态:c.状态,最后互动摘要:c.最后互动摘要,
      心声:participants?undefined:c.心声,自我认知:participants?undefined:c.自我认知};
  }
  return {成员标识:name,姓名:`);
  s=edit(s,'return chatProfile(id,S)','return chatProfile(id,S,group.members)');
  s=edit(s,"gender: /男|^male$/i.test(g) ? 'male' : 'female', raw: raw",
    "gender: S.资料库?.手机补充 && !/^(男|女|男性|女性|male|female)$/i.test(g) ? 'unknown' : /男|^male$/i.test(g) ? 'male' : 'female', raw: raw");
  s=edit(s,'put(uName, { 性别: u.性别', 'put(uName, { ...(S.资料库?.主角||{}), 性别: u.性别');
  s=edit(s,'var look = [raw.生图tag, raw.外貌描写', 'var look = [raw.生图tag, ...(S.资料库?.手机补充?[raw.存在类型,raw.种族或类别,raw.妆容,Object.values(raw.体态||{}).join(" ")]:[]), raw.外貌描写');
  s=edit(s,"parts.push(gender === 'male' ? '1boy, solo' : '1girl, solo');","parts.push(gender === 'unknown' ? 'solo' : gender === 'male' ? '1boy, solo' : '1girl, solo');");
  s=edit(s,"if (charSpecs.length === 1) return charSpecs[0].gender", "if(charSpecs.some(c=>c.gender==='unknown')) return charSpecs.length===1?'solo':'';\n  if (charSpecs.length === 1) return charSpecs[0].gender");
  s=s.replaceAll("(c.gender === 'male' ? '1boy' : '1girl')","(c.gender === 'unknown' ? 'solo' : c.gender === 'male' ? '1boy' : '1girl')");
  s=s.replace("publicOpinion:n(opinion.民意值)", "publicOpinion:S.资料库?.手机补充 ? opinion.民意值 : n(opinion.民意值)");
  for (const k of ['体系信任','道德风气','秩序稳定']) s=s.replace("n(world."+k+")","S.资料库?.手机补充 ? world."+k+" : n(world."+k+")");
  return s;
}
appEdits.wardrobe=s=>edit(s,'    var id = \'tw.wardrobe.\'',`    if(S.资料库?.手机补充) {
      var person=st.owner===PLAYER ? S.资料库.主角 : c;
      Object.assign(prof,{身份:person.身份,外貌:person.外貌||person.外貌描写,体态:person.体态,风格:person.风格,存在类型:person.存在类型,妆容:person.妆容});
    }
    var id = 'tw.wardrobe.'`);
appEdits.st=s=>{
  s=edit(s,"    var vr = (typeof TW !== 'undefined' && TW.varRules) ? TW.varRules : null;",`    var managed = window.__mvkFullPhoneActive?.();
    var vr = !managed && typeof TW !== 'undefined' ? TW.varRules : null;`);
  s=edit(s,"    var subLine = syncOn",`    var subLine = managed ? ('已显示 ' + enabledCnt + '/' + APPS.length + ' · 变量规则由资料库管理，开关只改变图标显示') : syncOn`);
  s=edit(s,'<b>应用与变量提示词联动</b>',"<b>' + (managed ? '应用显示' : '应用与变量提示词联动') + '</b>");
  s=edit(s,'disabled: allOn && syncOn','disabled: allOn && (managed || syncOn)');
  s=edit(s,"esc(where) + ' ' + ruleBadge", "esc(where) + ' ' + (managed ? '' : ruleBadge)");
  s=edit(s,"        setAppVisible(id, !isAppVisible(id));","        setAppVisible(id, !isAppVisible(id), window.__mvkFullPhoneActive?.());");
  s=edit(s,"        if (TW.varRules) TW.varRules.applyPreset('all');",`        if (window.__mvkFullPhoneActive?.()) { resetHiddenApps(true); st.varTip = ''; return; }
        if (TW.varRules) TW.varRules.applyPreset('all');`);
  return edit(s,'    if (!st.previewRules ||', '    if (window.__mvkFullPhoneActive?.() || !st.previewRules ||');
};
appEdits.memory=s=>{
  s=edit(s,"'点上方「+ 记一笔」手动记录，或在 ST 插件面板启用「MVU 记忆模块」让剧情自动同步。'",`window.__mvkFullPhoneActive?.() ? '这里显示资料库摘要，也可点「+ 记一笔」手动记录。' : '点上方「+ 记一笔」手动记录，或在 ST 插件面板启用「MVU 记忆模块」让剧情自动同步。'`);
  s=edit(s,'    return { ok: false, label: \'未检测到世界书更新规则',`    if (getStat()?.资料库?.手机补充) return {ok:true,label:'已连接资料库摘要，手机归档仅影响本聊天的事件视图'};
    return { ok: false, label: '未检测到世界书更新规则`);
  s=edit(s,'  function commitArchive(plan, customSummary) {',`  function parseArchive(raw) {
    if (hasContentControlTags(raw)) throw new Error('归档包含变量控制标记，原事件保留');
    var data = phParseJsonFormat(raw, 'object').value;
    if (!data || typeof data.摘要 !== 'string' || !data.摘要.trim()) throw new Error('模型未返回有效摘要，原事件保留');
    for (var k of ['摘要','影响','后续钩子']) {
      if (!(k in data)) continue;
      if (typeof data[k] !== 'string' || hasContentControlTags(data[k])) throw new Error('归档字段无效，原事件保留');
      data[k] = data[k].trim();
    }
    return data;
  }

  function commitArchive(plan, customSummary) {`);
  s=edit(s,'        var plan = buildCompressionPlan(ctx.S);\n        if (!plan.toArchive.length)',`        var plan = buildCompressionPlan(ctx.S);
        plan.snapshot = JSON.stringify(ctx.S.近期事件);
        plan.scope = chatScopeId();
        if (!plan.toArchive.length)`);
  s=edit(s,`    var p = TW.vars.set(['近期事件', plan.archiveId], obj);
    plan.toArchive.forEach(function (x) {
      if (x.key !== plan.archiveId) {
        p = p.then(function () { return TW.vars.remove(['近期事件', x.key]).catch(function () {}); });
      }
    });`,`    var p = TW.vars.set(['近期事件'], function (events) {
      if (plan.scope !== chatScopeId() || JSON.stringify(events) !== plan.snapshot)
        throw new Error('聊天或事件已变化，请重新压缩');
      plan.toArchive.forEach(function (x) { delete events[x.key]; });
      events[plan.archiveId] = obj;
      return events;
    });`);
  s=edit(s,'var lines = plan.toArchive.map(', 'var lines = (plan.existingArchive ? [plan.existingArchive].concat(plan.toArchive) : plan.toArchive).map(');
  return edit(s,String.raw`            var parsed = null;
            var m = /\{[\s\S]*\}/.exec(String(raw || ''));
            if (m) { try { parsed = JSON.parse(m[0]); } catch (e) {} }
            return commitArchive(plan, parsed);`, '            return commitArchive(plan, parseArchive(raw));');
};

appEdits.me=s=>{
  s=edit(s,'Number(u.存款) !== 0','(S.资料库?.手机补充 || Number(u.存款) !== 0)');
  s=edit(s,'Number(S.系统.积分) !== 0','(S.资料库?.手机补充 || Number(S.系统.积分) !== 0)');
  return edit(s,"    var meWr =",`    if (S.资料库?.手机补充) {
      const parts=[u.性别年龄,u.外貌身材,u.妆容,...Object.entries(u.体态||{}).map(([k,v])=>k+' '+v)].filter(Boolean);
      if(parts.length)h+='<p class="tw-sheet-body">'+esc(parts.join(' · '))+'</p>';
    }
    var meWr =`);
};
