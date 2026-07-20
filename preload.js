const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('battingApi', {
  list: () => ipcRenderer.invoke('lib:list'),
  importVideos: () => ipcRenderer.invoke('lib:import'),
  update: (id, patch) => ipcRenderer.invoke('lib:update', id, patch),
  remove: (id) => ipcRenderer.invoke('lib:delete', id),
  openFolder: () => ipcRenderer.invoke('lib:openFolder')
});
