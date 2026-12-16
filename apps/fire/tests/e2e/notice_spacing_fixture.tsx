// Render a specimen of each box through Fire's own transcript and components.
// Keep the real queue/list, file group and disclosure markup in every arrangement.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { OrcaTranscriptPane } from '@elmo/transcript/OrcaConversationTranscript';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { orcaTranscript } from '@elmo/transcript/orca-transcript';
import { OrcaNoticeRow } from '@elmo/transcript/orca/components/native-chat/OrcaNoticeRow';
import { OrcaAgentMessageCard } from '@elmo/transcript/orca/components/native-chat/OrcaAgentMessageCard';
import { OrcaApprovalCard } from '@elmo/transcript/orca/components/native-chat/prompts/OrcaApprovalCard';
import { OrcaQueuedMessageList } from '@elmo/transcript/orca/components/native-chat/queue/OrcaQueuedMessageList';
import { OrcaToolRun } from '@elmo/transcript/orca/components/native-chat/OrcaToolRun';
import { agentMessageOfItem } from '@elmo/transcript/orca/shared/agent-message-presentation';
import { NativeChatImageAttachments } from '@elmo/transcript/orca/components/native-chat/media/images/NativeChatImageAttachments';
import { TurnArtifacts } from '@/shared/transcript-widgets/TurnArtifacts';
import type { Artifact, Turn, SessionRuntimeState } from '@/shared/transcript-widgets/types';

const directory = '/Users/fixture/Library/Application Support/orca/agent-session-attachments/1f2f7ee5-5282-4153-8cda-babeec0885dd';
const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const runtime: SessionRuntimeState = {
  activity: null, progress: null, plan: [{text:'Read the notes', status:'completed'}], usage:null,
  thoughtLog: 'Checking the notes.', subagents:[{id:'helper', phase:'complete', summary:'Ready'}],
  notices:[], unmapped:[], terminalReason:null, identity:null,
};
const turn = (id: string, content: string, operator = false): Turn => ({
  id, content, speaker: operator ? 'operator' : { endpoint:'codex' }, createdAt:'2026-11-20T00:00:00Z', complete:true,
});
const boxes = {
  error: <OrcaNoticeRow notice={{look:'line',tone:'error',text:'Connection failed.',detail:'The connection closed.'}} />,
  notice: <OrcaNoticeRow notice={{look:'line',tone:'notice',text:'The turn was stopped.'}} />,
  plan: <OrcaNoticeRow notice={{look:'plan',tone:null,text:'Review the notes.'}} />,
  diagnostic: <OrcaNoticeRow notice={{look:'details',tone:'warning',text:'View details.',detail:'Provider response'}} />,
  agent: <OrcaAgentMessageCard message={agentMessageOfItem({
    itemId:'worker', kind:'message', orca:{body:{kind:'message',role:'user',blocks:[{type:'text',text:'All checks passed.'}],
      from:{kind:'agent',senders:[{name:'Worker',party:{address:'term_worker'},agent:'codex'}]}}},
  })!} />,
  approval: <OrcaApprovalCard consent={{requestId:'permission',command:'Read the notes?',description:'notes.txt',
    options:[{value:'accept',label:'Allow'},{value:'cancel',label:'Stop'}]}} onAnswer={()=>{}} />,
  queue: <OrcaQueuedMessageList controller={{
    cards:[{messageId:'queued',position:1,state:'waiting',hold:'turn',text:'Check the next page.'}],
    pause:null, queuePending:null, queueCapable:true, clearCapable:true, editCapable:false, isWorking:true,
    pending:()=>null, resume:async()=>true, clear:async()=>true, remove:async()=>{}, steer:async()=>{},
    editor:undefined, edit:()=>{}, steerHead:undefined,
  }} />,
  image: <NativeChatImageAttachments blocks={[{type:'image-ref',path:'/note.png',alt:'note.png'}]} imageSrc={null} />,
  command: <OrcaToolRun defaultOpen items={[{
    itemId:'tool',kind:'tool-call',tool:{name:'exec_command',state:'completed'},
    orca:{body:{kind:'tool-call',callId:'tool',name:'exec_command',state:'completed',
      input:JSON.stringify({cmd:'node scripts/build.mjs '+'--flag '.repeat(30)})}},
  }]} />,
};

const artifacts: Record<string, Artifact> = {
  fileArtifact:{kind:'file',name:'notes.txt',uri:'notes.txt'},
  imageArtifact:{kind:'image',mimeType:'image/png',data:imageData,name:'note.png'},
  diff:{kind:'diff',path:'notes.txt',oldText:'First',newText:'Second'},
  terminal:{kind:'terminal',output:'Ready',exitCode:0},
};
const selectors: Record<string,string> = {
  retry:'.fm-notice-line',reconnect:'.fm-notice-line',error:'.fm-notice-line',notice:'.fm-notice-line',
  plan:'.fm-notice-plan',diagnostic:'.fm-notice-details',agent:'.fm-agent-card',approval:'.fm-approval-card',
  queue:'.fm-queue-box',file:'.fm-file-card',image:'.fm-media-chip',command:'.fm-tool-line-command',
  mission:'.border',activity:'.border',thought:'.border',subagent:'.border',
  ...Object.fromEntries(Object.keys(artifacts).map(name=>[name,'.border'])),
};
export const kinds = Object.keys(selectors);

export function mount() {
  const column = document.querySelector<HTMLElement>('.compact-transcript-content')!;
  const stage = column.cloneNode(false) as HTMLElement;
  column.after(stage);
  column.hidden = true;
  const samples = document.createElement('div');
  samples.hidden = true;
  document.body.append(samples);
  const root = createRoot(samples);
  // The regression uses the production status projection and its real neighbouring turns.
  const items: ItemView[] = [
    {itemId:'before',sequence:1,kind:'message',role:'user',text:'Please check the notes.'},
    ...[1,2].map(i=>{
      const text='Codex is retrying: Reconnecting… '+i+'/5';
      return {itemId:'retry-'+i,sequence:i+1,kind:'status',text,
        orca:{body:{kind:'status',tone:'warning',text,failure:{kind:'providerRetrying'}}}};
    }),
    {itemId:'after',sequence:4,kind:'message',role:'assistant',text:'The notes are ready.'},
  ];
  const rows = [...orcaTranscript(items,'codex',{working:false,seenAt:new Map()}),
    turn('files',`Attached notes. @"${directory}/notes.txt" @"${directory}/review.txt"`,true),
    {...turn('activity','Activity complete.'),runtime}];
  const foot = <>
    <div data-sample="untonedDiagnostic">
      <OrcaNoticeRow notice={{look:'line',tone:null,text:'Provider response',detail:'Additional details'}} />
    </div>
    {Object.entries(boxes).map(([name,element])=><div key={name} data-sample={name}>{element}</div>)}
    {Object.entries(artifacts).map(([name,artifact])=><div key={name} data-sample={name}><TurnArtifacts artifacts={[artifact]} endpoint={null}/></div>)}
  </>;
  flushSync(()=>root.render(<OrcaTranscriptPane turns={rows} items={items} labelFor={()=> 'Codex'} runtimeBySpeaker={{}}
    notices={[]} progress={null} missions={[{name:'Review',status:'scheduled'}]} emptyState={null}
    loadEarlier={null} conversationKey="fixture" foot={foot} />));
  const one = (selector:string) => {
    const el = samples.querySelector<HTMLElement>(selector);
    if (!el) throw Error('Missing fixture element '+selector);
    return el;
  };
  one('details[data-transcript-activity]').setAttribute('open','');
  one('[data-sample="diagnostic"] details').setAttribute('open','');
  one('[data-sample="untonedDiagnostic"] details').setAttribute('open','');
  flushSync(()=>one('[data-sample="command"] .fm-tool-line-button').click());
  const source = new Map<string,HTMLElement>();
  for (const name of Object.keys({...boxes,...artifacts})) {
    const wrap=one(`[data-sample="${name}"]`);
    source.set(name, name === 'command' ? wrap.querySelector('.fm-tool-line-detail')! : wrap.firstElementChild as HTMLElement);
  }
  const fileList=one('[data-rail-item="files"] .fm-text-attachments').cloneNode(true) as HTMLElement;
  fileList.lastElementChild!.remove();
  source.set('file',fileList);
  const mission=one('.compact-transcript-content > .border, .compact-transcript-content > .fm-transcript-box > .border');
  const shell=(el:HTMLElement)=>el.closest<HTMLElement>('.fm-transcript-box') ?? el;
  source.set('mission',shell(mission));
  const panels=[...one('details[data-transcript-activity]').querySelectorAll<HTMLElement>('.mb-6.border')];
  ['activity','thought','subagent'].forEach((name,i)=>source.set(name,shell(panels[i])));
  const firstMessage=one('[data-rail-item="before"]');
  const retry=firstMessage.nextElementSibling as HTMLElement;
  const reconnect=retry.nextElementSibling as HTMLElement;
  source.set('before',firstMessage);
  source.set('retry',retry);
  source.set('reconnect',reconnect);
  source.set('after',reconnect.nextElementSibling as HTMLElement);
  if (!retry.textContent?.includes('Reconnecting… 1/5') || !reconnect.textContent?.includes('Reconnecting… 2/5')) {
    throw Error('Provider retry statuses did not reach consecutive transcript rows');
  }
  source.set('filesNative',one('[data-rail-item="files"]'));
  source.set('commandNative',one('[data-sample="command"] .fm-tool-run'));
  source.set('untonedDiagnostic',one('[data-sample="untonedDiagnostic"] .fm-notice-line'));
  const selector = (name:string)=>selectors[name] ?? '.mb-6';
  function render(names:string[]) {
    stage.style.display='';
    stage.replaceChildren(...names.map(name=>{
      const clone=source.get(name)!.cloneNode(true) as HTMLElement;
      clone.dataset.specimen=name;
      return clone;
    }));
    stage.parentElement!.scrollTop=0;
  }
  function parts() {
    return [...stage.children].map(el=>{
      const frame=el as HTMLElement, name=frame.dataset.specimen!;
      const match=selector(name);
      const face=frame.matches(match) ? frame : frame.querySelector<HTMLElement>(match)!;
      const box=face.getBoundingClientRect();
      return {name,x:box.x,y:box.y,width:box.width,height:box.height};
    });
  }
  // Replay only a row's vertical translation. Pixel comparison still covers every
  // glyph, border, control and background in the complete application window.
  function align(ys:number[]) {
    // Flex prevents adjacent margins from collapsing during this measurement.
    // Normal-flow margins preserve the stacking order of shadows and text.
    stage.style.display='flex';
    stage.style.flexDirection='column';
    ys.forEach((y,i)=>{
      const frame=stage.children[i] as HTMLElement;
      const margin=parseFloat(getComputedStyle(frame).marginTop);
      frame.style.marginTop=(margin+y-parts()[i].y)+'px';
    });
  }
  function fileGaps() {
    render(['filesNative','after']);
    const owner=stage.firstElementChild!;
    const [p,first,last,after]=[owner.querySelector('p')!,...owner.querySelectorAll('.fm-file-card'),stage.lastElementChild!]
      .map(el=>el.getBoundingClientRect());
    return [first.top-p.bottom,last.top-first.bottom,after.top-last.bottom];
  }
  function nestedTrailingGaps() {
    const cases = [
      ['commandNative','.fm-tool-line-command'],
      ['untonedDiagnostic','.fm-notice-details-body'],
    ];
    const gaps = [];
    for(const [name,selector] of cases) for(const next of ['before','after']) {
      render([name,next]);
      const card=stage.firstElementChild!.querySelector(selector)!.getBoundingClientRect();
      const row=stage.lastElementChild!;
      const message=(row.matches('.mb-6') ? row : row.querySelector('.mb-6')!).getBoundingClientRect();
      gaps.push([name+' to '+next,message.top-card.bottom]);
    }
    return gaps;
  }
  function nativeHistory(visible:boolean) {
    stage.style.display='';
    column.hidden=!visible;
    stage.hidden=visible;
  }
  return {render,parts,align,fileGaps,nestedTrailingGaps,nativeHistory};
}
