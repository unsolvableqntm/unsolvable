// Keccak-256 proof of work on the GPU (WebGPU). Same search as the CPU miners:
// hash = keccak256(sealHash ‖ nonce as 8 bytes little-endian), candidates pre-filtered on the hash's
// top 32 bits on the GPU, then checked exactly in JavaScript before they are submitted.
const WG = 256, ITER = 32;
const ROTC = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
// Fully unrolled Keccak-f[1600] round body: 25 lanes in registers (vec2 = lo, hi), constant rotations.
function rot(v, n) {
  if (n === 0) return v;
  if (n === 32) return `${v}.yx`;
  if (n < 32) return `vec2<u32>((${v}.x << ${n}u) | (${v}.y >> ${32 - n}u), (${v}.y << ${n}u) | (${v}.x >> ${32 - n}u))`;
  const m = n - 32;
  return `vec2<u32>((${v}.y << ${m}u) | (${v}.x >> ${32 - m}u), (${v}.x << ${m}u) | (${v}.y >> ${32 - m}u))`;
}
function keccakWGSL() {
  const L = [];
  L.push('fn keccakTop(lo: u32) -> u32 {');
  for (let i = 0; i < 4; i++) L.push(`  var a${i} = vec2<u32>(P.seal[${2 * i}], P.seal[${2 * i + 1}]);`);
  L.push('  var a4 = vec2<u32>(lo, P.hi);', '  var a5 = vec2<u32>(1u, 0u);');
  for (let i = 6; i < 25; i++) L.push(`  var a${i} = vec2<u32>(0u, ${i === 16 ? '0x80000000u' : '0u'});`);
  L.push('  for (var r = 0u; r < 24u; r++) {');
  for (let x = 0; x < 5; x++) L.push(`    let c${x} = a${x} ^ a${x + 5} ^ a${x + 10} ^ a${x + 15} ^ a${x + 20};`);
  for (let x = 0; x < 5; x++) L.push(`    let d${x} = c${(x + 4) % 5} ^ ${rot(`c${(x + 1) % 5}`, 1)};`);
  for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
    const src = x + 5 * y, dst = y + 5 * ((2 * x + 3 * y) % 5);
    L.push(`    let t${src} = a${src} ^ d${x};`);
    L.push(`    let b${dst} = ${rot(`t${src}`, ROTC[src])};`);
  }
  for (let y = 0; y < 25; y += 5) for (let x = 0; x < 5; x++) L.push(`    a${y + x} = b${y + x} ^ (~b${y + ((x + 1) % 5)} & b${y + ((x + 2) % 5)});`);
  L.push('    a0 = a0 ^ vec2<u32>(RC_LO[r], RC_HI[r]);', '  }');
  L.push('  let w = a0.x;', '  return ((w & 0xffu) << 24u) | ((w & 0xff00u) << 8u) | ((w >> 8u) & 0xff00u) | (w >> 24u);', '}');
  return L.join('\n');
}
const KECCAK = keccakWGSL();
const SHADER = /* wgsl */`
struct Params { seal: array<u32, 8>, hi: u32, base: u32, tTop: u32, pad: u32 };
struct Out { found: atomic<u32>, nonce: u32, dbg: u32, pad: u32 };
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> O: Out;

const RC_LO = array<u32, 24>(0x00000001u, 0x00008082u, 0x0000808Au, 0x80008000u, 0x0000808Bu, 0x80000001u, 0x80008081u, 0x00008009u,
  0x0000008Au, 0x00000088u, 0x80008009u, 0x8000000Au, 0x8000808Bu, 0x0000008Bu, 0x00008089u, 0x00008003u,
  0x00008002u, 0x00000080u, 0x0000800Au, 0x8000000Au, 0x80008081u, 0x00008080u, 0x80000001u, 0x80008008u);
const RC_HI = array<u32, 24>(0x00000000u, 0x00000000u, 0x80000000u, 0x80000000u, 0x00000000u, 0x00000000u, 0x80000000u, 0x80000000u,
  0x00000000u, 0x00000000u, 0x00000000u, 0x00000000u, 0x00000000u, 0x80000000u, 0x80000000u, 0x80000000u,
  0x80000000u, 0x80000000u, 0x00000000u, 0x80000000u, 0x80000000u, 0x80000000u, 0x00000000u, 0x80000000u);

${KECCAK}

@compute @workgroup_size(${WG})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let start = P.base + gid.x * ${ITER}u;
  for (var i = 0u; i < ${ITER}u; i++) {
    let lo = start + i;
    let top = keccakTop(lo);
    if (gid.x == 0u && i == 0u) { O.dbg = top; }
    if (top <= P.tTop) {
      if (atomicExchange(&O.found, 1u) == 0u) { O.nonce = lo; }
      return;
    }
  }
}`;

export class GpuMiner {
  static async create() {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no GPU adapter');
    const device = await adapter.requestDevice();
    const m = new GpuMiner(); m.device = device; m.adapter = adapter;
    m.pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
    m.params = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    m.out = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    m.read = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    m.bind = device.createBindGroup({ layout: m.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: m.params } }, { binding: 1, resource: { buffer: m.out } }] });
    m.groups = 1024; // grows until a dispatch takes ~60 ms
    return m;
  }
  // One dispatch: returns { nonce (BigInt) | null, dbg (top word of the hash of `base`), count }
  async run(seal32, hi, base, tTop) {
    const d = this.device, p = new Uint32Array(12);
    p.set(seal32, 0); p[8] = hi; p[9] = base >>> 0; p[10] = tTop >>> 0;
    d.queue.writeBuffer(this.params, 0, p);
    d.queue.writeBuffer(this.out, 0, new Uint32Array(4));
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, this.bind); pass.dispatchWorkgroups(this.groups); pass.end();
    enc.copyBufferToBuffer(this.out, 0, this.read, 0, 16);
    d.queue.submit([enc.finish()]);
    await this.read.mapAsync(GPUMapMode.READ);
    const r = new Uint32Array(this.read.getMappedRange().slice(0));
    this.read.unmap();
    return { nonce: r[0] ? (BigInt(hi) << 32n) | BigInt(r[1]) : null, dbg: r[2], count: this.groups * WG * ITER };
  }
}
