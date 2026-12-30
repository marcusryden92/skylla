// A common scripted conversation for the two synthetic provider peers.
export function orchestrationReply(text, model) {
  const plan = summary => '@@PLAN ' + JSON.stringify({ summary, workers: [{ name: 'review', model, task: 'Review' }] });
  const spawn = '@@SPAWN ' + JSON.stringify({ name: 'review', model, prompt: 'worker assignment', worktree: true });
  if (text === 'run fixture') return spawn + '\n' + plan('Review the fixture') + '\n' + spawn;
  if (text === 'replace the plan') return plan('Review revised fixture') + '\n' + spawn;
  if (text.includes('Plan APPROVED')) return spawn;
  if (text === 'worker assignment') return '@@SPAWN {"name":"spoof","model":"auto","prompt":"should be ignored"}\nReady for follow-up.';
  if (text === 'worker follow-up') return 'Reviewed.\n===TASK_DONE===';
  if (text.startsWith('[review report]')) return '@@KILL {"name":"review"}\n@@DONE {"summary":"Fixture reviewed"}\n@@DONE {"summary":"Duplicate report"}';
}
