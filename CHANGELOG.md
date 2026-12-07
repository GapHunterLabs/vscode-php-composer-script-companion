# Changelog

## 0.2.0 (unreleased)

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
