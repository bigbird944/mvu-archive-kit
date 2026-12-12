// 登记过的块拼成结构（按登记的先后）；可选字段去掉以后键还在（值是 undefined），先删掉，变量里看不到空栏
const 去掉空栏 = o => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
for (const [名, b] of Object.entries(块)) {
  let o = z.object(b.字段).prefault({}).transform(去掉空栏);
  for (const f of b.收尾) o = o.transform(f);
  结构[名] = b.种类 === 'record' ? recordOf(o) : o;
}
// 记事放在最后（面板、变量列表里先看当前场景和对象）
const { 记事: 记事块, ...其他块 } = 结构;
const Schema = z.object({ ...其他块, ...(记事块 ? { 记事: 记事块 } : {}) }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
