"""A chat's messages out of the file Codex keeps it in (its rollout), hundreds of megabytes for a long one.

The file is read in a thread, from where the last reading ended. Nobody has the chat open: its turns are put together
there too (``Book``) and come into its state at once. Somebody has it open: each thing is told as an action."""
from __future__ import annotations
import functools,json,os
from pathlib import Path
import codex_pictures,notices,permissions,recorded
from asks import file_changes,reply_words,tool_words
from saint_elmo_kit.ahp_reducers import IS_ARCHIVED,reduce
from app_pages import of_result
from saint_elmo_kit.tool_facts import changes_meta,found_meta,output,steered_id,steered_part

#: How much of a file is read at a time, and how many of its events are told before others have their turn.
PIECE,TOLD=32*1024*1024,20


@functools.lru_cache(maxsize=2000)
def earlier(path):
    """Going back to an earlier message begins a new file (0.180.0), whose first line names the one the messages before it
    stay in and where they end there: those files, the first one first, each with that place."""
    with open(path,'rb') as file:line=file.readline()
    if not line.endswith(b'\n'):raise OSError('its first line is still being written')  # asked again with the next change
    try:base=json.loads(line)['payload'].get('history_base')
    except (ValueError,KeyError,TypeError,AttributeError):base=None
    if not base:return ()
    name,home=f"rollout-*{base['thread_id']}.jsonl",next((folder.parent for folder in Path(path).parents if folder.name in ('sessions','archived_sessions')),None)
    kept=next(iter([*Path(path).parent.glob(name),*(home.glob('*sessions/**/'+name) if home else ())]),None)
    return (*earlier(str(kept)),(str(kept),base['end_byte_offset'])) if kept else ()


def before(path):
    """How much of the chat stands in those files: places in it are counted from the first one's start."""
    return sum(end for _,end in earlier(str(path)))


def piece(path,offset,inode):
    """What stands in the chat's file after ``offset``: its events with their places, where the next piece begins, whether
    it was the last, the file it was, and whether that is another file than ``inode`` (or a shorter one), read from its start."""
    stat=os.stat(path);own=before(path);anew=inode is not None and (stat.st_ino!=inode or own+stat.st_size<offset)
    if anew:offset=0
    begins=0
    for kept,ends in earlier(str(path)):
        if offset<begins+ends:
            events,offset,_=read(kept,offset,begins,begins+ends)
            return events,offset,False,stat.st_ino,anew
        begins+=ends
    return (*read(path,offset,own,None),stat.st_ino,anew)


def read(path,offset,begins,ends):
    """A piece of one file, which begins at ``begins`` of the chat and counts until ``ends`` (None: all of it)."""
    with open(path,'rb') as file:
        file.seek(offset-begins);end=offset+PIECE;events=[];sent_at=None
        if ends is not None:end=min(end,ends)
        while offset<end:
            line=file.readline()
            if not line.endswith(b'\n'):return events,offset if ends is None else ends,True
            if b'"input_image"' in line and b'"role":"user"' in line:sent_at=offset-begins  # the pictures of the message told next
            if b'event_msg' in line or b'"turn_context"' in line[:200] or b'"image_generation_call"' in line:  # the rest is what the model was sent, most of the file
                try:event=json.loads(line)
                except ValueError:event=None
                if isinstance(event,dict) and isinstance(event.get('payload'),dict) and (event.get('type') in ('event_msg','turn_context') or event['payload'].get('type')=='image_generation_call'):
                    if sent_at is not None and codex_pictures.item_of(event).get('type')=='UserMessage':event['sent_at'],sent_at=sent_at,None
                    if begins or ends is not None:event['stands']=(path,offset-begins)  # the file it is in, and where there
                    events.append((offset,event))
            offset+=len(line)
        return events,offset,False


def runs_with(events,since):
    """What the chat runs with after these events, as far as they say it: those written later than ``since``, the last of each."""
    out={}
    for _,event in events:
        q=event['payload'];said=q if event['type']=='turn_context' else q.get('thread_settings') if q.get('type')=='thread_settings_applied' else None
        if isinstance(said,dict) and str(event.get('timestamp') or '')>since:out|=permissions.recorded(said)
    return out


#: What ``source_turn`` says while Codex reviews: the review's turn is the chat's, and its helper's own turn and the words
#: Codex gives it are none of the user's.
REVIEW='review:'


def place(chat,back=None):
    """What reading the file so far left on the chat (its ``source_…``); ``back``: put there again, for a reading that doesn't count."""
    if back is None:return {key:said for key,said in vars(chat).items() if key.startswith('source_')}
    for key in place(chat):delattr(chat,key)
    vars(chat).update(back)


def told(start,event,active,chat,words,pictures=lambda start,event:[]):
    """One event as the chat's actions. ``active``: the id of the turn that runs; ``words``: a call's name, what it gave
    and a thought's words. Codex writes a plan before the words that lead up to it, which end after it does: it waits for them.
    ``pictures``: the files its pictures get when somebody looks at them (codex_pictures.py ``recorded``)."""
    plan=getattr(chat,'source_plan',None);chat.source_plan=None;item=event['payload'].get('item') or {}
    if active and event['payload'].get('type')=='item_completed' and item.get('type')=='Plan' and item.get('text'):
        chat.source_plan={'type':'chat/responsePart','turnId':active,'part':{'kind':'markdown','id':item['id'],'content':item['text']}}
        return [plan] if plan else []
    actions=actions_of(start,event,active,chat,words,pictures(start,event));held=[plan] if plan and plan['turnId']==active else []
    return [*actions,*held] if item.get('type')=='AgentMessage' else [*held,*actions]


def actions_of(start,event,active,chat,words,seen=()):
    q=event['payload'];typ=q.get('type');running=getattr(chat,'source_turn',None);turn=q.get('turn_id') or q.get('turnId')
    reviewing=str(running or '').startswith(REVIEW)
    ended=[{'type':'chat/turnComplete','turnId':active,'duration':int(q.get('duration_ms') or 0)}] if active else []
    if typ in ('task_started','turn_started'):
        if not reviewing:chat.source_turn=turn
        return []
    if typ in ('task_complete','task_completed','turn_aborted'):
        if reviewing and turn and REVIEW+turn!=running:return []  # the helper's turn
        chat.source_turn=None
        return ended if typ!='turn_aborted' else [{'type':'chat/turnCancelled','turnId':active,'duration':int(q.get('duration_ms') or 0)}] if active else []
    recorded_item=codex_pictures.item_of(event);it=recorded_item.get('type')
    if it=='UserMessage':
        if reviewing:return []
        said=codex_pictures.message([{'text':q.get('message')}] if typ=='user_message' else recorded_item.get('content') or [],seen)
        said['text']=reply_words(said['text'])
        tid=turn or running or 'stored-'+str(start)
        if active==tid:  # the user added words while the turn ran
            return [{'type':'chat/responsePart','turnId':active,'part':steered_part(steered_id(recorded_item.get('client_id') or recorded_item.get('id') or 'stored-'+str(start)),said['text'],said.get('attachments'))}]
        return [*ended,{'type':'chat/turnStarted','turnId':tid,'startedAt':event['timestamp'],'message':said}]
    if it=='ImageGeneration':  # said twice in older ones
        if recorded_item.get('id') in (made:=getattr(chat,'source_made',())):return []
        if active and seen:chat.source_made=(*made[-20:],recorded_item.get('id'))
    if active:return shown(start,event,active,recorded_item,words,seen)
    # A turn nobody wrote a message for (the chat was shortened, a review), and a command that ended after its turn did.
    if it=='EnteredReviewMode':chat.source_turn=running=REVIEW+str(turn or start)
    own=turn if turn and running in (turn,REVIEW+turn) else None;tid=own or 'stored-'+str(start)
    if not (it in ('ContextCompaction','EnteredReviewMode') or recorded.live(recorded_item)['type'] in recorded.CALLS):return []
    return [{'type':'chat/turnStarted','turnId':tid,'startedAt':event['timestamp'],'message':{'text':'','origin':{'kind':'systemNotification'}}},
            *shown(start,event,tid,recorded_item,words,seen),*([] if own else [{'type':'chat/turnComplete','turnId':tid,'duration':0}])]


def shown(start,event,active,item,words,seen=()):
    """What one event adds to the turn that runs."""
    q=event['payload'];typ=q.get('type');label,printed,reasoning=words;it=item.get('type')
    part=lambda kind,ident,content,**more:[{'type':'chat/responsePart','turnId':active,'part':{'kind':kind,'id':ident,'content':content,**more}}]
    if typ=='agent_reasoning':
        return part('reasoning','stored-'+str(start),q['text'],startedAt=event['timestamp']) if q.get('text') else []
    if typ=='agent_message':return part('markdown','stored-'+str(start),q.get('message') or '')
    if it=='AgentMessage':
        text='\n'.join(x.get('text','') for x in item.get('content',[]))
        return part('markdown',item['id'],text,**({'_meta':{'saint-elmo/delivery':'async'}} if item.get('delivery')=='async' else {})) if text else []
    if it=='Reasoning':
        text=reasoning(item);return part('reasoning',item['id'],text,startedAt=event['timestamp']) if text else []
    if said:=notices.of_item(recorded.live(item)):return [{'type':'chat/responsePart','turnId':active,'part':said}]
    if item and ((now:=recorded.live(item))['type'] in recorded.CALLS or seen):
        call={'turnId':active,'toolCallId':item['id']};given=tool_words(now);gave=printed(now);content,cut=output(gave)
        done=item.get('status') not in ('failed','declined')
        meta={**(changes_meta(file_changes(now)) if done and now['type']=='fileChange' and isinstance(now.get('changes'),list) else {}),**(found_meta(now.get('results')) if now['type']=='webSearch' else {}),**cut}
        return [{'type':'chat/toolCallStart',**call,'toolName':now['type'],'displayName':label(now),
                 **({'_meta':{'mcpServer':now['server']}} if now['type']=='mcpToolCall' and isinstance(now.get('server'),str) else {})},
                {'type':'chat/toolCallReady',**call,'invocationMessage':given,'toolInput':given,'confirmed':'not-needed'},
                {'type':'chat/toolCallComplete',**call,**({'_meta':meta} if meta else {}),'result':{'success':done,'pastTenseMessage':gave[:300],'content':[*content,*of_result(seen)]}}]
    if typ=='token_count' and isinstance(q.get('info'),dict):
        info=q['info'];u=info.get('last_token_usage') or {}
        room={k:v for k,v in {'contextTokens':u.get('total_tokens'),'contextWindow':info.get('model_context_window')}.items() if v is not None}
        return [{'type':'chat/usage','turnId':active,'usage':{'inputTokens':u.get('input_tokens',0),'outputTokens':u.get('output_tokens',0),'cacheReadTokens':u.get('cached_input_tokens',0),'_meta':room}}]
    return []


class Book:
    """A chat's turns as its actions make them, each action given only what it changes: the reducers go through a state
    whole for every one, which for a long chat takes minutes."""
    def __init__(self,state):
        running=state.get('activeTurn');self.turns=[];self.parts=list(running['responseParts']) if running else []
        self.begun={k:state[k] for k in ('status','modifiedAt')};self.state={**self.begun,'turns':[]}
        if running:self.state['activeTurn']={**running,'responseParts':[]}
    def empty(self):
        """Another file: nothing said before counts."""
        self.turns,self.parts,self.state=[],[],reduce('chat',{**self.begun,'turns':[]},{'type':'chat/truncated'})
    def active(self):return (self.state.get('activeTurn') or {}).get('id')
    def add(self,action):
        kind=action['type'];of_part=kind=='chat/responsePart' or kind.startswith('chat/toolCall')
        if of_part:  # what follows a call's start is about that call
            parts=[] if kind in ('chat/responsePart','chat/toolCallStart') else [self.parts.pop()]
        else:parts=self.parts if kind in ('chat/turnComplete','chat/turnCancelled') else []
        if 'activeTurn' in self.state:self.state['activeTurn']={**self.state['activeTurn'],'responseParts':parts}
        now=reduce('chat',self.state,action)
        if of_part:self.parts+=now['activeTurn']['responseParts']
        elif kind!='chat/usage':self.parts=[]
        self.turns+=now['turns'];self.state={**now,'turns':[]}
        if 'activeTurn' in now:self.state['activeTurn']={**now['activeTurn'],'responseParts':[]}
    def into(self,state,anew):
        """The chat's state with these turns after its own (``anew``: instead of them)."""
        out={k:v for k,v in state.items() if k!='activeTurn'}|{'turns':[*([] if anew else state['turns']),*self.turns]}
        if self.state['modifiedAt']!=self.begun['modifiedAt']:out['modifiedAt']=self.state['modifiedAt']
        out['status']=self.state['status']&~IS_ARCHIVED|state['status']&IS_ARCHIVED  # closed or reopened meanwhile
        if 'activeTurn' in self.state:out['activeTurn']={**self.state['activeTurn'],'responseParts':self.parts}
        return out
