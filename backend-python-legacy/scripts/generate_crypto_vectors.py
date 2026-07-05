"""THROWAWAY vector generator for Phase B (Node/Python crypto parity).

Not wired into any package/CLI/CI. Uses manifold's REAL code paths
(EncryptionService, domain.users password hashing, security.fingerprint HMAC,
python-jose JWT signing) with fixed, known inputs so a Node test suite can
assert byte-for-byte / verified parity.

Usage (Phase H rename: this retired script now lives at backend-python-legacy/, writing into
the renamed backend/ -- was backend-node/ before cutover):
    cd backend-python-legacy && uv run python scripts/generate_crypto_vectors.py
        -> writes ../backend/test/crypto-parity/vectors.json

    cd backend-python-legacy && uv run python scripts/generate_crypto_vectors.py --verify-token <TOKEN>
        -> verifies a Node-signed JWT (same fixed claims/secret) via python-jose,
           proving Node -> Python JWT cross-verification (criterion b).
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from unittest.mock import patch

from jose import jwt

from manifold.domain.users import hash_password
from manifold.security.encryption import EncryptionService
from manifold.security.fingerprint import compute_identifier_hmac

# Fixed, known inputs -- never change these, they define the vector set.
SECRET_KEY = "test-secret-key-for-crypto-parity-vectors-only"

HKDF_LABELS = [
    "manifold-jwt-signing",
    "manifold-dek-master",
    "manifold-fingerprint",
    "manifold-txn-dedup",
    "manifold-txn-content",
]

# 32 bytes, fixed, known, reproducible -- sha256 of a fixed label string,
# independent of any HKDF output (computed at import time, not hand-transcribed hex).
AES_FIXED_KEY = hashlib.sha256(b"crypto-parity-fixed-aes-key-vector").digest()
AES_FIXED_NONCE = bytes.fromhex("000102030405060708090a0b")  # 12 bytes, fixed
AES_PLAINTEXT = b"crypto-parity-fixed-plaintext-vector"

PASSWORD = "CorrectHorseBatteryStaple123!"

JWT_CLAIMS = {
    "sub": "11111111-1111-1111-1111-111111111111",
    "role": "member",
    "sid": "22222222-2222-2222-2222-222222222222",
    "iat": 1900000000,
    "exp": 2000000000,
}

FINGERPRINT_USER_ID = "33333333-3333-3333-3333-333333333333"
FINGERPRINT_ID_TYPE = "iban"
FINGERPRINT_NORMALIZED_VALUE = "GB29NWBK60161331926819"


def build_vectors() -> dict:
    svc = EncryptionService(SECRET_KEY)

    # (a) HKDF-SHA256, length 32, salt=None, for all 5 info labels -- real _derive() path.
    hkdf = {label: svc._derive(label.encode()).hex() for label in HKDF_LABELS}

    # (b) AES-256-GCM via the real encrypt_bytes/decrypt_bytes layout
    # (nonce(12) || ciphertext || tag(16), no AAD). os.urandom is monkeypatched
    # only for the duration of this one call so the nonce is reproducible while
    # every other line of encrypt_bytes runs unmodified.
    with patch("manifold.security.encryption.os.urandom", return_value=AES_FIXED_NONCE):
        combined = svc.encrypt_bytes(AES_PLAINTEXT, AES_FIXED_KEY)
    assert combined[:12] == AES_FIXED_NONCE
    # Sanity round-trip through the real decrypt path before trusting the fixture.
    recovered = svc.decrypt_bytes(combined, AES_FIXED_KEY)
    assert recovered == AES_PLAINTEXT

    # DEK-shaped vector via the real encrypt_dek/decrypt_dek path (dek_master_key,
    # 32 raw plaintext bytes) -- lets the Node suite cross-check the golden fixture's
    # documented encrypted_dek length (60 = 12 nonce + 32 ciphertext + 16 tag) against
    # an actual encrypt_dek() output, not just arithmetic.
    fixed_dek = bytes(range(32))  # 32 fixed, known bytes standing in for a real DEK
    with patch("manifold.security.encryption.os.urandom", return_value=AES_FIXED_NONCE):
        encrypted_dek = svc.encrypt_dek(fixed_dek)
    assert len(encrypted_dek) == 60
    assert svc.decrypt_dek(encrypted_dek) == fixed_dek

    # (c) Real passlib Argon2 hash (m=65536,t=3,p=4) via domain.users.hash_password.
    password_hash = hash_password(PASSWORD)
    assert password_hash.startswith("$argon2id$v=19$m=65536,t=3,p=4$")

    # (d) JWT HS256 signed with the HKDF-derived signing key, fixed claims (no dynamic timestamps).
    signing_key = svc.jwt_signing_key
    token = jwt.encode(JWT_CLAIMS, signing_key, algorithm="HS256")
    # Sanity-verify our own token before trusting it.
    decoded = jwt.decode(token, signing_key, algorithms=["HS256"])
    assert decoded == JWT_CLAIMS

    # (e) HMAC-SHA256 fingerprint over f"{user_id}:{id_type}:{normalized_value}".
    fingerprint_hex = compute_identifier_hmac(
        FINGERPRINT_USER_ID, FINGERPRINT_ID_TYPE, FINGERPRINT_NORMALIZED_VALUE, SECRET_KEY
    )

    return {
        "_meta": {
            "purpose": "Phase B crypto-parity vectors -- generated from real Python code paths",
            "generator": "backend/scripts/generate_crypto_vectors.py (throwaway, untracked)",
            "secret_key": SECRET_KEY,
        },
        "hkdf": {
            "secret_key": SECRET_KEY,
            "salt": None,
            "length": 32,
            "outputs": hkdf,
        },
        "aes_gcm": {
            "key_hex": AES_FIXED_KEY.hex(),
            "nonce_hex": AES_FIXED_NONCE.hex(),
            "plaintext_utf8": AES_PLAINTEXT.decode("utf-8"),
            "combined_hex": combined.hex(),
            "layout": "nonce(12) || ciphertext || tag(16), no AAD",
        },
        "aes_gcm_dek_shape": {
            "description": "encrypt_dek()/decrypt_dek() real path, 32-byte plaintext -- "
            "for golden-fixture (a_user_create) encrypted_dek length cross-check",
            "dek_master_key_hex": svc.dek_master_key.hex(),
            "dek_master_key_hkdf_info": "manifold-dek-master",
            "nonce_hex": AES_FIXED_NONCE.hex(),
            "plaintext_hex": fixed_dek.hex(),
            "combined_hex": encrypted_dek.hex(),
            "combined_length": len(encrypted_dek),
        },
        "argon2": {
            "password": PASSWORD,
            "hash": password_hash,
            "params": {"m": 65536, "t": 3, "p": 4},
        },
        "jwt": {
            "claims": JWT_CLAIMS,
            "algorithm": "HS256",
            "signing_key_hex": signing_key.hex(),
            "signing_key_hkdf_info": "manifold-jwt-signing",
            "python_signed_token": token,
        },
        "fingerprint": {
            "user_id": FINGERPRINT_USER_ID,
            "id_type": FINGERPRINT_ID_TYPE,
            "normalized_value": FINGERPRINT_NORMALIZED_VALUE,
            "secret_key": SECRET_KEY,
            "hmac_hex": fingerprint_hex,
        },
    }


def verify_node_token(token: str) -> None:
    """Cross-verify a Node-signed token (jose, JS) using python-jose (criterion b)."""
    svc = EncryptionService(SECRET_KEY)
    signing_key = svc.jwt_signing_key
    decoded = jwt.decode(token, signing_key, algorithms=["HS256"])
    expected = JWT_CLAIMS
    if decoded != expected:
        print(f"MISMATCH: decoded={decoded} expected={expected}")
        sys.exit(1)
    print(f"OK: python-jose verified Node-signed token. Decoded claims: {decoded}")


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--verify-token":
        verify_node_token(sys.argv[2])
        return

    vectors = build_vectors()
    out_path = (
        Path(__file__).resolve().parents[2]
        / "backend"
        / "test"
        / "crypto-parity"
        / "vectors.json"
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(vectors, indent=2, sort_keys=True) + "\n")
    print(f"Wrote {out_path}")


if __name__ == "__main__":
    main()
