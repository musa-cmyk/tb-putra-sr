"""Pure/mock tests only: no WinDLL, socket, process, RAM or PowerShell call."""
import ctypes as c
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

FILE = Path(__file__).absolute().parents[1] / "catalog-next-dispatcher.py"
spec = importlib.util.spec_from_file_location("next_dispatcher", FILE)
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
RUN = "catalog-20261029120000"
PROFILE = json.loads((FILE.parent / "catalog-next-profile.json").read_text())
ENABLED = {**PROFILE, "executionEnabled": True}


class Clock:
    def __init__(self): self.value = 1000.0
    def now(self): return self.value
    def sleep(self, seconds): self.value += seconds


def host(clock, phase):
    return {"run": RUN, "capturedAt": int(clock.now() * 1000), "availableBytes": 3221225472 if phase == "PREFLIGHT" else 1073741824,
            "committedRatio": .5, "freeCBytes": 12884901888, "freeDBytes": 15000000000}


class DummySocket:
    def close(self): pass


class Job:
    def __init__(self, run, mode="normal"):
        self.run, self.mode = run, mode
        self.identity, self.pid = "owned-mock-job", 123
        self.job, self.process, self.assigned, self.resumed = object(), object(), True, True
        self.forced = self.unassigned_terminated = False
        self.stopped = self.stop_requested = False
        self.force_calls = 0
    def create_next(self, profile, preparation_wall, overall_wall):
        self.limits = (profile["maxProcesses"], profile["jobMemoryBytes"])
        self.deadlines = (preparation_wall, overall_wall)
        if self.mode == "setup-failure":
            self.process, self.assigned, self.stopped = None, False, True
            raise ValueError("SETUP_FAILURE")
    def append(self, **record):
        with self.journal.open("a") as target:
            target.write(json.dumps({"run": self.run, "pid": self.pid, **record}) + "\n")
    def launch_synthetic(self, journal, deadline, node):
        self.journal = journal
        journal.with_name("node-output.log").write_bytes(b"")
        self.append(stage="VIEW_READY")
        if self.mode not in ("timeout", "root-exited"):
            self.append(stage="READY")
    def snapshot(self):
        if self.mode == "snapshot-denied": raise PermissionError(13, "PRIVATE_SECRET")
        return 0 if self.stopped else 1
    def wait(self, milliseconds): return self.stopped or self.mode == "root-exited"
    def exit_code(self): return 1 if self.forced else 0
    def request_stop(self):
        self.stop_requested = True
        if self.mode != "hang":
            self.stopped = True
            if self.mode != "missing-stop":
                self.append(stage="STOPPED", code=0, sdkClosed=True, listenersClosed=True)
    def terminate_once(self):
        self.force_calls += 1
        self.forced = self.stopped = True
    def close_handles(self): return self.mode != "handle-failure"


class DispatcherTests(unittest.TestCase):
    def execute(self, mode="normal", monitor=None):
        clock = Clock()
        job = Job(RUN, mode)
        output = Path(tempfile.mkdtemp(prefix="tbpsr-next-dispatch-test-")) / "owned-run"
        with patch.object(d, "view_target_absent"):
            receipt = d.dispatch(RUN, profile=ENABLED, monitor=monitor or (lambda phase: host(clock, phase)),
                                 job_factory=lambda run: job, clock=clock.now, wall=clock.now,
                                 sleep=clock.sleep, pins=lambda: None, output=output,
                                 probe=lambda port: DummySocket())
        return receipt, job, output

    def test_disabled_profile_never_allocates_or_queries(self):
        def forbidden(*args): self.fail("NATIVE_OR_HOST_OPERATION_REACHED")
        receipt = d.dispatch(RUN, profile=PROFILE, monitor=forbidden, job_factory=forbidden, pins=forbidden, probe=forbidden)
        self.assertEqual(receipt["outcome"], "BLOCKED")
        self.assertFalse(receipt["attemptConsumed"])
        self.assertEqual(receipt["failure"]["code"], "HOST_MONITOR_UNBOUND")

    def test_enabled_without_monitor_is_still_blocked(self):
        self.assertFalse(d.dispatch(RUN, profile=ENABLED)["attemptConsumed"])

    def test_host_contract_rejects_unknown_stale_small_and_bool(self):
        clock = Clock()
        for field, value in [("availableBytes", 8), ("availableBytes", True), ("capturedAt", 1), ("committedRatio", float("nan")), ("freeDBytes", None)]:
            with self.subTest(field=field, value=repr(value)), self.assertRaises(ValueError):
                d.host_gate(ENABLED, RUN, lambda phase: {**host(clock, phase), field: value}, "PREFLIGHT", clock.now)
        # ACTIVE measures reserve only; do not count already allocated Next twice.
        d.host_gate(ENABLED, RUN, lambda phase: host(clock, phase), "ACTIVE", clock.now)
        with self.assertRaises(ValueError):
            d.host_gate(ENABLED, RUN, lambda phase: {**host(clock, phase), "availableBytes": 1073741823}, "ACTIVE", clock.now)

    def test_normal_requires_actual_exit_job_zero_handles_ports_and_child_stop(self):
        receipt, job, output = self.execute()
        self.assertTrue(receipt["pass"])
        self.assertEqual(receipt["outcome"], "NORMAL_VERIFIED")
        self.assertEqual(receipt["actualExitCode"], 0)
        self.assertEqual(receipt["postActive"], 0)
        self.assertEqual(job.force_calls, 0)
        self.assertTrue((output / "receipt.json").exists())
        self.assertEqual(job.limits, (3, 2147483648))

    def test_sdk_missing_stop_receipt_never_becomes_normal(self):
        receipt, _, _ = self.execute("missing-stop")
        self.assertFalse(receipt["pass"])
        self.assertEqual(receipt["outcome"], "STOPPED_VERIFIED")

    def test_hung_exit_forces_only_owned_job_once(self):
        receipt, job, _ = self.execute("hang")
        self.assertEqual(job.force_calls, 1)
        self.assertEqual(receipt["outcome"], "FORCED_VERIFIED")
        self.assertFalse(receipt["pass"])
        self.assertLessEqual(receipt["elapsedSeconds"], 180)

    def test_startup_timeout_keeps_original_deadline_and_cleans(self):
        receipt, _, _ = self.execute("timeout")
        self.assertEqual(receipt["failure"]["code"], "PHASE_DEADLINE")
        self.assertFalse(receipt["pass"])
        self.assertLessEqual(receipt["elapsedSeconds"], 180)

    def test_root_exit_does_not_abandon_owned_descendants(self):
        receipt, job, _ = self.execute("root-exited")
        self.assertEqual(job.force_calls, 1)
        self.assertEqual(receipt["postActive"], 0)
        self.assertFalse(receipt["pass"])

    def test_denied_snapshot_remains_unverified_without_pid_fallback(self):
        receipt, job, _ = self.execute("snapshot-denied")
        self.assertEqual(receipt["outcome"], "UNVERIFIED")
        self.assertTrue(receipt["killOnClosePotential"])
        self.assertEqual(job.force_calls, 0)
        self.assertNotIn("PRIVATE_SECRET", json.dumps(receipt))

    def test_handle_close_failure_cannot_pass(self):
        receipt, _, _ = self.execute("handle-failure")
        self.assertFalse(receipt["pass"])
        self.assertEqual(receipt["outcome"], "UNVERIFIED")

    def test_monitor_failure_after_launch_stops_before_ready_and_cleans(self):
        phases = []
        def monitor(phase):
            phases.append(phase)
            if phase == "ACTIVE": raise ValueError("MONITOR_UNAVAILABLE")
            return host(Clock(), phase)
        receipt, job, _ = self.execute(monitor=monitor)
        self.assertEqual(phases, ["PREFLIGHT", "ACTIVE"])
        self.assertFalse(receipt.get("ready", False))
        self.assertFalse(receipt["pass"])
        self.assertTrue(job.stop_requested)

    def test_setup_failure_closes_empty_owned_job_without_fabricating_child_exit(self):
        receipt, job, _ = self.execute("setup-failure")
        self.assertFalse(receipt["nextStarted"])
        self.assertIsNone(receipt["actualExitCode"])
        self.assertEqual(receipt["outcome"], "NO_CHILD_CLEAN_VERIFIED")
        self.assertEqual(job.force_calls, 0)

    def test_native_error_keeps_exact_stage_and_winerror_without_raw_message(self):
        failure = d.safe_failure("LAUNCH", d.backend.NativeFailure("ASSIGN_OWNED_CHILD", 5))
        self.assertEqual(failure["stage"], "ASSIGN_OWNED_CHILD")
        self.assertEqual(failure["winerror"], 5)

    def test_job_limits_and_context_are_mock_only(self):
        calls = []
        class Kernel:
            def CreateJobObjectW(self, *args): return 77
            def SetInformationJobObject(self, handle, kind, pointer, size):
                limits = c.cast(pointer, c.POINTER(d.backend.ExtendedLimits)).contents
                calls.append((limits.basic.active_limit, limits.job_memory, limits.basic.flags))
                return True
        job = d.NextJob.__new__(d.NextJob)
        job.k, job.run = Kernel(), RUN
        with self.assertRaises(ValueError): job.create_next(PROFILE, 1030, 1180)
        self.assertEqual(calls, [])
        job.create_next(ENABLED, 1030, 1180)
        self.assertEqual(calls[0][0], 1)
        self.assertEqual(calls[1][:2], (3, 2147483648))
        executable, argv, env = job._node_context(Path("child.jsonl"), 1030)
        self.assertEqual(executable, r"C:\nvm4w\nodejs\node.exe")
        self.assertIn("catalog-next-child.mjs", argv[1])
        self.assertNotIn("DATABASE_URL", env)
        self.assertEqual(env["INTERNAL_API_BASE"], "http://127.0.0.1:4312")
        legacy = d.backend.WindowsJob.__new__(d.backend.WindowsJob)
        legacy.run = RUN
        _, legacy_argv, legacy_env = legacy._node_context(Path("child.jsonl"), 1030)
        self.assertIn("catalog-http-child.mjs", legacy_argv[1])
        self.assertEqual(legacy_env, {})

    def test_held_job_force_after_root_exit_never_adopts_pid(self):
        job = d.backend.WindowsJob.__new__(d.backend.WindowsJob)
        job.assigned, job.job, job.forced = True, 77, False
        calls = []
        class Kernel:
            def TerminateJobObject(self, handle, code): calls.append(handle); return True
        job.k = Kernel()
        job.snapshot = lambda: 1
        job.terminate_once()
        with self.assertRaises(ValueError): job.terminate_once()
        self.assertEqual(calls, [77])

    def test_journal_partial_line_and_wrong_identity(self):
        path = Path(tempfile.mkdtemp(prefix="tbpsr-next-dispatch-test-")) / "child.jsonl"
        path.write_text(json.dumps({"run": RUN, "pid": 123, "stage": "READY"}) + '\n{"partial":')
        self.assertEqual(len(d.read_journal(path, RUN, 123)), 1)
        with self.assertRaises(ValueError): d.read_journal(path, RUN, 124)


if __name__ == "__main__":
    unittest.main()
