// Draws a shape by walking along a ray for each pixel. The shape is GLSL from the compiler. Its numbers are uniforms, so
// changing one doesn't build the program again.

export const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0, 1); }`;

const LENS = 0.4;

// An STL is a grid of distances. Beyond the grid, the closest point of the grid makes a right angle or more with the
// surface, so this distance is never too long.
export const outside = meshes => `${meshes.map(([i]) => `
uniform highp sampler3D mesh${i};
uniform vec3 low${i}, span${i}, count${i};`).join('')}
float outside(int index, vec3 p) {${meshes.map(([i]) => `
  if (index == ${i}) {
    vec3 q = clamp(p, low${i}, low${i} + span${i});
    float far = distance(p, q);
    float near = texture(mesh${i}, ((q - low${i}) / span${i} * (count${i} - 1.0) + .5) / count${i}).r;
    return far > 0.0 ? length(vec2(far, max(near, 0.0))) : near;
  }`).join('')}
  return 1e9;
}`;

const fragment = (glsl, count, meshes) => `#version 300 es
precision highp float;
precision highp int;
uniform vec3 eye, right, up, forward;
uniform vec2 size, jitter;
uniform float far, dark, floorAt, spacing, thinnest;
uniform vec4 cut;
uniform int hot;
uniform float value[${Math.max(count, 1)}];
float knob[${Math.max(count, 1)}];
out vec4 color;
${meshes.length ? outside(meshes) : ''}
${glsl}
// Beyond the cut nothing is drawn.
float model(vec3 p) { return max(shape(p), dot(p, cut.xyz) - cut.w); }
float grid(vec2 p, float every, float width) {
  vec2 d = abs(fract(p / every - .5) - .5) * every;
  return 1.0 - smoothstep(width * .6, width * 1.6, min(d.x, d.y));
}
void main() {
  for (int i = 0; i < ${count}; i++) knob[i] = value[i];
  vec2 at = (2.0 * (gl_FragCoord.xy + jitter) - size) / size.y;
  vec3 ray = normalize(forward + ${LENS} * (at.x * right + at.y * up));
  vec3 back = mix(vec3(.953, .949, .933), vec3(.09, .098, .114), dark);
  float t = 0.0;
  bool found = false;
  for (int i = 0; i < 260 && t < far; i++) {
    float gap = model(eye + ray * t);
    if (gap < .0003 * t) { found = true; break; }
    t += gap * .92;
  }
  float ground = (floorAt - eye.z) / ray.z;
  if (ground > 0.0 && (!found || ground < t) && ground < far) {
    vec3 p = eye + ray * ground;
    float width = ground * ${LENS} * 1.2 / size.y / max(.15, abs(ray.z));
    float line = max(grid(p.xy, spacing, width) * .35, grid(p.xy, spacing * 10.0, width) * .8);
    float fade = 1.0 - smoothstep(.15, .5, ground / far);
    if (eye.z > floorAt) {
      float shade = clamp(model(p) / (spacing * 1.5), 0.0, 1.0);
      back *= mix(mix(.8, .6, dark), 1.0, shade);
      found = false;
    }
    if (!found) back = mix(back, mix(vec3(.6, .6, .58), vec3(.36, .39, .43), dark), line * fade * .7);
  }
  if (!found) { color = vec4(back, 1); return; }
  vec3 p = eye + ray * t;
  float e = .0006 * t;
  vec3 n = vec3(0);
  for (int i = 0; i < 4; i++) {
    vec3 way = 2.0 * vec3(((i + 3) >> 1) & 1, (i >> 1) & 1, i & 1) - 1.0;
    n += way * model(p + way * e);
  }
  n = normalize(n);
  float open = 0.0;
  for (int i = 1; i <= 4; i++) {
    float reach = float(i * i) * .0045 * far / 4.0;
    open += clamp(model(p + n * reach) / reach, 0.0, 1.0) * .25;
  }
  float sky = .5 + .5 * n.z;
  float sun = max(dot(n, normalize(vec3(.45, -.65, .85))), 0.0);
  float head = max(dot(n, -ray), 0.0);
  vec3 base = vec3(.58, .65, .72);
  bool inside = dot(p, cut.xyz) - cut.w > shape(p);
  if (inside) {
    float stripe = fract((p.x + p.y + p.z) / spacing * 2.0);
    base = mix(vec3(.86, .72, .42), vec3(.7, .55, .28), smoothstep(.45, .5, stripe) - smoothstep(.95, 1.0, stripe));
  } else if (thinnest > 0.0) {
    if (n.z < -.72 && p.z > floorAt + .3) base = vec3(.93, .26, .2);
    for (int i = 1; i <= 4; i++) {
      if (shape(p - n * thinnest * float(i) * .25) > .02 * thinnest) base = vec3(.6, .3, .95);
    }
  }
  if (hot >= 0) {
    float change = .004 * t;
    knob[hot] += change;
    float speed = inside ? 0.0 : abs(shape(p)) / change;
    base = mix(base, vec3(1.0, .5, .18), .85 * smoothstep(.35, .55, speed));
  }
  vec3 lit = base * (.2 + .3 * sky + .5 * sun + .14 * head) * mix(.55, 1.0, open);
  color = vec4(pow(lit, vec3(.85)), 1);
}`;

export function camera({ turn, tilt, distance, centre }) {
  const [ct, st, ch, sh] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)];
  const forward = [-ct * ch, -st * ch, -sh];
  return {
    eye: centre.map((c, i) => c - forward[i] * distance),
    forward,
    right: [-st, ct, 0],
    up: [-ct * sh, -st * sh, ch],
    far: distance * 4,
  };
}

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The direction from the eye through a place on the canvas, in CSS pixels. */
export function rayAt(cam, x, y, width, height) {
  const [u, v] = [(2 * x - width) / height * LENS, (height - 2 * y) / height * LENS];
  const ray = cam.forward.map((f, i) => f + u * cam.right[i] + v * cam.up[i]);
  const length = Math.hypot(...ray);
  return ray.map(r => r / length);
}

/** Where a point appears on the canvas, in CSS pixels. */
export function project(cam, p, width, height) {
  const d = p.map((c, i) => c - cam.eye[i]);
  const depth = dot(d, cam.forward) * LENS;
  return [(width + dot(d, cam.right) / depth * height) / 2, (height - dot(d, cam.up) / depth * height) / 2];
}

/** The size of one CSS pixel at a point. */
export const pixelAt = (cam, p, height) => 2 * LENS * dot(p.map((c, i) => c - cam.eye[i]), cam.forward) / height;

/** How far away the camera has to be to see a ball of this radius. */
export const distanceFor = (radius, width, height) => radius / Math.sin(Math.atan(LENS * Math.min(1, width / height)));

/** The part of a ray that is on the drawn side of a cut: where it starts and how long it is. Null if there is none. */
export function kept(eye, ray, far, [x, y, z, at]) {
  const [ahead, speed] = [dot(eye, [x, y, z]) - at, dot(ray, [x, y, z])];
  const meets = -ahead / speed;
  if (ahead > 0) return speed < 0 && meets < far ? { eye: eye.map((c, i) => c + ray[i] * meets), far: far - meets } : null;
  return { eye, far: speed > 0 ? Math.min(far, meets) : far };
}

/** Frames that are blended into one still picture, each moved by part of a pixel. */
export const FRAMES = 12;
const jitter = n => n ? [(n * 0.7548776662) % 1 - .5, (n * 0.5698402909) % 1 - .5] : [0, 0];

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    if (!this.gl) throw new Error('Muru3D needs WebGL 2, which this browser has turned off or doesn\'t have.');
    this.later = this.gl.getExtension('KHR_parallel_shader_compile');
    this.meshes = new Map();
  }

  /** Builds the program for a model. The old one is drawn until this is done. False if another call came first. */
  use({ glsl, knobs, meshes }) {
    return this.build(fragment(glsl, knobs.length, meshes), meshes);
  }

  async build(source, meshes) {
    const turn = this.turn = (this.turn ?? 0) + 1;
    if (source === this.source) return true;
    const gl = this.gl;
    const program = gl.createProgram();
    const shaders = [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, source]].map(([type, text]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    while (this.later && !gl.getProgramParameter(program, this.later.COMPLETION_STATUS_KHR) && !gl.isContextLost()) {
      await new Promise(done => setTimeout(done, 8));
    }
    if (turn !== this.turn) {
      gl.deleteProgram(program);
      return false;
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const why = shaders.map(s => gl.getShaderInfoLog(s)).join(' ') + gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(why.trim() || 'no reason given');
    }
    shaders.forEach(s => gl.deleteShader(s));
    if (this.program) gl.deleteProgram(this.program);
    Object.assign(this, { source, program, places: {}, using: meshes });
    return true;
  }

  /** Puts the distances to an STL on the graphics card. */
  setMesh(name, { count, low, step, distances }) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R16F, ...count, 0, gl.RED, gl.FLOAT, distances);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE);
    for (const way of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, way, gl.LINEAR);
    this.dropMesh(name);
    this.meshes.set(name, { texture, count, low, span: count.map(c => (c - 1) * step) });
  }

  bindMeshes(at) {
    const { gl } = this;
    this.using.forEach(([i, name], unit) => {
      const mesh = this.meshes.get(name);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_3D, mesh?.texture ?? null);
      gl.uniform1i(at(`mesh${i}`), unit);
      for (const key of ['low', 'span', 'count']) gl.uniform3fv(at(key + i), mesh?.[key] ?? [1, 1, 1]);
    });
  }

  dropMesh(name) {
    this.gl.deleteTexture(this.meshes.get(name)?.texture ?? null);
    this.meshes.delete(name);
  }

  /** `frame` counts from 0; each one makes a still picture smoother. */
  draw(cam, { values, hot, dark, scale, floor, spacing, thinnest, cut, frame }) {
    const { gl, canvas } = this;
    if (!this.program) return;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight].map(n => Math.max(1, Math.round(n * scale)));
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    const at = name => this.places[name] ??= gl.getUniformLocation(this.program, name);
    for (const name of ['eye', 'right', 'up', 'forward']) gl.uniform3fv(at(name), cam[name]);
    gl.uniform2f(at('size'), w, h);
    gl.uniform2fv(at('jitter'), jitter(frame));
    gl.uniform1f(at('far'), cam.far);
    gl.uniform1f(at('dark'), dark ? 1 : 0);
    gl.uniform1f(at('floorAt'), floor);
    gl.uniform1f(at('spacing'), spacing);
    gl.uniform1f(at('thinnest'), thinnest);
    gl.uniform4fv(at('cut'), cut ?? [0, 0, 0, 1e9]);
    gl.uniform1i(at('hot'), hot);
    if (values.length) gl.uniform1fv(at('value'), values);
    this.bindMeshes(at);
    if (frame) {
      gl.enable(gl.BLEND);
      gl.blendColor(0, 0, 0, 1 / (frame + 1));
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    } else gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
