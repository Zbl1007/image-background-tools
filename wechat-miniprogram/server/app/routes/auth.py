from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.auth import issue_token, make_uid
from app.ratelimit import limit_anonymous


router = APIRouter()


class LoginRequest(BaseModel):
    code: Annotated[str, Field(min_length=1)]


class LoginResponse(BaseModel):
    token: str
    expiresAt: datetime


@router.post("/v1/auth/login", dependencies=[Depends(limit_anonymous)])
def login(body: LoginRequest, request: Request) -> LoginResponse:
    state = request.app.state
    openid = state.wx.code_to_openid(body.code)
    uid = make_uid(openid, state.settings.uid_pepper)
    token, expires_at = issue_token(uid, state.settings.token_secret, state.clock.now())
    return LoginResponse(token=token, expiresAt=expires_at)
