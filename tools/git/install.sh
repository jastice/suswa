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
# UCM finds the common ancestor itself, so git need not merge several into one first.
git config merge.unison.recursive binary
# Until git packs it, each version of the codebase takes about 40 MB instead of
# less than 1 MB. By default git waits for some 6700 objects, whatever their size.
git config gc.auto 200
echo "Installed: pre-commit hook (tools/git/hooks), merge=unison driver (.gitattributes) and early packing."
