"""Bounded Win32 ownership/listener proof. No Next, browser, HTTP or business data.

The Job Object backend is native. The existing JS catalog plan remains disabled
until its HTTP/Next binding and Next exit behavior have independent evidence.
"""

import argparse
import ctypes as c
from ctypes import wintypes as w
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time
import uuid

PORTS = (4311, 4312)
RUN = re.compile(r"catalog-\d{14}\Z")
ROOT = Path(__file__).absolute().parents[2]


class SecurityAttributes(c.Structure):
    _fields_ = [("length", w.DWORD), ("descriptor", w.LPVOID), ("inherit", w.BOOL)]


class StartupInfo(c.Structure):
    _fields_ = [
        ("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR),
        ("title", w.LPWSTR), ("x", w.DWORD), ("y", w.DWORD),
        ("xsize", w.DWORD), ("ysize", w.DWORD), ("xchars", w.DWORD),
        ("ychars", w.DWORD), ("fill", w.DWORD), ("flags", w.DWORD),
        ("show", w.WORD), ("reserved_bytes", w.WORD), ("reserved_ptr", w.LPBYTE),
        ("stdin", w.HANDLE), ("stdout", w.HANDLE), ("stderr", w.HANDLE),
    ]


class StartupInfoEx(c.Structure):
    _fields_ = [("startup", StartupInfo), ("attributes", w.LPVOID)]


class ProcessInfo(c.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


class BasicLimits(c.Structure):
    _fields_ = [
        ("process_time", c.c_int64), ("job_time", c.c_int64), ("flags", w.DWORD),
        ("min_working", c.c_size_t), ("max_working", c.c_size_t),
        ("active_limit", w.DWORD), ("affinity", c.c_size_t),
        ("priority", w.DWORD), ("scheduling", w.DWORD),
    ]


class IoCounters(c.Structure):
    _fields_ = [(name, c.c_uint64) for name in ("read_ops", "write_ops", "other_ops", "read_bytes", "write_bytes", "other_bytes")]


class ExtendedLimits(c.Structure):
    _fields_ = [("basic", BasicLimits), ("io", IoCounters), ("process_memory", c.c_size_t),
                ("job_memory", c.c_size_t), ("peak_process", c.c_size_t), ("peak_job", c.c_size_t)]


class Accounting(c.Structure):
    _fields_ = [(name, c.c_int64) for name in ("user", "kernel", "period_user", "period_kernel")] + [
        (name, w.DWORD) for name in ("page_faults", "total", "active", "terminated")]


class NativeFailure(Exception):
    def __init__(self, stage, code):
        self.stage, self.code = stage, int(code)
        super().__init__(stage)


def checked(ok, stage):
    if not ok:
        raise NativeFailure(stage, c.get_last_error())


class WindowsJob:
    """Owns only handles it creates. Never opens/adopts a PID or breaks host jobs."""

    def __init__(self, run):
        if os.name != "nt" or c.sizeof(c.c_void_p) != 8 or not RUN.fullmatch(run):
            raise ValueError("UNSUPPORTED_PLATFORM_OR_RUN")
        if (c.sizeof(StartupInfo), c.sizeof(StartupInfoEx), c.sizeof(ExtendedLimits), c.sizeof(Accounting)) != (104, 112, 144, 48):
            raise ValueError("WIN64_STRUCT_LAYOUT_MISMATCH")
        self.run, self.identity = run, str(uuid.uuid4())
        self.job = self.event = self.process = self.thread = None
        self.stop_pipe = self.child_input = self.log = None
        self.pid, self.assigned, self.resumed, self.forced = None, False, False, False
        self.unassigned_terminated = False
        self.k = c.WinDLL("kernel32", use_last_error=True)
        signatures = {
            "CreateJobObjectW": ([w.LPVOID, w.LPCWSTR], w.HANDLE),
            "SetInformationJobObject": ([w.HANDLE, c.c_int, w.LPVOID, w.DWORD], w.BOOL),
            "QueryInformationJobObject": ([w.HANDLE, c.c_int, w.LPVOID, w.DWORD, w.LPDWORD], w.BOOL),
            "CreateEventW": ([c.POINTER(SecurityAttributes), w.BOOL, w.BOOL, w.LPCWSTR], w.HANDLE),
            "SetEvent": ([w.HANDLE], w.BOOL),
            "CloseHandle": ([w.HANDLE], w.BOOL),
            "CreatePipe": ([c.POINTER(w.HANDLE), c.POINTER(w.HANDLE), c.POINTER(SecurityAttributes), w.DWORD], w.BOOL),
            "SetHandleInformation": ([w.HANDLE, w.DWORD, w.DWORD], w.BOOL),
            "CreateFileW": ([w.LPCWSTR, w.DWORD, w.DWORD, c.POINTER(SecurityAttributes), w.DWORD, w.DWORD, w.HANDLE], w.HANDLE),
            "WriteFile": ([w.HANDLE, w.LPCVOID, w.DWORD, w.LPDWORD, w.LPVOID], w.BOOL),
            "InitializeProcThreadAttributeList": ([w.LPVOID, w.DWORD, w.DWORD, c.POINTER(c.c_size_t)], w.BOOL),
            "UpdateProcThreadAttribute": ([w.LPVOID, w.DWORD, c.c_size_t, w.LPVOID, c.c_size_t, w.LPVOID, w.LPVOID], w.BOOL),
            "DeleteProcThreadAttributeList": ([w.LPVOID], None),
            "CreateProcessW": ([w.LPCWSTR, w.LPWSTR, w.LPVOID, w.LPVOID, w.BOOL, w.DWORD, w.LPVOID, w.LPCWSTR, c.POINTER(StartupInfoEx), c.POINTER(ProcessInfo)], w.BOOL),
            "AssignProcessToJobObject": ([w.HANDLE, w.HANDLE], w.BOOL),
            "IsProcessInJob": ([w.HANDLE, w.HANDLE, w.LPBOOL], w.BOOL),
            "ResumeThread": ([w.HANDLE], w.DWORD),
            "WaitForSingleObject": ([w.HANDLE, w.DWORD], w.DWORD),
            "GetExitCodeProcess": ([w.HANDLE, w.LPDWORD], w.BOOL),
            "TerminateJobObject": ([w.HANDLE, w.UINT], w.BOOL),
            "TerminateProcess": ([w.HANDLE, w.UINT], w.BOOL),
        }
        for name, (args, result) in signatures.items():
            function = getattr(self.k, name)
            function.argtypes, function.restype = args, result

    def create(self, node=False):
        self.job = self.k.CreateJobObjectW(None, None)
        checked(self.job, "CREATE_JOB")
        limits = ExtendedLimits()
        limits.basic.flags = 0x8 | 0x2000  # ACTIVE_PROCESS + KILL_ON_JOB_CLOSE
        limits.basic.active_limit = 1
        checked(self.k.SetInformationJobObject(self.job, 9, c.byref(limits), c.sizeof(limits)), "SET_JOB_LIMIT_ONE")
        if not node:
            attributes = SecurityAttributes(c.sizeof(SecurityAttributes), None, True)
            self.event = self.k.CreateEventW(c.byref(attributes), True, False, None)
            checked(self.event, "CREATE_OWNED_STOP_EVENT")

    def _node_context(self, journal, deadline):
        executable = r"C:\nvm4w\nodejs\node.exe"
        arguments = [executable, str(Path(__file__).with_name("catalog-http-child.mjs").absolute()), "--run", self.run, "--journal", str(journal), "--deadline", str(int(deadline * 1000))]
        return executable, arguments, {}

    def _creation_flags(self, executable):
        # Node/Python keep the proved detached mode. PowerShell may override
        # only after verifying an existing console; no blanket flag change.
        return 0x4 | 0x400 | 0x80000 | 0x8

    def launch_synthetic(self, journal, deadline, node=False):
        child_environment = {}
        size = c.c_size_t()
        self.k.InitializeProcThreadAttributeList(None, 1, 0, c.byref(size))
        if size.value == 0 or size.value > 65536:
            raise NativeFailure("ATTRIBUTE_SIZE", c.get_last_error())
        buffer = c.create_string_buffer(size.value)
        checked(self.k.InitializeProcThreadAttributeList(buffer, 1, 0, c.byref(size)), "INIT_ATTRIBUTES")
        try:
            startup = StartupInfoEx()
            if node:
                attributes = SecurityAttributes(c.sizeof(SecurityAttributes), None, True)
                read_pipe, write_pipe = w.HANDLE(), w.HANDLE()
                checked(self.k.CreatePipe(c.byref(read_pipe), c.byref(write_pipe), c.byref(attributes), 0), "CREATE_OWNED_STDIN")
                self.child_input, self.stop_pipe = read_pipe.value, write_pipe.value
                checked(self.k.SetHandleInformation(self.stop_pipe, 1, 0), "PARENT_STDIN_NOT_INHERITED")
                self.log = self.k.CreateFileW(str(journal.with_name("node-output.log")), 0x40000000, 1, c.byref(attributes), 1, 0x80, None)
                if self.log == c.c_void_p(-1).value:
                    self.log = None
                    raise NativeFailure("CREATE_RUN_LOG", c.get_last_error())
                handles = (w.HANDLE * 2)(self.child_input, self.log)
                startup.startup.flags = 0x100
                startup.startup.stdin, startup.startup.stdout, startup.startup.stderr = self.child_input, self.log, self.log
                executable, arguments, child_environment = self._node_context(journal, deadline)
            else:
                handles = (w.HANDLE * 1)(self.event)
                executable = sys.executable
                arguments = [sys.executable, "-I", "-B", str(Path(__file__).absolute()), "--child", "--run", self.run, "--event", str(self.event), "--journal", str(journal), "--child-deadline", str(deadline)]
            checked(self.k.UpdateProcThreadAttribute(buffer, 0, 0x20002, handles, c.sizeof(handles), None, None), "INHERIT_OWNED_HANDLES")
            startup.startup.cb, startup.attributes = c.sizeof(startup), c.cast(buffer, w.LPVOID)
            command = c.create_unicode_buffer(subprocess.list2cmdline(arguments))
            # Preserve the host's job boundary: no BREAKAWAY_FROM_JOB flag.
            flags = self._creation_flags(executable)
            allowed = {key: value for key, value in os.environ.items() if key.upper() in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP"}}
            allowed.update(child_environment)
            environment = c.create_unicode_buffer("\0".join(f"{key}={value}" for key, value in sorted(allowed.items())) + "\0\0")
            info = ProcessInfo()
            checked(self.k.CreateProcessW(executable, command, None, None, True, flags, environment, str(ROOT), c.byref(startup), c.byref(info)), "CREATE_SUSPENDED_CHILD")
            self.process, self.thread, self.pid = info.process, info.thread, info.pid
            checked(self.k.AssignProcessToJobObject(self.job, self.process), "ASSIGN_OWNED_CHILD")
            self.assigned = True
            self.assert_membership()
            if self.k.ResumeThread(self.thread) == 0xFFFFFFFF:
                raise NativeFailure("RESUME_CHILD", c.get_last_error())
            self.resumed = True
            checked(self.k.CloseHandle(self.thread), "CLOSE_THREAD")
            self.thread = None
        finally:
            self.k.DeleteProcThreadAttributeList(buffer)
            for name in ("child_input", "log"):
                handle = getattr(self, name)
                if handle:
                    checked(self.k.CloseHandle(handle), "CLOSE_PARENT_CHILD_STDIO_COPY")
                    setattr(self, name, None)

    def assert_membership(self):
        member = w.BOOL()
        checked(self.k.IsProcessInJob(self.process, self.job, c.byref(member)), "VERIFY_MEMBERSHIP")
        if not member.value:
            raise ValueError("OWNERSHIP_NOT_VERIFIED")

    def snapshot(self):
        # A terminated root may no longer be a live member; the held job handle
        # and membership verified before resume remain the ownership capability.
        if self.process and self.assigned and not self.wait(0):
            self.assert_membership()
        data = Accounting()
        checked(self.k.QueryInformationJobObject(self.job, 1, c.byref(data), c.sizeof(data), None), "QUERY_OWNED_JOB")
        return int(data.active)

    def wait(self, milliseconds):
        result = self.k.WaitForSingleObject(self.process, max(0, min(int(milliseconds), 5000)))
        if result not in (0, 258):
            raise NativeFailure("WAIT_OWNED_CHILD", c.get_last_error())
        return result == 0

    def exit_code(self):
        code = w.DWORD()
        checked(self.k.GetExitCodeProcess(self.process, c.byref(code)), "OWNED_EXIT_CODE")
        return int(code.value)

    def request_stop(self):
        self.assert_membership()
        if self.stop_pipe:
            message = (json.dumps({"op": "stop", "run": self.run}) + "\n").encode()
            written = w.DWORD()
            checked(self.k.WriteFile(self.stop_pipe, message, len(message), c.byref(written), None), "SIGNAL_OWNED_STDIN")
            if written.value != len(message):
                raise ValueError("PARTIAL_STOP_WRITE")
        else:
            checked(self.k.SetEvent(self.event), "SIGNAL_OWNED_STOP_EVENT")

    def terminate_once(self):
        if self.forced:
            raise ValueError("FORCE_ALREADY_INVOKED")
        if not self.job or not self.assigned:
            raise ValueError("OWNERSHIP_NOT_VERIFIED")
        # snapshot verifies a live root. If it exited, the originally assigned
        # held job handle still owns its descendants; never adopt a PID.
        if self.snapshot() > 0:
            self.forced = True
            checked(self.k.TerminateJobObject(self.job, 1), "TERMINATE_OWNED_JOB")

    def close_handles(self):
        errors = []
        for name in ("child_input", "log", "stop_pipe", "thread", "process", "event", "job"):
            handle = getattr(self, name)
            if handle:
                if not self.k.CloseHandle(handle):
                    errors.append(name)
                else:
                    setattr(self, name, None)
        return not errors


def listener(port, reuse=False):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR if reuse else socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind(("127.0.0.1", port))
        return sock
    except BaseException:
        sock.close()
        raise


def record(journal, value):
    line = json.dumps(value, separators=(",", ":")) + "\n"
    if len(line.encode()) > 4096 or (journal.exists() and journal.stat().st_size > 16384):
        raise ValueError("JOURNAL_CAP")
    with journal.open("a", encoding="utf8") as target:
        target.write(line)
        target.flush()
        os.fsync(target.fileno())


def child(args):
    api = WindowsJob(args.run)
    event, sockets, outcome = int(args.event), [], 1
    journal = Path(args.journal)
    stage, io_failed = "LISTEN", False
    try:
        for port in PORTS:
            sock = listener(port)
            sock.listen(1)
            sockets.append(sock)
        stage = "WRITE_READY"
        record(journal, {"stage": "READY", "run": args.run, "pid": os.getpid(), "ports": list(PORTS), "exclusive": True})
        stage = "WAIT_STOP"
        remaining = max(0, min(20000, int((args.child_deadline - time.time()) * 1000)))
        if api.k.WaitForSingleObject(event, remaining) != 0:
            raise ValueError("CHILD_STOP_DEADLINE")
        outcome = 0
    except NativeFailure as error:
        record(journal, {"stage": error.stage, "winerror": error.code})
    except OSError as error:
        io_failed = stage == "WRITE_READY" or error.winerror == 1117 or error.errno == 5
        if not io_failed:
            record(journal, {"stage": "LISTENER_FAILURE", "winerror": error.winerror, "errno": error.errno})
    except Exception as error:
        record(journal, {"stage": "CHILD_FAILURE", "type": type(error).__name__})
    finally:
        for sock in sockets:
            sock.close()
        if not io_failed:
            record(journal, {"stage": "STOPPED", "run": args.run, "listenersClosed": len(sockets), "code": outcome})
        api.k.CloseHandle(event)
    return outcome


def prove(args):
    started = time.monotonic()
    deadline = started + 30
    output = ROOT.parent / "hasil-uji" / ("catalog-native-proof-" + args.run)
    if not RUN.fullmatch(args.run) or output.exists():
        raise ValueError("INVALID_RUN_OR_TARGET_EXISTS")
    output.mkdir()
    journal = output / "child.jsonl"
    receipt = {"run": args.run, "mode": "NODE_HTTP" if args.node_prove else "PYTHON_SOCKET", "outcome": "UNVERIFIED", "stage": "PREFLIGHT", "budgetSeconds": 30,
               "activeProcessLimit": 1, "pid": None, "jobIdentity": None, "membershipVerified": False,
               "preActive": None, "postActive": None, "gracefulRequested": False,
               "forcedTerminationInvoked": False, "killOnClosePotential": False,
               "handlesClosed": False, "portsClosed": False, "portPreflightComplete": False, "sourceSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    job = None
    try:
        # A busy/unknown listener stops the run. Never reuse or identify/kill it.
        for port in PORTS:
            listener(port).close()
        receipt["portPreflightComplete"] = True
        job = WindowsJob(args.run)
        job.create(node=args.node_prove)
        receipt["jobIdentity"] = job.identity
        receipt["stage"] = "LAUNCH"
        if args.node_prove:
            receipt["childSourceSha256"] = hashlib.sha256(Path(__file__).with_name("catalog-http-child.mjs").read_bytes()).hexdigest()
            receipt["fixtureSourceSha256"] = hashlib.sha256(Path(__file__).with_name("public-catalog-review.mjs").read_bytes()).hexdigest()
        job.launch_synthetic(journal, time.time() + 20, node=args.node_prove)
        receipt.update(pid=job.pid, membershipVerified=True)
        while time.monotonic() < min(deadline - 10, started + 10):
            if journal.exists():
                if journal.stat().st_size > 16384:
                    raise ValueError("JOURNAL_CAP")
                records = [json.loads(line) for line in journal.read_text(encoding="utf8").splitlines()]
                if any(row.get("stage") == "READY" and row.get("run") == args.run and row.get("pid") == job.pid for row in records):
                    break
            if job.wait(0):
                raise ValueError("CHILD_EXITED_BEFORE_READY")
            time.sleep(0.05)
        else:
            raise ValueError("READY_DEADLINE")
        receipt["stage"] = "VERIFY_EXCLUSIVE"
        receipt["preActive"] = job.snapshot()
        if receipt["preActive"] != 1:
            raise ValueError("OWNED_PROCESS_COUNT")
        collisions = {}
        for port in PORTS:
            try:
                sock = listener(port, reuse=True)
            except OSError as error:
                # Expected Windows bind refusal on the listener this run just owns.
                # Denials at any other stage are errors, never a permission bypass.
                if error.winerror not in (10013, 10048):
                    raise
                collisions[str(port)] = error.winerror
            else:
                sock.close()
                raise ValueError("LISTENER_NOT_EXCLUSIVE")
        receipt["exclusiveBindRefusals"] = collisions
        if args.node_prove:
            receipt["stage"] = "OWNED_HTTP"
            results = []
            for port, path, headers, expected in [
                (4311, "/__catalog_native_health", {}, 200),
                (4312, "/api/v1/public/products?page_size=2", {"x-tbpsr-routed-host": "127.0.0.1"}, 200),
                (4312, "/api/v1/public/products", {"Host": "invalid.invalid", "x-tbpsr-routed-host": "127.0.0.1"}, 404),
            ]:
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
                try:
                    connection.request("GET", path, headers={"Connection": "close", **headers})
                    response = connection.getresponse()
                    body = response.read(16385)
                    if response.status != expected or len(body) > 16384:
                        raise ValueError("SYNTHETIC_HTTP_RESPONSE")
                    parsed = json.loads(body)
                    if port == 4311 and (parsed.get("run") != args.run or parsed.get("synthetic") is not True):
                        raise ValueError("HTTP_RUN_IDENTITY")
                    if port == 4312 and expected == 200 and len(parsed.get("data", [])) != 2:
                        raise ValueError("HTTP_FIXTURE_SHAPE")
                    results.append({"port": port, "status": response.status, "bytes": len(body)})
                finally:
                    connection.close()
            receipt["httpChecks"] = results
        receipt["stage"] = "STOP"
        receipt["gracefulRequested"] = True
        job.request_stop()
        if not job.wait(5000):
            raise ValueError("NORMAL_EXIT_DEADLINE")
        receipt["exitCode"] = job.exit_code()
        receipt["postActive"] = job.snapshot()
        records = [json.loads(line) for line in journal.read_text(encoding="utf8").splitlines()]
        stopped = any(row.get("stage") == "STOPPED" and row.get("run") == args.run and row.get("listenersClosed") == 2 and row.get("code") == 0 for row in records)
        if receipt["exitCode"] != 0 or receipt["postActive"] != 0 or not stopped:
            raise ValueError("NORMAL_EXIT_NOT_VERIFIED")
        receipt["outcome"] = "NORMAL_VERIFIED"
    except NativeFailure as error:
        receipt.update(stage=error.stage, winerror=error.code, failureType=type(error).__name__)
    except OSError as error:
        receipt.update(failureType=type(error).__name__, winerror=error.winerror, errno=error.errno)
        receipt["ioFailure"] = error.winerror == 1117 or error.errno == 5
    except Exception as error:
        receipt.update(failureType=type(error).__name__, failureCode=str(error) if isinstance(error, ValueError) else "UNCLASSIFIED")
    finally:
        receipt["cleanupStartedSeconds"] = round(time.monotonic() - started, 3)
        if job:
            try:
                if job.process and not job.assigned:
                    # Only the suspended process created here; never an arbitrary PID.
                    job.unassigned_terminated = True
                    checked(job.k.TerminateProcess(job.process, 1), "TERMINATE_UNASSIGNED_OWN_CHILD")
                    if not job.wait(3000):
                        raise ValueError("UNASSIGNED_EXIT_UNVERIFIED")
                elif job.process and job.snapshot() > 0:
                    job.terminate_once()
                    if not job.wait(3000):
                        raise ValueError("OWNED_TERMINATION_NOT_VERIFIED")
                if job.job:
                    receipt["postActive"] = job.snapshot()
                    receipt["killOnClosePotential"] = receipt["postActive"] != 0
                receipt["forcedTerminationInvoked"] = job.forced
                receipt["unassignedChildTerminationInvoked"] = job.unassigned_terminated
            except Exception as error:
                receipt["cleanupFailure"] = {"type": type(error).__name__, "stage": getattr(error, "stage", "CLEANUP"), "winerror": getattr(error, "code", None)}
                receipt["killOnClosePotential"] = bool(job.process)
            receipt["handlesClosed"] = job.close_handles()
            if job.forced or job.unassigned_terminated:
                receipt["outcome"] = "FORCED_VERIFIED" if receipt["postActive"] == 0 and receipt["handlesClosed"] else "UNVERIFIED"
        if receipt["portPreflightComplete"] and job and job.resumed:
            try:
                for port in PORTS:
                    listener(port).close()
                receipt["portsClosed"] = True
            except OSError as error:
                receipt["portVerificationFailure"] = {"winerror": error.winerror, "errno": error.errno}
        receipt["elapsedSeconds"] = round(time.monotonic() - started, 3)
        receipt["withinOperationalDeadline"] = time.monotonic() <= deadline
        if not (receipt["handlesClosed"] and receipt["portsClosed"] and receipt["withinOperationalDeadline"]) or receipt["killOnClosePotential"]:
            receipt["outcome"] = "UNVERIFIED"
        receipt["pass"] = receipt["outcome"] == "NORMAL_VERIFIED" and "failureType" not in receipt
        if not receipt.get("ioFailure"):
            with (output / "receipt.json").open("x", encoding="utf8") as target:
                json.dump(receipt, target, indent=2)
        print(json.dumps({"output": str(output), **receipt}))
    return 0 if receipt["pass"] else 1


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--prove", action="store_true")
    mode.add_argument("--node-prove", action="store_true")
    mode.add_argument("--child", action="store_true")
    parser.add_argument("--run", required=True)
    parser.add_argument("--event")
    parser.add_argument("--journal")
    parser.add_argument("--child-deadline", type=float)
    args = parser.parse_args()
    if args.child:
        return child(args)
    return prove(args)


if __name__ == "__main__":
    sys.exit(main())
