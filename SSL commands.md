# Uber list of useful OpenSSL commands

## **Crypto health check**

* **Update OpenSSL (OSX)**

  `brew upgrade openssl` tracks the Homebrew `openssl` formula, which is OpenSSL 4.

  ```bash
  brew update && brew upgrade openssl
  ```

* **Update OpenSSL (Linux)**

  The package upgrade stays on the distribution's OpenSSL. Current RHEL and Ubuntu LTS ship OpenSSL 3. Fedora 45 and the Ubuntu development release ship OpenSSL 4.

  ```bash
  # Fedora / RHEL
  sudo dnf upgrade openssl
  # Debian / Ubuntu
  sudo apt-get upgrade openssl
  ```

* **CA trust store update (Linux)**

  Debian and Ubuntu:

  ```bash
  sudo update-ca-certificates --fresh
  ```

  Fedora and RHEL:

  ```bash
  sudo update-ca-trust
  ```

  OpenSSL 4 has no `c_rehash` script. `openssl rehash` hashes a certificate directory.

## **Using certificates with MongoDB**

* **_mlaunch_ tips for _clusterauth_**

  ```bash
  mlaunch init --replicaset --hostname localhost --tlsMode preferTLS --tlsCAFile server.pk8 --tlsClusterFile server.pk8 --tlsCertificateKeyFile server.pk8 --auth
  ```

* **FIPS compliance**

  Restart the _`mongod`_ and look for _`FIPS 140-2 mode activated`_ in _`mongod.log`_. The line _`digital envelope routines:EVP_DigestInit_ex:disabled for fips`_ means the module refused a digest. A SHA-1 or MD5 signature is one cause. The certificate procedure is in [FIPS cert generation](FIPS%20cert%20generation.md).

## **Generating common use certificates**

These commands are OpenSSL 3 and OpenSSL 4. On macOS run the Homebrew `openssl` on `PATH`. It is OpenSSL 4. `/usr/bin/openssl` is LibreSSL and rejects `-noenc`. These keys are unencrypted (`-noenc`) so the mlaunch line above can read `server.pk8`. The encrypted form (`-aes256`), the CA rules, and `certificateKeyFilePassword` are in [FIPS cert generation](FIPS%20cert%20generation.md). `-sha256` is explicit. The private key comes first in the bundle, then the certificate.

An ML-DSA-65 private CA and member certificate, for OpenSSL 3.5 and later, is in [ML-DSA](ML-DSA.md). The RSA and P-384 bundles below are the ones `certificateKeyFile` uses with the platform TLS library on current `mongod` builds.

`openssl req -x509` marks these certificates `CA:TRUE` unless `basicConstraints` says otherwise. The `mlaunch` line above uses the same file as `tlsCAFile`, so that certificate is the trust anchor. A member certificate that is not the trust anchor sets `CA:FALSE`, as in [ML-DSA](ML-DSA.md).

* **Self-signed RSA certificate (PKCS#8, SAN, EKU)**

  ```bash
  openssl req \
    -newkey rsa:2048 \
    -x509 \
    -sha256 \
    -days 397 \
    -noenc \
    -subj "/C=US/ST=New York/L=New York/O=MongoDB, Inc./OU=Technical Services/CN=*.mongodb.com" \
    -addext "subjectAltName=DNS:*.mongodb.com,DNS:*.mongodb.net,IP:127.0.0.1,IP:::1,IP:192.0.2.1" \
    -addext "extendedKeyUsage=serverAuth,clientAuth" \
    -keyout private.key \
    -out server.crt

  cat private.key server.crt > server.pk8

  openssl x509 -in server.pk8 -noout -text | grep "Subject:\|X509v3\ Subject\ Alternative\ Name:\|DNS:\|IP\ Address:\|X509v3\ Extended\ Key\ Usage:\|TLS\ Web\ Server\ Authentication\|TLS\ Web\ Client\ Authentication"
  ```

* **Self-signed P-384 certificate (PKCS#8, SAN, EKU)**

  ```bash
  openssl req \
    -x509 \
    -newkey ec:<(openssl ecparam -name secp384r1) \
    -sha256 \
    -days 397 \
    -noenc \
    -subj "/C=US/ST=New York/L=New York/O=MongoDB, Inc./OU=Technical Services/CN=*.mongodb.com" \
    -addext "subjectAltName=DNS:*.mongodb.com,DNS:*.mongodb.net,IP:127.0.0.1,IP:::1,IP:192.0.2.1" \
    -addext "extendedKeyUsage=serverAuth,clientAuth" \
    -keyout private.key \
    -out server.crt

  cat private.key server.crt > server.pk8

  openssl x509 -in server.pk8 -noout -text | grep "Subject:\|X509v3\ Subject\ Alternative\ Name:\|DNS:\|IP\ Address:\|X509v3\ Extended\ Key\ Usage:\|TLS\ Web\ Server\ Authentication\|TLS\ Web\ Client\ Authentication"
  ```

## **Certificate format conversion**

* **PEM to PFX/P12 (_`PKCS#12`_)** (suitable for Microsoft Windows)

  ```bash
  openssl pkcs12 -export -in cert.pem -out cert.p12 -name "My Certificate"
  ```

  -or-

  ```bash
  openssl pkcs12 -export -in cert.pem -out cert.p12 -name "My Certificate bundle" -certfile ca.pem
  ```

* **DER to PEM**

  ```bash
  openssl x509 -inform der -in cert.der -out cert.pem
  ```

* **PEM to DER**

  ```bash
  openssl x509 -in cert.pem -outform der -out cert.der
  ```

* **PKCS#1 key to encrypted PKCS#8**

  `openssl pkcs8` reads a key, not a certificate bundle. Do not pass `-nocrypt` together with `-v2`. `-nocrypt` wins, and the output key is not encrypted. The wrap leaves the certificate signature as it is.

  ```bash
  openssl pkcs8 -topk8 -v2 aes-256-cbc -in cert.key -out cert.pk8.key

  cat cert.pk8.key cert.crt > cert.pk8
  ```

* **PFX/P12 (_`PKCS#12`_) to a PKCS#8 key**

  OpenSSL 3 and OpenSSL 4 write this key as PKCS#8. `-noenc` is the current spelling. `-nodes` is still accepted.

  ```bash
  openssl pkcs12 -in cert.p12 -nocerts -noenc -out cert.pem
  ```

## Atlas CA (Let's Encrypt and Google Trust Services)

Atlas signs cluster certificates with Let's Encrypt and Google Trust Services at the same time. Trust the roots, not an intermediate. The DST Root CA X3 / Let's Encrypt X3 chain expired in 2021.

A current JRE trust store already has these roots (Java 7u391 / 8u381 and later, and builds after 18 July 2023). Import them only into a custom trust store that does not use the JRE `cacerts`. GTS Root R3 and R4 are what Atlas uses for TLS 1.3. R1, R2, and ISRG Root X1 are still required. See the [Atlas security FAQ](https://www.mongodb.com/docs/atlas/reference/faq/security/).

```bash
curl -fsSL -o isrgrootx1.pem https://letsencrypt.org/certs/isrgrootx1.pem
curl -fsSL -o gtsr1.pem https://pki.goog/repo/certs/gtsr1.pem
curl -fsSL -o gtsr2.pem https://pki.goog/repo/certs/gtsr2.pem
curl -fsSL -o gtsr3.pem https://pki.goog/repo/certs/gtsr3.pem
curl -fsSL -o gtsr4.pem https://pki.goog/repo/certs/gtsr4.pem

keytool -importcert -noprompt -trustcacerts -file isrgrootx1.pem -keystore /path/to/keystore.jks -alias "ISRG Root X1"
keytool -importcert -noprompt -trustcacerts -file gtsr1.pem -keystore /path/to/keystore.jks -alias "GTS Root R1"
keytool -importcert -noprompt -trustcacerts -file gtsr2.pem -keystore /path/to/keystore.jks -alias "GTS Root R2"
keytool -importcert -noprompt -trustcacerts -file gtsr3.pem -keystore /path/to/keystore.jks -alias "GTS Root R3"
keytool -importcert -noprompt -trustcacerts -file gtsr4.pem -keystore /path/to/keystore.jks -alias "GTS Root R4"
```

## Atlas CA (legacy DigiCert CA)

Historical. Atlas no longer serves this chain.

Acquire the Digicert Root ([DigiCert Global Root CA](https://dl.cacerts.digicert.com/DigiCertGlobalRootCA.crt)) and Intermediate CA ([DigiCert SHA2 Secure Server CA](https://dl.cacerts.digicert.com/DigiCertSHA2SecureServerCA.crt)) certificates employed by Atlas.

Convert Digicert DER to PEM for convenience:

```bash
openssl x509 -inform der -in DigiCertGlobalRootCA.crt -out DigiCertGlobalRootCA.pem
openssl x509 -inform der -in DigiCertSHA2SecureServerCA.crt -out DigiCertSHA2SecureServerCA.pem
```

## **Reading certificate attributes and validation testing**

### PEM file tests

* **Get full certificate dump from PEM file**

  ```bash
  openssl x509 -in cert.pem -text -noout
  ```

* **Get certificate attribute vitals from PEM file**

  ```bash
  openssl x509 -in cert.pem -noout -subject -issuer -serial -dates -fingerprint -purpose
  ```

* **Get certificate SAN and EKU attributes from PEM file**

  ```bash
  openssl x509 -in cert.pem -noout -text | grep "Subject:\|X509v3\ Subject\ Alternative\ Name:\|DNS:\|IP\ Address:\|X509v3\ Extended\ Key\ Usage:\|TLS\ Web\ Server\ Authentication\|TLS\ Web\ Client\ Authentication"
  ```

### TLS server tests

* **Get full certificate dump from TLS server**

  ```bash
  openssl s_client -connect host.mongodb.net:27017 < /dev/null | openssl x509 -text
  ```

* **Get certificate attribute vitals from TLS server**

  ```bash
  openssl s_client -connect host.mongodb.net:27017 < /dev/null | openssl x509 -noout -subject -issuer -serial -dates -fingerprint -purpose
  ```

* **Get certificate SAN and EKU attributes from TLS server**

  ```bash
  openssl s_client -connect host.mongodb.net:27017 < /dev/null | openssl x509 -noout -text | grep "subject=\|Subject:\|X509v3\ Subject\ Alternative\ Name:\|DNS:\|IP\ Address:\|X509v3\ Extended\ Key\ Usage:\|TLS\ Web\ Server\ Authentication\|TLS\ Web\ Client\ Authentication"
  ```

### Certificate validation tests

* **Verify a certificate PEM against the CA**

  ```bash
  openssl verify -CAfile ca.pem cert.pem
  ```

* **Verify the server certificate against the CA via TLS**

  `openssl verify` needs a PEM. `openssl x509 -text` is a text dump, so do not pipe that into `verify`.

  ```bash
  openssl s_client -connect host.mongodb.net:27017 < /dev/null 2>/dev/null \
    | openssl x509 -outform PEM > /tmp/server.pem
  openssl verify -CAfile ca.pem /tmp/server.pem
  ```

* **Verify CA root chain from PEM files**

  ```bash
  openssl verify -CAfile RootCA.pem -untrusted IntermediateCA.pem cert.pem
  ```

## **Cipher handshaking tests against TLS server**

A printed suite is a handshake that completed. [SP 800-52 Rev. 2](https://csrc.nist.gov/pubs/sp/800/52/r2/final) (August 2019) is the TLS guideline still in force, and it disallows TLS 1.0 and TLS 1.1 on government-only servers. Section 3.1 requires servers to support TLS 1.3 as of 1 January 2024. Support TLS 1.3, and keep TLS 1.2 where a client still needs it.

```yaml
net:
    tls:
        disabledProtocols: TLS1_0,TLS1_1
```

TLS 1.2 and TLS 1.3 stay enabled. The gRPC listener ignores `tlsDisabledProtocols`. See [gRPC](gRPC.md).

On 19 November 2026 NIST [decided to revise it](https://csrc.nist.gov/News/2026/nist-will-revise-tls-guidelines). The draft is not published, and that announcement sets no deadline. The revision will not generally allow TLS 1.0 or TLS 1.1, will say that servers may support TLS 1.2, and will deprecate or disallow TLS 1.2 suites that use SHA-1, DSA, static key exchange, or RSA key exchange. Symmetric encryption has to be AEAD, at a 128-bit minimum. ECDHE with AES-GCM stays inside that floor, and so do the TLS 1.3 AEAD suites. AES-128 stays approved ([NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final), 27 October 2026). The CPU cost of those record ciphers, and which suite to offer, is in [Cipher analysis](Cipher%20analysis.md).

* **_nmap_ script**

  ```bash
  nmap --script +ssl-enum-ciphers -Pn host.mongodb.net -p 27017
  ```

  Read a completed suite the same way as a line from the script below.

* **_s_client_ bash script**

  OpenSSL 4 has no `-ssl2`, `-ssl3`, 3DES, or RC4. `-cipher` selects the TLS 1.2 list. TLS 1.3 uses `-ciphersuites`. TLS 1.0 and TLS 1.1 have an empty list at the default security level, so those versions offer `ALL:@SECLEVEL=0`. On this OpenSSL that offer is 22 SHA-1 suites. Silence on 3DES or RC4 means the library dropped the suite (`no cipher match`) before the server was asked. The 3DES case is in [Sweet32](Sweet32.md). [srvatlas.sh](src/srvatlas.sh) `--ciphers` walks every suite and hybrid group this OpenSSL can offer.

  In a printed TLS 1.2 name, `-SHA` is SHA-1, `DSS` is DSA, `ADH` and `AECDH` are anonymous, and a name with no `ECDHE` or `DHE` is RSA key transport. A name with no `GCM`, `CCM`, or `CHACHA20` is CBC.

  ```bash
  #!/bin/bash
  # TLS 1.0 and 1.1: lower the security level or OpenSSL 4 offers nothing.
  for v in tls1 tls1_1; do
    for c in $(openssl ciphers -s "-$v" 'ALL:@SECLEVEL=0' | tr ':' ' '); do
      openssl s_client -connect host.mongodb.net:27017 \
        -cipher "$c:@SECLEVEL=0" "-$v" < /dev/null > /dev/null 2>&1 && echo -e "$v:\t$c"
    done
  done
  for c in $(openssl ciphers -s -tls1_2 | tr ':' ' '); do
    openssl s_client -connect host.mongodb.net:27017 \
      -cipher "$c" -tls1_2 < /dev/null > /dev/null 2>&1 && echo -e "tls1_2:\t$c"
  done
  for c in $(openssl ciphers -s -tls1_3 | tr ':' ' '); do
    openssl s_client -connect host.mongodb.net:27017 \
      -ciphersuites "$c" -tls1_3 < /dev/null > /dev/null 2>&1 && echo -e "tls1_3:\t$c"
  done
  ```

## **x509 _clusterauth_ and client authentication**

Since April 2026, a new certificate from a public CA does not include `clientAuth`. Membership authentication and x.509 clients need that extended key usage from a private CA. See [FIPS cert generation](FIPS%20cert%20generation.md).

* **Validate client certificate purpose from PEM file**

  ```bash
  openssl verify -verbose -CAfile ca.pem -purpose sslclient ClientCert.pem
  ```

* **Validate server certificate purpose from PEM file**

  ```bash
  openssl verify -verbose -CAfile ca.pem -purpose sslserver ServerCert.pem
  ```

* **Validate _clusterauth_ certificate purpose from PEM file**

  ```bash
  openssl verify -verbose -CAfile ca.pem -purpose sslclient ClientCert.pem
  openssl verify -verbose -CAfile ca.pem -purpose sslserver ServerCert.pem
  ```

## **_SChannel_ (Windows) tests**

* **Protocol versions**

  These keys turn a protocol version on or off. Cipher suites are the other Schannel list. `Disable-TlsCipherSuite` removes one suite: the TLS 1.2 suites that are CBC, or that use SHA-1, DSA, static key exchange, or RSA key transport. Keep the ECDHE AES-GCM suites. Which TLS 1.3 AEAD to offer is in [Cipher analysis](Cipher%20analysis.md).

  TLS 1.0 and TLS 1.1 are off. TLS 1.2 stays on. Current Windows already turns TLS 1.3 on, and these keys leave that version alone. Restart Windows after importing the file.

  ```reg
  Windows Registry Editor Version 5.00

  [HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.0\Client]
  "DisabledByDefault"=dword:00000001
  "Enabled"=dword:00000000
  [HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.0\Server]
  "DisabledByDefault"=dword:00000001
  "Enabled"=dword:00000000
  [HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.1\Client]
  "DisabledByDefault"=dword:00000001
  "Enabled"=dword:00000000
  [HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.1\Server]
  "DisabledByDefault"=dword:00000001
  "Enabled"=dword:00000000
  [HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.2\Client]
  "DisabledByDefault"=dword:00000000
  "Enabled"=dword:00000001
  [HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\SecurityProviders\SCHANNEL\Protocols\TLS 1.2\Server]
  "DisabledByDefault"=dword:00000000
  "Enabled"=dword:00000001
  ```

* **Client protocol check**

  PowerShell 5.1. The first assignment is SSL 3 and TLS 1.0, and the request fails. The second assignment is TLS 1.2, and the request completes. `Tls13` is the TLS 1.3 value on PowerShell 7 when that .NET enum exists.

  ```powershell
  PS> [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Ssl3 -bor [Net.SecurityProtocolType]::Tls
  PS> Invoke-WebRequest -UseBasicParsing -Method Head https://microsoft.github.io | fl Status*
  Invoke-WebRequest : The request was aborted: Could not create SSL/TLS secure channel.

  PS> [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  PS> Invoke-WebRequest -UseBasicParsing -Method Head https://microsoft.github.io | fl Status*

  StatusCode        : 200
  StatusDescription : OK
  ```

  PowerShell 7 takes the same switch. Add `Tls13` on a runtime that has the enum.

  ```powershell
  PS> Invoke-WebRequest https://microsoft.github.io -SslProtocol Tls12 | ft Status*

  StatusCode StatusDescription
  ---------- -----------------
         200 OK
  ```

  A `$true` value from `Test-ServerSSLSupport` for SSLv2, SSLv3, TLS 1.0, or TLS 1.1 means the server finished a handshake on a version the SP 800-52 revision will not generally allow. The function stops at TLS 1.2. `KeyExhange` and `HashAlgorithm` are whatever the last completed handshake left on the stream.

  ```powershell
  function Test-ServerSSLSupport {
      [CmdletBinding()]
          param(
          [Parameter(Mandatory = $true, ValueFromPipeline = $true)]
          [ValidateNotNullOrEmpty()]
          [string]$HostName,
          [UInt16]$Port = 27017
      )
      process {
          $RetValue = New-Object psobject -Property @{
              Host = $HostName
              Port = $Port
              SSLv2 = $false
              SSLv3 = $false
              TLSv1_0 = $false
              TLSv1_1 = $false
              TLSv1_2 = $false
              KeyExhange = $null
              HashAlgorithm = $null
          }
          “ssl2”, “ssl3”, “tls”, “tls11”, “tls12” | %{
              $TcpClient = New-Object Net.Sockets.TcpClient
              $TcpClient.Connect($RetValue.Host, $RetValue.Port)
              $SslStream = New-Object Net.Security.SslStream $TcpClient.GetStream()
              $SslStream.ReadTimeout = 15000
              $SslStream.WriteTimeout = 15000
              try {
                  $SslStream.AuthenticateAsClient($RetValue.Host,$null,$_,$false)
                  $RetValue.KeyExhange = $SslStream.KeyExchangeAlgorithm
                  $RetValue.HashAlgorithm = $SslStream.HashAlgorithm
                  $status = $true
              } catch {
                  $status = $false
              }
              switch ($_) {
                  “ssl2” {$RetValue.SSLv2 = $status}
                  “ssl3” {$RetValue.SSLv3 = $status}
                  “tls” {$RetValue.TLSv1_0 = $status}
                  “tls11” {$RetValue.TLSv1_1 = $status}
                  “tls12” {$RetValue.TLSv1_2 = $status}
              }
              # dispose objects to prevent memory leaks
              # $TcpClient.Dispose()
              # $SslStream.Dispose()
          }
          $RetValue
          “From “+ $TcpClient.client.LocalEndPoint.address.IPAddressToString +” to $hostname “+ $TcpClient.client.RemoteEndPoint.address.IPAddressToString +’:’+$TcpClient.client.RemoteEndPoint.port
          $SslStream |gm |?{$_.MemberType -match ‘Property’}|Select-Object Name |%{$_.Name +’: ‘+ $sslStream.($_.name)}
      }
  }

  Test-ServerSSLSupport localhost
  ```

## **_SecureTransport_ (OSX) tests**

<https://developer.apple.com/library/archive/samplecode/sc1236/Introduction/Intro.html>

* TLSTool
* nscurl -h
