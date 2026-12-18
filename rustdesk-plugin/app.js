'use strict';

// RustDesk 轻匣插件前端控制器：纯本地 DOM 渲染（禁用非信任 innerHTML），通过 window.rustdeskPlugin 与内核通信。
(() => {
  const api = window.rustdeskPlugin;
  const $ = (id) => document.getElementById(id);

  const ui = {
    toastBar: $('toast-bar'),
    hostWarning: $('host-warning'),
    kernelChip: $('kernel-chip'),
    phaseBadge: $('phase-badge'),
    phaseBadgeText: $('phase-badge-text'),
    statusIndicator: $('status-indicator'),
    statusHeading: $('status-heading'),
    modeChip: $('mode-chip'),
    statusSubtitle: $('status-subtitle'),
    primaryRuntimeBtn: $('primary-runtime-btn'),
    primaryRuntimeIcon: $('primary-runtime-icon'),
    primaryRuntimeLabel: $('primary-runtime-label'),
    secondaryRuntimeBtn: $('secondary-runtime-btn'),
    secondaryRuntimeIcon: $('secondary-runtime-icon'),
    secondaryRuntimeLabel: $('secondary-runtime-label'),
    restartSvcBtn: $('restart-svc-btn'),
    uninstallSvcBtn: $('uninstall-svc-btn'),
    uninstallConfirm: $('uninstall-confirm'),
    confirmUninstallBtn: $('confirm-uninstall-btn'),
    cancelUninstallBtn: $('cancel-uninstall-btn'),
    refreshBtn: $('refresh-btn'),
    openGuiBtn: $('open-gui-btn'),
    selfId: $('self-id'),
    copySelfId: $('copy-self-id'),
    serverSummaryVal: $('server-summary-val'),
    serverKeyChip: $('server-key-chip'),
    verifyMethodText: $('verify-method-text'),
    servicePanelSummary: $('service-panel-summary'),
    securityForm: $('security-form'),
    verificationMethod: $('verification-method'),
    permanentPasswordInput: $('permanent-password-input'),
    applySecurityBtn: $('apply-security-btn'),
    autoStartPortable: $('auto-start-portable'),
    bootAutoStart: $('boot-auto-start'),
    directServerToggle: $('direct-server-toggle'),
    statusError: $('status-error'),
    statusErrorText: $('status-error-text'),
    diagnosticsList: $('diagnostics-list'),

    quickConnectForm: $('quick-connect-form'),
    quickConnectId: $('quick-connect-id'),
    quickConnectBtn: $('quick-connect-btn'),
    quickTransferBtn: $('quick-transfer-btn'),
    importPeersBtn: $('import-peers-btn'),
    toggleAddDeviceBtn: $('toggle-add-device-btn'),
    deviceForm: $('device-form'),
    deviceEditorTitle: $('device-editor-title'),
    cancelDeviceBtn: $('cancel-device-btn'),
    devId: $('dev-id'),
    devName: $('dev-name'),
    devGroup: $('dev-group'),
    devNote: $('dev-note'),
    devPinned: $('dev-pinned'),
    groupTabs: $('group-tabs'),
    deviceSearch: $('device-search'),
    devicesCountChip: $('devices-count-chip'),
    devicesToolbar: $('devices-toolbar'),
    devicesTableWrap: $('devices-table-wrap'),
    devicesTbody: $('devices-tbody'),
    devicesEmpty: $('devices-empty'),

    serverPanelSummary: $('server-panel-summary'),
    serverModeFlag: $('server-mode-flag'),
    serverForm: $('server-form'),
    srvHost: $('srv-host'),
    srvRelay: $('srv-relay'),
    srvApi: $('srv-api'),
    srvKey: $('srv-key'),
    toggleSrvKeyBtn: $('toggle-srv-key-btn'),
    srvName: $('srv-name'),
    srvDirect: $('srv-direct'),
    applyServerBtn: $('apply-server-btn'),
    saveProfileBtn: $('save-profile-btn'),
    toggleImportCodeBtn: $('toggle-import-code-btn'),
    copyConfigCodeBtn: $('copy-config-code-btn'),
    resetPublicBtn: $('reset-public-btn'),
    importCodeBox: $('import-code-box'),
    importCodeInput: $('import-code-input'),
    parseCodeBtn: $('parse-code-btn'),
    cancelCodeBtn: $('cancel-code-btn'),
    profilesList: $('profiles-list'),
    profilesEmpty: $('profiles-empty'),

    kernelSummary: $('kernel-summary'),
    kernelFlag: $('kernel-flag'),
    kernelPathText: $('kernel-path-text'),
    kernelMetaText: $('kernel-meta-text'),
    downloadProgressWrap: $('download-progress-wrap'),
    downloadProgressText: $('download-progress-text'),
    downloadProgressPct: $('download-progress-pct'),
    downloadProgressBar: $('download-progress-bar'),
    downloadKernelBtn: $('download-kernel-btn'),
    downloadKernelLabel: $('download-kernel-label'),
    checkReleaseBtn: $('check-release-btn'),
    pickExeBtn: $('pick-exe-btn'),
    clearExeBtn: $('clear-exe-btn'),
    openDataDirBtn: $('open-data-dir-btn'),

    logsSummary: $('logs-summary'),
    clearLogsBtn: $('clear-logs-btn'),
    logsBox: $('logs-box'),
  };

  let currentState = null;
  let activeGroup = '全部';
  let searchQuery = '';
  let toastTimer = null;
  let serverDirty = false;
  let editingDeviceId = '';
  let confirmingDeleteDeviceId = '';

  const VERIFY_METHOD_LABELS = {
    'use-permanent-password': '仅固定密码（无人值守）',
    'use-both-passwords': '一次性 + 固定密码',
    'use-temporary-password': '仅一次性密码',
  };

  function showToast(message, kind = 'info') {
    if (!message) return;
    clearTimeout(toastTimer);
    ui.toastBar.textContent = message;
    ui.toastBar.className = `notice${kind === 'error' ? ' notice-error' : (kind === 'warn' ? ' notice-warn' : '')}`;
    ui.toastBar.hidden = false;
    toastTimer = setTimeout(() => {
      ui.toastBar.hidden = true;
    }, 4500);
  }

  function formatIdDisplay(id) {
    const digits = String(id || '').replace(/\D+/g, '');
    if (!digits) return '—';
    const parts = [];
    let rest = digits;
    while (rest.length > 3) {
      parts.unshift(rest.slice(-3));
      rest = rest.slice(0, -3);
    }
    if (rest) parts.unshift(rest);
    return parts.join(' ');
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 B';
    const mb = num / (1024 * 1024);
    return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(num / 1024)} KB`;
  }

  function makeSvgIcon(symbolId) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${symbolId}`);
    svg.appendChild(use);
    return svg;
  }

  async function runAction(fn, successMsg = '') {
    try {
      const res = await fn();
      if (successMsg) showToast(successMsg, 'info');
      return res;
    } catch (error) {
      const msg = error && error.message ? error.message : String(error);
      showToast(msg, 'error');
      return null;
    }
  }

  function renderHeaderAndStatus(state) {
    const runtime = state.runtime || {};
    const service = runtime.service || {};
    const bin = state.binaryInfo || {};
    const hostInfo = state.hostInfo || {};
    const busy = Boolean(state.busy);

    if (bin.ready) {
      ui.kernelChip.textContent = bin.version ? `v${bin.version}` : '内核就绪';
      ui.kernelChip.className = 'chip chip-ok';
    } else {
      ui.kernelChip.textContent = '未就绪';
      ui.kernelChip.className = 'chip chip-warn';
    }

    const mode = runtime.mode || 'stopped';
    const conn = state.connection || {};
    const isHostRunning = mode === 'service' || mode === 'portable-managed' || mode === 'external';
    let badgeText = '已停止';
    let badgeStateCls = `is-${state.phase}`;
    let indicatorStateCls = `is-${state.phase}`;
    let headingText = '被控端未运行';
    let modeChipText = '未启动';
    let modeChipCls = 'chip chip-muted';

    if (mode === 'service') {
      badgeText = '运行中';
      headingText = '无人值守服务运行中';
      modeChipText = '系统服务';
      modeChipCls = 'chip chip-ok';
    } else if (mode === 'service-broken') {
      badgeText = '服务异常';
      headingText = '检测到无效服务';
      modeChipText = '路径缺失';
      modeChipCls = 'chip chip-bad';
    } else if (mode === 'service-stopped') {
      badgeText = '已停止';
      headingText = '无人值守服务已停止';
      modeChipText = '系统服务';
      modeChipCls = 'chip chip-warn';
    } else if (mode === 'portable-managed') {
      badgeText = '运行中';
      headingText = '便携模式运行中';
      modeChipText = '便携模式';
      modeChipCls = 'chip chip-ok';
    } else if (mode === 'external') {
      badgeText = '运行中';
      headingText = '已有实例运行中';
      modeChipText = '外部实例';
      modeChipCls = 'chip chip-ok';
    } else if (!bin.ready) {
      badgeText = '未就绪';
      headingText = '尚未安装内核';
    }

    if (isHostRunning) {
      if (conn.status === 'offline') {
        badgeText = '中继超时';
        badgeStateCls = 'is-warn';
        indicatorStateCls = 'is-warn';
        modeChipText = '未连中继';
        modeChipCls = 'chip chip-warn';
      } else if (conn.status === 'key_mismatch') {
        badgeText = 'Key 错误';
        badgeStateCls = 'is-error';
        indicatorStateCls = 'is-error';
        modeChipText = 'Key 错误';
        modeChipCls = 'chip chip-bad';
      } else if (conn.status === 'connecting') {
        modeChipText = '连接中…';
        modeChipCls = 'chip chip-muted';
      }
    }

    ui.phaseBadge.className = `phase-badge ${badgeStateCls}`;
    ui.phaseBadgeText.textContent = badgeText;
    ui.statusIndicator.className = `status-indicator ${indicatorStateCls}`;
    ui.statusHeading.textContent = headingText;
    ui.modeChip.textContent = modeChipText;
    ui.modeChip.className = modeChipCls;

    if (busy && state.busyMessage) {
      ui.statusSubtitle.textContent = state.busyMessage;
      ui.statusSubtitle.hidden = false;
    } else {
      ui.statusSubtitle.hidden = true;
    }

    // 按钮策略随服务/便携状态变化
    if (service.installed && service.exeMissing) {
      ui.primaryRuntimeBtn.dataset.action = 'install-service';
      ui.primaryRuntimeLabel.textContent = '修复服务';
      ui.primaryRuntimeIcon.setAttribute('href', '#i-shield');
      ui.primaryRuntimeBtn.className = 'button button-primary';

      ui.secondaryRuntimeBtn.hidden = true;
      ui.restartSvcBtn.hidden = true;
      ui.uninstallSvcBtn.hidden = false;
    } else if (service.installed) {
      ui.primaryRuntimeBtn.dataset.action = service.running ? 'stop-service' : 'start-service';
      ui.primaryRuntimeLabel.textContent = service.running ? '停止服务' : '启动服务';
      ui.primaryRuntimeIcon.setAttribute('href', service.running ? '#i-stop' : '#i-play');
      ui.primaryRuntimeBtn.className = service.running ? 'button button-secondary' : 'button button-primary';

      ui.secondaryRuntimeBtn.hidden = true;
      ui.restartSvcBtn.hidden = !service.running;
      ui.uninstallSvcBtn.hidden = false;
    } else {
      ui.primaryRuntimeBtn.dataset.action = 'install-service';
      ui.primaryRuntimeLabel.textContent = '安装服务';
      ui.primaryRuntimeIcon.setAttribute('href', '#i-shield');
      ui.primaryRuntimeBtn.className = 'button button-primary';

      ui.secondaryRuntimeBtn.hidden = false;
      if (mode === 'portable-managed') {
        ui.secondaryRuntimeBtn.dataset.action = 'stop-portable';
        ui.secondaryRuntimeLabel.textContent = '停止临时进程';
        ui.secondaryRuntimeIcon.setAttribute('href', '#i-stop');
      } else {
        ui.secondaryRuntimeBtn.dataset.action = 'start-portable';
        ui.secondaryRuntimeLabel.textContent = '绿色临时启动';
        ui.secondaryRuntimeIcon.setAttribute('href', '#i-play');
        ui.secondaryRuntimeBtn.disabled = busy || !bin.ready || mode === 'external';
      }
      ui.restartSvcBtn.hidden = true;
      ui.uninstallSvcBtn.hidden = true;
      ui.uninstallConfirm.hidden = true;
    }

    const needReadyKernelForPrimary = !service.installed || service.exeMissing;
    ui.primaryRuntimeBtn.disabled = busy || (needReadyKernelForPrimary && !bin.ready);
    if (mode === 'portable-managed') {
      ui.secondaryRuntimeBtn.disabled = busy;
    }
    ui.restartSvcBtn.disabled = busy;
    ui.uninstallSvcBtn.disabled = busy;
    ui.refreshBtn.disabled = busy;
    ui.openGuiBtn.disabled = busy || !bin.ready;

    // 事实面板
    ui.selfId.textContent = hostInfo.selfId ? formatIdDisplay(hostInfo.selfId) : '—';
    ui.copySelfId.hidden = !hostInfo.selfId;

    ui.serverSummaryVal.textContent = hostInfo.host || '官方公共服务器';
    if (isHostRunning && conn.status === 'online') {
      ui.serverKeyChip.textContent = conn.latencyMs ? `已连接 ${conn.latencyMs}ms` : '已连接';
      ui.serverKeyChip.className = 'chip chip-ok';
      ui.serverKeyChip.hidden = false;
    } else if (isHostRunning && conn.status === 'offline') {
      ui.serverKeyChip.textContent = '连接超时';
      ui.serverKeyChip.className = 'chip chip-warn';
      ui.serverKeyChip.hidden = false;
    } else if (isHostRunning && conn.status === 'key_mismatch') {
      ui.serverKeyChip.textContent = 'Key 错误';
      ui.serverKeyChip.className = 'chip chip-bad';
      ui.serverKeyChip.hidden = false;
    } else if (isHostRunning && conn.status === 'connecting') {
      ui.serverKeyChip.textContent = '连接中…';
      ui.serverKeyChip.className = 'chip chip-muted';
      ui.serverKeyChip.hidden = false;
    } else if (hostInfo.host) {
      ui.serverKeyChip.textContent = hostInfo.hasKey ? '已配 Key' : '无 Key';
      ui.serverKeyChip.className = `chip ${hostInfo.hasKey ? 'chip-ok' : 'chip-warn'}`;
      ui.serverKeyChip.hidden = false;
    } else {
      ui.serverKeyChip.hidden = true;
    }

    const methodLabel = VERIFY_METHOD_LABELS[hostInfo.verificationMethod] || hostInfo.verificationMethod || '默认';
    ui.verifyMethodText.textContent = methodLabel;
    const validService = Boolean(service.installed && !service.exeMissing);
    ui.servicePanelSummary.textContent = validService
      ? `${methodLabel} · ${service.bootAutoStart ? '开机自启' : '手动启动'}`
      : `${methodLabel} · 便携/未装服务`;

    if (document.activeElement !== ui.verificationMethod && hostInfo.verificationMethod) {
      ui.verificationMethod.value = hostInfo.verificationMethod;
    }
    ui.autoStartPortable.checked = Boolean(state.config && state.config.autoStartPortable);
    ui.autoStartPortable.disabled = busy;
    ui.bootAutoStart.checked = Boolean(validService && service.bootAutoStart);
    ui.bootAutoStart.disabled = busy || !validService;
    ui.directServerToggle.checked = Boolean(hostInfo.directServer);
    ui.directServerToggle.disabled = busy || !bin.ready;
    ui.applySecurityBtn.disabled = busy || !bin.ready;

    if (state.lastError) {
      ui.statusErrorText.textContent = state.lastError;
      ui.statusError.hidden = false;
    } else {
      ui.statusError.hidden = true;
    }
  }

  function renderDiagnostics(state) {
    const items = Array.isArray(state.diagnostics) ? state.diagnostics : [];
    ui.diagnosticsList.replaceChildren();
    if (items.length === 0) {
      ui.diagnosticsList.hidden = true;
      return;
    }
    ui.diagnosticsList.hidden = false;
    for (const item of items) {
      const box = document.createElement('div');
      box.className = `diag-item is-${item.level || 'info'}`;
      const title = document.createElement('strong');
      title.className = 'diag-title';
      title.textContent = item.title || '';
      const detail = document.createElement('span');
      detail.className = 'diag-detail';
      detail.textContent = item.detail || '';
      box.append(title, detail);
      ui.diagnosticsList.appendChild(box);
    }
  }

  function renderDevices(state) {
    const devices = Array.isArray(state.devices) ? state.devices : [];
    const groups = ['全部'];
    for (const d of devices) {
      const g = d.group || '常用';
      if (!groups.includes(g)) groups.push(g);
    }
    if (!groups.includes(activeGroup)) activeGroup = '全部';

    ui.groupTabs.replaceChildren();
    for (const g of groups) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-tab${activeGroup === g ? ' active' : ''}`;
      btn.textContent = g;
      btn.addEventListener('click', () => {
        activeGroup = g;
        if (currentState) renderDevices(currentState);
      });
      ui.groupTabs.appendChild(btn);
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = devices.filter((d) => {
      if (activeGroup !== '全部' && (d.group || '常用') !== activeGroup) return false;
      if (!q) return true;
      return [d.name, d.id, d.group, d.note, d.hostname, d.username]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });

    if (devices.length > 0) {
      ui.devicesCountChip.textContent = `${devices.length}`;
      ui.devicesCountChip.hidden = false;
      ui.devicesToolbar.hidden = false;
    } else {
      ui.devicesCountChip.hidden = true;
      ui.devicesToolbar.hidden = true;
    }
    ui.devicesTbody.replaceChildren();
    ui.devicesTableWrap.hidden = filtered.length === 0;
    ui.devicesEmpty.hidden = filtered.length > 0;
    ui.devicesEmpty.textContent = devices.length === 0
      ? '暂无设备，可输入上方 ID 连接或点「导入历史」'
      : '没有匹配的设备';

    const kernelReady = Boolean(state.binaryInfo && state.binaryInfo.ready);

    for (const d of filtered) {
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      const nameWrap = document.createElement('div');
      nameWrap.className = 'device-name-cell';
      if (d.pinned) {
        const pinChip = document.createElement('span');
        pinChip.className = 'chip chip-ok';
        pinChip.textContent = '置顶';
        nameWrap.appendChild(pinChip);
      }
      const nameSpan = document.createElement('span');
      nameSpan.textContent = d.name;
      nameWrap.appendChild(nameSpan);
      tdName.appendChild(nameWrap);
      if (d.note) {
        const sub = document.createElement('div');
        sub.className = 'device-sub';
        sub.textContent = d.note;
        tdName.appendChild(sub);
      }

      const tdId = document.createElement('td');
      const idBtn = document.createElement('button');
      idBtn.type = 'button';
      idBtn.className = 'id-copy-btn';
      idBtn.title = '点击复制设备 ID';
      idBtn.textContent = formatIdDisplay(d.id);
      idBtn.addEventListener('click', () => {
        api.copyText(d.id);
        showToast(`已复制设备 ID：${d.id}`);
      });
      tdId.appendChild(idBtn);

      const tdMeta = document.createElement('td');
      const groupChip = document.createElement('span');
      groupChip.className = 'chip chip-muted';
      groupChip.textContent = d.group || '常用';
      tdMeta.appendChild(groupChip);
      if (d.platform || d.hostname) {
        const sub = document.createElement('div');
        sub.className = 'device-sub';
        sub.textContent = [d.platform, d.hostname].filter(Boolean).join(' · ');
        tdMeta.appendChild(sub);
      }

      const tdOps = document.createElement('td');
      const ops = document.createElement('div');
      ops.className = 'row-actions';

      const connBtn = document.createElement('button');
      connBtn.type = 'button';
      connBtn.className = 'button button-primary button-sm';
      connBtn.textContent = '连接';
      connBtn.disabled = !kernelReady;
      connBtn.addEventListener('click', () => runAction(
        () => api.connectDevice({ id: d.id, mode: 'connect' }),
        `正在打开 ${d.name} 的远程桌面窗口`,
      ));

      const ftBtn = document.createElement('button');
      ftBtn.type = 'button';
      ftBtn.className = 'button button-secondary button-sm';
      ftBtn.textContent = '传文件';
      ftBtn.disabled = !kernelReady;
      ftBtn.addEventListener('click', () => runAction(
        () => api.connectDevice({ id: d.id, mode: 'file-transfer' }),
        `正在打开 ${d.name} 的文件传输窗口`,
      ));

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = `icon-button${d.pinned ? ' is-active' : ''}`;
      pinBtn.title = d.pinned ? '取消置顶' : '置顶设备';
      pinBtn.appendChild(makeSvgIcon('i-pin'));
      pinBtn.addEventListener('click', () => runAction(() => api.togglePinDevice(d.id)));

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'icon-button';
      editBtn.title = '编辑设备';
      editBtn.appendChild(makeSvgIcon('i-edit'));
      editBtn.addEventListener('click', () => openDeviceEditor(d));

      ops.append(connBtn, ftBtn, pinBtn, editBtn);

      if (confirmingDeleteDeviceId === d.id) {
        const delConfirm = document.createElement('button');
        delConfirm.type = 'button';
        delConfirm.className = 'button button-danger button-sm';
        delConfirm.textContent = '确认删除';
        delConfirm.addEventListener('click', () => {
          confirmingDeleteDeviceId = '';
          void runAction(() => api.deleteDevice(d.id), `已移除设备 ${d.name}`);
        });
        const delCancel = document.createElement('button');
        delCancel.type = 'button';
        delCancel.className = 'button button-secondary button-sm';
        delCancel.textContent = '取消';
        delCancel.addEventListener('click', () => {
          confirmingDeleteDeviceId = '';
          if (currentState) renderDevices(currentState);
        });
        ops.append(delConfirm, delCancel);
      } else {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'icon-button';
        delBtn.title = '移除设备';
        delBtn.appendChild(makeSvgIcon('i-trash'));
        delBtn.addEventListener('click', () => {
          confirmingDeleteDeviceId = d.id;
          if (currentState) renderDevices(currentState);
        });
        ops.appendChild(delBtn);
      }

      tdOps.appendChild(ops);
      tr.append(tdName, tdId, tdMeta, tdOps);
      ui.devicesTbody.appendChild(tr);
    }
  }

  function renderServerPanel(state) {
    const hostInfo = state.hostInfo || {};
    const busy = Boolean(state.busy);
    const kernelReady = Boolean(state.binaryInfo && state.binaryInfo.ready);

    if (hostInfo.host) {
      ui.serverPanelSummary.textContent = hostInfo.host;
      ui.serverModeFlag.textContent = '自建';
      ui.serverModeFlag.className = 'chip chip-ok';
    } else {
      ui.serverPanelSummary.textContent = '官方公共服务器';
      ui.serverModeFlag.textContent = '公共';
      ui.serverModeFlag.className = 'chip chip-muted';
    }

    if (!serverDirty) {
      ui.srvHost.value = hostInfo.host || '';
      ui.srvRelay.value = hostInfo.relay || '';
      ui.srvApi.value = hostInfo.api || '';
      ui.srvKey.value = hostInfo.key || '';
      ui.srvDirect.checked = Boolean(hostInfo.directServer);
    }

    ui.applyServerBtn.disabled = busy || !kernelReady;
    ui.resetPublicBtn.disabled = busy || !kernelReady;
    ui.saveProfileBtn.disabled = busy;

    const profiles = Array.isArray(state.profiles) ? state.profiles : [];
    const activeId = state.config && state.config.activeProfileId;
    ui.profilesList.replaceChildren();
    ui.profilesEmpty.hidden = profiles.length > 0;

    for (const p of profiles) {
      const card = document.createElement('div');
      card.className = `profile-item${activeId === p.id ? ' is-active' : ''}`;

      const meta = document.createElement('div');
      meta.className = 'profile-meta';
      const titleRow = document.createElement('div');
      titleRow.className = 'profile-title-row';
      const nameStrong = document.createElement('strong');
      nameStrong.textContent = p.name;
      titleRow.appendChild(nameStrong);
      if (activeId === p.id) {
        const chip = document.createElement('span');
        chip.className = 'chip chip-ok';
        chip.textContent = '当前方案';
        titleRow.appendChild(chip);
      }
      const sub = document.createElement('span');
      sub.className = 'profile-sub mono';
      sub.textContent = [
        p.host ? `ID: ${p.host}` : '公共服务器',
        p.relay ? `中继: ${p.relay}` : '',
        p.hasKey ? `Key: ${p.keyPreview}` : '无 Key',
      ].filter(Boolean).join(' · ');
      meta.append(titleRow, sub);

      const actions = document.createElement('div');
      actions.className = 'profile-actions';
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'button button-primary button-sm';
      useBtn.textContent = '应用切换';
      useBtn.disabled = busy || !kernelReady;
      useBtn.addEventListener('click', () => runAction(async () => {
        serverDirty = false;
        await api.activateServerProfile(p.id);
      }, `已切换并应用方案：${p.name}`));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'button button-secondary button-sm';
      delBtn.textContent = '删除';
      delBtn.disabled = busy;
      delBtn.addEventListener('click', () => runAction(
        () => api.deleteServerProfile(p.id),
        `已删除方案：${p.name}`,
      ));

      actions.append(useBtn, delBtn);
      card.append(meta, actions);
      ui.profilesList.appendChild(card);
    }
  }

  function renderKernelPanel(state) {
    const bin = state.binaryInfo || {};
    const busy = Boolean(state.busy);

    if (bin.ready) {
      ui.kernelSummary.textContent = `${bin.label}${bin.version ? ` v${bin.version}` : ''}`;
      ui.kernelFlag.hidden = true;
      ui.kernelPathText.textContent = bin.exePath;
      ui.kernelMetaText.textContent = `${bin.label} · ${formatBytes(bin.size)}`;
    } else {
      ui.kernelSummary.textContent = '尚未安装';
      ui.kernelFlag.hidden = false;
      ui.kernelPathText.textContent = bin.dir || '—';
      ui.kernelMetaText.textContent = '点击「下载内核」即可自动解压到此目录';
    }

    const prog = state.downloadProgress;
    if (prog) {
      ui.downloadProgressWrap.hidden = false;
      const pct = Number(prog.percent) || 0;
      ui.downloadProgressBar.style.width = `${pct}%`;
      ui.downloadProgressPct.textContent = `${pct}%`;
      if (prog.stage === 'verifying') {
        ui.downloadProgressText.textContent = '正在校验…';
      } else if (prog.stage === 'extracting') {
        ui.downloadProgressText.textContent = '正在解压到统一目录…';
      } else {
        ui.downloadProgressText.textContent = `正在下载 ${prog.version || ''}（${formatBytes(prog.received)}${prog.total ? ` / ${formatBytes(prog.total)}` : ''}）`;
      }
    } else {
      ui.downloadProgressWrap.hidden = true;
    }

    if (state.latestRelease) {
      ui.downloadKernelLabel.textContent = `下载 v${state.latestRelease.version}`;
    } else {
      ui.downloadKernelLabel.textContent = '下载内核';
    }

    ui.downloadKernelBtn.disabled = busy;
    ui.checkReleaseBtn.disabled = busy;
    ui.pickExeBtn.disabled = busy;
    ui.clearExeBtn.hidden = !(state.config && state.config.customExePath);
    ui.clearExeBtn.disabled = busy;
  }

  function renderLogs(state) {
    const logs = Array.isArray(state.pluginLogs) ? state.pluginLogs : [];
    ui.logsSummary.textContent = `${logs.length} 条记录`;
    ui.logsBox.textContent = logs.length > 0 ? logs.join('\n') : '暂无日志。';
    ui.logsBox.scrollTop = ui.logsBox.scrollHeight;
  }

  function renderState(state) {
    currentState = state;
    if (!state) return;

    if (!state.platformSupported) {
      ui.hostWarning.textContent = '当前插件仅支持在 Windows 桌面端运行。';
      ui.hostWarning.hidden = false;
    } else {
      ui.hostWarning.hidden = true;
    }

    renderHeaderAndStatus(state);
    renderDiagnostics(state);
    renderDevices(state);
    renderServerPanel(state);
    renderKernelPanel(state);
    renderLogs(state);
  }

  function openDeviceEditor(device = null) {
    editingDeviceId = device ? device.id : '';
    ui.deviceEditorTitle.textContent = device ? `编辑设备（${device.name}）` : '新增设备';
    ui.devId.value = device ? device.id : '';
    ui.devId.readOnly = Boolean(device);
    ui.devName.value = device ? device.name : '';
    ui.devGroup.value = device ? (device.group || '常用') : '常用';
    ui.devNote.value = device ? (device.note || '') : '';
    ui.devPinned.checked = Boolean(device && device.pinned);
    ui.deviceForm.hidden = false;
    (device ? ui.devName : ui.devId).focus();
  }

  function closeDeviceEditor() {
    editingDeviceId = '';
    ui.devId.readOnly = false;
    ui.deviceForm.reset();
    ui.deviceForm.hidden = true;
  }

  // 事件绑定
  ui.primaryRuntimeBtn.addEventListener('click', () => {
    const action = ui.primaryRuntimeBtn.dataset.action;
    if (action === 'install-service') {
      void runAction(() => api.installService(), '无人值守系统服务已安装并启动');
    } else if (action === 'start-service') {
      void runAction(() => api.startService(), 'RustDesk 系统服务已启动');
    } else if (action === 'stop-service') {
      void runAction(() => api.stopService(), 'RustDesk 系统服务已停止');
    }
  });

  ui.secondaryRuntimeBtn.addEventListener('click', () => {
    const action = ui.secondaryRuntimeBtn.dataset.action;
    if (action === 'start-portable') {
      void runAction(() => api.startPortable(), '已启动临时便携版被控进程');
    } else if (action === 'stop-portable') {
      void runAction(() => api.stopPortable(), '已停止临时便携进程');
    }
  });

  ui.restartSvcBtn.addEventListener('click', () => {
    void runAction(() => api.restartService(), 'RustDesk 服务已重启');
  });

  ui.uninstallSvcBtn.addEventListener('click', () => {
    ui.uninstallConfirm.hidden = false;
  });
  ui.cancelUninstallBtn.addEventListener('click', () => {
    ui.uninstallConfirm.hidden = true;
  });
  ui.confirmUninstallBtn.addEventListener('click', () => {
    ui.uninstallConfirm.hidden = true;
    void runAction(() => api.uninstallService(), 'RustDesk 无人值守服务已卸载');
  });

  ui.refreshBtn.addEventListener('click', () => {
    void runAction(() => api.refreshStatus(), '状态已刷新');
  });
  ui.openGuiBtn.addEventListener('click', () => {
    void runAction(() => api.openNativeGui());
  });

  ui.copySelfId.addEventListener('click', () => {
    const id = currentState && currentState.hostInfo && currentState.hostInfo.selfId;
    if (!id) return;
    api.copyText(id);
    showToast(`已复制本机 ID：${id}`);
  });

  ui.securityForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = ui.permanentPasswordInput.value;
    const verificationMethod = ui.verificationMethod.value;
    void runAction(async () => {
      await api.applySecuritySettings({ password, verificationMethod });
      ui.permanentPasswordInput.value = '';
    }, password ? '已更新本机固定密码与验证方式' : '已更新密码验证方式');
  });

  ui.autoStartPortable.addEventListener('change', () => {
    void runAction(() => api.saveAutoStartPortable(ui.autoStartPortable.checked));
  });

  ui.bootAutoStart.addEventListener('change', async () => {
    const enabled = ui.bootAutoStart.checked;
    const res = await runAction(
      () => api.setServiceBootAutoStart(enabled),
      enabled ? '已开启系统服务开机自启' : '已关闭系统服务开机自启',
    );
    if (!res && currentState) renderState(currentState);
  });

  ui.directServerToggle.addEventListener('change', async () => {
    const enabled = ui.directServerToggle.checked;
    const prevDirty = serverDirty;
    serverDirty = false;
    const res = await runAction(
      () => api.setDirectServer(enabled),
      enabled ? '已开启直接 IP 访问（端口 21118）' : '已关闭直接 IP 访问',
    );
    if (!res) {
      serverDirty = prevDirty;
      if (currentState) renderState(currentState);
    }
  });

  ui.quickConnectForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const id = ui.quickConnectId.value;
    void runAction(() => api.connectDevice({ id, mode: 'connect' }), '已呼出 RustDesk 远程桌面窗口');
  });

  ui.quickTransferBtn.addEventListener('click', () => {
    const id = ui.quickConnectId.value;
    void runAction(() => api.connectDevice({ id, mode: 'file-transfer' }), '已呼出 RustDesk 文件传输窗口');
  });

  ui.importPeersBtn.addEventListener('click', () => {
    void runAction(async () => {
      const res = await api.importHistoricalPeers();
      showToast(`扫描历史记录 ${res.scanned} 条，新增导入 ${res.added} 台设备`);
    });
  });

  ui.toggleAddDeviceBtn.addEventListener('click', () => {
    if (ui.deviceForm.hidden) openDeviceEditor(null);
    else closeDeviceEditor();
  });
  ui.cancelDeviceBtn.addEventListener('click', closeDeviceEditor);

  ui.deviceForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const payload = {
      id: editingDeviceId || ui.devId.value,
      name: ui.devName.value,
      group: ui.devGroup.value,
      note: ui.devNote.value,
      pinned: ui.devPinned.checked,
    };
    void runAction(async () => {
      await api.upsertDevice(payload);
      closeDeviceEditor();
    }, '设备已保存');
  });

  ui.deviceSearch.addEventListener('input', () => {
    searchQuery = ui.deviceSearch.value;
    if (currentState) renderDevices(currentState);
  });

  for (const el of [ui.srvHost, ui.srvRelay, ui.srvApi, ui.srvKey, ui.srvDirect]) {
    el.addEventListener('input', () => { serverDirty = true; });
    el.addEventListener('change', () => { serverDirty = true; });
  }

  ui.toggleSrvKeyBtn.addEventListener('click', () => {
    const isHidden = ui.srvKey.type === 'password';
    ui.srvKey.type = isHidden ? 'text' : 'password';
    ui.toggleSrvKeyBtn.textContent = isHidden ? '隐藏' : '显示';
  });

  ui.serverForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const payload = {
      host: ui.srvHost.value,
      relay: ui.srvRelay.value,
      api: ui.srvApi.value,
      key: ui.srvKey.value,
      directServer: ui.srvDirect.checked,
    };
    void runAction(async () => {
      serverDirty = false;
      await api.saveAndApplyServerConfig(payload);
    }, '服务器配置已写入本机 RustDesk');
  });

  ui.saveProfileBtn.addEventListener('click', () => {
    const payload = {
      name: ui.srvName.value,
      host: ui.srvHost.value,
      relay: ui.srvRelay.value,
      api: ui.srvApi.value,
      key: ui.srvKey.value,
      directServer: ui.srvDirect.checked,
    };
    void runAction(async () => {
      await api.saveServerProfile(payload);
      ui.srvName.value = '';
    }, '已加密保存服务器方案');
  });

  ui.resetPublicBtn.addEventListener('click', () => {
    void runAction(async () => {
      serverDirty = false;
      await api.resetToPublicServer();
    }, '已恢复为官方公共服务器');
  });

  ui.toggleImportCodeBtn.addEventListener('click', () => {
    ui.importCodeBox.hidden = !ui.importCodeBox.hidden;
    if (!ui.importCodeBox.hidden) ui.importCodeInput.focus();
  });
  ui.cancelCodeBtn.addEventListener('click', () => {
    ui.importCodeBox.hidden = true;
  });
  ui.parseCodeBtn.addEventListener('click', () => {
    void runAction(() => {
      const decoded = api.decodeConfigCode(ui.importCodeInput.value);
      ui.srvHost.value = decoded.host || '';
      ui.srvRelay.value = decoded.relay || '';
      ui.srvApi.value = decoded.api || '';
      ui.srvKey.value = decoded.key || '';
      serverDirty = true;
      ui.importCodeInput.value = '';
      ui.importCodeBox.hidden = true;
    }, '已解析配置码并填充表单，请点击“应用到本机 RustDesk”生效');
  });

  ui.copyConfigCodeBtn.addEventListener('click', () => {
    void runAction(() => {
      const code = api.encodeConfigCode({
        host: ui.srvHost.value,
        relay: ui.srvRelay.value,
        api: ui.srvApi.value,
        key: ui.srvKey.value,
        directServer: ui.srvDirect.checked,
      });
      api.copyText(code);
    }, '已生成并复制官方格式配置码');
  });

  ui.downloadKernelBtn.addEventListener('click', () => {
    void runAction(() => api.downloadKernel(), '官方 RustDesk 内核下载完成');
  });
  ui.checkReleaseBtn.addEventListener('click', () => {
    void runAction(async () => {
      const rel = await api.checkLatestRelease();
      showToast(`官方最新版本：RustDesk ${rel.version}`);
    });
  });
  ui.pickExeBtn.addEventListener('click', () => {
    void runAction(async () => {
      const res = await api.pickLocalExe();
      if (res && !res.cancelled) showToast('已切换为所选本地 rustdesk.exe');
    });
  });
  ui.clearExeBtn.addEventListener('click', () => {
    void runAction(() => api.clearCustomExe(), '已恢复自动探测本机内核');
  });
  ui.openDataDirBtn.addEventListener('click', () => {
    void runAction(() => api.openDataDir());
  });
  ui.clearLogsBtn.addEventListener('click', () => {
    void runAction(() => api.clearLogs(), '日志已清空');
  });

  document.addEventListener('visibilitychange', () => {
    if (api && typeof api.setWindowVisible === 'function') {
      api.setWindowVisible(!document.hidden);
    }
  });

  if (!api) {
    ui.hostWarning.textContent = '未检测到 preload 桥接接口（window.rustdeskPlugin），请确认通过轻匣导入并打开本插件。';
    ui.hostWarning.hidden = false;
    return;
  }

  api.onState(renderState);
  void runAction(() => api.bootstrap());
})();
