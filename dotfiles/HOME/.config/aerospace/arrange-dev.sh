#!/bin/bash
# Arrange the "dev" workspace: Obsidian or Workflowy on the left (never both
# open at once), every other tiled window
# (Rex, Ghostty, Firefox, Claude, ...) in a vertical accordion on the right.
#
# Run from aerospace.toml: by on-window-detected when one of these apps opens a
# window, and by the service-mode 'd' binding. Flattens the tree, pushes
# the note app to the left edge and one window to the right edge, joins it with its
# left neighbour, then moves the rest right until they enter that container.
# Floating windows (e.g. Firefox popups) are left alone.
#
# Runs are serialised with lockf: several windows open at once at login.

PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
ws=dev

if [ -z "$ARRANGE_DEV_LOCKED" ]; then
  ARRANGE_DEV_LOCKED=1 exec lockf -t 30 "${TMPDIR:-/tmp}/aerospace-arrange-dev.lock" "$0" "$@"
fi

# Let the window that triggered on-window-detected settle into the tree
[ "$1" = --wait ] && sleep 0.5

tiled_ids() {
  aerospace list-windows "$@" --format '%{window-id}|%{window-layout}' | awk -F'|' '$2 != "floating" {print $1}'
}

for app in md.obsidian com.pake.a9b0fd9 com.superlogical.rex com.mitchellh.ghostty org.mozilla.firefox com.anthropic.claudefordesktop; do
  for wid in $(tiled_ids --monitor all --app-bundle-id $app); do
    aerospace move-node-to-workspace --window-id "$wid" $ws
  done
done

aerospace flatten-workspace-tree --workspace $ws
# The note app pinned to the left: Obsidian (md.obsidian) or Workflowy (com.pake.a9b0fd9)
obs=$( { tiled_ids --workspace $ws --app-bundle-id md.obsidian; tiled_ids --workspace $ws --app-bundle-id com.pake.a9b0fd9; } | head -n1)
others=$(tiled_ids --workspace $ws | grep -vx "${obs:-none}")
first=$(echo "$others" | head -n1)
rest=$(echo "$others" | sed 1d)
[ -n "$first" ] || exit 0

aerospace layout --window-id "$first" tiles horizontal
if [ -n "$obs" ]; then
  for _ in $(seq 20); do aerospace move --window-id "$obs" --boundaries-action fail left || break; done
fi
[ -n "$rest" ] || exit 0

for _ in $(seq 20); do aerospace move --window-id "$first" --boundaries-action fail right || break; done
aerospace join-with --window-id "$first" left

parent_layout() {
  aerospace list-windows --workspace $ws --format '%{window-id}|%{window-parent-container-layout}' | awk -F'|' -v w="$1" '$1 == w {print $2}'
}
for wid in $rest; do
  for _ in $(seq 20); do
    [ "$(parent_layout "$wid")" = h_tiles ] || break
    aerospace move --window-id "$wid" --boundaries-action fail right || break
  done
done

aerospace layout --window-id "$first" accordion vertical
aerospace balance-sizes --workspace $ws
