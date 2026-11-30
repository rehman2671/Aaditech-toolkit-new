import pathlib, sqlite3, unittest, json, tempfile
ROOT=pathlib.Path(__file__).resolve().parents[1]
source=(ROOT/'Enterprise/agent/Agent-Collect.ps1').read_text(encoding='utf-8')
start=source.index('CREATE TRIGGER IF NOT EXISTS aaditech_atomic_telemetry_ack_v1')
TRIGGER=source[start:source.index('\nEND;',start)+len('\nEND;')]
SCHEMA="""CREATE TABLE outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,payload TEXT,sanitized INTEGER,created_at TEXT DEFAULT(datetime('now')),status TEXT NOT NULL DEFAULT 'pending');
CREATE TABLE telemetry_outbox(batch_id TEXT PRIMARY KEY,body_json TEXT,event_ids TEXT,status TEXT NOT NULL DEFAULT 'pending');
CREATE UNIQUE INDEX uq_telemetry_pending ON telemetry_outbox(status) WHERE status='pending';"""
ACK="UPDATE telemetry_outbox SET status='delivered' WHERE status='pending' AND batch_id=?"
ADMIT="INSERT INTO outbox(kind,payload,sanitized) SELECT 'software','{}',1 WHERE (SELECT COUNT(*) FROM outbox) < ?"
PRUNE="DELETE FROM outbox WHERE id IN (SELECT id FROM outbox WHERE status='delivered' ORDER BY id ASC LIMIT ?)"
class QueueTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.path=pathlib.Path(self.tmp.name)/'queue.db';self.c=sqlite3.connect(self.path);self.c.executescript(SCHEMA+TRIGGER);self.c.executemany("INSERT INTO outbox(kind,payload,sanitized) VALUES ('software','{}',1)",[(),(),()]);self.c.commit()
 def tearDown(self):self.c.close();self.tmp.cleanup()
 def stage(self,ids):self.c.execute("INSERT INTO telemetry_outbox VALUES ('batch','{}',?,'pending')",(ids,));self.c.commit()
 def state(self):return self.c.execute('SELECT status FROM outbox ORDER BY id').fetchall()
 def test_atomic_ack(self):
  self.stage('[1,2]');self.assertEqual(self.c.execute(ACK,('batch',)).rowcount,1);self.c.commit();self.assertEqual(self.state(),[('delivered',),('delivered',),('pending',)]);self.assertEqual(self.c.execute('SELECT status FROM telemetry_outbox').fetchone(),('delivered',))
 def test_wrong_batch(self):
  self.stage('[1,2]');self.assertEqual(self.c.execute(ACK,('wrong',)).rowcount,0);self.assertEqual(self.state(),[('pending',)]*3)
 def test_duplicate(self):
  self.stage('[1]');self.c.execute(ACK,('batch',));self.c.commit();self.assertEqual(self.c.execute(ACK,('batch',)).rowcount,0)
 def test_empty(self):
  self.stage('[]');self.c.execute(ACK,('batch',));self.c.commit();self.assertEqual(self.state(),[('pending',)]*3)
 def test_invalid_ids(self):
  for ids in ['{','{}','[0]','[-1]','[1,1]','["1"]','[1.5]','[true]','[null]',json.dumps(list(range(1,52)))]:
   with self.subTest(ids=ids):
    self.c.execute('DELETE FROM telemetry_outbox');self.c.commit();self.stage(ids)
    with self.assertRaises(sqlite3.IntegrityError):self.c.execute(ACK,('batch',))
    self.assertEqual(self.state(),[('pending',)]*3);self.assertEqual(self.c.execute('SELECT status FROM telemetry_outbox').fetchone(),('pending',));self.c.rollback()
 def test_trigger_rollback_on_event_failure(self):
  self.stage('[1,2]');self.c.execute("CREATE TRIGGER abort_event BEFORE UPDATE ON outbox WHEN OLD.id=2 BEGIN SELECT RAISE(ABORT,'fixture'); END;")
  with self.assertRaises(sqlite3.IntegrityError):self.c.execute(ACK,('batch',))
  self.assertEqual(self.state(),[('pending',)]*3);self.assertEqual(self.c.execute('SELECT status FROM telemetry_outbox').fetchone(),('pending',))
 def test_crash_before_commit(self):
  self.stage('[1,2]');self.c.execute(ACK,('batch',));self.c.close();self.c=sqlite3.connect(self.path);self.assertEqual(self.state(),[('pending',)]*3);self.assertEqual(self.c.execute('SELECT status FROM telemetry_outbox').fetchone(),('pending',))
 def test_legacy_partial_ack(self):
  self.stage('[1,2]');self.c.execute("UPDATE outbox SET status='delivered' WHERE id=1");self.c.execute("DELETE FROM outbox WHERE id=1");self.c.commit();self.c.execute(ACK,('batch',));self.c.commit();self.assertEqual(self.state(),[('delivered',),('pending',)])
 def test_invalid_status(self):
  self.stage('[1]');self.c.execute("UPDATE outbox SET status='unknown' WHERE id=1");self.c.commit()
  with self.assertRaises(sqlite3.IntegrityError):self.c.execute(ACK,('batch',))
  self.assertEqual(self.c.execute('SELECT status FROM telemetry_outbox').fetchone(),('pending',))
 def test_prune_only_delivered(self):
  self.stage('[1]');self.c.execute("UPDATE outbox SET status='delivered' WHERE id=2");self.c.execute(PRUNE,(50,));self.c.commit();self.assertEqual(self.c.execute('SELECT id FROM outbox ORDER BY id').fetchall(),[(1,),(3,)])
 def test_admission_cap(self):
  self.assertEqual(self.c.execute(ADMIT,(3,)).rowcount,0);self.assertEqual(self.c.execute(ADMIT,(4,)).rowcount,1);self.assertEqual(self.c.execute(ADMIT,(4,)).rowcount,0)
 def test_two_connection_admission(self):
  other=sqlite3.connect(self.path)
  try:self.assertEqual(self.c.execute(ADMIT,(4,)).rowcount,1);self.c.commit();self.assertEqual(other.execute(ADMIT,(4,)).rowcount,0)
  finally:other.close()
if __name__=='__main__':unittest.main(verbosity=2)
