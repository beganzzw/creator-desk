"""Windows project guard and foreground production wrapper.

python -I -B storage/project_lock.py run <project-directory> python -B prepare_flow_edit.py
"""
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path

import psutil
import pywintypes
import win32api
import win32event
import win32file
import win32ts

sys.path.insert(0, os.path.dirname(__file__))
from cache_files import paths, require
from cache_win32 import basic, identity, pin_directory

RUNTIME = re.compile(r'(?:pythonw?[\d.]*|py|node|ffmpeg[^\\/]*|ffprobe|blender|remotion|magick|avconv|deno|bun)\.exe', re.I)
RECIPE = re.compile(r'(?:prepare_flow_edit|render|retouch|export_subtitles|mix|deliver|verify|selftest|build_flow[^\\/]*)\.py$', re.I)


class Processes:
    def __init__(self, project, ids):
        self.project = str(project).casefold()
        self.folder = project.name.casefold()
        self.ids = [key.casefold() for key in ids]
        self.seen = set()
        self.refresh = 0

    def check(self):
        # Enumerate PIDs every time. Resolve the much slower command line/CWD
        # only for new processes, with periodic refresh for PID reuse/chdir.
        current = set(psutil.pids()) - {os.getpid(), 0, 4}
        now = time.monotonic()
        names = {}
        if now >= self.refresh:
            # Bulk image names avoid hundreds of separate process opens on
            # refresh. Fall back to an individual lookup for missing PIDs.
            names = {pid: name for _, pid, name, _ in win32ts.WTSEnumerateProcesses(0, 1, 0)}
            self.seen.clear()
            self.refresh = now + .5
        for pid in current - self.seen:
            try:
                name = names.get(pid) or psutil.Process(pid).name()
                if not RUNTIME.fullmatch(name):
                    continue
                proc = psutil.Process(pid)
                args = proc.cmdline()
                cwd = proc.cwd()
                require(args and cwd, f'无法确认制作进程 {name} PID {pid}')
                cmd = ' '.join(args).replace('/', '\\').casefold()
                inside = os.path.normcase(os.path.realpath(cwd)) + '\\'
                busy = (inside.startswith(self.project + '\\') or self.project + '\\' in cmd
                        or any(key in cmd for key in self.ids))
                # The foreground wrapper starts its child in the project's directory.
                script_base = cwd
                if (len(args) > 4 and 'run' in args and (pos := args.index('run')) > 0
                        and pos + 1 < len(args) and Path(cwd, args[pos-1]).resolve() == Path(__file__).resolve()):
                    script_base = Path(cwd, args[pos+1]).resolve()
                    busy |= script_base == Path(self.project)
                for arg in args[1:]:
                    # FFmpeg and editor commands may use paths relative to a
                    # series directory. Never resolve arbitrary command text.
                    value = arg.replace('/', '\\').casefold()
                    if self.folder in value.split('\\'):
                        target = os.path.normpath(os.path.join(inside, value))
                        busy |= target == self.project or target.startswith(self.project + '\\')
                    if RECIPE.fullmatch(os.path.basename(arg)):
                        script = Path(script_base, arg).resolve()
                        busy |= not script.is_file() or script.is_relative_to(self.project)
                if busy:
                    raise RuntimeError(f'工程有外部制作进程 {name} PID {pid}')
            except psutil.NoSuchProcess:
                continue
            except (psutil.Error, OSError) as exc:
                raise RuntimeError(f'无法核实外部进程 PID {pid}，禁止清理') from exc
        self.seen = current


def reserve(stack, project, ids, removable=False):
    for path in [*reversed(project.parents), project]:
        handle = stack.enter_context(pin_directory(str(path)))
    directory_id = identity(handle)
    if removable:
        stack.close()
    require(win32file.GetDriveType(project.anchor) == 3 and
            win32api.GetVolumeInformation(project.anchor)[4] == 'NTFS', '仅支持本机 NTFS 工程')
    # Both editions share one physical project, even across sessions.
    mutex = win32event.CreateMutex(None, False, 'Global\\CreatorDesk.Flow.' + directory_id)
    stack.callback(mutex.Close)
    require(win32event.WaitForSingleObject(mutex, 0) == win32event.WAIT_OBJECT_0, '工程制作或清理锁冲突')
    stack.callback(win32event.ReleaseMutex, mutex)
    processes = Processes(project, ids)
    processes.check()
    return processes


def gate(stack, path):
    # All audited recipes call Path.read_bytes on flow-edit.json BEFORE any
    # cache operation. CRT open does not share DELETE. Request the right but
    # never set a disposition. Share only reads, denying rename and writes.
    handle = win32file.CreateFile(str(path), 0x80010000, 1, None, 3,
                                  win32file.FILE_FLAG_OPEN_REPARSE_POINT, None)
    stack.callback(handle.Close)
    require(not basic(int(handle)).attrs & 0x410 and win32file.GetFileInformationByHandle(handle)[7] == 1,
            f'制作输入含链接或类型异常 {path.name}')
    try:
        with path.open('rb'):
            raise RuntimeError(f'无法阻止旧脚本读取 {path.name}')
    except PermissionError as exc:
        require(exc.errno == 13, '旧脚本互斥状态未知')


class Watch:
    """Detect uncooperative writers. A directory share mode alone cannot do this."""
    def __init__(self, stack, cache, names_only=False):
        self.mask = 1 | 2 if names_only else 1 | 2 | 8 | 16
        flags = win32file.FILE_FLAG_BACKUP_SEMANTICS | win32file.FILE_FLAG_OVERLAPPED
        self.handle = win32file.CreateFile(str(cache), 1, 3, None, 3, flags, None)
        stack.callback(self.handle.Close)
        self.data = win32file.AllocateReadBuffer(65536)
        self.op = pywintypes.OVERLAPPED()
        self.op.hEvent = win32event.CreateEvent(None, True, False, None)
        self.arm()
        stack.callback(self.stop)

    def arm(self):
        # File/directory names, sizes and last writes. NTFS buffers events
        # between successive reads on this handle. Overflow is a conflict.
        win32file.ReadDirectoryChangesW(self.handle, self.data, False, self.mask, self.op)

    def stop(self):
        win32file.CancelIo(self.handle)
        win32event.WaitForSingleObject(self.op.hEvent, win32event.INFINITE)

    def check(self):
        while win32event.WaitForSingleObject(self.op.hEvent, 0) == win32event.WAIT_OBJECT_0:
            size = win32file.GetOverlappedResult(self.handle, self.op, False)
            require(size, '无法确认缓存目录变化')
            for action, name in win32file.FILE_NOTIFY_INFORMATION(self.data, size):
                require(action == 2, f'清理期间缓存发生写入或替换 {name}')
            self.arm()


def probe_files(cache):
    # The manifest worker checks identity, links and contents separately.
    # Here we need only a sharing violation test, never a data read/fstat.
    def probe(batch):
        for path in batch:
            try:
                win32file.CreateFile(path, 1, 1, None, 3, win32file.FILE_FLAG_OPEN_REPARSE_POINT, None).Close()
            except pywintypes.error as exc:
                raise RuntimeError(f'无法确认缓存文件空闲 {os.path.basename(path)} ({exc.winerror})') from exc

    files = []
    with os.scandir(cache) as entries:
        for entry in entries:
            require(entry.name == '.sig' or re.fullmatch(r't[0-9]{4,}\.png', entry.name),
                    f'缓存含临时或未知文件 {entry.name}')
            require(not entry.stat(follow_symlinks=False).st_file_attributes & 0x410, '缓存含目录或重解析点')
            files.append(entry.path)
    if len(files) < 64:
        return probe(files)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(probe, (files[i:i + 32] for i in range(0, len(files), 32))))


def serve():
    request = json.loads(sys.stdin.readline())
    if request.get('purge') is True and request.get('cacheKind') == 'project':
        from project_files import purge_layout, relative
        name = relative(request['relativePath'])
        purge_layout(name, dict(roots=request['roots'], workId=request['workIds'][0]))
        project = Path(request['root']) / name
    else:
        project, cache = paths(request['root'], request['relativePath'])
    with ExitStack() as stack:
        if request.get('cacheKind') == 'project':
            monitors = []
            targets = [project] + [Path(request['root']) / path for path in request['roots']]
            require(all(t.is_relative_to(Path(request['root'])) and '..' not in t.parts for t in targets), '工程目录越界')
            for target in dict.fromkeys(targets):
                child = stack.enter_context(ExitStack())
                monitors.append(reserve(child, target, request['workIds'], True))
            print('ok', flush=True)
            for line in sys.stdin:
                require(line == 'check\n' and not request['probe'], '无效工程锁请求')
                try:
                    for monitor in monitors:
                        monitor.check()
                except Exception as error:
                    print('工程锁冲突 ' + ' '.join(str(error).splitlines()), flush=True)
                    sys.stdin.read()
                    return
                print('ok', flush=True)
            return
        processes = reserve(stack, project, request['workIds'])
        if request.get('cacheKind') in ('webpack', 'deep'):
            if request['cacheKind'] == 'deep':
                dirs = {}
                path = project
                for part in ('work', 'production', 'master-work'):
                    path = path / part
                    stack.enter_context(pin_directory(str(path)))
                dirs['master'] = (path, None)
                for name in ('clips', 'exports'):
                    if os.path.lexists(path / name):
                        dirs[name] = (path / name, stack.enter_context(pin_directory(str(path / name))))
            else:
                from webpack_cache import directories
                dirs, _ = directories(stack, project)
            require(dirs or request['probe'], '编译缓存目录不存在')
            watchers = [Watch(stack, folder, names_only=not key or key == 'master') for key, (folder, _) in dirs.items()]
            processes.seen.clear()
            processes.check()
            print('ok', flush=True)
            for line in sys.stdin:
                require(line == 'check\n' and not request['probe'], '无效工程锁请求')
                try:
                    processes.check()
                    for watcher in watchers:
                        watcher.check()
                except Exception as error:
                    print('工程锁冲突 ' + ' '.join(str(error).splitlines()), flush=True)
                    sys.stdin.read()
                    return
                print('ok', flush=True)
            return
        try:
            for path in (cache.parent.parent, cache.parent, cache):
                stack.enter_context(pin_directory(str(path)))
        except FileNotFoundError:
            require(request['probe'], '缓存目录不存在')
            print('ok', flush=True)
            return
        if not request['probe']:
            gate(stack, cache.parent / 'flow-edit.json')
            for script in ('render.py', 'export_subtitles.py', 'retouch.py'):
                if os.path.lexists(project / script):
                    gate(stack, project / script)
        watch = Watch(stack, cache)
        probe_files(cache)
        # A legacy producer could have read the plan between the first
        # snapshot and gate acquisition. Do a full scan under the gate.
        processes.seen.clear()
        processes.check()
        watch.check()
        print('ok', flush=True)
        for line in sys.stdin:
            require(line == 'check\n' and not request['probe'], '无效工程锁请求')
            try:
                processes.check()
                watch.check()
            except Exception as error:
                print('工程锁冲突 ' + ' '.join(str(error).splitlines()), flush=True)
                # Remain locked while the caller stops and audits the worker.
                sys.stdin.read()
                return
            print('ok', flush=True)


if __name__ == '__main__':
    try:
        if sys.argv[1:2] == ['run']:
            project = Path(os.path.abspath(sys.argv[2]))
            with ExitStack() as stack:
                reserve(stack, project, [])
                sys.exit(subprocess.call(sys.argv[3:], cwd=project))
        else:
            serve()
    except Exception as error:
        print('工程锁失败 ' + ' '.join(str(error).splitlines()), flush=True)
        sys.exit(1)
