// What a theme does to the finished 3D picture (themes.js: world.post):
// 256 dithered colours, four shades of green, one ink on white paper,
// letters, the cells of a spreadsheet.
//
// The world is drawn small first (one or a few pixels per block of the
// screen), then two passes make it into the look:
//   fold   one pixel per block: its colour (and which letter)
//   show   the blocks on the canvas, with letters or grid lines on them
//
// Blocks are whole pixels of the screen, so they are all the same size.

import * as THREE from '../vendor/three.module.min.js';

const VERTEX = `
void main() {
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}`;

/// Shared by the fold passes. `at`: the block; `sub`: how many pixels of
/// the small picture make one block.
const FOLD_HEAD = `
precision highp float;
uniform sampler2D picture;
uniform sampler2D depth;
uniform ivec2 sub;
vec3 toScreen( vec3 c ) {
  return mix( c * 12.92, 1.055 * pow( max( c, vec3( 1e-6 ) ), vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c ) );
}
vec3 pixel( ivec2 p ) {
  return toScreen( texelFetch( picture, clamp( p, ivec2( 0 ), textureSize( picture, 0 ) - 1 ), 0 ).rgb );
}
float luma( vec3 c ) {
  return dot( c, vec3( 0.299, 0.587, 0.114 ) );
}
// The ordered (Bayer) pattern, 8 by 8: every value from 0 to 1 once.
float bayer( ivec2 p ) {
  int y = p.y & 7;
  int q = ( p.x & 7 ) ^ y;
  int v = ( ( q & 1 ) << 5 ) | ( ( y & 1 ) << 4 ) | ( ( q & 2 ) << 2 ) | ( ( y & 2 ) << 1 ) | ( ( q & 4 ) >> 1 ) | ( ( y & 4 ) >> 2 );
  return ( float( v ) + 0.5 ) / 64.0;
}
float deep( ivec2 p ) {
  return texelFetch( depth, clamp( p, ivec2( 0 ), textureSize( depth, 0 ) - 1 ), 0 ).x;
}
// How much an outline or a crease goes through here. What the depth buffer
// holds is even over any flat surface, so only its bends count; in
// proportion to 1 - depth they weigh the same near and far.
float edge( ivec2 p ) {
  float d = deep( p );
  float h = deep( p + ivec2( 1, 0 ) ) + deep( p - ivec2( 1, 0 ) ) - 2.0 * d;
  float v = deep( p + ivec2( 0, 1 ) ) + deep( p - ivec2( 0, 1 ) ) - 2.0 * d;
  return max( abs( h ), abs( v ) ) / ( 1.0 - d + 2e-5 );
}
`;

/// Letters for even light, from none to full (ascii).
const RAMP = 16;
const EVEN = ' .:-=+*oxsnaXm%#8&@W';

/// The modes: `sub`, pixels of the small picture per block (across, up);
/// `depth`, whether the pass looks at it; `fold`, its code; `show`, how the
/// blocks go on the canvas.
export const MODES = {
  // A few levels of red, green and blue, the ones between as a pattern.
  dither: {
    sub: [1, 1],
    smooth: true,
    show: 'plain',
    uniforms: (s) => ({ levels: { value: new THREE.Vector3(...(Array.isArray(s.levels) ? s.levels : [s.levels, s.levels, s.levels])) }, spread: { value: s.spread ?? 1 } }),
    fold: `
uniform vec3 levels;
uniform float spread;
void main() {
  ivec2 at = ivec2( gl_FragCoord.xy );
  vec3 c = pixel( at );
  float b = ( bayer( at ) - 0.5 ) * spread;
  gl_FragColor = vec4( floor( c * ( levels - 1.0 ) + 0.5 + b ) / ( levels - 1.0 ), 1.0 );
}`,
  },
  // Four shades, dark to light, with outlines in the darkest.
  shades: {
    sub: [1, 1],
    smooth: true,
    depth: true,
    show: 'plain',
    uniforms: (s) => ({ shades: { value: s.colors.map((c) => new THREE.Vector3(...screenColour(c))) } }),
    fold: `
uniform vec3 shades[ 4 ];
void main() {
  ivec2 at = ivec2( gl_FragCoord.xy );
  float v = clamp( ( luma( pixel( at ) ) - 0.1 ) / 0.86, 0.0, 1.0 );
  int i = int( floor( v * 3.0 + 0.5 + ( bayer( at ) - 0.5 ) * 0.55 ) );
  if ( edge( at ) > 0.12 ) i -= 1;
  gl_FragColor = vec4( shades[ clamp( i, 0, 3 ) ], 1.0 );
}`,
  },
  // Black on white: a pattern for the greys, and lines around things.
  ink: {
    sub: [1, 1],
    smooth: true,
    depth: true,
    show: 'plain',
    uniforms: () => ({}),
    fold: `
void main() {
  ivec2 at = ivec2( gl_FragCoord.xy );
  float v = luma( pixel( at ) );
  float ink = step( bayer( at ), clamp( ( v - 0.04 ) * 1.06, 0.0, 1.0 ) );
  // Lines are black on light things and white on dark ones.
  if ( edge( at ) > 0.1 ) ink = v > 0.3 ? 0.0 : 1.0;
  gl_FragColor = vec4( vec3( ink ), 1.0 );
}`,
  },
  // A letter for each block, in the block's colour: where something ends in
  // it, the letter whose strokes are most like the light there; elsewhere
  // one with as much ink as there is light.
  ascii: {
    sub: [2, 4],
    show: 'glyphs',
    uniforms: (s) => ({ shapes: { value: null }, count: { value: 0 }, ramp: { value: null }, tone: { value: s.tone || 1.7 } }),
    fold: `
uniform sampler2D shapes;
uniform int count;
uniform int ramp[ ${RAMP} ];
uniform float tone;
void main() {
  ivec2 at = ivec2( gl_FragCoord.xy ) * sub;
  vec3 sum = vec3( 0.0 );
  float v[ 8 ];
  for ( int j = 0; j < 4; j ++ ) for ( int i = 0; i < 2; i ++ ) {
    vec3 c = pixel( at + ivec2( i, 3 - j ) );
    sum += c;
    // Darker than it is: a field in the sun is not all of it the fullest
    // letter there is. (The colour keeps the light.)
    v[ j * 2 + i ] = pow( max( c.r, max( c.g, c.b ) ), tone );
  }
  vec3 mean = sum / 8.0;
  float mid = 0.0;
  float low = 1.0;
  float high = 0.0;
  for ( int i = 0; i < 8; i ++ ) {
    mid += v[ i ] / 8.0;
    low = min( low, v[ i ] );
    high = max( high, v[ i ] );
  }
  // More contrast inside the block, so that edges choose the letter.
  vec4 a = vec4( v[ 0 ], v[ 1 ], v[ 2 ], v[ 3 ] );
  vec4 b = vec4( v[ 4 ], v[ 5 ], v[ 6 ], v[ 7 ] );
  a = clamp( ( mid + ( a - mid ) * 2.2 ) * 1.12, 0.0, 1.0 );
  b = clamp( ( mid + ( b - mid ) * 2.2 ) * 1.12, 0.0, 1.0 );
  int glyph = ramp[ clamp( int( mid * float( ${RAMP - 1} ) + bayer( at / sub ) ), 0, ${RAMP - 1} ) ];
  if ( high - low > 0.16 ) {
    float best = 1e9;
    for ( int g = 0; g < count; g ++ ) {
      vec4 da = a - texelFetch( shapes, ivec2( g, 0 ), 0 );
      vec4 db = b - texelFetch( shapes, ivec2( g, 1 ), 0 );
      float d = dot( da, da ) + dot( db, db );
      if ( d < best ) { best = d; glyph = g; }
    }
  }
  float peak = max( mean.r, max( mean.g, mean.b ) );
  vec3 colour = peak > 0.004 ? mean / peak * ( 0.5 + 0.5 * peak ) : vec3( 0.0 );
  gl_FragColor = vec4( colour, float( glyph ) / 255.0 );
}`,
  },
  // The cells of a spreadsheet, filled in.
  cells: {
    sub: [2, 2],
    show: 'grid',
    uniforms: () => ({}),
    fold: `
void main() {
  ivec2 at = ivec2( gl_FragCoord.xy ) * sub;
  vec3 c = ( pixel( at ) + pixel( at + ivec2( 1, 0 ) ) + pixel( at + ivec2( 0, 1 ) ) + pixel( at + ivec2( 1, 1 ) ) ) / 4.0;
  gl_FragColor = vec4( floor( c * 24.0 + 0.5 ) / 24.0, 1.0 );
}`,
  },
};

/// `origin`, `offset`, `size`: see Post.frame. `at`: the block, `in`: the
/// pixel inside it (from its lower left corner).
const SHOW_HEAD = `
precision highp float;
uniform sampler2D blocks;
uniform ivec2 origin;
uniform ivec2 offset;
uniform ivec2 size;
`;
const SHOW = {
  plain: `
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) - origin + offset;
  gl_FragColor = vec4( texelFetch( blocks, p / size, 0 ).rgb, 1.0 );
}`,
  glyphs: `
uniform sampler2D atlas;
uniform vec3 paper;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) - origin + offset;
  ivec2 at = p / size;
  ivec2 in_ = p - at * size;
  vec4 c = texelFetch( blocks, at, 0 );
  int glyph = int( c.a * 255.0 + 0.5 );
  float ink = texelFetch( atlas, ivec2( glyph * size.x + in_.x, in_.y ), 0 ).r;
  gl_FragColor = vec4( mix( paper, c.rgb, ink ), 1.0 );
}`,
  grid: `
uniform vec3 line;
uniform int thick;
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) - origin + offset;
  ivec2 at = p / size;
  ivec2 in_ = p - at * size;
  vec3 c = texelFetch( blocks, at, 0 ).rgb;
  // Empty (white) cells show the sheet's lines, filled ones a hint of them.
  float empty = step( 0.985, min( c.r, min( c.g, c.b ) ) );
  bool on = in_.x >= size.x - thick || in_.y < thick;
  gl_FragColor = vec4( on ? mix( c * 0.93, line, empty ) : c, 1.0 );
}`,
};

/// '#rrggbb' as the screen shows it, 0 to 1.
function screenColour(c) {
  const n = parseInt(c.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const FIRST = 32;
const LAST = 126;

/// The letters (space to ~), one after another, w × h pixels each, and how
/// much ink each has in the eight parts of its block.
function letters(w, h) {
  const n = LAST - FIRST + 1;
  const c = document.createElement('canvas');
  c.width = w * n;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, h);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  // As large as fits the width of a block (0.6 em in these fonts).
  g.font = `700 ${Math.min(h * 0.98, w / 0.58)}px ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace`;
  for (let i = 0; i < n; i++) {
    g.save();
    g.beginPath();
    g.rect(i * w, 0, w, h);
    g.clip();
    g.fillText(String.fromCharCode(FIRST + i), i * w + w / 2, h * 0.53);
    g.restore();
  }
  const d = g.getImageData(0, 0, c.width, h).data;
  // Rows from the bottom up, as the picture's are.
  const atlas = new Uint8Array(c.width * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < c.width; x++) atlas[(h - 1 - y) * c.width + x] = d[(y * c.width + x) * 4];
  const parts = new Float32Array(n * 8);
  let most = 0;
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < 8; p++) {
      const x0 = i * w + Math.floor(((p % 2) * w) / 2);
      const x1 = i * w + Math.floor((((p % 2) + 1) * w) / 2);
      const y0 = Math.floor((Math.floor(p / 2) * h) / 4);
      const y1 = Math.max(y0 + 1, Math.floor(((Math.floor(p / 2) + 1) * h) / 4));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += d[(y * c.width + x) * 4];
      parts[i * 8 + p] = sum / (255 * Math.max(1, (x1 - x0) * (y1 - y0)));
      most = Math.max(most, parts[i * 8 + p]);
    }
  }
  // How much ink each of the letters for even light has, and which of them
  // comes nearest at every step.
  const ink = [...EVEN].map((ch) => {
    const i = ch.charCodeAt(0) - FIRST;
    return { i, v: parts.subarray(i * 8, i * 8 + 8).reduce((a, b) => a + b, 0) };
  });
  const full = Math.max(...ink.map((l) => l.v));
  const ramp = Array.from({ length: RAMP }, (_, k) => ink.reduce((a, b) => (Math.abs(b.v - (full * k) / (RAMP - 1)) < Math.abs(a.v - (full * k) / (RAMP - 1)) ? b : a)).i);
  // Two rows of n: the upper four parts, the lower four.
  const shapes = new Uint8Array(n * 2 * 4);
  for (let i = 0; i < n; i++) for (let p = 0; p < 8; p++) shapes[((p < 4 ? 0 : n) + i) * 4 + (p % 4)] = Math.round((parts[i * 8 + p] / most) * 255);
  const plain = (data, width, height, format) => {
    const t = new THREE.DataTexture(data, width, height, format);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  };
  return { n, ramp, atlas: plain(atlas, c.width, h, THREE.RedFormat), shapes: plain(shapes, n, 2, THREE.RGBAFormat) };
}

export class Post {
  /// r: the WebGLRenderer. spec: { mode, px (the block's side) or cell:
  /// [w, h] (CSS pixels), crisp (labels are drawn over the result, as they
  /// are), … } — the rest is the mode's own.
  constructor(r, spec) {
    this.r = r;
    this.spec = spec;
    this.mode = MODES[spec.mode];
    this.crisp = !!spec.crisp;
    this.views = new Map();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
  }

  /// The targets and materials of one view (the whole canvas, or the small
  /// one inside it), made again when its size changes.
  view(name, W, H, fine) {
    const { spec, mode } = this;
    const ratio = this.r.getPixelRatio() * (fine ? 0.6 : 1);
    const cell = spec.cell || [spec.px, spec.px];
    const w = Math.max(1, Math.round(cell[0] * ratio));
    const h = Math.max(1, Math.round(cell[1] * ratio));
    const nx = Math.ceil(W / w);
    const ny = Math.ceil(H / h);
    const key = `${nx},${ny},${w},${h}`;
    let v = this.views.get(name);
    if (v && v.key === key) return v;
    if (v) this.drop(v);
    const small = new THREE.WebGLRenderTarget(nx * mode.sub[0], ny * mode.sub[1], {
      colorSpace: THREE.SRGBColorSpace,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      samples: mode.smooth ? 4 : 0,
    });
    if (mode.depth || this.crisp) {
      small.depthTexture = new THREE.DepthTexture(small.width, small.height, THREE.UnsignedIntType);
      small.depthTexture.minFilter = small.depthTexture.magFilter = THREE.NearestFilter;
    }
    const folded = new THREE.WebGLRenderTarget(nx, ny, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
    const material = (fragmentShader, uniforms) =>
      new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader, depthTest: false, depthWrite: false, toneMapped: false });
    const fold = material(FOLD_HEAD + mode.fold, {
      picture: { value: small.texture },
      depth: { value: small.depthTexture || null },
      sub: { value: new THREE.Vector2(...mode.sub) },
      ...mode.uniforms(spec),
    });
    const show = material(SHOW_HEAD + SHOW[mode.show], {
      blocks: { value: folded.texture },
      origin: { value: new THREE.Vector2() },
      offset: { value: new THREE.Vector2() },
      size: { value: new THREE.Vector2(w, h) },
      paper: { value: new THREE.Vector3(...screenColour(spec.paper || '#000000')) },
      line: { value: new THREE.Vector3(...screenColour(spec.line || '#d6d6d6')) },
      thick: { value: Math.max(1, Math.round(this.r.getPixelRatio() * 0.75)) },
      atlas: { value: null },
    });
    v = { key, nx, ny, w, h, small, folded, fold, show, ox: Math.floor((nx * w - W) / 2), oy: Math.floor((ny * h - H) / 2), letters: null };
    if (mode.show === 'glyphs') {
      v.letters = letters(w, h);
      fold.uniforms.shapes.value = v.letters.shapes;
      fold.uniforms.count.value = v.letters.n;
      fold.uniforms.ramp.value = v.letters.ramp;
      show.uniforms.atlas.value = v.letters.atlas;
    }
    show.uniforms.offset.value.set(v.ox, v.oy);
    this.views.set(name, v);
    return v;
  }

  drop(v) {
    if (v.small.depthTexture) v.small.depthTexture.dispose();
    v.small.dispose();
    v.folded.dispose();
    v.fold.dispose();
    v.show.dispose();
    if (v.letters) {
      v.letters.atlas.dispose();
      v.letters.shapes.dispose();
    }
  }

  dispose() {
    for (const v of this.views.values()) this.drop(v);
    this.views.clear();
    this.quad.geometry.dispose();
  }

  /// One view. `rect`: where on the canvas, { x, y, w, h } from the lower
  /// left (in the renderer's own pixels), or null for all of it (`name`
  /// tells the views apart, `fine` makes the blocks smaller).
  /// `paint({ w, h, x, y, width, height })` draws the scene: the blocks
  /// reach a little past the view on every side, so of a view w × h pixels
  /// large, it is asked for the part from (x, y), width × height.
  frame(name, rect, fine, paint) {
    const { r } = this;
    const ratio = r.getPixelRatio();
    const buf = r.getDrawingBufferSize(this.buf || (this.buf = new THREE.Vector2()));
    const W = rect ? Math.round(rect.w * ratio) : buf.x;
    const H = rect ? Math.round(rect.h * ratio) : buf.y;
    const v = this.view(name, W, H, fine);
    r.setRenderTarget(v.small);
    paint({ w: W, h: H, x: -v.ox, y: -v.oy, width: v.nx * v.w, height: v.ny * v.h });
    r.setRenderTarget(v.folded);
    this.quad.material = v.fold;
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    this.quad.material = v.show;
    v.show.uniforms.origin.value.set(rect ? Math.round(rect.x * ratio) : 0, rect ? Math.round(rect.y * ratio) : 0);
    if (rect) {
      const size = r.getSize(this.size || (this.size = new THREE.Vector2()));
      r.setScissorTest(true);
      r.setViewport(rect.x, rect.y, rect.w, rect.h);
      r.setScissor(rect.x, rect.y, rect.w, rect.h);
      r.render(this.scene, this.camera);
      r.setScissorTest(false);
      r.setViewport(0, 0, size.x, size.y);
    } else r.render(this.scene, this.camera);
    return v;
  }
}
