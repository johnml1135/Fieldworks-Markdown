import io
import json
import os
import re
import subprocess
import textwrap
import unicodedata
import zipfile
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

import pytest
import yaml

from impls import CHECKERS, DIALECT, FILTER, IMPLS, pandoc
from normalize import normalize

FIX = Path(__file__).resolve().parent.parent / "fixtures"
STATUS = yaml.safe_load((FIX / "status.yaml").read_text())
IDS = sorted(p.name for p in FIX.iterdir() if p.is_dir())


# A code fence that nothing closes: here Pandoc writes the final newline too, so markdown-it's stays.
NEWLINE_KEPT = {"l1-div-code-fence-close"}


def status_of(case, impl):
    return STATUS.get(case, {}).get(impl, "pass")


def test_status_lists_every_fixture():
    assert sorted(STATUS) == IDS


@pytest.mark.parametrize("impl", sorted(IMPLS))
@pytest.mark.parametrize("case", IDS)
def test_render(case, impl):
    if impl == "mystmd" and not os.environ.get("MYSTMD"):
        pytest.skip("set MYSTMD to a command that renders a file to HTML")
    st = status_of(case, impl)
    if st == "untested":
        pytest.skip("not yet evaluated")
    inp = FIX / case / "input.md"
    expected = (FIX / case / "expected.html").read_text()
    actual = normalize(IMPLS[impl](inp), impl == "markdown-it-fwmd" and case not in NEWLINE_KEPT)
    if st == "xfail":
        assert actual != expected, "xfail case now passes: update fixtures/status.yaml"
        pytest.xfail("known gap")
    assert actual == expected


@pytest.mark.parametrize("checker", sorted(CHECKERS))
@pytest.mark.parametrize("case", [c for c in IDS if (FIX / c / "expected-errors.json").exists()])
def test_check(case, checker):
    """Code, severity and line must match exactly, and so must column and endColumn where the fixture gives
    them. Message text is not compared."""
    st = status_of(case, "check-" + checker)
    if st == "untested":
        pytest.skip("not yet evaluated")
    expected = json.loads((FIX / case / "expected-errors.json").read_text())
    actual = CHECKERS[checker](FIX / case / "input.md")
    # a column the fixture does not give is not compared
    actual = [{k: v for k, v in a.items() if k in e} for a, e in zip(actual, expected)] + actual[len(expected):]
    if st == "xfail":
        assert actual != expected, "xfail case now passes: update fixtures/status.yaml"
        pytest.xfail("known gap")
    assert actual == expected


@pytest.mark.parametrize("checker", sorted(CHECKERS))
@pytest.mark.parametrize("case", [c for c in IDS if "-check-" not in c])
def test_valid_fixture_is_clean(case, checker):
    assert CHECKERS[checker](FIX / case / "input.md") == []


class _Attributes(HTMLParser):
    """Every attribute in a document, classes one by one, without the marks Pandoc adds itself."""

    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.found = Counter()
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name == "class":
                self.found.update((name, c) for c in (value or "").split())
            elif name not in ("data-pos", "data-wrapper"):
                self.found[name, value] += 1


@pytest.mark.parametrize("case", [c for c in IDS if "-block-attrs" in c or "-value" in c])
def test_filter_keeps_what_pandoc_read(case):
    """The filter may resolve roles, fonts and direction, but loses no id, class, language or other attribute
    that Pandoc alone reads, and +sourcepos does not change what it writes."""
    def html(mode, dialect, *args):
        r = pandoc(mode, ["-f", dialect, "--syntax-highlighting=none", *args, "-t", "html"], FIX / case / "input.md")
        assert r.returncode == 0, r.stderr
        return r.stdout

    plain = _Attributes(html("plain", DIALECT)).found
    filtered = html("filtered", DIALECT, "-L", FILTER)
    lost = plain - _Attributes(filtered).found
    # the gloss class picks the renderer, and .v and .a turn into lang (expected.html pins which)
    assert {k: n for k, n in lost.items() if k not in {("class", "gloss"), ("class", "v"), ("class", "a")}} == {}
    assert normalize(html("sourcepos", DIALECT + "+sourcepos", "-L", FILTER)) == normalize(filtered)


@pytest.mark.parametrize("case", ["l1-check-attr-value-nfd", "l1-check-attr-value-nfd-columns",
                                  "l1-check-columns-nfd", "l2-check-columns-nfd"])
def test_decomposed_fixture(case):
    """Pandoc composes its input, so these fixtures test something only while their bytes are not NFC."""
    text = (FIX / case / "input.md").read_text(encoding="utf-8")
    assert not unicodedata.is_normalized("NFC", text)


@pytest.mark.parametrize("flag,case", [("--html", "l2-gloss-basic"), ("--check", "l2-gloss-basic"),
                                       ("--check", "l1-check-bad-tag")])
def test_cli_process(flag, case):
    """The other tests run the CLI many times in one process; a process of its own must answer the same."""
    from impls import MDIT_CLI, mdit, run

    path = FIX / case / "input.md"
    alone, batched = run(["node", MDIT_CLI, flag, path]), mdit(flag, path)
    assert (alone.returncode, alone.stdout, alone.stderr) == (batched.returncode, batched.stdout, batched.stderr)
    assert (alone.returncode == 1) == (case == "l1-check-bad-tag")


def _latex(case):
    from impls import PANDOC, run

    r = run([PANDOC, "-s", "-f", DIALECT, "-L", FILTER, "-t", "latex", FIX / case / "input.md"])
    assert r.returncode == 0, r.stderr
    return r.stdout


def test_latex_smoke():
    """LaTeX output is not compiled here (no TeX in the test environment) and not compared byte for byte.
    It must carry the gb4e example, the font switch, and the packages those need."""
    out = _latex("l2-gloss-fm-font")
    for needle in ("\\begin{exe}", "\\label{ex-palit}", "\\gll ", "\\fwmdswitch{seh}", "\\trans ",
                   "\\usepackage{gb4e}", "\\usepackage{fontspec}", "\\newfontfamily"):
        assert needle in out, needle


def test_latex_group_and_script_fonts():
    out = _latex("l2-example-group")
    for needle in ("\\begin{exe}", "\\begin{xlist}", "\\end{xlist}", "\\ref{ex-b}", "\\label{ex-group}"):
        assert needle in out, needle
    out = _latex("l1-font-by-script")
    for needle in ("\\usepackage{fontspec}", "Abyssinica SIL", "Ezra SIL", "Doulos SIL"):
        assert needle in out, needle
    assert "gb4e" not in out  # no examples, no gb4e


def test_latex_keeps_block_id_and_language():
    """A block that gets a font switch keeps what Pandoc alone writes for it: the label a link targets and the
    babel language."""
    out = _latex("l1-block-attrs-latex")
    for i in ("q", "r", "s"):
        assert "\\hyperref[%s]" % i in out, i
        assert "\\phantomsection\\label{%s}" % i in out, i
    for needle in ("\\begin{otherlanguage}{french}", "\\begin{otherlanguage}{hebrew}",
                   "\\fwmdswitch{fr}", "\\fwmdswitch{seh}", "\\fwmdswitch{he}"):
        assert needle in out, needle
    assert "\\begin{LTR}" not in out and "\\begin{RTL}" not in out  # only an author's dir makes one


def _pandoc_pipe(args, data):
    from impls import PANDOC

    r = subprocess.run(["nice", "-n", "10", PANDOC, *args], input=data, capture_output=True)
    assert r.returncode == 0, r.stderr
    return r.stdout


def _export_bytes(to, source):
    """`source` run through the filter to `to`, without a file."""
    return _pandoc_pipe(["-f", DIALECT, "-L", str(FILTER), "-t", to, "-o", "-"], source.encode())


def _export(to, source):
    """The output as text; a docx as the JSON Pandoc reads back from it."""
    out = _export_bytes(to, source)
    return (_pandoc_pipe(["-f", "docx", "-t", "json"], out) if to == "docx" else out).decode()


def _nodes(tree, kind):
    """Every element of a type in Pandoc's JSON."""
    if isinstance(tree, dict):
        if tree.get("t") == kind:
            yield tree["c"]
        tree = list(tree.values())
    if isinstance(tree, list):
        for x in tree:
            yield from _nodes(x, kind)


_LATEX_UNESC = {
    r"\textbackslash{}": "\\",
    r"\{": "{",
    r"\}": "}",
    r"\$": "$",
    r"\&": "&",
    r"\#": "#",
    r"\%": "%",
    r"\_": "_",
    r"\textasciitilde{}": "~",
    r"\textasciicircum{}": "^",
    "{[}": "[",
    "{]}": "]",
    "{*}": "*",
    r"\ ": " ",
    r"\mbox{}": "",
}
_LATEX_UNESC_RE = re.compile(
    r"\\fwmdswitch\{[^}]*\}|"
    + "|".join(re.escape(k) for k in _LATEX_UNESC)
    + r"|[{}]"
)


def _unescape_invalid_latex(body):
    return [
        _LATEX_UNESC_RE.sub(lambda m: _LATEX_UNESC.get(m.group(0), ""), line)
        for line in body.split("\\\\\n")
    ]


def _assert_exported(to, out, gloss):
    """The text of a gloss fence is in the output as written, line for line."""
    if to == "plain":
        assert textwrap.indent(gloss, "    ") in out
    elif to == "latex":
        assert "\\begin{verbatim}" not in out
        blocks = re.findall(r"\\begin\{flushleft\}\\ttfamily\n(.*?)\n\\end\{flushleft\}", out, re.S)
        assert gloss.expandtabs(4).splitlines() in [_unescape_invalid_latex(b) for b in blocks], out
    else:
        assert gloss in [text for _, text in _nodes(json.loads(out), "CodeBlock")]


def _fences(source):
    return re.findall(r"^```\{\.gloss[^}]*\}\n(.*?)\n```$", source, re.M | re.S)


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
@pytest.mark.parametrize("case", ["l2-check-gloss-unknown-tier", "l2-check-gloss-misaligned",
                                  "l2-check-gloss-sn-bad-guid"])
def test_export_keeps_invalid_gloss(case, to):
    """R-L2-5: no format drops an example that has an error."""
    source = (FIX / case / "input.md").read_text()
    [gloss] = _fences(source)
    _assert_exported(to, _export(to, source), gloss)


@pytest.mark.parametrize("to", ["latex", "docx"])
def test_export_invalid_gloss_keeps_its_id(to):
    source = (FIX / "l2-check-gloss-misaligned" / "input.md").read_text() + "\nSee [the example](#ex-bad).\n"
    out = _export_bytes(to, source)
    if to == "latex":
        assert b"\\phantomsection\\label{ex-bad}" in out and b"\\hyperref[ex-bad]" in out
    else:
        # Pandoc's docx reader drops the bookmark of a code block, so look at the file itself
        xml = zipfile.ZipFile(io.BytesIO(out)).read("word/document.xml").decode()
        [anchor] = re.findall(r'<w:hyperlink w:anchor="([^"]+)"', xml)
        assert re.search(r'<w:bookmarkStart [^>]*w:name="%s"' % re.escape(anchor), xml)


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_invalid_member(to):
    """An invalid first member of a group is kept, and in LaTeX it has a list item of its own without a letter."""
    source = (FIX / "l2-check-example-invalid-member" / "input.md").read_text()
    out = _export(to, source)
    _assert_exported(to, out, _fences(source)[0])
    if to == "latex":
        assert "\\begin{xlist}\n\n\\item[]" in out


def test_latex_invalid_gloss_font_switches():
    """#271: a broken gloss registers font switches per line, keeps markers outside, and leaves NO_LANG plain."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: he\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  he: { font: DejaVu Sans }\n"
        "  en-fonipa: { font: DejaVu Sans }\n"
        "  en: { font: DejaVu Sans }\n"
        "  fr: { font: DejaVu Sans }\n"
        "---\n\n"
        "```{.gloss #ex-he}\n"
        "\\tx-he  שלום עולם\n"
        "\\tx-en-fonipa  [ʃaˈlom]\n"
        "\\mb  שלום\n"
        "\\ge-123bad  peace\n"
        "\\xx  foo\n"
        "\\sn  3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31\n"
        "\\sn-en  nope\n"
        "\n"
        "non-tier שלום\n"
        "```\n\n"
        "```{.gloss lang=fr}\n"
        "bonjour\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    for needle in (
        "\\usepackage{fontspec}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@he\\endcsname{DejaVu Sans}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@en-fonipa\\endcsname{DejaVu Sans}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@en\\endcsname{DejaVu Sans}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@fr\\endcsname{DejaVu Sans}",
    ):
        assert needle in out, needle
    assert "\\begin{verbatim}" not in out
    assert (
        "\\phantomsection\\label{ex-he}\n"
        "\\begin{flushleft}\\ttfamily\n"
        "\\textbackslash{}tx-he\\ \\ {\\fwmdswitch{he}שלום\\ עולם}\\\\\n"
        "\\textbackslash{}tx-en-fonipa\\ \\ {\\fwmdswitch{en-fonipa}{[}ʃaˈlom{]}}\\\\\n"
        "\\textbackslash{}mb\\ \\ {\\fwmdswitch{he}שלום}\\\\\n"
        "\\textbackslash{}ge-123bad\\ \\ {\\fwmdswitch{en}peace}\\\\\n"
        "\\textbackslash{}xx\\ \\ {\\fwmdswitch{he}foo}\\\\\n"
        "\\textbackslash{}sn\\ \\ 3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31\\\\\n"
        "\\textbackslash{}sn-en\\ \\ nope\\\\\n"
        "\\mbox{}\\\\\n"
        "{\\fwmdswitch{he}non-tier\\ שלום}\n"
        "\\end{flushleft}"
    ) in out, out
    assert (
        "\\begin{flushleft}\\ttfamily\n"
        "{\\fwmdswitch{fr}bonjour}\n"
        "\\end{flushleft}"
    ) in out, out


def test_latex_invalid_gloss_end_verbatim():
    """#271: \\end{verbatim} and specials in a broken gloss are escaped in flushleft, never verbatim/Shaded."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: seh\n"
        "analysis: en\n"
        "---\n\n"
        "```{.gloss}\n"
        "\\tx-seh  \\ { } $ & # % _ ~ ^ [ ]\n"
        "* star\n"
        "\n"
        "\\end{verbatim}\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "--syntax-highlighting=none", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert "\\begin{verbatim}" not in out
    assert "\\begin{Shaded}" not in out
    assert (
        "\\begin{flushleft}\\ttfamily\n"
        "\\textbackslash{}tx-seh\\ \\ {\\fwmdswitch{seh}\\textbackslash{}\\ \\{\\ \\}\\ \\$\\ \\&\\ \\#\\ \\%\\ \\_\\ \\textasciitilde{}\\ \\textasciicircum{}\\ {[}\\ {]}}\\\\\n"
        "{\\fwmdswitch{seh}*\\ star}\\\\\n"
        "\\mbox{}\\\\\n"
        "{\\fwmdswitch{seh}\\textbackslash{}end\\{verbatim\\}}\n"
        "\\end{flushleft}"
    ) in out, out


def test_latex_invalid_gloss_leading_star_without_switch():
    """#271: a line starting with * with no language switch escapes * so \\\\ never consumes it."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "---\n\n"
        "```{.gloss}\n"
        "first\n"
        "* second\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert (
        "\\begin{flushleft}\\ttfamily\n"
        "first\\\\\n"
        "{*}\\ second\n"
        "\\end{flushleft}"
    ) in out, out


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_leaves_out_sense_ids(to):
    """R-L2-6: `sn` is not shown."""
    source = (FIX / "l2-gloss-sn" / "input.md").read_text()
    out = _export(to, source)
    assert "ndapalita" in out
    for needle in ["\\sn"] + re.findall(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", source):
        assert needle not in out, needle


def _id_row_guids(source):
    guids = []
    for line in source.splitlines():
        if re.match(r"^\\(?:wa|am|ms|sn)\s", line):
            guids.extend(re.findall(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", line))
    return guids


def test_latex_full_rows():
    """R-L2-9 / R-L2-14: lc, wg, wc and visible ap print verbatim as plain lines; \\gll keeps \\mb and \\ge adjacent with no consecutive \\\\; hidden IDs and all-approved ap are omitted."""
    source = (FIX / "l2-gloss-full-rows" / "input.md").read_text()
    out = _latex("l2-gloss-full-rows")
    for needle in ("\\begin{exe}", "\\gll ", "soma", "they.are.reading", "unapproved", "parser", "none", "\\trans "):
        assert needle in out, needle
    # \mb and \ge stay back-to-back inside \gll even when \lc appears between them in the source
    lines = out.splitlines()
    gll_idx = next(i for i, line in enumerate(lines) if line.startswith("\\gll "))
    assert "2-" in lines[gll_idx + 1] and "child" in lines[gll_idx + 1], lines[gll_idx:gll_idx + 4]
    assert "soma" not in lines[gll_idx + 1], lines[gll_idx:gll_idx + 4]
    assert "soma" in lines[gll_idx + 2], lines[gll_idx:gll_idx + 4]
    assert not lines[gll_idx + 2].startswith("\\\\"), lines[gll_idx:gll_idx + 4]
    # No consecutive \\ line breaks
    assert not re.search(r"\\\\\s*\\\\", out), out
    for hidden in ["\\wa", "\\am", "\\ms", "\\sn"] + _id_row_guids(source):
        assert hidden not in out, hidden
    hidden_ap = _latex("l2-gloss-ap-hidden")
    assert "children" in hidden_ap and "approved" not in hidden_ap


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_leaves_out_all_id_rows(to):
    """R-L2-6 / R-L2-14: wa, am, ms, sn are omitted in plain, docx and LaTeX; all-approved ap is omitted."""
    source = (FIX / "l2-gloss-full-rows" / "input.md").read_text()
    out = _export(to, source)
    for needle in ("Watoto", "they.are.reading", "unapproved"):
        assert needle in out, needle
    for hidden in ["\\wa", "\\am", "\\ms", "\\sn"] + _id_row_guids(source):
        assert hidden not in out, hidden
    hidden_ap_out = _export(to, (FIX / "l2-gloss-ap-hidden" / "input.md").read_text())
    assert "children" in hidden_ap_out and "approved" not in hidden_ap_out


def test_latex_wt_wq():
    """R-L2-9 / R-L2-15: \\wt prints after \\ge as a plain line; \\wq is omitted; broken-gloss fallback switches \\wt and leaves \\wq plain."""
    out = _latex("l2-gloss-wt-wq")
    lines = out.splitlines()
    gll_idx = next(i for i, line in enumerate(lines) if line.startswith("\\gll "))
    assert "2-" in lines[gll_idx + 1] and "child" in lines[gll_idx + 1], lines[gll_idx:gll_idx + 5]
    assert "they.are.reading|they.read" in lines[gll_idx + 2], lines[gll_idx:gll_idx + 5]
    assert not re.search(r"\\\\\s*\\\\", out), out
    for hidden in ("\\wq", "llm:gloss,guess;left=1;partial", "lex"):
        assert hidden not in out, hidden
    # Broken gloss fallback: \wt gets analysis-language \fwmdswitch, \wq stays plain.
    broken = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: sw\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  en: { font: DejaVu Sans }\n"
        "---\n\n"
        "```{.gloss}\n"
        "\\tx  Watoto  kitabu\n"
        "\\wt  children\n"
        "\\wq  lex  llm:guess\n"
        "```\n"
    )
    broken_out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        broken.encode(),
    ).decode()
    assert "\\textbackslash{}wt\\ \\ {\\fwmdswitch{en}children}" in broken_out, broken_out
    assert "\\textbackslash{}wq\\ \\ lex\\ \\ llm:guess" in broken_out, broken_out


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_leaves_out_wq(to):
    """R-L2-6 / R-L2-15: \\wt is exported verbatim while \\wq is omitted in plain, docx and LaTeX."""
    source = (FIX / "l2-gloss-wt-wq" / "input.md").read_text()
    out = _export(to, source)
    assert "they.are.reading|they.read" in out, out
    for hidden in ("\\wq", "llm:gloss,guess;left=1;partial", "lex"):
        assert hidden not in out, hidden


def test_export_slides_keep_invalid_gloss_as_html():
    """A slide format is HTML, so an invalid gloss stays the <pre> it is in HTML."""
    out = _export("revealjs", (FIX / "l2-check-gloss-misaligned" / "input.md").read_text())
    assert '<pre id="ex-bad" class="gloss-invalid">' in out


@pytest.mark.parametrize("to", ["gfm", "commonmark"])
def test_export_markdown_keeps_invalid_gloss_id(to):
    """These writers give a code block no id, so a link to an invalid gloss needs one around it."""
    source = (FIX / "l2-check-gloss-misaligned" / "input.md").read_text() + "\nSee [the example](#ex-bad).\n"
    out = _export(to, source)
    assert '<div id="ex-bad">' in out and "(#ex-bad)" in out
    assert "```\n%s\n```" % _fences(source)[0] in out


def test_latex_judgement():
    """R-L2-16: gb4e emits \\ex[<escaped>]{<body>} for *, ?, ??, and # (\\#), including inside xlist."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: tr\n"
        "analysis: en\n"
        "---\n\n"
        "```{.gloss #ex-star judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "\\ft-en  'ungrammatical'\n"
        "```\n\n"
        "```{.gloss #ex-q judgement=\"?\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "```{.gloss #ex-qq judgement=\"??\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "```{.gloss #ex-hash judgement=\"#\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "```{.gloss judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "::: {.example #ex-grp}\n\n"
        "```{.gloss #ex-ok}\n"
        "\\tx-tr  evde\n"
        "```\n\n"
        "```{.gloss #ex-bad judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        ":::\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    for needle in (
        "\\ex[*]{\\label{ex-star}\n",
        "\\ex[?]{\\label{ex-q}\n",
        "\\ex[??]{\\label{ex-qq}\n",
        "\\ex[\\#]{\\label{ex-hash}\n",
        "\\ex[*]{\n",
        "\\ex[*]{\\label{ex-bad}\n",
        "\n}\n\\end{exe}",
        "\n}\n\n\\end{xlist}",
        "\\usepackage{gb4e}",
    ):
        assert needle in out, (needle, out)


@pytest.mark.parametrize("to", ["plain", "docx"])
def test_export_judgement(to):
    """R-L2-16: plain and docx prefix valid judgement directly before the first visible line."""
    source = (FIX / "l2-gloss-judgement" / "input.md").read_text()
    out = _export(to, source)
    assert "*evda" in out, out
    assert "??evda" in out, out
