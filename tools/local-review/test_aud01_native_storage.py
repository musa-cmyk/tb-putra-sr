"""Synthetic Win32 boundary tests only: no real filesystem/kernel calls."""
import ctypes as c
import importlib.util
import ntpath
from pathlib import Path
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("aud01_storage", Path(__file__).with_name("aud01_native_storage.py"))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
RUN = "20261102000000000_abcdef"
ID = "6d000000-0000-4000-8000-000000000001"
KEY = f"{ID}/inventory-reconciliation/{ID}/{ID}-" + 'a' * 64 + '.csv'


class FakeFiles:
    def __init__(self):
        self.entries, self.handles, self.closed, self.calls = {}, {}, [], []
        self.count, self.fail_close, self.partial_write = 0, None, False

    def directory(self, path, create):
        self.calls.append(("directory", path, create))
        if path not in self.entries:
            self.entries[path] = {"directory": True, "data": b"", "identity": (1, 0, len(self.entries)), "reparse": False, "links": 1}
        return self.hold(path)

    def hold(self, path):
        self.count += 1
        self.handles[self.count] = path
        return self.count

    def file(self, path, new):
        if new:
            if path in self.entries:
                raise s.StorageFailure("EXISTS")
            self.entries[path] = {"directory": False, "data": b"", "identity": (1, 0, len(self.entries)), "reparse": False, "links": 1}
        if path not in self.entries:
            raise s.StorageFailure("MISSING")
        return self.hold(path)

    def info(self, handle):
        path = self.handles[handle]
        entry = self.entries[path]
        return {key: entry[key] for key in ("directory", "identity", "reparse", "links")} | {"path": path, "size": len(entry["data"])}

    def read(self, handle, maximum):
        return self.entries[self.handles[handle]]["data"][:maximum]

    def write(self, handle, data):
        self.calls.append(("write", handle))
        self.entries[self.handles[handle]]["data"] = data[:2] if self.partial_write else data
        if self.partial_write:
            raise s.StorageFailure("PARTIAL_WRITE")

    def flush(self, handle):
        self.calls.append(("flush", handle))

    def publish(self, handle, final):
        self.calls.append(("publish", final))
        if final in self.entries:
            raise s.StorageFailure("EXISTS")
        old = self.handles[handle]
        self.entries[final] = self.entries.pop(old)
        self.handles[handle] = final

    def close(self, handle):
        self.closed.append(handle)
        if handle == self.fail_close:
            raise s.StorageFailure("CLOSE_FAILED")


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.api = FakeFiles()
        self.gate = Mock()
        self.store = s.CheckedStore(RUN, self.api, self.gate)
        self.root = self.store.open_root(self.store.root)

    def test_default_disabled_and_exact_root(self):
        with self.assertRaises(s.StorageFailure): s.CheckedStore(RUN, self.api)
        with self.assertRaises(s.StorageFailure): self.store.open_root("D:\\outside")

    def test_atomic_publish_and_stable_read(self):
        f = self.root.open(KEY, "NEW")
        final = f.native_path
        self.assertNotIn(final, self.api.entries)
        f.write_new(b"CSV\r\n")
        self.assertNotIn(final, self.api.entries)
        f.sync()
        self.assertEqual(self.api.calls[-3:][0][0], "flush")
        self.assertEqual(self.api.calls[-2][0], "publish")
        self.assertEqual(self.api.calls[-1][0], "flush")
        f.close()
        reader = self.root.open(KEY, "READ")
        self.assertEqual(reader.read_bounded(1048577), b"CSV\r\n")
        reader.close(); self.root.close()
        self.assertEqual(len(self.api.closed), len(self.api.handles))

    def test_existing_final_never_overwritten_partial_retained(self):
        for content in [b"first", b"second"]:
            f = self.root.open(KEY, "NEW"); f.write_new(content)
            if content == b"first": f.sync()
            else:
                with self.assertRaises(s.StorageFailure): f.sync()
                self.assertIn(f.path, self.api.entries)
            f.close()
        reader = self.root.open(KEY, "READ")
        self.assertEqual(reader.read_bounded(10), b"first")
        reader.close(); self.root.close()

    def test_bad_key_paths_rejected_before_file_open(self):
        before = self.api.count
        for key in ["../escape", KEY.replace("/", "\\"), KEY + ":stream", "C:/" + KEY, KEY + "/.."]:
            with self.assertRaises(s.StorageFailure): self.root.open(key, "NEW")
        self.assertEqual(self.api.count, before)

    def test_reparse_identity_and_rename_changes_fail_closed(self):
        path = self.store.root
        original = dict(self.api.entries[path])
        for field, value in [("reparse", True), ("identity", (2, 0, 1))]:
            self.api.entries[path][field] = value
            with self.assertRaises(s.StorageFailure): self.root.assert_bound(path)
            self.api.entries[path] = dict(original)
        handle = self.root.handles[-1][0]
        self.api.entries["D:\\redirected"] = self.api.entries[path]
        self.api.handles[handle] = "D:\\redirected"
        with self.assertRaises(s.StorageFailure): self.root.assert_bound(path)
        self.root.close()

    def test_reparse_during_pin_closes_all_previously_owned_handles(self):
        self.root.close()
        self.api.entries[self.store.root]["reparse"] = True
        with self.assertRaises(s.StorageFailure): self.store.open_root(self.store.root)
        self.assertEqual(len(self.api.closed), len(self.api.handles))

    def test_partial_write_no_retry_no_delete(self):
        f = self.root.open(KEY, "NEW"); self.api.partial_write = True
        with self.assertRaises(s.StorageFailure): f.write_new(b"abcdef")
        with self.assertRaises(s.StorageFailure): f.write_new(b"abcdef")
        self.assertEqual(len([v for v in self.api.calls if v[0] == "write"]), 1)
        self.assertIn(f.path, self.api.entries)
        f.close(); self.root.close()

    def test_hardlink_and_oversize_file_rejected(self):
        f = self.root.open(KEY, "NEW")
        for field, value in [("links", 2), ("data", b"x" * (1048576 + 1))]:
            old = self.api.entries[f.path][field]
            self.api.entries[f.path][field] = value
            with self.assertRaises(s.StorageFailure): f.assert_stable()
            self.api.entries[f.path][field] = old
        f.close(); self.root.close()

    def test_close_after_gate_expired_and_close_failures_are_not_hidden(self):
        f = self.root.open(KEY, "NEW")
        self.gate.side_effect = s.StorageFailure("EXPIRED")
        f.close()
        self.api.fail_close = self.root.handles[0][0]
        with self.assertRaises(s.StorageFailure): self.root.close()
        self.assertEqual(len(self.api.closed), len(self.api.handles))

    def test_open_child_must_close_before_root(self):
        f = self.root.open(KEY, "NEW")
        with self.assertRaises(s.StorageFailure): self.root.close()
        f.close(); self.root.close()

    def test_win32_open_flags_and_rename_abi_using_fake_kernel(self):
        api = object.__new__(s.Win32Files)
        api.gate, api.k = Mock(), Mock()
        api.k.CreateFileW.return_value = 5
        api.k.CreateDirectoryW.return_value = True
        api.directory("D:\\allowed", True)
        args = api.k.CreateFileW.call_args.args
        self.assertEqual(args[2], 3)  # READ|WRITE, no DELETE share
        self.assertEqual(args[5], 0x02000000 | 0x00200000)
        api.file("D:\\new.csv", True)
        args = api.k.CreateFileW.call_args.args
        self.assertEqual((args[2], args[4]), (0, 1))  # exclusive CREATE_NEW
        api.file("D:\\read.csv", False)
        self.assertEqual(api.k.CreateFileW.call_args.args[2], 1)
        api.k.SetFileInformationByHandle.return_value = True
        api.publish(5, "D:\\final.csv")
        buffer = api.k.SetFileInformationByHandle.call_args.args[2]
        rename = s.RenameInformation.from_buffer(buffer)
        self.assertFalse(rename.replace)
        self.assertEqual(s.RenameInformation.name.offset, 20)
        self.assertEqual(c.sizeof(s.FileInformation), 52)
        self.assertEqual(c.string_at(c.addressof(buffer) + 20, rename.length).decode("utf-16-le"), "\\\\?\\D:\\final.csv")


if __name__ == "__main__":
    unittest.main()
