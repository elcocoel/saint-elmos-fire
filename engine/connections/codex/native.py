"""Codex's app-server (the ChatGPT app's codex, over stdio JSON-RPC), and where this bridge keeps its state."""
from __future__ import annotations
import asyncio,contextlib,json,logging,os,shutil
from pathlib import Path

from fire_engine.cli_launch import launch
from saint_elmo_kit.start_reason import say_start_failed
from fire_engine import mcp_connectors, mcp_inventory, window_mcp
#: Fire's folder: the engine names its homes/ folder when it starts the bridge. State lives there, never here.
HOME=Path(os.environ['SAINT_ELMO_HOMES']).parent if os.environ.get('SAINT_ELMO_HOMES') else Path.home()/'.fire'
STATE=HOME/'state/codex'
HOME_ID=os.environ.get('SAINT_ELMO_HOME_ID') or 'codex'  # this app's id in Fire's list (its chats: <id>~<chat id>)
#: Codex's own switch for its to-do list, off by itself.
LIST='tools.update_plan.enabled'
async def window(cid, rpc, folder=None):
    """Apply Fire's choice through app-server's per-thread config, using Codex's effective native config."""
    config = window_mcp.codex_config(chat=f"{HOME_ID}~{cid}")
    picks = None
    preferences = os.environ.get(window_mcp.MCP_PREFS_ENV)
    if preferences:
        state = await asyncio.to_thread(mcp_connectors.Preferences(Path(preferences).parent).read)
        picks = mcp_connectors.selected(state, HOME_ID)
    try:
        native = await rpc.call("config/read", {"includeLayers": False, **({"cwd": str(folder)} if folder else {})})
    except (RuntimeError, TimeoutError):
        if picks is not None:
            raise
        return {"config": config} if config else {}  # what the user set isn't known, so the list stays as it is
    if LIST not in mcp_inventory.obj(native.get("origins")):  # where each of the user's own settings comes from
        config[LIST] = True
    if picks is not None:
        servers = dict(mcp_inventory.obj(mcp_inventory.obj(native.get("config")).get("mcp_servers")))
        servers.pop(window_mcp.NAME, None)  # managed by the Fire connector's own selection
        config.update(mcp_connectors.codex_overrides(servers, picks))
    return {"config": config} if config else {}


#: Where the ChatGPT app keeps Codex, in /Applications or ~/Applications.
APP_CODEX=('Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex','Contents/Resources/codex-cli/codex-path/rg')
def _in_app(rel):
    for apps in (Path('/Applications'),Path.home()/'Applications'):
        p=apps/'ChatGPT.app'/rel
        if os.access(p,os.X_OK):return str(p)
    return None
def find_codex():
    """Codex: CODEX_CLI (Fire sets it when it connects Codex), else the ChatGPT app's, else a codex on PATH."""
    wanted=os.environ.get('CODEX_CLI')
    if wanted and os.access(wanted,os.X_OK):return wanted
    return _in_app(APP_CODEX[0]) or shutil.which('codex')
def find_rg():
    """ripgrep for file search: the one the ChatGPT app ships beside Codex, else one on PATH (None: a plain walk)."""
    return _in_app(APP_CODEX[1]) or shutil.which('rg')
#: Codex's own background-shell inventory only sees a command it runs itself, so every chat Fire starts asks for that.
BACKGROUND="""Background shell work must stay managed by Codex. For a requested background command, call exec_command on the command itself with yield_time_ms=1. Do not add shell ampersands, nohup, setsid, or output redirections to detach it: macOS can reject detached jobs and they disappear from the native inventory. Return after exec_command yields a process ID; let the native terminal manager retain the running command."""


#: Fire shows a server's form in a chat of the user's (``threadSource``) whatever its approvals are. Codex goes by both:
#: without them it answers every form in a Full access chat itself, with a no (codex-rs/codex-mcp/src/elicitation.rs).
FORMS={'openai/standard-form-input':{}}
#: Fire draws a server's small pages (MCP Apps); some servers offer them only to a client that says so.
PAGES={'io.modelcontextprotocol/ui':{'mimeTypes':['text/html;profile=mcp-app']}}
#: Every call still open when Codex's app-server ends.
GONE='Codex app-server disconnected'


class RPC:
 def __init__(self):self.seq=0;self.pending={};self.queues={};self.proc=None;self.observe=None;self.hand_in=lambda tid,message:False
 async def start(self, program=None, *, quiet=False, env=None, wait=90):
  codex=program or find_codex()
  if not codex:raise SystemExit("Codex isn't on this computer: no ChatGPT app with Codex, and no codex on PATH.")
  self.err=None
  self.login_events=asyncio.Queue()
  if not quiet:
   STATE.mkdir(parents=True,exist_ok=True,mode=0o700)
   self.err=(STATE/'native.log').open('a');before=os.fstat(self.err.fileno()).st_size
  argv,env=launch([codex,'app-server','--listen','stdio://'],env,app='codex')
  self.proc=await asyncio.create_subprocess_exec(*argv,stdin=-1,stdout=-1,stderr=self.err or asyncio.subprocess.DEVNULL,env=env,limit=32*1024*1024)
  self.reader=asyncio.create_task(self.read())
  try:self.info=await self.call('initialize',{'clientInfo':{'name':'fire','title':'Fire','version':'0.1.0'},'capabilities':{'experimentalApi':True,'extensions':{**FORMS,**PAGES}}},wait)
  except Exception:
   if not quiet:say_start_failed((STATE/'native.log').read_bytes()[before:].decode('utf-8','replace'))
   raise
  await self.send({'method':'initialized','params':{}})
 async def send(self,d):
  self.proc.stdin.write((json.dumps(d)+'\n').encode());await self.proc.stdin.drain()
 async def call(self,m,p,wait=90):
  self.seq+=1;i=self.seq;f=asyncio.get_running_loop().create_future();self.pending[i]=f
  await self.send({'id':i,'method':m,'params':p})
  try:return await asyncio.wait_for(asyncio.shield(f),wait)
  except TimeoutError:raise TimeoutError('Codex didn’t answer.') from None
  finally:self.pending.pop(i,None)
 async def read(self):
  try:
   while line:=await self.proc.stdout.readline():
    d=json.loads(line)
    if 'method' not in d and 'id'in d:
     f=self.pending.pop(d['id'],None)
     if f and not f.done():
      if 'error'in d:f.set_exception(RuntimeError(d['error']['message']))
      else:f.set_result(d.get('result',{}))
    else:
     q=d.get('params',{});tid=q.get('threadId') or q.get('thread',{}).get('id')
     if 'id' not in d and self.observe is not None:self.observe(d.get('method'),q)
     if d.get('method') == 'account/login/completed':self.login_events.put_nowait(q)
     if self.hand_in(tid,d):continue
     if 'id' not in d:
      if tid in self.queues:self.queues[tid].put_nowait(d)
     else:await self.send({'id':d['id'],'error':{'code':-32601,'message':'No handler for this request'}})
  finally:
   for f in self.pending.values():
    if not f.done():f.set_exception(RuntimeError(GONE))
 async def close(self):
  if self.proc and self.proc.returncode is None:
   self.proc.terminate()
   try:await asyncio.wait_for(self.proc.wait(),10)
   except asyncio.TimeoutError:
    self.proc.kill();await self.proc.wait()
  if getattr(self,'reader',None):
   self.reader.cancel()
   await asyncio.gather(self.reader,return_exceptions=True)
  if getattr(self,'err',None):self.err.close()
