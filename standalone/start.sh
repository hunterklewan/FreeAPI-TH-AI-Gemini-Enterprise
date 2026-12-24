#!/bin/sh
set -eu

BASE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
RUNDIR="${GE_RUNDIR:-/data/user/0/com.oc.inf/files/opt/gemini-enterprise-api}"
LOGDIR="$RUNDIR/logs"
PIDFILE="$RUNDIR/server.pid"
ENVFILE="$BASE/.env"

if [ -f "$ENVFILE" ]; then
  set -a
  . "$ENVFILE"
  set +a
fi

PORT="${GE_PORT:-8095}"
LOG="${GE_LOG_FILE:-$LOGDIR/server.log}"
mkdir -p "$LOGDIR"

if curl --noproxy '*' -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "gemini-enterprise-api already running on port ${PORT}"
  exit 0
fi

if [ -f "$PIDFILE" ]; then
  PID="$(cat "$PIDFILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "gemini-enterprise-api PID ${PID} is alive; waiting for health..."
    for i in 1 2 3 4 5 6 7 8 9 10; do
      if curl --noproxy '*' -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
        echo "gemini-enterprise-api is up on port ${PORT} (pid ${PID})"
        exit 0
      fi
      sleep 0.3
    done
  fi
  rm -f "$PIDFILE"
fi

NODE_BIN="${NODE_BIN:-$(command -v node 2>/dev/null || true)}"
if [ -z "$NODE_BIN" ] && [ -x /data/user/0/com.oc.inf/files/usr/bin/node ]; then
  NODE_BIN=/data/user/0/com.oc.inf/files/usr/bin/node
fi
if [ -z "$NODE_BIN" ]; then
  echo "node not found in PATH" >&2
  exit 1
fi

cd "$BASE"
nohup setsid "$NODE_BIN" "$BASE/server.mjs" >>"$LOG" 2>&1 </dev/null &
PID=$!
echo "$PID" >"$PIDFILE"

i=0
while [ "$i" -lt 30 ]; do
  if curl --noproxy '*' -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    echo "gemini-enterprise-api started on http://127.0.0.1:${PORT}/v1 (pid ${PID}, log ${LOG})"
    exit 0
  fi
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  i=$((i + 1))
  sleep 0.2
done

echo "gemini-enterprise-api failed to start. Last log lines:" >&2
tail -n 20 "$LOG" >&2 || true
exit 1
