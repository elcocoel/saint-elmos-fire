const path = require('node:path');
const input = process.env.FIRE_PACKAGE_INPUT;
// Linux desktops match a window to its .desktop entry by Electron's app id (Wayland app_id, X11 WM_CLASS), which
// Electron takes from desktopName; without it the id is the slug "fire" and no entry matches. syncDesktopName names
// every package's entry (com.elementarycomplexity.fire.desktop) and its StartupWMClass after the same id. Linux builds
// only: Windows' asar is unchanged.
const linux = process.argv.includes('--linux');
const packaging = path.join(__dirname, 'packaging', 'linux');
// Electron's own libraries, as electron-builder's defaults name them, plus the two it links that those omit (ALSA, GBM;
// libasound2t64 is Debian 13 and Ubuntu 24.04's name), as Orca's packages declare them. Nothing else: uv brings its own
// Python, and the payload's libraries ship inside it. glibc 2.28 is what the newest symbol any binary uses needs (uv's).
// The microphone and the speakers come through libpulse (PipeWire's desktops have it too); Electron loads it by name, so
// nothing else asks for it, and without it there is no microphone. libgomp is the Better voice's: torchaudio links the
// system's, the one library of the payload's or the voices' that doesn't come with them, and without it the voice's
// self-check fails (a fresh Ubuntu 24.04 has none).
const debDepends = ['libc6 (>= 2.28)', 'libgtk-3-0t64 | libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils',
  'libatspi2.0-0t64 | libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libasound2t64 | libasound2',
  'libpulse0', 'libgbm1', 'libgomp1'];
// The site's own words (elementarycomplexity.com/fire): its title, its description, and which apps Fire works with. The app
// stores read them from the package before it is installed and from its AppStream file after; they are the same in both.
const synopsis = 'Every agent, all at once, in one place';
const words = "Fire multiplexes the multiplexers, and gives every agent a voice. You've been talking to your agents. Now they talk back. " +
  'Works with Claude Code, Codex, Cursor, OpenCode, Goose, Pi and Hermes, plus Orca, which runs them.';
// Lines under Debian's 80 columns, and one paragraph: the .rpm would show the dot Debian separates two with.
const description = words.match(/.{1,76}(?: |$)/g).map(line => line.trimEnd()).join('\n');
const metainfo = 'com.elementarycomplexity.fire.metainfo.xml';
// Shared libraries need no execute bit (lintian: shared-library-is-executable); Electron's zip has it on its .so files.
async function afterPack({electronPlatformName, appOutDir}) {
  if (electronPlatformName !== 'linux') return;
  const fs = require('node:fs/promises');
  for (const name of await fs.readdir(appOutDir)) if (/\.so(\.\d+)*$/.test(name)) await fs.chmod(path.join(appOutDir, name), 0o644);
}
// The hicolor sizes package.sh makes (one PNG each). Their folders belong to hicolor-icon-theme, and the AppStream file's to
// the system's own package, never to Fire's .rpm.
const iconSizes = [16, 24, 32, 48, 64, 128, 256, 512];
const systemDirs = ['/usr/share/metainfo','/usr/share/icons/hicolor',
  ...iconSizes.flatMap(n => [`/usr/share/icons/hicolor/${n}x${n}`, `/usr/share/icons/hicolor/${n}x${n}/apps`])];
const rpmDepends = ['hicolor-icon-theme', 'gtk3', 'libnotify', 'nss', 'libXScrnSaver', '(libXtst or libXtst6)', 'xdg-utils', 'at-spi2-core',
  '(libuuid or libuuid1)', 'libsecret', 'alsa-lib', '(pulseaudio-libs or libpulse0)', '(mesa-libgbm or libgbm1)',
  '(libgomp or libgomp1)'];
// What the system's password window says for an update (the .deb and .rpm alone: the AppImage needs no password). The
// folders are polkit's, never Fire's .rpm's.
const policyFolder = '/usr/share/polkit-1/actions';
const policy = `${path.join(packaging,'com.elementarycomplexity.fire.update.policy')}=${policyFolder}/com.elementarycomplexity.fire.update.policy`;
// Fire under "Open with" in the file manager. A desktop's own list of defaults keeps the app that opens a type now. For a
// type no list names, the first app that names it exactly becomes its default, and Fire's entry sorts early: so only types
// GNOME's and KDE's lists both name. `text/plain` brings Markdown and code with it, as their wider type, which never makes
// a default; naming text/markdown takes it from the text editor. Video is left out: where the listed player is missing,
// Fire came before the one installed. Not electron-builder's fileAssociations, which also define the types anew.
const mimeTypes = ['text/plain','application/pdf','image/png','image/jpeg','image/gif','image/webp','image/bmp','image/avif',
  'image/svg+xml','audio/mpeg'];
module.exports = {
  appId:'com.elementarycomplexity.fire',productName:'Fire',asar:true,npmRebuild:false,afterPack,
  ...(linux && {extraMetadata:{desktopName:'com.elementarycomplexity.fire.desktop'}}),
  files:['main.cjs','preload.cjs','payload.cjs','said.cjs','app-update.cjs','updating-screen.cjs','desktop-integration.cjs','windows.cjs','menus.cjs','package.json'],
  extraResources:[
    // Each chip's own: one Windows build holds two.
    {from:path.join(input,'${arch}/FirstPayload'),to:'FirstPayload'},
    {from:path.join(input,'${arch}/helpers'),to:'helpers'},
    {from:path.join(input,'broker.pyc'),to:'broker.pyc'},
    {from:path.join(__dirname,'../mac/Resources/fire-splash'),to:'fire-splash'},
    {from:path.join(input,'icon.png'),to:'icon.png'},
    // An app update's two scripts (app-update.cjs): the installer pkexec runs as root, and what opens the new app.
    ...(linux ? ['update-package.sh','reopen.sh'] : []).map(name => ({from:path.join(packaging,name),to:name})),
    ...(linux ? ['tray.png','tray@2x.png'] : []).map(name => ({from:path.join(input,name),to:name})),
    {from:path.join(__dirname,'../../THIRD-PARTY-NOTICES.md'),to:'THIRD-PARTY-NOTICES.md'},
  ],
  directories:{output:process.env.FIRE_INSTALLER_OUT},
  // Windows' windows draw icon.ico, which holds every size they use (desktop-integration.cjs windowIcon).
  win:{target:'nsis',icon:path.join(input,'icon.ico'),signExecutable:false,executableName:'Fire',
    extraResources:[{from:path.join(input,'icon.ico'),to:'icon.ico'}]},
  // Both chips' apps in one file; the name is the one every installed Fire and link asks for.
  nsis:{oneClick:true,perMachine:false,allowElevation:false,include:path.join(__dirname,'packaging/windows/installer.nsh'),artifactName:'Fire-Setup-x64.${ext}'},
  // One build, three formats: the AppImage runs from anywhere and integrates through the user's own tool (Gear Lever,
  // AppImageLauncher); the .deb and .rpm install to /opt/Fire with the menu entry and hicolor icons, and leave with the
  // package manager. Payload updates stay in the user's data folder either way. `icons` holds one PNG per hicolor size.
  linux:{target:['AppImage','deb','rpm'],category:'Utility',syncDesktopName:true,executableName:'fire-desktop',
    icon:path.join(input,'icons'),artifactName:'Fire-linux-${arch}.${ext}',
    maintainer:'Elco <fire@dearsaintelmo.com>',vendor:'Elco',
    synopsis,description,mimeTypes,
    desktop:{entry:{Comment:synopsis,GenericName:'Voice assistant',Keywords:'voice;agent;agents;AI;speech;assistant;'}}},
  // A package's file names follow its own system's convention: fire-desktop_0.2.1_amd64.deb, fire-desktop-0.2.1-1.x86_64.rpm
  // (name, version, release 1, arch). Each system removes the alternative where its own guidelines say: Debian in prerm,
  // Fedora in %postun.
  deb:{packageName:'fire-desktop',packageCategory:'utils',artifactName:'${name}_${version}_${arch}.${ext}',depends:debDepends,recommends:[],
    afterInstall:path.join(packaging,'after-install.sh'),afterRemove:path.join(packaging,'deb-postrm.sh'),
    // electron-builder indents the extended description by one space more than Debian's format allows: given again,
    // fpm's own layout wins. The changelog is package.sh's (fpm's has no distribution); prerm takes the command off
    // PATH (deb-prerm.sh); the copyright file and lintian's overrides are Debian's own places for them.
    fpm:['--description',synopsis + '\n' + description,'--deb-changelog',path.join(input,'changelog'),
      '--before-remove',path.join(packaging,'deb-prerm.sh'),
      `${path.join(packaging,metainfo)}=/usr/share/metainfo/${metainfo}`,
      `${path.join(packaging,'copyright')}=/usr/share/doc/fire-desktop/copyright`,
      `${path.join(packaging,'lintian-overrides')}=/usr/share/lintian/overrides/fire-desktop`,policy]},
  rpm:{packageName:'fire-desktop',artifactName:'${name}-${version}-1.${arch}.${ext}',depends:rpmDepends,
    afterInstall:path.join(packaging,'after-install.sh'),afterRemove:path.join(packaging,'rpm-postun.sh'),
    // The scriptlets run update-alternatives, so RPM installs it first (Fedora's alternatives, openSUSE's own).
    // Electron's prebuilt ELFs share build-ids with every app on the same Electron, so rpmbuild's /usr/lib/.build-id
    // links would conflict with theirs on install (Orca's rpm does the same). The sandbox helper's setuid mode is the
    // package's own, so `rpm -V` stays clean. The package owns its folders too, so an erase leaves no empty /opt/Fire.
    // The header's Build Host is "fire": rpmbuild would write the build computer's own name, which can hold a person's.
    fpm:['--rpm-tag','Requires(post): /usr/sbin/update-alternatives','--rpm-tag','Requires(postun): /usr/sbin/update-alternatives',
      '--rpm-rpmbuild-define=_build_id_links none','--rpm-rpmbuild-define=_buildhost fire','--rpm-auto-add-directories',
      ...['/usr/share/polkit-1',policyFolder,...systemDirs].flatMap(dir => ['--rpm-auto-add-exclude-directories', dir]),'--rpm-attr=4755,root,root:/opt/Fire/chrome-sandbox',
      `${path.join(packaging,metainfo)}=/usr/share/metainfo/${metainfo}`,policy]},
};
