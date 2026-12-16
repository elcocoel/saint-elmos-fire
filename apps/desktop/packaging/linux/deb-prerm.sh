#!/bin/sh
# Fire's .deb, before its files go (dpkg prerm), where Debian wants an alternative removed. Only a real removal takes
# the command off PATH: on an upgrade the new package keeps it. dpkg passes the action (remove, upgrade, deconfigure,
# ...). fpm ships this file as it is, so the names are written out: builder.cjs's linux.executableName and the install
# folder /opt/<productName>.
set -e
case "${1-}" in
    remove) ;;
    *) exit 0 ;;
esac
update-alternatives --remove fire-desktop /opt/Fire/fire-desktop || true
exit 0
