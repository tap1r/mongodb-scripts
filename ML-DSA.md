# Enabling ML-DSA-65

Issue a pure ML-DSA-65 certificate and get a TLS handshake to use it. The parameter set is [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final). The transition is [NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final). The certificate profile is [RFC 9881](https://www.rfc-editor.org/rfc/rfc9881.html). The TLS name `mldsa65` is still [draft-ietf-tls-mldsa](https://datatracker.ietf.org/doc/draft-ietf-tls-mldsa/).

This guide generates ML-DSA-65 and follows the NIST category table. NSA CNSA 2.0 selects ML-DSA-87 for national security systems. A hierarchy under CNSA 2.0 uses the same commands with `ML-DSA-87`. A current `mongod` still loads the RSA 2048 and P-384 bundles in [TLS/SSL commands](SSL%20commands.md) and [FIPS cert generation](FIPS%20cert%20generation.md). Switch `certificateKeyFile` to this PEM once the platform in the table can import it.

Membership certificates come from a private CA. See [FIPS cert generation](FIPS%20cert%20generation.md).

## Where you are

Checked 3 December 2026.

| Place | What happens | What you do |
| --- | --- | --- |
| OpenSSL 3.5 or later, talking to itself | The handshake completes. Look for `Peer signature type: mldsa65` and `Verification: OK`. | Issue the certificate and run the OpenSSL check below. |
| Linux `mongod` 9.0.8, image `mongodb/mongodb-enterprise-server:9.0.8-ubi9`, OpenSSL 3.5.9 | The PEM loads. The process reaches `Waiting for connections` with `ssl: on`. The DEFAULT crypto policy then rejects the handshake with alert 40. | Add `mldsa65` to that process's signature list. The log then says `Ingress TLS handshake complete`. |
| macOS `mongod` 9.0.8 Enterprise | Startup stops with code 140, before listen. Secure Transport reports `Unknown format in import`. Seed-only and seed-plus-expanded PEMs fail the same way. | Keep `certificateKeyFile` on the RSA 2048 or P-384 bundle. |
| FIPS-mode `mongod` | The validated module does not list ML-DSA yet. Homebrew OpenSSL does not put `mongod` into FIPS mode. | Keep generating RSA 2048 or P-384. |
| Windows `mongod` | Not started. The binary uses SChannel. | Treat it as untested. Use an unencrypted key. Windows already rejects an encrypted PEM. |

## Issue the certificate

You need OpenSSL 3.5 or later. On macOS that is the Homebrew `openssl` on `PATH`. `/usr/bin/openssl` is LibreSSL and has no ML-DSA.

```bash
openssl version
openssl list -signature-algorithms | grep ML-DSA-65
```

A hit looks like `{ 2.16.840.1.101.3.4.3.18, id-ml-dsa-65, ML-DSA-65, MLDSA65 } @ default`. An empty grep means stop.

`-provparam ml-dsa.output_formats=seed-only` writes the 32-byte seed. OpenSSL 3.5.9 on the UBI image accepts that flag. Leave `-sha256` off. ML-DSA has no external digest.

Two flags are easy to miss. `openssl req -x509` marks the certificate `CA:TRUE` unless `basicConstraints` says otherwise. The CA below sets `CA:TRUE` on purpose. A self-signed lab certificate has to say `CA:FALSE`. The member certificate leaves the constraint unset. `-copy_extensions copy` keeps the subject alternative name and the extended key usage from the request. Without it, OpenSSL drops both.

The names match the other certificate notes. One certificate used as server and membership carries `serverAuth` and `clientAuth`. The example is valid for 397 days. The keys below are unencrypted so a lab bundle can be read the way the `mlaunch` line in [TLS/SSL commands](SSL%20commands.md) reads `server.pk8`. Add `-aes256` to `genpkey` when the key must not sit in the clear, and set `certificateKeyFilePassword`.

```bash
openssl genpkey -algorithm ML-DSA-65 \
  -provparam ml-dsa.output_formats=seed-only \
  -out ca.key

openssl req -new -x509 \
  -key ca.key \
  -out ca.crt \
  -days 397 \
  -subj "/C=US/ST=New York/L=New York/O=MongoDB, Inc./OU=Technical Services/CN=MongoDB Lab CA" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"

openssl genpkey -algorithm ML-DSA-65 \
  -provparam ml-dsa.output_formats=seed-only \
  -out server.key

openssl req -new \
  -key server.key \
  -out server.csr \
  -subj "/C=US/ST=New York/L=New York/O=MongoDB, Inc./OU=Technical Services/CN=*.mongodb.com" \
  -addext "subjectAltName=DNS:*.mongodb.com,DNS:*.mongodb.net,IP:127.0.0.1,IP:::1,IP:192.0.2.1" \
  -addext "extendedKeyUsage=serverAuth,clientAuth" \
  -addext "keyUsage=critical,digitalSignature"

openssl x509 -req \
  -in server.csr \
  -CA ca.crt \
  -CAkey ca.key \
  -days 397 \
  -copy_extensions copy \
  -out server.crt

cat server.key server.crt > server.pk8
```

`.pk8` is a PEM bundle. The private key comes first, then the server certificate, then any intermediates. `ca.crt` is `net.tls.CAFile`. A client certificate is the same request with `extendedKeyUsage=clientAuth` and a subject that x.509 authentication will use as the user name.

A single-host lab can be self-signed. `CAFile` still has to name a trust anchor. For this file, that anchor is the certificate itself.

```bash
openssl genpkey -algorithm ML-DSA-65 \
  -provparam ml-dsa.output_formats=seed-only \
  -out server.key

openssl req -new -x509 \
  -key server.key \
  -out server.crt \
  -days 397 \
  -subj "/C=US/ST=New York/L=New York/O=MongoDB, Inc./OU=Technical Services/CN=localhost" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=serverAuth,clientAuth" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1"

cat server.key server.crt > server.pk8
```

**Pass:** `openssl verify` prints `server.crt: OK`, and the text dump says `ML-DSA-65`.

**Fail:** the member certificate says `CA:TRUE`, or the subject alternative name is missing.

## Read it back

```bash
openssl verify -CAfile ca.crt server.crt
openssl verify -verbose -CAfile ca.crt -purpose sslserver server.crt
openssl verify -verbose -CAfile ca.crt -purpose sslclient server.crt
openssl x509 -in server.crt -noout -text
openssl pkey -in server.key -noout -text | head
```

**Pass:** `server.crt: OK` for the chain and for both purposes. The signature lines say `ML-DSA-65`. Extended key usage lists server and client authentication. `pkey -text` shows a `seed:`.

**Fail:** `CA:TRUE` on a certificate that should be an end entity. The self-signed command was missing `CA:FALSE`.

## Prove the certificate

This check is OpenSSL talking to OpenSSL. A pass here is the certificate. Loading it in `mongod` is the next section. Run the server in one shell:

```bash
openssl s_server \
  -accept 127.0.0.1:18443 \
  -cert server.crt \
  -key server.key \
  -tls1_3
```

And the client in another:

```bash
openssl s_client \
  -connect 127.0.0.1:18443 \
  -CAfile ca.crt \
  -tls1_3 \
  -verify_return_error \
  < /dev/null
```

**Pass**, on OpenSSL 4.1.1:

```text
Peer signature type: mldsa65
Verification: OK
Protocol: TLSv1.3
Cipher: TLS_AES_256_GCM_SHA384
Negotiated TLS1.3 group: X25519MLKEM768
```

The first two lines are the certificate. The group and the cipher are the rest of the handshake. On this OpenSSL the default group is `X25519MLKEM768`.

**Fail:** alert 40, or `no suitable signature algorithm`. The certificate can still be fine. On UBI 9 that message is the crypto policy, below.

## Point mongod at the bundle

`CAFile` is required. A TLS listener with no trust anchor fails startup with `InvalidOptions` ([SERVER-72839](https://jira.mongodb.org/browse/SERVER-72839)).

```yaml
net:
    tls:
        mode: requireTLS
        certificateKeyFile: /path/to/server.pk8
        CAFile: /path/to/ca.crt
```

**Pass:** `Waiting for connections` with `ssl: on`, then `Ingress TLS handshake complete`. `s_client` shows `Peer signature type: mldsa65`. mongosh 2.14.3 on this Mac returned `hello.ok` of 1.

**Fail, this Mac:**

```text
InvalidSSLConfiguration: Unable to load PEM from server.pk8: Failing importing certificate(s): Unknown format in import.
```

Code 140. There is no listener. Keep the RSA or P-384 bundle.

**Fail, UBI 9 default policy:** the listener is up, and the client gets alert 40. `openssl s_server` on that image says `tls_choose_sigalg:no suitable signature algorithm`. TLS reads `SignatureAlgorithms` from `/etc/crypto-policies/back-ends/opensslcnf.config`. That line lists ECDSA, Ed25519, Ed448, and RSA. `openssl list -tls-signature-algorithms` still prints `mldsa65`. An RSA PEM on the same image completes TLS 1.3 with `rsa_pss_rsae_sha256`.

Give that one process a config that offers `mldsa65`. Point `OPENSSL_CONF` at it when you start `mongod`. The file replaces the process OpenSSL config, including the distro policy, so it is a lab proof.

```ini
openssl_conf = openssl_init

[openssl_init]
providers = provider_sect
ssl_conf = ssl_sect

[provider_sect]
default = default_sect

[default_sect]
activate = 1

[ssl_sect]
system_default = system_default_sect

[system_default_sect]
SignatureAlgorithms = mldsa65:ECDSA+SHA256:rsa_pss_rsae_sha256
Groups = X25519:secp256r1
```

With that process config, this image logged `Ingress TLS handshake complete`. A client that still loads `/etc/pki/tls/openssl.cnf` gets alert 40. The client offers `mldsa65` as well. OpenSSL 4.1.1 on this Mac does.
