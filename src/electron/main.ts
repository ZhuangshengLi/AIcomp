import { app, BrowserWindow, ipcMain } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { OverlayRuntimeConfig, coerceOverlayRuntimeConfig, defaultOverlayRuntimeConfig } from '../shared/overlayConfig';

const CONFIG_FLAG = '--config';
const HTML_FLAG = '--html';

const configPath = getArgValue(CONFIG_FLAG);
const htmlPath = getArgValue(HTML_FLAG);

let mainWindow: BrowserWindow | null = null;
let currentConfig: OverlayRuntimeConfig = { ...defaultOverlayRuntimeConfig };
let configWatcher: fs.FSWatcher | undefined;
let reloadTimer: NodeJS.Timeout | undefined;
let assetServer: http.Server | undefined;
let assetBaseUrl: string | undefined;

async function ensureRuntimeJsonFiles(sdkRoot: string): Promise<void> {
	try {
		const statePath = path.join(sdkRoot, 'aicomp_face_state.json');
		const targetPath = path.join(sdkRoot, 'aicomp_face_target.json');
		const framesPath = path.join(sdkRoot, 'aicomp_face_frames.json');

		if (!fs.existsSync(statePath)) {
			const initialState = {
				angleX: 0,
				angleY: 0,
				angleZ: 0,
				eyeBallX: 0,
				eyeBallY: 0,
				eyeLOpen: 1,
				eyeROpen: 1,
				mouthOpenY: 0,
				mouthForm: 0,
				_meta: { seq: 0, ts: Date.now() / 1000 },
			};
			await fs.promises.writeFile(statePath, JSON.stringify(initialState, null, 2), 'utf8');
		}

		if (!fs.existsSync(targetPath)) {
			const initialTarget = {
				angleX: 0,
				angleY: 0,
				angleZ: 0,
				eyeBallX: 0,
				eyeBallY: 0,
				eyeLOpen: 1,
				eyeROpen: 1,
				mouthOpenY: 0,
				mouthForm: 0,
			};
			await fs.promises.writeFile(targetPath, JSON.stringify(initialTarget, null, 2), 'utf8');
		}

		if (!fs.existsSync(framesPath)) {
			const initialFrames = { fps: 30, frames: [], _meta: { seq: 0, ts: Date.now() / 1000 } };
			await fs.promises.writeFile(framesPath, JSON.stringify(initialFrames, null, 2), 'utf8');
		}
	} catch (e) {
		console.log('[overlay] ensureRuntimeJsonFiles failed', String(e));
	}
}

process.on('uncaughtException', (error) => {
	console.error('[overlay] uncaughtException', error);
});

process.on('unhandledRejection', (reason) => {
	console.error('[overlay] unhandledRejection', reason);
});

app.on('window-all-closed', () => {
	app.quit();
});


app.whenReady().then(async () => {
	console.log('[overlay] app ready', { configPath, htmlPath, argv: process.argv });
	await reloadConfig();
	await ensureAssetServer();
	createWindow();
	registerIpc();
	watchConfig();
});

function registerIpc(): void {
	ipcMain.removeAllListeners('overlay-resize');
	ipcMain.on('overlay-resize', (event, payload: unknown) => {
		try {
			const win = BrowserWindow.fromWebContents(event.sender);
			if (!win || win !== mainWindow) return;
			if (!payload || typeof payload !== 'object') return;
			const p = payload as { width?: unknown; height?: unknown };
			const w = Math.floor(Number(p.width));
			const h = Math.floor(Number(p.height));
			if (!Number.isFinite(w) || !Number.isFinite(h)) return;
			const width = Math.max(120, Math.min(1200, w));
			const height = Math.max(120, Math.min(1600, h));

			const cur = win.getBounds();
			// Keep top-left position stable; only resize.
			win.setBounds({ x: cur.x, y: cur.y, width, height }, true);
		} catch (e) {
			console.log('[overlay] ipc overlay-resize error', String(e));
		}
	});

	// Renderer -> main log relay (so everything ends up in assets/aicomp_main.log via OverlayManager stdout capture)
	ipcMain.removeAllListeners('overlay-log');
	ipcMain.on('overlay-log', (_event, payload: unknown) => {
		try {
			const msg =
				typeof payload === 'string'
					? payload
					: payload && typeof payload === 'object'
						? JSON.stringify(payload)
						: String(payload);
			console.log('[overlay][renderer]', msg);
		} catch (e) {
			console.log('[overlay][renderer] log error', String(e));
		}
	});
}

function createWindow(): void {
	mainWindow = new BrowserWindow({
		width: 420,
		height: 560,
		transparent: true,
		frame: false,
		resizable: false,
		hasShadow: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		backgroundColor: '#00000000',
		webPreferences: {
			// We need Node in the renderer to load pixi-live2d-display.
			// In newer Electron builds, sandbox/context isolation can prevent `require` from being exposed.
			// This overlay is a local-only, dev-focused window, so we opt into a simpler setup.
			sandbox: false,
			contextIsolation: false,
			nodeIntegration: true,
			preload: path.join(__dirname, 'preload.js'),
		},
	});

	console.log('[overlay] window created');
	mainWindow.setAlwaysOnTop(true, 'screen-saver');
	mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	mainWindow.center();

	if (htmlPath && fs.existsSync(htmlPath)) {
		void mainWindow.loadFile(htmlPath);
	} else {
		void mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fallbackHtml()));
	}

	// Ensure renderer receives the latest config even if it registered listeners late.
	mainWindow.webContents.on('did-finish-load', () => {
		if (mainWindow) {
			mainWindow.webContents.send('overlay-config', currentConfig);
		}
	});

	mainWindow.once('ready-to-show', () => {
		mainWindow?.show();
	});

	mainWindow.on('closed', () => {
		mainWindow = null;
	});

	applyConfig(currentConfig);
}

function applyConfig(config: OverlayRuntimeConfig): void {
	currentConfig = config;
	void ensureAssetServer();
	if (!mainWindow) {
		return;
	}

	mainWindow.setTitle(`AIComp Overlay (${config.role})`);
	mainWindow.setIgnoreMouseEvents(!config.interactive, { forward: true });
	mainWindow.webContents.send('overlay-config', withAssetUrls(config));
}

async function reloadConfig(): Promise<void> {
	if (!configPath) {
		applyConfig(defaultOverlayRuntimeConfig);
		return;
	}

	try {
		const raw = await fs.promises.readFile(configPath, 'utf8');
		const parsed = JSON.parse(raw) as unknown;
		applyConfig(coerceOverlayRuntimeConfig(parsed));
	} catch {
		applyConfig(defaultOverlayRuntimeConfig);
	}
}

function withAssetUrls(cfg: OverlayRuntimeConfig): OverlayRuntimeConfig {
	if (!assetBaseUrl) return cfg;
	const out: OverlayRuntimeConfig = { ...cfg, assetBaseUrl };
	// Provide HTTP URLs to avoid XHR file:// restrictions in renderer.
	out.cubismCoreUrl = new URL(encodeURI('/vendor/live2dcubismcore.min.js'), assetBaseUrl).toString();
	out.live2dModelUrl = new URL(encodeURI('/空-免费版/空 - 免费版.model3.json'), assetBaseUrl).toString();
	return out;
}

async function ensureAssetServer(): Promise<void> {
	if (assetServer && assetBaseUrl) return;
	const sdkRoot = currentConfig.sdkRoot;
	if (!sdkRoot || !fs.existsSync(sdkRoot)) return;

	// Avoid 404 spam on startup: overlay polls these immediately.
	await ensureRuntimeJsonFiles(sdkRoot);

	assetServer = http.createServer((req, res) => {
		try {
			const url = new URL(req.url ?? '/', 'http://127.0.0.1');
			const pathname = decodeURIComponent(url.pathname);
			// prevent path traversal
			const safePath = path.normalize(pathname).replace(/^([/\\])+/, '');
			const abs = path.join(sdkRoot, safePath);

			// Robust traversal check for Windows (case-insensitive, handles different path casing)
			const rel = path.relative(sdkRoot, abs);
			if (rel.startsWith('..') || path.isAbsolute(rel)) {
				res.writeHead(403);
				res.end('Forbidden');
				console.log('[overlay] asset 403', { method: req.method, pathname, abs });
				return;
			}
			if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
				res.writeHead(404);
				res.end('Not Found');
				console.log('[overlay] asset 404', { method: req.method, pathname, abs });
				return;
			}
			const st = fs.statSync(abs);
			const ext = path.extname(abs).toLowerCase();
			const ct =
				ext === '.js'
					? 'application/javascript; charset=utf-8'
					: ext === '.json'
						? 'application/json; charset=utf-8'
						: ext === '.png'
							? 'image/png'
							: ext === '.jpg' || ext === '.jpeg'
								? 'image/jpeg'
								: 'application/octet-stream';
			res.setHeader('Content-Type', ct);
			res.setHeader('Access-Control-Allow-Origin', '*');
			res.setHeader('Content-Length', String(st.size));

			// HEAD: only headers, no body
			if ((req.method ?? 'GET').toUpperCase() === 'HEAD') {
				res.writeHead(200);
				res.end();
				return;
			}

			res.writeHead(200);
			fs.createReadStream(abs).pipe(res);
		} catch (e) {
			res.writeHead(500);
			res.end(String(e));
			console.log('[overlay] asset 500', { err: String(e) });
		}
	});

	await new Promise<void>((resolve) => {
		assetServer!.listen(0, '127.0.0.1', () => resolve());
	});
	const addr = assetServer.address();
	if (addr && typeof addr === 'object') {
		assetBaseUrl = `http://127.0.0.1:${addr.port}`;
		console.log('[overlay] asset server', { sdkRoot, assetBaseUrl });
	}
}


function watchConfig(): void {
	if (!configPath) {
		return;
	}

	try {
		configWatcher = fs.watch(configPath, { persistent: false }, () => {
			if (reloadTimer) {
				clearTimeout(reloadTimer);
			}
			reloadTimer = setTimeout(() => {
				void reloadConfig();
			}, 120);
		});

		configWatcher.on('error', () => {
			configWatcher?.close();
			configWatcher = undefined;
		});
	} catch {
		// Ignore watcher failures; config can still be loaded on startup.
	}
}

function getArgValue(flag: string): string | undefined {
	const index = process.argv.indexOf(flag);
	if (index >= 0 && index < process.argv.length - 1) {
		return process.argv[index + 1];
	}
	return undefined;
}

function fallbackHtml(): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<title>AIComp Overlay</title>
	<style>
		html, body {
			margin: 0;
			padding: 0;
			width: 100%;
			height: 100%;
			background: rgba(0, 0, 0, 0.2);
			color: white;
			font-family: sans-serif;
			display: flex;
			align-items: center;
			justify-content: center;
		}
	</style>
</head>
<body>
	<div>AIComp Overlay</div>
</body>
</html>`;
}

