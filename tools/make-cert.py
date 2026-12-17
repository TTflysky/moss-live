# 生成本地自签证书：手机访问局域网地址时，浏览器要求 HTTPS 才肯给麦克风。
# 证书里把本机所有 IPv4 和 localhost 都写进 SAN，换网络后重跑一次即可。
# 用法：python tools/make-cert.py
from __future__ import annotations

import datetime as dt
import ipaddress
import socket
import subprocess
import sys
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

ROOT = Path(__file__).resolve().parent.parent
CERT_DIR = ROOT / "server" / "certs"
CERT_FILE = CERT_DIR / "cert.pem"
KEY_FILE = CERT_DIR / "key.pem"


def local_ipv4() -> list[str]:
    """本机非回环 IPv4。用 PowerShell 取，避免依赖网卡枚举顺序。"""
    try:
        out = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "Get-NetIPAddress -AddressFamily IPv4 | "
                "Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' } | "
                "Select-Object -ExpandProperty IPAddress",
            ],
            capture_output=True,
            text=True,
            timeout=20,
        )
        ips = [line.strip() for line in out.stdout.splitlines() if line.strip()]
        if ips:
            return ips
    except Exception:
        pass
    try:
        host = socket.gethostbyname(socket.gethostname())
        if host and not host.startswith("127."):
            return [host]
    except Exception:
        pass
    return []


def build() -> None:
    ips = local_ipv4()
    hosts = ["localhost", socket.gethostname().lower()]
    if socket.gethostname().lower() not in (h.lower() for h in hosts):
        hosts.append(socket.gethostname().lower())

    san: list[x509.GeneralName] = [x509.DNSName(h) for h in dict.fromkeys(hosts)]
    san.append(x509.IPAddress(ipaddress.ip_address("127.0.0.1")))
    san.append(x509.IPAddress(ipaddress.ip_address("::1")))
    for ip in ips:
        try:
            san.append(x509.IPAddress(ipaddress.ip_address(ip)))
        except ValueError:
            continue

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "moss-live local"),
            x509.NameAttribute(NameOID.COMMON_NAME, ips[0] if ips else "localhost"),
        ]
    )
    now = dt.datetime.now(dt.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=397))
        .add_extension(x509.SubjectAlternativeName(san), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )

    CERT_DIR.mkdir(parents=True, exist_ok=True)
    CERT_FILE.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    KEY_FILE.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )

    print("证书已生成")
    print(f"  {CERT_FILE}")
    print(f"  {KEY_FILE}")
    print("覆盖地址：")
    for name in san:
        print(f"  - {name.value}")


if __name__ == "__main__":
    try:
        build()
    except Exception as exc:  # noqa: BLE001
        print(f"生成失败：{exc}", file=sys.stderr)
        sys.exit(1)
