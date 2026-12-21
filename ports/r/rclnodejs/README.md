# rclnodejs OpenHarmony port

This port builds the rclnodejs 2.3.2 N-API addon from source for OpenHarmony
arm64 against ROS 2 Humble headers and ships it at `build/Release/rclnodejs.node`,
the path used by the upstream loader.

The published package depends on the pinned `@ohos-ports/rclnodejs-ros2-runtime`
OpenHarmony arm64 bundle for the ROS 2 Humble shared libraries, rosidl
typesupport, CycloneDDS, and built-in message interfaces. The addon embeds
`$ORIGIN`-relative runpaths for both top-level and nested npm dependency layouts
and preloads the bundled message typesupport libraries as `DT_NEEDED` entries so
musl `dlopen()` can resolve them by short name.

The manifest removes install-time compilation scripts, publishes pre-generated
Humble message bindings and TypeScript declarations for the bundled interface
packages, and defaults `ROS_DISTRO` to `humble` and `RMW_IMPLEMENTATION` to
`rmw_cyclonedds_cpp` on OpenHarmony when they are not set by the caller.

Consumer tests on OpenHarmony cover package layout, native addon loading, CJS and
ESM entry points, default runtime selection, timers, topics, services,
parameters, actions with feedback, and lifecycle node state. Loading signed
artifacts on commercial HarmonyOS devices still requires separate on-device
verification.
