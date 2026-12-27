# Opens the new app once the old one has closed (app-update.cjs passes this text to `sh -c`), and the old one again when
# the new one closes before its window is up.
# $1 the old app's process, $2 the program, $3 the file the new app writes when its window is up, $4 a copy of the old
# AppImage, or for a .deb or .rpm the process of update-package.sh, which puts the old package back when it reads
# $3.closed; the rest are the app's arguments.
old=$1 program=$2 opened=$3 previous=$4
shift 4
# The old AppImage's runtime ends when nothing holds its pipe any more, which is one of these: the new app would keep it.
exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-
trap '[ -e "$opened" ] || : >"$opened.closed"; exit 1' HUP INT TERM    # the user signs out: root doesn't wait for a window that won't come
i=0
while kill -0 "$old" 2>/dev/null; do
    i=$((i + 1)); [ "$i" -gt 300 ] && { : >"$opened.closed"; exit 1; }; sleep 0.2
done
"$program" "$@" &
new=$!
# Running: the process is there and isn't a finished one nobody has collected yet.
running() { read -r line 2>/dev/null <"/proc/$1/stat" || return 1; case "${line##*) }" in Z*) return 1 ;; esac; }
# One that shows no window in ten minutes never will.
i=0
while [ ! -e "$opened" ] && running "$new"; do
    i=$((i + 1)); [ "$i" -gt 1200 ] && { kill "$new"; break; }; sleep 0.5
done
# Closed at once can also mean another window of the new app was already opening.
i=0
while [ ! -e "$opened" ] && [ "$i" -lt 30 ]; do i=$((i + 1)); sleep 0.5; done
[ -e "$opened" ] && exit 0
case "$previous" in
    /*) cp -p "$previous" "$program.previous" && mv -f "$program.previous" "$program" || exit 1 ;;
    *) : >"$opened.closed"
       i=0
       while running "$previous" && [ "$i" -lt 1200 ]; do i=$((i + 1)); sleep 0.5; done ;;
esac
exec "$program" "$@"
