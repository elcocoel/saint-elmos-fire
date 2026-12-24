from __future__ import annotations
import asyncio,contextlib,json,logging,os,re,signal,time,uuid
from pathlib import Path
from contextlib import aclosing
import base
from fire_engine.store_watch import REPAIR_S, store_changes
from native import RPC,BACKGROUND,HOME,STATE,window
from files import Files,uri_path
from lifecycle import Lifecycle,UNTITLED
from navigation import Navigation
from queue_control import QueueControl
from background import Background
from rows import Rows
from section_settings import SectionSettings
from world import PROJECT_SCHEME, SECTIONS, World, approval_choices
import permissions
from base import ROOT,AppChat,Bridge,Host,registry,now_iso,file_uri
from saint_elmo_kit import helper_chats
from saint_elmo_kit.kit_platform import lock_exclusive,unix_sockets
from saint_elmo_kit.plain_error import plain_error
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.tool_facts import output,patch_change

#: The Codex chat the user pasted Fire's setup message into, when there was one (the entry's setup.chat): listed
#: read-only and always followed. None for a connection Fire made itself.
SETUP=None
CODEX_HOME = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser().resolve()
ROLLOUT_ROOTS = {"sessions", "archived_sessions"}
ROLLOUT_ID = re.compile(r"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$")

#: The chat earlier versions made by themselves when they connected: kept only where the person used it. (Their hidden
#: "Fire check" chat, codex-check, isn't made or followed any more.)
TALK,TALK_TITLE='codex-talk','Talk to Codex'
#: A used chat whose thread Codex no longer has: what the chat says, and the choice a send brings up.
LOST="Codex no longer has this conversation."
LOST_NOTICE=LOST+" Your messages stay here. To start a new one, send a message."
LOST_CHOICES=[{'id':'new','label':'Start a new one','kind':'approve','group':0},{'id':'no','label':'Not now','kind':'deny','group':0}]

#: Which threads are Codex's own work and no chat of the user (saint_elmo_kit/helper_chats.py, Orca's rule).
MARKS=helper_chats.marks(Path(__file__).with_name('helper-chats.json'))
#: What Codex's list is asked for, in this order: a list with the helpers in it is mostly theirs, and the user's chats came after them.
BEGUN_BY=(['cli','vscode','exec','appServer','unknown'],['subAgent'])
#: What Codex only does to a thread it has open.
NEEDS_THREAD=('chat/configChanged','session/titleChanged','chat/isArchivedChanged')

def origin(path):
    """What a thread's file says it is, in its first ``session_meta``: ``source``, ``thread_source`` (Orca reads the same line)."""
    try:
        with open(path,encoding='utf-8') as file:
            for line in (file.readline(4_000_000) for _ in range(5)):
                entry=json.loads(line)
                if entry.get('type')=='session_meta':
                    return {key:entry['payload'][key] for key in ('source','thread_source','threadSource') if key in entry['payload']}
    except (OSError,ValueError,AttributeError,KeyError,TypeError):pass
    return None

def markings(thread,said):
    """What tells one of Codex's helpers: ``said`` by the thread's own file, else by the list. ``work``: what kind of subagent it is."""
    source=said.get('source') or thread.get('source')
    work=next(iter(source.values())) if isinstance(source,dict) and len(source)==1 else None
    return {'source':source,'work':work,'threadSource':thread.get('threadSource') or said.get('thread_source') or said.get('threadSource')}

class CodexApp:
    agent='codex';name='Codex';version='unknown'
    models=[];default_model=None;default_effort=None
    settings={'type':'object','properties':{}}
    def __init__(self,entry):
        global SETUP
        self.entry=entry;self.writable={};self.shared=set();self.own_turns=set();self.writing=set();self.paths={};self.chats=[];self.rpc=RPC();self.native={};self.turn_ids={};self.configs={};self.locks={};self.metadata={};self.projects={};self.unlisted=set()
        #: used chats Codex has no thread for any more: their messages stay, and nothing is sent until the person chooses
        #: a new conversation (start_over)
        self.lost=set();self.started_over=lambda cid:None
        #: threads that are no chat of the user -> the thread whose row they hang under, or None; what each thread's first line said; and thread -> (when, is it Orca's own run)
        self.helpers={};self.origins={};self.runs={}
        #: chats whose thread Codex hasn't opened again yet (attached), with what chat-info.json says of them; and those
        #: only Codex can tell are used at all (not listed until it has)
        self.unattached={};self.unproven={};self.attaching={};self.on_attached=lambda cid:None
        setup=(entry or {}).get('setup');SETUP=setup.get('chat') if isinstance(setup,dict) and setup.get('chat') else None
        for p in (CODEX_HOME/'sessions').glob('**/*'+SETUP+'.jsonl') if SETUP else ():
            q=json.loads(p.open().readline())['payload'];self.paths[SETUP]=p
            self.chats.append(AppChat(SETUP,'Connect yourself to Fire',Path(q['cwd']),read_only=True))
    async def start(self):
        await self.rpc.start()
        found=re.search(r'(\d+\.\d+\.\d+[\w.+-]*)',str((self.rpc.info or {}).get('userAgent') or ''))
        if found:self.version=found.group(1)
        models=[m for m in (await self.rpc.call('model/list',{}))['data'] if not m.get('hidden')]
        self.models=[{'id':m['model'],'name':m['displayName']} for m in models]
        # The user's own Codex settings decide the chats this bridge starts, as in Codex itself: the config's model and
        # effort, else the model list's default and that model's own default effort
        own=await permissions.users_config(self.rpc)
        ids=[m['model'] for m in models]
        self.default_model=own.get('model') if own.get('model') in ids else next((m['model'] for m in models if m.get('isDefault')),ids[0] if ids else None)
        efforts=list(dict.fromkeys(e['reasoningEffort'] for m in models for e in m.get('supportedReasoningEfforts') or [] if e.get('reasoningEffort'))) or ['low','medium','high','xhigh','max']
        chosen=next((m for m in models if m['model']==self.default_model),{})
        self.default_effort=own.get('model_reasoning_effort') if own.get('model_reasoning_effort') in efforts else chosen.get('defaultReasoningEffort') if chosen.get('defaultReasoningEffort') in efforts else efforts[0]
        self.settings={'type':'object','properties':{
            'model':{'type':'string','title':'Model','enum':[m['id'] for m in self.models],'chatMutable':True,'default':self.default_model},
            'effort':{'type':'string','title':'Effort','enum':efforts,'chatMutable':True,'default':self.default_effort},
            'mode':{'type':'string','title':'Mode','enum':['default','plan'],'chatMutable':True,'default':'default'},
            'speed':{'type':'string','title':'Speed','enum':['standard','fast'],'chatMutable':True,'default':'standard'},
            'permissions':None}}
        # The user's default, sandbox and approvals together (permissions.py): Orca's agent setting when Orca is here,
        # else Codex's own (Codex Desktop's saved mode); Fire's pin comes with each new chat (createSession's config)
        self.own=own;self.default_mode,source=permissions.default_mode()
        logging.info('Codex permissions default: %s (from %s)',self.default_mode or "Codex's own config",source)
        self.settings['properties']['permissions']=permissions.setting(self.default_mode)
        f=STATE/'hosted.json'
        owned=json.loads(f.read_text()) if f.exists() else {}
        ip=STATE/'chat-info.json';info=json.loads(ip.read_text()) if ip.exists() else {}
        if permissions.migrate(STATE):  # saved while the bridge forced 'untrusted': the user's own setting instead
            for cid,v in info.items():
                if (v.get('config') or {}).get('permissions')=='untrusted':v['config'].pop('permissions')
        for cid,v in info.items():  # a value of the old approvals-only setting: the user's default instead
            if (v.get('config') or {}).get('permissions') not in permissions.MODES:(v.get('config') or {}).pop('permissions',None)
        # Only the chats the person has here: connecting starts no thread. Threads Fire once made and nobody used stay in
        # Codex and out of Fire's list, until someone writes in them there (remember_thread).
        up=STATE/'unlisted.json';self.unlisted=set(json.loads(up.read_text())) if up.exists() else set()
        check=owned.pop('codex-check',None);info.pop('codex-check',None)
        made={check} if check else set()
        if TALK in owned and TALK not in info:info[TALK]={'title':TALK_TITLE,'folder':str(HOME/'workspaces/codex')}
        for cid,v in list(info.items()):
            folder=Path(v['folder'])
            folder.mkdir(parents=True,exist_ok=True,mode=0o700)
            # Codex applies the user's own settings (sandbox, approvals); a mission chat writes in its mission's folders
            # only (permissions.py)
            self.writable[cid]=v.get('writable') or []
            self.configs[cid]=v.get('config') or {'model':self.default_model,'effort':self.default_effort}
            self.configs[cid].setdefault('mode','default');self.configs[cid].setdefault('speed','standard')
            if self.configs[cid].get('permissions') or self.default_mode:self.configs[cid].setdefault('permissions',self.default_mode)
            if cid in owned:self.native[cid]=owned[cid];self.rpc.queues[owned[cid]]=asyncio.Queue()
            if cid in owned and v.get('archived'):self.configs[cid].setdefault('permissions',permissions.chosen({}))
            else:self.unattached[cid]=v
            if cid==TALK and v['title']==TALK_TITLE and not v.get('archived') and not self.written(cid):self.unproven[cid]=v
            else:self.chats.append(AppChat(cid,v['title'],folder))
        self.unlist(made)
    def unlist(self,threads):
        if threads-self.unlisted:
            up=STATE/'unlisted.json'
            self.unlisted|=threads;up.write_text(json.dumps(sorted(self.unlisted)));up.chmod(0o600)
    async def attached(self,cid):
        """Codex has this chat's thread open again. Connecting waits for none of them; what needs the thread waits here,
        for its own one only. Raises what Codex said; the next call asks again."""
        while cid in self.unattached:
            task=self.attaching.get(cid)
            if task is None:
                task=self.attaching[cid]=asyncio.create_task(self._attach(cid))
                task.add_done_callback(lambda _:self.attaching.pop(cid,None))
            await asyncio.shield(task)
    async def _attach(self,cid):
        v=self.unattached[cid];cfg=self.configs[cid];folder=Path(v['folder']);mode=cfg.get('permissions')
        args={'model':cfg.get('model') or self.default_model,'cwd':str(folder),'developerInstructions':BACKGROUND,
              **permissions.thread_args(self.writable[cid],await window(cid,self.rpc,folder),mode=mode,own=self.own)}
        r=None
        if cid in self.native:
            try:r=await self.rpc.call('thread/resume',{'threadId':self.native[cid],**args})
            except RuntimeError as exc:
                if 'no rollout found' not in str(exc):raise
                if self.written(cid):self.lost.add(cid);r={'thread':{'id':self.native[cid]}}  # never a new thread behind old messages
        if cid in self.unproven:  # Fire has no message in it; Codex knows whether anyone wrote there (no rollout, no preview: nobody)
            thread=(r or {}).get('thread') or {}
            if r is None or thread.get('preview')=='' and not thread.get('turns'):
                if r is not None:
                    self.unlist({self.native[cid]})
                    with contextlib.suppress(Exception):await self.rpc.call('thread/unsubscribe',{'threadId':self.native[cid]})
                for kept in (self.unattached,self.unproven,self.native,self.configs,self.writable):kept.pop(cid,None)
                return
            del self.unproven[cid];self.chats.append(AppChat(cid,v['title'],folder))
        if r is None:
            r=await self.rpc.call('thread/start',args);self.native[cid]=r['thread']['id']
            self.rpc.queues[self.native[cid]]=asyncio.Queue()
        cfg.setdefault('permissions',permissions.chosen(r))
        self.unattached.pop(cid,None);self.on_attached(cid)
    @staticmethod
    def written(cid):
        """Whether Fire's own record of this chat holds a message."""
        try:kept=json.loads((STATE/('history-'+cid+'.json')).read_text())
        except FileNotFoundError:return False
        except (OSError,ValueError):return True  # unreadable is no proof that it is empty
        return any(kept.get(k) for k in ('turns','activeTurn','queuedMessages','steeringMessage'))
    async def read_projects(self):
        cursor=None;projects={}
        while True:
            r=await self.rpc.call('project/list',{'limit':100,'cursor':cursor})
            projects.update({p['id']:p for p in r['data']});cursor=r.get('nextCursor')
            if not cursor:break
        self.projects=projects
    async def catalogue(self):
        """The app's own chats, page by page: each page's new ones as soon as it is read, the subagents after the user's own
        and the archived after the others."""
        for archived,kinds in ((archived,kinds) for archived in (False,True) for kinds in BEGUN_BY):
            cursor=None
            while True:
                r=await self.rpc.call('thread/list',{'limit':100,'archived':archived,'cursor':cursor,'modelProviders':[],'sourceKinds':kinds})
                yield [chat for t in await self.chats_in(r['data']) if (chat:=self.remember_thread(t,archived))]
                cursor=r.get('nextCursor')
                if not cursor:break
    async def chats_in(self,threads):
        """The user's chats among them, and the helpers that work for a chat or are here already: those are no rows of their
        own (``helpers``). ``thread/list`` leaves out who began a thread; its first line says it."""
        unread={t['id']:t['path'] for t in threads if t.get('path') and t['id'] not in self.origins}
        if unread:self.origins.update(await asyncio.to_thread(lambda:{ident:said for ident,path in unread.items() if (said:=origin(path))}))
        mine={SETUP,*self.native.values()};here={chat.id for chat in self.chats};out=[]
        for t in threads:
            ident,parent=t['id'],Navigation.parent(t);marks=markings(t,self.origins.get(ident,{}))
            helper=ident not in mine and (MARKS(marks) or await self.a_run(t))
            if helper:self.helpers[ident]=parent if MARKS.hangs(marks) else None
            else:self.helpers.pop(ident,None)
            if not helper or ident in here or parent:out.append(t)
        return out
    def mark(self,ident):
        """What the chat's ``_meta`` says of it: the session it hangs under, True for another helper, False for a chat."""
        if ident not in self.helpers:return False
        parent=self.helpers[ident]
        return 'ahp-session:/'+next((alias for alias,native in self.native.items() if native==parent),parent) if parent else True
    async def a_run(self,thread):
        """One of Orca's own naming or dictation runs, that nobody went on with."""
        ident,first,when=thread['id'],thread.get('preview') or '',thread.get('updatedAt')
        if not helper_chats.may_be_a_run(first):return False
        if self.runs.get(ident,(None,))[0]!=when or when is None:
            try:turns=(await self.rpc.call('thread/read',{'threadId':ident,'includeTurns':True}))['thread']['turns']
            except (RuntimeError,TimeoutError,KeyError):return False
            kinds=[item.get('type') for turn in turns for item in turn['items']]
            mine=kinds.count('userMessage')
            self.runs[ident]=(when,helper_chats.is_a_run(first,mine,mine+kinds.count('agentMessage')))
        return self.runs[ident][1]
    def remember_thread(self, thread, archived, *, path=None):
        thread_id = thread['id']
        if thread_id in self.unlisted and not thread.get('preview'):
            return None
        self.metadata[thread_id] = {**thread, 'archived': archived}
        if path is not None or thread.get('path'):
            self.paths[thread_id] = path or Path(thread['path'])
        if thread_id in self.native.values() or any(chat.id == thread_id for chat in self.chats):
            return None
        folder = Path(thread.get('cwd') or str(Path.home()))
        chat = AppChat(thread_id, thread.get('name') or (thread.get('preview') or 'Codex chat')[:80],
                       folder, check=folder == HOME / 'scratch/codex', read_only=True)
        self.chats.append(chat)
        return chat
    def list_chats(self):return self.chats
    async def thread_args(self,cid,mode=None,folder=None):
        """thread/start and thread/resume's sandbox and approvals for this chat (its mode, its mission's folders added),
        with Fire's window tools: permissions.py."""
        mode=mode or (self.configs.get(cid) or {}).get('permissions') or self.default_mode
        if folder is None:
            folder=next((chat.folder for chat in self.chats if chat.id==cid),None)
        return permissions.thread_args(self.writable.get(cid),await window(cid,self.rpc,folder),mode=mode,own=getattr(self,'own',{}))
    approval_choices=[{'id':'accept','label':'Accept','kind':'approve','group':0},
                      {'id':'acceptForSession','label':'Accept for session','kind':'approve','group':1},
                      {'id':'decline','label':'Decline','kind':'deny','group':0},
                      {'id':'cancel','label':'Cancel','kind':'deny','group':1}]
    async def start_over(self,chat):
        """The person chose a new conversation for a chat Codex lost: a new thread, with the chat's own settings."""
        r=await self.rpc.call('thread/start',{'model':self.configs[chat.id]['model'],'cwd':str(chat.folder),
            'developerInstructions':BACKGROUND,**(await self.thread_args(chat.id))})
        self.rpc.queues.pop(self.native[chat.id],None)
        self.native[chat.id]=r['thread']['id'];self.rpc.queues[r['thread']['id']]=asyncio.Queue()
        self.lost.discard(chat.id);self.started_over(chat.id)
    async def archive(self,cid,archived):
        """Close or reopen the chat's thread. One Codex no longer has closes and reopens here alone."""
        if archived:  # closing needs no open thread
            with contextlib.suppress(Exception):await self.attached(cid)
            self.unattached.pop(cid,None)
        else:await self.attached(cid)
        if cid in self.lost:return
        try:
            await self.rpc.call('thread/archive' if archived else 'thread/unarchive',{'threadId':self.native[cid]})
            if not archived:await self.rpc.call('thread/resume',{'threadId':self.native[cid],**(await self.thread_args(cid))})
        except RuntimeError as exc:
            if not re.search('no (archived )?rollout found',str(exc)) or not self.written(cid):raise
            self.lost.add(cid)
    async def turn(self,chat,text,ask):
        async with self.locks.setdefault(chat.id,asyncio.Lock()):
            await self.attached(chat.id)
            if chat.id in self.lost:
                call='new-conversation-'+uuid.uuid4().hex[:8];detail="It won't know the messages above."
                yield {'tool':call,'name':'New conversation','input':detail,'state':'running','approval':True}
                if await ask({'tool':call,'title':LOST+' Start a new one?','input':detail,'options':LOST_CHOICES})!='new':
                    yield {'tool':call,'state':'denied','result':'Not started'}
                    raise RuntimeError(LOST+' Your message was not sent.')
                await self.start_over(chat)
                yield {'tool':call,'state':'done','result':'Started'}
            shared=chat.id in self.shared
            if shared:await self.take(chat)
            try:
                async for event in self._turn(chat,text,ask):yield event
            finally:
                if shared:
                    self.writing.discard(chat.id)
                    # let the thread go, so the Codex app or CLI can write it again (Codex frees it ~60 s later)
                    with contextlib.suppress(Exception):await self.rpc.call('thread/unsubscribe',{'threadId':self.native[chat.id]})
    async def take(self,chat):
        """An app's own thread (shared with the Codex app/CLI): Fire takes it for one turn, as Codex allows one writer
        at a time; resuming also reloads every turn the other program wrote since."""
        self.writing.add(chat.id)
        try:r=await self.rpc.call('thread/resume',{'threadId':self.native[chat.id],**(await window(chat.id,self.rpc,chat.folder))})  # its own settings
        except RuntimeError as exc:
            self.writing.discard(chat.id)
            if 'active writer' in str(exc):
                raise RuntimeError('Another program has this Codex chat open and writing right now (Codex allows one '
                                   'writer at a time). Send again once it is idle there. Codex: '+str(exc)) from None
            raise
        if r.get('thread',{}).get('path'):self.paths[chat.id]=Path(r['thread']['path'])
        return r
    async def _turn(self,chat,text,ask):
        message=text if isinstance(text,dict) else {'text':text};text=message.get('text') or '';inputs=[{'type':'text','text':text}]
        named=[]
        for att in message.get('attachments') or []:
            path=self.files._inside(uri_path(att['uri']))
            if not path.is_file():raise ValueError(f'{path.name} is no longer there. Attach it again.')
            image=(att.get('contentType') or '').startswith('image/') or att.get('displayKind')=='image'
            # As Codex's own app sends them: each file named with its path (Codex opens it itself), an image also as
            # localImage, so the model sees it
            named.append(f'## {att.get("label") or path.name}: {path}'+('\nImage attachment: true' if image else ''))
            if image:inputs.append({'type':'localImage','path':str(path)})
        if named:inputs.insert(1,{'type':'text','text':'# Files mentioned by the user:\n\n'+'\n\n'.join(named)+'\n'})
        tid=self.native[chat.id];q=self.rpc.queues[tid];cfg=self.configs[chat.id]
        while not q.empty():q.get_nowait()
        start=asyncio.create_task(self.rpc.call('turn/start',{'threadId':tid,'input':inputs,
            'model':cfg['model'],'effort':cfg['effort'],
            **({} if chat.id in self.shared else permissions.turn_args(cfg.get('permissions'))),
            'serviceTier':'priority' if cfg.get('speed')=='fast' else 'default',
            'collaborationMode':{'mode':cfg.get('mode','default'),'settings':{'model':cfg['model'],'reasoning_effort':cfg['effort']}}}))
        tools=set();edits={};native_turn=None;completed=False
        try:
            r=await asyncio.shield(start);native_turn=r['turn']['id'];self.turn_ids[chat.id]=native_turn;self.own_turns.add(native_turn)
            while True:
                d=await q.get();m=d.get('method','');p=d.get('params',{});item=p.get('item',{});it=item.get('type')
                if it=='fileChange' and item.get('changes'):edits[item['id']]=file_changes(item)
                if 'id' in d:
                    if m=='item/tool/requestUserInput':
                        future=asyncio.get_running_loop().create_future();yield {'question':p,'answer':future}
                        answers=await future;await self.rpc.send({'id':d['id'],'result':{'answers':answers}})
                    elif m=='item/permissions/requestApproval':
                        call=p['itemId']+'-permissions';detail=(p.get('reason') or 'Additional permissions')+'\n'+json.dumps(p['permissions'],indent=2)
                        tools.add(call);yield {'tool':call,'name':'permissions','label':'Permissions','input':detail,'state':'running','approval':True}
                        options=[{'id':'turn','label':'Grant for this turn','kind':'approve','group':0},{'id':'session','label':'Grant for this session','kind':'approve','group':1},{'id':'decline','label':'Decline','kind':'deny','group':0}]
                        decision=await ask({'tool':call,'input':detail,'options':options})
                        approved=decision in ('turn','session')
                        await self.rpc.send({'id':d['id'],'result':{'permissions':p['permissions'] if approved else {},'scope':decision if approved else 'turn'}})
                        yield {'tool':call,'state':'done' if approved else 'denied','result':'Permissions granted' if approved else 'Permissions declined'}
                    elif m in ('item/commandExecution/requestApproval','item/fileChange/requestApproval'):
                        call=p['itemId']
                        if call not in tools:
                            tools.add(call);yield {'tool':call,'name':'shell' if 'command' in m else 'fileChange','label':'Shell' if 'command' in m else 'Edit','input':p.get('command') or p.get('reason') or 'File change','state':'running','approval':True}
                        options = approval_choices(self.approval_choices, p.get("availableDecisions"))
                        if not options:
                            await self.rpc.send({"id": d["id"], "error": {"code": -32601, "message": "No supported approval decision"}})
                            continue
                        decision = await ask({"tool": call, "input": p.get("command") or p.get("reason") or ("" if edits.get(call) else "File change"),
                                              "options": options, "changes": edits.get(call),
                                              **({"title": "Edit " + ", ".join(Path(c["path"]).name for c in edits[call][:3])
                                                  + ("…" if len(edits[call]) > 3 else "") + "?"} if edits.get(call) else {})})
                        if not any(option["id"] == decision for option in options):
                            decision = next((option["id"] for option in options if option["kind"] == "deny"), None)
                        if decision is None:
                            await self.rpc.send({"id": d["id"], "error": {"code": -32601, "message": "Approval was not granted"}})
                        else:
                            await self.rpc.send({"id": d["id"], "result": {"decision": decision}})
                    else:await self.rpc.send({'id':d['id'],'error':{'code':-32601,'message':'Not mapped'}})
                elif m in ("item/started", "item/completed") and it == "subAgentActivity":
                    self.world.observe_child(chat.id, item)
                elif m=='item/agentMessage/delta':yield {'text':p.get('delta',''),'partId':p.get('itemId')}
                elif m=='item/started' and it in ('commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch'):
                    if item['id'] not in tools:
                        tools.add(item['id'])
                        # Running until Codex asks about it: one it never asks about would else have no state to finish from.
                        yield {'tool':item['id'],'name':it,'label':tool_label(item),'input':tool_words(item),
                               'state':'running',
                               **({'mcpServer':item['server']} if it == 'mcpToolCall' and isinstance(item.get('server'), str) else {})}
                elif m=='item/completed' and item.get('id') in tools:
                    yield {'tool':item['id'],'state':'done' if item.get('status') not in ('failed','declined') else 'denied','result':tool_output(item),'changes':edits.get(item['id'])}
                elif m=='thread/tokenUsage/updated':
                    usage=p.get('tokenUsage',{});u=usage.get('last',{});yield {'usage':u,'usageMeta':usage}
                elif m=='error' and p.get('willRetry') is True and p.get('turnId') in (None,native_turn):
                    yield {'retry':retry_of(p.get('error'))}
                elif m=='turn/completed' and p['turn']['id']==native_turn:
                    completed=True
                    if p['turn'].get('status')=='failed':raise RuntimeError(plain_error(p['turn'].get('error')))
                    break
        finally:
            if not completed:
                if native_turn is None:
                    with contextlib.suppress(Exception):native_turn=(await asyncio.shield(start))['turn']['id']
                if native_turn:
                    # An acknowledgement can precede the native started notification.
                    for attempt in range(20):
                        try:await self.rpc.call('turn/interrupt',{'threadId':tid,'turnId':native_turn});break
                        except Exception:await asyncio.sleep(.05)
            self.turn_ids.pop(chat.id,None)


def retry_of(error):
    """Codex tries its request again (its error with willRetry): the words it says ("Reconnecting... waiting for network",
    "Reconnecting... 2/5"), what failed, and the HTTP status where its error names one."""
    error=error if isinstance(error,dict) else {}
    info=error.get('codexErrorInfo') if isinstance(error.get('codexErrorInfo'),dict) else {}
    status=next((v['httpStatusCode'] for v in info.values() if isinstance(v,dict) and v.get('httpStatusCode')),None)
    return retry_part(error.get('message'),status=status,cause=error.get('additionalDetails'))


#: Codex's item types in plain words: the names Fire's rows know (a command reads "Ran …", an edit "Edited …").
TOOL_LABELS={'commandexecution':'Shell','filechange':'Edit','websearch':'Web search'}


def tool_label(item):
    return TOOL_LABELS.get(str(item.get('type')).lower()) or str(item.get('tool') or 'Tool')


def tool_words(item):
    """What a row says beside the name: the command, the search, a tool's own arguments."""
    command=item.get('command')
    if isinstance(command,list):command=' '.join(str(word) for word in command)
    given=item.get('arguments')
    return command or item.get('query') or (json.dumps(given,ensure_ascii=False)[:2000] if given else '') or \
        ', '.join(str(c.get('path')) for c in (item.get('changes') if isinstance(item.get('changes'),list) else [])) or str(item.get('server') or '')


def tool_output(item):
    """What a finished item printed: a command's output, a tool's text; '' when it only finished."""
    if item.get('aggregatedOutput'):return item['aggregatedOutput']
    result=item.get('result') if isinstance(item.get('result'),dict) else {}
    blocks=result.get('content') or item.get('contentItems') or []
    text='\n'.join(str(b['text']) for b in blocks if isinstance(b,dict) and b.get('text'))
    failure=item.get('error') if isinstance(item.get('error'),dict) else {}
    return text or str(failure.get('message') or '')


def file_changes(item):
    return [c for c in (patch_change(str(x.get('path') or ''),str((x.get('kind') or {}).get('type') or 'update'),str(x.get('diff') or ''))
                        for x in item['changes'] if isinstance(x,dict)) if c]


class CodexBridge(Bridge):
    @staticmethod
    def profile(app, home_id):
        profile = Bridge.profile(app, home_id)
        profile["capabilities"] = json.loads((Path(__file__).parent / "features.json").read_text())
        profile["notOffered"] = {key: value for key, value in profile["notOffered"].items()
                                 if key not in profile["capabilities"]}
        profile["notOffered"]["reveal"] = "Codex does not publish a route to select this chat in its desktop window."
        profile["dialect"].update(otherWriters="marked", steer="inject")
        profile["world"] = 1
        profile["sections"] = SECTIONS
        return profile

    def __init__(self,*args):
        self.input_waiting={};self.catalogue_changed=asyncio.Event();self.projects_read=asyncio.Event()
        self.held={}  #: chat channel -> what the user did there that waits for its thread (on_dispatch)
        super().__init__(*args);self.offsets={};self.rollout_inodes={}
        for l in self.live.values():self.take_in(l)
        self.queue=QueueControl(self)
        self.lifecycle=Lifecycle(self)
        self.app.started_over=self.started_over;self.app.on_attached=self.on_attached
        self.files=Files(self)
        self.app.files=self.files
        self.navigation=Navigation(self)
        self.section_settings = SectionSettings(self)
        self.app.world = self.world = World(self)
        self.background=Background(self)
        self.rows=Rows(self)
        self.host.requests["x-saint-elmo/accountUsage"]=self.account_usage
        self.app.rpc.observe = self.native_event
        self.host.spawn(self.follow_rollouts())
        self.host.spawn(self.follow_catalogue())
        self.host.spawn(self.attach_chats())
    def take_in(self,l):
        """A chat Fire has here, as it was: its settings and its messages, from Fire's own record."""
        if l.chat.id in self.app.configs:self.host.states[l.channel]['config']['values']=self.app.configs[l.chat.id]
        if l.chat.id==SETUP:self.read_events(l)
        if not l.chat.read_only:
            saved=STATE/('history-'+l.chat.id+'.json')
            if saved.exists():
                old=json.loads(saved.read_text());self.host.states[l.channel]=old;old['config']={'schema':self.app.settings,'values':self.app.configs[l.chat.id]}
                if old.get('activeTurn'):self.host.emit(l.channel,{'type':'chat/turnCancelled','turnId':old['activeTurn']['id'],'duration':0})
                if l.chat.id not in self.app.unattached:self.say_lost(l)
            self._status(l)
    def on_attached(self,cid):
        """Codex has the chat's thread again: what only Codex could say of it shows now."""
        live=self.live.get('ahp-chat:/'+cid)
        if live is None:
            self.add(next(chat for chat in self.app.chats if chat.id==cid));live=self.live['ahp-chat:/'+cid];self.take_in(live)
        self.host.states[live.channel]['config']['values']=self.app.configs[cid]
        self.say_lost(live);self._status(live)
        if not self.host.sessions[live.session]['_meta']['saint-elmo/agentRef']['id']==self.app.native[cid]:self.started_over(cid)
    async def attach_chats(self):
        """Fire's own chats, opened again in Codex: the last used first, a few at a time. One that fails is tried again
        later, and at once when the user uses it."""
        some=asyncio.Semaphore(4);pause=5
        async def one(cid):
            async with some:
                try:await self.app.attached(cid)
                except Exception as exc:logging.warning("Codex hasn't opened chat %s again: %s",cid,exc)
        def used(cid):return str(self.host.states.get('ahp-chat:/'+cid,{}).get('modifiedAt') or '')
        while self.app.unattached:
            await asyncio.gather(*(one(cid) for cid in sorted(self.app.unattached,key=used,reverse=True)))
            if self.app.unattached:await asyncio.sleep(pause);pause=min(pause*2,REPAIR_S)
    def say_lost(self,live):
        """One plain line in a chat whose thread Codex no longer has; gone again if Codex has it back."""
        cid=live.chat.id;turn='lost-'+self.app.native.get(cid,'');state=self.host.states[live.channel]
        said=any(t['id']==turn for t in state.get('turns') or [])
        if cid not in self.app.lost:
            if said:state['turns']=[t for t in state['turns'] if t['id']!=turn]
            return
        if said:return
        self.host.emit(live.channel,{'type':'chat/turnStarted','turnId':turn,'startedAt':now_iso(),
            'message':{'text':LOST_NOTICE,'origin':{'kind':'systemNotification'}}})
        self.host.emit(live.channel,{'type':'chat/turnComplete','turnId':turn,'duration':0})
        self.persist(live)
    def started_over(self,cid):
        self.lifecycle.save_registry()
        self.host.update_session('ahp-session:/'+cid,{'_meta':{'saint-elmo/agentRef':{'agent':self.app.agent,'id':self.app.native[cid]}}})
    def _summary(self,chat,status,word):
        out=super()._summary(chat,status,word)
        meta=self.app.metadata.get(self.app.native.get(chat.id, chat.id), {})
        for field,key in [('createdAt','createdAt'),('modifiedAt','updatedAt')]:
            if meta.get(key):out[field]=time.strftime('%Y-%m-%dT%H:%M:%S',time.gmtime(meta[key]))+'Z'
        if project:=self.project_of(chat):out['project']=project
        out["_meta"]["saint-elmo/agentRef"]["id"]=self.app.native.get(chat.id,chat.id)
        out["_meta"]["saint-elmo/tree"] = {"workspace": str(chat.folder)}
        if mark:=self.app.mark(self.app.native.get(chat.id,chat.id)):out['_meta'][helper_chats.MARK]=mark
        parent = Navigation.parent(meta)
        if parent:
            out["_meta"]["saint-elmo/tree"]["parentThreadId"] = parent
            out["_meta"]["saint-elmo/tree"]["parentChat"] = next(
                (alias for alias, native in self.app.native.items() if native == parent), parent)
        return out
    def project_of(self,chat):
        """The Codex project a chat is in: the one it names, else the nearest folder above it."""
        meta=self.app.metadata.get(self.app.native.get(chat.id, chat.id), {})
        projects=getattr(self.app,'projects',{});project=projects.get(meta.get('projectId'))
        if project is None:
            matches=[(len(root['path']),pr) for pr in projects.values() for root in pr.get('roots',[]) if chat.folder==Path(root['path']) or Path(root['path']) in chat.folder.parents]
            if matches:project=max(matches,key=lambda x:x[0])[1]
        return {'uri': PROJECT_SCHEME + project['id'], 'displayName': project['name']} if project else None
    async def account_usage(self,conn,params):
        r=await self.app.rpc.call("account/rateLimits/read",{})
        return {"rateLimits":{"codex":r.get("rateLimits")},"configured":{"codex":True},"readAt":int(time.time()*1000)}
    def native_event(self, method, params):
        if method in ('thread/started', 'thread/name/updated', 'thread/archived', 'thread/unarchived',
                      'thread/deleted', 'thread/metadata/updated', 'thread/project/updated'):
            self.catalogue_changed.set()
        if method == 'project/changed':
            self.host.spawn(self.projects_moved())
        if method in ('item/started', 'item/completed') and (params.get('item') or {}).get('type') == 'commandExecution':
            self.background.invalidate(params.get('threadId'))
        if method in ('turn/completed', 'thread/backgroundTerminals/changed'):
            self.background.invalidate(params.get('threadId'))

    async def follow_catalogue(self):
        """The app's own chats and projects. Connecting doesn't wait for them: they show as they are read. A reading that
        failed is tried again, soon at first, and neither of the two waits for the other."""
        wait=REPAIR_S
        while True:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.catalogue_changed.wait(), timeout=wait)
            self.catalogue_changed.clear()
            failed=[exc for exc in await asyncio.gather(self.read_projects(),self.read_catalogue(),return_exceptions=True) if isinstance(exc,Exception)]
            for exc in failed:logging.error("Catalogue refresh failed: %s",exc,exc_info=exc)
            wait=min(wait*2 if wait<REPAIR_S else 5,REPAIR_S) if failed else REPAIR_S

    async def read_projects(self):
        before=self.app.projects
        await self.app.read_projects();self.projects_read.set()
        if not self.show_projects() and self.app.projects==before:return
        for live in list(self.live.values()):
            if project:=self.project_of(live.chat):self.host.update_session(live.session,{'project':project})

    async def projects_moved(self):
        """Codex says its projects changed: they are read at once, and the chats are not."""
        try:await self.read_projects()
        except Exception as exc:logging.error("Codex's projects didn't read: %s",exc)

    def show_projects(self):
        """Every project Codex keeps, by its first folder: one without a chat is in the panel too. True: they changed."""
        kept=[{'uri':PROJECT_SCHEME+p['id'],'displayName':p['name'],'folder':p['roots'][0]['path']} for p in self.app.projects.values() if p.get('roots')]
        agents=self.host.states[ROOT]['agents']
        if agents[0]['_meta'].get('saint-elmo/projects',[])==kept:return False
        self.host.emit(ROOT,{'type':'root/agentsChanged','agents':[
            {**agents[0],'_meta':{**agents[0]['_meta'],'saint-elmo/projects':kept}},*agents[1:]]})
        return True

    async def read_catalogue(self):
        try:
            async for chats in self.app.catalogue():
                for chat in chats:self.add(chat)
        finally:
            self.world.refresh_children()
            for live in list(self.live.values()):
                if not live.chat.read_only:
                    meta=self.app.metadata.get(self.app.native.get(live.chat.id),{})
                    self.name_by(live,meta.get('name') or meta.get('preview'));continue
                self.publish_metadata(live)

    def name_by(self, live, words):
        """A chat begun in Fire that nobody named yet takes its first message's words, as Codex's own list has it."""
        title = ' '.join(str(words or '').split())[:80].rstrip()
        if live.chat.title != UNTITLED or not title:
            return
        live.chat.title = title
        self.host.emit(live.session, {'type': 'session/titleChanged', 'title': title})
        self.host.emit(live.session, {'type': 'session/chatUpdated', 'chat': live.channel, 'changes': {'title': title}})
        self.host.update_session(live.session, {'title': title})
        self.lifecycle.save_registry()

    def _run(self, live, turn_id, message):
        self.name_by(live, message.get('text'))
        super()._run(live, turn_id, message)

    def publish_metadata(self, live):
        meta = self.app.metadata.get(live.chat.id, {})
        mark = self.app.mark(live.chat.id)
        if ((self.host.sessions.get(live.session) or {}).get('_meta') or {}).get(helper_chats.MARK, False) != mark:
            self.host.update_session(live.session, {'_meta': {helper_chats.MARK: mark}})
        title = meta.get('name') or live.chat.title
        if title != live.chat.title:
            live.chat.title = title
            self.host.emit(live.session, {'type': 'session/titleChanged', 'title': title})
            self.host.update_session(live.session, {'title': title})
        archived = bool(meta.get('archived'))
        if bool(self.host.states[live.channel]['status'] & 64) != archived:
            self.host.emit(live.channel, {'type': 'chat/isArchivedChanged', 'isArchived': archived})
            self._status(live)

    async def follow_rollouts(self):
        def relevant(path):
            parts = path.relative_to(CODEX_HOME).parts
            return (parts[0] in ROLLOUT_ROOTS and (len(parts) == 1 or path.suffix == '.jsonl')
                    or parts == ('session_index.jsonl',))

        async with aclosing(store_changes(CODEX_HOME, accept=relevant, inside=tuple(ROLLOUT_ROOTS))) as changes:
            async for paths in changes:
                if paths is None:
                    self.catalogue_changed.set()
                    self.read_watched_rollouts()
                else:
                    await self.update_rollouts(paths)

    async def update_rollouts(self, paths):
        by_path = {}
        for chat, path in self.app.paths.items():
            by_path.setdefault(path, set()).add(chat)
        watched = set()
        inventory = False
        for path in paths:
            if path in by_path:
                watched.update(by_path[path])
                inventory |= not path.is_file()
                continue
            if not path.is_file() or not (match := ROLLOUT_ID.search(path.name)):
                inventory = True
                continue
            thread = match[1]
            try:
                result = await self.app.rpc.call('thread/read', {'threadId': thread, 'includeTurns': False})
                if not isinstance(result.get('thread'), dict) or result['thread'].get('id') != thread:
                    inventory = True
                    continue
                archived = path.relative_to(CODEX_HOME).parts[0] == "archived_sessions"
                if not await self.app.chats_in([result['thread']]):
                    continue
                if chat := self.app.remember_thread(result['thread'], archived, path=path):
                    self.add(chat)
                if live := self.live.get('ahp-chat:/' + thread):
                    self.publish_metadata(live)
                watched.update(cid for cid, native in self.app.native.items() if native == thread)
                watched.add(thread)
                self.world.refresh_children()
            except (OSError, RuntimeError, TimeoutError):
                inventory = True
        self.read_watched_rollouts(watched)
        if inventory:
            self.catalogue_changed.set()

    def read_watched_rollouts(self, chats=None):
        for live in self.live.values():
            chat = live.chat
            if chats is not None and chat.id not in chats:
                continue
            if (chat.read_only or chat.id in self.app.shared) and (
                    chat.id == SETUP or any(live.channel in conn.subscriptions for conn in self.host.conns)):
                self.read_events(live)
    async def adopt(self,live):
        """The Codex app's or CLI's own thread, continued here: the same thread (thread/resume), shown from its rollout
        as before, written by Fire's turns too. Its settings are the thread's own."""
        cid=live.chat.id;app=self.app;props=app.settings['properties']
        app.native[cid]=cid;app.shared.add(cid)
        try:r=await app.take(live.chat)
        except Exception:
            app.native.pop(cid,None);app.shared.discard(cid);raise
        finally:app.writing.discard(cid)
        app.rpc.queues.setdefault(r['thread']['id'],asyncio.Queue())
        cfg={'model':r.get('model') if r.get('model') in props['model']['enum'] else app.default_model,
             'effort':r.get('reasoningEffort') if r.get('reasoningEffort') in props['effort']['enum'] else app.default_effort,
             'permissions':permissions.chosen(r),'mode':'default','speed':'standard'}
        app.configs[cid]=cfg;self.host.states[live.channel]['config']['values']=dict(cfg)
        self.read_events(live);live.chat.read_only=False
        with contextlib.suppress(Exception):await app.rpc.call('thread/unsubscribe',{'threadId':cid})
    def persist(self,live):
        if not live.chat.read_only and live.chat.id not in self.app.shared:
            p=STATE/("history-"+live.chat.id+".json");tmp=p.with_suffix(".tmp");tmp.write_text(json.dumps(self.host.states[live.channel]));tmp.replace(p)
    def _status(self,live):
        super()._status(live)
        state=self.host.states[live.channel]
        if not state.get("activeTurn") and state.get("backgroundWork"):
            self.host.update_session(live.session,{"_meta":{"saint-elmo/status":"waiting"}})
    def _stop(self,live):
        self.queue.publish(live,reason="stopped");super()._stop(live)
    def _next_queued(self,live):
        state=self.host.states[live.channel]
        if state.get("turns") and state["turns"][-1].get("state")=="error":self.queue.publish(live,reason="failed")
        if not self.queue.paused(live):super()._next_queued(live)
    async def _follow(self,live,turn_id,message):
        try:await super()._follow(live,turn_id,message)
        finally:self.persist(live)
    async def on_dispatch(self,conn,channel,action,seq):
        """A change to a chat whose thread isn't open yet waits for it, and what the user does there next waits behind the
        change; every other chat goes on."""
        chat=channel.replace('ahp-session:/','ahp-chat:/',1);live=self.live.get(chat)
        waiting=live is not None and (chat in self.held or live.chat.id in self.app.unattached and action.get('type') in NEEDS_THREAD)
        if not waiting:return await self.take_action(conn,channel,action,seq)
        if chat not in self.held:self.held[chat]=[];self.host.spawn(self.when_attached(live))
        self.held[chat].append((conn,channel,action,seq))
    async def when_attached(self,live):
        held=self.held[live.channel]
        try:await self.app.attached(live.chat.id);why=None
        except Exception as exc:why=str(exc)
        while held:
            conn,channel,action,seq=held.pop(0)
            if why and action.get('type') in NEEDS_THREAD:self.host.reject(conn,channel,action,seq,why);continue
            try:await self.take_action(conn,channel,action,seq)
            except Exception:
                logging.exception('client action %s failed',action.get('type'))
                self.host.reject(conn,channel,action,seq,'The host could not apply this action.')
        del self.held[live.channel]
    async def take_action(self,conn,channel,action,seq):
        live=self.live.get(channel)
        if channel.startswith('ahp-session:/') and action.get('type')=='session/titleChanged':
            live=self.live.get(channel.replace('ahp-session:/','ahp-chat:/',1))
            if live is None or live.chat.read_only:return self.host.reject(conn,channel,action,seq,'Only bridge-owned chats can be renamed.')
            title=action.get('title')
            if not isinstance(title,str) or not title.strip():return self.host.reject(conn,channel,action,seq,'A title is required.')
            try:
                if live.chat.id not in self.app.lost:await self.app.rpc.call('thread/name/set',{'threadId':self.app.native[live.chat.id],'name':title})
            except Exception as exc:return self.host.reject(conn,channel,action,seq,str(exc))
            self.host.accept(conn,channel,action,seq);live.chat.title=title
            self.host.emit(live.session,{'type':'session/chatUpdated','chat':live.channel,'changes':{'title':title}})
            self.host.update_session(live.session,{'title':title});self.lifecycle.save_registry();self.persist(live);return
        if live and live.chat.read_only and action.get("type")!="chat/isReadChanged":
            # an app's own thread is the same chat here: the first write makes Fire a writer of it too
            try:await self.adopt(live)
            except Exception as exc:return self.host.reject(conn,channel,action,seq,"Codex didn't let Fire continue this chat: "+str(exc))
        if live and not live.chat.read_only and action.get('type')=='chat/isArchivedChanged':
            if self.host.states[channel].get('activeTurn'):return self.host.reject(conn,channel,action,seq,'Use Close with Stop for a running chat.')
            try:await self.app.archive(live.chat.id,action['isArchived'])
            except Exception as exc:return self.host.reject(conn,channel,action,seq,str(exc))
            self.host.accept(conn,channel,action,seq);self.say_lost(live);self._status(live);self.persist(live);self.lifecycle.save_registry();return
        if live and not live.chat.read_only and action.get('type') in ('chat/inputAnswerChanged','chat/inputCompleted'):
            key=(channel,action.get('requestId'));future=self.input_waiting.get(key)
            if future is None or future.done():return self.host.reject(conn,channel,action,seq,'This question is no longer waiting.')
            self.host.accept(conn,channel,action,seq)
            if action['type']=='chat/inputCompleted':
                part=next(p for p in self.host.states[channel]['activeTurn']['responseParts'] if p.get('kind')=='inputRequest' and p['request']['id']==action['requestId'])
                answers={}
                if action.get('response')=='accept':
                    for qid,a in (part['request'].get('answers') or {}).items():
                        held=a.get('value') or {};value=held.get('value','')
                        given=[str(x) for x in value] if isinstance(value,list) else [str(value)] if held else []
                        answers[qid]={'answers':given+[str(x) for x in held.get('freeformValues') or a.get('freeformValues') or []]}
                future.set_result(answers);self.input_waiting.pop(key,None)
            self._status(live);return
        if live and not live.chat.read_only and action.get('type')=='chat/configChanged':
            cfg={**self.host.states[channel]['config']['values'],**action.get('config',{})}
            for k,v in action.get('config',{}).items():
                if k not in self.app.settings['properties'] or v not in self.app.settings['properties'][k]['enum']:return self.host.reject(conn,channel,action,seq,'Invalid chat setting.')
            try:
                # The Permissions control sets sandbox and approvals together (the mission's folders still added)
                mode=cfg.get('permissions');policy=permissions.sandbox_policy(mode,self.app.writable.get(live.chat.id),getattr(self.app,'own',{}))
                if live.chat.id not in self.app.lost:await self.app.rpc.call('thread/settings/update',{'threadId':self.app.native[live.chat.id],'model':cfg['model'],'effort':cfg['effort'],
                    **permissions.turn_args(mode),**({'sandboxPolicy':policy} if policy else {}),
                    'serviceTier':'priority' if cfg.get('speed')=='fast' else 'default','collaborationMode':{'mode':cfg.get('mode','default'),'settings':{'model':cfg['model'],'reasoning_effort':cfg['effort']}}})
            except Exception as exc:return self.host.reject(conn,channel,action,seq,str(exc))
        if live and not live.chat.read_only and await self.queue.handle(conn,live,action,seq):return
        await super().on_dispatch(conn,channel,action,seq)
        live=self.live.get(channel)
        if live and not live.chat.read_only and action.get("type") in ("chat/pendingMessageSet","chat/pendingMessageRemoved","chat/queuedMessagesReordered"):self.queue.publish(live)
        if live and not live.chat.read_only and action.get("type")=="chat/configChanged":
            self.app.configs[live.chat.id]=dict(self.host.states[channel]["config"]["values"]);self.lifecycle.save_registry();self.persist(live)
    def read_events(self,live):
        p=self.app.paths.get(live.chat.id)
        if not p:return
        try:
            journal = p.open()
        except OSError:
            return
        with journal as f:
            stat = os.fstat(f.fileno())
            cid = live.chat.id
            offset = self.offsets.get(cid, 0)
            if live.chat.read_only and (stat.st_ino != self.rollout_inodes.get(cid, stat.st_ino) or stat.st_size < offset):
                self.host.emit(live.channel, {'type': 'chat/truncated'})
                offset = 0
            self.rollout_inodes[cid] = stat.st_ino
            f.seek(offset)
            while True:
                start=f.tell();line=f.readline()
                if not line or not line.endswith('\n'):f.seek(start);break
                try:d=json.loads(line)
                except ValueError:continue
                if d.get('type')!='event_msg':continue
                q=d['payload'];typ=q.get('type');s=self.host.states[live.channel]
                if live.chat.id in self.app.shared:  # Fire's own turns show from its live stream, not again from here
                    turn=q.get('turn_id') or q.get('turnId')
                    if typ in ('task_started','turn_started') and (turn in self.app.own_turns or live.chat.id in self.app.writing):
                        live.chat.skip=turn;self.app.own_turns.add(turn);continue
                    if getattr(live.chat,'skip',None):
                        if typ in ('task_complete','task_completed','turn_aborted') and turn==live.chat.skip:live.chat.skip=None
                        continue
                if typ in ('task_started','turn_started'):live.chat.source_turn=q.get('turn_id') or q.get('turnId')
                if typ=='user_message':
                    if s.get('activeTurn'):self.host.emit(live.channel,{'type':'chat/turnComplete','turnId':s['activeTurn']['id'],'duration':0})
                    tid=q.get('turn_id') or getattr(live.chat,'source_turn',None) or 'stored-'+str(start)
                    self.host.emit(live.channel,{'type':'chat/turnStarted','turnId':tid,'startedAt':d['timestamp'],'message':{'text':q.get('message') or ''}})
                elif typ=='agent_message' and s.get('activeTurn'):
                    self.host.emit(live.channel,{'type':'chat/responsePart','turnId':s['activeTurn']['id'],'part':{'kind':'markdown','id':'stored-'+str(start),'content':q.get('message') or ''}})
                if typ=='item_completed':
                    item=q.get('item',{});it=item.get('type');tid=q.get('turn_id') or 'history'
                    if it=='UserMessage':
                        if s.get('activeTurn'):self.host.emit(live.channel,{'type':'chat/turnComplete','turnId':s['activeTurn']['id'],'duration':0})
                        text='\n'.join(x.get('text','') for x in item.get('content',[]))
                        self.host.emit(live.channel,{'type':'chat/turnStarted','turnId':tid,'startedAt':d['timestamp'],'message':{'text':text}})
                    elif s.get('activeTurn') and it=='AgentMessage':
                        text='\n'.join(x.get('text','') for x in item.get('content',[]))
                        if text:self.host.emit(live.channel,{'type':'chat/responsePart','turnId':s['activeTurn']['id'],'part':{'kind':'markdown','id':item['id'],'content':text}})
                    elif s.get('activeTurn') and it in ('CommandExecution','McpToolCall'):
                        call=item['id'];self.host.emit(live.channel,{'type':'chat/toolCallStart','turnId':s['activeTurn']['id'],'toolCallId':call,'toolName':it,'displayName':tool_label(item)})
                        words=tool_words(item);self.host.emit(live.channel,{'type':'chat/toolCallReady','turnId':s['activeTurn']['id'],'toolCallId':call,'invocationMessage':words,'toolInput':words,'confirmed':'not-needed'})
                        content,cut=output(str(item.get('aggregated_output') or ''))
                        self.host.emit(live.channel,{'type':'chat/toolCallComplete','turnId':s['activeTurn']['id'],'toolCallId':call,**({'_meta':cut} if cut else {}),'result':{'success':True,'pastTenseMessage':'Completed','content':content}})
                elif typ in ('task_complete','task_completed') and s.get('activeTurn'):
                    self.host.emit(live.channel,{'type':'chat/turnComplete','turnId':s['activeTurn']['id'],'duration':0})
            self.offsets[live.chat.id]=f.tell()
        if self.offsets[live.chat.id] == offset:
            return
        self._status(live)
        s=self.host.states[live.channel]
        if live.chat.id in self.app.shared and not s.get('activeTurn') and s.get('queuedMessages'):self._next_queued(live)

async def main():
    os.umask(0o077);homes=HOME/'homes';entry=registry.read_json(homes/'codex.json');app=CodexApp(entry);host=None
    # Only one bridge process may own the native sessions.
    STATE.mkdir(parents=True,exist_ok=True,mode=0o700)
    lock=(STATE/'bridge.lock').open('a')
    lock_exclusive(lock)
    try:
        await app.start()  # and no list: Fire is connected once Codex can take a chat (follow_catalogue, attach_chats)
        registry.clear_stale_live(homes,'codex');token=registry.new_token()
        host=Host(token=token,server_info={'name':'codex-fire-bridge','version':'0.4.0'},profile=CodexBridge.profile(app,'codex'))
        bridge=CodexBridge(host,app,'codex');url=await host.serve_unix(registry.socket_path_for(homes,'codex')) if unix_sockets() else await host.serve_tcp()
        registry.write_live(homes,'codex',url=url,token=token,home_version=app.version);del token
        stop=asyncio.Event();app.stop=stop
        for sig in (signal.SIGTERM,signal.SIGINT):
            with contextlib.suppress(NotImplementedError):  # Windows' event loop takes no signal handlers
                asyncio.get_running_loop().add_signal_handler(sig,stop.set)
        # The app-server's own exit or its reader's end ends the bridge too: the engine starts it again.
        stopped = asyncio.create_task(stop.wait())
        exited = asyncio.create_task(app.rpc.proc.wait())
        try:
            ended, _ = await asyncio.wait((stopped, exited, app.rpc.reader), return_when=asyncio.FIRST_COMPLETED)
            if stopped not in ended:
                host.notify('x-saint-elmo/homeState', bridge.rows.home_state(False))
        finally:
            for task in (stopped, exited):
                task.cancel()
            await asyncio.gather(stopped, exited, return_exceptions=True)
    finally:
        if host:registry.remove_live(homes,'codex');await host.close()
        if app.rpc.proc:await app.rpc.close()
        lock.close()
if __name__=='__main__':
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s');asyncio.run(main())
