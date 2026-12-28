"use strict";
/* DOAX Viewer pipeline — JavaScript port of the repo's Python conversion code.
   Sources: app/src/main/python/{disc,afs_extract,model_animation,model_skeleton,
   model_pose,model_format,texture_rip,joints,rig,wardrobe,chest,blink,secondary,
   doax_rigid,exporter,playback}.py + tools/inspect_title.py (EDITIONS).
   ISO bytes are only ever range-read through Blob.slice(); nothing is uploaded. */
window.DOAXP = (function () {

var f32 = Math.fround;
function DV(buf) {
  if (buf instanceof ArrayBuffer) return new DataView(buf);
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
}
/* Bounds-checked scalar readers: a raw DataView RangeError ("Offset is
   outside the bounds of the DataView") carries no offset or context, so
   every scalar read goes through these and fails with a descriptive
   Error that names the offset and the buffer length instead. */
function need(d, o, n, what) {
  if (!(o >= 0) || o + n > d.byteLength) err(what + " outside input (offset " + o + ", need " + n + ", length " + d.byteLength + ")");
}
function u32(d, o) { need(d, o, 4, "u32"); return d.getUint32(o, true); }
function i32(d, o) { need(d, o, 4, "i32"); return d.getInt32(o, true); }
function u16(d, o) { need(d, o, 2, "u16"); return d.getUint16(o, true); }
function i16(d, o) { need(d, o, 2, "i16"); return d.getInt16(o, true); }
function f32r(d, o) { need(d, o, 4, "f32"); return d.getFloat32(o, true); }
function bytesEq(d, o, s) {
  if (o < 0 || o + s.length > d.byteLength) return false;
  for (var i = 0; i < s.length; i++) if (d.getUint8(o + i) !== s.charCodeAt(i)) return false;
  return true;
}
/* Tag an error with the pipeline stage that raised it (first tag wins),
   keeping the original stack trace intact for the UI error log. */
function tagStage(e, stage) { if (e && !e.stage) e.stage = stage; return e; }
function step(stage, fn) { try { return fn(); } catch (e) { throw tagStage(e, stage); } }
function tagPromise(stage, promise) {
  return promise.catch(function (e) { throw tagStage(e, stage); });
}
function sha256Hex(buf) {
  return crypto.subtle.digest("SHA-256", buf).then(function (h) {
    var b = new Uint8Array(h), s = "";
    for (var i = 0; i < b.length; i++) s += ("0" + b[i].toString(16)).slice(-2);
    return s;
  });
}
function err(msg) { throw new Error(msg); }

/* ================= disc.py + inspect_title.py ================= */
var SECTOR = 2048;
var XBOX_MAGIC = "MICROSOFT*XBOX*MEDIA";
var SUPPORTED_XBE = "053d44e885fa33c1d15d909a533f39dfbd976e97eeaf67e4fdef8438ea7e5c54";
var EDITIONS = {};
EDITIONS[SUPPORTED_XBE] = "DOAX US";
EDITIONS["30d5bd3ff363afb72ea4d5058537013e284df0930f1921d345aeaf44af288a0c"] = "DOA2 Ultimate Disc 2";
EDITIONS["469cb086048020d04fbc45b05fd5c470b479f06013d77d736c0ea11df5de85df"] = "DOA3 Japan 3.1";
EDITIONS["5fa3997b0d518a9db3867ca6ae2942c99e5349fd138f536ff56772e1a0202200"] = "NINJA GAIDEN Black";

/* refetch (optional): returns a Promise<File> for a fresh snapshot of the same
   file from its FileSystemFileHandle. A picked File can go stale on Android
   (the backing file moves, or the picker's read grant lapses); reads then
   reject with NotFoundError even though the ISO opened fine minutes earlier.
   On that error the disc re-acquires the File once and retries the read.
   `stale` is set when the file stays unreachable after re-acquiring, so the
   UI can drop the dead registration instead of failing on every tap. */
function Disc(file, refetch) { this.file = file; this.length = file.size; this.refetch = refetch || null; this.stale = false; this._refetching = null; }
Disc.prototype._readOnce = function (offset, size) {
  return this.file.slice(offset, offset + size).arrayBuffer().then(function (ab) {
    var out = new Uint8Array(ab);
    if (out.length !== size) err("ISOが途中で終了しました。");
    return out;
  });
};
Disc.prototype.read = function (offset, size) {
  if (offset < 0 || size < 0 || offset + size > this.length || size > (32 << 20)) err("ISO内のファイル範囲が不正です。");
  if (size === 0) return Promise.resolve(new Uint8Array(0));
  var self = this;
  return this._readOnce(offset, size).catch(function (e) {
    if (!e || (e.name !== "NotFoundError" && e.name !== "NotReadableError")) throw e;
    if (!self.refetch) { if (e.name === "NotFoundError") self.stale = true; throw e; }
    if (!self._refetching) {
      self._refetching = self.refetch().then(function (file) {
        self._refetching = null;
        if (file) { self.file = file; self.length = file.size; }
      }, function (e2) { self._refetching = null; throw e2; });
    }
    return self._refetching.then(function () {
      if (offset + size > self.length) err("ISO内のファイル範囲が不正です。");
      return self._readOnce(offset, size);
    }).catch(function (e3) {
      if (e3 && e3.name === "NotFoundError") self.stale = true;
      throw e3;
    });
  });
};
Disc.prototype.init = function () {
  var self = this, bases = [0, 0x18300000, 0x0FD90000, 0x02080000], i = 0;
  function next() {
    if (i >= bases.length) err("Xboxのゲームパーティションが見つかりません。");
    var base = bases[i++], offset = base + 32 * SECTOR;
    if (offset + SECTOR > self.length) return next();
    return self.read(offset, SECTOR).then(function (header) {
      var d = DV(header);
      var ok = true;
      for (var k = 0; k < 20; k++) if (d.getUint8(k) !== XBOX_MAGIC.charCodeAt(k) || d.getUint8(SECTOR - 20 + k) !== XBOX_MAGIC.charCodeAt(k)) { ok = false; break; }
      if (!ok) return next();
      self.base = base;
      self.directory = [base + u32(d, 20) * SECTOR, u32(d, 24)];
      return self._directory(self.directory[0], self.directory[1]).then(function (root) {
        self._root = root;
        self.root = {};
        root.forEach(function (e) { if (!e[3]) self.root[e[0]] = [e[1], e[2]]; });
        return self;
      });
    });
  }
  return next();
};
Disc.prototype._directory = function (offset, length) {
  if (!(14 <= length && length <= (2 << 20))) err("ISOのディレクトリ長が不正です。");
  var self = this;
  return this.read(offset, length).then(function (directory) {
    var d = DV(directory), result = [], seen = {}, names = {}, pending = [0];
    while (pending.length) {
      var p = pending.pop();
      if (seen[p] || p + 14 > length) err("ISOのディレクトリ索引が不正です。");
      seen[p] = true;
      var left = u16(d, p), right = u16(d, p + 2), sector = u32(d, p + 4), size = u32(d, p + 8);
      var flags = d.getUint8(p + 12), n = d.getUint8(p + 13);
      var nameBytes = directory.subarray(p + 14, p + 14 + n);
      var name = "";
      for (var i = 0; i < nameBytes.length; i++) name += String.fromCharCode(nameBytes[i]);
      name = name.toLowerCase();
      if (!n || name.length !== n || name === "." || name === ".." || /[/\\\0]/.test(name)) err("ISOのファイル名が不正です。");
      if (names[name]) err("ISOにファイル名の重複があります。");
      names[name] = true;
      var start = self.base + sector * SECTOR;
      if (start + size > self.length) err("ISO内のファイル範囲が不正です。");
      result.push([name, start, size, !!(flags & 16)]);
      [left, right].forEach(function (k) { if (k) pending.push(k * 4); });
    }
    return result;
  });
};
Disc.prototype.files = function () {
  var self = this, out = [], seen = {};
  seen[this.directory[0]] = true;
  function walk(prefix, entries) {
    var chain = Promise.resolve();
    entries.forEach(function (e) {
      chain = chain.then(function () {
        var path = prefix + e[0];
        if (!e[3]) { out.push([path, e[1], e[2]]); return null; }
        if (e[2]) {
          if (seen[e[1]] || Object.keys(seen).length >= 65536 || path.length > 4096) err("ISOのサブディレクトリ索引が不正です。");
          seen[e[1]] = true;
          return self._directory(e[1], e[2]).then(function (sub) { return walk(path + "/", sub); });
        }
        return null;
      });
    });
    return chain;
  }
  return walk("", this._root).then(function () { return out; });
};
Disc.prototype.identity = function (name) {
  name = name || "default.xbe";
  var self = this, ent = this.root[name] || [0, 0], offset = ent[0], size = ent[1];
  return this.read(offset, Math.min(0x11c, size)).then(function (header) {
    if (header.length < 0x11c || !bytesEq(DV(header), 0, "XBEH")) err("XBEヘッダーが不正です。");
    var d = DV(header), base = u32(d, 0x104), headers = u32(d, 0x108);
    var cert = u32(d, 0x118) - base;
    if (!(0x11c <= cert && cert <= Math.min(headers, size) - 0xb0)) err("XBE証明書が範囲外です。");
    return self.read(offset + cert, 0xb0).then(function (certificate) {
      var cd = DV(certificate);
      var certSize = u32(cd, 0);
      if (!(0xb0 <= certSize && certSize <= Math.min(headers, size) - cert)) err("XBE証明書のサイズが不正です。");
      var titleId = u32(cd, 8);
      var title = "";
      for (var i = 0; i < 40; i++) { var ch = u16(cd, 12 + i * 2); if (!ch) break; title += String.fromCharCode(ch); }
      var info = { title: title, title_id: ("0000000" + titleId.toString(16)).slice(-8).toUpperCase(),
        region: u32(cd, 0xa0), disc: u32(cd, 0xa8), version: u32(cd, 0xac) };
      var acc = [], pos = 0;
      function step() {
        if (pos >= size) {
          var total = acc.reduce(function (s, p) { return s + p.length; }, 0);
          var all = new Uint8Array(total), o = 0;
          acc.forEach(function (p) { all.set(p, o); o += p.length; });
          return sha256Hex(all);
        }
        var n = Math.min(1 << 20, size - pos);
        return self.read(offset + pos, n).then(function (part) { acc.push(part); pos += n; return step(); });
      }
      return step().then(function (hex) { info.sha256 = hex; return info; });
    });
  });
};
Disc.prototype.executable = function () {
  var ent = this.root["default.xbe"] || [0, 0], self = this;
  return this.read(ent[0], ent[1]).then(function (blob) {
    return sha256Hex(blob).then(function (hex) {
      if (hex !== SUPPORTED_XBE) err("この版は未対応です。対応する北米版のISOを選んでください。");
      return blob;
    });
  });
};
Disc.prototype.member = function (archive, ordinal, expected) {
  var ent = this.root[archive], self = this;
  if (!ent) err("AFSの索引が不正です。");
  var start = ent[0], size = ent[1];
  return this.read(start, 8).then(function (head) {
    var d = DV(head);
    if (!bytesEq(d, 0, "AFS\0")) err("AFSの索引が不正です。");
    var count = u32(d, 4);
    if (!(0 <= ordinal && ordinal < count) || 8 + count * 8 > size) err("AFSの索引が不正です。");
    return self.read(start + 8 + ordinal * 8, 8).then(function (pair) {
      var pd = DV(pair), off = u32(pd, 0), len = u32(pd, 4);
      if (len !== expected.bytes || off < 8 + 8 * count || off + len > size) err("対応版の資産サイズと一致しません。");
      return self.read(start + off, len).then(function (blob) {
        return sha256Hex(blob).then(function (hex) {
          if (hex !== expected.sha256) err("対応版の資産と一致しません: " + expected.name);
          return blob;
        });
      });
    });
  });
};

/* ArchiveView (inspect_title.py): AFS metadata reader over one disc member. */
function ArchiveView(disc, start, size) { this.disc = disc; this.start = start; this.size = size; this.pos = 0; }
ArchiveView.prototype.seek = function (offset, whence) {
  this.pos = [0, this.pos, this.size][whence || 0] + offset;
  if (!(0 <= this.pos && this.pos <= this.size)) err("AFS seek outside disc member");
  return this.pos;
};
ArchiveView.prototype.read = function (size) {
  size = Math.min(size, this.size - this.pos);
  var self = this;
  return this.disc.read(this.start + this.pos, size).then(function (data) { self.pos += data.length; return data; });
};

/* afs_extract.read_entries — async over a seekable view. */
function afsReadEntries(source) {
  source.seek(0, 2);
  var length = source.pos;
  source.seek(0, 0);
  return source.read(8).then(function (header) {
    if (header.length !== 8 || !bytesEq(DV(header), 0, "AFS\0")) err("Not an AFS archive");
    var count = u32(DV(header), 4), tableEnd = 8 + count * 8;
    if (tableEnd > length || count > 1000000) err("Invalid AFS entry count");
    return source.read(count * 8).then(function (table) {
      var td = DV(table), entries = [];
      for (var i = 0; i < count; i++) entries.push({ offset: u32(td, i * 8), size: u32(td, i * 8 + 4), name: "" });
      entries.forEach(function (e) {
        if (e.offset + e.size > length || (e.size && e.offset < tableEnd)) err("AFS entry lies outside payload area");
      });
      var first = entries.reduce(function (m, e) { return e.size ? Math.min(m, e.offset) : m; }, length);
      var pointers = [];
      [tableEnd, first - 8].forEach(function (p) { if (pointers.indexOf(p) < 0) pointers.push(p); });
      var pi = 0;
      function tryPointer() {
        if (pi >= pointers.length) return Promise.resolve(entries);
        var pointer = pointers[pi++];
        if (pointer < tableEnd || pointer + 8 > first) return tryPointer();
        source.seek(pointer, 0);
        return source.read(8).then(function (pair) {
          var pd = DV(pair), off = u32(pd, 0), sz = u32(pd, 4);
          if (!off && !sz) return tryPointer();
          if (sz < count * 48 || off < tableEnd || off + sz > length) return tryPointer();
          if (entries.some(function (e) { return e.size && off < e.offset + e.size && e.offset < off + sz; })) return tryPointer();
          var named = [], start = 0;
          function batch() {
            if (start >= count) return Promise.resolve(named);
            var slice = entries.slice(start, start + 1024);
            source.seek(off + 48 * start, 0);
            return source.read(48 * slice.length).then(function (records) {
              if (records.length !== 48 * slice.length) err("Truncated AFS filename table");
              slice.forEach(function (e, j) {
                var raw = records.subarray(j * 48, j * 48 + 32), nm = "";
                for (var k = 0; k < raw.length && raw[k]; k++) nm += String.fromCharCode(raw[k]);
                named.push({ offset: e.offset, size: e.size, name: nm });
              });
              start += 1024;
              return batch();
            });
          }
          return batch();
        });
      }
      return tryPointer();
    });
  });
}

/* ================= model_animation.py ================= */
function expandFmt(fmt, chars) {
  var types = [], re = new RegExp("(\\d*)([" + chars + "])", "g"), mm, consumed = 0;
  while ((mm = re.exec(fmt))) {
    var n = mm[1] ? parseInt(mm[1], 10) : 1;
    for (var i = 0; i < n; i++) types.push(mm[2]);
    consumed = re.lastIndex;
  }
  if (!types.length || consumed !== fmt.length) err("Unsupported unpack format " + fmt);
  return types;
}
function au(data, offset, fmt) {
  var d = DV(data), types = expandFmt(fmt, "HI"), out = [], size = 0, pos = offset;
  types.forEach(function (t) { size += t === "H" ? 2 : 4; });
  if (offset < 0 || offset + size > data.length) err("Record outside input");
  types.forEach(function (t) {
    if (t === "H") { out.push(u16(d, pos)); pos += 2; } else { out.push(u32(d, pos)); pos += 4; }
  });
  return out;
}
function floatBits(bits) { var b = new ArrayBuffer(4), v = new DataView(b); v.setUint32(0, bits >>> 0, true); return v.getFloat32(0, true); }
function decodeValue(header, payload) {
  var exponent = (header >> 12) & 7, sign = (header & 0x8000) << 16;
  if (!exponent) return (sign ? -1 : 1) * payload / 65536;
  return floatBits((sign | ((exponent + 126) << 23) | (payload << 7)) >>> 0);
}
function decodeTangent(bits) {
  var sign = (bits & 0x800000) << 8, exponent = (bits >> 19) & 15, mantissa = bits & 0x7ffff;
  if (exponent) return floatBits((sign | ((exponent + 112) << 23) | (mantissa << 4)) >>> 0);
  if (!mantissa) return 0.0;
  return floatBits((sign | (((mantissa >> 16) + 105) << 23) | ((mantissa & 65535) << 7)) >>> 0);
}
function Segment(start, duration, value, endValue, slope, endSlope, linear) {
  this.start = start; this.duration = duration; this.value = value; this.end_value = endValue;
  this.slope = slope || 0; this.end_slope = endSlope || 0; this.linear = !!linear;
}
Segment.prototype.sample = function (tick) {
  if (!this.duration) return this.value;
  var x = Math.min(Math.max(tick - this.start, 0), this.duration);
  var secant = (this.end_value - this.value) / this.duration;
  if (this.linear) return this.value + x * secant;
  var quadratic = (3 * secant - 2 * this.slope - this.end_slope) / this.duration;
  var cubic = (this.slope + this.end_slope - 2 * secant) / Math.pow(this.duration, 2);
  return ((cubic * x + quadratic) * x + this.slope) * x + this.value;
};
function parseTrack(data, offset, end) {
  if (!(0 <= offset && offset < end && end <= data.length)) err("Invalid track span");
  var segments = [], tick = 0;
  while (offset < end) {
    var hp = au(data, offset, "HH"), header = hp[0], payload = hp[1];
    var duration = (header >> 2) & 1023, kind = header & 3;
    var value = decodeValue(header, payload);
    if (!duration) { segments.push(new Segment(tick, 0, value, value)); return segments; }
    if (kind !== 0 && kind !== 1) err("Unsupported segment form " + kind);
    var step = kind === 1 ? 4 : 10;
    var nh = au(data, offset + step, "HH");
    var slope = 0, endSlope = 0;
    if (kind === 0) {
      var t = au(data, offset + 4, "HHH");
      slope = decodeTangent(t[0] | ((t[2] & 255) << 16));
      endSlope = decodeTangent(t[1] | ((t[2] >> 8) << 16));
    }
    segments.push(new Segment(tick, duration, value, decodeValue(nh[0], nh[1]), slope, endSlope, kind === 1));
    offset += step; tick += duration;
  }
  err("Missing track terminal");
}
function Clip(count, tracks) { this.count = count; this.tracks = tracks; }
Clip.sampleTrack = function (track, tick) {
  var seg = null;
  for (var i = 0; i < track.length; i++) if (tick < track[i].start + track[i].duration) { seg = track[i]; break; }
  if (!seg) seg = track[track.length - 1];
  return seg.sample(tick);
};
Clip.prototype.sampleTrack = function (track, tick) { return Clip.sampleTrack(track, tick); };
Clip.prototype.sample = function (tick) {
  if (!Number.isInteger(tick) || !(0 <= tick && tick < this.count)) err("Tick must be an integer within the clip");
  return this.tracks.map(function (track) {
    if (!track) return null;
    var v = Clip.sampleTrack(track, tick);
    if (!isFinite(v)) err("Nonfinite animation sample");
    return v;
  });
};
function parseClip(bank, slot) {
  if (!Number.isInteger(slot) || !(0 <= slot && slot < 1000)) err("Clip slot outside bank");
  var offsets = au(bank, 0, "1001I");
  if (offsets[1000] !== 0) err("Missing bank table sentinel");
  if (offsets.some(function (o) { return o && !(4004 <= o && o <= bank.length - 4); })) err("Clip outside bank payload");
  var start = offsets[slot];
  if (!start) err("Absent clip");
  var later = offsets.filter(function (o) { return o > start; });
  var end = later.length ? Math.min.apply(null, later) : bank.length;
  var data = bank.subarray(start, end);
  var hc = au(data, 0, "HH"), count = hc[0], channels = hc[1];
  if (!count || channels !== 60) err("Unsupported clip header");
  var tracks = au(data, 4, "60I");
  if (tracks.some(function (o) { return o && !(244 <= o && o <= data.length - 4); })) err("Track outside clip payload");
  var boundaries = Array.from(new Set(tracks.filter(function (o) { return o !== 0; }))).sort(function (a, b) { return a - b; });
  boundaries.push(data.length);
  var ends = {};
  for (var i = 0; i < boundaries.length - 1; i++) ends[boundaries[i]] = boundaries[i + 1];
  var parsed = {};
  boundaries.slice(0, -1).forEach(function (o) { parsed[o] = parseTrack(data, o, ends[o]); });
  return new Clip(count, tracks.map(function (o) { return o ? parsed[o] : null; }));
}

/* ================= model_pose.py (identity) + model_skeleton.py ================= */
function identity() { return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]; }
var HALF_PI = f32(Math.PI / 2);
function sineCosine(angle) {
  var turns = f32(Math.abs(angle) * f32(2 / f32(Math.PI)));
  if (turns >= 16777216) turns %= 4;
  function quarter(turn) {
    var quadrant = Math.trunc(turn), u = f32(turn - quadrant);
    if (quadrant & 1) u = f32(1 - u);
    var square = f32(u * u), value = f32(-0.004681754135318688);
    [0.07969262624616703, -0.6459640975062462, Math.PI / 2].forEach(function (c) {
      value = f32(f32(value * square) + f32(c));
    });
    value = f32(value * u);
    return (quadrant & 2) ? -value : value;
  }
  return [(angle < 0 ? -1 : 1) * quarter(turns), quarter(f32(turns + 1))];
}
function matMultiply(a, b) {
  var out = new Array(16);
  for (var r = 0; r < 4; r++) for (var c = 0; c < 4; c++) {
    out[r * 4 + c] = f32(a[r*4]*b[c] + a[r*4+1]*b[4+c] + a[r*4+2]*b[8+c] + a[r*4+3]*b[12+c]);
  }
  return out;
}
function matTranslate(matrix, xyz) {
  var out = matrix.slice();
  for (var c = 0; c < 4; c++) out[12 + c] = f32(xyz[0]*matrix[c] + xyz[1]*matrix[4+c] + xyz[2]*matrix[8+c] + matrix[12+c]);
  return out;
}
function matRotate(matrix, axis, angle) {
  var rotation = identity(), a = (axis + 1) % 3, b = (axis + 2) % 3, sc = sineCosine(angle);
  rotation[a*4+a] = rotation[b*4+b] = sc[1];
  rotation[a*4+b] = sc[0]; rotation[b*4+a] = -sc[0];
  return matMultiply(rotation, matrix);
}
function matEuler(matrix, angles) { for (var i = 0; i < 3; i++) { var axis = [2,1,0][i]; matrix = matRotate(matrix, axis, angles[axis]); } return matrix; }
function matJoint(parent, offset, angles) { return matEuler(matTranslate(parent, offset), angles); }
function vdot(a, b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
function vnormalize(vector) {
  var length = f32(Math.sqrt(f32(vdot(vector, vector))));
  return [length ? vector.map(function (v) { return f32(v / length); }) : vector.slice(), length];
}
function vcross(a, b) { return [0,1,2].map(function (i) { return f32(a[(i+1)%3]*b[(i+2)%3] - a[(i+2)%3]*b[(i+1)%3]); }); }
function clampN(value, low, high) { low = low === undefined ? -1 : low; high = high === undefined ? 1 : high; return Math.min(high, Math.max(low, value)); }
function swing(a, b) {
  var cosine = vdot(a, b), axis = vcross(a, b), m = identity(), r, c, i;
  if (1 + cosine <= 1e-6) return m;
  for (r = 0; r < 3; r++) for (c = 0; c < 3; c++)
    m[r*4+c] = f32((r === c ? cosine : 0) + axis[r]*axis[c]/(1+cosine));
  for (i = 0; i < 3; i++) { var x = (i+1)%3, y = (i+2)%3; m[x*4+y] = f32(m[x*4+y] + axis[i]); m[y*4+x] = f32(m[y*4+x] - axis[i]); }
  return m;
}
function matBlend(a, b, weight) {
  var transpose = identity(), rotation = identity(), r, c;
  for (r = 0; r < 3; r++) for (c = 0; c < 3; c++) transpose[r*4+c] = a[c*4+r];
  var relative = matMultiply(b, transpose);
  var nr = vnormalize([f32(relative[6]-relative[9]), f32(relative[8]-relative[2]), f32(relative[1]-relative[4])]);
  var axis = nr[0], length = nr[1];
  var cosine = f32((relative[10] + relative[5] + relative[0] - 1) * 0.5);
  var sc = sineCosine(f32(Math.atan2(length * 0.5, cosine) * weight)), s = sc[0], co = sc[1];
  for (r = 0; r < 3; r++) for (c = 0; c < 3; c++)
    rotation[r*4+c] = f32((r === c ? co : 0) + (1 - co) * axis[r] * axis[c]);
  for (var i = 0; i < 3; i++) { var u = (i+1)%3, v = (i+2)%3; rotation[u*4+v] = f32(rotation[u*4+v] + f32(s*axis[i])); rotation[v*4+u] = f32(rotation[v*4+u] - f32(s*axis[i])); }
  var out = matMultiply(rotation, a);
  for (var k = 0; k < 3; k++) out[12 + k] = f32((1 - weight) * a[12 + k] + weight * b[12 + k]);
  return out;
}
function derivedJoints(bones, extra) {
  [[26,16,8],[27,20,14],[24,5,4],[25,11,10]].forEach(function (t) {
    bones[t[0]] = matMultiply(bones[t[1]], swing(bones[t[1]], bones[t[2]]));
    bones[t[0]][12] = bones[t[2]][12]; bones[t[0]][13] = bones[t[2]][13]; bones[t[0]][14] = bones[t[2]][14]; bones[t[0]][15] = bones[t[2]][15];
  });
  [[30,8,26],[31,14,27],[4,4,24],[10,10,25]].forEach(function (t) { bones[t[0]] = matBlend(bones[t[1]], bones[t[2]], 0.5); });
  [[24,4,5],[25,10,11]].forEach(function (t) {
    bones[t[0]] = extra ? matBlend(bones[t[1]], bones[t[0]], 0.5) : bones[t[1]].slice();
    bones[t[0] + 4] = bones[t[0]].slice();
    bones[t[0]+4][12] = bones[t[2]][12]; bones[t[0]+4][13] = bones[t[2]][13]; bones[t[0]+4][14] = bones[t[2]][14]; bones[t[0]+4][15] = bones[t[2]][15];
  });
}
function solveLimb(t, p, s, index, b) {
  var d = t.limbs[index], lengths = s.lengths[index];
  var end = d[0], parent = d[1], proximal = d[2], middle = d[3], tip = d[4];
  var target = matTranslate(b[15], [p[d[5]], p[d[6]], p[d[7]]]);
  var height = s.terrain_disabled ? s.position[1] : s.limb_height[index];
  target[13] = f32(target[13] + height - s.position[1]);
  target[13] = f32(target[13] + s.position[1] - s.ground_height);
  if (d[20] & s.target_mask) for (var i = 0; i < 3; i++) target[12 + i] = f32(target[12 + i] + s.target_weight * s.target_offset[i]);
  var sa = sineCosine(p[d[11]]), sz = sineCosine(p[d[12]]);
  var pole = [f32(sa[1]*sz[0]), -sa[0], f32(sa[1]*sz[1])];
  var worldPole = [0,1,2].map(function (i) { return f32(pole[0]*b[15][i] + pole[1]*b[15][4+i] + pole[2]*b[15][8+i]); });
  var weight = d[22] ? s.upper_morph : s.lower_morph;
  function offset(i) { return t.offsets[i].map(function (v, k) { return f32(f32(1 - weight) * v + weight * t.alternate_offsets[i][k]); }); }
  var anchor = b[parent];
  if (weight > 0) {
    anchor = b[2];
    if (d[22]) { anchor = matJoint(anchor, offset(23), p.slice(44, 47)); anchor = matTranslate(matJoint(anchor, offset(0), p.slice(6, 9)), offset(20)); }
  }
  anchor = matTranslate(anchor, weight > 0 ? offset(proximal) : t.offsets[proximal]);
  var direction = [0,1,2].map(function (i) { return f32(target[12 + i] - anchor[12 + i]); });
  var distanceSquared = f32(vdot(direction, direction));
  var nd = vnormalize(direction), forward = nd[0], distance = nd[1];
  var projection = vdot(worldPole, forward);
  var nu = vnormalize(worldPole.map(function (v, i) { return f32(v - projection * forward[i]); })), up = nu[0], upLength = nu[1];
  if (!distance || !upLength) err("Singular limb target or pole");
  var basis = identity();
  var cx = vcross(up, forward);
  basis[0] = cx[0]; basis[1] = cx[1]; basis[2] = cx[2];
  basis[4] = up[0]; basis[5] = up[1]; basis[6] = up[2];
  basis[8] = forward[0]; basis[9] = forward[1]; basis[10] = forward[2];
  var bt = matTranslate(b[parent], t.offsets[proximal]);
  basis[12] = bt[12]; basis[13] = bt[13]; basis[14] = bt[14];
  var lens = ["proximal", "distal", "squared_difference"].map(function (k) {
    return f32(f32(1 - weight) * lengths[k] + weight * lengths["alternate_" + k]);
  });
  var first = lens[0], second = lens[1], difference = lens[2];
  if (first <= 0 || second <= 0) err("Nonpositive limb length");
  var alpha = HALF_PI, beta = HALF_PI;
  if (distance > f32(0.001)) {
    alpha = f32(Math.acos(clampN(f32((distanceSquared + difference) / (2 * distance * first)))));
    beta = f32(Math.acos(clampN(f32((distanceSquared - difference) / (2 * distance * second)))));
  }
  if (s.minimum_bend) { alpha = Math.max(f32(0.1), alpha); beta = Math.max(f32(0.1), beta); }
  if (!d[21]) { alpha = -alpha; beta = -beta; }
  basis = matRotate(basis, 1, alpha);
  var quarters = d.slice(14, 20).map(function (v) { return v < 128 ? v : v - 256; });
  b[proximal] = matEuler(basis, quarters.slice(0, 3).map(function (v) { return f32(v * HALF_PI); }));
  basis = matRotate(matTranslate(basis, [0, 0, lengths.proximal]), 1, f32(-beta - alpha));
  b[middle] = matEuler(basis, quarters.slice(3).map(function (v) { return f32(v * HALF_PI); }));
  basis = matTranslate(basis, [0, 0, lengths.distal]);
  for (var q = 0; q < 12; q++) basis[q] = b[15][q];
  b[end] = matEuler(basis, [p[d[8]], p[d[9]], p[d[10]]]);
  if (tip !== 255) b[tip] = matRotate(matTranslate(b[end], t.offsets[tip]), 0, p[d[13]]);
}
function correctTerrain(t, s, b) {
  var height = f32(s.neck_height - s.hip_height), clearance = f32(b[2][13] - s.hip_height);
  if (s.terrain_disabled || !height || clearance >= 0.5 || clearance <= f32(-0.1)) return;
  var neck = matTranslate(b[0], t.offsets[19]);
  var nh = vnormalize([f32(neck[12] - b[2][12]), 0, f32(neck[14] - b[2][14])]), horizontal = nh[0], distance = nh[1];
  if (distance < f32(0.1)) return;
  var weight = f32(1 - f32(2 * clearance));
  if (distance < f32(0.2)) weight = f32(weight * f32(f32(distance - f32(0.1)) * 10));
  var slope = vnormalize([horizontal[0], f32(height * clampN(weight, 0, 1)), horizontal[2]])[0];
  var correction = matTranslate(swing(horizontal, slope), b[2].slice(12, 15).map(function (v) { return -v; }));
  for (var i = 0; i < 3; i++) correction[12 + i] = f32(correction[12 + i] + b[2][12 + i]);
  [2, 23, 0].forEach(function (i) { b[i] = matMultiply(b[i], correction); });
}
function rotationAngles(m) {
  var horizontal = f32(Math.sqrt(f32(m[6]*m[6] + m[10]*m[10])));
  if (horizontal > 1e-8) return [[m[6], m[10]], [-m[2], horizontal], [m[1], m[0]]].map(function (pr) { return f32(Math.atan2(pr[0], pr[1])); });
  return [f32(Math.atan2(m[2] > 0 ? -m[4] : m[4], m[5])), m[2] > 0 ? -HALF_PI : HALF_PI, 0];
}
function lookAngles(t, s, body, p) {
  var neck = p.slice(47, 50), head = p.slice(9, 12);
  if (s.look_weight <= 0 || !s.look_target.every(isFinite)) return [neck, head];
  var delta = [0,1,2].map(function (i) { return f32(s.look_target[i] - body[12 + i]); });
  var local = [0,1,2].map(function (i) { return f32(vdot(delta, body.slice(i * 4, i * 4 + 3)) - t.offsets[19][i] - t.offsets[1][i]); });
  var x = f32(local[0] * 0.5), y = f32(local[1] * 0.5), z = f32(f32(Math.max(local[2], f32(0.05)) + 1) * 0.5);
  var pitch = clampN(f32(Math.atan2(-y, f32(Math.sqrt(f32(x*x + z*z))))), f32(-1.0471976), f32(0.17453294));
  var yaw = clampN(f32(Math.atan2(x, z)), f32(-1.0471976), f32(1.0471976));
  return [[neck, 0.3], [head, 0.7]].map(function (pr) {
    var angles = pr[0], w = pr[1];
    return rotationAngles(matBlend(matEuler(identity(), angles),
      matEuler(identity(), [f32(pitch * f32(w)), f32(yaw * f32(w)), 0]), s.look_weight));
  });
}
function torsoChain(root, offsets, pose) {
  var hips = matJoint(root, [0, pose[1], 0], pose.slice(3, 6));
  var spine = matJoint(hips, offsets[23], pose.slice(44, 47));
  return [hips, spine, matJoint(spine, offsets[0], pose.slice(6, 9))];
}
function solveSkeleton(tables, channels, targets) {
  var t = tables, s = targets;
  if (channels.length !== 60 || !channels.every(function (v) { return isFinite(v) && Math.abs(v) <= 1e6; })) err("Expected sixty bounded finite channels");
  var p = channels.map(f32);
  function rounded(v) {
    if (Array.isArray(v)) return v.map(rounded);
    if (v && typeof v === "object") { var o = {}; Object.keys(v).forEach(function (k) { o[k] = rounded(v[k]); }); return o; }
    return typeof v === "number" ? f32(v) : v;
  }
  var flags = { target_mask: 1, minimum_bend: 1, terrain_disabled: 1, derived_blend: 1 };
  var s2 = {};
  Object.keys(s).forEach(function (k) { s2[k] = flags[k] ? s[k] : rounded(s[k]); });
  s = s2;
  t = { offsets: rounded(t.offsets), alternate_offsets: rounded(t.alternate_offsets), limbs: t.limbs };
  var b = [];
  for (var i = 0; i < 32; i++) b.push(identity());
  b[15] = matRotate(matTranslate(identity(), s.position), 1, s.heading);
  var torso = torsoChain(b[15], t.offsets, p);
  b[2] = torso[0]; b[23] = torso[1]; b[0] = torso[2];
  correctTerrain(t, s, b);
  [[20, 50], [16, 52]].forEach(function (pr) {
    b[pr[0]] = matRotate(matRotate(matTranslate(b[0], t.offsets[pr[0]]), 1, p[pr[1] + 1]), 2, p[pr[1]]);
  });
  var lh = lookAngles(t, s, b[0], p);
  b[19] = matJoint(b[0], t.offsets[19], lh[0]);
  b[1] = matJoint(b[19], t.offsets[1], lh[1]);
  [[21, 0], [17, 2]].forEach(function (pr) {
    b[pr[0]] = matRotate(matRotate(matTranslate(b[1], t.offsets[pr[0]]), 1, s.eyes[pr[1] + 1]), 0, s.eyes[pr[1]]);
  });
  for (var li = 0; li < 4; li++) solveLimb(t, p, s, li, b);
  derivedJoints(b, s.derived_blend);
  return b;
}

/* ================= model_format.py ================= */
function munpack(data, offset, fmt) {
  var types = expandFmt(fmt, "IHBf"), d = DV(data), out = [], pos = offset;
  var needBytes = 0;
  types.forEach(function (t) { needBytes += t === "H" ? 2 : (t === "B" ? 1 : 4); });
  if (!(offset >= 0) || offset + needBytes > data.length)
    err("Record outside input (" + fmt + " @ " + offset + ", need " + needBytes + ", length " + data.length + ")");
  types.forEach(function (t) {
    if (t === "I") { out.push(u32(d, pos)); pos += 4; }
    else if (t === "H") { out.push(u16(d, pos)); pos += 2; }
    else if (t === "B") { out.push(d.getUint8(pos)); pos += 1; }
    else { out.push(f32r(d, pos)); pos += 4; }
  });
  return out;
}
function DiffuseMaterial(rgba) { this.rgba = rgba; }
function ReflectionTexture(texture) { this.texture = texture; }
function UvOverlay(base, overlay) { this.base = base; this.overlay = overlay; }

function readMesh(data, index, ultimate) {
  var d = DV(data);
  if (!bytesEq(d, 20, "MDL\0")) err("Missing model user record");
  var hc = munpack(data, 24, "II"), count = hc[0], textures = hc[1];
  if (!(0 <= index && index < count)) err("Object ordinal outside model");
  var offset = munpack(data, 40 + index * 4, "I")[0];
  if (!bytesEq(DV(data), offset, "OBJ\0")) err("Missing object record");
  var wb = munpack(data, offset + 4, "II"), weights = wb[0], blocks = wb[1];
  if (weights > 3 || blocks !== 4) err("Unsupported vertex layout");
  var positions = [], normals = [], uvs = [], influences = [], subsets = [], streams = {}, layouts = [];
  var cursor = offset + 32 + blocks * 32;
  while (true) {
    if (cursor + 8 > data.length) err("Object record truncated");
    var tag = munpack(data, cursor, "I")[0];
    if (tag === 0) break;
    var size = munpack(data, cursor + 4, "I")[0];
    if (size < 16 || cursor + size > data.length) err("Invalid subset span");
    var stages = munpack(data, cursor + 100, "I")[0];
    var kind = tag & 7, material;
    if (ultimate && size === 128 && stages === 0 && kind === 0) {
      var rgba = munpack(data, cursor + 32, "4f");
      if (rgba[3] !== 1 || !rgba.every(function (ch) { return 0 <= ch && ch <= 1; })) err("Unsupported untextured diffuse color");
      material = new DiffuseMaterial(rgba);
    } else if (ultimate && size === 192 && stages === 4 && kind === 0) {
      var stagesArr = [0,1,2,3].map(function (i) { return munpack(data, cursor + 112 + 16 * i, "4I"); });
      var first = stagesArr[0], repeated = stagesArr[1], overlay = stagesArr[2], last = stagesArr[3];
      if (!(first[0] < textures && overlay[0] < textures && first.slice(1).join() === "0,3,1024"
        && repeated.join() === [first[0], 0, 4, 0x400].join() && overlay.slice(1).join() === "0,4,1024"
        && last.join() === [0x888, 0, 5, 0].join() && munpack(data, cursor + 32, "4f").join() === "1,1,1,1"))
        err("Unsupported four-stage UV overlay");
      material = new UvOverlay(first[0], overlay[0]);
    } else {
      if (kind === 2) {
        if (!ultimate || !(size === 144 && stages === 1) || munpack(data, cursor + 116, "3I").join() !== "0,0,1024")
          err("Unsupported direct-draw material");
      } else if ([0,1,3,4,5].indexOf(kind) < 0) err("Unsupported material command");
      if (!((size === 144 && stages === 1) || (size === 176 && stages === 3))) err("Unsupported material command");
      var texture = munpack(data, cursor + 112, "I")[0];
      if (texture >= textures) err("Invalid base color texture");
      material = texture;
      if (stages === 3) {
        var reflection = munpack(data, cursor + 128, "I")[0], special = munpack(data, cursor + 144, "I")[0];
        if (reflection >= textures || special !== 0x888) err("Unsupported layered material");
        material = [texture, reflection];
      }
    }
    var tail = munpack(data, cursor + size - 16, "4I");
    var declaration = tail[0], start = tail[1], triangles = tail[2], topology = tail[3];
    if ([32, 0x20028].indexOf(declaration) < 0 || [0, 2].indexOf(topology) < 0) err("Unsupported subset vertex declaration or topology");
    if (!(declaration in streams)) {
      var stream = declaration === 32 ? 0 : 1;
      var sh = munpack(data, offset + 32 + 32 * stream, "4I");
      var vertices = sh[0], vertexData = sh[1], indices = sh[2], indexData = sh[3];
      var stride = (declaration & 0xffff) + 4 * weights;
      if (!vertices || vertexData + vertices * stride > data.length) err("Invalid vertex span");
      var allIndices = munpack(data, indexData, indices + "H");
      if (allIndices.some(function (i) { return i >= vertices; })) err("Vertex index outside buffer");
      layouts.push([positions.length, vertexData, stride, vertices]);
      streams[declaration] = [positions.length, allIndices];
      for (var vi = 0; vi < vertices; vi++) {
        var values = munpack(data, vertexData + vi * stride, (8 + weights) + "f");
        if (!values.every(isFinite)) err("Nonfinite vertex");
        var w = values.slice(3, 3 + weights), remainder = 1 - w.reduce(function (a, b) { return a + b; }, 0);
        var all = w.concat([remainder]);
        if (Math.min.apply(null, all) < -0.0055 || Math.max.apply(null, all) > 1.0055) err("Invalid skin weights");
        var row;
        if (Math.min.apply(null, all) < 0) {
          var positive = all.map(function (v) { return Math.max(0, v); });
          var sum = positive.reduce(function (a, b) { return a + b; }, 0);
          row = positive.map(function (v) { return v / sum; });
        } else row = all;
        positions.push(values.slice(0, 3));
        normals.push(values.slice(3 + weights, 6 + weights));
        uvs.push(values.slice(values.length - 2));
        var inf = row.slice();
        while (inf.length < 4) inf.push(0);
        influences.push(inf.slice(0, 4));
      }
    }
    var st = streams[declaration], baseVertex = st[0], allIdx = st[1];
    if (start + triangles + 2 > allIdx.length) err("Invalid subset index span");
    var strip = allIdx.slice(start, start + triangles + 2), faces = [];
    for (var si = 0; si < strip.length - 2; si++) {
      var a = strip[si], b = strip[si + 1], c = strip[si + 2];
      if (si & 1) { var tmp = a; a = b; b = tmp; }
      if (new Set([a, b, c]).size === 3) faces.push(baseVertex + a, baseVertex + b, baseVertex + c);
    }
    if (faces.length) subsets.push([material, faces]);
    cursor += size;
  }
  if (!subsets.length) err("Object has no triangles");
  var missing = [];
  normals.forEach(function (v, i) { if (Math.hypot(v[0], v[1], v[2]) < 1e-8) missing.push(i); });
  if (missing.length) {
    var needed = {}, sums = {};
    missing.forEach(function (i) { var k = positions[i].join(","); needed[k] = true; sums[k] = [0, 0, 0]; });
    subsets.forEach(function (sub) {
      var indices = sub[1];
      for (var k = 0; k < indices.length; k += 3) {
        var tri = [indices[k], indices[k + 1], indices[k + 2]];
        var targets = {};
        tri.forEach(function (ix) { var key = positions[ix].join(","); if (needed[key]) targets[key] = true; });
        var keys = Object.keys(targets);
        if (!keys.length) continue;
        var pa = positions[tri[0]], pb = positions[tri[1]], pc = positions[tri[2]];
        var u = pb.map(function (v, j) { return v - pa[j]; }), v = pc.map(function (vv, j) { return vv - pa[j]; });
        var area = [0,1,2].map(function (j) { return u[(j+1)%3]*v[(j+2)%3] - u[(j+2)%3]*v[(j+1)%3]; });
        keys.forEach(function (key) { for (var j = 0; j < 3; j++) sums[key][j] += area[j]; });
      }
    });
    var valid = [];
    normals.forEach(function (nv, i) { if (Math.hypot(nv[0], nv[1], nv[2]) > 1e-8) valid.push(i); });
    missing.forEach(function (i) {
      var nearest = valid[0], best = Infinity;
      valid.forEach(function (j) {
        var dd = Math.hypot(positions[i][0]-positions[j][0], positions[i][1]-positions[j][1], positions[i][2]-positions[j][2]);
        if (dd < best) { best = dd; nearest = j; }
      });
      var normal = sums[positions[i].join(",")], length = Math.hypot(normal[0], normal[1], normal[2]);
      if (length < 1e-12) normals[i] = normals[nearest];
      else {
        var dot = normal[0]*normals[nearest][0] + normal[1]*normals[nearest][1] + normal[2]*normals[nearest][2];
        var sign = dot < 0 ? -1 : 1;
        normals[i] = normal.map(function (x) { return sign * x / length; });
      }
    });
  }
  return { positions: positions, normals: normals, uvs: uvs, weights: influences, subsets: subsets, streams: layouts };
}
function companionHeader(data) {
  var header = munpack(data, 0, "5I"), salt = Math.floor(Math.floor(header[0] / 43) * 2537 / 67);
  for (var i = 1; i < 5; i++) { header[i] = (header[i] - salt) >>> 0; salt = Math.floor(salt * 59 / 67); }
  return header;
}
function companionDraws(data, variant) {
  variant = variant || 0;
  var header = companionHeader(data), base = header[1];
  if (!(20 <= base && base < data.length)) err("Invalid companion section");
  var cursor = base, scripts = [];
  while (true) {
    var kr = munpack(data, cursor, "II");
    if (!kr[0]) break;
    if (kr[0] === 1) {
      var sub = base + kr[1];
      while (true) {
        var ps = munpack(data, sub, "II");
        if (!ps[0]) break;
        scripts.push(base + ps[1]);
        sub += 8;
      }
    }
    cursor += 8;
  }
  if (!scripts.length) err("Missing primary draw scripts");
  var draws = [], ignored = {}, sizes = {1:2, 2:2, 3:6, 4:6, 5:2, 6:2, 7:6, 8:0, 9:0, 10:1, 11:0, 12:2, 13:2};
  scripts.forEach(function (startCursor) {
    var cur = startCursor, enabled = true;
    while (true) {
      var op = data[cur]; cur += 1;
      if (!op) break;
      if (!(op in sizes)) err("Unknown draw opcode " + op);
      var args = [];
      for (var i = 0; i < sizes[op]; i++) args.push(data[cur + i]);
      cur += sizes[op];
      if (op === 10) enabled = args[0] === variant;
      else if (op === 11) enabled = true;
      else if (enabled && [1,2,3,4].indexOf(op) >= 0) {
        var selector = args[0], obj = args[1], flags = 0;
        if (op === 3 || op === 4) { args.slice(2).forEach(function (byte, i) { flags += byte * Math.pow(256, i); }); }
        if (op === 2 || op === 4) draws.push({ object: obj, palette: selector, flags: flags | 1 });
        else {
          var bone = selector < 128 ? selector : selector - 104;
          draws.push({ object: obj, bone: bone, flags: flags });
        }
      } else if (enabled && [8, 9].indexOf(op) < 0) ignored[op] = true;
    }
  });
  return [draws, Object.keys(ignored).map(Number).sort(function (a, b) { return a - b; })];
}
function paletteOperations(record, usedCount) {
  if (record.length !== 16 || !(1 <= record[0] && record[0] <= 4)) err("Invalid palette recipe");
  var count = usedCount === undefined || usedCount === null ? record[0] : usedCount;
  if (!(1 <= count && count <= record[0])) err("Invalid consumed palette count");
  var cursor = 1, result = [];
  for (var n = 0; n < count; n++) {
    var bone = null, offsets = [];
    while (cursor < record.length && record[cursor] !== 255) {
      var op = record[cursor]; cursor += 1;
      if (op < 64) { bone = op; offsets = []; }
      else if (op < 128) offsets.push([op & 63, -1]);
      else offsets.push([op & 63, 1]);
    }
    if (bone === null || cursor === record.length) err("Unterminated palette or offset before bone selection");
    cursor += 1;
    result.push([bone, offsets]);
  }
  return result;
}
function paletteMatrices(operations, offsets, worlds) {
  return operations.map(function (op) {
    var bone = op[0], translations = op[1];
    if (!(0 <= bone && bone < worlds.length)) err("Palette bone outside matrix bank");
    var matrix = worlds[bone].slice();
    if (matrix.length !== 16 || !matrix.every(isFinite)) err("Invalid world matrix");
    translations.forEach(function (tr) {
      var index = tr[0], sign = tr[1];
      if (!(0 <= index && index < offsets.length)) err("Palette offset outside rig");
      var xyz = offsets[index];
      for (var column = 0; column < 4; column++)
        matrix[12 + column] += sign * (xyz[0]*matrix[column] + xyz[1]*matrix[4+column] + xyz[2]*matrix[8+column]);
    });
    return matrix;
  });
}

/* ================= texture_rip.py ================= */
var TEX_LINEAR = { 0x10: 2, 0x11: 5, 0x12: 6, 0x13: 0, 0x1c: 3, 0x1d: 4, 0x1e: 7, 0x1f: 0x19, 0x20: 0x1a };
var TEX_BPP = { 0: 1, 2: 2, 3: 2, 4: 2, 5: 2, 6: 4, 7: 4, 11: 1, 0x19: 1, 0x1a: 2, 0x3c: 4 };
var TEX_BLOCK = { 0x0c: 8, 0x0e: 16, 0x0f: 16 };
function Texture(fmt, width, height, mips, pitch) {
  this.format = fmt; this.width = width; this.height = height; this.mips = mips; this.pitch = pitch || 0;
}
Texture.prototype.spans = function () {
  if (!(0 < this.width && this.width <= 4096 && 0 < this.height && this.height <= 4096)) err("Texture dimensions out of bounds");
  var maxBits = Math.floor(Math.log2(Math.max(this.width, this.height))) + 1;
  if (!(1 <= this.mips && this.mips <= maxBits)) err("Invalid mip count");
  var fmt = this.format in TEX_LINEAR ? TEX_LINEAR[this.format] : this.format;
  if (this.format in TEX_LINEAR) {
    if (this.mips !== 1 || this.pitch < this.width * TEX_BPP[fmt]) err("Invalid linear texture pitch or mip count");
    return [(this.height - 1) * this.pitch + this.width * TEX_BPP[fmt]];
  }
  if (this.pitch || (this.width & (this.width - 1)) || (this.height & (this.height - 1))) err("Invalid swizzled texture shape");
  if (!(fmt in TEX_BPP) && !(fmt in TEX_BLOCK)) err("Unsupported format " + fmt.toString(16));
  var result = [];
  for (var level = 0; level < this.mips; level++) {
    var w = Math.max(1, this.width >> level), h = Math.max(1, this.height >> level);
    result.push(fmt in TEX_BLOCK ? Math.floor((w + 3) / 4) * Math.floor((h + 3) / 4) * TEX_BLOCK[fmt] : w * h * TEX_BPP[fmt]);
  }
  return result;
};
function texDescribe(formatWord, sizeWord) {
  if ((formatWord & 4) || ((formatWord >> 4) & 15) !== 2 || (formatWord >>> 28)) err("Cube and volume textures are not supported");
  var fmt = (formatWord >> 8) & 255, mips = Math.max(1, (formatWord >> 16) & 15), texture;
  if (fmt in TEX_LINEAR) {
    texture = new Texture(fmt, (sizeWord & 4095) + 1, ((sizeWord >> 12) & 4095) + 1, mips, ((sizeWord >>> 24) + 1) * 64);
  } else {
    if (sizeWord) err("Nonlinear texture has a size field");
    texture = new Texture(fmt, 1 << ((formatWord >> 20) & 15), 1 << ((formatWord >> 24) & 15), mips);
  }
  texture.spans();
  return texture;
}
function texResources(data, relaxed) {
  if (data.length < 16) err("Truncated XPR");
  var d = DV(data), magicOk = bytesEq(d, 0, "XPR0");
  var total = u32(d, 4), header = u32(d, 8);
  if (!relaxed && (!magicOk || total !== data.length)) err("Invalid XPR0 magic or length");
  if (!(16 <= header && header <= data.length)) err("Invalid XPR header span");
  var result = [], position = 12;
  while (position + 4 <= header) {
    var common = u32(d, position);
    if (common === 0xffffffff) return [header, result];
    if (common & 0x80000000) {
      if (position + 8 > header) err("Truncated XPR user record");
      position += 8 + u32(d, position + 4);
      continue;
    }
    var kind = (common >> 16) & 7;
    var size = { 0: 12, 1: 12, 2: 20, 3: 12, 4: 20, 5: 24, 6: 24 }[kind];
    if (size === undefined || position + size > header) err("Invalid XPR resource record");
    var words = munpack(data, position, (size / 4) + "I");
    if (header + words[1] > data.length) err("XPR resource data outside file");
    result.push([position, words]);
    position += size;
  }
  err("Missing XPR resource terminator");
}
function texturePayloads(data, relaxed) {
  var hr = texResources(data, relaxed), header = hr[0], records = hr[1];
  var offsets = Array.from(new Set(records.map(function (r) { return r[1][1]; }).concat([data.length - header]))).sort(function (a, b) { return a - b; });
  var ends = {};
  offsets.forEach(function (o, i) { ends[o] = offsets[i + 1]; });
  var out = [];
  records.forEach(function (rec, index) {
    var position = rec[0], words = rec[1];
    if (((words[0] >> 16) & 7) !== 4) return;
    try {
      var texture = texDescribe(words[3], words[4]);
      var start = words[1], span = texture.spans().reduce(function (a, b) { return a + b; }, 0);
      if (span > (ends[start] !== undefined ? ends[start] : start) - start) err("Texture mip span overlaps another resource or EOF");
      var palette = new Uint8Array(0);
      if (texture.format === 11) {
        if (index + 1 >= records.length) err("No following palette; explicit binding needed");
        var pal = records[index + 1][1];
        if (((pal[0] >> 16) & 7) !== 3 || (pal[0] >>> 30)) err("No adjacent 256-entry palette; explicit binding needed");
        if (1024 > (ends[pal[1]] !== undefined ? ends[pal[1]] : pal[1]) - pal[1]) err("Palette span overlaps another resource or EOF");
        palette = data.subarray(header + pal[1], header + pal[1] + 1024);
      }
      out.push([position, texture, data.subarray(header + start, header + start + span), palette, null]);
    } catch (e) {
      out.push([position, null, new Uint8Array(0), new Uint8Array(0), e.message]);
    }
  });
  return out;
}
function deswizzle(data, width, height, bpp) {
  if (width <= 0 || height <= 0 || (width & (width - 1)) || (height & (height - 1)) || [1, 2, 4].indexOf(bpp) < 0 || data.length !== width * height * bpp)
    err("Invalid Morton surface");
  var xslots = [], yslots = [], axis = 1, slot = 1;
  while (axis < Math.max(width, height)) {
    if (axis < width) { xslots.push(slot); slot <<= 1; }
    if (axis < height) { yslots.push(slot); slot <<= 1; }
    axis <<= 1;
  }
  function spread(v, slots) { var s = 0; slots.forEach(function (sl, bit) { if (v & (1 << bit)) s += sl; }); return s; }
  var xs = [], ys = [], x, y;
  for (x = 0; x < width; x++) xs.push(spread(x, xslots));
  for (y = 0; y < height; y++) ys.push(spread(y, yslots));
  var result = new Uint8Array(data.length);
  for (y = 0; y < height; y++) for (x = 0; x < width; x++) {
    var src = (ys[y] | xs[x]) * bpp, dst = (y * width + x) * bpp;
    for (var k = 0; k < bpp; k++) result[dst + k] = data[src + k];
  }
  return result;
}
function rgb565(word) {
  var r = word >> 11, g = (word >> 5) & 63, b = word & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}
function decodeDxt(data, width, height, fmt) {
  var block = TEX_BLOCK[fmt];
  if (width <= 0 || height <= 0 || data.length !== Math.floor((width + 3) / 4) * Math.floor((height + 3) / 4) * block) err("Invalid DXT payload");
  var result = new Uint8Array(width * height * 4), offset = 0;
  for (var by = 0; by < height; by += 4) for (var bx = 0; bx < width; bx += 4) {
    var chunk = data.subarray(offset, offset + block); offset += block;
    var cd = DV(chunk), cOff = fmt === 12 ? 0 : 8;
    var c0 = u16(cd, cOff), c1 = u16(cd, cOff + 2), selectors = u32(cd, cOff + 4);
    var a = rgb565(c0), b = rgb565(c1);
    var colors = [a.concat([255]), b.concat([255])], i;
    if (c0 > c1 || fmt !== 12) {
      colors.push([0,1,2].map(function (k) { return Math.floor((2 * a[k] + b[k]) / 3); }).concat([255]));
      colors.push([0,1,2].map(function (k) { return Math.floor((a[k] + 2 * b[k]) / 3); }).concat([255]));
    } else {
      colors.push([0,1,2].map(function (k) { return Math.floor((a[k] + b[k]) / 2); }).concat([255]));
      colors.push([0, 0, 0, 0]);
    }
    var alpha = null;
    if (fmt === 14) {
      var bits14 = 0n;
      for (i = 7; i >= 0; i--) bits14 = (bits14 << 8n) | BigInt(chunk[i]);
      alpha = [];
      for (i = 0; i < 16; i++) alpha.push(Number((bits14 >> BigInt(i * 4)) & 15n) * 17);
    } else if (fmt === 15) {
      var a0 = chunk[0], a1 = chunk[1], table = [a0, a1], j;
      if (a0 > a1) { for (j = 1; j < 7; j++) table.push(Math.floor(((7 - j) * a0 + j * a1) / 7)); }
      else { for (j = 1; j < 5; j++) table.push(Math.floor(((5 - j) * a0 + j * a1) / 5)); table.push(0, 255); }
      var bits15 = 0n;
      for (i = 5; i >= 0; i--) bits15 = (bits15 << 8n) | BigInt(chunk[2 + i]);
      alpha = [];
      for (i = 0; i < 16; i++) alpha.push(table[Number((bits15 >> BigInt(i * 3)) & 7n)]);
    }
    for (i = 0; i < 16; i++) {
      var px = bx + (i % 4), py = by + Math.floor(i / 4);
      if (px >= width || py >= height) continue;
      var pixel = colors[(selectors >> (i * 2)) & 3].slice();
      if (alpha !== null) pixel[3] = alpha[i];
      var dst = (py * width + px) * 4;
      for (var k = 0; k < 4; k++) result[dst + k] = pixel[k];
    }
  }
  return result;
}
function texDecode(texture, payload, palette) {
  palette = palette || new Uint8Array(0);
  var w = texture.width, h = texture.height, fmt = texture.format;
  var data = payload.subarray(0, texture.spans()[0]);
  if (fmt in TEX_BLOCK) return [texture, decodeDxt(data, w, h, fmt)];
  var base = fmt in TEX_LINEAR ? TEX_LINEAR[fmt] : fmt, bpp = TEX_BPP[base], raw;
  if (fmt in TEX_LINEAR) {
    raw = new Uint8Array(w * h * bpp);
    for (var y = 0; y < h; y++) raw.set(data.subarray(y * texture.pitch, y * texture.pitch + w * bpp), y * w * bpp);
    data = raw;
  } else data = deswizzle(data, w, h, bpp);
  var result = new Uint8Array(w * h * 4);
  for (var i = 0; i < w * h; i++) {
    var value = 0;
    for (var k = bpp - 1; k >= 0; k--) value = value * 256 + data[i * bpp + k];
    var pixel;
    if (base === 6 || base === 7) pixel = [(value >> 16) & 255, (value >> 8) & 255, value & 255, base === 6 ? (value >>> 24) : 255];
    else if (base === 0x3c) pixel = [(value >>> 24), (value >> 16) & 255, (value >> 8) & 255, value & 255];
    else if (base === 11) { var pb = value * 4; pixel = [palette[pb + 2], palette[pb + 1], palette[pb], palette[pb + 3]]; }
    else if (base === 5) { var c5 = rgb565(value); pixel = [c5[0], c5[1], c5[2], 255]; }
    else if (base === 2 || base === 3) {
      var comps = [(value >> 10) & 31, (value >> 5) & 31, value & 31].map(function (c) { return (c << 3) | (c >> 2); });
      pixel = [comps[0], comps[1], comps[2], (base === 3 || (value & 32768)) ? 255 : 0];
    }
    else if (base === 4) pixel = [((value >> 8) & 15) * 17, ((value >> 4) & 15) * 17, (value & 15) * 17, (value >> 12) * 17];
    else if (base === 0x19) pixel = [255, 255, 255, value & 255];
    else { var g = value & 255; pixel = [g, g, g, base === 0x1a ? ((value >> 8) & 255) : 255]; }
    result.set(pixel, i * 4);
  }
  return [texture, result];
}
var CRC_TABLE = (function () {
  var t = [];
  for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t.push(c >>> 0); }
  return t;
})();
function crc32(bytes) { var c = 0xffffffff; for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function adler32(bytes) { var a = 1, b = 0; for (var i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }
function zlibStore(data) {
  var blocks = Math.max(1, Math.ceil(data.length / 65535)), out = new Uint8Array(2 + data.length + blocks * 5 + 4), o = 0, pos = 0;
  out[o++] = 0x78; out[o++] = 0x01;
  do {
    var n = Math.min(65535, data.length - pos), last = pos + n >= data.length ? 1 : 0;
    out[o++] = last; out[o++] = n & 255; out[o++] = (n >> 8) & 255; out[o++] = (~n) & 255; out[o++] = ((~n) >> 8) & 255;
    out.set(data.subarray(pos, pos + n), o); o += n; pos += n;
  } while (pos < data.length);
  var ad = adler32(data);
  out[o++] = (ad >>> 24) & 255; out[o++] = (ad >>> 16) & 255; out[o++] = (ad >>> 8) & 255; out[o++] = ad & 255;
  return out.subarray(0, o);
}
function zlibCompress(data) {
  if (typeof CompressionStream !== "undefined") {
    var stream = new CompressionStream("deflate");
    var writer = stream.writable.getWriter(); writer.write(data); writer.close();
    return new Response(stream.readable).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }
  return Promise.resolve(zlibStore(data));
}
function be32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
function pngChunk(kind, data) {
  var head = new Uint8Array(4 + 4 + data.length + 4), kd = new Uint8Array(data.length + 4);
  head.set(be32(data.length), 0);
  for (var i = 0; i < 4; i++) { head[4 + i] = kind.charCodeAt(i); kd[i] = kind.charCodeAt(i); }
  kd.set(data, 4); head.set(data, 8); head.set(be32(crc32(kd)), 8 + data.length);
  return head;
}
function pngEncode(width, height, rgba) {
  if (rgba.length !== width * height * 4 || width <= 0 || height <= 0) err("Invalid RGBA surface");
  var rows = new Uint8Array((width * 4 + 1) * height);
  for (var y = 0; y < height; y++) { rows[y * (width * 4 + 1)] = 0; rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1); }
  var ihdr = new Uint8Array(13), id = DV(ihdr);
  id.setUint32(0, width); id.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 6;
  return zlibCompress(rows).then(function (z) {
    var sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    var parts = [sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", z), pngChunk("IEND", new Uint8Array(0))];
    var total = parts.reduce(function (s, p) { return s + p.length; }, 0), out = new Uint8Array(total), o = 0;
    parts.forEach(function (p) { out.set(p, o); o += p.length; });
    return out;
  });
}

/* ================= joints.py ================= */
var JEND = 0xffffffff;
function jxyz(m, v, point) {
  return [0,1,2].map(function (k) { return v[0]*m[k] + v[1]*m[4+k] + v[2]*m[8+k] + (point ? m[12+k] : 0); });
}
function junit(v) { var l = Math.hypot(v[0], v[1], v[2]); return l ? v.map(function (x) { return x / l; }) : v; }
function jorthogonal(v, axis) { var dot = v[0]*axis[0] + v[1]*axis[1] + v[2]*axis[2]; return v.map(function (x, i) { return x - dot * axis[i]; }); }
function inverseAffine(m) {
  var a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  var det = a*(e*i - f*h) - b*(d*i - f*g) + c*(d*h - e*g);
  var inv = [e*i - f*h, c*h - b*i, b*f - c*e, 0, f*g - d*i, a*i - c*g, c*d - a*f, 0, d*h - e*g, b*g - a*h, a*e - b*d, 0].map(function (v) { return v / det; }).concat([0, 0, 0, 1]);
  var t = jxyz(inv, m.slice(12, 15).map(function (x) { return -x; }));
  inv[12] = t[0]; inv[13] = t[1]; inv[14] = t[2];
  return inv;
}
function jointFrames(relative, data) {
  var axes = [], i;
  for (i = 0; i < 3; i++) {
    var a = data.slice(8 * i, 8 * i + 3), b = jxyz(relative, data.slice(8 * i + 4, 8 * i + 7));
    axes.push([a, b, junit(a.map(function (x, k) { return x + b[k]; }))]);
  }
  var origin = jxyz(relative, data.slice(32, 35), true);
  axes.push([data.slice(24, 27), jxyz(relative, data.slice(28, 31), true),
    origin.map(function (v, k) { return (v + data[36 + k]) * 0.5; })]);
  return axes;
}
function jointBlended(axes, step) {
  var t = step / 16, weights = [(1 - t) * (1 - 2 * t), t * (2 * t - 1), 4 * t * (1 - t)];
  var rows = axes.map(function (row) {
    return [0,1,2].map(function (c) {
      return row[0][c] * weights[0] + row[1][c] * weights[1] + row[2][c] * weights[2];
    });
  });
  var x = rows[0], y = rows[1], z = rows[2], o = rows[3];
  z = junit(z); y = junit(jorthogonal(y, z)); x = junit(jorthogonal(jorthogonal(x, z), y));
  return x.concat([0], y, [0], z, [0], o, [1]);
}
function bend(model, cat, world) {
  var buf = new Uint8Array(model), attachments = [];
  var cd = DV(cat);
  function word(p) { return u32(cd, p); }
  function vertices(obj) { var objPos = munpack(buf, 40 + obj * 4, "I")[0]; return munpack(buf, objPos + 36, "I")[0]; }
  var salt = Math.floor(Math.floor(word(0) / 43) * 2537 / 67), s;
  for (s = 0; s < 3; s++) salt = Math.floor(salt * 59 / 67);
  var base = (word(16) - salt) >>> 0;
  var bd = DV(buf);
  function bpackF(offset, values) {
    if (!(offset >= 0) || offset + values.length * 4 > buf.length) err("Joint write outside model (offset " + offset + ", length " + buf.length + ")");
    values.forEach(function (v, i) { bd.setFloat32(offset + i * 4, v, true); });
  }
  function bunpackF(offset, n) {
    if (!(offset >= 0) || offset + n * 4 > buf.length) err("Joint read outside model (offset " + offset + ", length " + buf.length + ")");
    var out = []; for (var i = 0; i < n; i++) out.push(bd.getFloat32(offset + i * 4, true)); return out;
  }
  var ep = base;
  while (true) {
    var entry = word(ep); ep += 4;
    if (entry === 0) break;
    if (entry === 1) continue;
    var p = base + entry;
    var ih = munpack(cat, p, "II"), interior = ih[0], frame = ih[1];
    var tail = munpack(cat, p + 8, "4B"), obj = tail[0], a = tail[1], b = tail[2], flags = tail[3];
    if ((a === 3 || a === 9) && (flags & 8)) continue;
    attachments.push({ object: obj, bone: a });
    var bKey = a + "," + b;
    var bMapped = bKey === "4,8" ? 30 : (bKey === "10,14" ? 31 : b);
    var relative = matMultiply(world[bMapped], inverseAffine(world[a]));
    [16, 32].forEach(function (flag, fi) {
      var link = (flags & flag) ? word(p + 12 + fi * 4) : 0;
      if (!link) return;
      var baseV = vertices(word(base + link));
      var sp = base + link + 4;
      while (true) {
        var source = word(sp); sp += 4;
        if (source === JEND) break;
        var src = baseV + (source & ~1), n = (source & 1) ? 3 : 6, values;
        if (flag === 16) values = bunpackF(src, n);
        else {
          values = jxyz(relative, bunpackF(src, 3), true);
          if (n === 6) values = values.concat(jxyz(relative, bunpackF(src + 24, 3)));
        }
        while (true) {
          var target = word(sp); sp += 4;
          if (target === JEND) break;
          bpackF(baseV + target, values);
        }
      }
    });
    var axes = jointFrames(relative, munpack(cat, base + frame, "40f"));
    var sourcePos = base + frame + 160;
    var ip = base + interior, targetBase = vertices(obj), matrix = relative;
    while (true) {
      var step = word(ip); ip += 4;
      if (step === 0) break;
      if (step < 16) matrix = jointBlended(axes, step);
      while (true) {
        var target = word(ip); ip += 4;
        if (target === JEND) break;
        var v = munpack(cat, sourcePos, "8f"); sourcePos += 32;
        var output = jxyz(matrix, v, true).concat(jxyz(matrix, v.slice(4)));
        while (target !== JEND) { bpackF(targetBase + target, output.slice(0, 6)); target = word(ip); ip += 4; }
      }
    }
  }
  return [buf, attachments];
}

/* ================= rig.py ================= */
function Rig(exe) {
  this.data = exe;
  var d = DV(exe), base = u32(d, 0x104), table = u32(d, 0x120) - base, count = u32(d, 0x11c);
  this.sections = [];
  for (var i = 0; i < count; i++) this.sections.push(munpack(exe, table + i * 56, "5I"));
}
Rig.prototype.word = function (pos) { return u32(DV(this.data), pos); };
Rig.prototype.pos = function (va) {
  for (var i = 0; i < this.sections.length; i++) {
    var s = this.sections[i], address = s[1], size = s[2], offset = s[3], diskSize = s[4];
    if (address <= va && va < address + Math.min(size, diskSize)) return offset + va - address;
  }
  err("XBEのアドレスが不正です。");
};
Rig.prototype.offsets = function (tableVa) {
  var p = this.pos(this.word(this.pos(tableVa))), out = [];
  for (var i = 0; i < 24; i++) out.push(munpack(this.data, p + i * 16, "3f"));
  return out;
};
Rig.prototype.prepare = function (character) {
  var primary = this.offsets(0x2d0c18 + 4 * character.cid);
  var alternate = this.offsets(0x2d0c98);
  var start = this.pos(0x2cfa70), limbs = [], li;
  for (li = 0; li < 4; li++) limbs.push(Array.from(this.data.subarray(start + 23 * li, start + 23 * li + 24)));
  var lengths = limbs.map(function (row) {
    var values = {};
    [["", primary], ["alternate_", alternate]].forEach(function (pr) {
      var offs = pr[1];
      var a = f32(Math.sqrt(offs[row[3]][0]**2 + offs[row[3]][1]**2 + offs[row[3]][2]**2));
      var b = f32(Math.sqrt(offs[row[0]][0]**2 + offs[row[0]][1]**2 + offs[row[0]][2]**2));
      values[pr[0] + "proximal"] = a; values[pr[0] + "distal"] = b;
      values[pr[0] + "squared_difference"] = f32(a * a - b * b);
    });
    return values;
  });
  var state = { lengths: lengths, position: [0, 0, 0], heading: 0, ground_height: 0, hip_height: 0,
    neck_height: 0, limb_height: [0, 0, 0, 0], terrain_disabled: 1, look_weight: 0, look_target: [0, 0, 0],
    eyes: [0, 0, 0, 0], upper_morph: 0, lower_morph: 0, derived_blend: 0, minimum_bend: 0,
    target_mask: 0, target_weight: 0, target_offset: [0, 0, 0] };
  return [{ offsets: primary, alternate_offsets: alternate, limbs: limbs }, state];
};
Rig.evaluate = function (prepared, clip, tick) {
  var tables = prepared[0], state = Object.assign({}, prepared[1]);
  var pose = clip.sample(tick);
  if (pose.slice(0, 56).some(function (v) { return v === null; })) err("全身モーションのチャンネルが不足しています。");
  pose = pose.map(function (v) { return v || 0; });
  state.eyes = pose.slice(56);
  return solveSkeleton(tables, pose, state);
};
Rig.prototype.evaluate = function (prepared, clip, tick) { return Rig.evaluate(prepared, clip, tick); };
Rig.prototype.solve = function (character, motion) {
  var prepared = this.prepare(character);
  return [prepared[0].offsets, Rig.evaluate(prepared, parseClip(motion, character.slot), character.tick)];
};

/* ================= wardrobe.py ================= */
function wardrobeSuits(exe, cid) {
  var rig = new Rig(exe);
  function pointer(address) { return rig.word(rig.pos(address)); }
  function title(item) {
    var names = pointer(0x3095f8 + 4 * item);
    var start = rig.pos(pointer(names + 8)), end = start;
    while (end < start + 128 && exe[end] !== 0) end++;
    var label = "";
    for (var i = start; i < end; i++) label += String.fromCharCode(exe[i]);
    return label.replace(/@\|/g, " ").split(/\s+/).filter(Boolean).join(" ");
  }
  var wearer = pointer(0x2f5f78 + cid * 4), result = {};
  for (var item = 1; item < 0x149; item++) {
    var address = pointer(0x3003e8 + item * 4);
    if (!address) continue;
    var entry = rig.pos(address);
    var mask = u16(DV(exe), entry + 16);
    if (!(exe[entry] === 2 && exe[entry + 1] === 0) || !(mask & wearer)) continue;
    var variants = pointer(0x315f88 + item * 4), found = false;
    for (var index = 0; index < 16; index++) {
      var vp = rig.pos(variants + index * 12), vd = DV(exe);
      var bits = u32(vd, vp), model = u16(vd, vp + 4), cat = u16(vd, vp + 6);
      if (bits & wearer) { result[item] = { title: title(item), model: model - 257, cat: cat - 257 }; found = true; break; }
    }
    if (!found) err("衣装 " + item + " の着用データがありません。");
  }
  return result;
}

/* ================= chest.py ================= */
function transformedAxis(point, axis, translation) {
  var xy = f32(f32(point[0] * axis[0]) + f32(point[1] * axis[1]));
  var zt = f32(f32(point[2] * axis[2]) + translation);
  return f32(xy + zt);
}
function chestSimulate(coefficients, torsos) {
  var stiffness = coefficients[0], damping = coefficients[1], inertia = coefficients[2], gravity = coefficients[3];
  var anchor = [0, f32(0.2), f32(0.3)];
  var previousPoint = anchor.slice(), previousDisplacement = 0, velocity = 0, position = 0, out = [];
  torsos.forEach(function (torso, tick) {
    var point = [0,1,2].map(function (i) { return transformedAxis(anchor, [torso[i], torso[4 + i], torso[8 + i]], torso[12 + i]); });
    var upY = f32(torso[5] + torso[13]);
    var rest = gravity * 0.5 * (1.0 + f32(torso[13] - upY));
    var displacement = 0;
    if (tick <= 2) { position = f32(rest); velocity = 0; displacement = 0; }
    else {
      var yAxis = torso.slice(4, 7);
      var offset = f32(-(yAxis[0]*torso[12] + yAxis[1]*torso[13] + yAxis[2]*torso[14]));
      displacement = f32(anchor[1] - transformedAxis(previousPoint, yAxis, offset));
      var acceleration = f32(displacement - previousDisplacement);
      var advance = damping * velocity - stiffness * (position - rest) - inertia * acceleration;
      velocity = f32(advance);
      position = f32(position + advance);
      if (Math.abs(position) > 1.0) {
        position = Math.sign(position);
        if (velocity * position > 0) velocity = 0;
      }
    }
    previousPoint = point; previousDisplacement = displacement;
    var magnitude = Math.abs(position);
    out.push(Math.sign(position) * (0.3 * Math.sqrt(magnitude) + 0.7 * magnitude) || 0);
  });
  return out;
}
function ChestTimeline(rig, prepared, clip) {
  var tables = prepared[0], state = prepared[1];
  var root = matRotate(matTranslate(identity(), state.position), 1, state.heading);
  var channels = [1, 3, 4, 5, 6, 7, 8, 44, 45, 46], torsos = [];
  for (var tick = 0; tick < clip.count; tick++) {
    var pose = new Array(60).fill(0);
    channels.forEach(function (channel) { pose[channel] = f32(Clip.sampleTrack(clip.tracks[channel], tick)); });
    torsos.push(torsoChain(root, tables.offsets, pose)[2]);
  }
  var coefficients = munpack(rig.data, rig.pos(0x33fb90), "4f");
  this.weights = chestSimulate(coefficients, torsos);
  this.count = clip.count;
}
ChestTimeline.prototype.at = function (tick) {
  if (!Number.isInteger(tick) || !(0 <= tick && tick < this.count)) err("Frame outside clip");
  return this.weights[tick];
};
function shapeBindings(model, cat, indicesToRead, chest) {
  var header = companionHeader(cat), base = header[1], section = header[3], end = header[4];
  var cursor = base, table = null;
  while (true) {
    var kr = munpack(cat, cursor, "II");
    if (kr[0] === 4) { table = base + kr[1]; break; }
    if (!kr[0]) err("Missing CAT shape bindings");
    cursor += 8;
  }
  var apv = cat.subarray(section, end);
  function word(pos) { return u32(DV(apv), pos); }
  if (!(20 <= section && section < end && end <= cat.length) || !bytesEq(DV(apv), 0, "apv\0")) err("Missing APV section");
  var result = {}, maxIndex = Math.max.apply(null, indicesToRead);
  for (var index = 0; index < Math.min(word(4), maxIndex + 1); index++) {
    var oid = cat[table + index];
    if (oid >= 0xf0) break;
    var record = word(8 + 4 * index);
    if (!record || indicesToRead.indexOf(index) < 0) continue;
    var rec = munpack(apv, record, "7I");
    var count = rec[0], descriptor = rec[1], vertices = rec[2], normals = rec[3], shapes = rec[4], indices = rec[5];
    var slot = (descriptor >> 16) & 15;
    var supported = chest ? count === 3 : count >= 2;
    if (!supported || normals || [0, 2].indexOf(slot) < 0 || oid >= munpack(model, 24, "I")[0]) err("Unsupported APV vertex binding");
    var obj = munpack(model, 40 + 4 * oid, "I")[0];
    var wb = munpack(model, obj + 4, "II"), weights = wb[0], blocks = wb[1];
    var ts = munpack(model, obj + 32 + 16 * slot, "II"), total = ts[0], start = ts[1];
    var stride = 32 + 4 * (weights + slot);
    if (weights > 3 || blocks !== 4 || start + total * stride > model.length) err("Invalid APV vertex stream");
    var nShapes = chest ? 3 : 2;
    var offsets = [];
    for (var si = 0; si < nShapes; si++) offsets.push(word(shapes + 8 * si));
    var target = result[oid] || (result[oid] = {});
    for (var i = 0; i < vertices; i++) {
      var address = word(indices + 4 * i);
      if (address % stride || address >= total * stride) err("Invalid APV vertex offset");
      var values = offsets.map(function (off) { return munpack(apv, off + 12 * i, "3f"); });
      if (index === 6) values = values.map(function (v) { return [-v[0], v[1], v[2]]; });
      target[start + address] = values;
    }
  }
  return result;
}
function chestBindings(model, cat, body) { return shapeBindings(model, cat, body ? [4, 5, 6] : [0, 1, 2, 3], true); }
function eyelidBindings(model, cat) { return shapeBindings(model, cat, [2], false); }
function vertexShapes(mesh, bound) {
  var out = [];
  mesh.streams.forEach(function (stream) {
    var first = stream[0], start = stream[1], stride = stream[2], count = stream[3];
    for (var i = 0; i < count; i++) {
      var shapes = bound[start + i * stride];
      if (shapes !== undefined) out.push([first + i, shapes]);
    }
  });
  return out;
}
function posedPositions(positions, shapes, weight) {
  if (!shapes || !shapes.length) return positions;
  var out = positions.slice(), magnitude = Math.abs(weight);
  shapes.forEach(function (pair) {
    var i = pair[0], values = pair[1];
    var target = values[weight >= 0 ? 1 : 2];
    out[i] = values[0].map(function (a, k) { return f32((1 - magnitude) * a + magnitude * target[k]); });
  });
  return out;
}

/* ================= blink.py ================= */
function eyeScripts(rig, ultimate) {
  var choices = rig.pos(ultimate ? 0x6546d8 : 0x33f09c);
  var directory = rig.word(rig.pos(ultimate ? 0x64cb74 : 0x33e75c));
  var stepScale = ultimate ? munpack(rig.data, rig.pos(0x3c3b30), "f")[0] : 1.0;
  var scripts = [];
  for (var ci = 0; ci < 3; ci++) {
    var choice = rig.data[choices + ci];
    var pair = rig.word(rig.pos(directory + 4 * choice));
    var cursor = rig.pos(rig.word(rig.pos(pair)));
    var previous = 0, weights = [], activeTicks = 0, done = false;
    for (var step = 0; step < 32 && !done; step++) {
      var rec = DV(rig.data), shape = i16(rec, cursor), duration = i16(rec, cursor + 2), strength = f32r(rec, cursor + 4);
      if (duration === 0) {
        if (weights.length && previous === 0) { done = true; break; }
        err("Incomplete idle eye script");
      }
      if (duration < 0 || [0, 1].indexOf(shape) < 0 || strength !== 1) err("Unsupported idle eye command");
      var fraction = 0, stp = f32(stepScale / (duration + 1));
      for (var k = 0; k < duration + 1; k++) {
        fraction = Math.min(1, f32(fraction + stp));
        weights.push(f32(previous * (1 - fraction) + shape * fraction));
      }
      previous = shape;
      activeTicks += duration + (ultimate && shape !== 0 ? 1 : 0);
      cursor += 8;
    }
    if (!done) err("Unterminated idle eye script");
    scripts.push({ weights: weights, activeTicks: activeTicks });
  }
  return scripts;
}

/* ================= secondary.py + doax_rigid.py ================= */
function vadd(a, b) { return a.map(function (x, i) { return x + b[i]; }); }
function vsub(a, b) { return a.map(function (x, i) { return x - b[i]; }); }
function vscale(a, k) { return a.map(function (x) { return x * k; }); }
function vlengthen(v, length) { var n = Math.hypot(v[0], v[1], v[2]); return n ? vscale(v, length / n) : v; }
function vclamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function mtransform(m, v, point) {
  if (point === undefined) point = true;
  var x = v[0], y = v[1], z = v[2];
  return [x*m[0] + y*m[4] + z*m[8] + (point ? m[12] : 0),
          x*m[1] + y*m[5] + z*m[9] + (point ? m[13] : 0),
          x*m[2] + y*m[6] + z*m[10] + (point ? m[14] : 0)];
}
function Strand(o) { Object.assign(this, o); }
Object.defineProperty(Strand.prototype, "draw_root", { get: function () { return this.anchored_draw ? [0, 0, 0] : this.root; } });
function range(n) { var out = []; for (var i = 0; i < n; i++) out.push(i); return out; }
function readStrands(model, cat, ordinals, selector, objectId, parent) {
  /* The strand directory lives in the section spanning header[2]..header[3]
     (secondary.read_strands in the Python original). header[3]..header[4] is
     the separate APV section used by shapeBindings; reading strand records
     from there chains garbage offsets and fails far downstream. */
  var header = companionHeader(cat), section = header[2], end = header[3];
  var data = cat.subarray(section, end);
  var obj = munpack(model, 40 + 4 * objectId, "I")[0];
  var weights = munpack(model, obj + 4, "I")[0];
  var vertices = munpack(model, obj + 32, "I")[0];
  var stride = 32 + 4 * weights, result = [];
  ordinals.forEach(function (ordinal) {
    var kp = munpack(data, ordinal * 8, "II"), kind = kp[0], p = kp[1];
    var head = munpack(data, p, "4B"), count = head[0], bone = head[1], mode = head[3];
    var refs = munpack(data, p + 72, "4I"), contacts = refs[0], resource = refs[1], coords = refs[2], copies = refs[3];
    var selected = munpack(data, resource, "2H");
    if (!(kind === 1 && bone === parent && selected[0] === selector && selected[1] === objectId && mode === 1))
      err("Unexpected CAT strand binding");
    var nodes = [], rigid = selector === 0xffd7;
    if (rigid && (coords || copies)) err("Unexpected rigid strand vertices");
    var nodeCount = rigid ? 0 : count + (selector === 0xfff8 ? 1 : 0);
    for (var ni = 0; ni < nodeCount; ni++) {
      var rows = {};
      while (true) {
        var point = munpack(data, coords, "3f"); coords += 16;
        if (point[0] === 999) break;
        while (true) {
          var dst = munpack(data, copies, "I")[0]; copies += 4;
          if (dst === 0xffffffff) break;
          var vertex = Math.floor((dst & ~1) / stride), remainder = (dst & ~1) % stride;
          if (remainder || vertex >= vertices) err("CAT strand destination outside vertex stream");
          rows[vertex] = point;
          if (!(dst & 1)) break;
        }
      }
      nodes.push(rows);
    }
    var shapes = [], cpos = contacts;
    while (data[cpos + 1] !== 255) {
      var rec = munpack(data, cpos, "4B"), args = munpack(data, cpos + 4, "6f");
      var joint = rec[0], typ = rec[1];
      if ([1, 3, 4, 7].indexOf(typ) < 0 || joint >= 32) err("Unsupported strand contact");
      shapes.push([joint, typ, args]);
      cpos += 28;
    }
    var params = munpack(data, p + 4, "15f");
    var fixed = selector === 0xfff8 ? nodes.shift() : {};
    var objects = rigid ? munpack(data, resource + 2, count + "H") : [];
    if (rigid) nodes = objects.map(function () { return {}; });
    result.push(new Strand({ bone: bone, length: params[0], gravity: params[1], follow: params[2], damping: params[3],
      root: params.slice(4, 7), bias: params.slice(8, 11), decay: params[12], rest_blend: params[13],
      nodes: nodes, contacts: shapes, fixed: fixed, anchored_draw: false, rigid_objects: objects }));
  });
  return result;
}
function helenaStrands(model, cat, ordinals) { return readStrands(model, cat, ordinals || [8, 9, 10], 0xfffe, 2, 1); }
function spicaStrands(model, cat) {
  var header = companionHeader(cat), section = header[2], count = 14;
  if (cat[section + 8 * count] !== 0xff) err("Unexpected Spica chain directory");
  return readStrands(model, cat, range(count), 0xfff9, 1, 0);
}
function projectPoint(p, kind, a) {
  if (kind === 7) {
    var bounded = p.map(function (v, i) { return vclamp(v, a[2 * i], a[2 * i + 1]); });
    return bounded.every(function (v, i) { return v === p[i]; }) ? p : bounded;
  }
  var center, radius;
  if (kind === 4) { center = a.slice(0, 3); radius = a[3]; }
  else if (kind === 3) {
    var major = Math.trunc(a[0]), sideUp = [[2, 1], [0, 2], [0, 1]][major];
    center = p.slice();
    center[major] = vclamp(p[major], a[4], a[5]);
    center[sideUp[0]] = a[1]; center[sideUp[1]] = a[2]; radius = a[3];
  } else {
    var inside = p.every(function (v, k) { return a[2 * k] < v && v < a[2 * k + 1]; });
    if (!inside) return p;
    radius = (a[5] - a[4]) * 0.5;
    center = [vclamp(p[0], a[0] + radius, a[1] - radius), vclamp(p[1], a[2] + radius, a[3] - radius), (a[4] + a[5]) * 0.5];
  }
  var delta = vsub(p, center), size = Math.hypot(delta[0], delta[1], delta[2]);
  if (0 < size && size < radius) return vadd(center, vscale(delta, radius / size));
  return p;
}
function collide(anchor, direction, length, contacts, worlds, inverses) {
  var end = vadd(anchor, direction);
  contacts.forEach(function (c) {
    var local = mtransform(inverses[c[0]], end), moved = projectPoint(local, c[1], c[2]);
    if (moved !== local) end = mtransform(worlds[c[0]], moved);
  });
  direction = vlengthen(vsub(end, anchor), length);
  if (anchor[1] + direction[1] < 0.003) {
    var y = vclamp(0.003 - anchor[1], -length, length);
    var xz = vlengthen([direction[0], 0, direction[2]], Math.sqrt(Math.max(0, length * length - y * y)));
    return [xz[0], y, xz[2]];
  }
  return direction;
}
function Chain(strand) { this.strand = strand; this.previous = []; }
Chain.prototype.step = function (worlds, inverses) {
  var s = this.strand, matrix = worlds[s.bone];
  var anchor = mtransform(matrix, s.root), bias = mtransform(matrix, s.bias, false), gravity = 0.5 * s.gravity;
  var directions = [], updated = [], self = this;
  s.nodes.forEach(function (_, i) {
    var shift, velocity, candidate;
    if (self.previous.length) {
      var old = self.previous[i];
      shift = vsub(old[0], anchor);
      velocity = vscale(vsub(vadd(old[2], shift), old[3]), s.damping);
      velocity = [velocity[0], velocity[1] - gravity, velocity[2]];
      candidate = vadd(vadd(old[1], vscale(shift, s.follow)), vadd(velocity, bias));
    } else {
      shift = [0, 0, 0];
      velocity = [0, (0 <= s.damping && s.damping < 1) ? -gravity / (1 - s.damping) : -gravity, 0];
      var initial = vadd(bias, velocity);
      var before = directions.length ? directions[directions.length - 1] : bias;
      candidate = vadd(initial, vscale(vsub(before, initial), s.rest_blend));
    }
    var direct = collide(anchor, vlengthen(candidate, s.length), s.length, s.contacts, worlds, inverses);
    updated.push([anchor, direct, velocity, shift]);
    directions.push(direct);
    anchor = vadd(anchor, direct);
    bias = vscale(bias, s.decay);
  });
  this.previous = updated;
  return directions;
};
function ultimateInverseLength(squared) {
  if (squared === 0) return 0;
  var inv = f32(1 / f32(Math.sqrt(squared)));
  var estimate = f32(squared * inv); estimate = f32(estimate * inv); estimate = f32(estimate * inv);
  return f32(f32(inv * 1.5) - f32(estimate * 0.5));
}
function rvector(values) { return values.map(f32); }
function boneVector(matrix, v, point) {
  return [0,1,2].map(function (col) {
    var a = f32(v[0] * matrix[col]), b = f32(v[1] * matrix[4 + col]), c = f32(v[2] * matrix[8 + col]);
    return f32(f32(a + b) + (point ? f32(c + matrix[12 + col]) : c));
  });
}
function xboxLength(v) { var squared = f32(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]); return f32(squared * ultimateInverseLength(squared)); }
function withLength(v, size) { var norm = xboxLength(v); return norm ? rvector(vscale(v, size / norm)) : v; }
function rigidContact(p, kind, args) {
  var center, radius;
  if (kind === 4) { center = args.slice(0, 3); radius = args[3]; }
  else if (kind === 3) {
    var axis = Math.trunc(args[0]), su = [[2, 1], [0, 2], [0, 1]][axis];
    center = p.slice();
    center[axis] = vclamp(p[axis], args[4], args[5]);
    center[su[0]] = args[1]; center[su[1]] = args[2]; radius = args[3];
  } else {
    var moved = projectPoint(p, kind, args);
    return [rvector(moved), moved !== p];
  }
  var delta = rvector(vsub(p, center)), size;
  if (kind === 4) {
    var squared = f32(delta[0] * delta[0] + delta[1] * delta[1] + (p[2] - center[2]) * delta[2]);
    size = f32(squared * ultimateInverseLength(squared));
  } else size = xboxLength(delta);
  if (size > radius) return [p, false];
  var factor = size ? (radius - size) / size : 1;
  return [rvector(vadd(p, vscale(delta, factor))), true];
}
function rigidConstrained(anchor, direction, strand, worlds, inverses) {
  var end = rvector(vadd(anchor, direction)), changed = false;
  strand.contacts.forEach(function (c) {
    var local = boneVector(inverses[c[0]].map(f32), end, true);
    var res = rigidContact(local, c[1], c[2]);
    end = boneVector(worlds[c[0]], res[0], true);
    changed = changed || res[1];
  });
  if (changed) direction = withLength(rvector(vsub(end, anchor)), strand.length);
  if (anchor[1] + direction[1] < f32(0.003)) {
    var y = vclamp(f32(f32(0.003) - anchor[1]), -strand.length, strand.length);
    var xz = withLength([direction[0], 0, direction[2]], Math.sqrt(Math.max(0, strand.length * strand.length - y * y)));
    direction = [xz[0], y, xz[2]];
  }
  return direction;
}
function RigidChain(strand) { Chain.call(this, strand); }
RigidChain.prototype = Object.create(Chain.prototype);
RigidChain.prototype.step = function (worlds, inverses) {
  var strand = this.strand, matrix = worlds[strand.bone];
  var anchor = boneVector(matrix, strand.root, true), bias = boneVector(matrix, strand.bias);
  var gravity = f32(strand.gravity * 0.5), directions = [], updated = [], self = this;
  strand.nodes.forEach(function (_, i) {
    var shift, velocity, candidate;
    if (self.previous.length) {
      var old = self.previous[i];
      shift = rvector(vsub(old[0], anchor));
      velocity = rvector(vadd(old[2], shift));
      velocity = rvector(vscale(rvector(vsub(velocity, old[3])), strand.damping));
      velocity = [velocity[0], f32(velocity[1] - gravity), velocity[2]];
      var delta = rvector(vadd(rvector(vscale(shift, strand.follow)), velocity));
      candidate = rvector(vadd(old[1], rvector(vadd(delta, bias))));
    } else {
      shift = [0, 0, 0];
      var vy = (0 <= strand.damping && strand.damping < 1) ? -gravity / (1 - strand.damping) : -gravity;
      velocity = [0, f32(vy), 0];
      var initial = vadd(bias, velocity);
      var before = directions.length ? directions[directions.length - 1] : bias;
      candidate = rvector(vadd(initial, rvector(vscale(vsub(before, initial), strand.rest_blend))));
    }
    var direction = rigidConstrained(anchor, withLength(candidate, strand.length), strand, worlds, inverses);
    updated.push([anchor, direction, velocity, shift]);
    directions.push(direction);
    anchor = rvector(vadd(anchor, direction));
    bias = rvector(vscale(bias, strand.decay));
  });
  this.previous = updated;
  return directions;
};
function localFrames(strand, directions, inverse) {
  var origin = strand.draw_root, out = [];
  if (strand.rigid_objects && strand.rigid_objects.length) {
    var inv = inverse.map(f32);
    var toTurns = f32(65536 / (Math.PI * 2)), toRadians = f32((Math.PI * 2) / 65536);
    directions.forEach(function (direction) {
      var bv = boneVector(inv, direction);
      var angleX = 32768 - Math.trunc(Math.atan2(bv[2], bv[1]) * -toTurns);
      var angleZ = Math.trunc(Math.atan2(bv[0], xboxLength([bv[1], bv[2], 0])) * toTurns);
      var matrix = matRotate(identity(), 0, f32(angleX * toRadians));
      matrix = matRotate(matrix, 2, f32(angleZ * toRadians));
      matrix[12] = origin[0]; matrix[13] = origin[1]; matrix[14] = origin[2];
      out.push(matrix);
      origin = mtransform(matrix, [0, -strand.length, 0]);
    });
    return out;
  }
  var dirs = directions.map(function (d) { return mtransform(inverse, d, false); });
  dirs.forEach(function (d, i) {
    origin = vadd(origin, d);
    var tangent = i + 1 < dirs.length ? vadd(d, dirs[i + 1]) : d;
    var y = vlengthen(tangent, -1);
    var z = vlengthen([0, -y[2], y[1]], 1);
    var x = [y[1]*z[2] - y[2]*z[1], y[2]*z[0] - y[0]*z[2], y[0]*z[1] - y[1]*z[0]];
    out.push([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, origin[0], origin[1], origin[2], 1]);
  });
  return out;
}
function StrandTimeline(strands) {
  this.chains = strands.map(function (s) { return (s.rigid_objects && s.rigid_objects.length) ? new RigidChain(s) : new Chain(s); });
  this.contactBones = {};
  var self = this;
  strands.forEach(function (s) { self.contactBones[s.bone] = true; s.contacts.forEach(function (c) { self.contactBones[c[0]] = true; }); });
  this.samples = [];
  this.strands = strands;
}
StrandTimeline.prototype.at = function (tick, worldAt, current) {
  while (this.samples.length <= tick) {
    var frame = this.samples.length;
    var world = frame === tick ? current : worldAt(frame);
    var inverses = {}, self = this;
    Object.keys(this.contactBones).forEach(function (i) { inverses[i] = inverseAffine(world[i]); });
    var sample = [];
    this.chains.forEach(function (chain) { chain.step(world, inverses).forEach(function (d) { sample.push(d); }); });
    this.samples.push(sample);
  }
  var sample = this.samples[tick], cursor = 0, matrices = [];
  this.strands.forEach(function (s) {
    var dirs = s.nodes.map(function () { return sample[cursor++]; });
    localFrames(s, dirs, inverseAffine(current[s.bone])).forEach(function (m) { matrices.push(m); });
  });
  return matrices;
};
function translationCorners(span) {
  return [[-span, -span, -span], [5 * span, -span, -span], [-span, 5 * span, -span], [-span, -span, 5 * span]];
}
function translationWeights(point, span) {
  var weights = point.map(function (v) { return (v + span) / (6 * span); });
  return [1 - (weights[0] + weights[1] + weights[2])].concat(weights);
}
function HeadHair(body, strands, compact) {
  this.strands = strands;
  this.object_id = 2;
  var obj = munpack(body, 40 + 4 * this.object_id, "I")[0];
  this.buffer = munpack(body, obj + 36, "I")[0];
  var nodes = [];
  strands.forEach(function (s) { s.nodes.forEach(function (row) { nodes.push(row); }); });
  this.direct_nodes = {};
  if (compact) { var self = this; nodes.forEach(function (rows, node) { if (new Set(Object.values(rows).map(function (p) { return p.join(","); })).size < 4) self.direct_nodes[node] = true; }); }
  var span = 0;
  nodes.forEach(function (rows) { Object.values(rows).forEach(function (p) { p.forEach(function (v) { span = Math.max(span, Math.abs(v)); }); }); });
  this.corners = translationCorners(span);
  this.vertices = {};
  nodes.forEach(function (rows, node) {
    Object.keys(rows).forEach(function (vertex) {
      this.vertices[vertex] = [node, rows[vertex], translationWeights(rows[vertex], span)];
    }, this);
  }, this);
}
HeadHair.prototype.skin_matrix = function (head, link, corner) {
  var offset = vsub(mtransform(link, corner), corner);
  var matrix = head.slice();
  var t = mtransform(head, offset);
  matrix[12] = t[0]; matrix[13] = t[1]; matrix[14] = t[2];
  return matrix;
};
HeadHair.prototype.bake = function (body, matrices) {
  var result = new Uint8Array(body), d = DV(result), self = this;
  Object.keys(this.vertices).forEach(function (vertex) {
    var rec = self.vertices[vertex], node = rec[0], point = rec[1];
    var pos = mtransform(matrices[node], point);
    var at = self.buffer + 32 * Number(vertex);
    if (at < 0 || at + 12 > result.length) err("Hair vertex write outside model (offset " + at + ", length " + result.length + ")");
    for (var i = 0; i < 3; i++) d.setFloat32(at + i * 4, pos[i], true);
  });
  return result;
};
function insideContact(point, kind, args, padding) {
  var x = point[0], y = point[1], z = point[2], delta, radius;
  if (kind === null || kind === undefined) {
    var sum = 0;
    point.forEach(function (v, i) { var c = vclamp(v, args[2 * i], args[2 * i + 1]); sum += (v - c) * (v - c); });
    return sum < padding * padding;
  }
  if (kind === 1) {
    radius = (args[5] - args[4]) * 0.5;
    delta = [x - vclamp(x, args[0] + radius, args[1] - radius), y - vclamp(y, args[2] + radius, args[3] - radius), z - (args[4] + args[5]) * 0.5];
  } else if (kind === 3) {
    var major = Math.trunc(args[0]), su = [[2, 1], [0, 2], [0, 1]][major];
    delta = [0, 0, 0];
    delta[major] = point[major] - vclamp(point[major], args[4], args[5]);
    delta[su[0]] = point[su[0]] - args[1]; delta[su[1]] = point[su[1]] - args[2];
    radius = args[3];
  } else {
    delta = [x - args[0], y - args[1], z - args[2]];
    radius = args[3];
  }
  return Math.hypot(delta[0], delta[1], delta[2]) < radius + padding;
}
function HelenaHair(body, cat) {
  var strands = helenaStrands(body, cat, HelenaHair.head_slots);
  HeadHair.call(this, body, strands, true);
  this.strands = strands;
  this.ponytail_start = strands.slice(0, 8).reduce(function (s, x) { return s + x.nodes.length; }, 0);
  this.ponytail = strands[8];
  var nodes = [];
  strands.slice(8).forEach(function (s) { s.nodes.forEach(function (row) { nodes.push(row); }); });
  this.clearance_shapes = this.ponytail.contacts.filter(function (s) { return s[0] !== 1; });
  var self = this;
  [[18, 30], [36, 31]].forEach(function (pr) {
    var mesh = readMesh(body, pr[0]), axes = [0, 1, 2].map(function (k) { return mesh.positions.map(function (p) { return p[k]; }); });
    var bounds = [];
    axes.forEach(function (ax) { bounds.push(Math.min.apply(null, ax), Math.max.apply(null, ax)); });
    self.clearance_shapes.push([pr[1], null, bounds]);
  });
  this.sections = nodes.map(function (rows) { return Array.from(new Set(Object.values(rows).map(function (p) { return p.join(","); }))).map(function (k) { return k.split(",").map(Number); }); });
  this.section_radii = this.sections.map(function (points) { return Math.max.apply(null, points.map(function (p) { return Math.hypot(p[0], p[1], p[2]); })); });
}
HelenaHair.head_slots = range(11);
HelenaHair.prototype = Object.create(HeadHair.prototype);
HelenaHair.prototype.clear_body = function (links, world) {
  var back = mtransform(world[0], [0, 0, -1], false);
  var headBack = mtransform(inverseAffine(world[1]), back, false);
  var contacts = this.clearance_shapes.map(function (shape) {
    var inverse = inverseAffine(world[shape[0]]);
    return [inverse, mtransform(inverse, back, false), shape[1], shape[2]];
  });
  var self = this;
  links.slice(this.ponytail_start).forEach(function (link, li) {
    var points = self.sections[li], sectionRadius = self.section_radii[li];
    var center = mtransform(world[1], link.slice(12, 15));
    var axes = [0, 4, 8].map(function (k) { return mtransform(world[1], link.slice(k, k + 3), false); });
    var forward = axes.map(function (axis) { return -(axis[0]*back[0] + axis[1]*back[1] + axis[2]*back[2]); });
    var thickness = Math.max(0, Math.max.apply(null, points.map(function (p) { return p[0]*forward[0] + p[1]*forward[1] + p[2]*forward[2]; })));
    var clearance = 0;
    contacts.forEach(function (c) {
      var local = mtransform(c[0], center);
      var padding = (c[2] !== null && c[2] !== undefined ? thickness : sectionRadius + 0.5 * self.ponytail.length) + 0.012;
      if (insideContact(vadd(local, vscale(c[1], clearance)), c[2], c[3], padding)) {
        var low = clearance, high = clearance + 0.5;
        for (var i = 0; i < 10; i++) {
          var mid = (low + high) * 0.5;
          if (insideContact(vadd(local, vscale(c[1], mid)), c[2], c[3], padding)) low = mid; else high = mid;
        }
        clearance = high;
      }
    });
    var t = vadd(link.slice(12, 15), vscale(headBack, clearance));
    link[12] = t[0]; link[13] = t[1]; link[14] = t[2];
  });
  return links;
};
var SEED_SCALE = Math.pow(sineCosine(0)[1], 2);
function attachmentRecords(data, layout, rigidSlots) {
  rigidSlots = rigidSlots || [];
  var keys = Object.keys(layout).map(Number);
  var count = keys.reduce(function (s, oid) { return s + 1 + layout[oid][1]; }, 0);
  var firstWord = munpack(data, 0, "I")[0];
  var first = (firstWord === 2 || firstWord === 0xf8) ? 1 : 0;
  var total = first + count + rigidSlots.length;
  var records = [];
  for (var i = 0; i < total; i++) records.push(munpack(data, i * 8, "II"));
  var attachments = records.filter(function (r) { return r[0] === 0; }).map(function (r) { return r[1]; });
  var chains = [];
  records.forEach(function (r, slot) { if (r[0] === 1 && rigidSlots.indexOf(slot) < 0) chains.push(slot); });
  if (attachments.length !== keys.length || chains.length !== count - keys.length || data[8 * total] !== 0xff)
    err("Unexpected costume attachment directory");
  var chainsByObject = {};
  keys.forEach(function (oid) { chainsByObject[oid] = []; });
  chains.forEach(function (slot) {
    var resource = munpack(data, records[slot][1] + 76, "I")[0];
    var sel = munpack(data, resource, "2H"), selector = sel[0], oid = sel[1];
    if (selector !== 0xfff8 || !(oid in chainsByObject)) err("Unexpected costume strand target");
    chainsByObject[oid].push(slot);
  });
  var attachOids = attachments.map(function (p) { return data[p + 5]; });
  if (new Set(attachOids).size !== keys.length || !keys.every(function (oid) { return attachOids.indexOf(oid) >= 0; })
    || keys.some(function (oid) { return chainsByObject[oid].length !== layout[oid][1]; }))
    err("Unexpected costume attachment objects");
  return attachments.map(function (p) {
    var oid = data[p + 5], parent = layout[oid][0];
    var offset = munpack(data, p + 52, "3f");
    var headOk = [0, parent, 0, 0, 0xfd, oid, 0, 0, 0, 0, 0, 0].every(function (v, i) { return data[p + i] === v; });
    var scaleOk = munpack(data, p + 36, "3f").join() === (parent === 239 ? "0.5,0.5,0.5" : "1,1,1");
    var offsetOk = offset.join() === "0,0,0" || ((!chainsByObject[oid].length || parent === 239) && offset.every(isFinite));
    if (!(headOk && scaleOk && offsetOk)) err("Unexpected costume attachment transform");
    return [oid, chainsByObject[oid], offset];
  });
}
function GarmentStrands(model, cat, outfit, options) {
  options = options || {};
  var single = !!options.single, objects = options.objects, parent = options.parent || 0;
  var chainsPerObject = options.chainsPerObject || 4, layout = options.layout, vertexUpdate = !!options.vertexUpdate, rigid = !!options.rigid;
  this.compact_skin = !!options.compactSkin;
  this.strands = []; this.streams = {}; this.extra_draws = []; this.anchor_shapes = null; this.anchored_objects = {}; this.rigid_draws = [];
  if (vertexUpdate) { this.add_stream(model, 0, readStrands(model, cat, [0], 0xfff9, 0, 2)); return; }
  if ([18, 19, 20].indexOf(outfit) >= 0) { this.add_stream(model, 1, spicaStrands(model, cat)); return; }
  var header = companionHeader(cat), section = header[2];
  var data = cat.subarray(section, header[3]);
  if (!layout) {
    if (!objects) objects = single ? [2] : [2, 3];
    layout = {};
    objects.forEach(function (oid) { layout[oid] = [parent, chainsPerObject]; });
  }
  if (munpack(data, 0, "I")[0] === 0xf8) {
    var anchor = munpack(data, 4, "I")[0];
    this.anchor_offset = munpack(data, anchor + 20, "3f");
    var resource = munpack(data, anchor + 76, "I")[0], copies = munpack(data, anchor + 84, "I")[0];
    var sel = munpack(data, resource, "2H"), selector = sel[0], source = sel[1];
    var stream0 = readMesh(model, source).streams[0];
    var offset = munpack(data, copies, "I")[0];
    var vertex = Math.floor(offset / stream0[2]), flag = offset % stream0[2];
    if (selector !== 0xfff8 || vertex >= stream0[3] || flag > 1) err("Unexpected wardrobe anchor");
    this.anchor_shapes = chestBindings(model, cat, false)[source][stream0[1] + vertex * stream0[2]];
  }
  var rigidSlots = [], self = this;
  if (rigid) {
    var maxRec = Math.floor(data.length / 8);
    for (var slot = 0; slot < maxRec; slot++) {
      var rec = munpack(data, slot * 8, "II");
      if (rec[0] === 255) break;
      if (rec[0] === 1) {
        var res = munpack(data, rec[1] + 76, "I")[0];
        if (munpack(data, res, "H")[0] === 0xffd7) rigidSlots.push(slot);
      }
    }
  }
  attachmentRecords(data, layout, rigidSlots).forEach(function (rec) {
    var oid = rec[0], slots = rec[1], offset = rec[2];
    var lay = layout[oid], par = lay[0];
    var draw = { object: oid, bone: par === 239 ? 0 : par };
    if (par === 239) draw.scale = 0.5;
    if (offset.some(function (v) { return v !== 0; })) draw.local_offset = offset;
    self.extra_draws.push(draw);
    if (slots.length) {
      var chainParent = data[munpack(data, 8 * slots[0] + 4, "I")[0] + 1];
      var strands = readStrands(model, cat, slots, 0xfff8, oid, chainParent);
      if (chainParent === 239) strands.forEach(function (strand) { strand.bone = 0; strand.anchored_draw = true; });
      if (chainParent === 239 || par === 239) {
        if (!self.anchor_shapes) err("Missing wardrobe anchor");
        self.anchored_objects[oid] = par === 239;
      }
      self.add_stream(model, oid, strands);
      if (chainParent === 239 && Object.keys(self.streams[oid].vertices).length !== readMesh(model, oid).positions.length)
        err("Partial anchored costume draw");
    }
  });
  rigidSlots.forEach(function (slot) {
    var pos = munpack(data, 8 * slot + 4, "I")[0];
    var resource = munpack(data, pos + 76, "I")[0];
    var oid = munpack(data, resource + 2, "H")[0];
    var par = data[pos + 1];
    var strand = readStrands(model, cat, [slot], 0xffd7, oid, par)[0];
    if (par === 238 || par === 239) { strand.bone = 0; strand.anchored_draw = true; }
    var start = self.strands.reduce(function (s, x) { return s + x.nodes.length; }, 0);
    strand.rigid_objects.forEach(function (obj, i) {
      self.rigid_draws.push({ object: obj, bone: strand.bone, link: start + i, anchor: par });
    });
    self.strands.push(strand);
  });
}
GarmentStrands.prototype.add_stream = function (model, oid, strands) {
  var obj = munpack(model, 40 + 4 * oid, "I")[0];
  var weights = munpack(model, obj + 4, "I")[0];
  var address = munpack(model, obj + 36, "I")[0];
  var vertices = {}, node = this.strands.reduce(function (s, x) { return s + x.nodes.length; }, 0);
  strands.forEach(function (strand) {
    Object.keys(strand.fixed).forEach(function (v) { vertices[v] = [null, vadd(strand.draw_root, strand.fixed[v])]; });
    strand.nodes.forEach(function (rows) {
      Object.keys(rows).forEach(function (v) { vertices[v] = [node, rows[v]]; });
      node += 1;
    });
  });
  this.strands = this.strands.concat(strands);
  this.streams[oid] = { buffer: address, stride: 32 + 4 * weights, vertices: vertices };
};
GarmentStrands.prototype.anchor_at = function (weight) {
  return posedPositions([this.anchor_shapes[0]], [[0, this.anchor_shapes]], weight)[0];
};
GarmentStrands.prototype.draws_at = function (tick, weight) {
  if (!Object.keys(this.anchored_objects).length) return this.extra_draws;
  var point = vadd(this.anchor_at(weight), this.anchor_offset), self = this;
  return this.extra_draws.map(function (draw) {
    if (draw.object in self.anchored_objects && (tick || !self.anchored_objects[draw.object])) {
      var copy = Object.assign({}, draw);
      copy.local_offset = tick === 0 ? vscale(point, SEED_SCALE) : point;
      return copy;
    }
    return draw;
  });
};
GarmentStrands.prototype.rigid_at = function (links, world, weight) {
  var anchor = this.anchor_shapes ? this.anchor_at(weight) : null, self = this;
  return this.rigid_draws.map(function (draw) {
    var local = links[draw.link];
    if (draw.anchor === 238 || draw.anchor === 239) {
      var shift = draw.anchor === 239 ? self.anchor_offset : [0.002, -0.005, -0.002];
      local = local.slice();
      var t = vadd(local.slice(12, 15), vadd(anchor, shift));
      local[12] = t[0]; local[13] = t[1]; local[14] = t[2];
    }
    return matMultiply(local, world[draw.bone]);
  });
};
GarmentStrands.prototype.bake = function (model, matrices) {
  var result = new Uint8Array(model), d = DV(result), self = this;
  Object.keys(this.streams).forEach(function (oid) {
    var stream = self.streams[oid];
    Object.keys(stream.vertices).forEach(function (vertex) {
      var rec = stream.vertices[vertex], node = rec[0], point = rec[1];
      var position = node === null ? point : mtransform(matrices[node], point);
      var at = stream.buffer + stream.stride * Number(vertex);
      if (at < 0 || at + 12 > result.length) err("Garment vertex write outside model (offset " + at + ", length " + result.length + ")");
      for (var i = 0; i < 3; i++) d.setFloat32(at + i * 4, position[i], true);
    });
  });
  return result;
};
var TIE_OUTFITS = new Set([].concat(range(9).map(function (i) { return i + 1; }), [11, 12], range(7).map(function (i) { return i + 24; }),
  range(3).map(function (i) { return i + 106; }), range(3).map(function (i) { return i + 121; }), range(3).map(function (i) { return i + 130; }),
  range(7).map(function (i) { return i + 231; }), range(3).map(function (i) { return i + 242; }), range(3).map(function (i) { return i + 292; }),
  range(10).map(function (i) { return i + 313; })));
function pairedTies(wearer) {
  var s = new Set(TIE_OUTFITS);
  if (wearer === "christie") { s.add(299); s.add(308); }
  return s;
}
var COMMON_SINGLE_TIES = new Set([].concat(range(5).map(function (i) { return i + 53; }), range(3).map(function (i) { return i + 112; }),
  range(4).map(function (i) { return i + 214; }), range(4).map(function (i) { return i + 238; }), range(4).map(function (i) { return i + 255; }), [326, 327]));
var SINGLE_TIES = {};
["hitomi", "ayane", "kasumi", "tina", "helena", "lisa", "christie"].forEach(function (w) { SINGLE_TIES[w] = new Set(COMMON_SINGLE_TIES); });
SINGLE_TIES.leifang = new Set(COMMON_SINGLE_TIES); SINGLE_TIES.leifang.add(124);
function tieObjects(outfit, wearer) {
  if (SINGLE_TIES[wearer] && SINGLE_TIES[wearer].has(outfit)) return [2];
  if (pairedTies(wearer).has(outfit)) return [2, 3];
  if ([21, 22, 23].indexOf(outfit) >= 0) return [3, 4];
  if (outfit === 85 && wearer === "leifang") return [0];
  if ([84, 85, 86, 87].indexOf(outfit) >= 0 || (outfit === 266 && wearer === "lisa")) return [3];
  if ([305, 306, 307, 323, 324, 325].indexOf(outfit) >= 0) return [4];
  return [];
}
var HIP_TIE_CHAINS = {};
range(4).forEach(function (i) { HIP_TIE_CHAINS[13 + i] = 4; });
range(4).forEach(function (i) { HIP_TIE_CHAINS[40 + i] = 3; });
var WIDE_HIP_TIES = {};
[].concat(range(5).map(function (i) { return i + 116; }), range(5).map(function (i) { return i + 194; })).forEach(function (o) { WIDE_HIP_TIES[o] = [2, 3]; });
[174, 175].forEach(function (o) { WIDE_HIP_TIES[o] = [2]; });
range(5).forEach(function (i) { WIDE_HIP_TIES[223 + i] = [3]; });
var MIXED_TIE_OUTFITS = new Set([31, 32].concat(range(9).map(function (i) { return i + 205; }), range(7).map(function (i) { return i + 248; }),
  range(6).map(function (i) { return i + 267; }), [288, 289, 290]));
var MIXED_TIE_LAYOUT = { 2: [0, 4], 3: [0, 4], 4: [2, 5], 5: [2, 5] };
function verifiedTieLayout(outfit, wearer) {
  if (125 <= outfit && outfit <= 129) return { 2: [0, 3], 3: [0, 3], 4: [2, 5], 5: [2, 5] };
  if (81 <= outfit && outfit <= 83) return { 2: [0, 3], 3: [2, 3], 4: [2, 3] };
  if (134 <= outfit && outfit <= 137) return { 3: [0, 5] };
  if (167 <= outfit && outfit <= 169) return { 2: [239, 5] };
  if (wearer === "ayane" && outfit === 173) return { 3: [0, 5], 4: [0, 4] };
  if (wearer === "hitomi" && outfit === 204) return { 2: [0, 5], 3: [0, 5], 4: [0, 5] };
  if (MIXED_TIE_OUTFITS.has(outfit)) return MIXED_TIE_LAYOUT;
  if (33 <= outfit && outfit <= 38) return { 6: [0, 0], 7: [2, 5], 8: [2, 5] };
  if ([109, 110, 111].indexOf(outfit) >= 0) {
    var first = wearer === "christie" ? 1 : 2, out = {};
    out[first] = [0, 4]; out[first + 1] = [2, 5]; out[first + 2] = [2, 5];
    return out;
  }
  if (63 <= outfit && outfit <= 68) { var o2 = {}; o2[wearer === "tina" ? 3 : 2] = [0, 3]; return o2; }
  if (wearer === "tina" && outfit === 17) return { 2: [0, 4], 3: [2, 5] };
  if (wearer === "hitomi" && (outfit === 218 || outfit === 245)) { var o3 = {}; o3[outfit === 218 ? 4 : 3] = [0, 3]; return o3; }
  if (wearer === "kasumi" && outfit === 48) return { 4: [2, 5], 5: [2, 5] };
  return null;
}
var RACCOON_OUTFITS = { ayane: 193, tina: 39, helena: 115, lisa: 291, christie: 328 };
function garmentStrands(model, cat, outfit, wearer) {
  if (RACCOON_OUTFITS[wearer] === outfit) return new GarmentStrands(model, cat, outfit, { vertexUpdate: true });
  if ([75, 76, 283].indexOf(outfit) >= 0 || (wearer === "tina" && outfit === 10))
    return new GarmentStrands(model, cat, outfit, { layout: outfit === 10 ? { 2: [0, 4] } : {}, compactSkin: true, rigid: true });
  if ([18, 19, 20].indexOf(outfit) >= 0) return new GarmentStrands(model, cat, outfit, {});
  var layout = verifiedTieLayout(outfit, wearer);
  if (layout) return new GarmentStrands(model, cat, outfit, { layout: layout, compactSkin: true });
  if (outfit in WIDE_HIP_TIES) return new GarmentStrands(model, cat, outfit, { objects: WIDE_HIP_TIES[outfit], parent: 2, chainsPerObject: 5, compactSkin: true });
  if (outfit in HIP_TIE_CHAINS) return new GarmentStrands(model, cat, outfit, { objects: [2, 3], parent: 2, chainsPerObject: HIP_TIE_CHAINS[outfit] });
  var objects = tieObjects(outfit, wearer);
  if (objects.length) return new GarmentStrands(model, cat, outfit, { objects: objects });
  return null;
}

/* ================= exporter.py ================= */
function Document() {
  /* The binary payload is held as a list of Uint8Array chunks plus a
     running length, NOT as a plain JS array of numbers: the old
     per-byte .push() built multi-megabyte number arrays during GLB
     generation, which cost tens of MB of transient heap and long GC
     pauses on mobile. Chunks are concatenated once, in packGlb. */
  this.chunks = [];
  this.binaryLength = 0;
  this.json = { asset: { version: "2.0", generator: "private model exporter" },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "root", children: [] }],
    meshes: [], skins: [], materials: [], images: [], textures: [], accessors: [], bufferViews: [] };
}
Document.prototype.pushBytes = function (bytes) {
  if (!bytes || !bytes.length) return;
  this.chunks.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  this.binaryLength += bytes.length;
};
Document.prototype.pad4 = function () {
  while (this.binaryLength % 4) this.pushBytes(new Uint8Array(1));
};
Document.prototype.accessor = function (rows, kind, component, target, bounds) {
  component = component || 5126;
  var widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }, width = widths[kind];
  if (!rows.length || rows.some(function (r) { return r.length !== width; })) err("Invalid accessor shape");
  if (rows.some(function (r) { return r.some(function (v) { return !isFinite(v); }); })) err("Nonfinite accessor value");
  this.pad4();
  var start = this.binaryLength;
  var fmt = { 5126: "f", 5123: "H", 5125: "I" }[component];
  var compSize = fmt === "H" ? 2 : 4;
  var bytes = new Uint8Array(rows.length * width * compSize), bd = DV(bytes);
  var bp = 0;
  rows.forEach(function (row) {
    row.forEach(function (v) {
      if (fmt === "f") bd.setFloat32(bp, v, true);
      else if (fmt === "H") bd.setUint16(bp, v, true);
      else bd.setUint32(bp, v >>> 0, true);
      bp += compSize;
    });
  });
  this.pushBytes(bytes);
  var view = { buffer: 0, byteOffset: start, byteLength: this.binaryLength - start };
  if (target) view.target = target;
  var index = this.json.accessors.length;
  var accessor = { bufferView: this.json.bufferViews.length, componentType: component, count: rows.length, type: kind };
  if (bounds) {
    accessor.min = range(width).map(function (i) { return Math.min.apply(null, rows.map(function (r) { return r[i]; })); });
    accessor.max = range(width).map(function (i) { return Math.max.apply(null, rows.map(function (r) { return r[i]; })); });
  }
  this.json.bufferViews.push(view);
  this.json.accessors.push(accessor);
  return index;
};
function applyMatrices(matrixList, weights, xyz, point) {
  /* exporter.apply pairs weights with matrices via zip(): mesh weight rows
     are always padded to 4 influences, but a palette may supply fewer
     matrices (draw_palette truncates to `used` and zero-pads the tail).
     Pairing must stop at the shorter side — indexing matrixList past its
     end reads undefined and throws on real data. */
  var pairs = Math.min(weights.length, matrixList.length);
  var result = [0, 1, 2].map(function (c) {
    var sum = 0;
    for (var mi = 0; mi < pairs; mi++) {
      var w = weights[mi], m = matrixList[mi];
      sum += w * ((xyz[0]*m[c] + xyz[1]*m[4+c] + xyz[2]*m[8+c]) + (point ? m[12+c] : 0));
    }
    return sum;
  });
  if (!point) {
    /* A zero-length blend is authored data, not an error: collapsed
       cloth vertices carry zero normals in the model, and the original
       GLB writer keeps them zero (it substitutes a unit base normal
       plus a morph delta rather than normalizing). Dividing by the
       zero length here manufactured NaN normals, which then failed
       whole character loads at the GLB accessor check ("Nonfinite
       accessor value") for outfits whose meshes contain such vertices
       (e.g. DOA2U kasumi / ayane). Pass a zero result through
       un-normalized, as junit() already does. */
    var length = Math.hypot(result[0], result[1], result[2]);
    if (length) result = result.map(function (x) { return x / length; });
  }
  return [result[0], result[1], -result[2]];
}
function drawPalette(rig, model, draw, mesh) {
  var obj = munpack(model, 40 + draw.object * 4, "I")[0];
  var count = 1 + munpack(model, obj + 4, "I")[0];
  var p = rig.pos(0x33f988 + 16 * draw.palette);
  var record = rig.data.subarray(p, p + 16);
  var ffCount = 0;
  for (var i = 1; i < record.length; i++) if (record[i] === 0xff) ffCount++;
  var used = Math.min(count, record[0], ffCount);
  var ops = paletteOperations(record, used);
  var weights = mesh.weights;
  if (used < count) {
    if (weights.some(function (w) { return w.slice(used).reduce(function (a, b) { return a + b; }, 0) > 1e-6; })) err("Missing matrix for a nonzero vertex weight");
    weights = weights.map(function (w) {
      var s = w.slice(0, used).reduce(function (a, b) { return a + b; }, 0);
      var row = w.slice(0, used).map(function (v) { return v / s; });
      while (row.length < 4) row.push(0);
      return row;
    });
  }
  return [ops, weights];
}
function emitMesh(doc, label, oid, mesh, attrs, mats, skin, flipSubsets, hideSubsets, dropTriangles) {
  var j = doc.json, primitives = [];
  mesh.subsets.forEach(function (sub, subsetIndex) {
    var texture = sub[0], faces = sub[1];
    if (!mats.has(texture)) { mats.set(texture, j.materials.length); j.materials.push(null); }
    /* hideSubsets (fighting bakes only, exact stem + object gate —
       tin09 obj 16 subsets 0 / 1): the subset
       emits no primitive and no
       index accessor, so the part is absent from the GLB, while its
       material is still registered above, exactly like every other
       subset's, so every surviving primitive's material index and
       the shared attribute accessors stay identical. Display-side
       exclusion only: the model data is untouched. */
    if (hideSubsets && hideSubsets[subsetIndex]) return;
    var triangles = [];
    /* flipSubsets (a census orientation audit result, fighting
       bakes only): subsets whose retail winding runs against
       their authored normals are written un-reversed, so their
       front faces follow the authored normals like every other
       subset's reversed write does. Index order only. */
    var flip = !!(flipSubsets && flipSubsets[subsetIndex]);
    /* dropTriangles (fighting bakes only, tin09 obj 16 tex11
       subsets): per-subset triangle ordinals to skip, computed
       by tin09Obj16TexSplit from the bake's real tex11 data —
       only the triangles sampling as the white frame are
       skipped, the subset's remaining (black-part) triangles
       still emit as one primitive with the same material and
       shared attribute accessors. A subset whose triangles are
       all dropped emits no primitive, exactly like a hidden
       subset. */
    var drop = dropTriangles ? dropTriangles[subsetIndex] : null;
    for (var k = 0, ord = 0; k < faces.length; k += 3, ord++) {
      if (drop && drop[ord]) continue;
      if (flip) { triangles.push([faces[k]]); triangles.push([faces[k + 1]]); triangles.push([faces[k + 2]]); }
      else { triangles.push([faces[k]]); triangles.push([faces[k + 2]]); triangles.push([faces[k + 1]]); }
    }
    if (drop && !triangles.length) return;
    primitives.push({ attributes: Object.assign({}, attrs), material: mats.get(texture),
      indices: doc.accessor(triangles, "SCALAR", 5123, 34963) });
  });
  j.nodes[0].children.push(j.nodes.length);
  var node = { mesh: j.meshes.length, name: label + "_obj_" + oid };
  if (skin !== undefined && skin !== null) node.skin = skin;
  j.nodes.push(node);
  j.meshes.push({ primitives: primitives });
}
/* add_materials: async because PNG encoding may use CompressionStream. */
function addMaterials(doc, label, model, mats) {
  var j = doc.json;
  var payloads = texturePayloads(model, true);
  var decoded = {};
  function pixels(index) {
    if (!(index in decoded)) {
      var entry = payloads[index];
      if (entry[4]) err(entry[4]);
      decoded[index] = texDecode(entry[1], entry[2], entry[3]);
    }
    return decoded[index];
  }
  var textured = [];
  mats.forEach(function (index, key) {
    if (key instanceof ReflectionTexture) {
      var rgba = pixels(key.texture)[1];
      var minA = 255;
      for (var i = 3; i < rgba.length; i += 4) minA = Math.min(minA, rgba[i]);
      if (minA !== 255) err("Unsupported translucent reflection map");
      var linear = [];
      for (var v = 0; v < 256; v++) linear.push(v <= 10 ? (v / 255) / 12.92 : Math.pow(((v / 255) + 0.055) / 1.055, 2.4));
      var count = rgba.length / 4, color = [];
      for (var c = 0; c < 3; c++) {
        var sum = 0;
        for (var p = c; p < rgba.length; p += 4) sum += linear[rgba[p]];
        color.push(Math.round((sum / count) * 1e7) / 1e7);
      }
      j.materials[index] = { name: label + "_" + key.texture + "_reflection", doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: color.concat([1]), metallicFactor: 0, roughnessFactor: 1 } };
    } else if (key instanceof DiffuseMaterial) {
      j.materials[index] = { doubleSided: true, alphaMode: "OPAQUE",
        pbrMetallicRoughness: { baseColorFactor: key.rgba.slice(), metallicFactor: 0, roughnessFactor: 1 } };
    } else textured.push(key);
  });
  function textureOrder(key) {
    if (key instanceof UvOverlay) return [key.base, key.overlay, 1];
    return Array.isArray(key) ? key : [key, -1];
  }
  textured.sort(function (a, b) {
    var oa = textureOrder(a), ob = textureOrder(b);
    for (var i = 0; i < 3; i++) if (oa[i] !== ob[i]) return oa[i] - ob[i];
    return 0;
  });
  var chain = Promise.resolve();
  textured.forEach(function (key) {
    chain = chain.then(function () {
      var i = textureOrder(key)[0];
      var got = pixels(i), tex = got[0], rgba = got[1];
      var name = label + "_" + i;
      if (key instanceof UvOverlay) {
        var over = pixels(key.overlay), layer = over[0], overRgba = over[1];
        if (layer.width !== tex.width || layer.height !== tex.height) err("Unsupported UV overlay dimensions or base alpha");
        var minA2 = 255;
        for (var q = 3; q < rgba.length; q += 4) minA2 = Math.min(minA2, rgba[q]);
        if (minA2 !== 255) err("Unsupported UV overlay dimensions or base alpha");
        var merged = new Uint8Array(rgba);
        for (var pos = 0; pos < overRgba.length; pos += 4) {
          var alpha = overRgba[pos + 3];
          for (var ch = 0; ch < 4; ch++) merged[pos + ch] = Math.floor((overRgba[pos + ch] * alpha + rgba[pos + ch] * (255 - alpha) + 127) / 255);
        }
        rgba = merged;
        name += "_uv" + key.overlay;
      } else if (Array.isArray(key)) {
        name += "_env" + key[1];
        var env = pixels(key[1])[1];
        var denominator = 255 * (env.length / 4), alphaSum = 0, e;
        for (e = 3; e < env.length; e += 4) alphaSum += env[e];
        var retained = denominator - alphaSum;
        var merged2 = new Uint8Array(rgba);
        for (var channel = 0; channel < 3; channel++) {
          var light = 0;
          for (e = channel; e < env.length; e += 4) light += env[e - channel + 3] * env[e];
          var lut = [];
          for (var v2 = 0; v2 < 256; v2++) lut.push(Math.round((v2 * retained + light) / denominator));
          for (e = channel; e < rgba.length; e += 4) merged2[e] = lut[rgba[e]];
        }
        rgba = merged2;
      }
      return pngEncode(tex.width, tex.height, rgba).then(function (png) {
        doc.pad4();
        var view = j.bufferViews.length;
        j.bufferViews.push({ buffer: 0, byteOffset: doc.binaryLength, byteLength: png.length });
        doc.pushBytes(png);
        var index = j.images.length;
        j.images.push({ name: name, bufferView: view, mimeType: "image/png" });
        j.textures.push({ source: index });
        var minAlpha = 255;
        for (var q2 = 3; q2 < rgba.length; q2 += 4) minAlpha = Math.min(minAlpha, rgba[q2]);
        var material = { name: name, doubleSided: true,
          alphaMode: minAlpha < 255 ? "BLEND" : "OPAQUE",
          pbrMetallicRoughness: { baseColorTexture: { index: index }, metallicFactor: 0, roughnessFactor: 1 } };
        /* The v70 ein06_34 isolation test (baseColorTexture
           removed, emissiveFactor [1, 0, 0]) is REMOVED
           (2026-12-25, user-asked): the material is written
           exactly like every other textured material again.
           The test did its job — the vest's range lost its
           texture on screen, proving the plate is subset
           27's own drawing and the bake's material reaches
           the screen. The follow-up suspicion, that other
           objects' primitives (obj 5 subset 4, obj 33
           subset 5) sharing this material were a bake-side
           mix-up, did not hold: the texture index a subset
           record carries is an index into the model's one
           global texture table (readMesh validates it
           against the model header's texture count, and
           texturePayloads decodes that same table), and
           the full-model census measured on the device's
           real ISO (2026-12-24) records tex34 in the
           subset records of obj 5, 33, 34 and 36 as well
           as obj 4 — those primitives really do reference
           tex34, each sampling its own UV region of the
           shared image. The mats key (the subset's
           material value itself) was therefore already
           correct and is unchanged; splitting materials
           per object would hand those primitives a wrong,
           duplicate image. */
        j.materials[mats.get(key)] = material;
      });
    });
  });
  return chain;
}
/* add_part in two modes: doc mode (exporter) collects accessors; array mode
   collects posed positions/normals per emitted mesh for the live viewport. */
function addPart(doc, label, model, draws, rig, offsets, world, bindings, chestWeight, eyelids, blink, collect) {
  var mats = new Map();
  draws.forEach(function (draw) {
    var oid = draw.object;
    var mesh = readMesh(model, oid);
    var ops, weights;
    if ("bone" in draw) { ops = [[draw.bone, []]]; weights = mesh.positions.map(function () { return [1]; }); }
    else { var dp = drawPalette(rig, model, draw, mesh); ops = dp[0]; weights = dp[1]; }
    var matrices = paletteMatrices(ops, offsets, world);
    if ("matrix" in draw) matrices = [draw.matrix];
    if ("local_offset" in draw) {
      var m0 = matrices[0].slice();
      var t = mtransform(m0, draw.local_offset);
      m0[12] = t[0]; m0[13] = t[1]; m0[14] = t[2];
      matrices = [m0];
    }
    var scaleF = (draw.seed_scale || 1) * (draw.scale || 1);
    if (scaleF !== 1) matrices = matrices.map(function (m) { return m.map(function (v, i) { return i < 12 ? v * scaleF : v; }); });
    var positions = mesh.positions;
    if (eyelids && (oid in eyelids)) positions = posedPositions(positions, vertexShapes(mesh, eyelids[oid]), blink);
    else if (bindings && (oid in bindings)) positions = posedPositions(positions, vertexShapes(mesh, bindings[oid]), chestWeight);
    var pos = positions.map(function (v, i) { return applyMatrices(matrices, weights[i], v, true); });
    var normals = mesh.normals.map(function (v, i) { return applyMatrices(matrices, weights[i], v, false); });
    if (collect) { collect.push({ positions: pos, normals: normals, obj: oid }); return; }
    var attrs = { POSITION: doc.accessor(pos, "VEC3", 5126, 34962, true),
      NORMAL: doc.accessor(normals, "VEC3", 5126, 34962),
      TEXCOORD_0: doc.accessor(mesh.uvs, "VEC2", 5126, 34962) };
    emitMesh(doc, label, oid, mesh, attrs, mats);
  });
  if (collect) return Promise.resolve();
  return addMaterials(doc, label, model, mats);
}
function mirror3(v) { return [v[0], v[1], -v[2]]; }
function convertGlb(exe, character, body, companion, suit, suitCat, motion, options) {
  options = options || {};
  var chestBindingsPair = options.chestBindings || [null, null];
  var chestWeight = options.chestWeight || 0, eyelids = options.eyelids || null, blink = options.blink || 0;
  var attachments = options.attachments || [];
  var rig = new Rig(exe);
  var solved = rig.solve(character, motion);
  var offsets = solved[0], world = solved[1];
  var bent = bend(body, companion, world);
  var bentBody = bent[0], joints = bent[1];
  var doc = new Document();
  delete doc.json.skins;
  var bodyDraws = companionDraws(companion)[0];
  var suitResult = companionDraws(suitCat);
  if (suitResult[1].length) err("未対応の衣装描画コマンドです。");
  var suitDraws = suitResult[0];
  if (attachments.length && character.tick === 0) {
    attachments = attachments.map(function (draw) {
      return ("matrix" in draw) ? draw : Object.assign({}, draw, { seed_scale: SEED_SCALE });
    });
  }
  return addPart(doc, character.stem, bentBody, bodyDraws.concat(joints), rig, offsets, world, chestBindingsPair[0], chestWeight, eyelids, blink)
    .then(function () {
      return addPart(doc, character.title, suit, suitDraws.concat(attachments), rig, offsets, world, chestBindingsPair[1], chestWeight, null, 0);
    })
    .then(function () { return packGlb(doc); });
}
function packGlb(doc) {
  if (doc.json.materials.some(function (m) { return m === null; })) err("テクスチャが不足しています。");
  doc.json.buffers = [{ byteLength: doc.binaryLength }];
  var meta = new TextEncoder().encode(JSON.stringify(doc.json));
  var metaPadded = meta.length + ((-meta.length) % 4 + 4) % 4;
  var binPadded = doc.binaryLength + ((-doc.binaryLength) % 4 + 4) % 4;
  var total = 12 + 8 + metaPadded + 8 + binPadded;
  var out = new Uint8Array(total), d = DV(out), o = 0;
  d.setUint32(o, 0x46546c67, true); o += 4; d.setUint32(o, 2, true); o += 4; d.setUint32(o, total, true); o += 4;
  d.setUint32(o, metaPadded, true); o += 4;
  "JSON".split("").forEach(function (c) { out[o++] = c.charCodeAt(0); });
  out.set(meta, o);
  /* GLB spec: the JSON chunk is padded with spaces (0x20), not zeros.
     GLTFLoader decodes exactly chunkLength bytes and JSON.parse rejects
     trailing NUL bytes ("Unexpected non-whitespace character after
     JSON"), so zero padding broke every load whose JSON length was not
     already a multiple of 4. */
  for (var jp = meta.length; jp < metaPadded; jp++) out[o + jp] = 0x20;
  o += metaPadded;
  d.setUint32(o, binPadded, true); o += 4;
  out[o++] = 0x42; out[o++] = 0x49; out[o++] = 0x4e; out[o++] = 0x00;
  doc.chunks.forEach(function (chunk) { out.set(chunk, o); o += chunk.length; });
  return out;
}
/* ================= per-disc / per-character reuse (speedup) =================
   Character-common data is read and parsed once per disc and then
   reused across outfit switches (user's speedup request,
   2026-12-08): a disc's file listing, executable bytes and AFS
   entry tables depend only on the disc, and a character's motion
   banks and wardrobe catalog depend only on the character — none
   of them change with the outfit, so re-reading and re-parsing
   them on every costume switch was pure overhead. The memos are
   in-memory only, keyed by the disc object itself (a newly
   registered ISO is a new Disc and starts cold), and hold only
   immutable results: AFS entry tables are read-only for every
   consumer, and a motion bank's one-clip decode cache is shared
   between sessions, which stays correct — it merely re-decodes
   when two sessions alternate slots. A failed load is evicted so
   the next attempt retries, exactly as an unmemoized call would. */
var discPromises = new WeakMap();
function discMemoPromise(disc, key, make) {
  var m = discPromises.get(disc);
  if (!m) { m = {}; discPromises.set(disc, m); }
  var p = m[key];
  if (p) return p;
  p = make();
  m[key] = p;
  p.catch(function () { if (m[key] === p) delete m[key]; });
  return p;
}
function discFiles(disc) {
  return discMemoPromise(disc, "files", function () { return disc.files(); });
}
function discExeBytes(disc, name) {
  return discMemoPromise(disc, "exe:" + name, function () {
    var ent = disc.root[name];
    if (!ent) err("ISOに必要な資産がありません (" + name + ")");
    return disc.read(ent[0], ent[1]);
  });
}
function discExecutable(disc) {
  return discMemoPromise(disc, "exeDefault", function () { return disc.executable(); });
}
function afsEntries(disc, start, size) {
  return discMemoPromise(disc, "afs:" + start + ":" + size, function () {
    return afsReadEntries(new ArchiveView(disc, start, size));
  });
}
/* DOAX character-common data, per disc + character: the verified
   executable, the wardrobe catalog, and the character's own assets
   (body, body companion, motion bank — assets 0 / 1 / 4). Only the
   outfit's own model / companion pair (assets 2 / 3) is read per
   outfit switch. */
var doaxCommonMemo = new WeakMap();
function doaxCharCommon(disc, key) {
  var perDisc = doaxCommonMemo.get(disc);
  if (!perDisc) { perDisc = {}; doaxCommonMemo.set(disc, perDisc); }
  var hit = perDisc[key];
  if (hit) return hit;
  var c0 = window.DOAX_ROSTER[key];
  var p = tagPromise("実行ファイルの検証", discExecutable(disc)).then(function (exe) {
    var catalog = step("衣装一覧の取得", function () { return wardrobeSuits(exe, c0.cid); });
    var expected = c0.files.map(function (f) { return { name: f.name, bytes: f.bytes, sha256: f.sha256 }; });
    var slots = [0, 1, 4];
    var ordinals = [c0.body, c0.body + 1, c0.motion];
    var common = {};
    var chain = Promise.resolve();
    slots.forEach(function (slot, i) {
      chain = chain.then(function () {
        return tagPromise("資産の読み込み: " + expected[slot].name, disc.member("datadvd.afs", ordinals[i], expected[slot]))
          .then(function (b) { common[slot] = b; });
      });
    });
    return chain.then(function () { return { exe: exe, catalog: catalog, assets: common }; });
  });
  perDisc[key] = p;
  p.catch(function () { if (perDisc[key] === p) delete perDisc[key]; });
  return p;
}
function readCharacter(disc, key, outfitId) {
  outfitId = outfitId === undefined ? -1 : outfitId;
  return doaxCharCommon(disc, key).then(function (commonData) {
    var exe = commonData.exe, catalog = commonData.catalog;
    var c0 = window.DOAX_ROSTER[key];
    if (outfitId < 0) {
      outfitId = Number(Object.keys(catalog).find(function (i) { return catalog[i].model === c0.suit; }));
    }
    if (!(outfitId in catalog)) err("このキャラクターに登録されていない衣装です。");
    var outfit = catalog[outfitId];
    var expected = c0.files.map(function (f) { return { name: f.name, bytes: f.bytes, sha256: f.sha256 }; });
    if (outfit.model !== c0.suit) {
      var manifest = window.DOAX_OUTFIT_HASHES;
      [[2, outfit.model], [3, outfit.cat]].forEach(function (pr) {
        var entry = manifest[String(pr[1])];
        expected[pr[0]] = { bytes: entry[0], sha256: entry[1], name: "datahdd.afs #" + pr[1] };
      });
    }
    var assets = [commonData.assets[0], commonData.assets[1], null, null, commonData.assets[4]];
    var chain = Promise.resolve();
    [2, 3].forEach(function (slot) {
      chain = chain.then(function () {
        return tagPromise("資産の読み込み: " + expected[slot].name, disc.member("datahdd.afs", slot === 2 ? outfit.model : outfit.cat, expected[slot]))
          .then(function (b) { assets[slot] = b; });
      });
    });
    return chain.then(function () {
      var c = Object.assign({}, c0, { suit: outfit.model, title: outfit.title, outfit_id: outfitId,
        outfits: Object.keys(catalog).map(function (i) { return [Number(i), catalog[i].title]; }) });
      return [exe, c, assets];
    });
  });
}

/* ================= playback.py (DOAX session; save-path baking) ================= */
var HEAD_HAIR_SLOTS = {
  hitomi: [0, 1, 2, 3, 4, 8, 12, 16, 20, 24].concat(range(10).map(function (i) { return i + 28; })),
  ayane: range(15).concat([16, 17]),
  kasumi: range(13), tina: range(13), christie: range(11),
  helena: HelenaHair.head_slots
};
function clipCatalog(bank) {
  var seen = {}, result = {};
  var slots = munpack(bank, 0, "1000I");
  slots.forEach(function (p, slot) {
    if (!p || seen[p]) return;
    seen[p] = true;
    /* Probe only spans that can hold a whole clip header (4 + 60*4 = 244
       bytes), mirroring parseClip's span rules. The bank table can carry
       offsets that fail that test; reading the 56-word track table at
       such an offset used to run past the end of the bank and surface as
       a raw DataView RangeError while loading the character. */
    if (p < 4004 || p + 244 > bank.length) return;
    var hc = munpack(bank, p, "HH"), count = hc[0], channels = hc[1];
    if (count && channels === 60) {
      var ptrs = munpack(bank, p + 4, "56I");
      if (ptrs.every(function (v) { return v !== 0; })) result[slot] = count;
    }
  });
  return result;
}
function DoaxSession(exe, char, assets) {
  this.exe = exe; this.char = char; this.assets = assets;
  var self = this;
  step("モデルの準備", function () {
    self.rig = new Rig(exe);
    self.prepared = self.rig.prepare(char);
  });
  this.catalog = step("モーション一覧の走査", function () { return clipCatalog(assets[4]); });
  this.clipSlot = null; this.clip = null;
  var body = assets[0], cat = assets[1], suit = assets[2], suitCat = assets[3];
  var bodyBindings = step("体の形状バインディング", function () { return chestBindings(body, cat, true); });
  var suitBindings = step("衣装の形状バインディング", function () { return chestBindings(suit, suitCat, false); });
  this.bindings = [bodyBindings, suitBindings];
  this.eyelids = step("まぶたのバインディング", function () { return eyelidBindings(body, cat); });
  var eyelidKeys = Object.keys(this.eyelids);
  if (eyelidKeys.length !== 1 || eyelidKeys.some(function (k) { return k in bodyBindings; }))
    err("Unexpected eye binding in this character");
  this.blinks = step("まばたきの読み込み", function () { return eyeScripts(self.rig); });
  this.splitHeadSkin = charKeyOf(char) in HEAD_HAIR_SLOTS;
  var key = charKeyOf(char);
  this.hair = null;
  this.hair = step("髪の読み込み", function () {
    if (key === "helena") return new HelenaHair(body, cat);
    if (key === "leifang") return new HeadHair(body, readStrands(body, cat, range(6), 0xfffe, 2, 1));
    if (self.splitHeadSkin) return new HeadHair(body, readStrands(body, cat, HEAD_HAIR_SLOTS[key], 0xfffe, 2, 1), true);
    return null;
  });
  this.costume = step("衣装の揺れ読み込み", function () { return garmentStrands(suit, suitCat, char.outfit_id, key); });
  /* Beach cloth (doax_cloth.py) for the CLOTH_OUTFITS wardrobe entries:
     a failing cloth parse disables the cloth only, never the load. Its
     vertices leave the suit's chest-shape bindings, as in playback.py,
     because the cloth simulation owns them. */
  this.cloth = null;
  if (DOAX_CLOTH_OUTFITS[char.outfit_id]) {
    try {
      this.cloth = new BeachCloth(suit, suitCat);
      var clothBinding = this.bindings[1][this.cloth.obj];
      if (clothBinding) {
        var cloth = this.cloth;
        Object.keys(cloth.vertexParticles).forEach(function (v) {
          delete clothBinding[cloth.stream + cloth.stride * Number(v)];
        });
      }
    } catch (e) { this.cloth = null; }
  }
  this.hairNodes = this.hair ? this.hair.strands.reduce(function (s, x) { return s + x.nodes.length; }, 0) : 0;
  this.strands = (this.hair ? this.hair.strands : []).concat(this.costume ? this.costume.strands : []);
  this.timeline = null; this.strandTimeline = null;
}
function charKeyOf(char) {
  var roster = window.DOAX_ROSTER;
  for (var k in roster) if (roster[k] === char || (roster[k].stem === char.stem && roster[k].cid === char.cid)) return k;
  return char.stem;
}
DoaxSession.prototype.selectClip = function (slot) {
  if (!(slot in this.catalog)) err("Unsupported motion slot");
  if (slot !== this.clipSlot) {
    this.clip = parseClip(this.assets[4], slot);
    this.clipSlot = slot;
    if (this.cloth) this.cloth.reset();
    this.timeline = new ChestTimeline(this.rig, this.prepared, this.clip);
    if (this.strands.length) this.strandTimeline = new StrandTimeline(this.strands);
  }
};
DoaxSession.prototype.chestWeight = function (slot, tick) { this.selectClip(slot); return this.timeline.at(tick); };
DoaxSession.prototype.strandFrames = function (tick, world) {
  var self = this;
  var links = this.strandTimeline.at(tick, function (frame) { return Rig.evaluate(self.prepared, self.clip, frame); }, world);
  if (this.hair instanceof HelenaHair) this.hair.clear_body(links.slice(0, this.hairNodes), world);
  return links;
};
/* Bake one frame exactly like Playback.save(): strand/cloth positions are
   written into the model bytes, then exporter.convert poses the result. */
DoaxSession.prototype.bakeFrame = function (slot, tick, blink, collect) {
  var bindings = this.bindings, eyelids = this.eyelids;
  var self = this;
  var weight = step("モーションの解析", function () { return self.chestWeight(slot, tick); });
  var body = this.assets[0], suit = this.assets[2];
  var world = null, links = null;
  if (this.strands.length || this.cloth) {
    step("髪・衣装のベイク", function () {
      world = Rig.evaluate(self.prepared, self.clip, tick);
      if (self.strands.length) {
        links = self.strandFrames(tick, world);
        if (self.hair) body = self.hair.bake(body, links.slice(0, self.hairNodes));
        if (self.costume) suit = self.costume.bake(suit, links.slice(self.hairNodes));
      }
      if (self.cloth) {
        var points = self.cloth.at(tick, function (frame) { return Rig.evaluate(self.prepared, self.clip, frame); }, world);
        suit = self.cloth.bakeFrame(suit, points);
      }
    });
  }
  var draws = this.costume ? this.costume.draws_at(tick, weight) : [];
  if (this.costume && this.costume.rigid_draws.length) {
    var matrices = this.costume.rigid_at(links.slice(this.hairNodes), world, weight);
    draws = draws.concat(this.costume.rigid_draws.map(function (draw, i) {
      return Object.assign({}, draw, { matrix: matrices[i] });
    }));
  }
  var character = Object.assign({}, this.char, { slot: slot, tick: tick });
  if (collect) return step("モデル変換", function () { return bakeCollect(self, character, body, suit, draws, weight, blink); });
  return tagPromise("モデル変換", convertGlb(this.exe, character, body, this.assets[1], suit, this.assets[3], this.assets[4],
    { chestBindings: bindings, chestWeight: weight, eyelids: eyelids, blink: blink, attachments: draws }));
};
function bakeCollect(self, character, body, suit, draws, weight, blink) {
  /* Live viewport path: same math as convert(), returning posed arrays. */
  var bindings = self.bindings, eyelids = self.eyelids;
  var rig = self.rig;
  var solved = rig.solve(character, self.assets[4]);
  var offsets = solved[0], worlds = solved[1];
  var bent = bend(body, self.assets[1], worlds);
  var bodyDraws = companionDraws(self.assets[1])[0].concat(bent[1]);
  var suitResult = companionDraws(self.assets[3]);
  if (suitResult[1].length) err("未対応の衣装描画コマンドです。");
  var attachments = draws;
  if (attachments.length && character.tick === 0) {
    attachments = attachments.map(function (draw) {
      return ("matrix" in draw) ? draw : Object.assign({}, draw, { seed_scale: SEED_SCALE });
    });
  }
  var out = [];
  addPart(null, character.stem, bent[0], bodyDraws, rig, offsets, worlds, bindings[0], weight, eyelids, blink, out);
  addPart(null, character.title, suit, suitResult[0].concat(attachments), rig, offsets, worlds, bindings[1], weight, null, 0, out);
  return out;
}


/* ================= fighting titles: tools/doa2u_head.py (restore_member) ================= */
function MT19937(state) { this.state = state; this.index = 624; }
MT19937.prototype.next32 = function () {
  if (this.index >= 624) {
    var s = this.state;
    for (var i = 0; i < 624; i++) {
      var y = ((s[i] & 0x80000000) | (s[(i + 1) % 624] & 0x7fffffff)) >>> 0;
      s[i] = (s[(i + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0)) >>> 0;
    }
    this.index = 0;
  }
  var y = this.state[this.index++];
  y ^= y >>> 11;
  y ^= (y << 7) & 0x9d2c5680;
  y ^= (y << 15) & 0xefc60000;
  y ^= y >>> 18;
  return y >>> 0;
};
function restoreMember(data, companion) {
  var start = companion ? 20 : 12;
  if (data.length < start) err("Truncated costume member");
  var d = DV(data), tag = u32(d, 0), size = u32(d, 4), header = u32(d, 8), count, magic;
  if (companion) {
    var sections = munpack(data, 4, "4I");
    count = 0;
    for (var i = sections.length - 1; i >= 0; i--) if (sections[i]) { count = sections[i]; break; }
    if (size !== 20 || count < 20) err("Invalid Kasumi CAT sections");
    magic = 0x20;
  } else {
    if (size !== data.length || !(start <= header && header <= size)) err("Invalid XPR size");
    count = size - start;
    magic = 0x30525058;
  }
  if (start + count > data.length) err("Costume data span outside file");
  if (tag === magic) return data;
  var state = [((tag ^ magic) >>> 0)];
  for (var j = 1; j < 624; j++) {
    var previous = state[j - 1];
    state.push((Math.imul(1812433253, previous ^ (previous >>> 30)) + j) >>> 0);
  }
  var mt = new MT19937(state);
  var out = new Uint8Array(data), od = DV(out);
  od.setUint32(0, magic, true);
  for (var pos = start; pos < start + count - 3; pos += 4) {
    var word = u32(d, pos);
    var mask = (mt.next32() + 0x31415926) >>> 0;
    od.setUint32(pos, (word ^ mask) >>> 0, true);
  }
  return out;
}

/* ================= fighting titles: tools/fighting_costumes.py ================= */
function rigBytesAt(rig, va, count) {
  for (var i = 0; i < rig.sections.length; i++) {
    var s = rig.sections[i], start = s[1], memSize = s[2], offset = s[3], diskSize = s[4];
    if (start <= va && va + count <= start + memSize) {
      if (va + count > start + diskSize) return null;
      return rig.data.subarray(offset + va - start, offset + va - start + count);
    }
  }
  err("Invalid costume table address 0x" + va.toString(16));
}
function kasumiPairs(archives) {
  var result = {};
  ["doa2/datahdd2.afs", "doa2/datadvd.afs"].forEach(function (archive) {
    var members = archives[archive] || {};
    Object.keys(members).forEach(function (key) {
      var index = Number(key), name = members[key].name.toLowerCase();
      if (name.length !== 9 || name.indexOf("kas") !== 0 || name.slice(-4) !== ".xpr") return;
      var suffix = name.slice(3, 5);
      if (!/^[0-9]+$/.test(suffix)) return;
      var next = members[index + 1];
      if (!next || next.name.toLowerCase() !== name.slice(0, 5) + ".cat") return;
      var id = parseInt(suffix, 10);
      (result[id] = result[id] || []).push({ archive: archive, xpr: index, cat: index + 1 });
    });
  });
  return result;
}
function ultimatePair(rig, select, costume) {
  var table = rig.word(rig.pos(0x693b54 + 8 * select));
  var pair = munpack(rig.data, rig.pos(table + 4 * costume), "2H");
  function member(fileId) {
    var p = rig.pos(0x69f120 + 4 * fileId), d = DV(rig.data);
    return [d.getUint8(p), u16(d, p + 2)];
  }
  var model = member(pair[0]), companion = member(pair[1]);
  if (model[0] !== companion[0] || (model[0] !== 0 && model[0] !== 2)) err("Unexpected Disc 2 costume archive");
  return [model[0] === 0 ? "doa2/datadvd.afs" : "doa2/datahdd2.afs", model[1], companion[1]];
}
function fightingWardrobe(rig, archives, edition, onlySelect) {
  var selects, counts, groups, ids, widths;
  if (edition === "DOA3 Japan 3.1") { selects = 25; counts = 0x29c660; groups = 0x29c70c; ids = 0x29c728; widths = 0x29c790; }
  else if (edition === "DOA2 Ultimate Disc 2") { selects = 29; counts = 0x6e0ee8; groups = 0x6e0f08; ids = 0x6e0f28; widths = 0x6e0fa0; }
  else err("Unknown costume tables for this executable");
  var candidates = edition === "DOA2 Ultimate Disc 2" ? kasumiPairs(archives) : {};
  var catalog = [];
  if (onlySelect !== null && onlySelect !== undefined && !(0 <= onlySelect && onlySelect < selects)) err("Invalid fighter selection");
  var selected = onlySelect === null || onlySelect === undefined ? range(selects) : [onlySelect];
  selected.forEach(function (select) {
    var count = rig.data[rig.pos(counts + select)];
    var groupCount = rig.data[rig.pos(groups + select)];
    if (!groupCount) return;
    var shape = rigBytesAt(rig, rig.word(rig.pos(widths + 4 * select)), groupCount);
    var entry = { select: select, widths: null, variants: [] };
    catalog.push(entry);
    if (shape === null) { entry.unresolved = "Row widths have no file-backed bytes"; return; }
    entry.widths = Array.from(shape);
    var sumShape = entry.widths.reduce(function (a, b) { return a + b; }, 0);
    var values = rigBytesAt(rig, rig.word(rig.pos(ids + 4 * select)), Math.min(count, sumShape));
    if (values === null) { entry.unresolved = "ID table has no file-backed bytes"; return; }
    var position = 0;
    entry.widths.forEach(function (width, row) {
      for (var column = 0; column < width; column++) {
        if (position >= count) continue;
        var costume = values[position]; position += 1;
        var variant = { row: row, column: column, costume: costume };
        entry.variants.push(variant);
        if (edition === "DOA3 Japan 3.1") {
          if (costume >= 0x40) err("Expected a disc costume ID");
          var table = rig.pos(0x301640 + 10 * (25 * costume + select)), td = DV(rig.data);
          var cat = u16(td, table), xpr = u16(td, table + 2);
          var members = archives["loadfile.afs"];
          var names = [xpr, cat].map(function (ix) { var mm = members[ix]; return mm ? mm.name : ""; });
          if (names[0].toLowerCase().slice(-4) !== ".xpr" || names[1].toLowerCase() !== names[0].slice(0, -4).toLowerCase() + ".cat")
            err("Costume " + select + "/" + costume + " has unexpected asset references");
          variant.archive = "loadfile.afs"; variant.xpr = xpr; variant.cat = cat; variant.stem = names[0].slice(0, -4);
        } else if ([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 21, 24].indexOf(select) >= 0) {
          var pr = ultimatePair(rig, select, costume);
          var member = (archives[pr[0]] || {})[pr[1]];
          variant.archive = pr[0]; variant.xpr = pr[1]; variant.cat = pr[2];
          variant.stem = member ? member.name.slice(0, -4) : "";
          if (select === 5) variant.filename_candidates = candidates[costume] || [];
        }
      }
    });
    if (sumShape > count) entry.fallback_columns = sumShape - count;
    if (edition === "DOA3 Japan 3.1" && (select === 5 || select === 14)) {
      /* kas10 / kor07: menu-external costumes. The executable's
         costume-ID table — the same 0x301640 table the menu entries
         above resolve through — registers a real model pair for
         Kasumi costume 10 and Hitomi costume 7, but the menu ID
         tables never list either, so no wardrobe row reaches them.
         Append each as one more costume at the very end of its
         character's list, resolved through that same table and
         held to the same name check as a menu entry; the deleted
         placeholder IDs (Kasumi 9 / Hitomi 8) resolve to dmy.bin
         there and are not appended. kas10's hair is the loose
         style — its CAT carries 16 head strands, the loose style's
         count (kas00 / kas06), against the ponytail's 11 and the
         braid's 9 — so its column is 2, the loose-hair column;
         Hitomi's rows do not select hair, so kor07 takes column 0.
         Both CATs use the variant descriptor layout rigidDraws
         now accepts. */
      var hiddenCostume = select === 5 ? 10 : 7;
      var hiddenTable = rig.pos(0x301640 + 10 * (25 * hiddenCostume + select)), hiddenD = DV(rig.data);
      var hiddenCat = u16(hiddenD, hiddenTable), hiddenXpr = u16(hiddenD, hiddenTable + 2);
      var hiddenMembers = archives["loadfile.afs"] || {};
      var hiddenNames = [hiddenXpr, hiddenCat].map(function (ix) { var mm = hiddenMembers[ix]; return mm ? mm.name : ""; });
      if (hiddenNames[0].toLowerCase().slice(-4) === ".xpr" && hiddenNames[1].toLowerCase() === hiddenNames[0].slice(0, -4).toLowerCase() + ".cat")
        entry.variants.push({ row: entry.widths.length, column: select === 5 ? 2 : 0, costume: hiddenCostume,
          archive: "loadfile.afs", xpr: hiddenXpr, cat: hiddenCat, stem: hiddenNames[0].slice(0, -4) });
    }
    if (edition === "DOA2 Ultimate Disc 2" && select === 5) {
      /* hks00: Kasumi's unclothed body model (datadvd.afs entries
         186/187; XBE file IDs 692/693). The executable registers it
         only under the story/demo selector 27, costume 0 — it is in
         no playable character's costume table — so append it to
         Kasumi's list as one more costume at the very end. Outfit
         id 80 sits past her real catalog (0..79), and the row is
         one past her last wardrobe row, so the grouped picker shows
         it as its own final costume and every existing costume
         keeps its id, order and saved state. */
      entry.variants.push({ row: entry.widths.length, column: 0, costume: 80,
        archive: "doa2/datadvd.afs", xpr: 186, cat: 187, stem: "hks00" });
    }
  });
  return catalog;
}

/* ================= fighting titles: tools/doa3_motion.py (banks and clips) ================= */
function Disc2Segment(start, duration, constant, linear, quadratic, cubic) {
  this.start = start; this.duration = duration; this.constant = constant;
  this.linear = linear || 0; this.quadratic = quadratic || 0; this.cubic = cubic || 0;
}
Disc2Segment.prototype.sample = function (tick) {
  var t = tick - this.start;
  var value = f32(f32(this.cubic * t) + this.quadratic);
  value = f32(f32(value * t) + this.linear);
  return f32(f32(value * t) + this.constant);
};
function disc2Segment(tick, duration, first, last, kind, data, pos) {
  var difference = f32(last - first), secant = f32(difference / duration);
  if (kind === 1) return new Disc2Segment(tick, duration, first, secant);
  if (kind === 2) {
    var curvature = DV(data).getInt16(pos + 4, true) / 32768;
    return new Disc2Segment(tick, duration, first, f32(secant + f32(curvature * duration)), -curvature);
  }
  var left, right, d = DV(data);
  if (kind === 0) {
    var a = u16(d, pos + 4), hiA = d.getInt8(pos + 6), hiB = d.getInt8(pos + 7), b = u16(d, pos + 8);
    var scale = f32(1e-6);
    left = f32((hiA * 65536 + a) * scale); right = f32((hiB * 65536 + b) * scale);
  } else {
    left = d.getInt16(pos + 4, true) / 131072; right = d.getInt16(pos + 6, true) / 131072;
  }
  var inv = f32(1 / duration), slope = f32(difference * inv);
  var quadratic = f32(f32(f32(3 * slope) - f32(2 * left + right)) * inv);
  var cubic = f32(f32(f32(left + right) - f32(2 * slope)) / (duration * duration));
  return new Disc2Segment(tick, duration, first, left, quadratic, cubic);
}
function scalarTrackFighting(data, ultimate) {
  var tick = 0, pos = 0, segments = [], d = DV(data);
  while (pos + 4 <= data.length) {
    var header = d.getInt16(pos, true), low = d.getUint16(pos + 2, true);
    var duration = (header >> 2) & 1023;
    var encoded = ((header >> 12) << 16) + low;
    var value = ultimate ? f32(encoded * f32(0.0001)) : encoded * 0.0001;
    if ((header & 0xfff) === 0) {
      var remaining = data.length - pos;
      if (remaining !== 4 && remaining !== 6) err("Unexpected bytes beyond MOT track terminator");
      segments.push(ultimate ? new Disc2Segment(tick, 0, value) : new Segment(tick, 0, value, value));
      return segments;
    }
    var kind = header & 3;
    var end = pos + [10, 4, 6, 8][kind];
    if (!duration || end + 4 > data.length) err("Invalid MOT key duration or span");
    var nextHeader = d.getInt16(end, true), nextLow = d.getUint16(end + 2, true);
    var nextEncoded = ((nextHeader >> 12) << 16) + nextLow;
    if (ultimate) {
      var nextValue = f32(nextEncoded * f32(0.0001));
      segments.push(disc2Segment(tick, duration, value, nextValue, kind, data, pos));
      tick += duration; pos = end; continue;
    }
    var nextValue2 = nextEncoded * 0.0001, startSlope = 0, endSlope = 0;
    if (kind === 0) {
      var a2 = u16(d, pos + 4), hiA2 = d.getInt8(pos + 6), hiB2 = d.getInt8(pos + 7), b2 = u16(d, pos + 8);
      startSlope = (hiA2 * 65536 + a2) * 1e-6; endSlope = (hiB2 * 65536 + b2) * 1e-6;
    } else if (kind === 2) {
      var curvature2 = d.getInt16(pos + 4, true);
      var secant2 = (nextValue2 - value) / duration;
      var change = curvature2 * duration / 32768;
      startSlope = secant2 + change; endSlope = secant2 - change;
    } else if (kind === 3) {
      startSlope = d.getInt16(pos + 4, true) / 131072; endSlope = d.getInt16(pos + 6, true) / 131072;
    }
    segments.push(new Segment(tick, duration, value, nextValue2, startSlope, endSlope, kind === 1));
    tick += duration; pos = end;
  }
  err("Missing MOT track terminator");
}
function motionDirectory(bank) {
  var directory = [], terminated = false, d = DV(bank);
  for (var at = 0; at < bank.length - 3; at += 4) {
    var word = u32(d, at);
    if (!word) { terminated = true; break; }
    if (word < at + 4 || word > bank.length - 176) err("Invalid personal MOT directory");
    directory.push(word);
  }
  if (!terminated) err("Unterminated personal MOT directory");
  var start = 4 * (directory.length + 1);
  if (!directory.length || Math.min.apply(null, directory) < start) err("Invalid personal MOT directory");
  var ordered = Array.from(new Set(directory)).sort(function (a, b) { return a - b; });
  var previous = {};
  ordered.forEach(function (table, i) { previous[table] = i === 0 ? start : ordered[i - 1] + 176; });
  return [directory, previous];
}
function trackLayout(bank, table, previous, ultimate) {
  var tracks = munpack(bank, table, "44I");
  var boundaries = Array.from(new Set(tracks)).sort(function (a, b) { return a - b; });
  var packedRoot = ultimate && boundaries.length === 42 && tracks[3] === tracks[4] && tracks[4] === tracks[5];
  if ((boundaries.length !== 44 && !packedRoot) || boundaries[0] < previous || boundaries[boundaries.length - 1] + 4 > table)
    err("Unsupported scalar track table");
  var ends = {};
  boundaries.forEach(function (b, i) { ends[b] = i + 1 < boundaries.length ? boundaries[i + 1] : table; });
  return [tracks, ends, packedRoot];
}
function FightingClip(count, tracks, rotations) {
  this.count = count; this.tracks = tracks; this.rotations = rotations || null;
}
FightingClip.prototype.sample = function (tick) {
  if (!Number.isInteger(tick) || !(0 <= tick && tick < this.count)) err("Tick must be an integer within the clip");
  var pose = this.tracks.map(function (track) { return track ? Clip.sampleTrack(track, tick) : 0; });
  if (this.rotations) {
    var rot = this.rotations[tick];
    for (var i = 0; i < 3; i++) pose[3 + i] = { packedUnits: rot[i], radians: rot[i] * (Math.PI * 2 / 65536) };
  }
  return pose;
};
function decodeFightingClip(bank, table, previous, ultimate) {
  var tl = trackLayout(bank, table, previous, ultimate), tracks = tl[0], ends = tl[1], packedRoot = tl[2];
  var parsed = tracks.map(function (start, i) {
    if (packedRoot && i >= 3 && i <= 5) return null;
    return scalarTrackFighting(bank.subarray(start, ends[start]), ultimate);
  });
  var durations = {};
  parsed.forEach(function (track) { if (track) durations[track[track.length - 1].start] = true; });
  var keys = Object.keys(durations);
  if (keys.length !== 1) err("Inconsistent personal motion track durations");
  var count = 1 + Number(keys[0]);
  if (packedRoot) {
    var start = tracks[3], size = count * 6;
    if (ends[start] - start !== ((size + 3) & ~3)) err("Invalid packed DOA2U rotation span");
    var rotations = [];
    for (var i = 0; i < count; i++) rotations.push(munpack(bank, start + i * 6, "3H"));
    return new FightingClip(count, parsed, rotations);
  }
  return new FightingClip(count, parsed, null);
}
function PersonalMotionBank(data, ultimate, keepAliases) {
  this.data = data; this.ultimate = ultimate;
  var md = motionDirectory(data);
  this.previous = md[1];
  this.tables = {}; this.frameCounts = {};
  var seen = {}, self = this;
  var keep = keepAliases === undefined ? [0, 1, 12, 60, 61] : keepAliases;
  md[0].forEach(function (table, slot) {
    if ((table in seen) && keep.indexOf(slot) < 0) return;
    seen[table] = true;
    var tl = trackLayout(data, table, self.previous[table], ultimate);
    var root = tl[0][0];
    var channel = scalarTrackFighting(data.subarray(root, tl[1][root]), ultimate);
    self.frameCounts[slot] = channel[channel.length - 1].start + 1;
    self.tables[slot] = table;
  });
  this.activeTable = null; this.activeClip = null;
}
PersonalMotionBank.prototype.getClip = function (slot) {
  var table = this.tables[slot];
  if (table === undefined) err("Invalid personal MOT slot");
  if (table !== this.activeTable) {
    var clip = decodeFightingClip(this.data, table, this.previous[table], this.ultimate);
    if (clip.count !== this.frameCounts[slot]) err("Inconsistent indexed MOT duration");
    this.activeTable = table; this.activeClip = clip;
  }
  return this.activeClip;
};
var FIGHT_COMMON_BASE = 0x2000;
/* Horizontal root travel of one personal clip, in meters: the
   largest distance the root channel's (pose[0], pose[2]) reaches
   from its first-frame value across the whole clip. Computed from
   the two root tracks alone, without decoding the full clip. The
   motion picker marks DOA3 personal motions that travel at least
   0.5 m with this value, so the motions where the DOA3 target-frame
   fix is visible can be picked out at a glance. */
function clipRootTravel(bank, table) {
  var tl = trackLayout(bank.data, table, bank.previous[table], bank.ultimate);
  var tracks = tl[0], ends = tl[1];
  function channel(index) {
    var start = tracks[index];
    return scalarTrackFighting(bank.data.subarray(start, ends[start]), bank.ultimate);
  }
  var xs = channel(0), zs = channel(2);
  var count = xs[xs.length - 1].start + 1;
  var x0 = Clip.sampleTrack(xs, 0), z0 = Clip.sampleTrack(zs, 0), best = 0;
  for (var tick = 1; tick < count; tick++) {
    var dx = Clip.sampleTrack(xs, tick) - x0, dz = Clip.sampleTrack(zs, tick) - z0;
    var d2 = dx * dx + dz * dz;
    if (d2 > best) best = d2;
  }
  return Math.sqrt(best);
}
function FighterMotions(personal, common) {
  this.personal = personal; this.common = common || null;
  this.frameCounts = {};
  this.rootTravel = {};
  var self = this;
  Object.keys(personal.frameCounts).forEach(function (k) { self.frameCounts[k] = personal.frameCounts[k]; });
  if (common) Object.keys(common.frameCounts).forEach(function (k) { self.frameCounts[FIGHT_COMMON_BASE + Number(k)] = common.frameCounts[k]; });
  /* DOA3 personal motions only (DOA2U banks are `ultimate` and keep
     an empty map): the per-slot horizontal root travel, shared by
     the slots that alias one table. */
  if (!personal.ultimate) {
    var byTable = {};
    Object.keys(personal.tables).forEach(function (k) {
      var table = personal.tables[k];
      if (!(table in byTable)) byTable[table] = clipRootTravel(personal, table);
      self.rootTravel[k] = byTable[table];
    });
  }
}
FighterMotions.prototype.getClip = function (key) {
  if (key >= FIGHT_COMMON_BASE && this.common) return this.common.getClip(key - FIGHT_COMMON_BASE);
  return this.personal.getClip(key);
};
var PERSONAL_BANKS = { ein: "karate", leon: "bayman", hitomi: "koryu", hayate: "ninja", brad: "suiken", christie: "gokei", bayman: "sambo" };
function personalBankName(fighter) { return (PERSONAL_BANKS[fighter] || fighter) + ".mot"; }
function personalBankEntries(entries, ultimate) {
  var byName = {};
  entries.forEach(function (entry, i) {
    var name = entry.name.toLowerCase();
    if (name.slice(-4) === ".mot") (byName[name] = byName[name] || []).push(i);
  });
  var banks = {};
  Object.keys(byName).forEach(function (name) {
    var matches = byName[name];
    if (matches.length > 1 && !ultimate) {
      matches = matches.filter(function (i) { return i && entries[i - 1].name.toLowerCase() === name.slice(0, -4) + ".bin"; });
    }
    if (matches.length === 1 && entries[matches[0]].size >= 176) banks[name] = matches[0];
  });
  return banks;
}

/* ================= fighting titles: app doa2u_pose.py ================= */
var ANGLE_UNITS = f32(65536 / (Math.PI * 2));
var RADIANS_PER_UNIT = f32(Math.PI * 2 / 65536);
function motionAngle(radians) {
  if (radians && typeof radians === "object") return radians.packedUnits;
  return Math.trunc(f32(f32(radians) * ANGLE_UNITS));
}
function sineCosineUnits(units) {
  var wrapped = units & 0xffff;
  var quadrant = Math.floor(wrapped / 16384), index = wrapped % 16384;
  var a = index * RADIANS_PER_UNIT;
  var s = f32(Math.sin(a)), c = f32(Math.cos(a));
  return [[s, c], [c, -s], [-s, -c], [-c, s]][quadrant];
}
function rotateUnits(matrix, axis, units, costumeAxes) {
  var sc = costumeAxes ? sineCosine(f32(units * HALF_PI)) : sineCosineUnits(units);
  var s = sc[0], c = sc[1];
  var a = ((axis + 1) % 3) * 4, b = ((axis + 2) % 3) * 4;
  var result = matrix.slice();
  for (var i = 0; i < 3; i++) {
    var x = matrix[a + i], y = matrix[b + i];
    result[a + i] = f32(f32(c * x) + f32(s * y));
    result[b + i] = f32(f32(c * y) - f32(s * x));
  }
  return result;
}
function orientUnits(matrix, angles, costumeAxes) {
  [2, 1, 0].forEach(function (axis) { matrix = rotateUnits(matrix, axis, angles[axis], costumeAxes); });
  return matrix;
}
function moveMatrix(matrix, xyz) {
  var result = matrix.slice();
  for (var i = 0; i < 3; i++) {
    var x = f32(xyz[0] * matrix[i]), y = f32(xyz[1] * matrix[4 + i]), z = f32(xyz[2] * matrix[8 + i]);
    result[12 + i] = f32(f32(f32(x + y) + z) + matrix[12 + i]);
  }
  return result;
}
function atanRadians(y, x) {
  if (x === 0 && y === 0) return 0;
  var ratio;
  if (x) ratio = f32(y / x);
  else ratio = (y * (Object.is(x, -0) ? -1 : 1)) < 0 ? -Infinity : Infinity;
  var t = Math.abs(ratio) <= 1 ? ratio : f32(1 / ratio);
  var square = f32(t * t);
  var divisor = f32(square + 1.2797564268112183);
  [[-0.09164611995220184, 2.1972169876098633], [-1.395694613456726, 6.819306373596191], [-94.39392852783203, 28.2052059173584]].forEach(function (pr) {
    divisor = f32(f32(f32(1 / divisor) * pr[0]) + f32(square + pr[1]));
  });
  var angle = f32(f32(t * 12.888382911682129) * f32(1 / divisor));
  if (Math.abs(ratio) > 1) angle = f32((ratio < 0 ? -1 : 1) * f32(Math.PI / 2) - angle);
  if (x < 0 || Object.is(x, -0)) angle = f32(angle + ((y < 0 || Object.is(y, -0)) ? -1 : 1) * f32(Math.PI));
  return angle;
}
function fgNormalized(v, length) {
  var x = f32(v[0] * v[0]), y = f32(v[1] * v[1]), z = f32(v[2] * v[2]);
  var squared = f32(f32(x + y) + z);
  var factor = length * ultimateInverseLength(squared);
  return v.map(function (component) { return f32(component * factor); });
}
function squaredLength2(v) {
  var x = f32(v[0] * v[0]), y = f32(v[1] * v[1]), z = f32(v[2] * v[2]);
  return f32(f32(z + y) + x);
}
function limbLength(offset) {
  var squared = squaredLength2(offset);
  return f32(squared * ultimateInverseLength(squared));
}
/* A DOA2U CAT whose main-section descriptor table carries a kind-8
   entry holds its own skeleton offsets table (24 rows of 3f, the
   DOAX rig layout: spine 23 and neck 19 as real steps, shoulders
   16 / 20, toe tips 18 / 22) at base + value. Kasumi's demo body
   hks00 is the only such CAT in the catalog (scanned across all
   249 costumes): its palette recipes and stored vertices are
   authored against that table, while the XBE's per-select fighting
   table folds the spine / neck / shoulder steps into offsets 0 / 1
   / 8 and zeroes 16 / 19 / 20 / 23 / 18 / 22 — evaluating hks00
   with the fighting table leaves every upper-body skin piece
   centimetres away from the part it sews to. Returns the table, or
   null when the CAT carries none (every regular costume). The
   signature checks (finite bounded rows; the root rows 2 and 15
   exactly zero, as in every known rig table) keep any other
   kind-8-shaped data from being read as a skeleton. */
function catSkeletonOffsets(cat) {
  if (cat.length < 32) return null;
  var hdr = munpack(cat, 0, "3I"), tag = hdr[0], base = hdr[1], end = hdr[2];
  if (tag !== 0x20 || !(20 <= base && base <= end - 12) || end > cat.length) return null;
  var d = DV(cat), at = null;
  for (var pos = base; pos < end - 7; pos += 8) {
    var value = u32(d, pos), kind = u32(d, pos + 4);
    if (kind === 0) break;
    if (kind === 8) { at = base + value; break; }
  }
  if (at === null || at + 24 * 16 > cat.length) return null;
  var offsets = [];
  for (var i = 0; i < 24; i++) {
    var row = munpack(cat, at + 16 * i, "3f");
    if (!row.every(function (v) { return isFinite(v) && Math.abs(v) <= 1; })) return null;
    offsets.push(row);
  }
  if (offsets[2].some(function (v) { return v !== 0; }) || offsets[15].some(function (v) { return v !== 0; })) return null;
  return offsets;
}
function fightPrepare(rig, select, skeletonOffsets) {
  if (select === undefined) select = 5;
  var offsets;
  if (skeletonOffsets) offsets = skeletonOffsets;
  else {
    var table = rig.word(rig.pos(0x6978e0 + 4 * select));
    offsets = [];
    for (var i = 0; i < 24; i++) offsets.push(munpack(rig.data, rig.pos(table + 16 * i), "3f"));
  }
  var limbs = [], d = DV(rig.data);
  for (var li = 0; li < 4; li++) {
    var p = rig.pos(0x699c20 + 11 * li);
    var end = d.getUint8(p), upper = d.getUint8(p + 1), lower = d.getUint8(p + 2), parent = d.getUint8(p + 3), negate = d.getUint8(p + 4);
    var quarters = [];
    for (var q = 0; q < 6; q++) quarters.push(d.getInt8(p + 5 + q));
    var p2 = rig.pos(0x699c50 + 3 * li);
    var target = d.getUint8(p2), rotation = d.getUint8(p2 + 1), pole = d.getUint8(p2 + 2);
    if (Math.max(end, upper, lower, parent) >= offsets.length || Math.max(target + 3, rotation + 3, pole + 2) > 44)
      err("Unsupported DOA2U limb descriptor");
    var a = limbLength(offsets[lower]), b = limbLength(offsets[end]);
    if (!(a > 0 && b > 0) || (negate !== 0 && negate !== 1)) err("Invalid DOA2U limb lengths or bend direction");
    limbs.push({ end: end, upper: upper, lower: lower, parent: parent, negateBend: !!negate, quarters: quarters,
      target: target, rotation: rotation, pole: pole, proximal: a, distal: b, squaredDifference: f32(a * a - b * b) });
  }
  /* prepared[2] marks the chained torso: the offsets in force are
     a CAT-carried skeleton table (catSkeletonOffsets), whose chain
     runs pelvis -> spine (23) -> chest (0) -> neck (19) -> head (1)
     instead of the fighting table's folded pelvis -> chest -> head.
     The limb lengths above derive from whichever table is in force,
     so a chained session's IK solves on its own rig's lengths, and
     its limb anchors (shoulders 16 / 20, pelvis 2) land where its
     skin expects them. */
  return [offsets, limbs, !!skeletonOffsets];
}
function fightTorso(pose, offsets, chained) {
  var pelvis = identity();
  pelvis[13] = f32(pose[1]);
  pelvis = orientUnits(pelvis, [motionAngle(pose[3]), motionAngle(pose[4]), motionAngle(pose[5])]);
  if (chained) {
    /* The fighting pose carries no spine / neck channels, so those
       steps are pure translations of the parent frame — the same
       placement fightDerivedBones gives bones 23 / 19 below, here
       inside the chain so the chest and head inherit them. */
    var spine = moveMatrix(pelvis, offsets[23]);
    var chestC = orientUnits(moveMatrix(spine, offsets[0]), [motionAngle(pose[6]), motionAngle(pose[7]), motionAngle(pose[8])]);
    var neck = moveMatrix(chestC, offsets[19]);
    var headC = orientUnits(moveMatrix(neck, offsets[1]), [motionAngle(pose[9]), motionAngle(pose[10]), motionAngle(pose[11])]);
    return [pelvis, chestC, headC];
  }
  var chest = orientUnits(moveMatrix(pelvis, offsets[0]), [motionAngle(pose[6]), motionAngle(pose[7]), motionAngle(pose[8])]);
  var head = orientUnits(moveMatrix(chest, offsets[1]), [motionAngle(pose[9]), motionAngle(pose[10]), motionAngle(pose[11])]);
  return [pelvis, chest, head];
}
function placeLimb(limb, offsets, pose, bones) {
  var origin = moveMatrix(bones[limb.parent], offsets[limb.upper]).slice(12, 15);
  var delta = [0, 1, 2].map(function (i) { return f32(pose[limb.target + i] - origin[i]); });
  var forward = fgNormalized(delta, 1);
  var sc1 = sineCosineUnits(motionAngle(pose[limb.pole])), sc2 = sineCosineUnits(motionAngle(pose[limb.pole + 1]));
  var sx = sc1[0], cx = sc1[1], sy = sc2[0], cy = sc2[1];
  var bendVec = [f32(cx * sy), -sx, f32(cx * cy)];
  var products = bendVec.map(function (x, i) { return f32(x * forward[i]); });
  var projection = f32(f32(products[2] + products[1]) + products[0]);
  var up = fgNormalized(bendVec.map(function (x, i) { return f32(x - f32(forward[i] * projection)); }), 1);
  var right = [];
  [[1, 2], [2, 0], [0, 1]].forEach(function (pr) {
    right.push(f32(f32(up[pr[0]] * forward[pr[1]]) - f32(up[pr[1]] * forward[pr[0]])));
  });
  var basis = right.concat([0], up, [0], forward, [0], origin, [1]);
  var squared = squaredLength2(delta);
  var distance = f32(squared * ultimateInverseLength(squared));
  if (!distance) err("Degenerate DOA2U limb target");
  function angle(side, correction) {
    var cosine = f32(f32(squared + correction) / f32(f32(2 * distance) * side));
    var units = Math.trunc(Math.acos(Math.min(1, Math.max(-1, cosine))) * ANGLE_UNITS);
    return limb.negateBend ? -units : units;
  }
  var alpha = angle(limb.proximal, limb.squaredDifference);
  var beta = angle(limb.distal, -limb.squaredDifference);
  basis = rotateUnits(basis, 1, alpha);
  bones[limb.upper] = orientUnits(basis, limb.quarters.slice(0, 3), true);
  basis = rotateUnits(moveMatrix(basis, [0, 0, limb.proximal]), 1, 32768 - alpha - beta);
  bones[limb.lower] = orientUnits(basis, limb.quarters.slice(3), true);
  var tip = identity();
  var tipPos = moveMatrix(basis, [0, 0, -limb.distal]);
  tip[12] = tipPos[12]; tip[13] = tipPos[13]; tip[14] = tipPos[14];
  bones[limb.end] = orientUnits(tip, [motionAngle(pose[limb.rotation]), motionAngle(pose[limb.rotation + 1]), motionAngle(pose[limb.rotation + 2])]);
}
function wristProduct(left, right) {
  var result = [];
  for (var row = 0; row < 4; row++) for (var column = 0; column < 4; column++) {
    var terms = [0, 1, 2, 3].map(function (k) { return f32(left[4 * row + k] * right[4 * k + column]); });
    result.push(f32(f32(f32(terms[0] + terms[1]) + terms[2]) + terms[3]));
  }
  return result;
}
function wristAxisRotation(axis, sine, cosine, factor, symmetric) {
  var matrix = identity();
  for (var row = 0; row < 3; row++) for (var column = 0; column < 3; column++) {
    var first = row, second = column;
    if (symmetric && row < column) { first = column; second = row; }
    var product = f32(f32(factor * axis[first]) * axis[second]);
    matrix[4 * row + column] = row === column ? f32(product + cosine) : product;
  }
  for (var i = 0; i < 3; i++) {
    var a = (i + 1) % 3, b = (i + 2) % 3;
    var component = f32(sine * axis[i]);
    matrix[4 * a + b] = f32(matrix[4 * a + b] + component);
    matrix[4 * b + a] = f32(matrix[4 * b + a] - component);
  }
  return matrix;
}
function wristSwing(hand, forearm) {
  var products = [0, 1, 2].map(function (i) { return f32(hand[i] * forearm[i]); });
  var cosine = f32(f32(products[0] + products[2]) + products[1]);
  var denominator = f32(1 + cosine);
  if (denominator <= f32(1e-15)) return identity();
  var axis = [[1, 2], [2, 0], [0, 1]].map(function (pr) {
    return f32(f32(hand[pr[0]] * forearm[pr[1]]) - f32(hand[pr[1]] * forearm[pr[0]]));
  });
  return wristAxisRotation(axis, 1, cosine, f32(1 / denominator), true);
}
function wristBlend(first, second, weight) {
  var transposed = identity();
  for (var row = 0; row < 3; row++) for (var column = 0; column < 3; column++)
    transposed[4 * row + column] = first[4 * column + row];
  var relative = wristProduct(second, transposed);
  var axis = [[6, 9], [8, 2], [1, 4]].map(function (pr) { return f32(relative[pr[0]] - relative[pr[1]]); });
  var x = f32(axis[0] * axis[0]), y = f32(axis[1] * axis[1]), z = f32(axis[2] * axis[2]);
  var squared = f32(f32(x + y) + z), length = 0;
  if (squared) {
    var inverse = ultimateInverseLength(squared);
    length = f32(1 / inverse);
    axis = axis.map(function (v) { return f32(v * inverse); });
  }
  var traceCosine = f32((relative[10] + relative[5] + relative[0] - 1) * 0.5);
  var angle = atanRadians(f32(0.5 * length), traceCosine);
  var sc = sineCosine(f32(angle * weight));
  var rotation = wristAxisRotation(axis, sc[0], sc[1], f32(1 - sc[1]), false);
  var result = wristProduct(rotation, first);
  for (var i = 0; i < 3; i++) result[12 + i] = f32(first[12 + i] + f32(weight * f32(second[12 + i] - first[12 + i])));
  return result;
}
/* Bones the fighting torso / limb solve leaves unplaced but other
   data still references: the spine (23) and neck (19) sit on their
   parent frames at their own rig offsets — the same construction
   as the shoulder / eye bones above (16 / 20 off the chest, 17 / 21
   off the head); the fighting torso chain folds their step into
   offsets[0] / offsets[1] and their own offset entries are zero in
   the XBE's fighting table, while a CAT-carried skeleton table
   (catSkeletonOffsets) carries the real steps and fightTorso's
   chained branch places 23 / 19 inside the chain with exactly
   this placement. The toe tips (18 / 22) sit on the feet (3 / 9) the same
   way — the DOAX solver places them as its leg chains' tip bones
   at exactly this construction. And the arm frames 26 / 27 / 30 /
   31 are derived from the shoulder / upper-arm pairs exactly as
   the DOAX solver's derivedJoints derives them (a swing frame of
   the shoulder toward the upper arm, positioned at the upper arm,
   blended halfway with the upper arm itself). Only Kasumi's demo
   body hks00 reads these bones — its palette recipes 0 / 2 / 3 /
   15, its obj 18 / 36 rigid draws on 30 / 31, its obj 19 / 37
   rigid draws on 18 / 22 and its (18,3) / (22,9) toe joint
   records are the only consumers in any DOA2U costume (scanned
   across the full catalog) — so no other costume's bake changes.
   Without this, those bones stay identity and hks00's shoulder
   palette patches collapse onto the origin and its toe strips
   stretch across the scene. */
function fightDerivedBones(bones, offsets) {
  bones[23] = moveMatrix(bones[2], offsets[23]);
  bones[19] = moveMatrix(bones[0], offsets[19]);
  bones[18] = moveMatrix(bones[3], offsets[18]);
  bones[22] = moveMatrix(bones[9], offsets[22]);
  [[26, 16, 8], [27, 20, 14]].forEach(function (t) {
    bones[t[0]] = matMultiply(bones[t[1]], swing(bones[t[1]], bones[t[2]]));
    bones[t[0]][12] = bones[t[2]][12]; bones[t[0]][13] = bones[t[2]][13]; bones[t[0]][14] = bones[t[2]][14];
  });
  [[30, 8, 26], [31, 14, 27]].forEach(function (t) {
    bones[t[0]] = matBlend(bones[t[1]], bones[t[2]], 0.5);
  });
}
function fightPoseMatrices(prepared, pose, splitWrists) {
  var offsets = prepared[0], limbs = prepared[1];
  var bones = [];
  for (var i = 0; i < 32; i++) bones.push(identity());
  var torso = fightTorso(pose, offsets, prepared[2]);
  bones[2] = torso[0]; bones[0] = torso[1]; bones[1] = torso[2];
  [16, 20].forEach(function (i) { bones[i] = moveMatrix(bones[0], offsets[i]); });
  [17, 21].forEach(function (i) { bones[i] = moveMatrix(bones[1], offsets[i]); });
  limbs.forEach(function (limb) { placeLimb(limb, offsets, pose, bones); });
  [[4, 5, 24, 28], [10, 11, 25, 29]].forEach(function (w) {
    var forearm = w[0], hand = w[1], inner = w[2], wrist = w[3];
    var aligned = matMultiply(bones[hand], swing(bones[hand], bones[forearm]));
    aligned[12] = bones[forearm][12]; aligned[13] = bones[forearm][13]; aligned[14] = bones[forearm][14];
    bones[wrist] = aligned.slice();
    bones[wrist][12] = bones[hand][12]; bones[wrist][13] = bones[hand][13]; bones[wrist][14] = bones[hand][14];
    bones[forearm] = matBlend(bones[forearm], aligned, 0.5);
    bones[inner] = splitWrists ? matBlend(bones[forearm], aligned, 0.5) : bones[forearm].slice();
  });
  fightDerivedBones(bones, offsets);
  return bones;
}

/* ================= fighting titles: tools/doa3_motion.py pose_matrices (DOA3) ================= */
function doa3PoseMatrices(rig, offsets, pose, wrists) {
  /* In-place playback, in the verified form of the original's
     tools/doa3_motion.py pose_matrices (DOA2U / DOAX play in place
     the same way): solve on a copy of the pose whose root horizontal
     channels are zeroed, and use that copy for everything below —
     the pelvis placement puts the pelvis at (0, pose[1], 0), and
     the limb-target restoration further down adds the copy's root
     components back into the targets, which are zero, so the
     recorded targets stand exactly as authored. Every other
     channel is untouched, so the pelvis-relative pose is identical
     to the traveling solve; only the actor's horizontal travel
     across the scene is removed. The caller's pose is never
     modified. */
  pose = pose.slice();
  pose[0] = 0.0;
  pose[2] = 0.0;
  var bones = [];
  for (var i = 0; i < 17; i++) bones.push(identity());
  bones[2] = matJoint(identity(), pose.slice(0, 3), pose.slice(3, 6));
  bones[0] = matJoint(bones[2], offsets[0], pose.slice(6, 9));
  bones[1] = matJoint(bones[0], offsets[1], pose.slice(9, 12));
  var limbs = [], lengths = [], targets = [], d = DV(rig.data);
  for (var index = 0; index < 4; index++) {
    var lp = rig.pos(0x2da7c4 + 5 * index);
    var end = d.getUint8(lp), upper = d.getUint8(lp + 1), lower = d.getUint8(lp + 2), parent = d.getUint8(lp + 3), negate = d.getUint8(lp + 4);
    var tp = rig.pos(0x2da884 + 3 * index);
    var target = d.getUint8(tp), rotation = d.getUint8(tp + 1), pole = d.getUint8(tp + 2);
    targets.push(target);
    if (Math.max(end, upper, lower, parent) >= 15 || negate > 1) err("Unsupported DOA3 limb descriptor");
    if (target + 3 > pose.length || rotation + 3 > pose.length || pole + 2 > pose.length) err("Missing limb motion channel");
    var channels = [target, target + 1, target + 2, rotation, rotation + 1, rotation + 2, pole, pole + 1];
    limbs.push([end, parent, upper, lower, 255].concat(channels, [0, 0, 0, 0, 0, 2, 0, 0, 1 - negate, 0]));
    var a = Math.hypot(offsets[lower][0], offsets[lower][1], offsets[lower][2]);
    var b = Math.hypot(offsets[end][0], offsets[end][1], offsets[end][2]);
    var both = { proximal: a, distal: b, squared_difference: a * a - b * b };
    both["alternate_proximal"] = a; both["alternate_distal"] = b; both["alternate_squared_difference"] = a * a - b * b;
    lengths.push(both);
  }
  var tables = { limbs: limbs, offsets: offsets, alternate_offsets: offsets };
  var state = { position: [0, 0, 0], ground_height: 0, terrain_disabled: 1, target_mask: 0,
    minimum_bend: 0, upper_morph: 0, lower_morph: 0, lengths: lengths };
  /* In the real game a limb target is local to the actor's ground
     origin, while the pelvis sits at the root channel: the two
     frames differ only by the root's horizontal travel (the height
     difference is pose[1], handled inside the solver). Solving the
     recorded targets as absolute positions in the pelvis frame
     therefore shifts every target by the horizontal root
     displacement, and on motions that travel forward or backward
     the limbs read as pulled toward the start point. Add the root's
     horizontal components back into each limb's target channels
     before solving, on a copy so the caller's pose is untouched;
     the pelvis placement above keeps using channels 0..2 as-is.
     (Real target channels are 12/20/28/36 — they never overlap the
     root channels, so each is adjusted exactly once.) Same fix as
     tools/doa3_motion.py pose_matrices in the original. Here the
     pose being read is the in-place copy made at the head of this
     function, whose root channels are zeroed: the amounts added
     are 0, the targets keep their recorded values, and the pelvis
     sits at (0, pose[1], 0), directly over the ground origin the
     targets are recorded against. */
  var solvedPose = pose.slice();
  targets.forEach(function (t) {
    solvedPose[t] += solvedPose[0];
    solvedPose[t + 2] += solvedPose[2];
  });
  for (var li = 0; li < 4; li++) solveLimb(tables, solvedPose, state, li, bones);
  [15, 16].forEach(function (i) { bones[i] = matTranslate(bones[1], offsets[i]); });
  if (wrists) {
    var uv = munpack(rig.data, rig.pos(0x250f18), "2f"), units = uv[0], radians = uv[1];
    while (bones.length < 21) bones.push(identity());
    for (var wi = 0; wi < 2; wi++) {
      var wp = rig.pos(0x2da7c4 + 5 * wi);
      var hand = d.getUint8(wp), forearm = d.getUint8(wp + 2), reverse = d.getUint8(wp + 4);
      var axis = bones[hand].slice(8, 11), basis = bones[forearm];
      var sums = [0, 4].map(function (j) {
        var s = 0;
        for (var k = 0; k < 3; k++) s += axis[k] * basis[j + k];
        return s;
      });
      var angle = (Math.trunc(Math.atan2(sums[1], sums[0]) * units) + reverse * 0x8000) * radians;
      var sine = f32(Math.sin(angle)), cosine = f32(Math.cos(angle));
      var result = basis.slice();
      for (var j2 = 0; j2 < 3; j2++) {
        result[j2] = f32(cosine * basis[j2] + sine * basis[j2 + 4]);
        result[j2 + 4] = f32(-sine * basis[j2] + cosine * basis[j2 + 4]);
      }
      bones[20 - wi] = result;
    }
  }
  return bones;
}

/* ================= fighting titles: tools/doa3_neck.py ================= */
function normalizeCompanion(companion) {
  if (companion.length < 20) err("Truncated DOA3 CAT");
  var hdr = munpack(companion, 0, "5I"), tag = hdr[0], stored = hdr.slice(1);
  var key = stored[0] === 20 ? 0 : (tag >>> 5);
  var offsets = stored.map(function (word) {
    var v = (word ^ key) >>> 0;
    key = Math.floor(5 * key / 7);
    return v;
  });
  var sorted = offsets.slice().sort(function (a, b) { return a - b; });
  if (offsets[0] !== 20 || offsets.join() !== sorted.join() || offsets[offsets.length - 1] >= companion.length)
    err("Invalid DOA3 CAT section offsets");
  if (tag === 1 && stored.join() === offsets.join()) return companion;
  var out = new Uint8Array(companion), od = DV(out);
  od.setUint32(0, 1, true);
  offsets.forEach(function (v, i) { od.setUint32(4 + i * 4, v, true); });
  return out;
}
function jointRecords(companion, skipEmptySlots, seamSources) {
  if (companion.length < 20) err("Truncated CAT");
  var base = u32(DV(companion), 16);
  var section = companion.subarray(base);
  if (section.length < 4) err("Missing joint section");
  var first = u32(DV(section), 0);
  if (first < 8 || first % 4 || first > section.length) err("Invalid joint directory size");
  var offsets = [], sd = DV(section);
  for (var i = 0; i < first; i += 4) offsets.push(u32(sd, i));
  if (offsets.pop() !== 0) err("Missing joint directory terminator");
  if (skipEmptySlots) offsets = offsets.filter(function (o) { return o !== 1; });
  var records = {};
  /* fighting_playback always passes a seam_sources dict, so the original
     accepts the seam flags 0x11/0x21/0x31 in both fighting titles. DOA3
     sessions here pass a real dict too and apply the collected streams
     with copyJointSeams (the DOA3 seam copy, ported below); DOA2U
     sessions still pass null — its baked path has no seam copy — but
     the records must still be accepted and validated, since gating the
     allowed set on seamSources rejected real DOA3 CATs (e.g. Bass,
     JP 3.1) whose joints carry seam streams. */
  var allowed = [1, 0x11, 0x21, 0x31];
  if (!skipEmptySlots) allowed.push(0);
  offsets.forEach(function (start, idx) {
    var end = idx + 1 < offsets.length ? offsets[idx + 1] : section.length;
    if (!(first <= start && start <= end - 12)) err("Invalid joint record span");
    var rec = munpack(section, start, "2I4B");
    var targets = rec[0], frame = rec[1], obj = rec[2], boneA = rec[3], boneB = rec[4], flags = rec[5];
    if (!skipEmptySlots && flags === 0 && (boneB === 19 || boneB === 20)) boneB = 39 - boneB;
    /* Records on bones 3 / 9 with flags bit 0x08 set are not drawn
       by the game's own static bend (joints.py, ported above as
       bend()): it skips them outright with its (a in (3, 9) and
       flags & 8) rule. The only models that carry such records —
       Kasumi's DOAX body vks00 and its DOA2U demo twin hks00,
       whose CATs share the same joint section — render complete
       without the objects they name (obj 5 / 23): vks00's DOAX
       render has no part for either. The original fighting parser
       (doa3_neck.joint_records) rejects the pair as a duplicate,
       so it cannot load the model at all; keeping the record and
       bending the object with its own frame stream instead
       squashes it into the ankle joint. Skip the record the same
       way bend() does. Gated on the DOA2U call shape
       (skipEmptySlots) so DOA3 keeps the original parser's reject
       behavior; a scan of every fighting-title CAT on the real
       ISOs found these two are the only records of this class,
       so no other costume changes. */
    if (skipEmptySlots && (boneA === 3 || boneA === 9) && (flags & 8)) return;
    var pair = boneA + "," + boneB;
    if ((pair in records) || allowed.indexOf(flags) < 0 || frame < start + 12 || frame + 160 > targets || targets + 4 > end)
      err("Unsupported CAT joint record");
    var streams = [];
    [0x10, 0x20].forEach(function (flag, side) {
      if (flags & flag) {
        var field = start + 12 + side * 4;
        if (field + 4 > frame) err("Missing seam stream offset");
        var pointer = u32(sd, field);
        if (pointer) {
          if (!(targets < pointer && pointer <= end - 8) || pointer % 4) err("Invalid seam stream offset");
          streams.push([pointer, side]);
        }
      }
    });
    streams.sort(function (a, b) { return a[0] - b[0]; });
    var targetEnd = streams.length ? streams[0][0] : end;
    if (seamSources) {
      streams.forEach(function (st, si) {
        var stop = si + 1 < streams.length ? streams[si + 1][0] : end;
        var sourceObject = u32(sd, st[0]);
        (seamSources[pair] = seamSources[pair] || []).push([st[1], sourceObject, section.subarray(st[0] + 4, stop)]);
      });
    }
    records[pair] = { obj: obj, a: boneA, b: boneB, frame: section.subarray(frame, targets), targets: section.subarray(targets, targetEnd) };
  });
  return records;
}
function bendVertexList(mesh, frameData, targets, allowOverwrite) {
  if (frameData.length === 160 && targets.length === 4 && u32(DV(targets), 0) === 0) return [];
  var touched = {}, out = [], sample = 160, cursor = 0, td = DV(targets);
  function readWord() {
    if (cursor + 4 > targets.length) err("Truncated neck target stream");
    var w = u32(td, cursor); cursor += 4; return w;
  }
  while (true) {
    var step = readWord();
    if (step === 0) break;
    if (step > 16) err("Invalid joint interpolation step");
    while (true) {
      var offset = readWord();
      if (offset === 0xffffffff) break;
      if (sample + 32 > frameData.length) err("Truncated joint sample");
      var data = munpack(frameData, sample, "8f"); sample += 32;
      while (offset !== 0xffffffff) {
        var index = Math.floor(offset / 32);
        if (offset % 32 || index >= mesh.positions.length || (index in touched && !allowOverwrite))
          err("Invalid neck vertex target");
        touched[index] = true;
        out.push([index, step, data.slice(0, 3), data.slice(4, 7)]);
        offset = readWord();
      }
    }
  }
  if (sample !== frameData.length || cursor !== targets.length || !out.length) err("Unconsumed neck joint data");
  return out;
}
function bendJoint(mesh, frameData, targets, relative, allowOverwrite) {
  var axes = jointFrames(relative, munpack(frameData, 0, "40f"));
  var positions = mesh.positions.map(function (p) { return p.slice(); });
  var normals = mesh.normals.map(function (n) { return n.slice(); });
  var transforms = { 16: relative };
  bendVertexList(mesh, frameData, targets, allowOverwrite).forEach(function (item) {
    var index = item[0], step = item[1], point = item[2], normal = item[3];
    if (!transforms[step]) transforms[step] = jointBlended(axes, step);
    var matrix = transforms[step];
    var p = jxyz(matrix, point, true);
    var n = jxyz(matrix, normal);
    if (!p.every(isFinite) || Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) > 0.01) err("Invalid joint vertex data");
    positions[index] = p; normals[index] = n;
  });
  return { positions: positions, normals: normals, uvs: mesh.uvs, weights: mesh.weights, subsets: mesh.subsets };
}
/* doa3_neck.seam_vertices: expand a joint record's seam streams into
   (destination vertex, side, source point, source normal) entries. The
   source point/normal are read from the neighboring rigid part's mesh
   (`rigid`, keyed by object ordinal); a source word's low bit suppresses
   the normal copy. Stream layout and validation follow the original. */
function seamVertices(mesh, sources, rigid) {
  var out = [];
  sources.forEach(function (src) {
    var side = src[0], ordinal = src[1], stream = src[2];
    var neighbor = rigid[ordinal];
    if (!neighbor) err("Missing seam source object");
    if (stream.length % 4) err("Unaligned seam stream");
    var sd = DV(stream), words = [];
    for (var i = 0; i < stream.length; i += 4) words.push(u32(sd, i));
    var cursor = 0;
    function nextWord() { return cursor < words.length ? words[cursor++] : null; }
    while (true) {
      var source = nextWord();
      if (source === null) err("Missing seam terminator");
      if (source === 0xffffffff) {
        for (var r = cursor; r < words.length; r++) if (words[r] !== 0xffffffff) err("Trailing seam data");
        break;
      }
      var index = Math.floor(source / 32), flag = source % 32;
      if (flag > 1 || index >= neighbor.positions.length) err("Invalid seam source vertex");
      var point = neighbor.positions[index], normal = flag ? null : neighbor.normals[index];
      while (true) {
        var dest = nextWord();
        if (dest === null) err("Incomplete seam destination list");
        if (dest === 0xffffffff) break;
        var j = Math.floor(dest / 32);
        if (dest % 32 || j >= mesh.positions.length) err("Invalid seam destination vertex");
        out.push([j, side, point, normal]);
      }
    }
  });
  return out;
}
/* doa3_neck.copy_joint_seams: DOA3 copies neighboring rigid vertices
   into the joint before its interior bend. This port's DOA3 meshes are
   Z-mirrored relative to the original's game space (see the DOA3 branch
   of posedParts), which collapses the original's mirror juggling for
   side 1 into a plain transform by `relative`: a side-0 vertex takes
   the neighbor's (mirrored) position verbatim, a side-1 vertex takes
   the neighbor's position carried by relative — exactly where bone B's
   world matrix then places the neighbor's own vertex, so the seam
   coincides. Verified numerically against the Python original on
   synthetic data (mirrored-space equivalence). */
function copyJointSeams(mesh, sources, rigid, relative) {
  var positions = mesh.positions.map(function (p) { return p.slice(); });
  var normals = mesh.normals.map(function (n) { return n.slice(); });
  seamVertices(mesh, sources, rigid).forEach(function (item) {
    var j = item[0], side = item[1], point = item[2], normal = item[3];
    if (side) {
      point = jxyz(relative, point, true);
      if (normal) normal = jxyz(relative, normal);
    }
    positions[j] = point.slice();
    if (normal) normals[j] = normal.slice();
  });
  return { positions: positions, normals: normals, uvs: mesh.uvs, weights: mesh.weights, subsets: mesh.subsets };
}

/* ================= fighting titles: tools/doa3_object.py ================= */
function accessoryRecords(companion, disc2Layers) {
  var start = u32(DV(companion), 8), end = u32(DV(companion), 12);
  var section = companion.subarray(start, end), sd = DV(section);
  var result = [], transforms = {};
  for (var at = 0; at + 7 < section.length; at += 8) {
    var kind = u32(sd, at), record = u32(sd, at + 4);
    if (kind === 255) return result;
    if (kind !== 3) continue;
    var obj = u16(sd, record), mode = section[record + 2], bone = section[record + 3];
    if (mode !== 1 && !(disc2Layers && mode === 2)) continue;
    var transform = [bone, munpack(section, record + 4, "3f")];
    if (bone >= 17 || munpack(section, record + 20, "3H").some(function (v) { return v !== 0; }))
      err("Unsupported accessory transform");
    if ((obj in transforms) && (mode !== 2 || JSON.stringify(transforms[obj]) !== JSON.stringify(transform)))
      err("Conflicting accessory draws");
    transforms[obj] = transform;
    result.push([obj, transform]);
  }
  err("Missing end of secondary directory");
}
function rigidDraws(companion) {
  if (companion.length < 20) err("Truncated DOA3 CAT header");
  var hdr = munpack(companion, 0, "3I"), version = hdr[0], base = hdr[1], end = hdr[2];
  if (version !== 1 || !(20 <= base && base < end && end <= companion.length)) err("Invalid DOA3 CAT main section");
  if (base + 4 > end) err("Missing CAT descriptor table");
  var d = DV(companion);
  /* The descriptor table is a run of (kind, offset) pairs closed by a
     zero kind. Three retail CATs — kas10, kor07 and chi00, all
     menu-external models — were written by a variant writer whose
     FIRST entry carries one extra word after its offset; read as
     pairs their tables desynchronise (the extra word becomes a bogus
     kind 16/17/18 pointing back into the table) and the draw section
     is rejected. Their draw scripts sit at the recorded section-1
     offsets in the usual format, so parse the standard way first and
     only when that yields no valid table retry with the wide first
     entry; a CAT the standard parse accepts never sees the retry,
     and a CAT neither parse validates fails with the standard
     parse's own error. */
  function walkDescriptors(wideFirst) {
    var sections = {}, cursor = base + 4, first = true;
    while (cursor + 4 <= end) {
      var kind = u32(d, cursor);
      if (kind === 0) return { sections: sections, cursor: cursor, error: null };
      var width = first && wideFirst ? 12 : 8;
      if (cursor + width > end || (kind in sections)) return { sections: null, cursor: cursor, error: "invalid" };
      sections[kind] = base + u32(d, cursor + 4);
      cursor += width; first = false;
    }
    return { sections: null, cursor: cursor, error: "unterminated" };
  }
  function validSections(table) {
    if (!table || !table.sections || table.sections[1] === undefined) return false;
    return Object.keys(table.sections).every(function (k) {
      var pos = table.sections[k];
      if (Number(k) === 3 && pos === base) return true;
      return table.cursor + 4 <= pos && pos < end;
    });
  }
  var table = walkDescriptors(false);
  if (!validSections(table)) {
    var variantTable = walkDescriptors(true);
    if (validSections(variantTable)) table = variantTable;
    else if (table.error === "invalid") err("Invalid CAT descriptor");
    else if (table.error === "unterminated") err("Unterminated CAT descriptor table");
    else err("Missing or invalid CAT draw section");
  }
  var sections = table.sections, cursor = table.cursor;
  var start = sections[1];
  var later = Object.keys(sections).map(function (k) { return sections[k]; }).filter(function (pos) { return pos > start; });
  var stop = later.length ? Math.min.apply(null, later) : end;
  var script = companion.subarray(start, stop);
  if (script.length < 20 || script[0] !== 0xfe || Math.max.apply(null, Array.from(script.subarray(1, 16))) >= 0xe0)
    err("Unsupported rigid-part group");
  var draws = [];
  for (var i = 0; i < 15; i++) draws.push([i, script[1 + i]]);
  cursor = 16;
  if (script[cursor] === 0xfd) {
    if (Math.max(script[cursor + 1], script[cursor + 2]) >= 0xe0 || script[cursor + 3] < 0xe0) err("Unsupported DOA3 eye group");
    draws.push([15, script[cursor + 1]], [16, script[cursor + 2]]);
    cursor += 3;
  } else if (script[cursor] !== 0xfb || script[cursor + 3] !== 0xf9) err("Unsupported rigid-part or eye group");
  if (script[cursor] === 0xfb) {
    if (cursor + 3 >= script.length || Math.max(script[cursor + 1], script[cursor + 2]) >= 0xe0 || script[cursor + 3] < 0xe0)
      err("Unsupported DOA3 forearm draw group");
    draws.push([19, script[cursor + 1]], [20, script[cursor + 2]]);
  }
  return draws;
}
function usesWristMatrices(parts, joints) {
  return parts.some(function (pr) { return pr[0] === 19 || pr[0] === 20; }) ||
    Object.keys(joints).some(function (k) { var r = joints[k]; return r.a === 19 || r.a === 20 || r.b === 19 || r.b === 20; });
}
function stripFaces(strip, positions, normals) {
  var faces = [], alignment = 0;
  for (var i = 0; i < strip.length - 2; i++) {
    var a = strip[i], b = strip[i + 1], c = strip[i + 2];
    if (a === b || a === c || b === c) continue;
    if (i % 2) { var t = a; a = b; b = t; }
    faces.push([a, b, c]);
    var ab = [0, 1, 2].map(function (j) { return positions[b][j] - positions[a][j]; });
    var ac = [0, 1, 2].map(function (j) { return positions[c][j] - positions[a][j]; });
    for (var axis = 0; axis < 3; axis++) {
      var j = (axis + 1) % 3, k = (axis + 2) % 3;
      alignment += (ab[j] * ac[k] - ab[k] * ac[j]) * (normals[a][axis] + normals[b][axis] + normals[c][axis]);
    }
  }
  var out = [];
  faces.forEach(function (f) {
    if (alignment > 0) out.push(f[1], f[0], f[2]); else out.push(f[0], f[1], f[2]);
  });
  return out;
}
/* Lined garments (doa3_object.py's LINED_SKIRTS /
   ULTIMATE_LINED_SKIRTS): in these retail objects the exterior and the
   lining are separate draws over the same surface, each with its own
   texture. An entry is one spec, or a list of specs when a costume
   lines more than one object. A spec is [object, [exterior textures],
   lining texture] for a single exterior/lining pair, or [object,
   pair, pair, ...] — each pair [[exterior textures], lining texture] —
   when one object carries several pairs lined with different
   textures. linedSpecs() below normalizes both forms; every
   pre-extension entry keeps its legacy form and value. */
var LINED_SKIRTS = {
  aya00: [3, [55], 56], aya01: [3, [54], 55],
  /* aya03 / aya04 (measured on the real ISO): obj 3 is the skirt —
     aya03's spec is the pre-existing entry, value unchanged; aya04's
     is the same form with its own textures. Obj 1 is the blazer,
     whose panels line with two different textures, which the
     single-pair form cannot express — hence the pair list. These
     stems' winding is also measured correct in retail (coincident
     opposite-wound pairs agreeing with the authored normals), so
     linedSkirtMesh's conditional re-wind is a verified no-op on
     them and cullSkirtBackfaces' one-sided materials take effect.
     Obj 1 is also the Disc3Chest target object;
     bakeFrame's order (chest bake first, culling after) is
     unchanged. (An earlier absolute orientation pass on the obj-3
     pair — and a later blanket re-wind of aya04's pair on top of
     it — are both removed: end-to-end reproduction on the real
     ISO showed the pass flips every pair triangle and, in this
     bake chain, that flip lands as a straight inside/out
     reversal of aya03's skirt, while aya04 only read correctly
     because the pass and the re-wind cancelled. Both stems' obj-3
     pairs now take the relative pass only, like every other
     lined object.) */
  aya03: [[3, [12, 51], 11], [1, [[32], 33], [[35], 36]]],
  aya04: [[3, [11, 13], 12], [1, [[33], 34], [[36], 37]]],
  kor09: [3, [38], 39],
  /* hik02 (measured on the real ISO): the dress carries three
     coincident exterior/lining pairs on emitted objects — obj 3
     tex47 (exterior, authored normals outward 262/262) / tex48
     (lining, inward 256/262) in 262 coincident pairs, and the two
     mirrored side panels obj 9 / obj 22 tex52 (outward 54/56) /
     tex19 (inward 54/56) in 56 pairs each. The pairs' authored
     normals already read exterior-out / lining-in; in the bake,
     linedSkirtMesh's conditional re-wind flips only the few
     lining triangles aligned with the exterior (11 of tex48's
     286, 7 of tex19's 106 per panel) and the final GLB reads
     exterior-out / lining-in with positions / normals / UVs
     unchanged — the one-sided materials are what stop the
     lining covering the exterior. (Obj 33 carries the same kind of pair,
     tex68 / tex69 in 61 pairs, but the bake never emits obj 33,
     so no entry is needed for it; obj 14 / 27 share the tex52 /
     tex19 textures but overlap in only 4 mixed-facing triangles
     — a seam, not a lining sheet — and stay out.) */
  hik02: [[3, [47], 48], [9, [52], 19], [22, [52], 19]],
  /* hik00 (measured on the real ISO): the same dress as hik02 in
     the other colorway — the same geometry with the object
     ordinals shifted by one and its own texture numbers. The
     obj-4 skirt sheet pairs tex49 (exterior, authored out
     262/262) with tex50 (lining, in 256/262) in 262 exact
     coincident pairs (subsets of 286 triangles each, the same
     counts as hik02's obj 3), and the mirrored side panels
     obj 10 / obj 23 pair tex54 (out 54/56) with tex19 (in
     54/56) in 56 pairs each — the hik02 obj 9 / 22 pattern.
     The pairs' authored normals already read exterior-out /
     lining-in, so the conditional re-wind is a no-op or flips
     only the few aligned lining triangles, and the one-sided
     materials are what stop the lining covering the exterior.
     (Obj 15 / 28 share the tex54 / tex19 textures but overlap
     in only 4 mixed-facing triangles — a seam, as on hik02's
     obj 14 / 27 — and obj 34 carries a tex72 / tex73 pair the
     bake never emits; both stay out, as on hik02.) */
  hik00: [[4, [49], 50], [10, [54], 19], [23, [54], 19]],
  /* kor10 (measured on the real ISO): the obj-1 jacket lines with
     tex22 — exterior tex33 (authored outward 235/236) in 236
     coincident pairs and tex32 (outward 94/94) in 94 pairs. One
     collar panel swaps the roles between tex21 and tex22
     (subsets 15/7 one way, 16/8 the other, 17 pairs each way,
     both unanimous), which the texture-keyed form still handles:
     cullSkirtBackfaces only collects the texture set {21, 22, 32,
     33} for one-siding and each subset renders from its own wound
     side. The pairs' authored normals already read
     exterior-out / lining-in; in the bake, the conditional
     re-wind flips only 6 of tex22's 724 triangles (the
     fold-panel ones aligned with the exterior) and the final
     GLB reads exterior-out / lining-in with positions /
     normals / UVs unchanged. (Obj 34 carries small tex22 pairs but
     the bake never emits it, so no entry is needed for it.) */
  kor10: [1, [21, 32, 33], 22],
  /* gok01 / gok02 (measured on the real ISO): the obj-0 jacket
     lines with tex46 — exterior tex24 (outward 76/76) in 76
     coincident pairs, tex25 (outward 114/121) in 121 and tex26
     (outward 88/88) in 88; the two stems share identical geometry
     (color variants). The pairs' authored normals already read
     exterior-out / lining-in; in the bake, the conditional
     re-wind flips only 12 of tex46's 389 triangles and the
     final GLB reads exterior-out / lining-in with positions /
     normals / UVs unchanged — the one-sided materials are
     what stop the lining covering the exterior.
     gok03 / gok04 were first measured the same way and kept
     out: no coincident pair — exact or offset — was found in
     those models. That was a measurement miss, corrected
     2026-12-08 when the user identified the defect as the
     skirt: see the gok03 / gok04 entry below. */
  gok01: [0, [24, 25, 26], 46], gok02: [0, [24, 25, 26], 46],
  /* gok03 / gok04 (measured on the real ISO, corrected
     2026-12-08): the skirt is obj 3, a Disc3Skirt cloth
     object. Its main sheet is a coincident exterior/lining
     pair the exact-triangle census cannot see: tex40 and
     tex41 draw the SAME sheet — all 98 unique vertex
     positions shared, 168 triangles each — tessellated along
     opposite quad diagonals, so no single triangle coincides
     exactly (triangle centroids sit ~0.019 apart, one quad
     diagonal's worth) and the ≤0.005 near-pair census missed
     it too. The winding is unanimous on both sides: tex40
     exterior-out 168/168 (geometric and authored), tex41
     inward 168/168 geometric (authored 154/168 in). With both
     surfaces double-sided the tex41 lining sheet covers the
     skirt's exterior (the black / grey rectangles on the
     coat skirt in the bake). linedSkirtMesh's position-keyed
     conditional re-wind is a no-op on the pair (the lining
     already faces against the exterior at every shared
     position), so only cullSkirtBackfaces' one-sided
     materials take effect. The two stems share identical
     geometry (color variants). (Obj 38 carries the same pair
     but the bake never emits it, so no entry is needed for
     it — the hik02 obj 33 pattern.) */
  gok03: [3, [40], 41], gok04: [3, [40], 41],
  kas01: [6, [57, 58], 59], kas04: [6, [59, 60], 61], kas05: [6, [58, 59], 60],
  /* kas06-08 and kas11-16 (measured on the real ISO): the exterior /
     lining texture pairs of the obj-6 skirt sheet. Unlike the entries
     above, these pairs are already wound correctly in retail — the
     two surfaces are coincident opposite-wound pairs whose winding
     agrees with the authored vertex normals (kas06: all 832 obj-6
     triangles agree) — so linedSkirtMesh's re-wind, which flips only
     a lining triangle whose normal aligns WITH the exterior's at the
     same positions, is a verified no-op on them; what takes effect
     is cullSkirtBackfaces' one-sided materials, which is what keeps
     the lining from covering the exterior. The kas11-16 hem sheet
     (same texture on both sides) is not expressible in this format
     and stays out. */
  kas06: [6, [35], 36], kas07: [6, [37], 38], kas08: [6, [36], 37],
  kas11: [6, [29], 30], kas14: [6, [29], 30],
  kas12: [6, [30], 31], kas13: [6, [30], 31],
  kas15: [6, [30], 31], kas16: [6, [30], 31],
  lei00: [2, [19, 20], 48], lei01: [2, [17, 18], 46],
  lei02: [2, [17, 18], 46], lei03: [2, [17, 18], 46],
  /* sui01-sui04 (measured on the real ISO): Brad Wong's apron.
     sui03 / sui04 are obj 2 — two panels (tex38+39 exterior on
     sui03, tex39+40 on sui04) sharing one lining texture (42 /
     43); sui01 / sui02 are obj 9 — a single sheet, tex39 exterior
     / tex40 lining, with identical geometry and texture numbers
     (the colorway differs only in the texture images). The pairs
     are coincident opposite-wound pairs (sui03: 48/48 + 76/76
     paired triangles; sui01 / sui02: 185/185), so what takes
     effect is cullSkirtBackfaces' one-sided materials;
     linedSkirtMesh's conditional re-wind leaves sui03 / sui04
     untouched and flips exactly one near-degenerate lining
     triangle of sui01 / sui02 (1 of 185, radial dot ~0 in
     retail; it reads inward after the flip). No absolute
     orientation pass applies to these stems.
     sui00 stays out: its two panels swap the exterior/lining
     roles between tex34 and tex35, which the texture-keyed form
     cannot express. */
  sui01: [9, [39], 40], sui02: [9, [39], 40],
  sui03: [2, [38, 39], 42], sui04: [2, [39, 40], 43]
};
/* Ultimate already winds the two surfaces in opposite directions. Only
   the pelvis draw needs one-sided materials there. */
var ULTIMATE_LINED_SKIRTS = {
  lei00: [1, [13, 15], 23], lei01: [1, [13, 15], 23], lei17: [1, [13, 15], 23],
  lei18: [1, [13, 15], 23], lei19: [1, [13, 15], 23], lei20: [1, [13, 15], 23],
  lei21: [1, [13, 15], 23], lei37: [1, [13, 15], 23], lei38: [1, [13, 15], 23],
  lei39: [1, [13, 15], 23], lei04: [1, [11, 13], 16], lei24: [1, [11, 13], 16],
  kor03: [3, [28], 29],
  /* kor04 (measured on the real ISO): the jacket is obj 2 and
     lines with a single texture, so it takes the legacy form —
     exterior 17・18・19 / lining 20 (236 + 94 + 14 + 17
     coincident pairs, exterior outward / lining inward with the
     exceptions mirroring each other across each pair — the
     fold-back panels documented for ein04 / jan00; whole
     subsets back it: tex18 outward 182/182, tex17 266/282,
     tex20 inward 264/282 + 182/182). One panel (subsets 12/13)
     swaps the roles — tex20 wound outward 37/37, tex19 inward
     37/37, both unanimous — which the texture-keyed form still
     handles on this table: cullSkirtBackfaces only collects the
     texture set for one-siding, each subset renders from its
     own wound side, and no re-wind runs. Its winding is
     measured correct in retail, so only the one-sided materials
     take effect. No absolute orientation pass applies to this
     stem. (The raw model also carries the pair on obj 34, which
     the bake never emits, so no entry is needed for it — the
     same pattern as kor03's obj 34.) */
  kor04: [2, [17, 18, 19], 20],
  /* jan00 / jan01 / jan04 / jan07 (measured on the real ISO): the
     jacket is obj 0. jan04 / jan07 line with a single texture, so
     they take the legacy form; jan00 / jan01 split the lining over
     three textures paired 1:1 with the exterior (6↔10, 7↔11,
     8↔12), which the single-pair form cannot express — hence the
     pair list, normalized by the same linedSpecs() as the DOA3
     table. These stems' winding is measured correct in retail
     (exterior outward / lining inward, agreeing with the authored
     normals), and DOA2U never runs a re-wind on this table, so
     only cullSkirtBackfaces' one-sided materials take effect. */
  jan00: [0, [[6], 10], [[7], 11], [[8], 12]],
  jan01: [0, [[6], 10], [[7], 11], [[8], 12]],
  jan04: [0, [6, 7, 8], 11], jan07: [0, [10, 11, 12], 15],
  /* ein01 / ein04 / ein05 / ein06 (measured on the real ISO):
     the jacket is obj 4. ein01 / ein04 / ein05 line with a
     single texture, so they take the legacy form; ein06 carries
     two lining systems on the one object (exterior 21・22・23 /
     lining 26 and exterior 38 / lining 40), which the
     single-pair form cannot express — hence the pair list.
     These stems' winding is measured correct in retail
     (exterior outward / lining inward, agreeing with the
     authored normals), and DOA2U never runs a re-wind on this
     table, so only cullSkirtBackfaces' one-sided materials take
     effect. No absolute orientation pass applies to these
     stems.
     ein01 (added later, from the on-device mesh diagnostic on
     the real ISO, recorded 2026-12-25T03:22:16Z): obj 4's tex35
     is the lining — subsets 14/15/16, 241 triangles in total,
     radial-outward 0 % (every triangle faces inward), the same
     shape as ein05's tex35. Subset 14 (148 triangles, centre
     Y -0.003, Y range [-0.181, 0.209]) sits exactly where the
     reported white band wraps the jacket's waist. Exact
     coincident pairs are few because this stem splits its two
     sheets on different diagonals (the ein05 pattern): tex27↔35
     10 pairs, tex28↔35 1 pair. tex29 shares the band's lower
     edge (Y -0.181) and is outward 124/124, so the exterior set
     is 27・28・29. tex33/tex34 stay out: they form a separate
     single pair (tex33↔34, 1 pair) and tex34's outward ratio
     splits by subset, so they are not part of this lining
     system. */
  ein01: [4, [27, 28, 29], 35],
  ein04: [4, [23, 25], 26], ein05: [4, [26, 28, 29], 35],
  /* ein06's obj 33 draws with the same tex21–40 group and
     its tex26 is this entry's system-A lining texture, but
     obj 33 is deliberately NOT added here: a table spec
     one-sides texture-wide within its object and obj 33
     carries tex26 on subsets 3 / 4 / 12 / 14, so an entry
     would one-side all four unconditionally. Obj 33's
     lining is handled subset by subset instead — see
     detectEin06Obj33ShellSpecs, which applies the generic
     inward lining-shell rule (the ein00 rule) to obj 33's
     census and one-sides only the subsets that qualify as
     inward shells. This obj-4 entry and its result are
     unchanged. */
  ein06: [4, [[21, 22, 23], 26], [[38], 40]],
  /* aya01 / aya04 (measured on the real ISO): aya01's skirt is
     obj 1 — the Disc2Skirt cloth object — whose main sheet is a
     coincident exterior/lining pair, exterior tex24 (white) /
     lining tex26 (dark purple): 304 exact pairs, the exterior
     unanimously outward and the lining unanimously inward, so
     it takes the legacy form. aya04's jacket is obj 0 and
     carries two pairs on the one object (exterior 22 / lining
     25: 78 coincident pairs of 138, unanimous; exterior 24 /
     lining 26: 186 coincident pairs of 226, the split sitting
     on fold-back panels as with ein04), which the single-pair
     form cannot express — hence the pair list. These stems'
     winding is measured correct in retail (exterior outward /
     lining inward, agreeing with the authored normals), and
     DOA2U never runs a re-wind on this table, so only
     cullSkirtBackfaces' one-sided materials take effect. No
     absolute orientation pass applies to these stems. (aya00's
     same skirt sheet pairs tex24 with itself, and aya04's
     obj-1 skirt pairs tex34 with itself; same-texture pairs
     cannot be separated by texture and stay out, as with
     jan06.) */
  aya01: [1, [24], 26],
  aya04: [0, [[22], 25], [[24], 26]],
  /* leo02 (measured on the real ISO): the long coat is obj 0 and
     lines with a single texture, so it takes the legacy form —
     exterior 9・10・11 / lining 18. Its winding is measured
     correct in retail (exterior outward / lining inward,
     agreeing with the authored normals), and DOA2U never runs a
     re-wind on this table, so only cullSkirtBackfaces' one-sided
     materials take effect. No absolute orientation pass applies
     to this stem. */
  leo02: [0, [9, 10, 11], 18],
  /* tin06 (measured on the real ISO): the jacket is obj 9 and
     lines with a single texture, so it takes the legacy form —
     exterior 31・32・34 / lining 35 (71 + 10 + 30 coincident
     pairs, the exterior unanimously outward and the lining
     unanimously inward). The whole subsets agree: tex31 is
     outward 324/324 with winding matching the authored normals
     throughout, tex35 inward 437/465 — so the retail winding
     is measured correct, DOA2U never runs a re-wind on this
     table, and only cullSkirtBackfaces' one-sided materials
     take effect. No absolute orientation pass applies to
     this stem. (The other Tina costumes carry no cross-texture
     pair: tin00's pairs are tex48+ref9 against itself, tin01's
     tex36↔tex36 and tin09's tex36↔tex36 / tex37↔tex37 are
     same-texture pairs, which cannot be separated by texture
     and stay out, as with jan06.) */
  tin06: [9, [31, 32, 34], 35],
  /* hel00 / hel03 / hel08 (measured on the real ISO): the skirt
     is obj 1 and lines with a single texture on each stem, so all
     three take the legacy form — hel00 exterior 25 / lining 26
     (128 coincident pairs, whole subsets unanimous: tex25
     outward 184/184, tex26 inward 184/184); hel03 exterior
     26・27 (both +ref0) / lining 28 (87 + 56 coincident pairs,
     the lining drawn as two subsets behind the two exteriors;
     whole subsets unanimous: 108/108 and 118/118 outward, tex28
     inward 118/118 + 108/108 — the exteriors are layered
     [texture, reflection] materials, which cullSkirtBackfaces
     now matches by base texture; before that matching they
     alone stayed double-sided); hel08 exterior 12・13 / lining 18
     (63 + 43 coincident pairs; whole subsets: tex12 outward
     116/116, tex13 outward 126/126, tex18 inward 242/242 by
     geometric normals). These stems' winding is measured correct
     in retail (exterior outward / lining inward, agreeing with
     the authored normals), and DOA2U never runs a re-wind on
     this table, so only cullSkirtBackfaces' one-sided materials
     take effect. No absolute orientation pass applies to these
     stems. (The raw models also carry the same pairs on obj 41,
     which the bake never emits, so no entry is needed for it.
     The census also finds pairs in hel01 obj 1 and hel06 obj 0;
     they were not reported and stay unlisted, as with leo00.) */
  hel00: [1, [25], 26],
  hel03: [1, [26, 27], 28],
  hel08: [1, [12, 13], 18]
};
/* Normalize a LINED_SKIRTS / ULTIMATE_LINED_SKIRTS entry into a list
   of specs, one per lined object: {obj, pairs}, each pair being
   [exterior textures, lining texture]. Legacy entries are a single
   spec in the single-pair form and normalize unchanged. */
function linedSpecs(table, stem) {
  var entry = table[stem];
  if (!entry) return [];
  var specs = Array.isArray(entry[0]) ? entry : [entry];
  return specs.map(function (spec) {
    var pairs = (spec.length === 3 && typeof spec[2] === "number")
      ? [[spec[1], spec[2]]] : spec.slice(1);
    return { obj: spec[0], pairs: pairs };
  });
}
/* lined_skirt_mesh: re-wind the DOA3 lining subset so each of its
   triangles faces against the exterior surface at the same position.
   The panel has UV seams and can use different diagonals on its two
   sides, so the comparison is geometric, on the undeformed mesh. */
function linedSkirtMesh(mesh, stem, obj) {
  var matched = null;
  linedSpecs(LINED_SKIRTS, stem).forEach(function (s) {
    if (s.obj === obj) matched = s;
  });
  if (!matched) return mesh;
  var positions = mesh.positions;
  function faceNormal(a, b, c) {
    var u = [0, 1, 2].map(function (k) { return positions[b][k] - positions[a][k]; });
    var v = [0, 1, 2].map(function (k) { return positions[c][k] - positions[a][k]; });
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  }
  var subsets = mesh.subsets;
  matched.pairs.forEach(function (pair) {
    var exterior = pair[0], lining = pair[1];
    var outward = {};
    subsets.forEach(function (sub) {
      if (exterior.indexOf(sub[0]) < 0) return;
      var faces = sub[1];
      for (var j = 0; j < faces.length; j += 3) {
        var n = faceNormal(faces[j], faces[j + 1], faces[j + 2]);
        for (var t = 0; t < 3; t++) {
          var key = positions[faces[j + t]].join(",");
          var total = outward[key] || (outward[key] = [0, 0, 0]);
          for (var axis = 0; axis < 3; axis++) total[axis] += n[axis];
        }
      }
    });
    subsets = subsets.map(function (sub) {
      if (sub[0] !== lining) return sub;
      var faces = sub[1], aligned = [];
      for (var j = 0; j < faces.length; j += 3) {
        var a = faces[j], b = faces[j + 1], c = faces[j + 2];
        var n = faceNormal(a, b, c);
        var tri = [a, b, c], orientation = 0;
        for (var t = 0; t < 3; t++) {
          var o = outward[positions[tri[t]].join(",")] || [0, 0, 0];
          for (var axis = 0; axis < 3; axis++) orientation += n[axis] * o[axis];
        }
        if (orientation > 0) aligned.push(a, c, b); else aligned.push(a, b, c);
      }
      return [sub[0], aligned];
    });
  });
  return { positions: mesh.positions, normals: mesh.normals, uvs: mesh.uvs,
    weights: mesh.weights, subsets: subsets };
}
/* cull_skirt_backfaces: for the lined object only, point its exterior
   and lining primitives at one-sided clones of their materials, so each
   surface renders only from its own side. Other objects sharing the
   same texture keep the original double-sided material. Without this,
   both surfaces are double-sided over the same triangles and the
   lining's color shows through on the outside (the DOA3 mirror itself
   is not the cause: positions and normals return to native space via
   gameMesh, and emitMesh's per-triangle reversal already compensates
   the mirrored winding — what was missing is purely this per-surface
   culling the original applies). */
function cullSkirtBackfaces(doc, stem, mats, ultimate, extraSpecs, diagOut) {
  var specs = linedSpecs(ultimate ? ULTIMATE_LINED_SKIRTS : LINED_SKIRTS, stem.toLowerCase());
  if (extraSpecs && extraSpecs.length) specs = specs.concat(extraSpecs);
  if (!specs.length) return;
  var j = doc.json, clones = {};
  specs.forEach(function (spec) {
    var nodeName = stem + "_obj_" + spec.obj, meshIdx = [];
    j.nodes.forEach(function (n) { if (n.name === nodeName && n.mesh !== undefined) meshIdx.push(n.mesh); });
    /* Firing record for the diagnostic report (diagOut, only
       bakeFrame passes it): whether this spec's node was in
       the baked document at all and how many primitives it
       actually re-materialed — the difference between "the
       census marked it" and "the fix fired", which the bas05
       reports could never separate before. */
    var rec = diagOut ? { obj: spec.obj, nodeFound: meshIdx.length > 0, primsChanged: 0 } : null;
    if (rec) diagOut.push(rec);
    if (!meshIdx.length) return;
    /* Inward lining shells (census specs only — see
       inwardShellSubsetsForMesh): one-side exactly the
       marked subsets' primitives — emitMesh emits one
       primitive per subset, in subset order, so the
       primitive index is the subset index — by pointing
       them at one-sided clones of their own materials.
       Only the marked primitive's material reference
       changes, so another subset sharing the same material
       keeps the original double-sided one. These subsets
       are disjoint from the pair subsets by construction,
       so the pair handling below is unaffected. The clones
       go in a SEPARATE map from the pair handling's
       `clones`: the texture-wide sweep below re-points
       every primitive whose material is a key of `clones`,
       so a shell clone registered there would one-side
       every other primitive sharing that material. */
    if (spec.inwardShellSubsets && spec.inwardShellSubsets.length) {
      var shellSet = {}, shellClones = {};
      spec.inwardShellSubsets.forEach(function (sh) { shellSet[sh.si] = true; });
      meshIdx.forEach(function (mi) {
        j.meshes[mi].primitives.forEach(function (prim, pi) {
          if (!shellSet[pi]) return;
          if (!(prim.material in shellClones)) {
            shellClones[prim.material] = j.materials.length;
            j.materials.push(Object.assign({}, j.materials[prim.material], { doubleSided: false }));
          }
          prim.material = shellClones[prim.material];
          if (rec) rec.primsChanged++;
        });
      });
    }
    /* Census specs (detectLinedSkirtSpecs) carry pairSubsets:
       the subsets each pair was actually measured on. When any
       pair is subset-restricted, one-side only the primitives
       those subsets emitted — emitMesh emits one primitive per
       subset, in subset order, and the census and the bake read
       the same readMesh subsets, so the indices line up — for
       the pair's own two textures. A subset that merely shares
       a paired texture (a single-sheet band or facing) is not
       part of the pair and keeps its double-sided material; a
       pair with subsets null qualified only object-wide and
       keeps the texture-wide treatment below. Table specs carry
       no pairSubsets and always take the texture-wide path. */
    if (spec.pairSubsets && spec.pairSubsets.some(function (s) { return !!s; })) {
      var keyByMaterial = {};
      mats.forEach(function (index, key) { keyByMaterial[index] = key; });
      meshIdx.forEach(function (mi) {
        j.meshes[mi].primitives.forEach(function (prim, pi) {
          var key = keyByMaterial[prim.material];
          if (key === undefined) return;
          var base = linedBaseTexture(key);
          if (base === null) return;
          for (var k = 0; k < spec.pairs.length; k++) {
            var subs = spec.pairSubsets[k];
            if (subs && subs.indexOf(pi) < 0) continue;
            var pair = spec.pairs[k];
            if (pair[0].indexOf(base) < 0 && pair[1] !== base) continue;
            if (!(prim.material in clones)) {
              clones[prim.material] = j.materials.length;
              j.materials.push(Object.assign({}, j.materials[prim.material], { doubleSided: false }));
            }
            prim.material = clones[prim.material];
            if (rec) rec.primsChanged++;
            break;
          }
        });
      });
      return;
    }
    /* A spec with no pairs (a census spec carrying only
       inwardShellSubsets and / or normal / region fixes —
       ein06's obj-33 shell spec is one) has no pair
       one-siding to do: the texture-wide sweep below would
       collect no textures from it, yet its final pass
       re-points every primitive whose material an EARLIER
       spec in this same call registered in the shared
       `clones` map — one-siding primitives of this spec's
       object that no pair ever covered (on ein06 it
       re-pointed obj 33's tex21 / 22 / 23 and unmarked
       tex26 primitives at obj 4's clones). Pair-less specs
       therefore stop here; every pair-carrying spec —
       table and census alike — takes the paths above and
       below exactly as before. */
    if (!spec.pairs.length) return;
    var textures = [];
    spec.pairs.forEach(function (pair) {
      textures = textures.concat(pair[0], [pair[1]]);
    });
    /* A listed texture matches every material keyed by that base
       texture: the plain number key, a layered [texture, reflection]
       key, or a UvOverlay on that base (readMesh keys a subset by
       its full material, so a plain-number lookup alone misses the
       layered form — hel03's skirt exteriors are [26, 0] / [27, 0]
       and stayed double-sided while their plain lining culled).
       ReflectionTexture / DiffuseMaterial keys carry no base color
       texture and never match. The clone is still applied only to
       this spec's meshes, so other objects sharing a matched
       material keep the original. */
    textures.forEach(function (texture) {
      mats.forEach(function (source, key) {
        if (linedBaseTexture(key) !== texture) return;
        if (!(source in clones)) {
          clones[source] = j.materials.length;
          j.materials.push(Object.assign({}, j.materials[source], { doubleSided: false }));
        }
      });
    });
    meshIdx.forEach(function (mi) {
      j.meshes[mi].primitives.forEach(function (prim) {
        if (prim.material in clones) {
          prim.material = clones[prim.material];
          if (rec) rec.primsChanged++;
        }
      });
    });
  });
}
/* Base texture of a subset material key, shared by
   cullSkirtBackfaces and the lined-pair census below: the plain
   number key itself, a layered [texture, reflection] key's first
   entry, or a UvOverlay's base. ReflectionTexture /
   DiffuseMaterial keys carry no base color texture and return
   null. */
function linedBaseTexture(key) {
  if (typeof key === "number") return key;
  if (Array.isArray(key)) return key[0];
  if (key instanceof UvOverlay) return key.base;
  return null;
}
/* linedPairSpecsForMesh: the coincident-pair census behind the
   hand-maintained LINED_SKIRTS tables, run on one mesh. A lined
   sheet is what the offline censuses measured: two subsets of
   the object draw the SAME triangles (identical vertex
   positions, any winding) under different base textures with
   opposite geometric facing — the exterior wound out, the
   lining wound in. The offline censuses tallied those pairs PER
   SUBSET PAIR (tin06 obj 9: tex31 subset 2 ↔ tex35 subset 6,
   71 pairs; tex32 subset 3 ↔ the same lining subset, 10), and
   this census qualifies them at that granularity first: a
   subset pair qualifies when its coincident opposite pairs are
   substantial — at least 20 of them, and at least a fifth of
   the smaller SUBSET's triangles (the measured pairs run
   43–304 pairs at 34–100 %; the overlaps the censuses rejected
   as seams are 4 mixed-facing triangles). Subset granularity
   matters both ways: a regional sub-pair (a jacket's belly
   band pairing against a lining texture whose object-wide
   total is the whole garment's) is outvoted by the object-wide
   ratio even though it is unanimous on its own subsets, and a
   texture the pair qualifies says nothing about the object's
   OTHER subsets drawn with it (a single-sheet waistband strip
   sharing the exterior texture is not part of the pair and
   must keep its double-sided material). A texture pair with no
   qualifying subset pair still qualifies object-wide under the
   original aggregate rule (aggregate count against the smaller
   texture total on the object), with no subset restriction —
   the behaviour the first runtime census shipped with — so a
   pair spread thinly over many subset pairs is not lost.
   Same-texture pairs never qualify (inseparable by texture, as
   with aya00 / jan06), and neither do opposite-tessellation
   sheets (gok03's diagonal-split pair shares no exact triangle;
   it carries a hand entry). Returns {pairs, normalFixes}:
   pairs a list of {pair, subsets, flips} — pair in linedSpecs
   form ([[exterior], lining]), subsets the subset indices the
   pair was measured on, or null when the pair qualified only
   object-wide, and flips the measured subsets whose winding
   the orientation audit below found reversed (empty when
   none) — and normalFixes the subset indices the second
   audit at the end of the function marks for normal repair
   (single sheets whose authored normals run against their
   own facings; disjoint from every pair sheet).
   ORIENTATION AUDIT (bas05's belly band, the user's second
   re-report: after the subset-granular census the jacket read
   right except a band around the belly, bright white from the
   front and grey from the back — the signature of the near
   side of a culled pair vanishing and the far side's lining
   showing through, i.e. a pair whose sheets are wound against
   the convention the culling relies on): culling can only
   show the sheet whose winding faces out, so a pair qualifies
   for it only if each sheet's geometric facing agrees with
   its own authored vertex normals — the exterior's normals
   point out and its winding faces out, the lining's point in
   and it faces in. The census therefore also tallies, per
   subset pair, how the two facings relate to the authored
   normals (each triangle's authored normal is the sum of its
   vertices' normals):
   - opposite facing, facings agreeing with the authored
     normals on both sheets — or disagreeing on exactly one,
     the shared-vertex case, where both sheets carry the same
     authored normals and the winding is the only signal:
     the legacy pair; culled, never flipped.
   - opposite facing, BOTH sheets' facings against their
     authored normals: the pair is wound inside-out (a wrap
     panel or band authored against the garment's strip
     direction reads exactly like this). Culled as-is, its
     near side is back-facing from every outside view and the
     far side's lining shows through — the bas05 band. When
     such instances are near-unanimous over the subset pair
     (>= 90 % of its opposite instances, and themselves
     substantial), both subsets are marked for reversal:
     emitMesh then writes their triangles un-reversed, which
     turns each sheet's front faces back onto its authored
     normals, and the culling shows the exterior outside.
   - the SAME geometric facing on both sheets, with authored
     normals opposed and exactly one sheet's facing against
     its authored normals: one sheet of the pair is wound
     flipped, so the pair never entered the opposite tally at
     all and both sheets stayed double-sided, the flipped one
     shading inverted. Such a subset pair qualifies on the
     same thresholds, and the disagreeing subset alone is
     marked for reversal; reversed, the sheets face oppositely
     again and the culling separates them as usual.
   A subset that any qualifying subset pair leaves unflipped
   is never flipped (a sheet shared between a flipped pair
   and a sound pair keeps its winding), and a pair that
   qualifies only object-wide carries no flips — its subsets
   cannot be attributed. Flips change index order only, at
   emit time; positions, normals and UVs are untouched. */
function linedPairSpecsForMesh(mesh) {
  var positions = mesh.positions, normals = mesh.normals || [], totals = {}, subsetTotals = [], subsetTex = [], groups = {};
  var auditTotal = [], auditDisagree = [], auditRadialOut = [], auditRadialCount = [];
  /* Per-subset position bounds / centroid, for the diagnostic
     report only (detectLinedSkirtSpecs.lastReport): a suspect
     region like bas05's belly area is identifiable in the
     report by the height band it spans. */
  var subsetBox = [];
  /* Per-triangle records for the REGION audit below: facing,
     authored-normal sum, centroid and vertex indices of every
     non-degenerate triangle, per subset. */
  var triInfo = [];
  mesh.subsets.forEach(function (sub, si) {
    var tex = linedBaseTexture(sub[0]);
    subsetTex[si] = tex;
    var faces = sub[1];
    if (tex !== null) {
      subsetTotals[si] = faces.length / 3;
      totals[tex] = (totals[tex] || 0) + faces.length / 3;
    }
    for (var k = 0; k + 2 < faces.length; k += 3) {
      var tri = [faces[k], faces[k + 1], faces[k + 2]];
      var pts = tri.map(function (ix) { return positions[ix]; });
      var bb = subsetBox[si] || (subsetBox[si] = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], sum: [0, 0, 0], n: 0 });
      pts.forEach(function (p) {
        for (var ax2 = 0; ax2 < 3; ax2++) {
          if (p[ax2] < bb.min[ax2]) bb.min[ax2] = p[ax2];
          if (p[ax2] > bb.max[ax2]) bb.max[ax2] = p[ax2];
          bb.sum[ax2] += p[ax2];
        }
        bb.n++;
      });
      var u = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]];
      var v = [pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], pts[2][2] - pts[0][2]];
      var n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (n[0] === 0 && n[1] === 0 && n[2] === 0) continue;
      var an = [0, 0, 0];
      tri.forEach(function (ix) {
        var nv = normals[ix];
        if (nv) for (var axis = 0; axis < 3; axis++) an[axis] += nv[axis];
      });
      (triInfo[si] = triInfo[si] || []).push({ ord: k / 3, n: n, an: an, verts: tri,
        cx: (pts[0][0] + pts[1][0] + pts[2][0]) / 3,
        cy: (pts[0][1] + pts[1][1] + pts[2][1]) / 3,
        cz: (pts[0][2] + pts[1][2] + pts[2][2]) / 3 });
      /* Subset orientation audit tallies (the normal repair
         below): how often this subset's geometric facings
         disagree with its own authored normals, and whether
         its facings run radially outward from the object's
         vertical axis — the offline censuses' facing
         criterion. Tallied for every subset, textured or
         not; the pairing itself still only sees textured
         subsets, exactly as before. */
      if (an[0] !== 0 || an[1] !== 0 || an[2] !== 0) {
        auditTotal[si] = (auditTotal[si] || 0) + 1;
        if (n[0] * an[0] + n[1] * an[1] + n[2] * an[2] < 0)
          auditDisagree[si] = (auditDisagree[si] || 0) + 1;
        var cx = (pts[0][0] + pts[1][0] + pts[2][0]) / 3,
            cz = (pts[0][2] + pts[1][2] + pts[2][2]) / 3;
        if (Math.hypot(cx, cz) >= 0.05) {
          auditRadialCount[si] = (auditRadialCount[si] || 0) + 1;
          if (n[0] * cx + n[2] * cz > 0)
            auditRadialOut[si] = (auditRadialOut[si] || 0) + 1;
        }
      }
      if (tex === null) continue;
      var key = tri.map(function (ix) { return positions[ix].join(","); }).sort().join("|");
      (groups[key] = groups[key] || []).push([tex, n, si, an, k / 3]);
    }
  });
  var pairCounts = {}, subsetPairCounts = {}, subsetFlipCounts = {}, subsetSameCounts = {}, sameFlipSide = {};
  /* Triangles taking part in any coincident cross-subset,
     cross-texture instance, keyed "subset:ordinal" — the
     region audit below reports (and for winding flips defers
     to) pair participation per region, not just per subset. */
  var pairedTri = {};
  Object.keys(groups).forEach(function (key) {
    var list = groups[key];
    for (var i = 0; i < list.length; i++) for (var j = i + 1; j < list.length; j++) {
      if (list[i][0] === list[j][0]) continue;
      if (list[i][2] === list[j][2]) continue;
      pairedTri[list[i][2] + ":" + list[i][4]] = true;
      pairedTri[list[j][2] + ":" + list[j][4]] = true;
      var a = list[i][1], b = list[j][1];
      var sk = Math.min(list[i][2], list[j][2]) + "," + Math.max(list[i][2], list[j][2]);
      var agreeI = a[0] * list[i][3][0] + a[1] * list[i][3][1] + a[2] * list[i][3][2] >= 0;
      var agreeJ = b[0] * list[j][3][0] + b[1] * list[j][3][1] + b[2] * list[j][3][2] >= 0;
      if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0) {
        var pk = Math.min(list[i][0], list[j][0]) + "," + Math.max(list[i][0], list[j][0]);
        pairCounts[pk] = (pairCounts[pk] || 0) + 1;
        subsetPairCounts[sk] = (subsetPairCounts[sk] || 0) + 1;
        if (!agreeI && !agreeJ) subsetFlipCounts[sk] = (subsetFlipCounts[sk] || 0) + 1;
      } else {
        /* Same geometric facing: a pair only when the authored
           normals oppose each other and exactly one sheet's
           facing is against its own normals (that sheet is the
           flipped one). Both-agreeing is two sheets genuinely
           facing the same way; both-against puts both authored
           normals on the same side too, so neither is a pair. */
        var anA = list[i][3], anB = list[j][3];
        if (anA[0] * anB[0] + anA[1] * anB[1] + anA[2] * anB[2] >= 0) continue;
        if (agreeI === agreeJ) continue;
        subsetSameCounts[sk] = (subsetSameCounts[sk] || 0) + 1;
        var fk = sk + "|" + (agreeI ? list[j][2] : list[i][2]);
        sameFlipSide[fk] = (sameFlipSide[fk] || 0) + 1;
      }
    }
  });
  function substantial(count, smaller) {
    return count >= 20 && smaller > 0 && count >= smaller / 5;
  }
  var subsetsByPair = {}, flipYes = {}, flipNo = {};
  var subsetPairKeys = {};
  Object.keys(subsetPairCounts).forEach(function (sk) { subsetPairKeys[sk] = true; });
  Object.keys(subsetSameCounts).forEach(function (sk) { subsetPairKeys[sk] = true; });
  Object.keys(subsetPairKeys).forEach(function (sk) {
    var ab = sk.split(",").map(Number);
    var smaller = Math.min(subsetTotals[ab[0]] || 0, subsetTotals[ab[1]] || 0);
    var opp = subsetPairCounts[sk] || 0, same = subsetSameCounts[sk] || 0;
    if (!substantial(opp, smaller) && !substantial(same, smaller)) return;
    var pk = Math.min(subsetTex[ab[0]], subsetTex[ab[1]]) + "," + Math.max(subsetTex[ab[0]], subsetTex[ab[1]]);
    var set = subsetsByPair[pk] || (subsetsByPair[pk] = {});
    set[ab[0]] = true; set[ab[1]] = true;
    /* Flip votes from this subset pair: near-unanimous flipped
       instances reverse both sheets; a same-facing pair
       reverses only its disagreeing sheet, when that side is
       near-unanimous too. Any subset this pair does not vote
       to flip is marked unflipped, and an unflipped mark from
       any qualifying pair vetoes the subset's flip outright. */
    var votes = {};
    if (substantial(opp, smaller) && (subsetFlipCounts[sk] || 0) >= 20 &&
        (subsetFlipCounts[sk] || 0) >= opp * 0.9) {
      votes[ab[0]] = true; votes[ab[1]] = true;
    }
    if (substantial(same, smaller)) {
      ab.forEach(function (si) {
        if ((sameFlipSide[sk + "|" + si] || 0) >= same * 0.9) votes[si] = true;
      });
    }
    ab.forEach(function (si) {
      if (votes[si]) flipYes[si] = true; else flipNo[si] = true;
    });
  });
  var pairs = [], pairKeys = {};
  Object.keys(pairCounts).forEach(function (pk) { pairKeys[pk] = true; });
  Object.keys(subsetsByPair).forEach(function (pk) { pairKeys[pk] = true; });
  Object.keys(pairKeys).forEach(function (pk) {
    var ab = pk.split(",").map(Number), count = pairCounts[pk] || 0;
    var set = subsetsByPair[pk];
    if (set) {
      var subsets = Object.keys(set).map(Number).sort(function (x, y) { return x - y; });
      pairs.push({ pair: [[ab[0]], ab[1]], subsets: subsets,
        flips: subsets.filter(function (si) { return flipYes[si] && !flipNo[si]; }) });
      return;
    }
    var smaller = Math.min(totals[ab[0]] || 0, totals[ab[1]] || 0);
    if (substantial(count, smaller))
      pairs.push({ pair: [[ab[0]], ab[1]], subsets: null, flips: [] });
  });
  /* SUBSET NORMAL REPAIR (bas05's belly band, the user's third
     re-report: after the subset census and the orientation
     flips the band STILL read inverted — blown white from the
     front, flat grey from the back, while the strap and pocket
     subsets interleaved with it shaded normally): that
     signature is not a sheet-selection defect at all. Under
     the viewer's camera-following key light, a surface reads
     bright exactly where its shading normals point at the
     camera and falls to ambient where they point away; the
     band's visible shading normals point toward the
     character's front on BOTH halves — the subset's authored
     vertex normals run frontward across the whole wrap while
     its positions and winding wrap the torso correctly. No
     coincident-pair mechanism can see that: the band is a
     single sheet with no partner, so the censuses above
     never touched it, and reversing triangles cannot change
     a double-sided sheet's shading. What identifies the
     defect class in the mesh itself is the disagreement
     between the subset's two orientation signals: on every
     measured retail garment the winding agrees with the
     authored normals on ~99-100 % of triangles (tin06 obj 9:
     324/324, 90/90, 339/350, 461/465), while a frontward-
     normals band disagrees on its whole back half (~50 %).
     A subset is therefore marked for normal repair when its
     facings disagree with its authored normals on a
     substantial share of its triangles (>= 20 and >= a
     quarter, of >= 40 tallied), its facings are coherently
     radially outward (>= 80 % of the triangles far enough
     from the object's vertical axis to judge, >= 20 of
     them — the guard that keeps mixed-facing offset parts
     like leo02 obj 0's subsets 4 / 18, at ~45 % outward,
     out), and it takes no substantial part in any coincident
     pair (pair sheets are the pair machinery's, untouched;
     seam-level coincidence is a handful of instances, far
     under the 20 floor). bakeFrame then recomputes the
     marked subsets' vertex normals from the posed geometry
     (repairPosedSubsetNormals), which restores the radial
     normal field the rest of the garment shades with.
     Positions, indices, UVs and materials are untouched. */
  var participation = [];
  [subsetPairCounts, subsetSameCounts].forEach(function (table) {
    Object.keys(table).forEach(function (sk) {
      var ab = sk.split(",").map(Number);
      participation[ab[0]] = (participation[ab[0]] || 0) + table[sk];
      participation[ab[1]] = (participation[ab[1]] || 0) + table[sk];
    });
  });
  var normalFixes = [];
  mesh.subsets.forEach(function (sub, si) {
    if ((participation[si] || 0) >= 20) return;
    var total = auditTotal[si] || 0, dis = auditDisagree[si] || 0;
    if (total < 40 || dis < 20 || dis * 4 < total) return;
    var rc = auditRadialCount[si] || 0, ro = auditRadialOut[si] || 0;
    if (rc < 20 || ro * 5 < rc * 4) return;
    normalFixes.push(si);
  });
  /* REGION AUDIT (bas05, the user's correction after v49:
     the grey area is NOT a separate band part — it is a
     region OF the jacket itself, i.e. a contiguous area
     inside one subset of the garment, the rest of which
     shades correctly). Every subset-level mechanism above
     is structurally blind to that shape: the anomalous
     triangles are a minority of their subset, so the
     subset's disagreement ratio stays under the normal
     repair's quarter threshold, and a garment subset that
     takes part in the lining pair is excluded from the
     repair outright by the participation guard. This audit
     therefore works at the granularity the defect has:
     per subset, the triangles whose geometric facing
     disagrees with their authored normals are grouped into
     connected components (shared vertices), and each
     component is classified by which of its two orientation
     signals runs radially outward from the object's
     vertical axis:
     - facings radial (>= 80 %), authored normals not
       (<= 20 %): the region's NORMALS are wrong (bas05's
       belly area under the v49 reading — frontward normals
       on a correctly wound wrap). Marked 'normals':
       bakeFrame recomputes those triangles' posed vertex
       normals from the posed geometry. Pair participation
       does NOT block this: the pair machinery separates
       sheets by winding and material and never touches
       normals, so repairing a paired sheet's normals
       cannot disturb it — the v49 guard conflated the two.
     - authored normals radial (>= 80 %), facings not
       (<= 20 %): the region's WINDING is reversed. Marked
       'flip': bakeFrame reverses those triangles in the
       posed part before the emit. Pair-participating
       subsets are excepted — their winding is the pair
       machinery's domain (the v48 subset flips) and a
       region flip there could fight the culling.
     - anything else (mixed signals, too few triangles,
       too few radially classifiable triangles): no repair;
       the region is still reported, with the reason.
     A component qualifies at >= 20 triangles (the census's
     usual floor; seam-level disagreement is a handful of
     scattered triangles and forms no such component). A
     subset already marked for whole-subset normal repair
     keeps that repair; its components are reported but not
     double-marked. */
  var regionFixes = [], diagRegions = [];
  mesh.subsets.forEach(function (sub, si) {
    var infos = triInfo[si] || [];
    var dis = infos.filter(function (t) {
      if (!(t.an[0] || t.an[1] || t.an[2])) return false;
      return t.n[0] * t.an[0] + t.n[1] * t.an[1] + t.n[2] * t.an[2] < 0;
    });
    if (!dis.length) return;
    var parent = dis.map(function (_, ix) { return ix; });
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    var byVertex = {};
    dis.forEach(function (t, ix) {
      t.verts.forEach(function (v) {
        if (byVertex[v] === undefined) byVertex[v] = ix;
        else { var ra = find(byVertex[v]), rb = find(ix); if (ra !== rb) parent[ra] = rb; }
      });
    });
    var comps = {};
    dis.forEach(function (t, ix) {
      var r = find(ix);
      (comps[r] = comps[r] || []).push(t);
    });
    Object.keys(comps).forEach(function (r) {
      var tris = comps[r];
      var classifiable = 0, facingRadial = 0, normalRadial = 0, paired = 0;
      var ymin = Infinity, ymax = -Infinity, cySum = 0;
      tris.forEach(function (t) {
        cySum += t.cy;
        t.verts.forEach(function (v) {
          var y = positions[v][1];
          if (y < ymin) ymin = y;
          if (y > ymax) ymax = y;
        });
        if (pairedTri[si + ":" + t.ord]) paired++;
        if (Math.hypot(t.cx, t.cz) >= 0.05) {
          classifiable++;
          if (t.n[0] * t.cx + t.n[2] * t.cz > 0) facingRadial++;
          if (t.an[0] * t.cx + t.an[2] * t.cz > 0) normalRadial++;
        }
      });
      var kind = null, reason = null;
      if (tris.length < 20) reason = "三角形 " + tris.length + " < 20（継ぎ目級）";
      else if (classifiable < 20) reason = "放射判定可能な三角形 " + classifiable + " < 20";
      else if (facingRadial * 5 >= classifiable * 4 && normalRadial * 5 <= classifiable) {
        if (normalFixes.indexOf(si) >= 0) reason = "subset全体の法線修復が優先される";
        else kind = "normals";
      } else if (normalRadial * 5 >= classifiable * 4 && facingRadial * 5 <= classifiable) {
        if ((participation[si] || 0) >= 20) reason = "ペア参加subsetのため巻き反転はペア側の処理に委ねる";
        else kind = "flip";
      } else reason = "幾何・法線のどちらが放射方向か判定できず";
      if (kind) regionFixes.push({ subset: si, kind: kind,
        tris: tris.map(function (t) { return t.ord; }).sort(function (x, y) { return x - y; }) });
      diagRegions.push({ subset: si, count: tris.length, paired: paired,
        classifiable: classifiable, facingRadial: facingRadial, normalRadial: normalRadial,
        ymin: ymin === Infinity ? null : ymin, ymax: ymax === -Infinity ? null : ymax,
        cy: tris.length ? cySum / tris.length : null, kind: kind, reason: reason });
    });
  });
  /* DIAGNOSTIC SNAPSHOT (bas05, the user's fourth re-report:
     four census-based fixes in a row — v46 object-wide, v47
     subset, v48 flips, v49 normal repair — each missed on
     device, because none of them could be checked against
     what the census actually saw on the real ISO, which only
     exists on the user's device). The census therefore also
     returns everything it measured, per subset and per subset
     pair, with the tallies behind every threshold it applied:
     detectLinedSkirtSpecs formats this into a plain-text
     report that bakeFrame sends to the server-side diagnostic
     store (reportMeshDiagnostic), where it can be read back
     through listMeshDiagnostics. The snapshot changes no
     decision above: pairs and normalFixes are computed exactly
     as before. */
  var diag = {
    texTotals: totals,
    subsets: mesh.subsets.map(function (sub, si) {
      var bb2 = subsetBox[si];
      return { si: si, tex: subsetTex[si],
        tris: subsetTotals[si] || (sub[1].length / 3),
        auditTotal: auditTotal[si] || 0, disagree: auditDisagree[si] || 0,
        radialCount: auditRadialCount[si] || 0, radialOut: auditRadialOut[si] || 0,
        participation: participation[si] || 0,
        ymin: bb2 ? bb2.min[1] : null, ymax: bb2 ? bb2.max[1] : null,
        cx: bb2 && bb2.n ? bb2.sum[0] / bb2.n : null,
        cy: bb2 && bb2.n ? bb2.sum[1] / bb2.n : null,
        cz: bb2 && bb2.n ? bb2.sum[2] / bb2.n : null };
    }),
    subsetPairs: Object.keys(subsetPairKeys).map(function (sk) {
      var ab = sk.split(",").map(Number);
      var smaller = Math.min(subsetTotals[ab[0]] || 0, subsetTotals[ab[1]] || 0);
      var opp = subsetPairCounts[sk] || 0, same = subsetSameCounts[sk] || 0;
      return { a: ab[0], b: ab[1], texA: subsetTex[ab[0]], texB: subsetTex[ab[1]],
        opp: opp, same: same, flipBoth: subsetFlipCounts[sk] || 0,
        sameFlipA: sameFlipSide[sk + "|" + ab[0]] || 0,
        sameFlipB: sameFlipSide[sk + "|" + ab[1]] || 0,
        smaller: smaller,
        oppOk: substantial(opp, smaller), sameOk: substantial(same, smaller) };
    }),
    regions: diagRegions
  };
  return { pairs: pairs, normalFixes: normalFixes, regionFixes: regionFixes, diag: diag };
}
/* detectLinedSkirtSpecs: the runtime census for DOA2U costumes
   ULTIMATE_LINED_SKIRTS does not list — aya09 is the first
   reported case (its skirt's lining showed on the outside at
   motion 041 tick 34, and the stem has no table entry, so both
   of its skirt sheets stayed double-sided), and bas05 the
   second (the same defect on the jacket, reported as the
   upper-garment problem at motion 000 tick 0). EVERY object of
   the model is examined, on the model's rest mesh, so the
   result is frame-independent and is computed once per session:
   the lined sheet is not always a cloth object — the table's
   own jacket entries (kor04 obj 2, jan00 obj 0, ein04 obj 4,
   aya04 obj 0, tin06 obj 9, leo02 obj 0) are ordinary skinned
   objects, and the first version of this census, which read
   only the session's cloth objects, could never see a jacket
   at all (a jacket-only costume has no cloth objects to read).
   A costume carrying no qualifying pair on any object gets no
   spec and bakes exactly as before; a spec for an object the
   bake never emits is inert, as cullSkirtBackfaces matches
   nodes by name in the baked document. Each spec also carries
   pairSubsets, parallel to pairs: the subsets each pair was
   measured on (null for a pair that qualified only object-wide),
   so cullSkirtBackfaces one-sides the measured subsets rather
   than every subset that shares their textures — bas05's
   re-report after the object-wide census (the jacket right
   except around the belly, where the colors read inverted) is
   the case that needs both directions of that precision: a
   belly-band sub-pair the object-wide totals outvote, and
   single-sheet subsets sharing a paired texture that are not
   part of any pair. Each spec also carries pairFlips, parallel
   to pairs: the subsets the census's orientation audit found
   wound against their authored normals (bas05's second
   re-report: the belly band stayed inverted under the subset
   census — bright from the front, grey from the back — the
   band's pair being wound inside-out, so culling showed the
   far side's lining through it). bakeFrame reverses those
   subsets' triangles at emit time, before the same culling
   runs, so their front faces follow their authored normals
   again. Each spec also carries normalFixSubsets: single
   sheets the census's second audit found with authored
   normals running against their own facings (bas05's third
   re-report: the band unchanged by the flips — it is such a
   sheet, not a pair member at all); bakeFrame recomputes
   those subsets' posed normals from their geometry before
   the emit. The census also leaves a full diagnostic report
   of what it measured on this device's ISO in
   detectLinedSkirtSpecs.lastReport (bas05's fourth
   re-report: after four straight fixes built on readings of
   the defect rather than measurements of it, the next fix
   waits on this report); bakeFrame sends it, with the bake's
   own firing record appended, to the server-side diagnostic
   store on the session's first bake. */
/* formatLinedCensusReport: the diagnostic report's text form
   (see the DIAGNOSTIC SNAPSHOT note in linedPairSpecsForMesh).
   One block per object of the model — including objects where
   the census found nothing and objects it could not read, so
   an absence in the report is itself evidence — with, per
   subset: its base texture, triangle count, the orientation
   audit's tallies (authored-normal disagreements and radial
   outward facings, as counts and percents), its coincident-
   pair participation, and the height band it spans (the field
   that identifies a part like bas05's belly band); per subset
   pair: the opposite / same-facing tallies with the smaller
   subset's size and whether each tally met the qualification
   thresholds; and the census's verdict for every subset —
   which pair it joined, whether it was flip-marked, whether
   it was normal-repair-marked, or exactly which guard kept it
   out of the normal repair. Numbers only, straight from the
   census's own tallies; nothing here re-derives a decision. */
function formatLinedCensusReport(perObject) {
  function pct(part, whole) {
    return whole > 0 ? Math.round(100 * part / whole) + "%" : "-";
  }
  function num(x) {
    return x === null || x === undefined ? "-" : String(Math.round(x * 1000) / 1000);
  }
  var lines = [];
  var pairObjs = [], fixObjs = [], regionObjs = [], shellObjs = [];
  perObject.forEach(function (po) {
    if (!po.spec) return;
    if (po.spec.pairs.length) pairObjs.push(po.obj);
    if (po.spec.normalFixSubsets.length) fixObjs.push(po.obj + ":[" + po.spec.normalFixSubsets.join(",") + "]");
    if (po.spec.regionFixes && po.spec.regionFixes.length)
      regionObjs.push(po.obj + ":[" + po.spec.regionFixes.map(function (r) {
        return "subset" + r.subset + "/" + (r.kind === "normals" ? "法線" : "反転") + "/" + r.tris.length + "件";
      }).join(", ") + "]");
    if (po.spec.inwardShellSubsets && po.spec.inwardShellSubsets.length)
      shellObjs.push(po.obj + ":[" + po.spec.inwardShellSubsets.map(function (sh) {
        return "subset" + sh.si;
      }).join(",") + "]");
  });
  lines.push("=== 実行時census診断（静止メッシュ実測） ===");
  lines.push("ペア検出オブジェクト: " + (pairObjs.length ? pairObjs.join(", ") : "なし"));
  lines.push("法線修復マーク: " + (fixObjs.length ? fixObjs.join(" / ") : "なし"));
  lines.push("領域修復マーク: " + (regionObjs.length ? regionObjs.join(" / ") : "なし"));
  lines.push("内向き裏地シェル片面化: " + (shellObjs.length ? shellObjs.join(" / ") : "なし"));
  perObject.forEach(function (po) {
    lines.push("");
    if (!po.diag) {
      lines.push("[オブジェクト " + po.obj + "] 読み取り失敗: " + (po.error || "不明"));
      return;
    }
    var d = po.diag, spec = po.spec;
    lines.push("[オブジェクト " + po.obj + "] subset数 " + d.subsets.length);
    var tt = Object.keys(d.texTotals).sort(function (x, y) { return Number(x) - Number(y); })
      .map(function (t) { return "tex" + t + "=" + d.texTotals[t]; });
    if (tt.length) lines.push("  テクスチャ別三角形数: " + tt.join(", "));
    d.subsets.forEach(function (s) {
      lines.push("  subset " + s.si + ": tex=" + (s.tex === null ? "なし" : s.tex)
        + " 三角形=" + s.tris
        + " 監査=" + s.auditTotal
        + " 法線不一致=" + s.disagree + " (" + pct(s.disagree, s.auditTotal) + ")"
        + " 放射外向き=" + s.radialOut + "/" + s.radialCount + " (" + pct(s.radialOut, s.radialCount) + ")"
        + " ペア参加=" + s.participation
        + " Y範囲=[" + num(s.ymin) + ", " + num(s.ymax) + "]"
        + " 中心=(" + num(s.cx) + ", " + num(s.cy) + ", " + num(s.cz) + ")");
      var notes = [];
      if (spec) {
        spec.pairs.forEach(function (pair, k) {
          var subs = spec.pairSubsets && spec.pairSubsets[k];
          var inPair = subs ? subs.indexOf(s.si) >= 0
            : (s.tex !== null && (pair[0].indexOf(s.tex) >= 0 || pair[1] === s.tex));
          if (!inPair) return;
          notes.push("ペア (tex" + pair[0].join("/") + " ↔ tex" + pair[1] + ") に参加 → 片面化対象"
            + (subs ? "（subset単位で測定）" : "（オブジェクト全体で成立）"));
          var flips = spec.pairFlips && spec.pairFlips[k];
          if (flips && flips.indexOf(s.si) >= 0)
            notes.push("反転マークあり（片面化対象subsetとの交差でのみ発火）");
        });
        if (spec.normalFixSubsets.indexOf(s.si) >= 0)
          notes.push("法線修復マークあり → bake時に発火");
        (spec.inwardShellSubsets || []).forEach(function (sh) {
          if (sh.si === s.si)
            notes.push("内向き裏地シェル → 片面化対象（放射外向き " + sh.radialOut + "/" + sh.radialCount
              + " (" + pct(sh.radialOut, sh.radialCount) + ")、閾値15%以下・三角形20件以上）");
        });
        (spec.regionFixes || []).forEach(function (r) {
          if (r.subset === s.si)
            notes.push("subset内領域の修復マークあり（" + (r.kind === "normals" ? "法線再計算" : "巻き反転")
              + "、三角形" + r.tris.length + "件、詳細は領域行）");
        });
      }
      if (!notes.length) {
        if (s.participation >= 20)
          notes.push("法線修復対象外: ペア参加 " + s.participation + " >= 20（ペア側の処理に委ねる）");
        else if (s.auditTotal < 40)
          notes.push("法線修復対象外: 監査三角形 " + s.auditTotal + " < 40");
        else if (s.disagree < 20 || s.disagree * 4 < s.auditTotal)
          notes.push("法線修復対象外: 法線不一致 " + s.disagree + "/" + s.auditTotal + " が閾値（20件かつ25%）未満");
        else if (s.radialCount < 20 || s.radialOut * 5 < s.radialCount * 4)
          notes.push("法線修復対象外: 放射外向き " + s.radialOut + "/" + s.radialCount + " が閾値（20件かつ80%）未満");
        else
          notes.push("法線修復の全条件を満たすのにマークなし（想定外・要確認）");
        notes.push("成立したペアには不参加");
      }
      lines.push("    判定: " + notes.join(" / "));
    });
    d.subsetPairs.forEach(function (sp) {
      lines.push("  subsetペア " + sp.a + "↔" + sp.b + " (tex " + sp.texA + "/" + sp.texB + "):"
        + " 逆向き=" + sp.opp + " 同向き=" + sp.same
        + " 両面反転票=" + sp.flipBoth
        + " 同向き反転票=" + sp.a + "側" + sp.sameFlipA + " / " + sp.b + "側" + sp.sameFlipB
        + " 小さい方=" + sp.smaller
        + " 逆向き成立=" + (sp.oppOk ? "はい" : "いいえ")
        + " 同向き成立=" + (sp.sameOk ? "はい" : "いいえ"));
    });
    (d.regions || []).forEach(function (r) {
      lines.push("  subset内領域 (subset " + r.subset + "): 三角形=" + r.count
        + " Y範囲=[" + num(r.ymin) + ", " + num(r.ymax) + "] 中心Y=" + num(r.cy)
        + " 幾何放射=" + r.facingRadial + "/" + r.classifiable + " (" + pct(r.facingRadial, r.classifiable) + ")"
        + " 法線放射=" + r.normalRadial + "/" + r.classifiable + " (" + pct(r.normalRadial, r.classifiable) + ")"
        + " ペア一致=" + r.paired
        + " 判定: " + (r.kind === "normals" ? "法線修復（領域）→ bake時に発火"
          : r.kind === "flip" ? "巻き反転（領域）→ bake時に発火"
          : "修正なし（" + (r.reason || "理由不明") + "）"));
    });
    if (spec) {
      spec.pairs.forEach(function (pair, k) {
        lines.push("  結果ペア: (tex" + pair[0].join("/") + " ↔ tex" + pair[1] + ")"
          + " subsets=" + (spec.pairSubsets[k] ? "[" + spec.pairSubsets[k].join(",") + "]" : "全体")
          + " flips=[" + ((spec.pairFlips && spec.pairFlips[k]) || []).join(",") + "]");
      });
      if (spec.normalFixSubsets.length)
        lines.push("  法線修復マーク subsets: [" + spec.normalFixSubsets.join(",") + "]");
      if (spec.inwardShellSubsets && spec.inwardShellSubsets.length)
        lines.push("  内向き裏地シェル片面化 subsets: [" + spec.inwardShellSubsets.map(function (sh) {
          return "subset" + sh.si + " tex" + (sh.tex === null ? "なし" : sh.tex) + " 三角形" + sh.tris
            + " 放射外向き" + sh.radialOut + "/" + sh.radialCount + " (" + pct(sh.radialOut, sh.radialCount) + ")";
        }).join(", ") + "]");
    } else {
      lines.push("  結果: ペア検出なし・法線修復マークなし・領域修復マークなし");
    }
  });
  return lines.join("\n");
}
/* inwardShellSubsetsForMesh: the inward lining-shell rule
   (2026-12-25, from the ein00 measurement, diagnostic id 68).
   ein00 obj 1 subset 21 (tex27, 486 triangles) measured
   radial-outward 9/486 (2 %): a lining shell wound almost
   entirely inward, wrapped around the whole torso. It has no
   coincident exterior pair — it is a single sheet — so the
   pair census above can never reach it, yet drawn
   double-sided its purple lining shows on the jacket's
   outside and below the hem. The original game renders
   front faces only, so an inward-wound sheet is invisible
   from outside there; the generic fix is to draw such a
   subset single-sided (front) through the same one-sided
   material mechanism cullSkirtBackfaces already uses.
   A subset qualifies as an inward lining shell when the
   census's own radial audit measured it at 15 % radial-
   outward or less over at least 20 triangles. Subsets the
   pair detection already one-sides are never re-marked:
   neither the subsets a subset-restricted pair measured,
   nor any subset drawn with a texture an object-wide pair
   one-sides texture-wide. Computed here from the
   census's diagnostic tallies: in detectLinedSkirtSpecs
   — the census path for stems with no table entry — and,
   since the ein06 obj-33 switch (2026-12-26), in
   detectEin06Obj33ShellSpecs, which applies this same
   rule to ein06's obj 33 in place of the retired pair
   detection there. linedPairSpecsForMesh's decisions,
   the tables and the ein06 obj-4 region-audit path are
   untouched. */
function inwardShellSubsetsForMesh(found) {
  var shells = [];
  if (!found.diag) return shells;
  var paired = {};
  found.pairs.forEach(function (f) {
    if (f.subsets) f.subsets.forEach(function (si) { paired[si] = true; });
  });
  found.diag.subsets.forEach(function (s) {
    if (paired[s.si]) return;
    var inWidePair = found.pairs.some(function (f) {
      if (f.subsets) return false;
      return s.tex !== null && (f.pair[0].indexOf(s.tex) >= 0 || f.pair[1] === s.tex);
    });
    if (inWidePair) return;
    if (s.tris < 20) return;
    if (!(s.radialCount > 0)) return;
    if (s.radialOut * 20 > s.radialCount * 3) return;
    shells.push({ si: s.si, tex: s.tex, tris: s.tris,
      radialOut: s.radialOut, radialCount: s.radialCount });
  });
  return shells;
}
function detectLinedSkirtSpecs(model) {
  var specs = [], perObject = [], count;
  detectLinedSkirtSpecs.lastReport = null;
  try { count = munpack(model, 24, "I")[0]; } catch (e) { return specs; }
  if (!(count > 0)) return specs;
  for (var obj = 0; obj < count; obj++) {
    var mesh;
    try { mesh = readMesh(model, obj, true); }
    catch (e) {
      perObject.push({ obj: obj, diag: null, spec: null,
        error: e && e.message ? e.message : String(e) });
      continue;
    }
    var found = linedPairSpecsForMesh(mesh);
    var inwardShells = inwardShellSubsetsForMesh(found);
    var spec = null;
    if (found.pairs.length || found.normalFixes.length || found.regionFixes.length || inwardShells.length) {
      spec = { obj: obj,
        pairs: found.pairs.map(function (f) { return f.pair; }),
        pairSubsets: found.pairs.map(function (f) { return f.subsets; }),
        pairFlips: found.pairs.map(function (f) { return f.flips; }),
        normalFixSubsets: found.normalFixes,
        regionFixes: found.regionFixes,
        inwardShellSubsets: inwardShells };
      specs.push(spec);
    }
    perObject.push({ obj: obj, diag: found.diag, spec: spec });
  }
  detectLinedSkirtSpecs.lastReport = formatLinedCensusReport(perObject);
  return specs;
}
/* ein06Obj4SubsetPositionStats / formatEin06Obj4PositionSection:
   ein06 ONLY, obj 4 ONLY — the per-subset bind-pose vertex
   position ranges and the subset-27 vs subset-8/25 overlap
   Z-order tallies the user asked to add to this stem's
   diagnostic report (2026-12-25, 「続けてね」). Background:
   the reported real texture images identified the flat white
   rectangular faces on the jacket front as tex34 (the vest),
   drawn by subset 27; the next question is the front/back
   relation, on real data, between the vest's sheet (subset
   27) and the jacket's front panels (subsets 8 / 25, tex27)
   — the earlier census aggregates gave only each subset's
   centre (27: z=0.090, 8/25: z=0.093), which cannot decide
   which sheet lies outside where they actually overlap.
   These helpers therefore measure, from obj 4's rest mesh
   (readMesh(model, 4, true) — the bind pose, exactly the
   positions the census already reads; nothing posed, nothing
   rendered):
   - for EVERY subset of obj 4: the min/max of its vertices'
     X, Y and Z (unique vertices of the subset), with its base
     texture, triangle count and unique-vertex count;
   - for subset 27 against each of subsets 8 and 25 (and for
     8+25 pooled): the XY overlap rectangle (the intersection
     of the two subsets' XY ranges), and inside that rectangle
     each side's Z mean / max / min over (a) its vertices whose
     XY lies in the rectangle and (b) its triangle centroids
     whose XY lies in the rectangle — larger Z is the outer
     (front) side, per the brief — plus a verdict line naming
     which side's Z mean is larger on each tally.
   Pure measurement: no spec, repair, material or rendering
   state is touched; the text is only appended to the
   diagnostic report detectEin06Obj4RegionSpecs leaves in
   detectLinedSkirtSpecs.lastReport, which bakeFrame sends
   through reportMeshDiagnostic like before, so it is read
   back through listMeshDiagnostics (stem ein06). */
function ein06Obj4SubsetPositionStats(mesh) {
  var positions = mesh.positions || [];
  var stats = [];
  mesh.subsets.forEach(function (sub, si) {
    var faces = sub[1] || [];
    var seen = {}, verts = [];
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (var k = 0; k < faces.length; k++) {
      var ix = faces[k];
      if (seen[ix]) continue;
      seen[ix] = true;
      var p = positions[ix];
      if (!p) continue;
      verts.push(ix);
      for (var ax = 0; ax < 3; ax++) {
        if (p[ax] < min[ax]) min[ax] = p[ax];
        if (p[ax] > max[ax]) max[ax] = p[ax];
      }
    }
    var cents = [];
    for (var t = 0; t + 2 < faces.length; t += 3) {
      var pa = positions[faces[t]], pb = positions[faces[t + 1]], pc = positions[faces[t + 2]];
      if (!pa || !pb || !pc) continue;
      cents.push([(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3]);
    }
    stats.push({ si: si, tex: linedBaseTexture(sub[0]),
      tris: faces.length / 3, vertCount: verts.length, verts: verts, cents: cents,
      min: min, max: max });
  });
  return stats;
}
function formatEin06Obj4PositionSection(mesh) {
  function num(x) {
    return x === null || x === undefined || !isFinite(x) ? "-" : String(Math.round(x * 10000) / 10000);
  }
  function zStats(zs) {
    if (!zs.length) return null;
    var sum = 0, mx = -Infinity, mn = Infinity;
    zs.forEach(function (z) { sum += z; if (z > mx) mx = z; if (z < mn) mn = z; });
    return { n: zs.length, mean: sum / zs.length, max: mx, min: mn };
  }
  function zText(label, st) {
    return st
      ? label + " n=" + st.n + " Z平均=" + num(st.mean) + " Z最大=" + num(st.max) + " Z最小=" + num(st.min)
      : label + " n=0（該当なし）";
  }
  /* Z tallies of one subset inside an XY rectangle, over its
     vertices and over its triangle centroids. */
  function overlapTallies(s, ox0, ox1, oy0, oy1, positions) {
    var vz = [], cz = [];
    s.verts.forEach(function (ix) {
      var p = positions[ix];
      if (p && p[0] >= ox0 && p[0] <= ox1 && p[1] >= oy0 && p[1] <= oy1) vz.push(p[2]);
    });
    s.cents.forEach(function (c) {
      if (c[0] >= ox0 && c[0] <= ox1 && c[1] >= oy0 && c[1] <= oy1) cz.push(c[2]);
    });
    return { v: zStats(vz), c: zStats(cz) };
  }
  var positions = mesh.positions || [];
  var stats = ein06Obj4SubsetPositionStats(mesh);
  var bySi = {};
  stats.forEach(function (s) { bySi[s.si] = s; });
  var lines = [];
  lines.push("=== ein06 obj 4: subset別バインドポーズ頂点位置範囲 ===");
  lines.push("（readMeshの静止＝バインドポーズ位置。各subsetが使う固有頂点について集計）");
  stats.forEach(function (s) {
    lines.push("  subset " + s.si + ": tex=" + (s.tex === null || s.tex === undefined ? "なし" : s.tex)
      + " 三角形=" + s.tris + " 固有頂点=" + s.vertCount
      + " X範囲=[" + num(s.min[0]) + ", " + num(s.max[0]) + "]"
      + " Y範囲=[" + num(s.min[1]) + ", " + num(s.max[1]) + "]"
      + " Z範囲=[" + num(s.min[2]) + ", " + num(s.max[2]) + "]");
  });
  lines.push("");
  lines.push("=== ein06 obj 4: subset 27（ベスト tex34）と subset 8／25（ジャケット前身頃 tex27）の XY重なり領域での Z 前後 ===");
  lines.push("（重なり領域＝両subsetの X範囲・Y範囲の共通部分。その内側にある頂点／三角形重心について Z を集計。Z が大きい側が外側＝前面）");
  var vest = bySi[27];
  if (!vest) {
    lines.push("  subset 27 が存在しないため重なり集計なし");
    return lines.join("\n");
  }
  var pooledV = [], pooledC = [];
  [8, 25].forEach(function (otherSi) {
    var other = bySi[otherSi];
    lines.push("  --- subset 27 vs subset " + otherSi + " ---");
    if (!other) {
      lines.push("    subset " + otherSi + " が存在しないため重なりなし");
      return;
    }
    var ox0 = Math.max(vest.min[0], other.min[0]), ox1 = Math.min(vest.max[0], other.max[0]);
    var oy0 = Math.max(vest.min[1], other.min[1]), oy1 = Math.min(vest.max[1], other.max[1]);
    if (!(ox0 <= ox1 && oy0 <= oy1)) {
      lines.push("    XY重なりなし（subset27 X=[" + num(vest.min[0]) + ", " + num(vest.max[0]) + "] Y=[" + num(vest.min[1]) + ", " + num(vest.max[1]) + "]"
        + " / subset" + otherSi + " X=[" + num(other.min[0]) + ", " + num(other.max[0]) + "] Y=[" + num(other.min[1]) + ", " + num(other.max[1]) + "]）");
      return;
    }
    lines.push("    重なり領域: X=[" + num(ox0) + ", " + num(ox1) + "] Y=[" + num(oy0) + ", " + num(oy1) + "]");
    var tv = overlapTallies(vest, ox0, ox1, oy0, oy1, positions);
    var to = overlapTallies(other, ox0, ox1, oy0, oy1, positions);
    lines.push("    subset 27: " + zText("頂点", tv.v) + " / " + zText("三角形重心", tv.c));
    lines.push("    subset " + otherSi + ": " + zText("頂点", to.v) + " / " + zText("三角形重心", to.c));
    if (tv.v && to.v)
      lines.push("    頂点Z平均の前後: " + (tv.v.mean > to.v.mean
        ? "subset 27 が外側（Z平均差 " + num(tv.v.mean - to.v.mean) + "）"
        : to.v.mean > tv.v.mean
          ? "subset " + otherSi + " が外側（Z平均差 " + num(to.v.mean - tv.v.mean) + "）"
          : "両者のZ平均が一致（差 0）"));
    if (tv.c && to.c)
      lines.push("    三角形重心Z平均の前後: " + (tv.c.mean > to.c.mean
        ? "subset 27 が外側（Z平均差 " + num(tv.c.mean - to.c.mean) + "）"
        : to.c.mean > tv.c.mean
          ? "subset " + otherSi + " が外側（Z平均差 " + num(to.c.mean - tv.c.mean) + "）"
          : "両者のZ平均が一致（差 0）"));
    /* Pool this pair's in-overlap Z values for the 8+25
       combined tally below (each jacket panel contributes
       the vertices/centroids inside its own overlap with
       subset 27). */
    other.verts.forEach(function (ix) {
      var p = positions[ix];
      if (p && p[0] >= ox0 && p[0] <= ox1 && p[1] >= oy0 && p[1] <= oy1) pooledV.push(p[2]);
    });
    other.cents.forEach(function (c) {
      if (c[0] >= ox0 && c[0] <= ox1 && c[1] >= oy0 && c[1] <= oy1) pooledC.push(c[2]);
    });
  });
  var pooledVs = zStats(pooledV), pooledCs = zStats(pooledC);
  lines.push("  --- subset 8／25 合算（各ペアの重なり領域に入る頂点／重心を合算） ---");
  lines.push("    subset 8+25: " + zText("頂点", pooledVs) + " / " + zText("三角形重心", pooledCs));
  lines.push("    （subset 27 側の値は上の各ペア行を参照。合算との比較は、各ペアの重なり領域が異なるため参考値）");
  return lines.join("\n");
}
/* ein06Obj4WeightTally / formatEin06Obj4WeightSection:
   ein06 ONLY, obj 4 ONLY — the skin-weight tallies the user
   asked to add to this stem's diagnostic report (2026-12-25,
   「ベストを戻してウェイト診断を入れる」). Background: the
   v59 isolation test proved the white plates ARE subset 27
   (they vanished with the vest hidden), and in bind pose the
   vest lies inside / coplanar with the jacket front panels
   (position section above) — yet posed, it pokes through
   the jacket. The remaining candidate is skinning: if the
   vest's vertices follow different bones than the jacket
   surface they sit under, posing separates the two sheets.
   These helpers therefore measure, from obj 4's rest mesh
   (readMesh(model, 4, true) — the retail bind pose, exactly
   what the census and the position section already read;
   nothing posed, nothing rendered):
   - for subset 27's unique vertices, and likewise for
     subsets 8 / 25 (the jacket front panels, tex27) and
     their pool: the distribution of the DOMINANT bone —
     the index of the largest entry of the vertex's weight
     row (mesh.weights, the palette-slot order readMesh
     returns) — and the weight composition: how many
     vertices are bound to a single bone (exactly one
     nonzero weight) versus blended over several (with the
     per-blend-width breakdown);
   - for each subset-27 vertex: whether the dominant bone
     of the NEAREST subset 8/25 vertex (bind-pose position)
     agrees with its own, tallied as match / mismatch.
   Pure measurement: no spec, repair, material or rendering
   state is touched; the text is only appended to the
   diagnostic report detectEin06Obj4RegionSpecs leaves in
   detectLinedSkirtSpecs.lastReport, which bakeFrame sends
   through reportMeshDiagnostic like before, so it is read
   back through listMeshDiagnostics (stem ein06). */
function ein06Obj4DominantBone(row) {
  if (!row || !row.length) return -1;
  var best = 0, bestW = -Infinity;
  for (var i = 0; i < row.length; i++) {
    if (row[i] > bestW) { bestW = row[i]; best = i; }
  }
  return bestW > 1e-6 ? best : -1;
}
function ein06Obj4WeightTally(mesh, verts) {
  var weights = mesh.weights || [];
  var dom = {}, domByVert = {}, single = 0, blend = 0, blendWidths = {}, none = 0;
  verts.forEach(function (ix) {
    var row = weights[ix];
    var d = ein06Obj4DominantBone(row);
    domByVert[ix] = d;
    if (d < 0) { none++; return; }
    dom[d] = (dom[d] || 0) + 1;
    var nz = 0;
    row.forEach(function (w) { if (w > 1e-6) nz++; });
    if (nz <= 1) single++;
    else { blend++; blendWidths[nz] = (blendWidths[nz] || 0) + 1; }
  });
  return { dom: dom, domByVert: domByVert, single: single, blend: blend,
    blendWidths: blendWidths, none: none, total: verts.length };
}
function formatEin06Obj4WeightSection(mesh) {
  var stats = ein06Obj4SubsetPositionStats(mesh);
  var bySi = {};
  stats.forEach(function (s) { bySi[s.si] = s; });
  var positions = mesh.positions || [];
  function tallyLine(label, t) {
    if (!t) return "  " + label + ": subset が存在しないため集計なし";
    var bones = Object.keys(t.dom).map(Number).sort(function (a, b) { return a - b; });
    var widths = Object.keys(t.blendWidths).map(Number).sort(function (a, b) { return a - b; });
    return "  " + label + ": 固有頂点=" + t.total
      + " 支配骨分布=[" + (bones.length
        ? bones.map(function (b) { return "骨" + b + "=" + t.dom[b]; }).join(", ")
        : "なし") + "]"
      + " 構成: 単一骨=" + t.single + " 複数骨ブレンド=" + t.blend
      + (widths.length
        ? "（" + widths.map(function (n) { return n + "骨=" + t.blendWidths[n]; }).join(", ") + "）"
        : "")
      + " ウェイトなし=" + t.none;
  }
  var lines = [];
  lines.push("=== ein06 obj 4: subset 27／8／25 のスキンウェイト（バインドポーズ） ===");
  lines.push("（readMeshのウェイト行について集計。支配骨＝その頂点のウェイト行で最大のウェイトを持つインデックス。単一骨＝非ゼロウェイトが1つだけ、複数骨ブレンド＝2つ以上）");
  var vest = bySi[27], p8 = bySi[8], p25 = bySi[25];
  var tVest = vest ? ein06Obj4WeightTally(mesh, vest.verts) : null;
  var t8 = p8 ? ein06Obj4WeightTally(mesh, p8.verts) : null;
  var t25 = p25 ? ein06Obj4WeightTally(mesh, p25.verts) : null;
  lines.push(tallyLine("subset 27（ベスト tex34）", tVest));
  lines.push(tallyLine("subset 8（ジャケット前身頃 tex27）", t8));
  lines.push(tallyLine("subset 25（ジャケット前身頃 tex27）", t25));
  /* Pool subsets 8+25 (a vertex shared by both panels counts
     once) for the pooled tally and the nearest-vertex pool. */
  var poolVerts = [], poolSeen = {};
  [p8, p25].forEach(function (s) {
    if (!s) return;
    s.verts.forEach(function (ix) {
      if (poolSeen[ix]) return;
      poolSeen[ix] = true;
      poolVerts.push(ix);
    });
  });
  var tPool = poolVerts.length ? ein06Obj4WeightTally(mesh, poolVerts) : null;
  lines.push(tallyLine("subset 8+25 合算", tPool));
  lines.push("");
  lines.push("=== ein06 obj 4: subset 27 の各頂点と最寄りの subset 8／25 頂点の支配骨比較 ===");
  if (!tVest || !tPool || !poolVerts.length) {
    lines.push("  subset 27 または subset 8／25 が存在しないため比較なし");
    return lines.join("\n");
  }
  var match = 0, mismatch = 0, noTarget = 0, mismatchByPair = {};
  vest.verts.forEach(function (ix) {
    var p = positions[ix];
    if (!p) { noTarget++; return; }
    var bestIx = -1, bestD = Infinity;
    poolVerts.forEach(function (jx) {
      var q = positions[jx];
      if (!q) return;
      var dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
      var dd = dx * dx + dy * dy + dz * dz;
      if (dd < bestD) { bestD = dd; bestIx = jx; }
    });
    if (bestIx < 0) { noTarget++; return; }
    var mine = tVest.domByVert[ix], theirs = tPool.domByVert[bestIx];
    if (mine === theirs) match++;
    else {
      mismatch++;
      var key = "骨" + mine + "→骨" + theirs;
      mismatchByPair[key] = (mismatchByPair[key] || 0) + 1;
    }
  });
  lines.push("  対象 subset27頂点=" + vest.verts.length
    + " 一致=" + match + " 不一致=" + mismatch + " 最寄り頂点なし=" + noTarget);
  var pairKeys = Object.keys(mismatchByPair).sort(function (a, b) {
    return mismatchByPair[b] - mismatchByPair[a];
  });
  if (pairKeys.length)
    lines.push("  不一致の内訳（subset27の支配骨→最寄り頂点の支配骨）: "
      + pairKeys.map(function (k) { return k + "=" + mismatchByPair[k]; }).join(", "));
  return lines.join("\n");
}
/* ein06Obj4BarycentricZ / formatEin06Obj4DepthSection:
   ein06 ONLY, obj 4 ONLY — the measured PROTRUSION (depth
   difference) between subset 27 (the vest, tex34) and the
   jacket front panels (subsets 8 / 25, tex27), added to
   this stem's diagnostic report at the user's request
   (2026-12-25, 「突出量の実測を入れる」). Background: the
   weight section above closed the skinning candidate —
   subset 27 and subsets 8/25 are single-bone (bone 0)
   throughout, so obj 4 moves as one rigid body and the
   posed front/back relation is exactly the bind-pose one;
   the material / culling / draw-order candidates were
   likewise excluded by code reading, leaving the vest's
   actual geometric protrusion past the panels as the
   quantity to measure. The v57/v58 inset shrinks the XZ
   radius by 5 mm, which on slanted vertices retreats the
   front-facing direction by less than 5 mm, so whether
   5 mm was ever enough is decidable only from this number.
   Method, from obj 4's rest mesh (readMesh(model, 4,
   true) — the retail bind pose, exactly what the census,
   the position section and the weight section already
   read; nothing posed, nothing rendered):
   - for each triangle of subset 27: take its centroid's
     (x, y), find a triangle of subsets 8/25 whose XY
     projection contains that point, and compute
     diff = vest Z − panel Z at that (x, y), each side's Z
     barycentrically interpolated from its own triangle's
     vertices at the point (for the vest the point is its
     own centroid, so its interpolated Z is the centroid Z);
   - tally: how many vest triangles could be compared,
     how many have diff > 0 (vest in front), the maximum
     diff, the mean of the positive diffs, and the
     distribution of the positive diffs over 0–2 mm /
     2–5 mm / 5–10 mm / over 10 mm (model units are
     metres, so mm = diff × 1000);
   - a vest triangle with no containing panel triangle
     (or a degenerate XY projection on either side) is
     counted only as 比較対象なし.
   When several panel triangles contain the point, the
   first in subset order (8 before 25, then face order)
   is used. Pure measurement: no spec, repair, material
   or rendering state is touched — the v57/v58 inset and
   every other display path are exactly as before; the
   text is only appended to the diagnostic report
   detectEin06Obj4RegionSpecs leaves in
   detectLinedSkirtSpecs.lastReport, which bakeFrame sends
   through reportMeshDiagnostic like before, so it is read
   back through listMeshDiagnostics (stem ein06). */
function ein06Obj4BarycentricZ(px, py, pa, pb, pc) {
  var d = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
  if (!isFinite(d) || Math.abs(d) < 1e-12) return null;
  var w0 = ((pb[1] - pc[1]) * (px - pc[0]) + (pc[0] - pb[0]) * (py - pc[1])) / d;
  var w1 = ((pc[1] - pa[1]) * (px - pc[0]) + (pa[0] - pc[0]) * (py - pc[1])) / d;
  var w2 = 1 - w0 - w1;
  var EPS = -1e-9;
  if (w0 < EPS || w1 < EPS || w2 < EPS) return null;
  return w0 * pa[2] + w1 * pb[2] + w2 * pc[2];
}
function ein06Obj4TrianglesOf(mesh, si) {
  var tris = [];
  var sub = (mesh.subsets || [])[si];
  if (!sub || !sub[1]) return tris;
  var faces = sub[1], positions = mesh.positions || [];
  for (var t = 0; t + 2 < faces.length; t += 3) {
    var pa = positions[faces[t]], pb = positions[faces[t + 1]], pc = positions[faces[t + 2]];
    if (!pa || !pb || !pc) continue;
    tris.push([pa, pb, pc]);
  }
  return tris;
}
function formatEin06Obj4DepthSection(mesh) {
  function mm(x) {
    return x === null || x === undefined || !isFinite(x)
      ? "-" : String(Math.round(x * 100000) / 100);
  }
  var vestTris = ein06Obj4TrianglesOf(mesh, 27);
  var panelTris = ein06Obj4TrianglesOf(mesh, 8).concat(ein06Obj4TrianglesOf(mesh, 25));
  var compared = 0, noTarget = 0, positive = 0;
  var maxDiff = null, posSum = 0;
  var bins = [0, 0, 0, 0]; /* 0–2mm / 2–5mm / 5–10mm / 10mm超 */
  vestTris.forEach(function (tri) {
    var cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    var cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    var vestZ = ein06Obj4BarycentricZ(cx, cy, tri[0], tri[1], tri[2]);
    if (vestZ === null) { noTarget++; return; }
    var panelZ = null;
    for (var j = 0; j < panelTris.length; j++) {
      var pt = panelTris[j];
      panelZ = ein06Obj4BarycentricZ(cx, cy, pt[0], pt[1], pt[2]);
      if (panelZ !== null) break;
    }
    if (panelZ === null) { noTarget++; return; }
    compared++;
    var diff = vestZ - panelZ;
    if (maxDiff === null || diff > maxDiff) maxDiff = diff;
    if (diff > 0) {
      positive++;
      posSum += diff;
      var dmm = diff * 1000;
      if (dmm <= 2) bins[0]++;
      else if (dmm <= 5) bins[1]++;
      else if (dmm <= 10) bins[2]++;
      else bins[3]++;
    }
  });
  var lines = [];
  lines.push("=== ein06 obj 4: subset 27（ベスト tex34）と subset 8／25（ジャケット前身頃 tex27）の深度差（突出量実測） ===");
  lines.push("（readMeshのバインドポーズ位置で計測。subset 27 の各三角形について、重心の (x, y) を XY 平面で含む subset 8／25 の三角形を探し、その (x, y) における両側の Z を重心座標で補間して diff = ベストZ − 前身頃Z を求めた。diff > 0 がベストが前。単位 mm はモデル単位（m）×1000）");
  lines.push("  対象 subset27三角形=" + vestTris.length
    + " 前身頃三角形（subset 8+25）=" + panelTris.length);
  lines.push("  比較できた三角形=" + compared + " 比較対象なし=" + noTarget);
  lines.push("  diff > 0（ベストが前）=" + positive
    + " diff最大値=" + (maxDiff === null ? "-" : mm(maxDiff) + "mm")
    + " 正のdiffの平均=" + (positive ? mm(posSum / positive) + "mm" : "-"));
  lines.push("  正のdiffの分布: 0〜2mm=" + bins[0]
    + " 2〜5mm=" + bins[1]
    + " 5〜10mm=" + bins[2]
    + " 10mm超=" + bins[3]);
  return lines.join("\n");
}
/* ein06Obj4RayTriIntersect / ein06Obj4RayFirstHit /
   formatEin06Obj4RaySection: ein06 ONLY, obj 4 ONLY — the
   ALL-SUBSET ray measurement for subset 27 (the vest,
   tex34), added to this stem's diagnostic report at the
   user's request (2026-12-25, 「全 subset 相手の実測を
   入れる」). Background: the depth section above compares
   the vest only against the jacket front panels (subsets
   8/25) and only inside their XY overlap — on device it
   found the vest BEHIND the panels on every compared
   triangle (diff max −2.47 mm, in-front count 0), while 65
   of the vest's 99 triangles fall outside the panels' XY
   range altogether and overlap the shell subsets (0/2,
   tex21/23) instead. The comparison target was therefore
   the wrong one for most of the vest. This section drops
   the named-counterpart assumption entirely and measures
   the vest against EVERY other subset of obj 4.
   Method, from obj 4's rest mesh (readMesh(model, 4,
   true) — the retail bind pose, exactly what the census,
   the position / weight / depth sections already read;
   nothing posed, nothing rendered):
   - for each triangle of subset 27: from its centroid,
     cast a ray along the triangle's geometric normal
     (the cross product of its edges in winding order,
     normalised — the face's outward direction), and find
     the FIRST intersection with any triangle of obj 4
     that does not belong to subset 27 (two-sided
     Möller–Trumbore, hits at t <= 1e-7 m ignored so the
     vest's own plane cannot self-report). Record the
     distance and the subset the hit triangle belongs to;
     no hit means 外側に何も無い for that triangle.
   - cast the same ray INWARD (the negated normal): a hit
     means another subset's face lies directly behind the
     vest triangle along its own normal, i.e. the vest
     sits OUTSIDE (in front of) that face, by the hit
     distance — the protrusion amount against that face.
   - tally: outward — how many vest triangles have a face
     outside them, the maximum and mean of those first-hit
     distances, and the no-hit count; inward — how many
     vest triangles protrude outside another face, the
     maximum protrusion, and the breakdown of the
     protruded-through (突き抜け先) subsets over the
     inward first hits (the outward first-hit subsets are
     tallied too, as the covering-face breakdown).
   A vest triangle whose geometric normal is degenerate
   (zero area) casts no ray and is counted only as
   法線なし.
   Position addition (2026-12-25, user's instruction:
   「重心位置の一覧を足す」): the section also lists, for
   every vest triangle whose OUTWARD ray found nothing
   outside it (外側に何も無い), that triangle's centroid
   (x, y, z in model units, 3 decimals), and tallies how
   those centroids distribute against subset 27's full
   width and height (the X / Y ranges over all of subset
   27's vertices): the centroids' own X and Y ranges, each
   also expressed as the percentage span of the full
   range they cover. This is what decides whether the
   outward-exposed triangles are the jacket's legitimate
   front opening or a sheet poking out past the shell —
   the v62 tallies alone carried no positions. Pure measurement: no spec, repair, material
   or rendering state is touched — the v57/v58 inset and
   every other display path are exactly as before; the
   text is only appended to the diagnostic report
   detectEin06Obj4RegionSpecs leaves in
   detectLinedSkirtSpecs.lastReport, which bakeFrame sends
   through reportMeshDiagnostic like before, so it is read
   back through listMeshDiagnostics (stem ein06). */
function ein06Obj4RayTriIntersect(ox, oy, oz, dx, dy, dz, pa, pb, pc) {
  var e1x = pb[0] - pa[0], e1y = pb[1] - pa[1], e1z = pb[2] - pa[2];
  var e2x = pc[0] - pa[0], e2y = pc[1] - pa[1], e2z = pc[2] - pa[2];
  var px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  var det = e1x * px + e1y * py + e1z * pz;
  if (!isFinite(det) || Math.abs(det) < 1e-12) return null;
  var inv = 1 / det;
  var tx = ox - pa[0], ty = oy - pa[1], tz = oz - pa[2];
  var u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  var qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  var v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;
  var t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (!isFinite(t) || t <= 1e-7) return null;
  return t;
}
function ein06Obj4RayFirstHit(ox, oy, oz, dx, dy, dz, targets) {
  var best = null, bestSubset = -1;
  for (var j = 0; j < targets.length; j++) {
    var tg = targets[j];
    var t = ein06Obj4RayTriIntersect(ox, oy, oz, dx, dy, dz, tg.tri[0], tg.tri[1], tg.tri[2]);
    if (t !== null && (best === null || t < best)) { best = t; bestSubset = tg.subset; }
  }
  return best === null ? null : { dist: best, subset: bestSubset };
}
function formatEin06Obj4RaySection(mesh) {
  function mm(x) {
    return x === null || x === undefined || !isFinite(x)
      ? "-" : String(Math.round(x * 100000) / 100);
  }
  function breakdown(map) {
    var keys = Object.keys(map).sort(function (a, b) { return Number(a) - Number(b); });
    if (!keys.length) return "なし";
    return keys.map(function (k) { return "subset " + k + "=" + map[k]; }).join(", ");
  }
  var vestTris = ein06Obj4TrianglesOf(mesh, 27);
  var targets = [];
  var subsets = mesh.subsets || [];
  for (var si = 0; si < subsets.length; si++) {
    if (si === 27) continue;
    var tris = ein06Obj4TrianglesOf(mesh, si);
    for (var q = 0; q < tris.length; q++) targets.push({ subset: si, tri: tris[q] });
  }
  var noNormal = 0;
  var outHit = 0, outNone = 0, outMax = null, outSum = 0;
  var outNoneCentroids = [];
  var outBySubset = {};
  var inHit = 0, inMax = null;
  var inBySubset = {};
  vestTris.forEach(function (tri) {
    var ax = tri[0][0], ay = tri[0][1], az = tri[0][2];
    var e1x = tri[1][0] - ax, e1y = tri[1][1] - ay, e1z = tri[1][2] - az;
    var e2x = tri[2][0] - ax, e2y = tri[2][1] - ay, e2z = tri[2][2] - az;
    var nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    var nl = Math.hypot(nx, ny, nz);
    if (!(nl > 1e-12)) { noNormal++; return; }
    nx /= nl; ny /= nl; nz /= nl;
    var cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    var cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    var cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
    var out = ein06Obj4RayFirstHit(cx, cy, cz, nx, ny, nz, targets);
    if (out) {
      outHit++;
      outSum += out.dist;
      if (outMax === null || out.dist > outMax) outMax = out.dist;
      outBySubset[out.subset] = (outBySubset[out.subset] || 0) + 1;
    } else {
      outNone++;
      outNoneCentroids.push([cx, cy, cz]);
    }
    var inw = ein06Obj4RayFirstHit(cx, cy, cz, -nx, -ny, -nz, targets);
    if (inw) {
      inHit++;
      if (inMax === null || inw.dist > inMax) inMax = inw.dist;
      inBySubset[inw.subset] = (inBySubset[inw.subset] || 0) + 1;
    }
  });
  var lines = [];
  lines.push("=== ein06 obj 4: subset 27（ベスト tex34）の全 subset 相手レイ実測 ===");
  lines.push("（readMeshのバインドポーズ位置で計測。subset 27 の各三角形について、重心からその三角形の幾何法線の外向き方向へレイを飛ばし、obj 4 の subset 27 以外の全三角形との最初の交差までの距離と交差先の subset 番号を求めた。交差が無い三角形は「外側に何も無い」。あわせて内向きレイでも同様に測り、内向きレイで先に他の面に当たる三角形を、ベストがその面より外側に出ているものとして数えた。単位 mm はモデル単位（m）×1000）");
  lines.push("  対象 subset27三角形=" + vestTris.length
    + " 比較対象三角形（subset27以外の全 subset）=" + targets.length
    + " 法線なし（計測不能）=" + noNormal);
  lines.push("  外向きレイ: 外側に面がある三角形=" + outHit
    + " 距離最大=" + (outMax === null ? "-" : mm(outMax) + "mm")
    + " 距離平均=" + (outHit ? mm(outSum / outHit) + "mm" : "-")
    + " 外側に何も無い三角形=" + outNone);
  lines.push("  外向きレイの最初の交差先 subset 別内訳: " + breakdown(outBySubset));
  lines.push("  内向きレイ: 外側に出ている三角形=" + inHit
    + " 最大突出量=" + (inMax === null ? "-" : mm(inMax) + "mm"));
  lines.push("  突き抜け先 subset 別内訳（内向きレイの最初の交差先）: " + breakdown(inBySubset));
  /* Position addition (2026-12-25): the centroids of the
     outward-nothing triangles, and their distribution
     against subset 27's full width / height. The full
     ranges run over every vertex of every subset-27
     triangle; each centroid range endpoint is also given
     as its percentage position within the full range
     (0% = the full range's min edge, 100% = its max
     edge), so the exposed patch's placement inside the
     vest sheet reads directly. */
  function f3(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(3); }
  function pct(x, lo, hi) {
    if (lo === null || hi === null || !(hi > lo) || !isFinite(x)) return "-";
    return String(Math.round((x - lo) / (hi - lo) * 1000) / 10) + "%";
  }
  var fullXMin = null, fullXMax = null, fullYMin = null, fullYMax = null;
  vestTris.forEach(function (tri) {
    tri.forEach(function (p) {
      if (fullXMin === null || p[0] < fullXMin) fullXMin = p[0];
      if (fullXMax === null || p[0] > fullXMax) fullXMax = p[0];
      if (fullYMin === null || p[1] < fullYMin) fullYMin = p[1];
      if (fullYMax === null || p[1] > fullYMax) fullYMax = p[1];
    });
  });
  lines.push("  外側に何も無い三角形の重心一覧（モデル単位）:");
  if (!outNoneCentroids.length) {
    lines.push("    （なし）");
  } else {
    outNoneCentroids.forEach(function (c, i) {
      lines.push("    #" + (i + 1) + " (" + f3(c[0]) + ", " + f3(c[1]) + ", " + f3(c[2]) + ")");
    });
    var cXMin = null, cXMax = null, cYMin = null, cYMax = null;
    outNoneCentroids.forEach(function (c) {
      if (cXMin === null || c[0] < cXMin) cXMin = c[0];
      if (cXMax === null || c[0] > cXMax) cXMax = c[0];
      if (cYMin === null || c[1] < cYMin) cYMin = c[1];
      if (cYMax === null || c[1] > cYMax) cYMax = c[1];
    });
    lines.push("  外側に何も無い重心の分布: subset27全体 X範囲=[" + f3(fullXMin) + "〜" + f3(fullXMax)
      + "] Y範囲=[" + f3(fullYMin) + "〜" + f3(fullYMax) + "] に対して");
    lines.push("    X範囲=[" + f3(cXMin) + "〜" + f3(cXMax) + "]（全体幅の "
      + pct(cXMin, fullXMin, fullXMax) + "〜" + pct(cXMax, fullXMin, fullXMax) + "）"
      + " Y範囲=[" + f3(cYMin) + "〜" + f3(cYMax) + "]（全体高の "
      + pct(cYMin, fullYMin, fullYMax) + "〜" + pct(cYMax, fullYMin, fullYMax) + "）");
  }
  return lines.join("\n");
}
/* ein06Obj4SampleTextureAt /
   formatEin06Obj4TextureSampleSection: ein06 ONLY, obj 4
   ONLY — the TEXTURE-SAMPLE measurement for subset 27
   (the vest, tex34), added to this stem's diagnostic
   report at the user's request (2026-12-25, 「続けてね」).
   Background: the cross-object ray measurement closed
   the covering-face line — no other object's face covers
   the vest's exposed band — while the user's screenshot
   shows subset 27 itself rendering mostly in a pale
   flat colour with only a few small squares in a dark
   colour (the colour the user identifies as the vest's
   real colour). The remaining candidate is the vest's
   own texture lookup: triangles whose UVs land on a
   pale part of tex34 render pale, triangles whose UVs
   land on the dark part render dark. This section
   measures exactly that, decoding through the texture
   report's OWN real data path, unchanged
   (texturePayloads(model, true) + texDecode — no PNG
   round-trip, no second decoder):
   - for EVERY triangle of subset 27: its UV barycentre
     (the mean of its three vertices' authored UVs, from
     the same readMesh(model, 4, true) bind-pose mesh
     the other sections read) and the actual RGB tex34
     shows at that UV, sampled at the nearest texel
     (the display's sampler wraps REPEAT on both axes,
     so the barycentre is wrapped into [0, 1) before
     the texel is taken — the texel the display's
     barycentre fragment reads);
   - subset 27's overall UV range (min / max of u and
     of v over all its vertices) and the sampled
     colours' luminance distribution (min, quartiles,
     max and mean of 0.299R + 0.587G + 0.114B over the
     per-triangle samples), so the pale / dark split is
     a number, not an impression;
   - as CONTROLS, the same UV range and luminance
     aggregates (no per-triangle listing) for subset 8
     (tex27, the jacket front) and subset 29 (tex36,
     the white shirt), whose on-screen colours read
     correctly.
   Each subset is sampled against its OWN base texture
   (linedBaseTexture of its material key). A subset
   that is missing, whose material carries no base
   texture, whose payload carries an error, or whose
   decode fails is reported サンプル不可 and the rest
   still measure. Pure measurement: no spec, repair,
   material or rendering state is touched; the text is
   only appended to the diagnostic report
   detectEin06Obj4RegionSpecs leaves in
   detectLinedSkirtSpecs.lastReport, which bakeFrame
   sends through reportMeshDiagnostic like before, so
   it is read back through listMeshDiagnostics
   (stem ein06). */
function ein06Obj4SampleTextureAt(decoded, u, v) {
  var tex = decoded[0], rgba = decoded[1];
  var w = tex.width, h = tex.height;
  if (!(w > 0) || !(h > 0) || !rgba || rgba.length < w * h * 4) return null;
  var uu = u - Math.floor(u), vv = v - Math.floor(v);
  var x = Math.floor(uu * w); if (x > w - 1) x = w - 1;
  var y = Math.floor(vv * h); if (y > h - 1) y = h - 1;
  var o = (y * w + x) * 4;
  return [rgba[o], rgba[o + 1], rgba[o + 2]];
}
function formatEin06Obj4TextureSampleSection(model, mesh) {
  function f4(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(4); }
  function lum1(x) { return x === null || x === undefined || !isFinite(x) ? "-" : String(Math.round(x * 10) / 10); }
  var lines = [];
  lines.push("=== ein06 obj 4: テクスチャサンプル実測（subset 27 ベスト／対照 subset 8・29） ===");
  var payloads;
  try { payloads = texturePayloads(model, true); }
  catch (e) {
    lines.push("  （texturePayloads の取得に失敗: " + (e && e.message ? e.message : String(e)) + "）");
    return lines.join("\n");
  }
  lines.push("（テクスチャ送信処理と同じ実データ（texturePayloads + texDecode）でデコードし、各三角形の UV 重心（3頂点の UV の平均）で、その subset のベーステクスチャを最近傍テクセルでサンプルした実色。サンプラは両軸 REPEAT のため重心は [0,1) に折り返してからテクセルを取る。輝度 = 0.299R + 0.587G + 0.114B、四分位は三角形ごとのサンプル輝度に対するもの）");
  var decodedCache = {};
  function decode(texIndex) {
    if (Object.prototype.hasOwnProperty.call(decodedCache, texIndex)) return decodedCache[texIndex];
    var got = null;
    var entry = payloads[texIndex];
    if (entry && !entry[4]) {
      try { got = texDecode(entry[1], entry[2], entry[3]); } catch (e) { got = null; }
    }
    decodedCache[texIndex] = got;
    return got;
  }
  function measureSubset(si, listTriangles) {
    var sub = (mesh.subsets || [])[si];
    var label = "subset " + si;
    if (!sub || !sub[1]) { lines.push("  " + label + ": （subset なし）"); return; }
    var texIndex = linedBaseTexture(sub[0]);
    if (texIndex === null || texIndex === undefined) {
      lines.push("  " + label + ": サンプル不可（ベーステクスチャなし）");
      return;
    }
    label += "（tex" + texIndex + "）";
    var decoded = decode(texIndex);
    if (!decoded) {
      lines.push("  " + label + ": サンプル不可（tex" + texIndex + " のペイロードエラーまたはデコード失敗）");
      return;
    }
    var tex = decoded[0];
    var faces = sub[1], uvs = mesh.uvs || [];
    var triCount = 0;
    var uMin = null, uMax = null, vMin = null, vMax = null;
    var lums = [];
    var rows = [];
    for (var t = 0; t + 2 < faces.length; t += 3) {
      var triUvs = [];
      var ok = true;
      for (var k = 0; k < 3; k++) {
        var uv = uvs[faces[t + k]];
        if (!uv) { ok = false; break; }
        triUvs.push(uv);
        if (uMin === null || uv[0] < uMin) uMin = uv[0];
        if (uMax === null || uv[0] > uMax) uMax = uv[0];
        if (vMin === null || uv[1] < vMin) vMin = uv[1];
        if (vMax === null || uv[1] > vMax) vMax = uv[1];
      }
      if (!ok) continue;
      triCount++;
      var cu = (triUvs[0][0] + triUvs[1][0] + triUvs[2][0]) / 3;
      var cv = (triUvs[0][1] + triUvs[1][1] + triUvs[2][1]) / 3;
      var rgb = ein06Obj4SampleTextureAt(decoded, cu, cv);
      if (rgb) lums.push(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]);
      if (listTriangles) {
        rows.push("    #" + triCount + " UV重心=(" + f4(cu) + ", " + f4(cv) + ") 色 "
          + (rgb ? "R=" + rgb[0] + " G=" + rgb[1] + " B=" + rgb[2] : "サンプル不可"));
      }
    }
    lines.push("  " + label + " (" + tex.width + "x" + tex.height + "): 三角形=" + triCount);
    lines.push("    UV範囲: u [" + f4(uMin) + "〜" + f4(uMax) + "] v [" + f4(vMin) + "〜" + f4(vMax) + "]");
    if (lums.length) {
      var sorted = lums.slice().sort(function (a, b) { return a - b; });
      function quartile(p) {
        var pos = p * (sorted.length - 1);
        var lo = Math.floor(pos), hi = Math.ceil(pos);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
      }
      var sum = 0;
      sorted.forEach(function (x) { sum += x; });
      lines.push("    サンプル色の輝度集計: 最小=" + lum1(sorted[0])
        + " 第1四分位=" + lum1(quartile(0.25))
        + " 中央値=" + lum1(quartile(0.5))
        + " 第3四分位=" + lum1(quartile(0.75))
        + " 最大=" + lum1(sorted[sorted.length - 1])
        + " 平均=" + lum1(sum / sorted.length)
        + "（サンプル数=" + sorted.length + "）");
    } else {
      lines.push("    サンプル色の輝度集計: （サンプルなし）");
    }
    rows.forEach(function (r) { lines.push(r); });
  }
  measureSubset(27, true);
  lines.push("  --- 対照（UV範囲と集計のみ） ---");
  measureSubset(8, false);
  measureSubset(29, false);
  return lines.join("\n");
}
/* ein06GlbParse / ein06GlbAccessorFloats / ein06GlbAccessorInts /
   ein06Fnv1aHex / ein06PngDecodeRgba /
   formatEin06GlbTextureSection: ein06 ONLY — the GLB-SIDE
   texture measurement, added to this stem's diagnostic
   report at the user's request (2026-12-25, 「つづけて」).
   Background: the texture-sample section above settled the
   source side on device — tex34 contains NO pale colour
   anywhere (every row's luminance is 64–104, fully opaque)
   and every one of subset 27's 99 triangles samples a dark
   colour at its UV barycentre (median luminance 87) — yet
   on screen most of subset 27 still renders pale. The pale
   colour therefore enters somewhere between the GLB the
   bake writes and the screen. This section measures the
   GLB the bake ACTUALLY wrote out (the exact bytes
   bakeFrame's packGlb produced for this session's first
   bake, parsed back here — nothing is re-exported or
   re-encoded):
   - for obj 4 subset 27's GLB primitive (emitMesh writes
     one primitive per subset, in subset order, so
     primitive 27 of obj 4's mesh IS subset 27): the index
     of the image its material's baseColorTexture resolves
     to (material → texture → source image), and, for
     EVERY triangle — numbered exactly as the
     texture-sample section numbers them, in subset face
     order — the actual RGB of that embedded image sampled
     at the triangle's UV barycentre computed from the UV
     values WRITTEN INTO THE GLB (its TEXCOORD_0 accessor,
     read back from the binary chunk, sampled with the
     same nearest-texel / REPEAT-wrap sampler as the
     source-side section); plus the GLB-side UV range over
     the subset's referenced vertices and the sampled
     colours' luminance aggregate (min, quartiles, max,
     mean — the same statistics as the source-side
     section, so the two are directly comparable);
   - the embedded image's pixel dimensions, and whether
     it is IDENTICAL to the tex34 the texture report sent
     (the model's own tex34 decoded through
     texturePayloads + texDecode, the source-side
     section's data path): identity is decided by an
     exact pixel-for-pixel comparison, with FNV-1a hashes
     of both pixel arrays (and of the embedded PNG bytes)
     printed so the comparison is auditable;
   - as a CONTROL, the same measurement for subset 29
     (tex36): image index, embedded-image sample aggregate
     and the tex36 identity verdict (no per-triangle
     listing).
   The embedded PNG is decoded here (chunk walk, IDAT
   inflate through DecompressionStream — the exact
   inverse of pngEncode's CompressionStream — and
   unfiltering for colour types 6 / 2 / 0, bit depth 8,
   no interlace; anything else is reported デコード不可
   and the rest still measures). Pure measurement: the
   GLB bytes, readMesh, the census, the one-siding, the
   inward inset, the region audit and every earlier
   section are untouched; the text is appended to the
   report bakeFrame sends through reportMeshDiagnostic,
   so it is read back through listMeshDiagnostics
   (stem ein06) like the previous ein06 reports. */
function ein06GlbParse(glb) {
  if (!glb || glb.length < 20) return null;
  var d = DV(glb);
  if (d.getUint32(0, true) !== 0x46546c67 || d.getUint32(4, true) !== 2) return null;
  var jsonLen = d.getUint32(12, true);
  var jsonType = "";
  for (var i = 0; i < 4; i++) jsonType += String.fromCharCode(glb[16 + i]);
  if (jsonType !== "JSON") return null;
  var json;
  try {
    json = JSON.parse(new TextDecoder("utf-8").decode(glb.subarray(20, 20 + jsonLen)));
  } catch (e) { return null; }
  var binOff = 20 + jsonLen, bin = new Uint8Array(0);
  if (binOff + 8 <= glb.length) {
    var binLen = d.getUint32(binOff, true);
    var binType = "";
    for (var j = 0; j < 4; j++) binType += String.fromCharCode(glb[binOff + 4 + j]);
    if (binType === "BIN\0") bin = glb.subarray(binOff + 8, binOff + 8 + binLen);
  }
  return { json: json, bin: bin };
}
function ein06GlbViewBytes(parsed, viewIndex) {
  var views = parsed.json.bufferViews || [];
  var view = views[viewIndex];
  if (!view) return null;
  var off = view.byteOffset || 0;
  if (off < 0 || off + view.byteLength > parsed.bin.length) return null;
  return parsed.bin.subarray(off, off + view.byteLength);
}
function ein06GlbAccessorFloats(parsed, accessorIndex) {
  var accessors = parsed.json.accessors || [];
  var acc = accessors[accessorIndex];
  if (!acc || acc.componentType !== 5126) return null;
  var widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  var width = widths[acc.type];
  if (!width) return null;
  var bytes = ein06GlbViewBytes(parsed, acc.bufferView);
  if (!bytes) return null;
  var d = DV(bytes);
  var base = acc.byteOffset || 0;
  var out = new Float32Array(acc.count * width);
  for (var i = 0; i < out.length; i++) {
    var o = base + i * 4;
    if (o + 4 > bytes.length) return null;
    out[i] = d.getFloat32(o, true);
  }
  return { width: width, count: acc.count, data: out };
}
function ein06GlbAccessorInts(parsed, accessorIndex) {
  var accessors = parsed.json.accessors || [];
  var acc = accessors[accessorIndex];
  if (!acc || acc.type !== "SCALAR") return null;
  var compSize = acc.componentType === 5123 ? 2 : acc.componentType === 5125 ? 4 : 0;
  if (!compSize) return null;
  var bytes = ein06GlbViewBytes(parsed, acc.bufferView);
  if (!bytes) return null;
  var d = DV(bytes);
  var base = acc.byteOffset || 0;
  var out = new Uint32Array(acc.count);
  for (var i = 0; i < acc.count; i++) {
    var o = base + i * compSize;
    if (o + compSize > bytes.length) return null;
    out[i] = compSize === 2 ? d.getUint16(o, true) : d.getUint32(o, true);
  }
  return out;
}
function ein06Fnv1aHex(bytes) {
  var h = 0x811c9dc5;
  for (var i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}
function ein06PngDecodeRgba(png) {
  function fail(msg) { return Promise.reject(new Error(msg)); }
  if (!png || png.length < 8) return fail("PNG が短すぎる");
  var sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (var s = 0; s < 8; s++) if (png[s] !== sig[s]) return fail("PNG 署名が不正");
  var width = 0, height = 0, bitDepth = 0, colorType = -1, interlace = 0;
  var idatParts = [], idatLen = 0;
  var pos = 8;
  while (pos + 8 <= png.length) {
    /* chunk lengths are big-endian */
    var len = ((png[pos] << 24) | (png[pos + 1] << 16) | (png[pos + 2] << 8) | png[pos + 3]) >>> 0;
    var kind = "";
    for (var c = 0; c < 4; c++) kind += String.fromCharCode(png[pos + 4 + c]);
    var dataOff = pos + 8;
    if (dataOff + len > png.length) return fail("PNG チャンクが範囲外");
    if (kind === "IHDR" && len >= 13) {
      width = ((png[dataOff] << 24) | (png[dataOff + 1] << 16) | (png[dataOff + 2] << 8) | png[dataOff + 3]) >>> 0;
      height = ((png[dataOff + 4] << 24) | (png[dataOff + 5] << 16) | (png[dataOff + 6] << 8) | png[dataOff + 7]) >>> 0;
      bitDepth = png[dataOff + 8];
      colorType = png[dataOff + 9];
      interlace = png[dataOff + 12];
    } else if (kind === "IDAT") {
      idatParts.push(png.subarray(dataOff, dataOff + len));
      idatLen += len;
    } else if (kind === "IEND") {
      break;
    }
    pos = dataOff + len + 4;
  }
  if (!width || !height) return fail("IHDR が無い");
  if (bitDepth !== 8) return fail("bit depth " + bitDepth + " は未対応");
  if (interlace !== 0) return fail("インターレース PNG は未対応");
  var channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!channels) return fail("color type " + colorType + " は未対応");
  if (typeof DecompressionStream === "undefined") return fail("DecompressionStream が利用できない");
  var idat = new Uint8Array(idatLen), io = 0;
  idatParts.forEach(function (p) { idat.set(p, io); io += p.length; });
  var stream = new DecompressionStream("deflate");
  var writer = stream.writable.getWriter(); writer.write(idat); writer.close();
  return new Response(stream.readable).arrayBuffer().then(function (ab) {
    var raw = new Uint8Array(ab);
    var stride = width * channels;
    if (raw.length < (stride + 1) * height) throw new Error("展開後の PNG データが不足");
    var px = new Uint8Array(stride * height);
    for (var y = 0; y < height; y++) {
      var filter = raw[y * (stride + 1)];
      var rowOff = y * (stride + 1) + 1, outOff = y * stride, prevOff = outOff - stride;
      for (var x = 0; x < stride; x++) {
        var v = raw[rowOff + x];
        var a = x >= channels ? px[outOff + x - channels] : 0;
        var b = y > 0 ? px[prevOff + x] : 0;
        var cc = (x >= channels && y > 0) ? px[prevOff + x - channels] : 0;
        if (filter === 0) { /* そのまま */ }
        else if (filter === 1) v = (v + a) & 255;
        else if (filter === 2) v = (v + b) & 255;
        else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
        else if (filter === 4) {
          var p = a + b - cc;
          var pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
          v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : cc)) & 255;
        } else {
          throw new Error("PNG フィルタ " + filter + " は未対応");
        }
        px[outOff + x] = v;
      }
    }
    var rgba = new Uint8Array(width * height * 4);
    for (var i = 0, n = width * height; i < n; i++) {
      if (channels === 4) { rgba.set(px.subarray(i * 4, i * 4 + 4), i * 4); }
      else if (channels === 3) {
        rgba[i * 4] = px[i * 3]; rgba[i * 4 + 1] = px[i * 3 + 1]; rgba[i * 4 + 2] = px[i * 3 + 2]; rgba[i * 4 + 3] = 255;
      } else {
        rgba[i * 4] = px[i]; rgba[i * 4 + 1] = px[i]; rgba[i * 4 + 2] = px[i]; rgba[i * 4 + 3] = 255;
      }
    }
    return { width: width, height: height, rgba: rgba };
  });
}
function formatEin06GlbTextureSection(glb, model) {
  function f4(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(4); }
  function lum1(x) { return x === null || x === undefined || !isFinite(x) ? "-" : String(Math.round(x * 10) / 10); }
  var lines = [];
  lines.push("=== ein06 GLB側テクスチャ実測: obj 4 subset 27（ベスト tex34）／対照 subset 29（tex36） ===");
  lines.push("（この bake が実際に書き出した GLB バイト列を解析し直した実測。subset 27 の GLB プリミティブについて、そのマテリアルが参照する image の埋め込み PNG をデコードし、GLB に書き出された UV 値（TEXCOORD_0 アクセサ）から各三角形の UV 重心を作って最近傍テクセルでサンプルした実色。三角形番号はテクスチャサンプル実測（上のセクション）と同一（subset の面順、1始まり）。同一性は、モデルテクスチャとして送られたテクスチャを texturePayloads + texDecode でデコードしたピクセル列との完全比較で判定し、両ピクセル列と埋め込み PNG バイト列の FNV-1a ハッシュも併記する。輝度 = 0.299R + 0.587G + 0.114B）");
  var parsed = ein06GlbParse(glb);
  if (!parsed) {
    lines.push("  （GLB の解析に失敗）");
    return Promise.resolve(lines.join("\n"));
  }
  var gj = parsed.json;
  var meshIndex = -1, meshName = "";
  (gj.nodes || []).forEach(function (node) {
    if (meshIndex >= 0 || !node || typeof node.name !== "string") return;
    if (/_obj_4$/.test(node.name) && node.mesh !== undefined && node.mesh !== null) {
      meshIndex = node.mesh;
      meshName = node.name;
    }
  });
  var mesh = meshIndex >= 0 && gj.meshes ? gj.meshes[meshIndex] : null;
  if (!mesh || !mesh.primitives) {
    lines.push("  （obj 4 の GLB メッシュが見つからない）");
    return Promise.resolve(lines.join("\n"));
  }
  lines.push("  obj 4 の GLB メッシュ: nodes の \"" + meshName + "\" → meshes[" + meshIndex + "]（primitives=" + mesh.primitives.length + "）");
  /* The model's own textures, decoded through the texture
     report's own data path, for the identity comparison. */
  var payloads = null;
  try { payloads = texturePayloads(model, true); } catch (e) { payloads = null; }
  var texDecodedCache = {};
  function decodeModelTex(texIndex) {
    if (Object.prototype.hasOwnProperty.call(texDecodedCache, texIndex)) return texDecodedCache[texIndex];
    var got = null;
    var entry = payloads ? payloads[texIndex] : null;
    if (entry && !entry[4]) {
      try { got = texDecode(entry[1], entry[2], entry[3]); } catch (e) { got = null; }
    }
    texDecodedCache[texIndex] = got;
    return got;
  }
  var mesh4 = null;
  try { mesh4 = readMesh(model, 4, true); } catch (e) { mesh4 = null; }
  function expectedTex(si) {
    var sub = mesh4 && mesh4.subsets ? mesh4.subsets[si] : null;
    if (!sub) return null;
    var t = linedBaseTexture(sub[0]);
    return t === undefined ? null : t;
  }
  function measureSubset(si, listTriangles) {
    var label = "subset " + si;
    var prim = mesh.primitives[si];
    if (!prim) { lines.push("  " + label + ": （GLB プリミティブなし）"); return Promise.resolve(); }
    var matIndex = prim.material;
    var material = (matIndex !== undefined && matIndex !== null && gj.materials) ? gj.materials[matIndex] : null;
    var texRef = material && material.pbrMetallicRoughness ? material.pbrMetallicRoughness.baseColorTexture : null;
    var textureIndex = texRef && texRef.index !== undefined ? texRef.index : null;
    var texture = (textureIndex !== null && gj.textures) ? gj.textures[textureIndex] : null;
    var imageIndex = texture && texture.source !== undefined ? texture.source : null;
    var image = (imageIndex !== null && gj.images) ? gj.images[imageIndex] : null;
    lines.push("  " + label + ": GLB primitive=" + si
      + " material=" + (matIndex === undefined || matIndex === null ? "なし" : matIndex)
      + (material && material.name ? "（" + material.name + "）" : "")
      + " texture=" + (textureIndex === null ? "なし" : textureIndex)
      + " image=" + (imageIndex === null ? "なし" : imageIndex));
    var texIndex = expectedTex(si);
    var modelDecoded = texIndex !== null ? decodeModelTex(texIndex) : null;
    if (texIndex !== null) {
      lines.push("    モデル側テクスチャ: tex" + texIndex
        + (modelDecoded
          ? " " + modelDecoded[0].width + "x" + modelDecoded[0].height
            + " ピクセルハッシュ=" + ein06Fnv1aHex(modelDecoded[1])
          : "（ペイロードエラーまたはデコード失敗）"));
    }
    if (!image) {
      lines.push("    埋め込み画像: なし（サンプル不可）");
      return Promise.resolve();
    }
    var pngBytes = ein06GlbViewBytes(parsed, image.bufferView);
    if (!pngBytes) {
      lines.push("    埋め込み画像: bufferView の取得に失敗（サンプル不可）");
      return Promise.resolve();
    }
    lines.push("    埋め込み画像: " + pngBytes.length + " バイト（" + (image.mimeType || "?") + "）"
      + " バイト列ハッシュ=" + ein06Fnv1aHex(pngBytes));
    /* UV side: read back from the GLB's own accessors. */
    var uvAcc = prim.attributes ? ein06GlbAccessorFloats(parsed, prim.attributes.TEXCOORD_0) : null;
    var idxAcc = prim.indices !== undefined && prim.indices !== null
      ? ein06GlbAccessorInts(parsed, prim.indices) : null;
    if (!uvAcc || uvAcc.width !== 2 || !idxAcc) {
      lines.push("    GLB UV: TEXCOORD_0 / indices アクセサの取得に失敗（サンプル不可）");
      return Promise.resolve();
    }
    var uMin = null, uMax = null, vMin = null, vMax = null;
    var seenVert = {};
    for (var vi = 0; vi < idxAcc.length; vi++) {
      var vx = idxAcc[vi];
      if (seenVert[vx]) continue;
      seenVert[vx] = true;
      var u = uvAcc.data[vx * 2], v = uvAcc.data[vx * 2 + 1];
      if (u === undefined || v === undefined) continue;
      if (uMin === null || u < uMin) uMin = u;
      if (uMax === null || u > uMax) uMax = u;
      if (vMin === null || v < vMin) vMin = v;
      if (vMax === null || v > vMax) vMax = v;
    }
    lines.push("    GLB UV範囲: u [" + f4(uMin) + "〜" + f4(uMax) + "] v [" + f4(vMin) + "〜" + f4(vMax) + "]");
    return ein06PngDecodeRgba(pngBytes).then(function (img) {
      lines.push("    埋め込み画像の寸法: " + img.width + "x" + img.height
        + " ピクセルハッシュ=" + ein06Fnv1aHex(img.rgba));
      if (texIndex !== null) {
        if (!modelDecoded) {
          lines.push("    tex" + texIndex + " との同一性: 判定不可（モデル側テクスチャをデコードできない）");
        } else {
          var same = img.width === modelDecoded[0].width && img.height === modelDecoded[0].height
            && img.rgba.length === modelDecoded[1].length;
          if (same) {
            for (var q = 0; q < img.rgba.length; q++) {
              if (img.rgba[q] !== modelDecoded[1][q]) { same = false; break; }
            }
          }
          lines.push("    tex" + texIndex + " との同一性: " + (same ? "同一（寸法・全ピクセル一致）" : "不一致"));
        }
      }
      var decoded = [{ width: img.width, height: img.height }, img.rgba];
      var triCount = 0, lums = [], rows = [];
      for (var t = 0; t + 2 < idxAcc.length; t += 3) {
        var cus = [], cvs = [], ok = true;
        for (var k = 0; k < 3; k++) {
          var vv2 = idxAcc[t + k];
          var uu2 = uvAcc.data[vv2 * 2], vvv = uvAcc.data[vv2 * 2 + 1];
          if (uu2 === undefined || vvv === undefined) { ok = false; break; }
          cus.push(uu2); cvs.push(vvv);
        }
        if (!ok) continue;
        triCount++;
        var cu = (cus[0] + cus[1] + cus[2]) / 3;
        var cv = (cvs[0] + cvs[1] + cvs[2]) / 3;
        var rgb = ein06Obj4SampleTextureAt(decoded, cu, cv);
        if (rgb) lums.push(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]);
        if (listTriangles) {
          rows.push("    #" + triCount + " UV重心=(" + f4(cu) + ", " + f4(cv) + ") 色 "
            + (rgb ? "R=" + rgb[0] + " G=" + rgb[1] + " B=" + rgb[2] : "サンプル不可"));
        }
      }
      lines.push("    三角形=" + triCount);
      if (lums.length) {
        var sorted = lums.slice().sort(function (a, b) { return a - b; });
        function quartile(p) {
          var pos = p * (sorted.length - 1);
          var lo = Math.floor(pos), hi = Math.ceil(pos);
          return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
        }
        var sum = 0;
        sorted.forEach(function (x) { sum += x; });
        lines.push("    サンプル色の輝度集計: 最小=" + lum1(sorted[0])
          + " 第1四分位=" + lum1(quartile(0.25))
          + " 中央値=" + lum1(quartile(0.5))
          + " 第3四分位=" + lum1(quartile(0.75))
          + " 最大=" + lum1(sorted[sorted.length - 1])
          + " 平均=" + lum1(sum / sorted.length)
          + "（サンプル数=" + sorted.length + "）");
      } else {
        lines.push("    サンプル色の輝度集計: （サンプルなし）");
      }
      rows.forEach(function (r) { lines.push(r); });
    }, function (e) {
      lines.push("    埋め込み画像のデコード不可: " + (e && e.message ? e.message : String(e)) + "（サンプル不可）");
    });
  }
  return measureSubset(27, true).then(function () {
    lines.push("  --- 対照 subset 29（集計のみ） ---");
    return measureSubset(29, false);
  }).then(function () {
    return lines.join("\n");
  });
}
/* formatEin06Obj33GlbSection: ein06 ONLY, obj 33 ONLY — the
   GLB-SIDE firing record for the obj-33 inward-shell spec
   (detectEin06Obj33ShellSpecs), read from the GLB bytes this
   bake actually wrote (after cullSkirtBackfaces ran on the
   document packGlb serialised). Added 2026-12-26 alongside
   the pair detection's decision trace: when the v74 build did
   not change the display on device, the bake report's
   aggregate firing line ("obj33 prims N 件を片面化") was
   absent entirely, so it could not be told whether the
   spec never existed or existed but never reached a
   primitive. Kept unchanged when the obj-33 fix switched
   from the pair detection to the inward-shell rule: the
   target subsets are now the rule's marked shells, passed
   in by bakeFrame. This section is emitted only when the obj-33
   spec WAS returned (bakeFrame gates the call on
   linedExtra carrying an obj-33 spec), and records, for
   EVERY primitive of obj 33's GLB mesh — emitMesh emits one
   primitive per subset in subset order, so the primitive
   index is the subset index, and readMesh names the subset's
   base texture — its subset number, its base texture,
   whether it is one of the spec's measured target subsets,
   its material index and name as written in the GLB, and
   the material's doubleSided value as written (false =
   one-sided by cullSkirtBackfaces' clone assignment, true =
   still double-sided), closing with a tally of how many
   target subsets actually came out one-sided and whether
   any non-target primitive did. Pure measurement of the
   written bytes: the GLB, the culling and every rendering
   decision are untouched; the text is appended to the
   report bakeFrame sends through reportMeshDiagnostic, so
   it is read back through listMeshDiagnostics (stem ein06)
   like the other ein06 sections. Synchronous, so bakeFrame
   appends it to the report before the send. */
function formatEin06Obj33GlbSection(glb, model, targetSubsets) {
  var lines = [];
  lines.push("=== ein06 obj 33: GLB側の片面化発火記録（書き出された GLB 実測） ===");
  lines.push("（detectEin06Obj33ShellSpecs が spec を返したため記録する。cullSkirtBackfaces 適用後に書き出された GLB を解析し直し、オブジェクト33の各 primitive（primitive 番号 = subset 番号）について、割り当てられた material とその doubleSided の実値を出す）");
  var targets = {};
  (targetSubsets || []).forEach(function (si) { targets[si] = true; });
  var parsed = ein06GlbParse(glb);
  if (!parsed) {
    lines.push("  （GLB の解析に失敗）");
    return lines.join("\n");
  }
  var gj = parsed.json;
  var meshIndex = -1, meshName = "";
  (gj.nodes || []).forEach(function (node) {
    if (meshIndex >= 0 || !node || typeof node.name !== "string") return;
    if (/_obj_33$/.test(node.name) && node.mesh !== undefined && node.mesh !== null) {
      meshIndex = node.mesh;
      meshName = node.name;
    }
  });
  var mesh = meshIndex >= 0 && gj.meshes ? gj.meshes[meshIndex] : null;
  if (!mesh || !mesh.primitives) {
    lines.push("  （obj 33 の GLB メッシュが見つからない: ノードなし — spec は返ったが primitive へ届かなかった）");
    return lines.join("\n");
  }
  lines.push("  obj 33 の GLB メッシュ: nodes の \"" + meshName + "\" → meshes[" + meshIndex + "]（primitives=" + mesh.primitives.length + "）");
  var mesh33 = null;
  try { mesh33 = readMesh(model, 33, true); } catch (e) { mesh33 = null; }
  var targetHit = 0, targetTotal = 0, stray = 0;
  mesh.primitives.forEach(function (prim, pi) {
    var tex = null;
    if (mesh33 && mesh33.subsets && mesh33.subsets[pi]) tex = linedBaseTexture(mesh33.subsets[pi][0]);
    var isTarget = !!targets[pi];
    if (isTarget) targetTotal++;
    var matIndex = prim.material;
    var material = (matIndex !== undefined && matIndex !== null && gj.materials) ? gj.materials[matIndex] : null;
    var oneSided = material ? !material.doubleSided : null;
    if (isTarget && oneSided) targetHit++;
    if (!isTarget && oneSided) stray++;
    lines.push("  primitive " + pi + "（subset " + pi + ", tex=" + (tex === null || tex === undefined ? "不明" : tex) + "）"
      + (isTarget ? " [spec の片面化対象]" : "")
      + ": material=" + (matIndex === undefined || matIndex === null ? "なし" : matIndex)
      + (material && material.name ? "（" + material.name + "）" : "")
      + " doubleSided=" + (material ? (material.doubleSided ? "true" : "false") : "-")
      + " → " + (oneSided === null ? "マテリアルなし（判定不可）" : oneSided ? "片面化されている" : "両面のまま（片面化されていない）"));
  });
  lines.push("  集計: 片面化対象 subset " + targetTotal + " 件中 " + targetHit + " 件が片面化された"
    + " / 対象外で片面化された primitive " + stray + " 件");
  return lines.join("\n");
}
/* formatEin06GlbNormalSection: ein06 ONLY — the GLB-SIDE
   NORMAL measurement, added to this stem's diagnostic
   report at the user's request (2026-12-25, 「課題がある間は
   続けてね」). Background: every earlier measurement closed
   clean on device — subset 27's (the vest, tex34) source
   data, UVs and texture are correct, and the GLB-side
   texture section proved the bake's written material,
   embedded image (pixel-identical to tex34), UVs and
   sampled colours are all correct too; no other object
   covers the vest (cross-object ray section), and removing
   the v57/v58 inward inset changed nothing on screen. What
   has never been measured is the NORMALS written into the
   GLB: on screen most of subset 27 renders pale and flat
   while a few triangles keep the dark colour, which is the
   shape a collapsed normal field would produce (normals
   flattened toward one direction wash the dark texture out
   under the key light; the few triangles whose normals
   differ stay dark). This section parses back the SAME GLB
   bytes the GLB-side texture section measures and reports,
   for obj 4 subset 27's GLB primitive and — as the control
   — subset 8's (tex27, the jacket front panel, which
   renders correctly):
   - the distribution of the primitive's NORMAL accessor
     over the vertices the subset's indices reference:
     per-component min / max / mean, the normal lengths'
     min / max, how many referenced vertices carry a
     non-unit normal (|length − 1| > 0.01), and the
     direction concentration — the share of the most
     common quantised direction (unit normals rounded to
     2 decimals per component) plus the mean resultant
     length |Σ unit normals| / N (1 when every normal
     points the same way, toward 0 when they spread over
     the sphere) — together these show whether the normals
     are crushed toward a single direction;
   - the agreement with readMesh's normals for the SAME
     vertices (the GLB's attribute arrays are written in
     readMesh vertex order — addPart / posedParts emit the
     whole mesh's arrays and each primitive only selects
     indices into them — so GLB vertex i IS readMesh vertex
     i): per-vertex dot product min / mean and the counts
     below 0.9 / 0.5 / 0. NOTE the spaces differ: the GLB
     normals are the bake frame's POSED (skinned) normals,
     readMesh's are the bind-pose authored normals, so a
     healthy subset reads below 1 by exactly the pose's
     rotation — the control subset 8, measured identically,
     is the baseline for how far below 1 that is; what
     incriminates subset 27 is a collapse signature (one
     direction dominating, dots scattered far below the
     control's), not the pose offset itself;
   - the GLB material's actual property values for the
     subset's primitive (its material index, name,
     baseColorFactor, metallicFactor, roughnessFactor,
     alphaMode, doubleSided — glTF defaults printed when a
     property is absent).
   Pure measurement: the GLB bytes, readMesh, the census,
   the one-siding, the region audit and every earlier
   section are untouched; the text is appended to the
   report bakeFrame sends through reportMeshDiagnostic,
   after the GLB-side texture section, so it is read back
   through listMeshDiagnostics (stem ein06) like the
   previous ein06 reports. Synchronous (no image decode),
   so it rides the texture section's promise chain. */
function formatEin06GlbNormalSection(glb, model) {
  function f4(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(4); }
  function pct(x) { return x === null || x === undefined || !isFinite(x) ? "-" : (Math.round(x * 1000) / 10) + "%"; }
  var lines = [];
  lines.push("=== ein06 GLB側法線実測: obj 4 subset 27（ベスト tex34）／対照 subset 8（ジャケット前身頃 tex27） ===");
  lines.push("（この bake が実際に書き出した GLB バイト列を解析し直した実測。各 subset の GLB プリミティブが参照する頂点について、NORMAL アクセサの分布（成分ごとの最小・最大・平均、長さ、非単位長の件数、方向の集中度）と、readMesh 側の同じ頂点の法線との内積を出す。GLB の属性配列は readMesh の頂点順で書かれているため、GLB の頂点番号は readMesh の頂点番号と同一。ただし GLB 法線は bake フレームのポーズ適用後（スキニング後）、readMesh 法線はバインドポーズの値であり、内積はポーズ回転の分だけ 1 を下回るのが正常 — 対照 subset 8 の値がその基準になる。方向の集中度は、単位化した法線を成分ごとに小数2桁へ丸めた最も多い方向の割合と、平均合力長 |Σ単位法線| / N（全法線が同一方向なら 1、球面に広がるほど 0 に近づく）で測る）");
  var parsed = ein06GlbParse(glb);
  if (!parsed) {
    lines.push("  （GLB の解析に失敗）");
    return lines.join("\n");
  }
  var gj = parsed.json;
  var meshIndex = -1, meshName = "";
  (gj.nodes || []).forEach(function (node) {
    if (meshIndex >= 0 || !node || typeof node.name !== "string") return;
    if (/_obj_4$/.test(node.name) && node.mesh !== undefined && node.mesh !== null) {
      meshIndex = node.mesh;
      meshName = node.name;
    }
  });
  var mesh = meshIndex >= 0 && gj.meshes ? gj.meshes[meshIndex] : null;
  if (!mesh || !mesh.primitives) {
    lines.push("  （obj 4 の GLB メッシュが見つからない）");
    return lines.join("\n");
  }
  lines.push("  obj 4 の GLB メッシュ: nodes の \"" + meshName + "\" → meshes[" + meshIndex + "]（primitives=" + mesh.primitives.length + "）");
  var mesh4 = null;
  try { mesh4 = readMesh(model, 4, true); } catch (e) { mesh4 = null; }
  if (!mesh4 || !mesh4.normals) {
    lines.push("  readMesh(obj 4) の法線が取得できないため、GLB 法線との一致は判定不可（分布とマテリアルのみ計測）");
  }
  function fmtFactor(v) {
    if (!v || !v.length) return "-";
    var parts = [];
    for (var i = 0; i < v.length; i++) parts.push(f4(v[i]));
    return "[" + parts.join(", ") + "]";
  }
  function measureSubset(si) {
    var label = "subset " + si;
    var prim = mesh.primitives[si];
    if (!prim) { lines.push("  " + label + ": （GLB プリミティブなし）"); return; }
    /* Material properties, read from the GLB JSON exactly as
       written (glTF defaults when a property is absent). */
    var matIndex = prim.material;
    var material = (matIndex !== undefined && matIndex !== null && gj.materials) ? gj.materials[matIndex] : null;
    lines.push("  " + label + ": GLB primitive=" + si
      + " material=" + (matIndex === undefined || matIndex === null ? "なし" : matIndex)
      + (material && material.name ? "（" + material.name + "）" : ""));
    if (material) {
      var pbr = material.pbrMetallicRoughness || {};
      lines.push("    マテリアル実値: baseColorFactor=" + fmtFactor(pbr.baseColorFactor || [1, 1, 1, 1])
        + " metallicFactor=" + f4(pbr.metallicFactor === undefined ? 1 : pbr.metallicFactor)
        + " roughnessFactor=" + f4(pbr.roughnessFactor === undefined ? 1 : pbr.roughnessFactor)
        + " alphaMode=" + (material.alphaMode || "OPAQUE")
        + " doubleSided=" + (material.doubleSided ? "true" : "false"));
    } else {
      lines.push("    マテリアル実値: （マテリアルなし）");
    }
    /* NORMAL distribution over the vertices this primitive
       references. */
    var nAcc = prim.attributes ? ein06GlbAccessorFloats(parsed, prim.attributes.NORMAL) : null;
    var idxAcc = prim.indices !== undefined && prim.indices !== null
      ? ein06GlbAccessorInts(parsed, prim.indices) : null;
    if (!nAcc || nAcc.width !== 3 || !idxAcc) {
      lines.push("    GLB 法線: NORMAL / indices アクセサの取得に失敗（計測不可）");
      return;
    }
    var seen = {}, verts = [];
    for (var vi = 0; vi < idxAcc.length; vi++) {
      var vx = idxAcc[vi];
      if (seen[vx]) continue;
      seen[vx] = true;
      verts.push(vx);
    }
    var cMin = [Infinity, Infinity, Infinity], cMax = [-Infinity, -Infinity, -Infinity];
    var cSum = [0, 0, 0];
    var lenMin = Infinity, lenMax = -Infinity, nonUnit = 0, zeroLen = 0;
    var dirCount = {}, dirTop = null, dirTopN = 0;
    var rSum = [0, 0, 0], unitN = 0;
    var dotMin = Infinity, dotSum = 0, dotN = 0, dotBelow09 = 0, dotBelow05 = 0, dotBelow0 = 0, dotSkip = 0;
    verts.forEach(function (v) {
      var nx = nAcc.data[v * 3], ny = nAcc.data[v * 3 + 1], nz = nAcc.data[v * 3 + 2];
      if (nx === undefined || ny === undefined || nz === undefined) return;
      for (var c = 0; c < 3; c++) {
        var val = [nx, ny, nz][c];
        if (val < cMin[c]) cMin[c] = val;
        if (val > cMax[c]) cMax[c] = val;
        cSum[c] += val;
      }
      var len = Math.hypot(nx, ny, nz);
      if (len < lenMin) lenMin = len;
      if (len > lenMax) lenMax = len;
      if (Math.abs(len - 1) > 0.01) nonUnit++;
      if (len < 1e-8) { zeroLen++; }
      else {
        var ux = nx / len, uy = ny / len, uz = nz / len;
        var key = ux.toFixed(2) + "," + uy.toFixed(2) + "," + uz.toFixed(2);
        dirCount[key] = (dirCount[key] || 0) + 1;
        if (dirCount[key] > dirTopN) { dirTopN = dirCount[key]; dirTop = [ux, uy, uz]; }
        rSum[0] += ux; rSum[1] += uy; rSum[2] += uz;
        unitN++;
      }
      if (mesh4 && mesh4.normals) {
        var rn = mesh4.normals[v];
        if (rn && rn.length >= 3) {
          var d = nx * rn[0] + ny * rn[1] + nz * rn[2];
          if (d < dotMin) dotMin = d;
          dotSum += d; dotN++;
          if (d < 0.9) dotBelow09++;
          if (d < 0.5) dotBelow05++;
          if (d < 0) dotBelow0++;
        } else dotSkip++;
      }
    });
    var n = verts.length;
    lines.push("    参照頂点数=" + n + "（NORMAL アクセサ総頂点数=" + nAcc.count + "）");
    if (n) {
      lines.push("    法線成分: X 最小=" + f4(cMin[0]) + " 最大=" + f4(cMax[0]) + " 平均=" + f4(cSum[0] / n)
        + " / Y 最小=" + f4(cMin[1]) + " 最大=" + f4(cMax[1]) + " 平均=" + f4(cSum[1] / n)
        + " / Z 最小=" + f4(cMin[2]) + " 最大=" + f4(cMax[2]) + " 平均=" + f4(cSum[2] / n));
      lines.push("    法線の長さ: 最小=" + f4(lenMin) + " 最大=" + f4(lenMax)
        + " 非単位長（|長さ−1|>0.01）=" + nonUnit + "件 ゼロ長=" + zeroLen + "件");
      if (unitN) {
        var resultant = Math.hypot(rSum[0], rSum[1], rSum[2]) / unitN;
        lines.push("    方向の集中度: 最も多い方向=(" + f4(dirTop[0]) + ", " + f4(dirTop[1]) + ", " + f4(dirTop[2]) + ")"
          + " " + dirTopN + "件 / " + unitN + "件 = " + pct(dirTopN / unitN)
          + " 平均合力長=" + f4(resultant));
      } else {
        lines.push("    方向の集中度: （単位化できる法線なし）");
      }
    }
    if (mesh4 && mesh4.normals) {
      if (dotN) {
        lines.push("    readMesh 法線との内積: 最小=" + f4(dotMin) + " 平均=" + f4(dotSum / dotN)
          + "（比較頂点数=" + dotN + "）"
          + " 0.9未満=" + dotBelow09 + "件 0.5未満=" + dotBelow05 + "件 負=" + dotBelow0 + "件"
          + (dotSkip ? " 対応なし=" + dotSkip + "件" : ""));
      } else {
        lines.push("    readMesh 法線との内積: （比較できる頂点なし）");
      }
    }
  }
  measureSubset(27);
  lines.push("  --- 対照 subset 8 ---");
  measureSubset(8);
  return lines.join("\n");
}
/* ein06PosedTrianglesOf / formatEin06CrossObjectRaySection:
   ein06 ONLY — the CROSS-OBJECT ray measurement, added to
   this stem's diagnostic report at the user's request
   (2026-12-25, 「進めてね」 for the all-object follow-up).
   Background: the bind-pose ray section above established
   on device that 26 of subset 27's (the vest, tex34)
   triangles have NO covering face anywhere inside obj 4
   along their outward ray, with centroids across the
   vest's lower band to the belly (Y 0.092–0.163,
   Z 0.094–0.120) — inside obj 4 they are the frontmost
   surface, so whatever covers them in the original, if
   anything, must be another OBJECT's face. This section
   measures exactly that, in the space the display uses:
   - the triangle set is re-derived here with the same
     bind-pose, obj-4-internal outward-ray test as
     formatEin06Obj4RaySection (readMesh(model, 4, true),
     two-sided Möller–Trumbore, t <= 1e-7 m ignored):
     subset 27 triangles whose outward ray finds nothing
     inside obj 4 (degenerate-normal triangles cast no ray
     and are never in the set, exactly as there);
   - the rays themselves are cast on the POSED geometry
     bakeFrame assembled for the frame that sends this
     report (the parts array — every object, after posing,
     the vest inset and the bake's repairs, i.e. the
     positions emitMesh is about to write): from each
     selected triangle's POSED centroid along its POSED
     geometric normal (winding order, the face's outward
     direction, the same convention as the bind-pose
     section), against EVERY triangle of EVERY object
     except obj 4 subset 27 itself, first hit only. Each
     triangle reports the hit's object / subset / texture
     (linedBaseTexture of the subset's key) and distance,
     or 「全オブジェクトでも覆いなし」 when nothing is hit;
     the section closes with the per-object hit tally and
     the uncovered count, and names the frame it measured
     (the sending bake's slot / tick).
   The posed triangle for a selected bind-pose ordinal is
   the same ordinal in the obj-4 part's subset 27 (the
   part's mesh carries the same subset face lists; its
   positions are the posed ones). When no obj-4 part is in
   the bake, or the posed subset 27 disagrees with the
   bind-pose one in triangle count, the section says so in
   one line instead of measuring against a mismatched set.
   Pure measurement: no spec, repair, material or
   rendering state is touched — readMesh, the census, the
   one-siding (table / pair detection / inward-shell
   rule), the inward inset and the region audit are all
   exactly as before; the text is only appended to the
   report bakeFrame sends through reportMeshDiagnostic,
   so it is read back through listMeshDiagnostics (stem
   ein06). */
function ein06PosedTrianglesOf(part, si) {
  var tris = [];
  var sub = ((part.mesh && part.mesh.subsets) || [])[si];
  if (!sub || !sub[1]) return tris;
  var faces = sub[1], positions = part.positions || [];
  for (var t = 0; t + 2 < faces.length; t += 3) {
    var pa = positions[faces[t]], pb = positions[faces[t + 1]], pc = positions[faces[t + 2]];
    if (!pa || !pb || !pc) continue;
    tris.push([pa, pb, pc]);
  }
  return tris;
}
function formatEin06CrossObjectRaySection(model, parts, slot, tick) {
  function mm(x) {
    return x === null || x === undefined || !isFinite(x)
      ? "-" : String(Math.round(x * 100000) / 100);
  }
  function f3(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(3); }
  var lines = [];
  lines.push("=== ein06 全オブジェクト横断レイ実測: obj 4 subset 27（ベスト tex34）の「外側に何も無い」三角形 × ポーズ後の全オブジェクト ===");
  lines.push("（計測ポーズ: モーション " + slot + " のフレーム " + tick + "（0始まり）— このレポートを送る bake が組み立てた代表フレーム。対象三角形は、バインドポーズの obj 4 内レイ実測（上のセクション）で外向きレイが obj 4 内に覆う面を見つけなかった subset 27 の三角形。その各三角形について、ポーズ後の重心からポーズ後の幾何法線の外向き方向へレイを飛ばし、obj 4 subset 27 以外の全オブジェクト・全 subset の三角形との最初の交差を記録した。交差先はオブジェクト番号・subset番号・テクスチャ番号・距離。単位 mm はモデル単位（m）×1000）");
  var mesh;
  try { mesh = readMesh(model, 4, true); }
  catch (e) {
    lines.push("  計測不能: obj 4 の readMesh が失敗（" + (e && e.message ? e.message : String(e)) + "）");
    return lines.join("\n");
  }
  /* Selection: the bind-pose obj-4-internal outward-ray
     test, identical to formatEin06Obj4RaySection's. */
  var vestTris = ein06Obj4TrianglesOf(mesh, 27);
  var innerTargets = [];
  var subsets = mesh.subsets || [];
  for (var si = 0; si < subsets.length; si++) {
    if (si === 27) continue;
    var innerTris = ein06Obj4TrianglesOf(mesh, si);
    for (var q = 0; q < innerTris.length; q++) innerTargets.push({ subset: si, tri: innerTris[q] });
  }
  var exposedOrds = [];
  vestTris.forEach(function (tri, ord) {
    var ax = tri[0][0], ay = tri[0][1], az = tri[0][2];
    var e1x = tri[1][0] - ax, e1y = tri[1][1] - ay, e1z = tri[1][2] - az;
    var e2x = tri[2][0] - ax, e2y = tri[2][1] - ay, e2z = tri[2][2] - az;
    var nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    var nl = Math.hypot(nx, ny, nz);
    if (!(nl > 1e-12)) return;
    nx /= nl; ny /= nl; nz /= nl;
    var cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    var cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    var cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
    if (!ein06Obj4RayFirstHit(cx, cy, cz, nx, ny, nz, innerTargets)) exposedOrds.push(ord);
  });
  /* Posed targets: every triangle of every baked part
     except obj 4 subset 27, labelled with the part's
     object, the subset and the subset's base texture. */
  var vestPart = null;
  var targets = [];
  (parts || []).forEach(function (p) {
    var isObj4 = Number(p.obj) === 4;
    if (isObj4 && !vestPart) vestPart = p;
    var psubs = (p.mesh && p.mesh.subsets) || [];
    for (var psi = 0; psi < psubs.length; psi++) {
      if (isObj4 && psi === 27) continue;
      if (!psubs[psi] || !psubs[psi][1]) continue;
      var tex = linedBaseTexture(psubs[psi][0]);
      var ptris = ein06PosedTrianglesOf(p, psi);
      for (var pq = 0; pq < ptris.length; pq++)
        targets.push({ obj: p.obj, subset: psi, tex: tex, tri: ptris[pq] });
    }
  });
  if (!vestPart) {
    lines.push("  計測不能: この bake のパーツに obj 4 が無い（対象三角形=" + exposedOrds.length + "）");
    return lines.join("\n");
  }
  var posedVestTris = ein06PosedTrianglesOf(vestPart, 27);
  if (posedVestTris.length !== vestTris.length) {
    lines.push("  計測不能: ポーズ後の subset 27 三角形数（" + posedVestTris.length
      + "）がバインドポーズ（" + vestTris.length + "）と一致しないため、対象三角形を同定できない");
    return lines.join("\n");
  }
  lines.push("  対象三角形（obj 4 内で外側に何も無い subset 27）=" + exposedOrds.length
    + " 比較対象三角形（ポーズ後の全オブジェクト、obj 4 subset 27 を除く）=" + targets.length);
  var hitByObj = {};
  var uncovered = 0, noNormalPosed = 0;
  exposedOrds.forEach(function (ord, k) {
    var tri = posedVestTris[ord];
    var ax = tri[0][0], ay = tri[0][1], az = tri[0][2];
    var e1x = tri[1][0] - ax, e1y = tri[1][1] - ay, e1z = tri[1][2] - az;
    var e2x = tri[2][0] - ax, e2y = tri[2][1] - ay, e2z = tri[2][2] - az;
    var nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    var nl = Math.hypot(nx, ny, nz);
    var cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    var cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    var cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
    var head = "  #" + (k + 1) + "（subset27 三角形番号 " + ord + "）重心=("
      + f3(cx) + ", " + f3(cy) + ", " + f3(cz) + "): ";
    if (!(nl > 1e-12)) {
      noNormalPosed++;
      lines.push(head + "ポーズ後の法線が退化しているため計測不能");
      return;
    }
    nx /= nl; ny /= nl; nz /= nl;
    var best = null, bestTarget = null;
    for (var j = 0; j < targets.length; j++) {
      var tg = targets[j];
      var t = ein06Obj4RayTriIntersect(cx, cy, cz, nx, ny, nz, tg.tri[0], tg.tri[1], tg.tri[2]);
      if (t !== null && (best === null || t < best)) { best = t; bestTarget = tg; }
    }
    if (bestTarget) {
      hitByObj[bestTarget.obj] = (hitByObj[bestTarget.obj] || 0) + 1;
      lines.push(head + "交差先 obj " + bestTarget.obj + " subset " + bestTarget.subset
        + " tex" + (bestTarget.tex === null || bestTarget.tex === undefined ? "なし" : bestTarget.tex)
        + " 距離 " + mm(best) + "mm");
    } else {
      uncovered++;
      lines.push(head + "全オブジェクトでも覆いなし");
    }
  });
  var objKeys = Object.keys(hitByObj).sort(function (a, b) { return Number(a) - Number(b); });
  lines.push("  集計: 交差先オブジェクト別="
    + (objKeys.length ? objKeys.map(function (k2) { return "obj " + k2 + "=" + hitByObj[k2] + "件"; }).join(", ") : "なし")
    + " / 全オブジェクトでも覆いなし=" + uncovered + "件"
    + (noNormalPosed ? " / ポーズ後の法線なし（計測不能）=" + noNormalPosed + "件" : ""));
  return lines.join("\n");
}
/* formatTin09PosedSection / formatTin09GlbSection: tin09
   ONLY (DOA2U Tina costume 09) — the re-identification
   measurement for the duplicated cape frame, added
   2026-12-28 after the user reported the frame still
   visible on BOTH sides of the cape (「枠消えてないよ」)
   under the v76 build, which already excludes obj 2
   subset 6 (tex38) at emit. The bind-pose census cannot
   separate the remaining candidates: the long tex11
   sheet exists in TWO drawn objects — obj 2 subsets 7/8
   and obj 16 subsets 0/1 — with identical aggregate stats
   (442 triangles over 272 unique positions, Y
   [-1.115, 0.312], centre (0, -0.019, +0.057),
   radial-outward 392/442 in both) but different position
   sets (offline scan position-set hashes 7d77aec92988
   for obj 2 subset 7 vs 9e9ca0c5545c for obj 16
   subset 0; every other obj 16 subset's position set is
   byte-identical to its obj 2 counterpart), and whether
   the v76 exclusion actually fired is recorded nowhere —
   the census measures the model before emit, and the
   bake's firing line covers the one-siding only. These
   two sections close both gaps on the bake that sends
   this session's report:
   - formatTin09PosedSection runs where ein06's
     cross-object section runs (after the census /
     normal / region repairs, before the emit) and
     reports, for every subset of objs 2 / 16 / 31 whose
     base texture is 11, 37 or 38, the POSED centroid and
     per-axis ranges computed from this bake's parts —
     the positions emitMesh is about to write, at the
     sending frame (slot / tick named in the section) —
     so each sheet's posed placement is read against the
     cape's own (tex37, obj 2 subsets 5 / 10): a sheet
     that hangs outside the cape's posed bounds, on
     either side or below its hem, names itself;
   - formatTin09GlbSection runs after packGlb, beside
     ein06's obj-33 GLB section, and inventories the
     primitives the packed GLB actually carries for
     objs 2 / 16 / 31: per primitive, the texture parsed
     from the material name addMaterials wrote and the
     triangle count (index accessor count / 3), printed
     next to readMesh's subset list for the same object.
     emitMesh emits one primitive per subset in subset
     order, skipping hidden subsets, so the two lists
     align by their (texture, triangle count) sequence:
     whether obj 2's tex38 primitive (subset 6, 630
     triangles) is present again — the v81 restoration
     firing (it was absent under v76–v80) — and exactly
     which tex11 primitives each object carries are
     read off directly.
   Pure measurement both: no spec, repair, material,
   emit or rendering decision is touched; the text is
   appended to the report bakeFrame sends through
   reportMeshDiagnostic, read back through
   listMeshDiagnostics (stem tin09). The fight cache key
   bump to v77 exists so a device holding a v76 GLB
   rebakes and sends this report. */
function formatTin09PosedSection(parts, slot, tick) {
  function f3(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(3); }
  function v3(a) { return "(" + f3(a[0]) + ", " + f3(a[1]) + ", " + f3(a[2]) + ")"; }
  var lines = [];
  lines.push("=== tin09 マント周辺 subset のポーズ後実測（この bake の slot " + slot + " / tick " + tick + "） ===");
  lines.push("（obj 2 / 16 / 31 のうち base テクスチャが 11 / 37 / 38 の subset について、この bake が emit するポーズ後頂点（parts の positions）から重心と軸別範囲を実測したもの。マント本体は obj 2 subset 5 / 10（tex37）。バインドポーズの census では obj 2 subset 7 と obj 16 subset 0（どちらも tex11）が集計値まで一致して切り分けられないため、ポーズ後の配置で切り分ける）");
  var targetObjs = { 2: true, 16: true, 31: true };
  var targetTex = { 11: true, 37: true, 38: true };
  var found = {};
  (parts || []).forEach(function (p) {
    if (!targetObjs[p.obj] || !p.mesh || !p.mesh.subsets || !p.positions) return;
    found[p.obj] = true;
    p.mesh.subsets.forEach(function (sub, si) {
      var tex = linedBaseTexture(sub[0]);
      if (tex === null || tex === undefined || !targetTex[tex]) return;
      var faces = sub[1] || [];
      var seen = {}, n = 0;
      var c = [0, 0, 0];
      var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (var k = 0; k < faces.length; k++) {
        var vi = faces[k];
        if (seen[vi]) continue;
        seen[vi] = true;
        var v = p.positions[vi];
        if (!v) continue;
        n++;
        for (var a = 0; a < 3; a++) {
          c[a] += v[a];
          if (v[a] < mn[a]) mn[a] = v[a];
          if (v[a] > mx[a]) mx[a] = v[a];
        }
      }
      if (!n) return;
      lines.push("  obj " + p.obj + " subset " + si + " tex" + tex
        + " 三角形" + (faces.length / 3)
        + " ポーズ後重心=" + v3([c[0] / n, c[1] / n, c[2] / n])
        + " X範囲=[" + f3(mn[0]) + ", " + f3(mx[0]) + "]"
        + " Y範囲=[" + f3(mn[1]) + ", " + f3(mx[1]) + "]"
        + " Z範囲=[" + f3(mn[2]) + ", " + f3(mx[2]) + "]");
    });
  });
  [2, 16, 31].forEach(function (o) {
    if (!found[o]) lines.push("  obj " + o + ": この bake の parts にない（描画されていない）");
  });
  return lines.join("\n");
}
/* tin09Obj16TexSplit / formatTin09TexSplitSection:
   tin09 ONLY (DOA2U Tina costume 09) — the tex11
   COLOUR-REGION split of obj 16's tex11 sheet, replacing
   the v79 posed-distance split (2026-12-28). History:
   v78 hid obj 16 subsets 0 / 1 whole; the user confirmed
   the ground-reaching duplicated frame gone but reported
   the region between the cape cloth and the frame hollow
   (「残すべきマントの布と枠の間が抜けてる」). v79 split
   the subsets per triangle by posed distance to the
   staying cape (threshold 0.10); the user reported it
   only added material — spike-like protrusions at the
   hem where the distance cut tore the sheet
   (「余計なものが増えただけだね」). The user then
   identified exactly what is missing:
   「白い枠と星条旗の布の間の黒い部分だよ、抜けてるのは」
   — the BLACK part between the white frame (the fur
   trim) and the flag cloth (the cape body, obj 2
   subsets 5 / 10, tex37). The split is therefore no
   longer made by position at all; the black part and
   the white frame are separated by what tex11 actually
   shows at each triangle, measured on the real data:
   - tex11 is decoded through the same real-data path
     the texture reports use (texturePayloads(model,
     true) + texDecode — no PNG round-trip, no second
     decoder), and every triangle of obj 16 subset 0 is
     sampled at its UV barycentre (the mean of its three
     vertices' authored UVs, nearest texel, REPEAT wrap
     on both axes — the ein06 texture-sample precedent).
     A triangle whose sampled luminance
     (0.299R + 0.587G + 0.114B) is at most
     TIN09_TEX11_DARK_LUM is the black part and STAYS;
     a brighter triangle is the white frame and is
     dropped at emit. The cut follows the texture's own
     colour regions — and with them the sheet's authored
     tessellation — not a spatial plane, so it cannot
     tear the sheet into spikes the way the distance
     cut did.
   - obj 16 subset 1 is NOT colour-split when it is a
     pure duplicate: its bind-pose position set is
     compared against obj 2 subset 8's at bake time
     (the same sets the offline scan hashed — both
     159cb1479e3e, 59 unique positions). When the sets
     are identical, subset 1 duplicates a part that
     stays (obj 2 subset 8, at the cape's own posed
     placement), and it remains hidden whole, exactly
     as in v78. Only if the sets differ is subset 1
     colour-split like subset 0. (Subset 0's position
     set differs from obj 2 subset 7's — 9e9ca0c5545c
     vs 7d77aec92988 at identical aggregates — which is
     why subset 0 is the mixed sheet and subset 1 is
     not treated as one.)
   The threshold 85 is a fixed line between near-black
   cloth and the fur's bright range; whether it actually
   separates the two regions on this texture is not
   assumed — formatTin09TexSplitSection records, per
   subset, the kept / dropped counts with each group's
   sampled-luminance range and mean, subset 0's overall
   sampled-luminance quartiles, each group's UV and
   posed-Y ranges, the subset 1 position-identity
   verdict with both sets' unique-position counts, and
   — as controls that are measured but NOT applied —
   the same rule's tallies on obj 2 subsets 7 / 8 (the
   cape's own tex11 sheet and band, which stay
   untouched), so the split this bake made and the
   colour structure it found can be read back through
   listMeshDiagnostics. The expected layout is verified
   by base texture before anything is computed (obj 2
   subsets 5 / 10 = tex37, 7 / 8 = tex11; obj 16
   subsets 0 / 1 = tex11); on any mismatch, a missing
   part or UV set, a tex11 payload / decode failure, or
   a subset with no samplable triangle, the function
   returns null and bakeFrame falls back to the v78
   subset-level hide, the last state the user confirmed
   free of the frame. Display side only: emitMesh skips
   the dropped triangles' indices and the hidden
   subset's primitive; no vertex, material or model
   data changes. */
var TIN09_TEX11_DARK_LUM = 85;
function tin09SampleTexAt(decoded, u, v) {
  var tex = decoded[0], rgba = decoded[1];
  var w = tex.width, h = tex.height;
  if (!(w > 0) || !(h > 0) || !rgba || rgba.length < w * h * 4) return null;
  var uu = u - Math.floor(u), vv = v - Math.floor(v);
  var x = Math.floor(uu * w); if (x > w - 1) x = w - 1;
  var y = Math.floor(vv * h); if (y > h - 1) y = h - 1;
  var o = (y * w + x) * 4;
  return [rgba[o], rgba[o + 1], rgba[o + 2]];
}
function tin09Obj16TexSplit(parts, model) {
  var part2 = null, part16 = null;
  (parts || []).forEach(function (p) {
    if (p && p.obj === 2) part2 = p;
    if (p && p.obj === 16) part16 = p;
  });
  if (!part2 || !part16 || !part2.mesh || !part16.mesh
      || !part2.mesh.subsets || !part16.mesh.subsets
      || !part2.mesh.positions || !part16.mesh.positions
      || !part2.mesh.uvs || !part16.mesh.uvs || !model) return null;
  function baseTex(part, si) {
    var sub = part.mesh.subsets[si];
    if (!sub) return null;
    var tex = linedBaseTexture(sub[0]);
    return (tex === null || tex === undefined) ? null : tex;
  }
  if (baseTex(part2, 5) !== 37 || baseTex(part2, 10) !== 37
      || baseTex(part2, 7) !== 11 || baseTex(part2, 8) !== 11
      || baseTex(part16, 0) !== 11 || baseTex(part16, 1) !== 11) return null;
  var payloads;
  try { payloads = texturePayloads(model, true); } catch (e) { return null; }
  var entry = payloads ? payloads[11] : null;
  if (!entry || entry[4]) return null;
  var decoded = null;
  try { decoded = texDecode(entry[1], entry[2], entry[3]); } catch (e) { return null; }
  if (!decoded || !decoded[0] || !decoded[1]) return null;
  function positionKeySet(part, si) {
    var faces = part.mesh.subsets[si][1] || [];
    var set = {}, n = 0;
    for (var k = 0; k < faces.length; k++) {
      var p = part.mesh.positions[faces[k]];
      if (!p) return null;
      var key = p[0] + "," + p[1] + "," + p[2];
      if (!set[key]) { set[key] = true; n++; }
    }
    return { set: set, n: n };
  }
  var set8 = positionKeySet(part2, 8);
  var set1 = positionKeySet(part16, 1);
  var subset1Identical = false;
  if (set8 && set1 && set8.n === set1.n && set8.n > 0) {
    subset1Identical = true;
    var keys8 = Object.keys(set8.set);
    for (var ki = 0; ki < keys8.length; ki++) {
      if (!set1.set[keys8[ki]]) { subset1Identical = false; break; }
    }
  }
  function measure(part, si, apply) {
    var faces = part.mesh.subsets[si][1] || [];
    var uvs = part.mesh.uvs;
    var posed = part.positions || part.mesh.positions;
    var drop = {};
    var kept = 0, dropped = 0, sampled = 0;
    var lums = [], kLum = [], dLum = [];
    var kU = [Infinity, -Infinity], kV = [Infinity, -Infinity], kY = [Infinity, -Infinity];
    var dU = [Infinity, -Infinity], dV = [Infinity, -Infinity], dY = [Infinity, -Infinity];
    function grow2(rng, a, b) { if (a < rng[0]) rng[0] = a; if (b > rng[1]) rng[1] = b; }
    for (var k = 0, ord = 0; k + 2 < faces.length; k += 3, ord++) {
      var us = 0, vs = 0, yMn = Infinity, yMx = -Infinity, ok = true;
      for (var j = 0; j < 3; j++) {
        var uv = uvs[faces[k + j]];
        var pv = posed[faces[k + j]];
        if (!uv || !pv) { ok = false; break; }
        us += uv[0]; vs += uv[1];
        if (pv[1] < yMn) yMn = pv[1];
        if (pv[1] > yMx) yMx = pv[1];
      }
      if (!ok) continue;
      var cu = us / 3, cv = vs / 3;
      var rgb = tin09SampleTexAt(decoded, cu, cv);
      if (!rgb) continue;
      sampled++;
      var lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      lums.push(lum);
      if (lum <= TIN09_TEX11_DARK_LUM) {
        kept++;
        kLum.push(lum);
        grow2(kU, cu, cu); grow2(kV, cv, cv); grow2(kY, yMn, yMx);
      } else {
        dropped++;
        dLum.push(lum);
        if (apply) drop[ord] = true;
        grow2(dU, cu, cu); grow2(dV, cv, cv); grow2(dY, yMn, yMx);
      }
    }
    function agg(arr) {
      if (!arr.length) return null;
      var sum = 0, mn = Infinity, mx = -Infinity;
      arr.forEach(function (x) { sum += x; if (x < mn) mn = x; if (x > mx) mx = x; });
      return { min: mn, max: mx, mean: sum / arr.length };
    }
    var sorted = lums.slice().sort(function (a, b) { return a - b; });
    function quartile(p) {
      if (!sorted.length) return null;
      var pos = p * (sorted.length - 1);
      var lo = Math.floor(pos), hi = Math.ceil(pos);
      return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
    }
    return { drop: drop, stats: {
      total: Math.floor(faces.length / 3), sampled: sampled, kept: kept, dropped: dropped,
      lumMin: sorted.length ? sorted[0] : null,
      lumQ1: quartile(0.25), lumMed: quartile(0.5), lumQ3: quartile(0.75),
      lumMax: sorted.length ? sorted[sorted.length - 1] : null,
      keptLum: agg(kLum), dropLum: agg(dLum),
      keptU: kU, keptV: kV, keptY: kY, dropU: dU, dropV: dV, dropY: dY } };
  }
  var m0 = measure(part16, 0, true);
  if (!m0.stats.sampled) return null;
  var drops = { 0: m0.drop }, hide = {}, subsets = { 0: m0.stats }, m1 = null;
  if (subset1Identical) {
    hide[1] = true;
  } else {
    m1 = measure(part16, 1, true);
    if (!m1.stats.sampled) return null;
    drops[1] = m1.drop;
    subsets[1] = m1.stats;
  }
  var ref7 = measure(part2, 7, false);
  var ref8 = measure(part2, 8, false);
  return { lumLimit: TIN09_TEX11_DARK_LUM,
    texWidth: decoded[0].width, texHeight: decoded[0].height,
    drops: drops, hide: hide,
    subset1Identical: subset1Identical,
    subset1Positions: set1 ? set1.n : -1, subset8Positions: set8 ? set8.n : -1,
    subsets: subsets, refs: { 7: ref7.stats, 8: ref8.stats } };
}
function formatTin09TexSplitSection(result, slot, tick) {
  function f1(x) { return x === null || x === undefined || !isFinite(x) ? "-" : String(Math.round(x * 10) / 10); }
  function f3(x) { return x === null || x === undefined || !isFinite(x) ? "-" : x.toFixed(3); }
  function lumAgg(a) {
    return a ? "輝度[" + f1(a.min) + "〜" + f1(a.max) + " 平均" + f1(a.mean) + "]" : "輝度なし";
  }
  function uvY(s, keptGroup) {
    var u = keptGroup ? s.keptU : s.dropU, v = keptGroup ? s.keptV : s.dropV, y = keptGroup ? s.keptY : s.dropY;
    return "UV重心 u[" + f3(u[0]) + ", " + f3(u[1]) + "] v[" + f3(v[0]) + ", " + f3(v[1]) + "] / ポーズ後Y[" + f3(y[0]) + ", " + f3(y[1]) + "]";
  }
  var lines = [];
  lines.push("=== tin09 obj 16 tex11 色領域による切り分け（この bake の slot " + slot + " / tick " + tick + "） ===");
  if (!result) {
    lines.push("  （切り分けを計算できなかったため、v78 の subset 単位の除外（obj 16 subsets 0 / 1 を丸ごと非表示）を適用した）");
    return lines.join("\n");
  }
  lines.push("（tex11（" + result.texWidth + "x" + result.texHeight + "）を texturePayloads + texDecode でデコードした実データで、各三角形の UV 重心（3頂点の UV の平均）から最近傍テクセル（両軸 REPEAT）をサンプルし、輝度（0.299R + 0.587G + 0.114B）が閾値 " + result.lumLimit + " 以下の三角形を「白い枠と星条旗の布の間の黒い部分」として残し、それより明るい三角形を白い枠として除外した。距離による切り分けは使っていない）");
  var s0 = result.subsets[0];
  lines.push("  obj 16 subset 0 tex11 三角形" + s0.total + "（サンプル成立" + s0.sampled + "）: 残す（黒）=" + s0.kept + " / 除外（枠）=" + s0.dropped);
  lines.push("    subset 0 全体のサンプル輝度: 最小=" + f1(s0.lumMin) + " 第1四分位=" + f1(s0.lumQ1) + " 中央値=" + f1(s0.lumMed) + " 第3四分位=" + f1(s0.lumQ3) + " 最大=" + f1(s0.lumMax));
  if (s0.kept) lines.push("    残した分: " + lumAgg(s0.keptLum) + " / " + uvY(s0, true));
  if (s0.dropped) lines.push("    除外した分: " + lumAgg(s0.dropLum) + " / " + uvY(s0, false));
  if (result.subset1Identical) {
    lines.push("  obj 16 subset 1: obj 2 subset 8 と位置集合が完全一致（固有頂点 obj 16 subset 1=" + result.subset1Positions + " / obj 2 subset 8=" + result.subset8Positions + "）→ 純粋な複製として丸ごと非表示（色切り分けは適用しない）");
  } else {
    var s1 = result.subsets[1];
    lines.push("  obj 16 subset 1: obj 2 subset 8 と位置集合が一致しない（固有頂点 obj 16 subset 1=" + result.subset1Positions + " / obj 2 subset 8=" + result.subset8Positions + "）→ subset 0 と同じ色切り分けを適用");
    if (s1) {
      lines.push("    obj 16 subset 1 tex11 三角形" + s1.total + "（サンプル成立" + s1.sampled + "）: 残す（黒）=" + s1.kept + " / 除外（枠）=" + s1.dropped);
      if (s1.kept) lines.push("      残した分: " + lumAgg(s1.keptLum) + " / " + uvY(s1, true));
      if (s1.dropped) lines.push("      除外した分: " + lumAgg(s1.dropLum) + " / " + uvY(s1, false));
    }
  }
  [7, 8].forEach(function (si) {
    var r = result.refs[si];
    lines.push("  対照（適用しない実測） obj 2 subset " + si + " tex11 三角形" + r.total + "（サンプル成立" + r.sampled + "）: 同じ規則では 残す（黒）=" + r.kept + " / 除外（枠）=" + r.dropped
      + " / 全体輝度 中央値=" + f1(r.lumMed) + " [" + f1(r.lumMin) + "〜" + f1(r.lumMax) + "]");
  });
  return lines.join("\n");
}
/* tin09Tex38Colour / formatTin09Tex38Section: tin09
   ONLY (DOA2U Tina costume 09) — the first COLOUR
   measurement of tex38, added 2026-12-28 with the v81
   restoration of obj 2 subset 6. History: subset 6
   (tex38, 630 triangles) was excluded in v76 from
   census statistics alone — 630 triangles over exactly
   315 unique positions, the closed-frame signature —
   and its colour was never measured. The v80 colour
   split then measured tex11 end to end on the real
   data (mesh diagnostic ids 224 / 226): obj 16 subset
   0's 442 sampled triangles span luminance 156.3–221.7
   with ZERO at or under the 85 line, and obj 2 subsets
   7 / 8 (the cape's own tex11) show the identical
   distribution — tex11 is an all-white fur texture, it
   contains no black at all, and the black part between
   the white frame and the flag cloth that the user
   named is not in it. Of the parts ever excluded, only
   two sets exist — obj 2 subset 6 (tex38) and obj 16
   subsets 0 / 1 (tex11); the tex12 subsets still draw
   — so the remaining candidate is tex38, whose posed
   extent is a shell one step larger than the cloth
   (obj 2 subsets 5 / 10) in every direction: the
   lining shell between the cloth and the frame. v81
   therefore restores subset 6 to the display (the
   bakeFrame gate no longer hides obj 2) and this
   function records, per bake, what tex38 actually
   shows: tex38 is decoded through the same real-data
   path as tex11 (texturePayloads(model, true) +
   texDecode), every triangle of obj 2 subset 6 is
   sampled at its UV barycentre (nearest texel, REPEAT
   wrap — tin09SampleTexAt), and the section records
   the sampled-luminance distribution (min / quartiles
   / max) plus, split at the same 85 line the tex11
   split used, each group's count, luminance range /
   mean and mean sampled RGB — so whether tex38 is
   actually dark stands in the report as a measurement
   rather than another inference. MEASUREMENT ONLY: no
   rendering decision reads the result — subset 6 is
   restored unconditionally, and the obj 16 exclusion
   is untouched. On a layout mismatch (obj 2 subset 6
   is not tex38), a tex38 payload / decode failure, or
   a subset with no samplable triangle, the function
   returns null and the section records that the
   measurement could not be made. */
function tin09Tex38Colour(parts, model) {
  var part2 = null;
  (parts || []).forEach(function (p) {
    if (p && p.obj === 2) part2 = p;
  });
  if (!part2 || !part2.mesh || !part2.mesh.subsets || !part2.mesh.uvs || !model) return null;
  var sub = part2.mesh.subsets[6];
  if (!sub) return null;
  var baseTex = linedBaseTexture(sub[0]);
  if (baseTex !== 38) return null;
  var payloads;
  try { payloads = texturePayloads(model, true); } catch (e) { return null; }
  var entry = payloads ? payloads[38] : null;
  if (!entry || entry[4]) return null;
  var decoded = null;
  try { decoded = texDecode(entry[1], entry[2], entry[3]); } catch (e) { return null; }
  if (!decoded || !decoded[0] || !decoded[1]) return null;
  var faces = sub[1] || [];
  var uvs = part2.mesh.uvs;
  var lums = [];
  var groups = { dark: { lums: [], rgb: [0, 0, 0] }, bright: { lums: [], rgb: [0, 0, 0] } };
  var sampled = 0;
  for (var k = 0; k + 2 < faces.length; k += 3) {
    var us = 0, vs = 0, ok = true;
    for (var j = 0; j < 3; j++) {
      var uv = uvs[faces[k + j]];
      if (!uv) { ok = false; break; }
      us += uv[0]; vs += uv[1];
    }
    if (!ok) continue;
    var rgb = tin09SampleTexAt(decoded, us / 3, vs / 3);
    if (!rgb) continue;
    sampled++;
    var lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    lums.push(lum);
    var g = lum <= TIN09_TEX11_DARK_LUM ? groups.dark : groups.bright;
    g.lums.push(lum);
    g.rgb[0] += rgb[0]; g.rgb[1] += rgb[1]; g.rgb[2] += rgb[2];
  }
  if (!sampled) return null;
  function agg(arr) {
    if (!arr.length) return null;
    var sum = 0, mn = Infinity, mx = -Infinity;
    arr.forEach(function (x) { sum += x; if (x < mn) mn = x; if (x > mx) mx = x; });
    return { min: mn, max: mx, mean: sum / arr.length };
  }
  function groupStats(g) {
    var n = g.lums.length;
    return { count: n, lum: agg(g.lums),
      rgbMean: n ? [g.rgb[0] / n, g.rgb[1] / n, g.rgb[2] / n] : null };
  }
  var sorted = lums.slice().sort(function (a, b) { return a - b; });
  function quartile(p) {
    var pos = p * (sorted.length - 1);
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  return { lumLimit: TIN09_TEX11_DARK_LUM,
    texWidth: decoded[0].width, texHeight: decoded[0].height,
    total: Math.floor(faces.length / 3), sampled: sampled,
    lumMin: sorted[0], lumQ1: quartile(0.25), lumMed: quartile(0.5),
    lumQ3: quartile(0.75), lumMax: sorted[sorted.length - 1],
    dark: groupStats(groups.dark), bright: groupStats(groups.bright) };
}
function formatTin09Tex38Section(result, slot, tick) {
  function f1(x) { return x === null || x === undefined || !isFinite(x) ? "-" : String(Math.round(x * 10) / 10); }
  function rgbText(rgb) {
    return rgb ? "RGB(" + Math.round(rgb[0]) + ", " + Math.round(rgb[1]) + ", " + Math.round(rgb[2]) + ")" : "-";
  }
  var lines = [];
  lines.push("=== tin09 obj 2 subset 6 tex38 色実測（この bake の slot " + slot + " / tick " + tick + "） ===");
  if (!result) {
    lines.push("  （tex38 の色実測を計算できなかった — レイアウト不一致・tex38 のペイロード／デコード失敗・サンプル不成立のいずれか。subset 6 は v81 で表示に戻っており、この実測の成否は表示に影響しない）");
    return lines.join("\n");
  }
  lines.push("（tex38（" + result.texWidth + "x" + result.texHeight + "）を texturePayloads + texDecode でデコードした実データで、obj 2 subset 6 の各三角形を UV 重心（3頂点の UV の平均）から最近傍テクセル（両軸 REPEAT）でサンプルした色・輝度分布。暗い／明るいの境は tex11 色切り分けと同じ輝度 " + result.lumLimit + "。v76 で subset 6 を除外した判断は census の統計（三角形数＝固有頂点数の2倍）だけに基づき色は一度も測られていなかったため、tex38 が実際に暗い色かどうかを実測として残す。表示の判断には使わない計測）");
  lines.push("  obj 2 subset 6 tex38 三角形" + result.total + "（サンプル成立" + result.sampled + "）: サンプル輝度 最小=" + f1(result.lumMin) + " 第1四分位=" + f1(result.lumQ1) + " 中央値=" + f1(result.lumMed) + " 第3四分位=" + f1(result.lumQ3) + " 最大=" + f1(result.lumMax));
  [["暗い（輝度" + result.lumLimit + "以下）", result.dark], ["明るい（輝度" + result.lumLimit + "超）", result.bright]].forEach(function (pair) {
    var g = pair[1];
    if (!g.count) { lines.push("    " + pair[0] + ": 0件"); return; }
    lines.push("    " + pair[0] + ": " + g.count + "件 / 輝度[" + f1(g.lum.min) + "〜" + f1(g.lum.max) + " 平均" + f1(g.lum.mean) + "] / 平均サンプル色 " + rgbText(g.rgbMean));
  });
  return lines.join("\n");
}
function formatTin09GlbSection(glb, model) {
  var lines = [];
  lines.push("=== tin09 GLB側 primitive 棚卸し（書き出された GLB 実測） ===");
  lines.push("（この bake が packGlb で書き出した GLB を解析し直し、obj 2 / 16 / 31 の各メッシュが実際に持つ primitive を、material 名から読んだテクスチャと三角形数（index アクセサ件数 / 3）で列挙し、readMesh の subset 一覧と並べたもの。emitMesh は subset 順に primitive を出し、除外 subset は primitive を出さないため、両列は（テクスチャ, 三角形数）の並びで対応づく。obj 2 subset 6（tex38, 630 三角形）の primitive が GLB 側にあれば v81 の表示復帰は発火している（v76〜v80 では除外され primitive は無かった）");
  var parsed = ein06GlbParse(glb);
  if (!parsed) {
    lines.push("  （GLB の解析に失敗）");
    return lines.join("\n");
  }
  var gj = parsed.json;
  [2, 16, 31].forEach(function (oid) {
    var meshIndex = -1, meshName = "";
    (gj.nodes || []).forEach(function (node) {
      if (meshIndex >= 0 || !node || typeof node.name !== "string") return;
      var m = /_obj_(\d+)$/.exec(node.name);
      if (m && Number(m[1]) === oid && node.mesh !== undefined && node.mesh !== null) {
        meshIndex = node.mesh;
        meshName = node.name;
      }
    });
    var mesh = meshIndex >= 0 && gj.meshes ? gj.meshes[meshIndex] : null;
    var modelMesh = null;
    try { modelMesh = readMesh(model, oid, true); } catch (e) { modelMesh = null; }
    var subList = (modelMesh && modelMesh.subsets) ? modelMesh.subsets.map(function (sub, si) {
      return "subset " + si + " tex" + linedBaseTexture(sub[0]) + " " + ((sub[1] || []).length / 3) + "三角形";
    }).join(" / ") : "（readMesh 取得失敗）";
    lines.push("  obj " + oid + " のモデル subset: " + subList);
    if (!mesh || !mesh.primitives) {
      lines.push("  obj " + oid + " の GLB メッシュ: なし（ノードなし — この bake では描画されていない）");
      return;
    }
    var prims = mesh.primitives.map(function (prim, pi) {
      var mat = (prim.material !== undefined && prim.material !== null && gj.materials) ? gj.materials[prim.material] : null;
      var tex = "?";
      if (mat && typeof mat.name === "string") {
        /* Material names are label + "_" + texture index
           (plus any _uv / _env / _reflection suffix); the
           label here is the stem itself, so strip the
           exact "tin09_" prefix before reading the index
           (a bare digit scan would read the stem's own
           trailing digits instead). */
        var nm = mat.name;
        if (nm.indexOf("tin09_") === 0) nm = nm.slice(6);
        var tm = /^(\d+)/.exec(nm);
        if (tm) tex = tm[1];
      }
      var acc = (prim.indices !== undefined && prim.indices !== null && gj.accessors) ? gj.accessors[prim.indices] : null;
      var tris = acc && typeof acc.count === "number" ? acc.count / 3 : -1;
      return "primitive " + pi + " tex" + tex + " " + tris + "三角形";
    });
    lines.push("  obj " + oid + " の GLB メッシュ（\"" + meshName + "\", primitives=" + mesh.primitives.length + "）: " + prims.join(" / "));
  });
  return lines.join("\n");
}
/* detectEin06Obj4RegionSpecs: ein06 ONLY (DOA2U アイン衣装06),
   obj 4 ONLY — the single exception to the table-stem gate
   above. ein06 IS in ULTIMATE_LINED_SKIRTS
   ([4, [[21, 22, 23], 26], [[38], 40]]) and that entry and
   cullSkirtBackfaces' one-sided materials for it stay exactly
   as they are; the table path has no winding or normal repair,
   though, and the user's on-device screenshot (2026-12-25)
   shows flat, weave-less rectangular faces — light and dark
   grey mixed — standing on the jacket torso's side-to-front,
   wrapping the torso, while the red cape reads correctly.
   The on-device census for obj 4 (diagnostic id 26) shows
   several torso-band subsets whose facings split (tex27
   subsets 8/25 ~80 % outward, tex33 subset 23 ~75 %, tex32
   subset 22 ~91 %, tex34 subset 27 ~94 %, tex36 subset 29
   0 % over 13 triangles), but the aggregates alone do not
   identify which subset the rectangles are, so NO texture or
   subset is named here by guess: this function runs the
   shipped v51 REGION audit (inside linedPairSpecsForMesh —
   connected components of triangles whose geometric facing
   disagrees with their authored normals, classified by which
   signal runs radially outward, repaired as 'normals' by
   posed normal recompute or as 'flip' by winding reversal)
   on obj 4's rest mesh alone and returns ONLY its
   regionFixes. The census's pairs, pair flips and whole-
   subset normal fixes are deliberately discarded: pairs and
   one-siding are the table's domain for this stem, and no
   other mechanism was asked for. No other object of ein06
   is even read, and no other stem takes this path — the
   gate in bakeFrame names ein06 alone. The region repairs
   themselves are applied by bakeFrame to the posed parts
   before the emit (the only point a geometry/normal repair
   can take effect); the table's one-siding continues to be
   applied by cullSkirtBackfaces after addMaterials, exactly
   as before, so the finished GLB carries both. A diagnostic
   report for obj 4 alone is left in
   detectLinedSkirtSpecs.lastReport, in the same format as
   the census report, so what the audit measured and marked
   on the device's ISO can be read back through
   listMeshDiagnostics like bas05's. The report also carries
   the appended position section (per-subset bind-pose
   X/Y/Z ranges for all of obj 4's subsets, and the subset
   27 vs 8/25 XY-overlap Z tallies — see
   formatEin06Obj4PositionSection above), added 2026-12-25
   at the user's request after the reported textures
   identified subset 27 (tex34, the vest) as the white
   rectangles: the vest sheet's front/back relation to the
   jacket front panels is to be decided from those measured
   ranges, not guessed. The report likewise carries the
   appended weight section (subset 27's and subsets 8/25's
   dominant-bone distributions and compositions, and the
   nearest-vertex dominant-bone match / mismatch counts —
   see formatEin06Obj4WeightSection above), added 2026-12-25
   at the user's request (「ベストを戻してウェイト診断を
   入れる」) after the v59 isolation test confirmed the
   plates are subset 27 and the bind-pose positions leave
   skinning as the remaining candidate: whether the vest
   follows the same bones as the jacket surface it sits
   under is to be decided from those tallies, not guessed.
   The report likewise carries the appended depth section
   (subset 27's per-triangle protrusion past the subset
   8/25 surface at the same (x, y), barycentric Z on both
   sides — see formatEin06Obj4DepthSection above), added
   2026-12-25 at the user's request (「突出量の実測を
   入れる」) after the weight section closed the skinning
   candidate (both sheets are single-bone throughout):
   how far the vest actually sits in front of the panels,
   and therefore what any inward adjustment would have to
   exceed, is to be decided from those measured diffs, not
   guessed. The report likewise carries the appended ray
   section (subset 27's triangles ray-cast outward and
   inward against EVERY other subset of obj 4, first-hit
   distance and subset, with the outward coverage tallies
   and the protrusion count / maximum / pierced-subset
   breakdown, plus — added 2026-12-25 at the user's
   request — the centroid list of the outward-nothing
   triangles and their distribution against subset 27's
   full width / height — see formatEin06Obj4RaySection
   above), added 2026-12-25 at the user's request (「全 subset
   相手の実測を入れる」) after the depth section showed
   the vest behind the front panels everywhere they
   overlap in XY, with most vest triangles falling outside
   the panels' range entirely: which subset the vest
   actually pokes through, and by how much, is to be
   decided from those ray measurements, not guessed. The
   report likewise carries the appended texture-sample
   section (subset 27's per-triangle UV barycentres with
   the actual tex34 colours sampled there through
   texturePayloads + texDecode, its UV range and
   sample-luminance quartiles, and the same aggregates
   for the control subsets 8 (tex27) and 29 (tex36) —
   see formatEin06Obj4TextureSampleSection above), added
   2026-12-25 at the user's request (「続けてね」) after
   the cross-object ray measurement closed the
   covering-face line (no other object covers the vest's
   band) and the user's screenshot reframed the defect —
   subset 27 itself renders mostly pale with a few dark
   squares in what the user identifies as the vest's
   real colour: whether the pale triangles' UVs land on
   a pale part of tex34 is to be decided from these
   samples, not guessed. */
function detectEin06Obj4RegionSpecs(model) {
  var specs = [];
  detectLinedSkirtSpecs.lastReport = null;
  var mesh;
  try { mesh = readMesh(model, 4, true); }
  catch (e) {
    detectLinedSkirtSpecs.lastReport = formatLinedCensusReport([{ obj: 4, diag: null, spec: null,
      error: e && e.message ? e.message : String(e) }]);
    return specs;
  }
  var found = linedPairSpecsForMesh(mesh);
  var spec = null;
  if (found.regionFixes.length) {
    spec = { obj: 4,
      pairs: [],
      pairSubsets: [],
      pairFlips: [],
      normalFixSubsets: [],
      regionFixes: found.regionFixes };
    specs.push(spec);
  }
  var report = formatLinedCensusReport([{ obj: 4, diag: found.diag, spec: spec }]);
  /* Position-range addition (2026-12-25, user-approved):
     append the per-subset bind-pose position ranges and the
     subset 27 vs 8/25 overlap Z tallies (see
     formatEin06Obj4PositionSection above) to this report
     only. Measurement only — the returned specs, the region
     audit's marks and every rendering decision are exactly
     as before; a failure in the added formatting keeps the
     base report rather than breaking the bake. */
  try {
    report += "\n\n" + formatEin06Obj4PositionSection(mesh);
  } catch (ignore) { /* the base census report still stands */ }
  /* Weight addition (2026-12-25, user-approved): append the
     skin-weight tallies (see formatEin06Obj4WeightSection
     above) to this report only — subset 27's and subsets
     8/25's dominant-bone distributions and compositions,
     and the nearest-vertex dominant-bone match / mismatch
     counts. Measurement only, same failure posture as the
     position section: a formatting failure keeps the report
     accumulated so far rather than breaking the bake. */
  try {
    report += "\n\n" + formatEin06Obj4WeightSection(mesh);
  } catch (ignore) { /* the report so far still stands */ }
  /* Depth addition (2026-12-25, user-approved): append the
     measured protrusion section (see
     formatEin06Obj4DepthSection above) to this report only
     — subset 27's triangles against the subset 8/25 surface
     at the same (x, y), barycentric Z on both sides.
     Measurement only, same failure posture as the position
     and weight sections: a formatting failure keeps the
     report accumulated so far rather than breaking the
     bake. */
  try {
    report += "\n\n" + formatEin06Obj4DepthSection(mesh);
  } catch (ignore) { /* the report so far still stands */ }
  /* Ray addition (2026-12-25, user-approved): append the
     all-subset ray measurement section (see
     formatEin06Obj4RaySection above) to this report only
     — subset 27's triangles ray-cast outward and inward
     against every other subset of obj 4. Measurement
     only, same failure posture as the position, weight
     and depth sections: a formatting failure keeps the
     report accumulated so far rather than breaking the
     bake. */
  try {
    report += "\n\n" + formatEin06Obj4RaySection(mesh);
  } catch (ignore) { /* the report so far still stands */ }
  /* Texture-sample addition (2026-12-25, user-approved):
     append the texture-sample measurement section (see
     formatEin06Obj4TextureSampleSection above) to this
     report only — subset 27's per-triangle UV
     barycentres with the actual tex34 colours sampled
     there through texturePayloads + texDecode, its UV
     range and sample-luminance quartiles, and the same
     aggregates for the control subsets 8 and 29.
     Measurement only, same failure posture as the
     position, weight, depth and ray sections: a
     formatting failure keeps the report accumulated so
     far rather than breaking the bake. */
  try {
    report += "\n\n" + formatEin06Obj4TextureSampleSection(model, mesh);
  } catch (ignore) { /* the report so far still stands */ }
  detectLinedSkirtSpecs.lastReport = report;
  return specs;
}
/* formatEin06Obj33ShellSection: ein06 ONLY, obj 33 ONLY —
   the inward lining-shell rule's per-subset record for
   obj 33, in plain text, appended to the same diagnostic
   report (detectLinedSkirtSpecs.lastReport) right after
   the obj-33 census block. It replaces the retired pair-
   detection decision trace (formatEin06Obj33DecisionSection):
   the real data settled that path — the bake report from
   the device (id 161) showed detectEin06Obj33PairSpecs
   counting 0 coincident pairs across all 12 combinations
   of obj 33's exterior subsets (0: tex21, 1: tex22,
   2: tex23) and lining subsets (3 / 4 / 12 / 14: tex26),
   because obj 33's lining is not a coincident sheet over
   the exterior but a separate shell at an offset position,
   so no pair can ever qualify there (the coincident pairs
   exist only on obj 4's side). This section records the
   rule that replaced it — inwardShellSubsetsForMesh, the
   generic inward lining-shell rule added for ein00 in
   v64 — from the census's own diag snapshot (found.diag,
   the same tallies formatLinedCensusReport prints):
   - for EVERY obj-33 subset: its base texture, triangle
     count, radial-outward tally and rate, and the verdict
     — 該当 when the rule marked it, 不該当 with the exact
     guard that kept it out, checked in the rule's own
     order (already one-sided by the pair detection /
     triangle count under 20 / no radially classifiable
     triangles / radial-outward rate over 15 %);
   - the list of subsets the rule one-sided (the spec's
     inwardShellSubsets — the subsets whose one-siding
     fires at bake; cullSkirtBackfaces' firing record and
     the GLB-side section in the same report confirm the
     primitives it actually landed on).
   Pure formatting of measurements already taken: no
   geometry, material, census mark or rendering state is
   touched, and the detection itself is unchanged. */
function formatEin06Obj33ShellSection(found, shells) {
  function pct(part, whole) {
    return whole > 0 ? Math.round(100 * part / whole) + "%" : "-";
  }
  var lines = [];
  lines.push("=== ein06 obj 33: 内向き裏地シェル規則の判定（detectEin06Obj33ShellSpecs） ===");
  lines.push("規則: 放射外向き15%以下・三角形20件以上の subset を内向き裏地シェルと判定し、その subset だけを片面化する（v64 で ein00 に入れた汎用規則と同一判定）。ペア検出で既に片面化される subset は対象にしない。");
  var marked = {};
  (shells || []).forEach(function (sh) { marked[sh.si] = true; });
  var paired = {};
  found.pairs.forEach(function (f) {
    if (f.subsets) f.subsets.forEach(function (si) { paired[si] = true; });
  });
  lines.push("オブジェクト33の subset ごとの判定（census 実測）:");
  found.diag.subsets.forEach(function (s) {
    var verdict;
    if (marked[s.si]) verdict = "該当 → 片面化対象";
    else if (paired[s.si]) verdict = "不該当: ペア検出で片面化される subset のため対象外";
    else {
      var inWidePair = found.pairs.some(function (f) {
        if (f.subsets) return false;
        return s.tex !== null && (f.pair[0].indexOf(s.tex) >= 0 || f.pair[1] === s.tex);
      });
      if (inWidePair) verdict = "不該当: テクスチャ全体で成立したペアに含まれるテクスチャの subset のため対象外";
      else if (s.tris < 20) verdict = "不該当: 三角形数 " + s.tris + " が閾値20件未満";
      else if (!(s.radialCount > 0)) verdict = "不該当: 放射判定可能な三角形なし";
      else if (s.radialOut * 20 > s.radialCount * 3) verdict = "不該当: 放射外向き率 " + pct(s.radialOut, s.radialCount) + " が閾値15%超";
      else verdict = "不該当: 理由不明（想定外・要確認）";
    }
    lines.push("  subset " + s.si + ": tex=" + (s.tex === null ? "なし" : s.tex)
      + " 三角形=" + s.tris
      + " 放射外向き=" + s.radialOut + "/" + s.radialCount + " (" + pct(s.radialOut, s.radialCount) + ")"
      + " → " + verdict);
  });
  lines.push("片面化が発火した subset: " + ((shells && shells.length)
    ? "[" + shells.map(function (sh) { return "subset" + sh.si; }).join(", ") + "]"
    : "なし（該当 subset なし）"));
  return lines.join("\n");
}
/* detectEin06Obj33ShellSpecs: ein06 ONLY (DOA2U アイン衣装06),
   obj 33 ONLY — the second ein06 exception beside
   detectEin06Obj4RegionSpecs above. History: the plate on
   ein06's torso was identified on the real device
   (2026-12-25) as mesh_21_3 — obj 33 subset 3, tex26 —
   and v74 first tried running the pair detection on obj 33
   (detectEin06Obj33PairSpecs, now retired). The bake
   report from the real ISO (id 161) settled that path:
   the pair detection counted 0 coincident pairs across
   all 12 combinations of obj 33's exterior subsets
   (0: tex21, 1: tex22, 2: tex23) and lining subsets
   (3 / 4 / 12 / 14: tex26) — obj 33's lining is not a
   coincident sheet over the exterior but a separate shell
   at an offset position, so the pair detection can never
   qualify there (the coincident pairs exist only on
   obj 4's side). The same report's census measured obj
   33's lining subsets 3 (tex26, 120 triangles) and 4
   (tex26, 102 triangles) at radial-outward 0/120 and
   0/102 (0 %) — completely inward shells — while subsets
   12 / 14 are 2-triangle pieces each. This function
   therefore applies the generic inward lining-shell rule
   instead (inwardShellSubsetsForMesh — the rule added for
   ein00 in v64: a subset measured at 15 % radial-outward
   or less over at least 20 triangles is an inward lining
   shell and is one-sided, that subset only), computed
   from obj 33's census tallies exactly as the unlisted
   stems compute it, and returns a spec carrying ONLY
   inwardShellSubsets: no pairs, no pair flips, and the
   census's normal / region fixes for obj 33 are
   discarded. On the measured data subsets 3 and 4
   qualify; subsets 12 / 14 fall under the 20-triangle
   floor and stay double-sided, as the rule dictates.
   cullSkirtBackfaces' inward-shell path then one-sides
   exactly the marked subsets' primitives through
   one-sided clones of their own materials. A plain extra
   table entry for obj 33 is still NOT used: table specs
   one-side texture-wide within their object, which would
   one-side all four tex26 subsets unconditionally. Obj
   4's table entry and its result are untouched, and no
   other stem takes this path. The obj-33 census block and
   the rule's per-subset record (formatEin06Obj33ShellSection)
   are appended to the report detectEin06Obj4RegionSpecs
   left in detectLinedSkirtSpecs.lastReport (this function
   is called after it in bakeFrame), so what was measured
   and marked on the device's ISO can be read back through
   listMeshDiagnostics like the obj-4 sections. */
function detectEin06Obj33ShellSpecs(model) {
  var specs = [];
  var mesh;
  try { mesh = readMesh(model, 33, true); }
  catch (e) {
    if (detectLinedSkirtSpecs.lastReport) {
      detectLinedSkirtSpecs.lastReport += "\n\n=== ein06 obj 33: 内向き裏地シェル規則 ===\n読み取り失敗: "
        + (e && e.message ? e.message : String(e));
    }
    return specs;
  }
  var found = linedPairSpecsForMesh(mesh);
  var shells = inwardShellSubsetsForMesh(found);
  var spec = null;
  if (shells.length) {
    spec = { obj: 33,
      pairs: [],
      pairSubsets: [],
      pairFlips: [],
      normalFixSubsets: [],
      regionFixes: [],
      inwardShellSubsets: shells };
    specs.push(spec);
  }
  if (detectLinedSkirtSpecs.lastReport) {
    try {
      detectLinedSkirtSpecs.lastReport += "\n\n" + formatLinedCensusReport([{ obj: 33, diag: found.diag, spec: spec }]);
    } catch (ignore) { /* the obj-4 report still stands */ }
    /* Per-subset record of the rule's judgements (see
       formatEin06Obj33ShellSection above): the census
       block alone does not say, for each subset, which
       guard of the rule kept it out, so the judgement
       itself — radial-outward rate, triangle count,
       verdict — is recorded here too. Formatting only;
       the spec computed above is unchanged. */
    try {
      detectLinedSkirtSpecs.lastReport += "\n\n" + formatEin06Obj33ShellSection(found, shells);
    } catch (ignore) { /* the census block above still stands */ }
  }
  return specs;
}
/* extractEin06Obj4Textures: ein06 ONLY (DOA2U アイン衣装06),
   obj 4 ONLY — the actual images of every texture obj 4's
   subsets use, for the texture-identification diagnostic the
   user approved on 2026-12-25 (「そうしてね」). The defect
   under investigation is on the jacket torso: flat, weave-less
   rectangular faces — light grey with dark grey squares —
   standing on the exterior at the front of the jacket. The
   census aggregates (per-subset facing tallies for tex27 /
   tex32 / tex33 / tex34 / tex36 and the rest) cannot say WHICH
   texture those rectangles are drawn with; only the textures'
   real images can, and they exist only inside the ISO on the
   user's device. This function therefore collects the distinct
   base textures of obj 4's subsets (linedBaseTexture, so plain,
   layered and UvOverlay keys all count by their base), keeps
   the tex21–tex40 range those subsets use, decodes each one
   from the model's own texture payloads exactly as
   addMaterials does (texturePayloads + texDecode + pngEncode),
   and resolves to [{texIndex, width, height, png}] in texture
   order. It reads nothing but obj 4's subset list and the
   texture payloads, changes no geometry, material or rendering
   state, and is used only by the two senders below (the
   bakeFrame hook and the app layer's cached-open hook, both
   ein06-gated). A texture whose payload carries an error, or
   whose decode/encode fails, is skipped — the rest still send,
   and listModelTextures shows exactly which numbers arrived. */
function extractEin06Obj4Textures(model) {
  var mesh;
  try { mesh = readMesh(model, 4, true); }
  catch (e) { return Promise.resolve([]); }
  var wanted = {};
  mesh.subsets.forEach(function (sub) {
    var tex = linedBaseTexture(sub[0]);
    if (tex === null || tex === undefined) return;
    if (tex >= 21 && tex <= 40) wanted[tex] = true;
  });
  var payloads;
  try { payloads = texturePayloads(model, true); }
  catch (e) { return Promise.resolve([]); }
  var indices = Object.keys(wanted).map(Number).sort(function (a, b) { return a - b; });
  var out = [];
  var chain = Promise.resolve();
  indices.forEach(function (texIndex) {
    chain = chain.then(function () {
      var entry = payloads[texIndex];
      if (!entry || entry[4]) return;
      var got;
      try { got = texDecode(entry[1], entry[2], entry[3]); }
      catch (e) { return; }
      var tex = got[0], rgba = got[1];
      return pngEncode(tex.width, tex.height, rgba).then(function (png) {
        out.push({ texIndex: texIndex, width: tex.width, height: tex.height, png: png });
      }).catch(function () { /* skip this texture only */ });
    });
  });
  return chain.then(function () { return out; });
}
/* sendEin06Obj4Textures: fire-and-forget delivery of
   extractEin06Obj4Textures' images through the server bridge
   (logBridge.ts reportModelTexture → reportModelTextures),
   in the same style as the mesh-diagnostic report: reporting
   must never break a bake or an open, so every failure is
   swallowed here. One bridge call per texture, so one failed
   upload cannot take the rest down with it. */
function sendEin06Obj4Textures(model, stem) {
  try {
    var bridge = typeof window !== "undefined" ? window.__DOAX_SERVER_LOG__ : null;
    if (!bridge || !bridge.reportModelTexture) return;
    extractEin06Obj4Textures(model).then(function (items) {
      items.forEach(function (item) {
        try {
          var sent = bridge.reportModelTexture({
            stem: stem || "ein06",
            texIndex: item.texIndex,
            width: item.width,
            height: item.height,
            blob: new Blob([item.png], { type: "image/png" })
          });
          if (sent && sent.catch) sent.catch(function () { /* ignore */ });
        } catch (ignore) { /* reporting must never break the viewer */ }
      });
    }).catch(function () { /* ignore */ });
  } catch (ignore) { /* reporting must never break the viewer */ }
}
/* extractEin00AllTextures: ein00 ONLY (DOA2U アイン衣装00,
   the initial costume) — the actual images of EVERY texture
   in the model, for the texture-identification diagnostic
   the user asked for on 2026-12-25: a flat purple sheet,
   apparently the jacket's lining, renders over the jacket's
   right torso and hangs below its hem, and which texture
   number paints that purple sheet can only be settled from
   the textures' real images, which exist only inside the
   ISO on the user's device. Unlike ein06's report above
   (one object's subsets, a bounded range), the target subset
   here is not yet identified, so this collects the model's
   WHOLE texture set: every entry of texturePayloads, in
   texture-number order, decoded exactly as addMaterials
   does (texturePayloads + texDecode + pngEncode), resolving
   to [{texIndex, width, height, png}]. It reads nothing but
   the texture payloads, changes no geometry, material or
   rendering state, and is used only by the two senders below
   (the bakeFrame hook and the app layer's cached-open hook,
   both ein00-gated). A texture whose payload carries an
   error, or whose decode/encode fails, is skipped — the
   rest still send, and listModelTextures shows exactly
   which numbers arrived. */
function extractEin00AllTextures(model) {
  var payloads;
  try { payloads = texturePayloads(model, true); }
  catch (e) { return Promise.resolve([]); }
  var out = [];
  var chain = Promise.resolve();
  payloads.forEach(function (entry, texIndex) {
    chain = chain.then(function () {
      if (!entry || entry[4]) return;
      var got;
      try { got = texDecode(entry[1], entry[2], entry[3]); }
      catch (e) { return; }
      var tex = got[0], rgba = got[1];
      return pngEncode(tex.width, tex.height, rgba).then(function (png) {
        out.push({ texIndex: texIndex, width: tex.width, height: tex.height, png: png });
      }).catch(function () { /* skip this texture only */ });
    });
  });
  return chain.then(function () { return out; });
}
/* sendEin00AllTextures: fire-and-forget delivery of
   extractEin00AllTextures' images through the server bridge
   (logBridge.ts reportModelTexture → reportModelTextures),
   in the same style as sendEin06Obj4Textures above:
   reporting must never break a bake or an open, so every
   failure is swallowed here. One bridge call per texture,
   so one failed upload cannot take the rest down with it. */
function sendEin00AllTextures(model, stem) {
  try {
    var bridge = typeof window !== "undefined" ? window.__DOAX_SERVER_LOG__ : null;
    if (!bridge || !bridge.reportModelTexture) return;
    extractEin00AllTextures(model).then(function (items) {
      items.forEach(function (item) {
        try {
          var sent = bridge.reportModelTexture({
            stem: stem || "ein00",
            texIndex: item.texIndex,
            width: item.width,
            height: item.height,
            blob: new Blob([item.png], { type: "image/png" })
          });
          if (sent && sent.catch) sent.catch(function () { /* ignore */ });
        } catch (ignore) { /* reporting must never break the viewer */ }
      });
    }).catch(function () { /* ignore */ });
  } catch (ignore) { /* reporting must never break the viewer */ }
}
/* formatEin00TextureColorSection: ein00 ONLY (DOA2U アイン
   衣装00) — a per-texture AVERAGE-COLOUR census of the
   model's WHOLE texture set, appended to ein00's mesh
   diagnostic report (the census report bakeFrame sends
   through reportMeshDiagnostic) at the user's request
   (2026-12-25). Purpose: the purple sheet over ein00's
   jacket is identified as a texture only by its colour;
   the reported texture IMAGES (sendEin00AllTextures above)
   settle it by eye, and this section settles it by number
   — for every texture, the mean R / G / B over all of its
   pixels and the R・G・B ordering, the purple test being
   whether R and B both exceed G (a purple/lavender paint
   averages red and blue above green). The decode is the
   texture report's own real data path, unchanged:
   texturePayloads(model, true) + texDecode, exactly what
   extractEin00AllTextures decodes before pngEncode — no
   PNG round-trip, no second decoder. Synchronous (texDecode
   is synchronous; only pngEncode is async), so bakeFrame
   can append it to the report inline. A texture whose
   payload carries an error, or whose decode throws, is
   listed as 集計不可 and the rest still tally. Pure
   measurement: no geometry, material, census mark or
   rendering state is touched, and no other stem's report
   gains this section (the bakeFrame append is gated to
   ein00 exactly). */
function formatEin00TextureColorSection(model) {
  var payloads;
  try { payloads = texturePayloads(model, true); }
  catch (e) { return "=== ein00 テクスチャ色集計 ===\n  （texturePayloads の取得に失敗: " + (e && e.message ? e.message : String(e)) + "）"; }
  var lines = [];
  lines.push("=== ein00 テクスチャ色集計（全テクスチャの平均色） ===");
  lines.push("（テクスチャ送信処理と同じ実データ（texturePayloads + texDecode）でデコードし、テクスチャごとに全ピクセルの RGB 平均と大小関係を出した。紫系の目安は R>G かつ B>G（赤と青が緑より大きい）。）");
  var tallied = 0;
  payloads.forEach(function (entry, texIndex) {
    if (!entry || entry[4]) {
      lines.push("  tex" + texIndex + ": 集計不可（ペイロードエラー）");
      return;
    }
    var got;
    try { got = texDecode(entry[1], entry[2], entry[3]); }
    catch (e) {
      lines.push("  tex" + texIndex + ": 集計不可（デコード失敗）");
      return;
    }
    var tex = got[0], rgba = got[1];
    var n = tex.width * tex.height;
    if (!n || !rgba || rgba.length < n * 4) {
      lines.push("  tex" + texIndex + ": 集計不可（画素データなし）");
      return;
    }
    var sr = 0, sg = 0, sb = 0;
    for (var i = 0; i < n; i++) {
      sr += rgba[i * 4]; sg += rgba[i * 4 + 1]; sb += rgba[i * 4 + 2];
    }
    var r = sr / n, g = sg / n, b = sb / n;
    var order = [["R", r], ["G", g], ["B", b]]
      .sort(function (a, c) { return c[1] - a[1]; })
      .map(function (p) { return p[0]; }).join(">");
    var purple = (r > g && b > g) ? "紫系の目安あり（R>G かつ B>G）" : "紫系の目安なし";
    lines.push("  tex" + texIndex + " (" + tex.width + "x" + tex.height + "): 平均色 R=" + Math.round(r)
      + " G=" + Math.round(g) + " B=" + Math.round(b)
      + " 大小関係 " + order + " / " + purple);
    tallied++;
  });
  if (!payloads.length) lines.push("  （テクスチャなし）");
  lines.push("  集計できたテクスチャ=" + tallied + " / 全 " + payloads.length + " 件");
  return lines.join("\n");
}
/* repairPosedSubsetNormals: recompute one posed part's vertex
   normals for the given subsets from the part's own posed
   geometry — the area-weighted average of each subset's
   triangle facings, the same construction readMesh's
   zero-normal repair and the strand re-shade use — replacing
   authored normals the census's subset audit found
   systematically against those facings (bas05's belly band:
   normals authored frontward across a wrap whose winding is
   correct, so the band blew out from the front and fell to
   ambient from the back under the camera-following key
   light). Only the listed subsets' vertices change; a vertex
   shared with an unlisted subset takes the recomputed normal
   too, which at a continuous seam is the direction both
   subsets' geometry already agrees on. A vertex whose
   accumulated facing is degenerate keeps its posed normal. */
function repairPosedSubsetNormals(part, subsetIdxs) {
  var pos = part.positions, subsets = part.mesh.subsets;
  subsetIdxs.forEach(function (si) {
    var sub = subsets[si];
    if (!sub) return;
    var faces = sub[1], sums = {};
    for (var k = 0; k + 2 < faces.length; k += 3) {
      var a = faces[k], b = faces[k + 1], c = faces[k + 2];
      var pa = pos[a], pb = pos[b], pc = pos[c];
      if (!pa || !pb || !pc) continue;
      var ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
      var vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx === 0 && ny === 0 && nz === 0) continue;
      [a, b, c].forEach(function (ix) {
        var s = sums[ix] || (sums[ix] = [0, 0, 0]);
        s[0] += nx; s[1] += ny; s[2] += nz;
      });
    }
    Object.keys(sums).forEach(function (key) {
      var ix = Number(key), s = sums[key];
      var len = Math.hypot(s[0], s[1], s[2]);
      if (len < 1e-12 || !part.normals[ix]) return;
      part.normals[ix] = [s[0] / len, s[1] / len, s[2] / len];
    });
  });
}
/* repairPosedRegionNormals: repairPosedSubsetNormals at
   REGION granularity — recompute the posed vertex normals
   of one subset's listed triangles (ordinals into the
   subset's face list) from the posed geometry. For a defect
   that lives inside one subset of a garment (bas05's belly
   area, per the user's correction: part of the jacket
   itself, not a separate part), where the whole-subset
   repair's thresholds and pair-participation guard can
   never fire. Only the listed triangles contribute; a
   vertex on the region's boundary takes the region-side
   normal, which at a continuous seam is the direction both
   sides' geometry already agrees on. */
function repairPosedRegionNormals(part, subsetIdx, triOrds) {
  var pos = part.positions, sub = part.mesh.subsets[subsetIdx];
  if (!sub) return;
  var faces = sub[1], sums = {};
  triOrds.forEach(function (ord) {
    var k = ord * 3;
    if (k + 2 >= faces.length) return;
    var a = faces[k], b = faces[k + 1], c = faces[k + 2];
    var pa = pos[a], pb = pos[b], pc = pos[c];
    if (!pa || !pb || !pc) return;
    var ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
    var vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx === 0 && ny === 0 && nz === 0) return;
    [a, b, c].forEach(function (ix) {
      var s = sums[ix] || (sums[ix] = [0, 0, 0]);
      s[0] += nx; s[1] += ny; s[2] += nz;
    });
  });
  Object.keys(sums).forEach(function (key) {
    var ix = Number(key), s = sums[key];
    var len = Math.hypot(s[0], s[1], s[2]);
    if (len < 1e-12 || !part.normals[ix]) return;
    part.normals[ix] = [s[0] / len, s[1] / len, s[2] / len];
  });
}
/* reverseRegionTriangles: reverse the winding of one
   subset's listed triangles in the posed part, in place —
   the region-granularity form of the v48 subset flips, for
   a region whose authored normals are sound and whose
   geometric facings alone run reversed. Runs on the fresh
   per-bake part before emitMesh, which then applies its own
   mirror reversal uniformly, so the listed triangles end
   up opposite to their subset's other triangles exactly as
   a subset flip does. */
function reverseRegionTriangles(part, subsetIdx, triOrds) {
  var sub = part.mesh.subsets[subsetIdx];
  if (!sub) return;
  var faces = sub[1];
  triOrds.forEach(function (ord) {
    var k = ord * 3;
    if (k + 2 >= faces.length) return;
    var tmp = faces[k + 1];
    faces[k + 1] = faces[k + 2];
    faces[k + 2] = tmp;
  });
}
function readObject(model, ordinal, baseColorOnly) {
  var d = DV(model);
  if (model.length < 40 || !bytesEq(d, 0, "XPR0") || !bytesEq(d, 20, "MDL\0")) err("Missing DOA3 model header");
  var th = munpack(model, 4, "II"), total = th[0], header = th[1];
  var ot = munpack(model, 24, "II"), objects = ot[0], textures = ot[1];
  if (!(40 + 4 * objects <= header && header <= total && total === model.length) || !(0 <= ordinal && ordinal < objects))
    err("Invalid model size or object ordinal");
  var obj = munpack(model, 40 + 4 * ordinal, "I")[0];
  if (obj + 96 > header || !bytesEq(d, obj, "OBJ\0")) err("Invalid object header");
  if (munpack(model, obj + 4, "II").some(function (v) { return v !== 0; }) ||
      munpack(model, obj + 32, "12I").some(function (v) { return v !== 0; })) err("Unsupported vertex layout");
  var vb = munpack(model, obj + 16, "4I"), vertices = vb[0], vertexData = vb[1], count = vb[2], indexData = vb[3];
  if (!(0 < vertices && vertices <= 65536 && header <= vertexData && vertexData <= total - 32 * vertices &&
        obj + 104 <= indexData && indexData <= header - 2 * count)) err("Invalid vertex or index buffer");
  var positions = [], normals = [], uvs = [], zeroNormals = {};
  for (var pos = vertexData; pos < vertexData + 32 * vertices; pos += 32) {
    var v = munpack(model, pos, "8f");
    if (!v.every(isFinite)) err("Unsupported vertex data");
    var vi = positions.length;
    if (v[3] === 0 && v[4] === 0 && v[5] === 0) zeroNormals[vi] = true;
    else if (Math.abs(Math.hypot(v[3], v[4], v[5]) - 1) > 0.01) err("Unsupported vertex data");
    positions.push([v[0], v[1], -v[2]]);
    normals.push([v[3], v[4], -v[5]]);
    uvs.push([v[6], v[7]]);
  }
  var indices = munpack(model, indexData, count + "H");
  if (!indices.length || Math.max.apply(null, indices) >= vertices) err("Invalid vertex index");
  var cursor = obj + 96, subsets = [], nextIndex = 0, terminated = false;
  while (cursor + 8 <= indexData) {
    var tw = munpack(model, cursor, "II"), tag = tw[0], words = tw[1];
    if (tag === 0) {
      if (words !== 0x12345678 || cursor + 8 !== indexData) err("Unexpected end of material records");
      terminated = true; break;
    }
    if (tag !== 0x80000000 || words < 33 || cursor + words * 4 > indexData) err("Unsupported material record");
    var record = munpack(model, cursor, words + "I");
    var stages = record[26], texture = record[27];
    var material = texture;
    if (stages === 3 && baseColorOnly) {
      if (record.length < 41 || (record[28] !== 0 && record[28] !== 1) || record[29] !== 3 ||
          (record[30] !== 0x400 && record[30] !== 0x1000400) || record[31] >= textures ||
          record[32] !== 1 || record[33] !== 4 ||
          (record[34] !== 0x400 && record[34] !== 0x1000400) ||
          record[35] !== 0x888 || record[36] !== 0 || record[37] !== 5 || record[38] !== 1024)
        err("Unsupported three-stage material");
      if (record[30] === 0x1000400) {
        if (record[28] !== 0 || record[34] !== 0x1000400) err("Unsupported reflection texture coordinates");
        material = new ReflectionTexture(texture);
      }
    } else if (stages !== 1) err("Requires a single base color texture");
    if (stages === 1 && record[27] === 0x888 && record[28] === 0 && record[29] === 5 && record[30] === 0x400) {
      var rgba = munpack(model, cursor + 0x24, "4f");
      if (rgba[3] !== 1 || !rgba.slice(0, 3).every(function (x) { return 0 <= x && x <= 1; }))
        err("Unsupported diffuse-only material");
      material = new DiffuseMaterial(rgba);
    } else if (texture >= textures) err("Missing base color texture");
    var drawHeader = 27 + 4 * stages;
    var draws = record[drawHeader];
    var firstDraw = drawHeader + 2;
    if (!draws || words !== firstDraw + 4 * draws || record[drawHeader + 1] !== 0) err("Invalid draw list");
    var faces = [];
    for (var j = firstDraw; j < words; j += 4) {
      var size = record[j], start = record[j + 1], triangles = record[j + 2], mode = record[j + 3];
      if ([0, 2, 0x900, 0x901].indexOf(mode) < 0 || !triangles || size !== 32 * (triangles + 2) || start !== nextIndex)
        err("Unsupported strip or index span");
      if (j !== firstDraw) {
        if (mode === 2) {
          if (start + 1 >= count || indices[start] !== indices[start + 1]) err("Invalid strip parity connector");
          start += 1;
        }
        if (start + 2 >= count || indices[start - 1] !== indices[start] || indices[start + 1] !== indices[start + 2])
          err("Invalid strip connector");
        start += 2;
      }
      nextIndex = start + triangles + 2;
      if (nextIndex > count) err("Strip outside index buffer");
      faces = faces.concat(stripFaces(indices.slice(start, nextIndex), positions, normals));
    }
    if (faces.length) subsets.push([material, faces]);
    cursor += words * 4;
  }
  if (!terminated) err("Missing material terminator");
  if (nextIndex !== count) err("Unconsumed index data");
  if (!subsets.length) err("No drawable triangles");
  var zeroList = Object.keys(zeroNormals).map(Number);
  if (zeroList.length) {
    var candByPos = {};
    zeroList.forEach(function (i) { candByPos[positions[i].join(",")] = {}; });
    positions.forEach(function (point, i) {
      var k = point.join(",");
      if ((k in candByPos) && !zeroNormals[i]) candByPos[k][normals[i].join(",")] = normals[i];
    });
    var surface = {};
    subsets.forEach(function (sub) {
      var faces = sub[1];
      for (var j = 0; j < faces.length; j += 3) {
        var tri = [faces[j], faces[j + 1], faces[j + 2]];
        var affected = tri.filter(function (v) { return zeroNormals[v]; });
        if (!affected.length) continue;
        var ab = [0, 1, 2].map(function (ax) { return positions[tri[1]][ax] - positions[tri[0]][ax]; });
        var ac = [0, 1, 2].map(function (ax) { return positions[tri[2]][ax] - positions[tri[0]][ax]; });
        affected.forEach(function (vertex) {
          var dir = surface[vertex] || (surface[vertex] = [0, 0, 0]);
          for (var axis = 0; axis < 3; axis++) {
            var j1 = (axis + 1) % 3, j2 = (axis + 2) % 3;
            dir[axis] += ac[j1] * ab[j2] - ac[j2] * ab[j1];
          }
        });
      }
    });
    zeroList.forEach(function (i) {
      var options = Object.keys(candByPos[positions[i].join(",")]).map(function (k) { return candByPos[positions[i].join(",")][k]; });
      if (!(i in surface)) err("Unresolved zero normal");
      if (!options.length) err("Missing coincident normal on visible triangle");
      if (options.length === 1) { normals[i] = options[0]; return; }
      var ranked = options.map(function (n) {
        var dot = 0;
        for (var ax = 0; ax < 3; ax++) dot += n[ax] * surface[i][ax];
        return [dot, n];
      }).sort(function (a, b) { return a[0] - b[0]; });
      if (ranked[ranked.length - 1][0] <= ranked[ranked.length - 2][0]) err("Ambiguous normal at collapsed triangle");
      normals[i] = ranked[ranked.length - 1][1];
    });
  }
  return { positions: positions, normals: normals, uvs: uvs, weights: [], subsets: subsets };
}

/* ================= fighting titles: tools/doa2u_head.py (draw lists) ================= */
function primaryDraws(cat) {
  if (cat.length < 32) err("Truncated head companion");
  var hdr = munpack(cat, 0, "3I"), tag = hdr[0], base = hdr[1], end = hdr[2];
  if (tag !== 0x20 || !(20 <= base && base <= end - 12) || end > cat.length) err("Invalid CAT main section");
  var scripts = [], pos = base, terminated = false, d = DV(cat);
  for (pos = base; pos < end - 7; pos += 8) {
    var value = u32(d, pos), kind = u32(d, pos + 4);
    if (kind === 0) { terminated = true; break; }
    if (kind === 1) scripts.push(base + value);
  }
  if (!terminated) err("Unterminated CAT descriptor table");
  if (scripts.length !== 1 || !(pos + 8 <= scripts[0] && scripts[0] < end)) err("Unsupported primary draw list");
  var draws = [];
  pos = scripts[0];
  while (pos < end) {
    var op = cat[pos];
    if (op === 0) return draws;
    if ((op !== 1 && op !== 2) || pos + 3 > end) err("Unsupported primary draw instruction");
    draws.push([op, cat[pos + 1], cat[pos + 2]]);
    pos += 3;
  }
  err("Unterminated primary draw list");
}
function drawBone(rig, selector) {
  var slot = selector >= 0x80 ? rig.data[rig.pos(0x64c930 + selector)] : selector;
  if (slot >= 32) err("Invalid rigid bone selector");
  return slot;
}
function primaryBodyDraws(model, cat, rig, joints) {
  var jointBones = {};
  Object.keys(joints).forEach(function (k) { jointBones[joints[k].obj] = joints[k].a; });
  var out = [];
  primaryDraws(cat).forEach(function (draw) {
    var op = draw[0], selector = draw[1], obj = draw[2];
    if (!(obj in jointBones)) { out.push(draw); return; }
    var bone;
    if (op === 1) bone = drawBone(rig, selector);
    else {
      var at = rig.pos(0x64c8b0 + 16 * selector);
      var ops = paletteOperations(rig.data.subarray(at, at + 16), 1);
      bone = ops[0][0];
      var pointer = munpack(model, 40 + 4 * obj, "I")[0];
      var weights = munpack(model, pointer + 4, "I")[0];
      if (weights || ops[0][1].length) err("Shared CAT object uses a distinct primary palette");
    }
    if (bone !== jointBones[obj]) err("Shared CAT object uses a distinct primary bone");
  });
  return out;
}
function usesSplitWrists(joints) { return ("4,28" in joints) || ("10,29" in joints); }

/* ================= fighting titles: viewer_session.py FightingPose ================= */
var DOA2U_OUTFITS = {"ayane":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19],"bass":[0,1,2,3,4,5,6,7],"bayman":[0,1,2,3,5,6],"ein":[0,1,2,3,4,5,6],"genfu":[0,1,2,3,4,5,6,7],"hika":[0,1,2,3,4,5,6,7,8,10,11,12,13],"hitomi":[0,1,2,3,4,5,6,7,8,9,10,11,14,15],"janlee":[0,1,2,3,4,5,6,7],"kasumi":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80],"leifan":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46],"leon":[0,1,2,3,4,5,6],"ryu":[0,1,2,3,4,5,6,7,8],"tina":[0,1,2,3,4,5,6,7,8,9,10,12,13,14,15,16],"zack":[0,1,2,3,4,5,6,7]};
var KASUMI_BODY_COSTUMES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16];
var DOA3_DEFAULT_OUTFITS = { hitomi: 5 };
function fighterInfo(fighter, ultimate) {
  var base = {
    kasumi: [5, "kas"], ayane: [13, "aya"], ryu: [4, "ryu"], zack: [0, "zac"], janlee: [2, "jan"],
    genfu: [6, "gen"], bass: [9, "bas"], leifan: [12, "lei"], tina: [1, "tin"],
    ein: [3, ultimate ? "ein" : "kte"], leon: [8, ultimate ? "leo" : "bay"],
    hika: [7, ultimate ? "hel" : "hik"], bayman: [24, ultimate ? "bay" : "sam"],
    hitomi: [ultimate ? 21 : 14, "kor"]
  };
  if (!ultimate) { base.hayate = [11, "nin"]; base.brad = [19, "sui"]; base.christie = [20, "gok"]; }
  return base[fighter] || null;
}
function outfitLabel(i) { return i === 0 ? "初期衣装" : "衣装" + (i < 10 ? "0" + i : String(i)); }
/* viewer_session.disc2_hairstyles / disc3_hairstyles: group the
   wardrobe rows so each row counts as ONE costume, with the row's
   entries exposed as that costume's hair styles. A (costume, hair)
   selection resolves to the style's model id, which is the outfit id
   the rest of the pipeline already loads. Groups are
   [base, [[modelId, hairLabel], ...]]: for DOA2U the base is the
   row's first model id, for DOA3 the row number — in both cases
   outfitLabel(base) names the costume, as in the original app. */
function disc2Hairstyles(fighter, variants, available) {
  if (fighter !== "kasumi" && fighter !== "leifan") return [];
  var rows = {}, order = [];
  variants.forEach(function (v) {
    if (!(v.row in rows)) { rows[v.row] = []; order.push(v.row); }
    rows[v.row].push(v.costume);
  });
  var result = [];
  order.forEach(function (row) {
    var models = rows[row], styles = [], seen = {};
    models.forEach(function (model) {
      if ((model in seen) || !(model in available)) return;
      seen[model] = true;
      var label;
      if (fighter === "kasumi") {
        label = ["髪を下ろす", "ポニーテール", "低いひとつ結び", "三つ編み"][Math.floor(model / 20)] || "髪を下ろす";
        if (model === 18) label = "三つ編み";
        else if (model === 38) label = "低いひとつ結び";
        /* Model 80 is the synthetic hks00 body (see fightingWardrobe):
           its hair is a ponytail, which the /20 banding cannot say. */
        else if (model === 80) label = "ポニーテール";
      } else if ([5, 6, 10].indexOf(model) >= 0) label = "お団子・髪飾り";
      else if ([3, 44, 45, 46].indexOf(model) >= 0) label = "お団子";
      else if ([23, 25, 26, 30].indexOf(model) >= 0 || model < 20) label = "左右の編み込み";
      else label = "髪を下ろす";
      styles.push([model, label]);
    });
    if (styles.length) result.push([models[0], styles]);
  });
  return result;
}
function disc3Hairstyles(fighter, variants, available) {
  /* Only Kasumi's Japan 3.1 columns select hair. Other rows include
     different garments and colors. */
  if (fighter !== "kasumi") return [];
  var labels = ["ポニーテール", "三つ編み", "髪を下ろす"];
  var rows = {}, order = [];
  variants.forEach(function (v) {
    var model = v.costume;
    if (!(model in available)) return;
    if (!(v.row in rows)) { rows[v.row] = []; order.push(v.row); }
    rows[v.row].push([model, labels[v.column]]);
  });
  return order.map(function (row) { return [row, rows[row]]; });
}
function afsMember(disc, archiveData, idx, name, limit) {
  var base = archiveData[0], entries = archiveData[1];
  if (!(0 <= idx && idx < entries.length) || entries[idx].name.toLowerCase() !== name || !entries[idx].size)
    err("ISOに必要な資産がありません (" + name + ")");
  var item = entries[idx];
  return disc.read(base + item.offset, limit === undefined ? item.size : Math.min(limit, item.size));
}
/* ================= fighting titles: doa2u_chest.py / doa3_chest.py / doa2u_eyelids.py =================
   Secondary chest and eyelid shapes, baked into a copy of the model
   bytes each frame before posedParts reads the meshes — the same
   arrangement as viewer_session.preview() in the original. Chest model
   stem tables are from viewer_session.py (DOA2U_CHEST_MODELS /
   DOA3_CHEST_MODELS). */
function stemRangeList(prefix, nums) {
  return nums.map(function (n) { return prefix + (n < 10 ? "0" : "") + n; });
}
function intRange(a, b) { var o = []; for (var i = a; i <= b; i++) o.push(i); return o; }
var DOA2U_CHEST_MODELS = [].concat(
  stemRangeList("aya", intRange(0, 19)),
  stemRangeList("hel", intRange(0, 8).concat([10, 11, 12, 13])),
  stemRangeList("kas", intRange(0, 31).concat(intRange(33, 57), intRange(59, 77), [79])),
  stemRangeList("kor", intRange(0, 11).concat([14, 15])),
  stemRangeList("lei", intRange(0, 39).concat([43, 45, 46, 50, 65, 66, 70])),
  stemRangeList("tin", intRange(0, 10).concat([12, 13, 14, 15, 16])));
/* kas06/07/08 (かすみ衣装2の髪型バリアント) added 2026-12-06: verified
   against the original's doa3_chest.py Disc3Chest on the real ISO —
   of all 88 DOA3 models exactly 46 construct successfully, matching
   the original's list, and these three were the only ones missing
   here (43 -> 46). kas10 / kor07 added 2026-12-12 with the costumes
   themselves: both are menu-external models the original's list
   never covered, and Disc3Chest constructs on their own authored
   records on the real ISO, so the count goes 46 -> 48 of 90. */
var DOA3_CHEST_MODELS = [].concat(
  stemRangeList("aya", intRange(0, 4)),
  stemRangeList("gok", intRange(0, 4)),
  stemRangeList("hik", intRange(0, 3)),
  stemRangeList("kas", intRange(0, 8).concat([10], intRange(11, 16))),
  ["kor02", "kor04", "kor05", "kor07", "kor09", "kor10", "kor11"],
  stemRangeList("lei", intRange(0, 6)),
  stemRangeList("tin", intRange(0, 3)));

function disc2ChestWeights(coefficients, torsos) {
  var stiffness = coefficients[0], damping = coefficients[1], inertia = coefficients[2], gravity = coefficients[3];
  var anchor = [0, f32(0.2), f32(0.3)];
  var halfGravity = f32(gravity * 0.5);
  var displacement = 0, velocity = 0, position = 0, previousPoint = null;
  var out = [];
  torsos.forEach(function (matrix, tick) {
    var point = [0, 1, 2].map(function (i) { return transformedAxis(anchor, [matrix[i], matrix[i + 4], matrix[i + 8]], matrix[12 + i]); });
    var tilt = f32(matrix[13] - f32(matrix[13] + matrix[5]));
    var rest = f32(f32(halfGravity * tilt) + halfGravity);
    if (tick <= 2) {
      position = rest;
    } else {
      var y = [matrix[4], matrix[5], matrix[6]];
      var offset = f32(f32(f32(-matrix[13] * y[1]) + f32(-matrix[12] * y[0])) + f32(-matrix[14] * y[2]));
      var current = f32(anchor[1] - transformedAxis(previousPoint, y, offset));
      var acceleration = f32(current - displacement);
      displacement = current;
      var restoring = f32(stiffness * f32(position - rest));
      velocity = f32(f32(f32(damping * velocity) - restoring) - f32(inertia * acceleration));
      position = f32(position + velocity);
      if (Math.abs(position) > 1) {
        position = position > 0 ? 1 : -1;
        if (position * velocity > 0) velocity = 0;
      }
    }
    previousPoint = point;
    out.push(position);
  });
  return out;
}
function Disc2Chest(model, cat, rig, offsets) {
  this.coefficients = munpack(rig.data, rig.pos(0x64c894), "4f");
  this.offsets = offsets;
  var base = u32(DV(cat), 12), end = u32(DV(cat), 16);
  var apv = cat.subarray(base, end), ad = DV(apv);
  if (!(apv[0] === 0x61 && apv[1] === 0x70 && apv[2] === 0x76 && apv[3] === 0)) err("Unexpected Disc 2 chest APV directory");
  var dirCount = u32(ad, 4);
  if (!(5 <= dirCount && dirCount <= 7)) err("Unexpected Disc 2 chest APV directory");
  var record = u32(ad, 8 + 4 * 4);
  var hdr = munpack(apv, record, "7I");
  var count = hdr[0], vertices = hdr[2], normals = hdr[3], table = hdr[4], destinations = hdr[5];
  this.obj = hdr[1];
  for (var di = 5; di < dirCount; di++) if (u32(ad, 8 + 4 * di)) err("Unexpected secondary chest set");
  if (count !== 3 || this.obj > 255 || vertices === 0 || normals !== 0) err("Unsupported Disc 2 chest shape");
  var md = DV(model), objPtr = u32(md, 40 + 4 * this.obj);
  var total = u32(md, objPtr + 32);
  this.start = u32(md, objPtr + 36);
  if (!(u32(md, objPtr + 4) === 0 && u32(md, objPtr + 8) === 4)) err("Unsupported Disc 2 chest stream");
  var formWords = munpack(apv, table, "6I");
  var forms = [formWords[0], formWords[2], formWords[4]];
  this.shapes = {};
  for (var i = 0; i < vertices; i++) {
    var offset = u32(ad, destinations + 4 * i);
    var vertex = Math.floor(offset / 32);
    if (offset % 32 || vertex >= total || (vertex in this.shapes)) err("Invalid APV position offset");
    this.shapes[vertex] = forms.map(function (form) { return munpack(apv, form + 12 * i, "3f"); });
  }
  this.clip = null; this.history = null;
}
Disc2Chest.position = function (forms, weight) {
  var amount = Math.abs(weight), remaining = f32(1 - amount), side = weight >= 0 ? 1 : 2;
  return forms[0].map(function (a, k) { var b = forms[side][k]; return f32(f32(b * amount) + f32(a * remaining)); });
};
Disc2Chest.prototype.weight = function (clip, tick) {
  if (!(0 <= tick && tick < clip.count)) err("Frame outside motion");
  if (this.clip !== clip) {
    this.clip = clip;
    var torsos = [], offsets = this.offsets;
    for (var i = 0; i < clip.count; i++) torsos.push(fightTorso(clip.sample(i), offsets)[1]);
    this.history = disc2ChestWeights(this.coefficients, torsos);
  }
  return this.history[tick];
};
Disc2Chest.prototype.bake = function (model, weight) {
  var out = new Uint8Array(model), od = DV(out), self = this;
  Object.keys(this.shapes).forEach(function (key) {
    var vertex = Number(key), p = Disc2Chest.position(self.shapes[vertex], weight), o = self.start + 32 * vertex;
    for (var k = 0; k < 3; k++) od.setFloat32(o + 4 * k, p[k], true);
  });
  return out;
};

/* hks00 chest (added 2026-12-12, user's instruction): DOA2U
   かすみ衣装80 (hks00) carries no chest record of its own — its
   APV directory has 4 entries, so Disc2Chest cannot construct —
   and its chest shapes are transferred from the DOAX body vks00,
   the same body (hks00's CAT joint section and companion draws are
   vks00's, and its vertices are 96.4% position-identical). The
   transfer is measured, not authored: vks00's own body chest
   bindings (chestBindings with body=true: objs 1 / 6 / 24, 500
   vertices) are mapped onto hks00 vertices by exact (position,
   normal, uv) equality within the same object — 495 of 500 map
   (obj 1: 427/432, obj 6: 34/34, obj 24: 34/34; position alone
   leaves 10 duplicated positions per shoulder object ambiguous
   and picks the wrong twin for 5 vertices on each side, so the
   full triple keys the map). The 5 unmapped obj-1 vertices (vks
   409 / 412 / 415 / 420 / 424, top centre of the chest) are among
   the 56 obj-1 vertices hks00 does not carry; no shape is invented
   for them. DOA2U kas00's own chest shapes do NOT transfer: its
   625 shape vertices sit on the clothed torso object 11 and share
   zero exact positions with any hks00 vertex (nearest median
   1.9 cm, max 6.4 cm) — a clothed surface is not this skin. The
   table below is the measured mapping: per object, base64 of a
   Uint16 list of hks00 vertex indices and base64 of the Float32
   authored forms (neutral / positive / negative, 9 floats per
   vertex) in vks00's own values. The spring is DOA2U's own: the
   XBE coefficients Disc2Chest reads (0x64c894) and
   disc2ChestWeights, over the session's own torso frames.
   Construction re-verifies every mapped vertex's authored
   position against its neutral form and fails (the costume keeps
   chest = null) on any mismatch, so the table can never deform a
   different model. Gated on the hks00 stem in
   attachFightingSecondary; no other costume's chest changes. */
var HKS00_CHEST_TABLE = {
  1: ["AQACAAQABQAGAAcACAAJAAoACwAMAA0ADgAPABAAEQASABMAFAAVABYAFwAYABkAGgAbABwAHQAeAB8AIAAhACIAIwAkACUAJgAqAC8AMAAxADIAMwA0ADYAOAA5ADsAPAA9AD4APwBAAEEAQgBDAEQARQBGAEcASABJAEoASwBMAE0ATgBQAFIAUwBYAFkAWgBcAF0AXgBfAGAAYQBiAGMAZABlAGYAZwBoAGkAagBrAGwAbQBvAHAAcQByAHMAdAB1AHcAeAB5AHoAewB8AH0AfgB/AIAAgQCCAIMAhACFAIYAhwCIAIkAigCLAIwAjQCOAI8AkACRAJIAkwCUAJUAlgCXAJgAmQCaAJsAnACdAJ4AnwCgAKEAogCjAKQApQCmAKcAqACpAKoAqwCsAK0ArgCvALAAsQCyALMAtAC2ALgAugC+AMEAwgDDAMQAxQDGAMcAyADJAMoAywDMAM0AzgDPANAA0QDSANMA1ADVANYA1wDYANkA2gDbANwA3QDeAN8A4ADhAOIA4wDkAOUA5gDnAOgA6QDqAOsA7ADtAO4A7wDwAPEA8gDzAPQA9QD2APcA+AD5APoA+wD8AP0A/gD/AAABAQECAQMBBAEFAQYBBwEIAQkBCgELAQwBDQEOAQ8BEAERARIBEwEUARUBFgEXARgBGQEaARsBHAEdAR4BHwEgASEBIgEjASQBJQEmAScBKAEpASoBKwEsAS0BLgEvATABMQEyATMBNAE1ATYBNwE4ATkBOgE7ATwBPQE+AT8BQAFBAUIBQwFEAUUBRgFHAUgBSQFKAUsBTAFNAU4BTwFQAVEBUgFTAVQBVQFWAVcBWAFZAVoBWwFcAV0BXgFfAWABYQFiAWMBZAFlAWYBZwFoAWkBagFrAWwBbQFuAW8BcAFxAXIBcwF0AZEBdQF2AXcBeAGQAXkBegGSAXsBfAF9AX4BfwGAAYEBggGDAYQBhQGGAYcBiAGJAYoBiwGMAY0BjgGPAZMBlAGVAZYBlwGYAZkBmgGbAZwBnQGeAZ8BoAGhAaIBowGkAaUBpgGnAagBqQGqAasBrAGtAa4BrwGwAbEBsgGzAbQBtQG2AbcBuAG5AboBuwG8Ab0BvgG/AcABwQHCAcMBxAHFAcYBxwE=",
    "D71OPHTzYz1D1NQ9D71OPKhbPz3JxtQ9D71OPGSrnT2PtuY9OrrSO/QTZz3KvdM9OrrSO/j/QT2c49M9OrrSOzz1nj1yT+U9YEK+PEwbUz1XzdM9X0K+PJDnMT2wrtI9X0K+POw5lT17jOc9lwikPRhjKT03JZw9lwikPVzlFT2J75k9lwikPdhdaD3RGbU9Hwi8PTzDNT09Qnw9Hwi8Peg7JD0aDX09Hwi8PfjWZT0ck5U9Y+S6PTx/Rj3HoYM9ZOS6PTBfMT0CTIQ9ZOS6PTDmeD1cZpk9SU6jPQzBMT0pKp09SU6jPRSuHD28UZs9SU6jPSgKcT2OPbU9L1fKPSLdgz0SeTA9L1fKPQBPeD276zM9L1fKPVCljj2C+z89iyLIPTLthD3l2D89iyLIPQhTdj0jPkQ9iyLIPYBokj22/FI9khfNPWI1qj293gc9khfNPbg7pz0Y7gk9khfNPciwrT3Jbgo9wqLNPZrkqT1CDRw9wqLNPaz8oz0UICA9wqLNPbjOsD2lLiE9mQikvRhjKT01JZw9mQikvVzlFT2H75k9mQikvdBdaD3PGbU9jCSLvbirJj2tgLM9jCSLvRihED0ul689jCSLvZj9cD0Q4Mw9S06jvQzBMT0nKp09S06jvRSuHD26UZs9S06jvSgKcT2MPbU9ZOS6vTx/Rj3EoYM9ZeS6vTBfMT3/S4Q9ZeS6vTDmeD1ZZpk9jCLIvTLthD3h2D89jCLIvQhTdj0ePkQ9jCLIvYBokj2x/FI9L1fKvSLdgz0PeTA9L1fKvQBPeD236zM9L1fKvVCljj1++z89Hwi8vTzDNT06Qnw9Hwi8vew7JD0YDX09Hwi8vfjWZT0bk5U9wqLNvZrkqT0/DRw9wqLNvaz8oz0RICA9wqLNvbjOsD2iLiE9khfNvWI1qj253gc9kRfNvbg7pz0T7gk9kRfNvcSwrT3Ebgo9Z4TXPdqd4T3nqQ49ZoTXPSin3T3k0RI9ZoTXPSDp5T0AUg09X5fhPTqj3T3oFjo9YJfhPVBW0z1Z+kQ9YJfhPejm6D0UOjc9/wrZPUKoqz0Uq0Y9/wrZPRCPnz0/MU89/wrZPezKuT11rlA9H+rePQqarD0vG109H+rePdQ9nT3kDGg9H+rePUiHvj1Se2k9D+a3PfR8Uz3DJoo9D+a3PVg+Oz1+/Yo9D+a3PYxjhD17mp49LwLFPTr9hT2/OE89LwLFPWA/dD3KmFQ9LwLFPTwqlj3c4WU9n6vNPUrlhT1fKGA9n6vNPYi2bz2eg2Y9n6vNPWgOmT0JCHs96XzKPSqUqT3JOzA96XzKPQi+oD0QTjY96XzKPYztsz1m+Tc9D+a3vfR8Uz3BJoo9D+a3vVg+Oz18/Yo9D+a3vYxjhD15mp49A6PSvTrfhj1IGXE9A6PSveAebj2/Gng9A6PSvQimnD1zF4c9o6vNvUrlhT1fKGA9pKvNvYi2bz2eg2Y9pKvNvWgOmT0KCHs9/QrZvUKoqz0grEY9/QrZveiOnz1mMk89/QrZvRjLuT2hr1A9U5fhvTqj3T3oFjo9U5fhvVBW0z1Z+kQ9U5fhvejm6D0UOjc9bYTXvdqd4T3nqQ49bYTXvSin3T3k0RI9bYTXvSDp5T0AUg09E+revQqarD0vG109E+revdQ9nT3jDGg9E+revUSHvj1Re2k96nzKvSqUqT3FOzA96nzKvQi+oD0LTjY96nzKvYztsz1h+Tc9MALFvTr9hT26OE89MALFvWA/dD3EmFQ9MALFvTwqlj3W4WU9r1DHPRyYXT3Sfik9r1DHPRAnUz3pbSs9r1DHPUAVcT3nDzs92WKlPQwfOj2USaE92WKlPYwJIz3ynp892WKlPQg5ez3af7g9G9jKPfS/XT2Uo6A9G9jKPaCWQD2U86A9G9jKPWTbjj3ZC7Q9W3SyPRzHPT2UiLA9W3SyPUz3Iz3bI649W3SyPUgbgz0QcMc9WHSyvRzHPT2UiLA9WHSyvUz3Iz3bI649WHSyvUgbgz0QcMc9HNjKvfS/XT2Uo6A9HNjKvZiWQD2U86A9HNjKvWTbjj3ZC7Q922KlvQwfOj2SSaE922KlvYwJIz3wnp8922KlvQA5ez3Yf7g9O0gOsgwRaz1vVdE9ryT5sZB+RT03vdE9ryT5sfhgoD2DhuI99fYcvSRaMz0Y+NA99PYcvcSQGD1U1s099PYcvQwdhT2xP+g97zVavfwPKT3K1MM97jVavZhNET28DsA97jVavYBzej3CjNw9sJ2vvYLH0D1L0f49sJ2vvRAqtT1cpgM+sJ2vveqsAT4kAPs9bDjFvYqF3D1iRek9bDjFvSB5wj0lLfI9bDjFvd4NBT5JaeM9vJDHvWZ3zz178+w9vJDHvfgstT29YvU9vJDHvbQr/j0S2uk9GL+wvW5GzD0CW/89GL+wvfyhsD1mwAM+GL+wvZwS/z0sgvw9SM+0vcqBoj2XGQA+SM+0vcTqhj3noAI+SM+0vQR/1j1POQM+kKGqvY4BoD1UZgI+j6GqvTgVhD1a1AQ+j6GqvTAP1T2yvQU+YB2nvdpWuT0NpgM+YB2nvWwpnT3vAgc+YB2nvaBT7j0NMgQ+MHGrvVpzuz3ShQI+MHGrvRBvnz179wU+MHGrvUjl7z3M3QI+lPnHvaLzwT1jBfE9k/nHvbxlpz3ucfg9k/nHvbje8T3exfA9WFuxvdrjxj1HLAA+WFuxvXQwqz3cCwQ+WFuxvZwI+j10pv49Nx++PTSLYz1/K9k9Nx++PbiKPj1yFdk9Nx++PQhrnj1t/uo9Hzy6PdxyTD3Ka8U9Hzy6Paj4LT015sM9Hzy6PdTWjj2FPdo969PRPZycaz0DfLc969PRPRD2SD0q+bc969PRPfgAmz0hPck9g7vTPbxSfj2XHs09g7vTPXCSVT28wc49g7vTPfjaqD29T9w92ArBvf5V6D3NHeY92ArBvRyCzj09uu492ArBvZJ5Cj4awd09iH6tvd580z1dIf89iH6tvZzXtz3r5wM+iH6tvfgHAz73tvo9R8+0PcqBoj1TGQA+R8+0PdDqhj2joAI+R8+0PeR+1j0NOQM+k6GqPY4BoD1UZgI+kqGqPTgVhD1a1AQ+kqGqPSwP1T2yvQU+n2+rPYr/jD2ff/49n2+rPYjjZD0V4gA+n2+rPXgiwT2cvQQ+g7C6Pe6ckD2jx/Y9hLC6PTitaz3Vhfo9hLC6PUz6wj1+lAA+iiSLPbirJj2vgLM9iiSLPRihED0xl689iiSLPZj9cD0S4Mw9093mvZoErz14DoU9093mvZB/nD0iYIs9093mvTDzxj2fR4s9/cjbvZpPij2aQJE9/MjbvcA3cD0DtpQ9/MjbvYj1pT1a654982/ovVoy/T2K4Wo982/ovbQn7D1muXs982/ovfo2Bz4xvl09nbzkvZr59j06kJU9nbzkvWBf4z2QCp49nbzkveRYCD4JYI09E4bdveeCBT4Bw5I9E4bdvUjN9z3Jv5o9E4bdvTybET7NS4c9bwzhPXpKlT2dnME9bwzhPaC6fD2r3MU9bwzhPaDwuz1gQMw9p5LhPYrIjj1TW6o9p5LhPWjtcz31Fq49p5LhPUxdsD0k37Y9B+boPYbUsT39LaE9COboPTQ5nT3+oKc9COboPZhl0D18SqY9n+zmPep2tD0r9rc9n+zmPYwqnj0Hi749n+zmPZBB2D3LB7w9u9/oPRrZ1z2nzZg9u9/oPajCwz01DKI9u9/oPZSO8z2iD5Y9A1vlPWo51T101LE9BFvlPTRKvz202bo9BFvlPVjj9j2l5a49r7zkPZr59j06kJU9r7zkPWBf4z2PCp49r7zkPeRYCD4JYI09by7ePZLj8D0Cfq09cC7ePZxm2z39DLY9cC7ePYJpCD67yKQ9I4bdPeeCBT4Bw5I9I4bdPUjN9z3Jv5o9I4bdPTybET7NS4c906HTPVWXDT7Xo5A906HTPTQiBD58O5g906HTPdoQGT5AooI9oxzMPfdFCT4F26g9oxzMPUib/T1ulbA9oxzMPeotGD7ghJk922zsPfeqAT50XTg922zsPZCJ+T1v6kE922zsPWKKBj4z2S89D3DoPVoy/T2K4Wo9D3DoPbQn7D1muXs9D3DoPfo2Bz4wvl09Zz7nPfKH2j24cnY9Zz7nPQypyD3Ce4Q9Zz7nPSwe7z0AB3I9793mPZoErz14DoU98N3mPZB/nD0iYIs98N3mPTTzxj2gR4s9h36tPd580z1dIf89h36tPZzXtz3r5wM+h36tPfgHAz74tvo9116rPcYy1j1tcf892F6rPbCFuj1+KQQ+2F6rPUxjBD6qbfo9XwmkPSouyz18bgQ+XwmkPZDWrj2mcwg+XwmkPSAKAD5HAwM+r1DHvRyYXT3Nfik9rlDHvRAnUz3jbSs9rlDHvTgVcT3fDzs9my3gPfrvtz2az809my3gPZwDoD0Nl9Q9my3gPdRp4D2TmNA945nXPaaquz33Hd8945nXPRR0oj0CIOY945nXPUzU5z33q+A9X4rSPerSqD33meU9X4rSPeQujz3SMus9X4rSPRzb1j23HOs9F8DbPY7rnT0Xn9Y9F8DbPbhqhT3tc9s9F8DbPSzyyD1O3949A6PSPTrfhj1IGXE9A6PSPeAebj2/Gng9A6PSPQimnD1zF4c9A8nbPZpPij2aQJE9A8nbPcA3cD0EtpQ9A8nbPYj1pT1a6549+y/XPeKT0T3ikNg9+y/XPeTJuD0/NuE9+y/XPVTI+z0hf9U9t5DHPWZ3zz178+w9t5DHPfwstT2+YvU9t5DHPbgr/j0T2uk9k/nHPaLzwT1jBfE9k/nHPbxlpz3ucfg9k/nHPbje8T3exfA919mwPRo6wj3vyAA+19mwPdRypj3zewQ+19mwPQTA9T1cbgA+V1uxPdrjxj1HLAA+V1uxPXQwqz3cCwQ+V1uxPZwI+j1zpv49L3GrPVpzuz3ShQI+L3GrPRBvnz179wU+L3GrPUjl7z3M3QI+d6uuPdqPvT3FowE+d6uuPYCroT0JKgU+d6uuPRiS8T06xgE+F7+wPW5GzD0CW/89F7+wPfyhsD1mwAM+F7+wPZwS/z0sgvw92NmwvRo6wj3vyAA+2NmwvdRypj3zewQ+2NmwvQTA9T1cbgA+eKuuvdqPvT3FowE+eKuuvYCroT0JKgU+eKuuvRSS8T06xgE+YAmkvSouyz18bgQ+YAmkvZDWrj2mcwg+YAmkvSAKAD5HAwM+nZLhvYrIjj1TW6o9npLhvWjtcz31Fq49npLhvUxdsD0k37Y97dPRvZycaz0DfLc97dPRvRD2SD0q+bc97dPRvfgAmz0hPck9LF7FvRqBtT3SF/U9LF7Fveyumj3elfs9LF7FvYSc5j2Ndvc9WHi+vcoEqT1/8Po9WHi+vcTMjT0LPwA+WHi+veiz2z2l5P89cPnIvcK0mT0PIe49cPnIvQj0fj3PlfI9cPnIvaj2yT3Xu/Y9gLC6ve6ckD2jx/Y9gLC6vTitaz3Uhfo9gLC6vUz6wj19lAA+AGqqvTRldT2vq/M9AGqqvSieST1oqfQ9AGqqvXzprD1IdAE+oG+rvYr/jD2ff/49oW+rvYjjZD0V4gA+oW+rvXwiwT2cvQQ++LC+vTT0fz2F0Oo9+LC+vYgSUz1+few9+LC+vZwhsD0mHfk945nXvaaquz33Hd8945nXvRR0oj0CIOY945nXvUzU5z33q+A9/S/XveKT0T3ikNg9/S/XveTJuD0+NuE9/S/XvVTI+z0gf9U97VrlvWo51T101LE97lrlvTRKvz202bo97lrlvVjj9j2l5a49nd/ovRrZ1z0tzpg9nd/ovaDCwz26DKI9nd/ovbSO8z0jEJY97eXovYbUsT39LaE97eXovTQ5nT3+oKc97eXovZhl0D18SqY9g+zmvep2tD0r9rc9g+zmvYwqnj0Hi749g+zmvZBB2D3LB7w9jS3gvfrvtz2az809jS3gvZwDoD0Ol9Q9jS3gvdRp4D2UmNA9YwzhvXpKlT2dnME9YwzhvaC6fD2r3MU9YwzhvaDwuz1gQMw9E8DbvY7rnT0Xn9Y9E8DbvbxqhT3tc9s9E8DbvSzyyD1P39492wrBPf5V6D3NHeY92wrBPRyCzj09uu492wrBPZJ5Cj4awd09r126PQKS8j2ad+Q9r126PXTb2D0b0uw9r126PfZJDz5J6dk9sF26vQKS8j2ad+Q9sF26vXTb2D0b0uw9sF26vfZJDz5J6dk9HOPDvUH3AD4z1809HOPDvRD86T3l3tU9HOPDvdpQFD4YesA9TGjLvYK29T0CHdA9TGjLvUSS3T13ctg9TGjLvfyZDj6JXMU9TT7nvfKH2j24cnY9TT7nvQypyD3Ce4Q9TT7nvSwe7z0AB3I933i+PcoEqT1/8Po933i+PcDMjT0KPwA+33i+Peiz2z2l5P89vWzsvfeqAT50XTg9vWzsvZSJ+T1v6kE9vWzsvWKKBj402S89vavXvSnkAT4sg6o9vavXvaCg7j0Lm7I9vavXvX45ET4zEJ49Yy7evZLj8D0Cfq09Yy7evZxm2z39DLY9Yy7evYJpCD67yKQ9Ux3ZvfqT6z2IhcI9Ux3Zvah11D0PJ8s9Ux3ZvUwsCD4FT7o9s67RvdqF/T3/D789sq7RvbS55j30P8c9sq7RvU6NED5CBLM9LS3fvTo00z3v78c9LS3fveSjuz2cv9A9LS3fvai9+T3G6cQ9ZzjFPYqF3D1iRek9ZzjFPSB5wj0lLfI9ZzjFPd4NBT5JaeM9r52vPYLH0D1L0f49r52vPRAqtT1cpgM+r52vPeqsAT4kAPs9J17FPRqBtT3SF/U9J17FPeyumj3elfs9J17FPYSc5j2Ndvc97z/SPTKb5T2fCtQ97z/SPbwlzT0dxtw97z/SPbIrBz7Ktcw98z/SvTKb5T2fCtQ98z/SvbwlzT0dxtw98z/SvbIrBz7Ktcw9Y4rSverSqD33meU9YorSveQujz3RMus9YorSvRjb1j22HOs9zxbQPaaLiz0zoOA9zxbQPXjaZj2iyeM9zxbQPZAyuT1Rpew9b/nIPcK0mT0QIe49bvnIPQj0fj3QlfI9bvnIPaj2yT3Xu/Y9+7C+PTT0fz2F0Oo9+7C+PYgSUz1+few9+7C+PZwhsD0mHfk9R2jLPYK29T0CHdA9R2jLPUSS3T13ctg9R2jLPfyZDj6JXMU9/2mqPTRldT2vq/M9/2mqPSieST1oqfQ9/2mqPXzprD1IdAE+YyinPcQDWT0d+eM9YyinPdDwND3GM+M9YyinPVSjmz2Wr/Y9yyagPdS6QD1nZ9E9yyagPcRSIz35Hs89yyagPWi8iz2lNuc971+ZPZxWMj0nx70971+ZPThfGT31mbo971+ZPUhugD1SodU9yROPPYyPMj3lkLQ9yROPPbxVGj3DabE9yROPPeAOfT2cncw9Xx2nPdpWuT0NpgM+Xx2nPXApnT3vAgc+Xx2nPaBT7j0NMgQ+6zVaPfwPKT3L1MM96jVaPZhNET29DsA96jVaPYBzej3DjNw9yxOPvYyPMj3kkLQ9yxOPvbhVGj3CabE9yxOPveAOfT2ancw98F+ZvZxWMj0nx7098F+ZvTRfGT31mbo98F+ZvUhugD1RodU9IDy6vdxyTD1RbMU9IDy6vZj4LT285sM9IDy6vfTWjj0IPto9YEK+vEwbUz1XzdM9X0K+vJDnMT2wrtI9X0K+vOw5lT17jOc9G71OvHTzYz1D1NQ9Hb1OvLBbPz3KxtQ9Hb1OvGirnT2QtuY9WrrSu/QTZz3KvdM9XrrSu/j/QT2c49M9XrrSuzz1nj1yT+U98fYcPSRaMz0a+NA98fYcPciQGD1X1s098fYcPQwdhT20P+g9oPPFvKMJID4HCpw9n/PFvIIRFj7v6KM9n/PFvHb8Kz6M/IU9dTPdvJHHJj67HYM9dTPdvFRVHj6aXIo9dTPdvGjfLT4pfmA9NzkxvU0QLD7/anY9NzkxvWA+JD5OE4I9NzkxvVggMT5sy1E9IC/rvN8ZHT5Psao9IS/rvMRbEj6Gv7I9IS/rvOyYKz6m8pI9gD88vf88Jj7lm409gD88veIiHT5cLpU9gD88vfY/Lz4gG3E9MDdYvWHWGT5ttLs9MDdYvcRnDj4TqsM9MDdYve6bKj4x7KM9MLxLvYf8Hj4fEKg9MbxLvapbFD4mJrA9MbxLvXz7LD5cDZA90NGKvWMxHz7RW5w90NGKvXQ1FT57N6Q90NGKvdg+Kz5Ai4Y9oA+WvUM8DT7dn9M9oA+WvX4LAT72Ats9oA+WvcrrID4txMA9WI+bvRVcAT7/Tuk9WI+bvayb6D22O/E9WI+bvYKyFz6kHNs90OKMvYnXAD4/t+890OKMveQR5z2ppfc90OKMvSDkFz43l+E94A9/vWeDDD7Hh9094A9/vaTW/z3j6+Q94A9/vRZMIT69v8o9L7xLPYf8Hj4fEKg9MLxLPahbFD4mJrA9MLxLPXr7LD5cDZA9GKIKPZnzGT7tMbk9F6IKPbKdDj4jK8E9F6IKPVRyKj5pbKE9oKUkPa/OFT6Ifck9oKUkPR7oCT6bMNE9oKUkPTQuKD6TIrM9LzdYPWHWGT5vtLs9LzdYPcRnDj4VqsM9LzdYPeybKj4z7KM9RzVsPZfDEz4DGM09RzVsPZTBBz7oq9Q9RzVsPWKUJj4ii7c9q1qSPemtEz7/asI9q1qSPWgaCD6eBso9q1qSPQZVJT5fKa09MySOPR18GT7iCLA9MySOPWCIDj6z/rc9MySOPXrwKD7p2pg9fz88Pf88Jj7lm409fj88PeAiHT5cLpU9fj88PfQ/Lz4gG3E9kPPFPKMJID4HCpw9kPPFPIIRFj7v6KM9kPPFPHb8Kz6M/IU9IC/rPN8ZHT5Psao9IS/rPMRbEj6Gv7I9IS/rPOyYKz6m8pI9H92oPWPmED5Il709H92oPRaTBT7JEMU9H92oPdYXIj7rqak9oz6pPW8rFj6HMak9oz6pPWKcCz4V77A9oz6pPaavJD6ZipQ9QDVsvZfDEz4DGM09QDVsvZbBBz7oq9Q9QDVsvWKUJj4ii7c9UMFavaPKCD4a5ec9UMFavfSP9z1Pce89UMFavcTLHj4NfdY9QLJAvU8OED5/h9k9QLJAvY6bAz6P3eA9QLJAvWBRJD5ITMU935/Mu3pAhz0HuNQ93p/Mu7CgYT2/Xdc93p/Mu7Bosj1h9uE9QDU0vApJhj1audc9QDU0vNipXz3WPdo9QDU0vBwfsj0vG+U9IDU0PApJhj1audc9ITU0PNipXz3WPdo9ITU0PBwfsj0vG+U9gMbbO+7knj33+to9gMbbO+wQhj053989gMbbOwzZyj3n6eI9mAKQOzpqnz139dI9mAKQO6wthz0k6dc9mAKQOwCbyT29+No9QB/lPPSyXT3XKuE9QB/lPFD6OD2FsuA9QB/lPLxPnT3Bb/M9UDiCPNKhhz1T5uY9UDiCPGi+Xz0Yjek9UDiCPGC/tj1pn/M9oNNXPD6fhj2XNtw9oNNXPOCXXz1Aw949oNNXPARusz3zaek90ArTPNQPWD1DINc90ArTPECLNT3BUNY90ArTPJhemD2DQOo92OyovW8bCz67zM492OyovXQ4/j2lT9Y92OyovVBRHj6S/Lw9QJSovbpT/z03fuU9QJSovTyF5T06hO09QJSovSqgFT7kINg9lCTIvemsBT6Ll7w9lCTIvXTL9D0GcMQ9lCTIvawHFz59lq09yJ25vTPvBj6o0cw9yJ25vZQF9j2FjNQ9yJ25vXgHGj7z37w90AW8vR3lCz5js7s9zwW8vbqsAD4xPMM9zwW8vaQAHT7gAKo9ohkiPZwhQD1b2889ohkiPcD7Ij2wic09ohkiPTgbiz3YxOU9E2d+vZRNfD3odgE+E2d+vTAgTT03KQI+E2d+veCcsz27hQg+MKGJvZqijj1JuwU+MKGJvTiQZT1xcwc+MKGJvcyPxT1O4wo+GPmcvbpSiz3rVwI+GPmcvShlYT043QM+GPmcvcTZwD1j8Qc+iB6YvfQrcz2fi/o9iB6YvSAIRz3sYfs9iB6YvdRTrT0R7gQ+oJxvvWLqlT2XKAg+oJxvvUBWcj0UMwo+oJxvvdS5zT0/dgw+EAGHvc4bpz09Zgg+EAGHvVhHij1AEws+EAGHvfyb3j0j0go+iDKUvdomoT1tvgY+iDKUvUCVhD08NAk+iDKUvdQS2D3z2gk+IwaLO6qWuj3PK9Y9IwaLOzAKoj2mH909IwaLOzTT5D0pLdg9rNcmvbIxmD1zsQY+rNcmvaBQdz2H0gg+rNcmvVRPzz2CyAo+gLJNvSJ7oT3ASwk+gLJNvbCIhD3gwgs+gLJNvUCC2T1PTww+HbRQvWoDiD041wQ+HbRQvcCOWz3MJQY+HbRQvey1vj22vQo+oM3xvF62wT1KcAQ+oM3xvChlpT3aGwg+oM3xvLTX9j2EDQQ+4Ngoveaswz0Jagc+4NgovbDppj0QJgs+4NgovZQO+j0KvgY+DD00vY4Dsz3ZGQk+DD00vTAMlj0FNww+DD00vZyI6j3aNAo+aNUGvepXrD2i8AY+aNUGvQi3jz020Ak+aNUGvbAU4z1S0wg+YDPrvGpz1T04VQE+YDPrvOCJuT3HvQU+YDPrvPBfBD6GvP09qMoiva4u1D3b+gQ+qMoivQC8tz3RVAk+qMoivTiNBD7MkAI+NwSnPbrV2D29KwA+NwSnPUQVvT2IowQ+NwSnPbzFBT7duvo9i12iPQ482j0sAAE+i12iPZBavj28cgU+i12iPfKiBj5HC/w9U6CWPT5D0D0PowQ+U6CWPUzgsz0s2Ag+U6CWPXKQAj6dqAI+g8GVPUZ+zD36MwU+g8GVPZAIsD0ERQk+g8GVPTrZAD5UnwM+iBmave59vT1avAU+iBmavZj+oD0OPwk+iBmavURK8z10xwU+eHCXvSp7wj3b5wU+eHCXveTxpT2nmQk+eHCXvaw7+D2LZgU+cAdjvaYP3j0hrwM+cAdjvUzDwT0SEwg+cAdjvdoWCT4gOQA+cKVlvc6f0T0ZJwY+caVlvYwCtT0FaAo+caVlvTSPAz5A/QM+8MEmvbpP5j25ZwE+8MEmvRRRyj37sQU+8MEmvSieDD6sMvo9IAZzvfqN9D3oSvw9HwZzvej/2D0KQwI+HwZzvVTbEj6ruvA9EORnvb5i6j0QHgE+EORnvahqzj0KWwU+EORnvQiLDj5Jv/g9tLAvvWpP+T1PV/o9tbAvvbDj3T1IOgE+tbAvveT2FD5zye09cCdDvWV5Az6HZvE9cCdDvVQw7D3oMPk9cCdDvdKkGj74FeI9sJ+evWaZ2T0AxwE+sJ+evSCbvT0dOwY+sJ+evfZ+Bj7Vsv09iF2ivQ482j0sAAE+iF2ivZBavj28cgU+iF2ivfKiBj5HC/w9oBqWvY6vyD0QoAU+oBqWvYgsrD3GjAk+oBqWvWwq/j0pcwQ+gMGVvUZ+zD36MwU+gMGVvYwIsD0ERQk+gMGVvTrZAD5TnwM++O+zvIKDiz3/w/Y9+O+zvDiqYz3l3fk9+O+zvIz/vT0nIQE+YDiCvNKhhz1T5uY9YDiCvGi+Xz0Yjek9YDiCvGC/tj1pn/M9wPAfvHIgoD1bzuU9v/AfvLB+hj1wwuo9v/AfvMBpzj28Ne09sAZ+vEaooj06XvY9sAZ+vEDLhz2fdvs9sAZ+vEB/1D0E0vw98IlZvHepFj4Kgqc98olZvCItDD5/Qa898olZvOznJD7b7ZI9QFUhvCU9CD5zZMU9QFUhvGQ7+T1/FM09QFUhvO59Gj6/DrU9kqbpuy8ECT49+rI9labpuzxG/D2Er7o9labpu8o9GT4fv6I9GsQNsr5m9j3jbL49ryT5sWSh3z1ry8Y9ryT5seYBDT7v8rM9GsSNsWlrCT6P1a09ryR5sdB//T3vibU9ryR5sWz9GD6x2509TESlu/rJ9T3JncM9SUSlu1Cd3j1Q/Ms9SUSlu2pGDT4RJrk9QEaAvS7W/D0y2PY9QEaAvTyt4T3o4P49QEaAvbxNFj7smuk93w9/PWeDDD7Hh9093w9/PaTW/z3j6+Q93w9/PRZMIT69v8o9z+KMPYnXAD4/t+89z+KMPeQR5z2ppfc9z+KMPSDkFz43l+E9V4+bPRVcAT7/Tuk9V4+bPayb6D22O/E9V4+bPYKyFz6kHNs9nw+WPUM8DT7dn9M9nw+WPX4LAT72Ats9nw+WPcrrID4txMA9qOEFvcM3AT7dru89qOEFvZDS5z1bmPc9qOEFvR5BGD4JZeE98KHvvL6q7D0fLPo98aHvvKBN0T2HTgE+8aHvvM7GDj6nYfA9r5+ePWaZ2T0AxwE+r5+ePSCbvT0cOwY+r5+ePfZ+Bj7Usv09Q6CaPe7W1z0l0gI+Q6CaPTCzuz1ZSwc+Q6CaPXLdBT5EDwA+Ty4JnF5Znz3VdNE9AAAAAEg5hz1NaNY9AAAAAJw2yT0Khdk9Ty4JnJqDhz13wdI9AAAAALBRYj3rcNU9AAAAAIg8sj1D/d89wp/MO3pAhz0HuNQ9wp/MO7CgYT2/Xdc9wp/MO7Bosj1h9uE9GsQNsooUuj2AVNE9ryT5sRDkoT0TQtg9ryT5scRF4z0UkNM9twKQuzpqnz139dI9uwKQu6wthz0k6dc9uwKQuwCbyT29+No9HwZzPfqN9D3oSvw9HwZzPej/2D0KQwI+HwZzPVbbEj6ruvA9P0aAPS7W/D0y2PY9P0aAPTyt4T3n4P49P0aAPbxNFj7smuk9T8FaPaPKCD4a5ec9TsFaPfSP9z1Pce89TsFaPcTLHj4NfdY9ZydDPWV5Az6HZvE9ZydDPVQw7D3nMPk9ZydDPdKkGj74FeI9bwdjPaYP3j0hrwM+bgdjPUzDwT0SEwg+bgdjPdoWCT4gOQA+F+RnPb5i6j0QHgE+FuRnPahqzj0KWwU+FuRnPQiLDj5Jv/g9sLAvPWpP+T1PV/o9sLAvPazj3T1IOgE+sLAvPeT2FD5yye096MEmPbpP5j25ZwE+6MEmPRRRyj37sQU+6MEmPSieDD6sMvo9qMoiPa4u1D3b+gQ+qMoiPQC8tz3RVAk+qMoiPTiNBD7MkAI+UDPrPGpz1T04VQE+TzPrPOCJuT3HvQU+TzPrPPBfBD6GvP09oM3xPF62wT1KcAQ+oM3xPChlpT3aGwg+oM3xPLTX9j2EDQQ+0NgoPeaswz0Jagc+z9goPbDppj0QJgs+z9goPZQO+j0KvgY+K/TBPWeYFj6KAZI9KvTBPcoiDT72lZk9KvTBPSabIT5V7oA9V3C/PQMyET7BGqc9V3C/PfjMBj47o649V3C/PfqaHz7/w5Q9H39wPdq4uj0ijAg+H39wPQjRnT2j8gs+H39wPXDQ8T080wg+F5RpPcL0xT2ldwc+F5RpPewtqT04SQs+F5RpPUxO/D2diwY+CD00PY4Dsz2VGQk+CD00PTwMlj3CNgw+CD00PYCI6j2YNAo+pWJ6O5rM2D0dy9A9pmJ6OwySwD1j3Nk9pmJ6OySRAD7MVcw9GsQNsio32T3Xr8s9ryT5sahdwT32wdQ9ryT5sYA2AD67Qsc9fbJNPSJ7oT3ASwk+fbJNPbCIhD3gwgs+fbJNPUCC2T1PTww+qNcmPbIxmD1zsQY+qNcmPaBQdz2H0gg+qNcmPVRPzz2CyAo+F7RQPWoDiD051wQ+F7RQPcCOWz3OJQY+F7RQPey1vj23vQo+p5xvPWLqlT2XKAg+p5xvPUBWcj0UMwo+p5xvPdS5zT0/dgw+M6GJPZqijj1JuwU+M6GJPTiQZT1xcwc+M6GJPcyPxT1O4wo+hzKUPdomoT1tvgY+hzKUPUCVhD08NAk+hzKUPdQS2D3z2gk+DwGHPc4bpz09Zgg+DwGHPVxHij1AEws+DwGHPfyb3j0j0go+hx6YPfQrcz2fi/o9hx6YPSAIRz3sYfs9hx6YPdRTrT0R7gQ+16OQPQwEVz1tbuw92KOQPQB1Mj1Shes92KOQPSyCnD2gKP891+yoPW8bCz67zM491+yoPXQ4/j2lT9Y91+yoPVBRHj6S/Lw9y525PTPvBj6o0cw9y525PZQF9j2FjNQ9y525PXgHGj7z37w90wW8PR3lCz5js7s90wW8PbqsAD4xPMM90wW8PaQAHT7gAKo9V5ufPf45uj1XCgU+V5ufPUTXnT2jbgg+V5ufPczM7z31dAU+W1yjPUJPuT3PYwQ+W1yjPcwFnT3jvwc+W1yjPQif7j0O7AQ+g/igPQ6unz3MWwQ+g/igPcx3gz1bxQY+g/igPZiY1T0tsAc+NKMAvMHFFj5o3Js9MqMAvLLXDD5DhaM9MqMAvGxBIz4hIYk94IlZPHepFj4Kgqc94YlZPCItDD5/Qa894YlZPOznJD7b7ZI9J6MAPMHFFj5o3Js9J6MAPLLXDD5DhaM9J6MAPGxBIz4hIYk9e6bpOy8ECT49+rI9e6bpOzxG/D2Er7o9e6bpO8w9GT4fv6I9d6VlPc6f0T0ZJwY+d6VlPYgCtT0FaAo+d6VlPTSPAz5A/QM+F/mcPbpSiz3rVwI+F/mcPShlYT043QM+F/mcPcDZwD1j8Qc+D2d+PZRNfD3pdgE+D2d+PTAgTT05KQI+D2d+PeCcsz28hQg+D4RkPXQuXz2PE/g9D4RkPYCjNz0zqfc9D4RkPdAIoz3c0AQ+d3CXPSp7wj3b5wU+d3CXPeTxpT2nmQk+d3CXPaw7+D2LZgU+hxmaPe59vT1avAU+hxmaPZT+oD0OPwk+hxmaPUBK8z10xwU+n5RJPUzzSD0wm+g9n5RJPQCyJz1C0OY9n5RJPYDPlD3X9fw9D580PQRFPT06ltc9D580PTD4Hz2rE9U9D580PZhliz0HoO09n+V5PYzgMD0Xmss9n+V5PYgEFz15Ucg9n+V5PQy8gj3lR+M9v3WFPQS8Pz1PBdw9v3WFPXCKIT1cqdk9v3WFPTCRjT3wrvE9F1VkPRxpMz1vvcM9F1VkPaC9GT0noMA9F1VkPUxBgj3pVNs9kFiyvVqt+T2fQOQ9j1iyvTj53z2rbOw9j1iyvby7Ej6WJtg9j1iyPVqt+T2fQOQ9jliyPTT53z2rbOw9jliyPby7Ej6WJtg9P5SoPbpT/z03fuU9P5SoPTyF5T05hO09P5SoPSqgFT7jINg9hzGpPfqD1z245P89hzGpPWjNuz2tbgQ+hzGpPWgUBT6VlPo9IH9wvdq4uj0ijAg+IX9wvQjRnT2j8gs+IX9wvXTQ8T090wg+YFJ8vXpjrz1vBwk+X1J8vWBxkj1aAgw+X1J8veD25j0miAo+r3+XPTII1D2dFQQ+r3+XPYS3tz3Kbgg+r3+XPWxIBD5KtQE+X1J8PXpjrz1vBwk+X1J8PWBxkj1aAgw+X1J8PeD25j0miAo+tw+ZPY7v1T3jcwM+tw+ZPXC1uT2H3wc+tw+ZPe4SBT5J4gA+pOEFPcM3AT7dru89pOEFPZDS5z1bmPc9pOEFPR5BGD4JZeE92KHvPL6q7D0fLPo92aHvPJxN0T2HTgE+2aHvPM7GDj6mYfA9j8WWPbrlxD3SwwU+j8WWPRRgqD2VjAk+j8WWPZiH+j3i/wQ+0IKXPK5M1z31Pfg90IKXPBQnvD28nAA+0IKXPLQjBD4qKfM9oHCgPMIp8T0KNu89oHCgPDig1j2nkfc9oHCgPErGDz4ctOQ9oxqWPY6vyD3LnwU+oxqWPZQsrD2BjAk+oxqWPUwq/j3mcgQ+QNDuO7pG9j3t1tI9QNDuO6Ts3T2hJts9QNDuO4QsDz4v5sc9QFUhPCU9CD5zZMU9QFUhPGQ7+T1/FM09QFUhPO59Gj6/DrU9L0SlO/rJ9T3JncM9L0SlO0yd3j1Q/Ms9L0SlO2pGDT4RJrk9EJRpvcL0xT2ldwc+EZRpvfAtqT04SQs+EZRpvUxO/D2diwY+gPigvQ6unz3MWwQ+gPigvcx3gz1bxQY+gPigvZiY1T0tsAc+4ArTvNQPWD1DINc94QrTvECLNT3BUNY94QrTvJhemD2DQOo9wNNXvD6fhj2XNtw9wdNXvOCXXz1Aw949wdNXvAhusz3zaek9pJRJvUzzSD0vm+g9pJRJvQSyJz1B0OY9pJRJvYDPlD3X9fw9EJ80vQRFPT06ltc9EJ80vTD4Hz2rE9U9EJ80vZhliz0HoO09QB/lvPSyXT3XKuE9QB/lvFD6OD2FsuA9QB/lvLxPnT3Bb/M9hJ4NvXQTZz1Xm/E9hJ4NvdiTPj0ts/E9hJ4NvXx5pT16OgE+wPAfPHIgoD1bzuU9wfAfPLR+hj1wwuo9wfAfPMBpzj29Ne09AIXPO5pkvD36vOI9AIXPO/jooj1Dyuk9AIXPOxRU6T0WDOQ9wOv6PD4tkD0sIwI+wOv6PLgBaT2K9gM+wOv6PEx/xT1WNgc+YNUGPepXrD2i8AY+YNUGPQi3jz010Ak+YNUGPbAU4z1S0wg+UC67PMKtpj1BMAI+US67PLzEij2T3QQ+US67PJh62z2JzgQ+UC4JnCkRHz7hDII9AAAAAP6IFj4VYYk9AAAAAILIJj7Zx2I9NDkxPU0QLD4Ca3Y9NDkxPWA+JD5QE4I9NDkxPVggMT5uy1E9pL8fPYfVCT5NkOQ9pL8fPdjp+T2ZEew9pL8fPS5zHz5JyNI9P7JAPU8OED5/h9k9P7JAPY6bAz6P3eA9P7JAPWBRJD5JTMU94AnzPI8eDz5NitY93wnzPArPAj7u1d093wnzPOwTIz4kysI9+UkEPFebID7vj4U9+UkEPBboFz4s8ow9+UkEPPS/KD6YnGc9NCSOvR18GT7hCLA9NSSOvWKIDj6y/rc9NSSOvXrwKD7o2pg9+M6ovcEEHD457pQ9+M6ovY5vEj6AmZw9+M6ovQYTJz6AmoE9B0oEvFebID7vj4U9CEoEvBboFz4s8ow9CEoEvPS/KD6YnGc9QMOAPO8HBz5wmdM9QcOAPBCs9T14Tds9QcOAPALdGj4oc8M9QIhKPMaO9D2KU+E9QIhKPNAV2z1no+k9QIhKPH7qDz6MadY98BMyvCbI2D1rA+s97hMyvCycvj2LAvQ97hMyvF5rAz6E7eU9gNLBu5Ii2j3ygd09gdLBu7j2wD2fgeY9gdLBuyabAj6pc9g9gNDuu7pG9j3t1tI9fdDuu6Ds3T2hJts9fdDuu4QsDz4v5sc9UIhKvMaO9D2KU+E9UIhKvNAV2z1no+k9UIhKvH7qDz6MadY9US4JnE34FT6JvJU9AAAAAMhUDD4mVp09AAAAADaWIT7oQ4Q98O+zPIKDiz3/w/Y98O+zPDiqYz3l3fk98O+zPIz/vT0nIQE+gJ4NPXQTZz1Xm/E9gJ4NPdiTPj0ts/E9gJ4NPXx5pT16OgE+jy4vPcRIdz3XZP89jy4vPYCnST1fPQA+jy4vPXRksD1DEgc+OASnvbrV2D29KwA+OASnvUQVvT2HowQ+OASnvbzFBT7cuvo932J6u5rM2D0dy9A93mJ6uwiSwD1j3Nk93mJ6uySRAD7MVcw9QwaLu6qWuj3PK9Y9RAaLuzAKoj2mH909RAaLuzTT5D0pLdg9AIXPu5pkvD36vOI9AYXPu/jooj1Dyuk9AYXPuxRU6T0WDOQ9gMbbu+7knj33+to9gMbbu+wQhj053989gMbbuwzZyj3n6eI94BMyPCbI2D1rA+s94BMyPCycvj2LAvQ94BMyPF5rAz6F7eU9wPNEPM6Qvj3IcfE9wPNEPEj9oz3vnfg9wPNEPHSo7j3R7PE9gKmfPPLnvz2tlf49gamfPMxapD3z6AI+gamfPGzV8j2idP49wIJ7PEaooj06XvY9v4J7PEDLhz2fdvs9v4J7PEB/1D0E0vw9GKIKvZnzGT7sMbk9GKIKvbSdDj4jK8E9GKIKvVZyKj5pbKE9cDPdPJHHJj68HYM9cDPdPFBVHj6aXIo9cDPdPGTfLT4pfmA9qL8fvYfVCT7TkOQ9p78fvcjp+T0eEuw9p78fvTxzHz7MyNI9pxkivZwhQD1a2889pxkivcD7Ij2vic09pxkivTgbiz3XxOU9oOV5vYzgMD0Xmss9oOV5vYgEFz15Ucg9oOV5vQy8gj3lR+M9G1VkvRxpMz1tvcM9G1VkvaC9GT0moMA9G1VkvUxBgj3oVNs9pD6pvW8rFj6FMak9pD6pvWScCz4T77A9pD6pvaavJD6YipQ9KPTBvWeYFj6KAZI9J/TBvcoiDT72lZk9J/TBvSabIT5V7oA9WJufvf45uj1XCgU+WJufvUTXnT2jbgg+WJufvczM7z31dAU+WFyjvUJPuT3PYwQ+WFyjvcwFnT3jvwc+WFyjvQif7j0O7AQ+sH+XvTII1D2dFQQ+sH+XvYS3tz3Kbgg+sH+XvWxIBD5KtQE+UKCWvT5D0D0PowQ+UKCWvUzgsz0s2Ag+UKCWvXKQAj6dqAI+2F6rvcYy1j1tcf892F6rvbCFuj19KQQ+2F6rvUpjBD6qbfo9iDGpvfqD1z245P89hzGpvWjNuz2tbgQ+hzGpvWYUBT6UlPo9QKCave7W1z0l0gI+QKCavTCzuz1YSwc+QKCavXLdBT5EDwA+uA+ZvY7v1T3jcwM+uA+ZvXC1uT2H3wc+uA+Zve4SBT5J4gA+kMWWvbrlxD3SwwU+kMWWvRRgqD2VjAk+kMWWvZiH+j3h/wQ+gNLBO5Ii2j3ygd09gNLBO7j2wD2egeY9gNLBOyabAj6oc9g9F+PDPUH3AD4z1809F+PDPRD86T3l3tU9F+PDPdpQFD4YesA9yCagvdS6QD1nZ9E9yCagvcRSIz35Hs89yCagvWi8iz2lNuc9wHWFvQS8Pz1PBdw9wXWFvXSKIT1dqdk9wXWFvTSRjT3xrvE9wMS7PPWvBD7F0uM9wMS7PISw7z0zmOs9wMS7PKhYGj5lTtQ9oMC2PBGCEj6kc8Y9oMC2PKrKBj7G+809oMC2PBihJD4EnLE9MOeOPL/3FD4kC7g9MeeOPFDICT4Lwb89MeeOPBx1JT6DeaI9Oy3fPTo00z3v78c9Oy3fPeSjuz2cv9A9Oy3fPai9+T3G6cQ9Ux3ZPfqT6z2KhcI9VB3ZPah11D0SJ8s9VB3ZPU4sCD4HT7o9s67RPdqF/T3/D789s67RPbS55j30P8c9s67RPVCNED5CBLM9jyTIPemsBT6Ll7w9jyTIPXTL9D0GcMQ9jyTIPawHFz58lq09t6vXPSnkAT4sg6o9t6vXPaCg7j0Lm7I9t6vXPXw5ET4zEJ49986oPcEEHD457pQ9986oPZBvEj6AmZw9986oPQYTJz6AmoE9z9GKPWMxHz7RW5w9z9GKPXQ1FT57N6Q9z9GKPdg+Kz5Ai4Y9g7vTvbxSfj2XHs09g7vTvXCSVT28wc49g7vTvfjaqD29T9w9OB++vTSLYz1/K9k9OB++vbiKPj1xFdk9OB++vQhrnj1t/uo9YCinvcQDWT0d+eM9YCinvdDwND3HM+M9YCinvVSjmz2Wr/Y92KOQvQwEVz1tbuw92KOQvQB1Mj1Shes92KOQvSyCnD2fKP89E4RkvXQuXz2PE/g9E4RkvYijNz00qfc9E4RkvdAIoz3c0AQ+lC4vvcRIdz3XZP89lC4vvYCnST1fPQA+lC4vvXRksD1CEgc+yOv6vD4tkD0sIwI+yOv6vLgBaT2L9gM+yOv6vEx/xT1XNgc+6FO5vMKtpj1BMAI+6VO5vMDEij2U3QQ+6VO5vJh62z2KzgQ+0PNEvM6Qvj3IcfE90PNEvEj9oz3unfg90PNEvHSo7j3R7PE94IKXvK5M1z31Pfg94YKXvBQnvD28nAA+4YKXvLQjBD4qKfM9sHCgvMIp8T0KNu89sXCgvDig1j2nkfc9sXCgvErGDz4ctOQ9UMOAvO8HBz5wmdM9UMOAvBCs9T13Tds9UMOAvADdGj4oc8M90xbQvaaLiz0zoOA90xbQvXjaZj2iyeM90xbQvZAyuT1Rpew9gKmfvPLnvz2tlf49gKmfvMxapD3z6AI+gKmfvGzV8j2jdP49yMS7vPWvBD7F0uM9yMS7vISw7z0zmOs9yMS7vKhYGj5lTtQ9WHC/vQMyET7BGqc9WHC/vfjMBj47o649WHC/vfqaHz7/w5Q906HTvVWXDT7Xo5A906HTvTYiBD58O5g906HTvdoQGT5BooI9IN2ovWPmED5Il709IN2ovRaTBT7JEMU9IN2ovdYXIj7rqak9qFqSvemtEz7/asI9qFqSvWgaCD6eBso9qFqSvQZVJT5fKa09oKUkva/OFT6Hfck9oaUkvSDoCT6aMNE9oaUkvTQuKD6SIrM96AnzvI8eDz5LitY96AnzvArPAj7t1d096AnzvOwTIz4iysI9pBzMvfdFCT4F26g9oxzMvUib/T1tlbA9oxzMvegtGD7ghJk9qMC2vBGCEj6kc8Y9qcC2vKjKBj7F+809qcC2vBihJD4EnLE9SOeOvL/3FD4kC7g9SOeOvFDICT4Mwb89SOeOvBx1JT6DeaI9"],
  6: ["DgAPABEAEgCpANIA0wDUANUA3ADdAN4A3wDiAOMA5AD2APcA+AD5AAEBCAEJAQoBCwEMAQ4BEAEWARcBGAEbARwBHQE=",
    "yH/wPTBzAb07Dnw9yn/wPVBbEb1+poE9yn/wPQBg57ydjHA9zVLjPdCNorxAqoE9zVLjPTC7xLyAhYU9zVLjPXBHirx6p3M90sXyPUi/Pb2Zj2Q908XyPdCER71ZQmk908XyPaAuNL2r2l89B9DnPfCuX70dCE49B9DnPZAeY72yv089B9DnPeApXL0K2Ew9P4PlPQAZR7sBfVs9QIPlPQA7lbsBQF49QIPlPQA/Gbtt21M9Z4TXPfxrhr2QTl09bYTXPaxiir2NdmE9bYTXPbQggr2p9ls9wqLNPTwlvr3rsWo9wqLNPSgNxL26xG49wqLNPRw7t71L0289khfNPXTUvb1mg1Y9kRfNPRzOwL28klg9kRfNPRBZur1tE1k9B9DnPfCuX70dCE49B9DnPZAeY72yv089B9DnPeApXL0K2Ew922zsPdBnSb0OgYM9vWzsPYAAXb2MR4g9vWzsPSDqNb3dfX490sXyPUi/Pb2Zj2Q908XyPdCER71ZQmk908XyPaAuNL2r2l89yH/wPTBzAb07Dnw9yn/wPVBbEb1+poE9yn/wPQBg57ydjHA9X5fhPZxmir3IXYQ9U5fhPYSzlL2Bz4k9U5fhPdhFfr1e74I9Kx7lPciBJr3Me5w9LR7lPUDlR70gSqQ9LR7lPbjiBr1r25I9G+naPUCf+LwU45w9HenaPVDtHL2NTaQ9HenaPdAYwbw1wZA906HTPVi2Gb0r9rc906HTPdCKP73Qjb8906HTPYCg17yW9Kk9NDkxPcCT/rvWh6I9NzkxPaBofLyiZak9NzkxPYAkObsKOJA9L7xLPSBDqLxzYs89MbxLPQBK/bx6eNc9MbxLPcAt4buwX7c9z9GKPUCcprwlrsM90NGKPbB79rzQics90NGKPSBhDLyU3a09pz2FPYCRULxIaKs9qD2FPWBOrLxErrI9qD2FPYBJubtORJg9K/TBPSBk67zeU7k9J/TBPYCIG71K6MA9J/TBPSBOk7yqQKg9jF2nPfBnhbwQI6Q9jV2nPcCExryUQ6s9jV2nPSAEJbyXfJM9nSOiPUAU97v0NIo9nyOiPUB9TbwRyI49nyOiPUDzn7u1CX09PHK+PWBnTryBDYM9PnK+PeDJibyA7oY9PnK+PaBlJLwUA3Q9zVLjPdCNorxAqoE9zVLjPTC7xLyAhYU9zVLjPXBHirx6p3M9P4PlPQAZR7sBfVs9QIPlPQA7lbsBQF49QIPlPQA/Gbtt21M9GNjcPID4hbtv5pY9GtjcPACdLLwcx5w9GtjcPADng7pE84Y9O9hzPcDFyLsDu5Y9P9hzPcCbTrwHp5w9P9hzPYDnOLs+OIc9f83BPSCYtrx8B589gM3BPRC39rwsNaY9gM3BPQCuhLxCyJA9986oPVABwLyNQLw9+M6oPXBVBr3U68M9+M6oPUAeT7zU7Kg9fz88PcB+XLw57rQ9gD88PUAQt7ywgLw9gD88PYCemLvk3589cDPdPKDVU7wQcKo9dTPdPLB8rbzurrE9dTPdPECwxLtpkZc9D3DoPfiuVb0aw5w982/oPUDEd70IL6U982/oPcA3M71tMZY9I4bdPRAIOr1VFbo9E4bdPRh5YL0eEsI9E4bdPbimCb0inq49"],
  24: ["AAABAAIAAwAFAAYABwAQACEAIwAkACUAKgAwADEAMgA6ADwAPQBBAEMARABFAEYARwBJAEoASwBMAHMAwwDLAM4AzwA=",
    "yn/wvTBzAb04Dnw9yn/wvVBbEb1+poE9yn/wvQBg57ydjHA908XyvUi/Pb2Vj2Q908XyvdCER71ZQmk908XyvaAuNL2r2l89vWzsvdBnSb0OgYM9vWzsvYAAXb2MR4g9vWzsvSDqNb3dfX49bYTXvfxrhr2QTl09bYTXvaxiir2NdmE9bYTXvbQggr2p9ls9wqLNvTwlvr3osWo9wqLNvSgNxL26xG49wqLNvRw7t71L0289khfNvXTUvb1ig1Y9kRfNvRzOwL28klg9kRfNvRBZur1tE1k9B9DnvfCuX70aCE49B9DnvZAeY72yv089B9DnveApXL0K2Ew9U5fhvZxmir3IXYQ9U5fhvYSzlL2Bz4k9U5fhvdhFfr1e74I9G9jcvID4hbtu5pY9GtjcvACdLLwcx5w9GtjcvADng7pE84Y90NGKvUCcprwlrsM90NGKvbB79rzQics90NGKvSBhDLyU3a09qD2FvYCRULxIaKs9qD2FvWBOrLxErrI9qD2FvYBJubtORJg9jV2nvfBnhbwOI6Q9jV2nvcCExryUQ6s9jV2nvSAEJbyXfJM9nyOivUAU97vyNIo9nyOivUB9TbwRyI49nyOivUDzn7u1CX09HenavUCf+LwT45w9HenavVDtHL2NTaQ9HenavdAYwbw1wZA906HTvVi2Gb0r9rc906HTvdCKP73Qjb8906HTvYCg17yW9Kk9KPTBvSBk67zeU7k9J/TBvYCIG71K6MA9J/TBvSBOk7yqQKg9PXK+vWBnTrx/DYM9PnK+veDJibyA7oY9PnK+vaBlJLwUA3Q9P9hzvcDFyLsCu5Y9P9hzvcCbTrwHp5w9P9hzvYDnOLs+OIc9gD88vcB+XLw57rQ9gD88vUAQt7ywgLw9gD88vYCemLvk3589NzkxvcCT/rvUh6I9NzkxvaBofLyiZak9NzkxvYAkObsKOJA9f83BvSCYtrx7B589gM3BvRC39rwsNaY9gM3BvQCuhLxCyJA9+M6ovVABwLyNQLw9+M6ovXBVBr3U68M9+M6ovUAeT7zU7Kg9zVLjvdCNorw+qoE9zVLjvTC7xLyAhYU9zVLjvXBHirx6p3M9MLxLvSBDqLxzYs89MbxLvQBK/bx6eNc9MbxLvcAt4buwX7c9QIPlvQAZR7v9fFs9QIPlvQA7lbsBQF49QIPlvQA/Gbtt21M9dTPdvKDVU7wPcKo9dTPdvLB8rbzurrE9dTPdvECwxLtpkZc9LR7lvciBJr3Ke5w9LR7lvUDlR70gSqQ9LR7lvbjiBr1r25I982/ovfiuVb0aw5w982/ovUDEd70IL6U982/ovcA3M71tMZY9E4bdvRAIOr1VFbo9E4bdvRh5YL0eEsI9E4bdvbimCb0inq49QIPlvQAZR7v9fFs9QIPlvQA7lbsBQF49QIPlvQA/Gbtt21M9zVLjvdCNorw+qoE9zVLjvTC7xLyAhYU9zVLjvXBHirx6p3M908XyvUi/Pb2Vj2Q908XyvdCER71ZQmk908XyvaAuNL2r2l89B9DnvfCuX70aCE49B9DnvZAeY72yv089B9DnveApXL0K2Ew9yn/wvTBzAb04Dnw9yn/wvVBbEb1+poE9yn/wvQBg57ydjHA9"]
};
function b64Bytes(text) {
  var bin = atob(text), out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function Hks00Chest(model, rig, offsets, chained) {
  this.coefficients = munpack(rig.data, rig.pos(0x64c894), "4f");
  this.offsets = offsets;
  this.chained = !!chained;
  this.obj = 1;
  this.entries = [];
  this.shapes = {};
  var self = this;
  Object.keys(HKS00_CHEST_TABLE).forEach(function (oidKey) {
    var oid = Number(oidKey), pair = HKS00_CHEST_TABLE[oidKey];
    var idxDv = DV(b64Bytes(pair[0])), formDv = DV(b64Bytes(pair[1]));
    var count = Math.floor(idxDv.byteLength / 2);
    if (idxDv.byteLength !== 2 * count || formDv.byteLength !== 36 * count)
      err("Invalid hks00 chest table");
    var mesh = readMesh(model, oid, true);
    var offsetsByVertex = {};
    mesh.streams.forEach(function (st) {
      for (var i = 0; i < st[3]; i++) offsetsByVertex[st[0] + i] = st[1] + i * st[2];
    });
    for (var n = 0; n < count; n++) {
      var vertex = idxDv.getUint16(2 * n, true);
      var forms = [0, 1, 2].map(function (fi) {
        return [0, 1, 2].map(function (k) { return formDv.getFloat32(36 * n + 12 * fi + 4 * k, true); });
      });
      var authored = mesh.positions[vertex];
      if (!authored || authored.some(function (v, k) { return v !== forms[0][k]; }))
        err("hks00 chest table does not match the model");
      var offset = offsetsByVertex[vertex];
      if (offset === undefined) err("hks00 chest vertex outside its streams");
      self.entries.push({ offset: offset, forms: forms });
      if (oid === 1) self.shapes[vertex] = forms;
    }
  });
  this.clip = null; this.history = null;
}
Hks00Chest.prototype.weight = function (clip, tick) {
  if (!(0 <= tick && tick < clip.count)) err("Frame outside motion");
  if (this.clip !== clip) {
    this.clip = clip;
    var torsos = [], offsets = this.offsets, chained = this.chained;
    for (var i = 0; i < clip.count; i++) torsos.push(fightTorso(clip.sample(i), offsets, chained)[1]);
    this.history = disc2ChestWeights(this.coefficients, torsos);
  }
  return this.history[tick];
};
Hks00Chest.prototype.bake = function (model, weight) {
  var out = new Uint8Array(model), od = DV(out);
  this.entries.forEach(function (entry) {
    var p = Disc2Chest.position(entry.forms, weight);
    for (var k = 0; k < 3; k++) od.setFloat32(entry.offset + 4 * k, p[k], true);
  });
  return out;
};

function disc3ChestWeights(coefficients, torsos) {
  var stiffness = coefficients[0], damping = coefficients[1], inertia = coefficients[2], gravity = coefficients[3];
  var anchor = [0, f32(0.2), f32(0.3)];
  var displacement = 0, velocity = 0, position = 0, previousPoint = null;
  function project(point, axis, offset) {
    return f32(point[0] * axis[0] + point[1] * axis[1] + point[2] * axis[2] + offset);
  }
  var out = [];
  torsos.forEach(function (matrix, tick) {
    var point = [0, 1, 2].map(function (i) { return project(anchor, [matrix[i], matrix[i + 4], matrix[i + 8]], matrix[12 + i]); });
    var tilt = f32(matrix[13] - f32(matrix[13] + matrix[5]));
    var rest = gravity * 0.5 * (1 + tilt);
    var acceleration = 0;
    if (tick < 2) {
      position = f32(rest);
    } else {
      var axis = [matrix[4], matrix[5], matrix[6]];
      var offset = f32(-(axis[0] * matrix[12] + axis[1] * matrix[13] + axis[2] * matrix[14]));
      var current = f32(anchor[1] - project(previousPoint, axis, offset));
      acceleration = 0.5 * f32(current - displacement);
      displacement = current;
    }
    var advance = velocity * damping - (position - rest) * stiffness - acceleration * inertia;
    velocity = f32(advance);
    position = f32(position + advance);
    if (Math.abs(position) > 1) {
      position = position > 0 ? 1 : -1;
      if (velocity * position > 0) velocity = 0;
    }
    previousPoint = point;
    out.push(position);
  });
  return out;
}
function Disc3Chest(model, cat, rig, offsets) {
  this.offsets = [offsets[0], offsets[1]];
  var base = u32(DV(cat), 12), end = u32(DV(cat), 16);
  var data = cat.subarray(base, end), dd = DV(data);
  if (![0x4c, 0x4e, 0x4b, 0, 0x30, 0x31, 0x30, 0x30].every(function (b, i) { return data[i] === b; })) err("Missing costume LNK tables");
  if (u32(dd, 8) < 2) err("Missing costume LNK tables");
  function word(pos) { return u32(dd, pos); }
  var table = word(16), parameters = word(20);
  var record = table + word(table + 16);
  if (word(table) < 4 || word(record) !== 2) err("Missing signed LNK chest shapes");
  this.coefficients = munpack(data, parameters + word(parameters + 20), "4f");
  this.scale = f32r(DV(rig.data), rig.pos(0x25160c));
  var main = u32(DV(cat), 4);
  var kind = u32(DV(cat), main + 4), relative = u32(DV(cat), main + 8);
  if (kind !== 1 || cat[main + relative] !== 0xfe) err("Missing primary chest object");
  this.obj = cat[main + relative + 1];
  var md = DV(model), objPtr = u32(md, 40 + 4 * this.obj);
  var total = u32(md, objPtr + 16);
  this.start = u32(md, objPtr + 20);
  var g = munpack(data, record + 4, "4I");
  var groups = g[0], neutral = g[1], positive = g[2], negative = g[3];
  var stride = positive - neutral;
  if (stride <= 0 || stride % 6 || negative - positive !== stride || record + negative + stride > data.length) err("Invalid LNK chest position spans");
  var cursor = record + groups, scale = this.scale;
  this.shapes = {}; this.groups = [];
  for (var i = 0; i < stride / 6; i++) {
    var count = u16(dd, cursor);
    if (!count || cursor + 2 * (1 + count) > record + neutral) err("Invalid LNK chest vertex group");
    var verts = [];
    for (var j = 0; j < count; j++) verts.push(u16(dd, cursor + 2 + 2 * j));
    cursor += 2 * (1 + count);
    var raw = [neutral, positive, negative].map(function (at) {
      return [i16(dd, record + at + 6 * i), i16(dd, record + at + 6 * i + 2), i16(dd, record + at + 6 * i + 4)];
    });
    var forms = [raw[0].map(function (n) { return n * scale; }),
      raw[0].map(function (n, k) { return (n + raw[1][k]) * scale; }),
      raw[0].map(function (n, k) { return (n + raw[2][k]) * scale; })];
    for (var vi = 0; vi < verts.length; vi++) {
      var v = verts[vi];
      if (v >= total || (v in this.shapes)) err("Invalid LNK chest vertex index");
      this.shapes[v] = forms;
    }
    this.groups.push([verts, raw]);
  }
  if (cursor + 4 !== record + neutral || word(cursor) !== 0) err("Invalid LNK chest group terminator");
  this.clip = null; this.history = null;
}
Disc3Chest.prototype.weight = function (clip, tick) {
  if (!(0 <= tick && tick < clip.count)) err("Frame outside motion");
  if (this.clip !== clip) {
    this.clip = clip;
    var torsos = [], offsets = this.offsets;
    for (var i = 0; i < clip.count; i++) {
      var pose = clip.sample(i);
      var pelvis = matJoint(identity(), pose.slice(0, 3), pose.slice(3, 6));
      torsos.push(matJoint(pelvis, offsets[0], pose.slice(6, 9)));
    }
    this.history = disc3ChestWeights(this.coefficients, torsos);
  }
  return this.history[tick];
};
Disc3Chest.prototype.bake = function (model, weight) {
  var side = weight >= 0 ? 1 : 2, amount = Math.abs(weight);
  var out = new Uint8Array(model), od = DV(out), self = this;
  this.groups.forEach(function (gr) {
    var verts = gr[0], raw = gr[1];
    var point = [0, 1, 2].map(function (k) { return (raw[0][k] + amount * raw[side][k]) * self.scale; });
    verts.forEach(function (v) {
      var o = self.start + 32 * v;
      for (var k = 0; k < 3; k++) od.setFloat32(o + 4 * k, point[k], true);
    });
  });
  return out;
};
Disc3Chest.prototype.surfacePositions = function (vertices, weight) {
  var result = {}, self = this;
  vertices.forEach(function (vertex) {
    if (!(vertex in self.shapes)) return;
    var forms = self.shapes[vertex], side = weight >= 0 ? forms[1] : forms[2], amount = Math.abs(weight);
    result[vertex] = forms[0].map(function (a, k) { return f32(a + amount * (side[k] - a)); });
  });
  return result;
};

function Disc2Eyelids(model, cat) {
  var cd = DV(cat);
  var mainStart = u32(cd, 4), mainEnd = u32(cd, 8), start = u32(cd, 12), end = u32(cd, 16);
  var main = cat.subarray(mainStart, mainEnd), apv = cat.subarray(start, end);
  var md2 = DV(main), rel = 0, found = false;
  /* The face-mapping entry is the one whose target carries the
     "apa\0" tag. The original scan stopped at the first entry of
     kind 0/5, which is the apa entry on most costumes — but not
     Ryu's: his table holds a kind-5 entry pointing at untagged
     data ahead of the apa entry (kind 7 there), so the scan
     stopped early and his eyelids never bound. Scan the whole
     table for the tag instead; on every costume measured on the
     real ISO the tagged entry is unique, and for the costumes
     the old scan already served it is the same entry. */
  for (var at = 4; at < main.length - 7; at += 8) {
    var relAt = u32(md2, at + 4);
    if (relAt + 4 <= main.length && main[relAt] === 0x61 && main[relAt + 1] === 0x70 &&
        main[relAt + 2] === 0x61 && main[relAt + 3] === 0) { rel = relAt; found = true; break; }
    if (u32(md2, at) === 0) break;
  }
  if (!found || !(apv[0] === 0x61 && apv[1] === 0x70 && apv[2] === 0x76 && apv[3] === 0)) err("Missing Disc 2 face data");
  var descriptor = u32(md2, rel + 12);
  var pairs = u32(md2, descriptor), moffset = u32(md2, descriptor + 4);
  var mapping = {};
  for (var pi = 0; pi < pairs; pi++) mapping[md2.getInt8(moffset + 2 * pi)] = md2.getInt8(moffset + 2 * pi + 1);
  var ad = DV(apv), record = u32(ad, 16);
  var hdr = munpack(apv, record, "7I");
  var count = hdr[0], vertices = hdr[2], normals = hdr[3], table = hdr[4], dest = hdr[5];
  this.obj = hdr[1];
  var formsIdx = [0, 1].map(function (i) { return (i in mapping) ? mapping[i] : -1; });
  if (!vertices || normals || formsIdx.some(function (f) { return !(0 <= f && f < count); })) err("Unexpected Disc 2 eyelid binding");
  var md = DV(model), objPtr = u32(md, 40 + 4 * this.obj);
  if (!(u32(md, objPtr + 4) === 0 && u32(md, objPtr + 8) === 4)) err("Unsupported Disc 2 eyelid stream");
  var total = u32(md, objPtr + 32);
  this.start = u32(md, objPtr + 36);
  var sources = formsIdx.map(function (form) { return u32(ad, table + 8 * form); });
  this.shapes = {};
  for (var i = 0; i < vertices; i++) {
    var offset = u32(ad, dest + 4 * i);
    var vertex = Math.floor(offset / 32);
    if (offset % 32 || vertex >= total || (vertex in this.shapes)) err("Invalid Disc 2 eyelid vertex");
    this.shapes[vertex] = sources.map(function (b) { return munpack(apv, b + 12 * i, "3f"); });
  }
}
Disc2Eyelids.prototype.bake = function (model, weight) {
  var remaining = f32(1 - weight);
  var out = new Uint8Array(model), od = DV(out), self = this;
  Object.keys(this.shapes).forEach(function (key) {
    var vertex = Number(key), forms = self.shapes[vertex], o = self.start + 32 * vertex;
    for (var k = 0; k < 3; k++) od.setFloat32(o + 4 * k, f32(f32(forms[0][k] * remaining) + f32(forms[1][k] * weight)), true);
  });
  return out;
};

/* DOA3 eyelids: the LNK section carries a shape record of the same
   family as Disc3Chest's — a group table whose vertices share one
   (neutral, delta...) i16 position set per group, scaled by the
   same rig constant — at directory-table index 1. Its header's
   first word counts the delta columns (1..3 on the real ISO);
   column 1 is the blink delta: for kas00 the repo's retail-writer
   replay (tools/check_fighting_eyelids.py) proves the game writes
   (neutral + weight * column 1) * scale into the head object's
   vertex stream, and on every other character measured, column 1
   is likewise the downward lid travel in the eye band while the
   later columns carry other expressions. The target object is the
   second byte of the CAT main section's 0xfe registry block (the
   chest's Disc3Chest reads the first byte the same way); the
   constructor verifies it by requiring every shape vertex's
   neutral position to reproduce that object's authored position,
   so a costume whose registry disagrees simply gets no eyelids
   instead of a blink applied to the wrong object. Costumes with
   no record at index 1 (Zack's four, measured) fail construction
   the same way. The write itself mirrors Disc3Chest.bake: raw
   model space, before posedParts reads the meshes. */
function Disc3Eyelids(model, cat, rig) {
  var cd = DV(cat);
  var base = u32(cd, 12), end = u32(cd, 16);
  var data = cat.subarray(base, end), dd = DV(data);
  if (![0x4c, 0x4e, 0x4b, 0, 0x30, 0x31, 0x30, 0x30].every(function (b, i) { return data[i] === b; })) err("Missing Disc 3 LNK tables");
  var table = u32(dd, 16);
  var recOff = u32(dd, table + 4);
  if (!recOff || recOff === 0xffffffff) err("Missing Disc 3 eyelid record");
  var record = table + recOff;
  var first = u32(dd, record);
  if (!(1 <= first && first <= 3)) err("Unsupported Disc 3 eyelid record");
  var hdr = munpack(data, record, (3 + first) + "I");
  var groups = hdr[1], cols = hdr.slice(2);
  for (var ci = 1; ci < cols.length; ci++)
    if (cols[ci] - cols[ci - 1] <= 0 || (cols[ci] - cols[ci - 1]) % 6) err("Invalid Disc 3 eyelid column spans");
  this.scale = f32r(DV(rig.data), rig.pos(0x25160c));
  var main = u32(cd, 4);
  var kind = u32(cd, main + 4), relative = u32(cd, main + 8);
  if (kind !== 1 || cat[main + relative] !== 0xfe) err("Missing Disc 3 eyelid registry");
  this.obj = cat[main + relative + 2];
  var md = DV(model), objPtr = u32(md, 40 + 4 * this.obj);
  var total = u32(md, objPtr + 16);
  this.start = u32(md, objPtr + 20);
  var scale = this.scale, count = (cols[1] - cols[0]) / 6;
  var cursor = record + groups;
  this.shapes = {};
  for (var i = 0; i < count; i++) {
    var copies = u16(dd, cursor);
    if (!copies || cursor + 2 * (1 + copies) > record + cols[0]) err("Invalid Disc 3 eyelid vertex group");
    var rawN = [i16(dd, record + cols[0] + 6 * i), i16(dd, record + cols[0] + 6 * i + 2), i16(dd, record + cols[0] + 6 * i + 4)];
    var rawD = [i16(dd, record + cols[1] + 6 * i), i16(dd, record + cols[1] + 6 * i + 2), i16(dd, record + cols[1] + 6 * i + 4)];
    var neutral = rawN.map(function (n) { return n * scale; });
    var delta = rawD.map(function (n) { return n * scale; });
    for (var j = 0; j < copies; j++) {
      var v = u16(dd, cursor + 2 + 2 * j);
      if (v >= total || (v in this.shapes)) err("Invalid Disc 3 eyelid vertex index");
      /* The registry byte names the object; prove it: the shape's
         neutral position must be the object's authored position
         (i16 quantization leaves at most ~1.6e-5 of slack). */
      var o = this.start + 32 * v;
      for (var k = 0; k < 3; k++)
        if (Math.abs(md.getFloat32(o + 4 * k, true) - neutral[k]) > 1e-4) err("Disc 3 eyelid registry mismatch");
      this.shapes[v] = [neutral, delta];
    }
    cursor += 2 * (1 + copies);
  }
  if (cursor + 4 !== record + cols[0] || u32(dd, cursor) !== 0) err("Invalid Disc 3 eyelid group terminator");
}
Disc3Eyelids.prototype.bake = function (model, weight) {
  var out = new Uint8Array(model), od = DV(out), self = this;
  Object.keys(this.shapes).forEach(function (key) {
    var vertex = Number(key), forms = self.shapes[vertex], o = self.start + 32 * vertex;
    for (var k = 0; k < 3; k++) od.setFloat32(o + 4 * k, f32(forms[0][k] + weight * forms[1][k]), true);
  });
  return out;
};
/* DOA3 blink timing (added 2026-12-07): DOA3's own idle-blink
   trigger was not identified in the executable, so — per the
   user's instruction — the timing reuses the other titles': the
   wait between blinks is app.js's shared BlinkTimeline random
   (60..600 ticks), and the command sequences below reproduce the
   three scripts eyeScripts decodes from the DOA2U executable
   (a fast single blink: 7 open ticks, close over 7, open over 7;
   the same doubled; and a slow blink: close over 16, a 17-tick
   hold, open over 21). This is a reuse of DOA2U's sequences, NOT
   a reading of DOA3's own — the shapes and the write above are
   DOA3's measured data, the cadence is borrowed. */
function doa3BlinkScripts() {
  function ramp(steps, from, to) {
    var out = [];
    for (var i = 1; i <= steps; i++) out.push(f32(from + (to - from) * (i / steps)));
    return out;
  }
  var fast = [0, 0, 0, 0, 0, 0, 0].concat(ramp(7, 0, 1), ramp(7, 1, 0).slice(0, 6), [0]);
  var slow = [0, 0, 0, 0, 0, 0, 0].concat(ramp(16, 0, 1),
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], ramp(21, 1, 0));
  return [
    { weights: fast, activeTicks: 19 },
    { weights: fast.concat([0, 0, 0, 0, 0, 0, 0], fast.slice(7)), activeTicks: 38 },
    { weights: slow, activeTicks: 59 }
  ];
}

/* Attach chest/eyelid/blink secondary data to a fighting session.
   A costume whose secondary data the pipeline cannot parse keeps the
   character itself: the failing subsystem is disabled, never the load. */
/* Report a Disc3Chest construction failure to the server-side error
   log (the same store the viewer's エラーログ dialog reads back)
   instead of swallowing it silently: the costume keeps playing with
   chest = null, but the failure is no longer invisible. Fire-and-
   forget, mirroring app.js's logError; logging must never break
   loading, and stems outside DOA3_CHEST_MODELS never reach here. */
function logDisc3ChestFailure(session, fighter, e) {
  try {
    var bridge = window.__DOAX_SERVER_LOG__;
    if (!bridge) return;
    var sent = bridge.append({
      time: new Date().toISOString(),
      title: "DOA3",
      char: fighter || "",
      stage: "胸部二次変形の構築",
      message: "Disc3Chest の構築に失敗しました (stem: " + session.stem + "): " + (e && e.message ? e.message : String(e)),
      stack: e && e.stack ? String(e.stack) : ""
    });
    if (sent && sent.catch) sent.catch(function () { /* ignore */ });
  } catch (ignore) { /* logging must never break the app */ }
}

function attachFightingSecondary(session, rig, select, fighter) {
  session.chest = null; session.eyelids = null; session.blinks = null;
  try {
    if (session.ultimate && DOA2U_CHEST_MODELS.indexOf(session.stem) >= 0)
      session.chest = new Disc2Chest(session.model, session.cat, rig, session.prepared[0]);
    else if (session.ultimate && session.stem === "hks00")
      session.chest = new Hks00Chest(session.model, rig, session.prepared[0], session.prepared[2]);
  } catch (e) { session.chest = null; }
  if (!session.ultimate && DOA3_CHEST_MODELS.indexOf(session.stem) >= 0) {
    try {
      session.chest = new Disc3Chest(session.model, session.cat, rig, session.offsets);
    } catch (e) {
      session.chest = null;
      logDisc3ChestFailure(session, fighter, e);
    }
  }
  if (session.ultimate) {
    /* Eyelids for every Disc 2 fighter, not just kasumi (extended
       2026-12-07): the shapes live in each costume's own CAT/APV
       and the idle scripts in the shared executable, so the same
       attach serves all — a costume whose data carries no eyelid
       binding fails construction and simply stays blink-less.
       Measured on the real ISO across all 261 outfits: every
       outfit binds except Ryu's nine (fixed by the tag scan in
       Disc2Eyelids) and Zack's eight, whose APV eyelid record is
       genuinely empty (0 vertices, a one-entry face mapping) —
       no shapes exist in his data to bind. */
    try {
      session.eyelids = new Disc2Eyelids(session.model, session.cat);
      session.blinks = eyeScripts(rig, true);
    } catch (e) { session.eyelids = null; session.blinks = null; }
  }
  if (!session.ultimate) {
    /* DOA3 eyelids (added 2026-12-07): shapes and write are the
       title's own measured LNK data (Disc3Eyelids); the cadence
       is borrowed from DOA2U — see doa3BlinkScripts. Measured on
       the real ISO across all 88 outfits: 84 bind; Zack's four
       carry no eyelid record and stay blink-less. */
    try {
      session.eyelids = new Disc3Eyelids(session.model, session.cat, rig);
      session.blinks = doa3BlinkScripts();
    } catch (e) { session.eyelids = null; session.blinks = null; }
  }
  initFightingSecondary(session, fighter);
  /* DOA3 wrist matrices (fighting_playback.FightingSkin.split_wrists):
     the wrist pose matrices are also required when the hair alone needs
     them — a strand whose contact volumes sit on the wrist bones (19/20)
     raises the hair's world count past 17 even on costumes with no
     wrist rigid draw or joint. Without this, the displayed frame's
     worlds stop at 17 bones, the hair step reads contact-bone matrices
     that were never built, and the frame bake fails outright, so the
     hair's body contacts never run for that costume at all. */
  if (!session.ultimate && session.hair && session.hair.worldCount > 17)
    session.wrists = true;
}

function FightingSession() {
  this.seams = null;   /* DOA3 joint seam sources, keyed "a,b" (jointRecords) */
  this.blinks = null;
  this.chest = null;
  this.eyelids = null;
  this.catalog = {};
  this.hair = null;
  this.cloths = {};
  this.clothAnchors = null;
  this.skirt = null;
  this.bodyStrands = [];
  this.hasHair = false;
  this._frameSim = null;
  this._frameSimSlot = null;
  this._frameSimTick = -1;
  this._simSlot = null;
  this._simTick = -1;
}
/* posedParts(slot, tick, onlyObj): with onlyObj set, only that
   object's parts are posed and returned — the posing of every other
   draw is skipped (mesh reads and the seam sources still run, so
   the result for the kept object is identical). */
FightingSession.prototype.posedParts = function (slot, tick, onlyObj) {
  var clip = this.clips.getClip(slot);
  if (!Number.isInteger(tick) || !(0 <= tick && tick < clip.count)) err("Frame outside motion");
  var pose = clip.sample(tick);
  var model = this.model, cat = this.cat, rig = this.rig, parts = [], self = this;
  /* Secondary-simulation results for this frame (set by bakeFrame):
     hair vertex overrides and normals, DOA3 cloth surfaces and skirt
     points — all in the target mesh's local (game) space, applied
     before the rigid/palette posing below, as in the original's
     posed_body_glb / body_glb override arguments. */
  var sim = this._frameSim;
  /* The secondary simulation works in the model's native space, while
     DOA3's readObject meshes are Z-mirrored (gameMesh mirrors them back
     before posing). The originals therefore reflect every simulated
     value as it is written into a DOA3 mesh: sample_hair_pose returns
     hair positions and normals reflected, and body_glb applies
     mirror(...) to cloth surfaces and skirt points. Writing the native
     values raw lands them Z-flipped after gameMesh, so the hair and
     cloth face the wrong way (front/back swapped). DOA2U meshes are
     unmirrored end to end, so its values are written as-is. */
  var reflect = self.ultimate
    ? function (v) { return v.slice(); }
    : function (v) { return [v[0], v[1], -v[2]]; };
  function applyLocal(mesh, obj) {
    if (!sim) return;
    var hp = sim.hairPoints && sim.hairPoints[obj];
    if (hp) Object.keys(hp).forEach(function (v) { if (mesh.positions[v]) mesh.positions[v] = reflect(hp[v]); });
    var hn = sim.hairNormals && sim.hairNormals[obj];
    if (hn) Object.keys(hn).forEach(function (v) { if (mesh.normals[v]) mesh.normals[v] = reflect(hn[v]); });
    var cs = sim.clothSurfaces && sim.clothSurfaces[obj];
    if (cs) {
      Object.keys(cs[0]).forEach(function (v) { if (mesh.positions[v]) mesh.positions[v] = reflect(cs[0][v]); });
      Object.keys(cs[1]).forEach(function (v) { if (mesh.normals[v]) mesh.normals[v] = reflect(cs[1][v]); });
    }
    if (sim.skirtPoints && self.skirt && Number(obj) === self.skirt.obj) {
      Object.keys(self.skirt.copies).forEach(function (v) {
        var pt = sim.skirtPoints[self.skirt.copies[v]];
        if (pt && mesh.positions[v]) mesh.positions[v] = reflect(pt);
      });
    }
  }
  function rigid(obj, mesh, matrix) {
    if (onlyObj != null && Number(obj) !== Number(onlyObj)) return;
    parts.push({ obj: obj, mesh: mesh,
      positions: mesh.positions.map(function (v) { return applyMatrices([matrix], [1], v, true); }),
      normals: mesh.normals.map(function (v) { return applyMatrices([matrix], [1], v, false); }),
      uvs: mesh.uvs });
  }
  if (this.ultimate) {
    var worlds = fightPoseMatrices(this.prepared, pose, this.splitWrists);
    var offsets = this.prepared[0];
    primaryBodyDraws(model, cat, rig, this.joints).forEach(function (draw) {
      var op = draw[0], selector = draw[1], obj = draw[2];
      var mesh = readMesh(model, obj, true);
      applyLocal(mesh, obj);
      if (onlyObj != null && obj !== onlyObj) return;
      if (op === 1) { rigid(obj, mesh, worlds[drawBone(rig, selector)]); return; }
      var at = rig.pos(0x64c8b0 + 16 * selector);
      var ops = paletteOperations(rig.data.subarray(at, at + 16));
      var matrices = paletteMatrices(ops, offsets, worlds);
      if (!mesh.weights.length || mesh.weights.some(function (row) { return row.slice(ops.length).some(function (w) { return !!w; }); }))
        err("Incomplete DOA2U vertex palette");
      parts.push({ obj: obj, mesh: mesh,
        positions: mesh.positions.map(function (v, i) { return applyMatrices(matrices, mesh.weights[i], v, true); }),
        normals: mesh.normals.map(function (v, i) { return applyMatrices(matrices, mesh.weights[i], v, false); }),
        uvs: mesh.uvs });
    });
    accessoryRecords(cat, true).forEach(function (rec) {
      var obj = rec[0], bone = rec[1][0], offset = rec[1][1];
      if (onlyObj != null && obj !== onlyObj) return;
      var mesh = readMesh(model, obj, true);
      applyLocal(mesh, obj);
      var matrix = worlds[bone].slice();
      var t = jxyz(matrix, offset, true);
      matrix[12] = t[0]; matrix[13] = t[1]; matrix[14] = t[2];
      rigid(obj, mesh, matrix);
    });
    Object.keys(this.joints).forEach(function (k) {
      var rec = self.joints[k];
      if (onlyObj != null && rec.obj !== onlyObj) return;
      var mesh = readMesh(model, rec.obj, true);
      applyLocal(mesh, rec.obj);
      var relative = matMultiply(worlds[rec.b], inverseAffine(worlds[rec.a]));
      var bent = bendJoint(mesh, rec.frame, rec.targets, relative, true);
      rigid(rec.obj, bent, worlds[rec.a]);
    });
    /* Hair direct parts: rigid strand-layer draws (fighting_hair's
       direct_parts). The matrix is the strand's rigid matrix when the
       simulation produced one, else the parent bone's world matrix
       translated to the strand root recorded for the object. */
    if (sim && this.hair) {
      this.hair.directParts.forEach(function (part, i) {
        var parent = part[0], obj = part[1];
        var matrix = (sim.rigidMats && sim.rigidMats[i]) || null;
        if (!matrix) {
          matrix = worlds[parent].slice();
          var root = self.hair.drawOffsets[obj];
          if (root) {
            var t = jxyz(matrix, root, true);
            matrix[12] = t[0]; matrix[13] = t[1]; matrix[14] = t[2];
          }
        }
        rigid(obj, readMesh(model, obj, true), matrix);
      });
    }
    /* Separate cloth panels are drawn as rigid layers over the
       cloth-baked model bytes (doa2u_head's strand_layers). */
    ((Disc2Skirt.separatePanels && Disc2Skirt.separatePanels[this.stem]) || []).forEach(function (entry) {
      rigid(entry[2], readMesh(model, entry[2], true), worlds[entry[1]]);
    });
  } else {
    var worlds3 = doa3PoseMatrices(rig, this.offsets, pose, this.wrists);
    function unmirror(v) { return [v[0], v[1], -v[2]]; }
    function gameMesh(mesh) {
      return { positions: mesh.positions.map(unmirror), normals: mesh.normals.map(unmirror),
        uvs: mesh.uvs, weights: [], subsets: mesh.subsets };
    }
    function meshOf(obj) {
      var m = readObject(model, obj, true);
      m = linedSkirtMesh(m, (self.stem || "").toLowerCase(), obj);
      applyLocal(m, obj);
      return gameMesh(m);
    }
    this.rigidDraws.forEach(function (draw) {
      if (onlyObj != null && draw[1] !== onlyObj) return;
      rigid(draw[1], meshOf(draw[1]), worlds3[draw[0]]);
    });
    accessoryRecords(cat, false).forEach(function (rec) {
      var obj = rec[0], bone = rec[1][0], offset = rec[1][1];
      if (onlyObj != null && obj !== onlyObj) return;
      var matrix = worlds3[bone].slice();
      var t = jxyz(matrix, offset, true);
      matrix[12] = t[0]; matrix[13] = t[1]; matrix[14] = t[2];
      rigid(obj, meshOf(obj), matrix);
    });
    /* Seam sources read the neighboring rigid parts' authored meshes
       (body_glb's `rigid` dict): the plain readObject meshes, without
       this frame's hair/cloth overrides that meshOf applies. */
    var rigidByObj = {};
    function rawMeshOf(obj) {
      if (!rigidByObj[obj]) rigidByObj[obj] = gameMesh(linedSkirtMesh(readObject(model, obj, true), (self.stem || "").toLowerCase(), obj));
      return rigidByObj[obj];
    }
    this.rigidDraws.forEach(function (draw) { rawMeshOf(draw[1]); });
    accessoryRecords(cat, false).forEach(function (rec) { rawMeshOf(rec[0]); });
    if (this.hair) this.hair.directParts.forEach(function (part) { rawMeshOf(part[1]); });
    Object.keys(this.joints).forEach(function (k) {
      var rec = self.joints[k];
      if (onlyObj != null && rec.obj !== onlyObj) return;
      var mesh = meshOf(rec.obj);
      var relative = matMultiply(worlds3[rec.b], inverseAffine(worlds3[rec.a]));
      /* The retail joint writer copies the neighboring rigid vertices
         into the joint's seam vertices before bending the interior;
         without this copy those vertices keep their raw authored
         values and every DOA3 joint renders distorted. */
      var seamSrc = self.seams && self.seams[k];
      if (seamSrc) mesh = copyJointSeams(mesh, seamSrc, rigidByObj, relative);
      var bent = bendJoint(mesh, rec.frame, rec.targets, relative, false);
      rigid(rec.obj, bent, worlds3[rec.a]);
    });
    /* Hair direct parts and head layer draws, appended after the body
       draws as in doa3_object.body_glb's hair arguments. */
    if (sim && this.hair) {
      this.hair.directParts.forEach(function (part, i) {
        var parent = part[0], obj = part[1];
        var matrix = (sim.rigidMats && sim.rigidMats[i]) || null;
        if (!matrix) {
          /* Separate-draw vertex strands emit positions relative to
             the strand root (KasumiHair.step's zero origin); body_glb
             anchors such a part by translating the parent world to
             the root recorded for it (its draw_offsets entry). Without
             the translation the part hangs off the bone origin and
             swings around the wrong pivot. */
          matrix = worlds3[parent].slice();
          var root = part[2];
          if (root) {
            var t = jxyz(matrix, root, true);
            matrix[12] = t[0]; matrix[13] = t[1]; matrix[14] = t[2];
          }
        }
        rigid(obj, meshOf(obj), matrix);
      });
      var layered = {};
      parts.forEach(function (pt) { layered[pt.obj] = true; });
      hairLayerDraws(cat).forEach(function (layer) {
        if (layered[layer[1]]) return;
        rigid(layer[1], meshOf(layer[1]), worlds3[layer[0]]);
      });
    }
  }
  return parts;
};
/* Body-strand de-penetration, applied to the baked parts of every
   fighting frame (both titles). Some costumes hang pieces from the
   chest on body strands — DOA2U Helena's hel05 / hel07 gold chest
   cords (objects 9 and 24) are the measured case: the strand
   solver's contacts do not keep them out of the torso, and at
   motion 603 they sit inside the body for most of the motion
   (measured on the real ISO, ray-parity test: at the reported
   frame 101, 73 and 69 of each cord's 160 unique vertices inside,
   up to 0.043 m deep; obj 24 already has 52 inside at frame 0).
   The same costume in DOA3 (hik01) carries the cords as cloth
   objects instead — DOA2U's data has no cloth record for them
   (Disc2Skirt.forActor returns no entry), so there is no original
   solver to switch to; and the viewer's own DOA3 cloth pass does
   not keep hik01's cords out either (measured: 67 of 149 vertices
   of obj 25 inside at frame 0). So the viewer projects cord-like
   strand objects' vertices out of the posed body after the bake
   (the gate at the head of fightingStrandDepenetrate admits only
   long thin vertex chains — garments a strand merely accents are
   never touched), the
   same treatment as the NGB sheets: only vertices at least 0.002 m
   inside move, onto the nearest body surface plus a 0.0025 m lift,
   up to three passes; every other part and every outside vertex
   is untouched, so costumes without body strands and clean frames
   bake byte-identically. Coincident vertices are de-duplicated by
   position inside the pass (they must move together or the mesh
   tears) and the normals around a moved vertex are re-accumulated
   smoothly from the final positions.
   The body surface is built from the parts' REAL triangles (each
   mesh's subset index lists — the faces emitMesh writes to the
   GLB). An earlier version of this pass read the surface off
   consecutive position triples, but fighting parts are indexed
   meshes (positions is a vertex list), so that surface was a
   phantom: its walls sat between the real ones, and whole classes
   of penetration against the rendered surface were invisible to
   the inside test — measured on the real ISO at hel07 motion 605
   frame 116, the phantom surface read the frame clean while the
   real surface keeps 64 of obj 9's unique vertices inside
   (sd < -0.002) and 107 of its 312 triangles crossing body
   triangles (obj 24: 4 inside, 33 crossing). The same phantom
   surface is why earlier fixes verified clean on motions 603 /
   605 yet the cords still pierced the body on device in other
   motions (and, at the triangle level, in 603 / 605 too). A
   triangle-crossing stage follows the vertex stages: a cord
   triangle can slice a body surface while all three of its
   vertices read outside (a chord cutting a bulge, an edge
   crossing a fold), which no vertex test can see; crossing
   triangles are pushed out along the crossed surface's normal,
   sampled at the triangle's centroid and edge midpoints. */
var FIGHT_STRAND_INSIDE = -0.002;
/* A crossing push may only land a vertex near a body surface
   (within this distance of its nearest wall). The bound is what
   keeps the crossing cycles stable: a push computed from a
   stretched triangle otherwise lands its vertices in open space,
   the stretched triangles "cross" yet more surface, and the
   feedback runs away — measured at hel07's idle frame, where
   the cycles pushed one cord's vertices step by step until the
   part spanned 27 m. A vertex pinned to the surface can still
   travel any total distance ALONG it, which is what unwinding
   a threaded cord needs (motion 72's flip buries vertices only
   ~0.07 m deep, yet freeing them takes more than 0.08 m of
   cumulative travel along the torso — a total-displacement cap
   measured there stalls with dozens of crossings left). */
var FIGHT_STRAND_LAND_DIST = 0.08;
function fightingPosKey(v) {
  return Math.round(v[0] * 1e5) + "," + Math.round(v[1] * 1e5) + "," + Math.round(v[2] * 1e5);
}
/* Oriented (PCA) spans of a point set: the extents along the
   principal axes, longest first. A cord swung diagonal or curved
   inflates its world-axis bounding box — measured on hel07, the
   cords' axis spans reach 0.37 / 0.23 / 0.08 m at frames where
   their oriented spans are 0.37 / 0.04 / 0.03 m — so the gate
   below reads the shape in its own frame, not the world's. */
function fightingOrientedSpans(points) {
  var n = points.length;
  var mean = [0, 0, 0];
  points.forEach(function (p) { mean[0] += p[0]; mean[1] += p[1]; mean[2] += p[2]; });
  mean = nScale(mean, 1 / n);
  var cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  points.forEach(function (p) {
    var d = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
    for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) cov[i][j] += d[i] * d[j] / n;
  });
  /* Jacobi eigenvalue decomposition of the symmetric covariance. */
  var a = cov.map(function (row) { return row.slice(); });
  var v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (var sweep = 0; sweep < 12; sweep++) {
    var off = Math.sqrt(a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2]);
    if (off < 1e-14) break;
    [[0, 1], [0, 2], [1, 2]].forEach(function (pq) {
      var p = pq[0], q = pq[1];
      if (Math.abs(a[p][q]) < 1e-15) return;
      var theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
      var c = Math.cos(theta), s = Math.sin(theta), k, x, y;
      for (k = 0; k < 3; k++) { x = a[k][p]; y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (k = 0; k < 3; k++) { x = a[p][k]; y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (k = 0; k < 3; k++) { x = v[k][p]; y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    });
  }
  var spans = [0, 1, 2].map(function (k) {
    var ax = [v[0][k], v[1][k], v[2][k]];
    var mn = Infinity, mx = -Infinity;
    points.forEach(function (p) {
      var d = (p[0] - mean[0]) * ax[0] + (p[1] - mean[1]) * ax[1] + (p[2] - mean[2]) * ax[2];
      if (d < mn) mn = d; if (d > mx) mx = d;
    });
    return mx - mn;
  });
  return spans.sort(function (x, y) { return y - x; });
}
/* The real triangles of a posed part: its mesh's subset index
   lists (the same faces emitMesh writes to the GLB), with the
   posed vertex normals at the same indices. Falls back to
   consecutive position triples for a part that carries no mesh. */
function fightingPartFaces(part, cb) {
  var pos = part.positions, nor = part.normals;
  var subsets = part.mesh && part.mesh.subsets;
  if (subsets && subsets.length) {
    subsets.forEach(function (sub) {
      var faces = sub[1];
      for (var k = 0; k + 2 < faces.length; k += 3) {
        var ia = faces[k], ib = faces[k + 1], ic = faces[k + 2];
        var a = pos[ia], b = pos[ib], c = pos[ic];
        if (!a || !b || !c) continue;
        cb(a, b, c, nor ? nor[ia] : null, nor ? nor[ib] : null, nor ? nor[ic] : null);
      }
    });
    return;
  }
  for (var i = 0; i + 2 < pos.length; i += 3) {
    cb(pos[i], pos[i + 1], pos[i + 2], nor ? nor[i] : null, nor ? nor[i + 1] : null, nor ? nor[i + 2] : null);
  }
}
/* Segment (p, q) pierces triangle (a, b, c) strictly between its
   endpoints — the edge test the crossing stage is built from. */
function fightingSegTri(p, q, a, b, c) {
  var d = nSub(q, p), e1 = nSub(b, a), e2 = nSub(c, a);
  var pv = nCross(d, e2);
  var det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
  if (Math.abs(det) < 1e-12) return false;
  var inv = 1 / det;
  var tv = nSub(p, a);
  var u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) * inv;
  if (u < -1e-9 || u > 1 + 1e-9) return false;
  var qv = nCross(tv, e1);
  var v = (d[0] * qv[0] + d[1] * qv[1] + d[2] * qv[2]) * inv;
  if (v < -1e-9 || u + v > 1 + 1e-9) return false;
  var t = (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) * inv;
  return t > 1e-9 && t < 1 - 1e-9;
}
/* Two triangles intersect when an edge of either pierces the
   other (coplanar / shared-edge contact reads as no crossing,
   which is what a cord resting on the surface produces). */
function fightingTriTri(t1, t2) {
  var e1 = [[t1[0], t1[1]], [t1[1], t1[2]], [t1[2], t1[0]]];
  var e2 = [[t2[0], t2[1]], [t2[1], t2[2]], [t2[2], t2[0]]];
  for (var i = 0; i < 3; i++) if (fightingSegTri(e1[i][0], e1[i][1], t2[0], t2[1], t2[2])) return true;
  for (var j = 0; j < 3; j++) if (fightingSegTri(e2[j][0], e2[j][1], t1[0], t1[1], t1[2])) return true;
  return false;
}
/* Result-identical accelerated twin of ngbNearestSurface for the
   depenetration pass below: the pass sets cand.reach = 1e9, so the
   original's bbox gate never prunes and every query pays a full
   closest-point computation for every candidate triangle (~3.5k
   triangles, thousands of queries per bake — measured 0.21 ms per
   query, ~1 s per bake frame, against 0.13 s for the whole bake
   before this pass used the real surface). This twin computes the
   face normal first (cheap), determines the query's tier, and
   skips a triangle whose bbox's closest possible distance already
   exceeds that tier's current best by a safe margin — such a
   triangle's exact distance cannot win, so the returned record is
   the same one the original search returns (same tiering, same
   first-wins tie handling, same non-finite skip, same normal
   interpolation). Only the pass uses it; every other caller keeps
   ngbNearestSurface. */
function fightingNearestSurface(p, tris, dir) {
  var best = null, bestSide = null;
  var hit = [0, 0, 0, 0, 0, 0];
  for (var i = 0; i < tris.idx.length; i += 3) {
    var ia = tris.idx[i], ib = tris.idx[i + 1], ic = tris.idx[i + 2];
    var a = tris.pos[ia], b = tris.pos[ib], c = tris.pos[ic];
    if (!a || !b || !c) continue;
    var fx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    var fy = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    var fz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    var facing = true;
    if (dir) {
      var fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
      facing = fl > 1e-12 && (fx * dir[0] + fy * dir[1] + fz * dir[2]) / fl > 0.5;
    }
    var tierBest = facing ? best : bestSide;
    if (tierBest) {
      var bb = tris.bb[i / 3];
      var gx = p[0] < bb[0] ? bb[0] - p[0] : (p[0] > bb[3] ? p[0] - bb[3] : 0);
      var gy = p[1] < bb[1] ? bb[1] - p[1] : (p[1] > bb[4] ? p[1] - bb[4] : 0);
      var gz = p[2] < bb[2] ? bb[2] - p[2] : (p[2] > bb[5] ? p[2] - bb[5] : 0);
      var lb = gx * gx + gy * gy + gz * gz;
      var bd = tierBest.dist;
      if (lb > bd * bd + bd * bd * 1e-6 + 1e-15) continue;
    }
    ngbClosestOnTri(p[0], p[1], p[2], a, b, c, hit);
    if (!isFinite(hit[0]) || !isFinite(hit[1]) || !isFinite(hit[2])) continue;
    var dx = p[0] - hit[0], dy = p[1] - hit[1], dz = p[2] - hit[2];
    var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (facing ? (best && dist >= best.dist) : (bestSide && dist >= bestSide.dist)) continue;
    var nx, ny, nz;
    if (tris.nor) {
      var na = tris.nor[ia], nb = tris.nor[ib], nc = tris.nor[ic];
      nx = na[0] * hit[3] + nb[0] * hit[4] + nc[0] * hit[5];
      ny = na[1] * hit[3] + nb[1] * hit[4] + nc[1] * hit[5];
      nz = na[2] * hit[3] + nb[2] * hit[4] + nc[2] * hit[5];
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (nl < 1e-12) { nx = fx; ny = fy; nz = fz; nl = Math.sqrt(nx * nx + ny * ny + nz * nz); }
      if (nl < 1e-12) { nx = 0; ny = 0; nz = -1; nl = 1; }
      nx /= nl; ny /= nl; nz /= nl;
    } else {
      var fl2 = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (fl2 < 1e-12) { nx = 0; ny = 0; nz = -1; } else { nx = fx / fl2; ny = fy / fl2; nz = fz / fl2; }
    }
    var rec = { dist: dist, sd: dx * nx + dy * ny + dz * nz,
      point: [hit[0], hit[1], hit[2]], normal: [nx, ny, nz] };
    if (facing) best = rec; else bestSide = rec;
  }
  return best || bestSide;
}
function fightingStrandDepenetrate(session, parts) {
  if (session._strandTargets === undefined) session._strandTargets = [];
  if (!session._strandTargets.length) {
    /* Gate: only a genuinely cord-like strand object qualifies —
       a real vertex chain (100-800 unique vertices) whose shape,
       read along its own principal axes, is one long axis
       (0.25-0.50 m) with a thin cross-section (<= 0.12 m by
       <= 0.075 m). The previous gate read WORLD-axis spans off
       the session's first baked frame and locked its verdict in
       for the whole session: the verdict depended on that frame's
       pose (a swung cord's axis box thickens past the limits), so
       unless the first bake happened to be a hanging-straight
       frame — motion 603 tick 0 was the only opener measured to
       pass — the cords were never projected at all, in any motion
       (the on-device report: hel07 motion 605 frame 116 still
       penetrated, while a 603-first session measured clean).
       Oriented spans pass the cords at every measured frame of
       motions 603 and 605 (worst 0.374 / 0.106 / 0.068 m), and
       the gate is re-evaluated on later bakes while it has
       admitted nothing, so no single frame's pose can lock the
       cords out again. The rejects stay rejected with margin:
       Kasumi's strand-driven top (1431 unique vertices, oriented
       spans 0.60 / 0.54 / 0.30 m), her straps (<= 93 unique
       vertices, up to 0.59 m long) and tags (27 unique vertices),
       and DOA3 hik01's strand-driven garment mesh (0.60 / 0.31 /
       0.24 m, 5382 soup vertices) — a garment a strand merely
       accents is posed by its skinning and must not be projected. */
    var candObjs = {};
    (session._strandObjs || []).forEach(function (o) { candObjs[o] = true; });
    parts.forEach(function (part) {
      if (!candObjs[part.obj]) return;
      var seen = {}, pts = [];
      part.positions.forEach(function (v) {
        var key = fightingPosKey(v);
        if (!seen[key]) { seen[key] = true; pts.push(v); }
      });
      if (pts.length < 100 || pts.length > 800) return;
      var spans = fightingOrientedSpans(pts);
      if (spans[0] >= 0.25 && spans[0] <= 0.50 && spans[1] <= 0.12 && spans[2] <= 0.075)
        session._strandTargets.push(part.obj);
    });
  }
  var targets = session._strandTargets;
  if (!targets.length) return;
  var tset = {};
  targets.forEach(function (o) { tset[o] = true; });
  var tparts = parts.filter(function (p) { return tset[p.obj]; });
  if (!tparts.length) return;
  /* Helena's DOA2U chest cords (hel05 / hel07) do not run the
     solver below at all — see helGravityDrape. Per the user's
     decision (2026-12-12), the heavy penetration solve is
     dropped for these two outfits in favour of a plain gravity
     drape: root fixed, lengths kept, everything hangs straight
     down, no body readings of any kind. Full non-penetration
     is explicitly NOT a goal there any more; a natural look
     and ordinary playback speed are. Every other costume
     keeps the solver unchanged. */
  var helDrape = !!(session.ultimate && (session.stem === "hel05" || session.stem === "hel07"));
  if (!helDrape) {
  var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  var centroid = [0, 0, 0], nVerts = 0;
  parts.forEach(function (part) {
    part.positions.forEach(function (v) {
      centroid[0] += v[0]; centroid[1] += v[1]; centroid[2] += v[2]; nVerts++;
    });
  });
  tparts.forEach(function (part) {
    part.positions.forEach(function (v) {
      for (var a = 0; a < 3; a++) { if (v[a] < mn[a]) mn[a] = v[a]; if (v[a] > mx[a]) mx[a] = v[a]; }
    });
  });
  for (var a = 0; a < 3; a++) { mn[a] -= 0.06; mx[a] += 0.06; }
  if (nVerts) centroid = nScale(centroid, 1 / nVerts);
  var candPos = [], candNor = [], candIdx = [];
  parts.forEach(function (part) {
    if (tset[part.obj]) return;
    fightingPartFaces(part, function (a, b, c, na, nb, nc) {
      if (Math.max(a[0], b[0], c[0]) < mn[0] || Math.min(a[0], b[0], c[0]) > mx[0] ||
          Math.max(a[1], b[1], c[1]) < mn[1] || Math.min(a[1], b[1], c[1]) > mx[1] ||
          Math.max(a[2], b[2], c[2]) < mn[2] || Math.min(a[2], b[2], c[2]) > mx[2]) return;
      var base = candPos.length;
      candPos.push(a, b, c);
      if (na && nb && nc) candNor.push(na, nb, nc);
      candIdx.push(base, base + 1, base + 2);
    });
  });
  if (!helDrape && !candIdx.length) return;
  var cand = ngbTriSet(candPos, candNor.length === candPos.length ? candNor : null, candIdx);
  cand.reach = 1e9;
  /* Uniform grid over the candidate triangles, built once per
     pass: the crossing stage and the score below used to test
     every cord triangle against every candidate (~2.6M bbox
     rejections per round, up to 48 rounds — the bulk of the
     multi-second bakes measured on hel05 / hel07, avg 1.2-1.9 s
     per frame against ~0.15 s for an outfit the gate does not
     admit). The grid only narrows WHICH triangles get the exact
     test; every test itself is unchanged, so the stages make the
     same decisions as the full scan. Oversized triangles (a big
     dress panel spanning many cells) go on a side list that every
     query checks. */
  var candGridCell = 0.03;
  var candGridDims = [0, 1, 2].map(function (a) {
    return Math.max(1, Math.ceil((mx[a] - mn[a]) / candGridCell));
  });
  var candGrid = {};
  var candBig = [];
  var candStamp = new Int32Array(cand.idx.length / 3);
  var candQueryStamp = 0;
  for (var cgi = 0; cgi < cand.idx.length / 3; cgi++) {
    var cbb = cand.bb[cgi];
    var glo = [0, 0, 0], ghi = [0, 0, 0], gcells = 1;
    for (var ca = 0; ca < 3; ca++) {
      glo[ca] = Math.max(0, Math.floor((cbb[ca] - mn[ca]) / candGridCell));
      ghi[ca] = Math.min(candGridDims[ca] - 1, Math.floor((cbb[ca + 3] - mn[ca]) / candGridCell));
      gcells *= ghi[ca] - glo[ca] + 1;
    }
    if (gcells > 216) { candBig.push(cgi); continue; }
    for (var gx = glo[0]; gx <= ghi[0]; gx++)
      for (var gy = glo[1]; gy <= ghi[1]; gy++)
        for (var gz = glo[2]; gz <= ghi[2]; gz++) {
          var gk = gx + candGridDims[0] * (gy + candGridDims[1] * gz);
          (candGrid[gk] = candGrid[gk] || []).push(cgi);
        }
  }
  }
  /* Visit each candidate triangle whose cells overlap the query
     box (plus the oversized list), at most once per query; the
     callback may return true to stop early. */
  function candEachNear(tmn2, tmx2, cb) {
    candQueryStamp++;
    var qlo = [0, 0, 0], qhi = [0, 0, 0], qa;
    for (qa = 0; qa < 3; qa++) {
      qlo[qa] = Math.max(0, Math.floor((tmn2[qa] - mn[qa]) / candGridCell));
      qhi[qa] = Math.min(candGridDims[qa] - 1, Math.floor((tmx2[qa] - mn[qa]) / candGridCell));
    }
    var stop = false, bi, cell, ci2, ti;
    for (bi = 0; bi < candBig.length && !stop; bi++) {
      ti = candBig[bi];
      if (candStamp[ti] === candQueryStamp) continue;
      candStamp[ti] = candQueryStamp;
      if (cb(ti)) stop = true;
    }
    for (var qx = qlo[0]; qx <= qhi[0] && !stop; qx++)
      for (var qy = qlo[1]; qy <= qhi[1] && !stop; qy++)
        for (var qz = qlo[2]; qz <= qhi[2] && !stop; qz++) {
          cell = candGrid[qx + candGridDims[0] * (qy + candGridDims[1] * qz)];
          if (!cell) continue;
          for (ci2 = 0; ci2 < cell.length; ci2++) {
            ti = cell[ci2];
            if (candStamp[ti] === candQueryStamp) continue;
            candStamp[ti] = candQueryStamp;
            if (cb(ti)) { stop = true; break; }
          }
        }
    return stop;
  }
  var movedKeys = {};
  /* Particle system over the stage-entry (raw drape) state —
     unique vertices, mesh edges, entry edge lengths — shared
     by the pass's two treatments. Which treatment runs is a
     costume property, decided once at the top of this pass:
     Helena's DOA2U chest cords (hel05 / hel07) take the
     gravity drape (helGravityDrape below): the heavy staged
     solver the pass used to run — pointwise projections, an
     escape stage, triangle-crossing cycles, a budgeted
     particle resolve — made exactly those two outfits bake
     several times slower than every other outfit on device,
     and the user chose to drop the solve for them entirely
     rather than keep paying for it: root fixed, lengths
     kept, straight down, no body readings, no
     non-penetration promise. The gate's other admitted
     costumes (DOA3 Kasumi's skirt panels, DOA3 Tina outfit
     3) keep a conservative solve in the shipped pass's
     character — verified escapes, crossed-wall pushes,
     distance relaxation, per-vertex travel capped at 6 cm,
     do-no-harm arbitration — because their shipped behaviour
     was a light touch (a single buried panel vertex freed,
     6.4 cm of travel at the measured frame) and nothing
     about them was ever slow. Every reading either
     treatment makes goes through the candidate grid; there
     is no full-surface scan and no wall-clock budget
     anywhere in the pass. */
  var pIndex = {}, pPos = [], pRows = [], rowPart = [];
  tparts.forEach(function (part, pi) {
    var rows = [];
    part.positions.forEach(function (v, i) {
      var k = part.obj + "|" + fightingPosKey(v);
      var id = pIndex[k];
      if (id === undefined) {
        id = pPos.length;
        pIndex[k] = id;
        pPos.push([v[0], v[1], v[2]]);
        pRows.push([]);
      }
      pRows[id].push([pi, i]);
      rows.push(id);
    });
    rowPart.push(rows);
  });
  var nP = pPos.length;
  var pEntry = pPos.map(function (p) { return [p[0], p[1], p[2]]; });
  /* Face list per target part as particle-id triples (subset
     indices where the mesh carries them, consecutive triples
     otherwise — the same fallback fightingPartFaces uses). */
  var partTris = tparts.map(function (part, pi) {
    var rows = rowPart[pi], tris = [];
    if (part.mesh && part.mesh.subsets && part.mesh.subsets.length) {
      part.mesh.subsets.forEach(function (sb) {
        var f = sb[1];
        for (var k = 0; k + 2 < f.length; k += 3)
          tris.push([rows[f[k]], rows[f[k + 1]], rows[f[k + 2]]]);
      });
    } else {
      for (var i = 0; i + 2 < rows.length; i += 3)
        tris.push([rows[i], rows[i + 1], rows[i + 2]]);
    }
    return tris;
  });
  var edgeSeen = {}, edges = [];
  partTris.forEach(function (tris) {
    tris.forEach(function (tri) {
      for (var e = 0; e < 3; e++) {
        var u = tri[e], w = tri[(e + 1) % 3];
        if (u === w || u === undefined || w === undefined) continue;
        var ek = u < w ? u + "_" + w : w + "_" + u;
        if (edgeSeen[ek]) continue;
        edgeSeen[ek] = true;
        var d = nSub(pEntry[u], pEntry[w]);
        edges.push([u, w, Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2])]);
      }
    });
  });
  /* Adjacency for cluster building and cheap measurements. */
  var pAdj = pPos.map(function () { return []; });
  edges.forEach(function (e) { pAdj[e[0]].push(e[1]); pAdj[e[1]].push(e[0]); });
  function writeBack() {
    for (var id = 0; id < nP; id++) {
      var p = pPos[id], rows = pRows[id];
      for (var r = 0; r < rows.length; r++)
        tparts[rows[r][0]].positions[rows[r][1]] = p;
    }
  }
  /* Every reading the solver makes lives inside the candidate
     box (the cords' entry box plus margin); a particle that
     leaves it becomes unmeasurable, so positions are clamped
     back into the box before every measurement. */
  function clampToBox() {
    for (var id = 0; id < nP; id++) {
      var p = pPos[id];
      for (var a = 0; a < 3; a++) {
        if (p[a] < mn[a]) p[a] = mn[a];
        else if (p[a] > mx[a]) p[a] = mx[a];
      }
    }
  }
  /* Exact nearest-surface readings through the candidate grid
     (expanding cell rings, capped at 0.09 m — every reading the
     solver acts on is capped at 0.06 m). Same closest point,
     same interpolated normal, same signed distance as the
     pass's untiered full search — only the lookup differs, and
     the lookup is what the old stages spent their time on. */
  var gridMemo = {};
  var gridHit = [0, 0, 0, 0, 0, 0];
  function gridNearest(p) {
    var key = fightingPosKey(p);
    var memo = gridMemo[key];
    if (memo !== undefined) return memo;
    var cx = Math.max(0, Math.min(candGridDims[0] - 1, Math.floor((p[0] - mn[0]) / candGridCell)));
    var cy = Math.max(0, Math.min(candGridDims[1] - 1, Math.floor((p[1] - mn[1]) / candGridCell)));
    var cz = Math.max(0, Math.min(candGridDims[2] - 1, Math.floor((p[2] - mn[2]) / candGridCell)));
    var best = null;
    var stampMark = ++candQueryStamp;
    function testTri(ti) {
      if (candStamp[ti] === stampMark) return;
      candStamp[ti] = stampMark;
      var ia = cand.idx[ti * 3], ib = cand.idx[ti * 3 + 1], ic = cand.idx[ti * 3 + 2];
      var a = cand.pos[ia], b = cand.pos[ib], c = cand.pos[ic];
      if (!a || !b || !c) return;
      if (best) {
        var bb = cand.bb[ti];
        var gx = p[0] < bb[0] ? bb[0] - p[0] : (p[0] > bb[3] ? p[0] - bb[3] : 0);
        var gy = p[1] < bb[1] ? bb[1] - p[1] : (p[1] > bb[4] ? p[1] - bb[4] : 0);
        var gz = p[2] < bb[2] ? bb[2] - p[2] : (p[2] > bb[5] ? p[2] - bb[5] : 0);
        var lb = gx * gx + gy * gy + gz * gz;
        if (lb > best.dist * best.dist * 1.000001 + 1e-15) return;
      }
      ngbClosestOnTri(p[0], p[1], p[2], a, b, c, gridHit);
      if (!isFinite(gridHit[0]) || !isFinite(gridHit[1]) || !isFinite(gridHit[2])) return;
      var dx = p[0] - gridHit[0], dy = p[1] - gridHit[1], dz = p[2] - gridHit[2];
      var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (best && dist >= best.dist) return;
      var nx, ny, nz;
      if (cand.nor) {
        var na = cand.nor[ia], nb = cand.nor[ib], nc = cand.nor[ic];
        nx = na[0] * gridHit[3] + nb[0] * gridHit[4] + nc[0] * gridHit[5];
        ny = na[1] * gridHit[3] + nb[1] * gridHit[4] + nc[1] * gridHit[5];
        nz = na[2] * gridHit[3] + nb[2] * gridHit[4] + nc[2] * gridHit[5];
        var nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (nl < 1e-12) {
          var fn = nCross(nSub(b, a), nSub(c, a));
          nx = fn[0]; ny = fn[1]; nz = fn[2]; nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
        }
        if (nl < 1e-12) { nx = 0; ny = 0; nz = -1; nl = 1; }
        nx /= nl; ny /= nl; nz /= nl;
      } else {
        var fn2 = nCross(nSub(b, a), nSub(c, a));
        var fl = Math.sqrt(fn2[0] * fn2[0] + fn2[1] * fn2[1] + fn2[2] * fn2[2]);
        if (fl < 1e-12) { nx = 0; ny = 0; nz = -1; } else { nx = fn2[0] / fl; ny = fn2[1] / fl; nz = fn2[2] / fl; }
      }
      best = { dist: dist, sd: dx * nx + dy * ny + dz * nz,
        point: [gridHit[0], gridHit[1], gridHit[2]], normal: [nx, ny, nz] };
    }
    candBig.forEach(testTri);
    var maxRing = Math.max(candGridDims[0], candGridDims[1], candGridDims[2]);
    for (var r = 0; r <= maxRing; r++) {
      for (var ox = -r; ox <= r; ox++)
        for (var oy = -r; oy <= r; oy++)
          for (var oz = -r; oz <= r; oz++) {
            if (Math.max(Math.abs(ox), Math.abs(oy), Math.abs(oz)) !== r) continue;
            var gx2 = cx + ox, gy2 = cy + oy, gz2 = cz + oz;
            if (gx2 < 0 || gy2 < 0 || gz2 < 0 || gx2 >= candGridDims[0] || gy2 >= candGridDims[1] || gz2 >= candGridDims[2]) continue;
            var cell = candGrid[gx2 + candGridDims[0] * (gy2 + candGridDims[1] * gz2)];
            if (!cell) continue;
            for (var li = 0; li < cell.length; li++) testTri(cell[li]);
          }
      if (best && best.dist < r * candGridCell) break;
      if (r * candGridCell > 0.09) break;
    }
    if (best && best.dist > 0.09) best = null;
    gridMemo[key] = best;
    return best;
  }
  /* Parity surface: every non-target part's real triangles —
     the FULL body surface, unboxed. An earlier version boxed
     the surface ±0.44 m around the cords and walked the ray's
     cells by sampling points along it; both choices made the
     pass's parity disagree with an exact cast over the real
     surface (rays cross body parts far outside the box, and a
     sampled walk skips cells the ray only clips, missing the
     small triangles registered there — measured at hel07
     motion 603 frame 101: the shipped measure read parity
     clean while an exact cast over the full surface found 10
     cord vertices inside). The surface is therefore complete
     and the walk below is an exact voxel traversal. Built
     lazily on first use: a frame whose residue the signed test
     fully explains never pays for it. */
  var parBuilt = false;
  var parPos = [], parIdx = [], parN = 0;
  var parCell = 0.075;
  var parMn = [0, 0, 0], parMx = [0, 0, 0], parDims = [1, 1, 1];
  var parGrid = {}, parBig = [], parStamp = new Int32Array(0), parQueryStamp = 0, parBb = [];
  function buildParity() {
    parBuilt = true;
    parPos = []; parIdx = [];
    parts.forEach(function (part) {
      if (tset[part.obj]) return;
      fightingPartFaces(part, function (a, b, c) {
        var base = parPos.length;
        parPos.push(a, b, c);
        parIdx.push(base, base + 1, base + 2);
      });
    });
    parN = parIdx.length / 3;
    parMn = [Infinity, Infinity, Infinity]; parMx = [-Infinity, -Infinity, -Infinity];
    parPos.forEach(function (v) {
      for (var a = 0; a < 3; a++) {
        if (v[a] < parMn[a]) parMn[a] = v[a];
        if (v[a] > parMx[a]) parMx[a] = v[a];
      }
    });
    parDims = [0, 1, 2].map(function (a) {
      return Math.max(1, Math.ceil((parMx[a] - parMn[a]) / parCell));
    });
    parGrid = {}; parBig = [];
    parStamp = new Int32Array(parN);
    parBb = [];
    for (var pti = 0; pti < parN; pti++) {
      var pa = parPos[parIdx[pti * 3]], pb = parPos[parIdx[pti * 3 + 1]], pc = parPos[parIdx[pti * 3 + 2]];
      var pbb = [Math.min(pa[0], pb[0], pc[0]), Math.min(pa[1], pb[1], pc[1]), Math.min(pa[2], pb[2], pc[2]),
                 Math.max(pa[0], pb[0], pc[0]), Math.max(pa[1], pb[1], pc[1]), Math.max(pa[2], pb[2], pc[2])];
      parBb.push(pbb);
      var plo = [0, 0, 0], phi = [0, 0, 0], pcells = 1;
      for (var pa2 = 0; pa2 < 3; pa2++) {
        plo[pa2] = Math.max(0, Math.floor((pbb[pa2] - parMn[pa2]) / parCell));
        phi[pa2] = Math.min(parDims[pa2] - 1, Math.floor((pbb[pa2 + 3] - parMn[pa2]) / parCell));
        pcells *= phi[pa2] - plo[pa2] + 1;
      }
      if (pcells > 216) { parBig.push(pti); continue; }
      for (var px = plo[0]; px <= phi[0]; px++)
        for (var py = plo[1]; py <= phi[1]; py++)
          for (var pz = plo[2]; pz <= phi[2]; pz++) {
            var pk = px + parDims[0] * (py + parDims[1] * pz);
            (parGrid[pk] = parGrid[pk] || []).push(pti);
          }
    }
  }
  function parSegTriT(p, q, a, b, c) {
    var d = nSub(q, p), e1 = nSub(b, a), e2 = nSub(c, a);
    var pv = nCross(d, e2);
    var det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
    if (Math.abs(det) < 1e-12) return -1;
    var inv = 1 / det;
    var tv = nSub(p, a);
    var u = (tv[0] * pv[0] + tv[1] * pv[1] + tv[2] * pv[2]) * inv;
    if (u < -1e-9 || u > 1 + 1e-9) return -1;
    var qv = nCross(tv, e1);
    var v = (d[0] * qv[0] + d[1] * qv[1] + d[2] * qv[2]) * inv;
    if (v < -1e-9 || u + v > 1 + 1e-9) return -1;
    var t = (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) * inv;
    return t > 1e-9 && t < 1 - 1e-9 ? t : -1;
  }
  /* Walk every grid cell the segment passes through (exact
     voxel traversal, Amanatides–Woo), applying cb(triIndex,
     triVerts) to every parity triangle registered in them.
     The sampled walk this replaces stepped along the segment
     and visited only the cells its sample points landed in,
     which skips cells the segment merely clips — and with
     them any small triangle registered only there, flipping
     a crossing count's parity. */
  function parEachAlong(p, q, cb) {
    if (!parBuilt) buildParity();
    if (!parN) return false;
    parQueryStamp++;
    var stop = false, si, li;
    function visit(ti2) {
      if (stop || parStamp[ti2] === parQueryStamp) return;
      parStamp[ti2] = parQueryStamp;
      var ia = parIdx[ti2 * 3], ib = parIdx[ti2 * 3 + 1], ic = parIdx[ti2 * 3 + 2];
      if (cb(ti2, [parPos[ia], parPos[ib], parPos[ic]])) stop = true;
    }
    for (si = 0; si < parBig.length && !stop; si++) visit(parBig[si]);
    if (stop) return true;
    var d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    /* Clip the segment against the grid's bounding box. */
    var t0 = 0, t1 = 1, ax;
    for (ax = 0; ax < 3; ax++) {
      if (Math.abs(d[ax]) < 1e-12) {
        if (p[ax] < parMn[ax] || p[ax] > parMx[ax]) return false;
      } else {
        var ta = (parMn[ax] - p[ax]) / d[ax], tb = (parMx[ax] - p[ax]) / d[ax];
        if (ta > tb) { var tt = ta; ta = tb; tb = tt; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) return false;
      }
    }
    var cell = [0, 0, 0], step = [0, 0, 0], tMax = [0, 0, 0], tDelta = [0, 0, 0];
    for (ax = 0; ax < 3; ax++) {
      var start = p[ax] + d[ax] * t0;
      cell[ax] = Math.max(0, Math.min(parDims[ax] - 1, Math.floor((start - parMn[ax]) / parCell)));
      if (Math.abs(d[ax]) < 1e-12) { step[ax] = 0; tMax[ax] = Infinity; tDelta[ax] = Infinity; continue; }
      step[ax] = d[ax] > 0 ? 1 : -1;
      var boundary = parMn[ax] + (cell[ax] + (step[ax] > 0 ? 1 : 0)) * parCell;
      tMax[ax] = (boundary - p[ax]) / d[ax];
      tDelta[ax] = Math.abs(parCell / d[ax]);
    }
    var maxSteps = parDims[0] + parDims[1] + parDims[2] + 3;
    for (var guard = 0; guard < maxSteps && !stop; guard++) {
      var cellList = parGrid[cell[0] + parDims[0] * (cell[1] + parDims[1] * cell[2])];
      if (cellList) {
        for (li = 0; li < cellList.length && !stop; li++) visit(cellList[li]);
      }
      var axis = 0;
      if (tMax[1] < tMax[axis]) axis = 1;
      if (tMax[2] < tMax[axis]) axis = 2;
      if (tMax[axis] > t1 || !isFinite(tMax[axis])) break;
      cell[axis] += step[axis];
      tMax[axis] += tDelta[axis];
      if (cell[axis] < 0 || cell[axis] >= parDims[axis]) break;
    }
    return stop;
  }
  var PAR_DIRS = [[0, 1, 0], [1, 0, 0], [0, 0, 1]];
  function parInside(p) {
    if (!parBuilt) buildParity();
    if (!parN) return false;
    var odd = 0;
    for (var di = 0; di < PAR_DIRS.length; di++) {
      var dir = PAR_DIRS[di];
      var q = [p[0] + dir[0] * 3, p[1] + dir[1] * 3, p[2] + dir[2] * 3];
      var count = 0;
      parEachAlong(p, q, function (ti, tv) {
        if (parSegTriT(p, q, tv[0], tv[1], tv[2]) >= 0) count++;
        return false;
      });
      if (count % 2 === 1) odd++;
    }
    return odd >= 2;
  }
  /* Is a proposed landing outside? The signed reading decides,
     with parity as a guard — except when the landing hugs the
     wall it just crossed: parity over the open garment shells
     reads "inside" for points sitting ON a shell (one ray
     crossing more or less flips the vote), which would forbid
     ever exiting through the dress fabric, the exact wall the
     trapped sections sit under. A landing within 6 mm of a
     surface that reads signed-outside is on that surface, not
     inside the volume behind it. */
  function landingOk(q, permissive) {
    if (q[0] < mn[0] || q[0] > mx[0] || q[1] < mn[1] || q[1] > mx[1] || q[2] < mn[2] || q[2] > mx[2]) return false;
    var hq = gridNearest(q);
    if (hq && hq.sd < FIGHT_STRAND_INSIDE && hq.dist < 0.06) return false;
    if (!parInside(q)) return true;
    return !!(permissive && hq && hq.dist < 0.006);
  }
  function rayExit(p, permissive) {
    var dirs = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0]];
    for (var di = 0; di < dirs.length; di++) {
      var dir = dirs[di];
      var q = [p[0] + dir[0] * 3, p[1] + dir[1] * 3, p[2] + dir[2] * 3];
      var bestT = -1;
      parEachAlong(p, q, function (ti, tv) {
        var t = parSegTriT(p, q, tv[0], tv[1], tv[2]);
        if (t >= 0 && (bestT < 0 || t < bestT)) bestT = t;
        return false;
      });
      if (bestT < 0) continue;
      var dist = bestT * 3 + 0.005;
      var landing = [p[0] + dir[0] * dist, p[1] + dir[1] * dist, p[2] + dir[2] * dist];
      if (!landingOk(landing, permissive)) continue;
      return landing;
    }
    return null;
  }
  /* Residue measurement — the solver's single definition of
     bad. Crossings and deep crossings are read over every
     target triangle through the candidate grid; inside readings
     cover every particle on a full pass, and the bad cluster
     plus its edge neighbours on cheap passes (a vertex can only
     newly sink next to geometry that moved). Parity is checked
     on full passes for every vertex not RESTING on a surface:
     a vertex can sit inside a body volume while its nearest
     wall's tangent plane reads it outside (deep interior
     points, garment linings whose normals point into the
     volume), and only the ray test sees those. A vertex lying
     on a surface (nearest reading sd >= -0.002 within 2.5 mm)
     is exempt from the parity count even on thorough passes:
     over the body's open, layered shells the majority vote of
     a point sitting in the stack flips with sub-millimetre
     moves (measured at hel07 motion 603 frame 101, where the
     on-shell cord vertices read 11-15 crossings on the upward
     ray and a 3 mm lift along the normal flips some out and
     others in), so the vote says nothing about such a vertex —
     while a vertex hovering off the surface in the stack is
     counted and treated. With thorough=false the parity scan
     is limited to the bad cluster (the intermediate
     measurements); the entry and acceptance measurements pass
     thorough=true. */
  function measure(full, thorough) {
    writeBack();
    var cross = 0, deep = 0, badTris = [], badVerts = {};
    partTris.forEach(function (tris) {
      tris.forEach(function (ids) {
        var tri = [pPos[ids[0]], pPos[ids[1]], pPos[ids[2]]];
        if (!tri[0] || !tri[1] || !tri[2]) return;
        var tmn = [Math.min(tri[0][0], tri[1][0], tri[2][0]), Math.min(tri[0][1], tri[1][1], tri[2][1]), Math.min(tri[0][2], tri[1][2], tri[2][2])];
        var tmx = [Math.max(tri[0][0], tri[1][0], tri[2][0]), Math.max(tri[0][1], tri[1][1], tri[2][1]), Math.max(tri[0][2], tri[1][2], tri[2][2])];
        var wall = null;
        candEachNear(tmn, tmx, function (cti) {
          var bb = cand.bb[cti];
          if (bb[3] < tmn[0] || bb[0] > tmx[0] || bb[4] < tmn[1] || bb[1] > tmx[1] || bb[5] < tmn[2] || bb[2] > tmx[2]) return false;
          var ia = cand.idx[cti * 3], ib = cand.idx[cti * 3 + 1], ic = cand.idx[cti * 3 + 2];
          var bt = [cand.pos[ia], cand.pos[ib], cand.pos[ic]];
          if (fightingTriTri(tri, bt)) {
            wall = { v: bt, n: cand.nor ? [cand.nor[ia], cand.nor[ib], cand.nor[ic]] : null };
            return true;
          }
          return false;
        });
        if (!wall) return;
        cross++;
        var smps = [tri[0], tri[1], tri[2],
          [(tri[0][0] + tri[1][0] + tri[2][0]) / 3, (tri[0][1] + tri[1][1] + tri[2][1]) / 3, (tri[0][2] + tri[1][2] + tri[2][2]) / 3],
          [(tri[0][0] + tri[1][0]) / 2, (tri[0][1] + tri[1][1]) / 2, (tri[0][2] + tri[1][2]) / 2],
          [(tri[1][0] + tri[2][0]) / 2, (tri[1][1] + tri[2][1]) / 2, (tri[1][2] + tri[2][2]) / 2],
          [(tri[2][0] + tri[0][0]) / 2, (tri[2][1] + tri[0][1]) / 2, (tri[2][2] + tri[0][2]) / 2]];
        if (!full) smps = smps.slice(0, 4);
        var mnSd = Infinity;
        smps.forEach(function (sp) {
          var h = gridNearest(sp);
          if (h && h.dist < 0.06 && h.sd < mnSd) mnSd = h.sd;
        });
        if (mnSd < FIGHT_STRAND_INSIDE) deep++;
        badTris.push({ ids: ids, wall: wall });
        ids.forEach(function (id) { badVerts[id] = true; });
      });
    });
    var scanSet = badVerts;
    if (!full) {
      scanSet = {};
      Object.keys(badVerts).forEach(function (k) { scanSet[k] = true; });
      edges.forEach(function (e) {
        if (badVerts[e[0]]) scanSet[e[1]] = true;
        if (badVerts[e[1]]) scanSet[e[0]] = true;
      });
    }
    var sdIn = 0, parIn = 0, sdHits = {}, parVerts = [];
    var scanIds = full ? pPos.map(function (_, i) { return i; }) : Object.keys(scanSet).map(Number);
    scanIds.forEach(function (id) {
      var h = gridNearest(pPos[id]);
      if (h && h.sd < FIGHT_STRAND_INSIDE && h.dist < 0.06) {
        sdIn++;
        badVerts[id] = true;
        sdHits[id] = h;
      } else if (full && (thorough
                   ? !(h && h.sd >= -0.002 && h.dist <= 0.0025)
                   : (badVerts[id] && h && h.dist < 0.05)) &&
                 parInside(pPos[id])) {
        parIn++;
        parVerts.push(id);
        badVerts[id] = true;
      }
    });
    return { cross: cross, deep: deep, sdIn: sdIn, parIn: parIn,
      score: 2 * deep + cross + 2 * sdIn + parIn,
      badTris: badTris, badVerts: badVerts, sdHits: sdHits, parVerts: parVerts,
      exitCache: {} };
  }
  var hitArr = [0, 0, 0, 0, 0, 0];
  /* nUnit with a null fallback throws on a degenerate vector;
     the solver's derived directions (bisectors, cross products,
     averaged normals) can degenerate legitimately, so they go
     through this guard instead. */
  function unitOrNull(v) {
    var l = nLen(v);
    return l < 1e-6 ? null : nScale(v, 1 / l);
  }
  function clampStep(d) {
    var l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    if (l > 0.02) { var s = 0.02 / l; return [d[0] * s, d[1] * s, d[2] * s]; }
    return d;
  }
  /* The push one crossing triangle demands: the strongest of
     its vertices' readings against the wall it crosses (the
     closest point on that wall, read with the wall's own
     interpolated normal), at 0.6 strength. */
  function wallPushOf(bt2) {
    var wall = bt2.wall;
    var bestPush = null, bestMag = 0;
    bt2.ids.forEach(function (id) {
      var v = pPos[id];
      ngbClosestOnTri(v[0], v[1], v[2], wall.v[0], wall.v[1], wall.v[2], hitArr);
      if (!isFinite(hitArr[0]) || !isFinite(hitArr[1]) || !isFinite(hitArr[2])) return;
      if (hitArr[3] < -1e-6 || hitArr[4] < -1e-6 || hitArr[5] < -1e-6) return;
      var n = null;
      if (wall.n && wall.n[0] && wall.n[1] && wall.n[2]) {
        n = unitOrNull([
          wall.n[0][0] * hitArr[3] + wall.n[1][0] * hitArr[4] + wall.n[2][0] * hitArr[5],
          wall.n[0][1] * hitArr[3] + wall.n[1][1] * hitArr[4] + wall.n[2][1] * hitArr[5],
          wall.n[0][2] * hitArr[3] + wall.n[1][2] * hitArr[4] + wall.n[2][2] * hitArr[5]]);
      }
      if (!n) {
        n = unitOrNull(nCross(nSub(wall.v[1], wall.v[0]), nSub(wall.v[2], wall.v[0])));
        if (!n) return;
        var bc = [(wall.v[0][0] + wall.v[1][0] + wall.v[2][0]) / 3, (wall.v[0][1] + wall.v[1][1] + wall.v[2][1]) / 3, (wall.v[0][2] + wall.v[1][2] + wall.v[2][2]) / 3];
        var outward = nSub(bc, centroid);
        if (n[0] * outward[0] + n[1] * outward[1] + n[2] * outward[2] < 0) n = nScale(n, -1);
      }
      var sd = (v[0] - hitArr[0]) * n[0] + (v[1] - hitArr[1]) * n[1] + (v[2] - hitArr[2]) * n[2];
      if (sd >= NGB_SCARF_LIFT) return;
      var mag = NGB_SCARF_LIFT - sd;
      if (mag > bestMag) { bestMag = mag; bestPush = nScale(n, mag * 0.6); }
    });
    /* A chord crossing — an edge slicing a bulge while all
       three vertices read outside that wall — is invisible to
       the vertex readings above; the triangle's samples read
       against the same wall see it. */
    var triPts = [pPos[bt2.ids[0]], pPos[bt2.ids[1]], pPos[bt2.ids[2]]];
    if (triPts[0] && triPts[1] && triPts[2]) {
      var smps2 = [
        [(triPts[0][0] + triPts[1][0] + triPts[2][0]) / 3, (triPts[0][1] + triPts[1][1] + triPts[2][1]) / 3, (triPts[0][2] + triPts[1][2] + triPts[2][2]) / 3],
        [(triPts[0][0] + triPts[1][0]) / 2, (triPts[0][1] + triPts[1][1]) / 2, (triPts[0][2] + triPts[1][2]) / 2],
        [(triPts[1][0] + triPts[2][0]) / 2, (triPts[1][1] + triPts[2][1]) / 2, (triPts[1][2] + triPts[2][2]) / 2],
        [(triPts[2][0] + triPts[0][0]) / 2, (triPts[2][1] + triPts[0][1]) / 2, (triPts[2][2] + triPts[0][2]) / 2]];
      smps2.forEach(function (sp) {
        ngbClosestOnTri(sp[0], sp[1], sp[2], wall.v[0], wall.v[1], wall.v[2], hitArr);
        if (!isFinite(hitArr[0]) || !isFinite(hitArr[1]) || !isFinite(hitArr[2])) return;
        if (hitArr[3] < -1e-6 || hitArr[4] < -1e-6 || hitArr[5] < -1e-6) return;
        var n = null;
        if (wall.n && wall.n[0] && wall.n[1] && wall.n[2]) {
          n = unitOrNull([
            wall.n[0][0] * hitArr[3] + wall.n[1][0] * hitArr[4] + wall.n[2][0] * hitArr[5],
            wall.n[0][1] * hitArr[3] + wall.n[1][1] * hitArr[4] + wall.n[2][1] * hitArr[5],
            wall.n[0][2] * hitArr[3] + wall.n[1][2] * hitArr[4] + wall.n[2][2] * hitArr[5]]);
        }
        if (!n) return;
        var sd = (sp[0] - hitArr[0]) * n[0] + (sp[1] - hitArr[1]) * n[1] + (sp[2] - hitArr[2]) * n[2];
        if (sd >= NGB_SCARF_LIFT) return;
        /* A sample's reading against a curved wall inflates
           with the wall's curvature (a centroid bridging a
           hollow reads centimetres deep against the tangent
           plane); cap the depth a sample may claim so its push
           stays a nudge, not a launch. */
        var mag = NGB_SCARF_LIFT - Math.max(sd, -0.02);
        if (mag > bestMag) { bestMag = mag; bestPush = nScale(n, mag * 0.6); }
      });
    }
    return bestPush ? { vec: bestPush, mag: bestMag * 0.6 } : null;
  }
  /* Connected clusters of bad vertices (sd-inside, parity-
     inside, or in a crossing triangle), linked by mesh edges.
     Returns [{verts:Set-like object, tris:[{ids}]}] where tris
     are every target triangle touching a cluster vertex. */
  /* Vertices the parity polish phase has placed on a verified
     exit and pinned: the mechanisms treat them as anchors, so
     a proven-good landing is never dragged back into the
     volume it just left (the pull-back was the oscillation
     that kept one parity vertex cycling forever). */
  var pinSet = {};
  /* The subset of pins that also blocks escapes and cluster
     moves: the caller's pins (parity-polish landings). Sticky
     pins below block only the drag-back forces (relaxation
     and the pushes); a sticky vertex that reads inside again
     must stay escapable, or the pin becomes a deadlock. */
  var escPins = {};
  function relaxStep(st, rounds) {
    for (var rr = 0; rr < rounds; rr++) {
      var corr = {};
      edges.forEach(function (e) {
        var w0 = st.badVerts[e[0]] && !pinSet[e[0]] ? 1 : 0, w1 = st.badVerts[e[1]] && !pinSet[e[1]] ? 1 : 0;
        if (!w0 && !w1) return;
        var a = pPos[e[0]], b = pPos[e[1]];
        var d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        var len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
        if (len < 1e-9) return;
        /* The correction lands on the bad endpoints only: a
           vertex outside the bad cluster is part of the drape
           that is already right, and it anchors the cluster
           instead of being dragged toward it. */
        var diff = (len - e[2]) / len * 0.5 / (w0 + w1);
        if (w0) {
          var ca = corr[e[0]] || (corr[e[0]] = [0, 0, 0]);
          ca[0] += d[0] * diff; ca[1] += d[1] * diff; ca[2] += d[2] * diff;
        }
        if (w1) {
          var cb2 = corr[e[1]] || (corr[e[1]] = [0, 0, 0]);
          cb2[0] -= d[0] * diff; cb2[1] -= d[1] * diff; cb2[2] -= d[2] * diff;
        }
      });
      Object.keys(corr).forEach(function (k) {
        var id = +k, step = clampStep(corr[k]);
        pPos[id][0] += step[0]; pPos[id][1] += step[1]; pPos[id][2] += step[2];
      });
    }
  }
  /* Verified escapes for the vertices the current measurement
     reads as inside: projection landing first, then a parity
     ray exit, then a multi-direction step search (the two
     nearest walls' normal bisector, the nearest wall's normal,
     straight away from its closest point). A landing is kept
     only when it verifies as outside; unverified landings are
     never taken. Returns the ids it could not free. */
  var lastLanded = [];
  function escapeStep(st, permissive) {
    var stuck = [];
    lastLanded = [];
    Object.keys(st.sdHits).forEach(function (k) {
      var id = +k;
      if (escPins[id]) return;
      var h = st.sdHits[k], p = pPos[id];
      var landing = nAdd(h.point, nScale(h.normal, NGB_SCARF_LIFT));
      if (!landingOk(landing, permissive)) landing = rayExit(p, permissive);
      if (!landing) {
        var dirs = [];
        var probe = nAdd(p, nScale(h.normal, -0.03));
        var h2 = gridNearest(probe);
        if (h2 && nLen(nSub(h2.point, h.point)) > 0.004) {
          var bis = unitOrNull(nAdd(h.normal, h2.normal));
          if (bis) dirs.push(bis);
        }
        dirs.push(h.normal);
        var away = unitOrNull(nSub(p, h.point));
        if (away) dirs.push(away);
        var steps = [0.004, 0.008, 0.012, 0.02, 0.03, 0.045, 0.07];
        outer:
        for (var di = 0; di < dirs.length; di++) {
          for (var si2 = 0; si2 < steps.length; si2++) {
            var q = nAdd(p, nScale(dirs[di], steps[si2]));
            if (landingOk(q, permissive)) { landing = q; break outer; }
          }
        }
      }
      if (landing) { p[0] = landing[0]; p[1] = landing[1]; p[2] = landing[2]; lastLanded.push(id); }
      else stuck.push(id);
    });
    st.parVerts.forEach(function (id) {
      if (escPins[id]) return;
      var landing = rayExit(pPos[id], permissive);
      if (landing) { pPos[id][0] = landing[0]; pPos[id][1] = landing[1]; pPos[id][2] = landing[2]; lastLanded.push(id); }
      else stuck.push(id);
    });
    return stuck;
  }
  function wallPushStep(st) {
    var disp = {};
    st.badTris.forEach(function (bt2) {
      var bp = wallPushOf(bt2);
      if (!bp) return;
      bt2.ids.forEach(function (id) {
        var cur = disp[id];
        if (!cur || bp.mag > Math.sqrt(cur[0] * cur[0] + cur[1] * cur[1] + cur[2] * cur[2]))
          disp[id] = bp.vec;
      });
    });
    Object.keys(disp).forEach(function (k) {
      var id = +k;
      if (pinSet[id]) return;
      var step = clampStep(disp[k]);
      pPos[id][0] += step[0]; pPos[id][1] += step[1]; pPos[id][2] += step[2];
    });
  }
  /* Wall-plane push: for a crossing whose closest points fall
     outside the crossed wall triangle (the cord slicing the
     wall's edge — a corner cut at a crease like the neck /
     shoulder junction), wallPushOf's barycentric readings all
     reject and no push exists at all, while the vertices read
     outside against every nearby sheet. The crossed wall's
     own PLANE still separates the pair: orient its normal
     toward the cord triangle's centroid, read the deepest of
     the triangle's samples (vertices, edge midpoints,
     centroid) against the plane, and push all three vertices
     out to the lift distance. The cap keeps a curved wall's
     plane from claiming more than a nudge. */
  function planePushStep(st) {
    var disp = {};
    function offer(id, vec) {
      var cur = disp[id];
      if (!cur || nLen(vec) > nLen(cur)) disp[id] = vec;
    }
    st.badTris.forEach(function (bt) {
      if (!bt.wall || !bt.wall.v) return;
      var wv = bt.wall.v;
      var fn = unitOrNull(nCross(nSub(wv[1], wv[0]), nSub(wv[2], wv[0])));
      if (!fn) return;
      var a = pPos[bt.ids[0]], b = pPos[bt.ids[1]], c = pPos[bt.ids[2]];
      if (!a || !b || !c) return;
      var cen = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      if (nDot(fn, nSub(cen, wv[0])) < 0) fn = nScale(fn, -1);
      var smps = [a, b, c, cen,
        [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
        [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2, (b[2] + c[2]) / 2],
        [(c[0] + a[0]) / 2, (c[1] + a[1]) / 2, (c[2] + a[2]) / 2]];
      var mn = Infinity;
      smps.forEach(function (sp) {
        var d = nDot(fn, nSub(sp, wv[0]));
        if (d < mn) mn = d;
      });
      if (mn >= NGB_SCARF_LIFT) return;
      var mag = Math.min((NGB_SCARF_LIFT - mn) * 0.6, 0.03);
      var vec = nScale(fn, mag);
      bt.ids.forEach(function (id) { offer(id, vec); });
    });
    Object.keys(disp).forEach(function (k) {
      var id = +k;
      if (pinSet[id]) return;
      var step = clampStep(disp[k]);
      pPos[id][0] += step[0]; pPos[id][1] += step[1]; pPos[id][2] += step[2];
    });
  }
  /* Gravity drape — the ONLY treatment Helena's DOA2U chest
     cords (hel05 / hel07) get, per the user's decision to drop
     the heavy penetration solve for these outfits. The root
     end of each cord (the end whose entry position is highest
     when the anchor is first identified, plus its two-hop
     neighbourhood) keeps its skinned positions: it is sewn to
     the neckline. Every other vertex is placed in order of
     geodesic distance from the root: its offset from its
     already-placed parents keeps the horizontal component
     (the ribbon's width and sideways bow, as skinned) and
     puts the rest of the offset's length straight down, so
     parent distances are preserved while the cord as a whole
     hangs vertically. A few distance-relaxation sweeps over
     the cord's own edges even out the greedy placement. No
     body geometry is read, nothing iterates toward a
     criterion, and the cost is linear in the cord's size.
     Non-penetration is not promised: where the body blocks
     the fall line the cord can still cross it — the user
     accepted that in exchange for a natural look at ordinary
     playback speed. */
  function helGravityDrape() {
    if (!session._helDrapeAnchors) session._helDrapeAnchors = {};
    tparts.forEach(function (part, pi) {
      var inPart = {};
      partTris[pi].forEach(function (tri) {
        tri.forEach(function (id) { inPart[id] = true; });
      });
      var ids = Object.keys(inPart).map(Number);
      if (ids.length < 8) return;
      var pEdges = edges.filter(function (e) { return inPart[e[0]] && inPart[e[1]]; });
      var lenOf = {};
      pEdges.forEach(function (e) {
        lenOf[e[0] < e[1] ? e[0] + "_" + e[1] : e[1] + "_" + e[0]] = e[2];
      });
      function edgeLen(a, b) {
        return lenOf[a < b ? a + "_" + b : b + "_" + a] || 0;
      }
      function ident(id) {
        var r = pRows[id][0];
        return tparts[r[0]].obj + "|" + r[1];
      }
      /* Anchor set: cached per session and costume object,
         keyed by mesh row so it survives the per-frame
         particle rebuild. Identified from the first frame
         whose two cord ends are clearly separated in height;
         an ambiguous frame (the cord pointing up mid-motion)
         uses its own top end for that frame only and does not
         lock the choice in. */
      var anchors = null;
      var cached = session._helDrapeAnchors[part.obj];
      if (cached) {
        anchors = {};
        ids.forEach(function (id) { if (cached[ident(id)]) anchors[id] = true; });
        if (!Object.keys(anchors).length) anchors = null;
      }
      if (!anchors) {
        var seed = ids[0], seedLow = ids[0];
        ids.forEach(function (id) {
          if (pEntry[id][1] > pEntry[seed][1]) seed = id;
          if (pEntry[id][1] < pEntry[seedLow][1]) seedLow = id;
        });
        anchors = {};
        var frontier = [seed];
        anchors[seed] = true;
        for (var hop = 0; hop < 2; hop++) {
          var next = [];
          frontier.forEach(function (u) {
            pAdj[u].forEach(function (w) {
              if (inPart[w] && !anchors[w]) { anchors[w] = true; next.push(w); }
            });
          });
          frontier = next;
        }
        if (pEntry[seed][1] - pEntry[seedLow][1] > 0.1) {
          var store = {};
          Object.keys(anchors).forEach(function (k) { store[ident(+k)] = true; });
          session._helDrapeAnchors[part.obj] = store;
        }
      }
      /* Geodesic depth from the anchor set (Dijkstra over the
         cord's own edges at entry lengths; the cord is ~160
         vertices, so the naive loop is already trivial). */
      var depth = {}, parent = {};
      ids.forEach(function (id) { depth[id] = Infinity; });
      Object.keys(anchors).forEach(function (k) { depth[+k] = 0; });
      var settled = {};
      for (var iter = 0; iter < ids.length; iter++) {
        var u = -1, ud = Infinity;
        ids.forEach(function (id) {
          if (!settled[id] && depth[id] < ud) { ud = depth[id]; u = id; }
        });
        if (u < 0) break;
        settled[u] = true;
        pAdj[u].forEach(function (w) {
          if (!inPart[w]) return;
          var nd = depth[u] + edgeLen(u, w);
          if (nd < depth[w] - 1e-12) { depth[w] = nd; parent[w] = u; }
        });
      }
      /* Rings: vertices at near-equal geodesic depth form one
         cross-section of the cord (the anchor is a whole-ring
         blob, so depth is measured from the nearest sewn
         vertex and ring mates read near-equal). Ring centres
         are laid out on the vertical through the anchor ring's
         centre, spaced by their entry distances, and each
         vertex keeps its entry offset from its own ring's
         centre: the cord keeps its cross-section and its
         length along the chain, and hangs straight down.
         (Placing vertex-by-vertex instead — keeping each
         step's horizontal component — reproduced the raw
         chain path, wrap and all: the horizontal travel has
         to come from within the cross-sections, never from
         step-to-step accumulation.) */
      var medEdge = pEdges.map(function (e) { return e[2]; })
        .sort(function (a, b) { return a - b; })[Math.floor(pEdges.length / 2)] || 0.01;
      var band = medEdge * 1.5;
      var sorted = ids.slice().sort(function (a, b) { return depth[a] - depth[b]; });
      var rings = [], ringOf = {};
      sorted.forEach(function (id) {
        if (!isFinite(depth[id])) return;
        var cur = rings[rings.length - 1];
        if (!cur || depth[id] - cur.d0 > band) {
          cur = { d0: depth[id], verts: [] };
          rings.push(cur);
        }
        cur.verts.push(id);
        ringOf[id] = rings.length - 1;
      });
      var rawC = rings.map(function (r) {
        var c = [0, 0, 0];
        r.verts.forEach(function (id) {
          c[0] += pEntry[id][0]; c[1] += pEntry[id][1]; c[2] += pEntry[id][2];
        });
        return nScale(c, 1 / r.verts.length);
      });
      var placedC = [];
      rings.forEach(function (r, k) {
        if (k === 0) { placedC.push(rawC[0].slice()); return; }
        var sp = nLen(nSub(rawC[k], rawC[k - 1]));
        var prev = placedC[k - 1];
        placedC.push([prev[0], prev[1] - sp, prev[2]]);
      });
      ids.forEach(function (id) {
        if (anchors[id]) return;
        var k = ringOf[id];
        if (k === undefined) return;
        var off = nSub(pEntry[id], rawC[k]);
        pPos[id] = [placedC[k][0] + off[0], placedC[k][1] + off[1], placedC[k][2] + off[2]];
      });
      /* Distance relaxation over the cord's own edges: evens
         out the greedy placement's kinks. Anchors never move;
         lengths are the entry lengths, positions are never
         pulled back toward the entry pose. */
      for (var sw = 0; sw < 10; sw++) {
        pEdges.forEach(function (e) {
          var A = pPos[e[0]], B = pPos[e[1]];
          var dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2];
          var l = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (l < 1e-12) return;
          var wa = anchors[e[0]] ? 0 : 1, wb = anchors[e[1]] ? 0 : 1;
          if (!wa && !wb) return;
          var diff = (l - e[2]) / l;
          var fa = wa / (wa + wb), fb = wb / (wa + wb);
          A[0] += dx * diff * fa; A[1] += dy * diff * fa; A[2] += dz * diff * fa;
          B[0] -= dx * diff * fb; B[1] -= dy * diff * fb; B[2] -= dz * diff * fb;
        });
      }
    });
  }
  /* ---- driver ----
     Two treatments, by costume: Helena's DOA2U cords take
     the gravity drape above; every other admitted costume
     takes the conservative solve below, arbitrated by the
     project's measure (crossings, deep crossings,
     signed-inside vertices, and parity-inside vertices among
     the implicated set — vertices of crossing triangles near
     a wall; over the open layered shells an uninvolved
     vertex's parity vote is shell-stack noise, so parity is
     only read for implicated vertices). */
  /* Conservative solve for the gate's remaining costumes
     (DOA3 Kasumi's skirt panels, DOA3 Tina outfit 3): the
     treatment the shipped pass has always given them, kept
     deliberately small — verified per-vertex escapes,
     crossed-wall pushes, distance relaxation, and a
     do-no-harm arbitration that restores the best state the
     rounds found (the entry state is the first checkpoint,
     so a frame can never come out worse by the measure than
     it went in). Per-vertex travel is capped at 6 cm from
     the entry pose, the cap the shipped crossing stage used;
     a panel vertex the shipped pass freed travelled 6.4 cm,
     and nothing here may relocate a panel wholesale. The
     round count is fixed and small: this is a touch-up, not
     a convergence proof, and these costumes' playback speed
     was never the problem. */
  function clampTravel() {
    for (var id = 0; id < nP; id++) {
      var dx = pPos[id][0] - pEntry[id][0];
      var dy = pPos[id][1] - pEntry[id][1];
      var dz = pPos[id][2] - pEntry[id][2];
      var d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 0.0036) {
        var s = 0.06 / Math.sqrt(d2);
        pPos[id][0] = pEntry[id][0] + dx * s;
        pPos[id][1] = pEntry[id][1] + dy * s;
        pPos[id][2] = pEntry[id][2] + dz * s;
      }
    }
  }
  function solveConservative() {
    var st = measure(true, false);
    if (st.score <= 0) { writeBack(); return; }
    var bestPos = pPos.map(function (p) { return [p[0], p[1], p[2]]; });
    var bestScore = st.score;
    for (var round = 0; round < 24 && st.score > 0; round++) {
      escapeStep(st, false);
      wallPushStep(st);
      planePushStep(st);
      relaxStep(st, 2);
      clampTravel();
      clampToBox();
      st = measure(true, false);
      if (st.score < bestScore) {
        bestScore = st.score;
        bestPos = pPos.map(function (p) { return [p[0], p[1], p[2]]; });
      }
    }
    for (var aid = 0; aid < nP; aid++) {
      pPos[aid][0] = bestPos[aid][0]; pPos[aid][1] = bestPos[aid][1]; pPos[aid][2] = bestPos[aid][2];
    }
    writeBack();
  }

  if (helDrape) {
    helGravityDrape();
    writeBack();
  } else {
    solveConservative();
  }
  for (var mid = 0; mid < nP; mid++) {
    var fp = pPos[mid], ep = pEntry[mid];
    var mdx = fp[0] - ep[0], mdy = fp[1] - ep[1], mdz = fp[2] - ep[2];
    if (mdx * mdx + mdy * mdy + mdz * mdz < 1e-18) continue;
    pRows[mid].forEach(function (row) {
      movedKeys[tparts[row[0]].obj + "|" + fightingPosKey(fp)] = true;
    });
  }
  if (!Object.keys(movedKeys).length) return;
  /* Re-shade smoothly: accumulate the final face normals per
     coincident-position group (the duplicated entries of one cord
     vertex) and rewrite the normals of the groups a moved vertex
     belongs to; every other vertex keeps its authored normal. */
  tparts.forEach(function (part) {
    if (!part.normals) return;
    var pos = part.positions;
    var groups = {};
    for (var i = 0; i < pos.length; i++) {
      var key = fightingPosKey(pos[i]);
      (groups[key] = groups[key] || []).push(i);
    }
    var sums = {};
    fightingPartFaces(part, function (a, b, c) {
      var keys = [fightingPosKey(a), fightingPosKey(b), fightingPosKey(c)];
      var touch = keys.some(function (k) { return movedKeys[part.obj + "|" + k]; });
      if (!touch) return;
      var n = nCross(nSub(b, a), nSub(c, a));
      keys.forEach(function (k) {
        if (!movedKeys[part.obj + "|" + k]) return;
        var s = sums[k] = sums[k] || [0, 0, 0];
        s[0] += n[0]; s[1] += n[1]; s[2] += n[2];
      });
    });
    Object.keys(sums).forEach(function (k) {
      var idxs = groups[k];
      if (!idxs) return;
      var n = nUnit(sums[k], part.normals[idxs[0]]);
      idxs.forEach(function (i) { part.normals[i] = n; });
    });
  });
}
FightingSession.prototype.bakeFrame = function (slot, tick, blink, collect) {
  var self = this;
  var parts = step("モデル変換", function () {
    /* Secondary simulation first: hair / cloth / skirt advance to this
       frame (histories persist across frames on the session). DOA2U
       cloth is baked into a copy of the model bytes — before the chest
       bake, as in posed_body_glb — and hair overrides on the chest
       object are dropped because the chest bake owns those vertices.
       DOA3 cloth surfaces are computed after the chest weight is known
       so the chest-deformed positions can precede them. Chest spring +
       eyelid shapes are baked into the same copy; posedParts then reads
       the baked meshes. The session's own model is restored before
       returning, so the bake never accumulates. */
    var sim = self.advanceSecondary(slot, tick);
    if (self.ultimate && sim.hairPoints && self.chest) {
      var hp = Object.assign({}, sim.hairPoints);
      delete hp[self.chest.obj];
      sim = Object.assign({}, sim, { hairPoints: hp });
    }
    var model = self.model;
    if (self.ultimate) Object.keys(self.cloths).forEach(function (obj) {
      model = self.cloths[obj].bake(model, sim.worlds);
    });
    var weight = self.chest ? self.chest.weight(self.clips.getClip(slot), tick) : 0;
    if (!self.ultimate) sim.clothSurfaces = self.clothSurfacesAt(sim, weight);
    if (self.chest) model = self.chest.bake(model, weight);
    if (self.eyelids && blink) model = self.eyelids.bake(model, blink);
    self._frameSim = sim;
    self._frameSimSlot = slot;
    self._frameSimTick = tick;
    if (model === self.model) return self.posedParts(slot, tick);
    var original = self.model;
    self.model = model;
    try { return self.posedParts(slot, tick); } finally { self.model = original; }
  });
  if (self._strandObjs) fightingStrandDepenetrate(self, parts);
  if (collect) return parts.map(function (p) { return { positions: p.positions, normals: p.normals, obj: p.obj }; });
  /* DOA2U costumes with no ULTIMATE_LINED_SKIRTS entry
     (aya09's skirt, bas05's jacket) take their lined sheets
     from the runtime census instead (detectLinedSkirtSpecs,
     computed once per session over every object of the rest
     mesh, qualified per subset pair with the measured subsets
     carried into the culling); entered stems keep the table
     exactly, and DOA3 never takes this path. The one
     exception is ein06: it keeps its table entry and its
     one-siding exactly, and obj 4 alone additionally takes
     the census's region audit through
     detectEin06Obj4RegionSpecs (regionFixes only — no pairs,
     no flips, no whole-subset normal fixes from the census).
     The census is
     resolved before the emit because its orientation audit
     also names subsets whose triangles emitMesh must write
     un-reversed (pairFlips, intersected with the subsets the
     pair actually culls — a flipped subset that stays
     double-sided would only trade which side shades wrong);
     the culling itself still runs after addMaterials, as
     before. The census's second audit also names single
     sheets whose authored normals run against their own
     facings (normalFixSubsets — bas05's belly band, which
     neither the culling nor the flips could ever reach);
     those subsets' posed normals are recomputed from their
     geometry below, before the emit. The census's region
     audit likewise names connected areas INSIDE a subset
     whose facings and authored normals disagree (bas05's
     belly area, per the user's correction, is such a region
     of the jacket itself — not a separate part — which the
     subset-level marks above could never reach); those take
     regionFixes, applied to the listed triangles only,
     also below, before the emit. */
  var linedExtra = null, flipsByObj = {}, normalFixByObj = {}, regionFixByObj = {}, censusRanNow = false;
  if (self.ultimate) {
    if (self._linedAuto === undefined) {
      if (linedSpecs(ULTIMATE_LINED_SKIRTS, (self.stem || "").toLowerCase()).length) {
        /* Table-listed stems keep the table exactly and take
           no census — with ONE exception: ein06 additionally
           takes the obj-4 region audit (see
           detectEin06Obj4RegionSpecs above) and the obj-33
           inward-shell spec (see detectEin06Obj33ShellSpecs
           above). The obj-4 spec carries no pairs, no pair
           flips and no whole-subset normal fixes, so it adds
           nothing to cullSkirtBackfaces (the table spec
           one-sides obj 4 as before); only its regionFixes
           reach regionFixByObj below. The obj-33 spec is the
           one addition that reaches cullSkirtBackfaces: it
           carries only inwardShellSubsets — the obj-33
           subsets the generic inward lining-shell rule
           marked on obj 33's census — and one-sides exactly
           those subsets. Every other table stem
           (ein01 / ein04 / ein05 included) keeps
           _linedAuto = [] exactly as before, and bas05,
           which has no table entry, keeps the full census
           in the else branch, unchanged. */
        if ((self.stem || "").toLowerCase() === "ein06") {
          self._linedAuto = detectEin06Obj4RegionSpecs(self.model)
            .concat(detectEin06Obj33ShellSpecs(self.model));
          censusRanNow = true;
        } else {
          self._linedAuto = [];
        }
      } else {
        self._linedAuto = detectLinedSkirtSpecs(self.model);
        censusRanNow = true;
      }
    }
    linedExtra = self._linedAuto;
    linedExtra.forEach(function (spec) {
      var set = {};
      spec.pairs.forEach(function (pair, k) {
        var flips = spec.pairFlips && spec.pairFlips[k];
        if (!flips || !flips.length) return;
        var subs = spec.pairSubsets && spec.pairSubsets[k];
        flips.forEach(function (si) {
          if (!subs || subs.indexOf(si) >= 0) set[si] = true;
        });
      });
      if (Object.keys(set).length) flipsByObj[spec.obj] = set;
      if (spec.normalFixSubsets && spec.normalFixSubsets.length)
        normalFixByObj[spec.obj] = spec.normalFixSubsets;
      if (spec.regionFixes && spec.regionFixes.length)
        regionFixByObj[spec.obj] = spec.regionFixes;
    });
    /* Diagnostic report (bas05): when this session's census
       ran, keep its report and append what this bake is about
       to apply — the flips after their intersection with the
       culled subsets, and the normal-repair subsets — so the
       stored report separates "marked" from "fired". The
       culling's own firing record is appended in the
       addMaterials callback below, which is also where the
       report is sent (once per session, fire-and-forget;
       reporting must never break a bake). */
    if (self._linedDiagReport === undefined) {
      self._linedDiagReport = null;
      if (censusRanNow && detectLinedSkirtSpecs.lastReport) {
        var diagLines = [detectLinedSkirtSpecs.lastReport, "", "=== bake時の適用（初回bake） ==="];
        detectLinedSkirtSpecs.lastReport = null;
        if (!linedExtra.length)
          diagLines.push("censusのspecなし: 片面化・反転・法線修復はいずれも発火しない");
        linedExtra.forEach(function (spec) {
          var applied = flipsByObj[spec.obj]
            ? Object.keys(flipsByObj[spec.obj]).map(Number).sort(function (x, y) { return x - y; }) : [];
          diagLines.push("オブジェクト " + spec.obj
            + ": 反転の発火 subsets=[" + applied.join(",") + "]"
            + " 法線修復の発火 subsets=[" + ((normalFixByObj[spec.obj] || []).join(",")) + "]"
            + " 領域修復の発火=[" + ((regionFixByObj[spec.obj] || []).map(function (r) {
                return "subset" + r.subset + "/" + (r.kind === "normals" ? "法線" : "反転") + "/" + r.tris.length + "件";
              }).join(", ")) + "]");
          if (spec.inwardShellSubsets && spec.inwardShellSubsets.length)
            diagLines.push("オブジェクト " + spec.obj
              + ": 内向き裏地シェルの片面化 subsets=[" + spec.inwardShellSubsets.map(function (sh) {
                  return "subset" + sh.si + " tex" + (sh.tex === null ? "なし" : sh.tex)
                    + " 三角形" + sh.tris
                    + " 放射外向き" + sh.radialOut + "/" + sh.radialCount
                    + " (" + (sh.radialCount > 0 ? Math.round(100 * sh.radialOut / sh.radialCount) : 0) + "%)";
                }).join(", ") + "]");
        });
        /* ein00 texture colour census (2026-12-25,
           user-asked): append the per-texture average-colour
           section (see formatEin00TextureColorSection) to
           ein00's diagnostic report, so the purple sheet's
           texture number can be read off the numbers as
           well as the reported images. ein00 only: no other
           stem's report gains this section. Measurement
           only — the census above, its specs and every
           rendering decision are exactly as before; a
           failure in the added formatting keeps the report
           accumulated so far rather than breaking the
           bake. */
        if ((self.stem || "").toLowerCase() === "ein00") {
          try {
            diagLines.push("", formatEin00TextureColorSection(self.model));
          } catch (ignore) { /* the report so far still stands */ }
        }
        self._linedDiagReport = diagLines.join("\n");
      }
    }
  }
  /* Census normal repairs (bas05's belly band): subsets whose
     authored normals run against their own geometry get their
     posed normals recomputed from that geometry before the
     emit — normals only, and only on this frame's fresh parts,
     so nothing persists across bakes. */
  parts.forEach(function (p) {
    var fixes = normalFixByObj[p.obj];
    if (fixes && fixes.length) repairPosedSubsetNormals(p, fixes);
    /* Region repairs (bas05's belly area — a region inside
       one subset of the jacket, not a separate part): the
       listed triangles of the listed subset only, normals
       recomputed from the posed geometry or winding
       reversed in the fresh part, per the census's region
       classification. */
    var regionFixes = regionFixByObj[p.obj];
    if (regionFixes) regionFixes.forEach(function (r) {
      if (r.kind === "normals") repairPosedRegionNormals(p, r.subset, r.tris);
      else if (r.kind === "flip") reverseRegionTriangles(p, r.subset, r.tris);
    });
  });
  /* ein06 cross-object ray measurement (2026-12-25,
     user-asked): append the posed all-object ray section
     (see formatEin06CrossObjectRaySection above) to this
     session's diagnostic report. It runs HERE — after the
     census / normal / region repairs above have been
     applied to this bake's parts — so the geometry it
     measures is the posed geometry the emit below is
     about to write, in the display's own space, at this
     bake's frame (slot / tick, named in the section).
     ein06 only, and only on the bake that assembled the
     report (self._linedDiagReport still holds it; it is
     sent and cleared in the addMaterials callback below).
     Measurement only — parts, the GLB and every rendering
     decision are exactly as before; a failure in the added
     measurement keeps the report accumulated so far rather
     than breaking the bake. */
  if (self.ultimate && (self.stem || "").toLowerCase() === "ein06" && self._linedDiagReport) {
    try {
      self._linedDiagReport += "\n\n" + formatEin06CrossObjectRaySection(self.model, parts, slot, tick);
    } catch (ignore) { /* the report so far still stands */ }
  }
  /* tin09 posed cape-area measurement (2026-12-28, see
     formatTin09PosedSection above): append the posed
     centroid / ranges of objs 2 / 16 / 31's tex11 / 37 /
     38 subsets to this session's diagnostic report, on
     the same conditions as ein06's section above (the
     bake that assembled the report, the posed parts the
     emit below is about to write). tin09 only, and only
     while the report is still held; measurement only —
     a failure keeps the report accumulated so far. */
  if (self.ultimate && (self.stem || "").toLowerCase() === "tin09" && self._linedDiagReport) {
    try {
      self._linedDiagReport += "\n\n" + formatTin09PosedSection(parts, slot, tick);
    } catch (ignore) { /* the report so far still stands */ }
  }
  /* tin09 obj 16 tex11 colour-region split (2026-12-28,
     see tin09Obj16TexSplit above): computed from this
     bake's parts and model for every tin09 bake — the
     emit below drops only the obj 16 tex11 triangles
     whose sampled tex11 colour is the white frame, so
     the black part between the frame and the flag cloth
     renders again, and hides obj 16 subset 1 whole when
     its position set is identical to obj 2 subset 8's.
     On the report-holding bake the split is recorded in
     the report as well. A null result (unexpected
     layout / missing part / tex11 decode failure) makes
     the emit loop fall back to the v78 subset-level
     hide. */
  var tin09Split = null;
  if (self.ultimate && (self.stem || "").toLowerCase() === "tin09") {
    try { tin09Split = tin09Obj16TexSplit(parts, self.model); } catch (ignore) { tin09Split = null; }
    if (self._linedDiagReport) {
      try {
        self._linedDiagReport += "\n\n" + formatTin09TexSplitSection(tin09Split, slot, tick);
      } catch (ignore) { /* the report so far still stands */ }
    }
  }
  /* tin09 tex38 colour measurement (2026-12-28, see
     tin09Tex38Colour above): computed from this bake's
     parts and model for every tin09 bake and recorded
     in the report on the report-holding bake — the
     sampled colour / luminance distribution of obj 2
     subset 6's triangles against the decoded tex38,
     the texture v76 excluded on statistics alone with
     its colour never measured. Measurement only: the
     emit below restores subset 6 unconditionally and
     never reads this result. */
  var tin09Tex38 = null;
  if (self.ultimate && (self.stem || "").toLowerCase() === "tin09") {
    try { tin09Tex38 = tin09Tex38Colour(parts, self.model); } catch (ignore) { tin09Tex38 = null; }
    if (self._linedDiagReport) {
      try {
        self._linedDiagReport += "\n\n" + formatTin09Tex38Section(tin09Tex38, slot, tick);
      } catch (ignore) { /* the report so far still stands */ }
    }
  }
  var doc = new Document();
  delete doc.json.skins;
  var mats = new Map();
  parts.forEach(function (p) {
    var attrs = { POSITION: doc.accessor(p.positions, "VEC3", 5126, 34962, true),
      NORMAL: doc.accessor(p.normals, "VEC3", 5126, 34962),
      TEXCOORD_0: doc.accessor(p.uvs, "VEC2", 5126, 34962) };
    /* tin09 (DOA2U Tina costume 09) cape-frame exclusion
       (2026-12-27, user-asked 「マントの外側に長いマントの枠だけ
       重複してるのでその部品だけ除外する」): obj 2 subset 6
       (tex38) is the closed frame tracing the long cape's
       outline outside the cape itself (obj 2 subsets 5 / 10,
       tex37) — measured on the device's real ISO by the runtime
       census (mesh diagnostic ids 170 / 213): 630 triangles over
       315 unique positions (triangles = 2 × positions exactly,
       the closed tube/frame signature; the cape sheets measure
       1.69 / 1.63), radial-outward only 377/630 (60 %, a frame's
       inner + outer walls), and its span exceeds the cape's on
       both ends (Y [-1.107, 0.310] against the cape's
       [-1.053, 0.285]). Excluded at display time only, gated on
       the exact stem + object + subset, so nothing else in
       tin09 — and no other stem — changes. The same tex38 mesh
       also sits in obj 31 subset 10, but obj 31 has no node in
       the bake and is never drawn, so it needs no gate.
       SECOND BAND (2026-12-28, mesh diagnostic id 220): the
       v77 report settled both open questions. The GLB-side
       inventory shows obj 2's GLB mesh carries 16 primitives
       with NO tex38 — the subset 6 exclusion above fired, and
       the frame the user still saw is not tex38. The posed
       section (slot 602 / tick 0) separates the two tex11
       sheet copies against the cape body (obj 2 subsets 5 /
       10, tex37, posed Y [0.283, 1.425]): obj 2's own sheet
       (subset 7, Y [0.239, 1.456]) and its bottom band
       (subset 8, Y [0.218, 0.313]) sit at the cape's hem —
       the cape's own part, kept. Obj 16's copy hangs off the
       cape: subset 0 (442 triangles) reaches Y 0.033 with X
       out to -0.415, and its bottom band subset 1 (84
       triangles) lies at floor level, Y [0.004, 0.110] —
       exactly the user's 「外枠が左右両側に残っている。右側の
       帯は床まで伸びている」. Obj 16's subset layout
       duplicates obj 2's whole trim group, so obj 16 subsets
       0 / 1 are the duplicated frame band and are excluded
       the same display-side way. Obj 16's tex12 subsets
       (2–7) were NOT in the posed measurement (it covered
       base textures 11 / 37 / 38 only), so they are not
       excluded on a guess; obj 31 is not drawn (no node).
       COLOUR-REGION REFINEMENT (2026-12-28, v80): the v79
       triangle-level split by posed distance (threshold
       0.10 from the staying cape) only added material —
       the user reported spike-like protrusions at the hem
       where the distance cut tore the tex11 sheet
       (「余計なものが増えただけだね」) — and the user then
       identified what is actually missing: the BLACK part
       between the white frame and the flag cloth
       (「白い枠と星条旗の布の間の黒い部分だよ、抜けてるのは」).
       The distance split is removed. Obj 16's tex11 sheet
       is now split by tex11's own sampled colour
       (tin09Split, tin09Obj16TexSplit above, computed from
       this bake's model): triangles sampling dark
       (luminance <= 85) are the black part and stay;
       brighter triangles are the white frame and are
       dropped. Obj 16 subset 1, whose bind-pose position
       set the split verifies identical to obj 2 subset
       8's, stays hidden whole as a pure duplicate (it is
       carried in tin09Split.hide alongside the drops);
       only a non-identical subset 1 would be colour-split
       too. Only when that computation returns null does
       the v78 subset-level hide below apply.
       TEX38 RESTORED (2026-12-28, v81): the v80 bake's
       own report (mesh diagnostic ids 224 / 226) measured
       tex11 end to end and found NO black in it at all —
       obj 16 subset 0's 442 sampled triangles span
       luminance 156.3–221.7 with zero at or under the 85
       line, and obj 2 subsets 7 / 8 (the cape's own
       tex11) show the identical distribution: tex11 is
       an all-white fur texture, so the v80 split dropped
       every obj 16 tex11 triangle and the display was
       exactly the v78 result — the user's 「変わらないね」.
       The black part between the white frame and the
       flag cloth is therefore not in tex11, and of the
       parts ever excluded — obj 2 subset 6 (tex38, v76)
       and obj 16 subsets 0 / 1 (tex11, v78), nothing
       else; the tex12 subsets still draw — the only
       remaining candidate is tex38. Subset 6 was
       excluded in v76 from census statistics alone
       (triangles = 2 × unique positions) with its colour
       never measured, and its posed extent is a shell
       one step larger than the cloth (obj 2 subsets
       5 / 10) in every direction — the lining shell
       between the cloth and the frame, which is where
       the user put the black part. FIX: obj 2 subset 6
       is no longer hidden — it emits its primitive
       again exactly as authored; the obj 16 exclusion
       above is unchanged. Whether tex38 is actually
       dark is no longer left to inference either:
       tin09Tex38Colour (above) samples subset 6's
       triangles against the decoded tex38 on every
       tin09 bake, and the report's tex38 section
       records the sampled colour / luminance
       distribution. */
    var hideSubsets = null, dropTriangles = null;
    if (self.ultimate && (self.stem || "").toLowerCase() === "tin09") {
      if (p.obj === 16) {
        if (tin09Split) {
          dropTriangles = tin09Split.drops;
          if (tin09Split.hide && (tin09Split.hide[0] || tin09Split.hide[1])) hideSubsets = tin09Split.hide;
        }
        else hideSubsets = { 0: true, 1: true };
      }
    }
    emitMesh(doc, self.stem, p.obj, p.mesh, attrs, mats, undefined, flipsByObj[p.obj], hideSubsets, dropTriangles);
  });
  return addMaterials(doc, self.stem, self.model, mats).then(function () {
    var cullDiag = self._linedDiagReport ? [] : null;
    cullSkirtBackfaces(doc, self.stem, mats, self.ultimate, linedExtra, cullDiag);
    /* Pack the GLB before the diagnostic send below: the bytes
       are exactly what packGlb produced from this doc before
       this change too (packing reads the doc only, and nothing
       after this point mutates it), and ein06's GLB-side
       texture section measures THESE bytes. */
    var glbBytes = packGlb(doc);
    if (self._linedDiagReport) {
      var report = self._linedDiagReport;
      self._linedDiagReport = null;
      if (cullDiag) {
        report += "\n片面化の発火: " + (cullDiag.length
          ? cullDiag.map(function (r) {
              return "obj" + r.obj + (r.nodeFound
                ? " prims " + r.primsChanged + " 件を片面化" : " ノードなし（発火せず）");
            }).join(" / ")
          : "対象specなし");
      }
      /* ein06 obj 33 GLB-side firing record (2026-12-26, see
         formatEin06Obj33GlbSection above): ONLY when the
         obj-33 inward-shell spec was returned for this
         session (it is the one obj-33 entry linedExtra can
         carry) — per primitive of the GLB this bake just
         packed, whether cullSkirtBackfaces' one-siding
         actually landed on it. The target subsets are the
         spec's inwardShellSubsets (the pair-detection spec
         this replaced carried pairSubsets instead; the
         union of both fields is taken so the record follows
         whichever spec form obj 33 carries). Appended to
         `report` here, before the ein06 async chain below
         splits off baseReport, so the section rides every
         send path. ein06 only, measurement only: the GLB
         bytes and every rendering decision are exactly as
         before, and a formatting failure keeps the report
         accumulated so far rather than breaking the bake. */
      if ((self.stem || "").toLowerCase() === "ein06") {
        var obj33Spec = null;
        (linedExtra || []).forEach(function (s) { if (s && s.obj === 33) obj33Spec = s; });
        if (obj33Spec) {
          var obj33Targets = [];
          (obj33Spec.pairSubsets || []).forEach(function (subs) {
            if (subs) subs.forEach(function (si) {
              if (obj33Targets.indexOf(si) < 0) obj33Targets.push(si);
            });
          });
          (obj33Spec.inwardShellSubsets || []).forEach(function (sh) {
            if (obj33Targets.indexOf(sh.si) < 0) obj33Targets.push(sh.si);
          });
          try {
            report += "\n\n" + formatEin06Obj33GlbSection(glbBytes, self.model, obj33Targets);
          } catch (ignore) { /* the report so far still stands */ }
        }
      }
      /* tin09 GLB-side primitive inventory (2026-12-28,
         see formatTin09GlbSection above): appended here,
         after packGlb, beside ein06's obj-33 GLB section —
         which subsets of objs 2 / 16 / 31 actually reached
         a primitive in the GLB this bake wrote (in
         particular whether obj 2's tex38 primitive is
         present again, i.e. the v81 restoration fired).
         tin09 only,
         measurement only: the GLB bytes and every
         rendering decision are exactly as before, and a
         formatting failure keeps the report accumulated
         so far rather than breaking the bake. */
      if ((self.stem || "").toLowerCase() === "tin09") {
        try {
          report += "\n\n" + formatTin09GlbSection(glbBytes, self.model);
        } catch (ignore) { /* the report so far still stands */ }
      }
      var sendDiagReport = function (text) {
        try {
          var bridge = typeof window !== "undefined" ? window.__DOAX_SERVER_LOG__ : null;
          if (bridge && bridge.reportMeshDiagnostic) {
            var sent = bridge.reportMeshDiagnostic({
              stem: self.stem || "",
              title: "DOA2 Ultimate",
              char: (self.rig && self.rig.fighter) || "",
              report: text.length > 110000
                ? text.slice(0, 110000) + "\n（レポートが上限を超えたため切り詰め）" : text
            });
            if (sent && sent.catch) sent.catch(function () { /* ignore */ });
          }
        } catch (ignore) { /* reporting must never break the bake */ }
      };
      /* ein06 GLB-side texture measurement (2026-12-25,
         user-asked): append the GLB-side section (see
         formatEin06GlbTextureSection above) to ein06's
         report — the image index subset 27's GLB material
         actually references, that embedded image sampled at
         the GLB's own written UV barycentres, its identity
         against tex34, and the same for the subset 29 /
         tex36 control. ein06 ONLY: every other stem sends
         its report here exactly as before. The section
         decodes the embedded PNG asynchronously, so ein06's
         send waits for it; a formatting failure sends the
         report accumulated so far rather than breaking the
         bake, and the GLB itself is returned below without
         waiting either way. The GLB-side NORMAL section
         (see formatEin06GlbNormalSection above, added
         2026-12-25) rides the same chain: it is synchronous,
         so it is appended inside the texture section's
         fulfilment handler, and its own failure keeps the
         report with the texture section rather than
         breaking the send. */
      if ((self.stem || "").toLowerCase() === "ein06") {
        var baseReport = report;
        formatEin06GlbTextureSection(glbBytes, self.model).then(function (section) {
          var full = baseReport + "\n\n" + section;
          try { full += "\n\n" + formatEin06GlbNormalSection(glbBytes, self.model); } catch (ignore) { /* the report so far still stands */ }
          sendDiagReport(full);
        }, function () { sendDiagReport(baseReport); });
      } else {
        sendDiagReport(report);
      }
    }
    /* ein06 texture diagnostic (2026-12-25, user-approved):
       on this session's first bake, also send the real images
       of obj 4's textures (tex21–tex40) to the server store —
       see extractEin06Obj4Textures. ein06 ONLY: the stem check
       is exact, no other stem sends anything, and nothing here
       touches the GLB being packed. The app layer sends the
       same set on a cached open (where no bake runs at all);
       the server upserts per (stem, texIndex), so a duplicate
       send from the two paths replaces, never duplicates. */
    if ((self.stem || "").toLowerCase() === "ein06" && !self._ein06TexturesSent) {
      self._ein06TexturesSent = true;
      sendEin06Obj4Textures(self.model, self.stem);
    }
    /* ein00 texture diagnostic (2026-12-25, user-asked):
       on this session's first bake, also send the real images
       of ALL of the model's textures to the server store —
       see extractEin00AllTextures. ein00 ONLY, with exactly
       the ein06 hook's firing condition above (first bake of
       the session, once per session): the stem check is
       exact, no other stem sends anything, and nothing here
       touches the GLB being packed. The app layer sends the
       same set on a cached open (where no bake runs at all);
       the server upserts per (stem, texIndex), so a duplicate
       send from the two paths replaces, never duplicates. */
    if ((self.stem || "").toLowerCase() === "ein00" && !self._ein00TexturesSent) {
      self._ein00TexturesSent = true;
      sendEin00AllTextures(self.model, self.stem);
    }
    return glbBytes;
  });
};
/* Parsed fighting motion banks, shared per character (speedup,
   2026-12-08): the personal / common bank parse — directory walk,
   per-slot track layouts and, for DOA3, every personal clip's root
   travel — depends only on the bank bytes, never on the outfit, so
   sessions of the same character reuse one parse instead of
   redoing it on every costume switch and every lazy cache restore.
   The memo key is the two banks' lengths plus an FNV-1a hash of
   three sampled spans (head / middle / tail) of each: enough to
   tell two characters' banks apart, at a fraction of a full parse's
   cost. Bounded to the last few characters; eviction is harmless
   (the next session of that character simply re-parses). */
var fightBankMemo = new Map();
function bankSampleHash(bytes) {
  if (!bytes) return "0:0";
  var h = 0x811c9dc5, len = bytes.length;
  var spans = [[0, Math.min(4096, len)],
    [Math.max(0, (len >> 1) - 2048), Math.min(len, (len >> 1) + 2048)],
    [Math.max(0, len - 4096), len]];
  for (var s = 0; s < spans.length; s++) {
    for (var i = spans[s][0]; i < spans[s][1]; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  }
  return len + ":" + (h >>> 0).toString(16);
}
function parsedFightBanks(ultimate, personalBytes, commonBytes) {
  var key = (ultimate ? "u" : "3") + "|" + bankSampleHash(personalBytes) + "|" + bankSampleHash(commonBytes);
  var hit = fightBankMemo.get(key);
  if (hit) return hit;
  var personal = new PersonalMotionBank(personalBytes, ultimate);
  var common = commonBytes ? new PersonalMotionBank(commonBytes, ultimate, []) : null;
  var parsed = { personal: personal, common: common, clips: new FighterMotions(personal, common) };
  fightBankMemo.set(key, parsed);
  if (fightBankMemo.size > 8) fightBankMemo.delete(fightBankMemo.keys().next().value);
  return parsed;
}
function finishFightingSession(disc, session, motArchive, fighter) {
  var entries = motArchive[1];
  var banks = personalBankEntries(entries, session.ultimate);
  var filename = personalBankName(fighter);
  if (!(filename in banks)) err("ISOに必要な資産がありません (" + filename + ")");
  return afsMember(disc, motArchive, banks[filename], filename).then(function (bankBytes) {
    /* Keep the raw bank bytes on the session so the app layer can cache
       the converted session (model/cat are already restored by then)
       and rebuild it later without touching the ISO again. */
    session._personalBank = bankBytes;
    session._commonBank = null;
    var jobs = Promise.resolve(null);
    if ("comon.mot" in banks) {
      jobs = afsMember(disc, motArchive, banks["comon.mot"], "comon.mot").then(function (data) {
        session._commonBank = data;
        return data;
      });
    }
    return jobs.then(function (commonBytes) {
      session.clips = parsedFightBanks(session.ultimate, bankBytes, commonBytes).clips;
      session.catalog = session.clips.frameCounts;
      return session;
    });
  });
}
function buildFightingSession(disc, paths, exe, opts) {
  var rig = new Rig(exe);
  var info = fighterInfo(opts.fighter, opts.ultimate);
  if (!info) err("このキャラクターには対応していません。");
  var select = info[0], prefix = info[1];
  function archive(path) {
    var ent = paths[path];
    if (!ent) err("ISOに必要な資産がありません (" + path + ")");
    return afsEntries(disc, ent[0], ent[1]).then(function (entries) { return [ent[0], entries]; });
  }
  if (opts.ultimate) {
    return Promise.all([archive("doa2/datadvd.afs"), archive("doa2/datahdd2.afs"), archive("doa2/datahdd.afs")]).then(function (ars) {
      var dvd = ars[0], hdd = ars[1], motArchive = ars[2];
      var archives = { "doa2/datadvd.afs": dvd, "doa2/datahdd2.afs": hdd };
      var names = {};
      Object.keys(archives).forEach(function (path) {
        var m = {};
        archives[path][1].forEach(function (e, i) { m[i] = { name: e.name }; });
        names[path] = m;
      });
      var actor = fightingWardrobe(rig, names, opts.edition, select)[0];
      if (!actor) err("このキャラクターには対応していません。");
      var choices = {};
      actor.variants.forEach(function (variant) {
        var idx = variant.costume;
        if (DOA2U_OUTFITS[opts.fighter].indexOf(idx) < 0 || (idx in choices)) return;
        var path = variant.archive, xpr = variant.xpr, cat = variant.cat;
        if (!archives[path]) return;
        var entries = archives[path][1];
        if (Math.max(xpr, cat) >= entries.length) return;
        if (opts.fighter === "kasumi" && idx === 0 && (entries[xpr].size < 40 || entries[cat].size < 20)) {
          path = "doa2/datadvd.afs"; xpr = 24; cat = 25;
          entries = archives[path][1];
          if (cat >= entries.length) return;
        }
        var modelEntry = entries[xpr], companionEntry = entries[cat];
        var name = modelEntry.name.toLowerCase();
        /* The stem-prefix check keeps table entries honest; the one
           synthetic variant (fightingWardrobe's hks00, Kasumi's body
           model) is named outside her "kas" prefix by the game
           itself, so it is admitted by its exact member name. */
        var stemOk = name.indexOf(prefix) === 0 || (variant.stem === "hks00" && name === "hks00.xpr");
        if (modelEntry.size >= 40 && companionEntry.size >= 20 && stemOk &&
            name.slice(-4) === ".xpr" && companionEntry.name.toLowerCase() === name.slice(0, -4) + ".cat")
          choices[idx] = { archive: path, xpr: xpr, cat: cat, stem: name.slice(0, -4) };
      });
      var outfit = opts.outfitId;
      if (outfit === undefined || outfit === null || outfit < 0) outfit = 0;
      var outfits = Object.keys(choices).map(Number).sort(function (a, b) { return a - b; })
        .map(function (i) { return [i, outfitLabel(i)]; });
      if (!(outfit in choices)) err("この衣装はまだ表示できません。");
      var chosen = choices[outfit];
      var archiveData = archives[chosen.archive];
      return Promise.all([
        afsMember(disc, archiveData, chosen.xpr, chosen.stem + ".xpr"),
        afsMember(disc, archiveData, chosen.cat, chosen.stem + ".cat")
      ]).then(function (pair) {
        var session = new FightingSession();
        session._exe = exe;
        session.ultimate = true; session.rig = rig; session.select = select; session.stem = chosen.stem;
        session.model = restoreMember(pair[0], false);
        session.cat = restoreMember(pair[1], true);
        session.joints = jointRecords(session.cat, true, null);
        session.splitWrists = usesSplitWrists(session.joints);
        session.prepared = fightPrepare(rig, select, catSkeletonOffsets(session.cat));
        session.charRecord = { stem: chosen.stem, title: outfitLabel(outfit), outfit_id: outfit, outfits: outfits,
          hairGroups: disc2Hairstyles(opts.fighter, actor.variants, choices) };
        attachFightingSecondary(session, rig, select, opts.fighter);
        return finishFightingSession(disc, session, motArchive, opts.fighter);
      });
    });
  }
  return archive("loadfile.afs").then(function (dvd) {
    var members = {};
    dvd[1].forEach(function (e, i) { members[i] = { name: e.name }; });
    var catalog = fightingWardrobe(rig, { "loadfile.afs": members }, opts.edition, null);
    var bySelect = {};
    catalog.forEach(function (a) { bySelect[a.select] = a; });
    var actor = bySelect[select];
    if (!actor) err("このキャラクターには対応していません。");
    var choices = {}, order = [];
    actor.variants.forEach(function (v) {
      if (!(v.costume in choices)) order.push(v.costume);
      choices[v.costume] = v;
    });
    var allowed = opts.fighter === "kasumi" ? KASUMI_BODY_COSTUMES : null;
    var outfits = order.filter(function (i) {
      var v = choices[i];
      return (!allowed || allowed.indexOf(i) >= 0) && dvd[1][v.xpr].size >= 40 && dvd[1][v.cat].size >= 20;
    }).map(function (i) { return [i, outfitLabel(i)]; });
    var outfit = opts.outfitId;
    if (outfit === undefined || outfit === null || outfit < 0) outfit = DOA3_DEFAULT_OUTFITS[opts.fighter] || 0;
    var available = {};
    outfits.forEach(function (pr) { available[pr[0]] = true; });
    if (!available[outfit]) err("この衣装はまだ表示できません。");
    var chosen = choices[outfit];
    var stem = chosen.stem.toLowerCase();
    return Promise.all([
      afsMember(disc, dvd, chosen.xpr, stem + ".xpr"),
      afsMember(disc, dvd, chosen.cat, stem + ".cat")
    ]).then(function (pair) {
      var session = new FightingSession();
      session._exe = exe;
      session.ultimate = false; session.rig = rig; session.select = select; session.stem = stem;
      session.model = pair[0];
      session.cat = normalizeCompanion(pair[1]);
      var table = rig.word(rig.pos(0x2dc578 + select * 4));
      session.offsets = [];
      for (var i = 0; i < 17; i++) session.offsets.push(munpack(rig.data, rig.pos(table + 16 * i), "3f"));
      var seamSources3 = {};
      session.joints = jointRecords(session.cat, false, seamSources3);
      session.seams = seamSources3;
      session.rigidDraws = rigidDraws(session.cat);
      session.wrists = usesWristMatrices(session.rigidDraws, session.joints);
      session.charRecord = { stem: stem, title: outfitLabel(outfit), outfit_id: outfit, outfits: outfits,
        hairGroups: disc3Hairstyles(opts.fighter, actor.variants, available) };
      attachFightingSecondary(session, rig, select, opts.fighter);
      return finishFightingSession(disc, session, dvd, opts.fighter);
    });
  });
}
FightingSession.load = function (disc, titleId, fighter, outfitId) {
  var ultimate = titleId === "doa2u";
  var edition = ultimate ? "DOA2 Ultimate Disc 2" : "DOA3 Japan 3.1";
  return discFiles(disc).then(function (files) {
    var paths = {};
    files.forEach(function (f) { paths[f[0]] = [f[1], f[2]]; });
    var executable = ultimate ? ("doa2.xbe" in disc.root ? "doa2.xbe" : "default.xbe") : "default.xbe";
    if (!disc.root[executable]) err("ISOに必要な資産がありません (" + executable + ")");
    return discExeBytes(disc, executable).then(function (exe) {
      return buildFightingSession(disc, paths, exe, { ultimate: ultimate, edition: edition, fighter: fighter, outfitId: outfitId });
    });
  });
};
/* Rebuild a fighting session from cached converted data (see app.js's
   IndexedDB cache): the executable bytes, the already-restored model and
   companion bytes, and the raw personal/common motion-bank bytes. This
   performs no ISO reads, no AFS traversal and no XPR restoration — the
   expensive conversion steps of FightingSession.load — it only re-runs
   the in-memory parse of those finished bytes. data: {exe, model, cat,
   personalBank, commonBank, ultimate, stem, select, charRecord}. */
FightingSession.fromCacheData = function (data) {
  if (!data || !data.exe || !data.model || !data.cat || !data.personalBank || !data.charRecord)
    err("キャッシュデータが不完全です。");
  var session = new FightingSession();
  var rig = new Rig(data.exe);
  session._exe = data.exe;
  session._personalBank = data.personalBank;
  session._commonBank = data.commonBank || null;
  session.ultimate = !!data.ultimate;
  session.rig = rig;
  session.select = data.select;
  session.stem = data.stem;
  session.model = data.model;
  session.cat = data.cat;
  session.charRecord = data.charRecord;
  if (session.ultimate) {
    session.joints = jointRecords(session.cat, true, null);
    session.splitWrists = usesSplitWrists(session.joints);
    session.prepared = fightPrepare(rig, data.select, catSkeletonOffsets(session.cat));
  } else {
    var table = rig.word(rig.pos(0x2dc578 + data.select * 4));
    session.offsets = [];
    for (var i = 0; i < 17; i++) session.offsets.push(munpack(rig.data, rig.pos(table + 16 * i), "3f"));
    var seamSourcesC = {};
    session.joints = jointRecords(session.cat, false, seamSourcesC);
    session.seams = seamSourcesC;
    session.rigidDraws = rigidDraws(session.cat);
    session.wrists = usesWristMatrices(session.rigidDraws, session.joints);
  }
  session.clips = parsedFightBanks(session.ultimate, data.personalBank, data.commonBank || null).clips;
  session.catalog = session.clips.frameCounts;
  attachFightingSecondary(session, rig, data.select, data.fighter);
  return session;
};


/* ================= fighting titles: doa2u_hair_normals.py =================
   Disc 2 contact frames and strip normals for hair and garments, plus the
   fighting_hair.py strand simulation shared by DOA2U and DOA3. Ported from
   the repo originals (fighting_hair.py, doa2u_hair_normals.py,
   doa3_cloth.py's Disc3Surface, doa2u_pose.py's rigid strand matrices). */
var CONTACT_FRAMES = {
  130: [6, [16384, 0, 16384]], 131: [7, [16384, -32768, -16384]],
  132: [8, [0, 16384, 0]], 133: [4, [0, -16384, 0]],
  134: [12, [16384, 0, -16384]], 135: [13, [16384, -32768, 16384]],
  136: [14, [0, -16384, 0]], 137: [10, [0, 16384, 0]]
};
/* Port of fighting_hair.vec32: f32-rounds EVERY element of the sequence.
   It is applied both to 3-vectors and to 4x4 matrices (KasumiHair.step's
   worlds/inverses, the skirt solvers' poses/inverses, PelvisCloth's
   parent inverse). An earlier version rounded only the first three
   elements, truncating matrices to [m0, m1, m2]; every transform through
   them then read undefined elements and produced NaN positions in all
   three titles (hair points, DOA3 cloth surfaces, DOAX beach cloth). */
function fhVec(v) { return v.map(f32); }
function fhAdd(a, b) { return [f32(a[0] + b[0]), f32(a[1] + b[1]), f32(a[2] + b[2])]; }
function fhSub(a, b) { return [f32(a[0] - b[0]), f32(a[1] - b[1]), f32(a[2] - b[2])]; }
function fhScale(a, s) { return [f32(a[0] * s), f32(a[1] * s), f32(a[2] * s)]; }
function ultimateLength(delta) {
  var x = f32(delta[0] * delta[0]), y = f32(delta[1] * delta[1]), z = f32(delta[2] * delta[2]);
  var squared = f32(f32(z + y) + x);
  return f32(squared * ultimateInverseLength(squared));
}
function fhUnitNormal(v) {
  var x = f32(v[0] * v[0]), y = f32(v[1] * v[1]), z = f32(v[2] * v[2]);
  var factor = ultimateInverseLength(f32(f32(x + y) + z));
  return v.map(function (c) { return f32(c * factor); });
}
function contactInverse(matrix, x87) {
  var intermediate = x87 ? function (v) { return v; } : f32;
  var rows = [0, 1, 2, 3].map(function (i) { return [matrix[i], matrix[4 + i], matrix[8 + i], matrix[12 + i]]; });
  var scales = rows.map(function (row) { return f32(1 / Math.max.apply(null, row.map(Math.abs))); });
  var order = [0, 1, 2, 3];
  for (var column = 0; column < 4; column++) {
    var pivot = column, best = -Infinity;
    for (var pi = column; pi < 4; pi++) {
      var score = f32(Math.abs(rows[order[pi]][column]) * scales[order[pi]]);
      if (score > best) { best = score; pivot = pi; }
    }
    var tmp = order[column]; order[column] = order[pivot]; order[pivot] = tmp;
    var top = rows[order[column]];
    var inverse = intermediate(1 / top[column]);
    for (var oi = column + 1; oi < 4; oi++) {
      var row = rows[order[oi]];
      var factor = row[column] = f32(row[column] * inverse);
      for (var j = column + 1; j < 4; j++) row[j] = f32(row[j] - intermediate(factor * top[j]));
    }
  }
  var result = [];
  for (var col = 0; col < 4; col++) {
    var solution = [];
    for (var i = 0; i < 4; i++) {
      var index = order[i];
      var value = (index === col) ? 1 : 0;
      for (var j2 = 0; j2 < i; j2++) value = intermediate(value - intermediate(rows[index][j2] * solution[j2]));
      solution.push(f32(value));
    }
    for (var i2 = 3; i2 >= 0; i2--) {
      var row2 = rows[order[i2]];
      var value2 = solution[i2];
      for (var j3 = i2 + 1; j3 < 4; j3++) value2 = intermediate(value2 - intermediate(row2[j3] * solution[j3]));
      solution[i2] = f32(value2 / row2[i2]);
    }
    result = result.concat(solution);
  }
  return result;
}
/* SecondarySurface.read / normals (doa2u_hair_normals.py). `data` is the
   CAT secondary section (a Uint8Array view); offsets are section-local. */
function SecondarySurface(sources, faces, destinations, rest, seeds) {
  this.sources = sources; this.faces = faces; this.destinations = destinations;
  this.rest = rest; this.seeds = seeds;
}
SecondarySurface.read = function (data, at, model, stream, vertexCount, opts) {
  opts = opts || {};
  var soloScratch = !!opts.soloScratch, particleCount = opts.particleCount || 0;
  var hdr = munpack(data, at, "6I");
  var count = hdr[0], sourcesOff = hdr[1], constants = hdr[2], strips = hdr[3], front = hdr[4], back = hdr[5];
  if (!sourcesOff || !(0 < count && count <= Math.floor((data.length - sourcesOff) / 4)))
    err("Unsupported secondary normal source table");
  var offsets = munpack(data, sourcesOff, count + "I");
  if (offsets.some(function (o) { return o % 32 || Math.floor(o / 32) >= vertexCount; }))
    err("Invalid secondary surface position");
  var ids = offsets.map(function (o) { return o ? Math.floor(o / 32) : null; });
  var seeds = {};
  if (constants) {
    while (true) {
      var point = u16(DV(data), constants);
      if (point === 0xffff) break;
      if (point >= count || (point in seeds)) err("Invalid initial secondary normal");
      seeds[point] = munpack(data, constants + 4, "3f");
      constants += 20;
    }
  }
  var faces = [], previous = null;
  while (true) {
    var length = u32(DV(data), strips);
    if (!length) break;
    var parity = u32(DV(data), strips + 4);
    strips += 8;
    var a, b;
    if (parity === 0xffffffff && previous !== null) { a = previous[0]; parity = previous[1]; b = a; }
    else if (parity === 0 || parity === 1) {
      var ab = munpack(data, strips, "2I"); a = ab[0]; b = ab[1]; strips += 8;
    } else err("Invalid secondary strip restart");
    if (length > count) err("Invalid secondary strip length");
    for (var j = 0; j < length; j++) {
      var c = u32(DV(data), strips);
      if (Math.max(a, b, c) >= count || (!soloScratch && [a, b, c].some(function (i) { return ids[i] === null && i >= particleCount; })))
        err("Invalid secondary surface triangle");
      faces.push([a, b, c, (parity + j) % 2]);
      a = b; b = c; strips += 4;
    }
    previous = [a, (parity + length + 1) % 2];
  }
  var dest = {};
  [[1, front], [-1, back]].forEach(function (pr) {
    var sign = pr[0], cursor = pr[1];
    if (!cursor) return;
    for (var point2 = 0; point2 < count; point2++) {
      var copies = u32(DV(data), cursor); cursor += 4;
      if (copies > vertexCount) err("Invalid secondary surface normal count");
      for (var k = 0; k < copies; k++) {
        var off = u32(DV(data), cursor);
        var v = Math.floor(off / 32), component = off % 32;
        if (component !== 12 || v >= vertexCount || (v in dest)) err("Invalid secondary surface normal destination");
        dest[v] = [point2, sign];
        cursor += 4;
      }
    }
  });
  var rest = {};
  var restKeys = {};
  ids.forEach(function (id) { if (id !== null) restKeys[id] = true; });
  Object.keys(dest).forEach(function (v) { restKeys[v] = true; });
  Object.keys(restKeys).forEach(function (v) { rest[v] = munpack(model, stream + 32 * Number(v), "3f"); });
  return new SecondarySurface(ids, faces, dest, rest, seeds);
};
SecondarySurface.prototype.normals = function (positions, particles) {
  particles = particles || [];
  var self = this;
  var points = this.sources.map(function (v, i) {
    if (v !== null) return (v in positions) ? positions[v] : self.rest[v];
    return i < particles.length ? particles[i] : null;
  });
  var accum = points.map(function (_, i) { return (i in self.seeds) ? self.seeds[i].slice() : [0, 0, 0]; });
  this.faces.forEach(function (face) {
    var a = face[0], b = face[1], c = face[2], flipped = face[3];
    var pa = points[a], pb = points[b], pc = points[c];
    var u = [0, 1, 2].map(function (i) { return f32(pb[i] - pa[i]); });
    var v = [0, 1, 2].map(function (i) { return f32(pc[i] - pb[i]); });
    var cross = [[1, 2], [2, 0], [0, 1]].map(function (pr) { return f32(f32(u[pr[0]] * v[pr[1]]) - f32(u[pr[1]] * v[pr[0]])); });
    var direction = fhUnitNormal(flipped ? cross.map(function (n) { return -n; }) : cross);
    [a, b, c].forEach(function (p) { accum[p] = accum[p].map(function (x, i) { return f32(x + direction[i]); }); });
  });
  accum = accum.map(fhUnitNormal);
  var out = {};
  Object.keys(this.destinations).forEach(function (v) {
    var pr = self.destinations[v];
    out[v] = accum[pr[0]].map(function (x) { return x * pr[1]; });
  });
  return out;
};
/* Disc3Surface (doa3_cloth.py): DOA3's normal writer. */
function Disc3Surface(sources, faces, destinations, rest, seeds) {
  SecondarySurface.call(this, sources, faces, destinations, rest, seeds);
}
Disc3Surface.prototype = Object.create(SecondarySurface.prototype);
Disc3Surface.read = function (data, at, model, stream, vertexCount, opts) {
  var s = SecondarySurface.read(data, at, model, stream, vertexCount, opts);
  return new Disc3Surface(s.sources, s.faces, s.destinations, s.rest, s.seeds);
};
Disc3Surface.prototype.normals = function (positions, particles) {
  particles = particles || [];
  var self = this;
  var points = this.sources.map(function (v, i) {
    if (v !== null) return (v in positions) ? positions[v] : self.rest[v];
    return i < particles.length ? particles[i] : [0, 0, 0];
  });
  var accum = points.map(function (_, i) { return (i in self.seeds) ? self.seeds[i].slice() : [0, 0, 0]; });
  this.faces.forEach(function (face) {
    var a = face[0], b = face[1], c = face[2], flipped = face[3];
    var u = points[b].map(function (x, i) { return f32(x - points[a][i]); });
    var v = points[c].map(function (x, i) { return f32(x - points[b][i]); });
    if (flipped) { var t = u; u = v; v = t; }
    var x = u[1] * v[2] - u[2] * v[1], y = u[2] * v[0] - u[0] * v[2], z = u[0] * v[1] - u[1] * v[0];
    var length = Math.sqrt(x * x + y * y + z * f32(z));
    var inv = length ? 1 / length : 0;
    var fn = [x * inv, y * inv, f32(f32(z) * inv)];
    [a, b, c].forEach(function (p) { accum[p] = accum[p].map(function (old, i) { return f32(old + fn[i]); }); });
  });
  accum = accum.map(function (vector) {
    var length = Math.hypot(vector[0], vector[1], vector[2]);
    return length ? vector.map(function (c) { return f32(c / length); }) : vector;
  });
  var out = {};
  Object.keys(this.destinations).forEach(function (v) {
    var pr = self.destinations[v];
    out[v] = accum[pr[0]].map(function (x) { return x * pr[1]; });
  });
  return out;
};

/* ================= fighting titles: fighting_hair.py ================= */
function fhBoneTransform(matrix, v, point, ultimate) {
  if (!ultimate) return jxyz(matrix, v, point).map(f32);
  var x = v[0], y = v[1], z = v[2], result = [];
  for (var i = 0; i < 3; i++) {
    var a = f32(x * matrix[i]), b = f32(y * matrix[4 + i]), c = f32(z * matrix[8 + i]);
    result.push(point ? f32(f32(a + b) + f32(c + matrix[12 + i])) : f32(a + f32(b + c)));
  }
  return result;
}
function fhNormalized(v, length, ultimate) {
  if (ultimate) {
    var x = f32(v[0] * v[0]), y = f32(v[1] * v[1]), z = f32(v[2] * v[2]);
    var squared = f32(f32(x + y) + z);
    var factor = length * ultimateInverseLength(squared);
    return v.map(function (c) { return f32(c * factor); });
  }
  var size = Math.hypot(v[0], v[1], v[2]);
  var f = size ? length / size : 0;
  return fhVec(fhScale(v, f));
}
function capsuleProfile(height, low, high, bottom, top) {
  if (height > high) return [height - high, top];
  if (height <= low) return [height - low, bottom];
  return [0, f32(bottom + (height - low) / (high - low) * (top - bottom))];
}
function projectContact(kind, args, point, ultimate) {
  var i;
  if (kind === 6 && !ultimate) {
    var axis = Math.trunc(args[0]);
    var su = [[2, 1], [0, 2], [0, 1]][axis];
    var side = su[0], up = su[1];
    var delta = point.slice();
    delta[side] = f32(point[side] - args[1]);
    delta[up] = point[up] - args[2];
    delta[axis] = f32(point[axis] - Math.max(args[4], Math.min(args[5], point[axis])));
    var size6 = f32(Math.hypot(delta[0], delta[1], delta[2]));
    if (size6 <= args[3]) return [point, false];
    var factor6 = (args[3] - size6) / size6;
    return [point.map(function (a, k) { return f32(a + delta[k] * factor6); }), true];
  }
  if (ultimate && kind === 8) return [point, false];
  var center, radius;
  if (kind === 0) {
    var distances = [];
    for (i = 0; i < 3; i++) { distances.push(f32(point[i] - args[2 * i])); distances.push(f32(args[2 * i + 1] - point[i])); }
    var face = 0;
    for (i = 1; i < 6; i++) if (distances[i] < distances[face]) face = i;
    var distance0 = distances[face];
    if (distance0 < 0) return [point, false];
    var axis0 = Math.floor(face / 2);
    var projected = point.slice();
    projected[axis0] = f32(point[axis0] + (face % 2 ? distance0 : -distance0));
    return [projected, true];
  }
  if (kind === 5) {
    var clamped = point.map(function (value, k) { return Math.max(args[2 * k], Math.min(args[2 * k + 1], value)); });
    return [clamped, clamped.some(function (value, k) { return value !== point[k]; })];
  }
  if (kind === 1) {
    var inside = true;
    for (i = 0; i < 3; i++) if (!(args[2 * i] < point[i] && point[i] < args[2 * i + 1])) inside = false;
    if (!inside) return [point, false];
    radius = f32((args[5] - args[4]) * 0.5);
    center = [];
    for (i = 0; i < 2; i++) {
      var hi = args[2 * i + 1] - radius, lo = args[2 * i] + radius;
      if (ultimate) { hi = f32(hi); lo = f32(lo); }
      center.push(point[i] > hi ? hi : Math.max(point[i], lo));
    }
    var centerZ = args[4] + radius;
    center.push(ultimate ? f32(centerZ) : centerZ);
  } else if (kind === 2) {
    if (args[0] === 1) center = [args[1], Math.max(args[4], Math.min(args[5], point[1])), args[2]];
    else if (args[0] === 0) center = [Math.max(args[4], Math.min(args[5], point[0])), args[2], args[1]];
    else if (args[0] === 2) center = [args[1], args[2], Math.max(args[4], Math.min(args[5], point[2]))];
    else err("Unsupported hair capsule axis");
    radius = args[3];
  } else if (kind === 7 && !ultimate) {
    var pr7 = capsuleProfile(point[2], args[4], args[5], args[2], args[3]);
    var axial7 = pr7[0], radius7 = pr7[1];
    var delta7 = [f32(point[0] - args[0]), point[1] - args[1], axial7];
    var distance7 = Math.hypot(delta7[0], delta7[1], delta7[2]);
    if (distance7 >= radius7) return [point, false];
    var size7 = f32(distance7);
    var factor7 = size7 ? f32((radius7 - size7) / size7) : 1;
    return [point.map(function (value, k) { return f32(value + delta7[k] * factor7); }), true];
  } else if (ultimate && kind === 7) {
    var height7 = point[2];
    center = [args[0], args[1], Math.max(args[4], Math.min(height7, args[5]))];
    if (height7 < args[4]) radius = args[2];
    else if (height7 > args[5]) radius = args[3];
    else {
      var fraction7 = f32(f32(height7 - args[4]) / f32(args[5] - args[4]));
      radius = f32(args[2] + f32(fraction7 * f32(args[3] - args[2])));
    }
  } else if (kind === 3) {
    center = args.slice(0, 3); radius = args[3];
  } else if (kind === 4) {
    var radii = args.slice(3, 6);
    if (!ultimate) {
      var local4 = point.map(function (v, k) { return (v - args[k]) / radii[k]; });
      local4[0] = f32(local4[0]); local4[1] = f32(local4[1]);
      var distance4 = Math.hypot(local4[0], local4[1], local4[2]);
      if (distance4 >= 1) return [point, false];
      var distance4f = f32(distance4);
      var scale4 = distance4f ? (1 - distance4f) / distance4f : 1;
      return [point.map(function (v, k) { return f32(v + local4[k] * scale4 * radii[k]); }), true];
    }
    var local4u = point.map(function (v, k) { return f32(f32(v - args[k]) / radii[k]); });
    var distance4u = ultimateLength(local4u);
    if (distance4u >= 1) return [point, false];
    var scale4u = distance4u ? f32(f32(1 - distance4u) / distance4u) : 1;
    return [point.map(function (v, k) { return f32(v + f32(f32(local4u[k] * scale4u) * radii[k])); }), true];
  } else {
    err("Unsupported fighting-game hair contact");
  }
  var deltaC = point.map(function (v, k) { return v - center[k]; });
  if (ultimate) {
    deltaC = deltaC.map(f32);
    var distU = ultimateLength((kind === 2 && args[0] === 0) ? deltaC.slice().reverse() : deltaC);
    if (distU >= radius) return [point, false];
    var scaleU = distU ? f32(f32(radius - distU) / distU) : 1;
    return [point.map(function (v, k) { return f32(v + f32(deltaC[k] * scaleU)); }), true];
  }
  var retained = (kind === 2 && (args[0] === 0 || args[0] === 2)) ? 1 : 2;
  var deltaN = deltaC.map(function (value, ax) { return ax === retained ? value : f32(value); });
  var lengthN = Math.hypot(deltaN[0], deltaN[1], deltaN[2]);
  var distanceN = f32(lengthN);
  if ((kind === 3 ? lengthN : distanceN) >= radius) return [point, false];
  if (distanceN === 0) return [point, true];
  var scaleN = (radius - distanceN) / distanceN;
  return [point.map(function (v, k) { return v + deltaN[k] * scaleN; }), true];
}
function strandVertices(data, pointsOff, copiesOff, links, vertexCount) {
  var rings = [], points = pointsOff, copies = copiesOff;
  for (var li = 0; li < links; li++) {
    var ring = {};
    while (true) {
      var point = munpack(data, points, "3f"); points += 16;
      if (point[0] === 999) break;
      if (!point.every(isFinite)) err("Non-finite hair coordinate");
      while (true) {
        var dest = u32(DV(data), copies); copies += 4;
        if (dest === 0xffffffff) break;
        var vertex = Math.floor((dest & ~1) / 32), remainder = (dest & ~1) % 32;
        if (remainder || vertex >= vertexCount) err("Hair vertex outside its rigid stream");
        ring[vertex] = point;
        if (!(dest & 1)) break;
      }
    }
    rings.push(ring);
  }
  return rings;
}
function garmentBinding(selector, obj, parent) {
  if (selector === 0xfffe) return [parent, obj];
  return (selector === 0xfffd || selector === 0xffff) ? obj : selector;
}
function HeadAttachment(parent, obj, offset) { this.parent = parent; this.obj = obj; this.offset = offset; }
HeadAttachment.read = function (cat) {
  var se = munpack(cat, 8, "2I"), start = se[0], end = se[1];
  var data = cat.subarray(start, end);
  var props = [];
  for (var index = 0; index + 7 < data.length; index += 8) {
    var kp = munpack(data, index, "2I"), kind = kp[0], pos = kp[1];
    if (kind === 255) break;
    if (kind === 0 && data[pos + 2]) {
      var mode = data[pos], parent = data[pos + 1], publish = data[pos + 2];
      if (mode !== 1 || parent !== 1 || publish !== 1 || munpack(data, pos + 44, "3H").some(function (v) { return v !== 0; }))
        err("Unsupported accessory parent transform");
      props.push(new HeadAttachment(parent, u16(DV(data), pos + 50), munpack(data, pos + 28, "3f")));
    }
  }
  if (props.length !== 1) err("Missing unique accessory parent");
  return props[0];
};
HeadAttachment.prototype.matrix = function (worlds, ultimate) {
  var parent = worlds[this.parent].slice();
  if (ultimate) return moveMatrix(parent, this.offset);
  var t = jxyz(parent, this.offset, true);
  parent[12] = t[0]; parent[13] = t[1]; parent[14] = t[2];
  return parent;
};
/* One CAT strand record (fighting_hair.Strand). copies: {obj: [ring,...]};
   contacts: [[bone, [[_,kind,args],...]], ...] grouped by bone. */
function FhStrand(o) { Object.assign(this, o); }
Object.defineProperty(FhStrand.prototype, "drawObjects", { get: function () {
  if (this.rigidObjects.length) return this.rigidObjects;
  return this.separateDraw ? Object.keys(this.copies).map(Number) : [];
} });
function readHeadStrands(model, cat, ultimate, bodyObjects, extraContactBones) {
  bodyObjects = bodyObjects || [];
  var se = munpack(cat, 8, "2I"), start = se[0], end = se[1];
  if (!(0 < start && start < end && end <= cat.length)) err("Invalid secondary section");
  var data = cat.subarray(start, end);
  var bones = ultimate ? range(17).concat(Object.keys(CONTACT_FRAMES).map(Number)) : range(17).concat([19, 20]);
  /* hks00 only (passed by KasumiHair's caller for that stem): its
     head strands #10-12 carry a kind-1 contact box on bone 23, the
     spine — a frame the fighting whitelist never admitted, which
     is why its ponytail could only render rigid. The box is real
     authored data in spine space (on #10/#11: x [-0.275, 0.275],
     y [-0.118, 0.175], z [-0.09, 0.132] — a distinct, lower volume
     than the same strands' bone-0 chest box, whose y reaches
     0.254 in chest space), and the fighting pose bank places
     bone 23 on exactly the frame the volume was authored against
     (fightDerivedBones / fightTorso's chained branch: pelvis at
     the rig's spine offset, which is zero on this rig, so the
     spine frame is the pelvis frame the chain starts from).
     Admitting 23 only for hks00 leaves every other costume's
     strand parse — and therefore its hair behaviour — untouched. */
  if (extraContactBones) bones = bones.concat(extraContactBones);
  var shapesSupported = ultimate ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
  var out = [];
  for (var offset = 0; offset + 7 < data.length; offset += 8) {
    var kp = munpack(data, offset, "2I"), kind = kp[0], p = kp[1];
    if (kind === 255) return out;
    if (kind !== 1) continue;
    var head4 = munpack(data, p, "4B"), count = head4[0], parent = head4[1], source = head4[2], mode = head4[3];
    if (parent !== 1) {
      if (!bodyObjects.length) continue;
      var target = u32(DV(data), p + 76);
      var sel = munpack(data, target, "2H");
      var selected = garmentBinding(sel[0], sel[1], parent);
      if (!bodyContains(bodyObjects, selected)) continue;
    }
    var anchorOffset = u32(DV(data), p + 68);
    var fixedRoot = !anchorOffset;
    var anchor = null;
    if (anchorOffset && ultimate && parent !== 1) {
      if (source >= u32(DV(model), 24) || anchorOffset % 32) err("Invalid strand anchor");
      var meshPtr = u32(DV(model), 40 + 4 * source);
      if (!bytesEq(DV(model), meshPtr, "OBJ\0")) err("Unsupported strand anchor mesh");
      var vs = munpack(model, meshPtr + 32, "2I"), vertices = vs[0], stream = vs[1];
      if (Math.floor(anchorOffset / 32) >= vertices || stream + 32 * vertices > model.length) err("Invalid strand anchor vertex");
      anchor = munpack(model, stream + anchorOffset, "3f");
    }
    var fixedDraw = (!ultimate && mode === 0 && count === 1 && fixedRoot &&
      f32r(DV(data), p + 4) === 0 && munpack(data, p + 36, "3f").join() === "0,0,0");
    if (!(1 <= count && count <= 16) || (parent >= 17 && parent !== (ultimate ? 128 : 255)) ||
        ((mode !== 1 && mode !== 3) && !fixedDraw) || (!fixedRoot && anchor === null))
      err("Unsupported strand binding");
    var contact = u32(DV(data), p + 72);
    var shapes = [];
    while (contact && data[contact + 1] !== 255) {
      var bone = data[contact], typ = data[contact + 1];
      var args = munpack(data, contact + 4, "6f");
      if (bones.indexOf(bone) < 0 || shapesSupported.indexOf(typ) < 0) err("Unsupported head-chain contact");
      shapes.push([bone, typ, args]);
      contact += 28;
    }
    var groups = [];
    shapes.forEach(function (s) {
      var last = groups[groups.length - 1];
      if (last && last[0] === s[0]) last[1].push(s); else groups.push([s[0], [s]]);
    });
    var sibling = u32(DV(data), p + 96);
    var copies = {}, surfaces = {}, rigidObjects = [];
    var blocks = [p + 76, sibling];
    var head = null, separateDraw = false;
    for (var bi = 0; bi < blocks.length; bi++) {
      var block = blocks[bi];
      if (!block) continue;
      var rp = munpack(data, block, "3I"), resource = rp[0], positions = rp[1], destinations = rp[2];
      var rs = munpack(data, resource, "2H"), selector = rs[0], oid = rs[1];
      var publishesFrame = !ultimate && selector === 0xfffd;
      var rigidDraw = (selector < 0x1000 || publishesFrame) && fixedRoot && !sibling;
      if (!ultimate) rigidDraw = rigidDraw && !(positions || destinations);
      if (rigidDraw) {
        rigidObjects = munpack(data, resource + (publishesFrame ? 2 : 0), count + "H");
        rigidObjects.forEach(function (obj) {
          if (obj >= u32(DV(model), 24)) err("Invalid rigid chain object");
          var mp = u32(DV(model), 40 + 4 * obj);
          if (!bytesEq(DV(model), mp, "OBJ\0")) err("Expected a rigid chain object");
          copies[obj] = range(count).map(function () { return {}; });
        });
        head = rigidObjects[0]; separateDraw = true;
        continue;
      }
      var direct = selector === 0xffff && (ultimate || (block === p + 76 && !sibling));
      if (block === sibling && direct !== separateDraw) err("Mixed coordinate spaces in a paired strand");
      if (((selector !== 0xfffe && !direct) || oid >= u32(DV(model), 24) || (oid in copies)))
        err("Unexpected hair mesh selector");
      if (block === p + 76) { head = oid; separateDraw = direct; }
      var objPtr = u32(DV(model), 40 + 4 * oid);
      if (!bytesEq(DV(model), objPtr, "OBJ\0")) err("Expected a rigid hair mesh");
      var ss = munpack(model, objPtr + (ultimate ? 32 : 16), "2I"), size = ss[0], stream2 = ss[1];
      if (size > 65536 || stream2 + 32 * size > model.length) err("Invalid hair vertex stream");
      var relation = u32(DV(data), block + 16);
      if (relation) {
        surfaces[oid] = ultimate
          ? SecondarySurface.read(data, relation, model, stream2, size)
          : Disc3Surface.read(data, relation, model, stream2, size, { soloScratch: true });
      }
      copies[oid] = strandVertices(data, positions, destinations, count, size);
    }
    var a = munpack(data, p + 4, "16f");
    out.push(new FhStrand({
      length: a[0], gravity: a[1], follow: a[2], damping: a[3],
      root: anchor !== null ? anchor : a.slice(4, 7), bias: a.slice(8, 11),
      decay: a[12], bend: a[13], limit: a[15], contacts: groups,
      head: head, copies: copies, separateDraw: separateDraw, rigidObjects: rigidObjects,
      surfaces: surfaces, parent: parent, mode: mode,
      anchorSource: anchor !== null ? [source, Math.floor(anchorOffset / 32)] : null
    }));
  }
  err("Missing end of secondary directory");
}
function bodyContains(list, selected) {
  return list.some(function (item) {
    if (Array.isArray(selected)) return Array.isArray(item) && item[0] === selected[0] && item[1] === selected[1];
    return item === selected;
  });
}
function fhConstrainContact(contacts, anchor, direction, length, worlds, inverses, ultimate) {
  var end = fhVec(fhAdd(anchor, direction));
  contacts.forEach(function (group, i) {
    var bone = group[0], shapes = group[1];
    var local = fhBoneTransform(inverses[bone], end, true, ultimate);
    var changed = false;
    shapes.forEach(function (s) {
      var res = projectContact(s[1], s[2], local, ultimate);
      local = fhVec(res[0]);
      changed = changed || res[1];
    });
    if (changed || i === contacts.length - 1) end = fhBoneTransform(worlds[bone], local, true, ultimate);
  });
  if (contacts.length) {
    direction = fhVec(fhSub(end, anchor));
    if (!ultimate) direction = fhNormalized(direction, length, false);
  }
  return direction;
}
function fhConstrain(strand, anchor, direction, worlds, inverses, ultimate) {
  var length = strand.length;
  direction = fhConstrainContact(strand.contacts, anchor, direction, length, worlds, inverses, ultimate);
  var x = direction[0], y = direction[1], z = direction[2];
  if (ultimate) y = Math.max(-length, Math.min(length, y));
  var floor = f32(0.003);
  var endpointY = ultimate ? f32(anchor[1] + y) : anchor[1] + y;
  if (endpointY < floor) {
    y = Math.min(f32(floor - anchor[1]), length);
    var radius;
    if (ultimate) {
      var squared = Math.abs(f32(f32(length * length) - f32(y * y)));
      radius = f32(squared * ultimateInverseLength(squared));
    } else {
      radius = f32(Math.sqrt(Math.max(0, length * length - y * y)));
    }
    var n = fhNormalized([(x || z) ? x : 1, 0, z], radius, ultimate);
    x = n[0]; z = n[2];
  }
  return [x, y, z];
}
function fhNextLinks(strand, last, worlds, inverses, ultimate) {
  if (strand.mode === 0 && last && !ultimate) return last;
  var anchor = fhBoneTransform(worlds[strand.parent], strand.root, true, ultimate);
  var bias = fhBoneTransform(worlds[strand.parent], strand.bias, false, ultimate);
  var gravity = strand.gravity * 0.5;
  var updated = [];
  var linkCount = strand.copies[strand.head].length;
  for (var i = 0; i < linkCount; i++) {
    var nextBias = fhVec(fhScale(bias, strand.decay));
    var shift, velocity, candidate;
    if (!last) {
      shift = [0, 0, 0];
      var denom = ultimate ? f32(1 - strand.damping) : 1 - strand.damping;
      var vy = (0 <= strand.damping && strand.damping < 1) ? -gravity / denom : -gravity;
      velocity = [0, f32(vy), 0];
      var initial = fhAdd(bias, velocity);
      var prior = i ? updated[i - 1][1] : bias;
      if (ultimate) {
        initial = fhVec(initial);
        var bendU = fhVec(fhScale(fhVec(fhSub(prior, initial)), strand.bend));
        candidate = fhVec(fhAdd(initial, bendU));
      } else {
        var d0 = fhSub(prior, initial);
        var bendN = [f32(d0[0] * strand.bend), d0[1] * strand.bend, f32(f32(d0[2]) * strand.bend)];
        candidate = fhVec(fhAdd(initial, bendN));
      }
    } else {
      var old = last[i];
      shift = fhVec(fhSub(old[0], anchor));
      velocity = fhVec(fhScale(fhVec(fhSub(fhVec(fhAdd(old[2], shift)), old[3])), strand.damping));
      velocity = [velocity[0], f32(velocity[1] - gravity), velocity[2]];
      var prior2 = i ? updated[i - 1][1] : nextBias;
      if (ultimate) {
        var accel = fhVec(fhAdd(velocity, fhVec(fhScale(shift, strand.follow))));
        accel = fhVec(fhAdd(bias, accel));
        var bendU2 = fhVec(fhScale(fhVec(fhSub(prior2, old[1])), strand.bend));
        accel = fhVec(fhAdd(accel, bendU2));
        var sizeU = ultimateLength(accel.slice().reverse());
        if (sizeU > strand.limit) accel = fhVec(fhScale(accel, f32(strand.limit / sizeU)));
      } else {
        var sc = fhScale(shift, strand.follow);
        var bd = fhSub(prior2, old[1]);
        var ax = f32(bias[0] + (sc[0] + velocity[0]));
        var ay = bias[1] + (f32(sc[1]) + velocity[1]);
        var az = bias[2] + f32(f32(sc[2]) + velocity[2]);
        var accelN = fhVec([f32(ax + f32(bd[0] * strand.bend)), ay + bd[1] * strand.bend, f32(az + f32(f32(bd[2]) * strand.bend))]);
        var sizeN = Math.hypot(accelN[0], accelN[1], accelN[2]);
        if (sizeN > strand.limit) { var sn = fhScale(accelN, strand.limit / sizeN); accelN = [sn[0], sn[1], f32(sn[2])]; }
        accel = accelN;
      }
      candidate = fhVec(fhAdd(old[1], accel));
    }
    var direction = fhNormalized(candidate, strand.length, ultimate);
    direction = fhConstrain(strand, anchor, direction, worlds, inverses, ultimate);
    updated.push([anchor, direction, velocity, shift]);
    anchor = fhVec(fhAdd(anchor, direction));
    bias = nextBias;
  }
  return updated;
}
function disc3StrandAxes(direction) {
  var tx = direction[0], ty = direction[1], tz = direction[2];
  var units = f32(65536 / (Math.PI * 2)), radians = f32((Math.PI * 2) / 65536);
  var pitch = (32768 - Math.trunc(-units * Math.atan2(tz, ty))) * radians;
  var roll = Math.trunc(units * Math.atan2(tx, Math.hypot(ty, tz))) * radians;
  var sx = f32(Math.sin(pitch)), cx = f32(Math.cos(pitch)), sz = f32(Math.sin(roll)), cz = f32(Math.cos(roll));
  return [[cz, f32(sz * cx), f32(sz * sx)], [-sz, f32(cz * cx), f32(cz * sx)], [0, -sx, cx]];
}
function fhVertexFrames(root, links, inverse, ultimate) {
  var directions = links.map(function (state) { return fhBoneTransform(inverse, state[1], false, ultimate); });
  var origin = root, frames = [];
  directions.forEach(function (direction, i) {
    origin = fhVec(fhAdd(origin, direction));
    var tangent = (i + 1 < directions.length) ? fhVec(fhAdd(direction, directions[i + 1])) : direction;
    var x, y, z;
    if (ultimate) {
      y = fhNormalized(tangent, -1, true);
      z = fhNormalized([0, -y[2], y[1]], 1, true);
      x = [f32(f32(y[1] * z[2]) - f32(y[2] * z[1])), f32(-y[0] * z[2]), f32(y[0] * z[1])];
    } else {
      var axes = disc3StrandAxes(tangent); x = axes[0]; y = axes[1]; z = axes[2];
    }
    frames.push(x.concat([0], y, [0], z, [0], origin, [1]));
  });
  return frames;
}
function disc2ContactFrame(parent, angles) {
  var matrix = parent.slice();
  for (var axis = 0; axis < 3; axis++) {
    if (angles[axis]) matrix = rotateUnits(matrix, axis, angles[axis], false);
  }
  return [matrix, contactInverse(matrix, false)];
}
function strandAngleUnits(y, x) { return Math.trunc(atanRadians(y, x) * ANGLE_UNITS); }
function rigidStrandMatrices(head, inverse, strand, links) {
  var posM = moveMatrix(head, strand.root);
  var position = posM.slice(12, 15), out = [];
  links.forEach(function (link) {
    var direction = link[1];
    var bv = fhBoneTransform(inverse, direction, false, true);
    var x = bv[0], y = bv[1], z = bv[2], matrix;
    if (strand.mode === 3) {
      matrix = rotateUnits(head, 1, strandAngleUnits(x, z) - 16384, false);
      matrix = rotateUnits(matrix, 2, strandAngleUnits(y, ultimateLength([x, 0, z])) + 16384, false);
    } else {
      matrix = rotateUnits(head, 0, 32768 + strandAngleUnits(z, y), false);
      matrix = rotateUnits(matrix, 2, strandAngleUnits(x, ultimateLength([0, y, z])), false);
    }
    matrix[12] = position[0]; matrix[13] = position[1]; matrix[14] = position[2];
    out.push(matrix);
    var next = moveMatrix(matrix, [0, -strand.length, 0]);
    position = next.slice(12, 15);
  });
  return out;
}
function disc3RigidMatrices(parent, inverse, strand, links) {
  var t = jxyz(parent, strand.root, true);
  var position = [t[0], t[1], t[2]], out = [];
  if (strand.mode === 0) {
    var m0 = parent.slice(); m0[12] = position[0]; m0[13] = position[1]; m0[14] = position[2];
    out.push(m0);
    return out;
  }
  links.forEach(function (link) {
    var axes = disc3StrandAxes(fhBoneTransform(inverse, link[1], false, false));
    var local = axes[0].concat([0], axes[1], [0], axes[2], [0], [0, 0, 0], [1]);
    var matrix = matMultiply(local, parent);
    matrix[12] = position[0]; matrix[13] = position[1]; matrix[14] = position[2];
    out.push(matrix);
    var np = jxyz(matrix, [0, -strand.length, 0], true);
    position = [np[0], np[1], np[2]];
  });
  return out;
}
function StrandSurfaces(tables) {
  this.tables = tables;
  this.rest = {}; this.destinations = {};
  var self = this;
  tables.forEach(function (table) {
    Object.keys(table.rest).forEach(function (v) { self.rest[v] = table.rest[v]; });
    Object.keys(table.destinations).forEach(function (v) { self.destinations[v] = true; });
  });
}
StrandSurfaces.prototype.normals = function (positions) {
  var out = {};
  this.tables.forEach(function (table) {
    var n = table.normals(positions);
    Object.keys(n).forEach(function (v) { out[v] = n[v]; });
  });
  return out;
};
/* KasumiHair (fighting_hair.py): one independent history per actor. */
function KasumiHair(model, cat, ultimate, bodyObjects, extraContactBones) {
  this.ultimate = ultimate;
  this.strands = readHeadStrands(model, cat, ultimate, bodyObjects || [], extraContactBones);
  if (!this.strands.length) err("Missing head chain");
  var self = this;
  this.wristStrand = this.strands.some(function (s) { return s.parent === 4 || s.parent === 10; });
  var primary = this.strands.filter(function (s) { return s.parent === 1 && !s.separateDraw; });
  this.head = primary.length ? primary[0].head : this.strands[0].head;
  if (primary.some(function (s) { return s.head !== self.head; })) err("Inconsistent primary hair target");
  this.propSlot = ultimate ? 128 : 255;
  this.prop = this.strands.some(function (s) { return s.parent === self.propSlot; }) ? HeadAttachment.read(cat) : null;
  this.directParts = this.prop ? [[this.prop.parent, this.prop.obj, this.prop.offset]] : [];
  this.rigidIndices = {};
  if (this.prop) this.rigidIndices[0] = true;
  this.strands.forEach(function (strand) {
    strand.drawObjects.forEach(function (obj) {
      if (strand.rigidObjects.length) self.rigidIndices[self.directParts.length] = true;
      var parent = strand.parent, root = strand.root;
      if (parent === self.propSlot) { parent = self.prop.parent; root = root.map(function (v, i) { return v + self.prop.offset[i]; }); }
      self.directParts.push([parent, obj, root]);
    });
  });
  this.directObjects = this.directParts.map(function (p) { return p[1]; });
  var vertexStrands = this.strands.filter(function (s) { return !s.rigidObjects.length; });
  this.targetBones = {};
  vertexStrands.forEach(function (s) { Object.keys(s.copies).forEach(function (obj) { self.targetBones[obj] = s.parent; }); });
  this.drawOffsets = {};
  vertexStrands.forEach(function (s) {
    if (s.separateDraw) Object.keys(s.copies).forEach(function (obj) { self.drawOffsets[obj] = s.root; });
  });
  this.targets = {};
  this.strands.forEach(function (s) { Object.keys(s.copies).forEach(function (obj) { self.targets[obj] = true; }); });
  if (this.prop) this.targets[this.prop.obj] = true;
  if (vertexStrands.some(function (s) { return Object.keys(s.copies).some(function (obj) { return self.targetBones[obj] !== s.parent; }); }))
    err("Conflicting vertex update coordinate spaces");
  if (this.prop) {
    this.directParts.forEach(function (part) {
      var obj = part[1];
      if (self.targetBones[obj] === self.propSlot) { self.targetBones[obj] = part[0]; self.drawOffsets[obj] = part[2]; }
    });
  }
  var contactBones = {};
  this.strands.forEach(function (s) { s.contacts.forEach(function (g) { contactBones[g[0]] = true; }); });
  this.extended = {};
  Object.keys(contactBones).forEach(function (k) { if (Number(k) >= 128) self.extended[k] = CONTACT_FRAMES[k]; });
  var parents = {};
  Object.keys(this.extended).forEach(function (k) { parents[self.extended[k][0]] = true; });
  var wc = {};
  this.strands.forEach(function (s) { wc[s.parent === self.propSlot ? self.prop.parent : s.parent] = true; });
  Object.keys(contactBones).forEach(function (k) { if (Number(k) < 128) wc[k] = true; });
  Object.keys(parents).forEach(function (k) { wc[k] = true; });
  this.worldCount = 1 + Math.max.apply(null, Object.keys(wc).map(Number));
  var tables = {};
  this.strands.forEach(function (s) {
    Object.keys(s.surfaces).forEach(function (obj) { (tables[obj] = tables[obj] || []).push(s.surfaces[obj]); });
  });
  this.surfaces = {};
  Object.keys(tables).forEach(function (obj) {
    self.surfaces[obj] = tables[obj].length === 1 ? tables[obj][0] : new StrandSurfaces(tables[obj]);
  });
  this.links = this.strands.map(function () { return null; });
  this.attached = [];
  this.strands.forEach(function (s) { if (s.anchorSource) self.attached.push([s, s.root]); });
}
KasumiHair.prototype.updateAnchors = function (chest, clip, tick) {
  if (!chest) return;
  this.attached.forEach(function (pair) {
    var strand = pair[0], rest = pair[1];
    var obj = strand.anchorSource[0], vertex = strand.anchorSource[1];
    if (obj !== chest.obj || !(vertex in chest.shapes)) return;
    strand.root = tick ? Disc2Chest.position(chest.shapes[vertex], chest.weight(clip, tick - 1)) : rest;
    if (strand.separateDraw) {
      var self = this;
      strand.drawObjects.forEach(function (oid) { self.drawOffsets[oid] = strand.root; });
    }
  }, this);
};
KasumiHair.prototype.step = function (worldsIn, emitVertices) {
  if (emitVertices === undefined) emitVertices = true;
  var worlds = worldsIn.slice(0, this.worldCount);
  var inverses = worlds.map(function (m) { return fhVec(inverseAffine(m)); });
  worlds = worlds.map(function (m) { return fhVec(m); });
  var self = this;
  var useDict = Object.keys(this.extended).length || this.prop;
  var wMap = worlds, iMap = inverses;
  if (useDict) {
    wMap = {}; iMap = {};
    worlds.forEach(function (m, i) { wMap[i] = m; });
    inverses.forEach(function (m, i) { iMap[i] = m; });
    if (this.prop) {
      var pm = this.prop.matrix(wMap, this.ultimate);
      wMap[this.propSlot] = pm;
      iMap[this.propSlot] = contactInverse(pm, !this.ultimate);
    }
    var self = this;
    Object.keys(this.extended).forEach(function (slot) {
      var pr = self.extended[slot];
      var frame = disc2ContactFrame(wMap[pr[0]], pr[1]);
      wMap[slot] = frame[0]; iMap[slot] = frame[1];
    });
  }
  var self2 = this;
  this.links = this.strands.map(function (s, i) { return fhNextLinks(s, self2.links[i], wMap, iMap, self2.ultimate); });
  if (!emitVertices) return undefined;
  var positions = {};
  Object.keys(this.targets).forEach(function (oid) { positions[oid] = {}; });
  this.strands.forEach(function (strand, si) {
    if (strand.rigidObjects.length) return;
    var links = self2.links[si];
    var origin = strand.separateDraw ? [0, 0, 0] : strand.root;
    var frames = fhVertexFrames(origin, links, iMap[strand.parent], self2.ultimate);
    frames.forEach(function (matrix, i) {
      Object.keys(strand.copies).forEach(function (oid) {
        var rings = strand.copies[oid];
        var ring = rings[i];
        if (!ring) return;
        Object.keys(ring).forEach(function (vertex) {
          positions[oid][vertex] = fhBoneTransform(matrix, ring[vertex], true, self2.ultimate);
        });
      });
    });
  });
  return positions;
};
KasumiHair.prototype.rigidMatrices = function (worlds) {
  if (!Object.keys(this.rigidIndices).length) return {};
  var result = {}, self = this;
  var propMatrix = this.prop ? this.prop.matrix(worlds, this.ultimate) : null;
  if (this.prop) result[0] = propMatrix;
  var drawIndex = this.prop ? 1 : 0;
  this.strands.forEach(function (strand) {
    if (strand.rigidObjects.length) {
      var parent = strand.parent === self.propSlot ? propMatrix : worlds[strand.parent];
      var inverse = strand.parent === self.propSlot
        ? contactInverse(parent, !self.ultimate)
        : fhVec(inverseAffine(parent));
      var matrices = self.ultimate
        ? rigidStrandMatrices(parent, inverse, strand, self.links[self.strands.indexOf(strand)])
        : disc3RigidMatrices(parent, inverse, strand, self.links[self.strands.indexOf(strand)]);
      matrices.forEach(function (matrix, k) { result[drawIndex + k] = matrix; });
    }
    drawIndex += strand.drawObjects.length;
  });
  return result;
};
function fhUpperOffsets(rig, ultimate, count, select) {
  if (select === undefined) select = 5;
  var table = rig.word(rig.pos((ultimate ? 0x6978e0 : 0x2dc578) + select * 4));
  var out = [];
  for (var i = 0; i < count; i++) out.push(munpack(rig.data, rig.pos(table + 16 * i), "3f"));
  return out;
}


/* ================= fighting titles: fighting_cloth.py =================
   CAT bindings, particle surfaces and cloth meshes shared by the fighting
   games, plus doa2u_skirt.py (Disc 2 cloth) and doa3_cloth.py /
   doa3_skirt.py (DOA3 cloth and skirt contact). Ported from the repo
   originals. Class-level panel tables are attached after the classes. */
function SkirtBinding(levels, targets, copies, offsetDraw, tangentOffsets) {
  this.levels = levels; this.targets = targets; this.copies = copies;
  this.offsetDraw = offsetDraw; this.tangentOffsets = tangentOffsets;
  this.turnColumns = null;
}
SkirtBinding.read = function (section, pos, vertexCount, stride) {
  stride = stride || 32;
  var columns = section[pos + 5], levels = section[pos + 6];
  if (!columns || !levels) err("Empty cloth particle grid");
  var dest = u32(DV(section), pos + 0x44);
  var flags = u32(DV(section), pos + 8);
  var offsets = u32(DV(section), pos + 0x58);
  var offsetDraw = !!(flags & 0x180 && offsets);
  var tangentOffsets = offsetDraw && !!(flags & 0x100);
  var targets = {}, copiesByPoint = [], seamVertices = {};
  for (var particle = 0; particle < columns * levels; particle++) {
    var displacements = [];
    if (offsetDraw) {
      while (true) {
        var xyzv = munpack(section, offsets, "3f"); offsets += 16;
        if (xyzv[0] === 999) break;
        if (!xyzv.every(isFinite)) err("Invalid cloth vertex offset");
        displacements.push(xyzv);
      }
    } else displacements.push([0, 0, 0]);
    var copies = [];
    for (var di = 0; di < displacements.length; di++) {
      var delta = displacements[di], vertices = [];
      while (true) {
        var entry = u32(DV(section), dest);
        if (entry === 0xffffffff) break;
        dest += 4;
        var vertex = Math.floor(entry / stride), more = entry % stride;
        if (vertex >= vertexCount || more > 1) err("Unexpected cloth vertex list");
        if (vertex in targets) {
          var level = particle - (columns - 1) * levels;
          if (seamVertices[vertex] !== level) err("Unexpected overlapping cloth vertex");
          delete seamVertices[vertex];
        } else if (section[pos] === 1 && (flags & 2) && !offsetDraw && particle < levels) {
          seamVertices[vertex] = particle;
        }
        targets[vertex] = true;
        vertices.push(vertex);
        if (!more) break;
      }
      if (vertices.length) copies.push([delta, vertices]);
    }
    copiesByPoint.push(copies);
  }
  if (tangentOffsets && levels < 2) err("Tangent-based skirt requires at least two levels");
  return new SkirtBinding(levels, targets, copiesByPoint, offsetDraw, tangentOffsets);
};
SkirtBinding.prototype.positions = function (points) {
  if (points.length !== this.copies.length) err("Incorrect cloth particle count");
  var positions = {}, tangent = null, segment = null;
  for (var i = 0; i < this.copies.length; i++) {
    var groups = this.copies[i], local = points[i];
    var xaxis, yaxis, zaxis;
    if (this.tangentOffsets) {
      var level = i % this.levels;
      if (level < this.levels - 1) {
        segment = fhSub(points[i + 1], local);
        tangent = level ? fhAdd(tangent, segment) : segment;
      } else {
        tangent = segment;
      }
      yaxis = fhNormalized(tangent.map(function (v) { return -v; }), 1, true);
      zaxis = fhNormalized([0, tangent[2], -tangent[1]], 1, true);
      xaxis = [f32(f32(yaxis[1] * zaxis[2]) - f32(yaxis[2] * zaxis[1])), f32(-yaxis[0] * zaxis[2]), f32(yaxis[0] * zaxis[1])];
    }
    for (var gi = 0; gi < groups.length; gi++) {
      var delta = groups[gi][0], vertices = groups[gi][1], point = local;
      if (this.offsetDraw && !this.tangentOffsets) point = fhAdd(local, delta);
      else if (delta.some(function (v) { return !!v; })) {
        point = fhAdd(local, fhAdd(fhScale(xaxis, delta[0]), fhAdd(fhScale(yaxis, delta[1]), fhScale(zaxis, delta[2]))));
      }
      vertices.forEach(function (v) { positions[v] = point; });
    }
  }
  return positions;
};
/* Disc3Binding (doa3_cloth.py). */
function Disc3Binding(levels, targets, copies, offsetDraw, tangentOffsets) {
  SkirtBinding.call(this, levels, targets, copies, offsetDraw, tangentOffsets);
}
Disc3Binding.prototype = Object.create(SkirtBinding.prototype);
Disc3Binding.read = function (section, pos, vertexCount, stride) {
  var binding = SkirtBinding.read(section, pos, vertexCount, stride);
  var out = new Disc3Binding(binding.levels, binding.targets, binding.copies, binding.offsetDraw, binding.tangentOffsets);
  out.turnColumns = null;
  if (section[pos + 1] === 2 && binding.offsetDraw && u32(DV(section), pos + 0x54)) {
    var start = u32(DV(section), pos + 0x40);
    var xs = [];
    for (var i = 0; i < section[pos + 5]; i++) xs.push(f32r(DV(section), start + 16 * i));
    out.turnColumns = [xs.indexOf(Math.min.apply(null, xs)), xs.indexOf(Math.max.apply(null, xs))];
  }
  return out;
};
Disc3Binding.prototype.positions = function (points) {
  if (this.turnColumns === null) return SkirtBinding.prototype.positions.call(this, points);
  var left = this.turnColumns[0] * this.levels, right = this.turnColumns[1] * this.levels;
  var turns = [];
  for (var level = 0; level < this.levels; level++) {
    var a = points[left + level], b = points[right + level];
    var phase = Math.trunc(Math.atan2(b[0] - a[0], b[2] - a[2]) * f32(-65536 / (Math.PI * 2)));
    var theta = (-16384 - phase) * f32((Math.PI * 2) / 65536);
    turns.push([f32(Math.sin(theta)), f32(Math.cos(theta))]);
  }
  var positions = {}, cursor = 0;
  for (var pi = 0; pi < points.length; pi++) {
    var point = points[pi], groups = this.copies[pi];
    for (var gi = 0; gi < groups.length; gi++) {
      var delta = groups[gi][0], vertices = groups[gi][1];
      var sn = turns[cursor][0], cs = turns[cursor][1];
      cursor = (cursor + 1) % this.levels;
      var displacement = [delta[0] * cs + delta[2] * sn, delta[1], delta[2] * cs - delta[0] * sn];
      var current = fhAdd(point, displacement);
      vertices.forEach(function (v) { positions[v] = current; });
    }
  }
  return positions;
};
function ClothMesh(pieces) {
  this.pieces = pieces;
  this.obj = pieces[0].obj; this.parent = pieces[0].parent;
  this.worldCount = Math.max.apply(null, pieces.map(function (p) { return p.worldCount; }));
  this.representatives = {}; this.restNormals = {}; this.restPositions = {};
  var sources = {}, targets = {}, splitJoints = {}, self = this;
  pieces.forEach(function (piece) {
    var reads = {};
    if (piece.surface) Object.keys(piece.surface.sources).forEach(function (k) { var v = piece.surface.sources[k]; if (v !== null) reads[v] = true; });
    var shared = Object.keys(self.representatives).filter(function (v) { return v in piece.representatives; });
    var sharedReadsTargets = Object.keys(sources).some(function (v) { return v in piece.binding.targets; }) ||
      Object.keys(targets).some(function (v) { return v in reads; });
    if (piece.parent !== self.parent || piece.obj !== self.obj ||
        (shared.length && piece.ultimate) || sharedReadsTargets ||
        shared.some(function (v) { return !(v in self.restNormals && v in piece.restNormals); }) ||
        shared.some(function (v) { return (v in targets) || (v in piece.binding.targets); }))
      err("Cloth simulations on this mesh depend on each other");
    var previous = {}, following = {};
    shared.forEach(function (v) { previous[self.representatives[v]] = true; following[piece.representatives[v]] = true; });
    Object.keys(self.representatives).forEach(function (v) { if (self.representatives[v] in previous) splitJoints[v] = true; });
    Object.keys(piece.representatives).forEach(function (v) { if (piece.representatives[v] in following) splitJoints[v] = true; });
    Object.keys(piece.representatives).forEach(function (v) { self.representatives[v] = piece.representatives[v]; });
    Object.keys(piece.restNormals).forEach(function (v) { self.restNormals[v] = piece.restNormals[v]; });
    Object.keys(piece.restPositions).forEach(function (v) { self.restPositions[v] = piece.restPositions[v]; });
    Object.keys(piece.binding.targets).forEach(function (v) { targets[v] = true; });
    Object.keys(reads).forEach(function (v) { sources[v] = true; });
  });
  Object.keys(splitJoints).forEach(function (v) { self.representatives[v] = Number(v); });
  var ns = Object.keys(sources).filter(function (v) { return !(v in targets) && v !== "null"; });
  this.normalSources = ns.map(Number);
}
ClothMesh.prototype.reset = function () { this.pieces.forEach(function (p) { p.reset(); }); };
ClothMesh.prototype.step = function (worlds) { this.pieces.forEach(function (p) { p.step(worlds); }); };
ClothMesh.prototype.vertices = function (worlds, preceding) {
  var positions = {}, normals = {};
  this.pieces.forEach(function (piece) {
    var r = piece.vertices(worlds, preceding);
    Object.keys(r[0]).forEach(function (v) { positions[v] = r[0][v]; });
    Object.keys(r[1]).forEach(function (v) { normals[v] = r[1][v]; });
  });
  return [positions, normals];
};
ClothMesh.prototype.bake = function (model, worlds) {
  var out = model;
  this.pieces.forEach(function (piece) { out = piece.bake(out, worlds); });
  return out;
};
/* PelvisCloth (fighting_cloth.py). Subclass statics (stems, panels, ...)
   are attached to Disc2Skirt / Disc3Skirt below the class definitions. */
function PelvisCloth(model, section, pos, opts) {
  opts = opts || {};
  var objectMask = opts.objectMask !== undefined ? opts.objectMask : 255;
  var stride = opts.stride || 32;
  var cls = this.constructor;
  this.parent = section[pos + 2];
  var colsLevels = [section[pos + 4], section[pos + 5], section[pos + 6]];
  this.obj = colsLevels[0] & objectMask;
  var columns = colsLevels[1], levels = colsLevels[2];
  this.columns = columns; this.levels = levels;
  this.openStrip = section[pos] === 1;
  var i;
  if (this.openStrip) {
    var pivot = section[pos + 7];
    pivot = pivot === 255 ? Math.floor(columns / 2) : pivot;
    if (pivot >= columns) err("Invalid open cloth center column");
    this.edges = [];
    for (i = 0; i < pivot; i++) this.edges.push([i, i + 1]);
    for (i = columns - 1; i > pivot; i--) this.edges.push([i, i - 1]);
  } else {
    this.edges = [];
    for (i = 0; i < columns; i++) this.edges.push([i, i - 1]);
  }
  this.flags = u32(DV(section), pos + 8);
  this.joinedLevels = 0; this.joinedEdges = [];
  if (this.openStrip && (this.flags & 2)) {
    this.joinedLevels = 1 + (this.ultimate ? (this.flags >>> 28) : 0);
    if (columns < 3 || this.joinedLevels >= levels) err("Invalid joined cloth dimensions");
    this.joinedEdges = [];
    for (i = 0; i < columns - 1; i++) this.joinedEdges.push([i, i - 1]);
  }
  var prm = munpack(section, pos + 12, "10f");
  var defaultLen = prm[0], gravity = prm[1];
  this.follow = prm[2]; this.damping = prm[3];
  var radial = prm[4], vertical = prm[5];
  this.decay = prm[6]; this.bend = prm[7]; this.limit = prm[9];
  this.gravity = f32(gravity * 0.5);
  var ptrs = munpack(section, pos + 0x34, "7I");
  var horizontal = ptrs[0], lengthsP = ptrs[1], anglesP = ptrs[2], rootsP = ptrs[3], contactsP = ptrs[5], normalsP = ptrs[6];
  this.rings = horizontal ? munpack(section, horizontal, levels + "f") : range(levels).map(function () { return defaultLen; });
  this.lengths = lengthsP ? munpack(section, lengthsP, columns + "f") : range(columns).map(function () { return defaultLen; });
  this.roots = [];
  for (i = 0; i < columns; i++) this.roots.push(munpack(section, rootsP + 16 * i, "3f"));
  this.lengths = this.lengths.map(function (l) { return l === 99 ? defaultLen : l; });
  this.bias = this.roots.map(function (root, ci) {
    var angle = anglesP ? i32(DV(section), anglesP + 4 * ci) : -1;
    return cls.prototype.columnBias.call(this, angle, root, radial, vertical);
  }, this);
  this.contacts = [];
  var contacts = contactsP;
  while (contacts && section[contacts + 1] !== 255) {
    var bone = section[contacts], kind = section[contacts + 1];
    var args = munpack(section, contacts + 4, "6f");
    this.contacts.push([bone, kind, args]);
    contacts += 28;
  }
  this.pointContacts = [];
  this.contacts.forEach(function (c) {
    var last = this.pointContacts[this.pointContacts.length - 1];
    if (last && last[0] === c[0]) last[1].push(c); else this.pointContacts.push([c[0], [c]]);
  }, this);
  var bonesSet = {};
  this.contacts.forEach(function (c) { bonesSet[c[0]] = true; });
  this.bones = Object.keys(bonesSet).map(Number);
  var frames = cls.contactFrames || {};
  this.extended = {};
  this.bones.forEach(function (bone) { if (bone >= 128 && frames[bone]) this.extended[bone] = frames[bone]; }, this);
  var ordinary = this.bones.filter(function (b) { return b < 128; });
  var extParents = Object.keys(this.extended).map(function (k) { return this.extended[k][0]; }, this);
  this.worldCount = Math.max.apply(null, ordinary.concat(extParents, [this.parent])) + 1;
  var headerPtr = u32(DV(model), 40 + 4 * this.obj);
  var hs = munpack(model, headerPtr + this.vertexHeader, "2I");
  var count = hs[0]; this.stream = hs[1];
  this.recordOffset = pos;
  this.binding = cls.bindingType.read(section, pos, count, stride);
  this.particleNormals = this.ultimate
    ? (!!section[pos + 3] && !(this.flags & 0x180))
    : section[pos + 1] === 2;
  if (normalsP && this.particleNormals) {
    this.surface = cls.surfaceType.read(section, normalsP, model, this.stream, count, { particleCount: this.binding.copies.length });
  } else {
    this.surface = normalsP ? cls.surfaceType.read(section, normalsP, model, this.stream, count) : null;
  }
  var self = this;
  this.restNormals = {};
  if (this.surface) Object.keys(this.surface.destinations).forEach(function (v) {
    self.restNormals[v] = munpack(model, self.stream + 32 * Number(v) + 12, "3f");
  });
  var keys = {};
  this.binding.copies.forEach(function (groups, gi) {
    groups.forEach(function (g) {
      g[1].forEach(function (v) { keys[v] = [gi, g[0]]; });
    });
  });
  this.representatives = {};
  var seen = {};
  var allVerts = Object.keys(keys).concat(Object.keys(this.restNormals)).map(Number).sort(function (a, b) { return a - b; });
  var seenKeys = {};
  allVerts.forEach(function (v) {
    var origin = (v in keys) ? keys[v] : self.surface.rest[v];
    var normal = (v in self.restNormals) ? [self.surface.destinations[v], self.restNormals[v]] : null;
    var key = JSON.stringify([origin, normal]);
    if (!(key in seenKeys)) seenKeys[key] = v;
    self.representatives[v] = seenKeys[key];
  });
  this.restPositions = this.surface ? this.surface.rest : {};
  this.normalSources = this.surface
    ? Object.keys(this.surface.sources).map(function (k) { return self.surface.sources[k]; })
        .filter(function (v, idx, arr) { return v !== null && !(v in self.binding.targets) && arr.indexOf(v) === idx; })
    : [];
  this.reset();
}
PelvisCloth.prototype.columnBias = function (angle, root, radial, vertical) {
  /* Overridden per title (Disc 2 below, Disc 3 on the subclass). */
  return [radial, -vertical, 0];
};
PelvisCloth.prototype.keepCollapsedNormals = function (model) {
  this.fixedZeroNormals = {};
  var self = this;
  Object.keys(this.binding.targets).forEach(function (v) {
    if (v in self.restNormals) return;
    var normal = munpack(model, self.stream + 32 * Number(v) + 12, "3f");
    if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) {
      self.fixedZeroNormals[v] = normal;
      self.restNormals[v] = normal;
      self.representatives[v] = Number(v);
    }
  });
};
PelvisCloth.prototype.reset = function () { this.history = null; this.hem = null; this.initial = true; };
PelvisCloth.prototype.storeLevel = function (updated, root, ring, velocities, shifts, bias, joined) {
  var nextBias = bias.slice(0, ring.length).map(function (p) { return fhScale(p, this.decay); }, this);
  if (joined) {
    root = root.concat([root[0]]);
    ring = ring.concat([ring[0]]);
    velocities = velocities.concat([[0, 0, 0]]);
    shifts = shifts.concat([[0, 0, 0]]);
    nextBias = nextBias.concat([bias[bias.length - 1]]);
  }
  updated.push(root.map(function (r, i) { return [r, ring[i], velocities[i], shifts[i]]; }));
  return [root.map(function (r, i) { return fhAdd(r, ring[i]); }), nextBias];
};
PelvisCloth.prototype.vertices = function (worlds, preceding) {
  var inverse = fhVec(inverseAffine(worlds[this.parent]));
  var points = [];
  for (var i = 0; i < this.hem.length; i++) {
    for (var ri = 1; ri < this.history.length; ri++) points.push(fhBoneTransform(inverse, this.history[ri][i][0], true, this.ultimate));
    points.push(fhBoneTransform(inverse, this.hem[i], true, this.ultimate));
  }
  var positions = this.binding.positions(points);
  var normals = this.restNormals;
  if (this.surface && !this.initial) {
    var inputs = preceding ? Object.assign({}, preceding, positions) : positions;
    normals = this.particleNormals ? this.surface.normals(inputs, points) : this.surface.normals(inputs);
  }
  if (this.fixedZeroNormals) normals = Object.assign({}, this.fixedZeroNormals, normals);
  return [positions, normals];
};
PelvisCloth.prototype.bake = function (model, worlds) {
  var r = this.vertices(worlds);
  var positions = r[0], normals = r[1];
  var result = new Uint8Array(model), rd = DV(result), self = this;
  Object.keys(positions).forEach(function (v) {
    var o = self.stream + 32 * Number(v), p = positions[v];
    for (var k = 0; k < 3; k++) rd.setFloat32(o + 4 * k, p[k], true);
  });
  Object.keys(normals).forEach(function (v) {
    var o = self.stream + 32 * Number(v) + 12, n = normals[v];
    for (var k = 0; k < 3; k++) rd.setFloat32(o + 4 * k, n[k], true);
  });
  return result;
};
PelvisCloth.forActor = function (model, cat, stem) {
  var cls = this;
  var skirt = cls.forCostume(model, cat, stem);
  var result = skirt ? (function () { var o = {}; o[skirt.obj] = skirt; return o; })() : {};
  var stemL = stem.toLowerCase();
  var required = (cls.panels && cls.panels[stemL]) || [];
  var requiredSet = {};
  required.forEach(function (pr) { requiredSet[pr[0] + "," + pr[1]] = true; });
  var opened = {};
  ((cls.openPanels && cls.openPanels[stemL]) || []).forEach(function (t) { opened[t.join(",")] = true; });
  var axisPanels = {};
  ((cls.axisPanels && cls.axisPanels[stemL]) || []).forEach(function (t) { axisPanels[t.join(",")] = true; });
  var separatePanels = {};
  ((cls.separatePanels && cls.separatePanels[stemL]) || []).forEach(function (t) { separatePanels[t.join(",")] = true; });
  ((cls.opaquePrimaryPanels && cls.opaquePrimaryPanels[stemL]) || []).forEach(function (t) { separatePanels[t.join(",")] = true; });
  if (!Object.keys(requiredSet).length && !Object.keys(opened).length && !Object.keys(axisPanels).length && !Object.keys(separatePanels).length)
    return result;
  var se = munpack(cat, 8, "2I"), start = se[0], end = se[1];
  var section = cat.subarray(start, end);
  var matched = {}, parts = {};
  Object.keys(result).forEach(function (obj) { parts[obj] = [result[obj]]; });
  var terminated = false;
  for (var at = 0; at + 7 < section.length; at += 8) {
    var kp = munpack(section, at, "2I"), kind = kp[0], pos = kp[1];
    if (kind === 255) { terminated = true; break; }
    if (kind !== 2) continue;
    var mode = section[pos], space = section[pos + 1], parent = section[pos + 2], separate = section[pos + 3], obj = section[pos + 4];
    var slotKey = Math.floor(at / 8) + "," + parent + "," + obj;
    if ((mode === 0 && space === 1 && separate === 0) && (parent + "," + obj) in requiredSet) {
      if ((parent + "," + obj) in matched || (obj in result)) err("Unexpected duplicate closed garment record");
      matched[parent + "," + obj] = true;
    } else if ((mode === 1 && space === 1 && separate === 0) && (slotKey in opened)) {
      delete opened[slotKey];
    } else if ((mode === 1 && space === 1 && separate === 1) && (slotKey in separatePanels)) {
      delete separatePanels[slotKey];
    } else if (space === 2 && (mode === 0 || mode === 1) && !separate && (slotKey in axisPanels)) {
      delete axisPanels[slotKey];
    } else continue;
    var piece = new cls(model, section, pos);
    if (((cls.collapsedNormalPanels && cls.collapsedNormalPanels[stemL]) || []).indexOf(Math.floor(at / 8)) >= 0)
      piece.keepCollapsedNormals(model);
    (parts[obj] = parts[obj] || []).push(piece);
  }
  if (!terminated) err("Unterminated secondary directory");
  if (Object.keys(matched).length !== Object.keys(requiredSet).length ||
      Object.keys(opened).length || Object.keys(axisPanels).length || Object.keys(separatePanels).length)
    err("Missing garment record");
  var out = {};
  Object.keys(parts).forEach(function (obj) {
    out[obj] = parts[obj].length === 1 ? parts[obj][0] : new ClothMesh(parts[obj]);
  });
  return out;
};
PelvisCloth.forCostume = function (model, cat, stem) {
  var cls = this;
  if (!cls.stems || cls.stems.indexOf(stem.toLowerCase()) < 0) return null;
  var se = munpack(cat, 8, "2I"), start = se[0], end = se[1];
  var section = cat.subarray(start, end);
  var records = [], terminated = false;
  for (var at = 0; at + 7 < section.length; at += 8) {
    var kp = munpack(section, at, "2I"), kind = kp[0], pos = kp[1];
    if (kind === 255) { terminated = true; break; }
    if (kind === 2 && section[pos] === 0 && section[pos + 1] === 1 && section[pos + 2] === 2 && section[pos + 3] === 0)
      records.push(pos);
  }
  if (!terminated) err("Unterminated cloth directory");
  if (records.length !== 1) err("Expected one pelvis-attached skirt");
  return new cls(model, section, records[0]);
};

/* ================= fighting titles: doa2u_skirt.py ================= */
function dotReversed(a, b) {
  var total = f32(a[a.length - 1] * b[b.length - 1]);
  for (var i = a.length - 2; i >= 0; i--) total = f32(total + f32(a[i] * b[i]));
  return total;
}
function closestOnEdge(origin, edge) {
  var squared = dotReversed(edge, edge);
  if (!squared) return null;
  return Math.max(0, Math.min(1, f32(-dotReversed(origin, edge) / squared)));
}
function projectEdge(kind, args, a, b) {
  if (kind === 8) return [a, b, false];
  var delta = a.map(function (x, i) { return f32(b[i] - x); });
  var outward, order, radii, radius, t;
  if (kind === 4) {
    var center = args.slice(0, 3); radii = args.slice(3, 6);
    var inv = radii.map(function (r) { return f32(1 / r); });
    var origin = a.map(function (x, i) { return f32(f32(x - center[i]) * inv[i]); });
    var edge = delta.map(function (d, i) { return f32(d * inv[i]); });
    t = closestOnEdge(origin, edge);
    if (t === null) return [a, b, false];
    outward = origin.map(function (x, i) { return f32(x + f32(t * edge[i])); });
    radius = 1; order = outward;
  } else if (kind === 3) {
    radius = args[3];
    var origin3 = fhSub(a, args.slice(0, 3));
    t = closestOnEdge(origin3, delta);
    if (t === null) return [a, b, false];
    outward = fhAdd(origin3, fhScale(delta, t));
    order = outward; radii = [1, 1, 1];
  } else if (kind === 2 || kind === 7) {
    var i2, j2, k2, centerI, centerJ, bottom, top, low, high;
    if (kind === 7) { i2 = 0; j2 = 1; k2 = 2; centerI = args[0]; centerJ = args[1]; bottom = args[2]; top = args[3]; low = args[4]; high = args[5]; }
    else {
      var axm = [[2, 1, 0], [0, 2, 1], [0, 1, 2]][Math.trunc(args[0])];
      i2 = axm[0]; j2 = axm[1]; k2 = axm[2];
      centerI = args[1]; centerJ = args[2]; bottom = top = radius = args[3]; low = args[4]; high = args[5];
    }
    var origin2 = [0, 0];
    origin2[0] = f32(a[i2] - centerI); origin2[1] = f32(a[j2] - centerJ);
    t = closestOnEdge(origin2, [delta[i2], delta[j2]]);
    if (t === null) return [a, b, false];
    var height = f32(a[k2] + f32(t * delta[k2]));
    outward = [0, 0, 0];
    outward[i2] = f32(origin2[0] + f32(t * delta[i2]));
    outward[j2] = f32(origin2[1] + f32(t * delta[j2]));
    var cap = height > high ? high : Math.max(low, height);
    outward[k2] = f32(height - cap);
    if (kind === 7 && low <= height && height <= high) {
      var fraction = f32(f32(height - low) / f32(high - low));
      radius = f32(bottom + f32(fraction * f32(top - bottom)));
    } else {
      radius = height > high ? top : bottom;
    }
    order = [outward[i2], outward[j2], outward[k2]];
    radii = [1, 1, 1];
  } else {
    err("Unsupported Disc 2 skirt contact " + kind);
  }
  var distance = ultimateLength(order);
  if (distance >= radius) return [a, b, false];
  var factor = distance ? f32(f32(radius - distance) / distance) : 1;
  var correction = outward.map(function (d, i) { return f32(f32(d * factor) * radii[i]); });
  return [a.map(function (x, i) { return f32(x + correction[i]); }),
          b.map(function (x, i) { return f32(x + correction[i]); }), true];
}
function limitFloor(direction, anchorY, length, floor) {
  var x = direction[0], y = direction[1], z = direction[2];
  y = Math.max(-length, Math.min(length, y));
  if (f32(anchorY + y) < floor) {
    y = Math.min(f32(floor - anchorY), length);
    if (y === length) return [0, y, 0];
    var squared = Math.abs(f32(f32(length * length) - f32(y * y)));
    var horizontal = f32(squared * ultimateInverseLength(squared));
    var n = fhNormalized([(x || z) ? x : 1, 0, z], horizontal, true);
    x = n[0]; z = n[2];
  }
  return [x, y, z];
}
function columnAngle(angle, root) {
  return angle === -1 ? strandAngleUnits(root[2], root[0]) : angle + 16384;
}
function ColumnLimit(section, pos, levels) {
  var hdr = [u32(DV(section), pos), f32r(DV(section), pos + 4), f32r(DV(section), pos + 8),
             i32(DV(section), pos + 12), f32r(DV(section), pos + 16), f32r(DV(section), pos + 20)];
  this.angleLimit = hdr[3];
  var inner = hdr[4], outer = hdr[5];
  var tail = munpack(section, pos + 0x20, "3f");
  var twistStart = tail[0];
  this.advance = tail[2];
  if (hdr[0] !== 1 || Math.abs(f32(levels * this.advance)) > twistStart) err("Unsupported rotating cloth constraint");
  this.radius = f32(outer - inner);
  this.center = [hdr[1], hdr[2]];
  this.inner = inner;
}
ColumnLimit.prototype.column = function (angle, root) {
  var a = columnAngle(angle, root);
  var sc = sineCosineUnits(a);
  return [a, f32(this.center[0] + sc[1] * this.inner), f32(this.center[1] + sc[0] * this.inner)];
};
ColumnLimit.prototype.direction = function (column, root, direction, height) {
  var x = direction[0], dy = direction[1], z = direction[2];
  var endHeight = f32(height + dy);
  var bound = f32(height + this.advance);
  if ((this.advance > 0 && endHeight < bound) || (this.advance < 0 && endHeight > bound)) {
    dy = f32(f32(bound - endHeight) + dy);
    endHeight = bound;
  }
  var angle = column[0], cx = column[1], cz = column[2];
  var rx = f32(x + root[0] - cx), rz = f32(z + root[2] - cz);
  var delta = (strandAngleUnits(rz, rx) - angle) & 0xffff;
  if (delta > 32768) delta -= 65536;
  var correction = Math.max(-this.angleLimit, Math.min(this.angleLimit, delta)) - delta;
  if (correction) {
    var sc = sineCosineUnits(correction);
    var nrx = f32(f32(sc[1] * rx) - sc[0] * rz), nrz = f32(f32(sc[0] * rx) + sc[1] * rz);
    rx = nrx; rz = nrz;
  }
  var distance = ultimateLength([rx, 0, rz]);
  if (distance > this.radius) {
    var factor = f32(this.radius / distance);
    rx = f32(rx * factor); rz = f32(rz * factor);
  }
  if (correction || distance > this.radius) {
    x = f32(f32(rx - root[0]) + cx); z = f32(f32(rz - root[2]) + cz);
  }
  return [[x, dy, z], endHeight];
};
function Disc2ClothAnchors(cloths, chest, model, cat) {
  this.chest = chest;
  this.columns = [];
  if (!chest || !(chest.obj in cloths)) return;
  var cloth = cloths[chest.obj];
  var se = munpack(cat, 8, "2I");
  var section = cat.subarray(se[0], se[1]);
  var pieces = cloth.pieces || [cloth];
  var self = this;
  pieces.forEach(function (piece) {
    if (!(piece.flags & 8)) return;
    var table = u32(DV(section), piece.recordOffset + 0x50);
    var offsets = munpack(section, table, piece.roots.length + "I");
    offsets.forEach(function (offset, column) {
      if (offset === 0xffffffff) return;
      var vertex = Math.floor(offset / 32), remainder = offset % 32;
      if (remainder) err("Unaligned Disc 2 cloth anchor");
      var forms = chest.shapes[vertex];
      if (forms !== undefined) {
        var rest = munpack(model, piece.stream + offset, "3f");
        self.columns.push([piece, column, rest, forms]);
      }
    });
  });
}
Disc2ClothAnchors.prototype.update = function (clip, frame) {
  if (!this.columns.length) return;
  var weight = frame ? this.chest.weight(clip, frame - 1) : null;
  this.columns.forEach(function (col) {
    var piece = col[0], column = col[1], rest = col[2], forms = col[3];
    piece.particleRoots[column] = weight === null ? rest : Disc2Chest.position(forms, weight);
  });
};
function Disc2Skirt(model, section, pos, opts) {
  PelvisCloth.call(this, model, section, pos, opts);
  this.particleRoots = this.roots.slice();
  var offset = u32(DV(section), pos + 0x54);
  this.limitColumns = null;
  if (offset) {
    this.columnLimit = new ColumnLimit(section, offset, this.rings.length);
    var start = u32(DV(section), pos + 0x3c);
    var angles = start ? munpackI(section, start, this.roots.length) : this.roots.map(function () { return -1; });
    var self = this;
    this.limitColumns = angles.map(function (angle, i) { return self.columnLimit.column(angle, self.roots[i]); });
  }
}
Disc2Skirt.prototype = Object.create(PelvisCloth.prototype);
Disc2Skirt.prototype.constructor = Disc2Skirt;
Disc2Skirt.ultimate = true;
Disc2Skirt.vertexHeader = 32;
Disc2Skirt.contactFrames = CONTACT_FRAMES;
Disc2Skirt.surfaceType = SecondarySurface;
Disc2Skirt.bindingType = SkirtBinding;
Object.defineProperties(Disc2Skirt.prototype, {
  ultimate: { value: true }, vertexHeader: { value: 32 }
});
Disc2Skirt.prototype.columnBias = function (angle, root, radial, vertical) {
  var sc = sineCosineUnits(columnAngle(angle, root));
  return [f32(sc[1] * radial), -vertical, f32(sc[0] * radial)];
};
Disc2Skirt.prototype.applyContacts = function (ends, worlds, inverses, openLevel) {
  this.contacts.forEach(function (c) {
    var bone = c[0], kind = c[1], args = c[2];
    var local = ends.map(function (p) { return fhBoneTransform(inverses[bone], p, true, true); });
    for (var i = Math.trunc(openLevel); i < local.length; i++) {
      /* i === 0 (closed strip) pairs the first point with the last:
         the Python original's local[-1] wrap. */
      var prev = i === 0 ? local.length - 1 : i - 1;
      var r = projectEdge(kind, args, local[prev], local[i]);
      local[prev] = r[0]; local[i] = r[1];
    }
    ends = local.map(function (p) { return fhBoneTransform(worlds[bone], p, true, true); });
  });
  return ends;
};
Disc2Skirt.prototype.step = function (worlds) {
  this.initial = this.history === null;
  var poses = {}, inverse = {}, self = this;
  this.bones.forEach(function (bone) { if (bone < 128) { poses[bone] = worlds[bone]; inverse[bone] = fhVec(inverseAffine(worlds[bone])); } });
  Object.keys(this.extended).forEach(function (slot) {
    var pr = self.extended[slot];
    var m = worlds[pr[0]].slice();
    for (var axis = 0; axis < 3; axis++) if (pr[1][axis]) m = rotateUnits(m, axis, pr[1][axis], false);
    poses[slot] = m;
    inverse[slot] = contactInverse(m, false);
  });
  var root = this.particleRoots.map(function (p) { return fhBoneTransform(worlds[self.parent], p, true, true); });
  var bias = this.bias.map(function (p) { return fhBoneTransform(worlds[self.parent], p, false, true); });
  var heights = null, inverseParent = null;
  if (this.limitColumns && !this.initial) {
    heights = this.roots.map(function (r) { return r[1]; });
    inverseParent = fhVec(inverseAffine(worlds[this.parent]));
  }
  var updated = [], floor = f32(0.002);
  for (var level = 0; level < this.rings.length; level++) {
    var restWidth = this.rings[level];
    var joined = level < this.joinedLevels;
    var openLevel = this.openStrip && !joined;
    var edges = joined ? this.joinedEdges : this.edges;
    if (joined) root = root.slice(0, -1);
    var ring = [], velocities = [], shifts = [];
    for (var i = 0; i < Math.min(this.lengths.length, root.length); i++) {
      var length = this.lengths[i], velocity, shift, candidate;
      if (this.initial) {
        shift = [0, 0, 0];
        var vy = (0 <= this.damping && this.damping < 1) ? -this.gravity / f32(1 - this.damping) : -this.gravity;
        velocity = [0, f32(vy), 0];
        candidate = fhAdd(bias[i], velocity);
        var priorI = level ? updated[level - 1][i][1] : bias[i];
        candidate = fhAdd(candidate, fhScale(fhSub(priorI, candidate), this.bend));
      } else {
        var old = this.history[level][i];
        shift = fhSub(old[0], root[i]);
        var vel = fhScale(fhSub(fhAdd(old[2], shift), old[3]), this.damping);
        velocity = [vel[0], f32(vel[1] - this.gravity), vel[2]];
        var accel = fhAdd(fhAdd(velocity, fhScale(shift, this.follow)), bias[i]);
        if (this.bend) {
          var priorD = level ? updated[level - 1][i][1] : fhScale(bias[i], this.decay);
          accel = fhAdd(accel, fhScale(fhSub(priorD, old[1]), this.bend));
        }
        var sizeA = ultimateLength(accel.slice().reverse());
        if (sizeA > this.limit) accel = fhScale(accel, f32(this.limit / sizeA));
        candidate = fhAdd(old[1], accel);
      }
      var d = fhNormalized(candidate, length, true);
      ring.push(limitFloor(d, root[i][1], length, floor));
      velocities.push(velocity);
      shifts.push(shift);
    }
    for (var ei = 0; ei < edges.length; ei++) {
      /* Negative edge endpoints wrap to the last column (Python
         indexing in the original), as in constrainRing. */
      var ii = edges[ei][0] < 0 ? root.length + edges[ei][0] : edges[ei][0];
      var jj = edges[ei][1] < 0 ? root.length + edges[ei][1] : edges[ei][1];
      var deltaE = fhSub(fhAdd(root[ii], ring[ii]), fhAdd(root[jj], ring[jj]));
      var distanceE = ultimateLength(deltaE);
      if ((this.flags & 0x10) || distanceE > restWidth) {
        var divisor = distanceE || 1;
        var amount = f32(f32(f32(divisor - restWidth) * 0.5) / divisor);
        var correctionE = fhScale(deltaE, amount);
        ring[ii] = fhSub(ring[ii], correctionE);
        ring[jj] = fhAdd(ring[jj], correctionE);
      }
    }
    if (heights !== null) {
      for (var ci = 0; ci < Math.min(this.limitColumns.length, root.length); ci++) {
        var local = fhBoneTransform(inverseParent, root[ci], true, true);
        var direction = fhBoneTransform(inverseParent, ring[ci], false, true);
        var res = this.columnLimit.direction(this.limitColumns[ci], local, direction, heights[ci]);
        direction = res[0]; heights[ci] = res[1];
        root[ci] = fhBoneTransform(worlds[this.parent], local, true, true);
        ring[ci] = fhBoneTransform(worlds[this.parent], direction, false, true);
      }
    }
    if (openLevel && (this.flags & 4) && this.pointContacts.length) {
      [0, ring.length - 1].forEach(function (ci2) {
        ring[ci2] = fhConstrainContact(self.pointContacts, root[ci2], ring[ci2], self.lengths[ci2], poses, inverse, true);
      });
    }
    var ends = root.map(function (r, k) { return fhAdd(r, ring[k]); });
    ends = this.applyContacts(ends, poses, inverse, openLevel);
    ring = ends.map(function (p, k) { return fhSub(p, root[k]); });
    var stored = this.storeLevel(updated, root, ring, velocities, shifts, bias, joined);
    root = stored[0]; bias = stored[1];
    if (!this.initial) floor = f32(floor - f32(0.001));
  }
  this.history = updated;
  this.hem = root;
};

/* ================= fighting titles: doa3_cloth.py ================= */
function closestParameter(origin, edge) {
  var square = edge.reduce(function (s, v) { return s + v * v; }, 0);
  if (square === 0) return null;
  var dot = origin.reduce(function (s, o, i) { return s + o * edge[i]; }, 0);
  return Math.min(1, Math.max(0, -dot / square));
}
function projectCapsule(args, a, b, tapered) {
  var ci, cj, bottom, top, low, high, i2, j2, k2;
  if (tapered) { ci = args[0]; cj = args[1]; bottom = args[2]; top = args[3]; low = args[4]; high = args[5]; i2 = 0; j2 = 1; k2 = 2; }
  else {
    var axis = Math.trunc(args[0]); ci = args[1]; cj = args[2]; bottom = args[3]; top = bottom; low = args[4]; high = args[5];
    var m = [[2, 1, 0], [0, 2, 1], [0, 1, 2]][axis]; i2 = m[0]; j2 = m[1]; k2 = m[2];
  }
  var origin = [f32(a[i2] - ci), f32(a[j2] - cj)];
  var edge = [f32(b[i2] - a[i2]), f32(b[j2] - a[j2])];
  var t = closestParameter(origin, edge);
  if (t === null) return [a, b];
  var oi = f32(origin[0] + t * edge[0]), oj = f32(origin[1] + t * edge[1]);
  var height = a[k2] + t * (b[k2] - a[k2]);
  var pr = capsuleProfile(height, low, high, bottom, top);
  var axial = pr[0], radius = pr[1];
  var distance = Math.sqrt(oi * oi + oj * oj + axial * axial);
  if (distance >= radius) return [a, b];
  var size = f32(distance);
  var factor = size ? f32((radius - size) / size) : 1;
  var correction = [0, 0, 0];
  correction[i2] = oi * factor; correction[j2] = oj * factor; correction[k2] = axial * factor;
  var first = fhAdd(a, correction);
  correction[i2] = f32(correction[i2]);
  return [first, fhAdd(b, correction)];
}
function projectSphere(args, a, b) {
  var origin = a.map(function (v, i) { return v - args[i]; });
  var edge = a.map(function (u, i) { return b[i] - u; });
  origin[0] = f32(origin[0]); origin[1] = f32(origin[1]);
  edge[0] = f32(edge[0]); edge[1] = f32(edge[1]);
  var t = closestParameter(origin, edge);
  if (t === null) return [a, b];
  var x = origin[0] + t * edge[0], y = origin[1] + t * edge[1], z = origin[2] + t * edge[2];
  x = f32(x); y = f32(y);
  var dist = Math.sqrt(x * x + y * y + z * z);
  if (dist >= args[3]) return [a, b];
  var size = f32(dist);
  var factor = size ? (args[3] - size) / size : 1;
  var correction = [x * factor, y * factor, z * factor];
  return [fhAdd(a, correction), fhAdd(b, correction)];
}
function projectEllipsoid(args, a, b) {
  var center = args.slice(0, 3), radii = args.slice(3, 6);
  var origin = a.map(function (x, i) { return f32((x - center[i]) / radii[i]); });
  var edge = a.map(function (x, i) { return f32((b[i] - x) / radii[i]); });
  var t = closestParameter(origin, edge);
  if (t === null) return [a, b];
  var x = origin[0] + t * edge[0], y = origin[1] + t * edge[1], z = origin[2] + t * edge[2];
  x = f32(x); y = f32(y);
  var distance = Math.sqrt(x * x + y * y + z * f32(z));
  if (distance >= 1) return [a, b];
  var size = f32(distance);
  var factor = size ? (1 - size) / size : 1;
  var correction = [x * factor * radii[0], y * factor * radii[1], f32(z) * factor * radii[2]];
  return [fhAdd(a, correction), fhAdd(b, correction)];
}
var CLOTH_PROJECTIONS = { 2: function (args, a, b) { return projectCapsule(args, a, b, false); },
  3: projectSphere, 4: projectEllipsoid, 7: function (args, a, b) { return projectCapsule(args, a, b, true); } };
function constrainRing(root, ring, width, both, edges) {
  edges.forEach(function (e) {
    /* The Python original indexes root/ring with -1 for the closed
       strip's seam edge, which wraps to the last column; resolve the
       wrap against the current (possibly joined-truncated) length
       instead of reading undefined. */
    var i = e[0] < 0 ? root.length + e[0] : e[0];
    var j = e[1] < 0 ? root.length + e[1] : e[1];
    var d = [0, 1, 2].map(function (k) { return (root[i][k] + ring[i][k]) - (root[j][k] + ring[j][k]); });
    var x = f32(d[0]);
    var distance = Math.sqrt(x * x + d[1] * d[1] + d[2] * f32(d[2]));
    if (both || distance > width) {
      var size = distance || 1;
      var factor = (size - width) * 0.5 / size;
      var correction = [x * factor, f32(d[1] * factor), f32(f32(d[2]) * factor)];
      ring[i] = fhSub(ring[i], correction);
      ring[j] = fhAdd(ring[j], correction);
    }
  });
}
function Disc3ColumnLimit(section, pos, roots, angles) {
  var hdr = [u32(DV(section), pos), f32r(DV(section), pos + 4), f32r(DV(section), pos + 8),
             i32(DV(section), pos + 12), f32r(DV(section), pos + 16), f32r(DV(section), pos + 20)];
  this.cx = hdr[1]; this.cy = hdr[2]; this.arc = hdr[3]; this.inner = hdr[4]; this.outer = hdr[5];
  var fl = munpack(section, pos + 0x18, "2B");
  this.first = fl[0]; this.last = fl[1];
  var tw = munpack(section, pos + 0x20, "3f");
  this.twistStart = tw[0]; this.twistEnd = tw[1]; this.advance = tw[2];
  this.flex = f32r(DV(section), pos + 0x30);
  if (hdr[0] !== 2 || [this.first, this.last].some(function (i) { return i >= 19 && i !== 255; }))
    err("Unsupported cloth guide");
  this.columns = roots.map(function (root, i) {
    var angle = angles[i];
    return angle === -1 ? Math.trunc(Math.atan2(root[1], root[0]) * f32(65536 / (Math.PI * 2))) : angle + 16384;
  });
}
Disc3ColumnLimit.guides = [[5, [0.2, 0, 0]], [11, [-0.2, 0, 0]], [3, [0, 0, 0.2]], [9, [0, 0, 0.2]]];
Disc3ColumnLimit.signed = function (angle) {
  angle = angle & 65535;
  return angle > 32768 ? angle - 65536 : angle;
};
Disc3ColumnLimit.prototype.guidePoint = function (worlds, index) {
  if (index === 255) return [0, 0, 0];
  if (index < 15) return worlds[index].slice(12, 15);
  var g = Disc3ColumnLimit.guides[index - 15];
  return fhBoneTransform(worlds[g[0]], fhVec(g[1]), true, false);
};
Disc3ColumnLimit.prototype.setFrame = function (worlds, inverse, roots, bend) {
  var first = this.guidePoint(worlds, this.first);
  var last = this.guidePoint(worlds, this.last);
  var d = fhBoneTransform(inverse, fhSub(last, first), false, false);
  var rotation = Math.trunc(Math.atan2(d[0], d[2]) * f32(65536 / (Math.PI * 2)));
  var reverse = this.advance < 0 ? 32768 : 0;
  this.turn = Disc3ColumnLimit.signed(rotation - reverse);
  var angle = Disc3ColumnLimit.signed(this.turn - reverse);
  var tilt = Math.tan(Math.max(-10922, Math.min(10922, angle)) * f32((Math.PI * 2) / 65536)) * this.flex;
  this.bends = roots.map(function (root) {
    var x = root[0];
    return ((angle >= 0 && x > 0) || (angle < 0 && x < 0)) ? f32(bend - tilt * x) : bend;
  });
};
Disc3ColumnLimit.rotate = function (root, vector, pivot, sn, cs) {
  var x = root[0], y = root[1], z = root[2];
  var dx = vector[0], dy = vector[1], dz = vector[2];
  return [[f32(x * cs - (z - pivot) * sn), y, f32(x * sn + (z - pivot) * cs + pivot)],
          [f32(dx * cs - dz * sn), dy, f32(dx * sn + dz * cs)]];
};
Disc3ColumnLimit.prototype.constrain = function (column, root, vector, heights) {
  var height = heights[column], twist = 0, pivot = 0;
  if (Math.abs(height) > this.twistStart) {
    pivot = Math.min(Math.abs(height), this.twistEnd);
    if (this.advance < 0) pivot = -pivot;
    twist = this.turn;
    if (Math.abs(height) < this.twistEnd)
      twist = Math.trunc((Math.abs(height) - this.twistStart) / (this.twistEnd - this.twistStart) * twist);
    var theta = twist * f32((Math.PI * 2) / 65536);
    var r = Disc3ColumnLimit.rotate(root, vector, pivot, f32(Math.sin(theta)), f32(Math.cos(theta)));
    root = r[0]; vector = r[1];
  }
  var x = vector[0], y = vector[1], z = vector[2];
  var bound = height + this.advance;
  var end = f32(height + z);
  if ((this.advance > 0 && end < bound) || (this.advance < 0 && end > bound)) {
    z = f32(bound - end + z);
    end = f32(bound);
  }
  heights[column] = end;
  var rx = root[0] + x - this.cx, ry = f32(root[1] + y - this.cy);
  var angle = Math.trunc(Math.atan2(ry, rx) * f32(-65536 / (Math.PI * 2)));
  var delta = Disc3ColumnLimit.signed(-this.columns[column] - angle);
  var correction = Math.max(-this.arc, Math.min(this.arc, delta)) - delta;
  if (correction) {
    var theta2 = correction * f32((Math.PI * 2) / 65536);
    var sn = Math.sin(theta2), cs = f32(Math.cos(theta2));
    var nrx = rx * cs - ry * sn, nry = f32(rx * sn + ry * cs);
    rx = nrx; ry = nry;
  }
  var radius = f32(Math.sqrt(rx * rx + ry * ry));
  var clamped = Math.max(this.inner, Math.min(this.outer, radius));
  if (radius && clamped !== radius) {
    var factor = clamped / radius;
    rx = rx * factor; ry = f32(ry * factor);
  }
  if (correction || (radius && clamped !== radius)) {
    x = f32(rx - root[0] + this.cx); y = f32(ry - root[1] + this.cy);
  }
  if (twist) {
    var theta3 = -twist * f32((Math.PI * 2) / 65536);
    return Disc3ColumnLimit.rotate(root, [x, y, z], pivot, Math.sin(theta3), f32(Math.cos(theta3)));
  }
  return [root, [x, y, z]];
};
function Disc3Skirt(model, section, pos, opts) {
  this.radialAxis = section[pos + 1] === 2 ? 1 : 2;
  PelvisCloth.call(this, model, section, pos, opts);
  this.columnLimit = null;
  var offset = u32(DV(section), pos + 0x54);
  if (offset && this.radialAxis === 1) {
    var at = u32(DV(section), pos + 0x3c);
    var count = this.roots.length;
    var angles = at ? munpackI(section, at, count) : range(count).map(function () { return -1; });
    this.columnLimit = new Disc3ColumnLimit(section, offset, this.roots, angles);
    this.worldCount = Math.max(15, this.worldCount);
  }
  this.hasContactTable = !!u32(DV(section), pos + 0x48);
  this.volumes = this.contacts.map(function (c) { return [c[0], CLOTH_PROJECTIONS[c[1]], c[2]]; });
}
Disc3Skirt.prototype = Object.create(PelvisCloth.prototype);
Disc3Skirt.prototype.constructor = Disc3Skirt;
Disc3Skirt.ultimate = false;
Disc3Skirt.vertexHeader = 16;
Disc3Skirt.contactFrames = {};
Disc3Skirt.surfaceType = Disc3Surface;
Disc3Skirt.bindingType = Disc3Binding;
Object.defineProperties(Disc3Skirt.prototype, {
  ultimate: { value: false }, vertexHeader: { value: 16 }
});
Disc3Skirt.prototype.columnBias = function (angle, root, radial, vertical) {
  var a = angle;
  if (a === -1) a = Math.trunc(Math.atan2(root[this.radialAxis], root[0]) * f32(65536 / (Math.PI * 2)));
  else a += 16384;
  var theta = a * f32((Math.PI * 2) / 65536);
  var x = f32(Math.cos(theta) * radial), lateral = f32(Math.sin(theta) * radial);
  return this.radialAxis === 1 ? [x, lateral, -vertical] : [x, -vertical, lateral];
};
Disc3Skirt.prototype.advanceParticle = function (level, i, root, bias, updated) {
  var old = this.history[level][i];
  var previous = old[0], direction = old[1], oldVelocity = old[2], oldShift = old[3];
  var shift = fhSub(previous, root);
  var vel = fhScale(fhSub(fhAdd(oldVelocity, shift), oldShift), this.damping);
  var velocity = [vel[0], f32(vel[1] - this.gravity), vel[2]];
  var x = f32(shift[0] * this.follow + velocity[0] + bias[0]);
  var y = f32(shift[1] * this.follow) + velocity[1] + bias[1];
  var z = f32(f32(shift[2] * this.follow) + velocity[2]) + bias[2];
  var prior = level ? updated[level - 1][i][1] : fhScale(bias, this.decay);
  var bend = this.columnLimit ? this.columnLimit.bends[i] : this.bend;
  x = f32(x + f32((prior[0] - direction[0]) * bend));
  y = f32(y + (prior[1] - direction[1]) * bend);
  z = f32(z + f32((prior[2] - direction[2]) * bend));
  var size = Math.sqrt(x * x + y * y + z * z);
  if (size > this.limit) {
    var f = this.limit / size;
    x = x * f; y = y * f; z = f32(z * f);
  }
  return [fhAdd(direction, [x, y, z]), velocity, shift];
};
Disc3Skirt.prototype.step = function (worlds) {
  this.initial = this.history === null;
  var poses = {}, inverses = {}, self = this;
  var boneSet = {};
  this.bones.forEach(function (b) { boneSet[b] = true; });
  boneSet[this.parent] = true;
  Object.keys(boneSet).forEach(function (b) { poses[b] = fhVec(worlds[b]); });
  this.bones.forEach(function (b) { inverses[b] = fhVec(inverseAffine(worlds[b])); });
  var root = this.roots.map(function (p) { return fhBoneTransform(poses[self.parent], p, true, false); });
  var bias = this.bias.map(function (p) { return fhBoneTransform(poses[self.parent], p, false, false); });
  var heights = (this.columnLimit && !this.initial) ? this.roots.map(function (p) { return p[2]; }) : null;
  var localParent = null;
  if (heights !== null) {
    localParent = fhVec(inverseAffine(worlds[this.parent]));
    this.columnLimit.setFrame(worlds, localParent, this.roots, this.bend);
  }
  var updated = [], floor = f32(0.002);
  for (var level = 0; level < this.rings.length; level++) {
    var width = this.rings[level];
    var joined = level < this.joinedLevels;
    var openLevel = this.openStrip && !joined;
    var edges = joined ? this.joinedEdges : this.edges;
    if (joined) root = root.slice(0, -1);
    var ring = [], velocities = [], shifts = [];
    for (var i = 0; i < Math.min(this.lengths.length, root.length); i++) {
      var length = this.lengths[i], velocity, shift, candidate;
      if (this.initial) {
        var vy = (0 <= this.damping && this.damping < 1) ? -this.gravity / (1 - this.damping) : -this.gravity;
        velocity = [0, f32(vy), 0]; shift = [0, 0, 0];
        var init = fhAdd(bias[i], velocity);
        var priorB = level ? updated[level - 1][i][1] : bias[i];
        candidate = [f32(init[0] + f32((priorB[0] - init[0]) * this.bend)),
                     f32(init[1] + (priorB[1] - init[1]) * this.bend),
                     f32(init[2] + f32((priorB[2] - init[2]) * this.bend))];
      } else {
        var adv = this.advanceParticle(level, i, root[i], bias[i], updated);
        candidate = adv[0]; velocity = adv[1]; shift = adv[2];
      }
      var n = fhNormalized(candidate, length, false);
      var nx = n[0], ny = n[1], nz = n[2];
      if (root[i][1] + ny < floor) {
        ny = f32(Math.min(floor - root[i][1], length));
        var horizontal = f32(Math.sqrt(Math.max(0, length * length - ny * ny)));
        var nn = fhNormalized([(nx || nz) ? nx : 1, 0, nz], horizontal, false);
        nx = nn[0]; nz = nn[2];
      }
      ring.push([nx, ny, nz]);
      velocities.push(velocity);
      shifts.push(shift);
    }
    constrainRing(root, ring, width, !!(this.flags & 0x10), edges);
    if (heights !== null) {
      for (var ci = 0; ci < root.length; ci++) {
        var local = fhBoneTransform(localParent, root[ci], true, false);
        var direction = fhBoneTransform(localParent, ring[ci], false, false);
        var res = this.columnLimit.constrain(ci, local, direction, heights);
        local = res[0]; direction = res[1];
        root[ci] = fhBoneTransform(poses[this.parent], local, true, false);
        ring[ci] = fhBoneTransform(poses[this.parent], direction, false, false);
      }
    }
    if (openLevel && (this.flags & 4) && this.pointContacts.length) {
      var contactLength = this.lengths[this.lengths.length - 1];
      [0, ring.length - 1].forEach(function (ci2) {
        ring[ci2] = fhConstrainContact(self.pointContacts, root[ci2], ring[ci2], contactLength, poses, inverses, false);
      });
    }
    if (this.hasContactTable) {
      var ends = root.map(function (r, k) { return fhAdd(r, ring[k]); });
      this.volumes.forEach(function (vol) {
        var bone = vol[0], project = vol[1], args = vol[2];
        if (!project) return;
        var local = ends.map(function (p) { return fhBoneTransform(inverses[bone], p, true, false); });
        for (var vi = Math.trunc(openLevel); vi < local.length; vi++) {
          /* vi === 0 (closed strip) pairs the first point with the
             last: the Python original's local[-1] wrap. */
          var prev = vi === 0 ? local.length - 1 : vi - 1;
          var r = project(args, local[prev], local[vi]);
          local[prev] = r[0]; local[vi] = r[1];
        }
        ends = local.map(function (p) { return fhBoneTransform(poses[bone], p, true, false); });
      });
      ring = ends.map(function (p, k) { return fhSub(p, root[k]); });
    }
    var stored = this.storeLevel(updated, root, ring, velocities, shifts, bias, joined);
    root = stored[0]; bias = stored[1];
    if (!this.initial) floor = f32(floor - f32(0.001));
  }
  this.history = updated;
  this.hem = root;
};

/* ================= fighting titles: doa3_skirt.py (SkirtContact) ================= */
function SkirtContact(model, cat, draws, select, stem, expectedObject) {
  this.parent = 2;
  var se = munpack(cat, 8, "2I");
  var data = cat.subarray(se[0], se[1]);
  var found = null;
  for (var at = 0; at + 7 < data.length; at += 8) {
    var kp = munpack(data, at, "2I");
    if (kp[0] === 255) err("Missing skirt");
    if (kp[0] === 2) { found = kp[1]; break; }
  }
  if (found === null) err("Unterminated cloth directory");
  var pos = found;
  var hdr = munpack(data, pos, "8B");
  var mode = hdr[0], space = hdr[1];
  this.parent = hdr[2];
  var separate = hdr[3];
  this.obj = hdr[4];
  var columns = hdr[5], levels = hdr[6], flags = hdr[7];
  if (!(mode === 0 && space === 1 && this.parent === 2 && separate === 0 && this.obj === expectedObject && columns === 16 && flags === 255) || (levels !== 5 && levels !== 6))
    err("Unexpected skirt layout");
  var ptrs = munpack(data, pos + 64, "3I");
  var dest = ptrs[1], contacts = ptrs[2];
  var legs = [];
  while (data[contacts + 1] !== 255) {
    var bone = data[contacts], shape = data[contacts + 1];
    if (shape === 7) legs.push(bone);
    contacts += 28;
  }
  var self = this;
  if (legs.join() !== "6,12" || !draws.some(function (d) { return d[0] === self.parent && d[1] === self.obj; }))
    err("Unexpected skirt attachment or thigh contacts");
  this.thighs = legs.map(function (bone) {
    var obj = null;
    draws.forEach(function (d) { if (d[0] === bone) obj = d[1]; });
    var mesh = readObject(model, obj, true);
    var points = [], lookup = {};
    mesh.positions.forEach(function (p) {
      var key = p.join(",");
      if (!(key in lookup)) { lookup[key] = points.length; points.push(p); }
    });
    var ids = mesh.positions.map(function (p) { return lookup[p.join(",")]; });
    var edgeSet = {};
    mesh.subsets.forEach(function (sub) {
      var indices = sub[1];
      for (var i = 0; i < indices.length; i += 3) {
        var tri = [ids[indices[i]], ids[indices[i + 1]], ids[indices[i + 2]]];
        [[0, 1], [1, 2], [2, 0]].forEach(function (pr) {
          var a = tri[pr[0]], b = tri[pr[1]];
          if (a !== b) edgeSet[Math.min(a, b) + "," + Math.max(a, b)] = [Math.min(a, b), Math.max(a, b)];
        });
      }
    });
    var edges = Object.keys(edgeSet).map(function (k) { return edgeSet[k]; })
      .sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    return [bone, points.map(mirror3), edges];
  });
  var mesh2 = readObject(model, this.obj, true);
  this.copies = {};
  var destCursor = dest;
  for (var c = 0; c < columns; c++) {
    for (var l = 0; l < levels; l++) {
      var copies = [];
      while (true) {
        var encoded = u32(DV(data), destCursor); destCursor += 4;
        var vertex = Math.floor(encoded / 32), flag = encoded % 32;
        if ((flag !== 0 && flag !== 1) || vertex >= mesh2.positions.length || (vertex in this.copies))
          err("Invalid skirt vertex destination");
        copies.push(vertex);
        this.copies[vertex] = copies[0];
        if (!flag) break;
      }
      var point0 = mesh2.positions[copies[0]];
      if (copies.some(function (v) { return mesh2.positions[v].join() !== point0.join(); }))
        err("Skirt seam copies do not coincide");
    }
  }
  var moving = this.copies;
  var fabric = mesh2.subsets.filter(function (sub) { return sub[1].some(function (v) { return v in moving; }); }).map(function (sub) { return sub[1]; });
  var positions = mesh2.positions.map(mirror3);
  var canonical = {};
  Object.keys(this.copies).forEach(function (v) { canonical[positions[v].join(",")] = this.copies[v]; }, this);
  fabric.forEach(function (indices) {
    indices.forEach(function (vertex) {
      var key = positions[vertex].join(",");
      if (!(key in canonical)) canonical[key] = vertex;
    });
  });
  this.copies = {};
  positions.forEach(function (p, i) {
    var key = p.join(",");
    if (key in canonical) this.copies[i] = canonical[key];
  }, this);
  this.rest = {};
  Object.keys(canonical).forEach(function (key) { this.rest[canonical[key]] = key.split(",").map(Number); }, this);
  var limits = {};
  fabric.forEach(function (indices) {
    for (var i = 0; i < indices.length; i += 3) {
      var vertices = [self.copies[indices[i]], self.copies[indices[i + 1]], self.copies[indices[i + 2]]];
      var pts = vertices.map(function (v) { return self.rest[v]; });
      var angle = Math.atan2(pts.reduce(function (s, p) { return s + p[2]; }, 0), pts.reduce(function (s, p) { return s + p[0]; }, 0));
      var sector = ((Math.round(angle * 32 / (Math.PI * 2)) % 32) + 32) % 32;
      var low = Math.floor(Math.min.apply(null, pts.map(function (p) { return p[1]; })) * 100);
      var high = Math.ceil(Math.max.apply(null, pts.map(function (p) { return p[1]; })) * 100);
      var key = low + "," + high + "," + sector;
      if (!limits[key]) limits[key] = {};
      vertices.forEach(function (v) { limits[key][v] = true; });
    }
  });
  var heightsSet = {};
  Object.keys(limits).forEach(function (key) {
    var parts = key.split(",").map(Number);
    heightsSet[parts[0]] = true; heightsSet[parts[1]] = true;
  });
  this.heights = Object.keys(heightsSet).map(Number).sort(function (a, b) { return a - b; });
  this.bands = {};
  Object.keys(limits).forEach(function (key) {
    var parts = key.split(",").map(Number);
    var low = parts[0], high = parts[1], sector = parts[2];
    var dx = Math.cos(sector * (Math.PI * 2) / 32), dz = Math.sin(sector * (Math.PI * 2) / 32);
    var radii = Object.keys(limits[key]).map(Number).map(function (v) {
      return [v, dx * self.rest[v][0] + dz * self.rest[v][2]];
    });
    if (radii.some(function (r) { return r[1] <= 0; })) err("Cloth triangle spans both sides of the pelvis");
    var bk = low + "," + high;
    (self.bands[bk] = self.bands[bk] || []).push([dx, dz, radii]);
  });
}
SkirtContact.stems = { kas06: 1, kas07: 1, kas08: 1, kas11: 1, kas12: 1, kas13: 1, kas14: 1, kas15: 1, kas16: 1 };
SkirtContact.forCostume = function (model, cat, draws, select, stem) {
  if (select === 5 && SkirtContact.stems[stem.toLowerCase()]) return new SkirtContact(model, cat, draws, select, stem, 6);
  if (select === 14 && stem.toLowerCase() === "kor09") return new SkirtContact(model, cat, draws, select, stem, 3);
  return null;
};
SkirtContact.prototype.points = function (worlds) {
  var inverse = inverseAffine(worlds[this.parent]);
  var cuts = {}, self = this;
  this.heights.forEach(function (h) { cuts[h] = []; });
  var vertices = [];
  this.thighs.forEach(function (thigh) {
    var bone = thigh[0], points = thigh[1], edges = thigh[2];
    var matrix = matMultiply(worlds[bone], inverse);
    var posed = points.map(function (p) { return jxyz(matrix, p, true); });
    vertices = vertices.concat(posed);
    edges.forEach(function (e) {
      var pa = posed[e[0]], pb = posed[e[1]];
      var ax = pa[0], ay = pa[1], az = pa[2], bx = pb[0], by = pb[1], bz = pb[2];
      if (ay > by) { var t1 = ax, t2 = ay, t3 = az; ax = bx; ay = by; az = bz; bx = t1; by = t2; bz = t3; }
      if (by === ay) return;
      self.heights.forEach(function (h) {
        var y = h / 100;
        if (ay < y && y < by) {
          var t = (y - ay) / (by - ay);
          cuts[h].push([ax + t * (bx - ax), az + t * (bz - az)]);
        }
      });
    });
  });
  var scales = {};
  Object.keys(this.rest).forEach(function (v) { scales[v] = 1; });
  Object.keys(this.bands).forEach(function (bk) {
    var parts = bk.split(",").map(Number), low = parts[0], high = parts[1];
    var section = cuts[low].concat(cuts[high]);
    vertices.forEach(function (p) { if (low / 100 <= p[1] && p[1] <= high / 100) section.push([p[0], p[2]]); });
    if (!section.length) return;
    self.bands[bk].forEach(function (plane) {
      var dx = plane[0], dz = plane[1], radii = plane[2];
      var limit = Math.max.apply(null, section.map(function (pt) { return dx * pt[0] + dz * pt[1]; })) + 0.004;
      radii.forEach(function (r) { scales[r[0]] = Math.max(scales[r[0]], limit / r[1]); });
    });
  });
  var out = {};
  Object.keys(this.rest).forEach(function (v) {
    var p = self.rest[v];
    out[v] = [p[0] * scales[v], p[1], p[2] * scales[v]];
  });
  return out;
};
function hairLayerDraws(companion) {
  var se = munpack(companion, 8, "2I");
  var section = companion.subarray(se[0], se[1]);
  var result = [];
  for (var at = 0; at + 7 < section.length; at += 8) {
    var kp = munpack(section, at, "2I"), kind = kp[0], record = kp[1];
    if (kind === 255) return result;
    if (kind !== 3) continue;
    var obj = u16(DV(section), record), mode = section[record + 2], bone = section[record + 3];
    if (mode === 2 && bone === 1) {
      if (munpack(section, record + 4, "3f").some(function (v) { return !!v; }) ||
          munpack(section, record + 20, "3H").some(function (v) { return !!v; }) ||
          result.some(function (r) { return r[0] === bone && r[1] === obj; }))
        err("Unsupported head layer transform or repeated draw");
      result.push([bone, obj]);
    }
  }
  err("Missing end of secondary directory");
}
function munpackI(data, offset, n) {
  var out = [], d = DV(data);
  for (var i = 0; i < n; i++) out.push(i32(d, offset + 4 * i));
  return out;
}

/* ================= fighting titles: data tables =================
   Extracted mechanically from the repo originals: BODY_STRANDS and
   BODY_MESH_STRANDS from viewer_session.py; the Disc2Skirt / Disc3Skirt
   panel tables from doa2u_skirt.py / doa3_cloth.py. Keys false/true are
   the DOA3 / DOA2U variants. */
var BODY_STRANDS = { false: {"aya03":[15,31],"aya04":[15,31],"bas00":[5],"bas04":[3],"gen00":[18,19],"gen01":[29,30,4,3,6,5,12],"gen02":[18,19],"hik03":[20,38,7,2,25],"kas00":[18,19,33,34,9,10],"kas01":[18,19,33,34,9,10],"kas02":[18,19,35,36,9,10],"kas03":[20,21,37,38,11,12,10],"kas04":[18,19,33,34,9,10],"kas05":[20,21,35,36,11,12,10],"kor09":[19],"kte00":[4],"kte02":[0],"lei00":[12,13,32,33,17,37],"lei01":[12,13,32,33,17,37],"lei02":[12,13,32,33,17,37],"lei03":[12,13,32,33,17,37],"lei04":[11,12,30,31],"lei06":[11,12,29,30],"nin00":[21],"nin02":[21],"ryu00":[14,26],"ryu01":[21],"ryu02":[22],"sam01":[35,36],"sui00":[4,5,6,7,23,24,25,26,3],"sui01":[1,0,2,5,3,6,10],"sui02":[1,0,2,5,3,6,10],"sui03":[3],"sui04":[3],"tin03":[17,33],"zac02":[1],"zac03":[10,25]}, true: {"aya02":[1],"aya06":[24,25,9,10,2],"aya16":[8,22],"aya19":[0,10,25,14,29],"bas00":[3],"bas01":[4],"bas02":[14,30],"bas03":[8,9,10,11,47,48,49,50,0,1,2,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76],"bay03":[11,12,30,31,16,17,35,36],"ein02":[24,9,6],"ein03":[5],"gen00":[17,18],"gen01":[32,33],"gen02":[68,67,69,70],"gen04":[31,32],"gen07":[36,37,38,39,0,1,2,3],"hel02":[71,72,75,76,69,70,73,74],"hel05":[9,24],"hel06":[69,70],"hel07":[9,24],"hel10":[1,2],"hel12":[2],"jan04":[32],"jan06":[11,12,30,31,16,17,35,36],"jan07":[33],"kas00":[25,26,37,38,17,18],"kas01":[25,26,38,39,15,16],"kas02":[16,17,32,33],"kas03":[32,33,37,38],"kas04":[32,33],"kas05":[35,36],"kas07":[13,14],"kas18":[3,5,36],"kas20":[26,27,38,39,18,19],"kas21":[26,27,39,40,16,17],"kas22":[19,20,35,36],"kas23":[33,34,38,39],"kas24":[33,34],"kas25":[36,37],"kas27":[14,15],"kas38":[3,5,36],"kas40":[26,27,38,39,18,19],"kas41":[26,27,39,40,16,17],"kas42":[19,20,35,36],"kas43":[33,34,38,39],"kas44":[33,34],"kas45":[36,37],"kas47":[14,15],"kas60":[26,27,38,39,18,19],"kas61":[26,27,39,40,16,17],"kas62":[19,20,35,36],"kas63":[33,34,38,39],"kas64":[33,34],"kas65":[36,37],"kas67":[14,15],"kor07":[15,29],"kor09":[14,15,29,30,2,3,4,5],"kor10":[3,4,5,6],"kor11":[2,3,4,5],"lei00":[24,25,8,9,13,29],"lei01":[24,25,8,9,13,29],"lei03":[23,24,8,9],"lei05":[28,29],"lei06":[0,1],"lei07":[8,9,15,16,25,26,32,33],"lei10":[28,29],"lei13":[8,9,23,24],"lei17":[24,25,8,9,13,29],"lei18":[24,25,8,9,13,29],"lei19":[24,25,8,9,13,29],"lei20":[24,25,8,9,13,29],"lei21":[24,25,8,9,13,29],"lei23":[23,24,8,9],"lei25":[28,29],"lei26":[0,1],"lei27":[8,9,15,16,25,26,32,33],"lei30":[28,29],"lei33":[8,9,23,24],"lei37":[24,25,8,9,13,29],"lei38":[24,25,8,9,13,29],"lei39":[24,25,8,9,13,29],"lei43":[23,24,8,9],"lei45":[28,29],"lei46":[0,1],"lei50":[28,29],"lei65":[28,29],"lei66":[0,1],"lei70":[28,29],"tin01":[21,7],"tin06":[0],"tin07":[0,1,2,3,4,5,6,7],"tin08":[24,25],"tin10":[24,25],"tin12":[13,27],"tin13":[32],"tin14":[3,4,6,7,19,33],"zac02":[1],"zac03":[9,10,26,27,14,15,31,32],"zac06":[1]} };
var BODY_MESH_STRANDS = { false: {"aya00":[[0,1]],"aya01":[[0,1]],"aya02":[[0,1]],"gok00":[[2,3]],"gok01":[[0,0]],"gok02":[[0,0]],"gok03":[[0,0]],"gok04":[[0,0]],"hik00":[[0,2]],"hik01":[[0,1]],"hik02":[[0,1]],"kas00":[[2,6],[4,16],[10,31],[7,23],[13,38]],"kas01":[[2,6],[4,16],[10,31],[7,23],[13,38]],"kas02":[[2,6],[4,16],[10,33],[7,23],[13,40]],"kas03":[[2,6],[4,18],[10,35],[7,25],[13,42]],"kas04":[[2,6],[4,16],[10,31],[7,23],[13,38]],"kas05":[[2,6],[4,18],[10,33],[7,25],[13,40]],"kas11":[[0,1]],"kas12":[[0,1]],"kas13":[[0,1]],"kas14":[[0,1]],"kas15":[[0,1]],"kas16":[[0,1]],"kor02":[[2,3]],"kor09":[[0,1]],"kor10":[[0,1]],"kte00":[[2,3]],"kte01":[[2,3]],"lei04":[[7,16],[13,35]],"lei06":[[7,16],[13,34]],"nin00":[[2,6]],"nin01":[[2,6],[3,11],[9,27]],"ryu01":[[2,2]],"ryu02":[[2,3]],"sam00":[[0,0]],"sam03":[[3,7],[9,22]],"sui00":[[2,2]],"tin00":[[4,9],[10,23],[2,3]],"tin01":[[2,3]],"tin02":[[2,3]],"tin03":[[0,0]]}, true: {"aya00":[[0,0]],"aya01":[[0,0]],"aya02":[[2,2]],"aya06":[[13,29],[7,14]],"aya09":[[13,24]],"aya10":[[2,1]],"aya12":[[2,1]],"aya16":[[7,12],[13,26],[0,0]],"bay00":[[0,0]],"bay02":[[0,0]],"bay05":[[3,7],[9,22]],"ein04":[[2,5]],"jan06":[[2,2]],"kas00":[[2,4]],"kas01":[[2,4]],"kas07":[[0,11]],"kas13":[[2,4]],"kas15":[[0,10],[8,19],[14,29],[3,15],[9,25]],"kas17":[[0,11],[7,18],[13,28]],"kas18":[[7,19],[13,33]],"kas20":[[2,5]],"kas21":[[2,5]],"kas27":[[0,12]],"kas33":[[2,6]],"kas35":[[0,11],[8,20],[14,30],[3,16],[9,26]],"kas37":[[0,12],[7,19],[13,29]],"kas38":[[7,19],[13,33]],"kas40":[[2,5]],"kas41":[[2,5]],"kas47":[[0,12]],"kas53":[[2,6]],"kas55":[[0,11],[8,20],[14,30],[3,16],[9,26]],"kas57":[[0,12],[7,19],[13,29]],"kas60":[[2,5]],"kas61":[[2,5]],"kas67":[[0,12]],"kas73":[[2,6]],"kas75":[[0,11],[8,20],[14,30],[3,16],[9,26]],"kas77":[[0,12],[7,19],[13,29]],"kor02":[[2,3]],"kor03":[[0,2]],"kor04":[[0,2]],"kor08":[[3,7],[9,20]],"kor09":[[2,7],[0,6]],"kor10":[[3,11],[9,24],[0,2]],"kor11":[[0,6]],"kor14":[[3,7],[9,20]],"kor15":[[3,7],[9,20]],"lei15":[[3,5],[9,18]],"lei35":[[3,4],[9,17]],"ryu02":[[0,3]],"ryu03":[[0,3]],"ryu06":[[0,0]],"tin00":[[4,8],[10,21],[2,3]],"tin02":[[2,3]],"tin03":[[2,5]],"tin13":[[2,5]],"tin14":[[0,2],[2,5]]} };
var DOA2U_HAIR_MODELS = {"ayane":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,19],"bass":[1,6,7],"ein":[0,1,2,3,4,5,6],"genfu":[0,1,2,3,4,5,6,7],"hika":[0,1,2,3,4,5,6,7,8,10,11,12,13],"hitomi":[0,1,2,3,4,5,6,7,8,9,10,11,14,15],"janlee":[2],"leifan":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46],"leon":[0,1,5],"ryu":[0,1,4,5],"tina":[0,1,2,3,4,5,6,7,8,9,10,12,13,14,15,16],"zack":[1,2,5,6]};
var DOA3_HAIR_MODELS = {"ayane":[0,1,2,3,4],"bass":[0],"brad":[0,1,2,3,4],"christie":[0,1,2,3,4],"ein":[0,1,2],"genfu":[0,1,2,3],"hayate":[0,1,2,3],"hika":[0,1,2,3],"hitomi":[2,4,5,7,9,10,11],"leifan":[0,1,2,3,4,5,6],"ryu":[0,1,2,3],"tina":[0,1,2,3],"zack":[1,2]};
Disc2Skirt.stems = ["aya03","aya04","aya06","aya09","bas05","kas04","kas05","kas11","kas12","kas15","kas24","kas25","kas31","kas35","kas44","kas45","kas51","kas52","kas55","kas64","kas65","kas71","kas72","kas75","kor03","kor07","kor14","kor15","lei09","lei15","lei29","lei35","tin06"];
Disc2Skirt.panels = {"aya19":[[7,15],[13,30]],"kas04":[[0,4]],"kas05":[[0,4]],"kas11":[[0,3]],"kas24":[[0,5]],"kas25":[[0,5]],"kas31":[[0,5]],"kas44":[[0,5]],"kas45":[[0,5]],"kas51":[[0,5]],"kas64":[[0,5]],"kas65":[[0,5]],"kas71":[[0,5]],"kor07":[[0,2]],"lei04":[[7,12],[13,26]],"lei05":[[7,11],[13,24]],"lei06":[[7,13],[13,26]],"lei10":[[7,11],[13,24]],"lei24":[[7,12],[13,26]],"lei25":[[7,11],[13,24]],"lei26":[[7,13],[13,26]],"lei30":[[7,11],[13,24]],"lei45":[[7,11],[13,24]],"lei46":[[7,13],[13,26]],"lei50":[[7,11],[13,24]],"lei65":[[7,11],[13,24]],"lei66":[[7,13],[13,26]],"lei70":[[7,11],[13,24]]};
Disc2Skirt.openPanels = {"aya11":[[16,2,1]],"kas09":[[23,2,2]],"kas10":[[23,2,3]],"kas29":[[18,2,5]],"kas30":[[18,2,6]],"kas49":[[17,2,5]],"kas50":[[17,2,6]],"kas69":[[16,2,5]],"kas70":[[16,2,6]],"kor06":[[17,2,3]],"aya00":[[0,2,1]],"aya01":[[0,2,1]],"aya04":[[17,0,0]],"aya05":[[16,2,1],[17,2,1]],"aya18":[[0,1,1],[1,1,1]],"bas00":[[0,0,0],[1,1,2],[2,1,2]],"bas01":[[0,1,2],[1,1,2]],"bas02":[[0,1,1],[1,1,1]],"bas03":[[0,1,4],[1,1,4]],"bas04":[[0,1,1],[1,1,1]],"bas06":[[0,1,1],[1,1,1]],"bas07":[[0,1,1],[1,1,1],[5,0,0]],"bay00":[[6,0,0]],"bay02":[[6,0,0]],"ein00":[[12,0,1]],"ein01":[[12,0,4]],"ein04":[[13,2,5],[14,2,5],[15,2,5]],"ein05":[[12,0,4]],"ein06":[[12,0,4]],"gen00":[[3,2,2],[4,2,2]],"gen01":[[3,2,2],[4,2,2]],"gen02":[[1,2,3],[2,2,3]],"gen03":[[1,2,3]],"gen04":[[3,2,2],[4,2,2]],"gen05":[[1,2,2],[2,2,2],[3,2,2]],"gen06":[[1,2,2],[2,2,2],[3,2,2]],"hel00":[[10,2,1],[11,2,1],[12,2,1],[19,0,0],[20,0,0]],"hel01":[[9,2,1],[10,2,1],[17,0,0],[18,0,0]],"hel02":[[16,0,0],[17,0,0]],"hel03":[[9,2,1],[10,2,1],[17,0,0],[18,0,0]],"hel06":[[10,0,0]],"hel08":[[9,2,1],[10,2,1]],"hel12":[[10,2,1],[11,2,1],[12,0,0]],"jan00":[[0,0,0],[1,0,0]],"jan01":[[0,0,0],[1,0,0]],"jan02":[[2,0,0],[3,0,0]],"jan04":[[0,0,0]],"jan07":[[1,0,0]],"kas00":[[40,2,4],[41,2,4]],"kas01":[[31,2,4],[32,2,4]],"kas07":[[32,2,4]],"kas20":[[35,2,5],[36,2,5]],"kas21":[[35,2,5],[36,2,5]],"kas27":[[27,2,5]],"kas40":[[33,2,5],[34,2,5]],"kas41":[[34,2,5],[35,2,5]],"kas47":[[26,2,5]],"kas60":[[24,2,5],[25,2,5]],"kas61":[[33,2,5],[34,2,5]],"kas67":[[25,2,5]],"kor00":[[16,0,0]],"kor02":[[17,2,3],[18,2,3]],"lei00":[[2,1,35],[3,1,35],[11,2,1],[13,2,1]],"lei01":[[2,1,35],[3,1,35],[11,2,1],[13,2,1]],"lei02":[[2,1,31],[3,1,31],[5,0,0]],"lei04":[[2,1,31],[3,1,31],[4,2,1],[5,2,1]],"lei07":[[0,2,1],[2,2,1],[5,1,37],[6,1,37]],"lei08":[[2,1,31],[3,1,31]],"lei09":[[2,1,29],[3,1,29]],"lei11":[[2,1,31],[3,1,31],[5,0,0]],"lei12":[[2,1,31],[3,1,31]],"lei13":[[2,1,33],[3,1,33]],"lei14":[[2,1,30],[3,1,30],[5,2,1]],"lei15":[[2,1,29],[3,1,29]],"lei16":[[2,1,29],[3,1,29]],"lei17":[[2,1,35],[3,1,35],[11,2,1],[13,2,1]],"lei18":[[2,1,35],[3,1,35],[11,2,1],[13,2,1]],"lei19":[[2,1,35],[3,1,35],[11,2,1],[13,2,1]],"lei20":[[16,2,1],[18,2,1]],"lei21":[[16,2,1],[18,2,1]],"lei22":[[10,0,0]],"lei23":[[2,1,33],[3,1,33]],"lei24":[[10,2,1],[11,2,1]],"lei25":[[2,1,31],[3,1,31]],"lei26":[[2,1,31],[3,1,31]],"lei27":[[0,2,1],[2,2,1]],"lei30":[[2,1,31],[3,1,31]],"lei31":[[10,0,0]],"lei34":[[10,2,1]],"lei37":[[16,2,1],[18,2,1]],"lei38":[[16,2,1],[18,2,1]],"lei39":[[16,2,1],[18,2,1]],"leo00":[[0,0,0],[2,1,1]],"leo01":[[0,0,0],[1,1,1]],"leo02":[[0,0,0]],"ryu04":[[0,1,4],[1,1,4],[2,0,3]],"ryu05":[[0,1,4],[1,0,3]],"ryu07":[[0,1,1]],"tin00":[[31,7,13],[32,13,26]],"tin01":[[13,0,2]],"tin06":[[13,0,9]],"tin07":[[13,0,10]],"tin09":[[13,0,2]],"tin16":[[13,2,3]],"zac07":[[0,0,0]]};
Disc2Skirt.separatePanels = {"aya07":[[16,0,60],[17,0,61]],"hel13":[[10,2,27]]};
Disc2Skirt.opaquePrimaryPanels = {"kor02":[[19,2,3]]};
Disc2Skirt.collapsedNormalPanels = {"aya11":[16],"kas09":[23],"kas10":[23],"kas29":[18],"kas30":[18],"kas49":[17],"kas50":[17],"kas69":[16],"kas70":[16],"kor06":[17]};
Disc3Skirt.stems = ["aya03","aya04","gok03","gok04","lei05"];
Disc3Skirt.panels = {"kas11":[[0,1]],"kas12":[[0,1]],"kas13":[[0,1]],"kas14":[[0,1]],"kas15":[[0,1]],"kas16":[[0,1]]};
Disc3Skirt.openPanels = {"aya00":[[0,2,3]],"aya01":[[0,2,3]],"aya02":[[15,0,1],[16,0,1],[17,0,1]],"aya03":[[16,0,1]],"aya04":[[16,0,1]],"bas00":[[0,1,2],[1,1,2]],"bas02":[[2,0,0],[3,1,2],[4,1,2]],"bas03":[[2,1,2],[3,1,2]],"bas04":[[0,1,1],[1,1,1],[2,2,2],[3,2,2]],"bay01":[[0,2,2],[1,1,1]],"bay04":[[0,2,2],[1,2,2]],"bay05":[[0,2,2],[1,2,2]],"gen00":[[3,2,2],[4,2,2]],"gen01":[[12,2,7],[13,2,7],[14,2,7]],"gen02":[[3,2,2],[4,2,2]],"gen03":[[1,2,2],[2,2,2]],"gok01":[[12,0,0]],"gok02":[[12,0,0]],"hik00":[[10,2,4],[11,2,4]],"hik02":[[10,2,3],[11,2,3]],"kas00":[[34,2,6],[35,2,6]],"kas01":[[34,2,6],[35,2,6]],"kas02":[[27,2,6],[28,2,6]],"kas03":[[30,2,6],[31,2,6]],"kas04":[[27,2,6],[28,2,6]],"kas05":[[30,2,6],[31,2,6]],"kas11":[[21,0,1]],"kas12":[[15,0,1]],"kas13":[[14,0,1]],"kas14":[[21,0,1]],"kas15":[[15,0,1]],"kas16":[[14,0,1]],"kor02":[[15,2,3],[16,2,3]],"kor05":[[16,0,1]],"kte00":[[13,2,3]],"kte01":[[13,2,3],[14,2,3],[15,2,3]],"lei00":[[2,1,1],[3,1,1],[14,2,2],[15,2,2]],"lei01":[[2,1,1],[3,1,1],[14,2,2],[15,2,2]],"lei02":[[2,1,1],[3,1,1],[14,2,2],[15,2,2]],"lei03":[[2,1,1],[3,1,1],[14,2,2],[15,2,2]],"lei06":[[6,1,1],[7,1,1],[8,2,2],[9,2,2]],"nin00":[[14,2,6],[15,2,6]],"nin01":[[17,2,6],[18,2,6],[19,2,6]],"ryu01":[[0,2,2],[1,2,2],[2,2,2],[3,1,1]],"ryu02":[[0,2,3],[1,2,3],[2,2,3],[3,1,1]],"sui00":[[23,2,2],[24,2,2]],"sui01":[[13,2,9]],"sui02":[[13,2,9]],"sui03":[[13,2,2],[14,2,2]],"sui04":[[13,2,2],[14,2,2]],"zac01":[[0,0,0]]};
Disc3Skirt.axisPanels = {"aya00":[[20,4,9],[21,10,24]],"aya01":[[20,4,9],[21,10,24]],"gen00":[[5,4,8],[6,10,28]],"gen02":[[5,4,8],[6,10,28]],"gok01":[[14,7,14],[15,13,28]],"gok02":[[14,7,14],[15,13,28]],"gok03":[[17,0,0]],"gok04":[[18,0,0]],"hik01":[[11,4,9],[12,10,25]],"jan00":[[0,7,14],[1,13,29]],"jan02":[[0,7,14],[1,13,29]],"kor02":[[20,4,9],[21,10,24],[22,7,15],[23,13,30]],"kor05":[[18,4,8],[19,10,22]],"kte00":[[17,4,10],[18,10,26]],"kte01":[[16,7,15],[17,13,30]],"nin01":[[15,8,19],[16,14,36]],"sam00":[[6,0,0]],"sui00":[[25,7,19],[26,13,38]],"sui03":[[15,7,15],[16,13,30],[19,4,9],[20,10,24]],"sui04":[[15,7,15],[16,13,30],[19,4,9],[20,10,24]],"tin00":[[33,0,1],[36,7,14],[37,13,28]],"tin01":[[13,7,15],[14,13,30]],"tin02":[[13,7,14],[14,13,28]],"zac00":[[0,6,11],[1,12,26]],"zac03":[[0,7,14],[1,13,29],[2,4,7],[3,10,22]]};
Disc3Skirt.opaquePrimaryPanels = {"kor02":[[17,2,3]],"nin00":[[16,2,6]]};
Disc3Skirt.collapsedNormalPanels = {"kor05":[18,19]};



/* ================= DOAX: doax_cloth.py (BeachCloth) =================
   Pelvis cloth for the CLOTH_OUTFITS wardrobe entries: a Disc3Skirt
   with the DOA2U-style binding, a 32-byte vertex header, capsule /
   ellipsoid contacts only, and per-clip local-space samples cached on
   the instance (reset when the clip changes). */
var DOAX_CLOTH_OUTFITS = { 63: 1, 65: 1, 67: 1, 72: 1, 73: 1, 74: 1, 144: 1, 146: 1, 148: 1, 150: 1, 219: 1, 220: 1, 221: 1, 222: 1 };
var BEACH_PROJECTIONS = { 3: function (args, a, b) { return projectCapsule(args, a, b, false); }, 5: projectEllipsoid };
function BeachCloth(model, cat) {
  var header = companionHeader(cat);
  var section = cat.subarray(header[2], header[3]);
  var dir = munpack(section, 0, "3I"), kind = dir[0], pos = dir[1], nextKind = dir[2];
  var hdr = munpack(section, pos, "8B");
  var mode = hdr[0], space = hdr[1], parent = hdr[2], separate = hdr[3], target = hdr[4],
      columns = hdr[5], levels = hdr[6], pivot = hdr[7];
  var flags = u32(DV(section), pos + 8);
  var offsetTable = u32(DV(section), pos + 0x58);
  if (!(kind === 2 && mode === 0 && space === 1 && parent === 2 && separate === 0 && pivot === 255) ||
      u32(DV(section), pos + 0x4c) || u32(DV(section), pos + 0x50) || u32(DV(section), pos + 0x54))
    err("Unexpected DOAX wardrobe cloth record");
  var valid;
  if (nextKind === 255) {
    valid = flags === 0 && !offsetTable && (target === 0x80 || target === 0x83) &&
      ((columns === 14 && levels === 4) || (columns === 16 && levels === 3));
  } else {
    var kinds = [];
    for (var ki = 0; ki < 6; ki++) kinds.push(u32(DV(section), 8 * ki));
    valid = kinds.join() === "2,0,1,1,1,255" && flags === 0xc0 && !!offsetTable &&
      (target === 0x80 || target === 0x82) && columns === 14 && levels === 4;
  }
  if (!valid) err("Unexpected DOAX cloth layout");
  var objHeader = u32(DV(model), 40 + 4 * (target & 127));
  var weightCount = u32(DV(model), objHeader + 4);
  if (!(weightCount === 0 || weightCount === 1)) err("Unexpected DOAX cloth vertex weights");
  this.stride = 32 + 4 * weightCount;
  Disc3Skirt.call(this, model, section, pos, { objectMask: 127, stride: this.stride });
  this.volumes = this.contacts.map(function (c) { return [c[0], BEACH_PROJECTIONS[c[1]], c[2]]; });
  if (this.volumes.some(function (v) { return !v[1]; })) err("Unexpected DOAX cloth contact kind");
  this.vertexParticles = {};
  var self = this;
  this.binding.copies.forEach(function (groups, particle) {
    groups.forEach(function (g) {
      g[1].forEach(function (v) { self.vertexParticles[v] = [particle, g[0]]; });
    });
  });
  this.samples = [];
}
BeachCloth.prototype = Object.create(Disc3Skirt.prototype);
BeachCloth.prototype.constructor = BeachCloth;
Object.setPrototypeOf(BeachCloth, Disc3Skirt);
BeachCloth.bindingType = SkirtBinding;
BeachCloth.vertexHeader = 32;
Object.defineProperties(BeachCloth.prototype, {
  ultimate: { value: false }, vertexHeader: { value: 32 }
});
BeachCloth.prototype.columnBias = function (angle, root, radial, vertical) {
  /* The XBE quantizes the heading to a 16-bit turn before its sin/cos
     approximation (doax_cloth.py). */
  var a = angle;
  if (a === -1) a = Math.trunc(Math.atan2(root[2], root[0]) * f32(65536 / (Math.PI * 2)));
  else a += 16384;
  var sc = sineCosine(f32(a * f32((Math.PI * 2) / 65536)));
  return [f32(sc[1] * radial), -vertical, f32(sc[0] * radial)];
};
BeachCloth.prototype.reset = function () {
  PelvisCloth.prototype.reset.call(this);
  this.samples = [];
};
BeachCloth.prototype.at = function (tick, worldAt, current) {
  while (this.samples.length <= tick) {
    var frame = this.samples.length;
    var world = frame === tick ? current : worldAt(frame);
    this.step(world);
    var inverse = inverseAffine(world[this.parent]).map(f32);
    var sample = [], self = this;
    this.hem.forEach(function (hem, column) {
      for (var ri = 1; ri < self.history.length; ri++)
        sample.push(fhBoneTransform(inverse, self.history[ri][column][0], true, true));
      sample.push(fhBoneTransform(inverse, hem, true, true));
    });
    this.samples.push(sample);
  }
  return this.samples[tick];
};
BeachCloth.prototype.bakeFrame = function (model, points) {
  var positions = this.binding.positions(points);
  var result = new Uint8Array(model), rd = DV(result), self = this;
  Object.keys(positions).forEach(function (v) {
    var o = self.stream + self.stride * Number(v), pt = positions[v];
    for (var k = 0; k < 3; k++) rd.setFloat32(o + 4 * k, pt[k], true);
  });
  return result;
};

/* PelvisCloth's factories are classmethods in the original: link the
   subclass constructors so forActor / forCostume resolve with the
   subclass as their receiver (and its attached panel tables). */
Object.setPrototypeOf(Disc2Skirt, PelvisCloth);
Object.setPrototypeOf(Disc3Skirt, PelvisCloth);

/* ================= fighting titles: secondary wiring =================
   Attach hair / cloth / skirt simulation to a fighting session and
   advance it frame by frame, mirroring fighting_playback.FightingSkin:
   histories reset when the clip changes or playback seeks backwards,
   intermediate frames step with the partial (hair) worlds, and the
   displayed frame steps with the full pose worlds. A costume whose
   secondary data the pipeline cannot parse keeps the character itself:
   the failing subsystem is disabled, never the load. */
function fightPoseMatricesWrist(prepared, pose, splitWrists, wristStrand) {
  if (!wristStrand) return fightPoseMatrices(prepared, pose, splitWrists);
  var offsets = prepared[0], limbs = prepared[1];
  var bones = [];
  for (var i = 0; i < 32; i++) bones.push(identity());
  var torso = fightTorso(pose, offsets, prepared[2]);
  bones[2] = torso[0]; bones[0] = torso[1]; bones[1] = torso[2];
  [16, 20].forEach(function (i) { bones[i] = moveMatrix(bones[0], offsets[i]); });
  [17, 21].forEach(function (i) { bones[i] = moveMatrix(bones[1], offsets[i]); });
  limbs.forEach(function (limb) { placeLimb(limb, offsets, pose, bones); });
  [[4, 5, 24, 28], [10, 11, 25, 29]].forEach(function (w) {
    var forearm = w[0], hand = w[1], inner = w[2], wrist = w[3];
    var aligned = wristProduct(bones[hand], wristSwing(bones[hand], bones[forearm]));
    aligned[12] = bones[forearm][12]; aligned[13] = bones[forearm][13]; aligned[14] = bones[forearm][14];
    bones[wrist] = aligned.slice();
    bones[wrist][12] = bones[hand][12]; bones[wrist][13] = bones[hand][13]; bones[wrist][14] = bones[hand][14];
    bones[forearm] = wristBlend(bones[forearm], aligned, 0.5);
    bones[inner] = splitWrists ? wristBlend(bones[forearm], aligned, 0.5) : bones[forearm].slice();
  });
  fightDerivedBones(bones, offsets);
  return bones;
}
function fhHairWorlds(session, pose, worldCount) {
  var hair = session.hair;
  var wc = worldCount != null ? worldCount : (hair ? hair.worldCount : 0);
  if (session.ultimate) {
    if (wc <= 2) {
      var torso = fightTorso(pose, session.prepared[0], session.prepared[2]);
      return [torso[1], torso[2]];
    }
    return fightPoseMatricesWrist(session.prepared, pose, session.splitWrists, hair && hair.wristStrand).slice(0, wc);
  }
  if (wc <= 2) {
    /* Partial torso worlds carry no limb targets; place the pelvis
       with the root's horizontal channels zeroed, exactly as
       doa3PoseMatrices' in-place copy does, so these worlds live
       in the same frame as the full solve. */
    var pelvis = matJoint(identity(), [0, pose[1], 0], pose.slice(3, 6));
    var chest = matJoint(pelvis, session.offsets[0], pose.slice(6, 9));
    var head = matJoint(chest, session.offsets[1], pose.slice(9, 12));
    return [chest, head];
  }
  return doa3PoseMatrices(session.rig, session.offsets, pose, wc > 17);
}
/* DOA3 かすみ衣装4 (kas14 / kas15 / kas16 — the three hair variants of
   the grouped costume 04), 衣装3 (kas11 / kas12 / kas13 — the same
   costume in a different top color, with identical cloth panel
   structure) and 衣装2 (kas06 / kas07 / kas08 — the same skirt
   family; its CAT record carries the same PelvisCloth layout
   SkirtContact validates: 16 columns, 5–6 levels, object 6):
   a deliberate deviation toward the DOA2U
   handling of the same costume. In DOA2U this costume's skirt is a
   Disc2Skirt particle cloth — gravity, damping, bend and ring-width
   constraints, with the thigh contacts projecting particles locally —
   so it drapes and swings like fabric. The DOA3 port has handled this
   skirt with SkirtContact instead: a static pass that scales the
   whole skirt radially outward, height band by height band, to the
   thighs' widest cross-section (+0.004). The surface keeps its
   bind-pose cone, uniformly inflated, every frame — it reads as a
   stiff umbrella and never moves like cloth.
   The costume's own CAT skirt record is, however, a full PelvisCloth
   record: the pointer table at +0x34 (rings, lengths, angles, roots,
   binding dest, contacts, normals) is the cloth layout, and
   SkirtContact itself reads its dest / contacts out of that same
   table, so the record carries the costume's own cloth parameters
   (segment lengths, gravity, follow, damping, radial / vertical bias,
   decay, bend, limit). For these three costumes the record therefore runs
   through the DOA3 cloth solver (Disc3Skirt), the same treatment
   DOA2U gives its counterpart; every other SkirtContact costume
   (kor09) keeps the SkirtContact handling unchanged.
   The solver is validated before it is trusted: construction, two
   solver steps and a vertex pass under identity worlds must all
   produce finite positions, otherwise the costume keeps SkirtContact.
   The same fallback applies at runtime — if a step or vertex pass
   ever throws, the cloth disables itself, SkirtContact takes over
   from that frame on, and the frame itself never fails. */
var DOA3_CLOTH_SKIRT_STEMS = { kas06: 1, kas07: 1, kas08: 1, kas11: 1, kas12: 1, kas13: 1, kas14: 1, kas15: 1, kas16: 1 };
function installDoa3ClothSkirt(session) {
  var se = munpack(session.cat, 8, "2I");
  var section = session.cat.subarray(se[0], se[1]);
  var pos = null;
  for (var at = 0; at + 7 < section.length; at += 8) {
    var kp = munpack(section, at, "2I");
    if (kp[0] === 255) break;
    if (kp[0] === 2) { pos = kp[1]; break; }
  }
  if (pos === null) return false;
  var cloth = new Disc3Skirt(session.model, section, pos);
  if (cloth.obj !== 6 || (cloth.obj in session.cloths) ||
      !Object.keys(cloth.binding.targets).length) return false;
  var worlds = [];
  for (var wi = 0; wi < 32; wi++) worlds.push(identity());
  cloth.step(worlds);
  cloth.step(worlds);
  var positions = cloth.vertices(worlds)[0];
  var keys = Object.keys(positions);
  if (!keys.length) return false;
  for (var ki = 0; ki < keys.length; ki++)
    if (!positions[keys[ki]].every(isFinite)) return false;
  cloth.reset();
  var rawStep = cloth.step.bind(cloth);
  var rawVertices = cloth.vertices.bind(cloth);
  function disable() {
    if (cloth._skirtFallback) return;
    cloth._skirtFallback = true;
    cloth.reset();
    delete session.cloths[cloth.obj];
    try {
      session.skirt = SkirtContact.forCostume(session.model, session.cat,
        session.rigidDraws, session.select, session.stem);
    } catch (e) { session.skirt = null; }
  }
  cloth.step = function (w) {
    if (cloth._skirtFallback) return;
    try { rawStep(w); } catch (e) { disable(); }
  };
  cloth.vertices = function (w, preceding) {
    if (cloth._skirtFallback) return [{}, {}];
    try { return rawVertices(w, preceding); }
    catch (e) { disable(); return [{}, {}]; }
  };
  session.cloths[cloth.obj] = cloth;
  return true;
}
function initFightingSecondary(session, fighter) {
  session.hair = null; session.cloths = {}; session.clothAnchors = null; session.skirt = null;
  session._linedAuto = undefined;
  session._simSlot = null; session._simTick = -1; session._frameSim = null;
  session._frameSimSlot = null; session._frameSimTick = -1;
  var ultimate = session.ultimate;
  var strands = (BODY_STRANDS[ultimate][session.stem] || []).concat(BODY_MESH_STRANDS[ultimate][session.stem] || []);
  session.bodyStrands = strands;
  var models = ultimate ? DOA2U_HAIR_MODELS : DOA3_HAIR_MODELS;
  var outfit = session.charRecord ? session.charRecord.outfit_id : 0;
  session.hasHair = strands.length > 0 || fighter === "kasumi" || ((models[fighter] || []).indexOf(outfit) >= 0);
  if (session.hasHair) {
    try { session.hair = new KasumiHair(session.model, session.cat, ultimate, strands,
      ultimate && session.stem === "hks00" ? [23] : null); }
    catch (e) { session.hair = null; }
  }
  try {
    session.cloths = ultimate
      ? Disc2Skirt.forActor(session.model, session.cat, session.stem)
      : Disc3Skirt.forActor(session.model, session.cat, session.stem);
  } catch (e) { session.cloths = {}; }
  if (ultimate) {
    try { session.clothAnchors = new Disc2ClothAnchors(session.cloths, session.chest, session.model, session.cat); }
    catch (e) { session.clothAnchors = null; }
  } else {
    var clothSkirt = false;
    if (DOA3_CLOTH_SKIRT_STEMS[(session.stem || "").toLowerCase()]) {
      try { clothSkirt = installDoa3ClothSkirt(session); }
      catch (e) { clothSkirt = false; }
    }
    if (!clothSkirt) {
      try { session.skirt = SkirtContact.forCostume(session.model, session.cat, session.rigidDraws, session.select, session.stem); }
      catch (e) { session.skirt = null; }
    }
  }
  /* Objects driven by body strands (strands anchored anywhere but
     the head): the set fightingStrandDepenetrate keeps out of the
     body after each bake. Prop strands (handheld attachments) are
     excluded — a held prop is posed by the hand, not draped. */
  session._strandObjs = null;
  if (session.hair) {
    var strandObjs = {};
    var propParent = session.hair.propSlot;
    session.hair.strands.forEach(function (st) {
      if (st.parent === 1 || st.parent === propParent) return;
      Object.keys(st.copies || {}).forEach(function (o) { strandObjs[o] = true; });
      (st.drawObjects || []).forEach(function (o) { strandObjs[o] = true; });
    });
    var strandList = Object.keys(strandObjs).map(Number);
    if (strandList.length) session._strandObjs = strandList;
  }
}
/* Advance the secondary simulation to (slot, tick) and return the frame's
   posed-space data: hair vertex overrides, hair normals, rigid strand
   matrices, and (DOA3) cloth surfaces + skirt points. For DOA2U the cloth
   result is baked into the model bytes by bakeFrame instead. */
FightingSession.prototype.advanceSecondary = function (slot, tick) {
  var empty = { hairPoints: null, hairNormals: null, rigidMats: null, clothSurfaces: null, skirtPoints: null, worlds: null };
  if (!this.hair && !Object.keys(this.cloths).length && !this.skirt) return empty;
  var clip = this.clips.getClip(slot);
  var didReset = false;
  if (slot !== this._simSlot || tick <= this._simTick) {
    if (this.hair) this.hair.links = this.hair.strands.map(function () { return null; });
    Object.keys(this.cloths).forEach(function (obj) { this.cloths[obj].reset(); }, this);
    this._simTick = -1;
    this._simSlot = slot;
    didReset = true;
  }
  var self = this;
  function stepFrame(frame, full) {
    var pose = clip.sample(frame);
    var worlds, points = null;
    if (full) {
      worlds = self.ultimate ? fightPoseMatricesWrist(self.prepared, pose, self.splitWrists, self.hair && self.hair.wristStrand)
                             : doa3PoseMatrices(self.rig, self.offsets, pose, self.wrists);
    } else {
      /* Intermediate frames step every subsystem with the partial
         worlds, sized as in FightingSkin.frame: the count covers the
         hair AND every cloth, so cloth contact bones are never read
         past the end of the array (an undefined matrix there poisoned
         or crashed the cloth history the displayed frame then used). */
      var wc = self.hair ? self.hair.worldCount : 0;
      Object.keys(self.cloths).forEach(function (obj) { wc = Math.max(wc, self.cloths[obj].worldCount); });
      worlds = fhHairWorlds(self, pose, wc);
    }
    if (self.hair) {
      self.hair.updateAnchors(self.chest, clip, frame);
      points = self.hair.step(worlds, full);
    }
    if (self.ultimate && self.clothAnchors) self.clothAnchors.update(clip, frame);
    Object.keys(self.cloths).forEach(function (obj) { self.cloths[obj].step(worlds); });
    return [worlds, points];
  }
  if (didReset && Object.keys(this.cloths).length) {
    /* Static warm-up on reset: a cloth's first step after a reset is
       its cold start — the solver's initial-state step skips the
       column-limit constraint and the particle history is unsettled,
       so the frame displayed right after a motion is picked (or a
       seek / loop rewind) showed that transient as a still: measured
       on DOA3 sui03 / sui04, motion 000 frame 0, the cold state sits
       up to 0.153 m (sleeves) and 0.291 m (apron) away from the
       settled state at the same pose, which reads as the cuff
       hanging below the wrist. The solver itself matches the
       original and is untouched; instead, on reset only, every cloth
       is stepped 45 extra times on the displayed frame's worlds
       before the normal sequential stepping begins. 45 is the
       measured convergence point at that frame (sleeves 0.000 m,
       apron at most 0.002 m from the 90-step settled reference).
       The reset branch is shared by every costume with cloth, so
       this applies to all stems; sequential playback (no reset)
       never takes this path and its trajectory is unchanged. */
    if (self.ultimate && self.clothAnchors) self.clothAnchors.update(clip, tick);
    var warmPose = clip.sample(tick);
    var warmWorlds = self.ultimate ? fightPoseMatricesWrist(self.prepared, warmPose, self.splitWrists, self.hair && self.hair.wristStrand)
                                   : doa3PoseMatrices(self.rig, self.offsets, warmPose, self.wrists);
    for (var wi = 0; wi < 45; wi++)
      Object.keys(self.cloths).forEach(function (obj) { self.cloths[obj].step(warmWorlds); });
  }
  for (var f = this._simTick + 1; f < tick; f++) stepFrame(f, false);
  var last = stepFrame(tick, true);
  this._simTick = tick;
  var worlds = last[0], hairPoints = last[1];
  var hairNormals = null;
  if (this.hair && hairPoints) {
    hairNormals = {};
    Object.keys(this.hair.surfaces).forEach(function (obj) {
      hairNormals[obj] = self.hair.surfaces[obj].normals(hairPoints[obj] || {});
    });
  }
  var skirtPoints = null;
  if (this.skirt) {
    try { skirtPoints = this.skirt.points(worlds); } catch (e) { skirtPoints = null; }
  }
  return {
    hairPoints: hairPoints, hairNormals: hairNormals,
    rigidMats: this.hair ? this.hair.rigidMatrices(worlds) : null,
    clothSurfaces: null, skirtPoints: skirtPoints, worlds: worlds
  };
};
/* DOA3 cloth surfaces for one frame, after the chest weight is known
   (fighting_playback's packet passes the chest-deformed positions of the
   chest object's normal sources into the cloth normal pass). */
FightingSession.prototype.clothSurfacesAt = function (sim, chestWeight) {
  if (this.ultimate || !sim.worlds) return null;
  var out = {}, self = this;
  Object.keys(this.cloths).forEach(function (obj) {
    var cloth = self.cloths[obj];
    var preceding = null;
    if (self.chest && Number(obj) === self.chest.obj)
      preceding = self.chest.surfacePositions(cloth.normalSources, chestWeight);
    out[obj] = cloth.vertices(sim.worlds, preceding);
  });
  return out;
};


/* ================= NINJA GAIDEN Black: KMD models and chr_dat motion banks =================
   Port of the verified ngb_tools implementation (ngb-port repo:
   teamninja chunk, xpr resources, kmd model/mesh/objinfo/hierarchy/
   vertices/pushbuffer/topology, kmd motion and rig). The ISO layout
   and format facts are the measured ones in the NGB inventory report:
   XDVDFS and AFS are the same containers as the DOA titles (the Disc
   and afsReadEntries above are reused unchanged); the model is the
   Team Ninja KMD chunk (OBJINFO / XPR0 / HIERARC slots), the mesh
   descriptors are the XPR0 USERDATA records, vertices are FVF,
   indices are u16 triangle strips, and the motion banks are chr_dat
   chunks whose key encoding matches DOA3's scalar tracks.

   Two motion layouts exist in the target characters' banks, told
   apart by the bank's own track count, never assumed: the 44-track
   layout (root position, hip/chest/head Euler triples, and four
   8-track limb blocks holding IK targets — Ryu's and Murai's banks)
   and the per-bone FK layout (root position plus one Euler triple
   per detail bone of the model, in object order — Rachel's 66-track
   and Ayane's 75-track banks; verified on the real banks: posed with
   this mapping the feet stay on the floor and the head at its bind
   height, while the IK reading puts the limb targets metres away).
   The rig is deduced from each model's own HIERARC (see ngbBuildRig):
   Rachel, Ayane and the cutscene models carry one more trunk segment
   than Ryu, so no fixed hierarchy shape is assumed anywhere. */

/* ---------- Team Ninja chunk (KMD, OBJINFO, HIERARC, chr_dat) ---------- */
function ngbTagAt(d, o) {
  var s = "";
  for (var i = 0; i < 12; i++) {
    var c = d.getUint8(o + i);
    if (c === 0) break;
    if (c < 0x20 || c > 0x7e) return null;
    s += String.fromCharCode(c);
  }
  return s || null;
}
function ngbParseChunk(data) {
  var d = DV(data);
  if (data.length < 0x20) err("Team Ninjaチャンクのヘッダーが不正です。");
  var tag = ngbTagAt(d, 0);
  if (!tag) err("Team Ninjaチャンクのタグが不正です。");
  var nSlots = u32(d, 0x10), tablePos = u32(d, 0x18);
  if (u32(d, 0x1c) !== 0x20) err("Team Ninjaチャンクのヘッダーサイズが不正です。");
  if (nSlots > 4096 || tablePos < 0x20 || tablePos + 4 * nSlots > data.length)
    err("Team Ninjaチャンクのスロット表が不正です。");
  var offsets = [], used = [];
  for (var i = 0; i < nSlots; i++) {
    var off = u32(d, tablePos + 4 * i);
    offsets.push(off);
    if (off) {
      if (!(tablePos + 4 * nSlots <= off && off < data.length)) err("Team Ninjaチャンクのスロット位置が不正です。");
      if (used.indexOf(off) < 0) used.push(off);
    }
  }
  used.sort(function (a, b) { return a - b; });
  var ends = {};
  used.forEach(function (o, i) { ends[o] = i + 1 < used.length ? used[i + 1] : data.length; });
  var slots = [];
  offsets.forEach(function (off, i) { if (off) slots.push({ index: i, offset: off, end: ends[off] }); });
  return { tag: tag, slots: slots };
}

/* ---------- XPR0 resources ---------- */
/* The buffer records (kind 0/1/2) keep the Cxbx field order
   Common/Data/Lock (push buffers add Size/AllocationSize and one
   trailing u32, 24 bytes total); the DOA-side texResources walk is
   not reused because its record sizes differ. Texture records
   (kind 4) share the DOA layout, so texDescribe / texDecode below
   interpret them unchanged. */
function ngbParseXpr(data) {
  var d = DV(data);
  if (data.length < 12 || !bytesEq(d, 0, "XPR0")) err("XPR0のマジックが不正です。");
  var total = u32(d, 4), header = u32(d, 8);
  if (!(12 < header && header <= total && total <= data.length)) err("XPR0のサイズが不正です。");
  var resources = [], pos = 12, guard = 0;
  while (pos + 4 <= header) {
    if (++guard > 16384) err("XPR0のリソース表が不正です。");
    var common = u32(d, pos);
    if (common === 0xffffffff) break;
    if (common === 0x80000000) {
      var sz = u32(d, pos + 4);
      if (pos + 8 + sz > header) err("XPR0のUSERDATAが不正です。");
      resources.push({ kind: "user", payload: data.subarray(pos + 8, pos + 8 + sz) });
      pos += 8 + sz;
      continue;
    }
    var kind = (common >> 16) & 7;
    if (kind === 4) {
      if (pos + 20 > header) err("XPR0のテクスチャレコードが不正です。");
      resources.push({ kind: 4, dataOff: u32(d, pos + 4), format: u32(d, pos + 12), size: u32(d, pos + 16), palette: null });
      pos += 20;
    } else if (kind === 2) {
      if (pos + 24 > header) err("XPR0のプッシュバッファレコードが不正です。");
      resources.push({ kind: 2, dataOff: u32(d, pos + 4), size: u32(d, pos + 12) });
      pos += 24;
    } else if (kind === 0 || kind === 1 || kind === 3) {
      if (pos + 12 > header) err("XPR0のバッファレコードが不正です。");
      resources.push({ kind: kind, dataOff: u32(d, pos + 4), common: common });
      pos += 12;
    } else {
      err("XPR0の未対応リソース種別です (" + kind + ")");
    }
  }
  /* P8 palettes: a texture takes the palette record that follows it
     in the header list, or the file's only palette (the association
     the verified exporter uses). */
  var palettes = resources.filter(function (r) { return r.kind === 3; });
  resources.forEach(function (r, i) {
    if (r.kind !== 4) return;
    var pal = resources[i + 1] && resources[i + 1].kind === 3 ? resources[i + 1]
      : (palettes.length === 1 ? palettes[0] : null);
    if (pal) r.palette = { off: pal.dataOff, bytes: 4 * (256 >> ((pal.common >>> 30) & 3)) };
  });
  var xpr = { header: header, total: total, resources: resources, data: data };
  /* Byte extent of each resource's data: up to the next data offset
     or the end of the data region (as in texturePayloads). */
  var starts = [];
  resources.forEach(function (r) { if (r.dataOff !== undefined && starts.indexOf(r.dataOff) < 0) starts.push(r.dataOff); });
  starts.sort(function (a, b) { return a - b; });
  xpr.extents = {};
  starts.forEach(function (o, i) { xpr.extents[o] = (i + 1 < starts.length ? starts[i + 1] : total - header) - o; });
  xpr.bytes = function (dataOff, length) {
    if (dataOff < 0 || length < 0 || header + dataOff + length > total) err("XPR0のデータ範囲が不正です。");
    return data.subarray(header + dataOff, header + dataOff + length);
  };
  return xpr;
}

/* ---------- OBJINFO / HIERARC ---------- */
function ngbParseObjinfo(data) {
  var chunk = ngbParseChunk(data);
  if (chunk.tag !== "OBJINFO") err("OBJINFOではないチャンクです。");
  var d = DV(data);
  return chunk.slots.map(function (slot) {
    var o = slot.offset;
    if (slot.end - o < 0x90) err("OBJINFOのエントリが不正です。");
    if (!(d.getUint8(o) === 0x4f && d.getUint8(o + 1) === 0x49 && d.getUint8(o + 2) === 1 && d.getUint8(o + 3) === 1))
      err("OBJINFOのエントリマジックが不正です。");
    function v3(at) { return [f32r(d, o + at), f32r(d, o + at + 4), f32r(d, o + at + 8)]; }
    return { index: slot.index, submeshCount: u32(d, o + 8), group: u32(d, o + 0x0c),
      translation: v3(0x30), rotation: v3(0x40), scale: v3(0x50) };
  });
}
function ngbParseHierarc(data) {
  var chunk = ngbParseChunk(data);
  if (chunk.tag !== "HIERARC") err("HIERARCではないチャンクです。");
  var d = DV(data);
  var root = u32(d, 0x28);
  var parents = {}, children = {};
  chunk.slots.forEach(function (slot) {
    var o = slot.offset;
    var nChildren = u16(d, o + 4);
    var list = [];
    for (var i = 0; i < nChildren; i++) {
      var c = u16(d, o + 8 + 2 * i);
      list.push(c);
      if (!(c in parents)) parents[c] = slot.index;
    }
    children[slot.index] = list;
  });
  return { root: root, parents: parents, children: children };
}

/* ---------- FVF vertex layout ---------- */
function ngbVertexLayout(fvf) {
  var position = fvf & 0x00e;
  if (position === 0x004) return null;   /* XYZRHW */
  var weights = { 0x002: 0, 0x006: 1, 0x008: 2, 0x00a: 3 }[position];
  if (weights === undefined) return null;
  var texCount = (fvf & 0xf00) >> 8;
  var known = 0x00e | 0x010 | 0x020 | 0x040 | 0x080 | 0xf00, i;
  for (i = 0; i < texCount; i++) known |= 0x3 << (16 + 2 * i);
  if (fvf & ~known) return null;
  var offset = 12 + 4 * weights;
  var normal = null, diffuse = null, texcoord = null, texcoordFloats = 0;
  if (fvf & 0x010) { normal = offset; offset += 12; }
  if (fvf & 0x020) offset += 4;
  if (fvf & 0x040) { diffuse = offset; offset += 4; }
  if (fvf & 0x080) offset += 4;
  var floatsTable = [2, 3, 4, 1];
  for (i = 0; i < texCount; i++) {
    var fl = floatsTable[(fvf >> (16 + 2 * i)) & 3];
    if (i === 0) { texcoord = offset; texcoordFloats = fl; }
    offset += 4 * fl;
  }
  return { fvf: fvf, stride: offset, weightCount: weights, normal: normal, diffuse: diffuse,
    texcoord: texcoord, texcoordFloats: texcoordFloats };
}
function ngbDecodeVertices(xpr, vb, layout, count) {
  var raw = xpr.bytes(vb.dataOff, count * layout.stride), d = DV(raw), stride = layout.stride;
  var positions = [], normals = layout.normal !== null ? [] : null,
      uvs = layout.texcoord !== null ? [] : null,
      weights = layout.weightCount ? [] : null,
      colors = layout.diffuse !== null ? [] : null;
  for (var i = 0; i < count; i++) {
    var o = i * stride;
    positions.push([d.getFloat32(o, true), d.getFloat32(o + 4, true), d.getFloat32(o + 8, true)]);
    if (normals) normals.push([d.getFloat32(o + layout.normal, true), d.getFloat32(o + layout.normal + 4, true), d.getFloat32(o + layout.normal + 8, true)]);
    if (uvs) uvs.push([d.getFloat32(o + layout.texcoord, true), layout.texcoordFloats >= 2 ? d.getFloat32(o + layout.texcoord + 4, true) : 0]);
    if (weights) weights.push(d.getFloat32(o + 12, true));
    if (colors) colors.push(u32(d, o + layout.diffuse));
  }
  return { positions: positions, normals: normals, uvs: uvs, weights: weights, colors: colors };
}

/* ---------- mesh descriptors (USERDATA) ---------- */
function ngbParseSubmeshRecord(d, pos) {
  var fixed = [];
  for (var i = 0; i < 24; i++) fixed.push(u32(d, pos + 4 * i));
  var nTex = fixed[2], hasMaterial = fixed[8];
  if (hasMaterial !== 0 && hasMaterial !== 1) err("サブメッシュのマテリアル指定が不正です。");
  if (nTex > 8) err("サブメッシュのテクスチャ段数が不正です。");
  var end = pos + 0x60 + 0x50 * hasMaterial + 0x40 * nTex;
  /* The D3DMATERIAL8 block (0x50 bytes when present) opens with the
     diffuse RGBA. Its alpha is a render input, not metadata: the game
     blends a stage with texel alpha x diffuse alpha, and the runtime-
     toggled overlay layers (the alternate face, the arm effect, the
     red "eye2" ring over Ryu's eyes) carry diffuse alpha 0 — hidden
     in the game's default state. Dropping it made those layers render
     at full texture alpha. Only the alpha is carried into the GLB
     (see ngbBuildGlb's materialFor); the RGB is a lighting tint the
     viewer's own rig replaces, exactly as for opaque materials. */
  var diffuse = null;
  if (hasMaterial) {
    var mo = pos + 0x60;
    diffuse = [f32r(d, mo), f32r(d, mo + 4), f32r(d, mo + 8), f32r(d, mo + 12)];
  }
  var cursor = pos + 0x60 + 0x50 * hasMaterial, stages = [];
  for (var s = 0; s < nTex; s++) {
    stages.push({ texture: i32(d, cursor + 4) });
    cursor += 0x40;
  }
  return { sub: { index: fixed[0], part: fixed[1], source: fixed[4], start: fixed[5], size: fixed[6],
      fixed: fixed, stages: stages, diffuse: diffuse }, end: end };
}
function ngbParseDescriptor(payload) {
  var d = DV(payload);
  if (payload.length < 8) err("メッシュ記述子が不正です。");
  var nParts = u32(d, 0), nSub = u32(d, 4);
  if (nParts > 16 || nSub > 256) err("メッシュ記述子が不正です。");
  var pos = 8 + 0x20 * nParts;
  if (pos > payload.length) err("メッシュ記述子が不正です。");
  var partHeaders = [], p;
  for (p = 0; p < nParts; p++) {
    var at = 8 + 0x20 * p;
    partHeaders.push({ fvf: u32(d, at), vertexCount: u32(d, at + 0x0c), stride: u32(d, at + 0x10), indexCount: u32(d, at + 0x1c) });
  }
  var records = partHeaders.map(function () { return []; }), order = [];
  for (var ordinal = 0; ordinal < nSub; ordinal++) {
    if (pos + 0x60 > payload.length) err("メッシュ記述子が不正です。");
    var part = u32(d, pos + 4);
    if (part >= nParts) err("サブメッシュのパーツ指定が不正です。");
    var rec = ngbParseSubmeshRecord(d, pos);
    if (rec.end > payload.length) err("メッシュ記述子が不正です。");
    order.push([part, records[part].length]);
    records[part].push(rec.sub);
    pos = rec.end;
  }
  if (pos !== payload.length) err("メッシュ記述子の長さが不正です。");
  var parts = partHeaders.map(function (h, i) {
    return { fvf: h.fvf, vertexCount: h.vertexCount, stride: h.stride, indexCount: h.indexCount, submeshes: records[i] };
  });
  return { parts: parts, order: order };
}

/* ---------- push buffers ---------- */
function ngbDecodePushBuffer(data) {
  var d = DV(data), words = Math.floor(data.length / 4), indices = [], state = 0, i = 0;
  function header(word, at) {
    if ((word & 0xe0030003) !== 0 && (word & 0xe0030003) !== 0x40000000)
      err("プッシュバッファの命令が不正です (" + at + ")");
    if ((word >> 13) & 7) err("プッシュバッファのサブチャネルが不正です。");
    return [word & 0x1ffc, (word >> 18) & 0x7ff];
  }
  while (i < words && state !== 2) {
    var h = header(u32(d, 4 * i), 4 * i), method = h[0], count = h[1];
    if (i + 1 + count > words) err("プッシュバッファの命令が不正です。");
    var j;
    if (method === 0x17fc) {
      if (count !== 1) err("プッシュバッファの命令が不正です。");
      var op = u32(d, 4 * (i + 1));
      if (state === 0 && op === 6) state = 1;
      else if (state === 1 && op === 0) state = 2;
      else err("プッシュバッファの命令順が不正です。");
    } else if (method === 0x1800 && state === 1) {
      for (j = 0; j < count; j++) { var w = u32(d, 4 * (i + 1 + j)); indices.push(w & 0xffff, w >>> 16); }
    } else if (method === 0x1808 && state === 1) {
      for (j = 0; j < count; j++) indices.push(u32(d, 4 * (i + 1 + j)));
    } else {
      err("プッシュバッファの未対応命令です (" + method.toString(16) + ")");
    }
    i += 1 + count;
  }
  if (state !== 2) err("プッシュバッファに終了命令がありません。");
  /* One u32 after END is ignored whatever its value; anything beyond
     it must be zero (the game's 2,137 push buffers all follow this). */
  for (var k = i + 1; k < words; k++) if (u32(d, 4 * k) !== 0) err("プッシュバッファの末尾が不正です。");
  return indices;
}
function ngbStripTriangles(indices) {
  var out = [];
  for (var i = 0; i + 2 < indices.length; i++) {
    var a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a === b || b === c || a === c) continue;
    if (i % 2 === 0) out.push(a, b, c); else out.push(b, a, c);
  }
  return out;
}

/* ---------- KMD model ---------- */
/* Object k pairs OBJINFO entry k, HIERARC node k, USERDATA k+1 and
   one VB/IB pair per descriptor part, all in XPR0 resource order.
   Submeshes that read from a push buffer consume the XPR0 push
   buffers in order across the whole model. A multi-part object is
   presented merged (vertices concatenated, indices offset), exactly
   as the verified exporter presents it. */
function ngbParseKmd(data) {
  var chunk = ngbParseChunk(data);
  if (chunk.tag !== "KMD") err("KMDではないデータです。");
  var d = DV(data), slots = {};
  chunk.slots.forEach(function (slot) {
    var tag = bytesEq(d, slot.offset, "XPR0") ? "XPR0" : ngbTagAt(d, slot.offset);
    if (!tag) return;
    if (slots[tag]) err("KMDのスロットが重複しています (" + tag + ")");
    slots[tag] = slot;
  });
  if (!slots.OBJINFO) err("KMDにOBJINFOがありません。");
  if (!slots.XPR0) err("KMDにXPR0がありません。");
  var infos = ngbParseObjinfo(data.subarray(slots.OBJINFO.offset, slots.OBJINFO.end));
  var hierarchy = slots.HIERARC ? ngbParseHierarc(data.subarray(slots.HIERARC.offset, slots.HIERARC.end))
    : { root: 0, parents: {}, children: {} };
  var xpr = ngbParseXpr(data.subarray(slots.XPR0.offset, slots.XPR0.end));
  var userdata = [], textures = [], pairs = [], pushBuffers = [];
  xpr.resources.forEach(function (r) {
    if (r.kind === "user") userdata.push(r.payload);
    else if (r.kind === 4) textures.push(r);
    else if (r.kind === 0) pairs.push({ vb: r, ib: null });
    else if (r.kind === 1) {
      if (!pairs.length || pairs[pairs.length - 1].ib) err("XPR0のインデックスバッファの対応が不正です。");
      pairs[pairs.length - 1].ib = r;
    } else if (r.kind === 2) pushBuffers.push(r);
  });
  if (!userdata.length || infos.length !== userdata.length - 1)
    err("KMDのオブジェクトと記述子が対応しません。");
  var descriptors = [];
  for (var k = 0; k < infos.length; k++) descriptors.push(ngbParseDescriptor(userdata[k + 1]));
  var partTotal = descriptors.reduce(function (s, desc) { return s + desc.parts.length; }, 0);
  if (partTotal !== pairs.length) err("KMDのオブジェクトと頂点バッファが対応しません。");
  var decodedPush = pushBuffers.map(function (pb) {
    try { return ngbDecodePushBuffer(xpr.bytes(pb.dataOff, pb.size)); }
    catch (e) { return []; }
  });
  var objects = [], cursor = 0, pbCursor = 0;
  descriptors.forEach(function (desc, objIndex) {
    var parts = [], base = 0;
    desc.parts.forEach(function (partDesc, p) {
      var pair = pairs[cursor++];
      var layout = ngbVertexLayout(partDesc.fvf);
      if (layout && layout.stride !== partDesc.stride) layout = null;
      var usesIb = partDesc.submeshes.some(function (s) { return s.source === 2; });
      if (!pair.ib && (usesIb || partDesc.indexCount)) err("KMDのインデックスバッファがありません (obj" + objIndex + ")");
      parts.push({ desc: partDesc, vb: pair.vb, ib: pair.ib, layout: layout, base: base });
      base += partDesc.vertexCount;
    });
    var obj = { index: objIndex, info: infos[objIndex], parts: parts, order: desc.order,
      layout: null, verticesCache: null, submeshData: null };
    if (parts.length === 1) obj.layout = parts[0].layout;
    else if (parts.length && parts.every(function (p) { return p.layout; })) {
      obj.layout = { stride: parts[0].layout.stride, weightCount: 0, normal: parts[0].layout.normal,
        diffuse: parts[0].layout.diffuse, texcoord: parts[0].layout.texcoord, texcoordFloats: parts[0].layout.texcoordFloats };
    }
    /* Push-buffer submeshes, in descriptor order across the model. */
    obj.order.forEach(function (ord) {
      var sub = parts[ord[0]].desc.submeshes[ord[1]];
      if (sub.source === 0) sub.pushBuffer = pbCursor < decodedPush.length ? decodedPush[pbCursor++] : [];
    });
    objects.push(obj);
  });
  var model = { objects: objects, textures: textures, xpr: xpr, hierarchy: hierarchy,
    parents: hierarchy.parents, children: hierarchy.children, pngCache: {} };
  objects.forEach(function (obj) {
    obj.skinned = !!(obj.layout && obj.layout.weightCount > 0);
  });
  /* Bind-pose world translations. A skinned piece contributes no
     translation of its own: its vertices already live in its parent
     bone's space (the verified exporter's local_translation rule). */
  model.bindWorld = objects.map(function (obj) {
    var x = 0, y = 0, z = 0, node = obj.index, seen = {};
    while (node !== undefined && node !== null && !seen[node]) {
      seen[node] = true;
      var o = objects[node];
      if (!o.skinned) { var t = o.info.translation; x += t[0]; y += t[1]; z += t[2]; }
      node = model.parents[node];
    }
    return [x, y, z];
  });
  model.skinJoints = objects.map(function (obj) {
    if (!obj.skinned) return null;
    var parent = model.parents[obj.index];
    if (parent === undefined) return null;
    var grand = model.parents[parent];
    return [grand === undefined ? parent : grand, parent];
  });
  return model;
}
/* Merged vertices of one object (multi-part fills follow the
   verified exporter: UV (0,0), white color, smoothed normals). */
function ngbObjectVertices(model, obj) {
  if (obj.verticesCache) return obj.verticesCache;
  var datas = obj.parts.map(function (part) {
    if (!part.layout) return null;
    return ngbDecodeVertices(model.xpr, part.vb, part.layout, part.desc.vertexCount);
  });
  var out;
  if (datas.length === 1) {
    out = datas[0];
  } else {
    var positions = [], normals = null, uvs = null, colors = null;
    datas.forEach(function (data) { if (data) data.positions.forEach(function (p) { positions.push(p); }); });
    if (datas.some(function (data) { return data && data.normals; })) {
      normals = [];
      datas.forEach(function (data, p) {
        if (data && data.normals) data.normals.forEach(function (n) { normals.push(n); });
        else ngbSmoothedNormals(model, obj, p, data ? data.positions : []).forEach(function (n) { normals.push(n); });
      });
    }
    if (datas.some(function (data) { return data && data.uvs; })) {
      uvs = [];
      datas.forEach(function (data) {
        if (data && data.uvs) data.uvs.forEach(function (uv) { uvs.push(uv); });
        else if (data) data.positions.forEach(function () { uvs.push([0, 0]); });
      });
    }
    if (datas.some(function (data) { return data && data.colors; })) {
      colors = [];
      datas.forEach(function (data) {
        if (data && data.colors) data.colors.forEach(function (c) { colors.push(c); });
        else if (data) data.positions.forEach(function () { colors.push(0xffffffff); });
      });
    }
    out = { positions: positions, normals: normals, uvs: uvs, weights: null, colors: colors };
  }
  obj.verticesCache = out;
  return out;
}
/* Strip indices of one submesh, in the object's merged vertex space. */
function ngbSubmeshIndices(model, obj, ordinal) {
  var ord = obj.order[ordinal], part = obj.parts[ord[0]], sub = part.desc.submeshes[ord[1]];
  var raw;
  if (sub.source === 0) {
    raw = (sub.pushBuffer || []).slice(sub.start / 2, sub.start / 2 + sub.size / 2);
  } else {
    var bytes = model.xpr.bytes(part.ib.dataOff + sub.start, sub.size), bd = DV(bytes);
    raw = [];
    for (var i = 0; i < sub.size / 2; i++) raw.push(bd.getUint16(i * 2, true));
  }
  if (part.base) raw = raw.map(function (ix) { return ix + part.base; });
  return raw;
}
/* A submesh can be drawn when its object's FVF is supported and its
   index range is complete and in range (the exporter's `exportable`). */
function ngbExportable(model, obj, ordinal) {
  if (!obj.layout) return false;
  var ord = obj.order[ordinal], part = obj.parts[ord[0]], sub = part.desc.submeshes[ord[1]];
  var indices = ngbSubmeshIndices(model, obj, ordinal);
  if (indices.length !== sub.size / 2) return false;
  var limit = part.base + part.desc.vertexCount;
  for (var i = 0; i < indices.length; i++) if (indices[i] >= limit) return false;
  return true;
}
function ngbSmoothedNormals(model, obj, partIndex, positions) {
  var sums = positions.map(function () { return [0, 0, 0]; });
  obj.order.forEach(function (ord, ordinal) {
    if (ord[0] !== partIndex || !ngbExportable(model, obj, ordinal)) return;
    var part = obj.parts[ord[0]];
    var tris = ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal).map(function (ix) { return ix - part.base; }));
    for (var i = 0; i < tris.length; i += 3) {
      var a = positions[tris[i]], b = positions[tris[i + 1]], c = positions[tris[i + 2]];
      if (!a || !b || !c) continue;
      var u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      var n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      [tris[i], tris[i + 1], tris[i + 2]].forEach(function (ix) {
        sums[ix][0] += n[0]; sums[ix][1] += n[1]; sums[ix][2] += n[2];
      });
    }
  });
  return sums.map(function (n) {
    var l = Math.hypot(n[0], n[1], n[2]);
    return l < 1e-12 ? [0, 1, 0] : [n[0] / l, n[1] / l, n[2] / l];
  });
}

/* ---------- small 3x3 / vector helpers (row-major, as in ngb_tools.rig) ---------- */
function nAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function nSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function nScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function nDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function nCross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function nLen(a) { return Math.sqrt(nDot(a, a)); }
function nUnit(a, fallback) {
  var n = nLen(a);
  return n < 1e-6 ? fallback.slice() : nScale(a, 1 / n);
}
var N_IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1];
function nMul(a, b) {
  var out = new Array(9);
  for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++)
    out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return out;
}
function nVec(m, v) {
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
          m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
          m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}
function nTranspose(m) { return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]; }
function nRotX(t) { var c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, c, -s, 0, s, c]; }
function nRotY(t) { var c = Math.cos(t), s = Math.sin(t); return [c, 0, s, 0, 1, 0, -s, 0, c]; }
function nRotZ(t) { var c = Math.cos(t), s = Math.sin(t); return [c, -s, 0, s, c, 0, 0, 0, 1]; }
function nEuler(x, y, z) { return nMul(nRotZ(z), nMul(nRotY(y), nRotX(x))); }
function nFrame(direction, normal) {
  var d = nUnit(direction, [1, 0, 0]);
  var n = nSub(normal, nScale(d, nDot(normal, d)));
  var fallback = Math.abs(d[2]) < 0.9 ? nCross(d, [0, 0, 1]) : nCross(d, [1, 0, 0]);
  n = nUnit(n, nUnit(fallback, [0, 1, 0]));
  var w = nCross(d, n);
  return [d[0], n[0], w[0], d[1], n[1], w[1], d[2], n[2], w[2]];
}

/* ---------- rig deduced from HIERARC ---------- */
/* Trunk: from the HIERARC root, follow the centred (|x| small),
   upward detail child — however many segments the model has. The
   chest is the first trunk node under the root that carries an arm
   chain on each side; the head is the trunk's top. Limbs are the
   detail chains under the chest (arms) and the root (legs); a chain
   can carry a passive bone before the IK triple (a clavicle) or
   after it (a toe), so the triple is the consecutive three whose two
   segment lengths are the most balanced. */
var NGB_CENTER_TOL = 0.02;
function ngbBuildRig(model) {
  var objects = model.objects, parents = model.parents, children = model.children;
  function detailChildren(k) {
    return (children[k] || []).filter(function (c) { return objects[c].info.group === 1; });
  }
  function chainFrom(upper) {
    var chain = [upper], cur = upper;
    while (true) {
      var kids = detailChildren(cur);
      if (!kids.length) break;
      var cont = kids.filter(function (c) { return detailChildren(c).length > 0; });
      var pool = cont.length ? cont : kids;
      var next = pool.reduce(function (best, c) {
        return nLen(objects[c].info.translation) > nLen(objects[best].info.translation) ? c : best;
      }, pool[0]);
      chain.push(next);
      if (!detailChildren(next).length) break;
      cur = next;
    }
    return chain;
  }
  function limbFrom(chainHead, parent, kind) {
    var chain = chainFrom(chainHead);
    if (chain.length < 3) return null;
    var best = null;
    for (var i = 0; i + 2 < chain.length; i++) {
      var l1 = nLen(objects[chain[i + 1]].info.translation), l2 = nLen(objects[chain[i + 2]].info.translation);
      if (!l1 || !l2) continue;
      var score = Math.min(l1, l2) / Math.max(l1, l2);
      if (!best || score > best.score) best = { i: i, score: score };
    }
    if (!best) return null;
    var upper = chain[best.i];
    var side = model.bindWorld[upper][0] > 0 ? 1 : (model.bindWorld[upper][0] < 0 ? -1 : 0);
    if (!side) return null;
    return { upper: upper, lower: chain[best.i + 1], end: chain[best.i + 2], side: side,
      parent: parent, bend: kind === "arm" ? [0, 0, -1] : [0, 0, 1] };
  }
  function limbsUnder(parent, candidates, kind) {
    var bySide = {};
    candidates.forEach(function (head) {
      var t = objects[head].info.translation;
      if (Math.abs(t[0]) < NGB_CENTER_TOL) return;
      var limb = limbFrom(head, parent, kind);
      if (!limb) return;
      if (bySide[limb.side]) err("リグの推定に失敗しました (" + kind + ")");
      bySide[limb.side] = limb;
    });
    if (!bySide[-1] || !bySide[1]) return null;
    return [bySide[-1], bySide[1]];
  }
  var root = model.hierarchy.root;
  var trunk = [root], cur = root;
  while (true) {
    var up = detailChildren(cur).filter(function (c) {
      var t = objects[c].info.translation;
      return Math.abs(t[0]) < NGB_CENTER_TOL && t[1] > 0;
    });
    if (!up.length) break;
    var next = up.reduce(function (best, c) {
      return objects[c].info.translation[1] > objects[best].info.translation[1] ? c : best;
    }, up[0]);
    trunk.push(next);
    cur = next;
  }
  var chest = null, arms = null;
  for (var ti = 1; ti < trunk.length; ti++) {
    var found = limbsUnder(trunk[ti], detailChildren(trunk[ti]), "arm");
    if (found) { chest = trunk[ti]; arms = found; break; }
  }
  var head = trunk[trunk.length - 1];
  var legCandidates = detailChildren(root).filter(function (c) { return c !== trunk[1]; });
  var legs = root !== undefined && root !== null ? limbsUnder(root, legCandidates, "leg") : null;
  var fkBones = objects.filter(function (o) { return o.info.group === 1; }).map(function (o) { return o.index; });
  var rig = { root: root, trunk: trunk, chest: chest, head: head,
    limbs: arms && legs ? arms.concat(legs) : null, fkBones: fkBones };
  /* Node depths, for the ordered world composition in ngbPoseWorlds. */
  rig.depth = objects.map(function (o) {
    var depth = 0, node = o.index, seen = {};
    while (parents[node] !== undefined && !seen[node]) { seen[node] = true; depth++; node = parents[node]; }
    return depth;
  });
  return rig;
}
var NGB_UNIT = 1e-4;
function ngbSolveLimb(model, rig, limb, values, start, worlds) {
  /* Anchor the limb at the upper bone's own parent node, not at the
     limb's nominal parent (chest for arms, root for legs). On the
     cutscene skeletons (r_ryu / r_mur) a passive clavicle sits
     between the chest and the upper arm, and anchoring at the chest
     dropped the clavicle's offset — measured 0.2126 m on r_mur —
     so every arm pose solved from a shoulder sunk into the chest
     and the arm read as unnaturally twisted, in every motion. On
     the gameplay skeletons (Ryu / Murai) the upper bone's parent
     IS limb.parent, so the anchor, and with it the whole solve, is
     byte-identical there. The own parent's world is always already
     composed when the solver runs: it is shallower than the upper
     bone in the depth order ngbPoseWorlds walks. The pole and the
     direction fallback read the same parent frame, exactly as the
     verified rig does (there the limb parent is the own parent). */
  /* The bend plane and the lower bone's frame (pole corrected
     2026-12-07, second pass; pole convention replaced 2026-12-07,
     fourth pass; arm bend sign reversed 2026-12-07, fifth pass).
     The end bone's world rotation is the bank's
     absolute hand / foot Euler, read as-is — that reading was
     re-verified exhaustively in the second pass: every alternative
     (basis remapping, Euler order, trunk-frame pre/post multiply,
     FK-style local readings, angle scale/sign, Rodrigues) loses
     against it on both banks, and in near-ground frames the palms
     land world-down under it. The hands are rigid pieces, so their
     orientation is exactly that Euler; nothing in the frame
     construction overwrites it.
     The POLE is parent · RotY(ch6) · bend: the swivel channel
     is ch6, and it rotates the limb's bend direction, not the
     side axis — where bend is the rig's bend direction with its
     sign REVERSED ON THE ARMS ONLY (fifth pass, 2026-12-07; the
     formula is the fourth pass's, the arm bend sign is new).
     The fourth pass chose ch6 over ch7 and the bend base over
     the side base by the banks' recorded bind pose (motion 0
     of murai.mtn / e_mur.mtn — root at the origin, targets at
     the bind wrist / ankle positions, effector Eulers exactly
     0 mod 2π; its limb blocks carry ch6 = −π/2 on both arms
     and 0 on both legs, ch7 = ±2.4697 rad on the arms and
     ±π/2 on the legs) and by parent-relative frame-twist
     medians, and reported Murai improved / Ryu worsened. The
     user's device check found the opposite — Murai worse, Ryu
     better — so this pass re-derived the correspondence from
     measures that touch the skin, after re-verifying the
     basics: the −x arm is limb 0, its elbow skin piece is
     Murai obj40 (the piece the renders show is the piece the
     measures read), and the hand's bind-local finger direction
     is (−1, 0.06, 0) on both characters. The wrist fold — the
     angle between the forearm direction and the finger
     direction through the authored hand frame — is bounded by
     the game's own authored data: the FK banks (Rachel /
     Ayane) read fold medians of 15–27°, p95 41–46°, max 83°,
     and 4–5° at bind. Under the fourth pass, Murai 001's −x
     (nunchaku) arm sat at a 148° fold median across all 70
     frames — the hand folded back over the forearm, the
     "wrist about to tear off" of the user's follow-up report —
     while its shoulder-side frame twist read a healthy 31°:
     the fourth pass optimised the shoulder end of the arm
     while the defect sat at the wrist end, which is why its
     numbers and the device disagreed. The bind record cannot
     arbitrate the bend sign: the recorded arms are perfectly
     straight with the pole (anti)parallel to the bone axis, so
     the swivel there is decided by rounding residue and both
     signs reproduce the record identically (twist 0.01°, max
     vertex displacement 0.0865 m on both Murai outfits —
     unchanged by this pass; the legs are untouched).
     Reversing the arm bend sign in all three of its uses
     (pole, bend-direction fallback, bind normal) moves Murai
     001's folds to 51° (−x) and 21° (+x, from 56°), and
     same-frame renders (frame 30: elbow and wrist close-ups
     and full body) show the elbow out of the neck and the
     hand gripping the nunchaku bar instead of flopped over
     the forearm guard; across Murai's catalog the motions
     whose fold median exceeds 70° drop 26 → 6 of 47 on the
     −x arm and rise 2 → 18 on the +x arm. The forearm-vs-hand
     seam twist on the −x arm still reads a 167° median on
     paper; in the checked frame the grip renders naturally,
     so that number stands as an open discrepancy, not as
     evidence either way. The Ryu cost, stated as the user
     instructed: 006's −x arm fold median 53° → 80° (the
     frame-19 render shows a heavier elbow kink), 007's
     41° → 46°, and across Ryu's 253-motion catalog the >70°
     fold counts rise 37 → 107 (−x) and 11 → 175 (+x) —
     noting that the fold measure and Ryu's appearance
     already disagreed under the fourth pass, so how much of
     that rise is visible is unconfirmed. Why Murai's and
     Ryu's arms want opposite bend signs (their zero-seam
     swivel angles cluster ~180° apart) is NOT identified;
     the game's own convention, ch7 included, remains
     undeciphered. Device appearance of this pass is not yet
     confirmed.
     Sixth pass (2026-12-07, user's device check of the fifth):
     the right arm read fixed on device, the left arm unnatural.
     Correspondence, re-derived from the bind geometry (the
     character faces +z, so anatomical right is −x): limb 0 is
     the −x arm = anatomical RIGHT = the nunchaku arm (Murai
     upper 14 / lower 10 / hand 11, elbow piece obj40); limb 1
     is the +x arm = anatomical LEFT, non-nunchaku (upper 8 /
     lower 4 / hand 5, elbow piece obj34). The fifth pass
     negated the bend on BOTH arms; measured per arm on Murai
     001 (all 70 frames) and both full catalogs, the two arms
     want OPPOSITE signs — the assumption that one convention
     fits both arms does not hold in the data. On the +x arm
     the negation put the elbow on the front side (bendDir
     against the authored back direction, median −0.68 on 001,
     where the un-negated reading reads +0.68), concentrated
     the cross-section twist at the shoulder blend (+94.9 deg
     in the first 1 cm bin at frame 30; per-frame max gradient
     median 113.8 deg/cm) and raised the catalog wrist-fold
     medians (Murai +x: median-of-medians 40 → 67 deg, motions
     over 70 deg 2 → 19 of 47; Ryu +x likewise 37 → 83 deg,
     10 → 179 of 257). The negation is therefore kept ONLY on
     the −x arm (limb.side < 0), whose solve is byte-identical
     to the fifth pass (Murai 001 frame 30 limb-0 part hashes
     unchanged), and the +x arm returns to the un-negated bend:
     Murai 001 +x elbow back on the authored side, shoulder-bin
     twist +94.9 → −10.8 deg, per-frame max gradient median
     113.8 → 24.6 deg/cm, catalog folds back to 40 deg / 2 of
     47; Ryu 006 +x fold 75 → 28 deg, 007 +x 89 → 37 deg, his
     −x arm unchanged from the fifth pass (006 fold 80 deg,
     007 fold 46 deg — the fifth pass's stated cost stands).
     One number moves the other way and is recorded, not
     hidden: Murai 001's +x wrist fold alone rises 21 → 56 deg
     under the restored sign, while its elbow side, shoulder
     twist and the whole catalog improve — the same
     metric/appearance split the fourth/fifth passes hit, now
     resolved per arm by the elbow-side and vertex measures
     plus same-frame renders (001 frame 30, identical camera:
     under the fifth pass the +x forearm guard's mesh pattern
     reads twisted at the waist and the elbow juts forward;
     restored, the guard is a coherent cylinder with the elbow
     back). Bind identity is unchanged on both Murai outfits
     (max vertex displacement 0.0865 m under every sign
     assignment, as before — the record cannot arbitrate the
     per-arm sign either). Why the two arms want opposite
     signs remains NOT identified; ch7's semantics and the
     game's own convention remain undeciphered. Device
     appearance of this pass is not yet confirmed.
     Seventh pass (2026-12-07, user's device check of the
     sixth: Murai's left (+x) arm sinks into the torso).
     Vertex-level penetration measurement (ray parity on
     two axes against the posed trunk soup — chest, pelvis
     and their blend pieces — over every frame of Murai
     001): under the sixth pass the +x arm's elbow piece
     sits inside the trunk on 5,174 of 5,244 vertex-frames
     (99%), the forearm guard on 55,107 (37%), the upper
     arm on 13,160 (66%), worst depth 0.136 m (upper arm,
     frames 42–47); the elbow JOINT is inside the trunk
     solid on all 69 frames, at chest-frame (0.077, 0.080,
     0.020) — the torso's core. The −x arm is the control:
     no forearm / hand / elbow-piece penetration at all,
     only boundary grazes on the upper arm and shoulder
     piece. Decomposition: the wrist target is authored
     and sits in FRONT of the body (chest-frame (−0.080,
     0.070, +0.230); the hand itself never penetrates), so
     the burial is not authored proximity; the wrist fold
     (median 56 deg) and the frame twists are orientation
     measures and move no segment. The cause is the pole:
     against this cross-body target the pole (parent ·
     RotY(ch6) · bend, bend (0,0,−1)) is near-antiparallel
     to the shoulder→wrist direction (dot ≈ −0.83), so
     bendDir is the pole's small perpendicular residue,
     which points down and back along the trunk — the
     elbow lands at the body's core and both segments cut
     through the trunk to reach the (correct) wrist. FIX,
     +x arm only: the bend reference gains the side-lateral
     component, bend = unit([side, 0, bend[2]]) — 45 deg
     between outward and back — in all three of its uses,
     the same scoping the sixth pass gave the −x negation.
     The −x arm and the legs take the identical code path
     as before (the new branch conditions on side > 0).
     Measured after the change (same harnesses): Murai 001
     segment samples inside the trunk 712/1242 → 0/1242,
     elbow inside 69/69 → 0/69 frames; at vertex level the
     inside totals fall 73,447 → 5,905 vertex-frames —
     forearm guard 55,107 → 1,024 (worst depth 0.126 m →
     0.011 m), elbow piece 5,174 → 91 (0.128 m → 0.005 m),
     hand 0 throughout, and the right arm's totals are
     identical (1,467). What remains is the upper arm:
     13,160 → 4,762 vertex-frames, worst depth 0.080 m —
     its inner mass overlapping the chest wall at the
     shoulder junction in this crossed-arm stance, on the
     torso-facing side; every measured placement family
     leaves it within ±10% (bendlat k = 2 / 3 included),
     the segment centreline is never inside, and the
     same-frame renders show a complete arm outside the
     torso silhouette. It is recorded as a residual, not
     claimed cleared. Wrist fold median
     55.9 → 27.7 deg, parent-relative upper-frame twist
     134 → 49 deg, wrist-seam twist −136 → −26 deg; over
     Murai's full 47-motion catalog (stride 2) segment
     samples inside 3,338/23,742 → 309/23,742 and the
     elbow is inside on 254/1,319 sampled frames before
     and 0 after, fold median-of-medians 39.5 → 37.6 deg
     (stated per-motion fold regressions, none of which
     had or gained penetration: id 800 25.8 → 55.5, id 723
     50.5 → 61.4, the unmatched-weapon group 204–209 up
     15–20 deg each); r_mur follows the same rule (001
     segment-inside 202 → 0, elbow 35/35 → 0/35). Ryu
     006/007: no penetration before or after (2/342
     samples, unchanged) and his right arm is numerically
     unchanged, but his left arm's folds rise 27 → 40 and
     35 → 44 deg — a stated cost. Rejected in the same
     pass: a constant +120 deg swivel offset on the +x
     arm (best numbers on 001 itself, but catalog fold
     medians explode to 70–105 deg on most motions), the
     bend negation for +x (the fifth pass's reading,
     already rejected on device), the inward-lateral bend
     unit([−side, 0, bend[2]]) (001 elbow still inside on
     39/69 frames, fold 60 deg), and the ch7 bend-base
     pole (001 shoulder samples still inside, fold 35
     deg). One tension is recorded, not hidden: the bind
     record no longer passes its identity test on the +x
     arm (max vertex displacement 0.2754 m, the 180 deg
     roll signature — with the lateral bend the record's
     pole is well-defined and sets the frame normal
     opposite to the bind reference, where the shipped
     pole was degenerate and residue-decided). The record
     is the excluded stub (motion 0 is in neither Murai
     catalog) and the bind-pose display never passes
     through this solver; on every catalog motion the
     lateral reading wins by penetration, fold and twist,
     so — as with the second pass's record tension — the
     catalog wins over the record. Why the arms want
     different bend references remains NOT identified;
     ch7's semantics and the game's own convention remain
     undeciphered. Device appearance of this pass is not
     yet confirmed. */
  /* The lower bone's frame (corrected 2026-12-07, third pass).
     The lower frame shares the bend plane with the upper frame —
     the hinge transport: the lower frame is the upper frame
     carried through the elbow / knee hinge rotation, so the
     joint itself carries no axial twist and the hand's authored
     axial rotation appears at the wrist, between the two rigid
     pieces. An earlier construction transported the bind normal
     by the end bone's world rotation, which moved that axial
     rotation INTO the elbow: the only skin piece at the joint
     (Murai obj40, 76 verts blending the upper and lower frames)
     then had to absorb up to 173° of twist across its span —
     the candy-wrapper pinch in the user's elbow screenshot.
     Arbitration is the game's own authored data: in the FK
     banks (Rachel / Ayane, every catalog motion, swing-twist
     decomposition of the authored world frames) the elbow /
     knee twist is median 0°, p95 0°, on all four limbs of both
     characters — the game's frames never twist at the hinge —
     while the wrist / ankle twist carries medians of 4–52°.
     The hinge construction reproduces that distribution
     exactly (hinge twist median 0°, p95 0° on the IK pair;
     wrist medians 31–49°); the transported construction's
     hinge twist medians were 13–88° with p95 up to 174°, a
     distribution that occurs nowhere in the authored data.
     The ring measurement agrees: at bind every cross-section
     reads 0° (the bind matrices are not the source), the
     upper-arm and forearm cylinders follow their own frames,
     and the whole rotation jump sat inside the elbow piece's
     weight span. What the transport bought — a small wrist
     seam (forearm frame vs hand frame) — was measuring the
     wrong target: it improves exactly by moving the twist
     into the skin. Elbow positions, wrist positions and the
     end frames are untouched by this change (only the lower
     frame's axial rotation differs), so the pole pass's
     wrist-bend numbers stand as they were. */
  var anchorNode = model.parents[limb.upper];
  var parentW = (anchorNode !== undefined && anchorNode !== null && worlds[anchorNode]) || worlds[limb.parent];
  var bind = model.objects.map(function (o) { return o.info.translation; });
  var shoulder = nAdd(parentW.t, nVec(parentW.r, bind[limb.upper]));
  var target = [values[start] * NGB_UNIT, values[start + 1] * NGB_UNIT, values[start + 2] * NGB_UNIT];
  var l1 = nLen(bind[limb.lower]), l2 = nLen(bind[limb.end]);
  var b1 = nUnit(bind[limb.lower], [1, 0, 0]), b2 = nUnit(bind[limb.end], b1);
  var toTarget = nSub(target, shoulder);
  var direction = nUnit(toTarget, nVec(parentW.r, b1));
  var reach = Math.min(Math.max(nLen(toTarget), Math.abs(l1 - l2) + 1e-6), l1 + l2 - 1e-6);
  /* Fifth pass, narrowed by the sixth, extended by the
     seventh: on the arms the bend reference is adjusted in
     all three of its uses below (see the pole comment
     above) — negated on the −x arm only (sixth pass: the
     +x arm took the un-negated bend; the two arms want
     opposite signs), and on the +x arm given the
     side-lateral component unit([side, 0, bend[2]])
     (seventh pass: the un-negated +x bend placed Murai's
     left elbow inside the torso on every frame of 001).
     The legs keep the rig's direction. Eighth pass
     (2026-12-07): those arm adjustments are MURAI's — they
     are keyed to his fighter tag (set in NgbSession._init).
     Ryu takes the plain rig bend on both arms: measured on
     his 006 / 007 (all frames), the Murai −x negation put
     his right elbow on the FRONT side of the shoulder->wrist
     axis (bendDir against the authored back direction,
     median −0.40 / −0.68 — the reverse bend of the user's
     report) with wrist folds of 80 / 46 deg, where the
     plain bend puts the elbow on the authored back side
     (+0.41 / +0.69) with folds of 53 / 41 deg; across his
     257-motion catalog the plain reading's fold
     median-of-medians is 40 deg against the negated 62,
     with motions over 70 deg falling 105 -> 35 on the −x
     arm and the +x arm and legs no worse anywhere. Murai's
     own solve under his tag is byte-identical to the
     seventh pass (his 001 limb-0 hashes are unchanged);
     the split is stated here, not hidden: the two
     characters' −x arms take opposite bend signs, and why
     remains unidentified, as before.
     The same pass re-examined the seventh pass's recorded
     Murai left (+x) upper-arm penetration residual (001:
     4,762 inside vertex-frames, worst depth 0.080 m,
     frames 39–48) and adopts NO further adjustment, on
     this evidence: (1) the residual is not joint
     placement — the elbow joint is inside the trunk on
     0/69 frames and the arm's segment centreline on
     0/1242 samples; the inside vertices sit mid-bone
     (median 0.63 of the way from shoulder to elbow) at
     the arm's full wall-side radius, i.e. the authored
     crossed-arm target path runs the upper arm along the
     chest wall with less clearance than the arm's own
     radius. (2) The phenomenon exists in the game's
     authored data itself: the FK control characters
     (Ayane, whose poses are the game's own FK, no solver
     involved) penetrate the same trunk soup in authored
     poses — right upper arm 311 inside vertex-frames
     over 100 sampled frames of motion 4 (worst 29.6 mm)
     and 247 over 83 frames of motion 1 (worst 9.2 mm),
     left upper arm 23 (worst 3.2 mm). Murai's residual
     is deeper than those samples — recorded here as a
     difference in degree from the sustained crossed-arm
     stance, which the sampled FK motions have no
     equivalent of, not as proof of identity. (3) Every
     solver-side candidate measured against it fails:
     elbow swivel ±20..120 deg never clears the band
     (best +40 deg: 585 vf / 69 mm against the shipped
     695 / 79.8 mm in frames 39–48), and a constant
     upper-frame roll only halves the count at −60 deg
     (309 vf) while leaving ~66 mm of depth and rolling
     the device-confirmed skin the other way. The
     residual therefore stands as authored-stance
     proximity; Rachel's half of the FK control could
     not be completed (the measurement harness runs out
     of memory on her trunk soup) and is recorded as
     unmeasured, not as agreement. */
  var bend = limb.bend;
  if (limb.bend[2] < 0 && rig.fighter !== "ryu") {
    if (limb.side < 0) bend = nScale(limb.bend, -1);
    else if (limb.side > 0) bend = nUnit([limb.side, 0, limb.bend[2]], limb.bend);
  }
  var pole = nVec(parentW.r, nVec(nRotY(values[start + 6] * NGB_UNIT), bend));
  var bendDir = nUnit(nSub(pole, nScale(direction, nDot(pole, direction))), nVec(parentW.r, bend));
  var cosA = Math.min(1, Math.max(-1, (l1 * l1 + reach * reach - l2 * l2) / (2 * l1 * reach)));
  var sinA = Math.sqrt(1 - cosA * cosA);
  var elbow = nAdd(shoulder, nAdd(nScale(direction, l1 * cosA), nScale(bendDir, l1 * sinA)));
  var wrist = nAdd(shoulder, nScale(direction, reach));
  var normal = nCross(nUnit(nSub(elbow, shoulder), direction), bendDir);
  var bindNormal = nCross(b1, bend);
  /* Frame-normal branch correction (eighth pass, 2026-12-07;
     Murai only, keyed to the same fighter tag as the bend
     split above). The bend plane itself — shoulder, elbow,
     wrist, and with them every joint position and the wrist
     fold — is untouched by this step: the plane's normal has
     two branches, and the frames built on them differ by a
     180 deg roll about each bone axis. The shipped branch
     choice (the raw cross product) lands on the far branch
     whenever the pole-driven normal points against the
     parent frame's transported bind normal, and the arm's
     skin then carries that ~180 deg roll at the shoulder —
     the user's device report on the current build: Murai
     reads natural overall, but the right shoulder reads
     twisted in places, motion 800 named. Measured on 800
     (all 100 frames, −x arm): parent-relative upper-frame
     twist 175 deg and wrist seam 147 deg on the shipped
     branch, 5 deg and 33 deg on the near branch, fold 17
     deg on both. The correction keeps the branch whose
     normal agrees with the transported bind normal — the
     least-roll branch, the same principle the hinge
     construction applies between the upper and lower
     frames. Murai catalog (47 motions, all limbs):
     −x arm twist median-of-medians 120 -> 30 deg, seam
     130 -> 73; worst-frame twist anywhere 180 -> 90 deg.
     Motion 001 — the device-confirmed pose set — takes
     the correction on NO frame of any limb, so its bake
     is byte-identical to the seventh pass. The bind
     record (murai.mtn motion 0) is restored by it: max
     vertex displacement 0.2754 m (the seventh pass's
     lateral bend had broken the record's +x identity, as
     its own entry recorded) -> 0.0865 m, the record's own
     reach-shortage residual, on both outfits. Recorded
     cost: the branch is a per-frame choice, and on
     dynamic motions it toggles (Murai catalog: 109
     toggles on the −x arm over 2,650 frames, 38 on the
     +x arm, 4 per leg) — at a toggle both branches sit
     ~90 deg off, so the snap is between two equally
     rolled states, never between a good and a bad one.
     Ryu does not take the correction: his item is the
     bend sign above, and no shoulder report stands
     against him. Device appearance is not yet confirmed. */
  if (rig.fighter === "murai") {
    var transportedNormal = nVec(parentW.r, bindNormal);
    if (nDot(normal, transportedNormal) < 0) normal = nScale(normal, -1);
  }
  var upperR = nMul(nFrame(nSub(elbow, shoulder), normal), nTranspose(nFrame(b1, bindNormal)));
  var endR = nEuler(values[start + 3] * NGB_UNIT, values[start + 4] * NGB_UNIT, values[start + 5] * NGB_UNIT);
  var lowerR = nMul(nFrame(nSub(wrist, elbow), normal), nTranspose(nFrame(b2, bindNormal)));
  worlds[limb.upper] = { r: upperR, t: shoulder };
  worlds[limb.lower] = { r: lowerR, t: elbow };
  worlds[limb.end] = { r: endR, t: wrist };
}
/* In-place playback (user's instruction, 2026-12-06; the DOA3
   treatment carried over to NGB, applied to every character and
   every motion): the root's horizontal travel is removed from each
   frame, so a traveling motion plays on the spot. The pose is copied
   and its root channel's X/Z are zeroed; in IK mode the limb targets
   live in the same world frame as the root channel (ngbSolveLimb
   reads them as absolute positions), so the same X/Z come off each
   target as well. The solved pose is then the traveling pose
   translated by exactly the root's horizontal displacement —
   heights, rotations and the pelvis-relative shape are unchanged.
   FK mode has no world-frame targets, so zeroing the root channel
   suffices. The caller's sampled values are never mutated. */
function ngbInPlaceValues(values, rig, mode) {
  var out = values.slice();
  var rootX = out[0], rootZ = out[2];
  out[0] = 0;
  out[2] = 0;
  if (mode === "ik" && rig.limbs) {
    rig.limbs.forEach(function (limb, i) {
      var start = 12 + 8 * i;
      out[start] -= rootX;
      out[start + 2] -= rootZ;
    });
  }
  return out;
}
/* Local rotation of a node no motion channel drives: its OBJINFO
   bind rotation. The pose composition used to substitute identity
   here, which dropped every bind rotation in the data — harmless
   for the detail/skin set (a full census of the four characters'
   KMDs shows every group-1/4 object carries a zero rotation), but
   the eyeball objects carry theirs here (Ayane's eyeballs tilt by
   ~2 degrees so the iris painted in the face texture's corner faces
   forward). Every rotated object in the data is a leaf, so applying
   the bind rotation changes no other node's world. */
function ngbBindRotation(model, k) {
  var r = model.objects[k].info.rotation;
  return (r[0] || r[1] || r[2]) ? nEuler(r[0], r[1], r[2]) : N_IDENT;
}
/* World transform of every node for one pose. `values` are the raw
   track values of one frame. In FK mode every detail bone takes the
   Euler triple the bank assigns it (in object order); in IK mode the
   trunk takes the hip/chest/head triples and the limbs are solved.
   The root's world translation is the bank's root position, with
   its horizontal travel removed (see ngbInPlaceValues). */
function ngbPoseWorlds(model, rig, values, mode) {
  values = ngbInPlaceValues(values, rig, mode);
  var locals = {};
  if (mode === "fk") {
    rig.fkBones.forEach(function (bone, i) {
      locals[bone] = nEuler(values[3 + 3 * i] * NGB_UNIT, values[4 + 3 * i] * NGB_UNIT, values[5 + 3 * i] * NGB_UNIT);
    });
  } else {
    if (rig.root !== null && rig.root !== undefined) locals[rig.root] = nEuler(values[3] * NGB_UNIT, values[4] * NGB_UNIT, values[5] * NGB_UNIT);
    if (rig.chest !== null) locals[rig.chest] = nEuler(values[6] * NGB_UNIT, values[7] * NGB_UNIT, values[8] * NGB_UNIT);
    if (rig.head !== null && rig.head !== undefined) locals[rig.head] = nEuler(values[9] * NGB_UNIT, values[10] * NGB_UNIT, values[11] * NGB_UNIT);
  }
  var rootPos = [values[0] * NGB_UNIT, values[1] * NGB_UNIT, values[2] * NGB_UNIT];
  var worlds = {}, limbByUpper = {};
  if (mode === "ik" && rig.limbs) rig.limbs.forEach(function (limb, i) { limbByUpper[limb.upper] = [limb, 12 + 8 * i]; });
  var order = model.objects.map(function (o) { return o.index; })
    .sort(function (a, b) { return rig.depth[a] - rig.depth[b]; });
  order.forEach(function (k) {
    if (worlds[k]) return;
    if (limbByUpper[k]) {
      var entry = limbByUpper[k];
      ngbSolveLimb(model, rig, entry[0], values, entry[1], worlds);
      return;
    }
    var parent = model.parents[k];
    if (parent === undefined || parent === null) {
      worlds[k] = { r: locals[k] || ngbBindRotation(model, k), t: k === rig.root ? rootPos : model.objects[k].info.translation.slice() };
      return;
    }
    var pw = worlds[parent];
    if (!pw) { worlds[k] = { r: locals[k] || ngbBindRotation(model, k), t: model.objects[k].info.translation.slice() }; return; }
    var lr = locals[k] || ngbBindRotation(model, k);
    worlds[k] = { r: nMul(pw.r, lr), t: nAdd(pw.t, nVec(pw.r, model.objects[k].info.translation)) };
  });
  /* Head followers (see ngbDetectHeadFollowers): a follower bone's
     world transform IS the head node's — same origin, same
     rotation — so copy it over and re-compose the follower's
     descendants from the copied world. */
  if (mode === "fk" && rig.headFollowers) {
    var followerSet = {};
    Object.keys(rig.headFollowers).forEach(function (b) { followerSet[b] = true; });
    Object.keys(rig.headFollowers).forEach(function (b) {
      var h = rig.headFollowers[b];
      if (worlds[b] && worlds[h]) worlds[b] = { r: worlds[h].r.slice(), t: worlds[h].t.slice() };
    });
    var desc = [];
    model.objects.forEach(function (o) {
      if (followerSet[o.index]) return;
      var p = model.parents[o.index], hops = 0;
      while (p !== undefined && p !== null && hops++ < 64) {
        if (followerSet[p]) { desc.push(o.index); break; }
        p = model.parents[p];
      }
    });
    desc.sort(function (a, b) { return rig.depth[a] - rig.depth[b]; });
    desc.forEach(function (k) {
      if (limbByUpper[k]) return;
      var pw = worlds[model.parents[k]];
      if (!pw) return;
      var lr = locals[k] || ngbBindRotation(model, k);
      worlds[k] = { r: nMul(pw.r, lr), t: nAdd(pw.t, nVec(pw.r, model.objects[k].info.translation)) };
    });
  }
  return worlds;
}
/* Detect "head follower" bones in an FK-bank model: a bone whose
   bind world origin coincides with the head node's (the end of the
   neck chain below the chest) and whose motion channel equals the
   neck chain's composed local rotation — tracked to within 0.1
   degrees at every sampled frame of at least one motion in which
   the composed rotation actually varies (so a rigid attachment
   with a constant channel can never qualify). Ayane's hood node is
   the measured case (ayane / aya_a node 21, parented to the chest
   at exactly the head node's bind origin, its channel the neck
   ∘ head composition): the FK bank carries rotations only, so a
   plain hierarchy composition leaves the hood behind whenever the
   neck pitches — the head's origin arcs by (R_neck − I)·T_head
   (up to ~0.016 m) while the hood's stays on the chest's arc, and
   in two of her motions the channel itself deviates from the
   composition by a constant ~10° / ~6°, so the crown and the back
   of the head poke through the hood shell (measured: up to 31 of
   the 42 hood-covered head vertices outside the shell, 0.011 m
   proud, in frames of motions where the channel deviates or the
   neck pitches; bind and the still-head motions sit at the bind
   clearance of 6/42 within 0.001 m). The design the data encodes —
   coincident bind origins, a channel equal to the head chain's
   rotation — is a hood rigid with the HEAD; ngbPoseWorlds honours
   it by copying the head node's world transform onto the follower
   (see there). A follower whose subtree contains a limb upper is
   refused: its descendants are IK-solved, not composed. */
function ngbDetectHeadFollowers(model, rig, motionsBySlot, modeOf) {
  if (rig.chest === null || rig.chest === undefined) return null;
  var limbUppers = {};
  (rig.limbs || []).forEach(function (l) { limbUppers[l.upper] = true; });
  function detailChildren(k) {
    return (model.children[k] || []).filter(function (c) { return model.objects[c].info.group === 1; });
  }
  var start = null;
  detailChildren(rig.chest).forEach(function (c) {
    if (start !== null || limbUppers[c] || c === rig.head) return;
    if (detailChildren(c).length) start = c;
  });
  if (start === null) return null;
  var chain = [start], cur = start;
  while (true) {
    var kids = detailChildren(cur);
    if (!kids.length) break;
    var cont = kids.filter(function (c) { return detailChildren(c).length > 0; });
    var pool = cont.length ? cont : kids;
    var next = pool.reduce(function (best, c) {
      return nLen(model.objects[c].info.translation) > nLen(model.objects[best].info.translation) ? c : best;
    }, pool[0]);
    chain.push(next);
    if (!detailChildren(next).length) break;
    cur = next;
  }
  var headNode = chain[chain.length - 1];
  var headOrigin = model.bindWorld[headNode];
  if (!headOrigin) return null;
  var fkIndex = {};
  rig.fkBones.forEach(function (bone, i) { fkIndex[bone] = i; });
  function localOf(values, bone) {
    var i = fkIndex[bone];
    return nEuler(values[3 + 3 * i] * NGB_UNIT, values[4 + 3 * i] * NGB_UNIT, values[5 + 3 * i] * NGB_UNIT);
  }
  function angleBetween(r1, r2) {
    var m = nMul(nTranspose(r1), r2);
    var c = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2));
    return Math.acos(c);
  }
  var slots = Object.keys(motionsBySlot).map(Number).filter(function (slot) { return modeOf(slot) === "fk"; });
  if (!slots.length) return null;
  var followers = null;
  rig.fkBones.forEach(function (b) {
    if (chain.indexOf(b) >= 0 || b === headNode) return;
    var bo = model.bindWorld[b];
    if (!bo) return;
    var dx = bo[0] - headOrigin[0], dy = bo[1] - headOrigin[1], dz = bo[2] - headOrigin[2];
    if (dx * dx + dy * dy + dz * dz > 0.0015 * 0.0015) return;
    /* Refuse a follower whose subtree holds a limb upper. */
    var refused = false;
    model.objects.forEach(function (o) {
      if (refused || !limbUppers[o.index]) return;
      var p = model.parents[o.index], hops = 0;
      while (p !== undefined && p !== null && hops++ < 64) { if (p === b) { refused = true; break; } p = model.parents[p]; }
    });
    if (refused) return;
    var qualifies = false;
    for (var si = 0; si < slots.length && !qualifies; si++) {
      var motion = motionsBySlot[slots[si]];
      var frames = [0, Math.floor(motion.frames / 4), Math.floor(motion.frames / 2),
        Math.floor(motion.frames * 3 / 4), motion.frames];
      var maxDev = 0, base = null, maxVar = 0;
      for (var fi = 0; fi < frames.length; fi++) {
        var values = ngbSampleMotion(motion, frames[fi]);
        var composed = null;
        chain.forEach(function (cb) {
          var lr = localOf(values, cb);
          composed = composed ? nMul(composed, lr) : lr;
        });
        var dev = angleBetween(localOf(values, b), composed);
        if (dev > maxDev) maxDev = dev;
        if (base === null) base = composed;
        else { var va = angleBetween(base, composed); if (va > maxVar) maxVar = va; }
      }
      if (maxDev < 0.00175 && maxVar > 0.035) qualifies = true;
    }
    if (qualifies) {
      followers = followers || {};
      followers[b] = headNode;
    }
  });
  return followers;
}
/* Posed parts in model space: rigid objects take their node's world
   transform; skinned (XYZB1) pieces blend their two joints
   (grandparent with weight w, parent with 1-w), exactly as the
   verified exporter's skin does. */
function ngbPosedParts(model, worlds) {
  var parts = [];
  model.objects.forEach(function (obj) {
    if (obj.info.group !== 1 && obj.info.group !== 4 && !obj.eyeball) return;
    var usable = [];
    obj.order.forEach(function (ord, ordinal) { if (ngbExportable(model, obj, ordinal)) usable.push(ordinal); });
    if (!usable.length) return;
    var data = ngbObjectVertices(model, obj);
    if (!data) return;
    var positions, normals;
    if (obj.skinned && model.skinJoints[obj.index]) {
      var joints = model.skinJoints[obj.index], ja = joints[0], jb = joints[1];
      var wa = worlds[ja], wb = worlds[jb];
      if (!wa || !wb) return;
      var ba = model.bindWorld[ja], bb = model.bindWorld[jb], off = model.bindWorld[obj.index];
      var ta = nSub(wa.t, nVec(wa.r, ba)), tb = nSub(wb.t, nVec(wb.r, bb));
      positions = data.positions.map(function (v, i) {
        var w = Math.min(1, Math.max(0, data.weights[i]));
        var vm = [v[0] + off[0], v[1] + off[1], v[2] + off[2]];
        var pa = nAdd(nVec(wa.r, vm), ta), pb = nAdd(nVec(wb.r, vm), tb);
        return [pa[0] * w + pb[0] * (1 - w), pa[1] * w + pb[1] * (1 - w), pa[2] * w + pb[2] * (1 - w)];
      });
      normals = data.normals ? data.normals.map(function (n, i) {
        var w = Math.min(1, Math.max(0, data.weights[i]));
        var na = nVec(wa.r, n), nb = nVec(wb.r, n);
        return nUnit([na[0] * w + nb[0] * (1 - w), na[1] * w + nb[1] * (1 - w), na[2] * w + nb[2] * (1 - w)], n);
      }) : null;
    } else {
      var wld = worlds[obj.index];
      if (!wld) return;
      positions = data.positions.map(function (v) { return nAdd(nVec(wld.r, v), wld.t); });
      normals = data.normals ? data.normals.map(function (n) { return nVec(wld.r, n); }) : null;
    }
    if (!normals) normals = ngbSmoothedNormalsFromParts(model, obj, positions);
    var submeshes = usable.map(function (ordinal) {
      var ord = obj.order[ordinal], sub = obj.parts[ord[0]].desc.submeshes[ord[1]];
      return { ordinal: ordinal, sub: sub, triangles: ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal)) };
    }).filter(function (s) { return s.triangles.length > 0; });
    if (!submeshes.length) return;
    parts.push({ obj: obj.index, positions: positions, normals: normals,
      uvs: data.uvs, colors: data.colors, submeshes: submeshes });
  });
  ngbHangHoodTail(model, parts, worlds);
  ngbDrapeScarves(model, parts);
  ngbDrapeHairTail(model, parts);
  return parts;
}
/* ---------- Ryu's scarf tail: a cloth sheet the game drapes ----------
   Ryu's scarf tail (the woven black cloth strip hanging from the
   neck cowl down the back to below the waist) is authored as one
   submesh of the chest object: a flat sheet at z ~ -0.10 in bind
   space. The body's back is curved (its surface reaches z ~ -0.13
   at the chest and the buttocks), so the flat sheet cuts through
   the back — measured on ryu.kmd, 20 of its 42 vertices sit inside
   the body at bind (up to 0.033 m deep) and 11-12 in typical motion
   frames, with the buttock surface poking out through the sheet's
   middle. The game drapes this cloth onto the back at runtime;
   NGB carries no cloth record anywhere (inventory-measured: no
   cloth file, no cloth chunk in the KMD, and the .chr slot contents
   are undecoded), so there is no game solver to port. The viewer
   therefore applies a static clearance treatment in the spirit of
   the fighting titles' SkirtContact: the sheet keeps its authored
   placement except that any of its vertices found inside the posed
   body is projected out onto the body surface, so the strip lies
   on the back instead of passing through it. No motion is
   invented: vertices already outside the body never move, and the
   projection is a pure function of the frame being baked.
   Detection is geometric and measured: a submesh qualifies when
   its bind-world vertices form a tall (y span >= 0.35 m), thin
   (z thickness <= 0.05 m), narrow (x span <= 0.35 m) sheet lying
   wholly behind the back plane (max z <= -0.05), its top within
   0.45 m of the model's top, and at least a fifth of its vertices
   inside the body at bind. Over the 12 readable target KMDs this
   flags exactly the scarf submesh of ryu / ryua / ryuc / ryuf /
   ryug (obj 0) and r_ryu (obj 2, 84 verts) and nothing in ryub /
   ryud / ryue / rei / murai / ayane / aya_a. */
/* Closest point on a triangle to p, with barycentric weights —
   scalar form, no per-triangle allocation: this runs over the
   candidate set once per scarf vertex per bake. */
function ngbClosestOnTri(px, py, pz, a, b, c, out) {
  var abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  var acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  var apx = px - a[0], apy = py - a[1], apz = pz - a[2];
  var d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; out[3] = 1; out[4] = 0; out[5] = 0;
    return;
  }
  var bpx = px - b[0], bpy = py - b[1], bpz = pz - b[2];
  var d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out[0] = b[0]; out[1] = b[1]; out[2] = b[2]; out[3] = 0; out[4] = 1; out[5] = 0;
    return;
  }
  var vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    var v1 = d1 / (d1 - d3);
    out[0] = a[0] + abx * v1; out[1] = a[1] + aby * v1; out[2] = a[2] + abz * v1;
    out[3] = 1 - v1; out[4] = v1; out[5] = 0;
    return;
  }
  var cpx = px - c[0], cpy = py - c[1], cpz = pz - c[2];
  var d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; out[3] = 0; out[4] = 0; out[5] = 1;
    return;
  }
  var vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    var w1 = d2 / (d2 - d6);
    out[0] = a[0] + acx * w1; out[1] = a[1] + acy * w1; out[2] = a[2] + acz * w1;
    out[3] = 1 - w1; out[4] = 0; out[5] = w1;
    return;
  }
  var va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    var w2 = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out[0] = b[0] + (c[0] - b[0]) * w2; out[1] = b[1] + (c[1] - b[1]) * w2; out[2] = b[2] + (c[2] - b[2]) * w2;
    out[3] = 0; out[4] = 1 - w2; out[5] = w2;
    return;
  }
  var denom = 1 / (va + vb + vc);
  var v = vb * denom, w = vc * denom;
  out[0] = a[0] + abx * v + acx * w; out[1] = a[1] + aby * v + acy * w; out[2] = a[2] + abz * v + acz * w;
  out[3] = 1 - v - w; out[4] = v; out[5] = w;
}
/* Signed distance from p to the nearest of the given triangles
   (flat arrays: positions, per-vertex normals or null, index
   triples, per-triangle bboxes), signed by the surface normal at
   the nearest point (vertex normals interpolated when given, the
   face normal otherwise). Returns {sd, point, normal} or null.
   When `dir` is given (the sheet's outward normal at p), triangles
   whose face normal faces that way (dot > 0.5) form a preferred
   tier and the nearest of those wins: at the body's back-side
   corner the geometrically nearest triangle can be a side face,
   against which an interior vertex reads as outside, while the
   back surface it actually pierces is a few millimetres farther —
   measured on r_ryu's bind pose, where exactly that case left one
   sheet vertex 0.0088 m inside after an untiered pass. */
function ngbNearestSurface(p, tris, dir) {
  var best = null, bestSide = null;
  var hit = [0, 0, 0, 0, 0, 0];
  for (var i = 0; i < tris.idx.length; i += 3) {
    var bb = tris.bb[i / 3];
    if (p[0] < bb[0] - tris.reach || p[0] > bb[3] + tris.reach ||
        p[1] < bb[1] - tris.reach || p[1] > bb[4] + tris.reach ||
        p[2] < bb[2] - tris.reach || p[2] > bb[5] + tris.reach) continue;
    var ia = tris.idx[i], ib = tris.idx[i + 1], ic = tris.idx[i + 2];
    var a = tris.pos[ia], b = tris.pos[ib], c = tris.pos[ic];
    if (!a || !b || !c) continue;
    ngbClosestOnTri(p[0], p[1], p[2], a, b, c, hit);
    /* A degenerate triangle can make the closest-point division
       0/0 and poison the search: the NaN record compares false
       against everything, so each later triangle overwrites it
       and the search degenerates to "the last triangle wins"
       (measured on DOA2U's triangle soup, where two degenerate
       triangles in the body set hid a cord vertex's true nearest
       wall at 0.0003 m behind a 0.177 m false hit). A non-finite
       closest point is never a nearest surface; skip it. */
    if (!isFinite(hit[0]) || !isFinite(hit[1]) || !isFinite(hit[2])) continue;
    var dx = p[0] - hit[0], dy = p[1] - hit[1], dz = p[2] - hit[2];
    var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    var fx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    var fy = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    var fz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    var facing = true;
    if (dir) {
      var fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
      facing = fl > 1e-12 && (fx * dir[0] + fy * dir[1] + fz * dir[2]) / fl > 0.5;
    }
    if (facing ? (best && dist >= best.dist) : (bestSide && dist >= bestSide.dist)) continue;
    var nx, ny, nz;
    if (tris.nor) {
      var na = tris.nor[ia], nb = tris.nor[ib], nc = tris.nor[ic];
      nx = na[0] * hit[3] + nb[0] * hit[4] + nc[0] * hit[5];
      ny = na[1] * hit[3] + nb[1] * hit[4] + nc[1] * hit[5];
      nz = na[2] * hit[3] + nb[2] * hit[4] + nc[2] * hit[5];
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (nl < 1e-12) { nx = fx; ny = fy; nz = fz; nl = Math.sqrt(nx * nx + ny * ny + nz * nz); }
      if (nl < 1e-12) { nx = 0; ny = 0; nz = -1; nl = 1; }
      nx /= nl; ny /= nl; nz /= nl;
    } else {
      var fl2 = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (fl2 < 1e-12) { nx = 0; ny = 0; nz = -1; } else { nx = fx / fl2; ny = fy / fl2; nz = fz / fl2; }
    }
    var rec = { dist: dist, sd: dx * nx + dy * ny + dz * nz,
      point: [hit[0], hit[1], hit[2]], normal: [nx, ny, nz] };
    if (facing) best = rec; else bestSide = rec;
  }
  return best || bestSide;
}
function ngbTriSet(pos, nor, idx) {
  var bb = [];
  for (var i = 0; i < idx.length; i += 3) {
    var a = pos[idx[i]], b = pos[idx[i + 1]], c = pos[idx[i + 2]];
    if (!a || !b || !c) { bb.push([0, 0, 0, 0, 0, 0]); continue; }
    bb.push([Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2]),
      Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])]);
  }
  return { pos: pos, nor: nor, idx: idx, bb: bb, reach: 0 };
}
var NGB_SCARF_INSIDE = -0.0005, NGB_SCARF_LIFT = 0.0025;
/* Detect the scarf sheets of a model (see the block comment above).
   Cached on the model; the value is a list of
   {obj, ordinal, verts, tris} or null when the model has none. */
function ngbScarfSheets(model) {
  if (model._scarfSheets !== undefined) return model._scarfSheets;
  model._scarfSheets = null;
  var bindPos = {}, top = -Infinity;
  model.objects.forEach(function (obj) {
    if (obj.info.group !== 1 && obj.info.group !== 4 && !obj.eyeball) return;
    var data = ngbObjectVertices(model, obj);
    if (!data) return;
    var off = model.bindWorld[obj.index];
    bindPos[obj.index] = data.positions.map(function (v) {
      return [v[0] + off[0], v[1] + off[1], v[2] + off[2]];
    });
    bindPos[obj.index].forEach(function (v) { if (v[1] > top) top = v[1]; });
  });
  var candidates = [];
  model.objects.forEach(function (obj) {
    var pos = bindPos[obj.index];
    if (!pos) return;
    obj.order.forEach(function (ord, ordinal) {
      if (!ngbExportable(model, obj, ordinal)) return;
      var tris = ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal));
      if (tris.length < 24) return;
      var seen = {}, verts = [];
      tris.forEach(function (ix) { if (!seen[ix]) { seen[ix] = true; verts.push(ix); } });
      var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      verts.forEach(function (ix) {
        var v = pos[ix];
        for (var a = 0; a < 3; a++) { if (v[a] < mn[a]) mn[a] = v[a]; if (v[a] > mx[a]) mx[a] = v[a]; }
      });
      if (mx[1] - mn[1] < 0.35 || mx[2] - mn[2] > 0.05 || mx[0] - mn[0] > 0.35) return;
      if (mx[2] > -0.05 || mx[1] < top - 0.45) return;
      candidates.push({ obj: obj.index, ordinal: ordinal, verts: verts, tris: tris });
    });
  });
  if (!candidates.length) return null;
  /* Penetration gate: build the bind body from every submesh that
     is not itself a candidate, and keep only the candidates whose
     vertices actually sit inside it. */
  var candKey = {};
  candidates.forEach(function (cd) { candKey[cd.obj + ":" + cd.ordinal] = true; });
  var bodyPos = [], bodyIdx = [];
  model.objects.forEach(function (obj) {
    var pos = bindPos[obj.index];
    if (!pos) return;
    var base = bodyPos.length;
    pos.forEach(function (v) { bodyPos.push(v); });
    obj.order.forEach(function (ord, ordinal) {
      if (candKey[obj.index + ":" + ordinal]) return;
      if (!ngbExportable(model, obj, ordinal)) return;
      ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal)).forEach(function (ix) {
        bodyIdx.push(base + ix);
      });
    });
  });
  var body = ngbTriSet(bodyPos, null, bodyIdx);
  body.reach = 1e9;
  var sheets = candidates.filter(function (cd) {
    var pos = bindPos[cd.obj], inside = 0;
    cd.verts.forEach(function (ix) {
      var hit = ngbNearestSurface(pos[ix], body);
      if (hit && hit.sd < NGB_SCARF_INSIDE) inside++;
    });
    return inside >= Math.ceil(cd.verts.length / 5);
  });
  model._scarfSheets = sheets.length ? sheets : null;
  return model._scarfSheets;
}
/* Project the given sheets' interior vertices onto the posed body
   surface. Shared by the scarf drape (see the block comment above),
   Rachel's ponytail drape and Ayane's hood-tail drape (see their
   own block comments below). opts: { passes, excludeObj } — passes
   repeats the projection per sheet (the body surface is static
   during the call, so later passes only re-test the moved sheet
   vertices); excludeObj drops every submesh of one object from the
   surface (the ponytail's own head object: the tail is rigid with
   it, so "inside the head" is authored, not a defect). A sheet may
   carry `anchors`, a set of vertex indices that never move (the
   ponytail's root rows, buried in the hair mass by construction). */
function ngbDrapeSheets(model, parts, sheets, opts) {
  var passes = (opts && opts.passes) || 1;
  var excludeObj = opts && opts.excludeObj != null ? opts.excludeObj : null;
  var dirFromCentroid = !!(opts && opts.dirFromCentroid);
  var sheetKey = {};
  sheets.forEach(function (sh) { sheetKey[sh.obj + ":" + sh.ordinal] = sh; });
  /* The sheets' posed bbox, padded: the only body triangles that
     can be a sheet vertex's nearest surface are the ones meeting
     it, so the candidate set is collected directly in that box
     instead of building the whole body's triangle set per bake
     (the boxed pass plus the scalar closest-point search keeps
     the drape's share of a bake to a few milliseconds in the Node
     harness). The same single pass accumulates the body centroid,
     used to orient the sheets' outward normals (the winding alone
     does not say which side of the sheet faces out). */
  var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  sheets.forEach(function (sh) {
    var part = null;
    parts.forEach(function (p) { if (p.obj === sh.obj) part = p; });
    if (!part) return;
    sh.verts.forEach(function (ix) {
      var v = part.positions[ix];
      if (!v) return;
      for (var a = 0; a < 3; a++) { if (v[a] < mn[a]) mn[a] = v[a]; if (v[a] > mx[a]) mx[a] = v[a]; }
    });
  });
  for (var a = 0; a < 3; a++) { mn[a] -= 0.06; mx[a] += 0.06; }
  var candPos = [], candNor = [], candIdx = [], nVerts = 0;
  var centroid = [0, 0, 0];
  parts.forEach(function (part) {
    part.positions.forEach(function (v) {
      centroid[0] += v[0]; centroid[1] += v[1]; centroid[2] += v[2]; nVerts++;
    });
    part.submeshes.forEach(function (s) {
      if (sheetKey[part.obj + ":" + s.ordinal]) return;
      if (excludeObj !== null && part.obj === excludeObj) return;
      var tris = s.triangles;
      for (var i = 0; i + 2 < tris.length; i += 3) {
        var a = part.positions[tris[i]], b = part.positions[tris[i + 1]], c = part.positions[tris[i + 2]];
        if (!a || !b || !c) continue;
        if (Math.max(a[0], b[0], c[0]) < mn[0] || Math.min(a[0], b[0], c[0]) > mx[0] ||
            Math.max(a[1], b[1], c[1]) < mn[1] || Math.min(a[1], b[1], c[1]) > mx[1] ||
            Math.max(a[2], b[2], c[2]) < mn[2] || Math.min(a[2], b[2], c[2]) > mx[2]) continue;
        var base = candPos.length;
        candPos.push(a, b, c);
        if (part.normals) candNor.push(part.normals[tris[i]], part.normals[tris[i + 1]], part.normals[tris[i + 2]]);
        candIdx.push(base, base + 1, base + 2);
      }
    });
  });
  if (!candIdx.length) return;
  var cand = ngbTriSet(candPos, candNor.length === candPos.length ? candNor : null, candIdx);
  cand.reach = 1e9;
  if (nVerts) centroid = nScale(centroid, 1 / nVerts);
  sheets.forEach(function (sh) {
    var part = null;
    parts.forEach(function (p) { if (p.obj === sh.obj) part = p; });
    if (!part) return;
    /* A vertex shared with another submesh of the same object is an
       anchor of that submesh too; it never moves. (In the measured
       models the sheet is a vertex island, so nothing is shared.) */
    var shared = {};
    part.submeshes.forEach(function (s) {
      if (sheetKey[part.obj + ":" + s.ordinal]) return;
      s.triangles.forEach(function (ix) { shared[ix] = true; });
    });
    /* The sheet's own outward normal per vertex, from its posed
       triangles, oriented away from the body: the direction the
       nearest-surface search prefers its facing tier by. */
    var outN = {};
    sh.verts.forEach(function (ix) { outN[ix] = [0, 0, 0]; });
    for (var t = 0; t + 2 < sh.tris.length; t += 3) {
      var a = part.positions[sh.tris[t]], b = part.positions[sh.tris[t + 1]], c = part.positions[sh.tris[t + 2]];
      if (!a || !b || !c) continue;
      var fn = nCross(nSub(b, a), nSub(c, a));
      [sh.tris[t], sh.tris[t + 1], sh.tris[t + 2]].forEach(function (ix) {
        outN[ix][0] += fn[0]; outN[ix][1] += fn[1]; outN[ix][2] += fn[2];
      });
    }
    sh.verts.forEach(function (ix) {
      var v = part.positions[ix];
      if (!v) { delete outN[ix]; return; }
      var n = nUnit(outN[ix], [0, 0, -1]);
      if (nDot(n, nSub(v, centroid)) < 0) n = nScale(n, -1);
      outN[ix] = n;
    });
    var anchors = sh.anchors || null;
    var moved = false;
    for (var pass = 0; pass < passes; pass++) {
      var movedThis = false;
      sh.verts.forEach(function (ix) {
        if (shared[ix] || (anchors && anchors[ix])) return;
        var v = part.positions[ix];
        if (!v) return;
        /* The hair tail searches with the direction from the body
           centroid instead of the sheet's own normal: measured at
           Rachel's bind pose, six tail vertices beside the neck
           read as inside by their own normal's facing tier while
           the centroid direction (and a ray-parity test) reads
           them outside — the sheet normal points along the body
           there, not away from it. */
        var dir = dirFromCentroid ? nUnit(nSub(v, centroid), [0, 0, -1]) : outN[ix];
        var hit = ngbNearestSurface(v, cand, dir);
        if (hit && hit.sd < NGB_SCARF_INSIDE) {
          part.positions[ix] = nAdd(hit.point, nScale(hit.normal, NGB_SCARF_LIFT));
          movedThis = true;
        }
      });
      moved = moved || movedThis;
      if (!movedThis) break;
    }
    if (moved && part.normals) {
      /* Re-shade the moved sheet from its own triangles so the
         lighting follows the drape instead of the flat rest sheet. */
      var sums = {};
      sh.tris.forEach(function (ix) { sums[ix] = [0, 0, 0]; });
      for (var t = 0; t + 2 < sh.tris.length; t += 3) {
        var a = part.positions[sh.tris[t]], b = part.positions[sh.tris[t + 1]], c = part.positions[sh.tris[t + 2]];
        if (!a || !b || !c) continue;
        var n = nCross(nSub(b, a), nSub(c, a));
        [sh.tris[t], sh.tris[t + 1], sh.tris[t + 2]].forEach(function (ix) {
          sums[ix][0] += n[0]; sums[ix][1] += n[1]; sums[ix][2] += n[2];
        });
      }
      Object.keys(sums).forEach(function (ix) {
        if (shared[ix] || (anchors && anchors[ix])) return;
        var s = sums[ix];
        part.normals[ix] = nUnit(s, part.normals[ix] || [0, 0, -1]);
      });
    }
  });
}
/* Project the scarf sheets' interior vertices onto the posed body
   surface (see the block comment at ngbScarfSheets). Runs at the end
   of every ngbPosedParts; a no-op for models without a sheet. */
function ngbDrapeScarves(model, parts) {
  var sheets = ngbScarfSheets(model);
  if (!sheets) return;
  ngbDrapeSheets(model, parts, sheets, null);
}
/* ---------- Rachel's ponytail: a head-rigid hair tail ----------
   Rachel's ponytail tail is authored as two material layers of one
   narrow sheet inside the head object (rei obj 4, submeshes 9 and
   37: 104 vertices each, a 0.05 m wide strip running from the crown
   at the model's top down the back to y 0.37, 0.45 m long). It is
   rigid with the head — the KMD carries no hair bone and no strand
   or cloth record for it (the only other hair pieces, obj 23/24,
   are undrawn group-5 sheets) — so when a motion pitches the head,
   the tail sweeps through the neck, shoulders and back. Measured
   on the real ISO with the shipped pose path (ray-parity inside
   test against every other drawn object): clean at bind, but
   28-54 of its 208 vertices inside the body at sampled frames of
   slots 1 / 2 / 9 / 10, up to 0.076 m deep; slot 3 is clean. The
   game moves this hair at runtime; with no solver data to port,
   the viewer applies the scarf treatment's projection to the tail
   only: vertices found inside the posed body (the head object
   itself excluded — the tail is rigid with it, so its root rows
   sit inside the hair mass by construction and are anchored
   besides) are projected onto the body surface, up to three
   passes. Vertices already outside never move, so the bind pose
   and clean motions bake byte-identically. Detection is geometric
   and measured: a submesh of the object that reaches the model's
   top qualifies when its bind vertices form a sheet at least
   0.30 m tall, at most 0.08 m wide and 0.13 m thick, its top
   within 0.03 m of the model's top and its centroid at least
   0.03 m behind the centre plane. Over the 14 readable KMDs this
   flags exactly rei obj 4 submeshes 9 and 37 and nothing else. */
function ngbHairTailSheets(model) {
  if (model._hairTailSheets !== undefined) return model._hairTailSheets;
  model._hairTailSheets = null;
  var bindPos = {}, objTop = {}, top = -Infinity;
  model.objects.forEach(function (obj) {
    if (obj.info.group !== 1 && obj.info.group !== 4 && !obj.eyeball) return;
    var data = ngbObjectVertices(model, obj);
    if (!data) return;
    var off = model.bindWorld[obj.index];
    bindPos[obj.index] = data.positions.map(function (v) {
      return [v[0] + off[0], v[1] + off[1], v[2] + off[2]];
    });
    var t = -Infinity;
    bindPos[obj.index].forEach(function (v) { if (v[1] > t) t = v[1]; });
    objTop[obj.index] = t;
    if (t > top) top = t;
  });
  var sheets = [];
  model.objects.forEach(function (obj) {
    var pos = bindPos[obj.index];
    if (!pos || objTop[obj.index] < top - 0.02) return;
    obj.order.forEach(function (ord, ordinal) {
      if (!ngbExportable(model, obj, ordinal)) return;
      var tris = ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal));
      if (tris.length < 24) return;
      var seen = {}, verts = [];
      tris.forEach(function (ix) { if (!seen[ix]) { seen[ix] = true; verts.push(ix); } });
      if (verts.length < 60) return;
      var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      var cz = 0;
      verts.forEach(function (ix) {
        var v = pos[ix];
        cz += v[2];
        for (var a = 0; a < 3; a++) { if (v[a] < mn[a]) mn[a] = v[a]; if (v[a] > mx[a]) mx[a] = v[a]; }
      });
      if (mx[1] - mn[1] < 0.30 || mx[0] - mn[0] > 0.08 || mx[2] - mn[2] > 0.13) return;
      if (mx[1] < top - 0.03 || cz / verts.length > -0.03) return;
      var anchors = {};
      verts.forEach(function (ix) { if (pos[ix][1] >= top - 0.06) anchors[ix] = true; });
      sheets.push({ obj: obj.index, ordinal: ordinal, verts: verts, tris: tris, anchors: anchors });
    });
  });
  model._hairTailSheets = sheets.length ? sheets : null;
  return model._hairTailSheets;
}
function ngbDrapeHairTail(model, parts) {
  var sheets = ngbHairTailSheets(model);
  if (!sheets) return;
  ngbDrapeSheets(model, parts, sheets, { passes: 3, excludeObj: sheets[0].obj, dirFromCentroid: true });
  ngbEscapeHairTail(model, parts, sheets);
}
/* ---------- Rachel's ponytail: parity-verified escape ----------
   The projection above cannot clear every vertex: the tail's tip
   can wedge into the armpit fold, where the arm and torso surfaces
   meet — the vertex sits essentially ON the union surface (signed
   distance ~0) yet inside the body volume, and a pointwise
   projection along either wall's normal slides it along the fold
   without ever leaving the pocket. Measured on the real ISO after
   the projection alone (two-ray parity against every other drawn
   object, the same test the drape's own verification uses): slot 2
   frame 630 keeps 2 of the 128 non-anchor tail vertices inside,
   slot 9 frame 212 keeps 12, and a sweep over every third frame of
   every remaining motion finds 62 frames with residue, worst 12.
   The escape stage therefore tests insideness by ray parity
   directly — a uniform grid over the posed body (the tail's own
   object excluded) accelerates the casts — and moves ONLY the
   vertices parity reads as inside, each to the closest landing
   that parity reads as outside AND that is not sunk below a
   nearby surface (a second, relaxed tier admits landings in the
   fold gap itself, never deeper than 0.01 m below a surface).
   Vertices parity reads as outside never move, so frames the
   projection already clears — bind included — stay byte-identical.
   Measured with this stage: the two reported frames and the full
   every-third-frame sweep (1275 frames over slots 1/2/3/9/10/11)
   all read 0 inside, with the largest single move 0.045 m. */
var NGB_HAIR_PARITY_DIRS = [
  nUnit([0.3, 0.87, 0.21], [0, 1, 0]),
  nUnit([-0.44, 0.29, 0.68], [0, 0, 1])
];
function ngbHairRayStore(parts, excludeObj) {
  var tris = [];
  parts.forEach(function (part) {
    if (part.obj === excludeObj) return;
    var P = part.positions;
    part.submeshes.forEach(function (sm) {
      var T = sm.triangles;
      for (var i = 0; i + 2 < T.length; i += 3) {
        var a = P[T[i]], b = P[T[i + 1]], c = P[T[i + 2]];
        if (!a || !b || !c) continue;
        tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      }
    });
  });
  var n = tris.length / 9, cell = 0.05;
  var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (var i = 0; i < n; i++) for (var k = 0; k < 3; k++) for (var a = 0; a < 3; a++) {
    var v = tris[i * 9 + k * 3 + a];
    if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v;
  }
  var grid = {};
  for (var j = 0; j < n; j++) {
    var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (var k2 = 0; k2 < 3; k2++) for (var a2 = 0; a2 < 3; a2++) {
      var vv = tris[j * 9 + k2 * 3 + a2];
      if (vv < lo[a2]) lo[a2] = vv; if (vv > hi[a2]) hi[a2] = vv;
    }
    var x0 = Math.floor((lo[0] - mn[0]) / cell), x1 = Math.floor((hi[0] - mn[0]) / cell);
    var y0 = Math.floor((lo[1] - mn[1]) / cell), y1 = Math.floor((hi[1] - mn[1]) / cell);
    var z0 = Math.floor((lo[2] - mn[2]) / cell), z1 = Math.floor((hi[2] - mn[2]) / cell);
    for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) for (var z = z0; z <= z1; z++) {
      var key = x + "," + y + "," + z;
      (grid[key] = grid[key] || []).push(j);
    }
  }
  return { tris: tris, cell: cell, mn: mn, grid: grid };
}
function ngbHairRayCrossings(store, o, d, maxT) {
  var tris = store.tris, cell = store.cell, mn = store.mn, grid = store.grid;
  var cx = Math.floor((o[0] - mn[0]) / cell), cy = Math.floor((o[1] - mn[1]) / cell), cz = Math.floor((o[2] - mn[2]) / cell);
  var step = [d[0] > 0 ? 1 : -1, d[1] > 0 ? 1 : -1, d[2] > 0 ? 1 : -1];
  var tDelta = [Math.abs(cell / (d[0] || 1e-12)), Math.abs(cell / (d[1] || 1e-12)), Math.abs(cell / (d[2] || 1e-12))];
  var tMax = [
    d[0] !== 0 ? ((mn[0] + (step[0] > 0 ? (cx + 1) * cell : cx * cell)) - o[0]) / d[0] : Infinity,
    d[1] !== 0 ? ((mn[1] + (step[1] > 0 ? (cy + 1) * cell : cy * cell)) - o[1]) / d[1] : Infinity,
    d[2] !== 0 ? ((mn[2] + (step[2] > 0 ? (cz + 1) * cell : cz * cell)) - o[2]) / d[2] : Infinity];
  var seen = {}, hits = [], t = 0, guard = 0;
  while (t <= maxT && guard++ < 400) {
    var arr = grid[cx + "," + cy + "," + cz];
    if (arr) for (var ii = 0; ii < arr.length; ii++) {
      var ti = arr[ii];
      if (seen[ti]) continue;
      seen[ti] = true;
      var b = ti * 9;
      var ax = tris[b], ay = tris[b + 1], az = tris[b + 2];
      var e1x = tris[b + 3] - ax, e1y = tris[b + 4] - ay, e1z = tris[b + 5] - az;
      var e2x = tris[b + 6] - ax, e2y = tris[b + 7] - ay, e2z = tris[b + 8] - az;
      var px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      var det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      var inv = 1 / det;
      var tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az;
      var u = (tx * px + ty * py + tz * pz) * inv;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      var qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      var v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      var tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt > 1e-5 && tt <= maxT) hits.push(tt);
    }
    if (tMax[0] <= tMax[1] && tMax[0] <= tMax[2]) { cx += step[0]; t = tMax[0]; tMax[0] += tDelta[0]; }
    else if (tMax[1] <= tMax[2]) { cy += step[1]; t = tMax[1]; tMax[1] += tDelta[1]; }
    else { cz += step[2]; t = tMax[2]; tMax[2] += tDelta[2]; }
  }
  hits.sort(function (a, b2) { return a - b2; });
  var out = [];
  for (var h = 0; h < hits.length; h++) if (!out.length || hits[h] - out[out.length - 1] > 1e-6) out.push(hits[h]);
  return out;
}
function ngbHairInside(store, p) {
  for (var i = 0; i < NGB_HAIR_PARITY_DIRS.length; i++) {
    if (ngbHairRayCrossings(store, p, NGB_HAIR_PARITY_DIRS[i], 3).length % 2 === 0) return false;
  }
  return true;
}
function ngbEscapeHairTail(model, parts, sheets) {
  var tailObj = sheets[0].obj;
  var part = null;
  parts.forEach(function (p) { if (p.obj === tailObj) part = p; });
  if (!part) return;
  /* Unique non-anchor positions across the sheets (the two layers
     are coincident; an escape decision is a function of position
     and body geometry only, so both layers land identically). */
  var anchors = {};
  sheets.forEach(function (sh) { Object.keys(sh.anchors || {}).forEach(function (ix) { anchors[ix] = true; }); });
  var uniq = {}, uniqList = [];
  sheets.forEach(function (sh) {
    sh.verts.forEach(function (ix) {
      if (anchors[ix]) return;
      var v = part.positions[ix];
      if (!v) return;
      var key = Math.round(v[0] * 1e6) + "," + Math.round(v[1] * 1e6) + "," + Math.round(v[2] * 1e6);
      if (!uniq[key]) { uniq[key] = { p: v, verts: [] }; uniqList.push(uniq[key]); }
      uniq[key].verts.push(ix);
    });
  });
  if (!uniqList.length) return;
  /* Cheap pre-test on a boxed surface set: parity residue can only
     sit within the fold neighbourhood of the body surface (after
     the projection every measured residue vertex was within
     0.034 m of it); when every tail vertex is farther than 0.06 m
     from the body the escape cannot have anything to do. */
  var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  uniqList.forEach(function (u) {
    for (var a = 0; a < 3; a++) { if (u.p[a] < mn[a]) mn[a] = u.p[a]; if (u.p[a] > mx[a]) mx[a] = u.p[a]; }
  });
  for (var a2 = 0; a2 < 3; a2++) { mn[a2] -= 0.08; mx[a2] += 0.08; }
  var bPos = [], bNor = [], bIdx = [];
  parts.forEach(function (pt) {
    if (pt.obj === tailObj) return;
    var base = bPos.length;
    pt.positions.forEach(function (v) { bPos.push(v); });
    if (pt.normals) pt.normals.forEach(function (v) { bNor.push(v); });
    pt.submeshes.forEach(function (sm) {
      var T = sm.triangles;
      for (var i = 0; i + 2 < T.length; i += 3) {
        var a = pt.positions[T[i]], b = pt.positions[T[i + 1]], c = pt.positions[T[i + 2]];
        if (!a || !b || !c) continue;
        if (Math.max(a[0], b[0], c[0]) < mn[0] || Math.min(a[0], b[0], c[0]) > mx[0] ||
            Math.max(a[1], b[1], c[1]) < mn[1] || Math.min(a[1], b[1], c[1]) > mx[1] ||
            Math.max(a[2], b[2], c[2]) < mn[2] || Math.min(a[2], b[2], c[2]) > mx[2]) continue;
        bIdx.push(base + T[i], base + T[i + 1], base + T[i + 2]);
      }
    });
  });
  if (!bIdx.length) return;
  var tset = ngbTriSet(bPos, bNor.length === bPos.length ? bNor : null, bIdx);
  tset.reach = 1e9;
  var near = false;
  for (var u2 = 0; u2 < uniqList.length; u2++) {
    var hh = ngbNearestSurface(uniqList[u2].p, tset);
    if (hh && hh.dist < 0.06) { near = true; break; }
  }
  if (!near) return;
  var store = ngbHairRayStore(parts, tailObj);
  var movedSheets = {};
  uniqList.forEach(function (u) {
    if (!ngbHairInside(store, u.p)) return;
    var p = u.p;
    var h1 = ngbNearestSurface(p, tset);
    if (!h1) return;
    var dirs = [];
    function pushDir(d) {
      var l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
      if (l > 1e-9) dirs.push([d[0] / l, d[1] / l, d[2] / l]);
    }
    pushDir(h1.normal);
    pushDir([p[0] - h1.point[0], p[1] - h1.point[1], p[2] - h1.point[2]]);
    [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
     [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1], [0, 1, 1], [0, 1, -1]].forEach(pushDir);
    var steps = [0.004, 0.008, 0.012, 0.02, 0.03, 0.045, 0.065, 0.09];
    var cands = [];
    dirs.forEach(function (d) {
      var hits = ngbHairRayCrossings(store, p, d, 0.12);
      if (hits.length) cands.push({ d: d, st: hits[0] + 0.0028 });
      if (hits.length > 1) cands.push({ d: d, st: hits[1] + 0.0028 });
      steps.forEach(function (st) { cands.push({ d: d, st: st }); });
    });
    cands.sort(function (a, b) { return a.st - b.st; });
    var best = null, tested = 0;
    for (var ci = 0; ci < cands.length; ci++) {
      if (tested++ > 140) break;
      var q = [p[0] + cands[ci].d[0] * cands[ci].st, p[1] + cands[ci].d[1] * cands[ci].st, p[2] + cands[ci].d[2] * cands[ci].st];
      if (ngbHairInside(store, q)) continue;
      var hq = ngbNearestSurface(q, tset);
      if (hq && hq.sd < -0.002 && hq.dist < 0.06) continue;
      best = q; break;
    }
    if (!best) {
      for (var cj = 0; cj < cands.length; cj++) {
        var q2 = [p[0] + cands[cj].d[0] * cands[cj].st, p[1] + cands[cj].d[1] * cands[cj].st, p[2] + cands[cj].d[2] * cands[cj].st];
        if (ngbHairInside(store, q2)) continue;
        var hq2 = ngbNearestSurface(q2, tset);
        if (hq2 && hq2.sd < -0.01 && hq2.dist < 0.06) continue;
        best = q2; break;
      }
    }
    if (!best) return;
    u.verts.forEach(function (ix) { part.positions[ix] = best; });
    sheets.forEach(function (sh) {
      if (sh.verts.some(function (ix) { return u.verts.indexOf(ix) >= 0; })) movedSheets[sh.ordinal] = sh;
    });
  });
  /* Re-shade each sheet the escape moved, from its own triangles,
     exactly as the projection's re-shade does. */
  Object.keys(movedSheets).forEach(function (key) {
    var sh = movedSheets[key];
    if (!part.normals) return;
    var sums = {};
    sh.tris.forEach(function (ix) { sums[ix] = [0, 0, 0]; });
    for (var t = 0; t + 2 < sh.tris.length; t += 3) {
      var a = part.positions[sh.tris[t]], b = part.positions[sh.tris[t + 1]], c = part.positions[sh.tris[t + 2]];
      if (!a || !b || !c) continue;
      var n = nCross(nSub(b, a), nSub(c, a));
      [sh.tris[t], sh.tris[t + 1], sh.tris[t + 2]].forEach(function (ix) {
        sums[ix][0] += n[0]; sums[ix][1] += n[1]; sums[ix][2] += n[2];
      });
    }
    Object.keys(sums).forEach(function (ix) {
      if (anchors[ix]) return;
      part.normals[ix] = nUnit(sums[ix], part.normals[ix] || [0, 0, -1]);
    });
  });
}
/* ---------- Ayane's hood tail: a chest-rigid cloth sheet ----------
   The cloth hanging behind Ayane's hood is the back rows of the
   chest object's cape submesh (ayane / aya_a obj 2 submesh 4): a
   regular 7-wide grid — an anchor row at the cape's back edge
   (bind y ~0.40) and three free rows below it (y 0.358 / 0.309 /
   0.261, z <= -0.085) — hanging down the back. It has no bone of
   its own and there is no cloth record in the KMD (the hood's
   dedicated bone, node 21, drives only the hood shell and its
   channel is the head's rotation composed in chest space; the
   tail is not part of it), so the sheet follows the chest
   rigidly: it never penetrates (measured on the real ISO: 0 of
   21 vertices inside at bind and across motion 001, floating a
   constant ~0.03 m off the back), but when the torso pitches it
   keeps its bind orientation relative to the chest and juts out
   behind her like a stiff board instead of hanging. The game's
   runtime cloth is not in the data, so the viewer approximates
   the hang: each free row's direction is counter-rotated by a
   progressive fraction (K = 0.65 of the chest's rotation away
   from bind, a third of it per row from the anchor down) of the
   chest's world rotation, keeping every row's authored length
   and shape; the scarf projection then runs as a backstop so the
   hung sheet still cannot enter the body. At bind the chest
   rotation is the identity, so the bind pose is byte-identical.
   Measured with the prototype of this exact math: motion 001's
   tip segment sits 14-24 degrees from straight down across the
   motion (61 degrees rigid at the last frame), the sheet's
   minimum clearance to the back shrinks from a constant
   0.030 m float to contact distance at the bent frames, and no
   vertex enters the body at any sampled frame. Detection is
   geometric and measured (see ngbHoodTail): over the 14 readable
   KMDs it flags exactly ayane / aya_a obj 2 submesh 4. */
var NGB_HOOD_HANG_K = 0.65;
function nAxisAngle(m) {
  var tr = m[0] + m[4] + m[8];
  var angle = Math.acos(Math.min(1, Math.max(-1, (tr - 1) / 2)));
  if (angle < 1e-9) return { axis: [1, 0, 0], angle: 0 };
  var axis = [m[7] - m[5], m[2] - m[6], m[3] - m[1]];
  var l = nLen(axis);
  if (l < 1e-9) return { axis: [1, 0, 0], angle: angle };
  return { axis: nScale(axis, 1 / l), angle: angle };
}
function nRotAxis(axis, angle) {
  var x = axis[0], y = axis[1], z = axis[2];
  var c = Math.cos(angle), s = Math.sin(angle), C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s,
          y * x * C + z * s, c + y * y * C, y * z * C - x * s,
          z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}
function nRotBetween(a, b) {
  var ax = nCross(a, b), s = nLen(ax), c = nDot(a, b);
  if (s < 1e-9) {
    if (c > 0) return N_IDENT.slice();
    return nRotAxis(nUnit(nCross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]), [1, 0, 0]), Math.PI);
  }
  return nRotAxis(nScale(ax, 1 / s), Math.atan2(s, c));
}
function ngbHoodTail(model) {
  if (model._hoodTail !== undefined) return model._hoodTail;
  model._hoodTail = null;
  var scarfKey = {};
  (ngbScarfSheets(model) || []).forEach(function (sh) { scarfKey[sh.obj + ":" + sh.ordinal] = true; });
  var bindPos = {}, top = -Infinity;
  model.objects.forEach(function (obj) {
    if (obj.info.group !== 1 && obj.info.group !== 4 && !obj.eyeball) return;
    var data = ngbObjectVertices(model, obj);
    if (!data) return;
    var off = model.bindWorld[obj.index];
    bindPos[obj.index] = data.positions.map(function (v) {
      return [v[0] + off[0], v[1] + off[1], v[2] + off[2]];
    });
    bindPos[obj.index].forEach(function (v) { if (v[1] > top) top = v[1]; });
  });
  var found = null;
  model.objects.forEach(function (obj) {
    if (found) return;
    var pos = bindPos[obj.index];
    if (!pos || obj.skinned || obj.info.group !== 1) return;
    var omn = [Infinity, Infinity, Infinity], omx = [-Infinity, -Infinity, -Infinity];
    pos.forEach(function (v) {
      for (var a = 0; a < 3; a++) { if (v[a] < omn[a]) omn[a] = v[a]; if (v[a] > omx[a]) omx[a] = v[a]; }
    });
    if (omx[1] > top - 0.10 || omx[1] - omn[1] < 0.25 || omx[0] - omn[0] < 0.25) return;
    obj.order.forEach(function (ord, ordinal) {
      if (found || scarfKey[obj.index + ":" + ordinal]) return;
      if (!ngbExportable(model, obj, ordinal)) return;
      var tris = ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal));
      if (tris.length < 24) return;
      var seen = {}, verts = [];
      tris.forEach(function (ix) { if (!seen[ix]) { seen[ix] = true; verts.push(ix); } });
      var sheet = verts.filter(function (ix) {
        return pos[ix][2] <= -0.085 && pos[ix][1] >= top - 0.50 && pos[ix][1] <= top - 0.33;
      });
      if (sheet.length < 15 || sheet.length > 45) return;
      var sorted = sheet.slice().sort(function (a, b) { return pos[b][1] - pos[a][1]; });
      var rows = [];
      sorted.forEach(function (ix) {
        var last = rows[rows.length - 1];
        if (last && Math.abs(pos[last[0]][1] - pos[ix][1]) <= 0.02) last.push(ix);
        else rows.push([ix]);
      });
      if (rows.length < 4) return;
      var uniform = rows.every(function (r) {
        return r.length >= 5 && r.length <= 9 && r.length === rows[0].length;
      });
      if (!uniform) return;
      var anchorBand = verts.filter(function (ix) {
        return pos[ix][2] <= -0.085 && pos[ix][1] > top - 0.33 && pos[ix][1] <= top - 0.28;
      });
      if (anchorBand.length < 5) return;
      var sx = 0;
      sheet.forEach(function (ix) { sx += pos[ix][0]; });
      if (Math.abs(sx / sheet.length - (omn[0] + omx[0]) / 2) > 0.03) return;
      function centroidOf(idxs) {
        var c = [0, 0, 0];
        idxs.forEach(function (ix) { c[0] += pos[ix][0]; c[1] += pos[ix][1]; c[2] += pos[ix][2]; });
        return nScale(c, 1 / idxs.length);
      }
      var freeVerts = [];
      rows.slice(1).forEach(function (r) { r.forEach(function (ix) { freeVerts.push(ix); }); });
      /* Only the tail grid's own triangles (every vertex in the
         anchor or a free row) go to the drape: the cape shares the
         submesh, and its authored normals must not be re-shaded
         when the tail moves. */
      var tailSet = {};
      rows[0].forEach(function (ix) { tailSet[ix] = true; });
      freeVerts.forEach(function (ix) { tailSet[ix] = true; });
      var tailTris = [];
      for (var t = 0; t + 2 < tris.length; t += 3) {
        if (tailSet[tris[t]] && tailSet[tris[t + 1]] && tailSet[tris[t + 2]])
          tailTris.push(tris[t], tris[t + 1], tris[t + 2]);
      }
      found = {
        obj: obj.index, ordinal: ordinal, tris: tailTris,
        anchorRow: rows[0], rows: rows.slice(1), freeVerts: freeVerts,
        bindAnchor: centroidOf(rows[0]),
        bindRows: rows.slice(1).map(centroidOf)
      };
    });
  });
  model._hoodTail = found;
  return model._hoodTail;
}
function ngbHangHoodTail(model, parts, worlds) {
  var tail = ngbHoodTail(model);
  if (!tail) return;
  var part = null;
  parts.forEach(function (p) { if (p.obj === tail.obj) part = p; });
  if (!part) return;
  var wld = worlds[tail.obj];
  if (!wld) return;
  var R = wld.r;
  var aa = nAxisAngle(R);
  function centroidOf(idxs) {
    var c = [0, 0, 0];
    idxs.forEach(function (ix) {
      var v = part.positions[ix];
      c[0] += v[0]; c[1] += v[1]; c[2] += v[2];
    });
    return nScale(c, 1 / idxs.length);
  }
  var prevBind = tail.bindAnchor;
  var prevNew = centroidOf(tail.anchorRow);
  /* At bind the chest rotation is the identity and the hang must
     leave the pose byte-identical; skip the (then meaningless)
     counter-rotation arithmetic entirely below a microradian. */
  var hangRows = aa.angle >= 1e-6 ? tail.rows : [];
  hangRows.forEach(function (rowIx, ri) {
    var curC = centroidOf(rowIx);
    var bindDir = nSub(tail.bindRows[ri], prevBind);
    var L = nLen(bindDir);
    var rigidDir = nUnit(nVec(R, nUnit(bindDir, [0, -1, 0])), [0, -1, 0]);
    var frac = NGB_HOOD_HANG_K * (ri + 1) / tail.rows.length;
    var counter = nRotAxis(aa.axis, -frac * aa.angle);
    var newDir = nUnit(nVec(counter, rigidDir), rigidDir);
    var curDir = nUnit(nSub(curC, prevNew), rigidDir);
    var rot = nRotBetween(curDir, newDir);
    var target = nAdd(prevNew, nScale(newDir, L));
    var rotC = nAdd(prevNew, nVec(rot, nSub(curC, prevNew)));
    var shift = nSub(target, rotC);
    rowIx.forEach(function (ix) {
      part.positions[ix] = nAdd(nAdd(prevNew, nVec(rot, nSub(part.positions[ix], prevNew))), shift);
      if (part.normals) part.normals[ix] = nVec(rot, part.normals[ix]);
    });
    prevBind = tail.bindRows[ri];
    prevNew = target;
  });
  var sheetVerts = tail.anchorRow.concat(tail.freeVerts);
  var anchorSet = {};
  tail.anchorRow.forEach(function (ix) { anchorSet[ix] = true; });
  ngbDrapeSheets(model, parts, [{
    obj: tail.obj, ordinal: tail.ordinal, verts: sheetVerts, tris: tail.tris, anchors: anchorSet
  }], null);
}
function ngbSmoothedNormalsFromParts(model, obj, positions) {
  var sums = positions.map(function () { return [0, 0, 0]; });
  obj.order.forEach(function (ord, ordinal) {
    if (!ngbExportable(model, obj, ordinal)) return;
    var tris = ngbStripTriangles(ngbSubmeshIndices(model, obj, ordinal));
    for (var i = 0; i < tris.length; i += 3) {
      var a = positions[tris[i]], b = positions[tris[i + 1]], c = positions[tris[i + 2]];
      if (!a || !b || !c) continue;
      var u = nSub(b, a), v = nSub(c, a), n = nCross(u, v);
      [tris[i], tris[i + 1], tris[i + 2]].forEach(function (ix) {
        sums[ix][0] += n[0]; sums[ix][1] += n[1]; sums[ix][2] += n[2];
      });
    }
  });
  return sums.map(function (n) {
    var l = nLen(n);
    return l < 1e-12 ? [0, 1, 0] : nScale(n, 1 / l);
  });
}

/* ---------- motion banks (.mtn chr_dat slot 0 / bare .mot) ---------- */
/* Mirrors the verified ngb_tools motion parser exactly. The body
   (slot 0 of a chr_dat chunk, or the whole file for a bare .mot)
   opens with a u32 table of motion offsets, one per motion id,
   terminated by 0; the id of a motion is its index in that table
   and several ids can share one offset. At a motion's offset sits a
   u32 run of track offsets terminated by 0; the track data sits
   right before that header, so track j spans [offsets[j],
   offsets[j+1]) and the last one ends at the header itself. A key
   is a u16 control word (bits 0-1 kind: 0 end, 1 value, 2 value +
   one s16 slope, 3 value + two s16 slopes; bits 2-11 frames to the
   next key; bits 12-15 the high bits of a 20-bit signed value)
   followed by the value's low u16. Kind 1 interpolates linearly;
   kinds 2 and 3 are cubic Hermite with both slopes taken from the
   segment's first key (a kind-2 key stores the same slope at both
   ends), slopes being per-frame x 16. Sampled values stay raw; the
   pose code applies the 1e-4 unit. */
function ngbU32Run(data, start, limit, what) {
  var d = DV(data), values = [], pos = start;
  while (true) {
    if (pos + 4 > data.length) err(what + "に終端がありません。");
    var v = u32(d, pos);
    if (v === 0) return values;
    if (values.length >= limit) err(what + "が長すぎます。");
    values.push(v);
    pos += 4;
  }
}
function ngbParseTrack(data, start, end) {
  var d = DV(data), keys = [], pos = start, frame = 0;
  while (true) {
    if (pos + 4 > end) err("モーションのトラックに終端キーがありません。");
    var ctrl = d.getUint16(pos, true), low = d.getUint16(pos + 2, true);
    var kind = ctrl & 3;
    var size = kind <= 1 ? 4 : 2 * (kind + 1);
    if (pos + size > end) err("モーションのキーが不正です。");
    var raw = ((ctrl >> 12) << 16) | low;
    if (raw & 0x80000) raw -= 1 << 20;
    var slopeOut = 0, slopeInNext = 0;
    if (size >= 6) {
      slopeOut = d.getInt16(pos + 4, true);
      slopeInNext = size >= 8 ? d.getInt16(pos + 6, true) : slopeOut;
    }
    keys.push({ frame: frame, value: raw, kind: kind, slopeOut: slopeOut, slopeInNext: slopeInNext });
    if (kind === 0) break;
    frame += (ctrl >> 2) & 0x3ff;
    pos += size;
  }
  return { keys: keys, frames: frame };
}
function ngbSampleTrack(track, frame) {
  var keys = track.keys, first = keys[0], last = keys[keys.length - 1];
  if (frame <= first.frame || keys.length === 1) return first.value;
  if (frame >= last.frame) return last.value;
  var lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) {
    var mid = (lo + hi) >> 1;
    if (keys[mid].frame <= frame) lo = mid; else hi = mid;
  }
  var k0 = keys[lo], k1 = keys[hi], span = k1.frame - k0.frame, t = (frame - k0.frame) / span;
  if (k0.kind !== 2 && k0.kind !== 3) return k0.value + (k1.value - k0.value) * t;
  var m0 = k0.slopeOut * span / 16, m1 = k0.slopeInNext * span / 16;
  var t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * k0.value + (t3 - 2 * t2 + t) * m0 +
         (-2 * t3 + 3 * t2) * k1.value + (t3 - t2) * m1;
}
function ngbParseBank(data) {
  if (!data || !data.length) err("モーションバンクが空です。");
  if (data.length >= 8 && data[7] === 0 && bytesEq(DV(data), 0, "chr_dat")) {
    var chunk = ngbParseChunk(data);
    if (chunk.tag !== "chr_dat") err("chr_datではないデータです。");
    var slot0 = null;
    chunk.slots.forEach(function (s) { if (s.index === 0) slot0 = s; });
    if (!slot0) err("chr_datにモーションバンクがありません。");
    data = data.subarray(slot0.offset, slot0.end);
  }
  var table = ngbU32Run(data, 0, 65536, "モーションバンクのID表");
  if (!table.length) err("モーションバンクが空です。");
  var tableEnd = 4 * (table.length + 1);
  var byOffset = {};
  Array.from(new Set(table)).sort(function (a, b) { return a - b; }).forEach(function (offset) {
    if (offset % 4 || offset < tableEnd || offset >= data.length) err("モーションの位置が不正です。");
    var trackOffsets = ngbU32Run(data, offset, 256, "モーションのヘッダー");
    var bounds = trackOffsets.concat([offset]);
    var tracks = [], frames = -1;
    for (var j = 0; j + 1 < bounds.length; j++) {
      var a = bounds[j], b = bounds[j + 1];
      if (!(tableEnd <= a && a < b)) err("モーションのトラック位置が不正です。");
      var track = ngbParseTrack(data, a, b);
      if (frames < 0) frames = track.frames;
      else if (track.frames !== frames) err("モーションのトラック長が揃っていません。");
      tracks.push(track);
    }
    byOffset[offset] = { frames: frames, trackCount: tracks.length, tracks: tracks };
  });
  var motions = table.map(function (offset, index) {
    var m = byOffset[offset];
    return { id: index, frames: m.frames, trackCount: m.trackCount, tracks: m.tracks };
  });
  return { motions: motions };
}
/* Sample every track of one motion at `tick` (each track clamps to
   its own span). Returns raw values. */
function ngbSampleMotion(motion, tick) {
  return motion.tracks.map(function (track) { return ngbSampleTrack(track, tick); });
}

/* ---------- weapon attach table (.itm) ---------- */
/* Port of the verified ngb_tools attach parser. An .itm is an
   itm_dat2 chunk; slot 1 is the anchor table: a u32 record offset
   (0x40 in every table seen), then 0x20-byte records — u32 key (low
   16 bits state, high 16 variant), u32 bone (character object
   index), position xyz in the bone's local space (meters), rotation
   xyz in degrees — up to a u32 0xFFFFFF00 terminator. State 1 is the
   stowed anchor (back / hip), states 2 and 3 the held ones. */
function ngbParseItemAnchors(data) {
  var chunk = ngbParseChunk(data);
  if (chunk.tag !== "itm_dat2") err("itm_dat2ではないデータです。");
  var slot = null;
  chunk.slots.forEach(function (s) { if (s.index === 1) slot = s; });
  if (!slot) err("itm_dat2に装着テーブルがありません。");
  var body = data.subarray(slot.offset, slot.end), d = DV(body);
  if (body.length < 4) err("装着テーブルが空です。");
  var pos = u32(d, 0), anchors = [];
  while (true) {
    if (pos + 4 > body.length || anchors.length > 4096) err("装着テーブルに終端がありません。");
    var key = u32(d, pos);
    if (key === 0xffffff00) return anchors;
    if (pos + 0x20 > body.length) err("装着テーブルのレコードが不正です。");
    anchors.push({ state: key & 0xffff, variant: key >>> 16, bone: u32(d, pos + 4),
      position: [f32r(d, pos + 8), f32r(d, pos + 12), f32r(d, pos + 16)],
      rotation: [f32r(d, pos + 20), f32r(d, pos + 24), f32r(d, pos + 28)] });
    pos += 0x20;
  }
}

/* ---------- Murai's nunchaku: weapon posing ---------- */
/* The weapon bank (mchak.mtn, 12 tracks) stores, per frame: node 0's
   position (tracks 0-2, model space, the same traveling frame as the
   body bank) and absolute Euler (3-5), then node 1's position in
   node 0's local frame (6-8) and its local Euler (9-11). Measured on
   the real ISO: node 0's stored position sits at a constant offset
   in the holding hand's frame across the matched motions (median
   deviation 0.0003 m over the rigid ones) — the grip bar is authored
   rigid in the hand, the free bar swings on the cord: |tracks 6-8|
   never exceeds 0.200 m, the cord's length (the skinned cord piece
   stretches between the two node frames, exactly as the same
   skinning does in the game). ID correspondence, also measured:
   Murai's catalog (47 motions) has an authored weapon motion at the
   same ID for 33 of them; the other 14 IDs hold only the bank's
   1-frame filler record, so no weapon motion exists for them (ID
   496's weapon motion is one frame shorter than the body motion —
   73 against 74 — and sampling clamps the last frame). Matched
   motions play the weapon bank at the same ID and tick.
   Unmatched motions attach node 0 at the grip measured from
   the matched motions and simulate node 1 as secondary motion
   (see the free-bar simulation below) — no weapon motion is
   invented for them; the bind pose keeps the static attach. The .itm held anchor
   (state 2: bone 11, offset (-0.0892, 0.0035, 0.3033), rotation
   (0.73, -3.13, 2.67) degrees) is NOT that grip: it sits 0.033 m
   away with a ~27-degree different relative rotation, so it is kept
   only as the derivation's fallback, never mixed with the bank.
   Its bone number is murai.kmd's index — on r_mur the fallback
   attaches the same local offset to that model's own hand bone
   (rig limb 0 end) instead; see NgbSession._init. Nothing in this
   posing reads back into the body: the body worlds are solved from
   the body bank alone before the weapon parts are appended (verified
   by perturbation on the shipped bakeFrame — a -0.5 m weapon-track
   shift moves the weapon exactly 0.5 m and the body exactly 0). */
var NGB_WEAPON_OBJ_BASE = 1000;
function ngbMedianVec(list) {
  var out = [];
  for (var a = 0; a < 3; a++) {
    var col = list.map(function (v) { return v[a]; }).sort(function (x, y) { return x - y; });
    out.push(col[col.length >> 1]);
  }
  return out;
}
function ngbMedianMat(list) {
  var out = [];
  for (var a = 0; a < 9; a++) {
    var col = list.map(function (m) { return m[a]; }).sort(function (x, y) { return x - y; });
    out.push(col[col.length >> 1]);
  }
  return out;
}
function ngbOrthoMat(m) {
  var c0 = nUnit([m[0], m[3], m[6]], [1, 0, 0]);
  var c1 = nSub([m[1], m[4], m[7]], nScale(c0, nDot(c0, [m[1], m[4], m[7]])));
  c1 = nUnit(c1, [0, 1, 0]);
  var c2 = nCross(c0, c1);
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]];
}
/* ---------- Murai's nunchaku: free-bar secondary motion ----------
   For the 14 catalog motions with no authored weapon motion, the
   free bar (node 1) is simulated instead of freezing at the bind
   offset: a verlet point mass on a rope from node 0's origin —
   the rope length is the authored bank's own maximum |tracks
   6-8|, 0.200 m, measured over every matched motion — under
   gravity, with the grip-driven node 0 as its moving anchor, and
   its orientation carried by parallel transport of the hang
   direction. Node 0 itself stays glued to the measured grip, so
   the held side follows the hand exactly; only the free side
   swings, lags and settles, like the cloth / hair solvers. The
   33 matched motions keep their authored weapon motion
   untouched: measured on the real bank, that motion is a
   performed manipulation, not passive physics — a free
   simulation of node 1 deviates from it by a median of ~0.22 m
   (the cord length), the authored node 1 steps up to 0.465 m in
   a single frame on whip moves, and even a stiff spring coupling
   deviates ~0.15 m on the dynamic motions — layering physics
   over it would override the game's own performance, so the
   simulation covers exactly the motions that have no authored
   weapon motion, plus nothing else; the bind pose keeps the
   static attach (it has no tick stream to step). State lives on
   the session (session._wsim) and follows the cloth solvers'
   discipline: sequential ticks step once, any other tick (slot
   change, seek, loop rewind) resets and runs 60 warm-up steps
   against the frozen frame so a still frame shows the settled
   hang, and re-baking the same tick reuses the state without
   stepping. */
var NGB_WEAPON_CORD = 0.2;
/* Minimal rotation taking unit vector a to unit vector b. */
function ngbArcRot(a, b) {
  var v = nCross(a, b), c = nDot(a, b);
  if (c > 0.999999) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (c < -0.999999) {
    var ax = nUnit(Math.abs(a[0]) < 0.9 ? nCross(a, [1, 0, 0]) : nCross(a, [0, 1, 0]), [0, 1, 0]);
    return [2 * ax[0] * ax[0] - 1, 2 * ax[0] * ax[1], 2 * ax[0] * ax[2],
            2 * ax[1] * ax[0], 2 * ax[1] * ax[1] - 1, 2 * ax[1] * ax[2],
            2 * ax[2] * ax[0], 2 * ax[2] * ax[1], 2 * ax[2] * ax[2] - 1];
  }
  var K = [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0];
  var K2 = nMul(K, K), k = 1 / (1 + c), out = [];
  for (var i = 0; i < 9; i++) out.push((i % 4 === 0 ? 1 : 0) + K[i] + K2[i] * k);
  return out;
}
/* One tick (1/60 s) of the free-bar simulation: 4 substeps of
   verlet integration under gravity with the rope constraint
   applied against the anchor lerped from anchorPrev to anchor,
   then the bar's orientation is parallel-transported by the
   hang direction's change over the tick. */
function ngbWeaponSimTick(st, anchorPrev, anchor) {
  var sdt = 1 / 240;
  var dPrev = nSub(st.p, anchorPrev);
  for (var s = 0; s < 4; s++) {
    var t = (s + 1) / 4;
    var A = [anchorPrev[0] + (anchor[0] - anchorPrev[0]) * t,
             anchorPrev[1] + (anchor[1] - anchorPrev[1]) * t,
             anchorPrev[2] + (anchor[2] - anchorPrev[2]) * t];
    var vel = nScale(nSub(st.p, st.pp), 0.995);
    var np = nAdd(nAdd(st.p, vel), [0, -9.8 * sdt * sdt, 0]);
    st.pp = st.p;
    st.p = np;
    for (var it = 0; it < 3; it++) {
      var d = nSub(st.p, A), dist = nLen(d);
      if (dist > NGB_WEAPON_CORD) st.p = nAdd(A, nScale(d, NGB_WEAPON_CORD / dist));
    }
  }
  var dNew = nSub(st.p, anchor);
  if (nLen(dPrev) > 1e-6 && nLen(dNew) > 1e-6) {
    st.r = ngbOrthoMat(nMul(ngbArcRot(nUnit(dPrev, [0, -1, 0]), nUnit(dNew, [0, -1, 0])), st.r));
  }
}
function ngbWeaponSimReset(session, slot, tick, node0) {
  var off = session._weapon.model.objects[1].info.translation;
  var p0 = nAdd(node0.t, nVec(node0.r, off));
  var st = { slot: slot, tick: tick, p: p0, pp: p0.slice(), r: node0.r, a: node0.t };
  for (var i = 0; i < 60; i++) ngbWeaponSimTick(st, node0.t, node0.t);
  session._wsim = st;
  return st;
}
/* Posed weapon parts for one frame, in model space, tagged with the
   weapon model as their texture source and with object ids offset
   by NGB_WEAPON_OBJ_BASE so the app's frame patching pairs them by
   identity like any other part. `values` are the body motion's raw
   sampled values for the same tick (null at the bind pose). */
function ngbWeaponParts(session, slot, tick, worlds, values) {
  var w = session._weapon;
  if (!w) return [];
  var node0 = null, node1 = null;
  var wm = (slot !== null && slot !== undefined) ? w.motions[slot] : null;
  if (wm && wm.frames > 1 && values) {
    var wv = ngbSampleMotion(wm, tick);
    var r0 = nEuler(wv[3] * NGB_UNIT, wv[4] * NGB_UNIT, wv[5] * NGB_UNIT);
    var p0 = [wv[0] * NGB_UNIT - values[0] * NGB_UNIT, wv[1] * NGB_UNIT,
              wv[2] * NGB_UNIT - values[2] * NGB_UNIT];
    node0 = { r: r0, t: p0 };
    node1 = { r: nMul(r0, nEuler(wv[9] * NGB_UNIT, wv[10] * NGB_UNIT, wv[11] * NGB_UNIT)),
      t: nAdd(p0, nVec(r0, [wv[6] * NGB_UNIT, wv[7] * NGB_UNIT, wv[8] * NGB_UNIT])) };
    session._wsim = null;
  } else {
    if (!w.grip || w.hand === null || w.hand === undefined) return [];
    var hw = worlds[w.hand];
    if (!hw) return [];
    node0 = { r: nMul(hw.r, w.grip.rot), t: nAdd(hw.t, nVec(hw.r, w.grip.pos)) };
    if (slot !== null && slot !== undefined) {
      /* No authored weapon motion for this slot: the free bar is
         simulated (see the secondary-motion block above). */
      var st = session._wsim;
      if (!st || st.slot !== slot || (tick !== st.tick && tick !== st.tick + 1)) {
        st = ngbWeaponSimReset(session, slot, tick, node0);
      } else if (tick === st.tick + 1) {
        ngbWeaponSimTick(st, st.a, node0.t);
        st.tick = tick;
        st.a = node0.t;
      }
      node1 = { r: st.r, t: st.p };
    } else {
      session._wsim = null;
      var off = w.model.objects[1].info.translation;
      node1 = { r: node0.r, t: nAdd(node0.t, nVec(node0.r, off)) };
    }
  }
  var wworlds = {};
  wworlds[0] = node0;
  wworlds[1] = node1;
  var parts = ngbPosedParts(w.model, wworlds);
  parts.forEach(function (p) { p.obj += NGB_WEAPON_OBJ_BASE; p.srcModel = w.model; });
  return parts;
}

/* ---------- GLB output ---------- */
/* Self-contained glTF binary writer mirroring the verified
   exporter's static export: flat scene roots, one node+mesh per
   object named `<stem>_obj_<k>`, groups 1 (detail) and 4 (skin),
   plus any flagged eyeball objects (see NgbSession._init),
   materials keyed by (texture, blend, double-sided). */
function ngbBuildGlb(session, parts) {
  var model = session._model, stem = session._stem;
  /* Chunked binary store (same reasoning as Document): whole
     Uint8Array chunks plus a running length, concatenated once at
     the end — never a per-byte push into a plain JS array. */
  var binChunks = [], binLen = 0;
  function align4() { while (binLen % 4) { binChunks.push(new Uint8Array(1)); binLen++; } }
  function pushBytes(bytes, type) {
    align4();
    var off = binLen;
    binChunks.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    binLen += bytes.length;
    return { bufferView: gltf.bufferViews.length, off: off };
  }
  function pushView(bytes, target) {
    var r = pushBytes(bytes);
    gltf.bufferViews.push({ buffer: 0, byteOffset: r.off, byteLength: bytes.length, target: target });
    return gltf.bufferViews.length - 1;
  }
  function accessor(view, componentType, count, type, min, max) {
    var a = { bufferView: view, componentType: componentType, count: count, type: type };
    if (min) a.min = min; if (max) a.max = max;
    gltf.accessors.push(a);
    return gltf.accessors.length - 1;
  }
  var gltf = { asset: { version: "2.0", generator: "doax-viewer ngb" },
    scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [] };
  var materialCache = {}, pngPromises = {}, textureIndexPromises = {}, materialTexturePromises = [];
  /* Textures resolve against the model each part came from: body
     parts against the session model, weapon parts (part.srcModel)
     against the weapon's own KMD, whose texture table is separate.
     mkey keeps the two namespaces' caches apart. */
  function texturePng(texIndex, mdl, mkey) {
    var pkey = mkey + "|" + texIndex;
    if (!(pkey in pngPromises)) {
      pngPromises[pkey] = (async function () {
        var tex = mdl.textures[texIndex];
        var desc = texDescribe(tex.format, tex.size);
        var span = desc.spans().reduce(function (a, b) { return a + b; }, 0);
        var palette = tex.palette ? mdl.xpr.bytes(tex.palette.off, tex.palette.bytes) : new Uint8Array(0);
        var decoded = texDecode(desc, mdl.xpr.bytes(tex.dataOff, span), palette);
        var png = await pngEncode(desc.width, desc.height, decoded[1]);
        return new Uint8Array(png);
      })();
    }
    return pngPromises[pkey];
  }
  function materialFor(texIndex, blend, doubleSided, alpha, mdl, mkey) {
    mdl = mdl || model;
    mkey = mkey || "b";
    var key = mkey + "|" + texIndex + "|" + blend + "|" + doubleSided + "|" + alpha;
    if (key in materialCache) return materialCache[key];
    var name = texIndex >= 0 && texIndex < mdl.textures.length ? "tex" + (texIndex < 10 ? "0" : "") + texIndex : "notex";
    if (mkey !== "b") name = mkey + "_" + name;
    if (blend) name += "_blend";
    if (doubleSided) name += "_2s";
    if (alpha < 1) name += "_a" + Math.round(alpha * 100);
    var mat = { name: name, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 } };
    if (blend) mat.alphaMode = "BLEND";
    /* The submesh material's diffuse alpha (parsed in
       ngbParseSubmeshRecord): glTF's baseColorFactor alpha multiplies
       the texel alpha in the shader, which reproduces the game's
       texel x diffuse-alpha blend. At alpha 0 the layer is one of the
       game's runtime-toggled overlays and renders fully transparent,
       as in the game's default state; the texture image itself is
       unchanged. */
    if (alpha < 1) mat.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, alpha];
    if (doubleSided) mat.doubleSided = true;
    var idx = gltf.materials.length;
    gltf.materials.push(mat);
    materialCache[key] = idx;
    if (texIndex >= 0 && texIndex < mdl.textures.length) {
      /* One embedded image per (model namespace, texture index),
         shared by every material variant (blend / double-sided /
         alpha) that uses it: materialFor previously pushed the
         same PNG into the binary once per material key, so a
         texture used by a normal and a blended material was
         embedded twice. */
      var pkey2 = mkey + "|" + texIndex;
      if (!(pkey2 in textureIndexPromises)) {
        textureIndexPromises[pkey2] = texturePng(texIndex, mdl, mkey).then(function (png) {
          var view = pushView(png);
          if (!gltf.images) gltf.images = [];
          if (!gltf.samplers) gltf.samplers = [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }];
          if (!gltf.textures) gltf.textures = [];
          gltf.images.push({ bufferView: view, mimeType: "image/png" });
          gltf.textures.push({ sampler: 0, source: gltf.images.length - 1 });
          return gltf.textures.length - 1;
        });
      }
      materialTexturePromises.push(textureIndexPromises[pkey2].then(function (textureIdx) {
        mat.pbrMetallicRoughness.baseColorTexture = { index: textureIdx };
      }, function () { /* textureless material stays */ }));
    }
    return idx;
  }
  var nodeIndices = [];
  parts.forEach(function (part) {
    var pmodel = part.srcModel || model, pmkey = part.srcModel ? "w" : "b";
    var posArr = new Float32Array(part.positions.length * 3), norArr = new Float32Array(part.normals.length * 3);
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    part.positions.forEach(function (p, i) {
      posArr[i * 3] = p[0]; posArr[i * 3 + 1] = p[1]; posArr[i * 3 + 2] = p[2];
      for (var a = 0; a < 3; a++) { if (p[a] < min[a]) min[a] = p[a]; if (p[a] > max[a]) max[a] = p[a]; }
    });
    part.normals.forEach(function (n, i) { norArr[i * 3] = n[0]; norArr[i * 3 + 1] = n[1]; norArr[i * 3 + 2] = n[2]; });
    var posView = pushView(new Uint8Array(posArr.buffer), 34962);
    var norView = pushView(new Uint8Array(norArr.buffer), 34962);
    var attributes = { POSITION: accessor(posView, 5126, part.positions.length, "VEC3", min, max),
      NORMAL: accessor(norView, 5126, part.normals.length, "VEC3") };
    if (part.uvs) {
      var uvArr = new Float32Array(part.uvs.length * 2);
      part.uvs.forEach(function (uv, i) { uvArr[i * 2] = uv[0]; uvArr[i * 2 + 1] = uv[1]; });
      attributes.TEXCOORD_0 = accessor(pushView(new Uint8Array(uvArr.buffer), 34962), 5126, part.uvs.length, "VEC2");
    }
    if (part.colors) {
      var colArr = new Float32Array(part.colors.length * 4);
      part.colors.forEach(function (c, i) {
        colArr[i * 4] = ((c >> 16) & 0xff) / 255; colArr[i * 4 + 1] = ((c >> 8) & 0xff) / 255;
        colArr[i * 4 + 2] = (c & 0xff) / 255; colArr[i * 4 + 3] = ((c >>> 24) & 0xff) / 255;
      });
      attributes.COLOR_0 = accessor(pushView(new Uint8Array(colArr.buffer), 34962), 5126, part.colors.length, "VEC4");
    }
    var prims = part.submeshes.map(function (s) {
      var use32 = part.positions.length > 65535;
      var idxArr = use32 ? new Uint32Array(s.triangles) : new Uint16Array(s.triangles);
      var idxView = pushView(new Uint8Array(idxArr.buffer), 34963);
      var texIndex = s.sub.stages.length ? s.sub.stages[0].texture : -1;
      var alpha = 1;
      if (s.sub.diffuse) {
        var da = s.sub.diffuse[3];
        if (typeof da === "number" && isFinite(da)) alpha = Math.min(1, Math.max(0, da));
      }
      var mat = materialFor(texIndex, s.sub.fixed[10] === 1, s.sub.fixed[12] === 0, alpha, pmodel, pmkey);
      return { attributes: attributes, indices: accessor(idxView, use32 ? 5125 : 5123, s.triangles.length, "SCALAR"), material: mat };
    });
    var meshIndex = gltf.meshes.length;
    gltf.meshes.push({ primitives: prims });
    gltf.nodes.push({ name: stem + "_obj_" + part.obj, mesh: meshIndex });
    nodeIndices.push(gltf.nodes.length - 1);
  });
  gltf.scenes[0].nodes = nodeIndices;
  return Promise.all(Object.keys(textureIndexPromises).map(function (k) { return textureIndexPromises[k].catch(function () { return null; }); })
    .concat(Object.keys(pngPromises).map(function (k) { return pngPromises[k].catch(function () { return null; }); }))
    .concat(materialTexturePromises.map(function (p) { return p.catch(function () { return null; }); }))).then(function () {
    /* Declare the GLB's single binary buffer, as packGlb does for the
       other titles. Without a buffers array the JSON is still valid
       glTF-shaped data for a hand parser, but GLTFLoader's loadBuffer
       reads json.buffers[bufferIndex] unconditionally — with buffers
       absent that read is undefined[0] and every NGB load died on
       device with "Cannot read properties of undefined (reading '0')"
       on the loadTexture -> loadBufferView -> loadBuffer path. Set
       after the texture PNGs have been appended (they extend bin) and
       after the final alignment, so byteLength is the BIN chunk's. */
    align4();
    gltf.buffers = [{ byteLength: binLen }];
    /* Pad on the ENCODED byte length: padding the JS string to a
       multiple of 4 characters first (the old code) breaks the
       4-byte chunk alignment as soon as a non-ASCII name appears,
       because UTF-8 encodes it to more bytes than characters. */
    var jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
    var jsonPaddedLen = jsonBytes.length + ((-jsonBytes.length) % 4 + 4) % 4;
    if (jsonPaddedLen !== jsonBytes.length) {
      var jsonPadded = new Uint8Array(jsonPaddedLen);
      jsonPadded.set(jsonBytes, 0);
      for (var jp = jsonBytes.length; jp < jsonPaddedLen; jp++) jsonPadded[jp] = 0x20;
      jsonBytes = jsonPadded;
    }
    var total = 12 + 8 + jsonBytes.length + 8 + binLen;
    var out = new Uint8Array(total), od = new DataView(out.buffer);
    out.set([0x67, 0x6c, 0x54, 0x46], 0);
    od.setUint32(4, 2, true);
    od.setUint32(8, total, true);
    od.setUint32(12, jsonBytes.length, true);
    od.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    var binAt = 20 + jsonBytes.length;
    od.setUint32(binAt, binLen, true);
    od.setUint32(binAt + 4, 0x004e4942, true);
    var binOff = binAt + 8;
    binChunks.forEach(function (chunk) { out.set(chunk, binOff); binOff += chunk.length; });
    /* Return the Uint8Array itself, like packGlb does for the other
       titles: showGlb and the converted cache consume the bake result
       as a byte array (glb.buffer / byteOffset / byteLength). Returning
       the raw ArrayBuffer here made showGlb's first step read .buffer
       off it — undefined — and every NGB load failed on device with
       "Cannot read properties of undefined (reading 'slice')". */
    return out;
  });
}

/* ---------- NGB session ---------- */
var NGB_CHARACTERS = {
  ryu: { outfits: [
      { archive: "chr_ryu.afs", kmd: "ryu.kmd" },
      { archive: "chr_ryua.afs", kmd: "ryua.kmd" },
      { archive: "chr_ryub.afs", kmd: "ryub.kmd" },
      { archive: "chr_ryuc.afs", kmd: "ryuc.kmd" },
      { archive: "chr_ryud.afs", kmd: "ryud.kmd" },
      { archive: "chr_ryue.afs", kmd: "ryue.kmd" },
      { archive: "chr_ryuf.afs", kmd: "ryuf.kmd" },
      { archive: "chr_ryug.afs", kmd: "ryug.kmd" },
      { archive: "chr_ryu.afs", kmd: "r_ryu.kmd" }],
    banks: [{ archive: "cmn.afs", file: "ryu.mtn", base: 0 }] },
  rei: { outfits: [{ archive: "chr_rei.afs", kmd: "rei.kmd" }],
    banks: [{ archive: "chr_rei.afs", file: "rei.mtn", base: 0 }] },
  murai: { outfits: [
      { archive: "chr_murai.afs", kmd: "murai.kmd" },
      { archive: "chr_murai.afs", kmd: "r_mur.kmd" }],
    banks: [{ archive: "chr_murai.afs", file: "murai.mtn", base: 0 }],
    /* His nunchaku (measured on the real ISO, 2026-12-07): the weapon
       model is cmn.afs nchak.kmd (10 objects: two rigid bars, objs 0/1,
       joined by the skinned cord piece obj3 whose joints are those two
       nodes), the attach table is chr_murai.afs mchak.itm (held states
       2/3 anchor to bone 11 — murai.kmd's -x hand; the table is
       shared with r_mur.kmd, where object 11 is the +x forearm and
       the same hand is object 8 — see the fallback in NgbSession._init),
       and its own motion bank is chr_murai.afs mchak.mtn (12 tracks:
       node 0 position + Euler, then node 1's position in node 0's
       frame + its Euler). See ngbWeaponParts for how the bank drives
       the weapon, and NgbSession._init for the measured grip. */
    weapon: { kmdArchive: "cmn.afs", kmdFile: "nchak.kmd",
      itmArchive: "chr_murai.afs", itmFile: "mchak.itm",
      bankArchive: "chr_murai.afs", bankFile: "mchak.mtn" } },
  ayane: { outfits: [
      { archive: "chr_ayane.afs", kmd: "ayane.kmd" },
      { archive: "chr_ayane.afs", kmd: "aya_a.kmd" }],
    banks: [{ archive: "cmn.afs", file: "ayaf.mtn", base: 0 },
            { archive: "cmn.afs", file: "ayag.mtn", base: 0x1000 },
            { archive: "cmn.afs", file: "ayah.mtn", base: 0x2000 }] },
};
function NgbSession() {}
/* Generic blink scripts for Ayane (added 2026-12-07). The original
   game's own blink mechanism was not identified, so the timing is a
   generic reconstruction in the same {weights, activeTicks} shape
   eyeScripts returns for the other titles (60 ticks = 1 s): a fast
   close, a brief hold, a slower open — plus an occasional double
   blink. What the weight drives is the synthetic upper-eyelid
   surface built by ngbBuildEyelids: its lower edge (the lash line)
   sweeps down over the eyeball spheres as the weight rises and
   retracts into a degenerate ring above the eye at weight 0. (The
   first implementation instead collapsed the eyeball spheres
   toward their centre; on device that read as a deflating ball
   sinking into the head — the lid never looked closed — so it was
   replaced, per the user's on-device report, 2026-12-07.) */
function ngbGenericBlinkScripts() {
  var single = [0.3, 0.7, 1, 1, 0.85, 0.6, 0.35, 0.12];
  var dbl = single.concat([0, 0, 0.3, 0.7, 1, 0.85, 0.55, 0.28, 0.08]);
  return [
    { weights: single, activeTicks: single.length },
    { weights: single, activeTicks: single.length },
    { weights: dbl, activeTicks: dbl.length }
  ];
}
/* Synthetic upper eyelids for Ayane's blink (added 2026-12-07,
   replacing the eyeball collapse — see ngbGenericBlinkScripts).
   Measured on the real ISO: each eyeball (obj 24 / 25) is a
   spherical cap of radius ≈0.0146 m centred on its local origin,
   its +Z facing forward; the face surface (obj 4, sampling the
   same face texture, tex 6) closes over the eye behind the cap and
   paints a closed lid there, but it sits recessed (the dish is
   ≈11 mm from the sphere centre against the cap's 14.6 mm), so a
   geometrically closed eye needs a lid surface of its own in
   front of the ball. The lid is a spherical patch around the same
   centre at 1.08× the ball's radius, spanning angle a (from the
   eye's local +Y toward +Z, in the Y-Z plane) from -0.60 rad
   (tucked above and behind the eye's top) to 3.05 rad (wrapped
   under the ball's bottom, past the lower rim), and angle b
   (around the Y axis)
   ±1.40 rad across. Each vertex's UV is an analytic map fitted
   to the closed-eye variant's own lid surface (aya_a.kmd's face,
   measured on the real ISO): on that surface the texel coordinate
   runs u ≈ 0.240 + 0.135 × b and v ≈ −0.742 + 0.162 × (a − π/2)
   — the painted closed eye in tex 6 (skin, the pink eyeshadow
   band, the soft lash curve along its lower edge) lands on the
   patch in the game's own alignment, continuously, with the u
   slope mirrored for the eye on the −x side, exactly as the face
   itself mirrors the one painted eye onto both sockets. (Two
   borrowed-UV schemes were tried and rejected on renders: nearest
   face vertex streaked across the socket rim, and a ray cast from
   the centre into ayane.kmd's own recessed eye dish came back
   with a near-constant v — that dish is barely painted, since
   the ball covers it — leaving the patch one flat colour.) The
   blink
   weight compresses every row's angle toward the top edge —
   a(w) = aTop + f(w) × (a − aTop), with f the eased sweep
   factor in NgbSession.bakeFrame — so the patch unfolds downward
   from the upper crease as the weight rises: at w = 0 it is a
   degenerate ring at the top edge (zero area, invisible, nothing
   to poke through the brow), at w = 1 it covers the whole front
   of the ball, and in between its bottom edge is the descending
   lash line. The patch is posed by the eyeball node's own world
   transform, exactly like the rigid eyeball itself, so it tracks
   the head under every motion. Parts carry synthetic object ids
   (NGB_LID_OBJ_BASE + the eyeball's index) like the weapon parts,
   so the app's frame patching pairs them by id + vertex count.
   The patch's material is double-sided: the (a, b) grid reverses
   handedness across the +Y pole inside the top rows, and the
   lid's underside is what a grazing view sees mid-sweep — neither
   is a surface the game ever authored, so no retail winding is
   being contradicted. */
var NGB_LID_OBJ_BASE = 2000;
var NGB_LID_A_TOP = -0.60, NGB_LID_A_BOT = 3.05, NGB_LID_B_MAX = 1.40;
var NGB_LID_ROWS = 14, NGB_LID_COLS = 16;
function ngbLidDir(a, b) {
  var sa = Math.sin(a);
  return [Math.sin(b) * sa, Math.cos(a), Math.cos(b) * sa];
}
function ngbBuildEyelids(model, bindWorlds) {
  var eyes = model.objects.filter(function (o) { return o.eyeball; });
  if (!eyes.length) return null;
  var lids = [];
  eyes.forEach(function (eyeObj) {
    var data = ngbObjectVertices(model, eyeObj);
    if (!data || !data.positions.length) return;
    var radius = 0;
    data.positions.forEach(function (p) {
      var r = Math.hypot(p[0], p[1], p[2]);
      if (r > radius) radius = r;
    });
    if (!(radius > 0)) return;
    var eyeTex = -1;
    eyeObj.order.forEach(function (ord) {
      var sub = eyeObj.parts[ord[0]].desc.submeshes[ord[1]];
      if (eyeTex < 0 && sub.stages && sub.stages.length) eyeTex = sub.stages[0].texture;
    });
    var bw = bindWorlds[eyeObj.index];
    if (!bw || eyeTex < 0) return;
    /* The painted eye is mirrored onto both sockets: on the −x
       eye the local +x points at the nose, so the u slope flips
       (see the note above). */
    var uSign = bw.t[0] >= 0 ? 1 : -1;
    var lidRadius = radius * 1.08;
    var verts = [], uvs = [];
    for (var r = 0; r <= NGB_LID_ROWS; r++) {
      var a = NGB_LID_A_TOP + (NGB_LID_A_BOT - NGB_LID_A_TOP) * (r / NGB_LID_ROWS);
      for (var c = 0; c <= NGB_LID_COLS; c++) {
        var b = -NGB_LID_B_MAX + 2 * NGB_LID_B_MAX * (c / NGB_LID_COLS);
        verts.push({ a: a, b: b });
        uvs.push([0.240 + uSign * 0.135 * b, -0.742 + (a - Math.PI / 2) * 0.162]);
      }
    }
    var tris = [];
    function vi(r, c) { return r * (NGB_LID_COLS + 1) + c; }
    for (var r2 = 0; r2 < NGB_LID_ROWS; r2++) {
      for (var c2 = 0; c2 < NGB_LID_COLS; c2++) {
        tris.push(vi(r2, c2), vi(r2 + 1, c2), vi(r2, c2 + 1));
        tris.push(vi(r2 + 1, c2), vi(r2 + 1, c2 + 1), vi(r2, c2 + 1));
      }
    }
    var fixed = [];
    for (var fi = 0; fi < 24; fi++) fixed.push(0);
    /* fixed[12] stays 0: materialFor reads that as double-sided
       (see the note at NGB_LID_OBJ_BASE). */
    lids.push({
      eye: eyeObj.index, objId: NGB_LID_OBJ_BASE + eyeObj.index,
      radius: lidRadius, verts: verts, uvs: uvs, triangles: tris,
      sub: { index: 0, part: 0, source: 0, start: 0, size: 0, fixed: fixed,
        stages: [{ texture: eyeTex }], diffuse: null }
    });
  });
  return lids.length ? lids : null;
}
/* Upper eyelashes for Ayane's blink (added 2026-12-07, user's
   on-device report: the lid descended but the lashes did not move,
   so however fast the blink it read wrong — and the closed eye
   read as a white eyeball with the fringe still on top). Measured
   on the real ISO, the lashes belong to NONE of the places the
   lid uses: not the face texture (tex 6's painted closed eye has
   only a soft lash line, no fringe) and not the lid patch. They
   are an independent alpha-blended card of the face object —
   ayane.kmd obj 4 submesh 6 (tex 9), a fringe band of 50 verts
   around each eyeball (isolated renders: removing exactly that
   submesh removes exactly the upper fringe; submesh 7 is the
   lower lashes, submesh 8 a translucent shadow card hugging the
   ball). In the closed-eye variant aya_a.kmd the same card —
   identified by its UV set — sits at the bottom of the closed
   lid with its strands fanning DOWN, where the open card's
   strands fan up: the fringe has flipped around the lid
   margin. Per-vertex matching by exact UV (28 of 50 verts per
   eye have an exact counterpart; the closed card is partly
   re-authored, so no transform is exact) fits a rotation
   about a hinge axis parallel to the eyeball's local X at
   local (y +0.0009, z +0.0103) — on the eye's midline, 10 mm
   in front of its centre, i.e. at the lid margin — by
   1.433 rad, RMS 1.1 mm / max 2.8 mm on the matched verts,
   identical for both eyes. So the card is located in the
   bind parts by measured traits — a blended submesh whose
   every vertex lies within 45 mm of an eyeball centre, with
   at least 60 verts within 35 mm and a mean eyeball-local y
   above +0.002 (the open card measures 100 verts, mean
   +0.0044; the lower-lash card measures −0.0046 and the
   shadow card −0.0018, so both stay put, as does every other
   submesh) — and bakeFrame travels its vertices in the
   eyeball's local polar coordinates toward the positions
   that hinge rotation gives them, by the lid's eased sweep
   factor, so the fringe rolls down with the lid at every
   weight, leads the descending lid's lower edge at half
   blink, and reaches aya_a's closed arrangement at weight 1
   instead of remaining at the open position over the closed
   lid (see the bakeFrame block for why the travel is polar
   rather than the hinge rotation itself). One transit
   correction: the open card stands well off the eyeball
   (its arch bridges from the brow, radii to 0.028 against
   the ball's 0.0146), so mid-blink its band would cross in
   front of the iris as a translucent grey sheet (verified
   by removal: without the card the half blink is clean).
   While travelling (|b| < ~0.85, the front-crossing verts;
   the canthus anchors at the corners keep their radius),
   the radius is therefore sunk toward the lid surface
   (lid radius + 2.5 mm) by a factor that is 0 at both ends
   and 1 through the middle of the sweep — the fringe then
   rides on the descending lid / exposed ball instead of
   floating in front of the eye, and both endpoints are
   untouched. */
var NGB_LASH_THETA = 1.433, NGB_LASH_HINGE_Y = 0.0009, NGB_LASH_HINGE_Z = 0.0103;
/* The card's measured polar band edges: open a starts at
   NGB_LASH_A_OPEN, closed a ends at NGB_LASH_A_CLOSED (see
   the bakeFrame block for how they pace the travel). */
var NGB_LASH_A_OPEN = 1.108, NGB_LASH_A_CLOSED = 2.067;
function ngbFindLashes(model, bindWorlds) {
  var eyeIdx = model.objects.filter(function (o) { return o.eyeball; })
    .map(function (o) { return o.index; });
  if (!eyeIdx.length) return null;
  var frames = eyeIdx.map(function (i) {
    var bw = bindWorlds[i];
    return bw ? { t: bw.t, inv: nTranspose(bw.r) } : null;
  }).filter(function (f) { return f; });
  if (!frames.length) return null;
  var parts = ngbPosedParts(model, bindWorlds);
  var best = null;
  parts.forEach(function (part) {
    if (eyeIdx.indexOf(part.obj) >= 0) return;
    part.submeshes.forEach(function (sm) {
      if (!sm.sub.fixed || sm.sub.fixed[10] !== 1) return;
      var seen = [], inSeen = {};
      sm.triangles.forEach(function (vi) {
        if (!inSeen[vi]) { inSeen[vi] = 1; seen.push(vi); }
      });
      var near = 0, far = 0, sumY = 0;
      seen.forEach(function (vi) {
        var p = part.positions[vi];
        if (!p) { far++; return; }
        var bf = null, bd = Infinity;
        frames.forEach(function (f) {
          var d = nSub(p, f.t);
          var dist = Math.hypot(d[0], d[1], d[2]);
          if (dist < bd) { bd = dist; bf = f; }
        });
        if (bd >= 0.045) { far++; return; }
        if (bd < 0.035 && bf) {
          near++;
          sumY += nVec(bf.inv, nSub(p, bf.t))[1];
        }
      });
      if (far > 0 || near < 60) return;
      var meanY = sumY / near;
      if (!(meanY > 0.002)) return;
      if (!best || near > best.near) {
        best = { obj: part.obj, verts: seen, near: near };
      }
    });
  });
  return best ? { obj: best.obj, verts: best.verts } : null;
}
NgbSession._init = function (session, fighter, outfitId, kmdBytes, bankBytesList, weaponBytes) {
  var def = NGB_CHARACTERS[fighter];
  var model = ngbParseKmd(kmdBytes);
  var rig = ngbBuildRig(model);
  /* The IK bend / frame conventions are per character (eighth
     pass, 2026-12-07; see ngbSolveLimb): the solver reads the
     fighter off the rig. Every session build — fresh load and
     cache restore alike — passes through here, so the tag is
     always set on the shipped path. */
  rig.fighter = fighter;
  var banks = bankBytesList.map(function (entry) {
    return { base: entry.base, bank: ngbParseBank(entry.bytes) };
  });
  var catalog = {}, motionsBySlot = {}, trackCounts = {};
  banks.forEach(function (b) {
    b.bank.motions.forEach(function (motion) {
      var slot = b.base + motion.id;
      catalog[slot] = motion.frames + 1;
      motionsBySlot[slot] = motion;
      trackCounts[slot] = motion.trackCount;
    });
  });
  /* Ayane exclusion (user's instruction, 2026-12-06): the first
     motion of each of her three banks — slots 0, 0x1000 and 0x2000
     (IDs 000 / 4096 / 8192 in the picker) — is not offered, for both
     of her costumes. Other characters' catalogs are untouched. The
     banks themselves are parsed whole; only the catalog entries go. */
  if (fighter === "ayane") {
    [0, 0x1000, 0x2000].forEach(function (slot) {
      delete catalog[slot];
      delete motionsBySlot[slot];
      delete trackCounts[slot];
    });
  }
  /* Rachel exclusion (user's instruction, 2026-12-06): motions with
     IDs 0, 4, 5, 6, 7, 8 and 12 are not offered. Her single bank sits
     at base 0, so the picker IDs are the slot numbers themselves.
     Other characters' catalogs are untouched. */
  if (fighter === "rei") {
    [0, 4, 5, 6, 7, 8, 12].forEach(function (slot) {
      delete catalog[slot];
      delete motionsBySlot[slot];
      delete trackCounts[slot];
    });
  }
  /* Ryu / Murai exclusions (user's instruction, 2026-12-06;
     lifted 2026-12-12 so the poses could be re-checked through
     the current pose path, then reinstated the same day at the
     user's instruction: the re-check confirmed on device that
     the poses now draw correctly, but they are not wanted after
     all): motion ID 000 and every motion whose decoded track
     data is identical to 000's are not offered. Measured on the
     real ISO with this identity test (same frame count and the
     same decoded key lists on every track): Ryu's bank holds
     1890 motions, of which 1633 are 000 itself or an exact
     duplicate, leaving a catalog of 257; Murai's holds 801, of
     which 754, leaving 47. The 2026-12-12 probe also verified
     every such duplicate samples frame-for-frame identically
     to 000. The banks themselves are parsed whole; only the
     catalog entries go. Murai's nunchaku is unaffected: the
     duplicates' weapon-bank records are the 1-frame fillers, so
     the grip measurement below still runs over exactly the 33
     authored motions and yields the same grip as with the full
     set (verified 2026-12-12). The Ayane and Rachel exclusions
     above are NOT affected and stay. */
  if (fighter === "ryu" || fighter === "murai") {
    var ngbRef0 = motionsBySlot[0];
    if (ngbRef0) {
      var ngbRefKey = JSON.stringify([ngbRef0.frames, ngbRef0.tracks]);
      Object.keys(motionsBySlot).forEach(function (k) {
        var m = motionsBySlot[k];
        if (JSON.stringify([m.frames, m.tracks]) === ngbRefKey) {
          var slot = Number(k);
          delete catalog[slot];
          delete motionsBySlot[slot];
          delete trackCounts[slot];
        }
      });
    }
  }
  /* Eyeballs (Rachel / Ayane; measured on the real ISO, 2026-12-06):
     their face textures paint no open eye — Rachel's face texture
     has a blank, eyeshadowed eye area and Ayane's a closed lid,
     with the eyeball image sitting in a corner swatch of the same
     texture — so the visible eyeball is a separate rigid object:
     rei obj21/22 (spheres sampling the dedicated eyeball textures
     18/19) and ayane obj24/25 (spheres sampling the face texture's
     corner). Those objects are group 5, which the posed-parts set
     (groups 1 and 4, mirroring the reference exporter's default)
     drops, so both characters rendered without eyeballs. Ryu and
     Murai are unaffected either way: their face textures paint the
     full open eye (and Murai's own group-5 eyeballs stay out, so
     his build is byte-identical). Flag the eyeballs here — group 5,
     rigid, and ball-shaped at eyeball size (every other group-5
     object in these two models is a body-sized LOD copy or a thin
     hair sheet at least 0.074 m tall) — and ngbPosedParts includes
     flagged objects with their OBJINFO bind rotation applied (see
     ngbBindRotation). aya_a carries no eyeball object anywhere in
     its KMD (full census), so nothing is flagged for it. */
  if (fighter === "rei" || fighter === "ayane") {
    model.objects.forEach(function (obj) {
      if (obj.info.group !== 5 || obj.skinned) return;
      var data = ngbObjectVertices(model, obj);
      if (!data || !data.positions.length) return;
      var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      data.positions.forEach(function (p) {
        for (var a = 0; a < 3; a++) {
          if (p[a] < min[a]) min[a] = p[a];
          if (p[a] > max[a]) max[a] = p[a];
        }
      });
      var ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      var extMax = Math.max(ext[0], ext[1], ext[2]), extMin = Math.min(ext[0], ext[1], ext[2]);
      if (extMax <= 0.05 && extMin >= 0.4 * extMax) obj.eyeball = true;
    });
  }
  session._model = model;
  session._rig = rig;
  session._stem = def.outfits[outfitId].kmd.replace(/\.kmd$/i, "");
  session._kmdBytes = kmdBytes;
  session._bankBytes = bankBytesList;
  session._motions = motionsBySlot;
  /* Motion layout per slot, from the bank's own track count: the
     44-track layout is IK; a track count of 3 + 3 × (detail bone
     count) is the per-bone FK layout. */
  session._modeOf = function (slot) {
    var n = trackCounts[slot];
    if (n === 44) return rig.limbs ? "ik" : "none";
    if (n === 3 + 3 * rig.fkBones.length) return "fk";
    return "none";
  };
  /* Head followers (Ayane's hood; see ngbDetectHeadFollowers):
     detected from the model's bind origins and the bank's own
     channels, so both of Ayane's costumes qualify from their own
     data and no other fighter does. Set before the bind worlds are
     composed below; at bind the follower's world already equals
     the head's, so the bind pose is unchanged. */
  rig.headFollowers = ngbDetectHeadFollowers(model, rig, motionsBySlot, session._modeOf);
  /* Bind-pose channel values (all zero). The FK layout reads
     values[3 + 3*i .. 5 + 3*i] per fkBone, so the array must cover
     3 + 3 * fkBones.length entries — a fixed 64 ran short for the
     21- and 24-bone rigs (Rachel, Ayane, the cutscene models), whose
     last bones then read undefined, nEuler turned that into NaN
     rotations, and the bind-pose GLB (the first frame shown on load)
     carried NaN vertices. Motion playback was unaffected: sampled
     values come from the bank at full track count. */
  var bindValues = new Array(Math.max(64, 3 + 3 * rig.fkBones.length)).fill(0);
  session._bindWorlds = ngbPoseWorlds(model, rig, bindValues, "fk");
  /* Weapon (Murai's nunchaku; see NGB_CHARACTERS.murai.weapon and
     ngbWeaponParts). A weapon-data failure must not break the
     character: it degrades to no weapon, with the failure recorded
     in the server error log like the other attach-time failures. */
  session._weaponBytes = weaponBytes || null;
  session._weapon = null;
  session._wsim = null;
  if (weaponBytes) {
    try {
      var weapon = { model: ngbParseKmd(weaponBytes.kmd),
        motions: ngbParseBank(weaponBytes.bank).motions,
        anchor: null, grip: null, hand: null };
      var anchors = ngbParseItemAnchors(weaponBytes.itm);
      anchors.forEach(function (a) { if (!weapon.anchor && a.state === 2) weapon.anchor = a; });
      if (!weapon.anchor && anchors.length) weapon.anchor = anchors[0];
      /* The grip the weapon bank itself uses, measured from the data
         (see ngbWeaponParts): for every catalog motion with an
         authored weapon motion, the weapon origin's position in the
         holding hand's frame and its rotation relative to that frame
         are near-constant; the per-motion medians' median across
         motions is the grip the static attach (unmatched motions,
         bind pose) reproduces. The hand is the -x arm's end bone —
         bone 11 on murai.kmd, bone 8 on r_mur.kmd — from this
         model's own rig. Falls back to the .itm held anchor's local
         offset when no matched motion exists to measure from; the
         fallback keeps this rig hand rather than the anchor's raw
         bone number (murai.kmd's index, the +x forearm on r_mur). */
      if (rig.limbs) {
        weapon.hand = rig.limbs[0].end;
        var gripPosList = [], gripRotList = [];
        Object.keys(motionsBySlot).forEach(function (k) {
          var slot = Number(k);
          var wm = weapon.motions[slot];
          if (!wm || wm.frames <= 1) return;
          if (session._modeOf(slot) !== "ik") return;
          var bm = motionsBySlot[slot];
          var posSamples = [], rotSamples = [];
          var step = Math.max(1, Math.floor(bm.frames / 6));
          for (var f = 0; f <= bm.frames; f += step) {
            var vals = ngbSampleMotion(bm, f);
            var wlds = ngbPoseWorlds(model, rig, vals, "ik");
            var hw = wlds[weapon.hand];
            if (!hw) continue;
            var wvals = ngbSampleMotion(wm, f);
            var handT = [hw.t[0] + vals[0] * NGB_UNIT, hw.t[1], hw.t[2] + vals[2] * NGB_UNIT];
            posSamples.push(nVec(nTranspose(hw.r), nSub(
              [wvals[0] * NGB_UNIT, wvals[1] * NGB_UNIT, wvals[2] * NGB_UNIT], handT)));
            rotSamples.push(nMul(nTranspose(hw.r),
              nEuler(wvals[3] * NGB_UNIT, wvals[4] * NGB_UNIT, wvals[5] * NGB_UNIT)));
          }
          if (posSamples.length >= 3) {
            gripPosList.push(ngbMedianVec(posSamples));
            gripRotList.push(ngbMedianMat(rotSamples));
          }
        });
        if (gripPosList.length) {
          weapon.grip = { pos: ngbMedianVec(gripPosList),
            rot: ngbOrthoMat(ngbMedianMat(gripRotList)) };
        }
      }
      if (!weapon.grip && weapon.anchor) {
        /* The anchor's bone number is murai.kmd's own object index:
           11 is murai's -x hand (rig limb 0 end), but the .itm table
           is shared by both costumes and on r_mur.kmd object 11 is
           the +x FOREARM (rig limb 1 lower) — attaching there would
           plant the weapon on the wrong arm's forearm. The anchor's
           position / rotation are offsets in the holding hand's
           local frame, so the fallback keeps those and attaches to
           the hand the grip measurement already set from THIS
           model's rig (limb 0 end: 11 on murai, 8 on r_mur). The raw
           anchor bone is used only when the rig gave no hand at all,
           which on murai is the same bone 11 as before. */
        if (weapon.hand === null || weapon.hand === undefined) {
          weapon.hand = weapon.anchor.bone;
        }
        var deg = Math.PI / 180;
        weapon.grip = { pos: weapon.anchor.position.slice(),
          rot: nEuler(weapon.anchor.rotation[0] * deg, weapon.anchor.rotation[1] * deg,
            weapon.anchor.rotation[2] * deg) };
      }
      session._weapon = weapon;
    } catch (weaponErr) {
      session._weapon = null;
      try {
        var bridge = typeof window !== "undefined" ? window.__DOAX_SERVER_LOG__ : null;
        if (bridge) {
          var sent = bridge.append({
            time: new Date().toISOString(),
            title: "NINJA GAIDEN Black",
            char: fighter || "",
            stage: "武器データの読み込み",
            message: "武器データの読み込みに失敗しました: " +
              (weaponErr && weaponErr.message ? weaponErr.message : String(weaponErr)),
            stack: weaponErr && weaponErr.stack ? String(weaponErr.stack) : ""
          });
          if (sent && sent.catch) sent.catch(function () { /* ignore */ });
        }
      } catch (ignore) { /* logging must never break the app */ }
    }
  }
  session.charRecord = { stem: session._stem, title: outfitLabel(outfitId), outfit_id: outfitId,
    outfits: def.outfits.map(function (o, i) { return [i, outfitLabel(i)]; }) };
  session.catalog = catalog;
  session.slot = null;
  session.tick = 0;
  /* Blink (Ayane only; measured on the real ISO, 2026-12-07): the
     closed-eye variant aya_a.kmd is NOT a morph target for
     ayane.kmd — the face object (obj 4) differs in vertex and
     submesh count (5163 / 21 vs 4656 / 14) and obj 21 differs too
     (121 vs 119), so no vertex correspondence exists to blend. What
     aya_a actually is: the same character with the eyeball objects
     absent (its obj 24/25 are unrelated group-2 pieces; a full
     census flags no eyeball in it). And ayane.kmd's own face
     texture (tex 6, the one the eyeball spheres sample for their
     iris swatch) paints a closed lid under the spheres — the open
     eye is the spheres, the closed eye is the texture. What the
     blink drives is a synthetic upper-lid surface over each sphere
     (ngbBuildEyelids): it descends from the upper crease as the
     weight rises and at weight 1 covers the ball completely,
     wearing the face texture's own skin and lash line — the
     ayane / aya_a difference, with a lid shape of its own instead
     of the recessed painted surface alone. (The first version
     collapsed the spheres toward their centre; on device the
     shrinking ball read as uncanny and the lid never looked
     closed, so that mechanism was replaced.) Gated on the
     eyeballs' presence, so aya_a itself (no eyeballs) gets no
     blink. The other fighters stay
     blink-less: Ryu's and Murai's eyes are painted OPEN in their
     face textures with no eyeball objects to collapse, and Rachel's
     face texture paints a blank eyeshadowed area rather than a
     closed lid, so hiding her eyeballs would not read as a closed
     eye — unconfirmed as a blink state, deliberately not extended
     to her. */
  session.blinks = (fighter === "ayane" &&
    model.objects.some(function (o) { return o.eyeball; }))
    ? ngbGenericBlinkScripts() : null;
  session._lids = session.blinks ? ngbBuildEyelids(model, session._bindWorlds) : null;
  /* The upper-lash card rides the blink with the lids (see
     ngbFindLashes); located from the same bind pose, only for
     sessions that carry lids. */
  session._lashes = session._lids ? ngbFindLashes(model, session._bindWorlds) : null;
  session.clips = { rootTravel: {} };
  return session;
};
NgbSession.load = async function (disc, fighter, outfitId) {
  var def = NGB_CHARACTERS[fighter];
  if (!def) err("キャラクターが不明です (" + fighter + ")");
  if (outfitId === undefined || outfitId === null || outfitId < 0) outfitId = 0;
  if (!def.outfits[outfitId]) err("この衣装はまだ表示できません。");
  var outfit = def.outfits[outfitId];
  var files = {};
  (await discFiles(disc)).forEach(function (f) { files[f[0].toLowerCase()] = f; });
  async function afsMemberBytes(archiveName, memberName) {
    var f = files[archiveName];
    if (!f) err("ISOに必要な資産がありません (" + archiveName + ")");
    var entries = await afsEntries(disc, f[1], f[2]);
    var entry = null;
    entries.forEach(function (e) { if (e.name.toLowerCase() === memberName) entry = e; });
    if (!entry) err("ISOに必要な資産がありません (" + archiveName + "/" + memberName + ")");
    return disc.read(f[1] + entry.offset, entry.size);
  }
  var kmdBytes = await afsMemberBytes(outfit.archive, outfit.kmd);
  var bankBytesList = [];
  for (var i = 0; i < def.banks.length; i++) {
    var bytes = await afsMemberBytes(def.banks[i].archive, def.banks[i].file);
    bankBytesList.push({ base: def.banks[i].base, bytes: bytes });
  }
  var weaponBytes = null;
  if (def.weapon) {
    weaponBytes = {
      kmd: await afsMemberBytes(def.weapon.kmdArchive, def.weapon.kmdFile),
      itm: await afsMemberBytes(def.weapon.itmArchive, def.weapon.itmFile),
      bank: await afsMemberBytes(def.weapon.bankArchive, def.weapon.bankFile)
    };
  }
  return NgbSession._init(new NgbSession(), fighter, outfitId, kmdBytes, bankBytesList, weaponBytes);
};
NgbSession.fromCacheData = function (data) {
  return NgbSession._init(new NgbSession(), data.fighter, data.charRecord.outfit_id,
    new Uint8Array(data.kmd), data.banks.map(function (b) { return { base: b.base, bytes: new Uint8Array(b.bytes) }; }),
    data.weapon ? { kmd: new Uint8Array(data.weapon.kmd), itm: new Uint8Array(data.weapon.itm),
      bank: new Uint8Array(data.weapon.bank) } : null);
};
NgbSession.prototype.bakeFrame = function (slot, tick, blink, collect) {
  var session = this;
  var worlds = session._bindWorlds;
  var values = null;
  if (slot !== null && slot !== undefined) {
    var motion = session._motions[slot];
    if (!motion) err("モーションが見つかりません (" + slot + ")");
    var mode = session._modeOf(slot);
    if (mode !== "none") {
      values = ngbSampleMotion(motion, tick);
      worlds = ngbPoseWorlds(session._model, session._rig, values, mode);
    }
  }
  var parts = ngbPosedParts(session._model, worlds);
  if (session._weapon) {
    var wparts = ngbWeaponParts(session, slot, tick, worlds, values);
    for (var wi = 0; wi < wparts.length; wi++) parts.push(wparts[wi]);
  }
  /* Blink: the synthetic upper lids (see ngbBuildEyelids). Each
     lid part is regenerated from the eyeball node's current world
     transform with its rows compressed toward the top edge by the
     blink weight, so the lash line sweeps down over the eyeball
     as the weight rises; at weight 0 the patch is a degenerate
     ring above the eye and the open eye is byte-identical to a
     blink-less bake except for the extra (invisible) lid parts.
     Only Ayane sessions carry lids; the eyeballs themselves are
     never deformed. The face's own upper-lash card is swept by
     the same factor (see ngbFindLashes), so the fringe moves
     with the lid instead of staying at the open position. */
  if (session._lids) {
    var bw2 = blink > 0 ? Math.min(1, blink) : 0;
    /* Sweep profile: the patch's top rows stay hidden behind the
       brow rim until the edge angle passes it, so a linear sweep
       spends its first half invisible and then closes in a snap.
       The eased factor spreads the VISIBLE descent over the whole
       weight range (f(0.5) = 0.625 puts the edge mid-iris). */
    var fw = bw2 + 0.5 * bw2 * (1 - bw2);
    session._lids.forEach(function (lid) {
      var wld = worlds[lid.eye];
      if (!wld) return;
      var positions = [], normals = [];
      lid.verts.forEach(function (v) {
        var a = NGB_LID_A_TOP + fw * (v.a - NGB_LID_A_TOP);
        var d = ngbLidDir(a, v.b);
        positions.push(nAdd(nVec(wld.r, [d[0] * lid.radius, d[1] * lid.radius, d[2] * lid.radius]), wld.t));
        normals.push(nVec(wld.r, d));
      });
      parts.push({ obj: lid.objId, positions: positions, normals: normals,
        uvs: lid.uvs, colors: null,
        submeshes: [{ ordinal: 0, sub: lid.sub, triangles: lid.triangles }] });
    });
    /* Lashes (see ngbFindLashes): each vertex of the upper-lash
       card travels, in the nearest eyeball's local polar
       coordinates (a, b, r), from its open position toward the
       closed position the measured lid-margin hinge rotation
       (NGB_LASH_THETA about (HINGE_Y, HINGE_Z)) gives it.
       The travel is paced not by fw directly but by g, the
       lid patch's own lower edge travelling across the eye:
       the patch spends the first part of fw unfolding from
       its brow tuck to the eye's top (edge angle reaching
       the card's open band top, NGB_LASH_A_OPEN), so a card
       paced by fw drops across the still-open iris while the
       lid has barely descended; g stays 0 until the edge
       reaches the eye, runs to 1 as the edge crosses the
       meeting line (NGB_LASH_A_CLOSED), and the fringe then
       sits on the descending edge at every weight. Polar
       travel keeps the card hugging the eyeball / lid
       surface — a straight hinge rotation swings it off the
       surface mid-blink — and the endpoint is exactly the
       hinge rotation's: strands fanning down at the closed
       lid's lower edge, as aya_a authors them. At weight 0
       nothing here runs and the open eye is byte-identical.
       Normals rotate by the same direction change
       (Rodrigues, local frame). */
    if (session._lashes && bw2 > 0) {
      /* Travel pace g: the lid edge's own progress across the
         eye (see the block comment above). At g = 0 the card is
         not touched at all. */
      var edgeA = NGB_LID_A_TOP + fw * (NGB_LID_A_BOT - NGB_LID_A_TOP);
      var g = Math.max(0, Math.min(1,
        (edgeA - NGB_LASH_A_OPEN) / (NGB_LASH_A_CLOSED - NGB_LASH_A_OPEN)));
      var lashPart = null;
      if (g > 0) {
        for (var li = 0; li < parts.length; li++) {
          if (parts[li].obj === session._lashes.obj) { lashPart = parts[li]; break; }
        }
      }
      if (lashPart) {
        var cp = Math.cos(NGB_LASH_THETA), sp = Math.sin(NGB_LASH_THETA);
        var eyeFrames = [];
        session._lids.forEach(function (lid) {
          var w = worlds[lid.eye];
          if (w) eyeFrames.push({ r: w.r, t: w.t, inv: nTranspose(w.r), lidR: lid.radius });
        });
        /* Transit sink (see ngbFindLashes): 0 at both ends of
           the travel, 1 through its middle. */
        function sstep(e0, e1, x) {
          var t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
          return t * t * (3 - 2 * t);
        }
        var sink = sstep(0.15, 0.4, g) * (1 - sstep(0.8, 1, g));
        function polarOf(loc) {
          var r = Math.hypot(loc[0], loc[1], loc[2]);
          if (!(r > 1e-6)) return null;
          var d = [loc[0] / r, loc[1] / r, loc[2] / r];
          var zz = (d[2] < 0 ? -1 : 1) * Math.hypot(d[0], d[2]);
          var a = Math.atan2(zz, d[1]);
          var sa = Math.sin(a);
          var b = Math.abs(sa) < 1e-9 ? 0 : Math.atan2(d[0] / sa, d[2] / sa);
          return { a: a, b: b, r: r, dir: d };
        }
        session._lashes.verts.forEach(function (vi) {
          var p = lashPart.positions[vi];
          if (!p) return;
          var fr = null, bd = Infinity;
          eyeFrames.forEach(function (f) {
            var d = nSub(p, f.t);
            var dist = Math.hypot(d[0], d[1], d[2]);
            if (dist < bd) { bd = dist; fr = f; }
          });
          if (!fr || !(bd > 1e-6) || bd > 0.045) return;
          var loc = nVec(fr.inv, nSub(p, fr.t));
          var po = polarOf(loc);
          if (!po) return;
          /* The hinge-rotated closed position, in polar terms. */
          var ry = loc[1] - NGB_LASH_HINGE_Y, rz = loc[2] - NGB_LASH_HINGE_Z;
          var closed = [loc[0],
            NGB_LASH_HINGE_Y + ry * cp - rz * sp,
            NGB_LASH_HINGE_Z + ry * sp + rz * cp];
          var pc = polarOf(closed);
          if (!pc) return;
          var aw = po.a + g * (pc.a - po.a);
          var bwg = po.b + g * (pc.b - po.b);
          var rw = po.r + g * (pc.r - po.r);
          if (sink > 0 && rw > fr.lidR + 0.0025) {
            var bWin = 1 - sstep(0.55, 0.85, Math.abs(bwg));
            if (bWin > 0) rw -= sink * bWin * (rw - (fr.lidR + 0.0025));
          }
          var dirW = ngbLidDir(aw, bwg);
          lashPart.positions[vi] = nAdd(fr.t, nVec(fr.r,
            [dirW[0] * rw, dirW[1] * rw, dirW[2] * rw]));
          var nrm = lashPart.normals && lashPart.normals[vi];
          if (nrm) {
            var nl = nVec(fr.inv, nrm);
            var axis = nCross(po.dir, dirW);
            var al = Math.hypot(axis[0], axis[1], axis[2]);
            if (al > 1e-9) {
              axis = [axis[0] / al, axis[1] / al, axis[2] / al];
              var phi = Math.acos(Math.max(-1, Math.min(1,
                po.dir[0] * dirW[0] + po.dir[1] * dirW[1] + po.dir[2] * dirW[2])));
              var cc = Math.cos(phi), ss = Math.sin(phi);
              var dt = axis[0] * nl[0] + axis[1] * nl[1] + axis[2] * nl[2];
              var cr = nCross(axis, nl);
              nl = [
                nl[0] * cc + cr[0] * ss + axis[0] * dt * (1 - cc),
                nl[1] * cc + cr[1] * ss + axis[1] * dt * (1 - cc),
                nl[2] * cc + cr[2] * ss + axis[2] * dt * (1 - cc)];
              lashPart.normals[vi] = nVec(fr.r, nl);
            }
          }
        });
      }
    }
  }
  if (collect) {
    return parts.map(function (p) {
      return { obj: p.obj, positions: p.positions, normals: p.normals };
    });
  }
  return ngbBuildGlb(session, parts);
};

return { Disc: Disc, ArchiveView: ArchiveView, afsReadEntries: afsReadEntries, EDITIONS: EDITIONS,
  SUPPORTED_XBE: SUPPORTED_XBE, readCharacter: readCharacter, DoaxSession: DoaxSession, FightingSession: FightingSession,
  NgbSession: NgbSession, sendEin06Obj4Textures: sendEin06Obj4Textures,
  sendEin00AllTextures: sendEin00AllTextures,
  convertGlb: convertGlb, clipCatalog: clipCatalog, Rig: Rig };
})();
