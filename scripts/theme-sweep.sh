#!/bin/bash
# Screenshots gjetr under every installed Omarchy theme, for checking how its
# colours follow the theme.
#
#   scripts/theme-sweep.sh [-o outdir] [-f filter] [-d dock-output] [-p panel-output]
#
# For each theme (omarchy-theme-list; -f keeps those whose name matches the
# case-insensitive regex) it runs omarchy-theme-set, waits until gjetr reports
# the theme's accent and green (nytafar.gjetr state), then captures with grim:
# <outdir>/<theme>-sidebar.png, the Dock (its gjetr-dock layer, else the
# output's edge strip from the Config), and <outdir>/<theme>-panel.png, the
# whole surface output. Light or dark is what omarchy-theme-color resolves.
# Writes <outdir>/index.md and, with ImageMagick, contact-light.png and
# contact-dark.png. The theme and wallpaper in effect are restored at the end,
# also on error or Ctrl-C. Default outdir /tmp/gjetr-themes-<date>, dock DP-1,
# panel HDMI-A-2. Never writes the Config.
set -euo pipefail

outdir=""
filter=""
dock_output=DP-1
panel_output=HDMI-A-2
while getopts "o:f:d:p:h" opt; do
  case $opt in
    o) outdir=$OPTARG ;;
    f) filter=$OPTARG ;;
    d) dock_output=$OPTARG ;;
    p) panel_output=$OPTARG ;;
    *) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
  esac
done
[[ -n $outdir ]] || outdir=/tmp/gjetr-themes-$(date +%Y%m%d-%H%M%S)

export OMARCHY_PATH=${OMARCHY_PATH:-/usr/share/omarchy}
state_dir=$HOME/.local/state/omarchy/current
config=${XDG_CONFIG_HOME:-$HOME/.config}/gjetr/gjetr.toml
for tool in grim hyprctl jq qs omarchy-theme-list omarchy-theme-set omarchy-theme-color; do
  command -v "$tool" >/dev/null || { echo "$tool not found" >&2; exit 1; }
done

slug() { sed -E 's/<[^>]+>//g' <<<"$1" | tr '[:upper:]' '[:lower:]' | tr ' ' '-'; }
gjetr_state() { timeout 3 qs ipc -n -p "$OMARCHY_PATH/shell" call nytafar.gjetr state 2>/dev/null; }
theme_colors() {
  local dir=$HOME/.config/omarchy/themes/$1
  [[ -f $dir/colors.toml ]] || dir=$OMARCHY_PATH/themes/$1
  echo "$dir/colors.toml"
}

original_theme=$(cat "$state_dir/theme.name" 2>/dev/null || true)
original_background=$(readlink "$state_dir/background" 2>/dev/null || true)
[[ -n $original_theme ]] || { echo "no current theme in $state_dir/theme.name" >&2; exit 1; }
gjetr_state >/dev/null || { echo "gjetr is not answering on nytafar.gjetr (is the shell running?)" >&2; exit 1; }

restored=0
restore() {
  (( restored )) && return 0
  restored=1
  trap '' INT TERM
  echo "restoring theme $original_theme" >&2
  omarchy-theme-set "$original_theme" >/dev/null 2>&1 || echo "failed to restore theme $original_theme" >&2
  if [[ -n $original_background && -f $original_background \
        && $(readlink "$state_dir/background" 2>/dev/null) != "$original_background" ]]; then
    omarchy-theme-bg-set "$original_background" >/dev/null 2>&1 || echo "failed to restore background $original_background" >&2
  fi
}
trap restore EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mapfile -t themes < <(omarchy-theme-list | while IFS= read -r name; do slug "$name"; done)
if [[ -n $filter ]]; then
  mapfile -t themes < <(printf '%s\n' "${themes[@]}" | grep -iE -- "$filter" || true)
fi
(( ${#themes[@]} > 0 )) || { echo "no theme matches '$filter'" >&2; exit 1; }
mkdir -p "$outdir"

# The Dock's rectangle in the compositor's logical space, "x,y wxh" for grim.
dock_geometry() {
  local geo
  geo=$(hyprctl layers -j | jq -r --arg m "$dock_output" '
    .[$m].levels // {} | [.[][] | select(.namespace == "gjetr-dock")] | first
    | if . then "\(.x),\(.y) \(.w)x\(.h)" else empty end')
  if [[ -n $geo ]]; then echo "$geo"; return; fi
  # The Dock is hidden or unmapped: its strip from the Config and the monitor.
  local edge size
  edge=$(awk -v m="$dock_output" '
    /^\[\[display\]\]/ { inside = 0 } $1 == "name" && $3 == "\"" m "\"" { inside = 1 }
    inside && $1 == "edge" { gsub(/"/, "", $3); print $3 }' "$config" 2>/dev/null)
  size=$(awk -v m="$dock_output" '
    /^\[\[display\]\]/ { inside = 0 } $1 == "name" && $3 == "\"" m "\"" { inside = 1 }
    inside && $1 == "size" { print $3 }' "$config" 2>/dev/null)
  hyprctl monitors -j | jq -r --arg m "$dock_output" --arg edge "${edge:-left}" --argjson size "${size:-360}" '
    .[] | select(.name == $m)
    | (if (.transform % 2) == 1 then [.height, .width] else [.width, .height] end) as [$w, $h]
    | ($w / .scale | floor) as $lw | ($h / .scale | floor) as $lh
    | if $edge == "right" then "\(.x + $lw - $size),\(.y) \($size)x\($lh)"
      elif $edge == "top" then "\(.x),\(.y) \($lw)x\($size)"
      elif $edge == "bottom" then "\(.x),\(.y + $lh - $size) \($lw)x\($size)"
      else "\(.x),\(.y) \($size)x\($lh)" end'
}

# Polls until gjetr's theme state carries this theme's accent and green, then
# lets the wallpaper transition (420 ms) and repaint settle.
wait_for_theme() {
  local theme=$1 colors accent green state deadline
  colors=$(theme_colors "$theme")
  accent=$(omarchy-theme-color --file "$colors" --raw | awk -F'\t' '$1 == "accent" { print tolower($2) }')
  green=$(omarchy-theme-color --file "$colors" --raw | awk -F'\t' '$1 == "green" { print tolower($2) }')
  deadline=$((SECONDS + 15))
  while (( SECONDS < deadline )); do
    if [[ $(cat "$state_dir/theme.name" 2>/dev/null) == "$theme" ]]; then
      state=$(gjetr_state | jq -r '.theme | "\(.palette[0] // "" | ascii_downcase) \(.success | ascii_downcase)"' 2>/dev/null || true)
      if [[ $state == "${accent:-${state%% *}} ${green:-${state##* }}" ]]; then
        sleep 1
        return 0
      fi
    fi
    sleep 0.25
  done
  return 1
}

declare -A mode_of=()
failed=()
notes=()
for theme in "${themes[@]}"; do
  mode=$(omarchy-theme-color --file "$(theme_colors "$theme")" mode 2>/dev/null || echo dark)
  printf '%-18s %-5s ' "$theme" "$mode"
  if ! omarchy-theme-set "$theme" >/dev/null 2>&1; then
    echo "omarchy-theme-set failed"; failed+=("$theme: omarchy-theme-set failed"); continue
  fi
  note=""
  wait_for_theme "$theme" || note="gjetr did not report the theme colours within 15 s"
  geo=$(dock_geometry)
  if [[ -z $geo ]] || ! grim -g "$geo" "$outdir/$theme-sidebar.png"; then
    echo "sidebar capture failed"; failed+=("$theme: sidebar capture failed ($dock_output ${geo:-no geometry})"); continue
  fi
  if ! grim -o "$panel_output" "$outdir/$theme-panel.png"; then
    echo "panel capture failed"; failed+=("$theme: panel capture failed ($panel_output)"); continue
  fi
  mode_of[$theme]=$mode
  [[ -n $note ]] && notes+=("$theme: $note")
  echo "ok${note:+ ($note)}"
done

restore

light=() dark=()
for theme in "${themes[@]}"; do
  [[ -n ${mode_of[$theme]:-} ]] || continue
  if [[ ${mode_of[$theme]} == light ]]; then light+=("$theme"); else dark+=("$theme"); fi
done

contact_sheet() {
  local name=$1; shift
  (( $# > 0 )) && command -v montage >/dev/null && command -v magick >/dev/null || return 0
  local tmp theme args=()
  tmp=$(mktemp -d)
  for theme in "$@"; do
    magick "$outdir/$theme-sidebar.png" -resize x600 "$outdir/$theme-panel.png" +append "$tmp/$theme.png"
    args+=(-label "$theme" "$tmp/$theme.png")
  done
  montage "${args[@]}" -tile 2x -geometry '+8+8' -pointsize 22 -background '#808080' "$outdir/contact-$name.png"
  rm -rf "$tmp"
}
contact_sheet light "${light[@]}"
contact_sheet dark "${dark[@]}"

index_group() {
  local group=$1 theme; shift
  echo
  echo "## ${group^} ($#)"
  echo
  [[ -f $outdir/contact-$group.png ]] && { echo "![contact sheet](contact-$group.png)"; echo; }
  for theme in "$@"; do
    echo "- $theme: [sidebar]($theme-sidebar.png), [panel]($theme-panel.png)"
  done
}

{
  echo "# gjetr theme sweep, $(date '+%Y-%m-%d %H:%M')"
  echo
  echo "Dock $dock_output, panel $panel_output. Theme restored to $original_theme."
  echo "Config background: $(grep -E '^\s*(name|background)\s*=' "$config" 2>/dev/null | tr -s ' ' | paste -sd ' ' || echo unknown)"
  index_group light "${light[@]}"
  index_group dark "${dark[@]}"
  if (( ${#failed[@]} + ${#notes[@]} > 0 )); then
    echo
    echo "## Problems"
    echo
    for line in "${failed[@]}" "${notes[@]}"; do echo "- $line"; done
  fi
} >"$outdir/index.md"

echo "${#light[@]} light, ${#dark[@]} dark, ${#failed[@]} failed: $outdir/index.md"
(( ${#failed[@]} == 0 ))
