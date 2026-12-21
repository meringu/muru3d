//! The interface for the page. Numbers go in and out through `BUFFER`; text and files through `DATA`.

use crate::drag::{movers, normal, pick, solve};
use crate::stl::Mesh;
use crate::{Meshes, mesh};
use murulang::diag::Diag;
use murulang::shape::{self, Files, Shape};
use murulang::tape::outside_module;
use std::cell::RefCell;
use std::collections::BTreeMap;

#[derive(Default)]
struct State {
    sources: BTreeMap<String, String>,
    /// The names of `meshes`, in the same order.
    names: Vec<String>,
    meshes: Meshes,
    shape: Option<Shape>,
    knobs: Vec<f64>,
    made: mesh::Triangles,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
    static DATA: RefCell<Vec<u8>> = const { RefCell::new(vec![]) };
}

const ROOM: usize = 4096;
static mut BUFFER: [f64; ROOM] = [0.0; ROOM];

#[unsafe(no_mangle)]
pub extern "C" fn buffer() -> *mut f64 {
    &raw mut BUFFER as *mut f64
}

fn read<const N: usize>(at: usize) -> [f64; N] {
    std::array::from_fn(|i| unsafe { *buffer().add(at + i) })
}

fn write(at: usize, values: &[f64]) {
    assert!(at + values.len() <= ROOM);
    values.iter().enumerate().for_each(|(i, v)| unsafe { *buffer().add(at + i) = *v });
}

/// Room for `n` bytes, until the next call that uses it.
#[unsafe(no_mangle)]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    DATA.with_borrow_mut(|d| {
        *d = vec![0; n];
        d.as_mut_ptr()
    })
}

fn text(from: usize, to: usize) -> String {
    DATA.with_borrow(|d| String::from_utf8_lossy(&d[from..to]).into_owned())
}

/// Puts bytes where the page can read them, and returns how many.
fn give(bytes: Vec<u8>) -> usize {
    DATA.with_borrow_mut(|d| {
        *d = bytes;
        d.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn data() -> *const u8 {
    DATA.with_borrow(|d| d.as_ptr())
}

/// The data is a file name of `name` bytes, then the file. Gives JSON about an STL file.
#[unsafe(no_mangle)]
pub extern "C" fn set_file(name: usize, n: usize) -> usize {
    let file = text(0, name);
    if !file.ends_with(".stl") {
        STATE.with_borrow_mut(|s| s.sources.insert(file, text(name, n)));
        return give(b"{\"ok\":true}".to_vec());
    }
    let mesh = DATA.with_borrow(|d| Mesh::new(&d[name..n]));
    let json = match mesh {
        Ok(mesh) => {
            let [x, y, z] = mesh.half.map(|h| h * 2.0);
            let json =
                format!("{{\"ok\":true,\"triangles\":{},\"open\":{},\"size\":[{x},{y},{z}]}}", mesh.count(), mesh.open);
            STATE.with_borrow_mut(|s| match s.names.iter().position(|n| *n == file) {
                Some(i) => s.meshes.0[i] = mesh,
                None => {
                    s.names.push(file);
                    s.meshes.0.push(mesh);
                }
            });
            json
        }
        Err(e) => format!("{{\"ok\":false,\"error\":{}}}", quote(&e)),
    };
    give(json.into_bytes())
}

/// Forgets every file.
#[unsafe(no_mangle)]
pub extern "C" fn clear() {
    STATE.with_borrow_mut(|s| *s = State::default());
}

/// Modules made from the other files. `above` is the files that are being compiled now.
struct Project<'a> {
    state: &'a State,
    above: Vec<&'a str>,
}

impl Files for Project<'_> {
    fn module(&self, file: &str) -> Option<Vec<u8>> {
        if let Some(i) = self.state.names.iter().position(|n| n == file) {
            return Some(outside_module(i as u32));
        }
        let name = file.strip_suffix(".wasm")?;
        let (key, source) = self.state.sources.get_key_value(&format!("{name}.muru"))?;
        if self.above.contains(&key.as_str()) {
            return None;
        }
        let above = self.above.iter().copied().chain([key.as_str()]).collect();
        let below = Project { state: self.state, above };
        Some(murulang::compile(source, &|f| below.module(f)).ok()?.wasm)
    }

    fn source(&self, file: &str) -> Option<String> {
        self.state.sources.get(&format!("{}.muru", file.strip_suffix(".wasm")?)).cloned()
    }
}

/// Compiles the file named in the data, and gives JSON. After an error the last good shape stays.
#[unsafe(no_mangle)]
pub extern "C" fn compile(n: usize) -> usize {
    let name = text(0, n);
    STATE.with_borrow_mut(|s| {
        let Some(source) = s.sources.get(&name).cloned() else {
            return give(b"{\"ok\":false,\"errors\":[]}".to_vec());
        };
        let result = shape::compile(&source, &Project { state: s, above: vec![&name] });
        let json = match result.and_then(|shape| {
            let glsl = shape.tape.glsl().map_err(|e| vec![Diag::error(Default::default(), e)])?;
            Ok((describe(&source, &shape, &glsl, &s.names), shape))
        }) {
            Ok((json, shape)) => {
                s.knobs = shape.knobs.iter().map(|k| k.value).collect();
                s.shape = Some(shape);
                json
            }
            Err(e) => format!("{{\"ok\":false,\"errors\":[{}]}}", errors(&source, &e)),
        };
        give(json.into_bytes())
    })
}

/// Places in the text are in UTF-16 units, as JavaScript counts them.
fn place(source: &str, byte: usize) -> usize {
    source[..byte.min(source.len())].encode_utf16().count()
}

fn describe(source: &str, shape: &Shape, glsl: &str, names: &[String]) -> String {
    let at = |byte| place(source, byte);
    let knob = |k: &shape::Knob| {
        let (start, end) = (at(k.span.start), at(k.span.end));
        let (label, function) = (quote(&k.label), quote(&k.function));
        format!("{{\"start\":{start},\"end\":{end},\"value\":{},\"label\":{label},\"in\":{function}}}", k.value)
    };
    let knobs: Vec<String> = shape.knobs.iter().map(knob).collect();
    let ending = shape.ending.as_ref().map_or("null".into(), |e| {
        format!(
            "{{\"start\":{},\"end\":{},\"brackets\":{},\"point\":{},\"solid\":{}}}",
            at(e.span.start),
            at(e.span.end),
            e.brackets,
            quote(&e.point),
            e.solid.as_ref().map_or("null".into(), |s| quote(s)),
        )
    });
    let meshes: Vec<String> =
        shape.tape.outsides().iter().map(|i| format!("[{i},{}]", quote(&names[*i as usize]))).collect();
    format!(
        "{{\"ok\":true,\"glsl\":{},\"knobs\":[{}],\"ending\":{ending},\"meshes\":[{}],\"steps\":{}}}",
        quote(glsl),
        knobs.join(","),
        meshes.join(","),
        shape.tape.len(),
    )
}

fn errors(source: &str, e: &[Diag]) -> String {
    let one = |d: &Diag| {
        let start = d.span.start.min(source.len());
        let line = source[..start].matches('\n').count() + 1;
        let help = d.help.as_ref().map_or("null".into(), |h| quote(h));
        let (from, to) = (place(source, start), place(source, d.span.end));
        format!("{{\"line\":{line},\"start\":{from},\"end\":{to},\"message\":{},\"help\":{help}}}", quote(&d.message))
    };
    e.iter().map(one).collect::<Vec<_>>().join(",")
}

/// Colours the program in the data.
#[unsafe(no_mangle)]
pub extern "C" fn highlight(n: usize) -> usize {
    give(murulang::highlight::html(&text(0, n)).into_bytes())
}

/// The functions of `solid` as JSON: name, type and description.
#[unsafe(no_mangle)]
pub extern "C" fn library() -> usize {
    let wasm = murulang::std_modules::compiled("solid.wasm").unwrap_or_default();
    let source = murulang::std_modules::source("solid.wasm").unwrap_or_default();
    let one = |(name, _): &(String, murulang::types::FnTy)| {
        let head = source.lines().find(|l| l.starts_with(&format!("{name}("))).unwrap_or_default();
        let call = head.split(" =").next().unwrap_or_default().replace("(x, y, z)", "p");
        let doc = murulang::analysis::library_doc("solid.wasm", name).unwrap_or_default().replace('\n', " ");
        format!("[{},{}]", quote(&call), quote(&doc))
    };
    let all: Vec<String> = murulang::exports(&wasm).unwrap_or_default().iter().map(one).collect();
    give(format!("[{}]", all.join(",")).into_bytes())
}

fn quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' | '\\' => out.extend(['\\', c]),
            c if (c as u32) < 32 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[unsafe(no_mangle)]
pub extern "C" fn set_knob(k: usize, value: f64) {
    STATE.with_borrow_mut(|s| s.knobs[k] = value);
}

/// In: eye, ray, far. Out: the point, its normal, then pairs of knob and speed. Returns how many pairs, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn pick_surface() -> i32 {
    let (eye, ray, [far]) = (read(0), read(3), read(6));
    STATE.with_borrow(|s| {
        let Some(shape) = &s.shape else { return -1 };
        let Some(p) = pick(shape, &s.knobs, &s.meshes, eye, ray, far) else { return -1 };
        write(0, &p);
        write(3, &normal(shape, &s.knobs, &s.meshes, p));
        let mut found = movers(shape, &s.knobs, &s.meshes, p);
        found.truncate(ROOM / 2 - 3);
        found.iter().enumerate().for_each(|(i, (k, speed))| write(6 + 2 * i, &[*k as f64, *speed]));
        found.len() as i32
    })
}

/// In: the point the surface should pass through, and the size of the scene. NaN if no value does that.
#[unsafe(no_mangle)]
pub extern "C" fn solve_knob(k: usize) -> f64 {
    let (target, [scale]) = (read(0), read(3));
    STATE
        .with_borrow(|s| {
            let shape = s.shape.as_ref()?;
            solve(shape, &s.knobs, &s.meshes, k, target, scale)
        })
        .unwrap_or(f64::NAN)
}

/// Distances to mesh number `i` as `f32`s in the data. Out: the three counts, the lowest corner and the step.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_grid(i: usize, most: usize) -> usize {
    STATE.with_borrow(|s| {
        let (count, low, step, distances) = s.meshes.0[i].grid(most);
        write(0, &count.map(|c| c as f64));
        write(3, &low);
        write(6, &[step]);
        give(distances.iter().flat_map(|d| d.to_le_bytes()).collect())
    })
}

/// Makes triangles for `stl` and `model_3mf`, with this many cubes along the longest side or cubes of `step`, whichever
/// is larger. Gives JSON.
#[unsafe(no_mangle)]
pub extern "C" fn make(across: f64, step: f64) -> usize {
    let json = STATE.with_borrow_mut(|s| {
        let State { shape: Some(shape), knobs, meshes, .. } = s else {
            return Err("there is no model".to_string());
        };
        let Some((low, high)) = mesh::bounds(&shape.tape, knobs, meshes)? else {
            return Err("there is nothing to see: no point is inside the shape".into());
        };
        let widest = (0..3).map(|i| high[i] - low[i]).fold(0.0, f64::max);
        let step = step.max(widest / across);
        s.made = mesh::triangles(&shape.tape, knobs, meshes, step)?;
        if s.made.triangles.is_empty() {
            return Err("the model is too thin to see at this size".into());
        }
        let ([a, b, c], [d, e, f]) = s.made.size();
        Ok(format!(
            "{{\"ok\":true,\"low\":[{a},{b},{c}],\"high\":[{d},{e},{f}],\"volume\":{},\"triangles\":{},\"step\":{step}}}",
            s.made.volume(),
            s.made.triangles.len()
        ))
    });
    give(json.unwrap_or_else(|e| format!("{{\"ok\":false,\"error\":{}}}", quote(&e))).into_bytes())
}

#[unsafe(no_mangle)]
pub extern "C" fn stl() -> usize {
    give(STATE.with_borrow(|s| s.made.stl()))
}

#[unsafe(no_mangle)]
pub extern "C" fn model_3mf() -> usize {
    give(STATE.with_borrow(|s| s.made.model_3mf()).into_bytes())
}
