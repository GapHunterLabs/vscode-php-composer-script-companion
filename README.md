# PHP Composer Script Companion (VS Code)

[![CI](https://github.com/GapHunterLabs/vscode-php-composer-script-companion/actions/workflows/ci.yml/badge.svg)](https://github.com/GapHunterLabs/vscode-php-composer-script-companion/actions/workflows/ci.yml)

![PHP Composer Script Companion: see which composer.json scripts nothing calls anymore, right in VS Code](docs/media/hero.gif)

Short clips:
[Where each script is called](docs/media/01-where-used.gif) ·
[Scripts nothing calls](docs/media/02-unused.gif) ·
[Quick Fixes](docs/media/03-quick-fixes.gif) ·
[Always current](docs/media/04-always-current.gif)

A `composer.json` collects scripts over the years. Some are still run every day by CI, a Makefile or a teammate;
others stopped being called long ago, and nobody is sure which ones are safe to remove. I built this extension to
answer that question inside the editor: open `composer.json`, and every script that nothing calls gets a hint on
its name.

No data leaves your editor: the extension reads files already in your workspace and makes no network calls.

## What counts as "used"

A script is **not** flagged when any of these is true:

- **Another script calls it** in the same `composer.json`: Composer's own `@name` (`"test": ["@lint",
  "@phpunit"]`), or a `composer <name>` command. On 200 public PHP projects I checked in September 2026, a third of
  all custom scripts (521 of 1,579) are reused only through `@name`.
- **A project file runs it** in one of the shapes Composer documents: `composer <name>`, `composer run-script
  <name>`, its alias `composer run <name>`, with options in between (`composer -n run-script --timeout=0 <name>`),
  and with Composer spelled `composer.phar`, `bin/composer` or `@composer`. A script listed in `scripts-aliases`
  (Composer 2.7+) counts when any of its aliases is run.
- **A CI matrix picks it through a variable**: `composer ${{ matrix.task }}` or `composer run $SCRIPT`, with the
  name written as a value in the same file (`task: [phpstan, smoke]`). The hint then says "possibly called
  from ..., through a variable".
- **The README mentions the command** (`README.md` next to `composer.json`, any letter case).
- **Composer runs it by itself**: an event such as `post-install-cmd` or `post-autoload-dump`, or a `pre-`/`post-`
  pair around one of your own scripts.

Names are matched whole: `test` never matches `test-integration` or `test:unit`, and a word that merely appears in a
file (`vendor/bin/php-cs-fixer fix`) does not count as running the `fix` script.

## Which files it reads

Next to `composer.json`:

- CI: GitHub Actions workflows and composite actions, GitLab CI, CircleCI, Travis CI, Bitbucket Pipelines,
  Jenkins (`Jenkinsfile`), Azure Pipelines.
- Build and hooks: `Makefile`, `package.json`, `captainhook.json`, `grumphp.yml`, Dockerfile and compose files,
  shell scripts in the folder itself and in `bin/`, `scripts/` and `build/`.
- Docs: `CONTRIBUTING.md`, `AGENTS.md` and similar contributor instruction files, Markdown files in `docs/` or
  `doc/` (two folders deep, up to 200 files), and READMEs one folder down (up to 40).

In a monorepo, when `composer.json` sits in a subfolder (`packages/api/composer.json`), I also read the CI and build
files at the root of its workspace folder, where the pipeline usually lives. Folders in between are not read, nothing
above the workspace folder is read, and `vendor/`, `node_modules/` and `.git/` are never read. Files larger than
1 MB are skipped.

If your pipeline lives somewhere else (`ci/deploy.groovy`, a `tools/` folder), list it in
`phpComposerScriptCompanion.additionalFiles` (see Settings).

Changes to those files refresh the hints of every open `composer.json` they affect.

## In the editor

- **Hover** any script name in `composer.json` to see what I found: "Used. Called from Makefile.", "Run by Composer
  itself", or "Possibly unused", plus its aliases. It answers "where is this called?" for every script, not only the
  flagged ones.
- **Quick Fixes** on a flagged name (lightbulb, or `Ctrl+.` and `Cmd+.` on macOS):
  - *Ignore "name" in this workspace* adds it to `phpComposerScriptCompanion.ignoredScripts` in the workspace
    settings (`.vscode/settings.json`, or the folder's settings in a multi-root workspace).
  - *Search the workspace for calls to "name"* opens the Search view with a pattern for `@name`, `composer name` and
    `composer run name` (and the script's aliases), so you can check by hand.
  - *Remove the script "name" from composer.json* deletes it, with its `scripts-descriptions` and `scripts-aliases`
    entries, as one edit you can undo. It keeps the file's indentation and line endings, and is not offered when the
    file isn't valid JSON.

## What it does not do

- It never runs Composer or any script. It changes `composer.json` only when you pick the Remove Quick Fix.
- It matches text: it does not follow a variable set in another file, a Jenkins shared library, or a call from a
  script of an installed package.
- A hint means "I found no caller", not "safe to delete". People sometimes run a script by hand; check with your team
  before removing it.

## Settings and stored data

| Setting | Default | What it does |
|---|---|---|
| `phpComposerScriptCompanion.enabled` | `true` | Turns the check on or off. Off removes the hints and the hover. |
| `phpComposerScriptCompanion.severity` | `information` | `hint` (faded name only), `information` (blue, listed in Problems) or `warning` (yellow, listed in Problems). |
| `phpComposerScriptCompanion.ignoredScripts` | `[]` | Script names that are never flagged, for example the ones people run by hand. Exact names. |
| `phpComposerScriptCompanion.additionalFiles` | `[]` | Extra glob patterns, relative to the folder of `composer.json` (`ci/**/*.groovy`). Up to 20 patterns and 50 files. A pattern can't be absolute or leave that folder with `..`; `vendor/`, `node_modules/` and `.git/` are never read. Works for a `composer.json` inside a workspace folder. |
| `phpComposerScriptCompanion.reviewPrompt.enabled` | `true` | Shows a one-time rating prompt after 10 distinct possibly unused scripts were flagged. When off, nothing is counted or stored. |

All of them except `reviewPrompt.enabled` can be set per workspace or per folder. An invalid value (a misspelled
severity, a pattern with `..`) is never applied silently: I fall back to the default and show a warning that names
the setting, once per session.

The command **PHP Composer Script Companion: Reset rating prompt** (Command Palette) deletes everything the prompt
stored. What is stored, and why, is described in [PRIVACY.md](PRIVACY.md).

## Try it

The repository includes a sample project in `demo/project-sources`: open that folder in VS Code and then its
`composer.json`. Eleven scripts are used in a different way each, and two (`legacy-import` and `fix`) are flagged.
Its `README.md` lists where each one is called. Hover `release` to see where it is called, and press `Ctrl+.` (`Cmd+.` on macOS) on
`fix` for the Quick Fixes.

## Development

```bash
npm install
npm test                  # unit tests (Node 22 or later)
npm run test:integration  # inside VS Code; set VSCODE_EXECUTABLE to use an installed one
npm run package           # builds the .vsix
```

## Support this project

If this tool saved you time, a star on GitHub helps other developers find it: https://github.com/GapHunterLabs/vscode-php-composer-script-companion

If you want to help keep it free and maintained, you can buy me a coffee:

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=flat&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/gaphunterl1)

## License

Apache License 2.0. See [LICENSE](LICENSE).
