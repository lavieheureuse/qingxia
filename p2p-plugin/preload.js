'use strict';

const path = require('node:path');
const { createService, version, variant } = require('./service.cjs');

const host = window.utools;
const root = host?.getPath('pluginData');
if (root && path.isAbsolute(root) && host.onPluginExit) {
  const service = createService(path.join(root, 'com.qingxia.easytier'), (value) => host.setPluginBusy?.(value));

  host.onPluginExit(() => service.shutdown());
  host.onPluginExitCancelled?.(() => service.resume());
  window.p2pNetwork = Object.freeze({
    config: () => service.config(),
    save: (values) => service.save(values),
    setAutoConnect: (enabled) => service.setAutoConnect(enabled),
    connect: () => service.connect(),
    disconnect: () => service.disconnect(),
    status: (options) => service.status({ lightweight: Boolean(options?.lightweight) }),
    log: () => service.log(),
    copy: (value) => {
      if (typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) host.copyText(value);
    },
    async installZip() {
      const files = await host.showOpenDialog({
        title: '选择 EasyTier ' + version + ' Windows ' + variant + ' 官方 ZIP',
        properties: ['openFile'],
        filters: [{ name: 'EasyTier 内核包', extensions: ['zip'] }],
      });
      if (!files?.[0]) return false;
      await service.install(files[0]);
      return true;
    },
  });
}
