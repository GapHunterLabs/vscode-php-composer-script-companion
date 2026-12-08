# Privacy Policy: PHP Composer Script Companion

**Effective date:** 2026-12-07

PHP Composer Script Companion is my extension for Visual Studio Code. This policy is short because the extension's
design makes it short.

## What this extension collects

**Nothing.** It does not collect, transmit, or sell any data: no source code, no file contents, no usage analytics,
no telemetry, no crash reports, no personally identifiable information.

## What it reads

Only files already in your workspace: the `composer.json` you open, and the CI configs, build files and docs next to
it (and, in a monorepo, the CI and build files at the root of its workspace folder). The README lists them. It never
reads `vendor/`, `node_modules/` or `.git/`, and nothing above the workspace folder. A `composer.json` opened outside
any workspace folder is checked only against the files next to it. If you list extra patterns in
`phpComposerScriptCompanion.additionalFiles`, it also reads the files they match inside the folder of that
`composer.json` (up to 50).

## What it writes

Only when you ask for it, through a Quick Fix: *Ignore* adds the script name to `ignoredScripts` in your workspace
settings, and *Remove* edits the open `composer.json` as one change you can undo. Nothing is written otherwise.

## What it keeps on your machine

To decide when to show its one-time rating prompt, the extension keeps two values in VS Code's storage for the
extension on your computer:

- up to 200 one-way fingerprints (16 characters each) of the findings it already counted. A fingerprint is built
  from the file and the script name, and neither can be read back from it;
- whether you have answered the prompt.

Neither is ever sent anywhere. Version 0.1.1 kept the file path and line of each finding instead of a fingerprint;
from 0.2.0 that list is deleted when the extension starts.

To turn the prompt off, set `phpComposerScriptCompanion.reviewPrompt.enabled` to `false`: nothing is counted or
stored after that. To delete what was stored, run **PHP Composer Script Companion: Reset rating prompt** from the
Command Palette.

## Network access

**None.** The extension makes no network calls. The only time anything opens in your browser is if you choose
"Rate on Marketplace" in the prompt.

## Third parties

None: no third-party SDKs, analytics libraries or ad networks. The extension bundles one library,
[`jsonc-parser`](https://github.com/microsoft/node-jsonc-parser) (MIT), to read `composer.json`; it runs locally
and makes no network calls.

## Changes to this policy

If this ever changes, this file will be updated and the change will be noted in `CHANGELOG.md`.

## Contact

Questions about this policy: **contact@gaphunterlabs.com**
