"""The pictures in what Codex sends and records: those the user put in a message, and those a call gave its agent.

Codex names each in its own way: a file (``localImage``, ``imageView``, a generated picture's ``savedPath``) or its bytes (an
MCP tool's ``image``, ``inputImage``, a generation's ``result``). All become files of the bridge's store
(saint_elmo_kit/pictures.py): the files themselves lie outside the chat's folders, and temporary ones are soon gone. A
picture in a chat's recording is read there when somebody looks at it, as the model got it; an address on the web never is."""
from __future__ import annotations
from functools import partial
import json,mimetypes
from pathlib import Path
from fire_engine.desktop_platform import path_from_uri
from recorded import message as read_message
from saint_elmo_kit.pictures import ENDINGS,LARGEST,decoded,kind_of,of_message

#: How far after a look its bytes are searched in the recording: they follow it, a few lines later.
NEAR=48*1024*1024


def item_of(event):
    """The item one line of a recording is about; {} for none. Older ones have an event of their own for what is an item now, and
    a picture the model itself made is only in what it answered."""
    q=event.get('payload') or {};kind=q.get('type')
    if kind=='item_completed':
        item=q.get('item') or {}
        return {**item,'type':'ImageGeneration'} if item.get('kind')=='image_gen.generation' else item
    if kind=='user_message':
        return {'type':'UserMessage','content':[*({'type':'image','image_url':x} for x in q.get('images') or []),
                                                *({'type':'local_image','path':x} for x in q.get('local_images') or [])]}
    if kind=='view_image_tool_call':return {**q,'type':'ImageView','id':q.get('call_id')}
    if kind=='image_generation_end':return {**q,'type':'ImageGeneration','id':q.get('call_id')}
    if kind=='image_generation_call':return {**q,'type':'ImageGeneration'}
    return {}


def sources(item):
    """An item's pictures in their order: (its name, its bytes in base64, its file), of which one can be None."""
    kind=str(item.get('type')).replace('_','').lower();found=[]
    def file(at):
        path=Path(path_from_uri(str(at)) or '') if str(at).startswith('file:') else Path(str(at))
        if path.is_absolute():found.append((path.name,None,path))
    def data(said,name=None):
        if isinstance(said,str) and said and not said.startswith(('http:','https:')):found.append((name,said,None))
    def blocks(parts):
        for x in parts if isinstance(parts,list) else []:
            if not isinstance(x,dict):continue
            typ=str(x.get('type')).replace('_','').lower();held=x.get('resource')
            if typ=='localimage':file(x.get('path'))
            elif typ in ('image','inputimage'):data(x.get('data') or x.get('imageUrl') or x.get('image_url') or x.get('url'))
            elif typ=='resource' and isinstance(held,dict) and str(held.get('mimeType')) in ENDINGS:data(held.get('blob'),held.get('uri'))
    if kind=='usermessage':blocks(item.get('content'))
    elif kind=='imageview':file(item.get('path'))
    elif kind=='imagegeneration':
        saved=item.get('savedPath') or item.get('saved_path')
        if item.get('result'):data(item['result'],saved)
        elif saved:file(saved)
    elif kind=='mcptoolcall':blocks(item['result'].get('content') if isinstance(item.get('result'),dict) else None)
    elif kind=='dynamictoolcall':blocks(item.get('contentItems') or item.get('content_items'))
    elif kind=='functioncalloutput':blocks(item.get('output'))
    return found


def from_file(path):
    from fire_engine import key_folders
    if key_folders.closed(path.resolve()) or path.stat().st_size>LARGEST:return None
    return path.read_bytes()


def kept(store,item):
    """The pictures of an item that arrives now, as files of the store. Reads and writes: beside the event loop."""
    out=[]
    for name,said,path in sources(item):
        try:out.append(store.keep(said if path is None else from_file(path),name))
        except OSError:pass
    return [path for path in out if path]


def line_at(file,offset):
    with open(file,'rb') as fh:
        fh.seek(offset);return json.loads(fh.readline())


def given(file,start,event,item):
    """What the model was sent of an item whose pictures are files: they stand there as they were then."""
    if item['type']=='UserMessage':
        return (line_at(file,event['sent_at']).get('payload') or {}).get('content') if event.get('sent_at') is not None else None
    ident=item.get('id')
    with open(file,'rb') as fh:
        fh.seek(start)
        while ident and fh.tell()<start+NEAR and (line:=fh.readline()):
            if b'_call_output"' in line and ident.encode() in line:
                q=json.loads(line).get('payload') or {}
                if q.get('call_id')==ident:return q.get('output')


def read(file,start,sent_at,index):
    """One picture of a recording, by its line and its number there."""
    event={**line_at(file,start),'sent_at':sent_at};item=item_of(event);_,said,path=sources(item)[index]
    if path is None:return said
    then=sources({'type':'functionCallOutput','output':given(file,start,event,item)})
    # The message can hold fewer than it names, or another's: only as many as were named are the same ones.
    if len(then)==len(sources(item)):return then[index][1]
    return from_file(path)


def recorded(store,file,start,event):
    """The files the pictures of one recorded event get when they are looked at."""
    out=[];file,start=event.get('stands') or (file,start)
    for index,(name,said,path) in enumerate(sources(item_of(event))):
        kind=mimetypes.guess_type(path.name)[0] if path else said[5:].partition(';')[0] if said.startswith('data:') else kind_of(decoded(said[:64]) or b'')
        out.append(store.later(f'{file}:{start}:{index}',kind if kind in ENDINGS else 'image/png',partial(read,file,start,event.get('sent_at'),index),name))
    return out


def message(content,pictures):
    """A recorded message as the user sent it (recorded.py ``message``), with its pictures. One the note names too shows once."""
    said=read_message(content);files=[]
    for one in said.pop('attachments',[]):
        if (mimetypes.guess_type(path_from_uri(one['uri']) or '')[0] or '') in ENDINGS:one['displayKind']='image'
        if not (one['displayKind']=='image' and pictures):files.append(one)
    attached=[*map(of_message,pictures),*files]
    return {**said,**({'attachments':attached} if attached else {})}
