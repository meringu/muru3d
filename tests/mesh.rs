//! Meshes of real models: closed, the right size, and sharp.

use muru3d::mesh::{Triangles, bounds, lay_out, triangles};
use muru3d::stl::Mesh;
use muru3d::{Meshes, length, simplify, sub};
use murulang::shape::{self, Shape};
use murulang::tape::outside_module;
use std::collections::HashMap;

/// The libraries, and the files in `examples`
fn file(name: &str) -> Option<Vec<u8>> {
    if name.ends_with(".stl") {
        return Some(outside_module(0));
    }
    muru3d::library(name).map(|s| s.into()).or_else(|| std::fs::read(format!("examples/{name}")).ok())
}

fn compile(source: &str) -> (Shape, Vec<f64>) {
    let shape = shape::compile(source, &file).unwrap_or_else(|e| panic!("{e:?}"));
    let knobs = shape.knobs.iter().map(|k| k.value).collect();
    (shape, knobs)
}

fn solid(body: &str) -> (Shape, Vec<f64>) {
    compile(&format!("import \"solid.muru\"\nexport shape : ((f64, f64, f64)) -> f64\nshape(p) = {body}\n"))
}

fn make(body: &str, step: f64) -> Triangles {
    let (s, k) = solid(body);
    triangles(&s.tape, &k, &Meshes::default(), step).unwrap()
}

/// Every edge joins triangles in pairs that agree on which side is out. Now and then two pairs share an edge.
fn closed(t: &Triangles) -> bool {
    let mut edges: HashMap<(u32, u32), i32> = HashMap::new();
    for [a, b, c] in &t.triangles {
        for (a, b) in [(a, b), (b, c), (c, a)] {
            *edges.entry((*a, *b)).or_default() += 1;
        }
    }
    let shared = edges.values().filter(|n| **n > 1).count();
    shared * 1000 <= edges.len() && edges.iter().all(|((a, b), n)| edges.get(&(*b, *a)) == Some(n))
}

fn near(a: f64, b: f64, by: f64) {
    assert!((a - b).abs() <= by, "{a}, not {b}");
}

#[test]
fn a_box_is_exact() {
    let t = make("solid.box(solid.turn_z(solid.move(p, (3, -4, 5)), 0), (20, 10, 6))", 0.7);
    assert!(closed(&t));
    let (low, high) = t.size();
    for (got, want) in low.iter().chain(&high).zip([-7.0, -9.0, 2.0, 13.0, 1.0, 8.0]) {
        near(*got, want, 1e-3);
    }
    near(t.volume(), 1200.0, 0.5);
}

#[test]
fn a_turned_box_keeps_its_corners() {
    let t = make("solid.box(solid.turn_x(solid.turn_z(p, 30), 20), (20, 10, 6))", 0.5);
    assert!(closed(&t));
    near(t.volume(), 1200.0, 3.0);
    let furthest = t.points.iter().map(|p| length(p)).fold(0.0, f64::max);
    near(furthest, length(&[10.0, 5.0, 3.0]), 0.02);
}

#[test]
fn round_things_have_the_right_volume() {
    use std::f64::consts::PI;
    near(make("solid.sphere(p, 10)", 0.5).volume(), 4.0 / 3.0 * PI * 1000.0, 15.0);
    near(make("solid.cylinder(p, 5, 20)", 0.4).volume(), PI * 500.0, 5.0);
    near(make("solid.cone(p, 6, 0, 9)", 0.3).volume(), PI * 36.0 * 3.0, 3.0);
    let tube = make("solid.cut(solid.cylinder(p, 8, 10), solid.cylinder(p, 5, 20))", 0.4);
    assert!(closed(&tube));
    near(tube.volume(), PI * 39.0 * 10.0, 6.0);
}

#[test]
fn bounds_hold_the_model_and_little_else() {
    let (s, k) = solid("solid.sphere(solid.move(p, (300, 0, -40)), 7)");
    let (low, high) = bounds(&s.tape, &k, &Meshes::default()).unwrap().unwrap();
    for (i, middle) in [300.0, 0.0, -40.0].into_iter().enumerate() {
        assert!(low[i] <= middle - 7.0 && low[i] > middle - 9.0, "{low:?}");
        assert!(high[i] >= middle + 7.0 && high[i] < middle + 9.0, "{high:?}");
    }
}

#[test]
fn says_when_there_is_no_end_or_nothing_there() {
    let (s, k) = solid("-solid.sphere(p, 5)");
    assert!(bounds(&s.tape, &k, &Meshes::default()).unwrap_err().contains("doesn't end"));
    let (s, k) = solid("solid.overlap(solid.sphere(p, 5), solid.sphere(solid.move(p, (20, 0, 0)), 5))");
    assert!(bounds(&s.tape, &k, &Meshes::default()).unwrap().is_none());
    assert!(
        make("solid.overlap(solid.sphere(p, 5), solid.sphere(solid.move(p, (20, 0, 0)), 5))", 1.0).points.is_empty()
    );
}

#[test]
fn every_example_makes_a_closed_mesh() {
    let stl = Mesh::new(&std::fs::read("examples/rook.stl").unwrap()).unwrap();
    let meshes = Meshes(vec![stl]);
    for file in std::fs::read_dir("examples").unwrap() {
        let path = file.unwrap().path();
        if path.extension().unwrap() != "muru" {
            continue;
        }
        let (s, k) = compile(&std::fs::read_to_string(&path).unwrap());
        let (low, high) = bounds(&s.tape, &k, &meshes).unwrap_or_else(|e| panic!("{path:?}: {e}")).unwrap();
        let widest = (0..3).map(|i| high[i] - low[i]).fold(0.0, f64::max);
        let t = triangles(&s.tape, &k, &meshes, widest / 90.0).unwrap();
        assert!(t.triangles.len() > 1000 && closed(&t), "{path:?}");
        assert!(t.volume() > 0.0, "{path:?}");
        // Points lie on the surface, apart from a few where a cube holds more detail than one point can show.
        let off = t.points.iter().filter(|p| s.distance(**p, &k, &meshes).abs() > widest / 90.0 * 0.2).count();
        assert!(off * 50 < t.points.len(), "{path:?}: {off} of {}", t.points.len());

        let mut small = triangles(&s.tape, &k, &meshes, widest / 90.0).unwrap();
        let start = std::time::Instant::now();
        simplify(&mut small, widest / 90.0 * 0.06);
        println!(
            "{path:?} {:?} pieces {} triangles {} to {} in {:?}, {} operations",
            t.size(),
            t.pieces(),
            t.triangles.len(),
            small.triangles.len(),
            start.elapsed(),
            s.tape.len()
        );
        assert!(closed(&small), "{path:?}");
        assert!(small.triangles.len() * 10 < t.triangles.len() * 8, "{path:?}");
        near(small.volume() / t.volume(), 1.0, 0.002);
        let expected = if ["bolt", "box", "gears"].iter().any(|n| path.file_stem().unwrap() == *n) { 2 } else { 1 };
        assert_eq!((t.pieces(), small.pieces()), (expected, expected), "{path:?}");
    }
}

#[test]
fn an_exported_stl_reads_back_as_the_same_shape() {
    let body = "solid.cut(solid.box(p, (20, 10, 6)), solid.cylinder(p, 3, 10))";
    let (s, k) = solid(body);
    let bytes = make(body, 0.4).stl();
    let m = Mesh::new(&bytes).unwrap();
    assert_eq!(m.open, 0);
    near(m.half[0], 10.0, 0.01);
    for i in 0..500 {
        let f = i as f64;
        let p = [(f * 7.31) % 30.0 - 15.0, (f * 3.17) % 16.0 - 8.0, (f * 1.37) % 10.0 - 5.0];
        let (d, way) = m.distance(p);
        near(length(&way), 1.0, 1e-6);
        let want = s.distance(p, &k, &Meshes::default());
        assert_eq!(d < 0.0, want < 0.0, "{p:?}: {d} and {want}");
        // Outside, `cut` gives a lower bound. Inside and near the surface they agree.
        if want.abs() < 1.0 && d.abs() < 1.0 {
            near(d, want, 0.45);
        }
    }
}

#[test]
fn reads_text_stl_and_reports_holes() {
    let text = "solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 4 0 0\nvertex 0 2 0\nendloop\nendfacet\nendsolid";
    let m = Mesh::new(text.as_bytes()).unwrap();
    assert_eq!((m.count(), m.open, m.half), (1, 3, [2.0, 1.0, 0.0]));
    assert!(Mesh::new(b"not an stl").err().unwrap().contains("no triangles"));
    assert!(Mesh::new(&[0xff; 200]).is_err());
}

#[test]
fn the_grid_matches_the_distances() {
    let m = Mesh::new(&make("solid.cylinder(p, 8, 20)", 0.5).stl()).unwrap();
    let (count, low, step, d) = m.grid(48);
    assert_eq!(d.len(), count.iter().product::<usize>());
    for (i, got) in d.iter().enumerate().step_by(37) {
        let at = [i % count[0], i / count[0] % count[1], i / count[0] / count[1]];
        let p = std::array::from_fn(|a| low[a] + step * at[a] as f64);
        near(*got as f64, m.distance(p).0, step * 0.75);
    }
    assert!(sub(low, m.half.map(|h| -h)).iter().all(|x| *x < 0.0));
}

#[test]
fn rounded_shapes_have_the_right_size() {
    let (low, high) = make("solid.rounded_box(p, (70, 32, 6), 2)", 0.7).size();
    for (i, size) in [70.0, 32.0, 6.0].into_iter().enumerate() {
        near(high[i] - low[i], size, 0.01);
    }
}

#[test]
fn a_box_needs_few_triangles() {
    let mut t = make("solid.box(solid.turn_z(p, 20), (30, 20, 10))", 0.5);
    simplify(&mut t, 0.03);
    assert!(t.triangles.len() < 400, "{}", t.triangles.len());
    near(t.volume(), 6000.0, 1.0);
    assert!(closed(&t));
}

#[test]
fn a_hollow_is_not_a_piece() {
    assert_eq!(make("solid.hollow(solid.sphere(p, 10), 1)", 0.5).pieces(), 1);
    assert_eq!(make("solid.join(solid.sphere(p, 4), solid.sphere(solid.move(p, (20, 0, 0)), 4))", 0.5).pieces(), 2);
}

#[test]
fn exported_parts_stand_on_the_bed_and_apart() {
    let sizes = |n: usize| {
        let mut parts: Vec<_> =
            (0..n).map(|_| make("solid.box(solid.move(p, (50, -30, 4)), (40, 20, 10))", 2.0)).collect();
        lay_out(&mut parts);
        parts.iter().map(|p| p.size()).collect::<Vec<_>>()
    };
    let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-3, "{a}, not {b}");
    let (low, high) = sizes(1)[0];
    for (a, b) in [(low[0], 70.0), (high[0], 110.0), (low[1], 80.0), (high[1], 100.0), (low[2], 0.0)] {
        near(a, b);
    }
    let many = sizes(9);
    for (i, a) in many.iter().enumerate() {
        assert!(a.0.iter().all(|c| *c > -1e-9), "{a:?} is on the bed");
        for b in &many[..i] {
            let apart = (0..2).any(|k| a.0[k] > b.1[k] + 4.9 || b.0[k] > a.1[k] + 4.9);
            assert!(apart, "{a:?} and {b:?}");
        }
    }
}
