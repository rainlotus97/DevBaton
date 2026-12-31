'use strict';

function validateGroup(tasks, selected) {
  if (!Array.isArray(tasks) || !Array.isArray(selected) || selected.length === 0) {
    throw new Error('任务列表无效或未选择任务');
  }

  const byId = new Map();
  for (const task of tasks) {
    if (byId.has(task.id)) throw new Error('任务列表中存在重复编号');
    byId.set(task.id, task);
  }

  const seen = new Set();
  let group;
  const matched = [];
  for (const entry of selected) {
    if (!entry || !byId.has(entry.id)) throw new Error('所选任务不存在');
    if (seen.has(entry.id)) throw new Error('不能重复选择同一任务');
    seen.add(entry.id);

    const task = byId.get(entry.id);
    group ??= task.group;
    if (typeof group !== 'string' || !group.trim() || task.group !== group) {
      throw new Error('所选任务必须属于同一个非空分组');
    }
    if (task.state !== 'done') throw new Error('所选任务尚未完成');
    if (entry.round !== task.round) throw new Error('所选任务的轮次不匹配');
    if (typeof entry.tree !== 'string' || entry.tree.length !== 64 ||
        !/^[0-9a-f]+$/i.test(entry.tree) || entry.tree !== task.result?.tree) {
      throw new Error('所选任务的 SHA256 树哈希无效或不匹配');
    }
    matched.push(task);
  }

  if (tasks.some(task => task.group === group && task.state === 'done' && task.result?.tree && !seen.has(task.id))) throw new Error('请重新读取本组已完成的成果');
  return matched;
}

module.exports = { validateGroup };
