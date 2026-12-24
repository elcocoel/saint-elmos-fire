"""Read-only discovery for a chat's workspace: Orca's, or another app's chat folder through its bridge. Search results share one viewer target."""
import ntpath
import posixpath
from typing import Literal

from fastapi import Query
from fastapi.responses import JSONResponse

from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable

LIMIT = 80
#: How many of an app's paths are looked at for the best ones.
PATHS = 1000


def safe_relative(path):
    return isinstance(path, str) and len(path) <= 4096 and not ntpath.splitdrive(path)[0] and all(
        part not in ("", ".", "..") for part in path.replace("\\", "/").split("/"))


def file_items(reply, mode, query, agent=None):
    if mode == "skills":
        owner = {"openclaude": "claude", "opencode2": "opencode"}.get(agent, agent)
        roots = {source["path"] for source in reply.get("sources", [])
                 if source.get("owner") in (None, owner) or
                 (owner == "opencode" and source.get("owner") == "claude" and source.get("sourceKind") != "plugin")}
        rows = [{"name": row["name"], "path": row["skillFilePath"], "skill": True}
                for row in reply.get("skills", []) if row.get("installed") and row.get("skillFilePath")
                and roots.intersection(row.get("rootPaths") or [row.get("rootPath")])
                and query.casefold() in row["name"].casefold()]
        return {"items": rows[:LIMIT], "truncated": len(rows) > LIMIT}
    docs = mode == "markdown"
    files = reply if docs and isinstance(reply, list) else reply.get("files", [])
    items = []
    for row in files:
        path = row.get("relativePath")
        if not safe_relative(path):
            continue
        hit = {"name": posixpath.basename(path), "path": path}
        if docs and query.casefold() not in path.casefold():
            continue
        if mode == "content":
            for match in row.get("matches", []):
                items.append({**hit, "line": match["line"], "column": match["column"], "snippet": match["lineContent"]})
        else:
            items.append(hit)
    return {"items": items[:LIMIT], "truncated": len(items) > LIMIT or (not docs and bool(reply.get("truncated")))}


def _near(path, query):
    """Where the words are in a path: the name's start, the name, the folders; then the shorter path."""
    name, words = posixpath.basename(path).casefold(), query.casefold()
    return (not name.startswith(words), words not in name, len(path), path)


async def find(layers, chat, mode, query="", recent=(), **options):
    """The same answers for another app's chat: its bridge searches the chat's own folder (``Layers.find_files``)."""
    if mode == "content":
        if not query.strip():
            return {"items": [], "truncated": False}
        found = await layers.find_text(chat, query, limit=LIMIT, caseSensitive=options["caseSensitive"], wholeWord=options["wholeWord"],
                                       regex=options["useRegex"], include=options["includePattern"], exclude=options["excludePattern"])
        return {"items": [{"name": posixpath.basename(row["path"]), "path": row["path"], "line": row["line"], "column": row["column"],
                           "snippet": row["preview"]} for row in found["matches"] if safe_relative(row["path"])], "truncated": found["truncated"]}
    docs, words = mode == "markdown", query.strip()
    found = await layers.find_files(chat, ".md" if docs else words, limit=PATHS)
    paths = [path for path in found["paths"] if safe_relative(path)]
    if docs:
        paths = [path for path in paths if path.casefold().endswith((".md", ".mdx", ".markdown")) and words.casefold() in path.casefold()]
    if words:
        paths.sort(key=lambda path: _near(path, words))
    elif not docs:  # what was opened last, first, as long as it is there
        opened = [path for path in recent[:20] if safe_relative(path)]
        there = {*paths, *(await layers.own_files(chat, [path for path in opened if path not in paths]) if found["truncated"] else ())}
        paths = list(dict.fromkeys([*(path for path in opened if path in there), *paths]))
    return {"items": [{"name": posixpath.basename(path), "path": path} for path in paths[:LIMIT]],
            "truncated": len(paths) > LIMIT or found["truncated"]}


def mount(app, chat_worktree, home_chat, refused, host, layers):
    async def discover(chat, mode, query="", recent=(), **options):
        if (denied := refused(chat)) is not None:
            return denied
        try:
            if home_chat(chat) and mode != "skills":
                return await find(layers(), chat, mode, query, recent, **options)
            worktree = None if home_chat(chat) else await chat_worktree(chat)
            if not worktree:
                return JSONResponse({"error": "Select an Orca workspace first."}, status_code=404)
            params = {"worktree": f"id:{worktree}"}
            if mode == "skills":
                method, params = "skills.discover", {"worktreeId": worktree}
            elif mode == "markdown":
                method = "files.listMarkdownDocuments"
            elif mode == "content":
                if not query.strip():
                    return {"items": [], "truncated": False}
                method = "files.search"
                params.update(query=query, maxResults=LIMIT, **options)
            elif query.strip():
                method = "files.searchPaths"
                params.update(query=query, limit=32, mode="quick-open")
            else:
                method = "files.list"
            result = file_items(await host._result(method, params), mode, query, await host.chat_agent(chat))
            candidates = [path for path in recent[:20] if safe_relative(path)]
            if candidates and method == "files.list":
                present = await host._result("files.listAll", {**params, "candidatePaths": candidates, "maxResults": 20})
                existing = set(present) if isinstance(present, list) else set()
                paths = dict.fromkeys([path for path in candidates if path in existing] +
                                      [item["path"] for item in result["items"]])
                result["items"] = [{"name": posixpath.basename(path), "path": path} for path in list(paths)[:LIMIT]]
                result["truncated"] |= len(paths) > LIMIT
            return result
        except (OrcaUnavailable, OrcaCallError):
            return JSONResponse({"error": "Workspace search is unavailable."}, status_code=502)

    @app.get("/api/chats/{chat}/files/list")
    async def file_list(chat: str, recent: list[str] = Query(default=[])):
        return await discover(chat, "paths", recent=recent)

    @app.get("/api/chats/{chat}/files/skills")
    async def skills(chat: str, query: str = Query("", max_length=512)):
        return await discover(chat, "skills", query)

    @app.get("/api/chats/{chat}/files/search")
    async def search(chat: str, mode: Literal["paths", "content", "markdown"] = "paths",
                     query: str = Query("", max_length=2000), caseSensitive: bool = False,
                     wholeWord: bool = False, useRegex: bool = False,
                     includePattern: str = Query("", max_length=512), excludePattern: str = Query("", max_length=512)):
        return await discover(chat, mode, query, caseSensitive=caseSensitive, wholeWord=wholeWord, useRegex=useRegex,
                              includePattern=includePattern, excludePattern=excludePattern)
