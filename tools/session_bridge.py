"""沿用 Studio 的协议进程。新会话的请求格式交给同一环境中的 Muse CLI。"""

import sys

sys.dont_write_bytecode = True
import muse_bridge
from muse_cli import cli

studio_invoke = muse_bridge._invoke


def invoke(gateway, method, params, info):
    if method in ("video.open", "video.pull"):
        from video_stream import video_call
        return video_call(gateway, method, params)
    if method == "quota.read":
        from quota_read import read_quota
        return read_quota(params)
    if method != "session.start":
        return studio_invoke(gateway, method, params, info)
    title = params["title"].removeprefix("Muse 群聊 · ")
    created = cli.start_session(gateway, title)
    session_id = created.get("session_id") or created.get("id")
    if not session_id:
        raise RuntimeError("创建会话后没有返回会话标识")
    return {"sessionId": session_id, "title": created.get("title")}


if __name__ == "__main__":
    muse_bridge._invoke = invoke
    raise SystemExit(muse_bridge.main())
