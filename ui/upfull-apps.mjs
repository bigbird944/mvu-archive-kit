import { isFullPhone, phoneDisplay } from '../core/upfull.mjs';

const sections = [
  ['skills', '技能', 'book', '#37776a', ['技能']],
  ['battle', '战斗', 'swords', '#a24942', ['当前场景', '主角', '状态效果', '效果']],
  ['traits', '特质', 'star', '#765295', ['特质', '形态']],
  ['places', '地理', 'map', '#327461', ['地点']],
  ['factions', '势力', 'flag', '#84662e', ['势力']],
  ['bases', '据点', 'home', '#795437', ['据点', '载具', '物品']],
  ['groups', '群组', 'users', '#456bbe', ['群组', '角色']],
  ['worlds', '世界档案', 'globe', '#345987', ['世界', '世界法则', '特定名词', '传闻']],
  ['tasks', '事项', 'list', '#407184', ['事项', '记事', '手机补充']],
];
const escape = x => String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function fields(data) {
  if (!data || typeof data !== 'object') return escape(typeof data === 'boolean' ? (data ? '是' : '否') : data);
  if (Array.isArray(data)) return data.map(fields).join('、');
  return Object.entries(data).map(([key, value]) => {
    const body = fields(value);
    if (!body) return '';
    if (typeof value === 'object' && !Array.isArray(value)) {
      return '<details><summary>' + escape(key) + '</summary>' + body + '</details>';
    }
    return '<p><strong>' + escape(key) + '</strong>　' + body + '</p>';
  }).join('');
}
export function fullPhoneApps(read, pluginId, enabled = () => isFullPhone(read())) {
  return sections.map(([suffix, name, icon, color, keys], i) => ({
    id: 'mvk_' + suffix, name, icon, color, pluginId, order: 91 + i, pinToHome: true,
    shouldShow: enabled,
    view(ctx) {
      const data = read();
      if (!isFullPhone(data)) return '';
      const { clean } = phoneDisplay(data);
      const html = keys.map(k => {
        const body = fields(clean(data[k] || {}));
        return body ? '<h3>' + escape(k) + '</h3>' + body : '';
      }).join('');
      return ctx.ui.head(name, '当前存档', [], ctx.back) + '<div class="mvk-phone-fields is-camp-studio" style="--mvk-accent:' +
        color + '">' + (html || '当前没有记录') + '</div>';
    },
  }));
}
