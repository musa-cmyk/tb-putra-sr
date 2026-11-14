"""Owned launcher glue tests: every launcher/IO/session/gate is synthetic."""
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import Mock

spec=importlib.util.spec_from_file_location('aud01_binding',Path(__file__).with_name('aud01_owned_binding.py'))
b=importlib.util.module_from_spec(spec);spec.loader.exec_module(b)
RUN='20261102000000000_abcdef'; HASH='a'*64


class Gate:
    p={'run':RUN,'workDeadlineMs':10000,'cleanupDeadlineMs':70000,'channelMaxProcesses':1,
       'channelMemoryBytes':1073741824,'maxChannelRequests':16}
    profile_hash=HASH
    def check(self): return 1000


class Session:
    def __init__(self):self.closed=0;self.fail=False
    def binding(self):return {'run':RUN,'profileHash':HASH,'session':'6d000000-0000-4000-8000-000000000001'}
    def dispatch(self,r):return self.binding()|{'sequence':r['sequence'],'ok':not self.fail,'value':None}
    def close(self):
        self.closed+=1
        return {'handleErrors':[],'containers':[],'pending':[]}


class Backend:
    def __init__(self):
        self.calls=[];self.frames=[];self.writes=[];self.bad=False;self.force=False
    def launch_owned(self,context):
        self.calls.append(('launch',context.copy()))
        return context|{'pid':123,'jobIdentity':'6d000000-0000-4000-8000-000000000002','profileHash':'foreign' if self.bad else HASH}
    def assert_owned(self,context):self.calls.append(('owner',context.copy()))
    def read_frame(self,max_bytes,deadline):
        self.calls.append(('read',max_bytes,deadline))
        return self.frames.pop(0) if self.frames else None
    def write_frame(self,frame,deadline):self.writes.append((frame,deadline))
    def finish_owned(self,deadline):
        self.calls.append(('finish',deadline))
        return {'actualExitCode':0,'activeAfter':0,'handlesClosed':True,'forcedTerminationInvoked':self.force}


class BindingTests(unittest.TestCase):
    def setUp(self):self.backend=Backend();self.session=Session();self.gate=Gate()
    def factory(self,owner):self.assertTrue(owner());return self.session
    def run_bound(self):return b.run_owned_binding(self.backend,self.gate,self.factory)
    def test_unavailable_legacy_backend_stops_before_gate_factory_or_resource(self):
        class Legacy: # source existing API shape; never instantiate WinDLL
            def launch_synthetic(self):pass
            def request_stop(self):pass
            def wait(self):pass
        factory,gate=Mock(),Mock()
        r=b.run_owned_binding(Legacy(),gate,factory)
        self.assertEqual(r['failure'],'OWNED_BOUNDED_DUPLEX_UNAVAILABLE')
        self.assertFalse(r['attempted']);factory.assert_not_called();gate.check.assert_not_called()
    def test_absent_actual_gate_and_missing_profile_limits_never_launch(self):
        r=b.run_owned_binding(self.backend,None,self.factory)
        self.assertFalse(r['attempted']);self.assertEqual(self.backend.calls,[])
        self.gate=Gate();self.gate.p=dict(Gate.p);del self.gate.p['channelMaxProcesses']
        self.assertFalse(self.run_bound()['attempted']);self.assertEqual(self.backend.calls,[])
    def test_normal_channel_exit_is_not_pg_or_application_acceptance(self):
        frame=self.session.binding()|{'sequence':1,'op':'root.open','args':{}}
        self.backend.frames=[(json.dumps(frame)+'\n').encode(),None]
        r=self.run_bound()
        self.assertEqual((r['outcome'],r['requests']),('NORMAL',1))
        self.assertEqual(r['pgControlAcceptance'],'NOT_ASSERTED')
        boot=json.loads(self.backend.writes[0][0]);self.assertEqual(boot['kind'],'AUD01_SESSION')
        self.assertEqual(boot['binding']['profileHash'],HASH)
        self.assertTrue(all(deadline==10000 for _,deadline in self.backend.writes))
        self.assertEqual(self.backend.calls[-1],('finish',70000));self.assertEqual(self.session.closed,1)
    def test_wrong_context_after_partial_launch_still_finishes_owned_job_once(self):
        self.backend.bad=True
        r=self.run_bound()
        self.assertEqual(r['outcome'],'UNVERIFIED');self.assertEqual(self.session.closed,0)
        self.assertEqual(sum(c[0]=='finish' for c in self.backend.calls),1)
    def test_bad_private_frame_does_not_echo_payload_and_finalizes(self):
        for frame in [b'{}\n{}\n',b'SECRET\xff\n',b'x'*1500002]:
            self.backend=Backend();self.session=Session();self.backend.frames=[frame]
            r=self.run_bound()
            self.assertEqual(r['outcome'],'UNVERIFIED');self.assertNotIn('SECRET',str(r));self.assertEqual(self.session.closed,1)
    def test_private_failure_or_request_ceiling_does_not_retry(self):
        self.session.fail=True
        frame=self.session.binding()|{'sequence':1,'op':'root.open','args':{}}
        self.backend.frames=[(json.dumps(frame)+'\n').encode()]
        r=self.run_bound();self.assertEqual(r['requests'],1);self.assertEqual(r['failure'],'PRIVATE_OPERATION_REJECTED')
        self.assertEqual(sum(c[0]=='read' for c in self.backend.calls),1)
    def test_forced_receipt_is_never_normal(self):
        self.backend.force=True
        self.assertEqual(self.run_bound()['outcome'],'FORCED')
    def test_request_ceiling_stops_without_reading_or_retrying_next_frame(self):
        self.gate=Gate();self.gate.p=dict(Gate.p,maxChannelRequests=1)
        frame=self.session.binding()|{'sequence':1,'op':'root.open','args':{}}
        self.backend.frames=[(json.dumps(frame)+'\n').encode(),b'not consumed\n']
        result=self.run_bound()
        self.assertEqual(result['failure'],'PRIVATE_REQUEST_LIMIT')
        self.assertEqual(result['requests'],1)
        self.assertEqual(sum(c[0]=='read' for c in self.backend.calls),1)
        self.assertEqual(len(self.backend.frames),1)
    def test_actual_monitor_denial_stops_before_launch_without_fallback(self):
        self.gate=Mock(p=Gate.p,profile_hash=HASH);self.gate.check.side_effect=RuntimeError('synthetic monitor unavailable')
        r=self.run_bound();self.assertFalse(r['attempted']);self.assertEqual(self.backend.calls,[])


if __name__=='__main__':unittest.main()
