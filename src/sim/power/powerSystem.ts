/**
 * Power grid. Power nodes (poles) have a coverage radius; nodes within link
 * range of each other form one network (union-find). A building joins the
 * network of any node whose radius reaches its footprint (lowest network id wins
 * if several). Per tick each network balances generators, batteries and
 * consumers; on a shortfall consumers are shed lowest priority first (ties: the
 * higher building id is shed first). Satisfaction is on/off (0 or 1).
 *
 * Units: W for rates, J for battery energy, tiles for distances. Positions are
 * tile coordinates; nodes sit at the centre of their tile.
 */

export interface PowerNodeDef {
  id: number;
  x: number;
  y: number;
  /** Coverage radius in tiles (from tile centre). */
  radius: number;
  /** Max distance to link to another node; a link needs both nodes in range. Default 2 × radius. */
  linkRange?: number;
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
  def: Required<PowerNodeDef>;
  cx: number;
  cy: number;
  net: Network | null;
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

  // ---- nodes ---------------------------------------------------------------

  addNode(def: PowerNodeDef): void {
    const d: Required<PowerNodeDef> = { linkRange: def.radius * 2, ...def };
    this.nodes.set(def.id, { def: d, cx: def.x + 0.5, cy: def.y + 0.5, net: null });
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
  /** Ids of nodes whose coverage reaches tile (x, y) — placement preview. */
  nodesCovering(x: number, y: number): number[] {
    const out: number[] = [];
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

    // Serve consumers in priority order; once one doesn't fit, shed the rest.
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
      if (!shedding && served + d <= available + 1e-9) {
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

    // Link nodes.
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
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
            if (ddx * ddx + ddy * ddy <= range * range) {
              const ra = find(i);
              const rb = find(j);
              if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
            }
          }
        }
    }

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

    // Attach buildings (lowest network id among covering nodes).
    const blds = [...this.buildings.values()].sort((a, b) => a.id - b.id);
    for (const b of blds) {
      b.net = null;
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

/** Distance from point to the nearest point of the tile rect [x, x+w) × [y, y+h). */
function rectDist(px: number, py: number, x: number, y: number, w: number, h: number): number {
  const dx = px < x ? x - px : px > x + w ? px - (x + w) : 0;
  const dy = py < y ? y - py : py > y + h ? py - (y + h) : 0;
  return Math.hypot(dx, dy);
}
