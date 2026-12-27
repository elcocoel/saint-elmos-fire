#!/bin/sh
# Fire's .deb, once its files are gone (dpkg postrm). Only a real removal undoes the rest of what after-install.sh did.
# dpkg passes the action (remove, purge, upgrade, ...); deb-prerm.sh has already taken the command off PATH.
set -e
case "${1-}" in
    remove|purge) ;;
    *) exit 0 ;;
esac
exe='${executable}'

# What an update cut off by a power cut left beside /opt/Fire (update-package.sh).
rm -rf /opt/.Fire-before

# The AppArmor profile after-install.sh installed.
profile="/etc/apparmor.d/$exe"
if [ -f "$profile" ]; then
    if command -v apparmor_parser >/dev/null 2>&1 && ! { command -v ischroot >/dev/null 2>&1 && ischroot; }; then
        apparmor_parser --remove "$profile" >/dev/null 2>&1 || true
    fi
    rm -f "$profile"
fi

# The user's own data (payloads, settings and logs in the user's XDG data, state and cache folders) stays.
exit 0
