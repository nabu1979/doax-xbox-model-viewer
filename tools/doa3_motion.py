"""Sample the 44 scalar tracks of the verified kasumi.mot fighting-game layout."""
from collections.abc import Mapping
from dataclasses import dataclass
import math
import struct

from model_animation import Clip, Segment
from model_skeleton import f32, identity, joint, solve_limb, translate


def action_directory(bank):
    if len(bank) < 0x88:
        raise ValueError("Invalid DOA3 action or bank")
    sections = struct.unpack_from('<34I', bank)
    directory = sections[0x54 // 4]
    first = directory + 1024 * 4 + 2
    if directory < 0x88 or first > len(bank) or bank[first-2:first] != b'\xff\xff':
        raise ValueError("Invalid action directory")
    offsets = struct.unpack_from('<1024I', bank, directory)
    limit = min((s for s in sections if s > directory), default=len(bank))
    if limit > len(bank) or any(p % 2 or not first <= p < limit for p in offsets):
        raise ValueError("Invalid action record offset")
    return offsets, limit


def opening_motion(bank, action, *, include_common=False):
    """Resolve the first animation instruction of a personal DOA3 action."""
    if not 0 <= action < 1024:
        raise ValueError("Invalid DOA3 action")
    offsets, limit = action_directory(bank)
    pos = offsets[action]
    end = min((p for p in offsets if p > pos), default=limit)

    def word():
        nonlocal pos
        if pos + 2 > end:
            raise ValueError("Truncated action instruction")
        value, = struct.unpack_from('<H', bank, pos)
        pos += 2
        return value

    op = word()
    if op == 0x6666:
        op = word()
    if op == 0x7777:
        op = word()
    if op in (0x1e, 0x69):
        word()
    elif op != 0:
        raise ValueError("Unsupported action opening")
    reference, start = word(), word()
    slot = reference & 0x3ff
    if reference >= 0x2000:
        if not include_common:
            raise ValueError("Action opening requires the common MOT bank")
        slot += FighterMotions.COMMON_BASE
    if not 1 <= start <= 0x7fff:
        raise ValueError("Unsupported action start")
    return slot, start - 1


@dataclass(frozen=True)
class Disc2Segment:
    start: int
    duration: int
    constant: float
    linear: float = 0.
    quadratic: float = 0.
    cubic: float = 0.

    def sample(self, tick):
        t = tick - self.start
        value = f32(f32(self.cubic*t) + self.quadratic)
        value = f32(f32(value*t) + self.linear)
        return f32(f32(value*t) + self.constant)


def disc2_segment(tick, duration, first, last, kind, data, pos):
    """Match the stored float32 coefficients before the game quantizes rotations."""
    difference = f32(last-first)
    secant = f32(difference/duration)
    if kind == 1:
        return Disc2Segment(tick,duration,first,secant)
    if kind == 2:
        curvature = struct.unpack_from('<h',data,pos+4)[0]/32768
        return Disc2Segment(tick,duration,first,f32(secant+f32(curvature*duration)),-curvature)
    if kind == 0:
        a, hi_a, hi_b, b = struct.unpack_from('<HbbH', data, pos+4)
        scale = f32(1e-6)
        left, right = f32((hi_a*65536+a)*scale), f32((hi_b*65536+b)*scale)
    else:
        a,b = struct.unpack_from('<hh',data,pos+4)
        left,right = a/131072, b/131072
    inv = f32(1/duration)
    slope = f32(difference*inv)
    quadratic = f32(f32(f32(3*slope)-f32(2*left+right))*inv)
    cubic = f32(f32(f32(left+right)-f32(2*slope))/(duration*duration))
    return Disc2Segment(tick,duration,first,left,quadratic,cubic)


def scalar_track(data, *, ultimate=False):
    tick = pos = 0
    segments = []
    while pos+4 <= len(data):
        header, low = struct.unpack_from('<hH', data, pos)
        duration = (header >> 2) & 1023
        encoded = (header >> 12 << 16) + low
        value = f32(encoded*f32(0.0001)) if ultimate else encoded*0.0001
        if header & 0xfff == 0:
            if len(data)-pos not in (4,6):
                raise ValueError("Unexpected bytes beyond MOT track terminator")
            segments.append(Disc2Segment(tick,0,value) if ultimate else Segment(tick,0,value,value))
            return tuple(segments)
        kind = header & 3
        end = pos + (10,4,6,8)[kind]
        if not duration or end+4 > len(data):
            raise ValueError("Invalid MOT key duration or span")
        next_header, next_low = struct.unpack_from('<hH', data, end)
        encoded = (next_header >> 12 << 16) + next_low
        if ultimate:
            next_value = f32(encoded*f32(0.0001))
            segments.append(disc2_segment(tick,duration,value,next_value,kind,data,pos))
            tick += duration
            pos = end
            continue
        next_value = encoded*0.0001
        start_slope = end_slope = 0.
        if kind == 0:
            a, hi_a, hi_b, b = struct.unpack_from('<HbbH', data, pos+4)
            start_slope, end_slope = (hi_a*65536+a)*1e-6, (hi_b*65536+b)*1e-6
        elif kind == 2:
            curvature, = struct.unpack_from('<h', data, pos+4)
            secant = (next_value-value)/duration
            change = curvature * duration / 32768
            start_slope, end_slope = secant+change, secant-change
        elif kind == 3:
            a, b = struct.unpack_from('<hh', data, pos+4)
            start_slope, end_slope = a/131072, b/131072
        segments.append(Segment(tick, duration, value, next_value, start_slope, end_slope, kind == 1))
        tick += duration
        pos = end
    raise ValueError("Missing MOT track terminator")


class Disc2PackedAngle(float):
    """A radian value which also preserves the exact unsigned Xbox rotation."""
    def __new__(cls, units):
        angle = super().__new__(cls, units * (math.tau/65536))
        angle.units = units
        return angle


@dataclass(frozen=True)
class Disc2PackedRootClip(Clip):
    rotations: tuple

    def sample(self, tick):
        pose = super().sample(tick)
        pose[3:6] = [Disc2PackedAngle(u) for u in self.rotations[tick]]
        return pose


def motion_directory(bank):
    # Personal MOT directories terminate with a null pointer. Their lengths
    # differ by fighter; the first track follows the terminator.
    directory = []
    for at in range(0, len(bank)-3, 4):
        word, = struct.unpack_from('<I', bank, at)
        if not word:
            break
        if word < at+4 or word > len(bank)-176:
            raise ValueError("Invalid personal MOT directory")
        directory.append(word)
    else:
        raise ValueError("Unterminated personal MOT directory")
    start = 4*(len(directory)+1)
    if not directory or min(directory) < start:
        raise ValueError("Invalid personal MOT directory")
    ordered = sorted(set(directory))
    previous = dict(zip(ordered, [start] + [p+176 for p in ordered[:-1]]))
    return directory, previous


def sparse_directory(bank, *, member_size=None):
    """Read the explicit actor-slot patches installed by the tag MOT loader."""
    size = len(bank) if member_size is None else member_size
    slots = {}
    for at in range(0, len(bank) - 7, 8):
        slot, table = struct.unpack_from('<II', bank, at)
        if slot == 0xffffffff:
            if table or not slots:
                raise ValueError("Invalid sparse MOT terminator")
            break
        if slot >= 1024 or slot in slots or table % 4 or table + 176 > size:
            raise ValueError("Invalid sparse MOT directory")
        slots[slot] = table
    else:
        raise ValueError("Unterminated sparse MOT directory")
    ordered = sorted(set(slots.values()))
    if ordered[0] < at + 8:
        raise ValueError("Sparse MOT tracks overlap their directory")
    previous = dict(zip(ordered, [at + 8] + [table + 176 for table in ordered[:-1]]))
    return slots, previous


def tag_member(rig, actor, partner, ultimate):
    """Resolve this ordered actor/partner pair through the supported edition's tables."""
    if ultimate:
        remap, matrix, width = 0x6959c0, 0x693518, 15
    else:
        remap, matrix, width = 0x2ff868, 0x302908, 19
    row = rig.data[rig.pos(remap + actor)]
    column = rig.data[rig.pos(remap + partner)]
    if max(row, column) >= width:
        raise ValueError("Invalid fighting style in tag table")
    member, = struct.unpack_from('<H', rig.data, rig.pos(matrix + 2 * (width * row + column)))
    if member == 0xffff:
        return None
    if ultimate:
        archive, member = struct.unpack_from('<BxH', rig.data, rig.pos(0x69f120 + 4 * member))
        if archive != 1:
            raise ValueError("Unexpected archive for Disc 2 tag motion")
    return member


def paired_action_rows(rig, actor, partner, ultimate):
    """Action row for each teammate when the game explicitly selects this pair."""
    tables = (0x6ae360, 0x6ae738) if ultimate else (0x2cd318, 0x2cd720)
    rows = []
    for table in tables:
        address = rig.word(rig.pos(table + 4*actor))
        for at in range(rig.pos(address), len(rig.data) - 15, 16):
            other, partner_row, actor_row = struct.unpack_from('<BxHH', rig.data, at)
            if other == 0xff or actor_row == 0xffff:
                break
            if other == partner:
                rows.append((actor_row, partner_row))
                break
    return rows


def paired_tag_slots(rows, actor_actions, partner_actions, actor_slots, partner_slots):
    """Return matching tag slots when both original actions open on frame one."""
    def first(bank, row):
        start, _, end = struct.unpack_from('<3I', bank)
        at = start + 8*row
        # Brad and Christie have a 33-word header. The other verified actors use 34.
        if start < 0x84 or at + 8 > end or end > len(bank):
            raise ValueError("Missing action row")
        action, = struct.unpack_from('<H', bank, at)
        return opening_motion(bank, action, include_common=True)

    matches = {}
    for local, remote in rows:
        try:
            slot, start = first(actor_actions, local)
            other, other_start = first(partner_actions, remote)
        except ValueError:
            continue
        if start == other_start == 0 and slot in actor_slots and other in partner_slots:
            matches.setdefault(slot, set()).add(other)
    return {slot: next(iter(others)) for slot, others in matches.items() if len(others) == 1}


def track_layout(bank, table, previous, ultimate):
    tracks = struct.unpack_from('<44I', bank, table)
    boundaries = sorted(set(tracks))
    packed_root = ultimate and len(boundaries) == 42 and tracks[3] == tracks[4] == tracks[5]
    if (len(boundaries) != 44 and not packed_root) or boundaries[0] < previous or boundaries[-1]+4 > table:
        raise ValueError("Unsupported scalar track table")
    ends = dict(zip(boundaries, boundaries[1:]+[table]))
    return tracks, ends, packed_root


def read_clip(bank, slot, *, ultimate=False):
    directory, previous = motion_directory(bank)
    if not 0 <= slot < len(directory):
        raise ValueError("Invalid personal MOT slot")
    table = directory[slot]
    return decode_clip(bank, table, previous[table], ultimate)


def decode_clip(bank, table, previous, ultimate):
    tracks, ends, packed_root = track_layout(bank, table, previous, ultimate)
    parsed = tuple(None if packed_root and i in (3, 4, 5) else
                   scalar_track(memoryview(bank)[start:ends[start]], ultimate=ultimate)
                   for i, start in enumerate(tracks))
    durations = {track[-1].start for track in parsed if track is not None}
    if len(durations) != 1:
        raise ValueError("Inconsistent personal motion track durations")
    count = 1 + durations.pop()
    if packed_root:
        start = tracks[3]
        size = count * 6
        if ends[start]-start != ((size+3) & ~3):
            raise ValueError("Invalid packed DOA2U rotation span")
        rotations = tuple(struct.iter_unpack('<3H', memoryview(bank)[start:start+size]))
        return Disc2PackedRootClip(count, parsed, rotations)
    return Clip(count, parsed)


class PersonalMotionBank(Mapping):
    """Index distinct personal clips and decode only the one currently in use."""
    def __init__(self, data, ultimate, *, keep_aliases=(0, 1, 12, 60, 61), sparse=False):
        self.data = data
        self.ultimate = ultimate
        if sparse:
            entries, self.previous = sparse_directory(data)
            directory = entries.items()
        else:
            entries, self.previous = motion_directory(data)
            directory = enumerate(entries)
        self.tables = {}
        self.frame_counts = {}
        seen = set()
        for slot, table in directory:
            if not sparse and table in seen and slot not in keep_aliases:
                continue
            seen.add(table)
            tracks, ends, _ = track_layout(data, table, self.previous[table], ultimate)
            root = tracks[0]
            channel = scalar_track(memoryview(data)[root:ends[root]], ultimate=ultimate)
            self.frame_counts[slot] = channel[-1].start + 1
            self.tables[slot] = table
        self.active_table = self.active_clip = None

    def __iter__(self):
        return iter(self.tables)

    def __len__(self):
        return len(self.tables)

    def __getitem__(self, slot):
        table = self.tables[slot]
        if table != self.active_table:
            clip = decode_clip(self.data, table, self.previous[table], self.ultimate)
            if clip.count != self.frame_counts[slot]:
                raise ValueError("Inconsistent indexed MOT duration")
            self.active_table, self.active_clip = table, clip
        return self.active_clip


@dataclass(frozen=True)
class ActionSequence:
    spans: tuple
    switches_at_end: bool = False


def read_action_sequence(bank, begin, end, personal, *, allow_script_end):
    """Read a unit-speed action up to an explicit release or the end of its commands."""
    # The original command handlers consume these operands without selecting
    # a new MOT or changing the source clock. Their other effects are separate.
    event_words = {3: 2, 46: 3, 56: 2, 66: 2, 76: 4, 81: 2}
    if personal.ultimate:
        event_words[116] = 3
    spans = []
    pos = begin
    slot = None
    first = until = 0
    while pos + 2 <= end:
        op, = struct.unpack_from('<H', bank, pos)
        if op == 0:
            if pos + 6 > end or (slot is not None and first == until):
                return None
            if slot is not None:
                spans.append((slot, first - 1, until - first))
            slot, first = struct.unpack_from('<HH', bank, pos + 2)
            if slot not in personal.frame_counts or not 1 <= first <= personal.frame_counts[slot]:
                return None
            until = first
            pos += 6
        elif slot is None:
            return None
        elif op == 1 and pos + 4 <= end:
            next_frame, = struct.unpack_from('<H', bank, pos + 2)
            if not until < next_frame <= personal.frame_counts[slot] + 1:
                return None
            until = next_frame
            pos += 4
        elif op == 2 and pos + 4 <= end and struct.unpack_from('<H', bank, pos + 2)[0] == 10:
            pos += 4
        elif op in event_words:
            pos += 2 * event_words[op]
        elif op == 15 and pos + 4 <= end and struct.unpack_from('<H', bank, pos + 2)[0] == 0xffff:
            if until > first and any(source != slot for source, _, _ in spans):
                spans.append((slot, first - 1, until - first))
                return ActionSequence(tuple(spans))
            return None
        elif op == 0xffff and allow_script_end and any(source != slot for source, _, _ in spans):
            # With no wait after the last selection, the command clock releases
            # on that very sample. Only the incoming pose is part of the switch.
            switches_at_end = until == first
            spans.append((slot, first - 1, 1 if switches_at_end else until - first))
            return ActionSequence(tuple(spans), switches_at_end)
        else:
            return None
    return None


def timed_action(bank, begin, end, personal):
    """Return only chains with an explicit release instruction."""
    sequence = read_action_sequence(bank, begin, end, personal, allow_script_end=False)
    return sequence.spans if sequence else None


def action_chains(bank, personal, *, switches=None):
    offsets, limit = action_directory(bank)
    bounds = sorted(set(offsets))
    ends = dict(zip(bounds, bounds[1:] + [limit]))
    actions = {}
    seen = set()
    for action, start in enumerate(offsets):
        if start in seen:
            continue
        seen.add(start)
        sequence = read_action_sequence(bank, start, ends[start], personal, allow_script_end=True)
        if sequence:
            actions[action] = sequence.spans
            if sequence.switches_at_end and switches is not None:
                switches.add(action)
    return actions


class ActionClip:
    def __init__(self, personal, spans):
        self.parts = [(personal[slot], start, length) for slot, start, length in spans]
        self.count = sum(length for _, _, length in spans)

    def sample(self, tick):
        if not 0 <= tick < self.count:
            raise ValueError('Frame outside action')
        for clip, start, length in self.parts:
            if tick < length:
                return clip.sample(start + tick)
            tick -= length


class FighterMotions(Mapping):
    """Stable picker keys for the fighter's personal bank and the disc's shared bank."""
    COMMON_BASE = 0x2000

    ACTION_BASE = 0x4000

    TAG_BASE = 0x10000
    TAG_SLOTS = 1024

    def __init__(self, personal, common=None, actions=None, tags=None):
        self.personal = personal
        self.common = common
        self.tags = tags or {}
        self.switches = set()
        self.actions = action_chains(actions, personal, switches=self.switches) if actions is not None else {}
        self.active_action = self.action_clip = None
        self.frame_counts = dict(personal.frame_counts)
        if common is not None:
            self.frame_counts.update((self.COMMON_BASE + slot, count)
                                     for slot, count in common.frame_counts.items())
        self.frame_counts.update((self.ACTION_BASE + action, sum(n for _, _, n in spans))
                                 for action, spans in self.actions.items())
        for partner, bank in self.tags.items():
            base = self.TAG_BASE + partner * self.TAG_SLOTS
            self.frame_counts.update((base + slot, count) for slot, count in bank.frame_counts.items())

    def __iter__(self):
        return iter(self.frame_counts)

    def __len__(self):
        return len(self.frame_counts)

    def __getitem__(self, key):
        if key >= self.TAG_BASE:
            partner, slot = divmod(key - self.TAG_BASE, self.TAG_SLOTS)
            return self.tags[partner][slot]
        if key >= self.ACTION_BASE:
            action = key - self.ACTION_BASE
            if action != self.active_action:
                self.action_clip = ActionClip(self.personal, self.actions[action])
                self.active_action = action
            return self.action_clip
        if key >= self.COMMON_BASE and self.common is not None:
            return self.common[key - self.COMMON_BASE]
        return self.personal[key]


def pose_matrices(exe, offsets, pose, *, wrists=False):
    """Fixed facing, flat ground, direct look. Reuse the two-bone IK for the static preview."""
    # Retail limb targets are relative to the actor's ground origin, while
    # the pelvis sits at the root channels (ch0, ch1, ch2); only the height
    # ch1 separates the two frames. Restore the horizontal root travel
    # (ch0, ch2) on each target below so the solver sees every target in
    # the pelvis frame.
    # Playback is in place, as in DOAX and DOA2U: the root's horizontal
    # channels are zeroed, so the pelvis stays at (0, ch1, 0) -- horizontal
    # position fixed, height still following ch1 -- and the targets are
    # already in that frame, so the restoration below adds zero.
    pose = list(pose)
    pose[0] = pose[2] = 0.0
    bones = [identity() for _ in range(17)]
    bones[2] = joint(identity(), pose[:3], pose[3:6])
    bones[0] = joint(bones[2], offsets[0], pose[6:9])
    bones[1] = joint(bones[0], offsets[1], pose[9:12])
    limbs, lengths = [], []
    for index in range(4):
        end, upper, lower, parent, negate = struct.unpack_from(
            '<5B', exe.data, exe.pos(0x2da7c4 + 5 * index))
        target, rotation, pole = struct.unpack_from(
            '<3B', exe.data, exe.pos(0x2da884 + 3 * index))
        if max(end, upper, lower, parent) >= 15 or negate > 1:
            raise ValueError("Unsupported DOA3 limb descriptor")
        if target + 3 > len(pose) or rotation + 3 > len(pose) or pole + 2 > len(pose):
            raise ValueError("Missing limb motion channel")
        pose[target] += pose[0]
        pose[target + 2] += pose[2]
        # The shared solver accepts three groups of channel indices and two
        # local rotations in quarter turns. DOA3 stores the upper +Z basis at
        # 0x9f004 and adds a half turn about Y for the lower -Z mesh at 0x9f09b.
        channels = [*range(target, target + 3), *range(rotation, rotation + 3),
                    pole, pole + 1]
        limbs.append([end, parent, upper, lower, 255, *channels, 0,
                      0, 0, 0, 0, 2, 0, 0, 1 - negate, 0])
        a, b = math.hypot(*offsets[lower]), math.hypot(*offsets[end])
        measures = dict(proximal=a, distal=b, squared_difference=a*a-b*b)
        lengths.append({**measures, **{'alternate_'+k:v for k,v in measures.items()}})
    tables = dict(limbs=limbs, offsets=offsets)
    state = dict(position=(0,0,0), ground_height=0, terrain_disabled=1, target_mask=0,
                 minimum_bend=0, upper_morph=0, lower_morph=0, lengths=lengths)
    for i in range(4):
        solve_limb(tables, pose, state, i, bones)
    for i in (15,16):
        bones[i] = translate(bones[1], offsets[i])
    if wrists:
        # The retail follow-up at 0x9f385 twists the forearm in its local XY
        # plane to follow the hand. The first arm writes slot 20, the next 19.
        units, radians = struct.unpack_from('<2f', exe.data, exe.pos(0x250f18))
        bones.extend(identity() for _ in range(4))
        for i in range(2):
            hand, _, forearm, _, reverse = struct.unpack_from('<5B', exe.data, exe.pos(0x2da7c4+5*i))
            axis, basis = bones[hand][8:11], bones[forearm]
            x, y = (sum(a*b for a,b in zip(axis, basis[j:j+3])) for j in (0,4))
            angle = (int(math.atan2(y,x)*units) + reverse*0x8000)*radians
            sine, cosine = f32(math.sin(angle)), f32(math.cos(angle))
            result = list(basis)
            for j in range(3):
                result[j] = f32(cosine*basis[j] + sine*basis[j+4])
                result[j+4] = f32(-sine*basis[j] + cosine*basis[j+4])
            bones[20-i] = result
    return bones
