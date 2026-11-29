"""Stamp every local script and stylesheet reference with ?v=<timestamp>.

GitHub Pages caches each file for 10 minutes independently, so after a deploy a
browser can pair a fresh index.html with a stale script (or the reverse) and the
page breaks until both expire. A version query on the asset URLs makes a new
HTML always fetch matching assets. Run before committing a change to any
.js or .css file:  python bump-assets.py
"""
import re, time, pathlib

stamp = time.strftime("%Y%m%d%H%M", time.gmtime())
pat = re.compile(r'((?:src|href)=")(?!https?:|//|data:)([^"?]+\.(?:js|css))(?:\?v=[^"]*)?(")')
n = 0
for html in pathlib.Path(".").rglob("index.html"):
    if "data" in html.parts or ".git" in html.parts:
        continue
    text = html.read_text(encoding="utf-8")
    new, count = pat.subn(lambda m: m.group(1) + m.group(2) + "?v=" + stamp + m.group(3), text)
    if count:
        html.write_text(new, encoding="utf-8", newline="\n")
        n += count
        print(f"{html}: {count} references")
print(f"stamped {n} references with v={stamp}")
