'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Bridge of the Crockstar window: it can ask for the PIN check, search and copy. Nothing else.
contextBridge.exposeInMainWorld('crockstar', {
  state: () => ipcRenderer.invoke('assistant:state'),
  toggle: () => ipcRenderer.invoke('assistant:toggle'),
  close: () => ipcRenderer.invoke('assistant:close'),
  openMain: () => ipcRenderer.invoke('assistant:openMain'),
  drag: (on) => ipcRenderer.invoke('assistant:drag', on === true),
  unlock: (pin) => ipcRenderer.invoke('assistant:unlock', pin),
  list: (q, egger) => ipcRenderer.invoke('assistant:list', { q, egger }),
  reveal: (id) => ipcRenderer.invoke('assistant:reveal', id),
  copy: (id, field) => ipcRenderer.invoke('assistant:copy', { id, field }),
  onState: (fn) => {
    ipcRenderer.on('assistant:state', (_e, state) => fn(state));
  },
});
