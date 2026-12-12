// 通用数据管理架构 · MVU 实时状态骨架（v0.2 草案）
// 用法：作为酒馆助手脚本导入角色卡；z 由酒馆助手环境全局提供。
// 规格：见同目录 规格书.md §3。换卡时按 字段字典.json 改名，不改结构。
// 状态：语法检查通过；纠正规则未在真实 SillyTavern 中运行验证。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';

const 描述上限 = 400; // 单条描述最多字数，超出截断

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
const clampNum = (lo, hi, def = 0) => safeNum(def).transform(n => clamp(n, lo, hi));

const recordOf = item => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), item)).prefault({});
const listOf = item => z.preprocess(v => (Array.isArray(v) ? v : []), z.array(item)).prefault([]);

const flexValue = z.union([z.boolean(), z.number(), z.string()]);
const flexRecord = recordOf(flexValue);

// 统一资源格式：当前值夹在 [下限, 上限]；上限为 null 表示无上限
const resource = z.preprocess(v => {
  if (typeof v === 'number' || typeof v === 'string') return { 当前: v };
  return isPlainObject(v) ? v : {};
}, z.object({
  当前: safeNum(0),
  下限: safeNum(0),
  上限: z.preprocess(v => (v === null || v === undefined || v === '' ? null : Number(v)),
    z.number().nullable()).prefault(null),
})).transform(r => {
  const hi = r.上限 !== null && Number.isFinite(r.上限) && r.上限 >= r.下限 ? r.上限 : null;
  return { ...r, 上限: hi, 当前: hi === null ? Math.max(r.下限, r.当前) : clamp(r.当前, r.下限, hi) };
});

const statusEffect = z.object({
  层数: clampNum(1, 99, 1),
  持续: safeStr(''),
  施加者: safeStr(''), // uid
  效果: limitedStr(描述上限),
}).prefault({});

const attitude = z.object({
  好感: clampNum(-100, 100, 0),
  信任: clampNum(-100, 100, 0),
}).prefault({});

const ENTITY_TYPES = ['角色', '群体', '物品', '地点', '组织', '其他'];

const entity = z.object({
  类型: softEnum(ENTITY_TYPES, '其他'),
  名称: safeStr(''),
  别称: listOf(safeStr('')),
  图鉴: safeStr(''),        // 图鉴编号；无图鉴为空
  所在: safeStr(''),        // 另一个实体的 uid
  在场: safeBool(true),
  离场楼层: safeInt(-1, -1), // 只由脚本写；在场时为 -1
  数量: safeInt(1, 1),
  立场: safeStr(''),
  描述: recordOf(limitedStr(描述上限)),
  资源: recordOf(resource),
  状态效果: recordOf(statusEffect),
  态度: recordOf(attitude),  // 键为对象 uid
  库存: recordOf(safeInt(0)), // 键为图鉴编号
  覆盖: flexRecord,          // 与图鉴标准值不同的部分
}).prefault({}).transform(e => {
  const 库存 = {};
  for (const [k, n] of Object.entries(e.库存)) if (n > 0) 库存[k] = n; // 数量归零即删
  return { ...e, 库存, 离场楼层: e.在场 ? -1 : e.离场楼层 };
});

const PROCESS_STATES = ['未开始', '进行中', '可结算', '已完成', '已失败', '已放弃'];
const processItem = z.object({
  名称: safeStr(''),
  类型: safeStr(''),
  状态: softEnum(PROCESS_STATES, '进行中'),
  进度: z.object({ 当前: safeNum(0), 目标: safeNum(1) }).prefault({})
    .transform(p => ({ 目标: Math.max(0, p.目标), 当前: clamp(p.当前, 0, Math.max(0, p.目标)) })),
  期限: safeStr(''),
  描述: limitedStr(描述上限),
  相关: listOf(safeStr('')), // uid 列表
}).prefault({});

const note = z.object({ 楼层: safeInt(0, 0), 内容: limitedStr(描述上限) }).prefault({});

const SCENE_MODES = ['探索', '对话', '冲突', '休整', '过场'];

const Schema = z.object({
  元信息: z.object({
    结构版本: safeStr('0.2'),
    设置: flexRecord,
    序号: recordOf(safeInt(0, 0)), // 各前缀已用到的最大序号；只由脚本写
  }).prefault({}),
  时空: z.object({
    时间: safeStr(''),
    地点: safeStr(''), // uid
    场景描述: limitedStr(描述上限),
    环境: recordOf(safeStr('')),
  }).prefault({}),
  场景: z.object({
    模式: softEnum(SCENE_MODES, '探索'),
    回合: safeInt(0, 0),
    临时: flexRecord,
  }).prefault({}).transform(s => (s.模式 === '冲突' ? s : { ...s, 回合: 0 })),
  实体: recordOf(entity),
  进程: recordOf(processItem),
  世界量: recordOf(resource),
  标记: flexRecord,
  记事: z.object({
    摘要: listOf(note),
    总结: listOf(note),
  }).prefault({}),
}).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
