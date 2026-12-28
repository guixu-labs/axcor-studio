"""Local mTLS identity and explicitly directional trust for Axcor collaboration."""
import argparse
import hashlib
import ipaddress
import json
import os
import re
import secrets
import ssl
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

NAME = r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}"
IDENTITY_FIELDS = ("principalId", "agentId", "projectId", "endpoint", "certificate", "authority")


def endpoint_name(endpoint):
    address = urlsplit(endpoint)
    host = address.hostname
    if (not host or not re.fullmatch(r"https://[A-Za-z0-9.\[\]:-]+", endpoint)
            or endpoint.endswith(":") or address.port == 0):
        raise ValueError("Use an HTTPS origin without paths or credentials")
    try:
        return "IP:" + str(ipaddress.ip_address(host))
    except ValueError:
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,252}", host):
            raise ValueError("Invalid host") from None
        return "DNS:" + host


def fingerprint(card):
    # Pin the public metadata as well as the certificate exchanged out of band.
    if not all(re.fullmatch(NAME, card[key]) for key in IDENTITY_FIELDS[:3]):
        raise ValueError("Invalid user, agent or project name")
    if card["endpoint"]:
        endpoint_name(card["endpoint"])
    for pem in (card["certificate"], card["authority"]):
        if not re.fullmatch(r"-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n", pem):
            raise ValueError("Expected one PEM certificate")
        ssl.PEM_cert_to_DER_cert(pem)
    return hashlib.sha256("\n".join(card[k] for k in IDENTITY_FIELDS).encode()).hexdigest()


def read_card(file, expected=None):
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 16384:
        raise ValueError("Invalid identity file")
    card = json.loads(file.read_text(encoding="utf-8"))
    if expected is not None and fingerprint(card) != expected:
        raise ValueError("Identity fingerprint does not match")
    return card


def server_context(home, local):
    """Build fresh trust for each connection. A revoked grant cannot resume a TLS session."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.verify_mode = ssl.CERT_REQUIRED
    cert = home / "identity.pem"
    if cert.read_text(encoding="ascii") != local["certificate"]:
        raise ValueError("Local certificate changed")
    context.load_cert_chain(cert, home / "identity.key")
    # The local identity may only use the decision inbox. It is never a requester grant.
    context.load_verify_locations(cadata=local["authority"])
    grants = {ssl.PEM_cert_to_DER_cert(local["certificate"]): fingerprint(local)}
    for file in (home / "grants").glob("*.json"):
        card = read_card(file, file.stem)
        der = ssl.PEM_cert_to_DER_cert(card["certificate"])
        if der in grants or card["certificate"] == local["certificate"]:
            raise ValueError("Duplicate client certificate")
        context.load_verify_locations(cadata=card["authority"])
        grants[der] = file.stem
    return context, grants


def issue(home, directory, san):
    # Electron's TLS provider requires a CA trust anchor. Make a single-use issuer per identity.
    config = directory / "identity.cnf"
    config.write_text(
        "[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=" + secrets.token_hex(16)
        + "\n[issuer]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n"
        "subjectKeyIdentifier=hash\n[peer]\nbasicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=clientAuth,serverAuth\n"
        "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always" + san + "\n", encoding="ascii")

    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=directory, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    base = ("-newkey", "rsa:2048", "-nodes", "-sha256", "-config", config.name)
    openssl("req", "-x509", *base, "-extensions", "issuer", "-days", "366",
            "-subj", "/CN=Axcor-" + secrets.token_hex(16), "-keyout", "issuer.key", "-out", "issuer.pem")
    openssl("req", "-new", *base, "-keyout", str(home / "identity.key"), "-out", "identity.csr")
    openssl("x509", "-req", "-in", "identity.csr", "-CA", "issuer.pem", "-CAkey", "issuer.key",
            "-set_serial", "0x" + secrets.token_hex(16), "-sha256", "-days", "365",
            "-extfile", config.name, "-extensions", "peer", "-out", str(home / "identity.pem"))
    return (directory / "issuer.pem").read_text(encoding="ascii")


def initialize(home, args):
    card = dict(principalId=args.user, agentId=args.agent, projectId=args.project, endpoint=args.endpoint)
    if not all(re.fullmatch(NAME, card[key]) for key in IDENTITY_FIELDS[:3]):
        raise ValueError("Use short ASCII identifiers")
    san = "\nsubjectAltName=" + endpoint_name(args.endpoint) if args.endpoint else ""
    home.mkdir(mode=0o700, parents=True, exist_ok=False)
    for directory in ("contacts", "grants"):
        (home / directory).mkdir(mode=0o700)
    with tempfile.TemporaryDirectory() as directory:
        card["authority"] = issue(home, Path(directory), san)
    card["certificate"] = (home / "identity.pem").read_text(encoding="ascii")
    (home / "approval.key").write_bytes(secrets.token_bytes(32))
    (home / "identity.json").write_text(json.dumps(card) + "\n", encoding="utf-8")
    return fingerprint(card)


def configure(args):
    home = args.home.expanduser().absolute()
    if args.command == "init":
        return initialize(home, args)
    own = read_card(home / "identity.json")
    local_id = fingerprint(own)
    if args.command == "show":
        return local_id
    if not re.fullmatch("[a-f0-9]{64}", args.pin):
        raise ValueError("Enter the full fingerprint received via a trusted channel")
    outbound = args.command in ("connect", "forget")
    target = home / ("contacts" if outbound else "grants") / (args.pin + ".json")
    if args.command in ("forget", "revoke"):
        target.unlink()
        return args.pin
    public = read_card(args.identity, args.pin)
    if public["certificate"] == own["certificate"] or (outbound and not public["endpoint"]):
        raise ValueError("Expected another identity with a reachable destination")
    # Do not import any permission flags or private fields from an untrusted identity card.
    trusted = {name: public[name] for name in IDENTITY_FIELDS}
    if not outbound:
        trusted["allowRead"] = args.read
    with tempfile.NamedTemporaryFile(mode="w", dir=target.parent, delete=False) as temp:
        json.dump(trusted, temp)
    os.replace(temp.name, target)
    return args.pin


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", required=True, type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init")
    for field in ("user", "agent", "project"):
        init.add_argument("--" + field, required=True)
    init.add_argument("--endpoint", default="", help="Public HTTPS origin for receiving tasks")
    commands.add_parser("show")
    for command in ("connect", "allow", "revoke", "forget"):
        action = commands.add_parser(command)
        action.add_argument("--pin", required=True)
        if command in ("connect", "allow"):
            action.add_argument("identity", type=Path)
        if command == "allow":
            action.add_argument("--read", action="store_true")
    try:
        print(configure(parser.parse_args()))
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
        parser.error(str(error))
