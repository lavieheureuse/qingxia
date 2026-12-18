'use strict';

// RustDesk 配置字符串编解码（反转无填充 Base64 JSON）、TOML 解析与设备 ID 校验格式化。

function normalizePeerId(raw) {
  const cleaned = String(raw || '').replace(/[\s-]+/g, '').trim();
  if (!cleaned) return '';
  if (!/^\d{6,15}$/.test(cleaned)) {
    const err = new Error('RustDesk 设备 ID 应为 6~15 位数字');
    err.code = 'INVALID_PEER_ID';
    throw err;
  }
  return cleaned;
}

function formatPeerId(id) {
  const digits = String(id || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.length <= 3) return digits;
  const parts = [];
  let rest = digits;
  while (rest.length > 3) {
    parts.unshift(rest.slice(-3));
    rest = rest.slice(0, -3);
  }
  if (rest) parts.unshift(rest);
  return parts.join(' ');
}

function encodeConfigString(config = {}) {
  const payload = {
    host: String(config.host || '').trim(),
    relay: String(config.relay || '').trim(),
    api: String(config.api || '').trim(),
    key: String(config.key || '').trim(),
  };
  const compactJson = JSON.stringify(payload);
  const b64 = Buffer.from(compactJson, 'utf8').toString('base64').replace(/=+$/, '');
  return b64.split('').reverse().join('');
}

function decodeConfigString(rawInput) {
  let raw = String(rawInput || '').trim();
  if (!raw) {
    const err = new Error('配置码不能为空');
    err.code = 'INVALID_CONFIG_CODE';
    throw err;
  }
  if (/^rustdesk:\/\/config\//i.test(raw)) {
    raw = raw.slice('rustdesk://config/'.length);
  }
  raw = raw.replace(/\s+/g, '');
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw.split('').reverse().join(''))) {
    const err = new Error('配置码格式无效：不是合法的 RustDesk 配置串');
    err.code = 'INVALID_CONFIG_CODE';
    throw err;
  }
  const reversed = raw.split('').reverse().join('');
  const padLen = (4 - (reversed.length % 4)) % 4;
  const padded = reversed + '='.repeat(padLen);
  let parsed;
  try {
    const jsonText = Buffer.from(padded, 'base64').toString('utf8');
    parsed = JSON.parse(jsonText);
  } catch (_) {
    const err = new Error('配置码解码失败，请确认已完整复制自建服务器配置串');
    err.code = 'INVALID_CONFIG_CODE';
    throw err;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('配置码内容格式无效');
    err.code = 'INVALID_CONFIG_CODE';
    throw err;
  }
  for (const field of ['host', 'relay', 'api', 'key']) {
    if (parsed[field] !== undefined && typeof parsed[field] !== 'string') {
      const err = new Error(`配置码字段 ${field} 类型无效`);
      err.code = 'INVALID_CONFIG_CODE';
      throw err;
    }
  }
  return {
    host: String(parsed.host || '').trim(),
    relay: String(parsed.relay || '').trim(),
    api: String(parsed.api || '').trim(),
    key: String(parsed.key || '').trim(),
  };
}

function unquoteTomlValue(rawValue) {
  const val = String(rawValue || '').trim();
  if (!val) return '';
  if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
    return val.slice(1, -1);
  }
  if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
    return val.slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t');
  }
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(val)) return Number(val);
  return val;
}

function stripTomlInlineComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (!quote) quote = ch;
      else if (quote === ch) quote = '';
      continue;
    }
    if (ch === '#' && !quote) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseSimpleToml(text) {
  const root = {};
  let current = root;
  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = stripTomlInlineComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (sectionMatch) {
      const section = sectionMatch[1];
      if (!root[section] || typeof root[section] !== 'object') {
        root[section] = {};
      }
      current = root[section];
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (kvMatch) {
      const key = kvMatch[1];
      const rawVal = kvMatch[2].trim();
      current[key] = unquoteTomlValue(rawVal);
    }
  }
  return root;
}

function parseRustDesk2Toml(text) {
  const parsed = parseSimpleToml(text);
  const options = parsed.options && typeof parsed.options === 'object' ? parsed.options : {};
  const directRaw = String(options['direct-server'] || '').trim().toUpperCase();
  const verificationMethod = String(options['verification-method'] || '').trim();
  return {
    rendezvousServer: String(parsed.rendezvous_server || '').trim(),
    natType: Number.isFinite(parsed.nat_type) ? parsed.nat_type : null,
    localIpAddr: String(options['local-ip-addr'] || '').trim(),
    host: String(options['custom-rendezvous-server'] || '').trim(),
    relay: String(options['relay-server'] || '').trim(),
    api: String(options['api-server'] || '').trim(),
    key: String(options.key || '').trim(),
    directServer: directRaw === 'Y' || directRaw === 'TRUE' || directRaw === '1',
    verificationMethod: verificationMethod || 'use-both-passwords',
    allowRemoteConfigModification: String(options['allow-remote-config-modification'] || '').trim().toUpperCase() === 'Y',
  };
}

function parsePeerToml(id, text) {
  const parsed = parseSimpleToml(text);
  const info = parsed.info && typeof parsed.info === 'object' ? parsed.info : {};
  return {
    id: String(id || '').trim(),
    hostname: String(info.hostname || '').trim(),
    username: String(info.username || '').trim(),
    platform: String(info.platform || '').trim(),
    hasSavedPassword: Boolean(parsed.password),
  };
}

function formatTomlString(value) {
  const str = String(value === undefined || value === null ? '' : value);
  if (!str.includes("'") && !str.includes('\n') && !str.includes('\r')) {
    return `'${str}'`;
  }
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

function updateRustDesk2TomlOptions(originalText, optionsPatch = {}, topLevelPatch = {}) {
  const lines = String(originalText || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length === 1 && lines[0] === '') lines.length = 0;

  // 查找第一个 [section] 行索引（用于区分顶层键与 [options] 节）
  let firstSectionIdx = lines.findIndex((line) => /^\s*\[[A-Za-z0-9_.-]+\]\s*(?:#.*)?$/.test(line));
  if (firstSectionIdx === -1) firstSectionIdx = lines.length;

  // 1) 处理顶层键
  const topPending = Object.assign({}, topLevelPatch);
  const topOut = [];
  for (let i = 0; i < firstSectionIdx; i += 1) {
    const line = lines[i];
    const kv = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (kv && Object.prototype.hasOwnProperty.call(topPending, kv[1])) {
      const nextVal = topPending[kv[1]];
      delete topPending[kv[1]];
      if (nextVal !== null && nextVal !== undefined) {
        topOut.push(`${kv[1]} = ${formatTomlString(nextVal)}`);
      }
      continue;
    }
    topOut.push(line);
  }
  for (const [k, v] of Object.entries(topPending)) {
    if (v !== null && v !== undefined && v !== '') {
      topOut.push(`${k} = ${formatTomlString(v)}`);
    }
  }

  // 2) 重建后续 section，并原地更新/增删 [options]
  const restLines = lines.slice(firstSectionIdx);
  const optPending = Object.assign({}, optionsPatch);
  const restOut = [];
  let inOptions = false;
  let sawOptionsSection = false;

  const flushOptionsPending = () => {
    for (const [k, v] of Object.entries(optPending)) {
      if (v !== '' && v !== null && v !== undefined) {
        restOut.push(`${k} = ${formatTomlString(v)}`);
      }
    }
  };

  for (const line of restLines) {
    const secMatch = /^\s*\[([A-Za-z0-9_.-]+)\]\s*(?:#.*)?$/.exec(line);
    if (secMatch) {
      if (inOptions) {
        flushOptionsPending();
        for (const k of Object.keys(optPending)) delete optPending[k];
      }
      inOptions = secMatch[1] === 'options';
      if (inOptions) sawOptionsSection = true;
      restOut.push(line);
      continue;
    }

    if (inOptions) {
      const kv = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (kv && Object.prototype.hasOwnProperty.call(optPending, kv[1])) {
        const nextVal = optPending[kv[1]];
        delete optPending[kv[1]];
        if (nextVal !== '' && nextVal !== null && nextVal !== undefined) {
          restOut.push(`${kv[1]} = ${formatTomlString(nextVal)}`);
        }
        continue;
      }
    }

    restOut.push(line);
  }

  if (inOptions) {
    flushOptionsPending();
  } else if (!sawOptionsSection) {
    const entries = Object.entries(optPending).filter(([, v]) => v !== '' && v !== null && v !== undefined);
    if (entries.length > 0) {
      if (topOut.length > 0 && topOut[topOut.length - 1] !== '') topOut.push('');
      restOut.push('[options]');
      for (const [k, v] of entries) {
        restOut.push(`${k} = ${formatTomlString(v)}`);
      }
    }
  }

  const combined = [...topOut, ...restOut];
  while (combined.length > 0 && combined[combined.length - 1] === '') {
    combined.pop();
  }
  return combined.length > 0 ? `${combined.join('\n')}\n` : '';
}

function parseRustDeskServerLog(logText) {
  const raw = String(logText || '');
  if (!raw.trim()) {
    return {
      status: 'unknown',
      targetHost: '',
      latencyMs: null,
      directListening: null,
      retryCount: 0,
    };
  }

  let sliceStart = raw.lastIndexOf('start --server');
  if (sliceStart < 0) sliceStart = raw.lastIndexOf('start rendezvous mediator of ');
  const section = sliceStart >= 0 ? raw.slice(sliceStart) : raw;
  const lines = section.split(/\r?\n/);

  let targetHost = '';
  let directListening = null;
  let latencyMs = null;
  let retryCount = 0;
  let lastOnlineIdx = -1;
  let lastRetryIdx = -1;
  let keyMismatch = false;
  let connectError = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;

    const mediatorMatch = /start rendezvous mediator of\s+([^\s\r\n]+)/i.exec(line);
    if (mediatorMatch) {
      targetHost = mediatorMatch[1].trim();
      latencyMs = null;
      retryCount = 0;
      lastOnlineIdx = -1;
      lastRetryIdx = -1;
      keyMismatch = false;
      connectError = false;
      continue;
    }

    if (/Direct server listening on:\s*Some\(Ok\(/i.test(line)) {
      directListening = true;
      continue;
    }
    if (/Direct server listening on:\s*(?:None|Some\(Err\()/i.test(line)) {
      directListening = false;
      continue;
    }

    const latMatch = /Latency of\s+\S+:\s*([0-9]+(?:\.[0-9]+)?)\s*(ms|s)\b/i.exec(line);
    if (latMatch) {
      const val = Number(latMatch[1]);
      if (Number.isFinite(val)) {
        latencyMs = latMatch[2].toLowerCase() === 's' ? Math.round(val * 1000) : Math.round(val);
      }
      lastOnlineIdx = i;
      retryCount = 0;
      connectError = false;
      continue;
    }

    if (/\b(?:Handle intranet|key confirmed|Register peer response)\b/i.test(line)) {
      lastOnlineIdx = i;
      retryCount = 0;
      connectError = false;
      continue;
    }

    if (/register_pk of\s+\S+\s+due to key not confirmed/i.test(line)) {
      lastRetryIdx = i;
      retryCount += 1;
      continue;
    }

    if (/key mismatch|invalid key|key not match/i.test(line)) {
      keyMismatch = true;
      continue;
    }

    if (/failed to (?:connect|resolve).*rendezvous/i.test(line)) {
      connectError = true;
    }
  }

  let status = 'unknown';
  if (keyMismatch) {
    status = 'key_mismatch';
  } else if (lastOnlineIdx > lastRetryIdx && !connectError) {
    status = 'online';
  } else if (retryCount >= 2 || connectError) {
    status = 'offline';
  } else if (targetHost) {
    status = 'connecting';
  }

  return {
    status,
    targetHost,
    latencyMs,
    directListening,
    retryCount,
  };
}

module.exports = {
  normalizePeerId,
  formatPeerId,
  encodeConfigString,
  decodeConfigString,
  parseSimpleToml,
  parseRustDesk2Toml,
  parsePeerToml,
  updateRustDesk2TomlOptions,
  parseRustDeskServerLog,
};
