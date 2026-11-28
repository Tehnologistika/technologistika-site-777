#!/usr/bin/env bash
# Повторная выгрузка заявок с Яндекса в локальную SQLite после сбоя второй
# выгрузки при откате. Приём должен быть остановлен. Токены не печатаются.
#   sudo ENV_FILE=/var/backups/technologistika/pre-yandex-<метка>/yandex-version-<метка>/env \
#        LEADS_DB_PATH=/var/lib/technologistika-site/leads.sqlite \
#        bash scripts/resume-leads-pull.sh
# Затем: sudo systemctl start technologistika-site
set -euo pipefail
ENV_FILE=${ENV_FILE:?Укажите ENV_FILE со сохранённым .env (каталог yandex-version-.../env)}
DB=${LEADS_DB_PATH:-/var/lib/technologistika-site/leads.sqlite}
RUN_AS=${RUN_AS:-technologistika}
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ -f "$ENV_FILE" && -f "$DB" && -f "$HERE/leads-pull-from-remote.mjs" ]] || { echo "Нет ENV_FILE, базы или скрипта выгрузки" >&2; exit 1; }
get() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }
export LEADS_API_URL="$(get LEADS_API_URL)" LEADS_ADMIN_TOKEN="$(get LEADS_ADMIN_TOKEN)" LEADS_DB_PATH="$DB"
[[ -n "$LEADS_API_URL" && -n "$LEADS_ADMIN_TOKEN" ]] || { echo "В ENV_FILE нет адреса или токена хранилища" >&2; exit 2; }
runuser -p -u "$RUN_AS" -- node --experimental-sqlite "$HERE/leads-pull-from-remote.mjs" 2> >(grep -v -i warning >&2)
echo "Выгрузка завершена. Запустите службу сайта, когда будете готовы."
