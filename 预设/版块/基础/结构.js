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

// @角色:简版
定义块('角色', 'record', {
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
  装扮: textMap({ 整体: "" }),     // 生活版块会扩展为七个部位
});

// @角色:全面向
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

// @角色:end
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
