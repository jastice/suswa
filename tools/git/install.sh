#!/usr/bin/env bash
# One-time setup per clone: the git hooks. Git does not let a repository
# configure these itself, so run:
#
#   tools/git/install.sh
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath tools/git/hooks
# From when the codebase was in git.
git config --remove-section merge.unison 2> /dev/null || true
echo "Installed: pre-commit hook (tools/git/hooks)."
