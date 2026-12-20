export function fixtureStart(task, emit, delay = 900, failure = '', tools = []) {
  let stopped = false;
  const timers = [];
  const schedule = (ms, fn) => timers.push(setTimeout(() => { if (!stopped) fn(); }, ms));
  schedule(Math.max(20, delay / 3), () => emit({ type: 'progress', text: 'Fixture progress 1' }));
  schedule(Math.max(40, delay * 2 / 3), () => emit({ type: 'progress', text: 'Fixture progress 2' }));
  schedule(Math.max(60, delay), () => {
    if (failure && task.includes(failure)) emit({ type: 'failure', text: 'Agent execution failed. Please retry with a new task.' });
    else if (typeof task === 'string' && task.startsWith('fixture:tools ')) {
      (async () => {
        const input = JSON.parse(task.slice('fixture:tools '.length));
        if (!Array.isArray(input)) throw new Error('Fixture tool input must be an array.');
        const results = [];
        for (const call of input) {
          const tool = tools.find(item => item.name === call.name);
          if (!tool?.handler) throw new Error('Fixture tool unavailable.');
          const value = await tool.handler(call.args || {}, {});
          results.push({ name: call.name, value });
        }
        if (!stopped) emit({ type: 'result', text: `Fixture tools: ${JSON.stringify(results)}` });
      })().catch(error => { if (!stopped) emit({ type: 'failure', text: error.status ? `Fixture tool failed (${error.status}): ${error.message}` : 'Agent execution failed. Please retry with a new task.' }); });
    }
    else emit({ type: 'result', text: `Fixture response: ${task}` });
  });
  return { cancel() { stopped = true; timers.forEach(clearTimeout); } };
}
