import importlib.util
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
