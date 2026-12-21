/*
 * Minimal Firebird low-level interface fixture used only by the
 * installed-package functional test. It implements the small subset of
 * fb_get_master_interface() vtables exercised by node-firebird-native-api.
 */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef unsigned char fb_boolean;

typedef struct {
  void* dummy;
  uintptr_t version;
} BaseVTable;

typedef struct {
  void* dummy;
  void* vtable;
} FbObject;

typedef struct {
  void* dummy;
  uintptr_t version;
  void (*dispose)(void* self);
  void (*init)(void* self);
  unsigned (*getState)(const void* self);
  void (*setErrors2)(void* self, unsigned length, const intptr_t* value);
  void (*setWarnings2)(void* self, unsigned length, const intptr_t* value);
  void (*setErrors)(void* self, const intptr_t* value);
  void (*setWarnings)(void* self, const intptr_t* value);
  const intptr_t* (*getErrors)(const void* self);
  const intptr_t* (*getWarnings)(const void* self);
  void* (*clone)(const void* self);
} StatusVTable;

typedef struct {
  void* dummy;
  void* vtable;
  unsigned state;
  intptr_t errors[8];
  intptr_t warnings[8];
} FakeStatus;

typedef struct {
  void* dummy;
  uintptr_t version;
  void* (*getStatus)(void* self);
  void* (*getDispatcher)(void* self);
  void* (*getPluginManager)(void* self);
  void* (*getTimerControl)(void* self);
  void* (*getDtc)(void* self);
  void* (*registerAttachment)(void* self, void* provider, void* attachment);
  void* (*registerTransaction)(void* self, void* attachment, void* transaction);
  void* (*getMetadataBuilder)(void* self, void* status, unsigned fieldCount);
  int (*serverMode)(void* self, int mode);
  void* (*getUtilInterface)(void* self);
  void* (*getConfigManager)(void* self);
  fb_boolean (*getProcessExiting)(void* self);
} MasterVTable;

typedef struct {
  void* dummy;
  void* vtable;
} FakeMaster;

typedef struct {
  void* dummy;
  uintptr_t version;
  void (*getFbVersion)(void* self, void* status, void* attachment, void* callback);
  void (*loadBlob)(void* self, void* status, void* blobId, void* attachment,
                   void* transaction, const char* file, fb_boolean txt);
  void (*dumpBlob)(void* self, void* status, void* blobId, void* attachment,
                   void* transaction, const char* file, fb_boolean txt);
  void (*getPerfCounters)(void* self, void* status, void* attachment,
                          const char* countersSet, int64_t* counters);
  void* (*executeCreateDatabase)(void* self, void* status, unsigned stmtLength,
                                 const char* statement, unsigned dialect,
                                 fb_boolean* statementIsCreateDatabase);
  void (*decodeDate)(void* self, int date, unsigned* year, unsigned* month, unsigned* day);
  void (*decodeTime)(void* self, unsigned time, unsigned* hours, unsigned* minutes,
                     unsigned* seconds, unsigned* fractions);
  int (*encodeDate)(void* self, unsigned year, unsigned month, unsigned day);
  unsigned (*encodeTime)(void* self, unsigned hours, unsigned minutes,
                         unsigned seconds, unsigned fractions);
  unsigned (*formatStatus)(void* self, char* buffer, unsigned bufferSize, void* status);
  unsigned (*getClientVersion)(void* self);
  void* (*getXpbBuilder)(void* self, void* status, unsigned kind,
                         const unsigned char* buffer, unsigned length);
  unsigned (*setOffsets)(void* self, void* status, void* metadata, void* callback);
} UtilVTable;

typedef struct {
  void* dummy;
  void* vtable;
} FakeUtil;

typedef struct {
  void* dummy;
  uintptr_t version;
  void (*addRef)(void* self);
  int (*release)(void* self);
  void (*setOwner)(void* self, void* owner);
  void* (*getOwner)(void* self);
  void* (*attachDatabase)(void* self, void* status, const char* fileName,
                          unsigned dpbLength, const unsigned char* dpb);
  void* (*createDatabase)(void* self, void* status, const char* fileName,
                          unsigned dpbLength, const unsigned char* dpb);
  void* (*attachServiceManager)(void* self, void* status, const char* service,
                                unsigned spbLength, const unsigned char* spb);
  void (*shutdown)(void* self, void* status, unsigned timeout, int reason);
  void (*setDbCryptCallback)(void* self, void* status, void* callback);
} ProviderVTable;

typedef struct {
  void* dummy;
  void* vtable;
  int references;
  void* owner;
} FakeProvider;

static FakeStatus fake_status;
static FakeUtil fake_util;
static FakeProvider fake_provider;
static FakeMaster fake_master;

static void status_dispose(void* self) {
  (void)self;
}

static void status_init(void* self) {
  FakeStatus* status = (FakeStatus*)self;
  status->state = 0;
  memset(status->errors, 0, sizeof(status->errors));
  memset(status->warnings, 0, sizeof(status->warnings));
}

static unsigned status_get_state(const void* self) {
  return ((const FakeStatus*)self)->state;
}

static void status_set_errors2(void* self, unsigned length, const intptr_t* value) {
  FakeStatus* status = (FakeStatus*)self;
  if (length > 8) length = 8;
  memcpy(status->errors, value, length * sizeof(intptr_t));
  status->state |= 2;
}

static void status_set_warnings2(void* self, unsigned length, const intptr_t* value) {
  FakeStatus* status = (FakeStatus*)self;
  if (length > 8) length = 8;
  memcpy(status->warnings, value, length * sizeof(intptr_t));
  status->state |= 1;
}

static void status_set_errors(void* self, const intptr_t* value) {
  FakeStatus* status = (FakeStatus*)self;
  size_t length = 0;
  while (value && length < 8 && value[length] != 0) length++;
  memcpy(status->errors, value, length * sizeof(intptr_t));
  status->state |= 2;
}

static void status_set_warnings(void* self, const intptr_t* value) {
  FakeStatus* status = (FakeStatus*)self;
  size_t length = 0;
  while (value && length < 8 && value[length] != 0) length++;
  memcpy(status->warnings, value, length * sizeof(intptr_t));
  status->state |= 1;
}

static const intptr_t* status_get_errors(const void* self) {
  return ((const FakeStatus*)self)->errors;
}

static const intptr_t* status_get_warnings(const void* self) {
  return ((const FakeStatus*)self)->warnings;
}

static void* status_clone(const void* self) {
  return (void*)self;
}

static StatusVTable status_vtable = {
  .dummy = NULL,
  .version = 3,
  .dispose = status_dispose,
  .init = status_init,
  .getState = status_get_state,
  .setErrors2 = status_set_errors2,
  .setWarnings2 = status_set_warnings2,
  .setErrors = status_set_errors,
  .setWarnings = status_set_warnings,
  .getErrors = status_get_errors,
  .getWarnings = status_get_warnings,
  .clone = status_clone,
};

static int days_from_civil(int year, unsigned month, unsigned day) {
  year -= month <= 2;
  int era = (year >= 0 ? year : year - 399) / 400;
  unsigned year_of_era = (unsigned)(year - era * 400);
  unsigned day_of_year = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
  unsigned day_of_era =
      year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
  return era * 146097 + (int)day_of_era - 719468;
}

static void civil_from_days(int days, int* year, unsigned* month, unsigned* day) {
  days += 719468;
  int era = (days >= 0 ? days : days - 146096) / 146097;
  unsigned day_of_era = (unsigned)(days - era * 146097);
  unsigned year_of_era =
      (day_of_era - day_of_era / 1460 + day_of_era / 36524 - day_of_era / 146096) / 365;
  int y = (int)year_of_era + era * 400;
  unsigned day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
  unsigned month_prime = (5 * day_of_year + 2) / 153;
  unsigned d = day_of_year - (153 * month_prime + 2) / 5 + 1;
  unsigned m = month_prime + (month_prime < 10 ? 3 : -9);
  y += (m <= 2);
  *year = y;
  *month = m;
  *day = d;
}

static const int firebird_epoch_offset = 40587;

static void util_get_fb_version(void* self, void* status, void* attachment, void* callback) {
  (void)self;
  (void)status;
  (void)attachment;
  (void)callback;
}

static void util_load_blob(void* self, void* status, void* blobId, void* attachment,
                           void* transaction, const char* file, fb_boolean txt) {
  (void)self;
  (void)status;
  (void)blobId;
  (void)attachment;
  (void)transaction;
  (void)file;
  (void)txt;
}

static void util_dump_blob(void* self, void* status, void* blobId, void* attachment,
                           void* transaction, const char* file, fb_boolean txt) {
  (void)self;
  (void)status;
  (void)blobId;
  (void)attachment;
  (void)transaction;
  (void)file;
  (void)txt;
}

static void util_get_perf_counters(void* self, void* status, void* attachment,
                                   const char* countersSet, int64_t* counters) {
  (void)self;
  (void)status;
  (void)attachment;
  (void)countersSet;
  if (counters) counters[0] = 0;
}

static void* util_execute_create_database(void* self, void* status, unsigned stmtLength,
                                          const char* statement, unsigned dialect,
                                          fb_boolean* statementIsCreateDatabase) {
  (void)self;
  (void)status;
  (void)stmtLength;
  (void)statement;
  (void)dialect;
  if (statementIsCreateDatabase) *statementIsCreateDatabase = 0;
  return NULL;
}

static void util_decode_date(void* self, int date, unsigned* year, unsigned* month, unsigned* day) {
  (void)self;
  int y = 0;
  unsigned m = 0;
  unsigned d = 0;
  civil_from_days(date - firebird_epoch_offset, &y, &m, &d);
  if (year) *year = (unsigned)y;
  if (month) *month = m;
  if (day) *day = d;
}

static void util_decode_time(void* self, unsigned time, unsigned* hours, unsigned* minutes,
                             unsigned* seconds, unsigned* fractions) {
  (void)self;
  if (fractions) *fractions = time % 10000;
  unsigned total = time / 10000;
  if (seconds) *seconds = total % 60;
  total /= 60;
  if (minutes) *minutes = total % 60;
  if (hours) *hours = total / 60;
}

static int util_encode_date(void* self, unsigned year, unsigned month, unsigned day) {
  (void)self;
  return days_from_civil((int)year, month, day) + firebird_epoch_offset;
}

static unsigned util_encode_time(void* self, unsigned hours, unsigned minutes,
                                 unsigned seconds, unsigned fractions) {
  (void)self;
  return ((hours * 60 + minutes) * 60 + seconds) * 10000 + fractions;
}

static unsigned util_format_status(void* self, char* buffer, unsigned bufferSize, void* status) {
  (void)self;
  (void)status;
  const char* message = "fixture Firebird status";
  unsigned length = (unsigned)strlen(message);
  if (buffer && bufferSize > 0) {
    unsigned copy = length < bufferSize - 1 ? length : bufferSize - 1;
    memcpy(buffer, message, copy);
    buffer[copy] = '\0';
  }
  return length;
}

static unsigned util_get_client_version(void* self) {
  (void)self;
  return 5u << 8;
}

static void* util_get_xpb_builder(void* self, void* status, unsigned kind,
                                  const unsigned char* buffer, unsigned length) {
  (void)self;
  (void)status;
  (void)kind;
  (void)buffer;
  (void)length;
  return NULL;
}

static unsigned util_set_offsets(void* self, void* status, void* metadata, void* callback) {
  (void)self;
  (void)status;
  (void)metadata;
  (void)callback;
  return 0;
}

static UtilVTable util_vtable = {
  .dummy = NULL,
  .version = 2,
  .getFbVersion = util_get_fb_version,
  .loadBlob = util_load_blob,
  .dumpBlob = util_dump_blob,
  .getPerfCounters = util_get_perf_counters,
  .executeCreateDatabase = util_execute_create_database,
  .decodeDate = util_decode_date,
  .decodeTime = util_decode_time,
  .encodeDate = util_encode_date,
  .encodeTime = util_encode_time,
  .formatStatus = util_format_status,
  .getClientVersion = util_get_client_version,
  .getXpbBuilder = util_get_xpb_builder,
  .setOffsets = util_set_offsets,
};

static void provider_add_ref(void* self) {
  ((FakeProvider*)self)->references += 1;
}

static int provider_release(void* self) {
  FakeProvider* provider = (FakeProvider*)self;
  if (provider->references > 0) provider->references -= 1;
  return provider->references;
}

static void provider_set_owner(void* self, void* owner) {
  ((FakeProvider*)self)->owner = owner;
}

static void* provider_get_owner(void* self) {
  return ((FakeProvider*)self)->owner;
}

static void* provider_attach_database(void* self, void* status, const char* fileName,
                                      unsigned dpbLength, const unsigned char* dpb) {
  (void)self;
  (void)status;
  (void)fileName;
  (void)dpbLength;
  (void)dpb;
  return NULL;
}

static void* provider_create_database(void* self, void* status, const char* fileName,
                                      unsigned dpbLength, const unsigned char* dpb) {
  (void)self;
  (void)status;
  (void)fileName;
  (void)dpbLength;
  (void)dpb;
  return NULL;
}

static void* provider_attach_service_manager(void* self, void* status, const char* service,
                                             unsigned spbLength, const unsigned char* spb) {
  (void)self;
  (void)status;
  (void)service;
  (void)spbLength;
  (void)spb;
  return NULL;
}

static void provider_shutdown(void* self, void* status, unsigned timeout, int reason) {
  (void)self;
  (void)status;
  (void)timeout;
  (void)reason;
}

static void provider_set_db_crypt_callback(void* self, void* status, void* callback) {
  (void)self;
  (void)status;
  (void)callback;
}

static ProviderVTable provider_vtable = {
  .dummy = NULL,
  .version = 4,
  .addRef = provider_add_ref,
  .release = provider_release,
  .setOwner = provider_set_owner,
  .getOwner = provider_get_owner,
  .attachDatabase = provider_attach_database,
  .createDatabase = provider_create_database,
  .attachServiceManager = provider_attach_service_manager,
  .shutdown = provider_shutdown,
  .setDbCryptCallback = provider_set_db_crypt_callback,
};

static void* master_get_status(void* self) {
  (void)self;
  status_init(&fake_status);
  return &fake_status;
}

static void* master_get_dispatcher(void* self) {
  (void)self;
  return &fake_provider;
}

static void* return_null(void* self) {
  (void)self;
  return NULL;
}

static void* master_register_attachment(void* self, void* provider, void* attachment) {
  (void)self;
  (void)provider;
  (void)attachment;
  return NULL;
}

static void* master_register_transaction(void* self, void* attachment, void* transaction) {
  (void)self;
  (void)attachment;
  (void)transaction;
  return NULL;
}

static void* master_get_metadata_builder(void* self, void* status, unsigned fieldCount) {
  (void)self;
  (void)status;
  (void)fieldCount;
  return NULL;
}

static int master_server_mode(void* self, int mode) {
  (void)self;
  return mode;
}

static void* master_get_util_interface(void* self) {
  (void)self;
  return &fake_util;
}

static fb_boolean master_get_process_exiting(void* self) {
  (void)self;
  return 0;
}

static MasterVTable master_vtable = {
  .dummy = NULL,
  .version = 2,
  .getStatus = master_get_status,
  .getDispatcher = master_get_dispatcher,
  .getPluginManager = return_null,
  .getTimerControl = return_null,
  .getDtc = return_null,
  .registerAttachment = master_register_attachment,
  .registerTransaction = master_register_transaction,
  .getMetadataBuilder = master_get_metadata_builder,
  .serverMode = master_server_mode,
  .getUtilInterface = master_get_util_interface,
  .getConfigManager = return_null,
  .getProcessExiting = master_get_process_exiting,
};

__attribute__((visibility("default"))) void* fb_get_master_interface(void) {
  fake_status.dummy = NULL;
  fake_status.vtable = &status_vtable;
  fake_util.dummy = NULL;
  fake_util.vtable = &util_vtable;
  fake_provider.dummy = NULL;
  fake_provider.vtable = &provider_vtable;
  fake_provider.references = 1;
  fake_provider.owner = NULL;
  fake_master.dummy = NULL;
  fake_master.vtable = &master_vtable;
  status_init(&fake_status);
  return &fake_master;
}
