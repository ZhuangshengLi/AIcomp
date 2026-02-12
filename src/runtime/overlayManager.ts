import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn, spawnSync, ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { OverlaySettings } from './overlaySettings';
import { OverlayRuntimeConfig, defaultOverlayRuntimeConfig } from '../shared/overlayConfig';

const REQUIRE = createRequire(__filename);

export class OverlayManager implements vscode.Disposable {
	private process: ChildProcess | undefined;
	private settings: OverlaySettings | undefined;
	private readonly configPath: string;
	private readonly logPath: string;
	private lastSpawnSignature: { mainMtimeMs: number; htmlMtimeMs: number } | undefined;
	/**
	 * Deprecated: kept only for backward compatibility with older code.
	 * (We no longer clear logs on overlay exit; all logs append to assets/aicomp_main.log.)
	 */
	public onOverlayExit: (() => void) | undefined;

	public constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly output: vscode.OutputChannel
	) {
		this.configPath = path.join(this.context.globalStorageUri.fsPath, 'overlay-config.json');
		// Single unified log file for the whole pipeline (extension + overlay + python)
		const repoRoot = this.resolveRepoRoot();
		this.logPath = path.join(repoRoot, 'assets', 'aicomp_main.log');
	}

	private resolveRepoRoot(): string {
		const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		const looksLikeRepo = (root: string): boolean => {
			try {
				const script = path.join(root, 'src', 'python', 'aicomp_main.py');
				const assets = path.join(root, 'assets');
				return fs.existsSync(script) && fs.existsSync(assets);
			} catch {
				return false;
			}
		};
		if (wsRoot && looksLikeRepo(wsRoot)) return wsRoot;
		if (looksLikeRepo(this.context.extensionPath)) return this.context.extensionPath;
		return wsRoot ?? this.context.extensionPath;
	}

	public async applySettings(settings: OverlaySettings): Promise<void> {
		this.settings = settings;
		await this.log(`applySettings: ${JSON.stringify(settings)}`);
		await this.writeConfig(this.buildRuntimeConfig(settings.role, settings.interactive));

		if (settings.enabled) {
			await this.start();
		} else {
			await this.stop();
		}
	}

	public async start(): Promise<void> {
		const electronPath = this.resolveElectronPath();
		await this.log(`start: resolved electronPath=${electronPath ?? 'null'}`);
		if (!electronPath) {
			vscode.window.showErrorMessage(
				'未找到 electron。请安装依赖或在设置中填写 aicomp.overlay.electronPath。'
			);
			return;
		}

		await vscode.workspace.fs.createDirectory(this.context.globalStorageUri);
		const runtimeConfig = this.settings
			? this.buildRuntimeConfig(this.settings.role, this.settings.interactive)
			: { ...defaultOverlayRuntimeConfig };
		await this.writeConfig(runtimeConfig);

		const mainPath = this.context.asAbsolutePath(path.join('out', 'electron', 'main.js'));
		const htmlPath = this.context.asAbsolutePath(path.join('assets', 'overlay.html'));
		await this.log(`start: main=${mainPath}`);
		await this.log(`start: html=${htmlPath}`);

		const signature = this.getSpawnSignature(mainPath, htmlPath);
		if (this.process) {
			if (
				!this.lastSpawnSignature ||
				this.lastSpawnSignature.mainMtimeMs !== signature.mainMtimeMs ||
				this.lastSpawnSignature.htmlMtimeMs !== signature.htmlMtimeMs
			) {
				await this.log(
					`start: restart overlay (asset changed) mainMtime=${signature.mainMtimeMs} htmlMtime=${signature.htmlMtimeMs}`
				);
				await this.stop();
			} else {
				await this.log('start: already running (no restart needed)');
				return;
			}
		}

		const args = [mainPath, '--config', this.configPath, '--html', htmlPath];

		const env: NodeJS.ProcessEnv = {
			...process.env,
			AICOMP_OVERLAY: '1',
		};
		if (env.ELECTRON_RUN_AS_NODE) {
			delete env.ELECTRON_RUN_AS_NODE;
			await this.log('start: cleared ELECTRON_RUN_AS_NODE');
		}

		this.output.appendLine(`Starting overlay with electron: ${electronPath}`);
		await this.log(`spawn: ${electronPath} ${args.join(' ')}`);
		this.process = spawn(electronPath, args, {
			env,
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		this.lastSpawnSignature = signature;

		if (this.process.stdout) {
			this.process.stdout.on('data', (data: Buffer) => {
				const text = data.toString();
				// Filter noisy renderer logs; keep only face parameter snapshots (every ~2s) and other non-renderer lines.
				for (const raw of text.split(/\r?\n/)) {
					const line = raw.trim();
					if (!line) continue;
					// Only keep renderer events that carry parameter snapshots.
					if (line.includes('[overlay][renderer]')) {
						if (line.includes('"type":"face_params"')) {
							void this.log(`stdout: ${line}`);
						}
						continue;
					}
					// Only keep face_controller param snapshots (drop old heartbeat spam if any).
					if (line.includes('[aicomp]')) {
						if (line.includes('face_params')) {
							void this.log(`stdout: ${line}`);
						}
						continue;
					}
					void this.log(`stdout: ${line}`);
				}
			});
		}

		if (this.process.stderr) {
			this.process.stderr.on('data', (data: Buffer) => {
				// stderr can contain noisy overlay renderer warnings; we keep it but line-split it.
				const text = data.toString();
				for (const raw of text.split(/\r?\n/)) {
					const line = raw.trim();
					if (!line) continue;
					void this.log(`stderr: ${line}`);
				}
			});
		}

		this.process.on('exit', (code, signal) => {
			this.output.appendLine(`Overlay exited (code=${code}, signal=${signal}).`);
			void this.log(`exit: code=${code}, signal=${signal}`);
			this.process = undefined;
		});

		this.process.on('error', (error) => {
			this.output.appendLine(`Overlay spawn error: ${String(error)}`);
			void this.log(`spawn error: ${String(error)}`);
		});
	}

	public async stop(): Promise<void> {
		if (!this.process) {
			await this.log('stop: not running');
			return;
		}

		this.output.appendLine('Stopping overlay.');
		await this.log('stop: sending kill');
		this.process.kill();
		this.process = undefined;
	}

	/**
	 * Backward-compatible alias (older code called this). Logs are cleared on overlay process exit.
	 */
	public async stopAndClearLogs(): Promise<void> {
		await this.stop();
	}

	/**
	 * Deprecated no-op: kept for backward compatibility.
	 * (Old versions truncated a log file; we intentionally do NOT clear logs anymore.)
	 */
	public async clearLog(): Promise<void> {
		await this.log('clearLog: ignored (logs are unified in assets/aicomp_main.log)');
	}

	public dispose(): void {
		void this.stop();
	}

	private resolveElectronPath(): string | undefined {
		const configured = this.getConfiguredElectronPath();
		if (configured) {
			void this.log(`resolveElectronPath: configured=${configured}`);
			return configured;
		}

		const bundled = this.resolveBundledElectronPath();
		if (bundled) {
			void this.log(`resolveElectronPath: bundled=${bundled}`);
			return bundled;
		}

		try {
			const electronPath = REQUIRE('electron') as string;
			if (electronPath && electronPath.length > 0) {
				void this.log(`resolveElectronPath: require=${electronPath}`);
				return electronPath;
			}
		} catch (error) {
			this.output.appendLine(`Electron resolve failed: ${String(error)}`);
			void this.log(`resolveElectronPath: require failed=${String(error)}`);
		}

		const fromPath = this.resolveElectronFromPath();
		if (fromPath) {
			void this.log(`resolveElectronPath: path=${fromPath}`);
			return fromPath;
		}
		return undefined;
	}

	private getConfiguredElectronPath(): string | undefined {
		const configured = this.settings?.electronPath?.trim() || process.env.AICOMP_ELECTRON_PATH;
		if (!configured) {
			return undefined;
		}

		if (configured.includes(path.sep) || configured.includes('/')) {
			if (!fs.existsSync(configured)) {
				this.output.appendLine(`Configured electronPath not found: ${configured}`);
				void this.log(`configured electronPath not found: ${configured}`);
			}
		}

		return configured;
	}

	private resolveElectronFromPath(): string | undefined {
		const resolver = process.platform === 'win32' ? 'where' : 'which';
		try {
			const result = spawnSync(resolver, ['electron'], { encoding: 'utf8' });
			void this.log(`resolveElectronFromPath: status=${result.status} stdout=${result.stdout.trim()}`);
			if (result.status === 0 && result.stdout.trim().length > 0) {
				return 'electron';
			}
		} catch (error) {
			this.output.appendLine(`Electron PATH lookup failed: ${String(error)}`);
			void this.log(`resolveElectronFromPath error: ${String(error)}`);
		}
		return undefined;
	}

	private resolveBundledElectronPath(): string | undefined {
		const exeName = process.platform === 'win32' ? 'electron.exe' : 'electron';
		const candidate = path.join(this.context.extensionPath, 'node_modules', 'electron', 'dist', exeName);
		void this.log(`resolveBundledElectronPath: candidate=${candidate}`);
		if (fs.existsSync(candidate)) {
			return candidate;
		}
		return undefined;
	}

	private async writeConfig(config: OverlayRuntimeConfig): Promise<void> {
		const payload = JSON.stringify(config ?? defaultOverlayRuntimeConfig, null, 2);
		await fs.promises.mkdir(path.dirname(this.configPath), { recursive: true });
		await fs.promises.writeFile(this.configPath, payload, 'utf8');
		await this.log(`writeConfig: ${this.configPath}`);
	}

	private getSpawnSignature(mainPath: string, htmlPath: string): { mainMtimeMs: number; htmlMtimeMs: number } {
		let mainMtimeMs = 0;
		let htmlMtimeMs = 0;
		try {
			mainMtimeMs = fs.statSync(mainPath).mtimeMs;
		} catch {
			// ignore
		}
		try {
			htmlMtimeMs = fs.statSync(htmlPath).mtimeMs;
		} catch {
			// ignore
		}
		return { mainMtimeMs, htmlMtimeMs };
	}

	private buildRuntimeConfig(role: string, interactive: boolean): OverlayRuntimeConfig {
		const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		// In Cursor / VS Code, the "workspace root" can be different from where this extension lives.
		// Prefer the workspace only if it contains the REQUIRED Live2D assets; otherwise fall back to extensionPath.
		const hasRequiredSdkAssets = (root: string): boolean => {
			const sdk = path.join(root, 'assets');
			const core = path.join(sdk, 'vendor', 'live2dcubismcore.min.js');
			const model = path.join(sdk, '空-免费版', '空 - 免费版.model3.json');
			return fs.existsSync(core) && fs.existsSync(model);
		};
		const candidateRepoRoot = wsRoot && hasRequiredSdkAssets(wsRoot) ? wsRoot : undefined;
		const repoRoot = candidateRepoRoot ?? this.context.extensionPath;

		// Dev defaults: use assets/ as the single served root (Live2D model + runtime JSON files).
		// (These paths are optional; overlay.html will show a helpful message if missing.)
		const sdkRoot = path.join(repoRoot, 'assets');
		const modelPath = path.join(repoRoot, 'assets', '空-免费版', '空 - 免费版.model3.json');
		const corePath = path.join(repoRoot, 'assets', 'vendor', 'live2dcubismcore.min.js');

		const cfg: OverlayRuntimeConfig = {
			role,
			interactive,
		};
		if (wsRoot) cfg.workspaceRoot = wsRoot;
		if (fs.existsSync(sdkRoot)) cfg.sdkRoot = sdkRoot;
		if (fs.existsSync(modelPath)) cfg.live2dModelPath = modelPath;
		if (fs.existsSync(corePath)) cfg.cubismCorePath = corePath;
		return cfg;
	}

	private async log(message: string): Promise<void> {
		// Avoid log spam: overlay polls aicomp_face_state.json frequently; success logs add no value.
		if (
			message.includes('[overlay] asset 200') ||
			message.includes('[overlay] asset 200 (HEAD)')
		) {
			return;
		}
		const line = `[${new Date().toISOString()}] ${message}\n`;
		try {
			await fs.promises.mkdir(path.dirname(this.logPath), { recursive: true });
			await fs.promises.appendFile(this.logPath, line, 'utf8');
		} catch (error) {
			this.output.appendLine(`log write failed: ${String(error)}`);
		}
	}
}

