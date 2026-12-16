#!/bin/sh
# Fire's .deb and .rpm, once the files are in place (dpkg postinst configure, RPM %post on install and upgrade).
# electron-builder writes in the executable and the install folder; everything else is plain POSIX sh, run as root.
set -e
app='/opt/${sanitizedProductName}'
exe='${executable}'

# The command on PATH, through the alternatives system, as electron-builder's own script does (deb-prerm.sh and
# rpm-postun.sh take it away). dpkg always has update-alternatives; the .rpm requires it.
update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100

# Chromium's setuid sandbox helper, as Google Chrome's own package installs it: Chromium uses the user-namespace
# sandbox where the kernel allows it and this helper where it doesn't (unprivileged user namespaces turned off,
# linux-hardened). Never through a link: chmod would follow it.
sandbox="$app/chrome-sandbox"
if [ -f "$sandbox" ] && [ ! -L "$sandbox" ]; then
    chown root:root "$sandbox"
    chmod 4755 "$sandbox"
fi

# Ubuntu 23.10 and later restrict unprivileged user namespaces through AppArmor: the profile electron-builder writes
# (resources/apparmor-profile, unconfined with userns) lets Fire's sandbox start. Only where AppArmor is on and can read
# it (abi 4.0; Ubuntu 22.04's can't and needs none), and loaded only outside a chroot (an image being built).
profile="$app/resources/apparmor-profile"
if [ -f "$profile" ] && command -v apparmor_parser >/dev/null 2>&1 && command -v apparmor_status >/dev/null 2>&1 \
        && apparmor_status --enabled >/dev/null 2>&1; then
    if apparmor_parser --skip-kernel-load --debug "$profile" >/dev/null 2>&1; then
        cp -f "$profile" "/etc/apparmor.d/$exe"
        if ! { command -v ischroot >/dev/null 2>&1 && ischroot; }; then
            apparmor_parser --replace --write-cache --skip-read-cache "/etc/apparmor.d/$exe" || true
        fi
    fi
fi

exit 0
