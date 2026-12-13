// MVU 变量库管理插件 · 模型接口（v0.5 第 5 步 5d，插件规格书 §9.28.11 第 1 条、§7）
// 插件自己调用模型的几处（单独写大总结、调用模型的模板化、校正、写适配配置）都走这里，用同一个接口。
// 三种来源：
//   current —— 酒馆当前连着的模型（generateRaw，不带聊天记录、不生成楼层）；没选别的时用它
//   profile —— 酒馆里保存的连接配置（Connection Profiles；1.19.1 public/scripts/extensions/shared.js 的 ConnectionManagerRequestService）
//   custom  —— 自己填接口地址、模型、密钥（OpenAI 兼容格式，浏览器直接发请求）
// 密钥只存在这个浏览器的 localStorage（KEY_STORAGE），不进扩展设置、角色卡、仓库、导出和日志；报错里出现密钥时换成 ***。
import { callChatCompletion } from '../core/assistant.mjs';

export const KEY_STORAGE = 'mvk_model_api_key';
export const MODES = Object.freeze({ current: '酒馆当前连着的模型', profile: '酒馆里保存的连接配置', custom: '自己填写' });
// 默认是「酒馆里保存的连接配置」（驾驶员 12-11 定，规格书 §9.28.11 第 1 条）；还没选具体哪个配置时先用酒馆当前连着的模型。
const DEFAULTS = Object.freeze({ mode: 'profile', profileId: '', url: '', model: '', maxTokens: 4096 });

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** 扩展设置里存的那一份（不含密钥）整理成完整的样子；坏的值换成默认 */
export function normalizeModelSettings(raw) {
  const s = isObj(raw) ? raw : {};
  return {
    mode: Object.hasOwn(MODES, s.mode) ? s.mode : DEFAULTS.mode,
    profileId: typeof s.profileId === 'string' ? s.profileId : '',
    url: typeof s.url === 'string' ? s.url.trim() : '',
    model: typeof s.model === 'string' ? s.model.trim() : '',
    maxTokens: Number.isInteger(s.maxTokens) && s.maxTokens >= 16 ? s.maxTokens : DEFAULTS.maxTokens,
  };
}

/** 要存进扩展设置的样子：一定不带密钥（哪怕调用方误传了） */
export function storableModelSettings(s) {
  const n = normalizeModelSettings(s);
  return { mode: n.mode, profileId: n.profileId, url: n.url, model: n.model, maxTokens: n.maxTokens };
}

const scrubber = key => s => (key ? String(s).split(key).join('***') : String(s));

/**
 * @param deps {
 *   ctx(): SillyTavern.getContext() 的结果
 *   getSettings(): 扩展设置里的那一份（normalizeModelSettings 之前的）
 *   storage: 有 getItem/setItem/removeItem 的对象（浏览器里是 localStorage）
 *   fetchImpl?: 自己填写时发请求用；测试时换掉
 * }
 */
export function createModelCaller(deps) {
  const settings = () => normalizeModelSettings(deps.getSettings());
  const readKey = () => { try { return String(deps.storage && deps.storage.getItem(KEY_STORAGE) || ''); } catch { return ''; } };
  const profilesAvailable = () => {
    const c = deps.ctx();
    const svc = c && c.ConnectionManagerRequestService;
    if (!svc || typeof svc.getSupportedProfiles !== 'function') return { ok: false, reason: '这一版酒馆没有连接配置的接口', list: [] };
    try { return { ok: true, list: svc.getSupportedProfiles().map(p => ({ id: p.id, name: p.name || p.id, api: p.api || '', model: p.model || '' })) }; } catch (e) {
      return { ok: false, reason: e && e.message ? e.message : String(e), list: [] }; // 连接配置扩展被停用时会抛错
    }
  };

  return {
    settings,
    profiles: profilesAvailable,
    hasKey: () => !!readKey(),
    setKey(key) {
      try {
        if (key) deps.storage.setItem(KEY_STORAGE, String(key)); else deps.storage.removeItem(KEY_STORAGE);
        return true;
      } catch { return false; }
    },
    /** 一句话说现在用的是哪个（给界面和日志）；不含密钥 */
    describe() {
      const s = settings();
      if (s.mode === 'profile') {
        if (!s.profileId) return '酒馆当前连着的模型（连接配置还没选，选好之前先用它）';
        const p = profilesAvailable().list.find(x => x.id === s.profileId);
        return p ? `连接配置「${p.name}」${p.model ? `（${p.model}）` : ''}` : '连接配置（选的那个找不到了，请重新选）';
      }
      if (s.mode === 'custom') return `自己填写：${s.model || '（没填模型）'} @ ${s.url || '（没填地址）'}`;
      return '酒馆当前连着的模型';
    },
    /**
     * 发一次请求，返回模型回复的文字。不带聊天记录。
     * @param {{ system: string, prompt: string, signal?: AbortSignal }} ask
     */
    async call({ system = '', prompt = '', signal } = {}) {
      const s = settings();
      const c = deps.ctx();
      const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
      if (s.mode === 'profile' && s.profileId) {
        const svc = c && c.ConnectionManagerRequestService;
        if (!svc || typeof svc.sendRequest !== 'function') throw new Error('这一版酒馆没有连接配置的接口，请在「模型接口」里换一种');
        let r;
        try { r = await svc.sendRequest(s.profileId, messages, s.maxTokens, { stream: false, signal: signal || null, extractData: true, includePreset: true, includeInstruct: true }); } catch (e) {
          const cause = e && e.cause && e.cause.message ? `：${e.cause.message}` : '';
          throw new Error(`连接配置的请求没成功（${e && e.message ? e.message : e}${cause}）`);
        }
        const text = typeof r === 'string' ? r : r && typeof r.content === 'string' ? r.content : '';
        if (!text) throw new Error('连接配置的请求没有返回内容');
        return text;
      }
      if (s.mode === 'custom') {
        const key = readKey();
        try {
          return await callChatCompletion({ baseUrl: s.url, apiKey: key, model: s.model, messages, maxTokens: s.maxTokens, fetchImpl: deps.fetchImpl, signal });
        } catch (e) {
          const msg = scrubber(key)(e && e.message ? e.message : e);
          // 浏览器直接发请求，接口不允许跨域时只会报「连不上」：提示换连接配置（酒馆在服务器上转发，没有这个限制）
          throw new Error(/无法连接/.test(msg) ? `${msg}。如果地址没错，多半是这个接口不允许网页直接访问（跨域），可以在酒馆里存一个连接配置，再在这里选它` : msg);
        }
      }
      if (!c || typeof c.generateRaw !== 'function') throw new Error('这一版酒馆没有 generateRaw');
      return String(await c.generateRaw({ systemPrompt: system, prompt }) || '');
    },
  };
}
