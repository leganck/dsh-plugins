# -*- coding: utf-8 -*-
"""检查 docs 内相对链接是否都能解析（防重整后留下死链）。"""
import io
import os
import re

ROOT = r"D:\Code\dsh-plugins-github"
DOCS = os.path.join(ROOT, "docs")
PAT = re.compile(r"\]\(([^)\s]+)\)")

bad = []
checked = 0
for dirpath, _dirs, files in os.walk(DOCS):
    for f in files:
        if not f.endswith(".md"):
            continue
        p = os.path.join(dirpath, f)
        s = io.open(p, encoding="utf-8", errors="replace").read()
        for m in PAT.finditer(s):
            link = m.group(1)
            if link.startswith(("http://", "https://", "#", "mailto:")):
                continue
            target = os.path.normpath(os.path.join(dirpath, link.split("#")[0]))
            checked += 1
            if not os.path.exists(target):
                bad.append((os.path.relpath(p, ROOT), link))

print(f"  检查了 {checked} 条相对链接")
if bad:
    print("  ❌ 死链:")
    for p, l in bad:
        print(f"    {p} → {l}")
else:
    print("  ✅ 无死链")
