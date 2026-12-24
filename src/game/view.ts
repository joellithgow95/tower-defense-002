/** Draws a match. It only reads the state; it never changes the game. */
import * as THREE from 'three';
import { CELL, alive, avatarAttackTarget, avatarIgniteTarget, inTerritory, nearEnemyCastle, players, troopHealth, troopPosition } from '../core/sim';
import type { Config, GameEvent, Player, State } from '../core/types';

/** A player this screen controls, and where its wisp is pointing (null while walking or idle). */
export type LocalSpirit = { player: Player; wisp: { x: number; y: number } | null };
import { PLAYER_COLORS, type ModelTheme, defaultModelTheme, avatarModel, castleModel, rockModel, shallowFoundationModel, sluiceLeaf, sluiceWheel, spiritModel, terrainModel, towerFireOverlay, towerModel, troopModel } from './models';

export function createView(canvas: HTMLCanvasElement, initialTheme: ModelTheme = defaultModelTheme) {
  let theme: ModelTheme = initialTheme;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2433);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 500);
  scene.add(new THREE.HemisphereLight(0xdfeaff, 0x4a4030, 1.6));
  const sun = new THREE.DirectionalLight(0xfff0d0, 1.7);
  sun.position.set(-8, 18, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20 });
  scene.add(sun);

  let board = new THREE.Group();
  scene.add(board);
  const towers = new Map<number, { model: THREE.Group; ruined: boolean; fire: ReturnType<typeof towerFireOverlay> }>();
  const troops = new Map<number, { model: THREE.Group; bar: THREE.Mesh; ring: THREE.Mesh }>();
  let effects: { mesh: THREE.Mesh; age: number; life: number; update: (p: number) => void }[] = [];
  let size = { width: 1, height: 1 };
  let spirits: { walk: THREE.Group; cursor: THREE.Group; reach: THREE.Mesh }[] = [];
  let avatars: { active: THREE.Group; suspended: THREE.Group; bar: THREE.Mesh; attackRange: THREE.Mesh }[] = [];
  let avatarAnim: { swingAge: number; swingAngle: number; lungeX: number; lungeZ: number; castAge: number }[] = [];
  let lastAvatarPos: { x: number; z: number }[] = [];
  const hitFlash = new Map<number, number>();
  const reachGeometry = new THREE.RingGeometry(0.95, 1, 48);
  const avatarBarGeometry = new THREE.BoxGeometry(0.65, 0.08, 0.08);
  const troopRingGeometry = new THREE.RingGeometry(0.24, 0.34, 20);
  const defendRingMaterial = new THREE.MeshBasicMaterial({ color: 0x6ec6ff, transparent: true, opacity: 0.75, depthWrite: false });
  const rallyRingMaterial = new THREE.MeshBasicMaterial({ color: 0xffb703, transparent: true, opacity: 0.85, depthWrite: false });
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
  }

  function reset(state: State, cfg: Config, nextTheme?: ModelTheme) {
    if (nextTheme) theme = nextTheme;
    scene.remove(board);
    board = new THREE.Group();
    scene.add(board);
    towers.clear();
    troops.clear();
    effects = [];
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
    state.bases.forEach((cell, player) => { const c = castleModel(player); place(c, cell); board.add(c); });
    spirits = state.spirits.map((sp, player) => {
      const walk = spiritModel(sp.id, 'walk', player, theme), cursor = spiritModel(sp.id, 'cursor', player, theme);
      const reach = new THREE.Mesh(reachGeometry, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[player], transparent: true, opacity: 0.5, depthWrite: false }));
      reach.rotation.x = -Math.PI / 2;
      board.add(walk, cursor, reach);
      return { walk, cursor, reach };
    });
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
          active.visible = suspended.visible = bar.visible = attackRange.visible = false;
          board.add(active, suspended, bar, attackRange);
          return { active, suspended, bar, attackRange };
        })
      : [];
    avatarAnim = state.spirits.map(() => ({ swingAge: 1, swingAngle: 0, lungeX: 0, lungeZ: 0, castAge: 1 }));
    lastAvatarPos = state.spirits.map((sp) => ({ x: worldX((sp.avatar?.x ?? sp.x) / CELL), z: worldZ((sp.avatar?.y ?? sp.y) / CELL) }));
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
        const to = new THREE.Vector3(worldX(e.x / CELL), 0.3, worldZ(e.y / CELL));
        addEffect(mesh, 0.12, (p) => { mesh.position.lerpVectors(from, to, p); mesh.lookAt(to); });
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
    const key = me + '|' + terrainVersion + '|' + state.towers.filter((t) => t.demolish === 0).map((t) => t.uid).join() + '|' + state.baseHealth.map((h) => h > 0).join();
    if (key === landKey) return;
    landKey = key;
    const kinds = Object.keys(cfg.content.terrain);
    state.terrain.forEach((k, cell) => {
      const open = cfg.content.terrain[kinds[k]].build && !state.bases.includes(cell);
      for (const p of players(state)) land[p][cell].visible = open && alive(state, p) && inTerritory(state, cfg.rules, p, cell);
      noBuild[cell].visible = open && me !== null && cfg.rules.castleNoBuildRadius > 0 && nearEnemyCastle(state, cfg.rules, me, cell);
    });
  }

  /** Bodies walk where the state says. A wisp flies at its player's cursor here, and elsewhere at the last cell it built on. */
  function drawSpirits(state: State, cfg: Config, locals: LocalSpirit[]) {
    const now = performance.now();
    state.spirits.forEach((sp, p) => {
      const v = spirits[p];
      if (!v) return;
      const standing = alive(state, p);
      const mine = locals.find((l) => l.player === p);
      v.walk.visible = standing;
      // On its own castle the body would hide inside it, so it stands on the roof.
      const base = state.bases[p], onCastle = Math.abs(sp.x - (base % state.width) * CELL) < CELL / 2 && Math.abs(sp.y - Math.floor(base / state.width) * CELL) < CELL / 2;
      v.walk.position.set(worldX(sp.x / CELL), onCastle ? 0.7 : 0, worldZ(sp.y / CELL));
      // In cursor mode the body rests, smaller, where it was left.
      v.walk.scale.setScalar(sp.mode === 'walk' ? 1 : 0.65);
      v.reach.visible = standing && !!mine && sp.mode === 'walk';
      v.reach.position.set(v.walk.position.x, 0.05, v.walk.position.z);
      v.reach.scale.setScalar(cfg.content.spirits[sp.id].reach / 1000);
      v.cursor.visible = standing && sp.mode === 'cursor' && (!mine || !!mine.wisp);
      const cell = mine?.wisp ?? { x: sp.wispCell % state.width, y: Math.floor(sp.wispCell / state.width) };
      v.cursor.position.set(worldX(cell.x), Math.sin(now / 300 + p) * 0.08, worldZ(cell.y));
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
      const isSuspended = standing && av.status === 'suspended';
      v.active.visible = isActive;
      v.suspended.visible = isSuspended;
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
      v.bar.visible = showBar;
      if (showBar) {
        v.bar.position.set(ax, baseY + (isActive ? 1.55 : 0.72), az);
        v.bar.scale.x = Math.max(0.01, Math.min(1, av.hp / cfg.embodiment!.maxHealth));
      }
      const isLocalActive = isActive && me !== null && p === me;
      v.attackRange.visible = isLocalActive;
      if (isLocalActive) {
        const strikeTarget = avatarAttackTarget(state, cfg, p);
        const igniteTarget = avatarIgniteTarget(state, cfg, p);
        const ringMat = v.attackRange.material as THREE.MeshBasicMaterial;
        ringMat.color.setHex(strikeTarget && av.attackCooldown === 0 ? 0xff595e : PLAYER_COLORS[p]);
        ringMat.opacity = av.attackCooldown > 0 ? 0.22 : strikeTarget ? 0.72 : 0.42;
        v.attackRange.position.set(ax, 0.06, az);
        v.attackRange.scale.setScalar(cfg.embodiment!.attackRange / 1000);
        if (strikeTarget) {
          const tp = troopPosition(state, strikeTarget);
          const pulse = 1 + Math.sin(now / 90) * 0.12;
          strikeTargetRing.visible = true;
          strikeTargetRing.position.set(worldX(tp.x / CELL), 0.08, worldZ(tp.y / CELL));
          strikeTargetRing.scale.setScalar(pulse);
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

  /** Presentation-only camera glide between framed overhead view and close third-person follow while embodied. */
  function updateCamera(state: State, cfg: Config, seconds: number, me: Player | null) {
    if (!cfg.embodiment) return;
    const sp = me !== null && me >= 0 ? state.spirits[me] : undefined;
    const embodied = !!sp && alive(state, me!) && sp.mode === 'embodied' && sp.avatar?.status === 'active';
    if (embodied) {
      const ax = worldX(sp.avatar!.x / CELL), az = worldZ(sp.avatar!.y / CELL);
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
      camera.lookAt(cameraLook);
    }
  }

  function draw(state: State, cfg: Config, seconds: number, me: Player | null, locals: LocalSpirit[] = []) {
    drawTerrain(state);
    drawSluices(state, cfg);
    drawLand(state, cfg, me);
    drawSpirits(state, cfg, locals);
    drawAvatars(state, cfg, seconds, me);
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
        towers.set(t.uid, (v = { model, ruined, fire }));
        place(v.model, t.cell);
        board.add(v.model);
      }
      // A tower being sold sinks into the ground.
      if (!ruined) v.model.scale.y = t.demolish ? 0.25 + (0.75 * t.demolish) / cfg.rules.demolishTicks : 1;
      const phase = t.fire?.phase;
      v.fire.telegraph.visible = phase === 'telegraph';
      v.fire.burning.visible = phase === 'burning';
      if (phase === 'telegraph') {
        const pulse = 0.92 + Math.sin(now / 120 + t.uid) * 0.14;
        v.fire.telegraph.scale.set(pulse, 1, pulse);
      } else if (phase === 'burning') {
        const flickerY = 0.88 + Math.sin(now / 55 + t.uid * 1.7) * 0.24;
        const flickerXZ = 0.92 + Math.cos(now / 70 + t.uid) * 0.12;
        v.fire.flames.scale.set(flickerXZ, flickerY, flickerXZ);
        v.fire.flames.rotation.y = (now / 400 + t.uid) % (Math.PI * 2);
      }
    }
    const liveTroops = new Set(state.troops.map((t) => t.uid));
    for (const [uid, v] of troops) if (!liveTroops.has(uid)) { board.remove(v.model); troops.delete(uid); hitFlash.delete(uid); }
    for (const [uid, remain] of hitFlash) {
      const next = remain - seconds;
      if (next <= 0) hitFlash.delete(uid);
      else hitFlash.set(uid, next);
    }
    for (const t of state.troops) {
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
        troops.set(t.uid, (v = { model, bar, ring }));
      }
      const p = troopPosition(state, t);
      const flash = hitFlash.get(t.uid) ?? 0;
      const bob = Math.abs(Math.sin(now / 110 + t.uid)) * 0.05 + (flash > 0 ? 0.12 : 0);
      v.model.position.set(worldX(p.x / CELL), bob, worldZ(p.y / CELL));
      v.model.scale.setScalar(flash > 0 ? 1.55 : 1.35);
      v.model.rotation.y = Math.atan2((t.to % state.width) - (t.from % state.width), Math.floor(t.to / state.width) - Math.floor(t.from / state.width));
      v.bar.rotation.y = -v.model.rotation.y;
      const full = troopHealth(state, cfg, t.player, t.id);
      v.bar.scale.x = Math.min(1, t.hp / full);
      v.bar.visible = t.hp < full || flash > 0;
      (v.bar.material as THREE.MeshBasicMaterial).color.setHex(flash > 0 ? 0xff595e : 0x8dff70);
      if (t.role === 'defend') {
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

  addEventListener('resize', frame);
  return { reset, show, draw, cellAt, boardAt, highlight };
}
