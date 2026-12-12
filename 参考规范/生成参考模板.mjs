// 从「必装」预设生成参考模板（参考规范/参考模板/），不放进安装列表。
// 用法：node 参考规范/生成参考模板.mjs        生成
//       node 参考规范/生成参考模板.mjs --check  只核对现有文件是否和必装一致（不一致退出码 1）
// 改必装的版块文件（预设/版块/）以后重新生成一次；离线测试会核对两边一致。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPresetFiles, assembleSections, buildMvuComponents } from '../core/mvupreset.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = '参考规范/参考模板';

export async function referenceTemplateFiles() {
  const files = await readPresetFiles('必装', p => readFileSync(join(root, p), 'utf8'));
  // 参考模板只照必装本身（不带可选的通用规则版块）
  const parts = assembleSections('必装', files, { withRules: false });
  const built = buildMvuComponents('必装', files, { withRules: false });
  const entry = name => built.components.entries.find(e => e.comment === name).content.replace(/\r\n/g, '\n').trimEnd();
  const rules = built.components.entries.filter(e => /\[mvu_update\]/.test(e.comment)).map(e => `<!-- 世界书条目：${e.comment} -->\n\n${e.content.replace(/\r\n/g, '\n').trimEnd()}`);
  const head = '# 由 参考规范/生成参考模板.mjs 从「必装」生成，别直接改这个文件；改 预设/版块/ 里的版块文件再重新生成。\n';
  return {
    '结构.zod.js': `// 由 参考规范/生成参考模板.mjs 从「必装」生成，别直接改这个文件；改 预设/版块/ 里的版块文件再重新生成。\n${parts.schema}`,
    '初始变量.json': JSON.stringify(parts.initVar, null, 2) + '\n',
    '更新规则.md': `<!-- 由 参考规范/生成参考模板.mjs 从「必装」生成，别直接改这个文件 -->\n\n${rules.join('\n\n')}\n`,
    '作者参数.yaml': head + parts.kits.map(k => `\n# ── 世界书条目：[mvu_kit][存档插件]${k.id === '基础' ? '基础字段' : k.id}（关着）──\n${k.text}\n`).join(''),
    '面板.json': JSON.stringify(parts.panel, null, 2) + '\n',
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const out = await referenceTemplateFiles();
  const check = process.argv.includes('--check');
  const dir = join(root, OUT);
  if (!check) mkdirSync(dir, { recursive: true });
  const diff = [];
  for (const [name, text] of Object.entries(out)) {
    const p = join(dir, name);
    if (check) { if (!existsSync(p) || readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== text) diff.push(name); } else writeFileSync(p, text);
  }
  if (check) { console.log(diff.length ? `和必装不一致：${diff.join('、')}` : '参考模板和必装一致'); process.exit(diff.length ? 1 : 0); }
  console.log(`已生成 ${OUT}/：${Object.keys(out).join('、')}`);
}
