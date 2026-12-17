"""Credit error regression tests; run with unittest without middleware fixtures."""

import asyncio
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from httpx import Request, Response
from openai import PermissionDeniedError

from bisheng.common.errcode.user import NewApiInsufficientCreditsError
from bisheng.common.utils.newapi import check_newapi_credit_error, check_personal_model_error

PAYLOAD = {
    "code": "pre_consume_token_quota_failed",
    "message": "token quota is not enough, token remain quota: 积分3.501834, need quota: 积分4.000000",
}
USER_QUOTA_PAYLOAD = {
    "code": "permission_denied",
    "message": "用户额度不足, 剩余额度: 积分0.000000 (request id: 202612010907479953138948268d9d69pYzftwN)",
    "data": None,
}
SDK_USER_QUOTA_PAYLOAD = {
    "code": "insufficient_user_quota",
    "message": "用户额度不足, 剩余额度: 积分0.000000 (request id: example)",
    "type": "new_api_error",
    "param": "",
}
BACKEND = Path(__file__).resolve().parents[2]


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, BACKEND / path)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {name: module}):
        spec.loader.exec_module(module)
    return module


class CreditErrorTests(unittest.TestCase):
    def test_direct_nested_and_serialized_responses_use_existing_credit_message(self):
        for payload in (PAYLOAD, USER_QUOTA_PAYLOAD, SDK_USER_QUOTA_PAYLOAD):
            for body in (payload, {"error": payload}, json.dumps(payload), json.dumps({"error": payload})):
                with self.subTest(body=body), self.assertRaises(NewApiInsufficientCreditsError) as caught:
                    check_newapi_credit_error(body)
                self.assertEqual(caught.exception.to_dict()["status_code"], 10643)
                self.assertEqual(caught.exception.to_dict()["data"]["error_type"], "quota_exhausted")
                self.assertEqual(str(caught.exception), "积分不足,请联系管理员")

    def test_unrelated_responses_are_preserved(self):
        for body in (
            None,
            "ok",
            "<html>Forbidden</html>",
            "[]",
            {"error": "forbidden"},
            {"code": "insufficient_quota", "message": "rate limit"},
            {"code": "invalid_api_key"},
            {"code": "permission_denied", "message": "Model access denied"},
            {"code": "permission_denied", "message": None},
            {"code": "permission_denied", "message": "额度不足"},
            {"code": "rate_limit", "message": USER_QUOTA_PAYLOAD["message"]},
            {"data": PAYLOAD},
        ):
            with self.subTest(body=body):
                self.assertIsNone(check_newapi_credit_error(body))

    def test_model_sdk_error_preserves_cause_for_personal_and_shared_keys(self):
        for personal in (True, False):
            for body in (
                PAYLOAD,
                {"error": PAYLOAD},
                USER_QUOTA_PAYLOAD,
                {"error": USER_QUOTA_PAYLOAD},
                SDK_USER_QUOTA_PAYLOAD,
                {"error": SDK_USER_QUOTA_PAYLOAD},
            ):
                error = PermissionDeniedError(
                    "credit pre-consumption failed",
                    response=Response(403, request=Request("POST", "https://gateway.example/v1/chat/completions")),
                    body=body,
                )
                with self.subTest(personal=personal, body=body):
                    with self.assertRaises(NewApiInsufficientCreditsError) as caught:
                        check_personal_model_error(error, personal)
                    self.assertIs(caught.exception.__cause__, error)

    def test_sdk_code_is_recognized_without_a_body(self):
        error = RuntimeError("request failed")
        for code in (PAYLOAD["code"], SDK_USER_QUOTA_PAYLOAD["code"]):
            error.code = code
            with self.subTest(code=code), self.assertRaises(NewApiInsufficientCreditsError):
                check_personal_model_error(error, False)

    def test_translated_errors_keep_quota_label_after_workflow_serialization(self):
        classifier = load_module("quota_error_classifier", "bisheng/common/services/llm_error_classifier.py")
        error = NewApiInsufficientCreditsError()
        self.assertEqual(classifier.classify_for_event(error).error_type, classifier.ErrorType.QUOTA_EXHAUSTED.value)
        self.assertEqual(
            classifier.classify_for_event(str(error)).error_type, classifier.ErrorType.QUOTA_EXHAUSTED.value
        )
        self.assertEqual(classifier.classify_behavior(error), classifier.Behavior.FAIL_FAST)

    def test_sdk_user_quota_code_is_classified_without_message_text(self):
        classifier = load_module("sdk_quota_classifier", "bisheng/common/services/llm_error_classifier.py")
        error = PermissionDeniedError(
            "Request failed",
            response=Response(403, request=Request("POST", "https://gateway.example/v1/chat/completions")),
            body={"error": {"code": "insufficient_user_quota"}},
        )
        self.assertEqual(classifier.classify_for_event(error).error_type, classifier.ErrorType.QUOTA_EXHAUSTED.value)
        self.assertEqual(classifier.classify_behavior(error), classifier.Behavior.FAIL_FAST)

    def test_user_quota_error_is_classified_before_permission_and_rate_limits(self):
        classifier = load_module("user_quota_error_classifier", "bisheng/common/services/llm_error_classifier.py")
        error = PermissionDeniedError(
            USER_QUOTA_PAYLOAD["message"],
            response=Response(403, request=Request("POST", "https://gateway.example/v1/chat/completions")),
            body=USER_QUOTA_PAYLOAD,
        )
        self.assertEqual(classifier.classify_for_event(error).error_type, classifier.ErrorType.QUOTA_EXHAUSTED.value)
        self.assertEqual(
            classifier.classify_for_event(json.dumps(USER_QUOTA_PAYLOAD, ensure_ascii=False)).error_type,
            classifier.ErrorType.QUOTA_EXHAUSTED.value,
        )
        self.assertEqual(classifier.classify_behavior(error), classifier.Behavior.FAIL_FAST)


class ApiToolCreditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base = load_module("quota_api_base", "bisheng_langchain/gpts/tools/api_tools/base.py")
        with patch.dict(sys.modules, {"bisheng_langchain.gpts.tools.api_tools.base": base}):
            cls.tool_class = load_module(
                "bisheng_langchain.gpts.tools.api_tools.quota_test",
                "bisheng_langchain/gpts/tools/api_tools/openapi.py",
            ).OpenApiTools

    def make_tool(self, text, status=200, method="post"):
        client = MagicMock()
        getattr(client, method).return_value = SimpleNamespace(status_code=status, text=text)
        async_client = SimpleNamespace(**{"a" + method: AsyncMock(return_value=text)})
        return self.tool_class(
            url="https://gateway.example",
            params={"path": "/v1/example", "method": method, "parameters": []},
            client=client,
            async_client=async_client,
        )

    def test_sync_and_async_tools_reject_credit_errors(self):
        for method in ("get", "post", "put", "delete"):
            for body in (
                PAYLOAD,
                {"error": PAYLOAD},
                USER_QUOTA_PAYLOAD,
                {"error": USER_QUOTA_PAYLOAD},
                SDK_USER_QUOTA_PAYLOAD,
                {"error": SDK_USER_QUOTA_PAYLOAD},
            ):
                for status in (200, 403):
                    tool = self.make_tool(json.dumps(body), status=status, method=method)
                    with self.subTest(method=method, body=body, status=status):
                        with self.assertRaises(NewApiInsufficientCreditsError):
                            tool.run()
                        with self.assertRaises(NewApiInsufficientCreditsError):
                            asyncio.run(tool.arun())

    def test_success_and_unrelated_errors_keep_existing_behavior(self):
        for text in ('{"data": "ok"}', "plain text", "<html>ok</html>"):
            tool = self.make_tool(text)
            with self.subTest(text=text):
                self.assertEqual(tool.run(), text)
                self.assertEqual(asyncio.run(tool.arun()), text)
        tool = self.make_tool('{"error": {"code": "invalid_api_key"}}', status=403)
        with self.assertRaisesRegex(Exception, "api_call_fail: 403"):
            tool.run()


if __name__ == "__main__":
    unittest.main()
