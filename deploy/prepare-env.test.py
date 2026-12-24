import importlib.util
import json
from unittest.mock import patch
import os
from pathlib import Path
import stat
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("prepare_env", Path(__file__).with_name("prepare-env.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PrepareEnvTest(unittest.TestCase):
    def test_dotenv_preserves_compose_literal(self):
        self.assertEqual(module.dotenv({"KEY": "token$literal #text"}), "KEY='token$literal #text'\n")

    def test_rejects_invalid_without_disclosing_value(self):
        for value in ("private\nsecret", "'secret", "", None):
            with self.assertRaisesRegex(ValueError, "^Missing or unsupported value for KEY$"):
                module.dotenv({"KEY": value})

    def test_optional_api_configuration(self):
        args = ["prepare-env", "--secret-arn", "secret", "--region", "region", "--browser-id", "id",
                "--artifacts-bucket", "files", "--rivet-bucket", "rivet", "--log-group", "logs"]
        secret = {name: "fixture" for name in module.SECRET_KEYS}
        with patch("sys.argv", args), patch.object(module.subprocess, "run") as fetch, patch.object(module, "write_private") as write:
            fetch.return_value.stdout = json.dumps(secret)
            module.main()
            self.assertNotIn("VAPID", write.call_args.args[1])
            self.assertNotIn("POSTHOG", write.call_args.args[1])
            self.assertNotIn("BINDU_BOT_CONCURRENCY", write.call_args.args[1])
            secret.update(BINDU_VAPID_PRIVATE_KEY="test-value", POSTHOG_PROJECT_TOKEN="phc_test",
                          POSTHOG_REGION="eu", BINDU_BOT_CONCURRENCY="5")
            fetch.return_value.stdout = json.dumps(secret)
            module.main()
            self.assertIn("POSTHOG_PROJECT_TOKEN='phc_test'", write.call_args.args[1])
            self.assertIn("POSTHOG_REGION='eu'", write.call_args.args[1])
            self.assertIn("BINDU_VAPID_PRIVATE_KEY='test-value'", write.call_args.args[1])
            self.assertIn("BINDU_BOT_CONCURRENCY='5'", write.call_args.args[1])
            secret["BINDU_BOT_CONCURRENCY"] = "13"
            fetch.return_value.stdout = json.dumps(secret)
            write.reset_mock()
            with self.assertRaisesRegex(SystemExit, "BINDU_BOT_CONCURRENCY must be a string from 1 to 12"):
                module.main()
            write.assert_not_called()

    def test_private_atomic_file(self):
        with tempfile.TemporaryDirectory() as parent:
            dest = Path(parent) / "private" / "deploy.env"
            module.write_private(dest, "first\n")
            module.write_private(dest, "second\n")
            self.assertEqual(dest.read_text(), "second\n")
            self.assertEqual(stat.S_IMODE(os.stat(dest).st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(os.stat(dest.parent).st_mode), 0o700)


if __name__ == "__main__":
    unittest.main()
