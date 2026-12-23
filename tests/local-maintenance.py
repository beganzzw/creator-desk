import importlib.util
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('maintenance', Path(__file__).resolve().parents[1] / 'scripts/local-maintenance.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Maintenance(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name).resolve()
        self.db = self.data / 'desk.sqlite'
        db = sqlite3.connect(self.db)
        for name in ('plans', 'agent_tasks', 'traffic_snapshots'):
            db.execute(f'create table {name}(id)')
        db.close()
        scope = patch.object(tempfile, 'tempdir', str(self.data))
        scope.start()
        self.addCleanup(scope.stop)

    def deploy(self, code=0):
        return m.run('deploy', [sys.executable, '-c', f'import sys;sys.exit({code})'], self.data)

    def test_rotation_and_failure(self):
        for n in range(4):
            db = sqlite3.connect(self.db)
            db.execute('insert into plans values(?)', (n,))
            db.commit()
            db.close()
            self.assertEqual(self.deploy(), 0)
        folder, names = m.inventory(self.data)
        self.assertEqual(len(names), 3)
        extra = folder / 'manual.sqlite'
        extra.write_bytes(b'keep')
        self.assertEqual(self.deploy(5), 5)
        self.assertEqual(m.inventory(self.data)[1], names)
        self.assertEqual(extra.read_bytes(), b'keep')
        self.assertEqual(len(list(folder.glob('desk-*.sqlite'))), 4)
        self.assertEqual(len(list(self.data.glob('creator-desk-run-*'))), 1)

    def test_modified_backup_blocks_retirement(self):
        self.deploy()
        folder, names = m.inventory(self.data)
        target = folder / names[0]
        target.write_bytes(b'changed')
        with self.assertRaises((sqlite3.DatabaseError, ValueError)):
            self.deploy()
        self.assertTrue(target.exists())
        self.assertFalse((self.data / '.rotation.lock').exists())

    def test_test_directory_only(self):
        before = self.db.read_bytes()
        code = 'import os,pathlib;pathlib.Path(os.environ["CREATOR_DESK_DB"]).write_bytes(b"test");raise SystemExit(2)'
        self.assertEqual(m.run('test', [sys.executable, '-c', code], self.data), 2)
        self.assertFalse(list(self.data.glob('creator-desk-run-*')))
        self.assertEqual(before, self.db.read_bytes())


if __name__ == '__main__':
    unittest.main()
