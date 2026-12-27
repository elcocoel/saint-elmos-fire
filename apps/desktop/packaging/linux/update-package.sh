#!/bin/sh
# Installs a newer Fire package over this one, as root (pkexec, from app-update.cjs), and leaves a Fire that works.
# usage: update-package.sh deb|rpm <file> <sha256> <version> <opened>
# The file is copied to a folder only root can write, and checked there: what is checked is what gets installed.
# It runs once, after the user gave the password. Once the package is in, it says "installed" and waits, for minutes at
# most, for <opened>, the file the new Fire writes when its window is up. <opened>.closed (reopen.sh, or the old Fire)
# says there will be none, and so does the end of the wait: then the old version goes back in through the package manager
# as well, under the same password, and what the system lists is what is there. Then it ends: nothing of it stays running
# as root. Both files are the user's; only whether they are there counts, and all they can bring back is the version that
# was here a moment ago.
# Exit: 0 the new Fire is in; 1 it isn't, the old Fire is as it was; 2 bad call or not the announced file. pkexec itself
# answers 126 (the user closed its window) and 127 (refused, or nothing can ask for the password).
set -u
umask 022
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
trap '' HUP INT TERM    # closing Fire or signing out halfway doesn't stop it
exec 3>&1 1>&2          # 3: the one word for Fire; the package manager's own go to the log Fire gave as stderr
                        # what this script says itself starts with "App update: " there (app-update.cjs heard)
[ $# -eq 5 ] || exit 2
kind=$1 file=$2 sha=$3 version=$4 opened=$5
app=/opt/Fire before=/opt/.Fire-before
case "$kind" in deb|rpm) ;; *) exit 2 ;; esac
case "$version" in ''|*[!0-9.]*) exit 2 ;; esac
case "$opened" in /*) ;; *) exit 2 ;; esac

# Everything the update needs is in here, where only root can write. What a power cut leaves of it goes with the next
# update, and with Fire (deb-postrm.sh, rpm-postun.sh).
work="$before/work" root="$before/root"
rm -rf "$before"
trap 'rm -rf "$before"' EXIT
mkdir -p "$work" "$root" || exit 1
own="$work/fire-desktop.$kind"
cp "$file" "$own" || exit 1
[ "$(sha256sum <"$own" | cut -d' ' -f1)" = "$sha" ] || exit 2

listed() {
    case "$kind" in
        deb) dpkg-query -W -f='${db:Status-Status} ${Version}' fire-desktop 2>/dev/null ;;
        rpm) printf 'installed %s' "$(rpm -q --qf '%{VERSION}' fire-desktop 2>/dev/null)" ;;
    esac
}
# The version the installed app answers with: its program starts and its own files are whole.
answers() {
    ELECTRON_RUN_AS_NODE=1 "$app/fire-desktop" -e \
        'process.stdout.write(require(process.argv[1]).version)' "$app/resources/app.asar/package.json" 2>/dev/null
}
# waiting <seconds> <command>: rpm gives up at once while another one installs. apt waits (DPkg::Lock::Timeout), so here
# rpm does too, as long.
waiting() {
    tries=0 limit=$1; shift
    until said=$(LC_ALL=C "$@" 2>&1); do
        printf '%s\n' "$said"
        case "$said" in *'transaction lock'*) ;; *) return 1 ;; esac
        tries=$((tries + 1)); [ "$tries" -gt "$limit" ] && return 1; sleep 1
    done
    printf '%s\n' "$said"
}
install() {
    case "$kind" in
        # apt-get first: it brings a dependency the new version adds. It refuses an older version, and any package that
        # dpkg was cut off in, which dpkg itself puts right.
        deb) apt-get install -y --reinstall -o DPkg::Lock::Timeout=120 "$own" ||
             { dpkg --configure -a; dpkg -i --refuse-downgrade "$own" || apt-get -f install -y; } ;;
        # rpm needs no network; dnf or zypper only for a dependency it misses. rpm refuses an older version. It carries no
        # signature of rpm's own kind, which Fedora 43 and later ask for: Fire's signature named this file's hash, checked above.
        rpm) waiting 120 rpm -U --replacepkgs --nosignature "$own" || if command -v dnf >/dev/null; then dnf install -y "$own"
             else zypper --non-interactive install --allow-unsigned-rpm "$own"; fi ;;
    esac
}
good() { [ "$(listed)" = "installed $version" ] && [ "$(answers)" = "$version" ]; }

# The way back, made before anything changes and without the internet: every file the installed package has, and what the
# package manager knows about it.
kept="$root$app"
# rpm's own records as rpmdb writes them, one after the other: only fire-desktop's (tag 1000 is a package's name).
own_record='
const all = require("fs").readFileSync(0);
for (let at = 0; at < all.length;) {
  if (all.readUInt32BE(at) !== 0x8eade801) throw Error("not an rpm record");
  const tags = all.readUInt32BE(at + 8), words = at + 16 + 16 * tags, end = words + all.readUInt32BE(at + 12);
  for (let tag = at + 16; tag < words; tag += 16) if (all.readUInt32BE(tag) === 1000) {
    const name = words + all.readUInt32BE(tag + 8);
    if (all.toString("latin1", name, all.indexOf(0, name)) === "fire-desktop") process.stdout.write(all.subarray(at, end));
  }
  at = end;
}'
all_records() { rpmdb --exportdb >"$work/records"; }
keep() {
    # Links, not copies: a package manager writes new files beside the old ones and renames, so these keep the old
    # content. chrome-sandbox is a copy: from a setuid file with another link both managers take the right to run as root.
    mkdir -p "$(dirname "$kept")" || return 1
    cp -al "$app" "$kept" 2>/dev/null || { rm -rf "$kept"; cp -a "$app" "$kept"; } || return 1
    if [ -u "$app/chrome-sandbox" ]; then
        rm -f "$kept/chrome-sandbox" && cp -p "$app/chrome-sandbox" "$kept/chrome-sandbox" || return 1
    fi
    case "$kind" in deb) dpkg-query -L fire-desktop ;; rpm) rpm -ql fire-desktop ;; esac >"$work/files" || return 1
    while read -r f; do    # the menu entry, the icons, the password window's text, the copyright
        case "$f" in "$app"|"$app"/*) continue ;; esac
        [ -f "$f" ] || continue
        mkdir -p "$root$(dirname "$f")" && cp -p "$f" "$root$f" && printf '%s\n' "$f" >>"$work/outside" || return 1
    done <"$work/files"
    case "$kind" in
        # The old package again, by dpkg's own tool, from the installed files and dpkg's own record of them.
        deb) mkdir "$root/DEBIAN" || return 1
             dpkg-query -s fire-desktop | awk '/^[^ ]/ {out = /^(Status|Conffiles|Config-Version):/} !out' >"$root/DEBIAN/control"
             for part in $(dpkg-query --control-list fire-desktop); do
                 dpkg-query --control-show fire-desktop "$part" >"$root/DEBIAN/$part" || return 1
                 case "$part" in pre*|post*) chmod 755 "$root/DEBIAN/$part" ;; esac
             done
             dpkg-deb -Znone -b "$root" "$work/old.deb" ;;
        # An .rpm can't be made from installed files without tools a system rarely has; its record can be kept whole.
        rpm) waiting 240 all_records &&
             ELECTRON_RUN_AS_NODE=1 "$app/fire-desktop" -e "$own_record" <"$work/records" >"$work/old.record" && [ -s "$work/old.record" ] ;;
    esac
}
folder_back() { [ -d "$kept" ] && rm -rf "$app" && mv "$kept" "$app"; }
record_back() { rpmdb --importdb <"$work/old.record"; }
back() {
    case "$kind" in
        deb) as_before || apt-get install -y --reinstall --allow-downgrades -o DPkg::Lock::Timeout=240 "$work/old.deb" ||
                 { dpkg --configure -a; dpkg -i "$work/old.deb"; }
             as_before || folder_back ;;    # whatever stopped the package manager: a Fire that opens comes first
        rpm) as_before && rpm -V --nodeps --noscripts fire-desktop && return
             rpm -q fire-desktop >"$work/now" && rpm -ql fire-desktop >"$work/files"
             folder_back
             while read -r f; do cp -p "$root$f" "$f"; done <"$work/outside"
             while read -r f; do    # what only the new version has, outside its own folder
                 case "$f" in "$app"|"$app"/*) continue ;; esac
                 [ ! -f "$f" ] || [ -e "$root$f" ] || rm -f "$f"
             done <"$work/files"
             grep -qxF "$package" "$work/now" || waiting 240 record_back
             while read -r one; do
                 [ "$one" = "$package" ] || waiting 240 rpm -e --justdb --noscripts --notriggers --nodeps "$one"
             done <"$work/now" ;;
    esac
}
as_before() { [ "$(listed)" = "$was" ] && [ "$(answers)" = "$old" ]; }

old=$(answers) was=$(listed) package=
[ "$kind" = deb ] || package=$(rpm -q fire-desktop)
: >"$work/outside"
keep || { echo 'App update: The old Fire could not be kept, so nothing was changed.'; exit 1; }
install
good || install    # a killed or half-done install is finished by a second one
if good; then
    echo installed >&3
    exec 3>&-
    i=0
    while [ ! -e "$opened" ] && [ ! -e "$opened.closed" ]; do
        i=$((i + 1)); [ "$i" -gt 1500 ] && break; sleep 0.5    # longer than reopen.sh waits for the window
    done
    [ -e "$opened" ] && exit 0
    echo 'App update: The new Fire showed no window: the old one goes back in.'
fi
back
exit 1
