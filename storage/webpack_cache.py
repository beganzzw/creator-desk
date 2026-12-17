"""Remotion's local Webpack pack store. Never remove folders, captures or JS sources."""
import hashlib
import json
import os
import re
import sys
from cache_win32 import basic, identity, pin_directory, regular, unlink_checked

FOLDER = 'work/production/renderer/node_modules/.cache/webpack/remotion-production-4.0.508'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def directories(stack, project):
    require(project.parent.name == 'projects' and project.parent.parent.name == '调查视频', '非调查视频工程')
    path = project
    chain = []
    for part in FOLDER.split('/'):
        path = path / part
        try:
            h = stack.enter_context(pin_directory(str(path)))
        except FileNotFoundError:
            return {}, []
        chain.append(identity(h))
    dirs = {'': (path, h)}
    for key in sorted(os.listdir(path)):
        require(re.fullmatch('[a-f0-9]{32}', key), '未知编译缓存目录 ' + key)
        folder = path / key
        h = stack.enter_context(pin_directory(str(folder)))
        chain.append(identity(h))
        dirs[key] = (folder, h)
    return dirs, chain


def inspect_file(folder, key, name, expected=None, remove=False):
    require(re.fullmatch(r'(?:index\.pack(?:\.old)?|(?:0|[1-9][0-9]*)\.pack)', name), '编译缓存含未知文件 ' + name)
    with regular(str(folder / name), remove) as (stream, file):
        file['name'] = key + '/' + name
        require(file['bytes'] >= 12 and stream.read(4) == b'wpc\x01', 'Webpack 文件头异常 ' + name)
        if expected is not None:
            require(file == expected, '编译缓存身份已变化 ' + name)
        if remove:
            unlink_checked(stream)
        return file


def execute(stack, project, remaining, remove, send):
    for path in [*reversed(project.parents), project]:
        stack.enter_context(pin_directory(str(path)))
    dirs, chain = directories(stack, project)
    stamps = {key: basic(h).written for key, (_, h) in dirs.items()}
    files = []
    for key, (folder, _) in dirs.items():
        if not key:
            continue
        names = sorted(os.listdir(folder), key=lambda n: (not n.startswith('index.'), n))
        if names and remaining is None:
            require('index.pack' in names and '0.pack' in names, '编译缓存不完整，请先重新构建')
        files.extend(inspect_file(folder, key, n) for n in names)
    binding = hashlib.sha256(json.dumps([str(project), chain]).encode()).hexdigest()
    if remaining is not None:
        require(files and files == remaining['files'] and binding == remaining['directoryId'], '编译缓存目录或文件清单已变化')
    def check():
        require(all(basic(h).written == stamps[k] for k, (_, h) in dirs.items()), '编译缓存发生变化')
    check()
    size = sum(f['bytes'] for f in files)
    if remove:
        require(remaining and size == remaining['bytes'], '编译缓存长度变化')
    send(manifest=dict(files=files, bytes=size, directoryId=binding, reason='' if files else '无缓存'))
    if not remove:
        return
    for i, file in enumerate(files):
        if sys.stdin.readline() != 'ok\n':
            return
        check()
        key, name = file['name'].split('/')
        folder, handle = dirs[key]
        inspect_file(folder, key, name, file, True)
        stamps[key] = basic(handle).written
        send(removed=i+1)
    if sys.stdin.readline() == 'ok\n':
        check()
        require(all(not os.listdir(path) for key, (path, _) in dirs.items() if key), '编译缓存回读非空')
        send(done=True)
