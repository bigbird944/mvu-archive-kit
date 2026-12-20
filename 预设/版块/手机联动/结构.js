// 全面向可选。联动只补充手机独有事实。联系人、系统任务跟着正式对象一起离场、读回。
const 手机联系 = z.object({
  羁绊标签: safeBool(false),
  角色类型: limitedStr(短字上限),
  是否在场: z.boolean().optional(),
  可联系: z.boolean().optional(),
  已移除: z.boolean().optional(),
  变量冻结: z.boolean().optional(),
  冻结原因: limitedStr(描述上限).optional(),
  冻结时间: limitedStr(短字上限).optional(),
  最后已知位置: limitedStr(短字上限).optional(),
  备注: limitedStr(描述上限),
  性别: limitedStr(短字上限).optional(), 年龄: limitedStr(短字上限).optional(),
  身高: limitedStr(短字上限).optional(), 来历: limitedStr(描述上限).optional(),
  在线: z.boolean().optional(), 已知: z.boolean().optional(),
});
加字段('角色', { 手机联系: 手机联系.optional() });
加字段('物品', {
  商品类型: limitedStr(短字上限).optional(),
  手机短号: z.string().regex(/^I\d{3,}$/).optional(), 在途: z.boolean().optional(),
});
加字段('据点', { 手机隐藏: z.boolean().optional() });
加字段('载具', { 移动状态: limitedStr(短字上限).optional(), 手机隐藏: z.boolean().optional() });
加字段('事项', { 系统任务: z.object({
  奖励: safeInt(0, 0), 难度: limitedStr(短字上限), 完成依据: limitedStr(描述上限),
  基础: safeInt(0, 0).optional(), 阶段数: safeInt(0, 0).optional(),
  时限: limitedStr(短字上限).optional(), 所属: safeStr('').optional(),
}).optional() });
// 手机自有记录的扩展字段随 UP 版本变化，保留其 JSON 对象，不接受根数组。
const 手机专表 = () => recordOf(z.record(z.string(), z.unknown()));
定义块('手机补充', 'object', {
  现金: safeNum(), 存款: safeNum(), 积分: safeInt(0, 0),
  序号: recordOf(safeInt(0, 0)), 常驻: 手机专表(),
  事件批注: 手机专表(),
  货架: 手机专表(), 权益: 手机专表(), 配方: 手机专表(), 雷达系统: 手机专表(),
  流转记录: recordOf(z.discriminatedUnion('操作', [
    z.object({ 时间: limitedStr(短字上限), 操作: z.enum(['删除','迁移']), 物品: limitedStr(描述上限), 去向: limitedStr(短字上限) }),
    z.object({ 时间: limitedStr(短字上限), 操作: z.literal('幽讯转账'), 数量: limitedStr(短字上限),
      来源: limitedStr(短字上限), 去向: limitedStr(短字上限), 结果: limitedStr(描述上限) }),
  ])),
  编队: recordOf(z.object({ 位置: limitedStr(短字上限), 分工: limitedStr(短字上限), 加入时间: limitedStr(短字上限) })),
  ero_power: 手机专表(),
});
