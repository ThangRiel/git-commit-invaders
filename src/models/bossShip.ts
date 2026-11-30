import * as THREE from 'three';

export interface BossShipRig {
  group: THREE.Group;
  hullPivot: THREE.Group;
  leftTurret: THREE.Group;
  rightTurret: THREE.Group;
  coreMesh: THREE.Mesh;
  coreRing: THREE.Mesh;
  leftMuzzleOffset: THREE.Vector3;
  rightMuzzleOffset: THREE.Vector3;
  updateVisuals: (elapsed: number, phase: 1 | 2, hitFlash: number, aimAngle: number) => void;
  dispose: () => void;
}

export function createBossShip(contactShadowTexture: THREE.CanvasTexture): BossShipRig {
  const group = new THREE.Group();
  const hullPivot = new THREE.Group();
  hullPivot.position.y = 1.15;
  group.add(hullPivot);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // Varied PBR materials (>= 0.25 roughness contrast)
  const hullArmorMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.84,
    roughness: 0.24,
  });
  const darkChassisMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    metalness: 0.42,
    roughness: 0.62,
  });
  const crimsonTrimMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.65,
    metalness: 0.72,
    roughness: 0.22,
  });
  const commitPlateMat = new THREE.MeshStandardMaterial({
    color: 0x26a641,
    emissive: 0x0e4429,
    emissiveIntensity: 0.45,
    metalness: 0.52,
    roughness: 0.34,
  });
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xff4d6d,
    toneMapped: false,
  });
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  materials.push(hullArmorMat, darkChassisMat, crimsonTrimMat, commitPlateMat, coreMat, ringMat);

  // 1. Primary Silhouette: Swept Monolith Dreadnought Hull (facing +Z toward player)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, 1.85);
  hullShape.lineTo(1.75, 1.15);
  hullShape.lineTo(3.45, 0.25);
  hullShape.lineTo(3.15, -1.35);
  hullShape.lineTo(1.25, -1.75);
  hullShape.lineTo(-1.25, -1.75);
  hullShape.lineTo(-3.15, -1.35);
  hullShape.lineTo(-3.45, 0.25);
  hullShape.lineTo(-1.75, 1.15);
  hullShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.75,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.12,
    bevelSegments: 2,
  });
  hullGeo.rotateX(Math.PI / 2);
  hullGeo.translate(0, 0.38, 0);
  geometries.push(hullGeo);

  const hullMesh = new THREE.Mesh(hullGeo, hullArmorMat);
  hullPivot.add(hullMesh);

  // 2. Secondary Read: Twin Armored Wing-Pods
  const wingPodGeo = new THREE.BoxGeometry(1.45, 0.56, 2.25);
  geometries.push(wingPodGeo);

  const leftWingPod = new THREE.Mesh(wingPodGeo, darkChassisMat);
  leftWingPod.position.set(-2.95, 0.1, -0.2);
  leftWingPod.rotation.z = 0.16;
  hullPivot.add(leftWingPod);

  const rightWingPod = new THREE.Mesh(wingPodGeo, darkChassisMat);
  rightWingPod.position.set(2.95, 0.1, -0.2);
  rightWingPod.rotation.z = -0.16;
  hullPivot.add(rightWingPod);

  // 3. Contribution-Grid Trophy Armor Plates on Dorsal Deck
  const plateGeo = new THREE.BoxGeometry(0.62, 0.22, 0.62);
  geometries.push(plateGeo);
  const platePositions: Array<[number, number, number]> = [
    [-1.4, 0.55, -0.55],
    [-0.7, 0.55, -0.55],
    [0.7, 0.55, -0.55],
    [1.4, 0.55, -0.55],
    [-1.05, 0.55, 0.25],
    [1.05, 0.55, 0.25],
  ];
  for (const [px, py, pz] of platePositions) {
    const plate = new THREE.Mesh(plateGeo, commitPlateMat);
    plate.position.set(px, py, pz);
    hullPivot.add(plate);
  }

  // 4. Crimson Armor Mandibles / Prow Fins
  const prowGeo = new THREE.ConeGeometry(0.42, 1.45, 6);
  prowGeo.rotateX(Math.PI / 2);
  geometries.push(prowGeo);

  const leftProw = new THREE.Mesh(prowGeo, crimsonTrimMat);
  leftProw.position.set(-1.35, -0.04, 1.85);
  hullPivot.add(leftProw);

  const rightProw = new THREE.Mesh(prowGeo, crimsonTrimMat);
  rightProw.position.set(1.35, -0.04, 1.85);
  hullPivot.add(rightProw);

  // 5. Dorsal Bridge Crown & Antennae
  const crownGeo = new THREE.BoxGeometry(1.5, 0.52, 1.15);
  geometries.push(crownGeo);
  const crown = new THREE.Mesh(crownGeo, darkChassisMat);
  crown.position.set(0, 0.68, -0.65);
  hullPivot.add(crown);

  const spireGeo = new THREE.CylinderGeometry(0.05, 0.14, 1.1, 8);
  geometries.push(spireGeo);
  const leftSpire = new THREE.Mesh(spireGeo, crimsonTrimMat);
  leftSpire.position.set(-0.55, 1.25, -0.8);
  hullPivot.add(leftSpire);

  const rightSpire = new THREE.Mesh(spireGeo, crimsonTrimMat);
  rightSpire.position.set(0.55, 1.25, -0.8);
  hullPivot.add(rightSpire);

  // 6. Central Glowing Reactor Core + Orbiting Energy Torus
  const coreGeo = new THREE.IcosahedronGeometry(0.68, 1);
  geometries.push(coreGeo);
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  coreMesh.position.set(0, 0.28, 0.95);
  hullPivot.add(coreMesh);

  const ringGeo = new THREE.TorusGeometry(1.12, 0.08, 8, 32);
  geometries.push(ringGeo);
  const coreRing = new THREE.Mesh(ringGeo, ringMat);
  coreRing.position.set(0, 0.28, 0.95);
  hullPivot.add(coreRing);

  // 7. Twin Articulated Plasma Turrets (aim toward player)
  const turretBaseGeo = new THREE.CylinderGeometry(0.32, 0.4, 0.34, 10);
  const barrelGeo = new THREE.CylinderGeometry(0.09, 0.12, 1.25, 8);
  barrelGeo.rotateX(Math.PI / 2);
  geometries.push(turretBaseGeo, barrelGeo);

  const buildTurret = (xPos: number): THREE.Group => {
    const turret = new THREE.Group();
    turret.position.set(xPos, 0.36, 0.65);
    const base = new THREE.Mesh(turretBaseGeo, darkChassisMat);
    turret.add(base);

    const barrelLeft = new THREE.Mesh(barrelGeo, crimsonTrimMat);
    barrelLeft.position.set(-0.14, 0.02, 0.58);
    turret.add(barrelLeft);

    const barrelRight = new THREE.Mesh(barrelGeo, crimsonTrimMat);
    barrelRight.position.set(0.14, 0.02, 0.58);
    turret.add(barrelRight);

    hullPivot.add(turret);
    return turret;
  };

  const leftTurret = buildTurret(-2.35);
  const rightTurret = buildTurret(2.35);

  // 8. Grounded Contact Shadow
  const shadowGeo = new THREE.PlaneGeometry(8.8, 5.8);
  shadowGeo.rotateX(-Math.PI / 2);
  geometries.push(shadowGeo);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: contactShadowTexture,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  materials.push(shadowMat);

  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.position.set(0, 0.03, 0);
  group.add(shadow);

  return {
    group,
    hullPivot,
    leftTurret,
    rightTurret,
    coreMesh,
    coreRing,
    leftMuzzleOffset: new THREE.Vector3(-2.35, 1.2, 1.65),
    rightMuzzleOffset: new THREE.Vector3(2.35, 1.2, 1.65),
    updateVisuals: (elapsed, phase, hitFlash, aimAngle) => {
      hullPivot.position.y = 1.15 + Math.sin(elapsed * 2.4) * 0.14;
      coreMesh.rotation.y = elapsed * (phase === 2 ? 4.2 : 2.1);
      coreMesh.rotation.x = elapsed * 1.4;
      const corePulse = 1 + Math.sin(elapsed * (phase === 2 ? 12 : 6)) * 0.1;
      coreMesh.scale.setScalar(corePulse);

      coreRing.rotation.z = elapsed * (phase === 2 ? -3.4 : -1.6);
      coreRing.rotation.x = Math.sin(elapsed * 1.8) * 0.45;

      leftTurret.rotation.y = THREE.MathUtils.clamp(aimAngle, -0.75, 0.75);
      rightTurret.rotation.y = THREE.MathUtils.clamp(aimAngle, -0.75, 0.75);

      if (hitFlash > 0) {
        hullArmorMat.emissive.setHex(0xbae6fd);
        hullArmorMat.emissiveIntensity = hitFlash * 0.85;
        coreMat.color.setHex(0xffffff);
      } else {
        hullArmorMat.emissive.setHex(phase === 2 ? 0x450a0a : 0x000000);
        hullArmorMat.emissiveIntensity = phase === 2 ? 0.35 + Math.sin(elapsed * 10) * 0.15 : 0;
        coreMat.color.setHex(phase === 2 ? 0xf43f5e : 0xff6b57);
      }

      ringMat.color.setHex(phase === 2 ? 0xf43f5e : 0xf59e0b);
    },
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
