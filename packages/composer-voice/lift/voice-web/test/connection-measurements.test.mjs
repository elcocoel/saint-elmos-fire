import test from 'node:test';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';
async function module(){assert.ok(existsSync(new URL('../src/connection-measurements.ts',import.meta.url)),'connection measurements missing');return import('../src/connection-measurements.ts')}
test('close survives failed HTTP flush and capture recovery crosses socket replacement',async()=>{
 const {ConnectionMeasurements}=await module();let now=0,works=false,batches=[];const d=new ConnectionMeasurements(()=>now,()=>1000+now/1000,()=>false);d.send=async batch=>{if(!works)throw Error('offline');batches.push(batch)};
 const a=d.probe(()=> 'private-conversation');a.attempt();now=5;a.open();now=10;a.received();now=20;a.close({code:1006,was_clean:false,deliberate:false,reason:'PRIVATE'});
 await d.flush();assert.ok(d.pending.length);const b=d.probe(()=> 'private-conversation');now=100;b.attempt();b.open();now=150;b.captureReady();now=170;b.received();now=200;d.playbackStarted('private-conversation');works=true;await d.flush();
 await d.flush();
 const events=batches.flat();assert.equal(events.find(e=>e.event==='capture_ready').recovery_ms,130);assert.equal(events.find(e=>e.event==='playback_started').recovery_ms,180);assert.equal(events.find(e=>e.event==='socket_closed').last_receive_ms,10);assert.ok(!JSON.stringify(events).includes('PRIVATE'));assert.ok(!JSON.stringify(events).includes('private-conversation'));assert.equal(d.pending.length,0);
});
test('deliberate stops do not count as interruption recovery and the queue is bounded',async()=>{
 const {ConnectionMeasurements}=await module();const d=new ConnectionMeasurements(()=>0,()=>1000,()=>false);const p=d.probe(()=> 'x');p.attempt();p.open();p.close({deliberate:true});const q=d.probe(()=> 'x');q.attempt();q.captureReady();assert.equal(d.pending.find(e=>e.event==='capture_ready').recovery_ms,undefined);
 for(let i=0;i<300;i++)q.credential('credential_accepted');assert.equal(d.pending.length,128);assert.ok(d.dropped>0);d.reset();assert.equal(d.pending.length,0);
});
test('retrying the same events preserves their deduplication identity',async()=>{
 const {ConnectionMeasurements}=await module();const d=new ConnectionMeasurements();const p=d.probe(()=> 'x');p.attempt();let ids=[];d.send=async batch=>{ids.push(batch[0].event_id);if(ids.length===1)throw Error('lost acknowledgement')};await d.flush();await d.flush();assert.equal(ids[0],ids[1]);
});

test('repeated flaps preserve the interruption clock and retired probes cannot leak across reset',async()=>{
 const {ConnectionMeasurements}=await module();let now=0;const d=new ConnectionMeasurements(()=>now,()=>1000,()=>false);
 const a=d.probe(()=> 'x');a.attempt();a.open();now=10;a.close({deliberate:false,code:1006});
 const b=d.probe(()=> 'x');now=20;b.attempt();b.open();now=30;b.close({deliberate:false,code:1006});
 const c=d.probe(()=> 'x');now=40;c.attempt();c.open();now=50;c.captureReady();
 assert.equal(d.pending.find(e=>e.event==='capture_ready').recovery_ms,40);
 d.reset();c.received();c.close({deliberate:false});assert.equal(d.pending.length,0);
});
test('a renamed local key retires the old playback association',async()=>{
 const {ConnectionMeasurements}=await module();const d=new ConnectionMeasurements();let key='old';const a=d.probe(()=>key);a.attempt();a.open();a.close({deliberate:false});
 const b=d.probe(()=>key);b.attempt();b.open();key='new';b.received();d.playbackStarted('new');
 assert.equal(d.pending.filter(e=>e.event==='playback_started').length,1);
 d.playbackStarted('old');assert.equal(d.pending.filter(e=>e.event==='playback_started').length,1);
});

test('repeated overflow survives failed delivery and lost acknowledgements without losing or double-counting observations', async () => {
 const { ConnectionMeasurements } = await module();
 const d = new ConnectionMeasurements(() => 0, () => 1000, () => false);
 const p = d.probe(() => 'private-key');
 const received = new Map();
 const attempts = [];
 let mode = 'offline', generated = 0;
 const produce = count => {
  for (let i = 0; i < count; i++) {
   p.credential('credential_accepted');
   generated++;
   assert.ok(d.pending.length <= 128);
  }
 };
 d.send = async batch => {
  assert.ok(batch.length <= 32);
  attempts.push(structuredClone(batch));
  if (mode === 'offline') throw Error('HTTP unavailable');
  // Same event-id admission rule as Store.ingest; delivery can succeed while its reply is lost.
  for (const event of batch) {
   if (received.has(event.event_id)) assert.deepEqual(event, received.get(event.event_id));
   else received.set(event.event_id, structuredClone(event));
  }
  if (mode === 'lost-ack') throw Error('acknowledgement lost');
 };
 produce(301); // 173 observations overwritten before the first delivery attempt.
 assert.equal(d.dropped, 173);
 await d.flush();
 for (let i = 0; i < 3; i++) {
  produce(200);
  await d.flush();
 }
 mode = 'lost-ack';
 await d.flush();
 produce(200);
 await d.flush();
 mode = 'recovered';
 for (let i = 0; i < 10; i++) await d.flush();
 const events = [...received.values()];
 const reports = events.filter(e => e.event === 'client_buffer_dropped');
 const retained = events.filter(e => e.event !== 'client_buffer_dropped').length;
 assert.equal(retained + reports.reduce((sum, e) => sum + e.count, 0), generated,
  'every generated observation is either received once or accounted for as dropped');
 assert.ok(reports.some(e => e.count === 173), 'the original loss report survives later queue overwrites');
 for (const retry of attempts.slice(1, 7)) assert.deepEqual(retry, attempts[0], 'retry payload and identity stay fixed');
 assert.equal(d.pending.length, 0);
 assert.equal(d.dropped, 0);
 const sent = attempts.length;
 await d.flush();
 assert.equal(attempts.length, sent, 'acknowledged losses are not reported again');
});

test('overflow while HTTP is in flight does not count acknowledged observations as lost', async () => {
 const { ConnectionMeasurements } = await module();
 const d = new ConnectionMeasurements();
 const p = d.probe(() => 'x');
 for (let i = 0; i < 128; i++) p.credential('credential_accepted');
 const received = new Map();
 let acknowledge;
 d.send = batch => {
  for (const e of batch) received.set(e.event_id, e);
  return new Promise(resolve => { acknowledge = resolve; });
 };
 const flushing = d.flush();
 for (let i = 0; i < 300; i++) p.credential('credential_accepted');
 assert.equal(d.pending.length, 128);
 await d.flush(); // Concurrent flush is a no-op.
 acknowledge();
 await flushing;
 d.send = async batch => { for (const e of batch) received.set(e.event_id, e); };
 for (let i = 0; i < 10; i++) await d.flush();
 assert.equal([...received.values()].reduce((sum, e) => sum + (e.event === 'client_buffer_dropped' ? e.count : 1), 0), 428);
 assert.equal(d.pending.length, 0);
 assert.equal(d.dropped, 0);
});

test('reset retires an unacknowledged loss report and ignores its late acknowledgement', async () => {
 const { ConnectionMeasurements } = await module();
 const d = new ConnectionMeasurements();
 const old = d.probe(() => 'old');
 for (let i = 0; i < 301; i++) old.credential('credential_accepted');
 let acknowledge;
 d.send = () => new Promise(resolve => { acknowledge = resolve; });
 const flushing = d.flush();
 d.reset();
 const fresh = d.probe(() => 'new');
 fresh.attempt();
 const received = [];
 d.send = async batch => received.push(...batch);
 acknowledge();
 await flushing;
 await d.flush();
 assert.deepEqual(received.map(e => e.event), ['socket_attempt']);
 assert.equal(d.pending.length, 0);
 assert.equal(d.dropped, 0);
});
