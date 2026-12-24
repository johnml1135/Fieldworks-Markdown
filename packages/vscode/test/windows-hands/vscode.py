"""The VS Code under test: keys and clicks go through Windows; CDP is only used to read and to find places."""
import difflib
import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

import hands as h

TEMP = Path(os.environ['RUNNER_TEMP'])
WORK = TEMP / 'work'
PORT = 9333

SETTINGS = {
    'update.mode': 'none',
    'telemetry.telemetryLevel': 'off',
    'security.workspace.trust.enabled': False,
    'workbench.startupEditor': 'none',
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.tips.enabled': False,
    'chat.disableAIFeatures': True,
    'extensions.ignoreRecommendations': True,
    'window.newWindowDimensions': 'maximized',
    'files.autoSave': 'off',
}
# Stands in for dictation, so that a Ctrl+Alt+V that reaches VS Code can be seen: the side bar moves.
KEYBINDINGS = [{'key': 'ctrl+alt+v', 'command': 'workbench.action.toggleSidebarVisibility'}]


def moved(before, now):
    """What changed in VS Code; a notification that has gone again is not a change."""
    found = {k: v for k, v in now.items() if v != before[k] and k != 'notifications'}
    if new := [n for n in now['notifications'] if n not in before['notifications']]:
        found['notifications'] = new
    return found


class NoEditor(Exception):
    """The extension's editor did not open where a plain text editor does: a fault of the extension."""


class Code:
    def __init__(self, vsix):
        profile, extensions = TEMP / 'profile', TEMP / 'extensions'
        (profile / 'User').mkdir(parents=True)
        WORK.mkdir()
        (profile / 'User' / 'settings.json').write_text(json.dumps(SETTINGS), encoding='utf-8')
        (profile / 'User' / 'keybindings.json').write_text(json.dumps(KEYBINDINGS), encoding='utf-8')
        root = TEMP / 'vscode'
        self.options = [f'--user-data-dir={profile}', f'--extensions-dir={extensions}']
        self.cli = str(root / 'bin' / 'code.cmd')
        installed = h.run(self.cli, *self.options, '--install-extension', str(vsix), timeout=180)
        if installed.returncode:
            raise RuntimeError('the vsix did not install')
        subprocess.Popen([str(root / 'Code.exe'), *self.options, f'--remote-debugging-port={PORT}',
                          '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates',
                          str(WORK)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.hwnd = h.wait_window('Visual Studio Code', 120)
        for _ in range(60):
            try:
                urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json/version', timeout=2)
                break
            except OSError:
                time.sleep(1)
        self.playwright = sync_playwright().start()
        self.browser = self.playwright.chromium.connect_over_cdp(f'http://127.0.0.1:{PORT}')
        h.wait(lambda: [p for p in self.pages() if 'workbench' in p.url], 60, 'the workbench')
        self.workbench().set_default_timeout(10_000)
        self.workbench().wait_for_selector('.monaco-workbench')
        h.settle()
        self.front()

    def front(self):
        h.front(self.hwnd)

    def focused_in(self, selector):
        """Whether the Rich Text Editor has the keyboard and its caret is in an element of `selector`."""
        return self.frame().evaluate('''(selector) => {
            const node = getSelection().anchorNode;
            const element = node && (node.nodeType === 1 ? node : node.parentElement);
            return document.hasFocus() && !!element?.closest(selector);
        }''', selector)

    def pages(self):
        return [p for c in self.browser.contexts for p in c.pages]

    def workbench(self):
        return next(p for p in self.pages() if 'workbench' in p.url)

    def state(self):
        """What a key that reached VS Code would have changed."""
        return self.workbench().evaluate('''() => {
            const bench = document.querySelector('.monaco-workbench');
            const shown = (s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent && e.clientHeight).length;
            return {
                sideBar: !bench.classList.contains('nosidebar'),
                panel: !bench.classList.contains('nopanel'),
                secondarySideBar: !bench.classList.contains('noauxiliarybar'),
                quickInput: shown('.quick-input-widget') > 0,
                notifications: [...document.querySelectorAll('.notification-toast')].filter((e) => e.offsetParent && e.clientHeight)
                    .map((e) => e.innerText.replace(/\\s+/g, ' ').slice(0, 200)),
                findWidget: shown('.simple-find-part.visible') > 0,
            };
        }''')

    def found(self):
        """Whether the find widget has a match: without one it disables its arrows."""
        return self.workbench().evaluate('''() => !document.querySelector(
            '.simple-find-part.visible .button.disabled, .simple-find-part.visible .button[aria-disabled="true"]')''')

    # --- files ----------------------------------------------------------------
    def open(self, name, content):
        """Writes a file and opens it; a .fw.md file opens in the Rich Text Editor."""
        self.close_all()
        path = WORK / name
        path.write_bytes(content.encode('utf-8'))
        rich = name.endswith('.fw.md')
        if not self.shows(path, rich):
            if rich:
                self.close_all()
                plain = WORK / 'control-open.txt'
                plain.write_bytes(b'')
                if self.shows(plain, False):
                    raise NoEditor(f'{name} did not open in the Rich Text Editor; a plain text file did open')
            raise TimeoutError(f'{name} did not open')
        h.settle()
        return path

    def shows(self, path, rich):
        """Asks VS Code to open a file, and says whether its editor came within 30 seconds."""
        h.run(self.cli, *self.options, '--reuse-window', str(path), timeout=60)
        self.front()
        end = time.time() + 30
        while time.time() < end:
            if self.frame() if rich else path.name in h.title(self.hwnd):
                return True
            time.sleep(0.1)
        return False

    def tabs(self):
        return self.workbench().locator('.tabs-container .tab').count()

    def close_all(self):
        """Saves and closes every editor, so that only one editor is ever there and VS Code asks nothing."""
        for _ in range(8):
            count = self.tabs()
            if not count:
                return
            self.front()
            h.switch('00000409')
            self.press_save()
            h.press('Ctrl+F4')
            try:
                h.wait(lambda: self.tabs() < count, 5, 'the editor to close')
            except TimeoutError:
                pass  # Tried again.
        raise RuntimeError('an editor would not close')

    def press_save(self):
        """Ctrl+S, once the last keys have reached the document; says whether nothing is left unsaved."""
        time.sleep(0.4)
        h.press('Ctrl+s')
        try:
            h.wait(lambda: not self.workbench().locator('.tabs-container .tab.dirty').count(), 5, 'the save')
            saved = True
        except TimeoutError:
            h.log('an editor is still unsaved')
            saved = False
        time.sleep(0.2)
        return saved

    def save(self, path):
        h.switch('00000409')
        if not self.press_save():
            raise TimeoutError('the editor stayed unsaved, so the file does not show what was typed')
        return path.read_bytes().decode('utf-8-sig')

    # --- the Rich Text Editor ---------------------------------------------------
    def frame(self):
        def shown(frame):
            while frame.parent_frame:
                if not frame.frame_element().is_visible():
                    return False
                frame = frame.parent_frame
            return True

        for page in self.pages():
            for frame in page.frames:
                try:
                    found = frame.query_selector('.ProseMirror')
                    if found and found.is_visible() and shown(frame):
                        return frame
                except Exception:  # A frame can go away while it is asked.
                    pass
        return None

    def point(self, selector, index=0, text=None):
        """Screen coordinates of the middle of an element, or of a word in it."""
        frame = h.wait(self.frame, 10, 'the Rich Text Editor')
        found = frame.locator(selector)
        if text:
            found = found.filter(has_text=text)
        element = found.nth(index)
        element.scroll_into_view_if_needed(timeout=10_000)
        box = element.bounding_box()
        scale = self.workbench().evaluate('window.devicePixelRatio')
        x, y = h.client_origin(self.hwnd)
        return x + (box['x'] + box['width'] / 2) * scale, y + (box['y'] + box['height'] / 2) * scale

    def click(self, selector, index=0, text=None):
        h.click(*map(int, self.point(selector, index, text)))


def changes(before, after):
    """The lines that differ, as "-old" and "+new"."""
    diff = difflib.unified_diff(before.splitlines(), after.splitlines(), lineterm='', n=0)
    return '\n'.join(line for line in list(diff)[2:] if not line.startswith('@@'))
