'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  validateConfig,
  validateServerProfileInput,
  validatePasswordInput,
  validateVerificationMethod,
  validateDeviceInput,
  createStore,
} = require('../core/config.cjs');

test('参数校验拒绝非法路径、注入字符与弱密码', () => {
  assert.throws(() => validateConfig({ customExePath: 'relative\\rustdesk.exe' }), /绝对路径/);
  assert.throws(() => validateServerProfileInput({ host: '1.2.3.4;whoami', key: 'abc' }), /非法空白或特殊字符/);
  assert.throws(() => validateServerProfileInput({ host: '1.2.3.4', api: 'ftp://example.com' }), /http:\/\/ 或 https:\/\//);
  assert.throws(() => validateServerProfileInput({ host: '', key: 'abc' }), /必须先填写 ID 服务器/);

  assert.throws(() => validatePasswordInput('12345'), /6~128/);
  assert.throws(() => validatePasswordInput('pass\nword'), /换行/);
  assert.equal(validatePasswordInput('StrongPass123!'), 'StrongPass123!');

  assert.throws(() => validateVerificationMethod('unknown-mode'), /不支持/);
  assert.equal(validateVerificationMethod('use-permanent-password'), 'use-permanent-password');

  const dev = validateDeviceInput({ id: '111 222 333', name: '办公室主机', group: '公司' });
  assert.equal(dev.id, '111222333');
  assert.equal(dev.name, '办公室主机');
});

test('createStore 加密保存服务器方案 Key 并支持设备簿去重与导入合并', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-store-'));
  try {
    const store = createStore({
      dataDir: dir,
      protectSecret: async (plain) => `ENC(${Buffer.from(plain, 'utf8').toString('base64')})`,
      unprotectSecret: async (cipher) => Buffer.from(cipher.slice(4, -1), 'base64').toString('utf8'),
    });

    const saveRes = await store.saveProfile({
      name: '自建测试节点',
      host: 'rdp.example.com',
      relay: '',
      api: '',
      key: 'SECRET_PUBLIC_KEY_001',
      directServer: true,
    });
    assert.equal(saveRes.saved.hasKey, true);
    assert.equal('key' in saveRes.saved, false);

    // 确认磁盘文件中不含明文 key
    const rawDisk = fs.readFileSync(store.profilesPath, 'utf8');
    assert.equal(rawDisk.includes('SECRET_PUBLIC_KEY_001'), false);
    assert.equal(rawDisk.includes('ENC('), true);

    const revealed = await store.getProfileWithSecret(saveRes.saved.id);
    assert.equal(revealed.key, 'SECRET_PUBLIC_KEY_001');

    // 设备簿新增、置顶与合并历史去重
    store.upsertDevice({ id: '123456789', name: '家里电脑', group: '家里', pinned: false });
    store.upsertDevice({ id: '987654321', name: '公司电脑', group: '公司', pinned: true });
    let list = store.listDevices();
    assert.equal(list[0].id, '987654321');

    const merged = store.mergeImportedDevices([
      { id: '123456789', hostname: 'DUPLICATE-HOME', username: 'bob', platform: 'Windows' },
      { id: '555666777', hostname: 'NAS-BOX', username: 'admin', platform: 'Linux' },
    ]);
    assert.equal(merged.added, 1);
    assert.equal(merged.devices.length, 3);
    assert.equal(merged.devices.find((d) => d.id === '123456789').name, '家里电脑');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
