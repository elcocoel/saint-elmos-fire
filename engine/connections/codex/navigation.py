from __future__ import annotations
import socket
from pathlib import Path
from base import file_uri
from saint_elmo_kit.host import RpcError,INVALID_PARAMS,NOT_FOUND
class Navigation:
 def __init__(self,b):
  self.b=b;self.host=b.host
  for name,fn in [('crew',self.crew),('outline',self.outline),('workspaces',self.workspaces),('where',self.where)]:self.host.requests['x-saint-elmo/'+name]=fn
  self.host.requests['fetchTurns']=self.fetch
  self.host.snapshot_view=self.view;self.host.reader=self.reader
 def live(self,p):
  l=self.b.live.get(p.get('channel'))
  if not l:raise RpcError(NOT_FOUND,'No such chat.')
  return l
 async def read(self,p):
  """The chat with all its messages, for what needs them; whoever only looks for the chat takes ``live``."""
  l=self.live(p)
  if l.chat.read_only:await self.b.read_events(l)
  return l
 def reader(self,channel):
  """What has to be read before the chat is shown."""
  l=self.b.live.get(channel)
  idle=lambda:not self.host.states[channel].get('activeTurn')  # Fire's own turn shows itself
  return (lambda:self.b.read_events(l)) if l and (l.chat.read_only or l.chat.id in self.b.app.shared and idle()) else None
 def view(self,conn,channel,state,params):
  count=(params.get('view') or {}).get('turns')
  if isinstance(count,int) and count>=0 and len(state.get('turns') or [])>count:
   turns=state['turns'];end=len(turns)-count
   return {**state,'turns':turns[end:],'turnsNextCursor':f'before:{end}'}
  return state
 async def fetch(self,conn,params):
  l=await self.read(params);cursor=params.get('cursor','')
  if not cursor.startswith('before:'):raise RpcError(INVALID_PARAMS,'Unknown history cursor.')
  end=int(cursor[7:]);turns=self.host.states[l.channel]['turns'];start=max(0,end-50)
  a={'type':'chat/turnsLoaded','turns':turns[start:end]}
  if start:a['turnsNextCursor']=f'before:{start}'
  self.host.emit(l.channel,a);return {}
 async def outline(self,conn,params):
  l=await self.read(params);s=self.host.states[l.channel];turns=list(s['turns'])
  if s.get('activeTurn'):turns.append(s['activeTurn'])
  entries=[]
  for i,t in enumerate(turns):
   reply=''.join(p.get('content','') for p in t.get('responseParts',[]) if p.get('kind')=='markdown')
   entries.append({'itemId':t['id'],'sequence':i,'turnKey':t['id'],'preview':str(t.get('message',{}).get('text') or '')[:200],'imageCount':sum(1 for a in t.get('message',{}).get('attachments',[]) if a.get('displayKind')=='image'),'reply':reply[:200]})
  return {'sessionId':l.chat.id,'entries':entries,'omittedEntries':0}
 @staticmethod
 def parent(t):
  if t.get('parentThreadId'):return t['parentThreadId']
  src=t.get('source',{})
  if isinstance(src,dict):
   sub=src.get('subAgent') or src.get('sub_agent') or {}
   if isinstance(sub,dict):
    spawn=sub.get('thread_spawn') or sub.get('threadSpawn') or sub
    if isinstance(spawn,dict):return spawn.get('parent_thread_id') or spawn.get('parentThreadId')
  return None
 async def crew(self,conn,params):
  l=self.live(params);native=self.b.app.native.get(l.chat.id,l.chat.id);meta=self.b.app.metadata;parent=self.parent(meta.get(native,{}));sections={'managedBy':[],'managing':[],'talkingWith':[]}
  def row(cid,role):
   alias=next((a for a,n in self.b.app.native.items() if n==cid),cid);uri='ahp-session:/'+alias;s=self.host.sessions.get(uri)
   return {'partyKey':uri,'role':role,'label':s['title'] if s else cid,'agentKind':'codex','hostLabel':'Codex','status':(s or {}).get('_meta',{}).get('saint-elmo/status','unknown'),'openTarget':{'kind':'chat','sessionId':uri}}
  if parent:sections['managedBy'].append(row(parent,'manager'))
  for cid,work in self.b.world.children_of(l.chat.id).items():
   child=row(cid,'worker')
   child['status']='unknown' if work['state']=='unverifiable' else work['state']
   child['label']=work.get('title') or child['label']
   if 'chat' not in work:child.pop('openTarget',None)
   sections['managing'].append(child)
  return {'status':'ok','sections':sections}
 def project_for(self,folder):
  app=self.b.app
  named=[t.get('projectId') for t in app.metadata.values() if t.get('cwd')==str(folder) and t.get('projectId') in app.projects]
  if named:return app.projects[named[0]]
  matches=[]
  for project in app.projects.values():
   for root in project.get('roots',[]):
    path=Path(root['path'])
    if folder==path or path in folder.parents:matches.append((len(str(path)),project))
  return max(matches,key=lambda x:x[0])[1] if matches else None
 async def workspaces(self,conn,params):
  folders={str(l.chat.folder) for l in self.b.live.values() if not l.chat.check}
  projects={p['id']:{'id':p['id'],'name':p['name'],**({'path':p['roots'][0]['path']} if p.get('roots') else {})}for p in self.b.app.projects.values()}
  for project in self.b.app.projects.values():
   for root in project.get('roots',[]):folders.add(root['path'])
  workspaces=[]
  for f in sorted(folders):
   project=self.project_for(Path(f));pid=project['id'] if project else f
   if pid not in projects:projects[pid]={'id':pid,'name':Path(f).name or f,'path':f}
   workspaces.append({'id':f,'name':Path(f).name or f,'path':f,'project':pid,'parent':None})
  return {'projects':list(projects.values()),'workspaces':workspaces}
 async def where(self,conn,params):
  l=self.live(params);_,branch=await self.b.files.git(l.chat,'branch','--show-current');_,head=await self.b.files.git(l.chat,'rev-parse','HEAD')
  return {'sessionId':l.chat.id,'machine':socket.gethostname(),'checkout':l.chat.folder.name,'kind':'folder','branch':branch.strip() or None,'head':head.strip() or None,'path':str(l.chat.folder),'worktreeId':str(l.chat.folder)}
