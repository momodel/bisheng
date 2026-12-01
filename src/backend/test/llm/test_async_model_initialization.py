"""Regression tests for missing model configuration in async model initialization."""

from unittest.mock import AsyncMock, patch

import pytest

from bisheng.common.errcode.llm_tenant import LLMModelNotAccessibleError
from bisheng.common.errcode.server import NoLlmModelConfigError
from bisheng.llm.domain.llm.base import BishengBase


@pytest.mark.parametrize("model_id", [None, 0, 42])
async def test_async_model_factory_returns_configuration_error_on_missing_model(model_id):
    with patch(
        "bisheng.llm.domain.llm.base.aget_model_by_id_with_share_fallback",
        new=AsyncMock(return_value=None),
    ) as model_lookup:
        expected = LLMModelNotAccessibleError if model_id else NoLlmModelConfigError
        with pytest.raises(expected):
            await BishengBase.get_class_instance(model_id=model_id)

    if model_id:
        model_lookup.assert_awaited_once_with(model_id, cache=True)
    else:
        model_lookup.assert_not_awaited()
