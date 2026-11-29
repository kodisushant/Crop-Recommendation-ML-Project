r"""Authentication and Role-Based Authorization module for Crop Advisor Portal.

Implements cryptographically signed session tokens, password verification,
and FastAPI role-checking dependencies for Farmer, Officer, and Admin.
"""
import os
import time
import json
import hmac
import hashlib
import base64
from typing import Optional, Dict, Any
from fastapi import Request, HTTPException, Depends, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from . import db

# Secret key for HMAC token signing (falls back to secure environment variable)
AUTH_SECRET = os.getenv("AUTH_SECRET_KEY", "crop-advisor-secure-portal-secret-key-2026")
TOKEN_EXPIRY_SECONDS = 7 * 86400  # 7 days

bearer_scheme = HTTPBearer(auto_error=False)


def create_token(user_id: int, role: str, name: str) -> str:
    """Creates a cryptographically signed URL-safe authentication token."""
    payload = {
        "sub": user_id,
        "role": role,
        "name": name,
        "exp": int(time.time()) + TOKEN_EXPIRY_SECONDS
    }
    payload_json = json.dumps(payload, separators=(',', ':'))
    payload_b64 = base64.urlsafe_b64encode(payload_json.encode('utf-8')).decode('utf-8').rstrip('=')
    
    sig = hmac.new(
        AUTH_SECRET.encode('utf-8'),
        payload_b64.encode('utf-8'),
        hashlib.sha256
    ).hexdigest()
    
    return f"{payload_b64}.{sig}"


def decode_token(token: str) -> Optional[Dict[str, Any]]:
    """Verifies HMAC signature and expiration; returns token payload if valid."""
    if not token or "." not in token:
        return None
    try:
        payload_b64, sig = token.split(".", 1)
        expected_sig = hmac.new(
            AUTH_SECRET.encode('utf-8'),
            payload_b64.encode('utf-8'),
            hashlib.sha256
        ).hexdigest()
        
        if not hmac.compare_digest(sig, expected_sig):
            return None
            
        # Re-add base64 padding
        pad = len(payload_b64) % 4
        if pad:
            payload_b64 += "=" * (4 - pad)
            
        payload = json.loads(base64.urlsafe_b64decode(payload_b64.encode('utf-8')).decode('utf-8'))
        
        # Check expiration
        if payload.get("exp", 0) < time.time():
            return None
            
        return payload
    except Exception:
        return None


def get_current_user_optional(request: Request) -> Optional[Dict[str, Any]]:
    """Extracts logged-in user from either Bearer Header or access_token Cookie (non-blocking)."""
    token = None
    # 1. Check Authorization: Bearer <token>
    auth_header = request.headers.get("Authorization")
    if auth_header and auth_header.startswith("Bearer "):
        token = auth_header[7:].strip()
        
    # 2. Check Cookie
    if not token:
        token = request.cookies.get("access_token")
        
    if not token:
        return None
        
    payload = decode_token(token)
    if not payload:
        return None
        
    user = db.get_user_by_id(payload["sub"])
    if not user:
        return None
        
    # Strip salt & password_hash before returning to handlers
    user_data = dict(user)
    user_data.pop("password_hash", None)
    user_data.pop("salt", None)
    return user_data


def get_current_user(request: Request) -> Dict[str, Any]:
    """Dependency that ensures user is authenticated; raises 401 otherwise."""
    user = get_current_user_optional(request)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def require_role(allowed_roles: list[str]):
    """Returns a FastAPI dependency that enforces role-based access control."""
    def role_checker(user: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
        if user.get("role") not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied: Required role '{' or '.join(allowed_roles)}', but user has role '{user.get('role')}'."
            )
        return user
    return role_checker


# Convenient role dependencies
require_farmer = require_role(["farmer", "admin"])
require_officer = require_role(["officer", "admin"])
