#!/bin/sh
# Run only inside the dedicated --network none Docker lab. No host display.
set -eu
fail() { printf 'STOP: %s\n' "$*" >&2; exit 64; }
isolate() {
    [ -f /.dockerenv ] && [ -S /tmp/.X11-unix/X96 ] &&
        [ "${DISPLAY:-}" = ':96' ] && [ "${WINEPREFIX:-}" = '/tmp/prefix' ] &&
        [ "${SNUG_DESKTOP_PROBE:-}" = DISPOSABLE-OFFLINE-VM ] &&
        [ "${SNUG_XVFB_PROBE:-}" = ISOLATED-WINE-NETWORK-NONE ] &&
        [ "$(pwd -P)" = /tmp/prefix/drive_c/lab ] || fail 'Unexpected guest, working directory, Wine prefix or display.'
    # Docker --init injects this exact read-only file, even with no user mounts.
    awk '$5=="/usr/sbin/docker-init" && $6~/(^|,)ro(,|$)/ && $6!~/(^|,)rw(,|$)/ {next}
         $5!="/" && $5!~/^\/(proc|sys|dev)(\/|$)/ && $5!~/^\/etc\/(resolv\.conf|hosts|hostname)$/ {exit 1}' \
        /proc/self/mountinfo || fail 'Unexpected mount in the disposable container.'
    found=0
    for comm in /proc/[0-9]*/comm; do
        if [ "$(cat "$comm" 2>/dev/null || :)" = Xvfb ] &&
            tr '\000' '\n' <"${comm%/*}/cmdline" | grep -Fxq ':96'; then found=1; break; fi
    done
    [ "$found" = 1 ] || fail 'Xvfb :96 is missing.'
    [ -d /sys/class/net/lo ] || fail 'No loopback interface.'
    for device in /sys/class/net/*; do
        [ -d "$device" ] || continue
        [ "${device##*/}" = lo ] || [ "$(cat "$device/operstate")" = down ] ||
            fail 'Every non-loopback adapter must be down.'
    done
    awk 'NR == 1 && $1 != "Iface" {exit 1} NR > 1 && $1 != "lo" {exit 1} END {if (!NR) exit 1}' /proc/net/route ||
        fail 'Unexpected IPv4 routes.'
    awk '$NF != "lo" {exit 1}' /proc/net/ipv6_route || fail 'Unexpected IPv6 routes.'
}

isolate
# Bound the whole driver, including any blocked Wine or X11 call.
if [ "${1:-}" != --bounded ]; then
    command -v timeout >/dev/null || fail 'GNU timeout not found.'
    exec timeout -k 5s 240s sh "$0" --bounded "$@"
fi
[ "$(cat /proc/"$PPID"/comm)" = timeout ] || fail 'Missing timeout supervisor.'
shift
[ "$#" = 1 ] || fail 'Usage: sh drive.sh NEW_NAME'
out=$1
case "$out" in ''|*[!a-zA-Z0-9_-]*) fail 'Use a new alphanumeric lab name.' ;; esac
[ "${#out}" -le 60 ] && [ ! -e "$out" ] && [ ! -L "$out" ] || fail 'Use a fresh output directory.'
[ -f Snug.SelectionHotkey.exe ] && [ ! -L Snug.SelectionHotkey.exe ] || fail 'Missing Snug.SelectionHotkey.exe.'
command -v wine >/dev/null || fail 'Wine missing.'
command -v xdotool >/dev/null || fail 'xdotool missing.'
[ "$(xdotool getdisplaygeometry)" = '1440 900' ] || fail 'Expected a 1440x900 Xvfb.'
mkdir "$out"
wait_for() {
    n=0
    while [ "$n" -lt 300 ]; do
        state=''
        if [ -s "$dir/state.txt" ]; then state=$(tr -d '\r\n' <"$dir/state.txt"); fi
        if [ "$state" = "$1" ]; then return 0; fi
        if [ "$state" = 'done' ]; then return 1; fi
        kill -0 "$probe" 2>/dev/null || return 1
        n=$((n + 1))
        sleep 0.1
    done
    return 1
}
focus_sample() {
    isolate
    name="Snug Selection Fixture $case_name"
    n=0
    target=''
    while [ "$n" -lt 60 ]; do
        target=$(xdotool search --onlyvisible --name "^$name$" 2>/dev/null || :)
        if [ -n "$target" ]; then break; fi
        n=$((n + 1))
        sleep 0.1
    done
    case "$target" in ''|*[!0-9]*) fail 'Expected a unique visible synthetic X11 window.' ;; esac
    [ "$(xdotool getwindowname "$target")" = "$name" ] || fail 'Synthetic title mismatch.'
    if [ "$(xdotool getactivewindow)" != "$target" ]; then
        xdotool windowactivate --sync "$target"
    fi
    : >"$dir/go"
}
send_selection() {
    isolate
    focused=$(xdotool getwindowfocus -f)
    active=$(xdotool getactivewindow)
    printf 'target=%s focus=%s active=%s\n' "$target" "$focused" "$active" | tee "$dir/focus.txt"
    if [ "$active" != "$target" ] || [ "$(xdotool getwindowname "$target")" != "$name" ] ||
        { [ "$focused" != "$target" ] && [ "$(xdotool getwindowfocus)" != "$target" ]; }; then
        fail 'Refused input: X11 focus is not the synthetic sample.'
    fi
    # XTEST goes to this verified foreground on the container-only display.
    # --window would use XSendEvent, bypassing the normal global-hotkey route.
    xdotool key --delay 75 ctrl+alt+d
}
failed=0
printf '{"checks":[' >"$out/pending.json"
comma=''
for case_name in text-selected text-empty rich-selected rich-empty password; do
    isolate
    dir="$out/$case_name"
    wine ./Snug.SelectionHotkey.exe --isolated-vm "$out" "$case_name" >"$dir.log" 2>&1 &
    probe=$!
    if wait_for focus; then
        focus_sample
        if wait_for ready; then send_selection; fi
    fi
    rc=0
    wait "$probe" || rc=$?
    cat "$dir.log"
    [ -s "$dir/report.json" ] || fail "Missing report for $case_name ($rc)."
    if [ "$rc" != 0 ] || ! grep -q '"passed":true' "$dir/report.json"; then failed=$((failed + 1)); fi
    printf '%s' "$comma" >>"$out/pending.json"
    cat "$dir/report.json" >>"$out/pending.json"
    comma=','
done
printf '],"complete":true,"failed":%s}\n' "$failed" >>"$out/pending.json"
mv "$out/pending.json" "$out/report.json"
cat "$out/report.json"
[ "$failed" = 0 ] || exit 1
