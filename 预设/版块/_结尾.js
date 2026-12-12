// 记事放在最后（面板、变量列表里先看当前场景和对象）
const { 记事: 记事块, ...其他块 } = 结构;
const Schema = z.object({ ...其他块, ...(记事块 ? { 记事: 记事块 } : {}) }).prefault({});

$(() => {
  registerMvuSchema(Schema);
});
