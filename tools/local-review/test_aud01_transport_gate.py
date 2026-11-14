"""Transport boundary tests. All host authority, samples, IO and launch are fake.

Never invokes LocalReadOnlyPinIO, Kernel32, a collector, Node or Docker.
"""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import stat
import sys
import types
import unittest
from unittest.mock import Mock, patch


def load(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+'.py'))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


t=load('aud01_transport_gate')
b=load('aud01_owned_binding')
e=load('test_aud01_native_executor')
s=load('aud01_native_session')
NOW=1793577600000
RUN='20261102000000000_abcdef'


class Authority:
    def __init__(self):self.opaque=object();self.claims=0;self.denied=False;self.fail_claim=False
    def assert_allowed(self,context):
        if self.denied:raise PermissionError('synthetic denial')
        if context['allowedRpc']!=('session.close',):raise AssertionError('scope')
    def claim(self,context):
        self.claims+=1
        if self.fail_claim:raise OSError('synthetic uncertain claim')
        return self.opaque
    def assert_claim(self,claim,context):
        self.assert_allowed(context)
        if claim is not self.opaque:raise PermissionError('foreign claim')


class Monitor:
    def __init__(self):
        self.denied=False
        self.sample={'status':'SUCCESS','run':RUN,'capturedAt':NOW,'availableBytes':8589934592,
            'freeDBytes':4294967296,'committedBytes':1,'commitLimitBytes':2}
    def assert_owned(self,context):
        if self.denied:raise PermissionError('synthetic monitor denial')
    def read_sample(self,context):return self.sample.copy()


class MemoryPinIO:
    def __init__(self):
        self.data={p:('fixture:'+p).encode() for p in t.ALL_PINS}
        self.meta={};self.opened=[];self.closed=[];self.offset={};self.reads=0
        for path in t.ALL_PINS:
            for item in t.ReadOnlyPinVerifier(self).path_parts(path):
                if item not in self.meta:
                    self.meta[item]=types.SimpleNamespace(st_dev=1,st_ino=len(self.meta)+1,
                        st_mode=(stat.S_IFREG if item==path else stat.S_IFDIR)|0o600,
                        st_size=len(self.data[path]) if item==path else 0,
                        st_mtime_ns=1,st_file_attributes=0)
    def lstat(self,path):return copy.copy(self.meta[path])
    def open(self,path):self.opened.append(path);self.offset[path]=0;return path
    def fstat(self,fd):return self.lstat(fd)
    def read(self,fd,maximum):
        self.reads+=1;offset=self.offset[fd];out=self.data[fd][offset:offset+maximum]
        self.offset[fd]+=len(out);return out
    def close(self,fd):self.closed.append(fd)


class Fixture:
    def __init__(self,**overrides):
        self.io=MemoryPinIO();self.now=NOW;self.authority=Authority();self.monitor=Monitor()
        self.program={'executable':t.NODE,'nodeArgs':['--max-old-space-size=512'],'entry':t.ENTRY,
            'entryArgs':['--run',RUN,'--work-deadline',str(NOW+30000)],'environment':{'NODE_ENV':'test'}}
        self.profile={'scope':t.SCOPE,'executionEnabled':True,'run':RUN,'startedAtMs':NOW,
            'workDeadlineMs':NOW+30000,'cleanupDeadlineMs':NOW+90000,'channelMaxProcesses':1,
            'channelMemoryBytes':1073741824,'maxChannelRequests':1,'allowedRpc':['session.close'],
            'inputPins':{p:hashlib.sha256(data).hexdigest() for p,data in self.io.data.items()},
            'channelProgramHash':hashlib.sha256(json.dumps(self.program,sort_keys=True,separators=(',',':')).encode()).hexdigest()}
        self.profile.update(channelExecutableSha256=self.profile['inputPins'][t.NODE],
            channelEntrySha256=self.profile['inputPins'][t.ENTRY])
        args={'profile':self.profile,'program':self.program,'authority':self.authority,
            'preflight':t.ReadOnlyPinVerifier(self.io),'monitor':self.monitor,'clock':lambda:self.now}
        args.update(overrides);self.gate=t.TransportGate(**args)


class MemoryBackend:
    def __init__(self,gate,program):self.gate=gate;self.writes=[];self.launches=0;self.finishes=0
    def launch_owned(self,context):
        self.launches+=1
        return context|{'pid':123,'jobIdentity':'6d000000-0000-4000-8000-000000000002'}
    def assert_owned(self,context):return None
    def write_frame(self,raw,deadline):self.writes.append(json.loads(raw))
    def read_frame(self,maximum,deadline):
        binding=self.writes[0]['binding']
        request={k:binding[k] for k in ('run','profileHash','session')}
        return (json.dumps(request|{'sequence':1,'op':'session.close','args':{}})+'\n').encode()
    def finish_owned(self,deadline):
        self.finishes+=1
        return {'actualExitCode':0,'activeAfter':0,'handlesClosed':True,'forcedTerminationInvoked':False}


class TransportTests(unittest.TestCase):
    def test_default_and_missing_live_producers_block_before_pin_or_launch(self):
        with self.assertRaises(t.TransportFailure):t.TransportGate().check()
        for missing in ('authority','preflight','monitor'):
            with self.subTest(missing=missing):
                f=Fixture(**{missing:None})
                with self.assertRaises(t.TransportFailure):f.gate.check()
                self.assertEqual(f.authority.claims,0);self.assertEqual(f.io.reads,0)

    def test_transport_passes_without_lab_resources_and_claims_once(self):
        f=Fixture();self.assertEqual(f.gate.check(),30000)
        f.gate.claim_launch();self.assertEqual(f.authority.claims,1)
        with self.assertRaises(t.TransportFailure):f.gate.claim_launch()
        self.assertEqual(f.authority.claims,1)
        self.assertTrue(set(t.FORBIDDEN).isdisjoint(f.gate.p))

    def test_foreign_scope_lab_inputs_or_extra_operation_fail_closed(self):
        for changes in ({'scope':'AUD01_FULL_LAB'},{'dockerExe':'forbidden'},
                {'allowedRpc':['session.close','pg.start']},{'channelMaxProcesses':2}):
            with self.subTest(changes=changes):
                f=Fixture();p=f.profile|changes
                gate=t.TransportGate(p,f.program,f.authority,t.ReadOnlyPinVerifier(f.io),f.monitor,lambda:NOW)
                with self.assertRaises(t.TransportFailure):gate.check()
                self.assertEqual(f.io.reads,0)

    def test_profile_nested_mutation_is_rejected(self):
        f=Fixture();f.gate.p['inputPins'][t.ENTRY]='f'*64
        with self.assertRaisesRegex(t.TransportFailure,'PROFILE_CHANGED'):f.gate.check()
        self.assertEqual(f.io.reads,0)

    def test_authority_denial_and_boolean_claim_are_not_proof(self):
        f=Fixture();f.authority.denied=True
        with self.assertRaises(PermissionError):f.gate.check()
        self.assertEqual(f.io.reads,0)
        f=Fixture();f.authority.claim=Mock(return_value=True)
        with self.assertRaises(t.TransportFailure):f.gate.claim_launch()
        with self.assertRaisesRegex(t.TransportFailure,'ATTEMPT_CONSUMED'):f.gate.claim_launch()
        self.assertEqual(f.authority.claim.call_count,1)

    def test_uncertain_claim_never_retried(self):
        f=Fixture();f.authority.fail_claim=True
        with self.assertRaises(OSError):f.gate.claim_launch()
        with self.assertRaisesRegex(t.TransportFailure,'ATTEMPT_CONSUMED'):f.gate.claim_launch()
        self.assertEqual(f.authority.claims,1);self.assertFalse(f.gate.launch_claimed)

    def test_denied_stale_partial_or_wrong_context_monitor_blocks(self):
        for changes in ({'status':'DENIED'},{'capturedAt':NOW-1001},{'run':'foreign'},
                {'availableBytes':8589934591},{'freeDBytes':4294967295},
                {'committedBytes':90,'commitLimitBytes':100},{'committedBytes':None}):
            with self.subTest(changes=changes):
                f=Fixture();f.monitor.sample.update(changes)
                with self.assertRaises(t.TransportFailure):f.gate.check()
                self.assertEqual(f.io.reads,0)
        f=Fixture();f.monitor.denied=True
        with self.assertRaises(PermissionError):f.gate.check()
        self.assertEqual(f.io.reads,0)

    def test_deadline_and_cleanup_are_original_and_owned_only(self):
        f=Fixture()
        with self.assertRaises(t.TransportFailure):f.gate.check(cleanup=True)
        f.gate.claim_launch();f.monitor.denied=True;f.now=NOW+30000
        with self.assertRaises(t.TransportFailure):f.gate.check()
        self.assertEqual(f.gate.check(cleanup=True),60000)
        f.now=NOW+90000
        with self.assertRaises(t.TransportFailure):f.gate.check(cleanup=True)

    def test_pin_delay_cannot_hide_new_monitor_or_authority_denial(self):
        for producer in ('monitor','authority'):
            f=Fixture();verify=f.gate.pin_verifier.verify
            def late(*args):
                facts=verify(*args)
                getattr(f,producer).denied=True
                return facts
            f.gate.pin_verifier.verify=late
            with self.assertRaises(PermissionError):f.gate.check()
            self.assertIsNone(f.gate.validated_facts)

    def test_pin_verifier_hashes_all_exact_inputs_and_closes(self):
        f=Fixture();facts=f.gate.preflight(f.gate.profile_hash)
        self.assertEqual(facts['capturedAt'],NOW)
        self.assertEqual(f.io.opened,list(t.ALL_PINS));self.assertEqual(f.io.closed,f.io.opened)
        # A same-size content tamper with unchanged stat cannot pass a cache.
        f.io.data[t.NODE]=b'x'*len(f.io.data[t.NODE])
        with self.assertRaises(t.TransportFailure):f.gate.preflight(f.gate.profile_hash)
        self.assertEqual(f.io.closed,f.io.opened)

    def test_pin_reparse_missing_or_denied_never_follows_or_retries(self):
        f=Fixture();f.io.meta[t.ROOT].st_file_attributes=0x400
        with self.assertRaisesRegex(t.TransportFailure,'REPARSE'):f.gate.check()
        self.assertEqual(f.io.opened,[t.NODE]);self.assertEqual(f.io.closed,[t.NODE])
        for failure in (FileNotFoundError(),PermissionError()):
            f=Fixture();f.io.open=Mock(side_effect=failure)
            with self.assertRaises(type(failure)):f.gate.check()
            self.assertEqual(f.io.open.call_count,1)

    def test_pin_open_identity_and_partial_read_failure_close_handle(self):
        f=Fixture();original=f.io.fstat
        def moved(fd):
            value=original(fd);value.st_ino+=1;return value
        f.io.fstat=moved
        with self.assertRaisesRegex(t.TransportFailure,'IDENTITY_CHANGED'):f.gate.check()
        self.assertEqual(f.io.opened,f.io.closed)
        f=Fixture();f.io.read=Mock(side_effect=OSError('synthetic read failure'))
        with self.assertRaises(OSError):f.gate.check()
        self.assertEqual(f.io.opened,f.io.closed)

    def test_pin_size_and_deadline_bounds_stop_before_or_during_read(self):
        f=Fixture();f.io.meta[t.NODE].st_size=134217729
        with self.assertRaisesRegex(t.TransportFailure,'BYTE_LIMIT'):f.gate.check()
        self.assertEqual(f.io.opened,[])
        f=Fixture();read=f.io.read
        def late(fd,maximum):f.now=NOW+30000;return read(fd,maximum)
        f.io.read=late
        with self.assertRaisesRegex(t.TransportFailure,'DEADLINE'):f.gate.check()
        self.assertEqual(f.io.opened,f.io.closed)

    def test_close_only_session_rejects_lab_and_foreign_requests(self):
        for op in ('root.open','file.read','pg.start','scanner.scan','container.stop','arbitrary.command'):
            f=Fixture();session=t.TransportCloseSession(f.gate,lambda:True)
            result=session.dispatch(session.binding()|{'sequence':1,'op':op,'args':{}})
            self.assertFalse(result['ok']);self.assertTrue(session.closed)
        for changes in ({'run':'foreign'},{'profileHash':'foreign'},{'session':'foreign'},
                {'sequence':2},{'args':{'credential':'SECRET'}},{'sequence':'SECRET'}):
            f=Fixture();session=t.TransportCloseSession(f.gate,lambda:True)
            request=session.binding()|{'sequence':1,'op':'session.close','args':{}}|changes
            result=session.dispatch(request);self.assertFalse(result['ok']);self.assertNotIn('SECRET',str(result))

    def test_close_is_idempotent_but_rpc_replay_is_denied(self):
        f=Fixture();session=t.TransportCloseSession(f.gate,lambda:True)
        request=session.binding()|{'sequence':1,'op':'session.close','args':{}}
        first=session.dispatch(request);self.assertTrue(first['ok'])
        self.assertEqual(session.close(),first['value']);self.assertFalse(session.dispatch(request)['ok'])

    def test_full_lab_gate_and_native_session_reject_transport(self):
        f=e.Fixture();f.gate.check()  # full fake baseline still requires its actual contract
        for scope in (t.SCOPE,'foreign'):
            full=e.x.Gate(e.profile()|{'scope':scope},f.authority,f.preflight,f.monitor,lambda:f.now)
            with self.assertRaisesRegex(e.x.ExecutorFailure,'FULL_LAB_SCOPE_REQUIRED'):full.check()
        f.monitor.return_value=None;f.monitor.side_effect=None
        with self.assertRaises(e.x.ExecutorFailure):f.gate.check()
        owner=Mock(return_value=True)
        with self.assertRaisesRegex(ValueError,'FULL_LAB_SCOPE_REQUIRED'):
            s.NativeSession(None,None,Fixture().gate,owner)
        owner.assert_not_called()

    def test_factory_denies_cross_scope_and_capability_injection_before_provider(self):
        f=Fixture()
        for kwargs in ({'session_factory':Mock()},{'credential_lease':Mock()},{'port_probe':Mock()}):
            result=b.run_windows_owned_binding(f.gate,f.program,**kwargs)
            self.assertEqual(result['failure'],'CHANNEL_SCOPE_MISMATCH');self.assertFalse(result['attempted'])
        self.assertEqual(f.io.reads,0);self.assertEqual(f.authority.claims,0)

    def test_factory_binds_real_close_session_with_memory_backend_only(self):
        f=Fixture();created=[]
        def provider(gate,program):
            backend=MemoryBackend(gate,program);created.append(backend);return backend
        fake=types.SimpleNamespace(__file__=str(Path(__file__).with_name('aud01_windows_duplex.py')),WindowsOwnedDuplex=provider)
        with patch.dict(sys.modules,{'tbpsr_aud01_windows_duplex':fake,'tbpsr_aud01_transport_gate':t}):
            result=b.run_windows_owned_binding(f.gate,f.program)
        self.assertEqual((result['outcome'],result['requests']),('NORMAL',1))
        self.assertEqual(f.authority.claims,1);self.assertEqual(created[0].finishes,1)
        self.assertEqual(result['pgControlAcceptance'],'NOT_ASSERTED')
        self.assertEqual(created[0].writes[-1]['value'],{'handleErrors':[],'containers':[],'pending':[]})

    def test_missing_producer_factory_stays_blocked_with_no_attempt(self):
        f=Fixture(monitor=None)
        fake=types.SimpleNamespace(__file__=str(Path(__file__).with_name('aud01_windows_duplex.py')),WindowsOwnedDuplex=MemoryBackend)
        with patch.dict(sys.modules,{'tbpsr_aud01_windows_duplex':fake}):
            result=b.run_windows_owned_binding(f.gate,f.program)
        self.assertEqual(result['outcome'],'BLOCKED');self.assertFalse(result['attempted'])
        self.assertEqual(result['failure'],'LIVE_MONITOR_UNBOUND');self.assertEqual(f.io.reads,0)


if __name__=='__main__':unittest.main()
