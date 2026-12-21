'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { isIPv4 } = require('node:net');
const { URL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');

const version = 'v2.6.4';
const releases = {
  x86_64: '27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84',
  aarch64: '37023f8a3451c9234b17ee2089a03dc344ce90d803b5b359cb6c46682b0549b4',
  arm64: '37023f8a3451c9234b17ee2089a03dc344ce90d803b5b359cb6c46682b0549b4',
};
const architecture = os.machine();
const variant = architecture === 'x86_64' ? architecture : 'arm64';
const archiveRoot = 'easytier-windows-' + variant;
const systemDir = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const powershell = path.join(systemDir, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const worker = path.join(__dirname, 'worker.ps1');
const quote = (value) => "'" + String(value).replace(/'/g, "''") + "'";
const encode = (value) => Buffer.from(value, 'utf16le').toString('base64');

function run(file, args, { input, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 ** 2, ...options },
      (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function ps(code, options) {
  return run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(code)], options);
}

async function readText(file) {
  try { return await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function readJson(file) {
  const value = await readText(file);
  return value === null ? null : JSON.parse(value);
}

async function writeJson(file, value) {
  const pending = file + '.' + randomUUID();
  try {
    await fs.writeFile(pending, JSON.stringify(value), { flag: 'wx' });
    await fs.rename(pending, file);
  } finally {
    await fs.rm(pending, { force: true });
  }
}

function normalizeConfig(raw) {
  const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
  const hostname = typeof raw?.hostname === 'string' ? raw.hostname.trim() : '';
  const peer = typeof raw?.peer === 'string' ? raw.peer.trim() : '';
  const ipv4 = typeof raw?.ipv4 === 'string' ? raw.ipv4.trim() : '';
  const secret = typeof raw?.secret === 'string' ? raw.secret : '';
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('请输入有效的网络名称。');
  if (hostname.length > 80 || /[\u0000-\u001f\u007f]/.test(hostname)) throw new Error('本机节点名称含无效字符或超出长度限制。');
  if (secret.length > 1024 || /[\u0000-\u001f\u007f]/.test(secret)) throw new Error('网络密钥含无效字符或超出长度限制。');
  try {
    const address = new URL(peer);
    if (peer.length > 512 || /[\s,\u0000-\u001f\u007f]/.test(peer) ||
        !['tcp:', 'udp:', 'quic:', 'ws:', 'wss:'].includes(address.protocol) ||
        !address.hostname || address.port === '0' || (!address.port && !['ws:', 'wss:'].includes(address.protocol)) ||
        address.username || address.password || address.hash) throw new Error();
  } catch {
    throw new Error('请输入有效的节点地址，例如 tcp://服务器地址:11010。');
  }
  if (ipv4) {
    const [address, prefix, extra] = ipv4.split('/');
    if (!isIPv4(address) || address === '0.0.0.0' || extra !== undefined ||
        (prefix !== undefined && !/^(?:[1-9]|[12]\d|3[0-2])$/.test(prefix))) throw new Error('虚拟 IPv4 格式有误，例如 10.126.126.12/24。');
  }
  return { name, hostname, peer, ipv4, kcp: raw.kcp === true, ipv6: raw.ipv6 !== false, secret };
}

function parsePeers(stdout) {
  const rows = JSON.parse(stdout);
  if (!Array.isArray(rows) || !rows.some((row) => row?.cost === 'Local')) throw new Error('EasyTier 节点状态格式不符。');
  const local = rows.find((row) => row.cost === 'Local');
  return {
    ip: isIPv4(local.ipv4) && local.ipv4 !== '0.0.0.0' ? local.ipv4 : '',
    peers: rows.filter((row) => row && row.cost !== 'Local').map((row) => {
      const value = Number(row.lat_ms);
      const cost = String(row.cost ?? '');
      return {
        name: row.hostname || '节点 ' + (row.id || ''),
        ip: isIPv4(row.ipv4) && row.ipv4 !== '0.0.0.0' ? row.ipv4 : '',
        link: /^(p2p|direct|1)$/i.test(cost) ? '直连' : (/relay|^\d+$/i.test(cost) ? '中继' : '—'),
        delay: Number.isFinite(value) && value > 0 ? value : null,
      };
    }),
  };
}

async function protect(secret, psFn = ps) {
  try {
    return await psFn(
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
      "$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
      "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($raw,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))",
      { input: Buffer.from(secret, 'utf8').toString('base64') },
    );
  } catch { throw new Error('Windows 无法保护组网密钥。'); }
}

function normalizeProcessName(value) {
  return String(value || '').trim().replace(/\.exe$/i, '').toLowerCase();
}

function sanitizePsError(error) {
  const raw = String(error?.stderr || error?.message || error || '')
    .replace(/\u0000/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ');
  return raw
    .replace(/Command failed:\s*[^\r\n]*/gi, '')
    .replace(/-EncodedCommand\s+[A-Za-z0-9+/=]+/gi, '-EncodedCommand <...>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function matchesProcessSnapshot(record, snapshot, expectedName = '') {
  if (!snapshot || !snapshot.exists) return false;
  const targetName = normalizeProcessName(record.name || expectedName);
  const actualName = normalizeProcessName(snapshot.name);
  if (targetName && actualName && actualName !== targetName) return false;
  if (typeof snapshot.startTicks === 'string' && /^\d+$/.test(snapshot.startTicks)) {
    return snapshot.startTicks === record.ticks;
  }
  if (typeof snapshot.cimTicks === 'string' && /^\d+$/.test(snapshot.cimTicks)) {
    if (typeof record.cimTicks === 'string' && /^\d+$/.test(record.cimTicks)) {
      return snapshot.cimTicks === record.cimTicks;
    }
    const a = BigInt(snapshot.cimTicks);
    const b = BigInt(record.ticks);
    const diff = a >= b ? a - b : b - a;
    return diff <= 10000n;
  }
  return null;
}

async function processMatches(record, expectedName = '') {
  if (!record) return false;
  if (!Number.isSafeInteger(record.pid) || record.pid < 1 || !/^\d+$/.test(record.ticks) ||
      (record.cimTicks !== undefined && record.cimTicks !== '' &&
       (typeof record.cimTicks !== 'string' || !/^\d+$/.test(record.cimTicks)))) {
    throw new Error('进程记录无效。');
  }
  try {
    const pid = record.pid;
    const raw = await ps(
      "$ErrorActionPreference='Stop'; " +
      `$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; ` +
      `$cim=$null; try { $cim=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue } catch {}; ` +
      "if(-not $p -and -not $cim){'{\"exists\":false}'; exit 0}; " +
      "$name=''; if($p){try{$name=[string]$p.ProcessName}catch{}}; if(-not $name -and $cim -and $cim.Name){$name=[string]$cim.Name}; " +
      "$startTicks=''; if($p){try{$startTicks=$p.StartTime.ToUniversalTime().Ticks.ToString()}catch{}}; " +
      "$cimTicks=''; if($cim -and $cim.CreationDate){try{$cimTicks=$cim.CreationDate.ToUniversalTime().Ticks.ToString()}catch{}}; " +
      "@{exists=$true;name=$name;startTicks=$startTicks;cimTicks=$cimTicks}|ConvertTo-Json -Compress",
    );
    const snapshot = raw ? JSON.parse(raw) : { exists: false };
    const matched = matchesProcessSnapshot(record, snapshot, expectedName);
    if (matched === null) throw new Error('无法读取目标进程启动时间');
    return matched;
  } catch (error) {
    const detail = sanitizePsError(error);
    throw new Error(detail ? '无法核验遗留 EasyTier 进程：' + detail : '无法核验遗留 EasyTier 进程。');
  }
}

function resolveOwnerTarget(proc = process) {
  if (proc?.type === 'renderer' && Number.isSafeInteger(proc.ppid) && proc.ppid > 0) {
    return { pid: proc.ppid, fallbackPid: proc.pid, requireSameName: true };
  }
  return { pid: proc.pid, fallbackPid: proc.pid, requireSameName: false };
}

function createService(dataDir, setBusy = () => {}, deps = {}) {
  const runtime = {
    run: deps.run || run,
    ps: deps.ps || ps,
    processMatches: deps.processMatches || processMatches,
    resolveOwnerTarget: deps.resolveOwnerTarget || resolveOwnerTarget,
  };
  const configPath = path.join(dataDir, 'config.json');
  const activePath = path.join(dataDir, 'active.json');
  const logPath = path.join(dataDir, 'events.json');
  const kernel = path.join(dataDir, 'kernel', version + '-' + variant);
  const core = path.join(kernel, 'easytier-core.exe');
  const cli = path.join(kernel, 'easytier-cli.exe');
  const runPath = (id) => path.join(dataDir, 'run', id);
  let pending;
  let ticket;
  let closing = false;
  let downloadController;
  let polling;
  let pollingTicket;
  let lastLive = null;
  let restorePromise = null;
  let logDirty = false;
  let logFlushing = null;
  let phase = 'stopped';
  let message = '';
  let network = '';
  const log = [];

  function persistLog() {
    logDirty = true;
    if (logFlushing) return logFlushing;
    logFlushing = (async () => {
      while (logDirty) {
        logDirty = false;
        try {
          await fs.mkdir(dataDir, { recursive: true });
          await writeJson(logPath, log.slice(-60));
        } catch {
          // ignore log persistence failure
        }
      }
    })().finally(() => { logFlushing = null; });
    return logFlushing;
  }

  function note(value) {
    log.push({ time: new Date().toISOString(), text: value });
    while (log.length > 60) log.shift();
    persistLog();
  }

  function update(next, detail = '') {
    phase = next;
    message = detail;
    if (detail) note(detail);
  }

  async function prepare() {
    if (process.platform !== 'win32' || !releases[architecture]) throw new Error('此插件支持 Windows x64 和 ARM64。');
    await fs.mkdir(dataDir, { recursive: true });
  }

  function exclusive(work) {
    if (closing) return Promise.reject(new Error('插件正在退出。'));
    if (pending) return Promise.reject(new Error('另一项操作正在进行。'));
    pending = Promise.resolve().then(work).finally(() => { pending = undefined; });
    return pending;
  }

  async function kernelReady() {
    return (await Promise.all([core, cli, path.join(kernel, 'wintun.dll')]
      .map((file) => fs.stat(file).then((value) => value.isFile() && value.size > 0, () => false)))).every(Boolean);
  }

  async function installPackage(selectedZip) {
    await prepare();
    await ensureRestored();
    if (await kernelReady()) return;
    const base = path.dirname(kernel);
    await fs.mkdir(base, { recursive: true });
    const staging = await fs.mkdtemp(path.join(base, 'download-'));
    const zip = path.join(staging, 'kernel.zip');
    try {
      if (selectedZip) {
        if (!(await fs.stat(selectedZip)).isFile()) throw new Error('请选择官方 Windows 内核 ZIP。');
        await fs.copyFile(selectedZip, zip);
      } else {
        downloadController = new AbortController();
        const download = 'https://github.com/EasyTier/EasyTier/releases/download/' + version + '/' + archiveRoot + '-' + version + '.zip';
        try {
          await runtime.run(path.join(systemDir, 'curl.exe'), ['--fail', '--silent', '--show-error', '--location',
            '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '20', '--max-time', '210',
            '--output', zip, download], { timeout: 215000, signal: downloadController.signal });
        } catch { throw new Error('下载 EasyTier 内核失败，可在连接配置中导入官方 ZIP。'); }
      }
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(zip)) hash.update(chunk);
      if (hash.digest('hex') !== releases[architecture]) throw new Error('ZIP 校验失败，请选择对应架构的 EasyTier ' + version + ' 官方 CLI 压缩包。');
      const extract = path.join(staging, 'unpacked');
      await runtime.ps("$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
        "[IO.Compression.ZipFile]::ExtractToDirectory(" + quote(zip) + ',' + quote(extract) + ')', { timeout: 30000 });
      await fs.rename(path.join(extract, archiveRoot), kernel);
      if (!(await kernelReady())) throw new Error('官方 ZIP 缺少必要内核文件。');
      note('EasyTier ' + version + ' 内核已通过 SHA-256 校验。');
    } finally {
      downloadController = undefined;
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  async function config() {
    const saved = await readJson(configPath);
    if (!saved) {
      return { name: '', hostname: '', peer: '', ipv4: '', kcp: false, ipv6: true, autoConnect: false, hasSecret: false };
    }
    const { protectedSecret, ...rest } = saved;
    return {
      name: typeof rest.name === 'string' ? rest.name : '',
      hostname: typeof rest.hostname === 'string' ? rest.hostname : '',
      peer: typeof rest.peer === 'string' ? rest.peer : '',
      ipv4: typeof rest.ipv4 === 'string' ? rest.ipv4 : '',
      kcp: rest.kcp === true,
      ipv6: rest.ipv6 !== false,
      autoConnect: rest.autoConnect === true,
      hasSecret: Boolean(protectedSecret),
    };
  }

  function save(raw) {
    return exclusive(async () => {
      await prepare();
      await ensureRestored();
      const { secret, ...fields } = normalizeConfig(raw);
      const existing = await readJson(configPath);
      const protectedSecret = secret ? await protect(secret, runtime.ps) :
        (raw.keepSecret && existing?.name === fields.name ? existing.protectedSecret : null);
      if (!protectedSecret) throw new Error('请输入网络密钥。');
      const autoConnect = typeof raw?.autoConnect === 'boolean'
        ? raw.autoConnect
        : existing?.autoConnect === true;
      await writeJson(configPath, { ...fields, autoConnect, protectedSecret });
      note('连接配置已保存。');
      await logFlushing?.catch(() => {});
      return config();
    });
  }

  function setAutoConnect(enabled) {
    return exclusive(async () => {
      await prepare();
      await ensureRestored();
      const next = Boolean(enabled);
      const existing = await readJson(configPath);
      const base = existing && typeof existing === 'object' ? existing : {};
      await writeJson(configPath, { ...base, autoConnect: next });
      note(next ? '已开启启动插件时自动连接。' : '已关闭启动插件时自动连接。');
      await logFlushing?.catch(() => {});
      return config();
    });
  }

  async function stopRun(current, wait = 15000) {
    await fs.writeFile(path.join(current.dir, 'stop'), '');
    if (!current.launching && !current.launched) return;
    const end = Date.now() + wait;
    while (await readText(path.join(current.dir, 'done')) === null) {
      if (Date.now() >= end) throw new Error('暂未确认 EasyTier 已停止，请重试断开。');
      await delay(180);
    }
  }

  async function removeActiveIfMatch(id) {
    try {
      const active = await readJson(activePath);
      if (active?.id === id) await fs.rm(activePath, { force: true });
    } catch {
      // ignore
    }
  }

  async function clearTicket(current) {
    await removeActiveIfMatch(current.id);
    if (ticket === current) {
      ticket = undefined;
      lastLive = null;
    }
  }

  async function pruneRuns(keepId) {
    try {
      const runRoot = path.join(dataDir, 'run');
      const entries = await fs.readdir(runRoot, { withFileTypes: true });
      const completed = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name === keepId || entry.name === ticket?.id) continue;
        const dir = path.join(runRoot, entry.name);
        try {
          const stat = await fs.stat(path.join(dir, 'done'));
          if (stat.isFile()) completed.push({ dir, mtimeMs: stat.mtimeMs });
        } catch {
          // skip active or incomplete run dirs
        }
      }
      completed.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const old of completed.slice(10)) {
        await fs.rm(old.dir, { recursive: true, force: true }).catch(() => {});
      }
    } catch {
      // ignore missing run dir or cleanup failure
    }
  }

  function workerError(value) {
    const text = String(value || '').trim();
    if (text.startsWith('core-exit:')) return 'EasyTier 内核已退出，退出码 ' + text.slice(10) + '。';
    if (text === 'rpc-timeout') return 'EasyTier 内核启动超时，未监听管理端口，请检查网络及节点配置。';
    return 'EasyTier 未能启动，请检查虚拟网卡权限及节点配置。';
  }

  function doneMessage(reason) {
    if (reason === 'owner-exit') return '宿主进程已退出，EasyTier 已停止。';
    return 'EasyTier 已停止。';
  }

  async function finishCompletedRun(id, dir, doneText) {
    const errorText = await readText(path.join(dir, 'error'));
    await removeActiveIfMatch(id);
    const reason = doneText.trim();
    if (errorText && errorText.trim()) {
      update('stopped', workerError(errorText.trim()));
    } else if (reason === 'owner-exit') {
      note('上次连接随宿主进程退出而停止。');
    }
    await pruneRuns(id);
    await logFlushing?.catch(() => {});
  }

  function ensureRestored() {
    if (!restorePromise) restorePromise = doRestore();
    return restorePromise;
  }

  async function doRestore() {
    try {
      const savedLog = await readJson(logPath);
      if (Array.isArray(savedLog)) {
        const valid = savedLog
          .filter((entry) => entry && typeof entry.time === 'string' && typeof entry.text === 'string')
          .map((entry) => ({ time: entry.time, text: entry.text }));
        log.splice(0, log.length, ...valid, ...log);
        while (log.length > 60) log.shift();
      }
    } catch {
      // ignore invalid or missing events.json
    }

    let previous = null;
    try {
      previous = await readJson(activePath);
    } catch {
      return;
    }
    if (!previous || typeof previous.id !== 'string' || !/^[a-f0-9-]{36}$/.test(previous.id)) return;

    const previousDir = runPath(previous.id);
    let doneText = await readText(path.join(previousDir, 'done'));
    if (doneText !== null) {
      await finishCompletedRun(previous.id, previousDir, doneText);
      return;
    }

    const stopExists = (await readText(path.join(previousDir, 'stop'))) !== null;
    const oldWorker = await readJson(path.join(previousDir, 'worker.json')).catch(() => null);
    let oldCore = await readJson(path.join(previousDir, 'core.json')).catch(() => null);
    let ready = await readJson(path.join(previousDir, 'ready.json')).catch(() => null);
    const workerAlive = oldWorker
      ? await runtime.processMatches(oldWorker, 'powershell').catch(() => false)
      : false;

    if (stopExists) {
      if (workerAlive && closing) {
        ticket = { id: previous.id, dir: previousDir, launched: true };
        if (ready && Number.isInteger(ready.port) && ready.port > 0) ticket.rpc = ready;
      }
      return;
    }

    if (workerAlive) {
      if (!ready && !closing && Date.now() - Number(previous.created || 0) < 30000) {
        const deadline = Date.now() + 5000;
        while (!closing && Date.now() < deadline) {
          await delay(200);
          if (closing) break;
          doneText = await readText(path.join(previousDir, 'done'));
          if (doneText !== null) break;
          ready = await readJson(path.join(previousDir, 'ready.json')).catch(() => null);
          if (!oldCore) oldCore = await readJson(path.join(previousDir, 'core.json')).catch(() => null);
          if (ready && oldCore) break;
        }
        if (doneText !== null) {
          await finishCompletedRun(previous.id, previousDir, doneText);
          return;
        }
      }

      const coreAlive = oldCore
        ? await runtime.processMatches(oldCore, 'easytier-core').catch(() => false)
        : false;
      if (ready && Number.isInteger(ready.port) && ready.port > 0 && coreAlive) {
        ticket = { id: previous.id, dir: previousDir, launched: true, rpc: ready };
        const savedCfg = await readJson(configPath).catch(() => null);
        network = (typeof previous.network === 'string' && previous.network) || savedCfg?.name || '';
        phase = 'running';
        message = '';
        lastLive = null;
        note('检测到后台运行中的 EasyTier 连接，已自动恢复。');
        await pruneRuns(previous.id);
        await logFlushing?.catch(() => {});
        return;
      }
      if (closing) {
        ticket = { id: previous.id, dir: previousDir, launched: true };
      }
      return;
    }

    const createdAt = Number(previous.created);
    const staleWithoutWorker = Number.isFinite(createdAt) ? Date.now() - createdAt >= 95000 : true;
    const coreStillAlive = oldCore
      ? await runtime.processMatches(oldCore, 'easytier-core').catch(() => true)
      : false;
    if ((oldWorker || staleWithoutWorker) && !coreStillAlive) {
      await removeActiveIfMatch(previous.id);
      await pruneRuns(previous.id);
    }
  }

  async function recover() {
    const previous = await readJson(activePath);
    if (!previous) return;
    if (!/^[a-f0-9-]{36}$/.test(previous.id)) throw new Error('插件进程记录无效。');
    const previousDir = runPath(previous.id);
    if (await readText(path.join(previousDir, 'done')) === null) {
      const oldWorker = await readJson(path.join(previousDir, 'worker.json'));
      if (await runtime.processMatches(oldWorker, 'powershell') || (!oldWorker && Date.now() - previous.created < 95000)) {
        throw new Error('已有本插件实例正在启动、运行或退出，请稍后重试。');
      }
      if (await runtime.processMatches(await readJson(path.join(previousDir, 'core.json')), 'easytier-core')) {
        throw new Error('检测到上次异常退出遗留的 EasyTier 内核，请先结束该插件实例或重启 Windows。');
      }
      try { await stopRun({ dir: previousDir }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await fs.rm(activePath, { force: true });
  }

  async function launch(current) {
    const target = runtime.resolveOwnerTarget();
    const pid = Number.isSafeInteger(target?.pid) && target.pid > 0 ? target.pid : process.pid;
    const fallbackPid = Number.isSafeInteger(target?.fallbackPid) && target.fallbackPid > 0 ? target.fallbackPid : process.pid;
    const prefix = '& ' + quote(worker) + ' ' + quote(current.dir) + ' ' + quote(core);
    const lookupParent = pid !== fallbackPid
      ? `try{$parent=Get-Process -Id ${pid} -ErrorAction Stop; if(${target?.requireSameName ? '$parent.ProcessName -eq $self.ProcessName' : '$true'}){$owner=$parent}}catch{}; `
      : '';
    const launch = "$ErrorActionPreference='Stop'; " +
      "$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); " +
      `$self=Get-Process -Id ${fallbackPid}; $owner=$self; ` +
      lookupParent +
      "$ticks=$owner.StartTime.ToUniversalTime().Ticks.ToString(); " +
      "$cmd=" + quote(prefix) + "+' '+$owner.Id+' '+$ticks; " +
      "$encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd)); " +
      "$options=@{FilePath=" + quote(powershell) + ";ArgumentList=('-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+$encoded);WindowStyle='Hidden';PassThru=$true}; " +
      "if(!$admin){$options.Verb='RunAs'}; (Start-Process @options).Id";
    current.launching = true;
    try {
      setBusy(true);
      await runtime.ps(launch, { timeout: 90000 });
      current.launched = true;
    } catch {
      throw new Error('EasyTier 管理员授权未完成，请重新连接。');
    } finally {
      current.launching = false;
      setBusy(false);
    }
  }

  function connect() {
    return exclusive(async () => {
      await prepare();
      await ensureRestored();
      if (ticket) throw new Error('请先断开当前连接。');
      const saved = await readJson(configPath);
      if (!saved?.protectedSecret) throw new Error('请先保存网络名称、密钥和节点地址。');
      await recover();
      if (!(await kernelReady())) {
        update('downloading', '正在下载并校验 EasyTier 内核…');
        try { await installPackage(); }
        catch (error) { update('stopped', error.message); throw error; }
      }
      if (closing) throw new Error('插件正在退出。');
      const id = randomUUID();
      const current = { id, dir: runPath(id) };
      await fs.mkdir(current.dir, { recursive: true });
      await writeJson(path.join(current.dir, 'request.json'), saved);
      await fs.writeFile(activePath, JSON.stringify({ id, created: Date.now(), network: saved.name }), { flag: 'wx' });
      ticket = current;
      lastLive = null;
      network = saved.name;
      await pruneRuns(id);
      update('starting', '正在启动 EasyTier…');
      try {
        await launch(current);
        const end = Date.now() + 26000;
        while (!(current.rpc = await readJson(path.join(current.dir, 'ready.json')))) {
          if (closing) throw new Error('插件正在退出。');
          const failure = await readText(path.join(current.dir, 'error'));
          if (failure || Date.now() >= end) throw new Error(workerError(failure));
          await delay(170);
        }
        update('running', 'EasyTier 内核已启动。');
      } catch (error) {
        try { await stopRun(current); }
        catch (stopError) { update('error', stopError.message); throw stopError; }
        await clearTicket(current);
        update('stopped', error.message);
        throw error;
      }
    });
  }

  async function disconnect() {
    await ensureRestored();
    if (!ticket) return;
    const current = ticket;
    update('stopping', '正在断开连接…');
    try { await stopRun(current); }
    catch (error) { update('error', error.message); throw error; }
    await clearTicket(current);
    network = '';
    update('stopped', '已断开连接。');
    await logFlushing?.catch(() => {});
  }

  async function checkStopped(current) {
    const doneReason = await readText(path.join(current.dir, 'done'));
    if (doneReason === null) return false;
    const error = await readText(path.join(current.dir, 'error'));
    if (ticket === current && ['running', 'error'].includes(phase)) {
      await clearTicket(current);
      update('stopped', error && error.trim() ? workerError(error.trim()) : doneMessage(doneReason.trim()));
      await logFlushing?.catch(() => {});
    }
    return true;
  }

  async function status(options = {}) {
    await ensureRestored();
    const current = ticket;
    const snapshot = (fields = {}) => ({ phase, message, network, ip: '', peers: [], ...fields });
    if (!current || !['running', 'error'].includes(phase)) return snapshot();
    const lightweight = Boolean(options?.lightweight);
    if (lightweight) {
      if (await checkStopped(current)) return snapshot();
      if (phase !== 'running') return snapshot();
      return lastLive ? snapshot(lastLive) : snapshot({ phase: 'waiting', message: '' });
    }
    if (polling && pollingTicket === current) return polling;
    pollingTicket = current;
    const request = (async () => {
      if (await checkStopped(current)) return snapshot();
      if (phase !== 'running') return snapshot();
      try {
        const result = parsePeers(await runtime.run(cli, ['-p', '127.0.0.1:' + current.rpc.port, '-o', 'json', 'peer'], { timeout: 5000 }));
        if (ticket !== current || phase !== 'running') return snapshot();
        const next = !result.ip ? 'waiting' : result.peers.length ? 'connected' : 'ready';
        lastLive = { ...result, phase: next, message: result.ip ? '' : '正在等待分配虚拟 IP…' };
        return snapshot(lastLive);
      } catch {
        if (ticket !== current || phase !== 'running') return snapshot();
        return snapshot({ phase: 'waiting', message: '暂未读取到 EasyTier 节点状态。' });
      }
    })();
    polling = request.finally(() => { if (pollingTicket === current) { polling = undefined; pollingTicket = undefined; } });
    return polling;
  }

  return {
    config, save, setAutoConnect, connect, status, kernelReady, log: () => log.slice(),
    install: (zip) => exclusive(() => installPackage(zip)),
    disconnect: () => exclusive(disconnect),
    resume: () => { closing = false; },
    async shutdown() {
      closing = true;
      downloadController?.abort();
      await ensureRestored().catch(() => {});
      if (ticket) await fs.writeFile(path.join(ticket.dir, 'stop'), '').catch(() => {});
      await pending?.catch(() => {});
      try {
        await disconnect();
        await logFlushing?.catch(() => {});
      } catch (error) {
        closing = false;
        throw error;
      }
    },
  };
}

module.exports = { createService, normalizeConfig, parsePeers, matchesProcessSnapshot, normalizeProcessName, processMatches, resolveOwnerTarget, version, variant };
