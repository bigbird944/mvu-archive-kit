// MVU 变量库管理插件 · 预设「仅记录」的变量结构（v0.4）
// 只有 记事 一块：摘要（每轮一条）、总结（摘要攒够数量时合并）、大总结（一件事完成后写来龙去脉）。不记角色、物品这些状态。
// 总结、大总结的键是编号（sum00001、evt00001），新条目由模型先写临时键「新#1」，插件在执行前换成正式编号；
// 摘要、总结、大总结写完就由插件收进存档并清空（适配配置里的 inbox、notes），再由插件挑一部分放进提示词；未了结留在变量里。
// 用法：由插件作为酒馆助手脚本注入角色卡副本；z 由酒馆助手环境全局提供（Zod 4）。
// 状态：只做过语法检查与字段对照；校验规则未在真实 SillyTavern 中运行验证。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js';

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const safeStr = (def = '') => z.preprocess(
  v => (typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : def)), z.string()).prefault(def);
const limitedStr = (max = 400) => safeStr('').transform(s => (s.length > max ? s.slice(0, max) : s));
const recordOf = item => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), item)).prefault({});
const listOf = item => z.preprocess(v => (Array.isArray(v) ? v : (typeof v === 'string' && v ? [v] : [])), z.array(item)).prefault([]);
const tags = () => listOf(safeStr('')).transform(l => Array.from(new Set(l.filter(Boolean))));

// @记事:begin —— 这一段在「仅记录」「简易」「重型」三套结构里一字不差（test/run.mjs 会核对）
// 摘要、总结、大总结三栏只是投递口：模型写进来，插件收进存档后清空，再把该看的部分放进提示词。未了结留在变量里。
const 记事字 = (max, def = '') => z.preprocess(v => (typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : def)), z.string())
  .transform(s => (s.length > max ? s.slice(0, max) : s)).prefault(def);
const 记事表 = () => z.preprocess(v => (Array.isArray(v) ? v : (typeof v === 'string' && v ? [v] : [])), z.array(记事字(60)))
  .transform(l => Array.from(new Set(l.filter(Boolean)))).prefault([]);
const 记事栏 = item => z.preprocess(v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}), z.record(z.string(), item)).prefault({});
const 记事开关 = z.preprocess(v => (v === false || v === 'false' || v === '否' ? false : true), z.boolean()).prefault(true);
const 总结 = z.object({
  名称: 记事字(60),               // 这一段的标题；键是编号
  时间范围: 记事字(60),
  内容: 记事字(500),              // 走向和变化；规则要求 400 字以内
  关键词: 记事表(),
}).prefault({});
const 大总结 = z.object({
  名称: 记事字(60),               // 事件的正式名称；键是编号
  别称: 记事表(),                 // 其他叫法、代称；提到它们时插件放出全文
  时间范围: 记事字(60),
  关键对象: 记事表(),             // 这件事特有的对象的编号
  关联对象: 记事表(),             // 由插件按这段时间的摘要自动填
  来自: 记事字(40),               // 对应哪一条未了结（编号）
  起因: 记事字(150),
  经过: 记事字(450),
  结果: 记事字(200),
  影响: 记事字(200),
}).prefault({});
const 未了结 = z.object({
  名称: 记事字(40),
  起因: 记事字(100),
  进度: 记事字(100),
  关键点: 记事字(100),            // 只记已经呈现的客观事实
  关键对象: 记事表(),
  活跃: 记事开关,                 // 有了结果改成 false；插件存档后移出
}).prefault({});
const 记事 = z.object({
  摘要: z.preprocess(v => (Array.isArray(v) ? v : (typeof v === 'string' && v ? [v] : [])), z.array(记事字(200))).transform(l => l.filter(Boolean)).prefault([]),
  总结: 记事栏(总结),
  大总结: 记事栏(大总结),
  未了结: 记事栏(未了结),
}).prefault({});
// @记事:end

const Schema = z.object({ 记事 }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
