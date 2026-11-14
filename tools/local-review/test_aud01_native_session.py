"""Protocol and concrete-driver composition through fake boundaries only."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock

def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module

s = load("aud01_native_session")
storage = load("aud01_native_storage")
sf = load("test_aud01_native_storage")
ef = load("test_aud01_native_executor")


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.f = ef.Fixture(); self.f.gate.check()
        self.api = sf.FakeFiles()
        self.store = storage.CheckedStore(ef.RUN, self.api, lambda: self.f.gate.check())
        self.driver = ef.x.DockerDriver(ef.FakeDocker(self.f))
        self.owner = Mock(return_value=True)
        self.session = s.NativeSession(self.store, self.driver, self.f.gate, self.owner)
        self.sequence = 0
    def call(self, op, args):
        self.sequence += 1
        return self.session.dispatch(self.session.binding() | {"sequence":self.sequence,"op":op,"args":args})

    def test_no_native_construction_without_owner_or_live_profile(self):
        with self.assertRaises(ValueError): s.create_native()
        # Loading source definitions is permitted, but no WinDLL construction.
        with self.assertRaises(Exception) as result: s.create_native(owner=lambda: True)
        self.assertEqual(getattr(result.exception, 'stage', None), 'EXECUTION_DISABLED_OR_MONITOR_UNBOUND')

    def test_full_file_protocol_atomic_publish_then_read_and_close(self):
        root = self.call("root.open", {"root":self.store.root})["value"]["id"]
        file = self.call("file.open", {"rootId":root,"relative":sf.KEY,"mode":"NEW"})["value"]["id"]
        self.assertTrue(self.call("file.write", {"id":file,"base64":"YSxiDQo="})["ok"])
        self.assertTrue(self.call("file.sync", {"id":file})["ok"])
        self.assertTrue(self.call("file.close", {"id":file})["ok"])
        file = self.call("file.open", {"rootId":root,"relative":sf.KEY,"mode":"READ"})["value"]["id"]
        self.assertEqual(self.call("file.read", {"id":file,"maximum":100})["value"], {"base64":"YSxiDQo="})
        self.call("file.close", {"id":file}); self.call("root.close", {"id":root})
        self.assertEqual(len(self.api.closed),len(self.api.handles))

    def test_foreign_session_replay_and_arbitrary_command_never_open_file(self):
        request = self.session.binding() | {"sequence":1,"op":"root.open","args":{"root":self.store.root}}
        self.assertFalse(self.session.dispatch(request | {"session":"foreign"})["ok"])
        self.assertTrue(self.session.dispatch(request)["ok"])
        self.assertFalse(self.session.dispatch(request)["ok"])
        self.assertFalse(self.call("arbitrary.command", {"shell":"injected"})["ok"])
        self.assertEqual(len(self.session.files), 0)

    def test_invalid_write_and_unknown_lease_preserve_fixed_safe_diagnostic(self):
        result = self.call("file.write", {"id":99,"base64":"%%%%SECRET"})
        self.assertFalse(result["ok"])
        self.assertNotIn("SECRET",str(result))
        self.assertFalse(self.call("file.read", {"id":99,"maximum":2000000})["ok"])

    def test_monitor_denial_prevents_fs_and_scanner_but_owned_close_remains_possible(self):
        root = self.call("root.open", {"root":self.store.root})["value"]["id"]
        self.f.monitor.side_effect = lambda: None
        self.assertFalse(self.call("file.open", {"rootId":root,"relative":sf.KEY,"mode":"NEW"})["ok"])
        self.assertTrue(self.call("root.close", {"id":root})["ok"])
        self.assertEqual(len(self.api.closed),len(self.api.handles))

    def test_scan_requires_a_read_lease_from_this_session(self):
        result = self.call("scanner.scan", {"spec":{"file":"D:\\foreign.csv"}})
        self.assertFalse(result["ok"])
        self.assertFalse(self.driver.owned)
    def test_direct_owner_finalizer_closes_handles_even_after_cleanup_deadline(self):
        root = self.call("root.open", {"root":self.store.root})["value"]["id"]
        self.call("file.open", {"rootId":root,"relative":sf.KEY,"mode":"NEW"})
        self.f.now += 90000
        result = self.session.close()
        self.assertEqual(result['handleErrors'], [])
        self.assertEqual(len(self.api.closed),len(self.api.handles))
        self.assertTrue(self.session.closed)
    def test_cleanup_receipt_preserves_handle_failure_without_second_close_attempt(self):
        root = self.call("root.open", {"root":self.store.root})["value"]["id"]
        self.call("file.open", {"rootId":root,"relative":sf.KEY,"mode":"NEW"})
        self.api.fail_close = max(self.api.handles)
        first = self.session.close()
        self.assertEqual(first['handleErrors'], ['FILE_CLOSE_UNVERIFIED'])
        count = len(self.api.closed)
        self.assertEqual(self.session.close(), first)
        self.assertEqual(len(self.api.closed), count)


if __name__ == "__main__": unittest.main()
