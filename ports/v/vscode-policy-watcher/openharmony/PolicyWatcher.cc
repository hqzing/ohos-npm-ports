/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#include "../PolicyWatcher.hh"
#include "PolicyFile.hh"

#include <chrono>
#include <utility>

namespace {

using vscode_policy_watcher::FilePolicyValue;
using vscode_policy_watcher::PolicyFileStore;

template <typename T>
class FilePolicy : public Policy
{
public:
  FilePolicy(const std::string &name, std::shared_ptr<PolicyFileStore> store)
      : Policy(name),
        store_(std::move(store))
  {
  }

  PolicyRefreshResult refresh() override
  {
    auto next = read();
    if (!next.has_value())
    {
      if (!value_.has_value())
      {
        return PolicyRefreshResult::NotSet;
      }
      value_.reset();
      return PolicyRefreshResult::Removed;
    }
    if (value_ != next)
    {
      value_ = std::move(next);
      return PolicyRefreshResult::Updated;
    }
    return PolicyRefreshResult::Unchanged;
  }

  Napi::Value getValue(Napi::Env env) const override
  {
    if (!value_.has_value())
    {
      return env.Undefined();
    }
    return getJSValue(env, *value_);
  }

protected:
  std::shared_ptr<PolicyFileStore> store_;
  std::optional<T> value_;

  virtual std::optional<T> read() const = 0;
  virtual Napi::Value getJSValue(Napi::Env env, const T &value) const = 0;
};

class StringPolicy : public FilePolicy<std::string>
{
public:
  StringPolicy(const std::string &name, std::shared_ptr<PolicyFileStore> store)
      : FilePolicy(name, std::move(store))
  {
  }

protected:
  std::optional<std::string> read() const override
  {
    auto value = store_->Find(name);
    if (!value.has_value() || !std::holds_alternative<std::string>(*value))
    {
      return std::nullopt;
    }
    return std::get<std::string>(*value);
  }

  Napi::Value getJSValue(Napi::Env env, const std::string &value) const override
  {
    return Napi::String::New(env, value);
  }
};

class NumberPolicy : public FilePolicy<double>
{
public:
  NumberPolicy(const std::string &name, std::shared_ptr<PolicyFileStore> store)
      : FilePolicy(name, std::move(store))
  {
  }

protected:
  std::optional<double> read() const override
  {
    auto value = store_->Find(name);
    if (!value.has_value() || !std::holds_alternative<double>(*value))
    {
      return std::nullopt;
    }
    return std::get<double>(*value);
  }

  Napi::Value getJSValue(Napi::Env env, const double &value) const override
  {
    return Napi::Number::New(env, value);
  }
};

class BooleanPolicy : public FilePolicy<bool>
{
public:
  BooleanPolicy(const std::string &name, std::shared_ptr<PolicyFileStore> store)
      : FilePolicy(name, std::move(store))
  {
  }

protected:
  std::optional<bool> read() const override
  {
    auto value = store_->Find(name);
    if (!value.has_value() || !std::holds_alternative<bool>(*value))
    {
      return std::nullopt;
    }
    return std::get<bool>(*value);
  }

  Napi::Value getJSValue(Napi::Env env, const bool &value) const override
  {
    return Napi::Boolean::New(env, value);
  }
};

class UnionPolicy : public Policy
{
public:
  UnionPolicy(const std::string &name, std::shared_ptr<PolicyFileStore> store, const std::vector<std::string> &types)
      : Policy(name),
        store_(std::move(store))
  {
    for (const auto &type : types)
    {
      acceptsBoolean_ = acceptsBoolean_ || type == "boolean";
      acceptsNumber_ = acceptsNumber_ || type == "number";
      acceptsString_ = acceptsString_ || type == "string";
    }
  }

  PolicyRefreshResult refresh() override
  {
    auto next = read();
    if (value_ == next)
    {
      return value_.has_value() ? PolicyRefreshResult::Unchanged : PolicyRefreshResult::NotSet;
    }
    const bool removed = value_.has_value() && !next.has_value();
    value_ = std::move(next);
    return removed ? PolicyRefreshResult::Removed : PolicyRefreshResult::Updated;
  }

  Napi::Value getValue(Napi::Env env) const override
  {
    if (!value_.has_value())
    {
      return env.Undefined();
    }
    if (std::holds_alternative<bool>(*value_))
    {
      return Napi::Boolean::New(env, std::get<bool>(*value_));
    }
    if (std::holds_alternative<double>(*value_))
    {
      return Napi::Number::New(env, std::get<double>(*value_));
    }
    return Napi::String::New(env, std::get<std::string>(*value_));
  }

private:
  std::optional<FilePolicyValue> read() const
  {
    auto value = store_->Find(name);
    if (!value.has_value())
    {
      return std::nullopt;
    }
    if (std::holds_alternative<bool>(*value) && acceptsBoolean_)
    {
      return *value;
    }
    if (std::holds_alternative<double>(*value) && acceptsNumber_)
    {
      return *value;
    }
    if (std::holds_alternative<std::string>(*value) && acceptsString_)
    {
      return *value;
    }
    return std::nullopt;
  }

  std::shared_ptr<PolicyFileStore> store_;
  std::optional<FilePolicyValue> value_;
  bool acceptsBoolean_ = false;
  bool acceptsNumber_ = false;
  bool acceptsString_ = false;
};

} // namespace

PolicyWatcher::PolicyWatcher(const std::string &productName, const Napi::Function &okCallback, const std::string &registryPath)
    : env(okCallback.Env()),
      productName(productName),
      registryPath(registryPath),
      callbackRef(Napi::Persistent(okCallback)),
      policyStore(std::make_shared<PolicyFileStore>(registryPath))
{
}

PolicyWatcher::~PolicyWatcher()
{
  napi_remove_env_cleanup_hook(env, OnEnvCleanup, this);
  Dispose();
  if (workerThread.joinable())
  {
    workerThread.join();
  }
}

void PolicyWatcher::AddStringPolicy(const std::string &name)
{
  policies.push_back(std::make_unique<StringPolicy>(name, policyStore));
}

void PolicyWatcher::AddNumberPolicy(const std::string &name)
{
  policies.push_back(std::make_unique<NumberPolicy>(name, policyStore));
}

void PolicyWatcher::AddBooleanPolicy(const std::string &name)
{
  policies.push_back(std::make_unique<BooleanPolicy>(name, policyStore));
}

void PolicyWatcher::AddUnionPolicy(const std::string &name, const std::vector<std::string> &types)
{
  policies.push_back(std::make_unique<UnionPolicy>(name, policyStore, types));
}

bool PolicyWatcher::Start(Napi::Env env)
{
  updatedPolicies.reserve(policies.size());
  tsfn = TSFN::New(
      env,
      callbackRef.Value(),
      "PolicyWatcher",
      0,
      1,
      this,
      [](Napi::Env, void *, PolicyWatcher *watcher) {
        delete watcher;
      },
      static_cast<void *>(nullptr));
  callbackRef.Reset();

  workerThread = std::thread(&PolicyWatcher::Execute, this);
  napi_add_env_cleanup_hook(env, OnEnvCleanup, this);
  return true;
}

void PolicyWatcher::OnEnvCleanup(void *arg)
{
  auto *watcher = static_cast<PolicyWatcher *>(arg);
  watcher->Dispose();
  if (watcher->workerThread.joinable())
  {
    watcher->workerThread.join();
  }
}

void PolicyWatcher::Execute()
{
  RefreshPolicies(true);

  while (!disposed.load(std::memory_order_acquire))
  {
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    if (disposed.load(std::memory_order_acquire))
    {
      break;
    }
    RefreshPolicies(false);
  }

  tsfn.Release();
}

void PolicyWatcher::RefreshPolicies(bool first)
{
  if (disposed.load(std::memory_order_acquire))
  {
    return;
  }

  bool shouldNotify = false;
  {
    std::scoped_lock lock(mutex);
    if (policyStore)
    {
      policyStore->Reload();
    }
    updatedPolicies.clear();
    bool update = false;
    for (const auto &policy : policies)
    {
      switch (policy->refresh())
      {
      case PolicyRefreshResult::Updated:
      case PolicyRefreshResult::Removed:
        updatedPolicies.push_back(policy.get());
        update = true;
        break;
      case PolicyRefreshResult::Unchanged:
        updatedPolicies.push_back(policy.get());
        break;
      case PolicyRefreshResult::NotSet:
        break;
      }
    }
    shouldNotify = first || update;
  }

  if (shouldNotify)
  {
    tsfn.NonBlockingCall();
  }
}

void PolicyWatcher::CallJS(Napi::Env env, Napi::Function callback, PolicyWatcher *context, void * /*data*/)
{
  if (env == nullptr || callback == nullptr || context->disposed.load(std::memory_order_acquire))
  {
    return;
  }

  Napi::HandleScope scope(env);
  auto result = Napi::Object::New(env);

  {
    std::scoped_lock lock(context->mutex);
    for (const auto *policy : context->updatedPolicies)
    {
      result.Set(policy->name, policy->getValue(env));
    }
  }

  callback.Call({result});
}

void PolicyWatcher::Dispose()
{
  disposed.store(true, std::memory_order_release);
}
