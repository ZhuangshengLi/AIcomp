import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { SidebarViewProvider } from '../features/sidebarView';
import { getOverlaySettings } from './overlaySettings';
import { OverlayManager } from './overlayManager';
import { reactToText } from './reactToText';
import { createFileLogger } from './fileLogger';

export let unifiedMainLogPath: string | undefined;

export function registerOverlayRuntime(context: vscode.ExtensionContext): void {
	const output = vscode.window.createOutputChannel('AIComp Overlay');

	// Single unified log file under assets/
	const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	const looksLikeRepo = (root: string): boolean => {
		try {
			return fs.existsSync(path.join(root, 'assets')) && fs.existsSync(path.join(root, 'src', 'python', 'aicomp_main.py'));
		} catch {
			return false;
		}
	};
	const repoRoot = (wsRoot && looksLikeRepo(wsRoot) ? wsRoot : undefined) ?? context.extensionPath;
	const mainLogPath = path.join(repoRoot, 'assets', 'aicomp_main.log');
	unifiedMainLogPath = mainLogPath;
	const fileLog = createFileLogger(mainLogPath);
	void fileLog('extension activated', { mainLogPath });

	const doReactText = async (text: string): Promise<void> => {
		try {
			void fileLog('ui: text_submit', { len: text.length, preview: text.slice(0, 80) });
			await reactToText(text, { extensionPath: context.extensionPath }, output, fileLog);
			void fileLog('ui: text_submit_done');
		} catch (e) {
			output.appendLine(`[aicomp] reactToText error: ${String(e)}`);
			void fileLog('reactToText: throw', { error: String(e) });
			vscode.window.showErrorMessage('AIComp: 文字驱动表情失败（详见 Output: AIComp Overlay）。');
		}
	};

	const sidebarProvider = new SidebarViewProvider(context.extensionUri, doReactText);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(SidebarViewProvider.viewId, sidebarProvider, {
			webviewOptions: {
				retainContextWhenHidden: true,
			},
		})
	);
	const overlayManager = new OverlayManager(context, output);
	// Clear unified log on extension deactivation (plugin exit).
	context.subscriptions.push({
		dispose: () => {
			try {
				// Best-effort stop overlay first to reduce concurrent writes.
				void overlayManager.stop().catch(() => undefined);
				// Use sync truncate so it still happens during extension host shutdown.
				fs.writeFileSync(mainLogPath, '', 'utf8');
			} catch {
				// ignore
			}
		},
	});

	const startCommand = vscode.commands.registerCommand('aicomp.startOverlay', async () => {
		await updateSetting('overlay.enabled', true);
		await overlayManager.start();
	});

	const stopCommand = vscode.commands.registerCommand('aicomp.stopOverlay', async () => {
		await updateSetting('overlay.enabled', false);
		void fileLog('overlay: stop_command');
		await overlayManager.stop();
	});

	const setRoleCommand = vscode.commands.registerCommand('aicomp.setRole', async () => {
		const current = getOverlaySettings();
		const role = await vscode.window.showInputBox({
			title: '设置 Overlay 角色',
			prompt: '输入角色名称（例如 cheerleader）',
			value: current.role,
		});

		if (typeof role === 'string' && role.trim().length > 0) {
			await updateSetting('overlay.role', role.trim());
		}
	});

	const toggleInteractionCommand = vscode.commands.registerCommand('aicomp.toggleOverlayInteraction', async () => {
		const current = getOverlaySettings();
		await updateSetting('overlay.interactive', !current.interactive);
	});

	const reactTextCommand = vscode.commands.registerCommand('aicomp.reactToText', async () => {
		const text = await vscode.window.showInputBox({
			title: 'AIComp: 输入一句话让模型给出表情反应',
			prompt: '输入你对 Live2D 说的话（将自动写入 target 并交给平滑器）',
			placeHolder: '例如：我有点紧张，但我想继续试试看。',
		});
		if (typeof text === 'string' && text.trim()) {
			await doReactText(text.trim());
		}
	});

	const configListener = vscode.workspace.onDidChangeConfiguration(async (event) => {
		if (event.affectsConfiguration('aicomp.overlay')) {
			const settings = getOverlaySettings();
			await overlayManager.applySettings(settings);
		}
	});

	context.subscriptions.push(
		output,
		overlayManager,
		startCommand,
		stopCommand,
		setRoleCommand,
		toggleInteractionCommand,
		reactTextCommand,
		configListener
	);

	void overlayManager.applySettings(getOverlaySettings());
}

async function updateSetting<T>(key: string, value: T): Promise<void> {
	const config = vscode.workspace.getConfiguration('aicomp');
	await config.update(key, value, vscode.ConfigurationTarget.Global);
}

