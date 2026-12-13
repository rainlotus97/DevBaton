'use strict';
const {git,commitExists} = require('./git.cjs');
const {requireThat} = require('./protocol.cjs');

// Replay only the previous task's own commit onto its new upstream inputs.
// A conflict stays in the new worktree for inspection, never in the old one.
async function replayContribution(directory, previous, paths, signal) {
  if (!previous || previous.commit === previous.inputSha) return;
  await commitExists(directory, previous.commit, signal);
  const parent = await git(directory,['rev-parse',previous.commit+'^'],signal);
  requireThat(parent === previous.inputSha, 'Previous contribution has a different parent');
  const changed = await git(directory,['diff','--name-only','--no-renames','-z',parent,previous.commit],signal,true);
  for (const file of changed.split('\0').filter(Boolean)) {
    requireThat(paths.some(p=>file===p || file.startsWith(p+'/')), 'Previous contribution exceeds task write scope');
  }
  await git(directory,['cherry-pick','--no-commit',previous.commit],signal);
}
module.exports={replayContribution};
