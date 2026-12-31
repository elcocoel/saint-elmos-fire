"""Codex's own "/" commands and skills in Fire's "/" list, and what each does when it is sent.

Codex's terminal runs its commands itself; its app-server has a call for what each of them does, not the command. So the ones
that mean something outside a terminal are here, with the words Codex has for them (its ``slash_command.rs`` and
``status_card.rs``, 0.180.0). Those that open a menu of the terminal or change how it looks stay out, and so do those Fire
has a control of its own for (model, permissions, new, archive, resume …).

A command is an ordinary message of the user's. Some begin a turn of Codex's (compact, review, init, plan, a skill); the
others are answered with a notice, and Codex's agent never sees them."""
from __future__ import annotations
import asyncio,contextlib,time
from pathlib import Path
from fire_engine import acp_dialect
import notices,permissions
from notices import elapsed,tokens
from saint_elmo_kit.host import INVALID_PARAMS,NOT_FOUND,RpcError
from saint_elmo_kit.notice import goal_in,notice_part
from saint_elmo_kit.tool_facts import OUTPUT_MAX

COMMANDS={
    'compact':'summarize conversation to prevent hitting the context limit',
    'review':'review my current changes and find issues',
    'init':'create an AGENTS.md file with instructions for Codex',
    'plan':'switch to Plan mode',
    'diff':'show git diff (including untracked files)',
    'status':'show current session configuration and token usage',
    'mcp':'list MCP tools',
    'ps':'list background terminals',
    'stop':'stop all background terminals',
    'rename':'rename the current thread',
    'goal':'set or view the goal for a long-running task',
}
INIT=Path(__file__).with_name('prompt_for_init_command.md')
#: What Codex keeps free of a window for its own instructions: its "% left" doesn't count it.
BASELINE=12000
GOAL_USAGE='Usage: /goal [<objective>|clear|edit|pause|resume]'


def split(text):
    """The command a message begins with, and what follows it; ('','') for a message that is none."""
    text=str(text or '').strip()
    if not text.startswith('/'):return '',''
    name,_,rest=text[1:].partition(' ') if '\n' not in text.split(' ')[0] else text[1:].partition('\n')
    return name.strip(),rest.strip()


def left(context,window):
    """The share of the window that is left, as Codex counts it."""
    room=window-BASELINE
    return round(max(0,min(1,(room-max(0,context-BASELINE))/room))*100) if room>0 else 0


def columns(rows):
    wide=max(len(name) for name,_ in rows)+3
    return '\n'.join(f'{name+":":<{wide}}{said}' for name,said in rows)


class Commands:
    def __init__(self,bridge):
        self.bridge,self.app,self.host=bridge,bridge.app,bridge.host
        self.host.requests['x-saint-elmo/composerPrompts']=self.list
        self.host.requests['x-saint-elmo/goal']=self.goal
    async def list(self,conn,params):
        target,prefix=str(params.get('target') or ''),self.bridge.home_id+'~'
        live=self.bridge.live.get('ahp-chat:/'+target.removeprefix(prefix)) if target.startswith(prefix) else None
        if params.get('operation')!='list' or params.get('arguments')!={}:raise RpcError(INVALID_PARAMS,'Choose a chat to list its commands.')
        if live is None:raise RpcError(NOT_FOUND,'No such chat.')
        own=[{'name':name,'description':said} for name,said in COMMANDS.items()]
        skills=[{'name':x['name'],'description':(x.get('interface') or {}).get('shortDescription') or x.get('shortDescription') or x.get('description')}
                for x in await self.skills(live.chat)]
        return {'commands':acp_dialect.commands([*own,*skills],{})}
    async def skills(self,chat):
        """The skills Codex has for the chat's folder, those the user switched off left out. Codex keeps the list itself."""
        try:found=(await self.app.rpc.call('skills/list',{'cwds':[str(chat.folder)]})).get('data') or []
        except (RuntimeError,TimeoutError):return []  # its commands are there without them
        return [x for entry in found for x in entry.get('skills') or [] if x.get('enabled')]
    def unsaid(self,chat,heard):
        """What Codex said to the user since the last turn, as notices. It says the same warnings whenever a chat is opened
        again: those the chat has already are left out."""
        found=[said for method,params in heard if (said:=notices.of_message(method,params))]
        if not found:return []
        state=self.host.states['ahp-chat:/'+chat.id]
        known={part.get('content') for turn in state.get('turns') or [] for part in turn.get('responseParts') or [] if part.get('kind')=='systemNotification'}
        return [said for said in {one['content']:one for one in found}.values() if said['content'] not in known]
    def waits(self,text):
        """Whether these words are a command, which can't go into a running turn: Codex would read it as words."""
        return split(text)[0] in COMMANDS
    def at_once(self,text):
        """A command about the goal: Codex takes it while it works, and a goal that runs leaves no pause to wait for."""
        return split(text)[0]=='goal'
    async def begin(self,chat,message,queue):
        """What a message asks of Codex: (how its turn begins, None), or (None, the parts that answer it)."""
        name,rest=split(message.get('text'))
        if name in COMMANDS:return await getattr(self,'do_'+name)(chat,message,rest,queue)
        return self.turn(chat,await self.inputs(chat,message)),None
    async def inputs(self,chat,message):
        """A message as Codex takes it; one that begins with a skill's name gives Codex that skill."""
        name,rest=split(message.get('text'))
        skill=next((x for x in await self.skills(chat) if x['name']==name),None) if name else None
        if skill is None:return self.app.inputs(message)
        return [*self.app.inputs({**message,'text':f'${name} {rest}'.strip()}),{'type':'skill','name':name,'path':skill['path']}]
    def turn(self,chat,inputs):
        return lambda:self.app.start_turn(chat,inputs)

    # ── those that are a turn of Codex's ──

    async def do_compact(self,chat,message,rest,queue):
        async def begin():
            await self.app.on_thread(chat.id,'thread/compact/start')
            # its answer doesn't name the turn: the notification that it began does
            seen=[]
            async with asyncio.timeout(60):
                while True:
                    seen.append(d:=await queue.get())
                    if d.get('method')=='turn/started':break
            while not queue.empty():seen.append(queue.get_nowait())
            for one in seen:queue.put_nowait(one)
            return d['params']
        return begin,None
    async def do_review(self,chat,message,rest,queue):
        target={'type':'custom','instructions':rest} if rest else {'type':'uncommittedChanges'}
        return lambda:self.app.on_thread(chat.id,'review/start',target=target),None
    async def do_init(self,chat,message,rest,queue):
        return self.turn(chat,self.app.inputs({**message,'text':await asyncio.to_thread(INIT.read_text,'utf-8')})),None
    async def do_plan(self,chat,message,rest,queue):
        self.bridge.runs_with(self.bridge.live['ahp-chat:/'+chat.id],{'mode':'plan'});self.bridge.lifecycle.save_registry()
        if rest or message.get('attachments'):return self.turn(chat,self.app.inputs({**message,'text':rest})),None
        return None,[]

    # ── those the app-server only answers ──

    async def do_rename(self,chat,message,rest,queue):
        name=' '.join(rest.split())
        if not name:return None,[notice_part('Thread name cannot be empty.','warning')]
        await self.app.on_thread(chat.id,'thread/name/set',name=name)
        self.bridge.retitle(self.bridge.live['ahp-chat:/'+chat.id],name);self.bridge.lifecycle.save_registry()
        return None,[]
    async def goal(self,conn,params):
        live=self.bridge.live.get(str(params.get('channel') or ''));change=params.get('change') or {}
        if live is None:raise RpcError(NOT_FOUND,'No such chat.')
        try:
            await self.app.attached(live.chat.id)
            if live.chat.read_only:await self.bridge.adopt(live)
            await self.change_goal(live.chat,change)
        except (RuntimeError,TimeoutError) as exc:raise RpcError(-32000,str(exc)) from exc
        return {}
    async def change_goal(self,chat,change):
        """What the user does with the goal, by Codex's own calls. Codex's word of it shows in the chat (``goal_is``)."""
        live=self.bridge.live['ahp-chat:/'+chat.id]
        if change.get('kind')=='clear':
            if not (await self.app.on_thread(chat.id,'thread/goal/clear')).get('cleared'):raise RuntimeError('No goal to clear\nThis thread does not currently have a goal.')
            return self.bridge.goal_is(live,None)
        if change.get('kind')=='set':
            if goal_in(self.host.states[live.channel]):await self.app.on_thread(chat.id,'thread/goal/clear')  # another goal, not the same one under another name
            said=await self.app.on_thread(chat.id,'thread/goal/set',objective=change['objective'],status='active',origin='user')
        else:
            try:said=await self.app.on_thread(chat.id,'thread/goal/set',status=change['status'],origin='user')
            except RuntimeError as exc:
                if not str(exc).endswith(': no goal exists'):raise
                raise RuntimeError('No goal is set. Use `/goal <objective>` to create one.') from None
        self.bridge.goal_is(live,said['goal'])
    async def do_goal(self,chat,message,rest,queue):
        word=rest.lower()
        if word in ('','edit'):
            goal=(await self.app.on_thread(chat.id,'thread/goal/get')).get('goal')
            if not goal:return None,[notice_part(GOAL_USAGE+'\nNo goal is currently set.')]
            rows=[('Status',notices.GOAL.get(goal['status'],goal['status'])),('Objective',goal['objective']),('Time used',elapsed(goal.get('timeUsedSeconds'))),
                  ('Tokens used',tokens(goal.get('tokensUsed') or 0)),*([('Token budget',tokens(goal['tokenBudget']))] if goal.get('tokenBudget') is not None else [])]
            return None,[notice_part('Goal\n\n'+columns(rows),'columns')]
        change={'clear':{'kind':'clear'},'pause':{'kind':'status','status':'paused'},'resume':{'kind':'status','status':'active'}}.get(word)
        try:await self.change_goal(chat,change or {'kind':'set','objective':rest})
        except (RuntimeError,TimeoutError) as exc:return None,[notice_part(str(exc),'warning')]
        return None,[]
    async def do_diff(self,chat,message,rest,queue):
        git=lambda *args:self.bridge.files.git(chat,*args)
        code,_=await git('rev-parse','--is-inside-work-tree')
        if code:return None,[notice_part('`/diff` — not inside a git repository')]
        flags=('diff','--no-ext-diff','--no-textconv','--no-color')
        parts=[(await git(*flags))[1],(await git(*flags,'--cached'))[1]]
        for name in (await git('ls-files','--others','--exclude-standard','-z'))[1].split('\0'):
            if sum(map(len,parts))>OUTPUT_MAX:break
            if name:parts.append((await git(*flags,'--no-index','--','/dev/null',name))[1])
        return None,[notice_part(''.join(parts),'columns') or notice_part('No changes detected.')]
    async def do_mcp(self,chat,message,rest,queue):
        servers,cursor=[],None
        while True:
            page=await self.app.on_thread(chat.id,'mcpServerStatus/list',detail='toolsAndAuthOnly',cursor=cursor)
            servers+=page['data'];cursor=page.get('nextCursor')
            if not cursor:break
        lines=[line for x in servers for line in (f"• {x['name']}",*(['  '+x['toolsError']] if x.get('toolsError') else []),*('  '+tool for tool in x.get('tools') or {}))]
        return None,[notice_part('MCP Tools\n\n'+'\n'.join(lines),'columns') if lines else notice_part('No MCP servers configured.')]
    async def do_ps(self,chat,message,rest,queue):
        found,cursor=[],None
        while True:
            page=await self.app.on_thread(chat.id,'thread/backgroundTerminals/list',limit=100,cursor=cursor)
            found+=page['data'];cursor=page.get('nextCursor')
            if not cursor:break
        if not found:return None,[notice_part('No background terminals running.')]
        return None,[notice_part('Background terminals\n\n'+'\n'.join('• '+x['command'] for x in found),'columns')]
    async def do_stop(self,chat,message,rest,queue):
        await self.app.on_thread(chat.id,'thread/backgroundTerminals/clean')
        return None,[notice_part('Stopping all background terminals.')]
    async def do_status(self,chat,message,rest,queue):
        cfg,state=self.app.configs[chat.id],self.host.states['ahp-chat:/'+chat.id]
        rows=[('Model',f"{cfg.get('model')} (reasoning {cfg.get('effort')})"),('Directory',str(chat.folder)),
              ('Permissions',dict(zip(permissions.MODES,permissions.LABELS)).get(cfg.get('permissions'))),('Thread name',chat.title),
              ('Session',self.app.native[chat.id]),*([('Collaboration mode','Plan')] if cfg.get('mode')=='plan' else [])]
        usage=next((turn['usage'] for turn in reversed(state.get('turns') or []) if turn.get('usage')),{});told=usage.get('_meta') or {}
        if isinstance(total:=told.get('total'),dict):
            fresh,out=max(0,total.get('inputTokens',0)-total.get('cachedInputTokens',0)),total.get('outputTokens',0)
            rows.append(('Token usage',f'{tokens(fresh+out)} total ({tokens(fresh)} input + {tokens(out)} output)'))
        if told.get('contextTokens') is not None and told.get('contextWindow'):
            used,window=told['contextTokens'],told['contextWindow']
            rows.append(('Context window',f'{left(used,window)}% left ({tokens(used)} used / {tokens(window)})'))
        with contextlib.suppress(RuntimeError,TimeoutError):  # nobody signed in, or no plan of Codex's: no limits to say
            limits=(await self.app.rpc.call('account/rateLimits/read',{'excludeResetCreditDetails':True})).get('rateLimits') or {}
            for key in ('primary','secondary'):
                if not isinstance(one:=limits.get(key),dict) or one.get('usedPercent') is None:continue
                minutes=one.get('windowDurationMins') or 0;name={300:'5h',10080:'Weekly'}.get(minutes,f'{minutes//60}h' if minutes else 'Usage')
                resets=time.localtime(one['resetsAt']) if one.get('resetsAt') else None
                when=time.strftime('%H:%M',resets)+('' if resets[:3]==time.localtime()[:3] else f" on {resets.tm_mday} {time.strftime('%b',resets)}") if resets else ''
                rows.append((name+' limit',f"{max(0,100-one['usedPercent']):.0f}% left"+(f' (resets {when})' if when else '')))
        return None,[notice_part(columns([(name,said) for name,said in rows if said]),'columns')]
