import { isFullPhone, phoneDisplay } from '../core/upfull.mjs';

const sections = [
  ['skills', '技能', 'book', '#37776a', ['技能']],
  ['battle', '战斗', 'shield-check', '#a24942', ['当前场景', '主角', '状态效果', '效果']],
  ['traits', '特质', 'sparkles', '#765295', ['特质', '形态']],
  ['places', '地理', 'map-2', '#327461', ['地点']],
  ['factions', '势力', 'users-group', '#84662e', ['势力']],
  ['bases', '据点', 'home', '#795437', ['据点', '载具', '物品']],
  ['groups', '群组', 'users', '#456bbe', ['群组', '角色']],
  ['worlds', '世界档案', 'world', '#345987', ['世界', '世界法则', '特定名词', '传闻']],
  ['tasks', '事项', 'notebook', '#407184', ['事项', '记事', '手机补充']],
];
const escape = x => String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

function field(key, value, level = 0) {
  const title = escape(key);
  if (value == null || value === '') return '';
  if (Array.isArray(value) && value.every(v => typeof v === 'string')) {
    const tags = value.filter(Boolean).map(x => '<span>' + escape(x) + '</span>').join('');
    return tags && '<div class="mvk-line"><b>' + title + '</b><div class="mvk-tags">' + tags + '</div></div>';
  }
  if (typeof value !== 'object') {
    const text = typeof value === 'boolean' ? (value ? '是' : '否') : String(value);
    return '<div class="mvk-line' + (text.length > 30 || text.includes('\n') ? ' mvk-long' : '') +
      '"><b>' + title + '</b><span>' + escape(text) + '</span></div>';
  }
  const body = Object.entries(value).map(([k,v]) =>
    field(Array.isArray(value) ? '第 ' + (Number(k)+1) + ' 项' : k, v, level + 1)).filter(Boolean);
  if (!body.length) return '';
  const hint = [value.身份, value.类型, value.状态, value.描述, value.内容, value.摘要, value.效果]
    .find(x => typeof x === 'string' && x && x !== key);
  return '<details><summary><span>' + title + (hint && !level ? '<small>' + escape(hint.slice(0,80)) + '</small>' : '') +
    '</span><em>' + body.length + ' 项</em></summary>' + body.join('') + '</details>';
}

function mountFields(ctx, el) {
  const root = el.querySelector('.mvk-phone-fields');
  const input = root?.querySelector('input');
  if (!input || input.dataset.ready) return;
  input.dataset.ready = '1';
  const groups = [...root.querySelectorAll('section')];
  const button = root.querySelector('button');
  const empty = root.querySelector('[role=status]');
  const syncButton = () => {
    if (button) button.textContent = root.querySelector('details:not([open],[hidden],[hidden] *)') ? '展开全部' : '收起全部';
  };
  input.addEventListener('input', () => {
    const term = input.value.trim().toLowerCase();
    let total = 0;
    for (const group of groups) {
      let count = 0;
      const label = group.querySelector('h3 span').textContent.toLowerCase();
      for (const row of group.querySelectorAll(':scope > :is(details,.mvk-line)')) {
        row.hidden = !label.includes(term) && !row.textContent.toLowerCase().includes(term);
        if (!row.hidden) count++;
      }
      group.hidden = !count;
      group.querySelector('h3 em').textContent = count;
      total += count;
    }
    empty.hidden = total > 0;
    if (button) button.disabled = !total;
    syncButton();
  });
  if (!button) return;
  button.addEventListener('click', () => {
    const rows = [...root.querySelectorAll('details')].filter(x => !x.closest('[hidden]'));
    const open = rows.some(x => !x.open);
    for (const row of rows) row.open = open;
  });
  root.addEventListener('toggle', syncButton, true);
}

export function fullPhoneApps(read, pluginId, enabled = () => isFullPhone(read())) {
  return sections.map(([suffix, name, icon, color, keys], i) => ({
    id: 'mvk_' + suffix, name, icon, color, pluginId, order: 91 + i, pinToHome: true,
    shouldShow: enabled,
    mounted: mountFields,
    view(ctx) {
      const data = read();
      if (!isFullPhone(data)) return '';
      const { clean } = phoneDisplay(data);
      const html = keys.map(k => {
        const rows = Object.entries(clean(data[k] || {})).map(([key,v]) => field(key,v)).filter(Boolean);
        return rows.length ? '<section><h3><span>' + k + '</span><em>' + rows.length + '</em></h3>' + rows.join('') + '</section>' : '';
      }).join('');
      const toolbar = '<div class="mvk-find"><input type="search" placeholder="搜索名称或内容" aria-label="搜索' + name + '">' +
        (html.includes('<details>') ? '<button type="button">展开全部</button>' : '') + '</div>';
      return ctx.ui.head(name, '当前存档', [], ctx.back) + '<div class="mvk-phone-fields" style="--mvk-accent:' +
        color + '">' + (html ? toolbar + html + '<p role="status" hidden>没有匹配的记录</p>' :
        '<p>还没有' + name + '记录</p>') + '</div>';
    },
  }));
}
