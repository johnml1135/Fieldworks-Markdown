"""Runs each FWMD implementation on a fixture and returns normalised HTML or diagnostics."""
import json
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIALECT = ("commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists"
           "-task_lists-implicit_header_references")
PANDOC = os.environ.get("PANDOC", "pandoc")
FILTER = ROOT / "filters" / "fwmd.lua"
MDIT_CLI = ROOT / "packages" / "markdown-it-fwmd" / "dist" / "cjs" / "cli.js"


def run(cmd, **kw):
    return subprocess.run(["nice", "-n", "10"] + [str(c) for c in cmd],
                          capture_output=True, text=True, **kw)


def pandoc_html(path):
    r = run([PANDOC, "-f", DIALECT, "-L", FILTER, "-t", "html", path])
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
    r = run([PANDOC, "-f", DIALECT + "+sourcepos", "-L", FILTER, "-M", "fwmd-check=true",
             "-t", "native", "-o", os.devnull, path])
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
    r = run(["node", MDIT_CLI, "--check", path])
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
    r = run(["node", MDIT_CLI, "--html", path])  # the dialect has raw_html on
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
