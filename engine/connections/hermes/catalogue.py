"""Bounded projections of the feeds Hermes Desktop uses for Discover."""
from collections import defaultdict
import json
from itertools import chain
from time import time
from urllib.parse import quote, urlsplit
from urllib.request import urlopen
import re

from connections.hermes.world import catalog_label, manageable_plugin
from fire_engine.desktop_platform import download_tls_context

FEEDS = "https://nousresearch.github.io/hermes-agent/docs/api"
PLUGIN_NAME = re.compile(r"[a-z0-9_-]{1,64}")
PAGE_SIZE = 24


def public_url(value, *, image=False):
    if not isinstance(value, str):
        return None
    try:
        parsed = urlsplit(value)
    except ValueError:
        return None
    host = parsed.hostname or ""
    if parsed.scheme != "https" or not host or parsed.username or parsed.password:
        return None
    if not image or host in {"hermes-agent.nousresearch.com", "github.com"} or host.endswith(".githubusercontent.com"):
        return value
    return None


def normalize(kind, payload):
    if not isinstance(payload, list):
        raise ValueError("Invalid Hermes catalogue.")
    rows = {}
    for entry in payload:
        if not isinstance(entry, dict) or not isinstance(name := entry.get("name"), str) or not name.strip():
            continue
        source = entry.get("tier" if kind == "plugins" else "source")
        source = source if isinstance(source, str) and source else "Other"
        key = entry.get("identifier")
        key = key if isinstance(key, str) and key else name
        if len(name) > 160 or not any(char.isalnum() for char in name):
            name = key.rstrip("/").rsplit("/", 1)[-1][:160]
        category = entry.get("categoryLabel")
        if not isinstance(category, str) or not category:
            category = entry.get("category")
        category = catalog_label(category) if isinstance(category, str) and category else "Other"
        origin = {"built-in": "Built In", "optional": "Official optional"}.get(source, catalog_label(source))
        shelf = origin if kind == "plugins" and source in {"official", "verified"} else category
        fields = {"name": name, "category": kind, "skillCategory": category, "origin": origin, "shelf": shelf}
        for field, value, limit in (
            ("description", entry.get("description"), 5000), ("author", entry.get("maintainer") or entry.get("author"), 200),
            ("version", entry.get("version"), 80), ("website", public_url(entry.get("repo") or entry.get("sourceUrl") or entry.get("docsUrl")), 1200),
            ("artwork", public_url(entry.get("image"), image=True), 1200),
        ):
            if isinstance(value, str) and value.strip():
                fields[field] = value[:limit]
        if type(entry.get("featured")) is int and entry["featured"] > 0:
            fields["featuredRank"] = entry["featured"]
        stars = entry.get("stars")
        install = entry.get("installIdentifier")
        if kind == "plugins":
            install = entry["name"] if PLUGIN_NAME.fullmatch(entry["name"]) else None
        elif source not in {"built-in", "local", "hub", "agent", "external"}:
            install = install or entry.get("identifier")
            if source == "clawhub" and isinstance(install, str) and not install.startswith("clawhub/"):
                install = "clawhub/" + install
        else:
            install = None
        if not isinstance(install, str) or len(install) > 1200 or not install.isprintable():
            install = None
        search = " ".join([name, catalog_label(name), fields.get("description", ""), category, origin,
                           fields.get("author", ""), *(tag for tag in entry.get("tags") or [] if isinstance(tag, str))]).casefold()
        rows[(source, key)] = (fields, search,
                               install,
                               stars if type(stars) is int else -1)
    return list(rows.items())


def download(kind):
    with urlopen(f"{FEEDS}/{kind}.json", timeout=12, context=download_tls_context()) as response:
        limit = 128 << 20
        body = response.read(limit + 1)
    if len(body) > limit:
        raise ValueError("Hermes catalogue exceeds its size limit.")
    return normalize(kind, json.loads(body))


def profile_entries(feed, skills, hub):
    """Give catalogue rows their native skill state and append unmatched profile skills."""
    matched = set()
    for (source, key), (entry, search, install, stars) in feed:
        skill = None
        if entry["category"] == "skills":
            name = entry["name"]
            if install in hub:
                skill = skills.get(hub[install].get("name"))
            elif source == "built-in" and name in skills:
                bundled = skills[name]
                if (bundled.get("provenance") or bundled.get("source")) == "bundled":
                    skill = bundled
            if skill:
                if skill["name"] in matched:
                    continue
                matched.add(skill["name"])
            elif name in skills and source != "official":
                # Desktop hides community lookalikes when an installed skill owns the name.
                continue
        yield source, key, entry, search, install, stars, skill
    local = ({"name": name, "category": skill.get("category"), "description": skill.get("description"),
              "source": {"bundled": "built-in", "hub": "hub"}.get(skill.get("provenance"), "local")}
             for name, skill in skills.items() if name not in matched)
    for (source, key), (entry, search, install, stars) in normalize("skills", list(local)):
        yield source, key, entry, search, install, stars, skills[key]


def listing_id(profile, category, source, identifier):
    return "hermes~catalogue/" + "/".join(quote(part, safe="") for part in (profile, category, source, identifier))


def install_offer(target, profiles, feed):
    parts = target.split("/") if isinstance(target, str) else []
    if len(parts) != 5 or parts[0] != "hermes~catalogue":
        return None
    profile, category = parts[1:3]
    if profile not in profiles:
        return None
    for (source, key), (entry, _, identifier, _) in feed:
        if (identifier and entry["category"] == category
                and target == listing_id(profile, category, source, identifier)):
            return {"identifier": identifier, "category": category, "origin": source, **{
                field: entry.get(field) for field in ("name", "description", "author", "website")
            }}
    return None


def browse(feed, profile, installed, official, query, shelf, limit, page=0, facets=None, now=None):
    terms = query.casefold().split()
    facets = facets or {}
    skills = {row["name"]: row for row in installed.get("skills", [])}
    plugins = {key: row for row in installed.get("plugins", [])
               for key in (row["name"], row.get("catalog_name")) if key}
    essential = set(installed.get("essential", []))
    rows, features, shelves = [], [], defaultdict(list)
    shelf_stars = defaultdict(lambda: -1)
    shelf_counts = defaultdict(int)
    skipped = max(0, page) * limit
    flat = bool(terms or shelf or facets)
    for source, key, entry, search, install, stars, skill in profile_entries(feed, skills, installed.get("hub", {})):
        group = entry["shelf"]
        if shelf and group != shelf or any(entry.get(field) != value for field, value in facets.items()):
            continue
        title = skill.get("title") if skill else None
        if terms and not all(term in search or isinstance(title, str) and term in title.casefold() for term in terms):
            continue
        featured = "featuredRank" in entry and not flat
        if flat:
            if skipped:
                skipped -= 1
                continue
            # One extra result tells Fire whether the next page exists.
            if len(rows) > limit:
                break
        elif not featured:
            shelf_counts[group] += 1
            shelf_stars[group] = max(shelf_stars[group], stars)
            if len(shelves[group]) >= limit:
                continue
        category = entry["category"]
        account = {"workspace": f"hermes~group/{profile}", "profileLabel": profile, "status": "Available"}
        if skill:
            native_name = skill["name"]
            account.update(status="Installed", installedRef=f"hermes~capability/{profile}/skills/{quote(native_name, safe='')}")
            if native_name not in essential:
                account["enabled"] = skill["enabled"]
        elif category == "plugins" and (plugin := plugins.get(install or key)):
            account["status"] = "Installed"
            if manageable_plugin(plugin):
                key_id = quote(plugin.get("key") or plugin["name"], safe="")
                account.update(enabled=plugin["status"] == "enabled",
                               installedRef=f"hermes~capability/{profile}/plugins/{key_id}")
        elif install and (source != "optional" or install in official):
            account["installable"] = True
        ident = listing_id(profile, category, source, install or key)
        name = catalog_label(title or entry["name"])
        row = {"kind": "capabilityListing", "id": ident, "fields": {**entry, **account, "name": name}}
        (rows if flat else features if featured else shelves[group]).append(row)
    if flat:
        return rows
    if features:
        features.sort(key=lambda row: row["fields"]["featuredRank"])
        week = int((time() if now is None else now) // (7 * 86400))
        for rank, row in enumerate(features):
            row["fields"]["featuredRank"] = (rank - week) % len(features) + 1
    # Desktop ranks its category shelves by their strongest entry. Equal-star
    # shelves retain category order, with Other last, and small categories follow.
    ordered = sorted(shelves, key=lambda group: (
        shelf_counts[group] < 3, -shelf_stars[group], group.casefold() == "other", group.casefold(),
    ))
    return features + list(chain.from_iterable(shelves[group] for group in ordered[:32]))
