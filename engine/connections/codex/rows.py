from __future__ import annotations
import time
class Rows:
 def __init__(self,b):
  self.b=b;self.rev={};self.original=b.host.emit;b.host.emit=self.emit;b.host.on_connected=self.connected
 def connected(self,conn):
  conn.send({'jsonrpc':'2.0','method':'x-saint-elmo/homeState','params':self.home_state(True)})
 @staticmethod
 def home_state(ready):
  return {'channel':'ahp-root://','reachable':ready,'text':'Codex is reachable.' if ready else 'Codex is not reachable; the bridge will reconnect.'}
 def emit(self,channel,action,**kwargs):
  env=self.original(channel,action,**kwargs);kind=action.get('type','')
  if channel not in self.b.live or kind.startswith('x-'):return env
  turn=action.get('turnId');s=self.b.host.states[channel];active=s.get('activeTurn') or next((t for t in reversed(s.get('turns',[])) if t['id']==turn),{})
  row=None
  if kind=='chat/turnStarted':row={'itemId':turn+'-user','kind':'message','role':'user','text':action['message'].get('text') or ''}
  elif kind in ('chat/responsePart','chat/delta'):
   pid=action.get('partId') or action.get('part',{}).get('id');part=next((p for p in active.get('responseParts',[]) if p.get('id')==pid),{})
   if part.get('kind')=='markdown':row={'itemId':pid,'kind':'message','role':'assistant','text':part.get('content','')}
  elif kind.startswith('chat/toolCall'):
   callid=action.get('toolCallId');call=next((p['toolCall']for p in active.get('responseParts',[]) if p.get('kind')=='toolCall' and p['toolCall']['toolCallId']==callid),{})
   if call:row={'itemId':callid,'kind':'tool-call','text':str(call.get('invocationMessage') or call.get('displayName') or ''),'tool':{'name':call.get('toolName'),'state':call.get('status'),'summary':call.get('result',{}).get('pastTenseMessage')}}
   if kind=='chat/toolCallReady' and action.get('options'):
    row['kind']='approval';row['approval']={'title':action.get('confirmationTitle'),'detail':action.get('toolInput'),'options':action['options'],'state':'waiting'}
  elif kind in ('chat/turnComplete','chat/turnCancelled','chat/error'):
   row={'itemId':str(turn)+'-turn','kind':'turn','turn':{'state':active.get('state') or kind.split('/')[-1]},'text':action.get('part',{}).get('error',{}).get('message','')}
  elif kind=='chat/inputRequested':row={'itemId':action['request']['id'],'kind':'question','text':'\n'.join(q.get('message','')for q in action['request'].get('questions',[])) or action['request'].get('message','')}
  if row:
   key=(channel,row['itemId']);self.rev[key]=self.rev.get(key,0)+1;row.update(revision=self.rev[key],observedAt=int(time.time()*1000),turnItemId=turn)
   self.original(channel,{'type':'x-saint-elmo/item','item':row})
  return env
