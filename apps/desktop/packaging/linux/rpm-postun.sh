#!/bin/sh
# Fire's .rpm, once its files are gone (%postun). Only an erase undoes what after-install.sh did: on an upgrade RPM runs
# the old package's %postun after the new one's %post, so cleaning up then would undo the new install. The argument is
# how many copies of the package stay installed: 0 on erase. Fedora's guidelines remove an alternative here.
set -e
[ "${1-}" = 0 ] || exit 0
exe='${executable}'

# What an update cut off by a power cut left beside /opt/Fire (update-package.sh).
rm -rf /opt/.Fire-before

update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}' || true

# The AppArmor profile after-install.sh installed (openSUSE runs AppArmor).
profile="/etc/apparmor.d/$exe"
if [ -f "$profile" ]; then
    if command -v apparmor_parser >/dev/null 2>&1; then
        apparmor_parser --remove "$profile" >/dev/null 2>&1 || true
    fi
    rm -f "$profile"
fi

# The user's own data (payloads, settings and logs in the user's XDG data, state and cache folders) stays.
exit 0
