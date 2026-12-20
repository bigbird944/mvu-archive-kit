// MVU 变量库管理插件 · 变量更新块写坏了自动补写（规格书 §9.24 第一条）的外壳部分
// 判断、取块、替换都在 core/repair.mjs；这里管时机和步骤：查最后一层 → 让正文模型后台补写 → 换掉写坏的那段 → 让 MVU 按新的更新块更新这一层。
// 不直接碰酒馆：聊天、模型、写消息、MVU 都由外面传进来（host），所以可以离线测试。
//
// 依据（只读了 MVU 源码，提交见规格书 §9.24）：
//   - 「随 AI 输出」时，MVU 在 MESSAGE_RECEIVED 里取这一层之前最近一层的变量，解析这一层的文字，写回这一层的变量，
//     并在消息末尾补上 <StatusPlaceHolderImpl/>（状态栏的占位）。更新块写坏时它照样走完这一步，只是变量没变。
//   - window.Mvu.parseMessage(文字, 旧变量) 走的是同一个解析（会发「指令解析完」「变量更新结束」事件，插件的存档照常做）；
//     window.Mvu.replaceMvuData(变量, { type: 'message', message_id }) 写回那一层。
//   - 「额外模型解析」的重试（MVU 面板的「重试额外模型解析」）没有 MVU 自己的公开接口；v0.9 第 13 条（§9.31）改成像点按钮一样触发它：
//     那是酒馆助手的脚本按钮，点按钮就是发事件「脚本编号_按钮名的散列」（酒馆助手 getButtonEvent），MVU 不管按钮显不显示都在听。
//     外壳找带这个按钮的脚本、发这个事件（host.retryExtra）；找不到才提醒用户去点。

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
 *   generate(prompt, opts?): Promise<string> 用正文模型发一次后台请求（会走拦截器，按隐藏楼层设置截；opts.upTo = 聊天只发到第几层）
 *   applyVariables(id, text): Promise<boolean> 用这一层之前最近一层的变量重新解析 text，写回这一层；成功返回 true
 *   writeMessage(id, text): Promise<void>    改这一层的文字（当前 swipe）、重画、存盘
 *   retryExtra?(): Promise<{ok, reason?}>    额外模型的卡：触发 MVU 的「重试额外模型解析」（第 13 条）
 *   planReplay(id): { ok, reason?, from?, steps?, prevStat? }  补中间楼层：能不能重演到最后一层，起点的变量
 *   replayFrom(id, text, plan): Promise<{ok, reason?, last?, summaries?}>  补中间楼层：执行补好的更新块、重演到最后一层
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
    // 额外模型失败时正文可能根本没有更新块。只允许用户主动确认重试，不触发自动补写。
    const missingExtra = manual && confirm && !info.armed && id > 0 && text.trim() && host.updateMode() === '额外模型解析';
    if (!info.broken && !missingExtra) {
      if (!manual) return null;
      return finish(id, 'fine', 'info', info.armed ? `第 ${id} 层的变量更新块是完整的，不用补写。` : `第 ${id} 层的回复里没有变量更新块（思维链里的不算）。`);
    }
    const chatId = host.getChatId();
    const swipe = msg.swipe_id ?? 0;
    const key = JSON.stringify([chatId, id, swipe, text]);
    if (!manual && seen.has(key)) return null;
    seen.add(key);
    const lack = lackOf(info.missing);
    const head = missingExtra ? `第 ${id} 层没有变量更新块。` : `第 ${id} 层的变量更新块没写完（缺 ${lack}），MVU 没有执行，这一轮的变量和摘要都没更新。`;
    if (!manual && !config.repair.enabled) {
      return finish(id, 'reminded', 'warning', `${head}可以重新生成这一层；或者在控制台打开「自动补写」、点「补写最后一层」，让模型只补写更新块（会多调用一次模型）。`);
    }
    if (!host.hasMvu()) return finish(id, 'no-mvu', 'warning', `${head}页面里没找到 MVU，没法补写，请重新生成这一层。`);
    if (host.updateMode() === '额外模型解析') {
      // 第 13 条（v0.9）：像点 MVU 面板的「重试额外模型解析」一样触发它（酒馆助手脚本按钮的事件，§9.31）；找不到按钮才提醒去点
      if (typeof host.retryExtra !== 'function') return finish(id, 'extra-model', 'warning', `${head}这张卡用额外模型更新变量，请在 MVU 的面板里点「重试额外模型解析」。`);
      if (busy) return manual ? finish(id, 'busy', 'info', '正在补写，请等这一次做完。') : null;
      busy = true;
      try {
        if (confirm && !(await confirm())) return finish(id, 'cancelled', 'info', '');
        const current = host.getChat();
        if (host.getChatId() !== chatId || current?.length !== id + 1 || current[id] !== msg ||
            msg.mes !== text || (msg.swipe_id ?? 0) !== swipe || host.updateMode() !== '额外模型解析') {
          return finish(id, 'changed', 'warning', '确认期间聊天、回复或解析方式发生变化，未重试。');
        }
        const r = await host.retryExtra();
        if (!r || !r.ok) return finish(id, 'extra-model', 'warning', `${head}这张卡用额外模型更新变量，插件没能替你触发重试（${r && r.reason ? r.reason : '没找到 MVU 的按钮'}），请在 MVU 的面板里点「重试额外模型解析」。`);
        return finish(id, 'extra-retry', 'info', `${head}这张卡用额外模型更新变量，已经让 MVU 重试额外模型解析（会再调用一次额外模型；结果 MVU 自己会弹出来）。`);
      } catch (e) {
        return finish(id, 'error', 'error', `触发 MVU 重试额外模型解析时出错：${e && e.message ? e.message : e}。请在 MVU 的面板里点「重试额外模型解析」。`);
      } finally {
        busy = false;
      }
    }
    if (busy) return manual ? finish(id, 'busy', 'info', '正在补写，请等这一次做完。') : null;
    busy = true;
    try {
      const mode = host.updateMode();
      // 等待确认和模型期间，正文相同也可能已经换了候选或改了变量。
      const history=host.getChat();
      let start=id-1;
      while(start>0&&!history[start].variables?.[history[start].swipe_id??0]?.stat_data)start--;
      start=Math.max(start,0);
      const baseline = history.slice(start,id+1).map(row=>{
        const slot=row.swipe_id??0, info=row.swipe_info?.[slot];
        const state=()=>JSON.stringify([row.mes,row.send_date,row.swipe_id??0,
          info?.extra?.mvk_archive_id, row.variables?.[slot]]);
        const original=state();
        return current=>current===row && row.swipe_info?.[slot]===info && state()===original;
      });
      const unchanged=()=>host.getChatId()===chatId && host.getChat()?.length===id+1 &&
        baseline.every((ok,i)=>ok(host.getChat()[start+i]));
      if (confirm && !(await confirm())) return finish(id, 'cancelled', 'info', '');
      const current = host.getChat();
      if (host.getChatId() !== chatId || current?.length !== id + 1 || current[id] !== msg ||
          msg.mes !== text || (msg.swipe_id ?? 0) !== swipe || !unchanged() || host.updateMode() !== mode || !host.getConfig() || !host.hasMvu())
        return finish(id, 'changed', 'warning', '确认期间聊天、候选或解析方式发生变化，未发起补写。');
      host.notify('info', `第 ${id} 层的变量更新块没写完（缺 ${lack}），正在让模型补写…`);
      const reply = await host.generate(repairPrompt(info.missing));
      const block = extractBlock(reply, tags);
      if (!block) return finish(id, 'bad-reply', 'error', `第 ${id} 层补写失败：模型没有给出完整的变量更新块，原文没动。可以再点一次「补写最后一层」，或者重新生成这一层。`);
      // 等模型的这段时间里聊天可能变了（换了聊天、删了楼、换了 swipe、又生成了一层、用户改了这一层）：变了就不用
      const now = host.getChat();
      if (!unchanged() || host.getChatId() !== chatId || now.length - 1 !== id || now[id] !== msg || host.updateMode() !== mode || msg.mes !== text || (msg.swipe_id ?? 0) !== swipe) {
        return finish(id, 'changed', 'warning', `第 ${id} 层补写期间聊天变了，这次补写的结果没有用上。`);
      }
      const fixed = patchText(text, info.start, block);
      const applied = await host.applyVariables(id, fixed, unchanged);
      if (applied?.rejected) {
        return finish(id, 'review-rejected', 'warning', `第 ${id} 层的变量更新被审核拒绝，原文没有改动。${applied.reason || ''}`);
      }
      if (applied?.unverified || host.getChatId() !== chatId || host.getChat()[id] !== msg ||
          msg.mes !== text || (msg.swipe_id ?? 0) !== swipe) {
        return finish(id, 'changed', 'warning', '补写后未能核实原楼，未改正文。请核对原聊天变量，勿重复补写。');
      }
      if (!applied) return finish(id, 'apply-failed', 'error', `第 ${id} 层补写出了更新块，但 MVU 没能更新变量，原文没动。可以重新生成这一层。`);
      await host.writeMessage(id, fixed);
      if (applied.pending) return finish(id,'pending','warning','变量已更新，归档待核对，勿重复补写。');
      return finish(id, 'repaired', 'success', `第 ${id} 层的变量更新块已补写，本页已更新，保存待核实。`);
    } catch (e) {
      return finish(id, 'error', 'error', `第 ${id} 层补写失败：${e && e.message ? e.message : e}。原文没动的话可以重新生成这一层。`);
    } finally {
      busy = false;
    }
  }

  /** 聊天里变量更新块没写完的回复（开场白不算），给控制台列出来：[{ floor, missing }] */
  function scan() {
    const config = host.getConfig();
    const chat = host.getChat();
    if (!config || !Array.isArray(chat)) return [];
    const out = [];
    for (let i = 1; i < chat.length; i++) {
      const m = chat[i];
      if (!m || m.is_user || m.is_system) continue;
      const info = inspectUpdate(typeof m.mes === 'string' ? m.mes : '', config.repair.thinkTags);
      if (info.broken) out.push({ floor: i, missing: info.missing });
    }
    return out;
  }

  /**
   * 补写中间楼层（v0.9 第 13 条，§9.31；驾驶员 12-13 定：修文字 + 重演到最后一层）。
   * 请求里的聊天截到第 id 层为止（模型看不到后面的剧情），附上第 id 层之前的变量；补好后让 MVU 在那份变量上执行，
   * 再把之后每一层的变化叠上去，写进最后一层（中间各层的变量、存档不改写）。起点的变量被清理了没法重演时，问用户要不要只修文字。
   * 最后一层交给 check（和「补写最后一层」一样）。
   * @param confirm(info) 真要调模型之前问用户；info = { floor, missing, replay: bool, reason }，返回 false 就不补
   */
  async function repairFloor(id, { confirm = null } = {}) {
    const chat = host.getChat();
    if (Array.isArray(chat) && id === chat.length - 1) return check({ manual: true, confirm: confirm ? () => confirm({ floor: id, last: true }) : null });
    const config = host.getConfig();
    if (!config) return finish(id, 'off', 'info', '这张卡的自动存档关着，补写不可用。');
    const msg = Array.isArray(chat) ? chat[id] : null;
    if (!msg || msg.is_user || msg.is_system || id < 1) return finish(id, 'not-reply', 'info', `第 ${id} 层不是角色的回复，没有可补写的。`);
    const text = typeof msg.mes === 'string' ? msg.mes : '';
    const info = inspectUpdate(text, config.repair.thinkTags);
    if (!info.broken) return finish(id, 'fine', 'info', `第 ${id} 层的变量更新块是完整的，不用补写。`);
    if (!host.hasMvu()) return finish(id, 'no-mvu', 'warning', '页面里没找到 MVU，没法补写。');
    if (host.updateMode() === '额外模型解析') return finish(id, 'extra-model', 'warning', `这张卡用额外模型更新变量，中间楼层没法补写（MVU 的「重试额外模型解析」只管最后一层）。第 ${id} 层正文里的更新块不影响变量。`);
    if (busy) return finish(id, 'busy', 'info', '正在补写，请等这一次做完。');
    busy = true;
    try {
      const plan = host.planReplay(id);
      const planKey = JSON.stringify(plan), mode = host.updateMode();
      const chatId = host.getChatId();
      const swipe = msg.swipe_id ?? 0;
      const length = chat.length;
      if (confirm && !(await confirm({ floor: id, missing: info.missing, replay: !!plan.ok, reason: plan.reason || '' }))) return finish(id, 'cancelled', 'info', '');
      const current = host.getChat();
      if (host.getChatId() !== chatId || current?.length !== length || current[id] !== msg ||
          msg.mes !== text || (msg.swipe_id ?? 0) !== swipe || host.updateMode() !== mode ||
          !host.getConfig() || !host.hasMvu() || JSON.stringify(host.planReplay(id)) !== planKey)
        return finish(id, 'changed', 'warning', '确认期间聊天、候选或重演计划发生变化，未发起补写。');
      host.notify('info', `正在让模型补写第 ${id} 层的变量更新块…`);
      const reply = await host.generate(repairPrompt(info.missing, { floor: id, stat: plan.prevStat || {} }), { upTo: id });
      const block = extractBlock(reply, config.repair.thinkTags);
      if (!block) return finish(id, 'bad-reply', 'error', `第 ${id} 层补写失败：模型没有给出完整的变量更新块，原文没动。可以再试一次。`);
      const now = host.getChat();
      if (host.getChatId() !== chatId || now.length !== length || now[id] !== msg || host.updateMode() !== mode || JSON.stringify(host.planReplay(id)) !== planKey || msg.mes !== text || (msg.swipe_id ?? 0) !== swipe) {
        return finish(id, 'changed', 'warning', `第 ${id} 层补写期间聊天变了，这次补写的结果没有用上。`);
      }
      const fixed = patchText(text, info.start, block);
      if (!plan.ok) {
        await host.writeMessage(id, fixed);
        return finish(id, 'repaired-text', 'success', `第 ${id} 层的变量更新块已经补写好（只修了文字：${plan.reason}；变量和存档没动）。`);
      }
      const r = await host.replayFrom(id, fixed, plan);
      if (!r || !r.ok) return finish(id, 'apply-failed', 'error', `第 ${id} 层补写出了更新块，但没能重演到最后一层（${r && r.reason ? r.reason : 'MVU 没能执行'}），原文和变量都没动。`);
      const afterReplay = host.getChat();
      if (host.getChatId() !== chatId || afterReplay.length !== length || afterReplay[id] !== msg ||
          msg.mes !== text || (msg.swipe_id ?? 0) !== swipe) {
        return finish(id, 'changed', 'warning', '补写重演后聊天变了，这次补写的正文没有写入。请先核对变量和聊天，再决定是否重试。');
      }
      try {
        await host.writeMessage(id, fixed);
      } catch (e) {
        // 变量已经重演进最后一层了：不能再说「原文没动」，要讲清楚是文字没存上
        return finish(id, 'text-failed', 'warning', `第 ${id} 层补上的变化已经重演到最后一层（第 ${r.last} 层），但这一层的文字没能改好（${e && e.message ? e.message : e}）。变量是对的；这一层正文里的更新块还是坏的，列表里会继续列出来，不要再点补写（会重复算一遍），可以手动编辑这一层补上结尾。`);
      }
      const sum = r.summaries ? `，补进 ${r.summaries} 条摘要` : '';
      return finish(id, 'repaired-mid', 'success', `第 ${id} 层的变量更新块已经补写好，变量重演到了最后一层（第 ${r.last} 层）${sum}；中间各层的变量和存档没改写。`);
    } catch (e) {
      return finish(id, 'error', 'error', `第 ${id} 层补写失败：${e && e.message ? e.message : e}。`);
    } finally {
      busy = false;
    }
  }

  return {
    check,
    scan,
    repairFloor,
    isBusy: () => busy,
    status: () => (last ? { ...last } : null),
    /** 换聊天时清掉记录 */
    reset() { seen.clear(); last = null; },
  };
}
