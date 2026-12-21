# @gpuix/native OpenHarmony port

The OpenHarmony AArch64 binding is built from the pinned upstream source and
Zed GPUI submodule revision. It keeps the retained tree, mutation batches,
layout, clock, and automation APIs working through GPUI's headless window
backend; it does not provide an X11, Wayland, or GPU window surface on
OpenHarmony.

On-device verification should load the signed packed artifact, initialize
`GpuixRenderer`, apply a batch, and confirm text and events on OpenHarmony
hardware.
