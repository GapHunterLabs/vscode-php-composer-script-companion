# Changelog

## 0.3.0 (2026-12-08)

### Added

- Hover on any script name in `composer.json`: whether it is used and where ("Used. Called from Makefile."), run by
  Composer itself, or possibly unused, with its aliases.
- Quick Fixes on a flagged script: ignore it in this workspace, search the workspace for calls to it, or remove it
  from `composer.json` together with its `scripts-descriptions` and `scripts-aliases` entries (one edit you can
  undo, keeping the file's indentation and line endings).
- Settings: `phpComposerScriptCompanion.enabled`, `severity` (`hint`, `information`, `warning`), `ignoredScripts`
  and `additionalFiles` (extra glob patterns for pipelines kept outside the usual places, up to 20 patterns and 50
  files). Changing a setting refreshes the open `composer.json` files at once.
- An invalid setting value falls back to its default and shows a warning naming the setting, once per session.

### Fixed

- On Windows, when a project was opened from a terminal (`code C:\project`), changes to the files it reads did
  not refresh the hints, and `additionalFiles` matched nothing. VS Code keeps the drive letter as typed (`C:`)
  while file events spell it `c:`, and paths were compared with their case. 0.2.0 has the same comparison.

### Changed

- The README opens with a short demo, plus one clip each for the hover, the flagged scripts, the Quick Fixes and
  the refresh after a file changes. The clips are not part of the installed extension.
- `PRIVACY.md` describes what the two writing Quick Fixes change, and that `additionalFiles` widens what is read.
- The integration tests check the hover, each Quick Fix, every severity value, invalid settings and
  `additionalFiles` inside VS Code (20 checks). The test window now opens `composer.json` from the command line,
  as a terminal does, and one check changes a file from outside VS Code.

## 0.2.0 (2026-12-07)

### Fixed

- A script reused from another script as `@name` (Composer's own way, and the most common one) was flagged as
  unused. On 200 public PHP projects, a third of all custom scripts (521 of 1,579) are reused only that way.
- `composer run <name>`, options before the name (`composer run-script --timeout=0 <name>`), `composer.phar` and
  `bin/composer` were not recognized as running a script.
- The hint is anchored on the script's own name inside `"scripts"`. Before, it went to the first line holding the
  same quoted text anywhere in the file.
- While `composer.json` is briefly invalid during typing, the hints stay instead of disappearing.
- Editing a workflow, a Makefile or a README now refreshes the hints of the open `composer.json`.

### Added

- More places where projects really call their scripts: Jenkins, Azure Pipelines, Travis CI, Bitbucket Pipelines,
  composite GitHub Actions, `Makefile`, `package.json`, `captainhook.json`, `grumphp.yml`, Dockerfile and compose
  files, shell scripts, `CONTRIBUTING.md`, `AGENTS.md` and similar contributor instruction files, Markdown in `docs/`,
  and READMEs one folder down.
- In a monorepo, the CI and build files at the root of the workspace folder are read too.
- `scripts-aliases` (Composer 2.7+): running a script by one of its aliases counts as using it.
- A CI matrix read through a variable (`composer ${{ matrix.task }}`) counts for every script named in that file.
- The setting `phpComposerScriptCompanion.reviewPrompt.enabled` and the command "Reset rating prompt".
- The extension starts only in a workspace with a `composer.json` (or when a JSON file is opened), and it is marked
  as supported in Restricted Mode: it only reads files.

### Changed

- The rating prompt keeps one-way fingerprints of findings instead of file paths, and the list of file paths that
  earlier versions kept is deleted when the extension starts. A finding is counted by file and script name, so
  editing above it no longer counts it again.
- The rating prompt opens this extension's own Marketplace page.

## 0.1.1 (2026-09-13)

Added a one-time Marketplace review prompt after real, repeated use: never on install, never on a timer.

## 0.1.0 (2026-09-07)

First release.
