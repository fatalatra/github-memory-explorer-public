import { contextBridge, ipcRenderer } from 'electron';

import type {
  DesktopApi,
  GraphifyFileChangedEvent,
  PersistedSettings,
  RefreshProgress,
} from '../shared/contracts';

const desktopApi: DesktopApi = Object.freeze({
  loadSnapshot: () => ipcRenderer.invoke('snapshot:load'),
  refresh: () => ipcRenderer.invoke('refresh:start'),
  cancelRefresh: () => ipcRenderer.invoke('refresh:cancel'),
  onRefreshProgress: (handler: (progress: RefreshProgress) => void) => {
    if (typeof handler !== 'function') throw new TypeError('progress handler must be a function');
    const listener = (_event: Electron.IpcRendererEvent, progress: RefreshProgress) => handler(progress);
    ipcRenderer.on('refresh:progress', listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      ipcRenderer.removeListener('refresh:progress', listener);
    };
  },
  openGithub: (url: string) => ipcRenderer.invoke('github:open', url),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (value: PersistedSettings) => ipcRenderer.invoke('settings:save', value),
  restorePrevious: () => ipcRenderer.invoke('snapshot:restore-previous'),
  resetBundled: () => ipcRenderer.invoke('snapshot:reset-bundled'),
  importGraphifySnapshot: (filePath: string) => ipcRenderer.invoke('snapshot:import-graphify', filePath),
  pickGraphifyJsonFile: () => ipcRenderer.invoke('dialog:pick-graphify-json'),
  exportGraphToRepo: (repoPath: string) => ipcRenderer.invoke('snapshot:export-graphify', repoPath),
  pickRepoDirectory: () => ipcRenderer.invoke('dialog:pick-repo-directory'),
  onGraphifyFileChanged: (handler: (event: GraphifyFileChangedEvent) => void) => {
    if (typeof handler !== 'function') throw new TypeError('graphify file-changed handler must be a function');
    const listener = (_event: Electron.IpcRendererEvent, value: GraphifyFileChangedEvent) => handler(value);
    ipcRenderer.on('graphify:file-changed', listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      ipcRenderer.removeListener('graphify:file-changed', listener);
    };
  },
});

contextBridge.exposeInMainWorld('desktopApi', desktopApi);
