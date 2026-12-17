"""Run with python3 Tools/test_simulator_batches.py from ios/."""
import json
from pathlib import Path
import re
import runpy
import tempfile
import unittest

probes = runpy.run_path("Tools/simulator-probes.py")


class SimulatorBatches(unittest.TestCase):
    def test_every_phone_gets_each_case_once(self):
        workflow = Path("../.github/workflows/ios-simulator.yml").read_text()
        slots = json.loads(re.search(r"suite == 'full' && '(\[.*?\])'", workflow)[1])
        methods = sorted(re.findall(r"func (test\w+)\b", Path("UITests/SmokeTests.swift").read_text()))
        self.assertEqual(len(slots), 9)
        for device in ["small", "compact", "pro-max"]:
            tests = [name for slot in slots if slot.startswith(device)
                     for name in probes["full_batch"](device, slot)]
            self.assertEqual(["test" + name for name in tests], methods)

    def test_missing_duplicate_and_failed_tests_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder)
            start = "Test Case '-[TWOUITests.SmokeTests testExample]' started.\n"
            passed = start.replace("started", "passed")
            for lines, expected in [(start + passed, True), (start, False),
                                    ((start + passed) * 2, False),
                                    (start + passed.replace("passed", "failed"), False)]:
                (dest / "ui.log").write_text(lines)
                self.assertEqual(probes["validate"](dest, ["Example"]), expected)


if __name__ == "__main__":
    unittest.main()
