# ML-DSA-65 certificates

Issue a pure ML-DSA-65 certificate with OpenSSL 3.5 or later, and check it before pointing `mongod` at the PEM. The RSA 2048 and P-384 recipes in [TLS/SSL commands](SSL%20commands.md) and [FIPS cert generation](FIPS%20cert%20generation.md) are the certificates a current `mongod` loads. This note is the successor procedure.

## Evaluation

[FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) (13 August 2024) approves three ML-DSA parameter sets. [NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final), final on 27 October 2026, Table 3 records them as:

| Parameter set | Classical strength | Security category |
| --- | --- | --- |
| ML-DSA-44 | 128 bits | 2 |
| ML-DSA-65 | 192 bits | 3 |
| ML-DSA-87 | 256 bits | 5 |

IR 8547 recommends ML-KEM-768 as the default key-establishment parameter set, "a large security margin at a reasonable performance cost." ML-KEM-768 is category 3, 192 bits. ML-DSA-65 is the signature parameter set at that same strength, so this procedure generates ML-DSA-65. IR 8547 does not publish a separate default for ML-DSA. A note on Table 3 says the ML-DSA-44 category falls to category 1 when the approved random bit generator has less than 192 bits of security.

FIPS 204 Table 2 sizes, measured on a certificate this OpenSSL wrote: the public key is 1,952 bytes and the signature is 3,309 bytes. The private seed is 32 bytes. `s_client` prints the public key as `ML-DSA-65, 15616 (bit)`. A leaf with the subject below is about 5.8 KB of DER and about 7.9 KB of PEM. A CA certificate is the same order of magnitude. The private key in seed form is a 128-byte PEM.

ML-DSA signs. It does not establish the TLS traffic key. IR 8547 treats TLS key establishment as the early priority, including hybrid ML-KEM, and leaves that guidance to the next revision of SP 800-52. The record cipher stays an AEAD suite. AES-128, AES-192, and AES-256 stay approved. On the OpenSSL 4.1.1 handshake below, the certificate signed with `mldsa65` while the group was `X25519MLKEM768` and the cipher was `TLS_AES_256_GCM_SHA384`.

[RFC 9881](https://www.rfc-editor.org/rfc/rfc9881.html) (October 2025) is the X.509 profile. The OID is `2.16.840.1.101.3.4.3.18` (`id-ml-dsa-65`). The AlgorithmIdentifier parameters are absent. The subject public key is the raw 1,952 bytes. The signature is pure ML-DSA over the DER-encoded TBSCertificate, with an empty context string. HashML-DSA stays out of the certificate. A composite certificate, one classical signature beside an ML-DSA signature, is a separate profile. This procedure issues the pure certificate RFC 9881 specifies.

The TLS 1.3 `signature_algorithms` code point `mldsa65` (`0x0905`) is in [draft-ietf-tls-mldsa](https://datatracker.ietf.org/doc/draft-ietf-tls-mldsa/). That draft is not an RFC. OpenSSL 4.1.1 already completes a handshake with it.

IR 8547 deprecates RSA, ECDSA, and EdDSA after 2030 and disallows them after 2035, at every approved size. For federal high value assets, high impact systems, and the other systems OMB Memorandum M-26-15 prioritises, post-quantum signatures are due by 31 December 2031. The general 2035 date does not move that earlier date. NSA CNSA 2.0 selects ML-DSA-87 for national security systems. This procedure follows the NIST category table. A hierarchy under CNSA 2.0 uses the same commands with `ML-DSA-87`.

The issuer here is a private CA. Membership and x.509 client certificates already come from a private CA, because a new public CA certificate has no `clientAuth`. See [FIPS cert generation](FIPS%20cert%20generation.md).

## What has to be true before mongod loads one

The commands need OpenSSL 3.5 or later. ML-DSA was added in OpenSSL 3.5. On macOS that is the Homebrew `openssl` on `PATH`. `/usr/bin/openssl` is LibreSSL and has no ML-DSA. Confirm the algorithm before issuing anything:

```bash
openssl version
openssl list -signature-algorithms | grep ML-DSA-65
```

A hit looks like `{ 2.16.840.1.101.3.4.3.18, id-ml-dsa-65, ML-DSA-65, MLDSA65 } @ default`. An empty grep means this OpenSSL cannot run the procedure.

`mongod` uses the platform TLS library: OpenSSL on Linux, SChannel on Windows, and Secure Transport on macOS. Generating the PEM with Homebrew OpenSSL does not make that library accept it.

Checked on this Mac on 3 December 2026, `mongod` 9.0.8 Enterprise (`otool` shows `Security.framework`). An RSA 2048 PEM reached `Waiting for connections` with `"ssl":"on"`. The ML-DSA-65 PEM, seed-only and seed-plus-expanded, stopped at startup:

```text
InvalidSSLConfiguration: Unable to load PEM from server.pk8: Failing importing certificate(s): Unknown format in import.
```

The code is 140. The refusal is the certificate. OpenSSL verifies that same file. Windows was not started. A Linux `mongod` imports the certificate when the OpenSSL it is linked against lists `ML-DSA-65`, which starts with OpenSSL 3.5. Importing the PEM is the first check. The handshake also needs `mldsa65` in that process's TLS signature-algorithm list.

`net.tls.FIPSMode` follows the validated module on that host. Homebrew OpenSSL does not put `mongod` into FIPS mode. A module can use ML-DSA under FIPS mode once its CMVP certificate lists the algorithm. Until then, a FIPS-mode `mongod` keeps the RSA 2048 or P-384 procedure.

### Linux, UBI 9

Checked on 3 December 2026 with the local image `mongodb/mongodb-enterprise-server:9.0.8-ubi9`. It is the same server build as the Mac binary, git `115a0fe2dcd8edd5bacd4557bd2e741a8e080665`, linked to OpenSSL 3.5.9 (`openssl-3.5.9-1.el9_9`). The image's `openssl list -signature-algorithms` includes `ML-DSA-65`, and `-provparam ml-dsa.output_formats=seed-only` writes the 128-byte seed PEM.

`mongod` loaded the seed-only bundle, logged the subject and issuer, and reached `Waiting for connections` with `"ssl":"on"`. An RSA 2048 PEM on the same image completed TLS 1.3 with `Peer signature type: rsa_pss_rsae_sha256` and `TLS_AES_256_GCM_SHA384`.

The ML-DSA listener then rejected the ClientHello with alert 40. `openssl s_server`, using the same certificate and the image's OpenSSL, reported `tls_choose_sigalg:no suitable signature algorithm` and `tls1_set_server_sigalgs:no shared signature algorithms`. RHEL's DEFAULT crypto policy is what that process loads. `/etc/crypto-policies/back-ends/opensslcnf.config` sets `SignatureAlgorithms` to ECDSA, Ed25519, Ed448, and RSA. `mldsa65` is absent there. `openssl list -tls-signature-algorithms` still prints `mldsa65`. That list is the library. The policy file is what TLS uses.

A lab `OPENSSL_CONF` that sets `SignatureAlgorithms = mldsa65:ECDSA+SHA256:rsa_pss_rsae_sha256` and `Groups = X25519:secp256r1` makes the same `mongod` finish the handshake. This file replaces the process OpenSSL config, including the distro policy, so it stays a proof rather than a host setting. With that process config:

- Host OpenSSL 4.1.1 `s_client` reported `Peer signature type: mldsa65`, `Verification: OK`, and `TLS_AES_256_GCM_SHA384`.
- `mongod` logged `Ingress TLS handshake complete`.
- mongosh 2.14.3 on this Mac, with `tlsCAFile` pointed at the lab CA, got `hello.ok` of 1.

An `s_client` in the same container with `OPENSSL_CONF` pointed back at `/etc/pki/tls/openssl.cnf` received alert 40. The client has to offer `mldsa65` as well. OpenSSL 4.1.1 on this Mac does. The UBI OpenSSL offers it once its policy list includes `mldsa65`.

## Issuing a private CA and a member certificate

OpenSSL 4's default private-key export stores the seed and the expanded key together, about 5.6 KB of PEM. RFC 9881's interoperable form is the 32-byte seed. `-provparam ml-dsa.output_formats=seed-only` writes that seed as PKCS#8. `openssl pkey -text` still expands it for display.

Pure ML-DSA has no external digest, so these commands omit `-sha256`. On OpenSSL 4.1.1, passing `-sha256` anyway leaves the signature algorithm `ML-DSA-65`.

`openssl req -x509` marks a self-signed certificate `CA:TRUE` unless `basicConstraints` says otherwise. The CA certificate below sets that on purpose. The member certificate is an end entity: `keyUsage` is `digitalSignature`, and `basicConstraints` is left unset. `-copy_extensions copy` keeps the subject alternative name and the extended key usage that were placed on the request. Without it, OpenSSL drops them.

The names match the other certificate notes. The subject alternative name has to list the names clients use. One certificate used for the server and for membership carries `serverAuth` and `clientAuth`. The example is valid for 397 days. The keys are unencrypted so a lab PEM can be read the way the `mlaunch` line in [TLS/SSL commands](SSL%20commands.md) reads `server.pk8`. Add `-aes256` to `genpkey` when the key must not sit in the clear, and set `certificateKeyFilePassword`. A Windows `mongod` rejects an encrypted PEM.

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

A single-host lab certificate can be self-signed. `basicConstraints` has to say `CA:FALSE`, or this command produces a CA. `net.tls.CAFile` still has to name a trust anchor. For this file, that anchor is the certificate itself.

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

## Reading the certificate

```bash
openssl verify -CAfile ca.crt server.crt
openssl verify -verbose -CAfile ca.crt -purpose sslserver server.crt
openssl verify -verbose -CAfile ca.crt -purpose sslclient server.crt
openssl x509 -in server.crt -noout -text
openssl pkey -in server.key -noout -text | head
```

`verify` prints `server.crt: OK` for the chain and for both purposes. In the text dump, both signature lines and the public-key algorithm say `ML-DSA-65`. The extended key usage lists TLS Web Server Authentication and TLS Web Client Authentication. Key usage is Digital Signature. The subject alternative name lists the names from the request. `pkey -text` shows a `seed:` of 32 bytes. A `CA:TRUE` line on the member certificate means the request was self-signed without the `CA:FALSE` constraint.

## Checking the handshake with OpenSSL

This check is OpenSSL talking to OpenSSL. It does not show that `mongod` loaded the PEM. Run the server in one shell:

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

A completed handshake on OpenSSL 4.1.1 includes:

```text
Peer signature type: mldsa65
Verification: OK
Protocol: TLSv1.3
Cipher: TLS_AES_256_GCM_SHA384
Negotiated TLS1.3 group: X25519MLKEM768
```

`Peer signature type: mldsa65` and `Verification: OK` are the certificate result. The group is the key establishment, and the cipher is the record AEAD. On this OpenSSL the default group is the hybrid `X25519MLKEM768`.

## Pointing mongod at the bundle

The configuration has the same shape as the FIPS procedure. `CAFile` is required. A TLS listener with no trust anchor fails startup with `InvalidOptions` ([SERVER-72839](https://jira.mongodb.org/browse/SERVER-72839)).

```yaml
net:
    tls:
        mode: requireTLS
        certificateKeyFile: /path/to/server.pk8
        CAFile: /path/to/ca.crt
```

A binary that imported the certificate logs `Waiting for connections` with `ssl: on`. mongod 9.0.8 Enterprise on this Mac logs code 140, `InvalidSSLConfiguration`, and does not listen. The UBI 9 build imports the same PEM and listens. The handshake completes once the process OpenSSL config includes `mldsa65`, as in the Linux section above. On this Mac, `certificateKeyFile` stays on the RSA 2048 or P-384 bundle.
