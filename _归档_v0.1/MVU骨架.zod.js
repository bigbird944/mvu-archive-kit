// 通用分域架构 · MVU 当前态骨架（v0.1 草案）
// 用法：作为酒馆助手脚本导入角色卡；z 由酒馆助手环境全局提供（与轮回空间 ZOD 脚本相同）。
// 规格：见同目录 规格书.md §3。换卡时按 字段字典.json 改名，不改结构。
// 状态：未在真实 SillyTavern 中加载验证。
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

// 数字容错：数字字符串转数字，非法值回落默认
const safeNum = (def = 0) => z.preprocess(v => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : def;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : def;
  }
  return def;
}, z.number()).prefault(def);

const safeStr = (def = '') => z.preprocess(v => (typeof v === 'string' ? v : (typeof v === 'number' ? String(v) : def)), z.string()).prefault(def);

const safeBool = (def = false) => z.preprocess(v => {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === '是') return true;
  if (v === 'false' || v === '否') return false;
  return def;
}, z.boolean()).prefault(def);

// 枚举回落：非法值回到默认
const softEnum = (values, def) => z.preprocess(v => (values.includes(v) ? v : def), z.enum(values)).prefault(def);

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const clampNum = (lo, hi, def = 0) => safeNum(def).transform(n => clamp(n, lo, hi));

const flexValue = z.union([z.boolean(), z.number(), z.string()]);
const flexRecord = z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), flexValue)).prefault({});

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

const recordOf = item => z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), item)).prefault({});

const statusEffect = z.object({
  层数: clampNum(1, 99, 1),
  持续: safeStr(''),   // 例："3回合"、"至日落"、"永久"
  施加者: safeStr(''), // 主体 ID
  效果: safeStr(''),   // 一句话当前效果；长说明放数据库 能力档案
}).prefault({});

const attitude = z.object({
  好感: clampNum(-100, 100, 0),
  信任: clampNum(-100, 100, 0),
}).prefault({});

const holding = z.object({
  数量: safeNum(1).transform(n => Math.floor(n)),
  装备中: safeBool(false),
}).prefault({});

// 类别是共享键：登记时写定，之后不改
const SUBJECT_KINDS = ['主角', '同伴', '角色', '群体', '召唤物', '其他'];
const subject = z.object({
  类别: softEnum(SUBJECT_KINDS, '其他'),
  在场: safeBool(false),
  立场: safeStr('中立'),
  位置: safeStr(''),
  数量: safeNum(1).transform(n => Math.max(1, Math.floor(n))),
  资源: recordOf(resource),
  状态效果: recordOf(statusEffect),
  态度: recordOf(attitude),
  持有: recordOf(holding),
}).prefault({}).transform(s => {
  // 数量归零即删
  const 持有 = {};
  for (const [id, h] of Object.entries(s.持有)) if (h.数量 > 0) 持有[id] = h;
  return { ...s, 持有 };
});

const PROCESS_STATES = ['未开始', '进行中', '可结算', '已完成', '已失败', '已放弃'];
const processItem = z.object({
  类型: safeStr(''),
  状态: softEnum(PROCESS_STATES, '进行中'),
  进度: z.object({ 当前: safeNum(0), 目标: safeNum(1) }).prefault({})
    .transform(p => ({ 目标: Math.max(0, p.目标), 当前: clamp(p.当前, 0, Math.max(0, p.目标)) })),
  期限: safeStr(''),
}).prefault({});

const SCENE_MODES = ['探索', '对话', '冲突', '休整', '过场'];

const Schema = z.object({
  元信息: z.object({
    结构版本: safeStr('0.1'),
    设置: flexRecord,
  }).prefault({}),
  时空: z.object({
    时间: safeStr(''),
    地点: safeStr(''),
    场景描述: safeStr(''),
    环境: z.preprocess(v => (isPlainObject(v) ? v : {}), z.record(z.string(), safeStr(''))).prefault({}),
  }).prefault({}),
  场景: z.object({
    模式: softEnum(SCENE_MODES, '探索'),
    回合: safeNum(0).transform(n => Math.max(0, Math.floor(n))),
    临时: flexRecord,
  }).prefault({}).transform(s => (s.模式 === '冲突' ? s : { ...s, 回合: 0 })),
  主体: recordOf(subject),
  进程: recordOf(processItem),
  世界量: recordOf(resource),
  标记: flexRecord,
}).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
