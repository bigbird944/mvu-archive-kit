// MVU 变量库管理插件 · 从卡注册的变量结构（Zod）里取每一组对象的默认样子（12-13 轮回空间方案对比第 1 条）
// 新开聊天时卡的人物、资产、情报这些表都是空的：「勾选要保存的对象」看不出字段，「让模型写」只看到 {}。
// 卡用 MVU 时会把结构注册给酒馆助手（registerVariableSchema），外壳把那份结构对象交进来；
// 这里只按 Zod 的定义往下走，遇到「一组对象」（z.record）就拿它的值结构解析一次 {}，得到一个对象的默认字段。
// 不执行卡的脚本：结构是酒馆助手本来就存着的对象，解析 {} 只跑卡写在结构里的默认值、转换。
// Zod 4（`_zod.def.type`）和 Zod 3（`_def.typeName`，离线测试用）都认。纯逻辑，不碰酒馆。

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

const V3 = { ZodObject: 'object', ZodRecord: 'record', ZodDefault: 'default', ZodOptional: 'optional', ZodNullable: 'nullable', ZodCatch: 'catch',
  ZodEffects: 'effects', ZodReadonly: 'readonly', ZodPipeline: 'pipe', ZodLazy: 'lazy', ZodBranded: 'branded', ZodEnum: 'enum', ZodUnion: 'union', ZodLiteral: 'literal' };
const defOf = t => (t && t._zod && t._zod.def) || (t && t._def) || null;
const typeOf = t => { const d = defOf(t); return d ? (d.type || V3[d.typeName] || d.typeName || '') : ''; };

/** 剥掉默认值、可选、转换这些外壳，拿到里面真正的结构（最多剥 12 层） */
export function unwrapSchema(t) {
  for (let n = 0; t && n < 12; n++) {
    const d = defOf(t);
    const ty = typeOf(t);
    if (['default', 'prefault', 'optional', 'nullable', 'catch', 'readonly', 'nonoptional', 'branded'].includes(ty)) t = d.innerType || d.type;
    else if (ty === 'pipe') t = typeOf(d.in) === 'transform' ? d.out : d.in; // z.preprocess = pipe(transform, 结构)；.transform() = pipe(结构, transform)
    else if (ty === 'effects') t = d.schema;
    else if (ty === 'lazy') t = typeof d.getter === 'function' ? d.getter() : null;
    else return t;
  }
  return t || null;
}

const shapeOf = t => { const d = defOf(t); const s = d && d.shape; return typeof s === 'function' ? s() : isObj(s) ? s : null; };

/** 一个对象结构的默认样子：先解析 {}；解析不过（有必填字段）时只列字段名，值写 null */
function sampleOf(t) {
  try {
    const r = typeof t.safeParse === 'function' ? t.safeParse({}) : null;
    if (r && r.success && isObj(r.data)) return clone(r.data);
  } catch { /* 结构里的转换出错：退回只列字段名 */ }
  const inner = unwrapSchema(t);
  const shape = typeOf(inner) === 'object' ? shapeOf(inner) : null;
  return shape ? Object.fromEntries(Object.keys(shape).map(k => [k, null])) : null;
}

/** 对象结构里写成固定几个选项（z.enum、z.literal 的并集）的文字字段：字段名 → 选项。勾选拿它认「状态 失败、死亡」这种离场值 */
function enumsOf(t) {
  const inner = unwrapSchema(t);
  const shape = typeOf(inner) === 'object' ? shapeOf(inner) : null;
  const out = {};
  for (const [k, v] of Object.entries(shape || {})) {
    const u = unwrapSchema(v);
    const d = defOf(u);
    const ty = typeOf(u);
    let opts = null;
    if (ty === 'enum') opts = Array.isArray(d.values) ? d.values : isObj(d.entries) ? Object.values(d.entries) : null;
    else if (ty === 'union' && Array.isArray(d.options)) {
      const lits = d.options.map(o => { const od = defOf(unwrapSchema(o)); return od && (Array.isArray(od.values) ? od.values[0] : od.value); });
      if (lits.every(x => typeof x === 'string')) opts = lits;
    }
    if (opts && opts.every(x => typeof x === 'string')) out[k] = opts.slice();
  }
  return out;
}

/**
 * 结构里每一组对象（z.record，值是对象）的路径、一个对象的默认样子和固定选项的字段。
 * @param schema   外壳交进来的结构；MVU 注册的是 z.object({ stat_data: … })，这里会先进 stat_data
 * @param maxDepth 往下找几层（默认 4，和勾选一样）
 * @returns {Map<string, { sample: object, enums: Record<string, string[]> }>}  路径（「关系列表」「任务.列表」）→ 默认对象、选项
 */
export function recordSamples(schema, { maxDepth = 4 } = {}) {
  const out = new Map();
  let root = unwrapSchema(schema);
  if (!root) return out;
  const top = typeOf(root) === 'object' ? shapeOf(root) : null;
  if (top && 'stat_data' in top) root = unwrapSchema(top.stat_data);
  const walk = (t, path, depth) => {
    const u = unwrapSchema(t);
    const ty = typeOf(u);
    if (ty === 'record') {
      const d = defOf(u);
      const vt = d.valueType;
      if (path && typeOf(unwrapSchema(vt)) === 'object') { const s = sampleOf(vt); if (s && Object.keys(s).length) out.set(path, { sample: s, enums: enumsOf(vt) }); }
      return; // 一组对象里面带的组（每个人的装备）跟着对象走，不再往下找
    }
    if (ty !== 'object' || depth > maxDepth) return;
    for (const [k, v] of Object.entries(shapeOf(u) || {})) {
      if (k.startsWith('$') || k.startsWith('_')) continue;
      walk(v, path ? `${path}.${k}` : k, depth + 1);
    }
  };
  try { walk(root, '', 0); } catch { /* 结构长得不认识：取到多少算多少 */ }
  return out;
}

/** 变量里放示例对象用的键：不像编号，也不会和真名字撞 */
export const SAMPLE_KEY = '（结构里的默认样子）';

/**
 * 把变量里还空着（或还没有）的组，放进一个照结构取的示例对象，给勾选、让模型写、核对用。不改传进来的变量。
 * @returns {{ stat: object, filled: string[], enums: Record<string, Record<string, string[]>> }}  filled = 放了示例的路径；enums = 各组的固定选项字段
 */
export function fillEmptyFromSchema(stat, samples) {
  const out = isObj(stat) ? clone(stat) : {};
  const filled = [];
  const enums = {};
  if (!(samples instanceof Map)) return { stat: out, filled, enums };
  for (const [path, { sample, enums: en }] of samples) {
    if (en && Object.keys(en).length) enums[path] = clone(en);
    const segs = path.split('.');
    let cur = out;
    let ok = true;
    for (const s of segs.slice(0, -1)) {
      if (cur[s] === undefined) cur[s] = {};
      if (!isObj(cur[s])) { ok = false; break; }
      cur = cur[s];
    }
    const last = segs[segs.length - 1];
    if (!ok) continue;
    const v = cur[last];
    if (v !== undefined && !(isObj(v) && !Object.keys(v).some(k => !k.startsWith('$') && !k.startsWith('_')))) continue; // 已经有对象：用真的
    cur[last] = { ...(isObj(v) ? v : {}), [SAMPLE_KEY]: clone(sample) };
    filled.push(path);
  }
  return { stat: out, filled, enums };
}
