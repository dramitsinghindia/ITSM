#!/bin/sh
# Builds the Alertmanager config from ALERT_* environment variables, then starts it.
# Alertmanager does not read environment variables itself. Without ALERT_EMAIL_TO and
# ALERT_SMTP_HOST it still runs and shows alerts in its UI, but sends nothing.
set -eu
umask 077
CONFIG=/tmp/alertmanager.yml

# YAML single-quoted string: only ' needs escaping.
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }

{
  cat <<YAML
route:
  receiver: default
  # One email per alert name, however many series it covers.
  group_by: [alertname]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 6h
  routes:
    - matchers: ['severity="critical"']
      receiver: default
      repeat_interval: 1h
inhibit_rules:
  # With the backend down, the other ITSM alerts add nothing.
  - source_matchers: ['alertname="ITSMBackendDown"']
    target_matchers: ['alertname!="ITSMBackendDown"', 'alertname=~"ITSM.*"']
receivers:
  - name: default
YAML
  if [ -n "${ALERT_EMAIL_TO:-}" ] && [ -n "${ALERT_SMTP_HOST:-}" ]; then
    cat <<YAML
    email_configs:
      - to: $(q "$ALERT_EMAIL_TO")
        from: $(q "${ALERT_EMAIL_FROM:-${ALERT_SMTP_USER:-itsm-alerts@localhost}}")
        smarthost: $(q "$ALERT_SMTP_HOST:${ALERT_SMTP_PORT:-587}")
        require_tls: ${ALERT_SMTP_REQUIRE_TLS:-true}
        send_resolved: true
        headers:
          Subject: '[ITSM {{ if eq .Status "resolved" }}RESOLVED{{ else }}{{ .CommonLabels.severity | toUpper }}{{ end }}] {{ .CommonAnnotations.summary }}'
        text: '{{ range .Alerts }}{{ if eq .Status "resolved" }}RESOLVED{{ else }}FIRING{{ end }}: {{ .Annotations.summary }}{{ "\n" }}{{ .Annotations.description }}{{ "\n" }}Since: {{ .StartsAt }}{{ "\n\n" }}{{ end }}Alerts: {{ .ExternalURL }}'
YAML
    if [ -n "${ALERT_SMTP_USER:-}" ]; then
      printf '%s' "${ALERT_SMTP_PASS:-}" > /tmp/smtp_password
      printf '        auth_username: %s\n        auth_password_file: /tmp/smtp_password\n' "$(q "$ALERT_SMTP_USER")"
    fi
    echo "Alert emails: on, via $ALERT_SMTP_HOST:${ALERT_SMTP_PORT:-587}" >&2
  else
    echo "Alert emails: OFF. Set ALERT_EMAIL_TO and ALERT_SMTP_HOST in .env to turn them on." >&2
  fi
} > "$CONFIG"

amtool check-config "$CONFIG" >&2
exec /bin/alertmanager --config.file="$CONFIG" --storage.path=/alertmanager --web.external-url="${ALERTMANAGER_URL:-http://localhost:9094}"
