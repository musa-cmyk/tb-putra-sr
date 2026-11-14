"""Inactive AUD01 Docker adapter. No subprocess/native calls on import.

Trusted composition must bind authority + current preflight verifier + live
monitor. There is no default collector, CLI activation, environment approval,
credential generation or generic command endpoint.
"""
import copy
import csv
import ctypes as c
import hashlib
import importlib.util
import io
import json
import math
import ntpath
from pathlib import Path
import re
import subprocess
import time
from types import MappingProxyType
import uuid

CLAM = "clamav/clamav@sha256:705e0723f02fc13bf6e5e8a8e13a8c44420acf5e7ed06dfa2197081da00c7a73"
ID = re.compile(r"[a-f0-9]{64}\Z")
RUN = re.compile(r"\d{17}_[a-f0-9]{6}\Z")


class ExecutorFailure(Exception):
    def __init__(self, stage):
        self.stage = stage
        super().__init__(stage)


class Gate:
    scope = 'AUD01_FULL_LAB'
    def __init__(self, profile=None, authority=None, preflight=None, monitor=None, clock=None):
        raw = copy.deepcopy(profile or {})
        self.p = MappingProxyType(raw)
        self.authority, self.preflight, self.monitor = authority, preflight, monitor
        self.clock = clock or (lambda: int(time.time() * 1000))
        self.profile_hash = hashlib.sha256(json.dumps(raw, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        self.validated_facts = None

    def check(self, cleanup=False):
        p, now = self.p, self.clock()
        if p.get('scope') not in (None, self.scope):
            raise ExecutorFailure('FULL_LAB_SCOPE_REQUIRED')
        if (p.get("executionEnabled") is not True or not callable(self.authority) or
                not callable(self.preflight) or (not cleanup and not callable(self.monitor))):
            raise ExecutorFailure("EXECUTION_DISABLED_OR_MONITOR_UNBOUND")
        if (not RUN.fullmatch(p.get("run", "")) or p.get("maxCliProcesses") != 1 or
                p.get("cliMemoryBytes") != 268435456 or p.get("maxContainers") != 2 or
                p.get("pgMemoryBytes") != 1073741824 or p.get("pgCpus") != 1 or
                not ID.fullmatch(p.get("dockerSha256", "")) or
                not re.fullmatch(r"postgres@sha256:[a-f0-9]{64}", p.get("pgImage", "")) or
                not re.fullmatch(r"npipe:////\./pipe/[A-Za-z0-9._-]{1,80}", p.get("endpoint", "")) or
                not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", p.get("definitionVolume", "")) or
                p.get("definitionFile") not in ("daily.cld", "daily.cvd")):
            raise ExecutorFailure("PROFILE_INVALID")
        root = ntpath.join(r"D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation\.local\aud01", p["run"], "private")
        if (p.get("privateRoot") != root or p.get("dockerConfig") != ntpath.join(root, "_docker-config") or
                not re.fullmatch(r"C:\\[^\r\n\x00]*\\docker\.exe", p.get("dockerExe", ""), re.I)):
            raise ExecutorFailure("PROFILE_PATH_MISMATCH")
        if (type(p.get("workDeadlineMs")) is not int or type(p.get("cleanupDeadlineMs")) is not int or
                not 0 < p["cleanupDeadlineMs"] - p["workDeadlineMs"] <= 120000):
            raise ExecutorFailure("DEADLINE_INVALID")
        remaining = p["cleanupDeadlineMs" if cleanup else "workDeadlineMs"] - now
        if remaining <= 0:
            raise ExecutorFailure("DEADLINE")
        # These hooks are trusted server composition, never client booleans or
        # saved scan metadata. Native providers must verify facts on invocation.
        if cleanup and self.validated_facts is None:
            raise ExecutorFailure("NO_OWNED_CLEANUP_AUTHORITY")
        if not cleanup and self.authority(self.profile_hash, False) is not True:
            raise ExecutorFailure("AUTHORITY_MISSING")
        facts = self.validated_facts if cleanup else self.preflight(self.profile_hash, False)
        if (not isinstance(facts, dict) or facts.get("profileHash") != self.profile_hash or
                facts.get("run") != p["run"] or facts.get("dockerSha256") != p["dockerSha256"] or
                facts.get("pgImage") != p["pgImage"] or facts.get("pgVersion") != "17.9" or
                facts.get("endpoint") != p["endpoint"] or facts.get("clamImage") != CLAM or
                facts.get("definitionVolume") != p["definitionVolume"] or
                facts.get("definitionFile") != p["definitionFile"] or
                facts.get("dockerContext") != "desktop-linux" or facts.get("isolatedConfig") is not True or
                facts.get("ownedInternalNetwork") != "tbpsr-aud01-" + p["run"] + "-internal" or
                type(facts.get("capturedAt")) is not int or (not cleanup and not 0 <= now - facts["capturedAt"] <= 5000)):
            raise ExecutorFailure("PREFLIGHT_UNVERIFIED")
        if not cleanup:
            sample = self.monitor()  # no collector/API fallback is implemented
            ratio = sample.get("committedRatio") if isinstance(sample, dict) else None
            if (not isinstance(sample, dict) or sample.get("run") != p["run"] or
                    type(sample.get("capturedAt")) is not int or not 0 <= now - sample["capturedAt"] <= 1000 or
                    type(sample.get("availableBytes")) is not int or sample["availableBytes"] < 8589934592 or
                    type(sample.get("freeDBytes")) is not int or sample["freeDBytes"] < 4294967296 or
                    type(ratio) not in (int, float) or not math.isfinite(ratio) or not 0 <= ratio < 0.9):
                raise ExecutorFailure("LIVE_CAPACITY_UNVERIFIED")
            self.validated_facts = copy.deepcopy(facts)
        return remaining


def native_job_factory(profile, argv):
    """Reuse existing Win32 ownership primitives; a bounded pipe replaces logs."""
    spec = importlib.util.spec_from_file_location("aud01_catalog_job", Path(__file__).with_name("windows-catalog-job.py"))
    b = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(b)  # definitions only

    class DockerJob(b.WindowsJob):
        def __init__(self):
            # The backend run format is an internal label, not a resource grant.
            super().__init__("catalog-" + profile["run"][:14])
            self.output_read = self.output_write = None
            self.k.PeekNamedPipe.argtypes = [b.w.HANDLE, b.w.LPVOID, b.w.DWORD, b.w.LPDWORD, b.w.LPDWORD, b.w.LPDWORD]
            self.k.PeekNamedPipe.restype = b.w.BOOL
            self.k.ReadFile.argtypes = [b.w.HANDLE, b.w.LPVOID, b.w.DWORD, b.w.LPDWORD, b.w.LPVOID]
            self.k.ReadFile.restype = b.w.BOOL

        def create_owned(self):
            super().create(node=True)
            limits = b.ExtendedLimits()
            limits.basic.flags = 0x8 | 0x2000 | 0x200
            limits.basic.active_limit = profile["maxCliProcesses"]
            limits.job_memory = profile["cliMemoryBytes"]
            b.checked(self.k.SetInformationJobObject(self.job, 9, c.byref(limits), c.sizeof(limits)), "SET_AUD01_CLI_LIMITS")

        def launch(self):
            size = c.c_size_t()
            self.k.InitializeProcThreadAttributeList(None, 1, 0, c.byref(size))
            if not 0 < size.value <= 65536:
                raise ExecutorFailure("ATTRIBUTE_SIZE")
            attributes = c.create_string_buffer(size.value)
            b.checked(self.k.InitializeProcThreadAttributeList(attributes, 1, 0, c.byref(size)), "INIT_ATTRIBUTES")
            try:
                sa = b.SecurityAttributes(c.sizeof(b.SecurityAttributes), None, True)
                child_input, parent_input, parent_output, child_output = (b.w.HANDLE() for _ in range(4))
                b.checked(self.k.CreatePipe(c.byref(child_input), c.byref(parent_input), c.byref(sa), 4096), "CREATE_STDIN_PIPE")
                self.child_input, self.stop_pipe = child_input.value, parent_input.value
                b.checked(self.k.SetHandleInformation(self.stop_pipe, 1, 0), "OWN_STDIN_WRITE")
                b.checked(self.k.CreatePipe(c.byref(parent_output), c.byref(child_output), c.byref(sa), 4096), "CREATE_OUTPUT_PIPE")
                self.output_read, self.output_write = parent_output.value, child_output.value
                b.checked(self.k.SetHandleInformation(self.output_read, 1, 0), "OWN_OUTPUT_READ")
                handles = (b.w.HANDLE * 2)(self.child_input, self.output_write)
                b.checked(self.k.UpdateProcThreadAttribute(attributes, 0, 0x20002, handles, c.sizeof(handles), None, None), "INHERIT_EXACT_STDIO")
                startup, info = b.StartupInfoEx(), b.ProcessInfo()
                startup.startup.cb, startup.attributes = c.sizeof(startup), c.cast(attributes, b.w.LPVOID)
                startup.startup.flags = 0x100
                startup.startup.stdin = self.child_input
                startup.startup.stdout = startup.startup.stderr = self.output_write
                command = c.create_unicode_buffer(subprocess.list2cmdline([profile["dockerExe"], *argv]))
                # Same reviewed detached mode for a non-PowerShell executable;
                # no shell, BREAKAWAY, alternate interpreter or broad inheritance.
                import os
                env = {key: value for key, value in os.environ.items() if key.upper() in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP"}}
                environment = c.create_unicode_buffer("\0".join(f"{k}={v}" for k, v in sorted(env.items())) + "\0\0")
                b.checked(self.k.CreateProcessW(profile["dockerExe"], command, None, None, True,
                          self._creation_flags(profile["dockerExe"]), environment, str(b.ROOT), c.byref(startup), c.byref(info)), "CREATE_SUSPENDED_DOCKER")
                self.process, self.thread, self.pid = info.process, info.thread, info.pid
                b.checked(self.k.AssignProcessToJobObject(self.job, self.process), "ASSIGN_DOCKER_JOB")
                self.assigned = True
                self.assert_membership()
                if self.k.ResumeThread(self.thread) == 0xFFFFFFFF:
                    raise ExecutorFailure("RESUME_DOCKER")
                self.resumed = True
            finally:
                self.k.DeleteProcThreadAttributeList(attributes)
                for name in ("child_input", "stop_pipe", "output_write", "thread"):
                    handle = getattr(self, name)
                    if handle:
                        b.checked(self.k.CloseHandle(handle), "CLOSE_PARENT_STDIO_COPY")
                        setattr(self, name, None)

        def read_available(self, maximum):
            available = b.w.DWORD()
            ok = self.k.PeekNamedPipe(self.output_read, None, 0, None, c.byref(available), None)
            if not ok and c.get_last_error() == 109:
                return b""
            b.checked(ok, "PEEK_OWNED_OUTPUT")
            length = min(maximum, int(available.value))
            if not length:
                return b""
            buffer, count = c.create_string_buffer(length), b.w.DWORD()
            b.checked(self.k.ReadFile(self.output_read, buffer, length, c.byref(count), None), "READ_OWNED_OUTPUT")
            return buffer.raw[:count.value]

        def terminate_unassigned(self):
            # Only our own suspended handle, never OpenProcess/adopted PID.
            if self.process and not self.assigned:
                self.unassigned_terminated = True
                b.checked(self.k.TerminateProcess(self.process, 1), "TERMINATE_OWN_SUSPENDED_CHILD")

        def close_handles(self):
            success = True
            for name in ("output_write", "output_read"):
                handle = getattr(self, name)
                if handle:
                    if self.k.CloseHandle(handle): setattr(self, name, None)
                    else: success = False
            return super().close_handles() and success

    return DockerJob()


class CommandRunner:
    def __init__(self, gate=None, job_factory=native_job_factory, sleep=time.sleep):
        self.gate, self.job_factory, self.sleep = gate, job_factory, sleep
        self.busy, self.receipts = False, []

    def run(self, argv, timeout_ms, cleanup=False, allowed_exit=(0,)):
        if self.gate is None or self.busy:
            raise ExecutorFailure("EXECUTION_DISABLED_OR_BUSY")
        if type(timeout_ms) is not int or not 0 < timeout_ms <= 90000:
            raise ExecutorFailure("TIMEOUT_INVALID")
        remaining = self.gate.check(cleanup)
        deadline = self.gate.clock() + min(timeout_ms, remaining)
        p = self.gate.p
        args = ["--config", p["dockerConfig"], "--host", p["endpoint"], *argv]
        if any(not isinstance(a, str) or any(char in a for char in "\r\n\x00") for a in args):
            raise ExecutorFailure("ARGV_INVALID")
        receipt = {"launched": False, "forcedTerminationInvoked": False, "activeAfter": None, "handlesClosed": False,
                   "exitCode": None, "outcome": "UNVERIFIED", "outputBytes": 0}
        job, output, failure = None, bytearray(), None
        self.busy = True
        try:
            job = self.job_factory(p, args)
            job.create_owned(); job.launch()
            receipt["launched"] = True
            while True:
                self.gate.check(cleanup)
                active = job.snapshot()
                if active > 1:
                    raise ExecutorFailure("OWNED_PROCESS_LIMIT")
                chunk = job.read_available(262145 - len(output))
                output.extend(chunk)
                if len(output) > 262144:
                    raise ExecutorFailure("OUTPUT_LIMIT")
                if job.wait(0) and active == 0:
                    # Drain buffered stdout/stderr after process exit, also bounded.
                    while chunk:
                        chunk = job.read_available(262145 - len(output)); output.extend(chunk)
                        if len(output) > 262144: raise ExecutorFailure("OUTPUT_LIMIT")
                    receipt["exitCode"] = job.exit_code()
                    break
                if self.gate.clock() >= deadline:
                    raise ExecutorFailure("COMMAND_DEADLINE")
                self.sleep(0.05)
        except Exception as error:
            failure = error
        finally:
            if job:
                try:
                    if not job.assigned: job.terminate_unassigned()
                    elif job.snapshot() > 0:
                        # CLI cancellation has no proved graceful protocol; report
                        # force honestly. Engine containers are not this job tree.
                        receipt["forcedTerminationInvoked"] = True
                        job.terminate_once()
                    while self.gate.clock() < self.gate.p["cleanupDeadlineMs"]:
                        if job.wait(0) and (not job.assigned or job.snapshot() == 0): break
                        self.sleep(0.05)
                    receipt["activeAfter"] = job.snapshot() if job.job else None
                except Exception:
                    pass
                finally:
                    receipt["forcedTerminationInvoked"] |= bool(job.forced)
                    try: receipt["handlesClosed"] = job.close_handles()
                    except Exception: receipt["handlesClosed"] = False
            receipt["outputBytes"] = len(output)
            if receipt["forcedTerminationInvoked"]: receipt["outcome"] = "FORCED"
            elif receipt["activeAfter"] == 0 and receipt["handlesClosed"] and receipt["exitCode"] in allowed_exit and failure is None:
                receipt["outcome"] = "NORMAL"
            self.receipts.append(receipt.copy())
            self.busy = False
        if failure or receipt["outcome"] != "NORMAL":
            raise ExecutorFailure(getattr(failure, "stage", "COMMAND_UNVERIFIED")) from None
        try: return output.decode("utf-8-sig", errors="strict")
        except UnicodeError: raise ExecutorFailure("OUTPUT_ENCODING") from None


class DockerDriver:
    def __init__(self, runner=None, credential_lease=None, port_probe=None):
        self.runner, self.credential_lease, self.port_probe = runner, credential_lease, port_probe
        self.owned, self.pending, self.forced, self.force_attempted = {}, set(), {}, set()
        self.ports = {}
        self.scan_busy = False

    def call(self, argv, timeout=30000, cleanup=False, allowed_exit=(0,)):
        if self.runner is None: raise ExecutorFailure("EXECUTION_DISABLED")
        return self.runner.run(argv, timeout, cleanup, allowed_exit)

    def target(self):
        if self.runner is None: raise ExecutorFailure("EXECUTION_DISABLED")
        p = self.runner.gate.p; run = p["run"]
        return p, {"run": run, "purpose": "aud01-inventory", "database": "tbpsr_aud01_" + run,
                   "name": "tbpsr-aud01-pg-" + run, "volume": "tbpsr-aud01-" + run + "-data"}

    def phase_budget(self, milliseconds, cleanup=False):
        if type(milliseconds) is not int or not 0 < milliseconds <= 90000:
            raise ExecutorFailure("TIMEOUT_INVALID")
        end = self.runner.gate.clock() + min(milliseconds, self.runner.gate.check(cleanup))
        def remaining():
            value = end - self.runner.gate.clock()
            if value <= 0: raise ExecutorFailure("PHASE_DEADLINE")
            return min(value, self.runner.gate.check(cleanup))
        return remaining

    def inspect(self, resource, timeout=30000, cleanup=False):
        if not ID.fullmatch(resource): raise ExecutorFailure("RESOURCE_ID_INVALID")
        expected = self.owned.get(resource)
        if not expected: raise ExecutorFailure("OWNERSHIP_UNVERIFIED")
        # Filter before returning; never serialize Config.Env/command/secret.
        template = '{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"running":{{json .State.Running}},"exitCode":{{json .State.ExitCode}},"oom":{{json .State.OOMKilled}},"labels":{{json .Config.Labels}},"mounts":{{json .Mounts}},"ports":{{json .NetworkSettings.Ports}}}'
        value = json.loads(self.call(["inspect", "--type", "container", "--format", template, resource], timeout, cleanup))
        expected = self.owned.get(resource)
        if not expected or value["id"] != resource or value["name"] != "/" + expected["name"]:
            raise ExecutorFailure("OWNERSHIP_UNVERIFIED")
        labels = value.get("labels") or {}
        if labels.get("tbpsr.run") != expected["run"] or labels.get("tbpsr.purpose") != expected["purpose"]:
            raise ExecutorFailure("OWNERSHIP_UNVERIFIED")
        # Docker .Image is a config ID, not a manifest RepoDigest. The trusted
        # preflight resolves and binds this config ID to the pinned RepoDigest.
        facts = self.runner.gate.validated_facts
        if not facts: raise ExecutorFailure("PREFLIGHT_UNVERIFIED")
        expected_config = facts.get("clamConfigId" if expected["image"] == CLAM else "pgConfigId")
        if not expected_config or value["image"] != expected_config:
            raise ExecutorFailure("IMAGE_ID_MISMATCH")
        if expected["dataVolume"]:
            mounts = [m for m in value["mounts"] if m.get("Destination") == "/var/lib/postgresql/data"]
            if len(mounts) != 1 or mounts[0].get("Name") != expected["dataVolume"]:
                raise ExecutorFailure("VOLUME_MISMATCH")
            if value["running"]:
                ports = (value.get("ports") or {}).get("5432/tcp")
                if (not isinstance(ports, list) or len(ports) != 1 or ports[0].get("HostIp") != "127.0.0.1" or
                        not re.fullmatch(r"[0-9]{1,5}", ports[0].get("HostPort", "")) or not 0 < int(ports[0]["HostPort"]) <= 65535):
                    raise ExecutorFailure("LOOPBACK_PORT_UNVERIFIED")
                port = int(ports[0]["HostPort"])
                if resource in self.ports and self.ports[resource] != port: raise ExecutorFailure("PORT_CHANGED")
                self.ports[resource] = port
        for mount in expected.get("mounts", []):
            found = [m for m in value["mounts"] if m.get("Destination") == mount["destination"]]
            if (len(found) != 1 or found[0].get("Type") != mount["type"] or
                    found[0].get("RW") is not mount["writable"] or
                    (mount["type"] == "volume" and found[0].get("Name") != mount["source"]) or
                    (mount["type"] == "bind" and ntpath.normcase(found[0].get("Source", "")) != ntpath.normcase(mount["source"]))):
                raise ExecutorFailure("MOUNT_MISMATCH")
        result = {k: expected[k] for k in ("id", "name", "image", "run", "purpose", "dataVolume")} | {"running": value["running"], "exitCode": value["exitCode"],
                             "forced": True if value["oom"] or value["exitCode"] == 137 else self.forced.get(resource, False)}
        if type(result["running"]) is not bool or type(result["exitCode"]) is not int:
            raise ExecutorFailure("INSPECT_SHAPE")
        return result

    def create(self, name, image, volume, args, timeout, command=(), mounts=(), cleanup=False):
        p, target = self.target()
        if name in self.pending or any(r["name"] == name for r in self.owned.values()) or len(self.owned) >= 8:
            raise ExecutorFailure("CONTAINER_LIMIT_OR_CONSUMED")
        if sum(self.inspect(resource, timeout, cleanup)["running"] for resource in self.owned) >= p["maxContainers"]:
            raise ExecutorFailure("ACTIVE_CONTAINER_LIMIT")
        self.pending.add(name)  # retained if create result is uncertain; no retry
        output = self.call(["create", "--pull", "never", "--name", name,
                            "--label", "tbpsr.run=" + p["run"], "--label", "tbpsr.purpose=aud01-inventory", *args, image, *command], timeout, cleanup).strip()
        if not ID.fullmatch(output): raise ExecutorFailure("CREATE_RESULT_UNKNOWN")
        self.owned[output] = {"id": output, "name": name, "image": image, "run": p["run"],
                              "purpose": "aud01-inventory", "dataVolume": volume, "mounts": list(mounts), "running": False, "exitCode": 0, "forced": False}
        self.pending.remove(name)
        return output

    def start_postgres(self, spec):
        p, t = self.target()
        required = {"name": t["name"], "database": t["database"], "sourceImage": "postgres:17.9-bookworm",
                    "image": p["pgImage"], "dataVolume": t["volume"], "run": t["run"], "purpose": t["purpose"],
                    "publish": "127.0.0.1::5432", "pull": "never", "adoptExisting": False,
                    "memoryBytes": p["pgMemoryBytes"], "cpus": p["pgCpus"]}
        if any(spec.get(k) != v or type(spec.get(k)) is not type(v) for k, v in required.items()) or not callable(self.credential_lease):
            raise ExecutorFailure("PG_SPEC_OR_SECRET_UNBOUND")
        budget = self.phase_budget(spec["timeoutMs"])
        lease = self.credential_lease()  # separately authorized, no password read here
        try:
            lease.assert_stable()
            expected = ntpath.join(p["privateRoot"], "_credentials", "postgres.env")
            if lease.native_path != expected: raise ExecutorFailure("SECRET_LEASE_PATH")
            resource = self.create(t["name"], p["pgImage"], t["volume"], [
                "--network", "tbpsr-aud01-" + p["run"] + "-internal", "--publish", "127.0.0.1::5432",
                "--memory", str(p["pgMemoryBytes"]), "--cpus", "1", "--env-file", expected,
                "--env", "POSTGRES_DB=" + t["database"], "--mount", "type=volume,src=" + t["volume"] + ",dst=/var/lib/postgresql/data"], budget(),
                mounts=[{"destination": "/var/lib/postgresql/data", "type": "volume", "source": t["volume"], "writable": True}])
            lease.assert_stable()
            self.call(["start", resource], budget())
            return self.inspect(resource, budget())
        finally: lease.close()

    def scan(self, spec, file):
        p, t = self.target()
        prefix = "tbpsr-aud01-scan-" + p["run"] + "-"
        if self.scan_busy or not spec.get("name", "").startswith(prefix): raise ExecutorFailure("SCANNER_BUSY_OR_NAME")
        try: uuid.UUID(spec["name"][len(prefix):])
        except (ValueError, KeyError): raise ExecutorFailure("SCANNER_NAME") from None
        required = {"image": CLAM, "run": t["run"], "purpose": t["purpose"], "definitionVolume": p["definitionVolume"],
                    "network": "none", "readOnly": True, "capDrop": "ALL", "pull": "never", "adoptExisting": False,
                    "memoryBytes": 4294967296, "cpus": 1, "maxOutputBytes": 262144}
        if any(spec.get(k) != v or type(spec.get(k)) is not type(v) for k, v in required.items()) or file.mode != "READ":
            raise ExecutorFailure("SCANNER_SPEC")
        self.scan_busy = True
        try:
            budget = self.phase_budget(spec["timeoutMs"])
            file.assert_stable()
            path = file.native_path
            if path != spec.get("file") or any(x in path for x in ",\r\n\x00"): raise ExecutorFailure("SCAN_PATH")
            before = file.read_bounded(1048577)
            try:
                decoded = before.decode("utf-8-sig", errors="strict")
                rows = csv.reader(io.StringIO(decoded), strict=True)
                header = next(rows)
                if "\x00" in decoded or len(header) < 2 or any(len(row) != len(header) for row in rows):
                    raise ValueError()
            except (UnicodeError, csv.Error, StopIteration, ValueError): raise ExecutorFailure("CSV_MIME_UNVERIFIED") from None
            script = "sigtool --info /var/lib/clamav/" + p["definitionFile"] + "; clamscan --version; clamscan --alert-exceeds-max=yes --max-filesize=1M --max-scansize=2M --max-recursion=4 /source.bin"
            resource = self.create(spec["name"], CLAM, None, ["--network", "none", "--read-only", "--cap-drop", "ALL",
                "--memory", "4294967296", "--cpus", "1", "--tmpfs", "/tmp:rw,noexec,nosuid,size=67108864",
                "--mount", "type=volume,src=" + p["definitionVolume"] + ",dst=/var/lib/clamav,readonly",
                "--mount", "type=bind,src=" + path + ",dst=/source.bin,readonly",
                "--entrypoint", "/bin/sh"], budget(), command=["-ec", script], mounts=[
                    {"destination": "/var/lib/clamav", "type": "volume", "source": p["definitionVolume"], "writable": False},
                    {"destination": "/source.bin", "type": "bind", "source": path, "writable": False}])
            output = self.call(["start", "--attach", resource], budget())
            state = self.inspect(resource, budget())
            file.assert_stable()
            if file.read_bounded(1048577) != before: raise ExecutorFailure("SCAN_BYTES_CHANGED")
            return {"container": state, "stdout": output, "stderr": "", "receiptId": str(uuid.uuid4()), "detectedMime": "text/csv"}
        finally: self.scan_busy = False

    def stop(self, resource, grace, timeout):
        if type(grace) is not int or not 0 < grace <= 5: raise ExecutorFailure("GRACE_INVALID")
        budget = self.phase_budget(timeout, True)
        state = self.inspect(resource, budget(), True)
        if state["running"]:
            if state["dataVolume"]:
                try:
                    self.call(["exec", "--user", "postgres", resource, "pg_ctl", "-D", "/var/lib/postgresql/data", "-m", "fast", "-w", "-t", str(grace), "stop"], min(budget(), grace * 1000), True)
                    state = self.inspect(resource, budget(), True)
                except ExecutorFailure:
                    state = self.inspect(resource, budget(), True)  # inspect uncertain stop, never retry command
            if state["running"]:
                if resource in self.force_attempted: raise ExecutorFailure("FORCE_ALREADY_INVOKED")
                self.force_attempted.add(resource)
                before = len(self.runner.receipts)
                try:
                    self.call(["kill", "--signal", "KILL", resource], budget(), True)
                    self.forced[resource] = True
                except ExecutorFailure:
                    receipt = self.runner.receipts[-1] if len(self.runner.receipts) > before else {}
                    self.forced[resource] = None if receipt.get("launched") else False
                    return {"forced": self.forced[resource]}
        return {"forced": self.forced.get(resource, state["forced"])}

    def postgres_shutdown_evidence(self, resource, timeout):
        budget = self.phase_budget(timeout, True)
        state = self.inspect(resource, budget(), True)
        if state["running"] or state["exitCode"] != 0 or state["forced"] or not state["dataVolume"]:
            return {"controlClean": False, "portClosed": None}
        # Separate retained, owned read-only control reader. No PG startup.
        # It is a declared resource in the inactive profile, not an implicit
        # reuse of the scanner/PRINT process grant.
        p, target = self.target()
        name = "tbpsr-aud01-control-" + p["run"] + "-" + str(uuid.uuid4())
        control = self.create(name, p["pgImage"], None, ["--network", "none", "--read-only", "--cap-drop", "ALL",
            "--memory", "268435456", "--cpus", "1", "--mount", "type=volume,src=" + target["volume"] + ",dst=/data,readonly",
            "--user", "postgres", "--entrypoint", "pg_controldata"], budget(), command=["-D", "/data"],
            mounts=[{"destination": "/data", "type": "volume", "source": target["volume"], "writable": False}], cleanup=True)
        try:
            output = self.call(["start", "--attach", control], budget(), True)
            actual = self.inspect(control, budget(), True)
            clean = not actual["running"] and actual["exitCode"] == 0 and actual["forced"] is False and bool(re.search(r"^Database cluster state:\s+shut down\s*$", output, re.M))
            return {"controlClean": clean, "portClosed": self.closed_port(resource, budget())}
        finally:
            actual = self.inspect(control, budget(), True)
            if actual["running"]: self.stop(control, 1, budget())

    def closed_port(self, resource, timeout):
        self.runner.gate.check(True)
        if resource not in self.ports: return None
        if callable(self.port_probe): return self.port_probe(resource, timeout)
        # Only the actual published loopback port captured from this owned PG.
        import socket
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.settimeout(min(timeout / 1000, 5))
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            try: probe.bind(("127.0.0.1", self.ports[resource]))
            except OSError as error:
                if getattr(error, "winerror", None) == 10048: return False
                return None  # permission/error does not mean a free port
        return True
