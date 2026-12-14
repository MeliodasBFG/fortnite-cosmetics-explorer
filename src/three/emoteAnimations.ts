import * as THREE from 'three';

export interface ProceduralEmoteSpec {
  id: string;
  name: string;
  category: string;
  duration: number;
  bpm: number;
  description: string;
  buildClip: (naming?: 'standard' | 'mixamo') => THREE.AnimationClip;
}

function bonePrefix(name: string, naming: 'standard' | 'mixamo'): string {
  if (naming === 'mixamo') return `mixamorig${name}`;
  return name;
}

function makeEulerTrack(
  boneName: string,
  times: number[],
  eulers: Array<[number, number, number]>
): THREE.QuaternionKeyframeTrack {
  const values: number[] = [];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'XYZ');
  for (const [x, y, z] of eulers) {
    e.set(x, y, z);
    q.setFromEuler(e);
    values.push(q.x, q.y, q.z, q.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values);
}

function makePosTrack(
  boneName: string,
  times: number[],
  positions: Array<[number, number, number]>
): THREE.VectorKeyframeTrack {
  const values: number[] = [];
  for (const [x, y, z] of positions) {
    values.push(x, y, z);
  }
  return new THREE.VectorKeyframeTrack(`${boneName}.position`, times, values);
}

function sampleLoop(
  steps: number,
  duration: number,
  fn: (phase: number) => [number, number, number]
): { times: number[]; values: Array<[number, number, number]> } {
  const times: number[] = [];
  const values: Array<[number, number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * duration;
    const phase = (i / steps) * Math.PI * 2;
    times.push(t);
    values.push(fn(phase));
  }
  return { times, values };
}

function buildVictoryGroove(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 2.0;
  const steps = 16;
  const p = (n: string) => bonePrefix(n, naming);

  const hipPos = sampleLoop(steps, dur, (ph) => [
    Math.sin(ph) * 0.08,
    0.98 + Math.abs(Math.sin(ph * 2)) * 0.05 - 0.03,
    0,
  ]);
  const hipRot = sampleLoop(steps, dur, (ph) => [0, Math.sin(ph) * 0.25, Math.sin(ph) * 0.08]);
  const spineRot = sampleLoop(steps, dur, (ph) => [0.06, -Math.sin(ph) * 0.18, -Math.sin(ph) * 0.08]);
  const headRot = sampleLoop(steps, dur, (ph) => [Math.sin(ph * 2) * 0.12, Math.sin(ph) * 0.15, 0]);
  const lArm = sampleLoop(steps, dur, (ph) => [
    -0.5 + Math.sin(ph) * 0.75,
    0,
    0.35 + Math.cos(ph) * 0.45,
  ]);
  const rArm = sampleLoop(steps, dur, (ph) => [
    -0.5 - Math.sin(ph) * 0.75,
    0,
    -0.35 - Math.cos(ph) * 0.45,
  ]);
  const lFore = sampleLoop(steps, dur, (ph) => [-0.85 - Math.sin(ph * 2) * 0.35, 0, 0]);
  const rFore = sampleLoop(steps, dur, (ph) => [-0.85 + Math.sin(ph * 2) * 0.35, 0, 0]);
  const lUpLeg = sampleLoop(steps, dur, (ph) => [Math.sin(ph) * 0.24 - 0.12, 0, 0.08]);
  const rUpLeg = sampleLoop(steps, dur, (ph) => [-Math.sin(ph) * 0.24 - 0.12, 0, -0.08]);
  const lLeg = sampleLoop(steps, dur, (ph) => [0.24 + Math.max(0, Math.sin(ph * 2)) * 0.22, 0, 0]);
  const rLeg = sampleLoop(steps, dur, (ph) => [0.24 + Math.max(0, -Math.sin(ph * 2)) * 0.22, 0, 0]);

  return new THREE.AnimationClip('Victoria Ritmo', dur, [
    makePosTrack(p('Hips'), hipPos.times, hipPos.values),
    makeEulerTrack(p('Hips'), hipRot.times, hipRot.values),
    makeEulerTrack(p('Spine1'), spineRot.times, spineRot.values),
    makeEulerTrack(p('Head'), headRot.times, headRot.values),
    makeEulerTrack(p('LeftArm'), lArm.times, lArm.values),
    makeEulerTrack(p('RightArm'), rArm.times, rArm.values),
    makeEulerTrack(p('LeftForeArm'), lFore.times, lFore.values),
    makeEulerTrack(p('RightForeArm'), rFore.times, rFore.values),
    makeEulerTrack(p('LeftUpLeg'), lUpLeg.times, lUpLeg.values),
    makeEulerTrack(p('RightUpLeg'), rUpLeg.times, rUpLeg.values),
    makeEulerTrack(p('LeftLeg'), lLeg.times, lLeg.values),
    makeEulerTrack(p('RightLeg'), rLeg.times, rLeg.values),
  ]);
}

function buildRobotWave(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 2.4;
  const times = [0, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4];
  const p = (n: string) => bonePrefix(n, naming);

  return new THREE.AnimationClip('Onda Robótica', dur, [
    makePosTrack(p('Hips'), times, [
      [0, 0.98, 0],
      [0, 0.96, 0],
      [0, 0.98, 0],
      [0, 0.96, 0],
      [0, 0.98, 0],
      [0, 0.96, 0],
      [0, 0.98, 0],
      [0, 0.96, 0],
      [0, 0.98, 0],
    ]),
    makeEulerTrack(p('Spine1'), times, [
      [0, 0, 0],
      [0, 0.25, 0],
      [0, 0.25, 0],
      [0, 0, 0],
      [0, -0.25, 0],
      [0, -0.25, 0],
      [0, 0, 0],
      [0.08, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('Head'), times, [
      [0, 0, 0],
      [0, -0.35, 0.12],
      [0, -0.35, 0.12],
      [0, 0, 0],
      [0, 0.35, -0.12],
      [0, 0.35, -0.12],
      [0, 0, 0],
      [-0.15, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('LeftArm'), times, [
      [0, 0, 1.4],
      [-0.4, 0, 1.4],
      [-1.1, 0, 0.4],
      [-1.1, 0, 0.4],
      [0, 0, 1.4],
      [0, 0, 0.2],
      [-0.8, 0, 0.9],
      [-0.8, 0, 0.9],
      [0, 0, 1.4],
    ]),
    makeEulerTrack(p('LeftForeArm'), times, [
      [-1.3, 0, 0],
      [-1.3, 0, 0],
      [-0.2, 0, 0],
      [-1.4, 0, 0],
      [-1.4, 0, 0],
      [-0.4, 0, 0],
      [-1.2, 0, 0],
      [-0.3, 0, 0],
      [-1.3, 0, 0],
    ]),
    makeEulerTrack(p('RightArm'), times, [
      [0, 0, -1.4],
      [0, 0, -0.2],
      [-0.8, 0, -0.9],
      [-0.8, 0, -0.9],
      [0, 0, -1.4],
      [-0.4, 0, -1.4],
      [-1.1, 0, -0.4],
      [-1.1, 0, -0.4],
      [0, 0, -1.4],
    ]),
    makeEulerTrack(p('RightForeArm'), times, [
      [-0.2, 0, 0],
      [-1.3, 0, 0],
      [-1.3, 0, 0],
      [-0.3, 0, 0],
      [-1.3, 0, 0],
      [-1.3, 0, 0],
      [-0.2, 0, 0],
      [-1.4, 0, 0],
      [-0.2, 0, 0],
    ]),
    makeEulerTrack(p('LeftUpLeg'), times, [
      [-0.08, 0, 0.08],
      [-0.18, 0, 0.12],
      [-0.08, 0, 0.08],
      [-0.18, 0, 0.12],
      [-0.08, 0, 0.08],
      [-0.18, 0, 0.12],
      [-0.08, 0, 0.08],
      [-0.12, 0, 0.08],
      [-0.08, 0, 0.08],
    ]),
    makeEulerTrack(p('RightUpLeg'), times, [
      [-0.08, 0, -0.08],
      [-0.18, 0, -0.12],
      [-0.08, 0, -0.08],
      [-0.18, 0, -0.12],
      [-0.08, 0, -0.08],
      [-0.18, 0, -0.12],
      [-0.08, 0, -0.08],
      [-0.12, 0, -0.08],
      [-0.08, 0, -0.08],
    ]),
  ]);
}

function buildElectroShuffle(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 1.6;
  const steps = 16;
  const p = (n: string) => bonePrefix(n, naming);

  const hipPos = sampleLoop(steps, dur, (ph) => [
    Math.sin(ph) * 0.2,
    0.98 + Math.abs(Math.cos(ph * 2)) * 0.09 - 0.04,
    0,
  ]);
  const hipRot = sampleLoop(steps, dur, (ph) => [0.05, Math.sin(ph) * 0.35, -Math.sin(ph) * 0.12]);
  const spineRot = sampleLoop(steps, dur, (ph) => [0.1, -Math.sin(ph) * 0.25, Math.sin(ph) * 0.1]);
  const lArm = sampleLoop(steps, dur, (ph) => [Math.cos(ph) * 1.15 - 0.2, 0, 0.5 + Math.sin(ph) * 0.4]);
  const rArm = sampleLoop(steps, dur, (ph) => [-Math.cos(ph) * 1.15 - 0.2, 0, -0.5 + Math.sin(ph) * 0.4]);
  const lFore = sampleLoop(steps, dur, (ph) => [-0.7 - Math.abs(Math.sin(ph)) * 0.7, 0, 0]);
  const rFore = sampleLoop(steps, dur, (ph) => [-0.7 - Math.abs(Math.cos(ph)) * 0.7, 0, 0]);
  const lUpLeg = sampleLoop(steps, dur, (ph) => [Math.sin(ph) * 0.55 - 0.15, 0, 0.15 + Math.cos(ph) * 0.12]);
  const rUpLeg = sampleLoop(steps, dur, (ph) => [-Math.sin(ph) * 0.55 - 0.15, 0, -0.15 + Math.cos(ph) * 0.12]);
  const lLeg = sampleLoop(steps, dur, (ph) => [Math.max(0.05, -Math.sin(ph) * 0.75 + 0.3), 0, 0]);
  const rLeg = sampleLoop(steps, dur, (ph) => [Math.max(0.05, Math.sin(ph) * 0.75 + 0.3), 0, 0]);

  return new THREE.AnimationClip('Paso Electro', dur, [
    makePosTrack(p('Hips'), hipPos.times, hipPos.values),
    makeEulerTrack(p('Hips'), hipRot.times, hipRot.values),
    makeEulerTrack(p('Spine1'), spineRot.times, spineRot.values),
    makeEulerTrack(p('LeftArm'), lArm.times, lArm.values),
    makeEulerTrack(p('RightArm'), rArm.times, rArm.values),
    makeEulerTrack(p('LeftForeArm'), lFore.times, lFore.values),
    makeEulerTrack(p('RightForeArm'), rFore.times, rFore.values),
    makeEulerTrack(p('LeftUpLeg'), lUpLeg.times, lUpLeg.values),
    makeEulerTrack(p('RightUpLeg'), rUpLeg.times, rUpLeg.values),
    makeEulerTrack(p('LeftLeg'), lLeg.times, lLeg.values),
    makeEulerTrack(p('RightLeg'), rLeg.times, rLeg.values),
  ]);
}

function buildTriumphJump(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 1.8;
  const times = [0, 0.35, 0.7, 1.05, 1.4, 1.8];
  const p = (n: string) => bonePrefix(n, naming);

  return new THREE.AnimationClip('Salto Triunfal', dur, [
    makePosTrack(p('Hips'), times, [
      [0, 0.98, 0],
      [0, 0.76, 0],
      [0, 1.38, 0],
      [0, 1.32, 0],
      [0, 0.82, 0],
      [0, 0.98, 0],
    ]),
    makeEulerTrack(p('Spine1'), times, [
      [0, 0, 0],
      [0.28, 0, 0],
      [-0.18, 0, 0],
      [-0.12, 0, 0],
      [0.2, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('LeftArm'), times, [
      [0, 0, 0.15],
      [0.45, 0, 0.25],
      [-2.5, 0, 0.45],
      [-2.35, 0, 0.55],
      [0.25, 0, 0.3],
      [0, 0, 0.15],
    ]),
    makeEulerTrack(p('RightArm'), times, [
      [0, 0, -0.15],
      [0.45, 0, -0.25],
      [-2.5, 0, -0.45],
      [-2.35, 0, -0.55],
      [0.25, 0, -0.3],
      [0, 0, -0.15],
    ]),
    makeEulerTrack(p('LeftUpLeg'), times, [
      [0, 0, 0.05],
      [-0.65, 0, 0.12],
      [-0.35, 0, 0.28],
      [-0.25, 0, 0.2],
      [-0.48, 0, 0.1],
      [0, 0, 0.05],
    ]),
    makeEulerTrack(p('RightUpLeg'), times, [
      [0, 0, -0.05],
      [-0.65, 0, -0.12],
      [-0.35, 0, -0.28],
      [-0.25, 0, -0.2],
      [-0.48, 0, -0.1],
      [0, 0, -0.05],
    ]),
    makeEulerTrack(p('LeftLeg'), times, [
      [0, 0, 0],
      [1.15, 0, 0],
      [0.8, 0, 0],
      [0.55, 0, 0],
      [0.9, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('RightLeg'), times, [
      [0, 0, 0],
      [1.15, 0, 0],
      [0.8, 0, 0],
      [0.55, 0, 0],
      [0.9, 0, 0],
      [0, 0, 0],
    ]),
  ]);
}

function buildStarSpin(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 2.2;
  const steps = 16;
  const p = (n: string) => bonePrefix(n, naming);

  const hipRot = sampleLoop(steps, dur, (ph) => [0, ph, Math.sin(ph) * 0.07]);
  const hipPos = sampleLoop(steps, dur, (ph) => [0, 0.98 + Math.sin(ph * 2) * 0.04, 0]);
  const lArm = sampleLoop(steps, dur, (ph) => [-0.4 + Math.sin(ph) * 0.3, 0, 1.35]);
  const rArm = sampleLoop(steps, dur, (ph) => [-0.4 - Math.sin(ph) * 0.3, 0, -1.35]);
  const lUpLeg = sampleLoop(steps, dur, (ph) => [Math.sin(ph) * 0.18, 0, 0.12]);
  const rUpLeg = sampleLoop(steps, dur, (ph) => [-Math.sin(ph) * 0.18, 0, -0.12]);
  const spineRot = sampleLoop(steps, dur, (ph) => [-0.08, Math.sin(ph) * 0.15, 0]);

  return new THREE.AnimationClip('Giro Estelar', dur, [
    makePosTrack(p('Hips'), hipPos.times, hipPos.values),
    makeEulerTrack(p('Hips'), hipRot.times, hipRot.values),
    makeEulerTrack(p('Spine1'), spineRot.times, spineRot.values),
    makeEulerTrack(p('LeftArm'), lArm.times, lArm.values),
    makeEulerTrack(p('RightArm'), rArm.times, rArm.values),
    makeEulerTrack(p('LeftUpLeg'), lUpLeg.times, lUpLeg.values),
    makeEulerTrack(p('RightUpLeg'), rUpLeg.times, rUpLeg.values),
  ]);
}

function buildPowerCharge(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 2.4;
  const times = [0, 0.5, 1.0, 1.4, 1.9, 2.4];
  const p = (n: string) => bonePrefix(n, naming);

  return new THREE.AnimationClip('Energía Épica', dur, [
    makePosTrack(p('Hips'), times, [
      [0, 0.98, 0],
      [0, 0.84, 0],
      [0, 0.81, 0],
      [0, 1.03, 0],
      [0, 1.01, 0],
      [0, 0.98, 0],
    ]),
    makeEulerTrack(p('Spine1'), times, [
      [0, 0, 0],
      [0.24, 0, 0],
      [0.3, 0, 0],
      [-0.25, 0, 0],
      [-0.18, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('Head'), times, [
      [0, 0, 0],
      [0.25, 0, 0],
      [0.28, 0, 0],
      [-0.35, 0, 0],
      [-0.2, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('LeftArm'), times, [
      [0, 0, 0.18],
      [-0.75, 0.4, 0.45],
      [-0.9, 0.55, 0.35],
      [-0.2, -0.35, 1.25],
      [-0.15, -0.2, 1.05],
      [0, 0, 0.18],
    ]),
    makeEulerTrack(p('RightArm'), times, [
      [0, 0, -0.18],
      [-0.75, -0.4, -0.45],
      [-0.9, -0.55, -0.35],
      [-0.2, 0.35, -1.25],
      [-0.15, 0.2, -1.05],
      [0, 0, -0.18],
    ]),
    makeEulerTrack(p('LeftForeArm'), times, [
      [-0.2, 0, 0],
      [-1.5, 0, 0],
      [-1.65, 0, 0],
      [-0.85, 0, 0],
      [-0.7, 0, 0],
      [-0.2, 0, 0],
    ]),
    makeEulerTrack(p('RightForeArm'), times, [
      [-0.2, 0, 0],
      [-1.5, 0, 0],
      [-1.65, 0, 0],
      [-0.85, 0, 0],
      [-0.7, 0, 0],
      [-0.2, 0, 0],
    ]),
    makeEulerTrack(p('LeftUpLeg'), times, [
      [0, 0, 0.08],
      [-0.45, 0, 0.22],
      [-0.52, 0, 0.26],
      [-0.1, 0, 0.16],
      [-0.08, 0, 0.12],
      [0, 0, 0.08],
    ]),
    makeEulerTrack(p('RightUpLeg'), times, [
      [0, 0, -0.08],
      [-0.45, 0, -0.22],
      [-0.52, 0, -0.26],
      [-0.1, 0, -0.16],
      [-0.08, 0, -0.12],
      [0, 0, -0.08],
    ]),
    makeEulerTrack(p('LeftLeg'), times, [
      [0, 0, 0],
      [0.85, 0, 0],
      [0.95, 0, 0],
      [0.15, 0, 0],
      [0.12, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('RightLeg'), times, [
      [0, 0, 0],
      [0.85, 0, 0],
      [0.95, 0, 0],
      [0.15, 0, 0],
      [0.12, 0, 0],
      [0, 0, 0],
    ]),
  ]);
}

function buildTacticalSalute(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 2.2;
  const times = [0, 0.4, 1.5, 1.9, 2.2];
  const p = (n: string) => bonePrefix(n, naming);

  return new THREE.AnimationClip('Saludo Táctico', dur, [
    makePosTrack(p('Hips'), times, [
      [0, 0.98, 0],
      [0, 0.99, 0],
      [0, 0.99, 0],
      [0, 0.98, 0],
      [0, 0.98, 0],
    ]),
    makeEulerTrack(p('Spine1'), times, [
      [0, 0, 0],
      [-0.06, 0.08, 0],
      [-0.06, 0.08, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]),
    makeEulerTrack(p('RightArm'), times, [
      [0, 0, -0.12],
      [-1.4, -0.2, -0.85],
      [-1.4, -0.2, -0.85],
      [0, 0, -0.12],
      [0, 0, -0.12],
    ]),
    makeEulerTrack(p('RightForeArm'), times, [
      [-0.1, 0, 0],
      [-1.75, 0, 0.35],
      [-1.75, 0, 0.35],
      [-0.1, 0, 0],
      [-0.1, 0, 0],
    ]),
    makeEulerTrack(p('LeftArm'), times, [
      [0, 0, 0.12],
      [0.15, 0, 0.2],
      [0.15, 0, 0.2],
      [0, 0, 0.12],
      [0, 0, 0.12],
    ]),
    makeEulerTrack(p('LeftUpLeg'), times, [
      [0, 0, 0.04],
      [0, 0, 0.04],
      [0, 0, 0.04],
      [0, 0, 0.04],
      [0, 0, 0.04],
    ]),
    makeEulerTrack(p('RightUpLeg'), times, [
      [0, 0, -0.04],
      [0, 0, -0.04],
      [0, 0, -0.04],
      [0, 0, -0.04],
      [0, 0, -0.04],
    ]),
  ]);
}

function buildCombatIdle(naming: 'standard' | 'mixamo' = 'standard'): THREE.AnimationClip {
  const dur = 3.0;
  const steps = 16;
  const p = (n: string) => bonePrefix(n, naming);

  const hipPos = sampleLoop(steps, dur, (ph) => [0, 0.98 + Math.sin(ph) * 0.018, 0]);
  const spineRot = sampleLoop(steps, dur, (ph) => [0.04 + Math.sin(ph) * 0.03, Math.sin(ph * 0.5) * 0.08, 0]);
  const headRot = sampleLoop(steps, dur, (ph) => [0, Math.sin(ph) * 0.18, 0]);
  const lArm = sampleLoop(steps, dur, (ph) => [-0.15 + Math.sin(ph) * 0.06, 0, 0.22 + Math.sin(ph) * 0.04]);
  const rArm = sampleLoop(steps, dur, (ph) => [-0.15 - Math.sin(ph) * 0.06, 0, -0.22 - Math.sin(ph) * 0.04]);
  const lFore = sampleLoop(steps, dur, () => [-0.32, 0, 0]);
  const rFore = sampleLoop(steps, dur, () => [-0.32, 0, 0]);
  const lUpLeg = sampleLoop(steps, dur, () => [-0.05, 0, 0.07]);
  const rUpLeg = sampleLoop(steps, dur, () => [-0.05, 0, -0.07]);

  return new THREE.AnimationClip('Reposo Combate', dur, [
    makePosTrack(p('Hips'), hipPos.times, hipPos.values),
    makeEulerTrack(p('Spine1'), spineRot.times, spineRot.values),
    makeEulerTrack(p('Head'), headRot.times, headRot.values),
    makeEulerTrack(p('LeftArm'), lArm.times, lArm.values),
    makeEulerTrack(p('RightArm'), rArm.times, rArm.values),
    makeEulerTrack(p('LeftForeArm'), lFore.times, lFore.values),
    makeEulerTrack(p('RightForeArm'), rFore.times, rFore.values),
    makeEulerTrack(p('LeftUpLeg'), lUpLeg.times, lUpLeg.values),
    makeEulerTrack(p('RightUpLeg'), rUpLeg.times, rUpLeg.values),
  ]);
}

/**
 * IMPORTANTE: Esta biblioteca contiene EXCLUSIVAMENTE clips técnicos de demostración
 * para probar esqueletos y retargeting cuando el usuario activa explícitamente el modo
 * "Animación de demostración". NUNCA deben asignarse automáticamente como si fueran
 * animaciones originales de cosméticos de Fortnite.
 */
export const PROCEDURAL_EMOTE_LIBRARY: ProceduralEmoteSpec[] = [
  {
    id: 'victory_groove',
    name: 'Victoria Ritmo',
    category: 'Baile rítmico (Demo esquelética)',
    duration: 2.0,
    bpm: 120,
    description: 'Movimiento rítmico de cadera, brazos alternos y rebote de rodillas.',
    buildClip: buildVictoryGroove,
  },
  {
    id: 'electro_shuffle',
    name: 'Paso Electro',
    category: 'Baile rápido (Demo esquelética)',
    duration: 1.6,
    bpm: 132,
    description: 'Desplazamiento lateral enérgico con braceo sincronizado.',
    buildClip: buildElectroShuffle,
  },
  {
    id: 'robot_wave',
    name: 'Onda Robótica',
    category: 'Baile mecánico (Demo esquelética)',
    duration: 2.4,
    bpm: 100,
    description: 'Aislamientos mecánicos escalonados de torso, cabeza y antebrazos.',
    buildClip: buildRobotWave,
  },
  {
    id: 'triumph_jump',
    name: 'Salto Triunfal',
    category: 'Celebración (Demo esquelética)',
    duration: 1.8,
    bpm: 112,
    description: 'Flexión previa y salto vertical celebratorio con brazos en alto.',
    buildClip: buildTriumphJump,
  },
  {
    id: 'star_spin',
    name: 'Giro Estelar',
    category: 'Baile acrobático (Demo esquelética)',
    duration: 2.2,
    bpm: 110,
    description: 'Rotación completa de 360° con apertura de brazos y equilibrio.',
    buildClip: buildStarSpin,
  },
  {
    id: 'power_charge',
    name: 'Energía Épica',
    category: 'Gesto de poder (Demo esquelética)',
    duration: 2.4,
    bpm: 95,
    description: 'Carga de energía agachado seguida de explosión heroica.',
    buildClip: buildPowerCharge,
  },
  {
    id: 'tactical_salute',
    name: 'Saludo Táctico',
    category: 'Gesto militar (Demo esquelética)',
    duration: 2.2,
    bpm: 90,
    description: 'Postura firme con saludo táctico sostenido.',
    buildClip: buildTacticalSalute,
  },
  {
    id: 'combat_idle',
    name: 'Reposo Combate',
    category: 'Postura base (Demo esquelética)',
    duration: 3.0,
    bpm: 72,
    description: 'Respiración natural y vigilancia en guardia.',
    buildClip: buildCombatIdle,
  },
];

