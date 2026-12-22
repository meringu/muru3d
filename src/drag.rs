//! Picking and dragging: which numbers in the source move this piece of surface, and what should they be?

use crate::{Vec3, along, cross, dot, length};
use murulang::shape::Shape;
use murulang::tape::Outside;

/// Where a ray from `eye` first meets the surface. `ray` has length 1. None if it starts inside the shape.
pub fn pick(shape: &Shape, knobs: &[f64], outside: &dyn Outside, eye: Vec3, ray: Vec3, far: f64) -> Option<Vec3> {
    let mut t = 0.0;
    for _ in 0..400 {
        let p = along(eye, ray, t);
        let gap = shape.distance(p, knobs, outside);
        if gap.abs() < 1e-6 * far {
            return Some(p);
        }
        if t == 0.0 && gap < 0.0 {
            return None;
        }
        t += gap * 0.9;
        if t > far || !t.is_finite() {
            return None;
        }
    }
    None
}

/// How thick the shape is below a point on its surface that faces `out`. None if it is thicker than `far`.
pub fn thickness(shape: &Shape, knobs: &[f64], outside: &dyn Outside, p: Vec3, out: Vec3, far: f64) -> Option<f64> {
    let small = 1e-5 * far;
    let mut t = 10.0 * small;
    for _ in 0..2000 {
        let gap = -shape.distance(along(p, out, -t), knobs, outside);
        if gap < small {
            return Some(t + gap);
        }
        t += gap * 0.9;
        if t > far || !t.is_finite() {
            return None;
        }
    }
    None
}

/// The direction the surface faces at a point on it.
pub fn normal(shape: &Shape, knobs: &[f64], outside: &dyn Outside, p: Vec3) -> Vec3 {
    let (_, d) = shape.slopes(p, knobs, outside);
    let n = length(&d[..3]).max(1e-12);
    [d[0] / n, d[1] / n, d[2] / n]
}

/// The knobs that move the surface at `p`, best first: (knob, how far the surface moves outward when it grows by 1).
pub fn movers(shape: &Shape, knobs: &[f64], outside: &dyn Outside, p: Vec3) -> Vec<(usize, f64)> {
    let (_, d) = shape.slopes(p, knobs, outside);
    let n = length(&d[..3]).max(1e-12);
    let mut found: Vec<(usize, f64)> = (0..knobs.len()).map(|k| (k, -d[3 + k] / n)).collect();
    found.retain(|(_, speed)| speed.abs() > 1e-3);
    // Numbers that hardly move the surface are poor handles. Among the others the last one written wins: sizes are
    // written after positions, so pulling the wall of a hole makes the hole wider.
    let weak = |speed: f64| speed.abs() < 0.2;
    found.sort_by(|a, b| {
        let by_speed = b.1.abs().total_cmp(&a.1.abs());
        let by_place = shape.knobs[b.0].span.start.cmp(&shape.knobs[a.0].span.start);
        weak(a.1).cmp(&weak(b.1)).then(if weak(a.1) { by_speed } else { by_place })
    });
    found
}

/// The way the shape around `p` goes when knob `k` grows by 1, if the knob moves it without changing it. Points around `p`
/// tell: there the distance changes by the slope against that way. Where they leave it open, it is `guess`.
pub fn way(shape: &Shape, knobs: &[f64], outside: &dyn Outside, k: usize, p: Vec3, guess: Vec3, size: f64) -> Vec3 {
    let mut m = [[0.0; 3]; 3];
    let mut v = [0.0; 3];
    let mut add = |w: f64, g: Vec3, value: f64| {
        for i in 0..3 {
            v[i] += w * g[i] * value;
            (0..3).for_each(|j| m[i][j] += w * g[i] * g[j]);
        }
    };
    for (i, g) in guess.into_iter().enumerate() {
        add(1e-6, std::array::from_fn(|j| (i == j) as u8 as f64), g);
    }
    for step in 0..7 {
        let r = size * 0.005 * 2f64.powi(step);
        for i in 0..27 {
            let d = [i % 3, i / 3 % 3, i / 9].map(|c| c as f64 - 1.0);
            let (_, slopes) = shape.slopes(along(p, d, r), knobs, outside);
            if slopes[3 + k].abs() > 1e-6 && slopes.iter().all(|s| s.is_finite()) {
                // Close points count for more: further away there may be a mirror image.
                add(4f64.powi(-step), [slopes[0], slopes[1], slopes[2]], -slopes[3 + k]);
            }
        }
    }
    let rows = [cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1])];
    let size = dot(m[0], rows[0]);
    std::array::from_fn(|i| (0..3).map(|j| rows[j][i] * v[j]).sum::<f64>() / size)
}

/// The value of knob `k` that puts the surface at `target`, close to its present value. None if there isn't one.
pub fn solve(shape: &Shape, knobs: &[f64], outside: &dyn Outside, k: usize, target: Vec3, scale: f64) -> Option<f64> {
    let mut knobs = knobs.to_vec();
    let (mut gap, mut d) = shape.slopes(target, &knobs, outside);
    for _ in 0..40 {
        if gap.abs() < 1e-9 * scale {
            return Some(knobs[k]);
        }
        let slope = d[3 + k];
        if slope.abs() < 1e-6 {
            return None;
        }
        // Newton's method, taking shorter steps while a step makes things worse.
        let (start, mut step) = (knobs[k], -gap / slope);
        loop {
            knobs[k] = start + step;
            let (g, s) = shape.slopes(target, &knobs, outside);
            if g.abs() < gap.abs() {
                (gap, d) = (g, s);
                break;
            }
            step /= 2.0;
            if step.abs() < 1e-12 * scale {
                return None;
            }
        }
    }
    (gap.abs() < 1e-5 * scale).then_some(knobs[k])
}
