# node-gles-webgl2 OpenHarmony port

The OpenHarmony AArch64 package ships a prebuilt N-API binding linked against
bundled Mesa EGL/GLES libraries. The Mesa softpipe backend provides headless
WebGL2/OpenGL ES 3 rendering through the surfaceless EGL platform, while the
upstream desktop install path and platform ANGLE packages remain available on
other systems.

On-device verification should install the packed artifact, create a WebGL2
context, render and read back pixels through the installed package, and confirm
the context lifecycle helpers on OpenHarmony hardware.
