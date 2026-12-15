#!/usr/bin/env python3
"""Apply ja_map.json to test files whose production code was translated.
Channel tests for untranslated channels are excluded, except shared-string
fixes applied afterwards as needed."""
import json, re

with open("scripts/i18n/ja_map.json", encoding="utf-8") as f:
    m = json.load(f)
keys = sorted(m.keys(), key=len, reverse=True)
pattern = re.compile("|".join(re.escape(k) for k in keys))

FILES = [
    "tests/bots-contract.test.ts",
    "tests/bots-plus-outbox.test.ts",
    "tests/bridge.test.ts",
    "tests/channels/discord.test.ts",
    "tests/choices.test.ts",
    "tests/files.test.ts",
    "tests/format-chunks.test.ts",
    "tests/owner-pairing.test.ts",
    "tests/policy.test.ts",
    "tests/queue.test.ts",
    "tests/registry.test.ts",
    "tests/routing-migrate.test.ts",
    "tests/runtime-deps.test.ts",
    "tests/state-store.test.ts",
]

def repl(match):
    return m[match.group(0)]

for path in FILES:
    try:
        text = open(path, encoding="utf-8").read()
    except FileNotFoundError:
        print("missing:", path)
        continue
    new = pattern.sub(repl, text)
    if new != text:
        open(path, "w", encoding="utf-8").write(new)
        print("patched:", path)
print("done")
