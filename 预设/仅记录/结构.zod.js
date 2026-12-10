// MVU 变量库管理插件 · 预设「仅记录」的变量结构（v0.4）
// 只有 记事 一块：摘要（每轮一条）、总结（摘要攒够数量时合并）、大总结（一件事完成后写来龙去脉）。不记角色、物品这些状态。
// 总结、大总结的键是编号（sum00001、evt00001），新条目由模型先写临时键「新#1」，插件在执行前换成正式编号；
// 条数超出时，较早的由插件存档后移出变量（适配配置里的 keepLatest），以后提到名称或关键词时再放回提示词。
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

const Schema = z.object({ 记事 }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
