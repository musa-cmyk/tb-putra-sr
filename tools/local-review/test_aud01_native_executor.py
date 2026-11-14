"""Fake job/Docker receipts only. No worker, Docker, monitor or socket call."""
import importlib.util
import json
import ntpath
from pathlib import Path
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("aud01_executor", Path(__file__).with_name("aud01_native_executor.py"))
x = importlib.util.module_from_spec(spec); spec.loader.exec_module(x)
RUN = "20261102000000000_abcdef"
INITIAL = 1793577600000
PG = "postgres@sha256:" + "a" * 64
ROOT = ntpath.join(r"D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation\.local\aud01", RUN, "private")


def profile():
    return {"executionEnabled": True, "run": RUN, "privateRoot": ROOT,
        "dockerExe": r"C:\synthetic\docker.exe", "dockerConfig": ntpath.join(ROOT, "_docker-config"),
        "dockerSha256": "b" * 64, "pgImage": PG, "endpoint": "npipe:////./pipe/synthetic",
        "maxCliProcesses": 1, "cliMemoryBytes": 268435456, "maxContainers": 2,
        "pgMemoryBytes": 1073741824, "pgCpus": 1, "definitionVolume": "synthetic-definitions",
        "definitionFile": "daily.cld", "workDeadlineMs": INITIAL + 10000,
        "cleanupDeadlineMs": INITIAL + 70000}


class Fixture:
    def __init__(self):
        self.now = INITIAL
        self.sample = {"run": RUN, "capturedAt": self.now, "availableBytes": 8589934592,
                       "freeDBytes": 4294967296, "committedRatio": 0.5}
        self.monitor = Mock(side_effect=lambda: self.sample | {"capturedAt": self.now})
        self.authority = Mock(return_value=True)
        self.gate = x.Gate(profile(), self.authority, self.preflight, self.monitor, lambda: self.now)

    def preflight(self, digest, cleanup):
        p = self.gate.p
        return {"profileHash": digest, "run": RUN, "dockerSha256": p["dockerSha256"], "pgImage": PG,
            "pgVersion": "17.9", "endpoint": p["endpoint"], "clamImage": x.CLAM,
            "definitionVolume": p["definitionVolume"], "definitionFile": "daily.cld",
            "dockerContext": "desktop-linux", "isolatedConfig": True,
            "ownedInternalNetwork": "tbpsr-aud01-" + RUN + "-internal", "capturedAt": self.now,
            "pgConfigId": "sha256:" + "c" * 64, "clamConfigId": "sha256:" + "d" * 64}

    def sleep(self, seconds): self.now += int(seconds * 1000)


class FakeJob:
    def __init__(self, output=b"OK", running=False, excessive=False, close_error=False):
        self.output, self.running, self.excessive, self.close_error = output, running, excessive, close_error
        self.job, self.assigned, self.forced = True, True, False
        self.created = self.launched = self.closed = False
        self.terminate_count = 0
    def create_owned(self): self.created = True
    def launch(self): self.launched = True
    def snapshot(self): return 2 if self.excessive and not self.forced else int(self.running)
    def read_available(self, maximum):
        result, self.output = self.output[:maximum], self.output[maximum:]
        return result
    def wait(self, timeout): return not self.running
    def exit_code(self): return 0
    def terminate_once(self): self.terminate_count += 1; self.forced = True; self.running = False
    def terminate_unassigned(self): self.running = False
    def close_handles(self):
        self.closed = True
        if self.close_error: raise OSError("synthetic close")
        return True


class FakeDocker:
    def __init__(self, fixture):
        self.gate, self.calls, self.resources, self.receipts = fixture.gate, [], {}, []
        self.bad, self.kill_uncertain, self.pg_stop_uncertain = "", False, False
    def run(self, argv, timeout, cleanup=False, allowed_exit=(0,)):
        self.gate.check(cleanup); self.calls.append(list(argv))
        self.receipts.append({"launched": True})
        verb = argv[0]
        if verb == "create":
            identity = str(len(self.resources) + 1).zfill(64)
            image = next(a for a in argv if a == PG or a == x.CLAM)
            labels = dict(a.split("=", 1) for i, a in enumerate(argv) if argv[i-1:i] == ["--label"])
            mounts = []
            for i, a in enumerate(argv):
                if a == "--mount":
                    values = dict(p.split("=", 1) if "=" in p else (p, True) for p in argv[i+1].split(","))
                    mounts.append({"Type": values["type"], "Name": values["src"] if values["type"] == "volume" else "",
                        "Source": values["src"], "Destination": values["dst"], "RW": "readonly" not in values})
            self.resources[identity] = {"id": identity, "name": "/" + argv[argv.index("--name")+1],
                "image": self.gate.validated_facts["pgConfigId" if image == PG else "clamConfigId"],
                "running": False, "exitCode": 0, "oom": False, "labels": labels, "mounts": mounts,
                "control": "pg_controldata" in argv, "ports": {"5432/tcp": [{"HostIp": "127.0.0.1", "HostPort": "55491"}]}}
            return identity + "\n"
        resource = argv[-1]
        if verb == "inspect":
            record = {k: v for k, v in self.resources[resource].items() if k != "control"}
            if self.bad == "label": record["labels"] = {"tbpsr.run": "foreign"}
            if self.bad == "image": record["image"] = "sha256:foreign"
            if self.bad == "mount": record["mounts"] = []
            return json.dumps(record)
        if verb == "start":
            self.resources[resource]["running"] = "--attach" not in argv
            if self.resources[resource]["control"]: return "Database cluster state: shut down\n"
            return "Build time: 2026-11-02T00:00:00Z\nVerification OK.\nClamAV 1.5.4/1/test\n/source.bin: OK\nScanned files: 1\nInfected files: 0\n"
        if verb == "exec":
            resource = argv[3]
            if self.pg_stop_uncertain: raise x.ExecutorFailure("STOP_UNCERTAIN")
            self.resources[resource]["running"] = False
            return "server stopped\n"
        if verb == "kill":
            if self.kill_uncertain: raise x.ExecutorFailure("KILL_UNCERTAIN")
            self.resources[resource].update(running=False, exitCode=137)
            return resource
        raise AssertionError("unexpected fake verb")


class ExecutorTests(unittest.TestCase):
    def setUp(self): self.f = Fixture()

    def runner(self, job):
        self.factory = Mock(return_value=job)
        return x.CommandRunner(self.f.gate, self.factory, self.f.sleep)

    def test_default_deny_no_native_factory(self):
        factory = Mock(side_effect=AssertionError("native must not run"))
        with self.assertRaises(x.ExecutorFailure): x.CommandRunner(job_factory=factory).run(["version"], 1000)
        factory.assert_not_called()
        with self.assertRaises(x.ExecutorFailure): x.Gate().check()

    def test_monitor_missing_low_capacity_and_owner_denial_block_before_launch(self):
        for key, value in [("committedRatio", 0.9), ("availableBytes", 1), ("freeDBytes", 1)]:
            f = Fixture(); f.sample[key] = value
            with self.assertRaises(x.ExecutorFailure): f.gate.check()
        self.f.gate.monitor = None
        with self.assertRaises(x.ExecutorFailure): self.f.gate.check()
        self.f.gate.monitor = self.f.monitor; self.f.authority.return_value = False
        with self.assertRaises(x.ExecutorFailure): self.f.gate.check()

    def test_profile_copy_and_fresh_pin_binding(self):
        supplied = profile(); g = x.Gate(supplied, self.f.authority, self.f.preflight, self.f.monitor, lambda: self.f.now)
        supplied["workDeadlineMs"] += 99999
        self.assertEqual(g.p["workDeadlineMs"], INITIAL + 10000)
        self.f.gate.preflight = lambda h, _: self.f.preflight(h, False) | {"pgVersion": "18.0"}
        with self.assertRaises(x.ExecutorFailure): self.f.gate.check()

    def test_cli_normal_exit_and_exact_config_no_shell_env(self):
        job = FakeJob(b"known output")
        runner = self.runner(job)
        self.assertEqual(runner.run(["version"], 1000), "known output")
        self.assertEqual(self.factory.call_args.args[1][:4], ["--config", profile()["dockerConfig"], "--host", profile()["endpoint"]])
        self.assertEqual(runner.receipts[-1]["outcome"], "NORMAL")
        self.assertTrue(job.closed)

    def test_output_limit_forces_owned_job_once(self):
        job = FakeJob(b"x" * 262145, running=True); runner = self.runner(job)
        with self.assertRaises(x.ExecutorFailure): runner.run(["version"], 1000)
        self.assertEqual(job.terminate_count, 1)
        self.assertEqual(runner.receipts[-1]["outcome"], "FORCED")

    def test_process_limit_and_timeout_force_only_owned_job(self):
        for job in [FakeJob(running=True, excessive=True), FakeJob(running=True)]:
            runner = self.runner(job)
            with self.assertRaises(x.ExecutorFailure): runner.run(["version"], 100)
            self.assertEqual(job.terminate_count, 1)
            self.assertTrue(runner.receipts[-1]["handlesClosed"])

    def test_monitor_failure_during_poll_still_cleans_owned_job(self):
        self.f.monitor.side_effect = [self.f.sample, None]
        job = FakeJob(running=True); runner = self.runner(job)
        with self.assertRaises(x.ExecutorFailure): runner.run(["version"], 1000)
        self.assertEqual(job.terminate_count, 1)

    def test_close_failure_and_invalid_utf8_never_report_success(self):
        for job in [FakeJob(close_error=True), FakeJob(b"\xff")]:
            runner = self.runner(job)
            with self.assertRaises(x.ExecutorFailure): runner.run(["version"], 1000)
            self.assertFalse(runner.busy)

    def test_argv_control_characters_rejected_without_launch(self):
        job = FakeJob(); runner = self.runner(job)
        with self.assertRaises(x.ExecutorFailure): runner.run(["version\nother"], 1000)
        self.factory.assert_not_called()


class DockerTests(unittest.TestCase):
    def setUp(self):
        self.f = Fixture(); self.engine = FakeDocker(self.f)
        self.lease = Mock(spec=['native_path', 'assert_stable', 'close'], native_path=ntpath.join(ROOT, "_credentials", "postgres.env"))
        self.driver = x.DockerDriver(self.engine, lambda: self.lease, lambda _id, _timeout: True)
    def pg(self):
        return self.driver.start_postgres({"name": "tbpsr-aud01-pg-"+RUN, "database": "tbpsr_aud01_"+RUN,
            "sourceImage": "postgres:17.9-bookworm", "image": PG, "dataVolume": "tbpsr-aud01-"+RUN+"-data",
            "run": RUN, "purpose": "aud01-inventory", "publish": "127.0.0.1::5432", "pull": "never",
            "adoptExisting": False, "memoryBytes": 1073741824, "cpus": 1, "timeoutMs": 1000})
    def test_pg_builder_bound_target_volume_resource_and_secret_lease(self):
        actual = self.pg()
        argv = next(c for c in self.engine.calls if c[0] == "create")
        self.assertIn("127.0.0.1::5432", argv)
        self.assertIn("tbpsr-aud01-"+RUN+"-internal", argv)
        self.assertIn("--env-file", argv)
        self.lease.close.assert_called_once()
        self.assertTrue(actual["running"])
        with self.assertRaises(x.ExecutorFailure): self.pg()
    def test_unknown_container_id_is_rejected_before_any_inspect_command(self):
        with self.assertRaises(Exception): self.driver.inspect('f' * 64)
        self.assertEqual(self.engine.calls, [])
    def test_inspect_rejects_scope_image_and_mount_mismatch(self):
        actual = self.pg()
        for kind in ["label", "image", "mount"]:
            self.engine.bad = kind
            with self.assertRaises(x.ExecutorFailure): self.driver.inspect(actual["id"])
    def test_normal_pg_stop_and_actual_readonly_control_before_success(self):
        actual = self.pg()
        self.assertEqual(self.driver.stop(actual["id"], 5, 1000), {"forced": False})
        self.f.now += 10001  # cleanup is owned authority, not a revived work gate
        result = self.driver.postgres_shutdown_evidence(actual["id"], 1000)
        self.assertEqual(result, {"controlClean": True, "portClosed": True})
        argv = [a for a in self.engine.calls if a[0] == "create"][-1]
        self.assertIn("pg_controldata", argv)
        self.assertIn("--read-only", argv)
        self.assertTrue(any("dst=/data,readonly" in a for a in argv))
    def test_uncertain_force_is_not_invented_as_normal_or_retried(self):
        actual = self.pg(); self.engine.pg_stop_uncertain = self.engine.kill_uncertain = True
        self.assertEqual(self.driver.stop(actual["id"], 1, 1000), {"forced": None})
        with self.assertRaises(x.ExecutorFailure): self.driver.stop(actual["id"], 1, 1000)
        self.assertEqual(sum(c[0] == "kill" for c in self.engine.calls), 1)
    def test_scanner_fixed_command_and_readonly_mounts_no_arbitrary_shell_text(self):
        file = Mock(spec=['mode', 'native_path', 'assert_stable', 'read_bounded'], mode="READ", native_path=ntpath.join(ROOT, "synthetic.csv"))
        file.read_bounded.return_value = b"a,b\r\n1,2\r\n"
        spec = {"name": "tbpsr-aud01-scan-"+RUN+"-6d000000-0000-4000-8000-000000000001",
            "image": x.CLAM, "run": RUN, "purpose": "aud01-inventory", "file": file.native_path,
            "definitionVolume": "synthetic-definitions", "network": "none", "readOnly": True,
            "capDrop": "ALL", "pull": "never", "adoptExisting": False, "memoryBytes": 4294967296,
            "cpus": 1, "timeoutMs": 1000, "maxOutputBytes": 262144}
        result = self.driver.scan(spec, file)
        self.assertEqual(result["detectedMime"], "text/csv")
        argv = next(c for c in self.engine.calls if c[0] == "create")
        self.assertEqual(argv[argv.index(x.CLAM)+1], "-ec")
        self.assertIn("sigtool --info /var/lib/clamav/daily.cld", argv[-1])
        self.assertIn("--max-filesize=1M", argv[-1])
        self.assertTrue(all("readonly" in argv[i+1] for i,a in enumerate(argv) if a == "--mount"))
        self.assertNotIn("--privileged", argv)


if __name__ == "__main__": unittest.main()
