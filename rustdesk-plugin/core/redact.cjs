'use strict';

// 日志与错误脱敏：遮罩密码、服务器配置码、服务器 Key 等敏感信息，避免落盘或显示明文凭据。

const REDACTED = '[REDACTED]';

function redactText(input) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  // CLI 参数 --password=... / --password ... / --config=... / --config ...
  text = text.replace(/(--password)(=|\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1$2***');
  text = text.replace(/(--config)(=|\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1$2***');
  // CLI --option key <value>
  text = text.replace(/(--option\s+key\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1***');
  // Deep link rustdesk://config/...
  text = text.replace(/(rustdesk:\/\/config\/)\S+/gi, '$1***');
  // TOML/JSON/KV 形式中的 key = '...' 或 password = '...'
  text = text.replace(/\b(key|password|key_pair|salt)\s*([:=])\s*(?:'[^']*'|"[^"]*")/gi, `$1 $2 '${REDACTED}'`);
  text = text.replace(/("(?:key|password)"\s*:\s*)"[^"]*"/gi, `$1"${REDACTED}"`);
  return text;
}

function redactArgs(args) {
  if (!Array.isArray(args)) return [];
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const item = String(args[i]);
    if (/^--(password|config)=/i.test(item)) {
      const idx = item.indexOf('=');
      out.push(`${item.slice(0, idx + 1)}***`);
      continue;
    }
    if (/^--(password|config)$/i.test(item)) {
      out.push(item);
      if (i + 1 < args.length) {
        out.push('***');
        i += 1;
      }
      continue;
    }
    if (/^--option$/i.test(item) && i + 2 < args.length && /^key$/i.test(String(args[i + 1]))) {
      out.push(item, String(args[i + 1]), '***');
      i += 2;
      continue;
    }
    out.push(redactText(item));
  }
  return out;
}

function redactError(error) {
  if (!error) return '';
  const msg = error instanceof Error ? error.message : String(error);
  return redactText(msg);
}

module.exports = {
  REDACTED,
  redactText,
  redactArgs,
  redactError,
};
