use muru3d::drag::{movers, normal, pick, solve, way};
use muru3d::{Meshes, along};
use murulang::shape::{Shape, compile};

const MODEL: &str = include_str!("../examples/bracket.muru");

fn model() -> (Shape, Vec<f64>) {
    let shape = compile(MODEL, &|f| muru3d::library(f).map(|s| s.into())).unwrap_or_else(|e| panic!("{e:?}"));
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

#[test]
fn a_move_is_followed_the_right_way() {
    let ways = |body: &str, p: [f64; 3], guess: usize| {
        let source = format!(
            "import \"solid.muru\"\nexport shape : (f64, f64, f64) -> f64\nshape(x, y, z) =\n  p = (x, y, z)\n  {body}\n"
        );
        let shape = compile(&source, &|f| muru3d::library(f).map(|s| s.into())).unwrap_or_else(|e| panic!("{e:?}"));
        let knobs: Vec<f64> = shape.knobs.iter().map(|k| k.value).collect();
        let k = shape.knobs.iter().position(|k| k.label == ["right", "back", "up"][guess]).unwrap();
        way(&shape, &knobs, &Meshes::default(), k, p, std::array::from_fn(|i| (i == guess) as u8 as f64), 60.0)
    };
    let near = |a: [f64; 3], b: [f64; 3]| assert!((0..3).all(|i| (a[i] - b[i]).abs() < 0.05), "{a:?}, not {b:?}");
    let ball = "solid.box(p, (80, 60, 4)) |> solid.join(solid.sphere(solid.move(p, (20, 5, 6)), 8))";
    (0..3).for_each(|i| near(ways(ball, [20.0, 5.0, 14.0], i), std::array::from_fn(|j| (i == j) as u8 as f64)));
    // The mirror image goes the other way, also where the surface faces another direction.
    let holes =
        "solid.box(p, (80, 60, 8)) |> solid.cut(solid.cylinder(solid.move(solid.mirror_x(p), (25, 0, 0)), 4, 20))";
    near(ways(holes, [-25.0, 4.0, 0.0], 0), [-1.0, 0.0, 0.0]);
    near(ways(holes, [25.0, 4.0, 0.0], 0), [1.0, 0.0, 0.0]);
    // Something turned moves along its own axes.
    let turned = "solid.box(solid.move(solid.turn_z(p, 90), (20, 0, 0)), (10, 8, 6))";
    near(ways(turned, [0.0, 20.0, 3.0], 0), [0.0, 1.0, 0.0]);
}
