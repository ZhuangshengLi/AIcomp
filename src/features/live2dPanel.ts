import * as vscode from 'vscode';
import { defaultLive2DState } from '../data/live2dState';
import { getLocalResourceRoots } from '../data/paths';

const PANEL_TITLE = 'Live2D';

export class Live2DPanel {
	public static readonly viewType = 'aicomp.live2dPanel';
	private static currentPanel: Live2DPanel | undefined;

	public static createOrShow(context: vscode.ExtensionContext): void {
		const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Beside;

		if (Live2DPanel.currentPanel) {
			Live2DPanel.currentPanel.reveal(column);
			return;
		}

		const panel = vscode.window.createWebviewPanel(
			Live2DPanel.viewType,
			PANEL_TITLE,
			column,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: getLocalResourceRoots(context.extensionUri),
			}
		);

		Live2DPanel.currentPanel = new Live2DPanel(panel);
	}

	public static revive(panel: vscode.WebviewPanel): void {
		Live2DPanel.currentPanel = new Live2DPanel(panel);
	}

	private readonly panel: vscode.WebviewPanel;
	private readonly disposables: vscode.Disposable[] = [];

	private constructor(panel: vscode.WebviewPanel) {
		this.panel = panel;
		this.panel.title = PANEL_TITLE;

		this.panel.webview.html = this.getHtml(this.panel.webview);
		this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
	}

	public reveal(column: vscode.ViewColumn): void {
		this.panel.reveal(column, false);
	}

	public dispose(): void {
		Live2DPanel.currentPanel = undefined;

		while (this.disposables.length) {
			const disposable = this.disposables.pop();
			if (disposable) {
				disposable.dispose();
			}
		}
	}

	private getHtml(webview: vscode.Webview): string {
		const nonce = getNonce();
		const initialState = defaultLive2DState;

		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>${PANEL_TITLE}</title>
	<style>
		html, body {
			padding: 0;
			margin: 0;
			height: 100%;
			background: #1e1e1e;
			color: #e0e0e0;
			font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		}
		.container {
			height: 100%;
			display: flex;
			flex-direction: column;
			align-items: center;
			justify-content: center;
			gap: 12px;
		}
		#live2d-stage {
			width: 320px;
			height: 480px;
			border: 1px dashed #3c3c3c;
			border-radius: 10px;
			background: #252526;
			display: flex;
			align-items: center;
			justify-content: center;
		}
		button {
			background: #0e639c;
			color: white;
			border: none;
			padding: 6px 12px;
			border-radius: 6px;
			cursor: pointer;
		}
	</style>
</head>
<body>
	<div class="container">
		<div id="live2d-stage">Live2D 容器</div>
		<div>状态计数: <span id="counter"></span></div>
		<button id="inc">递增状态</button>
	</div>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const defaultState = ${JSON.stringify(initialState)};
		const state = Object.assign({}, defaultState, vscode.getState() || {});

		const counterEl = document.getElementById('counter');
		const button = document.getElementById('inc');

		function render() {
			counterEl.textContent = String(state.counter);
		}

		button.addEventListener('click', () => {
			state.counter += 1;
			vscode.setState(state);
			render();
		});

		render();
	</script>
</body>
</html>`;
	}
}

function getNonce(): string {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	for (let i = 0; i < 32; i += 1) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}
	return text;
}

