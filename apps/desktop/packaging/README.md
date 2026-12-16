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
- A newer shell arrives as a newer package, installed over the old one (`apt install ./fire-desktop_….deb`,
  `dnf upgrade ./fire-desktop-….rpm`, a new AUR version).

## The AUR

`aur/PKGBUILD.in` is the template; `aur/render.mjs` fills in the shell's version, the release tag and the two .deb
files' sha256 from package-desktop.sh's `provenance.json`, and writes `PKGBUILD` and `.SRCINFO`. To publish, with the
maintainer's AUR account: `node apps/desktop/packaging/aur/render.mjs --release vX.Y.Z --installers $R/installers --out $R/aur`
after the release is public, copy both files into a clone of `ssh://aur@aur.archlinux.org/fire-desktop-bin.git`, run
`namcap PKGBUILD`, `makepkg -si` and `namcap fire-desktop-bin-*.pkg.tar.zst` on an Arch machine, then commit and push.
