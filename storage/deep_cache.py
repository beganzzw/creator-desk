"""Audited investigation edit layout. Never take candidate paths from a caller."""
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from cache_win32 import basic, identity, pin_directory, regular, unlink_checked

PLATES = {'plates-provisional.json': '178b5da756c6a33b7076338f1186a21ba103c57649d09b1e8b5e1250451b7b13', 'plates.json': '3ba45b64fb95452e79af73a20c2f5ef7324a6334df00b3e39cd1ee6bb3787bd1'}
SCRIPT = '576bafcf1e222d7b43683c3aec12df019b4aa630a7da4249bc4d97e61883f64d'
LISTS = {'concat.txt': '1d75ee4c6b61d396de5368b0a0373fed65e96f53488b554f6859ef51faf8f504',
         'concat-v2.txt': '48996cbb7e2762b0fddcf826d5882f0de49ef387094ca9b69a6720bd65574299'}
INPUTS = {'audio/narration-paced.wav': '1c2d9714605d0e111b4001ad5c8d58743cd217cf0b2807137ab87fbf230bcf1b',
          'music/signal-to-noise-no-piano.mp3': '8e20b496b0614053565d4f43c80f469c84abd2aefb3ba01e29dfa813f49b9594'}
MIX = {'music-ducked.wav': '5bd4db510dfb632bb0a327dc1e00a43f2103f5f755d73f68e2145dc70168cab0',
       'premix.wav': '0c3052d7010896e00c5029880b316898c60c8d8995729fcb105d98d1e3c982bc',
       'mixed-master.wav': '860e100c0cfc8e8a16ef18b88d3ad503c036d70ec96da1b95f9680ad5c9cd38f'}


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def digest(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def execute(stack, project, category, remaining, remove, send):
    require(project.parent.name == 'projects' and project.parent.parent.name == '调查视频', '非调查视频工程')
    prod = project / 'work/production'
    master = prod / 'master-work'
    chain, pinned, inputs = [], {}, []

    def pin(folder):
        if folder in pinned:
            return pinned[folder]
        if folder.parent != folder:
            pin(folder.parent)
        handle = stack.enter_context(pin_directory(str(folder)))
        pinned[folder] = handle
        chain.append(identity(handle))
        return handle

    def retained(path, expected=None):
        pin(path.parent)
        stream, meta = stack.enter_context(regular(str(path)))
        sha = digest(stream)
        require(not expected or sha == expected, '重建依赖已变化 ' + path.name)
        inputs.append([meta, sha])
        return stream, sha

    pin(master)
    retained(prod / 'finish.py', SCRIPT)
    retained(prod / 'release.json', '3c12fedc9c39be18ea95046a5fc9b13b8875b34e19999e2de5b4b290466fd94c')
    targets = []
    if category == 'mix':
        retained(prod / 'renderer/timeline.json', '45e2f2076b4185d9a834afcac9716e399deebd62ab69dd4dc12ac3ac53c58e5b')
        for name, sha in INPUTS.items():
            retained(prod / name, sha)
        for name, sha in MIX.items():
            if os.path.lexists(master / name):
                targets.append((name, sha, ''))
    elif category == 'exports':
        folder = master / 'exports'
        pin(folder)
        for name in sorted(os.listdir(folder)):
            match = re.fullmatch(r'(.+)-v(1)\.mp4', name)
            if not match:
                continue
            title, version = match.groups()
            backup = project / 'outputs' / f'{title}-完整交付v{version}' / f'{title}-完整v{version}.mp4'
            _, sha = retained(backup)
            targets.append(('exports/' + name, sha, backup.relative_to(project).as_posix()))
    elif category == 'clips':
        folder = master / 'clips'
        pin(folder)
        require({n for n in os.listdir(master) if n.lower().startswith('concat')} == set(LISTS), '剪辑清单集合变化')
        used = set()
        for name, sha in LISTS.items():
            stream, _ = retained(master / name, sha)
            stream.seek(0)
            used.update(re.findall(r"file 'clips/([a-f0-9]{16}\.mp4)'", stream.read().decode()))
        require(used, '未找到剪辑引用')
        kept = {retained(folder / n)[1]: n for n in sorted(used)}
        # Bind the actual original and provisional edit tables. Their clip keys also
        # depend on absolute source paths, so keep the audited keys when copied.
        require({n for n in os.listdir(prod) if n.startswith('plates') and n.endswith('.json')} == set(PLATES), '镜头表集合变化')
        assets = {}
        for name, sha in PLATES.items():
            plan, _ = retained(prod / name, sha)
            plan.seek(0)
            for plate in json.load(plan):
                shot, geometry = plate['shot'], plate['geometry']
                graphics = Path(plate['folder'])
                source, size = None, None
                if geometry:
                    asset = shot['assetFile']
                    require(re.fullmatch(r'video/[a-zA-Z0-9._-]+', asset), '画面素材路径无效')
                    # Only use the original absolute path as a string in the edit key.
                    # All file reads stay under the current, pinned project.
                    source = graphics.parents[1] / 'renderer/public' / asset
                    if asset not in assets:
                        stream, _ = retained(prod / 'renderer/public' / asset)
                        assets[asset] = os.fstat(stream.fileno()).st_size
                    size = assets[asset]
                fields = [graphics.name, int(plate['count']), int(shot['frames']), geometry,
                          shot.get('videoStart'), str(source), size]
                used.add(hashlib.sha256(json.dumps(fields, ensure_ascii=False).encode()).hexdigest()[:16] + '.mp4')
        require(hashlib.sha256(''.join(sorted(used)).encode()).hexdigest() == 'c0c605b6383258c350e6af08f424f6a3a2dd0a4ee59617195492b0ff5a945345', '正式或预剪镜头依赖变化')
        for n in sorted(set(os.listdir(folder)) - used):
            require(re.fullmatch(r'[a-f0-9]{16}\.mp4', n), '未知剪辑文件 ' + n)
            with regular(str(folder / n)) as (stream, _):
                sha = digest(stream)
            if sha in kept:
                targets.append(('clips/' + n, sha, 'work/production/master-work/clips/' + kept[sha]))
    else:
        raise ValueError('未知深度清理类别')

    def candidate(name, sha, backup, expected=None):
        with regular(str(master / name), expected is not None) as (stream, meta):
            meta.update(name=name, sha256=sha, retained=backup)
            require(meta['bytes'] > 0 and digest(stream) == sha, '与核验版本或保留副本不一致 ' + name)
            if expected is not None:
                require(meta == expected, '文件身份变化 ' + name)
                unlink_checked(stream)
            return meta

    files = [candidate(*target) for target in targets]
    binding = hashlib.sha256(json.dumps([category, str(master), chain, inputs]).encode()).hexdigest()
    if remaining is not None:
        require(files and files == remaining['files'] and binding == remaining['directoryId'], '清单或保留文件变化')
    require(not remove or remaining, '缺少预检清单')
    send(manifest=dict(files=files, bytes=sum(f['bytes'] for f in files), directoryId=binding, reason='' if files else '无缓存'))
    if remove:
        for i, target in enumerate(targets):
            if sys.stdin.readline() != 'ok\n':
                return
            candidate(*target, files[i])
            send(removed=i+1)
        if sys.stdin.readline() == 'ok\n':
            require(all(not os.path.lexists(master / f['name']) for f in files), '深度清理回读异常')
            send(done=True)
