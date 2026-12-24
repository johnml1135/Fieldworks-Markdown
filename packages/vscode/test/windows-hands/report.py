"""Collects one row per step and writes index.html, results.md and results.json after each, so none is lost."""
import html
import json
import os
import re
from pathlib import Path

SHARD = int(os.environ.get('HANDS_SHARD', '0'))
# A runner writes into its own folder, so that the joined artifacts never mix; the joining job writes into out/.
OUT = Path(os.environ.get('HANDS_OUT', 'out'))

ORDER = ('FAIL', 'SETUP', 'known', 'pass', 'info')
rows = []


def step(part, check, keyboard, where, keys, expected, found, status, note=''):
    import hands as h  # Windows only; the job that joins the runners' rows does not have it.
    slug = re.sub(r'[^a-z0-9]+', '-', f'{part}-{keyboard}-{check}-{where}'.lower()).strip('-')
    picture = f'{SHARD:02d}-{len(rows) + 1:03d}-{slug}.png'
    held = OUT / 'held.png'
    if held.exists():
        held.replace(OUT / picture)
    else:
        h.shot(OUT / picture)
    rows.append(dict(picture=picture, part=part, check=check, keyboard=keyboard, where=where, keys=keys,
                     expected=expected, found=found, status=status, note=note))
    h.log(status, picture, '| expected', repr(expected), '| found', repr(found), note)
    write()


def hold():
    """Takes the next step's picture now, while what it shows is still on screen."""
    import hands as h
    h.shot(OUT / 'held.png')


def done():
    """Says that this runner's part ran to its end."""
    write()
    (OUT / 'done').write_text('')


def count(status):
    return sum(r['status'] == status for r in rows)


def write():
    head = ('Result', 'Part', 'Check', 'Keyboard', 'Where', 'Keys sent', 'Expected', 'Found', 'Note', 'Picture')
    fields = ('status', 'part', 'check', 'keyboard', 'where', 'keys', 'expected', 'found', 'note')
    totals = ', '.join(f'{count(s)} {s}' for s in ORDER)
    md = [f'## Windows hands: {totals}', '',
          '`FAIL` is a fault of the extension. `SETUP` means the keyboard or the harness did not work outside the '
          'extension, so it says nothing about it. Pictures are in the `windows-hands` artifact; open `index.html`.',
          '']
    cell = lambda v: html.escape(str(v)).replace('|', '&#124;').replace('\r', '').replace('\n', '<br>')
    body = []
    for status, title in (('SETUP', 'Setup failures'), ('FAIL', 'Product failures'), (None, 'All steps')):
        chosen = [r for r in rows if status in (None, r['status'])]
        if not chosen:
            continue
        # The job summary is limited to 1 MB, so only the failures carry their text twice.
        md += [f'### {title}', '', '| ' + ' | '.join(head) + ' |', '|' + '---|' * len(head)]
        md += ['| ' + ' | '.join([cell(r[f])[:200] for f in fields] + [r['picture']]) + ' |' for r in chosen]
        md.append('')
        body.append(f'<h2>{title}</h2><table><tr>' + ''.join(f'<th>{c}</th>' for c in head) + '</tr>')
        for r in chosen:
            tds = ''.join(f'<td><pre>{html.escape(str(r[f]))}</pre></td>' for f in fields)
            src = r['picture']
            shown = f'<a href="{src}"><img src="{src}" loading="lazy"></a>' if src else 'no picture'
            body.append(f'<tr class="{r["status"]}">{tds}<td>{shown}</td></tr>')
        body.append('</table>')
    page = ('<!doctype html><meta charset="utf-8"><title>Windows hands</title><style>'
            'body{font:14px sans-serif}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px;'
            'vertical-align:top}pre{white-space:pre-wrap;margin:0;max-width:22em}img{width:480px}'
            'tr.FAIL{background:#fdd}tr.SETUP{background:#fe9}tr.known{background:#eef}</style>'
            f'<h1>Windows hands: {totals}</h1>' + ''.join(body))
    (OUT / 'index.html').write_text(page, encoding='utf-8')
    (OUT / 'results.md').write_text('\n'.join(md), encoding='utf-8')
    (OUT / 'results.json').write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding='utf-8')
