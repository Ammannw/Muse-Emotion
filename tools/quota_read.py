"""只读 Muse 官方设置页的订阅用量。与 Studio 的桥共用代理和网络会话。"""

from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
import json
import math
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from time import monotonic, time
from urllib.parse import urljoin, urlsplit


_HOME = "https://muse.ai/"
_REFERENCE = re.compile(
    r"""createServerReference\)?\(\s*["']([0-9a-f]+)["'][^();]*?["']fetchSubscriptionAction["']\s*\)"""
)
_ASSET = re.compile(r"""["']((?:https://muse\.ai)?/_next/static/[^"'\\\s<>]+\.js(?:\?[^"'\s<>]*)?|static/(?:immutable/)?chunks/[^"'\\\s<>]+\.js)["']""")
_PUBLIC_SCRIPT = re.compile(r"/_next/static/(?:immutable/)?chunks/[a-zA-Z0-9.~_-]+\.js")
# 仅作首选顺序。每次新进程仍需当前官网首页列出该同源分包，并核对具名操作。
_BUNDLED_SCRIPT = "/_next/static/immutable/chunks/05yu1vbvo-lds.js"
_action_id = None


def _number(value):
    if type(value) in (float, int) and math.isfinite(value) and value >= 0:
        return value
    return None


def parse_subscription(text):
    """读取 Server Action 的 JSON 数据行。只允许必要的额度字段离开桥接进程。"""
    for row in text.splitlines():
        body = re.sub(r"^[0-9a-f]+:", "", row.strip())
        if not body.startswith("{"):
            continue
        try:
            envelope = json.loads(body)
        except json.JSONDecodeError:
            continue  # 其他网页片段可能含有非 JSON 的组件指令
        item = envelope.get("result", envelope)
        if not isinstance(item, dict) or not isinstance(item.get("subscription"), dict):
            continue
        if item.get("success") is False or envelope.get("success") is False:
            raise ValueError("订阅查询未成功")
        sub = item["subscription"]
        usage = sub.get("usage") or {}
        tier = sub.get("tier") or {}
        plan = sub.get("subscriptionType") or sub.get("subscription_type")
        paid = tier.get("isPaid", tier.get("is_paid"))
        if not plan and isinstance(paid, bool):
            plan = "PAID" if paid else "FREE"
        if not isinstance(plan, str) or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]*", plan):
            plan = None
        unlimited = usage.get("state") == "UNLIMITED"
        depleted = usage.get("quotaStatus", usage.get("quota_status")) == "DEPLETED"
        used = _number(usage.get("percentUsed", usage.get("percent_used")))
        label = sub.get("topupRowValueLabel") or sub.get("topup_row_value_label")
        return {
            "planType": plan,
            "usedPercent": None if unlimited else 100 if depleted else used,
            "unlimited": unlimited,
            "resetAt": _number(usage.get("resetsAt", usage.get("resets_at"))),
            "extraBalance": _number(sub.get("topupBalance", sub.get("topup_balance"))),
            "extraTotal": _number(sub.get("topupTotal", sub.get("topup_total"))),
            "extraLabel": label.strip() if isinstance(label, str) and label.strip() else None,
        }
    raise ValueError("未返回订阅用量")


def _assets(source):
    for path in _ASSET.findall(source):
        url = urljoin(_HOME + "_next/", path)
        ref = urlsplit(url)
        if (ref.scheme == "https" and ref.netloc == "muse.ai" and
                ref.path.startswith("/_next/static/") and ref.path.endswith(".js")):
            yield url


def _save_reference(cache, reference):
    if cache is None:
        return
    # 仅存公开脚本路径。不可通过编辑缓存改写目标域名或指定任意账户操作。
    with NamedTemporaryFile(mode="w", dir=cache.parent, delete=False, encoding="ascii") as tmp:
        tmp.write(reference)
    Path(tmp.name).replace(cache)


class _Limited(Exception):
    """上游要求稍后再试，仅把等待秒数交给本地调度器。"""


def _check_status(response):
    if response.status_code == 403:
        raise ValueError("官网拒绝本次订阅查询")
    if response.status_code != 429:
        return
    value = getattr(response, "headers", {}).get("Retry-After", "")
    try:
        seconds = int(value) if value.isdigit() else math.ceil(parsedate_to_datetime(value).timestamp() - time())
    except (ValueError, TypeError, OverflowError):
        seconds = 0
    # 未给出等待时间时让出一个查询时间窗，不在后台重试。
    raise _Limited(seconds if seconds > 0 else 25)


def _lookup(client, headers, timeout, cache):
    def locate(url):
        # 静态脚本不发送账号资料。
        script = client.get(url, headers={"Accept": "*/*"}, timeout=timeout(),
                            allow_redirects=False, impersonate="chrome")
        _check_status(script)
        if script.status_code != 200:
            return None, []
        match = _REFERENCE.search(script.text)
        return (match[1], []) if match else (None, list(_assets(script.text)))

    # 网站部署后引用可能变化。只识别官方站点中明确命名的读取操作，不执行网页脚本。
    home = client.get(_HOME, headers={**headers, "Accept": "text/html"},
                      timeout=timeout(), allow_redirects=False, impersonate="chrome")
    _check_status(home)
    if home.status_code != 200:
        raise ValueError("暂时无法读取 Muse 设置")
    seen = set()
    queue = list(reversed(dict.fromkeys(_assets(home.text))))
    remembered = cache.read_text(encoding="utf-8") if cache and cache.exists() else _BUNDLED_SCRIPT
    for url in queue:
        if urlsplit(url).path == remembered and _PUBLIC_SCRIPT.fullmatch(remembered):
            action, _ = locate(url)
            if action:
                return action, remembered
            seen.add(url)
            queue.remove(url)
            break
    with ThreadPoolExecutor(max_workers=6) as pool:
        while queue:
            batch, queue = queue[:6], queue[6:]
            seen.update(batch)
            for url, (action, more) in zip(batch, pool.map(locate, batch)):
                if action:
                    return action, urlsplit(url).path
                queue.extend(url for url in more if url not in seen and url not in queue)
    raise ValueError("当前页面未提供可识别的只读订阅操作")


def read_quota(params, gateway=None):
    try:
        return _read_quota(params, gateway)
    except _Limited as exc:
        return {"limited": True, "retryAfter": exc.args[0]}


def _read_quota(params, gateway):
    global _action_id
    if gateway is None:
        import muse_bridge
        gateway = muse_bridge._gateway_module()
    # 整体截止时间早于上层桥超时，避免用量展示影响正式视频请求。
    deadline = monotonic() + 25

    def timeout():
        seconds = deadline - monotonic()
        if seconds <= 0:
            raise TimeoutError("额度查询超时")
        return seconds

    headers = gateway._hatch_headers(params["cookies"])
    cache = Path(params["cacheDir"]) / "quota-script.txt" if params.get("cacheDir") else None
    source = None
    if not _action_id:
        _action_id, source = _lookup(gateway.rq, headers, timeout, cache)
    # Next.js 的只读设置查询采用 POST。仅发送一次，不尝试猜测路由或调用其他操作。
    result = gateway.rq.post(
        _HOME, headers={**headers, "Next-Action": _action_id, "Accept": "text/x-component",
                        "Content-Type": "text/plain;charset=UTF-8"},
        data='[{"includeAgreement":false}]', timeout=timeout(), allow_redirects=False,
        impersonate="chrome")
    if result.status_code != 200:
        _action_id = None
        _check_status(result)
        if result.status_code in (400, 404, 409):
            _save_reference(cache, "")
        raise ValueError("无法查询订阅用量")
    try:
        data = parse_subscription(result.text)
    except ValueError:
        _action_id = None
        _save_reference(cache, "")
        raise
    if source and _PUBLIC_SCRIPT.fullmatch(source):
        _save_reference(cache, source)
    return data
