import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import fallbackContributions from '../../contributions.json';
import { ArcadeAudio } from '../audio';
import { createBossShip, BossShipRig } from '../models/bossShip';
import { createPlayerShip, PlayerShipRig } from '../models/playerShip';
import {
  createBlockCircuitTexture,
  createContactShadowTexture,
  createDayLabelTexture,
  createDeckGridTexture,
  createStarSpriteTexture,
} from '../textures';
import {
  BossState,
  CameraPreset,
  ContributionEntry,
  EnemyState,
  FireMode,
  GameHudState,
  GamePhase,
  UpgradeKind,
} from '../types';

const ARENA_HALF_WIDTH = 24.5;
const PLAYER_Z = 10.5;
const PLAYER_SPEED = 26.5;
const SHOT_COOLDOWN_MS = 300;
const DIVE_INTERVAL_MS = 1650;
const DIVE_TELEGRAPH_SEC = 0.55;
const BULLET_SPEED = 40;
const DIVE_SPEED_BASE = 9.0;
const MAX_BULLETS = 128;
const MAX_ENEMY_BULLETS = 96;
const MAX_PICKUPS = 16;
const MAX_PARTICLES = 320;
const MAX_SHOCKWAVES = 48;
const MAX_TRAILS = 240;
const MAX_TELEGRAPHS = 8;
const BEST_SCORE_STORAGE_KEY = 'git_commit_invaders_best_score';

const GIT_COLORS_HEX = [0x161b22, 0x0e4429, 0x006d32, 0x26a641, 0x39d353];
const LEVEL_HEIGHTS = [0.2, 0.56, 0.94, 1.34, 1.78];

const UPGRADE_COLORS: Record<UpgradeKind, number> = {
  rapid: 0xfacc15,
  multishot: 0x22d3ee,
  shield: 0x38bdf8,
  double_score: 0x4ade80,
  weapon: 0xe879f9,
};

const UPGRADE_LABELS: Record<UpgradeKind, string> = {
  rapid: 'Overdrive (2x Fire Rate)',
  multishot: 'Multi-Barrel (+Cannons)',
  shield: 'Plasma Shield',
  double_score: '2x Score Surge',
  weapon: 'Weapon Core Boost',
};

const CAMERA_PRESETS: Record<
  CameraPreset,
  { pos: [number, number, number]; look: [number, number, number]; followX: number; lookFollowX: number }
> = {
  arcade: { pos: [0, 23.5, 27.5], look: [0, 0.2, -1.0], followX: 0.82, lookFollowX: 0.92 },
  top: { pos: [0, 39.0, 6.0], look: [0, 0, -2.0], followX: 0.85, lookFollowX: 0.92 },
  dynamic: { pos: [0, 14.5, 25.5], look: [0, 0.8, -3.0], followX: 0.88, lookFollowX: 0.95 },
};

// Reusable math objects (zero GC inside animation loop)
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _diveColor = new THREE.Color(0xff6b57);
const _flashColor = new THREE.Color(0xe0f2fe);
const _raycaster = new THREE.Raycaster();
const _pointerNdc = new THREE.Vector2();
const _arenaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _rayHit = new THREE.Vector3();

interface Bullet {
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevZ: number;
  baseX: number;
  vx: number;
  vz: number;
  waveAmp: number;
  wavePhase: number;
  waveFreq: number;
  pierceLeft: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  colorHex: number;
  trailAccum: number;
  hitSet: Set<number>;
}

interface Pickup {
  kind: UpgradeKind;
  x: number;
  y: number;
  z: number;
  vz: number;
  spin: number;
  colorHex: number;
}

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  life: number;
  maxLife: number;
  size: number;
  r: number;
  g: number;
  b: number;
}

interface EnemyBullet {
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevZ: number;
  vx: number;
  vz: number;
  radius: number;
  colorHex: number;
  trailAccum: number;
}

interface Shockwave {
  x: number;
  y: number;
  z: number;
  startRadius: number;
  endRadius: number;
  life: number;
  maxLife: number;
  r: number;
  g: number;
  b: number;
}

interface TrailStreak {
  x: number;
  y: number;
  z: number;
  yaw: number;
  width: number;
  length: number;
  life: number;
  maxLife: number;
  r: number;
  g: number;
  b: number;
}

function segmentIntersectsAABB(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  cx: number,
  cz: number,
  halfW: number,
  halfZ: number
): boolean {
  const minX = cx - halfW;
  const maxX = cx + halfW;
  const minZ = cz - halfZ;
  const maxZ = cz + halfZ;

  let tMin = 0;
  let tMax = 1;

  const dx = x1 - x0;
  if (Math.abs(dx) < 1e-6) {
    if (x0 < minX || x0 > maxX) return false;
  } else {
    const invDx = 1 / dx;
    let t1 = (minX - x0) * invDx;
    let t2 = (maxX - x0) * invDx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  const dz = z1 - z0;
  if (Math.abs(dz) < 1e-6) {
    if (z0 < minZ || z0 > maxZ) return false;
  } else {
    const invDz = 1 / dz;
    let t1 = (minZ - z0) * invDz;
    let t2 = (maxZ - z0) * invDz;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  return true;
}

function detectSoftwareWebGL(): boolean {
  const probeCanvas = document.createElement('canvas');
  const gl = probeCanvas.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function getWeekOfYear(dateString: string): number {
  const date = new Date(dateString);
  const startOfYear = new Date(date.getFullYear(), 0, 1);
  const startDayOfWeek = startOfYear.getDay();
  const pastDaysOfYear = (date.getTime() - startOfYear.getTime()) / 86400000;
  return Math.floor((pastDaysOfYear + startDayOfWeek) / 7);
}

export class GameEngine {
  private container: HTMLElement;
  private onHudChange: (state: GameHudState) => void;
  private onContextLostChange?: (lost: boolean) => void;

  private isSoftwareGl: boolean;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private envMap: THREE.Texture | null = null;

  private playerRig: PlayerShipRig;
  private bossRig: BossShipRig;
  private starField: THREE.Points;
  private enemyBodyMesh: THREE.InstancedMesh | null = null;
  private enemyCoreMesh: THREE.InstancedMesh | null = null;
  private bulletMesh: THREE.InstancedMesh;
  private enemyBulletMesh: THREE.InstancedMesh;
  private pickupMesh: THREE.InstancedMesh;
  private particleMesh: THREE.InstancedMesh;
  private shockwaveMesh: THREE.InstancedMesh;
  private trailMesh: THREE.InstancedMesh;
  private telegraphBeamMesh: THREE.InstancedMesh;
  private telegraphTargetMesh: THREE.InstancedMesh;

  private disposableGeometries: THREE.BufferGeometry[] = [];
  private disposableMaterials: THREE.Material[] = [];
  private disposableTextures: THREE.Texture[] = [];

  private audio = new ArcadeAudio();
  private clock = new THREE.Clock();
  private frameId = 0;
  private disposed = false;

  // Game state & compact object pools
  private contributions: ContributionEntry[] = [];
  private enemies: EnemyState[] = [];
  private enemyDirty: Uint8Array = new Uint8Array(0);
  private enemiesNeedFullSync = true;

  private bullets: Bullet[] = [];
  private activeBulletCount = 0;

  private enemyBullets: EnemyBullet[] = [];
  private activeEnemyBulletCount = 0;

  private pickups: Pickup[] = [];
  private activePickupCount = 0;

  private particles: Particle[] = [];
  private activeParticleCount = 0;

  private shockwaves: Shockwave[] = [];
  private activeShockwaveCount = 0;

  private trails: TrailStreak[] = [];
  private activeTrailCount = 0;

  private keys: Record<string, boolean> = {};

  private phase: GamePhase = 'loading';
  private score = 0;
  private bestScore = 0;
  private totalCommits = 0;
  private remainingCommits = 0;
  private lastClearedDate: string | null = null;

  // Combo state
  private comboCount = 0;
  private comboTimer = 0;

  // Boss state
  private bossState: BossState = 'none';
  private bossHp = 0;
  private bossMaxHp = 180;
  private bossPhase: 1 | 2 = 1;
  private bossX = 0;
  private bossZ = -28;
  private bossHitFlash = 0;
  private bossFireTimer = 0;
  private bossPatternIndex = 0;
  private bossBurstLeft = 0;
  private bossBurstTimer = 0;
  private bossBurstAimX = 0;
  private bossNextMilestone = 0.75;
  private bossSupplyTimer = 0;
  private bossDefeatTimer = 0;
  private bossExplosionStep = 0;

  private playerX = 0;
  private playerVx = 0;
  private wingTrailAccum = 0;
  private targetDragX: number | null = null;
  private isDragging = false;
  private autoFire = true;
  private fireMode: FireMode = 'pulse';
  private lastShotTime = 0;
  private lastDiveTime = 0;
  private muzzleFlash = 0;
  private cameraShake = 0;
  private cameraPreset: CameraPreset = 'arcade';

  // Random Upgrades state
  private rapidLeft = 0;
  private multiShotLeft = 0;
  private doubleScoreLeft = 0;
  private hasShield = false;
  private shieldInvulnLeft = 0;
  private lastUpgradeLabel: string | null = null;
  private upgradeBannerTimer = 0;
  private hudTickAccum = 0;

  private currentCamPos = new THREE.Vector3(...CAMERA_PRESETS.arcade.pos);
  private currentCamLook = new THREE.Vector3(...CAMERA_PRESETS.arcade.look);

  constructor(
    container: HTMLElement,
    onHudChange: (state: GameHudState) => void,
    onContextLostChange?: (lost: boolean) => void
  ) {
    this.container = container;
    this.onHudChange = onHudChange;
    this.onContextLostChange = onContextLostChange;

    try {
      const saved = localStorage.getItem(BEST_SCORE_STORAGE_KEY);
      if (saved) this.bestScore = Number(saved) || 0;
    } catch {
      this.bestScore = 0;
    }

    this.isSoftwareGl = detectSoftwareWebGL();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    // Single-pass hardware-friendly WebGL setup (no expensive multi-pass bloom/shadow/transmission)
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = false;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x050811);
    this.scene.fog = new THREE.FogExp2(0x050811, 0.0115);

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 220);
    this.camera.position.copy(this.currentCamPos);
    this.camera.lookAt(this.currentCamLook);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envMap;
    pmremGenerator.dispose();

    // 3-Point Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0x7dd3fc, 0x0b1220, 0.82);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1e0, 1.85);
    keyLight.position.set(16, 32, 18);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.15);
    rimLight.position.set(-20, 14, -26);
    this.scene.add(rimLight);

    // Build Arena & Environment
    const maxAniso = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    const deckTex = createDeckGridTexture(maxAniso);
    const contactShadowTex = createContactShadowTexture();
    const starTex = createStarSpriteTexture();
    this.disposableTextures.push(deckTex, contactShadowTex, starTex);

    this.buildArenaDeck(deckTex, maxAniso);
    this.starField = this.buildStarField(starTex);

    // Composite Player Starfighter & Boss Dreadnought
    this.playerRig = createPlayerShip(this.isSoftwareGl, contactShadowTex);
    this.playerRig.group.position.set(0, 0, PLAYER_Z);
    this.scene.add(this.playerRig.group);

    this.bossRig = createBossShip(contactShadowTex);
    this.bossRig.group.position.set(0, 0, -28);
    this.bossRig.group.visible = false;
    this.scene.add(this.bossRig.group);

    // Pooled Bullet InstancedMesh with dynamic .count
    const bulletGeo = new THREE.CapsuleGeometry(0.13, 0.82, 4, 6);
    bulletGeo.rotateX(Math.PI / 2);
    const bulletMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.disposableGeometries.push(bulletGeo);
    this.disposableMaterials.push(bulletMat);
    this.bulletMesh = new THREE.InstancedMesh(bulletGeo, bulletMat, MAX_BULLETS);
    this.bulletMesh.frustumCulled = false;
    this.bulletMesh.count = 0;
    this.scene.add(this.bulletMesh);

    for (let i = 0; i < MAX_BULLETS; i++) {
      this.bullets.push({
        x: 0,
        y: 0.72,
        z: 0,
        prevX: 0,
        prevZ: 0,
        baseX: 0,
        vx: 0,
        vz: -BULLET_SPEED,
        waveAmp: 0,
        wavePhase: 0,
        waveFreq: 14,
        pierceLeft: 1,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        colorHex: 0xff7b29,
        trailAccum: 0,
        hitSet: new Set<number>(),
      });
      this.bulletMesh.setColorAt(i, _color.setHex(0xff7b29));
    }

    // Pooled Boss Enemy Bullets InstancedMesh
    const enemyBulletGeo = new THREE.CapsuleGeometry(0.2, 0.72, 4, 6);
    enemyBulletGeo.rotateX(Math.PI / 2);
    const enemyBulletMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.disposableGeometries.push(enemyBulletGeo);
    this.disposableMaterials.push(enemyBulletMat);
    this.enemyBulletMesh = new THREE.InstancedMesh(enemyBulletGeo, enemyBulletMat, MAX_ENEMY_BULLETS);
    this.enemyBulletMesh.frustumCulled = false;
    this.enemyBulletMesh.count = 0;
    this.scene.add(this.enemyBulletMesh);

    for (let i = 0; i < MAX_ENEMY_BULLETS; i++) {
      this.enemyBullets.push({
        x: 0,
        y: 0.78,
        z: 0,
        prevX: 0,
        prevZ: 0,
        vx: 0,
        vz: 18,
        radius: 0.34,
        colorHex: 0xff3b5c,
        trailAccum: 0,
      });
      this.enemyBulletMesh.setColorAt(i, _color.setHex(0xff3b5c));
    }

    // Pooled Upgrade Pickup InstancedMesh with dynamic .count
    const pickupGeo = new THREE.OctahedronGeometry(0.56, 0);
    const pickupMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.disposableGeometries.push(pickupGeo);
    this.disposableMaterials.push(pickupMat);
    this.pickupMesh = new THREE.InstancedMesh(pickupGeo, pickupMat, MAX_PICKUPS);
    this.pickupMesh.frustumCulled = false;
    this.pickupMesh.count = 0;
    this.scene.add(this.pickupMesh);

    for (let i = 0; i < MAX_PICKUPS; i++) {
      this.pickups.push({
        kind: 'rapid',
        x: 0,
        y: 0.85,
        z: 0,
        vz: 6.4,
        spin: 0,
        colorHex: 0xfacc15,
      });
      this.pickupMesh.setColorAt(i, _color.setHex(0xfacc15));
    }

    // Pooled Particle InstancedMesh with dynamic .count
    const particleGeo = new THREE.BoxGeometry(0.22, 0.22, 0.22);
    const particleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.disposableGeometries.push(particleGeo);
    this.disposableMaterials.push(particleMat);
    this.particleMesh = new THREE.InstancedMesh(particleGeo, particleMat, MAX_PARTICLES);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
    this.scene.add(this.particleMesh);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        life: 0,
        maxLife: 1,
        size: 1,
        r: 1,
        g: 1,
        b: 1,
      });
      this.particleMesh.setColorAt(i, _color.setRGB(1, 1, 1));
    }

    // Pooled 3D Shockwave Rings InstancedMesh (additive single-pass glow)
    const shockwaveGeo = new THREE.RingGeometry(0.76, 1.0, 28);
    shockwaveGeo.rotateX(-Math.PI / 2);
    const shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.disposableGeometries.push(shockwaveGeo);
    this.disposableMaterials.push(shockwaveMat);
    this.shockwaveMesh = new THREE.InstancedMesh(shockwaveGeo, shockwaveMat, MAX_SHOCKWAVES);
    this.shockwaveMesh.frustumCulled = false;
    this.shockwaveMesh.count = 0;
    this.scene.add(this.shockwaveMesh);

    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      this.shockwaves.push({
        x: 0,
        y: 0.12,
        z: 0,
        startRadius: 0.4,
        endRadius: 2.5,
        life: 0,
        maxLife: 0.4,
        r: 1,
        g: 1,
        b: 1,
      });
      this.shockwaveMesh.setColorAt(i, _color.setRGB(1, 1, 1));
    }

    // Pooled Luminous Motion Trails InstancedMesh (vệt sáng)
    const trailGeo = new THREE.BoxGeometry(0.16, 0.06, 1.0);
    const trailMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.disposableGeometries.push(trailGeo);
    this.disposableMaterials.push(trailMat);
    this.trailMesh = new THREE.InstancedMesh(trailGeo, trailMat, MAX_TRAILS);
    this.trailMesh.frustumCulled = false;
    this.trailMesh.count = 0;
    this.scene.add(this.trailMesh);

    for (let i = 0; i < MAX_TRAILS; i++) {
      this.trails.push({
        x: 0,
        y: 0.65,
        z: 0,
        yaw: 0,
        width: 1,
        length: 1,
        life: 0,
        maxLife: 0.2,
        r: 1,
        g: 1,
        b: 1,
      });
      this.trailMesh.setColorAt(i, _color.setRGB(1, 1, 1));
    }

    // Pooled Red Dive Telegraph Laser Beams + Deck Target Reticles
    const beamGeo = new THREE.PlaneGeometry(0.2, 1.0);
    beamGeo.rotateX(-Math.PI / 2);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.disposableGeometries.push(beamGeo);
    this.disposableMaterials.push(beamMat);
    this.telegraphBeamMesh = new THREE.InstancedMesh(beamGeo, beamMat, MAX_TELEGRAPHS);
    this.telegraphBeamMesh.frustumCulled = false;
    this.telegraphBeamMesh.count = 0;
    this.scene.add(this.telegraphBeamMesh);

    const targetGeo = new THREE.RingGeometry(0.55, 0.88, 22);
    targetGeo.rotateX(-Math.PI / 2);
    const targetMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.disposableGeometries.push(targetGeo);
    this.disposableMaterials.push(targetMat);
    this.telegraphTargetMesh = new THREE.InstancedMesh(targetGeo, targetMat, MAX_TELEGRAPHS);
    this.telegraphTargetMesh.frustumCulled = false;
    this.telegraphTargetMesh.count = 0;
    this.scene.add(this.telegraphTargetMesh);

    for (let i = 0; i < MAX_TELEGRAPHS; i++) {
      this.telegraphBeamMesh.setColorAt(i, _color.setHex(0xff2a4b));
      this.telegraphTargetMesh.setColorAt(i, _color.setHex(0xff2a4b));
    }

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    void this.loadAndStart();
  }

  private buildArenaDeck(deckTex: THREE.CanvasTexture, maxAniso: number): void {
    const deckGeo = new THREE.PlaneGeometry(160, 110);
    deckGeo.rotateX(-Math.PI / 2);
    const deckMat = new THREE.MeshStandardMaterial({
      map: deckTex,
      roughness: 0.72,
      metalness: 0.35,
    });
    this.disposableGeometries.push(deckGeo);
    this.disposableMaterials.push(deckMat);

    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.position.set(0, 0, -4);
    this.scene.add(deck);

    const railMat = new THREE.MeshStandardMaterial({
      color: 0x30363d,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.3,
      metalness: 0.75,
      roughness: 0.3,
    });
    this.disposableMaterials.push(railMat);

    const sideRailGeo = new THREE.BoxGeometry(0.18, 0.14, 30);
    this.disposableGeometries.push(sideRailGeo);

    const leftRail = new THREE.Mesh(sideRailGeo, railMat);
    leftRail.position.set(-ARENA_HALF_WIDTH - 1.8, 0.08, -2.5);
    this.scene.add(leftRail);

    const rightRail = new THREE.Mesh(sideRailGeo, railMat);
    rightRail.position.set(ARENA_HALF_WIDTH + 1.8, 0.08, -2.5);
    this.scene.add(rightRail);

    const trackGeo = new THREE.PlaneGeometry(ARENA_HALF_WIDTH * 2 + 2.2, 0.12);
    trackGeo.rotateX(-Math.PI / 2);
    const trackMat = new THREE.MeshBasicMaterial({
      color: 0x58a6ff,
      transparent: true,
      opacity: 0.38,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.disposableGeometries.push(trackGeo);
    this.disposableMaterials.push(trackMat);

    const track = new THREE.Mesh(trackGeo, trackMat);
    track.position.set(0, 0.025, PLAYER_Z);
    this.scene.add(track);

    const dayLabels: Array<{ label: string; dayRow: number }> = [
      { label: 'Mon', dayRow: 1 },
      { label: 'Wed', dayRow: 3 },
      { label: 'Fri', dayRow: 5 },
    ];
    const labelGeo = new THREE.PlaneGeometry(2.7, 1.0);
    labelGeo.rotateX(-Math.PI / 2 + 0.42);
    this.disposableGeometries.push(labelGeo);

    const startZ = -15.4;
    const step = 0.88;
    for (const item of dayLabels) {
      const tex = createDayLabelTexture(item.label, maxAniso);
      this.disposableTextures.push(tex);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      this.disposableMaterials.push(mat);

      const plate = new THREE.Mesh(labelGeo, mat);
      plate.position.set(-ARENA_HALF_WIDTH - 0.15, 0.36, startZ + item.dayRow * step);
      this.scene.add(plate);
    }
  }

  private buildStarField(starTex: THREE.CanvasTexture): THREE.Points {
    const count = 240;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 140;
      positions[i * 3 + 1] = -8 + Math.random() * 26;
      positions[i * 3 + 2] = -70 + Math.random() * 105;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.65,
      map: starTex,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.disposableGeometries.push(geo);
    this.disposableMaterials.push(mat);

    const points = new THREE.Points(geo, mat);
    this.scene.add(points);
    return points;
  }

  private async loadAndStart(): Promise<void> {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}contributions.json`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as ContributionEntry[];
      this.contributions = Array.isArray(data) && data.length > 0 ? data : fallbackContributions;
    } catch {
      this.contributions = fallbackContributions;
    }

    this.buildEnemyInstancedMeshes(this.contributions.length);
    this.resetGame();
    this.clock.start();
    this.startLoop();
  }

  private buildEnemyInstancedMeshes(count: number): void {
    if (this.enemyBodyMesh) {
      this.scene.remove(this.enemyBodyMesh);
      this.enemyBodyMesh.geometry.dispose();
      (this.enemyBodyMesh.material as THREE.Material).dispose();
    }
    if (this.enemyCoreMesh) {
      this.scene.remove(this.enemyCoreMesh);
      this.enemyCoreMesh.geometry.dispose();
      (this.enemyCoreMesh.material as THREE.Material).dispose();
    }

    const maxAniso = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    const blockTex = createBlockCircuitTexture(maxAniso);
    this.disposableTextures.push(blockTex);

    const w = 0.33;
    const shape = new THREE.Shape();
    shape.moveTo(-w, -w);
    shape.lineTo(w, -w);
    shape.lineTo(w, w);
    shape.lineTo(-w, w);
    shape.closePath();

    const bodyGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 1.0,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.04,
      bevelSegments: 1,
    });
    bodyGeo.rotateX(-Math.PI / 2);
    bodyGeo.translate(0, 0.04, 0);

    const bodyMat = new THREE.MeshStandardMaterial({
      map: blockTex,
      roughness: 0.34,
      metalness: 0.28,
    });

    this.enemyBodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, count);
    this.enemyBodyMesh.frustumCulled = false;
    this.scene.add(this.enemyBodyMesh);

    const coreGeo = new THREE.BoxGeometry(0.42, 0.1, 0.42);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.enemyCoreMesh = new THREE.InstancedMesh(coreGeo, coreMat, count);
    this.enemyCoreMesh.frustumCulled = false;
    this.scene.add(this.enemyCoreMesh);

    this.enemyDirty = new Uint8Array(count);
  }

  public resetGame(): void {
    const startX = -22.6;
    const startZ = -15.4;
    const step = 0.88;

    this.enemies = this.contributions.map((item, idx) => {
      const dateObj = new Date(item.date);
      const dayOfWeek = dateObj.getDay();
      const weekOfYear = getWeekOfYear(item.date);

      const count = item.count;
      let level = 1;
      if (count > 10) level = 4;
      else if (count > 5) level = 3;
      else if (count > 2) level = 2;

      const ox = startX + weekOfYear * step;
      const oz = startZ + dayOfWeek * step;

      return {
        index: idx,
        originX: ox,
        originZ: oz,
        x: ox,
        y: 0.04,
        z: oz,
        vx: 0,
        vz: 0,
        targetX: 0,
        targetZ: 0,
        colorLevel: level,
        initialLevel: level,
        maxHp: count,
        date: item.date,
        isDiving: false,
        diveState: 'none',
        diveTimer: 0,
        diveSpeed: DIVE_SPEED_BASE + Math.random() * 1.8,
        hitFlash: 0,
        spinAngle: 0,
      };
    });

    this.activeBulletCount = 0;
    this.activeEnemyBulletCount = 0;
    this.activePickupCount = 0;
    this.activeParticleCount = 0;
    this.activeShockwaveCount = 0;
    this.activeTrailCount = 0;

    this.bulletMesh.count = 0;
    this.enemyBulletMesh.count = 0;
    this.pickupMesh.count = 0;
    this.particleMesh.count = 0;
    this.shockwaveMesh.count = 0;
    this.trailMesh.count = 0;
    this.telegraphBeamMesh.count = 0;
    this.telegraphTargetMesh.count = 0;

    this.score = 0;
    this.totalCommits = this.enemies.length;
    this.remainingCommits = this.enemies.length;
    this.lastClearedDate = null;

    this.comboCount = 0;
    this.comboTimer = 0;

    this.bossState = 'none';
    this.bossHp = 0;
    this.bossMaxHp = 180;
    this.bossPhase = 1;
    this.bossX = 0;
    this.bossZ = -28;
    this.bossHitFlash = 0;
    this.bossFireTimer = 0;
    this.bossPatternIndex = 0;
    this.bossBurstLeft = 0;
    this.bossBurstTimer = 0;
    this.bossNextMilestone = 0.75;
    this.bossSupplyTimer = 0;
    this.bossDefeatTimer = 0;
    this.bossExplosionStep = 0;
    this.bossRig.group.visible = false;

    this.playerX = 0;
    this.playerVx = 0;
    this.wingTrailAccum = 0;
    this.targetDragX = null;
    this.muzzleFlash = 0;
    this.cameraShake = 0;
    this.rapidLeft = 0;
    this.multiShotLeft = 0;
    this.doubleScoreLeft = 0;
    this.hasShield = false;
    this.shieldInvulnLeft = 0;
    this.lastUpgradeLabel = null;
    this.upgradeBannerTimer = 0;
    this.lastShotTime = performance.now();
    this.lastDiveTime = performance.now();
    this.phase = 'playing';
    this.enemiesNeedFullSync = true;

    this.syncEnemyInstances(0);
    this.emitHud();
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      this.lastDiveTime = performance.now();
      this.lastShotTime = performance.now();
      this.emitHud();
    }
  }

  public setCameraPreset(preset: CameraPreset): void {
    this.cameraPreset = preset;
    this.emitHud();
  }

  public setFireMode(mode: FireMode): void {
    this.fireMode = mode;
    this.emitHud();
  }

  public toggleAutoFire(): void {
    this.autoFire = !this.autoFire;
    this.emitHud();
  }

  public toggleMute(): void {
    this.audio.setMuted(!this.audio.isMuted());
    this.emitHud();
  }

  private getComboMultiplier(): number {
    return 1 + Math.min(3, Math.floor(this.comboCount / 6));
  }

  private incrementCombo(): void {
    this.comboCount += 1;
    this.comboTimer = 3.5;
  }

  private addScore(basePoints: number): void {
    const doubleBonus = this.doubleScoreLeft > 0 ? 2 : 1;
    this.score += basePoints * this.getComboMultiplier() * doubleBonus;
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      try {
        localStorage.setItem(BEST_SCORE_STORAGE_KEY, String(this.bestScore));
      } catch {
        // Ignore storage quota issues
      }
    }
  }

  private emitHud(): void {
    let activeDivers = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].colorLevel > 0 && this.enemies[i].isDiving) {
        activeDivers++;
      }
    }

    this.onHudChange({
      phase: this.phase,
      score: this.score,
      bestScore: this.bestScore,
      remainingCommits: this.remainingCommits,
      totalCommits: this.totalCommits,
      activeDivers,
      comboCount: this.comboCount,
      comboMultiplier: this.getComboMultiplier(),
      bossActive: this.bossState === 'entering' || this.bossState === 'active',
      bossName: 'Monolith Merge Boss',
      bossHp: Math.max(0, this.bossHp),
      bossMaxHp: this.bossMaxHp,
      bossPhase: this.bossPhase,
      autoFire: this.autoFire,
      muted: this.audio.isMuted(),
      cameraPreset: this.cameraPreset,
      fireMode: this.fireMode,
      rapidLeft: Math.ceil(this.rapidLeft),
      multiShotLeft: Math.ceil(this.multiShotLeft),
      doubleScoreLeft: Math.ceil(this.doubleScoreLeft),
      hasShield: this.hasShield,
      lastUpgradeLabel: this.lastUpgradeLabel,
      lastClearedDate: this.lastClearedDate,
    });
  }

  private allocBullet(
    x: number,
    z: number,
    vx: number,
    vz: number,
    colorHex: number,
    options?: {
      waveAmp?: number;
      wavePhase?: number;
      waveFreq?: number;
      pierceLeft?: number;
      scaleX?: number;
      scaleY?: number;
      scaleZ?: number;
    }
  ): void {
    if (this.activeBulletCount >= MAX_BULLETS) return;
    const b = this.bullets[this.activeBulletCount];
    this.activeBulletCount++;

    b.x = x;
    b.y = 0.72;
    b.z = z;
    b.prevX = x;
    b.prevZ = z;
    b.baseX = x;
    b.vx = vx;
    b.vz = vz;
    b.waveAmp = options?.waveAmp ?? 0;
    b.wavePhase = options?.wavePhase ?? 0;
    b.waveFreq = options?.waveFreq ?? 14;
    b.pierceLeft = options?.pierceLeft ?? 1;
    b.scaleX = options?.scaleX ?? 1;
    b.scaleY = options?.scaleY ?? 1;
    b.scaleZ = options?.scaleZ ?? 1;
    b.colorHex = colorHex;
    b.trailAccum = 0;
    b.hitSet.clear();
  }

  private removeBulletAt(index: number): void {
    const lastIdx = this.activeBulletCount - 1;
    if (index !== lastIdx) {
      const tmp = this.bullets[index];
      this.bullets[index] = this.bullets[lastIdx];
      this.bullets[lastIdx] = tmp;
    }
    this.activeBulletCount = lastIdx;
  }

  private fireVolley(): void {
    const extra = this.multiShotLeft > 0;
    const rapidGlow = this.rapidLeft > 0;
    const spawnZ = PLAYER_Z - 1.9;

    if (this.fireMode === 'pulse') {
      const col = rapidGlow ? 0xfacc15 : 0xff7b29;
      if (extra) {
        this.allocBullet(this.playerX - 0.92, spawnZ + 0.5, 0, -42, col, { scaleZ: 1.25 });
        this.allocBullet(this.playerX, spawnZ, 0, -44, col, { scaleX: 1.2, scaleZ: 1.4 });
        this.allocBullet(this.playerX + 0.92, spawnZ + 0.5, 0, -42, col, { scaleZ: 1.25 });
      } else {
        this.allocBullet(this.playerX, spawnZ, 0, -42, col, { scaleX: 1.15, scaleZ: 1.3 });
      }
    } else if (this.fireMode === 'spread') {
      const col = rapidGlow ? 0x67e8f9 : 0x38bdf8;
      const angles = extra ? [-0.36, -0.18, 0, 0.18, 0.36] : [-0.22, 0, 0.22];
      const spd = 39;
      for (const ang of angles) {
        this.allocBullet(
          this.playerX + Math.sin(ang) * 0.6,
          spawnZ,
          Math.sin(ang) * spd,
          -Math.cos(ang) * spd,
          col,
          { scaleX: 1.05, scaleZ: 1.15 }
        );
      }
    } else if (this.fireMode === 'helix') {
      const col = rapidGlow ? 0x86efac : 0x39d353;
      const spd = 35;
      this.allocBullet(this.playerX, spawnZ, 0, -spd, col, {
        waveAmp: 1.25,
        wavePhase: 0,
        waveFreq: 15,
        scaleX: 1.15,
        scaleZ: 1.2,
      });
      this.allocBullet(this.playerX, spawnZ, 0, -spd, col, {
        waveAmp: 1.25,
        wavePhase: Math.PI,
        waveFreq: 15,
        scaleX: 1.15,
        scaleZ: 1.2,
      });
      if (extra) {
        this.allocBullet(this.playerX - 1.05, spawnZ + 0.4, 0, -spd, col, {
          waveAmp: 0.9,
          wavePhase: Math.PI * 0.5,
          waveFreq: 15,
        });
        this.allocBullet(this.playerX + 1.05, spawnZ + 0.4, 0, -spd, col, {
          waveAmp: 0.9,
          wavePhase: Math.PI * 1.5,
          waveFreq: 15,
        });
      }
    } else if (this.fireMode === 'rail') {
      const col = rapidGlow ? 0xf0abfc : 0xc084fc;
      if (extra) {
        this.allocBullet(this.playerX - 0.72, spawnZ, 0, -60, col, {
          pierceLeft: 3,
          scaleX: 1.35,
          scaleY: 1.25,
          scaleZ: 2.5,
        });
        this.allocBullet(this.playerX + 0.72, spawnZ, 0, -60, col, {
          pierceLeft: 3,
          scaleX: 1.35,
          scaleY: 1.25,
          scaleZ: 2.5,
        });
      } else {
        this.allocBullet(this.playerX, spawnZ, 0, -62, col, {
          pierceLeft: 3,
          scaleX: 1.45,
          scaleY: 1.3,
          scaleZ: 2.6,
        });
      }
    }

    this.muzzleFlash = 1.0;
    this.audio.playShoot(this.fireMode);
  }

  private maybeSpawnPickup(x: number, z: number, initialLevel: number): void {
    if (this.activePickupCount >= 5 || this.activePickupCount >= MAX_PICKUPS) return;

    const dropChance = 0.18 + (initialLevel - 1) * 0.1;
    if (Math.random() > dropChance) return;

    const kinds: UpgradeKind[] = ['rapid', 'multishot', 'shield', 'double_score', 'weapon'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)];

    const pk = this.pickups[this.activePickupCount];
    this.activePickupCount++;
    pk.kind = kind;
    pk.x = THREE.MathUtils.clamp(x, -ARENA_HALF_WIDTH + 1, ARENA_HALF_WIDTH - 1);
    pk.y = 0.9;
    pk.z = z;
    pk.vz = 6.2 + Math.random() * 1.4;
    pk.spin = Math.random() * Math.PI * 2;
    pk.colorHex = UPGRADE_COLORS[kind];
  }

  private removePickupAt(index: number): void {
    const lastIdx = this.activePickupCount - 1;
    if (index !== lastIdx) {
      const tmp = this.pickups[index];
      this.pickups[index] = this.pickups[lastIdx];
      this.pickups[lastIdx] = tmp;
    }
    this.activePickupCount = lastIdx;
  }

  private applyUpgrade(kind: UpgradeKind): void {
    if (kind === 'rapid') {
      this.rapidLeft = Math.min(20, this.rapidLeft + 10);
      this.lastUpgradeLabel = UPGRADE_LABELS.rapid;
    } else if (kind === 'multishot') {
      this.multiShotLeft = Math.min(24, this.multiShotLeft + 12);
      this.lastUpgradeLabel = UPGRADE_LABELS.multishot;
    } else if (kind === 'shield') {
      this.hasShield = true;
      this.lastUpgradeLabel = UPGRADE_LABELS.shield;
    } else if (kind === 'double_score') {
      this.doubleScoreLeft = Math.min(24, this.doubleScoreLeft + 12);
      this.lastUpgradeLabel = UPGRADE_LABELS.double_score;
    } else {
      const specialModes: FireMode[] = ['spread', 'helix', 'rail'];
      const choices = specialModes.filter((m) => m !== this.fireMode);
      const picked = choices[Math.floor(Math.random() * choices.length)] ?? 'spread';
      this.fireMode = picked;
      this.rapidLeft = Math.max(this.rapidLeft, 6);
      const modeNames: Record<FireMode, string> = {
        pulse: 'Pulse Laser',
        spread: 'Triple Spread + Overdrive',
        helix: 'Twin Helix + Overdrive',
        rail: 'Piercing Railgun + Overdrive',
      };
      this.lastUpgradeLabel = modeNames[picked];
    }

    this.upgradeBannerTimer = 4.5;
    this.audio.playPowerUp();
    this.spawnShockwave(this.playerX, 0.16, PLAYER_Z, 0.5, 3.2, UPGRADE_COLORS[kind], 0.36);
    this.spawnParticles(this.playerX, 0.9, PLAYER_Z, 16, UPGRADE_COLORS[kind], 1.1, 1.0);
    this.emitHud();
  }

  private spawnShockwave(
    x: number,
    y: number,
    z: number,
    startRadius: number,
    endRadius: number,
    hexColor: number,
    maxLife = 0.38
  ): void {
    if (this.activeShockwaveCount >= MAX_SHOCKWAVES) return;
    _color.setHex(hexColor);
    const sw = this.shockwaves[this.activeShockwaveCount];
    this.activeShockwaveCount++;
    sw.x = x;
    sw.y = y;
    sw.z = z;
    sw.startRadius = startRadius;
    sw.endRadius = endRadius;
    sw.life = maxLife;
    sw.maxLife = maxLife;
    sw.r = _color.r;
    sw.g = _color.g;
    sw.b = _color.b;
  }

  private removeShockwaveAt(index: number): void {
    const lastIdx = this.activeShockwaveCount - 1;
    if (index !== lastIdx) {
      const tmp = this.shockwaves[index];
      this.shockwaves[index] = this.shockwaves[lastIdx];
      this.shockwaves[lastIdx] = tmp;
    }
    this.activeShockwaveCount = lastIdx;
  }

  private spawnTrail(
    x: number,
    y: number,
    z: number,
    yaw: number,
    width: number,
    length: number,
    hexColor: number,
    maxLife = 0.18
  ): void {
    if (this.activeTrailCount >= MAX_TRAILS) return;
    _color.setHex(hexColor);
    const tr = this.trails[this.activeTrailCount];
    this.activeTrailCount++;
    tr.x = x;
    tr.y = y;
    tr.z = z;
    tr.yaw = yaw;
    tr.width = width;
    tr.length = length;
    tr.life = maxLife;
    tr.maxLife = maxLife;
    tr.r = _color.r;
    tr.g = _color.g;
    tr.b = _color.b;
  }

  private removeTrailAt(index: number): void {
    const lastIdx = this.activeTrailCount - 1;
    if (index !== lastIdx) {
      const tmp = this.trails[index];
      this.trails[index] = this.trails[lastIdx];
      this.trails[lastIdx] = tmp;
    }
    this.activeTrailCount = lastIdx;
  }

  private allocEnemyBullet(
    x: number,
    z: number,
    vx: number,
    vz: number,
    colorHex: number,
    radius = 0.34
  ): void {
    if (this.activeEnemyBulletCount >= MAX_ENEMY_BULLETS) return;
    const eb = this.enemyBullets[this.activeEnemyBulletCount];
    this.activeEnemyBulletCount++;
    eb.x = x;
    eb.y = 0.78;
    eb.z = z;
    eb.prevX = x;
    eb.prevZ = z;
    eb.vx = vx;
    eb.vz = vz;
    eb.radius = radius;
    eb.colorHex = colorHex;
    eb.trailAccum = 0;
  }

  private removeEnemyBulletAt(index: number): void {
    const lastIdx = this.activeEnemyBulletCount - 1;
    if (index !== lastIdx) {
      const tmp = this.enemyBullets[index];
      this.enemyBullets[index] = this.enemyBullets[lastIdx];
      this.enemyBullets[lastIdx] = tmp;
    }
    this.activeEnemyBulletCount = lastIdx;
  }

  private spawnGuaranteedPickup(x: number, z: number): void {
    if (this.activePickupCount >= MAX_PICKUPS) return;
    const kinds: UpgradeKind[] = ['shield', 'rapid', 'multishot', 'double_score', 'weapon'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    const pk = this.pickups[this.activePickupCount];
    this.activePickupCount++;
    pk.kind = kind;
    pk.x = THREE.MathUtils.clamp(x, -ARENA_HALF_WIDTH + 1.5, ARENA_HALF_WIDTH - 1.5);
    pk.y = 0.9;
    pk.z = z;
    pk.vz = 6.2;
    pk.spin = Math.random() * Math.PI * 2;
    pk.colorHex = UPGRADE_COLORS[kind];
  }

  private startBossFight(): void {
    this.bossState = 'entering';
    this.bossMaxHp = 180;
    this.bossHp = 180;
    this.bossPhase = 1;
    this.bossX = 0;
    this.bossZ = -28;
    this.bossHitFlash = 0;
    this.bossFireTimer = 0.75;
    this.bossPatternIndex = 0;
    this.bossBurstLeft = 0;
    this.bossBurstTimer = 0;
    this.bossNextMilestone = 0.75;
    this.bossSupplyTimer = 7.5;
    this.bossDefeatTimer = 0;
    this.bossExplosionStep = 0;

    this.bossRig.group.position.set(this.bossX, 0, this.bossZ);
    this.bossRig.group.visible = true;
    this.cameraShake = 0.5;
    this.lastUpgradeLabel = 'WARNING: Monolith Merge Boss Approaching';
    this.upgradeBannerTimer = 4.0;
    this.audio.playBossEntrance();
    this.emitHud();
  }

  private fireBossAimedShot(originX: number, originZ: number, speed: number, colorHex: number): void {
    const dx = this.playerX - originX;
    const dz = PLAYER_Z - originZ;
    const dist = Math.hypot(dx, dz) || 1;
    this.allocEnemyBullet(originX, originZ, (dx / dist) * speed, (dz / dist) * speed, colorHex);
  }

  private damageBoss(damage: number, hitX: number, hitZ: number): void {
    if (this.bossState !== 'active') return;
    this.bossHp = Math.max(0, this.bossHp - damage);
    this.bossHitFlash = 1.0;
    this.incrementCombo();
    this.addScore(12 * damage);

    this.spawnParticles(hitX, 1.1, hitZ, 6, 0xff6b57, 0.9, 0.85);
    this.spawnShockwave(hitX, 0.35, hitZ, 0.35, 1.65, 0xf59e0b, 0.22);
    this.audio.playBossHit();

    const hpRatio = this.bossHp / this.bossMaxHp;
    if (this.bossPhase === 1 && hpRatio <= 0.5 && this.bossHp > 0) {
      this.bossPhase = 2;
      this.cameraShake = Math.min(0.65, this.cameraShake + 0.35);
      this.spawnShockwave(this.bossX, 0.25, this.bossZ, 1.0, 9.5, 0xf43f5e, 0.55);
      this.spawnParticles(this.bossX, 1.4, this.bossZ, 24, 0xf43f5e, 1.35, 1.15);
      this.audio.playBossEntrance();
      this.lastUpgradeLabel = 'Boss Enraged · Rapid Barrage';
      this.upgradeBannerTimer = 3.5;
    }

    if (hpRatio <= this.bossNextMilestone && this.bossHp > 0) {
      this.spawnGuaranteedPickup(this.bossX, this.bossZ + 1.5);
      this.bossNextMilestone -= 0.25;
    }

    if (this.bossHp <= 0) {
      this.bossState = 'defeated';
      this.bossDefeatTimer = 0.85;
      this.bossExplosionStep = 0;
      this.activeEnemyBulletCount = 0;
      this.enemyBulletMesh.count = 0;
      this.addScore(500);
      this.cameraShake = 1.0;
      this.spawnShockwave(this.bossX, 0.3, this.bossZ, 1.2, 12.5, 0xf43f5e, 0.65);
      this.spawnShockwave(this.bossX, 0.3, this.bossZ, 0.8, 9.0, 0xfacc15, 0.52);
      this.spawnParticles(this.bossX, 1.4, this.bossZ, 48, 0xff5a36, 1.65, 1.35);
      this.spawnParticles(this.bossX, 1.4, this.bossZ, 28, 0x39d353, 1.45, 1.2);
      this.audio.playBossDefeat();
    }

    this.emitHud();
  }

  private spawnParticles(
    x: number,
    y: number,
    z: number,
    count: number,
    hexColor: number,
    speedScale = 1.0,
    sizeScale = 1.0
  ): void {
    _color.setHex(hexColor);
    for (let s = 0; s < count && this.activeParticleCount < MAX_PARTICLES; s++) {
      const p = this.particles[this.activeParticleCount];
      this.activeParticleCount++;

      p.x = x;
      p.y = y;
      p.z = z;
      const angle = Math.random() * Math.PI * 2;
      const horiz = (2.2 + Math.random() * 6.5) * speedScale;
      p.vx = Math.cos(angle) * horiz;
      p.vy = (2.5 + Math.random() * 6.0) * speedScale;
      p.vz = Math.sin(angle) * horiz;
      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 14;
      p.vry = (Math.random() - 0.5) * 14;
      p.maxLife = 0.28 + Math.random() * 0.34;
      p.life = p.maxLife;
      p.size = (0.65 + Math.random() * 0.85) * sizeScale;
      p.r = _color.r;
      p.g = _color.g;
      p.b = _color.b;
    }
  }

  private removeParticleAt(index: number): void {
    const lastIdx = this.activeParticleCount - 1;
    if (index !== lastIdx) {
      const tmp = this.particles[index];
      this.particles[index] = this.particles[lastIdx];
      this.particles[lastIdx] = tmp;
    }
    this.activeParticleCount = lastIdx;
  }

  private damageEnemy(e: EnemyState, hitX: number, hitZ: number): boolean {
    const prevHex = GIT_COLORS_HEX[e.colorLevel];
    e.colorLevel -= 1;
    e.hitFlash = 1.0;
    this.enemyDirty[e.index] = 1;

    if (e.colorLevel === 0) {
      this.incrementCombo();
      this.addScore(e.maxHp);
      this.remainingCommits -= 1;
      this.lastClearedDate = e.date;
      e.isDiving = false;
      e.diveState = 'none';
      e.diveTimer = 0;
      this.cameraShake = Math.min(0.45, this.cameraShake + 0.14);
      this.spawnShockwave(e.x, 0.2, e.z, 0.35, 2.45, prevHex, 0.34);
      this.spawnParticles(e.x, e.y + 0.6, e.z, 12, prevHex, 1.1, 1.1);
      this.maybeSpawnPickup(e.x, e.z, e.initialLevel);
      this.audio.playDestroy();

      if (this.remainingCommits <= 0 && this.bossState === 'none') {
        this.startBossFight();
      }
      return true;
    }

    this.spawnParticles(hitX, 0.72, hitZ, 4, prevHex, 0.75, 0.7);
    this.audio.playHit();
    return false;
  }

  private updateGame(dt: number, elapsed: number): void {
    const now = performance.now();
    this.starField.position.z = (elapsed * 0.8) % 12;

    if (this.phase === 'playing') {
      let timersChanged = false;
      if (this.rapidLeft > 0) {
        this.rapidLeft = Math.max(0, this.rapidLeft - dt);
        if (this.rapidLeft === 0) timersChanged = true;
      }
      if (this.multiShotLeft > 0) {
        this.multiShotLeft = Math.max(0, this.multiShotLeft - dt);
        if (this.multiShotLeft === 0) timersChanged = true;
      }
      if (this.doubleScoreLeft > 0) {
        this.doubleScoreLeft = Math.max(0, this.doubleScoreLeft - dt);
        if (this.doubleScoreLeft === 0) timersChanged = true;
      }
      if (this.shieldInvulnLeft > 0) {
        this.shieldInvulnLeft = Math.max(0, this.shieldInvulnLeft - dt);
      }
      if (this.upgradeBannerTimer > 0) {
        this.upgradeBannerTimer = Math.max(0, this.upgradeBannerTimer - dt);
        if (this.upgradeBannerTimer === 0) {
          this.lastUpgradeLabel = null;
          timersChanged = true;
        }
      }

      if (this.comboTimer > 0) {
        this.comboTimer = Math.max(0, this.comboTimer - dt);
        if (this.comboTimer === 0 && this.comboCount > 0) {
          this.comboCount = 0;
          timersChanged = true;
        }
      }

      this.hudTickAccum += dt;
      if (
        (this.rapidLeft > 0 || this.multiShotLeft > 0 || this.doubleScoreLeft > 0) &&
        this.hudTickAccum >= 0.5
      ) {
        this.hudTickAccum = 0;
        timersChanged = true;
      }

      // 1. Player Movement (Keyboard + Smooth Drag)
      let moveDir = 0;
      if (this.keys['ArrowLeft'] || this.keys['a'] || this.keys['A']) moveDir -= 1;
      if (this.keys['ArrowRight'] || this.keys['d'] || this.keys['D']) moveDir += 1;

      const prevX = this.playerX;
      if (moveDir !== 0) {
        this.targetDragX = null;
        this.playerX += moveDir * PLAYER_SPEED * dt;
      } else if (this.isDragging && this.targetDragX !== null) {
        this.playerX = THREE.MathUtils.damp(this.playerX, this.targetDragX, 18, dt);
      }

      this.playerX = THREE.MathUtils.clamp(this.playerX, -ARENA_HALF_WIDTH, ARENA_HALF_WIDTH);
      this.playerVx = dt > 0 ? (this.playerX - prevX) / dt : 0;

      // Wingtip light trails during fast strafing
      if (Math.abs(this.playerVx) > 7.5) {
        this.wingTrailAccum += dt;
        if (this.wingTrailAccum >= 0.045) {
          this.wingTrailAccum = 0;
          this.spawnTrail(this.playerX - 1.82, 0.76, PLAYER_Z + 1.0, 0, 0.65, 0.85, 0x38bdf8, 0.16);
          this.spawnTrail(this.playerX + 1.82, 0.76, PLAYER_Z + 1.0, 0, 0.65, 0.85, 0x38bdf8, 0.16);
        }
      }

      // 2. Shooting
      const wantsFire = this.autoFire || Boolean(this.keys[' ']);
      let baseCooldown = SHOT_COOLDOWN_MS;
      if (this.fireMode === 'rail') baseCooldown = 390;
      else if (this.fireMode === 'spread') baseCooldown = 320;
      const effectiveCooldown = this.rapidLeft > 0 ? baseCooldown * 0.5 : baseCooldown;

      if (wantsFire && now - this.lastShotTime >= effectiveCooldown && this.bossState !== 'defeated') {
        this.fireVolley();
        this.lastShotTime = now;
      }

      // 3. Move Active Player Bullets + Luminous Trails
      for (let i = this.activeBulletCount - 1; i >= 0; i--) {
        const b = this.bullets[i];
        b.prevX = b.x;
        b.prevZ = b.z;
        b.baseX += b.vx * dt;
        b.z += b.vz * dt;
        if (b.waveAmp > 0) {
          b.wavePhase += dt * b.waveFreq;
          b.x = b.baseX + Math.sin(b.wavePhase) * b.waveAmp;
        } else {
          b.x = b.baseX;
        }

        b.trailAccum += dt;
        const trailRate = b.pierceLeft > 1 ? 0.024 : 0.036;
        if (b.trailAccum >= trailRate) {
          b.trailAccum = 0;
          const yaw = Math.atan2(-(b.x - b.prevX), -(b.z - b.prevZ));
          this.spawnTrail(
            b.x,
            b.y,
            b.z + 0.45,
            yaw,
            b.scaleX * 0.85,
            b.pierceLeft > 1 ? 2.1 : 1.15,
            b.colorHex,
            b.pierceLeft > 1 ? 0.2 : 0.14
          );
        }

        if (b.z < -22 || Math.abs(b.x) > ARENA_HALF_WIDTH + 6) {
          this.removeBulletAt(i);
        }
      }

      // 4. Update Falling Upgrade Pickups
      for (let i = this.activePickupCount - 1; i >= 0; i--) {
        const pk = this.pickups[i];
        pk.z += pk.vz * dt;
        pk.spin += dt * 3.4;
        pk.y = 0.9 + Math.sin(elapsed * 5 + i) * 0.16;

        if (Math.abs(pk.x - this.playerX) < 2.25 && Math.abs(pk.z - PLAYER_Z) < 1.55) {
          const kind = pk.kind;
          this.removePickupAt(i);
          this.applyUpgrade(kind);
          continue;
        }

        if (pk.z > PLAYER_Z + 5.5) {
          this.removePickupAt(i);
        }
      }

      // 5. Trigger Kamikaze Divers with Red Warning Telegraph (while wave enemies remain)
      let hudDirty = timersChanged;
      if (this.bossState === 'none' && now - this.lastDiveTime >= DIVE_INTERVAL_MS) {
        const candidates: EnemyState[] = [];
        for (let i = 0; i < this.enemies.length; i++) {
          const e = this.enemies[i];
          if (e.colorLevel > 0 && !e.isDiving) {
            candidates.push(e);
          }
        }

        if (candidates.length > 0) {
          const numDivers = Math.min(2, candidates.length);
          for (let i = 0; i < numDivers; i++) {
            const pickIdx = Math.floor(Math.random() * candidates.length);
            const diver = candidates[pickIdx];
            diver.isDiving = true;
            diver.diveState = 'telegraph';
            diver.diveTimer = DIVE_TELEGRAPH_SEC;
            diver.targetX = this.playerX;
            diver.targetZ = PLAYER_Z;
            this.enemyDirty[diver.index] = 1;
            candidates.splice(pickIdx, 1);
          }
          this.audio.playDiveWarning();
          hudDirty = true;
        }
        this.lastDiveTime = now;
      }

      // 6. Update Diving Enemies & Player Collision
      let hasActiveDivers = false;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.hitFlash > 0) {
          e.hitFlash = Math.max(0, e.hitFlash - dt * 7.5);
          this.enemyDirty[i] = 1;
        }

        if (e.colorLevel <= 0 || !e.isDiving) continue;

        hasActiveDivers = true;
        this.enemyDirty[i] = 1;

        if (e.diveState === 'telegraph') {
          e.diveTimer -= dt;
          const chargeRatio = 1 - Math.max(0, e.diveTimer) / DIVE_TELEGRAPH_SEC;
          e.y = 0.04 + chargeRatio * 0.65;
          e.spinAngle += dt * 7.0;

          if (e.diveTimer <= 0) {
            e.diveState = 'down';
            const dx = e.targetX - e.x;
            const dz = e.targetZ - e.z;
            const dist = Math.hypot(dx, dz) || 1;
            e.vx = (dx / dist) * e.diveSpeed;
            e.vz = (dz / dist) * e.diveSpeed;
            this.spawnShockwave(e.x, 0.35, e.z, 0.3, 1.85, 0xff2a4b, 0.28);
            this.audio.playDive();
          }
        } else if (e.diveState === 'down') {
          e.spinAngle += dt * 5.2;
          e.x += e.vx * dt;
          e.z += e.vz * dt;
          const progress = THREE.MathUtils.clamp(
            (e.z - e.originZ) / (e.targetZ - e.originZ || 1),
            0,
            1
          );
          e.y = 0.04 + Math.sin(progress * Math.PI) * 1.4 + 0.35;

          if (Math.random() < 0.45) {
            const yaw = Math.atan2(-e.vx, -e.vz);
            this.spawnTrail(e.x, e.y + 0.4, e.z - 0.35, yaw, 1.1, 1.35, 0xff4d6d, 0.18);
          }

          if (Math.abs(e.x - this.playerX) < 1.85 && Math.abs(e.z - PLAYER_Z) < 1.25) {
            if (this.hasShield || this.shieldInvulnLeft > 0) {
              if (this.hasShield) {
                this.hasShield = false;
                this.shieldInvulnLeft = 0.85;
                this.comboCount = 0;
                this.comboTimer = 0;
                this.audio.playShieldBreak();
                this.spawnShockwave(this.playerX, 0.4, PLAYER_Z, 0.6, 4.4, 0x38bdf8, 0.42);
                this.spawnParticles(this.playerX, 0.9, PLAYER_Z, 20, 0x38bdf8, 1.3, 1.05);
              }
              e.colorLevel = 1;
              this.damageEnemy(e, e.x, e.z);
              hudDirty = true;
            } else {
              this.triggerGameOver();
              break;
            }
          }

          if (e.colorLevel > 0 && e.z >= e.targetZ) {
            e.diveState = 'up';
            const dx = e.originX - e.x;
            const dz = e.originZ - e.z;
            const dist = Math.hypot(dx, dz) || 1;
            e.vx = (dx / dist) * (e.diveSpeed * 1.15);
            e.vz = (dz / dist) * (e.diveSpeed * 1.15);
          }
        } else if (e.diveState === 'up') {
          e.spinAngle += dt * 4.5;
          e.x += e.vx * dt;
          e.z += e.vz * dt;
          const dx = e.originX - e.x;
          const dz = e.originZ - e.z;
          const dist = Math.hypot(dx, dz);
          e.y = 0.04 + Math.min(1.0, dist * 0.08);

          if (dist < 0.35) {
            e.x = e.originX;
            e.z = e.originZ;
            e.y = 0.04;
            e.isDiving = false;
            e.diveState = 'none';
            e.diveTimer = 0;
            e.spinAngle = 0;
            this.enemyDirty[i] = 1;
            hudDirty = true;
          }
        }
      }

      // 6B. Boss Encounter Logic (Entering -> Continuous Barrage -> Defeated)
      if (this.bossState === 'entering') {
        this.bossZ = THREE.MathUtils.damp(this.bossZ, -10.5, 3.6, dt);
        this.bossRig.group.position.set(this.bossX, 0, this.bossZ);
        if (Math.abs(this.bossZ - -10.5) < 0.25) {
          this.bossZ = -10.5;
          this.bossState = 'active';
          this.spawnShockwave(this.bossX, 0.25, this.bossZ, 1.2, 10.5, 0xef4444, 0.55);
          this.cameraShake = 0.4;
          hudDirty = true;
        }
      } else if (this.bossState === 'active') {
        const strafeFreq = this.bossPhase === 2 ? 1.35 : 0.88;
        const desiredBossX =
          Math.sin(elapsed * strafeFreq) * 14.5 + THREE.MathUtils.clamp(this.playerX * 0.28, -5, 5);
        this.bossX = THREE.MathUtils.damp(
          this.bossX,
          THREE.MathUtils.clamp(desiredBossX, -ARENA_HALF_WIDTH + 4.2, ARENA_HALF_WIDTH - 4.2),
          4.2,
          dt
        );
        this.bossRig.group.position.set(this.bossX, 0, this.bossZ);

        // Periodic supply drops so player has shield/weapon refills during Boss fight
        this.bossSupplyTimer -= dt;
        if (this.bossSupplyTimer <= 0) {
          this.bossSupplyTimer = 8.0;
          this.spawnGuaranteedPickup(this.bossX, this.bossZ + 1.5);
        }

        // Boss continuous shooting patterns toward player
        const projSpeed = this.bossPhase === 2 ? 22.5 : 18.0;
        if (this.bossBurstLeft > 0) {
          this.bossBurstTimer -= dt;
          if (this.bossBurstTimer <= 0) {
            this.bossBurstTimer = 0.16;
            this.bossBurstLeft -= 1;
            const dx = this.bossBurstAimX - this.bossX;
            const dz = PLAYER_Z - (this.bossZ + 1.6);
            const dist = Math.hypot(dx, dz) || 1;
            this.allocEnemyBullet(
              this.bossX,
              this.bossZ + 1.6,
              (dx / dist) * (projSpeed + 2.5),
              (dz / dist) * (projSpeed + 2.5),
              0xf43f5e,
              0.36
            );
            this.audio.playBossShoot();
          }
        }

        this.bossFireTimer -= dt;
        if (this.bossFireTimer <= 0) {
          this.bossFireTimer = this.bossPhase === 2 ? 0.72 : 0.98;
          const pattern = this.bossPatternIndex % 3;
          this.bossPatternIndex += 1;

          if (pattern === 0) {
            // Aimed twin bolts from left & right turrets
            this.fireBossAimedShot(this.bossX - 2.35, this.bossZ + 1.65, projSpeed, 0xff3b5c);
            this.fireBossAimedShot(this.bossX + 2.35, this.bossZ + 1.65, projSpeed, 0xff3b5c);
            this.audio.playBossShoot();
          } else if (pattern === 1) {
            // Aimed fan volley (3-way Phase 1, 5-way Phase 2)
            const baseAngle = Math.atan2(this.playerX - this.bossX, PLAYER_Z - (this.bossZ + 1.5));
            const offsets = this.bossPhase === 2 ? [-0.36, -0.18, 0, 0.18, 0.36] : [-0.22, 0, 0.22];
            for (const off of offsets) {
              const ang = baseAngle + off;
              this.allocEnemyBullet(
                this.bossX,
                this.bossZ + 1.5,
                Math.sin(ang) * projSpeed,
                Math.cos(ang) * projSpeed,
                0xf59e0b
              );
            }
            this.audio.playBossShoot();
          } else {
            // Rapid 3-shot aimed stream toward player
            this.bossBurstLeft = this.bossPhase === 2 ? 4 : 3;
            this.bossBurstTimer = 0;
            this.bossBurstAimX = this.playerX;
          }
        }
      } else if (this.bossState === 'defeated') {
        this.bossDefeatTimer -= dt;
        this.bossExplosionStep += dt;
        if (this.bossExplosionStep >= 0.16) {
          this.bossExplosionStep = 0;
          const rx = this.bossX + (Math.random() - 0.5) * 5.2;
          const rz = this.bossZ + (Math.random() - 0.5) * 2.6;
          this.spawnShockwave(rx, 0.35, rz, 0.4, 3.8, 0xf59e0b, 0.35);
          this.spawnParticles(rx, 1.1, rz, 14, 0xff4d6d, 1.3, 1.15);
        }
        if (this.bossDefeatTimer <= 0) {
          this.bossRig.group.visible = false;
          this.bossState = 'none';
          this.phase = 'victory';
          this.audio.playVictory();
          hudDirty = true;
        }
      }

      if (this.bossHitFlash > 0) {
        this.bossHitFlash = Math.max(0, this.bossHitFlash - dt * 8);
      }

      // 6C. Update Boss Projectiles + Swept Player Hit Check
      for (let i = this.activeEnemyBulletCount - 1; i >= 0; i--) {
        const eb = this.enemyBullets[i];
        eb.prevX = eb.x;
        eb.prevZ = eb.z;
        eb.x += eb.vx * dt;
        eb.z += eb.vz * dt;

        eb.trailAccum += dt;
        if (eb.trailAccum >= 0.032) {
          eb.trailAccum = 0;
          const yaw = Math.atan2(-eb.vx, -eb.vz);
          this.spawnTrail(eb.x, eb.y, eb.z - 0.35, yaw, 0.9, 1.35, eb.colorHex, 0.17);
        }

        if (segmentIntersectsAABB(eb.prevX, eb.prevZ, eb.x, eb.z, this.playerX, PLAYER_Z, 1.55, 1.05)) {
          this.removeEnemyBulletAt(i);
          if (this.hasShield || this.shieldInvulnLeft > 0) {
            if (this.hasShield) {
              this.hasShield = false;
              this.shieldInvulnLeft = 0.9;
              this.comboCount = 0;
              this.comboTimer = 0;
              this.audio.playShieldBreak();
              this.spawnShockwave(this.playerX, 0.4, PLAYER_Z, 0.6, 4.4, 0x38bdf8, 0.42);
              this.spawnParticles(this.playerX, 0.9, PLAYER_Z, 20, 0x38bdf8, 1.3, 1.05);
              hudDirty = true;
            }
          } else {
            this.triggerGameOver();
            break;
          }
          continue;
        }

        if (eb.z > PLAYER_Z + 8 || Math.abs(eb.x) > ARENA_HALF_WIDTH + 8) {
          this.removeEnemyBulletAt(i);
        }
      }

      // 7. Continuous Swept Segment-vs-AABB Bullet Collision (Enemies + Boss)
      for (let bi = this.activeBulletCount - 1; bi >= 0; bi--) {
        const b = this.bullets[bi];
        const minBZ = b.z < b.prevZ ? b.z : b.prevZ;
        const maxBZ = b.z > b.prevZ ? b.z : b.prevZ;
        const minBX = b.x < b.prevX ? b.x : b.prevX;
        const maxBX = b.x > b.prevX ? b.x : b.prevX;
        const padW = (b.scaleX - 1) * 0.14;
        const padZ = (b.scaleZ - 1) * 0.18;

        // Check Boss Hitbox first if Boss is active
        if (this.bossState === 'active') {
          const bossHalfW = 3.55 + padW;
          const bossHalfZ = 2.05 + padZ;
          if (
            this.bossZ >= minBZ - bossHalfZ &&
            this.bossZ <= maxBZ + bossHalfZ &&
            this.bossX >= minBX - bossHalfW &&
            this.bossX <= maxBX + bossHalfW &&
            !b.hitSet.has(-1) &&
            segmentIntersectsAABB(b.prevX, b.prevZ, b.x, b.z, this.bossX, this.bossZ, bossHalfW, bossHalfZ)
          ) {
            b.hitSet.add(-1);
            const dmg = b.pierceLeft > 1 ? 2 : 1;
            b.pierceLeft = 0;
            this.damageBoss(dmg, b.x, b.z);
            this.removeBulletAt(bi);
            continue;
          }
        }

        // O(1) early-out when no divers are out and bullet is below the grid
        if (this.remainingCommits <= 0 || (!hasActiveDivers && minBZ > -9.0)) {
          continue;
        }

        for (let ei = 0; ei < this.enemies.length; ei++) {
          const e = this.enemies[ei];
          if (e.colorLevel <= 0) continue;
          if (b.pierceLeft > 1 && b.hitSet.has(e.index)) continue;

          const hitHalfW = (e.isDiving ? 0.72 : 0.64) + padW;
          const hitHalfZ = (e.isDiving ? 0.78 : 0.7) + padZ;

          // Cheap AABB rejection before swept slab test
          if (
            e.z < minBZ - hitHalfZ ||
            e.z > maxBZ + hitHalfZ ||
            e.x < minBX - hitHalfW ||
            e.x > maxBX + hitHalfW
          ) {
            continue;
          }

          if (segmentIntersectsAABB(b.prevX, b.prevZ, b.x, b.z, e.x, e.z, hitHalfW, hitHalfZ)) {
            b.hitSet.add(e.index);
            b.pierceLeft -= 1;

            const killed = this.damageEnemy(e, b.x, b.z);
            if (killed) hudDirty = true;

            if (b.pierceLeft <= 0) {
              this.removeBulletAt(bi);
              break;
            }
          }
        }
      }

      if (hudDirty) {
        this.emitHud();
      }
    }

    // 8. Update Player Ship Kinematics, Shield Ring & Thruster Plumes
    this.playerRig.group.position.x = this.playerX;
    this.playerRig.group.visible = this.phase !== 'gameover';

    this.playerRig.shieldRing.visible = this.hasShield || this.shieldInvulnLeft > 0;
    if (this.playerRig.shieldRing.visible) {
      this.playerRig.shieldRing.rotation.y = elapsed * 2.6;
      const pulse = 1 + Math.sin(elapsed * 8) * 0.04;
      this.playerRig.shieldRing.scale.setScalar(pulse);
    }

    const targetRoll = THREE.MathUtils.clamp(-this.playerVx * 0.022, -0.42, 0.42);
    const targetPitch = Math.abs(this.playerVx) > 0.5 ? -0.06 : 0.02;
    this.playerRig.hullPivot.rotation.z = THREE.MathUtils.damp(
      this.playerRig.hullPivot.rotation.z,
      targetRoll,
      12,
      dt
    );
    this.playerRig.hullPivot.rotation.x = THREE.MathUtils.damp(
      this.playerRig.hullPivot.rotation.x,
      targetPitch,
      10,
      dt
    );
    this.playerRig.hullPivot.position.y = 0.65 + Math.sin(elapsed * 4.2) * 0.05;

    const flameFlicker =
      0.85 + Math.sin(elapsed * 42) * 0.22 + Math.min(0.35, Math.abs(this.playerVx) * 0.015);
    this.playerRig.leftFlame.scale.set(1, 1, flameFlicker);
    this.playerRig.rightFlame.scale.set(1, 1, flameFlicker);

    if (this.muzzleFlash > 0) {
      this.muzzleFlash = Math.max(0, this.muzzleFlash - dt * 11);
    }
    const muzzleMat = this.playerRig.muzzleGlow.material as THREE.MeshBasicMaterial;
    muzzleMat.opacity = this.muzzleFlash * 0.75;
    this.playerRig.muzzleGlow.scale.setScalar(0.6 + this.muzzleFlash * 0.7);

    // 9. Update Active Particles, Shockwave Rings & Luminous Trails
    for (let i = this.activeParticleCount - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.removeParticleAt(i);
        continue;
      }
      p.vy -= 18 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0.1) {
        p.y = 0.1;
        p.vy *= -0.45;
      }
      p.rx += p.vrx * dt;
      p.ry += p.vry * dt;
    }

    for (let i = this.activeShockwaveCount - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      if (sw.life <= 0) {
        this.removeShockwaveAt(i);
      }
    }

    for (let i = this.activeTrailCount - 1; i >= 0; i--) {
      const tr = this.trails[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        this.removeTrailAt(i);
      }
    }

    if (this.bossRig.group.visible) {
      const aimAngle = Math.atan2(this.playerX - this.bossX, PLAYER_Z - this.bossZ);
      this.bossRig.updateVisuals(elapsed, this.bossPhase, this.bossHitFlash, aimAngle);
    }

    // 10. Smooth Camera Damping + Tighter Player Tracking + Screen Shake
    const preset = CAMERA_PRESETS[this.cameraPreset];
    const aspect = this.camera.aspect || 1;
    const narrowBoost = aspect < 1.25 ? Math.min(1.38, 1.25 / Math.max(aspect, 0.6)) : 1.0;
    const followX = aspect < 1.25 ? Math.min(0.95, preset.followX + 0.08) : preset.followX;
    const lookFollowX = aspect < 1.25 ? Math.min(0.98, preset.lookFollowX + 0.04) : preset.lookFollowX;

    this.currentCamPos.x = THREE.MathUtils.damp(
      this.currentCamPos.x,
      preset.pos[0] + this.playerX * followX,
      9.0,
      dt
    );
    this.currentCamPos.y = THREE.MathUtils.damp(
      this.currentCamPos.y,
      preset.pos[1] * narrowBoost,
      6.5,
      dt
    );
    this.currentCamPos.z = THREE.MathUtils.damp(
      this.currentCamPos.z,
      preset.pos[2] * narrowBoost,
      6.5,
      dt
    );

    this.currentCamLook.x = THREE.MathUtils.damp(
      this.currentCamLook.x,
      preset.look[0] + this.playerX * lookFollowX,
      9.5,
      dt
    );
    this.currentCamLook.y = THREE.MathUtils.damp(this.currentCamLook.y, preset.look[1], 6.5, dt);
    this.currentCamLook.z = THREE.MathUtils.damp(this.currentCamLook.z, preset.look[2], 6.5, dt);

    if (this.cameraShake > 0) {
      this.cameraShake = Math.max(0, this.cameraShake - dt * 2.4);
    }

    const shakeAmp = this.cameraShake * 0.55;
    this.camera.position.set(
      this.currentCamPos.x + (Math.random() - 0.5) * shakeAmp,
      this.currentCamPos.y + (Math.random() - 0.5) * shakeAmp,
      this.currentCamPos.z
    );
    this.camera.lookAt(this.currentCamLook);

    // 11. Sync InstancedMeshes (dirty-only for enemies, .count-compacted for pools)
    this.syncEnemyInstances(elapsed);
    this.syncBulletInstances();
    this.syncEnemyBulletInstances();
    this.syncPickupInstances();
    this.syncParticleInstances();
    this.syncShockwaveInstances();
    this.syncTrailInstances();
    this.syncTelegraphInstances(elapsed);
  }

  private triggerGameOver(): void {
    this.phase = 'gameover';
    this.cameraShake = 0.9;
    this.spawnParticles(this.playerX, 0.8, PLAYER_Z, 28, 0x38bdf8, 1.4, 1.25);
    this.spawnParticles(this.playerX, 0.8, PLAYER_Z, 18, 0xf97316, 1.2, 1.0);
    this.audio.playGameOver();
    this.emitHud();
  }

  private syncEnemyInstances(elapsed: number): void {
    if (!this.enemyBodyMesh || !this.enemyCoreMesh) return;

    let anyUpdated = false;
    const full = this.enemiesNeedFullSync;

    for (let i = 0; i < this.enemies.length; i++) {
      if (!full && this.enemyDirty[i] === 0) continue;
      this.enemyDirty[i] = 0;
      anyUpdated = true;

      const e = this.enemies[i];
      if (e.colorLevel <= 0) {
        _dummy.scale.set(0, 0, 0);
        _dummy.updateMatrix();
        this.enemyBodyMesh.setMatrixAt(i, _dummy.matrix);
        this.enemyCoreMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }

      const h = LEVEL_HEIGHTS[e.colorLevel];
      _dummy.position.set(e.x, e.y, e.z);
      if (e.isDiving) {
        _dummy.rotation.set(0.32, e.spinAngle, Math.sin(e.spinAngle) * 0.15);
      } else {
        _dummy.rotation.set(0, 0, 0);
      }
      _dummy.scale.set(1, h, 1);
      _dummy.updateMatrix();
      this.enemyBodyMesh.setMatrixAt(i, _dummy.matrix);

      _color.setHex(GIT_COLORS_HEX[e.colorLevel]);
      if (e.isDiving) {
        const pulse = 0.55 + Math.sin(elapsed * 14 + i) * 0.25;
        _color.lerp(_diveColor, pulse);
      }
      if (e.hitFlash > 0) {
        _color.lerp(_flashColor, e.hitFlash);
      }
      this.enemyBodyMesh.setColorAt(i, _color);

      _dummy.position.set(e.x, e.y + h + 0.07, e.z);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      this.enemyCoreMesh.setMatrixAt(i, _dummy.matrix);

      if (e.isDiving) {
        _color.setHex(0xff5a36).multiplyScalar(1.35);
      } else {
        _color.setHex(GIT_COLORS_HEX[e.colorLevel]).multiplyScalar(1.25 + e.colorLevel * 0.12);
      }
      this.enemyCoreMesh.setColorAt(i, _color);
    }

    this.enemiesNeedFullSync = false;

    if (anyUpdated) {
      this.enemyBodyMesh.instanceMatrix.needsUpdate = true;
      if (this.enemyBodyMesh.instanceColor) this.enemyBodyMesh.instanceColor.needsUpdate = true;
      this.enemyCoreMesh.instanceMatrix.needsUpdate = true;
      if (this.enemyCoreMesh.instanceColor) this.enemyCoreMesh.instanceColor.needsUpdate = true;
    }
  }

  private syncBulletInstances(): void {
    const count = this.activeBulletCount;
    this.bulletMesh.count = count;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const b = this.bullets[i];
      _dummy.position.set(b.x, b.y, b.z);
      const yaw = Math.atan2(-(b.x - b.prevX), -(b.z - b.prevZ));
      _dummy.rotation.set(0, yaw, 0);
      _dummy.scale.set(b.scaleX, b.scaleY, b.scaleZ);
      _dummy.updateMatrix();
      this.bulletMesh.setMatrixAt(i, _dummy.matrix);
      this.bulletMesh.setColorAt(i, _color.setHex(b.colorHex).multiplyScalar(1.2));
    }
    this.bulletMesh.instanceMatrix.needsUpdate = true;
    if (this.bulletMesh.instanceColor) this.bulletMesh.instanceColor.needsUpdate = true;
  }

  private syncPickupInstances(): void {
    const count = this.activePickupCount;
    this.pickupMesh.count = count;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const pk = this.pickups[i];
      const pulse = 1.0 + Math.sin(pk.spin * 2) * 0.14;
      _dummy.position.set(pk.x, pk.y, pk.z);
      _dummy.rotation.set(pk.spin * 0.7, pk.spin, 0);
      _dummy.scale.setScalar(pulse);
      _dummy.updateMatrix();
      this.pickupMesh.setMatrixAt(i, _dummy.matrix);
      this.pickupMesh.setColorAt(i, _color.setHex(pk.colorHex).multiplyScalar(1.25));
    }
    this.pickupMesh.instanceMatrix.needsUpdate = true;
    if (this.pickupMesh.instanceColor) this.pickupMesh.instanceColor.needsUpdate = true;
  }

  private syncParticleInstances(): void {
    const count = this.activeParticleCount;
    this.particleMesh.count = count;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const p = this.particles[i];
      const scale = p.size * (p.life / p.maxLife);
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(p.rx, p.ry, p.rz);
      _dummy.scale.setScalar(scale);
      _dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, _dummy.matrix);
      this.particleMesh.setColorAt(i, _color.setRGB(p.r, p.g, p.b));
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
  }

  private syncEnemyBulletInstances(): void {
    const count = this.activeEnemyBulletCount;
    this.enemyBulletMesh.count = count;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const eb = this.enemyBullets[i];
      _dummy.position.set(eb.x, eb.y, eb.z);
      const yaw = Math.atan2(-eb.vx, -eb.vz);
      _dummy.rotation.set(0, yaw, 0);
      _dummy.scale.setScalar(1.0);
      _dummy.updateMatrix();
      this.enemyBulletMesh.setMatrixAt(i, _dummy.matrix);
      this.enemyBulletMesh.setColorAt(i, _color.setHex(eb.colorHex).multiplyScalar(1.35));
    }
    this.enemyBulletMesh.instanceMatrix.needsUpdate = true;
    if (this.enemyBulletMesh.instanceColor) this.enemyBulletMesh.instanceColor.needsUpdate = true;
  }

  private syncShockwaveInstances(): void {
    const count = this.activeShockwaveCount;
    this.shockwaveMesh.count = count;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const sw = this.shockwaves[i];
      const progress = 1 - sw.life / sw.maxLife;
      const eased = 1 - (1 - progress) * (1 - progress);
      const radius = THREE.MathUtils.lerp(sw.startRadius, sw.endRadius, eased);
      const fade = Math.pow(1 - progress, 1.7);

      _dummy.position.set(sw.x, sw.y, sw.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(radius, 1, radius);
      _dummy.updateMatrix();
      this.shockwaveMesh.setMatrixAt(i, _dummy.matrix);
      this.shockwaveMesh.setColorAt(i, _color.setRGB(sw.r * fade, sw.g * fade, sw.b * fade));
    }
    this.shockwaveMesh.instanceMatrix.needsUpdate = true;
    if (this.shockwaveMesh.instanceColor) this.shockwaveMesh.instanceColor.needsUpdate = true;
  }

  private syncTrailInstances(): void {
    const count = this.activeTrailCount;
    this.trailMesh.count = count;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const tr = this.trails[i];
      const alpha = Math.max(0, tr.life / tr.maxLife);
      const fade = alpha * alpha;

      _dummy.position.set(tr.x, tr.y, tr.z);
      _dummy.rotation.set(0, tr.yaw, 0);
      _dummy.scale.set(tr.width * (0.4 + 0.6 * alpha), 1, tr.length * alpha);
      _dummy.updateMatrix();
      this.trailMesh.setMatrixAt(i, _dummy.matrix);
      this.trailMesh.setColorAt(i, _color.setRGB(tr.r * fade, tr.g * fade, tr.b * fade));
    }
    this.trailMesh.instanceMatrix.needsUpdate = true;
    if (this.trailMesh.instanceColor) this.trailMesh.instanceColor.needsUpdate = true;
  }

  private syncTelegraphInstances(elapsed: number): void {
    let beamCount = 0;
    for (let i = 0; i < this.enemies.length && beamCount < MAX_TELEGRAPHS; i++) {
      const e = this.enemies[i];
      if (
        e.colorLevel <= 0 ||
        !e.isDiving ||
        (e.diveState !== 'telegraph' && e.diveState !== 'down')
      ) {
        continue;
      }

      const dx = e.targetX - e.x;
      const dz = e.targetZ - e.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.4) continue;

      const isTelegraph = e.diveState === 'telegraph';
      const pulse = isTelegraph ? 0.65 + 0.35 * Math.sin(elapsed * 28) : 0.45;
      const yaw = Math.atan2(dx, dz);

      _dummy.position.set((e.x + e.targetX) * 0.5, 0.14, (e.z + e.targetZ) * 0.5);
      _dummy.rotation.set(0, yaw, 0);
      _dummy.scale.set(isTelegraph ? 1.15 : 0.65, 1, len);
      _dummy.updateMatrix();
      this.telegraphBeamMesh.setMatrixAt(beamCount, _dummy.matrix);
      this.telegraphBeamMesh.setColorAt(
        beamCount,
        _color.setRGB(1.0 * pulse, 0.16 * pulse, 0.24 * pulse)
      );

      const ringScale = isTelegraph ? 0.9 + Math.sin(elapsed * 20) * 0.18 : 0.7;
      _dummy.position.set(e.targetX, 0.1, e.targetZ);
      _dummy.rotation.set(0, elapsed * 3.5, 0);
      _dummy.scale.setScalar(ringScale);
      _dummy.updateMatrix();
      this.telegraphTargetMesh.setMatrixAt(beamCount, _dummy.matrix);
      this.telegraphTargetMesh.setColorAt(
        beamCount,
        _color.setRGB(1.0 * pulse, 0.18 * pulse, 0.28 * pulse)
      );

      beamCount += 1;
    }

    this.telegraphBeamMesh.count = beamCount;
    this.telegraphTargetMesh.count = beamCount;
    if (beamCount > 0) {
      this.telegraphBeamMesh.instanceMatrix.needsUpdate = true;
      if (this.telegraphBeamMesh.instanceColor) this.telegraphBeamMesh.instanceColor.needsUpdate = true;
      this.telegraphTargetMesh.instanceMatrix.needsUpdate = true;
      if (this.telegraphTargetMesh.instanceColor) {
        this.telegraphTargetMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private startLoop(): void {
    const tick = () => {
      if (this.disposed) return;

      const rawDelta = this.clock.getDelta();
      const dt = Math.min(rawDelta, 0.05);
      const elapsed = this.clock.getElapsedTime();

      this.updateGame(dt, elapsed);
      this.renderer.render(this.scene, this.camera);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    tick();
  }

  private updateDragFromPointer(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    _pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    _raycaster.setFromCamera(_pointerNdc, this.camera);
    if (_raycaster.ray.intersectPlane(_arenaPlane, _rayHit)) {
      this.targetDragX = THREE.MathUtils.clamp(_rayHit.x, -ARENA_HALF_WIDTH, ARENA_HALF_WIDTH);
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.audio.unlock();
    this.keys[e.key] = true;

    if (e.key === 'Enter' && (this.phase === 'gameover' || this.phase === 'victory')) {
      this.resetGame();
    } else if (e.key === 'p' || e.key === 'P') {
      this.togglePause();
    } else if (e.key === 'm' || e.key === 'M') {
      this.toggleMute();
    } else if (e.key === '1') {
      this.setFireMode('pulse');
    } else if (e.key === '2') {
      this.setFireMode('spread');
    } else if (e.key === '3') {
      this.setFireMode('helix');
    } else if (e.key === '4') {
      this.setFireMode('rail');
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys[e.key] = false;
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.audio.unlock();
    if (this.phase !== 'playing') return;
    this.isDragging = true;
    this.updateDragFromPointer(e.clientX, e.clientY);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.isDragging || this.phase !== 'playing') return;
    this.updateDragFromPointer(e.clientX, e.clientY);
  };

  private onPointerUp = (): void => {
    this.isDragging = false;
    this.targetDragX = null;
  };

  private onResize = (): void => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(width, height);
  };

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.onContextLostChange?.(true);
  };

  private onContextRestored = (): void => {
    this.onContextLostChange?.(false);
    this.startLoop();
  };

  private bindEvents(): void {
    const canvas = this.renderer.domElement;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    const canvas = this.renderer.domElement;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerUp);
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);

    this.playerRig.dispose();
    this.bossRig.dispose();
    if (this.enemyBodyMesh) {
      this.enemyBodyMesh.geometry.dispose();
      (this.enemyBodyMesh.material as THREE.Material).dispose();
    }
    if (this.enemyCoreMesh) {
      this.enemyCoreMesh.geometry.dispose();
      (this.enemyCoreMesh.material as THREE.Material).dispose();
    }
    this.disposableGeometries.forEach((g) => g.dispose());
    this.disposableMaterials.forEach((m) => m.dispose());
    this.disposableTextures.forEach((t) => t.dispose());
    this.envMap?.dispose();
    this.renderer.dispose();

    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
