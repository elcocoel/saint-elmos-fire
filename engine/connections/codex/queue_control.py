from __future__ import annotations
import asyncio,time
from saint_elmo_kit.tool_facts import steered_id,steered_part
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
  l=self.b.lifecycle.owned(params);was=self.paused(l);self.publish(l,clear=True);self.b._next_queued(l,resumed=True);return {'ok':True,'resumed':was}
 async def handle(self,conn,l,action,seq):
  kind=action.get('type');s=self.host.states[l.channel]
  if kind=='chat/turnStarted':self.publish(l,clear=True)
  elif kind=='chat/queuedMessagesReordered':
   ids=[m['id']for m in s.get('queuedMessages') or []];order=action.get('order',[])
   if len(order)!=len(set(order)) or set(ids)!=set(order):self.host.reject(conn,l.channel,action,seq,'Reorder must contain each queued card exactly once.');return True
  elif kind=='chat/pendingMessageSet' and action.get('kind')=='steering':
   if not s.get('activeTurn'):self.host.reject(conn,l.channel,action,seq,'No running turn to steer.');return True
   turn=s['activeTurn']['id'];self.host.accept(conn,l.channel,{**action,'_meta':{'saint-elmo/userItemId':f"{turn}:{steered_id(action['id'])}"}},seq)
   self.publish(l);self.host.spawn(self.steer(l,dict(action),turn));return True
  return False
 async def steer(self,l,action,ahp_turn):
  try:
   end=time.monotonic()+90
   if l.chat.id in self.b.app.holding:self.keep(l,action['id']);return self.publish(l)  # nothing to steer: it goes next
   while self.host.states[l.channel].get('activeTurn',{}).get('id')==ahp_turn and l.chat.id not in self.b.app.turn_ids:
    if time.monotonic()>end:raise RuntimeError('Codex has not started this turn.')
    await asyncio.sleep(.01)
   if self.host.states[l.channel].get('activeTurn',{}).get('id')!=ahp_turn:raise RuntimeError('The turn ended before steering arrived; card retained.')
   native=self.b.app.turn_ids[l.chat.id]
   await self.b.app.rpc.call('turn/steer',{'threadId':self.b.app.native[l.chat.id],'expectedTurnId':native,'clientUserMessageId':action['id'],'input':self.b.app.inputs(action['message'])})
  except Exception as exc:self.keep(l,action['id']);self.publish(l,reason=str(exc))
 def steering(self,l):return [m for m in self.host.states[l.channel].get('queuedMessages') or [] if m.get('kind')=='steering']
 def taken_in(self,l,turn,ident):
  """Codex took steered words into the turn: the user's line shows here. No id (an older Codex names none): the oldest."""
  entry=next((m for m in self.steering(l) if ident in (None,m['id'])),None)
  if entry is None:return
  self.host.emit(l.channel,{'type':'chat/pendingMessageRemoved','kind':'steering','id':entry['id']})
  self.host.emit(l.channel,{'type':'chat/responsePart','turnId':turn,'part':steered_part(steered_id(entry['id']),entry['message'].get('text') or '',entry['message'].get('attachments'))});self.publish(l)
 def keep(self,l,ident=None):
  """Words the turn never took in wait as queued cards, so none are lost."""
  kept=[m for m in self.steering(l) if ident in (None,m['id'])]
  for m in kept:self.host.emit(l.channel,{'type':'chat/pendingMessageSet','kind':'queued','id':m['id'],'message':m['message']})
  if kept:self.publish(l)
