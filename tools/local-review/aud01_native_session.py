"""Fixed AUD01 private-channel operations, not an HTTP/generic command API.

No CLI or auto-start. The lab's owned launcher supplies the inherited channel,
authority/preflight/live-monitor hooks and an ownership assertion. No hook has
a permissive default. Requests/responses must never be logged wholesale.
"""
import base64
import copy
import importlib.util
import json
from pathlib import Path
import re
import uuid

MAX_MESSAGE = 1500000


class NativeSession:
    scope = 'AUD01_FULL_LAB'
    def __init__(self, store, driver, gate, owner):
        if getattr(gate, 'scope', None) != self.scope or gate.p.get('scope') not in (None, self.scope):
            raise ValueError('FULL_LAB_SCOPE_REQUIRED')
        if not callable(owner) or owner() is not True:
            raise ValueError("OWNED_CHANNEL_UNVERIFIED")
        self.store, self.driver, self.gate, self.owner = store, driver, gate, owner
        self.identity, self.sequence, self.closed = str(uuid.uuid4()), 0, False
        self.close_receipt = None
        self.roots, self.files, self.next_id = {}, {}, 1

    def binding(self):
        return {"run": self.store.run, "profileHash": self.gate.profile_hash, "session": self.identity}

    def dispatch(self, request):
        sequence = request.get("sequence") if isinstance(request, dict) else None
        response = self.binding() | {"sequence": sequence, "ok": False}
        try:
            if (self.closed or not isinstance(request, dict) or set(request) != {"run", "profileHash", "session", "sequence", "op", "args"} or
                    any(request.get(k) != v for k, v in self.binding().items()) or
                    type(sequence) is not int or sequence != self.sequence + 1 or self.owner() is not True or
                    len(json.dumps(request).encode()) > MAX_MESSAGE or not isinstance(request["args"], dict)):
                raise ValueError("CHANNEL_BINDING_OR_SEQUENCE")
            self.sequence = sequence  # failed operations also consume their sequence
            op, args = request["op"], request["args"]
            cleanup = op in {"file.close", "root.close", "container.inspect", "container.stop", "pg.control", "session.close"}
            self.gate.check(cleanup)
            result = self.perform(op, args)
            response.update(ok=True, value=result)
        except Exception as error:
            stage = getattr(error, "stage", "NATIVE_OPERATION_REJECTED")
            if not isinstance(stage, str) or not re.fullmatch(r"[A-Z0-9_]{1,64}", stage): stage = "UNCLASSIFIED"
            code = getattr(error, "code", 0)
            response["error"] = {"stage": stage, "type": type(error).__name__[:64], "code": code if type(code) is int else 0}
        return response

    @staticmethod
    def shape(args, *keys):
        if set(args) != set(keys): raise ValueError("ARGUMENT_SHAPE")

    def take(self, items, identity):
        if type(identity) is not int or identity not in items: raise ValueError("LEASE_NOT_OWNED")
        return items[identity]

    def allocate(self, items, value):
        identity = self.next_id; self.next_id += 1; items[identity] = value
        return identity

    def perform(self, op, a):
        if op == "root.open":
            self.shape(a, "root")
            if self.roots: raise ValueError("ROOT_LIMIT")
            return {"id": self.allocate(self.roots, self.store.open_root(a["root"]))}
        if op == "root.assert":
            self.shape(a, "id", "root"); self.take(self.roots, a["id"]).assert_bound(a["root"])
        elif op == "file.open":
            self.shape(a, "rootId", "relative", "mode")
            if self.files: raise ValueError("FILE_LIMIT")
            file = self.take(self.roots, a["rootId"]).open(a["relative"], a["mode"])
            try: path = file.native_path
            except Exception: file.close(); raise
            return {"id": self.allocate(self.files, file), "nativePath": path}
        elif op == "file.assert":
            self.shape(a, "id"); self.take(self.files, a["id"]).assert_stable()
        elif op == "file.read":
            self.shape(a, "id", "maximum")
            return {"base64": base64.b64encode(self.take(self.files, a["id"]).read_bounded(a["maximum"])).decode("ascii")}
        elif op == "file.write":
            self.shape(a, "id", "base64")
            if not isinstance(a["base64"], str) or len(a["base64"]) > 1398104: raise ValueError("PAYLOAD_LIMIT")
            data = base64.b64decode(a["base64"], validate=True)
            self.take(self.files, a["id"]).write_new(data)
        elif op == "file.sync":
            self.shape(a, "id"); self.take(self.files, a["id"]).sync()
        elif op == "file.close":
            self.shape(a, "id")
            file = self.take(self.files, a["id"])
            try: file.close()
            finally: del self.files[a["id"]]
        elif op == "root.close":
            self.shape(a, "id")
            root = self.take(self.roots, a["id"])
            if self.files: raise ValueError("FILE_LEASE_STILL_OPEN")
            try: root.close()
            finally: del self.roots[a["id"]]
        elif op == "pg.start":
            self.shape(a, "spec"); return self.driver.start_postgres(a["spec"])
        elif op == "scanner.scan":
            self.shape(a, "spec")
            matches = [f for f in self.files.values() if f.mode == "READ" and f.native_path == a["spec"].get("file")]
            if len(matches) != 1: raise ValueError("SCAN_LEASE_NOT_OWNED")
            return self.driver.scan(a["spec"], matches[0])
        elif op == "container.inspect":
            self.shape(a, "id", "timeoutMs"); return self.driver.inspect(a["id"], a["timeoutMs"], True)
        elif op == "container.stop":
            self.shape(a, "id", "grace", "timeoutMs"); return self.driver.stop(a["id"], a["grace"], a["timeoutMs"])
        elif op == "pg.control":
            self.shape(a, "id", "timeoutMs"); return self.driver.postgres_shutdown_evidence(a["id"], a["timeoutMs"])
        elif op == "session.close":
            self.shape(a)
            return self.close()
        else: raise ValueError("OPERATION_NOT_ALLOWED")
        return None


    def close(self):
        # Held leases remain cleanup authority after the work/cleanup deadline.
        # Container operations still obey their original cleanup deadline.
        if self.closed: return copy.deepcopy(self.close_receipt)
        errors = []
        for file in list(self.files.values()):
            try: file.close()
            except Exception: errors.append("FILE_CLOSE_UNVERIFIED")
        self.files.clear()
        for root in list(self.roots.values()):
            try: root.close()
            except Exception: errors.append("ROOT_CLOSE_UNVERIFIED")
        self.roots.clear()
        cleanup = []
        for identity in list(self.driver.owned):
            try:
                actual = self.driver.inspect(identity, 5000, True)
                if actual["running"]: self.driver.stop(identity, 1, 5000)
                cleanup.append(self.driver.inspect(identity, 5000, True))
            except Exception: cleanup.append({"id": identity, "outcome": "UNVERIFIED"})
        self.closed = True
        self.close_receipt = {"handleErrors": errors, "containers": cleanup, "pending": sorted(self.driver.pending)}
        return copy.deepcopy(self.close_receipt)

    def __enter__(self): return self

    def __exit__(self, kind, error, traceback):
        self.close()
        return False


def create_native(profile=None, authority=None, preflight=None, monitor=None,
                  owner=None, credential_lease=None, port_probe=None, clock=None):
    def load(name):
        spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        return module
    if not callable(owner) or owner() is not True: raise ValueError("OWNED_CHANNEL_UNVERIFIED")
    executor, storage = load("aud01_native_executor"), load("aud01_native_storage")
    gate = executor.Gate(profile, authority, preflight, monitor, clock)
    gate.check()  # default deny BEFORE constructing any WinDLL/native resource
    api = storage.Win32Files(lambda: gate.check())
    store = storage.CheckedStore(gate.p["run"], api, lambda: gate.check())
    driver = executor.DockerDriver(executor.CommandRunner(gate), credential_lease, port_probe)
    return NativeSession(store, driver, gate, owner)
