"""Real provider methods with a fake Kernel32 boundary; no native API calls."""
import copy
import ctypes as c
from ctypes import wintypes as w
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch
import uuid


def load(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+'.py'))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module

d=load('aud01_windows_duplex'); catalog=load('windows-catalog-job')
binding=load('aud01_owned_binding')
INITIAL=1793577600000;RUN='20261102000000000_abcdef'


class Fn:
    def __init__(self, fn):self.fn=fn
    def __call__(self,*args):return self.fn(*args)


class Clock:
    now=INITIAL
    def __call__(self):return self.now


class Gate:
    scope = 'AUD01_FULL_LAB'
    def __init__(self,clock,program):
        self.clock,self.allowed,self.monitor,self.checks=clock,True,True,0
        digest=hashlib.sha256(json.dumps(program,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        self.p={'run':RUN,'workDeadlineMs':INITIAL+1000,'cleanupDeadlineMs':INITIAL+7000,
            'channelMaxProcesses':1,'channelMemoryBytes':1073741824,'maxChannelRequests':16,
            'channelProgramHash':digest,'channelExecutableSha256':'b'*64,'channelEntrySha256':'c'*64}
        self.profile_hash='a'*64
    def check(self):
        self.checks+=1
        if not self.allowed or not self.monitor:raise d.DuplexFailure('SYNTHETIC_GATE_DENIED')
        if self.clock()>=self.p['workDeadlineMs']:raise d.DuplexFailure('SYNTHETIC_WORK_DEADLINE')
        return self.p['workDeadlineMs']-self.clock()
    def preflight(self,digest,cleanup):
        return {k:self.p[k] for k in ('channelProgramHash','channelExecutableSha256','channelEntrySha256')}


class Kernel:
    def __init__(self,clock):
        self.clock=clock;self.last=0;self.next=100;self.handles={};self.calls=[];self.functions={};self.ops={}
        self.active=0;self.exit=0;self.queue=bytearray();self.writes=bytearray();self.resumed=False
        self.hold_read=self.hold_write=self.cancel_never=self.cancel_race=False
        self.bad_peer=self.fail_assign=self.fail_resume=self.ignore_eof=False
        self.missing=None;self.write_limit=None;self.read_limit=None
        self.fail_close_kind=None;self.closed=[];self.cancel_calls=0
        self.fail_output_create=False
        self.on_wait=None
    def new(self,kind,**meta):
        self.next+=1;self.handles[self.next]={'kind':kind,'closed':False}|meta;return self.next
    def __getattr__(self,name):
        if name==self.missing:raise AttributeError(name)
        if name not in self.functions:self.functions[name]=Fn(lambda *args:self.call(name,*args))
        return self.functions[name]
    def error(self,code):self.last=code;return False
    @staticmethod
    def number(pointer,value,kind=w.DWORD):c.cast(pointer,c.POINTER(kind)).contents.value=value
    def complete(self,op,error=0):
        op['done']=True;op['error']=error;op['ov'].internal=0 if not error else 0xC0000120
        if op['kind']=='write' and not error and not op.get('written'):
            self.writes.extend(op['data']);op['written']=True
    def call(self,name,*a):
        self.calls.append((name,a))
        if name=='CreateJobObjectW':return self.new('job')
        if name=='SetInformationJobObject':return True
        if name=='CreateEventW':return self.new('event',manual=a[1],inherit=a[0])
        if name=='CreateNamedPipeW':
            if self.fail_output_create and a[1]&1:
                self.last=5;return c.c_void_p(-1).value
            return self.new('pipe',name=a[0],role='input' if a[1]&2 else 'output',client=None)
        if name=='CreateFileW':
            server=next(h for h,m in self.handles.items() if m.get('name')==a[0] and m['kind']=='pipe')
            child=self.new('client',server=server);self.handles[server]['client']=child;return child
        if name=='ConnectNamedPipe':return self.error(d.CONNECTED)
        if name=='GetNamedPipeClientProcessId':self.number(a[1],999 if self.bad_peer else 500);return True
        if name=='GetCurrentProcessId':return 500
        if name=='InitializeProcThreadAttributeList':
            if a[0] is None:self.number(a[3],128,c.c_size_t);return False
            return True
        if name in ('UpdateProcThreadAttribute','SetHandleInformation'):return True
        if name=='DeleteProcThreadAttributeList':return None
        if name=='CreateProcessW':
            info=c.cast(a[-1],c.POINTER(catalog.ProcessInfo)).contents
            info.process=self.new('process');info.thread=self.new('thread');info.pid=4001;info.tid=4002
            self.active=1;return True
        if name=='AssignProcessToJobObject':return not self.fail_assign or self.error(5)
        if name=='IsProcessInJob':self.number(a[2],1,w.BOOL);return True
        if name=='ResumeThread':
            if self.fail_resume:return 0xFFFFFFFF
            self.resumed=True;return 1
        if name=='QueryInformationJobObject':
            data=c.cast(a[2],c.POINTER(catalog.Accounting)).contents;data.active=self.active;return True
        if name=='GetExitCodeProcess':self.number(a[1],self.exit);return True
        if name=='WaitForSingleObject':
            meta=self.handles[a[0]]
            if meta['kind']=='process':
                if not self.active:return 0
                self.clock.now+=a[1]
                if a[1] and self.on_wait:self.on_wait()
                return 0 if not self.active else 258
            matching=[op for op in self.ops.values() if op['ov'].event==a[0]]
            if any(op['done'] for op in matching):return 0
            self.clock.now+=a[1]
            if a[1] and self.on_wait:self.on_wait()
            return 258
        if name in ('ReadFile','WriteFile'):
            assert a[3] is None and a[4] is not None,'must be asynchronous'
            kind='read' if name=='ReadFile' else 'write'
            if kind=='read' and not self.queue and not self.hold_read:return self.error(d.BROKEN)
            pointer=c.cast(a[4],c.POINTER(d.Overlapped));ov=pointer.contents;key=c.addressof(ov)
            count=min(a[2],len(self.queue),self.read_limit or a[2]) if kind=='read' else min(a[2],self.write_limit or a[2])
            if kind=='read':
                data=bytes(self.queue[:count]);del self.queue[:count]
                if data:c.memmove(a[1],data,len(data))
            else:data=c.string_at(a[1],count)
            op={'ov':ov,'kind':kind,'done':False,'error':0,'count':count,'data':data}
            self.ops[key]=op
            if (kind=='read' and self.hold_read) or (kind=='write' and self.hold_write):
                ov.internal=d.STATUS_PENDING;return self.error(d.PENDING)
            self.complete(op);return True
        if name=='GetOverlappedResult':
            ov=c.cast(a[1],c.POINTER(d.Overlapped)).contents;op=self.ops.get(c.addressof(ov))
            if op is None:return self.error(87)
            if not op['done']:return self.error(d.INCOMPLETE)
            self.number(a[2],op['count'])
            return True if not op['error'] else self.error(op['error'])
        if name=='CancelIoEx':
            self.cancel_calls+=1;ov=c.cast(a[1],c.POINTER(d.Overlapped)).contents;op=self.ops[c.addressof(ov)]
            if self.cancel_never:return True
            self.complete(op,0 if self.cancel_race else d.ABORTED)
            return self.error(d.NOT_FOUND) if self.cancel_race else True
        if name in ('TerminateJobObject','TerminateProcess'):
            self.active=0;self.exit=1;return True
        if name=='CloseHandle':
            h=a[0];meta=self.handles[h]
            if self.fail_close_kind==meta['kind']:return self.error(5)
            assert not meta['closed'],'double close'
            if meta['kind']=='event':
                assert all(op['done'] for op in self.ops.values() if op['ov'].event==h),'freed pending OVERLAPPED'
            meta['closed']=True;self.closed.append(h)
            if meta['kind']=='pipe' and meta['role']=='input' and not self.ignore_eof and self.resumed:self.active=0
            if meta['kind']=='job' and self.active:self.active=0;self.exit=1
            return True
        raise AssertionError('unexpected fake API '+name)


class ProviderTests(unittest.TestCase):
    def setUp(self):
        d.QUARANTINE.clear();d.RETAINED_HANDLES.clear()
        self.clock=Clock();self.kernel=Kernel(self.clock)
        self.program={'executable':r'C:\nvm4w\nodejs\node.exe','nodeArgs':['--max-old-space-size=512'],
            'entry':d.ROOT+r'\tools\local-review\aud01_synthetic_fixture.mjs','entryArgs':[], 'environment':{'NODE_ENV':'test'}}
        self.gate=Gate(self.clock,self.program);kernel=self.kernel
        class Job(catalog.WindowsJob):
            def __init__(self,run):
                self.run,self.identity=run,'6d000000-0000-4000-8000-000000000009'
                self.job=self.event=self.process=self.thread=None
                self.stop_pipe=self.child_input=self.log=None
                self.pid=None;self.assigned=self.resumed=self.forced=False;self.unassigned_terminated=False
                self.k=kernel
        ns=types.SimpleNamespace(**{n:getattr(catalog,n) for n in ('SecurityAttributes','ExtendedLimits','StartupInfoEx','ProcessInfo')},WindowsJob=Job)
        self.patches=[patch.object(d,'load_catalog_backend',return_value=ns),
            patch.object(c,'get_last_error',side_effect=lambda:self.kernel.last),
            patch.object(uuid,'uuid4',side_effect=(uuid.UUID(int=i) for i in range(1,1000))),
            patch('os.environ',{'SYSTEMROOT':'C:\\synthetic','TEMP':'C:\\synthetic-temp'})]
        for p in self.patches:p.start()
        self.provider=d.WindowsOwnedDuplex(self.gate,self.program,self.clock)
    def tearDown(self):
        for p in reversed(self.patches):p.stop()
        # Fake objects only; production never discards an unresolved quarantine.
        d.QUARANTINE.clear();d.RETAINED_HANDLES.clear()
    def context(self):
        p=self.gate.p
        return {'run':RUN,'profileHash':self.gate.profile_hash,'workDeadlineMs':p['workDeadlineMs'],
            'cleanupDeadlineMs':p['cleanupDeadlineMs'],'maxProcesses':1,'jobMemoryBytes':1073741824}
    def launch(self):return self.provider.launch_owned(self.context())
    def finish(self):return self.provider.finish_owned(self.gate.p['cleanupDeadlineMs'])
    def test_default_disabled_and_pins_rejected_before_any_kernel_resource(self):
        with self.assertRaises(d.DuplexFailure):d.WindowsOwnedDuplex().launch_owned({})
        self.gate.p['channelProgramHash']='f'*64
        with self.assertRaises(d.DuplexFailure):self.launch()
        self.assertEqual(self.kernel.handles,{})
    def test_concrete_launch_flags_limits_peer_and_inheritance(self):
        proof=self.launch();self.assertEqual(proof['pid'],4001)
        named=[args for name,args in self.kernel.calls if name=='CreateNamedPipeW']
        self.assertEqual(len(named),2)
        self.assertTrue(all(args[1]&0x40000000 and args[1]&0x80000 and args[2]==8 and args[3]==1 and args[-1] is None for args in named))
        call=next(args for name,args in self.kernel.calls if name=='CreateProcessW')
        self.assertTrue(call[5]&4);self.assertFalse(call[5]&0x1000000)
        methods=[name for name,args in self.kernel.calls]
        self.assertLess(methods.index('AssignProcessToJobObject'),methods.index('ResumeThread'))
        configured=[c.cast(args[2],c.POINTER(catalog.ExtendedLimits)).contents for name,args in self.kernel.calls if name=='SetInformationJobObject'][-1]
        self.assertEqual(configured.basic.active_limit,1);self.assertEqual(configured.job_memory,1073741824)
        self.assertTrue(configured.basic.flags&0x2000 and configured.basic.flags&0x200)
        self.assertEqual(self.finish()['outcome'],'NORMAL')
        self.assertTrue(all(m['closed'] for m in self.kernel.handles.values()))
    def test_bounded_frames_partial_writes_and_fragmented_reads(self):
        self.launch();self.kernel.write_limit=3;self.kernel.read_limit=2
        frame=b'{"ok":true}\n';self.provider.write_frame(frame,INITIAL+1000)
        self.assertEqual(self.kernel.writes,frame)
        self.kernel.queue.extend(frame)
        self.assertEqual(self.provider.read_frame(d.MAX_FRAME+1,INITIAL+1000),frame)
        self.finish()
    def test_timeout_cancel_drain_then_no_stale_reuse(self):
        self.launch();self.kernel.hold_write=True
        with self.assertRaises(Exception):self.provider.write_frame(b'{}\n',INITIAL+1000)
        self.assertEqual(self.kernel.cancel_calls,1)
        self.assertFalse(d.QUARANTINE)
        with self.assertRaises(Exception):self.provider.write_frame(b'{}\n',INITIAL+1000)
        self.finish()
    def test_cancel_not_found_race_still_observes_actual_completion_without_retry(self):
        self.launch();self.kernel.hold_write=self.kernel.cancel_race=True
        with self.assertRaises(Exception):self.provider.write_frame(b'{}\n',INITIAL+1000)
        self.assertEqual(self.kernel.cancel_calls,1);self.assertEqual(self.kernel.writes,b'{}\n')
        self.assertFalse(d.QUARANTINE);self.finish()
    def test_unsettled_cancellation_retains_buffer_and_blocks_new_launch(self):
        self.launch();self.kernel.hold_read=self.kernel.cancel_never=True
        with self.assertRaises(Exception):self.provider.read_frame(d.MAX_FRAME+1,INITIAL+1000)
        self.assertEqual(len(d.QUARANTINE),1)
        endpoint,op=d.QUARANTINE[0]
        self.assertIsNotNone(op.buffer);self.assertFalse(self.kernel.handles[op.event]['closed'])
        self.assertFalse(self.kernel.handles[endpoint.handle]['closed'])
        receipt=self.finish();self.assertTrue(receipt['requiresOwnerWorkerExit']);self.assertFalse(receipt['handlesClosed'])
        with self.assertRaises(d.DuplexFailure):d.WindowsOwnedDuplex(self.gate,self.program).launch_owned(self.context())
    def test_monitor_failure_cancels_inflight_owned_io_without_alternate_collector(self):
        self.launch();self.kernel.hold_read=True
        self.kernel.on_wait=lambda:setattr(self.gate,'monitor',False)
        with self.assertRaises(Exception):self.provider.read_frame(d.MAX_FRAME+1,INITIAL+1000)
        self.assertEqual(self.kernel.cancel_calls,1);self.assertFalse(d.QUARANTINE);self.finish()
    def test_peer_mismatch_releases_owned_resources_without_transferring_data(self):
        self.kernel.bad_peer=True
        with self.assertRaises(Exception):self.launch()
        self.assertFalse(any(n in ('ReadFile','WriteFile','CreateProcessW') for n,a in self.kernel.calls))
        self.finish();self.assertTrue(all(m['closed'] for m in self.kernel.handles.values()))
    def test_missing_required_api_fails_before_handle_allocation(self):
        self.kernel.missing='CancelIoEx'
        with self.assertRaises(AttributeError):self.launch()
        self.assertEqual(self.kernel.handles,{})
        self.finish()
    def test_partial_assignment_failure_terminates_only_own_suspended_handle(self):
        self.kernel.fail_assign=True
        with self.assertRaises(Exception):self.launch()
        r=self.finish();self.assertTrue(r['forcedTerminationInvoked']);self.assertEqual(r['activeAfter'],0)
        self.assertEqual(sum(n=='TerminateProcess' for n,a in self.kernel.calls),1)
    def test_unresponsive_child_forced_once_and_receipt_preserved(self):
        self.launch();self.kernel.ignore_eof=True
        first=self.finish();self.assertEqual(first['outcome'],'FORCED')
        self.assertEqual(self.finish(),first)
        self.assertEqual(sum(n=='TerminateJobObject' for n,a in self.kernel.calls),1)
    def test_stale_context_deadline_oversize_and_consumed_identity(self):
        self.launch()
        with self.assertRaises(Exception):self.provider.assert_owned(self.context()|{'run':'foreign'})
        with self.assertRaises(Exception):self.provider.write_frame(b'{}\n',INITIAL+2000)
        with self.assertRaises(Exception):self.provider.write_frame(b'x'*(d.MAX_FRAME+1)+b'\n',INITIAL+1000)
        self.finish()
        with self.assertRaises(Exception):self.launch()
    def test_caller_program_mutation_cannot_change_reviewed_launch(self):
        self.program['entryArgs'].append('injected')
        self.launch()
        args=next(a for n,a in self.kernel.calls if n=='CreateProcessW')
        self.assertNotIn('injected',args[1].value);self.finish()
    def test_frame_limit_and_truncated_eof_do_not_return_partial_payload(self):
        self.launch();self.kernel.queue.extend(b'partial')
        with self.assertRaises(Exception):self.provider.read_frame(d.MAX_FRAME+1,INITIAL+1000)
        self.finish()
    def test_client_close_failure_never_retries_or_reports_normal(self):
        self.kernel.fail_close_kind='client'
        with self.assertRaises(Exception):self.launch()
        r=self.finish()
        self.assertFalse(r['handlesClosed']);self.assertEqual(r['outcome'],'UNVERIFIED')
        self.assertTrue(r['requiresOwnerWorkerExit'])
        client_calls=[a[0] for n,a in self.kernel.calls if n=='CloseHandle' and self.kernel.handles[a[0]]['kind']=='client']
        self.assertEqual(len(client_calls),len(set(client_calls)))
        self.assertEqual(self.finish(),r)
    def test_event_close_failure_still_closes_other_owned_handles(self):
        self.kernel.fail_close_kind='event'
        with self.assertRaises(Exception):self.launch()
        r=self.finish();self.assertFalse(r['handlesClosed'])
        self.assertTrue(all(m['closed'] for m in self.kernel.handles.values() if m['kind']!='event'))
    def test_factory_connects_concrete_provider_binding_and_session_with_fake_kernel(self):
        public={'run':RUN,'profileHash':self.gate.profile_hash,'session':'6d000000-0000-4000-8000-000000000003'}
        request=public|{'sequence':1,'op':'session.close','args':{}}
        self.kernel.queue.extend((json.dumps(request)+'\n').encode())
        class Session:
            def binding(self):return public.copy()
            def dispatch(self,r):return public|{'sequence':r['sequence'],'ok':True,'value':None}
            def close(self):return {'handleErrors':[],'containers':[],'pending':[]}
        def factory(owner):self.assertTrue(owner());return Session()
        key='tbpsr_aud01_windows_duplex'
        with patch.dict(sys.modules,{key:d}):
            r=binding.run_windows_owned_binding(self.gate,self.program,factory)
        self.assertEqual(r['outcome'],'NORMAL');self.assertEqual(r['requests'],1)
        frames=[json.loads(f) for f in self.kernel.writes.splitlines()]
        self.assertEqual(frames[0]['kind'],'AUD01_SESSION');self.assertTrue(frames[1]['ok'])
        self.assertTrue(all(m['closed'] for m in self.kernel.handles.values()))
    def test_default_factory_without_actual_producers_never_constructs_native_resource(self):
        default=binding.run_windows_owned_binding()
        self.assertFalse(default['attempted']);self.assertEqual(default['failure'],'ACTUAL_PRODUCERS_UNBOUND')
        self.gate.monitor=False
        with patch.dict(sys.modules,{'tbpsr_aud01_windows_duplex':d}):
            r=binding.run_windows_owned_binding(self.gate,self.program,lambda _:None)
        self.assertFalse(r['attempted']);self.assertEqual(self.kernel.handles,{})
    def test_resume_failure_is_owned_forced_cleanup_not_normal_exit(self):
        self.kernel.fail_resume=True
        with self.assertRaises(Exception):self.launch()
        r=self.finish();self.assertEqual(r['outcome'],'FORCED')
        self.assertEqual(sum(n=='TerminateJobObject' for n,a in self.kernel.calls),1)
    def test_default_session_factory_is_wired_to_same_gate_clock_and_owner(self):
        public={'run':RUN,'profileHash':self.gate.profile_hash,'session':'6d000000-0000-4000-8000-000000000003'}
        self.kernel.queue.extend((json.dumps(public|{'sequence':1,'op':'session.close','args':{}})+'\n').encode())
        seen=[]
        class Session:
            def binding(self):return public.copy()
            def dispatch(self,r):return public|{'sequence':r['sequence'],'ok':True,'value':None}
            def close(self):return {'handleErrors':[],'containers':[],'pending':[]}
        def native_factory(*args):
            seen.append(args);self.assertTrue(args[4]());return Session()
        fake=types.SimpleNamespace(__file__=str(Path(__file__).with_name('aud01_native_session.py')),create_native=native_factory)
        self.gate.authority=lambda *args:True
        self.gate.monitor=lambda:None  # fake only, actual Gate would reject missing host sample
        with patch.dict(sys.modules,{'tbpsr_aud01_windows_duplex':d,'tbpsr_aud01_native_session':fake}):
            result=binding.run_windows_owned_binding(self.gate,self.program)
        self.assertEqual(result['outcome'],'NORMAL');self.assertIs(seen[0][7],self.clock)
    def test_cached_module_does_not_erase_quarantine_or_construct_new_kernel_resources(self):
        d.QUARANTINE.append(('synthetic-pending','not-a-real-kernel-operation'))
        with patch.dict(sys.modules,{'tbpsr_aud01_windows_duplex':d}):
            result=binding.run_windows_owned_binding(self.gate,self.program,lambda _:None)
            self.assertIs(sys.modules['tbpsr_aud01_windows_duplex'],d)
        self.assertEqual(len(d.QUARANTINE),1);self.assertEqual(self.kernel.handles,{})
        self.assertEqual(result['failure'],'CONSUMED_OR_QUARANTINED')
    def test_duplicate_heap_override_is_rejected_before_any_resource(self):
        program=copy.deepcopy(self.program)
        program['nodeArgs'].append('--max_old_space_size=8192')
        gate=Gate(self.clock,program);provider=d.WindowsOwnedDuplex(gate,program,self.clock)
        context=self.context()|{'profileHash':gate.profile_hash}
        try:
            with self.assertRaises(d.DuplexFailure):provider.launch_owned(context)
            self.assertEqual(self.kernel.handles,{})
        finally:
            if provider.started:provider.finish_owned(gate.p['cleanupDeadlineMs'])
    def test_partial_pipe_failure_retains_unknown_client_close_and_blocks_worker_reuse(self):
        self.kernel.fail_output_create=True;self.kernel.fail_close_kind='client'
        with self.assertRaises(Exception):self.launch()
        r=self.finish()
        self.assertFalse(r['handlesClosed']);self.assertTrue(r['requiresOwnerWorkerExit'])
        self.assertTrue(d.RETAINED_HANDLES)
    def test_job_close_failure_requires_owner_worker_exit_and_is_not_normal(self):
        self.launch();self.kernel.fail_close_kind='job'
        r=self.finish()
        self.assertEqual(r['outcome'],'UNVERIFIED');self.assertTrue(r['requiresOwnerWorkerExit'])
        self.assertFalse(r['handlesClosed'])


if __name__=='__main__':unittest.main()
