"""Credential boundaries and credit errors for NEW API gateways."""

import json
import posixpath
from urllib.parse import unquote, urlsplit

from bisheng.common.errcode.user import NewApiInsufficientCreditsError


def check_newapi_credit_error(body: object) -> None:
    """Translate explicit credit failures from an SDK body or API text."""
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except json.JSONDecodeError:
            return
    if not isinstance(body, dict):
        return
    details = body.get("error", body)
    if not isinstance(details, dict):
        return
    code = details.get("code")
    message = details.get("message", "")
    user_quota_exhausted = (
        code == "permission_denied" and isinstance(message, str) and message.startswith("用户额度不足")
    )
    if code in ("pre_consume_token_quota_failed", "insufficient_user_quota") or user_quota_exhausted:
        raise NewApiInsufficientCreditsError(
            error_type="quota_exhausted", detail=json.dumps(details, ensure_ascii=False)
        )


def check_personal_model_error(error: Exception, personal_key_used: bool) -> None:
    """Translate explicit credit failures and personal NEW API invalid tokens."""
    try:
        check_newapi_credit_error(getattr(error, "body", None))
        check_newapi_credit_error({"code": getattr(error, "code", None)})
    except NewApiInsufficientCreditsError as credit_error:
        raise credit_error from error
    if not personal_key_used or getattr(error, "status_code", None) != 401:
        return
    body = getattr(error, "body", None)
    if not isinstance(body, dict):
        return
    details = body.get("error", body)
    if not isinstance(details, dict):
        return
    message = details.get("message", "")
    if (
        details.get("type") == "new_api_error"
        and isinstance(message, str)
        and (message == "Invalid token" or message.startswith("Invalid token (request id:"))
    ):
        raise NewApiInsufficientCreditsError() from error


def gateway_identity(url: str) -> tuple[str, str, int, str]:
    if any(ord(char) < 32 for char in url):
        raise ValueError("NEW API URL cannot contain control characters")
    parsed = urlsplit(url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("NEW API requires an absolute HTTP(S) URL without credentials")
    if parsed.query or parsed.fragment or "\\" in url:
        raise ValueError("NEW API base URL cannot contain a query, fragment or backslash")
    path = posixpath.normpath(unquote(parsed.path or "/")).rstrip("/")
    return parsed.scheme, parsed.hostname.lower(), parsed.port or (443 if parsed.scheme == "https" else 80), path


def matches_gateway(url: str, base_url: str) -> bool:
    if not base_url:
        return False
    gateway = gateway_identity(base_url)
    try:
        parsed = urlsplit(url)
        target = gateway_identity(parsed._replace(query="", fragment="").geturl())
    except (TypeError, ValueError):
        return False
    return target[:3] == gateway[:3] and (target[3] == gateway[3] or target[3].startswith(gateway[3] + "/"))
