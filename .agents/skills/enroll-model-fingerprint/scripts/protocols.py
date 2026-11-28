"""Protocol rules shared by collect.py and interactive.py.

These mirror the web client (web/app/lib/providers.ts and upstream-models.ts) so
collection reaches a provider exactly the way ModelTrace later tests it.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from urllib.parse import urlencode, urlsplit

ANTHROPIC_VERSION = "2023-06-01"
ANTHROPIC_MAX_TOKENS = 4096
ANTHROPIC_OFFICIAL_HOST = "api.anthropic.com"
PROTOCOLS = ("chat", "responses", "anthropic")
PROTOCOL_LABELS = {
    "chat": "OpenAI Chat Completions",
    "responses": "OpenAI Responses API",
    "anthropic": "Anthropic Messages",
}
MODEL_ID = re.compile(r"^[^\s,，;；]{1,200}$")
LIST_PAGE_LIMIT = 1000
LIST_MAX_PAGES = 10
LIST_MAX_MODELS = 5000


class ModelListError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def anthropic_base_url(base_url: str) -> str:
    """Anthropic-compatible roots are documented with or without `/v1`
    (e.g. https://api.deepseek.com/anthropic); Messages live at <root>/v1."""
    root = base_url.strip().rstrip("/")
    return root if re.search(r"/v1$", root, re.IGNORECASE) else root + "/v1"


def request_base_url(base_url: str, protocol: str) -> str:
    if protocol == "anthropic":
        return anthropic_base_url(base_url)
    return base_url.strip().rstrip("/")


def is_official_anthropic(base_url: str) -> bool:
    return (urlsplit(base_url).hostname or "").lower() == ANTHROPIC_OFFICIAL_HOST


def anthropic_headers(base_url: str, api_key: str) -> dict[str, str]:
    """Official API: x-api-key only. Third-party providers and relays vary and
    many accept only a Bearer token, so both carry the same key."""
    headers = {"x-api-key": api_key, "anthropic-version": ANTHROPIC_VERSION}
    if not is_official_anthropic(base_url):
        headers["Authorization"] = "Bearer " + api_key
    return headers


def auth_headers(base_url: str, api_key: str, protocol: str) -> dict[str, str]:
    if protocol == "anthropic":
        return anthropic_headers(request_base_url(base_url, protocol), api_key)
    return {"Authorization": "Bearer " + api_key}


def validate_root(base_url: str) -> str:
    """Return a normalized HTTP(S) API root or raise ValueError."""
    root = base_url.strip().rstrip("/")
    url = urlsplit(root)
    if (
        url.scheme not in {"http", "https"}
        or not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
    ):
        raise ValueError("需要 HTTP(S) API 根地址，不含凭据、查询参数或锚点")
    if re.search(r"/(chat/completions|responses|messages|models)$", url.path):
        raise ValueError("请填 API 根地址，不要包含 /chat/completions、/responses、/messages 或 /models")
    return root


def extract_model_ids(payload: object) -> list[str]:
    """Accept {data: [{id}]}, {data: ["id"]}, a bare list or {models: [...]}."""
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict) and isinstance(payload.get("data"), list):
        items = payload["data"]
    elif isinstance(payload, dict) and isinstance(payload.get("models"), list):
        items = payload["models"]
    else:
        raise ModelListError("上游返回的不是模型列表格式")
    ids = []
    for item in items:
        value = item if isinstance(item, str) else item.get("id") if isinstance(item, dict) else None
        if isinstance(value, str) and MODEL_ID.match(value.strip()):
            ids.append(value.strip())
    return ids


def _error_message(body: bytes, api_key: str) -> str:
    try:
        payload = json.loads(body)
    except ValueError:
        return ""
    error = payload.get("error") if isinstance(payload, dict) else None
    message = error.get("message") if isinstance(error, dict) else error if isinstance(error, str) else None
    if not isinstance(message, str):
        message = payload.get("message") if isinstance(payload, dict) else None
    if not isinstance(message, str):
        return ""
    return (message.replace(api_key, "[已隐藏密钥]") if api_key else message)[:300]


def list_models(
    base_url: str,
    api_key: str,
    style: str,
    *,
    user_agent: str = "ModelTrace",
    opener=urllib.request.urlopen,
    timeout: float = 30,
) -> tuple[list[str], str]:
    """Fetch the upstream model list. `style` is "openai" (Bearer only) or
    "anthropic" (version header, x-api-key, pagination). Only the chosen
    style's headers are sent. Returns (sorted IDs, first requested URL)."""
    if style not in {"openai", "anthropic"}:
        raise ValueError("style must be openai or anthropic")
    anthropic = style == "anthropic"
    root = request_base_url(base_url, "anthropic" if anthropic else "chat")
    headers = {
        **(anthropic_headers(root, api_key) if anthropic else {"Authorization": "Bearer " + api_key}),
        "Accept": "application/json",
        "User-Agent": user_agent,
    }
    ids: set[str] = set()
    after = None
    first_url = root + "/models"
    for _ in range(LIST_MAX_PAGES):
        query = {}
        if anthropic:
            query["limit"] = str(LIST_PAGE_LIMIT)
            if after:
                query["after_id"] = after
        url = root + "/models" + ("?" + urlencode(query) if query else "")
        request = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with opener(request, timeout=timeout) as response:
                body = response.read()
        except urllib.error.HTTPError as error:
            detail = _error_message(error.read() or b"", api_key)
            error.close()
            raise ModelListError(
                f"服务商返回 HTTP {error.code}" + (f"：{detail}" if detail else ""), error.code
            ) from None
        try:
            payload = json.loads(body)
        except ValueError:
            raise ModelListError("上游返回了非 JSON 响应") from None
        ids.update(extract_model_ids(payload))
        if len(ids) > LIST_MAX_MODELS:
            raise ModelListError(f"上游模型超过 {LIST_MAX_MODELS} 个")
        next_id = payload.get("last_id") if anthropic and isinstance(payload, dict) and payload.get("has_more") is True else None
        if not isinstance(next_id, str) or not next_id or next_id == after:
            break
        after = next_id
    return sorted(ids), first_url
