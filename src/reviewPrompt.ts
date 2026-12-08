import * as vscode from 'vscode';
import { HITS_BEFORE_PROMPT, recordHitState } from './reviewState';

/**
 * Asks the user to rate the extension on the Marketplace after a real number of
 * distinct orphaned scripts were flagged: never on install, never on a timer.
 * Each finding is counted once by a stable key (file + script name, not the line,
 * so editing above a hint doesn't count it again), and only a one-way fingerprint
 * of that key is stored.
 *
 * Persisted in `globalState`: how much the extension has been used isn't tied to
 * one workspace, and neither is whether the user already answered. The setting
 * `phpComposerScriptCompanion.reviewPrompt.enabled` turns it off; the command
 * `phpComposerScriptCompanion.resetReviewPrompt` deletes everything it stored.
 */

const KEY_SEEN_FINDINGS = 'phpComposerScriptCompanion.review.seenFindingHashes';
/** Versions up to 0.1.1 stored raw `file:line` keys here; deleted on activation. */
const KEY_LEGACY_SEEN_FINDINGS = 'phpComposerScriptCompanion.review.seenFindings';
const KEY_ANSWERED = 'phpComposerScriptCompanion.review.answered';

export const SETTING_SECTION = 'phpComposerScriptCompanion';
export const SETTING_ENABLED = 'reviewPrompt.enabled';
export const RESET_COMMAND = 'phpComposerScriptCompanion.resetReviewPrompt';

const MARKETPLACE_URL =
  'https://marketplace.visualstudio.com/items?itemName=GapHunterLabs.php-composer-script-companion&ssr=false#review-details';

let shownThisSession = false;

/** Removes the list of file paths that versions up to 0.1.1 kept. */
export function deleteLegacyState(context: vscode.ExtensionContext): void {
  if (context.globalState.get<unknown>(KEY_LEGACY_SEEN_FINDINGS) !== undefined) {
    void context.globalState.update(KEY_LEGACY_SEEN_FINDINGS, undefined);
  }
}

/** Deletes every value the rating prompt keeps, as if the extension had just been installed. */
export async function resetReviewPrompt(context: vscode.ExtensionContext): Promise<void> {
  await context.globalState.update(KEY_SEEN_FINDINGS, undefined);
  await context.globalState.update(KEY_ANSWERED, undefined);
  await context.globalState.update(KEY_LEGACY_SEEN_FINDINGS, undefined);
  shownThisSession = false;
  void vscode.window.showInformationMessage('PHP Composer Script Companion: the rating prompt was reset.');
}

function promptEnabled(): boolean {
  return vscode.workspace.getConfiguration(SETTING_SECTION).get<boolean>(SETTING_ENABLED, true);
}

/** Safe to call repeatedly with the same key, or after the user has answered: both are no-ops. */
export function recordHit(context: vscode.ExtensionContext, findingKey: string): void {
  if (!promptEnabled()) return; // turned off: nothing is counted or stored

  const result = recordHitState(
    context.globalState.get<string[]>(KEY_SEEN_FINDINGS, []),
    findingKey,
    context.globalState.get<boolean>(KEY_ANSWERED, false),
    shownThisSession,
  );
  if (result.seen !== null) void context.globalState.update(KEY_SEEN_FINDINGS, result.seen);
  if (result.showPrompt) {
    shownThisSession = true;
    showPrompt(context);
  }
}

function showPrompt(context: vscode.ExtensionContext): void {
  const rateAction = 'Rate on Marketplace';
  const dismissAction = "Don't ask again";

  void vscode.window
    .showInformationMessage(
      `PHP Composer Script Companion has flagged ${HITS_BEFORE_PROMPT} possibly unused scripts. If it saved you time, a rating on the Marketplace helps other PHP developers find it.`,
      rateAction,
      dismissAction,
    )
    .then((selection) => {
      if (selection === rateAction) {
        void context.globalState.update(KEY_ANSWERED, true);
        void vscode.env.openExternal(vscode.Uri.parse(MARKETPLACE_URL));
      } else if (selection === dismissAction) {
        void context.globalState.update(KEY_ANSWERED, true);
      }
      // Closed without choosing: it may come back once in a later session, after a new finding.
    });
}
