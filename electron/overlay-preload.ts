import { contextBridge, ipcRenderer } from "electron";

export interface OverlayArmPayload {
  token: string;
  mode?: "capture" | "pin-ocr";
}

export interface OverlayRegionPayload {
  token: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

// Overlay preload: exposes minimal reusable API for the live transparent selection overlay
contextBridge.exposeInMainWorld("overlayAPI", {
  /** Subscribe to overlay arm events (reusable across activations). Returns an unsubscribe fn. */
  onArm: (callback: (payload: OverlayArmPayload) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: OverlayArmPayload) => {
      if (payload && typeof payload.token === "string") {
        callback(payload);
      }
    };
    ipcRenderer.on("overlay-arm", handler);
    return () => ipcRenderer.removeListener("overlay-arm", handler);
  },

  /** Send selected region in CSS/DIP coordinates relative to the overlay window */
  sendRegion: (payload: OverlayRegionPayload): void => {
    ipcRenderer.send("region-selected", payload);
  },

  /** Cancel overlay selection */
  cancel: (token?: string): void => {
    ipcRenderer.send("overlay-cancel", token);
  },

  /** Notify main after the first animation frame paints following arm */
  painted: (token: string): void => {
    ipcRenderer.send("overlay-painted", token);
  },
});
