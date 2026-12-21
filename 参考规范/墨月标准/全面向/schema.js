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

// 基础版块只保存所有预设都会用到的场景、对象和资料。
// 这里不放战斗、生活或成长字段，扩展版块只通过「加字段」补充它们。
const 状况值 = ['完好', '磨损', '受损', '损坏'];

定义块('当前场景', 'object', {
  当前世界: safeStr(''),         // 世界编号
  时间: safeStr(''),             // 纪元-年-月-日-周几-节日 时:分，没有的段留空
  当前地点: safeStr(''),         // 地点编号；主角在哪只看这一栏
  天气: limitedStr(短字上限),
  环境: limitedStr(描述上限),
});

定义块('世界', 'record', {
  ...核心字段,
  概要: limitedStr(短字上限),     // 类型或风格
  适用法则: tags(),              // 世界法则编号
  内容: limitedStr(描述上限),
});

定义块('世界法则', 'record', {
  ...核心字段,
  概要: limitedStr(短字上限),     // 一句话
  内容: limitedStr(描述上限),
});

定义块('主角', 'object', {
  编号: safeStr('char00000').transform(() => 'char00000'),
  ...核心字段,
  身份: limitedStr(短字上限),
  状态: limitedStr(短字上限),     // 实时：此刻的身体与处境
});

// 角色资料的可重复特征。名称、类别和说明保留语义，强度只在正文明确时填写。
const 角色特征条目 = () => z.preprocess(v => typeof v === "string" ? { 名称: v } : v, z.object({
  名称: z.string().trim().min(1).max(短字上限),
  类别: limitedStr(短字上限),
  强度: 可选(limitedStr(短字上限)),
  说明: 可选(limitedStr(描述上限)),
}).transform(o => 去掉空栏(o)));
const 角色特征列表 = () => 可选(listOf(角色特征条目()));
// 穿搭与绘图共用的玩家外观。仅记录玩家已确认的项目。
加字段('主角', {
  存在类型: 可选(limitedStr(短字上限)), 种族或类别: 可选(limitedStr(短字上限)),
  生理性别: 可选(limitedStr(短字上限)), 性别认同: 可选(limitedStr(短字上限)),
  年龄或存在时长: 可选(limitedStr(短字上限)), 体态: 可选(textMap()),
  外貌: 可选(limitedStr(描述上限)), 妆容: 可选(limitedStr(短字上限)), 风格: 角色特征列表(),
});
// 关系有方向。角色 A 对角色 B 的态度不能替代 B 对 A 的态度。
const 角色关系条目 = () => z.preprocess(v => typeof v === 'string' ? { 称谓: v } : v, z.object({
  称谓: 可选(limitedStr(短字上限)),
  态度: tags(),
  好感: 可选(clampNum(-100, 100, 0)),
  信任: 可选(clampNum(-100, 100, 0)),
  依赖: 可选(clampNum(-100, 100, 0)),
  亲密: 可选(clampNum(-100, 100, 0)),
  敌意: 可选(clampNum(-100, 100, 0)),
  恐惧: 可选(clampNum(-100, 100, 0)),
  立场: 可选(limitedStr(短字上限)),
  说明: 可选(limitedStr(描述上限)),
  最近变化: 可选(limitedStr(描述上限)),
}).transform(o => 去掉空栏(o)));
const 角色亲密资料 = () => z.object({
  性取向: 可选(limitedStr(短字上限)),
  亲密取向: 可选(limitedStr(短字上限)),
  性观念: 可选(limitedStr(描述上限)),
  两性观念: 可选(limitedStr(描述上限)),
  贞操观: 可选(limitedStr(描述上限)),
  性经验概况: 可选(limitedStr(描述上限)),
  偏好: tags(),
  边界: tags(),
  禁忌: tags(),
  同意原则: 可选(limitedStr(描述上限)),
  当前亲密状态: 可选(limitedStr(短字上限)),
}).transform(o => 去掉空栏(o));
const 角色特异点条目 = () => z.object({
  名称: z.string().trim().min(1).max(短字上限),
  类型: limitedStr(短字上限),
  描述: limitedStr(描述上限),
  影响: tags(),
  触发条件: 可选(limitedStr(描述上限)),
  可见性: 可选(limitedStr(短字上限)),
  活跃: safeBool(true),
}).transform(o => 去掉空栏(o));
const 角色特异点列表 = () => listOf(角色特异点条目());

定义块('角色', 'record', {
  ...核心字段,
  私人称呼: tags(),              // 写明谁这么叫，如「小婉（师父叫）」
  ...活跃字段,
  // 生命体基础资料。没有对应概念的存在可以留空，不强行套用人类字段。
  存在类型: 可选(limitedStr(短字上限)),
  种族或类别: 可选(limitedStr(短字上限)),
  生理性别: 可选(limitedStr(短字上限)),
  性别认同: 可选(limitedStr(短字上限)),
  性别表现: 可选(limitedStr(短字上限)),
  诞生时间: 可选(limitedStr(短字上限)),
  年龄或存在时长: 可选(limitedStr(短字上限)),
  出身: 可选(limitedStr(描述上限)),
  身份: limitedStr(短字上限),
  职业: 可选(limitedStr(短字上限)),
  社会地位: 可选(limitedStr(短字上限)),
  关系: z.record(z.string().regex(/^char\d{5,}$/), 角色关系条目()).prefault({}),
  // 身体、外观和当前装扮分开记录。
  体态: 可选(textMap()),
  外貌: limitedStr(描述上限),
  妆容: 可选(limitedStr(短字上限)),
  性格特征: 角色特征列表(),
  观念: 角色特征列表(),
  偏好: 角色特征列表(),
  习惯: 角色特征列表(),
  风格: 角色特征列表(),
  亲密与性: 可选(角色亲密资料()),
  特异点: 可选(角色特异点列表()),
  备注: 可选(limitedStr(描述上限)),
  状态: limitedStr(短字上限),     // 实时
  所在地: safeStr(''),           // 实时：地点编号
  装扮: textMap({ 整体: "" }),     // 生活版块会扩展为七个部位
});

// 仅在用新版结构解析旧数据时折叠旧字段。已有新版记录优先，任何一侧的原输入均不就地修改。
块.角色.预处理 = v => {
  if (!isPlainObject(v)) return v;
  const c = { ...v };
  const rel = isPlainObject(c.关系) ? { ...c.关系 } : {};
  if (c.与主角关系 || c.好感 != null) {
    const prev = rel[主角编号];
    rel[主角编号] = {
      ...(c.与主角关系 ? { 称谓: c.与主角关系 } : {}),
      ...(c.好感 != null ? { 好感: c.好感 } : {}),
      ...(typeof prev === 'string' ? { 称谓: prev } : prev),
    };
  }
  c.关系 = rel;
  if (c.性格 && !c.性格特征?.length) c.性格特征 = [{ 名称: '原性格', 类别: '概述', 说明: c.性格 }];
  if (c.喜好) {
    if (!c.偏好?.length) c.偏好 = ['喜欢','讨厌'].filter(k => c.喜好[k]).map(k => ({ 名称: String(c.喜好[k]).slice(0,80), 类别: k, ...(String(c.喜好[k]).length>80?{说明:c.喜好[k]}:{}) }));
    if (!c.习惯?.length && c.喜好.习惯) c.习惯 = [{ 名称: c.喜好.习惯, 类别: '日常' }];
  }
  delete c.与主角关系;
  delete c.好感;
  delete c.性格;
  delete c.喜好;
  return c;
};
块.角色.校验编号 = id => /^char\d{5,}$/.test(id);

定义块('技能', 'record', {
  ...核心字段,
  ...活跃字段,
  描述: limitedStr(描述上限),
  定义: safeStr(''),             // 可选：图鉴里的定义编号，有就引用
});

定义块('物品', 'record', {
  ...核心字段,
  ...活跃字段,
  数量: safeInt(1, 0),
  描述: limitedStr(描述上限),
  状况: softEnum(状况值, '完好'),
  定义: safeStr(''),             // 可选：图鉴里的定义编号，有就引用
  容量: safeStr(''),             // 当容器用时：能装多少
  开启: softEnum(['', '未开启', '已开启'], ''), // 当容器用时；破损写进「状况」
}, it => (it.数量 > 0 ? it : { ...it, 活跃: false })); // 数量归零当离场：存档、移出变量，不直接删

定义块('事项', 'record', {
  ...核心字段,
  ...活跃字段,
  类型: softEnum(['约定', '计划', '委托', '目标', '待办'], '待办'),
  关键对象: tags(),              // 编号
  触发时间: safeStr(''),         // 时间点；截止时间也算一种触发
  阶段: softEnum(['未开始', '进行中', '已完成', '已失败', '已取消'], '进行中'),
  进度: limitedStr(短字上限),
  描述: limitedStr(描述上限),
});

定义块('地点', 'record', {
  ...核心字段,                   // 归属写直接包含它的地点（或世界）
  层级: softEnum(['洲际', '疆域', '省际', '城市', '乡镇', '城区', '街道', '场所', '位置'], '场所'), // 插件按它选编号前缀
  描述: limitedStr(描述上限),
  关键元素: tags(),              // 几个短语，如「门口石狮」「后院古井」
  现状: limitedStr(短字上限),     // 实时
});

定义块('势力', 'record', {
  ...核心字段,                   // 归属写上级势力
  类型: limitedStr(短字上限),     // 门派、国家、商会……
  描述: limitedStr(描述上限),
  关系: textMap(),               // 对别的势力：势力编号 → 同盟、敌对……一句话
  现状: limitedStr(短字上限),     // 实时
});

定义块('据点', 'record', {
  ...核心字段,                   // 归属写主人
  类型: limitedStr(短字上限),
  所在地: safeStr(''),           // 地点编号
  描述: limitedStr(描述上限),
  人员: limitedStr(短字上限),     // 一句话：人数、大致构成
  现状: limitedStr(短字上限),     // 实时
});

定义块('群组', 'record', {
  ...核心字段,
  类型: limitedStr(短字上限),
  人数: safeInt(0, 0),           // 可以是估计值
  描述: limitedStr(描述上限),
  现状: limitedStr(短字上限),     // 实时
});

定义块('载具', 'record', {
  ...核心字段,                   // 归属写持有者
  ...活跃字段,
  类型: limitedStr(短字上限),
  描述: limitedStr(描述上限),
  状况: softEnum(状况值, '完好'), // 实时
  所在地: safeStr(''),           // 实时：地点编号
});

定义块('特定名词', 'record', {
  ...核心字段,                   // 归属写哪个群组或势力在用
  概要: limitedStr(短字上限),     // 使用场合
  内容: limitedStr(描述上限),     // 意思
});

// ── 版块「特质」（规格书 §9.25.10、§9.25.11）：血统、职业、天赋、体质这类长期的身份特点 ──
// 战斗、生活两个版块都要用（生活版块的「职业」也记成特质），单独成一块，战斗向、生活向都带（第 25 条从战斗版块拆出来）。
// 引用型：基本不变的设定资料，主角、角色身上只写编号。
加字段('主角', { 特质: 可选(tags()) });   // 特质编号
加字段('角色', { 特质: 可选(tags()) });
定义块('特质', 'record', {
  ...核心字段,
  类型: limitedStr(短字上限),       // 血统、职业、天赋、体质……
  概要: limitedStr(短字上限),
  内容: limitedStr(描述上限),
  效果: 可选(tags()),              // 效果编号（装了战斗版块才有「效果」这一类）
  来历: limitedStr(短字上限),
});

// ── 版块「战斗」（规格书 §9.25.10）：只记战斗时要知道的状态，不写计算规则（怎么算归通用规则版块） ──
// 往基础版块的块上加的字段都是「可选」：没写就不出现在变量里，空着的不占篇幅。
// 新加三类：状态效果（常驻，跟着中了它的人走）；效果、形态（引用型，这一版和世界法则一样先留在变量里）。
// 特质（主角、角色身上的特质编号和「特质」这一类）生活版块也用，第 25 条拆成单独的版块「特质」，战斗向、生活向都带。
const 士气值 = ['昂扬', '振奋', '平静', '动摇', '溃逃'];
const 立场值 = ['同伴', '友好', '中立', '敌对', '俘虏'];

// A. 战斗者：主角、角色通用（主角不写立场）
const 战斗者字段 = {
  等级: 共用.等级(),               // 唯一的强弱刻度；境界、阶位写进公开名号
  属性: 共用.属性(),
  资源: 可选数表(meterMap()),
  防御: 可选数表(numMap()),            // 名字 → 数值，默认物理、魔法
  士气: 可选(softEnum(士气值, '平静')),
  弱点: 可选(limitedStr(短字上限)),
  终止条件: 可选(limitedStr(短字上限)), // 什么情况下算倒下，默认「生命归零」
  当前形态: 可选(safeStr('')),      // 形态编号
  当前载具: 可选(safeStr('')),      // 载具编号；乘员由这一栏整理，不在载具上列
};
加字段('主角', 战斗者字段);
// F. 附属：召唤物、无人机、造物、集群（一只记成角色，一群记成群组），主人写在「归属」里
const 附属 = 可选(z.object({
  来源技能: safeStr(''),           // 技能编号
  到期: safeStr(''),               // 时间点
  维持代价: limitedStr(短字上限),
  行动: softEnum(['依附', '独立'], '依附'),
  消失后果: limitedStr(短字上限),
}).prefault({}));
加字段('角色', { ...战斗者字段, 立场: 可选(softEnum(立场值, '中立')), 附属 });

// C. 技能（战斗加）
加字段('技能', {
  熟练度: 共用.熟练度(),
  品质: 可选(limitedStr(短字上限)),
  类型: 可选(softEnum(['主动', '被动', '反应'], '主动')),
  标签: 可选(tags()),
  射程: 可选(limitedStr(短字上限)),
  范围: 可选(limitedStr(短字上限)),
  冷却: 可选(limitedStr(短字上限)),
  消耗: 可选(limitedStr(短字上限)),
  动作: 可选(softEnum(['主要', '次要', '免费', '特殊'], '主要')),
  需维持: 可选(safeBool(false)),
  维持代价: 可选(limitedStr(短字上限)),
  效果: 可选(tags()),              // 效果编号
});

// D. 物品（战斗加）：装备 = 归属在人（或载具、据点）身上、标了「已装备」的物品；弹药本身也是物品
加字段('物品', {
  品质: 可选(limitedStr(短字上限)),
  部位: 可选(limitedStr(短字上限)), // 部位或挂点
  已装备: 可选(safeBool(false)),
  标签: 可选(tags()),
  射程: 可选(limitedStr(短字上限)),
  伤害类型: 可选(limitedStr(短字上限)),
  防御加成: 可选数表(numMap()),        // 和战斗者的「防御」同一写法
  载量: 可选(z.object({ 当前: safeNum(0), 上限: safeNum(0), 单位: limitedStr(短字上限) }).prefault({}).transform(限制计量)), // 弹药、能源：发、次、小时
  可充能: 可选(safeBool(false)),
  兼容弹药: 可选(limitedStr(短字上限)),
  效果: 可选(tags()),              // 效果编号
});

// G. 群组（战斗加）：部队、杂兵（「史莱姆 × 3」）；人数用基础的「人数」，在干什么写「现状」
加字段('群组', {
  编制: 可选(safeInt(0, 0)),        // 满员多少
  实力: 可选(limitedStr(短字上限)),
  当前指令: 可选(limitedStr(短字上限)),
  状况: 可选(softEnum(['完好', '减员', '溃散', '全灭', '解散'], '完好')),
  士气: 可选(softEnum(士气值, '平静')),
  构成: 可选(textMap()),           // 子编制 → 数量和与主体不同的地方
  附属,
});

// H. 载具、据点（战斗加）：武装、防御设施 = 归属在它上面、标了「已装备」的物品
加字段('载具', {
  完整度: 可选(meter()),
  防御: 可选数表(numMap()),
  能源: 可选(meter()),              // 能源或燃料
  机动: 可选(limitedStr(短字上限)),
  驾驶要求: 可选(limitedStr(短字上限)),
});
加字段('据点', {
  完整度: 可选(meter()),
  防御: 可选数表(numMap()),
  能源: 可选(meter()),
});

// I. 当前场景（战斗加）：参战的按需型对象列在我方、敌方里，打仗期间一直留在变量里
加字段('当前场景', {
  战斗中: safeBool(false),
  回合: safeInt(0, 0),
  战况: limitedStr(短字上限),
  我方: tags(),                    // 编号
  敌方: tags(),                    // 编号
});

// J. 世界（引用型，战斗加）：这个世界有多危险的基准
加字段('世界', {
  冲突规模: 可选(softEnum(['无', '小冲突', '区域战争', '全面战争'], '无')),
  超凡浓度: 可选(softEnum(['无', '低', '中', '高'], '无')),
});

// B. 状态效果（常驻）：实例跟着人，归属写中了它的人；层数归零当结束
定义块('状态效果', 'record', {
  ...核心字段,
  ...活跃字段,
  类型: softEnum(['临时', '成长', '世界'], '临时'),
  倾向: softEnum(['增益', '减益', '中性'], '中性'),
  层数: safeInt(1, 0),
  来源: limitedStr(短字上限),       // 什么造成的：技能、物品、环境
  持续: limitedStr(短字上限),       // 「三回合」「到天亮」
  层数上限: 可选(safeInt(0, 0)),
  施加者: 可选(safeStr('')),        // 编号；打断施法者效果就断
  可见性: 可选(softEnum(['公开', '隐藏'], '公开')), // 隐藏：主角自己不知道
  需专注: 可选(safeBool(false)),
  效果: 可选(tags()),              // 效果编号
}, b => (b.层数 > 0 ? b : { ...b, 活跃: false }));

// E. 引用型：效果、形态（角色身上只写编号，内容从这里带出）；特质在版块「特质」里
定义块('效果', 'record', {
  ...核心字段,
  概要: limitedStr(短字上限),
  内容: limitedStr(描述上限),
  附加效果: tags(),                // 别的效果编号
});
定义块('形态', 'record', {
  ...核心字段,
  类型: softEnum(['变身', '殖装', '附体', '兽化', '特殊'], '变身'),
  概要: limitedStr(短字上限),
  媒介: limitedStr(短字上限),
  消耗: limitedStr(短字上限),
  冷却: limitedStr(短字上限),
  变化: limitedStr(描述上限),       // 属性和资源怎么变
  附带: tags(),                    // 附带的技能、装备编号
  内容: limitedStr(描述上限),
});

// ── 版块「生活」（规格书 §9.25.11）：过日子的感觉，只记能简单记的；加的栏目都可以空着 ──
// 往基础字段的块上加字段（大多「可选」：没写就不出现在变量里）；新加一类「传闻」（按需型，被提到时进变量，没人提了移出存档）。
// 共用的职业设定见「特质」。生理变化怎么算：变量规则里写了每小时大约降多少，正文怎么体现见通用规则的「生理变化」。
const 生理表 = () => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), clampNum(0, 100, 0))).prefault({});
const 装扮部位 = {};
// A. 生活者：主角、角色都有的几栏
const 生活者字段 = {
  装扮: textMap(装扮部位),           // 实时：部位 → 描述（和基础版块同一栏，生活版块默认七个部位）
  生理: 可选数表(生理表()),               // 名字 → 0~100，越高越好：默认饱腹、水分、精力、清洁
  心情: 可选(limitedStr(短字上限)),   // 实时
  心声: 可选(limitedStr(短字上限)),   // 实时：心里在想什么
  姿态与交互: 可选(limitedStr(短字上限)), // 实时：此刻在做什么、什么姿势
  自我认知: 可选(limitedStr(描述上限)),
  喜好: 可选(z.object({ 喜欢: limitedStr(短字上限), 讨厌: limitedStr(短字上限), 习惯: limitedStr(短字上限) }).prefault({})),
};
加字段('主角', 生活者字段);
const { 喜好: 主角喜好, ...角色生活字段 } = 生活者字段;
加字段('角色', {
  ...角色生活字段,
  同行状态: 可选(limitedStr(短字上限)), // 实时：同行、分头、等候……（在不在主角身边）
  最后互动摘要: 可选(limitedStr(短字上限)), // 离场时写一句，回来时接得上
});

// B. 事项：日程也记成事项（工资、房租、约会、考试）；触发时间用基础版块那一栏
加字段('事项', {
  重复: 可选(limitedStr(短字上限)),   // 每天、每周三、每月 1 号……
  地点: 可选(safeStr('')),            // 地点编号：事情在哪办
  提醒: 可选(limitedStr(短字上限)),   // 提前多久
});

// C. 居所 = 带生活字段的据点；房间记在据点里面，不建成独立对象
加字段('据点', {
  安全: 可选(limitedStr(短字上限)),
  入口: 可选(limitedStr(短字上限)),
  公共设施: 可选(tags()),
  房间: 可选(textMap()),              // 名字 → 一句话：「主卧：小婉住，双人床，整洁，锁门」
});

// D. 物品、载具
加字段('物品', {
  用途: 可选(limitedStr(短字上限)),
  来历: 可选(limitedStr(短字上限)),
});
加字段('载具', {
  能源: 可选(meter()),                // 能源或燃料：当前、上限（和战斗版块同一栏，放最前面：两个版块都装时位置一样）
  型号: 可选(limitedStr(短字上限)),
  标识: 可选(limitedStr(短字上限)),   // 牌照或标识
  外观: 可选(limitedStr(短字上限)),
  内饰: 可选(limitedStr(短字上限)),
  驾驶者: 可选(safeStr('')),          // 编号；乘员由角色的「当前载具」整理（装了战斗版块时）
  座位: 可选(safeInt(0, 0)),
  性能: 可选(textMap()),              // 极速、续航、载重 → 一句话
  来历: 可选(limitedStr(短字上限)),
});

// G. 当前场景（生活加）：日期、周几、节日都写在「时间」里，不另设栏；世界现状随剧情慢慢变，模型每轮能改
加字段('当前场景', {
  温度: limitedStr(短字上限),
  经过天数: safeInt(0, 0),
  世界现状: z.object({ 秩序: limitedStr(短字上限), 风气: limitedStr(短字上限), 民意: limitedStr(短字上限) }).prefault({}),
});

// H. 世界、世界法则（引用型，生活加）
加字段('世界', {
  时代背景: 可选(limitedStr(短字上限)),
  科技水平: 可选(limitedStr(短字上限)),
  社会风气: 可选(limitedStr(短字上限)), // 基准；现状看当前场景的世界现状
});
加字段('世界法则', {
  生效范围: 可选(limitedStr(短字上限)),
  影响对象: 可选(limitedStr(短字上限)),
  执行强度: 可选(limitedStr(短字上限)),
  到期: 可选(safeStr('')),            // 时间点：「全城宵禁三天」这类临时规定
});

// F. 传闻（按需型）：新闻、传闻、怪谈合在一类；归属写在哪儿传（地点、势力）
定义块('传闻', 'record', {
  ...核心字段,
  类型: softEnum(['新闻', '传闻', '怪谈'], '传闻'),
  渠道: softEnum(['官方', '民间'], '民间'),
  褒贬: softEnum(['正面', '负面', '中性'], '中性'),
  来源: limitedStr(短字上限),
  内容: limitedStr(描述上限),
  可信度: softEnum(['传闻', '可信', '已证实', '已证伪'], '传闻'),
  传播范围: limitedStr(短字上限),
  热度: softEnum(['低', '中', '高'], '中'), // 实时
});

// ── 版块「通用规则」（规格书 §9.25.12）：可选的一块，定「怎么算」（玩法规则在 玩法/ 里，发给写正文的模型），这里只加几个算成长要用的字段 ──
// 必装、战斗向、生活向都能叠。等级、属性、熟练度和战斗版块用同一个名字：装了战斗时用战斗版块的定义（属性常驻带默认值，第 26 条），这里只补没有的。
补字段('主角', {
  等级: 共用.等级(),
  属性: 共用.属性(),
});
补字段('角色', { 等级: 共用.等级() });
加字段('主角', {
  经验: 可选(z.object({ 当前: safeInt(0, 0), 升级所需: safeInt(100, 0) }).prefault({})),
  属性点: 可选(safeInt(0, 0)),     // 还没分配的；怎么分由玩家决定
});
补字段('技能', {
  熟练度: 共用.熟练度(),
});
加字段('技能', {
  经验: 可选(safeInt(0, 0)),       // 用一次加 1，到 15、45、95、175 升熟练度
});
加字段('势力', {
  声望: 可选(clampNum(-100, 100, 0)), // 对主角
});

// 登记过的块拼成结构（按登记的先后）；可选字段去掉以后键还在（值是 undefined），先删掉，变量里看不到空栏
const 去掉空栏 = o => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
for (const [名, b] of Object.entries(块)) {
  const 字段 = Object.hasOwn(b.字段, '编号')
    ? { 编号: b.字段.编号, ...Object.fromEntries(Object.entries(b.字段).filter(([k]) => k !== '编号')) }
    : b.字段;
  let o = z.object(字段);
  if (b.校验编号) o = o.strict();
  o = o.prefault({}).transform(去掉空栏);
  for (const f of b.收尾) o = o.transform(f);
  if (b.预处理) o = z.preprocess(b.预处理, o);
  结构[名] = b.种类 === 'record' ? recordOf(o) : o;
  if (b.校验编号) 结构[名] = 结构[名].refine(entries => Object.keys(entries).every(b.校验编号), '角色编号格式错误');
  if (名 === '角色') 结构[名] = 结构[名].refine(
    entries => !Object.hasOwn(entries, 'char00000'), 'char00000 是主角的固定编号，请在主角下更新，普通角色从 char00001 起。');
}
// 记事放在最后（面板、变量列表里先看当前场景和对象）
const { 记事: 记事块, ...其他块 } = 结构;
export const Schema = z.object({ ...其他块, ...(记事块 ? { 记事: 记事块 } : {}) }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
