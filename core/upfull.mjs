// 全面向 → UniPhone 1.2.8。正式对象始终保留在原表。每次只针对一个聊天的一份快照建索引。
const own = (o, k) => o != null && Object.hasOwn(o, k);
const object = o => !!o && typeof o === 'object' && !Array.isArray(o);
const rows = o => Object.entries(o || {}).filter(([, v]) => object(v));
const forbidden = k => !k || /^(?:__proto__|prototype|constructor|uid|编号)$/i.test(k);
const uid = /(?:char|world|law|skill|item|task|cont|terr|prov|city|town|area|street|loc|zone|fac|base|grp|veh|term|trait|rumor|buff|eff|form|sum|evt|open|exp)\d{5,}|新#\d+/gi;
const label = s => String(s ?? '').replace(uid, '未命名').trim();
export const isFullPhone = s => s?.主角?.编号 === 'char00000' && object(s.手机补充)
  && object(s.当前场景) && object(s.角色) && !own(s.角色, 'char00000');

function namesFor(s) {
  const names = new Map([['char00000', label(s.主角.名称) || '玩家']]);
  for (const [domain, table] of rows(s)) {
    if (['主角','记事','手机补充','当前场景'].includes(domain)) continue;
    const used = new Set(['user', '玩家']);
    const entries = rows(table).sort(([a], [b]) => a.localeCompare(b));
    const bases = entries.map(([, x]) => label(x.名称).replace(/[./\\\r\n]/g, '·') || '未命名' + domain);
    const count = new Map();
    for (const base of bases) count.set(base, (count.get(base) || 0) + 1);
    entries.forEach(([id, x], i) => {
      const base = bases[i];
      const detail = label(x.身份 || x.类型).replace(/[./\\\r\n]/g, '·');
      const stem = count.get(base) > 1 && detail ? base + '（' + detail + '）' : base;
      let key = stem, n = 1;
      while (used.has(key) || forbidden(key)) key = stem + '（' + (++n) + '）';
      used.add(key);
      names.set(id, key);
    });
  }
  return names;
}

// 列表页、引用值、文本里的编号统一处理。不会原样回退到未知编号。
export function phoneDisplay(s) {
  const names = namesFor(s);
  const text = v => String(v).replace(uid, id => names.get(id) || '未载入对象');
  function clean(v) {
    if (Array.isArray(v)) return v.map(clean);
    if (typeof v === 'string') return text(v);
    if (!object(v)) return v;
    const out = Object.create(null);
    for (const [k, value] of Object.entries(v)) {
      if (forbidden(k) || value == null) continue;
      const base = text(k);
      let key = base, n = 1;
      while (own(out, key) || forbidden(key)) key = base + '（' + (++n) + '）';
      out[key] = clean(value);
    }
    return out;
  }
  return { clean, name: id => names.get(id) || '' };
}

const shortKey = (id, prefix) => prefix + id.replace(/^\D+0*/, '').padStart(3, '0');
// UP 用回执上的短号收货。优先保留手机分配的号码，再给读回的历史物品排号。
function itemKeys(s) {
  const entries = rows(s.物品).filter(([id,x]) => /^item\d{5,}$/.test(id) && x.活跃 !== false && x.数量 !== 0);
  const used = new Set(), keys = new Map();
  for (const [id,x] of entries) {
    if (/^I\d{3,}$/.test(x.手机短号) && !used.has(x.手机短号)) {
      used.add(x.手机短号);
      keys.set(id,x.手机短号);
    }
  }
  let spare = 0;
  for (const [id] of entries) {
    if (keys.has(id)) continue;
    let key = shortKey(id,'I');
    while (used.has(key)) key = 'I' + String(++spare).padStart(3,'0');
    used.add(key);
    keys.set(id,key);
  }
  return keys;
}
const clock = /(?:^|\s)([01]?\d|2[0-3])[:：]([0-5]\d)$/;
function splitTime(value) {
  const raw = String(value || '').trim(), match = raw.match(clock);
  return match ? { 日期: raw.slice(0, match.index).trim(), 时间: match[1] + ':' + match[2] } : { 日期: raw, 时间: '' };
}

export function fullPhoneView(s, summaries = []) {
  if (!isFullPhone(s)) throw new Error('当前聊天没有全面向手机联动数据');
  const { clean, name } = phoneDisplay(s);
  const p = s.主角, env = s.当前场景, extra = s.手机补充;
  const place = name(env.当前地点);
  const 角色档案 = {}, 编队 = {}, 居所 = {}, 载具 = {}, 任务 = {}, 物品 = {};
  const 容器 = { 随身: [], 仓储: Object.create(null), 放置: Object.create(null) };
  for (const [id, c] of rows(s.角色)) {
    if (c.活跃 === false || c.手机联系?.已移除) continue;
    const link = c.手机联系 || {};
    const frozen = link.变量冻结 === true;
    const currentPlace = name(c.所在地) || (link.在线 ? '线上' : '');
    const lastKnown = link.最后已知位置 || (frozen ? currentPlace : '');
    const key = name(id);
    角色档案[key] = {
      姓名: key, 身份: c.身份, 好感度: c.好感, 与user的关系: c.与主角关系, 状态: c.状态,
      外貌描写: c.外貌, 位置: frozen ? '' : currentPlace, 最后已知位置: lastKnown || undefined,
      当前穿着: c.装扮 ?? {}, 同行状态: frozen ? '' : c.同行状态,
      性别: link.性别, 年龄: link.年龄, 身高: link.身高, 来历: link.来历,
      已知: link.已知, 在线: frozen ? false : link.在线,
      最后互动摘要: c.最后互动摘要, 自我认知: c.自我认知, 心声: c.心声,
      羁绊标签: link.羁绊标签, 角色类型: link.角色类型,
      是否在场: frozen ? false : link.是否在场, 备注: link.备注,
      变量冻结: frozen, 冻结原因: link.冻结原因, 冻结时间: link.冻结时间,
    };
    if (own(extra.编队, id) && !frozen) 编队[key] = extra.编队[id];
  }
  for (const [id, key] of itemKeys(s)) {
    const x = s.物品[id], owners = x.归属 || [];
    const holder = owners.length === 1 ? owners[0] : '';
    const owner = holder === 'char00000' ? 'user' : name(holder);
    物品[key] = { 名称: x.名称, 数量: x.数量, 状态: x.状况, 描述: x.描述, 归属: owner, 当前位置: holder === 'char00000' ? '随身' : owner,
      类型: x.商品类型, 品质: x.品质, 标签: x.标签 };
    if (x.在途) Object.assign(物品[key], {状态:'在途', 当前位置:'配送中', 归属:'玩家'});
    else if (holder === 'char00000') 容器.随身.push(key);
    else if (owner) {
      const box = own(s.地点, holder) ? 容器.放置 : 容器.仓储;
      (box[owner] ??= []).push(key);
    }
  }
  for (const [id, t] of rows(s.事项)) {
    if (!/^task\d{5,}$/.test(id) || !t.系统任务 || t.活跃 === false) continue;
    const parent = t.系统任务.所属;
    任务[shortKey(id, 'T')] = { 标题: t.名称, 目标: t.描述, 截止: t.触发时间, ...t.系统任务,
      所属: parent && own(s.事项, parent) ? shortKey(parent, 'T') : undefined };
  }
  for (const [id, x] of rows(s.据点)) {
    if (x.手机隐藏) continue;
    if (!/^(住宅|住所|居所|公寓|宿舍|家宅|别墅|民宅)$/.test(x.类型)) continue;
    居所[name(id)] = { 居所类型: x.类型, 所在位置: name(x.所在地), 居住状态: x.现状,
      房间: Object.fromEntries(Object.entries(x.房间 || {}).map(([k, v]) => [k, { 备注: v }])) };
  }
  for (const [id, x] of rows(s.载具)) {
    if (x.活跃 === false || x.手机隐藏) continue;
    const passengers = [['char00000', p], ...rows(s.角色)].filter(([, c]) => c.当前载具 === id && c.活跃 !== false);
    载具[name(id)] = { 载具类型: x.类型, 品牌型号: x.型号, 车牌: x.标识, 所在位置: name(x.所在地),
      维护状态: x.状况, 驾驶者: name(x.驾驶者), 当前乘员: passengers.map(([k]) => name(k)),
      外观: x.外观 ? { 涂装特征: x.外观 } : undefined, 内饰: x.内饰 ? { 风格: x.内饰 } : undefined,
      性能: x.性能, 备注: x.描述, 移动状态:x.移动状态, 购入来源:x.来历 };
  }
  const 新闻流 = {}, 民间传闻名 = {}, 民间怪谈名 = {}, 世界变化 = {};
  for (const [id, x] of rows(s.传闻)) {
    if (x.类型 === '新闻') 新闻流[name(id)] = { 标题: x.名称, 内容: x.内容, 倾向: x.褒贬, 状态: x.可信度 };
    else (x.类型 === '怪谈' ? 民间怪谈名 : 民间传闻名)[name(id)] = x.内容;
  }
  for (const id of s.世界?.[env.当前世界]?.适用法则 || []) {
    const law = s.世界法则?.[id];
    if (object(law) && name(id)) 世界变化[name(id)] = { 规则内容: law.内容, 生效范围: law.生效范围 || name(env.当前世界),
      影响对象: law.影响对象, 执行强度: law.执行强度, 生效期限: law.到期 };
  }
  const 近期事件 = {};
  for (const note of summaries.filter(x => x?.text && !x.gone).slice(-20)) {
    const key = '第' + note.floor + '楼';
    近期事件[key] = { 事件id: key, 摘要: note.text, 类型: '摘要', 时间: note.time || '' };
  }
  for (const [key, change] of rows(extra.事件批注)) {
    if (forbidden(key)) continue;
    if (change.来源摘要 != null && 近期事件[key]?.摘要 !== change.来源摘要) continue;
    if (change.隐藏) delete 近期事件[key];
    else if (object(change.内容)) 近期事件[key] = change.内容;
  }
  // 全面向的完整变量只读投影。原生 UP APP 继续使用下面的专用根，资料库扩展 APP
  // 和资料库页通过这个根查看尚未对应原生 APP 的字段。它不参与任何手机业务写回。
  const 资料库 = Object.fromEntries(Object.entries(s)
    .filter(([key]) => key !== '资料库' && !key.startsWith('$'))
    .map(([key, value]) => [key, value]));
  const view = {
    环境: { ...splitTime(env.时间), 当前位置: place, 所在位置: { 具体地点: place }, 天气: env.天气,
      温度: env.温度, 经过天数: env.经过天数, 环境描述: env.环境 },
    user: { 姓名: name('char00000'), 身份: p.身份, 状态: p.状态, 当前穿着: p.装扮,
      现金: extra.现金, 存款: extra.存款, 饱腹值: p.生理?.饱腹, 水分值: p.生理?.水分, 洁净值: p.生理?.清洁 },
    角色档案, 资产库: { 物品, 容器, 流转记录: extra.流转记录 || {} }, 居所, 载具, 编队, 近期事件,
    系统: { 任务, 积分: extra.积分, 货架: extra.货架, 权益: extra.权益, 常驻: extra.常驻 || {} },
    舆论新闻: { 新闻流, 民间传闻名, 民间怪谈名 },
    世界演化: { 世界现状: env.世界现状 },
    规则变化: { 世界变化, 局部变化: {} }, 雷达系统: extra.雷达系统, 配方: extra.配方, ero_power: extra.ero_power,
    资料库,
  };
  return JSON.parse(JSON.stringify(clean(view)));
}

// UP 有时提交整个表。逐叶对比，不能完整翻译时丢弃整次操作，不把显示副本写进存档。
export function applyPhoneEdit(s, path, value, { remove = false, before, summaries = [], store = {}, renameFrom } = {}) {
  if (!Array.isArray(path) || path.some(k => typeof k !== 'string' || forbidden(k) || /[./\\]/.test(k))) {
    throw new Error('手机路径无效');
  }
  const view = fullPhoneView(s, summaries);
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (before && !equal(before, view)) throw new Error('手机资料已变化，请刷新后重试');
  const out = structuredClone(s);
  const { name } = phoneDisplay(s);
  const contacts = new Map(rows(s.角色).map(([id]) => [name(id), id]));
  const fail = () => { throw new Error('该项仅供查看或无法安全转换，本次没有写入'); };
  const text = (v, n = 80) => typeof v === 'string' && v.length <= n && label(v) === v.trim() ? v : fail();
  const amount = v => Number.isSafeInteger(v) && v >= 0 ? v : fail();
  const items = new Map([...itemKeys(s)].map(([id,key]) => [key,id]));
  const changedItems = new Set();
  const cashDelta = path.length === 0 && value?.user
    ? (value.user.现金 - view.user.现金) + (value.user.存款 - view.user.存款) : 0;
  // UP 使用短号，正式编号要跳过已移出当前楼层的存档及本轮刚用过的编号。
  function allocate(prefix, table) {
    const seq = out.手机补充.序号 ??= {};
    let max = Math.max(seq[prefix] || 0, out.元信息?.序号?.[prefix] || 0);
    for (const map of [table, ...Object.values(store.objects || {}), ...Object.values(store.seen || {})]) {
      for (const id of Object.keys(map || {})) {
        if (id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length))) max = Math.max(max, Number(id.slice(prefix.length)));
      }
    }
    seq[prefix] = amount(max + 1);
    return prefix + String(max + 1).padStart(5, '0');
  }
  const tasks = new Map(rows(s.事项).filter(([id,t]) => t.系统任务 && t.活跃 !== false && /^task\d{5,}$/.test(id))
    .map(([id]) => [shortKey(id,'T'),id]));
  function taskEdit(old, next, delta) {
    if (!object(next)) fail();
    const removed = Object.keys(old).filter(k => !own(next,k));
    const created = Object.keys(next).filter(k => !own(old,k));
    for (const key of created) {
      if (!/^T\d{3,}$/.test(key)) fail();
      tasks.set(key, allocate('task', out.事项));
    }
    // 领奖和主动放弃都从 UP 任务栏移除，正式事项按不同结局存档。
    if (delta !== 0) {
      const mains = removed.filter(k => !old[k].所属);
      if (mains.length !== 1 || created.length || Object.keys(next).some(k=>!equal(old[k],next[k]))) fail();
      const key = mains[0], t = old[key], children = Object.values(old).filter(x => x.所属 === key);
      if (removed.length !== children.length + 1 || removed.some(k => k !== key && old[k].所属 !== key)) fail();
      if (!t.完成依据?.trim() && !(children.length && children.length >= (t.阶段数 || 0) && children.every(x => x.完成依据?.trim()))) fail();
      const factor = new Map([['简单',1],['普通',1.5],['困难',2],['艰巨',3]]).get(t.难度) ?? 1.5;
      const reward = t.基础 ? Math.round((t.基础 + children.reduce((n,x) => n+x.奖励,0))*factor) : t.奖励;
      if (delta !== reward) fail();
    }
    for (const k of removed) {
      const t = out.事项[tasks.get(k)];
      if (!t) fail();
      t.阶段 = delta > 0 ? '已完成' : '已取消';
      t.活跃 = false;
    }
    for (const [k,v] of Object.entries(next)) {
      if (v?.所属 && (!own(next,v.所属) || next[v.所属]?.所属 || !tasks.has(v.所属))) fail();
      if (own(old,k) && equal(old[k],v)) continue;
      if (!object(v) || !tasks.has(k) || !v.标题 || Object.keys(v).some(f =>
        !['标题','目标','奖励','难度','时限','截止','阶段数','基础','所属','完成依据'].includes(f))) fail();
      const id = tasks.get(k);
      if (own(old,k) && v.所属 !== old[k].所属) fail();
      const t = out.事项[id] ??= {公开名号:[],归属:[],活跃:true,类型:'委托',关键对象:[],阶段:'进行中',进度:''};
      t.名称 = text(v.标题,300);
      t.描述 = text(v.目标 ?? '',300);
      t.触发时间 = text(v.截止 ?? '');
      const meta = t.系统任务 = {奖励:amount(v.奖励 ?? 0),难度:text(v.难度 ?? ''),完成依据:text(v.完成依据 ?? '',300)};
      if (v.所属) meta.所属 = tasks.get(v.所属);
      for (const f of ['基础','阶段数']) if (own(v,f)) meta[f] = amount(v[f]);
      if (v.时限) meta.时限 = text(v.时限);
    }
  }
  function updateTable(key, old, next) {
    if (!object(next)) fail();
    const raw = out.手机补充[key] ??= {};
    for (const id of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (forbidden(id) || !/^[SB]\d+$/.test(id)) fail();
      if (equal(old[id],next[id])) continue;
      if (!own(next,id)) { delete raw[id]; continue; }
      const row = next[id];
      if (!object(row) || !row.名称 || Object.entries(row).some(([field,v]) =>
        forbidden(field) || !(typeof v === 'string' || Number.isFinite(v) || typeof v === 'boolean'))) fail();
      raw[id] = structuredClone(row);
    }
  }
  // 资产 APP 同时提交物品、容器索引和流水。归属只以容器变化为准。
  function assetEdit(old, next) {
    if (!object(next.物品) || !object(next.容器) || !object(next.流转记录) ||
        Object.keys(next).some(k => !own(old, k))) fail();
    const locations = (box, inventory) => {
      const result = new Map();
      function collect(list, group, key) {
        if (!Array.isArray(list)) fail();
        for (const ref of list) {
          if (typeof ref !== 'string' || !own(inventory, ref) || result.has(ref)) fail();
          result.set(ref, [group, key]);
        }
      }
      collect(box.随身, '随身', '随身');
      for (const group of ['放置','仓储']) {
        if (!object(box[group])) fail();
        for (const [key,list] of Object.entries(box[group])) collect(list, group, key);
      }
      return result;
    };
    const from = locations(old.容器, old.物品), to = locations(next.容器, next.物品);
    for (const [key, x] of Object.entries(next.物品)) {
      if (own(old.物品,key)) continue;
      if (!/^I\d{3,}$/.test(key) || !object(x) || !amount(x.数量) || x.归属 !== '玩家' ||
          !x.名称 || !Array.isArray(x.标签) || path.length !== 0) fail();
      const transit = x.状态 === '在途' && x.标签.includes('在途');
      let holder = 'char00000';
      if (transit) {
        if (to.has(key) || x.当前位置 !== '配送中' || !(cashDelta < 0)) fail();
      } else {
        const [group, dest] = to.get(key) || [];
        if (x.状态 !== '完好' || dest !== x.当前位置) fail();
        if (x.标签[0] === '系统商店') {
          if (group !== '随身' || x.数量 !== 1 || !(value.系统?.积分 < view.系统.积分)) fail();
        } else if (x.标签[0] === '祈愿抽卡' && x.数量 <= 99) {
          if (group === '放置') {
            holder = s.当前场景.当前地点;
            if (!own(s.地点,holder) || dest !== name(holder)) throw new Error('请先在资料库中确认当前地点，再领取地面物资');
          } else if (group !== '随身') fail();
        } else fail();
      }
      const id = allocate('item',out.物品);
      out.物品[id] = { 名称:text(x.名称,300), 公开名号:[], 归属:[holder], 活跃:true, 数量:x.数量,
        手机短号:key, ...(transit ? {在途:true} : {}),
        状况:'完好', 描述:text(x.描述 ?? '',300), 定义:'', 容量:'', 开启:'', 商品类型:text(x.类型 || '道具'),
        品质:text(x.品质 || '普通'), 标签:x.标签.map(t=>text(t)) };
      changedItems.add(id);
    }
    for (const [key, item] of Object.entries(old.物品)) {
      const updated = next.物品[key];
      const raw = out.物品[items.get(key)];
      if (raw.在途 && !equal(item,updated)) {
        if (!updated) {
          if (!(cashDelta > 0)) fail();
          delete raw.在途;
        } else {
          const received = {...item, 状态:'完好', 当前位置:'随身', 标签:item.标签.filter(t=>t !== '在途'),
            描述:item.描述.replace(/^【在途·[^】]*】/,'')};
          if (to.get(key)?.[0] !== '随身' || !equal(received,updated)) fail();
          delete raw.在途;
          raw.标签 = raw.标签.filter(t=>t !== '在途');
          raw.描述 = raw.描述.replace(/^【在途·[^】]*】/,'');
          continue;
        }
      }
      if (!own(next.物品, key)) {
        if (to.has(key)) fail();
        write(['资产库','物品',key], item, undefined);
        continue;
      }
      if (!object(updated)) fail();
      if (!equal(from.get(key), to.get(key))) {
        if (!to.has(key)) fail();
        const [group, dest] = to.get(key);
        const domains = group === '放置' ? ['地点'] : ['物品','据点','载具','角色'];
        const ids = group === '随身' ? ['char00000'] : domains.flatMap(d =>
          rows(s[d]).filter(([id,x]) => name(id) === dest && x.活跃 !== false && (d !== '物品' || x.容量)).map(([id]) => id));
        const id = items.get(key);
        if (ids.length !== 1 || (s.物品[id].归属 || []).length > 1 || updated.当前位置 !== dest) fail();
        out.物品[id].归属 = ids;
        changedItems.add(id);
      } else if (updated.当前位置 !== item.当前位置) fail();
      write(['资产库','物品',key], item, {...updated, 当前位置:item.当前位置});
    }
    for (const [key, log] of Object.entries(old.流转记录)) if (!equal(next.流转记录[key],log)) fail();
    for (const [key, log] of Object.entries(next.流转记录)) {
      if (own(old.流转记录,key)) continue;
      if (/^hx-[a-z0-9]+-[a-z0-9]+$/.test(key) && log?.操作 === '幽讯转账' && cashDelta < 0) {
        (out.手机补充.流转记录 ??= {})[key] = { 时间:text(log.时间), 操作:log.操作, 数量:text(log.数量),
          来源:text(log.来源), 去向:text(log.去向), 结果:text(log.结果,300) };
        continue;
      }
      if (!changedItems.size || !/^L\d+$/.test(key) || !['删除','迁移'].includes(log?.操作)) fail();
      (out.手机补充.流转记录 ??= {})[key] = { 时间:text(log.时间), 操作:log.操作, 物品:text(log.物品,300), 去向:text(log.去向) };
    }
  }
  function rename(obj, v) {
    const next = text(v).trim();
    if (!next) fail();
    if (obj.名称 && obj.名称 !== next) obj.公开名号 = [...new Set([...(obj.公开名号 || []), obj.名称])];
    obj.名称 = next;
  }
  function createContact(key, v) {
    const online = v.在线 === true && v.位置 === '线上' && v.角色类型 === '普通角色';
    const summoned = path.length === 0 && v.角色类型 === '当前互动' && v.姓名 === key && object(v.衣着);
    if ((!online && !summoned) || !object(v.状态) || !Number.isFinite(v.好感度) || Math.abs(v.好感度)>100) fail();
    const id = allocate('char', out.角色);
    const contact = {角色类型:v.角色类型, 羁绊标签:false, 备注:text(v.备注 ?? '',300)};
    for (const k of ['性别','年龄','身高','来历']) if (own(v,k)) contact[k] = text(v[k],k==='来历'?300:80);
    if (online) Object.assign(contact,{已知:true,在线:true,可联系:true});
    const c = out.角色[id] = {名称:text(key), 公开名号:[], 归属:[], 私人称呼:[], 活跃:true,
      身份:text(v.身份), 与主角关系:text(v.与user的关系), 好感:v.好感度, 状态:text(v.状态.当前状态),
      所在地:'', 手机联系:contact, 性格:'', 外貌:text(v.外貌描写 ?? '',300), 装扮:{},
      属性:{力量:10,敏捷:10,体质:10,精神:10,魅力:10},
      资源:{生命:{当前:100,上限:100},能量:{当前:50,上限:50}}};
    if (summoned) {
      c.所在地 = v.位置 === view.环境.当前位置 ? s.当前场景.当前地点 : '';
      c.同行状态 = text(v.同行状态);
      c.姿态与交互 = text(v.状态.姿态与交互);
      if (v.心声) c.心声 = text(v.心声,100).slice(0,80);
      if (v.自我认知) c.自我认知 = text(v.自我认知,300);
      c.生理 = {};
      for (const [k,f] of Object.entries({精力:'体力值',饱腹:'饱腹值',水分:'水分值',清洁:'洁净值'})) {
        if (amount(v.状态[f]) > 100) fail();
        c.生理[k] = v.状态[f];
      }
      for (const [slot,desc] of Object.entries(v.衣着)) {
        if (forbidden(slot) || /[./\\]/.test(slot)) fail();
        c.装扮[slot] = text(desc);
      }
    }
    const display = phoneDisplay(out);
    if (display.name(id) !== key || [...contacts].some(([n,i])=>display.name(i)!==n)) fail();
  }
  function write(keys, old, v) {
    if (equal(old, v)) return;
    const [root, a, b, c] = keys, size = keys.length;
    if (keys.some(k => forbidden(k) || /[./\\]/.test(k))) fail();
    if (root === '资料库') fail();
    // 仅响应原生应用的单条删除。整表缺项不能解释成用户确认删除。
    if (remove && path.length === 2 && size === 2 && root === '角色档案' && contacts.has(a)) {
      const id = contacts.get(a);
      const link = out.角色[id].手机联系 ??= {角色类型:'',羁绊标签:false,备注:''};
      link.已移除 = true;
      if (out.手机补充.编队) delete out.手机补充.编队[id];
      return;
    }
    if (remove && path.length === 2 && size === 2 && ['居所','载具'].includes(root)) {
      const table = root === '居所' ? out.据点 : out.载具;
      const hit = rows(table).find(([id])=>name(id)===a);
      if (!hit) fail();
      hit[1].手机隐藏 = true;
      return;
    }
    if (root === '角色档案' && size === 2 && old === undefined && object(v)) return createContact(a,v);
    if (root === '载具' && size === 2 && old === undefined && object(v) && path.length === 0 &&
        v.移动状态 === '停放中' && v.耐久 === '完好' && /^抽卡祈愿交付/.test(v.购入来源)) {
      const id = allocate('veh',out.载具);
      out.载具[id] = {名称:text(a), 公开名号:[], 归属:['char00000'], 活跃:true, 类型:text(v.载具类型),
        状况:'完好', 移动状态:v.移动状态, 来历:text(v.购入来源), 描述:text(v.备注,300),
        所在地:v.所在位置 === view.环境.当前位置 ? s.当前场景.当前地点 : ''};
      if (phoneDisplay(out).name(id) !== a) fail();
      return;
    }
    if (root === '系统' && size === 1 && object(v)) {
      if (Object.keys(v).some(k => !own(old,k)) || !equal(v.常驻,old.常驻)) fail();
      const delta = amount(v.积分) - old.积分;
      if (!equal(old.任务,v.任务)) taskEdit(old.任务,v.任务,delta);
      for (const f of ['货架','权益']) if (!equal(old[f],v[f])) updateTable(f,old[f],v[f]);
      out.手机补充.积分 = v.积分;
      return;
    }
    if (root === '近期事件' && size === 2 && path.length === 2 && a.length <= 120) {
      const changes = out.手机补充.事件批注 ??= {};
      const source = summaries.findLast(x => !x.gone && '第'+x.floor+'楼' === a);
      if (v === undefined) {
        if (source) changes[a] = {来源摘要:source.text,隐藏:true};
        else delete changes[a];
      } else {
        if (!object(v) || v.事件id !== a || !text(v.摘要,600).trim() || (!old && /^第\d+楼$/.test(a))) fail();
        for (const [k,x] of Object.entries(v)) {
          if (k === '重要度') { if (amount(x) > 100) fail(); }
          else if (['事件id','时间','地点','类型','参与者','摘要','影响','后续钩子','更新时间'].includes(k)) text(x,600);
          else fail();
        }
        changes[a] = {内容:structuredClone(v), ...(source ? {来源摘要:source.text} : {})};
      }
      return;
    }
    if (root === '资产库' && size === 1 && object(v)) return assetEdit(old, v);
    if (root === '编队' && size === 2) {
      const id = contacts.get(a);
      if (!id || out.角色[id].活跃 === false) fail();
      if (v === undefined) delete out.手机补充.编队[id];
      else {
        if (!object(v) || Object.keys(v).some(k => !['位置','分工','加入时间'].includes(k))) fail();
        out.手机补充.编队[id] = { 位置: text(v.位置 ?? ''), 分工: text(v.分工 ?? ''), 加入时间: text(v.加入时间 ?? '') };
      }
      return;
    }
    if (object(old) && object(v)) {
      for (const k of new Set([...Object.keys(old), ...Object.keys(v)])) {
        write([...keys, k], own(old, k) ? old[k] : undefined, own(v, k) ? v[k] : undefined);
      }
      return;
    }
    if (root === 'user' && size === 2) {
      if (a === '姓名') return rename(out.主角, v);
      if (['现金','存款'].includes(a) && Number.isFinite(v)) { out.手机补充[a] = v; return; }
      if (['身份','状态'].includes(a)) { out.主角[a] = text(v); return; }
    }
    if (root === 'ero_power' && size === 3 && b === '开启' && typeof v === 'boolean' && own(view.ero_power,a)) {
      out.手机补充.ero_power[a].开启 = v; return;
    }
    if ((root === 'user' && size === 3 && a === '当前穿着') ||
        (root === '角色档案' && size === 4 && b === '当前穿着' && contacts.has(a))) {
      const who = root === 'user' ? out.主角 : out.角色[contacts.get(a)];
      const slot = keys.at(-1);
      if (!own(who.装扮,slot) && !['上装','下装','内衣','内裤','袜子','鞋子','配饰'].includes(slot)) fail();
      (who.装扮 ??= {})[slot] = text(v); return;
    }
    if (root === '环境' && size === 2 && a === '时间' && typeof v === 'string' && clock.test(v) && !/\s/.test(v)) {
      out.当前场景.时间 = [view.环境.日期, v].filter(Boolean).join(' '); return;
    }
    if (root === '角色档案' && size === 3 && contacts.has(a)) {
      const role = out.角色[contacts.get(a)];
      if (b === '好感度' && Number.isFinite(v) && Math.abs(v) <= 100) { role.好感 = v; return; }
      if (b === '与user的关系') { role.与主角关系 = text(v); return; }
      if ((b === '羁绊标签' && typeof v === 'boolean') || ['角色类型','备注'].includes(b)) {
        role.手机联系 ??= { 角色类型: '', 羁绊标签: false, 备注: '' };
        role.手机联系[b] = b === '羁绊标签' ? v : text(v,b === '备注' ? 300 : 80);
        return;
      }
      if (b === '变量冻结' && typeof v === 'boolean') {
        role.手机联系 ??= { 角色类型: '', 羁绊标签: false, 备注: '' };
        role.手机联系.变量冻结 = v;
        if (v) {
          if (!role.手机联系.最后已知位置 && role.所在地) role.手机联系.最后已知位置 = name(role.所在地);
          role.手机联系.在线 = false;
          role.手机联系.是否在场 = false;
          if (own(out.手机补充.编队, contacts.get(a))) delete out.手机补充.编队[contacts.get(a)];
        }
        return;
      }
      if (['冻结原因','冻结时间','最后已知位置'].includes(b)) {
        role.手机联系 ??= { 角色类型: '', 羁绊标签: false, 备注: '' };
        role.手机联系[b] = text(v, b === '冻结原因' ? 300 : 80);
        return;
      }
    }
    if (root === '资产库' && a === '物品' && own(view.资产库.物品, b)) {
      const item = out.物品[items.get(b)];
      if (!item || item.在途) fail();
      if ((size === 4 && c === '数量') || (size === 3 && v === undefined)) {
        item.数量 = size === 3 ? 0 : amount(v);
        changedItems.add(items.get(b));
        if (!item.数量) item.活跃 = false;
        return;
      }
    }
    if (root === '系统' && a === '任务' && size === 4 && c === '完成依据' && own(view.系统.任务, b)) {
      out.事项[tasks.get(b)].系统任务.完成依据 = text(v, 300); return;
    }
    if (root === '系统' && size === 2 && a === '积分') { out.手机补充.积分 = amount(v); return; }
    fail();
  }
  let old = view;
  for (const k of path) old = own(old, k) ? old[k] : undefined;
  if (remove && old === undefined) fail();
  if (renameFrom !== undefined) {
    if (!contacts.has(renameFrom) || !value || contacts.has(value)) fail();
    const id = contacts.get(renameFrom);
    rename(out.角色[id], value);
    const result = phoneDisplay(out);
    for (const [key,other] of contacts) if (result.name(other) !== (other === id ? value : key)) {
      throw new Error('该名称会同时改变其他联系人的显示名，请选一个独立称呼');
    }
  } else write(path, old, remove ? undefined : value);
  for (const id of changedItems) {
    if (!out.物品[id].活跃 && rows(out.物品).some(([,x]) => x.活跃 !== false && x.归属?.includes(id))) fail();
    const seen = new Set([id]);
    let cursor = out.物品[id];
    while (cursor?.归属?.length === 1 && own(out.物品, cursor.归属[0])) {
      const parent = cursor.归属[0];
      if (seen.has(parent) || out.物品[parent].活跃 === false) fail();
      seen.add(parent);
      cursor = out.物品[parent];
    }
  }
  return out;
}
