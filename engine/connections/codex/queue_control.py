from __future__ import annotations
import asyncio,time
class QueueControl:
 def __init__(self,b):
  self.b=b;self.host=b.host;self.host.requests['x-saint-elmo/queueResume']=self.resume
 def paused(self,l):return bool(self.host.states[l.channel].get('_meta',{}).get('saint-elmo/queue',{}).get('queuePause'))
 def publish(self,l,reason=None,clear=False):
  s=self.host.states[l.channel];old=s.get('_meta',{}).get('saint-elmo/queue',{});pause=None if clear else ({'reason':reason} if reason else old.get('queuePause'))
  cards={m['id']:{'state':'waiting','position':i,**({'paused':True,'pausedReason':pause['reason']} if pause else {})}for i,m in enumerate(s.get('queuedMessages') or [])}
  waiting=s.get('queuedMessages') or []
  self.host.emit(l.channel,{'type':'x-saint-elmo/queue','queue':{'queuePause':pause,'nextQueuedMessageId':waiting[0]['id'] if waiting else None,'cards':cards}})
 async def resume(self,conn,params):
  l=self.b.lifecycle.owned(params);was=self.paused(l);self.publish(l,clear=True);self.b._next_queued(l);return {'ok':True,'resumed':was}
 async def handle(self,conn,l,action,seq):
  kind=action.get('type');s=self.host.states[l.channel]
  if kind=='chat/turnStarted':self.publish(l,clear=True)
  elif kind=='chat/queuedMessagesReordered':
   ids=[m['id']for m in s.get('queuedMessages') or []];order=action.get('order',[])
   if len(order)!=len(set(order)) or set(ids)!=set(order):self.host.reject(conn,l.channel,action,seq,'Reorder must contain each queued card exactly once.');return True
  elif kind=='chat/pendingMessageSet' and action.get('kind')=='steering':
   if not s.get('activeTurn'):self.host.reject(conn,l.channel,action,seq,'No running turn to steer.');return True
   self.host.accept(conn,l.channel,action,seq);self.publish(l);self.host.spawn(self.steer(l,dict(action),s['activeTurn']['id']));return True
  return False
 async def steer(self,l,action,ahp_turn):
  try:
   end=time.monotonic()+90
   while self.host.states[l.channel].get('activeTurn',{}).get('id')==ahp_turn and l.chat.id not in self.b.app.turn_ids:
    if time.monotonic()>end:raise RuntimeError('Codex has not started this turn.')
    await asyncio.sleep(.01)
   if self.host.states[l.channel].get('activeTurn',{}).get('id')!=ahp_turn:raise RuntimeError('The turn ended before steering arrived; card retained.')
   native=self.b.app.turn_ids[l.chat.id]
   await self.b.app.rpc.call('turn/steer',{'threadId':self.b.app.native[l.chat.id],'expectedTurnId':native,'input':[{'type':'text','text':action['message'].get('text') or ''}]})
   self.host.emit(l.channel,{'type':'chat/pendingMessageRemoved','kind':'steering','id':action['id']});self.publish(l)
  except Exception as exc:self.publish(l,reason=str(exc))
