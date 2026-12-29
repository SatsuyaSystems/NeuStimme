"""Offline regression checks for memory planning, benchmarking and Live timing."""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('studio',Path(__file__).resolve().parents[1]/'server.py')
studio = importlib.util.module_from_spec(spec)
with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, NEUSTIMME_DATA=root):
    spec.loader.exec_module(studio)

class Performance(unittest.TestCase):
    def setUp(self):
        flag = patch.object(studio,'CPU_ONLY',False)
        flag.start()
        self.addCleanup(flag.stop)
        self.model = studio.DEFAULT_MODEL
        self.cuda, self.split, self.hybrid, self.cpu = studio.plans('auto',9000)
        self.worker = studio.Resident()
        self.worker.proc = Mock()
        self.worker.proc.poll.return_value = None
        self.worker.config = (self.model,self.cpu,True,False)

    def test_auto_always_has_cpu_fallback(self):
        for free in (None,0,1800):
            self.assertEqual(studio.plans('auto',free,'F16'),[self.cpu])
        self.assertEqual(studio.plans('cuda',0),[self.cuda])

    def test_gpu_recovery_and_cooldown(self):
        with patch.object(studio,'gpu',return_value=('GPU',6200)):
            self.worker.cooldown(self.model,self.cuda)
            self.worker.cooldown(self.model,self.split)
            self.worker.cooldown(self.model,self.hybrid)
            self.assertEqual(self.worker.options('live','auto',self.model,studio.DEFAULTS),[self.cpu])
            self.worker.retry_after.clear()
            self.assertEqual(self.worker.options('live','auto',self.model,studio.DEFAULTS)[0],self.cuda)
            self.assertIsNone(self.worker.proc)

    def test_resident_vram_pressure(self):
        self.worker.config = (self.model,self.cuda,True,False)
        with patch.object(studio,'gpu',side_effect=[('GPU',180),('GPU',3200)]):
            plans = self.worker.options('turbo','auto',self.model,studio.DEFAULTS)
            self.assertEqual(plans,[self.hybrid,self.cpu])

    def test_whisper_yields_then_retries(self):
        self.worker.config = config = (self.model,self.cuda,True,False)
        with patch.object(studio,'memory_free',side_effect=[(600,180),(4200,4900),(4200,4900),(4500,4900),(4500,4900)]):
            self.worker.suspend()
            self.assertIsNone(self.worker.proc)
            self.assertEqual(self.worker.pending[0],config)
            def start(key):
                self.worker.pending = None
                if start_mock.call_count==1: raise OSError()
                self.worker.config = key
            with patch.object(self.worker,'start',side_effect=start) as start_mock, patch.object(studio.time,'sleep'):
                self.worker.resume()
            self.assertEqual(start_mock.call_count,2)
            self.assertEqual(self.worker.config,config)
            self.assertFalse(self.worker.restoring)

    def test_idle_only_when_free(self):
        with tempfile.TemporaryDirectory() as d, patch.object(studio,'IDLE_FILE',Path(d)/'idle.txt'):
            self.worker.set_idle(5)
            self.assertEqual(studio.Resident().idle_minutes,5)
            timer = self.worker.timer
            timer.cancel()
            with patch.object(studio.threading,'current_thread',return_value=timer), studio.LOCK:
                self.worker.expire()
            self.assertIsNotNone(self.worker.proc)
            timer = self.worker.timer
            timer.cancel()
            with patch.object(studio.threading,'current_thread',return_value=timer):
                self.worker.expire()
            self.assertIsNone(self.worker.proc)
            with self.assertRaises(studio.Problem): self.worker.set_idle(-1)

    def test_stream_timing(self):
        with patch.object(studio.time,'monotonic',side_effect=[0,.5,2.0,2.2]):
            timing = studio.StreamTiming()
            timing.send(bytes(88200))
            timing.send(bytes(88200))
            result = timing.report(self.model,'cuda',2,1.5,2)
        self.assertEqual(result['first_audio'],.5)
        self.assertEqual(result['live_rtf'],1.1)
        self.assertEqual(result['turbo_rtf'],.75)
        self.assertEqual(result['playback'],'turbo')
        self.assertEqual(result['buffer_seconds'],.9)

    def test_benchmark_respects_whisper_and_queue(self):
        with patch.object(studio,'installed',return_value=True), patch.object(studio,'ready',return_value=True), \
             patch.object(studio,'measure_model',return_value={'device':'cpu'}) as run:
            with studio.WHISPER_LOCK, self.assertRaises(studio.Problem): studio.benchmark({})
            with studio.LOCK, self.assertRaises(studio.Problem): studio.benchmark({})
            with patch.dict(studio.PENDING,job={}), self.assertRaises(studio.Problem): studio.benchmark({})
            run.assert_not_called()
            self.assertEqual(studio.benchmark({}),{'device':'cpu'})
            self.assertFalse(studio.LOCK.locked())
            self.assertFalse(studio.CURRENT)

if __name__ == '__main__':
    unittest.main()
