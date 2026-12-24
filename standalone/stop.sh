#!/bin/sh
set -eu

RUNDIR="${GE_RUNDIR:-/data/user/0/com.oc.inf/files/opt/gemini-enterprise-api}"
PIDFILE="$RUNDIR/server.pid"

if [ ! -f "$PIDFILE" ]; then
  echo "gemini-enterprise-api is not running (no pid file)"
  exit 0
fi

PID="$(cat "$PIDFILE" 2>/dev/null || true)"
case "$PID" in
  ""|*[!0-9]*)
    rm -f "$PIDFILE"
    echo "invalid pid file; removed"
    exit 0
    ;;
esac

if kill -0 "$PID" 2>/dev/null; then
  kill "$PID" 2>/dev/null || true
  i=0
  while kill -0 "$PID" 2>/dev/null && [ "$i" -lt 25 ]; do
    i=$((i + 1))
    sleep 0.2
  done
  if kill -0 "$PID" 2>/dev/null; then
    kill -9 "$PID" 2>/dev/null || true
  fi
  echo "gemini-enterprise-api stopped (pid ${PID})"
else
  echo "gemini-enterprise-api was not running (stale pid ${PID})"
fi
rm -f "$PIDFILE"
