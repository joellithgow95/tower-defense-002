/**
 * A player is a number from 0: player 0's castle is `1` in the map file, player 1's is `2`, and so on.
 * A team is a number too. Players on the same team are allies: they never shoot each other's troops.
 */
export type Player = number;

export interface TroopDef { label: string; health: number; /** thousandths of a cell per second */ speed: number; damage: number; bounty: number }
export type TargetingStrategy = 'nearest' | 'strongest';
export type BuildingMaterial = 'wood' | 'stone';
export type TowerDef =
  | { label: string; kind: 'shooter'; cost: number; /** thousandths of a cell */ range: number; fireTicks: number; damage: number; /** Nearest if omitted; strongest means highest remaining health. */ targeting?: TargetingStrategy; material?: BuildingMaterial; /** Whole-number building durability when fire or damage mechanics are enabled. */ health?: number; /** Whether this shooter can target enemy buildings (defaults to true). */ targetsTowers?: boolean; /** Whether this building expands its owner's buildable territory (defaults to true). */ extendsTerritory?: boolean }
  /** A spawner trains its troop into your castle's garrison. Each one makes room for `garrison` more of that troop. */
  | { label: string; kind: 'spawner'; cost: number; troop: string; spawnTicks: number; garrison: number; material?: BuildingMaterial; /** Whole-number building durability when fire or damage mechanics are enabled. */ health?: number; /** Whether this building expands its owner's buildable territory (defaults to true). */ extendsTerritory?: boolean };
export interface Rules {
  startingGold: number; goldPerIncome: number; incomeTicks: number; baseHealth: number; refundPercent: number; demolishTicks: number;
  /** You may build this many cells (diagonals count) from your castle or one of your standing buildings. */
  buildRadius: number;
  /** Nobody may build this close to an enemy castle. 0 turns it off. */
  castleNoBuildRadius: number;
  /** When you launch, one troop marches out of your castle every this many ticks. */
  launchGapTicks: number;
}
/** The numeric fields experiments may change; content IDs, labels and behavior are fixed. */
export type TroopOverrides = Partial<Pick<TroopDef, 'health' | 'speed' | 'damage' | 'bounty'>>;
export type TowerOverrides = Partial<{
  cost: number; range: number; fireTicks: number; damage: number; spawnTicks: number; garrison: number;
}>;
export interface BalanceOverrides {
  rules?: Partial<Rules>;
  troops?: Record<string, TroopOverrides>;
  /** Shooter and spawner fields are checked against the tower's kind. */
  towers?: Record<string, TowerOverrides>;
}
export type MatchPresetId = 'default' | 'quick-start';
/** JSON settings shared by a lobby; the resolved Config is what a replay records. */
export interface MatchSettings {
  preset: MatchPresetId;
  overrides?: BalanceOverrides;
  /** When true, players scout and plant their own castle at match start. */
  freeBasePlacement?: boolean;
  /** When true, riverbanks (shallows) periodically swell into deep water before receding. */
  flooding?: boolean;
  /** Modular gameplay feature toggles: omit to inherit the scenario's default, or set true/false to override. */
  garrisons?: boolean;
  embodiment?: boolean;
  fire?: boolean;
}
/** Deterministic parameters for the opening base-claim phase. */
export interface BasePlacementConfig {
  /** Whole ticks before any unplanted player auto-plants at a valid tile near their spirit. */
  timeoutTicks: number;
  /** Minimum Chebyshev distance between any two enemy castles. */
  minEnemyDistance: number;
}
/** Deterministic parameters for periodic river/wetland flooding (all whole numbers). */
export interface FloodingConfig {
  /** Tick when the first rising-tide warning starts. */
  firstFloodTicks: number;
  /** Ticks between flood cycles. */
  intervalTicks: number;
  /** Warning ticks where riverbanks pulse aqua before turning into deep water. */
  warnTicks: number;
  /** Ticks the flood stays at high tide before receding back to shallows. */
  durationTicks: number;
  /** Damage dealt every 120 ticks to buildings submerged on flooded banks (when towers have HP). */
  towerDamage: number;
}

/**
 * A spirit of the Lyth. Each player is one; the creatures and folk who answer it are its towers and troops.
 * See docs/gameplay/spirits.md.
 */
export interface SpiritDef {
  label: string;
  about: string;
  /** thousandths of a cell per second, while walking */
  walkSpeed: number;
  /** thousandths of a cell: how far from where it stands the spirit can act */
  reach: number;
  /** The tower ids it may build. Its troops are whatever those spawners train. */
  kit: string[];
  /** Its one passive, in words players see. */
  passive: string;
  /** Percent of normal speed for its troops; 100 if left out. */
  troopSpeedPercent?: number;
  /** Percent of normal health for its troops; 100 if left out. */
  troopHealthPercent?: number;
}
/**
 * A kind of map machine, from content/machines.json. See docs/gameplay/sluice.md.
 * The wheel's position runs from 0 (closed) to `crankTicks × slipTicks` (open), so every number stays whole.
 */
export interface MachineDef {
  label: string;
  /** Ticks for one spirit alone to turn it from one state to the other. */
  crankTicks: number;
  /** Ticks for a fully wound wheel, left alone, to slip back to the state it is in. */
  slipTicks: number;
  /** Ticks after a change before the wheel will turn again. */
  settleTicks: number;
}
/** A machine on a map: its kind, the cells you crank it from, and what changes when it opens. */
export interface MapMachine {
  /** An id in content/machines.json. */
  kind: string;
  /** The machine's own cells. A walking spirit within reach of any of them can crank it. */
  at: { x: number; y: number }[];
  /**
   * A layer the same size as the map's rows: "-" for a cell that doesn't change, or the terrain letter it becomes
   * when the machine is open. Closed, every cell is as `rows` draws it. The match starts closed.
   */
  opened: string[];
}
/** Declarative randomized rock scatter for procedural maps; materialized deterministically from a match seed. */
export interface RandomRocksSpec {
  /** Minimum rocks to place (whole number >= 0). */
  min: number;
  /** Maximum rocks to place (whole number >= min). */
  max: number;
  /** Keep every tile within this Chebyshev distance of any castle clear of rocks (defaults to 1). */
  castleClearRadius?: number;
}
/** Declarative procedural winding river with floodable shallow banks and bridges; materialized deterministically from seed. */
export interface RandomRiverSpec {
  /** Number of causeway bridges spanning the river (whole number >= 1). */
  bridges: number;
  /** Width of shallow floodbank around the deep channel in cells (defaults to 1). */
  bankWidth?: number;
}
export interface MapDef {
  /** The map's file name in content/maps/ without ".json". Filled in when the map is loaded, so replays and bug reports say which map they were on. */
  id?: string;
  /** The name players see. */
  name: string;
  /** A sentence or two shown when choosing a map. Required in content/maps/; optional for maps made in tests. */
  description?: string;
  /** The game modes (src/core/config.ts) this map can be played as. Required in content/maps/. */
  modes?: string[];
  startingTowers: { player: Player; id: string; x: number; y: number }[];
  rows: string[];
  /** Machines such as the sluice, in a fixed order: `State.machines[i]` is `machines[i]`. */
  machines?: MapMachine[];
  /** Optional procedural rock scatter; materialized deterministically from the match seed before starting. */
  randomRocks?: RandomRocksSpec;
  /** Optional procedural winding river with shallow banks & bridges; materialized deterministically from match seed. */
  randomRiver?: RandomRiverSpec;
}
/**
 * A kind of cell: ground, rock, shallows, deep water... from content/terrain.json. See docs/gameplay/terrain.md.
 * One speed number sets both how fast troops (and walking spirits) cross it and what it costs to route through it.
 */
export interface TerrainDef {
  label: string;
  /** The one character that draws it in a map file's rows. */
  letter: string;
  /** Can troops and walking spirits cross it? */
  troops: boolean;
  /** Percent of normal speed on it. Only for kinds troops can cross. */
  speedPercent?: number;
  /** May towers be built on it? */
  build: boolean;
}
export interface Content { troops: Record<string, TroopDef>; towers: Record<string, TowerDef>; spirits: Record<string, SpiritDef>; terrain: Record<string, TerrainDef>; machines: Record<string, MachineDef> }
/** `teams[p]` is player p's team, one entry per castle on the map. [0, 1, 2] is a free-for-all; [0, 0, 1] is two against one. */
/** `spirits[p]` is player p's spirit id; left out, players alternate Wisp, Mire, Wisp, Mire. */
/** The match-ending condition. Older configs and replays default to elimination. */
export type Objective = { kind: 'elimination' };
/** Lightweight provenance for a match resolved from a non-default scenario pack. */
export interface ScenarioRef { id: string; version: number }
/** Presentation-only artwork overrides for a scenario pack; kept outside simulation Config and State. */
export interface ScenarioThemeOverrides {
  towers?: Record<string, string>;
  troops?: Record<string, string>;
  spirits?: Record<string, string>;
}
/** Deterministic parameters for the opt-in spreading fire mechanic (all whole numbers). */
export interface FireMechanicConfig {
  /** First tick a telegraphed ignition starts. */
  ignitionTick: number;
  /** Ticks between periodic ignitions when no telegraph or active fire is burning. */
  ignitionIntervalTicks: number;
  /** Warning ticks before a telegraphed building catches fire. */
  telegraphTicks: number;
  /** Ticks between orthogonal fire spread pulses from a burning building. */
  spreadTicks: number;
  /** Ticks between burn damage pulses on a burning building. */
  burnTickInterval: number;
  /** Whole-number HP damage dealt per burn interval. */
  burnDamage: number;
}
export type GarrisonSpawnOrigin = 'castle' | 'spawner';
export type GarrisonDeploymentPolicy = 'manual' | 'auto';
export type GarrisonOrder = 'defend' | 'rally' | 'assault';
export type TroopRole = 'march' | 'defend' | 'rally';
/** Deterministic parameters for the opt-in local troop spawning & defensive garrisons mechanic. */
export interface GarrisonMechanicConfig {
  /** Where launched or dispatched troops physically emerge. */
  spawnOrigin: GarrisonSpawnOrigin;
  /** Whether trained troops wait for a manual launch or automatically dispatch toward the nearest enemy. */
  deploymentPolicy: GarrisonDeploymentPolicy;
  /** When true, each standing spawner trains persistent on-map defenders stationed around it. */
  localDefenders: boolean;
  /** Whole number 1..20: max persistent defenders per spawner (capped by the spawner's own `garrison`). */
  localCapacity: number;
  /** Thousandths of a cell (500..10_000): radius around the home spawner where defenders engage hostiles. */
  guardRadius: number;
  /** Thousandths of a cell (500..20_000): radius around the rally anchor for recruiting defenders; defaults to guardRadius. */
  rallyRadius?: number;
  /** Whole number 1..1_000: melee damage per strike in 1v1 troop combat. */
  meleeDamage: number;
  /** Whole number 1..600: ticks between melee strikes. */
  meleeTicks: number;
  /** When true, mobilized/deployed defenders continue counting against their spawner's localCapacity until they die. */
  consumeCapacityWhileDeployed: boolean;
}
/** Deterministic parameters for the opt-in embodied avatar mechanic (all whole numbers). */
export type EmbodimentAbility = 'ignite';
export type SpiritPowerKind = 'wildfire' | 'quake';
export interface SpiritPowerDef {
  kind: SpiritPowerKind;
  label: string;
  /** Thousandths of a cell (500..10_000): AoE blast radius centered on the avatar. */
  radius: number;
  /** Cooldown ticks between casts (60..36_000). */
  cooldownTicks: number;
  /** Whole-number AoE damage dealt to every hostile troop in radius (0..1_000). */
  troopDamage: number;
  /** Whole-number AoE damage dealt to every hostile building with HP in radius (0..1_000). */
  towerDamage: number;
  /** Optional slow duration in ticks applied to hit enemy troops. */
  slowTicks?: number;
  /** Optional movement speed percent (25..99) while slowed. */
  slowPercent?: number;
  /** When true (and fire mechanic is active), immediately ignites enemy combustible wood towers in radius. */
  ignitesWood?: boolean;
}
export interface EmbodimentMechanicConfig {
  /** Whole-number HP of each player's embodied avatar (1..10_000). */
  maxHealth: number;
  /** Movement speed modifier while embodied, as a percent of spirit walkSpeed (25..200). */
  moveSpeedPercent: number;
  /** Whole-number damage dealt by `avatar-attack` to an enemy troop (1..1_000). */
  attackDamage: number;
  /** Range of `avatar-attack` in thousandths of a cell (500..10_000). */
  attackRange: number;
  /** Cooldown ticks between `avatar-attack` strikes (1..600). */
  attackCooldownTicks: number;
  /** Ticks after avatar death before respawning at the player's castle (60..36_000). */
  respawnTicks: number;
  /** Whether a suspended avatar body (while the player is in overhead spirit mode) can be targeted by hostile towers. */
  suspendedTargetable: boolean;
  /** Optional scenario-specific ability (ignition is scenario-specific, not a universal requirement). */
  ability?: EmbodimentAbility;
  /** Cooldown ticks between scenario ability uses; required when `ability` is set (1..36_000). */
  abilityCooldownTicks?: number;
  /** Range of the scenario ability in thousandths of a cell; required when `ability` is set (500..10_000). */
  abilityRange?: number;
  /** Optional per-spirit long-cooldown AoE powers cast from the embodied avatar, keyed by spirit id. */
  powers?: Record<string, SpiritPowerDef>;
}
/** Validated parameters for registered deterministic scenario mechanics. */
export interface ScenarioMechanics {
  objective?: Objective;
  fire?: FireMechanicConfig;
  garrisons?: GarrisonMechanicConfig;
  embodiment?: EmbodimentMechanicConfig;
}
export interface Config { map: MapDef; rules: Rules; content: Content; teams: number[]; spirits?: string[]; objective?: Objective; fire?: FireMechanicConfig; garrisons?: GarrisonMechanicConfig; embodiment?: EmbodimentMechanicConfig; basePlacement?: BasePlacementConfig; flooding?: FloodingConfig; scenario?: ScenarioRef }

export type Action =
  | { type: 'build'; player: Player; tower: string; x: number; y: number }
  | { type: 'sell'; player: Player; x: number; y: number }
  /** Repair a damaged, non-burning friendly/allied building within walking spirit reach for gold. */
  | { type: 'repair'; player: Player; x: number; y: number }
  /** Plant your home castle during the opening free-base-placement phase. */
  | { type: 'place-base'; player: Player; x: number; y: number }
  /** Send your whole garrison to attack `target`'s castle. */
  | { type: 'launch'; player: Player; target: Player }
  /** Hold a direction while walking: x and y are -1, 0 or 1. Sent when it changes, not every tick. */
  | { type: 'spirit-move'; player: Player; x: number; y: number }
  /** Walk on the board, fly as a wisp to build, or inhabit the embodied avatar (when enabled). */
  | { type: 'spirit-mode'; player: Player; mode: SpiritMode }
  /**
   * Hold a machine's wheel while walking: x, y is any of its cells. `way` 1 pushes it toward open, -1 toward closed,
   * and 0 lets go. It sets the hold rather than toggling it, so a repeated message changes nothing.
   */
  | { type: 'hold'; player: Player; x: number; y: number; way: number }
  /** Strike the nearest hostile troop within avatar `attackRange` while embodied. */
  | { type: 'avatar-attack'; player: Player }
  /** Activate the scenario's configured embodied avatar ability (e.g. 'ignite'). */
  | { type: 'avatar-ability'; player: Player; x?: number; y?: number }
  /** Unleash the spirit's long-cooldown AoE signature power around the embodied avatar. */
  | { type: 'avatar-power'; player: Player }
  /** Set a spawner building's Kingdom Rush-style waypoint: guard a tile anywhere on the map, stream-assault an enemy castle, or omit both to reset. */
  | { type: 'spawner-rally'; player: Player; x: number; y: number; destX?: number; destY?: number; target?: Player }
  /** Issue a mobilization order (defend, rally, assault) to local garrison defenders. */
  | { type: 'garrison-order'; player: Player; order: GarrisonOrder; x?: number; y?: number; target?: Player };

export type SpiritMode = 'walk' | 'cursor' | 'embodied';
export type AvatarStatus = 'active' | 'suspended' | 'dead';
export interface AvatarState {
  /** Current HP; 0 while awaiting respawn. */
  hp: number;
  /** 'active' in embodied mode, 'suspended' when player returned to spirit view, 'dead' awaiting respawn. */
  status: AvatarStatus;
  /** Last physical avatar position in CELL distance units; preserved when suspended so switching never teleports. */
  x: number;
  y: number;
  /** Ticks until respawn (0 unless status === 'dead'). */
  respawnTimer: number;
  /** Ticks until next avatar-attack. */
  attackCooldown: number;
  /** Ticks until next scenario ability. */
  abilityCooldown: number;
  /** Ticks until next signature AoE spirit power; present only when `embodiment.powers` is configured. */
  powerCooldown?: number;
  /** True until the player embodies for the first time (so first embodiment drops at the spirit's location). */
  undeployed?: true;
}
/**
 * A player's spirit. `x`, `y` is where its body stands, in distance units from the top-left cell centre.
 * In cursor mode the body rests there and the wisp flies; `wispCell` is the last cell the wisp built on.
 * Switching back to walk puts you back in the body, wherever the wisp was.
 */
export interface Spirit {
  id: string; mode: SpiritMode; x: number; y: number; dx: number; dy: number; wispCell: number;
  /** The machine this spirit's body is holding, and which way it pushes (1 open, -1 closed); null when not holding. */
  hold: { machine: number; way: number } | null;
  /** Deterministic embodied avatar state; present only when `cfg.embodiment` is enabled. */
  avatar?: AvatarState;
}
/**
 * A map machine in play. `turn` runs from 0 (closed) to its kind's `crankTicks × slipTicks` (open);
 * the cells change when it reaches the far end. `settle` counts down after a change, while the wheel won't turn.
 */
export interface Machine { turn: number; open: boolean; settle: number }

/** Flat deterministic fire state on a tower when the opt-in fire mechanic is active. */
export interface TowerFireState {
  phase: 'telegraph' | 'burning';
  timer: number;
  spreadTimer: number;
  burnTimer: number;
  /** Whole-number dousing ticks applied by nearby walking spirits; omitted until dousing starts. */
  douse?: number;
}
export interface Tower {
  uid: number; id: string; player: Player; cell: number; timer: number; /** 0 = standing */ demolish: number;
  hp?: number; fire?: TowerFireState;
  /** Optional custom guard tile or auto-assault enemy target for local-defender spawners. */
  rallyCell?: number;
  rallyTarget?: Player;
}
/** A troop is always on the edge from one cell to a neighbour (or stationary with `from === to`); progress runs 0..CELL. */
export interface Troop {
  uid: number;
  id: string;
  player: Player;
  /** whose castle it is marching on */
  target: Player;
  hp: number;
  from: number;
  to: number;
  progress: number;
  /** Optional garrison defender fields; ONLY populated when `cfg.garrisons?.localDefenders` is enabled. */
  homeTowerUid?: number;
  role?: TroopRole;
  stationCell?: number;
  rallyCell?: number;
  rallyFollow?: 'avatar' | 'spirit';
  engagedWith?: number | null;
  meleeTimer?: number;
  /** Optional slow debuff from spirit AoE powers; omitted when not slowed. */
  slowTimer?: number;
  slowPercent?: number;
}
/** A launched troop still waiting its turn to march out of the castle (or a spawner when `spawnOrigin` is `'spawner'`). */
export interface Departure { id: string; target: Player; sourceTowerUid?: number }

export type Refusal =
  | 'game-over' | 'knocked-out' | 'unknown-tower' | 'outside' | 'not-your-land' | 'near-enemy-castle' | 'occupied' | 'no-gold'
  | 'blocks-route' | 'nothing-to-sell' | 'empty-garrison' | 'bad-target'
  | 'not-in-kit' | 'needs-walk' | 'out-of-reach' | 'bad-move' | 'cant-build-here'
  | 'no-machine' | 'blocks-sluice' | 'holding'
  | 'not-available' | 'avatar-dead' | 'needs-embodied' | 'needs-spirit' | 'on-cooldown' | 'no-target' | 'burning' | 'full-health' | 'needs-base';

export type GameEvent =
  | { type: 'shot'; from: number; target: number; x: number; y: number; avatar?: Player; tower?: number }
  | { type: 'tower-destroyed'; uid: number; cell: number; player: Player }
  | { type: 'repaired'; player: Player; uid: number; cell: number; amount: number; cost: number }
  /** A burning ground patch scorched a troop or embodied avatar. */
  | { type: 'ground-fire-burn'; cell: number; x: number; y: number; troop?: number; avatar?: Player }
  /** A player planted their home castle during the free-base-placement opening phase. */
  | { type: 'base-placed'; player: Player; cell: number }
  | { type: 'death'; x: number; y: number; player: Player }
  | { type: 'base-hit'; player: Player }
  | { type: 'trained'; player: Player; troop: string }
  | { type: 'launched'; player: Player; target: Player; count: number }
  | { type: 'knocked-out'; player: Player }
  | { type: 'refused'; action: Action; reason: Refusal }
  /** A machine changed state: its cells have just changed. */
  | { type: 'machine'; machine: number; open: boolean }
  /** A cell changed kind (an index into content/terrain.json). */
  | { type: 'terrain'; cell: number; kind: number }
  /** A building telegraphed an ignition, caught fire, or caught spread fire. `source` distinguishes ambient firestorms from avatar ignitions. */
  | { type: 'fire'; kind: 'telegraph' | 'ignite' | 'spread'; uid: number; cell: number; source?: 'storm' | 'avatar' }
  /** A firestorm began warning a cluster of red danger tiles before meteors drop. */
  | { type: 'firestorm-warning'; warningCells: number[]; strikeCells: number[] }
  /** Firestorm meteors slammed into the chosen strike cells. */
  | { type: 'firestorm-impact'; strikeCells: number[] }
  /** River/wetland flood cycle changed phase (warning before rising tide, high tide, or receded). */
  | { type: 'flood'; phase: 'warn' | 'flooded' | 'receded'; cells: number[] }
  /** A walking spirit extinguished a telegraphing or burning building. */
  | { type: 'fire'; kind: 'extinguished'; uid: number; cell: number; player: Player }
  /** A burning building collapsed from fire damage. */
  | { type: 'fire'; kind: 'destroyed'; uid: number; cell: number; player: Player }
  /** A melee blow landed in 1v1 troop combat (when local defensive garrisons are enabled). */
  | { type: 'melee'; attacker: number; target: number; x: number; y: number }
  /** A garrison mobilization order was executed (when local defensive garrisons are enabled). */
  | { type: 'garrison-order'; player: Player; order: GarrisonOrder; count: number; cell?: number; target?: Player }
  /** A spawner's rally flag or auto-assault target was updated. */
  | { type: 'spawner-rally'; player: Player; uid: number; cell?: number; target?: Player }
  /** An embodied avatar struck an enemy troop or building. */
  | { type: 'avatar-attack'; player: Player; target: number; x: number; y: number; tower?: number }
  /** An embodied avatar activated its scenario ability. */
  | { type: 'avatar-ability'; player: Player; ability: EmbodimentAbility; cell: number }
  /** An embodied avatar unleashed its signature AoE spirit power. */
  | { type: 'avatar-power'; player: Player; kind: SpiritPowerKind; x: number; y: number; radius: number; troopsHit: number; towersHit: number }
  /** An embodied or suspended avatar was killed and entered its respawn timer. */
  | { type: 'avatar-death'; player: Player; x: number; y: number }
  /** An avatar respawned at its player's castle in suspended state. */
  | { type: 'avatar-respawn'; player: Player; x: number; y: number };

/** Everything per player is an array indexed by player number. */
export interface State {
  tick: number;
  width: number;
  height: number;
  teams: number[];
  gold: number[];
  /** A castle at 0 has fallen: that player is out, and their buildings are ruins. */
  baseHealth: number[];
  bases: number[];
  /** Present only when `cfg.basePlacement` is active: whether each player has planted their castle yet. */
  basePlaced?: boolean[];
  /** Active firestorm warning zone (red flashing danger tiles) counting down to meteor impact; omitted when inactive. */
  fireStorm?: { timer: number; warningCells: number[]; strikeCells: number[] };
  /** Active burning ground patches from firestorms, Wildfire Surge, or collapsed burning towers; omitted when empty. */
  groundFires?: { cell: number; timer: number; burnTimer: number; douse?: number }[];
  /** Active rising-tide / flood state on wetland & river maps; omitted when calm. */
  flood?: { phase: 'warn' | 'flooded'; timer: number; cells: number[] };
  /** Each cell's terrain kind: an index into content/terrain.json, in file order. Changes only inside `step`. */
  terrain: number[];
  towers: Tower[];
  troops: Troop[];
  /** Troops waiting at each castle, by troop id, in content order. */
  garrison: Record<string, number>[];
  /** Launched troops queued to leave each castle, and ticks until the next one goes. */
  departures: Departure[][];
  departTimer: number[];
  spirits: Spirit[];
  /** One per map machine, in the map file's order. */
  machines: Machine[];
  nextUid: number;
  /** The winning team or draw reported by the match objective. */
  winner: number | 'draw' | null;
}
