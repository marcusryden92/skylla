// Deliberately tiny stream-json peer. No network, tools or real Claude state.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { orchestrationReply } from './orchestration.js';
import { fakeAuth } from './auth.js';

const args = process.argv.slice(2);
if (await fakeAuth('claude', args)) process.exit();
const flag = key => args.includes(key) && args[args.indexOf(key) + 1];
const id = flag('--session-id') || flag('--resume');
if (!id || flag('--input-format') !== 'stream-json' || flag('--output-format') !== 'stream-json')
  throw new Error('expected a persistent Claude session');
const log = event => appendFileSync(join(process.cwd(), id + '.jsonl'), JSON.stringify(event) + '\n');
const emit = event => console.log(JSON.stringify(event));
log({ args });
emit({ type: 'system', subtype: 'init', model: flag('--model') });
let cost = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  log(message);
  if (message.type === 'control_request') {
    emit({ type: 'control_response', response: { request_id: message.request_id, subtype: 'success' } });
  }
  if (message.type !== 'user') continue;
  const text = message.message.content[0].text;
  if (text.startsWith('/compact')) {
    if (text !== '/compact empty') emit({ type: 'system', subtype: 'compact_boundary' });
    emit({ type: 'result', total_cost_usd: cost, result: 'Not enough messages to compact.' });
    continue;
  }
  if (text === 'controls') {
    for (const [request_id, tool_name, input] of [
      ['cmd', 'Bash', { command: 'echo example' }],
      ['ask', 'AskUserQuestion', { questions: [{ question: 'Color?', options: [{ label: 'blue' }] }] }],
    ]) emit({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name, input } });
  }
  // Never reflect Skylla's control markers from a prompt back into the parser.
  const reply = (process.env.SKYLLA_TEST_ORCHESTRATION ? orchestrationReply(text, 'sonnet') : undefined)
    ?? (text.includes('===') ? 'acknowledged' : 'reply ' + text);
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
  cost = cost === 0 ? 0.2 : cost + 0.15;
  emit({ type: 'result', total_cost_usd: cost });
}
