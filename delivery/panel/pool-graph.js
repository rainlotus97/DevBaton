// Pure graph shared by the plan preview and the runner. Preserve the signed
// task graph. Redundant edges can make a simple chain look like a fork.
(function (root) {
  'use strict';
  function graph(tasks) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    if (!tasks.length || byId.size !== tasks.length) throw Error('任务池需要非空且唯一的任务编号');
    const parents = new Map(), children = new Map(), seen = new Set(), ancestors = new Map();
    const order = [];
    function visit(id) {
      if (ancestors.has(id)) return ancestors.get(id);
      if (seen.has(id)) throw Error('任务依赖形成循环 · ' + id);
      seen.add(id);
      const task = byId.get(id);
      if (!task) throw Error('缺少前置任务 · ' + id);
      const deps = [...new Set(task.dependsOn || [])];
      const inherited = new Set();
      for (const dep of deps) for (const key of visit(dep)) inherited.add(key);
      const direct = deps.filter(dep => !inherited.has(dep));
      parents.set(id, direct);
      for (const dep of direct) children.get(dep).push(id);
      children.set(id, []);
      for (const dep of deps) inherited.add(dep);
      ancestors.set(id, inherited);
      order.push(id);
      return inherited;
    }
    for (const task of tasks) visit(task.id);
    const owner = new Map(), groups = [];
    for (const id of order) {
      const deps = parents.get(id);
      let group;
      if (deps.length === 1 && children.get(deps[0]).length === 1) {
        group = owner.get(deps[0]);
      } else {
        group = { key:id, ids:[], dependsOn:deps.map(dep => owner.get(dep).key) };
        groups.push(group);
      }
      group.ids.push(id);
      owner.set(id, group);
    }
    return groups;
  }

  // A fork exposes independent branches. Selecting a branch does not
  // authorize missing parents. Joins unlock once every parent is authorized.
  function batch(tasks, selected) {
    const groups = graph(tasks);
    const choices = groups.filter(group => group.dependsOn.length <= 1);
    if (!Array.isArray(selected) || !selected.length ||
        new Set(selected).size !== selected.length ||
        selected.some(id => !choices.some(group => group.key === id))) {
      throw Error('请选择完整、可独立启动的任务组');
    }
    const enabled = new Set(selected);
    for (const group of groups) {
      const ready = group.dependsOn.every(id => enabled.has(id));
      if (enabled.has(group.key) && !ready) throw Error('请先选择前置任务组 · ' + group.dependsOn.join('、'));
      if (group.dependsOn.length > 1 && ready) enabled.add(group.key);
    }
    const ordered = [], pending = new Set(groups), done = new Set();
    const priority = group => selected.includes(group.key) ? selected.indexOf(group.key)
      : enabled.has(group.key) ? selected.length : Infinity;
    while (pending.size) {
      const next = [...pending].filter(group => group.dependsOn.every(dep => done.has(dep)))
        .sort((a,b) => priority(a) - priority(b))[0];
      ordered.push(next);
      done.add(next.key);
      pending.delete(next);
    }
    return { groups:ordered, order:ordered.flatMap(group => group.ids),
      released:ordered.filter(group => enabled.has(group.key)).flatMap(group => group.ids) };
  }
  if (typeof module !== 'undefined') module.exports = { graph, batch };
  else root.DevBatonGraph = { graph, batch };
})(globalThis);
