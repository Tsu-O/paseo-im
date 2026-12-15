import re, glob

files = set()
for pat in ["server/channels/discord/**/*.ts","server/*.ts","client/*.tsx","client/*.ts","index.client.tsx","index.server.ts","shared/**/*.ts"]:
    files.update(glob.glob(pat, recursive=True))

strlit = re.compile(r'''(?P<q>['"`])(?P<body>(?:\\.|(?!\1).)*?[一-鿿](?:\\.|(?!\1).)*?)(?P=q)''')
seen = {}
for path in sorted(files):
    text = open(path, encoding="utf-8").read()
    for m in strlit.finditer(text):
        body = m.group("body")
        if len(body) > 300:
            continue
        seen.setdefault(body, set()).add(path)

tmpl = re.compile(r'`([^`]*[一-鿿][^`]*)`', re.S)
for path in sorted(files):
    text = open(path, encoding="utf-8").read()
    for m in tmpl.finditer(text):
        body = m.group(1)
        if "\n" in body and len(body) < 800:
            seen.setdefault("ML:" + body, set()).add(path)

print("unique strings:", len(seen))
out = []
for i, (s, locs) in enumerate(sorted(seen.items(), key=lambda x: -len(x[0]))):
    locstr = ",".join(sorted(locs))[:60]
    s2 = s.replace("\n", "\\n")
    out.append("[%d] (%s) %s" % (i, locstr, s2[:200]))
print("\n".join(out))
