"""Inactive Next dispatcher. No host collector or execution override is bundled.

Imports are inert: Win32 calls occur only after an enabled profile, valid pins,
and a separately authorized live monitor pass. CLI has no fake-provider switch.
"""

import argparse
import ctypes as c
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import stat
import time

HERE = Path(__file__).absolute().parent
ROOT = HERE.parents[1]
RUN = re.compile(r"catalog-\d{14}\Z")
INPUTS = (
    "tools/local-review/catalog-next-profile.json",
    "tools/local-review/catalog-next-dispatcher.py",
    "tools/local-review/windows-catalog-job.py",
    "tools/local-review/catalog-next-child.mjs",
    "tools/local-review/catalog-next-entry.mjs",
    "tools/local-review/catalog-next-network.mjs",
    "tools/local-review/catalog-next-preparation.mjs",
    "tools/local-review/public-catalog-review.mjs",
    "tools/local-review/verify-local.mjs",
    "apps/public-web/node_modules/next/package.json",
)


def backend_module():
    spec = importlib.util.spec_from_file_location("catalog_windows_backend", HERE / "windows-catalog-job.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)  # definitions only, not WinDLL construction
    return module


backend = backend_module()


def profile_contract(profile):
    exact = {
        "nextVersion": "16.3.8", "maxProcesses": 3, "jobMemoryBytes": 2147483648,
        "requiredAvailableBytes": 3221225472, "reserveBytes": 1073741824,
        "minimumFreeCBytes": 12884901888, "minimumFreeDBytes": 10737418240,
        "baselineFreeDBytes": 19466752000, "maximumGrowthDBytes": 7516192768,
        "preparationSeconds": 30, "startupSeconds": 90, "cleanupSeconds": 60,
        "viewMaximumBytes": 4194304, "viewMaximumFiles": 200,
    }
    if any(type(profile.get(key)) is not type(value) or profile.get(key) != value for key, value in exact.items()):
        raise ValueError("PROFILE_CONTRACT_CHANGED")


def host_gate(profile, run, monitor, phase, wall):
    profile_contract(profile)
    if profile.get("executionEnabled") is not True or not callable(monitor):
        raise ValueError("HOST_MONITOR_UNBOUND")
    h = monitor(phase)  # no actual implementation/default or alternate RAM API
    integer_fields = ("capturedAt", "availableBytes", "freeCBytes", "freeDBytes")
    if (not isinstance(h, dict) or h.get("run") != run or
            any(type(h.get(key)) is not int or h[key] < 0 for key in integer_fields)):
        raise ValueError("HOST_SAMPLE_INVALID")
    ratio = h.get("committedRatio")
    if type(ratio) not in (int, float) or not math.isfinite(ratio) or not 0 <= ratio < 0.9:
        raise ValueError("HOST_COMMITTED_REJECTED")
    required = profile["requiredAvailableBytes"] if phase == "PREFLIGHT" else profile["reserveBytes"]
    if (not 0 <= int(wall() * 1000) - h["capturedAt"] <= 5000 or
            h["availableBytes"] < required or h["freeCBytes"] < profile["minimumFreeCBytes"] or
            h["freeDBytes"] < profile["minimumFreeDBytes"] or
            max(0, profile["baselineFreeDBytes"] - h["freeDBytes"]) + profile["viewMaximumBytes"] > profile["maximumGrowthDBytes"]):
        raise ValueError("HOST_CAPACITY_REJECTED")
    return h


def bound_input(relative):
    # Inspect links lexically before following: no probing an escaped target.
    parts, current, links = list(Path(relative).parts), ROOT, 0
    while parts:
        current = current / parts.pop(0)
        metadata = current.lstat()  # errors propagate; denial never means absent
        if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & 0x400:
            links += 1
            if links > 16:
                raise ValueError("INPUT_LINK_DEPTH")
            target = Path(os.path.abspath(current.parent / os.readlink(current)))
            try:
                target_parts = list(target.relative_to(ROOT).parts)
            except ValueError:
                raise ValueError("INPUT_LINK_ESCAPE") from None
            parts, current = target_parts + parts, ROOT
    return current


def check_pins():
    manifest = json.loads((HERE / "catalog-next-inputs.json").read_text(encoding="utf8"))
    if set(manifest) != set(INPUTS):
        raise ValueError("INPUT_INVENTORY_CHANGED")
    for relative in INPUTS:
        expected = manifest[relative]
        if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
            raise ValueError("INPUT_PIN_INVALID")
        if hashlib.sha256(bound_input(relative).read_bytes()).hexdigest() != expected:
            raise ValueError("INPUT_PIN_CHANGED")


def view_target_absent(run):
    for parent in (ROOT / ".local", ROOT / ".local" / "local-review"):
        try:
            metadata = parent.lstat()
        except FileNotFoundError:
            return
        if not stat.S_ISDIR(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & 0x400:
            raise ValueError("VIEW_PARENT_REPARSE_REJECTED")
    try:
        (ROOT / ".local" / "local-review" / run).lstat()
    except FileNotFoundError:
        return
    raise ValueError("VIEW_TARGET_EXISTS")


class NextJob(backend.WindowsJob):
    def create_next(self, profile, preparation_wall, overall_wall):
        profile_contract(profile)
        if profile.get("executionEnabled") is not True:
            raise ValueError("EXECUTION_DISABLED")
        self.preparation_wall, self.overall_wall = preparation_wall, overall_wall
        super().create(node=True)
        limits = backend.ExtendedLimits()
        limits.basic.flags = 0x8 | 0x2000 | 0x200  # ACTIVE_PROCESS, KILL_ON_CLOSE, JOB_MEMORY
        limits.basic.active_limit = profile["maxProcesses"]
        limits.job_memory = profile["jobMemoryBytes"]
        backend.checked(self.k.SetInformationJobObject(self.job, 9, c.byref(limits), c.sizeof(limits)), "SET_NEXT_JOB_LIMITS")

    def _node_context(self, journal, deadline):
        executable = r"C:\nvm4w\nodejs\node.exe"
        guard = (HERE / "catalog-next-network.mjs").as_uri()
        environment = {
            "NODE_ENV": "development", "INTERNAL_API_BASE": "http://127.0.0.1:4312",
            "TBPSR_PUBLIC_CATALOG_REVIEW_RUN": self.run, "NEXT_TELEMETRY_DISABLED": "1",
            "NEXT_DISABLE_SWC_WASM": "1", "NEXT_PRIVATE_OUTPUT_TRACE_ROOT": str(ROOT),
            "NODE_OPTIONS": "--max-old-space-size=512 --import=" + json.dumps(guard),
        }
        arguments = [executable, str(HERE / "catalog-next-child.mjs"), "--run", self.run,
                     "--journal", str(journal), "--preparation-deadline", str(int(self.preparation_wall * 1000)),
                     "--overall-deadline", str(int(self.overall_wall * 1000))]
        return executable, arguments, environment


def read_journal(path, run, pid):
    try:
        with path.open("rb") as source:
            raw = source.read(16385)
    except FileNotFoundError:
        return []
    if len(raw) > 16384:
        raise ValueError("JOURNAL_CAP")
    # A not-yet-flushed final record is not parsed as a corrupt complete line.
    lines = raw.split(b"\n")[:-1]
    result = [json.loads(line) for line in lines if line]
    if any(row.get("run") != run or row.get("pid") != pid for row in result):
        raise ValueError("JOURNAL_IDENTITY_CHANGED")
    return result


def dispatch(run, *, profile=None, monitor=None, job_factory=NextJob, clock=time.monotonic,
             wall=time.time, sleep=time.sleep, pins=check_pins, output=None, probe=backend.listener):
    started = clock()
    entry_wall = wall()
    receipt = {"run": run, "stage": "PROFILE", "outcome": "BLOCKED", "attemptConsumed": False,
               "nextStarted": False, "pass": False, "gracefulRequested": False,
               "forcedTerminationInvoked": False, "postActive": None, "handlesClosed": False,
               "portsClosed": False, "actualExitCode": None, "killOnClosePotential": False}
    receipt.update(entryEpochMs=int(entry_wall * 1000), preparationMaximumSeconds=30,
                   startupMaximumSeconds=90, cleanupMaximumSeconds=60, overallMaximumSeconds=180,
                   monitorIntervalSeconds=1)
    job = None
    target = None
    cleanup_deadline = started + 180
    next_monitor_due = started
    try:
        if profile is None:
            profile = json.loads((HERE / "catalog-next-profile.json").read_text(encoding="utf8"))
        if not RUN.fullmatch(run):
            raise ValueError("INVALID_RUN")
        host_gate(profile, run, monitor, "PREFLIGHT", wall)
        next_monitor_due = clock() + 1
        receipt["stage"] = "PINS"
        pins()
        receipt["stage"] = "PORT_PREFLIGHT"
        for port in backend.PORTS:
            probe(port).close()
        target = output or ROOT.parent / "hasil-uji" / ("catalog-next-" + run)
        view_target_absent(run)
        if clock() >= started + 30:
            raise ValueError("PREPARATION_DEADLINE")
        if clock() >= next_monitor_due:
            host_gate(profile, run, monitor, "PREFLIGHT", wall)
        target.mkdir()  # no overwrite; partial output retained on all outcomes
        receipt["attemptConsumed"] = True
        journal = target / "child.jsonl"
        receipt["stage"] = "LAUNCH"
        job = job_factory(run)
        job.create_next(profile, wall() + max(0, started + 30 - clock()), wall() + max(0, started + 180 - clock()))
        receipt.update(configuredProcessLimit=profile["maxProcesses"], configuredJobMemoryBytes=profile["jobMemoryBytes"])
        receipt["jobIdentity"] = job.identity
        job.launch_synthetic(journal, wall() + max(0, started + 30 - clock()), node=True)
        receipt.update(nextStarted=True, pid=job.pid, membershipVerified=True, outcome="UNVERIFIED")
        deadline, phase = started + 30, "PREPARATION"
        receipt["stage"] = phase
        next_monitor_due = clock()  # sample once immediately after allocation
        while clock() < deadline:
            active = job.snapshot()
            receipt["maxObservedActive"] = max(receipt.get("maxObservedActive", 0), active)
            if active > profile["maxProcesses"]:
                raise ValueError("OWNED_PROCESS_CAP")
            if clock() >= next_monitor_due:
                host_gate(profile, run, monitor, "ACTIVE", wall)
                next_monitor_due = clock() + 1
            records = read_journal(journal, run, job.pid)
            failures = [row for row in records if row.get("stage") == "FAILURE"]
            if failures:
                receipt["childFailure"] = {key: failures[-1].get(key) for key in ("substage", "type", "code")}
                raise ValueError("CHILD_FAILURE")
            if phase == "PREPARATION" and any(row.get("stage") == "VIEW_READY" for row in records):
                phase, deadline = "STARTUP", min(clock() + 90, started + 120)
                receipt["stage"] = phase
                receipt["preparationSeconds"] = round(clock() - started, 3)
                receipt["startupDeadlineSeconds"] = round(deadline - started, 3)
            if any(row.get("stage") == "READY" for row in records):
                if phase != "STARTUP" or active < 1:
                    raise ValueError("READY_IDENTITY_OR_PHASE")
                receipt["ready"] = True
                break
            if job.wait(0):
                raise ValueError("ROOT_EXITED_BEFORE_READY")
            log = target / "node-output.log"
            if log.stat().st_size > 1048576:
                raise ValueError("PRIVATE_LOG_CAP")
            sleep(0.1)
        else:
            raise ValueError("PHASE_DEADLINE")
    except Exception as error:
        receipt["failure"] = safe_failure(receipt["stage"], error)
        receipt["ioFailure"] = isinstance(error, OSError) and (getattr(error, "winerror", None) == 1117 or error.errno == 5)
    finally:
        cleanup_started = clock()
        cleanup_deadline = min(cleanup_started + 60, started + 180)
        receipt["cleanupStartedSeconds"] = round(cleanup_started - started, 3)
        receipt["terminalStage"] = receipt["stage"]
        if job:
            receipt["stage"] = "CLEANUP"
            try:
                if job.process and not job.assigned:
                    job.unassigned_terminated = True
                    backend.checked(job.k.TerminateProcess(job.process, 1), "TERMINATE_UNASSIGNED_OWN_CHILD")
                elif job.process and not job.wait(0):
                    receipt["gracefulRequested"] = True
                    job.request_stop()
                    while clock() < cleanup_deadline - 5:
                        if job.wait(0) and job.snapshot() == 0:
                            break
                        if clock() >= next_monitor_due:
                            try:
                                host_gate(profile, run, monitor, "ACTIVE", wall)
                                next_monitor_due = clock() + 1
                            except Exception as error:
                                receipt["resourceFailureDuringCleanup"] = safe_failure("CLEANUP_MONITOR", error)
                                break  # no monitor retry; proceed only with owned cleanup
                        sleep(0.1)
                if job.assigned and job.snapshot() > 0:
                    job.terminate_once()  # at most once; never taskkill or PID adoption
                while clock() < cleanup_deadline - 2 and job.process:
                    if job.wait(0) and (not job.assigned or job.snapshot() == 0):
                        break
                    sleep(0.05)
                if job.process and job.wait(0):
                    receipt["actualExitCode"] = job.exit_code()
                receipt["postActive"] = job.snapshot() if job.job else None
                receipt["killOnClosePotential"] = receipt["postActive"] != 0
                if receipt["postActive"] == 0 and not receipt.get("ioFailure"):
                    final_records = read_journal(journal, run, job.pid)
                    receipt["childStopVerified"] = any(row.get("stage") == "STOPPED" and row.get("code") == 0 and
                                                       row.get("sdkClosed") is True and row.get("listenersClosed") is True
                                                       for row in final_records)
            except Exception as error:
                receipt["cleanupFailure"] = safe_failure("CLEANUP", error)
                receipt["killOnClosePotential"] = True
                if isinstance(error, OSError) and (getattr(error, "winerror", None) == 1117 or error.errno == 5):
                    receipt["ioFailure"] = True
            finally:
                receipt["forcedTerminationInvoked"] = job.forced
                receipt["unassignedTerminationInvoked"] = job.unassigned_terminated
                receipt["handlesClosed"] = job.close_handles()
            if receipt["postActive"] == 0 and receipt["handlesClosed"]:
                try:
                    for port in backend.PORTS:
                        probe(port).close()
                    receipt["portsClosed"] = True
                except Exception as error:
                    receipt["portFailure"] = safe_failure("PORT_VERIFY", error)
            verified = (receipt["actualExitCode"] is not None and receipt["postActive"] == 0 and
                        receipt["handlesClosed"] and receipt["portsClosed"] and not receipt["killOnClosePotential"])
            if verified:
                if job.forced or job.unassigned_terminated:
                    receipt["outcome"] = "FORCED_VERIFIED"
                else:
                    receipt["outcome"] = "NORMAL_VERIFIED" if receipt["actualExitCode"] == 0 and receipt.get("childStopVerified") else "STOPPED_VERIFIED"
            elif not job.process and receipt["postActive"] == 0 and receipt["handlesClosed"] and receipt["portsClosed"]:
                receipt["outcome"] = "NO_CHILD_CLEAN_VERIFIED"
            else:
                receipt["outcome"] = "UNVERIFIED"
            receipt["pass"] = bool(verified and receipt.get("ready") and receipt["actualExitCode"] == 0 and
                                   receipt["outcome"] == "NORMAL_VERIFIED" and "failure" not in receipt and
                                   "cleanupFailure" not in receipt and clock() <= cleanup_deadline)
        receipt["elapsedSeconds"] = round(clock() - started, 3)
        receipt["withinOverallDeadline"] = clock() <= started + 180
        receipt["reportOutsideLifecycle"] = True
        if not receipt["withinOverallDeadline"]:
            receipt["pass"] = False
        if target is not None and receipt["attemptConsumed"] and not receipt.get("ioFailure"):
            # No retry after an I/O write failure. A partial receipt remains evidence.
            with (target / "receipt.json").open("x", encoding="utf8") as destination:
                json.dump(receipt, destination, indent=2)
    return receipt


def safe_failure(stage, error):
    code = str(error) if type(error) is ValueError and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", str(error)) else None
    name = type(error).__name__
    names = {"ValueError", "TypeError", "OSError", "PermissionError", "FileNotFoundError", "FileExistsError", "TimeoutError", "NativeFailure", "JSONDecodeError"}
    native = isinstance(error, backend.NativeFailure)
    return {"stage": error.stage if native else stage, "type": name if name in names else "Exception", "code": code or "UNCLASSIFIED",
            "errno": getattr(error, "errno", None), "winerror": error.code if native else getattr(error, "winerror", None)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", required=True)
    args = parser.parse_args()
    receipt = dispatch(args.run)
    print(json.dumps(receipt))
    return 0 if receipt["pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
