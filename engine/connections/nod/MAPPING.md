# Connect Nod to Fire

The bridge speaks the web API of a Nod self-host server. The tested server is Nod 0.9.8. Start the server separately and configure a model in Nod. Give Fire's bridge the server origin, a file containing the server access token, and a stable name for that installation.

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

The Chat section shows Nod's shared conversation and recent history. The owner can send text, answer the visible approval with Nod's choices, or stop the conversation's active work. Nod can start a separate task when another message arrives during a turn. Fire asks the owner to wait before sending again. Use Nod to clear the conversation, connect a model, or pair apps and channels.

Nod's single conversation has a native thread UUID. The stable installation name scopes it for the World model. A task UUID identifies durable child work. Nod's ephemeral helper run IDs, when available, identify a separate execution. Nod's workspace remains a server sandbox and carries no local file path. Its usage records report work and spending by lane, task or schedule.

## Rail views

- [Chat](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/pages/chat.tsx#L321) opens Nod's shared thread in Fire's hosted chat pane. The same turn, composer and approval path runs when opening it from the rail. Nod's parallel task and browser controls remain in Nod.

- [Scheduled](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/pages/tasks.tsx#L409) lists tasks and schedules in the native order. New schedule and Rules submit Nod’s own opening messages to the hosted chat. [The saved editor](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/components/plan-controls.tsx#L358) uses Nod’s timing preview and revision-checked update endpoints.
- The owner’s World inventory exposes Nod’s schedule ideas and standing rules as read data, sourced from `GET /api/schedules/ideas` and `GET /api/preferences`.
- [Apps](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/pages/apps.tsx#L560) is the existing gallery. [Channels](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/pages/channels.tsx#L565) uses the gallery with a compact sidebar index. Pairing and credential entry stay in Nod.
- [Usage](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/pages/usage.tsx#L872) shows the spending summary, recorded activity and work counters. Budget editing and Trust log drill-down remain in Nod.
- [Settings](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/components/account-settings.tsx#L410) follows Nod's categories and saves supported owner preferences through Nod. Device access, privacy consent, model setup and memory management remain in Nod.
- [Vault](https://github.com/n8n-io/nod/blob/nod-v0.9.8/src/web/components/vault-details.tsx#L49) uses the generic availability message. Fire's connector does not query its credentials, payment fields or secret values.
