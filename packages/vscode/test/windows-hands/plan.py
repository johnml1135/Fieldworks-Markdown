"""Prints the runners a run needs, as the job matrix: one per part, and per keyboard for typing and shortcuts."""
import json
import os

from keyboards import KEYBOARDS, KEYMAN, SHORTCUT_KEYBOARDS

PARTS = ('typing', 'shortcuts', 'clipboard', 'save')


def plan(parts):
    wanted = [p.strip() for p in parts.split(',') if p.strip()]
    if unknown := set(wanted) - set(PARTS):
        raise SystemExit(f'unknown parts {sorted(unknown)}; the parts are {", ".join(PARTS)}')
    shards = [(part, keyboard) for part in PARTS if part in wanted
              for keyboard in {'typing': KEYBOARDS, 'shortcuts': SHORTCUT_KEYBOARDS}.get(part, [''])]
    return [{'shard': n, 'folder': f'hands-{n:02d}', 'part': part, 'keyboard': keyboard, 'kmp': KEYMAN.get(keyboard, '')}
            for n, (part, keyboard) in enumerate(shards, 1)]


if __name__ == '__main__':
    print('shards=' + json.dumps(plan(os.environ.get('HANDS_PARTS') or ','.join(PARTS))))
