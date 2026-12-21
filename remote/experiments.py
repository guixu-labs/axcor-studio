"""Bundled into the workspace helper. Keep experiment data on the execution host."""
from datetime import datetime, timezone
from pathlib import Path


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def save_json(file, value):
    with tempfile.NamedTemporaryFile('w', dir=file.parent, delete=False) as staging:
        json.dump(value, staging)
        staging.flush()
        os.fsync(staging.fileno())
    os.replace(staging.name, file)


def freeze_input(root, reviewed, base):
    paths = reviewed['paths']
    prefix = checkout_git(root, 'rev-parse', '--show-prefix')
    changed = 'Workspace changed. Review the input files again.'

    def check():
        status = checkout_git(root, '--no-optional-locks', 'status', '--porcelain=v1', '-z',
                              '--untracked-files=all', '--no-renames', '--', '.')
        entries = [entry for entry in status.split('\0') if entry]
        if len(entries) > 256:
            raise ValueError('Input snapshot exceeds 256 changed files.')
        if (base != reviewed['base'] or base != checkout_git(root, 'rev-parse', '--verify', 'HEAD')
                or sorted(paths) != sorted(entry[3:] for entry in entries)
                or any(re.search('U|AA|DD', entry[:2]) for entry in entries)):
            raise ValueError(changed)

    check()
    if not paths:
        return base
    size = 0
    sensitive = re.compile(r'(^|/)(\.env(\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|credentials(\..*)?|'
                           r'id_rsa|id_ed25519|.*\.(pem|key|p12|pfx))(/|$)', re.I)
    for name in paths:
        if not name.startswith(prefix) or sensitive.search(name) or any(ord(c) < 32 for c in name):
            raise ValueError('Unsupported or sensitive input path: ' + name)
        try:
            info = os.lstat(os.path.join(root, name[len(prefix):]))
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('Only regular files can be included: ' + name)
        size += info.st_size
        if size > 128 * 1024 * 1024:
            raise ValueError('Input changes exceed 128 MiB.')

    with tempfile.TemporaryDirectory() as temp:
        env = dict(os.environ, GIT_INDEX_FILE=os.path.join(temp, 'index'))

        def git(*args):
            return checkout_git(root, *args, env=env, timeout=45)

        git('read-tree', base)
        git('add', '--all', '--', *(name[len(prefix):] for name in paths))
        tree = git('write-tree')
        names = git('diff', '--no-renames', '--name-only', '-z', base, tree, '--')
        if any(name and name not in paths for name in names.split('\0')):
            raise ValueError(changed)
        check()
        if tree == git('rev-parse', base + '^{tree}'):
            return base
        return git('-c', 'user.name=Axcor Studio', '-c', 'user.email=studio@axcor.invalid',
                   'commit-tree', tree, '-p', base, '-m', 'Axcor Studio input snapshot')


def snapshot(directory, source):
    with tempfile.TemporaryDirectory() as temp:
        env = dict(os.environ, GIT_INDEX_FILE=os.path.join(temp, 'index'))

        def git(*args):
            return checkout_git(directory, *args, env=env, timeout=45)

        git('read-tree', source)
        git('add', '--all', '--', '.')
        changes = []
        budget = 4 * 1024 * 1024
        entries = git('diff', '--cached', '--name-status', '--no-renames', '-z', source, '--', '.').split('\0')
        prefix = git('rev-parse', '--show-prefix')
        if len(entries) > 20001:
            raise ValueError('The workspace exceeds the 10,000-entry evidence limit.')
        for status, name in zip(entries[::2], entries[1::2]):
            relative = name[len(prefix):]
            change = dict(path=relative, kind={'A': 'added', 'D': 'deleted'}.get(status, 'modified'))
            diff = git('diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames',
                       '--relative', source, '--', relative) + '\n'
            size = len(os.fsencode(diff))
            if size > min(131072, budget):
                change['omitted'] = 'limit'
            elif '\nBinary files ' in diff:
                change['omitted'] = 'binary'
            else:
                change['diff'] = diff
                budget -= size
            changes.append(change)
        return changes, git('write-tree')


def cleanup(root, data):
    if os.path.exists(data['tree']):
        checkout_git(root, 'worktree', 'remove', '--force', data['tree'], timeout=45)


def collect(root, file, lock, data):
    report = data['report']
    directory = data['directory']
    source = report['sourceCommit']
    try:
        data.pop('command', None)
        tree = report.get('snapshotTree')
        if not tree:
            changes, tree = snapshot(directory, source)
            if 'changes' not in report:
                report['changes'] = changes
                report['capturedAt'] = now_iso()
        ref = 'refs/axcor/experiments/' + report['experimentId']
        checkout_git(root, 'update-ref', ref + '/source', source)
        checkout_git(root, 'update-ref', ref + '/tree', tree)
        report.update(state='ready', snapshotTree=tree,
                      experiment=dict(state='ready', repository=root, baseCommit=source))
        save_json(file, data)
        cleanup(root, data)
    except Exception as error:
        message = os.fsdecode(error.stderr[-4096:]) if isinstance(error, subprocess.CalledProcessError) else str(error)
        report.update(state='incomplete', retryable=True, error=message.strip() or str(error))
        save_json(file, data)
    finally:
        lock.close()


def experiment_summary(report):
    fields = ('projectIdentity', 'workspaceRoot', 'executionEnvironment', 'runId', 'runCreatedAt', 'experimentId',
              'state', 'baselineAt', 'workflowPath', 'sourceCommit', 'inputBaseCommit', 'snapshotTree', 'outcome', 'manual', 'runName', 'artifacts')
    result = {name: report[name] for name in fields if name in report}
    snapshot = report.get('experiment', {})
    if snapshot.get('state') in ('committed', 'ready'):
        result['experiment'] = snapshot
    summary = result['summary'] = {}
    if 'changes' in report:
        summary['artifacts'] = len(report['changes']) + len(report.get('standaloneLogs', []))
    if 'scoreSnapshot' in report:
        result['scoreSnapshot'] = report['scoreSnapshot']
    return result


def experiment_hash(*values):
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()


def experiment_scope(root, request):
    source = (request['environment'], request['scope'])
    if not has_git_worktree(root):
        info = os.stat(root)
        return experiment_hash(*source, 'directory', root, info.st_dev, info.st_ino)
    common = Path(root, checkout_git(root, 'rev-parse', '--git-common-dir')).resolve()
    marker = common / 'axcor-studio-project-id'
    # Publish a complete nonce exactly once, including concurrent first connections.
    if not marker.exists():
        with tempfile.NamedTemporaryFile(dir=common) as staged:
            staged.write(secrets.token_hex(32).encode())
            staged.flush()
            try:
                os.link(staged.name, marker)
            except FileExistsError:
                pass
    with os.fdopen(os.open(marker, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError('Invalid Axcor Studio project identity.')
        identity = stream.read(65)
    if not re.fullmatch(b'[0-9a-f]{64}', identity):
        raise ValueError('Invalid Axcor Studio project identity.')
    return experiment_hash(*source, 'git', identity.decode(), checkout_git(root, 'rev-parse', '--show-prefix'))


def restore_path_records(root, request, store):
    legacy = store.parent / experiment_hash(request['environment'], request['scope'], root)
    done = store / ('restored-' + legacy.name)
    if done.exists() or not legacy.is_dir() or not has_git_worktree(root):
        return
    with done.with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if done.exists():
            return
        for entry in legacy.glob('*.json'):
            try:
                data = json.loads(entry.read_text())
                report = data['report']
                run = report['runId'], report['runCreatedAt']
                original = experiment_hash(legacy.name, *run)
                target = store / (experiment_hash(store.name, *run) + '.json')
                if (target.exists() or report['state'] != 'ready' or report['workspaceRoot'] != root
                        or report['executionEnvironment'] != request['environment']
                        or report['experimentId'] != original or entry.stem != original):
                    continue
                ref = 'refs/axcor/experiments/' + original
                if (checkout_git(root, 'rev-parse', '--verify', ref + '/source^{commit}') != report['sourceCommit']
                        or checkout_git(root, 'rev-parse', '--verify', ref + '/tree^{tree}') != report['snapshotTree']):
                    continue
            except (KeyError, ValueError, TypeError, subprocess.CalledProcessError):
                continue
            report['projectIdentity'] = store.name
            score = entry.with_suffix('.score')
            if score.exists() and not target.with_suffix('.score').exists():
                save_json(target.with_suffix('.score'), json.loads(score.read_text()))
            save_json(target, data)
        done.touch()


def git_failure(stderr):
    # Only return fixed categories. Diagnostics may include authenticated URLs.
    text = stderr.lower()
    for category, patterns in (
        ('authentication', (b'authentication failed', b'could not read username', b'publickey', b'401')),
        ('permission', (b'permission denied', b'403', b'not allowed', b'access denied', b'protected branch')),
        ('network', (b'could not resolve', b'connection refused', b'timed out', b'network is unreachable')),
        ('repository', (b'not found', b'not appear to be a git repository', b'not a git repository')),
        ('conflict', (b'rejected', b'non-fast-forward', b'stale info')),
    ):
        if any(pattern in text for pattern in patterns):
            return category
    return 'unknown'


def experiment(root, request):
    operation = request['operation']
    environment = request['environment']
    scope = experiment_scope(root, request)
    if operation == 'identity':
        return scope
    if request.get('projectIdentity', scope) != scope:
        raise ValueError('The remote project changed. Reconnect and retry.')
    store = Path.home() / '.local/state/axcor-studio/experiments' / scope
    store.mkdir(parents=True, exist_ok=True, mode=0o700)
    restore_path_records(root, request, store)
    run = request.get('runId'), request.get('runCreatedAt')
    key = experiment_hash(scope, *run)
    file = store / (key + '.json')
    if operation == 'commit' and file.exists():
        key = json.loads(file.read_text())['report']['experimentId']
    if operation == 'score' and file.exists() and 'experimentId' in request:
        if json.loads(file.read_text())['report']['experimentId'] != request['experimentId']:
            raise ValueError('The selected workspace points to a different experiment.')
    if operation == 'commit' and request.get('experimentId', key) != key:
        raise ValueError('The selected workspace points to a different experiment.')

    def with_score(report, entry=file):
        saved = entry.with_suffix('.score')
        if saved.exists():
            score = json.loads(saved.read_text())
            if (score['runId'], score['runCreatedAt']) == (report['runId'], report['runCreatedAt']):
                report['scoreSnapshot'] = score
        return report

    if operation == 'share-git':
        # Only the main process constructs Git arguments. Credentials, URLs and stderr stay here.
        args = request['args']
        if args == ['remote'] and not has_git_worktree(root):
            return dict(code=0, output='')
        try:
            result = subprocess.run(
                ['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', root, *args],
                input=request.get('input', '').encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env=dict(os.environ, GIT_TERMINAL_PROMPT='0', LC_ALL='C'), timeout=60)
        except subprocess.TimeoutExpired:
            return dict(code=124, output='', failure='timeout')
        if result.returncode:
            return dict(code=result.returncode, output='', failure=git_failure(result.stderr))
        output = result.stdout.rstrip(b'\n') if result.returncode == 0 else b''
        if args[:2] == ['remote', 'get-url']:
            output = hashlib.sha256(output).hexdigest().encode()
        return dict(code=result.returncode, output=output.decode('utf8', 'replace'))

    if operation == 'score':
        score = request['score']
        saved = file.with_suffix('.score')
        if run != (score['runId'], score['runCreatedAt']) or (request.get('replace') and not file.exists()):
            raise ValueError('Experiment identity mismatch.')
        with open(store / (key + '.score-lock'), 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if request.get('replace') or not file.exists() or not saved.exists():
                save_json(saved, score)
        return

    if operation == 'recover':
        # A connection may have closed after Controller submission but before registration.
        for pending in store.glob('*.pending'):
            data = json.loads(pending.read_text())
            runtime = 'workflow' if 'workflowPath' in data['report'] else 'session'
            for item in request['runs']:
                if item['directory'] == data['directory'] and item['runtime'] == runtime:
                    experiment(root, dict(request, operation='register', token=pending.stem,
                                          runId=item['runId'], runCreatedAt=item['runCreatedAt']))
                    break
        return

    if operation in ('list', 'pending'):
        results = []
        for entry in store.glob('*.json'):
            data = json.loads(entry.read_text())
            report = data['report']
            if operation == 'pending':
                if report['state'] == 'collecting':
                    results.append(dict(runId=report['runId'], runCreatedAt=report['runCreatedAt'],
                                        directory=data['directory'], outcome=report.get('outcome')))
            elif report['state'] in ('ready', 'incomplete'):
                with_score(report, entry)
                results.append(experiment_summary(report) if request.get('summariesOnly') else report)
        return results

    if operation == 'prepare':
        reviewed = request.get('input')
        if not reviewed and checkout_git(root, 'status', '--porcelain', '--untracked-files=all'):
            raise ValueError('AXCOR_EVIDENCE_DIRTY_WORKSPACE')
        source = checkout_git(root, 'rev-parse', '--verify', 'HEAD')
        base = source
        if reviewed:
            source = freeze_input(root, reviewed, base)
        token = secrets.token_hex(24)
        tree = str(store / ('worktree-' + token))
        directory_path = os.path.join(tree, checkout_git(root, 'rev-parse', '--show-prefix')).rstrip('/')
        checkout_git(root, 'worktree', 'add', '--detach', tree, source, timeout=45)
        data = dict(tree=tree, directory=directory_path,
                    report=dict(workspaceRoot=root, projectIdentity=scope, executionEnvironment=environment,
                                baselineAt=now_iso(), sourceCommit=source))
        try:
            result = dict(directory=directory_path, token=token, source=source)
            if source != base:
                result['inputBaseCommit'] = data['report']['inputBaseCommit'] = base
            if request.get('runName'):
                data['report']['runName'] = request['runName']
            if request.get('path'):
                parts = components(request['path'])
                fd = os.open(directory_path, DIR_FLAGS)
                try:
                    with directory(fd, parts[:-1]) as parent:
                        result['program'] = read_file(parent, parts[-1])[0].decode()
                finally:
                    os.close(fd)
                data['report']['workflowPath'] = request['path']
            save_json(store / (token + '.pending'), data)
            return result
        except Exception:
            cleanup(root, data)
            raise

    if operation in ('register', 'discard', 'configure'):
        token = request['token']
        if not re.fullmatch('[a-f0-9]{48}', token):
            raise ValueError('Invalid checkout token')
        pending = store / (token + '.pending')
        if operation == 'register' and file.exists():
            if json.loads(file.read_text()).get('token') == token:
                pending.unlink(missing_ok=True)
                return
            raise ValueError('This experiment is already registered.')
        data = json.loads(pending.read_text())
        if operation == 'configure':
            data['report']['artifacts'] = request['artifacts']
            save_json(pending, data)
            return
        data['token'] = token
        if operation == 'discard':
            cleanup(root, data)
        else:
            data['report'].update(runId=run[0], runCreatedAt=run[1], experimentId=key,
                                  state='collecting' if 'workflowPath' in data['report'] else 'awaiting-end')
            save_json(file, data)
        pending.unlink()
        return

    if operation == 'save' and not file.exists():
        report = dict(runId=run[0], runCreatedAt=run[1], experimentId=key, workspaceRoot=root, projectIdentity=scope,
                      executionEnvironment=environment, manual=True, baselineAt=run[1], capturedAt=now_iso(), state='ready',
                      experiment=dict(state='unavailable', error='Debug run has no isolated file snapshot.'))
        if request.get('status') in ('completed', 'failed', 'cancelled'):
            report['outcome'] = request['status']
        for field in ('sourceCommit', 'workflowPath', 'runName'):
            if request.get(field):
                report[field] = request[field]
        save_json(file, dict(report=report))
        return with_score(report)
    if operation == 'save':
        return with_score(json.loads(file.read_text())['report'])
    if operation == 'read' and not file.exists():
        return None
    data = json.loads(file.read_text())
    report = data['report']
    if operation == 'read':
        return with_score(report)
    if operation == 'verify-session':
        if request.get('directory') != data['directory']:
            raise ValueError('Controller workspace does not match the isolated checkout.')
        return
    if operation in ('finish', 'retry'):
        lock = open(store / (key + '.lock'), 'a')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            return report
        data = json.loads(file.read_text())
        report = data['report']
        if report['state'] == 'ready':
            cleanup(root, data)
            lock.close()
            return report
        if operation == 'finish' and report['state'] == 'incomplete':
            lock.close()
            return report
        if operation == 'finish':
            if request['directory'] != data['directory']:
                lock.close()
                if report['state'] == 'awaiting-end':
                    raise ValueError('Controller workspace does not match the isolated checkout.')
                report.update(state='incomplete', error='Controller workspace does not match the isolated checkout.')
                save_json(file, data)
                return report
            if report['state'] == 'awaiting-end':
                report['sessionEnded'] = True
            report.setdefault('outcome', request['outcome'])
        elif not report.get('retryable'):
            raise ValueError('No recoverable experiment for this run.')
        report.pop('retryable', None)
        report.pop('error', None)
        report.update(state='collecting')
        save_json(file, data)
        collecting = report.copy()
        threading.Thread(target=collect, args=(root, file, lock, data)).start()
        return collecting
    if operation == 'commit':
        if request.get('preview') and report.get('workflowPath'):
            report['workflowPath'] = checkout_git(root, 'rev-parse', '--show-prefix') + report['workflowPath']
        if report.get('experiment', {}).get('state') == 'committed':
            return with_score(report)
        message = request['message'].strip()
        if report['state'] != 'ready' or not report.get('snapshotTree') or not message or len(message.encode()) > 16384:
            raise ValueError('Check the saved snapshot and commit message.')
        branch = 'experiments/' + key[:12]
        ref = 'refs/heads/' + branch
        preview = 'refs/axcor/previews/' + key
        marker = 'Axcor-Experiment: ' + key
        existing = None
        for candidate in (ref, preview):
            try:
                existing = checkout_git(root, 'rev-parse', '--verify', '--quiet', candidate)
                break
            except subprocess.CalledProcessError as error:
                if error.returncode != 1:
                    raise
        if existing:
            details = checkout_git(root, 'show', '-s', '--format=%T%n%P%n%B', existing)
            if details.splitlines()[:2] != [report['snapshotTree'], report['sourceCommit']] or not details.endswith(marker):
                raise ValueError('The experiment branch already points to a different commit.')
            commit = existing
        else:
            commit = checkout_git(root, 'commit-tree', report['snapshotTree'], '-p', report['sourceCommit'],
                                  '-m', message, '-m', 'Run: ' + json.dumps(run[0]) +
                                  '\nRun created: ' + json.dumps(run[1]) + '\n' + marker)
        snapshot_commit = dict(state='committed', branch=branch, commit=commit)
        if request.get('preview'):
            if not existing:
                checkout_git(root, 'update-ref', preview, commit, '')
            return with_score(dict(report, experiment=snapshot_commit))
        if not existing or candidate != ref:
            checkout_git(root, 'update-ref', ref, commit, '')
        report.update(experiment=snapshot_commit)
        save_json(file, data)
        return report
    raise ValueError('Unknown experiment operation')
