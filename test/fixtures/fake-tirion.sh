#!/bin/bash
# A fake `tirion` executable for tests: never the real CLI, never a real LLM.
# Behavior is controlled entirely by environment variables so each test can
# pick exactly what it wants without touching this script.
#
# worktree add/remove: always "succeeds" (prints a result JSON and exit 0),
# creating the worktree path's directory so code that reads it does not fail
# on a missing path.
#
# A headless --prompt run (detected by the first argument being "-C"):
# behavior is chosen by $FAKE_TIRION_PROMPT_MODE:
#   success           -> prints a result JSON, exit 0
#   failed             -> prints to stderr, exit 1
#   connection_lost    -> prints "connection lost", exit 75
#   interrupted        -> exit 130, no output
#   timed_out          -> exit 143, no output
#   quota              -> prints a usage-limit message to stderr, exit 1
set -e

if [ "$1" = "worktree" ]; then
  if [ "$2" = "add" ]; then
    slug="$3"
    if [ "$slug" = "force-worktree-add-failure" ]; then
      echo "fake-tirion: simulated worktree add failure" >&2
      exit 1
    fi
    branch=""
    prev=""
    for arg in "$@"; do
      if [ "$prev" = "--branch" ]; then
        branch="$arg"
      fi
      prev="$arg"
    done
    target_dir="${FAKE_TIRION_WORKTREE_ROOT:-/tmp}/$slug"
    mkdir -p "$target_dir"
    echo "{\"schema\":1,\"command\":\"worktree.add\",\"data\":{\"worktrees\":[{\"slug\":\"$slug\",\"branch\":\"$branch\",\"path\":\"$target_dir\"}]}}"
    exit 0
  fi
  if [ "$2" = "remove" ]; then
    echo "{\"schema\":1,\"command\":\"worktree.remove\",\"data\":[]}"
    exit 0
  fi
  if [ "$2" = "list" ]; then
    if [ -n "${FAKE_TIRION_WORKTREE_LIST_FAILURE:-}" ]; then
      echo "fake-tirion: simulated worktree list failure" >&2
      exit 1
    fi
    if [ -n "${FAKE_TIRION_WORKTREE_LIST_JSON:-}" ]; then
      echo "$FAKE_TIRION_WORKTREE_LIST_JSON"
    else
      echo '{"schema":1,"command":"worktree.list","data":{"worktrees":[]}}'
    fi
    exit 0
  fi
  echo "fake-tirion: unsupported worktree subcommand" >&2
  exit 2
fi

if [ "$1" = "-C" ]; then
  mode="${FAKE_TIRION_PROMPT_MODE:-success}"
  case "$mode" in
    success)
      echo '{"status":"succeeded","output":"done"}'
      exit 0
      ;;
    failed)
      echo "fake-tirion: the operation failed" >&2
      exit 1
      ;;
    connection_lost)
      echo "fake-tirion: connection lost after retrying" >&2
      exit 75
      ;;
    interrupted)
      exit 130
      ;;
    timed_out)
      exit 143
      ;;
    quota)
      echo "fake-tirion: usage limit reached for this account, try again later" >&2
      exit 1
      ;;
    *)
      echo "fake-tirion: unknown FAKE_TIRION_PROMPT_MODE $mode" >&2
      exit 2
      ;;
  esac
fi

echo "fake-tirion: unsupported invocation: $*" >&2
exit 2
