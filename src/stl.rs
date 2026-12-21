//! Reads STL files, and finds the distance from a point to their surface.

use crate::{Vec3, along, cross, dot, length, sub};
use std::collections::HashMap;

pub struct Mesh {
    points: Vec<Vec3>,
    triangles: Vec<[u32; 3]>,
    /// Which way the surface faces at each triangle, at its three edges (from corner 0, 1, 2) and at each point.
    faces: Vec<Vec3>,
    edges: Vec<[Vec3; 3]>,
    corners: Vec<Vec3>,
    tree: Vec<Node>,
    /// Half the size. The middle is at (0, 0, 0).
    pub half: Vec3,
    /// Edges that don't join exactly two triangles. A closed surface has none.
    pub open: usize,
}

struct Node {
    low: Vec3,
    high: Vec3,
    /// The first triangle and how many, or the second child and 0. The first child comes straight after its parent.
    at: u32,
    count: u32,
}

const MOST: usize = 2_000_000;

fn read(bytes: &[u8]) -> Result<Vec<[Vec3; 3]>, String> {
    let short = || "the file is cut short".to_string();
    if bytes.len() >= 84 {
        let n = u32::from_le_bytes(bytes[80..84].try_into().unwrap()) as usize;
        if n.checked_mul(50).is_some_and(|b| b + 84 == bytes.len()) || !bytes.trim_ascii_start().starts_with(b"solid") {
            if n > MOST {
                return Err(format!("it has {n} triangles, and {MOST} is the most"));
            }
            let body = bytes.get(84..84 + n * 50).ok_or_else(short)?;
            let number = |b: &[u8], i: usize| f32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as f64;
            let corner = |t: &[u8], c: usize| std::array::from_fn(|i| number(t, 12 + c * 12 + i * 4));
            return Ok(body.as_chunks::<50>().0.iter().map(|t| std::array::from_fn(|c| corner(t, c))).collect());
        }
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "this isn't an STL file")?;
    let mut words = text.split_ascii_whitespace();
    let mut points: Vec<Vec3> = Vec::new();
    while let Some(w) = words.next() {
        if w.eq_ignore_ascii_case("vertex") {
            let mut p = [0.0; 3];
            for x in &mut p {
                *x = words.next().ok_or_else(short)?.parse().map_err(|_| "a corner isn't a number")?;
            }
            points.push(p);
        }
    }
    Ok(points.as_chunks::<3>().0.to_vec())
}

impl Mesh {
    pub fn new(bytes: &[u8]) -> Result<Mesh, String> {
        let read = read(bytes)?;
        if read.iter().flatten().flatten().any(|x| !x.is_finite()) {
            return Err("a corner isn't a number".into());
        }
        // Corners in the same place are one point.
        let mut points: Vec<Vec3> = Vec::new();
        let mut places: HashMap<[u32; 3], u32> = HashMap::new();
        let mut triangles = Vec::new();
        for t in &read {
            let t = t.map(|p| {
                let key = p.map(|x| (x as f32 + 0.0).to_bits());
                *places.entry(key).or_insert_with(|| {
                    points.push(p);
                    points.len() as u32 - 1
                })
            });
            if t[0] != t[1] && t[1] != t[2] && t[2] != t[0] {
                triangles.push(t);
            }
        }
        if triangles.is_empty() {
            return Err("there are no triangles in it".into());
        }
        let (low, high) = around(points.iter().copied());
        let middle: Vec3 = std::array::from_fn(|i| (low[i] + high[i]) / 2.0);
        points.iter_mut().for_each(|p| *p = sub(*p, middle));

        let (tree, triangles) = tree(&points, triangles);
        let mut faces = Vec::with_capacity(triangles.len());
        let mut corners = vec![[0.0; 3]; points.len()];
        let mut beside: HashMap<(u32, u32), (Vec3, u32)> = HashMap::new();
        for t in &triangles {
            let p = t.map(|i| points[i as usize]);
            let face = unit(cross(sub(p[1], p[0]), sub(p[2], p[0])));
            faces.push(face);
            for c in 0..3 {
                let (a, b) = (unit(sub(p[(c + 1) % 3], p[c])), unit(sub(p[(c + 2) % 3], p[c])));
                let corner = &mut corners[t[c] as usize];
                *corner = along(*corner, face, dot(a, b).clamp(-1.0, 1.0).acos());
                let (_, n) = beside.entry(edge(t, c)).or_insert(([0.0; 3], 0));
                *n += 1;
                let sum = &mut beside.get_mut(&edge(t, c)).unwrap().0;
                *sum = along(*sum, face, 1.0);
            }
        }
        let edges = triangles.iter().map(|t| std::array::from_fn(|c| beside[&edge(t, c)].0)).collect();
        let open = beside.values().filter(|(_, n)| *n != 2).count();
        let half = std::array::from_fn(|i| (high[i] - low[i]) / 2.0);
        Ok(Mesh { points, triangles, faces, edges, corners, tree, half, open })
    }

    pub fn count(&self) -> usize {
        self.triangles.len()
    }

    /// The distance from a point, negative inside, and the direction in which it grows.
    pub fn distance(&self, p: Vec3) -> (f64, Vec3) {
        let mut best = (f64::INFINITY, [0.0; 3], [0.0; 3]);
        let mut stack = [0u32; 64];
        let mut n = 1;
        while n > 0 {
            n -= 1;
            let node = &self.tree[stack[n] as usize];
            if box_distance(node, p) >= best.0 {
                continue;
            }
            if node.count > 0 {
                for t in node.at..node.at + node.count {
                    let (c, facing) = self.closest(t as usize, p);
                    let d = sub(p, c);
                    let far = dot(d, d);
                    // At an edge two triangles are equally near, and both know which way the edge faces.
                    if far < best.0 {
                        best = (far, d, facing);
                    }
                }
            } else {
                let (a, b) = (stack[n] + 1, node.at);
                let near_a = box_distance(&self.tree[a as usize], p) < box_distance(&self.tree[b as usize], p);
                (stack[n], stack[n + 1]) = if near_a { (b, a) } else { (a, b) };
                n += 2;
            }
        }
        let far = best.0.sqrt();
        let sign = if dot(best.1, best.2) < 0.0 { -1.0 } else { 1.0 };
        let way = if far > 1e-9 { best.1.map(|x| x / far * sign) } else { unit(best.2) };
        (far * sign, way)
    }

    /// The closest point of a triangle, and which way the surface faces there.
    fn closest(&self, t: usize, p: Vec3) -> (Vec3, Vec3) {
        let ids = self.triangles[t];
        let [a, b, c] = ids.map(|i| self.points[i as usize]);
        let corner = |i: usize| self.corners[ids[i] as usize];
        let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
        let (d1, d2) = (dot(ab, ap), dot(ac, ap));
        if d1 <= 0.0 && d2 <= 0.0 {
            return (a, corner(0));
        }
        let bp = sub(p, b);
        let (d3, d4) = (dot(ab, bp), dot(ac, bp));
        if d3 >= 0.0 && d4 <= d3 {
            return (b, corner(1));
        }
        let vc = d1 * d4 - d3 * d2;
        if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
            return (along(a, ab, d1 / (d1 - d3)), self.edges[t][0]);
        }
        let cp = sub(p, c);
        let (d5, d6) = (dot(ab, cp), dot(ac, cp));
        if d6 >= 0.0 && d5 <= d6 {
            return (c, corner(2));
        }
        let vb = d5 * d2 - d1 * d6;
        if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
            return (along(a, ac, d2 / (d2 - d6)), self.edges[t][2]);
        }
        let va = d3 * d6 - d5 * d4;
        if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
            return (along(b, sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))), self.edges[t][1]);
        }
        let sum = va + vb + vc;
        (along(along(a, ab, vb / sum), ac, vc / sum), self.faces[t])
    }

    /// Distances on a grid for the graphics card: the count along each axis, the lowest corner, the step, and the
    /// distances with x changing fastest.
    pub fn grid(&self, most: usize) -> ([usize; 3], Vec3, f64, Vec<f32>) {
        let longest = self.half.iter().copied().fold(0.0, f64::max).max(1e-6) * 2.0;
        let step = longest / (most - 5) as f64;
        const BLOCK: usize = 4;
        let count = self.half.map(|h| ((h * 2.0 / step).ceil() as usize + 5).next_multiple_of(BLOCK) + 1);
        let low: Vec3 = std::array::from_fn(|i| -step * (count[i] - 1) as f64 / 2.0);
        let mut out = vec![0f32; count.iter().product()];
        let at = |i: [usize; 3]| i[0] + count[0] * (i[1] + count[1] * i[2]);
        let place = |i: [f64; 3]| std::array::from_fn(|a| low[a] + step * i[a]);
        let blocks = count.map(|c| (c - 1) / BLOCK);
        let mut seen = HashMap::new();
        for z in 0..blocks[2] {
            for y in 0..blocks[1] {
                for x in 0..blocks[0] {
                    let first = [x * BLOCK, y * BLOCK, z * BLOCK];
                    let ends: [f64; 8] = std::array::from_fn(|c| {
                        let i: [usize; 3] = std::array::from_fn(|a| first[a] + ((c >> a) & 1) * BLOCK);
                        *seen.entry(i).or_insert_with(|| self.distance(place(i.map(|n| n as f64))).0)
                    });
                    // Far from the surface, the corners of a block say enough about the rest of it.
                    let far = ends.iter().all(|d| d.abs() > step * BLOCK as f64 * 3.0);
                    for c in 0..=BLOCK {
                        for b in 0..=BLOCK {
                            for a in 0..=BLOCK {
                                let i = [first[0] + a, first[1] + b, first[2] + c];
                                let t = [a, b, c].map(|n| n as f64 / BLOCK as f64);
                                out[at(i)] = if far {
                                    (0..8)
                                        .map(|k| {
                                            let w = (0..3).map(|a| if k >> a & 1 == 1 { t[a] } else { 1.0 - t[a] });
                                            ends[k] * w.product::<f64>()
                                        })
                                        .sum::<f64>()
                                } else if [a, b, c].iter().all(|n| n % BLOCK == 0) {
                                    seen[&i]
                                } else if a == BLOCK || b == BLOCK || c == BLOCK {
                                    // The next block fills these in, unless this is the last one.
                                    let last = (0..3).any(|k| [a, b, c][k] == BLOCK && i[k] == count[k] - 1);
                                    if !last && out[at(i)] != 0.0 {
                                        continue;
                                    }
                                    self.distance(place(i.map(|n| n as f64))).0
                                } else {
                                    self.distance(place(i.map(|n| n as f64))).0
                                } as f32;
                            }
                        }
                    }
                }
            }
        }
        (count, low, step, out)
    }
}

fn unit(v: Vec3) -> Vec3 {
    let l = length(&v);
    if l > 0.0 { v.map(|x| x / l) } else { v }
}

fn edge(t: &[u32; 3], c: usize) -> (u32, u32) {
    let (a, b) = (t[c], t[(c + 1) % 3]);
    (a.min(b), a.max(b))
}

fn around(points: impl Iterator<Item = Vec3>) -> (Vec3, Vec3) {
    points.fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(l, h), p| {
        (std::array::from_fn(|i| l[i].min(p[i])), std::array::from_fn(|i| h[i].max(p[i])))
    })
}

fn box_distance(n: &Node, p: Vec3) -> f64 {
    (0..3).map(|i| (n.low[i] - p[i]).max(p[i] - n.high[i]).max(0.0).powi(2)).sum()
}

/// Sorts triangles into boxes within boxes.
fn tree(points: &[Vec3], triangles: Vec<[u32; 3]>) -> (Vec<Node>, Vec<[u32; 3]>) {
    let mut items: Vec<(Vec3, [u32; 3])> = triangles
        .into_iter()
        .map(|t| {
            let p = t.map(|i| points[i as usize]);
            (std::array::from_fn(|i| p[0][i] + p[1][i] + p[2][i]), t)
        })
        .collect();
    fn build(points: &[Vec3], items: &mut [(Vec3, [u32; 3])], first: usize, nodes: &mut Vec<Node>) {
        let (low, high) = around(items.iter().flat_map(|(_, t)| t.map(|i| points[i as usize])));
        let me = nodes.len();
        nodes.push(Node { low, high, at: first as u32, count: items.len() as u32 });
        if items.len() <= 4 {
            return;
        }
        let axis = (0..3).max_by(|a, b| (high[*a] - low[*a]).total_cmp(&(high[*b] - low[*b]))).unwrap();
        let half = items.len() / 2;
        items.select_nth_unstable_by(half, |a, b| a.0[axis].total_cmp(&b.0[axis]));
        let (a, b) = items.split_at_mut(half);
        build(points, a, first, nodes);
        nodes[me].at = nodes.len() as u32;
        nodes[me].count = 0;
        build(points, b, first + half, nodes);
    }
    let mut nodes = Vec::new();
    build(points, &mut items, 0, &mut nodes);
    (nodes, items.into_iter().map(|i| i.1).collect())
}
