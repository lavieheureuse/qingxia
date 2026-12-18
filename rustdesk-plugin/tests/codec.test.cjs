'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePeerId,
  formatPeerId,
  encodeConfigString,
  decodeConfigString,
  parseSimpleToml,
  parseRustDesk2Toml,
  parsePeerToml,
  updateRustDesk2TomlOptions,
  parseRustDeskServerLog,
} = require('../core/rustdesk-codec.cjs');

test('normalizePeerId & formatPeerId 处理空格、连字符并校验长度', () => {
  assert.equal(normalizePeerId('123 456 789'), '123456789');
  assert.equal(normalizePeerId(' 98-765-4321 '), '987654321');
  assert.equal(normalizePeerId(''), '');
  assert.throws(() => normalizePeerId('12345'), /6~15 位/);
  assert.throws(() => normalizePeerId('abc12345'), /6~15 位/);

  assert.equal(formatPeerId('123456789'), '123 456 789');
  assert.equal(formatPeerId('12345678'), '12 345 678');
});

test('encodeConfigString & decodeConfigString 遵循 RustDesk 反转无填充 Base64 协议', () => {
  const input = {
    host: 'rdp.example.com',
    relay: 'relay.example.com:21117',
    api: 'https://api.example.com:21114',
    key: 'TEST_PUBLIC_KEY_SAMPLE_12345=',
  };
  const encoded = encodeConfigString(input);
  assert.equal(encoded.includes('='), false);

  const decoded = decodeConfigString(encoded);
  assert.deepEqual(decoded, input);

  const fromDeepLink = decodeConfigString(`  rustdesk://config/${encoded}  `);
  assert.deepEqual(fromDeepLink, input);

  assert.throws(() => decodeConfigString(''), /不能为空/);
  assert.throws(() => decodeConfigString('not_valid_$$$'), /格式无效/);
});

test('parseRustDesk2Toml 正确解析 RustDesk2.toml 的服务器与选项字段', () => {
  const sample = `
rendezvous_server = 'rdp.example.com:21116'
nat_type = 1
serial = 0

[options]
local-ip-addr = '192.168.1.50'
custom-rendezvous-server = 'rdp.example.com'
relay-server = ''
key = 'SAMPLE_KEY_XYZ'
direct-server = 'Y'
verification-method = 'use-permanent-password'
allow-remote-config-modification = 'Y'
`;
  const parsed = parseRustDesk2Toml(sample);
  assert.equal(parsed.host, 'rdp.example.com');
  assert.equal(parsed.relay, '');
  assert.equal(parsed.key, 'SAMPLE_KEY_XYZ');
  assert.equal(parsed.directServer, true);
  assert.equal(parsed.verificationMethod, 'use-permanent-password');
  assert.equal(parsed.allowRemoteConfigModification, true);
  assert.equal(parsed.natType, 1);
});

test('parsePeerToml 提取历史设备 hostname/username/platform 且不泄露密码明文', () => {
  const sample = `
password = [12, 34, 56]
view_style = 'shrink'

[info]
username = 'alice'
hostname = 'WORKSTATION-01'
platform = 'Windows'
`;
  const peer = parsePeerToml('123456789', sample);
  assert.equal(peer.id, '123456789');
  assert.equal(peer.hostname, 'WORKSTATION-01');
  assert.equal(peer.username, 'alice');
  assert.equal(peer.platform, 'Windows');
  assert.equal(peer.hasSavedPassword, true);
  assert.equal('password' in peer, false);

  const rawToml = parseSimpleToml('a = "hello # not comment" # trailing comment\nflag = true');
  assert.equal(rawToml.a, 'hello # not comment');
  assert.equal(rawToml.flag, true);
});

test('updateRustDesk2TomlOptions 原地更新/删除 [options] 并保留无关字段', () => {
  const original = [
    "rendezvous_server = 'old.example.com:21116'",
    'nat_type = 1',
    "trusted_devices = 'KEEP_ME'",
    '',
    '[options]',
    "local-ip-addr = '192.168.1.50'",
    "custom-rendezvous-server = 'old.example.com'",
    "relay-server = 'old-relay.example.com'",
    "key = 'OLD_KEY'",
    "av1-test = 'Y'",
    '',
  ].join('\n');

  const updated = updateRustDesk2TomlOptions(original, {
    'custom-rendezvous-server': 'new.example.com',
    'relay-server': '',
    'api-server': 'https://api.example.com:21114',
    key: 'NEW_KEY',
    'direct-server': 'Y',
  }, {
    rendezvous_server: '',
  });

  const parsed = parseRustDesk2Toml(updated);
  assert.equal(parsed.rendezvousServer, '');
  assert.equal(parsed.natType, 1);
  assert.equal(parsed.localIpAddr, '192.168.1.50');
  assert.equal(parsed.host, 'new.example.com');
  assert.equal(parsed.relay, '');
  assert.equal(parsed.api, 'https://api.example.com:21114');
  assert.equal(parsed.key, 'NEW_KEY');
  assert.equal(parsed.directServer, true);
  assert.equal(updated.includes("trusted_devices = 'KEEP_ME'"), true);
  assert.equal(updated.includes("av1-test = 'Y'"), true);

  const createdFromEmpty = updateRustDesk2TomlOptions('', {
    'custom-rendezvous-server': 'fresh.example.com',
    key: 'FRESH_KEY',
  });
  const parsedFresh = parseRustDesk2Toml(createdFromEmpty);
  assert.equal(parsedFresh.host, 'fresh.example.com');
  assert.equal(parsedFresh.key, 'FRESH_KEY');
});

test('parseRustDeskServerLog 准确识别在线延迟、超时离线、Key 错误及最新会话切片', () => {
  const onlineLog = [
    '[2026-12-11 09:40:00] INFO [src\\core_main.rs:397] start --server with user SYSTEM',
    '[2026-12-11 09:40:00] INFO [src\\rendezvous_mediator.rs:1424] Direct server listening on: Some(Ok([::]:21118))',
    '[2026-12-11 09:40:00] INFO [src\\rendezvous_mediator.rs:696] start rendezvous mediator of rdp.example.com',
    '[2026-12-11 09:40:00] INFO [src\\rendezvous_mediator.rs:1352] register_pk of rdp due to key not confirmed',
    '[2026-12-11 09:40:01] DEBUG [src\\rendezvous_mediator.rs:463] Latency of rdp.example.com:21116: 55.801ms',
  ].join('\n');
  const online = parseRustDeskServerLog(onlineLog);
  assert.equal(online.status, 'online');
  assert.equal(online.targetHost, 'rdp.example.com');
  assert.equal(online.latencyMs, 56);
  assert.equal(online.directListening, true);

  const offlineLog = [
    onlineLog,
    '[2026-12-11 09:43:28] INFO [src\\core_main.rs:397] start --server with user SYSTEM',
    '[2026-12-11 09:43:28] INFO [src\\rendezvous_mediator.rs:1424] Direct server listening on: Some(Ok([::]:21118))',
    '[2026-12-11 09:43:28] INFO [src\\rendezvous_mediator.rs:696] start rendezvous mediator of rs-ny.rustdesk.com',
    '[2026-12-11 09:43:28] INFO [src\\rendezvous_mediator.rs:1352] register_pk of rs-ny due to key not confirmed',
    '[2026-12-11 09:43:32] INFO [src\\rendezvous_mediator.rs:1352] register_pk of rs-ny due to key not confirmed',
  ].join('\n');
  const offline = parseRustDeskServerLog(offlineLog);
  assert.equal(offline.status, 'offline');
  assert.equal(offline.targetHost, 'rs-ny.rustdesk.com');
  assert.equal(offline.retryCount, 2);
  assert.equal(offline.directListening, true);

  const keyErrLog = [
    '[2026-12-11 09:45:00] INFO [src\\core_main.rs:397] start --server with user SYSTEM',
    '[2026-12-11 09:45:00] INFO [src\\rendezvous_mediator.rs:696] start rendezvous mediator of rdp.example.com',
    '[2026-12-11 09:45:01] ERROR [src\\rendezvous_mediator.rs] Key mismatch',
  ].join('\n');
  assert.equal(parseRustDeskServerLog(keyErrLog).status, 'key_mismatch');
});
