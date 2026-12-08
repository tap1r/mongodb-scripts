// SPDX-License-Identifier: MIT
/* Time one seal of a random buffer under the AEAD ciphers NIST still
 * allows for TLS, plus ChaCha20-Poly1305. Record mode splits the buffer
 * into 16 KiB records. Bulk mode seals the buffer once.
 *
 *   cc -O2 -I/opt/homebrew/opt/openssl@4/include \
 *      -L/opt/homebrew/opt/openssl@4/lib -o cipher-probe src/cipher-probe.c -lcrypto
 */

#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/evp.h>

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <sys/sysctl.h>

#define IV_LEN 12
#define TAG_LEN 16
#define RECORD 16384
#define MAX_BYTES (16 * 1024 * 1024)

static const size_t SIZES[] = {
    64, 256, 512, 1024, 4096, 8192, 16384,
    32768, 65536, 262144, 1048576, 4194304, 16777216
};

struct Cipher {
    const char *name;
    const char *fetch;
    int key_len;
    int ccm;
};

static const struct Cipher CIPHERS[] = {
    {"AES-128-GCM", "AES-128-GCM", 16, 0},
    {"AES-192-GCM", "AES-192-GCM", 24, 0},
    {"AES-256-GCM", "AES-256-GCM", 32, 0},
    {"AES-128-CCM", "AES-128-CCM", 16, 1},
    {"ChaCha20-Poly1305", "ChaCha20-Poly1305", 32, 0},
};

static void die(const char *what) {
    fprintf(stderr, "cipher-probe: %s\n", what);
    ERR_print_errors_fp(stderr);
    exit(1);
}

static double cpu_now(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts) != 0) {
        die("clock_gettime");
    }
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static void bump_iv(unsigned char iv[IV_LEN]) {
    int i;
    for (i = IV_LEN - 1; i >= 4; i--) {
        if (++iv[i] != 0) {
            return;
        }
    }
}

/* Schedule the key once. Later records pass NULL for the key. */
static int seal_record(EVP_CIPHER_CTX *ctx, const struct Cipher *cipher,
                       const EVP_CIPHER *evp, const unsigned char *key,
                       const unsigned char *iv, int fresh_key,
                       const unsigned char *aad, int aad_len,
                       const unsigned char *in, int in_len,
                       unsigned char *out, unsigned char *tag) {
    int outl = 0;
    int fin = 0;

    if (fresh_key) {
        if (EVP_CIPHER_CTX_reset(ctx) != 1) {
            return 0;
        }
        if (EVP_EncryptInit_ex(ctx, evp, NULL, NULL, NULL) != 1) {
            return 0;
        }
        if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, IV_LEN, NULL) != 1) {
            return 0;
        }
        if (cipher->ccm &&
            EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_TAG, TAG_LEN, NULL) != 1) {
            return 0;
        }
        if (EVP_EncryptInit_ex(ctx, NULL, NULL, key, iv) != 1) {
            return 0;
        }
    } else if (EVP_EncryptInit_ex(ctx, NULL, NULL, NULL, iv) != 1) {
        return 0;
    }

    if (cipher->ccm && EVP_EncryptUpdate(ctx, NULL, &outl, NULL, in_len) != 1) {
        return 0;
    }
    if (aad_len > 0 && EVP_EncryptUpdate(ctx, NULL, &outl, aad, aad_len) != 1) {
        return 0;
    }
    if (in_len > 0 && EVP_EncryptUpdate(ctx, out, &outl, in, in_len) != 1) {
        return 0;
    }
    if (EVP_EncryptFinal_ex(ctx, out + outl, &fin) != 1) {
        return 0;
    }
    if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_GET_TAG, TAG_LEN, tag) != 1) {
        return 0;
    }
    return 1;
}

static int open_record(EVP_CIPHER_CTX *ctx, const struct Cipher *cipher,
                       const EVP_CIPHER *evp, const unsigned char *key,
                       const unsigned char *iv,
                       const unsigned char *aad, int aad_len,
                       const unsigned char *in, int in_len,
                       unsigned char *tag, unsigned char *out) {
    int outl = 0;
    int fin = 0;

    if (EVP_DecryptInit_ex(ctx, evp, NULL, NULL, NULL) != 1) {
        return 0;
    }
    if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, IV_LEN, NULL) != 1) {
        return 0;
    }
    if (cipher->ccm &&
        EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_TAG, TAG_LEN, tag) != 1) {
        return 0;
    }
    if (EVP_DecryptInit_ex(ctx, NULL, NULL, key, iv) != 1) {
        return 0;
    }
    if (cipher->ccm && EVP_DecryptUpdate(ctx, NULL, &outl, NULL, in_len) != 1) {
        return 0;
    }
    if (!cipher->ccm &&
        EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_TAG, TAG_LEN, tag) != 1) {
        return 0;
    }
    if (aad_len > 0 && EVP_DecryptUpdate(ctx, NULL, &outl, aad, aad_len) != 1) {
        return 0;
    }
    if (EVP_DecryptUpdate(ctx, out, &outl, in, in_len) != 1) {
        return 0;
    }
    if (EVP_DecryptFinal_ex(ctx, out + outl, &fin) != 1) {
        return 0;
    }
    return 1;
}

/* One payload. Record mode uses a 5-byte TLS-shaped AAD and 16 KiB records.
 * Bulk mode is one seal and no AAD. Returns 0 on failure. */
static int protect(EVP_CIPHER_CTX *ctx, const struct Cipher *cipher,
                   const EVP_CIPHER *evp, const unsigned char *key,
                   const unsigned char base_iv[IV_LEN],
                   const unsigned char *in, size_t bytes, int record_mode,
                   unsigned char *out, unsigned char *tag) {
    unsigned char iv[IV_LEN];
    unsigned char aad[5];
    size_t off = 0;
    int fresh = 1;

    memcpy(iv, base_iv, IV_LEN);
    if (!record_mode) {
        if (bytes > INT32_MAX) {
            return 0;
        }
        return seal_record(ctx, cipher, evp, key, iv, 1, NULL, 0,
                           in, (int)bytes, out, tag);
    }

    while (off < bytes) {
        size_t n = bytes - off;
        if (n > RECORD) {
            n = RECORD;
        }
        aad[0] = 23;
        aad[1] = 3;
        aad[2] = 3;
        aad[3] = (unsigned char)((n >> 8) & 0xff);
        aad[4] = (unsigned char)(n & 0xff);
        if (!seal_record(ctx, cipher, evp, key, iv, fresh, aad, 5,
                         in + off, (int)n, out + off, tag)) {
            return 0;
        }
        /* CCM wants the message length declared on every record, and an
         * IV-only reset does not carry the key the way GCM does. */
        fresh = cipher->ccm ? 1 : 0;
        bump_iv(iv);
        off += n;
    }
    return 1;
}

static volatile unsigned char sink_byte;

static void sink(const unsigned char *tag) {
    sink_byte ^= tag[0];
}

struct Sample {
    int iterations;
    double cpu_seconds;
};

static struct Sample time_mode(EVP_CIPHER_CTX *ctx, const struct Cipher *cipher,
                               const EVP_CIPHER *evp, const unsigned char *key,
                               const unsigned char base_iv[IV_LEN],
                               const unsigned char *in, size_t bytes,
                               int record_mode, unsigned char *out,
                               unsigned char *tag) {
    struct Sample sample;
    int iters = 1;
    double elapsed = 0;

    /* One untimed pass so the first timed call is not a cold instruction cache. */
    if (!protect(ctx, cipher, evp, key, base_iv, in, bytes, record_mode, out, tag)) {
        die("warmup seal");
    }
    sink(tag);

    for (;;) {
        int i;
        double t0 = cpu_now();
        for (i = 0; i < iters; i++) {
            if (!protect(ctx, cipher, evp, key, base_iv, in, bytes, record_mode, out, tag)) {
                die("timed seal");
            }
            sink(tag);
        }
        elapsed = cpu_now() - t0;
        if ((elapsed >= 0.20 && iters >= 8) || iters >= 262144) {
            break;
        }
        iters *= 2;
    }

    sample.iterations = iters;
    sample.cpu_seconds = elapsed;
    return sample;
}

static void roundtrip(const struct Cipher *cipher, const EVP_CIPHER *evp,
                      const unsigned char *key, const unsigned char *plain) {
    EVP_CIPHER_CTX *enc = EVP_CIPHER_CTX_new();
    EVP_CIPHER_CTX *dec = EVP_CIPHER_CTX_new();
    unsigned char iv[IV_LEN];
    unsigned char ct[1024];
    unsigned char pt[1024];
    unsigned char tag[TAG_LEN];
    unsigned char aad[5] = {23, 3, 3, 0x04, 0x00};
    int i;

    if (!enc || !dec) {
        die("ctx");
    }
    memset(iv, 0x11, sizeof iv);
    if (!seal_record(enc, cipher, evp, key, iv, 1, aad, 5, plain, 1024, ct, tag)) {
        die("roundtrip seal");
    }
    if (!open_record(dec, cipher, evp, key, iv, aad, 5, ct, 1024, tag, pt)) {
        die("roundtrip open");
    }
    for (i = 0; i < 1024; i++) {
        if (pt[i] != plain[i]) {
            die("roundtrip mismatch");
        }
    }
    EVP_CIPHER_CTX_free(enc);
    EVP_CIPHER_CTX_free(dec);
}

/* Handshake operations. The signed input is 128 bytes, about the size of a
 * TLS 1.3 CertificateVerify. ML-DSA here is the pure algorithm. */
#define ONESHOT_MSG 128

struct SigJob {
    const char *name;
    EVP_PKEY *pkey;
    EVP_MD_CTX *md;
    unsigned char msg[ONESHOT_MSG];
    unsigned char sig[8192];
    size_t siglen;
};

struct KemJob {
    const char *name;
    EVP_PKEY *pkey;
    unsigned char ct[2048];
    unsigned char ss[64];
    size_t ctlen;
    size_t sslen;
};

static struct Sample time_calls(int (*fn)(void *), void *arg, const char *what) {
    struct Sample sample;
    int iters = 1;
    double elapsed = 0;

    if (!fn(arg)) {
        die(what);
    }
    for (;;) {
        int i;
        double t0 = cpu_now();
        for (i = 0; i < iters; i++) {
            if (!fn(arg)) {
                die(what);
            }
        }
        elapsed = cpu_now() - t0;
        if ((elapsed >= 0.20 && iters >= 8) || iters >= 262144) {
            break;
        }
        iters *= 2;
    }
    sample.iterations = iters;
    sample.cpu_seconds = elapsed;
    return sample;
}

static EVP_PKEY *generate_pkey(const char *name) {
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_name(NULL, name, NULL);
    EVP_PKEY *pkey = NULL;
    if (!ctx || EVP_PKEY_keygen_init(ctx) != 1 || EVP_PKEY_generate(ctx, &pkey) != 1) {
        die(name);
    }
    EVP_PKEY_CTX_free(ctx);
    return pkey;
}

static int keygen_once(void *arg) {
    const char *name = arg;
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_name(NULL, name, NULL);
    EVP_PKEY *pkey = NULL;
    int ok;

    if (!ctx) {
        return 0;
    }
    ok = EVP_PKEY_keygen_init(ctx) == 1 && EVP_PKEY_generate(ctx, &pkey) == 1;
    if (ok && pkey) {
        sink_byte ^= 1;
    }
    EVP_PKEY_free(pkey);
    EVP_PKEY_CTX_free(ctx);
    return ok;
}

static int sign_once(void *arg) {
    struct SigJob *job = arg;
    size_t siglen = sizeof job->sig;

    if (EVP_MD_CTX_reset(job->md) != 1) {
        return 0;
    }
    if (EVP_DigestSignInit_ex(job->md, NULL, NULL, NULL, NULL, job->pkey, NULL) != 1) {
        return 0;
    }
    if (EVP_DigestSign(job->md, job->sig, &siglen, job->msg, ONESHOT_MSG) != 1) {
        return 0;
    }
    job->siglen = siglen;
    sink_byte ^= job->sig[0];
    return 1;
}

static int verify_once(void *arg) {
    struct SigJob *job = arg;

    if (EVP_MD_CTX_reset(job->md) != 1) {
        return 0;
    }
    if (EVP_DigestVerifyInit_ex(job->md, NULL, NULL, NULL, NULL, job->pkey, NULL) != 1) {
        return 0;
    }
    if (EVP_DigestVerify(job->md, job->sig, job->siglen, job->msg, ONESHOT_MSG) != 1) {
        return 0;
    }
    sink_byte ^= job->sig[0];
    return 1;
}

static int encaps_once(void *arg) {
    struct KemJob *job = arg;
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_pkey(NULL, job->pkey, NULL);
    size_t ctlen = sizeof job->ct;
    size_t sslen = sizeof job->ss;
    int ok;

    if (!ctx || EVP_PKEY_encapsulate_init(ctx, NULL) != 1) {
        EVP_PKEY_CTX_free(ctx);
        return 0;
    }
    ok = EVP_PKEY_encapsulate(ctx, job->ct, &ctlen, job->ss, &sslen) == 1;
    if (ok) {
        job->ctlen = ctlen;
        job->sslen = sslen;
        sink_byte ^= job->ss[0];
    }
    EVP_PKEY_CTX_free(ctx);
    return ok;
}

static int decaps_once(void *arg) {
    struct KemJob *job = arg;
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_pkey(NULL, job->pkey, NULL);
    unsigned char ss[64];
    size_t sslen = sizeof ss;
    int ok;

    if (!ctx || EVP_PKEY_decapsulate_init(ctx, NULL) != 1) {
        EVP_PKEY_CTX_free(ctx);
        return 0;
    }
    ok = EVP_PKEY_decapsulate(ctx, ss, &sslen, job->ct, job->ctlen) == 1;
    if (ok) {
        sink_byte ^= ss[0];
    }
    EVP_PKEY_CTX_free(ctx);
    return ok;
}

static void prepare_sig(struct SigJob *job, const char *name, const unsigned char *msg) {
    memset(job, 0, sizeof *job);
    job->name = name;
    job->pkey = generate_pkey(name);
    job->md = EVP_MD_CTX_new();
    if (!job->md) {
        die("md ctx");
    }
    memcpy(job->msg, msg, ONESHOT_MSG);
    if (!sign_once(job) || !verify_once(job)) {
        die(name);
    }
}

static void prepare_kem(struct KemJob *job, const char *name) {
    unsigned char ss[64];
    EVP_PKEY_CTX *ctx;
    size_t sslen = sizeof ss;

    memset(job, 0, sizeof *job);
    job->name = name;
    job->pkey = generate_pkey(name);
    if (!encaps_once(job)) {
        die(name);
    }
    ctx = EVP_PKEY_CTX_new_from_pkey(NULL, job->pkey, NULL);
    if (!ctx || EVP_PKEY_decapsulate_init(ctx, NULL) != 1 ||
        EVP_PKEY_decapsulate(ctx, ss, &sslen, job->ct, job->ctlen) != 1 ||
        sslen != job->sslen || memcmp(ss, job->ss, sslen) != 0) {
        die(name);
    }
    EVP_PKEY_CTX_free(ctx);
}

static void emit_row(int *first, const char *mode, const char *cipher, const char *op,
                     size_t bytes, struct Sample sample) {
    double per_call = sample.cpu_seconds / (double)sample.iterations;
    if (!*first) {
        fputs(",\n", stdout);
    }
    *first = 0;
    fprintf(stdout,
            "    {\"mode\": \"%s\", \"cipher\": \"%s\", \"op\": \"%s\", \"bytes\": %zu, "
            "\"iterations\": %d, \"cpuSeconds\": %.9f, \"seconds\": %.9e}",
            mode, cipher, op, bytes, sample.iterations, sample.cpu_seconds, per_call);
    fflush(stdout);
}

static void emit_oneshot(int *first, const unsigned char *msg) {
    static const char *sigs[] = {"ML-DSA-65", "ML-DSA-87"};
    static const char *kems[] = {"ML-KEM-768"};
    size_t i;

    for (i = 0; i < sizeof sigs / sizeof sigs[0]; i++) {
        struct SigJob job;
        struct Sample sample;
        fprintf(stderr, "%s\n", sigs[i]);
        prepare_sig(&job, sigs[i], msg);
        fprintf(stderr, "  keygen\n");
        sample = time_calls(keygen_once, (void *)sigs[i], sigs[i]);
        emit_row(first, "oneshot", sigs[i], "keygen", 0, sample);
        fprintf(stderr, "  sign\n");
        sample = time_calls(sign_once, &job, sigs[i]);
        emit_row(first, "oneshot", sigs[i], "sign", ONESHOT_MSG, sample);
        fprintf(stderr, "  verify\n");
        sample = time_calls(verify_once, &job, sigs[i]);
        emit_row(first, "oneshot", sigs[i], "verify", ONESHOT_MSG, sample);
        EVP_MD_CTX_free(job.md);
        EVP_PKEY_free(job.pkey);
    }
    for (i = 0; i < sizeof kems / sizeof kems[0]; i++) {
        struct KemJob job;
        struct Sample sample;
        fprintf(stderr, "%s\n", kems[i]);
        prepare_kem(&job, kems[i]);
        fprintf(stderr, "  keygen\n");
        sample = time_calls(keygen_once, (void *)kems[i], kems[i]);
        emit_row(first, "oneshot", kems[i], "keygen", 0, sample);
        fprintf(stderr, "  encaps\n");
        sample = time_calls(encaps_once, &job, kems[i]);
        emit_row(first, "oneshot", kems[i], "encaps", job.ctlen, sample);
        fprintf(stderr, "  decaps\n");
        sample = time_calls(decaps_once, &job, kems[i]);
        emit_row(first, "oneshot", kems[i], "decaps", job.ctlen, sample);
        EVP_PKEY_free(job.pkey);
    }
}

static void cpu_brand(char *buf, size_t n) {
    size_t len = n;
    if (sysctlbyname("machdep.cpu.brand_string", buf, &len, NULL, 0) != 0) {
        snprintf(buf, n, "unknown");
    }
}

static int json_escape(FILE *fp, const char *s) {
    fputc('"', fp);
    while (*s) {
        if (*s == '"' || *s == '\\') {
            fputc('\\', fp);
        }
        fputc(*s, fp);
        s++;
    }
    fputc('"', fp);
    return 0;
}

int main(int argc, char **argv) {
    int oneshot_only = argc > 1 && strcmp(argv[1], "oneshot") == 0;
    unsigned char *plain;
    unsigned char *out;
    unsigned char key[32];
    unsigned char base_iv[IV_LEN];
    unsigned char tag[TAG_LEN];
    char brand[128];
    FILE *urandom;
    size_t ci;
    size_t si;
    int first = 1;
    const char *version;

    plain = malloc(MAX_BYTES);
    out = malloc(MAX_BYTES + TAG_LEN);
    if (!plain || !out) {
        die("malloc");
    }
    urandom = fopen("/dev/urandom", "rb");
    if (!urandom) {
        die("urandom");
    }
    if (fread(plain, 1, MAX_BYTES, urandom) != MAX_BYTES) {
        die("urandom read");
    }
    if (fread(key, 1, sizeof key, urandom) != sizeof key) {
        die("urandom key");
    }
    if (fread(base_iv, 1, sizeof base_iv, urandom) != sizeof base_iv) {
        die("urandom iv");
    }
    fclose(urandom);

    if (!oneshot_only) {
        for (ci = 0; ci < sizeof CIPHERS / sizeof CIPHERS[0]; ci++) {
            EVP_CIPHER *evp = EVP_CIPHER_fetch(NULL, CIPHERS[ci].fetch, NULL);
            if (!evp) {
                fprintf(stderr, "missing %s\n", CIPHERS[ci].fetch);
                die("fetch");
            }
            roundtrip(&CIPHERS[ci], evp, key, plain);
            EVP_CIPHER_free(evp);
        }
    }

    cpu_brand(brand, sizeof brand);
    version = OpenSSL_version(OPENSSL_VERSION);

    fputs("{\n  \"meta\": {\n    \"openssl\": ", stdout);
    json_escape(stdout, version);
    fputs(",\n    \"cpu\": ", stdout);
    json_escape(stdout, brand);
    fputs(",\n    \"arch\": \"arm64\",\n", stdout);
    fputs("    \"payload\": \"random\",\n", stdout);
    fputs("    \"recordBytes\": 16384,\n", stdout);
    fputs("    \"tagBytes\": 16,\n", stdout);
    fputs("    \"ivBytes\": 12\n", stdout);
    fputs("  },\n  \"rows\": [\n", stdout);

    if (!oneshot_only) {
    for (ci = 0; ci < sizeof CIPHERS / sizeof CIPHERS[0]; ci++) {
        EVP_CIPHER *evp = EVP_CIPHER_fetch(NULL, CIPHERS[ci].fetch, NULL);
        EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
        int mode;
        if (!evp || !ctx) {
            die("fetch");
        }
        fprintf(stderr, "%s\n", CIPHERS[ci].name);
        for (mode = 0; mode < 2; mode++) {
            const char *mode_name = mode == 0 ? "record" : "bulk";
            for (si = 0; si < sizeof SIZES / sizeof SIZES[0]; si++) {
                struct Sample sample;
                size_t bytes = SIZES[si];
                size_t records = 1;
                double per_call;
                double ns_per_byte;
                double mebi_per_s;

                if (mode == 0 && bytes > RECORD) {
                    records = (bytes + RECORD - 1) / RECORD;
                }
                /* A 12-byte CCM nonce leaves a 3-byte length, so one seal
                 * stops at 2^24-1 bytes. TLS records stay well under that. */
                if (mode == 1 && CIPHERS[ci].ccm && bytes >= (1u << 24)) {
                    fprintf(stderr, "  %s %zu skipped\n", mode_name, bytes);
                    continue;
                }
                fprintf(stderr, "  %s %zu\n", mode_name, bytes);
                sample = time_mode(ctx, &CIPHERS[ci], evp, key, base_iv,
                                   plain, bytes, mode == 0, out, tag);
                per_call = sample.cpu_seconds / (double)sample.iterations;
                ns_per_byte = per_call * 1e9 / (double)bytes;
                mebi_per_s = ((double)bytes / per_call) / (1024.0 * 1024.0);
                if (!first) {
                    fputs(",\n", stdout);
                }
                first = 0;
                fprintf(stdout,
                        "    {\"mode\": \"%s\", \"cipher\": \"%s\", \"bytes\": %zu, "
                        "\"records\": %zu, \"iterations\": %d, \"cpuSeconds\": %.9f, "
                        "\"seconds\": %.9e, \"nsPerByte\": %.6f, \"mebibytesPerSecond\": %.6f}",
                        mode_name, CIPHERS[ci].name, bytes, records,
                        sample.iterations, sample.cpu_seconds, per_call,
                        ns_per_byte, mebi_per_s);
                fflush(stdout);
            }
        }
        EVP_CIPHER_CTX_free(ctx);
        EVP_CIPHER_free(evp);
    }
    }

    emit_oneshot(&first, plain);

    fputs("\n  ]\n}\n", stdout);
    free(plain);
    free(out);
    return 0;
}
