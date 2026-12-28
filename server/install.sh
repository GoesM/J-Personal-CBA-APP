#!/bin/bash
# Run from reviewed source on a Debian/Ubuntu host with a working HTTPS vhost.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
test "$(id -u)" = 0 || { echo "Run as root" >&2; exit 1; }
test "$#" = 1 && test -f "$1" || { echo "Pass the absolute nginx TLS vhost path" >&2; exit 1; }
vhost=$(realpath "$1")
[[ "$vhost" = /etc/nginx/* ]] || exit 1
for tool in /usr/bin/gunicorn /usr/bin/python3 nginx curl runuser systemctl; do
  command -v "$tool" > /dev/null
done
getent group www-data > /dev/null
nginx -t
include='    include /etc/nginx/snippets/jcba.conf;'
if ! grep -Fqx "$include" "$vhost"; then
  if test "$(grep -Ec '^\s*server\s*\{' "$vhost")" != 1 ||
     ! grep -Eq '^\s*listen .*ssl' "$vhost" || grep -Eq '/cba/|jcba\.conf' "$vhost"; then
    echo "Review the TLS block and include this line exactly: $include" >&2
    exit 1
  fi
fi
db=/var/lib/jcba/ledger.sqlite3
if test -e /etc/jcba/initialized && ! test -s "$db"; then
  echo "Existing ledger database is missing. Restore it before updating." >&2
  exit 1
fi
/usr/bin/python3 -B -m unittest -q test_api
if ! id jcba >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/jcba --shell /usr/sbin/nologin jcba
elif test "$(getent passwd jcba | cut -d: -f6)" != /var/lib/jcba; then
  echo "Refusing to reuse an unrelated system account" >&2
  exit 1
fi
install -d -m 0700 -o jcba -g jcba /var/lib/jcba /var/lib/jcba/backups
install -d -m 0755 /opt/jcba
test -d /etc/nginx/snippets || install -d -m 0755 /etc/nginx/snippets
install -d -m 0700 /etc/jcba
stamp=$(date -u +%Y%m%dT%H%M%S%NZ)
saved=/etc/jcba/before-$stamp
mkdir -m 0700 "$saved"
snippet=/etc/nginx/snippets/jcba.conf
limit=/etc/nginx/conf.d/jcba-limit.conf
units=/etc/systemd/system
files=("$vhost" "$snippet" "$limit" "$units/jcba.service" "$units/jcba-backup.service"
       "$units/jcba-backup.timer" /opt/jcba/app.py /opt/jcba/manage.py)
for file in "${files[@]}"; do
  if test -f "$file"; then cp -a --parents "$file" "$saved/"; fi
done
if test -f "$db"; then
  runuser -u jcba -- /usr/bin/python3 -B /opt/jcba/manage.py backup "/var/lib/jcba/backups/install-$stamp.sqlite3"
fi
rollback() {
  trap - ERR
  set +e
  if ! test -f "$saved$units/jcba-backup.timer"; then
    systemctl disable --now jcba-backup.timer
  fi
  if ! test -f "$saved$units/jcba.service"; then
    systemctl disable --now jcba.service
  fi
  for file in "${files[@]}"; do
    if test -f "$saved$file"; then cp -a "$saved$file" "$file"
    elif test "$file" != "$vhost"; then rm -f -- "$file"; fi
  done
  systemctl daemon-reload
  if test -f "$units/jcba.service"; then systemctl restart jcba.service; fi
  if test -f "$units/jcba-backup.timer"; then systemctl restart jcba-backup.timer; fi
  nginx -t && systemctl reload nginx
  echo "Installation failed. Check the configuration backup at $saved." >&2
  exit 1
}
trap rollback ERR
install -m 0644 app.py manage.py /opt/jcba/
install -m 0644 jcba.service jcba-backup.service jcba-backup.timer "$units/"
install -m 0644 jcba.conf "$snippet"
install -m 0644 jcba-limit.conf "$limit"
if ! grep -Fqx "$include" "$vhost"; then
  sed -i "/^\s*server\s*{/a\\$include" "$vhost"
fi
nginx -t
runuser -u jcba -- /usr/bin/python3 -B /opt/jcba/manage.py init
systemctl daemon-reload
systemctl restart jcba.service
curl --silent --show-error --fail --retry 6 --retry-delay 1 --retry-all-errors \
  --unix-socket /run/jcba/api.sock http://localhost/health
systemctl start jcba-backup.service
systemctl restart jcba-backup.timer
systemctl enable jcba.service jcba-backup.timer
systemctl reload nginx
touch /etc/jcba/initialized
echo
echo "Installed. Verify /cba/health and unauthorized access over HTTPS. Previous configuration: $saved"
