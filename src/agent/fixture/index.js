export function fixtureStart(task, emit, delay = 900, failure = '') {
  let stopped = false;
  const timers = [];
  const schedule = (ms, fn) => timers.push(setTimeout(() => { if (!stopped) fn(); }, ms));
  schedule(Math.max(20, delay / 3), () => emit({ type: 'progress', text: 'Fixture progress 1' }));
  schedule(Math.max(40, delay * 2 / 3), () => emit({ type: 'progress', text: 'Fixture progress 2' }));
  schedule(Math.max(60, delay), () => {
    if (failure && task.includes(failure)) emit({ type: 'failure', text: 'Agent execution failed. Please retry with a new task.' });
    else emit({ type: 'result', text: `Fixture response: ${task}` });
  });
  return { cancel() { stopped = true; timers.forEach(clearTimeout); } };
}
