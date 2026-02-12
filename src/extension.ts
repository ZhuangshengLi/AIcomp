// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import { registerOverlayRuntime, unifiedMainLogPath } from './runtime/extensionRuntime';

export function activate(context: vscode.ExtensionContext) {
	registerOverlayRuntime(context);
}

export function deactivate() {
	// Ensure unified log is cleared when the extension host unloads this extension.
	try {
		if (unifiedMainLogPath) {
			fs.writeFileSync(unifiedMainLogPath, '', 'utf8');
		}
	} catch {
		// ignore
	}
}
