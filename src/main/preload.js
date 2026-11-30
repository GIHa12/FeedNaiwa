'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') {
    return () => {};
  }
  const listener = (_event, payload) => {
    cb(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld(
  'naiwaAPI',
  Object.freeze({
    setIgnoreMouseEvents(ignore) {
      ipcRenderer.send('overlay:set-ignore-mouse', Boolean(ignore));
    },

    confirmEat(filePath, isDemo) {
      return ipcRenderer.invoke('eat:confirm', {
        filePath: typeof filePath === 'string' ? filePath : '',
        isDemo: Boolean(isDemo),
      });
    },

    animationFinished() {
      ipcRenderer.send('overlay:finished');
    },

    rendererReady() {
      ipcRenderer.send('overlay:ready');
    },

    reportError(msg) {
      ipcRenderer.send('overlay:error', String(msg));
    },

    onTriggerEat(cb) {
      return subscribe('eat:trigger', cb);
    },

    onSettingsChanged(cb) {
      return subscribe('settings:changed', cb);
    },

    onCancelEat(cb) {
      return subscribe('eat:cancel', cb);
    },
  })
);
