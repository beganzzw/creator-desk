"""Private pipe worker for files.mjs. Only the two known rendering recipes are supported."""
import hashlib
import json
import os
import re
import sys
from contextlib import ExitStack
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))  # -I excludes the script directory
from cache_win32 import basic, identity, pin_directory, regular, unlink_checked

CACHE = ['assets', 'flow-generated', 'timeline-frames']
V2 = b'dis-optflow-30fps-1080x1920-lanczos-cas-v2'
V4 = b'dis-optflow-30fps-1080x1920-lanczos-unsharp-v4'
PNG_HEADER = bytes.fromhex('89504e470d0a1a0a0000000d494844520000043800000780')  # 1080 x 1920
IEND = b'\x00\x00\x00\x00IEND\xaeB\x60\x82'


def send(**message):
    print(json.dumps(message, separators=(',', ':')), flush=True)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def paths(root, relative):
    require(isinstance(root, str) and re.fullmatch(r'[A-Za-z]:[\\/].+', root), '内容根目录无效')
    require(isinstance(relative, str), '工程路径无效')
    parts = re.split(r'[\\/]', relative)
    if parts[-3:] == CACHE:
        parts = parts[:-3]
    require(parts and not any(p.lower() in {'交付', '自媒体工作台', '_old', *CACHE} or p.endswith('交付') for p in parts),
            '禁止清理该工程路径')
    for p in re.split(r'[\\/]', root[3:].rstrip('/\\')) + parts:
        require(p and not p.endswith(('.', ' ')) and not re.search(r'[<>:"|?*\x00-\x1f]', p)
                and not os.path.isreserved(p), '工程路径不规范')
    project = Path(root[0].upper() + root[1:]).joinpath(*parts)
    return project, project.joinpath(*CACHE)


def recipe(stack, project, cache):
    def read(path):
        stream, _ = stack.enter_context(regular(str(path)))
        return stream.read()

    plan = read(cache.parent / 'flow-edit.json')
    count = json.loads(plan.decode('utf8'))['totalFrames']
    require(type(count) is int and count > 0, '剪辑表帧数无效')
    script = read(project / 'prepare_flow_edit.py')
    profiles = re.findall(rb'''(?m)^CACHE_PROFILE\s*=\s*["']([^"']+)["']\s*$''', script)
    require(profiles in ([V2], [V4]), '未适配缓存签名规则')
    digest = hashlib.sha256(plan + profiles[0])
    if profiles == [V4]:
        digest.update(read(project / 'retouch.py'))
        stack.enter_context(pin_directory(str(project / 'work')))
        digest.update(read(project / 'work' / 'marks.json'))
    return count, digest.hexdigest(), hashlib.sha256(script).hexdigest()


def candidate(cache, name, signature, expected=None, delete=False):
    with regular(str(cache / name), delete) as (stream, file):
        if expected is not None:
            require(file == expected, f'文件身份或内容已变化 {name}')
        if name == '.sig':
            require(stream.read(256).strip() == signature.encode() and file['bytes'] < 256, '完成标记 .sig 与剪辑签名不符')
        else:
            require(file['bytes'] >= 1024 and stream.read(24) == PNG_HEADER, f'缓存帧不完整 {name}')
            stream.seek(-12, 2)
            require(stream.read(12) == IEND, f'缓存帧不完整 {name}')
        if delete:
            unlink_checked(stream)
        return file


def execute(stack, root, relativePath, totalFrames=None, remaining=None, remove=False, cacheKind=None, category=None, removal=None):
    if cacheKind == 'project':
        from project_files import execute as project_files
        return project_files(stack, root, relativePath, removal, remaining, remove, send, category == 'purge')
    project, cache = paths(root, relativePath)
    if cacheKind == 'deep':
        from deep_cache import execute as deep
        return deep(stack, project, category, remaining, remove, send)
    if cacheKind == 'webpack':
        from webpack_cache import execute as packs
        return packs(stack, project, remaining, remove, send)
    chain = []
    try:
        for path in [*reversed(cache.parents), cache]:
            handle = stack.enter_context(pin_directory(str(path)))
            chain.append([identity(handle), basic(handle).created])
        stamp = basic(handle).written
        names = set(os.listdir(cache))
    except FileNotFoundError:
        names = set()
    if not names:
        require(not remove and remaining is None, '缓存目录或剩余文件已变化')
        return send(manifest=dict(files=[], bytes=0, directoryId='', reason='无缓存'))

    require('.sig-wip' not in names, '发现未完成标记 .sig-wip')
    count, signature, script_hash = recipe(stack, project, cache)
    require(remove or totalFrames == count, '剪辑表帧数已变化')
    # Bind the rendering inputs even after the completion marker has gone.
    binding = [str(cache), chain, count, signature, script_hash]
    directory_id = hashlib.sha256(json.dumps(binding).encode()).hexdigest()
    expected = None
    if remaining is not None:
        require(remaining['directoryId'] == directory_id, '缓存目录或剪辑版本已变化')
        expected = remaining['files']
        require(isinstance(expected, list) and expected and len(expected) == len(names), '剩余文件集合已变化')
    else:
        require('.sig' in names, '缺少完成标记 .sig')
        require(len(names) == count + 1, '缓存缺帧或存在额外文件')

    # Deletions are strictly ordered. Only a suffix of the original list is valid.
    start = count - len(names)
    require(start >= -1, '缓存文件数量异常')
    ordered = ['.sig' if i == -1 else f't{i:04d}.png' for i in range(start, count)]
    require(names == set(ordered), '缓存含未知文件、缺帧或重新生成的标记')
    files = [candidate(cache, name, signature, expected[i] if expected else None) for i, name in enumerate(ordered)]
    size = sum(f['bytes'] for f in files)
    require(set(os.listdir(cache)) == names and basic(handle).written == stamp, '预检期间缓存集合已变化')
    if remove:
        require(expected and remaining['bytes'] == size and remaining['reason'] == '', '清单已变化')
    send(manifest=dict(files=files, bytes=size, directoryId=directory_id, reason=''))
    if not remove:
        return
    for i, file in enumerate(files):
        if sys.stdin.readline() != 'ok\n':
            return
        require(basic(handle).written == stamp, '清理期间缓存目录发生变化')
        candidate(cache, file['name'], signature, file, delete=True)
        stamp = basic(handle).written
        send(removed=i + 1)
    if sys.stdin.readline() == 'ok\n':
        require(not os.listdir(cache), '回读失败，缓存目录非空')
        send(done=True)


if __name__ == '__main__':
    try:
        with ExitStack() as stack:
            execute(stack, **json.loads(sys.stdin.readline()))
    except Exception as error:
        send(error=str(error) or '缓存文件检查失败')
