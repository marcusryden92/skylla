import { project, stop, until } from './offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Worker } from '../src/worker.js';
import { registerProvider, getProvider } from '../src/providers/index.js';

class DelayedSession extends EventEmitter {
  sent = [];
  open({ id }) {
    setImmediate(() => this.emit('ready', id ?? 'native-thread'));
  }
  send(text) {
    this.sent.push(text);
    setImmediate(() => {
      this.emit('text', 'reply ' + text);
      this.emit('result', { failed: false });
    });
  }
  kill() { this.emit('exit', { code: 0 }); }
}

registerProvider({
  id: 'delayed', label: 'Delayed', capabilities: { resume: true },
  createSession: () => new DelayedSession(),
});

const create = provider => new Worker({ provider, model: 'sonnet', direct: true, cwd: project() });

for (const provider of ['claude', 'delayed']) {
  test(provider + ' opens, sends in order, closes and resumes the same identity', async t => {
    const w = create(provider);
    t.after(() => stop(w));
    const replies = [];
    w.on('text', text => replies.push(text));
    w.start('first');
    assert.ok(w.active);
    w.send('second');
    await until(() => replies.length === 2 && w.status === 'idle', 'both replies');
    const [id] = w.sessionIds;
    assert.ok(id);
    await stop(w);
    w.resume('third');
    await until(() => replies.length === 3 && w.status === 'idle', 'resumed turn');
    assert.deepEqual(replies, ['reply first', 'reply second', 'reply third']);
    assert.deepEqual(w.sessionIds, [id]);
    assert.equal(w.generation, 1);
  });
}

test('cancelled openings and stale replies cannot affect a replacement', async () => {
  const w = create('delayed');
  w.start('cancelled');
  const stale = w.session;
  assert.equal(w.ready, false);
  assert.throws(() => w.start('duplicate'), /already running/);
  w.interrupt();
  assert.equal(w.active, false);
  w.start('replacement');
  w.send('queued');
  await until(() => w.ready, 'native id');
  stale.emit('ready', 'wrong');
  stale.emit('usage', { costDelta: 100 });
  stale.emit('line', 'stale');
  stale.emit('exit', { code: 1 });
  assert.deepEqual(w.sessionIds, ['native-thread']);
  assert.deepEqual(w.session.sent, ['replacement', 'queued']);
  assert.deepEqual(stale.sent, []);
  assert.equal(w.cost, 0);
  assert.ok(!w.lines.includes('stale'));
  assert.equal(w.setModel('other'), false);
  assert.equal(w.model, 'sonnet');
  assert.equal(w.setEffort('max'), false);
  assert.equal(w.effort, undefined);
  assert.equal(w.setPermissionMode('manual'), false);
  assert.equal(w.effectiveMode, null);
  assert.equal(w.permissionMode, 'acceptEdits');
  await stop(w);
});

test('failed startup releases capacity without recording a nonexistent thread', async () => {
  assert.throws(() => getProvider('unregistered'), /Unknown provider/);
  registerProvider({
    id: 'broken', label: 'Broken', capabilities: {},
    createSession() {
      const session = new DelayedSession();
      session.open = async () => { throw new Error('offline'); };
      return session;
    },
  });
  const w = create('broken');
  let exits = 0;
  w.on('exit', () => exits++);
  w.start('never sent');
  await until(() => !w.active, 'startup failure');
  assert.equal(w.status, 'error');
  assert.deepEqual(w.sessionIds, []);
  assert.equal(exits, 1);
});
