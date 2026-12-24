"""Joins the runners' rows and pictures into out/, writes the job summary, and sets the result of the run.

The exit code is 1 for a fault of the extension and 2 when there are only setup failures.
"""
import json
import os
import shutil
import sys
from pathlib import Path

import report

shards = json.loads(os.environ['HANDS_SHARDS'])
report.OUT.mkdir(exist_ok=True)
for shard in shards:
    source = Path('shards') / shard['folder']
    results = source / 'results.json'
    rows = json.loads(results.read_text(encoding='utf-8')) if results.exists() else []
    for row in rows:
        shutil.copy(source / row['picture'], report.OUT)
    report.rows += rows
    for log in [*source.glob('*.log'), *source.glob('log.txt')]:
        shutil.copy(log, report.OUT / f'{log.stem}-{shard["shard"]:02d}{log.suffix}')
    for extra in source.glob('*.html'):
        if extra.name != 'index.html':
            shutil.copy(extra, report.OUT)
    if not (source / 'done').exists():
        report.rows.append(dict(
            picture='', part=shard['part'], check='runner', keyboard=shard['keyboard'] or '-', where='-', keys='',
            expected='the part runs to its end', found='it did not: see the job of this shard', status='SETUP',
            note=f'shard {shard["shard"]}: installing or running failed, or took longer than its limit'))
report.write()

if summary := os.environ.get('GITHUB_STEP_SUMMARY'):
    with open(summary, 'a', encoding='utf-8') as f:
        f.write((report.OUT / 'results.md').read_text(encoding='utf-8')[:900_000])
for row in report.rows:
    if row['status'] in ('FAIL', 'SETUP'):
        kind = 'Product failure' if row['status'] == 'FAIL' else 'Setup failure'
        print(f'::error title={kind}::{row["part"]} {row["keyboard"]} {row["where"]} {row["check"]}')
sys.exit(1 if report.count('FAIL') else 2 if report.count('SETUP') else 0)
