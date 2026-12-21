// MVU 变量库管理插件 · 版块化预设的变量结构（第 23 条起；规格书 §9.25）
// 用法：插件按预设清单把「_开头 + 各版块的 结构.js + _结尾」拼成一个酒馆助手脚本注入角色卡副本；z 由酒馆助手环境全局提供（Zod 4）。
// 每个版块往「结构」里加自己的几块；同一个版块在几套预设里是同一份文件（一字不差）。
// 对象的键是编号（char00003），名字写在「名称」里；新对象由模型先写临时键「新#1」，插件在执行前换成正式编号（core/uid.mjs）。
// 结构适配器的版本固定在某次提交（与插件规格书 §9.11 记录的版本一致），避免上游更新后行为突然改变。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js';

const 描述上限 = 300;   // 描述类字段最多字数，超出截断
const 短字上限 = 80;    // 一句话的字段（状态、现状、身份……）最多字数
const 主角编号 = 'char00000';

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const safeNum = (def = 0) => z.preprocess(v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : def;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : def;
  }
  return def;
}, z.number()).prefault(def);
const safeInt = (def = 0, lo = -Infinity) => safeNum(def).transform(n => Math.max(lo, Math.floor(n)));
const clampNum = (lo, hi, def = 0) => safeNum(def).transform(n => clamp(n, lo, hi));
const safeStr = (def = '') => z.preprocess(
  v => (typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : def)), z.string()).prefault(def);
const limitedStr = max => safeStr('').transform(s => (s.length > max ? s.slice(0, max) : s));
const safeBool = (def = false) => z.preprocess(v => {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === '是') return true;
  if (v === 'false' || v === '否') return false;
  return def;
}, z.boolean()).prefault(def);
const softEnum = (values, def) => z.preprocess(v => (values.includes(v) ? v : def), z.enum(values)).prefault(def);
const recordOf = item => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), item)).prefault({});
const listOf = item => z.preprocess(v => (Array.isArray(v) ? v : (typeof v === 'string' && v ? [v] : [])), z.array(item)).prefault([]);
// 字符串列表：去空、去重；写成一句话的也收成一项
const tags = () => listOf(safeStr('')).transform(l => Array.from(new Set(l.filter(Boolean))));
// 「名字 → 一句话」的小表（装扮的部位、势力的关系）
const textMap = (def = {}) => z.preprocess(v => (isPlainObject(v) ? v : def), z.record(z.string(), limitedStr(短字上限))).prefault(def);
// 「名字 → 数值」的小表（属性、防御）；「名字 → 当前、上限」的小表（资源）。战斗、通用规则两个版块共用
const numMap = () => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), safeNum(0))).prefault({});
const 限制计量 = value => {
  const 上限 = Math.max(0, value.上限);
  return { ...value, 上限, 当前: clamp(value.当前, 0, 上限) };
};
const meter = () => z.object({ 当前: safeNum(0), 上限: safeNum(0) }).prefault({}).transform(限制计量);
const meterMap = () => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), meter())).prefault({});
const 熟练度值 = ['新手', '学徒', '高手', '专家', '大师'];
// 可以空着的字段：没写就不出现在变量里（战斗版块的字段大多这样，空着的不占篇幅）。
// 模型写了空的（""、[]、{}、里面全是空、0、false 的小表，如 附属:{}、载量:{当前:0,上限:0}）也当没写，整栏去掉——实机里模型照签名把空栏也写上（第 24 条）。
// 单独一个 0、false 照留（属性点 0、已装备 false 是有意思的）。
const 空的 = v => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
  || (isPlainObject(v) && Object.values(v).every(x => 空的(x) || x === 0 || x === false));
// 用「undefined 或 原结构」两选一来接：Zod 3、4.1、4.4 都是空的就去掉（只写 s.optional() 时，4.1 会拿 s 自己的默认值补回来）
const 可选 = s => z.preprocess(v => (空的(v) ? undefined : v), z.union([z.undefined(), s])).optional();
// 「名字 → 数值」的小表（属性、防御、生理）：里面的 0 是真数值（防御 0、精力降到 0），不算空——整栏去掉的话，下一轮 delta 找不到路径（12-13 自检）。
// 只有 {}、""、[] 这类才当没写。
const 可选数表 = s => z.preprocess(v => (isPlainObject(v) ? (Object.keys(v).length ? v : undefined) : (空的(v) ? undefined : v)), z.union([z.undefined(), s])).optional();
// 几个版块都会加的字段用同一个定义（§9.25.13：同一个字段在所有版块里是同一种类型）
const 共用 = {
  等级: () => 可选(safeInt(1, 0)),        // 唯一的强弱刻度
  属性: () => 可选数表(numMap()),             // 名字 → 数值
  熟练度: () => 可选(softEnum(熟练度值, '新手')),
};
// @角色:简版
// 战斗版块的属性、资源常驻带默认值（第 26 条驾驶员定：模型不会主动补，量也不大）；卡里另有叫法时模型整栏 replace 成卡的名字
const 默认属性 = { 力量: 10, 敏捷: 10, 体质: 10, 精神: 10, 魅力: 10 };
const 默认资源 = { 生命: { 当前: 100, 上限: 100 }, 能量: { 当前: 50, 上限: 50 } };
// 写成空的、全是 0 的占位（{}、{生命:{当前:0,上限:0}}）回到默认值；上限不是 0 的照留（生命 0/100 是倒下了，不是占位）
const 常驻表 = (inner, def) => z.preprocess(v => (isPlainObject(v) && !空的(v) ? v : def), inner).prefault(def);
// @角色:全面向
// @角色:end

const 结构 = {};
// 块登记（第 24 条）：版块先登记「块」和字段，_结尾 统一拼成结构；后面的版块可以往前面版块登记过的块上加字段。
// 种类：record = 编号 → 对象（角色、物品……）；object = 单个对象（主角、当前场景）。收尾 = 拼好后再跑的整理（如物品数量归零当离场）。
const 块 = {};
const 定义块 = (名, 种类, 字段, 收尾) => { 块[名] = { 种类, 字段: { ...字段 }, 收尾: 收尾 ? [收尾] : [] }; };
const 加字段 = (名, 字段, 收尾) => {
  if (!块[名]) throw new Error(`变量结构：要加字段的块「${名}」还没有定义（版块的顺序不对？）`);
  Object.assign(块[名].字段, 字段); // 同名字段：两个版块写的是同一个定义，位置照第一次
  if (收尾) 块[名].收尾.push(收尾);
};
// 只补块上还没有的字段（通用规则的等级、属性、熟练度：装了战斗时用战斗版块的定义，属性带默认值）
const 补字段 = (名, 字段) => {
  if (!块[名]) throw new Error(`变量结构：要加字段的块「${名}」还没有定义（版块的顺序不对？）`);
  for (const [k, v] of Object.entries(字段)) if (!(k in 块[名].字段)) 块[名].字段[k] = v;
};
