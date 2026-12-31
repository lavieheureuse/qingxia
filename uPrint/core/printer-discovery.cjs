'use strict';

const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const MDNS_SERVICES = ['_ipp._tcp.local', '_ipps._tcp.local', '_pdl-datastream._tcp.local'];
const MDNS_MULTICAST_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const WSD_MULTICAST_ADDR = '239.255.255.250';
const WSD_PORT = 3702;

const VIRTUAL_IFACE_RE = /(?:^|[\s_\-(])(vethernet|wsl|hyper-v|vmware|virtualbox|vbox|mihomo|clash|sing-box|tailscale|wireguard|zerotier|qingxia|easytier|wintun|loopback|tap-windows|nordlynx|openvpn)(?:$|[\s_\-)])/i;

const PS_PRINTER_SNAPSHOT_SCRIPT = [
  'try {',
  '  $utf8 = New-Object System.Text.UTF8Encoding($false)',
  '  [Console]::OutputEncoding = $utf8',
  '  $OutputEncoding = $utf8',
  '  $printers = @()',
  '  try {',
  '    $ps = Get-CimInstance Win32_Printer -ErrorAction Stop | Select-Object Name, Default, PortName, DriverName, WorkOffline, PrinterStatus',
  '    foreach ($p in @($ps)) {',
  '      if ($p -and $p.Name) {',
  '        $printers += [PSCustomObject]@{ name = [string]$p.Name; isDefault = [bool]$p.Default; portName = [string]$p.PortName; driverName = [string]$p.DriverName; workOffline = [bool]$p.WorkOffline; printerStatus = [int]$p.PrinterStatus }',
  '      }',
  '    }',
  '  } catch {}',
  '  $ports = @()',
  '  try {',
  '    $pp = Get-PrinterPort -ErrorAction Stop | Select-Object Name, PrinterHostAddress, PortNumber',
  '    foreach ($pt in @($pp)) {',
  '      if ($pt -and $pt.Name) {',
  '        $ports += [PSCustomObject]@{ name = [string]$pt.Name; hostAddress = [string]$pt.PrinterHostAddress; portNumber = $pt.PortNumber }',
  '      }',
  '    }',
  '  } catch {}',
  '  $wsdChecked = $false',
  '  $onlineWsdNames = @()',
  '  try {',
  '    $wsds = Get-CimInstance Win32_PnPEntity -Filter "PNPClass=\'WSDPrintDevice\'" -ErrorAction Stop | Select-Object Name, Status',
  '    $wsdChecked = $true',
  '    foreach ($w in @($wsds)) {',
  '      if ($w -and $w.Name -and $w.Status -eq \'OK\') { $onlineWsdNames += [string]$w.Name }',
  '    }',
  '  } catch {}',
  '  [PSCustomObject]@{ printers = @($printers); ports = @($ports); wsdChecked = $wsdChecked; onlineWsdNames = @($onlineWsdNames) } | ConvertTo-Json -Compress -Depth 3',
  '} catch {',
  '  \'{"printers":[],"ports":[],"wsdChecked":false,"onlineWsdNames":[]}\'',
  '}',
].join('\n');

const PS_ADD_PRINTER_SCRIPT = [
  'param(',
  '  [Parameter(Mandatory=$true)][string]$Ip,',
  '  [int]$Port = 631,',
  '  [int]$RawPort = 0,',
  '  [string]$Protocol = "ipp",',
  '  [string]$PrinterName = "",',
  '  [string]$IppUrl = "",',
  '  [Parameter(Mandatory=$true)][string]$ResultPath',
  ')',
  '$utf8 = New-Object System.Text.UTF8Encoding($false)',
  '[Console]::OutputEncoding = $utf8',
  '$OutputEncoding = $utf8',
  '$ErrorActionPreference = "Stop"',
  'function Write-Result([bool]$ok, [string]$name, [string]$message) {',
  '  $obj = [PSCustomObject]@{ ok = $ok; name = $name; message = $message }',
  '  [IO.File]::WriteAllText($ResultPath, ($obj | ConvertTo-Json -Compress), $utf8)',
  '}',
  'function Find-VendorDriver([string]$targetName) {',
  '  $drivers = Get-PrinterDriver | Where-Object { $_.Name -notmatch "IPP Class Driver|Virtual|Print To PDF|Universal Print|XPS|Fax|OneNote" }',
  '  if (-not $drivers) { return $null }',
  '  $tokens = @($targetName -split "[^A-Za-z0-9]+" | Where-Object { $_.Length -ge 2 })',
  '  $digits = @($targetName -split "\\D+" | Where-Object { $_.Length -ge 2 })',
  '  $best = $null; $bestScore = 0',
  '  foreach ($drv in $drivers) {',
  '    $score = 0',
  '    foreach ($t in $tokens) { if ($drv.Name -imatch [regex]::Escape($t)) { $score += if ($t -match "^\\d+$") { 4 } else { 2 } } }',
  '    foreach ($d in $digits) {',
  '      $num = [int]$d',
  '      foreach ($m in [regex]::Matches($drv.Name, "(\\d{2,4})\\s*-\\s*(\\d{2,4})")) {',
  '        $lo = [int]$m.Groups[1].Value; $hi = [int]$m.Groups[2].Value',
  '        if ($num -ge $lo -and $num -le $hi) { $score += 5 }',
  '      }',
  '    }',
  '    if ($score -gt $bestScore) { $bestScore = $score; $best = $drv.Name }',
  '  }',
  '  if ($bestScore -ge 4) { return $best }',
  '  return $null',
  '}',
  'try {',
  '  $before = @(Get-Printer | ForEach-Object { $_.Name })',
  '  $lastErr = ""',
  '  if ($Protocol -eq "ipp") {',
  '    $candidates = @()',
  '    if ($IppUrl -ne "") { $candidates += $IppUrl }',
  '    $candidates += ("http://" + $Ip + ":" + $Port + "/ipp/print")',
  '    $candidates += ("http://" + $Ip + ":" + $Port + "/ipp")',
  '    $candidates += ("http://" + $Ip + ":" + $Port + "/")',
  '    $urls = @()',
  '    foreach ($c in $candidates) { if ($c -and ($urls -notcontains $c)) { $urls += $c } }',
  '    foreach ($u in $urls) {',
  '      try {',
  '        Add-Printer -IppURL $u -ErrorAction Stop',
  '        $after = @(Get-Printer)',
  '        $added = $after | Where-Object { $before -notcontains $_.Name } | Select-Object -First 1',
  '        if (-not $added) { $added = $after | Where-Object { $_.PortName -like ("*" + $Ip + "*") } | Select-Object -First 1 }',
  '        $finalName = if ($added) { $added.Name } else { $PrinterName }',
  '        Write-Result $true $finalName "OK"',
  '        exit 0',
  '      } catch { $lastErr = $_.Exception.Message }',
  '    }',
  '  }',
  '  if ($RawPort -le 0) {',
  '    $hint = if ($lastErr) { "Windows IPP 添加失败：" + $lastErr + "。" } else { "" }',
  '    Write-Result $false "" ($hint + "未检测到可用的 RAW 9100 打印端口，无法回退为厂商驱动，请点击「系统打印机」在 Windows 设置中添加。")',
  '    exit 1',
  '  }',
  '  $driverName = Find-VendorDriver $PrinterName',
  '  if (-not $driverName) {',
  '    $hint = if ($lastErr) { "Windows IPP 添加失败：" + $lastErr + "。" } else { "" }',
  '    Write-Result $false "" ($hint + "未找到匹配的本地厂商驱动，请点击「系统打印机」在 Windows 设置中添加。")',
  '    exit 1',
  '  }',
  '  $portName = if ($RawPort -eq 9100) { "IP_" + $Ip } else { "IP_" + $Ip + "_" + $RawPort }',
  '  if (-not (Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue)) {',
  '    Add-PrinterPort -Name $portName -PrinterHostAddress $Ip -PortNumber $RawPort -ErrorAction Stop',
  '  }',
  '  $baseName = if ($PrinterName) { $PrinterName } else { "直连打印机 (" + $Ip + ")" }',
  '  $finalName = $baseName',
  '  $idx = 2',
  '  while ($before -contains $finalName) { $finalName = $baseName + " (" + $idx + ")"; $idx++ }',
  '  Add-Printer -Name $finalName -DriverName $driverName -PortName $portName -ErrorAction Stop',
  '  Write-Result $true $finalName "OK"',
  '  exit 0',
  '} catch {',
  '  Write-Result $false "" $_.Exception.Message',
  '  exit 1',
  '}',
].join('\r\n');

function isValidIpv4(ip) {
  if (typeof ip !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  return ip.split('.').every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function extractIpv4List(text) {
  const matches = String(text || '').match(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g) || [];
  return matches.filter(isValidIpv4);
}

function compareIps(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function stripOuterParens(text) {
  const s = String(text || '').trim();
  const m = /^\((.+)\)$/.exec(s);
  return m ? m[1].trim() : s;
}

function parseManualPrinterTarget(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) throw new Error('请输入有效的 IPv4 地址，例如 192.168.1.100');

  if (/^(https?|ipp):\/\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error('请输入有效的 IPv4 地址，例如 192.168.1.100');
    }
    const ip = parsed.hostname;
    if (!isValidIpv4(ip)) throw new Error('请输入有效的 IPv4 地址，例如 192.168.1.100');
    const port = parsed.port ? Number(parsed.port) : 0;
    if (parsed.port && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new Error('打印机端口无效，需在 1-65535 之间');
    }
    const cleanPath = parsed.pathname && parsed.pathname !== '/' && /^\/[A-Za-z0-9._\-\/]*$/.test(parsed.pathname)
      ? parsed.pathname
      : '';
    return { ip, port, path: cleanPath };
  }

  const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(raw);
  if (!m || !isValidIpv4(m[1])) {
    throw new Error('请输入有效的 IPv4 地址，例如 192.168.1.100');
  }
  const ip = m[1];
  const port = m[2] ? Number(m[2]) : 0;
  if (m[2] && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error('打印机端口无效，需在 1-65535 之间');
  }
  return { ip, port, path: '' };
}

function parseWindowsPrintersOutput(stdout) {
  const installedIps = new Set();
  const txt = String(stdout || '').replace(/^\uFEFF/, '').trim();
  if (!txt) return { printers: [], installedIps, wsdChecked: false, onlineWsdNames: [] };

  let data;
  try {
    data = JSON.parse(txt);
  } catch {
    return { printers: [], installedIps, wsdChecked: false, onlineWsdNames: [] };
  }

  let rawPrinters = [];
  let rawPorts = [];
  let wsdChecked = false;
  let onlineWsdNames = [];
  if (Array.isArray(data)) {
    rawPrinters = data;
  } else if (data && typeof data === 'object') {
    if (Array.isArray(data.printers)) rawPrinters = data.printers;
    else if (data.printers && typeof data.printers === 'object') rawPrinters = [data.printers];
    else if (data.name || data.Name) rawPrinters = [data];

    if (Array.isArray(data.ports)) rawPorts = data.ports;
    else if (data.ports && typeof data.ports === 'object') rawPorts = [data.ports];

    wsdChecked = Boolean(data.wsdChecked);
    if (Array.isArray(data.onlineWsdNames)) {
      onlineWsdNames = data.onlineWsdNames.map((n) => String(n || '').trim()).filter(Boolean);
    } else if (typeof data.onlineWsdNames === 'string' && data.onlineWsdNames.trim()) {
      onlineWsdNames = [data.onlineWsdNames.trim()];
    }
  }

  const printers = rawPrinters
    .filter((x) => x && (x.name || x.Name))
    .map((x) => {
      const name = String(x.name || x.Name);
      const portName = String(x.portName || x.PortName || '');
      const driverName = String(x.driverName || x.DriverName || '');
      const workOffline = Boolean(x.workOffline ?? x.WorkOffline);
      const rawStatus = x.printerStatus ?? x.PrinterStatus;
      const printerStatus = Number.isFinite(Number(rawStatus)) ? Number(rawStatus) : 0;
      for (const ip of extractIpv4List(portName)) installedIps.add(ip);
      for (const ip of extractIpv4List(name)) installedIps.add(ip);
      return {
        name,
        displayName: name,
        isDefault: Boolean(x.isDefault ?? x.Default),
        portName,
        driverName,
        workOffline,
        printerStatus,
        offline: Boolean(workOffline || printerStatus === 7),
      };
    });

  for (const pt of rawPorts) {
    if (!pt || typeof pt !== 'object') continue;
    for (const ip of extractIpv4List(pt.hostAddress || pt.PrinterHostAddress)) installedIps.add(ip);
    for (const ip of extractIpv4List(pt.name || pt.Name)) installedIps.add(ip);
  }

  return { printers, installedIps, wsdChecked, onlineWsdNames };
}

const VIRTUAL_PRINTER_RE = /PORTPROMPT:|Kingsoft|Virtual|PDF|XPS|OneNote|Fax/i;

function annotatePrinterAvailability(printers = [], discoveredPrinters = [], meta = {}) {
  const wsdChecked = Boolean(meta && meta.wsdChecked);
  const onlineWsdSet = new Set(
    ((meta && meta.onlineWsdNames) || []).map((n) => String(n || '').trim().toLowerCase()).filter(Boolean),
  );
  const discoveredMatchedSet = new Set(
    (discoveredPrinters || [])
      .map((p) => String((p && p.matchedInstalledName) || '').trim().toLowerCase())
      .filter(Boolean),
  );

  const annotated = (printers || []).map((p, idx) => {
    const name = String(p.name || '');
    const portName = String(p.portName || '');
    const driverName = String(p.driverName || '');
    const lowerName = name.trim().toLowerCase();
    const isVirtual = VIRTUAL_PRINTER_RE.test(portName + ' ' + driverName + ' ' + name);
    let offline = Boolean(p.offline);
    let offlineReason = offline ? '系统报告打印机脱机' : '';

    if (!offline && wsdChecked && /^WSD-/i.test(portName)) {
      const online = onlineWsdSet.has(lowerName) || discoveredMatchedSet.has(lowerName);
      if (!online) {
        offline = true;
        offlineReason = '当前网络未检测到该打印机（可能未连其热点或已关机）';
      }
    }

    const bucket = offline ? 2 : (isVirtual ? 1 : 0);
    return {
      ...p,
      isVirtual,
      offline,
      offlineReason,
      _bucket: bucket,
      _idx: idx,
    };
  });

  annotated.sort((a, b) => (a._bucket - b._bucket) || (a._idx - b._idx));
  return annotated.map(({ _bucket, _idx, ...rest }) => rest);
}

function collectLocalIpv4Interfaces(ifaces = os.networkInterfaces()) {
  const all = [];
  const seen = new Set();
  for (const [name, entries] of Object.entries(ifaces || {})) {
    for (const info of (entries || [])) {
      if (!info || info.internal) continue;
      if (info.family !== 'IPv4' && info.family !== 4) continue;
      const address = String(info.address || '').trim();
      if (!isValidIpv4(address)) continue;
      if (
        address.startsWith('127.') ||
        address.startsWith('169.254.') ||
        address.startsWith('198.18.') ||
        address.startsWith('198.19.')
      ) continue;
      if (seen.has(address)) continue;
      seen.add(address);
      all.push({
        name,
        address,
        netmask: String(info.netmask || ''),
        isVirtual: VIRTUAL_IFACE_RE.test(name),
      });
    }
  }
  const physical = all.filter((item) => !item.isVirtual);
  return { physical, all };
}

function collectGatewayCandidates(ifaces = os.networkInterfaces()) {
  const { physical, all } = collectLocalIpv4Interfaces(ifaces);
  const targets = physical.length ? physical : all;
  const seen = new Set();
  const candidates = [];
  for (const info of targets) {
    const parts = info.address.split('.');
    const gw = `${parts[0]}.${parts[1]}.${parts[2]}.1`;
    if (gw !== info.address && !seen.has(gw)) {
      seen.add(gw);
      candidates.push(gw);
    }
  }
  return candidates;
}

function probeTcpPort(ip, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: ip, port });
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function encodeIppAttr(tag, name, value) {
  const nameBuf = Buffer.from(name || '', 'utf8');
  const valBuf = Buffer.from(value || '', 'utf8');
  const buf = Buffer.allocUnsafe(5 + nameBuf.length + valBuf.length);
  buf[0] = tag;
  buf.writeUInt16BE(nameBuf.length, 1);
  nameBuf.copy(buf, 3);
  buf.writeUInt16BE(valBuf.length, 3 + nameBuf.length);
  valBuf.copy(buf, 5 + nameBuf.length);
  return buf;
}

function buildIppGetAttributes(uri) {
  const header = Buffer.from([0x01, 0x01, 0x00, 0x0b, 0x00, 0x00, 0x00, 0x01, 0x01]);
  return Buffer.concat([
    header,
    encodeIppAttr(0x47, 'attributes-charset', 'utf-8'),
    encodeIppAttr(0x48, 'attributes-natural-language', 'en'),
    encodeIppAttr(0x45, 'printer-uri', uri),
    encodeIppAttr(0x44, 'requested-attributes', 'printer-make-and-model'),
    encodeIppAttr(0x44, '', 'printer-info'),
    encodeIppAttr(0x44, '', 'printer-name'),
    Buffer.from([0x03]),
  ]);
}

function parseIppAttributes(buf) {
  const attrs = {};
  if (!Buffer.isBuffer(buf) || buf.length < 9) return attrs;
  let offset = 8;
  let currentName = '';
  while (offset < buf.length) {
    const tag = buf[offset++];
    if (tag === 0x03) break;
    if (tag <= 0x0f) { currentName = ''; continue; }
    if (offset + 2 > buf.length) break;
    const nameLen = buf.readUInt16BE(offset);
    offset += 2;
    if (offset + nameLen > buf.length) break;
    if (nameLen > 0) {
      currentName = buf.toString('utf8', offset, offset + nameLen);
      offset += nameLen;
    }
    if (offset + 2 > buf.length) break;
    const valLen = buf.readUInt16BE(offset);
    offset += 2;
    if (offset + valLen > buf.length) break;
    const valSlice = buf.subarray(offset, offset + valLen);
    offset += valLen;
    if (!currentName || attrs[currentName]) continue;
    if (tag === 0x35 || tag === 0x36) {
      if (valSlice.length >= 4) {
        const langLen = valSlice.readUInt16BE(0);
        if (2 + langLen + 2 <= valSlice.length) {
          const textLen = valSlice.readUInt16BE(2 + langLen);
          const textStart = 4 + langLen;
          if (textStart + textLen <= valSlice.length) {
            attrs[currentName] = valSlice.toString('utf8', textStart, textStart + textLen).trim();
          }
        }
      }
    } else if ([0x41, 0x42, 0x44, 0x45, 0x47, 0x48, 0x49].includes(tag)) {
      const txt = valSlice.toString('utf8').trim();
      if (txt) attrs[currentName] = txt;
    }
  }
  return attrs;
}

function postIppRequest(ip, port, resourcePath, body, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const req = http.request({
      host: ip,
      port,
      path: resourcePath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/ipp',
        'Content-Length': body.length,
      },
    }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > 256 * 1024) { res.destroy(); done(null); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (res.statusCode !== 200) return done(null);
        const raw = Buffer.concat(chunks);
        if (raw.length < 8) return done(null);
        done(parseIppAttributes(raw));
      });
      res.on('error', () => done(null));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      done(null);
    });
    req.on('error', () => done(null));
    req.end(body);
  });
}

async function queryIppPrinter(ip, port = 631, preferredPath = '/ipp/print') {
  const rawPaths = [preferredPath, '/ipp/print', '/ipp', '/'];
  const paths = [];
  for (const p of rawPaths) {
    const clean = p && p.startsWith('/') ? p : '/' + (p || '');
    if (!paths.includes(clean)) paths.push(clean);
  }
  for (const resourcePath of paths) {
    const ippUri = `ipp://${ip}:${port}${resourcePath}`;
    const attrs = await postIppRequest(ip, port, resourcePath, buildIppGetAttributes(ippUri));
    if (!attrs) continue;
    const model = attrs['printer-make-and-model'] || attrs['printer-info'] || attrs['printer-name'] || '';
    return {
      ok: true,
      name: model ? String(model).trim() : '',
      ippUrl: `http://${ip}:${port}${resourcePath}`,
    };
  }
  return { ok: false, name: '', ippUrl: '' };
}

function buildMdnsQuery(serviceName, unicastResponse = true) {
  const labels = String(serviceName || '').split('.').filter(Boolean);
  const parts = [Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])];
  for (const label of labels) {
    const b = Buffer.from(label, 'utf8');
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0x00, 0x00, 0x0c, unicastResponse ? 0x80 : 0x00, 0x01]));
  return Buffer.concat(parts);
}

function readDnsName(buf, startOffset) {
  const labels = [];
  let offset = startOffset;
  let nextOffset = startOffset;
  let jumped = false;
  let jumps = 0;
  while (offset < buf.length && jumps < 16) {
    const len = buf[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      offset = ptr;
      jumped = true;
      jumps++;
      continue;
    }
    offset++;
    if (offset + len > buf.length) return null;
    labels.push(buf.toString('utf8', offset, offset + len));
    offset += len;
    if (!jumped) nextOffset = offset;
  }
  return { name: labels.join('.'), nextOffset };
}

function parseDnsTxt(buf, start, len) {
  const out = {};
  let offset = start;
  const end = Math.min(buf.length, start + len);
  while (offset < end) {
    const itemLen = buf[offset++];
    if (!itemLen || offset + itemLen > end) break;
    const entry = buf.toString('utf8', offset, offset + itemLen);
    offset += itemLen;
    const eq = entry.indexOf('=');
    if (eq > 0) out[entry.slice(0, eq).toLowerCase()] = entry.slice(eq + 1).trim();
  }
  return out;
}

function matchMdnsServiceSuffix(nameLower) {
  for (const svc of MDNS_SERVICES) {
    if (nameLower.endsWith('.' + svc)) return svc;
  }
  return '';
}

function defaultPortForService(serviceType) {
  if (serviceType === '_pdl-datastream._tcp.local') return 9100;
  if (serviceType === '_ipps._tcp.local') return 631;
  return 631;
}

function parseMdnsPacket(msg, senderIp, state) {
  if (!Buffer.isBuffer(msg) || msg.length < 12) return;
  if (!state.hostIps) state.hostIps = new Map();
  if (!state.services) state.services = new Map();
  if (!state.results) state.results = new Map();

  const ensureSvc = (key, serviceType, rawName) => {
    if (!state.services.has(key)) {
      const suffixRe = new RegExp('\\.' + serviceType.replace(/\./g, '\\.') + '$', 'i');
      const instanceName = rawName ? rawName.replace(suffixRe, '').trim() : key.replace(suffixRe, '').trim();
      state.services.set(key, {
        serviceType,
        instanceName,
        port: defaultPortForService(serviceType),
        target: '',
        txt: {},
        ip: '',
      });
    }
    return state.services.get(key);
  };

  try {
    const qdCount = msg.readUInt16BE(4);
    const anCount = msg.readUInt16BE(6);
    const nsCount = msg.readUInt16BE(8);
    const arCount = msg.readUInt16BE(10);
    let offset = 12;

    for (let i = 0; i < qdCount; i++) {
      const qn = readDnsName(msg, offset);
      if (!qn || qn.nextOffset + 4 > msg.length) return;
      offset = qn.nextOffset + 4;
    }

    const totalRr = anCount + nsCount + arCount;
    for (let i = 0; i < totalRr; i++) {
      const rrName = readDnsName(msg, offset);
      if (!rrName || rrName.nextOffset + 10 > msg.length) break;
      offset = rrName.nextOffset;
      const type = msg.readUInt16BE(offset);
      const rdLen = msg.readUInt16BE(offset + 8);
      offset += 10;
      if (offset + rdLen > msg.length) break;
      const nameLower = rrName.name.toLowerCase();

      if (type === 12 && MDNS_SERVICES.includes(nameLower)) {
        const ptr = readDnsName(msg, offset);
        if (ptr && ptr.name) {
          const svc = ensureSvc(ptr.name.toLowerCase(), nameLower, ptr.name);
          const suffixRe = new RegExp('\\.' + nameLower.replace(/\./g, '\\.') + '$', 'i');
          svc.instanceName = ptr.name.replace(suffixRe, '').trim();
          if (!svc.ip && isValidIpv4(senderIp)) svc.ip = senderIp;
        }
      } else if (type === 33) {
        const serviceType = matchMdnsServiceSuffix(nameLower);
        if (serviceType && rdLen >= 7) {
          const svc = ensureSvc(nameLower, serviceType, rrName.name);
          svc.port = msg.readUInt16BE(offset + 4) || defaultPortForService(serviceType);
          const target = readDnsName(msg, offset + 6);
          if (target && target.name) svc.target = target.name.toLowerCase();
          if (!svc.ip && isValidIpv4(senderIp)) svc.ip = senderIp;
        }
      } else if (type === 16) {
        const serviceType = matchMdnsServiceSuffix(nameLower);
        if (serviceType) {
          const svc = ensureSvc(nameLower, serviceType, rrName.name);
          Object.assign(svc.txt, parseDnsTxt(msg, offset, rdLen));
          if (!svc.ip && isValidIpv4(senderIp)) svc.ip = senderIp;
        }
      } else if (type === 1 && rdLen === 4) {
        const ip = `${msg[offset]}.${msg[offset + 1]}.${msg[offset + 2]}.${msg[offset + 3]}`;
        if (isValidIpv4(ip)) state.hostIps.set(nameLower, ip);
      }

      offset += rdLen;
    }

    for (const svc of state.services.values()) {
      if (svc.target && state.hostIps.has(svc.target)) svc.ip = state.hostIps.get(svc.target);
      if (!svc.ip) continue;
      const rp = svc.txt.rp
        ? (svc.txt.rp.startsWith('/') ? svc.txt.rp : '/' + svc.txt.rp)
        : '/ipp/print';
      const rawName = svc.txt.ty || stripOuterParens(svc.txt.product) || svc.instanceName || '';
      state.results.set(`${svc.ip}:${svc.port}:${svc.serviceType}`, {
        ip: svc.ip,
        port: svc.port,
        serviceType: svc.serviceType,
        rp,
        name: String(rawName).trim(),
      });
    }
  } catch {}
}

function discoverMdnsPrinters(ifaceIps = [], timeoutMs = 1300) {
  const uniqueIfaces = [...new Set((ifaceIps || []).filter(isValidIpv4))];
  if (!uniqueIfaces.length) return Promise.resolve([]);

  return new Promise((resolve) => {
    const localIpSet = new Set(uniqueIfaces);
    const state = { hostIps: new Map(), services: new Map(), results: new Map() };
    const sockets = [];
    const timers = [];
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      for (const t of timers) clearTimeout(t);
      for (const s of sockets) {
        try { s.close(); } catch {}
      }
      resolve([...state.results.values()]);
    };

    const onMessage = (msg, rinfo) => {
      if (rinfo && localIpSet.has(rinfo.address)) return;
      parseMdnsPacket(msg, rinfo && rinfo.address, state);
    };

    // Best-effort multicast listener on port 5353 for devices that reply strictly via multicast
    try {
      const mcSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(mcSocket);
      mcSocket.on('error', () => {});
      mcSocket.on('message', onMessage);
      mcSocket.bind(MDNS_PORT, () => {
        for (const ip of uniqueIfaces) {
          try { mcSocket.addMembership(MDNS_MULTICAST_ADDR, ip); } catch {}
        }
      });
    } catch {}

    // Per-interface unicast-response (QU) senders so Windows multi-NIC setups hit every LAN
    for (const ifaceIp of uniqueIfaces) {
      let sock;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch {
        continue;
      }
      sockets.push(sock);
      sock.on('error', () => {});
      sock.on('message', onMessage);

      const sendBurst = () => {
        if (finished) return;
        for (const svc of MDNS_SERVICES) {
          const q = buildMdnsQuery(svc, true);
          try { sock.send(q, 0, q.length, MDNS_PORT, MDNS_MULTICAST_ADDR); } catch {}
        }
      };

      sock.bind(0, ifaceIp, () => {
        try { sock.setMulticastInterface(ifaceIp); } catch {}
        sendBurst();
        timers.push(setTimeout(sendBurst, 350));
      });
    }

    timers.push(setTimeout(finish, timeoutMs));
  });
}

function buildWsdProbeXml(messageId = crypto.randomUUID()) {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap:Envelope ' +
    'xmlns:soap="http://www.w3.org/2003/05/soap-envelope" ' +
    'xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
    'xmlns:wsd="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
    'xmlns:prt="http://schemas.microsoft.com/windows/2006/08/wdp/print">' +
    '<soap:Header>' +
    '<wsa:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</wsa:To>' +
    '<wsa:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</wsa:Action>' +
    `<wsa:MessageID>urn:uuid:${messageId}</wsa:MessageID>` +
    '</soap:Header>' +
    '<soap:Body>' +
    '<wsd:Probe><wsd:Types>prt:PrintDeviceType</wsd:Types></wsd:Probe>' +
    '</soap:Body>' +
    '</soap:Envelope>'
  );
}

function parseWsdResponse(xmlText, senderIp) {
  const xml = String(xmlText || '');
  if (!xml || !/ProbeMatch/i.test(xml)) return null;
  const hasPrintType = /PrintDeviceType/i.test(xml) || /wdp\/print/i.test(xml);
  const isWsdpPrint = /wsdp:Device/i.test(xml) && /print/i.test(xml) && /XAddrs/i.test(xml);
  if (!hasPrintType && !isWsdpPrint) return null;

  const xaddrsMatch = /<(?:[\w.-]+:)?XAddrs[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?XAddrs>/i.exec(xml);
  if (xaddrsMatch) {
    const ips = extractIpv4List(xaddrsMatch[1]).filter((ip) => !ip.startsWith('127.'));
    if (ips.length) return { ip: ips[0], source: 'wsd' };
  }
  if (isValidIpv4(senderIp) && !senderIp.startsWith('127.')) {
    return { ip: senderIp, source: 'wsd' };
  }
  return null;
}

function discoverWsdPrinters(ifaceIps = [], timeoutMs = 1300) {
  const uniqueIfaces = [...new Set((ifaceIps || []).filter(isValidIpv4))];
  if (!uniqueIfaces.length) return Promise.resolve([]);

  return new Promise((resolve) => {
    const localIpSet = new Set(uniqueIfaces);
    const found = new Map();
    const sockets = [];
    const timers = [];
    let finished = false;
    const probeBuf = Buffer.from(buildWsdProbeXml(), 'utf8');

    const finish = () => {
      if (finished) return;
      finished = true;
      for (const t of timers) clearTimeout(t);
      for (const s of sockets) {
        try { s.close(); } catch {}
      }
      resolve([...found.values()]);
    };

    for (const ifaceIp of uniqueIfaces) {
      let sock;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch {
        continue;
      }
      sockets.push(sock);
      sock.on('error', () => {});
      sock.on('message', (msg, rinfo) => {
        if (rinfo && localIpSet.has(rinfo.address)) return;
        const parsed = parseWsdResponse(msg.toString('utf8'), rinfo && rinfo.address);
        if (parsed && !found.has(parsed.ip)) found.set(parsed.ip, parsed);
      });

      const sendProbe = () => {
        if (finished) return;
        try { sock.send(probeBuf, 0, probeBuf.length, WSD_PORT, WSD_MULTICAST_ADDR); } catch {}
      };

      sock.bind(0, ifaceIp, () => {
        try { sock.setMulticastInterface(ifaceIp); } catch {}
        sendProbe();
        timers.push(setTimeout(sendProbe, 400));
      });
    }

    timers.push(setTimeout(finish, timeoutMs));
  });
}

function matchesInstalledPrinterName(discoveredName, installedPrinters) {
  const clean = String(discoveredName || '').trim().toLowerCase();
  if (!clean) return '';
  const list = (installedPrinters || []).map((item) => {
    const name = typeof item === 'string' ? item : String(item?.name || '');
    return { name, lower: name.toLowerCase() };
  }).filter((item) => item.name);

  if (clean.length >= 5) {
    const direct = list.find((item) => item.lower.includes(clean) || clean.includes(item.lower));
    if (direct) return direct.name;
  }

  const tokens = clean.split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !/^\d+$/.test(t));
  const digits = clean.split(/\D+/).filter((d) => d.length >= 2).map(Number);
  if (!tokens.length || !digits.length) return '';

  for (const item of list) {
    let tokenHits = 0;
    for (const t of tokens) {
      if (item.lower.includes(t)) tokenHits++;
    }
    if (tokenHits < Math.min(2, tokens.length)) continue;
    const rangeRe = /(\d{2,4})\s*-\s*(\d{2,4})/g;
    let m;
    while ((m = rangeRe.exec(item.lower))) {
      const lo = Number(m[1]);
      const hi = Number(m[2]);
      if (digits.some((num) => num >= lo && num <= hi)) return item.name;
    }
  }
  return '';
}

function findInstalledPrinterByIp(ip, installedPrinters) {
  for (const p of (installedPrinters || [])) {
    if (!p || typeof p === 'string') continue;
    if (extractIpv4List(p.portName).includes(ip) || extractIpv4List(p.name).includes(ip)) {
      return p.name;
    }
  }
  return '';
}

async function inspectPrinterCandidate(candidate, installedPrinters = [], installedIps = new Set(), deps = {}) {
  const probeTcpPortFn = deps.probeTcpPort || probeTcpPort;
  const queryIppPrinterFn = deps.queryIppPrinter || queryIppPrinter;
  const ip = candidate.ip;
  const targetIppPort = candidate.ippPort || 631;
  const targetRawPort = candidate.rawPort || 9100;

  const [ippOpen, rawOpen] = await Promise.all([
    candidate.ippConfirmed ? Promise.resolve(true) : probeTcpPortFn(ip, targetIppPort, 800),
    candidate.rawConfirmed ? Promise.resolve(true) : probeTcpPortFn(ip, targetRawPort, 800),
  ]);

  let hasIpp = false;
  let ippPort = 0;
  let ippUrl = '';
  let name = String(candidate.name || '');

  if (ippOpen) {
    const ippInfo = await queryIppPrinterFn(ip, targetIppPort, candidate.rp || '/ipp/print');
    if (ippInfo && ippInfo.ok) {
      hasIpp = true;
      ippPort = targetIppPort;
      ippUrl = ippInfo.ippUrl || `http://${ip}:${targetIppPort}${candidate.rp || '/ipp/print'}`;
      if (ippInfo.name) name = ippInfo.name;
    }
  }

  const hasRaw = Boolean(rawOpen);
  const rawPort = hasRaw ? targetRawPort : 0;
  const protocol = hasIpp && ippUrl ? 'ipp' : (hasRaw ? 'tcp' : '');
  if (!protocol) return null;

  const cleanName = String(name || '').replace(/[\r\n\t"]/g, ' ').trim();
  const displayName = cleanName || `网络打印机 (${ip})`;
  const ipMatchedName = findInstalledPrinterByIp(ip, installedPrinters);
  const nameMatchedName = matchesInstalledPrinterName(cleanName, installedPrinters);
  const matchedInstalledName = ipMatchedName || nameMatchedName;
  const alreadyInstalled = Boolean(installedIps.has(ip) || matchedInstalledName);
  const sources = [...new Set(candidate.sources || [])];

  return {
    ip,
    port: protocol === 'ipp' ? ippPort : rawPort,
    ippPort,
    rawPort,
    hasIpp,
    hasRaw,
    protocol,
    name: displayName,
    ippUrl,
    sources,
    alreadyInstalled,
    matchedInstalledName,
  };
}

async function discoverNetworkPrinters(options = {}, deps = {}) {
  const ifaces = deps.networkInterfaces ? deps.networkInterfaces() : os.networkInterfaces();
  const { physical, all } = collectLocalIpv4Interfaces(ifaces);
  const activeIfaces = physical.length ? physical : all;
  const ifaceIps = activeIfaces.map((i) => i.address);
  const gateways = collectGatewayCandidates(ifaces);
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 1300;

  const discoverMdnsFn = deps.discoverMdnsPrinters || discoverMdnsPrinters;
  const discoverWsdFn = deps.discoverWsdPrinters || discoverWsdPrinters;
  const probeTcpPortFn = deps.probeTcpPort || probeTcpPort;

  const [mdnsItems, wsdItems, gwHits] = await Promise.all([
    Promise.resolve(discoverMdnsFn(ifaceIps, timeoutMs)).catch(() => []),
    Promise.resolve(discoverWsdFn(ifaceIps, timeoutMs)).catch(() => []),
    Promise.all(gateways.map(async (ip) => {
      const [hasIpp, hasRaw] = await Promise.all([
        probeTcpPortFn(ip, 631, 750),
        probeTcpPortFn(ip, 9100, 750),
      ]);
      return (hasIpp || hasRaw) ? { ip, hasIpp, hasRaw } : null;
    })),
  ]);

  const byIp = new Map();
  const ensureEntry = (ip) => {
    if (!byIp.has(ip)) {
      byIp.set(ip, {
        ip,
        ippPort: 0,
        ippConfirmed: false,
        rawPort: 0,
        rawConfirmed: false,
        rp: '/ipp/print',
        name: '',
        sources: new Set(),
      });
    }
    return byIp.get(ip);
  };

  for (const hit of (gwHits || [])) {
    if (!hit || !isValidIpv4(hit.ip)) continue;
    const entry = ensureEntry(hit.ip);
    entry.sources.add('gateway');
    if (hit.hasIpp) { entry.ippPort = 631; entry.ippConfirmed = true; }
    if (hit.hasRaw) { entry.rawPort = 9100; entry.rawConfirmed = true; }
  }

  for (const item of (mdnsItems || [])) {
    if (!item || !isValidIpv4(item.ip)) continue;
    const entry = ensureEntry(item.ip);
    entry.sources.add('mdns');
    if (item.serviceType === '_pdl-datastream._tcp.local') {
      entry.rawPort = item.port || 9100;
      entry.rawConfirmed = false;
    } else if (item.serviceType === '_ipps._tcp.local') {
      if (!entry.ippPort) entry.ippPort = item.port && item.port !== 443 ? item.port : 631;
      if (item.rp) entry.rp = item.rp;
    } else {
      entry.ippPort = item.port || entry.ippPort || 631;
      if (item.rp) entry.rp = item.rp;
    }
    if (item.name && (!entry.name || item.serviceType === '_ipp._tcp.local')) {
      entry.name = item.name;
    }
  }

  for (const item of (wsdItems || [])) {
    if (!item || !isValidIpv4(item.ip)) continue;
    const entry = ensureEntry(item.ip);
    entry.sources.add('wsd');
  }

  let installedPrinters = options.installedPrinters || [];
  let installedIps = options.installedIps instanceof Set
    ? options.installedIps
    : new Set(options.installedIps || []);
  if (options.snapshotPromise) {
    try {
      const snap = await options.snapshotPromise;
      if (snap && Array.isArray(snap.printers)) installedPrinters = snap.printers;
      if (snap && snap.installedIps instanceof Set) installedIps = snap.installedIps;
      else if (snap && Array.isArray(snap.installedIps)) installedIps = new Set(snap.installedIps);
    } catch {}
  }

  const inspected = await Promise.all(
    [...byIp.values()].map((entry) => inspectPrinterCandidate(entry, installedPrinters, installedIps, deps)),
  );
  const found = inspected.filter(Boolean);
  found.sort((a, b) =>
    Number(a.alreadyInstalled) - Number(b.alreadyInstalled) ||
    (a.protocol === 'ipp' ? -1 : 1) - (b.protocol === 'ipp' ? -1 : 1) ||
    compareIps(a.ip, b.ip),
  );
  return found;
}

async function probePrinterByIp(rawInput, options = {}, deps = {}) {
  let target;
  try {
    target = parseManualPrinterTarget(rawInput);
  } catch (error) {
    return { ok: false, message: error.message };
  }

  let installedPrinters = options.installedPrinters || [];
  let installedIps = options.installedIps instanceof Set
    ? options.installedIps
    : new Set(options.installedIps || []);
  if (options.snapshotPromise) {
    try {
      const snap = await options.snapshotPromise;
      if (snap && Array.isArray(snap.printers)) installedPrinters = snap.printers;
      if (snap && snap.installedIps instanceof Set) installedIps = snap.installedIps;
      else if (snap && Array.isArray(snap.installedIps)) installedIps = new Set(snap.installedIps);
    } catch {}
  }

  const customPort = target.port;
  const candidate = {
    ip: target.ip,
    ippPort: customPort && customPort !== 9100 ? customPort : 631,
    rawPort: 9100,
    rp: target.path || '/ipp/print',
    name: '',
    sources: ['manual'],
  };

  let printer = await inspectPrinterCandidate(candidate, installedPrinters, installedIps, deps);
  if (!printer && customPort && customPort !== 631 && customPort !== 9100) {
    const probeTcpPortFn = deps.probeTcpPort || probeTcpPort;
    const openCustom = await probeTcpPortFn(target.ip, customPort, 800);
    if (openCustom) {
      const ipMatchedName = findInstalledPrinterByIp(target.ip, installedPrinters);
      printer = {
        ip: target.ip,
        port: customPort,
        ippPort: 0,
        rawPort: customPort,
        hasIpp: false,
        hasRaw: true,
        protocol: 'tcp',
        name: `网络打印机 (${target.ip})`,
        ippUrl: '',
        sources: ['manual'],
        alreadyInstalled: Boolean(installedIps.has(target.ip) || ipMatchedName),
        matchedInstalledName: ipMatchedName,
      };
    }
  }

  if (!printer) {
    return {
      ok: false,
      message: '无法连接该 IP 的打印端口（631/9100），请确认打印机已开机且在同一局域网。',
    };
  }
  return { ok: true, printer };
}

function validateDirectPrinterInput(target) {
  if (!target || typeof target !== 'object') throw new Error('打印机参数无效');
  const ip = String(target.ip || '').trim();
  if (!isValidIpv4(ip)) throw new Error('打印机 IP 地址无效');
  const port = parseInt(target.port, 10) || 631;
  if (port < 1 || port > 65535) throw new Error('打印机端口无效');
  const protocol = target.protocol === 'tcp' ? 'tcp' : 'ipp';

  let rawPort;
  if (target.rawPort !== undefined && target.rawPort !== null && target.rawPort !== '') {
    const parsedRaw = Number(target.rawPort);
    if (!Number.isInteger(parsedRaw) || parsedRaw < 0 || parsedRaw > 65535) {
      throw new Error('RAW 打印端口无效');
    }
    rawPort = parsedRaw;
  } else if (protocol === 'tcp') {
    rawPort = port;
  } else if (target.hasRaw === true) {
    rawPort = 9100;
  } else {
    rawPort = 0;
  }

  const name = String(target.name || '').replace(/[\r\n\t"'`$]/g, ' ').trim().slice(0, 80);
  let ippUrl = '';
  if (protocol === 'ipp' && target.ippUrl) {
    try {
      const parsed = new URL(String(target.ippUrl));
      if (
        parsed.protocol === 'http:' &&
        parsed.hostname === ip &&
        (parsed.port ? Number(parsed.port) === port : port === 80)
      ) {
        const cleanPath = parsed.pathname && /^\/[A-Za-z0-9._\-\/]*$/.test(parsed.pathname)
          ? parsed.pathname
          : '/ipp/print';
        ippUrl = `http://${ip}:${port}${cleanPath}`;
      }
    } catch {}
  }

  return { ip, port, rawPort, protocol, name, ippUrl };
}

module.exports = {
  MDNS_SERVICES,
  VIRTUAL_IFACE_RE,
  PS_PRINTER_SNAPSHOT_SCRIPT,
  PS_ADD_PRINTER_SCRIPT,
  isValidIpv4,
  extractIpv4List,
  parseManualPrinterTarget,
  parseWindowsPrintersOutput,
  annotatePrinterAvailability,
  collectLocalIpv4Interfaces,
  collectGatewayCandidates,
  probeTcpPort,
  encodeIppAttr,
  buildIppGetAttributes,
  parseIppAttributes,
  postIppRequest,
  queryIppPrinter,
  buildMdnsQuery,
  readDnsName,
  parseDnsTxt,
  parseMdnsPacket,
  discoverMdnsPrinters,
  buildWsdProbeXml,
  parseWsdResponse,
  discoverWsdPrinters,
  matchesInstalledPrinterName,
  inspectPrinterCandidate,
  discoverNetworkPrinters,
  probePrinterByIp,
  validateDirectPrinterInput,
};
