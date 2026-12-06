import base64
import json

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from rolearch_worker.google_index import SCOPE, TOKEN_URL, signed_assertion


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def test_signed_assertion_is_a_valid_rs256_jwt():
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    key = {"client_email": "indexer@example.iam.gserviceaccount.com", "private_key": pem, "private_key_id": "k1"}
    header, claims, signature = signed_assertion(key, now=1_800_000_000).split(".")
    assert json.loads(_unb64(header)) == {"alg": "RS256", "typ": "JWT", "kid": "k1"}
    c = json.loads(_unb64(claims))
    assert c == {"iss": key["client_email"], "scope": SCOPE, "aud": TOKEN_URL, "iat": 1_800_000_000, "exp": 1_800_003_600}
    # Raises if the signature doesn't match.
    private.public_key().verify(_unb64(signature), f"{header}.{claims}".encode(), padding.PKCS1v15(), hashes.SHA256())
