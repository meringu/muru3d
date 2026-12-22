//! Fewer triangles for the same surface: edges are collapsed while the surface moves by less than a tolerance.

use crate::mesh::Triangles;
use crate::{Vec3, along, cross, dot, length, sub};

/// The sum of the squared distances to some planes, as a function of a point: the upper half of a symmetric matrix.
#[derive(Clone, Copy, Default)]
struct Planes([f64; 10]);

impl Planes {
    fn new(n: Vec3, p: Vec3) -> Self {
        let ([a, b, c], d) = (n, -dot(n, p));
        Planes([a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d])
    }

    fn plus(self, o: Self) -> Self {
        Planes(std::array::from_fn(|i| self.0[i] + o.0[i]))
    }

    fn at(&self, [x, y, z]: Vec3) -> f64 {
        let q = &self.0;
        let sum = x * (q[0] * x + 2.0 * (q[1] * y + q[2] * z + q[3]))
            + y * (q[4] * y + 2.0 * (q[5] * z + q[6]))
            + z * (q[7] * z + 2.0 * q[8])
            + q[9];
        sum.max(0.0)
    }

    /// The point that is closest to all the planes, if there is only one.
    fn best(&self) -> Option<Vec3> {
        let q = &self.0;
        let (a, b, c) = ([q[0], q[1], q[2]], [q[1], q[4], q[5]], [q[2], q[5], q[7]]);
        let bc = cross(b, c);
        let size = dot(a, bc);
        let r = [-q[3], -q[6], -q[8]];
        (size.abs() > 1e-3).then(|| {
            let (ca, ab) = (cross(c, a), cross(a, b));
            std::array::from_fn(|i| (bc[i] * r[0] + ca[i] * r[1] + ab[i] * r[2]) / size)
        })
    }
}

struct Around {
    first: Vec<u32>,
    triangles: Vec<u32>,
}

impl Around {
    fn new(m: &Triangles) -> Self {
        let mut first = vec![0u32; m.points.len() + 1];
        m.triangles.iter().flatten().for_each(|p| first[*p as usize + 1] += 1);
        (1..first.len()).for_each(|i| first[i] += first[i - 1]);
        let mut next = first.clone();
        let mut triangles = vec![0; m.triangles.len() * 3];
        for (t, points) in m.triangles.iter().enumerate() {
            for p in points {
                triangles[next[*p as usize] as usize] = t as u32;
                next[*p as usize] += 1;
            }
        }
        Around { first, triangles }
    }

    fn of(&self, p: u32) -> &[u32] {
        &self.triangles[self.first[p as usize] as usize..self.first[p as usize + 1] as usize]
    }
}

fn across(m: &Triangles, t: [u32; 3]) -> Vec3 {
    let [a, b, c] = t.map(|i| m.points[i as usize]);
    cross(sub(b, a), sub(c, a))
}

/// Whether the triangles around `p`, without those that vanish, stay good when `p` moves.
fn stays_good(m: &Triangles, around: &[u32], p: u32, gone: u32, to: Vec3) -> bool {
    around.iter().map(|t| m.triangles[*t as usize]).filter(|t| !t.contains(&gone)).all(|t| {
        let old = across(m, t);
        let height = |[a, b, c]: [Vec3; 3]| {
            let (u, v, w) = (sub(b, a), sub(c, a), sub(c, b));
            let area = cross(u, v);
            (area, length(&area) / length(&u).max(length(&v)).max(length(&w)).max(1e-12))
        };
        let was = height(t.map(|i| m.points[i as usize])).1;
        let (new, is) = height(t.map(|i| if i == p { to } else { m.points[i as usize] }));
        // A sliver has no direction worth keeping.
        is >= was.min(2e-3) && (was < 1e-6 || dot(old, new) > 0.3 * length(&old) * length(&new))
    })
}

/// Moves no part of the surface by more than about `tolerance`.
pub fn simplify(m: &mut Triangles, tolerance: f64) {
    let mut planes = vec![Planes::default(); m.points.len()];
    for t in &m.triangles {
        let n = across(m, *t);
        let l = length(&n);
        if l > 0.0 {
            let plane = Planes::new(n.map(|x| x / l), m.points[t[0] as usize]);
            t.iter().for_each(|p| planes[*p as usize] = planes[*p as usize].plus(plane));
        }
    }
    let mut near: (Vec<u32>, Vec<u32>) = Default::default();
    for pass in 0..40 {
        let most = (tolerance * ((pass + 1) as f64 / 6.0).min(1.0)).powi(2);
        let around = Around::new(m);
        // Around a collapsed edge the lists are out of date until the next pass.
        let mut busy = vec![false; m.points.len()];
        let mut dead = vec![false; m.triangles.len()];
        let mut done = 0;
        for i in 0..m.triangles.len() {
            for side in 0..3 {
                let t = m.triangles[i];
                let (a, b) = (t[side], t[(side + 1) % 3]);
                if dead[i] || a > b || busy[a as usize] || busy[b as usize] {
                    continue;
                }
                let both = planes[a as usize].plus(planes[b as usize]);
                let (p, q) = (m.points[a as usize], m.points[b as usize]);
                let middle = along(p, sub(q, p), 0.5);
                let reach = length(&sub(q, p));
                let best = both.best().filter(|x| length(&sub(*x, middle)) < reach);
                let ways = [Some(p), Some(q), Some(middle), best];
                let choice = ways.into_iter().flatten().map(|x| (both.at(x), x)).min_by(|x, y| x.0.total_cmp(&y.0));
                let Some((_, to)) = choice.filter(|c| c.0 <= most) else { continue };
                // The two ends may only share the two points opposite the edge, or the surface would fold onto itself.
                let list = |p: u32, out: &mut Vec<u32>| {
                    out.clear();
                    out.extend(around.of(p).iter().flat_map(|t| m.triangles[*t as usize]).filter(|q| *q != p));
                    out.sort_unstable();
                    out.dedup();
                };
                list(a, &mut near.0);
                list(b, &mut near.1);
                let shared = near.0.iter().filter(|p| near.1.binary_search(p).is_ok()).count();
                let beside = around.of(a).iter().filter(|t| m.triangles[**t as usize].contains(&b)).count();
                if shared != 2
                    || beside != 2
                    || !stays_good(m, around.of(a), a, b, to)
                    || !stays_good(m, around.of(b), b, a, to)
                {
                    continue;
                }
                m.points[a as usize] = to;
                planes[a as usize] = both;
                for t in around.of(b) {
                    let t = *t as usize;
                    if m.triangles[t].contains(&a) {
                        dead[t] = true;
                    } else {
                        m.triangles[t].iter_mut().filter(|p| **p == b).for_each(|p| *p = a);
                    }
                }
                near.0.iter().chain(&near.1).for_each(|p| busy[*p as usize] = true);
                done += 1;
            }
        }
        let mut dead = dead.into_iter();
        m.triangles.retain(|_| !dead.next().unwrap());
        // Without this, later passes would go over points that nothing uses.
        let mut place = vec![u32::MAX; m.points.len()];
        let (mut points, mut kept) = (Vec::new(), Vec::new());
        for p in m.triangles.iter_mut().flatten() {
            let at = &mut place[*p as usize];
            if *at == u32::MAX {
                *at = points.len() as u32;
                points.push(m.points[*p as usize]);
                kept.push(planes[*p as usize]);
            }
            *p = *at;
        }
        (m.points, planes) = (points, kept);
        if pass >= 5 && done * 200 < m.points.len() {
            break;
        }
    }
}

impl Triangles {
    /// How many pieces aren't joined to each other. A hollow inside a piece isn't one.
    pub fn pieces(&self) -> usize {
        let mut group: Vec<u32> = (0..self.points.len() as u32).collect();
        fn root(group: &mut [u32], mut i: u32) -> u32 {
            while group[i as usize] != i {
                group[i as usize] = group[group[i as usize] as usize];
                i = group[i as usize];
            }
            i
        }
        for [a, b, c] in &self.triangles {
            for p in [b, c] {
                let (x, y) = (root(&mut group, *a), root(&mut group, *p));
                group[x as usize] = y;
            }
        }
        let mut volume = vec![0.0; self.points.len()];
        for t in &self.triangles {
            let [a, b, c] = t.map(|i| self.points[i as usize]);
            volume[root(&mut group, t[0]) as usize] += dot(a, cross(b, c));
        }
        volume.into_iter().filter(|v| *v > 0.0).count()
    }
}
