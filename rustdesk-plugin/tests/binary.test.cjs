'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  verifyPeArch,
  discoverBinary,
  selectWindowsReleaseAsset,
  downloadLatestBinary,
} = require('../core/binary.cjs');

function makeMinimalPeBuffer(machine) {
  const buf = Buffer.alloc(1024 * 1024 + 256);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c);
  buf.writeUInt32LE(0x00004550, 0x80); // PE\0\0
  buf.writeUInt16LE(machine, 0x84);
  return buf;
}

test('selectWindowsReleaseAsset 优先选择 Windows .msi（x64/arm64），ia32 回退 .exe', () => {
  const assets = [
    { name: 'rustdesk-1.5.5-x86_64.exe', size: 200, browser_download_url: 'https://example.com/x64.exe' },
    { name: 'rustdesk-1.5.5-x86_64.msi', size: 100, browser_download_url: 'https://example.com/x64.msi' },
    { name: 'rustdesk-1.5.5-aarch64.exe', size: 300, browser_download_url: 'https://example.com/arm64.exe' },
    { name: 'rustdesk-1.5.5-aarch64.msi', size: 310, browser_download_url: 'https://example.com/arm64.msi' },
    { name: 'rustdesk-1.5.5-x86-sciter.exe', size: 150, browser_download_url: 'https://example.com/x86.exe' },
  ];
  const x64 = selectWindowsReleaseAsset(assets, 'x64');
  assert.equal(x64.name, 'rustdesk-1.5.5-x86_64.msi');
  assert.equal(x64.kind, 'msi');

  const arm64 = selectWindowsReleaseAsset(assets, 'arm64');
  assert.equal(arm64.name, 'rustdesk-1.5.5-aarch64.msi');
  assert.equal(arm64.kind, 'msi');

  const ia32 = selectWindowsReleaseAsset(assets, 'ia32');
  assert.equal(ia32.name, 'rustdesk-1.5.5-x86-sciter.exe');
  assert.equal(ia32.kind, 'exe');
});

test('discoverBinary 严格限定只选用 plugin-data/bin 或用户手动路径，不自动占用外部安装', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-bin-'));
  try {
    const dataDir = path.join(root, 'plugin-data');
    const managedBin = path.join(dataDir, 'bin');
    const localPortable = path.join(root, 'localapp', 'rustdesk');
    fs.mkdirSync(localPortable, { recursive: true });
    fs.writeFileSync(path.join(localPortable, 'rustdesk.exe'), 'stub');
    fs.writeFileSync(path.join(localPortable, 'librustdesk.dll'), 'stub');

    const env = {
      ProgramFiles: path.join(root, 'nonexistent-pf'),
      LOCALAPPDATA: path.join(root, 'localapp'),
      'ProgramFiles(x86)': path.join(root, 'nonexistent-pf86'),
    };

    // 即使外部存在 rustdesk.exe，插件统一目录未安装时 ready 仍应为 false，且记入 externalDetected
    const emptyRes = await discoverBinary({ dataDir, env });
    assert.equal(emptyRes.ready, false);
    assert.equal(emptyRes.dir, managedBin);
    assert.equal(emptyRes.externalDetected.length, 1);

    // 统一目录放入内核后，优先使用轻匣统一内核
    fs.mkdirSync(managedBin, { recursive: true });
    fs.writeFileSync(path.join(managedBin, 'rustdesk.exe'), 'stub');
    fs.writeFileSync(path.join(managedBin, 'librustdesk.dll'), 'stub');

    const readyRes = await discoverBinary({ dataDir, env });
    assert.equal(readyRes.ready, true);
    assert.equal(readyRes.source, 'plugin-managed');
    assert.equal(readyRes.exePath, path.join(managedBin, 'rustdesk.exe'));
    assert.equal(readyRes.isUnpacked, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('downloadLatestBinary 解包 MSI 到 plugin-data/bin、校验 PE 架构并写入 manifest.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-dl-'));
  try {
    const peBuf = makeMinimalPeBuffer(0x8664);
    const fakeMsiBuf = Buffer.alloc(1024 * 1024 + 64, 0x41);
    const fakeFetch = async (url) => {
      if (url.includes('api.github.com')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              tag_name: '1.5.5',
              published_at: '2026-01-01T00:00:00Z',
              assets: [
                { name: 'rustdesk-1.5.5-x86_64.msi', size: fakeMsiBuf.length, browser_download_url: 'https://github.com/rustdesk/rustdesk/releases/download/1.5.5/rustdesk-1.5.5-x86_64.msi' },
              ],
            };
          },
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => String(fakeMsiBuf.length) },
        body: Readable.from([fakeMsiBuf]),
      };
    };

    const stages = [];
    const inspected = await downloadLatestBinary({
      dataDir: dir,
      fetchImpl: fakeFetch,
      arch: 'x64',
      onProgress: (p) => stages.push(p.stage),
      msiRunner: async (_msiPath, targetDir) => {
        const appSub = path.join(targetDir, 'PFiles64', 'RustDesk');
        fs.mkdirSync(path.join(appSub, 'data'), { recursive: true });
        fs.writeFileSync(path.join(appSub, 'RustDesk.exe'), peBuf);
        fs.writeFileSync(path.join(appSub, 'librustdesk.dll'), 'dll');
        fs.writeFileSync(path.join(appSub, 'data', 'flutter_assets'), 'data');
      },
    });

    assert.equal(inspected.ready, true);
    assert.equal(inspected.isUnpacked, true);
    assert.equal(inspected.source, 'plugin-managed');
    assert.equal(inspected.dir, path.join(dir, 'bin'));
    assert.equal(fs.existsSync(path.join(dir, 'bin', 'data', 'flutter_assets')), true);
    assert.equal(verifyPeArch(inspected.exePath, 'amd64'), true);
    assert.equal(inspected.manifest.version, '1.5.5');
    assert.equal(inspected.manifest.kind, 'msi');
    assert.equal(inspected.manifest.sha256.length, 64);
    assert.equal(stages.includes('extracting'), true);
    assert.equal(stages.includes('done'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
