"""Build a draft for Chrome Web Store from the npm extension allowlist, without a development key."""
from pathlib import Path
import hashlib,json,re,zipfile
root=Path(__file__).resolve().parents[1]
manifest=json.loads((root/'chrome-extension/manifest.json').read_bytes())
manifest.pop('key')
manifest['description']='从本机风筝工作台选择作品，在侧栏准备视频、图文和文章，核对发布结果。最终由你在平台确认提交。'
files=[f.removeprefix('chrome-extension/') for f in json.loads((root/'package.json').read_bytes())['files'] if f.startswith('chrome-extension/') and not f.endswith('.jsx')]
assert manifest['manifest_version']==3 and 'update_url' not in manifest
assert not {'<all_urls>','*://*/*'}.intersection(manifest['host_permissions']+manifest['optional_host_permissions'])
assert {'manifest.json',manifest['background']['service_worker'],manifest['side_panel']['default_path'],*manifest['icons'].values(),*manifest['action']['default_icon'].values()}<=set(files)
assert len(files)==len(set(files))
out=root/'dist'/'chrome-store'/manifest['version'];out.mkdir(parents=True,exist_ok=True)
archive=out/f"creator-desk-assistant-{manifest['version']}.zip"
with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    for name in sorted(files):
        source=root/'chrome-extension'/name
        assert source.resolve().is_relative_to((root/'chrome-extension').resolve()) and source.is_file() and not source.is_symlink()
        assert source.suffix in ['.js','.mjs','.css','.html','.json','.png','.txt']
        data=source.read_bytes() if name!='manifest.json' else (json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode()
        if source.suffix!='.png':
            assert not re.search(rb'-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_\w{25,}|gh[pousr]_[a-zA-Z0-9]{25,}|npm_[a-zA-Z0-9]{25,}',data),name
            for dep in re.findall(rb'''(?:from\s+|import\s*\(|@import\s+url\()['"]\./([\w./-]+)['"]''',data):assert dep.decode() in files,(name,dep)
        info=zipfile.ZipInfo(name,(2020,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED
        z.writestr(info,data)
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None and 'key' not in json.loads(z.read('manifest.json'))
    assert set(z.namelist())==set(files)
digest=hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix('.sha256').write_text(digest+'  '+archive.name+'\n',encoding='ascii')
print(archive,len(files),'files',archive.stat().st_size,'bytes',digest)
