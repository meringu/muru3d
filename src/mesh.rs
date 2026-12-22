//! Turns a model into triangles, for printing. This is dual contouring: every small cube that the surface passes through
//! gets a point, placed where the surface's planes meet, so that corners stay sharp. A cube that two sheets of surface
//! pass through gets a point for each, so that every edge joins two triangles.

use crate::{Vec3, along, cross, dot, length, sub};
use murulang::tape::{LANES, Outside, Range, Scratch, Tape};
use std::collections::HashMap;

/// Models have to fit between minus this and this, in millimetres.
pub const LIMIT: f64 = 2048.0;
/// Cubes along the side of a block, which is worked out in one go.
const BLOCK: i32 = 8;

#[derive(Debug, Default)]
pub struct Triangles {
    pub points: Vec<Vec3>,
    pub triangles: Vec<[u32; 3]>,
}

fn region(tape: &Tape, low: Vec3, high: Vec3, knobs: &[f64], outside: &dyn Outside) -> (Range, Tape) {
    let place = (0..3).map(|i| Range::new(low[i], high[i]));
    let inputs: Vec<Range> = place.chain(knobs.iter().map(|k| Range::new(*k, *k))).collect();
    tape.region(&inputs, outside)
}

/// A box around the model, a little too large. None if there is nothing there.
pub fn bounds(tape: &Tape, knobs: &[f64], outside: &dyn Outside) -> Result<Option<(Vec3, Vec3)>, String> {
    let mut parts = vec![(vec![[-LIMIT; 3]], tape.clone())];
    let mut size = 2.0 * LIMIT;
    let mut found = None;
    for _ in 0..16 {
        size /= 2.0;
        let mut next: Vec<(Vec<Vec3>, Tape)> = Vec::new();
        let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        let mut count = 0;
        for (corners, tape) in &parts {
            for corner in corners {
                for c in 0..8 {
                    let a: Vec3 = std::array::from_fn(|i| corner[i] + ((c >> i) & 1) as f64 * size);
                    let b = a.map(|x| x + size);
                    let (range, tape) = region(tape, a, b, knobs, outside);
                    if range.low > 0.0 {
                        continue;
                    }
                    for i in 0..3 {
                        low[i] = low[i].min(a[i]);
                        high[i] = high[i].max(b[i]);
                    }
                    // Inside a solid there is nothing more to find.
                    if range.high >= 0.0 {
                        count += 1;
                        next.push((vec![a], tape));
                    } else {
                        found = Some(found.map_or((a, b), |(l, h): (Vec3, Vec3)| {
                            (std::array::from_fn(|i| l[i].min(a[i])), std::array::from_fn(|i| h[i].max(b[i])))
                        }));
                    }
                }
            }
        }
        if let Some((l, h)) = found {
            for i in 0..3 {
                low[i] = low[i].min(l[i]);
                high[i] = high[i].max(h[i]);
            }
        }
        if low[0] > high[0] {
            return Ok(None);
        }
        let widest = (0..3).map(|i| high[i] - low[i]).fold(0.0, f64::max);
        if count == 0 || count > 1500 || size < widest / 40.0 {
            if low.iter().any(|x| *x <= -LIMIT) || high.iter().any(|x| *x >= LIMIT) {
                return Err(format!("the model doesn't end within {LIMIT} mm of the middle"));
            }
            return Ok(Some((low, high)));
        }
        parts = next;
    }
    Ok(None)
}

/// The corners of a cube are numbered by bits: 1 for x, 2 for y, 4 for z. An edge is an axis and the corner it starts at.
const EDGES: [(usize, usize); 12] =
    [(0, 0), (0, 2), (0, 4), (0, 6), (1, 0), (1, 1), (1, 4), (1, 5), (2, 0), (2, 1), (2, 2), (2, 3)];

fn edge_between(a: usize, b: usize) -> usize {
    let axis = (a ^ b).trailing_zeros() as usize;
    EDGES.iter().position(|e| *e == (axis, a.min(b))).unwrap()
}

/// Which sheet of the surface each crossed edge belongs to, given which corners are inside.
fn sheets(inside: u8) -> ([u8; 12], usize) {
    let is_in = |c: usize| inside >> c & 1 == 1;
    let mut group: [u8; 12] = std::array::from_fn(|i| i as u8);
    let mut join = |a: usize, b: usize| {
        let (from, to) = (group[a], group[b]);
        group.iter_mut().filter(|g| **g == from).for_each(|g| *g = to);
    };
    for axis in 0..3 {
        let (u, v) = (1 << ((axis + 1) % 3), 1 << ((axis + 2) % 3));
        for side in [0, 1 << axis] {
            let ring = [side, side | u, side | u | v, side | v];
            let crossed: Vec<usize> = (0..4).filter(|i| is_in(ring[*i]) != is_in(ring[(i + 1) % 4])).collect();
            let edge = |i: usize| edge_between(ring[i], ring[(i + 1) % 4]);
            if crossed.len() == 2 {
                join(edge(crossed[0]), edge(crossed[1]));
            } else if crossed.len() == 4 {
                // Two opposite corners are inside. Keeping them apart here, the cube on the other side does the same.
                for i in (0..4).filter(|i| is_in(ring[*i])) {
                    join(edge((i + 3) % 4), edge(i));
                }
            }
        }
    }
    let mut names: Vec<u8> = Vec::new();
    let mut out = [u8::MAX; 12];
    for (i, (axis, c)) in EDGES.iter().enumerate() {
        if is_in(*c) != is_in(c | 1 << axis) {
            let at = names.iter().position(|n| *n == group[i]).unwrap_or_else(|| {
                names.push(group[i]);
                names.len() - 1
            });
            out[i] = at as u8;
        }
    }
    (out, names.len())
}

struct Cube {
    first: u32,
    sheet: [u8; 12],
}

struct Mesher<'a> {
    knobs: &'a [f64],
    outside: &'a dyn Outside,
    low: Vec3,
    step: f64,
    scratch: Scratch,
    out: Triangles,
    cubes: HashMap<[i32; 3], Cube>,
    /// Edges that the surface crosses: the cube they start from, the axis, and whether they start inside.
    crossed: Vec<([i32; 3], usize, bool)>,
}

/// The model as triangles, from cubes of this size.
pub fn triangles(tape: &Tape, knobs: &[f64], outside: &dyn Outside, step: f64) -> Result<Triangles, String> {
    let Some((low, high)) = bounds(tape, knobs, outside)? else {
        return Ok(Triangles::default());
    };
    // A face that lies exactly on the grid is hard to place, so the grid starts at an odd distance.
    let low = [low[0] - step * 1.37, low[1] - step * 1.43, low[2] - step * 1.29];
    let widest = (0..3).map(|i| high[i] - low[i]).fold(0.0, f64::max) + step;
    let cubes = ((widest / step).ceil() as i32).max(BLOCK) as u32;
    if cubes > 1500 {
        return Err("that is too fine for a model of this size".into());
    }
    let side = cubes.div_ceil(BLOCK as u32).next_power_of_two() as i32 * BLOCK;
    let mut m = Mesher {
        knobs,
        outside,
        low,
        step,
        scratch: Scratch::default(),
        out: Triangles::default(),
        cubes: HashMap::new(),
        crossed: vec![],
    };
    m.search([0; 3], side, tape);
    m.join(tape);
    Ok(m.out)
}

impl Mesher<'_> {
    fn place(&self, i: [i32; 3]) -> Vec3 {
        std::array::from_fn(|a| self.low[a] + self.step * i[a] as f64)
    }

    /// Halves a cube of `side` small cubes until it holds no surface, or is one block.
    fn search(&mut self, at: [i32; 3], side: i32, tape: &Tape) {
        let (low, high) = (self.place(at), self.place(at.map(|i| i + side)));
        let (range, tape) = region(tape, low, high, self.knobs, self.outside);
        let margin = self.step * 1e-6;
        if range.low > margin || range.high < -margin {
            return;
        }
        if side == BLOCK {
            return self.block(at, &tape);
        }
        let half = side / 2;
        for c in 0..8 {
            self.search(std::array::from_fn(|i| at[i] + ((c >> i) & 1) * half), half, &tape);
        }
    }

    fn distances(&mut self, tape: &Tape, points: &[Vec3]) -> Vec<f64> {
        let mut out = Vec::with_capacity(points.len());
        for some in points.chunks(LANES) {
            let d = tape.distances(some, self.knobs, self.outside, &mut self.scratch);
            out.extend(&d[..some.len()]);
        }
        out
    }

    fn block(&mut self, at: [i32; 3], tape: &Tape) {
        const N: usize = BLOCK as usize + 1;
        let index = |x: usize, y: usize, z: usize| x + N * (y + N * z);
        let mut points = Vec::with_capacity(N * N * N);
        for z in 0..N as i32 {
            for y in 0..N as i32 {
                for x in 0..N as i32 {
                    points.push(self.place([at[0] + x, at[1] + y, at[2] + z]));
                }
            }
        }
        let inside: Vec<bool> = self.distances(tape, &points).into_iter().map(|d| d < 0.0).collect();
        // Every crossed edge in the block, by its first corner and axis.
        let strides = [1, N, N * N];
        let mut place = vec![[u32::MAX; 3]; points.len()];
        let mut ends = Vec::new();
        for z in 0..N {
            for y in 0..N {
                for x in 0..N {
                    let a = index(x, y, z);
                    for axis in 0..3 {
                        if [x, y, z][axis] + 1 < N && inside[a] != inside[a + strides[axis]] {
                            place[a][axis] = ends.len() as u32;
                            let b = a + strides[axis];
                            // From inside to outside
                            ends.push(if inside[a] { (points[a], points[b]) } else { (points[b], points[a]) });
                            if x + 1 < N && y + 1 < N && z + 1 < N {
                                let cube = [at[0] + x as i32, at[1] + y as i32, at[2] + z as i32];
                                self.crossed.push((cube, axis, inside[a]));
                            }
                        }
                    }
                }
            }
        }
        if ends.is_empty() {
            return;
        }
        // Halve each edge until the crossing is found.
        for _ in 0..14 {
            let middles: Vec<Vec3> = ends.iter().map(|(a, b)| std::array::from_fn(|i| (a[i] + b[i]) / 2.0)).collect();
            let d = self.distances(tape, &middles);
            for ((e, m), d) in ends.iter_mut().zip(middles).zip(d) {
                if d < 0.0 { e.0 = m } else { e.1 = m }
            }
        }
        let planes: Vec<(Vec3, Vec3)> = ends
            .iter()
            .map(|(a, b)| {
                let p: Vec3 = std::array::from_fn(|i| (a[i] + b[i]) / 2.0);
                let inputs: Vec<f64> = p.iter().chain(self.knobs).copied().collect();
                let (_, d) = tape.slopes(&inputs, self.outside);
                let l = length(&d[..3]).max(1e-12);
                (p, [d[0] / l, d[1] / l, d[2] / l])
            })
            .collect();
        let start = self.out.points.len();
        for z in 0..N - 1 {
            for y in 0..N - 1 {
                for x in 0..N - 1 {
                    let corner = |c: usize| index(x + (c & 1), y + (c >> 1 & 1), z + (c >> 2));
                    let bits = (0..8).fold(0u8, |b, c| b | (inside[corner(c)] as u8) << c);
                    if bits == 0 || bits == 255 {
                        continue;
                    }
                    let (sheet, count) = sheets(bits);
                    let first = self.out.points.len() as u32;
                    let low = points[corner(0)];
                    for s in 0..count {
                        let on = (0..12).filter(|e| sheet[*e] == s as u8);
                        let planes: Vec<_> =
                            on.map(|e| planes[place[corner(EDGES[e].1)][EDGES[e].0] as usize]).collect();
                        self.out.points.push(meeting(&planes, low, self.step));
                    }
                    let cube = [at[0] + x as i32, at[1] + y as i32, at[2] + z as i32];
                    self.cubes.insert(cube, Cube { first, sheet });
                }
            }
        }
        self.settle(start, tape);
    }

    /// Planes that touch a curved surface meet a little off it. This moves the points from `start` onto the surface. At
    /// an edge a point can be off two faces, and each step puts it on one of them.
    fn settle(&mut self, start: usize, tape: &Tape) {
        let mut which: Vec<usize> = (start..self.out.points.len()).collect();
        let points = self.out.points[start..].to_vec();
        let mut before = self.distances(tape, &points);
        for _ in 0..6 {
            let mut some = which.iter().zip(&before).filter(|(_, d)| d.abs() >= self.step * 1e-7);
            let mut moved = Vec::new();
            let mut next = Vec::new();
            for (i, d) in &mut some {
                let p = self.out.points[*i];
                let inputs: Vec<f64> = p.iter().chain(self.knobs).copied().collect();
                let (_, slopes) = tape.slopes(&inputs, self.outside);
                let way = [slopes[0], slopes[1], slopes[2]];
                let by = -d / dot(way, way).max(1e-12);
                if by.abs() * length(&way) < self.step / 2.0 {
                    next.push((*i, d.abs()));
                    moved.push(along(p, way, by));
                }
            }
            if moved.is_empty() {
                return;
            }
            let after = self.distances(tape, &moved);
            (which, before) = (vec![], vec![]);
            for (((i, was), p), d) in next.into_iter().zip(moved).zip(after) {
                if d.abs() <= was * 1.000_001 {
                    self.out.points[i] = p;
                    which.push(i);
                    before.push(d);
                }
            }
        }
    }

    /// Joins the points of the four cubes around each crossed edge.
    fn join(&mut self, tape: &Tape) {
        let mut quads: Vec<[u32; 4]> = Vec::with_capacity(self.crossed.len());
        for (at, axis, starts_inside) in &self.crossed {
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            // Around the edge, anticlockwise when seen from its far end
            let around = [(0, 0), (1, 0), (1, 1), (0, 1)];
            let mut quad = [0; 4];
            let mut whole = true;
            for (i, (a, b)) in around.into_iter().enumerate() {
                let mut cube = *at;
                cube[u] -= a;
                cube[v] -= b;
                let start = (a as usize) << u | (b as usize) << v;
                let edge = EDGES.iter().position(|e| *e == (*axis, start)).unwrap();
                match self.cubes.get(&cube) {
                    Some(c) if c.sheet[edge] != u8::MAX => quad[i] = c.first + c.sheet[edge] as u32,
                    _ => whole = false,
                }
            }
            if whole {
                if !starts_inside {
                    quad.reverse();
                }
                quads.push(quad);
            }
        }
        // Of the two ways to split four points into triangles, take the one that stays closer to the surface.
        let points = &self.out.points;
        let middle = |a: u32, b: u32| {
            let (a, b) = (points[a as usize], points[b as usize]);
            std::array::from_fn(|i| (a[i] + b[i]) / 2.0)
        };
        let middles: Vec<Vec3> = quads.iter().flat_map(|q| [middle(q[0], q[2]), middle(q[1], q[3])]).collect();
        let d = self.distances(tape, &middles);
        for (q, d) in quads.iter().zip(d.as_chunks::<2>().0) {
            let [a, b, c, e] = *q;
            let two = if d[0].abs() <= d[1].abs() { [[a, b, c], [a, c, e]] } else { [[a, b, e], [b, c, e]] };
            self.out.triangles.extend(two);
        }
    }
}

/// The point that is closest to lying on all the planes, inside the cube.
fn meeting(planes: &[(Vec3, Vec3)], low: Vec3, step: f64) -> Vec3 {
    let n = planes.len() as f64;
    let middle: Vec3 = std::array::from_fn(|i| planes.iter().map(|(p, _)| p[i]).sum::<f64>() / n);
    let mut a = [[0.0; 3]; 3];
    let mut b = [0.0; 3];
    for (p, normal) in planes {
        let away = dot(*normal, sub(*p, middle));
        for i in 0..3 {
            b[i] += normal[i] * away;
            for j in 0..3 {
                a[i][j] += normal[i] * normal[j];
            }
        }
    }
    let (sizes, ways) = eigen(a);
    let most = sizes.iter().copied().fold(0.0, f64::max);
    let mut x = middle;
    for (size, way) in sizes.iter().zip(ways) {
        // Directions in which the planes say little are left alone. That is what keeps flat parts flat.
        if *size > 0.05 * most {
            x = along(x, way, dot(way, b) / size);
        }
    }
    std::array::from_fn(|i| x[i].clamp(low[i], low[i] + step))
}

/// The eigenvalues and eigenvectors of a symmetric matrix, by Jacobi's method.
fn eigen(mut a: [[f64; 3]; 3]) -> ([f64; 3], [Vec3; 3]) {
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..8 {
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            if a[p][q].abs() < 1e-14 {
                continue;
            }
            let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
            let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
            let t = if theta == 0.0 { 1.0 } else { t };
            let c = 1.0 / (t * t + 1.0).sqrt();
            let s = t * c;
            for row in &mut a {
                (row[p], row[q]) = (c * row[p] - s * row[q], s * row[p] + c * row[q]);
            }
            for k in 0..3 {
                (a[p][k], a[q][k]) = (c * a[p][k] - s * a[q][k], s * a[p][k] + c * a[q][k]);
                (v[p][k], v[q][k]) = (c * v[p][k] - s * v[q][k], s * v[p][k] + c * v[q][k]);
            }
        }
    }
    ([a[0][0], a[1][1], a[2][2]], v)
}

impl Triangles {
    pub fn size(&self) -> (Vec3, Vec3) {
        self.points.iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(l, h), p| {
            (std::array::from_fn(|i| l[i].min(p[i])), std::array::from_fn(|i| h[i].max(p[i])))
        })
    }

    pub fn volume(&self) -> f64 {
        let at = |i: u32| self.points[i as usize];
        self.triangles.iter().map(|t| dot(at(t[0]), cross(at(t[1]), at(t[2])))).sum::<f64>() / 6.0
    }

    /// A binary STL file.
    pub fn stl(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(84 + 50 * self.triangles.len());
        let mut head = b"Muru3D, millimetres".to_vec();
        head.resize(80, 0);
        out.extend(head);
        out.extend((self.triangles.len() as u32).to_le_bytes());
        for t in &self.triangles {
            let p = t.map(|i| self.points[i as usize]);
            let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
            let l = length(&n).max(1e-300);
            for v in [n.map(|x| x / l), p[0], p[1], p[2]] {
                v.iter().for_each(|x| out.extend((*x as f32).to_le_bytes()));
            }
            out.extend([0, 0]);
        }
        out
    }

    /// Moves every point.
    pub fn shift(&mut self, by: Vec3) {
        self.points.iter_mut().for_each(|p| *p = along(*p, by, 1.0));
    }
}

/// Stands parts on z = 0 in rows, with a gap between them, where a print bed is: a 3MF file says where things go. The
/// middle is at (90, 90), which is on the bed of small printers too, or further if the parts need more room.
pub fn lay_out(parts: &mut [Triangles]) {
    let sizes: Vec<(Vec3, Vec3)> = parts.iter().map(|p| p.size()).collect();
    let gap = 5.0;
    let wide = |(low, high): &(Vec3, Vec3)| [high[0] - low[0] + gap, high[1] - low[1] + gap];
    let area: f64 = sizes.iter().map(|s| wide(s).iter().product::<f64>()).sum();
    let widest = sizes.iter().map(|s| wide(s)[0]).fold(area.sqrt() * 1.2, f64::max);
    let (mut x, mut y, mut deep) = (0.0, 0.0, 0.0f64);
    let (mut right, mut back) = (0.0, 0.0);
    for (part, size) in parts.iter_mut().zip(&sizes) {
        let ([w, d], low) = (wide(size), size.0);
        if x > 0.0 && x + w > widest + 1e-9 {
            (x, y, deep) = (0.0, y + deep, 0.0);
        }
        part.shift([x - low[0], y - low[1], -low[2]]);
        x += w;
        deep = deep.max(d);
        (right, back) = (f64::max(right, x - gap), f64::max(back, y + d - gap));
    }
    let middle = |size: f64| (90.0 - size / 2.0).max(2.0);
    parts.iter_mut().for_each(|part| part.shift([middle(right), middle(back), 0.0]));
}

/// The model part of a 3MF file, with one object for each part.
pub fn model_3mf(parts: &[(String, Triangles)]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(parts.iter().map(|(_, t)| (t.points.len() + t.triangles.len()) * 48).sum());
    out += "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<model unit=\"millimeter\" xml:lang=\"en-US\" \
            xmlns=\"http://schemas.microsoft.com/3dmanufacturing/core/2015/02\">\
            <metadata name=\"Application\">Muru3D</metadata><resources>";
    for (i, (name, part)) in parts.iter().enumerate() {
        let name = name.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
        writeln!(out, "<object id=\"{}\" type=\"model\" name=\"{name}\"><mesh><vertices>", i + 1).unwrap();
        for [x, y, z] in &part.points {
            writeln!(out, "<vertex x=\"{x:.5}\" y=\"{y:.5}\" z=\"{z:.5}\"/>").unwrap();
        }
        out += "</vertices><triangles>\n";
        for [a, b, c] in &part.triangles {
            writeln!(out, "<triangle v1=\"{a}\" v2=\"{b}\" v3=\"{c}\"/>").unwrap();
        }
        out += "</triangles></mesh></object>";
    }
    out += "</resources><build>";
    (1..=parts.len()).for_each(|i| write!(out, "<item objectid=\"{i}\"/>").unwrap());
    out + "</build></model>\n"
}
