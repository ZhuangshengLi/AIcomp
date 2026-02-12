import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import type { FileLogger } from './fileLogger';

export type ReactToTextOptions = {
	python?: string;
	/** Extension install path (used as fallback repo root when workspace isn't the repo). */
	extensionPath?: string;
};

function getWorkspaceRoot(): string | null {
	const ws = vscode.workspace.workspaceFolders?.[0];
	return ws?.uri.fsPath ?? null;
}

function looksLikeRepoRoot(root: string): boolean {
	try {
		// Must contain the single entry script and assets folder
		const script = path.join(root, 'src', 'python', 'aicomp_main.py');
		const assets = path.join(root, 'assets');
		return fs.existsSync(script) && fs.existsSync(assets);
	} catch {
		return false;
	}
}

function resolveRepoRoot(opts: ReactToTextOptions): string | null {
	const wsRoot = getWorkspaceRoot();
	if (wsRoot && looksLikeRepoRoot(wsRoot)) {
		return wsRoot;
	}
	if (opts.extensionPath && looksLikeRepoRoot(opts.extensionPath)) {
		return opts.extensionPath;
	}
	return wsRoot ?? opts.extensionPath ?? null;
}

export async function reactToText(
	userText: string,
	opts: ReactToTextOptions,
	output?: vscode.OutputChannel,
	log?: FileLogger
): Promise<void> {
	const root = resolveRepoRoot(opts);
	if (!root) {
		vscode.window.showErrorMessage('AIComp: 未找到项目根目录（repo root）。');
		await log?.('reactToText: no repo root', { extensionPath: opts.extensionPath });
		return;
	}

	const textPath = path.join(root, 'assets', 'aicomp_user_text.txt');
	const pythonScript = path.join(root, 'src', 'python', 'aicomp_main.py');
	const targetPath = path.join(root, 'assets', 'aicomp_face_target.json');
	const statePath = path.join(root, 'assets', 'aicomp_face_state.json');

	// 1) Write user text (UTF-8) to the single expected input file
	await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(textPath)));
	await vscode.workspace.fs.writeFile(vscode.Uri.file(textPath), Buffer.from(userText, 'utf8'));
	await log?.('reactToText: wrote_text', { textPath, len: userText.length });
	await log?.('reactToText: before', {
		targetExists: fs.existsSync(targetPath),
		stateExists: fs.existsSync(statePath),
		targetMtimeMs: fs.existsSync(targetPath) ? fs.statSync(targetPath).mtimeMs : null,
		stateMtimeMs: fs.existsSync(statePath) ? fs.statSync(statePath).mtimeMs : null,
	});

	// 2) Run the single orchestrator script:
	//    - starts face_controller if needed
	//    - runs student once to update aicomp_face_target.json
	type PythonCandidate = { cmd: string; argsPrefix: string[] };

	const pythonCandidates: PythonCandidate[] = (() => {
		if (opts.python) return [{ cmd: opts.python, argsPrefix: [] }];

		const out: PythonCandidate[] = [];

		// Prefer active venv/conda python if present (most likely to have deps installed)
		if (process.platform === 'win32') {
			// Common local venv location in repo: .venv\Scripts\python.exe
			const repoVenv = path.join(root, '.venv', 'Scripts', 'python.exe');
			if (fs.existsSync(repoVenv)) out.push({ cmd: repoVenv, argsPrefix: [] });

			const conda = process.env.CONDA_PREFIX ? path.join(process.env.CONDA_PREFIX, 'python.exe') : '';
			const venv = process.env.VIRTUAL_ENV ? path.join(process.env.VIRTUAL_ENV, 'Scripts', 'python.exe') : '';
			for (const p of [venv, conda]) {
				if (p && fs.existsSync(p)) out.push({ cmd: p, argsPrefix: [] });
			}
			// py launcher: prefer explicit -3 if available
			out.push({ cmd: 'py', argsPrefix: ['-3'] });
			out.push({ cmd: 'python', argsPrefix: [] });
			out.push({ cmd: 'py', argsPrefix: [] });
		} else {
			out.push({ cmd: 'python3', argsPrefix: [] });
			out.push({ cmd: 'python', argsPrefix: [] });
		}
		// de-dupe (by cmd+argsPrefix)
		const seen = new Set<string>();
		return out.filter((c) => {
			const k = `${c.cmd}::${c.argsPrefix.join(' ')}`;
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		});
	})();

	const probePython = (cand: PythonCandidate) =>
		new Promise<{ ok: boolean; stderrTail: string }>((resolve) => {
			// For ollama backend, we only need stdlib. Keep probe light.
			const p = spawn(cand.cmd, [...cand.argsPrefix, '-c', 'import json, urllib.request'], {
				cwd: root,
				windowsHide: true,
			});
			let stderr = '';
			p.stderr?.on('data', (d: Buffer) => {
				stderr += d.toString();
			});
			p.on('error', () => resolve({ ok: false, stderrTail: stderr.slice(-600) }));
			p.on('exit', (code) => resolve({ ok: code === 0, stderrTail: stderr.slice(-600) }));
		});
	output?.appendLine(`[aicomp] reactToText: repoRoot=${root}`);
	output?.appendLine(`[aicomp] reactToText: wrote ${textPath}`);
	await log?.('reactToText: start', {
		repoRoot: root,
		textPath,
		pythonScript,
		textPreview: userText.slice(0, 120),
	});

	const runOnce = (cand: PythonCandidate) =>
		new Promise<void>((resolve, reject) => {
			output?.appendLine(`[aicomp] reactToText: running ${cand.cmd} ${pythonScript}`);
			void log?.('reactToText: spawn', { pythonCmd: cand.cmd, argsPrefix: cand.argsPrefix, pythonScript, cwd: root });
			const p = spawn(cand.cmd, [...cand.argsPrefix, pythonScript, '--once'], {
				cwd: root,
				windowsHide: true,
			});

			let stdout = '';
			let stderr = '';
			p.stdout?.on('data', (d: Buffer) => {
				stdout += d.toString();
			});
			p.stderr?.on('data', (d: Buffer) => {
				stderr += d.toString();
			});

			p.on('error', (err: NodeJS.ErrnoException) => reject(err));
			p.on('exit', (code) => {
				if (stdout.trim()) {
					output?.appendLine(stdout.trim());
				}
				if (stderr.trim()) {
					output?.appendLine(stderr.trim());
				}
				if (code === 0) {
					void log?.('reactToText: exit', {
						pythonCmd: cand.cmd,
						argsPrefix: cand.argsPrefix,
						code,
						stdoutTail: stdout.slice(-800),
						stderrTail: stderr.slice(-800),
					});
					return resolve();
				}
				const tail = stderr.trim().slice(-1200);
				void log?.('reactToText: exit_nonzero', {
					pythonCmd: cand.cmd,
					argsPrefix: cand.argsPrefix,
					code,
					stdoutTail: stdout.slice(-800),
					stderrTail: tail,
				});
				return reject(new Error(`python exited with code ${code}. stderr_tail=${tail}`));
			});
		});

	let lastErr: unknown = undefined;
	for (const cand of pythonCandidates) {
		try {
			const probe = await probePython(cand);
			await log?.('reactToText: python_probe', {
				pythonCmd: cand.cmd,
				argsPrefix: cand.argsPrefix,
				ok: probe.ok,
				stderrTail: probe.ok ? undefined : probe.stderrTail,
			});
			if (!probe.ok) continue;

			await runOnce(cand);
			await log?.('reactToText: after_python', {
				targetExists: fs.existsSync(targetPath),
				stateExists: fs.existsSync(statePath),
				targetMtimeMs: fs.existsSync(targetPath) ? fs.statSync(targetPath).mtimeMs : null,
				stateMtimeMs: fs.existsSync(statePath) ? fs.statSync(statePath).mtimeMs : null,
				targetSize: fs.existsSync(targetPath) ? fs.statSync(targetPath).size : null,
				stateSize: fs.existsSync(statePath) ? fs.statSync(statePath).size : null,
			});
			await log?.('reactToText: success', { pythonCmd: cand.cmd, argsPrefix: cand.argsPrefix });
			return;
		} catch (e: any) {
			lastErr = e;
			// If executable not found, try next candidate.
			if (e && typeof e === 'object' && (e as NodeJS.ErrnoException).code === 'ENOENT') {
				output?.appendLine(`[aicomp] reactToText: python not found: ${cand.cmd}`);
				await log?.('reactToText: python_not_found', { pythonCmd: cand.cmd, argsPrefix: cand.argsPrefix });
				continue;
			}
			await log?.('reactToText: failed', { pythonCmd: cand.cmd, argsPrefix: cand.argsPrefix, error: String(e) });
			throw e;
		}
	}
	await log?.('reactToText: no suitable python found (missing deps or not installed)');
	throw lastErr ?? new Error('No suitable python found (missing deps or not installed)');
}


