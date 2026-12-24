"""Exercise the SSM and Actions scripts together with synthetic deployment results."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml


ROOT = Path(__file__).resolve().parent.parent
COMMIT = "a" * 40
RUN = "123-1"


def load_yaml(path):
    return yaml.load((ROOT / path).read_text(), Loader=yaml.BaseLoader)


class DeployStatusTest(unittest.TestCase):
    def check_deployment(self, tip, rollout_exit=0, fetch_exit=0):
        document = load_yaml("infra/deploy.yaml")["Resources"]["Rollout"]["Properties"]["Content"]
        host_script = document["mainSteps"][0]["inputs"]["runCommand"][0]
        workflow_script = load_yaml(".github/workflows/deploy.yml")["jobs"]["deploy"]["steps"][-1]["run"]
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            env = {
                **os.environ,
                "GITHUB_RUN_ID": "123",
                "GITHUB_RUN_ATTEMPT": "1",
                "GITHUB_SHA": COMMIT,
                "GITHUB_STEP_SUMMARY": str(temp / "summary"),
                "RUNNER_TEMP": directory,
                "STATUS_BUCKET": "fixture",
                "TARGET": "fixture",
                "DOCUMENT": "fixture",
                "TIP": tip,
                "ROLLOUT_EXIT": str(rollout_exit),
                "FETCH_EXIT": str(fetch_exit),
            }
            host_script = (
                host_script.replace("{{ Commit }}", COMMIT)
                .replace("{{ Run }}", RUN)
                .replace("/run/bindu-deploy.lock", f"{directory}/lock")
                .replace("/opt/bindu/source", directory)
            )
            host_stubs = """
flock() { :; }
mountpoint() { :; }
git() {
  case "$1" in
    status) ;;
    remote) echo https://github.com/mittal-parth/bindu.git ;;
    fetch) return "$FETCH_EXIT" ;;
    rev-parse) echo "$TIP" ;;
    show) echo 'touch "$RUNNER_TEMP/rolled-out"; exit "$ROLLOUT_EXIT"' ;;
    *) return 1 ;;
  esac
}
aws() { cat > "$RUNNER_TEMP/reported-status"; }
"""
            host = subprocess.run(
                ["bash", "-c", host_stubs + host_script], env=env, capture_output=True, text=True
            )
            workflow_stubs = """
sleep() { :; }
aws() {
  case "$1" in
    ssm) echo fixture-command ;;
    s3api) cp "$RUNNER_TEMP/reported-status" "$RUNNER_TEMP/status" ;;
    *) return 1 ;;
  esac
}
"""
            workflow = subprocess.run(
                ["bash", "-c", workflow_stubs + workflow_script],
                env=env,
                capture_output=True,
                text=True,
            )
            return (
                host,
                workflow,
                (temp / "reported-status").read_text().strip(),
                (temp / "rolled-out").exists(),
                (temp / "summary").read_text() if (temp / "summary").exists() else "",
            )

    def test_newer_main_skips_rollout(self):
        host, workflow, status, rolled_out, summary = self.check_deployment("b" * 40)
        self.assertEqual(status, f"{RUN} {COMMIT} superseded")
        self.assertEqual(host.returncode, 0, host.stderr)
        self.assertEqual(workflow.returncode, 0, workflow.stderr)
        self.assertFalse(rolled_out)
        self.assertIn(f"Deployment skipped because main advanced past {COMMIT}", summary)

    def test_current_main_rolls_out(self):
        host, workflow, status, rolled_out, summary = self.check_deployment(COMMIT)
        self.assertEqual(status, f"{RUN} {COMMIT} passed")
        self.assertEqual(host.returncode, 0, host.stderr)
        self.assertEqual(workflow.returncode, 0, workflow.stderr)
        self.assertTrue(rolled_out)
        self.assertIn(f"Production verified at {COMMIT}", summary)

    def test_real_deployment_errors_fail_the_workflow(self):
        for fetch_exit, rollout_exit, expected_rollout in [(1, 0, False), (0, 1, True)]:
            with self.subTest(fetch_exit=fetch_exit, rollout_exit=rollout_exit):
                host, workflow, status, rolled_out, summary = self.check_deployment(
                    COMMIT, rollout_exit=rollout_exit, fetch_exit=fetch_exit
                )
                self.assertEqual(status, f"{RUN} {COMMIT} failed")
                self.assertNotEqual(host.returncode, 0)
                self.assertNotEqual(workflow.returncode, 0)
                self.assertEqual(rolled_out, expected_rollout)
                self.assertEqual(summary, "")
                self.assertIn("Deployment failed", workflow.stderr)


if __name__ == "__main__":
    unittest.main()
