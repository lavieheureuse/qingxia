'use strict';

// 核心业务协调层：管理内核发现、服务/便携状态轮询、自建服务器方案、密码策略、设备簿与轻匣生命周期。
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_CONFIG,
  maskKeyPreview,
  validateServerProfileInput,
  validatePasswordInput,
  validateVerificationMethod,
  validateDeviceInput,
} = require('./config.cjs');
const { encodeConfigString, decodeConfigString, formatPeerId } = require('./rustdesk-codec.cjs');
const { analyzeDiagnostics } = require('./diagnostics.cjs');
const { redactError, redactText } = require('./redact.cjs');

const FOREGROUND_POLL_MS = 5000;
const BACKGROUND_POLL_MS = 30000;
const MAX_PLUGIN_LOGS = 200;

function createService(deps) {
  const {
    dataDir,
    host,
    platform = process.platform,
    arch = process.arch,
    fetchImpl,
    store,
    binary,
    runtime,
    supportsExit = Boolean(host && typeof host.onPluginExit === 'function'),
  } = deps;

  if (!dataDir) throw new Error('dataDir 不能为空');

  const pluginLogFile = path.join(dataDir, 'logs', 'plugin.log');
  const stateListeners = new Set();
  const logListeners = new Set();

  let state = {
    initialized: false,
    platformSupported: platform === 'win32',
    supportsExit,
    exiting: false,
    busy: false,
    busyMessage: '',
    phase: 'stopped', // stopped | service | portable | external | error
    config: Object.assign({}, DEFAULT_CONFIG),
    binaryInfo: {
      ready: false,
      exePath: '',
      dir: path.join(dataDir, 'bin'),
      source: '',
      label: '未检测',
      version: null,
      isUnpacked: false,
      allFound: [],
    },
    runtime: {
      mode: 'stopped',
      service: { installed: false, running: false, state: '', startMode: '', bootAutoStart: false, exePath: '', exeMissing: false, isPluginKernel: false, pid: null },
      managedProcess: null,
      externalProcesses: [],
    },
    hostInfo: {
      selfId: '',
      selfIdFormatted: '',
      host: '',
      relay: '',
      api: '',
      hasKey: false,
      keyPreview: '',
      key: '',
      directServer: false,
      verificationMethod: 'use-both-passwords',
      serverMode: 'public', // public | custom
      sourceFile: '',
    },
    connection: {
      status: 'unknown', // stopped | connecting | online | offline | key_mismatch | unknown
      targetHost: '',
      latencyMs: null,
      directListening: null,
      retryCount: 0,
    },
    devices: [],
    profiles: [],
    latestRelease: null,
    downloadProgress: null,
    diagnostics: [],
    lastError: '',
    pluginLogs: [],
  };

  let transition = Promise.resolve();
  let busyCounter = 0;
  let pollTimer = null;
  let pollInFlight = false;
  let pollingActive = false;
  let windowVisible = true;
  let disposed = false;

  function appendLog(level, message) {
    const clean = redactText(message);
    if (!clean) return;
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const line = `[${time}] [${String(level || 'info').toUpperCase()}] ${clean}`;
    state.pluginLogs = [...state.pluginLogs, line].slice(-MAX_PLUGIN_LOGS);
    try {
      fs.mkdirSync(path.dirname(pluginLogFile), { recursive: true });
      fs.appendFileSync(pluginLogFile, `${line}\n`, 'utf8');
    } catch (_) {
      /* ignore file log errors */
    }
    for (const cb of logListeners) {
      try {
        cb(line);
      } catch (_) {
        /* ignore */
      }
    }
  }

  function recomputePhaseAndDiagnostics() {
    const mode = state.runtime && state.runtime.mode;
    if (mode === 'service') state.phase = 'service';
    else if (mode === 'portable-managed') state.phase = 'portable';
    else if (mode === 'external') state.phase = 'external';
    else if (state.lastError && !state.binaryInfo.ready) state.phase = 'error';
    else state.phase = 'stopped';

    state.diagnostics = analyzeDiagnostics({ state });
  }

  function getSnapshot() {
    return JSON.parse(JSON.stringify(state));
  }

  function emitState() {
    recomputePhaseAndDiagnostics();
    const snap = getSnapshot();
    for (const cb of stateListeners) {
      try {
        cb(snap);
      } catch (_) {
        /* ignore */
      }
    }
  }

  function setBusy(busy, message = '') {
    state.busy = Boolean(busy);
    state.busyMessage = busy ? String(message || '') : '';
    emitState();
  }

  async function withHostBusy(message, fn) {
    busyCounter += 1;
    if (busyCounter === 1 && host && typeof host.setPluginBusy === 'function') {
      try {
        host.setPluginBusy(true);
      } catch (_) {
        /* ignore */
      }
    }
    setBusy(true, message);
    try {
      return await fn();
    } finally {
      busyCounter = Math.max(0, busyCounter - 1);
      if (busyCounter === 0 && host && typeof host.setPluginBusy === 'function') {
        try {
          host.setPluginBusy(false);
        } catch (_) {
          /* ignore */
        }
      }
      setBusy(false, '');
    }
  }

  function enqueue(task) {
    const run = transition.then(task, task);
    transition = run.catch(() => {});
    return run;
  }

  function mergeHostInfo({ cliSnap, tomlSnap }) {
    const prev = state.hostInfo || {};
    const hostVal = cliSnap && cliSnap.host !== undefined
      ? cliSnap.host
      : (tomlSnap ? tomlSnap.host : prev.host || '');
    const relayVal = cliSnap && cliSnap.relay !== undefined
      ? cliSnap.relay
      : (tomlSnap ? tomlSnap.relay : prev.relay || '');
    const apiVal = cliSnap && cliSnap.api !== undefined
      ? cliSnap.api
      : (tomlSnap ? tomlSnap.api : prev.api || '');
    const keyVal = cliSnap && cliSnap.key !== undefined
      ? cliSnap.key
      : (tomlSnap ? tomlSnap.key : prev.key || '');
    const directServer = cliSnap && cliSnap.directServer !== undefined
      ? cliSnap.directServer
      : (tomlSnap ? tomlSnap.directServer : Boolean(prev.directServer));
    const verificationMethod = cliSnap && cliSnap.verificationMethod !== undefined
      ? cliSnap.verificationMethod
      : (tomlSnap ? tomlSnap.verificationMethod : (prev.verificationMethod || 'use-both-passwords'));
    const selfId = (cliSnap && cliSnap.selfId) ? cliSnap.selfId : (prev.selfId || '');

    state.hostInfo = {
      selfId,
      selfIdFormatted: formatPeerId(selfId),
      host: String(hostVal || '').trim(),
      relay: String(relayVal || '').trim(),
      api: String(apiVal || '').trim(),
      hasKey: Boolean(String(keyVal || '').trim()),
      keyPreview: maskKeyPreview(keyVal),
      key: String(keyVal || '').trim(),
      directServer: Boolean(directServer),
      verificationMethod,
      serverMode: String(hostVal || '').trim() ? 'custom' : 'public',
      sourceFile: (tomlSnap && tomlSnap.sourceFile) || prev.sourceFile || '',
    };
  }

  async function refreshAll({ includeCli = true } = {}) {
    state.config = store.loadConfig();
    state.devices = store.listDevices();
    state.profiles = store.listProfiles();

    state.binaryInfo = await binary.discoverBinary({
      dataDir,
      customExePath: state.config.customExePath,
    });

    if (state.platformSupported) {
      try {
        state.runtime = await runtime.queryEnvironment(state.binaryInfo.exePath || '');
      } catch (error) {
        appendLog('warn', `查询运行环境失败：${redactError(error)}`);
      }
    }

    const serviceReady = Boolean(
      state.runtime
      && state.runtime.service
      && state.runtime.service.installed
      && !state.runtime.service.exeMissing,
    );
    const tomlSnap = runtime.readTomlConfigSnapshot(serviceReady);
    const activeExe = (state.binaryInfo && state.binaryInfo.exePath)
      || (serviceReady && state.runtime.service.exePath)
      || '';

    let cliSnap = null;
    if (includeCli && activeExe && state.platformSupported) {
      cliSnap = await runtime.queryCliSnapshot(activeExe, { probeOptions: serviceReady });
    }

    mergeHostInfo({ cliSnap, tomlSnap });

    const isHostRunning = state.runtime && (
      state.runtime.mode === 'service'
      || state.runtime.mode === 'portable-managed'
      || state.runtime.mode === 'external'
    );
    if (isHostRunning && typeof runtime.readServerConnectionSnapshot === 'function') {
      state.connection = runtime.readServerConnectionSnapshot(serviceReady);
    } else if (!isHostRunning) {
      state.connection = {
        status: 'stopped',
        targetHost: '',
        latencyMs: null,
        directListening: null,
        retryCount: 0,
      };
    }

    emitState();
    return getSnapshot();
  }

  function scheduleNextPoll() {
    if (!pollingActive || disposed) return;
    if (pollTimer) clearTimeout(pollTimer);
    const delay = windowVisible ? FOREGROUND_POLL_MS : BACKGROUND_POLL_MS;
    pollTimer = setTimeout(() => {
      void pollOnce();
    }, delay);
  }

  async function pollOnce() {
    if (!pollingActive || disposed || pollInFlight) return;
    if (state.busy || state.exiting) {
      scheduleNextPoll();
      return;
    }
    pollInFlight = true;
    try {
      await refreshAll({ includeCli: false });
    } catch (_) {
      /* ignore background poll failure */
    } finally {
      pollInFlight = false;
      scheduleNextPoll();
    }
  }

  function startPolling() {
    pollingActive = true;
    scheduleNextPoll();
  }

  function stopPolling() {
    pollingActive = false;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function getActiveExeOrThrow() {
    const serviceExe = state.runtime && state.runtime.service && !state.runtime.service.exeMissing
      ? state.runtime.service.exePath
      : '';
    const exe = (state.binaryInfo && state.binaryInfo.exePath) || serviceExe;
    if (!exe) {
      throw new Error('尚未安装插件内核，请先在下方“内核管理”下载官方内核到轻匣统一目录');
    }
    return exe;
  }

  function isValidServiceInstalled() {
    return Boolean(
      state.runtime
      && state.runtime.service
      && state.runtime.service.installed
      && !state.runtime.service.exeMissing,
    );
  }

  return {
    onState(cb) {
      stateListeners.add(cb);
      return () => stateListeners.delete(cb);
    },

    onLog(cb) {
      logListeners.add(cb);
      return () => logListeners.delete(cb);
    },

    getState() {
      return getSnapshot();
    },

    bootstrap() {
      return enqueue(async () => {
        if (!state.initialized) {
          appendLog('info', '正在初始化 RustDesk 轻匣插件…');
        }
        state.lastError = '';
        await refreshAll({ includeCli: true });

        if (!state.initialized && state.config.autoStartPortable && state.binaryInfo.ready) {
          const mode = state.runtime && state.runtime.mode;
          if (mode === 'stopped') {
            try {
              runtime.startManagedPortable({ exePath: state.binaryInfo.exePath });
              appendLog('info', '已按配置自动拉起临时便携版被控进程');
              await refreshAll({ includeCli: true });
            } catch (error) {
              appendLog('warn', `自动启动便携进程失败：${redactError(error)}`);
            }
          } else if (mode === 'service-stopped') {
            try {
              await withHostBusy('正在按配置自动启动 RustDesk 服务…', async () => {
                await runtime.controlService('start');
                await refreshAll({ includeCli: true });
              });
              appendLog('info', '已按配置自动启动无人值守服务');
            } catch (error) {
              appendLog('warn', `自动启动无人值守服务失败：${redactError(error)}`);
            }
          }
        }

        state.initialized = true;
        startPolling();
        emitState();
        return getSnapshot();
      });
    },

    refreshStatus() {
      return enqueue(async () => {
        state.lastError = '';
        await refreshAll({ includeCli: true });
        return getSnapshot();
      });
    },

    installService(options = {}) {
      return enqueue(() => withHostBusy('正在请求管理员权限并安装 RustDesk 无人值守服务…', async () => {
        state.lastError = '';
        try {
          const exePath = getActiveExeOrThrow();
          const isUnpacked = Boolean(state.binaryInfo && state.binaryInfo.isUnpacked);
          const bootAutoStart = Boolean(options && options.bootAutoStart);
          appendLog('info', `开始安装无人值守服务（默认${bootAutoStart ? '开机自启' : '手动启动'}）`);
          await runtime.installAndStartService({ exePath, isUnpacked, bootAutoStart });
          await refreshAll({ includeCli: true });
          appendLog('info', 'RustDesk 无人值守服务已安装并启动');
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `安装服务失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    setServiceBootAutoStart(enabled) {
      const target = Boolean(enabled);
      return enqueue(() => withHostBusy('正在修改 RustDesk 系统服务开机自启设置…', async () => {
        state.lastError = '';
        try {
          await runtime.setServiceStartMode(target);
          await refreshAll({ includeCli: false });
          appendLog('info', target ? '已开启 RustDesk 系统服务开机自启' : '已关闭 RustDesk 系统服务开机自启（改为手动启动）');
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `修改开机自启失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    setDirectServer(enabled) {
      const target = Boolean(enabled);
      return enqueue(() => withHostBusy(target ? '正在开启直接 IP 访问（端口 21118）…' : '正在关闭直接 IP 访问…', async () => {
        state.lastError = '';
        try {
          const exePath = getActiveExeOrThrow();
          const serviceInstalled = isValidServiceInstalled();
          const res = await runtime.setDirectServer({ exePath, serviceInstalled, enabled: target });
          store.saveConfig({ directServer: target });
          if (res.method === 'toml' && state.runtime && state.runtime.mode === 'portable-managed') {
            await runtime.stopManagedPortable();
            runtime.startManagedPortable({ exePath });
          }
          appendLog('info', target ? '已开启直接 IP 访问（端口 21118，支持 EasyTier / 局域网直连）' : '已关闭直接 IP 访问');
          await refreshAll({ includeCli: true });
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `切换直接 IP 访问失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    startService() {
      return enqueue(() => withHostBusy('正在请求管理员权限启动 RustDesk 服务…', async () => {
        state.lastError = '';
        try {
          await runtime.controlService('start');
          await refreshAll({ includeCli: true });
          appendLog('info', 'RustDesk 无人值守服务已启动');
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `启动服务失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    stopService() {
      return enqueue(() => withHostBusy('正在停止 RustDesk 服务…', async () => {
        state.lastError = '';
        try {
          await runtime.controlService('stop');
          const pluginExe = (state.binaryInfo && state.binaryInfo.exePath) || '';
          if (pluginExe) {
            await runtime.stopPluginCompanionProcesses(pluginExe);
          }
          await refreshAll({ includeCli: false });
          appendLog('info', 'RustDesk 无人值守服务已停止');
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `停止服务失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    restartService() {
      return enqueue(() => withHostBusy('正在重启 RustDesk 服务…', async () => {
        state.lastError = '';
        try {
          await runtime.controlService('restart');
          await refreshAll({ includeCli: true });
          appendLog('info', 'RustDesk 服务已重启');
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `重启服务失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    uninstallService() {
      return enqueue(() => withHostBusy('正在卸载 RustDesk 无人值守服务…', async () => {
        state.lastError = '';
        try {
          const exePath = (state.runtime && state.runtime.service && state.runtime.service.exePath)
            || (state.binaryInfo && state.binaryInfo.exePath)
            || '';
          await runtime.uninstallService({ exePath });
          await refreshAll({ includeCli: false });
          appendLog('info', '已卸载 RustDesk 系统服务');
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `卸载服务失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    startPortable() {
      return enqueue(async () => {
        state.lastError = '';
        const exePath = getActiveExeOrThrow();
        const mode = state.runtime && state.runtime.mode;
        if (mode === 'service' || mode === 'portable-managed' || mode === 'external') {
          throw new Error('当前已有运行中的 RustDesk 实例或系统服务，无需重复启动');
        }
        const record = runtime.startManagedPortable({ exePath });
        appendLog('info', `已启动插件托管临时进程（PID ${record.pid}）`);
        await refreshAll({ includeCli: true });
        return getSnapshot();
      });
    },

    stopPortable() {
      return enqueue(async () => {
        state.lastError = '';
        const res = await runtime.stopManagedPortable();
        if (res.stopped) {
          appendLog('info', `已停止插件托管临时进程（PID ${res.pid}）`);
        }
        await refreshAll({ includeCli: false });
        return getSnapshot();
      });
    },

    openNativeGui() {
      return enqueue(async () => {
        const exePath = getActiveExeOrThrow();
        runtime.launchNativeGui({ exePath });
        appendLog('info', '已拉起 RustDesk 原生主窗口');
        return { ok: true };
      });
    },

    connectDevice({ id, mode = 'connect' }) {
      return enqueue(async () => {
        const exePath = getActiveExeOrThrow();
        const res = runtime.launchConnect({ exePath, id, mode });
        state.devices = store.markDeviceConnected(res.id);
        appendLog('info', `已发起${mode === 'file-transfer' ? '文件传输' : '远程控制'}窗口`);
        emitState();
        return Object.assign({ ok: true }, res);
      });
    },

    saveAndApplyServerConfig(input) {
      return enqueue(() => withHostBusy('正在应用自建服务器配置到本机 RustDesk…', async () => {
        state.lastError = '';
        try {
          const exePath = getActiveExeOrThrow();
          const valid = validateServerProfileInput(input);
          const serviceInstalled = isValidServiceInstalled();
          const res = await runtime.applyServerConfig({
            exePath,
            serviceInstalled,
            host: valid.host,
            relay: valid.relay,
            api: valid.api,
            key: valid.key,
            directServer: valid.directServer,
          });
          store.saveConfig({ directServer: valid.directServer });
          if (res.method === 'toml') {
            if (state.runtime && state.runtime.mode === 'portable-managed') {
              await runtime.stopManagedPortable();
              runtime.startManagedPortable({ exePath });
              appendLog('info', '已更新便携版配置文件并重启托管进程使新服务器生效');
            } else if (state.runtime && state.runtime.mode === 'external') {
              appendLog('warn', '已更新 RustDesk2.toml；请重启本机已运行的 RustDesk 窗口或安装无人值守服务以立即生效');
            } else {
              appendLog('info', valid.host ? `已将自建服务器（${valid.host}）写入便携版配置` : '已恢复便携版为官方公共服务器');
            }
          } else {
            appendLog('info', valid.host
              ? `已将自建服务器（${valid.host}）写入本机 RustDesk${res.elevated ? '并重启服务' : ''}`
              : '已恢复 RustDesk 为官方公共服务器');
          }
          await refreshAll({ includeCli: true });
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `应用服务器配置失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    resetToPublicServer() {
      return enqueue(() => withHostBusy('正在恢复为官方公共服务器…', async () => {
        state.lastError = '';
        try {
          const exePath = getActiveExeOrThrow();
          const serviceInstalled = isValidServiceInstalled();
          const res = await runtime.applyServerConfig({
            exePath,
            serviceInstalled,
            host: '',
            relay: '',
            api: '',
            key: '',
            directServer: false,
          });
          store.saveConfig({ activeProfileId: '', directServer: false });
          if (res.method === 'toml' && state.runtime && state.runtime.mode === 'portable-managed') {
            await runtime.stopManagedPortable();
            runtime.startManagedPortable({ exePath });
          }
          appendLog('info', '已清空自建配置，恢复官方公共服务器');
          await refreshAll({ includeCli: true });
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `恢复公共服务器失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    saveServerProfile(input) {
      return enqueue(async () => {
        const res = await store.saveProfile(input);
        state.profiles = res.profiles;
        appendLog('info', `已加密保存服务器方案：${res.saved.name}`);
        emitState();
        return res;
      });
    },

    deleteServerProfile(id) {
      return enqueue(async () => {
        state.profiles = store.deleteProfile(id);
        state.config = store.loadConfig();
        appendLog('info', '已删除服务器方案');
        emitState();
        return getSnapshot();
      });
    },

    activateServerProfile(id) {
      return enqueue(() => withHostBusy('正在切换并应用服务器方案…', async () => {
        state.lastError = '';
        try {
          const exePath = getActiveExeOrThrow();
          const profile = await store.getProfileWithSecret(id);
          const serviceInstalled = isValidServiceInstalled();
          const res = await runtime.applyServerConfig({
            exePath,
            serviceInstalled,
            host: profile.host,
            relay: profile.relay,
            api: profile.api,
            key: profile.key,
            directServer: profile.directServer,
          });
          store.saveConfig({ activeProfileId: profile.id, directServer: profile.directServer });
          if (res.method === 'toml' && state.runtime && state.runtime.mode === 'portable-managed') {
            await runtime.stopManagedPortable();
            runtime.startManagedPortable({ exePath });
          }
          appendLog('info', `已切换到服务器方案：${profile.name}`);
          await refreshAll({ includeCli: true });
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `切换服务器方案失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    decodeConfigCode(rawCode) {
      return decodeConfigString(rawCode);
    },

    encodeConfigCode(input) {
      const valid = validateServerProfileInput(input);
      return encodeConfigString(valid);
    },

    applySecuritySettings({ password = '', verificationMethod = '' }) {
      return enqueue(() => withHostBusy('正在更新本机被控密码策略…', async () => {
        state.lastError = '';
        try {
          const exePath = getActiveExeOrThrow();
          const method = verificationMethod ? validateVerificationMethod(verificationMethod) : '';
          const cleanPwd = password ? validatePasswordInput(password) : '';
          if (!method && !cleanPwd) {
            throw new Error('请填写新的固定密码或选择验证方式');
          }
          const serviceInstalled = isValidServiceInstalled();
          const res = await runtime.applySecurityConfig({
            exePath,
            serviceInstalled,
            password: cleanPwd,
            verificationMethod: method,
          });
          if (method) store.saveConfig({ verificationMethod: method });
          if (res.method === 'toml' && state.runtime && state.runtime.mode === 'portable-managed') {
            await runtime.stopManagedPortable();
            runtime.startManagedPortable({ exePath });
          }
          appendLog('info', cleanPwd ? '已更新本机固定密码与验证方式' : '已更新本机密码验证方式');
          await refreshAll({ includeCli: true });
          return getSnapshot();
        } catch (error) {
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `更新安全策略失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    saveAutoStartPortable(enabled) {
      return enqueue(async () => {
        state.config = store.saveConfig({ autoStartPortable: Boolean(enabled) });
        emitState();
        return getSnapshot();
      });
    },

    upsertDevice(input) {
      return enqueue(async () => {
        const valid = validateDeviceInput(input);
        state.devices = store.upsertDevice(valid);
        appendLog('info', `已保存设备：${valid.name}`);
        emitState();
        return getSnapshot();
      });
    },

    deleteDevice(id) {
      return enqueue(async () => {
        state.devices = store.deleteDevice(id);
        appendLog('info', '已从设备簿移除设备');
        emitState();
        return getSnapshot();
      });
    },

    togglePinDevice(id) {
      return enqueue(async () => {
        state.devices = store.togglePinDevice(id);
        emitState();
        return getSnapshot();
      });
    },

    importHistoricalPeers() {
      return enqueue(async () => {
        const peers = runtime.scanHistoricalPeers();
        const res = store.mergeImportedDevices(peers);
        state.devices = res.devices;
        appendLog('info', `扫描历史连接记录 ${peers.length} 条，新增导入 ${res.added} 台设备`);
        emitState();
        return { scanned: peers.length, added: res.added, devices: res.devices };
      });
    },

    checkLatestRelease() {
      return enqueue(async () => {
        state.latestRelease = await binary.fetchLatestRelease({ fetchImpl, arch });
        appendLog('info', `检测到官方最新版本：RustDesk ${state.latestRelease.version}`);
        emitState();
        return state.latestRelease;
      });
    },

    downloadKernel() {
      return enqueue(() => withHostBusy('正在从 GitHub 下载官方 RustDesk 内核…', async () => {
        state.lastError = '';
        try {
          state.downloadProgress = { stage: 'downloading', received: 0, total: 0, percent: 0 };
          emitState();
          await binary.downloadLatestBinary({
            dataDir,
            fetchImpl,
            arch,
            onProgress(progress) {
              state.downloadProgress = progress;
              emitState();
            },
          });
          state.downloadProgress = null;
          appendLog('info', '官方 RustDesk 内核下载并校验完成');
          await refreshAll({ includeCli: true });
          return getSnapshot();
        } catch (error) {
          state.downloadProgress = null;
          const msg = redactError(error);
          state.lastError = msg;
          appendLog('error', `下载官方内核失败：${msg}`);
          emitState();
          throw new Error(msg);
        }
      }));
    },

    pickLocalExe() {
      return enqueue(() => withHostBusy('等待选择本地 rustdesk.exe…', async () => {
        if (!host || typeof host.showOpenDialog !== 'function') {
          throw new Error('当前宿主不支持文件选择对话框');
        }
        const picked = await host.showOpenDialog({
          title: '选择本机 rustdesk.exe',
          filters: [{ name: 'RustDesk 可执行文件', extensions: ['exe'] }],
          properties: ['openFile'],
        });
        if (!Array.isArray(picked) || picked.length === 0) {
          return { cancelled: true, state: getSnapshot() };
        }
        const selected = picked[0];
        const inspected = await binary.inspectExecutable(selected, { source: 'custom', label: '用户指定内核' });
        if (!inspected.ready) {
          throw new Error('所选文件不是有效的 rustdesk.exe');
        }
        store.saveConfig({ customExePath: inspected.exePath });
        appendLog('info', `已指定本地 RustDesk 路径：${inspected.exePath}`);
        await refreshAll({ includeCli: true });
        return { cancelled: false, state: getSnapshot() };
      }));
    },

    clearCustomExe() {
      return enqueue(async () => {
        store.saveConfig({ customExePath: '' });
        appendLog('info', '已清除自定义路径，恢复自动探测本机内核');
        await refreshAll({ includeCli: true });
        return getSnapshot();
      });
    },

    copyText(text) {
      if (host && typeof host.copyText === 'function') {
        host.copyText(String(text || ''));
        return true;
      }
      return false;
    },

    async openDataDir() {
      fs.mkdirSync(dataDir, { recursive: true });
      if (host && typeof host.shellOpenPath === 'function') {
        const err = await host.shellOpenPath(dataDir);
        if (err) throw new Error(err);
        return true;
      }
      return false;
    },

    getLogs() {
      return [...state.pluginLogs];
    },

    clearLogs() {
      state.pluginLogs = [];
      try {
        if (fs.existsSync(pluginLogFile)) fs.unlinkSync(pluginLogFile);
      } catch (_) {
        /* ignore */
      }
      emitState();
      return [];
    },

    setWindowVisible(visible) {
      windowVisible = Boolean(visible);
      if (pollingActive) scheduleNextPoll();
    },

    async shutdown() {
      if (state.exiting) return;
      state.exiting = true;
      stopPolling();
      emitState();

      // 插件自己拉起的临时便携进程：退出时关闭。
      const record = runtime.readManagedRecord();
      if (record) {
        const res = await runtime.stopManagedPortable();
        if (res.stopped) {
          appendLog('info', `插件退出时已自动关闭托管便携进程（PID ${res.pid}）`);
        }
      }

      // 系统服务及其伴随的 --tray 托盘进程：仅当指向本插件内核、且用户没开“开机自启”时，随插件关闭而停止。
      // 只做静默停止，不弹 UAC，失败只记日志，不阻塞退出。
      try {
        const pluginExe = (state.binaryInfo && state.binaryInfo.exePath) || '';
        const env = await runtime.queryEnvironment(pluginExe);
        const svc = env && env.service;
        const allowShutdownCleanup = Boolean(!svc || !svc.installed || !svc.bootAutoStart);
        if (svc && svc.installed && svc.running && !svc.exeMissing && svc.isPluginKernel && !svc.bootAutoStart) {
          const res = await runtime.stopServiceNonElevated(pluginExe);
          if (res.stopped) {
            appendLog('info', '插件退出时已自动停止 RustDesk 系统服务（未开启开机自启）');
          } else {
            appendLog('warn', `退出时无法静默停止系统服务，已保留运行：${redactError(res.reason)}`);
          }
        } else if (allowShutdownCleanup && pluginExe) {
          const comp = await runtime.stopPluginCompanionProcesses(pluginExe);
          if (comp && Array.isArray(comp.stoppedPids) && comp.stoppedPids.length > 0) {
            appendLog('info', `插件退出时已清理伴随托盘进程（${comp.stoppedPids.length} 个）`);
          }
        }
      } catch (error) {
        appendLog('warn', `退出时检查系统服务失败：${redactError(error)}`);
      }
    },

    resumeAfterCancelledExit() {
      state.exiting = false;
      startPolling();
      void refreshAll({ includeCli: false });
      emitState();
    },

    dispose() {
      disposed = true;
      stopPolling();
      stateListeners.clear();
      logListeners.clear();
    },
  };
}

module.exports = { createService };
