'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const { createService, resolveOwnerTarget } = require('../service.cjs');

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2p-plugin-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function setupActiveRun(dataDir, {
  id = randomUUID(),
  network = 'foolsnet',
  created = Date.now(),
  worker = { pid: 1001, name: 'powershell', ticks: '639000000000000000' },
  core = { pid: 2002, name: 'easytier-core', ticks: '639000000000000001' },
  ready = { pid: 2002, port: 49656 },
  done = null,
  error = null,
  stop = null,
} = {}) {
  const runDir = path.join(dataDir, 'run', id);
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(path.join(dataDir, 'active.json'), JSON.stringify({ id, created, network }));
  if (worker) await fs.writeFile(path.join(runDir, 'worker.json'), JSON.stringify(worker));
  if (core) await fs.writeFile(path.join(runDir, 'core.json'), JSON.stringify(core));
  if (ready) await fs.writeFile(path.join(runDir, 'ready.json'), JSON.stringify(ready));
  if (done !== null) await fs.writeFile(path.join(runDir, 'done'), done);
  if (error !== null) await fs.writeFile(path.join(runDir, 'error'), error);
  if (stop !== null) await fs.writeFile(path.join(runDir, 'stop'), stop);
  return { id, runDir };
}

test('resolveOwnerTarget binds Electron renderer to host parent PID and falls back otherwise', () => {
  assert.deepEqual(
    resolveOwnerTarget({ type: 'renderer', pid: 48584, ppid: 23792 }),
    { pid: 23792, fallbackPid: 48584, requireSameName: true },
  );
  assert.deepEqual(
    resolveOwnerTarget({ type: 'renderer', pid: 48584, ppid: 0 }),
    { pid: 48584, fallbackPid: 48584, requireSameName: false },
  );
  assert.deepEqual(
    resolveOwnerTarget({ type: 'browser', pid: 23792, ppid: 12440 }),
    { pid: 23792, fallbackPid: 23792, requireSameName: false },
  );
  assert.deepEqual(
    resolveOwnerTarget({ pid: 9999, ppid: 1234 }),
    { pid: 9999, fallbackPid: 9999, requireSameName: false },
  );
});

test('reattaches to live run after renderer reload and respects lightweight status caching', async () => {
  await withTempDir(async (dataDir) => {
    await setupActiveRun(dataDir, { network: 'foolsnet' });

    let cliCalls = 0;
    const cliStdout = JSON.stringify([
      { cost: 'Local', ipv4: '10.126.126.1', hostname: 'DESKTOP' },
      { cost: 'relay', ipv4: '10.126.126.2', hostname: 'iPad', lat_ms: '42.5' },
    ]);

    const service = createService(dataDir, () => {}, {
      processMatches: async (record, expectedName) => {
        if (!record) return false;
        return expectedName === 'powershell' || expectedName === 'easytier-core';
      },
      run: async () => {
        cliCalls += 1;
        return cliStdout;
      },
    });

    const light1 = await service.status({ lightweight: true });
    assert.equal(cliCalls, 0);
    assert.equal(light1.network, 'foolsnet');
    assert.equal(light1.phase, 'waiting');
    assert.ok(service.log().some((entry) => entry.text.includes('自动恢复')));

    const full = await service.status({ lightweight: false });
    assert.equal(cliCalls, 1);
    assert.equal(full.phase, 'connected');
    assert.equal(full.network, 'foolsnet');
    assert.equal(full.ip, '10.126.126.1');
    assert.equal(full.peers.length, 1);
    assert.equal(full.peers[0].name, 'iPad');
    assert.equal(full.peers[0].link, '中继');
    assert.equal(full.peers[0].delay, 42.5);

    const light2 = await service.status({ lightweight: true });
    assert.equal(cliCalls, 1);
    assert.equal(light2.phase, 'connected');
    assert.equal(light2.ip, '10.126.126.1');
    assert.equal(light2.peers.length, 1);
  });
});

test('lightweight status detects unexpected core-exit and owner-exit stops and updates logs', async () => {
  await withTempDir(async (dataDir) => {
    const { runDir: runDir1 } = await setupActiveRun(dataDir, { network: 'foolsnet' });
    let cliCalls = 0;
    const service1 = createService(dataDir, () => {}, {
      processMatches: async () => true,
      run: async () => {
        cliCalls += 1;
        return JSON.stringify([{ cost: 'Local', ipv4: '10.126.126.1', hostname: 'PC' }]);
      },
    });

    const ready = await service1.status({ lightweight: false });
    assert.equal(ready.phase, 'ready');
    assert.equal(cliCalls, 1);

    await fs.writeFile(path.join(runDir1, 'error'), 'core-exit:1');
    await fs.writeFile(path.join(runDir1, 'done'), 'core-exit');

    const afterCoreExit = await service1.status({ lightweight: true });
    assert.equal(cliCalls, 1);
    assert.equal(afterCoreExit.phase, 'stopped');
    assert.equal(afterCoreExit.message, 'EasyTier 内核已退出，退出码 1。');
    await assert.rejects(fs.stat(path.join(dataDir, 'active.json')), { code: 'ENOENT' });

    const savedEvents1 = JSON.parse(await fs.readFile(path.join(dataDir, 'events.json'), 'utf8'));
    assert.ok(savedEvents1.some((entry) => entry.text === 'EasyTier 内核已退出，退出码 1。'));
  });

  await withTempDir(async (dataDir) => {
    const { runDir: runDir2 } = await setupActiveRun(dataDir, { network: 'foolsnet' });
    let cliCalls = 0;
    const service2 = createService(dataDir, () => {}, {
      processMatches: async () => true,
      run: async () => {
        cliCalls += 1;
        return JSON.stringify([{ cost: 'Local', ipv4: '10.126.126.1', hostname: 'PC' }]);
      },
    });

    await service2.status({ lightweight: true });
    await fs.writeFile(path.join(runDir2, 'done'), 'owner-exit');

    const afterOwnerExit = await service2.status({ lightweight: true });
    assert.equal(cliCalls, 0);
    assert.equal(afterOwnerExit.phase, 'stopped');
    assert.equal(afterOwnerExit.message, '宿主进程已退出，EasyTier 已停止。');
    await assert.rejects(fs.stat(path.join(dataDir, 'active.json')), { code: 'ENOENT' });

    const savedEvents2 = JSON.parse(await fs.readFile(path.join(dataDir, 'events.json'), 'utf8'));
    assert.ok(savedEvents2.some((entry) => entry.text === '宿主进程已退出，EasyTier 已停止。'));
  });
});

test('shutdown on freshly reloaded service reattaches, writes stop marker, waits for done, and clears active.json', async () => {
  await withTempDir(async (dataDir) => {
    const { runDir } = await setupActiveRun(dataDir, { network: 'foolsnet' });
    const service = createService(dataDir, () => {}, {
      processMatches: async () => true,
    });

    const stopper = (async () => {
      const stopPath = path.join(runDir, 'stop');
      for (let i = 0; i < 50; i += 1) {
        try {
          await fs.stat(stopPath);
          await fs.writeFile(path.join(runDir, 'done'), 'stopped');
          return true;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      }
      return false;
    })();

    await service.shutdown();
    assert.equal(await stopper, true);
    await assert.rejects(fs.stat(path.join(dataDir, 'active.json')), { code: 'ENOENT' });
    const stoppedStatus = await service.status({ lightweight: true });
    assert.equal(stoppedStatus.phase, 'stopped');
  });
});

test('startup cleanup handles completed run with error and persists events across service instances', async () => {
  await withTempDir(async (dataDir) => {
    await setupActiveRun(dataDir, {
      network: 'foolsnet',
      done: 'core-exit',
      error: 'core-exit:2',
    });

    const service1 = createService(dataDir, () => {});
    const st = await service1.status({ lightweight: true });
    assert.equal(st.phase, 'stopped');
    assert.equal(st.message, 'EasyTier 内核已退出，退出码 2。');
    await assert.rejects(fs.stat(path.join(dataDir, 'active.json')), { code: 'ENOENT' });

    const savedEvents = JSON.parse(await fs.readFile(path.join(dataDir, 'events.json'), 'utf8'));
    assert.ok(savedEvents.some((entry) => entry.text === 'EasyTier 内核已退出，退出码 2。'));

    const service2 = createService(dataDir, () => {});
    await service2.status({ lightweight: true });
    assert.ok(service2.log().some((entry) => entry.text === 'EasyTier 内核已退出，退出码 2。'));
  });
});

test('worker.ps1 passes PowerShell AST syntax check with zero parse errors', async () => {
  const workerPath = path.resolve(__dirname, '../worker.ps1');
  const systemDir = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const powershell = path.join(systemDir, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script =
    "$errors = $null; $tokens = $null; " +
    `[void][System.Management.Automation.Language.Parser]::ParseFile('${workerPath.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors); ` +
    'Write-Output $errors.Count; ' +
    'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }';
  const encoded = Buffer.from(script, 'utf16le').toString('base64');

  const stdout = await new Promise((resolve, reject) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 15000 },
      (error, out) => (error ? reject(error) : resolve(out.trim())));
  });
  assert.equal(stdout, '0');
});

test('autoConnect defaults to false, supports partial config, and is preserved across save()', async () => {
  await withTempDir(async (dataDir) => {
    const service = createService(dataDir, () => {}, {
      ps: async () => 'enc-secret',
    });

    assert.deepEqual(await service.config(), {
      name: '',
      hostname: '',
      peer: '',
      ipv4: '',
      kcp: false,
      ipv6: true,
      autoConnect: false,
      hasSecret: false,
    });

    const partial = await service.setAutoConnect(true);
    assert.deepEqual(partial, {
      name: '',
      hostname: '',
      peer: '',
      ipv4: '',
      kcp: false,
      ipv6: true,
      autoConnect: true,
      hasSecret: false,
    });
    await assert.rejects(service.connect(), /请先保存网络名称、密钥和节点地址。/);

    const saved = await service.save({
      name: 'foolsnet',
      hostname: 'DESKTOP-TEST',
      peer: 'tcp://127.0.0.1:11010',
      ipv4: '10.126.126.1/24',
      kcp: true,
      ipv6: false,
      secret: 'my-secret',
    });
    assert.deepEqual(saved, {
      name: 'foolsnet',
      hostname: 'DESKTOP-TEST',
      peer: 'tcp://127.0.0.1:11010',
      ipv4: '10.126.126.1/24',
      kcp: true,
      ipv6: false,
      autoConnect: true,
      hasSecret: true,
    });

    const disabled = await service.setAutoConnect(false);
    assert.equal(disabled.autoConnect, false);
    assert.equal(disabled.name, 'foolsnet');
    assert.equal(disabled.hostname, 'DESKTOP-TEST');
    assert.equal(disabled.peer, 'tcp://127.0.0.1:11010');
    assert.equal(disabled.ipv4, '10.126.126.1/24');
    assert.equal(disabled.kcp, true);
    assert.equal(disabled.ipv6, false);
    assert.equal(disabled.hasSecret, true);

    const rawConfig = JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    assert.equal(rawConfig.protectedSecret, 'enc-secret');
    assert.equal(rawConfig.autoConnect, false);

    assert.ok(service.log().some((entry) => entry.text.includes('已开启启动插件时自动连接')));
    assert.ok(service.log().some((entry) => entry.text.includes('已关闭启动插件时自动连接')));

    const savedEvents = JSON.parse(await fs.readFile(path.join(dataDir, 'events.json'), 'utf8'));
    assert.ok(savedEvents.some((entry) => entry.text.includes('已开启启动插件时自动连接')));
    assert.ok(savedEvents.some((entry) => entry.text.includes('已关闭启动插件时自动连接')));
  });
});

test('legacy config.json without autoConnect reads back as false', async () => {
  await withTempDir(async (dataDir) => {
    await fs.writeFile(path.join(dataDir, 'config.json'), JSON.stringify({
      name: 'legacy-net',
      peer: 'tcp://127.0.0.1:11010',
      ipv4: '',
      kcp: false,
      ipv6: true,
      protectedSecret: 'legacy-enc',
    }));

    const service = createService(dataDir, () => {});
    const cfg = await service.config();
    assert.deepEqual(cfg, {
      name: 'legacy-net',
      hostname: '',
      peer: 'tcp://127.0.0.1:11010',
      ipv4: '',
      kcp: false,
      ipv6: true,
      autoConnect: false,
      hasSecret: true,
    });
  });
});
