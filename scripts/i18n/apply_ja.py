#!/usr/bin/env python3
"""Apply Japanese translations from ja_map.json to source files.

Single-pass regex replacement: each source position is matched at most once,
so replacement outputs are never rescanned (prevents double-replacement
corruption like 直接入力 -> 直接続力). Keys are sorted longest-first inside
the alternation so longer strings win at the same position.
"""
import json, re, sys, glob, os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MAP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ja_map.json")

def target_files():
    files = set()
    for pat in ["server/channels/**/*.ts","server/*.ts","client/*.tsx","client/*.ts","index.client.tsx","index.server.ts","shared/**/*.ts","tests/channels/**/*.ts"]:
        files.update(glob.glob(os.path.join(ROOT, pat), recursive=True))
    return sorted(files)

def main():
    with open(MAP, encoding="utf-8") as f:
        m = json.load(f)
    keys = sorted(m.keys(), key=len, reverse=True)
    pattern = re.compile("|".join(re.escape(k) for k in keys))

    used = {k: 0 for k in m}
    def repl(match):
        s = match.group(0)
        used[s] += 1
        return m[s]

    for path in target_files():
        with open(path, encoding="utf-8") as f:
            text = f.read()
        new = pattern.sub(repl, text)
        if new != text:
            with open(path, "w", encoding="utf-8") as f:
                f.write(new)

    unused = [k for k, n in used.items() if n == 0]
    print(f"applied. unused keys: {len(unused)}")
    for k in unused[:15]:
        print("  UNUSED:", k[:90])

    # simplified-Chinese detector: characters that exist in simplified Chinese
    # but not in Japanese kanji usage. Hits = likely untranslated Chinese.
    simplified = re.compile(r"[话证输错线问个们这进过读认络扫绑获设执权测选发显编审暂复连应该当状级败钥签际单员务实长对为书时见辆马鸟龙龟齿门关闭开]")
    total = 0
    per = {}
    for path in target_files():
        hits = []
        for i, line in enumerate(open(path, encoding="utf-8").read().splitlines(), 1):
            if simplified.search(line):
                hits.append((i, line.strip()[:110]))
        if hits:
            per[os.path.relpath(path, ROOT)] = hits
            total += len(hits)
    print(f"lines with simplified-only chars: {total}")
    for f, hits in sorted(per.items()):
        print(f"  {f}: {len(hits)}")
        if "--verbose" in sys.argv:
            for i, l in hits[:25]:
                print(f"    L{i}: {l}")

if __name__ == "__main__":
    main()
