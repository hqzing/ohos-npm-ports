/*
 * Minimal ADBC 1.1 driver used only by the installed-package functional test.
 * Licensed under the Apache License, Version 2.0.
 */
#include <errno.h>
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#define FIXTURE_EXPORT __declspec(dllexport)
#else
#define FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

#define ADBC_STATUS_OK 0
#define ADBC_STATUS_NOT_IMPLEMENTED 2
#define ADBC_STATUS_NOT_FOUND 3
#define ADBC_STATUS_INVALID_ARGUMENT 5
#define ADBC_STATUS_INVALID_STATE 6
#define ADBC_STATUS_INTERNAL 9
#define ADBC_ERROR_VENDOR_CODE_PRIVATE_DATA INT32_MIN
#define ADBC_VERSION_1_0_0 1000000
#define ADBC_VERSION_1_1_0 1001000

#define ARROW_FLAG_NULLABLE 2

typedef uint8_t AdbcStatusCode;

struct AdbcDriver;
struct AdbcError {
  char* message;
  int32_t vendor_code;
  char sqlstate[5];
  void (*release)(struct AdbcError* error);
  void* private_data;
  struct AdbcDriver* private_driver;
};
struct AdbcDatabase {
  void* private_data;
  struct AdbcDriver* private_driver;
};
struct AdbcConnection {
  void* private_data;
  struct AdbcDriver* private_driver;
};
struct AdbcStatement {
  void* private_data;
  struct AdbcDriver* private_driver;
};
struct AdbcPartitions {
  size_t num_partitions;
  const uint8_t** partitions;
  const size_t* partition_lengths;
  void* private_data;
  void (*release)(struct AdbcPartitions* partitions);
};
struct AdbcErrorDetail {
  const char* key;
  const uint8_t* value;
  size_t value_length;
};

struct ArrowSchema {
  const char* format;
  const char* name;
  const char* metadata;
  int64_t flags;
  int64_t n_children;
  struct ArrowSchema** children;
  struct ArrowSchema* dictionary;
  void (*release)(struct ArrowSchema*);
  void* private_data;
};
struct ArrowArray {
  int64_t length;
  int64_t null_count;
  int64_t offset;
  int64_t n_buffers;
  int64_t n_children;
  const void** buffers;
  struct ArrowArray** children;
  struct ArrowArray* dictionary;
  void (*release)(struct ArrowArray*);
  void* private_data;
};
struct ArrowArrayStream {
  int (*get_schema)(struct ArrowArrayStream*, struct ArrowSchema* out);
  int (*get_next)(struct ArrowArrayStream*, struct ArrowArray* out);
  const char* (*get_last_error)(struct ArrowArrayStream*);
  void (*release)(struct ArrowArrayStream*);
  void* private_data;
};

struct AdbcDriver {
  void* private_data;
  void* private_manager;
  AdbcStatusCode (*release)(struct AdbcDriver*, struct AdbcError*);
  AdbcStatusCode (*DatabaseInit)(struct AdbcDatabase*, struct AdbcError*);
  AdbcStatusCode (*DatabaseNew)(struct AdbcDatabase*, struct AdbcError*);
  AdbcStatusCode (*DatabaseSetOption)(struct AdbcDatabase*, const char*, const char*, struct AdbcError*);
  AdbcStatusCode (*DatabaseRelease)(struct AdbcDatabase*, struct AdbcError*);
  AdbcStatusCode (*ConnectionCommit)(struct AdbcConnection*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetInfo)(struct AdbcConnection*, const uint32_t*, size_t, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetObjects)(struct AdbcConnection*, int, const char*, const char*, const char*, const char**, const char*, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetTableSchema)(struct AdbcConnection*, const char*, const char*, const char*, struct ArrowSchema*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetTableTypes)(struct AdbcConnection*, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*ConnectionInit)(struct AdbcConnection*, struct AdbcDatabase*, struct AdbcError*);
  AdbcStatusCode (*ConnectionNew)(struct AdbcConnection*, struct AdbcError*);
  AdbcStatusCode (*ConnectionSetOption)(struct AdbcConnection*, const char*, const char*, struct AdbcError*);
  AdbcStatusCode (*ConnectionReadPartition)(struct AdbcConnection*, const uint8_t*, size_t, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*ConnectionRelease)(struct AdbcConnection*, struct AdbcError*);
  AdbcStatusCode (*ConnectionRollback)(struct AdbcConnection*, struct AdbcError*);
  AdbcStatusCode (*StatementBind)(struct AdbcStatement*, struct ArrowArray*, struct ArrowSchema*, struct AdbcError*);
  AdbcStatusCode (*StatementBindStream)(struct AdbcStatement*, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*StatementExecuteQuery)(struct AdbcStatement*, struct ArrowArrayStream*, int64_t*, struct AdbcError*);
  AdbcStatusCode (*StatementExecutePartitions)(struct AdbcStatement*, struct ArrowSchema*, struct AdbcPartitions*, int64_t*, struct AdbcError*);
  AdbcStatusCode (*StatementGetParameterSchema)(struct AdbcStatement*, struct ArrowSchema*, struct AdbcError*);
  AdbcStatusCode (*StatementNew)(struct AdbcConnection*, struct AdbcStatement*, struct AdbcError*);
  AdbcStatusCode (*StatementPrepare)(struct AdbcStatement*, struct AdbcError*);
  AdbcStatusCode (*StatementRelease)(struct AdbcStatement*, struct AdbcError*);
  AdbcStatusCode (*StatementSetOption)(struct AdbcStatement*, const char*, const char*, struct AdbcError*);
  AdbcStatusCode (*StatementSetSqlQuery)(struct AdbcStatement*, const char*, struct AdbcError*);
  AdbcStatusCode (*StatementSetSubstraitPlan)(struct AdbcStatement*, const uint8_t*, size_t, struct AdbcError*);
  int (*ErrorGetDetailCount)(const struct AdbcError*);
  struct AdbcErrorDetail (*ErrorGetDetail)(const struct AdbcError*, int);
  const struct AdbcError* (*ErrorFromArrayStream)(struct ArrowArrayStream*, AdbcStatusCode*);
  AdbcStatusCode (*DatabaseGetOption)(struct AdbcDatabase*, const char*, char*, size_t*, struct AdbcError*);
  AdbcStatusCode (*DatabaseGetOptionBytes)(struct AdbcDatabase*, const char*, uint8_t*, size_t*, struct AdbcError*);
  AdbcStatusCode (*DatabaseGetOptionDouble)(struct AdbcDatabase*, const char*, double*, struct AdbcError*);
  AdbcStatusCode (*DatabaseGetOptionInt)(struct AdbcDatabase*, const char*, int64_t*, struct AdbcError*);
  AdbcStatusCode (*DatabaseSetOptionBytes)(struct AdbcDatabase*, const char*, const uint8_t*, size_t, struct AdbcError*);
  AdbcStatusCode (*DatabaseSetOptionDouble)(struct AdbcDatabase*, const char*, double, struct AdbcError*);
  AdbcStatusCode (*DatabaseSetOptionInt)(struct AdbcDatabase*, const char*, int64_t, struct AdbcError*);
  AdbcStatusCode (*ConnectionCancel)(struct AdbcConnection*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetOption)(struct AdbcConnection*, const char*, char*, size_t*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetOptionBytes)(struct AdbcConnection*, const char*, uint8_t*, size_t*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetOptionDouble)(struct AdbcConnection*, const char*, double*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetOptionInt)(struct AdbcConnection*, const char*, int64_t*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetStatistics)(struct AdbcConnection*, const char*, const char*, const char*, char, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*ConnectionGetStatisticNames)(struct AdbcConnection*, struct ArrowArrayStream*, struct AdbcError*);
  AdbcStatusCode (*ConnectionSetOptionBytes)(struct AdbcConnection*, const char*, const uint8_t*, size_t, struct AdbcError*);
  AdbcStatusCode (*ConnectionSetOptionDouble)(struct AdbcConnection*, const char*, double, struct AdbcError*);
  AdbcStatusCode (*ConnectionSetOptionInt)(struct AdbcConnection*, const char*, int64_t, struct AdbcError*);
  AdbcStatusCode (*StatementCancel)(struct AdbcStatement*, struct AdbcError*);
  AdbcStatusCode (*StatementExecuteSchema)(struct AdbcStatement*, struct ArrowSchema*, struct AdbcError*);
  AdbcStatusCode (*StatementGetOption)(struct AdbcStatement*, const char*, char*, size_t*, struct AdbcError*);
  AdbcStatusCode (*StatementGetOptionBytes)(struct AdbcStatement*, const char*, uint8_t*, size_t*, struct AdbcError*);
  AdbcStatusCode (*StatementGetOptionDouble)(struct AdbcStatement*, const char*, double*, struct AdbcError*);
  AdbcStatusCode (*StatementGetOptionInt)(struct AdbcStatement*, const char*, int64_t*, struct AdbcError*);
  AdbcStatusCode (*StatementSetOptionBytes)(struct AdbcStatement*, const char*, const uint8_t*, size_t, struct AdbcError*);
  AdbcStatusCode (*StatementSetOptionDouble)(struct AdbcStatement*, const char*, double, struct AdbcError*);
  AdbcStatusCode (*StatementSetOptionInt)(struct AdbcStatement*, const char*, int64_t, struct AdbcError*);
};

enum FixtureStreamKind {
  STREAM_QUERY = 0,
  STREAM_INFO = 1,
  STREAM_TABLE_TYPES = 2,
  STREAM_OBJECTS = 3,
  STREAM_TABLE_SCHEMA = 4
};

struct FixtureDatabase { int initialized; };
struct FixtureConnection { int initialized; };
struct FixtureStatement { char* query; };

static void fixture_error_release(struct AdbcError* error) {
  if (!error) return;
  free(error->message);
  error->message = NULL;
  error->release = NULL;
}

static AdbcStatusCode set_error(struct AdbcError* error, AdbcStatusCode status,
                                int32_t vendor_code, const char* sqlstate,
                                const char* message) {
  if (error) {
    error->message = (char*)malloc(strlen(message) + 1);
    if (error->message) strcpy(error->message, message);
    error->vendor_code = vendor_code;
    memset(error->sqlstate, 0, sizeof(error->sqlstate));
    if (sqlstate) {
      size_t n = strlen(sqlstate);
      if (n > 5) n = 5;
      memcpy(error->sqlstate, sqlstate, n);
    }
    error->release = fixture_error_release;
  }
  return status;
}

static void child_schema_release(struct ArrowSchema* schema) {
  if (schema) schema->release = NULL;
}
static void child_array_release(struct ArrowArray* array) {
  if (array) array->release = NULL;
}

struct SchemaTree {
  struct ArrowSchema root;
  struct ArrowSchema children[4];
  struct ArrowSchema* child_ptrs[4];
};

static void schema_tree_release(struct ArrowSchema* schema) {
  if (!schema || !schema->release) return;
  struct SchemaTree* tree = (struct SchemaTree*)schema->private_data;
  if (tree) {
    for (int i = 0; i < tree->root.n_children; ++i) {
      tree->children[i].release = NULL;
    }
    free(tree);
  }
  schema->release = NULL;
  schema->private_data = NULL;
}

static void set_schema_column(struct ArrowSchema* schema, const char* name,
                              const char* format) {
  schema->format = format;
  schema->name = name;
  schema->metadata = NULL;
  schema->flags = ARROW_FLAG_NULLABLE;
  schema->n_children = 0;
  schema->children = NULL;
  schema->dictionary = NULL;
  schema->release = child_schema_release;
  schema->private_data = NULL;
}

static AdbcStatusCode make_schema(struct ArrowSchema* out, int kind) {
  if (!out) return ADBC_STATUS_INVALID_ARGUMENT;
  struct SchemaTree* tree = (struct SchemaTree*)calloc(1, sizeof(*tree));
  if (!tree) return ADBC_STATUS_INTERNAL;
  int n = 0;
  if (kind == STREAM_QUERY || kind == STREAM_TABLE_SCHEMA) {
    set_schema_column(&tree->children[0], "id", "l");
    set_schema_column(&tree->children[1], "name", "u");
    n = 2;
  } else if (kind == STREAM_INFO) {
    set_schema_column(&tree->children[0], "info_name", "I");
    set_schema_column(&tree->children[1], "info_value", "u");
    n = 2;
  } else if (kind == STREAM_TABLE_TYPES) {
    set_schema_column(&tree->children[0], "table_type", "u");
    n = 1;
  } else {
    set_schema_column(&tree->children[0], "catalog_name", "u");
    n = 1;
  }
  for (int i = 0; i < n; ++i) tree->child_ptrs[i] = &tree->children[i];
  tree->root.format = "+s";
  tree->root.name = "";
  tree->root.metadata = NULL;
  tree->root.flags = 0;
  tree->root.n_children = n;
  tree->root.children = tree->child_ptrs;
  tree->root.dictionary = NULL;
  tree->root.release = schema_tree_release;
  tree->root.private_data = tree;
  *out = tree->root;
  return ADBC_STATUS_OK;
}

struct ArrayTree {
  struct ArrowArray root;
  struct ArrowArray children[4];
  struct ArrowArray* child_ptrs[4];
  const void* root_buffers[1];
  const void* child_buffers[4][3];
  int64_t i64_values[4][8];
  uint32_t u32_values[4][8];
  int32_t offsets[4][9];
  char text[4][256];
};

static void array_tree_release(struct ArrowArray* array) {
  if (!array || !array->release) return;
  struct ArrayTree* tree = (struct ArrayTree*)array->private_data;
  if (tree) {
    for (int i = 0; i < tree->root.n_children; ++i) {
      tree->children[i].release = NULL;
    }
    free(tree);
  }
  array->release = NULL;
  array->private_data = NULL;
}

static void setup_child(struct ArrayTree* tree, int col, int64_t rows) {
  struct ArrowArray* child = &tree->children[col];
  child->length = rows;
  child->null_count = 0;
  child->offset = 0;
  child->n_buffers = 3;
  child->n_children = 0;
  child->buffers = tree->child_buffers[col];
  child->children = NULL;
  child->dictionary = NULL;
  child->release = child_array_release;
  child->private_data = NULL;
  tree->child_buffers[col][0] = NULL;
  tree->child_buffers[col][1] = NULL;
  tree->child_buffers[col][2] = NULL;
}

static void set_i64_column(struct ArrayTree* tree, int col, const int64_t* values, int64_t rows) {
  setup_child(tree, col, rows);
  tree->children[col].n_buffers = 2;
  for (int64_t i = 0; i < rows; ++i) tree->i64_values[col][i] = values[i];
  tree->child_buffers[col][1] = tree->i64_values[col];
}

static void set_u32_column(struct ArrayTree* tree, int col, const uint32_t* values, int64_t rows) {
  setup_child(tree, col, rows);
  tree->children[col].n_buffers = 2;
  for (int64_t i = 0; i < rows; ++i) tree->u32_values[col][i] = values[i];
  tree->child_buffers[col][1] = tree->u32_values[col];
}

static void set_utf8_column(struct ArrayTree* tree, int col, const char* const* values, int64_t rows) {
  setup_child(tree, col, rows);
  int32_t offset = 0;
  tree->offsets[col][0] = 0;
  for (int64_t i = 0; i < rows; ++i) {
    size_t len = strlen(values[i]);
    memcpy(tree->text[col] + offset, values[i], len);
    offset += (int32_t)len;
    tree->offsets[col][i + 1] = offset;
  }
  tree->child_buffers[col][1] = tree->offsets[col];
  tree->child_buffers[col][2] = tree->text[col];
}

static AdbcStatusCode make_batch(struct ArrowArray* out, int kind) {
  if (!out) return ADBC_STATUS_INVALID_ARGUMENT;
  struct ArrayTree* tree = (struct ArrayTree*)calloc(1, sizeof(*tree));
  if (!tree) return ADBC_STATUS_INTERNAL;
  int ncols = 0;
  int64_t rows = 0;
  if (kind == STREAM_QUERY) {
    static const int64_t ids[3] = {1, 2, 3};
    static const char* const names[3] = {"alice", "bob", "carol"};
    set_i64_column(tree, 0, ids, 3);
    set_utf8_column(tree, 1, names, 3);
    ncols = 2;
    rows = 3;
  } else if (kind == STREAM_INFO) {
    static const uint32_t codes[2] = {100, 101};
    static const char* const values[2] = {"fixture-driver", "fixture-value"};
    set_u32_column(tree, 0, codes, 2);
    set_utf8_column(tree, 1, values, 2);
    ncols = 2;
    rows = 2;
  } else if (kind == STREAM_TABLE_TYPES) {
    static const char* const types[2] = {"table", "view"};
    set_utf8_column(tree, 0, types, 2);
    ncols = 1;
    rows = 2;
  } else {
    static const char* const catalogs[1] = {"main"};
    set_utf8_column(tree, 0, catalogs, 1);
    ncols = 1;
    rows = 1;
  }
  for (int i = 0; i < ncols; ++i) tree->child_ptrs[i] = &tree->children[i];
  tree->root_buffers[0] = NULL;
  tree->root.length = rows;
  tree->root.null_count = 0;
  tree->root.offset = 0;
  tree->root.n_buffers = 1;
  tree->root.n_children = ncols;
  tree->root.buffers = tree->root_buffers;
  tree->root.children = tree->child_ptrs;
  tree->root.dictionary = NULL;
  tree->root.release = array_tree_release;
  tree->root.private_data = tree;
  *out = tree->root;
  return ADBC_STATUS_OK;
}

struct FixtureStream {
  struct ArrowArrayStream base;
  int kind;
  int done;
  char last_error[128];
};

static int stream_get_schema(struct ArrowArrayStream* stream, struct ArrowSchema* out) {
  struct FixtureStream* self = (struct FixtureStream*)stream->private_data;
  if (!self) return EINVAL;
  AdbcStatusCode status = make_schema(out, self->kind);
  if (status != ADBC_STATUS_OK) {
    snprintf(self->last_error, sizeof(self->last_error), "failed to create schema");
    return EINVAL;
  }
  return 0;
}

static int stream_get_next(struct ArrowArrayStream* stream, struct ArrowArray* out) {
  struct FixtureStream* self = (struct FixtureStream*)stream->private_data;
  if (!self) return EINVAL;
  if (self->done) {
    memset(out, 0, sizeof(*out));
    return 0;
  }
  AdbcStatusCode status = make_batch(out, self->kind);
  if (status != ADBC_STATUS_OK) {
    snprintf(self->last_error, sizeof(self->last_error), "failed to create batch");
    return EINVAL;
  }
  self->done = 1;
  return 0;
}

static const char* stream_get_last_error(struct ArrowArrayStream* stream) {
  struct FixtureStream* self = (struct FixtureStream*)stream->private_data;
  if (!self || self->last_error[0] == '\0') return NULL;
  return self->last_error;
}

static void stream_release(struct ArrowArrayStream* stream) {
  if (!stream) return;
  struct FixtureStream* self = (struct FixtureStream*)stream->private_data;
  free(self);
  stream->private_data = NULL;
  stream->release = NULL;
}

static AdbcStatusCode init_stream(struct ArrowArrayStream* out, int kind) {
  if (!out) return ADBC_STATUS_INVALID_ARGUMENT;
  struct FixtureStream* self = (struct FixtureStream*)calloc(1, sizeof(*self));
  if (!self) return ADBC_STATUS_INTERNAL;
  self->kind = kind;
  out->get_schema = stream_get_schema;
  out->get_next = stream_get_next;
  out->get_last_error = stream_get_last_error;
  out->release = stream_release;
  out->private_data = self;
  return ADBC_STATUS_OK;
}

static AdbcStatusCode db_new(struct AdbcDatabase* database, struct AdbcError* error) {
  (void)error;
  if (!database) return ADBC_STATUS_INVALID_ARGUMENT;
  database->private_data = calloc(1, sizeof(struct FixtureDatabase));
  if (!database->private_data) return ADBC_STATUS_INTERNAL;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode db_set_option(struct AdbcDatabase* database, const char* key, const char* value, struct AdbcError* error) {
  (void)database; (void)key; (void)value; (void)error;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode db_init(struct AdbcDatabase* database, struct AdbcError* error) {
  (void)error;
  if (!database || !database->private_data) return ADBC_STATUS_INVALID_STATE;
  ((struct FixtureDatabase*)database->private_data)->initialized = 1;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode db_release(struct AdbcDatabase* database, struct AdbcError* error) {
  (void)error;
  if (database) { free(database->private_data); database->private_data = NULL; }
  return ADBC_STATUS_OK;
}

static AdbcStatusCode conn_new(struct AdbcConnection* connection, struct AdbcError* error) {
  (void)error;
  if (!connection) return ADBC_STATUS_INVALID_ARGUMENT;
  connection->private_data = calloc(1, sizeof(struct FixtureConnection));
  if (!connection->private_data) return ADBC_STATUS_INTERNAL;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode conn_init(struct AdbcConnection* connection, struct AdbcDatabase* database, struct AdbcError* error) {
  (void)database; (void)error;
  if (!connection || !connection->private_data) return ADBC_STATUS_INVALID_STATE;
  ((struct FixtureConnection*)connection->private_data)->initialized = 1;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode conn_set_option(struct AdbcConnection* connection, const char* key, const char* value, struct AdbcError* error) {
  (void)connection;
  if (key && strcmp(key, "adbc.connection.read_only") == 0 && value && strcmp(value, "true") == 0) {
    return set_error(error, ADBC_STATUS_NOT_IMPLEMENTED, ADBC_ERROR_VENDOR_CODE_PRIVATE_DATA, NULL,
                     "fixture driver does not support read-only connections");
  }
  return ADBC_STATUS_OK;
}
static AdbcStatusCode conn_release(struct AdbcConnection* connection, struct AdbcError* error) {
  (void)error;
  if (connection) { free(connection->private_data); connection->private_data = NULL; }
  return ADBC_STATUS_OK;
}
static AdbcStatusCode conn_commit(struct AdbcConnection* connection, struct AdbcError* error) {
  (void)connection; (void)error;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode conn_rollback(struct AdbcConnection* connection, struct AdbcError* error) {
  (void)connection; (void)error;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode conn_get_info(struct AdbcConnection* connection, const uint32_t* codes, size_t count, struct ArrowArrayStream* out, struct AdbcError* error) {
  (void)connection; (void)codes; (void)count; (void)error;
  return init_stream(out, STREAM_INFO);
}
static AdbcStatusCode conn_get_objects(struct AdbcConnection* connection, int depth, const char* catalog, const char* db_schema, const char* table_name, const char** table_type, const char* column_name, struct ArrowArrayStream* out, struct AdbcError* error) {
  (void)connection; (void)depth; (void)catalog; (void)db_schema; (void)table_name; (void)table_type; (void)column_name; (void)error;
  return init_stream(out, STREAM_OBJECTS);
}
static AdbcStatusCode conn_get_table_schema(struct AdbcConnection* connection, const char* catalog, const char* db_schema, const char* table_name, struct ArrowSchema* out, struct AdbcError* error) {
  (void)connection; (void)catalog; (void)db_schema; (void)table_name; (void)error;
  if (!out) return ADBC_STATUS_INVALID_ARGUMENT;
  AdbcStatusCode status = make_schema(out, STREAM_TABLE_SCHEMA);
  return status == ADBC_STATUS_OK ? ADBC_STATUS_OK : status;
}
static AdbcStatusCode conn_get_table_types(struct AdbcConnection* connection, struct ArrowArrayStream* out, struct AdbcError* error) {
  (void)connection; (void)error;
  return init_stream(out, STREAM_TABLE_TYPES);
}

static AdbcStatusCode stmt_new(struct AdbcConnection* connection, struct AdbcStatement* statement, struct AdbcError* error) {
  (void)connection; (void)error;
  if (!statement) return ADBC_STATUS_INVALID_ARGUMENT;
  statement->private_data = calloc(1, sizeof(struct FixtureStatement));
  if (!statement->private_data) return ADBC_STATUS_INTERNAL;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_release(struct AdbcStatement* statement, struct AdbcError* error) {
  (void)error;
  if (statement) {
    struct FixtureStatement* st = (struct FixtureStatement*)statement->private_data;
    if (st) { free(st->query); free(st); }
    statement->private_data = NULL;
  }
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_set_option(struct AdbcStatement* statement, const char* key, const char* value, struct AdbcError* error) {
  (void)statement; (void)key; (void)value; (void)error;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_set_sql_query(struct AdbcStatement* statement, const char* query, struct AdbcError* error) {
  if (!statement || !statement->private_data) return set_error(error, ADBC_STATUS_INVALID_STATE, ADBC_ERROR_VENDOR_CODE_PRIVATE_DATA, NULL, "statement is not initialized");
  struct FixtureStatement* st = (struct FixtureStatement*)statement->private_data;
  free(st->query);
  st->query = query ? strdup(query) : NULL;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_prepare(struct AdbcStatement* statement, struct AdbcError* error) {
  (void)statement; (void)error;
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_bind(struct AdbcStatement* statement, struct ArrowArray* values, struct ArrowSchema* schema, struct AdbcError* error) {
  (void)statement; (void)error;
  if (values && values->release) values->release(values);
  if (schema && schema->release) schema->release(schema);
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_bind_stream(struct AdbcStatement* statement, struct ArrowArrayStream* stream, struct AdbcError* error) {
  (void)statement; (void)error;
  if (!stream || !stream->release) return ADBC_STATUS_OK;
  if (stream->get_schema) {
    struct ArrowSchema schema;
    memset(&schema, 0, sizeof(schema));
    if (stream->get_schema(stream, &schema) == 0 && schema.release) schema.release(&schema);
  }
  if (stream->get_next) {
    for (;;) {
      struct ArrowArray array;
      memset(&array, 0, sizeof(array));
      int rc = stream->get_next(stream, &array);
      if (rc != 0) break;
      if (!array.release) break;
      array.release(&array);
    }
  }
  if (stream->release) stream->release(stream);
  return ADBC_STATUS_OK;
}
static AdbcStatusCode stmt_execute_query(struct AdbcStatement* statement, struct ArrowArrayStream* out, int64_t* rows_affected, struct AdbcError* error) {
  struct FixtureStatement* st = statement && statement->private_data ? (struct FixtureStatement*)statement->private_data : NULL;
  const char* query = st && st->query ? st->query : "";
  if (strstr(query, "FAIL")) {
    return set_error(error, ADBC_STATUS_INVALID_ARGUMENT, 42, "HY000", "fixture driver failure");
  }
  if (out) {
    AdbcStatusCode status = init_stream(out, STREAM_QUERY);
    if (status != ADBC_STATUS_OK) return status;
    if (rows_affected) *rows_affected = 3;
  } else if (rows_affected) {
    *rows_affected = 1;
  }
  return ADBC_STATUS_OK;
}
static AdbcStatusCode driver_release(struct AdbcDriver* driver, struct AdbcError* error) {
  (void)error;
  if (driver) driver->private_data = NULL;
  return ADBC_STATUS_OK;
}

FIXTURE_EXPORT AdbcStatusCode AdbcDriverInit(int version, void* driver, struct AdbcError* error) {
  if (version != ADBC_VERSION_1_0_0 && version != ADBC_VERSION_1_1_0) {
    return set_error(error, ADBC_STATUS_NOT_IMPLEMENTED, ADBC_ERROR_VENDOR_CODE_PRIVATE_DATA, NULL,
                     "unsupported ADBC version");
  }
  if (!driver) return set_error(error, ADBC_STATUS_INVALID_ARGUMENT, ADBC_ERROR_VENDOR_CODE_PRIVATE_DATA, NULL, "driver is null");
  size_t size = version >= ADBC_VERSION_1_1_0 ? sizeof(struct AdbcDriver) : offsetof(struct AdbcDriver, ErrorGetDetailCount);
  memset(driver, 0, size);
  struct AdbcDriver* d = (struct AdbcDriver*)driver;
  d->release = driver_release;
  d->DatabaseNew = db_new;
  d->DatabaseSetOption = db_set_option;
  d->DatabaseInit = db_init;
  d->DatabaseRelease = db_release;
  d->ConnectionNew = conn_new;
  d->ConnectionInit = conn_init;
  d->ConnectionSetOption = conn_set_option;
  d->ConnectionRelease = conn_release;
  d->ConnectionCommit = conn_commit;
  d->ConnectionRollback = conn_rollback;
  d->ConnectionGetInfo = conn_get_info;
  d->ConnectionGetObjects = conn_get_objects;
  d->ConnectionGetTableSchema = conn_get_table_schema;
  d->ConnectionGetTableTypes = conn_get_table_types;
  d->StatementNew = stmt_new;
  d->StatementRelease = stmt_release;
  d->StatementSetOption = stmt_set_option;
  d->StatementSetSqlQuery = stmt_set_sql_query;
  d->StatementPrepare = stmt_prepare;
  d->StatementBind = stmt_bind;
  d->StatementBindStream = stmt_bind_stream;
  d->StatementExecuteQuery = stmt_execute_query;
  return ADBC_STATUS_OK;
}
