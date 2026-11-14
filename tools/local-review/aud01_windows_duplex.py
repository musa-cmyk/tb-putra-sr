"""Inactive Win64 bounded duplex provider for aud01_owned_binding.

Source only until real authority/preflight/live monitor and reviewed program
pins are supplied. Imports do not load a DLL, open a pipe or start a process.
Two preconnected local named-pipe pairs provide inherited child stdio, while
the parent's ends use overlapped IO. There is no synchronous-write fallback.
"""
import copy
import ctypes as c
from ctypes import wintypes as w
import hashlib
import importlib.util
import json
import ntpath
from pathlib import Path
import re
import subprocess
import time
import uuid

ROOT = r"D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation"
MAX_FRAME, CHUNK = 1500000, 65536
PENDING, INCOMPLETE, ABORTED, BROKEN, NOT_FOUND, CONNECTED = 997, 996, 995, 109, 1168, 535
STATUS_PENDING = 0x103
# Pending kernel requests must retain their buffer/OVERLAPPED/event until real
# completion. If the OS will not settle cancellation within the original budget,
# quarantine them, forbid a new launch, report UNVERIFIED, and require owner-
# managed exit of the dedicated worker. Never free/reuse in-flight memory.
QUARANTINE = []
RETAINED_HANDLES = []


class DuplexFailure(Exception):
    def __init__(self, stage, code=0):
        self.stage, self.code = stage, int(code)
        super().__init__(stage)


class Overlapped(c.Structure):
    _fields_ = [("internal", c.c_size_t), ("high", c.c_size_t),
                ("offset", w.DWORD), ("offset_high", w.DWORD), ("event", w.HANDLE)]


class Operation:
    def __init__(self, api, handle, kind, size, payload=None):
        self.api, self.handle, self.kind, self.size = api, handle, kind, size
        self.buffer = c.create_string_buffer(payload, size) if payload is not None else c.create_string_buffer(size)
        self.overlap = Overlapped()
        self.event = api.k.CreateEventW(None, True, False, None)
        api.checked(self.event, "CREATE_IO_EVENT")
        self.overlap.event = self.event
        self.done = self.cancelled = self.quarantined = False
        self.close_attempted = False

    def release(self):
        if not self.done:
            raise DuplexFailure("IO_NOT_SETTLED")
        if self.event:
            if self.close_attempted: raise DuplexFailure("IO_EVENT_CLOSE_UNVERIFIED")
            self.close_attempted = True
            if not self.api.k.CloseHandle(self.event):
                RETAINED_HANDLES.append((self.api, self.event, "event"))
                raise DuplexFailure("CLOSE_IO_EVENT", c.get_last_error())
            self.event = None


class NativeApi:
    def __init__(self, kernel):
        if c.sizeof(Overlapped) != 32 or Overlapped.event.offset != 24:
            raise DuplexFailure("WIN64_OVERLAPPED_LAYOUT")
        self.k = kernel
        specs = {
            "CreateNamedPipeW": ([w.LPCWSTR, w.DWORD, w.DWORD, w.DWORD, w.DWORD, w.DWORD, w.DWORD, w.LPVOID], w.HANDLE),
            "ConnectNamedPipe": ([w.HANDLE, c.POINTER(Overlapped)], w.BOOL),
            "GetNamedPipeClientProcessId": ([w.HANDLE, w.LPDWORD], w.BOOL),
            "GetCurrentProcessId": ([], w.DWORD),
            "ReadFile": ([w.HANDLE, w.LPVOID, w.DWORD, w.LPDWORD, c.POINTER(Overlapped)], w.BOOL),
            "WriteFile": ([w.HANDLE, w.LPCVOID, w.DWORD, w.LPDWORD, c.POINTER(Overlapped)], w.BOOL),
            "GetOverlappedResult": ([w.HANDLE, c.POINTER(Overlapped), w.LPDWORD, w.BOOL], w.BOOL),
            "CancelIoEx": ([w.HANDLE, c.POINTER(Overlapped)], w.BOOL),
        }
        # Bind all required APIs before any resource allocation. Missing APIs
        # fail here; no fallback to anonymous or blocking pipe operations.
        for name, (args, result) in specs.items():
            function = getattr(kernel, name)
            function.argtypes, function.restype = args, result

    @staticmethod
    def checked(ok, stage):
        if not ok: raise DuplexFailure(stage, c.get_last_error())

    def result(self, op):
        count = w.DWORD()
        ok = self.k.GetOverlappedResult(op.handle, c.byref(op.overlap), c.byref(count), False)
        error = 0 if ok else c.get_last_error()
        if error == INCOMPLETE or (not ok and op.overlap.internal == STATUS_PENDING):
            return False, 0, error
        op.done = True
        return True, int(count.value), error


class Endpoint:
    def __init__(self, provider, handle):
        self.provider, self.handle = provider, handle
        self.operation = None
        self.poisoned = False
        self.close_attempted = False
        self.release_failed = False

    def settle_cancel(self, deadline):
        op = self.operation
        if not op or op.done: return True
        if not op.cancelled:
            op.cancelled = True
            # ERROR_NOT_FOUND is a completion race, never proof of completion.
            ok = self.provider.api.k.CancelIoEx(op.handle, c.byref(op.overlap))
            error = 0 if ok else c.get_last_error()
            if error not in (0, NOT_FOUND): self.provider.cancel_error = error
        while self.provider.clock() < deadline:
            done, _, _ = self.provider.api.result(op)
            if done: return True
            self.provider.wait_event(op.event, deadline)
        done, _, _ = self.provider.api.result(op)
        return done

    def transfer(self, kind, size, deadline, payload=None):
        if self.poisoned or self.handle is None or self.operation:
            raise DuplexFailure("STALE_ENDPOINT")
        if not 0 <= size <= CHUNK: raise DuplexFailure("IO_BOUND")
        self.provider.work(deadline)
        op = Operation(self.provider.api, self.handle, kind, max(1, size), payload)
        self.operation = op
        try:
            pointer = c.byref(op.overlap)
            if kind == "connect":
                ok = self.provider.api.k.ConnectNamedPipe(self.handle, pointer)
            else:
                function = self.provider.api.k.ReadFile if kind == "read" else self.provider.api.k.WriteFile
                ok = function(self.handle, op.buffer, size, None, pointer)
            error = 0 if ok else c.get_last_error()
            if not ok and kind == "connect" and error == CONNECTED:
                op.done = True
                return b""
            if not ok and error != PENDING:
                op.done = True
                if kind == "read" and error == BROKEN: return None
                raise DuplexFailure("ISSUE_" + kind.upper(), error)
            while True:
                self.provider.work(deadline)
                done, count, error = self.provider.api.result(op)
                if done:
                    if error:
                        if kind == "read" and error == BROKEN: return None
                        raise DuplexFailure("COMPLETE_" + kind.upper(), error)
                    if kind == "connect": return b""  # byte count is undefined
                    if count > size: raise DuplexFailure("IO_COUNT_INVALID")
                    return op.buffer.raw[:count] if kind == "read" else count
                self.provider.wait_event(op.event, deadline)
        except Exception:
            self.poisoned = True
            if not op.done: self.settle_cancel(self.provider.cleanup_deadline)
            raise
        finally:
            if op.done:
                op.release(); self.operation = None
            else:
                self.poisoned = True
                if not op.quarantined:
                    op.quarantined = True; QUARANTINE.append((self, op))

    def close(self, deadline):
        if self.handle is None: return not self.release_failed
        op = self.operation
        if op:
            if not op.done and not self.settle_cancel(deadline): return False
            try: op.release()
            except Exception: self.release_failed = True
            self.operation = None
            QUARANTINE[:] = [(endpoint, pending) for endpoint, pending in QUARANTINE if pending is not op]
        if self.close_attempted: return False
        self.close_attempted = True
        if not self.provider.api.k.CloseHandle(self.handle):
            RETAINED_HANDLES.append((self.provider.api, self.handle, "pipe"))
            return False
        self.handle = None
        return not self.release_failed


def load_catalog_backend():
    spec = importlib.util.spec_from_file_location("aud01_duplex_job", Path(__file__).with_name("windows-catalog-job.py"))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


class WindowsOwnedDuplex:
    """Concrete five-method backend; lazy native allocation, single-use only."""
    def __init__(self, gate=None, program=None, clock=None):
        self.gate, self.program = gate, copy.deepcopy(program)
        self.clock = clock or (gate.clock if gate else lambda: int(time.time() * 1000))
        self.api = self.job = self.backend = None
        self.input = self.output = None
        self.child_input = self.child_output = None
        self.started = self.finished = self.poisoned = False
        self.context = self.cleanup_receipt = None
        self.cleanup_deadline = 0
        self.read_buffer = bytearray()
        self.cancel_error = 0
        self.client_close_failed = False

    def program_check(self):
        if self.gate is None or not isinstance(self.program, dict):
            raise DuplexFailure("ACTUAL_PRODUCERS_UNBOUND")
        self.gate.check()
        p, program = self.gate.p, self.program
        if set(program) != {"executable", "nodeArgs", "entry", "entryArgs", "environment"}:
            raise DuplexFailure("PROGRAM_SHAPE")
        if program["executable"] != r"C:\nvm4w\nodejs\node.exe": raise DuplexFailure("PROGRAM_EXECUTABLE")
        prefix = ROOT + "\\tools\\local-review\\"
        if (not isinstance(program["entry"], str) or not program["entry"].startswith(prefix) or
                ntpath.normpath(program["entry"]) != program["entry"] or
                not re.fullmatch(r"[a-z0-9_-]+\.(mjs|ts|mts)", program["entry"][len(prefix):])):
            raise DuplexFailure("PROGRAM_ENTRY")
        args = program["nodeArgs"], program["entryArgs"]
        if (any(not isinstance(values, list) or len(values) > 32 for values in args) or
                not program["nodeArgs"] or program["nodeArgs"][0] != "--max-old-space-size=512" or
                any(not isinstance(a, str) or len(a) > 2048 or any(v in a for v in "\r\n\x00") for values in args for a in values) or
                any(a.replace('_', '-').startswith(("--max-old-space", "--max-semi-space", "--max-heap-size", "--initial-heap-size", "--initial-old-space", "--huge-max-old-generation")) for a in program["nodeArgs"][1:]) or
                any(a.split("=", 1)[0] in {"-e", "-p", "--eval", "--print", "--inspect", "--inspect-brk"} for a in program["nodeArgs"])):
            raise DuplexFailure("PROGRAM_ARGUMENTS")
        env = program["environment"]
        if not isinstance(env, dict) or any(k not in {"NODE_ENV", "TZ", "TBPSR_AUD01_RUN"} for k in env):
            raise DuplexFailure("PROGRAM_ENVIRONMENT")
        if env.get("NODE_ENV") != "test" or any(not isinstance(v, str) or any(x in v for x in "\r\n\x00") for v in env.values()):
            raise DuplexFailure("PROGRAM_ENVIRONMENT")
        digest = hashlib.sha256(json.dumps(program, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        facts = self.gate.preflight(self.gate.profile_hash, False)
        if (p.get("channelProgramHash") != digest or facts.get("channelProgramHash") != digest or
                not re.fullmatch(r"[a-f0-9]{64}", p.get("channelExecutableSha256", "")) or
                facts.get("channelExecutableSha256") != p["channelExecutableSha256"] or
                not re.fullmatch(r"[a-f0-9]{64}", p.get("channelEntrySha256", "")) or
                facts.get("channelEntrySha256") != p["channelEntrySha256"]):
            raise DuplexFailure("PROGRAM_PIN_UNVERIFIED")
        # Hashes identify reviewed inputs, not authority. Actual producers above
        # remain required; no hash/boolean is generated here as an authorization.

    def work(self, deadline):
        if self.poisoned or self.finished or self.gate is None or self.clock() >= deadline:
            raise DuplexFailure("CHANNEL_DEADLINE_OR_CLOSED")
        self.gate.check()
        if self.job and self.job.assigned: self.assert_owned(self.context)

    def wait_event(self, event, deadline):
        remaining = deadline - self.clock()
        if remaining <= 0: return
        result = self.api.k.WaitForSingleObject(event, min(50, remaining))
        if result not in (0, 258): raise DuplexFailure("WAIT_IO_EVENT", c.get_last_error())

    def pair(self, role, deadline):
        self.work(deadline)
        name = "\\\\.\\pipe\\tbpsr-aud01-" + self.context["run"] + "-" + str(uuid.uuid4())
        # Single local instance; server handles never inheritable. No ACL edits,
        # remote endpoint, reconnect or reuse. No data before peer verification.
        access = 2 if role == "input" else 1  # parent writes child stdin
        handle = self.api.k.CreateNamedPipeW(name, access | 0x40000000 | 0x80000,
                                              0x8, 1, 4096, 4096, 0, None)
        if handle == c.c_void_p(-1).value: raise DuplexFailure("CREATE_LOCAL_PIPE", c.get_last_error())
        endpoint = Endpoint(self, handle)
        if role == "input": self.input = endpoint
        else: self.output = endpoint
        # Open our own client before ConnectNamedPipe: ERROR_PIPE_CONNECTED is a
        # documented successful connection. No waiting/retry of client open.
        sa = self.backend.SecurityAttributes(c.sizeof(self.backend.SecurityAttributes), None, True)
        child = self.api.k.CreateFileW(name, 0x80000000 if role == "input" else 0x40000000,
                                       0, c.byref(sa), 3, 0x80, None)
        if child == c.c_void_p(-1).value: raise DuplexFailure("OPEN_LOCAL_PIPE_CLIENT", c.get_last_error())
        if role == "input": self.child_input = child
        else: self.child_output = child
        endpoint.transfer("connect", 0, deadline)
        pid = w.DWORD()
        self.api.checked(self.api.k.GetNamedPipeClientProcessId(handle, c.byref(pid)), "VERIFY_PIPE_CREATOR")
        if pid.value != self.api.k.GetCurrentProcessId(): raise DuplexFailure("PIPE_CREATOR_MISMATCH")
        return endpoint

    def launch_owned(self, context):
        if self.started or self.finished or QUARANTINE or RETAINED_HANDLES: raise DuplexFailure("CONSUMED_OR_QUARANTINED")
        self.program_check()
        p = self.gate.p
        expected = {"run": p["run"], "profileHash": self.gate.profile_hash,
                    "workDeadlineMs": p["workDeadlineMs"], "cleanupDeadlineMs": p["cleanupDeadlineMs"],
                    "maxProcesses": p.get("channelMaxProcesses"), "jobMemoryBytes": p.get("channelMemoryBytes")}
        if (context != expected or type(context["maxProcesses"]) is not int or not 1 <= context["maxProcesses"] <= 3 or
                type(context["jobMemoryBytes"]) is not int or not 0 < context["jobMemoryBytes"] <= 2147483648):
            raise DuplexFailure("LAUNCH_CONTEXT_INVALID")
        self.context, self.cleanup_deadline, self.started = copy.deepcopy(context), p["cleanupDeadlineMs"], True
        self.backend = load_catalog_backend()
        self.job = self.backend.WindowsJob("catalog-" + p["run"][:14])
        self.api = NativeApi(self.job.k)  # all APIs bound before any handles
        self.job.create(node=True)
        limits = self.backend.ExtendedLimits()
        limits.basic.flags, limits.basic.active_limit = 0x8 | 0x2000 | 0x200, context["maxProcesses"]
        limits.job_memory = context["jobMemoryBytes"]
        self.api.checked(self.api.k.SetInformationJobObject(self.job.job, 9, c.byref(limits), c.sizeof(limits)), "SET_CHANNEL_JOB_LIMITS")
        self.pair("input", context["workDeadlineMs"])
        self.pair("output", context["workDeadlineMs"])
        self.launch_process()
        self.assert_owned(context)
        return context | {"pid": self.job.pid, "jobIdentity": self.job.identity}

    def launch_process(self):
        b, k, p = self.backend, self.api.k, self.program
        self.work(self.context["workDeadlineMs"])
        size = c.c_size_t()
        k.InitializeProcThreadAttributeList(None, 1, 0, c.byref(size))
        if not 0 < size.value <= 65536: raise DuplexFailure("ATTRIBUTE_SIZE")
        buffer = c.create_string_buffer(size.value)
        self.api.checked(k.InitializeProcThreadAttributeList(buffer, 1, 0, c.byref(size)), "INIT_CHANNEL_ATTRIBUTES")
        try:
            handles = (w.HANDLE * 2)(self.child_input, self.child_output)
            self.api.checked(k.UpdateProcThreadAttribute(buffer, 0, 0x20002, handles, c.sizeof(handles), None, None), "INHERIT_EXACT_CHANNEL_HANDLES")
            startup, info = b.StartupInfoEx(), b.ProcessInfo()
            startup.startup.cb, startup.attributes = c.sizeof(startup), c.cast(buffer, w.LPVOID)
            startup.startup.flags = 0x100
            startup.startup.stdin = self.child_input
            startup.startup.stdout = startup.startup.stderr = self.child_output
            args = [p["executable"], *p["nodeArgs"], p["entry"], *p["entryArgs"]]
            command = c.create_unicode_buffer(subprocess.list2cmdline(args))
            import os
            env = {key:os.environ[key] for key in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP") if key in os.environ}
            env.update(p["environment"])
            environment = c.create_unicode_buffer("\0".join(f"{key}={value}" for key,value in sorted(env.items())) + "\0\0")
            self.api.checked(k.CreateProcessW(p["executable"], command, None, None, True,
                self.job._creation_flags(p["executable"]), environment, ROOT, c.byref(startup), c.byref(info)), "CREATE_CHANNEL_CHILD")
            self.job.process, self.job.thread, self.job.pid = info.process, info.thread, info.pid
            self.api.checked(k.AssignProcessToJobObject(self.job.job, self.job.process), "ASSIGN_CHANNEL_CHILD")
            self.job.assigned = True
            self.job.assert_membership()
            if k.ResumeThread(self.job.thread) == 0xFFFFFFFF: raise DuplexFailure("RESUME_CHANNEL_CHILD")
            self.job.resumed = True
        finally:
            k.DeleteProcThreadAttributeList(buffer)
            close_error = False
            for name in ("child_input", "child_output"):
                handle = getattr(self, name)
                if handle:
                    if not k.CloseHandle(handle):
                        RETAINED_HANDLES.append((self.api, handle, "child-copy")); close_error = True
                    setattr(self, name, None)
            if self.job.thread:
                if not k.CloseHandle(self.job.thread):
                    RETAINED_HANDLES.append((self.api, self.job.thread, "thread")); close_error = True
                self.job.thread = None
            if close_error:
                self.client_close_failed = True
                raise DuplexFailure("PARENT_COPY_CLOSE_UNVERIFIED")

    def assert_owned(self, context):
        if self.finished or context != self.context or not self.job or not self.job.assigned:
            raise DuplexFailure("CHANNEL_OWNERSHIP_INVALID")
        if not self.job.wait(0): self.job.assert_membership()
        if self.job.snapshot() > context["maxProcesses"]: raise DuplexFailure("CHANNEL_PROCESS_LIMIT")

    def read_frame(self, maximum, deadline):
        if type(maximum) is not int or not 0 < maximum <= MAX_FRAME + 1: raise DuplexFailure("FRAME_BOUND")
        if not self.context or deadline != self.context["workDeadlineMs"]: raise DuplexFailure("DEADLINE_MISMATCH")
        try:
            while True:
                self.work(deadline)
                at = self.read_buffer.find(10)
                if at >= 0:
                    frame = bytes(self.read_buffer[:at+1]); del self.read_buffer[:at+1]
                    return frame
                if len(self.read_buffer) >= maximum: raise DuplexFailure("FRAME_LIMIT")
                chunk = self.output.transfer("read", min(CHUNK, maximum-len(self.read_buffer)), deadline)
                if chunk is None or chunk == b"":
                    if self.read_buffer: raise DuplexFailure("TRUNCATED_PRIVATE_FRAME")
                    return None
                self.read_buffer.extend(chunk)
        except Exception:
            self.poisoned = True
            raise

    def write_frame(self, frame, deadline):
        if (not isinstance(frame, bytes) or not frame.endswith(b"\n") or b"\n" in frame[:-1] or
                len(frame) > MAX_FRAME + 1 or not self.context or deadline != self.context["workDeadlineMs"]):
            raise DuplexFailure("FRAME_OR_DEADLINE_INVALID")
        try:
            offset = 0
            while offset < len(frame):
                chunk = frame[offset:offset+CHUNK]
                count = self.input.transfer("write", len(chunk), deadline, chunk)
                if type(count) is not int or count <= 0: raise DuplexFailure("ZERO_WRITE_PROGRESS")
                offset += count
        except Exception:
            self.poisoned = True
            raise

    def finish_owned(self, deadline):
        if self.finished: return copy.deepcopy(self.cleanup_receipt)
        if not self.context or deadline != self.cleanup_deadline: raise DuplexFailure("CLEANUP_DEADLINE_MISMATCH")
        receipt = {"actualExitCode": None, "activeAfter": None, "handlesClosed": False,
                   "forcedTerminationInvoked": False, "killOnClosePotential": False,
                   "pendingIo": 0, "requiresOwnerWorkerExit": False, "outcome": "UNVERIFIED"}
        pipe_ok = not self.client_close_failed
        if self.input:
            try: pipe_ok = self.input.close(deadline) and pipe_ok
            except Exception: pipe_ok = False
        try:
            # EOF requests normal child shutdown; never a fixed wait treated as
            # exit proof. Cancellation uses held IO capabilities after work ends.
            if self.job and self.job.process:
                if not self.job.assigned:
                    self.job.unassigned_terminated = True
                    receipt["forcedTerminationInvoked"] = True
                    self.api.checked(self.api.k.TerminateProcess(self.job.process, 1), "TERMINATE_OWN_SUSPENDED_CHANNEL")
                else:
                    while self.clock() < deadline-5000 and not (self.job.wait(0) and self.job.snapshot() == 0):
                        self.job.wait(min(50, max(0, deadline-5000-self.clock())))
                    if self.job.snapshot() > 0:
                        receipt["forcedTerminationInvoked"] = True
                        self.job.terminate_once()
                while self.clock() < deadline-1000 and not (self.job.wait(0) and (not self.job.assigned or self.job.snapshot() == 0)):
                    self.job.wait(50)
                if self.job.wait(0): receipt["actualExitCode"] = self.job.exit_code()
            if self.job and self.job.job: receipt["activeAfter"] = self.job.snapshot()
        except Exception:
            pass
        finally:
            for endpoint in (self.input, self.output):
                if endpoint:
                    try: pipe_ok = endpoint.close(deadline) and pipe_ok
                    except Exception: pipe_ok = False
            for name in ("child_input", "child_output"):
                handle = getattr(self, name)
                if handle:
                    try:
                        self.api.checked(self.api.k.CloseHandle(handle), "CLOSE_PARTIAL_CLIENT")
                        setattr(self, name, None)
                    except Exception:
                        pipe_ok = False
                        RETAINED_HANDLES.append((self.api, handle, "partial-client-close-unverified"))
                        setattr(self, name, None)  # never blindly retry a denied/uncertain close
            receipt["pendingIo"] = sum(e.operation is not None and not e.operation.done for e in (self.input,self.output) if e)
            receipt["requiresOwnerWorkerExit"] = receipt["pendingIo"] > 0 or bool(RETAINED_HANDLES)
            receipt["killOnClosePotential"] = bool(self.job and self.job.job and receipt["activeAfter"] != 0)
            if self.job:
                receipt["forcedTerminationInvoked"] |= bool(self.job.forced)
                try:
                    job_closed = self.job.close_handles()
                    if not job_closed: RETAINED_HANDLES.append((self.job, None, "job-close-unverified"))
                    receipt["handlesClosed"] = job_closed and pipe_ok and not RETAINED_HANDLES
                except Exception: receipt["handlesClosed"] = False
            receipt["requiresOwnerWorkerExit"] |= bool(RETAINED_HANDLES)
            if receipt["forcedTerminationInvoked"]: receipt["outcome"] = "FORCED"
            elif (receipt["actualExitCode"] == 0 and receipt["activeAfter"] == 0 and receipt["handlesClosed"] and
                  not receipt["pendingIo"] and not receipt["killOnClosePotential"]): receipt["outcome"] = "NORMAL"
            self.finished = self.poisoned = True
            self.cleanup_receipt = copy.deepcopy(receipt)
        return receipt
