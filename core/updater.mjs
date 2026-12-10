// MVU 变量库管理插件 · 更新检查（v0.4）
// 纯逻辑：问酒馆「这个扩展是不是最新」、让酒馆更新它、把结果整理成控制台要显示的话。
// 不直接碰酒馆：fetch、请求头、扩展文件夹名都由外壳传进来，所以可以离线测试。
//
// 依据：SillyTavern 1.18.0 源码（src/endpoints/extensions.js、public/scripts/extensions.js）。
//   POST /api/extensions/version { extensionName, global } → { currentBranchName, currentCommitHash, isUpToDate, remoteUrl }
//   POST /api/extensions/update  { extensionName, global } → { shortCommitHash, extensionPath, isUpToDate, remoteUrl }
//   （update 返回的 isUpToDate 是「更新前是否已是最新」；不是用 git 安装的扩展，version 返回空的提交号且 isUpToDate 为 true）
// 这和酒馆自带的扩展管理器用的是同一组接口，所以在管理器里手动更新效果相同。
// 只读了源码，未在真实酒馆中调用验证。

const str = v => (typeof v === 'string' ? v : '');

/** 比较两个版本号（如 0.4.0 和 0.10.1）：a 新返回 1，b 新返回 -1，一样返回 0。认不出的部分按 0 算。 */
export function compareVersions(a, b) {
  const parts = v => str(v).trim().replace(/^v/i, '').split(/[.\-+]/).map(x => (/^\d+$/.test(x) ? Number(x) : 0));
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 从脚本自己的地址认出扩展的文件夹名（外壳传 import.meta.url）。
 * 第三方扩展都在 /scripts/extensions/third-party/<文件夹名>/ 下；酒馆接口要的名字是 "/<文件夹名>"。
 */
export function extensionNameFromUrl(scriptUrl) {
  const m = /\/scripts\/extensions\/third-party\/([^/?#]+)\//.exec(str(scriptUrl));
  return m ? `/${decodeURIComponent(m[1])}` : '';
}

/** GitHub 仓库地址 → 仓库里某个文件的原始内容地址；不是 GitHub 的返回空 */
export function rawFileUrl(remoteUrl, branch, path = 'manifest.json') {
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(str(remoteUrl).trim());
  if (!m || !branch) return '';
  return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${encodeURIComponent(branch)}/${path}`;
}

async function post(fetchFn, url, headers, body) {
  const res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(text || `请求失败（${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * 建一个更新器。
 * @param fetchFn         浏览器的 fetch
 * @param getHeaders      返回酒馆的请求头（getContext().getRequestHeaders），里面有防伪造令牌
 * @param extensionName   "/<文件夹名>"，可用 extensionNameFromUrl 得到
 * @param global          扩展是不是装给所有用户的（装给所有用户的只有管理员能更新）
 * @param currentVersion  当前版本号（manifest.json 的 version）
 * @param fetchLatestVersion  是否去 GitHub 读最新的版本号（只为了显示「可更新到 x.y.z」；读不到不影响检查和更新）
 * @param manifestPath    manifest.json 在仓库里的位置
 */
export function createUpdater({ fetchFn, getHeaders = () => ({}), extensionName, global = false, currentVersion = '', fetchLatestVersion = true, manifestPath = 'manifest.json' } = {}) {
  if (typeof fetchFn !== 'function') throw new Error('缺少 fetch');
  if (!str(extensionName)) throw new Error('缺少扩展文件夹名');
  let once = null;
  const body = { extensionName, global };
  const cur = currentVersion || '未知';

  /** 检查一次。status：latest 已是最新 / available 有新版本 / unknown 没法判断（message 里写原因） */
  async function check() {
    const base = { ok: true, status: 'unknown', currentVersion, latestVersion: '', commit: '', branch: '', remoteUrl: '', message: '' };
    let data;
    try { data = await post(fetchFn, '/api/extensions/version', getHeaders(), body); }
    catch (e) { return { ...base, ok: false, httpStatus: Number(e && e.status) || 0, message: `检查更新失败：${e.message}。当前版本 ${cur}。` }; }
    const commit = str(data && data.currentCommitHash).slice(0, 7);
    const out = { ...base, commit, branch: str(data && data.currentBranchName), remoteUrl: str(data && data.remoteUrl) };
    if (!commit) return { ...out, message: `当前版本 ${cur}。这个插件不是用酒馆的「安装扩展」装的，没法自动检查和更新，请手动下载新版本。` };
    if (data.isUpToDate !== false) return { ...out, status: 'latest', message: `当前版本 ${cur}（${commit}），已经是最新。` };
    if (fetchLatestVersion) {
      const url = rawFileUrl(out.remoteUrl, out.branch, manifestPath);
      if (url) {
        try {
          const res = await fetchFn(url, { cache: 'no-store' });
          if (res.ok) out.latestVersion = str((await res.json()).version);
        } catch { /* 读不到最新版本号不要紧 */ }
      }
    }
    const to = out.latestVersion && compareVersions(out.latestVersion, currentVersion) > 0 ? `新版本 ${out.latestVersion} ` : '新版本';
    return { ...out, status: 'available', message: `有${to}可以更新（当前 ${cur}，${commit}）。可以点这里的「更新」，也可以在酒馆的扩展管理器里更新。` };
  }

  return {
    check,
    /** 打开页面／激活插件时调用：同一次页面加载只真正检查一次，之后都返回同一个结果 */
    checkOnce() { return once || (once = check()); },
    /** 用户点「重新检查」时调用 */
    recheck() { once = check(); return once; },
    /** 让酒馆更新这个扩展。更新后要刷新页面才生效。 */
    async update() {
      let data;
      try { data = await post(fetchFn, '/api/extensions/update', getHeaders(), body); }
      catch (e) {
        const why = e.status === 403 ? '这个插件是装给所有用户的，只有管理员能更新' : e.message;
        return { ok: false, updated: false, commit: '', message: `更新失败：${why}。也可以在酒馆的扩展管理器里试一次。` };
      }
      once = null;
      const commit = str(data && data.shortCommitHash);
      if (data && data.isUpToDate) return { ok: true, updated: false, commit, message: `已经是最新（${commit}），没有需要更新的内容。` };
      return { ok: true, updated: true, commit, message: `已更新到 ${commit}。刷新页面后生效，新的版本号刷新后显示。` };
    },
  };
}

/**
 * 不知道扩展装给了谁时用这个：参数和 createUpdater 一样（不用给 global）。
 * 扩展可能装给当前用户，也可能装给所有用户，酒馆没有把这一点放进公开接口，所以先问「当前用户」、问不通再问「所有用户」。
 * 酒馆正常回答了（ok）才记住是哪一边；两边都没问通（比如那一刻联网失败）就不记，下次检查（含「重新检查」）重新判断。
 * 以前是不管问没问通都记住，联网失败一次以后「重新检查」就一直走错的那一边（12-10 实机发现）。
 */
export function createAutoUpdater(options = {}) {
  const make = global => createUpdater({ ...options, global });
  make(false); // 参数不对时在这里就报错，和 createUpdater 一样
  let picked = null;
  let pickedGlobal = null;
  let once = null;

  async function pick() {
    const tries = [];
    for (const global of [false, true]) {
      const u = make(global);
      const r = await u.checkOnce();
      if (r.ok) { picked = u; pickedGlobal = global; return { ...r, global }; }
      tries.push({ r, global });
    }
    // 两边都没问通：「当前用户」那边是 404（目录不存在）说明不装在那儿，报「所有用户」那边的错才有用
    const t = tries[0].r.httpStatus === 404 ? tries[1] : tries[0];
    return { ...t.r, global: t.global };
  }

  return {
    /** 打开页面／激活插件时调用：同一次页面加载只真正检查一次 */
    checkOnce() { return once || (once = picked ? picked.checkOnce() : pick()); },
    /** 用户点「重新检查」时调用；还没确定是哪一边时两边重新问 */
    recheck() { once = picked ? picked.recheck() : pick(); return once; },
    /** 确定了是哪一边才能更新（有新版本的提示只会在确定以后出现） */
    async update() {
      if (!picked) return { ok: false, updated: false, commit: '', message: '还没问到这个插件装在哪里，先点「重新检查」；也可以在酒馆的扩展管理器里更新。' };
      return picked.update();
    },
    /** 已经确定的是哪一边：true 所有用户 / false 当前用户 / null 还没确定 */
    resolved() { return pickedGlobal; },
  };
}
