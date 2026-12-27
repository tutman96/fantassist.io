# Lavapipe support libraries

These compatibility libraries are included for the server-side MCP scene preview renderer on Linux runtimes that do not provide system graphics libraries. The renderer downloads the pinned vgpu Mesa lavapipe package at runtime and uses Dawn through Vulkan.

- `libdrm.so.2` — Debian `libdrm2_2.4.104-1_amd64` (MIT)
- `libudev.so.1` — Debian `libudev1_247.3-7+deb11u5_amd64` (LGPL-2.1)
- `libvulkan.so.1` — Debian `libvulkan1_1.2.162.0-1_amd64` (Apache-2.0)
- `mesa-lavapipe-25.0.7-linux-x64.tar.gz` — vgpu lavapipe release `lavapipe-v25.0.7-vgpu.1` (Mesa, MIT) used by the runtime `VK_ICD_FILENAMES` setup

On Vercel, the Preview and Production environments set:

```text
LD_LIBRARY_PATH=/var/task/vendor/lavapipe
```

The preview renderer's output tracing includes these files for `/api/mcp`.
