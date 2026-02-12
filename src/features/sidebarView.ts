import * as vscode from 'vscode';
import { getLocalResourceRoots } from '../data/paths';

const SIDEBAR_TITLE = 'AIComp';

export class SidebarViewProvider implements vscode.WebviewViewProvider {
	public static readonly viewId = 'aicomp.sidebarView';

	public constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly onReactText: (text: string) => Promise<void>
	) {}

	public resolveWebviewView(webviewView: vscode.WebviewView): void {
		webviewView.title = SIDEBAR_TITLE;
		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: getLocalResourceRoots(this.extensionUri),
		};

		webviewView.webview.onDidReceiveMessage((msg: unknown) => {
			if (!msg || typeof msg !== 'object') return;
			const m = msg as { type?: unknown; text?: unknown };
			if (m.type === 'reactText' && typeof m.text === 'string') {
				void this.onReactText(m.text);
			}
		});

		webviewView.webview.html = this.getHtml(webviewView.webview);
	}

	private getHtml(webview: vscode.Webview): string {
		const nonce = getNonce();
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>${SIDEBAR_TITLE}</title>
	<style>
		body {
			margin: 0;
			padding: 12px;
			color: #e0e0e0;
			background: #1e1e1e;
			font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		}
		.card {
			border: 1px solid #3c3c3c;
			border-radius: 8px;
			padding: 12px;
			background: #252526;
		}
		.title {
			font-size: 14px;
			font-weight: 600;
			margin-bottom: 6px;
		}
		.desc {
			font-size: 12px;
			opacity: 0.9;
			line-height: 1.4;
			margin-bottom: 10px;
		}
		textarea {
			width: 100%;
			min-height: 86px;
			resize: vertical;
			box-sizing: border-box;
			padding: 8px;
			border-radius: 6px;
			border: 1px solid #3c3c3c;
			background: #1e1e1e;
			color: #e0e0e0;
			outline: none;
			font-family: inherit;
			font-size: 12px;
			line-height: 1.4;
		}
		.row {
			display: flex;
			gap: 8px;
			align-items: center;
			margin-top: 8px;
		}
		button {
			padding: 6px 10px;
			border-radius: 6px;
			border: 1px solid #3c3c3c;
			background: #0e639c;
			color: white;
			cursor: pointer;
			font-size: 12px;
		}
		button:disabled {
			opacity: 0.6;
			cursor: default;
		}
		.hint {
			font-size: 11px;
			opacity: 0.8;
		}
	</style>
</head>
<body>
	<div class="card">
		<div class="title">AIComp 对话 → 表情</div>
		<div class="desc">在下方输入你对 Live2D 说的话，然后发送。模型会输出表情参数并交给平滑器驱动。</div>
		<textarea id="text" placeholder="输入一句话，例如：我今天有点难过，但还是想继续努力。"></textarea>
		<div class="row">
			<button id="send">发送</button>
			<div class="hint" id="status"></div>
		</div>
	</div>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const textEl = document.getElementById('text');
		const sendEl = document.getElementById('send');
		const statusEl = document.getElementById('status');

		function setBusy(busy) {
			sendEl.disabled = !!busy;
			statusEl.textContent = busy ? '发送中…' : '';
		}

		function sendNow() {
			const text = (textEl.value || '').trim();
			if (!text) {
				statusEl.textContent = '请输入内容。';
				return;
			}
			setBusy(true);
			vscode.postMessage({ type: 'reactText', text });
			// Clear input immediately after sending (requested behavior)
			textEl.value = '';
			// Optimistic UI (actual inference runs in extension host)
			setTimeout(() => setBusy(false), 600);
		}

		sendEl.addEventListener('click', sendNow);

		textEl.addEventListener('keydown', (e) => {
			// Enter sends; Shift+Enter inserts newline
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				sendNow();
			}
		});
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

