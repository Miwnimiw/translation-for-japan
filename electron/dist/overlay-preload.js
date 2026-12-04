"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
// Overlay preload: exposes minimal reusable API for the live transparent selection overlay
electron_1.contextBridge.exposeInMainWorld("overlayAPI", {
    /** Subscribe to overlay arm events (reusable across activations). Returns an unsubscribe fn. */
    onArm: (callback) => {
        const handler = (_event, payload) => {
            if (payload && typeof payload.token === "string") {
                callback(payload);
            }
        };
        electron_1.ipcRenderer.on("overlay-arm", handler);
        return () => electron_1.ipcRenderer.removeListener("overlay-arm", handler);
    },
    /** Send selected region in CSS/DIP coordinates relative to the overlay window */
    sendRegion: (payload) => {
        electron_1.ipcRenderer.send("region-selected", payload);
    },
    /** Cancel overlay selection */
    cancel: (token) => {
        electron_1.ipcRenderer.send("overlay-cancel", token);
    },
    /** Notify main after the first animation frame paints following arm */
    painted: (token) => {
        electron_1.ipcRenderer.send("overlay-painted", token);
    },
});
//# sourceMappingURL=overlay-preload.js.map