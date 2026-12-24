from __future__ import annotations
import asyncio,base64,fnmatch,hashlib,json,mimetypes,os,shutil,time,uuid
from itertools import islice
from pathlib import Path
from base import file_uri
from native import HOME,find_rg
from saint_elmo_kit import find_text
from saint_elmo_kit.host import RpcError,PERMISSION_DENIED,NOT_FOUND,ALREADY_EXISTS,CONFLICT,INVALID_PARAMS

#: The bridge's attachment store (Fire's uploads for Codex chats), in Fire's folder, never in ~/.codex.
ATTACHMENTS=HOME/'attachments'/'codex'
UPLOAD_LIMIT=50*1024*1024

def uri_path(uri):
    from fire_engine.desktop_platform import for_system, path_from_uri
    resolved = path_from_uri(uri)
    if resolved is None:
        local = 'Only local file URIs are supported.'
        raise RpcError(INVALID_PARAMS, for_system(mac=local, windows="Expected an absolute file URI.", linux=local))
    return Path(resolved)

class Files:
    def __init__(self,bridge):
        self.bridge=bridge
        for name in ('read','list','resolve','write','mkdir','move','copy','delete'):
            bridge.host.requests['resource'+name.title()]=getattr(self,'resource_'+name)
        for name,fn in [('findPaths',self.find),('search',self.search),('gitStatus',self.git_status),('gitDiff',self.git_diff)]:bridge.host.requests['x-saint-elmo/'+name]=fn
        # Attachments: Codex's app takes images and files; app-server takes them as paths (localImage, and
        # the file named in the message, as the app does), with no upload store of its own. So the bridge keeps one,
        # as the Claude Code bridge does: the page's bytes land here, and the turn names the stored file to Codex.
        self.uploads={}
        for step in ('Start','Append','Commit','Abort'):bridge.host.requests['x-saint-elmo/attachmentUpload'+step]=getattr(self,'upload_'+step.lower())
    def roots(self):return {l.chat.folder.resolve() for l in self.bridge.live.values() if str(l.chat.folder)!='/'}|{ATTACHMENTS.resolve()}
    async def upload_start(self,conn,params):
        self.chat(params)
        name=os.path.basename(str(params.get('name') or 'file')).strip() or 'file'
        if name in ('.','..'):name='file'
        upload_id=str(uuid.uuid4());self.uploads[upload_id]=(name,bytearray());return {'uploadId':upload_id}
    async def upload_append(self,conn,params):
        upload=self.uploads.get(params.get('uploadId'))
        if upload is None:raise RpcError(NOT_FOUND,'No such upload.')
        if int(params.get('offset') or 0)!=len(upload[1]):raise RpcError(INVALID_PARAMS,'Out of order.')
        upload[1].extend(base64.b64decode(params.get('contentBase64') or ''))
        if len(upload[1])>UPLOAD_LIMIT:
            self.uploads.pop(params.get('uploadId'),None);raise RpcError(INVALID_PARAMS,'Attachments are limited to 50 MB.')
        return {'receivedBytes':len(upload[1])}
    async def upload_commit(self,conn,params):
        upload=self.uploads.pop(params.get('uploadId'),None)
        if upload is None:raise RpcError(NOT_FOUND,'No such upload.')
        folder=ATTACHMENTS/params['uploadId'];folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        path=folder/upload[0];path.write_bytes(bytes(upload[1]));os.chmod(path,0o600)
        return {'path':str(path),'name':upload[0],'byteLength':len(upload[1])}
    async def upload_abort(self,conn,params):
        self.uploads.pop(params.get('uploadId'),None);return {'aborted':True}
    def chat(self,params):
        l=self.bridge.live.get(params.get('channel'))
        if not l:raise RpcError(NOT_FOUND,'No such chat.')
        return l.chat
    def _inside(self, path: Path) -> Path:
        resolved = Path(os.path.abspath(path))
        try:
            real = resolved.resolve()
        except OSError:
            real = resolved
        blocked=[Path.home()/'.codex',Path.home()/'Library/Keychains',Path.home()/'.ssh',Path.home()/'.aws',HOME/'homes']
        for prefix in blocked:
            if (real==prefix or prefix in real.parents) and not (Path.home()/'.codex/attachments') in real.parents:
                raise RpcError(PERMISSION_DENIED,'Credential or control-store access is not exposed.')
        if not any(real==root or root in real.parents for root in self.roots()):
            raise RpcError(PERMISSION_DENIED,'Outside the chats folders.')
        return real

    def _path(self, params: dict, key: str = "uri") -> Path:
        return self._inside(uri_path(params.get(key) or ""))

    @staticmethod
    def _etag(path: Path) -> str:
        info = path.stat()
        return hashlib.sha256(f"{info.st_size}:{info.st_mtime_ns}".encode()).hexdigest()[:16]

    async def resource_read(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.is_file():
            raise RpcError(NOT_FOUND, "No such file.")
        data = path.read_bytes()
        position = int(params.get("position") or 0)
        length = params.get("length")
        chunk = data[position: position + int(length)] if isinstance(length, int) else data[position:]
        encoding = params.get("encoding") or "base64"
        payload = chunk.decode("utf-8", "replace") if encoding == "utf-8" else base64.b64encode(chunk).decode()
        result = {"data": payload, "encoding": encoding, "size": len(data)}
        kind = mimetypes.guess_type(path.name)[0]
        if kind:
            result["contentType"] = kind
        return result

    async def resource_list(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.is_dir():
            raise RpcError(NOT_FOUND, "No such folder.")
        return {"entries": [{"name": p.name, "type": "directory" if p.is_dir() else "file"}
                            for p in sorted(path.iterdir())]}

    async def resource_resolve(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.exists():
            raise RpcError(NOT_FOUND, "No such file.")
        info = path.stat()
        result = {"uri": file_uri(path.resolve()), "type": "directory" if path.is_dir() else "file",
                  "size": info.st_size,
                  "mtime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(info.st_mtime))}
        if path.is_file():
            result["etag"] = self._etag(path)
        return result

    async def resource_write(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if params.get("createOnly") and path.exists():
            raise RpcError(ALREADY_EXISTS, "The file exists.")
        if params.get("ifMatch") is not None and (not path.exists() or self._etag(path) != params["ifMatch"]):
            raise RpcError(CONFLICT, "The file changed since it was read.")
        raw = params.get("data") or ""
        data = raw.encode() if params.get("encoding") == "utf-8" else base64.b64decode(raw)
        mode = params.get("mode") or "truncate"
        if mode == "append" and path.exists():
            data = path.read_bytes() + data
        elif mode == "insert" and path.exists():
            old = path.read_bytes()
            at = int(params.get("position") or 0)
            data = old[:at] + data + old[at:]
        path.write_bytes(data)
        return {}

    async def resource_mkdir(self, conn: Conn, params: dict) -> dict:
        self._path(params).mkdir(parents=True, exist_ok=True)
        return {}

    async def resource_move(self, conn: Conn, params: dict) -> dict:
        source, target = self._path(params, "source"), self._path(params, "destination")
        if params.get("failIfExists") and target.exists():
            raise RpcError(ALREADY_EXISTS, "The destination exists.")
        if not source.exists():
            raise RpcError(NOT_FOUND, "No such file.")
        shutil.move(str(source), str(target))
        return {}

    async def resource_copy(self, conn: Conn, params: dict) -> dict:
        source, target = self._path(params, "source"), self._path(params, "destination")
        if params.get("failIfExists") and target.exists():
            raise RpcError(ALREADY_EXISTS, "The destination exists.")
        if source.is_dir():
            shutil.copytree(source, target, dirs_exist_ok=True)
        elif source.exists():
            shutil.copy2(source, target)
        else:
            raise RpcError(NOT_FOUND, "No such file.")
        return {}

    async def resource_delete(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if path in self.roots():
            raise RpcError(PERMISSION_DENIED, "The fixture's folder stays.")
        if path.is_dir():
            if not params.get("recursive") and any(path.iterdir()):
                raise RpcError(INVALID_PARAMS, "The folder is not empty.")
            shutil.rmtree(path)
        elif path.exists():
            path.unlink()
        else:
            raise RpcError(NOT_FOUND, "No such file.")
        return {}


    SKIP={'.git','node_modules','.codex','.ssh','.aws','.venv','__pycache__'}
    def _walk(self,folder,limit=20000):
        """The folder's files without ripgrep: a bounded walk that skips what rg's globs skip."""
        out=[]
        for root,dirs,files in os.walk(folder):
            dirs[:]=[d for d in dirs if d not in self.SKIP and not (Path(root)/d).match('Library/Keychains')]
            out+=[Path(root)/f for f in files]
            if len(out)>=limit:break
        return out[:limit]
    async def paths(self,chat):
        rg=find_rg()
        if rg is None:return self._walk(chat.folder)
        p=await asyncio.create_subprocess_exec(rg,'--files','--hidden','-g','!.git','-g','!node_modules','-g','!.codex','-g','!.ssh','-g','!.aws','-g','!Library/Keychains',str(chat.folder),stdout=-1,stderr=-3)
        out,_=await p.communicate();return [Path(x) for x in out.decode().splitlines()]
    def own(self,chat,paths,wanted=lambda path:True):
        """The chat's own files among ``paths``: their real place is in its folder, and nothing held (``_inside``)."""
        for path in paths:
            if not wanted(path):continue
            try:self._inside(path)
            except RpcError:continue
            if find_text.inside(chat.folder,path):yield path
    async def find(self,conn,params):
        chat=self.chat(params);query=str(params.get('query') or '').lower();limit=min(int(params.get('limit') or 100),1000)
        name=lambda path:str(path.relative_to(chat.folder))
        paths=await self.paths(chat)
        out=await asyncio.to_thread(lambda:list(islice(self.own(chat,paths,lambda path:query in name(path).lower()),limit+1)))
        return {'paths':[{'uri':file_uri(p),'relativePath':name(p)} for p in out[:limit]],'truncated':len(out)>limit}
    async def search(self,conn,params):
        chat=self.chat(params);params={**params,'limit':min(int(params.get('limit') or 200),1000)}
        if not params.get('query'):raise RpcError(INVALID_PARAMS,'Say what to search for.')
        paths=await self.paths(chat)
        files=await asyncio.to_thread(lambda:list(self.own(chat,paths)))
        try:return await find_text.search(chat.folder,files,params,lambda path:file_uri(Path(path)))
        except find_text.SearchFailed as exc:raise RpcError(INVALID_PARAMS,str(exc)) from None
    async def git(self,chat,*args):
        env={**os.environ,'GIT_OPTIONAL_LOCKS':'0'}
        from fire_engine.desktop_platform import for_system
        exe=for_system(mac='/usr/bin/git',windows='git',linux='git')
        try:
            p=await asyncio.create_subprocess_exec(
                exe,'-C',str(chat.folder),*args,
                stdout=-1,stderr=-1,env=env,
            )
        except FileNotFoundError:
            # Git is not installed: answer like a folder that is not a repo.
            return 127,''
        out,err=await p.communicate();return p.returncode,out.decode(errors='replace')
    async def git_status(self,conn,params):
        c=self.chat(params);code,out=await self.git(c,'status','--porcelain=v1','-z');_,branch=await self.git(c,'branch','--show-current')
        if code:return {'branch':None,'files':[]}
        files=[];parts=iter(out.split('\0'))
        for x in parts:
            if not x:continue
            files.append({'uri':file_uri(c.folder/x[3:]),'status':x[:2],'staged':x[0] not in (' ','?')})
            if 'R' in x[:2] or 'C' in x[:2]:next(parts,None)
        return {'branch':branch.strip() or None,'files':files}
    async def git_diff(self,conn,params):
        c=self.chat(params);args=['diff','--no-ext-diff','--no-color']
        if params.get('staged'):args.append('--cached')
        if params.get('uri'):args+=['--',str(self._path(params))]
        code,out=await self.git(c,*args);return {'diff':out[:1000000],'truncated':len(out)>1000000}
