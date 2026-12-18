'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { redactText, redactArgs, redactError, REDACTED } = require('../core/redact.cjs');

test('redactText 与 redactArgs 遮罩密码、配置码和服务端 Key', () => {
  const text = 'exec rustdesk.exe --password "MySecret123" --config ABCDEFG --option key SECRET_KEY_999';
  const masked = redactText(text);
  assert.equal(masked.includes('MySecret123'), false);
  assert.equal(masked.includes('ABCDEFG'), false);
  assert.equal(masked.includes('SECRET_KEY_999'), false);

  const linkMasked = redactText('open rustdesk://config/abcXYZ12345');
  assert.equal(linkMasked, 'open rustdesk://config/***');

  const tomlMasked = redactText("key = 'SAMPLE_KEY' password = 'pwd'");
  assert.equal(tomlMasked.includes('SAMPLE_KEY'), false);
  assert.equal(tomlMasked.includes("'pwd'"), false);
  assert.equal(tomlMasked.includes(REDACTED), true);

  const args = redactArgs(['--password', 'TopSecret!', '--config=ReversedB64', '--option', 'key', 'PubKey123', '--connect', '123456789']);
  assert.deepEqual(args, ['--password', '***', '--config=***', '--option', 'key', '***', '--connect', '123456789']);

  assert.equal(redactError(new Error('failed --password=abc')).includes('abc'), false);
});
