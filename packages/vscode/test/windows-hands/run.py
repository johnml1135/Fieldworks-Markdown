"""Types real keys into the extension on a Windows runner. See docs/building.md, "Windows hand test"."""
import os
import re
import subprocess
import time
import traceback
from pathlib import Path

import hands as h
import report
from keyboards import KEYBOARDS, KEYMAN, US
import vscode
from vscode import TEMP, Code, changes

# One runner does one part, and for typing and shortcuts one keyboard; plan.py lists them.
PART = os.environ['HANDS_PART']
KEYBOARD = os.environ.get('HANDS_KEYBOARD', '')
FRONT = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\ntitle: Test\n---\n\n'
DOCUMENT = (FRONT + 'Plain paragraph here.\n\nSee [the link](https://example.org/) now.\n\n'
            '```{.gloss}\n\\tx  mbuzi\n\\mb  mbuzi\n\\ge  goat\n```\n\n```\ncode line\n```\n\n- one\n- two\n')


def failure(e, otherwise):
    """The status and note of a step that raised."""
    if isinstance(e, vscode.NoEditor):
        return 'FAIL', 'the extension did not open its editor'
    return 'SETUP', otherwise


def chords(keys):
    return ' '.join(keys)


def type_keys(keys):
    h.keys(*keys, pause=0.08)
    time.sleep(0.3)


# --- setup -----------------------------------------------------------------
def keyman():
    base = Path(r'C:\Program Files (x86)\Keyman\Keyman Desktop')
    for kmp in (TEMP / 'dl').glob('*.kmp'):
        h.run(str(base / 'kmshell.exe'), '-s', '-i', str(kmp), timeout=120)
    os.startfile(base / 'kmshell.exe', arguments='-s')
    h.wait(lambda: 'keyman.exe' in h.run('tasklist', '/fi', 'imagename eq keyman.exe').stdout, 60, 'keyman.exe')
    time.sleep(2)


def notepad_proof():
    """Each keyboard in Notepad. What does not work there says nothing about the extension."""
    note = TEMP / 'notepad.txt'
    note.write_text('', encoding='utf-8')
    subprocess.Popen(['notepad.exe', str(note)])
    hwnd = h.wait_window('notepad')
    h.front(hwnd)
    works = {}
    for name, (method, keys, expected) in ((KEYBOARD, KEYBOARDS[KEYBOARD]),):
        try:
            h.switch(US)
            h.keys('Ctrl+a', 'Delete')
            h.switch(method)
            type_keys(keys)
            report.hold()
            h.switch(US)
            h.keys('Ctrl+s', pause=0.8)
            found = note.read_text(encoding='utf-8-sig', errors='replace')
        except Exception as e:
            found = f'{type(e).__name__}: {e}'
        works[name] = found == expected
        report.step('setup', 'letters', name, 'Notepad', chords(keys), expected, found,
                    'pass' if works[name] else 'SETUP')
    h.switch(US)
    h.close(hwnd)
    return works


# --- typing ----------------------------------------------------------------
SAMPLE = (['q'], 'q')  # What the US layout's probe types.
PLACES = ('main text', 'gloss cell', 'link box', 'metadata box', 'code block')


def place_caret(code, place):
    h.switch(US)
    if place == 'main text':
        code.click('.ProseMirror > p', text='Plain')
        h.keys('End', 'Space')
    elif place == 'gloss cell':
        code.click('[data-fwmd-cell="ge"]')
        h.press('End')
    elif place == 'link box':
        # By keys: a click on the link itself is its own check.
        code.click('.ProseMirror > p', text='See')
        h.keys('Home', *['Right'] * 6, 'Ctrl+k')
        time.sleep(0.8)
        h.press('End')
    elif place == 'metadata box':
        # The drawer of the toolbar's Meta button.
        if not code.frame().locator('.fwmd-meta-textarea').is_visible():
            code.click('.fwmd-tb-meta')
        code.click('.fwmd-meta-textarea')
        # The end of the title line, above the closing fence.
        h.keys('Ctrl+End', 'Up', 'End')
    else:
        code.click('.ProseMirror pre code', text='code line')
        h.press('End')


def expected_line(place, text):
    return {'main text': f'Plain paragraph here. {text}', 'gloss cell': f'\\ge goat{text}',
            'link box': f'See [the link](https://example.org/{text}) now.', 'metadata box': f'title: Test{text}',
            'code block': f'code line{text}'}[place]


def line_found(place, after, text):
    squash = lambda s: ' '.join(s.split())
    lines = after.splitlines()
    want = expected_line(place, text)
    if place == 'gloss cell':
        return any(squash(line) == want for line in lines)
    if place == 'link box':
        # A URL may be written percent-encoded.
        from urllib.parse import quote
        return want in lines or expected_line(place, quote(text)) in lines
    return want in lines


def plain_editor(code, name, method, keys, expected):
    """The same keys in a VS Code text editor, to say whether a fault is the extension's."""
    path = code.open(f'control-{name}.txt', '')
    h.switch(method)
    type_keys(keys)
    found = code.save(path)
    report.step('typing', 'control', name, 'plain VS Code editor', chords(keys), expected, found,
                'pass' if found == expected else 'info')
    code.close_all()
    return found == expected


def typing(code, works):
    for name, (method, keys, expected) in ((KEYBOARD, KEYBOARDS[KEYBOARD]),):
        if not works[name]:
            report.step('typing', 'letters', name, 'all places', chords(keys), expected, 'not tried', 'SETUP',
                        'the keyboard did not work in Notepad')
            continue
        path = code.open(f'typing-{name}.fw.md', DOCUMENT)
        control = None
        failed = []
        for place in PLACES:
            try:
                before = path.read_text(encoding='utf-8')
                state = code.state()
                place_caret(code, place)
                h.switch(method)
                type_keys(keys)
                shown = ''
                if place == 'link box':
                    shown = code.frame().locator('.fwmd-link-input').input_value()
                    report.hold()
                    h.switch(US)
                    h.press('Enter')
                elif place == 'metadata box':
                    report.hold()
                moved = vscode.moved(state, code.state())
                after = code.save(path)
                found = changes(before, after)
                right = line_found(place, after, expected) and len(found.splitlines()) == 2
                if place == 'link box':
                    found = f'box: {shown}\n{found}'
                    right = right and shown == f'https://example.org/{expected}'
                status = 'pass' if right and not moved else 'FAIL'
                note = f'VS Code changed: {moved}' if moved else ''
                if status == 'FAIL':
                    failed.append(len(report.rows))
                report.step('typing', 'letters', name, place, chords(keys), expected_line(place, expected), found,
                            status, note)
            except Exception as e:
                h.log(traceback.format_exc())
                report.step('typing', 'letters', name, place, chords(keys), expected_line(place, expected),
                            f'{type(e).__name__}: {e}'[:500], 'SETUP', 'the harness could not do this step')
                h.switch(US)
                h.press('Esc')
        code.close_all()
        if failed:
            control = plain_editor(code, name, method, keys, expected)
            for i in failed:
                report.rows[i]['note'] += f' Plain VS Code editor: {"works" if control else "also wrong"}.'
                if not control:
                    report.rows[i]['status'] = 'SETUP'
            report.write()


# --- shortcuts -------------------------------------------------------------
def select_first_word(code):
    code.click('.ProseMirror > p', text='Plain')
    h.keys('Home', *['Shift+Right'] * 5)


def caret_in_list(code):
    code.click('.ProseMirror li p', text='two')
    h.press('End')


def line(pattern):
    return lambda before, after: any(re.fullmatch(pattern, x) for x in after.splitlines())


def unchanged(before, after):
    return before == after


def probe(code, keyboard, method, path, where, before):
    """Types the keyboard's sample where the caret is; it lands there only with that layout and that focus."""
    keys, text = SAMPLE if keyboard == 'us' else KEYBOARDS[keyboard][1:]
    h.switch(method)
    type_keys(keys)
    after = code.save(path)
    return line_found(where, after, text) and len(changes(before, after).splitlines()) == 2


def reaches_vscode(code, method, keys):
    """The control: in a plain text editor the same chord, sent the same way, moves the side bar."""
    code.open('control-chord.txt', '')
    before = code.state()['sideBar']
    h.switch(method)
    h.press(keys)
    time.sleep(1.0)
    moved = code.state()['sideBar'] != before
    if moved:
        h.press(keys)
        time.sleep(0.5)
    h.switch(US)
    code.close_all()
    return moved


def shortcut(code, keyboard, method, check, where, prepare, keys, verdict, expected, clip=None, known=None, extra=None,
             silent=False):
    """One chord in a fresh file, pressed with `method` active. `silent`: nothing is to happen, so it is also shown
    that the caret was in place, the layout active and the chord sent."""
    slug = re.sub(r'\W+', '-', f'{keyboard}-{check}-{where}')
    try:
        path = code.open(f'short-{slug}.fw.md', DOCUMENT)
        before = path.read_text(encoding='utf-8')
        h.switch(US)
        prepare(code)
        if clip:
            h.set_clipboard(*clip)
        state = code.state()
        h.switch(method)
        if not h.in_front(code.hwnd):
            raise RuntimeError(f'VS Code is not in front; {h.title()!r} is')
        h.press(keys)
        time.sleep(1.0)
        now = code.state()
        note, seen = '', None
        if extra:
            seen = extra(code)
        report.hold()
        moved = vscode.moved(state, now)
        moved.pop('findWidget', None)
        h.switch(US)
        h.press('Esc') if extra else None
        after = code.save(path)
        ok = verdict(before, after) and not moved and seen in (None, True)
        status = 'pass' if ok else 'FAIL'
        if moved:
            note = f'VS Code changed: {moved}'
            if known:
                status, note = 'known', f'{known}. {note}'
        found = changes(before, after) or '(file unchanged)'
        if seen is not None:
            found += f'\n{"the box shows" if seen is True else seen}'
        if silent and status == 'pass':
            unproven = []
            if not probe(code, keyboard, method, path, where, after):
                unproven.append(f'typing after it did not land in the {where}')
            h.switch(US)
            code.close_all()
            if not reaches_vscode(code, method, keys):
                unproven.append('the chord did nothing in a plain text editor either')
            if unproven:
                status, note = 'SETUP', 'not shown that nothing happened: ' + '; '.join(unproven)
            else:
                note = f'typing after it landed in the {where}; in a plain text editor the chord moves the side bar'
        report.step('shortcuts', check, keyboard, where, keys, expected, found, status, note)
        code.close_all()
        # Put back what VS Code did with the key, now that no editor takes these two, so the next step starts the same.
        for part, key in (('sideBar', 'Ctrl+b'), ('panel', 'Ctrl+j')):
            if code.state()[part] != state[part]:
                h.press(key)
    except Exception as e:
        h.log(traceback.format_exc())
        status, note = failure(e, 'the harness could not do this step')
        report.step('shortcuts', check, keyboard, where, keys, expected, f'{type(e).__name__}: {e}'[:500], status, note)
        h.switch(US)
        h.press('Esc')


def link_box(code):
    return True if code.frame().locator('.fwmd-link-input').is_visible() else 'no link box'


def find_box(code):
    if not code.state()['findWidget']:
        return 'no find widget'
    # The word is in the file in Latin letters, whatever keyboard opened the box.
    h.switch(US)
    for k in 'goat':
        h.press(k)
    time.sleep(1.0)
    return True if code.found() else 'the box finds nothing'


def link_click(code):
    """A click on a link, to put the caret in it, as in any editor."""
    code.open('link-click.fw.md', DOCUMENT)
    h.switch(US)
    code.click('.ProseMirror a')
    try:
        h.wait(lambda: h.windows('Edge'), 6, 'a browser')
    except TimeoutError:
        pass  # Nothing opened, which is what is wanted.
    browsers = h.windows('Edge')
    caret = not browsers and code.focused_in('.ProseMirror a')
    found = f'browser windows: {[h.title(w) for w in browsers]}' if browsers else (
        f'nothing opened; the caret is {"" if caret else "not "}in the link')
    report.step('shortcuts', 'single click on a link', 'us', 'main text', 'left click',
                'the caret goes into the link; nothing opens', found, 'pass' if caret else 'FAIL')
    for window in browsers:
        h.close(window)
    code.front()


def keyboard_in_editor(code, keyboard, method):
    """The other shortcut rows carry this keyboard's name: it is the one that types in the editor."""
    path = code.open(f'short-{keyboard}-keyboard.fw.md', DOCUMENT)
    before = path.read_text(encoding='utf-8')
    place_caret(code, 'main text')
    shown = probe(code, keyboard, method, path, 'main text', before)
    keys, text = KEYBOARDS[keyboard][1:]
    report.step('shortcuts', 'keyboard active', keyboard, 'main text', chords(keys), expected_line('main text', text),
                changes(before, path.read_text(encoding='utf-8')), 'pass' if shown else 'SETUP')
    h.switch(US)
    code.close_all()


def shortcuts(code, works):
    if KEYBOARD == 'us':
        link_click(code)
    keyboards = [(KEYBOARD, US if KEYBOARD == 'us' else KEYBOARDS[KEYBOARD][0])] if works.get(KEYBOARD, True) else []
    if not keyboards:
        report.step('shortcuts', 'all', KEYBOARD, '-', '', '', 'not tried', 'SETUP', 'the keyboard did not work in Notepad')
    bold = ('bold words', '<p><b>bold words</b></p>')
    text = lambda c: place_caret(c, 'main text')
    cases = [
        ('Ctrl+Alt+V vernacular', 'main text', select_first_word, 'Ctrl+Alt+v', line(r'\[Plain\]\{\.v\} paragraph here\.'), '[Plain]{.v} paragraph here.'),
        ('Ctrl+Shift+A analysis', 'main text', select_first_word, 'Ctrl+Shift+a', line(r'\[Plain\]\{\.a\} paragraph here\.'), '[Plain]{.a} paragraph here.'),
        # On the Polish layout Ctrl+Alt+A is AltGr+A, so the letter wins over the shortcut.
        ('Ctrl+Alt+A types the letter', 'main text', select_first_word, 'Ctrl+Alt+a', line('\u0105 paragraph here\\.'), '\u0105 paragraph here.')
        if KEYBOARD == 'polish-altgr' else
        ('Ctrl+Alt+A analysis', 'main text', select_first_word, 'Ctrl+Alt+a', line(r'\[Plain\]\{\.a\} paragraph here\.'), '[Plain]{.a} paragraph here.'),
        ('Ctrl+B bold', 'main text', select_first_word, 'Ctrl+b', line(r'\*\*Plain\*\* paragraph here\.'), '**Plain** paragraph here.; side bar stays'),
        ('Ctrl+K link', 'main text', select_first_word, 'Ctrl+k', unchanged, 'the link box opens'),
        ('Ctrl+V paste', 'main text', text, 'Ctrl+v', line(r'Plain paragraph here\. \*\*bold words\*\*'), 'Plain paragraph here. **bold words**'),
        ('Ctrl+Shift+V plain paste', 'main text', text, 'Ctrl+Shift+v', line(r'Plain paragraph here\. bold words'), 'Plain paragraph here. bold words'),
        ('Ctrl+F find', 'main text', text, 'Ctrl+f', lambda b, a: a.replace('here. ', 'here.') == b, 'find opens and finds "goat"'),
        ('Ctrl+Shift+7 numbered list', 'main text', text, 'Ctrl+Shift+7', line(r'1\. Plain paragraph here\.\s*'), '1. Plain paragraph here.'),
        ('Ctrl+Alt+1 heading', 'main text', text, 'Ctrl+Alt+1', line(r'# Plain paragraph here\.\s*'), '# Plain paragraph here.'),
        ('Ctrl+] indent', 'list item', caret_in_list, 'Ctrl+]', line(r'\s{2,}- two'), '  - two'),
        ('Ctrl+B', 'gloss cell', lambda c: place_caret(c, 'gloss cell'), 'Ctrl+b', unchanged, 'nothing changes; side bar stays'),
    ]
    for keyboard, method in keyboards:
        if keyboard != 'us':
            keyboard_in_editor(code, keyboard, method)
        for check, where, prepare, keys, verdict, expected in cases:
            clip = bold if 'paste' in check else None
            extra = link_box if 'link' in check else find_box if 'find' in check else None
            shortcut(code, keyboard, method, check, where, prepare, keys, verdict, expected, clip, extra=extra,
                     silent=where == 'gloss cell')

        def outdent(c):
            caret_in_list(c)
            h.press('Ctrl+]')
            time.sleep(0.5)

        shortcut(code, keyboard, method, 'Ctrl+[ outdent', 'list item', outdent, 'Ctrl+[', line(r'- two'), '- two')
        shortcut(code, keyboard, method, 'Ctrl+Alt+V', 'code block', lambda c: place_caret(c, 'code block'),
                 'Ctrl+Alt+v', unchanged, 'nothing changes; side bar stays', known='Known issue #177', silent=True)


# --- clipboard -------------------------------------------------------------
GLOSSES = (FRONT + 'Before the examples.\n\n```{.gloss}\n\\tx  mbuzi zathu\n\\mb  mbuzi za-thu\n\\ge  goat of-our\n'
           '\\ft  Our goats.\n```\n\n```{.gloss}\n\\tx-he  שלום עולם\n\\mb-he  שלום עולם\n\\ge-en  peace world\n\\ft-en  Hello world.\n```\n')
SOURCE = ('<html><head><meta charset="utf-8"></head><body><p>Intro with <b>bold text</b> here.</p>'
          '<ul><li>Parent<ul><li>Child<ul><li>Grandchild</li></ul></li></ul></li><li>Sibling</li></ul>'
          '<table border="1"><tr><th colspan="2">Head</th><th>Third</th></tr>'
          '<tr><td rowspan="2">Tall</td><td>B1</td><td>C1</td></tr><tr><td>B2</td><td>C2</td></tr></table></body></html>')
OFFICE = Path(r'C:\Program Files\LibreOffice\program\soffice.exe')
EDGE = Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')


_office = []


def stop_writer():
    """Stops the Writer that this run started, with its child processes."""
    while _office:
        h.run('taskkill', '/f', '/t', '/pid', str(_office.pop().pid))
    time.sleep(2)


def writer(arguments, title_part):
    profile = (TEMP / 'lo-profile').as_uri()
    _office.append(subprocess.Popen(
        [str(OFFICE), f'-env:UserInstallation={profile}', '--norestore', '--nologo', *arguments]))
    h.wait_window(title_part, 120)
    h.settle()
    hwnd = h.wait_window(title_part, 30)
    h.front(hwnd)
    return hwnd


def cells(row):
    return [c.strip() for c in row.strip().strip('|').split('|')]


PASTE_CHECKS = {
    'paste bold': '**bold text**',
    'paste nested list': '- Parent, then Child and Grandchild each one level deeper',
    'paste table words': 'every cell is in a table',
    'paste merged cells keep columns': 'B2 in column 2 and C2 in column 3; Third in column 3',
}


def paste_checks(code, source, copied):
    where = f'from {source} into the Rich Text Editor'
    if not copied:
        for check, expected in PASTE_CHECKS.items():
            report.step('clipboard', check, 'us', where, 'Ctrl+V', expected, 'not run', 'SETUP',
                        f'the copy in {source} did not work')
        return
    path = code.open(f'paste-{source.lower()}.fw.md', FRONT + 'Paste below.\n\nEnd.\n')
    code.click('.ProseMirror > p', text='Paste below')
    h.keys('End', 'Enter')
    h.press('Ctrl+v')
    time.sleep(2)
    report.hold()
    after = code.save(path)
    rows = [cells(x) for x in after.splitlines() if x.lstrip().startswith('|')]

    def row_with(word):
        return next((r for r in rows if word in r), None)

    results = {
        'paste bold': '**bold text**' in after,
        'paste nested list': bool(re.search(
            r'^[-*] Parent\s*\n(\s*\n)?( {2,})[-*] Child\s*\n(\s*\n)?\2 {2,}[-*] Grandchild', after, re.M)),
        'paste table words': all(row_with(x) for x in ('Head', 'Third', 'Tall', 'B1', 'C2', 'B2')),
        'paste merged cells keep columns': bool(row_with('B2')) and row_with('B2').index('B2') == 1
        and bool(row_with('C2')) and row_with('C2').index('C2') == 2
        and bool(row_with('Third')) and row_with('Third').index('Third') == 2,
    }
    for check, expected in PASTE_CHECKS.items():
        report.step('clipboard', check, 'us', where, 'Ctrl+A Ctrl+C, Ctrl+V', expected, after[len(FRONT):],
                    'pass' if results[check] else 'FAIL')
    code.close_all()


def clipboard(code):
    h.switch(US)
    report.step('clipboard', 'WordPad', 'us', 'runner', '', 'an HTML reader of Windows',
                'present' if Path(r'C:\Program Files\Windows NT\Accessories\wordpad.exe').exists() else 'not installed', 'info')

    code.open('copy-gloss.fw.md', GLOSSES)
    code.click('.ProseMirror > p', text='Before')
    h.empty_clipboard()
    h.keys('Ctrl+a', 'Ctrl+c')
    time.sleep(1)
    markup, plain = h.clipboard('Html'), h.clipboard()
    (h.OUT / 'copied-gloss.html').write_text(markup, encoding='utf-8')
    words = ('mbuzi', 'za', 'thu', 'goat', 'our', 'Our goats', 'שלום', 'עולם', 'peace', 'world')
    missing = [x for x in words if x not in markup]
    report.step('clipboard', 'copy gloss', 'us', 'Rich Text Editor', 'Ctrl+A Ctrl+C', 'HTML with tables that hold every word',
                f'{markup.count("<table")} tables; missing: {missing}\nplain text:\n{plain}',
                'pass' if '<table' in markup and not missing else 'FAIL')
    copied = 'Before the examples' in plain
    metadata = [x for x in ('fwmd:', 'vernacular:') if x in plain or x in markup]
    report.step('clipboard', 'copy without the metadata block', 'us', 'Rich Text Editor', 'Ctrl+A Ctrl+C',
                'the text, without the metadata block', f'copied: {copied}; metadata found: {metadata}',
                ('known' if metadata else 'pass') if copied else 'FAIL', 'Known issue #189' if metadata else '')
    code.close_all()

    writer(['--writer'], 'LibreOffice Writer')
    h.press('Ctrl+v')
    time.sleep(3)
    report.hold()
    h.empty_clipboard()
    h.keys('Ctrl+a', 'Ctrl+a', 'Ctrl+a', 'Ctrl+c', pause=0.5)
    time.sleep(1)
    pasted, tables = h.clipboard(), h.clipboard('Html').count('<table')
    missing = [x for x in words if x not in pasted]
    report.step('clipboard', 'paste gloss', 'us', 'LibreOffice Writer', 'Ctrl+V', 'every word, in tables',
                f'{tables} tables; missing: {missing}\n{pasted}', 'pass' if tables and not missing else 'FAIL',
                'look at the picture for the alignment and the right-to-left order')
    stop_writer()

    page = TEMP / 'source.html'
    page.write_text(SOURCE, encoding='utf-8')
    for source in ('Writer', 'Edge'):
        if source == 'Writer':
            office = writer(['--writer', str(page)], 'source')
        else:
            subprocess.Popen([str(EDGE), f'--user-data-dir={TEMP / "edge"}', '--no-first-run', '--no-default-browser-check',
                              '--start-maximized', page.as_uri()])
            h.wait_window('source.html', 60)
            h.settle()
            h.front(h.wait_window('source.html', 60))
        h.empty_clipboard()
        h.keys('Ctrl+a', 'Ctrl+c', pause=0.8)
        time.sleep(1)
        copied = 'Grandchild' in h.clipboard('Html')
        report.step('clipboard', 'copy source', 'us', source, 'Ctrl+A Ctrl+C', 'HTML on the clipboard',
                    h.clipboard(), 'pass' if copied else 'SETUP')
        if source == 'Writer':
            h.minimize_window(office)
        else:
            h.press('Ctrl+w')
        time.sleep(2)
        code.front()
        paste_checks(code, source, copied)
        if source == 'Writer':
            stop_writer()


# --- save ------------------------------------------------------------------
UNTOUCHED = ('---\r\nfwmd: 1\r\ntitle: Test\r\n---\r\n\r\nA setext heading\r\n================\r\n\r\n'
             'The quick brown fox.\r\n\r\n+ plus item with *stars*\r\n+ another   item\r\n\r\n'
             '| a|b |\r\n|---|:-:|\r\n| 1 | 2 |\r\n\r\n```{.gloss}\r\n\\tx  mbuzi      zathu\r\n\\mb  mbuzi      za-thu\r\n\\ge  goat  of-our\r\n```\r\n\r\n'
             'Last line with [a span]{lang=seh} and <br> tags.\r\n')


def save(code):
    path = code.open('save.fw.md', UNTOUCHED)
    h.switch(US)
    code.click('.ProseMirror > p', text='quick')
    h.keys('Home', *['Right'] * 10, *['Shift+Right'] * 5)
    for k in 'green':
        h.press(k)
    time.sleep(1)
    report.hold()
    h.press('Ctrl+s')
    time.sleep(2)
    after = path.read_bytes().decode('utf-8')
    same = after == UNTOUCHED.replace('brown', 'green')
    report.step('save', 'change one word', 'us', 'main text', 'select "brown", type green, Ctrl+S',
                'only that word differs, byte for byte (CRLF kept)',
                changes(UNTOUCHED, after) + ('' if same else f'\n{after!r}'), 'pass' if same else 'FAIL')
    code.close_all()


def main():
    h.minimize('ProgramData')
    h.minimize('hosted-compute')
    if KEYBOARD in KEYMAN:
        keyman()
    works = notepad_proof() if KEYBOARD and KEYBOARD != 'us' else {}
    code = Code(next(Path('vsix').glob('*.vsix')))
    {'typing': lambda: typing(code, works), 'shortcuts': lambda: shortcuts(code, works),
     'clipboard': lambda: clipboard(code), 'save': lambda: save(code)}[PART]()


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        h.log(traceback.format_exc())
        status, note = failure(e, 'the harness failed')
        report.step(PART, 'harness', KEYBOARD or '-', '-', '', '', f'{type(e).__name__}: {e}'[:1000], status,
                    f'{note}; the rest of this part did not run')
    report.done()
