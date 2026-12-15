import re, glob

files = set()
for pat in ["server/channels/discord/**/*.ts","server/*.ts","client/*.tsx","client/*.ts","index.client.tsx","index.server.ts","shared/**/*.ts"]:
    files.update(glob.glob(pat, recursive=True))

strlit = re.compile(r'''(?P<q>['"])((?:\\.|(?!\1).)*?[一-鿿](?:\\.|(?!\1).)*?)(?P=q)''')
tmpl1 = re.compile(r'`([^`\n]*[一-鿿][^`\n]*)`')
seen = {}
for path in sorted(files):
    text = open(path, encoding="utf-8").read()
    for m in strlit.finditer(text):
        body = m.group(2)
        if len(body) < 400:
            seen.setdefault(body, set()).add(path)
    for m in tmpl1.finditer(text):
        body = m.group(1)
        if len(body) < 400:
            seen.setdefault(body, set()).add(path)

lines = ["unique single-line strings: %d" % len(seen)]
for i, (s, locs) in enumerate(sorted(seen.items(), key=lambda x: -len(x[0]))):
    lines.append("[%d] %s" % (i, s[:250]))
open("/tmp/cjk_clean.txt", "w", encoding="utf-8").write("\n".join(lines))
print(lines[0])
