"""Keep request admission responsive while a single background lane scans and syncs."""

import json
import os
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor

import arr_inventory
import arr_settings
import arr_sync
import ui_search_requests
from plugin_runtime import plugin_enabled


def advance_inventory(ready, cache):
    options = arr_inventory.inventory_options()
    if not ready():
        return
    arr_inventory.run_inventory(
        ongoing=options[0],
        backfill=options[1],
        continuing=True,
        cache=cache,
        authorized=lambda: ready() and options == arr_inventory.inventory_options(),
    )


def report(error):
    print(json.dumps({"error": str(error)}), flush=True)


def complete(job):
    try:
        result = job.result()
        if result:
            print(json.dumps(result), flush=True)
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as error:
        report(error)


def serve(state_dir, interval, full_pass, read_receipt, verified):
    """No concurrent edits to bindings or inventory. Never queue a backlog of scans."""

    def ready():
        return plugin_enabled("arr") and verified()

    editor = bool(os.environ.get("HEARALONG_ARR_SETTINGS_DIR"))
    next_full = next_sync = 0
    current = None
    cache = {}
    active = False
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="arr-catalog") as lane:
        while True:
            if current and current.done():
                complete(current)
                current = None
            enabled = plugin_enabled("arr")
            if enabled != active:
                # Report the actual policy transition once, not a stale startup
                # message or a new maintenance job just to report a pause.
                active = enabled
                print(json.dumps({"disabled": int(not enabled)}), flush=True)
                if not enabled:
                    cache = {}
            if not enabled:
                next_full = next_sync = 0
            else:
                if editor and current is None:
                    try:
                        if arr_settings.process_settings(state_dir):
                            arr_inventory.publish_connections(state_dir)
                            next_full = 0
                    except (OSError, RuntimeError, ValueError, sqlite3.Error) as error:
                        report(error)
                if ready():
                    try:
                        ui_search_requests.tick(read_receipt)
                    except (OSError, RuntimeError, ValueError, sqlite3.Error) as error:
                        report(error)
                now = time.monotonic()
                if current is None and plugin_enabled("arr"):
                    if now >= next_full:
                        next_full, next_sync = now + interval, now + 60
                        current = lane.submit(full_pass)
                    elif ready():
                        if now >= next_sync and arr_sync.enabled():
                            next_sync = now + 60
                            current = lane.submit(arr_sync.run_sync, state_dir)
                        else:
                            current = lane.submit(advance_inventory, ready, cache)
            time.sleep(5)
