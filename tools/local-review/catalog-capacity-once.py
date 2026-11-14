"""One explicitly authorized local CIM capacity attempt, five-second budget.

No alternate provider, elevation, settings change, retry, Next or listener.
The existing held-job backend owns only the PowerShell process it creates.
"""
import base64
import ctypes as c
import importlib.util
import json
from pathlib import Path
import re
import time
from datetime import datetime, timezone

HERE = Path(__file__).absolute().parent
spec = importlib.util.spec_from_file_location("capacity_owned_backend", HERE / "windows-catalog-job.py")
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)

SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Write-CapacityEvidence {
  param([string]$Name, $Value)
  if ($Name -notin @('CAPACITY_BEFORE.json','CAPACITY_RESULT.json','CAPACITY_AFTER.json')) { throw 'CAPACITY_FILE_NAME' }
  $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Compress))
  if ($bytes.Length -gt 4096) { throw 'CAPACITY_FILE_CAP' }
  $path = [IO.Path]::Combine($CapacityOutput, $Name)
  $stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) }
  finally { $stream.Dispose() }
}
$marker = [ordered]@{ schema='CAPACITY_MARKER_V1'; run=$CapacityRun; pid=$PID; stage='BEFORE_QUERY' }
try { Write-CapacityEvidence 'CAPACITY_BEFORE.json' $marker } catch { exit 4 }
$exitCode = 0
$stage = 'OS_RAM'
try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -Property FreePhysicalMemory -OperationTimeoutSec 2 -ErrorAction Stop
  $physicalFreeKiB = [long]$os.FreePhysicalMemory
  $stage = 'MEMORY_COMMIT'
  $memory = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Memory -Property AvailableBytes,CommittedBytes,CommitLimit -OperationTimeoutSec 1 -ErrorAction Stop
  $stage = 'DISK_CD'
  $disks = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID = 'C:' OR DeviceID = 'D:'" -Property DeviceID,FreeSpace -OperationTimeoutSec 1 -ErrorAction Stop)
  $c = @($disks | Where-Object { $_.DeviceID -eq 'C:' })
  $d = @($disks | Where-Object { $_.DeviceID -eq 'D:' })
  if ($c.Count -ne 1 -or $d.Count -ne 1 -or [long]$memory.CommitLimit -le 0) { throw 'CAPACITY_FIELDS_INCOMPLETE' }
  $result = [ordered]@{
    schema = 'CAPACITY_RESULT_V1'; run = $CapacityRun; pid = $PID
    status = 'OK'; stage = 'COMPLETE'; capturedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    physicalFreeKiB = $physicalFreeKiB
    availableBytes = [long]$memory.AvailableBytes
    committedBytes = [long]$memory.CommittedBytes; commitLimitBytes = [long]$memory.CommitLimit
    freeCBytes = [long]$c[0].FreeSpace; freeDBytes = [long]$d[0].FreeSpace
  }
} catch {
  $exception = $_.Exception
  $result = [ordered]@{
    schema = 'CAPACITY_RESULT_V1'; run = $CapacityRun; pid = $PID
    status = 'ERROR'; stage = $stage; errorType = $exception.GetType().FullName
    hresult = $exception.HResult; category = $_.CategoryInfo.Category.ToString()
    accessDenied = ($_.CategoryInfo.Category -eq 'PermissionDenied' -or $exception.Message -match 'Access.*denied|akses.*ditolak')
  }
  $exitCode = 1
}
try { Write-CapacityEvidence 'CAPACITY_RESULT.json' $result } catch { exit 3 }
$marker['stage'] = 'AFTER_QUERY'
$marker['status'] = $result.status
try { Write-CapacityEvidence 'CAPACITY_AFTER.json' $marker } catch { exit 5 }
exit $exitCode
"""

POWERSHELL = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"


def ps_literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def private_result(output, run, pid, exit_code):
    records = {}
    for name, schema in (("BEFORE", "CAPACITY_MARKER_V1"), ("RESULT", "CAPACITY_RESULT_V1"), ("AFTER", "CAPACITY_MARKER_V1")):
        try:
            with (output / ("CAPACITY_" + name + ".json")).open("rb") as source:
                raw = source.read(4097)
        except FileNotFoundError:
            continue
        if len(raw) > 4096:
            raise ValueError("CAPACITY_OUTPUT_CAP")
        row = json.loads(raw.decode("utf-8"))
        if not isinstance(row, dict) or row.get("schema") != schema or row.get("run") != run or type(row.get("pid")) is not int or row["pid"] != pid:
            raise ValueError("CAPACITY_OUTPUT_IDENTITY")
        records[name] = row
    before, result, after = (records.get(key) for key in ("BEFORE", "RESULT", "AFTER"))
    if (before and before.get("stage") != "BEFORE_QUERY") or (after and after.get("stage") != "AFTER_QUERY"):
        raise ValueError("CAPACITY_OUTPUT_STAGE")
    complete = bool(before and result and after and after.get("status") == result.get("status"))
    status = "PRIVATE_OUTPUT_INCOMPLETE_UNKNOWN"
    if complete:
        if exit_code == 0 and result.get("status") == "OK" and result.get("stage") == "COMPLETE":
            fields = ("capturedAt", "physicalFreeKiB", "availableBytes", "committedBytes", "commitLimitBytes", "freeCBytes", "freeDBytes")
            if not all(type(result.get(key)) is int and result[key] >= 0 for key in fields) or result["commitLimitBytes"] == 0:
                raise ValueError("CAPACITY_FIELDS_INVALID")
            status = "SUCCESS"
        elif exit_code == 1 and result.get("status") == "ERROR":
            status = "DENIED" if result.get("accessDenied") is True else "FAILED"
        else:
            raise ValueError("CAPACITY_EXIT_RESULT_MISMATCH")
    return {"status": status, "scriptEntered": bool(before), "privateEvidenceComplete": complete, "query": result}


class CapacityJob(backend.WindowsJob):
    def _creation_flags(self, executable):
        if executable.casefold() != POWERSHELL.casefold():
            raise ValueError("CAPACITY_EXECUTABLE_MISMATCH")
        self.k.GetConsoleMode.argtypes = [backend.w.HANDLE, c.POINTER(backend.w.DWORD)]
        self.k.GetConsoleMode.restype = backend.w.BOOL
        console = self.k.CreateFileW("CONOUT$", 0x80000000, 3, None, 3, 0, None)
        if not console or console == c.c_void_p(-1).value:
            raise backend.NativeFailure("EXISTING_PARENT_CONSOLE_OPEN", c.get_last_error())
        try:
            mode = backend.w.DWORD()
            available = bool(self.k.GetConsoleMode(console, c.byref(mode)))
            mode_error = 0 if available else c.get_last_error()
        finally:
            closed = bool(self.k.CloseHandle(console))
            self.console_close_failed = not closed
        if not closed:
            raise backend.NativeFailure("EXISTING_PARENT_CONSOLE_CLOSE", c.get_last_error())
        if not available:
            raise backend.NativeFailure("EXISTING_PARENT_CONSOLE_MODE", mode_error)
        self.console_proof = {"mode": "INHERIT_EXISTING", "queryHandleClosed": True,
                              "newConsoleAllocated": False, "bufferReadOrWritten": False}
        return super()._creation_flags(executable) & ~0x8

    def close_handles(self):
        # A failed console CloseHandle is not retried or silently marked closed.
        return super().close_handles() and not getattr(self, "console_close_failed", False)

    def _node_context(self, journal, deadline):
        expected = HERE.parents[2] / "hasil-uji" / ("catalog-capacity-" + self.run)
        if journal.parent != expected or not backend.RUN.fullmatch(self.run):
            raise ValueError("CAPACITY_OUTPUT_TARGET_MISMATCH")
        script = "$CapacityRun = " + ps_literal(self.run) + "\n$CapacityOutput = " + ps_literal(expected) + "\n" + SCRIPT
        encoded = base64.b64encode(script.encode("utf-16le")).decode("ascii")
        return POWERSHELL, [POWERSHELL, "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {}


def main():
    started = time.monotonic()
    run = "catalog-" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    output = HERE.parents[2] / "hasil-uji" / ("catalog-capacity-" + run)
    output.mkdir()  # retain; existing target is never overwritten
    receipt = {"run": run, "budgetSeconds": 5, "status": "UNVERIFIED", "stage": "CREATE_JOB",
               "forcedTerminationInvoked": False, "postActive": None, "handlesClosed": False}
    job = None
    try:
        job = CapacityJob(run)
        job.create(node=True)  # unchanged one-process limit; no Next cap activation
        receipt["jobIdentity"] = job.identity
        receipt["stage"] = "CAPACITY_QUERY"
        job.launch_synthetic(output / "unused-journal.jsonl", time.time() + 4, node=True)
        receipt.update(pid=job.pid, membershipVerified=True, console=job.console_proof)
        while time.monotonic() < started + 4:
            if job.wait(0): break
            time.sleep(0.025)
        else:
            receipt["status"] = "TIMEOUT"
        if job.wait(0):
            receipt["exitCode"] = job.exit_code()
            receipt.update(private_result(output, run, job.pid, receipt["exitCode"]))
    except Exception as error:
        receipt["error"] = {"type": type(error).__name__, "stage": getattr(error, "stage", receipt["stage"]),
                            "winerror": getattr(error, "code", getattr(error, "winerror", None)), "errno": getattr(error, "errno", None),
                            "code": str(error) if type(error) is ValueError and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", str(error)) else None}
        receipt["ioFailure"] = isinstance(error, OSError) and (getattr(error, "winerror", None) == 1117 or error.errno == 5)
    finally:
        if job:
            try:
                if job.process and not job.assigned:
                    receipt["unassignedTerminationInvoked"] = True
                    backend.checked(job.k.TerminateProcess(job.process, 1), "TERMINATE_UNASSIGNED_OWN_CHILD")
                elif job.assigned and job.snapshot() > 0:
                    job.terminate_once()
                if job.process:
                    job.wait(max(0, min(1000, int((started + 5 - time.monotonic()) * 1000))))
                    receipt["rootExited"] = job.wait(0)
                receipt["postActive"] = job.snapshot() if job.job else None
                receipt["forcedTerminationInvoked"] = job.forced
            except Exception as error:
                receipt["cleanupError"] = {"type": type(error).__name__, "stage": getattr(error, "stage", "CLEANUP"), "winerror": getattr(error, "code", None)}
            receipt["handlesClosed"] = job.close_handles()
        receipt["elapsedSeconds"] = round(time.monotonic() - started, 3)
        receipt["withinBudget"] = time.monotonic() <= started + 5
        receipt["cleanupVerified"] = bool((receipt.get("rootExited") or job and not job.process) and receipt["postActive"] == 0 and receipt["handlesClosed"])
        receipt["output"] = str(output)
        if not receipt.get("ioFailure"):
            (output / "receipt.json").write_text(json.dumps(receipt, indent=2), encoding="utf8")
        print(json.dumps(receipt))
    return 0 if receipt["status"] == "SUCCESS" and receipt["cleanupVerified"] and receipt["withinBudget"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
