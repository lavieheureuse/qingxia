# P2P组网

轻匣的独立 EasyTier 插件。支持 Windows 11 x64 和 ARM64，使用 EasyTier v2.6.4 的 Windows CLI 与虚拟网卡。

在轻匣点「添加工具」，选择此目录的 `plugin.json`。打开「P2P组网」，填写与对端一致的网络名称和密钥，以及至少一个可达的 EasyTier 节点地址。虚拟 IPv4 留空时使用 EasyTier DHCP；手动填写时请使用与组网匹配、未分配给其他节点的地址。

「连接配置」的「本机节点名称」用于让其他设备在在线节点列表中辨认这台电脑。留空使用电脑名称，修改后重新连接生效。

首次连接会下载并校验官方内核，并通过 Windows 管理员授权创建虚拟网卡。下载受阻时，可从 [EasyTier 官方发布页](https://github.com/EasyTier/EasyTier/releases/tag/v2.6.4) 下载本机对应架构的 Windows CLI ZIP，在「连接配置」中导入。使用 `easytier-windows-x86_64-v2.6.4.zip` 或 `easytier-windows-arm64-v2.6.4.zip`。

在线节点、连接方式和延迟由 EasyTier CLI 实时读取。显示「内核已就绪」且节点为空时，表示已建立本机虚拟网卡，尚未发现对端。开启主界面的「启动插件时自动连接」开关，并配合轻匣的「随轻匣启动」与「后台运行」，可在启动轻匣时自动连接并在后台保持组网。真正关闭插件或退出轻匣会停止本插件启动的内核。

配置与内核存放在轻匣的 `plugin-data/com.qingxia.easytier` 下，网络密钥使用当前 Windows 用户的 DPAPI 加密存储。
