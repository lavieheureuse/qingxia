'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRuntime, isCliPrivilegeNotice } = require('../core/runtime.cjs');
const { parseRustDesk2Toml } = require('../core/rustdesk-codec.cjs');

test('queryEnvironment 正确识别 PowerShell 空对象 {} 为未安装服务', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-rt-'));
  try {
    const rt = createRuntime({
      dataDir: dir,
      ps: {
        psQuote: (v) => `'${v}'`,
        async runPowerShell() {
          return JSON.stringify({ service: {}, processes: [] });
        },
        async runElevatedPowerShell() {
          throw new Error('不应触发提权');
        },
      },
    });
    const env = await rt.queryEnvironment();
    assert.equal(env.service.installed, false);
    assert.equal(env.service.running, false);
    assert.equal(env.mode, 'stopped');

    // 若系统存在指向丢失路径的残留 RustDesk 服务，应识别为 service-broken + exeMissing
    const rtBroken = createRuntime({
      dataDir: dir,
      ps: {
        psQuote: (v) => `'${v}'`,
        async runPowerShell() {
          return JSON.stringify({
            service: {
              Name: 'RustDesk',
              State: 'Stopped',
              StartMode: 'Auto',
              PathName: '"C:\\NonExistent\\RustDesk\\RustDesk.exe" --service',
            },
            processes: [],
          });
        },
      },
    });
    const brokenEnv = await rtBroken.queryEnvironment(path.join(dir, 'bin', 'rustdesk.exe'));
    assert.equal(brokenEnv.service.installed, true);
    assert.equal(brokenEnv.service.exeMissing, true);
    assert.equal(brokenEnv.mode, 'service-broken');

    // 验证 buildInstallServiceScript 默认手动启动（start= demand）、注册统一目录、配置 ACL 与防火墙规则
    const script = rtBroken.buildInstallServiceScript({
      exePath: path.join(dir, 'bin', 'rustdesk.exe'),
      isUnpacked: true,
    });
    assert.equal(script.includes('InstallState\\RustDesk'), true);
    assert.equal(script.includes('sc.exe config'), true);
    assert.equal(script.includes('start= demand'), true);
    assert.equal(script.includes('start= auto'), false);
    assert.equal(script.includes('Qingxia RustDesk Inbound'), true);
    assert.equal(script.includes('icacls'), true);
    assert.equal(script.includes(path.join(dir, 'bin', 'rustdesk.exe')), true);

    const autoScript = rtBroken.buildInstallServiceScript({
      exePath: path.join(dir, 'bin', 'rustdesk.exe'),
      isUnpacked: true,
      bootAutoStart: true,
    });
    assert.equal(autoScript.includes('start= auto'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isCliPrivilegeNotice 与 queryCliSnapshot 拦截 RustDesk 1.5.0 便携版权限提示', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cli-'));
  try {
    assert.equal(isCliPrivilegeNotice('Installation and administrative privileges required!'), true);
    assert.equal(isCliPrivilegeNotice('123456789'), false);

    let optionCallCount = 0;
    const rt = createRuntime({
      dataDir: dir,
      ps: { psQuote: (v) => `'${v}'`, async runPowerShell() { return '{}'; } },
      execFileImpl: (exe, args, opts, cb) => {
        if (args[0] === '--get-id') {
          return cb(null, '123456789\r\n', '');
        }
        if (args[0] === '--option') {
          optionCallCount += 1;
          return cb(null, 'Installation and administrative privileges required!\r\n', '');
        }
        cb(null, '', '');
      },
    });

    const snap = await rt.queryCliSnapshot('C:\\mock\\rustdesk.exe', { probeOptions: true });
    assert.equal(snap.selfId, '123456789');
    assert.equal(snap.host, undefined);
    assert.equal(snap.verificationMethod, undefined);
    assert.equal(optionCallCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('便携模式下 applyServerConfig 原子更新 RustDesk2.toml 且不触发 UAC；改固定密码给出明确引导', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-toml-'));
  try {
    const appData = path.join(root, 'appdata');
    const dataDir = path.join(root, 'plugin-data');
    let elevatedCalled = false;

    const rt = createRuntime({
      dataDir,
      env: { APPDATA: appData, SystemRoot: path.join(root, 'win') },
      ps: {
        psQuote: (v) => `'${v}'`,
        async runPowerShell() { return '{}'; },
        async runElevatedPowerShell() {
          elevatedCalled = true;
          return 0;
        },
      },
    });

    const res = await rt.applyServerConfig({
      exePath: 'C:\\mock\\rustdesk.exe',
      serviceInstalled: false,
      host: 'rdp.example.com',
      relay: '',
      api: '',
      key: 'SAMPLE_KEY_999',
      directServer: true,
    });

    assert.equal(elevatedCalled, false);
    assert.equal(res.method, 'toml');
    assert.equal(res.elevated, false);

    const parsed = parseRustDesk2Toml(fs.readFileSync(res.tomlPath, 'utf8'));
    assert.equal(parsed.host, 'rdp.example.com');
    assert.equal(parsed.key, 'SAMPLE_KEY_999');
    assert.equal(parsed.directServer, true);

    await assert.rejects(
      () => rt.applySecurityConfig({
        exePath: 'C:\\mock\\rustdesk.exe',
        serviceInstalled: false,
        password: 'NewPassword123',
        verificationMethod: 'use-permanent-password',
      }),
      /安装无人值守服务/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('服务模式 applyServerConfig 使用 --option 写入并校验，不再依赖会被静默忽略的 --config 明文', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-svccfg-'));
  try {
    let captured = '';
    const rt = createRuntime({
      dataDir: dir,
      ps: {
        psQuote: (v) => `'${String(v).replace(/'/g, "''")}'`,
        async runPowerShell() { return '{}'; },
        async runElevatedPowerShell(script) { captured = script; return 0; },
      },
    });
    const res = await rt.applyServerConfig({
      exePath: 'C:\\mock\\rustdesk.exe',
      serviceInstalled: true,
      host: 'rdp.example.com',
      relay: '',
      api: '',
      key: 'SAMPLE_KEY',
      directServer: true,
    });
    assert.equal(res.method, 'cli');
    assert.equal(captured.includes("'custom-rendezvous-server', 'rdp.example.com'"), true);
    assert.equal(captured.includes("'key', 'SAMPLE_KEY'"), true);
    assert.equal(captured.includes("'--config'"), false);
    assert.equal(captured.includes('Restart-Service'), true);
    assert.equal(captured.includes("$cur -ne 'rdp.example.com'"), true);

    // 验证 setServiceStartMode 与 setDirectServer
    await rt.setServiceStartMode(true);
    assert.equal(captured.includes("start= auto"), true);
    assert.equal(captured.includes('LCRPWPLO'), true);
    await rt.setServiceStartMode(false);
    assert.equal(captured.includes("start= demand"), true);

    const dsService = await rt.setDirectServer({
      exePath: 'C:\\mock\\rustdesk.exe',
      serviceInstalled: true,
      enabled: true,
    });
    assert.equal(dsService.method, 'cli');
    assert.equal(captured.includes("'direct-server', 'Y'"), true);
    assert.equal(captured.includes("$cur -ne 'Y'"), true);

    // 验证 stopPluginCompanionProcesses 仅按精确路径 + 伴随参数过滤并解析 PID
    let psQuery = '';
    const rtComp = createRuntime({
      dataDir: dir,
      ps: {
        psQuote: (v) => `'${String(v).replace(/'/g, "''")}'`,
        async runPowerShell(s) {
          psQuery = s;
          return JSON.stringify([27636]);
        },
      },
    });
    const compRes = await rtComp.stopPluginCompanionProcesses('C:\\mock\\rustdesk.exe');
    assert.deepEqual(compRes.stoppedPids, [27636]);
    assert.equal(psQuery.includes('--tray|--server|--cm'), true);
    assert.equal(psQuery.includes('c:\\mock\\rustdesk.exe'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
