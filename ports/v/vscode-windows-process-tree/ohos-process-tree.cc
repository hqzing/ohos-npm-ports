/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#include <node_api.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <limits>
#include <sstream>
#include <string>
#include <thread>
#include <unistd.h>
#include <utility>
#include <vector>

namespace {

constexpr uint32_t kFlagMemory = 1;
constexpr uint32_t kFlagCommandLine = 2;
constexpr uint32_t kMaxProcesses = 1024;
constexpr size_t kMaxCommandLine = 512;

struct ProcessInfo {
  std::string name;
  int32_t pid = 0;
  int32_t ppid = 0;
  uint64_t memory = 0;
  std::string command_line;
};

struct CpuSample {
  int32_t pid = 0;
  double cpu = std::numeric_limits<double>::quiet_NaN();
  uint64_t initial_process_time = 0;
  uint64_t initial_system_time = 0;
  bool sampled = false;
};

struct ProcessListWork {
  uint32_t flags = 0;
  napi_ref callback = nullptr;
  napi_async_work work = nullptr;
  std::vector<ProcessInfo> processes;
};

struct CpuUsageWork {
  napi_ref callback = nullptr;
  napi_ref processes = nullptr;
  napi_async_work work = nullptr;
  std::vector<CpuSample> samples;
};

void ThrowTypeError(napi_env env, const char* message) {
  napi_throw_type_error(env, nullptr, message);
}

void ThrowError(napi_env env, const char* message) {
  napi_throw_error(env, nullptr, message);
}

bool HasType(napi_env env, napi_value value, napi_valuetype expected) {
  napi_valuetype actual = napi_undefined;
  return napi_typeof(env, value, &actual) == napi_ok && actual == expected;
}

napi_value Undefined(napi_env env) {
  napi_value value = nullptr;
  napi_get_undefined(env, &value);
  return value;
}

napi_value MakeString(napi_env env, const std::string& value) {
  napi_value result = nullptr;
  napi_create_string_utf8(env, value.data(), value.size(), &result);
  return result;
}

std::string ProcPath(int32_t pid, const char* name) {
  return "/proc/" + std::to_string(pid) + "/" + name;
}

bool ReadFileContent(const std::string& path, std::string& output, size_t limit) {
  output.clear();
  FILE* file = std::fopen(path.c_str(), "rb");
  if (file == nullptr) return false;
  char buffer[4096];
  while (output.size() < limit) {
    size_t capacity = std::min(sizeof(buffer), limit - output.size());
    size_t count = std::fread(buffer, 1, capacity, file);
    if (count == 0) break;
    output.append(buffer, count);
  }
  std::fclose(file);
  return true;
}

// Parse the fields shared by /proc/<pid>/stat. The comm field can contain
// spaces and parentheses, so locate its outer delimiters before tokenizing.
bool ParseStat(const std::string& content,
               std::string& comm,
               int32_t& ppid,
               uint64_t& total_time) {
  size_t open = content.find('(');
  size_t close = content.rfind(')');
  if (open == std::string::npos || close == std::string::npos || close <= open) {
    return false;
  }
  comm = content.substr(open + 1, close - open - 1);
  std::istringstream rest(content.substr(close + 1));
  std::string state;
  long long parent = 0;
  long long pgrp = 0;
  long long session = 0;
  long long tty_nr = 0;
  long long tpgid = 0;
  unsigned long long flags = 0;
  unsigned long long minflt = 0;
  unsigned long long cminflt = 0;
  unsigned long long majflt = 0;
  unsigned long long cmajflt = 0;
  unsigned long long utime = 0;
  unsigned long long stime = 0;
  if (!(rest >> state >> parent >> pgrp >> session >> tty_nr >> tpgid >> flags >>
        minflt >> cminflt >> majflt >> cmajflt >> utime >> stime)) {
    return false;
  }
  if (parent < 0 || parent > std::numeric_limits<int32_t>::max()) {
    return false;
  }
  ppid = static_cast<int32_t>(parent);
  total_time = utime + stime;
  return true;
}

bool ReadStat(int32_t pid,
              std::string& comm,
              int32_t& ppid,
              uint64_t& total_time) {
  if (pid <= 0) return false;
  std::string content;
  if (!ReadFileContent(ProcPath(pid, "stat"), content, 8192)) return false;
  return ParseStat(content, comm, ppid, total_time);
}

std::string ReadProcessName(int32_t pid, const std::string& comm) {
  char buffer[4096];
  std::string path = ProcPath(pid, "exe");
  ssize_t length = readlink(path.c_str(), buffer, sizeof(buffer) - 1);
  if (length > 0) {
    std::string target(buffer, static_cast<size_t>(length));
    const std::string deleted_suffix = " (deleted)";
    if (target.size() > deleted_suffix.size() &&
        target.compare(target.size() - deleted_suffix.size(),
                       deleted_suffix.size(),
                       deleted_suffix) == 0) {
      target.resize(target.size() - deleted_suffix.size());
    }
    size_t slash = target.find_last_of('/');
    std::string name = slash == std::string::npos ? target : target.substr(slash + 1);
    if (!name.empty()) return name;
  }
  return comm;
}

void ReadMemoryUsage(int32_t pid, ProcessInfo& info) {
  std::string content;
  if (!ReadFileContent(ProcPath(pid, "statm"), content, 1024)) return;
  unsigned long long size = 0;
  unsigned long long resident = 0;
  std::istringstream values(content);
  if (!(values >> size >> resident)) return;
  long page_size = sysconf(_SC_PAGE_SIZE);
  if (page_size <= 0) return;
  info.memory = resident * static_cast<uint64_t>(page_size);
}

std::string ReadCommandLine(int32_t pid) {
  std::string content;
  if (!ReadFileContent(ProcPath(pid, "cmdline"), content, 4096)) return "";
  for (char& character : content) {
    if (character == '\0') character = ' ';
  }
  while (!content.empty() && (content.back() == ' ' || content.back() == '\0')) {
    content.pop_back();
  }
  if (content.size() > kMaxCommandLine) content.resize(kMaxCommandLine);
  return content;
}

std::vector<int32_t> ListProcessIds() {
  std::vector<int32_t> pids;
  DIR* directory = opendir("/proc");
  if (directory == nullptr) return pids;
  while (dirent* entry = readdir(directory)) {
    const char* name = entry->d_name;
    if (name[0] < '0' || name[0] > '9') continue;
    bool numeric = true;
    for (const char* cursor = name; *cursor != '\0'; ++cursor) {
      if (*cursor < '0' || *cursor > '9') {
        numeric = false;
        break;
      }
    }
    if (!numeric) continue;
    errno = 0;
    char* end = nullptr;
    long value = std::strtol(name, &end, 10);
    if (errno != 0 || end == name || *end != '\0' || value <= 0 ||
        value > std::numeric_limits<int32_t>::max()) {
      continue;
    }
    pids.push_back(static_cast<int32_t>(value));
  }
  closedir(directory);
  std::sort(pids.begin(), pids.end());
  return pids;
}

std::vector<ProcessInfo> GetRawProcessList(uint32_t flags) {
  std::vector<ProcessInfo> processes;
  for (int32_t pid : ListProcessIds()) {
    if (processes.size() >= kMaxProcesses) break;
    std::string comm;
    int32_t ppid = 0;
    uint64_t process_time = 0;
    if (!ReadStat(pid, comm, ppid, process_time)) continue;
    ProcessInfo info;
    info.pid = pid;
    info.ppid = ppid;
    info.name = ReadProcessName(pid, comm);
    if ((flags & kFlagMemory) != 0) {
      ReadMemoryUsage(pid, info);
    }
    if ((flags & kFlagCommandLine) != 0) {
      info.command_line = ReadCommandLine(pid);
    }
    processes.push_back(std::move(info));
  }
  return processes;
}

bool ReadProcessCpuTime(int32_t pid, uint64_t& total_time) {
  std::string comm;
  int32_t ppid = 0;
  return ReadStat(pid, comm, ppid, total_time);
}

bool ReadSystemCpuTime(uint64_t& total_time) {
  std::string content;
  if (!ReadFileContent("/proc/stat", content, 8192)) return false;
  size_t newline = content.find('\n');
  std::string line = newline == std::string::npos ? content : content.substr(0, newline);
  std::istringstream values(line);
  std::string label;
  if (!(values >> label) || label != "cpu") return false;
  uint64_t total = 0;
  unsigned long long value = 0;
  int field = 0;
  while (values >> value) {
    // user, nice, system, idle, iowait, irq, softirq, steal
    if (field < 8) total += value;
    ++field;
  }
  if (field < 4) return false;
  total_time = total;
  return true;
}

void ExecuteProcessList(napi_env env, void* data) {
  (void)env;
  auto* work = static_cast<ProcessListWork*>(data);
  work->processes = GetRawProcessList(work->flags);
}

void CompleteProcessList(napi_env env, napi_status status, void* data) {
  auto* work = static_cast<ProcessListWork*>(data);
  if (status == napi_ok) {
    napi_value callback = nullptr;
    if (napi_get_reference_value(env, work->callback, &callback) == napi_ok &&
        callback != nullptr) {
      napi_value result = nullptr;
      napi_create_array_with_length(env, work->processes.size(), &result);
      for (size_t index = 0; index < work->processes.size(); ++index) {
        const ProcessInfo& info = work->processes[index];
        napi_value object = nullptr;
        napi_create_object(env, &object);
        napi_set_named_property(env, object, "name", MakeString(env, info.name));
        napi_value number = nullptr;
        napi_create_int32(env, info.pid, &number);
        napi_set_named_property(env, object, "pid", number);
        napi_create_int32(env, info.ppid, &number);
        napi_set_named_property(env, object, "ppid", number);
        if ((work->flags & kFlagMemory) != 0) {
          napi_create_double(env, static_cast<double>(info.memory), &number);
          napi_set_named_property(env, object, "memory", number);
        }
        if ((work->flags & kFlagCommandLine) != 0) {
          napi_set_named_property(
              env, object, "commandLine", MakeString(env, info.command_line));
        }
        napi_set_element(env, result, static_cast<uint32_t>(index), object);
      }
      napi_value undefined = Undefined(env);
      napi_value ignored = nullptr;
      napi_call_function(env, undefined, callback, 1, &result, &ignored);
    }
  }
  if (work->callback != nullptr) napi_delete_reference(env, work->callback);
  if (work->work != nullptr) napi_delete_async_work(env, work->work);
  delete work;
}

napi_value GetProcessList(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2] = {nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2) {
    ThrowTypeError(env, "GetProcessList expects two arguments.");
    return nullptr;
  }
  if (!HasType(env, args[0], napi_function)) {
    ThrowTypeError(
        env, "The first argument of GetProcessList, callback, must be a function.");
    return nullptr;
  }
  if (!HasType(env, args[1], napi_number)) {
    ThrowTypeError(
        env, "The second argument of GetProcessList, flags, must be a number.");
    return nullptr;
  }
  int32_t flags = 0;
  if (napi_get_value_int32(env, args[1], &flags) != napi_ok) {
    ThrowTypeError(
        env, "The second argument of GetProcessList, flags, must be a number.");
    return nullptr;
  }

  auto* work = new ProcessListWork();
  work->flags = static_cast<uint32_t>(flags);
  if (napi_create_reference(env, args[0], 1, &work->callback) != napi_ok) {
    delete work;
    ThrowError(env, "Failed to create callback reference.");
    return nullptr;
  }
  napi_value resource_name =
      MakeString(env, "windows-process-tree:addon.GetProcessListWorker");
  if (napi_create_async_work(env,
                             nullptr,
                             resource_name,
                             ExecuteProcessList,
                             CompleteProcessList,
                             work,
                             &work->work) != napi_ok) {
    napi_delete_reference(env, work->callback);
    delete work;
    ThrowError(env, "Failed to create async work.");
    return nullptr;
  }
  if (napi_queue_async_work(env, work->work) != napi_ok) {
    napi_delete_reference(env, work->callback);
    napi_delete_async_work(env, work->work);
    delete work;
    ThrowError(env, "Failed to queue async work.");
    return nullptr;
  }
  return Undefined(env);
}

void ExecuteCpuUsage(napi_env env, void* data) {
  (void)env;
  auto* work = static_cast<CpuUsageWork*>(data);
  for (CpuSample& sample : work->samples) {
    uint64_t process_time = 0;
    uint64_t system_time = 0;
    if (ReadProcessCpuTime(sample.pid, process_time) &&
        ReadSystemCpuTime(system_time)) {
      sample.initial_process_time = process_time;
      sample.initial_system_time = system_time;
      sample.sampled = true;
    }
  }

  std::this_thread::sleep_for(std::chrono::milliseconds(1000));

  for (CpuSample& sample : work->samples) {
    if (!sample.sampled) continue;
    uint64_t process_time = 0;
    uint64_t system_time = 0;
    if (!ReadProcessCpuTime(sample.pid, process_time) ||
        !ReadSystemCpuTime(system_time)) {
      continue;
    }
    if (system_time <= sample.initial_system_time) continue;
    uint64_t process_delta = process_time > sample.initial_process_time
                                 ? process_time - sample.initial_process_time
                                 : 0;
    uint64_t system_delta = system_time - sample.initial_system_time;
    double cpu = 100.0 * static_cast<double>(process_delta) /
                 static_cast<double>(system_delta);
    if (std::isfinite(cpu)) sample.cpu = cpu;
  }
}

void CompleteCpuUsage(napi_env env, napi_status status, void* data) {
  auto* work = static_cast<CpuUsageWork*>(data);
  if (status == napi_ok) {
    napi_value callback = nullptr;
    napi_value processes = nullptr;
    if (napi_get_reference_value(env, work->callback, &callback) == napi_ok &&
        napi_get_reference_value(env, work->processes, &processes) == napi_ok &&
        callback != nullptr && processes != nullptr) {
      napi_value result = nullptr;
      napi_create_array_with_length(env, work->samples.size(), &result);
      for (size_t index = 0; index < work->samples.size(); ++index) {
        napi_value element = nullptr;
        napi_get_element(env, processes, static_cast<uint32_t>(index), &element);
        if (element == nullptr) {
          napi_get_null(env, &element);
        } else if (std::isfinite(work->samples[index].cpu)) {
          napi_value cpu = nullptr;
          napi_create_double(env, work->samples[index].cpu, &cpu);
          napi_set_named_property(env, element, "cpu", cpu);
        }
        napi_set_element(env, result, static_cast<uint32_t>(index), element);
      }
      napi_value undefined = Undefined(env);
      napi_value ignored = nullptr;
      napi_call_function(env, undefined, callback, 1, &result, &ignored);
    }
  }
  if (work->callback != nullptr) napi_delete_reference(env, work->callback);
  if (work->processes != nullptr) napi_delete_reference(env, work->processes);
  if (work->work != nullptr) napi_delete_async_work(env, work->work);
  delete work;
}

napi_value GetProcessCpuUsage(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2] = {nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2) {
    ThrowTypeError(env, "GetProcessCpuUsage expects two arguments.");
    return nullptr;
  }
  bool is_array = false;
  if (napi_is_array(env, args[0], &is_array) != napi_ok || !is_array) {
    ThrowTypeError(
        env,
        "The first argument of GetProcessCpuUsage, processList, must be an array.");
    return nullptr;
  }
  if (!HasType(env, args[1], napi_function)) {
    ThrowTypeError(
        env, "The second argument of GetProcessCpuUsage, callback, must be a function.");
    return nullptr;
  }

  auto* work = new CpuUsageWork();
  uint32_t length = 0;
  if (napi_get_array_length(env, args[0], &length) != napi_ok) {
    delete work;
    ThrowError(env, "Failed to read process list.");
    return nullptr;
  }
  work->samples.resize(length);
  for (uint32_t index = 0; index < length; ++index) {
    napi_value element = nullptr;
    if (napi_get_element(env, args[0], index, &element) != napi_ok) continue;
    if (!HasType(env, element, napi_object)) continue;
    bool has_pid = false;
    if (napi_has_named_property(env, element, "pid", &has_pid) != napi_ok ||
        !has_pid) {
      continue;
    }
    napi_value pid_value = nullptr;
    if (napi_get_named_property(env, element, "pid", &pid_value) != napi_ok ||
        !HasType(env, pid_value, napi_number)) {
      continue;
    }
    int32_t pid = 0;
    if (napi_get_value_int32(env, pid_value, &pid) == napi_ok) {
      work->samples[index].pid = pid;
    }
  }

  if (napi_create_reference(env, args[1], 1, &work->callback) != napi_ok) {
    delete work;
    ThrowError(env, "Failed to create callback reference.");
    return nullptr;
  }
  if (napi_create_reference(env, args[0], 1, &work->processes) != napi_ok) {
    napi_delete_reference(env, work->callback);
    delete work;
    ThrowError(env, "Failed to create process list reference.");
    return nullptr;
  }
  napi_value resource_name =
      MakeString(env, "windows-process-tree:cpuworker.OnOK");
  if (napi_create_async_work(env,
                             nullptr,
                             resource_name,
                             ExecuteCpuUsage,
                             CompleteCpuUsage,
                             work,
                             &work->work) != napi_ok) {
    napi_delete_reference(env, work->callback);
    napi_delete_reference(env, work->processes);
    delete work;
    ThrowError(env, "Failed to create async work.");
    return nullptr;
  }
  if (napi_queue_async_work(env, work->work) != napi_ok) {
    napi_delete_reference(env, work->callback);
    napi_delete_reference(env, work->processes);
    napi_delete_async_work(env, work->work);
    delete work;
    ThrowError(env, "Failed to queue async work.");
    return nullptr;
  }
  return Undefined(env);
}

napi_value init(napi_env env, napi_value exports) {
  napi_value function = nullptr;
  napi_create_function(
      env, "getProcessList", NAPI_AUTO_LENGTH, GetProcessList, nullptr, &function);
  napi_set_named_property(env, exports, "getProcessList", function);
  napi_create_function(
      env, "getProcessCpuUsage", NAPI_AUTO_LENGTH, GetProcessCpuUsage, nullptr, &function);
  napi_set_named_property(env, exports, "getProcessCpuUsage", function);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
