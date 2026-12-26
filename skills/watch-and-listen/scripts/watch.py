#!/usr/bin/env python3
"""Turns a video into what an agent can see and hear. Needs ffmpeg; no Python packages.

  watch.py <video> [--from 1:00 --to 2:30] [--language en_US] [--out folder]
      reads every frame of the video (or a part) and lays out each one that differs from the one before it on picture
      sheets, every tile stamped with its time; timeline.md puts what is said (and how), other sounds, silences and cuts
      in order beside the tiles. When that is too much for one go, it gives an overview and says how to see every frame.
  watch.py <video> --every-frame [--from 1:00 --to 2:30]
      every differing frame, as many as fit in one go, and where to go on from.
  watch.py look <video> <time> [--span 1] [--out folder]
      one moment closely: its frames, larger, and the one at that time at full size.
"""
import argparse, hashlib, json, os, platform, re, shutil, statistics, subprocess, sys, tempfile, time
from operator import sub
from pathlib import Path

FONT = {'0': '75557', '1': '26227', '2': '71747', '3': '71717', '4': '55711', '5': '74717', '6': '74757', '7': '71122', '8': '75757', '9': '75717', ':': '02020', '.': '00002'}

BREATHS = {'breathing', 'gasp', 'sigh', 'sniff', 'snoring'}
# Two frames look the same when no spot of 1/128 of the picture's length differs by more than this, of 255, in light or colour.
SAME = 6
# Sheets made in one go: about as many as an agent can look through before it writes down what it saw.
GO = 30


def stop(message): sys.exit('watch: ' + message)
def run(command, **options): return subprocess.run([str(part) for part in command], stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, **options)


def seconds(text):
    if not re.fullmatch(r'(\d+:){0,2}\d+(\.\d+)?', text): raise argparse.ArgumentTypeError('write a time as 83, 1:23 or 1:02:03.5')
    total = 0.0
    for part in text.split(':'): total = total * 60 + float(part)
    return total


def clock(at, places=1):
    ticks = int(round(max(0, at) * 10 ** places)); whole, part = divmod(ticks, 10 ** places); hours, rest = divmod(whole, 3600)
    return (f'{hours}:{rest // 60:02d}' if hours else f'{rest // 60}') + f':{rest % 60:02d}.{part:0{places}d}'


def probe(video):
    found = run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', video])
    if found.returncode: stop('this file could not be read as a video: ' + found.stderr.decode(errors='replace').strip()[-300:])
    data = json.loads(found.stdout); streams = data.get('streams', [])
    picture = next((s for s in streams if s.get('codec_type') == 'video' and not s.get('disposition', {}).get('attached_pic')), None)
    size = None
    if picture:
        turned = any(abs(int(float(side.get('rotation', 0)))) % 180 == 90 for side in picture.get('side_data_list', []))
        size = (picture['height'], picture['width']) if turned else (picture['width'], picture['height'])
    return {'seconds': float(data.get('format', {}).get('duration') or 0), 'size': size, 'track': picture['index'] if picture else None, 'sound': any(s.get('codec_type') == 'audio' for s in streams), 'captions': [s for s in streams if s.get('codec_type') == 'subtitle']}


def source(video, start, length): return ['ffmpeg', '-v', 'error', '-y', '-ss', f'{start:.3f}', '-t', f'{length:.3f}', '-i', video]


def frames(video, info, start, length, look, size, log=subprocess.DEVNULL):
    """Each frame of the part in order, as bytes: every one the file holds, never one dropped or repeated to keep a pace."""
    command = source(video, start, length); command[1:3] = ['-hide_banner', '-nostats', '-v', 'level+info' if look.startswith('showinfo') else 'error']
    process = subprocess.Popen(command + ['-map', f"0:{info['track']}", '-vf', look, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], stdout=subprocess.PIPE, stderr=log, stdin=subprocess.DEVNULL)
    try:
        while True:
            data = process.stdout.read(size)
            if len(data) < size: break
            yield data
    finally: process.stdout.close(); process.kill(); process.wait()


def spot(cells, width, height):
    """Where the picture changed, when that is one small place; else None."""
    luma = width * height; places = [(n % width, n // width) if n < luma else ((n - luma) % (luma // 4) % (width // 2) * 2, (n - luma) % (luma // 4) // (width // 2) * 2) for n in cells]
    left, right, top, bottom = min(x for x, _ in places), max(x for x, _ in places), min(y for _, y in places), max(y for _, y in places)
    if (right - left + 1) * (bottom - top + 1) > luma * 0.06: return None
    down = ('top', 'middle', 'bottom')[min(2, (top + bottom) * 3 // (2 * height))]; along = ('left', 'centre', 'right')[min(2, (left + right) * 3 // (2 * width))]
    return 'centre' if (down, along) == ('middle', 'centre') else f'{down} {along}'


def survey(video, info, start, length, note, most=None):
    """
    Reads every frame and keeps each that differs from the last one kept, so slow changes count too: its number, its time,
    how much changed, and where when that is one small place. `most`: stop once so many are kept. Gives what it kept, how
    many frames it read, the cuts, and the time of the frame it stopped at (None at the end of the part).
    """
    width, height = (128, 72) if info['size'][0] >= info['size'][1] else (72, 128); luma = width * height; kept = []; steps = []; last = shown = before = None; went = 0; count = 0; stopped = False
    differ = lambda a, b: list(map(abs, map(sub, a, b))); weigh = lambda gap: sum(g for g in gap if g > SAME // 2)
    with tempfile.TemporaryFile() as log:
        for picture in frames(video, info, start, length, f'showinfo=checksum=0,scale={width}:{height}:flags=area,format=yuv420p', luma * 3 // 2, log):
            steps.append(sum(map(abs, map(sub, picture[:luma:5], last[:luma:5]))) / len(last[:luma:5]) if last and picture != last else 0.0)
            gap = None if shown is None or picture == shown else differ(picture, shown)
            if shown is None or gap and max(gap) > SAME:
                if len(kept) == most: stopped = True; count += 1; break
                moved = weigh(gap) if gap else 0
                # What shows for a moment and is gone: the frames on either side of it look alike.
                if before and weigh(differ(picture, before)) < 0.35 * min(went, moved): kept[-1]['brief'] = True
                kept.append({'n': count, 'moved': moved, 'spot': spot([n for n, g in enumerate(gap) if g > SAME], width, height) if gap else None}); before, shown, went = shown, picture, moved
            last = picture; count += 1
        log.seek(0); told = log.read()
    times = [start + float(at) for at in re.findall(rb'showinfo[^\n]*? n: *\d+ [^\n]*?pts_time:(-?[\d.]+)', told)]
    if not count: stop('no picture could be read from this part of the video (ffmpeg 5.1 or newer is needed).')
    if len(times) < count: stop('the times of the frames could not be read.')
    # Stopped on purpose, ffmpeg complains of its closed pipe while it reads on: only what it said up to the last frame taken counts.
    if stopped: told = told[:re.search(rb'showinfo[^\n]*? n: *%d ' % (count - 1), told).end()]
    damage = len(re.findall(rb'\[(?:error|fatal)\]', told))
    if damage: note(f'The file is damaged in places (ffmpeg gave {damage} errors): frames can be missing there.')
    for place, frame in enumerate(kept): frame['at'] = times[frame['n']]; frame['until'] = times[kept[place + 1]['n']] if place + 1 < len(kept) else times[count - 1]
    for frame in kept: frame['brief'] = frame.get('brief', False) and frame['until'] - frame['at'] <= 0.25
    cuts = [n for n in range(1, len(steps)) if steps[n] > 12 and steps[n] > 4 * (statistics.median(steps[max(0, n - 8):n + 9]) + 0.5)]
    cuts = [times[n] for i, n in enumerate(cuts) if not i or times[n] - times[cuts[i - 1]] > 0.5]
    return kept, count - stopped, cuts, times[count - 1] if stopped else None


def overview(kept, cuts, count):
    """The frames for a first look at more than fits: half evenly in time; then what showed for a moment and the cuts; the rest where the picture changes most."""
    if len(kept) <= count: return kept
    even = max(2, count // 2); first, end = kept[0]['at'], kept[-1]['until']; picked = set(); place = 0
    for step in range(even):
        while place + 1 < len(kept) and kept[place + 1]['at'] <= first + (end - first) * step / (even - 1): place += 1
        picked.add(place)
    at = {frame['at']: n for n, frame in enumerate(kept)}
    for some in ([n for n, frame in enumerate(kept) if frame['brief']], [at[cut] for cut in cuts if cut in at]):
        room = max(1, (count - len(picked)) * 2 // 3); picked |= set(some[::max(1, -(-len(some) // room))])
    total = sum(frame['moved'] for frame in kept); spread = count - len(picked); passed = 0.0; step = 0
    for n, frame in enumerate(kept):
        passed += frame['moved']
        if spread > 0 and total and passed >= total * (step + 0.5) / spread: picked.add(n); step = int(passed / total * spread + 0.5)
    return [kept[n] for n in sorted(picked)]


def stamp(canvas, stride, x, y, text):
    """Paints a time on a sheet: ffmpeg is often built without its text filter."""
    scale = 3; wide = (len(text) * 4 + 1) * scale; tall = 7 * scale
    for row in range(tall): at = (y + row) * stride + x * 3; canvas[at:at + wide * 3] = bytes(wide * 3)
    for i, letter in enumerate(text):
        for row, bits in enumerate(FONT[letter]):
            for column in range(3):
                if int(bits) >> (2 - column) & 1:
                    for line in range(scale): at = (y + (row + 1) * scale + line) * stride + (x + (i * 4 + 1 + column) * scale) * 3; canvas[at:at + scale * 3] = b'\xff\xe0\x50' * scale


def grid(size, large=False):
    """How a sheet is laid out: tiles across, tiles down, and one tile's width and height."""
    across, width = ((3, 512) if large else (5, 304)) if size[0] >= size[1] else (5, 304) if large else (8, 190)
    height = max(2, round(width * size[1] / size[0] / 2) * 2); return across, max(1, min(6, 1100 // height)), width, height


def sheets(video, info, start, length, picked, out, name, large=False):
    """Lays the picked frames out in reading order, as many to a sheet as still show well."""
    across, down, width, height = grid(info['size'], large); stride = width * across * 3; made = []; wanted = {frame['n']: place for place, frame in enumerate(picked)}; taken = 0; canvas = None
    for n, data in enumerate(frames(video, info, start, length, f'scale={width}:{height},format=rgb24', width * height * 3)):
        if n not in wanted: continue
        place = wanted[n] % (across * down)
        if not place: tiles = picked[wanted[n]:wanted[n] + across * down]; rows = (len(tiles) + across - 1) // across; canvas = bytearray(stride * height * rows)
        x = place % across * width; y = place // across * height
        for row in range(height): to = (y + row) * stride + x * 3; canvas[to:to + width * 3] = data[row * width * 3:(row + 1) * width * 3]
        stamp(canvas, stride, x, y, clock(picked[wanted[n]]['at'], 2)); taken += 1
        if place == len(tiles) - 1:
            path = out / f'{name}{len(made) + 1:02d}.jpg'; made.append({'file': path, 'frames': tiles})
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{width * across}x{height * rows}', '-i', '-', '-q:v', '3', '-frames:v', '1', str(path)], input=bytes(canvas), check=True)
        if taken == len(picked): break
    if taken < len(picked): stop(f'only {taken} of {len(picked)} pictures could be read.')
    return made


def ears(note):
    """The Mac's listening program, built from hear.swift the first time and kept."""
    if platform.system() != 'Darwin': note('Words and sounds were not heard: listening is built on macOS. Captions are used if the video has them.'); return None
    code = Path(__file__).with_name('hear.swift'); name = 'hear-' + hashlib.sha256(code.read_bytes()).hexdigest()[:16]
    for folder in (Path.home() / 'Library/Caches/watch-and-listen', Path(tempfile.gettempdir()) / f'watch-and-listen-{os.getuid()}'):
        try: folder.mkdir(parents=True, exist_ok=True, mode=0o700); own = folder.stat().st_uid == os.getuid()
        except OSError: continue
        if own and (folder / name).is_file(): return folder / name
        if not own or not os.access(folder, os.W_OK): continue
        fresh = folder / f'{name}.{os.getpid()}'; built = run(['swiftc', '-O', '-parse-as-library', '-module-cache-path', folder / 'modules', code, '-o', fresh]) if shutil.which('swiftc') else None
        if built is None: note("Words and sounds were not heard: Apple's command line tools are needed (xcode-select --install; ask the person first)."); return None
        if built.returncode: note('Words and sounds were not heard: the listening program did not build: ' + built.stderr.decode(errors='replace').strip()[-400:]); return None
        fresh.replace(folder / name); return folder / name
    note('Words and sounds were not heard: no folder to build the listening program in.'); return None


def listen(video, start, length, args, out, note):
    program = ears(note)
    if not program: return []
    track = out / 'sound.wav'; made = run(source(video, start, length) + ['-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', track])
    if made.returncode: note('The sound could not be read: ' + made.stderr.decode(errors='replace').strip()[-300:]); return []
    heard = run([program, track, args.language] + (['--download'] if args.download_speech_model else [])); track.unlink(); events = []
    if heard.returncode: note('Listening stopped early: ' + heard.stderr.decode(errors='replace').strip()[-300:])
    for line in heard.stdout.decode(errors='replace').splitlines():
        event = json.loads(line)
        if event['kind'] == 'note': note(event['text']); continue
        event['start'] += start; event['end'] += start; events.append(event)
    return events


def join_sounds(events):
    """One line for what was heard at a time, however long it lasted and however many names fit it. Speech is listed by its words."""
    said = [(e['start'], e['end']) for e in events if e['kind'] == 'said']; done = []
    def clear(event):
        # A voice's own breaths and hiss pass for gasps, sighs and insects: over speech a sound has to be plain.
        spoken = sum(max(0, min(event['end'], b) - max(event['start'], a)) for a, b in said) / (event['end'] - event['start'])
        return event['confidence'] >= (0.6 if spoken < 0.2 else 0.95 if event['name'] in BREATHS else 0.7)
    for event in sorted((e for e in events if e['kind'] == 'sound' and e['name'] != 'speech' and clear(e)), key=lambda e: e['start']):
        if done and event['start'] <= done[-1]['end'] and (event['name'] in done[-1]['names'] or event['start'] - done[-1]['start'] < 1): joined = done[-1]
        else: joined = {'kind': 'sound', 'start': event['start'], 'end': event['end'], 'names': {}}; done.append(joined)
        joined['end'] = max(joined['end'], event['end']); joined['names'][event['name']] = max(joined['names'].get(event['name'], 0), event['confidence'])
    return done


def manner(event, usual):
    said = []
    if event.get('pitch'): said.append(f"pitch {event['pitch']:.0f} Hz")
    pace = len(event['text'].split()) / max(0.4, event['end'] - event['start']); said.append(f'{pace:.1f} words/s')
    if event['loudness'] > usual + 5: said.append('louder than the rest')
    elif event['loudness'] < usual - 5: said.append('quieter than the rest')
    if event.get('confidence', 1) < 0.6: said.append('unsure of the words')
    return ', '.join(said)


def captions(video, info, out, note):
    beside = [Path(video).with_suffix(end) for end in ('.srt', '.vtt')]; found = next((path for path in beside if path.is_file()), None)
    if found is None and not info['captions']: return
    made = out / 'captions.srt'; done = run(['ffmpeg', '-v', 'error', '-y', '-i', found or video, '-map', '0:s:0', made])
    if done.returncode == 0 and made.is_file() and made.stat().st_size: note('The video has captions, written by its makers or a machine: captions.srt (times from the start of the video).')


def watch(args):
    video = args.video; info = probe(video); start = args.start or 0.0; end = min(args.end or info['seconds'], info['seconds']) if info['seconds'] else args.end
    if not end or end - start < 0.05: stop(f"nothing to watch between those times (the video is {clock(info['seconds'])} long).")
    length = end - start; out = folder(args); notes = []; note = notes.append; events = []; made = []
    if info['size']:
        across, down, *_ = grid(info['size']); one = across * down; reach = length + (1 if end == info['seconds'] else 0)
        kept, count, cuts, onward = survey(video, info, start, reach, note, GO * one if args.every_frame else None); picked = kept
        if onward is not None: end = onward; length = end - start; reach = length + 0.5
        if onward is None and len(kept) > GO * one and not args.every_frame:
            picked = overview(kept, cuts, 4 * one); left = -(-len(kept) // one)
            note(f'OVERVIEW ONLY: every one of the {count} frames was read and {len(kept)} differ, but only {len(picked)} of those are on these sheets. To see every one, run it again with --every-frame: {left} sheets, in {-(-left // GO)} goes.')
        else: note(f'FRAME BY FRAME: all {count} frames from {clock(start, 2)} to {clock(end, 2)} were read. The {len(kept)} that differ are on the sheets; ' + (f'the other {count - len(kept)} look the same as the tile before them.' if count > len(kept) else 'none was left out.'))
        if onward is not None: note(f"NOT FINISHED: go on with --every-frame --from {clock(onward, 3)}" + (f' --to {clock(args.end, 3)}' if args.end else '') + '. Write down what you saw first.')
        made = sheets(video, info, start, reach, picked, out, 'sheet')
        events += [{'kind': 'cut', 'start': at} for at in cuts if at < end or onward is None]
        for frame, after in zip(kept, kept[1:] + [None]):
            if frame['brief']: events.append({'kind': 'brief', 'start': frame['at'], 'end': frame['until'], 'spot': frame['spot']})
            elif frame['spot'] and not (events and events[-1]['kind'] == 'spot' and events[-1]['spot'] == frame['spot'] and frame['at'] - events[-1]['end'] < 1): events.append({'kind': 'spot', 'start': frame['at'], 'end': frame['at'], 'spot': frame['spot']})
            elif frame['spot']: events[-1]['end'] = frame['at']
            if frame['until'] - frame['at'] >= 1: events.append({'kind': 'still', 'start': frame['at'], 'end': frame['until']})
    else: note('This file has sound only.')
    if info['sound']: heard = listen(video, start, length, args, out, note); events += [e for e in heard if e['kind'] != 'sound'] + join_sounds(heard)
    else: note('The video has no sound track.')
    captions(video, info, out, note)
    spoken = [e['loudness'] for e in events if e['kind'] == 'said']; usual = statistics.median(spoken) if spoken else 0; lines = []
    for sheet in made:
        for tile, frame in enumerate(sheet['frames']): events.append({'kind': 'frame', 'start': frame['at'], 'sheet': sheet['file'].name, 'tile': tile + 1})
    events.sort(key=lambda e: (e['start'], e['kind'] != 'cut', e['kind'] != 'frame')); joined = []
    for event in events:
        # Tiles with nothing else between them are one line: a sheet can hold a second of video.
        if event['kind'] == 'frame' and joined and joined[-1]['kind'] == 'frame' and joined[-1]['sheet'] == event['sheet']: joined[-1].update(last=event['tile'], end=event['start'])
        else: joined.append(event)
    for event in joined:
        at = clock(event['start']); until = f"–{clock(event['end'])}" if 'end' in event else ''
        if event['kind'] == 'frame': lines.append(f"{clock(event['start'], 2)}" + (f"–{clock(event['end'], 2)}  see      {event['sheet']} tiles {event['tile']}–{event['last']}" if 'last' in event else f"  see      {event['sheet']} tile {event['tile']}"))
        elif event['kind'] == 'brief': lines.append(f"{clock(event['start'], 2)}  brief    something shows for {event['end'] - event['start']:.2f} s and is gone" + (f" ({event['spot']})" if event['spot'] else '') + ': look at it')
        elif event['kind'] == 'spot': lines.append(f"{clock(event['start'], 2)}" + (f"–{clock(event['end'], 2)}" if event['end'] > event['start'] else '') + f"  small    only a small place changes: {event['spot']}")
        elif event['kind'] == 'still': lines.append(f'{at}{until}  still    nothing changes in the picture')
        elif event['kind'] == 'cut': lines.append(f'{at}  cut      the picture changes at once')
        elif event['kind'] == 'silence': lines.append(f'{at}{until}  silence')
        elif event['kind'] == 'sound': lines.append(f"{at}{until}  sound    " + ', or '.join(f"{name.replace('_', ' ')} ({sure:.0%})" for name, sure in sorted(event['names'].items(), key=lambda item: -item[1])[:3]))
        else: lines.append(f"{at}{until}  said     \"{event['text']}\"  [{manner(event, usual)}]")
    size = f"{info['size'][0]}x{info['size'][1]}" if info['size'] else 'sound only'
    timeline = out / 'timeline.md'; timeline.write_text(f"# {Path(video).name}\n\nLength {clock(info['seconds'])}, {size}. This covers {clock(start)} to {clock(end)}.\n\n" + ''.join(f'- {text}\n' for text in notes) + '\n```\n' + '\n'.join(lines) + '\n```\n', encoding='utf-8')
    print(f'Timeline: {timeline}'); [print(f"Sheet: {s['file']}  ({clock(s['frames'][0]['at'], 2)} to {clock(s['frames'][-1]['at'], 2)})") for s in made]; [print('Note: ' + text) for text in notes]


def look(args):
    info = probe(args.video)
    if not info['size']: stop('this file has no picture.')
    if args.time > info['seconds']: stop(f"the video is only {clock(info['seconds'])} long.")
    span = max(0.1, args.span); start = max(0.0, min(args.time - span / 2, info['seconds'] - span)); out = folder(args); say = lambda text: print('Note: ' + text)
    kept, count, cuts, _ = survey(args.video, info, start, span, say); picked = overview(kept, cuts, 45); sheet = sheets(args.video, info, start, span, picked, out, f'look-{args.time:.2f}-', large=True)
    say(f'all {count} frames of these {span:g} s were read; {len(kept)} differ and {len(picked)} are shown.' + (' Use a shorter --span to see every one.' if len(picked) < len(kept) else ''))
    still = out / f'still-{args.time:.2f}.jpg'; run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{args.time:.3f}', '-i', args.video, '-frames:v', '1', '-vf', "scale='min(1600,iw)':-2", '-q:v', '2', still])
    for made in sheet: print(f"Sheet: {made['file']}  ({clock(made['frames'][0]['at'], 2)} to {clock(made['frames'][-1]['at'], 2)})")
    print(f'Still: {still}' if still.is_file() else 'Note: there is no single frame at that time; use the sheet.')


def folder(args):
    """Where the pictures go: the folder asked for, or one of the script's own, cleared a day later so nobody has to delete anything."""
    if args.out: out = Path(args.out).expanduser(); out.mkdir(parents=True, exist_ok=True); return out
    own = Path(tempfile.gettempdir()) / f"watched-{getattr(os, 'getuid', lambda: 0)()}"; own.mkdir(mode=0o700, exist_ok=True)
    if own.is_symlink() or hasattr(os, 'getuid') and own.stat().st_uid != os.getuid(): return Path(tempfile.mkdtemp(prefix='watch-'))
    for old in own.glob('watch-*'):
        if time.time() - old.stat().st_mtime > 86400: shutil.rmtree(old, ignore_errors=True)
    return Path(tempfile.mkdtemp(prefix='watch-', dir=own))


def main():
    # A Windows pipe may not take every letter of a file's name.
    for stream in (sys.stdout, sys.stderr): stream.reconfigure(encoding='utf-8', errors='replace')
    closely = sys.argv[1:2] == ['look']; parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); parser.add_argument('video')
    if closely: parser.add_argument('time', type=seconds); parser.add_argument('--span', type=float, default=1.0)
    else:
        parser.add_argument('--from', dest='start', type=seconds); parser.add_argument('--to', dest='end', type=seconds); parser.add_argument('--every-frame', action='store_true', help='every differing frame, part by part')
        parser.add_argument('--language', default='en_US', help='the language spoken, such as es_ES'); parser.add_argument('--download-speech-model', action='store_true', help="fetch Apple's speech model for that language")
    parser.add_argument('--out'); args = parser.parse_args(sys.argv[2:] if closely else None)
    for tool in ('ffmpeg', 'ffprobe'):
        if not shutil.which(tool): stop(f'{tool} is not on this computer. Ask the person before installing it (Mac: brew install ffmpeg; Windows: winget install Gyan.FFmpeg).')
    if not Path(args.video).is_file(): stop('there is no file at ' + args.video)
    args.video = str(Path(args.video).resolve()); (look if closely else watch)(args)


if __name__ == '__main__': main()
