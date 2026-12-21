// 登记过的块拼成结构（按登记的先后）；可选字段去掉以后键还在（值是 undefined），先删掉，变量里看不到空栏
const 去掉空栏 = o => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
for (const [名, b] of Object.entries(块)) {
  const 字段 = Object.hasOwn(b.字段, '编号')
    ? { 编号: b.字段.编号, ...Object.fromEntries(Object.entries(b.字段).filter(([k]) => k !== '编号')) }
    : b.字段;
  let o = z.object(字段);
  if (b.校验编号) o = o.strict();
  o = o.prefault({}).transform(去掉空栏);
  for (const f of b.收尾) o = o.transform(f);
  if (b.预处理) o = z.preprocess(b.预处理, o);
  结构[名] = b.种类 === 'record' ? recordOf(o) : o;
  if (b.校验编号) 结构[名] = 结构[名].refine(entries => Object.keys(entries).every(b.校验编号), '角色编号格式错误');
  if (名 === '角色') 结构[名] = 结构[名].refine(
    entries => !Object.hasOwn(entries, 'char00000'), 'char00000 是主角的固定编号，请在主角下更新，普通角色从 char00001 起。');
}
// 记事放在最后（面板、变量列表里先看当前场景和对象）
const { 记事: 记事块, ...其他块 } = 结构;
const Schema = z.object({ ...其他块, ...(记事块 ? { 记事: 记事块 } : {}) }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
