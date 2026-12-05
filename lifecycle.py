"""Track live page connections, with a grace period for reloads and reconnects."""
import threading
import time
import uuid


class PageLifecycle:
    def __init__(self, close_grace=10, startup_grace=60, clock=time.monotonic):
        self.clock = clock
        self.close_grace = close_grace
        self.lock = threading.Lock()
        self.connections = {}
        self.deadline = clock() + startup_grace
        self.quit_requested = False
        self.stopping = False

    def open(self, page_id):
        with self.lock:
            if self.quit_requested or self.stopping:
                return None
            connection_id = uuid.uuid4().hex
            self.connections[connection_id] = page_id
            self.deadline = None
            return connection_id

    def close(self, connection_id):
        with self.lock:
            existed = self.connections.pop(connection_id, None) is not None
            if existed and not self.connections:
                self.deadline = self.clock() + self.close_grace

    def close_page(self, page_id):
        with self.lock:
            matches = [key for key, value in self.connections.items() if value == page_id]
            for key in matches:
                del self.connections[key]
            if matches and not self.connections:
                self.deadline = self.clock() + self.close_grace

    def keep_launch_alive(self):
        with self.lock:
            if self.quit_requested or self.stopping:
                return False
            if not self.connections:
                self.deadline = max(self.deadline or 0, self.clock() + 30)
            return True

    def request_quit(self):
        with self.lock:
            self.quit_requested = True

    def connection_alive(self, connection_id):
        with self.lock:
            return connection_id in self.connections and not self.quit_requested and not self.stopping

    def begin_shutdown(self, busy=False):
        with self.lock:
            due = not self.connections and self.deadline is not None and self.clock() >= self.deadline
            if self.stopping or busy or not (self.quit_requested or due):
                return False
            self.stopping = True
            return True

    def snapshot(self):
        with self.lock:
            return {"pages": len(set(self.connections.values())), "stopping": self.stopping or self.quit_requested}
