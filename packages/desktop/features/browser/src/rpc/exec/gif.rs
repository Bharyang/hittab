//! Writes an animated GIF one picture at a time. Each picture stores only the part that changed since
//! the one before it, so a page that sits still costs nothing.

const CLEAR: u16 = 256;
const END: u16 = 257;
const FULL: u16 = 4096;
/// The palette entry for "same as before".
const SAME: u8 = 255;

/// A GIF being written. Everything it holds is finished except how long the last picture shows.
pub(super) struct Film {
    size: Option<(u32, u32)>,
    /// The last picture, as RGB.
    last: Vec<u8>,
    out: Vec<u8>,
    /// Where the last picture's time is written, and when that picture began.
    showing: Option<(usize, u64)>,
}

impl Film {
    pub fn new() -> Self {
        Self { size: None, last: Vec::new(), out: Vec::new(), showing: None }
    }

    pub fn len(&self) -> usize {
        self.out.len()
    }

    /// Adds what the page looked like `at` milliseconds in.
    pub fn add(&mut self, width: u32, height: u32, rgb: Vec<u8>, at: u64) {
        let first = self.size.is_none();
        let (w, h) = *self.size.get_or_insert((width.min(65_535), height.min(65_535)));
        let next = if (width, height) == (w, h) { rgb } else { fitted(&rgb, width, height, w, h) };
        if first {
            self.out.extend_from_slice(b"GIF89a");
            self.out.extend_from_slice(&(w as u16).to_le_bytes());
            self.out.extend_from_slice(&(h as u16).to_le_bytes());
            self.out.extend_from_slice(&[0x70, 0, 0]);
            // Plays again from the start, for ever.
            self.out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03\x01\0\0\0");
        }
        let area = if first { (0, 0, w as usize, h as usize) } else {
            let Some(area) = changed(&self.last, &next, w as usize) else { return };
            area
        };
        self.time(at);
        self.picture(&next, w as usize, area, first);
        self.showing = self.showing.map(|(place, _)| (place, at));
        self.last = next;
    }

    /// The finished file, or `None` when no picture was added.
    pub fn finish(mut self, at: u64) -> Option<Vec<u8>> {
        self.showing?;
        // The end stays long enough to be read before it plays again.
        self.time(at.max(self.showing.map_or(0, |(_, began)| began) + 1_500));
        self.out.push(0x3b);
        Some(self.out)
    }

    /// Writes how long the last picture shows.
    fn time(&mut self, until: u64) {
        let Some((place, began)) = self.showing else { return };
        let hundredths = (until.saturating_sub(began) / 10).clamp(2, 65_535) as u16;
        self.out[place..place + 2].copy_from_slice(&hundredths.to_le_bytes());
    }

    fn picture(&mut self, next: &[u8], width: usize, (x, y, w, h): (usize, usize, usize, usize), whole: bool) {
        let at = |column: usize, line: usize| {
            let i = ((y + line) * width + x + column) * 3;
            let pixel = [next[i], next[i + 1], next[i + 2]];
            (whole || self.last[i..i + 3] != pixel).then_some(pixel)
        };
        let pixels: Vec<Option<[u8; 3]>> = (0..h).flat_map(|line| (0..w).map(move |column| (column, line))).map(|(c, l)| at(c, l)).collect();
        let (palette, nearest) = palette(&pixels);
        // The picture stays when the next one is drawn over it; `SAME` lets the one before show through.
        self.out.extend_from_slice(&[0x21, 0xf9, 4, if whole { 4 } else { 5 }]);
        self.showing = Some((self.out.len(), 0));
        self.out.extend_from_slice(&[0, 0, SAME, 0, 0x2c]);
        for n in [x, y, w, h] {
            self.out.extend_from_slice(&(n as u16).to_le_bytes());
        }
        self.out.push(0x87);
        self.out.extend_from_slice(&palette);
        self.out.push(8);
        pack(&mut self.out, pixels.iter().map(|pixel| pixel.map_or(SAME, |pixel| nearest[bin(pixel)])));
    }
}

/// The picture on a canvas of another size: cut at the right and bottom, or filled up with white.
fn fitted(rgb: &[u8], width: u32, height: u32, w: u32, h: u32) -> Vec<u8> {
    let (from, to) = (width as usize * 3, w as usize * 3);
    let mut out = vec![255; to * h as usize];
    let across = from.min(to);
    for line in 0..height.min(h) as usize {
        out[line * to..line * to + across].copy_from_slice(&rgb[line * from..line * from + across]);
    }
    out
}

/// The smallest box around every pixel that differs: x, y, width, height.
fn changed(last: &[u8], next: &[u8], width: usize) -> Option<(usize, usize, usize, usize)> {
    let (mut left, mut right, mut top, mut bottom) = (width, 0, usize::MAX, 0);
    for (line, (a, b)) in last.chunks_exact(width * 3).zip(next.chunks_exact(width * 3)).enumerate() {
        if a == b {
            continue;
        }
        top = top.min(line);
        bottom = line;
        let differs = |(a, b): (&[u8], &[u8])| a != b;
        left = left.min(a.chunks_exact(3).zip(b.chunks_exact(3)).position(differs).unwrap_or(width));
        right = right.max(a.chunks_exact(3).zip(b.chunks_exact(3)).rposition(differs).unwrap_or(0));
    }
    (top != usize::MAX).then(|| (left, top, right - left + 1, bottom - top + 1))
}

/// Colours are told apart by the top five bits of each channel.
fn bin([r, g, b]: [u8; 3]) -> usize {
    usize::from(r >> 3) << 10 | usize::from(g >> 3) << 5 | usize::from(b >> 3)
}

/// The 255 colours that suit these pixels best, and which of them each bin uses (median cut).
fn palette(pixels: &[Option<[u8; 3]>]) -> (Vec<u8>, Vec<u8>) {
    let mut sums = vec![[0_u64; 4]; 1 << 15];
    for pixel in pixels.iter().flatten() {
        let sum = &mut sums[bin(*pixel)];
        sum[0] += 1;
        for (total, value) in sum[1..].iter_mut().zip(pixel) {
            *total += u64::from(*value);
        }
    }
    let channel = |key: u16, axis: usize| key >> (10 - 5 * axis) & 31;
    // The widest channel of a group of colours, and how wide it is.
    let widest = |keys: &[u16]| {
        (0..3)
            .map(|axis| {
                let values = keys.iter().map(|key| channel(*key, axis));
                (values.clone().max().unwrap_or(0) - values.min().unwrap_or(0), axis)
            })
            .max()
            .unwrap_or((0, 0))
    };
    let count = |keys: &[u16]| keys.iter().map(|key| sums[usize::from(*key)][0]).sum::<u64>();
    let used: Vec<u16> = (0..1_u16 << 15).filter(|key| sums[usize::from(*key)][0] > 0).collect();
    let weigh = |keys: Vec<u16>| {
        let (width, axis) = widest(&keys);
        (u64::from(width) * count(&keys).isqrt(), axis, keys)
    };
    let mut groups = vec![weigh(used)];
    while groups.len() < usize::from(SAME) {
        let Some(at) = (0..groups.len()).max_by_key(|at| groups[*at].0).filter(|at| groups[*at].0 > 0) else { break };
        let (_, axis, mut keys) = groups.swap_remove(at);
        keys.sort_unstable_by_key(|key| (channel(*key, axis), *key));
        let half = count(&keys) / 2;
        let mut seen = 0;
        let middle = keys.iter().position(|key| { seen += sums[usize::from(*key)][0]; seen > half }).unwrap_or(0).clamp(1, keys.len() - 1);
        let rest = keys.split_off(middle);
        groups.push(weigh(keys));
        groups.push(weigh(rest));
    }
    let mut colours = vec![0; 768];
    let mut nearest = vec![0; 1 << 15];
    for (index, (_, _, keys)) in groups.iter().enumerate() {
        let total = count(keys).max(1);
        for axis in 0..3 {
            let sum: u64 = keys.iter().map(|key| sums[usize::from(*key)][axis + 1]).sum();
            colours[index * 3 + axis] = ((sum + total / 2) / total) as u8;
        }
        for key in keys {
            nearest[usize::from(*key)] = index as u8;
        }
    }
    (colours, nearest)
}

/// GIF's own compression (LZW), in blocks of at most 255 bytes.
fn pack(out: &mut Vec<u8>, mut pixels: impl Iterator<Item = u8>) {
    let mut bytes = Vec::new();
    let (mut held, mut bits) = (0_u32, 0_u32);
    let mut put = |code: u16, size: u32| {
        held |= u32::from(code) << bits;
        bits += size;
        while bits >= 8 {
            bytes.push(held as u8);
            held >>= 8;
            bits -= 8;
        }
    };
    // Every known run is its first part, plus one pixel: the runs that grow from one form a list.
    let (mut grown, mut beside, mut pixel) = ([0_u16; FULL as usize], [0_u16; FULL as usize], [0_u8; FULL as usize]);
    let (mut size, mut next) = (9, END + 1);
    put(CLEAR, size);
    let mut run = pixels.next().map_or(0, u16::from);
    for value in pixels {
        let mut longer = grown[usize::from(run)];
        while longer != 0 && pixel[usize::from(longer)] != value {
            longer = beside[usize::from(longer)];
        }
        if longer != 0 {
            run = longer;
            continue;
        }
        put(run, size);
        if next == 1 << size && size < 12 {
            size += 1;
        }
        if next < FULL {
            pixel[usize::from(next)] = value;
            beside[usize::from(next)] = grown[usize::from(run)];
            grown[usize::from(next)] = 0;
            grown[usize::from(run)] = next;
            next += 1;
        } else {
            put(CLEAR, size);
            grown.fill(0);
            (size, next) = (9, END + 1);
        }
        run = u16::from(value);
    }
    put(run, size);
    if next == 1 << size && size < 12 {
        size += 1;
    }
    put(END, size);
    put(0, 7);
    for block in bytes.chunks(255) {
        out.push(block.len() as u8);
        out.extend_from_slice(block);
    }
    out.push(0);
}
