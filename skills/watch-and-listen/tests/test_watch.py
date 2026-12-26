"""Makes a short video whose content is known and checks what the script says of it. Run: python3 tests/test_watch.py"""
import os, platform, subprocess, sys, tempfile, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / 'scripts')); import watch
SCRIPT = watch.__file__


def tool(*args): return subprocess.run([sys.executable, SCRIPT, *map(str, args)], capture_output=True, encoding='utf-8')


class Parts(unittest.TestCase):
    def test_times(self):
        self.assertEqual([watch.seconds(t) for t in ('83', '1:23', '1:02:03.5')], [83, 83, 3723.5]); self.assertEqual([watch.clock(t) for t in (0, 83.04, 59.96, 3723.5)], ['0:00.0', '1:23.0', '1:00.0', '1:02:03.5'])

    def test_a_voices_breaths_are_not_reported_as_sounds(self):
        said = {'kind': 'said', 'start': 0, 'end': 10}; sound = lambda name, start, sure: {'kind': 'sound', 'name': name, 'start': start, 'end': start + 3, 'confidence': sure}
        heard = watch.join_sounds([said, sound('gasp', 1, 0.82), sound('mosquito_buzz', 4, 0.55), sound('speech', 1, 0.99), sound('laughter', 5, 0.9), sound('laughter', 6, 0.95), sound('gasp', 20, 0.82), sound('siren', 40, 0.4)])
        self.assertEqual([(h['start'], h['end'], h['names']) for h in heard], [(5, 9, {'laughter': 0.95}), (20, 23, {'gasp': 0.82})])

    def test_own_folders_go_after_a_day_and_nothing_else(self):
        with tempfile.TemporaryDirectory() as root:
            tempfile.tempdir = root
            try:
                class Args: out = None
                old = watch.folder(Args); (old / 'x').write_text('x'); os.utime(old, (0, 0)); other = old.parent / 'mine'; other.mkdir(); os.utime(other, (0, 0)); new = watch.folder(Args)
                self.assertFalse(old.exists()); self.assertTrue(new.is_dir() and other.is_dir())
            finally: tempfile.tempdir = None


class WholeVideo(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory(); cls.root = Path(cls.dir.name); cls.video = cls.root / "a b's.mp4"; mac = platform.system() == 'Darwin'
        voice = cls.root / 'v.aiff'
        if mac: subprocess.run(['say', '-v', 'Samantha', '-o', voice, 'The pressure should read forty two.'], check=True)
        # Red for 4 s with the voice, then blue for 4 s with a beep.
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=4:r=25', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=4:r=25', '-f', 'lavfi', '-i', 'sine=f=900:d=4'] + (['-i', str(voice)] if mac else ['-f', 'lavfi', '-i', 'anullsrc=d=3']) + ['-filter_complex', '[0][1]concat=n=2:v=1[v];[3]aresample=44100,aformat=channel_layouts=mono,apad=whole_dur=4[a];[2]aresample=44100,aformat=channel_layouts=mono[b];[a][b]concat=n=2:v=0:a=1[s]', '-map', '[v]', '-map', '[s]', '-pix_fmt', 'yuv420p', str(cls.video)], check=True)
        cls.made = tool(cls.video, '--out', cls.root / 'o'); cls.timeline = (cls.root / 'o/timeline.md').read_text(encoding='utf-8')

    @classmethod
    def tearDownClass(cls): cls.dir.cleanup()

    def test_sees_the_cut_and_makes_sheets(self): self.assertRegex(self.timeline, r'0:04\.\d  cut'); self.assertTrue((self.root / 'o/sheet01.jpg').stat().st_size > 3000)

    @unittest.skipUnless(platform.system() == 'Darwin', 'listening is built on macOS')
    def test_hears_the_words_and_the_beep(self):
        if 'sandbox' in self.timeline: self.skipTest('a sandbox blocks speech recognition here')
        self.assertIn('should read 42', self.timeline); self.assertRegex(self.timeline, r'sound    .*beep')

    def test_looks_closely(self):
        done = tool('look', self.video, '0:04', '--span', '1', '--out', self.root / 'l'); self.assertEqual(done.returncode, 0, done.stderr); self.assertEqual(len(list((self.root / 'l').glob('*.jpg'))), 2)

    def test_reads_every_frame_and_says_so(self): self.assertRegex(self.timeline, r'FRAME BY FRAME: all 200 frames .* The 2 that differ')

    def test_says_what_is_wrong(self):
        for args, said in (((self.root / 'none.mp4',), 'no file at'), ((SCRIPT,), 'could not be read'), ((self.video, '--from', '0:30'), 'nothing to watch'), (('look', self.video, '9:00'), 'only 0:08')):
            done = tool(*args); self.assertNotEqual(done.returncode, 0); self.assertIn(said, done.stderr); self.assertNotIn('Traceback', done.stderr)


class EveryFrame(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.dir = tempfile.TemporaryDirectory(); cls.root = Path(cls.dir.name)

    @classmethod
    def tearDownClass(cls): cls.dir.cleanup()

    def video(self, name, *source, more=()):
        made = self.root / name; subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', *source, '-pix_fmt', 'yuv420p', *more, str(made)], check=True); return str(made)

    def seen(self, video, seconds):
        notes = []; kept, count, cuts, onward = watch.survey(video, watch.probe(video), 0, seconds, notes.append); return kept, count, notes

    def test_a_small_spot_in_one_frame_is_never_missed(self):
        # A 6 px spot, somewhere else each time, in one frame of every eleven; then a light that only changes colour.
        import random; random.seed(7); at = {n: (random.randrange(630), random.randrange(350)) for n in range(5, 290, 11)}
        spots = ','.join(f"drawbox=x={x}:y={y}:w=6:h=6:color=0x98b0c8:t=fill:enable='eq(n,{n})'" for n, (x, y) in at.items())
        light = "drawbox=x=40:y=300:w=16:h=16:color=0xff0000:t=fill:enable='lt(n,295)',drawbox=x=40:y=300:w=16:h=16:color=0x008200:t=fill:enable='gte(n,295)'"
        kept, count, _ = self.seen(self.video('spots.mp4', f'color=c=0x465a6e:s=640x360:d=10:r=30,{spots},{light}'), 11); shown = {frame['n'] for frame in kept}
        self.assertEqual(count, 300); self.assertEqual(set(at) - shown, set()); self.assertIn(295, shown); self.assertEqual({frame['n'] for frame in kept if frame['brief']}, set(at)); self.assertEqual(next(frame['spot'] for frame in kept if frame['n'] == 295), 'bottom left')

    def test_frames_at_uneven_times_are_all_read(self):
        kept, count, _ = self.seen(self.video('uneven.mp4', 'testsrc2=s=320x180:d=4:r=60', more=('-vf', "select='not(mod(n,7))+lt(n,60)'", '-fps_mode', 'vfr')), 5)
        self.assertEqual((len(kept), count), (86, 86)); self.assertAlmostEqual(kept[70]['at'] - kept[69]['at'], 7 / 60, 2)

    def test_too_much_for_one_go_is_an_overview_and_then_every_frame_in_parts(self):
        video = self.video('busy.mp4', 'testsrc2=s=320x180:d=40:r=30'); first = tool(video, '--out', self.root / 'a').stdout; self.assertRegex(first, r'OVERVIEW ONLY: every one of the 1200 frames was read and 1200 differ, but only 1[012]\d of those'); self.assertIn('40 sheets, in 2 goes', first)
        part = tool(video, '--every-frame', '--out', self.root / 'b').stdout; self.assertIn('NOT FINISHED: go on with --every-frame --from 0:30.000', part); self.assertNotIn('damaged', part); self.assertEqual(part.count('Sheet:'), 30)
        last = tool(video, '--every-frame', '--from', '0:30.000', '--out', self.root / 'c').stdout; self.assertIn('all 300 frames from 0:30.00', last); self.assertNotIn('NOT FINISHED', last); self.assertEqual(last.count('Sheet:'), 10)


if __name__ == '__main__': unittest.main()
