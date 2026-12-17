"""Exercise the Redis failure response method without middleware initialization."""

import ast
import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from bisheng.common.errcode import flow
from bisheng.common.errcode.user import NewApiInsufficientCreditsError


class WorkflowCreditResponseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        backend = Path(__file__).resolve().parents[2]
        spec = importlib.util.spec_from_file_location(
            "workflow_credit_classifier", backend / "bisheng/common/services/llm_error_classifier.py"
        )
        classifier = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {spec.name: classifier}):
            spec.loader.exec_module(classifier)
        # Compile the production method in isolation from Redis and database imports.
        path = backend / "bisheng/worker/workflow/redis_callback.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        callback = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "RedisCallback")
        method = next(
            node for node in callback.body if isinstance(node, ast.FunctionDef) and node.name == "parse_workflow_failed"
        )
        namespace = {
            **vars(flow),
            "ChatResponse": object,
            "WorkflowEventType": SimpleNamespace(Error=SimpleNamespace(value="error")),
            "NewApiInsufficientCreditsError": NewApiInsufficientCreditsError,
            "ErrorType": classifier.ErrorType,
            "label_text": classifier.label_text,
        }
        exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), namespace)
        cls.parse_failure = staticmethod(namespace["parse_workflow_failed"])

    def response_for(self, reason):
        callback = SimpleNamespace(build_chat_response=lambda category, category_type, message: message)
        return self.parse_failure(callback, {"reason": reason})

    def test_raw_sdk_error_and_translated_credit_error_use_credit_response(self):
        for reason in (
            "Error code: 403 - {'error': {'message': '用户额度不足, 剩余额度: 积分0.000000', 'type': 'new_api_error', 'code': 'insufficient_user_quota'}}",
            str(NewApiInsufficientCreditsError()),
        ):
            with self.subTest(reason=reason):
                response = self.response_for(reason)
                self.assertEqual(response["status_code"], 10643)
                self.assertEqual(response["status_message"], "积分不足,请联系管理员")
                self.assertEqual(response["data"]["exception"], "积分不足,请联系管理员")

    def test_other_failures_and_user_stop_keep_existing_responses(self):
        self.assertEqual(self.response_for("Model access denied")["status_code"], 10541)
        self.assertIsNone(self.response_for("stop by user"))


if __name__ == "__main__":
    unittest.main()
