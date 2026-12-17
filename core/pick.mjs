// MVU 变量库管理插件 · 原生卡「手动选保存对象」和「指定摘要字段」的纯逻辑（v0.9 第 15 条，规格书 §9.32）
// 驾驶员 12-13 定：第 15 条剩下的做「手动选保存对象 + 指定摘要字段」；「追加记事字段」不单做（属于③改结构）。
//   - 手动选保存对象：不调模型，插件按变量的样子列出像「一组同类对象」的路径，猜好名字、别名、归属、在场字段，
//     用户勾选后生成适配配置，放进编辑框核对、保存（和「让模型写」「手动改」走同一个编辑框）。
//   - 指定摘要字段（给②用）：原卡自己有「一条条往后加的文字列表」（近期事件、日志……）时，让插件把它当摘要的投递口：
//     每轮收进存档、清空，按楼层放进提示词。总结、大总结、未了结原卡没有，不装（合并、提醒、单独写大总结都关掉）。
// 只按名字和形状猜，由用户确认。纯逻辑，不碰酒馆。
import { guessNoteFields } from './cardkit.mjs';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const skipKey = k => k.startsWith('$') || k.startsWith('_'); // MVU 的元数据、模板
const UID_KEY = /^[A-Za-z]{2,8}\d{3,}$/; // 编号做键（char00001）

const NAME_RE = /^(名称|名字|姓名|称呼|name)$/i;
const ALIAS_RE = /别名|别称|外号|昵称|绰号|代号|alias|nickname/i;
const OWNER_RE = /^(归属|持有者|所有者|主人|拥有者|所属|携带者|owner|holder)$/i;
// 在场一类：字段名 → 表示「已经离场」的取值
const PRESENCE = [
  [/^(在场|活跃|出场|在队|present|active)$/i, [false]],
  [/^(离场|已离场|冻结|退场|absent|frozen|inactive)$/i, [true]],
];
// 文字状态里表示「这个对象的事完了」的取值（任务失败、人死了、势力解散）
const END_RE = /^(已?(死亡|阵亡|身亡|失败|结束|完成|结算|放弃|解散|离开|离队|退场|消失|摧毁|毁坏|销毁|失效|过期|取消)|死了|已死)$/;
// 路径里有这些的，多半是卡的脚本自己维护的（12-13 轮回空间：世界.后台.*），默认不勾
const SCRIPTISH = /(^|\.)(后台|缓存|统计|内部|cache|internal)(\.|$)/i;

/**
 * 一组值里大多数是对象（至少一个、一半以上），而且这些对象长得像（字段名有一半以上相同）。
 * 只有一个对象时看不出像不像，算是（多半是刚出现第一个的角色、物品）。
 * 「主角 { 属性{…}, 背包{…} }」「世界 { 时间{…}, 天气{…} }」这种是几个不同的单个对象，不算。
 */
const mostlyObjects = node => {
  const vals = Object.entries(node).filter(([k]) => !skipKey(k)).map(([, v]) => v);
  const objs = vals.filter(isObj);
  if (!vals.length || objs.length < vals.length / 2) return false;
  // 只有一个对象：要「这一层只有对象」才算一组（{ 苏晓: {...} }）；旁边还有文字、数字的，是一个对象自己的字段（{ 类型: '人物', 情报记录: {...} }），
  // 不算一组（12-13 实机轮回空间：只有一条情报时，把「情报.黑袍人」当成了一组）
  if (objs.length < 2) return vals.length === objs.length && Object.keys(objs[0]).some(k => !skipKey(k)); // 只有一个、还是空的：看不出
  const first = new Set(Object.keys(objs[0]).filter(k => !skipKey(k)));
  const rest = objs.slice(1, 6);
  if (!first.size) return false;
  const alike = rest.filter(o => {
    const ks = Object.keys(o).filter(k => !skipKey(k));
    return ks.filter(x => first.has(x)).length >= Math.max(1, Math.min(first.size, ks.length) / 2);
  }).length;
  return alike >= rest.length / 2;
};
/** 一组对象里出现过的字段名（按出现次数从多到少） */
const fieldsOf = items => {
  const count = new Map();
  for (const o of items) for (const k of Object.keys(o)) if (!skipKey(k)) count.set(k, (count.get(k) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
};

// 像「人」的一组：这些字段有两个以上。人身上的「归属」是上级、阵营，不是「在谁身上」，不能当归属字段
// （当了的话主人离场时会把下属一起收走；文档《用存档插件制卡》第三节）。召唤物、物品没有性别、年龄、好感这类字段，照常猜
const PERSON_FIELDS = new Set(['性别', '年龄', '种族', '好感', '好感度', '性格', '喜爱', '关系类型', '与主角关系']);
export const PERSON_OWNER_NOTE = '像人物（有性别、年龄、好感这类字段）：人的「归属」是上级、阵营，不是「在谁身上」，没当归属字段';

/** 猜一组对象的名字、别名、归属、在场字段；person = 像人物（这时不猜归属字段）。enums = 结构里写成固定选项的字段（字段名 → 选项） */
export function guessFields(items, enums = {}) {
  const objs = (Array.isArray(items) ? items : []).filter(isObj);
  const fields = fieldsOf(objs);
  const nameField = fields.find(f => NAME_RE.test(f)) || '';
  const aliasField = fields.find(f => ALIAS_RE.test(f)) || '';
  const person = fields.filter(f => PERSON_FIELDS.has(f)).length >= 2;
  const ownerField = person ? '' : (fields.find(f => OWNER_RE.test(f)) || '');
  let presence = null;
  for (const [re, absent] of PRESENCE) {
    const f = fields.find(x => re.test(x) && objs.some(o => typeof o[x] === 'boolean'));
    if (f) { presence = { field: f, absentValues: absent }; break; }
  }
  // 12-13 第 6 条：没有是／否的在场字段时，看文字字段：取值（变量里见过的、结构里写的选项）里有「死亡、失败、已解散」这类的，算离场
  if (!presence) {
    for (const f of fields) {
      const vals = new Set([...objs.map(o => o[f]).filter(x => typeof x === 'string'), ...(isObj(enums) && Array.isArray(enums[f]) ? enums[f] : [])]);
      const ends = [...vals].filter(x => END_RE.test(x.trim()));
      if (ends.length) { presence = { field: f, absentValues: ends }; break; }
    }
  }
  return { nameField, aliasField, ownerField, presence, fields, person };
}

/**
 * 变量里像「一组同类对象」（以名字或编号做键、值大多是对象）的路径，给用户勾选。
 * 一层里的值本身大多也是这种「组」的（比如「世界」下面是「人物」「物品」），它只是个容器：不勾、往里找。
 * 默认勾上的：不在别的组里面、不是容器、不像记事的那些（就是「对象」上面那一层）。组里面的对象又带一组的（比如每个人的装备），列出来但不勾。
 * @param stat      这段聊天最新的变量（stat_data）
 * @param maxDepth  往下找几层（默认 4）
 * @param filled    变量里还空着、照卡的结构放了默认样子的路径（core/schema.mjs fillEmptyFromSchema）：数量记 0、不列键例
 * @param enums     结构里写成固定选项的字段：路径 → { 字段名: 选项 }，认文字离场值用
 * @returns {{ path, label, count, keys: string[], checked: boolean, inside: string, note: string, nameField, aliasField, ownerField, presence, fields }[]}
 */
export function collectionCandidates(stat, { maxDepth = 4, filled = [], enums = {} } = {}) {
  const out = [];
  if (!isObj(stat)) return out;
  const fromSchema = new Set(filled); // 变量里还空着、照卡的结构放了一个默认样子的（core/schema.mjs fillEmptyFromSchema）
  const noteish = new Set(guessNoteFields(stat).map(f => f.path));
  const isGroup = v => isObj(v) && mostlyObjects(v);
  const walk = (node, path, depth, inside) => {
    for (const [k, v] of Object.entries(node)) {
      if (skipKey(k) || !isObj(v)) continue;
      const p = path ? `${path}.${k}` : k;
      if (!Object.keys(v).some(kk => !skipKey(kk))) {
        // 空的：看不出是不是一组对象（开场时角色、物品这类往往还是空的），列出来不勾
        out.push({ path: p, label: k, count: 0, keys: [], checked: false, inside: '', empty: true, note: '现在是空的，看不出放的是什么；以后会放一个个人物、物品这类的就勾上（字段等有了再在 JSON 里补）', ...guessFields([]) });
        continue;
      }
      if (!isGroup(v)) {
        if (depth < maxDepth) walk(v, p, depth + 1, inside);
        continue;
      }
      const kids = Object.entries(v).filter(([kk]) => !skipKey(kk));
      const container = kids.filter(([, x]) => isGroup(x)).length > kids.length / 2;
      if (container && !inside) { if (depth < maxDepth) walk(v, p, depth + 1, inside); continue; }
      const items = kids.map(([, x]) => x).filter(isObj);
      const g = guessFields(items, enums[p]);
      const ownerNote = g.person && items.some(o => Object.keys(o).some(f => OWNER_RE.test(f))) ? PERSON_OWNER_NOTE : '';
      const note = noteish.has(p) ? '像记事（摘要、总结一类），一般不当对象存' : inside ? `在「${inside}」的对象里面，一般跟着那个对象一起存` : ownerNote;
      const schemaNote = fromSchema.has(p) ? '变量里还空着，字段是照卡的变量结构取的默认样子；会放一个个人物、物品、任务的就勾上' : '';
      const scriptNote = SCRIPTISH.test(p) ? '路径像卡的脚本自己维护的（后台、缓存这类），一般不交给插件' : '';
      out.push({ path: p, label: k, count: fromSchema.has(p) ? 0 : items.length, keys: fromSchema.has(p) ? [] : kids.slice(0, 4).map(([kk]) => kk),
        checked: !inside && !noteish.has(p) && !fromSchema.has(p) && !scriptNote, inside,
        note: [schemaNote, scriptNote, note].filter(Boolean).join('；'), fromSchema: fromSchema.has(p), ...g });
      // 组里面每个对象往下看：带的一组（装备、技能……）列出来但不勾；各个对象里同一处的合成一项，路径里的 * 代表对象的键
      if (inside) continue;
      const seen = new Map();
      for (const it of items) inner(it, '', depth + 2, seen);
      for (const [rel, c] of seen) {
        out.push({ path: `${p}.*.${rel}`, label: c.label, count: c.items.length, keys: c.keys.slice(0, 4), checked: false, inside: p,
          note: `在「${k}」的每个对象里面（* 代表对象的键），一般跟着那个对象一起存，不单独勾`, ...guessFields(c.items) });
      }
    }
  };
  // 对象里面带的组：只记相对路径和里面的对象，不再往组里面找
  const inner = (node, rel, depth, seen) => {
    for (const [k, v] of Object.entries(node)) {
      if (skipKey(k) || !isObj(v)) continue;
      const r = rel ? `${rel}.${k}` : k;
      if (isGroup(v)) {
        const c = seen.get(r) || { label: k, items: [], keys: [] };
        for (const [kk, x] of Object.entries(v)) if (!skipKey(kk) && isObj(x)) { c.items.push(x); if (!c.keys.includes(kk)) c.keys.push(kk); }
        seen.set(r, c);
      } else if (depth < maxDepth) inner(v, r, depth + 1, seen);
    }
  };
  walk(stat, '', 0, '');
  return [...out.filter(c => !c.empty && !c.fromSchema), ...out.filter(c => c.fromSchema), ...out.filter(c => c.empty)];
}

/** 集合的编号：路径最后一段，重了就加序号 */
const idFor = (path, taken) => {
  const base = path.split('.').pop() || 'c';
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}${i}`;
  taken.add(id);
  return id;
};

/**
 * 用勾选的候选生成一份适配配置（还要放进编辑框核对、保存）。
 * 不加自动编号（uidPrefix）：原卡的键怎么起由原卡的规则管，插件不改键。键是名字（不像 char00001 这种编号）时 matchKey = true（提到键名就调出来）。
 * @param picked  collectionCandidates 返回的项里勾上的（可以带用户改过的字段）
 * @param base    已有的适配配置：保留它的记事（notes）、补写这些设置；勾上的路径原来就有的，那一项原样留着，没勾的去掉
 */
export function buildPickedConfig({ cardName = '', picked = [], base = null } = {}) {
  const taken = new Set();
  const out = isObj(base) ? JSON.parse(JSON.stringify(base)) : {};
  out.name = out.name || cardName || '';
  // 已有配置里同一路径的集合原样留着（模型写的、用户改过的字段不被猜的盖掉）
  const had = new Map((Array.isArray(out.collections) ? out.collections : []).filter(c => isObj(c) && c.path).map(c => [c.path, c]));
  for (const c of had.values()) if (c.id) taken.add(c.id);
  out.collections = (Array.isArray(picked) ? picked : []).filter(c => isObj(c) && c.path && !c.path.includes('*')).map(c => had.get(c.path) || ({
    id: idFor(c.path, taken),
    path: c.path,
    label: c.label || c.path,
    nameField: c.nameField || '',
    aliasField: c.aliasField || '',
    ownerField: c.ownerField || '',
    presence: c.presence && c.presence.field ? { field: c.presence.field, absentValues: c.presence.absentValues } : null,
    matchKey: !(Array.isArray(c.keys) && c.keys.length && c.keys.every(k => UID_KEY.test(k))),
  }));
  return out;
}

/**
 * 能当摘要投递口的字段：值是文字列表（空列表也算）的路径。像摘要的（按名字猜的）排前面。
 * @returns {{ path, parent, key, count, likely: boolean }[]}
 */
export function summaryFieldCandidates(stat, { maxDepth = 4 } = {}) {
  const out = [];
  if (!isObj(stat)) return out;
  const likely = new Set(guessNoteFields(stat).filter(f => f.kind === 'summary').map(f => f.path));
  const walk = (node, path, depth) => {
    for (const [k, v] of Object.entries(node)) {
      if (skipKey(k)) continue;
      const p = path ? `${path}.${k}` : k;
      if (Array.isArray(v) && v.every(x => typeof x === 'string')) out.push({ path: p, parent: path, key: k, count: v.length, likely: likely.has(p) });
      else if (isObj(v) && depth < maxDepth && !mostlyObjects(v)) walk(v, p, depth + 1);
    }
  };
  walk(stat, '', 0);
  return [...out.filter(c => c.likely), ...out.filter(c => !c.likely)];
}

/**
 * 指定摘要字段时适配配置里的记事：只有摘要一栏，合并、未了结提醒、单独写大总结、固定放总结和大总结都关掉
 * （原卡没有这几栏；插件的记事规则和初始变量也不装）。
 * @param field  摘要字段的路径，例如「系统.近期事件」或顶层的「近期事件」
 */
export function summaryNotes(field) {
  const parts = String(field || '').split('.').filter(Boolean);
  if (!parts.length) return null;
  const summary = parts.pop();
  return { path: parts.join('.'), summary, mergeAt: 0, openWarn: 0, eventAsk: 0, showDigests: 0, showEvents: 0 };
}

/** 适配配置里的记事是不是「指定摘要字段」生成的（只有摘要一栏）：是的话返回摘要字段的路径 */
export function summaryFieldOf(config) {
  const nc = isObj(config) && isObj(config.notes) ? config.notes : null;
  if (!nc || nc.mergeAt !== 0 || nc.eventAsk !== 0 || typeof nc.summary !== 'string') return '';
  return nc.path ? `${nc.path}.${nc.summary}` : nc.summary;
}
