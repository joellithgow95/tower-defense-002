/** Draws a match. It only reads the state; it never changes the game. */
import * as THREE from 'three';
import { CELL, DOUSE_BURNING_TICKS, DOUSE_GROUND_FIRE_TICKS, DOUSE_SPIRIT_RATE, DOUSE_TELEGRAPH_TICKS, SPAWNER_RALLY_RANGE, alive, avatarAttackTarget, avatarAttackTowerTarget, avatarIgniteTarget, avatarPowerFor, enemies, hasBase, inTerritory, isAvatarHealingAtBase, isTroopDousingTower, nearEnemyCastle, players, spiritDouseTarget, spiritGroundDouseTarget, troopHealth, troopPosition } from '../core/sim';
import type { Config, GameEvent, Player, State } from '../core/types';

/** A player this screen controls, and where its wisp is pointing (null while walking or idle). */
export type LocalSpirit = { player: Player; wisp: { x: number; y: number } | null };
import { PLAYER_COLORS, type ModelTheme, defaultModelTheme, avatarModel, castleModel, fpWeaponModel, rockModel, shallowFoundationModel, sluiceLeaf, sluiceWheel, spiritModel, spiritOrbModel, terrainModel, towerFireOverlay, towerModel, troopModel } from './models';

export function createView(canvas: HTMLCanvasElement, initialTheme: ModelTheme = defaultModelTheme) {
  let theme: ModelTheme = initialTheme;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2433);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 500);
  scene.add(camera);
  scene.add(new THREE.HemisphereLight(0xdfeaff, 0x4a4030, 1.6));
  const sun = new THREE.DirectionalLight(0xfff0d0, 1.7);
  sun.position.set(-8, 18, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20 });
  scene.add(sun);

  let board = new THREE.Group();
  scene.add(board);
  const towers = new Map<number, { model: THREE.Group; bar: THREE.Mesh; ruined: boolean; fire: ReturnType<typeof towerFireOverlay> }>();
  const troops = new Map<number, { model: THREE.Group; bar: THREE.Mesh; ring: THREE.Mesh; ox: number; oz: number }>();
  const rallyFlags = new Map<number, THREE.Group>();
  const groundFires = new Map<number, { group: THREE.Group; flames: THREE.Group; scorch: THREE.Mesh }>();
  let effects: { mesh: THREE.Mesh; age: number; life: number; update: (p: number) => void }[] = [];
  let selectedSpawnerUid: number | null = null;
  let spawnerHoverCell: { x: number; y: number } | null = null;
  let size = { width: 1, height: 1 };
  let spirits: { walk: THREE.Group; orb: ReturnType<typeof spiritOrbModel>; reach: THREE.Mesh }[] = [];
  let avatars: { active: THREE.Group; suspended: THREE.Group; bar: THREE.Mesh; attackRange: THREE.Mesh; powerRange: THREE.Mesh }[] = [];
  let firstPersonMode = false;
  let fpBlend = 0;
  let fpYaw = Math.PI / 2;
  let fpPitch = -0.1;
  let wasEmbodied = false;
  let fpWeapon: ReturnType<typeof fpWeaponModel> | null = null;
  let fpWeaponPlayer: Player = -1;
  let stormTiles: THREE.Mesh[] = [];
  const stormTileMat = new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.42, depthWrite: false });
  let floodTiles: THREE.Mesh[] = [];
  const floodTileMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42, depthWrite: false });
  let avatarAnim: { swingAge: number; swingAngle: number; lungeX: number; lungeZ: number; castAge: number }[] = [];
  let lastAvatarPos: { x: number; z: number }[] = [];
  let cameraShake = 0;
  const hitFlash = new Map<number, number>();
  const reachGeometry = new THREE.RingGeometry(0.95, 1, 48);
  const towerBarGeometry = new THREE.BoxGeometry(0.62, 0.06, 0.06);
  const avatarBarGeometry = new THREE.BoxGeometry(0.65, 0.08, 0.08);
  const troopRingGeometry = new THREE.RingGeometry(0.24, 0.34, 20);
  const defendRingMaterial = new THREE.MeshBasicMaterial({ color: 0x6ec6ff, transparent: true, opacity: 0.75, depthWrite: false });
  const rallyRingMaterial = new THREE.MeshBasicMaterial({ color: 0xffb703, transparent: true, opacity: 0.85, depthWrite: false });
  const slowRingMaterial = new THREE.MeshBasicMaterial({ color: 0xb388ff, transparent: true, opacity: 0.9, depthWrite: false });
  const strikeTargetRing = new THREE.Mesh(
    new THREE.RingGeometry(0.36, 0.5, 24),
    new THREE.MeshBasicMaterial({ color: 0xff595e, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false }),
  );
  strikeTargetRing.rotation.x = -Math.PI / 2;
  strikeTargetRing.visible = false;
  scene.add(strikeTargetRing);
  const igniteTargetRing = new THREE.Mesh(
    new THREE.RingGeometry(0.48, 0.62, 6),
    new THREE.MeshBasicMaterial({ color: 0xff8c2b, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false }),
  );
  igniteTargetRing.rotation.x = -Math.PI / 2;
  igniteTargetRing.visible = false;
  scene.add(igniteTargetRing);
  const spawnerSelectRing = new THREE.Mesh(
    new THREE.RingGeometry(0.52, 0.66, 28),
    new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }),
  );
  spawnerSelectRing.rotation.x = -Math.PI / 2;
  spawnerSelectRing.visible = false;
  scene.add(spawnerSelectRing);
  const spawnerRangeRing = new THREE.Mesh(
    new THREE.RingGeometry(0.975, 1, 64),
    new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.48, side: THREE.DoubleSide, depthWrite: false }),
  );
  spawnerRangeRing.rotation.x = -Math.PI / 2;
  spawnerRangeRing.visible = false;
  scene.add(spawnerRangeRing);
  const spawnerLineGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const spawnerLine = new THREE.Line(
    spawnerLineGeometry,
    new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.9 }),
  );
  spawnerLine.visible = false;
  scene.add(spawnerLine);
  const flagPoleGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.95, 6);
  const flagClothGeo = new THREE.BoxGeometry(0.38, 0.22, 0.04);
  const flagBaseGeo = new THREE.RingGeometry(0.22, 0.34, 18);
  function makeFlag(player: Player): THREE.Group {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(flagPoleGeo, new THREE.MeshLambertMaterial({ color: 0xd9c7a3 }));
    pole.position.y = 0.48;
    const cloth = new THREE.Mesh(flagClothGeo, new THREE.MeshLambertMaterial({ color: PLAYER_COLORS[player] }));
    cloth.position.set(0.2, 0.8, 0);
    const base = new THREE.Mesh(flagBaseGeo, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[player], transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
    base.rotation.x = -Math.PI / 2;
    base.position.y = 0.04;
    g.add(pole, cloth, base);
    return g;
  }
  const groundFlameOuterGeo = new THREE.ConeGeometry(0.22, 0.56, 6);
  const groundFlameInnerGeo = new THREE.ConeGeometry(0.14, 0.4, 5);
  const groundScorchGeo = new THREE.CircleGeometry(0.46, 12);
  function makeGroundFire() {
    const group = new THREE.Group();
    const scorch = new THREE.Mesh(
      groundScorchGeo,
      new THREE.MeshBasicMaterial({ color: 0x3b180c, transparent: true, opacity: 0.72, depthWrite: false }),
    );
    scorch.rotation.x = -Math.PI / 2;
    scorch.position.y = 0.025;
    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(0.34, 10),
      new THREE.MeshBasicMaterial({ color: 0xff5a1f, transparent: true, opacity: 0.45, depthWrite: false }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.032;
    const flames = new THREE.Group();
    const spots: [number, number, number, number][] = [
      [0, 0, 1, 0xff6d1f],
      [-0.2, 0.16, 0.78, 0xff9f1c],
      [0.2, -0.14, 0.82, 0xff5722],
      [0.05, 0.2, 0.65, 0xffd166],
    ];
    for (const [fx, fz, sc, col] of spots) {
      const outer = new THREE.Mesh(groundFlameOuterGeo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.88 }));
      outer.position.set(fx, 0.24 * sc, fz);
      outer.scale.setScalar(sc);
      const inner = new THREE.Mesh(groundFlameInnerGeo, new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.92 }));
      inner.position.set(fx, 0.18 * sc, fz);
      inner.scale.setScalar(sc);
      flames.add(outer, inner);
    }
    group.add(scorch, glow, flames);
    return { group, flames, scorch };
  }
  const overheadPos = new THREE.Vector3();
  const overheadLook = new THREE.Vector3(0, 0, 0);
  const cameraLook = new THREE.Vector3(0, 0, 0);
  const desiredPos = new THREE.Vector3();
  const desiredLook = new THREE.Vector3();

  const cursorGeometry = new THREE.PlaneGeometry(0.96, 0.96);
  const rangeGeometry = new THREE.RingGeometry(0.97, 1, 64);
  const targetGeometry = new THREE.RingGeometry(0.62, 0.74, 6);
  const markers = PLAYER_COLORS.map((color) => {
    const cursor = new THREE.Mesh(cursorGeometry, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.65, depthWrite: false }));
    const range = new THREE.Mesh(rangeGeometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.65, depthWrite: false }));
    const target = new THREE.Mesh(targetGeometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }));
    for (const marker of [cursor, range, target]) {
      marker.rotation.x = -Math.PI / 2;
      marker.visible = false;
      scene.add(marker);
    }
    return { cursor, range, target };
  });

  // Land: a faint player-coloured tint on every cell a player may build on, redrawn when buildings change.
  // The dark ring marks where you may not build, around enemy castles.
  const flat = new THREE.PlaneGeometry(0.98, 0.98);
  const tint = (color: number, opacity: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  const landTints = PLAYER_COLORS.map((c) => tint(c, 0.2));
  const noBuildTint = tint(0x10141c, 0.35);
  let land: THREE.Mesh[][] = [], noBuild: THREE.Mesh[] = [], landKey = '';
  let castles: THREE.Group[] = [];
  // What each cell's terrain was drawn as, and its objects, so a cell that changes (the sluice) can be redrawn.
  let drawnTerrain: number[] = [], cellObjects: THREE.Object3D[][] = [], terrainVersion = 0;
  let drawCell: (cell: number, terrain: number[]) => void = () => {};
  type SluiceView = { leaf: THREE.Group; leafX: number; wheels: ReturnType<typeof sluiceWheel>[]; wheelCells: { x: number; y: number }[] };
  let sluices: SluiceView[] = [];

  // World coordinates: the board is centred on the origin, x across and z down.
  const worldX = (cellX: number) => cellX - (size.width - 1) / 2;
  const worldZ = (cellY: number) => cellY - (size.height - 1) / 2;
  const place = (o: THREE.Object3D, cell: number) => o.position.set(worldX(cell % size.width), 0, worldZ(Math.floor(cell / size.width)));

  /** Pull the camera back until the board fits the window, whatever its size. */
  function frame() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    const prevFov = camera.fov;
    camera.fov = 32;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const tilt = new THREE.Vector3(0, 1, 0.72).normalize();
    const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((z) => [0, 1.4].map((y) => new THREE.Vector3((x * size.width) / 2, y, (z * size.height) / 2))));
    for (let distance = 10; distance < 400; distance += 0.5) {
      camera.position.copy(tilt).multiplyScalar(distance);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      if (corners.every((c) => { const p = c.clone().project(camera); return Math.abs(p.x) < 0.97 && Math.abs(p.y) < 0.76; })) break;
    }
    overheadPos.copy(camera.position);
    overheadLook.set(0, 0, 0);
    cameraLook.copy(overheadLook);
    if (fpBlend > 0) {
      camera.fov = prevFov;
      camera.updateProjectionMatrix();
    }
  }

  function reset(state: State, cfg: Config, nextTheme?: ModelTheme) {
    if (nextTheme) theme = nextTheme;
    scene.remove(board);
    board = new THREE.Group();
    scene.add(board);
    towers.clear();
    troops.clear();
    rallyFlags.clear();
    groundFires.clear();
    effects = [];
    selectedSpawnerUid = null;
    spawnerHoverCell = null;
    spawnerSelectRing.visible = false;
    spawnerRangeRing.visible = false;
    spawnerLine.visible = false;
    size = state;
    const tile = new THREE.BoxGeometry(0.98, 0.3, 0.98);
    const greens = [0x6fae5a, 0x679f54].map((c) => new THREE.MeshLambertMaterial({ color: c }));
    land = state.bases.map(() => []);
    noBuild = [];
    landKey = '';
    const overlay = (material: THREE.Material, cell: number, height: number) => {
      const mesh = new THREE.Mesh(flat, material);
      place(mesh, cell);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = height;
      mesh.visible = false;
      board.add(mesh);
      return mesh;
    };
    const kinds = Object.keys(cfg.content.terrain);
    drawnTerrain = [];
    cellObjects = [];
    // Water art (banks, reeds) shows only on wetland maps; a map with any water counts, including water a sluice opens later.
    const wetland = state.terrain.some((k) => kinds[k] === 'shallows' || kinds[k] === 'deep') || (cfg.map.machines ?? []).length > 0;
    drawCell = (cell, terrain) => {
      for (const o of cellObjects[cell] ?? []) board.remove(o);
      const x = cell % state.width, y = Math.floor(cell / state.width), objects: THREE.Object3D[] = [];
      const kind = kinds[terrain[cell]];
      const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      const edge = neighbours.some(([nx, ny]) =>
        nx < 0 || ny < 0 || nx >= state.width || ny >= state.height ||
        kinds[terrain[ny * state.width + nx]] !== kind);
      const model = terrainModel(kind, cell, wetland, edge);
      if (model) objects.push(model);
      else {
        const ground = new THREE.Mesh(tile, greens[(x + y) % 2]);
        ground.position.y = -0.15;
        ground.receiveShadow = true;
        objects.push(ground);
        if (kind === 'rock') objects.push(rockModel(cell));
      }
      for (const o of objects) { const y0 = o.position.y; place(o, cell); o.position.y = y0; board.add(o); }
      cellObjects[cell] = objects;
      drawnTerrain[cell] = terrain[cell];
    };
    state.terrain.forEach((_, cell) => {
      land.forEach((cells, p) => cells.push(overlay(landTints[p], cell, 0.004 * (p + 1))));
      noBuild.push(overlay(noBuildTint, cell, 0.004 * (land.length + 1)));
      drawCell(cell, state.terrain);
    });
    // Each sluice: a gate leaf across its cells, and a wheel at two opposite corners, one facing each side.
    sluices = (cfg.map.machines ?? []).map((m) => {
      const xs = m.at.map((c) => c.x), ys = m.at.map((c) => c.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const leaf = sluiceLeaf(maxY - minY + 1);
      const leafX = worldX((minX + maxX) / 2);
      leaf.position.set(leafX, 0, worldZ((minY + maxY) / 2));
      board.add(leaf);
      const wheelCells = [{ x: minX - 0.42, y: minY - 0.42 }, { x: maxX + 0.42, y: maxY + 0.42 }];
      const wheels = wheelCells.map((c) => { const w = sluiceWheel(); w.group.position.set(worldX(c.x), 0, worldZ(c.y)); board.add(w.group); return w; });
      return { leaf, leafX, wheels, wheelCells };
    });
    castles = state.bases.map((cell, player) => {
      const c = castleModel(player);
      place(c, cell);
      c.visible = hasBase(state, player);
      board.add(c);
      return c;
    });
    spirits = state.spirits.map((sp, player) => {
      const walk = spiritModel(sp.id, 'walk', player, theme);
      const orb = spiritOrbModel(sp.id, player);
      const reach = new THREE.Mesh(reachGeometry, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[player], transparent: true, opacity: 0.5, depthWrite: false }));
      reach.rotation.x = -Math.PI / 2;
      board.add(walk, orb.group, reach);
      return { walk, orb, reach };
    });
    stormTiles = state.terrain.map((_, cell) => overlay(stormTileMat, cell, 0.032));
    floodTiles = state.terrain.map((_, cell) => overlay(floodTileMat, cell, 0.03));
    fpBlend = 0;
    wasEmbodied = false;
    if (fpWeapon) {
      camera.remove(fpWeapon.group);
      fpWeapon = null;
      fpWeaponPlayer = -1;
    }
    avatars = cfg.embodiment
      ? state.spirits.map((_, player) => {
          const active = avatarModel(player, 'active');
          const suspended = avatarModel(player, 'suspended');
          const bar = new THREE.Mesh(avatarBarGeometry, new THREE.MeshBasicMaterial({ color: 0x8dff70 }));
          const attackRange = new THREE.Mesh(
            reachGeometry,
            new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[player], transparent: true, opacity: 0.42, depthWrite: false }),
          );
          attackRange.rotation.x = -Math.PI / 2;
          const powerRange = new THREE.Mesh(
            reachGeometry,
            new THREE.MeshBasicMaterial({ color: 0xffb703, transparent: true, opacity: 0.2, depthWrite: false }),
          );
          powerRange.rotation.x = -Math.PI / 2;
          active.visible = suspended.visible = bar.visible = attackRange.visible = powerRange.visible = false;
          board.add(active, suspended, bar, attackRange, powerRange);
          return { active, suspended, bar, attackRange, powerRange };
        })
      : [];
    avatarAnim = state.spirits.map(() => ({ swingAge: 1, swingAngle: 0, lungeX: 0, lungeZ: 0, castAge: 1 }));
    lastAvatarPos = state.spirits.map((sp) => ({ x: worldX((sp.avatar?.x ?? sp.x) / CELL), z: worldZ((sp.avatar?.y ?? sp.y) / CELL) }));
    cameraShake = 0;
    hitFlash.clear();
    strikeTargetRing.visible = false;
    igniteTargetRing.visible = false;
    frame();
  }

  function addEffect(mesh: THREE.Mesh, life: number, update: (p: number) => void) {
    board.add(mesh);
    effects.push({ mesh, age: 0, life, update });
  }
  const arrowGeometry = new THREE.BoxGeometry(0.06, 0.06, 0.3);
  const puffGeometry = new THREE.DodecahedronGeometry(0.2, 0);
  const scorchGeometry = new THREE.CircleGeometry(0.45, 10);
  const meleeSparkGeometry = new THREE.OctahedronGeometry(0.11, 0);
  const avatarSlashArcGeometry = new THREE.RingGeometry(0.24, 0.74, 16, 1, -0.95, 1.9);
  const avatarRingGeometry = new THREE.RingGeometry(0.32, 0.48, 24);

  function show(events: GameEvent[]) {
    for (const e of events) {
      if (e.type === 'shot') {
        const mesh = new THREE.Mesh(arrowGeometry, new THREE.MeshBasicMaterial({ color: 0xfff3b0 }));
        const from = new THREE.Vector3(); place(mesh, e.from); from.copy(mesh.position).setY(1);
        const to = new THREE.Vector3(worldX(e.x / CELL), e.tower !== undefined ? 0.72 : 0.3, worldZ(e.y / CELL));
        addEffect(mesh, 0.12, (p) => { mesh.position.lerpVectors(from, to, p); mesh.lookAt(to); });
      } else if (e.type === 'tower-destroyed') {
        const dust = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: 0x9aa1ad, transparent: true }));
        place(dust, e.cell);
        dust.position.y = 0.45;
        addEffect(dust, 0.48, (p) => {
          dust.position.y = 0.45 + p * 0.65;
          dust.scale.setScalar(1.2 + p * 1.8);
          (dust.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        });
        const flash = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[e.player], transparent: true }));
        place(flash, e.cell);
        flash.position.y = 0.35;
        addEffect(flash, 0.35, (p) => {
          flash.scale.setScalar(0.9 + p * 1.4);
          (flash.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p);
        });
      } else if (e.type === 'base-placed') {
        const ring = new THREE.Mesh(
          avatarRingGeometry,
          new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[e.player], transparent: true, side: THREE.DoubleSide, depthWrite: false }),
        );
        place(ring, e.cell);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.14;
        addEffect(ring, 0.65, (p) => {
          ring.scale.setScalar(0.8 + p * 3.4);
          (ring.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - p);
        });
        const dust = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true }));
        place(dust, e.cell);
        dust.position.y = 0.4;
        addEffect(dust, 0.5, (p) => {
          dust.position.y = 0.4 + p * 0.9;
          dust.scale.setScalar(1.3 + p * 2.1);
          (dust.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p);
        });
      } else if (e.type === 'repaired') {
        const ring = new THREE.Mesh(
          avatarRingGeometry,
          new THREE.MeshBasicMaterial({ color: 0x69f0ae, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
        );
        place(ring, e.cell);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.14;
        addEffect(ring, 0.38, (p) => {
          ring.scale.setScalar(0.8 + p * 1.4);
          (ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - p);
        });
        const cx = worldX(e.cell % size.width), cz = worldZ(Math.floor(e.cell / size.width));
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const spark = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: i % 2 ? 0x69f0ae : 0xffe066, transparent: true }));
          addEffect(spark, 0.42, (p) => {
            spark.position.set(cx + Math.cos(a) * (0.28 + p * 0.25), 0.35 + p * 0.95, cz + Math.sin(a) * (0.28 + p * 0.25));
            spark.scale.setScalar(1.1 - p * 0.6);
            (spark.material as THREE.MeshBasicMaterial).opacity = 1 - p;
          });
        }
      } else if (e.type === 'ground-fire-burn') {
        if (e.troop !== undefined) hitFlash.set(e.troop, 0.22);
        const ember = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: 0xff7b29, transparent: true }));
        ember.position.set(worldX(e.x / CELL), 0.44, worldZ(e.y / CELL));
        addEffect(ember, 0.24, (p) => {
          ember.position.y = 0.44 + p * 0.42;
          ember.scale.setScalar(1.3 - p * 0.7);
          (ember.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        });
      } else if (e.type === 'melee') {
        const spark = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true }));
        spark.position.set(worldX(e.x / CELL), 0.42, worldZ(e.y / CELL));
        addEffect(spark, 0.16, (p) => {
          spark.position.y = 0.42 + p * 0.25;
          spark.rotation.y = p * Math.PI * 2;
          spark.scale.setScalar(1.2 - p * 0.7);
          (spark.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        });
      } else if (e.type === 'death') {
        const mesh = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[e.player], transparent: true }));
        mesh.position.set(worldX(e.x / CELL), 0.3, worldZ(e.y / CELL));
        addEffect(mesh, 0.35, (p) => { mesh.scale.setScalar(1 + p * 1.5); (mesh.material as THREE.MeshBasicMaterial).opacity = 1 - p; });
      } else if (e.type === 'flood' && e.phase === 'flooded') {
        cameraShake = Math.max(cameraShake, 0.16);
        const stride = Math.max(1, Math.floor(e.cells.length / 10));
        for (let i = 0; i < e.cells.length; i += stride) {
          const cell = e.cells[i];
          const wave = new THREE.Mesh(
            avatarRingGeometry,
            new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
          );
          place(wave, cell);
          wave.rotation.x = -Math.PI / 2;
          wave.position.y = 0.12;
          addEffect(wave, 0.65, (p) => {
            wave.scale.setScalar(0.6 + p * 1.9);
            (wave.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p);
          });
        }
      } else if (e.type === 'firestorm-impact') {
        // Dramatic falling sky-ember streaks slamming into the struck tiles after the red warning phase!
        cameraShake = Math.max(cameraShake, 0.28);
        for (const cell of e.strikeCells) {
          const tx = worldX(cell % size.width), tz = worldZ(Math.floor(cell / size.width));
          const meteor = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: 0xff6d1f, transparent: true }));
          const start = new THREE.Vector3(tx - 2.6, 8.8, tz - 2.0);
          const end = new THREE.Vector3(tx, 0.65, tz);
          addEffect(meteor, 0.36, (p) => {
            meteor.position.lerpVectors(start, end, p);
            meteor.scale.setScalar(1.4 - p * 0.45);
            (meteor.material as THREE.MeshBasicMaterial).opacity = 1 - p * 0.2;
          });
          const burst = new THREE.Mesh(
            avatarRingGeometry,
            new THREE.MeshBasicMaterial({ color: 0xff5722, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
          );
          place(burst, cell);
          burst.rotation.x = -Math.PI / 2;
          burst.position.y = 0.14;
          addEffect(burst, 0.65, (p) => {
            burst.scale.setScalar(0.7 + p * 2.4);
            (burst.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - p);
          });
        }
      } else if (e.type === 'fire' && e.kind === 'extinguished') {
        // Cool steam/mist burst when a walking spirit extinguishes a fire.
        for (let i = 0; i < 4; i++) {
          const mist = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: i % 2 ? 0x90e0ef : 0xe0fbff, transparent: true }));
          place(mist, e.cell);
          const angle = (i / 4) * Math.PI * 2;
          const bx = mist.position.x, bz = mist.position.z;
          mist.position.y = 0.45;
          addEffect(mist, 0.55, (p) => {
            mist.position.set(bx + Math.cos(angle) * p * 0.45, 0.45 + p * 0.95, bz + Math.sin(angle) * p * 0.45);
            mist.scale.setScalar(0.8 + p * 1.1);
            (mist.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p);
          });
        }
      } else if (e.type === 'fire' && e.kind === 'destroyed') {
        const scorch = new THREE.Mesh(scorchGeometry, new THREE.MeshBasicMaterial({ color: 0x2b2623, transparent: true, opacity: 0.75, depthWrite: false }));
        place(scorch, e.cell);
        scorch.rotation.x = -Math.PI / 2;
        scorch.position.y = 0.05;
        addEffect(scorch, 0.75, (p) => {
          scorch.scale.setScalar(1 + p * 0.4);
          (scorch.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - p);
        });
        const embers = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: 0xff6b2b, transparent: true }));
        place(embers, e.cell);
        embers.position.y = 0.45;
        addEffect(embers, 0.5, (p) => {
          embers.position.y = 0.45 + p * 0.85;
          embers.scale.setScalar(1.1 + p * 1.4);
          (embers.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        });
      } else if (e.type === 'avatar-attack') {
        const tx = worldX(e.x / CELL), tz = worldZ(e.y / CELL);
        const from = lastAvatarPos[e.player] ?? { x: tx, z: tz };
        const dx = tx - from.x, dz = tz - from.z;
        const dist = Math.hypot(dx, dz) || 1;
        const angle = Math.atan2(-dx, -dz);
        const anim = avatarAnim[e.player];
        if (anim) {
          anim.swingAge = 0;
          anim.swingAngle = angle;
          anim.lungeX = (dx / dist) * 0.28;
          anim.lungeZ = (dz / dist) * 0.28;
        }
        hitFlash.set(e.target, 0.18);
        // Sweeping blade arc centered near the avatar aimed toward the struck enemy.
        const slash = new THREE.Mesh(
          avatarSlashArcGeometry,
          new THREE.MeshBasicMaterial({ color: 0xfff3b0, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
        );
        slash.position.set(from.x + (dx / dist) * 0.25, 0.58, from.z + (dz / dist) * 0.25);
        slash.rotation.order = 'YXZ';
        slash.rotation.x = -Math.PI / 2;
        const baseZ = Math.atan2(dx, dz) - Math.PI / 2;
        addEffect(slash, 0.22, (p) => {
          slash.scale.setScalar(0.85 + p * 0.85);
          slash.rotation.z = baseZ - 0.8 + p * 1.6;
          (slash.material as THREE.MeshBasicMaterial).opacity = 1 - p * p;
        });
        // Bright impact ring + flying sparks at the enemy troop's position so hits read unmistakably.
        const impact = new THREE.Mesh(
          avatarRingGeometry,
          new THREE.MeshBasicMaterial({ color: 0xff595e, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
        );
        impact.position.set(tx, 0.48, tz);
        impact.rotation.x = -Math.PI / 2;
        addEffect(impact, 0.24, (p) => {
          impact.scale.setScalar(0.6 + p * 1.4);
          (impact.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - p);
        });
        for (let i = 0; i < 3; i++) {
          const spark = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: i === 0 ? 0xffffff : 0xffe066, transparent: true }));
          const spread = (i - 1) * 0.65;
          const sx = (dx / dist) * Math.cos(spread) - (dz / dist) * Math.sin(spread);
          const sz = (dx / dist) * Math.sin(spread) + (dz / dist) * Math.cos(spread);
          spark.position.set(tx, 0.5, tz);
          addEffect(spark, 0.22, (p) => {
            spark.position.set(tx + sx * p * 0.65, 0.5 + p * 0.45 - p * p * 0.35, tz + sz * p * 0.65);
            spark.scale.setScalar(1.3 - p * 0.9);
            (spark.material as THREE.MeshBasicMaterial).opacity = 1 - p;
          });
        }
      } else if (e.type === 'avatar-ability') {
        const tx = worldX(e.cell % size.width), tz = worldZ(Math.floor(e.cell / size.width));
        const from = lastAvatarPos[e.player];
        const anim = avatarAnim[e.player];
        if (anim && from) {
          anim.castAge = 0;
          anim.swingAngle = Math.atan2(-(tx - from.x), -(tz - from.z));
        }
        if (from) {
          const bolt = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: 0xff6b2b, transparent: true }));
          const start = new THREE.Vector3(from.x, 0.65, from.z);
          const end = new THREE.Vector3(tx, 0.6, tz);
          addEffect(bolt, 0.18, (p) => {
            bolt.position.lerpVectors(start, end, p);
            bolt.scale.setScalar(1.5 - p * 0.5);
            (bolt.material as THREE.MeshBasicMaterial).opacity = 1 - p * 0.4;
          });
        }
        const burst = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: 0xff6b2b, transparent: true }));
        place(burst, e.cell);
        burst.position.y = 0.55;
        addEffect(burst, 0.45, (p) => {
          burst.position.y = 0.55 + p * 0.9;
          burst.scale.setScalar(1.0 + p * 1.6);
          (burst.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        });
        const ring = new THREE.Mesh(avatarRingGeometry, new THREE.MeshBasicMaterial({ color: 0xffb703, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
        place(ring, e.cell);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.1;
        addEffect(ring, 0.4, (p) => {
          ring.scale.setScalar(0.9 + p * 1.3);
          (ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p);
        });
      } else if (e.type === 'avatar-power') {
        const cx = worldX(e.x / CELL), cz = worldZ(e.y / CELL);
        const radiusCells = e.radius / 1000;
        const anim = avatarAnim[e.player];
        if (anim) anim.castAge = 0;
        const isFire = e.kind === 'wildfire';
        if (!isFire) cameraShake = Math.max(cameraShake, 0.32);
        else cameraShake = Math.max(cameraShake, 0.18);
        const wave = new THREE.Mesh(
          reachGeometry,
          new THREE.MeshBasicMaterial({ color: isFire ? 0xff6b2b : 0xb388ff, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
        );
        wave.position.set(cx, 0.14, cz);
        wave.rotation.x = -Math.PI / 2;
        addEffect(wave, 0.55, (p) => {
          wave.scale.setScalar(0.35 + p * radiusCells);
          (wave.material as THREE.MeshBasicMaterial).opacity = 0.92 * (1 - p);
        });
        const inner = new THREE.Mesh(
          avatarRingGeometry,
          new THREE.MeshBasicMaterial({ color: isFire ? 0xffe066 : 0xd4b483, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
        );
        inner.position.set(cx, 0.18, cz);
        inner.rotation.x = -Math.PI / 2;
        addEffect(inner, 0.42, (p) => {
          inner.scale.setScalar(0.4 + p * radiusCells * 1.45);
          (inner.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - p);
        });
        const count = 10;
        for (let i = 0; i < count; i++) {
          const theta = (i / count) * Math.PI * 2;
          const dist = radiusCells * (0.45 + (i % 2) * 0.38);
          const px = cx + Math.cos(theta) * dist;
          const pz = cz + Math.sin(theta) * dist;
          const chunk = new THREE.Mesh(
            puffGeometry,
            new THREE.MeshBasicMaterial({ color: isFire ? (i % 2 ? 0xff6b2b : 0xffb703) : (i % 2 ? 0x8d7b68 : 0xb388ff), transparent: true }),
          );
          chunk.position.set(px, 0.25, pz);
          addEffect(chunk, isFire ? 0.55 : 0.48, (p) => {
            chunk.position.y = isFire ? 0.25 + p * 1.45 : 0.25 + Math.sin(p * Math.PI) * 1.1;
            chunk.rotation.y = p * Math.PI * 2;
            chunk.scale.setScalar(isFire ? 0.9 + p * 0.9 : 1.1 - p * 0.45);
            (chunk.material as THREE.MeshBasicMaterial).opacity = 1 - p * p;
          });
        }
      } else if (e.type === 'avatar-death') {
        const puff = new THREE.Mesh(puffGeometry, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[e.player], transparent: true }));
        puff.position.set(worldX(e.x / CELL), 0.45, worldZ(e.y / CELL));
        addEffect(puff, 0.55, (p) => {
          puff.position.y = 0.45 + p * 0.7;
          puff.scale.setScalar(1.2 + p * 2.0);
          (puff.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        });
      } else if (e.type === 'avatar-respawn') {
        const ring = new THREE.Mesh(avatarRingGeometry, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[e.player], transparent: true, side: THREE.DoubleSide, depthWrite: false }));
        ring.position.set(worldX(e.x / CELL), 0.12, worldZ(e.y / CELL));
        ring.rotation.x = -Math.PI / 2;
        addEffect(ring, 0.65, (p) => {
          ring.position.y = 0.12 + p * 1.35;
          ring.scale.setScalar(0.85 + p * 0.9);
          (ring.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - p);
        });
      }
    }
  }

  /** Fallen players have no land. `me` sees the no-build rings round their own enemies' castles. */
  function drawLand(state: State, cfg: Config, me: Player | null) {
    const key = me + '|' + terrainVersion + '|' + state.towers.filter((t) => t.demolish === 0).map((t) => t.uid).join() + '|' + state.baseHealth.map((h) => h > 0).join() + '|' + (state.basePlaced?.join() ?? '') + '|' + state.bases.join();
    if (key === landKey) return;
    landKey = key;
    const kinds = Object.keys(cfg.content.terrain);
    const scouting = me !== null && !hasBase(state, me) && !!cfg.basePlacement;
    const minDist = cfg.basePlacement?.minEnemyDistance ?? 0;
    state.terrain.forEach((k, cell) => {
      const hasCastleHere = state.bases.some((b, q) => b === cell && hasBase(state, q));
      const open = cfg.content.terrain[kinds[k]].build && !hasCastleHere;
      for (const p of players(state)) land[p][cell].visible = open && alive(state, p) && inTerritory(state, cfg.rules, p, cell, cfg.content.towers);
      let blockedZone = false;
      if (open && me !== null) {
        if (scouting) {
          const cx = cell % state.width, cy = Math.floor(cell / state.width);
          blockedZone = players(state).some((q) => {
            if (!alive(state, q) || !hasBase(state, q) || !enemies(state, me, q)) return false;
            const bx = state.bases[q] % state.width, by = Math.floor(state.bases[q] / state.width);
            return Math.max(Math.abs(cx - bx), Math.abs(cy - by)) < minDist;
          });
        } else if (cfg.rules.castleNoBuildRadius > 0) {
          blockedZone = nearEnemyCastle(state, cfg.rules, me, cell);
        }
      }
      noBuild[cell].visible = blockedZone;
    });
  }

  /** Sculpted character models walk on the ground; the glowing Spark Orb glides above buildings in cursor/fly mode. */
  function drawSpirits(state: State, cfg: Config, locals: LocalSpirit[]) {
    const now = performance.now();
    state.spirits.forEach((sp, p) => {
      const v = spirits[p];
      if (!v) return;
      const standing = alive(state, p);
      const mine = locals.find((l) => l.player === p);
      v.walk.visible = standing && sp.mode !== 'embodied';
      const base = state.bases[p];
      const onCastle = hasBase(state, p) && Math.abs(sp.x - (base % state.width) * CELL) < CELL / 2 && Math.abs(sp.y - Math.floor(base / state.width) * CELL) < CELL / 2;
      v.walk.position.set(worldX(sp.x / CELL), onCastle ? 0.7 : 0, worldZ(sp.y / CELL));
      v.walk.scale.setScalar(sp.mode === 'walk' ? 1 : 0.65);

      const showOrb = standing && sp.mode === 'cursor' && (!mine || !!mine.wisp);
      v.orb.group.visible = showOrb;
      if (showOrb) {
        const hoverY = 1.62 + Math.sin(now / 320 + p * 1.7) * 0.12;
        const cell = mine?.wisp ?? { x: sp.wispCell % state.width, y: Math.floor(sp.wispCell / state.width) };
        v.orb.group.position.set(worldX(cell.x), hoverY, worldZ(cell.y));
        v.orb.orbit.rotation.y = now / 520 + p;
        v.orb.orbit.rotation.z = Math.sin(now / 700 + p) * 0.28;
        v.orb.halo.scale.setScalar(1 + Math.sin(now / 260 + p) * 0.12);
      }
      v.reach.visible = standing && !!mine && sp.mode === 'walk';
      v.reach.position.set(worldX(sp.x / CELL), 0.05, worldZ(sp.y / CELL));
      v.reach.scale.setScalar(cfg.content.spirits[sp.id].reach / 1000);
    });
  }

  /** Redraw any cell whose terrain has changed. Compared with the state, not the events, so a catch-up can't miss one. */
  function drawTerrain(state: State) {
    // A changed cell also redraws its neighbours, whose banks depend on what lies next to them.
    const redraw = new Set<number>();
    state.terrain.forEach((k, cell) => {
      if (drawnTerrain[cell] === k) return;
      const x = cell % state.width;
      redraw.add(cell);
      if (x > 0) redraw.add(cell - 1);
      if (x < state.width - 1) redraw.add(cell + 1);
      if (cell >= state.width) redraw.add(cell - state.width);
      if (cell + state.width < state.terrain.length) redraw.add(cell + state.width);
    });
    for (const cell of redraw) drawCell(cell, state.terrain);
    if (redraw.size) terrainVersion++;
  }

  /** The sluice shows its state in the world: the leaf's height is how far the wheel has turned. */
  function drawSluices(state: State, cfg: Config) {
    const now = performance.now();
    sluices.forEach((v, i) => {
      const m = state.machines[i], def = cfg.content.machines[cfg.map.machines![i].kind];
      if (!m || !def) return;
      const f = m.turn / (def.crankTicks * def.slipTicks);
      // Closed, the leaf sinks just below the causeway planks; open, it stands clear of the water.
      v.leaf.position.y = -1.36 + f * 1.4;
      const ways = state.spirits.flatMap((sp, p) => (sp.hold?.machine === i && alive(state, p) ? [sp.hold.way] : []));
      const contested = m.settle === 0 && ways.includes(1) && ways.includes(-1);
      v.leaf.position.x = v.leafX + (contested ? Math.sin(now / 35) * 0.025 : 0);
      for (const w of v.wheels) w.spin.rotation.x = f * Math.PI * 4 + (contested ? Math.sin(now / 35) * 0.08 : 0);
      // A holder's light shows on the wheel nearer its body.
      v.wheels.forEach((w, k) => w.hands.forEach((light, p) => {
        const sp = state.spirits[p];
        if (!sp || sp.hold?.machine !== i) { light.visible = false; return; }
        const d = (c: { x: number; y: number }) => (c.x - sp.x / CELL) ** 2 + (c.y - sp.y / CELL) ** 2;
        light.visible = d(v.wheelCells[k]) <= d(v.wheelCells[1 - k]);
      }));
    });
  }

  /** Presentation-only embodied avatars: active champion, suspended resting body, HP bar, attack anims and target reticles. */
  function drawAvatars(state: State, cfg: Config, seconds: number, me: Player | null) {
    strikeTargetRing.visible = false;
    igniteTargetRing.visible = false;
    if (!cfg.embodiment) return;
    const now = performance.now();
    state.spirits.forEach((sp, p) => {
      const v = avatars[p];
      const av = sp.avatar;
      if (!v || !av) return;
      const standing = alive(state, p) && av.status !== 'dead';
      const ax = worldX(av.x / CELL), az = worldZ(av.y / CELL);
      lastAvatarPos[p] = { x: ax, z: az };
      const base = state.bases[p];
      const onCastle = Math.abs(av.x - (base % state.width) * CELL) < CELL / 2 && Math.abs(av.y - Math.floor(base / state.width) * CELL) < CELL / 2;
      const baseY = onCastle ? 0.72 : 0;

      const anim = avatarAnim[p];
      if (anim) {
        anim.swingAge = Math.min(1, anim.swingAge + seconds / 0.24);
        anim.castAge = Math.min(1, anim.castAge + seconds / 0.28);
      }

      const isActive = standing && av.status === 'active';
      const isSuspended = standing && av.status === 'suspended' && !av.undeployed;
      const isLocalActive = isActive && me !== null && p === me;
      // Hide our own 3D avatar mesh once the first-person camera dives into our champion's eyes.
      v.active.visible = isActive && !(isLocalActive && fpBlend > 0.65);
      v.suspended.visible = isSuspended;
      if (isActive && isAvatarHealingAtBase(state, cfg, p) && Math.floor(now / 140) !== Math.floor((now - seconds * 1000) / 140)) {
        const spark = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: 0x69f0ae, transparent: true }));
        const angle = (now * 0.013 + p * 2.1) % (Math.PI * 2);
        addEffect(spark, 0.55, (t) => {
          spark.position.set(ax + Math.cos(angle) * 0.32, baseY + 0.25 + t * 1.05, az + Math.sin(angle) * 0.32);
          spark.scale.setScalar(1 - t * 0.5);
          (spark.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - t);
        });
      }
      if (isActive) {
        const moving = sp.mode === 'embodied' && (sp.dx !== 0 || sp.dy !== 0);
        const bob = moving ? Math.abs(Math.sin(now / 95 + p)) * 0.07 : 0;
        const swing = anim && anim.swingAge < 1 ? Math.sin(anim.swingAge * Math.PI) : 0;
        const cast = anim && anim.castAge < 1 ? Math.sin(anim.castAge * Math.PI) : 0;
        v.active.position.set(
          ax + (anim ? anim.lungeX * swing : 0),
          baseY + bob + swing * 0.1 + cast * 0.12,
          az + (anim ? anim.lungeZ * swing : 0),
        );
        if (anim && anim.swingAge < 1) {
          // Sweep from wind-up to follow-through while facing the struck enemy.
          v.active.rotation.y = anim.swingAngle + (anim.swingAge - 0.5) * 1.4;
          v.active.rotation.x = -swing * 0.24;
        } else if (anim && anim.castAge < 1) {
          v.active.rotation.y = anim.swingAngle;
          v.active.rotation.x = -cast * 0.16;
        } else {
          v.active.rotation.x = 0;
          if (moving) v.active.rotation.y = Math.atan2(-sp.dx, -sp.dy);
        }
      } else if (isSuspended) {
        v.suspended.position.set(ax, baseY, az);
      }
      const showBar = standing && av.hp < cfg.embodiment!.maxHealth;
      v.bar.visible = showBar && !(isLocalActive && fpBlend > 0.65);
      if (showBar) {
        v.bar.position.set(ax, baseY + (isActive ? 1.55 : 0.72), az);
        v.bar.scale.x = Math.max(0.01, Math.min(1, av.hp / cfg.embodiment!.maxHealth));
      }
      v.attackRange.visible = isLocalActive;
      const power = isLocalActive ? avatarPowerFor(state, cfg, p) : null;
      v.powerRange.visible = isLocalActive && !!power && (av.powerCooldown ?? 0) === 0;
      if (v.powerRange.visible && power) {
        v.powerRange.position.set(ax, 0.045, az);
        v.powerRange.scale.setScalar(power.radius / 1000);
        const pMat = v.powerRange.material as THREE.MeshBasicMaterial;
        pMat.color.setHex(power.kind === 'wildfire' ? 0xff7b29 : 0xb388ff);
        pMat.opacity = 0.16 + Math.sin(now / 260) * 0.06;
      }
      if (isLocalActive) {
        const strikeTroop = avatarAttackTarget(state, cfg, p);
        const strikeTower = strikeTroop ? null : avatarAttackTowerTarget(state, cfg, p);
        const hasStrikeTarget = !!(strikeTroop || strikeTower);
        const igniteTarget = avatarIgniteTarget(state, cfg, p);
        const ringMat = v.attackRange.material as THREE.MeshBasicMaterial;
        ringMat.color.setHex(hasStrikeTarget && av.attackCooldown === 0 ? 0xff595e : PLAYER_COLORS[p]);
        ringMat.opacity = av.attackCooldown > 0 ? 0.22 : hasStrikeTarget ? 0.72 : 0.42;
        v.attackRange.position.set(ax, 0.06, az);
        v.attackRange.scale.setScalar(cfg.embodiment!.attackRange / 1000);
        if (strikeTroop) {
          const tp = troopPosition(state, strikeTroop);
          const pulse = 1 + Math.sin(now / 90) * 0.12;
          strikeTargetRing.visible = true;
          strikeTargetRing.position.set(worldX(tp.x / CELL), 0.08, worldZ(tp.y / CELL));
          strikeTargetRing.scale.setScalar(pulse);
          (strikeTargetRing.material as THREE.MeshBasicMaterial).opacity = av.attackCooldown > 0 ? 0.35 : 0.92;
        } else if (strikeTower) {
          const pulse = 1 + Math.sin(now / 90) * 0.12;
          strikeTargetRing.visible = true;
          place(strikeTargetRing, strikeTower.cell);
          strikeTargetRing.position.y = 0.08;
          strikeTargetRing.scale.setScalar(pulse * 1.2);
          (strikeTargetRing.material as THREE.MeshBasicMaterial).opacity = av.attackCooldown > 0 ? 0.35 : 0.92;
        }
        if (igniteTarget) {
          const pulse = 1 + Math.sin(now / 110) * 0.1;
          igniteTargetRing.visible = true;
          place(igniteTargetRing, igniteTarget.cell);
          igniteTargetRing.position.y = 0.09;
          igniteTargetRing.scale.setScalar(pulse);
          (igniteTargetRing.material as THREE.MeshBasicMaterial).opacity = av.abilityCooldown > 0 ? 0.35 : 0.92;
        }
      }
    });
  }

  /** Close third-person follow by default; optional experimental first-person swoop dive when `firstPersonMode` is enabled. */
  function updateCamera(state: State, cfg: Config, seconds: number, me: Player | null) {
    if (!cfg.embodiment) return;
    const sp = me !== null && me >= 0 ? state.spirits[me] : undefined;
    const embodied = !!sp && alive(state, me!) && sp.mode === 'embodied' && sp.avatar?.status === 'active';
    const now = performance.now();

    if (!firstPersonMode) {
      fpBlend = 0;
      wasEmbodied = embodied;
      if (fpWeapon) fpWeapon.group.visible = false;
      if (Math.abs(camera.fov - 32) > 0.05) {
        camera.fov = 32;
        camera.updateProjectionMatrix();
      }
      if (embodied && sp?.avatar) {
        const ax = worldX(sp.avatar.x / CELL), az = worldZ(sp.avatar.y / CELL);
        desiredPos.set(ax, 4.6, az + 6.0);
        desiredLook.set(ax, 0.55, az);
      } else {
        desiredPos.copy(overheadPos);
        desiredLook.copy(overheadLook);
      }
      const alpha = seconds > 0 ? 1 - Math.exp(-8 * seconds) : 0;
      if (alpha > 0) {
        camera.position.lerp(desiredPos, alpha);
        cameraLook.lerp(desiredLook, alpha);
        if (cameraShake > 0) {
          cameraShake = Math.max(0, cameraShake - seconds);
          const amp = cameraShake * 0.45;
          camera.position.x += Math.sin(now * 0.08) * amp;
          camera.position.y += Math.cos(now * 0.11) * amp * 0.6;
        }
        camera.lookAt(cameraLook);
      }
      return;
    }

    // Experimental first-person swoop dive: auto-orient toward the nearest enemy castle on entry.
    if (embodied && !wasEmbodied && me !== null && me >= 0 && sp?.avatar) {
      const ax = worldX(sp.avatar.x / CELL), az = worldZ(sp.avatar.y / CELL);
      let tx = 0, tz = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const q of players(state)) {
        if (!alive(state, q) || !hasBase(state, q) || !enemies(state, me, q)) continue;
        const bx = worldX(state.bases[q] % state.width), bz = worldZ(Math.floor(state.bases[q] / state.width));
        const d = (bx - ax) ** 2 + (bz - az) ** 2;
        if (d < bestDist) { bestDist = d; tx = bx; tz = bz; }
      }
      if (bestDist < Number.POSITIVE_INFINITY || (ax !== 0 || az !== 0)) {
        fpYaw = Math.atan2(tx - ax, -(tz - az));
      }
      fpPitch = -0.09;
    }
    wasEmbodied = embodied;

    // Advance dramatic swoop blend (0 = overhead, 1 = full first-person).
    if (seconds > 0) {
      if (embodied) fpBlend = Math.min(1, fpBlend + seconds / 0.62);
      else fpBlend = Math.max(0, fpBlend - seconds / 0.48);
    }

    const t = fpBlend * fpBlend * (3 - 2 * fpBlend);
    const targetFov = 32 + 32 * t;
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }

    if (fpBlend > 0.001 && sp?.avatar) {
      const ax = worldX(sp.avatar.x / CELL), az = worldZ(sp.avatar.y / CELL);
      const base = state.bases[me!];
      const onCastle = hasBase(state, me!) && Math.abs(sp.avatar.x - (base % state.width) * CELL) < CELL / 2 && Math.abs(sp.avatar.y - Math.floor(base / state.width) * CELL) < CELL / 2;
      const moving = embodied && (sp.dx !== 0 || sp.dy !== 0);
      const walkBob = moving ? Math.sin(now / 75) * 0.045 * t : 0;
      const eyeY = (onCastle ? 0.72 : 0) + 0.94 + walkBob;

      const fx = Math.sin(fpYaw) * Math.cos(fpPitch);
      const fy = Math.sin(fpPitch);
      const fz = -Math.cos(fpYaw) * Math.cos(fpPitch);
      const fpPos = new THREE.Vector3(ax, eyeY, az);
      const fpLook = new THREE.Vector3(ax + fx * 6, eyeY + fy * 6, az + fz * 6);

      // Dramatic curved swoop: dips smoothly through a diving arc during transition!
      const arc = Math.sin(t * Math.PI);
      desiredPos.lerpVectors(overheadPos, fpPos, t);
      desiredPos.x -= fx * arc * 2.2;
      desiredPos.z -= fz * arc * 2.2;
      desiredPos.y += arc * 0.85;
      desiredLook.lerpVectors(overheadLook, fpLook, t);

      camera.position.copy(desiredPos);
      cameraLook.copy(desiredLook);
    } else {
      camera.position.copy(overheadPos);
      cameraLook.copy(overheadLook);
    }

    if (cameraShake > 0 && seconds > 0) {
      cameraShake = Math.max(0, cameraShake - seconds);
      const amp = cameraShake * (0.28 + 0.2 * (1 - t));
      camera.position.x += Math.sin(now * 0.08) * amp;
      camera.position.y += Math.cos(now * 0.11) * amp * 0.6;
    }
    camera.lookAt(cameraLook);

    // First-person weapon viewmodel attached to the camera.
    if (me !== null && me >= 0 && fpWeaponPlayer !== me) {
      if (fpWeapon) camera.remove(fpWeapon.group);
      fpWeapon = fpWeaponModel(me);
      fpWeaponPlayer = me;
      camera.add(fpWeapon.group);
    }
    if (fpWeapon) {
      const showWeapon = embodied && fpBlend > 0.62 && me !== null && me >= 0;
      fpWeapon.group.visible = showWeapon;
      if (showWeapon && me !== null && me >= 0) {
        const anim = avatarAnim[me];
        const moving = sp?.dx !== 0 || sp?.dy !== 0;
        const bobX = moving ? Math.cos(now / 110) * 0.025 : Math.sin(now / 700) * 0.008;
        const bobY = moving ? Math.abs(Math.sin(now / 110)) * 0.03 : Math.cos(now / 600) * 0.008;
        const swing = anim && anim.swingAge < 1 ? Math.sin(anim.swingAge * Math.PI) : 0;
        const cast = anim && anim.castAge < 1 ? Math.sin(anim.castAge * Math.PI) : 0;
        fpWeapon.group.position.set(
          0.34 + bobX - swing * 0.42,
          -0.28 + bobY + swing * 0.08 + cast * 0.14,
          -0.58 - swing * 0.24 - cast * 0.18,
        );
        fpWeapon.group.rotation.set(
          -0.22 - swing * 1.15 - cast * 0.55,
          -0.18 + swing * 0.9,
          0.25 + swing * 1.1,
        );
      }
    }
  }

  function drawSpawnerFlags(state: State, me: Player | null) {
    const now = performance.now();
    const activeFlags = new Set<number>();
    for (const t of state.towers) {
      if (t.demolish > 0 || !alive(state, t.player) || t.rallyCell === undefined) continue;
      if (me !== null && t.player !== me) continue;
      activeFlags.add(t.uid);
      let flag = rallyFlags.get(t.uid);
      if (!flag) {
        flag = makeFlag(t.player);
        rallyFlags.set(t.uid, flag);
        board.add(flag);
      }
      place(flag, t.rallyCell);
      flag.children[1].rotation.y = Math.sin(now / 180 + t.uid) * 0.22;
    }
    for (const [uid, flag] of rallyFlags) {
      if (!activeFlags.has(uid)) {
        board.remove(flag);
        rallyFlags.delete(uid);
      }
    }

    const sel = selectedSpawnerUid !== null
      ? state.towers.find((t) => t.uid === selectedSpawnerUid && t.demolish === 0 && (me === null || t.player === me))
      : undefined;
    if (!sel) {
      spawnerSelectRing.visible = false;
      spawnerRangeRing.visible = false;
      spawnerLine.visible = false;
      return;
    }
    spawnerSelectRing.visible = true;
    place(spawnerSelectRing, sel.cell);
    spawnerSelectRing.position.y = 0.09;
    spawnerSelectRing.scale.setScalar(1 + Math.sin(now / 120) * 0.08);
    spawnerRangeRing.visible = true;
    place(spawnerRangeRing, sel.cell);
    spawnerRangeRing.position.y = 0.055;
    spawnerRangeRing.scale.setScalar(SPAWNER_RALLY_RANGE / 1000);

    let destCell: number | null = null;
    if (spawnerHoverCell) destCell = spawnerHoverCell.y * state.width + spawnerHoverCell.x;
    else if (sel.rallyCell !== undefined) destCell = sel.rallyCell;
    else if (sel.rallyTarget !== undefined && alive(state, sel.rallyTarget)) destCell = state.bases[sel.rallyTarget];
    if (destCell !== null && destCell !== sel.cell) {
      const dx = (destCell % state.width) - (sel.cell % state.width);
      const dy = Math.floor(destCell / state.width) - Math.floor(sel.cell / state.width);
      const castleOwner = state.bases.indexOf(destCell);
      const isEnemyCastle = castleOwner >= 0 && alive(state, castleOwner) && hasBase(state, castleOwner) && enemies(state, sel.player, castleOwner);
      const inFlagRange = (dx * 1000) ** 2 + (dy * 1000) ** 2 <= SPAWNER_RALLY_RANGE * SPAWNER_RALLY_RANGE;
      (spawnerLine.material as THREE.LineBasicMaterial).color.setHex(isEnemyCastle || inFlagRange ? 0xffd166 : 0xff595e);
      const pos = spawnerLineGeometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, worldX(sel.cell % state.width), 0.5, worldZ(Math.floor(sel.cell / state.width)));
      pos.setXYZ(1, worldX(destCell % state.width), 0.35, worldZ(Math.floor(destCell / state.width)));
      pos.needsUpdate = true;
      spawnerLine.visible = true;
    } else {
      spawnerLine.visible = false;
    }
  }

  function draw(state: State, cfg: Config, seconds: number, me: Player | null, locals: LocalSpirit[] = []) {
    drawTerrain(state);
    drawSluices(state, cfg);
    castles.forEach((c, p) => {
      const placed = hasBase(state, p);
      c.visible = placed;
      if (placed) place(c, state.bases[p]);
    });
    drawLand(state, cfg, me);
    // Red flashing danger tiles across the board while an incoming firestorm is warning.
    const stormWarnSet = state.fireStorm ? new Set(state.fireStorm.warningCells) : null;
    if (stormWarnSet) {
      stormTileMat.opacity = 0.24 + Math.sin(performance.now() / 75) * 0.2;
    }
    stormTiles.forEach((tileMesh, cell) => {
      tileMesh.visible = !!stormWarnSet && stormWarnSet.has(cell);
    });
    // Pulsing aqua tiles along shallow riverbanks while a flood surge is warning.
    const floodWarnSet = state.flood?.phase === 'warn' ? new Set(state.flood.cells) : null;
    if (floodWarnSet) {
      floodTileMat.opacity = 0.24 + Math.sin(performance.now() / 110) * 0.2;
    }
    floodTiles.forEach((tileMesh, cell) => {
      tileMesh.visible = !!floodWarnSet && floodWarnSet.has(cell);
    });
    // Crackling ground fire patches that scorch troops & avatars walking across them.
    const liveGroundFires = new Set<number>();
    const gfNow = performance.now();
    for (const gf of state.groundFires ?? []) {
      liveGroundFires.add(gf.cell);
      let gv = groundFires.get(gf.cell);
      if (!gv) {
        gv = makeGroundFire();
        place(gv.group, gf.cell);
        board.add(gv.group);
        groundFires.set(gf.cell, gv);
      }
      const douseFrac = gf.douse ? Math.min(1, gf.douse / (DOUSE_GROUND_FIRE_TICKS * DOUSE_SPIRIT_RATE)) : 0;
      const fadeFrac = gf.timer < 90 ? gf.timer / 90 : 1;
      const scale = Math.max(0.25, (1 - douseFrac * 0.7) * fadeFrac);
      const flickY = (0.85 + Math.sin(gfNow / 58 + gf.cell * 1.9) * 0.28) * scale;
      const flickXZ = (0.92 + Math.cos(gfNow / 74 + gf.cell) * 0.12) * Math.max(0.45, scale);
      gv.flames.scale.set(flickXZ, flickY, flickXZ);
      gv.flames.rotation.y = (gfNow / 460 + gf.cell) % (Math.PI * 2);
      if ((gf.douse ?? 0) > 0 && Math.floor(gfNow / 95) !== Math.floor((gfNow - seconds * 1000) / 95)) {
        const to = new THREE.Vector3(worldX(gf.cell % state.width), 0.25, worldZ(Math.floor(gf.cell / state.width)));
        for (const p of players(state)) {
          if (spiritGroundDouseTarget(state, cfg, p) !== gf.cell) continue;
          const sp = state.spirits[p];
          const from = new THREE.Vector3(worldX(sp.x / CELL), 0.52, worldZ(sp.y / CELL));
          const drop = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: 0x72efdd, transparent: true }));
          addEffect(drop, 0.24, (u) => {
            drop.position.lerpVectors(from, to, u);
            drop.position.y += Math.sin(u * Math.PI) * 0.35;
            drop.scale.setScalar(1.1 - u * 0.5);
            (drop.material as THREE.MeshBasicMaterial).opacity = 1 - u * 0.6;
          });
        }
      }
    }
    for (const [cell, gv] of groundFires) {
      if (!liveGroundFires.has(cell)) {
        board.remove(gv.group);
        groundFires.delete(cell);
      }
    }
    drawSpirits(state, cfg, locals);
    drawAvatars(state, cfg, seconds, me);
    drawSpawnerFlags(state, me);
    updateCamera(state, cfg, seconds, me);
    const liveTowers = new Set(state.towers.map((t) => t.uid));
    for (const [uid, v] of towers) if (!liveTowers.has(uid)) { board.remove(v.model); towers.delete(uid); }
    const terrainKinds = Object.keys(cfg.content.terrain);
    const now = performance.now();
    for (const t of state.towers) {
      let v = towers.get(t.uid);
      const ruined = !alive(state, t.player);
      if (v && v.ruined !== ruined) { board.remove(v.model); v = undefined; }
      if (!v) {
        const model = towerModel(t.id, t.player, ruined, theme);
        if (terrainKinds[state.terrain[t.cell]] === 'shallows') {
          // Keep the footing attached to the model through sale and ruin.
          model.add(shallowFoundationModel());
        }
        const fire = towerFireOverlay();
        model.add(fire.group);
        const bar = new THREE.Mesh(towerBarGeometry, new THREE.MeshBasicMaterial({ color: 0x8dff70 }));
        bar.position.y = 1.48;
        bar.visible = false;
        model.add(bar);
        towers.set(t.uid, (v = { model, bar, ruined, fire }));
        place(v.model, t.cell);
        board.add(v.model);
      }
      // A tower being sold sinks into the ground.
      if (!ruined) v.model.scale.y = t.demolish ? 0.25 + (0.75 * t.demolish) / cfg.rules.demolishTicks : 1;
      const maxHp = cfg.content.towers[t.id].health;
      const showHp = !ruined && t.hp !== undefined && maxHp !== undefined && t.hp < maxHp;
      v.bar.visible = showHp;
      if (showHp) {
        const ratio = Math.max(0.02, Math.min(1, t.hp! / maxHp!));
        v.bar.scale.x = ratio;
        (v.bar.material as THREE.MeshBasicMaterial).color.setHex(ratio > 0.5 ? 0x8dff70 : ratio > 0.25 ? 0xffb703 : 0xff595e);
      }
      const phase = t.fire?.phase;
      // Hide individual storm telegraph ring while red map-wide warning tiles are flashing so the exact hit stays tense!
      v.fire.telegraph.visible = phase === 'telegraph' && !(stormWarnSet && stormWarnSet.has(t.cell));
      v.fire.burning.visible = phase === 'burning';
      const douseProgress = t.fire?.douse
        ? Math.min(1, t.fire.douse / ((phase === 'telegraph' ? DOUSE_TELEGRAPH_TICKS : DOUSE_BURNING_TICKS) * DOUSE_SPIRIT_RATE))
        : 0;
      if (phase === 'telegraph') {
        const pulse = (0.92 + Math.sin(now / 120 + t.uid) * 0.14) * (1 - douseProgress * 0.5);
        v.fire.telegraph.scale.set(pulse, 1, pulse);
      } else if (phase === 'burning') {
        const shrink = 1 - douseProgress * 0.72;
        const flickerY = (0.88 + Math.sin(now / 55 + t.uid * 1.7) * 0.24) * shrink;
        const flickerXZ = (0.92 + Math.cos(now / 70 + t.uid) * 0.12) * Math.max(0.4, shrink);
        v.fire.flames.scale.set(flickerXZ, flickerY, flickerXZ);
        v.fire.flames.rotation.y = (now / 400 + t.uid) % (Math.PI * 2);
      }
      // Spawn cool mist droplets streaming from each focused dousing spirit (one stream at a time!) and garrison firefighter.
      if (t.fire && (t.fire.douse ?? 0) > 0 && Math.floor(now / 90) !== Math.floor((now - seconds * 1000) / 90)) {
        const to = new THREE.Vector3(worldX(t.cell % state.width), 0.75, worldZ(Math.floor(t.cell / state.width)));
        const emitMist = (fx: number, fy: number, fz: number) => {
          const droplet = new THREE.Mesh(meleeSparkGeometry, new THREE.MeshBasicMaterial({ color: 0x72efdd, transparent: true }));
          const from = new THREE.Vector3(fx, fy, fz);
          addEffect(droplet, 0.24, (p) => {
            droplet.position.lerpVectors(from, to, p);
            droplet.position.y += Math.sin(p * Math.PI) * 0.45;
            droplet.scale.setScalar(1.2 - p * 0.5);
            (droplet.material as THREE.MeshBasicMaterial).opacity = 1 - p * 0.6;
          });
        };
        for (const p of players(state)) {
          if (spiritDouseTarget(state, cfg, p)?.uid !== t.uid) continue;
          const sp = state.spirits[p];
          emitMist(worldX(sp.x / CELL), 0.55, worldZ(sp.y / CELL));
        }
        if (cfg.garrisons?.localDefenders) {
          for (const tr of state.troops) {
            if (!isTroopDousingTower(state, tr, t)) continue;
            const tp = troopPosition(state, tr);
            emitMist(worldX(tp.x / CELL), 0.45, worldZ(tp.y / CELL));
          }
        }
      }
    }
    const liveTroops = new Set(state.troops.map((t) => t.uid));
    for (const [uid, v] of troops) if (!liveTroops.has(uid)) { board.remove(v.model); troops.delete(uid); hitFlash.delete(uid); }
    for (const [uid, remain] of hitFlash) {
      const next = remain - seconds;
      if (next <= 0) hitFlash.delete(uid);
      else hitFlash.set(uid, next);
    }
    // Fan out troops sharing the same cell/spot into a readable squad formation so units never visually fuse into one mesh.
    const troopPos = new Map<number, { x: number; y: number }>();
    const buckets = new Map<string, number[]>();
    for (const t of state.troops) {
      const p = troopPosition(state, t);
      troopPos.set(t.uid, p);
      const key = `${Math.round((p.x / CELL) * 2)},${Math.round((p.y / CELL) * 2)}`;
      let list = buckets.get(key);
      if (!list) buckets.set(key, (list = []));
      list.push(t.uid);
    }
    const targetOffsets = new Map<number, { x: number; z: number }>();
    for (const uids of buckets.values()) {
      if (uids.length <= 1) continue;
      uids.sort((a, b) => a - b);
      const count = uids.length;
      const radius = count === 2 ? 0.22 : count === 3 ? 0.25 : Math.min(0.33, 0.23 + count * 0.018);
      const startAngle = count === 2 ? 0.45 : -Math.PI / 2;
      uids.forEach((uid, i) => {
        const angle = startAngle + (i * Math.PI * 2) / count;
        targetOffsets.set(uid, { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius });
      });
    }
    const offsetLerp = seconds > 0 ? 1 - Math.exp(-14 * seconds) : 1;

    for (const t of state.troops) {
      const p = troopPos.get(t.uid)!;
      const desired = targetOffsets.get(t.uid) ?? { x: 0, z: 0 };
      let v = troops.get(t.uid);
      if (!v) {
        const model = troopModel(t.id, t.player, theme);
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.05, 0.05), new THREE.MeshBasicMaterial({ color: 0x8dff70 }));
        bar.position.y = 0.95;
        model.add(bar);
        const ring = new THREE.Mesh(troopRingGeometry, defendRingMaterial);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.03;
        ring.visible = false;
        model.add(ring);
        board.add(model);
        troops.set(t.uid, (v = { model, bar, ring, ox: desired.x, oz: desired.z }));
      } else {
        v.ox += (desired.x - v.ox) * offsetLerp;
        v.oz += (desired.z - v.oz) * offsetLerp;
      }
      const flash = hitFlash.get(t.uid) ?? 0;
      const bob = Math.abs(Math.sin(now / 110 + t.uid)) * 0.05 + (flash > 0 ? 0.12 : 0);
      v.model.position.set(worldX(p.x / CELL) + v.ox, bob, worldZ(p.y / CELL) + v.oz);
      v.model.scale.setScalar(flash > 0 ? 1.55 : 1.35);
      v.model.rotation.y = Math.atan2((t.to % state.width) - (t.from % state.width), Math.floor(t.to / state.width) - Math.floor(t.from / state.width));
      v.bar.rotation.y = -v.model.rotation.y;
      const full = troopHealth(state, cfg, t.player, t.id);
      v.bar.scale.x = Math.min(1, t.hp / full);
      v.bar.visible = t.hp < full || flash > 0;
      (v.bar.material as THREE.MeshBasicMaterial).color.setHex(flash > 0 ? 0xff595e : 0x8dff70);
      if ((t.slowTimer ?? 0) > 0) {
        v.ring.visible = true;
        v.ring.material = slowRingMaterial;
        v.ring.position.y = 0.03 - bob;
        v.ring.scale.setScalar(1.12 + Math.sin(now / 120 + t.uid) * 0.08);
      } else if (t.role === 'defend') {
        v.ring.visible = true;
        v.ring.material = defendRingMaterial;
        v.ring.position.y = 0.03 - bob;
        v.ring.scale.setScalar(1);
      } else if (t.role === 'rally') {
        v.ring.visible = true;
        v.ring.material = rallyRingMaterial;
        v.ring.position.y = 0.03 - bob;
        v.ring.scale.setScalar(1 + Math.sin(now / 150 + t.uid) * 0.08);
      } else {
        v.ring.visible = false;
      }
    }
    effects = effects.filter((e) => {
      e.age += seconds;
      if (e.age >= e.life) { board.remove(e.mesh); (e.mesh.material as THREE.Material).dispose(); return false; }
      e.update(e.age / e.life);
      return true;
    });
    renderer.render(scene, camera);
  }

  const ray = new THREE.Raycaster();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  /** Where on the board the pointer is, in cells (fractions too), or null off the floor plane. */
  function boardAt(clientX: number, clientY: number): { x: number; y: number } | null {
    ray.setFromCamera(new THREE.Vector2((clientX / canvas.clientWidth) * 2 - 1, 1 - (clientY / canvas.clientHeight) * 2), camera);
    const hit = ray.ray.intersectPlane(floor, new THREE.Vector3());
    return hit ? { x: hit.x + (size.width - 1) / 2, y: hit.z + (size.height - 1) / 2 } : null;
  }

  function cellAt(clientX: number, clientY: number): { x: number; y: number } | null {
    ray.setFromCamera(new THREE.Vector2((clientX / canvas.clientWidth) * 2 - 1, 1 - (clientY / canvas.clientHeight) * 2), camera);
    const hit = ray.ray.intersectPlane(floor, new THREE.Vector3());
    if (!hit) return null;
    const x = Math.round(hit.x + (size.width - 1) / 2), y = Math.round(hit.z + (size.height - 1) / 2);
    return x >= 0 && y >= 0 && x < size.width && y < size.height ? { x, y } : null;
  }

  function highlight(player: Player, cell: { x: number; y: number } | null, ok: boolean, radius: number, aimedAt: number) {
    const { cursor, range, target } = markers[player];
    cursor.visible = !!cell;
    range.visible = !!cell && radius > 0;
    target.visible = aimedAt >= 0;
    if (target.visible) {
      place(target, aimedAt);
      target.position.y = 0.06 + player * 0.003;
      target.scale.setScalar(1 + player * 0.15);
    }
    if (!cell) return;
    cursor.position.set(worldX(cell.x), 0.02 + player * 0.003, worldZ(cell.y));
    cursor.material.color.set(PLAYER_COLORS[player]);
    cursor.material.opacity = ok ? 0.8 : 0.35;
    cursor.scale.setScalar(1 - player * 0.14);
    range.position.set(worldX(cell.x), 0.04 + player * 0.003, worldZ(cell.y));
    range.scale.setScalar(radius || 1);
  }

  function setSpawnerSelection(uid: number | null, hoverCell: { x: number; y: number } | null) {
    selectedSpawnerUid = uid;
    spawnerHoverCell = hoverCell;
  }

  function lookBy(dyaw: number, dpitch = 0) {
    fpYaw += dyaw;
    fpPitch = Math.max(-0.52, Math.min(0.42, fpPitch + dpitch));
  }
  const getLookYaw = () => fpYaw;
  const isFirstPerson = () => firstPersonMode && fpBlend > 0.5;
  function setFirstPersonEnabled(enabled: boolean) {
    firstPersonMode = enabled;
    if (!enabled) {
      fpBlend = 0;
      if (fpWeapon) fpWeapon.group.visible = false;
    }
  }

  addEventListener('resize', frame);
  return { reset, show, draw, cellAt, boardAt, highlight, setSpawnerSelection, lookBy, getLookYaw, isFirstPerson, setFirstPersonEnabled };
}
