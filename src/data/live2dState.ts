export interface Live2DPanelState {
	counter: number;
}

export const defaultLive2DState: Live2DPanelState = {
	counter: 0,
};

export function coerceLive2DState(value: unknown): Live2DPanelState {
	if (value && typeof value === 'object') {
		const candidate = value as Partial<Live2DPanelState>;
		if (typeof candidate.counter === 'number' && Number.isFinite(candidate.counter)) {
			return { counter: candidate.counter };
		}
	}
	return { ...defaultLive2DState };
}

