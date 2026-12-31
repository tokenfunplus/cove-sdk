#include "CoveHTTP.h"
#include <curl/curl.h>
#include <pthread.h>

// URLSession accepts a missing terminal HTTP chunk on macOS. Use the system
// libcurl for streaming only, so a complete JSON line cannot hide a partial file.
static pthread_once_t initialized = PTHREAD_ONCE_INIT;
static CURLcode init_result;

static void initialize(void) {
    init_result = curl_global_init(CURL_GLOBAL_DEFAULT);
}

struct Transfer {
    CURL *easy;
    bool (^headers)(int, const char *, int64_t);
    bool (^receive)(const uint8_t *, size_t);
    bool received_headers;
};

static size_t header(char *bytes, size_t size, size_t count, void *context) {
    struct Transfer *transfer = context;
    size_t length = size * count;
    if (!transfer->received_headers && length && (bytes[0] == '\r' || bytes[0] == '\n')) {
        long status = 0;
        char *type = NULL;
        curl_off_t expected = -1;
        curl_easy_getinfo(transfer->easy, CURLINFO_RESPONSE_CODE, &status);
        if (status >= 200) {
            curl_easy_getinfo(transfer->easy, CURLINFO_CONTENT_TYPE, &type);
            curl_easy_getinfo(transfer->easy, CURLINFO_CONTENT_LENGTH_DOWNLOAD_T, &expected);
            if (!transfer->headers((int)status, type, expected)) return 0;
            transfer->received_headers = true;
        }
    }
    return length;
}

static size_t write_body(char *bytes, size_t size, size_t count, void *context) {
    struct Transfer *transfer = context;
    size_t length = size * count;
    if (!transfer->received_headers || !transfer->receive((const uint8_t *)bytes, length)) return 0;
    return length;
}

bool CoveHTTPGenerate(
    uint16_t port, const char *authorization, const uint8_t *body, size_t size,
    bool (^headers)(int, const char *, int64_t),
    bool (^receive)(const uint8_t *, size_t), bool (^cancelled)(void)) {
    pthread_once(&initialized, initialize);
    if (init_result != CURLE_OK || cancelled()) return false;

    CURL *easy = curl_easy_init();
    CURLM *multi = curl_multi_init();
    struct Transfer transfer = {easy, headers, receive, false};
    struct curl_slist *list = NULL;
    bool success = false;
    if (!easy || !multi) goto cleanup;
    const char *fields[] = {"Content-Type: application/json", "X-Cove-Desktop: 1",
                            "Accept-Encoding: identity", "Expect:", authorization};
    for (size_t i = 0; i < sizeof(fields) / sizeof(fields[0]); i++) {
        struct curl_slist *updated = curl_slist_append(list, fields[i]);
        if (!updated) goto cleanup;
        list = updated;
    }
#define SET(option, value) if (curl_easy_setopt(easy, option, value) != CURLE_OK) goto cleanup
    SET(CURLOPT_URL, "http://127.0.0.1/api/desktop/v1/generate");
    SET(CURLOPT_PORT, (long)port);
    SET(CURLOPT_PROXY, "");
    SET(CURLOPT_FOLLOWLOCATION, 0L);
    SET(CURLOPT_NOSIGNAL, 1L);
    SET(CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_1_1);
    SET(CURLOPT_CONNECTTIMEOUT, 5L);
    SET(CURLOPT_TIMEOUT, 600L);
    SET(CURLOPT_HTTPHEADER, list);
    SET(CURLOPT_POSTFIELDSIZE, (long)size);
    SET(CURLOPT_POSTFIELDS, body);
    SET(CURLOPT_HEADERFUNCTION, header);
    SET(CURLOPT_HEADERDATA, &transfer);
    SET(CURLOPT_WRITEFUNCTION, write_body);
    SET(CURLOPT_WRITEDATA, &transfer);
#undef SET

    // A short poll also bounds cancellation latency when the host stops sending.
    if (curl_multi_add_handle(multi, easy) != CURLM_OK) goto cleanup;
    while (!cancelled()) {
        int running;
        if (curl_multi_perform(multi, &running) != CURLM_OK) break;
        if (!running) {
            int remaining;
            CURLMsg *message = curl_multi_info_read(multi, &remaining);
            success = message && message->msg == CURLMSG_DONE && message->data.result == CURLE_OK;
            break;
        }
        if (curl_multi_poll(multi, NULL, 0, 100, NULL) != CURLM_OK) break;
    }
    curl_multi_remove_handle(multi, easy);
cleanup:
    if (multi) curl_multi_cleanup(multi);
    if (easy) curl_easy_cleanup(easy);
    curl_slist_free_all(list);
    return success;
}
