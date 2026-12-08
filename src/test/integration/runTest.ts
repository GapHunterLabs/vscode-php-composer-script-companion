/**
 * Runs the integration suite inside a real VS Code (extension host), on a
 * throwaway profile and a copy of demo/project-sources. VSCODE_EXECUTABLE
 * points at an installed VS Code; otherwise VSCODE_VERSION (default
 * "stable") is downloaded into .vscode-test/.
 */
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const root = resolve(__dirname, '..', '..', '..');
  const scratch = mkdtempSync(join(tmpdir(), 'composer-companion-it-'));
  const workspace = join(scratch, 'workspace');
  cpSync(join(root, 'demo', 'project-sources'), workspace, { recursive: true });
  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE || undefined,
      version: process.env.VSCODE_EXECUTABLE ? undefined : process.env.VSCODE_VERSION || 'stable',
      extensionDevelopmentPath: root,
      extensionTestsPath: resolve(__dirname, 'suite'),
      launchArgs: [
        workspace,
        // Opened from the command line, as `code C:\project C:\project\composer.json` does: on Windows the document
        // then keeps the drive letter's case while file events spell it in lower case.
        join(workspace, 'composer.json'),
        '--disable-extensions',
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        '--user-data-dir',
        join(scratch, 'user-data'),
        '--extensions-dir',
        join(scratch, 'extensions'),
      ],
    });
  } finally {
    // Windows may still hold a VS Code log for a moment after it exits (EBUSY).
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
