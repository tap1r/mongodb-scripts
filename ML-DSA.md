# ML-DSA-65 certificates

Issue a pure ML-DSA-65 certificate with OpenSSL 3.5 or later, then check it before pointing `mongod` at the PEM. The RSA 2048 and P-384 recipes in [TLS/SSL commands](SSL%20commands.md) and [FIPS cert generation](FIPS%20cert%20generation.md) are what a current `mongod` loads. This note is the successor procedure.

## Highlights

- **ML-DSA-65 is the size to generate.** [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) approves three sets. [NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final) (27 October 2026), Table 3, records ML-DSA-65 as category 3, 192 bits. That is the same category as ML-KEM-768, which IR 8547 names as the default key-establishment set. IR 8547 publishes no separate ML-DSA default.
- **OpenSSL can issue it and two OpenSSL processes can finish a handshake.** On OpenSSL 4.1.1 the pass lines are `Peer signature type: mldsa65` and `Verification: OK`. The public key is 1,952 bytes and the signature is 3,309 bytes ([FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) Table 2, measured here). The private seed is 32 bytes, 128 bytes as PEM.
- **Linux mongod 9.0.8 can load the PEM.** Image `mongodb/mongodb-enterprise-server:9.0.8-ubi9`, same git revision as the Mac binary (`115a0fe2dcd8edd5bacd4557bd2e741a8e080665`), OpenSSL 3.5.9. It logged the subject and reached `Waiting for connections` with `"ssl":"on"`.
- **With `mldsa65` in that process's signature list, the handshake finishes.** `mongod` logged `Ingress TLS handshake complete`. mongosh 2.14.3 on this Mac returned `hello.ok` of 1.

ML-DSA signs the certificate. It does not choose the TLS traffic key. On the OpenSSL 4.1.1 handshake the group was `X25519MLKEM768` and the record cipher was `TLS_AES_256_GCM_SHA384`. AES-128, AES-192, and AES-256 stay approved. The X.509 profile is [RFC 9881](https://www.rfc-editor.org/rfc/rfc9881.html): OID `2.16.840.1.101.3.4.3.18`, parameters absent, raw public key, pure ML-DSA, empty context. The TLS code point `mldsa65` (`0x0905`) is still [draft-ietf-tls-mldsa](https://datatracker.ietf.org/doc/draft-ietf-tls-mldsa/).

| Parameter set | Classical strength | Security category | When it is the one to generate |
| --- | --- | --- | --- |
| ML-DSA-44 | 128 bits | 2, or 1 if the random bit generator is under 192 bits | Smaller certificates, when category 2 is enough |
| ML-DSA-65 | 192 bits | 3 | This procedure. Pairs with the ML-KEM-768 default |
| ML-DSA-87 | 256 bits | 5 | CNSA 2.0 national security systems. Same commands, algorithm name `ML-DSA-87` |

IR 8547 deprecates RSA, ECDSA, and EdDSA after 2030 and disallows them after 2035, at every approved size. Federal high value assets and high impact systems owe post-quantum signatures by 31 December 2031 (OMB M-26-15). The issuer in this procedure is a private CA. Membership certificates need `clientAuth`, and a new public CA certificate has none. See [FIPS cert generation](FIPS%20cert%20generation.md).

## Failures

Checked 3 December 2026.

- **macOS mongod does not start.** mongod 9.0.8 Enterprise links Secure Transport. The PEM that OpenSSL verifies is refused before listen, seed-only and seed-plus-expanded alike. An RSA 2048 PEM on the same binary reached `Waiting for connections`.

  ```text
  InvalidSSLConfiguration: Unable to load PEM from server.pk8: Failing importing certificate(s): Unknown format in import.
  ```

  Code 140. On this Mac, `certificateKeyFile` stays on the RSA 2048 or P-384 bundle.

- **UBI 9 listens, then the handshake dies.** The same Enterprise build imports the PEM and logs `Waiting for connections`. The ClientHello is rejected with alert 40. `openssl s_server` on that image's OpenSSL 3.5.9 says `tls_choose_sigalg:no suitable signature algorithm`. RHEL's DEFAULT crypto policy is the cause. `/etc/crypto-policies/back-ends/opensslcnf.config` lists ECDSA, Ed25519, Ed448, and RSA. `mldsa65` is missing there. `openssl list -tls-signature-algorithms` still prints `mldsa65`. That line is the library. The policy file is what TLS uses. An RSA PEM on the same image completed TLS 1.3 with `rsa_pss_rsae_sha256`.

- **A client on the stock UBI policy fails the same way.** With `OPENSSL_CONF` pointed at `/etc/pki/tls/openssl.cnf`, `s_client` received alert 40. The client has to offer `mldsa65`. OpenSSL 4.1.1 on this Mac does.

- **FIPS mode stays on the old procedure.** `net.tls.FIPSMode` follows the validated module. Homebrew OpenSSL does not put `mongod` into FIPS mode. Use ML-DSA there once the module's CMVP certificate lists it. Until then, generate RSA 2048 or P-384.

- **Windows was not started.** mongod there uses SChannel. An encrypted PEM is already rejected on Windows. These lab keys are unencrypted.

## What to do

1. Confirm OpenSSL 3.5 or later and that `ML-DSA-65` is listed. On macOS that is the Homebrew `openssl` on `PATH`. `/usr/bin/openssl` is LibreSSL and has no ML-DSA.
2. Issue the private CA and the member certificate below.
3. Read the certificate. Both signature lines say `ML-DSA-65`, and both purposes verify.
4. Finish an OpenSSL-to-OpenSSL handshake. That proves the certificate. It does not prove `mongod` loaded it.
5. Point `mongod` at the bundle only after the platform can import it. On this Mac, stop at step 4. On UBI 9, add `mldsa65` to the process signature list, then expect `Ingress TLS handshake complete`.

```bash
openssl version
openssl list -signature-algorithms | grep ML-DSA-65
```

A hit looks like `{ 2.16.840.1.101.3.4.3.18, id-ml-dsa-65, ML-DSA-65, MLDSA65 } @ default`. An empty grep means stop. This OpenSSL cannot issue the certificate.

## Issue the certificate

**Pass:** `openssl verify` prints `server.crt: OK`, and the text dump says `ML-DSA-65`.

**Fail:** the member certificate says `CA:TRUE`. `openssl req -x509` does that unless `basicConstraints` says otherwise. The CA below sets it on purpose. The member certificate leaves it unset. A self-signed lab certificate has to say `CA:FALSE`.

**Fail:** the member certificate has no subject alternative name. `-copy_extensions copy` keeps the name and the extended key usage from the request. Without it, OpenSSL drops them.

The names match the other certificate notes. One certificate used as server and membership carries `serverAuth` and `clientAuth`. The example is valid for 397 days. The key is the 32-byte seed (`-provparam ml-dsa.output_formats=seed-only`). OpenSSL 3.5.9 on the UBI image accepts that flag. `openssl pkey -text` still expands the seed for display. Pure ML-DSA has no external digest, so these commands omit `-sha256`. Passing `-sha256` on OpenSSL 4.1.1 still leaves the signature algorithm `ML-DSA-65`.

Add `-aes256` to `genpkey` when the key must not sit in the clear, and set `certificateKeyFilePassword`. The keys below are unencrypted so a lab bundle can be read the way the `mlaunch` line in [TLS/SSL commands](SSL%20commands.md) reads `server.pk8`.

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

A single-host lab can be self-signed. `net.tls.CAFile` still has to name a trust anchor. For this file, that anchor is the certificate itself.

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

## Read it back

```bash
openssl verify -CAfile ca.crt server.crt
openssl verify -verbose -CAfile ca.crt -purpose sslserver server.crt
openssl verify -verbose -CAfile ca.crt -purpose sslclient server.crt
openssl x509 -in server.crt -noout -text
openssl pkey -in server.key -noout -text | head
```

**Pass:** `server.crt: OK` for the chain and for both purposes. Both signature lines and the public-key algorithm say `ML-DSA-65`. Extended key usage lists TLS Web Server Authentication and TLS Web Client Authentication. Key usage is Digital Signature. The subject alternative name lists the names from the request. `pkey -text` shows a `seed:` of 32 bytes.

**Fail:** `CA:TRUE` on the member certificate. The request was self-signed without `CA:FALSE`.

## Prove it with OpenSSL

This is OpenSSL talking to OpenSSL. A pass here still leaves the `mongod` checks below to do. Run the server in one shell:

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

`Peer signature type: mldsa65` and `Verification: OK` are the certificate. The group is the key establishment. The cipher is the record. On this OpenSSL the default group is the hybrid `X25519MLKEM768`.

**Fail:** alert 40, or `no suitable signature algorithm`. On UBI 9 that is the DEFAULT crypto policy, described under Failures. The certificate can still be fine.

## Point mongod at the bundle

`CAFile` is required. A TLS listener with no trust anchor fails startup with `InvalidOptions` ([SERVER-72839](https://jira.mongodb.org/browse/SERVER-72839)).

```yaml
net:
    tls:
        mode: requireTLS
        certificateKeyFile: /path/to/server.pk8
        CAFile: /path/to/ca.crt
```

**Pass:** `Waiting for connections` with `ssl: on`, then `Ingress TLS handshake complete`. `s_client` shows `Peer signature type: mldsa65`.

**Fail, this Mac:** code 140, `Unknown format in import`, and no listener. Keep the RSA or P-384 bundle.

**Fail, UBI 9 default policy:** the listener is up, and the client gets alert 40. The lab fix is a process `OPENSSL_CONF` that sets `SignatureAlgorithms = mldsa65:ECDSA+SHA256:rsa_pss_rsae_sha256` and `Groups = X25519:secp256r1`. That file replaces the process OpenSSL config, including the distro policy, so it is a proof and not a setting to leave on a host. With it, this image logged `Ingress TLS handshake complete`, and mongosh 2.14.3 returned `hello.ok` of 1.
