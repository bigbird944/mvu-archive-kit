// MVU 变量库管理插件 · 变量更新块写坏了自动补写（规格书 §9.24 第一条）的外壳部分
// 判断、取块、替换都在 core/repair.mjs；这里管时机和步骤：查最后一层 → 让正文模型后台补写 → 换掉写坏的那段 → 让 MVU 按新的更新块更新这一层。
// 不直接碰酒馆：聊天、模型、写消息、MVU 都由外面传进来（host），所以可以离线测试。
//
// 依据（只读了 MVU 源码，提交见规格书 §9.24）：
//   - 「随 AI 输出」时，MVU 在 MESSAGE_RECEIVED 里取这一层之前最近一层的变量，解析这一层的文字，写回这一层的变量，
//     并在消息末尾补上 <StatusPlaceHolderImpl/>（状态栏的占位）。更新块写坏时它照样走完这一步，只是变量没变。
//   - window.Mvu.parseMessage(文字, 旧变量) 走的是同一个解析（会发「指令解析完」「变量更新结束」事件，插件的存档照常做）；
//     window.Mvu.replaceMvuData(变量, { type: 'message', message_id }) 写回那一层。
//   - 「额外模型解析」的重试（MVU 面板的「重试额外模型解析」）没有公开接口，所以那种更新方式只提醒用户去点。

import { inspectUpdate, extractBlock, replaceBlock, repairPrompt } from '../core/repair.mjs';

/** MVU 在消息末尾补的状态栏占位：替换时一起换掉了的话要补回来 */
export const PLACEHOLDER = '<StatusPlaceHolderImpl/>';

const lackOf = missing => missing.map(t => `</${t}>`).join('、');

/**
 * 补完的文字：start 起换成新的更新块；原来那段里有状态栏占位的，补回到最后。
 */
export function patchText(text, start, block) {
  let out = replaceBlock(text, start, block);
  if (String(text).slice(start).includes(PLACEHOLDER) && !out.includes(PLACEHOLDER)) out += `\n\n${PLACEHOLDER}`;
  return out;
}

/**
 * @param host {
 *   getConfig(): object|null     生效的适配配置；null = 自动存档关着
 *   getChat(): object[]          聊天（酒馆的那个数组）
 *   getChatId(): string
 *   hasMvu(): boolean            页面里有 window.Mvu
 *   updateMode(): string         MVU 的更新方式：'随AI输出' / '额外模型解析' / 其他
 *   generate(prompt): Promise<string>        用正文模型发一次后台请求（会走拦截器，按隐藏楼层设置截）
 *   applyVariables(id, text): Promise<boolean> 用这一层之前最近一层的变量重新解析 text，写回这一层；成功返回 true
 *   writeMessage(id, text): Promise<void>    改这一层的文字（当前 swipe）、重画、存盘
 *   notify(level, message): void            弹提示（info / success / warning / error）
 *   log(level, message, error?): void
 * }
 */
export function createRepairer(host) {
  let busy = false;
  const seen = new Set(); // 自动检查时已经处理过的（同一层、同一个 swipe、同样的文字只提醒或补写一次）
  let last = null; // 最近一次的结果，给控制台看：{ floor, result, message }

  const finish = (floor, result, level, message) => {
    last = { floor, result, message };
    if (message) host.notify(level, message);
    host.log(level === 'error' ? 'error' : 'info', `补写：第 ${floor} 层 ${result}${message ? `：${message}` : ''}`);
    return { floor, result, message };
  };

  /**
   * 检查最后一层回复；写坏了就补写（自动补写关着时只提醒）。
   * @param manual   用户点了「补写最后一层」：关着也补这一次；没问题也告诉用户
   * @param confirm  可选。真要调模型之前问一下用户（返回 false 就不补）
   */
  async function check({ manual = false, confirm = null } = {}) {
    const config = host.getConfig();
    if (!config) return manual ? finish(-1, 'off', 'info', '这张卡的自动存档关着，补写不可用。') : null;
    const tags = config.repair.thinkTags;
    const chat = host.getChat();
    const id = Array.isArray(chat) ? chat.length - 1 : -1;
    const msg = id >= 0 ? chat[id] : null;
    if (!msg || msg.is_user || msg.is_system) return manual ? finish(id, 'not-reply', 'info', '最后一层不是角色的回复，没有可补写的。') : null;
    const text = typeof msg.mes === 'string' ? msg.mes : '';
    const info = inspectUpdate(text, tags);
    if (!info.broken) {
      if (!manual) return null;
      return finish(id, 'fine', 'info', info.armed ? `第 ${id} 层的变量更新块是完整的，不用补写。` : `第 ${id} 层的回复里没有变量更新块（思维链里的不算）。`);
    }
    const chatId = host.getChatId();
    const swipe = msg.swipe_id ?? 0;
    const key = JSON.stringify([chatId, id, swipe, text]);
    if (!manual && seen.has(key)) return null;
    seen.add(key);
    const lack = lackOf(info.missing);
    const head = `第 ${id} 层的变量更新块没写完（缺 ${lack}），MVU 没有执行，这一轮的变量和摘要都没更新。`;
    if (!manual && !config.repair.enabled) {
      return finish(id, 'reminded', 'warning', `${head}可以重新生成这一层；或者在控制台打开「自动补写」、点「补写最后一层」，让模型只补写更新块（会多调用一次模型）。`);
    }
    if (!host.hasMvu()) return finish(id, 'no-mvu', 'warning', `${head}页面里没找到 MVU，没法补写，请重新生成这一层。`);
    if (host.updateMode() === '额外模型解析') {
      return finish(id, 'extra-model', 'warning', `${head}这张卡用额外模型更新变量，请在 MVU 的面板里点「重试额外模型解析」。`);
    }
    if (busy) return manual ? finish(id, 'busy', 'info', '正在补写，请等这一次做完。') : null;
    busy = true;
    try {
      if (confirm && !(await confirm())) return finish(id, 'cancelled', 'info', '');
      host.notify('info', `第 ${id} 层的变量更新块没写完（缺 ${lack}），正在让模型补写…`);
      const reply = await host.generate(repairPrompt(info.missing));
      const block = extractBlock(reply, tags);
      if (!block) return finish(id, 'bad-reply', 'error', `第 ${id} 层补写失败：模型没有给出完整的变量更新块，原文没动。可以再点一次「补写最后一层」，或者重新生成这一层。`);
      // 等模型的这段时间里聊天可能变了（换了聊天、删了楼、换了 swipe、又生成了一层、用户改了这一层）：变了就不用
      const now = host.getChat();
      if (host.getChatId() !== chatId || now.length - 1 !== id || now[id] !== msg || msg.mes !== text || (msg.swipe_id ?? 0) !== swipe) {
        return finish(id, 'changed', 'warning', `第 ${id} 层补写期间聊天变了，这次补写的结果没有用上。`);
      }
      const fixed = patchText(text, info.start, block);
      const applied = await host.applyVariables(id, fixed);
      if (!applied) return finish(id, 'apply-failed', 'error', `第 ${id} 层补写出了更新块，但 MVU 没能更新变量，原文没动。可以重新生成这一层。`);
      await host.writeMessage(id, fixed);
      return finish(id, 'repaired', 'success', `第 ${id} 层的变量更新块已经补写好，变量和摘要都更新了。`);
    } catch (e) {
      return finish(id, 'error', 'error', `第 ${id} 层补写失败：${e && e.message ? e.message : e}。原文没动的话可以重新生成这一层。`);
    } finally {
      busy = false;
    }
  }

  return {
    check,
    isBusy: () => busy,
    status: () => (last ? { ...last } : null),
    /** 换聊天时清掉记录 */
    reset() { seen.clear(); last = null; },
  };
}
