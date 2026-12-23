"""NTFS project removal. Only enumerated files and pinned, empty directories qualify."""
import ctypes as c
import hashlib
import json
import os
import re
import shutil
import tempfile
import sys
import time
from contextlib import ExitStack
from pathlib import Path

import pywintypes
import win32api
import win32event
import win32file

from cache_win32 import basic, final_path, identity, pin_directory, regular, set_info, unlink_checked


def require(ok, message):
    if not ok:
        raise ValueError(message)


def relative(value):
    require(isinstance(value, str), '工程路径无效')
    parts = re.split(r'[\\/]', value)
    for part in parts:
        require(part and not part.endswith(('.', ' ')) and not os.path.isreserved(part)
                and not re.search(r'[<>:"|?*\x00-\x1f]', part), '工程路径不规范')
    return '/'.join(parts)


def purge_layout(project, removal):
    parts = project.split('/')
    require(removal.get('roots') == [project] and not removal.get('keep') and
            not any(p.startswith('.') or p.casefold() in {'自媒体工作台', 'node_modules', '_old'} for p in parts),
            '禁止删除该作品目录')
    match = re.fullmatch(r'Google Colab Studio/([0-9]+)-[^/]+', project)
    if match:
        key = 'colab-' + match[1].zfill(2)
    else:
        require(len(parts) == 3 and parts[1] == '交付' and parts[2] not in
                {'策划', '历史版本', '素材', '参考', '模板', '预览'}, '未授权的作品目录')
        key = 'delivery-' + hashlib.sha256((parts[0] + '/' + parts[2]).encode()).hexdigest()[:20]
    require(removal.get('workId') == key, '目录与作品编号不一致')
    return [project], [], {}


def layout(project, removal):
    require(isinstance(removal, dict), '缺少工程清理范围')

    def paths(key):
        values = removal.get(key)
        require(isinstance(values, list) and values, '缺少工程目录 ' + key)
        names = sorted(relative(value) for value in values)
        require(len(set(n.casefold() for n in names)) == len(names), '工程目录重复')
        return names

    roots, keep = paths('roots'), paths('keep')
    if re.fullmatch(r'调查视频/projects/[\w-]+', project):
        valid = roots == [project + '/work'] and keep == [project + '/outputs']
    elif re.fullmatch(r'海外历史悬疑/[0-9]+-[^/]+', project):
        valid = set(roots) <= {project + '/assets', project + '/work'} and all(
            re.fullmatch(r'海外历史悬疑/交付/[^/]+', k) for k in keep)
    elif re.fullmatch(r'ai知识大赏/白板/(episodes|build)/[0-9]{2}-[^/]+', project):
        title = project.split('/')[-1]
        valid = set(roots) <= {f'ai知识大赏/白板/{section}/{title}' for section in ('episodes', 'build')} and all(
            re.fullmatch(r'ai知识大赏/交付/[^/]+', k) for k in keep)
    elif re.fullmatch(r'金子vlog/金子day[0-9]{2}', project):
        day = project.split('/')[-1]
        valid = all(re.fullmatch(project + '/(?:草稿|素材|vo|colab-specs|' + day + '(?:_[^/]+)?)', r) for r in roots) and all(
            k in {project + '/' + name for name in ('成片', '封面', '发布', '脚本', '审查', 'out')} for k in keep)
    else:
        valid = False
    require(valid and not any('交付' in r for r in roots), '未授权的工程或保留目录')
    hashes = removal.get('keepHashes')
    require(isinstance(hashes, dict) and hashes, '缺少交付文件 SHA256')
    expected = {}
    for name, sha in hashes.items():
        name = relative(name)
        require(name not in expected and isinstance(sha, str) and re.fullmatch('[a-fA-F0-9]{64}', sha), '交付文件 SHA256 无效')
        expected[name] = sha.lower()
    return roots, keep, expected


class Watch:
    """One subtree notification queue per root, avoiding a tree scan per frame."""
    def __init__(self, stack, path):
        self.handle = win32file.CreateFile(str(path), 1, 7, None, 3, 0x42000000, None)
        stack.callback(self.handle.Close)
        self.event = win32event.CreateEvent(None, True, False, None)
        stack.callback(self.event.Close)
        self.buffer = win32file.AllocateReadBuffer(65536)
        self.pending = set()
        self.folders = set()
        self.start()
        stack.callback(self.close)

    def start(self):
        self.io = pywintypes.OVERLAPPED()
        self.io.hEvent = self.event
        win32event.ResetEvent(self.event)
        # Watch names, size and last write. A child deletion may also change
        # its parent directory's timestamp, but must never modify another file.
        self.active = False
        win32file.ReadDirectoryChangesW(self.handle, self.buffer, True, 0x1b, self.io)
        self.active = True

    def check(self):
        while win32event.WaitForSingleObject(self.event, 0) == 0:
            count = win32file.GetOverlappedResult(self.handle, self.io, False)
            require(count, '工程目录变更记录溢出')
            for action, name in win32file.FILE_NOTIFY_INFORMATION(self.buffer, count):
                if action == 3 and name in self.folders:
                    continue
                require(action == 2 and name in self.pending, '工程目录发生变化 ' + name)
                self.pending.remove(name)
            self.start()

    def close(self):
        if self.handle is not None:
            if self.active:
                win32file.CancelIo(self.handle)
                win32event.WaitForSingleObject(self.event, win32event.INFINITE)
            self.handle.Close()
            self.handle = None


def retry_open(name, attempt, recheck=None):
    # Retry only acquisition, never an unlink whose outcome could be uncertain.
    for delay in (.1, .2, .4, .8, 1, 1, 1, None):
        try:
            return attempt()
        except (OSError, pywintypes.error) as error:
            if error.winerror != 32:
                raise
            if delay is None:
                raise ValueError(f'文件持续被占用（WinError 32），请关闭相关预览或编辑程序后重新预检。{name}') from error
        time.sleep(delay)
        if recheck:
            recheck()


def candidate(path, name, remove):
    # Read-only inventory avoids opening thousands of scripts for content
    # scans. On removal, test DELETE with exclusive sharing for the full list
    # before the first callback. Only regular() + unlink_checked() deletes.
    text = str(path)
    access, share = (0x10080, 0) if remove else (0x80, 1)
    handle = retry_open(name, lambda: win32file.CreateFile(text, access, share, None, 3, 0x02200000, None))
    try:
        raw = int(handle)
        data = basic(raw)
        require(not data.attrs & 0x410, '禁止链接、重解析点或目录 ' + name)
        buf = c.create_unicode_buffer(len(text.encode('utf-16-le')) // 2 + 5)
        require(final_path(raw, buf, len(buf), 0) == len(buf) - 1 and buf.value == '\\\\?\\' + text,
                '真实路径不匹配 ' + name)
        info = win32file.GetFileInformationByHandle(handle)
        require(info[7] == 1, '禁止硬链接 ' + name)
        size = (info[5] << 32) | (info[6] & 0xffffffff)
        return dict(name=name, bytes=size, id=identity(raw), created=str(data.created),
                    modified=str(data.written), changed=str(data.changed))
    finally:
        handle.Close()


def remove_empty(path, pin, stamp):
    # The read pin denies DELETE. Reopen with DELETE under still-pinned parents,
    # then compare identity on the very handle that receives FileDispositionInfo.
    pin.close()
    handle = win32file.CreateFile(str(path), 0x10080, 3, None, 3, 0x02200000, None)
    try:
        raw = int(handle)
        data = basic(raw)
        require(data.attrs & 0x410 == 0x10 and (identity(raw), data.created) == stamp, '清理目录被替换')
        require(not os.listdir(path), '清理目录非空')
        disposition = c.c_ubyte(1)
        if not set_info(raw, 4, c.byref(disposition), c.sizeof(disposition)):
            raise c.WinError(c.get_last_error())
    finally:
        handle.Close()


def execute(stack, root, relative_path, removal, remaining, remove, send, purge=False):
    require(isinstance(root, str) and re.fullmatch(r'[A-Za-z]:[\\/].+', root), '内容根目录无效')
    base = Path(root[0].upper() + ':/' + relative(root[3:].rstrip('/\\')))
    project = relative(relative_path)
    if purge:
        require(removal.get('purge') is True and not removal.get('archiveOnly'), '缺少作品删除授权')
        if remove:
            require(remaining and remaining.get('category') == 'purge', '彻底删除作品需单独预检')
        roots, keep, expected = purge_layout(project, removal)
    else:
        roots, keep, expected = layout(project, removal)
    require(win32file.GetDriveType(base.anchor) == 3 and win32api.GetVolumeInformation(base.anchor)[4] == 'NTFS',
            '仅支持本机 NTFS 工程')
    pins, stamps, watches = {}, {}, {}
    files, retained, directories, missing = [], [], [], []

    def pin(path):
        if path in pins:
            return
        if path.parent != path:
            pin(path.parent)
        ctx = stack.enter_context(ExitStack())
        handle = ctx.enter_context(pin_directory(str(path)))
        pins[path] = ctx
        stamps[path] = (identity(handle), basic(handle).created)

    archive = []
    evidence_root = Path('work/正式交付')

    def evidence(path, tree, name):
        suffix = path.relative_to(tree / evidence_root).as_posix()
        with regular(str(path)) as (stream, meta):
            sha = hashlib.file_digest(stream, 'sha256').hexdigest()
        target = keep[0] + '/工程核验归档/正式交付/' + suffix
        if target in expected:
            require(expected[target] == sha, '核验归档同名文件内容不同 ' + target)
        elif sha not in expected.values():
            known = (suffix in {'工作台更新前.json', '工作台更新后.json', '正式播放页回读.json'} or
                     re.fullmatch(r'工作台核对/[^/]+\.(json|png)', suffix) or
                     re.fullmatch(r'工作台核对/验证脚本/[^/]+\.mjs', suffix))
            require(known and len(keep) == 1, '正式交付含未独立保存的文件 ' + name)
            require(not os.path.lexists(base / target), '核验归档路径冲突 ' + target)
            archive.append(dict(source=name, target=target, sha256=sha, bytes=meta['bytes']))
        return sha

    def walk(folder, tree, preserve, staged=False, proof=False):
        if not preserve:
            directories.append((folder, tree))
        with os.scandir(folder) as entries:
            children = sorted(entries, key=lambda e: e.name)
        require(len({e.name.lower() for e in children}) == len(children), '目录存在大小写冲突 ' + str(folder))
        for entry in children:
            path = folder / relative(entry.name)
            name = path.relative_to(base).as_posix()
            require(not re.search(r'(?:^|[.-])(?:wip|partial|crdownload|incomplete|running)$|\.(?:tmp|part)$', entry.name, re.I),
                    '发现未完成任务标记 ' + name)
            if purge:
                require(not re.search(r'发布记录|发布回执|平台回执|发布结果|已发布|已预约|receipt', entry.name, re.I),
                        '发现可能的发布记录，保留作品 ' + name)
                require(entry.name.casefold() not in {'.git', '.svn', '.hg', 'desktop.ini', 'node_modules'}, '发现受保护目录或文件 ' + name)
            if entry.is_dir(follow_symlinks=False):
                staging = (project.startswith('ai知识大赏/白板/') and tree.parent.name == 'build'
                           and path.relative_to(tree).as_posix() == 'work/交付暂存')
                records = (project.startswith('ai知识大赏/白板/') and tree.parent.name == 'build'
                           and path.relative_to(tree).as_posix() == evidence_root.as_posix())
                require(preserve or staging or records or ('交付' not in entry.name and entry.name.casefold() != 'outputs'),
                        '禁止清理嵌套交付 ' + name)
                pin(path)
                watches[tree].folders.add(str(path.relative_to(tree)))
                walk(path, tree, preserve, staged or staging, proof or records)
            elif preserve:
                stream, meta = stack.enter_context(regular(str(path)))
                sha = hashlib.file_digest(stream, 'sha256').hexdigest()
                require(expected.get(name) == sha, '交付文件 SHA256 或清单变化 ' + name)
                retained.append([name, meta, sha])
            else:
                if staged:
                    # Whiteboard stages its exports before copying them into the final package.
                    # Only signed-off QA reports may differ from their earlier working drafts.
                    with regular(str(path)) as (stream, _):
                        sha = hashlib.file_digest(stream, 'sha256').hexdigest()
                    if sha not in expected.values():
                        report = path.name == '发布包验收.json' or path.name.endswith('改版核对.json')
                        suffix = path.relative_to(tree / 'work' / '交付暂存').as_posix()
                        require(report and any(k + '/发布包/' + suffix in expected for k in keep),
                                '交付暂存含未独立交付的文件 ' + name)
                if purge:
                    with regular(str(path)) as (source, _):
                        sha = hashlib.file_digest(source, 'sha256').hexdigest()
                else:
                    sha = evidence(path, tree, name) if proof else None
                item = candidate(path, name, remove)
                if sha:
                    item['sha256'] = sha
                files.append(item)

    pin(base)
    for name in keep + roots:
        path = base / name
        pin(path.parent)
        try:
            pin(path)
        except FileNotFoundError:
            require(name in roots, '保留目录不存在 ' + name)
            missing.append(path)
            continue
        watches[path] = Watch(stack, path)
        walk(path, path, name in keep)
    require(len(retained) == len(expected), '交付文件清单不完整')

    def check():
        for watch in watches.values():
            watch.check()
        for path in missing:
            require(not os.path.lexists(path), '工程目录新增 ' + str(path))

    check()
    files.sort(key=lambda f: f['name'])
    binding = [str(base), project, roots, keep, [(str(p), stamp) for p, stamp in stamps.items()], retained]
    directory_id = hashlib.sha256(json.dumps(binding).encode()).hexdigest()
    extra = {'category': 'purge'} if purge else {}
    if any('sha256' in f for f in files):
        source = [(str(folder), stamps[folder]) for folder, _ in directories]
        extra['sourceId'] = hashlib.sha256(json.dumps(source).encode()).hexdigest()
    size = sum(f['bytes'] for f in files)
    if remaining is not None:
        require(remaining['directoryId'] == directory_id, '工程目录或交付文件变化')
        require(remaining['files'] == files, '工程剩余文件清单变化')
    if purge:
        require(files and not missing, '作品目录缺失或为空')
    if removal.get('archiveOnly') is True:
        require(not remove and archive and remaining and remaining.get('archive') == archive, '核验归档清单变化')
        # No deletion in this worker. Pin each parent, create without replacement,
        # then verify every copy again in a fresh delivery scan under the project lock.
        for item in archive:
            dest = base / item['target']
            folder = base / keep[0]
            for part in dest.parent.relative_to(folder).parts:
                folder /= part
                folder.mkdir(exist_ok=True)
                pin(folder)
            with regular(str(base / item['source'])) as (stream, _):
                with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
                    shutil.copyfileobj(stream, tmp)
                    tmp.flush()
                    os.fsync(tmp.fileno())
                with regular(tmp.name) as (copy, _):
                    require(hashlib.file_digest(copy, 'sha256').hexdigest() == item['sha256'], '核验归档复制失败 ' + item['source'])
                os.rename(tmp.name, dest)  # NTFS rename fails if the destination already exists.
        send(manifest=dict(archived=len(archive)))
        return
    if remove:
        require(not archive, '核验资料尚未归档，禁止删除')
        require(directories and remaining and remaining['bytes'] == size and remaining['reason'] == '', '工程清单无效')
    # For a complete work there is no fallback delivery. Hold all exclusive
    # handles before allowing the first unlink, including the catalog inputs.
    secured = {}
    if remove and purge:
        for file in files:
            path = base / file['name']
            ctx = stack.enter_context(ExitStack())
            stream, meta = retry_open(file['name'], lambda: ctx.enter_context(regular(str(path), delete=True)), check)
            meta.update(name=file['name'], sha256=hashlib.file_digest(stream, 'sha256').hexdigest())
            require(meta == file, '作品文件发生变化 ' + file['name'])
            secured[file['name']] = (ctx, stream, meta)
        check()
    send(manifest=dict(files=files, bytes=size, directoryId=directory_id, reason='' if directories else '无缓存',
                       **extra, **({'archive': archive} if archive else {})))
    if not remove:
        return
    for i, file in enumerate(files):
        if sys.stdin.readline() != 'ok\n':
            return
        check()
        path = base / file['name']
        def recheck():
            check()
            send(retry=i + 1)
            require(sys.stdin.readline() == 'ok\n', '工程锁已中断')
            check()

        with ExitStack() as opened:
            if purge:
                ctx, stream, actual = secured.pop(file['name'])
                opened.callback(ctx.close)
            else:
                stream, actual = retry_open(file['name'], lambda: opened.enter_context(regular(str(path), delete=True)), recheck)
            check()
            actual['name'] = file['name']
            if not purge and 'sha256' in file:
                actual['sha256'] = hashlib.file_digest(stream, 'sha256').hexdigest()
            require(actual == file, '文件身份或内容变化 ' + file['name'])
            root_path = next(base / r for r in roots if file['name'].startswith(r + '/'))
            watches[root_path].pending.add(str(path.relative_to(root_path)))
            unlink_checked(stream)
        send(removed=i + 1)
    if sys.stdin.readline() != 'ok\n':
        return
    for path, tree in reversed(directories):
        check()
        if path == tree:
            watches.pop(tree).close()
        else:
            watches[tree].pending.add(str(path.relative_to(tree)))
        remove_empty(path, pins[path], stamps[path])
        if path == tree:
            missing.append(path)
    check()
    send(done=True)
