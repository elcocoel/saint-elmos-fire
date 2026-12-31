from __future__ import annotations
import asyncio,json
from pathlib import Path
from native import BACKGROUND,HOME,STATE,window
from base import AppChat,file_uri,now_iso
import permissions
from files import uri_path
from saint_elmo_kit.host import RpcError,INVALID_PARAMS,PERMISSION_DENIED,NOT_FOUND,SESSION_EXISTS,CONFLICT
#: A chat begun in Fire is called this until its first message, or a person, names it. Its name before Fire 0.2.103, for
#: those still waiting for one.
UNTITLED='New chat';NOT_NAMED=(UNTITLED,'New Codex chat')
class Lifecycle:
 def __init__(self,b):
  self.b=b;self.host=b.host;self.app=b.app;self.created=set()
  self.host.requests['createSession']=self.create
  self.host.requests['disposeSession']=self.dispose
  for name,handler in [('close',self.close),('reopen',self.reopen),('closed',self.closed),('handoffContext',self.handoff)]:self.host.requests['x-saint-elmo/'+name]=handler
 def save_registry(self):
  p=STATE
  (p/'hosted.json').write_text(json.dumps(self.app.native))
  info=dict(self.app.unproven)
  for l in self.b.live.values():
   if not l.chat.read_only and l.chat.id not in self.app.shared:info[l.chat.id]={'title':l.chat.title,'folder':str(l.chat.folder),'config':self.app.configs[l.chat.id],'archived':bool(self.host.states[l.channel]['status']&64),
                                           **({'writable':self.app.writable[l.chat.id]} if self.app.writable.get(l.chat.id) else {})}
  (p/'chat-info.json').write_text(json.dumps(info))
 def owned(self,params,idle=False):
  """``idle``: one Codex began will do too, while no turn runs in it: what is asked needs nobody to take the chat."""
  l=self.b.live.get(params.get('channel','').replace('ahp-session:/','ahp-chat:/'))
  if l is None:raise RpcError(NOT_FOUND,'No such chat.')
  if l.chat.read_only and not (idle and not self.host.states[l.channel].get('activeTurn')):raise RpcError(PERMISSION_DENIED,'Another program owns this chat; read-only here.')
  return l
 async def create(self,conn,params):
  channel=params.get('channel','')
  if not channel.startswith('ahp-session:/'):raise RpcError(INVALID_PARAMS,'Expected session URI.')
  if channel in self.host.states:raise RpcError(SESSION_EXISTS,'Session already exists.')
  if params.get('provider') not in (None,'codex'):raise RpcError(INVALID_PARAMS,'Unsupported provider.')
  cid=channel.split(':/',1)[1]
  import re
  if not re.fullmatch(r'[A-Za-z0-9_.-]{1,160}',cid):raise RpcError(INVALID_PARAMS,'Invalid session id.')
  dirs=params.get('workingDirectories') or []
  if not dirs:raise RpcError(INVALID_PARAMS,'Choose a working directory.')
  folder=uri_path(dirs[0]).resolve()
  if not folder.is_dir():raise RpcError(INVALID_PARAMS,'The working directory does not exist.')
  cfg={'model':self.app.default_model,'effort':self.app.default_effort,'mode':'default','speed':'standard'}
  for k,v in (params.get('config') or {}).items():
   prop=self.app.settings['properties'].get(k)
   if not prop or v not in prop['enum']:raise RpcError(INVALID_PARAMS,'Invalid chat setting.')
   cfg[k]=v
  # The folders named for the chat: added to what the chat may write, never narrowing it.
  writable=[]
  for u in params.get('x-saint-elmo/writableRoots') or []:
   p=uri_path(u).resolve() if isinstance(u,str) else None
   if p is None or not p.is_dir():raise RpcError(INVALID_PARAMS,'A writable folder does not exist.')
   writable.append(str(p))
  if writable and str(folder) not in writable:writable.insert(0,str(folder))
  # The user's default, sandbox and approvals together (permissions.py): Fire's pin (this config), else Orca's agent
  # setting, else Codex's own; a mission's folders are only added to it
  mode,_=permissions.default_mode(cfg.get('permissions'))
  r=await self.app.rpc.call('thread/start',{'cwd':str(folder),'model':cfg['model'],'developerInstructions':BACKGROUND,'threadSource':'user',
   **permissions.thread_args(writable,await window(cid,self.app.rpc,folder),mode=mode,own=getattr(self.app,'own',{}))})
  cfg['permissions']=mode or permissions.chosen(r)
  self.app.native[cid]=r['thread']['id'];self.app.rpc.queues[r['thread']['id']]=asyncio.Queue();self.app.configs[cid]=cfg
  if writable:self.app.writable[cid]=writable
  chat=AppChat(cid,params.get('title') or UNTITLED,folder,check=folder==HOME/'scratch/codex')
  self.app.chats.append(chat);self.b.add(chat);self.host.states['ahp-chat:/'+cid]['config']['values']=cfg;self.created.add(cid);self.save_registry()
  return {}
 async def dispose(self,conn,params):
  l=self.owned(params)
  if l.chat.id not in self.created:raise RpcError(PERMISSION_DENIED,'Only a chat created by this Fire connection may be disposed.')
  if self.host.states[l.channel].get('activeTurn'):raise RpcError(CONFLICT,'Stop the chat before disposing it.')
  await self.app.on_thread(l.chat.id,'thread/archive')
  self.host.remove_session(l.session);self.host.remove_channel(l.session);self.host.remove_channel(l.channel)
  self.b.live.pop(l.channel);self.app.chats.remove(l.chat);self.app.native.pop(l.chat.id);self.app.configs.pop(l.chat.id);self.save_registry();return {}
 async def close(self,conn,params):
  l=self.owned(params,idle=True)
  s=self.host.states[l.channel];stopped=bool(s.get('activeTurn'))
  if stopped:
   if not params.get('stop'):raise RpcError(CONFLICT,'Closing the working chat requires stop=true.')
   task=l.task;tid=s['activeTurn']['id'];self.b._stop(l);self.host.emit(l.channel,{'type':'chat/turnCancelled','turnId':tid,'duration':0})
   if task:await asyncio.gather(task,return_exceptions=True)
  await self.app.archive(l.chat.id,True)
  self.host.emit(l.channel,{'type':'chat/isArchivedChanged','isArchived':True});self.b._status(l);self.b.persist(l);self.save_registry()
  return {'ok':True,'sessionId':l.chat.id,'stopped':stopped}
 async def reopen(self,conn,params):
  l=self.owned(params,idle=True)
  await self.app.archive(l.chat.id,False);self.b.say_lost(l)
  self.host.emit(l.channel,{'type':'chat/isArchivedChanged','isArchived':False});self.b._status(l);self.b.persist(l);self.save_registry()
  return {'ok':True,'sessionId':l.chat.id}
 async def closed(self,conn,params):
  out={}
  for l in self.b.live.values():
   state=self.host.states[l.channel]
   if state['status']&64:
    out.setdefault(str(l.chat.folder),[]).append({'sessionId':l.chat.id,'title':l.chat.title,'agent':'codex','lastActiveAt':state.get('modifiedAt')})
  return {'closed':out}
 async def handoff(self,conn,params):
  l=self.b.live.get(params.get('channel'))
  if l is None:raise RpcError(NOT_FOUND,'No such chat.')
  if l.chat.read_only:await self.b.read_events(l)
  s=self.host.states[l.channel];turns=list(s.get('turns') or [])
  if s.get('activeTurn'):turns.append(s['activeTurn'])
  lines=[]
  for t in turns:
   lines.append('User: '+str(t.get('message',{}).get('text') or ''))
   for p in t.get('responseParts') or []:
    if p.get('kind')=='markdown':lines.append('Codex: '+p.get('content',''))
    elif p.get('kind')=='toolCall':lines.append('Tool: '+str(p['toolCall'].get('invocationMessage') or p['toolCall'].get('toolName') or ''))
  return {'sessionId':l.chat.id,'agent':'codex','agents':['codex'],'title':l.chat.title,'status':'current','capturedText':'\n\n'.join(lines),'workingDirectory':str(l.chat.folder)}
