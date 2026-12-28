import json
import os
import sys

mode, path = sys.argv[1:]
path = os.path.normpath('/' + path.lstrip('/')) if path.startswith('/') else '/'
while True:
    try:
        os.chdir(path)
        with os.scandir('.') as entries:
            children = []
            if mode in ('browse', 'list'):
                for entry in entries:
                    try:
                        if entry.is_dir() and not any(c in entry.name for c in '\r\n'):
                            children.append(entry.name)
                    except OSError:
                        continue
        break
    except OSError as error:
        if mode != 'browse' or path == '/':
            sys.exit(f'{path}: {error.strerror}')
        path = os.path.dirname(path)

print(json.dumps(dict(path=path, children=sorted(children, key=str.casefold))))
