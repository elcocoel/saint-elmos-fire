# Security

## Report a vulnerability

Report it privately, through this repository's **Security** tab ("Report a vulnerability"). Please don't open a public issue for it.

Say what an attacker can do, on which platform and version, and the steps to show it. We answer within a week, keep you informed while we fix it, and credit you in the release notes unless you'd rather we didn't.

Supported: the latest release on the [releases page](https://github.com/elcocoel/fire-releases/releases). A fix ships as a new release; every installed Fire updates itself.

## What Fire exposes

- **The engine** listens on 127.0.0.1 only. Its pages and routes check the request's origin; nothing on the network reaches it.
- **The phone door** is the only listener on the local network. It speaks TLS pinned to the machine's key. A phone pairs by scanning a QR code shown on the machine, with a single-use ticket valid for five minutes; every later request carries the device's token, and the user can remove a device on the machine at any time.
- **Agent apps** are reached on the machine, through their own CLIs, local APIs and files, with the permissions the user gave them. Fire asks for an approval wherever the app itself would.
- **Updates** are payloads signed by the maintainers. A shell checks the signature against the public keys it carries before it installs one.
- **No account, no server.** Speech is heard and spoken on the machine. What does leave it is listed below.

## What leaves the machine

- **Downloads**: Python and the engine's own libraries from GitHub, PyPI and PyTorch, when the installed app first starts or an update changes them. Speech models and their libraries from Hugging Face, GitHub, PyPI and PyTorch, when the user chooses or adds a voice, pinned to the hashes in their recipes. An agent app's installer, when the user asks for it.
- **Update checks**: Fire's own on GitHub, the connected apps' on GitHub and npm. The iPhone app asks `api.elementarycomplexity.dev`.
- **Pictures and catalogues**: in a chat, Fire never loads a picture from the web; it shows a link. In a Markdown file the user opens, one loads from its own address. Hermes's catalogue comes from its makers' page (`nousresearch.github.io`) when the user opens Hermes's Capabilities, kept for 20 minutes; its pictures come from GitHub and Hermes's site. Pictures in Codex's Plugins and Nod's Apps load from the web addresses those apps give, when the user opens the page. A project icon from GitHub or a website is only an address Fire saves in Orca; Orca loads it, the website's through Google's favicon service.
- **The agents' own traffic**: a connected app sends what it always sends to its own provider, and what the user says to it goes the same way.
- **The phone, away from home**: nothing, unless the user sets up a relay of their own (`FIRE_PHONE_RELAY`, or its address in `phone/relay-url` in Fire's state folder); Fire has none. The phone then reaches the phone door through it, with the same pairing and tokens. The traffic is TLS from the phone to the computer, pinned to the computer's key. The relay's host can't read it, but sees who connects, when, and how much they send.
- **What the user sends or sets up**: a problem report, shown in full and sent only when they press Send, to `www.elementarycomplexity.com`, which mails it to the maintainers; alerts through their own Telegram bot.

Out of scope: a local process that already runs as the same user (it can do what Fire can), and agent apps' own security.
