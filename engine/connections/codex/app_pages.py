"""The charts and small pages (MCP Apps) Codex's own servers bring: what Codex says of one on a call, live and in a chat's
recording, and what a page asks of its server, both in the form every app's have (saint_elmo_kit/pages.py).

Codex reads a page and runs a page's tool by its own requests. It asks nobody before the tool, so the user is asked here
unless the server says the tool only reads (Orca v1.4.328, src/main/codex/structured/mcp-apps/codex-mcp-apps.ts)."""
from __future__ import annotations
import asyncio
import codex_pictures,recorded
from saint_elmo_kit import pages,pictures
from saint_elmo_kit.host import INVALID_PARAMS,NOT_FOUND,RpcError

CALL_S=280


def _of(item):
    """The address of the page a call brings; None for any other item."""
    ui=item.get('mcpAppUi') or item.get('mcp_app_ui') or {}
    said=ui.get('resourceUri') or ui.get('resource_uri') if isinstance(ui,dict) else None
    return pages.address(said or item.get('mcpAppResourceUri') or item.get('mcp_app_resource_uri'))


def kept(store,cid,item):
    """The page of an app-server item that is done, as a file of the store."""
    if item.get('type')!='mcpToolCall' or item.get('status')!='completed' or (uri:=_of(item)) is None:return []
    found=store.keep(cid,item.get('server'),item.get('tool'),uri,item.get('arguments'),item.get('result'))
    return [found] if found else []


def seen(images,store,cid,item):
    """What a call that arrives now brought to see: its pictures and its page. Reads and writes: beside the event loop."""
    return [*codex_pictures.kept(images,item),*kept(store,cid,item)]


def recorded_seen(images,store,cid,file,start,event):
    """The same for one recorded event."""
    item=codex_pictures.item_of(event)
    return [*codex_pictures.recorded(images,file,start,event),*(kept(store,cid,recorded.live(item)) if _of(item) else [])]


def of_result(found):
    """Both, for a call's ``result.content``."""
    page=[path for path in found if path.name==pages.RECORD]
    return [*pictures.of_result([path for path in found if path.name!=pages.RECORD]),*pages.of_result(page[0] if page else None)]


class AppPages:
    def __init__(self,bridge,folder):
        self.bridge=bridge;self.store=pages.Pages(folder,self.read,self.call)
        bridge.host.requests[pages.METHOD]=self.answer
    async def answer(self,_conn,params):
        from files import uri_path
        return await self.store.answer(self.bridge.files.chat(params).id,uri_path(params.get('uri')),params)
    async def read(self,record,uri):
        said={'server':record['server'],'uri':uri}
        try:return await self.bridge.app.on_thread(record['chat'],'mcpServer/resource/read',**said)
        except RuntimeError:pass  # a chat that isn't open in Codex: the servers it has for every chat
        try:return await self.bridge.app.rpc.call('mcpServer/resource/read',said)
        except RuntimeError as exc:raise RpcError(NOT_FOUND,str(exc)) from None
    async def call(self,record,tool,arguments,confirmed):
        ask=self.bridge.app.on_thread;chat,server=record['chat'],record['server']
        try:
            listed=await ask(chat,'mcpServerStatus/list',serverName=server,detail='toolsAndAuthOnly')
            it=next((one.get('tools') or {} for one in listed.get('data') or [] if one.get('name')==server),{}).get(tool)
            if not isinstance(it,dict) or not pages.callable_by_page(it.get('_meta')):raise RpcError(INVALID_PARAMS,f'The page cannot call {tool}.')
            if (it.get('annotations') or {}).get('readOnlyHint') is not True and not confirmed:raise pages.Asks
            return await asyncio.wait_for(ask(chat,'mcpServer/tool/call',server=server,tool=tool,arguments=arguments),CALL_S)
        except (RuntimeError,TimeoutError) as exc:raise RpcError(INVALID_PARAMS,str(exc) or 'That didn’t work') from None
