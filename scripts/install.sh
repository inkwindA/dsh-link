#!/usr/bin/env sh
# Install DSH Link source into a stable directory, then add it from the DSH UI.
# This script never edits the DSH profile; Plugins -> Add plugin does that.
set -eu

REPO="${DSH_LINK_REPO:-https://github.com/inkwindA/dsh-link.git}"
VERSION="${DSH_LINK_VERSION:-v0.2.0}"
DEST="${DSH_LINK_DIR:-${HOME:?HOME is not set}/.dsh/plugins/dsh-link}"

command -v git >/dev/null 2>&1 || {
  echo "git is required. Install git, or download the tag archive from:" >&2
  echo "  https://github.com/inkwindA/dsh-link/archive/refs/tags/$VERSION.tar.gz" >&2
  exit 1
}

if [ -d "$DEST/.git" ]; then
  echo "Updating $DEST to $VERSION"
  git -C "$DEST" fetch --tags --force origin
  git -C "$DEST" checkout -q "$VERSION"
elif [ -e "$DEST" ]; then
  echo "Destination exists but is not a git checkout: $DEST" >&2
  echo "Move it away, or set DSH_LINK_DIR to another path." >&2
  exit 1
else
  mkdir -p "$(dirname "$DEST")"
  git clone --depth 1 --branch "$VERSION" "$REPO" "$DEST"
fi

cat <<EOF

DSH Link $VERSION is at:
  $DEST

Next:
  1. Open the DSH Web GUI -> Plugins -> Add plugin
  2. Select $DEST
  3. Open Settings -> Remote link to configure role and workspace
  4. Keep this directory: it is linked into the DSH profile

Do not move or delete this directory after installation.
EOF
