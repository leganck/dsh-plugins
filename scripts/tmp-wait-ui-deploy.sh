#!/bin/sh
# 等 CI 重建部署，抓页面看新结构是否在
set -u
for i in $(seq 1 40); do
  st=$(docker inspect dsh-embed --format '{{.State.StartedAt}}' 2>/dev/null)
  old=2026-11-24T07:08:57.970538403Z
  code=$(curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:18000/health 2>/dev/null || echo 000)
  echo "  [$i] started=$st health=$code"
  if [ "$st" != "$old" ] && [ "$code" = "200" ]; then echo "  ✅ 新容器已就绪"; break; fi
  sleep 10
done
curl -s -c /tmp/ck -o /dev/null -d 'user=admin&password=admin' http://127.0.0.1:18000/admin/login
curl -s -b /tmp/ck http://127.0.0.1:18000/admin -o /tmp/a.html
python3 - <<'PY'
import io
s = io.open("/tmp/a.html", encoding="utf-8", errors="replace").read()
for kw in ("tabhead", "kpi-scopes", "scope-verdict", "grid2", "listfoot", "scope-end",
           "data-menu-toggle", "btn-goto-test", "kpi-mem-pending", "mem-verdict", "mem-end"):
    print(f"  {kw}: {'✅' if kw in s else '❌'}")
print("  colspan=7 次数:", s.count('colspan="7"'))
PY
rm -f /tmp/ck /tmp/a.html
