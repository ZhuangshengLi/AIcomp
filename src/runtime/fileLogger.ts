import * as fs from 'node:fs';
import * as path from 'node:path';

export type FileLogger = (message: string, extra?: unknown) => Promise<void>;

export function createFileLogger(logFilePath: string): FileLogger {
	const abs = path.resolve(logFilePath);

	return async (message: string, extra?: unknown) => {
		const ts = new Date().toISOString();
		let line = `[${ts}] ${message}`;
		if (extra !== undefined) {
			try {
				line += ` ${JSON.stringify(extra)}`;
			} catch {
				line += ` ${String(extra)}`;
			}
		}
		line += '\n';

		try {
			await fs.promises.mkdir(path.dirname(abs), { recursive: true });
			await fs.promises.appendFile(abs, line, 'utf8');
		} catch {
			// Swallow logging failures to avoid breaking user flow.
		}
	};
}


