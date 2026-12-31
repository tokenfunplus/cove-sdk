#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Synchronous, fixed-loopback POST. All callback arguments are borrowed.
// False from a receiver aborts the transfer. Success includes HTTP framing.
bool CoveHTTPGenerate(
    uint16_t port, const char * _Nonnull authorization,
    const uint8_t * _Nonnull body, size_t size,
    bool (^ _Nonnull headers)(int status, const char * _Nullable type, int64_t length),
    bool (^ _Nonnull receive)(const uint8_t * _Nonnull data, size_t count),
    bool (^ _Nonnull cancelled)(void));
