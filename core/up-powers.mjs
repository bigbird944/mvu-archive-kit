// 法则图鉴只存聊天元数据。楼层持有当时的效果副本，不因后来的编辑或回退而改变。
export function powerBook(defaults, saved, floor) {
  const list = new Map();
  for (const [name,rule] of Object.entries(defaults)) list.set(name,{name,effect:rule.效果,builtin:true});
  for (const [name,r] of Object.entries(floor || {})) {
    if (Object.hasOwn(defaults,name) || saved?.[name]===null) continue;
    if (typeof r?.效果 === 'string') list.set(name,{name,effect:r.效果,builtin:false});
  }
  for (const [name,effect] of Object.entries(saved || {})) {
    if (typeof effect === 'string') list.set(name,{name,effect,builtin:Object.hasOwn(defaults,name)});
  }
  return [...list.values()].map(r=>({...r,on:floor?.[r.name]?.开启 === true,live:floor?.[r.name]?.效果}));
}

export function editPowers(defaults,saved,floor,command) {
  const entries = powerBook(defaults,saved,floor);
  const book = new Map(entries.map(r=>[r.name,r.effect]));
  // 删除标记只留在图鉴，旧楼层仍拥有当时的生效快照。
  const deleted=new Set(Object.keys(saved||{}).filter(k=>saved[k]===null));
  const active = new Map(Object.entries(floor||{}).filter(([,v])=>v?.开启===true && typeof v.效果==='string'));
  const {op,name,effect,old} = command || {};
  const fail = () => { throw new Error('法则名称重复、内容无效或操作不允许，请检查后重试'); };
  if (op === 'clear') active.clear();
  else if (op === 'on' || op === 'off') {
    if (!book.has(name) && !(op==='off' && active.has(name))) fail();
    if (op === 'on') active.set(name,{开启:true,效果:book.get(name)});
    else active.delete(name);
  } else if (op === 'delete') {
    if (!book.has(name) || Object.hasOwn(defaults,name)) fail();
    deleted.add(name);
    book.delete(name);
    active.delete(name);
  } else if (op === 'restore' || op === 'edit') {
    const restore = op === 'restore';
    if (restore && !Object.hasOwn(defaults,name)) fail();
    const from = restore ? name : old;
    const value = restore ? defaults[name].效果 : effect?.trim();
    if (typeof name !== 'string' || !name || name.length>60 || name.trim()!==name ||
        /[./\\\n\r<>]|^(?:__proto__|constructor|prototype)$/i.test(name) || !value || value.length>3000 ||
        (from && !book.has(from)) || (name!==from && (book.has(name) || Object.hasOwn(defaults,from)))) fail();
    const wasOn = active.delete(from);
    if (from && from!==name) deleted.add(from);
    deleted.delete(name);
    book.delete(from);
    book.set(name,value);
    if (wasOn) active.set(name,{开启:true,效果:value});
  } else fail();
  return {
    saved:Object.fromEntries([...Array.from(deleted,k=>[k,null]),...[...book].filter(([key,val])=>defaults[key]?.效果!==val)]),
    floor:Object.fromEntries(active)
  };
}
