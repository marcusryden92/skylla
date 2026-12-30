// Optional Windows Electron smoke test. Uses synthetic providers and a disposable profile.
// Run with the Electron binary and ELECTRON_RUN_AS_NODE unset.
const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { mkdtempSync, mkdirSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');

const root = mkdtempSync(join(tmpdir(), 'skylla-electron-test-'));
const cwd = join(root, 'project');
mkdirSync(cwd);
process.env.USERPROFILE = process.env.HOME = root;
process.env.SKYLLA_CODEX_CLI = join(__dirname, 'fixtures', 'codex.js');
process.env.SKYLLA_CLAUDE_CLI = join(__dirname, 'fixtures', 'claude.js');
process.env.SKYLLA_TEST_CODEX = 'orchestration';
if (process.env.SKYLLA_UI_NODE) process.execPath = process.env.SKYLLA_UI_NODE;
else throw new Error('Set SKYLLA_UI_NODE to the absolute path of the Node executable.');
app.disableHardwareAcceleration();
app.setPath('userData', join(root, 'electron'));

async function until(fn, label) {
  for (let i = 0; i < 160; i++) {
    if (await fn()) return;
    await delay(50);
  }
  throw new Error('Timed out: ' + label);
}

app.whenReady().then(async () => {
  const { startServer } = await import('../src/server.js');
  const { handlers } = await import('../src/app/dashboard-handlers.js');
  const { ctx, initContext, state } = await import('../src/app/context.js');
  const { closeCodexRun } = await import('../src/app/launch.js');
  const { parseArgs } = await import('../src/util/args.js');
  initContext(parseArgs(['--direct'], cwd), { budget: 10, startIdle: true });
  let trustChecks = 0;
  const { url, broadcast, close } = await startServer({
    state, token: 'fixture', ...handlers, isTrusted: () => { trustChecks++; return true; },
  });
  ctx.rerender = broadcast;
  const win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { offscreen: true } });
  const js = async code => {
    try { return await win.webContents.executeJavaScript(code); }
    catch (error) { throw new Error(`Renderer check failed: ${code}`, { cause: error }); }
  };
  const check = (code, description) => until(() => js(code), description);
  const input = text => js(`(() => {
    const composer = document.getElementById('prompt');
    composer.value = ${JSON.stringify(text)};
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  const notices = [];
  win.webContents.on('console-message', event => {
    if (event.level === 'error') notices.push(event.message);
  });
  try {
    await win.loadURL(url);
    await check('!document.querySelector("#launcher").hidden', 'launcher visible');
    await js(`(() => { const p = document.getElementById('l-provider'); p.value = 'openai'; p.dispatchEvent(new Event('change')); })()`);
    await check('!!document.querySelector("[data-m=gpt-6-luna]")', 'Codex model catalog');
    assert.equal(await js('document.querySelector("[data-mode=bypassPermissions]").hidden'), true);
    await js('document.querySelector("[data-m=gpt-6-luna]").click(); document.getElementById("l-start").click();');
    await until(() => state.orchestrator?.ready, 'Codex ready');
    await check('document.getElementById("orch-model").value === "gpt-6-luna"', 'Codex title bar');
    assert.equal(trustChecks, 0);
    assert.equal(await js('document.getElementById("shell-btn").disabled && document.getElementById("restart-btn").disabled'), true);
    await check('document.querySelector(".ctxpct")?.textContent.includes("unavailable")', 'unavailable context');
    await input('approval');
    await check('document.querySelector(".askcard:not([hidden])")?.textContent.includes("Continue?")', 'question card');
    await js(`(() => {
      const field = document.querySelector('.aq-other');
      field.value = 'Yes';
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await until(() => state.orchestrator.lines.includes('Question answered.'), 'question answered');
    await check('!document.querySelector(".askcard:not([hidden])")', 'question card dismissed');
    await input('tools');
    await until(() => state.orchestrator.lines.some(line => line.includes('Codex request refused')), 'native command denied');
    win.setSize(520, 760);
    broadcast();
    await check('!!document.querySelector(".orchp.w-lt-560")', 'narrow tile');
    await js('document.querySelector(".orchp .head")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));');
    await check('!!document.querySelector(".orchp.max")', 'maximized tile');
    await js('document.getElementById("modelbtn").click();');
    await check('document.getElementById("modelmenu").textContent.includes("through handoff")', 'model handoff label');
    await js(`document.querySelector('#modelmenu [data-kind="model"][data-v="gpt-6.3-astra"]').click()`);
    await until(() => state.orchestrator.model === 'gpt-6.3-astra' && state.orchestrator.ready, 'model handoff');
    await input('hold');
    await until(() => state.orchestrator.session.turn?.id, 'active turn');
    await input('/stop');
    await until(() => state.orchestrator.status === 'idle', 'interrupt');
    const transcript = await js(`import('/viewer.js').then(m => m.openTranscript('orch')).then(() => document.getElementById('viewer-body').textContent)`);
    assert.match(transcript, /Question answered/);
    assert.equal(trustChecks, 0);
    assert.deepEqual(notices, []);
    const prefs = JSON.parse(readFileSync(join(root, '.skylla', 'prefs.json'), 'utf8'));
    assert.equal(prefs['skylla.launcherProvider'], 'openai');
    assert.equal(prefs['skylla.launcherModel.openai'], 'gpt-6-luna');
    await closeCodexRun();
    const switched = await js(`fetch('/open?t=fixture', { method: 'POST', body: JSON.stringify({
      dir: ${JSON.stringify(cwd)}, mode: 'current', provider: 'claude', model: 'sonnet', permMode: 'manual'
    }) }).then(response => response.json())`);
    assert.equal(switched.ok, true, switched.text);
    await check('document.getElementById("active-provider").textContent === "Claude Code"', 'Claude title bar');
    assert.equal(await js('!document.getElementById("shell-btn").disabled && !document.getElementById("restart-btn").disabled'), true);
    await input('controls');
    await check('document.querySelector(".permbar:not([hidden])")?.textContent.includes("echo example")', 'Claude command card');
    await js('document.querySelector(".p-deny").click()');
    await check('document.querySelector(".askcard:not([hidden])")?.textContent.includes("Color?")', 'Claude question');
    await js('document.querySelector(".aq-opt").click()');
    await check('!document.querySelector(".askcard:not([hidden])")', 'Claude question answered');
    assert.ok(trustChecks > 0);
    console.log('Electron UI smoke passed on both providers: provider selection, capability controls, question, denial, model handoff, interrupt and history.');
  } finally {
    if (state.provider === 'openai') await closeCodexRun({ cancel: true });
    else if (state.orchestrator?.active) {
      const exited = once(state.orchestrator, 'exit');
      state.orchestrator.kill();
      await exited;
    }
    await close();
    win.destroy();
  }
}).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
app.on('will-quit', () => {
  try { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Electron may still have the profile open */ }
});
