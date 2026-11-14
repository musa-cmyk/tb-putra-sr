"""Inactive bridge to an owned launcher with genuinely bounded duplex IO.

The existing WindowsJob only offers synchronous WriteFile/stop + log output;
it is intentionally NOT adapted by pretending that API has bounded exchange.
The concrete provider is opt-in; no CLI activation or producer defaults exist.
"""
import json
import re
import uuid

MAX_FRAME = 1500000
METHODS = ("launch_owned", "assert_owned", "read_frame", "write_frame", "finish_owned")


class BindingFailure(Exception):
    def __init__(self, stage):
        self.stage = stage
        super().__init__(stage)


def require_backend(backend):
    # Method availability is not an attestation. Implementations must own held
    # job/pipe handles, enforce numeric limits before resume, check membership,
    # use deadline-bounded IO, and never adopt PIDs/accept body proof booleans.
    if backend is None or any(not callable(getattr(backend, key, None)) for key in METHODS):
        raise BindingFailure("OWNED_BOUNDED_DUPLEX_UNAVAILABLE")


def run_owned_binding(backend=None, gate=None, session_factory=None):
    receipt = {"scope": "OWNED_CHANNEL_BINDING_ONLY", "pgControlAcceptance": "NOT_ASSERTED",
               "stage": "BACKEND", "attempted": False, "completed": False,
               "requests": 0, "sessionCleanup": None, "launcherCleanup": None,
               "outcome": "BLOCKED", "failure": None}
    session = None
    try:
        require_backend(backend)  # before gate, factory or launcher allocation
        if gate is None or not callable(session_factory):
            raise BindingFailure("ACTUAL_PRODUCERS_UNBOUND")
        gate.check()
        p = gate.p
        limit, memory, requests = p.get("channelMaxProcesses"), p.get("channelMemoryBytes"), p.get("maxChannelRequests")
        if (type(limit) is not int or not 1 <= limit <= 3 or type(memory) is not int or
                not 0 < memory <= 2147483648 or type(requests) is not int or not 1 <= requests <= 128):
            raise BindingFailure("OWNED_CHANNEL_LIMITS_UNBOUND")
        context = {"run": p["run"], "profileHash": gate.profile_hash,
                   "workDeadlineMs": p["workDeadlineMs"], "cleanupDeadlineMs": p["cleanupDeadlineMs"],
                   "maxProcesses": limit, "jobMemoryBytes": memory}
        if getattr(gate, 'scope', None) == 'AUD01_TRANSPORT_ONLY':
            gate.claim_launch()  # trusted one-attempt authority, before allocation
        receipt["stage"], receipt["attempted"] = "LAUNCH", True
        proof = backend.launch_owned(context.copy())
        if (not isinstance(proof, dict) or any(proof.get(k) != v for k, v in context.items()) or
                type(proof.get("pid")) is not int or proof["pid"] <= 0):
            raise BindingFailure("OWNED_LAUNCH_CONTEXT_MISMATCH")
        try: uuid.UUID(proof.get("jobIdentity", ""))
        except (ValueError, TypeError): raise BindingFailure("OWNED_JOB_IDENTITY_INVALID") from None

        def owner():
            backend.assert_owned(context.copy())  # verifies held handles, throws on mismatch
            return True

        owner()
        receipt["stage"] = "SESSION"
        session = session_factory(owner)
        if (getattr(gate, 'scope', None) == 'AUD01_TRANSPORT_ONLY' and
                getattr(session, 'scope', None) != 'AUD01_TRANSPORT_ONLY'):
            raise BindingFailure('TRANSPORT_SESSION_SCOPE_MISMATCH')
        binding = session.binding()
        if binding.get("run") != p["run"] or binding.get("profileHash") != gate.profile_hash:
            raise BindingFailure("NATIVE_SESSION_CONTEXT_MISMATCH")
        bootstrap = {"kind": "AUD01_SESSION", "binding": binding | {
            "workDeadlineMs": p["workDeadlineMs"], "cleanupDeadlineMs": p["cleanupDeadlineMs"]}}
        backend.write_frame((json.dumps(bootstrap, separators=(",", ":")) + "\n").encode(), p["workDeadlineMs"])
        receipt["stage"] = "EXCHANGE"
        while receipt["requests"] < requests:
            gate.check()
            owner()
            frame = backend.read_frame(MAX_FRAME + 1, p["workDeadlineMs"])
            if frame is None:
                receipt["completed"] = True  # EOF is not a child-exit proof
                break
            if (not isinstance(frame, bytes) or len(frame) > MAX_FRAME + 1 or
                    not frame.endswith(b"\n") or b"\n" in frame[:-1]):
                raise BindingFailure("PRIVATE_FRAME_INVALID")
            request = json.loads(frame[:-1].decode("utf-8", errors="strict"))
            response = session.dispatch(request)
            raw = (json.dumps(response, separators=(",", ":")) + "\n").encode()
            if len(raw) > MAX_FRAME + 1: raise BindingFailure("PRIVATE_RESPONSE_LIMIT")
            owner()
            backend.write_frame(raw, p["workDeadlineMs"])
            receipt["requests"] += 1
            if response.get("ok") is not True: raise BindingFailure("PRIVATE_OPERATION_REJECTED")
            if request.get("op") == "session.close":
                receipt["completed"] = True
                break
        else: raise BindingFailure("PRIVATE_REQUEST_LIMIT")
    except Exception as error:
        stage = getattr(error, "stage", "BINDING_FAILED")
        receipt["failure"] = stage if isinstance(stage, str) and re.fullmatch(r"[A-Z0-9_]{1,64}", stage) else "BINDING_FAILED"
    finally:
        if session:
            try: receipt["sessionCleanup"] = session.close()
            except Exception: receipt["sessionCleanup"] = {"outcome": "UNVERIFIED"}
        if receipt["attempted"]:
            try:
                # Same original cleanup deadline; finish owns only handles it
                # actually created, including an uncertain/partial launch.
                receipt["launcherCleanup"] = backend.finish_owned(gate.p["cleanupDeadlineMs"])
            except Exception: receipt["launcherCleanup"] = {"outcome": "UNVERIFIED"}
        child, native = receipt["launcherCleanup"], receipt["sessionCleanup"]
        if child and child.get("forcedTerminationInvoked") is True:
            receipt["outcome"] = "FORCED"
        elif (receipt["completed"] and receipt["failure"] is None and child and
              child.get("actualExitCode") == 0 and child.get("activeAfter") == 0 and
              child.get("handlesClosed") is True and child.get("forcedTerminationInvoked") is False and
              native and native.get("handleErrors") == [] and native.get("pending") == [] and
              all(c.get("running") is False and c.get("forced") is False and c.get("exitCode") == 0 for c in native.get("containers", []))):
            receipt["outcome"] = "NORMAL"
        elif receipt["attempted"]: receipt["outcome"] = "UNVERIFIED"
    return receipt


def run_windows_owned_binding(gate=None, program=None, session_factory=None,
                              credential_lease=None, port_probe=None):
    """Connect concrete native provider + existing session, no active defaults.

    A reviewed program/pins and real producers are required. This function is not
    called by AppModule/CLI. Imports are definitions only; Gate blocks allocation.
    """
    if gate is None or program is None:
        receipt = run_owned_binding(None, gate, session_factory)
        receipt['stage'] = 'PRODUCERS' if gate is None else 'PROGRAM'
        receipt['failure'] = 'ACTUAL_PRODUCERS_UNBOUND' if gate is None else 'REVIEWED_PROGRAM_UNBOUND'
        return receipt
    scope = getattr(gate, 'scope', None)
    if (scope not in ('AUD01_TRANSPORT_ONLY', 'AUD01_FULL_LAB') or
            (scope == 'AUD01_FULL_LAB' and gate.p.get('scope') not in (None, scope)) or
            (scope == 'AUD01_TRANSPORT_ONLY' and (gate.p.get('scope') != scope or
                session_factory is not None or credential_lease is not None or port_probe is not None))):
        receipt = run_owned_binding()
        receipt.update(stage='SCOPE', failure='CHANNEL_SCOPE_MISMATCH')
        return receipt
    import importlib.util
    import sys
    from pathlib import Path
    def load(name):
        path = Path(__file__).with_name(name + '.py')
        key = 'tbpsr_' + name
        if key in sys.modules:
            module = sys.modules[key]
            if Path(getattr(module, '__file__', '')) != path:
                raise BindingFailure('NATIVE_MODULE_IDENTITY_CHANGED')
            return module
        spec = importlib.util.spec_from_file_location(key, path)
        module = importlib.util.module_from_spec(spec)
        # Process-lifetime retention is required for unresolved kernel IO. A new
        # import must not clear the quarantine and free its OVERLAPPED buffers.
        sys.modules[key] = module
        try: spec.loader.exec_module(module)
        except BaseException:
            sys.modules.pop(key, None)
            raise
        return module
    provider = load('aud01_windows_duplex').WindowsOwnedDuplex(gate, program)
    if scope == 'AUD01_TRANSPORT_ONLY':
        def session_factory(owner):
            return load('aud01_transport_gate').TransportCloseSession(gate, owner)
    elif session_factory is None:
        def session_factory(owner):
            return load('aud01_native_session').create_native(
                dict(gate.p), gate.authority, gate.preflight, gate.monitor,
                owner, credential_lease, port_probe, gate.clock,
            )
    return run_owned_binding(provider, gate, session_factory)
