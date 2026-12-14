import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

interface PreloadNotificationPayload {
  title: string;
  body: string;
  eventId?: string;
  taskId?: string;
  occurrenceDate?: string;
  kind?: string;
  silent?: boolean;
  tag?: string;
}

interface PreloadNotificationClickPayload {
  eventId?: string;
  taskId?: string;
  occurrenceDate?: string;
  kind?: string;
}

const desktopBridge = {
  isElectron: true,
  platform: process.platform,
  sendNativeNotification: (payload: PreloadNotificationPayload) =>
    ipcRenderer.invoke('mei:notify', payload) as Promise<boolean>,
  toggleTrayWindow: () => ipcRenderer.invoke('mei:toggle-tray') as Promise<void>,
  getPlatformInfo: () =>
    ipcRenderer.invoke('mei:platform-info') as Promise<{
      platform: string;
      version: string;
      isPackaged: boolean;
    }>,
  onQuickCaptureTriggered: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('mei:quick-capture', handler);
    return () => {
      ipcRenderer.removeListener('mei:quick-capture', handler);
    };
  },
  onNotificationClicked: (cb: (payload: PreloadNotificationClickPayload) => void) => {
    const handler = (_event: IpcRendererEvent, rawPayload: PreloadNotificationClickPayload) => {
      cb({
        eventId: typeof rawPayload?.eventId === 'string' ? rawPayload.eventId : undefined,
        taskId: typeof rawPayload?.taskId === 'string' ? rawPayload.taskId : undefined,
        occurrenceDate:
          typeof rawPayload?.occurrenceDate === 'string' ? rawPayload.occurrenceDate : undefined,
        kind: typeof rawPayload?.kind === 'string' ? rawPayload.kind : undefined
      });
    };
    ipcRenderer.on('mei:notification-clicked', handler);
    return () => {
      ipcRenderer.removeListener('mei:notification-clicked', handler);
    };
  }
};

contextBridge.exposeInMainWorld('MeiDesktop', desktopBridge);
