// @记事:begin
const 记事字 = (max, def = '') => z.preprocess(v => (typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : def)), z.string())
  .transform(s => (s.length > max ? s.slice(0, max) : s)).prefault(def);
const 记事表 = () => z.preprocess(v => (Array.isArray(v) ? v : (typeof v === 'string' && v ? [v] : [])), z.array(记事字(60)))
  .transform(l => Array.from(new Set(l.filter(Boolean)))).prefault([]);
const 记事栏 = item => z.preprocess(v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}), z.record(z.string(), item)).prefault({});
const 记事开关 = z.preprocess(v => (v === false || v === 'false' || v === '否' ? false : true), z.boolean()).prefault(true);
// @摘要:begin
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
// @摘要:end
const 未了结 = z.object({
  名称: 记事字(40),
  起因: 记事字(100),
  进度: 记事字(100),
  关键点: 记事字(100),            // 只记已经呈现的客观事实
  关键对象: 记事表(),
  活跃: 记事开关,                 // 有了结果改成 false；插件存档后移出
}).prefault({});
const 记事 = z.object({
  // @摘要:begin
  摘要: z.preprocess(v => (Array.isArray(v) ? v : (typeof v === 'string' && v ? [v] : [])), z.array(记事字(200))).transform(l => l.filter(Boolean)).prefault([]),
  总结: 记事栏(总结),
  大总结: 记事栏(大总结),
  // @摘要:end
  未了结: 记事栏(未了结),
  // @原生经历:begin
  经历: 记事栏(z.object({
    对象: 记事字(100), 来源: 记事字(10), 名称: 记事字(80), 世界: 记事字(100), 时间: 记事字(120),
    起因: 记事字(300), 经过: 记事字(600), 结果: 记事字(300),
    关联对象: 记事表(), 关联事件: 记事表(), 更正: 记事字(60),
  }).prefault({})),
  // @原生经历:end
}).prefault({});
// @记事:end

结构.记事 = 记事;
