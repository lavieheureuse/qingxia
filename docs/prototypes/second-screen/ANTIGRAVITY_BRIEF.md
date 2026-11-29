# 给 Antigravity 的任务：iPad 副屏功能原型

请做一个**可点击的 HTML 静态原型**，用于让产品负责人确认界面和流程。只做原型，不写任何真实功能代码，不修改本目录以外的文件。

## 动手前先读设计技能（必须）

开始画之前，完整阅读下面这些技能文件，并按其中的规范执行；若你的环境已加载同名技能，直接调用即可：

- **iPad 端**：`C:\Users\Administrator\.agents\skills\ipados-design-guidelines\SKILL.md`（主依据：iPad 布局、横屏、键盘与指针、全屏沉浸）与 `C:\Users\Administrator\.agents\skills\ios-design-guidelines\SKILL.md`（控件、Dynamic Type、深浅色、无障碍）。
- **电脑端插件与整体原型**：`C:\Users\Administrator\.agents\skills\finesse-ui\SKILL.md`（产品工具界面、状态完整性、视觉质量审查）。
- **避免模板感**：`C:\Users\Administrator\.agents\skills\design-taste-frontend\SKILL.md`（做完后按其中的检查清单自查一遍）。

技能目录里如有 `references/` 等附属文件，按 SKILL.md 的指引按需读取。在 `README.md` 末尾写明每个技能具体用到了哪几条规范。

## 背景

完整设计见 `D:\project\owner\utools\docs\superpowers\specs\2026-11-29-ipad-second-screen-design.md`（请先读 §2、§6.2、§6.4、§6.6）。一句话：把 iPad 当 Windows 扩展屏。电脑端是"轻匣"桌面工具箱里的一个插件，iPad 端是 iostool App 里的一个工具。

## 输出

全部放在 `D:\project\owner\utools\docs\prototypes\second-screen\`：

- `index.html`：入口，左右两栏或标签切换，分别展示"电脑端插件"和"iPad 端"。
- 可拆分 `pc.html`、`ipad.html`，纯 HTML/CSS/少量 JS，不依赖构建工具，双击即可在浏览器打开。
- 支持浅色/深色（跟随系统，另给一个切换按钮）。
- 用假数据，所有状态之间可点击切换，页面角落放一个"状态切换"小面板方便评审跳到任意状态。

## 电脑端插件（窗口约 900×720）

视觉参照同仓库的 `D:\project\owner\utools\tailscale-plugin\index.html` 与 `styles.css`，保持轻匣插件一致的风格。

需要的状态：

1. **首次引导**（三步）：① 下载推流内核（进度条、失败可重试、"选择本地压缩包"次要入口）；② 安装虚拟显示器驱动（说明会弹一次管理员授权，按钮"安装驱动"）；③ 完成，等待连接。
2. **等待连接**：显示本机名、"在 iPad 的 iostool 里打开「副屏」即可看到这台电脑"、Wi-Fi/USB 可用状态。USB 不可用时提示"需要安装并运行 Apple Devices"。
3. **连接请求**：插件内的确认卡片"允许「小明的 iPad」连接为副屏？[允许] [拒绝]"，带 60 秒倒计时。另外画一个 **Windows 置顶小对话框** 的样子（表示插件窗口隐藏时由程序自己弹出）。
4. **已连接**：设备名、连接方式、分辨率（如 2360×1640）、帧率、码率实时数字，"断开"按钮。
5. **设置**：帧率 60/120、偏好 HEVC 开关、码率上限滑块；提示"副屏缩放建议设为 200%"。
6. **已信任设备**：列表（名称、首次允许时间、最近连接），每行"移除"。
7. **维护**：检查内核更新、卸载驱动、打开日志目录。
8. 提示条："关闭插件窗口后仍想连接，请在右上角菜单开启后台运行"。

## iPad 端（iostool，横屏 1194×834 画布，加 iPad 外框）

视觉参照 iostool 现有界面截图：`D:\project\owner\iostool\docs\screenshots\`（如 `dark-speed-ipad.png`、`notes-ipad-landscape.png`、`compare-workbench.png`），Apple 原生风格、圆角卡片、毛玻璃。

需要的状态：

1. **工作台**：图标网格里多一个"副屏"图标（其余图标用占位）。
2. **扫描列表**：顶部"正在查找电脑…"动画；列表项显示电脑名、Wi-Fi 或 USB 标识、"已信任"标签；点击即连接。底部折叠的"手动输入 IP"。空状态："没找到电脑？确认电脑已打开轻匣的副屏插件，且在同一 Wi-Fi"。
3. **等待确认**："请在电脑上点击「允许」"，可取消。
4. **全屏副屏**：模拟一块 Windows 桌面画面（放两个窗口示意）；三指轻点后出现的半透明控制条：断开、帧率、键盘、连接信息。
5. **被拒绝 / 连接失败 / 电脑身份已变化** 三个错误状态。
6. **设置**：本机显示名称、清除已记住的电脑。
7. **系统版本不足**：工作台图标置灰，点击提示"需要 iPadOS 17 或更高版本"。

## 要求

- 中文界面，文案简洁。
- 不要引入外部网络资源（字体、CDN 都不要），确保离线能打开。
- 完成后在本目录写 `README.md`，列出每个状态的入口。
