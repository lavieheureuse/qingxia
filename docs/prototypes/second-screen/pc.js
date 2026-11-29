(function () {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const isEmbed = params.get("embed") === "1";

  document.body.classList.add(isEmbed ? "embed-mode" : "standalone-mode");

  const protoSwitcher = document.getElementById("proto-switcher");
  if (isEmbed && protoSwitcher) {
    protoSwitcher.hidden = true;
  }

  const state = {
    view: "waiting",
    usbAvailable: true,
    bgRun: false,
    fps: 60,
    hevc: false,
    bitrateCap: 50,
    requestDevice: "小明的 iPad",
    requestLink: "Wi-Fi 5GHz",
    countdown: 60,
    themeMode: "system",
    trustedDevices: [
      { id: "dev-1", name: "小明的 iPad Pro", fp: "ED25-7C3A-91B4", firstAt: "2026-11-18 20:14", lastAt: "今天 11:32" },
      { id: "dev-2", name: "会议室 iPad Air", fp: "A91C-44F0-88E2", firstAt: "2026-11-22 14:08", lastAt: "昨天 17:45" }
    ]
  };

  let countdownTimer = null;
  let metricsTimer = null;
  let toastTimer = null;
  let dialogConfirmHandler = null;

  const $ = (id) => document.getElementById(id);

  function safeGetStorage(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSetStorage(key, val) {
    try { window.localStorage.setItem(key, val); } catch (e) {}
  }

  function applyTheme(mode) {
    state.themeMode = mode || "system";
    let resolved = state.themeMode;
    if (resolved === "system") {
      resolved = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    if (resolved === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
      $("pc-theme-icon").setAttribute("href", "#i-sun");
    } else {
      document.documentElement.removeAttribute("data-theme");
      $("pc-theme-icon").setAttribute("href", "#i-moon");
    }
  }

  function showToast(msg) {
    const el = $("pc-toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function notifyParent(type, extra) {
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage(Object.assign({ source: "pc", type: type, state: state.view }, extra || {}), "*");
      } catch (e) {}
    }
  }

  function stopCountdown() {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }

  function startCountdown() {
    stopCountdown();
    state.countdown = 60;
    updateCountdownUI();
    countdownTimer = setInterval(() => {
      state.countdown -= 1;
      if (state.countdown <= 0) {
        stopCountdown();
        handleDenyRequest("60 秒无响应，已自动拒绝连接");
        return;
      }
      updateCountdownUI();
    }, 1000);
  }

  function updateCountdownUI() {
    $("req-countdown").textContent = String(state.countdown);
    $("win-countdown").textContent = String(state.countdown);
    $("win-timer-fill").style.width = ((state.countdown / 60) * 100).toFixed(1) + "%";
  }

  function stopMetricsLoop() {
    clearInterval(metricsTimer);
    metricsTimer = null;
  }

  function startMetricsLoop() {
    stopMetricsLoop();
    const updateSample = () => {
      const baseFps = state.fps === 120 ? 119.4 : 59.8;
      const jitterFps = (Math.random() * 0.4 - 0.2);
      const fpsVal = Math.min(state.fps, Math.max(baseFps - 0.5, baseFps + jitterFps)).toFixed(1);
      const baseRate = Math.min(state.bitrateCap * 0.42, state.fps === 120 ? 28.4 : 18.4);
      const rateVal = Math.max(4.0, baseRate + (Math.random() * 2.4 - 1.2)).toFixed(1);
      $("conn-fps").textContent = fpsVal + " fps";
      $("conn-bitrate").textContent = rateVal + " Mbps";
    };
    updateSample();
    metricsTimer = setInterval(updateSample, 1200);
  }

  function renderTrustedTable() {
    const tbody = $("trusted-tbody");
    const wrap = $("trusted-table-wrap");
    const empty = $("trusted-empty");
    $("trusted-count-chip").textContent = state.trustedDevices.length + " 台设备";

    if (!state.trustedDevices.length) {
      wrap.hidden = true;
      empty.hidden = false;
      tbody.innerHTML = "";
      return;
    }

    wrap.hidden = false;
    empty.hidden = true;
    tbody.innerHTML = "";
    state.trustedDevices.forEach((dev) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div class="device-name"></div>
          <div class="device-fp mono"></div>
        </td>
        <td class="mono tabular"></td>
        <td></td>
        <td class="col-right">
          <button class="button button-danger-ghost button-sm" type="button">移除</button>
        </td>
      `;
      tr.querySelector(".device-name").textContent = dev.name;
      tr.querySelector(".device-fp").textContent = "指纹 " + dev.fp;
      tr.children[1].textContent = dev.firstAt;
      tr.children[2].textContent = dev.lastAt;
      tr.querySelector("button").addEventListener("click", () => {
        openConfirmDialog(
          "移除已信任设备？",
          "移除「" + dev.name + "」后，该设备下次连接需要重新在电脑上点击允许。",
          "确认移除",
          () => {
            state.trustedDevices = state.trustedDevices.filter((d) => d.id !== dev.id);
            renderTrustedTable();
            showToast("已移除「" + dev.name + "」");
          }
        );
      });
      tbody.appendChild(tr);
    });
  }

  function openConfirmDialog(title, msg, confirmLabel, onConfirm) {
    $("pc-dialog-title").textContent = title;
    $("pc-dialog-msg").textContent = msg;
    $("pc-dialog-confirm").textContent = confirmLabel;
    dialogConfirmHandler = onConfirm;
    const dlg = $("pc-dialog");
    if (typeof dlg.showModal === "function") {
      dlg.showModal();
    } else {
      dlg.setAttribute("open", "");
    }
  }

  function closeConfirmDialog() {
    const dlg = $("pc-dialog");
    if (typeof dlg.close === "function" && dlg.open) {
      dlg.close();
    } else {
      dlg.removeAttribute("open");
    }
    dialogConfirmHandler = null;
  }

  function renderSettingsSummary() {
    const codec = state.hevc ? "偏好 HEVC" : "H.264";
    $("settings-summary").textContent = state.fps + " fps · " + codec + " · 码率上限 " + state.bitrateCap + " Mbps";
    $("fps-60-btn").classList.toggle("is-active", state.fps === 60);
    $("fps-120-btn").classList.toggle("is-active", state.fps === 120);
    $("hevc-toggle").checked = state.hevc;
    $("bitrate-slider").value = String(state.bitrateCap);
    $("bitrate-val").textContent = state.bitrateCap + " Mbps";
    $("conn-codec").textContent = state.hevc ? "HEVC 硬件编码" : "H.264 硬件编码";
    $("conn-cap").textContent = "上限 " + state.bitrateCap + " Mbps";
  }

  function renderBgRun() {
    $("bg-status-pill").textContent = state.bgRun ? "后台运行: 已开启" : "后台运行: 已关闭";
    $("bg-check-box").classList.toggle("is-on", state.bgRun);
    $("toggle-bg-run").setAttribute("aria-checked", state.bgRun ? "true" : "false");
    $("host-menu-dot").hidden = state.bgRun;
  }

  function clearSectionFocus() {
    $("section-settings").classList.remove("is-focused-section");
    $("section-trusted").classList.remove("is-focused-section");
    $("section-maintenance").classList.remove("is-focused-section");
  }

  function focusSection(targetId) {
    clearSectionFocus();
    const el = $(targetId);
    if (!el) return;
    if (el.tagName === "DETAILS") el.open = true;
    el.classList.add("is-focused-section");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function setStepVisual(stepEl, numEl, mode, numText) {
    stepEl.classList.remove("is-active", "is-done");
    if (mode === "active") {
      stepEl.classList.add("is-active");
      numEl.textContent = numText;
    } else if (mode === "done") {
      stepEl.classList.add("is-done");
      numEl.textContent = "✓";
    } else {
      numEl.textContent = numText;
    }
  }

  function renderState() {
    const v = state.view;
    const isOnboard = v.indexOf("onboarding-") === 0;
    const isRequest = v === "request" || v === "request-topmost";

    $("onboarding-section").hidden = !isOnboard;
    $("status-card").hidden = isOnboard;
    $("request-card").hidden = v !== "request";
    $("topmost-overlay").hidden = v !== "request-topmost";

    $("onboard-step-download").hidden = !(v === "onboarding-download" || v === "onboarding-download-error");
    $("onboard-step-driver").hidden = v !== "onboarding-driver";
    $("onboard-step-done").hidden = v !== "onboarding-done";

    clearSectionFocus();

    if (v === "onboarding-download" || v === "onboarding-download-error") {
      setStepVisual($("step-1"), $("step-1-num"), "active", "1");
      setStepVisual($("step-2"), $("step-2-num"), "pending", "2");
      setStepVisual($("step-3"), $("step-3-num"), "pending", "3");
      const isErr = v === "onboarding-download-error";
      $("dl-error-box").hidden = !isErr;
      $("dl-fill").classList.toggle("is-error", isErr);
      $("dl-fill").style.width = isErr ? "38%" : "64%";
      $("dl-percent").textContent = isErr ? "38% · 已中断" : "64% · 28.4 / 44.2 MB";
      $("dl-primary-label").textContent = isErr ? "重试下载" : "模拟下载完成";
      $("dl-fail-btn").hidden = isErr;
    } else if (v === "onboarding-driver") {
      setStepVisual($("step-1"), $("step-1-num"), "done", "1");
      setStepVisual($("step-2"), $("step-2-num"), "active", "2");
      setStepVisual($("step-3"), $("step-3-num"), "pending", "3");
      $("uac-cancel-box").hidden = true;
    } else if (v === "onboarding-done") {
      setStepVisual($("step-1"), $("step-1-num"), "done", "1");
      setStepVisual($("step-2"), $("step-2-num"), "done", "2");
      setStepVisual($("step-3"), $("step-3-num"), "active", "3");
    }

    // 顶部芯片与状态徽章
    const kernelChip = $("kernel-chip");
    const phaseBadge = $("phase-badge");
    const phaseText = $("phase-badge-text");
    phaseBadge.className = "phase-badge";

    if (isOnboard && v !== "onboarding-done") {
      kernelChip.textContent = v === "onboarding-driver" ? "内核已校验" : "内核未就绪";
      kernelChip.className = v === "onboarding-driver" ? "chip chip-ok" : "chip chip-warn";
      phaseBadge.classList.add("is-onboarding");
      phaseText.textContent = "首次引导";
    } else {
      kernelChip.textContent = "内核 v0.3.6-qx.1";
      kernelChip.className = "chip chip-ok";
      if (v === "connected") {
        phaseBadge.classList.add("is-connected");
        phaseText.textContent = "已连接";
      } else if (isRequest) {
        phaseBadge.classList.add("is-request");
        phaseText.textContent = "等待允许";
      } else {
        phaseBadge.classList.add("is-waiting");
        phaseText.textContent = "等待连接";
      }
    }

    // 状态卡内容
    const indicator = $("status-indicator");
    indicator.className = "status-indicator";
    if (v === "connected") {
      indicator.classList.add("is-connected");
      $("status-heading").textContent = "副屏运行中";
      $("status-subtitle").textContent = "正在将扩展桌面加密推流至「" + state.requestDevice + "」";
      $("waiting-facts").hidden = true;
      $("connected-metrics").hidden = false;
      $("sim-request-btn").hidden = true;
      $("toggle-usb-btn").hidden = true;
      $("disconnect-btn").hidden = false;
      $("conn-device").textContent = state.requestDevice;
      $("conn-link").textContent = state.requestLink + " · ChaCha20 加密";
      startMetricsLoop();
    } else {
      stopMetricsLoop();
      indicator.classList.add(isRequest ? "is-request" : "is-waiting");
      $("status-heading").textContent = isRequest ? "收到连接请求" : "等待 iPad 连接";
      $("status-subtitle").textContent = "在 iPad 的 iostool 里打开「副屏」即可看到这台电脑";
      $("waiting-facts").hidden = false;
      $("connected-metrics").hidden = true;
      $("sim-request-btn").hidden = false;
      $("toggle-usb-btn").hidden = false;
      $("disconnect-btn").hidden = true;
    }

    // USB 状态展示
    const usbChip = $("usb-chip");
    const usbText = $("usb-status-text");
    const usbSub = $("usb-status-sub");
    if (state.usbAvailable) {
      usbChip.textContent = "USB 就绪";
      usbChip.className = "chip chip-ok";
      usbText.textContent = "可用";
      usbSub.textContent = "Apple Mobile Device 服务已运行";
      usbSub.classList.remove("is-warn");
    } else {
      usbChip.textContent = "USB 不可用";
      usbChip.className = "chip chip-warn";
      usbText.textContent = "不可用";
      usbSub.textContent = "需要安装并运行 Apple Devices";
      usbSub.classList.add("is-warn");
    }

    // 请求卡片文案
    $("req-title").textContent = "允许「" + state.requestDevice + "」连接为副屏？";
    $("req-meta").textContent = "连接方式: " + state.requestLink + " · 公钥指纹: ED25-7C3A-91B4 · 允许后将记住此设备";
    $("win-dialog-title").textContent = "允许「" + state.requestDevice + "」连接为副屏？";
    $("win-link-type").textContent = state.requestLink;

    if (isRequest) {
      startCountdown();
    } else {
      stopCountdown();
    }

    // 锚点区块定位
    if (v === "settings") focusSection("section-settings");
    if (v === "trusted") focusSection("section-trusted");
    if (v === "maintenance") focusSection("section-maintenance");

    document.querySelectorAll(".proto-state-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-state") === v);
    });

    renderSettingsSummary();
    renderBgRun();
    renderTrustedTable();
  }

  function setState(nextView, opts) {
    if (nextView === "waiting-no-usb") {
      state.usbAvailable = false;
      state.view = "waiting-no-usb";
    } else if (nextView === "waiting") {
      state.usbAvailable = true;
      state.view = "waiting";
    } else {
      state.view = nextView;
    }
    if (opts && opts.device) state.requestDevice = opts.device;
    if (opts && opts.link) state.requestLink = opts.link;

    if (!isEmbed) {
      try { window.history.replaceState(null, "", "#" + state.view); } catch (e) {}
    }
    renderState();
    if (!opts || !opts.silent) {
      notifyParent("state-change");
    }
  }

  function handleAllowRequest() {
    stopCountdown();
    const exists = state.trustedDevices.some((d) => d.name === state.requestDevice);
    if (!exists) {
      state.trustedDevices.unshift({
        id: "dev-" + Date.now(),
        name: state.requestDevice,
        fp: "ED25-7C3A-91B4",
        firstAt: "刚刚",
        lastAt: "当前连接"
      });
    }
    setState("connected");
    showToast("已允许「" + state.requestDevice + "」并记住设备");
    notifyParent("request-resolved", { approved: true, device: state.requestDevice });
  }

  function handleDenyRequest(reason) {
    stopCountdown();
    setState(state.usbAvailable ? "waiting" : "waiting-no-usb");
    showToast(reason || "已拒绝连接请求");
    notifyParent("request-resolved", { approved: false, device: state.requestDevice });
  }

  // 事件绑定
  $("pc-theme-btn").addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = isDark ? "light" : "dark";
    safeSetStorage("qx-proto-theme", next);
    applyTheme(next);
    notifyParent("theme-change", { theme: next });
  });

  $("host-menu-btn").addEventListener("click", () => {
    const pop = $("host-popover");
    const nextOpen = pop.hidden;
    pop.hidden = !nextOpen;
    $("host-menu-btn").setAttribute("aria-expanded", nextOpen ? "true" : "false");
    $("host-menu-btn").classList.remove("is-highlighted");
  });

  $("toggle-bg-run").addEventListener("click", () => {
    state.bgRun = !state.bgRun;
    renderBgRun();
    showToast(state.bgRun ? "已开启后台运行，关闭窗口仍保持副屏可用" : "已关闭后台运行");
  });

  $("locate-menu-btn").addEventListener("click", () => {
    $("host-popover").hidden = false;
    $("host-menu-btn").setAttribute("aria-expanded", "true");
    $("host-menu-btn").classList.add("is-highlighted");
  });

  document.addEventListener("click", (e) => {
    const pop = $("host-popover");
    if (!pop.hidden && !pop.contains(e.target) && !$("host-menu-btn").contains(e.target) && !$("locate-menu-btn").contains(e.target)) {
      pop.hidden = true;
      $("host-menu-btn").setAttribute("aria-expanded", "false");
      $("host-menu-btn").classList.remove("is-highlighted");
    }
  });

  // 引导交互
  $("dl-primary-btn").addEventListener("click", () => {
    if (state.view === "onboarding-download-error") {
      setState("onboarding-download");
      showToast("正在重试下载推流内核");
    } else {
      setState("onboarding-driver");
      showToast("推流内核下载并校验通过");
    }
  });
  $("dl-pick-local-btn").addEventListener("click", () => {
    setState("onboarding-driver");
    showToast("已导入本地内核压缩包，SHA-256 校验通过");
  });
  $("dl-fail-btn").addEventListener("click", () => setState("onboarding-download-error"));
  $("install-driver-btn").addEventListener("click", () => {
    setState("onboarding-done");
    showToast("虚拟显示器驱动与计划任务安装完成");
  });
  $("simulate-uac-cancel-btn").addEventListener("click", () => {
    $("uac-cancel-box").hidden = false;
    showToast("管理员授权已取消，可点击安装驱动重试");
  });
  $("finish-onboard-btn").addEventListener("click", () => setState("waiting"));

  // 等待 / 请求 / 已连接交互
  $("sim-request-btn").addEventListener("click", () => setState("request"));
  $("toggle-usb-btn").addEventListener("click", () => {
    state.usbAvailable = !state.usbAvailable;
    setState(state.usbAvailable ? "waiting" : "waiting-no-usb");
  });
  $("disconnect-btn").addEventListener("click", () => {
    setState(state.usbAvailable ? "waiting" : "waiting-no-usb");
    showToast("已断开副屏并停用虚拟显示器");
    notifyParent("disconnected");
  });

  $("req-allow-btn").addEventListener("click", handleAllowRequest);
  $("req-deny-btn").addEventListener("click", () => handleDenyRequest("已拒绝该设备连接"));
  $("preview-topmost-btn").addEventListener("click", () => setState("request-topmost"));

  $("win-allow-btn").addEventListener("click", handleAllowRequest);
  $("win-deny-btn").addEventListener("click", () => handleDenyRequest("已在置顶确认框中拒绝连接"));
  $("win-close-btn").addEventListener("click", () => handleDenyRequest("已关闭置顶确认框并拒绝连接"));
  $("exit-topmost-btn").addEventListener("click", () => setState("request"));

  // 设置交互
  $("fps-60-btn").addEventListener("click", () => {
    state.fps = 60;
    renderSettingsSummary();
    showToast("目标帧率已设为 60 fps（下次连接生效）");
  });
  $("fps-120-btn").addEventListener("click", () => {
    state.fps = 120;
    renderSettingsSummary();
    showToast("目标帧率已设为 120 fps（下次连接生效）");
  });
  $("hevc-toggle").addEventListener("change", (e) => {
    state.hevc = e.target.checked;
    renderSettingsSummary();
    showToast(state.hevc ? "已开启偏好 HEVC（下次连接生效）" : "已恢复默认 H.264 编码");
  });
  $("bitrate-slider").addEventListener("input", (e) => {
    state.bitrateCap = Number(e.target.value);
    renderSettingsSummary();
  });

  // 已信任设备恢复
  $("restore-trusted-btn").addEventListener("click", () => {
    state.trustedDevices = [
      { id: "dev-1", name: "小明的 iPad Pro", fp: "ED25-7C3A-91B4", firstAt: "2026-11-18 20:14", lastAt: "今天 11:32" },
      { id: "dev-2", name: "会议室 iPad Air", fp: "A91C-44F0-88E2", firstAt: "2026-11-22 14:08", lastAt: "昨天 17:45" }
    ];
    renderTrustedTable();
    showToast("已恢复示例信任设备");
  });

  // 维护按钮
  $("check-update-btn").addEventListener("click", () => {
    showToast("当前内核 v0.3.6-qx.1 已是最新版本");
  });
  $("uninstall-driver-btn").addEventListener("click", () => {
    openConfirmDialog(
      "卸载虚拟显示器驱动？",
      "此操作将请求一次管理员权限，移除 VDD 驱动与计划任务。卸载后需重新安装驱动才能使用副屏。",
      "确认卸载",
      () => {
        showToast("已模拟卸载虚拟显示器驱动，返回首次引导第 2 步");
        setState("onboarding-driver");
      }
    );
  });
  $("open-logs-btn").addEventListener("click", () => {
    showToast("已打开日志目录: plugin-data/com.qingxia.second-screen/logs/");
  });

  $("pc-dialog-cancel").addEventListener("click", closeConfirmDialog);
  $("pc-dialog-confirm").addEventListener("click", () => {
    const fn = dialogConfirmHandler;
    closeConfirmDialog();
    if (fn) fn();
  });

  // 独立打开时的状态切换面板
  if ($("proto-fab")) {
    $("proto-fab").addEventListener("click", () => {
      const panel = $("proto-panel");
      const open = panel.hidden;
      panel.hidden = !open;
      $("proto-fab").setAttribute("aria-expanded", open ? "true" : "false");
    });
    $("proto-close").addEventListener("click", () => {
      $("proto-panel").hidden = true;
      $("proto-fab").setAttribute("aria-expanded", "false");
    });
    document.querySelectorAll(".proto-state-btn").forEach((btn) => {
      btn.addEventListener("click", () => setState(btn.getAttribute("data-state")));
    });
  }

  // 接收外层壳消息
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "set-theme") {
      applyTheme(data.theme);
    } else if (data.type === "set-state" && data.state) {
      setState(data.state, { silent: true, device: data.device, link: data.link });
    } else if (data.type === "incoming-request") {
      setState("request", { silent: true, device: data.device || "小明的 iPad", link: data.link || "Wi-Fi 5GHz" });
    } else if (data.type === "ipad-connected") {
      setState("connected", { silent: true, device: data.device || "小明的 iPad", link: data.link || "Wi-Fi 5GHz" });
    } else if (data.type === "ipad-disconnected") {
      setState(state.usbAvailable ? "waiting" : "waiting-no-usb", { silent: true });
    }
  });

  // 跟随系统主题变化
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (state.themeMode === "system") applyTheme("system");
    });
  }

  const savedTheme = safeGetStorage("qx-proto-theme");
  applyTheme(params.get("theme") || savedTheme || "system");

  const hashState = window.location.hash ? window.location.hash.slice(1) : "";
  const validStates = [
    "onboarding-download", "onboarding-download-error", "onboarding-driver", "onboarding-done",
    "waiting", "waiting-no-usb", "request", "request-topmost", "connected",
    "settings", "trusted", "maintenance"
  ];
  if (validStates.includes(hashState)) {
    setState(hashState, { silent: true });
  } else {
    renderState();
  }
})();
