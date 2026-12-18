'use strict';

// RustDesk 运行时交互：Windows 服务查询/提权启停、临时便携进程托管、CLI 参数读写、历史设备扫描与诊断规则。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const {
  encodeConfigString,
  parseRustDesk2Toml,
  parsePeerToml,
  normalizePeerId,
  updateRustDesk2TomlOptions,
  parseRustDeskServerLog,
} = require('./rustdesk-codec.cjs');
const { readJsonSafe, writeJsonAtomicSync } = require('./config.cjs');

const SERVICE_NAME = 'RustDesk';
const CLI_TIMEOUT_MS = 6000;

// 允许交互登录用户查询/启动/停止 RustDesk 服务（仅此三项），这样轻匣退出时能静默关服务、不弹 UAC。
const SERVICE_ACL_LINES = [
  `$sd = (& sc.exe sdshow 'RustDesk' | Out-String).Trim()`,
  `if ($sd -and $sd -notmatch 'A;;(?:LCRPWPLO|RPWPLCLO);;;IU') {`,
  `  $i = $sd.IndexOf('S:')`,
  `  if ($i -ge 0) { $newSd = $sd.Substring(0, $i) + '(A;;LCRPWPLO;;;IU)' + $sd.Substring($i) } else { $newSd = $sd + '(A;;LCRPWPLO;;;IU)' }`,
  `  & sc.exe sdset 'RustDesk' $newSd | Out-Null`,
  `}`,
];

function isCliPrivilegeNotice(text) {
  return /installation and administrative privileges required|administrative privileges required/i.test(String(text || ''));
}

function extractExecutableFromPathName(rawPath) {
  const text = String(rawPath || '').trim();
  if (!text) return '';
  if (text.startsWith('"')) {
    const endQuote = text.indexOf('"', 1);
    if (endQuote > 1) return text.slice(1, endQuote);
  }
  const exeMatch = /^(.*?\.exe)(?:\s|$)/i.exec(text);
  return exeMatch ? exeMatch[1] : text;
}

function normalizeExeCompare(filePath) {
  return path.resolve(String(filePath || '')).toLowerCase();
}

function getUserConfigDir(env = process.env) {
  const appData = env.APPDATA || path.join(env.USERPROFILE || '', 'AppData', 'Roaming');
  return path.join(appData, 'RustDesk', 'config');
}

function getServiceConfigDir(env = process.env) {
  const winDir = env.SystemRoot || 'C:\\Windows';
  return path.join(winDir, 'ServiceProfiles', 'LocalService', 'AppData', 'Roaming', 'RustDesk', 'config');
}

function createRuntime(deps) {
  const {
    dataDir,
    ps,
    execFileImpl = execFile,
    spawnImpl = spawn,
    env = process.env,
  } = deps;

  if (!dataDir) throw new Error('dataDir 不能为空');
  if (!ps) throw new Error('ps 不能为空');

  const managedStatePath = path.join(dataDir, 'state', 'managed-process.json');

  function readManagedRecord() {
    return readJsonSafe(managedStatePath, null);
  }

  function writeManagedRecord(record) {
    writeJsonAtomicSync(managedStatePath, record);
  }

  function clearManagedRecord() {
    try {
      if (fs.existsSync(managedStatePath)) fs.unlinkSync(managedStatePath);
    } catch (_) {
      /* ignore */
    }
  }

  function runCli(exePath, args, timeoutMs = CLI_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!exePath) return reject(new Error('未找到可用的 RustDesk 可执行文件'));
      try {
        execFileImpl(
          exePath,
          args,
          { windowsHide: true, timeout: timeoutMs, encoding: 'utf8' },
          (error, stdout, stderr) => {
            if (error && !stdout) {
              return reject(error);
            }
            resolve({
              stdout: String(stdout || '').trim(),
              stderr: String(stderr || '').trim(),
            });
          },
        );
      } catch (error) {
        reject(error);
      }
    });
  }

  async function queryEnvironment(expectedExePath = '') {
    const script = [
      `$svcRaw = Get-CimInstance Win32_Service -Filter "Name='${SERVICE_NAME}'" -ErrorAction SilentlyContinue`,
      `$svc = if ($null -ne $svcRaw) { $svcRaw | Select-Object Name, DisplayName, State, StartMode, PathName, ProcessId } else { $null }`,
      `$procs = @(Get-CimInstance Win32_Process -Filter "Name='rustdesk.exe'" -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId, ExecutablePath, CommandLine)`,
      `[PSCustomObject]@{ service = $svc; processes = $procs } | ConvertTo-Json -Depth 4 -Compress`,
    ].join('; ');

    const raw = await ps.runPowerShell(script, { timeout: 12000 });
    let parsed = { service: null, processes: [] };
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (_) {
        parsed = { service: null, processes: [] };
      }
    }

    const svcRaw = parsed && parsed.service && typeof parsed.service.Name === 'string' && parsed.service.Name.trim()
      ? parsed.service
      : null;
    const svcExe = svcRaw && svcRaw.PathName ? extractExecutableFromPathName(svcRaw.PathName) : '';
    const exeMissing = Boolean(svcRaw && (!svcExe || !fs.existsSync(svcExe)));
    const isPluginKernel = Boolean(
      svcExe
      && expectedExePath
      && normalizeExeCompare(svcExe) === normalizeExeCompare(expectedExePath),
    );
    const service = {
      installed: Boolean(svcRaw),
      name: SERVICE_NAME,
      state: svcRaw ? String(svcRaw.State || '') : '',
      running: Boolean(svcRaw && String(svcRaw.State || '').toLowerCase() === 'running'),
      startMode: svcRaw ? String(svcRaw.StartMode || '') : '',
      bootAutoStart: Boolean(svcRaw && String(svcRaw.StartMode || '').toLowerCase() === 'auto'),
      pathName: svcRaw ? String(svcRaw.PathName || '') : '',
      exePath: svcExe,
      exeMissing,
      isPluginKernel,
      pid: svcRaw && Number(svcRaw.ProcessId) ? Number(svcRaw.ProcessId) : null,
    };

    const procList = Array.isArray(parsed && parsed.processes)
      ? parsed.processes
      : (parsed && parsed.processes ? [parsed.processes] : []);

    const managedRecord = readManagedRecord();
    let managedProcess = null;
    const externalProcesses = [];

    for (const p of procList) {
      if (!p) continue;
      const pid = Number(p.ProcessId);
      const exePath = String(p.ExecutablePath || extractExecutableFromPathName(p.CommandLine) || '');
      const cmdLine = String(p.CommandLine || '');
      const isManagedMatch = Boolean(
        managedRecord
        && Number(managedRecord.pid) === pid
        && (!managedRecord.exePath || !exePath || normalizeExeCompare(managedRecord.exePath) === normalizeExeCompare(exePath)),
      );
      if (isManagedMatch) {
        managedProcess = { pid, exePath, commandLine: cmdLine };
      } else {
        externalProcesses.push({
          pid,
          parentPid: Number(p.ParentProcessId) || null,
          exePath,
          commandLine: cmdLine,
          isServiceChild: cmdLine.includes('--service') || cmdLine.includes('--run-as-system'),
        });
      }
    }

    if (managedRecord && !managedProcess) {
      clearManagedRecord();
    }

    let mode = 'stopped';
    if (service.running) mode = 'service';
    else if (managedProcess) mode = 'portable-managed';
    else if (externalProcesses.length > 0) mode = 'external';
    else if (service.installed && service.exeMissing) mode = 'service-broken';
    else if (service.installed) mode = 'service-stopped';

    return {
      mode,
      service,
      managedProcess,
      externalProcesses,
    };
  }

  function readTomlConfigSnapshot(preferServiceProfile = false) {
    const dirs = preferServiceProfile
      ? [getServiceConfigDir(env), getUserConfigDir(env)]
      : [getUserConfigDir(env), getServiceConfigDir(env)];
    for (const dir of dirs) {
      const tomlPath = path.join(dir, 'RustDesk2.toml');
      try {
        if (!fs.existsSync(tomlPath)) continue;
        const content = fs.readFileSync(tomlPath, 'utf8');
        const parsed = parseRustDesk2Toml(content);
        return Object.assign(parsed, { sourceFile: tomlPath });
      } catch (_) {
        /* try next path */
      }
    }
    return null;
  }

  function readLogTailSafe(filePath, maxBytes = 32768) {
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const size = stat.size || 0;
      if (size <= 0) return '';
      const readBytes = Math.min(size, maxBytes);
      const buf = Buffer.alloc(readBytes);
      fs.readSync(fd, buf, 0, readBytes, size - readBytes);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  }

  function readServerConnectionSnapshot(preferServiceProfile = false) {
    const dirs = preferServiceProfile
      ? [
          path.join(path.dirname(getServiceConfigDir(env)), 'log', 'server'),
          path.join(path.dirname(getUserConfigDir(env)), 'log', 'server'),
        ]
      : [
          path.join(path.dirname(getUserConfigDir(env)), 'log', 'server'),
          path.join(path.dirname(getServiceConfigDir(env)), 'log', 'server'),
        ];
    for (const dir of dirs) {
      const logFile = path.join(dir, 'rustdesk_rCURRENT.log');
      try {
        if (!fs.existsSync(logFile)) continue;
        const tail = readLogTailSafe(logFile);
        return Object.assign(parseRustDeskServerLog(tail), { logFile });
      } catch (_) {
        /* try next path */
      }
    }
    return {
      status: 'unknown',
      targetHost: '',
      latencyMs: null,
      directListening: null,
      retryCount: 0,
      logFile: '',
    };
  }

  async function queryOptionSafe(exePath, optionName) {
    try {
      const res = await runCli(exePath, ['--option', optionName]);
      if (isCliPrivilegeNotice(res.stdout) || isCliPrivilegeNotice(res.stderr)) {
        return null;
      }
      return res.stdout;
    } catch (_) {
      return null;
    }
  }

  async function queryCliSnapshot(exePath, { probeOptions = true } = {}) {
    if (!exePath) return null;
    let selfId = '';
    try {
      const idRes = await runCli(exePath, ['--get-id']);
      if (/^\d{6,15}$/.test(idRes.stdout)) {
        selfId = idRes.stdout;
      }
    } catch (_) {
      /* ignore */
    }

    if (!probeOptions) {
      return { selfId };
    }

    const host = await queryOptionSafe(exePath, 'custom-rendezvous-server');
    if (host === null) {
      return { selfId };
    }

    const [relay, api, key, verificationMethod, directServer] = await Promise.all([
      queryOptionSafe(exePath, 'relay-server'),
      queryOptionSafe(exePath, 'api-server'),
      queryOptionSafe(exePath, 'key'),
      queryOptionSafe(exePath, 'verification-method'),
      queryOptionSafe(exePath, 'direct-server'),
    ]);

    return {
      selfId,
      host,
      relay: relay === null ? undefined : relay,
      api: api === null ? undefined : api,
      key: key === null ? undefined : key,
      verificationMethod: verificationMethod === null ? undefined : (verificationMethod || 'use-both-passwords'),
      directServer: directServer === null ? undefined : String(directServer).trim().toUpperCase() === 'Y',
    };
  }

  function scanHistoricalPeers() {
    const dirs = [getUserConfigDir(env), getServiceConfigDir(env)];
    const byId = new Map();
    for (const dir of dirs) {
      const peersDir = path.join(dir, 'peers');
      let entries = [];
      try {
        entries = fs.readdirSync(peersDir, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.toml')) continue;
        const base = entry.name.slice(0, -5);
        let id;
        try {
          id = normalizePeerId(base);
        } catch (_) {
          continue;
        }
        if (!id || byId.has(id)) continue;
        try {
          const text = fs.readFileSync(path.join(peersDir, entry.name), 'utf8');
          byId.set(id, parsePeerToml(id, text));
        } catch (_) {
          byId.set(id, { id, hostname: '', username: '', platform: '', hasSavedPassword: false });
        }
      }
    }
    return Array.from(byId.values());
  }

  function writeUserTomlPatch(optionsPatch, topLevelPatch = {}) {
    const configDir = getUserConfigDir(env);
    fs.mkdirSync(configDir, { recursive: true });
    const tomlPath = path.join(configDir, 'RustDesk2.toml');
    let existing = '';
    try {
      existing = fs.readFileSync(tomlPath, 'utf8');
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    const updated = updateRustDesk2TomlOptions(existing, optionsPatch, topLevelPatch);
    const tempPath = `${tomlPath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tempPath, updated, { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(tempPath, tomlPath);
    } catch (error) {
      try { fs.unlinkSync(tempPath); } catch (_) { /* ignore */ }
      throw error;
    }
    return tomlPath;
  }

  async function runElevatedCliBatch({ exePath, commands, restartService = false, verifyOptions = [] }) {
    // 使用 Start-Process 逐参数加引号，避免 PowerShell 5.1 丢弃空字符串参数，并捕获 CLI 输出判断权限/失败。
    const lines = [
      `$ErrorActionPreference = 'Stop'`,
      `$exe = ${ps.psQuote(exePath)}`,
      `if (-not (Test-Path -LiteralPath $exe)) { throw '找不到 RustDesk 可执行文件' }`,
      `function Invoke-Rd([string[]]$RdArgs) {`,
      `  $q = ($RdArgs | ForEach-Object { '"' + ([string]$_).Replace('"', '\\"') + '"' }) -join ' '`,
      `  $outFile = [IO.Path]::GetTempFileName()`,
      `  try {`,
      `    $null = Start-Process -FilePath $exe -ArgumentList $q -Wait -PassThru -WindowStyle Hidden -RedirectStandardOutput $outFile`,
      `    $o = Get-Content -LiteralPath $outFile -Raw -ErrorAction SilentlyContinue`,
      `    if ($null -eq $o) { $o = '' }`,
      `    return $o.Trim()`,
      `  } finally { Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue }`,
      `}`,
    ];
    if (restartService) {
      lines.push(
        `$svc0 = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
        `if ($null -ne $svc0 -and $svc0.Status -ne 'Running') { Start-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction Stop; Start-Sleep -Seconds 3 }`,
      );
    }
    for (const args of commands) {
      const argArrayExpr = `@(${args.map((a) => ps.psQuote(a)).join(', ')})`;
      lines.push(
        `$out = Invoke-Rd ${argArrayExpr}`,
        `if ($out -match 'Installation and administrative privileges required|administrative privileges required|disabled') { throw $out }`,
      );
    }
    for (const [name, expected] of verifyOptions) {
      lines.push(
        `$cur = Invoke-Rd @('--option', ${ps.psQuote(name)})`,
        `if ($cur -ne ${ps.psQuote(expected)}) { throw ('RustDesk 未保存选项 ' + ${ps.psQuote(name)} + '，请确认服务正在运行后重试') }`,
      );
    }
    if (restartService) {
      lines.push(
        `$svc = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
        `if ($null -ne $svc) { Restart-Service -Name ${ps.psQuote(SERVICE_NAME)} -Force -ErrorAction Stop }`,
      );
    }
    await ps.runElevatedPowerShell(lines.join('\r\n'), { timeout: 45000 });
    if (exePath) await stopPluginCompanionProcesses(exePath);
  }

  async function applyServerConfig({ exePath, serviceInstalled, host = '', relay = '', api = '', key = '', directServer = false }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');
    const cleanHost = String(host || '').trim();
    const cleanRelay = String(relay || '').trim();
    const cleanApi = String(api || '').trim();
    const cleanKey = String(key || '').trim();

    if (!serviceInstalled) {
      const tomlPath = writeUserTomlPatch({
        'custom-rendezvous-server': cleanHost,
        'relay-server': cleanRelay,
        'api-server': cleanApi,
        key: cleanKey,
        'direct-server': directServer ? 'Y' : 'N',
      }, {
        rendezvous_server: '',
      });
      return { elevated: false, method: 'toml', needsRestart: true, tomlPath };
    }

    // --config 仅接受官方签名字符串（用于改名 exe），明文配置码会被静默忽略；改用 --option 经 IPC 写入服务进程配置。
    const commands = [
      ['--option', 'custom-rendezvous-server', cleanHost],
      ['--option', 'relay-server', cleanRelay],
      ['--option', 'api-server', cleanApi],
      ['--option', 'key', cleanKey],
      ['--option', 'direct-server', directServer ? 'Y' : 'N'],
    ];
    const verifyOptions = [
      ['custom-rendezvous-server', cleanHost],
      ['relay-server', cleanRelay],
      ['api-server', cleanApi],
      ['key', cleanKey],
    ];

    await runElevatedCliBatch({ exePath, commands, restartService: true, verifyOptions });
    return { elevated: true, method: 'cli', needsRestart: false };
  }

  async function applySecurityConfig({ exePath, serviceInstalled, password = '', verificationMethod = '' }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');

    if (!serviceInstalled) {
      if (password) {
        throw new Error('便携版模式不支持通过命令行修改固定密码（RustDesk 官方限制需先安装系统服务）。请先点击“安装无人值守服务”，或点击“原生界面”前往“设置 → 安全”修改固定密码。');
      }
      if (verificationMethod) {
        const tomlPath = writeUserTomlPatch({ 'verification-method': verificationMethod });
        return { elevated: false, method: 'toml', needsRestart: true, tomlPath };
      }
      return { elevated: false, method: 'toml', needsRestart: false };
    }

    const commands = [];
    if (verificationMethod) {
      commands.push(['--option', 'verification-method', verificationMethod]);
    }
    if (password) {
      commands.push(['--password', password]);
    }
    if (commands.length === 0) return { elevated: false, method: 'cli', needsRestart: false };

    await runElevatedCliBatch({ exePath, commands, restartService: false });
    return { elevated: true, method: 'cli', needsRestart: false };
  }

  function buildInstallServiceScript({ exePath, isUnpacked, bootAutoStart = false }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');
    if (!isUnpacked) {
      throw new Error('当前内核为单文件版本，无法直接注册为轻匣统一目录服务。请在“内核管理”下载官方完整内核后再安装无人值守服务。');
    }
    const installDir = path.dirname(path.resolve(exePath));
    const binPathArg = `"\\"${path.resolve(exePath)}\\" --service"`;
    const regSubKey = `HKLM:\\Software\\${SERVICE_NAME}\\InstallState\\${SERVICE_NAME}`;
    const startArg = bootAutoStart ? 'auto' : 'demand';
    return [
      `$ErrorActionPreference = 'Stop'`,
      `$exe = ${ps.psQuote(path.resolve(exePath))}`,
      `$dir = ${ps.psQuote(installDir)}`,
      `if (-not (Test-Path -LiteralPath $exe)) { throw '找不到 RustDesk 可执行文件' }`,
      `$existingSvc = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
      `if ($null -ne $existingSvc -and $existingSvc.Status -ne 'Stopped') { Stop-Service -Name ${ps.psQuote(SERVICE_NAME)} -Force -ErrorAction SilentlyContinue }`,
      `& icacls $dir /grant '*S-1-5-19:(OI)(CI)(RX)' /grant '*S-1-5-18:(OI)(CI)(RX)' /Q | Out-Null`,
      `New-Item -Path ${ps.psQuote(regSubKey)} -Force | Out-Null`,
      `Set-ItemProperty -Path ${ps.psQuote(regSubKey)} -Name 'InstallLocation' -Value $dir`,
      `$binArg = ${ps.psQuote(binPathArg)}`,
      `if ($null -ne $existingSvc) {`,
      `  & sc.exe config ${ps.psQuote(SERVICE_NAME)} binPath= $binArg start= ${startArg} DisplayName= ${ps.psQuote(`${SERVICE_NAME} Service`)} | Out-Null`,
      `} else {`,
      `  & sc.exe create ${ps.psQuote(SERVICE_NAME)} binPath= $binArg start= ${startArg} DisplayName= ${ps.psQuote(`${SERVICE_NAME} Service`)} | Out-Null`,
      `}`,
      `if ($LASTEXITCODE -ne 0) { throw "注册 RustDesk 系统服务失败（sc 退出码 $LASTEXITCODE）" }`,
      ...SERVICE_ACL_LINES,
      `try { & netsh advfirewall firewall delete rule name='Qingxia RustDesk Inbound' 2>$null | Out-Null } catch {}`,
      `& netsh advfirewall firewall add rule name='Qingxia RustDesk Inbound' dir=in action=allow program="$exe" enable=yes profile=any | Out-Null`,
      `Start-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction Stop`,
      `$deadline = (Get-Date).AddSeconds(15)`,
      `do {`,
      `  $svc = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
      `  if ($null -ne $svc -and $svc.Status -eq 'Running') { break }`,
      `  Start-Sleep -Milliseconds 300`,
      `} while ((Get-Date) -lt $deadline)`,
      `if ($null -eq $svc -or $svc.Status -ne 'Running') { throw 'RustDesk 系统服务未能进入 Running 状态，请检查日志或安全软件拦截' }`,
    ].join('\r\n');
  }

  async function installAndStartService({ exePath, isUnpacked, bootAutoStart = false }) {
    const script = buildInstallServiceScript({ exePath, isUnpacked, bootAutoStart });
    await ps.runElevatedPowerShell(script, { timeout: 60000 });
  }

  async function setServiceStartMode(autoStart) {
    const startArg = autoStart ? 'auto' : 'demand';
    const script = [
      `$ErrorActionPreference = 'Stop'`,
      `$svc = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
      `if ($null -eq $svc) { throw '尚未安装 RustDesk 系统服务' }`,
      `& sc.exe config ${ps.psQuote(SERVICE_NAME)} start= ${startArg} | Out-Null`,
      `if ($LASTEXITCODE -ne 0) { throw "修改服务启动方式失败（sc 退出码 $LASTEXITCODE）" }`,
      ...SERVICE_ACL_LINES,
    ].join('\r\n');
    await ps.runElevatedPowerShell(script, { timeout: 30000 });
  }

  async function setDirectServer({ exePath, serviceInstalled, enabled }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');
    const val = enabled ? 'Y' : 'N';
    if (!serviceInstalled) {
      const tomlPath = writeUserTomlPatch({ 'direct-server': val });
      return { elevated: false, method: 'toml', needsRestart: true, tomlPath };
    }
    await runElevatedCliBatch({
      exePath,
      commands: [['--option', 'direct-server', val]],
      restartService: true,
      verifyOptions: [['direct-server', val]],
    });
    return { elevated: true, method: 'cli', needsRestart: false };
  }

  async function controlService(action) {
    const cmds = {
      start: `Start-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction Stop`,
      stop: `Stop-Service -Name ${ps.psQuote(SERVICE_NAME)} -Force -ErrorAction Stop`,
      restart: `Restart-Service -Name ${ps.psQuote(SERVICE_NAME)} -Force -ErrorAction Stop`,
    };
    const cmd = cmds[action];
    if (!cmd) throw new Error(`未知的服务控制指令：${action}`);
    // 服务 ACL 已允许交互登录用户启停时无需 UAC；失败再回退到提权
    try {
      await ps.runPowerShell(`$ErrorActionPreference = 'Stop'; ${cmd}`, { timeout: 25000 });
      return;
    } catch (_) {
      /* 回退提权 */
    }
    await ps.runElevatedPowerShell(`$ErrorActionPreference = 'Stop'\r\n${cmd}`, { timeout: 30000 });
  }

  // 仅清理属于插件指定 exePath 的伴随驻留进程（--tray / --server / --cm），绝不误杀外部安装或独立远控窗口。
  async function stopPluginCompanionProcesses(exePath) {
    if (!exePath) return { stoppedPids: [] };
    const expected = path.resolve(String(exePath)).toLowerCase();
    const script = [
      `$expected = ${ps.psQuote(expected)}`,
      `$killed = @()`,
      `$procs = Get-CimInstance Win32_Process -Filter "Name='rustdesk.exe'" -ErrorAction SilentlyContinue`,
      `foreach ($p in $procs) {`,
      `  $ep = ([string]$p.ExecutablePath).Trim().ToLowerInvariant()`,
      `  $cmd = [string]$p.CommandLine`,
      `  if ($ep -and ($ep -eq $expected) -and ($cmd -match '(?:^|\\s)(?:--tray|--server|--cm)(?:\\s|$)')) {`,
      `    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue`,
      `    $killed += [int]$p.ProcessId`,
      `  }`,
      `}`,
      `ConvertTo-Json -InputObject $killed -Compress`,
    ].join('; ');
    try {
      const raw = await ps.runPowerShell(script, { timeout: 12000 });
      const parsed = raw ? JSON.parse(raw) : [];
      const stoppedPids = Array.isArray(parsed)
        ? parsed.map(Number).filter(Number.isInteger)
        : (Number.isInteger(Number(parsed)) ? [Number(parsed)] : []);
      return { stoppedPids };
    } catch (_) {
      return { stoppedPids: [] };
    }
  }

  // 退出时用：仅尝试不提权停止服务，绝不弹 UAC，失败只返回原因
  async function stopServiceNonElevated(exePath = '') {
    try {
      await ps.runPowerShell(`Stop-Service -Name ${ps.psQuote(SERVICE_NAME)} -Force -ErrorAction Stop`, { timeout: 25000 });
      if (exePath) await stopPluginCompanionProcesses(exePath);
      return { stopped: true };
    } catch (error) {
      return { stopped: false, reason: error && error.message ? error.message : String(error) };
    }
  }

  async function uninstallService({ exePath }) {
    const regSubKey = `HKLM:\\Software\\${SERVICE_NAME}\\InstallState\\${SERVICE_NAME}`;
    const installDir = exePath ? path.dirname(path.resolve(exePath)) : '';
    const lines = [
      `$ErrorActionPreference = 'Stop'`,
      `$svc = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
      `if ($null -ne $svc -and $svc.Status -ne 'Stopped') { Stop-Service -Name ${ps.psQuote(SERVICE_NAME)} -Force -ErrorAction SilentlyContinue }`,
      `Start-Sleep -Milliseconds 400`,
      `$remain = Get-Service -Name ${ps.psQuote(SERVICE_NAME)} -ErrorAction SilentlyContinue`,
      `if ($null -ne $remain) { & sc.exe delete ${ps.psQuote(SERVICE_NAME)} | Out-Null }`,
      `try { & netsh advfirewall firewall delete rule name='Qingxia RustDesk Inbound' 2>$null | Out-Null } catch {}`,
    ];
    if (installDir) {
      lines.push(
        `$regDir = (Get-ItemProperty -Path ${ps.psQuote(regSubKey)} -Name 'InstallLocation' -ErrorAction SilentlyContinue).InstallLocation`,
        `if ($regDir -and ($regDir.TrimEnd('\\').ToLowerInvariant() -eq ${ps.psQuote(installDir.toLowerCase())})) {`,
        `  Remove-ItemProperty -Path ${ps.psQuote(regSubKey)} -Name 'InstallLocation' -ErrorAction SilentlyContinue`,
        `}`,
      );
    }
    await ps.runElevatedPowerShell(lines.join('\r\n'), { timeout: 45000 });
    if (exePath) await stopPluginCompanionProcesses(exePath);
  }

  function startManagedPortable({ exePath }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');
    const child = spawnImpl(exePath, ['--tray'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    if (!child || !child.pid) {
      throw new Error('启动 RustDesk 便携进程失败');
    }
    child.unref();
    const record = {
      pid: child.pid,
      exePath: path.resolve(exePath),
      startedAt: new Date().toISOString(),
    };
    writeManagedRecord(record);
    return record;
  }

  async function stopManagedPortable() {
    const record = readManagedRecord();
    if (!record || !Number.isInteger(record.pid)) {
      clearManagedRecord();
      return { stopped: false, reason: 'none' };
    }
    const script = [
      `$proc = Get-CimInstance Win32_Process -Filter "ProcessId = ${Number(record.pid)}" -ErrorAction SilentlyContinue`,
      `if ($null -eq $proc) { 'GONE'; exit 0 }`,
      `$actual = [string]$proc.ExecutablePath`,
      `$expected = ${ps.psQuote(record.exePath || '')}`,
      `if ($actual -and $expected -and ($actual.ToLowerInvariant() -ne $expected.ToLowerInvariant())) { throw 'PID 已被其他程序复用，拒绝误杀进程' }`,
      `if ([string]$proc.Name -notlike '*rustdesk*') { throw '目标进程不是 RustDesk，拒绝终止' }`,
      `Stop-Process -Id ${Number(record.pid)} -Force -ErrorAction Stop`,
      `'STOPPED'`,
    ].join('; ');
    try {
      await ps.runPowerShell(script, { timeout: 10000 });
      clearManagedRecord();
      return { stopped: true, pid: record.pid };
    } catch (error) {
      throw new Error(`停止插件托管的 RustDesk 进程（PID ${record.pid}）失败：${error.message}`);
    }
  }

  function launchConnect({ exePath, id, mode = 'connect' }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');
    const cleanId = normalizePeerId(id);
    if (!cleanId) throw new Error('请输入有效的目标设备 ID');
    const flag = mode === 'file-transfer' ? '--file-transfer' : '--connect';
    const child = spawnImpl(exePath, [flag, cleanId], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    if (!child || !child.pid) {
      throw new Error('拉起 RustDesk 远程连接窗口失败');
    }
    child.unref();
    return { pid: child.pid, id: cleanId, mode };
  }

  function launchNativeGui({ exePath }) {
    if (!exePath) throw new Error('未找到可用的 RustDesk 内核');
    const child = spawnImpl(exePath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    if (!child || !child.pid) {
      throw new Error('打开 RustDesk 原生窗口失败');
    }
    child.unref();
    return { pid: child.pid };
  }

  return {
    managedStatePath,
    readManagedRecord,
    clearManagedRecord,
    queryEnvironment,
    readTomlConfigSnapshot,
    readServerConnectionSnapshot,
    queryCliSnapshot,
    scanHistoricalPeers,
    applyServerConfig,
    applySecurityConfig,
    installAndStartService,
    buildInstallServiceScript,
    setServiceStartMode,
    setDirectServer,
    controlService,
    stopServiceNonElevated,
    stopPluginCompanionProcesses,
    uninstallService,
    startManagedPortable,
    stopManagedPortable,
    launchConnect,
    launchNativeGui,
  };
}

module.exports = {
  SERVICE_NAME,
  isCliPrivilegeNotice,
  extractExecutableFromPathName,
  createRuntime,
};
