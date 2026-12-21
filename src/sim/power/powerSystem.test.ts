import { describe, expect, it } from 'vitest';
import { floodReach, PowerSystem, type PowerTerrain } from './powerSystem';

describe('PowerSystem', () => {
  it('links nodes in range into one network and splits when a bridge is removed', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 3 }); // link range 6
    p.addNode({ id: 2, x: 5, y: 0, radius: 3 });
    p.addNode({ id: 3, x: 10, y: 0, radius: 3 });
    p.addNode({ id: 4, x: 50, y: 50, radius: 3 });
    expect(p.getNetworks()).toHaveLength(2);
    expect(p.getNodeNetwork(3)).toBe(1);
    expect(p.getNodeNetwork(4)).toBe(4);
    p.removeNode(2);
    expect(p.getNetworks()).toHaveLength(3);
    expect(p.getNodeNetwork(3)).toBe(3);
    p.addNode({ id: 5, x: 5, y: 1, radius: 3 });
    expect(p.getNodeNetwork(3)).toBe(1);
  });

  it('exposes nodes, links and a layout version for overlays (read-only)', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 3 });
    p.addNode({ id: 2, x: 5, y: 0, radius: 3 });
    p.addNode({ id: 3, x: 50, y: 50, radius: 3 });
    const v = p.layoutVersion;
    expect(p.layoutVersion).toBe(v); // stable while nothing changes
    expect(p.getNodes()).toEqual([
      { id: 1, cx: 0.5, cy: 0.5, radius: 3, network: 1 },
      { id: 2, cx: 5.5, cy: 0.5, radius: 3, network: 1 },
      { id: 3, cx: 50.5, cy: 50.5, radius: 3, network: 3 },
    ]);
    expect(p.getLinks()).toEqual([[1, 2]]);
    p.removeNode(2);
    expect(p.layoutVersion).toBeGreaterThan(v);
    expect(p.getLinks()).toEqual([]);
  });

  it('attaches buildings by coverage radius against their footprint', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 2 });
    p.addBuilding({ id: 10, x: 2, y: 0, w: 2, h: 2, demand: 1 }); // edge at x=2, node centre 0.5 → 1.5
    p.addBuilding({ id: 11, x: 4, y: 0, demand: 1 }); // 3.5 away
    expect(p.getBuildingNetwork(10)).toBe(1);
    expect(p.getBuildingNetwork(11)).toBe(-1);
    expect(p.nodesCovering(2, 0)).toEqual([1]);
  });

  it('balances supply/demand and sheds lowest priority first (ties by higher id)', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 10 });
    p.addBuilding({ id: 100, x: 1, y: 0, supply: 100 });
    p.addBuilding({ id: 1, x: 2, y: 0, demand: 40, priority: 0 });
    p.addBuilding({ id: 2, x: 3, y: 0, demand: 40, priority: 5 });
    p.addBuilding({ id: 3, x: 4, y: 0, demand: 40, priority: 0 });
    p.tick(1);
    // 100 W: priority 5 (40) + id 1 (40) fit, id 3 shed
    expect([p.getSatisfaction(1), p.getSatisfaction(2), p.getSatisfaction(3)]).toEqual([1, 1, 0]);
    expect(p.getNetworks()[0].brownout).toBe(true);
    expect(p.getGeneratorLoad(100)).toBeCloseTo(0.8);
    p.setSupply(100, 50);
    p.tick(1);
    expect([p.getSatisfaction(1), p.getSatisfaction(2), p.getSatisfaction(3)]).toEqual([0, 1, 0]);
    p.demandMultiplier = 0.5; // efficiency research
    p.tick(1);
    expect([p.getSatisfaction(1), p.getSatisfaction(2), p.getSatisfaction(3)]).toEqual([1, 1, 0]);
    p.setPriority(3, 1);
    p.tick(1);
    expect([p.getSatisfaction(1), p.getSatisfaction(2), p.getSatisfaction(3)]).toEqual([0, 1, 1]);
  });

  it('a big load that does not fit is shed without blacking out smaller loads after it (T91)', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 10 });
    p.addBuilding({ id: 100, x: 1, y: 0, supply: 20 });
    p.addBuilding({ id: 2, x: 2, y: 0, demand: 22, priority: 5 }); // a hub charging four drones
    p.addBuilding({ id: 3, x: 3, y: 0, demand: 1, priority: 3 }); // standby loads
    p.addBuilding({ id: 4, x: 4, y: 0, demand: 0.5, priority: 3 });
    p.tick(1);
    expect([p.getSatisfaction(2), p.getSatisfaction(3), p.getSatisfaction(4)]).toEqual([0, 1, 1]);
    expect(p.getNetworks()[0].brownout).toBe(true);
  });

  it('charges batteries from surplus and discharges them in a deficit', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 10 });
    p.addBuilding({ id: 1, x: 1, y: 0, supply: 100 });
    p.addBuilding({ id: 2, x: 2, y: 0, battery: { capacity: 1000, maxRate: 70 } });
    p.addBuilding({ id: 3, x: 3, y: 0, demand: 60 });
    p.tick(1);
    expect(p.getBatteryCharge(2)).toBeCloseTo(40);
    for (let i = 0; i < 30; i++) p.tick(1);
    expect(p.getBatteryCharge(2)).toBeCloseTo(1000);
    p.setSupply(1, 0); // night
    p.tick(1);
    expect(p.getSatisfaction(3)).toBe(1);
    expect(p.getBatteryCharge(2)).toBeCloseTo(1000 - 60);
    p.setDemand(3, 80); // above battery max rate → shed
    p.tick(1);
    expect(p.getSatisfaction(3)).toBe(0);
    expect(p.getBatteryCharge(2)).toBeCloseTo(940);
  });

  it('unpowered buildings report 0; removing the node unpowers them', () => {
    const p = new PowerSystem();
    p.addNode({ id: 1, x: 0, y: 0, radius: 5 });
    p.addBuilding({ id: 1, x: 1, y: 0, supply: 10 });
    p.addBuilding({ id: 2, x: 2, y: 0, demand: 5 });
    p.tick(1);
    expect(p.getSatisfaction(2)).toBe(1);
    p.removeNode(1);
    p.tick(1);
    expect(p.getSatisfaction(2)).toBe(0);
    expect(p.getBuildingNetwork(2)).toBe(-1);
  });

  it('coverage map: tiles reached by a node get its network id (lowest id on overlap), others -1', () => {
    const p = new PowerSystem();
    p.addNode({ id: 7, x: 2, y: 2, radius: 1 });
    p.addNode({ id: 3, x: 9, y: 2, radius: 1, linkRange: 0.5 });
    p.addNode({ id: 9, x: 10, y: 2, radius: 1, linkRange: 0.5 });
    const map = p.coverage(12, 5);
    const at = (x: number, y: number) => map[y * 12 + x];
    expect(at(2, 2)).toBe(7);
    expect(at(3, 2)).toBe(7); // edge of the tile is 0.5 from the centre
    expect(at(4, 2)).toBe(-1);
    expect(at(0, 0)).toBe(-1);
    // Same reach test as buildings.
    for (let y = 0; y < 5; y++)
      for (let x = 0; x < 12; x++) expect(at(x, y) === 7).toBe(p.nodesCovering(x, y).includes(7));
    // Overlap of two separate networks (3 and 9 too far apart to link): lowest id wins.
    expect(p.getNodeNetwork(9)).toBe(9);
    expect(at(9, 2)).toBe(3);
    expect(at(10, 2)).toBe(3);
    expect(at(11, 2)).toBe(9);
  });

  describe('terrain: walls stop power, doors carry it (T72)', () => {
    /** 16 × 7 grid with a wall column at x = 5 (a door at (5, door) if given). */
    const terrain = (door?: number): PowerTerrain => {
      const blocked = new Uint8Array(16 * 7);
      for (let y = 0; y < 7; y++) if (y !== door) blocked[y * 16 + 5] = 1;
      return { width: 16, height: 7, blocked };
    };

    it('a wall between the source and a building blocks power; a door restores it', () => {
      const p = new PowerSystem();
      p.setTerrain(terrain());
      p.addNode({ id: 1, x: 1, y: 3, radius: 8, footprint: { x: 1, y: 3, w: 1, h: 1 } });
      p.addBuilding({ id: 10, x: 7, y: 3, demand: 1 }); // 5.5 away: in radius, behind the wall
      p.addBuilding({ id: 11, x: 3, y: 3, demand: 1 }); // same side as the node
      expect(p.getBuildingNetwork(10)).toBe(-1);
      expect(p.getBuildingNetwork(11)).toBe(1);
      expect(p.nodesCovering(7, 3)).toEqual([]);
      expect(p.coverage(16, 7)[3 * 16 + 5]).toBe(-1); // the wall itself isn't reached
      p.setTerrain(terrain(1)); // door at (5, 1): the flood goes round through it
      expect(p.getBuildingNetwork(10)).toBe(1);
      expect(p.coverage(16, 7)[1 * 16 + 5]).toBe(1);
      expect(p.nodesCovering(7, 3)).toEqual([1]);
    });

    it('the door path still has to stay inside the radius', () => {
      const p = new PowerSystem();
      p.setTerrain(terrain(6)); // door at the far end of the wall
      p.addNode({ id: 1, x: 3, y: 0, radius: 3.5, footprint: { x: 3, y: 0, w: 1, h: 1 } });
      p.addBuilding({ id: 10, x: 6, y: 0, demand: 1 }); // 2.5 away straight through the wall
      expect(p.getBuildingNetwork(10)).toBe(-1);
    });

    it('open space (no walls) is reached by plain radius', () => {
      const p = new PowerSystem();
      p.setTerrain({ width: 16, height: 7, blocked: new Uint8Array(16 * 7) });
      p.addNode({ id: 1, x: 1, y: 3, radius: 4, footprint: { x: 1, y: 3, w: 1, h: 1 } });
      p.addBuilding({ id: 10, x: 5, y: 3, demand: 1 }); // edge 3.5 away
      p.addBuilding({ id: 11, x: 7, y: 3, demand: 1 }); // 5.5 away
      expect(p.getBuildingNetwork(10)).toBe(1);
      expect(p.getBuildingNetwork(11)).toBe(-1);
    });

    it('nodes link only when their floods meet (a wall splits them, a door joins them)', () => {
      const p = new PowerSystem();
      p.setTerrain(terrain());
      p.addNode({ id: 1, x: 2, y: 3, radius: 4, footprint: { x: 2, y: 3, w: 1, h: 1 } });
      p.addNode({ id: 2, x: 8, y: 3, radius: 4, footprint: { x: 8, y: 3, w: 1, h: 1 } });
      expect(p.getLinks()).toEqual([]);
      expect(p.getNetworks()).toHaveLength(2);
      p.setTerrain(terrain(3));
      expect(p.getLinks()).toEqual([[1, 2]]);
      expect(p.getNodeNetwork(2)).toBe(1);
    });

    it('floodReach matches the system reach (placement preview uses it)', () => {
      const p = new PowerSystem();
      const t = terrain(1);
      p.setTerrain(t);
      p.addNode({ id: 1, x: 1, y: 3, radius: 6, footprint: { x: 1, y: 3, w: 1, h: 1 } });
      expect([...floodReach(t, 1.5, 3.5, 6, { x: 1, y: 3, w: 1, h: 1 })]).toEqual([...p.getNodeReach(1)!]);
    });
  });
});
