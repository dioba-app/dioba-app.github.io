#!/bin/sh
# Installs or updates the dioba.app API on this server. Run from the repo: sudo sh server/install.sh
# Safe to run again after every update: it copies the new code and restarts the service. The database is kept.
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run it with sudo: sudo sh server/install.sh" >&2
  exit 1
fi

HERE=$(cd "$(dirname "$0")" && pwd)

python3 - <<'PY'
import sqlite3, sys
if sys.version_info < (3, 7):
    sys.exit('Python 3.7 or newer is needed (found %s)' % sys.version.split()[0])
if sqlite3.sqlite_version_info < (3, 24, 0):
    sys.exit('SQLite 3.24 or newer is needed (found %s)' % sqlite3.sqlite_version)
print('Python %s, SQLite %s: OK' % (sys.version.split()[0], sqlite3.sqlite_version))
PY

if ! id dioba-api >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin dioba-api
  echo "Created system user dioba-api"
fi

# The admin page manages Dioba Sync accounts with the token app/install-app.sh made
if [ -f /etc/dioba-app/bridge.token ]; then
  install -d -o root -g dioba-api -m 750 /etc/dioba-api
  install -o root -g dioba-api -m 640 /etc/dioba-app/bridge.token /etc/dioba-api/bridge.token
fi

install -d -m 755 /opt/dioba-api
install -m 644 "$HERE/dioba_api.py" /opt/dioba-api/dioba_api.py
install -m 644 "$HERE/dioba-api.service" /etc/systemd/system/dioba-api.service
install -d -o dioba-api -g dioba-api -m 750 /var/lib/dioba-api
# The database holds sign-ups and the admin password hash: only the API may read it
for f in /var/lib/dioba-api/dioba.db /var/lib/dioba-api/dioba.db-wal /var/lib/dioba-api/dioba.db-shm; do [ -f "$f" ] && chmod 600 "$f"; done
# Extra sandboxing (and an email alert if it fails) as a drop-in. Undo: rm the file, daemon-reload, restart
install -d -m 755 /etc/systemd/system/dioba-api.service.d
install -m 644 "$HERE/dioba-api-hardening.conf" /etc/systemd/system/dioba-api.service.d/hardening.conf

systemctl daemon-reload
systemctl enable dioba-api >/dev/null 2>&1
systemctl restart dioba-api
sleep 1

if curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1; then
  echo "The API is running on 127.0.0.1:8787. Sandbox: $(systemd-analyze security dioba-api --no-pager 2>/dev/null | tail -1 | sed 's/.*: //')"
else
  echo "The API did not answer. See: sudo journalctl -u dioba-api -n 50" >&2
  exit 1
fi

cat <<'TXT'

Next, if you haven't yet:
  1. Add the lines from server/dioba-api.nginx.conf to dioba.app's nginx server block, then:
       sudo nginx -t && sudo systemctl reload nginx
  2. Set the admin password:
       sudo -u dioba-api python3 /opt/dioba-api/dioba_api.py set-password --db /var/lib/dioba-api/dioba.db
  3. Open https://dioba.app/admin and sign in as "admin".
TXT
