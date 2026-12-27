"""A chat's messages out of the file Codex keeps it in (its rollout), hundreds of megabytes for a long one.

The file is read in a thread, from where the last reading ended. Nobody has the chat open: its turns are put together
there too (``Book``) and come into its state at once. Somebody has it open: each thing is told as an action."""
from __future__ import annotations
import json,os
from asks import tool_words
from saint_elmo_kit.ahp_reducers import IS_ARCHIVED,reduce
from saint_elmo_kit.tool_facts import output

#: How much of a file is read at a time, and how many of its events are told before others have their turn.
PIECE,TOLD=32*1024*1024,20


def piece(path,offset,inode):
    """What stands in the file after ``offset``: its events with their places, where the next piece begins, whether it
    was the last, the file it was, and whether that is another file than ``inode`` (or a shorter one), read from its start."""
    with open(path,'rb') as file:
        stat=os.fstat(file.fileno());anew=inode is not None and (stat.st_ino!=inode or stat.st_size<offset)
        if anew:offset=0
        file.seek(offset);end=offset+PIECE;events=[]
        while offset<end:
            line=file.readline()
            if not line.endswith(b'\n'):return events,offset,True,stat.st_ino,anew
            if b'event_msg' in line:  # the rest is what the model was sent, most of the file
                try:event=json.loads(line)
                except ValueError:event=None
                if isinstance(event,dict) and event.get('type')=='event_msg':events.append((offset,event))
            offset+=len(line)
        return events,offset,False,stat.st_ino,anew


def told(start,event,active,chat,words):
    """One event as the chat's actions. ``active``: the id of the turn that runs; ``words``: a call's and a thought's."""
    q=event['payload'];typ=q.get('type');label,reasoning=words
    ended=[{'type':'chat/turnComplete','turnId':active,'duration':0}] if active else []
    if typ in ('task_started','turn_started'):chat.source_turn=q.get('turn_id') or q.get('turnId')
    elif typ=='user_message':
        tid=q.get('turn_id') or getattr(chat,'source_turn',None) or 'stored-'+str(start)
        return [*ended,{'type':'chat/turnStarted','turnId':tid,'startedAt':event['timestamp'],'message':{'text':q.get('message') or ''}}]
    elif typ=='item_completed' and (q.get('item') or {}).get('type')=='UserMessage':
        text='\n'.join(x.get('text','') for x in q['item'].get('content',[]))
        return [*ended,{'type':'chat/turnStarted','turnId':q.get('turn_id') or 'history','startedAt':event['timestamp'],'message':{'text':text}}]
    if not active:return []
    part=lambda kind,ident,content,**more:[{'type':'chat/responsePart','turnId':active,'part':{'kind':kind,'id':ident,'content':content,**more}}]
    if typ=='agent_reasoning':
        return part('reasoning','stored-'+str(start),q['text'],startedAt=event['timestamp']) if q.get('text') else []
    if typ=='agent_message':return part('markdown','stored-'+str(start),q.get('message') or '')
    if typ=='item_completed':
        item=q.get('item') or {};it=item.get('type')
        if it=='AgentMessage':
            text='\n'.join(x.get('text','') for x in item.get('content',[]))
            return part('markdown',item['id'],text,**({'_meta':{'saint-elmo/delivery':'async'}} if item.get('delivery')=='async' else {})) if text else []
        if it=='Reasoning':
            text=reasoning(item);return part('reasoning',item['id'],text,startedAt=event['timestamp']) if text else []
        if it in ('CommandExecution','McpToolCall'):
            call={'turnId':active,'toolCallId':item['id']};said=tool_words(item);content,cut=output(str(item.get('aggregated_output') or ''))
            return [{'type':'chat/toolCallStart',**call,'toolName':it,'displayName':label(item)},
                    {'type':'chat/toolCallReady',**call,'invocationMessage':said,'toolInput':said,'confirmed':'not-needed'},
                    {'type':'chat/toolCallComplete',**call,**({'_meta':cut} if cut else {}),'result':{'success':True,'pastTenseMessage':'Completed','content':content}}]
    elif typ=='token_count' and isinstance(q.get('info'),dict):
        info=q['info'];u=info.get('last_token_usage') or {}
        room={k:v for k,v in {'contextTokens':u.get('total_tokens'),'contextWindow':info.get('model_context_window')}.items() if v is not None}
        return [{'type':'chat/usage','turnId':active,'usage':{'inputTokens':u.get('input_tokens',0),'outputTokens':u.get('output_tokens',0),'cacheReadTokens':u.get('cached_input_tokens',0),'_meta':room}}]
    elif typ in ('task_complete','task_completed'):return ended
    elif typ=='turn_aborted':return [{'type':'chat/turnCancelled','turnId':active,'duration':0}]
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
