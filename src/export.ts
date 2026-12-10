import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { PRE_ROLL } from './motion/bake';
import type { Performer } from './rig/performer';
import { BONE_NAMES } from './rig/skeleton';

export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Bake a performer to a keyframed clip: one rotation track per bone (named exactly like
 * the MetaHuman body bones), plus pelvis position and the instrument and bow transforms.
 */
export function bakeClip(performer: Performer, duration: number, fps = 30): THREE.AnimationClip {
  const frames = Math.ceil((duration + PRE_ROLL) * fps) + 1;
  const times = new Float32Array(frames);
  const rig = performer.rig;
  const quats = BONE_NAMES.map(() => new Float32Array(frames * 4));
  const pelvis = new Float32Array(frames * 3);
  const props = [performer.instrument, performer.bow];
  const propPos = props.map(() => new Float32Array(frames * 3));
  const propQuat = props.map(() => new Float32Array(frames * 4));
  for (let i = 0; i < frames; i++) {
    times[i] = i / fps;
    performer.update(-PRE_ROLL + i / fps);
    BONE_NAMES.forEach((n, k) => rig.bones[n].quaternion.toArray(quats[k], i * 4));
    rig.bones.pelvis.position.toArray(pelvis, i * 3);
    props.forEach((p, k) => {
      p.position.toArray(propPos[k], i * 3);
      p.quaternion.toArray(propQuat[k], i * 4);
    });
  }
  const tracks: THREE.KeyframeTrack[] = BONE_NAMES.map(
    (n, k) => new THREE.QuaternionKeyframeTrack(`${n}.quaternion`, times as unknown as number[], quats[k] as unknown as number[]),
  );
  tracks.push(new THREE.VectorKeyframeTrack('pelvis.position', times as unknown as number[], pelvis as unknown as number[]));
  props.forEach((p, k) => {
    tracks.push(new THREE.VectorKeyframeTrack(`${p.name}.position`, times as unknown as number[], propPos[k] as unknown as number[]));
    tracks.push(new THREE.QuaternionKeyframeTrack(`${p.name}.quaternion`, times as unknown as number[], propQuat[k] as unknown as number[]));
  });
  return new THREE.AnimationClip(`${performer.spec.kind}_performance`, -1, tracks);
}

export async function exportGLB(performer: Performer, duration: number): Promise<ArrayBuffer> {
  const clip = bakeClip(performer, duration);
  const exporter = new GLTFExporter();
  return (await exporter.parseAsync(performer.group, { binary: true, animations: [clip], onlyVisible: true })) as ArrayBuffer;
}
