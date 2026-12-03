// Stand-in for the claude CLI in worker-smoke.js: speaks just enough stream-json
// to drive a Worker. No network, no spend. Selected via SKYLLA_CLAUDE_CLI.
//   "PERM" in a prompt -> asks permission for a Bash call before answering
//   "SLOW" in a prompt -> stays mid-turn until interrupted
//   anything else      -> echoes the prompt and ends the turn
const out = obj => process.stdout.write(JSON.stringify(obj) + '\n');
const ok = id => out({ type: 'control_response', response: { subtype: 'success', request_id: id } });
const usage = { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 };

let total = 0;       // total_cost_usd is a running total for the process, like the real CLI
let awaitingPerm = false;

const say = text => out({ type: 'assistant', message: { usage, content: [{ type: 'text', text }] } });
const result = (is_error = false) => { total += 0.01; out({ type: 'result', is_error, total_cost_usd: total }); };

function runBash() {
  out({ type: 'assistant', message: { usage, content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'echo hi' } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'hi\nthere' }] } });
  say('ran it');
  result();
}

function onMessage(m) {
  if (m.type === 'user') {
    const text = m.message.content[0].text;
    if (text.includes('PERM')) {
      awaitingPerm = true;
      out({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi' } } });
    } else if (text.includes('SLOW')) {
      say('working');
    } else {
      say(`echo: ${text}`);
      result();
    }
  } else if (m.type === 'control_request') {
    const { subtype, mode } = m.request;
    if (subtype === 'set_permission_mode' && mode === 'auto') {
      out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'auto unavailable' } });
    } else {
      ok(m.request_id);
      if (subtype === 'interrupt') result();
    }
  } else if (m.type === 'control_response' && awaitingPerm) {
    awaitingPerm = false;
    if (m.response.response.behavior === 'allow') runBash();
    else { say('denied'); result(); }
  }
}

out({ type: 'system', subtype: 'init', model: 'fake-model' });
process.stderr.write('fake stderr\n');

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) onMessage(JSON.parse(line));
  }
});
process.stdin.on('end', () => process.exit(0));
