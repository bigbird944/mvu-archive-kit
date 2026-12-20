// 开发用。仅在独立 v1.2.8 源码副本上生成宿主入口，原始目录和酒馆安装目录都不改。
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function adaptUpHost(source) {
  let code = source.replaceAll('\r\n', '\n');
  if (createHash('sha256').update(code).digest('hex') !== 'aa60763cbe4b2c1e2181194fcc18014eccb2eb4d3e0f4ef93decf6b562972420') {
    throw new Error('UP 入口与 1.2.8（9381dff）不一致，未生成适配版');
  }
  function insert(anchor, extra) {
    if (code.split(anchor).length !== 2) throw new Error('无法唯一定位 ' + anchor);
    code = code.replace(anchor, () => anchor + '\n' + extra);
  }
  const lib = readFileSync(new URL('../core/upfull.mjs', import.meta.url), 'utf8').replace(/^export /gm, '');
  insert("const EXT_ID = 'tw-uniphone-suite';", `
  const fullKit = (() => {
    ${lib}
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
    function project(stat) { return isFullPhone(stat) ? fullPhoneView(stat, notes()) : {}; }
    const rawRoots = new Set(['主角','角色','物品','事项','技能','地点','势力','据点','群组','世界档案','法则','当前场景','记事','手机补充','元信息','经历']);
    function rawPath(path) { return Array.isArray(path) && path.length > 0 && rawRoots.has(path[0]); }
    function rawWrite(root, path, value, remove = false) {
      const out = cloneJson(root);
      if (!Array.isArray(path) || !path.length) return remove ? out : cloneJson(value);
      let parent = out;
      for (let i = 0; i < path.length - 1; i++) {
        const key = path[i];
        if (!parent || typeof parent !== 'object') throw new Error('资料库变量路径无效');
        if (!Object.prototype.hasOwnProperty.call(parent, key) || parent[key] == null) {
          parent[key] = /^\\d+$/.test(key) ? [] : {};
        }
        parent = parent[key];
      }
      const last = path[path.length - 1];
      if (!parent || typeof parent !== 'object') throw new Error('资料库变量路径无效');
      if (remove) {
        if (Array.isArray(parent) && /^\\d+$/.test(last)) parent.splice(Number(last), 1);
        else delete parent[last];
      } else if (last === '-' && Array.isArray(parent)) {
        parent.push(cloneJson(value));
      } else {
        parent[last] = cloneJson(value);
      }
      return out;
    }
    async function save(hit, path, value, options) {
      if (!isFullPhone(hit?.data?.stat_data)) throw new Error('当前聊天没有手机联动变量');
      const data = cloneJson(hit.data);
      const store = archive();
      if (!store) throw new Error('资料库存档无法读取，已暂停写入');
      const view = project(data.stat_data);
      if (options?.before && JSON.stringify(options.before) !== JSON.stringify(view)) throw new Error('手机资料已变化，请刷新后重试');
      data.stat_data = rawPath(path)
        ? rawWrite(data.stat_data, path, value, !!options?.remove)
        : applyPhoneEdit(data.stat_data, path, value, { ...options, summaries: notes(store), store });
      const opts = {type:'message', message_id:hit.messageId ?? 'latest'};
      if (hit.mvu?.replaceMvuData) await hit.mvu.replaceMvuData(data, opts);
      else if (hit.th?.replaceVariables) await hit.th.replaceVariables(data, opts);
      else throw new Error('楼层变量接口未就绪');
      window.dispatchEvent(new CustomEvent('tw-var-tree-sync', {detail:{source:'host-vars', path:path.join('/'), ts:Date.now()}}));
      refreshMountedPhone();
      return true;
    }
    return { active, enabled, project, save };
  })();`);
  // 只让联动卡参加自动挂载，不把它们列成原版 UP 已注入卡。
  code = code.replace('if (!ch || !cardHasUniPhone(ch)) {', 'if (!ch || !(cardHasUniPhone(ch) || fullKit.enabled(ch))) {')
    .replace('&& cardHasUniPhone(nowCh)) {', '&& (cardHasUniPhone(nowCh) || fullKit.enabled(nowCh))) {');
  insert("setGlobal('__isphStatBridge', function () {", '      if (fullKit.active()) return fullKit.project(readLatestFloorStatData()?.stat);');
  insert('async set(pathArr, nextVal, meta) {', '        if (fullKit.active()) return fullKit.save(readLatestFloorStatData(), pathArr, nextVal, {before:meta?.before});');
  insert("setGlobal('__isphRemove', async function (pathStr) {", "      if (fullKit.active()) return fullKit.save(readLatestFloorStatData(), String(pathStr).split('/'), undefined, {remove:true});");
  insert('function readEditableRolesSnapshot() {', "      if (fullKit.active()) return {isFloorMvu:true, roles:fullKit.project(readLatestFloorStatData()?.stat).角色档案 || {}};");
  insert("setGlobal('__isphRenameCharacter', async function (oldName, newName) {", "      if (fullKit.active()) return fullKit.save(readLatestFloorStatData(), ['角色档案',oldName,'姓名'], newName, {renameFrom:oldName});");
  insert("setGlobal('__isphWorldbookRuleSync', function (compiled) {", '      if (fullKit.active()) return true;');
  insert("const key = String(payload.id || 'tw_uniphone_app_var_rules');", "      if (fullKit.active() && key === 'tw_uniphone_app_var_rules') return true;");
  insert('function getCurrentStat() {', "    if (fullKit.active()) return window.__isphStatBridge?.() || {};");
  insert('function isCurrentCardInstalled() {', '    if (fullKit.active()) return true;');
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
      return window.__isphVars.set([], clone(targetData), { before: clone(cur) }).then(function () { notifySync([], 'rollback'); });
    }
    return Promise.reject(new Error('宿主变量桥未就绪，未执行回滚'));
  }`;
  code = code.slice(0, start) + replacement + code.slice(end);
  writeFileSync(file, code, {flag: 'w'});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw new Error('用法：node shell/upfull-host.mjs UP源码目录 新建测试目录');
  const [src, dest] = process.argv.slice(2).map(p => resolve(p));
  const code = adaptUpHost(readFileSync(join(src, 'index.js'), 'utf8'));
  const meta = JSON.parse(readFileSync(join(src, 'payload/meta.json'), 'utf8'));
  if (meta.version !== '1.2.8' || meta.appCount !== 29 || meta.shellApiVersion !== 2) throw new Error('手机资源版本不符');
  mkdirSync(dest);
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
  manifest.display_name += '（资料库联动测试版）';
  manifest.auto_update = false;
  writeFileSync(join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag:'wx'});
  for (const file of ['agent-console.js','capability-contract.json','settings.html','style.css','README.md','payload']) {
    cpSync(join(src,file), join(dest,file), {recursive:true, force:false, errorOnExist:true});
  }
  patchCheatPayload(dest);
  writeFileSync(join(dest, 'index.js'), code, {flag:'wx'});
}
