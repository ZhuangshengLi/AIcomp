import { contextBridge, ipcRenderer } from 'electron';
import { OverlayRuntimeConfig } from '../shared/overlayConfig';

let lastConfig: OverlayRuntimeConfig | undefined;
const handlers = new Set<(config: OverlayRuntimeConfig) => void>();

ipcRenderer.on('overlay-config', (_event, config: OverlayRuntimeConfig) => {
	lastConfig = config;
	for (const h of handlers) {
		try {
			h(config);
		} catch {
			// ignore
		}
	}
});

const api = {
	getConfig: (): OverlayRuntimeConfig | undefined => lastConfig,
	onConfig: (handler: (config: OverlayRuntimeConfig) => void) => {
		handlers.add(handler);
		if (lastConfig) handler(lastConfig);
	},
	requestResize: (width: number, height: number) => {
		ipcRenderer.send('overlay-resize', { width, height });
	},
};

// contextBridge requires contextIsolation=true. When contextIsolation=false, fall back to direct assignment.
if (process.contextIsolated) {
	contextBridge.exposeInMainWorld('aicompOverlay', api);
} else {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).aicompOverlay = api;
}

