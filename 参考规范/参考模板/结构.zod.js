// 由 参考规范/生成参考模板.mjs 从「必装」生成，别直接改这个文件；改 预设/版块/ 里的版块文件再重新生成。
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

结构.记事 = 记事;

// ── 版块「基础字段」（规格书 §9.25.9）：任何世界观都能用的方向性字段，方向全、深度浅 ──
// 每类对象都带核心字段（名称、公开名号、归属），常驻型另带「活跃」，角色另带「私人称呼」。
// 「实时」= 每轮可能变的字段；对象离场存档时记的是最后一次看到的样子。
// 三种对象（§9.25.8）：常驻型（角色、技能、物品、事项、载具）靠「活跃」离场；按需型（地点、势力、据点、群组）由插件按剧情放进、移出变量
// （§9.25.16，作者参数「按需: 是」）；引用型（世界、世界法则、特定名词）这一版先照常留在变量里，等收进图鉴做好后再切换。
const 状况值 = ['完好', '磨损', '受损', '损坏'];

const 当前场景 = z.object({
  当前世界: safeStr(''),         // 世界编号
  时间: safeStr(''),             // 纪元-年-月-日-周几-节日 时:分，没有的段留空
  当前地点: safeStr(''),         // 地点编号；主角在哪只看这一栏
  天气: limitedStr(短字上限),
  环境: limitedStr(描述上限),
}).prefault({});

const 世界 = z.object({
  ...核心字段,
  概要: limitedStr(短字上限),     // 类型或风格
  适用法则: tags(),              // 世界法则编号
  内容: limitedStr(描述上限),
}).prefault({});

const 世界法则 = z.object({
  ...核心字段,
  概要: limitedStr(短字上限),     // 一句话
  内容: limitedStr(描述上限),
}).prefault({});

const 主角 = z.object({
  ...核心字段,
  身份: limitedStr(短字上限),
  状态: limitedStr(短字上限),     // 实时：此刻的身体与处境
}).prefault({});

const 角色 = z.object({
  ...核心字段,
  私人称呼: tags(),              // 写明谁这么叫，如「小婉（师父叫）」
  ...活跃字段,
  身份: limitedStr(短字上限),
  与主角关系: limitedStr(短字上限),
  好感: clampNum(-100, 100, 0),
  外貌: limitedStr(描述上限),
  性格: limitedStr(描述上限),
  状态: limitedStr(短字上限),     // 实时
  所在地: safeStr(''),           // 实时：地点编号
  装扮: textMap({ 整体: '' }),     // 实时：部位 → 描述；必装默认只有「整体」
}).prefault({});

const 技能 = z.object({
  ...核心字段,
  ...活跃字段,
  描述: limitedStr(描述上限),
  定义: safeStr(''),             // 可选：图鉴里的定义编号，有就引用
}).prefault({});

const 物品 = z.object({
  ...核心字段,
  ...活跃字段,
  数量: safeInt(1, 0),
  描述: limitedStr(描述上限),
  状况: softEnum(状况值, '完好'),
  定义: safeStr(''),             // 可选：图鉴里的定义编号，有就引用
  容量: safeStr(''),             // 当容器用时：能装多少
  开启: softEnum(['', '未开启', '已开启'], ''), // 当容器用时；破损写进「状况」
}).prefault({}).transform(it => (it.数量 > 0 ? it : { ...it, 活跃: false })); // 数量归零当离场：存档、移出变量，不直接删

const 事项 = z.object({
  ...核心字段,
  ...活跃字段,
  类型: softEnum(['约定', '计划', '委托', '目标', '待办'], '待办'),
  关键对象: tags(),              // 编号
  触发时间: safeStr(''),         // 时间点；截止时间也算一种触发
  阶段: softEnum(['未开始', '进行中', '已完成', '已失败', '已取消'], '进行中'),
  进度: limitedStr(短字上限),
  描述: limitedStr(描述上限),
}).prefault({});

const 地点 = z.object({
  ...核心字段,                   // 归属写直接包含它的地点（或世界）
  层级: softEnum(['洲际', '疆域', '省际', '城市', '乡镇', '城区', '街道', '场所', '位置'], '场所'), // 插件按它选编号前缀
  描述: limitedStr(描述上限),
  关键元素: tags(),              // 几个短语，如「门口石狮」「后院古井」
  现状: limitedStr(短字上限),     // 实时
}).prefault({});

const 势力 = z.object({
  ...核心字段,                   // 归属写上级势力
  类型: limitedStr(短字上限),     // 门派、国家、商会……
  描述: limitedStr(描述上限),
  关系: textMap(),               // 对别的势力：势力编号 → 同盟、敌对……一句话
  现状: limitedStr(短字上限),     // 实时
}).prefault({});

const 据点 = z.object({
  ...核心字段,                   // 归属写主人
  类型: limitedStr(短字上限),
  所在地: safeStr(''),           // 地点编号
  描述: limitedStr(描述上限),
  人员: limitedStr(短字上限),     // 一句话：人数、大致构成
  现状: limitedStr(短字上限),     // 实时
}).prefault({});

const 群组 = z.object({
  ...核心字段,
  类型: limitedStr(短字上限),
  人数: safeInt(0, 0),           // 可以是估计值
  描述: limitedStr(描述上限),
  现状: limitedStr(短字上限),     // 实时
}).prefault({});

const 载具 = z.object({
  ...核心字段,                   // 归属写持有者
  ...活跃字段,
  类型: limitedStr(短字上限),
  描述: limitedStr(描述上限),
  状况: softEnum(状况值, '完好'), // 实时
  所在地: safeStr(''),           // 实时：地点编号
}).prefault({});

const 特定名词 = z.object({
  ...核心字段,                   // 归属写哪个群组或势力在用
  概要: limitedStr(短字上限),     // 使用场合
  内容: limitedStr(描述上限),     // 意思
}).prefault({});

Object.assign(结构, {
  当前场景,
  世界: recordOf(世界),
  世界法则: recordOf(世界法则),
  主角,
  角色: recordOf(角色),
  技能: recordOf(技能),
  物品: recordOf(物品),
  事项: recordOf(事项),
  地点: recordOf(地点),
  势力: recordOf(势力),
  据点: recordOf(据点),
  群组: recordOf(群组),
  载具: recordOf(载具),
  特定名词: recordOf(特定名词),
});

// 记事放在最后（面板、变量列表里先看当前场景和对象）
const { 记事: 记事块, ...其他块 } = 结构;
const Schema = z.object({ ...其他块, ...(记事块 ? { 记事: 记事块 } : {}) }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
