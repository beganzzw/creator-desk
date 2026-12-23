"""Local engineering only. No network, production service hooks, or global Temp sweep."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time

DATA = Path(__file__).resolve().parents[1] / 'data'
NAME = re.compile(r'desk-(\d{19})-([0-9a-f]{64})\.sqlite')


def check_file(path):
    if path.is_symlink() or path.is_junction() or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError(f'非独立文件：{path.name}')


def check_backup(path):
    check_file(path)
    if any(os.path.lexists(str(path) + suffix) for suffix in ('-wal', '-shm', '-journal')):
        raise ValueError('备份存在关联日志，停止轮换')
    db = sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
            raise ValueError('备份完整性检查失败')
        for table in ('plans', 'agent_tasks', 'traffic_snapshots'):
            db.execute(f'SELECT 1 FROM {table} LIMIT 1')
    finally:
        db.close()
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def inventory(data):
    folder = data / 'deployment-backups'
    if data.resolve() != data or folder.is_symlink() or folder.is_junction():
        raise ValueError('拒绝链接目录')
    index = folder / 'managed.json'
    if not folder.exists() or not any(folder.iterdir()):
        return folder, []
    check_file(index)
    names = json.loads(index.read_text('utf8'))
    if not isinstance(names, list) or len(names) != len(set(names)):
        raise ValueError('轮换清单异常')
    for name in names:
        match = NAME.fullmatch(name)
        if not match or check_backup(folder / name) != match[2]:
            raise ValueError('备份身份或内容已变化，停止轮换')
    return folder, sorted(names, reverse=True)


def run(mode, command, data=DATA):
    if mode == 'status':
        folder, names = inventory(data)
        print(folder, len(names), '份备份，校验通过')
        for name in names:
            print(name, (folder / name).stat().st_size)
        return 0
    if not command:
        raise ValueError('缺少本地命令')
    # The wrapper owns only this new directory; never recursively remove a supplied path.
    scratch = Path(tempfile.mkdtemp(prefix='creator-desk-run-'))
    identity = scratch.stat()
    env = dict(os.environ, DESK_RUN_DIR=str(scratch))
    lock = None
    completed = False
    try:
        if mode == 'test':
            env.update(TEMP=str(scratch), TMP=str(scratch), TMPDIR=str(scratch),
                       CREATOR_DESK_CACHE_DIR=str(scratch / 'cache'), CREATOR_DESK_DB=str(scratch / 'preview.sqlite'),
                       CREATOR_DESK_STARTUP_SYNC='0', CREATOR_DESK_AUTO_UPDATE='0', CREATOR_DESK_PORT='0')
        else:
            source = data / 'desk.sqlite'
            check_file(source)
            if data.resolve() != data:
                raise ValueError('数据目录异常')
            handle = (data / '.rotation.lock').open('x')
            lock = Path(handle.name)
            handle.close()
            folder, names = inventory(data)
            folder.mkdir(exist_ok=True)
            if not names and not (folder / 'managed.json').exists():
                with (folder / 'managed.json').open('x', encoding='utf8') as first:
                    first.write('[]')
            with tempfile.NamedTemporaryFile(dir=folder, suffix='.partial', delete=False) as temp:
                pending = Path(temp.name)
            src = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)
            try:
                dest = sqlite3.connect(pending)
                try:
                    src.backup(dest)
                finally:
                    dest.close()
            finally:
                src.close()
            digest = check_backup(pending)
            name = f'desk-{time.time_ns()}-{digest}.sqlite'
            if (folder / name).exists():
                raise FileExistsError(name)
            pending.rename(folder / name)
            env['DESK_BACKUP'] = str(folder / name)
            print('部署前快照：', env['DESK_BACKUP'], flush=True)
        code = subprocess.run(command, env=env, check=False).returncode
        if code:
            completed = mode == 'test'
            return code
        if mode == 'deploy':
            if inventory(data)[1] != names or check_backup(folder / name) != digest:
                raise ValueError('验收期间备份已变化')
            keep, retire = [name, *names[:2]], names[2:]
            with tempfile.NamedTemporaryFile(dir=folder, mode='w', delete=False) as index:
                json.dump(keep, index, indent=2)
                index.flush()
                os.fsync(index.fileno())
            os.replace(index.name, folder / 'managed.json')
            for old in retire:
                if check_backup(folder / old) != NAME.fullmatch(old)[2]:
                    raise ValueError('待轮换文件已变化')
                (folder / old).unlink()
        completed = True
        return 0
    finally:
        if lock:
            lock.unlink()
        if completed and not scratch.is_symlink() and not scratch.is_junction() and os.path.samestat(identity, scratch.stat()):
            shutil.rmtree(scratch)
        else:
            print('保留现场：', scratch)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['status', 'test', 'deploy'])
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    raise SystemExit(run(args.mode, args.command))
