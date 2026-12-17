"""Local NTFS operations. Never resolve a candidate through a reparse point."""
import ctypes as c
import msvcrt
import os
from contextlib import contextmanager
from ctypes.wintypes import DWORD, HANDLE, LPCWSTR, LPVOID, BOOL

kernel = c.WinDLL('kernel32', use_last_error=True)


def api(name, result, *args):
    fn = getattr(kernel, name)
    fn.restype, fn.argtypes = result, args
    return fn


create = api('CreateFileW', HANDLE, LPCWSTR, DWORD, DWORD, LPVOID, DWORD, DWORD, HANDLE)
close = api('CloseHandle', BOOL, HANDLE)
final_path = api('GetFinalPathNameByHandleW', DWORD, HANDLE, LPVOID, DWORD, DWORD)
get_info = api('GetFileInformationByHandleEx', BOOL, HANDLE, DWORD, LPVOID, DWORD)
set_info = api('SetFileInformationByHandle', BOOL, HANDLE, DWORD, LPVOID, DWORD)


class Basic(c.Structure):
    _fields_ = [(key, c.c_longlong) for key in ('created', 'access', 'written', 'changed')] + [('attrs', DWORD)]


class FileId(c.Structure):
    _fields_ = [('volume', c.c_ulonglong), ('identifier', c.c_ubyte * 16)]


def info(handle, kind, struct):
    data = struct()
    if not get_info(handle, kind, c.byref(data), c.sizeof(data)):
        raise c.WinError(c.get_last_error())
    return data


def identity(handle):
    data = info(handle, 18, FileId)  # FileIdInfo
    if not any(data.identifier):
        raise ValueError('无法确定文件身份')
    return f'{data.volume:x}-{bytes(data.identifier).hex()}'


def basic(handle):
    return info(handle, 0, Basic)


def checked_open(path, directory=False, delete=False):
    # OPEN_EXISTING | OPEN_REPARSE_POINT | BACKUP_SEMANTICS. Deny rename
    # throughout the lifetime of the handle, and deny writers on input files.
    access = 0x80 if directory else 0x80000000 | (0x10000 if delete else 0)
    share = 3 if directory else (0 if delete else 1)
    handle = create(path, access, share, None, 3, 0x02200000, None)
    # The project guard can itself hold DELETE access to prevent legacy
    # readers. In that case the guard already denies rename and writes.
    if (handle == HANDLE(-1).value and c.get_last_error() == 32 and not directory and not delete
            and os.path.basename(path) in {'flow-edit.json', 'retouch.py'}):
        handle = create(path, access, share | 4, None, 3, 0x02200000, None)
    if handle == HANDLE(-1).value:
        error = c.WinError(c.get_last_error())
        error.filename = path
        raise error
    try:
        attrs = basic(handle).attrs
        if attrs & 0x400:
            raise ValueError(f'禁止链接或重解析点 {path}')
        if bool(attrs & 0x10) != directory:
            raise ValueError(f'文件类型错误 {path}')
        buf = c.create_unicode_buffer(len(path) + 6)
        n = final_path(handle, buf, len(buf), 0)
        if not n or n >= len(buf) or buf.value != '\\\\?\\' + path:
            raise ValueError(f'真实路径不匹配 {path}')
        return handle
    except BaseException:
        close(handle)
        raise


@contextmanager
def pin_directory(path):
    handle = checked_open(path, directory=True)
    try:
        yield handle
    finally:
        close(handle)


@contextmanager
def regular(path, delete=False):
    handle = checked_open(path, delete=delete)
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        close(handle)
        raise
    with os.fdopen(fd, 'rb', buffering=0) as stream:
        stat = os.fstat(fd)
        if stat.st_nlink != 1:
            raise ValueError(f'禁止硬链接 {path}')
        data = basic(handle)
        yield stream, dict(name=os.path.basename(path), bytes=stat.st_size, id=identity(handle),
                           created=str(data.created), modified=str(data.written), changed=str(data.changed))


def unlink_checked(stream):
    # FileDispositionInfo targets the verified, exclusively opened file itself.
    handle = msvcrt.get_osfhandle(stream.fileno())
    disposition = c.c_ubyte(1)
    if not set_info(handle, 4, c.byref(disposition), c.sizeof(disposition)):
        raise c.WinError(c.get_last_error())
