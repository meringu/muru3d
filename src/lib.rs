//! The geometry of Muru3D. A model is a Murulang function that gives the distance from a point to a surface.

pub mod drag;
pub mod mesh;
mod simplify;
pub mod stl;
mod web;

pub use simplify::simplify;

use murulang::tape::Outside;

/// The library that models import as `solid.muru`.
pub const SOLID: &str = include_str!("../library/solid.muru");
/// Letters, imported as `text.muru`.
pub const TEXT: &str = include_str!("../library/text.muru");

/// The libraries, by the name that models import them by.
pub fn library(file: &str) -> Option<&'static str> {
    match file {
        "solid.muru" => Some(SOLID),
        "text.muru" => Some(TEXT),
        _ => None,
    }
}

pub type Vec3 = [f64; 3];

pub fn along(p: Vec3, d: Vec3, t: f64) -> Vec3 {
    [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t]
}

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub fn length(v: &[f64]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}

/// The meshes that a model imports, by number.
#[derive(Default)]
pub struct Meshes(pub Vec<stl::Mesh>);

impl Outside for Meshes {
    fn distance(&self, index: usize, p: Vec3) -> (f64, Vec3) {
        self.0.get(index).map_or((f64::INFINITY, [0.0; 3]), |m| m.distance(p))
    }
}
