#!/usr/bin/env python3
"""Pins every local script and stylesheet in the HTML pages with Subresource Integrity (SHA-384) and a
cache-busting ?v= hash. Run after any change to assets/ or vendor/:  python3 tools/sri.py"""
import base64, hashlib, pathlib, re
root = pathlib.Path(__file__).resolve().parent.parent
tag = re.compile(r'<(script|link)\b([^>]*?)\s(src|href)="([^"?#]+)(?:\?v=[0-9a-f]+)?"([^>]*)>')
def pin(m):
    kind, pre, attr, path, post = m.groups()
    if kind == "link" and 'rel="stylesheet"' not in (pre + post) or path.startswith(("http", "#", "data:")) or not path.endswith((".js", ".css")):
        return m.group(0)
    data = (root / path).read_bytes()
    sri = "sha384-" + base64.b64encode(hashlib.sha384(data).digest()).decode()
    v = hashlib.sha256(data).hexdigest()[:10]
    post = re.sub(r'\s*integrity="[^"]*"', "", post)
    pre = re.sub(r'\s*integrity="[^"]*"', "", pre)
    return f'<{kind}{pre} {attr}="{path}?v={v}" integrity="{sri}"{post}>'
for page in ["index.html", "app.html", "tests.html"]:
    p = root / page
    p.write_text(tag.sub(pin, p.read_text()))
    print("pinned", page)
