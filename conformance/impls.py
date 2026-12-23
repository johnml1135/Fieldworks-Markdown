"""Runs each FWMD implementation on a fixture and returns normalised HTML or diagnostics."""
import atexit
import functools
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIALECT = ("commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists"
           "-task_lists-implicit_header_references")
PANDOC = os.environ.get("PANDOC", "pandoc")
# Caps every Pandoc these tests start: an older Pandoc (3.9.0.2, not 3.14) reads a footnote that names itself (`[^a]: [^a]`) until
# memory runs out, so such a test fails instead of taking the machine.
os.environ.setdefault("GHCRTS", "-M2G")
FILTER = ROOT / "filters" / "fwmd.lua"
MDIT_CLI = ROOT / "packages" / "markdown-it-fwmd" / "dist" / "cjs" / "cli.js"


def run(cmd, **kw):
    return subprocess.run(["nice", "-n", "10"] + [str(c) for c in cmd],
                          capture_output=True, text=True, **kw)


@functools.cache
def _pandoc_inputs():
    """What decides Pandoc's answer besides the arguments and the document: the program and the filter files."""
    exe = Path(shutil.which(PANDOC) or PANDOC).resolve()
    stat = exe.stat()
    version = run([exe, "--version"]).stdout  # PANDOC may be a wrapper that outlives the Pandoc behind it
    h = hashlib.sha256(repr((str(exe), stat.st_size, stat.st_mtime_ns, version)).encode())
    for f in sorted(FILTER.parent.iterdir()):
        h.update(repr((f.name, hashlib.sha256(f.read_bytes()).hexdigest())).encode())
    return h.hexdigest()


@functools.cache
def _pandoc_results():
    """The results the last runs left in .build, one per fixture and mode; written back when Python exits."""
    file = ROOT / ".build" / "pandoc.json"
    try:
        results = json.loads(file.read_text())
    except (OSError, ValueError):
        results = {}

    def save():
        file.parent.mkdir(exist_ok=True)
        tmp = file.with_suffix(f".{os.getpid()}")
        tmp.write_text(json.dumps(results))
        tmp.replace(file)

    atexit.register(save)
    return results


def pandoc(mode, args, path):
    """Pandoc's result for a document, from .build when the program, filter, arguments and document are the same."""
    args = [PANDOC, *args, path]
    key = hashlib.sha256(repr((_pandoc_inputs(), [str(a) for a in args], Path(path).read_bytes())).encode()).hexdigest()
    results, name = _pandoc_results(), f"{mode} {Path(path).parent.name}"
    if results.get(name, {}).get("key") != key:
        r = run(args)
        # Exit 1 is an answer only with the diagnostics that explain it; anything else may not happen again.
        if r.returncode != 0 and not (r.returncode == 1 and '"severity"' in r.stderr):
            return r
        results[name] = {"key": key, "code": r.returncode, "stdout": r.stdout, "stderr": r.stderr}
    r = results[name]
    return subprocess.CompletedProcess(args, r["code"], r["stdout"], r["stderr"])


@functools.cache
def _mdit_batch():
    """fwmd-html's result for every fixture, --html and --check, from one Node process (see mdit_batch.cjs)."""
    calls = [(flag, str(p)) for p in sorted((ROOT / "fixtures").glob("*/input.md")) for flag in ("--html", "--check")]
    r = subprocess.run(["nice", "-n", "10", "node", Path(__file__).parent / "mdit_batch.cjs", MDIT_CLI],
                       input=json.dumps(calls), capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr)
    return {c: subprocess.CompletedProcess(c, o["code"], o["stdout"], o["stderr"])
            for c, o in zip(calls, json.loads(r.stdout), strict=True)}


def mdit(flag, path):
    return _mdit_batch()[flag, str(path)]


def pandoc_html(path):
    r = pandoc("html", ["-f", DIALECT, "-L", FILTER, "-t", "html"], path)
    if r.returncode != 0:
        raise RuntimeError(r.stderr)
    return r.stdout


def _diag(d):
    """The compared fields of a diagnostic: severity, code, line, and column and endColumn when it has them."""
    out = {"severity": d["severity"], "code": d["code"], "line": d["line"]}
    for k in ("column", "endColumn"):
        if k in d:
            out[k] = d[k]
    return out


def pandoc_check(path):
    """Diagnostics from check mode: list of dicts (severity, code, line, column?, endColumn?)."""
    r = pandoc("check", ["-f", DIALECT + "+sourcepos", "-L", FILTER, "-M", "fwmd-check=true",
                         "-t", "native", "-o", os.devnull], path)
    out = []
    for line in r.stderr.splitlines():
        if line.startswith("{"):
            d = json.loads(line)
            out.append(_diag(d))
    if r.returncode not in (0, 1):
        raise RuntimeError(r.stderr)
    expect_fail = any(d["severity"] == "error" for d in out)
    assert (r.returncode == 1) == expect_fail, "exit status disagrees with diagnostics"
    return out


def mdit_check(path):
    """Diagnostics from `fwmd-html --check`: same shape as pandoc_check."""
    r = mdit("--check", path)
    out = []
    for line in r.stderr.splitlines():
        if line.startswith("{"):
            d = json.loads(line)
            out.append(_diag(d))
    if r.returncode not in (0, 1):
        raise RuntimeError(r.stderr)
    expect_fail = any(d["severity"] == "error" for d in out)
    assert (r.returncode == 1) == expect_fail, "exit status disagrees with diagnostics"
    return out


def mdit_html(path):
    r = mdit("--html", path)  # the dialect has raw_html on
    if r.returncode != 0:
        raise RuntimeError(r.stderr)
    return r.stdout


def mystmd_html(path):
    """MYSTMD names a command that takes a file and prints HTML on stdout."""
    r = run([os.environ["MYSTMD"], path])
    if r.returncode != 0:
        raise RuntimeError(r.stderr)
    return r.stdout


IMPLS = {"pandoc-fwmd": pandoc_html, "markdown-it-fwmd": mdit_html, "mystmd": mystmd_html}

# Checkers: the same rules and expected-errors.json, one checker per implementation (decision 25).
CHECKERS = {"pandoc-fwmd": pandoc_check, "markdown-it-fwmd": mdit_check}
