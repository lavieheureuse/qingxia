(function () {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const isEmbed = params.get("embed") === "1";

  document.body.classList.add(isEmbed ? "embed-mode" : "standalone-mode");
  if (isEmbed && document.getElementById("proto-switcher")) {
    document.getElementById("proto-switcher").hidden = true;
  }

  const state = {
    view: "workbench",
    deviceName: "小明的 iPad",
    themeMode: "system",
    activeHost: { id: "h1", name: "DESKTOP-WORK01", link: "USB", trusted: true, fp: "QX-9A4F-21C8" },
    fps: 60,
    hudOpen: false,
    infoOpen: false,
    keyboardOpen: false,
    hosts: [
      { id: "h1", name: "DESKTOP-WORK01", link: "USB", trusted: true, fp: "QX-9A4F-21C8", ip: "127.0.0.1" },
      { id: "h2", name: "书房台式机", link: "Wi-Fi", trusted: true, fp: "QX-41B2-90E7", ip: "192.168.1.28" },
      { id: "h3", name: "客厅主机", link: "Wi-Fi", trusted: false, fp: "QX-7D18-52A4", ip: "192.168.1.45" }
    ],
    rememberedHosts: [
      { id: "h1", name: "DESKTOP-WORK01", fp: "QX-9A4F-21C8", since: "2026-11-18" },
      { id: "h2", name: "书房台式机", fp: "QX-41B2-90E7", since: "2026-11-24" }
    ]
  };

  let toastTimer = null;
  let metricsTimer = null;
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
      $("ipad-theme-icon").setAttribute("href", "#i-sun");
    } else {
      document.documentElement.removeAttribute("data-theme");
      $("ipad-theme-icon").setAttribute("href", "#i-moon");
    }
  }

  function showToast(msg) {
    const el = $("ios-toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function notifyParent(type, extra) {
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage(Object.assign({ source: "ipad", type: type, state: state.view }, extra || {}), "*");
      } catch (e) {}
    }
  }

  function showAlert(title, msg, actions) {
    $("ios-alert-title").textContent = title;
    $("ios-alert-msg").textContent = msg;
    const box = $("ios-alert-actions");
    box.innerHTML = "";
    actions.forEach((act) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ios-alert-btn" + (act.danger ? " is-danger" : "");
      btn.textContent = act.label;
      btn.addEventListener("click", () => {
        $("ios-alert-backdrop").hidden = true;
        if (act.onClick) act.onClick();
      });
      box.appendChild(btn);
    });
    $("ios-alert-backdrop").hidden = false;
  }

  function hideAlert() {
    $("ios-alert-backdrop").hidden = true;
  }

  function renderHostList() {
    const list = $("host-list");
    list.innerHTML = "";
    state.hosts.forEach((h) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "host-row";
      const linkIcon = h.link === "USB" ? "#i-usb" : "#i-wifi";
      const linkClass = h.link === "USB" ? "tag-usb" : "tag-wifi";
      btn.innerHTML = `
        <div class="host-row-left">
          <span class="host-avatar" aria-hidden="true"><svg class="icon"><use href="#i-monitor"/></svg></span>
          <div>
            <div class="host-name"></div>
            <div class="host-meta mono"></div>
          </div>
        </div>
        <div class="host-row-right">
          <span class="tag-pill ${linkClass}">
            <svg class="icon" aria-hidden="true"><use href="${linkIcon}"/></svg>
            <span></span>
          </span>
          <span class="tag-pill tag-trusted" ${h.trusted ? "" : "hidden"}>已信任</span>
          <svg class="icon" style="color:var(--text-tertiary);" aria-hidden="true"><use href="#i-chevron-right"/></svg>
        </div>
      `;
      btn.querySelector(".host-name").textContent = h.name;
      btn.querySelector(".host-meta").textContent = h.ip + " · 指纹 " + h.fp;
      btn.querySelector("." + linkClass + " span").textContent = h.link;
      btn.addEventListener("click", () => connectToHost(h));
      list.appendChild(btn);
    });
  }

  function renderRememberedHosts() {
    const box = $("remembered-list");
    box.innerHTML = "";
    if (!state.rememberedHosts.length) {
      const row = document.createElement("div");
      row.className = "settings-row";
      row.innerHTML = "<span style='color:var(--text-secondary);'>暂无已记住的电脑</span><button class='ios-btn ios-btn-secondary' style='min-height:36px;font-size:13px;' type='button'>恢复示例</button>";
      row.querySelector("button").addEventListener("click", () => {
        state.rememberedHosts = [
          { id: "h1", name: "DESKTOP-WORK01", fp: "QX-9A4F-21C8", since: "2026-11-18" },
          { id: "h2", name: "书房台式机", fp: "QX-41B2-90E7", since: "2026-11-24" }
        ];
        renderRememberedHosts();
        showToast("已恢复示例记录");
      });
      box.appendChild(row);
      return;
    }
    state.rememberedHosts.forEach((item) => {
      const row = document.createElement("div");
      row.className = "settings-row";
      row.innerHTML = "<div><strong style='display:block;'></strong><span class='mono' style='font-size:12px;color:var(--text-secondary);'></span></div><span style='font-size:12.5px;color:var(--text-tertiary);'></span>";
      row.querySelector("strong").textContent = item.name;
      row.querySelector("span.mono").textContent = "指纹 " + item.fp;
      row.children[1].textContent = "首次记住 " + item.since;
      box.appendChild(row);
    });
  }

  function connectToHost(host) {
    state.activeHost = host;
    if (host.trusted) {
      setState("fullscreen");
      notifyParent("connected-host", { host: host.name, link: host.link === "USB" ? "USB 数据线" : "Wi-Fi 5GHz", device: state.deviceName });
    } else {
      setState("waiting");
      notifyParent("request-host", { host: host.name, link: host.link === "USB" ? "USB 数据线" : "Wi-Fi 5GHz", device: state.deviceName });
    }
  }

  function startFullscreenMetrics() {
    clearInterval(metricsTimer);
    const tick = () => {
      const fpsVal = state.fps === 120 ? (119.2 + Math.random() * 0.6).toFixed(1) : (59.6 + Math.random() * 0.4).toFixed(1);
      const rateVal = (state.fps === 120 ? 27.6 + Math.random() * 2.2 : 17.8 + Math.random() * 1.8).toFixed(1);
      $("info-fps").textContent = fpsVal + " fps";
      $("info-rate").textContent = rateVal + " Mbps";
    };
    tick();
    metricsTimer = setInterval(tick, 1300);
  }

  function renderHud() {
    $("hud-bar").hidden = !state.hudOpen;
    $("gesture-grabber").hidden = state.hudOpen;
    $("hud-popover").hidden = !(state.hudOpen && state.infoOpen);
    $("ipad-keyboard").hidden = !state.keyboardOpen;
    $("hud-keyboard").classList.toggle("is-active", state.keyboardOpen);
    $("hud-keyboard").setAttribute("aria-pressed", state.keyboardOpen ? "true" : "false");
    $("hud-info").classList.toggle("is-active", state.infoOpen);
    $("hud-info").setAttribute("aria-expanded", state.infoOpen ? "true" : "false");
    $("hud-fps-text").textContent = "帧率 " + state.fps + "Hz";
    $("win-fps-label").textContent = state.fps + " Hz";
    $("info-host").textContent = state.activeHost.name;
    $("info-link").textContent = state.activeHost.link === "USB" ? "USB 数据线" : "Wi-Fi 5GHz";
  }

  function renderState() {
    const v = state.view;
    const isWb = v === "workbench" || v === "unsupported";
    const isScan = v === "scan" || v === "scan-empty";
    const isFs = v === "fullscreen" || v === "fullscreen-controls";
    const isErr = v.indexOf("error-") === 0;

    $("view-workbench").hidden = !isWb;
    $("view-scan").hidden = !isScan;
    $("view-waiting").hidden = v !== "waiting";
    $("view-fullscreen").hidden = !isFs;
    $("view-error").hidden = !isErr;
    $("view-settings").hidden = v !== "settings";

    // 状态栏在工作台为悬浮白字，全屏副屏时隐藏
    const statusBar = $("ios-statusbar");
    statusBar.hidden = isFs;
    statusBar.classList.toggle("is-over-wallpaper", isWb);

    // 工作台与版本不足态
    const secondTile = $("tile-second-screen");
    const isUnsupported = v === "unsupported";
    secondTile.classList.toggle("is-disabled", isUnsupported);
    $("tile-lock-badge").hidden = !isUnsupported;
    $("wb-os-label").textContent = isUnsupported ? "iPadOS 16.7 · 13 个工具" : "iPadOS 18.1 · 13 个工具";

    if (!isUnsupported && v !== "settings") {
      hideAlert();
    }
    if (isUnsupported) {
      showAlert(
        "无法使用副屏",
        "需要 iPadOS 17 或更高版本",
        [{ label: "好" }]
      );
    }

    // 扫描列表
    if (isScan) {
      const empty = v === "scan-empty";
      $("scan-list-wrap").hidden = empty;
      $("scan-empty-wrap").hidden = !empty;
      $("scan-status-text").textContent = empty ? "未找到可用电脑" : "正在查找电脑…";
      $("scan-empty-toggle").textContent = empty ? "显示列表" : "空状态";
      $("aside-device-name").textContent = state.deviceName;
      renderHostList();
    }

    // 等待确认
    if (v === "waiting") {
      $("wait-title").textContent = "正在连接「" + state.activeHost.name + "」";
      $("wait-device-name").textContent = state.deviceName;
      $("wait-link-type").textContent = state.activeHost.link;
    }

    // 全屏副屏
    if (isFs) {
      state.hudOpen = (v === "fullscreen-controls");
      if (!state.hudOpen) state.infoOpen = false;
      renderHud();
      startFullscreenMetrics();
    } else {
      clearInterval(metricsTimer);
    }

    // 错误状态
    if (isErr) {
      const iconBox = $("err-icon-box");
      const iconUse = $("err-icon-use");
      const fpBox = $("err-fp-box");
      const priBtn = $("err-primary-btn");
      fpBox.hidden = true;
      iconBox.className = "focus-badge-icon is-error";

      if (v === "error-denied") {
        $("err-nav-title").textContent = "连接被拒绝";
        iconUse.setAttribute("href", "#i-alert");
        $("err-title").textContent = "连接被拒绝";
        $("err-desc").textContent = "电脑端未允许「" + state.deviceName + "」连接为副屏，或 60 秒等待确认已超时。";
        priBtn.textContent = "重新发起连接";
      } else if (v === "error-failed") {
        $("err-nav-title").textContent = "连接失败";
        iconUse.setAttribute("href", "#i-wifi");
        $("err-title").textContent = "连接失败";
        $("err-desc").textContent = "无法连接到「" + state.activeHost.name + "」。请确认电脑已打开轻匣副屏插件，且处于同一 Wi-Fi 或已插好 USB 数据线。";
        priBtn.textContent = "重试连接";
      } else if (v === "error-identity") {
        $("err-nav-title").textContent = "安全校验拦截";
        iconBox.className = "focus-badge-icon is-warn";
        iconUse.setAttribute("href", "#i-shield");
        $("err-title").textContent = "电脑身份已变化";
        $("err-desc").textContent = "「" + state.activeHost.name + "」的主机指纹与此前记录不一致，已阻止自动连接。若刚重装电脑端插件，可清除已记住的电脑后重新确认。";
        fpBox.hidden = false;
        priBtn.textContent = "前往设置清除记录";
      }
    }

    // 设置页
    if (v === "settings") {
      $("device-name-input").value = state.deviceName;
      renderRememberedHosts();
    }

    document.querySelectorAll(".proto-state-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-state") === v);
    });
  }

  function setState(nextView, opts) {
    state.view = nextView;
    if (!isEmbed) {
      try { window.history.replaceState(null, "", "#" + state.view); } catch (e) {}
    }
    renderState();
    if (!opts || !opts.silent) {
      notifyParent("state-change");
    }
  }

  // 事件绑定
  $("ipad-theme-btn").addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = isDark ? "light" : "dark";
    safeSetStorage("qx-proto-theme", next);
    applyTheme(next);
    notifyParent("theme-change", { theme: next });
  });

  $("wb-bg-btn").addEventListener("click", () => showToast("壁纸切换为工作台原有功能"));

  document.querySelectorAll(".app-tile").forEach((tile) => {
    tile.addEventListener("click", () => {
      const name = tile.getAttribute("data-tool");
      if (name === "副屏") {
        if (state.view === "unsupported") {
          showAlert("无法使用副屏", "需要 iPadOS 17 或更高版本", [{ label: "好" }]);
        } else {
          setState("scan");
        }
      } else {
        showToast("「" + name + "」为 iostool 现有工具占位");
      }
    });
  });

  $("wb-search").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll(".app-tile").forEach((tile) => {
      const name = tile.getAttribute("data-tool").toLowerCase();
      tile.hidden = q ? name.indexOf(q) === -1 : false;
    });
  });

  $("scan-back-btn").addEventListener("click", () => setState("workbench"));
  $("scan-settings-btn").addEventListener("click", () => setState("settings"));
  $("scan-empty-toggle").addEventListener("click", () => {
    setState(state.view === "scan-empty" ? "scan" : "scan-empty");
  });
  $("rescan-btn").addEventListener("click", () => showToast("正在重新扫描局域网与 USB 电脑…"));
  $("empty-retry-btn").addEventListener("click", () => {
    setState("scan");
    showToast("已重新发现局域网电脑");
  });

  $("manual-ip-connect").addEventListener("click", () => {
    const val = $("manual-ip-input").value.trim();
    const ipReg = /^(\d{1,3}\.){3}\d{1,3}$/;
    if (!ipReg.test(val)) {
      $("manual-ip-error").hidden = false;
      return;
    }
    $("manual-ip-error").hidden = true;
    connectToHost({ id: "manual", name: "手动主机 " + val, link: "Wi-Fi", trusted: false, fp: "待首次确认", ip: val });
  });

  $("wait-cancel-top").addEventListener("click", () => setState("scan"));
  $("wait-cancel-btn").addEventListener("click", () => {
    setState("scan");
    notifyParent("cancelled-wait");
  });
  $("sim-pc-allow").addEventListener("click", () => {
    state.activeHost.trusted = true;
    setState("fullscreen");
  });
  $("sim-pc-deny").addEventListener("click", () => setState("error-denied"));

  // 全屏窗口层级与三指手势
  $("win-1").addEventListener("click", () => {
    $("win-1").classList.add("is-front");
    $("win-2").classList.remove("is-front");
    $("task-win-1").classList.add("is-active");
    $("task-win-2").classList.remove("is-active");
  });
  $("win-2").addEventListener("click", () => {
    $("win-2").classList.add("is-front");
    $("win-1").classList.remove("is-front");
    $("task-win-2").classList.add("is-active");
    $("task-win-1").classList.remove("is-active");
  });
  $("task-win-1").addEventListener("click", () => $("win-1").click());
  $("task-win-2").addEventListener("click", () => $("win-2").click());

  function toggleHud(force) {
    state.hudOpen = typeof force === "boolean" ? force : !state.hudOpen;
    if (!state.hudOpen) state.infoOpen = false;
    state.view = state.hudOpen ? "fullscreen-controls" : "fullscreen";
    renderHud();
    document.querySelectorAll(".proto-state-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-state") === state.view);
    });
    notifyParent("state-change");
  }

  $("gesture-grabber").addEventListener("click", () => toggleHud(true));
  $("hud-hide").addEventListener("click", () => toggleHud(false));

  $("fullscreen-stage").addEventListener("touchstart", (e) => {
    if (e.touches && e.touches.length === 3) {
      e.preventDefault();
      toggleHud();
    }
  }, { passive: false });

  $("hud-disconnect").addEventListener("click", () => {
    state.keyboardOpen = false;
    state.infoOpen = false;
    setState("scan");
    showToast("已断开副屏连接");
    notifyParent("disconnected-host");
  });
  $("hud-fps").addEventListener("click", () => {
    state.fps = state.fps === 60 ? 120 : 60;
    renderHud();
    showToast("已请求切换为 " + state.fps + "Hz");
  });
  $("hud-keyboard").addEventListener("click", () => {
    state.keyboardOpen = !state.keyboardOpen;
    renderHud();
  });
  $("kbd-close").addEventListener("click", () => {
    state.keyboardOpen = false;
    renderHud();
  });
  document.querySelectorAll(".kbd-key").forEach((keyBtn) => {
    keyBtn.addEventListener("click", () => {
      showToast("已发送按键: " + keyBtn.textContent);
    });
  });
  $("hud-info").addEventListener("click", () => {
    state.infoOpen = !state.infoOpen;
    renderHud();
  });

  // 错误页操作
  $("err-back-top").addEventListener("click", () => setState("scan"));
  $("err-secondary-btn").addEventListener("click", () => setState("scan"));
  $("err-primary-btn").addEventListener("click", () => {
    if (state.view === "error-identity") {
      setState("settings");
    } else {
      connectToHost(state.activeHost);
    }
  });

  // 设置页操作
  $("settings-back-btn").addEventListener("click", () => setState("scan"));
  $("device-name-input").addEventListener("input", (e) => {
    state.deviceName = e.target.value.trim() || "iPad";
  });
  $("clear-hosts-btn").addEventListener("click", () => {
    if (!state.rememberedHosts.length) {
      showToast("当前没有已记住的电脑");
      return;
    }
    showAlert(
      "清除已记住的电脑？",
      "清除后，下次连接电脑时需要重新在电脑上点击「允许」并验证身份指纹。",
      [
        { label: "取消" },
        {
          label: "清除",
          danger: true,
          onClick: () => {
            state.rememberedHosts = [];
            state.hosts.forEach((h) => { h.trusted = false; });
            renderRememberedHosts();
            showToast("已清除所有已记住的电脑");
          }
        }
      ]
    );
  });

  // 键盘快捷键支持（iPadOS 外接键盘）
  document.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    if (e.key === "Escape") {
      if (!$("ios-alert-backdrop").hidden) {
        hideAlert();
      } else if (state.view === "fullscreen" || state.view === "fullscreen-controls") {
        toggleHud();
      } else if (state.view === "settings") {
        setState("scan");
      } else if (state.view === "scan" || state.view === "scan-empty") {
        setState("workbench");
      }
    } else if ((e.altKey || e.metaKey) && e.key.toLowerCase() === "r" && (state.view === "scan" || state.view === "scan-empty")) {
      e.preventDefault();
      showToast("正在重新查找电脑…");
    } else if ((e.altKey || e.metaKey) && e.key === ",") {
      e.preventDefault();
      setState("settings");
    } else if ((e.key === " " || e.key === "3") && (state.view === "fullscreen" || state.view === "fullscreen-controls")) {
      e.preventDefault();
      toggleHud();
    }
  });

  // 独立状态切换面板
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
      setState(data.state, { silent: true });
    } else if (data.type === "pc-approved") {
      state.activeHost.trusted = true;
      setState("fullscreen", { silent: true });
      showToast("电脑已允许连接");
    } else if (data.type === "pc-denied") {
      setState("error-denied", { silent: true });
    } else if (data.type === "pc-disconnected") {
      if (state.view === "fullscreen" || state.view === "fullscreen-controls") {
        setState("scan", { silent: true });
        showToast("电脑端已断开副屏连接");
      }
    }
  });

  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (state.themeMode === "system") applyTheme("system");
    });
  }

  const savedTheme = safeGetStorage("qx-proto-theme");
  applyTheme(params.get("theme") || savedTheme || "system");

  const hashState = window.location.hash ? window.location.hash.slice(1) : "";
  const validStates = [
    "workbench", "unsupported", "scan", "scan-empty", "waiting",
    "fullscreen", "fullscreen-controls",
    "error-denied", "error-failed", "error-identity", "settings"
  ];
  if (validStates.includes(hashState)) {
    setState(hashState, { silent: true });
  } else {
    renderState();
  }
})();
