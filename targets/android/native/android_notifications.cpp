// Android drivers for LocalNotifications and NotificationRelay
// (core/packages/host/include/host/{local_notifications,notification_relay}.h).
// Both forward to static Java methods (GeaNativeLocalNotifications,
// GeaNativeRelay); strings cross as UTF-8 byte arrays. The relay itself runs
// in Java services so it keeps working with the activity closed.

#include "android_services.h"
#include "host/local_notifications.h"
#include "host/notification_relay.h"

#include <android/log.h>

namespace {
jclass relayClass;
jclass localClass;

struct RelayMethods {
  jmethodID supported, listenerEnabled, openListenerSettings, pair, paired, deviceName, forget, link, enabled,
      setEnabled, mutedApps, setMutedApps, forwardedCount, lastForwarded, appCount, appIdAt, appNameAt, sendTest;
} relay;

struct LocalMethods {
  jmethodID permission, requestPermission, post, cancelAll;
} local;

bool clearException(JNIEnv *env) {
  if (!env->ExceptionCheck()) return false;
  env->ExceptionDescribe();
  env->ExceptionClear();
  return true;
}

std::string bytesResult(JNIEnv *env, jobject result) {
  if (clearException(env) || !result) return {};
  auto bytes = static_cast<jbyteArray>(result);
  std::string text = gea::android::fromUtf8Bytes(env, bytes);
  env->DeleteLocalRef(bytes);
  return text;
}

template <typename Fn>
auto withEnv(jclass cls, jmethodID method, Fn fn, decltype(fn(static_cast<JNIEnv *>(nullptr))) fallback) {
  gea::android::JniEnv jni;
  auto *env = jni.get();
  if (!env || !cls || !method) return fallback;
  auto value = fn(env);
  return clearException(env) ? fallback : value;
}

void callVoid(jclass cls, jmethodID method) {
  gea::android::JniEnv jni;
  auto *env = jni.get();
  if (!env || !cls || !method) return;
  env->CallStaticVoidMethod(cls, method);
  clearException(env);
}

bool callBool(jclass cls, jmethodID method) {
  return withEnv(cls, method, [&](JNIEnv *env) { return env->CallStaticBooleanMethod(cls, method) == JNI_TRUE; }, false);
}

std::string callString(jclass cls, jmethodID method) {
  gea::android::JniEnv jni;
  auto *env = jni.get();
  if (!env || !cls || !method) return {};
  return bytesResult(env, env->CallStaticObjectMethod(cls, method));
}

class AndroidNotificationRelayDriver final : public gea::host::NotificationRelayDriver {
public:
  bool supported() override { return callBool(relayClass, relay.supported); }
  bool listenerEnabled() override { return callBool(relayClass, relay.listenerEnabled); }
  void openListenerSettings() override { callVoid(relayClass, relay.openListenerSettings); }
  void pair() override { callVoid(relayClass, relay.pair); }
  bool paired() override { return callBool(relayClass, relay.paired); }
  std::string deviceName() override { return callString(relayClass, relay.deviceName); }
  void forget() override { callVoid(relayClass, relay.forget); }
  std::string link() override {
    int state = withEnv(relayClass, relay.link, [&](JNIEnv *env) { return static_cast<int>(env->CallStaticIntMethod(relayClass, relay.link)); }, 0);
    return state == 2 ? "connected" : state == 1 ? "connecting" : "off";
  }
  bool enabled() override { return callBool(relayClass, relay.enabled); }
  void setEnabled(bool value) override {
    gea::android::JniEnv jni;
    if (auto *env = jni.get(); env && relayClass && relay.setEnabled) {
      env->CallStaticVoidMethod(relayClass, relay.setEnabled, value ? JNI_TRUE : JNI_FALSE);
      clearException(env);
    }
  }
  std::string mutedApps() override { return callString(relayClass, relay.mutedApps); }
  void setMutedApps(const std::string &packagesCsv) override {
    gea::android::JniEnv jni;
    auto *env = jni.get();
    if (!env || !relayClass || !relay.setMutedApps) return;
    auto bytes = gea::android::utf8Bytes(env, packagesCsv);
    env->CallStaticVoidMethod(relayClass, relay.setMutedApps, bytes);
    clearException(env);
    env->DeleteLocalRef(bytes);
  }
  double forwardedCount() override {
    return withEnv(relayClass, relay.forwardedCount, [&](JNIEnv *env) { return static_cast<double>(env->CallStaticDoubleMethod(relayClass, relay.forwardedCount)); }, 0.0);
  }
  std::string lastForwarded() override { return callString(relayClass, relay.lastForwarded); }
  double appCount() override {
    return withEnv(relayClass, relay.appCount, [&](JNIEnv *env) { return static_cast<double>(env->CallStaticIntMethod(relayClass, relay.appCount)); }, 0.0);
  }
  std::string appIdAt(int index) override { return indexed(relay.appIdAt, index); }
  std::string appNameAt(int index) override { return indexed(relay.appNameAt, index); }
  void sendTest() override { callVoid(relayClass, relay.sendTest); }

private:
  static std::string indexed(jmethodID method, int index) {
    gea::android::JniEnv jni;
    auto *env = jni.get();
    if (!env || !relayClass || !method) return {};
    return bytesResult(env, env->CallStaticObjectMethod(relayClass, method, static_cast<jint>(index)));
  }
};

class AndroidLocalNotificationsDriver final : public gea::host::LocalNotificationsDriver {
public:
  std::string permission() override {
    std::string state = callString(localClass, local.permission);
    return state.empty() ? "unsupported" : state;
  }
  void requestPermission() override { callVoid(localClass, local.requestPermission); }
  double post(const std::string &title, const std::string &body, double delaySeconds) override {
    gea::android::JniEnv jni;
    auto *env = jni.get();
    if (!env || !localClass || !local.post) return 0;
    auto jTitle = gea::android::utf8Bytes(env, title);
    auto jBody = gea::android::utf8Bytes(env, body);
    double id = env->CallStaticDoubleMethod(localClass, local.post, jTitle, jBody, static_cast<jdouble>(delaySeconds));
    if (clearException(env)) id = 0;
    env->DeleteLocalRef(jBody);
    env->DeleteLocalRef(jTitle);
    return id;
  }
  void cancelAll() override { callVoid(localClass, local.cancelAll); }
};

AndroidNotificationRelayDriver relayDriver;
AndroidLocalNotificationsDriver localDriver;

jclass globalClass(JNIEnv *env, const char *name) {
  auto local = gea::android::findAppClass(env, name);
  if (clearException(env) || !local) return nullptr;
  auto global = static_cast<jclass>(env->NewGlobalRef(local));
  env->DeleteLocalRef(local);
  return global;
}

jmethodID method(JNIEnv *env, jclass cls, const char *name, const char *signature) {
  if (!cls) return nullptr;
  auto id = env->GetStaticMethodID(cls, name, signature);
  if (clearException(env)) {
    __android_log_print(ANDROID_LOG_ERROR, "gea", "missing Java method %s%s", name, signature);
    return nullptr;
  }
  return id;
}
}  // namespace

// Called once from gea_android_init_services on a Java thread (FindClass
// needs the app class loader), before the app starts.
void gea_android_init_notifications(JNIEnv *env) {
  relayClass = globalClass(env, "GeaNativeRelay");
  relay.supported = method(env, relayClass, "supported", "()Z");
  relay.listenerEnabled = method(env, relayClass, "listenerEnabled", "()Z");
  relay.openListenerSettings = method(env, relayClass, "openListenerSettings", "()V");
  relay.pair = method(env, relayClass, "pair", "()V");
  relay.paired = method(env, relayClass, "paired", "()Z");
  relay.deviceName = method(env, relayClass, "deviceName", "()[B");
  relay.forget = method(env, relayClass, "forget", "()V");
  relay.link = method(env, relayClass, "link", "()I");
  relay.enabled = method(env, relayClass, "enabled", "()Z");
  relay.setEnabled = method(env, relayClass, "setEnabled", "(Z)V");
  relay.mutedApps = method(env, relayClass, "mutedApps", "()[B");
  relay.setMutedApps = method(env, relayClass, "setMutedApps", "([B)V");
  relay.forwardedCount = method(env, relayClass, "forwardedCount", "()D");
  relay.lastForwarded = method(env, relayClass, "lastForwarded", "()[B");
  relay.appCount = method(env, relayClass, "appCount", "()I");
  relay.appIdAt = method(env, relayClass, "appIdAt", "(I)[B");
  relay.appNameAt = method(env, relayClass, "appNameAt", "(I)[B");
  relay.sendTest = method(env, relayClass, "sendTest", "()V");

  localClass = globalClass(env, "GeaNativeLocalNotifications");
  local.permission = method(env, localClass, "permission", "()[B");
  local.requestPermission = method(env, localClass, "requestPermission", "()V");
  local.post = method(env, localClass, "post", "([B[BD)D");
  local.cancelAll = method(env, localClass, "cancelAll", "()V");

  if (relayClass) gea::host::setNotificationRelayDriver(&relayDriver);
  if (localClass) gea::host::setLocalNotificationsDriver(&localDriver);
}
