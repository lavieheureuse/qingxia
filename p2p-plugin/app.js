'use strict';

const api = window.p2pNetwork;
const get = (id) => document.getElementById(id);
const form = get('settings-form');
const dialog = get('settings');
const actions = { starting: '正在启动', downloading: '正在下载内核', stopping: '正在断开', waiting: '等待入网', ready: '内核已就绪', connected: '已连接', error: '断开未确认', stopped: '未连接' };
const livePhases = new Set(['connected', 'ready', 'waiting', 'error']);
const FOREGROUND_POLL_MS = 2500;
const UNFOCUSED_POLL_MS = 10000;
const BACKGROUND_POLL_MS = 30000;
let state = { phase: 'stopped', ip: '', peers: [] };
let busy = false;
let refreshing = false;
let startAfterSave = false;
let keepSecret = false;
let autoConnectEnabled = false;
let hasSavedSecret = false;
let configLoaded = false;
let savingAutoConnect = false;
let toastTimer;
let pollTimer;
let refreshPromise = null;
let pendingFullRefresh = false;
let inFlightIsFull = false;
let renderedPeersKey = null;

function showMessage(node, text) {
  node.textContent = text;
  node.hidden = !text;
}

function toast(text) {
  showMessage(get('toast'), text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => showMessage(get('toast'), ''), 2400);
}

function cell(row, text) {
  const td = row.insertCell();
  td.textContent = text;
  return td;
}

function render() {
  const live = livePhases.has(state.phase);
  const transitioning = ['starting', 'downloading', 'stopping'].includes(state.phase);
  get('status').textContent = actions[state.phase] || '未连接';
  get('status-dot').className = 'status-dot ' + (state.phase === 'connected' ? 'connected' :
    transitioning || ['waiting', 'ready'].includes(state.phase) ? 'connecting' : 'disconnected');
  showMessage(get('network'), state.network);
  get('local-ip').textContent = state.ip || '—';
  get('copy-ip').hidden = !state.ip;
  const connect = get('connection');
  connect.textContent = live ? '断开连接' : transitioning ? actions[state.phase] + '…' : '连接';
  connect.className = live ? 'button outline' : 'button primary';
  connect.disabled = !api || busy || savingAutoConnect || transitioning;
  get('configuration').disabled = !api || busy || savingAutoConnect || transitioning;
  const autoConnect = get('auto-connect');
  autoConnect.checked = autoConnectEnabled;
  autoConnect.disabled = !api || !configLoaded || busy || savingAutoConnect || transitioning;
  get('refresh').disabled = !api || busy || refreshing || !live || state.phase === 'error';
  showMessage(get('message'), state.message || '');

  const rows = get('nodes');
  if (!state.peers.length) {
    const emptyKey = live ? 'empty-live' : 'empty-idle';
    if (renderedPeersKey !== emptyKey) {
      renderedPeersKey = emptyKey;
      rows.textContent = '';
      const td = cell(rows.insertRow(), live ? '暂无在线节点' : '连接后查看在线节点');
      td.className = 'empty';
      td.colSpan = 4;
    }
    return;
  }
  const nextPeersKey = JSON.stringify(state.peers.map((peer) => [peer.name, peer.ip, peer.link, peer.delay]));
  if (renderedPeersKey === nextPeersKey) return;
  renderedPeersKey = nextPeersKey;
  rows.textContent = '';
  for (const peer of state.peers) {
    const row = rows.insertRow();
    cell(row, peer.name);
    const address = cell(row, peer.ip || '—');
    address.className = 'mono peer-address';
    if (peer.ip) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'text-button peer-copy';
      button.textContent = '复制';
      button.setAttribute('aria-label', '复制 ' + peer.name + ' IP');
      button.addEventListener('click', () => copy(peer.ip));
      address.append(' ', button);
    }
    cell(row, peer.link);
    cell(row, peer.delay === null ? '—' : peer.delay + ' ms');
  }
}

function clearPoll() {
  clearTimeout(pollTimer);
  pollTimer = undefined;
}

function schedulePoll() {
  clearPoll();
  if (!api || !livePhases.has(state.phase)) return;
  const interval = document.hidden
    ? BACKGROUND_POLL_MS
    : (document.hasFocus() ? FOREGROUND_POLL_MS : UNFOCUSED_POLL_MS);
  pollTimer = setTimeout(() => {
    pollTimer = undefined;
    refresh();
  }, interval);
}

async function refresh({ forceFull = false } = {}) {
  if (!api) return;
  if (refreshPromise) {
    if (forceFull && !inFlightIsFull) pendingFullRefresh = true;
    return refreshPromise;
  }
  refreshing = true;
  clearPoll();
  if (!document.hidden) render();
  let nextForceFull = forceFull;
  refreshPromise = (async () => {
    do {
      pendingFullRefresh = false;
      const lightweight = !nextForceFull && document.hidden;
      inFlightIsFull = !lightweight;
      try { state = await api.status({ lightweight }); }
      catch (error) { state = { ...state, message: error.message }; }
      nextForceFull = pendingFullRefresh;
    } while (pendingFullRefresh);
  })().finally(() => {
    refreshing = false;
    inFlightIsFull = false;
    refreshPromise = null;
    if (!document.hidden) render();
    schedulePoll();
  });
  return refreshPromise;
}

function copy(value) {
  if (!value) return;
  api.copy(value);
  toast('已复制 ' + value);
}

async function operate(work, { forceFull } = {}) {
  if (!api || busy || savingAutoConnect) return;
  busy = true;
  render();
  let failure = '';
  try { await work(); }
  catch (error) { failure = error.message; }
  finally {
    busy = false;
    await refresh({ forceFull: forceFull === undefined ? !document.hidden : forceFull });
    if (failure && !state.message) state = { ...state, message: failure };
    render();
  }
  if (failure && !document.hidden) toast(failure);
}

async function openSettings(connectAfter) {
  const values = await api.config();
  form.reset();
  for (const field of ['name', 'hostname', 'peer', 'ipv4']) form.elements[field].value = values[field];
  for (const field of ['kcp', 'ipv6']) form.elements[field].checked = values[field];
  keepSecret = values.hasSecret;
  form.elements.secret.value = '';
  form.elements.secret.required = !keepSecret;
  form.elements.secret.type = 'password';
  form.elements.secret.placeholder = keepSecret ? '已保存，留空继续使用现有密钥' : '';
  get('show-secret').textContent = '显示';
  get('show-secret').setAttribute('aria-label', '显示密钥');
  startAfterSave = connectAfter;
  get('save').textContent = connectAfter ? '保存并连接' : '保存配置';
  showMessage(get('settings-message'), livePhases.has(state.phase) ? '保存后，下次连接时生效。' : '');
  dialog.showModal();
}

function renderLogs() {
  const entries = get('events');
  entries.textContent = '';
  const log = api?.log() || [];
  get('empty-logs').hidden = log.length > 0;
  for (const entry of log) {
    const row = document.createElement('li');
    const time = document.createElement('time');
    time.className = 'mono';
    time.dateTime = entry.time;
    time.textContent = new Date(entry.time).toLocaleTimeString('zh-CN', { hour12: false });
    const detail = document.createElement('span');
    detail.textContent = entry.text;
    row.append(time, detail);
    entries.append(row);
  }
}

get('connection').addEventListener('click', () => operate(async () => {
  if (livePhases.has(state.phase)) await api.disconnect();
  else if (!(await api.config()).hasSecret) await openSettings(true);
  else await api.connect();
}));
get('configuration').addEventListener('click', () => operate(() => openSettings(false)));
get('auto-connect').addEventListener('change', async (event) => {
  if (!api || !configLoaded || busy || savingAutoConnect) {
    event.target.checked = autoConnectEnabled;
    return;
  }
  const next = event.target.checked;
  savingAutoConnect = true;
  render();
  try {
    const updated = await api.setAutoConnect(next);
    autoConnectEnabled = Boolean(updated.autoConnect);
    hasSavedSecret = Boolean(updated.hasSecret);
    toast(autoConnectEnabled
      ? (hasSavedSecret ? '已开启启动插件时自动连接。' : '已开启自动连接，请先完成连接配置。')
      : '已关闭启动插件时自动连接。');
  } catch (error) {
    toast(error.message || '保存自动连接设置失败。');
  } finally {
    savingAutoConnect = false;
    render();
  }
});
get('copy-ip').addEventListener('click', () => copy(state.ip));
get('refresh').addEventListener('click', () => refresh({ forceFull: true }));
get('open-logs').addEventListener('click', () => { renderLogs(); get('logs').showModal(); });
get('cancel').addEventListener('click', () => dialog.close());
get('show-secret').addEventListener('click', () => {
  const secret = form.elements.secret;
  const visible = secret.type === 'password';
  secret.type = visible ? 'text' : 'password';
  get('show-secret').textContent = visible ? '隐藏' : '显示';
  get('show-secret').setAttribute('aria-label', visible ? '隐藏密钥' : '显示密钥');
});
get('install').addEventListener('click', async () => {
  get('install').disabled = true;
  get('save').disabled = true;
  try { if (await api.installZip()) showMessage(get('settings-message'), 'EasyTier 内核已就绪。'); }
  catch (error) { showMessage(get('settings-message'), error.message); }
  finally { get('install').disabled = false; get('save').disabled = false; }
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  get('save').disabled = true;
  const values = new FormData(form);
  const saved = Object.fromEntries(values);
  saved.keepSecret = keepSecret;
  saved.kcp = values.has('kcp');
  saved.ipv6 = values.has('ipv6');
  try {
    const updated = await api.save(saved);
    autoConnectEnabled = Boolean(updated.autoConnect);
    hasSavedSecret = Boolean(updated.hasSecret);
    configLoaded = true;
    form.elements.secret.value = '';
    dialog.close();
    if (startAfterSave) await operate(() => api.connect());
    else toast('连接配置已保存。');
  } catch (error) { showMessage(get('settings-message'), error.message); }
  finally { get('save').disabled = false; }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (livePhases.has(state.phase)) refresh({ forceFull: true });
    else render();
  } else {
    schedulePoll();
  }
});
window.addEventListener('focus', () => {
  if (!document.hidden && livePhases.has(state.phase)) refresh({ forceFull: true });
});
window.addEventListener('blur', () => {
  schedulePoll();
});

async function init() {
  render();
  if (!api) {
    showMessage(get('message'), '请在轻匣中导入并打开此插件。');
    return;
  }
  const [cfgResult] = await Promise.allSettled([
    api.config(),
    refresh({ forceFull: !document.hidden }),
  ]);
  if (cfgResult.status === 'fulfilled') {
    autoConnectEnabled = Boolean(cfgResult.value.autoConnect);
    hasSavedSecret = Boolean(cfgResult.value.hasSecret);
    configLoaded = true;
  } else if (!state.message) {
    state = { ...state, message: cfgResult.reason?.message || '读取配置失败。' };
  }
  render();
  if (configLoaded && autoConnectEnabled && hasSavedSecret && !busy && state.phase === 'stopped') {
    await operate(async () => {
      state = { ...state, phase: 'starting', message: '已开启自动连接，正在连接…' };
      render();
      await api.connect();
    });
  }
}

init();
