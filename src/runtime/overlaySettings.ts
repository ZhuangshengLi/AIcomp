import * as vscode from 'vscode';

export interface OverlaySettings {
	enabled: boolean;
	role: string;
	interactive: boolean;
	electronPath: string | undefined;
}

export const defaultOverlayRole = 'cheerleader';

export function getOverlaySettings(): OverlaySettings {
	const config = vscode.workspace.getConfiguration('aicomp');
	return {
		enabled: config.get('overlay.enabled', true),
		role: config.get('overlay.role', defaultOverlayRole),
		interactive: config.get('overlay.interactive', true),
		electronPath: config.get('overlay.electronPath'),
	};
}

