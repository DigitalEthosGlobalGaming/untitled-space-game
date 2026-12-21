/**
 * Power grid. Power nodes (poles) have a coverage radius; nodes within link
 * range of each other form one network (union-find). A building joins the
 * network of any node whose radius reaches its footprint (lowest network id wins
 * if several).
 *
 * Terrain (T72): with `setTerrain`, a node's reach is a flood fill over the grid from its
 * footprint, limited to its radius (straight-line distance, as before) and blocked by
 * `blocked` tiles (walls). It crosses floor, doors and open space. Two nodes link when their
 * floods share a tile and they are within link range; a building is reached when the flood
 * covers one of its tiles. Floods are cached per node and redone only when the terrain changes.
 * Without terrain, reach is plain distance (no blocking). Per tick each network balances generators, batteries and
 * consumers; consumers are served highest priority first (ties: lower building id first) and a
 * consumer whose whole demand doesn't fit in what is left is shed, while smaller ones after it can
 * still be served. Satisfaction is on/off (0 or 1): buildings hold no energy of their own, only
 * battery-type buildings (the Core, Batteries) store it for their network.
 *
 * Units: W for rates, J for battery energy, tiles for distances. Positions are
 * tile coordinates; nodes sit at the centre of their tile.
 */
import { hypot } from '../../core/dmath';

export interface PowerNodeDef {
  id: number;
  x: number;
  y: number;
  /** Coverage radius in tiles (from tile centre). */
  radius: number;
  /** Max distance to link to another node; a link needs both nodes in range. Default 2 × radius. */
  linkRange?: number;
  /** Tiles the flood starts from (terrain mode). Default: the tile under the centre. */
  footprint?: { x: number; y: number; w: number; h: number };
}

/** Grid the reach flood runs over. `blocked[i] = 1` stops power (walls). Don't mutate after setTerrain. */
export interface PowerTerrain {
  readonly width: number;
  readonly height: number;
  readonly blocked: Uint8Array;
}

export interface BatterySpec {
  /** Max stored energy (J). */
  capacity: number;
  /** Starting charge (J). Default 0. */
  charge?: number;
  /** Max charge/discharge rate (W). */
  maxRate: number;
}

export interface PowerBuildingDef {
  id: number;
  /** Footprint top-left tile and size (default 1×1). */
  x: number;
  y: number;
  w?: number;
  h?: number;
  /** Higher = more important (shed last). Default 0. */
  priority?: number;
  /** Requested draw (W). */
  demand?: number;
  /** Max generation this tick (W). */
  supply?: number;
  battery?: BatterySpec;
}

/** Read-only view of a node for overlays. */
export interface PowerNodeInfo {
  id: number;
  /** Centre in tile coordinates. */
  cx: number;
  cy: number;
  radius: number;
  /** Network id, -1 if none. */
  network: number;
}

export interface NetworkStats {
  /** Stable-ish id: the lowest node id in the network. */
  id: number;
  nodeIds: number[];
  buildingIds: number[];
  /** Available generation (W, after multiplier). */
  generation: number;
  /** Total requested demand (W, after multiplier). */
  demand: number;
  /** Demand actually served (W). */
  served: number;
  batteryCharge: number;
  batteryCapacity: number;
  /** Net battery flow last tick (W, + charging / − discharging). */
  batteryFlow: number;
  /** True if any consumer was shed last tick. */
  brownout: boolean;
}

interface Node {
  def: Required<Omit<PowerNodeDef, 'footprint'>> & Pick<PowerNodeDef, 'footprint'>;
  cx: number;
  cy: number;
  net: Network | null;
  /** Flood-filled reach (terrain mode): sorted tile indices; valid for `reachVersion`. */
  reach: Int32Array | null;
  reachVersion: number;
}

interface Building {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  priority: number;
  demand: number;
  supply: number;
  enabled: boolean;
  battery: { capacity: number; charge: number; maxRate: number } | null;
  net: Network | null;
  satisfaction: number;
  /** Generator utilisation 0..1 last tick (fuel burn scaling). */
  load: number;
}

interface Network {
  stats: NetworkStats;
  nodes: Node[];
  /** All buildings in the network, sorted by priority desc then id asc. */
  members: Building[];
  batteries: Building[];
}

export class PowerSystem {
  /** Global efficiency multipliers (research). Applied every tick. */
  demandMultiplier = 1;
  supplyMultiplier = 1;

  private readonly nodes = new Map<number, Node>();
  private readonly buildings = new Map<number, Building>();
  private networks: Network[] = [];
  private topologyDirty = false;
  private orderDirty = false;
  /** Incremented on every topology rebuild. */
  topologyVersion = 0;
  private terrain: PowerTerrain | null = null;
  private terrainVersion = 0;
  /** Terrain mode: network id per tile (-1 none), rebuilt with the topology. */
  private cover: Int32Array | null = null;
  private links: [number, number][] = [];
  private scratch: Uint8Array | null = null;

  /**
   * Set the grid power floods over (null = plain distance reach). Every node's reach is redone
   * on the next rebuild, so call this only when walls change.
   */
  setTerrain(t: PowerTerrain | null): void {
    this.terrain = t;
    this.terrainVersion++;
    this.topologyDirty = true;
  }

  // ---- nodes ---------------------------------------------------------------

  addNode(def: PowerNodeDef): void {
    const d = { linkRange: def.radius * 2, ...def };
    this.nodes.set(def.id, { def: d, cx: def.x + 0.5, cy: def.y + 0.5, net: null, reach: null, reachVersion: -1 });
    this.topologyDirty = true;
  }
  removeNode(id: number): boolean {
    const ok = this.nodes.delete(id);
    if (ok) this.topologyDirty = true;
    return ok;
  }
  hasNode(id: number): boolean {
    return this.nodes.has(id);
  }

  // ---- buildings ------------------------------------------------------------

  addBuilding(def: PowerBuildingDef): void {
    const b: Building = {
      id: def.id,
      x: def.x,
      y: def.y,
      w: def.w ?? 1,
      h: def.h ?? 1,
      priority: def.priority ?? 0,
      demand: def.demand ?? 0,
      supply: def.supply ?? 0,
      enabled: true,
      battery: def.battery
        ? { capacity: def.battery.capacity, charge: def.battery.charge ?? 0, maxRate: def.battery.maxRate }
        : null,
      net: null,
      satisfaction: 0,
      load: 0,
    };
    this.buildings.set(def.id, b);
    this.topologyDirty = true;
  }
  removeBuilding(id: number): boolean {
    const ok = this.buildings.delete(id);
    if (ok) this.topologyDirty = true;
    return ok;
  }
  /** Change requested draw (cheap; no rebuild). */
  setDemand(id: number, watts: number): void {
    const b = this.buildings.get(id);
    if (b) b.demand = Math.max(0, watts);
  }
  /** Change available generation (cheap; e.g. solar by light, combustion by fuel/O₂). */
  setSupply(id: number, watts: number): void {
    const b = this.buildings.get(id);
    if (b) b.supply = Math.max(0, watts);
  }
  setPriority(id: number, priority: number): void {
    const b = this.buildings.get(id);
    if (b && b.priority !== priority) {
      b.priority = priority;
      this.orderDirty = true;
    }
  }
  /** Disabled buildings neither draw nor supply. */
  setEnabled(id: number, enabled: boolean): void {
    const b = this.buildings.get(id);
    if (b) b.enabled = enabled;
  }

  // ---- queries --------------------------------------------------------------

  /** Requested draw (watts) as of the last setDemand. */
  getDemand(id: number): number {
    return this.buildings.get(id)?.demand ?? 0;
  }
  /** 1 if the building's demand was served last tick, else 0. */
  getSatisfaction(id: number): number {
    return this.buildings.get(id)?.satisfaction ?? 0;
  }
  /** Generator utilisation (0..1) last tick. */
  getGeneratorLoad(id: number): number {
    return this.buildings.get(id)?.load ?? 0;
  }
  getBatteryCharge(id: number): number {
    return this.buildings.get(id)?.battery?.charge ?? 0;
  }
  /** Stored-energy capacity of a battery-type building (J), 0 for others. */
  getBatteryCapacity(id: number): number {
    return this.buildings.get(id)?.battery?.capacity ?? 0;
  }
  /** Network id of a building or node (-1 if unconnected). Rebuilds topology if needed. */
  getBuildingNetwork(id: number): number {
    this.ensureTopology();
    return this.buildings.get(id)?.net?.stats.id ?? -1;
  }
  getNodeNetwork(id: number): number {
    this.ensureTopology();
    return this.nodes.get(id)?.net?.stats.id ?? -1;
  }
  getNetworks(): readonly NetworkStats[] {
    this.ensureTopology();
    return this.networks.map((n) => n.stats);
  }
  /** Topology version after any pending rebuild (overlays rebuild their meshes when it changes). */
  get layoutVersion(): number {
    this.ensureTopology();
    return this.topologyVersion;
  }
  /** Read-only node list (overlays): centre in tile coords, coverage radius, network id; sorted by id. */
  getNodes(): PowerNodeInfo[] {
    this.ensureTopology();
    return [...this.nodes.values()]
      .sort((a, b) => a.def.id - b.def.id)
      .map((n) => ({ id: n.def.id, cx: n.cx, cy: n.cy, radius: n.def.radius, network: n.net?.stats.id ?? -1 }));
  }
  /** Linked node pairs [lowId, highId] (both nodes in each other's link range), sorted. */
  getLinks(): [number, number][] {
    this.ensureTopology();
    return this.links.map((l) => [l[0], l[1]]);
  }
  /** Terrain mode: a node's flood-filled reach (sorted tile indices), else undefined. Read-only. */
  getNodeReach(id: number): Int32Array | undefined {
    this.ensureTopology();
    return this.nodes.get(id)?.reach ?? undefined;
  }
  /**
   * Coverage map (overlays): for each tile of a width × height grid, the id of the network whose
   * nodes reach it (lowest id if several, as buildings join), or -1. Same reach test as buildings
   * (distance from the node centre to the 1×1 tile). Read-only.
   */
  coverage(width: number, height: number, out: Int32Array = new Int32Array(width * height)): Int32Array {
    this.ensureTopology();
    out.fill(-1);
    const t = this.terrain;
    if (t && this.cover) {
      if (t.width === width && t.height === height) out.set(this.cover);
      else
        for (let y = 0; y < Math.min(height, t.height); y++)
          for (let x = 0; x < Math.min(width, t.width); x++) out[y * width + x] = this.cover[y * t.width + x];
      return out;
    }
    for (const n of this.nodes.values()) {
      const net = n.net?.stats.id ?? -1;
      if (net < 0) continue;
      const r = n.def.radius;
      const x0 = Math.max(0, Math.floor(n.cx - r - 1));
      const x1 = Math.min(width - 1, Math.ceil(n.cx + r));
      const y0 = Math.max(0, Math.floor(n.cy - r - 1));
      const y1 = Math.min(height - 1, Math.ceil(n.cy + r));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          if (rectDist(n.cx, n.cy, x, y, 1, 1) > r) continue;
          const i = y * width + x;
          if (out[i] < 0 || net < out[i]) out[i] = net;
        }
    }
    return out;
  }

  /** Ids of nodes whose coverage reaches tile (x, y) — placement preview. */
  nodesCovering(x: number, y: number): number[] {
    const out: number[] = [];
    const t = this.terrain;
    if (t) {
      this.ensureTopology();
      if (x < 0 || y < 0 || x >= t.width || y >= t.height) return out;
      const i = y * t.width + x;
      for (const n of this.nodes.values()) if (n.reach && sortedHas(n.reach, i)) out.push(n.def.id);
      return out.sort((a, b) => a - b);
    }
    for (const n of this.nodes.values()) if (rectDist(n.cx, n.cy, x, y, 1, 1) <= n.def.radius) out.push(n.def.id);
    return out.sort((a, b) => a - b);
  }

  // ---- simulation -----------------------------------------------------------

  tick(dt: number): void {
    this.ensureTopology();
    if (this.orderDirty) {
      for (const n of this.networks) n.members.sort(consumerOrder);
      this.orderDirty = false;
    }
    for (const b of this.buildings.values()) if (!b.net) {
      b.satisfaction = 0;
      b.load = 0;
    }
    if (dt <= 0) return;
    for (const net of this.networks) this.tickNetwork(net, dt);
  }

  private tickNetwork(net: Network, dt: number): void {
    const s = net.stats;
    const members = net.members;
    let gen = 0;
    for (const m of members) if (m.enabled) gen += m.supply * this.supplyMultiplier;

    let battOut = 0;
    for (const b of net.batteries) if (b.enabled) battOut += Math.min(b.battery!.maxRate, b.battery!.charge / dt);

    // Serve consumers in priority order; a consumer that doesn't fit is shed (smaller ones after
    // it may still fit, so one big load can't black out the whole network).
    const available = gen + battOut;
    let demand = 0;
    let served = 0;
    let shedding = false;
    for (const c of members) {
      if (!c.enabled) {
        c.satisfaction = 0;
        continue;
      }
      const d = c.demand * this.demandMultiplier;
      if (d <= 0) {
        c.satisfaction = 1;
        continue;
      }
      demand += d;
      if (served + d <= available + 1e-9) {
        served += d;
        c.satisfaction = 1;
      } else {
        shedding = true;
        c.satisfaction = 0;
      }
    }

    let flow = 0;
    let load: number;
    if (served <= gen) {
      // Surplus charges batteries proportionally to how much each can accept.
      const surplus = gen - served;
      let accept = 0;
      for (const b of net.batteries)
        if (b.enabled) accept += Math.min(b.battery!.maxRate, (b.battery!.capacity - b.battery!.charge) / dt);
      const ratio = accept > 0 ? Math.min(1, surplus / accept) : 0;
      for (const b of net.batteries) {
        if (!b.enabled) continue;
        const bat = b.battery!;
        const p = Math.min(bat.maxRate, (bat.capacity - bat.charge) / dt) * ratio;
        bat.charge = Math.min(bat.capacity, bat.charge + p * dt);
        flow += p;
      }
      load = gen > 0 ? Math.min(1, (served + flow) / gen) : 0;
    } else {
      const deficit = served - gen;
      const ratio = battOut > 0 ? Math.min(1, deficit / battOut) : 0;
      for (const b of net.batteries) {
        if (!b.enabled) continue;
        const bat = b.battery!;
        const p = Math.min(bat.maxRate, bat.charge / dt) * ratio;
        bat.charge = Math.max(0, bat.charge - p * dt);
        flow -= p;
      }
      load = gen > 0 ? 1 : 0;
    }
    for (const m of members) m.load = m.enabled && m.supply > 0 ? load : 0;

    let charge = 0;
    let cap = 0;
    for (const b of net.batteries) {
      charge += b.battery!.charge;
      cap += b.battery!.capacity;
    }
    s.generation = gen;
    s.demand = demand;
    s.served = served;
    s.batteryCharge = charge;
    s.batteryCapacity = cap;
    s.batteryFlow = flow;
    s.brownout = shedding;
  }

  // ---- topology ---------------------------------------------------------------

  private ensureTopology(): void {
    if (this.topologyDirty) this.rebuild();
  }

  private rebuild(): void {
    this.topologyDirty = false;
    this.orderDirty = false;
    this.topologyVersion++;
    const nodes = [...this.nodes.values()].sort((a, b) => a.def.id - b.def.id);
    const n = nodes.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };

    // Spatial hash of nodes. Cell >= max link range and max radius.
    let cell = 1;
    for (const nd of nodes) cell = Math.max(cell, nd.def.linkRange, nd.def.radius);
    const hash = new Map<number, number[]>();
    const key = (cx: number, cy: number) => (cx + 32768) * 65536 + (cy + 32768);
    for (let i = 0; i < n; i++) {
      const k = key(Math.floor(nodes[i].cx / cell), Math.floor(nodes[i].cy / cell));
      let arr = hash.get(k);
      if (!arr) hash.set(k, (arr = []));
      arr.push(i);
    }

    // Terrain mode: (re)flood nodes whose reach is stale.
    const t = this.terrain;
    if (t) {
      for (const nd of nodes)
        if (!nd.reach || nd.reachVersion !== this.terrainVersion) {
          nd.reach = floodReach(t, nd.cx, nd.cy, nd.def.radius, nd.def.footprint ?? { x: Math.floor(nd.cx), y: Math.floor(nd.cy), w: 1, h: 1 });
          nd.reachVersion = this.terrainVersion;
        }
      if (this.scratch?.length !== t.width * t.height) this.scratch = new Uint8Array(t.width * t.height);
    }
    const scratch = this.scratch;
    this.links = [];

    // Link nodes (terrain mode: their floods must also share a tile).
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      if (t) for (const k of a.reach!) scratch![k] = 1;
      const gx = Math.floor(a.cx / cell);
      const gy = Math.floor(a.cy / cell);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const arr = hash.get(key(gx + dx, gy + dy));
          if (!arr) continue;
          for (const j of arr) {
            if (j <= i) continue;
            const b = nodes[j];
            const range = Math.min(a.def.linkRange, b.def.linkRange);
            const ddx = a.cx - b.cx;
            const ddy = a.cy - b.cy;
            if (ddx * ddx + ddy * ddy <= range * range && (!t || overlaps(b.reach!, scratch!))) {
              this.links.push(a.def.id < b.def.id ? [a.def.id, b.def.id] : [b.def.id, a.def.id]);
              const ra = find(i);
              const rb = find(j);
              if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
            }
          }
        }
      if (t) for (const k of a.reach!) scratch![k] = 0;
    }
    this.links.sort((p, q) => p[0] - q[0] || p[1] - q[1]);

    // Build networks; root is the lowest index => lowest node id (nodes sorted).
    const byRoot = new Map<number, Network>();
    this.networks = [];
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let net = byRoot.get(r);
      if (!net) {
        net = {
          stats: {
            id: nodes[r].def.id,
            nodeIds: [],
            buildingIds: [],
            generation: 0,
            demand: 0,
            served: 0,
            batteryCharge: 0,
            batteryCapacity: 0,
            batteryFlow: 0,
            brownout: false,
          },
          nodes: [],
          members: [],
          batteries: [],
        };
        byRoot.set(r, net);
        this.networks.push(net);
      }
      net.nodes.push(nodes[i]);
      net.stats.nodeIds.push(nodes[i].def.id);
      nodes[i].net = net;
    }

    // Terrain mode: network per tile (lowest id where floods overlap).
    if (t) {
      const cover = this.cover?.length === t.width * t.height ? this.cover : new Int32Array(t.width * t.height);
      cover.fill(-1);
      for (const nd of nodes) {
        const id = nd.net!.stats.id;
        for (const k of nd.reach!) if (cover[k] < 0 || id < cover[k]) cover[k] = id;
      }
      this.cover = cover;
    } else this.cover = null;
    const netById = new Map<number, Network>();
    for (const net of this.networks) netById.set(net.stats.id, net);

    // Attach buildings (lowest network id among covering nodes).
    const blds = [...this.buildings.values()].sort((a, b) => a.id - b.id);
    for (const b of blds) {
      b.net = null;
      if (t) {
        let id = -1;
        for (let y = Math.max(0, b.y); y < Math.min(t.height, b.y + b.h); y++)
          for (let x = Math.max(0, b.x); x < Math.min(t.width, b.x + b.w); x++) {
            const c = this.cover![y * t.width + x];
            if (c >= 0 && (id < 0 || c < id)) id = c;
          }
        const best = id >= 0 ? netById.get(id) : undefined;
        if (!best) continue;
        b.net = best;
        best.stats.buildingIds.push(b.id);
        best.members.push(b);
        if (b.battery) best.batteries.push(b);
        continue;
      }
      const g0x = Math.floor((b.x - cell) / cell);
      const g1x = Math.floor((b.x + b.w + cell) / cell);
      const g0y = Math.floor((b.y - cell) / cell);
      const g1y = Math.floor((b.y + b.h + cell) / cell);
      let best: Network | null = null;
      for (let gy = g0y; gy <= g1y; gy++)
        for (let gx = g0x; gx <= g1x; gx++) {
          const arr = hash.get(key(gx, gy));
          if (!arr) continue;
          for (const j of arr) {
            const nd = nodes[j];
            if (rectDist(nd.cx, nd.cy, b.x, b.y, b.w, b.h) > nd.def.radius) continue;
            if (!best || nd.net!.stats.id < best.stats.id) best = nd.net;
          }
        }
      if (!best) continue;
      b.net = best;
      best.stats.buildingIds.push(b.id);
      best.members.push(b);
      if (b.battery) best.batteries.push(b);
    }
    for (const net of this.networks) net.members.sort(consumerOrder);
  }

  // ---- save/load ---------------------------------------------------------------

  /** Battery charges keyed by building id (topology is rebuilt from nodes/buildings). */
  snapshotBatteries(): Record<number, number> {
    const out: Record<number, number> = {};
    for (const b of this.buildings.values()) if (b.battery) out[b.id] = b.battery.charge;
    return out;
  }
  /** Last tick's satisfaction per building (consumers read it with a one-tick lag, so saves keep it). */
  snapshotSatisfaction(): Record<number, number> {
    const out: Record<number, number> = {};
    for (const b of this.buildings.values()) if (b.satisfaction !== 0) out[b.id] = b.satisfaction;
    return out;
  }
  restoreSatisfaction(sat: Record<number, number>): void {
    for (const [id, v] of Object.entries(sat)) {
      const b = this.buildings.get(Number(id));
      if (b) b.satisfaction = v;
    }
  }
  restoreBatteries(charges: Record<number, number>): void {
    for (const [id, c] of Object.entries(charges)) {
      const b = this.buildings.get(Number(id));
      if (b?.battery) b.battery.charge = Math.min(b.battery.capacity, Math.max(0, c));
    }
  }
}

function consumerOrder(a: Building, b: Building): number {
  return b.priority - a.priority || a.id - b.id;
}

/**
 * Tiles a power source reaches over `t`: a 4-connected flood from the seed rect's unblocked
 * tiles, through every unblocked tile whose square is within `radius` of (cx, cy). Sorted tile
 * indices. Used by PowerSystem (terrain mode) and the placement preview, so both agree.
 */
export function floodReach(
  t: PowerTerrain,
  cx: number,
  cy: number,
  radius: number,
  seed: { x: number; y: number; w: number; h: number },
): Int32Array {
  const W = t.width;
  const H = t.height;
  const x0 = Math.max(0, Math.floor(cx - radius - 1));
  const x1 = Math.min(W - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius - 1));
  const y1 = Math.min(H - 1, Math.ceil(cy + radius));
  if (x0 > x1 || y0 > y1) return new Int32Array(0);
  // Local box: visited flags and the queue only span the radius box.
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const seen = new Uint8Array(bw * bh);
  const q = new Int32Array(bw * bh);
  let tail = 0;
  const visit = (x: number, y: number) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return;
    const li = (y - y0) * bw + (x - x0);
    if (seen[li]) return;
    seen[li] = 1;
    if (t.blocked[y * W + x] || rectDist(cx, cy, x, y, 1, 1) > radius) return;
    q[tail++] = li;
  };
  for (let y = seed.y; y < seed.y + seed.h; y++) for (let x = seed.x; x < seed.x + seed.w; x++) visit(x, y);
  let head = 0;
  while (head < tail) {
    const li = q[head++];
    const x = x0 + (li % bw);
    const y = y0 + ((li / bw) | 0);
    visit(x - 1, y);
    visit(x + 1, y);
    visit(x, y - 1);
    visit(x, y + 1);
  }
  const out = new Int32Array(tail);
  for (let k = 0; k < tail; k++) {
    const li = q[k];
    out[k] = (y0 + ((li / bw) | 0)) * W + x0 + (li % bw);
  }
  return out.sort();
}

function overlaps(tiles: Int32Array, mask: Uint8Array): boolean {
  for (let k = 0; k < tiles.length; k++) if (mask[tiles[k]]) return true;
  return false;
}

function sortedHas(a: Int32Array, v: number): boolean {
  let lo = 0;
  let hi = a.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (a[m] === v) return true;
    if (a[m] < v) lo = m + 1;
    else hi = m - 1;
  }
  return false;
}

/** Distance from point to the nearest point of the tile rect [x, x+w) × [y, y+h). */
function rectDist(px: number, py: number, x: number, y: number, w: number, h: number): number {
  const dx = px < x ? x - px : px > x + w ? px - (x + w) : 0;
  const dy = py < y ? y - py : py > y + h ? py - (y + h) : 0;
  return hypot(dx, dy);
}
