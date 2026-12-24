"""Real keyboard, mouse, layouts and screenshots on a Windows runner. Keys go through SendInput as scan codes."""
import ctypes
import subprocess
import time
import uuid
from ctypes import wintypes as w

from PIL import ImageGrab

from report import OUT

user32 = ctypes.WinDLL('user32', use_last_error=True)
ole32 = ctypes.WinDLL('ole32')
user32.SetProcessDPIAware()
user32.LoadKeyboardLayoutW.restype = w.HKL
user32.GetKeyboardLayout.restype = w.HKL
user32.GetForegroundWindow.restype = w.HWND
user32.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]

OUT.mkdir(parents=True, exist_ok=True)


def log(*parts):
    line = ' '.join(str(p) for p in parts)
    print(line.encode('ascii', 'backslashreplace').decode(), flush=True)
    with open(OUT / 'log.txt', 'a', encoding='utf-8') as f:
        f.write(line + '\n')


# --- keys -------------------------------------------------------------------
class KEYBDINPUT(ctypes.Structure):
    _fields_ = [('wVk', w.WORD), ('wScan', w.WORD), ('dwFlags', w.DWORD), ('time', w.DWORD), ('extra', ctypes.c_size_t)]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [('dx', w.LONG), ('dy', w.LONG), ('data', w.DWORD), ('dwFlags', w.DWORD), ('time', w.DWORD),
                ('extra', ctypes.c_size_t)]


class _U(ctypes.Union):
    _fields_ = [('ki', KEYBDINPUT), ('mi', MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [('type', w.DWORD), ('u', _U)]


# Physical positions, named by the US key printed there. (scan code, extended)
SCAN = {}
for row, first in (('1234567890-=', 0x02), ('qwertyuiop[]', 0x10), ("asdfghjkl;'`", 0x1E), ('\\zxcvbnm,./', 0x2B)):
    for i, c in enumerate(row):
        SCAN[c] = (first + i, False)
SCAN.update({
    'Esc': (0x01, False), 'Backspace': (0x0E, False), 'Tab': (0x0F, False), 'Enter': (0x1C, False),
    'Ctrl': (0x1D, False), 'Shift': (0x2A, False), 'Alt': (0x38, False), 'AltGr': (0x38, True),
    'Space': (0x39, False), 'Win': (0x5B, True), 'Home': (0x47, True), 'End': (0x4F, True),
    'Up': (0x48, True), 'Down': (0x50, True), 'Left': (0x4B, True), 'Right': (0x4D, True),
    'Delete': (0x53, True), 'PageUp': (0x49, True), 'PageDown': (0x51, True), 'F1': (0x3B, False),
    'F4': (0x3E, False),
})


def _send(*inputs):
    arr = (INPUT * len(inputs))(*inputs)
    if user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT)) != len(inputs):
        raise OSError(f'SendInput failed: {ctypes.get_last_error()}')


def _key(name, up):
    scan, ext = SCAN[name]
    flags = 0x8 | (0x1 if ext else 0) | (0x2 if up else 0)
    _send(INPUT(1, _U(ki=KEYBDINPUT(0, scan, flags, 0, 0))))
    time.sleep(0.02)


def press(chord):
    """press('AltGr+s'), press('Ctrl+Shift+7'), press('q')."""
    names = chord.split('+') if len(chord) > 1 else [chord]
    for n in names:
        _key(n, False)
    for n in reversed(names):
        _key(n, True)
    time.sleep(0.05)


def keys(*chords, pause=0.05):
    for c in chords:
        press(c)
        time.sleep(pause)


def click(x, y):
    sw, sh = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
    ax, ay = int(x * 65535 / (sw - 1)), int(y * 65535 / (sh - 1))
    for flags in (0x8001, 0x8002, 0x8004):
        _send(INPUT(0, _U(mi=MOUSEINPUT(ax, ay, 0, flags, 0, 0))))
        time.sleep(0.05)
    time.sleep(0.2)


# --- windows ----------------------------------------------------------------
def windows(part):
    found = []

    @ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def each(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            buf = ctypes.create_unicode_buffer(512)
            user32.GetWindowTextW(hwnd, buf, 512)
            if part.lower() in buf.value.lower():
                found.append(hwnd)
        return True

    user32.EnumWindows(each, 0)
    return found


def title(hwnd=None):
    buf = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(hwnd or user32.GetForegroundWindow(), buf, 512)
    return buf.value


def wait_window(part, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        if found := windows(part):
            return found[0]
        time.sleep(0.5)
    raise TimeoutError(f'no window titled {part!r}; foreground is {title()!r}')


def in_front(hwnd):
    return user32.GetForegroundWindow() == hwnd


def front(hwnd):
    """Maximizes the window and clicks its title bar, so that it has the keyboard; raises if it does not get it."""
    for _ in range(3):
        user32.ShowWindow(hwnd, 3)
        user32.SetForegroundWindow(hwnd)
        time.sleep(0.5)
        if not in_front(hwnd):
            click(user32.GetSystemMetrics(0) // 2, 8)
        time.sleep(0.3)
        if in_front(hwnd):
            return
    raise RuntimeError(f'{title(hwnd)!r} did not come to the front; {title()!r} is there')


def settle(seconds=5):
    """Waits until two pictures of the desktop in a row are the same, and returns the last."""
    last = ImageGrab.grab(all_screens=True)
    end = time.time() + seconds
    while time.time() < end:
        time.sleep(0.3)
        now = ImageGrab.grab(all_screens=True)
        same = now.tobytes() == last.tobytes()
        last = now
        if same:
            break
    return last


def shot(path):
    time.sleep(0.2)
    settle().save(path)


def wait(ready, seconds, what):
    """Polls until `ready()` is true."""
    end = time.time() + seconds
    while time.time() < end:
        if value := ready():
            return value
        time.sleep(0.1)
    raise TimeoutError(f'waited {seconds}s for {what}')


# --- text services: Windows layouts and Keyman keyboards ---------------------
class GUID(ctypes.Structure):
    # Typed fields, so that it aligns to four bytes inside PROFILE as the C one does.
    _fields_ = [('a', w.DWORD), ('b', w.WORD), ('c', w.WORD), ('d', ctypes.c_ubyte * 8)]

    def __init__(self, text=None):
        super().__init__()
        if text:
            ctypes.memmove(ctypes.addressof(self), uuid.UUID(text).bytes_le, 16)

    def __str__(self):
        return '{' + str(uuid.UUID(bytes_le=bytes(self))).upper() + '}'


class PROFILE(ctypes.Structure):
    _fields_ = [('dwProfileType', w.DWORD), ('langid', w.WORD), ('clsid', GUID), ('guidProfile', GUID),
                ('catid', GUID), ('hklSubstitute', w.HKL), ('dwCaps', w.DWORD), ('hkl', w.HKL), ('dwFlags', w.DWORD)]


def _method(obj, index, *argtypes):
    vtable = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    fn = ctypes.WINFUNCTYPE(ctypes.HRESULT, ctypes.c_void_p, *argtypes)(vtable[index])
    return lambda *args: fn(obj, *args)


def _profile_manager():
    ole32.CoInitialize(None)
    mgr = ctypes.c_void_p()
    hr = ole32.CoCreateInstance(ctypes.byref(GUID('33C53A50-F456-4884-B049-85FD643ECFED')), None, 1,
                                ctypes.byref(GUID('71C6E74C-0F28-11D8-A82A-00065B84435C')), ctypes.byref(mgr))
    if hr:
        raise OSError(f'CoCreateInstance {hr:#x}')
    return mgr


def profiles():
    mgr = _profile_manager()
    enum = ctypes.c_void_p()
    _method(mgr, 6, w.WORD, ctypes.POINTER(ctypes.c_void_p))(0, ctypes.byref(enum))
    out = []
    while True:
        p, n = PROFILE(), w.ULONG()
        _method(enum, 4, w.ULONG, ctypes.POINTER(PROFILE), ctypes.POINTER(w.ULONG))(1, ctypes.byref(p), ctypes.byref(n))
        if not n.value:
            return out
        out.append(p)


def describe(p):
    name = winreg_read(rf'SOFTWARE\Microsoft\CTF\TIP\{p.clsid}\LanguageProfile\0x{p.langid:08x}\{p.guidProfile}',
                       'Description') if p.dwProfileType == 1 else None
    return (f'type={p.dwProfileType} lang={p.langid:04x} clsid={p.clsid} profile={p.guidProfile} '
            f'hkl={(p.hkl or 0):x} flags={p.dwFlags:x} name={name}')


def winreg_read(path, value):
    import winreg
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, path) as k:
                return winreg.QueryValueEx(k, value)[0]
        except OSError:
            pass
    return None


def activate(p):
    """Makes a text-service profile (a Keyman keyboard) the input method of every window."""
    mgr = _profile_manager()
    _method(mgr, 3, w.DWORD, w.WORD, ctypes.POINTER(GUID), ctypes.POINTER(GUID), w.HKL, w.DWORD)(
        p.dwProfileType, p.langid, ctypes.byref(p.clsid), ctypes.byref(p.guidProfile), p.hkl if p.dwProfileType == 2
        else None, 0x20000000 | 0x4 | 0x1)
    time.sleep(1.5)


def current_layout():
    thread = user32.GetWindowThreadProcessId(user32.GetForegroundWindow(), None)
    return f'{(user32.GetKeyboardLayout(thread) or 0) & 0xFFFFFFFF:08x}'


def run(*args, **kw):
    r = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace', **kw)
    log('$', *args, '->', r.returncode, (r.stdout + r.stderr).strip()[-2000:])
    return r


def clipboard(kind='Text'):
    """The Windows clipboard as text, or as the HTML it holds. Read here, as PowerShell 5 garbles both."""
    kernel32 = ctypes.WinDLL('kernel32')
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = kernel32.GlobalUnlock.argtypes = kernel32.GlobalSize.argtypes = [ctypes.c_void_p]
    kernel32.GlobalSize.restype = ctypes.c_size_t
    user32.GetClipboardData.restype = ctypes.c_void_p
    wait(lambda: user32.OpenClipboard(None), 5, 'the clipboard')
    try:
        handle = user32.GetClipboardData(user32.RegisterClipboardFormatW('HTML Format') if kind == 'Html' else 13)
        if not handle:
            return ''
        data = ctypes.string_at(kernel32.GlobalLock(handle), kernel32.GlobalSize(handle))
        kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()
    text = data.decode('utf-8' if kind == 'Html' else 'utf-16-le', errors='replace')
    return text.split('\0')[0].replace('\r\n', '\n')


def empty_clipboard():
    """Leaves nothing on the clipboard, so that only a copy that happens can be read back."""
    wait(lambda: user32.OpenClipboard(None), 5, 'the clipboard')
    user32.EmptyClipboard()
    user32.CloseClipboard()


def set_clipboard(text, html=None):
    """Puts plain text, and HTML in the Windows "HTML Format", on the clipboard."""
    kernel32 = ctypes.WinDLL('kernel32')
    kernel32.GlobalAlloc.restype = kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalAlloc.argtypes = [w.UINT, ctypes.c_size_t]
    kernel32.GlobalLock.argtypes = kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    user32.SetClipboardData.argtypes = [w.UINT, ctypes.c_void_p]

    def put(kind, data):
        handle = kernel32.GlobalAlloc(2, len(data))
        ctypes.memmove(kernel32.GlobalLock(handle), data, len(data))
        kernel32.GlobalUnlock(handle)
        user32.SetClipboardData(kind, handle)

    if not user32.OpenClipboard(None):
        raise OSError('the clipboard is in use')
    user32.EmptyClipboard()
    put(13, (text + '\0').encode('utf-16-le'))
    if html:
        before, after = '<html><body><!--StartFragment-->', '<!--EndFragment--></body></html>'
        head = 'Version:0.9\r\nStartHTML:{:010}\r\nEndHTML:{:010}\r\nStartFragment:{:010}\r\nEndFragment:{:010}\r\n'
        start = len(head.format(0, 0, 0, 0))
        fragment = start + len(before)
        end = fragment + len(html.encode())
        whole = head.format(start, end + len(after), fragment, end) + before + html + after
        put(user32.RegisterClipboardFormatW('HTML Format'), whole.encode() + b'\0')
    user32.CloseClipboard()


def switch(method):
    """Makes a keyboard the input method: a Windows layout ("00000415") or a Keyman keyboard's name."""
    if method[0] == '0':
        # A layout is asked of the window in front; a text-service profile activation does not change it.
        hkl = user32.LoadKeyboardLayoutW(method, 1)
        user32.PostMessageW(user32.GetForegroundWindow(), 0x50, 0, hkl)
        wait(lambda: current_layout() == f'{hkl & 0xFFFFFFFF:08x}', 3, f'the layout {method} (it is {current_layout()})')
        # An editor that has not yet seen the new layout loses a first dead key.
        time.sleep(0.3)
        press('Shift')
        time.sleep(0.3)
        return
    if method not in _methods:
        for p in profiles():
            key = rf'SOFTWARE\Microsoft\CTF\TIP\{p.clsid}\LanguageProfile\0x{p.langid:08x}\{p.guidProfile}'
            if p.dwProfileType == 1 and p.dwFlags & 2 and winreg_read(key, 'Description') == method:
                _methods[method] = p
                break
        else:
            raise LookupError(f'no input method {method}: ' + '; '.join(describe(p) for p in profiles() if p.dwFlags & 2))
    activate(_methods[method])


_methods = {}


def client_origin(hwnd):
    point = w.POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(point))
    return point.x, point.y


def minimize(part):
    for hwnd in windows(part):
        user32.ShowWindow(hwnd, 6)


def close(hwnd):
    user32.PostMessageW(hwnd, 0x10, 0, 0)
    time.sleep(1.5)


def minimize_window(hwnd):
    user32.ShowWindow(hwnd, 6)
