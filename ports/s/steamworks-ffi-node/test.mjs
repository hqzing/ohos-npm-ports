import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'steamworks-ffi-node';
const portPackage = '@ohos-npm-ports/steamworks-ffi-node';
const koffiAlias = '@koromix/koffi-openharmony-arm64';
const mockSteamworksSource = String.raw`
#include <stdint.h>
#include <stdbool.h>
#include <string.h>

typedef struct { int tag; } MockInterface;

static MockInterface user_stats_iface = { 1 };
static MockInterface user_iface = { 2 };
static MockInterface utils_iface = { 3 };
static MockInterface apps_iface = { 4 };
static MockInterface friends_iface = { 5 };
static MockInterface remote_storage_iface = { 6 };
static MockInterface ugc_iface = { 7 };
static MockInterface matchmaking_iface = { 8 };
static MockInterface input_iface = { 9 };
static MockInterface screenshots_iface = { 10 };
static MockInterface networking_sockets_iface = { 11 };
static MockInterface networking_utils_iface = { 12 };
static int run_callbacks_count = 0;
static int stat_int_value = 0;
static int achievement_set = 0;

bool SteamAPI_InitSafe(void) { return true; }
void SteamAPI_Shutdown(void) {}
void SteamAPI_RunCallbacks(void) { run_callbacks_count++; }
bool SteamAPI_IsSteamRunning(void) { return true; }
bool SteamAPI_RestartAppIfNecessary(uint32_t app_id) { (void)app_id; return false; }
void SteamAPI_RegisterCallback(void *callback, int id) { (void)callback; (void)id; }
void SteamAPI_UnregisterCallback(void *callback) { (void)callback; }

void *SteamAPI_SteamUserStats_v012(void) { return &user_stats_iface; }
void *SteamAPI_SteamUser_v023(void) { return &user_iface; }
void *SteamAPI_SteamUtils_v010(void) { return &utils_iface; }
void *SteamAPI_SteamApps_v008(void) { return &apps_iface; }
void *SteamAPI_SteamFriends_v017(void) { return &friends_iface; }
void *SteamAPI_SteamRemoteStorage_v016(void) { return &remote_storage_iface; }
void *SteamAPI_SteamUGC_v020(void) { return &ugc_iface; }
void *SteamAPI_SteamMatchmaking_v009(void) { return &matchmaking_iface; }
void *SteamAPI_SteamInput_v006(void) { return &input_iface; }
void *SteamAPI_SteamScreenshots_v003(void) { return &screenshots_iface; }
void *SteamAPI_SteamNetworkingSockets_SteamAPI_v012(void) { return &networking_sockets_iface; }
void *SteamAPI_SteamNetworkingUtils_SteamAPI_v004(void) { return &networking_utils_iface; }

uint64_t SteamAPI_ISteamUser_GetSteamID(void *self) { (void)self; return 76561198000000001ULL; }
uint64_t SteamAPI_ISteamUserStats_RequestUserStats(void *self, uint64_t steam_id) { (void)self; (void)steam_id; return 1; }
bool SteamAPI_ISteamUserStats_RequestCurrentStats(void *self) { (void)self; return true; }
uint32_t SteamAPI_ISteamUserStats_GetNumAchievements(void *self) { (void)self; return 1; }
const char *SteamAPI_ISteamUserStats_GetAchievementName(void *self, uint32_t index) { (void)self; return index == 0 ? "ACH_PORT_TEST" : ""; }
const char *SteamAPI_ISteamUserStats_GetAchievementDisplayAttribute(void *self, const char *name, const char *key) {
    (void)self;
    (void)name;
    if (strcmp(key, "name") == 0) return "OpenHarmony Port";
    if (strcmp(key, "desc") == 0) return "Steamworks FFI works on OpenHarmony";
    return "";
}
bool SteamAPI_ISteamUserStats_GetAchievement(void *self, const char *name, bool *unlocked) {
    (void)self;
    (void)name;
    *unlocked = achievement_set != 0;
    return true;
}
bool SteamAPI_ISteamUserStats_GetAchievementAndUnlockTime(void *self, const char *name, bool *unlocked, uint32_t *unlock_time) {
    (void)self;
    (void)name;
    *unlocked = achievement_set != 0;
    *unlock_time = achievement_set ? 1700000000U : 0U;
    return true;
}
bool SteamAPI_ISteamUserStats_SetAchievement(void *self, const char *name) { (void)self; (void)name; achievement_set = 1; return true; }
bool SteamAPI_ISteamUserStats_ClearAchievement(void *self, const char *name) { (void)self; (void)name; achievement_set = 0; return true; }
bool SteamAPI_ISteamUserStats_StoreStats(void *self) { (void)self; return true; }
bool SteamAPI_ISteamUserStats_GetStatInt32(void *self, const char *name, int32_t *value) { (void)self; (void)name; *value = stat_int_value; return true; }
bool SteamAPI_ISteamUserStats_SetStatInt32(void *self, const char *name, int32_t value) { (void)self; (void)name; stat_int_value = value; return true; }

bool SteamAPI_ISteamApps_BIsSubscribed(void *self) { (void)self; return true; }
const char *SteamAPI_ISteamApps_GetCurrentGameLanguage(void *self) { (void)self; return "english"; }
const char *SteamAPI_ISteamApps_GetAvailableGameLanguages(void *self) { (void)self; return "english,schinese"; }

const char *SteamAPI_ISteamFriends_GetPersonaName(void *self) { (void)self; return "OpenHarmony Tester"; }
int SteamAPI_ISteamFriends_GetPersonaState(void *self) { (void)self; return 1; }

uint32_t SteamAPI_ISteamUtils_GetAppID(void *self) { (void)self; return 480; }
const char *SteamAPI_ISteamUtils_GetIPCountry(void *self) { (void)self; return "CN"; }
uint8_t SteamAPI_ISteamUtils_GetCurrentBatteryPower(void *self) { (void)self; return 100; }

bool SteamAPI_ISteamInput_Init(void *self, bool explicit_run_frame) { (void)self; (void)explicit_run_frame; return true; }
bool SteamAPI_ISteamInput_Shutdown(void *self) { (void)self; return true; }
`;

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit ELF`);
  assert.equal(header[5], 1, `${file} is not little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64`);
}

function compileMockSteamworks(run, root) {
  const source = join(root, 'mock-steamworks.c');
  const libraryDir = join(root, 'sdk', 'redistributable_bin', 'openharmonyarm64');
  const library = join(libraryDir, 'libsteam_api.so');
  mkdirSync(libraryDir, { recursive: true });
  writeFileSync(source, mockSteamworksSource);
  run('clang', ['-shared', '-fPIC', '-O2', '-o', library, source], { capture: true, timeout: 120000 });
  assert.deepEqual([...readFileSync(library).subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'mock SDK must be ELF');
  return { sdkRoot: join(root, 'sdk'), library };
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision, run }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');

  const sdkModule = requirePackage(upstream);
  const { SteamworksSDK, SteamLogger, SteamAchievementManager, SteamStatsManager, SteamFriendsManager } = sdkModule;
  assert.equal(typeof SteamworksSDK, 'function');
  assert.equal(typeof sdkModule.default, 'function');
  assert.equal(typeof SteamLogger, 'function');
  assert.equal(typeof SteamAchievementManager, 'function');
  assert.equal(typeof SteamStatsManager, 'function');
  assert.equal(typeof SteamFriendsManager, 'function');
  const loaderModule = requirePackage(`${upstream}/dist/internal/SteamLibraryLoader.js`);
  assert.equal(typeof loaderModule.SteamLibraryLoader, 'function');
  assert.equal(typeof loaderModule.findNewestVersionedSymbol, 'function');

  const steam = SteamworksSDK.getInstance();
  assert.equal(SteamworksSDK.getInstance(), steam);
  assert.deepEqual(steam.getStatus(), { initialized: false, appId: 0, steamId: '0' });
  assert.equal(steam.isSteamRunning(), false);

  const logs = [];
  const capture = (...args) => logs.push(args.map(String).join(' '));
  steam.setLogger({ debug: capture, info: capture, warn: capture, error: capture });
  const missingSdkResult = steam.init({ appId: 480 });
  steam.setLogger(null);
  assert.equal(missingSdkResult, false, 'init must fail when the Steamworks SDK is missing');
  assert.equal(steam.getStatus().initialized, false);
  assert.ok(
    logs.some((line) => line.includes('Steamworks SDK library not found')) || logs.some((line) => line.includes('Failed to initialize Steam API')),
    'missing SDK must be reported through the Steam logger',
  );

  const result = {
    packageLoaded: true,
    managerExports: true,
    singleton: true,
    missingSdkRejected: true,
    initialStatusOffline: true,
    openharmonyFfi: false,
  };

  if (process.platform === 'openharmony') {
    assert.equal(pkg.os, undefined, 'main package must stay installable on all supported platforms');
    assert.equal(
      pkg.optionalDependencies[koffiAlias],
      `npm:@ohos-npm-ports/steamworks-ffi-node-openharmony-arm64@${version}-${revision}`,
      'OpenHarmony koffi alias must point at the slot package',
    );
    const packageRequire = createRequire(manifestPath);
    const aliasEntry = packageRequire.resolve(`${koffiAlias}/index.js`);
    const aliasDir = dirname(aliasEntry);
    assert.equal(readFileSync(aliasEntry, 'utf8'), "'use strict';\n\nmodule.exports = require('./koffi.node');\n");
    const koffiNative = join(aliasDir, 'koffi.node');
    assert.ok(existsSync(koffiNative), 'OpenHarmony koffi native addon must be installed');
    assertAarch64Elf(koffiNative);

    const temporary = mkdtempSync(join(tmpdir(), 'steamworks-ffi-port-'));
    try {
      const { sdkRoot, library } = compileMockSteamworks(run, temporary);
      assert.ok(existsSync(library), 'mock Steamworks library must exist');
      steam.setSdkPath(sdkRoot);
      assert.equal(steam.init({ appId: 480 }), true, 'init must load the OpenHarmony SDK redistributable');

      const status = steam.getStatus();
      assert.equal(status.initialized, true);
      assert.equal(status.appId, 480);
      assert.equal(String(status.steamId), '76561198000000001');
      assert.equal(steam.isSteamRunning(), true);
      assert.equal(steam.getCurrentGameLanguage(), 'english');
      assert.equal(steam.apps.isSubscribed(), true);
      assert.equal(steam.apps.getCurrentGameLanguage(), 'english');
      assert.equal(steam.apps.getAvailableGameLanguages(), 'english,schinese');
      assert.equal(steam.utils.getAppID(), 480);
      assert.equal(steam.utils.getIPCountry(), 'CN');
      assert.equal(steam.utils.getCurrentBatteryPower(), 100);
      assert.equal(steam.friends.getPersonaName(), 'OpenHarmony Tester');
      assert.equal(steam.friends.getPersonaState(), 1);

      const initialAchievements = await steam.achievements.getAllAchievements();
      assert.equal(initialAchievements.length, 1);
      assert.equal(initialAchievements[0].apiName, 'ACH_PORT_TEST');
      assert.equal(initialAchievements[0].displayName, 'OpenHarmony Port');
      assert.equal(initialAchievements[0].description, 'Steamworks FFI works on OpenHarmony');
      assert.equal(initialAchievements[0].unlocked, false);

      assert.equal(await steam.achievements.unlockAchievement('ACH_PORT_TEST'), true);
      const unlockedAchievements = await steam.achievements.getAllAchievements();
      assert.equal(unlockedAchievements[0].unlocked, true);
      assert.equal(unlockedAchievements[0].unlockTime, 1700000000);

      assert.equal(await steam.stats.setStatInt('total_kills', 7), true);
      assert.deepEqual(await steam.stats.getStatInt('total_kills'), { name: 'total_kills', type: 'int', value: 7 });
      assert.equal(await steam.achievements.clearAchievement('ACH_PORT_TEST'), true);
      assert.equal(steam.restartAppIfNecessary(480), false);
      steam.runCallbacks();

      const loadedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        loadedObjects.some((file) => file.endsWith('/@koromix/koffi-openharmony-arm64/koffi.node')),
        `koffi alias addon was not loaded: ${loadedObjects.join(', ')}`,
      );
      assert.ok(
        loadedObjects.some((file) => file.endsWith('/redistributable_bin/openharmonyarm64/libsteam_api.so')),
        `OpenHarmony mock SDK was not loaded: ${loadedObjects.join(', ')}`,
      );

      steam.shutdown();
      assert.equal(steam.getStatus().initialized, false, 'shutdown must clear initialization state');

      result.openharmonyFfi = true;
      result.steamId = String(status.steamId);
      result.personaName = 'OpenHarmony Tester';
      result.achievementCount = unlockedAchievements.length;
      result.achievementUnlocked = unlockedAchievements[0].unlocked;
      result.statValue = 7;
      result.shutdownClean = true;
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }

  return { result, assets: [] };
}
