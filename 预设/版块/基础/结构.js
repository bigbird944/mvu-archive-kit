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
