from typing import Self

from loguru import logger
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr

from bisheng.common.constants.enums.telemetry import ApplicationTypeEnum
from bisheng.common.errcode.llm_tenant import LLMModelNotAccessibleError
from bisheng.common.errcode.server import NoLlmModelConfigError
from bisheng.core.context.tenant import get_current_tenant_id
from bisheng.user.domain.services.newapi import NewApiCredentialService

from ..models import LLMDao, LLMModel, LLMServer
from ..share_fallback import (
    aget_model_by_id_with_share_fallback,
    aget_server_by_id_with_share_fallback,
    get_model_by_id_with_share_fallback,
    get_server_by_id_with_share_fallback,
)


class BishengBase(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True, validate_by_name=True, validate_by_alias=True)

    _personal_model_key_used: bool = PrivateAttr(default=False)

    model_id: int = Field(description="Saved by backend servicemodelUniqueness quantificationID")
    model_name: str = Field(default="", description="model name in mysql")

    # field for telemetry logging
    app_id: str = Field(..., description="application id")
    app_type: ApplicationTypeEnum = Field(..., description="application type")
    app_name: str = Field(..., description="application name")
    user_id: int = Field(..., description="invoke user id")

    # bishengStrongly related business parameters
    model_info: LLMModel | None = Field(default=None, description="Model Configuration Information")
    server_info: LLMServer | None = Field(default=None, description="Service Provider Information")

    @classmethod
    async def get_class_instance(cls, **kwargs: dict) -> Self:
        model_id: int | None = kwargs.pop("model_id", None)
        if not model_id:
            raise NoLlmModelConfigError()
        model_info, server_info = await cls.get_model_server_info(model_id)
        if model_info is None:
            logger.warning(
                "Model unavailable during initialization: model_id={} client={} tenant_id={}",
                model_id,
                cls.__name__,
                get_current_tenant_id(),
            )
            raise LLMModelNotAccessibleError()
        instance = cls(
            model_id=model_id,
            model_name=model_info.model_name,
            model_info=model_info,
            server_info=server_info,
            **kwargs,
        )
        return instance

    @classmethod
    async def get_model_server_info(cls, model_id: int | None) -> tuple[LLMModel | None, LLMServer | None]:
        # Root-share fallback handles the system-default case where the
        # model_id resolved via tenant_system_model_config points to a
        # Root-owned row that the child's tenant filter would otherwise hide.
        if not model_id:
            return None, None
        model_info = await aget_model_by_id_with_share_fallback(model_id, cache=True)
        if not model_info:
            return None, None
        server_info = await aget_server_by_id_with_share_fallback(
            model_info.server_id,
            cache=True,
        )
        return model_info, server_info

    @classmethod
    def get_model_server_info_sync(cls, model_id: int | None) -> tuple[LLMModel | None, LLMServer | None]:
        if not model_id:
            return None, None
        model_info = get_model_by_id_with_share_fallback(model_id, cache=True)
        if not model_info:
            return None, None
        server_info = get_server_by_id_with_share_fallback(
            model_info.server_id,
            cache=True,
        )
        return model_info, server_info

    async def update_model_status(self, status: int, remark: str = ""):
        """Update model status"""
        if self.model_info.status != status:
            self.model_info.status = status
            await LLMDao.aupdate_model_status(
                self.model_id, status, remark[-500:]
            )  # Limit note length to500characters.

    def sync_update_model_status(self, status: int, remark: str = ""):
        """Update model status"""
        if self.model_info.status != status:
            self.model_info.status = status
            LLMDao.update_model_status(self.model_id, status, remark[-500:])

    def get_server_info_config(self):
        if self.server_info and self.server_info.config:
            return dict(self.server_info.config)
        return {}

    def personal_model_params(self, params: dict) -> dict:
        result, self._personal_model_key_used = NewApiCredentialService.prepare_model_params(params, self.user_id)
        return result

    def get_model_info_config(self):
        if self.model_info and self.model_info.config:
            return self.model_info.config
        return {}
