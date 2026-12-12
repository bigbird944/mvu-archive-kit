// MVU 变量库管理插件 · 预设「UniPhone」（方案二）的变量结构
// 内容：小手机的 15 个顶层数据区全部认得（都是可选的，不会凭空补键）。
//   本预设的初始变量和更新规则只用到其中不靠小手机也成立的 12 个区；
//   配方、系统、ero_power 三个区由小手机的 APP 维护，等装上小手机后由它自己补上，结构这边已经留好位置。
// 来源与授权：变量结构照搬自 ST-UniPhone（通用小手机）v1.2.1（提交 54bf570）的「UniPhone Zod Schema」，
//   原作者 MTTT.Sir。已获原作者许可把变量结构加入本插件并署名；原作者在仓库页声明 UniPhone 完全开源、可随意魔改，
//   修改按此办理；本插件禁止这部分的商业使用（见 LICENSE 第六条）。
//   原帖：https://discord.com/channels/1134557553011998840/1579025355908579479
//   仓库：https://github.com/LiarMTTT/ST-UniPhone
//   两条标记线之间的内容是原文，只去掉了外层缩进，一个字段都没改；要跟进小手机的新版本时，整段替换即可。
// 和原版的差别：原版自己从网上加载结构适配器并带一套离线兜底；这里改用本插件统一的固定版本适配器，不带离线兜底。
// 用法：由插件作为酒馆助手脚本注入角色卡副本；z 由酒馆助手环境全局提供。
// 状态：语法检查通过；在 Zod 3 下实际跑过校验（原版声明兼容 Zod 3 和 4）；未在真实 SillyTavern 中运行验证。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource@a796a5da2cc5993182d2ed44ddefac156e11af1c/dist/util/mvu_zod.js';

const Z = z.z && typeof z.z.object === 'function' ? z.z : z;

// ── UniPhone 原结构开始 ──
function looseObj(shape) {
  return typeof Z.looseObject === 'function' ? Z.looseObject(shape) : Z.object(shape).passthrough();
}

function rec(valSchema) {
  return Z.record(Z.string(), valSchema);
}

function clampNum(min, max) {
  return Z.preprocess(function (v) {
    if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
    return v;
  }, Z.number().refine(Number.isFinite, { message: '须为有限数字' }).transform(function (n) {
    var x = n;
    if (min != null && x < min) x = min;
    if (max != null && x > max) x = max;
    return x;
  }));
}

function coerceBool() {
  return Z.preprocess(function (v) {
    if (typeof v === 'string') {
      var t = v.trim().toLowerCase();
      if (t === 'true') return true;
      if (t === 'false') return false;
    }
    return v;
  }, Z.boolean());
}

var Str = Z.string();
var StrOrNum = Z.union([Z.string(), Z.number().refine(Number.isFinite, { message: '须为有限数字' })]);
var StrList = Z.array(Z.string());
var TagsOrStr = Z.union([Z.array(Z.string()), Z.string()]);
var AnyRecord = rec(Z.unknown());

// 7 槽衣着对象（兼容旧文字字符串）
var OutfitSchema = Z.union([
  looseObj({
    上装: Str.optional(),
    下装: Str.optional(),
    内衣: Str.optional(),
    内裤: Str.optional(),
    袜子: Str.optional(),
    鞋子: Str.optional(),
    配饰: Str.optional(),
  }),
  Str,
]);

// 1. 环境
var ScheduleItemSchema = Z.union([
  StrList,
  looseObj({
    内容: Str.optional(),
    时间: StrOrNum.optional(),
    倒计时: StrOrNum.optional(),
    进度: StrOrNum.optional(),
  }),
  Str,
]);

var EnvSchema = looseObj({
  日期: Str.optional(),
  时间: StrOrNum.optional(),
  当前时间: StrOrNum.optional(),
  经过天数: clampNum(0, 999999).optional(),
  当前位置: Str.optional(),
  所在位置: looseObj({
    国家: Str.optional(),
    省份: Str.optional(),
    城市: Str.optional(),
    区域: Str.optional(),
    具体地点: Str.optional(),
    建筑: Str.optional(),
    楼层: StrOrNum.optional(),
    空间: Str.optional(),
    层位: StrOrNum.optional(),
    岛屿: Str.optional(),
  }).optional(),
  天气: Str.optional(),
  温度: StrOrNum.optional(),
  环境描述: Str.optional(),
  环境状况: AnyRecord.optional(),
  近期节日: Str.optional(),
  日程: rec(ScheduleItemSchema).optional(),
});

// 2. 雷达系统
var RadarItemSchema = looseObj({
  名称: Str.optional(),
  目标类型: Str.optional(),
  信号强度: StrOrNum.optional(),
  方位: Str.optional(),
  归属: Str.optional(),
  描述: Str.optional(),
  备注: Str.optional(),
});
var RadarSchema = rec(RadarItemSchema);

// 3. user（主角自身）
var UserSchema = looseObj({
  姓名: Str.optional(),
  性别: Str.optional(),
  年龄: StrOrNum.optional(),
  性别年龄: Str.optional(),
  身份: Str.optional(),
  身份背景: Str.optional(),
  背景: Str.optional(),
  外貌: Str.optional(),
  外貌身材: Str.optional(),
  当前穿着: OutfitSchema.optional(),
  衣着: OutfitSchema.optional(),
  状态: Z.union([Str, AnyRecord]).optional(),
  体力: clampNum(0, 100).optional(),
  饱腹值: clampNum(0, 100).optional(),
  水分值: clampNum(0, 100).optional(),
  洁净值: clampNum(0, 100).optional(),
  现金: clampNum(0, null).optional(),
  存款: clampNum(0, null).optional(),
  核心属性: rec(clampNum(0, 999)).optional(),
});

// 4. 角色档案
var CharStateSchema = Z.union([
  looseObj({
    姿态与交互: Str.optional(),
    当前状态: Str.optional(),
    体力值: clampNum(0, 100).optional(),
    饱腹值: clampNum(0, 100).optional(),
    水分值: clampNum(0, 100).optional(),
    洁净值: clampNum(0, 100).optional(),
  }),
  Str,
]);

var CharEntrySchema = looseObj({
  姓名: Str.optional(),
  角色类型: Str.optional(),
  羁绊标签: coerceBool().optional(),
  年龄: StrOrNum.optional(),
  身份: Str.optional(),
  与user的关系: Str.optional(),
  同行状态: Z.union([Str, coerceBool()]).optional(),
  自我认知: Str.optional(),
  心声: Str.optional(),
  好感度: clampNum(-1000, 1000).optional(),
  外貌描写: Str.optional(),
  身高: StrOrNum.optional(),
  颜值评分: clampNum(0, 100).optional(),
  衣着: OutfitSchema.optional(),
  当前穿着: OutfitSchema.optional(),
  位置: Str.optional(),
  状态: CharStateSchema.optional(),
  变量冻结: coerceBool().optional(),
  冻结原因: Str.optional(),
  冻结时间: StrOrNum.optional(),
  最后互动摘要: Str.optional(),
  最后已知位置: Str.optional(),
  备注: Str.optional(),
});
var CharactersSchema = rec(CharEntrySchema);

// 5. 资产库
var AssetItemSchema = looseObj({
  名称: Str.optional(),
  类型: Str.optional(),
  数量: clampNum(0, null).optional(),
  品质: Str.optional(),
  状态: Str.optional(),
  归属: Str.optional(),
  当前位置: Str.optional(),
  标签: TagsOrStr.optional(),
  描述: Str.optional(),
});
var AssetsSchema = looseObj({
  物品: rec(AssetItemSchema).optional(),
  容器: looseObj({
    随身: StrList.optional(),
    仓储: rec(StrList).optional(),
    放置: rec(StrList).optional(),
  }).optional(),
  流转记录: AnyRecord.optional(),
});

// 6. 居所
var BedSchema = looseObj({
  对应角色名: Str.optional(),
  床位类型: Str.optional(),
  使用状态: Str.optional(),
  储物: Z.unknown().optional(),
  备注: Str.optional(),
});
var RoomSchema = looseObj({
  房间类型: Str.optional(),
  用途: Str.optional(),
  空间布局: Str.optional(),
  床位: rec(BedSchema).optional(),
  人员: TagsOrStr.optional(),
  整洁度: StrOrNum.optional(),
  隐私等级: StrOrNum.optional(),
  舒适度: StrOrNum.optional(),
  氛围: Str.optional(),
  门禁状态: Str.optional(),
  设施: Z.unknown().optional(),
  储物: Z.unknown().optional(),
  待办事项: Z.unknown().optional(),
  房间状态: Str.optional(),
  状态: Str.optional(),
  备注: Str.optional(),
});
var HomeEntrySchema = looseObj({
  居所类型: Str.optional(),
  所在位置: Str.optional(),
  居住状态: Str.optional(),
  安全等级: StrOrNum.optional(),
  入口列表: TagsOrStr.optional(),
  房间: rec(RoomSchema).optional(),
  公共设施: Z.unknown().optional(),
  备注: Str.optional(),
});
var HomesSchema = rec(HomeEntrySchema);

// 7. 载具
var FuelOrBatterySchema = looseObj({
  类型: Str.optional(),
  余量: StrOrNum.optional(),
  容量: StrOrNum.optional(),
  百分比: clampNum(0, 100).optional(),
});
var VehicleEntrySchema = looseObj({
  载具类型: Str.optional(),
  品牌型号: Str.optional(),
  车牌: Str.optional(),
  所在位置: Str.optional(),
  移动状态: Str.optional(),
  能源: Str.optional(),
  燃油: FuelOrBatterySchema.optional(),
  电池: FuelOrBatterySchema.optional(),
  耐久: StrOrNum.optional(),
  性能: looseObj({
    极速: StrOrNum.optional(),
    续航: StrOrNum.optional(),
    载物: StrOrNum.optional(),
  }).optional(),
  外观: looseObj({
    颜色: Str.optional(),
    涂装特征: Str.optional(),
  }).optional(),
  内饰: looseObj({
    风格: Str.optional(),
    配置: Str.optional(),
  }).optional(),
  驾驶者: Str.optional(),
  当前乘员: TagsOrStr.optional(),
  座位详情: AnyRecord.optional(),
  储物空间: Z.unknown().optional(),
  维护状态: Str.optional(),
  购入来源: Str.optional(),
  备注: Str.optional(),
});
var VehiclesSchema = rec(VehicleEntrySchema);

// 8. 配方（锻造）
var RecipeEntrySchema = looseObj({
  名称: Str.optional(),
  类型: Str.optional(),
  描述: Str.optional(),
  解锁状态: Z.union([Str, coerceBool()]).optional(),
  输入: looseObj({
    材料: Z.unknown().optional(),
    工具: Z.unknown().optional(),
    条件: Z.unknown().optional(),
  }).optional(),
  输出: looseObj({
    产物: Z.unknown().optional(),
    副产物: Z.unknown().optional(),
    随机产物: Z.unknown().optional(),
    失败副产物: Z.unknown().optional(),
  }).optional(),
  结算: looseObj({
    成功率: StrOrNum.optional(),
    失败消耗: Z.unknown().optional(),
  }).optional(),
  限制: Z.unknown().optional(),
});
var RecipesSchema = rec(RecipeEntrySchema);

// 9. 编队
var SquadEntrySchema = looseObj({
  位置: Str.optional(),
  分工: Str.optional(),
  加入时间: StrOrNum.optional(),
});
var SquadSchema = rec(SquadEntrySchema);

// 10. 近期事件（星月 2.5.0 十字段）
var MemoryEntrySchema = looseObj({
  事件id: Str.optional(),
  时间: StrOrNum.optional(),
  地点: Str.optional(),
  类型: Str.optional(),
  参与者: TagsOrStr.optional(),
  摘要: Str.optional(),
  影响: Str.optional(),
  后续钩子: Str.optional(),
  重要度: clampNum(0, 10).optional(),
  更新时间: StrOrNum.optional(),
});
var MemorySchema = rec(MemoryEntrySchema);

// 11. 系统（积分 / 任务 / 商店）
var QuestEntrySchema = looseObj({
  标题: Str.optional(),
  目标: Str.optional(),
  奖励: Z.union([clampNum(0, null), Str]).optional(),
  基础: Z.unknown().optional(),
  阶段数: clampNum(0, 99).optional(),
  难度: Str.optional(),
  时限: StrOrNum.optional(),
  截止: StrOrNum.optional(),
  所属: Str.optional(),
  完成依据: Str.optional(),
});
var ShopGoodsSchema = looseObj({
  名称: Str.optional(),
  品质: Str.optional(),
  价格: clampNum(0, null).optional(),
  类型: Str.optional(),
  性质: Str.optional(),
  时长: StrOrNum.optional(),
  要求: Str.optional(),
  描述: Str.optional(),
  效果: Str.optional(),
});
var PerkEntrySchema = looseObj({
  名称: Str.optional(),
  效果: Str.optional(),
  性质: Str.optional(),
  品质: Str.optional(),
  时长: StrOrNum.optional(),
  到期: StrOrNum.optional(),
  要求: Str.optional(),
  获得: StrOrNum.optional(),
  来源: Str.optional(),
});
var SystemSchema = looseObj({
  积分: clampNum(0, null).optional(),
  任务: rec(QuestEntrySchema).optional(),
  货架: rec(ShopGoodsSchema).optional(),
  权益: rec(PerkEntrySchema).optional(),
  常驻: rec(ShopGoodsSchema).optional(),
});

// 12. 舆论新闻
var NewsItemSchema = looseObj({
  标题: Str.optional(),
  层级: Str.optional(),
  倾向: Str.optional(),
  热度: clampNum(0, 100).optional(),
  内容: Str.optional(),
  时间: StrOrNum.optional(),
  状态: Str.optional(),
});
var RumorItemSchema = Z.union([
  looseObj({
    指代: Str.optional(),
    流行度: clampNum(0, 100).optional(),
  }),
  Str,
]);
var NewsSchema = looseObj({
  民意值: clampNum(-100, 100).optional(),
  新闻流: rec(NewsItemSchema).optional(),
  民间传闻名: rec(RumorItemSchema).optional(),
  民间怪谈名: rec(RumorItemSchema).optional(),
});

// 13. 世界演化
var FactionSchema = looseObj({
  性质: Str.optional(),
  规模: Str.optional(),
  状态: Str.optional(),
  备注: Str.optional(),
});
var EraEventSchema = looseObj({
  内容: Str.optional(),
  影响: Str.optional(),
  时间: StrOrNum.optional(),
});
var WorldSchema = looseObj({
  体系信任: clampNum(-100, 100).optional(),
  道德风气: clampNum(-100, 100).optional(),
  秩序稳定: clampNum(-100, 100).optional(),
  社会认知度: Str.optional(),
  恶势力: rec(FactionSchema).optional(),
  时代事件: rec(EraEventSchema).optional(),
});

// 14. 规则变化
var RuleEntrySchema = looseObj({
  规则内容: Str.optional(),
  生效范围: Str.optional(),
  影响对象: Str.optional(),
  执行强度: Str.optional(),
  来源: Str.optional(),
  生效期限: Str.optional(),
  备注: Str.optional(),
});
var RulesSchema = looseObj({
  世界变化: rec(RuleEntrySchema).optional(),
  局部变化: rec(RuleEntrySchema).optional(),
});

// 15. ero_power
var EroLawSchema = looseObj({
  开启: coerceBool().optional(),
  效果: Str.optional(),
});
var EroPowerSchema = rec(EroLawSchema);

// 顶层 15 根全量 Schema（looseObject + 各根可选：既严格校验已存在字段类型，又完整保留原卡自定义字段且不凭空补键）
var Schema = looseObj({
  环境: EnvSchema.optional(),
  雷达系统: RadarSchema.optional(),
  user: UserSchema.optional(),
  角色档案: CharactersSchema.optional(),
  资产库: AssetsSchema.optional(),
  居所: HomesSchema.optional(),
  载具: VehiclesSchema.optional(),
  配方: RecipesSchema.optional(),
  编队: SquadSchema.optional(),
  近期事件: MemorySchema.optional(),
  系统: SystemSchema.optional(),
  舆论新闻: NewsSchema.optional(),
  世界演化: WorldSchema.optional(),
  规则变化: RulesSchema.optional(),
  ero_power: EroPowerSchema.optional(),
});
// ── UniPhone 原结构结束 ──

// 小手机的变量工具箱从这两个全局名字读取结构。本插件先装了结构、之后再装小手机时，小手机不会重复注册结构，
// 所以这里照原版的做法把结构挂出去，好让它认得出来。（这一步未在真实酒馆验证）
function publishSchemaGlobal(schema) {
  const targets = [window];
  try { if (window.parent && window.parent !== window) { void window.parent.document.body; targets.push(window.parent); } } catch (_) {}
  for (const w of targets) {
    try { w.__phMvuSchema = schema; w.__twUniPhoneMvuSchema = schema; } catch (_) {}
  }
  window.addEventListener('pagehide', () => {
    for (const w of targets) {
      try { if (w.__phMvuSchema === schema) delete w.__phMvuSchema; } catch (_) {}
      try { if (w.__twUniPhoneMvuSchema === schema) delete w.__twUniPhoneMvuSchema; } catch (_) {}
    }
  }, { once: true });
}

$(() => {
  registerMvuSchema(Schema);
  publishSchemaGlobal(Schema);
});
