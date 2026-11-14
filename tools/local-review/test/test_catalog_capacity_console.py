"""Pure/mock console and file-contract regressions. No WinDLL/PowerShell/query."""
import base64
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

FILE = Path(__file__).absolute().parents[1] / "catalog-capacity-once.py"
spec = importlib.util.spec_from_file_location("capacity_console_test_subject", FILE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
RUN, PID = "catalog-20261029120000", 123


class Call:
    def __init__(self, callback): self.callback = callback
    def __call__(self, *args): return self.callback(*args)


def fake_job(*, handle=77, mode=True, close=True):
    calls = []
    job = m.CapacityJob.__new__(m.CapacityJob)  # never constructs WinDLL
    job.run = RUN
    job.k = SimpleNamespace(
        CreateFileW=Call(lambda *args: calls.append(("open", args)) or handle),
        GetConsoleMode=Call(lambda *args: calls.append(("mode", args[0])) or mode),
        CloseHandle=Call(lambda h: calls.append(("close", h)) or close),
    )
    return job, calls


def write_files(directory, *, before=True, result=True, after=True, patch_result=None):
    rows = {
        "BEFORE": {"schema": "CAPACITY_MARKER_V1", "run": RUN, "pid": PID, "stage": "BEFORE_QUERY"},
        "RESULT": {"schema": "CAPACITY_RESULT_V1", "run": RUN, "pid": PID, "status": "OK", "stage": "COMPLETE",
                   "capturedAt": 1000000, "physicalFreeKiB": 4000000, "availableBytes": 4000000000,
                   "committedBytes": 5000000000, "commitLimitBytes": 10000000000,
                   "freeCBytes": 20000000000, "freeDBytes": 15000000000},
        "AFTER": {"schema": "CAPACITY_MARKER_V1", "run": RUN, "pid": PID, "stage": "AFTER_QUERY", "status": "OK"},
    }
    if patch_result:
        rows["RESULT"].update(patch_result)
        rows["AFTER"]["status"] = rows["RESULT"]["status"]
    for key, enabled in (("BEFORE", before), ("RESULT", result), ("AFTER", after)):
        if enabled:
            with (directory / ("CAPACITY_" + key + ".json")).open("x", encoding="utf8") as target:
                json.dump(rows[key], target)


class ConsoleFixTests(unittest.TestCase):
    def test_default_node_python_flags_are_unchanged(self):
        job = m.backend.WindowsJob.__new__(m.backend.WindowsJob)
        self.assertEqual(job._creation_flags(r"C:\nvm4w\nodejs\node.exe"), 0x8040c)
        self.assertEqual(job._creation_flags("python.exe"), 0x8040c)

    def test_powershell_removes_only_detached_after_mock_console_gate(self):
        job, calls = fake_job()
        self.assertEqual(job._creation_flags(m.POWERSHELL), 0x80404)
        self.assertEqual([row[0] for row in calls], ["open", "mode", "close"])
        self.assertEqual(calls[0][1], ("CONOUT$", 0x80000000, 3, None, 3, 0, None))
        self.assertFalse(job.console_proof["newConsoleAllocated"])
        self.assertFalse(job.console_proof["bufferReadOrWritten"])

    def test_wrong_executable_never_queries_console(self):
        job, calls = fake_job()
        with self.assertRaises(ValueError): job._creation_flags("other.exe")
        self.assertEqual(calls, [])

    def test_missing_console_blocks_without_allocation_or_retry(self):
        job, calls = fake_job(handle=m.c.c_void_p(-1).value)
        with patch.object(m.c, "get_last_error", return_value=6):
            with self.assertRaises(m.backend.NativeFailure) as error:
                job._creation_flags(m.POWERSHELL)
        self.assertEqual(error.exception.stage, "EXISTING_PARENT_CONSOLE_OPEN")
        self.assertEqual(len(calls), 1)

    def test_mode_failure_closes_probe_handle_and_retains_winerror(self):
        job, calls = fake_job(mode=False)
        with patch.object(m.c, "get_last_error", return_value=5):
            with self.assertRaises(m.backend.NativeFailure) as error:
                job._creation_flags(m.POWERSHELL)
        self.assertEqual(error.exception.code, 5)
        self.assertEqual(calls[-1], ("close", 77))

    def test_console_close_failure_never_passes_cleanup(self):
        job, calls = fake_job(close=False)
        with patch.object(m.c, "get_last_error", return_value=6):
            with self.assertRaises(m.backend.NativeFailure): job._creation_flags(m.POWERSHELL)
        with patch.object(m.backend.WindowsJob, "close_handles", return_value=True):
            self.assertFalse(job.close_handles())
        self.assertEqual(sum(row[0] == "close" for row in calls), 1)

    def test_encoded_arguments_bind_exact_output_and_escape_literals(self):
        job, _ = fake_job()
        output = m.HERE.parents[2] / "hasil-uji" / ("catalog-capacity-" + RUN)
        executable, argv, environment = job._node_context(output / "unused-journal.jsonl", 0)
        script = base64.b64decode(argv[-1], validate=True).decode("utf-16le")
        self.assertEqual(executable, m.POWERSHELL)
        self.assertEqual(argv[-2], "-EncodedCommand")
        self.assertTrue(script.startswith("$CapacityRun = '" + RUN + "'"))
        self.assertIn("$CapacityOutput = " + m.ps_literal(output), script)
        self.assertEqual(environment, {})
        self.assertEqual(m.ps_literal("D:\\owner's folder"), "'D:\\owner''s folder'")
        with self.assertRaises(ValueError): job._node_context(Path("other.jsonl"), 0)

    def test_static_writer_contract_markers_precede_query_and_use_create_new(self):
        self.assertLess(m.SCRIPT.index("Write-CapacityEvidence 'CAPACITY_BEFORE.json'"), m.SCRIPT.index("Get-CimInstance"))
        self.assertIn("[IO.FileMode]::CreateNew", m.SCRIPT)
        self.assertIn("$stream.Flush($true)", m.SCRIPT)
        self.assertIn("$bytes.Length -gt 4096", m.SCRIPT)
        self.assertIn("Write-CapacityEvidence 'CAPACITY_AFTER.json'", m.SCRIPT)

    def test_complete_private_output_with_empty_stdout_can_succeed(self):
        folder = Path(tempfile.mkdtemp(prefix="tbpsr-capacity-contract-"))
        write_files(folder)
        value = m.private_result(folder, RUN, PID, 0)
        self.assertEqual(value["status"], "SUCCESS")
        self.assertTrue(value["scriptEntered"])

    def test_empty_or_partial_files_never_treat_exit_zero_as_capacity(self):
        for options in ({"before": False, "result": False, "after": False}, {"result": False, "after": False}, {"after": False}):
            folder = Path(tempfile.mkdtemp(prefix="tbpsr-capacity-contract-"))
            write_files(folder, **options)
            self.assertEqual(m.private_result(folder, RUN, PID, 0)["status"], "PRIVATE_OUTPUT_INCOMPLETE_UNKNOWN")

    def test_wrong_identity_or_oversize_is_rejected(self):
        folder = Path(tempfile.mkdtemp(prefix="tbpsr-capacity-contract-"))
        write_files(folder)
        with self.assertRaises(ValueError): m.private_result(folder, "other-run", PID, 0)
        with self.assertRaises(ValueError): m.private_result(folder, RUN, PID + 1, 0)
        large = Path(tempfile.mkdtemp(prefix="tbpsr-capacity-contract-"))
        (large / "CAPACITY_RESULT.json").write_bytes(b" " * 4097)
        with self.assertRaises(ValueError): m.private_result(large, RUN, PID, 0)

    def test_error_or_invalid_fields_cannot_become_success(self):
        for changes, code, expected in (({"status": "ERROR", "stage": "OS_RAM", "accessDenied": True}, 1, "DENIED"),
                                        ({"status": "ERROR", "stage": "OS_RAM", "accessDenied": False}, 1, "FAILED")):
            folder = Path(tempfile.mkdtemp(prefix="tbpsr-capacity-contract-"))
            write_files(folder, patch_result=changes)
            self.assertEqual(m.private_result(folder, RUN, PID, code)["status"], expected)
        for changes, code in (({"availableBytes": True}, 0), ({"commitLimitBytes": 0}, 0), ({"status": "ERROR"}, 0)):
            folder = Path(tempfile.mkdtemp(prefix="tbpsr-capacity-contract-"))
            write_files(folder, patch_result=changes)
            with self.assertRaises(ValueError): m.private_result(folder, RUN, PID, code)


if __name__ == "__main__":
    unittest.main()
