"""OpenImageDenoise (Blender's bundled 2.x) through ctypes, for the lightmaps (bake spec 6.3):
the RT filter with hdr on, no aux images (a baked normal made it worse), CPU device. Blender's
build has no RTLightmap weights ("unsupported combination of input features")."""

import ctypes

import numpy as np

LIB = "/Applications/Blender 5.2.app/Contents/Resources/lib/libOpenImageDenoise.dylib"
_o = ctypes.CDLL(LIB)
V = ctypes.c_void_p
_o.oidnNewDevice.restype = V
_o.oidnNewDevice.argtypes = [ctypes.c_int]
_o.oidnCommitDevice.argtypes = [V]
_o.oidnNewFilter.restype = V
_o.oidnNewFilter.argtypes = [V, ctypes.c_char_p]
_o.oidnSetSharedFilterImage.argtypes = [V, ctypes.c_char_p, V, ctypes.c_int, ctypes.c_size_t, ctypes.c_size_t, ctypes.c_size_t, ctypes.c_size_t, ctypes.c_size_t]
_o.oidnSetFilterBool.argtypes = [V, ctypes.c_char_p, ctypes.c_bool]
_o.oidnSetFilterInt.argtypes = [V, ctypes.c_char_p, ctypes.c_int]
_o.oidnCommitFilter.argtypes = [V]
_o.oidnExecuteFilter.argtypes = [V]
_o.oidnGetDeviceError.restype = ctypes.c_int
_o.oidnGetDeviceError.argtypes = [V, ctypes.POINTER(ctypes.c_char_p)]
_o.oidnReleaseFilter.argtypes = [V]
_o.oidnReleaseDevice.argtypes = [V]
FORMAT_FLOAT3 = 3
DEVICE_CPU = 1


def denoise(rgb, kind="RT", hdr=True):
    """rgb: float32 HxWx3; returns the denoised copy"""
    src = np.ascontiguousarray(rgb[..., :3], dtype=np.float32)
    dst = np.empty_like(src)
    h, w = src.shape[:2]
    dev = _o.oidnNewDevice(DEVICE_CPU)
    _o.oidnCommitDevice(dev)
    f = _o.oidnNewFilter(dev, kind.encode())
    _o.oidnSetSharedFilterImage(f, b"color", src.ctypes.data, FORMAT_FLOAT3, w, h, 0, 0, 0)
    _o.oidnSetSharedFilterImage(f, b"output", dst.ctypes.data, FORMAT_FLOAT3, w, h, 0, 0, 0)
    if hdr:
        _o.oidnSetFilterBool(f, b"hdr", True)
    _o.oidnCommitFilter(f)
    _o.oidnExecuteFilter(f)
    msg = ctypes.c_char_p()
    err = _o.oidnGetDeviceError(dev, ctypes.byref(msg))
    _o.oidnReleaseFilter(f)
    _o.oidnReleaseDevice(dev)
    if err:
        raise RuntimeError(f"OIDN error {err}: {msg.value}")
    return dst
