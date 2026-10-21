"""Exercise atomic projection writes against existing visibility tuples."""

import json
from collections import Counter

import httpx
import pytest

from bisheng.common.errcode.permission import PermissionProjectionFailedError
from bisheng.core.openfga.client import FGAClient
from bisheng.permission.application.sql_runtime import FGAProjectionAdapter
from bisheng.permission.domain.services.projection_plan import ProjectionTupleDelta
from test.permission.test_f048_projection_service import _plan, _service


@pytest.mark.parametrize("failure", [None, "rejected", "incomplete"])
async def test_publication_with_existing_visible_tuples(failure):
    resource = "workflow:existing-visibility"
    grant = "permission_grant:viewer"
    tuples = (
        [(f"user_group:{group_id}#member", "visible", resource) for group_id in range(1, 16)]
        + [(f"user_group:{group_id}#member", "ordinary_assignee", grant) for group_id in range(1, 17)]
        + [
            ("permission_model:viewer", "model", grant),
            (grant, "grant", resource),
        ]
    )
    plan = _plan(
        *(
            ProjectionTupleDelta(
                phase="COMMIT", sequence=index, action="WRITE", user=user, relation=relation, object=obj
            )
            for index, (user, relation, obj) in enumerate(tuples)
        )
    )
    present = set(tuples[:15])
    requests = []

    def handle_request(request):
        body = json.loads(request.content)
        assert request.url.path.startswith("/stores/store/")
        if request.url.path.endswith("/write"):
            requests.append(body)
            assert body["authorization_model_id"] == "model"
            writes = body["writes"]
            keys = {(row["user"], row["relation"], row["object"]) for row in writes["tuple_keys"]}
            if failure == "rejected" or (keys & present and writes.get("on_duplicate") != "ignore"):
                return httpx.Response(
                    400,
                    json={
                        "code": "write_failed_due_to_invalid_input",
                        "message": "cannot write a tuple which already exists",
                    },
                )
            present.update(keys)
            if failure == "incomplete":
                present.discard(tuples[-1])
            return httpx.Response(200, json={})
        assert request.url.path.endswith("/read")
        assert body["consistency"] == "HIGHER_CONSISTENCY"
        key = body["tuple_key"]
        exists = (key["user"], key["relation"], key["object"]) in present
        return httpx.Response(200, json={"tuples": [{"key": key}] if exists else []})

    client = FGAClient(api_url="http://openfga", store_id="store", model_id="model")
    await client._http.aclose()
    async with httpx.AsyncClient(base_url="http://openfga", transport=httpx.MockTransport(handle_request)) as http:
        client._http = http
        service, repository, _, scope, _, finalizer, _ = _service(plan)
        service._fga = FGAProjectionAdapter(client)
        if failure:
            with pytest.raises(PermissionProjectionFailedError):
                await service.execute(plan)
            assert repository.operation.status == "FAILED_CLOSED"
            assert scope.fenced
            assert finalizer.calls == 0
        else:
            outcome = await service.execute(plan)
            assert outcome.status == "FINALIZED"
            assert repository.operation.status == "FINALIZED"
            assert finalizer.calls == 1
            assert not scope.fenced
            assert present == set(tuples)
            repeated = await service.execute(plan)
            assert repeated.idempotent
            assert finalizer.calls == 1

    assert len(requests) == 1
    assert "deletes" not in requests[0]
    assert Counter(row["relation"] for row in requests[0]["writes"]["tuple_keys"]) == {
        "grant": 1,
        "model": 1,
        "ordinary_assignee": 16,
        "visible": 15,
    }
