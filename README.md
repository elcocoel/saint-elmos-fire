# Fire

**You've been talking to your agents. Now they talk back.**

Fire puts all your AI agents side by side in one window, and gives every one of them a voice. You talk, they answer, and the work becomes a conversation. You keep the whole picture in your head, and end the day less burnt out.

[![Fire's window: a coordinator's chat and the four workers it started](.github/fire.jpg)](https://www.elementarycomplexity.com/fire)

## Get Fire

Already use an AI that can run commands on your computer, like Claude Code, Codex or OpenCode? Paste this and it sets up Fire for you:

```
Set up Fire on this computer using https://www.elementarycomplexity.com/fire/install.md
```

Or download Fire and open it: [Mac](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire.dmg) (Apple silicon, macOS 15.4 or later), [Windows](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire-Setup.exe) (x64), Linux: [Ubuntu or Debian](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire.deb) ([ARM](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire-arm64.deb)), [Fedora](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire.rpm) ([ARM](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire-arm64.rpm)), [others](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire.AppImage) ([ARM](https://github.com/elcocoel/fire-releases/releases/latest/download/Fire-arm64.AppImage)).

It's free. There's no account and no tracking, and it runs on the agent apps and plans you already have. The Mac app needs Apple silicon, macOS 15.4 or later. On Windows you'll see a warning, because the installer isn't signed yet.

### On Linux

The AppImage runs as it is. To have Fire in your app list too, with its icon, paste this instead. The menu entry and the icons come out of the AppImage itself. It writes to `~/Applications` and `~/.local/share`, unpacks in a temporary folder that it deletes, and you can run it again:

```sh
[ "$(uname -m)" = aarch64 ] && f=Fire-arm64.AppImage || f=Fire.AppImage
u=https://github.com/elcocoel/fire-releases/releases/latest/download/$f
d=$(mktemp -d) &&
mkdir -p ~/Applications ~/.local/share/applications &&
cd ~/Applications &&
if command -v curl >/dev/null; then curl -fL -o Fire.download "$u"; else wget -O Fire.download "$u"; fi &&
chmod +x Fire.download &&
mv Fire.download Fire.AppImage &&
cd "$d" &&
~/Applications/Fire.AppImage --appimage-extract '*.desktop' >/dev/null &&
~/Applications/Fire.AppImage --appimage-extract 'usr/share/icons/*' >/dev/null &&
cp -r squashfs-root/usr/share/icons ~/.local/share/ &&
sed "s|^Exec=AppRun|Exec=\"$HOME/Applications/Fire.AppImage\"|" squashfs-root/*.desktop > ~/.local/share/applications/com.elementarycomplexity.fire.desktop &&
cd && rm -r "$d" &&
(setsid ~/Applications/Fire.AppImage >/dev/null 2>&1 &)
```

### Remove

In Fire, right-click your app's logo and choose Disconnect. Quit Fire, remove the app and delete its files:

- Mac: `~/Library/Application Support/Fire` and `~/Library/Logs/Fire`
- Windows: `%LOCALAPPDATA%\Fire`
- Linux: `~/.local/share/Fire`, `~/.local/state/Fire` and `~/.cache/Fire`

On Linux, this removes the AppImage, its entry and its icon, once Fire is closed:

```sh
rm -f ~/Applications/Fire.AppImage ~/.local/share/applications/com.elementarycomplexity.fire.desktop ~/.local/share/icons/hicolor/*/apps/fire-desktop.png
```

If you installed the Ubuntu or Debian package: `sudo apt remove fire-desktop`. The Fedora package: `sudo dnf remove fire-desktop`.

The `Fire` folder in your home may hold your agents' work. Look before you delete it.

## What changes

- **You ship at the pace of speech.** Talk freely, push to talk, or dictate. Interrupt a reply by speaking. Rather type? Same conversation.
- **You stop hunting for the right window.** Claude Code, Codex, Cursor, Goose, Hermes, OpenCode, Pi and Orca, all at once, in one place. Each keeps its own sessions, plan and permissions. Upcoming: GitHub Copilot, Gemini CLI, Cline, Kilo, Kiro, Qwen Code, Kimi Code, Grok Build, Auggie and Mistral Vibe.
- **You can leave the desk.** Go make tea. Check on them from your iPhone or iPad on the same Wi-Fi. (The app isn't on the App Store yet; you can [build it yourself](apps/ios/README.md).)
- **Your voice stays home.** Fire hears and speaks on your own computer. The few things that do go online are [listed, one by one](SECURITY.md#what-leaves-the-machine).
- **It becomes yours.** Your voices, themes and layouts are files in a folder on your computer. Change them, or ask an agent to.

## Why it's open

Today, the productivity of AI agents reaches the ones who work in terminals and IDEs, while everyone else gets a chatbot.

Fire is a step toward an open standard for interfaces that use more of you than your eyes and your fingertips: obvious to a beginner, infinite for a power user, and yours to reshape. Voice now, sight next.

The defaults are being written now. Let us write better ones.

- **You make an agent or an app?** [Connect it to Fire](packages/saint-elmo-contract/connect/GUIDE.md). The protocol is open, and the connection kit is MIT, so closed apps can use it too.
- **You want to change Fire?** Start with [CONTRIBUTING.md](CONTRIBUTING.md). If an agent is doing the work, hand it [AGENTS.md](AGENTS.md).
- **Something broke?** [Tell us](https://github.com/elcocoel/saint-elmos-fire/issues).

## Run it from source

On a Mac, with Python 3.12 through [uv](https://docs.astral.sh/uv/), Node 22 and npm:

```sh
./setup.sh            # once
apps/fire/run.sh      # Fire on http://127.0.0.1:8848/
```

[ARCHITECTURE.md](ARCHITECTURE.md) shows how it all fits together, on one page. [AGENTS.md](AGENTS.md) has the checks to run before a change.

## Thanks

To [Orca](https://github.com/stablyai/orca), first and most of all. Fire carries some of its open-source code and has learned a lot from its design. If you like Fire, go and star Orca.

To [Herdr](https://github.com/herdrdev/herdr-app), [Hermes](https://github.com/NousResearch/hermes-agent), [Omarchy](https://github.com/omacom/omarchy) and the [Agent Host Protocol](https://github.com/microsoft/agent-host-protocol) for ideas, to [Kitten](https://huggingface.co/KittenML/kitten-tts-2-mini), [Chatterbox](https://huggingface.co/ResembleAI/chatterbox) and [Parakeet](https://huggingface.co/nvidia/parakeet-unified-en-0.6b) for the voice and the ears, and to [jarvis-v3](https://github.com/mp-web3/jarvis-v3) and [offline-voice-ai](https://github.com/shubhdotai/offline-voice-ai), where the voice loop started.

## License

Fire is [AGPL-3.0](LICENSE): build on it all you like, just keep what you build open too. The Fire name, logo and art [stay Fire's](TRADEMARKS.md). Everyone else's licences are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Made by Elco at [Elementary Complexity](https://www.elementarycomplexity.com).
