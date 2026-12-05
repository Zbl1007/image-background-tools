from fastapi import Request
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.errors import ApiError


class _UploadParser(MultiPartParser):
    def __init__(self, request: Request, max_bytes: int) -> None:
        super().__init__(request.headers, request.stream(), max_files=1, max_fields=0)
        # Check the size before writing so the spool stays in memory.
        self.spool_max_size = max_bytes
        self.max_bytes = max_bytes
        self.received = 0
        self.complete = False

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        self.received += end - start
        if self.received > self.max_bytes:
            raise ApiError(413, "FILE_TOO_LARGE")
        super().on_part_data(data, start, end)

    def on_end(self) -> None:
        self.complete = True


async def read_upload(request: Request, field: str, max_bytes: int) -> bytes:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "multipart/form-data":
        raise ApiError(422, "REQUEST_INVALID")

    parser = _UploadParser(request, max_bytes)
    try:
        form = await parser.parse()
    except MultiPartException:
        raise ApiError(422, "REQUEST_INVALID") from None

    try:
        upload = form.get(field)
        if not parser.complete or not isinstance(upload, UploadFile):
            raise ApiError(422, "REQUEST_INVALID")
        return await upload.read()
    finally:
        await form.close()


def upload_request_schema(field: str) -> dict:
    return {
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "properties": {field: {"type": "string", "format": "binary"}},
                        "required": [field],
                    }
                }
            },
        }
    }
