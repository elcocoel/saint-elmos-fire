"""What Codex writes in a chat's file about its turns, in the form its app-server says the same live: the row of a command,
a changed file or a search is then made by the code that makes it in a chat begun in Fire (bridge.py, asks.py).

The file has its own names (``aggregated_output``, a patch per path) and leaves the wrapping on what the user sent: Codex's
own app and editors put the files and pages they name before the user's words."""
from __future__ import annotations
import re,shlex
from pathlib import Path

#: The items that are a row of their own in a chat.
CALLS=('commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch')
#: What Codex's app and editors write before the user's own words, and before the files they name.
REQUEST=re.compile(r'^## My request(?: for Codex)?:[ \t]*$',re.M)
MENTIONED='# Files mentioned by the user:'
MENTION=re.compile(r'^## (?P<label>.+?): (?P<path>(?:/|[A-Za-z]:[\\/]).+)$',re.M)


def _change(path,said):
    kind=said.get('type');patch=said.get('unified_diff') if kind=='update' else said.get('content')
    moved=said.get('move_path')
    return {'path':path,'kind':{'type':kind},'diff':str(patch or '')+(f'\n\nMoved to: {moved}' if moved else '')}


def live(item):
    """The recorded item as the app-server has it; its type is the app-server's word too."""
    kind=str(item.get('type') or '');out={**item,'type':kind[:1].lower()+kind[1:]}
    if kind=='Extension' and item.get('kind')=='web.search':return {**out,'type':'webSearch'}
    if kind=='CommandExecution':
        command=item.get('command')
        return {**out,'command':shlex.join(map(str,command)) if isinstance(command,list) else command,'aggregatedOutput':item.get('aggregated_output')}
    if kind=='FileChange' and isinstance(item.get('changes'),dict):
        return {**out,'changes':[_change(path,said) for path,said in item['changes'].items() if isinstance(said,dict)]}
    if kind=='DynamicToolCall':return {**out,'contentItems':item.get('content_items')}
    if kind=='SubAgentActivity':return {**out,'agentThreadId':item.get('agent_thread_id'),'agentPath':item.get('agent_path')}
    return out


def helper(event):
    """What one event says of a helper of the chat, as the app-server's item; None for every other event."""
    q=event['payload'];item=q.get('item') if q.get('type')=='item_completed' else None
    if not isinstance(item,dict) or item.get('type')!='SubAgentActivity' or not item.get('agent_thread_id'):return None
    return {**live(item),'startedAtMs':q.get('started_at_ms')}


def named(thread):
    """One of Codex's threads, its ``preview`` the user's own words: a chat nobody named is called by them."""
    return {**thread,'preview':message([{'text':thread['preview']}])['text']} if thread.get('preview') else thread


def _apart(text):
    """The user's words and the note of the files after them, which older recordings have as one text (bridge.py ``inputs``)."""
    words,note,rest=text.partition('\n'+MENTIONED)
    return [words,MENTIONED+rest] if note and MENTION.search(rest) and not text.startswith('# ') else [text]


def message(content):
    """What the user sent: their own words, and the files named with them."""
    texts=[x['text'] for x in content if isinstance(x,dict) and isinstance(x.get('text'),str) and x['text']]
    files,words=[],[]
    for text in (part for text in texts for part in _apart(text)):
        # (without a heading before it, the line is the user's own)
        marks=list(REQUEST.finditer(text)) if text.lstrip().startswith('# ') else []
        before=text[:marks[-1].start()] if marks else text
        if not marks and not (text.startswith(MENTIONED) and MENTION.search(text)):words.append(text);continue
        note=before.partition(MENTIONED)[2]
        for found in MENTION.finditer(note):
            image=note[found.end():].lstrip('\n').startswith('Image attachment: true')
            if (path:=Path(found['path'])).is_absolute():
                files.append({'type':'resource','uri':path.as_uri(),'label':found['label'],'displayKind':'image' if image else 'document'})
        if marks:words.append(text[marks[-1].end():].strip())
    return {'text':'\n'.join(words),**({'attachments':files} if files else {})}
