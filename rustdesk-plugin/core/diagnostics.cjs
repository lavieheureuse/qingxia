'use strict';

// 运行状态诊断规则：面向用户输出可执行的问题定位与操作引导。

function analyzeDiagnostics({ state }) {
  const items = [];
  if (!state) return items;

  if (!state.platformSupported) {
    items.push({
      level: 'error',
      title: '当前系统不受支持',
      detail: '本插件仅支持 Windows 桌面端（win32）运行环境。',
    });
    return items;
  }

  const bin = state.binaryInfo || {};
  const runtime = state.runtime || {};
  const service = runtime.service || {};
  const hostInfo = state.hostInfo || {};
  const conn = state.connection || {};

  if (!bin.ready) {
    const targetDir = bin.dir || 'plugin-data/com.qingxia.rustdesk/bin';
    const extList = Array.isArray(bin.externalDetected) ? bin.externalDetected : [];
    const extHint = extList.length > 0
      ? `（检测到本机另有一份外部程序 ${extList[0].exePath}；按轻匣统一管理规范默认不直接引用，你也可以手动选择它）`
      : '';
    items.push({
      level: 'warn',
      title: '轻匣统一目录中尚未安装 RustDesk 内核',
      detail: `请在下方“内核管理”点击“下载官方内核到轻匣目录”，将把官方版本解压并统一保存在 ${targetDir}${extHint}。`,
    });
  }

  if (service.installed && service.exeMissing) {
    items.push({
      level: 'warn',
      title: '检测到残留的无效系统服务',
      detail: `Windows 服务 “RustDesk” 当前指向已不存在的路径（${service.exePath || '未知路径'}）。${bin.ready ? '请点击“修复并启动无人值守服务”将其指向轻匣统一内核目录，或点击“卸载服务”清理。' : '请先下载官方内核到轻匣目录，再点击“修复并启动无人值守服务”将其重定向到统一内核目录，或点击“卸载服务”清理。'}`,
    });
  } else if (service.installed && !service.exeMissing && bin.ready && !service.isPluginKernel) {
    items.push({
      level: 'info',
      title: '当前系统服务指向外部路径',
      detail: `系统服务当前运行在 ${service.exePath}，而非轻匣统一目录；如需统一收纳管理，可点击“重新注册到统一目录”或先卸载后重新安装。`,
    });
  } else if (service.installed && !service.running && !service.exeMissing) {
    items.push({
      level: 'warn',
      title: '无人值守系统服务已安装但未启动',
      detail: '点击“启动服务”后，本机即可在后台、锁屏与重启后持续接受远程连接。',
    });
  }

  if (!bin.ready) {
    return items;
  }

  const isHostRunning = Boolean(
    service.running || runtime.mode === 'portable-managed' || runtime.mode === 'external',
  );
  if (isHostRunning && conn.status === 'offline') {
    items.push({
      level: 'warn',
      title: `无法连接到中继服务器（${conn.targetHost || '当前服务器'}）`,
      detail: `向服务器注册超时，外部设备输入本机 ID 将提示“不在线”。${conn.directListening ? '21118 端口已监听，仍可通过 EasyTier / 局域网 IP 直连，或在下方「自建服务器」切换可用节点。' : '请在下方「自建服务器」配置可用节点，或开启「直接 IP 访问」通过 EasyTier 直连。'}`,
    });
  } else if (isHostRunning && conn.status === 'key_mismatch') {
    items.push({
      level: 'error',
      title: '自建服务器 Key 校验失败',
      detail: '服务端拒绝了当前 Key，请检查「自建服务器」中的 Key 是否与服务端公钥一致。',
    });
  }

  if (!service.installed && (runtime.mode === 'portable-managed' || runtime.mode === 'external')) {
    items.push({
      level: 'info',
      title: '当前为便携进程模式（非无人值守服务）',
      detail: '便携模式下远程无法操作 Windows 锁屏界面或管理员 UAC 弹窗；如需完整无人值守被控，请点击“安装无人值守服务”。',
    });
  }

  if (hostInfo.host && !hostInfo.key) {
    items.push({
      level: 'warn',
      title: '已配置自建 ID 服务器，但 Key 为空',
      detail: '若自建 hbbs/hbbr 开启了密钥校验（-k _），缺少 Key 将导致连接或注册被拒绝。',
    });
  }

  if (!hostInfo.selfId && (service.running || runtime.mode === 'portable-managed' || runtime.mode === 'external')) {
    items.push({
      level: 'info',
      title: '尚未读取到本机 RustDesk ID',
      detail: '可点击“刷新”重试；若刚安装完服务或刚切换服务器，稍等几秒后再次刷新即可。',
    });
  }

  return items;
}

module.exports = { analyzeDiagnostics };
