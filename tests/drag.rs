use muru3d::drag::{movers, normal, pick, solve};
use muru3d::{Meshes, along};
use murulang::shape::{Files, Shape, compile};

struct Alone;

impl Files for Alone {
    fn module(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
    fn source(&self, _: &str) -> Option<String> {
        None
    }
}

const MODEL: &str = include_str!("../examples/bracket.muru");

fn model() -> (Shape, Vec<f64>) {
    let shape = compile(MODEL, &Alone).unwrap_or_else(|e| panic!("{e:?}"));
    let knobs = shape.knobs.iter().map(|k| k.value).collect();
    (shape, knobs)
}

/// Pulls the surface under a ray by `by`, with the first choice of knob. Returns its old text and its new value.
fn pull(eye: [f64; 3], ray: [f64; 3], by: f64) -> (String, f64) {
    let (shape, mut knobs) = model();
    let p = pick(&shape, &knobs, &Meshes::default(), eye, ray, 1000.0).expect("a surface");
    let k = movers(&shape, &knobs, &Meshes::default(), p)[0].0;
    let target = along(p, normal(&shape, &knobs, &Meshes::default(), p), by);
    knobs[k] = solve(&shape, &knobs, &Meshes::default(), k, target, 100.0).expect("a value");
    assert!(shape.distance(target, &knobs, &Meshes::default()).abs() < 1e-3, "the surface follows the pointer");
    let span = shape.knobs[k].span;
    (MODEL[span.start..span.end].to_string(), knobs[k])
}

fn near(got: (String, f64), text: &str, value: f64) {
    assert!(got.0 == text && (got.1 - value).abs() < 1e-3, "{got:?}, not {text} to {value}");
}

#[test]
fn pulling_a_face_changes_that_size() {
    // The end of the 70 mm plate. It is centred, so both ends move.
    near(pull([200.0, 0.0, 0.0], [-1.0, 0.0, 0.0], 5.0), "70", 80.0);
    // The top of the post
    near(pull([0.0, 6.5, 200.0], [0.0, 0.0, -1.0], 3.0), "24", 30.0);
}

#[test]
fn pulling_the_wall_of_a_hole_changes_the_hole() {
    // Inward, so the hole gets smaller
    near(pull([25.0, 0.0, 0.0], [1.0, 0.0, 0.0], 1.0), "3.5", 2.5);
    near(pull([25.0, 0.0, 0.0], [1.0, 0.0, 0.0], -1.0), "3.5", 4.5);
}

#[test]
fn gives_up_when_no_value_works() {
    let (shape, knobs) = model();
    let p = pick(&shape, &knobs, &Meshes::default(), [200.0, 0.0, 0.0], [-1.0, 0.0, 0.0], 1000.0).unwrap();
    let post = shape.knobs.iter().position(|k| k.value == 24.0).unwrap();
    assert_eq!(solve(&shape, &knobs, &Meshes::default(), post, along(p, [1.0, 0.0, 0.0], 5.0), 100.0), None);
}
