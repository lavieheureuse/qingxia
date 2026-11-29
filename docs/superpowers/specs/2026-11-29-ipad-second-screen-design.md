# iPad 副屏（轻匣插件 + iostool 子功能）设计

日期：2026-11-29
状态：待用户审阅

## 1. 目的

用户想把 iPad 当成 Windows 电脑的扩展屏：把一些窗口拖到 iPad 上查看和编辑。参考对象是开源项目 [EternalMonitor](https://github.com/sidebandstudio/EternalMonitor)（MIT，Rust 主机端 + Swift iPad 端），要求：

- 电脑端是**轻匣插件**，用户在轻匣里装插件即可，不另装其他软件。
- iPad 端是 **iostool 的一个子功能**，更新 iostool 即可使用，不另装 App。
- 局域网内的体验（分辨率、帧率、延迟）与原版 EternalMonitor 相当。

## 2. 目标 / 非目标 / 反目标

**第一期目标**

- 扩展屏模式：电脑上出现一块与 iPad 原生分辨率一致的新显示器。
- 连接方式：Wi-Fi（局域网）与 USB 数据线。
- iPad 打开副屏工具即自动扫描局域网电脑，**点一下连接**；不输入配对码。
- 首次连接某台 iPad 时电脑上弹窗"允许 xxx 连接？"，允许后记住该设备，以后直接连上。插件中可查看并移除已信任设备。
- 传输加密（替换原版的明文传输）。
- 触控（点击、拖动、双指滚动、长按右键）、外接键盘。
- 默认 60fps、原生分辨率、H.264；可选 120fps、可选"偏好 HEVC"。
- 删除原版的自动诊断上传。

**非目标（第一期不做，代码保留不删）**

- Apple Pencil 压感专项调校（原版能力保留、不专门测试）。
- 电脑声音传到 iPad（默认关闭）。
- iPhone 端（iPhone 上不显示该工具）。
- 经 Tailscale / FRP 的跨网连接。
- 多台 iPad 同时连接。

**反目标（即使能跑也算失败）**

- 同一局域网的陌生设备无需电脑端确认即可看到屏幕。
- 用户需要去别处下载安装原版 EternalMonitor 或其他软件（USB 模式依赖的 Apple Devices 除外，见 §6.5）。
- 每次连接都弹 UAC。
- 插件关闭/退出后虚拟显示器残留，导致窗口"消失"在不存在的屏幕上。

## 3. 约束

- **轻匣插件**：Electron 宿主，`preload.js` 为 CommonJS，可用 Node `child_process`；原生二进制须随插件提供或由插件自行下载；仓库内不放大体积二进制（GitHub 导入限制）。数据只能写在 `utools.getPath('pluginData')/com.qingxia.second-screen/`。弹出 UAC 等系统对话框前后必须 `utools.setPluginBusy(true/false)`。宿主**没有"唤起插件窗口"的 API**，插件窗口隐藏时无法主动弹到前台。可参照 `tailscale-plugin/`（内核下载 + SHA-256 校验 + 进程身份核验 + 退出清理）。
- **iostool**：Flutter，iOS 部署目标 15.0，`TARGETED_DEVICE_FAMILY = 1,2`；已有原生 Swift + `MethodChannel('iostool/xxx')` 的先例；工具在 `lib/ui/workbench.dart` 的 `ToolDefinition` 列表与路由 switch 中注册。原版客户端要求 iPadOS 17+。构建走 Codemagic，真机验收需 TestFlight / Mac。
- **iostool 的 `AGENTS.md`** 规定 `lib/ui/workbench.dart`、`ios/`、`pubspec.yaml` 等是公共协调区域，修改前须按其流程由总控指定写入者。实现 iostool 部分时必须遵守。
- **许可**：EternalMonitor 与 Virtual-Display-Driver 均为 MIT，须保留版权与许可声明。FFmpeg 为 LGPL；若构建包含 libx264 则推流内核整体按 GPL 分发——内核作为独立下载包，不影响插件和 iostool 的许可，但需随内核附带许可文本与源码获取方式。iOS 端用 VideoToolbox + libopus（BSD），无 GPL 问题。

## 4. 方案比较

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A. 基于 EternalMonitor 分叉（已选）** | 分叉其 Rust 主机端与 Swift 客户端，主机端做成插件下载的内核，客户端嵌入 iostool | 效果与原版一致、工作量最小；代价是要手动跟进上游更新 |
| B. 复用 iostool 已有 RustDesk + RustDesk 虚拟显示器 | iOS 端几乎现成 | 远控产品，局域网延迟/流畅度不如专用副屏；PC 端需完整 RustDesk，难以塞进轻匣插件 |
| C. Sunshine + Moonlight + 虚拟显示器 | 游戏串流方案 | 性能最好但 GPL，嵌入 iostool 会传染；触控与手写弱 |
| D. 从零自研 | 自写驱动集成、采集、编码、协议、客户端 | 工作量数倍于 A，效果大概率不如 A |

用户选择 **A**，内核分发选 **"首次打开插件时从自己的 GitHub Release 下载"**（与 Tailscale 插件相同）。

## 5. 总体结构

```
┌──────────── Windows ────────────┐            ┌──────── iPad (iostool) ────────┐
│ 轻匣                              │            │ Flutter: 副屏工具页（扫描列表）   │
│  └ 副屏插件 (second-screen-plugin)│            │   │ MethodChannel/EventChannel │
│      UI: 状态/设置/信任设备        │            │   ▼                            │
│      preload: 下载内核/装驱动/     │  stdio     │ 原生 Swift: 发现、连接、        │
│               管理 host 进程 ─────┼──JSON──┐   │   全屏 UIViewController         │
│                                   │        ▼   │   (VideoToolbox + Metal +       │
│ plugin-data/…/core/               │  qx-host.exe ◀── UDP(加密) / USB 隧道 ──▶ 输入)│
│   qx-host.exe + FFmpeg DLL         │  (Rust, 分叉自 EternalMonitor)               │
│ 虚拟显示器驱动 (VDD) + 2 个计划任务 │                                              │
└───────────────────────────────────┘            └────────────────────────────────┘
```

三处代码：

1. **内核仓库**（新建 GitHub 仓库，暂名 `qingxia-second-screen-core`）：EternalMonitor 的分叉，锁定上游 tag `v0.3.6` 起步。产出：Windows 内核压缩包（host + FFmpeg + VDD 安装件 + 驱动安装脚本 + 许可文件）与 `SHA256SUMS.txt`，由 GitHub Actions 发布到 Release。协议共享库与 Swift 客户端源码也在此仓库维护，iostool 拷贝固定版本。
2. **轻匣插件** `utools/second-screen-plugin/`，id `com.qingxia.second-screen`。
3. **iostool**：原生 Swift 模块 `ios/Runner/SecondScreen/`（来自内核仓库的客户端源码），Flutter 页面 `lib/ui/second_screen/`，工作台注册 `ToolDefinition('second_screen', '副屏', …)`。

## 6. 各部分设计

### 6.1 内核（分叉的改动）

在上游基础上只做以下改动，其余保持原样以便合并上游：

1. **删除诊断上传**：主机端与客户端的自动诊断上报代码及开关全部移除（不是默认关闭）。
2. **服务名与端口改名**：mDNS 服务 `_eternaldisplay._udp` → `_qxscreen._udp`，避免与原版共存时互相发现。端口沿用上游默认值（具体值由实现者查上游代码确认）。
3. **用"首次确认 + 记住设备"取代六位配对码**（§6.4）。
4. **传输加密**（§6.4）。
5. **控制接口**：新增 `--control-stdio` 模式，主机端通过 stdin/stdout 的 JSON 行与插件通信（§6.2）。该模式建立在上游已有的无界面运行路径（`ETERNAL_HEADLESS`）上：不启动 egui 窗口，而上游的更新器只由窗口启动，所以也不会检查或安装上游版本；诊断上传的地址是构建时从密钥注入的，我们的 CI 不注入，上传功能因此处于"本构建无上传地址"状态。（设计方决定，读上游 v0.3.6 代码后由"编译排除"改为此方式：效果相同，改动更少，合并上游更容易。验收时用抓包或防火墙日志确认 host 运行期间没有外连。）
6. **默认值**：扩展模式、60fps、码率上限提高到 50 Mbps（上游阶梯 4–50 Mbps 保留）、HEVC 关闭、音频关闭。
7. **构建**：GitHub Actions（Windows runner）构建 host、打包 FFmpeg 7.1 DLL、按上游方式固定 VDD 安装件版本与 SHA-256，输出 `qx-second-screen-core-<版本>-win-x64.zip`。

协议改动必须同时改 Rust 与 Swift 两端，并更新上游已有的"golden vector"跨语言测试。

### 6.2 轻匣插件

**目录**（参照 `tailscale-plugin/`）：`plugin.json`、`index.html`、`app.js`、`styles.css`、`preload.js`、`core/*.cjs`、`tests/`、`README.md`。

`plugin.json`：`pluginSetting.single = true`，`outKill = false`；功能关键词"副屏""iPad 副屏""扩展屏"。

**数据目录** `plugin-data/com.qingxia.second-screen/`：

- `core/current/`：解压后的内核（固定路径，防火墙规则按程序路径登记，路径不随版本变）；更新时先解压到 `core/staging/`，校验通过、host 停止后再替换
- `host-data/`：host 自己的设置与日志（通过环境变量 `ETERNAL_APP_DATA_DIR` 指定，避免和原版 EternalMonitor 的 `%APPDATA%\EternalMonitor` 混用）
- `config.json`：帧率、HEVC、码率上限、当前内核版本
- `trusted-devices.json`：已信任设备（名称、公钥、首次允许时间、最近连接时间）
- `host-identity.key`：主机端长期私钥（文件 ACL 限当前用户）
- `logs/`：主机端日志（滚动，不上传）

**首次使用流程**（界面上是一个三步引导）：

1. **下载内核**：从内核仓库 Release 下载 zip 与 `SHA256SUMS.txt`，校验通过后解压到 `core/<版本>/`。失败可重试；也允许"选择本地内核压缩包"。
2. **安装虚拟显示器驱动**：`setPluginBusy(true)` → 以管理员身份运行内核包里的安装脚本（安装 VDD、注册"启用/停用"两个 SYSTEM 计划任务并给 Users 读取执行权限、添加 UDP 防火墙规则）→ `setPluginBusy(false)`。用户取消 UAC 时回到可重试状态。已安装则跳过（通过查询驱动与计划任务判断）。
3. **启动**：以当前用户（非管理员）启动 `qx-host.exe --control-stdio`，记录 PID + 进程名 + 启动时间，退出时按身份核验后结束，绝不按进程名批量结束。

**主界面**：

- 状态卡：未运行 / 等待连接 / 已连接（设备名、分辨率、帧率、连接方式 Wi-Fi/USB、码率）。"断开"按钮。
- 设置：帧率 60 / 120、偏好 HEVC、码率上限。修改后对下次连接生效。
- 已信任设备列表：可移除；移除后该设备下次连接需重新允许。
- 维护：检查内核更新、卸载驱动（管理员）、打开日志目录。
- 提示条：USB 连接需要电脑安装并运行 Apple Devices（检测不到时提示）；建议在 Windows 显示设置中把副屏缩放设为 200%。

**生命周期**：插件打开即启动 host；关闭插件窗口时，若未开启"后台运行"则在 `onPluginExit` 中停止 host（host 停止时负责关闭虚拟显示器，见 §6.3）；开启"后台运行"则 host 持续运行。界面提示"想关掉插件窗口后还能连接，请在右上角菜单开启后台运行"。

**stdio JSON 协议**（每行一个对象，字段由实现者细化）：

- host → 插件：`ready`、`status`（状态、对端、分辨率、帧率、码率、链路）、`connect-request`（设备名、设备公钥指纹）、`log`、`error`
- 插件 → host：`set-config`、`trust-list`（下发信任设备公钥）、`approve` / `deny`（针对 connect-request）、`disconnect`、`shutdown`

### 6.3 虚拟显示器

沿用上游做法：iPad 连接时 host 写入 iPad 原生横屏分辨率与刷新率，通过计划任务启用虚拟显示器；断开 10 秒后停用，期间重连复用。附加要求：

- host 正常退出、收到 `shutdown` 或检测到插件进程消失时，**立即**停用虚拟显示器（不等 10 秒）。
- 插件启动时若发现虚拟显示器处于启用状态但没有活动连接（上次异常退出），先停用。
- **渲染显卡**：电脑同时有独显和核显时，在 `vdd_settings.xml` 中把虚拟显示器的渲染适配器固定为用于编码的那块显卡（优先 NVIDIA），避免跨显卡拷贝和编码器回退。用户的电脑是台式机（RTX 4060 Ti + Intel 核显），第一期以此为准验收。
- **混合显卡笔记本**：上游记录了此类机器停用虚拟显示器后内置屏可能要重启才恢复。检测到笔记本混合显卡时沿用上游行为（host 运行期间保持虚拟显示器、退出时停用），并在插件里提示；不作为第一期验收对象。（设计方决定）
- **与其他虚拟显示驱动共存**：用户电脑已装有 MuMu 与向日葵（Oray）的虚拟显示驱动。第一期验收须确认三者共存时虚拟副屏能正常出现、编码器取到的是正确的屏幕。

### 6.4 发现、首次确认与加密

**设备身份**：iPad 端首次使用生成一对 X25519 长期密钥，私钥存 iOS Keychain；设备名取 `UIDevice.current.name`（iOS 16+ 可能只返回"iPad"，允许用户在 iostool 里改名）。主机端同样有一对长期密钥（`host-identity.key`）。

**发现**：主机端用 mDNS 广播 `_qxscreen._udp`，TXT 记录含电脑名与主机公钥指纹。iPad 端用 `NWBrowser` 扫描并显示列表；USB 连接的电脑单独显示为"USB"项。保留"手动输入 IP"作为兜底入口（折叠在列表底部）。

**握手**（替代六位配对码）：

1. iPad 发送 Hello：设备名、设备公钥、临时公钥。
2. 主机端若设备公钥在信任列表中 → 直接继续；否则向插件发 `connect-request`，**同时由 host 自己弹出原生置顶对话框**"允许 <设备名> 连接为副屏？[允许] [拒绝]"（原因：插件窗口可能处于隐藏状态，宿主没有唤起窗口的 API）。插件窗口可见时也在界面里显示同一请求，任一处点击即生效。60 秒无响应视为拒绝。
3. 允许后插件把设备写入 `trusted-devices.json` 并下发新信任列表。
4. 双方用长期密钥 + 临时密钥做 X25519 ECDH，经 HKDF-SHA256 派生两个方向的会话密钥。iPad 端在首次连接时记住主机公钥指纹（TOFU），之后指纹变化则提示"电脑身份已变化"并拒绝自动连接。

**加密**：所有 UDP 数据报（视频、音频、输入、控制）与 USB 隧道帧使用 ChaCha20-Poly1305 加密，nonce = 方向位 + 64 位递增计数器；接收端维护滑动窗口防重放。加密放在上游分片/NACK 层之下，NACK 重传逻辑不变。性能目标：60fps、50 Mbps 时加解密增加的单帧延迟 < 1 ms。

**USB 同样走首次确认与加密**：上游把 USB 视为物理接触而跳过配对，本设计不区分链路，USB 首次连接也需电脑端允许，iPad 也同样记住电脑身份。（设计方决定：规则统一，状态机只有一套。）

已知局限（写入 README）：首次确认存在中间人窗口（同一局域网内攻击者在首次连接时冒充电脑），对家庭/办公局域网可接受。

### 6.5 USB

沿用上游：主机端连接 Windows 上 Apple Mobile Device 服务（`127.0.0.1:27015`）建隧道到 iPad 端口。需要电脑安装并运行 Apple Devices，Windows 10 需 22H2 及以上。插件检测不到该服务时，在 USB 选项旁提示，不影响 Wi-Fi 使用。

### 6.6 iostool

**入口**：工作台新增 `ToolDefinition('second_screen', '副屏', '')`，仅在 iPad 上显示；iPadOS 17 以下显示但置灰，点击提示"需要 iPadOS 17 或更高版本"。

**Flutter 页面** `lib/ui/second_screen/second_screen_page.dart`：

- 扫描列表：电脑名、Wi-Fi/USB 标识、"已信任"标识；点击即连接。
- 首次连接时显示"请在电脑上点击允许"等待状态，可取消。
- 设置：本机显示名称、清除已记住的电脑。
- 遵循 iostool 现有的深浅色主题与页面风格。

**原生部分** `ios/Runner/SecondScreen/`：

- 来自内核仓库的 Swift 客户端源码（解码、渲染、输入、音频、协议），用 `#available(iOS 17, *)` 隔离，使整个 App 仍可在 iOS 15 编译运行。
- `MethodChannel('iostool/second_screen')`：`startDiscovery`、`stopDiscovery`、`connect(hostId)`、`forgetHosts`、`setDeviceName`。
- `EventChannel('iostool/second_screen/events')`：发现列表变化、连接状态、错误。
- 连接成功后由原生侧 `present` 一个全屏 `UIViewController`（隐藏状态栏、禁止自动锁屏），画面不经过 Flutter。三指轻点呼出控制条（断开、帧率、键盘），断开后 dismiss 回到 Flutter 页面。
- Info.plist：`NSLocalNetworkUsageDescription`（"用于发现并连接局域网内的电脑作为副屏"）、`NSBonjourServices` 加入 `_qxscreen._udp`。
- 依赖：libopus 的 Swift Package（上游已固定版本）。iostool 无 Podfile，按项目现有方式通过 Xcode 工程加入。

**后台**：App 进入后台时断开（iOS 不允许后台持续解码显示），回到前台时若 30 秒内则自动重连。

## 7. 分期与验收

**第一期 A：电脑端**

- 内核仓库建立，CI 产出内核包（此阶段仅删除诊断上传、加 `--control-stdio`，**协议不改**）。
- 插件完成下载、驱动安装、host 管理、状态显示。
- 验收：用原版 EternalMonitor 的 TestFlight iPad 应用（协议未改，可直接连）验证：扩展屏出现、原生分辨率 60fps、触控/键盘可用、插件关闭后虚拟显示器消失、无 UAC 重复弹出。

- A 阶段只在用户自己的电脑上使用、不对外发布。因为协议未改，原版 App 仍要六位配对码：插件界面临时显示 host 给出的配对码，C 阶段删除。

**第一期 B+C：协议改造与 iPad 端（合并进行）**

- 先在内核仓库完成协议改造（首次确认 + 记住设备、加密、mDNS 改名），再把改造后的客户端嵌入 iostool。iostool 从一开始就是"扫描 → 点击连接"，**不做输入配对码的界面**。（设计方决定：B、C 分开会让 iostool 白做一个配对码界面。）
- 验收：iostool 连接插件启动的 host，效果与 A 阶段原版 App 相当；陌生 iPad 必须经电脑确认才能连（Wi-Fi 与 USB 都是）；已信任设备点了直接连；移除信任后需重新确认；抓包看不到明文 H.264 起始码；插件窗口隐藏时仍能弹出确认框；iOS 15/16 设备上 App 正常、工具置灰。

**性能基准**（每期都在用户自己的电脑和 iPad 上记录）：原生分辨率下 USB 与 5GHz Wi-Fi 的平均解码帧率（目标 ≥ 57fps @60）、10 分钟丢帧数、使用的编码器（必须是硬件编码）。

## 8. 跟进上游

内核仓库保留 `upstream` 远程。每次上游发布新 tag，评估是否合并：修复类合并，大改动按需。插件"检查内核更新"只拉取自己 Release 的版本，不直接拉上游。

## 9. 留给实现者决定

- 内核仓库的具体名称、Release 命名细节、stdio JSON 的字段细节。
- 插件界面的视觉细节（遵循轻匣现有插件风格）。
- 原生置顶确认框的实现方式（Win32 TaskDialog 或简单窗口均可）。
- 手动 IP 入口的具体位置与样式。
- iostool 工具图标。
