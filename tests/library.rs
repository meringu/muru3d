//! The libraries that models import.

use murulang::shape::{Shape, compile};
use murulang::tape::Nothing;

/// Models that use every function of `solid`, one at a time.
const SOLIDS: &[&str] = &[
    "solid.sphere(p, 9)",
    "solid.box(p, (12, 8, 5))",
    "solid.rounded_box(p, (12, 8, 5), 2)",
    "solid.cylinder(p, 6, 9)",
    "solid.plate(p, (14, 10, 6), 3)",
    "solid.extrude(solid.rectangle((x, y), (9, 5)), z, 6)\n    |> solid.join(text.letters(solid.stand(p), \"L\", 8, 1.5, 9))",
    "solid.cone(p, 8, 3, 10)",
    "solid.cone(p, 0, 7, 6)",
    "solid.capsule(p, 3, 14)",
    "solid.hexagon(p, 10, 6)",
    "solid.torus(p, 8, 2)",
    "solid.box(solid.turn_x(p, 30), (12, 8, 5))",
    "solid.box(solid.turn_y(p, 30), (12, 8, 5))",
    "solid.box(solid.turn_z(p, 30), (12, 8, 5))",
    "solid.cylinder(solid.along_x(p), 3, 12)",
    "solid.cylinder(solid.along_y(p), 3, 12)",
    "solid.sphere(solid.move(solid.around(p, 5), (8, 0, 0)), 3)",
    "solid.sphere(solid.row_x(p, 3, 7), 3)",
    "solid.sphere(solid.row_y(p, 2, 7), 3)",
    "solid.sphere(solid.move(solid.mirror_x(solid.mirror_y(solid.mirror_z(p))), (5, 5, 5)), 3)",
    "solid.join(solid.sphere(p, 4), solid.overlap(solid.sphere(p, 9), solid.box(p, (30, 3, 3))))",
    "solid.blend(solid.sphere(p, 5), solid.box(p, (18, 4, 4)), 3)",
    "solid.blend_cut(solid.sphere(p, 9), solid.cylinder(p, 3, 30), 2)",
    "solid.rounded_cylinder(p, 6, 9, 2)",
    "solid.tube(p, 8, 2, 9)",
    "solid.chamfered_box(p, (14, 10, 8), 2)",
    "solid.slot(p, 16, 3, 8)",
    "solid.thread(p, 6, 3, 14)",
    "solid.screw_hole(p, 2, 4, 9)",
    "solid.insert_hole(p, 3, 8)",
    "solid.extrude(solid.circle((x, y), 5), z, 6)",
    "solid.extrude(solid.rectangle((x, y), (9, 5)), z, 6)",
    "solid.extrude(solid.polygon((x, y), [(-8, -5), (8, -5), (2, 0), (6, 9), (-7, 4)]), z, 8)",
    "solid.polygon(solid.spin(p), [(4, -6), (9, -6), (6, 0), (7, 6), (4, 6)])",
    "solid.chamfer(solid.sphere(p, 5), solid.box(p, (18, 4, 4)), 2)",
    "solid.chamfer_cut(solid.sphere(p, 9), solid.cylinder(p, 3, 30), 1)",
    "text.letters(p, \"Ab3\", 8, 1.5, 4)",
    "solid.grow(solid.hollow(solid.box(p, (12, 12, 12)), 1), 0.5)",
];

fn solid(body: &str) -> Shape {
    let source = format!(
        "import \"solid.muru\"\nimport \"text.muru\"\nexport shape : (f64, f64, f64) -> f64\nshape(x, y, z) =\n  \
         p = (x, y, z)\n  {body}\n"
    );
    compile(&source, &|f| muru3d::library(f).map(|s| s.into())).unwrap_or_else(|e| panic!("{body}: {e:?}"))
}

fn values(s: &Shape) -> Vec<f64> {
    s.knobs.iter().map(|k| k.value).collect()
}

/// The same scattered points every time, up to 12 from the middle.
fn scattered(n: usize) -> Vec<[f64; 3]> {
    let mut seed = 7u64;
    let mut next = || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 40) as f64 / (1u64 << 24) as f64 * 24.0 - 12.0
    };
    (0..n).map(|_| [next(), next(), next()]).collect()
}

#[test]
fn solids_are_never_further_than_they_say() {
    for body in SOLIDS {
        let s = solid(body);
        let k = values(&s);
        let points = scattered(400);
        let d: Vec<f64> = points.iter().map(|p| s.distance(*p, &k, &Nothing)).collect();
        assert!(d.iter().any(|d| *d < 0.0) && d.iter().any(|d| *d > 0.0), "{body}");
        for (p, a) in points.iter().zip(&d) {
            for (q, b) in points.iter().zip(&d) {
                let apart = (0..3).map(|i| (p[i] - q[i]).powi(2)).sum::<f64>().sqrt();
                // A smooth join bends space a little.
                let slack = if body.contains("thread") { 2.5 } else { 0.0 };
                assert!((a - b).abs() <= apart * 1.001 + 1e-9 + slack, "{body} at {p:?} and {q:?}: {a} and {b}");
            }
        }
    }
}

#[test]
fn distances_of_simple_solids_are_right() {
    let at = |body: &str, p: [f64; 3]| {
        let s = solid(body);
        s.distance(p, &values(&s), &Nothing)
    };
    let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a}, not {b}");
    near(at("solid.cone(p, 8, 3, 10)", [0.0, 0.0, 7.0]), 2.0);
    near(at("solid.cone(p, 8, 3, 10)", [10.0, 0.0, -5.0]), 2.0);
    near(at("solid.cone(p, 8, 3, 10)", [0.0, 0.0, -4.0]), -1.0);
    near(at("solid.capsule(p, 3, 14)", [0.0, 0.0, 9.0]), 2.0);
    near(at("solid.hexagon(p, 10, 6)", [7.0, 0.0, 0.0]), 2.0);
    near(at("solid.hexagon(p, 10, 6)", [0.0, 0.0, 2.0]), -1.0);
    // Turning is anticlockwise, seen from the end of the axis.
    near(at("solid.sphere(solid.move(solid.turn_z(p, 90), (5, 0, 0)), 1)", [0.0, 5.0, 0.0]), -1.0);
    near(at("solid.sphere(solid.move(solid.turn_x(p, 90), (0, 5, 0)), 1)", [0.0, 0.0, 5.0]), -1.0);
    near(at("solid.sphere(solid.move(solid.turn_y(p, 90), (0, 0, 5)), 1)", [5.0, 0.0, 0.0]), -1.0);
}

#[test]
fn outlines_and_letters_are_where_they_should_be() {
    let at = |body: &str, p: [f64; 3]| {
        let s = solid(body);
        s.distance(p, &values(&s), &Nothing)
    };
    let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a}, not {b}");
    let corner = "solid.extrude(solid.polygon((x, y), [(0, 0), (20, 0), (20, 5), (5, 5), (5, 20), (0, 20)]), z, 10)";
    near(at(corner, [10.0, 2.0, 0.0]), -2.0);
    near(at(corner, [10.0, 10.0, 0.0]), 5.0);
    near(at(corner, [-3.0, 10.0, 0.0]), 3.0);
    near(at(corner, [2.0, 10.0, 9.0]), 4.0);
    // Standing up, an L is read from the front.
    let standing = "text.letters(solid.stand(p), \"L\", 13, 1, 2)";
    near(at(standing, [-4.0, 0.0, 0.0]), -0.5);
    assert!(at(standing, [0.0, 0.0, -6.0]) < 0.0 && at(standing, [0.0, 0.0, 6.0]) > 0.0);
    // An L: its upright stroke is on the left and its foot at the bottom.
    let l = "text.letters(p, \"L\", 13, 1, 2)";
    near(at(l, [-4.0, 0.0, 0.0]), -0.5);
    near(at(l, [0.0, -6.0, 0.0]), -0.5);
    assert!(at(l, [2.0, 3.0, 0.0]) > 3.0);
    // Every letter has strokes.
    for c in ('A'..='Z').chain('0'..='9').chain(".,:-+/!?()='#*_&".chars()) {
        let s = solid(&format!("text.letters(p, \"{c}\", 13, 1, 2)"));
        assert!(s.tape.len() > 25, "{c}");
    }
}

#[test]
fn a_bolt_fits_its_nut() {
    let gap = solid("solid.overlap(solid.thread(p, 5, 1.5, 20), -solid.thread(p, 5.2, 1.5, 20))");
    let k = values(&gap);
    // Nowhere is the bolt outside the hole, apart from the two ends that they share.
    for i in 0..4000 {
        let f = i as f64;
        let p = [(f * 0.731) % 12.0 - 6.0, (f * 1.117) % 12.0 - 6.0, (f * 0.337) % 18.0 - 9.0];
        assert!(gap.distance(p, &k, &Nothing) > 0.0, "{p:?}");
    }
}
