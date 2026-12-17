"""Exercise the assistant WebSocket error boundary without middleware startup."""

import ast
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from httpx import Request, Response
from openai import PermissionDeniedError

from bisheng.common.errcode.assistant import AssistantNotOnlineError, AssistantOtherError
from bisheng.common.errcode.base import BaseErrorCode
from bisheng.common.errcode.user import NewApiInsufficientCreditsError


class AssistantCreditResponseTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        backend = Path(__file__).resolve().parents[2]
        spec = importlib.util.spec_from_file_location(
            "assistant_credit_classifier", backend / "bisheng/common/services/llm_error_classifier.py"
        )
        classifier = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {spec.name: classifier}):
            spec.loader.exec_module(classifier)
        # Compile the actual boundary while avoiding database and telemetry imports.
        path = backend / "bisheng/common/chat/client.py"
        tree = ast.parse(path.read_text(encoding="utf-8"))
        client = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "ChatClient")
        method = next(
            node
            for node in client.body
            if isinstance(node, ast.AsyncFunctionDef) and node.name == "handle_gpts_message"
        )
        namespace = {
            "Dict": dict,
            "logger": Mock(),
            "json": json,
            "BaseErrorCode": BaseErrorCode,
            "AssistantOtherError": AssistantOtherError,
            "NewApiInsufficientCreditsError": NewApiInsufficientCreditsError,
            "ErrorType": classifier.ErrorType,
            "classify_for_event": classifier.classify_for_event,
        }
        exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), namespace)
        cls.handle_message = staticmethod(namespace["handle_gpts_message"])

    async def response_for(self, error, stage):
        agent = SimpleNamespace(run=AsyncMock(), reset_citation_registry_items=Mock())
        client = SimpleNamespace(
            client_key="test",
            websocket=SimpleNamespace(send_json=AsyncMock(), close=AsyncMock()),
            send_response=AsyncMock(),
            clear_stream_queue=AsyncMock(),
            init_gpts_agent=AsyncMock(),
            add_message=AsyncMock(),
            get_latest_history=AsyncMock(return_value=[]),
            gpts_agent=agent,
            gpts_async_callback=None,
        )
        if stage == "init":
            client.init_gpts_agent.side_effect = error
        else:
            agent.run.side_effect = error
        await self.handle_message(client, {"inputs": {"input": "hello"}})
        client.send_response.assert_any_await("processing", "close", "")
        client.websocket.close.assert_not_awaited()
        return client.websocket.send_json.call_args.args[0]["message"]

    async def test_credit_failures_use_credit_response_during_init_and_run(self):
        payload = {"error": {"code": "insufficient_user_quota", "message": "用户额度不足, 剩余额度: 积分0.000000"}}
        raw = PermissionDeniedError(
            "Request failed",
            response=Response(403, request=Request("POST", "https://gateway.example/v1/chat/completions")),
            body=payload,
        )
        for stage in ("init", "run"):
            for error in (raw, AssistantOtherError(exception=raw), NewApiInsufficientCreditsError()):
                with self.subTest(stage=stage, error=type(error).__name__):
                    response = await self.response_for(error, stage)
                    self.assertEqual(response["status_code"], 10643)
                    self.assertEqual(response["status_message"], "积分不足,请联系管理员")

    async def test_other_errors_keep_their_existing_codes(self):
        for error, code in ((RuntimeError("Internal failure"), 10499), (AssistantNotOnlineError(), 10421)):
            with self.subTest(code=code):
                response = await self.response_for(error, "run")
                self.assertEqual(response["status_code"], code)


if __name__ == "__main__":
    unittest.main()
