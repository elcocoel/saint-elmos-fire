"""Project Nod's two messaging cards using the native UI's status precedence."""
from __future__ import annotations

import asyncio

from connections.nod.scheduled import epoch

PROVIDERS = (
    ("telegram", "Telegram", "Message Nod in a private chat with your bot."),
    ("whatsapp", "WhatsApp", "Chat with Nod in WhatsApp."),
)


def channel_rows(live, settings, instance):
    native = {item["provider"]: item for item in live}
    saved = {item["provider"]: item for item in settings}
    has_connections = any(saved.get(key, {}).get("enabled") or native.get(key, {}).get("status") == "configured"
                          for key, _, _ in PROVIDERS)
    rows = []
    for key, name, description in PROVIDERS:
        activity, setup = native.get(key, {}), saved.get(key, {})
        enabled = bool(setup.get("enabled"))
        configured = activity.get("status") == "configured"
        connected = enabled or configured
        mode, connection = setup.get("mode"), setup.get("connectionState")
        webhook = setup.get("webhookStatus")
        delivery = enabled and (webhook == "registration_pending" or (mode == "webhook" and webhook != "registered"))
        pairing = enabled and ((key == "telegram" and not setup.get("allowedUserId"))
                               or (mode == "linked" and connection != "connected"))
        if not connected:
            status = "Available"
        elif mode == "linked" and connection in {"connecting", "disconnected"}:
            status = "Connecting"
        elif connection == "awaiting_scan":
            status = "Needs setup"
        elif activity.get("available") is False:
            status = "Connection failed"
        elif delivery or pairing or not configured:
            status = "Needs setup"
        else:
            status = "Connected"
        username = setup.get("pairedUsername")
        fields = {
            "name": name, "description": description, "workspace": f"nod~{instance}",
            "group": "Your channels" if connected else "More" if has_connections else "Available",
            "status": status, "enabled": enabled, "configured": configured,
            "managed": bool(setup.get("managed")),
            "delivery": {"linked": "Linked device", "polling": "Polling", "webhook": "Webhook"}.get(mode),
            "accountName": setup.get("accountName"),
            "accountHandle": setup.get("accountHandle"),
            "allowedAccount": setup.get("pairedUser"),
            "allowedAccountHandle": "@" + username.lstrip("@") if username else None,
            "lastMessageAt": epoch(activity.get("lastMessageAt")),
            "messageStatus": "No message from you yet." if status == "Connected"
            and "lastMessageAt" in activity and activity["lastMessageAt"] is None else None,
            "setupNote": "Managed by your server." if setup.get("managed") else
            "Manage connection and delivery settings in Nod." if connected else f"Connect {name} in Nod.",
        }
        rows.append((key, {field: value for field, value in fields.items() if value is not None}))
    return rows


async def channels_inventory(native, read, instance):
    live, settings = await asyncio.gather(read("/api/channels"), read("/api/channel-settings"))
    if not isinstance(live, dict) or not isinstance(settings, dict):
        return []
    rows = channel_rows(live.get("channels") or [], settings.get("channels") or [], instance)
    logos = await asyncio.gather(*(native.app_logo(f"/logos/{key}.svg") for key, _ in rows))
    for (key, fields), logo in zip(rows, logos):
        if logo:
            fields["icon"] = logo
        fields["providerId"] = key
    return [(f"nod~{instance}/channel/{key}", fields) for key, fields in rows]
