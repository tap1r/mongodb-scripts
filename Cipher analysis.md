# Cipher analysis

This knowledge base article is the CPU cost of sealing a message under the symmetric ciphers that meet the current NIST floor. Network compression is a different problem and is covered in [Compressor analysis](Compressor%20analysis.md). The length charts are the record cipher. ML-DSA and ML-KEM are paid once per handshake, and those times are the [one-shot table](#one-shot).

The floor is [SP 800-52 Rev. 2](https://csrc.nist.gov/pubs/sp/800/52/r2/final) (August 2019), still the TLS guideline in force, and [NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final) (27 October 2026). AES-128, AES-192, and AES-256 stay approved. On 19 November 2026 NIST [decided to revise](https://csrc.nist.gov/News/2026/nist-will-revise-tls-guidelines) SP 800-52. The draft is not published and the announcement sets no deadline. The revision will require AEAD and a 128-bit minimum. The charts are that set.

SP 800-52 Rev. 2 section 3.3.1.2 allows four TLS 1.3 suites: `TLS_AES_128_GCM_SHA256`, `TLS_AES_256_GCM_SHA384`, `TLS_AES_128_CCM_SHA256`, and `TLS_AES_128_CCM_8_SHA256`. It prefers a full tag over CCM_8, so CCM_8 is not on the chart. A suite that does not appear in that publication is not for government use. ChaCha20-Poly1305 is a TLS 1.3 suite and is not on that list. It is here so its cost is visible. AES-192-GCM is an approved bulk cipher and has no TLS 1.3 suite. It is here as the middle key size.

[`src/cipher-charts.py`](src/cipher-charts.py) draws the pictures from [`cipher-analysis.json`](cipher-analysis.json). The probe is [`src/cipher-probe.c`](src/cipher-probe.c). The pictures are the quickest way through. The [table](#record-throughput) at the end is the lookup.

## What shows up

On this CPU, AES-128-GCM is the suite to offer. It is on the SP 800-52 list, and once the message fills a TLS record it is the fastest cipher in the grid.

AES-256-GCM takes about 16% longer. One 16 KiB record is 1.47 µs for AES-128-GCM and 1.71 µs for AES-256-GCM. A 16 MiB message, 1,024 records, is 1.40 ms and 1.63 ms. That is the whole cost of choosing the larger key. AES-192-GCM sits between them, about 7% slower than AES-128-GCM, and TLS 1.3 cannot negotiate it.

ChaCha20-Poly1305 takes between four and five times as long as AES-128-GCM. AES-128-CCM takes about six times as long on one record, and a little more on a long message. At 16 KiB those two are 6.7 µs and 9.1 µs. At 16 MiB they are 6.8 ms and 9.3 ms.

Below about 1 KiB the five ciphers agree. A 256-byte seal is about 0.2 µs for AES-GCM, 0.3 µs for CCM, and 0.4 µs for ChaCha20-Poly1305. A command of that size will not show the choice. The gap opens as the record fills, and from 16 KiB up the order does not change.

The handshake does show. One ML-DSA-65 signature is 294 µs, about the same as sealing 3.12 MiB with AES-128-GCM. The verify is 56.8 µs. ML-KEM-768 encapsulation is 14 µs. Those operations do not grow with the message, so they are a column beside the chart, not another line on it.

Sealing 16 MiB in one shot, instead of 1,024 records, is about 5% faster for AES-GCM. The record split is a small tax. It does not change which cipher wins.

## How to read the charts

The payload is one random buffer. These ciphers take the same time on repetitive bytes as on random bytes, so there is no entropy axis. One buffer stands in for an average document.

Blue is AES-128-GCM. Light blue is AES-192-GCM. Orange is AES-256-GCM. Vermillion is AES-128-CCM. Green is ChaCha20-Poly1305.

The length chart is throughput, in MiB/s. Higher is faster. The manifold is CPU time for the whole message, on a log scale. A higher line is slower. Time rises with length for every cipher. The length chart is where the gap between the three AES-GCM key sizes can be read. The manifold is where CCM and ChaCha20-Poly1305 leave the AES-GCM group.

Message length runs from 64 bytes to 16 MiB, the largest legal BSON document. Up to 16 KiB the message is one TLS record. Past that it is 16 KiB records, with a 5-byte header mixed in as associated data, a 12-byte nonce, and a 16-byte tag. The key is scheduled once per message.

## The manifold

Each line is one cipher. The length axis is log2 of the message size. The height is the CPU time to seal that message.

![CPU time against message length for five ciphers. AES-128-GCM, AES-192-GCM, and AES-256-GCM rise together. AES-128-CCM and ChaCha20-Poly1305 sit above them. The vertical scale is logarithmic.](cipher-analysis/manifold.png)

From 64 bytes to a few hundred bytes the lines are flat. The per-message work dominates the bytes. From there the lines climb in step with the length. CCM and ChaCha20-Poly1305 peel off upward. The three AES-GCM lines stay together, which is why the 16% gap has to be read on the length chart.

## Record length

Throughput for the same seals. A TLS record holds 16 KiB, and the curves level off there. Further length is more records of the same kind.

![Throughput against message length. AES-128-GCM finishes near 11,000 MiB/s, AES-192-GCM and AES-256-GCM just under it, ChaCha20-Poly1305 near 2,300, and AES-128-CCM near 1,700.](cipher-analysis/length.png)

At one full record the rates are 10,608 MiB/s for AES-128-GCM, 9,866 for AES-192-GCM, 9,156 for AES-256-GCM, 2,322 for ChaCha20-Poly1305, and 1,714 for AES-128-CCM. At 16 MiB they are 11,431, 10,646, 9,841, 2,359, and 1,714. AES-128-GCM's rate is a little higher on the long message because the key schedule is paid once and then spread over 1,024 records.

## One shot

ML-DSA signs the handshake. ML-KEM establishes the key. A TLS 1.3 cipher suite is still the record AEAD in the charts above. `mldsa65` is the signature name, and `X25519MLKEM768` is the usual key-establishment group beside ML-KEM-768. The signature covers a fixed transcript, so its cost stays put while the record cost rises with the message.

The equivalent column uses the AES-128-GCM rate at one full record, 10,608 MiB/s. It answers how much sealed data has the same CPU cost as that single operation.

| Operation | When it is paid | CPU time | Same cost in AES-128-GCM |
| --- | --- | ---: | ---: |
| ML-DSA-65 keygen | once per key | 66.6 µs | 0.71 MiB |
| ML-DSA-65 sign | each handshake, the signer | 294 µs | 3.12 MiB |
| ML-DSA-65 verify | each handshake, the peer | 56.8 µs | 0.60 MiB |
| ML-DSA-87 keygen | once per key | 90.3 µs | 0.96 MiB |
| ML-DSA-87 sign | each handshake, the signer | 356 µs | 3.77 MiB |
| ML-DSA-87 verify | each handshake, the peer | 90.3 µs | 0.96 MiB |
| ML-KEM-768 keygen | once per key | 20.6 µs | 0.22 MiB |
| ML-KEM-768 encaps | each handshake | 13.9 µs | 0.15 MiB |
| ML-KEM-768 decaps | each handshake | 21.7 µs | 0.23 MiB |

ML-DSA-65 is the signature this set of notes generates. ML-DSA-87 is the CNSA 2.0 signature. One ML-DSA-65 sign is about 200 records. A 16 MiB transfer, 1.40 ms of AES-128-GCM, is about five of those signatures, and the signature is not paid again on the same connection. A 256-byte command is still a 0.2 µs seal, so on a short connection the signature is the CPU cost.

## What to pick

1. Offer `TLS_AES_128_GCM_SHA256`. It meets the NIST floor and it is the fastest cipher here.
2. Offer `TLS_AES_256_GCM_SHA384` when the deployment wants a 256-bit key. A CNSA 2.0 profile that requires AES-256 lands here. Budget about 16% more CPU on the record. A 16 MiB message moves from 1.40 ms to 1.63 ms.
3. Leave AES-192-GCM out of a TLS configuration. TLS 1.3 has no suite for it, and on this chart it is slower than AES-128-GCM.
4. Keep `TLS_AES_128_CCM_SHA256` for a peer that can only do CCM. It is on the SP 800-52 list. On a full record it takes about six times as long as AES-128-GCM.
5. Leave ChaCha20-Poly1305 off a configuration that follows SP 800-52. On this CPU it takes about five times as long as AES-128-GCM. A machine without AES instructions can reverse that ranking, so remeasure there before treating ChaCha20-Poly1305 as the fast choice.
6. Below about 1 KiB, do not expect the record-cipher choice to show up. Every cipher on the chart finishes in a fraction of a microsecond. The handshake still pays the [one-shot](#one-shot) signature.

The handshake probe that checks which suite a server actually completes is in [TLS/SSL commands](SSL%20commands.md).

## Notes

The machine is an Apple M5 Pro, arm64, with AES instructions. The library is OpenSSL 4.1.1 (1 December 2026), the Homebrew build. The ranking belongs to this CPU. A different processor, or a build without the AES instructions, can reorder ChaCha20-Poly1305 and the AES-GCM lines.

The timed work is one seal: set the nonce, mix the associated data, encrypt, and take the tag. Thread CPU time is `CLOCK_THREAD_CPUTIME_ID`. Each point ran until it had accumulated at least 0.2 seconds and at least eight iterations. The payload is 16 MiB read from `/dev/urandom` once and then reused, so the generator is not part of the time. A round trip of a 1,024-byte record checked that the tag opens before the sweep.

The one-shot rows use that same clock. ML-DSA signs and verifies 128 bytes, about a TLS 1.3 CertificateVerify, and the algorithm is the pure signature. A key is generated once outside the sign and verify loops. ML-KEM-768 encapsulation writes a 1,088-byte ciphertext. Each one-shot call includes its OpenSSL context setup. A sign is checked with a verify, and a decapsulation is checked against the shared secret, before the timed loop.

Record mode is the chart. Bulk mode seals the buffer in one call with no associated data. At 16 KiB the two modes match, because that is already one record. At 16 MiB, AES-128-GCM bulk reaches 12,028 MiB/s against 11,431 MiB/s for the record split.

AES-128-CCM starts each record from a fresh context. The OpenSSL CCM context does not keep the scheduled key across a nonce change the way GCM does. A 12-byte CCM nonce also cannot carry a single message of 16 MiB. The length field is three bytes, so one seal stops at 2^24 − 1 bytes. The 16 MiB bulk row for CCM is absent. The record row is present, as 1,024 records of 16 KiB.

CBC is still listed in SP 800-52 Rev. 2, with GCM or CCM preferred over it. The announced revision requires AEAD, so CBC was left off this chart.

## Record throughput

MiB/s for record mode. Higher is faster.

| Bytes | AES-128-GCM | AES-192-GCM | AES-256-GCM | AES-128-CCM | ChaCha20-Poly1305 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 64 | 359 | 368 | 350 | 403 | 216 |
| 256 | 1,230 | 1,225 | 1,179 | 941 | 662 |
| 512 | 2,049 | 2,208 | 2,135 | 1,216 | 1,124 |
| 1,024 | 3,673 | 3,694 | 3,519 | 1,426 | 1,520 |
| 4,096 | 7,660 | 7,323 | 6,964 | 1,639 | 2,115 |
| 8,192 | 9,428 | 8,818 | 8,279 | 1,694 | 2,243 |
| 16,384 | 10,608 | 9,866 | 9,156 | 1,714 | 2,322 |
| 32,768 | 11,144 | 10,236 | 9,528 | 1,721 | 2,339 |
| 65,536 | 11,396 | 10,493 | 9,615 | 1,718 | 2,343 |
| 262,144 | 11,604 | 10,553 | 9,837 | 1,718 | 2,326 |
| 1,048,576 | 11,621 | 10,721 | 9,884 | 1,720 | 2,363 |
| 4,194,304 | 11,681 | 10,762 | 9,893 | 1,715 | 2,361 |
| 16,777,216 | 11,431 | 10,646 | 9,841 | 1,714 | 2,359 |

The rows under 1 KiB move around from one sample to the next. The order from 8 KiB upward is stable.
