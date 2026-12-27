# Run and use Fire

## Start

```bash
./setup.sh          # once per machine, at the repo root: the Python venv, the npm workspaces, the page's build
apps/fire/run.sh    # Fire on http://127.0.0.1:8848/
```

- The page opens in Chrome, or your default browser without it, once the engine answers. Ctrl-C stops Fire.
- The first time, Fire opens on its setup: your languages, the voices, and the apps to connect. Speech models download once you choose a voice.
- `FIRE_NO_OPEN=1 apps/fire/run.sh` opens no browser. `apps/fire/run.sh --port 8849` uses another port.

## Use

1. **Connect an app** with the **+** on the rail. Orca is listed there too when it is installed.
2. **Pick a chat** in the side panel. What you say or type goes to the focused pane's chat.
   - Drag a tab to the side of a pane to split it. A click on a pane moves the voice and the typing there.
   - The **×** on a tab or a row hides the chat, and it keeps running. **Stop and close** is in its right-click menu.
   - The composer's bottom row has the chat's permissions, its context wheel, its model and its voice.
3. **Choose a mode** beside the orb.
   - **Conversation**: tap the orb and talk. Fire sends when you go quiet. Tap again to mute the microphone.
   - **Push to talk**: hold the orb, or Space when the cursor isn't in a text field. Release to send.
   - **Dictation**: your words land in the composer. Press Enter to send them.
4. **Type and attach** at any time. While the voice is on, replies to typed messages are spoken too. The composer takes files by its attach button, by paste and by drop.
5. **Talk to a working agent.** Your message waits as a card at the end of the chat, and goes when the agent is done. **Steer** sends it into the running turn.
6. **Approve** on the card, or say "yes", "go ahead" or "allow it", or "no" or "reject". A spoken yes allows it once; a lasting permission takes a tap.
7. **Stop the voice or the work.** **Stop audio** ends the spoken reply and leaves the agent working. So does talking over it, except for an agent in a terminal, which is interrupted. **Stop** in the composer ends the agent's turn.
8. **Voice ID** lets only your voice start a message. In Voice settings, choose **Set up**, then **Start**, and keep talking until the count is done; then say one sentence more. A change applies the next time the voice starts.
