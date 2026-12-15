import sys

def patch(path, pairs):
    text = open(path, encoding="utf-8").read()
    misses = []
    for old, new in pairs:
        if old not in text:
            misses.append(old[:60])
        else:
            text = text.replace(old, new)
    open(path, "w", encoding="utf-8").write(text)
    print(("patched " if not misses else "PARTIAL ") + path, ("MISSES: " + str(misses)) if misses else "")

# production consistency fixes
patch("server/channels/configure.ts", [
    ("缺少必填字段：${spec.label}", "必須フィールドが未入力です：${spec.label}"),
])
patch("server/secret-store.ts", [
    ("必須フィールドがありません：${field.label}", "必須フィールドが未入力です：${field.label}"),
])

patch("tests/channels/discord.test.ts", [
    ("/缺少 Discord Bot Token/", "/Discord Bot Token がありません/"),
    ("/格式不正确/", "/形式が正しくありません/"),
    ("/Gateway 地址/", "/Gateway アドレス/"),
    ("Discord Gateway 接続关闭（4001）", "Discord Gateway 接続が閉じました（4001）"),
    ("/不一致/", "/一致しません/"),
    ("/Token 无效/", "/Token が無効/"),
])

patch("tests/bots-contract.test.ts", [
    ('"已载入 1 条契约 target"', '"1 件の contract target を読み込みました"'),
    ('"已忽略"', '"無視しました"'),
    ('"轮询"', '"ポーリング"'),
    ('"仅静态加载"', '"静的ロードのみ"'),
])

patch("tests/bridge.test.ts", [
    ("尚未配置メッセージ宛先", "メッセージの宛先が未設定です"),
    ('includes("需要澄清")', 'includes("確認が必要です")'),
    ("等待モデル回复タイムアウト", "モデルの応答待ちがタイムアウトしました"),
    ("[bots+] 审批等待：Probe · 审批：memory-write · ref card-1", "[bots+] 承認待ち：Probe · 审批：memory-write · ref card-1"),
    ("[bots+] 审批等待：Probe · Allow tool: Bash · 5分钟内回复 批 perm-req-1 或 拒 perm-req-1", "[bots+] 承認待ち：Probe · Allow tool: Bash · 5分以内に 批 perm-req-1 または 拒 perm-req-1 と返信してください"),
    ('"回执编辑失败"', '"受領編集に失敗"'),
    ("已记录：承認 perm-req-1（bots+ 将在下一轮询执行）", "記録しました：承認 perm-req-1（bots+ が次のポーリングで実行します）"),
    ("已记录：承認 omp:permission:ns:42（bots+ 将在下一轮询执行）", "記録しました：承認 omp:permission:ns:42（bots+ が次のポーリングで実行します）"),
])

patch("tests/files.test.ts", [
    ("/无法解析/", "/パースできません/"),
])

patch("tests/registry.test.ts", [
    ("/已在其他客户端修改/", "/他のクライアントで変更/"),
])

patch("tests/channels/wecom-app.test.ts", [
    ("/缺少必填字段：企业 ID/", "/必須フィールドが未入力です/"),
])
patch("tests/channels/slack.test.ts", [
    ("/缺少必填字段/", "/必須フィールドが未入力です/"),
])
patch("tests/channels/matrix.test.ts", [
    ('includes("缺少必填字段")', 'includes("必須フィールドが未入力です")'),
])
