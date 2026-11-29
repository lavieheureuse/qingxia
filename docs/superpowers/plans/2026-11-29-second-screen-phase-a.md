# iPad 副屏 第一期 A（内核 + 轻匣插件）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在用户自己的 Windows 电脑上，通过轻匣插件下载内核、安装虚拟显示器驱动、运行推流程序，让原版 EternalMonitor TestFlight iPad 应用以扩展屏方式连接。

**Architecture:** 新建内核仓库（EternalMonitor v0.3.6 的分叉），只加三处小改动：数据目录可由环境变量指定、计划任务/防火墙改名、`--control-stdio` 模式（stdin/stdout JSON 行）；GitHub Actions 打包内核 zip 发布到 Release。轻匣插件 `second-screen-plugin` 下载并校验内核，用一次 UAC 运行驱动安装脚本，再以普通权限启动 host 并通过 stdio 管理它。协议在本期不改，所以原版 App 仍要六位配对码，插件临时显示它。

**Tech Stack:** Rust（上游 workspace：tokio、windows 0.58、ffmpeg-next 7、serde_json）、PowerShell 5.1 脚本、GitHub Actions（windows-2022）、轻匣插件（Electron preload CommonJS，零依赖，`node --test`）。

**Spec:** `docs/superpowers/specs/2026-11-29-ipad-second-screen-design.md`（本计划覆盖 §6.1 的 1、5、6、7 项，§6.2，§6.3，§6.5，§7 的"第一期 A"）。

## Global Constraints

- 上游基线：`sidebandstudio/EternalMonitor` tag `v0.3.6`，许可 MIT，保留原版权声明。
- 内核仓库：`lavieheureuse/qingxia-second-screen-core`（GitHub fork，**创建前需用户确认**），工作分支 `qingxia`，本地检出到 `D:\project\owner\qingxia-second-screen-core`。
- 内核 Release tag 格式 `qx-v<上游版本>-<序号>`，首个为 `qx-v0.3.6-1`；资产名 `qx-second-screen-core-<tag去掉qx-v>-win-x64.zip` 与 `SHA256SUMS.txt`。
- 插件 id `com.qingxia.second-screen`，目录 `D:\project\owner\utools\second-screen-plugin\`，功能关键词"副屏""iPad 副屏""扩展屏"，`pluginSetting: { single: true, height: 720, outKill: false }`。
- 插件数据只写 `utools.getPath('pluginData')/com.qingxia.second-screen/`：`core/current/`、`core/staging/`、`host-data/`、`config.json`、`logs/`。
- 弹 UAC 前后必须 `utools.setPluginBusy(true)` / `setPluginBusy(false)`（finally 中）。
- 插件零第三方依赖；仓库内不放二进制。
- 计划任务名前缀 `Qingxia SecondScreen VDD`（`… Enable` / `… Disable`）；防火墙规则名 `Qingxia SecondScreen Host UDP`。
- 本期 **不改** mDNS 服务名（`_eternaldisplay._udp`）、端口（默认 9876）与配对协议——原版 App 要能连。
- 默认值：60fps、HEVC 关、码率上限 50 Mbps（范围 4–50）、音频关。
- 进程只按记录的 PID + 进程名 + 启动时间核验后结束，绝不按名字批量结束。
- 界面文案中文；视觉以 `docs/prototypes/second-screen/pc.html` 原型为准。
- 本机无 Rust 工具链：内核的编译与测试只在 GitHub Actions 上跑。

## Review Focus

1. 内核下载中途断网或 SHA-256 不符 → 已有的 `core/current/` 原样可用，`core/staging/` 被清理，界面显示可重试错误。（Task 7 测试）
2. 插件进程消失或窗口关闭（未开后台运行）→ host 读到 stdin EOF 自行走完整退出流程（虚拟显示器关闭）；不留孤儿进程。（Task 4、Task 9 测试）
3. 用户在 UAC 上点"否"或驱动安装脚本中途失败 → 状态回到"需要安装驱动"，可重试；不会误判为已安装。（Task 8 测试）
4. 端口 9876 被占用（例如原版 EternalMonitor 正在运行）→ 界面明确提示"端口被占用，可能原版 EternalMonitor 正在运行"，而不是一直"启动中"。（Task 4、Task 10 测试）
5. host 运行中崩溃 → 插件显示"已停止"并提供"重新启动"，日志可打开；下次启动 host 时上游逻辑会先关掉残留的虚拟显示器。（Task 9、Task 10 测试）

---

### Task 1: 建立内核仓库与基线 CI

**Files:**
- Create（内核仓库）: `.github/workflows/qx-core.yml`
- Delete（内核仓库）: `.github/workflows/release.yml`、`nightly.yml`、`testflight.yml`、`beta-installer.yml`（依赖上游密钥，会在我们的仓库里失败）
- Create: `QINGXIA.md`（说明本分叉的目的、相对上游的改动清单、如何合并上游）

**Interfaces:**
- Produces: CI 工作流 `qx-core.yml`，job `build`，在 push 到 `qingxia` 与 PR 时运行；后续任务往里加步骤。

- [ ] **Step 1:** 向用户确认后执行 `gh repo fork sidebandstudio/EternalMonitor --fork-name qingxia-second-screen-core --clone=false`，再 `git clone` 到 `D:\project\owner\qingxia-second-screen-core`，`git checkout -b qingxia v0.3.6`，`git remote add upstream https://github.com/sidebandstudio/EternalMonitor.git`。
- [ ] **Step 2:** 写 `qx-core.yml`：`runs-on: windows-2022`；FFmpeg 7.1.1 shared SDK 的缓存与下载步骤**照抄**上游 `ci.yml` 中 Windows job 的对应步骤（`FFMPEG_DIR=C:\ffmpeg`、`LIBCLANG_PATH`）；工具链按 `rust-toolchain.toml`；运行 `cargo test -p eternal-wire -p eternal-host --locked` 与 `cargo build --release -p eternal-host --locked`。不设置 `ETERNAL_DIAGNOSTICS_ENDPOINT`。
- [ ] **Step 3:** 删除上面列出的四个上游工作流；保留上游 `ci.yml`（可选：只保留其 Windows job，若其他 job 需要密钥则一并删除）。
- [ ] **Step 4:** push `qingxia` 分支。Expected：`qx-core.yml` 绿色（基线证明上游代码在我们的 CI 上能编译、测试通过）。
- [ ] **Step 5:** Commit `ci: 青匣内核基线构建` 并 push。

### Task 2: 数据目录可由环境变量指定

**Files:**
- Modify: `host/src/settings.rs:272-284`（`app_data_dir`）
- Test: `host/src/settings.rs` 的 `#[cfg(test)]` 模块

**Interfaces:**
- Produces: 环境变量 `ETERNAL_APP_DATA_DIR`——非空时 `app_data_dir()` 直接返回该路径（不再拼 `EternalMonitor`）。插件在 Task 9 设置它。
- 纯函数 `fn app_data_dir_from(override_dir: Option<OsString>, appdata: Option<OsString>, home: Option<OsString>) -> Option<PathBuf>`，`app_data_dir()` 用 `std::env::var_os` 调它。

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn app_data_dir_prefers_override() {
    let got = app_data_dir_from(Some("D:\\pd\\host-data".into()), Some("C:\\Users\\u\\AppData\\Roaming".into()), None);
    assert_eq!(got, Some(PathBuf::from("D:\\pd\\host-data")));
}
#[test]
fn app_data_dir_ignores_empty_override() {
    let got = app_data_dir_from(Some("".into()), Some("C:\\R".into()), None);
    assert_eq!(got, Some(PathBuf::from("C:\\R").join("EternalMonitor")));
}
```

- [ ] **Step 2:** push，CI 预期编译失败（`app_data_dir_from` 未定义）。
- [ ] **Step 3:** 实现 `app_data_dir_from`，保持原有 `APPDATA` → `HOME/Library/Application Support` 回退逻辑。
- [ ] **Step 4:** push，CI 预期全部通过（上游 settings 相关测试不回归）。
- [ ] **Step 5:** Commit `feat(host): ETERNAL_APP_DATA_DIR 覆盖数据目录`。

### Task 3: 计划任务与防火墙改名，驱动安装/卸载脚本

**Files:**
- Modify: `host/src/vdd.rs:326-327`（`TASK_ENABLE` / `TASK_DISABLE` 改为 `Qingxia SecondScreen VDD Enable/Disable`）及同文件测试里的字面量
- Modify: `host/src/firewall.rs` 中上游规则名（若硬编码 `EternalMonitor Host UDP`，改为 `Qingxia SecondScreen Host UDP`）
- Create: `installer/qingxia/install-driver.ps1`、`installer/qingxia/uninstall-driver.ps1`
- Test: `host/src/vdd.rs` 现有测试；`scripts/test_qingxia_scripts.py`（静态检查）

**Interfaces:**
- Produces: `install-driver.ps1 -CoreDir <路径> -ResultFile <路径>`，必须以管理员运行；结束时向 `ResultFile` 写 UTF-8 JSON `{"ok":bool,"driverInstalled":bool,"tasksRegistered":bool,"firewall":bool,"error":string|null}`，退出码 0=成功、1=失败。
- Produces: `uninstall-driver.ps1 -CoreDir <路径> -ResultFile <路径>`，同样的结果文件格式（字段 `ok`、`error`）。
- 两脚本放进内核 zip 的 `scripts/`（Task 5）。

- [ ] **Step 1:** 改 `vdd.rs` 常量与测试字面量；push，CI 通过。
- [ ] **Step 2:** 写 `install-driver.ps1`，步骤与顺序照搬 `installer/EternalMonitor.iss` 的 `[Run]` 段 `#ifdef IncludeDriver` 部分：`display-guard.ps1 -Action save` → 驱动不存在时运行 `driver\vdd-setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART` 并按 `.iss` 中 `RecordVddOwnership` 的方式登记"由我们安装" → `vdd-driver-verify.ps1` → `vdd-tasks-setup.ps1 -TaskNamePrefix 'Qingxia SecondScreen VDD'` → 删除旧同名防火墙规则并添加 `Qingxia SecondScreen Host UDP`（program=`<CoreDir>\qx-host.exe`，protocol=UDP，profile=domain,private,public）→ `display-guard.ps1 -Action check`。任一步失败写 `ok:false` 与中文错误说明后退出 1。
- [ ] **Step 3:** 写 `uninstall-driver.ps1`：`vdd-tasks-remove.ps1`（传同一前缀，若该脚本不支持前缀参数则给它加 `-TaskNamePrefix` 参数，默认值保持上游）→ 删防火墙规则 → `vdd-driver-remove.ps1`（只移除登记为我们安装的驱动）。
- [ ] **Step 4: 写静态检查测试** `scripts/test_qingxia_scripts.py`（`unittest`）：断言两脚本都含 `param(` 且声明 `CoreDir`、`ResultFile`；`install-driver.ps1` 含字符串 `Qingxia SecondScreen VDD` 与 `Qingxia SecondScreen Host UDP`，且**不含** `EternalMonitor VDD`；脚本中每个调用的 `*.ps1` 文件在 `installer/scripts/` 下存在。在 `qx-core.yml` 加一步 `python -m unittest scripts/test_qingxia_scripts.py`。
- [ ] **Step 5:** push，CI 通过。Commit `feat: 青匣驱动安装/卸载脚本与任务改名`。

### Task 4: `--control-stdio` 控制模式

**Files:**
- Create: `host/src/control_stdio.rs`（协议解析/编码为纯函数 + 读写线程）
- Modify: `host/src/lib.rs`（`pub mod control_stdio;`）
- Modify: `host/src/main.rs`（模式判定、stdout 日志改走 stderr、无界面循环接入）
- Test: `host/src/control_stdio.rs` 的 `#[cfg(test)]` 模块

**Interfaces:**
- Consumes: `SharedControl`（`client_connected()`、`target_fps`、`hevc_enabled`、`effective_fps()`、`pairing`）、`GuiControl::request_restart_if_on()`、`stats::PIPELINE_STATS`（`capture_resolution`、`encode_fps`、`bandwidth_mbps`、`target_addr`、`usb_link_state`、`usb_service_reachable`、`apple_devices_installed`、`codec_name`、`gpu_name`、`using_software_fallback`）、`settings::SettingsFile`（`load`/`save`）。
- Produces（stdin，每行一个 JSON）：
  - `{"type":"set-config","fps":60|120,"hevc":bool,"maxBitrateMbps":4..=50}`
  - `{"type":"disconnect"}`
  - `{"type":"shutdown"}`
- Produces（stdout，每行一个 JSON，stdout 只输出协议，日志全部走 stderr）：
  - `{"type":"ready","version":"0.3.6","gpu":string,"encoder":string,"port":u16}`
  - `{"type":"pairing","code":"123456"}`（启动时与每次换码时）
  - `{"type":"status","connected":bool,"peer":string|null,"link":"wifi"|"usb"|null,"width":u32,"height":u32,"fps":f64,"bitrateMbps":f64,"softwareEncoder":bool,"usbAvailable":bool,"appleDevicesInstalled":bool}`（每秒一次）
  - `{"type":"error","code":"PORT_IN_USE"|"FFMPEG_INIT"|"FATAL","message":string}`
- 纯函数：`pub fn parse_command(line: &str) -> Result<Command, String>`；`pub fn encode_event(event: &Event) -> String`（无换行）；`pub enum Command { SetConfig { fps: u32, hevc: bool, max_bitrate_mbps: u32 }, Disconnect, Shutdown }`；`pub enum Event { Ready{..}, Pairing{code: u32}, Status{..}, Error{code: &'static str, message: String} }`。

- [ ] **Step 1: 写失败测试**

```rust
#[test] fn parses_set_config() {
    assert_eq!(parse_command(r#"{"type":"set-config","fps":120,"hevc":true,"maxBitrateMbps":30}"#),
        Ok(Command::SetConfig { fps: 120, hevc: true, max_bitrate_mbps: 30 }));
}
#[test] fn rejects_out_of_range() {
    assert!(parse_command(r#"{"type":"set-config","fps":90,"hevc":false,"maxBitrateMbps":30}"#).is_err());
    assert!(parse_command(r#"{"type":"set-config","fps":60,"hevc":false,"maxBitrateMbps":51}"#).is_err());
}
#[test] fn parses_shutdown_and_rejects_garbage() {
    assert_eq!(parse_command(r#"{"type":"shutdown"}"#), Ok(Command::Shutdown));
    assert!(parse_command("not json").is_err());
}
#[test] fn pairing_code_is_zero_padded() {
    assert_eq!(encode_event(&Event::Pairing { code: 42 }), r#"{"type":"pairing","code":"000042"}"#);
}
#[test] fn encoded_events_are_single_line() {
    let line = encode_event(&Event::Error { code: "FATAL", message: "a\nb".into() });
    assert!(!line.contains('\n'));
}
```

- [ ] **Step 2:** push，CI 预期编译失败。
- [ ] **Step 3:** 实现 `parse_command` / `encode_event`（serde_json，`#[serde(tag="type", rename_all="kebab-case")]`，字段 camelCase）。
- [ ] **Step 4:** push，单元测试通过。
- [ ] **Step 5:** 接入 `main.rs`：参数中有 `--control-stdio` 时视同 `ETERNAL_HEADLESS=1`，并把 `shared.audio_enabled` 固定为 `false`（本期不传声音），但**不调用** `console::ensure_console()` 和控制台 Ctrl 处理；tracing 的 stdout 层改写到 stderr。启动一个读线程：逐行 `parse_command`，`SetConfig` → 写 `SettingsFile`（帧率、HEVC、码率上限）并更新 `shared` 对应原子量，下次连接生效；`Disconnect` → `GuiControl::request_restart_if_on()`；`Shutdown` 或 **stdin EOF** → 置 `SHUTDOWN_REQUESTED`，走现有退出流程。写线程：启动后发 `ready` 与 `pairing`，此后每秒发 `status`；换码时发 `pairing`（在 `Pairing::rotate_code` 处通过回调或轮询 `code()` 变化实现，取改动更小的一种）。监听端口绑定失败时发 `error` `PORT_IN_USE` 后退出码 2；FFmpeg 初始化失败发 `FFMPEG_INIT`。
- [ ] **Step 6:** 在 `qx-core.yml` 加一个冒烟步骤：release 构建后运行 `echo {"type":"shutdown"} | target\release\eternal-host.exe --control-stdio`（设置 `ETERNAL_APP_DATA_DIR` 为临时目录），断言 stdout 第一行能解析为 `type=ready` 的 JSON、进程 30 秒内以 0 退出。runner 无 GPU 时允许软件编码。
- [ ] **Step 7:** push，CI 通过。Commit `feat(host): --control-stdio 控制模式`。

### Task 5: 打包与发布内核

**Files:**
- Create: `scripts/qingxia/package-core.ps1`
- Create: `installer/qingxia/LICENSES/`（`EternalMonitor-MIT.txt` 复制自根 `LICENSE`；`Virtual-Display-Driver-MIT.txt`；`FFmpeg-GPL.txt` 说明所用为 GyanD 7.1.1 full_build-shared（含 libx264，按 GPL 分发）并附源码地址）
- Modify: `.github/workflows/qx-core.yml`（新增 `release` job，tag `qx-v*` 触发）

**Interfaces:**
- Produces: zip 内结构（插件 Task 7 依赖）：

```
qx-host.exe            ← eternal-host.exe 改名
*.dll                  ← C:\ffmpeg\bin 下全部 DLL
driver\vdd-setup-x64.exe
scripts\install-driver.ps1, uninstall-driver.ps1, vdd-*.ps1, display-guard.ps1
LICENSES\*
manifest.json          ← {"coreVersion":"0.3.6-1","upstream":"v0.3.6","files":{"<相对路径>":"<sha256>"}}
```

- Produces: Release 资产 `qx-second-screen-core-0.3.6-1-win-x64.zip` 与 `SHA256SUMS.txt`（格式 `<sha256>  <文件名>`，每行一个）。

- [ ] **Step 1:** 写 `package-core.ps1 -OutDir -Version`：组装上述结构；VDD 安装件按上游 `release.yml` 的 `VDD_RELEASE_TAG=25.5.2`、`VDD_ASSET`、`VDD_SHA256=ca10b85b…846e` 下载并校验，不符即失败；生成 `manifest.json` 与 `SHA256SUMS.txt`。
- [ ] **Step 2:** `qx-core.yml` 的 `release` job：tag `qx-v*` 时 build → package → `gh release create <tag> <zip> SHA256SUMS.txt --notes-file QINGXIA.md`；`workflow_dispatch` 时只上传 artifact 不发布。
- [ ] **Step 3:** 手动触发 `workflow_dispatch`，下载 artifact，本地解压确认结构与 `manifest.json` 中的哈希一致。
- [ ] **Step 4:** Commit `ci: 内核打包与发布`，打 tag `qx-v0.3.6-1` 并 push（**发布前向用户确认**）。Expected：Release 页出现两个资产。

### Task 6: 插件骨架与通用模块

**Files:**
- Create: `second-screen-plugin/plugin.json`、`package.json`（`"test": "node --test tests/*.test.cjs"`, `"check": "node scripts/check.cjs"`）、`logo.png`
- Create: `second-screen-plugin/core/config.cjs`、`core/node-fetch.cjs`、`core/win-ps.cjs`（从 `tailscale-plugin/core/` 复制后去掉 Tailscale 专用部分）
- Create: `second-screen-plugin/scripts/check.cjs`（改自 `tailscale-plugin/scripts/check.cjs`）
- Test: `second-screen-plugin/tests/config.test.cjs`

**Interfaces:**
- Produces: `createStore({ dataDir }) -> { load(): Config, save(patch: Partial<Config>): Config }`，`Config = { fps: 60|120, hevc: boolean, maxBitrateMbps: number(4..50), coreVersion: string|null }`，默认 `{ fps: 60, hevc: false, maxBitrateMbps: 50, coreVersion: null }`，原子写 `config.json`，损坏文件回退默认值。
- Produces: `nodeFetch`、`winPs.run(script: string, opts) -> Promise<{code, stdout, stderr}>`（沿用 Tailscale 插件签名）。

- [ ] **Step 1: 写失败测试**：`load` 在无文件时返回默认值；`save({fps:120})` 后 `load().fps === 120` 且其他字段为默认；`save({maxBitrateMbps: 80})` 抛错（超范围）；写入损坏 JSON 后 `load()` 返回默认值。
- [ ] **Step 2:** `npm test` 预期失败。
- [ ] **Step 3:** 实现 `config.cjs`。
- [ ] **Step 4:** `npm test` 通过；`npm run check` 通过。
- [ ] **Step 5:** Commit `feat(second-screen): 插件骨架与配置存储`。

### Task 7: 内核下载、校验与替换

**Files:**
- Create: `second-screen-plugin/core/kernel.cjs`
- Test: `second-screen-plugin/tests/kernel.test.cjs`

**Interfaces:**
- Consumes: `nodeFetch`、`winPs`（解压用 `Expand-Archive`）、`createStore`。
- Produces:
  - `parseSha256Sums(text: string) -> Map<filename, sha256>`
  - `pickAsset(release: {assets:[{name, browser_download_url}]}) -> { zip, sums } | null`（匹配 `/^qx-second-screen-core-.+-win-x64\.zip$/`）
  - `async installFromRelease({ dataDir, fetchImpl, ps, onProgress(pct) }) -> { coreVersion }`：查询 `https://api.github.com/repos/lavieheureuse/qingxia-second-screen-core/releases/latest` → 下载 zip 与 sums 到 `core/staging/` → 校验 → 解压到 `core/staging/extract/` → 按 `manifest.json` 校验每个文件 → 调用方确认 host 已停止后 `swapStaging(dataDir)`。
  - `async installFromZip({ dataDir, zipPath, ps }) -> { coreVersion }`（跳过 sums，仍按 `manifest.json` 校验）
  - `swapStaging(dataDir)`：`core/current` 改名 `core/previous` → `core/staging/extract` 改名 `core/current` → 删除 `core/previous` 与 `core/staging`；中途失败时把 `previous` 还原。
  - `inspectCurrent(dataDir) -> { ok: boolean, coreVersion?: string, missing?: string[] }`（检查 `qx-host.exe`、`scripts/install-driver.ps1`、`manifest.json`）
  - 错误码：`NETWORK`、`NO_ASSET`、`SHA256_MISMATCH`、`MANIFEST_MISMATCH`、`EXTRACT_FAILED`。

- [ ] **Step 1: 写失败测试**（用临时目录与注入的 fake fetch / fake ps）：
  - `parseSha256Sums` 解析两行并忽略空行；
  - `pickAsset` 找到 zip 与 `SHA256SUMS.txt`，无匹配返回 `null`；
  - SHA 不符时 `installFromRelease` 以 `SHA256_MISMATCH` 拒绝，且已存在的 `core/current/qx-host.exe` 内容不变、`core/staging` 不存在（Review Focus 1）；
  - fetch 中途抛错时同上，错误码 `NETWORK`；
  - `swapStaging` 成功后 `current` 为新内容、`previous` 不存在；模拟第二次改名失败时 `current` 还原为旧内容。
- [ ] **Step 2:** 预期失败。
- [ ] **Step 3:** 实现 `kernel.cjs`。下载请求带 `User-Agent: qingxia-second-screen-plugin/<版本>`，不带任何用户信息。
- [ ] **Step 4:** 测试通过。
- [ ] **Step 5:** Commit `feat(second-screen): 内核下载校验与原子替换`。

### Task 8: 驱动检测、安装与卸载

**Files:**
- Create: `second-screen-plugin/core/driver.cjs`
- Test: `second-screen-plugin/tests/driver.test.cjs`

**Interfaces:**
- Consumes: `winPs`、`host`（轻匣 `utools` 对象，用 `setPluginBusy`）、`kernel.inspectCurrent`。
- Produces:
  - `async detect({ ps }) -> { installed: boolean, tasks: boolean, driver: boolean }`：`tasks` = `schtasks /Query /TN "Qingxia SecondScreen VDD Enable"` 与 `… Disable` 均退出码 0；`driver` = 内核 `scripts/vdd-driver-verify.ps1` 退出码 0；`installed = tasks && driver`。
  - `async install({ dataDir, ps, host }) -> { ok: true } | throws`：`host.setPluginBusy(true)` → `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "<core/current>\scripts\install-driver.ps1" -CoreDir "<core/current>" -ResultFile "<dataDir>\logs\driver-result.json"'` → finally `setPluginBusy(false)` → 读取结果文件。错误码：`UAC_CANCELLED`（Start-Process 报 1223 / "canceled by the user"）、`DRIVER_FAILED`（结果 `ok:false`，message 取结果 `error`）、`NO_RESULT`（没有结果文件）。
  - `async uninstall({ dataDir, ps, host })`：同上，运行 `uninstall-driver.ps1`。

- [ ] **Step 1: 写失败测试**（fake ps 按脚本内容返回不同结果，fake host 记录 setPluginBusy 调用）：
  - UAC 取消时抛 `UAC_CANCELLED`，且 `setPluginBusy` 调用序列为 `[true, false]`（Review Focus 3）；
  - 结果文件 `{"ok":false,"error":"驱动校验失败"}` 时抛 `DRIVER_FAILED`，message 含"驱动校验失败"；
  - 无结果文件时抛 `NO_RESULT`；
  - `detect` 在只有任务、驱动校验失败时返回 `installed:false`。
- [ ] **Step 2:** 预期失败。
- [ ] **Step 3:** 实现 `driver.cjs`。
- [ ] **Step 4:** 测试通过。
- [ ] **Step 5:** Commit `feat(second-screen): 驱动检测与一次性管理员安装`。

### Task 9: host 进程管理

**Files:**
- Create: `second-screen-plugin/core/host.cjs`
- Create: `second-screen-plugin/tests/fixtures/fake-host.cjs`（按命令行参数模拟：正常发 ready/pairing/status、发 PORT_IN_USE 后退出码 2、启动后崩溃）
- Test: `second-screen-plugin/tests/host.test.cjs`

**Interfaces:**
- Consumes: Task 4 的 stdio 协议；`winPs`（读取进程启动时间用于身份核验，方式同 `tailscale-plugin/core/daemon.cjs`）。
- Produces:
  - `createLineParser(onObject: (obj) => void) -> (chunk: Buffer|string) => void`：跨 chunk 拼行，忽略空行与非 JSON 行（非 JSON 行转为 `{type:'log', line}`）。
  - `createHostManager({ dataDir, exePath?, args?, spawnImpl? }) -> EventEmitter & { start(): Promise<void>, stop(): Promise<void>, send(cmd: object): void, state: 'stopped'|'starting'|'running' }`。默认 `exePath = <dataDir>/core/current/qx-host.exe`、`args = ['--control-stdio']`；`spawn` 选项 `{ windowsHide: true, stdio: ['pipe','pipe','pipe'], env: { ...process.env, ETERNAL_APP_DATA_DIR: <dataDir>/host-data } }`；stderr 追加写 `<dataDir>/logs/host.log`（超过 5 MB 时轮转一份）。
  - 事件：`ready`、`pairing`、`status`、`error`（host 的 error 事件）、`exit`（`{ code, signal, expected: boolean }`）。
  - `stop()`：发送 `{"type":"shutdown"}`，5 秒内未退出则按记录的 PID + 启动时间核验后结束进程；记录写 `<dataDir>/host.pid.json`。启动时若记录存在且身份核验仍匹配（上次插件异常退出留下的 host），先结束它。

- [ ] **Step 1: 写失败测试**（`exePath = process.execPath`，`args = [fake-host.cjs, mode]`）：
  - `createLineParser` 把 `'{"a":1}\n{"b"'` + `':2}\n'` 拆成两个对象；
  - 正常模式：`start()` 后依次收到 `ready`、`pairing`（code `"123456"`），`stop()` 后收到 `exit` 且 `expected:true`；
  - stdin 关闭即退出：调用 `child.stdin.end()` 后 fake-host 退出（验证 fake 遵守协议，供 Review Focus 2 的真实 host 行为对照）；
  - PORT_IN_USE 模式：收到 `error` 事件 `code:'PORT_IN_USE'` 与 `exit` `expected:false`（Review Focus 4）；
  - 崩溃模式：收到 `exit` `expected:false`，`state === 'stopped'`（Review Focus 5）。
- [ ] **Step 2:** 预期失败。
- [ ] **Step 3:** 实现 `host.cjs`。
- [ ] **Step 4:** 测试通过。
- [ ] **Step 5:** Commit `feat(second-screen): host 进程管理与 stdio 解析`。

### Task 10: 服务层（状态机）与 preload

**Files:**
- Create: `second-screen-plugin/core/service.cjs`
- Create: `second-screen-plugin/preload.js`
- Test: `second-screen-plugin/tests/service.test.cjs`

**Interfaces:**
- Consumes: Task 6–9 的全部接口。
- Produces: `createService({ dataDir, host, kernel, driver, hostManager, store }) -> { bootstrap(), getState(), downloadKernel(), importKernelZip(), installDriver(), uninstallDriver(), startHost(), stopHost(), disconnect(), saveConfig(patch), checkKernelUpdate(), openLogDir(), onState(cb) -> unsubscribe, shutdown(), resumeAfterCancelledExit() }`。
- `State = { phase: 'needs-kernel'|'downloading'|'needs-driver'|'installing-driver'|'starting'|'waiting'|'connected'|'stopped'|'error', progress?: number, pairingCode?: string, status?: <Task 4 status 字段>, config: Config, coreVersion?: string, error?: { code: string, message: string }, usbHint: boolean }`。
- `usbHint = status ? !status.appleDevicesInstalled : false`。
- 错误文案（精确）：`PORT_IN_USE` → `端口被占用，可能原版 EternalMonitor 正在运行，请先退出它`；`UAC_CANCELLED` → `已取消管理员授权，需要授权才能安装虚拟显示器驱动`；`SHA256_MISMATCH` → `内核文件校验失败，请重试下载`；host 意外退出 → `副屏服务已停止`。
- `preload.js` 结构照 `tailscale-plugin/preload.js`：数据目录 `com.qingxia.second-screen`，白名单方法即上面列出的方法，暴露为 `window.secondScreen`；`onPluginExit` → `service.shutdown()`（停止 host）。

- [ ] **Step 1: 写失败测试**（全部依赖用 fake）：
  - 无内核 → `bootstrap()` 后 `phase === 'needs-kernel'`；
  - 有内核、驱动未装 → `needs-driver`；`installDriver()` 遇 `UAC_CANCELLED` → 仍为 `needs-driver` 且 `error.message` 等于上面的精确文案；
  - 全部就绪 → `bootstrap()` 自动 `startHost()`，收到 `pairing` 后 `pairingCode === '123456'`、`phase === 'waiting'`，收到 `status{connected:true}` 后 `phase === 'connected'`；
  - hostManager 发 `error PORT_IN_USE` + `exit` → `phase === 'error'`，文案精确匹配（Review Focus 4）；
  - 意外 `exit` → `phase === 'stopped'`（Review Focus 5）；
  - `saveConfig({fps:120})` 写入 store 并向 host `send({type:'set-config',fps:120,hevc:false,maxBitrateMbps:50})`；
  - `downloadKernel()` 时 host 运行中 → 先下载到 staging，`stopHost()` 后再 `swapStaging`，然后重新 `startHost()`。
- [ ] **Step 2:** 预期失败。
- [ ] **Step 3:** 实现 `service.cjs` 与 `preload.js`。
- [ ] **Step 4:** 测试通过；`npm run check` 通过。
- [ ] **Step 5:** Commit `feat(second-screen): 服务状态机与预加载桥`。

### Task 11: 插件界面

**Files:**
- Create: `second-screen-plugin/index.html`、`app.js`、`styles.css`
- Create: `second-screen-plugin/README.md`
- Modify: `utools/README.md`（插件表新增一行：`| iPad 副屏 | [\`second-screen-plugin/\`](second-screen-plugin/) | 把 iPad 变成 Windows 扩展屏 |`）

**Interfaces:**
- Consumes: `window.secondScreen`（Task 10）。

- [ ] **Step 1:** 从 `docs/prototypes/second-screen/pc.html` / `pc.css` 移植这些状态的结构与样式（去掉原型的状态切换面板和假数据）：首次引导三步（下载中进度、下载失败重试、"选择本地压缩包"、安装驱动说明与按钮）、等待连接（含 USB 可用/不可用提示）、已连接（设备、链路、分辨率、帧率、码率、断开）、设置（60/120、HEVC、码率滑块 4–50、200% 缩放提示）、维护（检查内核更新、卸载驱动、打开日志目录）、后台运行提示条、错误条。**新增**本期临时的"配对码"卡片：大字显示 `pairingCode`，副文案 `在 iPad 上打开 EternalMonitor，输入此配对码`。原型中的"连接请求""置顶对话框""已信任设备"本期不移植（属第一期 C）。
- [ ] **Step 2:** `app.js` 订阅 `onState`，按 `phase` 切换视图；所有按钮调用对应 bridge 方法，调用中禁用按钮，失败时显示 `error.message`。
- [ ] **Step 3:** `README.md`：功能、首次使用三步、USB 需要 Apple Devices、端口被占用的处理、数据目录、已知局限（本期需配对码、无加密，仅在可信网络使用）、第三方许可说明。
- [ ] **Step 4:** `npm run check` 通过；在轻匣中导入 `second-screen-plugin/plugin.json`，确认首次打开显示"下载内核"一步。
- [ ] **Step 5:** Commit `feat(second-screen): 插件界面`。

### Task 12: 实机验收（用户电脑 + 原版 TestFlight App）

**Files:**
- Create: `second-screen-plugin/docs/acceptance-phase-a.md`（记录结果）

- [ ] **Step 1:** 在轻匣中打开插件：下载内核成功；安装驱动只弹一次 UAC 与一次"安装设备软件"确认；之后状态为"等待连接"并显示配对码。
- [ ] **Step 2:** iPad 安装原版 EternalMonitor TestFlight，同一 5GHz Wi-Fi 下发现电脑、输入配对码、选择扩展模式。验收：Windows 显示设置中出现与 iPad 原生分辨率一致的新显示器，且与 MuMu、向日葵虚拟显示驱动共存时新显示器正常；能把窗口拖过去并触控点击、拖动、双指滚动、外接键盘输入。
- [ ] **Step 3:** 记录 10 分钟数据：Wi-Fi 与 USB（电脑已装 Apple Devices）各一次的平均帧率（目标 ≥ 57 @60）、丢帧、编码器名（必须是 NVENC，`softwareEncoder:false`）。
- [ ] **Step 4:** 关闭插件窗口（未开后台运行）→ 虚拟显示器消失、`qx-host.exe` 不在进程列表（Review Focus 2）；开后台运行后关闭窗口 → 仍可连接。重新打开插件不再弹 UAC。
- [ ] **Step 5:** host 运行期间开启 Windows 防火墙出站日志或用 `Get-NetTCPConnection -OwningProcess`/`Get-NetUDPEndpoint` 抽查：除局域网与 `127.0.0.1:27015` 外无外连。
- [ ] **Step 6:** 把结果写入 `acceptance-phase-a.md`，Commit `docs(second-screen): 第一期 A 验收记录`。
