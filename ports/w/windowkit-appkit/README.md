# windowkit-appkit OpenHarmony port

Upstream `@windowkit/appkit` is a macOS-only Objective-C++ addon linked against
AppKit, Core Animation, CoreText, IOSurface and EventKit. This port preserves the
macOS loader and bundled prebuild path, and adds an OpenHarmony loader branch that
loads a portable JavaScript backend implementing the same `native` verb surface and
wrapper API.

On OpenHarmony the backend provides a retained layer tree, windows, hit testing,
transactions and explicit/implicit animation sampling, software surfaces and
canvas-style drawing verbs, gradients, shapes, text measurement/rasterization,
native-control bezels, PNG snapshots, pasteboard, menus, permissions,
notifications, calendars and accessibility display state. Text and control drawing
use a deterministic built-in bitmap rasterizer rather than system fonts or AppKit
bezel assets. Hardware-only Apple services (AVFoundation capture/player, VideoToolbox,
ScreenCaptureKit, CoreAudio system capture and the screen colour eyedropper) return
explicit errors instead of pretending to succeed; `filterGraphPrimitives()` is empty
because there is no Metal device.

On-device verification should load the installed package on HarmonyOS, confirm the
OpenHarmony backend is selected without loading any `.node` addon, exercise window,
layer, surface, text, control, notification and calendar paths in a real application
ability context, and separately validate code signing and sandbox behavior.
