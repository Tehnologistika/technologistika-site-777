#!/usr/bin/env bash
# Откат хранения заявок с Яндекса на локальную SQLite БЕЗ возврата Telegram.
# Порядок: остановить приём → выгрузка → смена кода/.env → повторная выгрузка
# (заявки, пришедшие после первой, с тем же номером, без дубля) → запуск.
# При ошибке после остановки службы она запускается снова, код не откатывается назад,
# если смена ещё не началась. Запуск:
#   sudo BACKUP_DIR=/var/backups/technologistika/pre-yandex-<метка> bash scripts/rollback-leads-to-local.sh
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

# Учётные данные хранилища берём заранее: после смены .env их там уже не будет.
export LEADS_API_URL="$(get LEADS_API_URL)" LEADS_ADMIN_TOKEN="$(get LEADS_ADMIN_TOKEN)" LEADS_DB_PATH="$DB"

stopped=0
# init — ещё не останавливали
# stopped_before_switch — служба стоит, код ещё рабочий (яндекс-хранение)
# switched — код уже локальный; при ошибке приём НЕ поднимаем, иначе дыра в данных
phase=init
on_exit() {
  if [[ "$phase" == "stopped_before_switch" ]]; then
    echo "Откат не завершён, возвращаю прежний приём" >&2
    if [[ "$stopped" == "1" ]]; then
      systemctl start "$SERVICE" || true
      stopped=0
    fi
    if [[ -n "${START_CMD:-}" ]]; then bash -c "$START_CMD" || true; fi
  elif [[ "$phase" == "switched" ]]; then
    echo "Вторая выгрузка или проверка не удалась. Приём ОСТАВЛЕН ВЫКЛЮЧЕННЫМ." >&2
    echo "На Яндексе могут быть заявки, которых ещё нет в SQLite. Не запускайте сайт, пока не повторите выгрузку:" >&2
    if [[ -n "${STATE:-}" && -f "${STATE}/env" ]]; then
      echo "  sudo ENV_FILE=$STATE/env LEADS_DB_PATH=$DB bash $HERE/resume-leads-pull.sh" >&2
      echo "  sudo systemctl start $SERVICE" >&2
    fi
  fi
}
trap on_exit EXIT

pull() {
  if [[ -z "$LEADS_API_URL" ]]; then
    echo "LEADS_API_URL не задан, забирать нечего"
    return 0
  fi
  runuser -p -u "$RUN_AS" -- node --experimental-sqlite "$HERE/leads-pull-from-remote.mjs" 2> >(grep -v -i warning >&2)
}

echo "[1/5] Останавливаю приём заявок"
if [[ "$RESTART" == "1" ]] && command -v systemctl >/dev/null && systemctl list-unit-files "$SERVICE.service" >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE"; then
  systemctl stop "$SERVICE"
  stopped=1
  phase=stopped_before_switch
  echo "Служба $SERVICE остановлена"
elif [[ -n "${STOP_CMD:-}" ]]; then
  bash -c "$STOP_CMD"
  phase=stopped_before_switch
  echo "Приём остановлен командой STOP_CMD"
else
  echo "Службу не останавливаю (RESTART=$RESTART). Повторная выгрузка подхватит заявки в окне гонки."
fi

echo "[2/5] Выгрузка с Яндекса в $DB"
pull

# Только для проверки гонки: после первой выгрузки можно подать заявку, затем создать этот файл.
if [[ -n "${PAUSE_AFTER_PULL:-}" ]]; then
  echo "Пауза после первой выгрузки, жду файл $PAUSE_AFTER_PULL"
  for _ in $(seq 1 120); do
    [[ -f "$PAUSE_AFTER_PULL" ]] && break
    sleep 1
  done
  [[ -f "$PAUSE_AFTER_PULL" ]] || { echo "Пауза истекла, файл не появился" >&2; exit 6; }
fi

echo "[3/5] Сохраняю текущую версию и возвращаю прежний код без Telegram"
STATE="$BK/yandex-version-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 "$STATE"
cp -a "$APP/dist/index.js" "$APP/dist/admin-cli.js" "$STATE/"
cp -a "$APP/.env" "$STATE/env"
chmod 600 "$STATE"/*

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

phase=switched
echo "[4/5] Повторная выгрузка (заявки, поступившие после первой)"
if [[ -n "${FAIL_SECOND_PULL:-}" ]]; then
  echo "Смоделирован сбой второй выгрузки (FAIL_SECOND_PULL)" >&2
  exit 7
fi
pull

echo "[5/5] Проверки"
if grep -q -E '^(TELEGRAM_|HTTPS_PROXY|NODE_USE_ENV_PROXY)' "$APP/.env"; then echo "В .env остались настройки Telegram/прокси" >&2; exit 1; fi
if grep -q 'api\.telegram\.org' "$APP/dist/index.js"; then echo "В коде остался адрес Telegram" >&2; exit 1; fi

phase=done
trap - EXIT
if [[ "$stopped" == "1" || "$RESTART" == "1" ]]; then
  if command -v systemctl >/dev/null && systemctl list-unit-files "$SERVICE.service" >/dev/null 2>&1; then
    systemctl start "$SERVICE"
    stopped=0
    sleep 3
    systemctl is-active "$SERVICE"
  fi
fi
if [[ -n "${START_CMD:-}" ]]; then
  bash -c "$START_CMD"
fi
md5sum "$APP/dist/index.js"
echo "Готово. Заявки читаются из SQLite. Прежняя (яндекс-)версия: $STATE"
