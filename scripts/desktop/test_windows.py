"""Local Electron cache publication, independent of the installed game."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts.desktop import windows


class PlayDirectoryTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dest = Path(temp.name) / "game"
        self.enterContext(patch.object(windows.time, "sleep"))
        self.build = self.enterContext(patch.object(windows, "build", side_effect=self.assemble))

    @staticmethod
    def assemble(path, *_):
        path.mkdir()
        (path / "ARTINX-Soul.exe").touch()

    def launch_path(self):
        path = windows._play_directory(self.dest, None, None, None)
        self.assertTrue((path / "ready").is_file())
        self.assertTrue((path / "ARTINX-Soul.exe").is_file())
        return path

    def test_transient_lock_then_cached_launch(self):
        rename = Path.rename
        with patch.object(Path, "rename", autospec=True) as move:
            def retry(path, dest):
                if move.call_count == 1:
                    raise PermissionError()
                return rename(path, dest)
            move.side_effect = retry
            self.assertEqual(self.launch_path(), self.dest)
            self.assertEqual(self.launch_path(), self.dest)
            self.assertEqual(move.call_count, 2)
        self.build.assert_called_once()

    def test_persistent_lock_keeps_complete_copy(self):
        with patch.object(Path, "rename", side_effect=PermissionError()):
            self.assertNotEqual(self.launch_path(), self.dest)

    def test_second_launcher_uses_winner_without_replacing_it(self):
        def race(path, dest):
            self.assemble(dest)
            (dest / "ready").touch()
            raise FileExistsError()
        with patch.object(Path, "rename", race):
            self.assertEqual(self.launch_path(), self.dest)
        self.assertEqual(list(self.dest.parent.iterdir()), [self.dest])

    def test_incomplete_destination_is_never_launched(self):
        self.dest.mkdir()
        with patch.object(Path, "rename", side_effect=FileExistsError()):
            self.assertNotEqual(self.launch_path(), self.dest)
        self.assertFalse((self.dest / "ready").exists())
