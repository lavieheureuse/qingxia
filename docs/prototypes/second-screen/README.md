# iPad 副屏可点击静态原型

本目录为「轻匣电脑端副屏插件 + iostool iPad 端副屏工具」的离线可点击 HTML 原型，不依赖构建工具、CDN 或外部字体，双击任意 HTML 文件即可在浏览器中直接查看与交互。

## 文件说明

- `index.html`: 总览入口。提供「双端并排 / 仅看电脑端 / 仅看 iPad 端」视图切换、浅色/深色/跟随系统主题切换、双端操作联动（通过 `postMessage` 通信）以及右下角状态切换面板。
- `pc.html` / `pc.css` / `pc.js`: 轻匣电脑端插件原型（逻辑窗口 `900×720`，复用轻匣 `tailscale-plugin` 的 sage/forest 工作台语言并补充深色模式）。支持独立打开与 URL hash 直达。
- `ipad.html` / `ipad.css` / `ipad.js`: iostool iPad 客户端原型（`1194×834` 横屏画布 + 硬件外框，延续 iostool 原生 Apple 风格浅/深色配色）。支持独立打开与 URL hash 直达。
- `README.md`: 本说明文件，包含所有状态入口清单与设计技能落地对照。

## 双端联动演示建议

在 `index.html` 中开启顶部「双端联动」按钮：

1. 在 iPad 端点击 `副屏` 图标进入扫描列表；
2. 点击未信任电脑 `客厅主机`，iPad 进入「等待电脑确认」，电脑端自动出现「允许「小明的 iPad」连接为副屏？」卡片（带 60 秒倒计时）；
3. 在电脑端点击「允许」（或切换置顶弹窗后点击允许），iPad 自动进入全屏 Windows 扩展桌面；
4. 在 iPad 全屏桌面三指轻点（或点击顶部「三指轻点或点此呼出控制条」抓手 / 按空格键），呼出半透明控制条并点击「断开」，两端同步退回等待/扫描状态。

---

## 状态入口清单

### 电脑端插件 (`pc.html`)

| 状态名称 | 状态说明 | 入口方式（状态面板 / URL Hash） |
| :--- | :--- | :--- |
| 首次引导 ① 下载内核 | 三步引导第 1 步，含下载进度条、模拟失败、本地压缩包入口 | `pc.html#onboarding-download` |
| 首次引导 ① 下载失败 | 展示网络超时错误与「重试下载」「选择本地压缩包」 | `pc.html#onboarding-download-error` |
| 首次引导 ② 安装驱动 | 说明仅弹一次管理员授权（UAC），含「安装驱动」与取消模拟 | `pc.html#onboarding-driver` |
| 首次引导 ③ 完成就绪 | 展示内核版本、编码显卡与主机指纹摘要 | `pc.html#onboarding-done` |
| 等待连接（USB 可用） | 显示本机名、iostool 提示、Wi-Fi/USB 可用态、右上角后台运行引导条 | `pc.html#waiting` |
| 等待连接（USB 不可用） | USB 状态变为警告，提示「需要安装并运行 Apple Devices」 | `pc.html#waiting-no-usb` |
| 连接请求（插件内卡片） | 允许「小明的 iPad」连接卡片，带 60 秒实时倒计时与允许/拒绝 | `pc.html#request` |
| 连接请求（Windows 置顶弹窗） | 模拟插件窗口隐藏时程序自弹的原生 Windows 置顶小对话框 | `pc.html#request-topmost` |
| 已连接 | 设备名、链路、2360×1640、实时帧率与码率数字、断开按钮 | `pc.html#connected` |
| 设置区块 | 帧率 60/120、偏好 HEVC、码率上限滑块(4-50)、200% 缩放建议 | `pc.html#settings` |
| 已信任设备 | 设备名/指纹、首次允许时间、最近连接、移除弹窗及空状态 | `pc.html#trusted` |
| 维护与排障 | 检查内核更新、卸载驱动（确认弹窗）、打开日志目录 | `pc.html#maintenance` |

### iPad 端 (`ipad.html`)

| 状态名称 | 状态说明 | 入口方式（状态面板 / URL Hash） |
| :--- | :--- | :--- |
| 工作台 | iostool 现有 12 个占位图标 + 「副屏」图标 + 毛玻璃搜索胶囊 | `ipad.html#workbench` |
| 系统版本不足 | 「副屏」图标置灰加锁，弹出「需要 iPadOS 17 或更高版本」提示 | `ipad.html#unsupported` |
| 扫描列表 | 顶部「正在查找电脑…」、USB/Wi-Fi 与已信任标签、折叠手动输入 IP | `ipad.html#scan` |
| 扫描空状态 | 提示「没找到电脑？确认电脑已打开轻匣的副屏插件，且在同一 Wi-Fi」 | `ipad.html#scan-empty` |
| 等待确认 | 「请在电脑上点击「允许」」、取消按钮及单端评审允许/拒绝按钮 | `ipad.html#waiting` |
| 全屏副屏 | 隐藏状态栏，模拟 Windows 桌面与两个可切换前后台的窗口 | `ipad.html#fullscreen` |
| 全屏控制条 | 三指轻点（或点顶部抓手/空格）呼出的毛玻璃条: 断开/帧率/键盘/信息 | `ipad.html#fullscreen-controls` |
| 错误: 被拒绝 | 电脑端拒绝或 60 秒超时后的明确提示与重试入口 | `ipad.html#error-denied` |
| 错误: 连接失败 | 网络不可达或未运行插件的故障提示与重试/返回列表 | `ipad.html#error-failed` |
| 错误: 电脑身份已变化 | 主机公钥指纹对比拦截卡片与前往设置清除记录入口 | `ipad.html#error-identity` |
| 设置页 | 本机显示名称编辑、已记住的电脑列表与「清除已记住的电脑」 | `ipad.html#settings` |

---

## 设计技能规范落地说明

### 1. `ipados-design-guidelines`

- **1.4 / 3.1 / 3.5 横屏双栏布局与非空详情区**：iPad 扫描页采用左列表（1.38fr）+ 右侧身份/说明/快捷键信息栏（1fr），不在横屏 1194×834 画布上拉伸单列窄屏 UI，确保右侧永不留白。
- **3.4 顶部工具栏**：工具内页统一采用 52px 顶部导航栏（`< 工作台`、居中标题、右侧操作），而非底部 TabBar。
- **4.1 / 4.2 指针悬停与对齐**：所有列表行、导航按钮与控制条按钮在指针悬停时提供高亮反馈。
- **5.1 / 5.7 键盘快捷键与可发现性**：在扫描页支持 `Alt + R` 重新查找、`Alt + ,` 打开设置、`Esc` 返回，并在全屏支持 `Space` / `3` 呼出控制条，同时在右侧面板列出快捷键供识别。
- **9.1 / 9.4 / 9.7 无障碍与高对比**：所有图标按钮均带 `aria-label`，支持键盘焦点环，并在 CSS 中通过 `@media (prefers-contrast: more)` 强化分割线与边框。

### 2. `ios-design-guidelines`

- **1.1 最小 44×44pt 触控热区**：iPad 端所有导航按钮、列表行（68px）、输入框（44px）、主次按钮（44px）、控制条按钮（44px）与原生 Alert 按钮（46px）均满足最小触控尺寸。
- **4.1 / 4.3 / 4.6 语义化色彩层级与多通道状态**：遵循浅色 `#FFFFFF / #F5F6FA / #F4F5F8` 与深色 `#000000 / #0E1116 / #16181D` 三层表面，所有状态（USB、已信任、错误、警告）均使用「图标 + 文字 + 色彩」多通道表达。
- **5.4 / 5.7 减弱动态与手势替代路径**：遵循 `prefers-reduced-motion` 关闭脉冲动画；为全屏「三指轻点」手势额外提供顶部可点击胶囊抓手与键盘快捷键作为替代交互入口。
- **7.2 / 7.4 Inset Grouped 列表与克制弹窗**：扫描列表与设置页使用 `insetGrouped` 圆角卡片（14px 圆角 + 1px 内部分割线）；原生 Alert 仅用于系统版本不足与清除已记住电脑的关键确认。

### 3. `finesse-ui`

- **§0 Register 路由与 Product Substrate**：整体归为 `register=product`（电脑端继承轻匣 sage/forest 衬底，iPad 端叠加 `design-language=apple · apple-mode=app`），保持低噪声、高信息清晰度，不引入品牌型噪点/暗角/超大展示字。
- **§0.1 / §0.2 浅灰染色基底与单一主色锁定**：电脑端采用偏绿灰的 `#edf0eb` / `#fafbf8` 与 `#315c43` 单一主题色；iPad 端锁定 `#1769dc` / `#76b0ff` 强调色。
- **`theming.md` 双主题完整切换**：浅色与深色均成套切换背景、卡片、文字、边框、`--on-accent`（含深色 iPad 主按钮黑字 `#000000` 配亮蓝 `#76b0ff`）及模拟 Windows 桌面壁纸，无裸写硬编码颜色。
- **`apple-design.md` 材质降级**：为工作台毛玻璃胶囊与全屏控制条标注 Web 近似实现，并在 `@media (prefers-reduced-transparency: reduce)` 下回退为纯色高对比背景。

### 4. `design-taste-frontend`

- **§4.5 / §4.6 完整 UI 状态与表单规范**：补齐加载/下载中、下载失败、空状态（composed empty state）、UAC 取消重试与信任移除确认；所有输入框均采用标签在上的规范布局。
- **§9.E 图标体系一致**：零外链，全部图标使用内联 SVG `<symbol>` 精灵统一 `stroke-width` 管理，不在 UI 控件中混用 Emoji。
- **§9.G 零破折号（Em-dash / En-dash）与反模板自检**：全部界面文案、弹窗、状态名与文档中均杜绝长破折号与套话，数据指标使用 `tabular-nums` 等宽数字对齐。
