#!/bin/sh
# Installs or updates the Dioba Sync prototype on this server. Run as root from the repo:
#   sh /opt/dioba-site/app/install-app.sh
# Safe to run again after every update: it copies the new code; the database and secret key stay.
set -eu

if [ "$(id -u)" -ne 0 ]; then echo "Run it as root." >&2; exit 1; fi
HERE=$(cd "$(dirname "$0")" && pwd)

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install Node.js 22 LTS or newer (https://nodejs.org/en/download), then run this again." >&2
  exit 1
fi
node -e '
const [a, b] = process.versions.node.split(".").map(Number);
if (a < 22 || (a === 22 && b < 13)) { console.error("Node.js " + process.version + " is too old: Dioba Sync needs 22.13 or newer (Node 22 LTS or 24 LTS)."); process.exit(1); }
require("node:sqlite");
console.log("Node.js " + process.version + " with built-in SQLite: OK");
'

if ! id dioba-app >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin dioba-app
  echo "Created system user dioba-app"
fi

install -d -m 755 /opt/dioba-app /opt/dioba-app/lib
install -m 644 "$HERE/cli.js" /opt/dioba-app/cli.js
install -m 644 "$HERE/backup.js" /opt/dioba-app/backup.js
install -m 644 "$HERE/server.js" /opt/dioba-app/server.js
install -m 644 "$HERE/alert.js" /opt/dioba-app/alert.js
install -m 644 "$HERE"/lib/*.js /opt/dioba-app/lib/
# The same calculation engine as the free calculator on dioba.app, unchanged
install -m 644 "$HERE/../calculator/engine.js" /opt/dioba-app/lib/engine.js
install -m 644 "$HERE/../calculator/csv.js" /opt/dioba-app/lib/csv.js
install -m 644 "$HERE/package.json" /opt/dioba-app/package.json
install -d -o dioba-app -g dioba-app -m 750 /var/lib/dioba-app
install -d -o root -g dioba-app -m 750 /etc/dioba-app

# The key that encrypts studios' Steam keys. Created once; never overwritten.
if [ ! -f /etc/dioba-app/secret.key ]; then
  umask 077
  node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex") + "\n")' > /etc/dioba-app/secret.key
  echo "Created /etc/dioba-app/secret.key. Back it up somewhere safe: without it, saved Steam keys can't be read."
fi
chown root:dioba-app /etc/dioba-app/secret.key
chmod 640 /etc/dioba-app/secret.key

# The token that lets the admin page (dioba.app/admin) manage Dioba Sync accounts through 127.0.0.1. Created once.
if [ ! -f /etc/dioba-app/bridge.token ]; then
  umask 077
  node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))' > /etc/dioba-app/bridge.token
fi
chown root:dioba-app /etc/dioba-app/bridge.token
chmod 640 /etc/dioba-app/bridge.token
if id dioba-api >/dev/null 2>&1; then   # the admin page's copy
  install -d -o root -g dioba-api -m 750 /etc/dioba-api
  install -o root -g dioba-api -m 640 /etc/dioba-app/bridge.token /etc/dioba-api/bridge.token
fi

# Settings for the web app: the Resend key goes here. Created once with placeholders; never overwritten.
if [ ! -f /etc/dioba-app/app.env ]; then
  cat > /etc/dioba-app/app.env <<'ENV'
# Dioba Sync web app settings. After editing: systemctl restart dioba-studio
RESEND_API_KEY=
MAIL_FROM=Dioba <login@dioba.app>
SERVER_IP=38.242.241.27
# Paid plans with Paddle (see app/README.md, "Paid plans"). Empty = plans are off.
PADDLE_ENV=sandbox
PADDLE_API_KEY=
PADDLE_CLIENT_TOKEN=
PADDLE_WEBHOOK_SECRET=
PADDLE_DISCOUNT_FOUNDING=
PADDLE_PRICE_INDIE_MONTHLY=
PADDLE_PRICE_INDIE_YEARLY=
PADDLE_PRICE_STUDIO_MONTHLY=
PADDLE_PRICE_STUDIO_YEARLY=
PADDLE_PRICE_PUBLISHER_MONTHLY=
PADDLE_PRICE_PUBLISHER_YEARLY=
PADDLE_PRICE_EXTRA_GAME_MONTHLY=
PADDLE_PRICE_EXTRA_GAME_YEARLY=
PADDLE_PRICE_EXTRA_LOGIN_MONTHLY=
PADDLE_PRICE_EXTRA_LOGIN_YEARLY=
BILLING_REQUIRED=0
ENV
  echo "Created /etc/dioba-app/app.env: add your Resend API key there."
fi
chown root:dioba-app /etc/dioba-app/app.env
chmod 640 /etc/dioba-app/app.env

# Backups: the key that encrypts them (created once; never overwritten) and the settings for off-server storage
install -d -o root -g root -m 700 /var/backups/dioba
if [ ! -f /etc/dioba-app/backup.key ]; then
  umask 077
  node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex") + "\n")' > /etc/dioba-app/backup.key
  echo "Created /etc/dioba-app/backup.key. Copy it somewhere safe away from this server (a password manager): without it, backups can't be read."
fi
chown root:root /etc/dioba-app/backup.key
chmod 600 /etc/dioba-app/backup.key
if [ ! -f /etc/dioba-app/backup.env ]; then
  cat > /etc/dioba-app/backup.env <<'ENV'
# Dioba backups. Off-server storage: any S3-compatible bucket (Contabo Object Storage, Backblaze B2, Cloudflare R2, AWS S3).
# After editing, test with: dioba-backup run
S3_ENDPOINT=
S3_REGION=us-east-1
S3_BUCKET=
S3_ACCESS_KEY=
S3_SECRET_KEY=
S3_PREFIX=dioba/
BACKUP_KEEP_DAYS=30
BACKUP_KEY_FILE=/etc/dioba-app/backup.key
BACKUP_DIR=/var/backups/dioba
DIOBA_APP_DB=/var/lib/dioba-app/dioba-app.db
DIOBA_API_DB=/var/lib/dioba-api/dioba.db
DIOBA_APP_SECRET_FILE=/etc/dioba-app/secret.key
ENV
  echo "Created /etc/dioba-app/backup.env: add your storage bucket there."
fi
chown root:root /etc/dioba-app/backup.env
chmod 600 /etc/dioba-app/backup.env
cat > /usr/local/bin/dioba-backup <<'SH'
#!/bin/sh
set -a; . /etc/dioba-app/backup.env; set +a
exec node --disable-warning=ExperimentalWarning /opt/dioba-app/backup.js "$@"
SH
chmod 700 /usr/local/bin/dioba-backup

# A command for root: runs the tool as the dioba-app user with the right paths
cat > /usr/local/bin/dioba-app <<'SH'
#!/bin/sh
exec runuser -u dioba-app -- env DIOBA_APP_DB=/var/lib/dioba-app/dioba-app.db DIOBA_APP_SECRET_FILE=/etc/dioba-app/secret.key \
  node --disable-warning=ExperimentalWarning /opt/dioba-app/cli.js "$@"
SH
chmod 755 /usr/local/bin/dioba-app

install -m 644 "$HERE/dioba-sync.service" /etc/systemd/system/dioba-sync.service
install -m 644 "$HERE/dioba-sync.timer" /etc/systemd/system/dioba-sync.timer
install -m 644 "$HERE/dioba-studio.service" /etc/systemd/system/dioba-studio.service
install -m 644 "$HERE/dioba-backup.service" /etc/systemd/system/dioba-backup.service
install -m 644 "$HERE/dioba-backup.timer" /etc/systemd/system/dioba-backup.timer
# Alerts by email: a failed service (dioba-alert@), and a daily certificate and disk check (dioba-check)
install -m 644 "$HERE/systemd/dioba-alert@.service" /etc/systemd/system/dioba-alert@.service
install -m 644 "$HERE/systemd/dioba-check.service" /etc/systemd/system/dioba-check.service
install -m 644 "$HERE/systemd/dioba-check.timer" /etc/systemd/system/dioba-check.timer
# Extra sandboxing (and OnFailure alerts) as drop-ins: undo one by deleting its hardening.conf
for u in dioba-studio dioba-sync; do
  install -d -m 755 /etc/systemd/system/$u.service.d
  install -m 644 "$HERE/systemd/hardening.conf" /etc/systemd/system/$u.service.d/hardening.conf
done
install -d -m 755 /etc/systemd/system/dioba-backup.service.d
install -m 644 "$HERE/systemd/hardening-backup.conf" /etc/systemd/system/dioba-backup.service.d/hardening.conf
systemctl daemon-reload
systemctl enable --now dioba-sync.timer >/dev/null 2>&1
systemctl enable --now dioba-backup.timer >/dev/null 2>&1
systemctl enable --now dioba-check.timer >/dev/null 2>&1
systemctl enable dioba-studio >/dev/null 2>&1

dioba-app init >/dev/null
systemctl restart dioba-studio
sleep 1
echo "Installed. Daily sync timer: $(systemctl is-active dioba-sync.timer). Nightly backup timer: $(systemctl is-active dioba-backup.timer). Daily check timer: $(systemctl is-active dioba-check.timer). Web app: $(systemctl is-active dioba-studio)"
for u in dioba-studio dioba-sync dioba-backup; do echo "Sandbox $u: $(systemd-analyze security $u --no-pager 2>/dev/null | tail -1 | sed 's/.*: //')"; done
if curl -fsS http://127.0.0.1:8790/studio/health >/dev/null 2>&1; then echo "The web app answers on 127.0.0.1:8790"; else echo "The web app did not answer. See: journalctl -u dioba-studio -n 50" >&2; fi
cat <<'TXT'

Try it:
  dioba-app add-studio "Studio name" lead@studio.example
  dioba-app set-key 1          (paste the Financial Web API key; it's checked with Steam, then saved encrypted)
  dioba-app sync 1
  dioba-app report 1
  dioba-app studios
Daily runs: systemctl list-timers dioba-sync.timer   Logs: journalctl -u dioba-sync -n 50
TXT
