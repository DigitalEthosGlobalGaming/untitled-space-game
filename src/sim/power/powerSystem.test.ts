import { describe, expect, it } from 'vitest';
import { PowerSystem } from './powerSystem';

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
});
