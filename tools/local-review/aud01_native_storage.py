"""Inactive AUD01 Win32 checked-handle store. Import performs no native/file IO.

The caller must supply a live, target-bound execution gate. No CLI/default gate,
environment switch, deletion, ACL change or path discovery is provided.
"""

import ctypes as c
from ctypes import wintypes as w
import ntpath
import re
import uuid

WORKSPACE = r"D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation"
RUN = re.compile(r"\d{17}_[a-f0-9]{6}\Z")
UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
KEY = re.compile(rf"{UUID}/(?:inventory-reconciliation/{UUID}/{UUID}-[a-f0-9]{{64}}|inventory-reconciliation-runs/{UUID}/[a-f0-9]{{64}})\.csv\Z")
MAX_BYTES = 1048576


class StorageFailure(Exception):
    def __init__(self, stage, code=0):
        self.stage, self.code = stage, int(code)
        super().__init__(stage)  # no raw native error/path/data in diagnostics


class FileInformation(c.Structure):
    _fields_ = [(name, w.DWORD) for name in (
        "attributes", "created_low", "created_high", "access_low", "access_high",
        "write_low", "write_high", "volume", "size_high", "size_low", "links",
        "index_high", "index_low")]


class RenameInformation(c.Structure):
    _fields_ = [("replace", w.BOOLEAN), ("root", w.HANDLE),
                ("length", w.DWORD), ("name", w.WCHAR * 1)]


class Win32Files:
    """Concrete Kernel32 operations; constructed only after the supplied gate."""
    def __init__(self, gate):
        if not callable(gate):
            raise StorageFailure("EXECUTION_DISABLED")
        gate()
        if c.sizeof(c.c_void_p) != 8 or c.sizeof(FileInformation) != 52:
            raise StorageFailure("WIN64_LAYOUT_REQUIRED")
        self.gate = gate
        self.k = c.WinDLL("kernel32", use_last_error=True)
        specs = {
            "CreateFileW": ([w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE], w.HANDLE),
            "CreateDirectoryW": ([w.LPCWSTR, w.LPVOID], w.BOOL),
            "GetFileInformationByHandle": ([w.HANDLE, c.POINTER(FileInformation)], w.BOOL),
            "GetFinalPathNameByHandleW": ([w.HANDLE, w.LPWSTR, w.DWORD, w.DWORD], w.DWORD),
            "SetFilePointerEx": ([w.HANDLE, c.c_int64, c.POINTER(c.c_int64), w.DWORD], w.BOOL),
            "ReadFile": ([w.HANDLE, w.LPVOID, w.DWORD, w.LPDWORD, w.LPVOID], w.BOOL),
            "WriteFile": ([w.HANDLE, w.LPCVOID, w.DWORD, w.LPDWORD, w.LPVOID], w.BOOL),
            "FlushFileBuffers": ([w.HANDLE], w.BOOL),
            "SetFileInformationByHandle": ([w.HANDLE, c.c_int, w.LPVOID, w.DWORD], w.BOOL),
            "CloseHandle": ([w.HANDLE], w.BOOL),
        }
        for name, (args, result) in specs.items():
            function = getattr(self.k, name)
            function.argtypes, function.restype = args, result

    def checked(self, ok, stage):
        if not ok:
            raise StorageFailure(stage, c.get_last_error())

    @staticmethod
    def extended(path):
        if not re.match(r"D:\\", path, re.I) or path.startswith("\\\\"):
            raise StorageFailure("PATH_NOT_LOCAL_D")
        return "\\\\?\\" + path

    def directory(self, path, create):
        self.gate()
        if create:
            ok = self.k.CreateDirectoryW(self.extended(path), None)
            if not ok and c.get_last_error() != 183:
                raise StorageFailure("CREATE_DIRECTORY", c.get_last_error())
        # No DELETE share: held ancestors cannot be renamed/replaced. Open final
        # reparse point itself; never follow it while deciding confinement.
        handle = self.k.CreateFileW(self.extended(path), 0x80000000, 3, None, 3,
                                    0x02000000 | 0x00200000, None)
        if handle == c.c_void_p(-1).value:
            raise StorageFailure("OPEN_DIRECTORY", c.get_last_error())
        return handle

    def file(self, path, new):
        self.gate()
        access = 0x80000000 | (0x40000000 | 0x10000 if new else 0)
        # Writer is exclusive until atomic publish + close; reader denies writes
        # and deletes for the entire scan/read lease. CREATE_NEW never overwrites.
        handle = self.k.CreateFileW(self.extended(path), access, 0 if new else 1,
                                    None, 1 if new else 3, 0x00200000 | 0x80, None)
        if handle == c.c_void_p(-1).value:
            raise StorageFailure("OPEN_PRIVATE_FILE", c.get_last_error())
        return handle

    def info(self, handle):
        data = FileInformation()
        self.checked(self.k.GetFileInformationByHandle(handle, c.byref(data)), "FILE_INFORMATION")
        size = self.k.GetFinalPathNameByHandleW(handle, None, 0, 0)
        if not 0 < size < 32768:
            raise StorageFailure("CANONICAL_PATH_SIZE")
        output = c.create_unicode_buffer(size + 1)
        count = self.k.GetFinalPathNameByHandleW(handle, output, size + 1, 0)
        if not 0 < count <= size:
            raise StorageFailure("CANONICAL_PATH")
        path = output.value
        if not path.startswith("\\\\?\\D:\\"):
            raise StorageFailure("CANONICAL_DRIVE")
        return {"identity": (data.volume, data.index_high, data.index_low),
                "path": path[4:], "directory": bool(data.attributes & 0x10),
                "reparse": bool(data.attributes & 0x400), "links": int(data.links),
                "size": (int(data.size_high) << 32) | int(data.size_low)}

    def read(self, handle, maximum):
        self.gate()
        self.checked(self.k.SetFilePointerEx(handle, 0, None, 0), "SEEK_PRIVATE_FILE")
        buffer, count = c.create_string_buffer(maximum), w.DWORD()
        self.checked(self.k.ReadFile(handle, buffer, maximum, c.byref(count), None), "READ_PRIVATE_FILE")
        return buffer.raw[:count.value]

    def write(self, handle, data):
        self.gate()
        count, buffer = w.DWORD(), c.create_string_buffer(data)
        self.checked(self.k.WriteFile(handle, buffer, len(data), c.byref(count), None), "WRITE_PRIVATE_FILE")
        if count.value != len(data):
            raise StorageFailure("PARTIAL_WRITE")

    def flush(self, handle):
        self.gate()
        self.checked(self.k.FlushFileBuffers(handle), "FLUSH_PRIVATE_FILE")

    def publish(self, handle, final):
        self.gate()
        raw = self.extended(final).encode("utf-16-le")
        offset = RenameInformation.name.offset
        if offset != 20:
            raise StorageFailure("RENAME_LAYOUT")
        buffer = c.create_string_buffer(max(c.sizeof(RenameInformation), offset + len(raw)))
        data = RenameInformation.from_buffer(buffer)
        data.replace, data.root, data.length = False, None, len(raw)
        c.memmove(c.addressof(buffer) + offset, raw, len(raw))
        # FileRenameInfo, ReplaceIfExists false. Target ancestors stay pinned.
        self.checked(self.k.SetFileInformationByHandle(handle, 3, buffer, len(buffer)), "PUBLISH_PRIVATE_FILE")

    def close(self, handle):
        # Cleanup is permitted after the work gate expires, only held handles.
        self.checked(self.k.CloseHandle(handle), "CLOSE_OWNED_FILE_HANDLE")


class CheckedStore:
    def __init__(self, run, api, gate=None):
        if not RUN.fullmatch(run) or not callable(gate):
            raise StorageFailure("EXECUTION_DISABLED")
        self.run, self.api, self.gate = run, api, gate
        self.root = ntpath.join(WORKSPACE, ".local", "aud01", run, "private")

    def open_root(self, root):
        self.gate()
        if root != self.root:
            raise StorageFailure("ROOT_MISMATCH")
        return RootLease(self)


class RootLease:
    def __init__(self, store):
        self.store, self.handles, self.open_files, self.closed = store, [], 0, False
        try:
            self.pin(WORKSPACE, False)
            current = WORKSPACE
            for part in (".local", "aud01", store.run, "private"):
                current = ntpath.join(current, part)
                self.pin(current, True)
        except BaseException:
            self.close()
            raise

    def pin(self, path, create):
        self.assert_open()
        handle = self.store.api.directory(path, create)
        self.handles.append((handle, path, None))
        info = self.check(handle, path, True)
        self.handles[-1] = (handle, path, info["identity"])

    def assert_open(self):
        if self.closed:
            raise StorageFailure("LEASE_CLOSED")
        self.store.gate()

    def check(self, handle, path, directory, identity=None):
        info = self.store.api.info(handle)
        if (info["reparse"] or info["directory"] is not directory or
                ntpath.normcase(info["path"]) != ntpath.normcase(path) or
                (identity is not None and identity != info["identity"]) or
                (not directory and (info["links"] != 1 or info["size"] > MAX_BYTES))):
            raise StorageFailure("HANDLE_IDENTITY_CHANGED")
        return info

    def assert_bound(self, root):
        self.assert_open()
        if root != self.store.root:
            raise StorageFailure("ROOT_MISMATCH")
        for handle, path, identity in self.handles:
            self.check(handle, path, True, identity)

    def open(self, relative, mode):
        self.assert_bound(self.store.root)
        if not isinstance(relative, str) or not KEY.fullmatch(relative) or mode not in ("NEW", "READ"):
            raise StorageFailure("KEY_INVALID")
        current = self.store.root
        for part in relative.split("/")[:-1]:
            current = ntpath.join(current, part)
            if not any(path == current for _, path, _ in self.handles):
                self.pin(current, mode == "NEW")
        return FileLease(self, ntpath.join(self.store.root, *relative.split("/")), mode)

    def close(self):
        if self.closed:
            return
        if self.open_files:
            raise StorageFailure("FILE_LEASE_STILL_OPEN")
        self.closed = True
        errors = []
        for handle, _, _ in reversed(self.handles):
            try:
                self.store.api.close(handle)
            except Exception as error:
                errors.append(error)
        if errors:
            raise StorageFailure("HANDLE_CLOSE_UNVERIFIED")


class FileLease:
    def __init__(self, root, final, mode):
        self.root, self.final, self.mode = root, final, mode
        self.path = final + ".partial-" + str(uuid.uuid4()) if mode == "NEW" else final
        self.handle, self.identity = None, None
        self.closed = self.written = self.published = False
        try:
            self.handle = root.store.api.file(self.path, mode == "NEW")
            self.identity = root.check(self.handle, self.path, False)["identity"]
            root.open_files += 1
        except BaseException:
            if self.handle is not None:
                root.store.api.close(self.handle)
            raise

    def assert_stable(self):
        if self.closed:
            raise StorageFailure("LEASE_CLOSED")
        self.root.assert_bound(self.root.store.root)
        self.root.check(self.handle, self.path, False, self.identity)

    @property
    def native_path(self):
        # The public key remains the final name while a NEW lease is staged.
        # The scanner dispatcher separately requires a READ lease.
        self.assert_stable()
        return self.final

    def read_bounded(self, maximum):
        self.assert_stable()
        if self.mode != "READ" or type(maximum) is not int or not 0 < maximum <= MAX_BYTES + 1:
            raise StorageFailure("READ_BOUND_INVALID")
        data = self.root.store.api.read(self.handle, maximum)
        if len(data) > maximum:
            raise StorageFailure("READ_LIMIT")
        self.assert_stable()
        return data

    def write_new(self, data):
        self.assert_stable()
        if self.mode != "NEW" or self.written or not isinstance(data, bytes) or not 0 < len(data) <= MAX_BYTES:
            raise StorageFailure("WRITE_BOUND_INVALID")
        self.written = True  # uncertain/partial write cannot be retried
        self.root.store.api.write(self.handle, data)
        self.assert_stable()

    def sync(self):
        self.assert_stable()
        if self.mode != "NEW" or not self.written or self.published:
            raise StorageFailure("PUBLISH_STATE_INVALID")
        self.root.store.api.flush(self.handle)
        self.assert_stable()
        self.root.store.api.publish(self.handle, self.final)
        self.path, self.published = self.final, True
        self.root.store.api.flush(self.handle)
        self.assert_stable()

    def close(self):
        if not self.closed:
            self.closed = True
            try:
                self.root.store.api.close(self.handle)
            finally:
                self.root.open_files -= 1
        # Never unlink partial/orphan evidence, including publish failure.
