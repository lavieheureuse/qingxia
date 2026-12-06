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

async function protect(secret) {
  try {
    return await ps(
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

function createService(dataDir, setBusy = () => {}) {
  const configPath = path.join(dataDir, 'config.json');
  const activePath = path.join(dataDir, 'active.json');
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
  let phase = 'stopped';
  let message = '';
  let network = '';
  const log = [];

  function note(value) {
    log.push({ time: new Date().toISOString(), text: value });
    if (log.length > 60) log.shift();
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
          await run(path.join(systemDir, 'curl.exe'), ['--fail', '--silent', '--show-error', '--location',
            '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '20', '--max-time', '210',
            '--output', zip, download], { timeout: 215000, signal: downloadController.signal });
        } catch { throw new Error('下载 EasyTier 内核失败，可在连接配置中导入官方 ZIP。'); }
      }
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(zip)) hash.update(chunk);
      if (hash.digest('hex') !== releases[architecture]) throw new Error('ZIP 校验失败，请选择对应架构的 EasyTier ' + version + ' 官方 CLI 压缩包。');
      const extract = path.join(staging, 'unpacked');
      await ps("$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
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
    if (!saved) return { name: '', hostname: '', peer: '', ipv4: '', kcp: false, ipv6: true, hasSecret: false };
    const { protectedSecret, hostname = '', ...publicFields } = saved;
    return { ...publicFields, hostname, hasSecret: Boolean(protectedSecret) };
  }

  function save(raw) {
    return exclusive(async () => {
      await prepare();
      const { secret, ...fields } = normalizeConfig(raw);
      const existing = await readJson(configPath);
      const protectedSecret = secret ? await protect(secret) :
        (raw.keepSecret && existing?.name === fields.name ? existing.protectedSecret : null);
      if (!protectedSecret) throw new Error('请输入网络密钥。');
      await writeJson(configPath, { ...fields, protectedSecret });
      note('连接配置已保存。');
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

  async function clearTicket(current) {
    const active = await readJson(activePath);
    if (active?.id === current.id) await fs.rm(activePath, { force: true });
    if (ticket === current) ticket = undefined;
  }

  async function recover() {
    const previous = await readJson(activePath);
    if (!previous) return;
    if (!/^[a-f0-9-]{36}$/.test(previous.id)) throw new Error('插件进程记录无效。');
    const previousDir = runPath(previous.id);
    if (await readText(path.join(previousDir, 'done')) === null) {
      const oldWorker = await readJson(path.join(previousDir, 'worker.json'));
      if (await processMatches(oldWorker, 'powershell') || (!oldWorker && Date.now() - previous.created < 95000)) {
        throw new Error('已有本插件实例正在启动、运行或退出，请稍后重试。');
      }
      if (await processMatches(await readJson(path.join(previousDir, 'core.json')), 'easytier-core')) {
        throw new Error('检测到上次异常退出遗留的 EasyTier 内核，请先结束该插件实例或重启 Windows。');
      }
      try { await stopRun({ dir: previousDir }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await fs.rm(activePath, { force: true });
  }

  async function launch(current) {
    const command = "& " + quote(worker) + ' ' + quote(current.dir) + ' ' + quote(core) + ' ' + process.pid + ' ';
    const launch = "$ErrorActionPreference='Stop'; " +
      "$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); " +
      "$ticks=(Get-Process -Id " + process.pid + ").StartTime.ToUniversalTime().Ticks.ToString(); " +
      "$encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes(" + quote(command) + "+$ticks)); " +
      "$options=@{FilePath=" + quote(powershell) + ";ArgumentList=('-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand '+$encoded);WindowStyle='Hidden';PassThru=$true}; " +
      "if(!$admin){$options.Verb='RunAs'}; (Start-Process @options).Id";
    current.launching = true;
    try {
      setBusy(true);
      await ps(launch, { timeout: 90000 });
      current.launched = true;
    } catch {
      throw new Error('EasyTier 管理员授权未完成，请重新连接。');
    } finally {
      current.launching = false;
      setBusy(false);
    }
  }

  function workerError(value) {
    if (value?.startsWith('core-exit:')) return 'EasyTier 内核已退出，退出码 ' + value.slice(10) + '。';
    return 'EasyTier 未能启动，请检查虚拟网卡权限及节点配置。';
  }

  function connect() {
    return exclusive(async () => {
      await prepare();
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
      await fs.writeFile(activePath, JSON.stringify({ id, created: Date.now() }), { flag: 'wx' });
      ticket = current;
      network = saved.name;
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
    if (!ticket) return;
    const current = ticket;
    update('stopping', '正在断开连接…');
    try { await stopRun(current); }
    catch (error) { update('error', error.message); throw error; }
    await clearTicket(current);
    network = '';
    update('stopped', '已断开连接。');
  }

  function status() {
    const current = ticket;
    const snapshot = (fields = {}) => ({ phase, message, network, ip: '', peers: [], ...fields });
    if (!current || !['running', 'error'].includes(phase)) return Promise.resolve(snapshot());
    if (polling && pollingTicket === current) return polling;
    pollingTicket = current;
    const request = (async () => {
      if (await readText(path.join(current.dir, 'done')) !== null) {
        const error = await readText(path.join(current.dir, 'error'));
        if (ticket === current && ['running', 'error'].includes(phase)) {
          await clearTicket(current);
          update('stopped', error ? workerError(error) : 'EasyTier 已停止。');
        }
        return snapshot();
      }
      if (phase !== 'running') return snapshot();
      try {
        const result = parsePeers(await run(cli, ['-p', '127.0.0.1:' + current.rpc.port, '-o', 'json', 'peer'], { timeout: 5000 }));
        if (ticket !== current || phase !== 'running') return snapshot();
        const next = !result.ip ? 'waiting' : result.peers.length ? 'connected' : 'ready';
        return snapshot({ ...result, phase: next, message: result.ip ? '' : '正在等待分配虚拟 IP…' });
      } catch {
        if (ticket !== current || phase !== 'running') return snapshot();
        return snapshot({ phase: 'waiting', message: '暂未读取到 EasyTier 节点状态。' });
      }
    })();
    polling = request.finally(() => { if (pollingTicket === current) { polling = undefined; pollingTicket = undefined; } });
    return polling;
  }

  return {
    config, save, connect, status, kernelReady, log: () => log.slice(),
    install: (zip) => exclusive(() => installPackage(zip)),
    disconnect: () => exclusive(disconnect),
    resume: () => { closing = false; },
    async shutdown() {
      closing = true;
      downloadController?.abort();
      if (ticket) await fs.writeFile(path.join(ticket.dir, 'stop'), '');
      await pending?.catch(() => {});
      try { await disconnect(); }
      catch (error) { closing = false; throw error; }
    },
  };
}

module.exports = { createService, normalizeConfig, parsePeers, matchesProcessSnapshot, normalizeProcessName, processMatches, version, variant };
