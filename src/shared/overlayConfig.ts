export interface OverlayRuntimeConfig {
	role: string;
	interactive: boolean;
	/**
	 * Workspace root path (for resolving Live2D assets in dev mode).
	 * Optional when running packaged builds.
	 */
	workspaceRoot?: string;
	/** Absolute path to the assets folder (asset root for Live2D overlay). */
	sdkRoot?: string;
	/** Local asset server base URL (e.g. http://127.0.0.1:17823). */
	assetBaseUrl?: string;
	/** Live2D model URL served by asset server (e.g. http://127.0.0.1:.../空-免费版/xxx.model3.json). */
	live2dModelUrl?: string;
	/** Cubism core URL served by asset server (e.g. http://127.0.0.1:.../vendor/live2dcubismcore.min.js). */
	cubismCoreUrl?: string;
	/** Absolute path to a .model3.json file */
	live2dModelPath?: string;
	/**
	 * Absolute path to `live2dcubismcore.min.js` (required by pixi-live2d-display).
	 * This file is proprietary and must be provided by the user/dev environment.
	 */
	cubismCorePath?: string;
}

export const defaultOverlayRuntimeConfig: OverlayRuntimeConfig = {
	role: 'cheerleader',
	interactive: true,
};

export function coerceOverlayRuntimeConfig(value: unknown): OverlayRuntimeConfig {
	if (value && typeof value === 'object') {
		const candidate = value as Partial<OverlayRuntimeConfig>;
		if (typeof candidate.role === 'string' && typeof candidate.interactive === 'boolean') {
			const out: OverlayRuntimeConfig = { role: candidate.role, interactive: candidate.interactive };
			if (typeof candidate.workspaceRoot === 'string') out.workspaceRoot = candidate.workspaceRoot;
			if (typeof candidate.sdkRoot === 'string') out.sdkRoot = candidate.sdkRoot;
			if (typeof candidate.assetBaseUrl === 'string') out.assetBaseUrl = candidate.assetBaseUrl;
			if (typeof candidate.live2dModelUrl === 'string') out.live2dModelUrl = candidate.live2dModelUrl;
			if (typeof candidate.cubismCoreUrl === 'string') out.cubismCoreUrl = candidate.cubismCoreUrl;
			if (typeof candidate.live2dModelPath === 'string') out.live2dModelPath = candidate.live2dModelPath;
			if (typeof candidate.cubismCorePath === 'string') out.cubismCorePath = candidate.cubismCorePath;
			return out;
		}
	}
	return { ...defaultOverlayRuntimeConfig };
}

