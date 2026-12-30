---
name: fire-tunnel
description: Help your user build their own tunnel, so Fire on their phone works away from home ("I want a tunnel", "make Fire work when I'm out"). With Cloudflare, Tailscale, their own server or anything else they like.
---

# Build your user's own tunnel

Fire on a paired phone reaches this computer over the home Wi-Fi. A tunnel gives it a public address, so it also works from anywhere else. This is a conversation: ask, do one step, say what happened, then the next.

## Start here

1. **Say what will happen**, in two sentences: you'll set up a public address that leads only to Fire on this computer, and restart Fire once. The tunnel is theirs, in their own account, at whatever that company charges.
2. **Ask what they want to use, or already have.** Name the choices evenly: Cloudflare (needs a domain of theirs), Tailscale (no domain), a server of their own, or something else. Then wait for the answer.

Until they've answered, change nothing. After that:

- **Look before you add.** See what is installed, configured and running. Add to it. Never overwrite a tunnel's configuration, and never stop, restart or replace a tunnel that is running. Copy a file before you change it.
- **Ask before you install anything, and again before the address goes public.**
- **Your user signs in themselves**, in their browser or their own terminal. Never ask for a password, key or token in the chat, and don't print one.
- **Note what you add** (programs, files, routes, DNS names), so you can undo exactly that.

## What any tunnel must do

Carry a WebSocket from `wss://<public name>/v1` to `http://127.0.0.1:8852/v1` on this computer.

- Public HTTPS with a certificate phones already trust. The name must stay the same.
- The path arrives as `/v1`, not stripped or changed. Fire answers nothing else there.
- No login page or browser check in front: the phone can't pass one. No added `Origin` header: Fire refuses it.
- It starts again by itself after this computer restarts.

A service that does this works, named here or not. Read its current documentation first.

**What the company sees:** that a phone connects, when, and how much. Not the contents: the phone and this computer encrypt those between themselves. Only a paired phone gets in.

**What your user must know:** the computer has to be awake, with Fire open.

## Cloudflare

A lasting address needs a [domain on Cloudflare](https://developers.cloudflare.com/tunnel/get-started/); the tunnel itself is [on all plans](https://developers.cloudflare.com/tunnel/). Don't offer a quick tunnel (`trycloudflare.com`): it is [for testing, and its address changes](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

See what is there: `cloudflared --version`, the running processes and services, and the `.cloudflared` folder in their home folder (`/etc/cloudflared` too).

- **No tunnel yet.** Your user [creates one in the dashboard](https://developers.cloudflare.com/tunnel/get-started/), under Networking > Tunnels, and runs the install command it shows in their own terminal, because it holds a token. The one with `service install` starts with the computer, on Mac, Windows and Linux. Then they add a route to it: Published application, a new subdomain, path `v1`, service `http://127.0.0.1:8852`.
- **A tunnel made in the dashboard.** They add that same route. Nothing restarts.
- **A tunnel with a configuration file.** Leave it alone and make a second one beside it, with its own file:

```yaml
# fire-tunnel.yml, in the .cloudflared folder
tunnel: <the new tunnel's id>
credentials-file: <the .json file `create` names>
ingress:
  - hostname: fire.example.com
    path: ^/v1$
    service: http://127.0.0.1:8852
  - service: http_status:404
```

```sh
cloudflared tunnel create fire
cloudflared tunnel --config <that file> ingress validate
cloudflared tunnel --config <that file> route dns fire fire.example.com
cloudflared tunnel --config <that file> run
```

If `create` wants a sign-in, your user runs `cloudflared tunnel login`. Name the file every time, or cloudflared reads the other tunnel's. If `route dns` says the name exists, choose another; never force it. `cloudflared service install` is for one tunnel, so give this one its own start at login: a launch agent on Mac, a systemd user service with lingering on Linux, a scheduled task on Windows. ([Configuration file](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/), [commands](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/tunnel-useful-commands/))

If their domain has Cloudflare Access or a bot check, this name has to be left out of it.

## Tailscale Funnel

[Funnel](https://tailscale.com/kb/1223/funnel) is on all plans, the free one too. Tell your user first: it is a beta, its bandwidth is limited, and the computer's Tailscale name becomes [public](https://tailscale.com/kb/1153/enabling-https). The phone doesn't need Tailscale.

It listens only on 443, 8443 and 10000. Run `tailscale serve status` and `tailscale funnel status`, and take a port neither uses: a command on a used port replaces what is there.

```sh
tailscale funnel --bg --https=8443 http://127.0.0.1:8852
```

- Leave out `--set-path`: it strips the path, and Fire needs `/v1`.
- The first time, it may print a link where your user, or their network's admin, turns Funnel on.
- `--bg` brings it back after a restart. On Windows, Tailscale also needs [Run unattended](https://tailscale.com/kb/1088/run-unattended) to work before anyone signs in.
- On a Mac, Tailscale's own pages [disagree](https://tailscale.com/kb/1065/macos-variants) about the App Store and Standalone apps. Try it. If it refuses, say so and offer another way; don't swap their Tailscale.
- The address is `wss://<the name it prints>:8443/v1`, without `:8443` on port 443. A new name can take ten minutes to work.

## Their own server

The server needs a public name with HTTPS, a web server that passes WebSockets ([Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), [nginx](https://nginx.org/en/docs/http/websocket.html)) for `/v1` only, and a private link from there to this computer's `127.0.0.1:8852`: a VPN they already have, or SSH from here.

```sh
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -R 127.0.0.1:8852:127.0.0.1:8852 <their server>
```

Keep the link up with a service on this computer that starts at login and retries. Check the web server's configuration before reloading it, and ask first: other sites may be on it.

## Give Fire the address

It goes in `state/phone/relay-url` in Fire's data folder, the folder this `connect` folder is in. Usually that is `~/Library/Application Support/Fire` on Mac, `%LOCALAPPDATA%\Fire` on Windows and `~/.local/share/Fire` on Linux. (Fire run from its source keeps `state` in the checkout.) If the file is already there, an address is set: show it and ask before you change it.

**Get it exactly right: Fire treats a wrong value as no address**, and the phone then works only at home. One line: `wss://`, the name, a port if there is one, and `/v1`. No quotes, no slash at the end.

Mac and Linux:

```sh
cd "<Fire's data folder>" && mkdir -p -m 700 state/phone && echo 'wss://fire.example.com/v1' > state/phone/relay-url
```

Windows (PowerShell; `ascii` matters, other encodings can add a mark that makes it a wrong value):

```powershell
cd "<Fire's data folder>"; New-Item -ItemType Directory -Force state\phone | Out-Null
Set-Content -Encoding ascii state\phone\relay-url 'wss://fire.example.com/v1'
```

Read it back. Then ask your user to quit Fire and open it again; you may stop with it, so tell them to come back to this chat and say "check the tunnel".

## Check it

On Windows, write `curl.exe` and `NUL` for `/dev/null`. First here, then through the tunnel:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8852/v1
curl -sS -o /dev/null -w '%{http_code}\n' https://fire.example.com/v1
```

**426 is the good answer**, both times: Fire is there and wants a WebSocket. Then see that a WebSocket gets through. This one prints 101 and ends by itself after five seconds, with a timeout message:

```sh
curl -sS --http1.1 -m 5 -o /dev/null -w '%{http_code}\n' -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==' https://fire.example.com/v1
```

| Answer | What it means |
|---|---|
| Refused, on this computer | Fire isn't listening: not restarted, no phone paired yet, or no address it can use. If **Pair a phone** says "Works only on this Wi-Fi", it is the address: correct the file and restart Fire. |
| 404 | The path or the port is wrong, or another program answers. |
| 502, 503 | The tunnel is up, Fire isn't behind it. |
| 530 | Cloudflare: the tunnel isn't running. |
| 301, 302, 403 | A login page, a redirect or a bot check is in the way. |
| No such name | The name is new: wait a few minutes. |

**No phone paired yet?** Fire listens only once one is, or while **Pair a phone** is open in Fire's Settings. Have your user open that, check, and scan the code: the phone gets the address with it.

**Then the phone.** One paired before learns the address at home, without pairing again: your user opens Fire on it once on the home Wi-Fi, then turns Wi-Fi off and opens it again. It works when their chats are there.

Last, check that the tunnel starts by itself: look at its service, or have your user restart the computer when it suits them.

## Undo it

Take away only what you added, and ask first:

1. Delete `relay-url`, and have your user restart Fire. The phone works at home as before.
2. Close the public address: the route and DNS name in Cloudflare; `tailscale funnel --https=8443 off` (never `reset`: it clears their other ones too); the server's `/v1` entry.
3. Remove the tunnel and its start-up entry, if you made them.
4. Uninstall what you installed for this, if nothing else uses it.

Check that the public address no longer answers 426.
