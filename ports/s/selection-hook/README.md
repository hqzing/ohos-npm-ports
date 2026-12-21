# selection-hook OpenHarmony port

Upstream `selection-hook` monitors text selections through X11/Wayland on
Linux and ships prebuilt addons only for Windows, macOS, and Linux. This port
keeps the upstream JavaScript API, TypeScript declarations, and desktop
prebuilds, and adds a source-built OpenHarmony arm64 N-API addon at
`prebuilds/openharmony-arm64/selection-hook.node`.

## OpenHarmony backend

- Selection and clipboard text use the OpenHarmony Pasteboard NDK
  (`OH_Pasteboard_*` and UDMF `OH_UdsPlainText_*`), loaded dynamically from
  `libpasteboard.z.so`/`libpasteboard.so` and `libudmf.z.so`/`libudmf.so`.
  Clipboard changes are reported as `text-selection` events with
  `SelectionMethod.CLIPBOARD` and `PositionLevel.NONE`; coordinates are
  `SelectionHook.INVALID_COORDINATE`.
- If the Pasteboard libraries are not available in the current host, such as
  in a container without the OpenHarmony service stack, the addon uses a local
  file-backed clipboard store. Set `SELECTION_HOOK_CLIPBOARD_FILE` to choose
  its path; otherwise it uses `$XDG_RUNTIME_DIR/selection-hook-clipboard` or
  `/tmp/selection-hook-clipboard-<uid>`. This fallback is shared across
  processes and is also used to verify events under test.
- Mouse and keyboard events use the OpenHarmony multimodal input monitors
  (`OH_Input_AddKeyEventMonitor`, `OH_Input_AddMouseEventMonitor`, and
  `OH_Input_AddAxisEventMonitorForAll`). These require the
  `ohos.permission.INPUT_MONITORING` permission; when the library or permission
  is unavailable, selection monitoring through the Pasteboard still starts and
  runs. OpenHarmony key codes are translated to Linux `KEY_*` values and the
  upstream keyboard conversion utility produces the MDN `uniKey` names.
- The loader accepts `process.platform === "openharmony"` and
  `linuxGetEnvInfo()` reports OpenHarmony environment information with unknown
  display protocol/compositor, input access, and root status.

## Limitations and on-device verification

OpenHarmony does not expose the X11 PRIMARY selection or global accessibility
text retrieval used by the desktop backends, so selection content comes from
the Pasteboard and `programName` is only available when the Pasteboard data
source provides it. Global input events require the input monitoring
permission. Verify real selection flows, Pasteboard data source filtering, and
input monitoring on an OpenHarmony device with that permission granted.
