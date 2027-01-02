"""Write the Bridge's own lines to the App log without holding up a run."""

from __future__ import annotations

import queue
import threading

# Lines wait here for one writer thread, so a slow or broken log pipe can never
# block or fail run cleanup. A full queue drops the line.
_LINES: queue.Queue[str] = queue.Queue(maxsize=64)
_writer_lock = threading.Lock()
_writer: threading.Thread | None = None


def queue_line(line: str) -> None:
    """Queue one line. Callers must already have removed private content."""

    global _writer
    try:
        _LINES.put_nowait(line)
    except queue.Full:
        return
    with _writer_lock:
        # A writer that has stopped is replaced, so lines never queue up unread.
        if _writer is None or not _writer.is_alive():
            _writer = threading.Thread(target=_write_lines, name="app-log", daemon=True)
            _writer.start()


def _write_lines() -> None:
    while True:
        line = _LINES.get()
        try:
            print(line, flush=True)
        except Exception:  # noqa: BLE001 - a broken log pipe must not stop the writer
            pass
        finally:
            _LINES.task_done()
