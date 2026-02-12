import * as vscode from 'vscode';

export const ASSETS_DIR = 'assets';

export function getLocalResourceRoots(extensionUri: vscode.Uri): vscode.Uri[] {
	return [
		extensionUri,
		vscode.Uri.joinPath(extensionUri, ASSETS_DIR),
	];
}

