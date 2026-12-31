from __future__ import annotations
import asyncio,time,uuid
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
  elif kind=='chat/pendingMessageSet' and (self.answers(l,action) or action.get('kind')=='steering' or s.get('activeTurn') and self.b.commands.at_once(action['message'].get('text'))):
   answers=action['kind']!='steering';action={**action,'kind':'steering'}
   if not s.get('activeTurn'):self.host.reject(conn,l.channel,action,seq,'No running turn to steer.');return True
   turn=s['activeTurn']['id'];self.host.accept(conn,l.channel,{**action,'_meta':{'saint-elmo/userItemId':f"{turn}:{steered_id(action['id'])}"}},seq)
   self.publish(l);self.host.spawn(self.steer(l,dict(action),turn,answers));return True
  return False
 def answers(self,l,action):
  """Codex asked something and went on: new words of the user's don't wait behind its turn, they answer it."""
  asks=self.b.app.asking.get(l.chat.id)
  if not asks or not asks.waits_for_words() or self.b.commands.waits(action['message'].get('text')) or not self.host.states[l.channel].get('activeTurn') or (action.get('kind')!='steering' and any(m['id']==action['id'] for m in self.host.states[l.channel].get('queuedMessages') or [])):return False
  asks.answered_in_words();return l.chat.id not in self.b.app.holding  # its turn over, they are the next one
 def say(self,l,message):
  """The user's answer to such a question, as words into the running turn; the next turn's when that is over."""
  entry={'type':'chat/pendingMessageSet','kind':'steering','id':'reply-'+uuid.uuid4().hex[:12],'message':message}
  turn=(self.host.states[l.channel].get('activeTurn') or {}).get('id')
  self.host.emit(l.channel,entry)
  if turn and l.chat.id not in self.b.app.holding:self.host.spawn(self.steer(l,entry,turn,answers=True))
  else:self.keep(l,entry['id']);self.b._next_queued(l)  # nothing to add it to: it goes next
 async def steer(self,l,action,ahp_turn,answers=False):
  try:
   end=time.monotonic()+90
   if self.b.commands.at_once(action['message'].get('text')):return await self.at_once(l,action,ahp_turn)
   if l.chat.id in self.b.app.holding or self.b.commands.waits(action['message'].get('text')):self.keep(l,action['id']);return self.publish(l)  # nothing to steer: it goes next
   while self.host.states[l.channel].get('activeTurn',{}).get('id')==ahp_turn and l.chat.id not in self.b.app.turn_ids:
    if time.monotonic()>end:raise RuntimeError('Codex has not started this turn.')
    await asyncio.sleep(.01)
   if self.host.states[l.channel].get('activeTurn',{}).get('id')!=ahp_turn:raise RuntimeError('The turn ended before steering arrived; card retained.')
   native=self.b.app.turn_ids[l.chat.id]
   await self.b.app.on_thread(l.chat.id,'turn/steer',expectedTurnId=native,clientUserMessageId=action['id'],input=await self.b.commands.inputs(l.chat,action['message']))
  except Exception as exc:
   self.keep(l,action['id'])
   if not answers:return self.publish(l,reason=str(exc))
   if not self.host.states[l.channel].get('activeTurn'):self.b._next_queued(l)  # the turn it was for is over: the next one's
 async def at_once(self,l,action,turn):
  """A command Codex takes while it works: the user's line, and what Codex answers."""
  self.taken_in(l,turn,action['id'])
  _,said=await self.b.commands.begin(l.chat,action['message'],None)
  for part in said:
   if (self.host.states[l.channel].get('activeTurn') or {}).get('id')==turn:self.host.emit(l.channel,{'type':'chat/responsePart','turnId':turn,'part':part})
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
