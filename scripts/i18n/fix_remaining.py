import io

def patch(path, pairs):
    text = open(path, encoding="utf-8").read()
    for old, new in pairs:
        if old not in text:
            print(f"MISS in {path}: {old[:60]}")
        else:
            text = text.replace(old, new)
    open(path, "w", encoding="utf-8").write(text)
    print(f"patched {path}")

patch("client/route-editor.tsx", [
    ("未在列表中的聊天可先在 Paseo 中打开后再选择。", "リストにないチャットは、先に Paseo で開いてから選択してください。"),
    ("每个 IM 会话在该ワークスペース创建独立聊天与历史。", "各 IM 会話はこのワークスペース内に独立したチャットと履歴を作成します。"),
    ("暂无任意项", "項目はまだありません"),
    ("名单ユーザーのみ", "許可リストユーザーのみ"),
    ("名单ユーザーとして扱われます", "許可リストユーザーとして扱われます"),
    ("名单ユーザーは接続可能", "許可リストユーザーは接続可能"),
    ("ユーザー名单", "ユーザーリスト"),
    ("「名单ユーザー」を選んだ場合に有効", "「許可リストユーザー」を選んだ場合に有効"),
])

patch("server/bridge.ts", [
    ("`[bots+] 审批等待：${entry.botName} · ${entry.title}${entry.expiresAt ? `（${entry.expiresAt} 过期）` : \"\"} · ref ${entry.ref ?? \"-\"}`",
     "`[bots+] 承認待ち：${entry.botName} · ${entry.title}${entry.expiresAt ? `（${entry.expiresAt} 期限切れ）` : \"\"} · ref ${entry.ref ?? \"-\"}`"),
])
