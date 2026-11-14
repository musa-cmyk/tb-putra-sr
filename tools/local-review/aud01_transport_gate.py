"""Inactive transport-only gate + concrete producer bindings.

No collector, grant/approval generator or permissive defaults. Host-controlled
authority and an already-authorized live sample reader remain external origins.
The file-pin verifier is source-only until called after those gates succeed.
"""
import copy
import hashlib
import json
import ntpath
import os
from pathlib import PureWindowsPath
import re
import stat
import time
from types import MappingProxyType
import uuid

SCOPE = 'AUD01_TRANSPORT_ONLY'
ROOT = r'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
NODE = r'C:\nvm4w\nodejs\node.exe'
ENTRY = ROOT + r'\tools\local-review\aud01-duplex-proof-child.mts'
SOURCE_PINS = tuple(ROOT + '\\tools\\local-review\\' + name for name in (
    'aud01_transport_gate.py', 'aud01_owned_binding.py', 'aud01_windows_duplex.py',
    'windows-catalog-job.py', 'aud01-duplex-proof-child.mts',
))
ALL_PINS = (NODE, *SOURCE_PINS)
FORBIDDEN = {'dockerExe','dockerSha256','dockerConfig','pgImage','pgMemoryBytes','definitionVolume',
             'definitionFile','endpoint','privateRoot','database','permissionGrant','credential'}


class TransportFailure(Exception):
    def __init__(self, stage):
        self.stage = stage
        super().__init__(stage)


class LocalReadOnlyPinIO:
    """Concrete read-only pin IO, never invoked by construction/import.

    Rejects reparse/symlink paths; does not discover/follow a canonical target.
    Actual Node installation junctions require an explicit reviewed resolution,
    never an automatic read through an alias or denied target.
    """
    def lstat(self, path): return os.lstat(path)
    def open(self, path):
        flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOINHERIT', 0) | getattr(os, 'O_NOFOLLOW', 0)
        return os.open(path, flags)
    def fstat(self, fd): return os.fstat(fd)
    def read(self, fd, maximum): return os.read(fd, maximum)
    def close(self, fd): os.close(fd)


def stamp(metadata):
    return (metadata.st_dev, metadata.st_ino, metadata.st_mode, metadata.st_size, metadata.st_mtime_ns,
            getattr(metadata, 'st_file_attributes', 0))


class ReadOnlyPinVerifier:
    def __init__(self, io=None):
        self.io = io if io is not None else LocalReadOnlyPinIO()

    def path_parts(self, path):
        base = r'C:\nvm4w' if path == NODE else ROOT
        relative = PureWindowsPath(path).relative_to(PureWindowsPath(base))
        current = base
        result = [base]
        for part in relative.parts:
            current = ntpath.join(current, part); result.append(current)
        return result

    def inspect_path(self, path):
        current = {}
        for part in self.path_parts(path):
            metadata = self.io.lstat(part)  # errors/denial propagate, never "absent"
            if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, 'st_file_attributes', 0) & 0x400:
                raise TransportFailure('PIN_REPARSE_REJECTED')
            if part == path:
                if not stat.S_ISREG(metadata.st_mode): raise TransportFailure('PIN_NOT_FILE')
            elif not stat.S_ISDIR(metadata.st_mode): raise TransportFailure('PIN_PARENT_NOT_DIRECTORY')
            current[part] = stamp(metadata)
        return current

    def verify(self, profile, profile_hash, clock):
        expected = profile['inputPins']
        now = clock()
        captured, total = now, 0
        for path in ALL_PINS:
            if clock() >= profile['workDeadlineMs']: raise TransportFailure('PREFLIGHT_DEADLINE')
            before = self.inspect_path(path); info = before[path]
            if info[3] > 134217728: raise TransportFailure('PIN_BYTE_LIMIT')
            fd = self.io.open(path)
            try:
                if stamp(self.io.fstat(fd)) != info: raise TransportFailure('PIN_OPEN_IDENTITY_CHANGED')
                digest, size = hashlib.sha256(), 0
                while True:
                    if clock() >= profile['workDeadlineMs']: raise TransportFailure('PREFLIGHT_DEADLINE')
                    chunk = self.io.read(fd, 1048576)
                    if not isinstance(chunk, bytes): raise TransportFailure('PIN_READ_TYPE')
                    if not chunk: break
                    if len(chunk) > 1048576: raise TransportFailure('PIN_READ_BOUND')
                    size += len(chunk); total += len(chunk)
                    if size > 134217728 or total > 268435456: raise TransportFailure('PIN_BYTE_LIMIT')
                    digest.update(chunk)
                if size != info[3] or digest.hexdigest() != expected[path] or stamp(self.io.fstat(fd)) != info:
                    raise TransportFailure('PIN_HASH_OR_IDENTITY_CHANGED')
                after = self.inspect_path(path)
                if before != after: raise TransportFailure('PIN_PATH_CHANGED')
            finally: self.io.close(fd)
        return {'profileHash':profile_hash,'run':profile['run'],'capturedAt':captured,
            'channelProgramHash':profile['channelProgramHash'],
            'channelExecutableSha256':expected[NODE], 'channelEntrySha256':expected[ENTRY]}


class TransportGate:
    scope = SCOPE
    def __init__(self, profile=None, program=None, authority=None, preflight=None, monitor=None, clock=None):
        raw = copy.deepcopy(profile or {})
        self.p = MappingProxyType(raw)
        self.program = copy.deepcopy(program)
        self.profile_hash = hashlib.sha256(json.dumps(raw,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        self.authority, self.pin_verifier, self.monitor = authority, preflight, monitor
        self.clock = clock or (lambda:int(time.time()*1000))
        self.claim = None
        self.claim_attempted = False
        self.launch_claimed = False
        self.validated_facts = None

    def context(self):
        return {'scope':SCOPE,'run':self.p['run'],'profileHash':self.profile_hash,
                'programHash':self.p['channelProgramHash'],'workDeadlineMs':self.p['workDeadlineMs'],
                'cleanupDeadlineMs':self.p['cleanupDeadlineMs'],'allowedRpc':('session.close',)}

    def validate(self):
        p=self.p
        current=hashlib.sha256(json.dumps(dict(p),sort_keys=True,separators=(',',':')).encode()).hexdigest()
        if current != self.profile_hash: raise TransportFailure('TRANSPORT_PROFILE_CHANGED')
        if p.get('executionEnabled') is not True: raise TransportFailure('EXECUTION_DISABLED')
        if (p.get('scope') != SCOPE or any(k in p for k in FORBIDDEN) or
                not re.fullmatch(r'\d{17}_[a-f0-9]{6}',p.get('run','')) or
                p.get('channelMaxProcesses') != 1 or p.get('channelMemoryBytes') != 1073741824 or
                p.get('maxChannelRequests') != 1 or p.get('allowedRpc') != ['session.close']):
            raise TransportFailure('TRANSPORT_SCOPE_OR_LIMITS_INVALID')
        fields=('startedAtMs','workDeadlineMs','cleanupDeadlineMs')
        if (any(type(p.get(k)) is not int for k in fields) or
                not 0 < p['workDeadlineMs']-p['startedAtMs'] <= 30000 or
                not 0 < p['cleanupDeadlineMs']-p['workDeadlineMs'] <= 120000):
            raise TransportFailure('TRANSPORT_DEADLINE_INVALID')
        pins=p.get('inputPins')
        if not isinstance(pins,dict) or set(pins)!=set(ALL_PINS) or any(not isinstance(v,str) or not re.fullmatch(r'[a-f0-9]{64}',v) for v in pins.values()):
            raise TransportFailure('TRANSPORT_PIN_INVENTORY_INVALID')
        expected={'executable':NODE,'nodeArgs':['--max-old-space-size=512'],'entry':ENTRY,
                  'entryArgs':['--run',p['run'],'--work-deadline',str(p['workDeadlineMs'])],'environment':{'NODE_ENV':'test'}}
        digest=hashlib.sha256(json.dumps(expected,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        if self.program != expected or p.get('channelProgramHash') != digest or p.get('channelExecutableSha256') != pins[NODE] or p.get('channelEntrySha256') != pins[ENTRY]:
            raise TransportFailure('TRANSPORT_PROGRAM_UNVERIFIED')

    def assert_authority(self):
        required=('assert_allowed','claim','assert_claim')
        if self.authority is None or any(not callable(getattr(self.authority,k,None)) for k in required):
            raise TransportFailure('AUTHORITY_UNBOUND')
        # Only the trusted control plane supplies this object. No implementation
        # here grants approval from JSON/boolean/filename or mints credentials.
        value=self.authority.assert_claim(self.claim,self.context()) if self.launch_claimed else self.authority.assert_allowed(self.context())
        if value is not None: raise TransportFailure('AUTHORITY_PROOF_TYPE_INVALID')

    def sample(self):
        if self.monitor is None or not callable(getattr(self.monitor,'assert_owned',None)) or not callable(getattr(self.monitor,'read_sample',None)):
            raise TransportFailure('LIVE_MONITOR_UNBOUND')
        context=self.context()
        if self.monitor.assert_owned(context) is not None: raise TransportFailure('MONITOR_OWNER_UNVERIFIED')
        sample=self.monitor.read_sample(context)  # existing authorized source only; no collector fallback
        if self.monitor.assert_owned(context) is not None: raise TransportFailure('MONITOR_OWNER_UNVERIFIED')
        now=self.clock()
        if (not isinstance(sample,dict) or sample.get('run')!=self.p['run'] or sample.get('status')!='SUCCESS' or
                type(sample.get('capturedAt')) is not int or not 0 <= now-sample['capturedAt'] <= 1000 or
                type(sample.get('availableBytes')) is not int or sample['availableBytes']<8589934592 or
                type(sample.get('freeDBytes')) is not int or sample['freeDBytes']<4294967296 or
                type(sample.get('committedBytes')) is not int or type(sample.get('commitLimitBytes')) is not int or
                sample['commitLimitBytes']<=0 or not 0 <= sample['committedBytes']/sample['commitLimitBytes'] < 0.9):
            raise TransportFailure('LIVE_SAMPLE_UNVERIFIED')
        return sample

    def preflight(self, profile_hash, cleanup=False):
        if profile_hash != self.profile_hash or cleanup: raise TransportFailure('PREFLIGHT_SCOPE_MISMATCH')
        self.validate();self.assert_authority()
        if self.pin_verifier is None or not callable(getattr(self.pin_verifier,'verify',None)):
            raise TransportFailure('PREFLIGHT_PRODUCER_UNBOUND')
        facts=self.pin_verifier.verify(self.p,self.profile_hash,self.clock)
        now=self.clock()
        if (not isinstance(facts,dict) or facts.get('run')!=self.p['run'] or facts.get('profileHash')!=self.profile_hash or
                type(facts.get('capturedAt')) is not int or not 0 <= now-facts['capturedAt']<=5000 or
                facts.get('channelProgramHash')!=self.p['channelProgramHash'] or
                facts.get('channelExecutableSha256')!=self.p['inputPins'][NODE] or
                facts.get('channelEntrySha256')!=self.p['inputPins'][ENTRY]):
            raise TransportFailure('PREFLIGHT_FACTS_UNVERIFIED')
        return facts

    def check(self, cleanup=False):
        self.validate();now=self.clock()
        end=self.p['cleanupDeadlineMs'] if cleanup else self.p['workDeadlineMs']
        if now<self.p['startedAtMs'] or now>=end: raise TransportFailure('TRANSPORT_DEADLINE')
        if cleanup:
            if not self.launch_claimed or self.validated_facts is None: raise TransportFailure('NO_OWNED_CLEANUP_AUTHORITY')
        else:
            self.assert_authority();self.sample()
            facts=self.preflight(self.profile_hash)
            self.sample();self.assert_authority()  # hash IO cannot refresh a stale sample or consent
            if self.clock()>=end: raise TransportFailure('TRANSPORT_DEADLINE')
            self.validated_facts=facts
        return end-self.clock()

    def claim_launch(self):
        if self.claim_attempted: raise TransportFailure('TRANSPORT_ATTEMPT_CONSUMED')
        self.check()
        self.claim_attempted = True  # uncertain broker outcome must never auto-retry
        claim=self.authority.claim(self.context())
        if claim is None or isinstance(claim,(bool,str,int,float,dict,list)):
            raise TransportFailure('TRUSTED_LAUNCH_CLAIM_UNAVAILABLE')
        self.claim,self.launch_claimed=claim,True
        self.assert_authority()


class TransportCloseSession:
    """Real cleanup-only session. It allocates no storage/container/DB resources."""
    scope = SCOPE
    def __init__(self, gate, owner):
        if getattr(gate,'scope',None)!=SCOPE or not callable(owner) or owner() is not True:
            raise TransportFailure('TRANSPORT_SESSION_SCOPE_INVALID')
        gate.check();self.gate,self.owner=gate,owner
        self.identity=str(uuid.uuid4());self.closed=False;self.sequence=0
        self.receipt={'handleErrors':[],'containers':[],'pending':[]}
    def binding(self):return {'run':self.gate.p['run'],'profileHash':self.gate.profile_hash,'session':self.identity}
    def dispatch(self, request):
        sequence=request.get('sequence') if isinstance(request,dict) else None
        response=self.binding()|{'sequence':sequence if type(sequence) is int else None,'ok':False}
        try:
            if (self.closed or not isinstance(request,dict) or set(request)!={'run','profileHash','session','sequence','op','args'} or
                    any(request.get(k)!=v for k,v in self.binding().items()) or type(sequence) is not int or sequence!=self.sequence+1 or
                    request.get('op')!='session.close' or request.get('args')!={}):
                raise TransportFailure('TRANSPORT_RPC_SCOPE_REJECTED')
            self.gate.check()
            if self.owner() is not True: raise TransportFailure('TRANSPORT_OWNER_REJECTED')
            self.sequence=sequence
            response.update(ok=True,value=self.close())
        except Exception:
            self.closed=True
            response['error']={'stage':'TRANSPORT_RPC_REJECTED','type':'TransportFailure','code':0}
        return response
    def close(self):
        self.closed=True
        return copy.deepcopy(self.receipt)  # truthful: this scope owns none of these resources
