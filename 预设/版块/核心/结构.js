// ── 版块「核心」（规格书 §9.25.7）：每个对象都带的几栏 + 核心记事 ──
// 核心字段：名称、公开名号（代号、称号、外号、曾用名）、归属（直接所属的编号，列表）。
// 角色另有「私人称呼」（写明谁这么叫）；常驻型（角色、技能、物品、事项、载具）另有「活跃」（只存不读：false = 离场，插件移出变量、存档留着）。
const 编号表 = () => tags();
const 核心字段 = {
  名称: safeStr(''),             // 键是编号，名字写这里；改名只改它，旧名进 公开名号 当曾用名
  公开名号: tags(),              // 代号、称号、外号、曾用名；插件按它们认出对象
  归属: 编号表(),                // 直接所属的编号（地点的上级地点、角色所属的势力、物品的持有者），只写 1 级
};
const 活跃字段 = {
  活跃: safeBool(true),          // 离场、结束、用完时写 false，不要删除；插件把它移出变量（存档里一直有）
};

// @记事:begin —— 四套自带预设和原生附加共用的记事定义
// 摘要、总结、大总结、经历四栏只是投递口：模型写进来，插件收进存档后清空，再把该看的部分放进提示词。未了结留在变量里。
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
  经历: 记事栏(z.object({
    对象: 记事字(100), 来源: 记事字(10), 名称: 记事字(80), 世界: 记事字(100), 时间: 记事字(120),
    起因: 记事字(300), 经过: 记事字(600), 结果: 记事字(300),
    关联对象: 记事表(), 关联事件: 记事表(), 更正: 记事字(60),
  }).prefault({})),
}).prefault({});
// @记事:end

结构.记事 = 记事;
