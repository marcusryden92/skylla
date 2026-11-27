const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('skylla', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  setTheme: theme => ipcRenderer.send('set-theme', theme),
});
