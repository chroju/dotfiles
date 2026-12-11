# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository Overview

This is a personal dotfiles repository for macOS development environment setup. It manages configuration files, shell scripts, and system preferences for a development workstation.

## Setup Commands

### Initial Setup
```bash
# Must be run with sudo
sudo ./setup_defaults.sh      # Configure macOS system defaults
./setup_symlinks.sh           # Create symlinks from dotfiles/HOME to ~
./setup_homebrew.sh           # Install Homebrew and packages from Brewfile
./setup_gh_extensions.sh      # Install gh extensions from dotfiles/gh-extensions
```

### Updating Symlinks
```bash
./setup_symlinks.sh -f        # Force mode - overwrites existing symlinks
```

### Package Management
```bash
brew bundle --file=./Brewfile          # Install/update all packages
brew bundle dump --file=./Brewfile     # Update Brewfile with current packages
```

## Architecture

### Directory Structure

- `dotfiles/HOME/` - Configuration files that symlink to `$HOME`
  - `.zshrc`, `.zshenv` - Zsh shell configuration
  - `.gitconfig` - Git configuration with custom aliases and delta pager
  - `.config/` - Application config files (starship, gh, git, tridactyl, alacritty, ghostty)
  - `.vim/` - Vim configuration
  - `.tmux.conf` - Tmux configuration
  - `.ssh/`, `.gnupg/` - SSH and GPG configurations

- `dotfiles/bin/` - Custom shell scripts that symlink to `/usr/local/bin`
  - `git-*` - Custom git commands (invoked as `git <command>`)
  - `tfallupdate` - Terraform update utility

- `dotfiles/gh-extensions/` - gh extensions installed via `setup_gh_extensions.sh`
  - `gh-repo-init` - Create a GitHub repo (or reuse an existing one) and apply a security baseline: Dependabot, read-only Actions token, secret scanning, default-branch ruleset. Idempotent

- `dotfiles/claude-mods/` - Claude Code mods (function-hook plugins), loaded via `CLAUDE_CODE_PLUGIN_DIRS` in `.claude/settings.json`
  - Not under `dotfiles/HOME/`: per-file symlinks resolve outside the plugin folder and the engine refuses them (path-traversal)
  - `session-hud` - One band above the prompt: rate limits, context, the current branch's PR checks (toast on change), and Datadog auth before `pup` runs
  - `session-summary` - A pane beside the chat (`/session-summary`): the session's goal and progress, written by Haiku at each turn's end (a press on a line scrolls the conversation there), what the last turn asked of you, the answers you picked in question dialogs, time and cost, the repository and the issues you named, and the PRs `gh pr create` opened with their state, checks, conflicts and unresolved review threads

- `dotfiles/raycast-scripts/` - Raycast extension scripts
- `Brewfile` - Homebrew package definitions

### Symlink System

The `setup_symlinks.sh` script recursively creates symlinks:
- Files in `dotfiles/HOME/` → `$HOME/`
- Files in `dotfiles/bin/` → `/usr/local/bin/`

### Git Configuration

Git is configured with:
- SSH signing (not GPG) - `commit.gpgsign = true`, `gpg.format = ssh`
- Delta as the pager with side-by-side diff view
- Custom aliases defined in `.gitconfig:62-95`
- Work-specific config inclusion via `includeIf` for `globis-org` repos
- GitHub CLI as credential helper
- Custom git commands in `dotfiles/bin/git-*`:
  - `git-change` - Check if working tree has changes (used by starship prompt)
  - `git-commit-hash` - Fuzzy find commit hash with fzf
  - `git-copy-hash` - Copy commit hash to clipboard
  - `git-default` - Switch to default branch
  - `git-frebase` - Interactive rebase with fzf commit selection
  - `git-ppush` - Push current branch to origin
  - `git-pppush` - Force push with lease

### Shell Configuration

Zsh configuration includes:
- Starship prompt (configured in `.config/starship.toml`)
- Custom prompt shows git info, kubernetes context, AWS vault
- History with timestamps (100k entries)
- Extensive completion setup with caching
- Auto-loading of tools: fzf, gh, mise (replaces asdf)
- Custom functions:
  - `gcr` - Create new GitHub repo locally
  - `gpr` - Push branch and create PR with gh
  - `git-root` - cd to git repository root
  - `notice` - Terminal notifications

### Version Management

Uses `mise` (migrated from asdf) for managing tool versions:
- Configured in `dotfiles/HOME/.config/mise/config.toml` (symlinked to `~/.config/mise/config.toml`)
- Auto-activated in `.zshrc:269`
- `idiomatic_version_file_enable_tools = ["node"]` makes mise honor `.node-version`

Terraform versions are resolved from `required_version` in the project's `.tf` files:
- `config.toml` sets `terraform = "{{ exec(command='tf-required-version ' ~ cwd) | trim }}"`
- mise evaluates templates in the config file's directory, so `cwd` is passed as an argument
- `dotfiles/bin/tf-required-version` walks up from that directory and maps the first
  `required_version` it finds to a version or prefix mise understands (`~> 1.9.0` → `1.9`)
- Resolution is deliberately approximate: upper bounds (`>= 1.5, < 1.9`) fall back to `latest`.
  Use `~>` when a ceiling matters. No external resolver, no network access

## Important Notes

### File Management via Symlinks
Files under `$HOME` (e.g., `~/.tmux.conf`, `~/.claude/scripts/`) are managed as symlinks pointing to this repository. When adding or editing these files:
- Always edit or create files in `dotfiles/HOME/` within this repository, not directly in `$HOME`
- After adding a new file, run `./setup_symlinks.sh` to create the symlink
- Never edit the symlinked file directly in `$HOME`, as it points to this repo anyway

### No hardcoded `/Users/<name>/` paths
Use `$HOME` or `~` instead of writing `/Users/<name>/` literally. The same dotfiles are used on multiple machines whose login names differ, so any hardcoded user directory breaks on the other machine.

A `pre-commit` hook at `dotfiles/HOME/.githooks/pre-commit` rejects commits that introduce hardcoded `/Users/<name>/` paths. It is picked up via `core.hooksPath = ~/.githooks` in `.gitconfig`, so the check applies to every repository on this machine — including this one. To bypass intentionally, use `git commit --no-verify` — but prefer fixing the path.

### System Defaults
When modifying macOS defaults in `setup_defaults.sh`, test changes manually first with `defaults write` before adding to the script.

### Brewfile Management
- Keep Brewfile alphabetically sorted within each section (brew/cask)
- Use `brew bundle cleanup` to identify packages not in Brewfile

### Git Workflow Specifics
- Default branch is `main` (configured in `.gitconfig:17`)
- Commits must be signed with SSH key
- Pull uses `ff = only` (no merge commits on pull)
- Merge uses `ff = false` (always create merge commit)
- Rebase uses `autostash = true`
- Conflict style is `zdiff3`
- This is a personal dotfiles repo, so `/commit` should commit and push directly to `main` without creating a new branch, even when the current branch is `main` (the `mainへ直接` argument is not required)

### ghq Integration
- Repositories are cloned to `~/dev/src` (configured in `.gitconfig:98`)
- Path structure: `~/dev/src/github.com/<user>/<repo>`
