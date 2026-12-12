const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('litora', {
  getInitialData: () => ipcRenderer.invoke('app:get-initial-data'),
  getStorageLocation: () => ipcRenderer.invoke('app:get-storage-location'),
  pickBooks: () => ipcRenderer.invoke('books:pick'),
  readBook: (id) => ipcRenderer.invoke('books:read', id),
  saveState: (payload) => ipcRenderer.invoke('state:save', payload),
  deleteBook: (id, generation) => ipcRenderer.invoke('books:delete', id, generation),
  restoreBook: (token, generation) => ipcRenderer.invoke('books:restore', token, generation),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  showDataFolder: () => ipcRenderer.invoke('app:show-data-folder'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  onMenuAction: (callback) => {
    const listener = (_event, action) => callback(action);
    ipcRenderer.on('menu-action', listener);
    return () => ipcRenderer.removeListener('menu-action', listener);
  },
  rendererReady: () => ipcRenderer.invoke('app:renderer-ready'),
  closeReady: (error) => ipcRenderer.invoke('app:close-ready', error)
});
