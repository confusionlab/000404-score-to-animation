import * as THREE from 'three';
import {
  fingerboardCentreZ,
  fingerboardWidth,
  nutX,
  stringPoint,
  type InstrumentSpec,
} from '../perform/instruments';

// Body outline: [fraction of body length from the bottom, half width in violin metres].
const OUTLINE: [number, number][] = [
  [0, 0], [0.012, 0.045], [0.05, 0.078], [0.12, 0.098], [0.2, 0.104], [0.29, 0.097], [0.36, 0.078],
  [0.4, 0.066], [0.44, 0.058], [0.52, 0.054], [0.59, 0.058], [0.63, 0.066], [0.67, 0.076],
  [0.74, 0.083], [0.82, 0.084], [0.9, 0.074], [0.96, 0.05], [0.99, 0.026], [1, 0.012],
];

const wood = (color: number, roughness = 0.38) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.02 });

function cylinderBetween(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material, seg = 8) {
  const d = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), seg), mat);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}

/** Builds a violin or cello in the instrument-local frame described in `instruments.ts`. */
export function buildInstrument(spec: InstrumentSpec, endpinLength = 0): THREE.Group {
  const g = new THREE.Group();
  g.name = spec.kind;
  const k = spec.body.scaleW; // size relative to a violin
  const { length, bottom, ribs } = spec.body;
  const top = bottom + length;
  const varnish = wood(spec.kind === 'cello' ? 0x8a3f1b : 0xa2521f);
  const ebony = wood(0x17130f, 0.5);
  const maple = wood(0xb07a45, 0.5);
  const steel = new THREE.MeshStandardMaterial({ color: 0xd9dbe0, roughness: 0.3, metalness: 0.8 });

  // --- body
  const curve = new THREE.CatmullRomCurve3(OUTLINE.map(([u, w]) => new THREE.Vector3(w * k, bottom + u * length, 0)), false, 'centripetal');
  const right = curve.getPoints(90);
  const shape = new THREE.Shape();
  shape.moveTo(0, bottom);
  right.forEach((p) => shape.lineTo(p.x, p.y));
  shape.lineTo(0, top);
  right.slice().reverse().forEach((p) => shape.lineTo(-p.x, p.y));
  shape.closePath();
  const bevel = 0.0035 * k;
  const bodyGeom = new THREE.ExtrudeGeometry(shape, { depth: ribs - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 8 });
  bodyGeom.translate(0, 0, -ribs + bevel);
  const body = new THREE.Mesh(bodyGeom, varnish);
  g.add(body);

  // --- f-holes
  const fMat = new THREE.MeshBasicMaterial({ color: 0x120c08 });
  for (const side of [-1, 1]) {
    const f = new THREE.Mesh(new THREE.CircleGeometry(1, 20), fMat);
    f.scale.set(0.0032 * k, 0.036 * k, 1);
    f.position.set(side * 0.04 * k, 0.004 * k, 0.0006);
    f.rotation.z = side * 0.14;
    g.add(f);
  }

  // --- neck, fingerboard, pegbox and scroll
  const nutY = spec.scale;
  const neckLen = nutY - top + 0.012 * k;
  const zNeckTop = fingerboardCentreZ(spec, nutY) - spec.fingerboardThickness;
  const neck = new THREE.Mesh(new THREE.BoxGeometry(spec.fingerboardNutWidth * 0.92, neckLen, 0.016 * k), maple);
  neck.position.set(0, top - 0.012 * k + neckLen / 2, zNeckTop - 0.008 * k);
  // the neck rises with the fingerboard
  const slope = Math.atan2(fingerboardCentreZ(spec, top) - fingerboardCentreZ(spec, nutY), top - nutY);
  neck.rotation.x = slope;
  neck.position.z += ((fingerboardCentreZ(spec, top) - fingerboardCentreZ(spec, nutY)) / 2) * 0.9;
  g.add(neck);
  const heel = new THREE.Mesh(new THREE.BoxGeometry(spec.fingerboardNutWidth * 0.9, 0.03 * k, ribs * 0.8), maple);
  heel.position.set(0, top + 0.008 * k, -ribs * 0.4 + 0.004);
  g.add(heel);

  g.add(new THREE.Mesh(fingerboardGeometry(spec), ebony));

  const pegbox = new THREE.Mesh(new THREE.BoxGeometry(spec.fingerboardNutWidth * 0.95, 0.072 * k, 0.02 * k), maple);
  pegbox.position.set(0, nutY + 0.036 * k, zNeckTop - 0.012 * k);
  pegbox.rotation.x = -0.12;
  g.add(pegbox);
  const scroll = new THREE.Mesh(new THREE.CylinderGeometry(0.013 * k, 0.013 * k, spec.fingerboardNutWidth * 1.05, 20), maple);
  scroll.rotation.z = Math.PI / 2;
  scroll.position.set(0, nutY + 0.082 * k, zNeckTop - 0.012 * k);
  g.add(scroll);
  for (let i = 0; i < 4; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const peg = new THREE.Mesh(new THREE.CylinderGeometry(0.0034 * k, 0.0026 * k, 0.034 * k, 8), ebony);
    peg.rotation.z = (side * Math.PI) / 2;
    peg.position.set(side * (spec.fingerboardNutWidth * 0.3 + 0.012 * k), nutY + (0.016 + i * 0.014) * k, zNeckTop - 0.014 * k);
    const grip = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), ebony);
    grip.scale.set(0.004 * k, 0.009 * k, 0.0035 * k);
    grip.position.set(side * (spec.fingerboardNutWidth * 0.3 + 0.031 * k), peg.position.y, peg.position.z);
    g.add(grip);
    g.add(peg);
  }
  const nut = new THREE.Mesh(new THREE.BoxGeometry(spec.fingerboardNutWidth, 0.004 * k, 0.004 * k), ebony);
  nut.position.set(0, nutY + 0.002 * k, spec.nutHeight - 0.003 * k);
  g.add(nut);

  // --- bridge
  const bs = new THREE.Shape();
  const half = spec.bridgeSpacing * 1.5 + 0.004 * k;
  bs.moveTo(-half * 1.05, 0);
  for (let i = 0; i <= 16; i++) {
    const x = -half + (2 * half * i) / 16;
    bs.lineTo(x, spec.bridgeHeight - (spec.curveRadius - Math.sqrt(spec.curveRadius ** 2 - x * x)) - spec.stringRadius);
  }
  bs.lineTo(half * 1.05, 0);
  bs.closePath();
  const thick = 0.0028 * k;
  const bridgeGeom = new THREE.ExtrudeGeometry(bs, { depth: thick, bevelEnabled: false });
  bridgeGeom.rotateX(Math.PI / 2).translate(0, thick / 2, 0);
  g.add(new THREE.Mesh(bridgeGeom, wood(0xd9b07a, 0.6)));

  // --- tailpiece, saddle end and strings
  const tailTop = -0.052 * k;
  const tailEnd = bottom + 0.022 * k;
  const tailZ = 0.014 * k;
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.019 * k, 0.009 * k, tailTop - tailEnd, 4, 1), ebony);
  tail.scale.z = 0.22;
  tail.rotation.y = Math.PI / 4;
  tail.position.set(0, (tailTop + tailEnd) / 2, tailZ);
  g.add(tail);

  const p = { x: 0, y: 0, z: 0 };
  spec.strings.forEach((_, i) => {
    const r = spec.stringRadius * (1.5 - i * 0.22);
    const nutP = stringPoint(spec, i, nutY, p);
    const a = new THREE.Vector3(nutP.x, nutP.y, nutP.z);
    const brP = stringPoint(spec, i, 0, p);
    const b = new THREE.Vector3(brP.x, brP.y, brP.z);
    const c = new THREE.Vector3((i - 1.5) * 0.0065 * k, tailTop, tailZ + 0.003 * k);
    const pegEnd = new THREE.Vector3(nutX(spec, i) * 0.7, nutY + (0.02 + i * 0.012) * k, zNeckTop - 0.006 * k);
    const s1 = cylinderBetween(a, b, r, steel, 6);
    s1.name = `string_${i}`;
    g.add(s1, cylinderBetween(b, c, r, steel, 6), cylinderBetween(a, pegEnd, r, steel, 6));
  });

  if (spec.kind === 'violin') {
    const chin = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), ebony);
    chin.scale.set(0.045, 0.036, 0.009);
    chin.position.set(-0.052, bottom + 0.038, 0.012);
    g.add(chin);
  } else if (endpinLength > 0) {
    const pin = cylinderBetween(new THREE.Vector3(0, bottom + 0.01, -ribs / 2), new THREE.Vector3(0, bottom - endpinLength, -ribs / 2), 0.005, steel);
    g.add(pin);
  }

  g.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return g;
}

/** Tapered fingerboard with a curved playing surface. */
function fingerboardGeometry(spec: InstrumentSpec): THREE.BufferGeometry {
  const N = 10;
  const rows = 12;
  const pos: number[] = [];
  const idx: number[] = [];
  const R = spec.curveRadius;
  const ring = N + 3; // top arc points + two bottom corners
  for (let r = 0; r <= rows; r++) {
    const y = spec.scale - (spec.fingerboardLength * r) / rows;
    const w = fingerboardWidth(spec, y);
    const zc = fingerboardCentreZ(spec, y);
    for (let j = 0; j <= N; j++) {
      const x = -w / 2 + (w * j) / N;
      pos.push(x, y, zc - (R - Math.sqrt(R * R - x * x)));
    }
    const zb = zc - spec.fingerboardThickness;
    pos.push(w / 2, y, zb, -w / 2, y, zb);
  }
  for (let r = 0; r < rows; r++) {
    for (let j = 0; j < ring; j++) {
      const a = r * ring + j;
      const b = r * ring + ((j + 1) % ring);
      const c = (r + 1) * ring + j;
      const d = (r + 1) * ring + ((j + 1) % ring);
      idx.push(a, b, c, b, d, c);
    }
  }
  // end caps
  for (const r of [0, rows]) {
    for (let j = 1; j < ring - 1; j++) {
      if (r === 0) idx.push(r * ring, r * ring + j + 1, r * ring + j);
      else idx.push(r * ring, r * ring + j, r * ring + j + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Bow in its own frame: origin where the hair leaves the frog, +X along the hair to the
 * tip, +Y from the hair toward the stick.
 */
export function buildBow(spec: InstrumentSpec): THREE.Group {
  const g = new THREE.Group();
  g.name = `${spec.kind}_bow`;
  const L = spec.bow.hair;
  const h = spec.bow.stickHeight;
  const r = spec.bow.stickRadius;
  const stickMat = wood(0x5b2a14, 0.35);
  const ebony = wood(0x15110e, 0.45);
  const hairMat = new THREE.MeshStandardMaterial({ color: 0xf2ecdc, roughness: 0.8 });
  const silver = new THREE.MeshStandardMaterial({ color: 0xd9dbe0, roughness: 0.3, metalness: 0.8 });

  const stick = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.62, r, L + 0.075, 10), stickMat);
  stick.rotation.z = -Math.PI / 2;
  stick.position.set(L / 2 - 0.02, h, 0);
  g.add(stick);
  const hair = new THREE.Mesh(new THREE.BoxGeometry(L, 0.0012, r * 2.4), hairMat);
  hair.position.set(L / 2, 0.0006, 0);
  g.add(hair);
  const frog = new THREE.Mesh(new THREE.BoxGeometry(0.046, h - r * 0.6, r * 3), ebony);
  frog.position.set(0.019, (h - r * 0.6) / 2, 0);
  g.add(frog);
  const button = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.15, r * 1.15, 0.016, 10), silver);
  button.rotation.z = Math.PI / 2;
  button.position.set(-0.062, h, 0);
  g.add(button);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.02, h + r * 0.4, r * 2.2), stickMat);
  head.position.set(L + 0.008, (h + r * 0.4) / 2, 0);
  g.add(head);

  g.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  return g;
}
