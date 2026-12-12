"""Create the house's secrets: a private CA, the broker's TLS certificate,
one MQTT password per account, the command-signing keys and the broker's ACL.

    python -m app.security_setup --out ../secrets

Everything lands in one folder that is never committed (see .gitignore). Existing
secrets are kept unless --force is given, so restarting the stack does not
invalidate the keys the devices already have.
"""
from __future__ import annotations

import argparse
import datetime as dt
import ipaddress
import json
import os
import secrets
from pathlib import Path

from .security import generate_secrets, render_mosquitto_acl

BROKER_NAMES = ["broker", "localhost"]


def _write(path: Path, data: str | bytes, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data.encode() if isinstance(data, str) else data)
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def make_certificates(out: Path) -> None:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    now = dt.datetime.now(dt.timezone.utc)
    pem = serialization.Encoding.PEM
    nopass = serialization.NoEncryption()
    pkcs8 = serialization.PrivateFormat.PKCS8

    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Digital Twin Sentinel local CA")])
    ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name)
          .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
          .not_valid_before(now - dt.timedelta(minutes=5)).not_valid_after(now + dt.timedelta(days=730))
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
          .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True,
                                       content_commitment=False, key_encipherment=False, data_encipherment=False,
                                       key_agreement=False, encipher_only=False, decipher_only=False), critical=True)
          .sign(ca_key, hashes.SHA256()))

    key = ec.generate_private_key(ec.SECP256R1())
    san = [x509.DNSName(n) for n in BROKER_NAMES] + [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "broker")]))
            .issuer_name(ca_name).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - dt.timedelta(minutes=5)).not_valid_after(now + dt.timedelta(days=365))
            .add_extension(x509.SubjectAlternativeName(san), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(ca_key, hashes.SHA256()))

    _write(out / "certs" / "ca.crt", ca.public_bytes(pem), 0o644)
    _write(out / "certs" / "ca.key", ca_key.private_bytes(pem, pkcs8, nopass))
    _write(out / "certs" / "server.crt", cert.public_bytes(pem), 0o644)
    _write(out / "certs" / "server.key", key.private_bytes(pem, pkcs8, nopass))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", default="../secrets")
    parser.add_argument("--force", action="store_true", help="replace existing secrets")
    args = parser.parse_args()
    out = Path(args.out)
    accounts_file = out / "mqtt_accounts.json"

    if accounts_file.exists() and not args.force:
        data = json.loads(accounts_file.read_text(encoding="utf-8"))
        print(f"keeping existing secrets in {out}")
        fresh = generate_secrets()
        missing = [k for k in fresh if k not in data]  # e.g. a key added in a newer version
        if missing:
            data.update({k: fresh[k] for k in missing})
            _write(accounts_file, json.dumps(data, indent=2))
            print(f"added {', '.join(missing)}")
    else:
        data = generate_secrets()
        data["health"] = secrets.token_urlsafe(16)
        _write(accounts_file, json.dumps(data, indent=2))
        make_certificates(out)
        print(f"created a CA, the broker certificate and {len(data['mqtt'])} MQTT accounts in {out}")

    # The broker's files are always regenerated, so a new device or ACL rule takes effect.
    passwd = "".join(f"{user}:{pw}\n" for user, pw in data["mqtt"].items()) + f"health:{data['health']}\n"
    _write(out / "broker" / "passwd", passwd)  # plain text: the broker hashes it at start-up
    _write(out / "broker" / "acl", render_mosquitto_acl() + "\n")
    _write(out / "broker" / "health_password", data["health"] + "\n")


if __name__ == "__main__":
    main()
