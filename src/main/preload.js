'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The only bridge between the interface and the encrypted vault.
contextBridge.exposeInMainWorld('crocky', {
  register: (username, password, useShareFile) => ipcRenderer.invoke('auth:register', { username, password, useShareFile }),
  login: (username, password) => ipcRenderer.invoke('auth:login', { username, password }),
  lock: () => ipcRenderer.invoke('auth:lock'),
  save: (data) => ipcRenderer.invoke('vault:save', data),
  setPin: (pin) => ipcRenderer.invoke('pin:set', pin),
  clearPin: () => ipcRenderer.invoke('pin:clear'),
  quit: () => ipcRenderer.invoke('app:quit'),
  autoStart: () => ipcRenderer.invoke('app:autoStart'),
  setAutoStart: (on) => ipcRenderer.invoke('app:setAutoStart', on === true),
  exportShareFile: (password, data, name) => ipcRenderer.invoke('share:export', { password, data, name }),
  pickShareFile: () => ipcRenderer.invoke('share:pick'),
  clearShareFile: () => ipcRenderer.invoke('share:clear'),
  loadShareFile: () => ipcRenderer.invoke('share:load'),
  peekIncomingFile: () => ipcRenderer.invoke('share:incoming'),
  loadIncomingFile: () => ipcRenderer.invoke('share:loadIncoming'),
  onIncomingFile: (fn) => {
    ipcRenderer.on('share:incoming', () => fn());
  },
  copy: (text) => ipcRenderer.invoke('clipboard:copy', text),
  onLocked: (fn) => {
    ipcRenderer.on('vault:locked', (_e, reason) => fn(reason));
  },
});
