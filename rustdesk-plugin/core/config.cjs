'use strict';

// 配置校验、服务器方案（DPAPI 加密 Key）、本地设备簿与原子读写存储。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizePeerId } = require('./rustdesk-codec.cjs');

const VALID_VERIFICATION_METHODS = new Set([
  'use-permanent-password',
  'use-both-passwords',
  'use-temporary-password',
]);

const DEFAULT_CONFIG = Object.freeze({
  customExePath: '',
  activeProfileId: '',
  verificationMethod: 'use-permanent-password',
  directServer: false,
  autoStartPortable: false,
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function asBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

function createConfigError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function maskKeyPreview(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function normalizeConfig(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const method = asString(src.verificationMethod).trim();
  return {
    customExePath: asString(src.customExePath).trim(),
    activeProfileId: asString(src.activeProfileId).trim(),
    verificationMethod: VALID_VERIFICATION_METHODS.has(method) ? method : DEFAULT_CONFIG.verificationMethod,
    directServer: asBoolean(src.directServer, false),
    autoStartPortable: asBoolean(src.autoStartPortable, false),
  };
}

function validateConfig(raw) {
  const cfg = normalizeConfig(raw);
  if (cfg.customExePath) {
    if (/[\0\r\n]/.test(cfg.customExePath) || !path.isAbsolute(cfg.customExePath)) {
      throw createConfigError('INVALID_CONFIG', '本地 RustDesk 路径必须是有效的绝对路径');
    }
  }
  return cfg;
}

function validateServerField(value, label) {
  const trimmed = asString(value).trim();
  if (!trimmed) return '';
  if (trimmed.length > 256 || /[\0\r\n\s"'`&|;<>^%$]/.test(trimmed)) {
    throw createConfigError('INVALID_SERVER_PROFILE', `${label}包含非法空白或特殊字符`);
  }
  return trimmed;
}

function validateServerProfileInput(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const id = asString(src.id).trim();
  const name = asString(src.name).trim();
  const host = validateServerField(src.host, 'ID 服务器');
  const relay = validateServerField(src.relay, '中继服务器');
  const api = validateServerField(src.api, 'API 服务器');
  const key = validateServerField(src.key, 'Key');
  const directServer = asBoolean(src.directServer, false);

  if (api) {
    let parsed;
    try {
      parsed = new URL(api);
    } catch (_) {
      throw createConfigError('INVALID_SERVER_PROFILE', 'API 服务器地址格式无效（需包含 http:// 或 https://）');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      throw createConfigError('INVALID_SERVER_PROFILE', 'API 服务器仅支持 http:// 或 https:// 地址');
    }
  }
  if ((relay || key || api) && !host) {
    throw createConfigError('INVALID_SERVER_PROFILE', '填写中继服务器、API 服务器或 Key 时，必须先填写 ID 服务器');
  }
  return {
    id,
    name: name.slice(0, 60) || (host ? host : '官方公共服务器'),
    host,
    relay,
    api,
    key,
    directServer,
  };
}

function validatePasswordInput(password) {
  if (typeof password !== 'string') {
    throw createConfigError('INVALID_PASSWORD', '固定密码格式无效');
  }
  if (/[\0\r\n]/.test(password)) {
    throw createConfigError('INVALID_PASSWORD', '固定密码不能包含换行或空字符');
  }
  if (password.length < 6 || password.length > 128) {
    throw createConfigError('INVALID_PASSWORD', '固定密码长度建议为 6~128 个字符');
  }
  return password;
}

function validateVerificationMethod(method) {
  const cleaned = asString(method).trim();
  if (!VALID_VERIFICATION_METHODS.has(cleaned)) {
    throw createConfigError('INVALID_VERIFICATION_METHOD', '不支持的密码验证方式');
  }
  return cleaned;
}

function validateDeviceInput(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const id = normalizePeerId(src.id);
  if (!id) {
    throw createConfigError('INVALID_DEVICE', '请输入 6~15 位 RustDesk 设备 ID');
  }
  const name = asString(src.name).replace(/[\r\n]+/g, ' ').trim().slice(0, 64);
  const group = asString(src.group).replace(/[\r\n]+/g, ' ').trim().slice(0, 32) || '常用';
  const note = asString(src.note).replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  const hostname = asString(src.hostname).replace(/[\r\n]+/g, ' ').trim().slice(0, 64);
  const username = asString(src.username).replace(/[\r\n]+/g, ' ').trim().slice(0, 64);
  const platform = asString(src.platform).replace(/[\r\n]+/g, ' ').trim().slice(0, 32);
  return {
    id,
    name: name || hostname || `设备 ${id}`,
    group,
    note,
    hostname,
    username,
    platform,
    pinned: asBoolean(src.pinned, false),
  };
}

function readJsonSafe(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch (error) {
    if (error && error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function writeJsonAtomicSync(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch (_) {
      /* ignore cleanup error */
    }
    throw error;
  }
}

function createStore({ dataDir, protectSecret, unprotectSecret }) {
  if (!dataDir) throw new Error('dataDir 不能为空');
  const configPath = path.join(dataDir, 'config.json');
  const devicesPath = path.join(dataDir, 'devices.json');
  const profilesPath = path.join(dataDir, 'profiles.json');

  function loadConfig() {
    try {
      const raw = readJsonSafe(configPath, null);
      if (!raw) return Object.assign({}, DEFAULT_CONFIG);
      return validateConfig(raw);
    } catch (_) {
      return Object.assign({}, DEFAULT_CONFIG);
    }
  }

  function saveConfig(patch) {
    const current = loadConfig();
    const next = validateConfig(Object.assign({}, current, isPlainObject(patch) ? patch : {}));
    writeJsonAtomicSync(configPath, next);
    return next;
  }

  function loadRawDevices() {
    try {
      const list = readJsonSafe(devicesPath, []);
      if (!Array.isArray(list)) return [];
      const seen = new Set();
      const out = [];
      for (const item of list) {
        try {
          const valid = validateDeviceInput(item);
          if (seen.has(valid.id)) continue;
          seen.add(valid.id);
          out.push(Object.assign(valid, {
            createdAt: asString(item.createdAt) || new Date().toISOString(),
            updatedAt: asString(item.updatedAt) || new Date().toISOString(),
            lastConnectedAt: asString(item.lastConnectedAt) || '',
          }));
        } catch (_) {
          /* skip invalid entry */
        }
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  function saveRawDevices(list) {
    writeJsonAtomicSync(devicesPath, list);
  }

  function sortDevices(list) {
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.lastConnectedAt !== b.lastConnectedAt) {
        return a.lastConnectedAt > b.lastConnectedAt ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }

  function listDevices() {
    return sortDevices(loadRawDevices());
  }

  function upsertDevice(input) {
    const valid = validateDeviceInput(input);
    const list = loadRawDevices();
    const now = new Date().toISOString();
    const idx = list.findIndex((item) => item.id === valid.id);
    if (idx >= 0) {
      const prev = list[idx];
      list[idx] = Object.assign({}, prev, valid, { updatedAt: now });
    } else {
      list.push(Object.assign({}, valid, {
        createdAt: now,
        updatedAt: now,
        lastConnectedAt: '',
      }));
    }
    saveRawDevices(list);
    return sortDevices(list);
  }

  function deleteDevice(id) {
    const cleanId = normalizePeerId(id);
    const list = loadRawDevices().filter((item) => item.id !== cleanId);
    saveRawDevices(list);
    return sortDevices(list);
  }

  function togglePinDevice(id) {
    const cleanId = normalizePeerId(id);
    const list = loadRawDevices();
    const target = list.find((item) => item.id === cleanId);
    if (!target) throw createConfigError('DEVICE_NOT_FOUND', '未找到指定设备');
    target.pinned = !target.pinned;
    target.updatedAt = new Date().toISOString();
    saveRawDevices(list);
    return sortDevices(list);
  }

  function markDeviceConnected(id) {
    const cleanId = normalizePeerId(id);
    const list = loadRawDevices();
    const target = list.find((item) => item.id === cleanId);
    if (!target) return sortDevices(list);
    target.lastConnectedAt = new Date().toISOString();
    saveRawDevices(list);
    return sortDevices(list);
  }

  function mergeImportedDevices(peers) {
    if (!Array.isArray(peers) || peers.length === 0) {
      return { added: 0, devices: listDevices() };
    }
    const list = loadRawDevices();
    const existing = new Set(list.map((d) => d.id));
    const now = new Date().toISOString();
    let added = 0;
    for (const peer of peers) {
      try {
        const cleanId = normalizePeerId(peer && peer.id);
        if (!cleanId || existing.has(cleanId)) continue;
        existing.add(cleanId);
        list.push(validateDeviceInput({
          id: cleanId,
          name: peer.hostname || `设备 ${cleanId}`,
          group: '历史导入',
          note: peer.username ? `系统用户：${peer.username}` : '',
          hostname: peer.hostname || '',
          username: peer.username || '',
          platform: peer.platform || '',
          pinned: false,
        }));
        const inserted = list[list.length - 1];
        inserted.createdAt = now;
        inserted.updatedAt = now;
        inserted.lastConnectedAt = '';
        added += 1;
      } catch (_) {
        /* ignore invalid peer id */
      }
    }
    if (added > 0) saveRawDevices(list);
    return { added, devices: sortDevices(list) };
  }

  function loadRawProfiles() {
    try {
      const list = readJsonSafe(profilesPath, []);
      return Array.isArray(list) ? list.filter((p) => isPlainObject(p) && typeof p.id === 'string' && p.id) : [];
    } catch (_) {
      return [];
    }
  }

  function sanitizeProfile(item) {
    return {
      id: item.id,
      name: asString(item.name) || item.host || '未命名方案',
      host: asString(item.host),
      relay: asString(item.relay),
      api: asString(item.api),
      directServer: Boolean(item.directServer),
      hasKey: Boolean(item.keyEnc),
      keyPreview: asString(item.keyPreview),
      updatedAt: asString(item.updatedAt),
    };
  }

  function listProfiles() {
    return loadRawProfiles().map(sanitizeProfile);
  }

  async function saveProfile(input) {
    const valid = validateServerProfileInput(input);
    const profiles = loadRawProfiles();
    const now = new Date().toISOString();
    const existingIdx = valid.id ? profiles.findIndex((p) => p.id === valid.id) : -1;
    const prev = existingIdx >= 0 ? profiles[existingIdx] : null;

    let keyEnc = '';
    let keyPreview = '';
    if (valid.key) {
      if (typeof protectSecret !== 'function') {
        throw createConfigError('CREDENTIAL_UNAVAILABLE', '当前环境不支持 Windows DPAPI 加密保护');
      }
      keyEnc = await protectSecret(valid.key);
      keyPreview = maskKeyPreview(valid.key);
    } else if (prev && input && input.keepExistingKey && prev.keyEnc) {
      keyEnc = prev.keyEnc;
      keyPreview = prev.keyPreview || '';
    }

    const record = {
      id: valid.id || crypto.randomUUID(),
      name: valid.name,
      host: valid.host,
      relay: valid.relay,
      api: valid.api,
      directServer: valid.directServer,
      keyEnc,
      keyPreview,
      updatedAt: now,
    };

    if (existingIdx >= 0) profiles[existingIdx] = record;
    else profiles.unshift(record);
    writeJsonAtomicSync(profilesPath, profiles);
    return {
      saved: sanitizeProfile(record),
      profiles: profiles.map(sanitizeProfile),
    };
  }

  function deleteProfile(id) {
    const cleanId = asString(id).trim();
    const profiles = loadRawProfiles().filter((p) => p.id !== cleanId);
    writeJsonAtomicSync(profilesPath, profiles);
    const cfg = loadConfig();
    if (cfg.activeProfileId === cleanId) {
      saveConfig({ activeProfileId: '' });
    }
    return profiles.map(sanitizeProfile);
  }

  async function getProfileWithSecret(id) {
    const cleanId = asString(id).trim();
    const record = loadRawProfiles().find((p) => p.id === cleanId);
    if (!record) throw createConfigError('PROFILE_NOT_FOUND', '未找到对应的服务器方案');
    let key = '';
    if (record.keyEnc) {
      if (typeof unprotectSecret !== 'function') {
        throw createConfigError('CREDENTIAL_UNAVAILABLE', '当前环境不支持 Windows DPAPI 解密');
      }
      key = await unprotectSecret(record.keyEnc);
    }
    return {
      id: record.id,
      name: record.name,
      host: asString(record.host),
      relay: asString(record.relay),
      api: asString(record.api),
      directServer: Boolean(record.directServer),
      key,
    };
  }

  return {
    configPath,
    devicesPath,
    profilesPath,
    loadConfig,
    saveConfig,
    listDevices,
    upsertDevice,
    deleteDevice,
    togglePinDevice,
    markDeviceConnected,
    mergeImportedDevices,
    listProfiles,
    saveProfile,
    deleteProfile,
    getProfileWithSecret,
  };
}

module.exports = {
  DEFAULT_CONFIG,
  VALID_VERIFICATION_METHODS,
  maskKeyPreview,
  normalizeConfig,
  validateConfig,
  validateServerProfileInput,
  validatePasswordInput,
  validateVerificationMethod,
  validateDeviceInput,
  readJsonSafe,
  writeJsonAtomicSync,
  createStore,
};
