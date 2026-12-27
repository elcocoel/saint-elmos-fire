# Linux packages

Fire's Linux shell ships three ways from one build (`tools/release/package-desktop.sh`, electron-builder's `deb`, `rpm`
and `AppImage` targets in `../builder.cjs`), for x86_64 and arm64:

| File | For | Installs | Leaves |
|---|---|---|---|
| `fire-desktop_<version>_<amd64\|arm64>.deb` | Debian, Ubuntu, Kali, Mint | `/opt/Fire`, `/usr/bin/fire-desktop`, the menu entry `com.elementarycomplexity.fire.desktop`, hicolor icons | `apt remove fire-desktop` |
| `fire-desktop-<version>-1.<x86_64\|aarch64>.rpm` | Fedora, openSUSE, RHEL | the same | `dnf remove fire-desktop` |
| `Fire-linux-<x86_64\|arm64>.AppImage` | any distribution, no install | nothing; Gear Lever or AppImageLauncher add it to the menu | delete the file |
| AUR `fire-desktop-bin` | Arch, Omarchy, Manjaro | the .deb's files, as an Arch package | `pacman -R fire-desktop-bin` |

- `linux/after-install.sh` (postinst, %post) puts the command on PATH through `update-alternatives`, makes Chromium's
  sandbox helper setuid root and installs the AppArmor profile Ubuntu 23.10 and later need. `linux/deb-prerm.sh`,
  `linux/deb-postrm.sh` and `linux/rpm-postun.sh` undo that only on a real removal, never on an upgrade, each where its
  system's guidelines put it.
- The AppImage installs no profile and needs none to open: where the system refuses Chromium's sandbox (Ubuntu 23.10 and
  later, seen on 24.04), its own start script sees that and starts Fire with `--no-sandbox`. The .deb keeps the sandbox.
- `linux/copyright` is the .deb's `/usr/share/doc/fire-desktop/copyright`; `linux/lintian-overrides` lists, with
  reasons, what lintian reports that is the nature of an Electron app in /opt.
- The shell never writes next to itself: payloads, settings and logs live in the user's XDG folders
  (`~/.local/share/Fire`, `~/.local/state/Fire/logs`, `~/.cache/Fire`), and stay when the package is removed.
- A newer shell replaces this one through the page's update link (`../app-update.cjs`). The AppImage swaps its own file.
  For the .deb and .rpm the system asks for the password (`pkexec`; closing that window changes nothing), and `linux/update-package.sh` installs the new package as
  root and waits for the new Fire's window, for minutes at most. If the install fails or no window comes, it puts the old version back under the same
  password, in the package manager as well, and ends. `linux/reopen.sh` opens the new app once the old one has closed, and the old one again when it has to.
  Until a Fire's window is up, the old app shows the updating screen in a window of its own, as on Windows. The AUR's package is pacman's: Fire never touches it, and the link opens the download page.
- The way back needs no download and no kept package: before the install, `update-package.sh` keeps what is installed. A .deb is made
  again from the installed files and dpkg's own record of them (`dpkg-deb`), and apt installs it when it is needed. An .rpm can't be made
  that way with what a system has, so its files are kept and rpm's own record of the package is given back with `rpmdb --importdb`; afterwards
  `rpm -V`, `dnf check`, the next update and removing Fire work as before.
- `linux/com.elementarycomplexity.fire.update.policy` is what that password window says: "Fire needs your password to
  install its update.", with Fire's icon where the system shows one. The .deb and .rpm install it as
  `/usr/share/polkit-1/actions/com.elementarycomplexity.fire.update.policy`; it is the package's file, so removing Fire
  removes it. It loosens nothing: an administrator's password every time, never kept (`auth_admin`), for
  `/opt/Fire/resources/update-package.sh` alone. The window comes from the installed Fire, so an update shows these words
  once the version that carries the file is installed.
- What an update writes, and when. Before the press: only the checked download, in Fire's own data folder
  (`~/.local/share/Fire/app-update`). After it, the AppImage: its own file, by one rename in its own folder. After it and the
  password, the .deb and .rpm: what the package manager installs, and, only while that runs, `/opt/.Fire-before`
  (what a power cut leaves of it goes with the next update, or with Fire). No package source, no service and nothing running as root is left behind.
- By hand it works as before: `apt install ./fire-desktop_….deb`, `dnf upgrade ./fire-desktop-….rpm`, a new AUR version.

## The AUR

`aur/PKGBUILD.in` is the template; `aur/render.mjs` fills in the shell's version, the release tag and the two .deb
files' sha256 from package-desktop.sh's `provenance.json`, and writes `PKGBUILD` and `.SRCINFO`. To publish, with the
maintainer's AUR account: `node apps/desktop/packaging/aur/render.mjs --release vX.Y.Z --installers $R/installers --out $R/aur`
after the release is public, copy both files into a clone of `ssh://aur@aur.archlinux.org/fire-desktop-bin.git`, run
`namcap PKGBUILD`, `makepkg -si` and `namcap fire-desktop-bin-*.pkg.tar.zst` on an Arch machine, then commit and push.
