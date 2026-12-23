"""Build local task cards from a reviewed Git commit. Never run model commands."""
import argparse
import json
import pathlib
import re
import subprocess


def require(valid, reason):
    if not valid:
        raise ValueError(reason)


def prepare(repository, spec, destination):
    def git(*args):
        return subprocess.check_output(['git', '-C', str(repository), '--no-pager', *args])

    sha = git('rev-parse', '--verify', 'HEAD^{commit}').decode().strip()
    require(sha == spec['base'], 'HEAD 已变化，请重新核对任务输入')
    require(not git('status', '--porcelain', '--untracked-files=no'), '已跟踪文件有未提交修改，请先核对基线')
    tasks = spec['tasks']
    require(isinstance(tasks, list) and tasks, '缺少任务')
    ids = set()
    known = {}
    for t in tasks:
        key = t['id']
        require(re.fullmatch('[a-z][a-z0-9-]{0,63}', key) and key not in ids, '任务 ID 重复或无效')
        require(isinstance(t['dependsOn'], list) and set(t['dependsOn']) <= ids, '前置任务必须先列出')
        for field in ('requirement', 'flow', 'edgeCases'):
            require(isinstance(t[field], str) and t[field].strip(), '缺少 '+field)
        require(isinstance(t['cases'], list) and t['cases'] and
                all(c.get('expected') and c.get('steps') for c in t['cases']), '用例缺少步骤或预期')
        require(isinstance(t['paths'], list) and t['paths'], '缺少写入范围')
        require(isinstance(t.get('references', {}), dict), '只读引用需填写用途')
        ids.add(key)
        for name in [*t['paths'], *t.get('references', {})]:
            require(isinstance(name, str) and name and all(part not in ('', '.', '..', '.git') for part in name.split('/'))
                    and not re.search(r'[\\:\x00-\x1f]', name), '仅允许仓库相对路径')
            known[name] = None

    # Resolve all requested objects in one pass. Bodies and untracked files are never copied.
    for entry in git('ls-tree', '-rz', '--full-tree', sha).split(b'\0'):
        if not entry:
            continue
        meta, filename = entry.split(b'\t', 1)
        name = filename.decode('utf8', 'surrogateescape')
        if name in known:
            mode, kind, oid = meta.decode().split()
            require(kind == 'blob' and mode in ('100644', '100755'), '不能引用链接或子模块 '+name)
            known[name] = oid
    cards = []
    for t in tasks:
        refs = t.get('references', {})
        require(all(known[f] and isinstance(why, str) and why.strip() for f,why in refs.items()), '只读引用不存在或缺少用途')
        for f in t['paths']:
            require(known[f] or f in t.get('newFiles', []), '未找到源文件，请显式列出新增文件 '+f)
        cards.append(dict(t, base=sha, blobs={p:known[p] for p in [*t['paths'], *refs]}))
    require(git('rev-parse','HEAD').decode().strip()==sha, '准备期间提交已变更')
    destination.mkdir(mode=0o700, parents=True, exist_ok=False)
    for card in cards:
        (destination/(card['id']+'.json')).write_text(json.dumps(card, ensure_ascii=False, indent=2), encoding='utf8')
    print(sha[:12], len(cards), 'tasks,', len(known), 'unique paths')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('repository',type=pathlib.Path)
    p.add_argument('spec',type=pathlib.Path)
    p.add_argument('output',type=pathlib.Path)
    a = p.parse_args()
    prepare(a.repository, json.loads(a.spec.read_text(encoding='utf8')), a.output)
