#!/bin/sh
# Installs dioba.app's nginx files from this folder. Run as root: sh /opt/dioba-site/server/install-nginx.sh
# Backs up every file it replaces (<file>.bak-<date-time>), tests the result with nginx -t, and only then reloads.
# If the test fails, it puts the backups back and changes nothing. Undo later: sh install-nginx.sh --rollback <stamp>
set -eu
if [ "$(id -u)" -ne 0 ]; then echo "Run it as root." >&2; exit 1; fi
HERE=$(cd "$(dirname "$0")" && pwd)

# source in this folder -> destination on the server
FILES="dioba-http.nginx.conf:/etc/nginx/conf.d/dioba-http.conf
dioba-headers-app.nginx.conf:/etc/nginx/snippets/dioba-headers-app.conf
dioba-headers.nginx.conf:/etc/nginx/snippets/dioba-headers.conf
dioba-api.nginx.conf:/etc/nginx/snippets/dioba-api.conf
dioba.app.nginx.conf:/etc/nginx/sites-available/dioba.app
default-catchall.nginx.conf:/etc/nginx/sites-available/default"

restore() {   # $1 = stamp: put back each backup; delete files that didn't exist before
  for pair in $FILES /etc/nginx/nginx.conf; do
    dest=${pair#*:}
    if [ -f "$dest.bak-$1" ]; then cp -a "$dest.bak-$1" "$dest"; elif [ -f "$dest.new-$1" ]; then rm -f "$dest"; fi
    rm -f "$dest.new-$1"
  done
}

if [ "${1:-}" = "--rollback" ]; then
  [ -n "${2:-}" ] || { echo "Usage: sh install-nginx.sh --rollback <stamp> (the stamp is printed when installing)" >&2; exit 1; }
  restore "$2"; nginx -t && systemctl reload nginx && echo "Rolled back to the files from before $2."; exit 0
fi

STAMP=$(date +%Y%m%d-%H%M%S)
for pair in $FILES; do
  src=$HERE/${pair%%:*}; dest=${pair#*:}
  [ -f "$src" ] || { echo "Missing $src" >&2; exit 1; }
  if [ -f "$dest" ]; then cp -a "$dest" "$dest.bak-$STAMP"; else : > "$dest.new-$STAMP"; fi
  install -m 644 "$src" "$dest"
done
ln -sf /etc/nginx/sites-available/dioba.app /etc/nginx/sites-enabled/dioba.app
ln -sf /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default
# TLS 1.0 and 1.1 off everywhere (the sites already use Certbot's 1.2/1.3 settings)
cp -a /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak-$STAMP
sed -i -E 's/^(\s*ssl_protocols )TLSv1 TLSv1\.1 (TLSv1\.2 TLSv1\.3;)/\1\2/' /etc/nginx/nginx.conf

if nginx -t 2>/tmp/nginx-test-$STAMP.txt; then
  systemctl reload nginx   # (the empty .new-<stamp> markers stay, so a rollback knows which files were new)
  echo "nginx files installed and nginx reloaded. Backups end in .bak-$STAMP"
  echo "Undo: sh $HERE/install-nginx.sh --rollback $STAMP"
else
  cat /tmp/nginx-test-$STAMP.txt >&2
  restore "$STAMP"; echo "nginx -t FAILED: the old files are back and nginx was not reloaded." >&2; exit 1
fi
rm -f /tmp/nginx-test-$STAMP.txt
