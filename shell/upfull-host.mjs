// 开发用。仅在独立 v1.2.8 源码副本上生成宿主入口，原始目录和酒馆安装目录都不改。
import { appEdits, adaptShell } from './up-apps.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitPath } from '../core/core.mjs';

export function adaptUpHost(source) {
  let code = source.replaceAll('\r\n', '\n');
  if (createHash('sha256').update(code).digest('hex') !== 'aa60763cbe4b2c1e2181194fcc18014eccb2eb4d3e0f4ef93decf6b562972420') {
    throw new Error('UP 入口与 1.2.8（9381dff）不一致，未生成适配版');
  }
  function insert(anchor, extra) {
    if (code.split(anchor).length !== 2) throw new Error('无法唯一定位 ' + anchor);
    code = code.replace(anchor, () => anchor + '\n' + extra);
  }
  const defaults = JSON.parse(readFileSync(new URL('./up-powers.json',import.meta.url),'utf8'));
  const lib = readFileSync(new URL('../core/upfull.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
  insert("const EXT_ID = 'tw-uniphone-suite';", `
  const fullKit = (() => {
    const customRuleAt = (() => {
      const splitPath = ${splitPath.toString()};
      ${readFileSync(new URL('../core/field-rules.mjs',import.meta.url),'utf8').replace(/^import .+$/gm,'').replace(/^export /gm,'')}
      return fieldRuleAt;
    })();
    ${['full-fields','full-check'].map(id=>readFileSync(new URL('../core/'+id+'.mjs',import.meta.url),'utf8').replace(/^import .+$/gm,'').replace(/^export /gm,'')).join('\n')}
    ${lib}
    ${readFileSync(new URL('../core/up-ai.mjs',import.meta.url),'utf8').replace(/^export /gm,'')}
    ${readFileSync(new URL('../core/up-powers.mjs',import.meta.url),'utf8').replace(/^export /gm,'')}
    function enabled(card) {
      const ext = card?.data?.extensions;
      return !cardOnly && !hasCardPhone(card) && !ext?.tw_uniphone_suite &&
        ext?.mvk_archive?.installed === true && ext.mvk_archive.mvuPreset === '全面向' && ext.mvk_archive.upFull === true;
    }
    function active() {
      const ctx = getCtx();
      return enabled(ctx?.characters?.[ctx.characterId]);
    }
    function archive() {
      let store = getCtx()?.chatMetadata?.variables?.mvk_archive_store;
      if (typeof store === 'string') try { store = JSON.parse(store); } catch { return null; }
      return store ?? {};
    }
    function notes(store = archive()) {
      return Array.isArray(store?.notes?.summaries) ? store.notes.summaries : [];
    }
    const powers = ${JSON.stringify(defaults)};
    function catalog(stat) {
      if (!active()) return null;
      return powerBook(powers,getCtx()?.chatMetadata?.mvk_power_dex,isFullPhone(stat) ? stat.手机补充.ero_power : {});
    }
    function project(stat) { return isFullPhone(stat) ? fullPhoneView(stat, notes()) : {}; }
    function rawPath(path) {
      return path[0]!=='载具' && fullOwn(fullFields.fields,path[0]);
    }
    function rawWrite(root,path,value,check) {
      // 直写只开放已有标量。新增、删除、整表、业务专用字段必须走转换入口。
      const old=byPath(root,path);
      if(old==null || typeof old==='object' || typeof old!==typeof value ||
          ['手机补充','记事'].includes(path[0]) || path.includes('手机联系') ||
          ['活跃','系统任务','手机短号','在途','手机隐藏','数量','归属'].some(k=>path.includes(k)))
        throw Error('请在对应应用中操作，不能直接覆盖此字段');
      check(path,value);
      const out=cloneJson(root);
      byPath(out,path.slice(0,-1))[path.at(-1)]=value;
      return out;
    }
    function checkChanges(before,after,check,path=[]) {
      if (sameValue(before,after)) return;
      if(object(before)&&object(after)) {
        for(const key of new Set([...Object.keys(before),...Object.keys(after)]))
          checkChanges(before[key],after[key],check,[...path,key]);
      } else check(path,after,{remove:after===undefined});
    }
    async function save(hit, path, value, options) {
      if (!isFullPhone(hit?.data?.stat_data)) throw new Error('当前聊天没有手机联动变量');
      if (!Array.isArray(path)||path.some(k=>typeof k!=='string'||invalidKey(k))) throw Error('变量路径无效');
      const data = cloneJson(hit.data);
      const store = archive();
      if (!store) throw new Error('资料库存档无法读取，已暂停写入');
      const view = project(data.stat_data);
      if (options?.before && JSON.stringify(options.before) !== JSON.stringify(view)) throw new Error('手机资料已变化，请刷新后重试');
      const original = hit.data.stat_data;
      const ctx = getCtx();
      const meta = ctx?.chatMetadata;
      const metaCard=ctx.characters?.[ctx.characterId]?.data?.extensions?.mvk_archive;
      const check=fieldGuard({stat:original,store,meta:metaCard});
      let change;
      if (path[0] === '法则图鉴' || path[0] === 'ero_power') {
        if (!meta) throw new Error('当前聊天没有可保存的图鉴');
        let cmd = value;
        if (path[0] === 'ero_power') {
          if (path.length === 3 && path[2] === '开启' && typeof value === 'boolean')
            cmd = {op:value ? 'on':'off',name:path[1]};
          else if (path.length === 1 && object(value) && Object.values(value).every(x=>x?.开启===false)) cmd={op:'clear'};
          else throw new Error('请通过法则图鉴编辑');
        }
        change = editPowers(powers,meta.mvk_power_dex,original.手机补充.ero_power,cmd);
        data.stat_data.手机补充.ero_power = change.floor;
      } else {
        if (path[0] === '手机补充' && (path.length<2 || path[1]==='ero_power')) throw new Error('请通过法则图鉴编辑');
        data.stat_data = rawPath(path)
          ? rawWrite(original,path,options?.remove?undefined:value,check)
          : applyPhoneEdit(original, path, value, { ...options, summaries: notes(store), store });
        if (JSON.stringify(original.手机补充.ero_power)!==JSON.stringify(data.stat_data.手机补充.ero_power))
          throw new Error('法则变更请使用法则图鉴');
      }
      if (!isFullPhone(data.stat_data) || original.手机补充.角色档案版!==data.stat_data.手机补充.角色档案版)
        throw Error('保存会破坏联动数据，操作已取消');
      if (original.手机补充.角色档案版===2)
        checkChanges(original,data.stat_data,fieldGuard({stat:data.stat_data,store,meta:metaCard,writer:'phone'}));
      const opts = {type:'message', message_id:hit.messageId ?? 'latest'};
      if (change && JSON.stringify(original.手机补充.ero_power)===JSON.stringify(change.floor)) {
        const previous = meta.mvk_power_dex;
        meta.mvk_power_dex = change.saved;
        try { await ctx.saveMetadata?.(); } catch (error) { meta.mvk_power_dex=previous; throw error; }
        refreshMountedPhone();
        return true;
      }
      if (hit.mvu?.replaceMvuData) await hit.mvu.replaceMvuData(data, opts);
      else if (hit.th?.replaceVariables) await hit.th.replaceVariables(data, opts);
      else throw new Error('楼层变量接口未就绪');
      if (change) {
        const previous = meta.mvk_power_dex;
        meta.mvk_power_dex = change.saved;
        try {
          if (getCtx()?.chatMetadata !== meta) throw new Error('聊天已切换');
          await ctx.saveMetadata?.();
        } catch (error) {
          meta.mvk_power_dex = previous;
          if (getCtx()?.chatMetadata === meta) {
            if (hit.mvu?.replaceMvuData) await hit.mvu.replaceMvuData(hit.data, opts);
            else await hit.th.replaceVariables(hit.data, opts);
          }
          throw error;
        }
      }
      window.dispatchEvent(new CustomEvent('tw-var-tree-sync', {detail:{source:'host-vars', path:path.join('/'), ts:Date.now()}}));
      refreshMountedPhone();
      return true;
    }
    return { active, enabled, project, save, catalog, phoneAiRequest, phoneAiReply };
  })();`);
  // 浏览器按来源共享原版 APP 快照。全面向用同一套安装文件，保留普通卡的旧快照和升级偏好。
  insert("    const latestHash = String(appInfo.hash || '');", `    if (fullKit.active() && cached && cached.hash !== latestHash) {
      return { id, useCached: false, preserveSnapshot: true, status: 'forced-compat', reasons: ['全面向使用与当前联动版配套的应用，保留原快照'] };
    }`);
  code = code.replace('      await idbPutAppSnapshot({', "      if (!plan.preserveSnapshot) await idbPutAppSnapshot({");
  // 只让联动卡参加自动挂载，不把它们列成原版 UP 已注入卡。
  code = code.replace('if (!ch || !cardHasUniPhone(ch)) {', 'if (!ch || !(cardHasUniPhone(ch) || fullKit.enabled(ch))) {')
    .replace('&& cardHasUniPhone(nowCh)) {', '&& (cardHasUniPhone(nowCh) || fullKit.enabled(nowCh))) {');
  insert("    const hw = helperWindow || null;\n    const saved = {};", `    setGlobal('__mvkPowerDex', () => fullKit.catalog(readLatestFloorStatData()?.stat));
    setGlobal('__mvkFullPhoneActive', fullKit.active);`);
  insert("setGlobal('__isphStatBridge', function () {", '      if (fullKit.active()) return fullKit.project(readLatestFloorStatData()?.stat);');
  insert('async set(pathArr, nextVal, meta) {', '        if (fullKit.active()) return fullKit.save(readLatestFloorStatData(), pathArr, nextVal, {before:meta?.before});');
  insert("setGlobal('__isphRemove', async function (pathStr) {", "      if (fullKit.active()) return fullKit.save(readLatestFloorStatData(), String(pathStr).split('/'), undefined, {remove:true});");
  insert('function readEditableRolesSnapshot() {', "      if (fullKit.active()) return {isFloorMvu:true, roles:fullKit.project(readLatestFloorStatData()?.stat).角色档案 || {}};");
  insert("setGlobal('__isphRenameCharacter', async function (oldName, newName) {", "      if (fullKit.active()) return fullKit.save(readLatestFloorStatData(), ['角色档案',oldName,'姓名'], newName, {renameFrom:oldName});");
  insert("setGlobal('__isphCanSend', function () {", `
      if(fullKit.active() && ['single','group'].includes(arguments[0])){
        const roles=window.__isphStatBridge?.()?.角色档案 || {};
        const members=arguments[0]==='single'?[arguments[1]]:arguments[2];
        if(!members?.length || members.some(k=>!Object.hasOwn(roles,k)||roles[k].变量冻结||roles[k].可联系===false))
          return {ok:false,reason:'联系人已离场、冻结或无法联系，请先核对群成员和联系状态'};
      }`);
  insert("setGlobal('__isphWorldbookRuleSync', function (compiled) {", '      if (fullKit.active()) return true;');
  insert("const key = String(payload.id || 'tw_uniphone_app_var_rules');", "      if (fullKit.active() && key === 'tw_uniphone_app_var_rules') return true;");
  insert('function getCurrentStat() {', "    if (fullKit.active()) return window.__isphStatBridge?.() || {};");
  insert('function isCurrentCardInstalled() {', '    if (fullKit.active()) return true;');
  insert('      async generate(req) {', `
        if (req?.tag && typeof req.user==='string' && !req.messages)
          req={...req,generationId:req.generationId || req.tag+'.'+Date.now(),messages:[{role:'user',content:req.user}]};
        if (req && fullKit.active()) {
          req=fullKit.phoneAiRequest(req,window.__isphStatBridge?.());
        }`);
  code = code
    .replace("if (ac.signal.aborted || pending[id] !== ac || (isReply && (scope !== currentChatScopeKey() || seq !== mountSeq)))",
      "if (ac.signal.aborted || pending[id] !== ac || scope !== currentChatScopeKey() || seq !== mountSeq)")
    .replace("max_tokens: Number(req.maxTokens) || cfg.maxTokens || 2048", "max_tokens: Math.max(1, Math.floor(Number(cfg.maxTokens) || Number(req.maxTokens) || 4096))")
    .replace("text = j?.choices?.[0]?.message?.content;", "text = j;")
    .replace("if (isReply) {\n              // generateRaw", "{\n              // generateRaw")
    .replace("text = await ctx.generateRaw({ prompt, systemPrompt: system });", `// 聊天补全保留结束原因，避免按角色名清理结构化正文。
            if (ctx.mainApi === 'openai' && typeof ctx.generateRawData === 'function') {
              const data = await ctx.generateRawData({ prompt: msgs, systemPrompt: system });
              guard();
              return fullKit.phoneAiReply(data, true, id);
            }
            text = await ctx.generateRaw({ prompt, systemPrompt: system, trimNames: false });`)
    .replace("return { text: String(text || '') };", "return fullKit.phoneAiReply(text, direct, id);");
  insert("      getCompiledVarRules() {","        if(fullKit.active()) return null;");
  for (const signature of ['saveCardBridgeConfig(avatarUrl, nextOpts)','runAgentCardAdapt(avatarUrl)']) {
    const anchor='  async function '+signature+" {";
    const point=code.indexOf('    const card = await stPostJson(',code.indexOf(anchor));
    if(point<0 || code.indexOf(anchor)<0) throw new Error('找不到原版适配入口');
    const end=code.indexOf('\n',point);
    code=code.slice(0,end)+"\n    if(fullKit.enabled(card)) throw new Error('全面向已联动，请勿再次搭桥或注入');"+code.slice(end);
  }
  return code;
}

function patchCheatPayload(dest) {
  const file = join(dest, 'payload', 'apps', 'cheat.js');
  let code = readFileSync(file, 'utf8');
  const start = code.indexOf('  function restoreFullObject(targetData) {');
  const end = code.indexOf('\n  /* ---- 视图 0：可视化变量树 ---- */', start);
  if (start < 0 || end <= start) throw new Error('无法定位金手指快照回滚函数');
  const replacement = `  function restoreFullObject(targetData) {
    if (!isObj(targetData)) return Promise.reject(new Error('快照数据不是有效对象'));
    var cur = readBase({});
    if (window.__isphVars && typeof window.__isphVars.set === 'function') {
      var next = clone(targetData);
      // 联动的只读镜像由真实变量重新生成，不回写历史镜像。
      if (cur.资料库 && cur.资料库.手机补充 && next.资料库) next.资料库 = clone(cur.资料库);
      return window.__isphVars.set([], next, { before: clone(cur) }).then(function () { notifySync([], 'rollback'); });
    }
    return Promise.reject(new Error('宿主变量桥未就绪，未执行回滚'));
  }`;
  code = code.slice(0, start) + replacement + code.slice(end);
  // 金手指仍能查阅资料库，但编号已清理的显示副本不能作为编辑路径。
  code = code.replace("    h += '<div class=\"ch-ops\">';",
    "    if (ctx.S?.资料库?.手机补充 && pathArr[0] === '资料库') h += '<small>只读</small></div>'; else {\n    h += '<div class=\"ch-ops\">';")
    .replace("    if (isBranch && isOpen) {", "    }\n    if (isBranch && isOpen) {")
    .replace("    var treeHtml = '';", "    var treeHtml = base.资料库?.手机补充 ? '<p class=\"ch-note\">资料库分支仅供查看。可写项目按联动规则保存，快照只能恢复可写项目。</p>' : '';");
  return writeApp(file, code);
}

function writeApp(file, code) {
  const original = /hash=([a-f0-9]{12})/.exec(code)[1];
  const hash = createHash('sha256').update(code).digest('hex').slice(0,12);
  code = code.replaceAll(original,hash);
  writeFileSync(file,code);
  return {hash,code};
}

// 原生档案的列表、花名册与详情都会把负数截成 0，并按千分制推断关系。
// 只在新版全面向视图中显示实际分值。保持 UP 其他卡的原始刻度和评级。
const chHash = '96d9695d72e3';
export function adaptUpCharacters(source) {
  let code = source.replaceAll('\r\n','\n');
  function change(anchor, replacement, count = 1) {
    if (code.split(anchor).length !== count + 1) throw new Error('UP 角色档案与预期版本不符，未生成适配版');
    code = code.replaceAll(anchor, () => replacement);
  }
  change('  function appCH(S) {', `  var fullProfile = false;
  function appCH(S) {
    fullProfile = S.资料库?.手机补充?.角色档案版 === 2;`);
  change('chdLadder(n(c.好感度))', `(fullProfile ? chdKv('好感', Number.isFinite(c.好感度) ? c.好感度 : '未记录') : chdLadder(n(c.好感度)))`);
  const clamp = 'Math.max(0, Math.min(1000, n(c.好感度)))';
  change('fav = ' + clamp, `fav = fullProfile ? (Number.isFinite(c.好感度) ? c.好感度 : '未记录') : ${clamp}`, 2);
  change("好感 · ' + chFavLv(fav)", "好感' + (fullProfile ? '' : ' · ' + chFavLv(fav))");
  change('(fav / 10)', "(fullProfile ? (Number.isFinite(fav) ? (fav + 100) / 2 : 0) : fav / 10)");
  change("</b><small>' + chFavLv(fav)", "</b><small>' + (fullProfile ? '好感' : chFavLv(fav))");
  const hash = createHash('sha256').update(code).digest('hex').slice(0,12);
  change(chHash, hash, 2);
  return {code,hash};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error('用法：node shell/upfull-host.mjs UP源码目录 新建测试目录');
  const [src, dest] = process.argv.slice(2).map(p => resolve(p));
  const code = adaptUpHost(readFileSync(join(src, 'index.js'), 'utf8'))
    .replaceAll('LiarMTTT/ST-UniPhone','bigbird944/ST-UniPhone-MVU')
    .replace('nodes.find((el) => /uniphone/i', 'nodes.find((el) => /\\/ST-UniPhone-MVU\\//i.test(el.src || el.href || "")) || nodes.find((el) => /uniphone/i')
    .replace('third-party/${EXT_ID}`;', 'third-party/ST-UniPhone-MVU`;');
  const meta = JSON.parse(readFileSync(join(src, 'payload/meta.json'), 'utf8'));
  if (meta.version !== '1.2.8' || meta.appCount !== 29 || meta.shellApiVersion !== 2) throw new Error('手机资源版本不符');
  const ch = adaptUpCharacters(readFileSync(join(src,'payload/apps/ch.js'),'utf8'));
  const app = meta.appCatalog.find(x=>x.id==='ch');
  if (app?.hash !== chHash || meta.appHashes.ch !== chHash) throw new Error('UP 角色模块版本不符');
  app.hash = meta.appHashes.ch = ch.hash;
  app.jsBytes = Buffer.byteLength(ch.code);
  mkdirSync(dest);
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
  manifest.homePage = 'https://github.com/bigbird944/ST-UniPhone-MVU';
  manifest.auto_update = false;
  meta.buildLabel = manifest.display_name = 'UP 小手机 · 资料库联动试验版（原版 v1.2.8）';
  writeFileSync(join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag:'wx'});
  for (const file of ['agent-console.js','capability-contract.json','settings.html','style.css','README.md','payload']) {
    cpSync(join(src,file), join(dest,file), {recursive:true, force:false, errorOnExist:true});
  }
  const settings = join(dest,'settings.html');
  writeFileSync(settings,readFileSync(settings,'utf8').replaceAll('\r\n','\n')
    .replace('UniPhone 通用套件与注入器',manifest.display_name)
    .replace('在线全量沙盒','原版在线沙盒')
    .replace('github.com/LiarMTTT/ST-UniPhone/issues','github.com/bigbird944/ST-UniPhone-MVU/issues'));
  for (const [id,transform] of Object.entries(appEdits)) {
    const file = join(dest,'payload/apps',id+'.js');
    const original = readFileSync(file,'utf8').replaceAll('\r\n','\n');
    if (!original.includes('hash='+meta.appHashes[id])) throw new Error('模块版本不符 '+id);
    const {code:app,hash} = writeApp(file, transform(original));
    new Function(app);
    meta.appHashes[id] = hash;
    Object.assign(meta.appCatalog.find(x=>x.id===id),{hash,jsBytes:Buffer.byteLength(app)});
  }
  const hxFile = join(dest,'payload/apps/hx.js');
  const hxSource = readFileSync(hxFile,'utf8').replaceAll('\r\n','\n');
  const rating = 'chFavLv(n(c.好感度))';
  if (hxSource.split(rating).length !== 3 || meta.appHashes.hx !== 'deda06d9748f') throw new Error('幽讯模块版本不符');
  const hx = writeApp(hxFile,hxSource
    .replace('return obj(cs[k]).变量冻结 !== true;', 'return obj(cs[k]).变量冻结 !== true && (!S.资料库?.手机补充 || cs[k].可联系!==false);')
    .replace('var cur = chatStore, had =', "if(!canSendCheck(failed.kind,failed.key,group?.members).ok){chatTipText='暂时无法联系';chatTipBad=true;return;} var cur = chatStore, had =")
    .replace('好感度: Math.round(num(c.好感度))','好感度: S.资料库?.手机补充 ? c.好感度 : Math.round(num(c.好感度)), ...(S.资料库?.手机补充 ? {风格:c.风格,态度:c.关系?.[S.user?.姓名]?.态度} : {})').replaceAll(rating,
    "(S.资料库?.手机补充?.角色档案版 === 2 ? (text(c.与user的关系) || (Number.isFinite(c.好感度) ? '好感 ' + c.好感度 : '未记录')) : " + rating + ")"));
  meta.appHashes.hx = hx.hash;
  Object.assign(meta.appCatalog.find(x=>x.id==='hx'),{hash:hx.hash,jsBytes:Buffer.byteLength(hx.code)});
  const cheat = patchCheatPayload(dest);
  meta.appHashes.cheat = cheat.hash;
  Object.assign(meta.appCatalog.find(x=>x.id==='cheat'),{hash:cheat.hash,jsBytes:Buffer.byteLength(cheat.code)});
  writeFileSync(join(dest,'payload/apps/ch.js'), ch.code);
  const html = (dir,name)=>readFileSync(join(dir,'payload',name),'utf8').replaceAll('\r\n','\n');
  for (const mode of ['phone','shell']) {
    const file=mode==='shell'?'phone-shell.html':'phone.html';
    let page=adaptShell(html(src,file));
    if(mode==='phone'){
      const inside = app=>app.slice(app.indexOf('/* ---- apps/'),app.lastIndexOf('    }\n  });')).trim();
      for(const id of [...Object.keys(appEdits),'ch','hx','cheat']){
        const path='apps/'+id+'.js';
        const old=inside(html(src,path));
        if(!old || page.split(old).length!==2) throw new Error('无法同步内嵌应用 '+id);
        page=page.replace(old,()=>inside(html(dest,path)));
      }
    }
    writeFileSync(join(dest,'payload',file),page);
    meta[mode+'Sha256']=createHash('sha256').update(page).digest('hex');
    meta[mode+'Bytes']=Buffer.byteLength(page);
  }
  writeFileSync(join(dest,'payload/meta.json'), JSON.stringify(meta,null,2)+'\n');
  writeFileSync(join(dest, 'index.js'), code, {flag:'wx'});
}
