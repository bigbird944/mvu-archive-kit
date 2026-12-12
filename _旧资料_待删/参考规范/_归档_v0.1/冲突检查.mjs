#!/usr/bin/env node
// 通用分域架构 · 冲突检查（v0.1）
// 检查 MVU 当前态与数据库档案是否有字段重叠，以及字典、数据库模板、Zod 脚本三者是否一致。
// 用法：node 冲突检查.mjs [--dict 字段字典.json] [--template 数据库模板骨架.json] [--zod MVU骨架.zod.js]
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
  template: opt('--template', '数据库模板骨架.json'),
  zod: opt('--zod', 'MVU骨架.zod.js'),
};

const errors = [];
const warnings = [];
const err = m => errors.push(m);
const warn = m => warnings.push(m);

function loadJson(p, label) {
  if (!existsSync(p)) { err(`${label} 不存在：${p}`); return null; }
  try { return JSON.parse(readFileSync(p, 'utf8')); }
  catch (e) { err(`${label} 不是合法 JSON：${p}（${e.message}）`); return null; }
}

const dict = loadJson(paths.dict, '字段字典');
const template = loadJson(paths.template, '数据库模板');
const zodSrc = existsSync(paths.zod) ? readFileSync(paths.zod, 'utf8') : null;
if (zodSrc === null) warn(`Zod 脚本不存在，跳过 Zod 检查：${paths.zod}`);

if (dict) {
  const shared = new Set(dict.共享键 || []);
  const groups = Array.isArray(dict.同义词组) ? dict.同义词组 : [];
  const mvu = Array.isArray(dict.MVU) ? dict.MVU : [];
  const db = Array.isArray(dict.数据库) ? dict.数据库 : [];

  // 1. 收集 MVU 叶子名
  const leafOf = p => String(p || '').split('.').filter(s => s && s !== '*').pop() || '';
  const mvuLeaves = new Map(); // 叶子名 -> 路径列表
  for (const e of mvu) {
    if (!e || !e.本卡路径) { err(`MVU 条目缺少「本卡路径」：${JSON.stringify(e)}`); continue; }
    const leaf = leafOf(e.本卡路径);
    if (!mvuLeaves.has(leaf)) mvuLeaves.set(leaf, []);
    mvuLeaves.get(leaf).push(e.本卡路径);
  }

  // 2. 收集数据库列名
  const dbCols = new Map(); // 列名 -> [表名]
  for (const t of db) {
    if (!t || !t.本卡表名 || !Array.isArray(t.列)) { err(`数据库条目结构不完整：${JSON.stringify(t).slice(0, 120)}`); continue; }
    for (const c of t.列) {
      if (!c || !c.本卡名) { err(`表「${t.本卡表名}」有列缺少「本卡名」`); continue; }
      if (!dbCols.has(c.本卡名)) dbCols.set(c.本卡名, []);
      dbCols.get(c.本卡名).push(t.本卡表名);
    }
  }

  // 3. 同名重叠
  for (const [leaf, ps] of mvuLeaves) {
    if (shared.has(leaf)) continue;
    if (dbCols.has(leaf)) {
      err(`重叠：「${leaf}」同时在 MVU（${ps.join('、')}）和数据库（${dbCols.get(leaf).join('、')}）`);
    }
  }

  // 4. 同义词重叠
  for (const g of groups) {
    if (!Array.isArray(g)) continue;
    const inMvu = g.filter(w => mvuLeaves.has(w) && !shared.has(w));
    const inDb = g.filter(w => dbCols.has(w) && !shared.has(w));
    for (const a of inMvu) for (const b of inDb) {
      if (a === b) continue; // 同名已在第 3 步报过
      err(`同义重叠：MVU「${a}」（${mvuLeaves.get(a).join('、')}）与数据库「${b}」（${dbCols.get(b).join('、')}）属于同一同义词组`);
    }
  }

  // 5. 字典 ↔ 数据库模板
  if (template) {
    const sheets = Object.entries(template).filter(([k]) => k.startsWith('sheet_'));
    const byName = new Map(sheets.map(([, s]) => [s.name, s]));
    const seen = new Set();
    for (const t of db) {
      const s = byName.get(t.本卡表名);
      if (!s) { err(`字典登记的表「${t.本卡表名}」在模板中找不到`); continue; }
      seen.add(t.本卡表名);
      const header = Array.isArray(s.content) && Array.isArray(s.content[0]) ? s.content[0] : [];
      const key = t.主键列 || '标识';
      if (header[0] !== 'row_id') err(`表「${t.本卡表名}」表头第 1 列不是 row_id`);
      if (header[1] !== key) err(`表「${t.本卡表名}」表头第 2 列应为主键列「${key}」，实际为「${header[1]}」`);
      const want = new Set(t.列.map(c => c.本卡名));
      const have = new Set(header.slice(2));
      for (const c of want) if (!have.has(c)) err(`表「${t.本卡表名}」模板缺少字典列「${c}」`);
      for (const c of have) if (!want.has(c)) err(`表「${t.本卡表名}」模板多出字典未登记的列「${c}」`);
      const ddl = (s.sourceData && s.sourceData.ddl) || '';
      for (const c of header.slice(1)) {
        if (!ddl.includes(`-- ${c}`)) err(`表「${t.本卡表名}」列「${c}」在 DDL 注释中找不到`);
      }
    }
    for (const [name] of byName) if (!seen.has(name)) warn(`模板中的表「${name}」未在字典登记`);
  }

  // 6. 字典 ↔ Zod 源码（启发式）
  if (zodSrc !== null) {
    for (const e of mvu) {
      if (!e || !e.本卡路径 || e.记录键) continue;
      const leaf = leafOf(e.本卡路径);
      const re = new RegExp(`(^|[\\s{,'"])${leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*:`);
      if (!re.test(zodSrc)) warn(`MVU 字段「${e.本卡路径}」的键「${leaf}」在 Zod 源码中找不到`);
    }
  }
}

console.log('通用分域架构 · 冲突检查');
console.log(`  字典：${paths.dict}`);
console.log(`  模板：${paths.template}`);
console.log(`  Zod ：${paths.zod}`);
for (const m of errors) console.log(`  ✗ 错误：${m}`);
for (const m of warnings) console.log(`  ! 警告：${m}`);
console.log(`结果：${errors.length} 个错误，${warnings.length} 个警告`);
process.exit(errors.length ? 1 : 0);
