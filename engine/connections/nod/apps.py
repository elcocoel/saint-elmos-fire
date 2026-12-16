"""Nod's Apps page joins the catalogue with the owner's connection variants."""
import asyncio
import re
from urllib.parse import quote, urlsplit

SLUG = re.compile(r"[a-zA-Z0-9_-]{1,160}")


def app_rows(connections, catalogue):
    valid = lambda item: (isinstance(item, dict) and isinstance(item.get("slug"), str)
                          and SLUG.fullmatch(item["slug"]) and isinstance(item.get("name"), str))
    catalog = {item["slug"]: item for item in catalogue if valid(item)}
    groups = {}
    for item in connections:
        if valid(item):
            groups.setdefault(item["slug"].removesuffix("_mcp"), []).append(item)
    known = {item["slug"] for variants in groups.values() for item in variants}
    for slug, item in catalog.items():
        if slug not in known:
            groups.setdefault(slug.removesuffix("_mcp"), []).append(item)
    result = []
    for slug, variants in groups.items():
        base = next((item for item in variants if item["slug"] == slug), None)
        configured = [item for item in variants if item.get("status") != "not_configured"]
        primary = next((item for item in configured if item["slug"] == slug), None)
        primary = primary or (configured[0] if configured else base or variants[0])
        service = catalog.get(slug) or catalog.get(primary["slug"]) or primary
        accounts = [item for item in variants if item.get("connectionId")]
        current = any(item["slug"] != "notion_mcp" for item in accounts)
        usable_notion = any(item["slug"] == "notion" and item.get("status") == "connected"
                            and not item.get("reconnectRequired") for item in accounts)
        needs_sign_in = any((item["slug"] == "notion_mcp" or item.get("status") != "connected"
                             or item.get("reconnectRequired") or item.get("browserState") in
                             {"disconnecting", "pending", "needs_sign_in"})
                            and not (usable_notion and item["slug"] == "notion_mcp") for item in accounts)
        status = ("Sign-in unavailable" if primary.get("status") == "not_configured" else
                  "Sign-in required" if needs_sign_in else "Connected" if current else "Available")
        categories = dict.fromkeys(value for item in variants
            for value in ((catalog.get(item["slug"]) or item).get("categories") or []) if isinstance(value, str))
        fields = {"name": primary["name"] if primary.get("canRename") else re.sub(r"\s+MCP$", "", service["name"], flags=re.I),
                  "status": status, "group": "Connected" if current else "More", "categories": list(categories),
                  "description": service.get("description") or "", "connectionCount": len(accounts),
                  "methods": "MCP" if primary.get("direct") or primary["slug"].endswith("_mcp") else "OAuth"}
        icon_path = service.get("logoUrl") or primary.get("logoUrl")
        if isinstance(icon_path, str):
            if icon_path == f"/api/apps/catalog/{service['slug']}/icon":
                fields["iconPath"] = icon_path
            else:
                try:
                    url = urlsplit(icon_path)
                    if url.scheme == "https" and url.hostname and not url.username and not url.password:
                        fields["icon"] = icon_path
                except ValueError:
                    pass
        result.append((f"nod~app/{quote(slug, safe='')}", fields))
    return result


async def apps_inventory(native, read):
    connections, catalog = await asyncio.gather(read("/api/apps"), read("/api/apps/catalog"))
    if connections is None:
        return []
    rows = app_rows(connections, catalog or [])
    semaphore = asyncio.Semaphore(8)

    async def logo(ident, fields, icon_path):
        slug = ident.removeprefix("nod~app/")
        candidates = [icon_path, f"/logos/{slug}.svg"]
        if fields.get("icon"):
            return
        if reader := getattr(native, "app_logo", None):
            async with semaphore:
                for path in filter(None, candidates):
                    if icon := await reader(path):
                        fields["icon"] = icon
                        break

    icons = [fields.pop("iconPath", None) for _, fields in rows]
    await asyncio.gather(*(logo(ident, fields, icon_path) for (ident, fields), icon_path in zip(rows[:120], icons)))
    return rows
