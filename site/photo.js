// Pictures of a model with real light: each pass follows one path of light for each pixel, and the passes are averaged.
import { Renderer, VERTEX, camera, outside } from './render.js';

export const settings = ['studio', 'wood', 'marble', 'concrete', 'photo'];
export const materials = ['matte', 'satin', 'gloss', 'metal', 'clear'];

/** The choices of a new picture, as the form has them. */
export const starting = { setting: 'studio', backdrop: '#e9e6df', material: 'satin', colour: '#d9601c', layer: '0', light: '-50', lens: '60', blur: '10', size: '1600x1200' };
/** What the choices mean. */
export function lookOf(form) {
  const [width, height] = form.size.split('x').map(Number);
  return { width, height, setting: form.setting, material: form.material, colour: form.colour, backdrop: form.backdrop, layer: Number(form.layer),
    light: form.light * Math.PI / 180, lens: 0.55 * (0.12 / 0.55) ** (form.lens / 100), blur: (form.blur / 100) ** 2 };
}

// Browsers slow the timers of a page that can't be seen, but not its messages.
const { port1, port2 } = new MessageChannel();
const moment = () => new Promise(done => {
  if (!document.hidden) return setTimeout(done);
  port1.onmessage = done;
  port2.postMessage(0);
});

const trace = (glsl, count, meshes) => `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D before, photo;
uniform int frame, setting, material;
uniform vec2 size, photoSize;
uniform vec3 eye, right, up, forward, lowest, highest, paint, backdrop;
uniform vec3 key[3], rim[3];
uniform float lens, aperture, focus, floorAt, widest, layer, daylight;
uniform float value[${Math.max(count, 1)}];
float knob[${Math.max(count, 1)}];
out vec4 color;
${meshes.length ? outside(meshes) : ''}
${glsl}
const float PI = 3.14159265;
const float KEY = 5.0, RIM = 4.0;
uint state;
float random() {
  state = state * 747796405u + 2891336453u;
  uint w = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return float(((w >> 22u) ^ w) >> 8u) / 16777216.0;
}

// Light: a large lamp, a narrow one behind the model, and a bright room. A lamp is the middle and the two half sides of a
// rectangle, seen from the model.
float lamp(vec3 d, vec3 l[3]) {
  float ahead = dot(d, l[0]);
  if (ahead <= 0.0) return 0.0;
  vec3 q = d / ahead - l[0];
  return abs(dot(q, l[1])) < dot(l[1], l[1]) && abs(dot(q, l[2])) < dot(l[2], l[2]) ? 1.0 : 0.0;
}
vec2 cover(vec2 uv) {
  float wide = (size.x / size.y) / (photoSize.x / photoSize.y);
  return (uv - .5) * (wide > 1.0 ? vec2(1, 1.0 / wide) : vec2(wide, 1)) + .5;
}
vec2 screen(vec3 p) {
  vec3 d = p - eye;
  float depth = max(dot(d, forward), 1e-3) * lens;
  return vec2(dot(d, right) / depth * size.y / size.x, dot(d, up) / depth) * .5 + .5;
}
vec3 room(vec3 d) {
  float above = mix(.3, .52, .5 + .5 * d.z);
  if (setting == 4) return textureLod(photo, clamp(cover(vec2(.5 + .4 * dot(d, right), .5 + .5 * d.z)), 0.0, 1.0), 6.0).rgb * above * 2.0;
  return vec3(above);
}
// What the camera sees behind everything
vec3 behind(vec3 d, vec2 uv) {
  if (setting == 4) return texture(photo, cover(uv)).rgb;
  if (setting == 0) return backdrop;
  vec3 wall = mix(vec3(.3, .27, .24), vec3(.62, .57, .5), smoothstep(-.1, .5, d.z));
  float turn = atan(d.y, d.x);
  for (int i = 0; i < 9; i++) {
    float n = float(i);
    vec2 at = vec2(n * .7 - PI + .3 * sin(n * 5.1), .1 + .13 * sin(n * 3.7));
    float gap = length(vec2(mod(turn - at.x + PI, 2.0 * PI) - PI, d.z - at.y));
    wall += vec3(1.0, .8, .55) * .5 * (1.0 - smoothstep(.05, .075, gap)) * (.5 + .5 * sin(n * 2.3));
  }
  return wall;
}

float speckle(vec2 p) {
  uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u);
  return float(((q.x ^ q.y) * 1597334673u) >> 8u) / 16777216.0;
}
float cloud(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(speckle(i), speckle(i + vec2(1, 0)), f.x), mix(speckle(i + vec2(0, 1)), speckle(i + 1.0), f.x), f.y);
}
float clouds(vec2 p) {
  float sum = 0.0, part = .5;
  for (int i = 0; i < 5; i++) {
    sum += part * cloud(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
    part *= .5;
  }
  return sum;
}
// The colour of the ground, and how rough it is
vec4 ground(vec3 p) {
  vec2 q = p.xy / max(1.0, widest / 150.0);
  if (setting == 1) {
    q = vec2(q.x * .94 + q.y * .34, q.y * .94 - q.x * .34);
    float plank = floor(q.y / 95.0), side = fract(q.y / 95.0);
    q.x += plank * 371.0;
    float bend = clouds(vec2(q.x * .006, q.y * .02 + plank * 9.0));
    float rings = .5 + .5 * sin((q.y * .05 + bend * 5.0) * 7.0);
    float fibre = clouds(vec2(q.x * .03, q.y * 1.4));
    vec3 c = mix(vec3(.24, .125, .06), vec3(.45, .265, .135), .35 * rings + .65 * fibre) * (.85 + .3 * speckle(vec2(plank, 4)));
    float seam = smoothstep(0.0, .008, min(side, 1.0 - side));
    return vec4(c * mix(.25, 1.0, seam), .3 + .25 * fibre);
  }
  if (setting == 2) {
    float bend = clouds(q * .012);
    float vein = pow(1.0 - abs(2.0 * clouds(q * .014 + bend * 2.2) - 1.0), 14.0);
    float fine = pow(1.0 - abs(2.0 * clouds(q * .04 + bend * 3.0 + 40.0) - 1.0), 18.0);
    return vec4(mix(vec3(.8, .79, .77) * (.88 + .16 * bend), vec3(.24, .25, .27), clamp(.75 * vein + .3 * fine, 0.0, 1.0)), .07);
  }
  if (setting == 3) {
    float c = .3 + .16 * clouds(q * .03) + .07 * clouds(q * .5);
    return vec4(vec3(c, c * .985, c * .96) * (1.0 - .3 * smoothstep(.9, .95, cloud(q * .9))), .75);
  }
  return vec4(setting == 4 ? textureLod(photo, clamp(cover(screen(p)), 0.0, 1.0), 4.0).rgb : backdrop, .6);
}

// How far the model is along a ray, or -1. side is -1 for a ray inside it.
float reach(vec3 from, vec3 d, float side) {
  vec3 a = (lowest - from) / d, b = (highest - from) / d;
  vec3 near = min(a, b), away = max(a, b);
  float t = max(max(near.x, near.y), max(near.z, 0.0)), end = min(away.x, min(away.y, away.z));
  if (t > end) return -1.0;
  float close = widest * 1e-4, gap = 0.0;
  for (int i = 0; i < 220; i++) {
    gap = shape(from + d * t) * side;
    if (gap < close) return t;
    t += gap * .92;
    if (t > end) return -1.0;
  }
  return gap < close * 20.0 ? t : -1.0;
}
vec3 facing(vec3 p) {
  float e = widest * 2e-4;
  vec3 n = vec3(0);
  for (int i = 0; i < 4; i++) {
    vec3 way = 2.0 * vec3(((i + 3) >> 1) & 1, (i >> 1) & 1, i & 1) - 1.0;
    n += way * shape(p + way * e);
  }
  return normalize(n);
}
// Layers bulge at the sides, and the top is drawn in lines.
vec3 printed(vec3 p, vec3 n) {
  if (abs(n.z) > .97) {
    float line = fract((p.x + p.y) * .7071 / (layer * 2.1)) * 2.0 - 1.0;
    return normalize(n + vec3(.7071, .7071, 0) * line * .22);
  }
  float line = fract((p.z - floorAt) / layer) * 2.0 - 1.0;
  return normalize(n + vec3(0, 0, line * .9 * (1.0 - abs(n.z))));
}
void sides(vec3 n, out vec3 a, out vec3 b) {
  a = normalize(abs(n.z) < .9 ? cross(n, vec3(0, 0, 1)) : cross(n, vec3(1, 0, 0)));
  b = cross(n, a);
}
vec3 scattered(vec3 n) {
  vec3 a, b;
  sides(n, a, b);
  float turn = 2.0 * PI * random(), r = random();
  return normalize(sqrt(r) * (cos(turn) * a + sin(turn) * b) + sqrt(1.0 - r) * n);
}
// One of the tiny mirrors that a rough surface is made of, as seen from v
vec3 mirror(vec3 v, vec3 n, float rough) {
  vec3 a, b;
  sides(n, a, b);
  vec3 q = normalize(vec3(rough * dot(v, a), rough * dot(v, b), dot(v, n)));
  float turn = 2.0 * PI * random(), z = (1.0 - random()) * (1.0 + q.z) - q.z, r = sqrt(max(0.0, 1.0 - z * z));
  vec3 h = vec3(r * cos(turn), r * sin(turn), z) + q;
  return normalize(a * h.x * rough + b * h.y * rough + n * max(h.z, 1e-4));
}
float shaded(float c, float rough) {
  float k = rough * rough;
  return 2.0 * c / (c + sqrt(k + (1.0 - k) * c * c));
}
// Light straight from a lamp onto a surface that scatters it
float direct(vec3 p, vec3 n, vec3 l[3], float strength) {
  vec3 d = l[0] + (2.0 * random() - 1.0) * l[1] + (2.0 * random() - 1.0) * l[2];
  float far = length(d);
  d /= far;
  float facing = dot(n, d);
  if (facing <= 0.0 || d.z <= 0.0 || reach(p, d, 1.0) >= 0.0) return 0.0;
  return strength * facing * 4.0 * length(l[1]) * length(l[2]) / (far * far * far) / PI;
}

vec3 light(vec3 from, vec3 d, vec2 uv) {
  vec3 sum = vec3(0), left = vec3(1);
  bool lamps = false, within = false;
  int most = material == 4 ? 12 : 6;
  for (int bounce = 0; bounce < most; bounce++) {
    float t = reach(from, d, within ? -1.0 : 1.0);
    float down = within || d.z >= 0.0 ? -1.0 : (floorAt - from.z) / d.z;
    bool below = down > 0.0 && (t < 0.0 || down < t);
    if (!below && t < 0.0) {
      if (within) return sum;
      vec3 seen = bounce == 0 ? behind(d, uv) : daylight * (room(d) + (lamps ? KEY * lamp(d, key) + RIM * lamp(d, rim) : 0.0));
      return sum + left * seen;
    }
    vec3 p = from + d * (below ? down : t), n = vec3(0, 0, 1), c;
    float rough, room_ = widest * 5e-4;
    bool metal = false;
    if (below) {
      if (setting == 4 && bounce == 0) {
        // The photo already has its light. Only what the model takes away from it is missing.
        vec3 q = p + n * room_, way = scattered(n);
        float open = direct(q, n, key, KEY) + direct(q, n, rim, RIM) + (reach(q, way, 1.0) < 0.0 ? .4833 : 0.0);
        return texture(photo, cover(uv)).rgb * open * daylight;
      }
      float away = length(p.xy - .5 * (lowest.xy + highest.xy)) / widest;
      if (random() < (setting == 0 ? smoothstep(1.2, 5.0, away) : smoothstep(5.0, 14.0, away))) return sum + left * behind(d, uv);
      vec4 g = ground(p);
      c = g.rgb;
      rough = g.a;
    } else {
      n = facing(p);
      if (layer > 0.0) n = printed(p, n);
      if (within) n = -n;
      if (dot(n, d) > -1e-3) n = normalize(n - d * (dot(n, d) + 1e-3));
      c = paint;
      rough = material == 0 ? .55 : material == 1 ? .28 : material == 2 ? .07 : .22;
      metal = material == 3;
      if (material == 4) {
        if (within) left *= exp(-(1.0 - paint) * t / widest * 5.0);
        float ratio = within ? 1.49 : 1.0 / 1.49, facing = -dot(d, n);
        vec3 through = refract(d, n, ratio);
        float back = .0387 + .9613 * pow(1.0 - (within ? max(-dot(through, n), 0.0) : facing), 5.0);
        lamps = true;
        if (through == vec3(0) || random() < back) {
          d = reflect(d, n);
          from = p + n * room_;
        } else {
          d = through;
          from = p - n * room_;
          within = !within;
        }
        continue;
      }
    }
    rough = max(rough * rough, .002);
    from = p + n * room_;
    vec3 h = mirror(-d, n, rough);
    float grazing = pow(1.0 - max(dot(-d, h), 0.0), 5.0);
    if (metal || random() < .04 + .96 * grazing) {
      d = reflect(d, h);
      if (dot(d, n) <= 0.0) return sum;
      left *= shaded(dot(d, n), rough) * (metal ? c + (1.0 - c) * grazing : vec3(1));
      lamps = true;
    } else {
      left *= c;
      sum += left * daylight * (direct(from, n, key, KEY) + direct(from, n, rim, RIM));
      d = scattered(n);
      lamps = false;
    }
    if (bounce > 2) {
      float keep = min(max(left.r, max(left.g, left.b)), .95);
      if (random() > keep) return sum;
      left /= keep;
    }
  }
  return sum;
}

void main() {
  for (int i = 0; i < ${count}; i++) knob[i] = value[i];
  ivec2 at = ivec2(gl_FragCoord.xy);
  state = uint(at.x) + uint(at.y) * 16384u;
  random();
  state ^= uint(frame) * 2654435769u;
  random();
  vec2 uv = (vec2(at) + vec2(random(), random())) / size;
  vec2 q = (2.0 * uv - 1.0) * vec2(size.x / size.y, 1) * lens;
  vec3 d = forward + q.x * right + q.y * up;
  float turn = 2.0 * PI * random(), r = aperture * sqrt(random());
  vec3 shift = r * (cos(turn) * right + sin(turn) * up);
  vec3 seen = min(light(eye + shift, normalize(d * focus - shift), uv), 12.0);
  if (any(isnan(seen))) seen = vec3(0);
  vec4 old = frame > 0 ? texelFetch(before, at, 0) : vec4(0);
  color = vec4(mix(old.rgb, seen, 1.0 / float(frame + 1)), 1);
}`;

const SHOW = `#version 300 es
precision highp float;
uniform highp sampler2D before;
uniform vec2 size;
out vec4 color;
void main() {
  vec3 c = texture(before, gl_FragCoord.xy / size).rgb;
  // Colours stay as they are, apart from the brightest, which are squeezed in below white.
  c = mix(c, .85 + .15 * (1.0 - exp(-(c - .85) / .15)), step(.85, c));
  color = vec4(mix(12.92 * c, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - .055, step(.0031308, c)), 1);
}`;

const linear = hex => [1, 3, 5].map(i => {
  const c = parseInt(hex.slice(i, i + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** A lamp in a direction, with its half sides. */
function lampAt(turn, tilt, wide, tall) {
  const [ct, st, ch, sh] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)];
  return [[ct * ch, st * ch, sh], [-st * wide, ct * wide, 0], [-ct * sh * tall, -st * sh * tall, ch * tall]];
}
/** How much light from a lamp falls on open ground. */
function falling([l, u, v], strength) {
  let sum = 0;
  const n = 24;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const [a, b] = [(i + 0.5) / n * 2 - 1, (j + 0.5) / n * 2 - 1];
      const d = l.map((c, k) => c + a * u[k] + b * v[k]);
      const far = Math.hypot(...d);
      sum += Math.max(0, d[2] / far) / far ** 3;
    }
  }
  return strength * sum / n / n * 4 * Math.hypot(...u) * Math.hypot(...v) / Math.PI;
}

export class Photo extends Renderer {
  constructor(canvas) {
    super(canvas);
    const { gl } = this;
    this.format = gl.getExtension('EXT_color_buffer_float') ? gl.RGBA32F : gl.getExtension('EXT_color_buffer_half_float') && gl.RGBA16F;
    if (!this.format) throw new Error('This graphics card can\'t make pictures in Muru3D.');
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, SHOW]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    this.showing = program;
    this.photo = gl.createTexture();
    this.setPhoto(new ImageData(1, 1));
  }

  use({ glsl, knobs, meshes }) {
    return this.build(trace(glsl, knobs.length, meshes), meshes);
  }

  setPhoto(image) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.photo);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.photoSize = [image.width, image.height];
  }

  /** Uses a picture file as the photo. Throws if the browser can't open it. */
  async openPhoto(file) {
    const whole = await createImageBitmap(file);
    const scale = Math.min(1, 4096 / Math.max(whole.width, whole.height));
    const sheet = new OffscreenCanvas(Math.round(whole.width * scale), Math.round(whole.height * scale));
    sheet.getContext('2d').drawImage(whole, 0, 0, sheet.width, sheet.height);
    this.setPhoto(sheet);
  }

  /** Two layers of this size: the average so far, and the next one. */
  resize(width, height) {
    const { gl } = this;
    if (this.layers && this.width === width && this.height === height) return;
    this.layers?.forEach(({ texture, frame }) => {
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(frame);
    });
    Object.assign(this, { width, height });
    this.layers = [0, 1].map(() => {
      const [texture, frame] = [gl.createTexture(), gl.createFramebuffer()];
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, this.format, width, height);
      for (const way of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, way, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { texture, frame };
    });
  }

  stop() {
    this.job = null;
  }

  /**
   * Makes a picture, better with each pass, and calls `progress` after each. A new call ends the one before. The graphics
   * card gets a few rows at a time, so that the rest of the computer stays usable.
   */
  async take(look, passes, progress) {
    const job = this.job = {};
    const { gl } = this;
    const { view, lens, values, low, high, width, height } = look;
    this.resize(width, height);
    // A longer lens stands further away.
    const cam = camera({ ...view, distance: view.distance * 0.4 / lens });
    const widest = Math.max(...low.map((l, i) => high[i] - l));
    const key = lampAt(view.turn + look.light, 0.85, 0.55, 0.4);
    const rim = lampAt(view.turn + look.light + 2.5, 0.5, 0.22, 0.5);
    // Open ground gets as much light as it takes to show its own colour.
    const daylight = 1 / (falling(key, 5) + falling(rim, 4) + 0.3 + 0.22 * 5 / 6);
    const middle = low.map((l, i) => (l + high[i]) / 2 - cam.eye[i]);
    const focus = look.focus ?? middle.reduce((sum, c, i) => sum + c * cam.forward[i], 0);
    let rows = this.rows ?? 16;
    for (let frame = 0; frame < passes; frame++) {
      for (let y = 0; y < height;) {
        gl.useProgram(this.program);
        const at = name => this.places[name] ??= gl.getUniformLocation(this.program, name);
        for (const name of ['eye', 'right', 'up', 'forward']) gl.uniform3fv(at(name), cam[name]);
        const numbers = { lens, focus, daylight, widest, aperture: look.blur * widest * 0.05, floorAt: low[2], layer: look.layer };
        for (const [name, v] of Object.entries(numbers)) gl.uniform1f(at(name), v);
        gl.uniform3fv(at('lowest'), low.map(c => c - widest * 0.01));
        gl.uniform3fv(at('highest'), high.map(c => c + widest * 0.01));
        gl.uniform3fv(at('paint'), linear(look.colour));
        gl.uniform3fv(at('backdrop'), linear(look.backdrop));
        gl.uniform3fv(at('key'), key.flat());
        gl.uniform3fv(at('rim'), rim.flat());
        gl.uniform2f(at('size'), width, height);
        gl.uniform2fv(at('photoSize'), this.photoSize);
        gl.uniform1i(at('frame'), frame);
        gl.uniform1i(at('setting'), settings.indexOf(look.setting));
        gl.uniform1i(at('material'), materials.indexOf(look.material));
        if (values.length) gl.uniform1fv(at('value'), values);
        this.bindMeshes(at);
        const unit = this.using.length;
        [['before', this.layers[0].texture], ['photo', this.photo]].forEach(([name, texture], i) => {
          gl.activeTexture(gl.TEXTURE0 + unit + i);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.uniform1i(at(name), unit + i);
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.layers[1].frame);
        gl.viewport(0, 0, width, height);
        gl.enable(gl.SCISSOR_TEST);
        const some = Math.min(rows, height - y);
        gl.scissor(0, y, width, some);
        const start = performance.now();
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.SCISSOR_TEST);
        // The first look at the fence also sends the work off.
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        do await moment(); while (gl.clientWaitSync(fence, gl.SYNC_FLUSH_COMMANDS_BIT, 0) === gl.TIMEOUT_EXPIRED && !gl.isContextLost());
        gl.deleteSync(fence);
        if (job !== this.job || gl.isContextLost()) return;
        const took = performance.now() - start;
        if (some === rows) rows = this.rows = Math.max(1, Math.min(4096, Math.round(rows * Math.min(2, Math.max(0.3, 40 / took)))));
        y += some;
      }
      this.layers.reverse();
      this.develop();
      progress(frame + 1);
    }
  }

  /** Puts the average so far on the canvas. */
  develop() {
    const { gl, canvas, width, height } = this;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.showing);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.layers[0].texture);
    gl.uniform1i(gl.getUniformLocation(this.showing, 'before'), 0);
    gl.uniform2f(gl.getUniformLocation(this.showing, 'size'), width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  file() {
    this.develop();
    return new Promise(done => this.canvas.toBlob(done, 'image/png'));
  }
}
