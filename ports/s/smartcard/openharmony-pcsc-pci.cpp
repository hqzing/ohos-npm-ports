#include "platform/pcsc.h"

// libpcsclite_real.so.1 implements the PC/SC client transport. The
// libpcsclite.so.1 wrapper only dlopens it for optional message tracing and
// owns the standard PCI request descriptors. Link directly against the real
// client and provide the T=0, T=1, and RAW descriptors here.
extern const SCARD_IO_REQUEST g_rgSCardT0Pci = {
    SCARD_PROTOCOL_T0, sizeof(SCARD_IO_REQUEST)
};
extern const SCARD_IO_REQUEST g_rgSCardT1Pci = {
    SCARD_PROTOCOL_T1, sizeof(SCARD_IO_REQUEST)
};
extern const SCARD_IO_REQUEST g_rgSCardRawPci = {
    SCARD_PROTOCOL_RAW, sizeof(SCARD_IO_REQUEST)
};
