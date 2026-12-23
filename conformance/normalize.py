"""Normalise HTML so implementations compare on structure, text, lang/dir/class/id/href/style only."""
import re
from html.parser import HTMLParser
from html import escape

VOID = {"br", "hr", "img", "input", "meta", "link"}
DROP_ATTRS = {"data-pos"}
HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
DROP_TAGS = {"colgroup"}  # Pandoc writes <colgroup> for tables with column widths; markdown-it never does


class _N(HTMLParser):
    def __init__(self, markdown_it):
        super().__init__(convert_charrefs=True)
        self.markdown_it = markdown_it
        self.out = []
        self.pre = 0  # depth inside <pre>: its whitespace is content and is kept
        self.kept = []

    def handle_starttag(self, tag, attrs):
        if tag in DROP_TAGS:
            return
        d = {}
        for k, v in attrs:
            if k in DROP_ATTRS:
                continue
            v = v or ""
            if tag in HEADINGS and k == "id":
                continue  # heading auto-ids are not part of the contract
            if tag == "ol" and k == "type" and v == "1":
                continue  # the default list type; Pandoc writes it, markdown-it does not
            if k == "class":
                v = " ".join(sorted(v.split()))
                if not v or tag == "tr" and v in ("header", "odd", "even"):
                    continue
            if k == "style":
                v = re.sub(r"\s+", " ", v.strip().rstrip(";"))
            if tag == "img" and k == "width" and v.endswith("%"):
                # a percentage width: Pandoc writes style="width:50.0%", markdown-it a width attribute
                d["style"] = f"width:{float(v[:-1])}%"
                continue
            d[k] = v
        attr = "".join(f' {k}="{escape(v, quote=True)}"' for k, v in sorted(d.items()))
        self.out.append(f"<{tag}{attr}>")
        if tag == "pre":
            self.pre += 1

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if tag in DROP_TAGS or tag in VOID:
            return
        if tag == "pre" and self.markdown_it:
            # a code block's final newline: markdown-it writes it, Pandoc does not. A raw <pre> is written as it is.
            code = False
            for i in range(len(self.out) - 1, -1, -1):
                m = re.fullmatch("\x00(\\d+)\x00", self.out[i])
                if m:
                    last = int(m.group(1))
                    code = any(x.startswith("<code") for x in self.out[:i][-3:])
                    if code:
                        self.kept[last] = self.kept[last].removesuffix("\n")
                    break
                if self.out[i].startswith("<pre"):
                    break
        self.out.append(f"</{tag}>")
        if tag == "pre":
            self.pre -= 1

    def handle_data(self, data):
        if self.pre:
            # keep the text verbatim: park it behind a placeholder the whitespace rules cannot touch
            self.kept.append(escape(data, quote=False))
            self.out.append(f"\x00{len(self.kept) - 1}\x00")
        else:
            self.out.append(escape(data, quote=False))


def normalize(html: str, markdown_it: bool = False) -> str:
    """`markdown_it`: the HTML is markdown-it's. Only there is the final newline of a code block dropped, so a lost
    blank line at the end of one shows."""
    p = _N(markdown_it)
    p.feed(html)
    s = "".join(p.out)
    s = re.sub(r"\s+", " ", s)
    # Whitespace is dropped only beside block tags; a space between inline elements is content.
    block = r"(?:p|div|table|thead|tbody|tr|th|td|ul|ol|li|blockquote|h[1-6]|hr|pre)"
    s = re.sub(rf"\s+(?=</?{block}[ >/])", "", s)
    s = re.sub(rf"(</?{block}(?: [^>]*)?>)\s+", r"\1", s)
    # one element per line for readable diffs
    s = re.sub(r"(</(?:p|div|table|tr|ul|ol|li|pre|blockquote|h[1-6])>)", r"\1\n", s)
    s = re.sub(r"(<(?:table|tr|ul|ol|div|p|li|pre|h[1-6]|blockquote)(?: [^>]*)?>)", r"\n\1", s)
    s = "\n".join(l.strip() for l in s.splitlines() if l.strip()) + "\n"
    return re.sub("\x00(\\d+)\x00", lambda m: p.kept[int(m.group(1))], s)
