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
    # Reject a shared X socket or prefix, even when an Xvfb process is present.
    [ ! -L /tmp/.X11-unix ] && [ ! -L /tmp/.X11-unix/X96 ] || fail 'Unexpected display symlink.'
    awk '$5 == "/tmp" && !/ - tmpfs / {exit 1}
         $5 ~ /^\/tmp\/(\.X11-unix|prefix)(\/|$)/ {exit 1}
         END {if (!NR) exit 1}' /proc/self/mountinfo ||
        fail 'Unexpected mount under the display or test prefix.'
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
[ "$#" -ge 1 ] && [ "$#" -le 3 ] || fail 'Usage: sh drive.sh NEW_NAME [--wine-desktop] [--switch|--cover]'
out=$1
shift
mode='' suite=''
for flag in "$@"; do
    case "$flag" in
        --wine-desktop) [ -z "$mode" ] || fail 'Repeated desktop flag.'; mode=$flag ;;
        --switch|--cover) [ -z "$suite" ] || fail 'Choose only one suite.'; suite=${flag#--} ;;
        *) fail 'Unknown option.' ;;
    esac
done
case "$out" in ''|*[!a-zA-Z0-9_-]*) fail 'Use a fresh alphanumeric result directory name.';; esac
[ ! -e "$out" ] && [ ! -L "$out" ] && [ ! -e "$out.log" ] && [ ! -L "$out.log" ] || fail 'Use a new report name.'
command -v wine >/dev/null || fail 'wine not found.'
command -v xdotool >/dev/null || fail 'xdotool not found.'
[ -f Snug.HotkeysProbe.exe ] && [ ! -L Snug.HotkeysProbe.exe ] || fail 'Snug.HotkeysProbe.exe not in lab.'
[ "$(xdotool getdisplaygeometry)" = '1440 900' ] || fail 'Expected 1440x900 Xvfb.'

if [ "$mode" = --wine-desktop ]; then
    set -- explorer "/desktop=SnugHotkeys,1440x900" 'C:\lab\Snug.HotkeysProbe.exe'
else
    set -- ./Snug.HotkeysProbe.exe
fi
set -- "$@" --isolated-vm "C:\\lab\\$out"
[ -z "$suite" ] || set -- "$@" "--$suite"
wine "$@" >"$out.log" 2>&1 &
probe=$!
status() {
    cat "$out.log"
    for name in report.json switch.json cover.json; do
        [ ! -f "$out/$name" ] || cat "$out/$name"
        printf '\n'
    done
}
trap status EXIT
wait_for() {
    count=0
    while [ "$count" -lt 550 ]; do
        state=''
        if [ -f "$out/state.txt" ]; then state=$(tr -d '\r\n' <"$out/state.txt"); fi
        if [ "$state" = "$1" ]; then printf 'READY %s\n' "$state"; return 0; fi
        [ "$state" != 'done' ] || fail "Probe ended before $1."
        # Wine explorer can detach while the test is still running.
        [ -n "$mode" ] || kill -0 "$probe" 2>/dev/null || fail "Probe exited before $1."
        count=$((count + 1))
        sleep 0.1
    done
    fail "Timeout waiting for $1 (last state: $state)."
}

log_focus() {
    printf '%s X11-focus=%s\n' "$1" "$(xdotool getwindowfocus -f 2>/dev/null || printf unknown)" |
        tee -a "$out/focus.txt"
}

set -- fast reverse right escape
[ -z "$suite" ] || set -- fast "$suite"
for test in "$@"; do
    wait_for "focus-$test"
    isolate
    read -r fx fy x1 y1 x2 y2 <"$out/points.txt"
    for n in "$fx" "$fy" "$x1" "$y1" "$x2" "$y2"; do
        case "$n" in ''|*[!0-9]*) fail 'Bad sample position.';; esac
    done
    [ "$fx" -lt "$x1" ] && [ "$fy" -lt "$y1" ] && [ "$x2" -lt 1440 ] && [ "$y2" -lt 900 ] &&
        [ $((x2-x1)) -eq 256 ] && [ $((y2-y1)) -eq 144 ] || fail 'Unexpected sample dimensions.'
    xdotool mousemove "$fx" "$fy" click 1
    : >"$out/go-$test"
    wait_for "ready-$test"
    isolate
    log_focus "sample-$test"
    xdotool key --delay 75 ctrl+alt+s
    wait_for "picker-$test"
    sleep 0.25
    isolate
    log_focus "picker-$test"
    case "$test" in
        fast) xdotool mousemove "$x1" "$y1" mousedown 1 mousemove "$x2" "$y2" mouseup 1 ;;
        switch|cover) xdotool mousemove "$x1" "$y1" mousedown 1 sleep 0.2 mousemove "$x2" "$y2" sleep 0.2 mouseup 1 ;;
        reverse) xdotool mousemove "$x2" "$y2" mousedown 1 sleep 0.25 mousemove "$x1" "$y1" sleep 0.25 mouseup 1 ;;
        escape) xdotool key Escape ;;
        right) xdotool mousemove "$x1" "$y1" click 3 ;;
    esac
done
wait_for 'done'
[ -n "$mode" ] || wait "$probe"
[ "$(cat "$out/result.txt")" = 0 ] && [ -s "$out/report.json" ] && [ -s "$out/fast.png" ] || exit 1
if [ -n "$suite" ]; then
    [ ! -e "$out/replacement.png" ] && grep -Eq '"result"[[:space:]]*:[[:space:]]*"BLOCKED"' "$out/$suite.json" || exit 1
else
    [ -s "$out/reverse.png" ] || exit 1
fi
