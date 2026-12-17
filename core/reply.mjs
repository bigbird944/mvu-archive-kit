// 酒馆助手创建的回复可能没有 send_date。酒馆会把 extra 随候选保存、切换和还原。
export function replyId(row) {
  if (row?.send_date != null && row.send_date !== '') return row.send_date;
  const key = row?.extra?.mvk_archive_id;
  return typeof key === 'string' && /^mvk-[0-9a-f]{32}$/.test(key) ? key : null;
}

export function messageSig(row) {
  const id = replyId(row);
  return id == null ? '' : `${String(id)}|${row.is_user ? 'u' : 'a'}`;
}
