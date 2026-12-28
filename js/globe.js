// A globe made of dots. Dots are drawn with WebGL on one canvas; routes, markers
// and labels are drawn with 2D canvas on a second one above it. The globe is
// see-through, so parcels on the far side stay visible (fainter).

const RAD = Math.PI / 180;
const DOTS = 36000;
const MAX_GLOWS = 16; // last known locations that light up the dots around them
const MIN_ZOOM = 0.8;
const MAX_ZOOM = 7;

// Natural Earth land outline (public domain), pinned by checksum.
const LAND_SOURCES = [
  'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json',
  'https://unpkg.com/world-atlas@2.0.2/land-110m.json',
];
const LAND_CHECKSUM = 'sha384-5oFOGoMd0tkagYW08lVco4uAi7XDEDBwBxOdeKx+SA1ihbsHiR/aFAJGretluTzG';

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export function toVector(lat, lng) {
  const c = Math.cos(lat * RAD);
  return [c * Math.sin(lng * RAD), Math.sin(lat * RAD), c * Math.cos(lng * RAD)];
}

export function angleBetween(a, b) {
  return Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
}

/* ---------- land outline -> dots ---------- */

async function loadLandRings() {
  for (const url of LAND_SOURCES) {
    try {
      const response = await fetch(url, { integrity: LAND_CHECKSUM });
      if (response.ok) return decodeRings(await response.json());
    } catch { /* try the next source */ }
  }
  return null;
}

// TopoJSON stores coastlines as delta-encoded arcs that polygons refer to by index.
function decodeRings(topology) {
  const { scale, translate } = topology.transform;
  const arcs = topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
  const rings = [];
  for (const geometry of topology.objects.land.geometries) {
    for (const polygon of geometry.arcs) {
      for (const ring of polygon) {
        const points = unwrap(ring.flatMap((index) => (index < 0 ? [...arcs[~index]].reverse() : arcs[index])));
        const lngs = points.map((p) => p[0]);
        const lats = points.map((p) => p[1]);
        rings.push({
          points,
          west: Math.min(...lngs), east: Math.max(...lngs),
          south: Math.min(...lats), north: Math.max(...lats),
        });
      }
    }
  }
  return rings;
}

// Coastlines that cross the 180 degree meridian jump from 180 to -180. Let them
// run past 180 instead. Antarctica circles the pole, so it is closed through it.
function unwrap(points) {
  let shift = 0;
  const flat = points.map(([lng, lat], i) => {
    const jump = i ? lng - points[i - 1][0] : 0;
    if (jump > 180) shift -= 360;
    else if (jump < -180) shift += 360;
    return [lng + shift, lat];
  });
  const start = flat[0][0];
  const end = flat.at(-1)[0];
  if (Math.abs(end - start) > 180) flat.push([end, -90], [start, -90]);
  return flat;
}

// Even-odd rule over all rings, so lakes inside continents come out as water.
function isLand(longitude, lat, rings) {
  let inside = false;
  for (const ring of rings) {
    if (lat < ring.south || lat > ring.north) continue;
    for (const lng of [longitude - 360, longitude, longitude + 360]) {
      if (lng < ring.west || lng > ring.east) continue;
      const { points } = ring;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
  }
  return inside;
}

// Evenly spread dots (a Fibonacci lattice): x, y, z, and 1 for land or 0 for sea.
function buildDots(rings) {
  const dots = new Float32Array(DOTS * 4);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < DOTS; i++) {
    const y = 1 - (2 * (i + 0.5)) / DOTS;
    const lng = ((i * golden) % (2 * Math.PI)) / RAD - 180;
    const lat = Math.asin(y) / RAD;
    const [vx, vy, vz] = toVector(lat, lng);
    dots.set([vx, vy, vz, rings && isLand(lng, lat, rings) ? 1 : 0], i * 4);
  }
  return dots;
}

/* ---------- shaders ---------- */

const VERTEX = `
precision highp float;
attribute vec4 a_dot;
uniform vec4 u_turn;      // cos/sin of longitude, cos/sin of latitude
uniform vec2 u_scale;
uniform float u_shift;
uniform float u_size;
uniform float u_time;
uniform vec3 u_land;
uniform vec3 u_sea;
uniform vec4 u_glow[${MAX_GLOWS}];   // position, strength
uniform vec3 u_tint[${MAX_GLOWS}];
varying vec4 v_color;

void main() {
  vec3 p = a_dot.xyz;
  float x = p.x * u_turn.x - p.z * u_turn.y;
  float d = p.x * u_turn.y + p.z * u_turn.x;
  float y = u_turn.z * p.y - u_turn.w * d;
  float z = u_turn.w * p.y + u_turn.z * d;

  float glow = 0.0;
  vec3 tint = u_land;
  for (int i = 0; i < ${MAX_GLOWS}; i++) {
    if (u_glow[i].w <= 0.0) continue;
    float away = distance(p, u_glow[i].xyz);
    float phase = fract(u_time * 0.25 + float(i) * 0.37);
    float ring = (1.0 - smoothstep(0.0, 0.03, abs(away - phase * 0.26))) * (1.0 - phase);
    float core = 1.0 - smoothstep(0.02, 0.075, away);
    float amount = max(core, ring * 0.85) * u_glow[i].w;
    if (amount > glow) { glow = amount; tint = u_tint[i]; }
  }

  float land = a_dot.w;
  float front = step(0.0, z);
  float limb = mix(0.35, 1.0, smoothstep(0.0, 0.4, z));
  float alpha = front * limb * mix(0.75, 1.0, land) + (1.0 - front) * land * 0.13;
  alpha = clamp(alpha + front * glow * 0.4, 0.0, 1.0);

  v_color = vec4(mix(mix(u_sea, u_land, land), tint, glow * mix(0.3, 1.0, front)), alpha);
  gl_Position = vec4(x * u_scale.x + u_shift, y * u_scale.y, 0.0, 1.0);
  gl_PointSize = u_size * mix(0.6, 1.0, land) * mix(0.62, 1.0, max(z, 0.0)) * (1.0 + glow * 0.55);
}`;

const FRAGMENT = `
precision mediump float;
varying vec4 v_color;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = v_color.a * (1.0 - smoothstep(0.36, 0.5, d));
  gl_FragColor = vec4(v_color.rgb * a, a);
}`;

function createProgram(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return program;
}

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/* ---------- routes ---------- */

// A great-circle arc lifted off the surface; longer routes rise higher.
function buildArc(from, to) {
  const angle = angleBetween(from, to);
  if (angle < 0.004) return null;
  const steps = Math.ceil(clamp(angle * 40, 12, 96));
  const lift = 0.03 + 0.1 * angle;
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let a = Math.sin((1 - t) * angle) / Math.sin(angle);
    let b = Math.sin(t * angle) / Math.sin(angle);
    if (angle > 3.1) { a = 1 - t; b = t; } // opposite points: any path is as good
    const v = [0, 1, 2].map((k) => a * from[k] + b * to[k]);
    const height = (1 + lift * Math.sin(Math.PI * t)) / (Math.hypot(...v) || 1);
    points.push(v.map((n) => n * height));
  }
  return points;
}

/* ---------- the globe ---------- */

export class Globe {
  /**
   * @param {object} options
   * @param {HTMLCanvasElement} options.dots
   * @param {HTMLCanvasElement} options.overlay  receives pointer and keyboard input
   * @param {(id: string) => void} options.onPick
   */
  constructor({ dots, overlay, onPick }) {
    this.dotsCanvas = dots;
    this.overlay = overlay;
    this.onPick = onPick;
    this.ctx = overlay.getContext('2d');

    this.view = { lat: 24, lng: 15, zoom: 1 };
    this.flight = null;
    this.spin = { lat: 0, lng: 0 };
    this.pointers = new Map();
    this.markers = [];
    this.routes = [];
    this.selected = null;
    this.hovered = null;
    this.moving = true; // slow turn and ripples; the pause button switches it off
    this.touched = -Infinity;
    this.time = 0;
    this.dots = buildDots(null);

    this.setupWebGL();
    this.listen();
    this.refreshColors();
    new ResizeObserver(() => this.resize()).observe(overlay);
    this.resize();
    this.landReady = loadLandRings().then((rings) => {
      if (!rings) return false;
      this.dots = buildDots(rings);
      this.uploadDots();
      this.requestDraw();
      return true;
    });
  }

  setupWebGL() {
    const gl = this.dotsCanvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true });
    this.gl = gl;
    if (!gl) {
      this.flat = this.dotsCanvas.getContext('2d');
      return;
    }
    const start = () => {
      const program = createProgram(gl);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      const location = gl.getAttribLocation(program, 'a_dot');
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.uniforms = Object.fromEntries(
        ['u_turn', 'u_scale', 'u_shift', 'u_size', 'u_time', 'u_land', 'u_sea', 'u_glow', 'u_tint']
          .map((name) => [name, gl.getUniformLocation(program, name)]),
      );
      this.uploadDots();
    };
    start();
    this.dotsCanvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
    this.dotsCanvas.addEventListener('webglcontextrestored', () => {
      start();
      this.requestDraw();
    });
  }

  uploadDots() {
    if (this.gl) this.gl.bufferData(this.gl.ARRAY_BUFFER, this.dots, this.gl.STATIC_DRAW);
  }

  refreshColors() {
    const style = getComputedStyle(document.documentElement);
    const read = (name) => style.getPropertyValue(name).trim();
    this.colors = {
      land: read('--globe-land'), sea: read('--globe-sea'), ground: read('--color-background'),
      ink: read('--color-foreground'), place: read('--color-primary'),
      move: read('--tone-move'), done: read('--tone-done'), alert: read('--tone-alert'), wait: read('--tone-wait'),
    };
    this.font = `500 13px ${style.getPropertyValue('--font-body')}`;
    this.requestDraw();
  }

  /**
   * parcels: [{ id, name, tone, delivered, sender, last, dest }], places being {lat, lng, label} or null.
   */
  setParcels(parcels) {
    this.routes = [];
    const groups = new Map();
    const addMarker = (role, place, parcel) => {
      const key = `${role}:${place.lat.toFixed(1)}:${place.lng.toFixed(1)}`;
      if (!groups.has(key)) groups.set(key, { role, v: toVector(place.lat, place.lng), label: place.label, parcels: [] });
      groups.get(key).parcels.push(parcel);
    };
    for (const parcel of parcels) {
      const { sender, last, dest } = parcel;
      const v = (place) => toVector(place.lat, place.lng);
      if (sender) addMarker('sender', sender, parcel);
      if (dest) addMarker('dest', dest, parcel);
      if (last && !parcel.delivered) addMarker('last', last, parcel);
      const here = last || (parcel.delivered ? dest : sender);
      const travelled = sender && here ? buildArc(v(sender), v(here)) : null;
      const remaining = dest && here && !parcel.delivered ? buildArc(v(here), v(dest)) : null;
      this.routes.push({ id: parcel.id, tone: parcel.tone, travelled, remaining });
    }
    const order = { sender: 0, dest: 1, last: 2 };
    this.markers = [...groups.values()].sort((a, b) => order[a.role] - order[b.role]);
    this.hovered = null;
    this.requestDraw();
  }

  /** Highlights a parcel (others stay on the globe, dimmed) or clears the highlight with null. */
  select(id) {
    this.selected = id;
    this.requestDraw();
  }

  setMoving(moving) {
    this.moving = moving;
    this.requestDraw();
  }

  /* ----- camera ----- */

  /** Turn and zoom so every given place is in view. */
  frame(places, { instant = false } = {}) {
    if (!places.length) return this.flyTo({ zoom: 1 }, { instant });
    const vectors = places.map((place) => toVector(place.lat, place.lng));
    let centre = vectors.reduce((sum, v) => sum.map((n, i) => n + v[i]), [0, 0, 0]);
    const length = Math.hypot(...centre);
    centre = length < 0.05 ? vectors[0] : centre.map((n) => n / length);
    const spread = Math.max(...vectors.map((v) => angleBetween(centre, v)));
    // Arcs rise above the surface, so leave room beyond the outermost place.
    const zoom = clamp(0.72 / Math.sin(Math.min(spread * 1.12 + 0.12, Math.PI / 2)), 0.95, 4);
    this.flyTo({ lat: Math.asin(centre[1]) / RAD, lng: Math.atan2(centre[0], centre[2]) / RAD, zoom }, { instant });
  }

  flyTo(target, { instant = false } = {}) {
    this.spin = { lat: 0, lng: 0 };
    this.touched = performance.now();
    const to = { ...this.view, ...target };
    to.lat = clamp(to.lat, -80, 80);
    to.zoom = clamp(to.zoom, MIN_ZOOM, MAX_ZOOM);
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.view = to;
      this.flight = null;
    } else {
      to.lng = this.view.lng + ((((to.lng - this.view.lng + 180) % 360) + 360) % 360) - 180;
      const from = { ...this.view };
      const distance = Math.abs(to.lng - from.lng) + Math.abs(to.lat - from.lat);
      this.flight = { from, to, start: performance.now(), duration: clamp(420 + distance * 6, 420, 1200) };
    }
    this.requestDraw();
  }

  zoomBy(factor) {
    this.flyTo({ zoom: (this.flight ? this.flight.to.zoom : this.view.zoom) * factor });
  }

  /* ----- input ----- */

  listen() {
    const el = this.overlay;
    const point = (event) => {
      const box = el.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let travelled = 0;
    let pinch = 0;

    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      el.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, point(event));
      this.flight = null;
      this.spin = { lat: 0, lng: 0 };
      if (this.pointers.size === 1) travelled = 0;
      pinch = 0;
      this.touched = performance.now();
    });

    el.addEventListener('pointermove', (event) => {
      const now = point(event);
      const before = this.pointers.get(event.pointerId);
      if (!before) {
        this.hover(this.markerAt(now, 12));
        return;
      }
      this.pointers.set(event.pointerId, now);
      this.touched = performance.now();
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const gap = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.view.zoom = clamp(this.view.zoom * (gap / pinch), MIN_ZOOM, MAX_ZOOM);
        pinch = gap;
        travelled = 99;
      } else {
        const dx = now.x - before.x;
        const dy = now.y - before.y;
        travelled += Math.hypot(dx, dy);
        if (travelled < 4) return;
        el.classList.add('is-dragging');
        const degrees = 1 / (this.radius * RAD);
        this.spin = { lng: -dx * degrees, lat: dy * degrees };
        this.turn(this.spin.lng, this.spin.lat);
      }
      this.requestDraw();
    });

    const release = (event) => {
      if (!this.pointers.delete(event.pointerId)) return;
      pinch = 0;
      el.classList.remove('is-dragging');
      if (performance.now() - this.touched > 80) this.spin = { lat: 0, lng: 0 };
      if (event.type === 'pointerup' && travelled < 4) {
        this.pick(this.markerAt(point(event), event.pointerType === 'mouse' ? 12 : 24));
      }
      this.requestDraw();
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('pointerleave', () => this.hover(null));

    el.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.flight = null;
      this.touched = performance.now();
      const amount = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      this.view.zoom = clamp(this.view.zoom * Math.exp(-amount * 0.0015), MIN_ZOOM, MAX_ZOOM);
      this.requestDraw();
    }, { passive: false });

    el.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const step = 12 / this.view.zoom;
      const { lat, lng } = this.flight ? this.flight.to : this.view;
      const moves = {
        ArrowLeft: () => this.flyTo({ lng: lng - step }),
        ArrowRight: () => this.flyTo({ lng: lng + step }),
        ArrowUp: () => this.flyTo({ lat: lat + step }),
        ArrowDown: () => this.flyTo({ lat: lat - step }),
        '+': () => this.zoomBy(1.4),
        '=': () => this.zoomBy(1.4),
        '-': () => this.zoomBy(1 / 1.4),
        0: () => this.flyTo({ zoom: 1 }),
      };
      if (moves[event.key]) {
        event.preventDefault();
        moves[event.key]();
      }
    });
  }

  turn(lng, lat) {
    this.view.lng += lng;
    this.view.lat = clamp(this.view.lat + lat, -80, 80);
  }

  markerAt({ x, y }, reach) {
    let best = null;
    let bestDistance = reach;
    for (const marker of this.markers) {
      const p = this.project(marker.v);
      if (p.z < 0) continue;
      // On a tie the later marker wins: last known location is drawn on top.
      const distance = Math.hypot(p.x - x, p.y - y);
      if (distance <= bestDistance) {
        best = marker;
        bestDistance = distance;
      }
    }
    return best;
  }

  hover(marker) {
    if (marker === this.hovered) return;
    this.hovered = marker;
    this.overlay.classList.toggle('is-over-marker', Boolean(marker));
    this.requestDraw();
  }

  // Several parcels can share a marker; repeated clicks step through them.
  pick(marker) {
    if (!marker) return;
    const ids = marker.parcels.map((parcel) => parcel.id);
    this.onPick(ids[(ids.indexOf(this.selected) + 1) % ids.length]);
  }

  /* ----- drawing ----- */

  resize() {
    const { clientWidth: width, clientHeight: height } = this.overlay;
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    // On narrow screens the buttons take a strip on the right; centre the globe in the rest.
    this.room = width < 600 ? width - 60 : width;
    this.centre = this.room / 2;
    this.ratio = Math.min(devicePixelRatio || 1, 2);
    for (const canvas of [this.dotsCanvas, this.overlay]) {
      canvas.width = Math.round(width * this.ratio);
      canvas.height = Math.round(height * this.ratio);
    }
    this.draw(); // resizing cleared both canvases
  }

  get radius() {
    return (Math.min(this.room, this.height) / 2) * 0.86 * this.view.zoom;
  }

  project(v) {
    const { cosLng, sinLng, cosLat, sinLat } = this.angles;
    const depth = v[0] * sinLng + v[2] * cosLng;
    const x = v[0] * cosLng - v[2] * sinLng;
    const y = cosLat * v[1] - sinLat * depth;
    return {
      x: this.centre + x * this.radius,
      y: this.height / 2 - y * this.radius,
      z: sinLat * v[1] + cosLat * depth,
      hidden: sinLat * v[1] + cosLat * depth < 0 && x * x + y * y < 1,
    };
  }

  requestDraw() {
    if (this.frameId) return;
    this.frameId = requestAnimationFrame((now) => {
      this.frameId = 0;
      const elapsed = Math.min((now - (this.lastFrame || now)) / 1000, 0.05);
      this.lastFrame = now;
      const animating = this.advance(now, elapsed);
      this.draw();
      if (animating) this.requestDraw();
      else this.lastFrame = 0;
    });
  }

  /** Moves the camera along; returns whether another frame is needed. */
  advance(now, elapsed) {
    if (this.flight) {
      const { from, to, start, duration } = this.flight;
      const t = clamp((now - start) / duration, 0, 1);
      const eased = 1 - (1 - t) ** 3;
      for (const key of ['lat', 'lng', 'zoom']) this.view[key] = from[key] + (to[key] - from[key]) * eased;
      if (t === 1) this.flight = null;
      return true;
    }
    if (!this.pointers.size && Math.hypot(this.spin.lng, this.spin.lat) > 0.01) {
      this.spin.lng *= 0.94;
      this.spin.lat *= 0.94;
      this.turn(this.spin.lng, this.spin.lat);
      return true;
    }
    if (!this.moving) return false;
    this.time += elapsed;
    const idle = !this.pointers.size && !this.selected && !this.hovered && now - this.touched > 5000;
    if (idle) this.view.lng += elapsed * 3;
    return true;
  }

  draw() {
    if (!this.width) return;
    const { lat, lng } = this.view;
    this.angles = {
      cosLng: Math.cos(lng * RAD), sinLng: Math.sin(lng * RAD),
      cosLat: Math.cos(lat * RAD), sinLat: Math.sin(lat * RAD),
    };
    if (this.gl) this.drawDots();
    else this.drawDotsFlat();
    this.drawOverlay();
  }

  get dotSize() {
    return clamp(this.radius * 0.0105, 1.6, 9);
  }

  drawDots() {
    const { gl, uniforms, colors, radius } = this;
    if (gl.isContextLost()) return;
    const { cosLng, sinLng, cosLat, sinLat } = this.angles;
    const glows = new Float32Array(MAX_GLOWS * 4);
    const tints = new Float32Array(MAX_GLOWS * 3);
    const lit = this.markers
      .filter((marker) => marker.role === 'last')
      .sort((a, b) => Number(this.isSelected(b)) - Number(this.isSelected(a)))
      .slice(0, MAX_GLOWS);
    lit.forEach((marker, i) => {
      glows.set([...marker.v, this.selected && !this.isSelected(marker) ? 0.35 : 1], i * 4);
      tints.set(hexToRgb(colors[this.toneOf(marker)]), i * 3);
    });

    gl.viewport(0, 0, this.dotsCanvas.width, this.dotsCanvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(uniforms.u_turn, cosLng, sinLng, cosLat, sinLat);
    gl.uniform2f(uniforms.u_scale, (2 * radius) / this.width, (2 * radius) / this.height);
    gl.uniform1f(uniforms.u_shift, (2 * this.centre) / this.width - 1);
    gl.uniform1f(uniforms.u_size, this.dotSize * this.ratio);
    gl.uniform1f(uniforms.u_time, this.time);
    gl.uniform3fv(uniforms.u_land, hexToRgb(colors.land));
    gl.uniform3fv(uniforms.u_sea, hexToRgb(colors.sea));
    gl.uniform4fv(uniforms.u_glow, glows);
    gl.uniform3fv(uniforms.u_tint, tints);
    gl.drawArrays(gl.POINTS, 0, DOTS);
  }

  // Without WebGL: front dots only, no ripples.
  drawDotsFlat() {
    const ctx = this.flat;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    for (const land of [0, 1]) {
      const size = this.dotSize * (land ? 0.8 : 0.5);
      ctx.fillStyle = land ? this.colors.land : this.colors.sea;
      for (let i = 0; i < this.dots.length; i += 4) {
        if (this.dots[i + 3] !== land) continue;
        const p = this.project([this.dots[i], this.dots[i + 1], this.dots[i + 2]]);
        if (p.z > 0) ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }
    }
  }

  isSelected(marker) {
    return marker.parcels.some((parcel) => parcel.id === this.selected);
  }

  toneOf(marker) {
    const chosen = marker.parcels.find((parcel) => parcel.id === this.selected);
    if (chosen) return chosen.tone;
    return marker.parcels.find((parcel) => parcel.tone === 'alert')?.tone || marker.parcels[0].tone;
  }

  drawOverlay() {
    const { ctx } = this;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const routes = [...this.routes].sort((a, b) => Number(a.id === this.selected) - Number(b.id === this.selected));
    for (const route of routes) {
      const strength = !this.selected || route.id === this.selected ? 1 : 0.25;
      const width = route.id === this.selected ? 2.75 : 2;
      this.drawArc(route.travelled, this.colors[route.tone], width, strength, false);
      this.drawArc(route.remaining, this.colors[route.tone], width, strength * 0.85, true);
    }
    for (const marker of this.markers) if (!this.isSelected(marker)) this.drawMarker(marker);
    for (const marker of this.markers) if (this.isSelected(marker)) this.drawMarker(marker);
    this.drawLabels();
  }

  drawArc(points, color, width, strength, dashed) {
    if (!points) return;
    const { ctx } = this;
    const projected = points.map((v) => this.project(v));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [1, width * 2.6] : []);
    for (const hidden of [true, false]) {
      ctx.globalAlpha = strength * (hidden ? 0.36 : 1);
      ctx.beginPath();
      let drawing = false;
      for (let i = 1; i < projected.length; i++) {
        if (projected[i].hidden !== hidden) {
          drawing = false;
          continue;
        }
        if (!drawing) ctx.moveTo(projected[i - 1].x, projected[i - 1].y);
        ctx.lineTo(projected[i].x, projected[i].y);
        drawing = true;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  // The three shapes nest, so markers at the same spot stay readable:
  // sender = ring, delivery = square, last known location = filled dot.
  drawMarker(marker) {
    const { ctx, colors } = this;
    const { x, y, z } = this.project(marker.v);
    const dimmed = this.selected && !this.isSelected(marker);
    const scale = (this.isSelected(marker) || marker === this.hovered ? 1.25 : 1) * (z < 0 ? 0.8 : 1);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.globalAlpha = (z < 0 ? 0.6 : 1) * (dimmed ? 0.45 : 1);

    if (marker.role === 'last') {
      ctx.fillStyle = colors[this.toneOf(marker)];
      ctx.strokeStyle = colors.ground;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      const delivered = marker.role === 'dest' && marker.parcels.every((parcel) => parcel.delivered);
      ctx.fillStyle = delivered ? colors.done : colors.ground;
      ctx.strokeStyle = delivered ? colors.done : colors.place;
      ctx.lineWidth = 2.25;
      ctx.beginPath();
      if (marker.role === 'sender') ctx.arc(0, 0, 7, 0, Math.PI * 2);
      else ctx.roundRect(-7.5, -7.5, 15, 15, 3);
      ctx.fill();
      ctx.stroke();
      if (delivered) {
        ctx.strokeStyle = colors.ground;
        ctx.beginPath();
        ctx.moveTo(-3.5, 0.3);
        ctx.lineTo(-1, 3);
        ctx.lineTo(3.8, -2.6);
        ctx.stroke();
      }
    }

    if (marker.parcels.length > 1 && z > 0) {
      ctx.font = this.font.replace('13px', '11px');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.arc(10, -10, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = colors.ground;
      ctx.fillText(String(marker.parcels.length), 10, -9.5);
    }
    ctx.restore();
  }

  labelsToDraw() {
    const names = (marker) => (marker.parcels.length > 1 ? `${marker.parcels.length} parcels` : marker.parcels[0].name);
    const labels = [];
    for (const marker of this.markers) {
      const selected = this.isSelected(marker);
      if (marker === this.hovered) labels.push({ marker, rank: 0, text: `${names(marker)}: ${marker.label}` });
      else if (selected) labels.push({ marker, rank: 1, text: marker.label });
      else if (!this.selected && (marker.role === 'last' || (marker.role === 'dest' && marker.parcels.every((p) => p.delivered)))) {
        labels.push({ marker, rank: 2, text: names(marker) });
      }
    }
    return labels.sort((a, b) => a.rank - b.rank);
  }

  drawLabels() {
    const { ctx, colors } = this;
    ctx.font = this.font;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const spots = this.markers.map((marker) => this.project(marker.v)).filter((p) => p.z > 0);
    const taken = [];
    for (const { marker, text, rank } of this.labelsToDraw()) {
      const p = this.project(marker.v);
      if (p.z < 0.05) continue;
      const w = ctx.measureText(text).width;
      const others = spots
        .filter((spot) => Math.hypot(spot.x - p.x, spot.y - p.y) > 5)
        .map((spot) => ({ x: spot.x - 7, y: spot.y - 7, w: 14, h: 14 }));
      const free = (box) => box.x > 8 && box.x + w < this.width - 8
        && ![...taken, ...others].some((t) => box.x < t.x + t.w + 3 && t.x < box.x + w + 3 && box.y < t.y + t.h && t.y < box.y + box.h);
      // Right of the marker, then left, below, above.
      const boxes = [[14, -10], [-14 - w, -10], [-w / 2, 12], [-w / 2, -32]]
        .map(([dx, dy]) => ({ x: p.x + dx, y: p.y + dy, w, h: 20 }));
      const box = boxes.find(free) || (rank < 2 && boxes[2]);
      if (!box) continue;
      taken.push(box);
      ctx.lineWidth = 4;
      ctx.strokeStyle = colors.ground;
      ctx.strokeText(text, box.x, box.y + 10);
      ctx.fillStyle = colors.ink;
      ctx.fillText(text, box.x, box.y + 10);
    }
  }
}
