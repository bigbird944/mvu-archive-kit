// 酒馆助手角色脚本。只替换本轮变量更新提示里的标记，无需按钮、定时器或额外模型。
// 按本卡写入区修改下表。每个集合列全要检查的字段，嵌套字段可写成「住处.城市」。
(() => {
  const fields = {
    人物: ['姓名', '身份', '擅长', '经历', '好感度', '在场'],
    '记事.未了结': ['名称', '起因', '进度', '关键点', '关键对象', '活跃'],
  };
  // 缺键始终提示。可按字段允许 'emptyArray'、'emptyObject'、'null'、'blankString'。
  // 持有物等易变化的字段默认保留提醒。只有四件套约定未了结无关联编号时填 []。
  const allowEmpty = { '记事.未了结': { 关键对象: ['emptyArray'] } };

  const marker = '写入区待核对项【MVK_补漏清单】';
  const block = new RegExp('(<mvukit_missing_fields>\\s*)' + marker + '(\\s*</mvukit_missing_fields>)', 'g');
  const unavailable = '未检查，请按正文和规则核对，继续提交其他有效更新。';
  function render() {
    try {
      // 酒馆助手的角色脚本在独立窗口内运行，资料库读取口挂在酒馆主页面。
      const api = window.parent.MvuArchive;
      const report = api?.checkEmptyFields?.({fields, allowEmpty});
      if (report?.status !== 'ok') return unavailable;
      const rows = report.objects.map(({path,uid,missing,empty}) =>
        [path,uid,missing,empty]);
      // 版块标签由世界书提供。保留 JSON 原值，避免编号中的 & 被当作 XML 实体。
      return api.mirrorText({已查对象数: report.totalObjects, 缺项: rows, 未检查项: report.warnings})
        .replaceAll('&', '\\u0026');
    } catch { return unavailable; }
  }

  function expand(data, dryRun) {
    if (!data || dryRun || data.dryRun) return;
    let result;
    const replace = text => text.includes('[补漏]') && text.includes('已有资料核对')
      ? text.replace(block, (_,open,close) => open + (result ??= render()) + close) : text;
    try {
      const messages = data.chat ?? data.prompt;
      if (typeof data.prompt === 'string' && data.prompt.includes(marker)) data.prompt = replace(data.prompt);
      if (!Array.isArray(messages)) return;
      for (const message of messages) {
        if (typeof message?.content === 'string' && message.content.includes(marker)) {
          message.content = replace(message.content);
        } else if (Array.isArray(message?.content)) {
          for (const part of message.content) {
            if (part?.type === 'text' && typeof part.text === 'string' && part.text.includes(marker))
              part.text = replace(part.text);
          }
        }
      }
    } catch { console.warn('资料库补漏未展开，保留原更新流程。'); }
  }

  // eventOn 的监听随脚本卸载。不同请求路径可能经过多个事件，标记替换后不会重复追加。
  for (const event of [tavern_events.CHAT_COMPLETION_PROMPT_READY,
    tavern_events.GENERATE_AFTER_COMBINE_PROMPTS, tavern_events.GENERATE_AFTER_DATA]) {
    if (event) eventOn(event, expand);
  }
})();
