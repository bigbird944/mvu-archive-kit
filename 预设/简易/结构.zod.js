// MVU 变量库管理插件 · 预设「简易」的变量结构（v0.4）
// 用法：由插件作为酒馆助手脚本注入角色卡副本；z 由酒馆助手环境全局提供（Zod 4）。
// 特点：角色、物品、任务的键是编号（char00003、item00012、task00002），名字写在「名称」里；新对象由模型先写临时键「新#1」，
//       插件在执行前换成正式编号（见插件 core/uid.mjs）。字段名与「简易」的更新规则、适配配置一一对应。
//       记事（摘要、总结、大总结）三套预设共用同一段结构。
// 状态：只做过语法检查与字段对照；校验规则未在真实 SillyTavern 中运行验证。
// 结构适配器的版本固定在某次提交（与插件规格书 §9.11 记录的版本一致），避免上游更新后行为突然改变。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js';

const 描述上限 = 300;   // 单条描述最多字数，超出截断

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

const tags = () => listOf(safeStr('')).transform(l => Array.from(new Set(l.filter(Boolean))));

// 生命、体力这类数值：当前值夹在 0 和上限之间
// 初值只写在初始变量里，这里的 def 只在整块缺失时兜底；只给了当前值时，上限取同一个数
const meter = def => z.preprocess(v => {
  const o = isPlainObject(v) ? { ...v } : (typeof v === 'number' || typeof v === 'string' ? { 当前: v } : {});
  if (o.上限 === undefined && o.当前 !== undefined) o.上限 = o.当前;
  return o;
}, z.object({ 当前: safeNum(def), 上限: safeNum(def) }))
  .transform(m => ({ 当前: clamp(m.当前, 0, Math.max(0, m.上限)), 上限: Math.max(0, m.上限) }));

const 主角 = z.object({
  状态: limitedStr(描述上限),
  生命: meter(100).prefault({}),
  体力: meter(100).prefault({}),
  金钱: safeNum(0),
}).prefault({});

const 角色 = z.object({
  名称: safeStr(''),             // 键是编号，名字写这里；改名只改它，旧名进 别名
  别名: listOf(safeStr('')),     // 昵称、外号、代号；插件按它们触发召回
  身份: safeStr(''),
  与主角关系: safeStr(''),
  好感: clampNum(-100, 100, 0),
  状态: limitedStr(描述上限),
  位置: safeStr(''),
  在场: safeBool(true),          // 离场写 false，不要删除；插件据此存档
  描述: limitedStr(描述上限),
}).prefault({});

const 物品 = z.object({
  名称: safeStr(''),
  数量: safeInt(1, 0),
  归属: safeStr('主角'),          // 「主角」或某个角色的编号；角色存档时带走他的物品
  描述: limitedStr(描述上限),
}).prefault({});

const TASK_STATES = ['进行中', '已完成', '已失败', '已放弃'];
const 任务 = z.object({
  名称: safeStr(''),
  状态: softEnum(TASK_STATES, '进行中'),
  进度: safeStr(''),
  描述: limitedStr(描述上限),
}).prefault({});

// @记事:begin —— 这一段在「仅记录」「简易」「重型」三套结构里一字不差（test/run.mjs 会核对）
const 摘要上限 = 30;   // 规则要求攒到 10 条就合并成总结；这里只是防止模型一直不合并
const 总结 = z.object({
  名称: safeStr(''),              // 这一段的标题；键是编号
  时间范围: safeStr(''),
  内容: limitedStr(800),
  关键词: tags(),                 // 插件按它们触发召回
}).prefault({});
const 大总结 = z.object({
  名称: safeStr(''),              // 事件名；键是编号
  时间范围: safeStr(''),
  起因: limitedStr(400),
  经过: limitedStr(1200),
  结果: limitedStr(600),
  关键信息: listOf(limitedStr(200)).transform(l => l.filter(Boolean)),
  涉及: tags(),                   // 人物、地点、势力的名字
  关键词: tags(),                 // 插件按它们触发召回
}).prefault({});
const 记事 = z.object({
  摘要: listOf(limitedStr(300)).transform(l => l.filter(Boolean).slice(-摘要上限)),
  总结: recordOf(总结),
  大总结: recordOf(大总结),
}).prefault({});
// @记事:end

const Schema = z.object({
  世界: z.object({
    时间: safeStr(''),
    地点: safeStr(''),
    天气: safeStr(''),
    环境: limitedStr(描述上限),
  }).prefault({}),
  主角,
  角色: recordOf(角色),
  物品: recordOf(物品).transform(all => Object.fromEntries(Object.entries(all).filter(([, it]) => it.数量 > 0))), // 数量归零即删
  任务: recordOf(任务),
  记事,
}).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
