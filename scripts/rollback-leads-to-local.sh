#!/usr/bin/env bash
# Откат хранения заявок с Яндекса на локальную SQLite БЕЗ возврата Telegram.
# 1) забирает заявки с Яндекса в SQLite (при ошибке ничего не меняет);
# 2) возвращает прежний код сервера из снимка (в нём адрес api.telegram.org заменяется заглушкой);
# 3) собирает .env из текущего без TELEGRAM_*, прокси и LEADS_*.
# Запускает оператор: sudo BACKUP_DIR=/var/backups/technologistika/pre-yandex-<stamp> bash scripts/rollback-leads-to-local.sh
set -euo pipefail
APP=${APP_DIR:-/opt/technologistika-site}
BK=${BACKUP_DIR:?BACKUP_DIR (снимок с каталогом dist) обязателен}
DB=${LEADS_DB_PATH:-/var/lib/technologistika-site/leads.sqlite}
SERVICE=${SERVICE:-technologistika-site}
RESTART=${RESTART:-1}
RUN_AS=${RUN_AS:-technologistika}
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ -f "$BK/dist/index.js" && -f "$BK/dist/admin-cli.js" ]] || { echo "В снимке нет dist" >&2; exit 1; }
get() { grep -E "^$1=" "$APP/.env" | tail -1 | cut -d= -f2- || true; }

export LEADS_API_URL="$(get LEADS_API_URL)" LEADS_ADMIN_TOKEN="$(get LEADS_ADMIN_TOKEN)" LEADS_DB_PATH="$DB"
if [[ -n "$LEADS_API_URL" ]]; then
  echo "[1/4] Забираю заявки с Яндекса в $DB"
  runuser -p -u "$RUN_AS" -- node --experimental-sqlite "$HERE/leads-pull-from-remote.mjs" 2> >(grep -v -i warning >&2)
else
  echo "[1/4] LEADS_API_URL не задан, забирать нечего"
fi

echo "[2/4] Сохраняю текущую версию для возврата вперёд"
STATE="$BK/yandex-version-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 "$STATE"
cp -a "$APP/dist/index.js" "$APP/dist/admin-cli.js" "$STATE/"
cp -a "$APP/.env" "$STATE/env"
chmod 600 "$STATE"/*

echo "[3/4] Возвращаю прежний код без Telegram"
for f in index.js admin-cli.js; do
  sed 's#api\.telegram\.org#telegram.disabled.invalid#g' "$BK/dist/$f" > "$APP/dist/.$f.rb"
  chown root:"$RUN_AS" "$APP/dist/.$f.rb" 2>/dev/null || true
  chmod 640 "$APP/dist/.$f.rb"
  mv "$APP/dist/.$f.rb" "$APP/dist/$f"
done
grep -v -E '^(TELEGRAM_[A-Z_]*|HTTPS_PROXY|NODE_USE_ENV_PROXY|NO_PROXY|LEADS_API_URL|LEADS_INTAKE_TOKEN|LEADS_ADMIN_TOKEN)=' "$APP/.env" > "$APP/.env.rb"
chown root:"$RUN_AS" "$APP/.env.rb" 2>/dev/null || true
chmod 640 "$APP/.env.rb"
mv "$APP/.env.rb" "$APP/.env"

echo "[4/4] Проверки"
if grep -q -E '^(TELEGRAM_|HTTPS_PROXY|NODE_USE_ENV_PROXY)' "$APP/.env"; then echo "В .env остались настройки Telegram/прокси" >&2; exit 1; fi
if grep -q 'api\.telegram\.org' "$APP/dist/index.js"; then echo "В коде остался адрес Telegram" >&2; exit 1; fi
if [[ "$RESTART" == "1" ]]; then
  systemctl restart "$SERVICE"; sleep 3; systemctl is-active "$SERVICE"
fi
md5sum "$APP/dist/index.js"
echo "Готово. Заявки читаются из SQLite. Прежняя (яндекс-)версия: $STATE"
