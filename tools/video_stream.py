"""Read one MP4 through Studio's existing per-account gateway.

The bundled CLI's download_file buffers the whole file and cannot pass Range.
Reuse its request types, send lock and response queue. Only this adapter needs
to know how the pinned Studio bridge multiplexes streams.
"""
import base64
import threading
import time
import uuid

import muse_bridge
from muse_cli.gateway import GatewayError, SERVICE_IDS, ServiceFrame, media_path


class _Video:
    def __init__(self, gateway, params):
        self.token = params["transfer"]
        self.channel = gateway._open.__self__
        self.reader = muse_bridge._Exchange(self.channel)
        self.headers = None
        offset = params["offset"]
        if type(offset) is not int or offset < 0:
            raise ValueError("invalid offset")
        route = media_path(params["path"])
        # Register before sending, under the very same locks as _Channel.open.
        with self.channel.open_lock:
            self.sid = gateway.stream
            frame = ServiceFrame(stream_id=self.sid)
            request = frame.request
            request.verb, request.path, request.end_body = "GET", route, True
            request.headers.add(key="x-request-id", value=str(uuid.uuid4()))
            request.headers.add(key="range", value=f"bytes={offset}-")
            with self.channel.lock:
                if self.channel.closed.is_set():
                    raise ConnectionError("gateway closed")
                self.channel.waiters[self.sid] = self.reader.frames
            gateway.stream += 1
            try:
                gateway._send_envelope(SERVICE_IDS["daemon"], frame.SerializeToString())
            except Exception as exc:
                self.close()
                self.channel.stop(exc)
                raise

    def close(self):
        with self.channel.lock:
            self.channel.waiters.pop(self.sid, None)

    def pull(self):
        # Return regularly, even if no bytes arrive. The workbench can then
        # honor Pause and measure time since last data, not total elapsed time.
        output = {}
        data = bytearray()
        deadline = time.monotonic() + 1
        done = False
        while not done and len(data) < 256 * 1024:
            try:
                frame = self.reader._read_frame(deadline)
            except Exception as exc:
                # The shared reader passes its terminal exception to waiters.
                # A closed channel cannot deliver the rest of this response.
                if self.channel.closed.is_set():
                    raise ConnectionError("gateway closed during download") from exc
                if not isinstance(exc, TimeoutError):
                    raise
                if self.headers is None:
                    return {"awaitingHeaders": True, "end": False}
                break
            kind = frame.WhichOneof("kind")
            if kind == "reset":
                raise ConnectionError("media stream reset")
            if kind == "response" and self.headers is None:
                response = frame.response
                status = response.status
                if status in (401, 403, 429, 502, 503, 504):
                    raise GatewayError(status, "media request failed")
                if status not in (200, 206):
                    return {"status": status, "end": True}
                h = self.headers = {p.key.lower(): p.value for p in response.headers}
                output.update(status=status, length=h.get("content-length"),
                              range=h.get("content-range"), etag=h.get("etag"),
                              modified=h.get("last-modified"))
                data.extend(response.body)
                done = response.end_body
                deadline = time.monotonic() + 0.5
            elif kind == "body_chunk" and self.headers is not None:
                data.extend(frame.body_chunk.data)
                done = frame.body_chunk.end_body
            else:
                raise ConnectionError("unexpected media frame")
            if time.monotonic() >= deadline:
                break
        output.update(data=base64.b64encode(data).decode("ascii"), end=done)
        return output


def video_call(gateway, method, params):
    # Each pooled gateway belongs to one account. Do not store connections
    # or authorization data in a module-wide registry.
    lock = vars(gateway).setdefault("_video_lock", threading.Lock())
    with lock:
        current = getattr(gateway, "_video", None)
        if method == "video.open":
            if current:
                current.close()
                gateway._video = None
            current = gateway._video = _Video(gateway, params)
        if not current or current.token != params["transfer"]:
            raise ConnectionError("media stream lost")
        result = None
        try:
            result = current.pull()
            return result
        finally:
            if not result or result["end"]:
                current.close()
                gateway._video = None
