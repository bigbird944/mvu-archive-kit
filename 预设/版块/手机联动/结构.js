// 全面向可选。联动只补充手机独有事实。联系人、系统任务跟着正式对象一起离场、读回。
// Zod 4 的 optional() 会补回内层默认值。区分未记录与主动清空，保留 0、false 和空字符串。
const 手机可选 = s => z.union([z.undefined(), s]).optional();
const 手机联系 = z.object({
  星探来源: 手机可选(limitedStr(短字上限)),
  羁绊标签: safeBool(false),
  角色类型: limitedStr(短字上限),
  是否在场: z.boolean().optional(),
  可联系: z.boolean().optional(),
  已移除: z.boolean().optional(),
  变量冻结: z.boolean().optional(),
  冻结原因: 手机可选(limitedStr(描述上限)),
  冻结时间: 手机可选(limitedStr(短字上限)),
  最后已知位置: 手机可选(limitedStr(短字上限)),
  备注: limitedStr(描述上限),
  性别: 手机可选(limitedStr(短字上限)), 年龄: 手机可选(limitedStr(短字上限)),
  身高: 手机可选(limitedStr(短字上限)), 来历: 手机可选(limitedStr(描述上限)),
  在线: z.boolean().optional(), 已知: z.boolean().optional(),
});
加字段('角色', { 手机联系: 手机联系.optional() });
加字段('物品', {
  商品类型: 手机可选(limitedStr(短字上限)),
  手机短号: z.string().regex(/^I\d{3,}$/).optional(), 在途: z.boolean().optional(),
});
加字段('据点', { 手机隐藏: z.boolean().optional() });
加字段('载具', { 移动状态: 手机可选(limitedStr(短字上限)), 手机隐藏: z.boolean().optional() });
加字段('事项', { 系统任务: z.object({
  奖励: safeInt(0, 0), 难度: limitedStr(短字上限), 完成依据: limitedStr(描述上限),
  基础: 手机可选(safeInt(0, 0)), 阶段数: 手机可选(safeInt(0, 0)),
  时限: 手机可选(limitedStr(短字上限)), 所属: 手机可选(safeStr('')),
}).optional() });
// 手机自有记录的扩展字段随 UP 版本变化，保留其 JSON 对象，不接受根数组。
const 手机专表 = () => recordOf(z.record(z.string(), z.unknown()));
// 每个世界各自保留原版量表，不能从「秩序良好」一类文字猜出分数。
const 手机量表 = z.number().min(-100).max(100).optional();
加字段('世界', {
  民意值: 手机量表,
  世界演化: z.object({
    体系信任: 手机量表, 道德风气: 手机量表, 秩序稳定: 手机量表,
    社会认知度: 手机可选(limitedStr(短字上限)),
    恶势力: 手机可选(手机专表()), 时代事件: 手机可选(手机专表()),
  }).optional(),
});
加字段('世界法则', { 局部: z.boolean().optional() });
定义块('手机补充', 'object', {
  角色档案版: z.literal(2).prefault(2),
  现金: 手机可选(safeNum()), 存款: 手机可选(safeNum()), 积分: 手机可选(safeInt(0, 0)),
  序号: recordOf(safeInt(0, 0)), 常驻: 手机专表(),
  事件批注: 手机专表(),
  货架: 手机专表(), 权益: 手机专表(), 配方: 手机专表(), 雷达系统: 手机专表(),
  流转记录: recordOf(z.discriminatedUnion('操作', [
    z.object({ 时间: limitedStr(短字上限), 操作: z.enum(['删除','迁移']), 物品: limitedStr(描述上限), 去向: limitedStr(短字上限) }),
    z.object({ 时间: limitedStr(短字上限), 操作: z.literal('幽讯转账'), 数量: limitedStr(短字上限),
      来源: limitedStr(短字上限), 去向: limitedStr(短字上限), 结果: limitedStr(描述上限) }),
  ])),
  编队: recordOf(z.object({ 位置: limitedStr(短字上限), 分工: limitedStr(短字上限), 加入时间: limitedStr(短字上限) })),
  ero_power: z.record(z.string().trim().min(1).max(60),z.object({
    开启:z.literal(true),效果:z.string().trim().min(1).max(3000),
  }).strict()).prefault({}),
});
