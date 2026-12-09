#!/usr/bin/env node
// 通用数据管理架构 · 一致性检查（v0.2）
// 检查 字段字典.json、MVU骨架.zod.js、提示词模板.md 三者是否互相对得上。
// 用法：node 一致性检查.mjs [--dict 字段字典.json] [--zod MVU骨架.zod.js] [--prompt 提示词模板.md]
// 有错误时退出码为 1。只读，不修改任何文件。
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? resolve(args[i + 1]) : join(here, def);
};
const paths = {
  dict: opt('--dict', '字段字典.json'),
  zod: opt('--zod', 'MVU骨架.zod.js'),
  prompt: opt('--prompt', '提示词模板.md'),
};

const errors = [];
const warnings = [];
const err = m => errors.push(m);
const warn = m => warnings.push(m);
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readText(p, label) {
  if (!existsSync(p)) { err(`${label} 不存在：${p}`); return null; }
  return readFileSync(p, 'utf8');
}

const dictText = readText(paths.dict, '字段字典');
const zod = readText(paths.zod, 'Zod 骨架');
const prompt = readText(paths.prompt, '提示词模板');

let dict = null;
if (dictText !== null) {
  try { dict = JSON.parse(dictText); } catch (e) { err(`字段字典不是合法 JSON：${e.message}`); }
}

// 从 Zod 源码里取出 const NAME = [...] 形式的字符串数组
function zodArray(name) {
  const m = zod && zod.match(new RegExp(`const\\s+${esc(name)}\\s*=\\s*\\[([^\\]]*)\\]`));
  if (!m) return null;
  return [...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]);
}
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

if (dict) {
  // 1. uid 前缀
  const prefixes = dict.uid前缀 || {};
  const seen = new Map();
  for (const [type, p] of Object.entries(prefixes)) {
    if (!/^[a-z]+$/.test(p)) err(`uid 前缀「${p}」（${type}）只能是小写英文字母`);
    if (seen.has(p)) err(`uid 前缀「${p}」被「${seen.get(p)}」和「${type}」重复使用`);
    seen.set(p, type);
  }
  const plist = Object.values(prefixes);
  for (const a of plist) for (const b of plist) {
    if (a !== b && b.startsWith(a)) err(`uid 前缀「${a}」是「${b}」的开头，脚本按前缀识别类型时会混淆`);
  }
  if (!Number.isInteger(dict.uid位数) || dict.uid位数 < 3) err('「uid位数」应为不小于 3 的整数');

  // 2. 实体类型都要有前缀
  const enums = dict.枚举 || {};
  for (const t of enums.实体类型 || []) {
    if (!prefixes[t]) err(`实体类型「${t}」没有对应的 uid 前缀`);
  }
  for (const need of ['进程', '图鉴']) if (!prefixes[need]) err(`缺少「${need}」的 uid 前缀`);

  // 3. 枚举 ↔ Zod
  if (zod) {
    for (const [dictName, zodName] of [['实体类型', 'ENTITY_TYPES'], ['场景模式', 'SCENE_MODES'], ['进程状态', 'PROCESS_STATES']]) {
      const z = zodArray(zodName);
      const d = enums[dictName];
      if (!Array.isArray(d)) { err(`字典缺少枚举「${dictName}」`); continue; }
      if (!z) { err(`Zod 骨架里找不到 ${zodName}`); continue; }
      if (!sameSet(d, z)) err(`枚举「${dictName}」不一致：字典 [${d.join('、')}]，Zod [${z.join('、')}]`);
    }

    // 4. MVU 字段 ↔ Zod 键
    const mvu = Array.isArray(dict.MVU) ? dict.MVU : [];
    const tops = new Set();
    for (const e of mvu) {
      if (!e || !e.本卡路径) { err(`MVU 条目缺少「本卡路径」：${JSON.stringify(e)}`); continue; }
      const segs = e.本卡路径.split('.').filter(Boolean);
      tops.add(segs[0]);
      const named = segs.filter(s => s !== '*');
      const leaf = named[named.length - 1];
      if (!new RegExp(`(^|[\\s{,])${esc(leaf)}\\s*:`, 'm').test(zod)) {
        err(`字典字段「${e.本卡路径}」的键「${leaf}」在 Zod 骨架里找不到`);
      }
      const m = /^enum:(.+)$/.exec(e.类型 || '');
      if (m && !Array.isArray(enums[m[1]])) err(`字段「${e.本卡路径}」引用了不存在的枚举「${m[1]}」`);
    }
    // 5. 顶层域双向一致
    const schemaBody = zod.slice(zod.indexOf('const Schema'));
    const zodTops = [...schemaBody.matchAll(/^  ([^\s:/]+):/gm)].map(x => x[1]);
    for (const t of zodTops) if (!tops.has(t)) err(`Zod 顶层域「${t}」在字典里没有登记任何字段`);
    for (const t of tops) if (!zodTops.includes(t)) err(`字典顶层域「${t}」在 Zod 骨架里找不到`);

    // 6. 描述上限
    const lim = zod.match(/const\s+描述上限\s*=\s*(\d+)/);
    const want = dict.参数 && dict.参数.描述上限字数;
    if (!lim) err('Zod 骨架里找不到 描述上限');
    else if (Number(lim[1]) !== want) err(`描述上限不一致：字典 ${want}，Zod ${lim[1]}`);
  }

  // 7. 变化块 ↔ 提示词模板
  if (prompt) {
    const tags = (dict.变化块 || []).map(b => b.标签);
    if (new Set(tags).size !== tags.length) err('字典「变化块」里有重复的标签');
    for (const t of tags) {
      if (!prompt.includes(`<${t}>`)) err(`变化块 <${t}> 没有出现在提示词模板里`);
    }
    const used = new Set([...prompt.matchAll(/<(change_[a-z_]+)>/g)].map(x => x[1]));
    for (const t of used) if (!tags.includes(t)) err(`提示词模板用了字典没登记的变化块 <${t}>`);
    for (const k of dict.变化块键 || []) {
      if (!prompt.includes(`${k}:`)) err(`变化块键「${k}」没有出现在提示词模板里`);
    }
    for (const [what, key] of Object.entries(dict.临时键 || {})) {
      if (!prompt.includes(key)) err(`临时键「${key}」（${what}）没有出现在提示词模板里`);
    }
    for (const b of dict.变化块 || []) {
      if (!Array.isArray(b.变化类型) || !b.变化类型.length) warn(`变化块 <${b.标签}> 没有列出建议的变化类型`);
    }
  }

  // 8. 参数
  for (const [k, v] of Object.entries(dict.参数 || {})) {
    if (!Number.isInteger(v) || v < 0) err(`参数「${k}」应为非负整数，实际为 ${JSON.stringify(v)}`);
  }
}

console.log('通用数据管理架构 · 一致性检查');
console.log(`  字典：${paths.dict}`);
console.log(`  Zod ：${paths.zod}`);
console.log(`  模板：${paths.prompt}`);
for (const m of errors) console.log(`  ✗ 错误：${m}`);
for (const m of warnings) console.log(`  ! 警告：${m}`);
console.log(`结果：${errors.length} 个错误，${warnings.length} 个警告`);
process.exit(errors.length ? 1 : 0);
