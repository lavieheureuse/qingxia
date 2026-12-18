'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../core/config.cjs');
const { createService } = require('../core/service.cjs');

function createHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-svc-'));
  const store = createStore({
    dataDir: dir,
    protectSecret: async (s) => `ENC:${s}`,
    unprotectSecret: async (s) => s.replace(/^ENC:/, ''),
  });

  const calls = [];
  let mode = 'stopped';
  let managedRecord = null;
  let serviceInstalled = false;
  let serviceRunning = false;
  let bootAutoStart = false;
  let connectionSnap = {
    status: 'online',
    targetHost: 'rdp.example.com',
    latencyMs: 42,
    directListening: true,
    retryCount: 0,
    logFile: 'mock.log',
  };

  const runtime = {
    readManagedRecord: () => managedRecord,
    async queryEnvironment() {
      return {
        mode,
        service: {
          installed: serviceInstalled,
          running: serviceRunning,
          state: serviceRunning ? 'Running' : (serviceInstalled ? 'Stopped' : ''),
          startMode: serviceInstalled ? (bootAutoStart ? 'Auto' : 'Manual') : '',
          bootAutoStart,
          exeMissing: false,
          isPluginKernel: true,
          exePath: serviceInstalled ? 'C:\\mock\\rustdesk.exe' : '',
          pid: serviceRunning ? 4321 : null,
        },
        managedProcess: managedRecord,
        externalProcesses: [],
      };
    },
    async stopServiceNonElevated(exePath) {
      calls.push(`stopServiceNonElevated:${exePath || ''}`);
      serviceRunning = false;
      mode = 'service-stopped';
      return { stopped: true };
    },
    async stopPluginCompanionProcesses(exePath) {
      calls.push(`stopPluginCompanionProcesses:${exePath || ''}`);
      return { stoppedPids: [27636] };
    },
    readTomlConfigSnapshot: () => ({
      host: 'rdp.example.com',
      relay: '',
      api: '',
      key: 'TEST_KEY_123',
      directServer: false,
      verificationMethod: 'use-permanent-password',
      sourceFile: 'mock.toml',
    }),
    readServerConnectionSnapshot: () => Object.assign({}, connectionSnap),
    async queryCliSnapshot() {
      return {
        selfId: '123456789',
        host: 'rdp.example.com',
        relay: '',
        api: '',
        key: 'TEST_KEY_123',
        directServer: false,
        verificationMethod: 'use-permanent-password',
      };
    },
    scanHistoricalPeers: () => [
      { id: '999888777', hostname: 'DEV-PC', username: 'dev', platform: 'Windows' },
    ],
    async installAndStartService(opts = {}) {
      calls.push(`installAndStartService:${opts.bootAutoStart ? 'auto' : 'demand'}`);
      serviceInstalled = true;
      serviceRunning = true;
      mode = 'service';
    },
    async setServiceStartMode(autoStart) {
      bootAutoStart = Boolean(autoStart);
      calls.push(`setServiceStartMode:${autoStart ? 'auto' : 'demand'}`);
    },
    async setDirectServer({ enabled }) {
      calls.push(`setDirectServer:${enabled ? 'Y' : 'N'}`);
      return { elevated: serviceInstalled, method: serviceInstalled ? 'cli' : 'toml', needsRestart: !serviceInstalled };
    },
    async controlService(action) {
      calls.push(`controlService:${action}`);
      if (action === 'stop') {
        serviceRunning = false;
        mode = 'service-stopped';
      } else if (action === 'start' || action === 'restart') {
        serviceRunning = true;
        mode = 'service';
      }
    },
    async uninstallService() {
      calls.push('uninstallService');
      serviceInstalled = false;
      serviceRunning = false;
      mode = 'stopped';
    },
    startManagedPortable() {
      calls.push('startManagedPortable');
      managedRecord = { pid: 9999, exePath: 'C:\\mock\\rustdesk.exe' };
      mode = 'portable-managed';
      return managedRecord;
    },
    async stopManagedPortable() {
      calls.push('stopManagedPortable');
      if (!managedRecord) return { stopped: false };
      const pid = managedRecord.pid;
      managedRecord = null;
      mode = 'stopped';
      return { stopped: true, pid };
    },
    async applyServerConfig(payload) {
      calls.push(`applyServerConfig:${payload.host || 'public'}`);
      return { elevated: serviceInstalled };
    },
    async applySecurityConfig(payload) {
      calls.push(`applySecurityConfig:${payload.verificationMethod || ''}`);
      return { elevated: serviceInstalled };
    },
    launchConnect({ id, mode: connMode }) {
      calls.push(`launchConnect:${connMode}:${id}`);
      return { pid: 7777, id, mode: connMode };
    },
    launchNativeGui() {
      calls.push('launchNativeGui');
      return { pid: 8888 };
    },
  };

  const binary = {
    async discoverBinary() {
      return {
        ready: true,
        exePath: 'C:\\mock\\rustdesk.exe',
        dir: 'C:\\mock',
        source: 'local-portable',
        label: '本机用户版',
        version: '1.5.0',
        isUnpacked: true,
        hasLibrustdeskDll: true,
        size: 369520,
        allFound: [],
      };
    },
  };

  const busyLog = [];
  const host = {
    setPluginBusy: (val) => busyLog.push(Boolean(val)),
    copyText: () => {},
    onPluginExit: () => {},
  };

  const svc = createService({
    dataDir: dir,
    host,
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async () => ({ ok: false, status: 500 }),
    store,
    binary,
    runtime,
  });

  return {
    dir,
    svc,
    calls,
    busyLog,
    setConnectionSnap(next) {
      connectionSnap = Object.assign({}, connectionSnap, next);
    },
    cleanup: () => { svc.dispose(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

test('service 协调层：无人值守服务退出时不误杀，临时便携进程退出时自动关闭', async () => {
  const h = createHarness();
  try {
    const boot = await h.svc.bootstrap();
    assert.equal(boot.hostInfo.selfId, '123456789');
    assert.equal(boot.hostInfo.serverMode, 'custom');
    assert.equal(h.calls.includes('startManagedPortable'), false);
    assert.equal(h.calls.includes('controlService:start'), false);

    // 启动并停止临时便携进程 + 退出清理
    await h.svc.startPortable();
    assert.equal(h.svc.getState().phase, 'portable');
    await h.svc.shutdown();
    assert.equal(h.calls.includes('stopManagedPortable'), true);

    // 恢复后安装系统服务（默认手动启动），再次 shutdown 绝不能调用 stopManagedPortable 或 stopService
    h.svc.resumeAfterCancelledExit();
    h.calls.length = 0;
    await h.svc.installService();
    assert.equal(h.calls.includes('installAndStartService:demand'), true);
    assert.deepEqual(h.busyLog.slice(-2), [true, false]);
    assert.equal(h.svc.getState().phase, 'service');

    // 开关开机自启 & 直接 IP 访问均走 UAC busy 锁
    await h.svc.setServiceBootAutoStart(true);
    assert.equal(h.calls.includes('setServiceStartMode:auto'), true);
    await h.svc.setServiceBootAutoStart(false);
    assert.equal(h.calls.includes('setServiceStartMode:demand'), true);
    await h.svc.setDirectServer(true);
    assert.equal(h.calls.includes('setDirectServer:Y'), true);

    // 手动启动模式（未开开机自启）：插件退出时静默停止系统服务与伴随托盘进程
    h.calls.length = 0;
    await h.svc.shutdown();
    assert.equal(h.calls.includes('stopServiceNonElevated:C:\\mock\\rustdesk.exe'), true);
    assert.equal(h.calls.includes('controlService:stop'), false);
    assert.equal(h.calls.includes('stopManagedPortable'), false);

    // 若服务已停但仍有插件伴随 --tray 进程，未开开机自启时退出仍应清理伴随进程
    h.svc.resumeAfterCancelledExit();
    h.calls.length = 0;
    await h.svc.shutdown();
    assert.equal(h.calls.includes('stopPluginCompanionProcesses:C:\\mock\\rustdesk.exe'), true);

    // 中继服务器注册超时时，diagnostics 应立即告警提示不在线原因
    h.svc.resumeAfterCancelledExit();
    await h.svc.startService();
    h.setConnectionSnap({ status: 'offline', targetHost: 'rs-ny.rustdesk.com', retryCount: 4, directListening: true });
    const offlineSnap = await h.svc.refreshStatus();
    assert.equal(offlineSnap.connection.status, 'offline');
    assert.equal(offlineSnap.diagnostics.some((d) => d.title.includes('无法连接到中继服务器')), true);

    // 开了开机自启：服务是刻意常驻的，退出时不应停止
    await h.svc.setServiceBootAutoStart(true);
    h.calls.length = 0;
    await h.svc.shutdown();
    assert.equal(h.calls.some((c) => c.startsWith('stopServiceNonElevated')), false);
    assert.equal(h.calls.some((c) => c.startsWith('stopPluginCompanionProcesses')), false);

    // 手动点击停止服务时也同步清理伴随托盘进程
    await h.svc.stopService();
    assert.equal(h.calls.includes('stopPluginCompanionProcesses:C:\\mock\\rustdesk.exe'), true);
  } finally {
    h.cleanup();
  }
});

test('service 协调层：导入历史设备、连接记录更新与加密方案切换', async () => {
  const h = createHarness();
  try {
    await h.svc.bootstrap();
    const imp = await h.svc.importHistoricalPeers();
    assert.equal(imp.added, 1);

    await h.svc.connectDevice({ id: '999888777', mode: 'connect' });
    assert.equal(h.calls.includes('launchConnect:connect:999888777'), true);
    const dev = h.svc.getState().devices.find((d) => d.id === '999888777');
    assert.ok(dev.lastConnectedAt);

    const saved = await h.svc.saveServerProfile({
      name: '备用节点',
      host: 'alt.example.com',
      key: 'ALT_KEY_XYZ',
    });
    await h.svc.activateServerProfile(saved.saved.id);
    assert.equal(h.calls.includes('applyServerConfig:alt.example.com'), true);
  } finally {
    h.cleanup();
  }
});
