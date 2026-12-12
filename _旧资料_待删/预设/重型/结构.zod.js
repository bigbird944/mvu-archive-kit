// MVU 变量库管理插件 · 预设「重型」的变量结构（第二版，通用化）
// 来源：角色卡「轮回空间」的 MVU 结构 + 角色卡「通用真实向跑团RPG系统」的表格分法（人物／同伴、派系、地点、
//       基地、载具、部队、情报、任务、归档），合并后按「不管什么世界观都能用」重新取舍。
// 取舍原则：
//   1. 不留任何要靠规则集或计算脚本才成立的字段：派生数值、多部位伤害、耐久百分比、负重体积、能耗、
//      战斗回合计数、探索度、完整度等一律删掉或改成一句话的文字。
//   2. 不规定世界观专有的名词：属性叫什么、资源有哪几种（生命、法力、理智……）、货币叫什么，都由卡自己起名。
// 编号：角色、群体、势力、地点、据点、载具、任务、情报 的键是编号（char00003 这样），名字写在「名称」里；
//       新对象由模型先写临时键「新#1」，插件在执行前换成正式编号。人物身上的技能、装备等仍按名字做键。
//   3. 留下的数字只有三类：模型能直接加减的（数量、货币、好感、声望、经验），有上下限的（资源），以及等级。
//      结构只做「夹在范围内」这一件事，不做任何换算。
//   4. 存档插件需要的字段保留：别名、活跃（每种对象都有，离场的开关）、归属、状态。
//   5. 同一件事只存一处：谁在据点、谁在载具上，看角色的 位置，不另存名单；强弱只用 等级 一个刻度。
// 配套的《通用规则》（检定、熟练度、升级）是另一份可选文字，不装也不影响这份结构。
// 用法：由插件作为酒馆助手脚本注入角色卡副本；z 由酒馆助手环境全局提供（Zod 4）。
// 状态：只做过语法检查与字段对照；校验规则未在真实 SillyTavern 中运行验证。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js';

const 描述上限 = 400;    // 单条描述最多字数，超出截断

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const toNum = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v.trim()); return Number.isFinite(n) ? n : null; }
  return null;
};

const safeNum = (def = 0) => z.preprocess(v => { const n = toNum(v); return n === null ? def : n; }, z.number()).prefault(def);
const safeInt = (def = 0, lo = -Infinity) => safeNum(def).transform(n => Math.max(lo, Math.floor(n)));
const clampNum = (lo, hi, def = 0) => safeNum(def).transform(n => clamp(n, lo, hi));
const safeStr = (def = '') => z.preprocess(
  v => (typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : def)), z.string()).prefault(def);
const limitedStr = (max = 描述上限) => safeStr('').transform(s => (s.length > max ? s.slice(0, max) : s));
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

// 资源：生命、法力、理智、体力……名字由卡自己起。只保证 0 ≤ 当前 ≤ 上限；只写了当前时，上限取同一个数。
const 资源 = z.preprocess(v => {
  const o = isPlainObject(v) ? { ...v } : { 当前: v };
  const cur = toNum(o.当前), max = toNum(o.上限);
  if (max === null) o.上限 = cur === null ? 0 : cur;
  if (cur === null) o.当前 = o.上限;
  return o;
}, z.object({ 当前: safeNum(0), 上限: safeNum(0) }))
  .transform(m => ({ 当前: clamp(m.当前, 0, Math.max(0, m.上限)), 上限: Math.max(0, m.上限) })).prefault({});

// ── 挂在主角、角色身上的东西 ──
const 状态效果 = z.object({
  类别: softEnum(['增益', '减益', '中性'], '中性'),
  效果: limitedStr(),
  持续: safeStr(''),             // 例如「到天亮」「三天」「直到解除」
  来源: safeStr(''),
}).prefault({});

const 熟练度档 = ['新手', '学徒', '高手', '专家', '大师'];
const 技能 = z.object({           // 练出来的本事，有熟练度
  关联属性: safeStr(''),          // 属性表里的一个名字；没有属性的卡留空
  熟练度: softEnum(熟练度档, '新手'),
  经验: safeInt(0, 0),            // 只在用《通用规则》时才需要动
  说明: limitedStr(),
}).prefault({});

const 能力 = z.object({           // 天赋、异能、法术、植入、血统……不按熟练度算的特殊本事
  来源: safeStr(''),
  类型: softEnum(['主动', '被动'], '主动'),
  效果: limitedStr(),
  代价: safeStr(''),              // 消耗、冷却、副作用，写成一句话
  限制: safeStr(''),
}).prefault({});

const 装备 = z.object({
  部位: safeStr(''),
  已装备: safeBool(true),
  品质: safeStr(''),
  状况: softEnum(['完好', '磨损', '受损', '损坏'], '完好'),
  效果: limitedStr(),
  描述: limitedStr(),
}).prefault({});

const 道具 = z.object({
  类型: safeStr(''),
  数量: safeInt(1, 0),
  效果: limitedStr(),
  存放: safeStr(''),              // 随身、背包、某个据点、某辆载具
}).prefault({});
const 道具栏 = recordOf(道具).transform(all => Object.fromEntries(Object.entries(all).filter(([, it]) => it.数量 > 0))); // 数量归零即删

// 主角和角色共用的「能做什么、带着什么」
const 身体与本事 = {
  等级: safeInt(1, 0),            // 唯一的强弱刻度；世界观里的境界、阶位等称号写进 身份
  属性: recordOf(safeNum(0)),     // 属性名 → 数值；名字由卡定
  资源: recordOf(资源),           // 资源名 → { 当前, 上限 }
  状态: limitedStr(),             // 一句话写当前的身体与处境
  状态效果: recordOf(状态效果),
  技能: recordOf(技能),
  能力: recordOf(能力),
  装备: recordOf(装备),
  道具: 道具栏,
  外貌: limitedStr(),
  着装: limitedStr(),
};

// ── 各大块 ──
const 世界 = z.object({
  名称: safeStr(''),
  时间: safeStr(''),
  地点: safeStr(''),              // 主角现在在哪；地点本身的资料记在「地点」里
  环境: limitedStr(),             // 天气、周围环境、眼下的危险，一两句话
  物价: limitedStr(),             // 货币叫什么、几样东西大概多少钱，给个参照
  法则: tags(),                   // 这个世界特有的硬规则，每条一句话
  主线: z.object({ 当前阶段: safeStr(''), 下一节点: safeStr('') }).prefault({}),
}).prefault({});

const 主角 = z.object({
  姓名: safeStr(''),
  种族: safeStr(''),
  性别: safeStr(''),
  年龄: safeStr(''),
  身份: tags(),
  经验: z.object({ 当前: safeInt(0, 0), 升级所需: safeInt(100, 1) }).prefault({}),
  属性点: safeInt(0, 0),
  ...身体与本事,
  货币: recordOf(safeNum(0)),     // 货币名 → 数量
}).prefault({});

const 角色 = z.object({
  名称: safeStr(''),             // 键是编号，名字写这里
  别名: tags(),                   // 昵称、外号、代号；插件按它们触发召回
  活跃: safeBool(true),           // 离开、死亡、不再出场时写 false，不要删除；用户发出下一条消息时插件把它移出变量（存档里一直有）
  立场: softEnum(['同伴', '友好', '中立', '敌对', '俘虏'], '中立'),
  所属势力: safeStr(''),
  种族: safeStr(''),
  性别: safeStr(''),
  年龄: safeStr(''),
  身份: tags(),
  ...身体与本事,
  性格: limitedStr(),
  位置: safeStr(''),
  好感度: clampNum(-100, 100, 0),
  信任度: clampNum(0, 100, 0),
  态度: limitedStr(),             // 对主角的态度、心里的打算、接下来想做什么
  背景: limitedStr(),
  弱点: limitedStr(),
  最后互动: limitedStr(),         // 离场时写一句，回来时接得上
}).prefault({});

const 群体 = z.object({           // 以「一群」为单位行动的：部队、手下、召唤物、兽群、船员
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  别名: tags(),
  类型: safeStr(''),
  归属: safeStr('主角'),          // 「主角」、某个角色或某个势力的名字；主人存档时一起带走
  人数: safeInt(1, 0),
  编制: safeInt(0, 0),            // 满员是多少；不讲究编制的写 0
  实力: limitedStr(),             // 整体强弱、擅长什么、怕什么
  位置: safeStr(''),
  当前指令: safeStr(''),
  状况: softEnum(['完好', '减员', '溃散', '全灭', '解散'], '完好'),
  描述: limitedStr(),
}).prefault({});

const 势力 = z.object({
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  别名: tags(),
  定位: safeStr(''),              // 是什么样的组织、想要什么
  实力: limitedStr(),
  首领: safeStr(''),
  声望: clampNum(-100, 100, 0),   // 主角在这个势力里的声望
  态度: limitedStr(),             // 它公开怎么对待主角
  主角身份: safeStr(''),          // 主角在里面的职位；不在其中留空
  已知事件: limitedStr(),         // 这个势力已经知道的、和主角有关的事
  隐秘事件: limitedStr(),         // 主角做了、但这个势力还不知道的事；曝光前不要影响声望和态度
  动向: safeStr(''),
  状态: softEnum(['活跃', '已解散', '已合并'], '活跃'),
  描述: limitedStr(),
}).prefault({});

const 地点 = z.object({
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  别名: tags(),
  上级: safeStr(''),              // 它在哪个更大的地方里面；最顶层留空
  层级: safeStr(''),              // 例如 世界、大区、城市、建筑、房间
  归属: safeStr(''),              // 哪个势力的地盘
  危险: safeStr(''),
  资源: limitedStr(),             // 这里能找到、能买到什么
  进入条件: safeStr(''),
  状态: softEnum(['正常', '封锁', '损毁', '已占领', '已消失'], '正常'),
  描述: limitedStr(),
  隐情: limitedStr(),             // 主角还不知道的事；模型可见，不要在正文里直接说破
}).prefault({});

const 据点 = z.object({           // 主角一方拥有、长期使用的地方
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  别名: tags(),
  类型: safeStr(''),
  所在地: safeStr(''),
  归属: safeStr('主角'),
  状态: softEnum(['使用中', '闲置', '已失去'], '使用中'),  // 被夺走、毁掉、卖掉、放弃写「已失去」，不要删除
  状况: limitedStr(),             // 一句话：是否完好、缺什么、有什么隐患
  设施: recordOf(z.object({ 功能: safeStr(''), 状况: safeStr('') }).prefault({})),
  库存: 道具栏,
  描述: limitedStr(),
}).prefault({});

const 载具 = z.object({
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  别名: tags(),
  类型: safeStr(''),
  归属: safeStr('主角'),          // 主人存档时一起带走
  所在地: safeStr(''),
  状态: softEnum(['可用', '停用', '已失去'], '可用'),      // 彻底损毁、被夺走、卖掉写「已失去」，不要删除
  状况: limitedStr(),             // 一句话：损伤、燃料或能源还剩多少
  改装: recordOf(z.object({ 效果: limitedStr() }).prefault({})),
  载货: 道具栏,
  描述: limitedStr(),
}).prefault({});

const 任务 = z.object({
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  类型: safeStr(''),              // 例如 主线、支线、委托、约定
  委托方: safeStr(''),
  目标: limitedStr(),
  奖励: safeStr(''),
  期限: safeStr(''),
  进度: safeStr(''),
  状态: softEnum(['进行中', '可交付', '已完成', '已失败', '已放弃'], '进行中'),
  隐情: limitedStr(),
}).prefault({});

const 情报 = z.object({
  名称: safeStr(''),
  活跃: safeBool(true),           // 不再需要留在变量里时写 false（见更新规则「离场」）
  类别: softEnum(['情报', '传闻', '公告', '线索'], '情报'),
  来源: safeStr(''),
  可信度: softEnum(['已证实', '存疑', '谣言'], '存疑'),
  时效: softEnum(['生效中', '待验证', '已过期'], '生效中'),
  关联: tags(),                   // 涉及的角色、势力、地点的名字
  内容: limitedStr(),
}).prefault({});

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

const Schema = z.object({
  世界,
  主角,
  角色: recordOf(角色),
  群体: recordOf(群体),
  势力: recordOf(势力),
  地点: recordOf(地点),
  据点: recordOf(据点),
  载具: recordOf(载具),
  任务: recordOf(任务),
  情报: recordOf(情报),
  记事,
}).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
