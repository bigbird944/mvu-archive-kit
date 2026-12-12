// MVU 变量库管理插件 · 版块化预设的变量结构（第 23 条起；规格书 §9.25）
// 用法：插件按预设清单把「_开头 + 各版块的 结构.js + _结尾」拼成一个酒馆助手脚本注入角色卡副本；z 由酒馆助手环境全局提供（Zod 4）。
// 每个版块往「结构」里加自己的几块；同一个版块在几套预设里是同一份文件（一字不差）。
// 对象的键是编号（char00003），名字写在「名称」里；新对象由模型先写临时键「新#1」，插件在执行前换成正式编号（core/uid.mjs）。
// 结构适配器的版本固定在某次提交（与插件规格书 §9.11 记录的版本一致），避免上游更新后行为突然改变。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js';

const 描述上限 = 300;   // 描述类字段最多字数，超出截断
const 短字上限 = 80;    // 一句话的字段（状态、现状、身份……）最多字数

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

const 结构 = {};
