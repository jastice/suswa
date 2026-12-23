#!/usr/bin/env bash
# One-time setup per clone: git hooks and the Unison codebase merge driver.
# Git does not let a repository configure these itself, so run:
#
#   tools/git/install.sh
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath tools/git/hooks
git config merge.unison.name "UCM codebase merge"
git config merge.unison.driver "tools/git/merge-codebase.sh %A %B"
echo "Installed: pre-commit hook (tools/git/hooks) and merge=unison driver (.gitattributes)."
