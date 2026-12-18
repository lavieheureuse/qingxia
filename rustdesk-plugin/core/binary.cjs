'use strict';

// RustDesk Windows 内核管理：严格统一存放于插件专属 plugin-data/bin，支持官方 MSI 下载解包、PE/SHA-256 校验与外部安装探测。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { finished } = require('node:stream/promises');
const { writeJsonAtomicSync, readJsonSafe } = require('./config.cjs');

const RELEASES_LATEST_API = 'https://api.github.com/repos/rustdesk/rustdesk/releases/latest';
const ARCH_MAP = { x64: 'amd64', arm64: 'arm64', ia32: 'x86' };
const PE_MACHINE_MAP = { amd64: 0x8664, arm64: 0xaa64, x86: 0x14c };
const USER_AGENT = 'qingxia-rustdesk-plugin/1.0.0';
const MIN_PKG_BYTES = 1024 * 1024;

function createBinaryError(code, message, options) {
  const err = new Error(message, options);
  err.code = code;
  return err;
}

function resolveArch(arch = process.arch) {
  return ARCH_MAP[String(arch || '')] || null;
}

function verifyPeArch(filePath, arch = resolveArch(process.arch)) {
  const mapped = ARCH_MAP[arch] || arch;
  const expectedMachine = PE_MACHINE_MAP[mapped];
  if (!expectedMachine) throw createBinaryError('UNSUPPORTED_ARCH', `不支持的系统架构：${arch}`);
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length || header.toString('ascii', 0, 2) !== 'MZ') {
      return false;
    }
    const offset = header.readUInt32LE(0x3c);
    if (offset > 1024 * 1024) return false;
    if (fs.readSync(fd, pe, 0, pe.length, offset) !== pe.length) return false;
    return pe.readUInt32LE(0) === 0x00004550 && pe.readUInt16LE(4) === expectedMachine;
  } finally {
    fs.closeSync(fd);
  }
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch (_) {
    return false;
  }
}

function detectBinaryVersion(exePath, timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!exePath || !isFile(exePath)) return resolve(null);
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const child = execFile(exePath, ['--version'], { windowsHide: true, timeout: timeoutMs, encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error && !stdout && !stderr) return finish(null);
        const output = `${stdout || ''}\n${stderr || ''}`;
        const match = /\b(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)\b/.exec(output);
        finish(match ? match[1] : null);
      });
      if (child && typeof child.on === 'function') {
        child.on('error', () => finish(null));
      }
    } catch (_) {
      finish(null);
    }
  });
}

function getExternalInstallCandidates({ env = process.env } = {}) {
  const list = [];
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const localAppData = env.LOCALAPPDATA || '';
  const programFilesX86 = env['ProgramFiles(x86)'] || '';

  list.push({ source: 'system', label: '系统安装版', exePath: path.join(programFiles, 'RustDesk', 'rustdesk.exe') });
  if (localAppData) {
    list.push({ source: 'local-portable', label: '本机用户版', exePath: path.join(localAppData, 'rustdesk', 'rustdesk.exe') });
    list.push({ source: 'local-programs', label: '用户安装版', exePath: path.join(localAppData, 'Programs', 'RustDesk', 'rustdesk.exe') });
  }
  if (programFilesX86) {
    list.push({ source: 'system-x86', label: '系统安装版 (x86)', exePath: path.join(programFilesX86, 'RustDesk', 'rustdesk.exe') });
  }
  return list;
}

function resolveExeInDir(dirPath) {
  const lower = path.join(dirPath, 'rustdesk.exe');
  if (isFile(lower)) return lower;
  const upper = path.join(dirPath, 'RustDesk.exe');
  if (isFile(upper)) return upper;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const match = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'rustdesk.exe');
    if (match) return path.join(dirPath, match.name);
  } catch (_) {
    /* ignore */
  }
  return lower;
}

function normalizeCandidateExePath(inputPath) {
  const raw = String(inputPath || '').trim();
  if (!raw) return '';
  const resolved = path.resolve(raw);
  try {
    if (fs.statSync(resolved).isDirectory()) {
      return resolveExeInDir(resolved);
    }
  } catch (_) {
    /* ignore */
  }
  if (!isFile(resolved)) {
    const dir = path.dirname(resolved);
    const base = path.basename(resolved).toLowerCase();
    if (base === 'rustdesk.exe' && fs.existsSync(dir)) {
      return resolveExeInDir(dir);
    }
  }
  return resolved;
}

async function inspectExecutable(exePath, meta = {}) {
  const normalized = normalizeCandidateExePath(exePath);
  if (!normalized || !isFile(normalized)) {
    return {
      ready: false,
      exePath: '',
      dir: '',
      source: meta.source || '',
      label: meta.label || '',
      version: null,
      isUnpacked: false,
      hasLibrustdeskDll: false,
      size: 0,
      manifest: null,
    };
  }
  const dir = path.dirname(normalized);
  const dllPath = path.join(dir, 'librustdesk.dll');
  const hasLibrustdeskDll = isFile(dllPath);
  const stat = fs.statSync(normalized);
  const manifest = readJsonSafe(path.join(dir, 'manifest.json'), null);
  const version = (await detectBinaryVersion(normalized)) || (manifest && manifest.version) || null;
  return {
    ready: true,
    exePath: normalized,
    dir,
    source: meta.source || 'custom',
    label: meta.label || '手动指定内核',
    version,
    isUnpacked: hasLibrustdeskDll,
    hasLibrustdeskDll,
    size: stat.size,
    manifest,
  };
}

function detectExternalInstallations({ env = process.env } = {}) {
  const found = [];
  const seen = new Set();
  for (const cand of getExternalInstallCandidates({ env })) {
    const resolved = normalizeCandidateExePath(cand.exePath);
    if (!resolved) continue;
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isFile(resolved)) {
      found.push({
        source: cand.source,
        label: cand.label,
        exePath: resolved,
        dir: path.dirname(resolved),
      });
    }
  }
  return found;
}

async function discoverBinary({ dataDir, customExePath = '', env = process.env } = {}) {
  const managedBinDir = dataDir ? path.join(dataDir, 'bin') : '';
  const candidates = [];
  if (customExePath) {
    candidates.push({ source: 'custom', label: '手动指定内核', exePath: customExePath });
  }
  if (managedBinDir) {
    candidates.push({ source: 'plugin-managed', label: '轻匣统一内核', exePath: resolveExeInDir(managedBinDir) });
  }

  let primary = null;
  for (const cand of candidates) {
    const resolved = normalizeCandidateExePath(cand.exePath);
    if (!resolved || !isFile(resolved)) continue;
    const inspected = await inspectExecutable(resolved, cand);
    if (inspected.ready) {
      primary = inspected;
      break;
    }
  }

  const externalDetected = detectExternalInstallations({ env });

  if (!primary) {
    return {
      ready: false,
      exePath: '',
      dir: managedBinDir,
      managedBinDir,
      source: '',
      label: '尚未安装插件内核',
      version: null,
      isUnpacked: false,
      hasLibrustdeskDll: false,
      size: 0,
      manifest: null,
      externalDetected,
    };
  }

  return Object.assign({}, primary, {
    managedBinDir,
    externalDetected,
  });
}

function selectWindowsReleaseAsset(assets, arch = process.arch) {
  const list = Array.isArray(assets) ? assets : [];
  const mapped = resolveArch(arch);
  if (!mapped) throw createBinaryError('UNSUPPORTED_ARCH', `不支持的系统架构：${arch}`);

  const pickByMatcher = (matcher, kind) => {
    const item = list.find((a) => a && typeof a.name === 'string' && matcher(a.name) && a.browser_download_url);
    return item ? { name: item.name, size: Number(item.size) || 0, downloadUrl: item.browser_download_url, arch: mapped, kind } : null;
  };

  let picked = null;
  let assetArchLabel = mapped;
  if (mapped === 'amd64') {
    assetArchLabel = 'x86_64';
    picked = pickByMatcher((n) => /^rustdesk-.*-x86_64\.msi$/i.test(n), 'msi')
      || pickByMatcher((n) => /^rustdesk-.*-x86_64\.exe$/i.test(n), 'exe');
  } else if (mapped === 'arm64') {
    assetArchLabel = 'aarch64';
    picked = pickByMatcher((n) => /^rustdesk-.*-aarch64\.msi$/i.test(n), 'msi')
      || pickByMatcher((n) => /^rustdesk-.*-aarch64\.exe$/i.test(n), 'exe');
  } else {
    assetArchLabel = 'x86';
    picked = pickByMatcher((n) => /^rustdesk-.*-x86(?:-sciter)?\.exe$/i.test(n) && !/x86_64/i.test(n), 'exe');
  }

  if (!picked) {
    throw createBinaryError('ASSET_NOT_FOUND', `官方最新 Release 中未找到适用于 ${assetArchLabel} 的 Windows 安装包`);
  }
  return picked;
}

async function fetchLatestRelease({ fetchImpl, arch = process.arch, signal } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetchImpl 不能为空');
  const res = await fetchImpl(RELEASES_LATEST_API, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/vnd.github+json',
    },
    timeoutMs: 20000,
    signal,
  });
  if (!res.ok) {
    throw createBinaryError('RELEASE_FETCH_FAILED', `查询 GitHub 最新版本失败（HTTP ${res.status}）`);
  }
  const data = await res.json();
  const tag = String((data && data.tag_name) || '').replace(/^v/i, '').trim();
  if (!tag) {
    throw createBinaryError('RELEASE_INVALID', 'GitHub Release 响应缺少版本号');
  }
  const asset = selectWindowsReleaseAsset(data.assets, arch);
  return {
    version: tag,
    tagName: data.tag_name,
    publishedAt: data.published_at || '',
    htmlUrl: data.html_url || '',
    assetName: asset.name,
    assetSize: asset.size,
    assetKind: asset.kind,
    downloadUrl: asset.downloadUrl,
    arch: asset.arch,
  };
}

function friendlyMsiError(exitCode, detail) {
  const code = Number(exitCode);
  if (code === 1618) return '系统正在执行另一项 Windows 安装任务，请稍后重试';
  if (code === 1625) return '系统策略禁止运行 Windows Installer（错误 1625）';
  if (code === 1603) return 'Windows Installer 解包受阻（错误 1603）';
  if (code === 1619) return '无法打开已下载的 MSI 安装包（错误 1619）';
  const cleaned = String(detail || '')
    .replace(/Command failed:\s*[^\r\n]*msiexec\.exe[^\r\n]*/gi, '')
    .trim();
  return cleaned ? cleaned.slice(0, 180) : (Number.isInteger(code) ? `退出码 ${code}` : '未知错误');
}

function findUnpackedAppDir(rootDir) {
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    let hasExe = false;
    let hasDll = false;
    for (const entry of entries) {
      if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower === 'rustdesk.exe') hasExe = true;
        if (lower === 'librustdesk.dll') hasDll = true;
      } else if (entry.isDirectory()) {
        stack.push(path.join(current, entry.name));
      }
    }
    if (hasExe && hasDll) return current;
  }
  return '';
}

function copyDirRecursiveSync(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyDirRecursiveSync(src, dest);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dest);
    }
  }
}

function defaultMsiRunner(msiPath, targetDir) {
  const msiexec = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe');
  return new Promise((resolve, reject) => {
    execFile(
      msiexec,
      ['/a', msiPath, '/qn', `TARGETDIR=${targetDir}`],
      { windowsHide: true, timeout: 120000 },
      (error, _stdout, stderr) => {
        if (error) {
          reject(createBinaryError('EXTRACT_FAILED', friendlyMsiError(error.code, stderr || error.message)));
        } else {
          resolve();
        }
      },
    );
  });
}

async function extractMsiAppDir(msiPath, outDir, options = {}) {
  const msiRunner = typeof options.msiRunner === 'function' ? options.msiRunner : defaultMsiRunner;
  const shortTemp = fs.mkdtempSync(path.join(os.tmpdir(), `rd-msi-${crypto.randomBytes(4).toString('hex')}-`));
  const tempMsi = path.join(shortTemp, 'pkg.msi');
  const tempTarget = path.join(shortTemp, 'out');
  fs.mkdirSync(tempTarget, { recursive: true });
  fs.copyFileSync(msiPath, tempMsi);

  try {
    await msiRunner(tempMsi, tempTarget);
    const appDir = findUnpackedAppDir(tempTarget);
    if (!appDir) {
      throw createBinaryError('EXTRACT_MISSING', '官方 MSI 解包后未找到 rustdesk.exe 与 librustdesk.dll');
    }
    copyDirRecursiveSync(appDir, outDir);
    const exePath = resolveExeInDir(outDir);
    if (!isFile(exePath)) {
      throw createBinaryError('EXTRACT_MISSING', '解包目录中缺少 rustdesk.exe');
    }
    return exePath;
  } finally {
    try {
      fs.rmSync(shortTemp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (_) {
      /* ignore */
    }
  }
}

function swapDirectorySync(stagedDir, targetDir) {
  const backupDir = `${targetDir}.old-${crypto.randomBytes(3).toString('hex')}`;
  let movedOld = false;
  try {
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      movedOld = true;
    }
    fs.renameSync(stagedDir, targetDir);
  } catch (error) {
    if (movedOld && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
      } catch (_) {
        /* ignore rollback failure */
      }
    }
    if (error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES')) {
      throw createBinaryError('FILE_IN_USE', '内核文件正在被占用，请先停止 RustDesk 服务或关闭远程窗口后重试', { cause: error });
    }
    throw error;
  }
  if (movedOld && fs.existsSync(backupDir)) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (_) {
      /* ignore leftover backup */
    }
  }
}

async function downloadLatestBinary({ dataDir, fetchImpl, arch = process.arch, onProgress, signal, msiRunner } = {}) {
  if (!dataDir) throw new Error('dataDir 不能为空');
  const release = await fetchLatestRelease({ fetchImpl, arch, signal });
  const binDir = path.join(dataDir, 'bin');
  const stagingRoot = path.join(dataDir, 'staging');
  fs.mkdirSync(stagingRoot, { recursive: true });
  const tempPart = path.join(stagingRoot, `pkg-${crypto.randomUUID()}.${release.assetKind || 'exe'}.part`);
  const unpackedDir = path.join(stagingRoot, `unpacked-${crypto.randomUUID()}`);

  const emitProgress = (payload) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(payload);
      } catch (_) {
        /* ignore progress listener errors */
      }
    }
  };

  try {
    emitProgress({ stage: 'downloading', received: 0, total: release.assetSize || 0, percent: 0, version: release.version });
    const res = await fetchImpl(release.downloadUrl, {
      headers: { 'User-Agent': USER_AGENT },
      timeoutMs: 120000,
      signal,
    });
    if (!res.ok || !res.body) {
      throw createBinaryError('DOWNLOAD_FAILED', `下载 RustDesk 官方程序失败（HTTP ${res.status}）`);
    }

    const totalHeader = Number(res.headers && res.headers.get && res.headers.get('content-length')) || release.assetSize || 0;
    let received = 0;
    const outStream = fs.createWriteStream(tempPart, { flags: 'wx' });

    res.body.on('data', (chunk) => {
      received += chunk.length;
      const percent = totalHeader > 0 ? Math.min(95, Math.round((received / totalHeader) * 95)) : 0;
      emitProgress({ stage: 'downloading', received, total: totalHeader, percent, version: release.version });
    });

    res.body.pipe(outStream);
    await finished(outStream);

    const stat = fs.statSync(tempPart);
    if (stat.size < MIN_PKG_BYTES) {
      throw createBinaryError('DOWNLOAD_CORRUPTED', `下载的安装包体积异常过小（${stat.size} 字节）`);
    }

    emitProgress({ stage: 'verifying', received: stat.size, total: stat.size, percent: 97, version: release.version });
    const sha256 = await computeFileSha256(tempPart);

    fs.mkdirSync(unpackedDir, { recursive: true });
    if (release.assetKind === 'msi') {
      emitProgress({ stage: 'extracting', received: stat.size, total: stat.size, percent: 98, version: release.version });
      const extractedExe = await extractMsiAppDir(tempPart, unpackedDir, { msiRunner });
      if (!verifyPeArch(extractedExe, release.arch)) {
        throw createBinaryError('INVALID_PE_ARCH', '解包后的 rustdesk.exe 不是有效的当前系统架构可执行文件');
      }
      // 统一标准化主程序文件名为 rustdesk.exe（Windows 上与 RustDesk.exe 等价，便于命令行一致引用）
      if (path.basename(extractedExe) !== 'rustdesk.exe') {
        const lowerExe = path.join(unpackedDir, 'rustdesk.exe');
        if (!fs.existsSync(lowerExe)) {
          fs.renameSync(extractedExe, lowerExe);
        }
      }
    } else {
      if (!verifyPeArch(tempPart, release.arch)) {
        throw createBinaryError('INVALID_PE_ARCH', '下载的文件不是有效的当前系统架构 Windows 可执行文件');
      }
      fs.renameSync(tempPart, path.join(unpackedDir, 'rustdesk.exe'));
    }

    const finalExe = resolveExeInDir(unpackedDir);
    const exeStat = fs.statSync(finalExe);
    const manifest = {
      version: release.version,
      assetName: release.assetName,
      kind: release.assetKind,
      arch: release.arch,
      size: exeStat.size,
      packageSize: stat.size,
      sha256,
      installedAt: new Date().toISOString(),
      sourceUrl: release.downloadUrl,
    };
    writeJsonAtomicSync(path.join(unpackedDir, 'manifest.json'), manifest);

    swapDirectorySync(unpackedDir, binDir);
    emitProgress({ stage: 'done', received: stat.size, total: stat.size, percent: 100, version: release.version });

    return inspectExecutable(resolveExeInDir(binDir), { source: 'plugin-managed', label: '轻匣统一内核' });
  } finally {
    try {
      if (fs.existsSync(tempPart)) fs.unlinkSync(tempPart);
    } catch (_) {
      /* ignore */
    }
    try {
      if (fs.existsSync(unpackedDir)) fs.rmSync(unpackedDir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = {
  RELEASES_LATEST_API,
  resolveArch,
  verifyPeArch,
  computeFileSha256,
  detectBinaryVersion,
  getExternalInstallCandidates,
  detectExternalInstallations,
  normalizeCandidateExePath,
  inspectExecutable,
  discoverBinary,
  selectWindowsReleaseAsset,
  fetchLatestRelease,
  friendlyMsiError,
  extractMsiAppDir,
  downloadLatestBinary,
};
