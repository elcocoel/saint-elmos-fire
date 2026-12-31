# Connect Nod to Fire

The bridge speaks the web API of a Nod self-host server. The tested server is Nod 0.11.4. Start the server separately and configure a model in Nod. Give Fire's bridge the server origin, a file containing the server access token, and a stable name for that installation.

Register the bridge in Fire's `homes/nod.json`. Use absolute paths to Fire's Python and this checkout, and keep the token in a user-only file. The bridge uses Fire's existing Python dependencies.

```json
{
  "name": "Nod",
  "agent": "nod",
  "recipe": {
    "command": ["/path/to/fire/python", "/path/to/engine/connections/nod/bridge.py"],
    "cwd": "/path/to/checkout",
    "env": {
      "FIRE_NOD_URL": "http://127.0.0.1:4310",
      "FIRE_NOD_TOKEN_FILE": "/path/to/private/nod-token",
      "FIRE_NOD_INSTANCE": "my-nod"
    }
  }
}
```

Nod's bearer token grants owner access. Use loopback HTTP or the server's HTTPS origin. Fire keeps the Nod token in its bridge and refuses writes to Nod from its own agent tokens.

Nod's desktop app can't be connected: it makes a new key for each start and keeps it for its own window.

The Chat section shows Nod's shared conversation, back past the newest page the server sends. The owner can send text and files, answer a question with its choices or in their own words (Nod 0.11.4 closes the card's `interaction` with the message it gets, and with its dismissal), close it, answer the visible approval, pick the model and its effort, start fresh with `/clear`, or stop the active work. A message sent while Nod works goes into that work after its current step. Nod's thinking, commands and tools show in the turn they belong to; a command's output is asked for when its row opens. A card shows as text and a table. What stays in Nod: Send it on a draft (its turn is over, and Fire's question card belongs to a turn that waits), passing on or keeping a pass, connecting an app or sending a report from its card, a card's own link button (the address is in the text), suggested tasks, a code asked for, bots' own chats, and opening a made file that isn't a picture stay in Nod, as do connecting a model and pairing apps and channels.

Nod's single conversation has a native thread UUID. The stable installation name scopes it for the World model. A task UUID identifies durable child work. Nod's ephemeral helper run IDs, when available, identify a separate execution. Nod's workspace remains a server sandbox and carries no local file path. Its usage records report work and spending by lane, task or schedule.

## Rail views

- [Chat](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/pages/chat.tsx#L729) opens Nod's shared thread in Fire's hosted chat pane. The same turn, composer and approval path runs when opening it from the rail. Nod's parallel task and browser controls remain in Nod.

- [Scheduled](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/pages/tasks.tsx#L433) lists tasks and schedules in the native order. New schedule and Rules submit Nod’s own opening messages to the hosted chat. [The saved editor](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/components/plan-controls.tsx#L321) uses Nod’s timing preview and revision-checked update endpoints.
- The owner’s World inventory exposes Nod’s schedule ideas and standing rules as read data, sourced from `GET /api/schedules/ideas` and `GET /api/preferences`.
- [Apps](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/pages/apps.tsx#L73) is the existing gallery. [Channels](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/pages/channels.tsx#L388) uses the gallery with a compact sidebar index. Pairing and credential entry stay in Nod.
- [Usage](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/pages/usage.tsx#L852) shows the spending summary, recorded activity and work counters. Budget editing and Trust log drill-down remain in Nod.
- [Settings](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/components/account-settings.tsx#L60) follows Nod's categories and saves supported owner preferences through Nod. Device access, privacy consent, model setup and memory management remain in Nod.
- [Vault](https://github.com/n8n-io/nod/blob/nod-v0.11.4/src/web/components/vault-details.tsx#L51) uses the generic availability message. Fire's connector does not query its credentials, payment fields or secret values.
